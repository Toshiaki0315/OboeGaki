// Tauri commands。フロントとの境界の薄い層で、ロジックは持たない（T3）。
// パスを受け取る command は必ず vault::contains で封じ込めを確認する。
// ファイルを動かす command は Suppressor に記録し、自分の書き込みが
// 「外部変更」としてフロントへ跳ね返らないようにする（spec §7.5）。
//
// 20-4: 領域ごとの子モジュールに分けた。外から見える名前は `pub use` で変えない
// （lib.rs の generate_handler! は `commands::xxx` のまま）。ここに残すのは
// 全部の子が使う土台（CmdError・WatchState・封じ込め・base64・索引の 1 件更新）

mod app;
mod assets;
mod folders;
mod history;
mod llm;
mod lock;
mod notes;
mod qiita;
mod recovery;
mod system;
mod text;
mod transcribe;
mod trash;

pub use app::*;
pub use assets::*;
pub use folders::*;
pub use history::*;
pub use llm::*;
pub use lock::*;
pub use notes::*;
pub use qiita::*;
pub use recovery::*;
pub use system::*;
pub use text::*;
pub use transcribe::*;
pub use trash::*;

use crate::index_db::IndexDb;
use crate::vault::{contains, Vault};
use crate::watcher::Suppressor;
use std::path::Path;
use std::sync::{Arc, Mutex};

/// コマンドの失敗。画面には文字で渡す（serde で `String` になる）。
/// 以前は 66 か所で `map_err(|e| e.to_string())` を手書きしていた — 写像の抜けが
/// 「型が合わず 3 行増える」形で毎回出ていた（19-3。2026-09-18）。`?` で揃える
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CmdError(pub String);

pub type CmdResult<T> = Result<T, CmdError>;

impl std::fmt::Display for CmdError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl serde::Serialize for CmdError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

/// テストや呼び手が `contains` / `starts_with` を文字のまま使えるように
impl std::ops::Deref for CmdError {
    type Target = str;
    fn deref(&self) -> &str {
        &self.0
    }
}

impl PartialEq<str> for CmdError {
    fn eq(&self, other: &str) -> bool {
        self.0 == other
    }
}

impl PartialEq<&str> for CmdError {
    fn eq(&self, other: &&str) -> bool {
        self.0 == *other
    }
}

macro_rules! cmd_error_from {
    ($($ty:ty),* $(,)?) => {
        $(impl From<$ty> for CmdError {
            fn from(error: $ty) -> Self {
                CmdError(error.to_string())
            }
        })*
    };
}

cmd_error_from!(
    String,
    &str,
    std::io::Error,
    rusqlite::Error,
    serde_json::Error,
    tauri::Error,
    base64::DecodeError,
    crate::llm::LlmError,
);

/// 動かしたノート・フォルダが隠してあったら、`.mcp-ignore` の行も動いた先へ
/// 書き換える（24-2）。道は絶対でも相対でもよい。**失敗しても動かしたことは取り消さ
/// ない**（記録だけ残す）— 動かせないより、行を直せない方が害が小さい
pub(crate) fn follow_hidden(root: &str, from: &str, to: &str) {
    let root = Path::new(root);
    let (Ok(from), Ok(to)) = (
        crate::mcp::hidden_relative(root, from),
        crate::mcp::hidden_relative(root, to),
    ) else {
        return;
    };
    if from == to {
        return;
    }
    if let Err(error) = crate::mcp::follow_move(root, &from, &to) {
        eprintln!(".mcp-ignore を動いた先へ書き換えられなかった: {error}");
    }
}

/// 隠してあったノートの写しができたら、写しも隠す（32-2）。道は絶対でも相対でもよい。
/// 失敗しても写しは取り消さない（`follow_hidden` と同じ構え）
pub(crate) fn hide_copy(root: &Path, from: &str, to: &str) {
    let (Ok(from), Ok(to)) = (
        crate::mcp::hidden_relative(root, from),
        crate::mcp::hidden_relative(root, to),
    ) else {
        return;
    };
    // ゴミ箱の中の道は、元の場所で見る（`.trash/秘密.md` は元の `秘密.md`）
    let origin = |path: &str| {
        path.strip_prefix(&format!("{}/", crate::vault::TRASH_DIR))
            .unwrap_or(path)
            .to_string()
    };
    if let Err(error) = crate::mcp::hide_copy(root, &origin(&from), &origin(&to)) {
        eprintln!(".mcp-ignore に写しを足せなかった: {error}");
    }
}

/// vault ごとに 1 本の watcher と、自書き込みの無視リスト。
/// 新しい vault を開いたら watcher を置き換える（drop で旧監視は止まる）。
pub struct WatchState {
    watcher: Mutex<Option<notify::RecommendedWatcher>>,
    suppressor: Arc<Suppressor>,
    /// 開いている vault のロック（H-1 層 2）。**開いている間は持ち続ける**
    /// （手放すと OS がロックを外す）。別の vault を開いたら置き換える。
    lock: Mutex<Option<crate::vault_lock::VaultLock>>,
    /// 走査が動いているか（M-6）。**二重に走らせない** — 同じ索引を
    /// 2 本で書くと、片方の見た「消えた」がもう片方の書き込みを消す
    syncing: Arc<std::sync::atomic::AtomicBool>,
    /// 全走査（sync / rebuild）の直列化。syncing フラグは「押しても
    /// 無反応に見せない」ための表示用で、**vault_open の背景同期と
    /// folder_rename の同期はフラグを見ていなかった**（レビュー
    /// 2026-09-04）。実際の相互排除はこのロックが持つ
    sync_gate: Arc<Mutex<()>>,
    /// 生成が走っているか（TASKS 4-8）。**答えの途中でモデルを降ろさない**
    /// ためと、二重に始めないため
    generating: Arc<std::sync::atomic::AtomicBool>,
    /// 「止める」が押されたか（L-1）。生成を始めるたびに下ろす
    stop_generating: Arc<std::sync::atomic::AtomicBool>,
    /// 施錠ノートの鍵（ADR-0062）。**解錠している間だけ**ここにあり、施錠・別の
    /// 保管フォルダを開く・アプリを閉じると消える（落とすと 0 で塗る）。画面には渡さない
    key: Mutex<Option<crate::lock::Key>>,
    /// 文字起こしが走っているか（ADR-0070）。二重に始めない
    transcribing: Arc<std::sync::atomic::AtomicBool>,
    /// 文字起こしの「止める」が押されたか。始めるたびに下ろす
    stop_transcribing: Arc<std::sync::atomic::AtomicBool>,
    /// 控えをノートに書けなかった Qiita の記事（34-21）
    unrecorded: qiita::Unrecorded,
}

impl Default for WatchState {
    fn default() -> Self {
        Self {
            watcher: Mutex::new(None),
            suppressor: Arc::new(Suppressor::default()),
            lock: Mutex::new(None),
            syncing: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            sync_gate: Arc::new(Mutex::new(())),
            generating: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            stop_generating: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            key: Mutex::new(None),
            transcribing: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            stop_transcribing: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            unrecorded: qiita::Unrecorded::default(),
        }
    }
}

/// 施錠ノートを、平文を書く・外へ出す操作に通さない（ADR-0062）。what は「複製」など
pub(crate) fn refuse_locked(path: &Path, what: &str) -> CmdResult<()> {
    if crate::vault::is_locked_note(path) {
        return Err(CmdError(format!("施錠したノートは{what}できません")));
    }
    Ok(())
}

/// フロント（lib/last-vault.ts）と揃える印。二重起動の断りだけに付ける。
const VAULT_BUSY: &str = "vault-busy";

/// ゴミ箱に置いておく日数の既定（spec §7.6）。環境設定で変えられる
/// （フロントの lib/settings.ts と同じ値）。
const DEFAULT_TRASH_DAYS: u64 = 30;

// 重いコマンド（OCR・LLM のプローブ・取り込み・全 md 走査・毎打鍵の保存）
// は `async fn` にしてメインスレッドから逃がす（レビュー 2026-09-04）。
// Tauri は同期コマンドをメインスレッドで実行するため、Ollama 未導入の
// 環境では 3 秒のプローブのたびに UI が固まっていた。body は同期のままで
// よい（同時に走る重いコマンドは高々数本で、tokio のワーカーを枯らさない）。

/// AtomicBool を「スレッドが終わったら必ず戻す」ための番人。
/// クロージャの末尾で store すると、途中のパニックで立ちっぱなしになり、
/// 以降その機能（LLM・手動同期）が再起動まで死ぬ（レビュー 2026-09-04）。
struct FlagGuard(Arc<std::sync::atomic::AtomicBool>);

impl Drop for FlagGuard {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

fn guarded(root: &str, path: &str) -> CmdResult<std::path::PathBuf> {
    let candidate = Path::new(path).to_path_buf();
    if contains(Path::new(root), &candidate) {
        // 検査したのと同じ実体を使う（生のパスを返すと、検査と使用の間に
        // シンボリックリンクへ差し替えられる余地が残る — レビュー 2026-09-04）。
        // まだ無いファイル（これから書く）は正規化できないので生のまま
        Ok(candidate.canonicalize().unwrap_or(candidate))
    } else {
        Err(format!("vault の外を指しています: {path}").into())
    }
}

fn decode(data: &str) -> CmdResult<Vec<u8>> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(CmdError::from)
}

/// 作ったばかりの 1 ファイルを索引へ。失敗しても作成自体は成功なので
/// ログだけ残す（全体の整合は vault_open の同期が取り直す）。
fn index_one(vault: &Vault, path: &Path) {
    if let Err(error) = IndexDb::open(&vault.local_dir()).and_then(|mut db| db.upsert(vault, path))
    {
        eprintln!("索引の更新に失敗した: {error}");
    }
}

/// 自分で置いたファイルを引き受ける。監視の通知を抑えた以上、**索引へ入れるのは
/// 自分の仕事** — 片方だけだと、置いたノートが一覧にも検索にも出ない（34-3）
fn adopt(vault: &Vault, suppressor: &Suppressor, path: &Path) {
    suppressor.mark(path);
    index_one(vault, path);
}

/// ノートを書き換えるコマンドの順番待ち（34-10）。以前はメインスレッドが 1 つずつ
/// 走らせていたので、同じノートを読んで書く操作（やることの完了・ピン・今日のノートへの
/// 追記）が重ならなかった。`async` にしたあとも、その順番をここで保つ
fn take_turn() -> std::sync::MutexGuard<'static, ()> {
    static TURN: Mutex<()> = Mutex::new(());
    TURN.lock().unwrap_or_else(|error| error.into_inner())
}

/// 同梱のノート（使い方・MCP の手引き）を置いて、場所を返す
fn place(
    vault: &Vault,
    suppressor: &Suppressor,
    put: impl FnOnce(&Vault) -> std::io::Result<std::path::PathBuf>,
) -> CmdResult<String> {
    let placed = put(vault)?;
    adopt(vault, suppressor, &placed);
    Ok(placed.to_string_lossy().into_owned())
}

#[cfg(test)]
#[allow(non_snake_case)]
mod tests {
    use super::*;
    use crate::test_support::temp_vault;

    /// Tauri は同期コマンドをメインスレッドで走らせる。索引の鍵は 5 秒まで待つので、
    /// 索引へ書くコマンドが同期だと、その間ウィンドウが固まる（34-10）
    #[test]
    fn test_索引へ書くコマンドは_メインスレッドを塞がない() {
        let sources = [
            include_str!("app.rs"),
            include_str!("assets.rs"),
            include_str!("folders.rs"),
            include_str!("history.rs"),
            include_str!("lock.rs"),
            include_str!("notes.rs"),
            include_str!("qiita.rs"),
            include_str!("recovery.rs"),
            include_str!("text.rs"),
            include_str!("trash.rs"),
        ];
        let writes = [
            "index_one(",
            "adopt(",
            " place(",
            ".upsert(",
            "db.remove(",
            "reindex(",
        ];
        let mut found = 0;
        for source in sources {
            for command in source.split("#[tauri::command]").skip(1) {
                let body = command.split("\n}\n").next().unwrap_or(command);
                if !writes.iter().any(|call| body.contains(call)) {
                    continue;
                }
                found += 1;
                assert!(body.contains("pub async fn"), "同期のまま: {body}");
            }
        }
        assert!(found >= 15, "見つけたのは {found} 個だけ");
    }

    /// 監視を抑えるだけで索引へ入れないと、置いたノートが一覧にも検索にも出ない（34-3）
    #[test]
    fn test_place_同梱のノートは_どちらも置いた時点で一覧に載る() {
        type Put = fn(&Vault) -> std::io::Result<std::path::PathBuf>;
        for put in [Vault::place_manual as Put, Vault::place_mcp_manual as Put] {
            let (_root, vault) = temp_vault();
            let suppressor = Suppressor::default();
            let placed = place(&vault, &suppressor, put).unwrap();
            let listed = IndexDb::open(&vault.local_dir())
                .unwrap()
                .list_notes()
                .unwrap();
            assert_eq!(listed.len(), 1);
            assert!(placed.ends_with(&listed[0].path));
            assert!(suppressor.is_suppressed(Path::new(&placed)));
        }
    }

    #[test]
    fn test_refuse_locked_は施錠ノートだけを断る() {
        let error = refuse_locked(Path::new("/v/秘密.md.enc"), "複製").unwrap_err();
        assert_eq!(error.0, "施錠したノートは複製できません");
        assert!(refuse_locked(Path::new("/v/普通.md"), "複製").is_ok());
    }
}
