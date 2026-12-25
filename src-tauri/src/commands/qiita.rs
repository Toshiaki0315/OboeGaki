// Qiita への投稿（TASKS 第 14 群 / ADR-0063）。Tauri commands の薄い層（T3）。
// 分け方は commands/mod.rs を見る。
//
// **トークンを返す命令は作らない。** 画面が知るのは「入っているか」だけ（14-1）。

use super::{guarded, index_one, CmdError, CmdResult, WatchState};
use crate::qiita::{self, Draft, Keychain, Known, Remote, SecretStore, Ureq};
use crate::vault::Vault;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// トークンを Keychain に入れる（環境設定「Qiita」タブ）
#[tauri::command]
pub fn qiita_token_set(token: String) -> CmdResult<()> {
    qiita::save_token(&Keychain, &token).map_err(CmdError)
}

/// トークンが入っているか（値は返さない）
#[tauri::command]
pub fn qiita_token_saved() -> bool {
    qiita::token_saved(&Keychain)
}

/// トークンを Keychain から消す
#[tauri::command]
pub fn qiita_token_clear() -> CmdResult<()> {
    qiita::clear_token(&Keychain).map_err(CmdError)
}

/// 投稿の結果。text は front matter を書き戻した本文（開いているエディタが読み直す）
#[derive(serde::Serialize)]
pub struct Published {
    pub text: String,
    pub url: String,
    /// 新しく作った（限定共有で出した）か、既にある記事を更新したか
    pub created: bool,
}

/// 投稿はできたのに、ノートに控えを書けなかった記事（ノート → 記事）。覚えておかないと、
/// 次に押したときに 2 本目の記事になる（34-21）
pub(super) type Unrecorded = Mutex<HashMap<PathBuf, Known>>;

/// そのノートの記事。ノートに書いてあるもの → 書き戻せずに覚えてあるもの、の順
fn known_for(path: &Path, text: &str, pending: &Unrecorded) -> Option<Known> {
    qiita::known_of(text).or_else(|| {
        let pending = pending.lock().unwrap_or_else(|error| error.into_inner());
        pending.get(path).cloned()
    })
}

/// 投稿の控えをノートに書き戻し、書いた本文を返す。**ここで失敗しても記事はもう
/// ある** — 記事の場所と ID を文言で伝え、次は同じ記事の更新になるように覚えておく
fn record(
    vault: &Vault,
    path: &Path,
    remote: &Remote,
    pending: &Unrecorded,
    before_write: impl FnOnce(),
) -> CmdResult<String> {
    let write = || -> CmdResult<String> {
        // 送ったあとで本文が変わっていても（通信の間に保存された）、書き戻すのは今の本文に
        let current = crate::vault::read_note(path)?;
        let updated = qiita::record(&current, remote);
        if updated != current {
            before_write();
            vault.write_with_version(path, &current, &updated)?;
            index_one(vault, path);
        }
        Ok(updated)
    };
    let written = write();
    let mut pending = pending.lock().unwrap_or_else(|error| error.into_inner());
    match written {
        Ok(text) => {
            pending.remove(path);
            Ok(text)
        }
        Err(error) => {
            pending.insert(
                path.to_path_buf(),
                Known {
                    id: remote.id.clone(),
                    updated_at: Some(remote.updated_at.clone()),
                },
            );
            Err(CmdError(format!(
                "Qiita には出せましたが、記事の控えをノートに書き込めませんでした（{error}）。\
                 記事: {}。同じ記事を更新できるように、ノートの先頭の設定に \
                 `qiita: {}` と書いてください",
                remote.url, remote.id
            )))
        }
    }
}

/// ノートを Qiita へ出す（14-3 / 14-4 / 14-6）。送る形は TS の qiitaDraft が整えた
/// draft。front matter に `qiita:` があれば更新、無ければ限定共有で新規。成功したら
/// 記事 ID と更新時刻を front matter に書き戻す。**トークンは Rust の中だけで使う**。
/// 通信は待つので async（メインスレッドから逃がす）
#[tauri::command]
pub async fn qiita_publish(
    state: tauri::State<'_, WatchState>,
    root: String,
    path: String,
    draft: Draft,
) -> CmdResult<Published> {
    let path = guarded(&root, &path)?;
    super::refuse_locked(&path, "Qiita に出すことが")?;
    let token = Keychain
        .get()
        .ok()
        .flatten()
        .filter(|token| !token.is_empty())
        .ok_or_else(|| {
            CmdError("トークンが入っていません。環境設定の「Qiita」で入れてください".into())
        })?;
    let text = crate::vault::read_note(&path)?;
    let known = known_for(&path, &text, &state.unrecorded);
    let remote =
        qiita::publish(&Ureq::default(), &token, &draft, known.as_ref()).map_err(CmdError)?;
    let vault = Vault::new(&root);
    let text = record(&vault, &path, &remote, &state.unrecorded, || {
        state.suppressor.mark(&path)
    })?;
    Ok(Published {
        text,
        url: remote.url,
        created: known.is_none(),
    })
}

#[cfg(test)]
#[allow(non_snake_case)]
mod tests {
    use super::*;
    use crate::test_support::temp_vault;

    fn remote() -> Remote {
        Remote {
            id: "abc123".into(),
            url: "https://qiita.com/me/items/abc123".into(),
            updated_at: "2026-12-25T10:00:00+09:00".into(),
        }
    }

    #[test]
    fn test_record_控えをノートに書き戻す() {
        let (root, vault) = temp_vault();
        let path = root.path().join("記事.md");
        std::fs::write(&path, "# 記事\n").unwrap();
        let pending = Unrecorded::default();
        let text = record(&vault, &path, &remote(), &pending, || {}).unwrap();
        assert!(text.contains("qiita: abc123"), "{text}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        assert!(known_for(&path, "# 記事\n", &pending).is_none());
    }

    /// 投稿はできたのに書き戻せないと、記事の ID がどこにも残らず、次に押したときに
    /// 2 本目の記事になる（34-21）
    #[test]
    fn test_record_書き戻せなければ_場所を伝えて_次は同じ記事の更新にする() {
        let (root, vault) = temp_vault();
        let path = root.path().join("記事.md"); // 通信の間に消えた・動かされた
        let pending = Unrecorded::default();
        let error = record(&vault, &path, &remote(), &pending, || {}).unwrap_err();
        assert!(error.0.contains("https://qiita.com/me/items/abc123"));
        assert!(error.0.contains("qiita: abc123"));

        let known = known_for(&path, "# 記事\n", &pending).unwrap();
        assert_eq!(known.id, "abc123");
        assert_eq!(
            known.updated_at.as_deref(),
            Some("2026-12-25T10:00:00+09:00")
        );
        // ノートに書いてあるほうが先（手で直したものを尊重する）
        let written = "---\nqiita: xyz\n---\n# 記事\n";
        assert_eq!(known_for(&path, written, &pending).unwrap().id, "xyz");

        // 書き戻せたら忘れる
        std::fs::write(&path, "# 記事\n").unwrap();
        record(&vault, &path, &remote(), &pending, || {}).unwrap();
        assert!(known_for(&path, "# 記事\n", &pending).is_none());
    }
}
