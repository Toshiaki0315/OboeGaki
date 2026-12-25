// SQLite FTS5 索引と全文検索（spec §7.3）。参照実装 storage/index_db.py の移植。
//
// 索引（`index.sqlite`）は**捨ててよいキャッシュ**（T7）。置き場は保管フォルダの外の
// 各 Mac の App Support（`Vault::local_dir`。ADR-0052 / 11-1）。削除しても
// `.md` から sync() で完全再構築できる。真実は常にファイル側にある。
//
// 日本語検索の設計（spec §7.3）:
//   - tokenize='trigram'。3 文字ずつの重なりで索引するため、日本語の
//     部分一致が形態素解析なしで動く
//   - trigram は 2 文字以下のクエリにヒットしない（「人事」「経費」等）ので、
//     3 文字未満は題・本文・パスへの LIKE にフォールバックする
//   - パス（フォルダ名）も検索対象。「日記」フォルダのノートは「日記」で
//     見つかるべき（実機フィードバック 2026-09-03）
//
// スキーマは参照実装の必要部分から育てる方針（ULID id・tags・links・pinned は
// 該当機能を移植するときに足す。索引は捨てられるので移行も作り直しでよい）。

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior};

use crate::vault::Vault;

pub const INDEX_FILE: &str = "index.sqlite";
/// スキーマの世代。合わない索引は**丸ごと捨てて作り直す**（T7: 索引は
/// 捨ててよいキャッシュなので、移行コードを書くより作り直しが正しい）。
/// 2: notes_fts の path を索引対象にし、LIKE フォールバックにも path を足した
/// 3: tags テーブルを追加（サイドバーのタグ一覧）
/// 5: links テーブルを追加（バックリンク。E-6）
/// 6: links に relation を足した（続柄。M-3）
/// 7: tasks 表（ADR-0056）
/// 8: 表の形は同じ。囲みの見分け方が変わったので、やること・タグ・リンクを拾い直す（31-5）
const SCHEMA_VERSION: i64 = 8;
/// この文字数以上なら trigram FTS、未満なら LIKE フォールバック。
const FTS_MIN_CHARS: usize = 3;
const SEARCH_LIMIT: usize = 50;
/// 一覧に出す本文の頭。参照実装 core/document.py の preview と同じ 200 文字。
const PREVIEW_CHARS: usize = 200;

/// 走査の結果（M-6 の知らせに使う）。
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct SyncResult {
    pub added: usize,
    pub updated: usize,
    pub removed: usize,
}

/// `SELECT path, title, preview, mtime_ns, pinned` の行を NoteMeta に（4 か所で同じ
/// 閉包を書いていた。19-3）
fn note_meta(row: &rusqlite::Row) -> rusqlite::Result<NoteMeta> {
    Ok(NoteMeta {
        path: row.get(0)?,
        title: row.get(1)?,
        preview: row.get(2)?,
        mtime_ms: row.get::<_, i64>(3)? / 1_000_000,
        pinned: row.get(4)?,
    })
}

/// LIKE のメタ文字（% _ \）を退避する（タグ名や検索語に入りうる）。`ESCAPE '\\'` と対
fn like_escape(text: &str) -> String {
    text.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

/// 1 ノートぶんの行を全部の表から消す。**表を足したらここに足す**（以前は 3 か所に
/// 5 行ずつ並んでいて、tasks 表のとき漏れやすい形だった。19-3）
fn purge_rows(tx: &rusqlite::Transaction<'_>, path: &str) -> rusqlite::Result<()> {
    for table in ["notes", "notes_fts", "tags", "links", "tasks"] {
        tx.execute(&format!("DELETE FROM {table} WHERE path = ?1"), [path])?;
    }
    Ok(())
}

/// 一覧に出すノートの素材（ADR-0022 系の一覧強化）。
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct NoteMeta {
    /// vault からの相対パス
    pub path: String,
    pub title: String,
    pub preview: String,
    /// ミリ秒（JS の Date と突き合わせやすい単位）
    pub mtime_ms: i64,
    /// front matter の `pinned: true`（spec §7.3。一覧の先頭固定）
    pub pinned: bool,
}

/// バックリンクの 1 件（E-6）。`context` は**指している行**そのもの。
#[derive(Debug, PartialEq, serde::Serialize)]
pub struct Backlink {
    /// vault からの相対パス
    pub path: String,
    pub title: String,
    pub context: String,
    /// 続柄（M-3）。付いていなければ空。
    pub relation: String,
}

#[derive(Debug, PartialEq, serde::Serialize)]
pub struct SearchHit {
    pub path: String,
    pub title: String,
    pub snippet: String,
}

/// 本文の頭 200 文字（front matter と先頭の H1 を除く）。
fn note_preview(text: &str) -> String {
    let mut body: Vec<&str> = Vec::new();
    let mut h1_skipped = false;
    // 閉じの無い `---` はただの線（34-18）。範囲は front_matter が決める
    for line in crate::front_matter::body(text).lines() {
        if body.is_empty() {
            if line.trim().is_empty() {
                continue;
            }
            if !h1_skipped && line.starts_with("# ") {
                h1_skipped = true;
                continue;
            }
        }
        body.push(line);
    }
    let collapsed = body.join(" ");
    let normalized = collapsed.split_whitespace().collect::<Vec<_>>().join(" ");
    normalized.chars().take(PREVIEW_CHARS).collect()
}

/// その日の 0 時（**その土地の時計で**）を epoch からのナノ秒で。
/// 更新日の絞り込みは「画面に出ている日付」で切りたいので UTC ではない。
///
/// ナノ秒で表せない日付（1677〜2262 年の外）は、**その側の果て**に倒す（25-3。
/// 昔も未来の果てに倒していたので、昔の日付で絞りの向きが逆になった）
fn day_start_ns(day: chrono::NaiveDate) -> i64 {
    use chrono::{Datelike, TimeZone};
    let beyond = if day.year() < 1970 {
        i64::MIN
    } else {
        i64::MAX
    };
    chrono::Local
        .from_local_datetime(&day.and_hms_opt(0, 0, 0).expect("0 時は必ずある"))
        .earliest()
        .and_then(|at| at.timestamp_nanos_opt())
        .unwrap_or(beyond)
}

/// 索引のキー（vault からの相対パス）。文字列としては **NFC** に揃える —
/// 同じファイルが NFC と NFD の 2 行にならないように（vault::nfc_under）。
fn key_of(relative: &Path) -> String {
    crate::vault::nfc_string(&relative.to_string_lossy())
}

/// 絶対パスを vault からの相対に。`guarded` は canonicalize 済みの実体
/// （`/var` ↔ `/private/var`、シンボリックリンクの下）を返すので、生の root で
/// 外れたら両方を実体に解いてもう一度。それでも外れるものは vault の外なので
/// Err にする — 以前は無音で何もせず、索引の更新が丸ごと素通りしていた
/// （レビュー 2026-09-24 / 21-3。history_key と同じ理由）
fn relative_key(root: &Path, absolute: &Path) -> rusqlite::Result<String> {
    if let Ok(relative) = absolute.strip_prefix(root) {
        return Ok(key_of(relative));
    }
    let real_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let real = absolute.canonicalize().unwrap_or_else(|_| {
        match (absolute.parent(), absolute.file_name()) {
            (Some(parent), Some(name)) => parent
                .canonicalize()
                .map(|p| p.join(name))
                .unwrap_or_else(|_| absolute.to_path_buf()),
            _ => absolute.to_path_buf(),
        }
    });
    real.strip_prefix(&real_root)
        .map(key_of)
        .map_err(|_| rusqlite::Error::InvalidPath(absolute.to_path_buf()))
}

fn mtime_ns(meta: &fs::Metadata) -> i64 {
    use std::os::unix::fs::MetadataExt;
    meta.mtime() * 1_000_000_000 + meta.mtime_nsec()
}

/// 1 つのトランザクションで書くノートの数（34-10）。書いている間はほかの接続
/// （ノートの作成・保存）が待つので、作り直しも細かく区切る
const SYNC_BATCH: usize = 50;

/// 更新時刻と大きさ。これが同じなら中身も同じとみなす
type Stamp = (i64, i64);

fn stamp_of(absolute: &Path) -> Option<Stamp> {
    let meta = fs::metadata(absolute).ok()?;
    Some((mtime_ns(&meta), meta.len() as i64))
}

/// 索引に入れる 1 ノート分。**読んで解くのは鍵の外、書くだけを鍵の中で**行うために
/// 分けてある（34-10）
struct Entry {
    /// キーは NFC（vault::nfc_under の説明）。監視イベントは NFD で来ることがある
    relative: String,
    title: String,
    preview: String,
    stamp: Stamp,
    pinned: bool,
    text: String,
    tags: Vec<String>,
    tasks: Vec<crate::tasks::TaskItem>,
    /// 指しているノート（行き先・続柄・その行）
    links: Vec<(String, String, String)>,
}

impl Entry {
    /// ファイルを読んで解く。読めないファイルは None（1 つのせいで全体を止めない）。
    fn read(root: &Path, absolute: &Path) -> rusqlite::Result<Option<Self>> {
        let relative = relative_key(root, absolute)?;
        // 更新時刻を**先に**取る。読んでいる間に変わったら、書く前の見直しで気づける
        let Some(stamp) = stamp_of(absolute) else {
            return Ok(None);
        };
        // **本文は decode_text で読む**（7-6）。UTF-8 でない `.md`（ポメラや
        // Windows で書いたもの）が索引から漏れると、一覧にも検索にも出ない
        let Ok(bytes) = fs::read(absolute) else {
            return Ok(None);
        };
        // 施錠ノート（13-2 / ADR-0062）は**中身を読まない**。題（ファイル名）だけを入れ、
        // 本文・プレビュー・タグ・やること・リンクは空。どの呼び手（同期・監視・保存）から
        // 来てもここで止まる
        let text = if crate::vault::is_locked_note(absolute) {
            String::new()
        } else {
            crate::vault::decode_text(&bytes)
        };
        Ok(Some(Self {
            relative,
            title: crate::vault::note_stem(absolute),
            preview: note_preview(&text),
            stamp,
            pinned: crate::front_matter::pinned(&text),
            tags: crate::tags::extract_tags(&text),
            tasks: crate::tasks::extract_tasks(&text),
            // **行き先の有無は問わない** — まだ無いノートへのリンクも、作られた瞬間に
            // 繋がるべきもの（E-6 / ADR-0011）
            links: crate::wikilink::relations(&text)
                .into_iter()
                .map(|(target, relation)| {
                    let context = crate::wikilink::context_line(&text, &target);
                    (target, relation, context)
                })
                .collect(),
            text,
        }))
    }

    fn write(&self, tx: &rusqlite::Transaction) -> rusqlite::Result<()> {
        let relative = &self.relative;
        // 題名の突き合わせ鍵。macOS のファイル名は NFD で来ることがあり、
        // 生の title と NFC 正規化済みの links.target を直接比べると
        // 繋がらない（レビュー 2026-09-04）。表示は title、結合は title_key
        let title_key = crate::wikilink::normalize(&self.title);
        tx.execute(
            "INSERT INTO notes(path, title, preview, mtime_ns, size_bytes, pinned, title_key)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(path) DO UPDATE
             SET title = ?2, preview = ?3, mtime_ns = ?4, size_bytes = ?5, pinned = ?6,
                 title_key = ?7",
            rusqlite::params![
                relative,
                self.title,
                self.preview,
                self.stamp.0,
                self.stamp.1,
                self.pinned,
                title_key
            ],
        )?;
        tx.execute("DELETE FROM notes_fts WHERE path = ?1", [relative])?;
        tx.execute(
            "INSERT INTO notes_fts(title, path, body) VALUES (?1, ?2, ?3)",
            rusqlite::params![self.title, relative, self.text],
        )?;
        tx.execute("DELETE FROM tags WHERE path = ?1", [relative])?;
        for tag in &self.tags {
            tx.execute(
                "INSERT OR IGNORE INTO tags(path, tag) VALUES (?1, ?2)",
                rusqlite::params![relative, tag],
            )?;
        }
        // やること（ADR-0056）。完了も載せる（一覧に出すのは未完了だけ）
        tx.execute("DELETE FROM tasks WHERE path = ?1", [relative])?;
        for task in &self.tasks {
            tx.execute(
                "INSERT OR REPLACE INTO tasks(path, line, text, done, due)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![relative, task.line as i64, task.text, task.done, task.due],
            )?;
        }
        tx.execute("DELETE FROM links WHERE path = ?1", [relative])?;
        for (target, relation, context) in &self.links {
            tx.execute(
                "INSERT OR IGNORE INTO links(path, target, context, relation)
                 VALUES (?1, ?2, ?3, ?4)",
                rusqlite::params![relative, target, context, relation],
            )?;
        }
        Ok(())
    }
}

/// 読んでおいたノートを書く。読んでから鍵を取るまでに変わっていたら読み直す —
/// ほかの接続が入れた新しい中身を、古い中身で上書きしない。消えていれば何もしない
fn write_latest(
    tx: &rusqlite::Transaction,
    root: &Path,
    absolute: &Path,
    entry: &Entry,
) -> rusqlite::Result<()> {
    if stamp_of(absolute) == Some(entry.stamp) {
        return entry.write(tx);
    }
    match Entry::read(root, absolute)? {
        Some(latest) => latest.write(tx),
        None => Ok(()),
    }
}

/// 索引の表。無ければ作る
const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS notes (
    path       TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    preview    TEXT NOT NULL,
    mtime_ns   INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    pinned     INTEGER NOT NULL DEFAULT 0,
    title_key  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_notes_title_key ON notes(title_key);
CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
    title,
    path,
    body,
    tokenize = 'trigram'
);
CREATE TABLE IF NOT EXISTS tags (
    path TEXT NOT NULL,
    tag  TEXT NOT NULL,
    PRIMARY KEY (path, tag)
);
CREATE INDEX IF NOT EXISTS idx_tags_tag ON tags(tag);
CREATE TABLE IF NOT EXISTS links (
    path     TEXT NOT NULL,
    target   TEXT NOT NULL,
    context  TEXT NOT NULL,
    -- 続柄（M-3）。**同じ相手を別の続柄で指せる**ので主キーに入れる
    relation TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (path, target, relation)
);
CREATE INDEX IF NOT EXISTS idx_links_target ON links(target COLLATE NOCASE);
-- やること（ADR-0056）。行番号は 0 始まり、due は YYYY-MM-DD か NULL
CREATE TABLE IF NOT EXISTS tasks (
    path TEXT NOT NULL,
    line INTEGER NOT NULL,
    text TEXT NOT NULL,
    done INTEGER NOT NULL,
    due  TEXT,
    PRIMARY KEY (path, line)
);
CREATE INDEX IF NOT EXISTS idx_tasks_open ON tasks(done, due);";

/// 索引の版と形が、この版のものか
fn is_current(conn: &Connection) -> rusqlite::Result<bool> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    // **世代番号だけを信じない。** 起動時は複数の接続（背景同期・一覧・
    // watcher）が同時にここを通り、非トランザクションだった移行が交錯して
    // 「user_version は新しいのに notes は旧形」が焼き付いたことがある
    //（実機 2026-09-04。IF NOT EXISTS が旧テーブルを残すため、以後の
    // open が全部失敗して vault が開けなくなった）。形も見る
    let columns: i64 = conn.query_row(
        "SELECT COUNT(*) FROM pragma_table_info('notes') WHERE name = 'title_key'",
        [],
        |row| row.get(0),
    )?;
    Ok(version == SCHEMA_VERSION && columns == 1)
}

/// 古い形式の索引を捨てて作り直す（索引は捨ててよいキャッシュ。T7）。
///
/// **鍵を取ってから、もう一度確かめる**（34-19）。起動時は複数の接続が同時に
/// 「古い」と見る。待っている間に先の 1 本が作り直して埋めていたら、落とすのは
/// 埋まったばかりの表になる。表を作るところまで同じトランザクションで行う
fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !is_current(&tx)? {
        tx.execute_batch(&format!(
            "DROP TABLE IF EXISTS notes;
             DROP TABLE IF EXISTS notes_fts;
             DROP TABLE IF EXISTS tags;
             DROP TABLE IF EXISTS links;
             DROP TABLE IF EXISTS tasks;
             PRAGMA user_version = {SCHEMA_VERSION};"
        ))?;
        tx.execute_batch(SCHEMA)?;
    }
    tx.commit()
}

/// やること一覧の 1 行（ADR-0056）
#[derive(Debug, Clone, serde::Serialize)]
pub struct TaskRow {
    /// vault からの相対パス
    pub path: String,
    pub line: usize,
    pub text: String,
    pub due: Option<String>,
    pub mtime_ms: i64,
}

pub struct IndexDb {
    conn: Connection,
}

impl IndexDb {
    /// 置き場（`Vault::local_dir`。各 Mac のもの）の索引を開く（無ければ置き場ごと作る）。
    /// スキーマの世代が合わなければ捨てて作り直す（次の sync が埋め直す）。
    pub fn open(local_dir: &Path) -> rusqlite::Result<Self> {
        // App Support の下の置き場は、初めて開く保管フォルダではまだ無い
        let _ = std::fs::create_dir_all(local_dir);
        let mut conn = Connection::open(local_dir.join(INDEX_FILE))?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        // 背景同期と watcher の更新が同時に走っても SQLITE_BUSY で落とさない
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        if !is_current(&conn)? {
            migrate(&mut conn)?;
        }
        conn.execute_batch(SCHEMA)?;
        Ok(Self { conn })
    }

    /// vault と索引の差分同期。(mtime_ns, size_bytes) が一致する行は触らない。
    /// 読めないファイルは飛ばす（1 つのせいで全体を止めない）。
    ///
    /// 何が増えて・変わって・消えたかを返す。**「何も起きなかった」と
    /// 「壊れている」を分ける**ため — 手で同期した人には、変わらなかった
    /// ことをはっきり言わないと失敗と区別が付かない。
    pub fn sync(&mut self, vault: &Vault) -> rusqlite::Result<SyncResult> {
        self.sync_with(vault, || {})
    }

    /// `sync` の本体。`before_write` は鍵を取る直前に呼ぶ（テストが、ほかの接続の
    /// 割り込みをそこに挟む）
    fn sync_with(
        &mut self,
        vault: &Vault,
        mut before_write: impl FnMut(),
    ) -> rusqlite::Result<SyncResult> {
        let root = vault.root().to_path_buf();
        let mut existing: HashMap<String, Stamp> = HashMap::new();
        {
            let mut statement = self
                .conn
                .prepare("SELECT path, mtime_ns, size_bytes FROM notes")?;
            let rows = statement.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get(1)?, row.get(2)?))
            })?;
            for row in rows {
                let (path, mtime, size) = row?;
                existing.insert(path, (mtime, size));
            }
        }
        let mut seen: HashSet<String> = HashSet::new();
        let mut changed: Vec<PathBuf> = Vec::new();
        let mut result = SyncResult::default();
        // 施錠ノートも一覧に載せる（題だけ。Entry::read が中身を読まない）
        for absolute in vault.scan().into_iter().chain(vault.scan_locked()) {
            let Ok(relative) = absolute.strip_prefix(&root) else {
                continue;
            };
            let relative = key_of(relative);
            let Some(stamp) = stamp_of(&absolute) else {
                continue;
            };
            match existing.get(&relative) {
                Some(known) if *known == stamp => {} // 変わっていない
                known => {
                    if known.is_some() {
                        result.updated += 1;
                    } else {
                        result.added += 1;
                    }
                    changed.push(absolute);
                }
            }
            seen.insert(relative);
        }
        for chunk in changed.chunks(SYNC_BATCH) {
            let mut entries = Vec::with_capacity(chunk.len());
            for absolute in chunk {
                if let Some(entry) = Entry::read(&root, absolute)? {
                    entries.push((absolute, entry));
                }
            }
            before_write();
            let tx = self.write_transaction()?;
            for (absolute, entry) in &entries {
                write_latest(&tx, &root, absolute, entry)?;
            }
            tx.commit()?;
        }
        let gone: Vec<(&String, &Stamp)> = existing
            .iter()
            .filter(|(path, _)| !seen.contains(*path))
            .collect();
        result.removed = gone.len();
        for chunk in gone.chunks(SYNC_BATCH) {
            before_write();
            let tx = self.write_transaction()?;
            for (path, stamp) in chunk {
                // 走査のあとでほかの接続が入れ直していたら（ゴミ箱から戻したなど）残す
                let now: Option<Stamp> = tx
                    .query_row(
                        "SELECT mtime_ns, size_bytes FROM notes WHERE path = ?1",
                        [path],
                        |row| Ok((row.get(0)?, row.get(1)?)),
                    )
                    .optional()?;
                if now == Some(**stamp) {
                    purge_rows(&tx, path)?;
                }
            }
            tx.commit()?;
        }
        Ok(result)
    }

    /// 書くためのトランザクション。**初めから書き手の鍵を取る** — 読んでから書く形だと、
    /// 途中で鍵を取り直すときに待たずに失敗することがある
    fn write_transaction(&mut self) -> rusqlite::Result<rusqlite::Transaction<'_>> {
        self.conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
    }

    /// 索引を捨てて全部読み直す（M-6「索引を作り直す」）。
    ///
    /// **捨ててよいのは索引だけ**（T7 / ADR-0023）。`.md` も
    /// `.OboeGaki/history/` も触らない。差分同期で拾えない「索引そのものが
    /// 疑わしい」ときの最後の手段で、ノートの数だけ時間がかかる。
    pub fn rebuild(&mut self, vault: &Vault) -> rusqlite::Result<SyncResult> {
        self.conn.execute_batch(
            "DELETE FROM notes;
             DELETE FROM notes_fts;
             DELETE FROM tags;
             DELETE FROM links;
             DELETE FROM tasks;",
        )?;
        self.sync(vault)
    }

    /// 一覧の素材を返す。並び順はフロント側の持ち物（設定で切り替える）。
    pub fn list_notes(&self) -> rusqlite::Result<Vec<NoteMeta>> {
        let mut statement = self
            .conn
            .prepare("SELECT path, title, preview, mtime_ns, pinned FROM notes")?;
        let rows = statement.query_map([], note_meta)?;
        rows.collect()
    }

    /// 1 ファイルを索引から外す（ゴミ箱移動・改名の旧パス・外部削除）。
    pub fn remove(&mut self, vault: &Vault, absolute: &Path) -> rusqlite::Result<()> {
        let relative = relative_key(vault.root(), absolute)?;
        let tx = self.conn.transaction()?;
        purge_rows(&tx, &relative)?;
        tx.commit()
    }

    /// タグと件数（多い順 → 名前順）。サイドバーのタグ一覧の素材。
    #[cfg(test)]
    pub fn tag_list(&self) -> rusqlite::Result<Vec<(String, i64)>> {
        let mut statement = self.conn.prepare(
            "SELECT tag, COUNT(*) AS uses FROM tags
             GROUP BY tag ORDER BY uses DESC, tag ASC",
        )?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect()
    }

    /// タグの使われ方を（ノートの道, タグ）の組で全部返す。呼ぶ側が
    /// ノート単位で選り分けたいとき用（MCP は見せない場所を落としてから数える）
    pub fn tag_uses(&self) -> rusqlite::Result<Vec<(String, String)>> {
        let mut statement = self.conn.prepare("SELECT path, tag FROM tags")?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect()
    }

    /// 未完了のやること（ADR-0056）。期限が近い順、無期限は後ろ、同じなら
    /// ノートの更新が新しい順
    pub fn open_tasks(&self) -> rusqlite::Result<Vec<TaskRow>> {
        let mut statement = self.conn.prepare(
            "SELECT tasks.path, tasks.line, tasks.text, tasks.due, notes.mtime_ns
             FROM tasks JOIN notes ON notes.path = tasks.path
             WHERE tasks.done = 0
             ORDER BY (tasks.due IS NULL) ASC, tasks.due ASC, notes.mtime_ns DESC, tasks.line ASC",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(TaskRow {
                path: row.get(0)?,
                line: row.get::<_, i64>(1)? as usize,
                text: row.get(2)?,
                due: row.get(3)?,
                mtime_ms: row.get::<_, i64>(4)? / 1_000_000,
            })
        })?;
        rows.collect()
    }

    /// そのタグ、または配下のタグ（`work` に対する `work/会議`）を持つノート。
    /// サイドバーのタグクリックはこれで絞る — 全文検索で `#work` を探すと
    /// 本文に「#workshop」と書いただけのノートまで拾ってしまう（C-4）。
    ///
    /// tags 表には本文に現れたタグだけを入れてある（祖先は入れない。タグ一覧に
    /// 本文のどこにも無い名前が並ぶのを避けるため）ので、配下は前方一致で拾う。
    pub fn notes_with_tag(&self, tag: &str) -> rusqlite::Result<Vec<NoteMeta>> {
        let normalized = crate::tags::normalize(tag);
        if normalized.is_empty() {
            return Ok(Vec::new());
        }
        // LIKE のメタ文字（% _ \）はタグ名に入りうるので必ず退避する
        let escaped = like_escape(&normalized);
        let descendants = format!("{escaped}/%");
        let mut statement = self.conn.prepare(
            "SELECT notes.path, notes.title, notes.preview, notes.mtime_ns, notes.pinned
             FROM notes JOIN tags ON tags.path = notes.path
             WHERE tags.tag = ?1 OR tags.tag LIKE ?2 ESCAPE '\\'
             GROUP BY notes.path",
        )?;
        let rows = statement.query_map(rusqlite::params![normalized, descendants], note_meta)?;
        rows.collect()
    }

    /// そのフォルダ**直下**のノート（ADR-0024 追記 4）。
    ///
    /// **子孫は含めない。** ルートだけ非再帰でサブフォルダは再帰、という
    /// 食い違いを避ける。Finder と同じで、選んだフォルダの中身が出る。
    /// 空文字は直下。
    pub fn notes_in_folder(&self, folder: &str) -> rusqlite::Result<Vec<NoteMeta>> {
        let cleaned = folder.trim_matches('/');
        let sql = if cleaned.is_empty() {
            "SELECT path, title, preview, mtime_ns, pinned FROM notes
             WHERE instr(path, '/') = 0"
        } else {
            // 区切りまで含めて前方一致する（`仕事` で `仕事場/` を拾わない）。
            // 残りに区切りが無いものだけが直下
            "SELECT path, title, preview, mtime_ns, pinned FROM notes
             WHERE substr(path, 1, length(?1) + 1) = ?1 || '/'
               AND instr(substr(path, length(?1) + 2), '/') = 0"
        };
        let mut statement = self.conn.prepare(sql)?;
        let to_meta = note_meta;
        let rows = if cleaned.is_empty() {
            statement.query_map([], to_meta)?
        } else {
            statement.query_map([cleaned], to_meta)?
        };
        rows.collect()
    }

    /// その題名を `[[…]]` で指しているノート（E-6）。
    ///
    /// **大小は無視する**（`COLLATE NOCASE`）。開くときの解決が無視する以上、
    /// 逆から引くときも同じでないと片道になる。日本語には大小が無いので
    /// 効くのは英字だけ。空白のゆれは `wikilink::normalize` が吸収する。
    pub fn backlinks(&self, title: &str) -> rusqlite::Result<Vec<Backlink>> {
        let target = crate::wikilink::normalize(title);
        if target.is_empty() {
            return Ok(Vec::new());
        }
        let mut statement = self.conn.prepare(
            "SELECT notes.path, notes.title, links.context, links.relation
             FROM notes JOIN links ON links.path = notes.path
             WHERE links.target = ?1 COLLATE NOCASE",
        )?;
        let rows = statement.query_map([target], |row| {
            Ok(Backlink {
                path: row.get(0)?,
                title: row.get(1)?,
                context: row.get(2)?,
                relation: row.get(3)?,
            })
        })?;
        rows.collect()
    }

    /// 関係するノートを強い順に、題名を添えて（GUI と MCP が別々に組んでいた
    /// 「signals → rank → titles_for」を 1 本に。19-3）。`keep` で落とす鍵は根拠の段で
    /// 除く — 並べたあとで落とすと limit がそのぶん減る
    pub fn related_notes(
        &self,
        relative: &str,
        title: &str,
        limit: usize,
        keep: impl Fn(&str) -> bool,
    ) -> rusqlite::Result<Vec<(crate::related::Related, Option<String>)>> {
        let signals: Vec<crate::related::Signal> = self
            .related_signals(relative, title)?
            .into_iter()
            .filter(|signal| keep(&signal.key))
            .collect();
        let ranked = crate::related::rank(&signals, relative, limit);
        let keys: Vec<String> = ranked.iter().map(|item| item.key.clone()).collect();
        let mut titles = self.titles_for(&keys)?;
        Ok(ranked
            .into_iter()
            .map(|item| {
                let found = titles.remove(&item.key);
                (item, found)
            })
            .collect())
    }

    /// 関連するノートの根拠を索引から集める（L-3）。
    ///
    /// **モデルは通さない。** 関係の根拠は索引の中にある（`[[…]]` の
    /// 指し合い・同じタグ・題名の言及）。並べ方は `related::rank`。
    pub fn related_signals(
        &self,
        path: &str,
        title: &str,
    ) -> rusqlite::Result<Vec<crate::related::Signal>> {
        use crate::related::{Signal, LINK, SHARED_TAG, TEXT};
        let mut found = Vec::new();

        // 手で結んだものがいちばん強い: 指されている
        for back in self.backlinks(title)? {
            found.push(Signal {
                key: back.path,
                reason: "このノートを指している".to_string(),
                weight: LINK,
            });
        }
        // 指している（題名で引き当てる。まだ無いノートは相手が居ない）
        let mut statement = self.conn.prepare(
            "SELECT other.path, links.target FROM links
             JOIN notes AS other ON other.title_key = links.target COLLATE NOCASE
             WHERE links.path = ?1",
        )?;
        let rows = statement.query_map([path], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (other, target) = row?;
            found.push(Signal {
                key: other,
                reason: format!("[[{target}]] で指している"),
                weight: LINK,
            });
        }
        // 同じタグ
        let mut statement = self.conn.prepare(
            "SELECT other.path, mine.tag FROM tags AS mine
             JOIN tags AS other ON other.tag = mine.tag
             WHERE mine.path = ?1 AND other.path <> ?1",
        )?;
        let rows = statement.query_map([path], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (other, tag) = row?;
            found.push(Signal {
                key: other,
                reason: format!("同じタグ #{tag}"),
                weight: SHARED_TAG,
            });
        }
        // 題名が本文に出てくる（手で結んでいなくても言及は関係の印）
        if !title.is_empty() {
            for hit in self.search(title)? {
                found.push(Signal {
                    key: hit.path,
                    reason: "題名が本文に出てくる".to_string(),
                    weight: TEXT,
                });
            }
        }
        Ok(found)
    }

    /// 題名 → 指している先（と続柄）の対応（M-2 のリンクの図）。
    ///
    /// **図は索引から作る。** 本文を全部読み直すと 5,000 ノートで待たされる。
    pub fn link_map(&self) -> rusqlite::Result<Vec<(String, String, String)>> {
        let mut statement = self.conn.prepare(
            "SELECT notes.title_key, links.target, links.relation
             FROM notes JOIN links ON links.path = notes.path",
        )?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        rows.collect()
    }

    /// 指定パスの題名だけを引く（related の表示用）。
    /// `list_notes` は preview 込みの全件読みで、8 件のために 5,000 行を
    /// 読むのは無駄が大きい（レビュー 2026-09-04）。
    pub fn titles_for(
        &self,
        paths: &[String],
    ) -> rusqlite::Result<std::collections::HashMap<String, String>> {
        let mut out = std::collections::HashMap::new();
        if paths.is_empty() {
            return Ok(out);
        }
        let holes = vec!["?"; paths.len()].join(",");
        let mut statement = self.conn.prepare(&format!(
            "SELECT path, title FROM notes WHERE path IN ({holes})"
        ))?;
        let rows = statement.query_map(rusqlite::params_from_iter(paths.iter()), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (path, title) = row?;
            out.insert(path, title);
        }
        Ok(out)
    }

    /// 1 ファイルだけ索引を更新する（自動保存の後追い用）。
    /// 全体の整合は vault_open 時の sync が取り直すので、ここは速さ優先。
    pub fn upsert(&mut self, vault: &Vault, absolute: &Path) -> rusqlite::Result<()> {
        let root = vault.root();
        let Some(entry) = Entry::read(root, absolute)? else {
            return Ok(());
        };
        let tx = self.write_transaction()?;
        write_latest(&tx, root, absolute, &entry)?;
        tx.commit()
    }

    /// ハイブリッド検索。返りは vault からの相対パス。
    ///
    /// 問い合わせは `search_query::parse` が読む（`#タグ` と
    /// `after:` / `before:` で絞れる。書き方は本文と同じ）。
    pub fn search(&self, query: &str) -> rusqlite::Result<Vec<SearchHit>> {
        let parsed = crate::search_query::parse(query);
        let (filters, mut params) = self.filter_clause(&parsed);
        if parsed.text.is_empty() {
            if !parsed.has_filters() {
                return Ok(Vec::new());
            }
            // 絞り込みだけを書いたのに何も出ないと、打ち間違えたように見える。
            // 並びは一覧と同じ（ピン留め → 更新順）
            let sql = format!(
                "SELECT path, title, preview FROM notes
                 WHERE 1 = 1{filters}
                 ORDER BY pinned DESC, mtime_ns DESC LIMIT ?"
            );
            params.push(Box::new(SEARCH_LIMIT as i64));
            return self.hits(&sql, params);
        }
        if parsed.text.chars().count() >= FTS_MIN_CHARS {
            // フレーズとして引用符で包む（FTS クエリ構文の注入を避ける）
            let phrase = format!("\"{}\"", parsed.text.replace('"', "\"\""));
            let sql = format!(
                "SELECT notes.path, notes.title, snippet(notes_fts, 2, '', '', '…', 12)
                 FROM notes_fts JOIN notes ON notes.path = notes_fts.path
                 WHERE notes_fts MATCH ?{filters}
                 ORDER BY rank LIMIT ?"
            );
            let mut bound: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(phrase)];
            bound.extend(params);
            bound.push(Box::new(SEARCH_LIMIT as i64));
            self.hits(&sql, bound)
        } else {
            // trigram は 2 文字以下にヒットしないので LIKE に切り替える。本文も見る —
            // 「人事」「経費」のような 2 文字の語は日本語では普通の検索で、冒頭だけ
            // 見ていると奥にあるものが黙って漏れた（31-10）。表を頭から舐めるが、
            // 実測は docs/bench.md。題に当たったものを先に出し、冒頭に無い語は
            // 当たった所を見せる（lower は LIKE と同じく英字だけを寄せる）
            let like = format!("%{}%", like_escape(&parsed.text));
            let sql = format!(
                "SELECT notes.path, notes.title,
                        CASE WHEN notes.preview LIKE ?1 ESCAPE '\\'
                               OR instr(lower(notes_fts.body), lower(?2)) = 0
                             THEN notes.preview
                             ELSE '…' || replace(substr(notes_fts.body,
                                    max(1, instr(lower(notes_fts.body), lower(?2)) - 20), 60),
                                    char(10), ' ') || '…'
                        END
                 FROM notes_fts CROSS JOIN notes ON notes.path = notes_fts.path
                 WHERE (notes.title LIKE ?1 ESCAPE '\\'
                     OR notes_fts.body LIKE ?1 ESCAPE '\\'
                     OR notes.path LIKE ?1 ESCAPE '\\'){filters}
                 ORDER BY notes.title LIKE ?1 ESCAPE '\\' DESC, notes.title LIMIT ?"
            );
            let mut bound: Vec<Box<dyn rusqlite::ToSql>> =
                vec![Box::new(like), Box::new(parsed.text.clone())];
            bound.extend(params);
            bound.push(Box::new(SEARCH_LIMIT as i64));
            self.hits(&sql, bound)
        }
    }

    /// タグと期間の絞り（AND）。`notes` を参照する句なので、`notes` を
    /// 含む問い合わせにだけ足せる。
    ///
    /// タグは 1 つにつき 1 つの `EXISTS` を並べる（`idx_tags_tag` がそのまま
    /// 使える）。配下のタグも当てるのはサイドバーの絞り込みと同じ規則。
    fn filter_clause(
        &self,
        parsed: &crate::search_query::SearchQuery,
    ) -> (String, Vec<Box<dyn rusqlite::ToSql>>) {
        let mut clause = String::new();
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        for tag in &parsed.tags {
            clause.push_str(
                " AND EXISTS (SELECT 1 FROM tags WHERE tags.path = notes.path
                    AND (tags.tag = ? OR tags.tag LIKE ? ESCAPE '\\'))",
            );
            let escaped = like_escape(tag);
            params.push(Box::new(tag.clone()));
            params.push(Box::new(format!("{escaped}/%")));
        }
        // **期間は両端を含む**（`after:2026-08-01` は 8/1 も出す）。
        // 区切りとして打つ日付は含むほうが素直
        if let Some(after) = parsed.after {
            clause.push_str(" AND notes.mtime_ns >= ?");
            params.push(Box::new(day_start_ns(after)));
        }
        if let Some(before) = parsed.before {
            // 翌日の 0 時より前。暦の果て（NaiveDate::MAX）では翌日が無いので上限を
            // 付けない（以前は `+ Duration::days(1)` があふれて panic した。24-5）
            if let Some(next) = before.succ_opt() {
                clause.push_str(" AND notes.mtime_ns < ?");
                params.push(Box::new(day_start_ns(next)));
            }
        }
        (clause, params)
    }

    fn hits(
        &self,
        sql: &str,
        params: Vec<Box<dyn rusqlite::ToSql>>,
    ) -> rusqlite::Result<Vec<SearchHit>> {
        let mut statement = self.conn.prepare(sql)?;
        let rows = statement.query_map(rusqlite::params_from_iter(params.iter()), |row| {
            Ok(SearchHit {
                path: row.get(0)?,
                title: row.get(1)?,
                snippet: row.get(2)?,
            })
        })?;
        rows.collect()
    }
}

#[cfg(test)]
// テスト名は日本語で書く。Finder / URL / Shift_JIS のような固有名を
// 小文字に崩さないため、snake_case の警告はこの mod だけ黙らせる
#[allow(non_snake_case)]
mod tests {
    use super::*;
    use crate::test_support::{note, temp_vault};
    use std::path::PathBuf;
    use tempfile::TempDir;

    fn vault_with(notes: &[(&str, &str)]) -> (TempDir, Vault) {
        let (root, vault) = temp_vault();
        for (name, text) in notes {
            note(root.path(), name, text);
        }
        (root, vault)
    }

    fn synced(vault: &Vault) -> IndexDb {
        let mut db = IndexDb::open(&vault.local_dir()).unwrap();
        db.sync(vault).unwrap();
        db
    }

    fn paths(hits: &[SearchHit]) -> Vec<&str> {
        hits.iter().map(|h| h.path.as_str()).collect()
    }

    #[test]
    fn test_open_バージョンが合っていても形が古ければ作り直す() {
        // 実機で発生（2026-09-04）: 起動時に複数の接続が同時に open を通り、
        // 「user_version は新しいのに notes は旧形」という状態が焼き付いた。
        // IF NOT EXISTS は旧テーブルを残すので、以後すべての open が
        // no such column: title_key で失敗し、vault が開けなくなる。
        // 索引は捨ててよいキャッシュ（T7）— 形が合わなければ作り直す
        let dir = TempDir::new().unwrap();
        {
            let conn = Connection::open(dir.path().join(INDEX_FILE)).unwrap();
            conn.pragma_update(None, "user_version", SCHEMA_VERSION)
                .unwrap();
            conn.execute_batch(
                "CREATE TABLE notes (
                    path TEXT PRIMARY KEY, title TEXT NOT NULL,
                    preview TEXT NOT NULL, mtime_ns INTEGER NOT NULL,
                    size_bytes INTEGER NOT NULL, pinned INTEGER NOT NULL DEFAULT 0
                );",
            )
            .unwrap();
        }
        let db = IndexDb::open(dir.path()).unwrap();
        // 新しい形で読める（title_key がある）
        db.conn
            .query_row("SELECT title_key FROM notes LIMIT 1", [], |_| Ok(()))
            .err(); // 行が無いのは構わない。列が無ければ prepare で落ちる
        let column: i64 = db
            .conn
            .query_row(
                "SELECT COUNT(*) FROM pragma_table_info('notes') WHERE name = 'title_key'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(column, 1);
    }

    #[test]
    fn test_titles_for_指定パスの題名だけを引く() {
        let (_root, vault) = vault_with(&[("a.md", "# A\n"), ("b.md", "# B\n")]);
        let db = synced(&vault);
        let titles = db.titles_for(&["a.md".to_string()]).unwrap();
        assert_eq!(titles.len(), 1);
        assert_eq!(titles.get("a.md").map(String::as_str), Some("a"));
        assert!(db.titles_for(&[]).unwrap().is_empty());
    }

    #[test]
    fn test_related_signals_NFDのファイル名でも題名の突き合わせが通る() {
        // レビュー 2026-09-04: links.target は NFC 正規化済み、notes.title は
        // 生のファイル名で、macOS の NFD ファイル名だと「指している」
        // 根拠とリンクの図だけが繋がらなかった
        let nfd = "会議か\u{3099}メモ"; // 「が」を分解した形（NFD）
        let (_root, vault) = vault_with(&[
            (&format!("{nfd}.md"), "# 会議\n"),
            ("入口.md", "[[会議がメモ]] を見よ\n"),
        ]);
        let db = synced(&vault);
        let signals = db.related_signals("入口.md", "入口").unwrap();
        // 索引のキーは NFC に揃える（ADR-0050、2026-09-09）ので、返る鍵も NFC
        assert!(
            signals.iter().any(|s| s.key == "会議がメモ.md"),
            "{signals:?}"
        );
    }

    #[test]
    fn test_link_map_NFDのファイル名でも辺が実在扱いになる() {
        let nfd = "会議か\u{3099}メモ";
        let (_root, vault) = vault_with(&[
            (&format!("{nfd}.md"), "# 会議\n"),
            ("入口.md", "[[会議がメモ]]\n"),
        ]);
        let db = synced(&vault);
        let map = db.link_map().unwrap();
        // 図の側は title を鍵に繋ぐので、正規化した鍵で返ること
        assert!(
            map.iter()
                .any(|(from, to, _)| from == "入口" && to == "会議がメモ"),
            "{map:?}"
        );
    }

    #[test]
    fn test_list_notes_pinnedがfront_matterから一覧に載る() {
        let (_root, vault) = vault_with(&[
            ("留めた.md", "---\npinned: true\n---\n# 留めた\n"),
            ("普通.md", "# 普通\n"),
        ]);
        let db = synced(&vault);
        let notes = db.list_notes().unwrap();
        let pinned: Vec<(&str, bool)> = notes.iter().map(|n| (n.path.as_str(), n.pinned)).collect();
        assert!(pinned.contains(&("留めた.md", true)));
        assert!(pinned.contains(&("普通.md", false)));
    }

    #[test]
    fn test_preview_front_matterと先頭のh1を除いた頭を返す() {
        let text = "---\ntags: [a]\n---\n# 題名\n\n本文の一行目。\n二行目。\n";
        assert_eq!(note_preview(text), "本文の一行目。 二行目。");
    }

    /// 閉じの無い `---` はただの線。最後まで front matter と見て空にしていた（34-18）
    #[test]
    fn test_preview_線で始まるだけの本文も出す() {
        assert_eq!(note_preview("---\n\n本文。\n"), "--- 本文。");
    }

    /// 書いている間は 1 本しか書けない。全部を 1 つのトランザクションにすると、その間に
    /// ノートを作る・保存する側が待たされ、5 秒を超えると索引から漏れた（34-10）
    #[test]
    fn test_sync_作り直しの合間に_ほかの接続が書ける() {
        let (root, vault) = temp_vault();
        for index in 0..(SYNC_BATCH * 2 + 1) {
            fs::write(root.path().join(format!("n{index}.md")), "本文\n").unwrap();
        }
        let mut other = IndexDb::open(&vault.local_dir()).unwrap();
        other.conn.busy_timeout(std::time::Duration::ZERO).unwrap();
        let made = root.path().join("作った.md");
        fs::write(&made, "本文\n").unwrap();
        let mut db = IndexDb::open(&vault.local_dir()).unwrap();
        let mut turns = 0;
        db.sync_with(&vault, || {
            turns += 1;
            other.upsert(&vault, &made).unwrap();
        })
        .unwrap();
        assert!(turns >= 3, "{turns}");
        assert_eq!(db.list_notes().unwrap().len(), SYNC_BATCH * 2 + 2);
    }

    /// 読んでから書くまでに変わったノートは、読み直してから書く。消えていれば入れない
    #[test]
    fn test_sync_読んだあとに変わったノートは_新しい中身で入る() {
        let (root, vault) = vault_with(&[("a.md", "古い本文\n"), ("b.md", "消える\n")]);
        let mut db = IndexDb::open(&vault.local_dir()).unwrap();
        let folder = root.path().to_path_buf();
        db.sync_with(&vault, || {
            fs::write(folder.join("a.md"), "新しくなった本文\n").unwrap();
            let _ = fs::remove_file(folder.join("b.md"));
        })
        .unwrap();
        let notes = db.list_notes().unwrap();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].preview, "新しくなった本文");
    }

    /// 走査で見えなかったノートでも、外す前に別の接続が入れ直していれば残す
    #[test]
    fn test_sync_走査のあとに戻ったノートは_索引から外さない() {
        let (root, vault) = vault_with(&[("a.md", "本文\n")]);
        let mut db = synced(&vault);
        let path = root.path().join("a.md");
        fs::remove_file(&path).unwrap();
        let mut other = IndexDb::open(&vault.local_dir()).unwrap();
        db.sync_with(&vault, || {
            fs::write(&path, "戻した本文\n").unwrap();
            other.upsert(&vault, &path).unwrap();
        })
        .unwrap();
        assert_eq!(db.list_notes().unwrap().len(), 1);
    }

    /// 形式の古い索引を同時に開くと、後の 1 本が、先の 1 本の埋めた表を落とした（34-19）
    #[test]
    fn test_open_ほかの接続が作り直したあとの索引は_落とさない() {
        let (_root, vault) = vault_with(&[("a.md", "本文\n")]);
        let db = synced(&vault);
        // 「古い」と見てから鍵を取るまでに、ほかの接続が作り直して埋めた状況
        let mut late = Connection::open(vault.local_dir().join(INDEX_FILE)).unwrap();
        migrate(&mut late).unwrap();
        assert_eq!(db.list_notes().unwrap().len(), 1);
    }

    #[test]
    fn test_preview_200文字で切る() {
        let text = "あ".repeat(300);
        assert_eq!(note_preview(&text), "あ".repeat(200));
    }

    #[test]
    fn test_search_Shift_JIS_のノートも索引に載る() {
        // ポメラや Windows で書いた `.md`（7-6）。索引から漏れると、
        // 一覧にも検索にも出ないまま「消えた」ように見える
        let (root, vault) = vault_with(&[("他.md", "# 他\n")]);
        // 「# 会議\n\n検索機能の話。\n」の Shift_JIS
        let sjis = encoding_rs::SHIFT_JIS
            .encode("# 会議\n\n検索機能の話。\n")
            .0
            .into_owned();
        fs::write(root.path().join("会議.md"), sjis).unwrap();
        let db = synced(&vault);
        assert_eq!(paths(&db.search("検索機能").unwrap()), vec!["会議.md"]);
    }

    #[test]
    fn test_search_日本語の部分一致が3文字以上で見つかる() {
        let (_root, vault) = vault_with(&[
            (
                "会議.md",
                "# 会議\n\n新しい検索機能の設計について話した。\n",
            ),
            ("日記.md", "# 日記\n\n今日は晴れ。\n"),
        ]);
        let db = synced(&vault);
        assert_eq!(paths(&db.search("検索機能").unwrap()), vec!["会議.md"]);
        assert_eq!(db.search("存在しない語").unwrap(), vec![]);
    }

    #[test]
    fn test_search_2文字はlikeフォールバックで題名と頭に当たる() {
        let (_root, vault) = vault_with(&[
            ("人事.md", "# 人事\n\n評価面談の準備。\n"),
            ("経費のメモ.md", "# 経費のメモ\n\n精算は月末。\n"),
            ("無関係.md", "# 無関係\n\n何もない。\n"),
        ]);
        let db = synced(&vault);
        assert_eq!(paths(&db.search("人事").unwrap()), vec!["人事.md"]);
        assert_eq!(paths(&db.search("経費").unwrap()), vec!["経費のメモ.md"]);
        assert_eq!(paths(&db.search("面談").unwrap()), vec!["人事.md"]);
    }

    #[test]
    fn test_search_サブフォルダのノートも相対パスで返る() {
        let (_root, vault) =
            vault_with(&[("日記/2026-09-03.md", "# 今日\n\n望遠鏡を組み立てた。\n")]);
        let db = synced(&vault);
        assert_eq!(
            paths(&db.search("望遠鏡を組み立て").unwrap()),
            vec!["日記/2026-09-03.md"]
        );
    }

    #[test]
    fn test_sync_変更と削除が反映される() {
        let (root, vault) = vault_with(&[("a.md", "# a\n\n初版の内容。\n")]);
        let mut db = synced(&vault);

        // 変更
        fs::write(root.path().join("a.md"), "# a\n\n改訂した中身。\n").unwrap();
        db.sync(&vault).unwrap();
        assert_eq!(paths(&db.search("改訂した中身").unwrap()), vec!["a.md"]);
        assert_eq!(db.search("初版の内容").unwrap(), vec![]);

        // 削除
        fs::remove_file(root.path().join("a.md")).unwrap();
        db.sync(&vault).unwrap();
        assert_eq!(db.search("改訂した中身").unwrap(), vec![]);
    }

    #[test]
    fn test_sync_何が増えて変わって消えたかを返す() {
        // **「何も起きなかった」と「壊れている」を分ける。** 変わらなかった
        // ことをはっきり言わないと、押した人には失敗と区別が付かない
        let (root, vault) = vault_with(&[("a.md", "# a\n"), ("b.md", "# b\n")]);
        let mut db = IndexDb::open(&vault.local_dir()).unwrap();

        let first = db.sync(&vault).unwrap();
        assert_eq!((first.added, first.updated, first.removed), (2, 0, 0));

        // 2 回目は何も変わらない
        let again = db.sync(&vault).unwrap();
        assert_eq!((again.added, again.updated, again.removed), (0, 0, 0));

        fs::write(root.path().join("a.md"), "# a\n\n書き足した\n").unwrap();
        fs::remove_file(root.path().join("b.md")).unwrap();
        let changed = db.sync(&vault).unwrap();
        assert_eq!((changed.added, changed.updated, changed.removed), (0, 1, 1));
    }

    #[test]
    fn test_rebuild_全部読み直す() {
        let (_root, vault) = vault_with(&[("a.md", "# a\n"), ("b.md", "# b\n")]);
        let mut db = synced(&vault);

        // **捨ててよいのは索引だけ**（T7）。作り直しても .md は触らない
        let result = db.rebuild(&vault).unwrap();

        assert_eq!((result.added, result.updated, result.removed), (2, 0, 0));
        assert_eq!(db.list_notes().unwrap().len(), 2);
        assert_eq!(paths(&db.search("# a").unwrap()), ["a.md"]);
    }

    #[test]
    fn test_索引を消しても再構築できる() {
        let (_root, vault) = vault_with(&[("a.md", "# a\n\n消しても戻る索引。\n")]);
        {
            let _db = synced(&vault);
        }
        let index_path: PathBuf = vault.local_dir().join(INDEX_FILE);
        fs::remove_file(&index_path).unwrap();

        let db = synced(&vault); // 作り直し
        assert_eq!(paths(&db.search("消しても戻る").unwrap()), vec!["a.md"]);
    }

    #[test]
    fn test_upsert_NFDのパスで来てもNFCの行を更新し_2行にしない() {
        // 実機 2026-09-09: 監視イベントの NFD パスで upsert され、同じノートが
        // 一覧に 2 つ並んだ
        let (root, vault) = vault_with(&[("プロジェクト.md", "# p\n\n最初。\n")]);
        let mut db = synced(&vault);
        let nfd = root.path().join("フ\u{309A}ロシ\u{3099}ェクト.md");
        fs::write(&nfd, "# p\n\n書き換え。\n").unwrap();

        db.upsert(&vault, &nfd).unwrap();

        let rows: Vec<String> = {
            let mut statement = db.conn.prepare("SELECT path FROM notes").unwrap();
            let rows = statement.query_map([], |r| r.get::<_, String>(0)).unwrap();
            rows.map(|r| r.unwrap()).collect()
        };
        assert_eq!(rows, vec!["プロジェクト.md".to_string()]);
        assert_eq!(
            paths(&db.search("書き換え").unwrap()),
            vec!["プロジェクト.md"]
        );
        // 外すときも同じ
        db.remove(&vault, &nfd).unwrap();
        let count: i64 = db
            .conn
            .query_row("SELECT count(*) FROM notes", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }

    // やること一覧（ADR-0056 / 12-5）
    #[test]
    fn test_open_tasks_未完了だけを_期限が近い順_無期限は更新順で() {
        let (root, vault) = vault_with(&[
            ("a.md", "- [ ] 遠い @2026-12-01\n- [x] 済み\n"),
            ("仕事/b.md", "- [ ] 近い @2026-10-01\n- [ ] 期限なし\n"),
        ]);
        let db = synced(&vault);
        let rows = db.open_tasks().unwrap();
        let texts: Vec<&str> = rows.iter().map(|r| r.text.as_str()).collect();
        assert_eq!(
            texts,
            vec!["近い @2026-10-01", "遠い @2026-12-01", "期限なし"]
        );
        assert_eq!(rows[0].path, "仕事/b.md");
        assert_eq!(rows[0].line, 0);
        assert_eq!(rows[0].due.as_deref(), Some("2026-10-01"));
        assert!(rows[2].mtime_ms > 0);
        let _ = root;
    }

    #[test]
    fn test_upsert_1ファイルだけ索引を更新する() {
        let (root, vault) = vault_with(&[("a.md", "# a\n\n最初の中身。\n")]);
        let mut db = synced(&vault);
        let path = root.path().join("a.md");
        fs::write(&path, "# a\n\n差し替えた中身。\n").unwrap();

        db.upsert(&vault, &path).unwrap();

        assert_eq!(paths(&db.search("差し替えた中身").unwrap()), vec!["a.md"]);
    }

    #[test]
    fn test_search_フォルダ名でも見つかる() {
        // 実機で発覚した回帰: 「日記」フォルダのノートが「日記」で出なかった。
        // 題名にもプレビューにも語が無く、パスにだけある場合を保証する
        let (_root, vault) = vault_with(&[
            ("日記/2026-09-02.md", "# 今日の記録\n"),
            ("会議メモ/週次.md", "# 週次\n\n進捗の共有。\n"),
        ]);
        let db = synced(&vault);
        // 2 文字 → LIKE フォールバックがパスに当たる
        assert_eq!(
            paths(&db.search("日記").unwrap()),
            vec!["日記/2026-09-02.md"]
        );
        // 3 文字以上 → trigram FTS がパスに当たる
        assert_eq!(
            paths(&db.search("会議メモ").unwrap()),
            vec!["会議メモ/週次.md"]
        );
    }

    #[test]
    fn test_古いスキーマの索引は捨てて作り直す() {
        let (_root, vault) = vault_with(&[("a.md", "# a\n\n作り直しの検証。\n")]);
        // 旧世代の索引ファイルを装う: 版数 0 + 互換性の無いテーブル
        let index_path = vault.local_dir().join(INDEX_FILE);
        fs::create_dir_all(vault.local_dir()).unwrap();
        {
            let conn = Connection::open(&index_path).unwrap();
            conn.execute_batch("CREATE TABLE notes (old_only TEXT);")
                .unwrap();
        }

        let db = synced(&vault); // 開き直しで作り直されるはず

        assert_eq!(paths(&db.search("作り直しの検証").unwrap()), vec!["a.md"]);
    }

    #[test]
    fn test_list_notes_一覧の素材を返す() {
        let (_root, vault) = vault_with(&[
            ("会議.md", "# 会議\n\n進捗の共有について。\n"),
            ("日記/今日.md", "# 今日\n\n晴れ。\n"),
        ]);
        let db = synced(&vault);
        let mut found = db.list_notes().unwrap();
        found.sort_by(|a, b| a.path.cmp(&b.path));
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].path, "会議.md");
        assert_eq!(found[0].title, "会議");
        assert_eq!(found[0].preview, "進捗の共有について。");
        assert!(found[0].mtime_ms > 1_600_000_000_000); // ms 単位である
        assert_eq!(found[1].path, "日記/今日.md");
    }

    #[test]
    fn test_tag_list_タグと件数を返し_変更と削除に追従する() {
        let (root, vault) = vault_with(&[
            ("a.md", "# a\n\n#work/会議 と #メモ\n"),
            ("b.md", "# b\n\n#メモ だけ\n"),
        ]);
        let mut db = synced(&vault);
        assert_eq!(
            db.tag_list().unwrap(),
            vec![("メモ".to_string(), 2), ("work/会議".to_string(), 1)]
        );

        // タグを消す編集に追従する
        fs::write(root.path().join("b.md"), "# b\n\nタグ無しに変えた\n").unwrap();
        db.sync(&vault).unwrap();
        // 同数のタイはバイト順（ASCII が先）
        assert_eq!(
            db.tag_list().unwrap(),
            vec![("work/会議".to_string(), 1), ("メモ".to_string(), 1)]
        );

        // ノートの削除にも追従する
        fs::remove_file(root.path().join("a.md")).unwrap();
        db.sync(&vault).unwrap();
        assert_eq!(db.tag_list().unwrap(), Vec::<(String, i64)>::new());
    }

    #[test]
    fn test_notes_with_tag_そのタグと配下のタグを持つノートだけ返す() {
        let (_root, vault) = vault_with(&[
            ("a.md", "# a\n\n#work が付いている\n"),
            ("b.md", "# b\n\n#work/会議 は配下\n"),
            ("c.md", "# c\n\n#workshop は別のタグ\n"),
            ("d.md", "# d\n\nタグは無いが work とは書いてある\n"),
        ]);
        let db = synced(&vault);

        let mut found: Vec<String> = db
            .notes_with_tag("work")
            .unwrap()
            .into_iter()
            .map(|note| note.path)
            .collect();
        found.sort();

        assert_eq!(found, vec!["a.md".to_string(), "b.md".to_string()]);
    }

    #[test]
    fn test_notes_with_tag_大文字小文字は正規化して当てる() {
        let (_root, vault) = vault_with(&[("a.md", "# a\n\n#Work/会議 の記録\n")]);
        let db = synced(&vault);

        let found = db.notes_with_tag("WORK").unwrap();

        assert_eq!(found.len(), 1);
        assert_eq!(found[0].path, "a.md");
        // 一覧と同じ素材が揃っている（並び順・ピンはフロント側の持ち物）
        assert_eq!(found[0].title, "a");
    }

    #[test]
    fn test_notes_with_tag_知らないタグは空() {
        let (_root, vault) = vault_with(&[("a.md", "# a\n\n#メモ\n")]);
        let db = synced(&vault);

        assert!(db.notes_with_tag("会議").unwrap().is_empty());
        assert!(db.notes_with_tag("").unwrap().is_empty());
    }

    #[test]
    fn test_related_signals_索引から根拠を集める() {
        let (_root, vault) = vault_with(&[
            ("会議メモ.md", "# 会議メモ\n\n#仕事 の記録。\n"),
            ("日報.md", "# 日報\n\n#仕事 と [[会議メモ]]\n"),
            ("計画.md", "# 計画\n\n会議メモ について書いた。\n"),
            ("無関係.md", "# 無関係\n\nべつの話。\n"),
        ]);
        let db = synced(&vault);

        let signals = db.related_signals("会議メモ.md", "会議メモ").unwrap();
        let found = crate::related::rank(&signals, "会議メモ.md", 8);

        let keys: Vec<&str> = found.iter().map(|item| item.key.as_str()).collect();
        assert!(keys.contains(&"日報.md"));
        assert!(keys.contains(&"計画.md"));
        assert!(!keys.contains(&"無関係.md"));
        // **手で結んだ関係がいちばん強い**（リンク + 同じタグ > 言及だけ）
        assert_eq!(found[0].key, "日報.md");
        assert!(found[0]
            .reasons
            .iter()
            .any(|reason| reason.contains("指している")));
    }

    #[test]
    fn test_backlinks_その題名を指しているノートを返す() {
        let (_root, vault) = vault_with(&[
            ("会議メモ.md", "# 会議メモ\n\n本体。\n"),
            ("日報.md", "# 日報\n\n打ち合わせは [[会議メモ]] を見よ。\n"),
            ("計画.md", "# 計画\n\n[[会議メモ]] と [[日報]]。\n"),
            ("無関係.md", "# 無関係\n\n会議メモ とだけ書いてある。\n"),
        ]);
        let db = synced(&vault);

        let mut found = db.backlinks("会議メモ").unwrap();
        found.sort_by(|a, b| a.path.cmp(&b.path));

        assert_eq!(found.len(), 2);
        assert_eq!(found[0].path, "日報.md");
        // 冒頭ではなく**指している行**を出す（長いノートでは冒頭を見ても
        // 関係が分からない）
        assert_eq!(found[0].context, "打ち合わせは [[会議メモ]] を見よ。");
        assert_eq!(found[1].path, "計画.md");
    }

    #[test]
    fn test_backlinks_大小と空白のゆれを吸収する() {
        let (_root, vault) = vault_with(&[("a.md", "# a\n\n[[Meeting  Notes]]\n")]);
        let db = synced(&vault);

        assert_eq!(db.backlinks("meeting notes").unwrap().len(), 1);
        assert!(db.backlinks("").unwrap().is_empty());
    }

    #[test]
    fn test_backlinks_リンクを消したら消える() {
        let (root, vault) = vault_with(&[
            ("会議メモ.md", "# 会議メモ\n"),
            ("日報.md", "# 日報\n\n[[会議メモ]]\n"),
        ]);
        let mut db = synced(&vault);
        assert_eq!(db.backlinks("会議メモ").unwrap().len(), 1);

        fs::write(root.path().join("日報.md"), "# 日報\n\nもう指していない\n").unwrap();
        db.sync(&vault).unwrap();

        assert!(db.backlinks("会議メモ").unwrap().is_empty());
    }

    #[test]
    fn test_notes_in_folder_直下のノートだけ返す() {
        let (_root, vault) = vault_with(&[
            ("直下.md", "# 直下\n"),
            ("仕事/会議.md", "# 会議\n"),
            ("仕事/2026/計画.md", "# 計画\n"),
            ("仕事場/別物.md", "# 別物\n"),
        ]);
        let db = synced(&vault);

        let paths = |folder: &str| {
            let mut found: Vec<String> = db
                .notes_in_folder(folder)
                .unwrap()
                .into_iter()
                .map(|note| note.path)
                .collect();
            found.sort();
            found
        };

        // 子孫は含めない（Finder と同じ読み方）
        assert_eq!(paths("仕事"), vec!["仕事/会議.md".to_string()]);
        // 区切りまで含めて前方一致する（`仕事` で `仕事場/` を拾わない）
        assert_eq!(paths("仕事場"), vec!["仕事場/別物.md".to_string()]);
        // 空文字は直下
        assert_eq!(paths(""), vec!["直下.md".to_string()]);
    }

    #[test]
    fn test_remove_1ファイルを索引から外す() {
        let (root, vault) = vault_with(&[
            ("a.md", "# a\n\n#タグ 付きの本文。\n"),
            ("b.md", "# b\n\n残る方。\n"),
        ]);
        let mut db = synced(&vault);

        db.remove(&vault, &root.path().join("a.md")).unwrap();

        assert_eq!(db.list_notes().unwrap().len(), 1);
        assert_eq!(db.search("タグ 付きの本文").unwrap(), vec![]);
        assert_eq!(db.tag_list().unwrap(), Vec::<(String, i64)>::new());
    }

    #[test]
    fn test_search_タグで絞る_全部満たすものだけ() {
        let (_root, vault) = vault_with(&[
            ("a.md", "# a\n\n#仕事 #予算 の話。来週の会議。\n"),
            ("b.md", "# b\n\n#仕事 だけ。来週の会議。\n"),
            ("c.md", "# c\n\nタグ無し。来週の会議。\n"),
        ]);
        let db = synced(&vault);

        // AND で絞る（OR だと、絞ったのに件数が増えて驚く）
        assert_eq!(
            paths(&db.search("来週の会議 #仕事 #予算").unwrap()),
            ["a.md"]
        );
        let both = db.search("来週の会議 #仕事").unwrap();
        assert_eq!(both.len(), 2);
    }

    #[test]
    fn test_search_タグは配下も当てる() {
        let (_root, vault) = vault_with(&[("a.md", "# a\n\n#work/会議 の記録。\n")]);
        let db = synced(&vault);

        assert_eq!(paths(&db.search("#work").unwrap()), ["a.md"]);
    }

    #[test]
    fn test_search_タグだけでも並べる() {
        // 絞り込みだけを書いたのに何も出ないと、打ち間違えたように見える
        let (_root, vault) =
            vault_with(&[("a.md", "# a\n\n#メモ\n"), ("b.md", "# b\n\nタグ無し\n")]);
        let db = synced(&vault);

        let found = db.search("#メモ").unwrap();
        assert_eq!(paths(&found), ["a.md"]);
        assert_eq!(found[0].snippet, "#メモ"); // 本文の頭（preview）が出る
    }

    #[test]
    fn test_search_期間で絞る_両端を含む() {
        use std::time::{Duration, SystemTime};
        let (root, vault) = vault_with(&[("古い.md", "# 古い\n\n記録。\n")]);
        // 更新日を 10 日前にする
        let old = SystemTime::now() - Duration::from_secs(60 * 60 * 24 * 10);
        let file = fs::File::options()
            .write(true)
            .open(root.path().join("古い.md"))
            .unwrap();
        file.set_modified(old).unwrap();
        drop(file);
        let db = synced(&vault);

        let today = chrono::Local::now().date_naive();
        let yesterday = today - chrono::Duration::days(1);
        assert!(db
            .search(&format!("記録 after:{}", yesterday.format("%Y-%m-%d")))
            .unwrap()
            .is_empty());
        assert_eq!(
            paths(
                &db.search(&format!("記録 before:{}", today.format("%Y-%m-%d")))
                    .unwrap()
            ),
            ["古い.md"]
        );
    }

    /// 極端な日付でも落ちない（24-5。`before:` の翌日を足すところで桁があふれて
    /// panic していた。GUI の検索と MCP の search_notes の両方が通る）
    #[test]
    fn test_search_極端な日付でも落ちない() {
        let (_root, vault) = vault_with(&[("a.md", "# a\n\n記録。\n")]);
        let db = synced(&vault);
        for query in [
            "記録 before:+262142-12-31",
            "記録 after:+262142-12-31",
            "記録 before:-262143-01-01",
        ] {
            assert!(db.search(query).is_ok(), "{query}");
        }
        // 未来の果てより前 = 全部
        assert_eq!(
            paths(&db.search("記録 before:+262142-12-31").unwrap()),
            ["a.md"]
        );
    }

    /// ナノ秒で表せない昔（1677 年より前）でも、絞りの向きを逆にしない（25-3。
    /// 表せないときに未来の果てへ倒していたので、`before:1600-01-01` が全部に当たり、
    /// `after:1600-01-01` が何にも当たらなかった）
    #[test]
    fn test_search_1677_年より前の日付でも絞りの向きは変わらない() {
        let (_root, vault) = vault_with(&[("a.md", "# a\n\n記録。\n")]);
        let db = synced(&vault);
        assert!(paths(&db.search("記録 before:1600-01-01").unwrap()).is_empty());
        assert_eq!(
            paths(&db.search("記録 after:1600-01-01").unwrap()),
            ["a.md"]
        );
        assert!(paths(&db.search("記録 before:-262143-01-01").unwrap()).is_empty());
    }

    #[test]
    fn test_search_2文字でも本文の奥に当たり_当たった所を見せる() {
        // 冒頭 200 字のプレビューしか見ておらず、奥にある「経費」は出なかった（31-10）
        let (root, vault) = temp_vault();
        let long = format!("# 記録\n\n{}\n\n出張の経費を申請する\n", "あ".repeat(500));
        note(root.path(), "記録.md", &long);
        note(root.path(), "経費.md", "# 経費\n\n表\n");
        note(root.path(), "無関係.md", "# 無関係\n");
        let mut db = IndexDb::open(&vault.local_dir()).unwrap();
        db.sync(&vault).unwrap();
        let hits = db.search("経費").unwrap();
        let paths: Vec<_> = hits.iter().map(|hit| hit.path.as_str()).collect();
        assert_eq!(paths, ["経費.md", "記録.md"]); // 題に当たったものが先
        assert!(
            hits[1].snippet.contains("出張の経費を申請する"),
            "{}",
            hits[1].snippet
        );
        // LIKE の記号は字として探す
        assert!(db.search("%").unwrap().is_empty());
    }

    #[test]
    fn test_search_2文字とタグの組み合わせ() {
        // LIKE フォールバックの経路でも絞りが効く
        let (_root, vault) = vault_with(&[
            ("a.md", "# a\n\n人事 の話 #仕事\n"),
            ("b.md", "# b\n\n人事 の話 タグ無し\n"),
        ]);
        let db = synced(&vault);

        assert_eq!(paths(&db.search("人事 #仕事").unwrap()), ["a.md"]);
    }

    #[test]
    fn test_search_空クエリは何も返さない() {
        let (_root, vault) = vault_with(&[("a.md", "# a\n\n本文。\n")]);
        let db = synced(&vault);
        assert_eq!(db.search("").unwrap(), vec![]);
        assert_eq!(db.search("   ").unwrap(), vec![]);
    }

    /// `guarded` は canonicalize 済みの実体パス（TempDir は /var → /private/var）を
    /// 返す。生の root で strip_prefix すると外れ、以前は**無音で何もしなかった**
    /// （レビュー 2026-09-24 / 21-3。history_key は 2026-09-17 に同じ理由で直っていた）
    #[test]
    fn test_upsert_と_remove_は実体パスでも相対に解ける() {
        let (root, vault) = temp_vault();
        let path = note(root.path(), "a.md", "# a\n本文\n");
        let real = path.canonicalize().unwrap();
        let mut db = IndexDb::open(&vault.local_dir()).unwrap();
        db.upsert(&vault, &real).unwrap();
        let listed: Vec<String> = db
            .list_notes()
            .unwrap()
            .into_iter()
            .map(|n| n.path)
            .collect();
        assert_eq!(listed, vec!["a.md".to_string()]);
        db.remove(&vault, &real).unwrap();
        assert!(db.list_notes().unwrap().is_empty());
        // vault の外は黙って通さない
        let outside = TempDir::new().unwrap();
        let stray = note(outside.path(), "x.md", "# x\n");
        assert!(matches!(
            db.upsert(&vault, &stray),
            Err(rusqlite::Error::InvalidPath(_))
        ));
    }

    // ------------------------------------------ 施錠ノート（TASKS 13-2 / ADR-0062）

    #[test]
    fn test_施錠ノートは題だけ索引に入れ_中身は読まない() {
        // 中身がたまたま平文でも（壊れたファイル・細工）、索引には入れない
        let (_root, vault) = vault_with(&[
            (
                "秘密.md.enc",
                "#見られたくない 見られたくない語\n- [ ] 内緒の用事\n[[別]]\n",
            ),
            ("普通.md", "# 普通\n\n公開の語\n"),
        ]);
        let db = synced(&vault);
        let notes = db.list_notes().unwrap();
        let locked = notes.iter().find(|n| n.path == "秘密.md.enc").unwrap();
        assert_eq!(locked.title, "秘密");
        assert_eq!(locked.preview, "");
        assert!(db.search("見られたくない").unwrap().is_empty());
        assert!(db.tag_uses().unwrap().is_empty());
        assert!(db.backlinks("別").unwrap().is_empty());
        // 題では引ける（ファイル名は施錠中も見えている）
        assert_eq!(paths(&db.search("秘密").unwrap()), vec!["秘密.md.enc"]);
    }

    #[test]
    fn test_施錠ノートを_upsert_しても中身は入れない() {
        let (root, vault) = vault_with(&[]);
        let mut db = synced(&vault);
        let path = note(root.path(), "秘密.md.enc", "見られたくない語");
        db.upsert(&vault, &path).unwrap();
        assert_eq!(db.list_notes().unwrap().len(), 1);
        assert!(db.search("見られたくない").unwrap().is_empty());
    }

    #[test]
    fn test_同期は施錠ノートを消えたものとして落とさない() {
        let (_root, vault) = vault_with(&[("秘密.md.enc", "暗号文")]);
        let mut db = synced(&vault);
        let again = db.sync(&vault).unwrap();
        assert_eq!((again.added, again.updated, again.removed), (0, 0, 0));
        assert_eq!(db.list_notes().unwrap().len(), 1);
    }
}
