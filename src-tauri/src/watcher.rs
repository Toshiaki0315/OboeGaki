// 外部変更の検知（spec §7.5）。参照実装 storage/watcher.py の移植。
//
// notify で vault を再帰監視し、関係あるイベントだけを Tauri イベント
// "vault-changed" としてフロントへ流す。自分で書いた直後のイベントは
// 無視リスト（保存直後 1.5 秒間、そのパスを抑制）で除外する。
// 変更にどう反応するか（リロード・競合の扱い）はフロント側の判断。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::event::{CreateKind, ModifyKind, RemoveKind};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use tauri::Emitter;

use crate::index_db::IndexDb;
use crate::vault::Vault;

/// 自分の書き込みを外部変更と取り違えないための無視リスト。
///
/// 保存直後 1.5 秒間、そのパスのイベントを抑制する（spec §7.5）。
/// FSEvents はこちらの rename も外部の編集も同じ顔で届けるため、
/// 時刻で区別するしかない。
pub struct Suppressor {
    window: Duration,
    entries: Mutex<HashMap<PathBuf, Instant>>,
}

const SUPPRESS_WINDOW: Duration = Duration::from_millis(1500);

impl Suppressor {
    pub fn new(window: Duration) -> Self {
        Self {
            window,
            entries: Mutex::new(HashMap::new()),
        }
    }

    /// このパスへ今書いた、と記録する。
    pub fn mark(&self, path: &Path) {
        self.entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(nfc_key(path), Instant::now());
    }

    /// 抑制中か。窓を過ぎた記録はこの機会に捨てる。
    pub fn is_suppressed(&self, path: &Path) -> bool {
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let now = Instant::now();
        entries.retain(|_, marked| now.duration_since(*marked) < self.window);
        entries.contains_key(&nfc_key(path))
    }
}

/// 無視リストのキー。自分は NFC で書き、FSEvents は書き手（Cocoa）の NFD で
/// 届けることがあるので、丸ごと NFC に揃えて比べる（vault::nfc_under の説明）
fn nfc_key(path: &Path) -> PathBuf {
    PathBuf::from(crate::vault::nfc_string(&path.to_string_lossy()))
}

/// 届いた道を、保管フォルダを**開いたときの道**に戻す（32-3）。
///
/// FSEvents は実体の道で届ける。開いた道の途中にシンボリックリンクがある・保管
/// フォルダの名前の綴り（濁点の分解）が違うと、頭が合わずに全部「保管フォルダの外」
/// として捨てていた。画面・索引・無視リストは開いたときの道で持っているので、そちらへ
/// 寄せる。どちらの下でもなければそのまま返す（このあとの判定が捨てる）
fn under_opened_root(opened: &Path, real: &Path, path: &Path) -> PathBuf {
    if path.starts_with(opened) {
        return path.to_path_buf();
    }
    match nfc_key(path).strip_prefix(nfc_key(real)) {
        Ok(inside) => opened.join(inside),
        Err(_) => path.to_path_buf(),
    }
}

/// フロントへ届けるパス。vault からの相対部分を NFC に揃える — 走査・索引と
/// 同じ字面でないと、開いているノートの変更が「別のノート」に見える
pub fn event_path(root: &Path, path: &Path) -> PathBuf {
    crate::vault::nfc_under(root, path)
}

impl Default for Suppressor {
    fn default() -> Self {
        Self::new(SUPPRESS_WINDOW)
    }
}

/// このイベントをフロントへ知らせる価値があるか。
///
/// vault 内の Markdown だけ。`.trash`・管理フォルダなどの除外規則は
/// `vault::scan` と同じでなければならない（一覧には出ないのに通知は来る、
/// という食い違いを作らない）。一時ファイル（.tmp）も外す。
pub fn is_relevant(root: &Path, path: &Path) -> bool {
    if !crate::vault::is_markdown(path) && !crate::vault::is_locked_note(path) {
        return false;
    }
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let mut components = relative.components().peekable();
    while let Some(component) = components.next() {
        let std::path::Component::Normal(name) = component else {
            return false;
        };
        // フォルダ成分に scan と同じ除外規則を当てる（最後の成分はファイル名）
        if components.peek().is_some() {
            let name = name.to_str().unwrap_or("");
            if crate::vault::is_skipped(name) {
                return false;
            }
        }
    }
    true
}

/// 全体を見直す合図になるイベントか（31-8）。
///
/// Finder でフォルダの名前を変えると、FSEvents は**フォルダの道だけ**を届け、中の
/// ノートの道は届けない。取りこぼしの知らせ（need_rescan）も同じく見直しで拾う
pub fn needs_rescan(root: &Path, event: &Event) -> bool {
    if event.need_rescan() {
        return true;
    }
    let structural = matches!(
        event.kind,
        EventKind::Create(CreateKind::Any | CreateKind::Folder | CreateKind::Other)
            | EventKind::Remove(RemoveKind::Any | RemoveKind::Folder | RemoveKind::Other)
            | EventKind::Modify(ModifyKind::Name(_))
    );
    structural
        && event
            .paths
            .iter()
            .any(|path| could_be_folder(root, &event_path(root, path)))
}

/// 一覧に出るフォルダ（だったかもしれない）道か。もう無い道は種類を確かめられない
/// ので、ノートの名前でなければフォルダとみなす（外れても見直して何も出ないだけ）
fn could_be_folder(root: &Path, path: &Path) -> bool {
    let Ok(relative) = path.strip_prefix(root) else {
        return false;
    };
    let listed = relative.components().all(|component| match component {
        std::path::Component::Normal(name) => {
            !crate::vault::is_skipped(name.to_str().unwrap_or(""))
        }
        _ => false,
    });
    if relative.as_os_str().is_empty() || !listed {
        return false;
    }
    path.is_dir()
        || (!path.exists()
            && !crate::vault::is_markdown(path)
            && !crate::vault::is_locked_note(path))
}

/// 索引を差分で見直し、消えたノートの道を返す。何も変わっていなければ None
pub fn rescan(vault: &Vault, db: &mut IndexDb) -> rusqlite::Result<Option<Vec<PathBuf>>> {
    let paths = |db: &IndexDb| -> rusqlite::Result<HashSet<String>> {
        Ok(db.list_notes()?.into_iter().map(|note| note.path).collect())
    };
    let before = paths(db)?;
    let result = db.sync(vault)?;
    if result.added + result.updated + result.removed == 0 {
        return Ok(None);
    }
    let after = paths(db)?;
    let mut gone: Vec<PathBuf> = before
        .difference(&after)
        .map(|path| vault.root().join(path))
        .collect();
    gone.sort();
    Ok(Some(gone))
}

/// 続けて届く合図をまとめる間。フォルダの改名は旧と新で 2 つ以上届く
const RESCAN_QUIET: Duration = Duration::from_millis(500);
/// 届き続けても、これだけ経ったら一度見直す
const RESCAN_LONGEST: Duration = Duration::from_secs(5);

/// 合図（`requests`）が静まるのを待って見直す。送り手（監視）が止まれば終わる
fn rescan_loop(
    requests: Receiver<()>,
    root: &Path,
    suppressor: &Suppressor,
    gate: &Mutex<()>,
    report: impl Fn(Report),
) {
    while requests.recv().is_ok() {
        let first = Instant::now();
        while first.elapsed() < RESCAN_LONGEST && requests.recv_timeout(RESCAN_QUIET).is_ok() {}
        let vault = Vault::new(root);
        let outcome = {
            // 全走査は 1 本ずつ（vault_open・フォルダの改名と同じ鍵）
            let _serialized = gate
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            IndexDb::open(&vault.local_dir()).and_then(|mut db| rescan(&vault, &mut db))
        };
        match outcome {
            Ok(None) => {}
            Ok(Some(gone)) => {
                // 開いているノートが消えたことは、フロントがこの通知で知る。自分が
                // 動かした直後のものは除く（単体のイベントと同じ扱い）
                for path in gone.iter().filter(|path| !suppressor.is_suppressed(path)) {
                    report(Report::Note(ChangePayload {
                        path: path.to_string_lossy().into_owned(),
                        kind: "removed",
                    }));
                }
                report(Report::Index);
            }
            Err(error) => eprintln!("フォルダの変化を索引へ反映できなかった: {error}"),
        }
    }
}

/// 監視が見つけたこと
pub enum Report {
    /// 1 つのノートが変わった・消えた
    Note(ChangePayload),
    /// 索引をまとめて見直した（一覧を引き直す）
    Index,
}

#[derive(Clone, serde::Serialize)]
pub struct ChangePayload {
    pub path: String,
    pub kind: &'static str,
}

/// vault の再帰監視を開始し、見つけたことを Tauri イベントで流す。返った watcher を
/// 保持している間だけ生きる（drop で止まるので、新しい vault を開いたら置き換える
/// だけでよい）。ここは橋渡しだけ（T3 の例外部分）で、中身は `watch` にある
pub fn start(
    app: tauri::AppHandle,
    root: PathBuf,
    suppressor: Arc<Suppressor>,
    gate: Arc<Mutex<()>>,
) -> notify::Result<RecommendedWatcher> {
    watch(root, suppressor, gate, move |report| {
        let _ = match report {
            Report::Note(change) => app.emit("vault-changed", change),
            Report::Index => app.emit("index-updated", ()),
        };
    })
}

/// 監視の本体。Tauri を知らない
pub fn watch(
    root: PathBuf,
    suppressor: Arc<Suppressor>,
    gate: Arc<Mutex<()>>,
    report: impl Fn(Report) + Clone + Send + 'static,
) -> notify::Result<RecommendedWatcher> {
    let watch_root = root.clone();
    let (request_rescan, requests) = channel();
    {
        // 見直しは別のスレッドで。監視のコールバックを塞ぐとイベントを取りこぼす
        let (root, suppressor, report) = (root.clone(), suppressor.clone(), report.clone());
        std::thread::spawn(move || rescan_loop(requests, &root, &suppressor, &gate, report));
    }
    // 接続は使い回す（コールバックは単一スレッド）。イベントごとに開き直すと
    // PRAGMA + CREATE TABLE 一式が毎回走り、git checkout や同期クライアントの
    // 一括変更で詰まって FSEvents の取りこぼしにつながる（レビュー 2026-09-04）。
    // 失敗したら捨てて、次のイベントで開き直す
    let mut connection: Option<IndexDb> = None;
    let real_root = root.canonicalize().unwrap_or_else(|_| root.clone());
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let Ok(mut event) = result else { return };
        for path in &mut event.paths {
            *path = under_opened_root(&root, &real_root, path);
        }
        if needs_rescan(&root, &event) {
            let _ = request_rescan.send(());
        }
        for path in event.paths {
            let path = event_path(&root, &path);
            if !is_relevant(&root, &path) || suppressor.is_suppressed(&path) {
                continue;
            }
            // FSEvents は改名・削除・編集を同じ顔で届けることがあるので、
            // 今そこに在るかどうかで分類する
            let kind = if path.exists() { "changed" } else { "removed" };
            // 索引はここで直接追従させる（vault_open の全体同期を
            // 待たない）。失敗しても通知は流す — 表示の更新が先
            let vault = Vault::new(&root);
            if connection.is_none() {
                connection = IndexDb::open(&vault.local_dir()).ok();
            }
            let updated = match connection.as_mut() {
                Some(db) => {
                    if kind == "changed" {
                        db.upsert(&vault, &path)
                    } else {
                        db.remove(&vault, &path)
                    }
                }
                None => Err(rusqlite::Error::InvalidQuery),
            };
            if let Err(error) = updated {
                eprintln!("外部変更を索引へ反映できなかった: {error}");
                connection = None; // 壊れた接続を握り続けない
            }
            report(Report::Note(ChangePayload {
                path: path.to_string_lossy().into_owned(),
                kind,
            }));
        }
    })?;
    watcher.watch(&watch_root, RecursiveMode::Recursive)?;
    Ok(watcher)
}

#[cfg(test)]
// テスト名は日本語で書く。固有名（Finder / URL / Shift_JIS など）を小文字に
// 崩さないため、snake_case の警告はこの mod だけ黙らせる（15-3）
#[allow(non_snake_case)]
mod tests {
    use super::*;
    use crate::vault::{MANAGED_DIR, TRASH_DIR};

    #[test]
    fn test_suppressor_直後は抑制され窓を過ぎると解ける() {
        let path = Path::new("/v/a.md");
        let live = Suppressor::new(Duration::from_secs(60));
        live.mark(path);
        assert!(live.is_suppressed(path));

        let expired = Suppressor::new(Duration::ZERO);
        expired.mark(path);
        assert!(!expired.is_suppressed(path));
    }

    #[test]
    fn test_suppressor_NFDとNFCを同じパスとして扱う() {
        // 自分は NFC で書き、FSEvents は書き手（Cocoa）の NFD で届けることがある
        let suppressor = Suppressor::default();
        suppressor.mark(Path::new("/v/プロジェクト.md"));
        assert!(suppressor.is_suppressed(Path::new("/v/フ\u{309A}ロシ\u{3099}ェクト.md")));
    }

    #[test]
    fn test_event_path_相対部分をNFCに揃えて届ける() {
        let root = Path::new("/v");
        assert_eq!(
            event_path(root, Path::new("/v/a/フ\u{309A}.md")),
            PathBuf::from("/v/a/プ.md")
        );
    }

    #[test]
    fn test_suppressor_記録していないパスは抑制しない() {
        let suppressor = Suppressor::new(Duration::from_secs(60));
        suppressor.mark(Path::new("/v/a.md"));
        assert!(!suppressor.is_suppressed(Path::new("/v/b.md")));
    }

    #[test]
    fn test_is_relevant_vault内のmarkdownだけを通す() {
        let root = Path::new("/v");
        assert!(is_relevant(root, Path::new("/v/a.md")));
        assert!(is_relevant(root, Path::new("/v/sub/深い.markdown")));
        assert!(!is_relevant(root, Path::new("/v/a.txt")));
        assert!(!is_relevant(root, Path::new("/other/a.md")));
    }

    #[test]
    fn test_is_relevant_scanと同じ除外規則を使う() {
        let root = Path::new("/v");
        assert!(!is_relevant(root, &root.join(TRASH_DIR).join("a.md")));
        assert!(!is_relevant(root, &root.join(MANAGED_DIR).join("a.md")));
        assert!(!is_relevant(root, Path::new("/v/attachments/a.md")));
        assert!(!is_relevant(root, Path::new("/v/templates/a.md")));
        assert!(!is_relevant(root, Path::new("/v/.hidden/a.md")));
        assert!(!is_relevant(root, Path::new("/v/sub/.hidden/a.md")));
    }

    #[test]
    fn test_is_relevant_一時ファイルと隠しファイルを外す() {
        let root = Path::new("/v");
        assert!(!is_relevant(root, Path::new("/v/.a.md.x1y2.tmp")));
        assert!(!is_relevant(root, Path::new("/v/.DS_Store")));
    }

    #[test]
    fn test_施錠ノートの変化も知らせる() {
        // 一覧に出るものの変化は届ける（scan と scan_locked の和に揃える。13-2）
        let root = Path::new("/v");
        assert!(is_relevant(root, Path::new("/v/秘密.md.enc")));
        assert!(!is_relevant(root, Path::new("/v/秘密.enc")));
    }

    // ---------------------------------------------- フォルダごとの変化（31-8）

    use crate::test_support::{blank_note, temp_vault};
    use notify::event::{DataChange, Flag, RenameMode};

    fn renamed(path: PathBuf) -> Event {
        Event::new(EventKind::Modify(ModifyKind::Name(RenameMode::Any))).add_path(path)
    }

    #[test]
    fn test_needs_rescan_フォルダの改名と出現と削除で見直す() {
        let (root, _vault) = temp_vault();
        std::fs::create_dir_all(root.path().join("新しい")).unwrap();
        assert!(needs_rescan(
            root.path(),
            &renamed(root.path().join("新しい"))
        ));
        // 旧い名前はもう無い。フォルダだったかは確かめられないが、見直せば分かる
        assert!(needs_rescan(
            root.path(),
            &renamed(root.path().join("旧い"))
        ));
        let gone =
            Event::new(EventKind::Remove(RemoveKind::Folder)).add_path(root.path().join("消えた"));
        assert!(needs_rescan(root.path(), &gone));
        let made =
            Event::new(EventKind::Create(CreateKind::Folder)).add_path(root.path().join("新しい"));
        assert!(needs_rescan(root.path(), &made));
    }

    #[test]
    fn test_needs_rescan_ノートや画像や除外フォルダでは見直さない() {
        let (root, _vault) = temp_vault();
        blank_note(root.path(), "a.md");
        std::fs::write(root.path().join("絵.png"), "x").unwrap();
        std::fs::create_dir_all(root.path().join("attachments")).unwrap();
        std::fs::create_dir_all(root.path().join("仕事")).unwrap();
        for name in [
            "a.md",
            "消えた.md",
            "消えた.md.enc",
            "絵.png",
            "attachments",
            ".trash",
            ".a.md.x.tmp",
        ] {
            assert!(
                !needs_rescan(root.path(), &renamed(root.path().join(name))),
                "{name}"
            );
        }
        assert!(!needs_rescan(
            root.path(),
            &renamed(root.path().to_path_buf())
        ));
        assert!(!needs_rescan(
            root.path(),
            &renamed(PathBuf::from("/other/仕事"))
        ));
        // 中身や印が変わっただけなら見直さない
        let touched = Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Any)))
            .add_path(root.path().join("仕事"));
        assert!(!needs_rescan(root.path(), &touched));
    }

    #[test]
    fn test_needs_rescan_取りこぼしの知らせでも見直す() {
        let lost = Event::new(EventKind::Other).set_flag(Flag::Rescan);
        assert!(needs_rescan(Path::new("/v"), &lost));
    }

    #[test]
    fn test_rescan_動いたフォルダの中を載せ直し_消えた道を返す() {
        let (root, vault) = temp_vault();
        blank_note(root.path(), "仕事/a.md");
        let mut db = IndexDb::open(&vault.local_dir()).unwrap();
        db.sync(&vault).unwrap();
        assert_eq!(rescan(&vault, &mut db).unwrap(), None); // 変わっていない
        std::fs::rename(root.path().join("仕事"), root.path().join("案件")).unwrap();
        let gone = rescan(&vault, &mut db).unwrap();
        assert_eq!(gone, Some(vec![vault.root().join("仕事/a.md")]));
        let paths: Vec<_> = db
            .list_notes()
            .unwrap()
            .into_iter()
            .map(|n| n.path)
            .collect();
        assert_eq!(paths, ["案件/a.md"]);
    }

    #[test]
    fn test_watch_外でフォルダの名前を変えたら_索引が追いつき知らせが届く() {
        // 本物の FSEvents で通す（31-8）
        let (root, vault) = temp_vault();
        blank_note(root.path(), "仕事/a.md");
        IndexDb::open(&vault.local_dir())
            .unwrap()
            .sync(&vault)
            .unwrap();
        let real = root.path().canonicalize().unwrap();
        let (sender, reports) = channel();
        let _watcher = watch(
            real.clone(),
            Arc::new(Suppressor::default()),
            Arc::new(Mutex::new(())),
            move |report| drop(sender.send(report)),
        )
        .unwrap();
        std::fs::rename(real.join("仕事"), real.join("案件")).unwrap();
        let mut gone = Vec::new();
        // 見直しが済むと Index が届く。それまでの「消えた」を集める
        while let Report::Note(change) = reports.recv_timeout(Duration::from_secs(20)).unwrap() {
            gone.push((change.path, change.kind));
        }
        let old = real.join("仕事/a.md").to_string_lossy().into_owned();
        assert!(gone.contains(&(old, "removed")), "{gone:?}");
    }

    /// 保管フォルダの道にシンボリックリンクがあると、FSEvents は実体の道で届ける。
    /// 以前は「保管フォルダの外」と見て全部捨て、外での変更に気づかなかった（32-3）
    #[test]
    fn test_watch_リンク経由で開いた保管フォルダでも_外の変更が届く() {
        let (root, _vault) = temp_vault();
        let base = tempfile::tempdir().unwrap();
        let link = base.path().canonicalize().unwrap().join("リンク");
        std::os::unix::fs::symlink(root.path().canonicalize().unwrap(), &link).unwrap();
        // 期限は見ない（既定の 1.5 秒は、混んだ Mac だと見張りを始める間に過ぎる）
        let suppressor = Arc::new(Suppressor::new(Duration::from_secs(120)));
        suppressor.mark(&link.join("自分.md"));
        let (sender, reports) = channel();
        let _watcher = watch(
            link.clone(),
            suppressor,
            Arc::new(Mutex::new(())),
            move |report| drop(sender.send(report)),
        )
        .unwrap();
        // 自分で書いたものは、実体の道で届いても抑える
        std::fs::write(link.join("自分.md"), "# 自分\n").unwrap();
        std::fs::write(link.join("外.md"), "# 外\n").unwrap();
        let mut seen = Vec::new();
        while !seen.iter().any(|path: &String| path.ends_with("外.md")) {
            match reports.recv_timeout(Duration::from_secs(20)).unwrap() {
                Report::Note(change) => seen.push(change.path),
                Report::Index => {}
            }
        }
        // 画面が開いているノートの道（開いたときの道）と同じ字面で届く
        let want = link.join("外.md").to_string_lossy().into_owned();
        assert!(seen.contains(&want), "{seen:?}");
        assert!(
            !seen.iter().any(|path| path.ends_with("自分.md")),
            "{seen:?}"
        );
    }

    #[test]
    fn test_under_opened_root_実体の道を_開いたときの道へ戻す() {
        let opened = Path::new("/Users/me/メモ");
        let real = Path::new("/Volumes/共有/メモ\u{3099}");
        let of = |path: &str| under_opened_root(opened, real, Path::new(path));
        assert_eq!(of("/Users/me/メモ/a.md"), Path::new("/Users/me/メモ/a.md"));
        // 保管フォルダの名前の濁点が分解されて届いても同じ場所
        assert_eq!(
            of("/Volumes/共有/メモ\u{3099}/仕事/a.md"),
            Path::new("/Users/me/メモ/仕事/a.md")
        );
        assert_eq!(of("/other/a.md"), Path::new("/other/a.md"));
    }
}
