// 施錠ノート（`.md.enc`）を保管フォルダの中で読み書きする（TASKS 13-3 / ADR-0062）。
// 暗号そのものは crate::lock。ここは「どのファイルで確かめるか」と、読み書きの道。
//
// **平文はファイルに書かない。** 書くのは暗号文だけで、版（履歴）も退避も残さない
// （ADR-0062 決定 4）。鍵は呼び手（commands の状態）が持ち、ここは借りるだけ。

use std::fs;
use std::path::Path;

use crate::lock::{self, Key, LockError};

use super::Vault;

/// 施錠ノートを開いて本文にする
pub fn read_locked(path: &Path, key: &Key) -> Result<String, LockError> {
    let bytes = fs::read(path).map_err(|error| LockError::System(error.to_string()))?;
    lock::open(key, &bytes)
}

/// 本文を施錠して書く（一時ファイル経由で入れ替える。途中で落ちても前の暗号文が残る）
pub fn write_locked(path: &Path, key: &Key, text: &str) -> Result<(), LockError> {
    let sealed = lock::seal(key, text)?;
    crate::autosave::save_bytes_atomic(path, &sealed)
        .map_err(|error| LockError::System(error.to_string()))
}

/// パスワードで解錠する。**施錠ノートを開けてみて**確かめ（認証タグ）、開けたノートの
/// salt の鍵を返す（保管フォルダに 1 つのパスワード。ADR-0062 決定 1）。
///
/// 最初の 1 つだけで確かめると、それが壊れている（同期の途中で切れた）・別の
/// パスワードで施錠されている（共有フォルダの別の Mac）ときに、ほかが正しくても
/// 解錠できなかった（レビュー 2026-11-21）。開けるまで順に試す。同じ salt の鍵は
/// 作り直さない（導出は 1 回約 80ms）
pub fn unlock(vault: &Vault, password: &str) -> Result<Key, LockError> {
    let mut tried: Vec<Key> = Vec::new();
    let mut failure: Option<LockError> = None;
    // パスワード違いは、壊れたファイルの理由より先に言う
    let mut note = |error: LockError| {
        if failure.is_none() || error == LockError::WrongPassword {
            failure = Some(error);
        }
    };
    'files: for path in vault.scan_locked() {
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) => {
                note(LockError::System(error.to_string()));
                continue;
            }
        };
        // 作った鍵のどれかで開けば、それで決まり。同じ salt の鍵で開かないなら、
        // 作り直しても同じ鍵なので飛ばす
        for key in &tried {
            match lock::open(key, &bytes) {
                Ok(_) => return Ok(key.clone()),
                Err(LockError::OtherKey) => {}
                Err(error) => {
                    note(error);
                    continue 'files;
                }
            }
        }
        let key = match Key::for_file(password, &bytes) {
            Ok(key) => key,
            Err(error) => {
                note(error);
                continue;
            }
        };
        match lock::open(&key, &bytes) {
            Ok(_) => return Ok(key),
            Err(error) => {
                note(error);
                tried.push(key);
            }
        }
    }
    Err(failure.unwrap_or(LockError::NoLockedNotes))
}

impl Vault {
    /// 名前がぶつかって `秘密.md-2.enc` に崩れた施錠ノートを `秘密-2.md.enc` に直す
    /// （31-1）。崩れたままだと一覧にもゴミ箱にも出ず、パスワードの変更からも漏れる。
    /// **中身が施錠ノートのものだけ**（同じ形の名前の人のファイルは触らない）。直した数を返す
    pub fn repair_locked_names(&self) -> usize {
        let broken = |path: &Path| super::paths::broken_locked_stem(path).is_some();
        let mut found = self.scan_with(broken);
        super::collect_files(&self.trash_dir(), &mut found, broken);
        let mut repaired = 0;
        for path in found {
            let (Some(stem), Some(folder)) =
                (super::paths::broken_locked_stem(&path), path.parent())
            else {
                continue;
            };
            if !fs::read(&path).is_ok_and(|bytes| lock::is_locked(&bytes)) {
                continue;
            }
            let target = super::unique_path(folder, &stem, super::LOCKED_SUFFIX, None);
            match fs::rename(&path, &target) {
                Ok(()) => repaired += 1,
                Err(error) => eprintln!("施錠ノートの名前を直せなかった: {error}"),
            }
        }
        repaired
    }
}

// ------------------------------------------- 施錠する・外す・鍵の変更（13-5）

/// 施錠を外したもの・施錠したものの名前（同じフォルダ・同じ題。重なれば枝番）
fn sibling(path: &Path, suffix: &str) -> std::path::PathBuf {
    let folder = path.parent().unwrap_or(Path::new("."));
    super::unique_path(folder, &super::note_stem(path), suffix, None)
}

fn system(error: std::io::Error) -> LockError {
    LockError::System(error.to_string())
}

/// `.md` を施錠して `.md.enc` にする。**新しい方を書き切って開けることを確かめてから**
/// 元を消す（途中で落ちても失わない）。元の平文の版も消す（残すとそこから読める。
/// ADR-0062 決定 4）。施錠したノートの場所を返す
pub fn lock_note(vault: &Vault, path: &Path, key: &Key) -> Result<std::path::PathBuf, LockError> {
    if !super::is_markdown(path) {
        return Err(LockError::System(
            "施錠できるのは .md のノートだけです".into(),
        ));
    }
    let text = super::read_note(path).map_err(system)?;
    let target = sibling(path, super::LOCKED_SUFFIX);
    write_locked(&target, key, &text)?;
    if read_locked(&target, key)? != text {
        let _ = fs::remove_file(&target);
        return Err(LockError::Corrupt);
    }
    let store = crate::history::store_root(&vault.managed_dir());
    let versions = store.join(crate::history::folder_name(&vault.history_key(path)));
    fs::remove_file(path).map_err(system)?;
    if versions.is_dir() {
        let _ = fs::remove_dir_all(&versions);
    }
    Ok(target)
}

/// `.md.enc` の施錠を外して `.md` に戻す。確かめてから暗号文を消す。戻したノートの場所
pub fn unlock_note(path: &Path, key: &Key) -> Result<std::path::PathBuf, LockError> {
    if !super::is_locked_note(path) {
        return Err(LockError::NotLocked);
    }
    let text = read_locked(path, key)?;
    let target = sibling(path, ".md");
    crate::autosave::save_atomic(&target, &text).map_err(system)?;
    if super::read_note(&target).map_err(system)? != text {
        let _ = fs::remove_file(&target);
        return Err(LockError::Corrupt);
    }
    fs::remove_file(path).map_err(system)?;
    Ok(target)
}

/// パスワードを変える: 施錠ノートを全部（ゴミ箱の中も）新しい鍵で書き直す。書き直した数を返す。
///
/// **半分だけ新しい鍵にしない**（どちらのパスワードでも全部は開けなくなる）:
/// 1. まず全部を古い鍵で開けてみる。1 つでも開けなければ手を付けずに止める
/// 2. 新しい暗号文を全部、それぞれの隣の一時ファイルに書き切り、新しい鍵で開けることを
///    確かめる。ここで失敗したら一時ファイルを消して止める（まだ何も変わっていない）
/// 3. 名前を入れ替える（rename だけ。空きを新たに使わない）。途中で失敗したら、入れ替えた
///    ぶんを古い鍵で書き戻す
///
/// 以前は 1 つずつ書き直していて、途中で書けなくなると割れた（レビュー 2026-11-21）
pub fn change_key(vault: &Vault, old: &Key, new: &Key) -> Result<usize, LockError> {
    let mut targets = vault.scan_locked();
    let mut trashed = Vec::new();
    super::collect_files(&vault.trash_dir(), &mut trashed, super::is_locked_note);
    targets.extend(trashed);
    let mut opened = Vec::with_capacity(targets.len());
    for path in &targets {
        let text = zeroize::Zeroizing::new(read_locked(path, old)?);
        opened.push((path, text));
    }
    let mut prepared = Vec::with_capacity(opened.len());
    for (path, text) in &opened {
        // 失敗したら、書いたぶんの一時ファイルは prepared と一緒に落ちて消える
        prepared.push(prepare(path, new, text)?);
    }
    for (swapped, ((path, _), temp)) in opened.iter().zip(prepared).enumerate() {
        if let Err(error) = temp.persist(path) {
            // 入れ替えたぶんを古い鍵に戻す（残りの一時ファイルは落ちて消える）
            for (done, text) in opened.iter().take(swapped) {
                if let Err(undo) = write_locked(done, old, text) {
                    eprintln!("鍵を戻せなかった: {}: {undo}", done.display());
                }
            }
            return Err(system(error.error));
        }
    }
    Ok(opened.len())
}

/// 新しい鍵の暗号文を、本物の隣の一時ファイルに書き切る（入れ替えはまだ）。
/// 名前は autosave と同じ形（`.名前.xxxxxx.tmp`）なので、落ちて残っても掃除が拾う
fn prepare(path: &Path, key: &Key, text: &str) -> Result<tempfile::NamedTempFile, LockError> {
    use std::io::Write;
    let sealed = lock::seal(key, text)?;
    let folder = path.parent().unwrap_or(Path::new("."));
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("note");
    let mut temp = tempfile::Builder::new()
        .prefix(&format!(".{name}."))
        .suffix(".tmp")
        .tempfile_in(folder)
        .map_err(system)?;
    temp.write_all(&sealed).map_err(system)?;
    if let Ok(meta) = fs::metadata(path) {
        let _ = temp.as_file().set_permissions(meta.permissions());
    }
    temp.as_file().sync_all().map_err(system)?;
    let written = fs::read(temp.path()).map_err(system)?;
    if lock::open(key, &written)? != text {
        return Err(LockError::Corrupt);
    }
    Ok(temp)
}

#[cfg(test)]
#[allow(non_snake_case)]
mod tests {
    use super::*;
    use crate::lock::{Key, LockError, Params};
    use crate::test_support::temp_vault;

    fn key() -> Key {
        Key::create("合言葉", Params::FOR_TESTS).unwrap()
    }

    #[test]
    fn test_施錠ノートを書いて読むと元に戻り_ファイルに平文は無い() {
        let (root, _vault) = temp_vault();
        let path = root.path().join("秘密.md.enc");
        let key = key();
        write_locked(&path, &key, "# 秘密\n\n見られたくない語\n").unwrap();
        assert_eq!(
            read_locked(&path, &key).unwrap(),
            "# 秘密\n\n見られたくない語\n"
        );
        let bytes = std::fs::read(&path).unwrap();
        assert!(!String::from_utf8_lossy(&bytes).contains("見られたくない"));
    }

    #[test]
    fn test_解錠はパスワードが合えば鍵を返す() {
        let (root, vault) = temp_vault();
        write_locked(&root.path().join("秘密.md.enc"), &key(), "本文").unwrap();
        let unlocked = unlock(&vault, "合言葉").unwrap();
        assert_eq!(
            read_locked(&root.path().join("秘密.md.enc"), &unlocked).unwrap(),
            "本文"
        );
    }

    #[test]
    fn test_解錠はパスワードが違えば断る() {
        let (root, vault) = temp_vault();
        write_locked(&root.path().join("秘密.md.enc"), &key(), "本文").unwrap();
        assert_eq!(
            unlock(&vault, "ちがう").err(),
            Some(LockError::WrongPassword)
        );
    }

    #[test]
    fn test_施錠ノートが無ければ解錠できない() {
        let (_root, vault) = temp_vault();
        assert_eq!(
            unlock(&vault, "合言葉").err(),
            Some(LockError::NoLockedNotes)
        );
    }

    #[test]
    fn test_鍵が違うファイルは読めない() {
        let (root, _vault) = temp_vault();
        let path = root.path().join("秘密.md.enc");
        write_locked(&path, &key(), "本文").unwrap();
        assert_eq!(read_locked(&path, &key()).err(), Some(LockError::OtherKey));
    }

    // ---------------------------------------- 平文を書かせない関所（13-3 / 13-4）

    fn locked_note(root: &std::path::Path, name: &str, text: &str) -> std::path::PathBuf {
        let path = root.join(name);
        write_locked(&path, &key(), text).unwrap();
        path
    }

    #[test]
    fn test_読んで書き戻す道は施錠ノートを書き換えない() {
        // ピン留め・やることの完了・版の復元・リンクの書き換えは全部ここを通る。
        // 通すと暗号文の上に平文を書く
        let (root, vault) = temp_vault();
        let path = locked_note(root.path(), "秘密.md.enc", "本文");
        let before = std::fs::read(&path).unwrap();
        assert!(vault.write_with_version(&path, "x", "平文").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[test]
    fn test_施錠ノートの改名はファイル名だけ変え_中身にも履歴にも触らない() {
        let (root, vault) = temp_vault();
        let path = locked_note(root.path(), "秘密.md.enc", "# 秘密\n");
        let before = std::fs::read(&path).unwrap();
        let renamed = vault.rename(&path, "新しい題").unwrap();
        assert_eq!(renamed, root.path().join("新しい題.md.enc"));
        assert_eq!(std::fs::read(&renamed).unwrap(), before);
        let store = crate::history::store_root(&vault.managed_dir());
        assert!(!store.exists() || crate::history::usage(&store) == 0);
    }

    #[test]
    fn test_施錠ノートは複製しない() {
        let (root, vault) = temp_vault();
        let path = locked_note(root.path(), "秘密.md.enc", "本文");
        assert!(vault.duplicate(&path).is_err());
        assert_eq!(vault.scan().len(), 0, "平文の写しを作らない");
    }

    #[test]
    fn test_施錠ノートは退避しない() {
        let (root, _vault) = temp_vault();
        let dir = tempfile::TempDir::new().unwrap();
        crate::recovery::stash(dir.path(), &root.path().join("秘密.md.enc"), "平文").unwrap();
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn test_施錠ノートがあれば添付を使っていないとは言わない() {
        // 施錠ノートの中は見られないので、そこだけが使う画像を消してしまう
        let (root, vault) = temp_vault();
        std::fs::write(vault.attachments_dir().join("図.png"), b"png").unwrap();
        assert_eq!(vault.unused_attachments().len(), 1);
        locked_note(root.path(), "秘密.md.enc", "![図](attachments/図.png)");
        assert!(vault.unused_attachments().is_empty());
    }

    // ------------------------------------------- 施錠する・外す・鍵の変更（13-5）

    #[test]
    fn test_施錠すると暗号文の_md_enc_ができ_元の_md_と版は消える() {
        let (root, vault) = temp_vault();
        let plain = crate::test_support::note(root.path(), "仕事/秘密.md", "# 秘密\n\n本文\n");
        vault.keep_version(&plain, "前の本文").unwrap();
        let key = key();
        let locked = lock_note(&vault, &plain, &key).unwrap();
        assert_eq!(locked, root.path().join("仕事/秘密.md.enc"));
        assert_eq!(read_locked(&locked, &key).unwrap(), "# 秘密\n\n本文\n");
        assert!(!plain.exists(), "平文の元を残さない");
        // 決定 4: 施錠する前の平文の版も消す（残すとそこから読める）
        let store = crate::history::store_root(&vault.managed_dir());
        assert!(crate::history::versions(&store, &vault.history_key(&plain)).is_empty());
    }

    #[test]
    fn test_施錠を外すと_md_に戻り_暗号文は消える() {
        let (root, _vault) = temp_vault();
        let key = key();
        let locked = root.path().join("秘密.md.enc");
        write_locked(&locked, &key, "本文\n").unwrap();
        let plain = unlock_note(&locked, &key).unwrap();
        assert_eq!(plain, root.path().join("秘密.md"));
        assert_eq!(std::fs::read_to_string(&plain).unwrap(), "本文\n");
        assert!(!locked.exists());
    }

    #[test]
    fn test_同じ名前があれば枝番で逃がし_上書きしない() {
        let (root, vault) = temp_vault();
        let key = key();
        locked_note(root.path(), "秘密.md.enc", "前からある");
        let plain = crate::test_support::note(root.path(), "秘密.md", "新しく施錠");
        let locked = lock_note(&vault, &plain, &key).unwrap();
        assert_eq!(locked, root.path().join("秘密-2.md.enc"));
    }

    #[test]
    fn test_鍵が違えば施錠を外さず_元を残す() {
        let (root, _vault) = temp_vault();
        let locked = locked_note(root.path(), "秘密.md.enc", "本文");
        assert!(unlock_note(&locked, &key()).is_err());
        assert!(locked.exists());
        assert!(!root.path().join("秘密.md").exists());
    }

    #[test]
    fn test_施錠ノートでないものは外さず_施錠ノートは二重に施錠しない() {
        let (root, vault) = temp_vault();
        let plain = crate::test_support::note(root.path(), "普通.md", "本文");
        assert!(unlock_note(&plain, &key()).is_err());
        let locked = locked_note(root.path(), "秘密.md.enc", "本文");
        assert!(lock_note(&vault, &locked, &key()).is_err());
    }

    #[test]
    fn test_パスワードを変えると全部の施錠ノートが新しい鍵で開き_古い鍵では開かない() {
        let (root, vault) = temp_vault();
        let old = key();
        let a = root.path().join("a.md.enc");
        let b = root.path().join("仕事/b.md.enc");
        std::fs::create_dir_all(b.parent().unwrap()).unwrap();
        write_locked(&a, &old, "甲").unwrap();
        write_locked(&b, &old, "乙").unwrap();
        // ゴミ箱の中も（戻したときに古いパスワードでしか開けないのを避ける）
        let trashed = vault.trash_dir().join("c.md.enc");
        write_locked(&trashed, &old, "丙").unwrap();

        let new = Key::create("新しい合言葉", Params::FOR_TESTS).unwrap();
        assert_eq!(change_key(&vault, &old, &new).unwrap(), 3);
        assert_eq!(read_locked(&a, &new).unwrap(), "甲");
        assert_eq!(read_locked(&b, &new).unwrap(), "乙");
        assert_eq!(read_locked(&trashed, &new).unwrap(), "丙");
        assert!(read_locked(&a, &old).is_err());
    }

    #[test]
    fn test_パスワードの変更で開けないものがあれば手を付ける前に止める() {
        // 半分だけ新しい鍵になると、どちらのパスワードでも全部は開けなくなる
        let (root, vault) = temp_vault();
        let old = key();
        let a = root.path().join("a.md.enc");
        write_locked(&a, &old, "甲").unwrap();
        locked_note(root.path(), "よそ.md.enc", "別の鍵"); // 別の salt
        let before = std::fs::read(&a).unwrap();
        let new = Key::create("新しい合言葉", Params::FOR_TESTS).unwrap();
        assert!(change_key(&vault, &old, &new).is_err());
        assert_eq!(std::fs::read(&a).unwrap(), before);
    }

    // -------------------------- 鍵の変更が途中で失敗しても割れない（レビュー 2026-11-21）

    #[test]
    fn test_鍵の変更が途中で書けなくなっても_全部が古いパスワードで開けるまま() {
        // 以前は 1 つずつ書き直していて、2 つ目で失敗すると 1 つ目だけ新しい鍵になった。
        // 古いパスワードでは解錠できず、新しいパスワードでは 2 つ目が読めなかった
        use std::os::unix::fs::PermissionsExt;
        let (root, vault) = temp_vault();
        let old = Key::create("古い", Params::FOR_TESTS).unwrap();
        for (folder, text) in [("a", "一"), ("b", "二")] {
            std::fs::create_dir_all(root.path().join(folder)).unwrap();
            write_locked(
                &root.path().join(format!("{folder}/{text}.md.enc")),
                &old,
                text,
            )
            .unwrap();
        }
        // 後に書き直す方（走査は名前順）のフォルダを書けなくする
        let blocked = root.path().join("b");
        std::fs::set_permissions(&blocked, std::fs::Permissions::from_mode(0o555)).unwrap();
        let new = Key::create("新しい", Params::FOR_TESTS).unwrap();
        let result = change_key(&vault, &old, &new);
        std::fs::set_permissions(&blocked, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(result.is_err());
        let key = unlock(&vault, "古い").expect("古いパスワードで解錠できる");
        for path in vault.scan_locked() {
            assert!(
                read_locked(&path, &key).is_ok(),
                "{path:?} が古い鍵で読めない"
            );
        }
        // 一時ファイルを残さない
        for folder in ["a", "b"] {
            let names: Vec<_> = std::fs::read_dir(root.path().join(folder))
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            assert!(names.iter().all(|n| n.ends_with(".md.enc")), "{names:?}");
        }
    }

    #[test]
    fn test_最初の施錠ノートが壊れていても_ほかのノートで解錠できる() {
        // 解錠は最初の 1 つだけで確かめていて、それが壊れている（同期の途中で切れた
        // など）と、ほかが正しくても解錠できなかった
        let (root, vault) = temp_vault();
        std::fs::write(root.path().join("a.md.enc"), b"OBOELOCK").unwrap();
        write_locked(&root.path().join("b.md.enc"), &key(), "本文").unwrap();
        let unlocked = unlock(&vault, "合言葉").unwrap();
        assert_eq!(
            read_locked(&root.path().join("b.md.enc"), &unlocked).unwrap(),
            "本文"
        );
    }

    #[test]
    fn test_最初の施錠ノートが別のパスワードでも_合うノートで解錠できる() {
        // 共有フォルダで別の Mac が別のパスワードで施錠したものが先に来ることがある
        let (root, vault) = temp_vault();
        let other = Key::create("別の", Params::FOR_TESTS).unwrap();
        write_locked(&root.path().join("a.md.enc"), &other, "よその").unwrap();
        write_locked(&root.path().join("b.md.enc"), &key(), "本文").unwrap();
        let unlocked = unlock(&vault, "合言葉").unwrap();
        assert_eq!(
            read_locked(&root.path().join("b.md.enc"), &unlocked).unwrap(),
            "本文"
        );
        // どれにも合わなければ「パスワードが違う」
        assert_eq!(
            unlock(&vault, "ちがう").err(),
            Some(LockError::WrongPassword)
        );
    }

    // ---------------- 名前がぶつかっても施錠ノートのまま（31-1 / レビュー 2026-12-24）

    fn put(path: &std::path::Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        write_locked(path, &key(), text).unwrap();
    }

    #[test]
    fn test_同名の施錠ノートを捨てて戻しても_施錠ノートのまま一覧に出る() {
        // 以前は `秘密.md-123.enc` になり、ゴミ箱に見えないまま期限で消えた
        let (root, vault) = temp_vault();
        let path = root.path().join("秘密.md.enc");
        put(&path, "一");
        let first = vault.trash_note(&path).unwrap();
        put(&path, "二");
        let second = vault.trash_note(&path).unwrap();
        assert!(super::super::is_locked_note(&second), "{second:?}");
        assert_eq!(vault.trash_entries().len(), 2);
        put(&path, "三");
        let back = vault.restore(&first).unwrap();
        assert_eq!(back.file_name().unwrap().to_str(), Some("秘密-2.md.enc"));
        assert_eq!(vault.scan_locked().len(), 2);
    }

    #[test]
    fn test_同名の施錠ノートがあるフォルダへ移しても_施錠ノートのまま() {
        let (root, vault) = temp_vault();
        let path = root.path().join("秘密.md.enc");
        put(&path, "一");
        put(&root.path().join("仕事/秘密.md.enc"), "二");
        let moved = vault.move_note(&path, "仕事").unwrap();
        assert_eq!(moved.file_name().unwrap().to_str(), Some("秘密-2.md.enc"));
        assert_eq!(vault.scan_locked().len(), 2);
    }

    #[test]
    fn test_崩れた名前の施錠ノートを直す_ほかのファイルは触らない() {
        let (root, vault) = temp_vault();
        put(&root.path().join("仕事/秘密.md.enc"), "一");
        put(&root.path().join("仕事/秘密.md-2.enc"), "二");
        put(&vault.trash_dir().join("日記.md-1798056994.enc"), "三");
        // 名前が似ていても中身が施錠ノートでなければ、人のファイル
        let other = root.path().join("控え.md-2.enc");
        std::fs::write(&other, b"not ours").unwrap();
        assert_eq!(vault.repair_locked_names(), 2);
        assert_eq!(vault.scan_locked().len(), 2);
        assert!(root.path().join("仕事/秘密-2.md.enc").is_file());
        assert_eq!(vault.trash_entries().len(), 1);
        assert!(other.is_file());
        assert_eq!(vault.repair_locked_names(), 0, "2 度目は何もしない");
    }
}
