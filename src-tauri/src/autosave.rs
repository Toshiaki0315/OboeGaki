// アトミック書き込み（spec §7.4）。参照実装 hitofude/storage/autosave.py の移植。
//
// 一時ファイルへ書いて fsync してから rename で差し替える。電源断が起きても
// 「古い内容のまま」か「新しい内容」かのどちらかにしかならない。
// 中途半端に切れたファイルが残らないことがノートアプリでは決定的に重要。
//
// 一時ファイルは**同じディレクトリ**に作る（ボリュームをまたぐ rename は
// atomic でない）。名前の一意性は OS に任せる（固定名だと同じ vault を
// 2 プロセスが触ったときに書き込み同士が衝突する）。ドット始まりなので
// Finder や vault::scan の目に入らない。
//
// デバウンスの時間判断（参照実装の Debouncer）はフロント側のタイマーで行う
// ため、ここには持たない。

use std::fs;
use std::io::{self, Write};
use std::path::Path;

/// 一時ファイルの拡張子。クラッシュの残骸の掃除（`sweep_temporaries`）はこの名前を目印にする。
const TEMP_SUFFIX: &str = ".tmp";

/// 残骸と見なす古さ。書いている最中の一時ファイル（別のプロセスのぶんも）を
/// 消さないための猶予
const STALE_AFTER: std::time::Duration = std::time::Duration::from_secs(60 * 60);

/// テキストを一時ファイル経由でアトミックに書き込む。
pub fn save_atomic(path: &Path, text: &str) -> io::Result<()> {
    save_bytes_atomic(path, text.as_bytes())
}

/// `save_atomic` のバイト列版（添付ファイル用）。改行変換は一切しない。
pub fn save_bytes_atomic(path: &Path, data: &[u8]) -> io::Result<()> {
    let parent = match path.parent() {
        Some(parent) if parent != Path::new("") => parent,
        _ => Path::new("."),
    };
    fs::create_dir_all(parent)?;
    let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("note");
    let mut temporary = tempfile::Builder::new()
        .prefix(&format!(".{file_name}."))
        .suffix(TEMP_SUFFIX)
        .tempfile_in(parent)?;
    temporary.write_all(data)?;
    // 一時ファイルは 0600 で作られ、rename で元を置き換えるので、何もしないと
    // 保存のたびに元の権限（共有フォルダの 0644 など）が失われる。元が在れば
    // その権限を写す（レビュー 2026-09-24 / 21-4）
    // 写せないボリューム（SMB / exFAT・他人の持ち物）では諦める。保存を止める
    // 理由にはしない（レビュー 2026-09-25 / 21-5）
    if let Ok(meta) = fs::metadata(path) {
        if let Err(error) = temporary.as_file().set_permissions(meta.permissions()) {
            eprintln!("元の権限を写せなかった（このまま保存する）: {error}");
        }
        copy_xattrs(path, temporary.path());
        keep_created(&meta, temporary.as_file());
    }
    #[cfg(test)]
    if FAIL_SAVE.with(|fail| fail.borrow().as_deref() == Some(path)) {
        return Err(io::Error::other("テストで失敗させた保存"));
    }
    // fsync してから rename する。これで電源断でも「古いまま」か「新しい」の
    // どちらかにしかならない
    temporary.as_file().sync_all()?;
    temporary.persist(path).map_err(|error| error.error)?;
    Ok(())
}

/// **新しいファイルとして**アトミックに書く。同名のファイルが既にあれば書かずに
/// `AlreadyExists` を返す（24-5）。
///
/// `save_atomic` は rename で置き換えるので、空きを確かめてから書くまでの間に
/// 現れた同名のファイル（MCP と画面が同時に作る・同期ソフトが置いた）を黙って
/// 上書きし、そちらの中身が版も残さず消えた。新しいノートはこちらで書く
pub fn save_new(path: &Path, text: &str) -> io::Result<()> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut temporary = tempfile::Builder::new()
        .prefix(&format!(".{file_name}."))
        .suffix(TEMP_SUFFIX)
        .tempfile_in(parent)?;
    temporary.write_all(text.as_bytes())?;
    temporary.as_file().sync_all()?;
    #[cfg(test)]
    RACE_BEFORE_PERSIST.with(|race| {
        if let Some((raced, text)) = race.borrow().as_ref() {
            if raced == path {
                let _ = fs::write(raced, text);
            }
        }
    });
    let temporary = if noclobber_unsupported() {
        temporary
    } else {
        match temporary.persist_noclobber(path) {
            Ok(_) => return Ok(()),
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {
                return Err(error.error);
            }
            // 上書きしない置き方をボリュームが断った（exFAT は ENOTSUP。SMB など
            // hard link を持たないものも同じ）。tempfile は切り替えないので、ここで
            // 別の道へ回る（25-1。以前は exFAT で新しいノートが作れなかった）
            Err(error) => error.file,
        }
    };
    // 名前を先に押さえる。`create_new`（O_EXCL）はどのボリュームでも効き、同名が
    // あれば AlreadyExists で断る。押さえた空のファイルを一時ファイルで置き換える
    // ので、中身は「無い」か「全部ある」かのどちらか（読み手が見るのは空か完成品）
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)?;
    temporary.persist(path).map(|_| ()).map_err(|error| {
        let _ = fs::remove_file(path); // 押さえた空のファイルを残さない
        error.error
    })
}

#[cfg(test)]
fn noclobber_unsupported() -> bool {
    NOCLOBBER_UNSUPPORTED.with(|flag| *flag.borrow())
}
#[cfg(not(test))]
fn noclobber_unsupported() -> bool {
    false
}

#[cfg(test)]
thread_local! {
    /// テスト用: 上書きしない置き方をボリュームが断った形にする（25-1）
    pub(crate) static NOCLOBBER_UNSUPPORTED: std::cell::RefCell<bool> =
        const { std::cell::RefCell::new(false) };
}

#[cfg(test)]
thread_local! {
    /// テスト用: 新しいファイルを置く直前に、よそがそのパスへ書いた形にする（24-5）
    pub(crate) static RACE_BEFORE_PERSIST: std::cell::RefCell<Option<(std::path::PathBuf, String)>> =
        const { std::cell::RefCell::new(None) };
}

/// 元のファイルの作成日を一時ファイルへ写す。写さないと、保存のたびに Finder の
/// 作成日が今になる（31-10）。写せないボリュームでは諦める
fn keep_created(from: &fs::Metadata, to: &fs::File) {
    #[cfg(target_os = "macos")]
    if let Ok(created) = from.created() {
        use std::os::macos::fs::FileTimesExt;
        let _ = to.set_times(fs::FileTimes::new().set_created(created));
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (from, to);
}

/// 元のファイルの拡張属性（Finder のタグ・色ラベルなど）を一時ファイルへ写す。
/// rename で元を置き換えるので、写さないと保存のたびにタグが消える（実測
/// 2026-09-25。21-15）。写せないもの（システムが持つ `com.apple.provenance`、
/// 属性を持てないボリューム）は黙って諦める — 保存を止める理由にはしない
fn copy_xattrs(from: &Path, to: &Path) {
    let Ok(names) = xattr::list(from) else {
        return;
    };
    for name in names {
        if name == "com.apple.provenance" {
            continue; // システムが新しいファイルに自分で付ける
        }
        if let Ok(Some(value)) = xattr::get(from, &name) {
            let _ = xattr::set(to, &name, &value);
        }
    }
}

#[cfg(test)]
thread_local! {
    /// テスト用: このパスへの保存を失敗させる（改名の巻き戻しを試す足場）
    pub(crate) static FAIL_SAVE: std::cell::RefCell<Option<std::path::PathBuf>> =
        const { std::cell::RefCell::new(None) };
}

/// tempfile が付ける乱数部の長さ（`Builder::rand_bytes` の既定）
const RANDOM_LEN: usize = 6;

/// `save_atomic` が作る一時ファイルの名前か（`.元の名前.xxxxxx.tmp`）。ユーザの
/// `.memo.tmp` のような自分のファイルを消さないため、形に厳密に合わせる
fn is_temporary_name(name: &str) -> bool {
    let Some(stem) = name
        .strip_prefix('.')
        .and_then(|s| s.strip_suffix(TEMP_SUFFIX))
    else {
        return false;
    };
    let Some((original, random)) = stem.rsplit_once('.') else {
        return false;
    };
    !original.is_empty()
        && random.len() == RANDOM_LEN
        && random.chars().all(|c| c.is_ascii_alphanumeric())
}

/// クラッシュで残った一時ファイル（`.名前.xxxxxx.tmp`）を掃く。ドット始まりなので
/// scan にも Finder にも出ず、掃かない限り溜まる一方だった（レビュー 2026-09-24）。
/// 1 時間より新しいものは書いている最中かもしれないので残す。消した数を返す。
/// シンボリックリンクは辿らず、隠しフォルダは管理フォルダ（履歴の置き場）以外
/// 潜らない（`.git` や同期クライアントの中を触らない。21-5）
pub fn sweep_temporaries(root: &Path) -> usize {
    let mut removed = 0;
    let Ok(entries) = fs::read_dir(root) else {
        return 0;
    };
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if meta.file_type().is_symlink() {
            continue;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if meta.is_dir() {
            if !name.starts_with('.') || name == crate::vault::MANAGED_DIR {
                removed += sweep_temporaries(&path);
            }
            continue;
        }
        if !is_temporary_name(&name) {
            continue;
        }
        let stale = meta
            .modified()
            .ok()
            .and_then(|at| now.duration_since(at).ok())
            .map(|age| age >= STALE_AFTER)
            .unwrap_or(false);
        if stale && fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(test)]
// テスト名は日本語で書く。固有名（Finder / URL / Shift_JIS など）を小文字に
// 崩さないため、snake_case の警告はこの mod だけ黙らせる（15-3）
#[allow(non_snake_case)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;

    /// 上書きしない置き方を断るボリューム（exFAT は ENOTSUP を返す。25-1）の代役
    fn without_noclobber<T>(run: impl FnOnce() -> T) -> T {
        NOCLOBBER_UNSUPPORTED.with(|flag| *flag.borrow_mut() = true);
        let result = run();
        NOCLOBBER_UNSUPPORTED.with(|flag| *flag.borrow_mut() = false);
        result
    }

    #[test]
    fn test_save_new_上書きしない置き方が使えなくても新しいノートを作れる() {
        // 以前は exFAT で新規作成・複製・今日のノート・復元がすべて失敗した
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("note.md");
        without_noclobber(|| save_new(&path, "新しい\n")).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "新しい\n");
        // 一時ファイルを残さない
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn test_save_new_上書きしない置き方が使えなくても既にあるファイルは上書きしない() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, "よその中身").unwrap();
        let error = without_noclobber(|| save_new(&path, "新しい\n")).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read_to_string(&path).unwrap(), "よその中身");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn test_save_new_上書きしない置き方が使えなくても間に現れたファイルは上書きしない() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("note.md");
        RACE_BEFORE_PERSIST.with(|race| {
            *race.borrow_mut() = Some((path.clone(), "間に現れた".into()));
        });
        let result = without_noclobber(|| save_new(&path, "新しい\n"));
        RACE_BEFORE_PERSIST.with(|race| *race.borrow_mut() = None);
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read_to_string(&path).unwrap(), "間に現れた");
    }

    #[test]
    fn test_save_atomic_新規ファイルを書ける() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("note.md");
        save_atomic(&path, "こんにちは\n").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "こんにちは\n");
    }

    #[test]
    fn test_save_atomic_既存ファイルを置き換える() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, "old").unwrap();
        save_atomic(&path, "new").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "new");
    }

    #[test]
    fn test_save_atomic_一時ファイルを残さない() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("note.md");
        save_atomic(&path, "x").unwrap();
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(names, vec![std::ffi::OsString::from("note.md")]);
    }

    #[test]
    fn test_save_atomic_親フォルダが無ければ作る() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("sub/deep/note.md");
        save_atomic(&path, "x").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "x");
    }

    #[test]
    fn test_save_bytes_atomic_改行を変換しない() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("data.bin");
        save_bytes_atomic(&path, b"a\r\nb\r\n").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"a\r\nb\r\n");
    }

    /// 元の権限を写す（共有フォルダの 0644 が保存のたびに 0600 にならない。21-4）
    #[test]
    fn test_save_atomic_元の権限を保つ() {
        use std::os::unix::fs::PermissionsExt;
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, "a\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o664)).unwrap();
        save_atomic(&path, "b\n").unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o664
        );
    }

    /// 古い残骸だけ掃く。新しい一時ファイルと普通のファイルは触らない
    #[test]
    fn test_sweep_temporaries_古い残骸だけ掃く() {
        let dir = TempDir::new().unwrap();
        let sub = dir.path().join("仕事");
        fs::create_dir_all(&sub).unwrap();
        let stale = sub.join(".a.md.abcdef.tmp");
        let fresh = dir.path().join(".b.md.efghij.tmp");
        let note = dir.path().join("c.md");
        // ユーザ自身の隠しファイルと、隠しフォルダ（.git など）の中は触らない
        let mine = dir.path().join(".memo.tmp");
        fs::create_dir_all(dir.path().join(".git")).unwrap();
        let in_git = dir.path().join(".git/.x.md.abcdef.tmp");
        // 管理フォルダ（履歴の置き場）の中は掃く
        fs::create_dir_all(dir.path().join(crate::vault::MANAGED_DIR)).unwrap();
        let in_managed = dir
            .path()
            .join(crate::vault::MANAGED_DIR)
            .join(".v.md.abcdef.tmp");
        for path in [&stale, &fresh, &note, &mine, &in_git, &in_managed] {
            fs::write(path, "x").unwrap();
        }
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 60 * 60);
        for path in [&stale, &mine, &in_git, &in_managed] {
            fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(old)
                .unwrap();
        }
        assert_eq!(sweep_temporaries(dir.path()), 2);
        assert!(!stale.exists());
        assert!(!in_managed.exists());
        assert!(fresh.exists());
        assert!(note.exists());
        assert!(mine.exists());
        assert!(in_git.exists());
    }

    /// Finder のタグなどの拡張属性を保つ（rename で置き換えると消えていた。21-15）
    #[cfg(target_os = "macos")]
    #[test]
    fn test_save_atomic_拡張属性を保つ() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("note.md");
        fs::write(&path, "a\n").unwrap();
        xattr::set(&path, "com.apple.metadata:_kMDItemUserTags", b"tags").unwrap();
        xattr::set(&path, "com.oboegaki.test", b"hello").unwrap();
        save_atomic(&path, "b\n").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "b\n");
        assert_eq!(
            xattr::get(&path, "com.apple.metadata:_kMDItemUserTags").unwrap(),
            Some(b"tags".to_vec())
        );
        assert_eq!(
            xattr::get(&path, "com.oboegaki.test").unwrap(),
            Some(b"hello".to_vec())
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_保存しても作成日は変わらない() {
        // 一時ファイルで置き換えるので、保存のたびに Finder の作成日が今になった（31-10）
        use std::os::macos::fs::FileTimesExt;
        let root = tempfile::TempDir::new().unwrap();
        let path = root.path().join("a.md");
        fs::write(&path, "旧").unwrap();
        let born = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000);
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_times(fs::FileTimes::new().set_created(born))
            .unwrap();
        save_atomic(&path, "新").unwrap();
        let meta = fs::metadata(&path).unwrap();
        assert_eq!(meta.created().unwrap(), born);
        // 更新日は今のまま動く（索引の差分と一覧の並びが見ている）
        assert!(meta.modified().unwrap().elapsed().unwrap().as_secs() < 60);
    }
}
