// App.tsx の配線の見張り（21-2）。App は 2,400 行の配線で、部品や hook の
// テストの外にある。環境設定の 3 つが**本文の**エディタに渡っていないことを
// 2026-09-06 から見逃していた（参照ペインにだけ渡していた）。丸ごとマウント
// するテストは IPC の差し替えが重いので、ここは字面で見張る（Rust の
// include_str! の自己参照テストと同じ構え）

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

const source = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");

/// `<Editor` から `/>` までの塊を全部取る
function editorBlocks(): string[] {
  return Array.from(source.matchAll(/<Editor\b[\s\S]*?\/>/g), (m) => m[0]);
}

describe("App の配線", () => {
  test("test_本文と参照ペインの_Editor_が_1_つずつある", () => {
    const blocks = editorBlocks();
    expect(blocks).toHaveLength(2);
    expect(blocks.filter((b) => b.includes("readOnly"))).toHaveLength(1);
  });

  test("test_環境設定のタブ幅_行番号_字下げコードが本文のエディタにも届く", () => {
    for (const block of editorBlocks()) {
      expect(block).toContain("tabWidth={settings.tabWidth}");
      expect(block).toContain("lineNumbers={settings.lineNumbers}");
      expect(block).toContain("indentedCode={settings.indentedCode}");
    }
  });

  test("test_本文のエディタは開いた回数だけで作り直す（設定の変化は Compartment が追う）", () => {
    const body = editorBlocks().find((b) => !b.includes("readOnly")) ?? "";
    expect(body).toContain("key={editorSession}");
  });

  test("test_参照ペインも開いた回数で作り直す（パスだと開き直しで本文が凍る。21-5）", () => {
    const side = editorBlocks().find((b) => b.includes("readOnly")) ?? "";
    expect(side).toContain("key={referenceSession}");
    expect(side).not.toContain("key={reference.path}");
  });

  test("test_開いているノートのやることの完了も文を突き合わせる（レビュー 2026-09-27）", () => {
    const body =
      /async function completeTask\([\s\S]*?\n {2}\}\n/.exec(source)?.[0] ?? "";
    expect(body).toContain("completeMatching(");
    // 行番号だけで印を書き換える道を残さない
    expect(body).not.toContain("setTaskDone(");
  });

  test("test_外で描き直した画像の読み直しが繋がっている（34-17）", () => {
    expect(source).toContain("useFreshImages();");
  });

  test("test_リンクの図は_組めなかったことも知らせる（34-9）", () => {
    const body =
      /async function showLinkGraph\([\s\S]*?\n {2}\}\n/.exec(source)?.[0] ??
      "";
    // 失敗を握ると「組んでいます…」が残り、待っても何も出ない
    expect(body).toContain('failureText("リンクの図を表示", error)');
  });

  test("test_編集メニューの書式の項目は_すべて_App_が受ける（23-1）", () => {
    const menu = readFileSync(
      new URL("../src-tauri/src/menu.rs", import.meta.url),
      "utf8",
    );
    const ids = Array.from(
      menu.matchAll(/item\("(format-[a-z]+)"/g),
      (m) => m[1],
    );
    // 寄せ（ADR-0069 の決定 5）もメニューに出ている
    expect(ids).toEqual(
      expect.arrayContaining(["format-center", "format-right"]),
    );
    for (const id of ids) {
      expect(source, id).toMatch(
        new RegExp(
          `"${id}": \\(\\) => editorRef\\.current\\?\\.applyFormat\\("${id.slice(7)}"\\)`,
        ),
      );
    }
  });

  test("test_終了は書き切ってから_窓が開いていても通す（24-1）", () => {
    const menu = readFileSync(
      new URL("../src-tauri/src/menu.rs", import.meta.url),
      "utf8",
    );
    // OS の標準の「終了」はその場で終える（書き切る間が無い）。自前の項目にする
    expect(menu).not.toContain("PredefinedMenuItem::quit");
    expect(menu).toMatch(
      /item\("app-quit", labels\.quit, Some\("CmdOrCtrl\+Q"\)\)/,
    );
    expect(source).toMatch(/"app-quit": \(\) => void quit\(\)/);
    // 書けも退避もできない字があれば聞く。確かめるのに失敗しても終える（32-1）
    expect(source).toMatch(
      /if \(await mayQuit\(\)\.catch\(\(\) => true\)\) await exitApp\(\)/,
    );
    expect(source).toMatch(/if \(await sync\.prepareToQuit\(\)\) return true/);
    expect(source).toMatch(/id === "save" \|\| id === "app-quit"/);
    expect(source).toContain("useSaveOnLeave(sync.flush, () => mayQuit())");
    // 窓を閉じる前に書き切る（onCloseRequested）と、Tauri は済んだあと窓を
    // destroy する。その権限が無いと、書き切ったあと窓が閉じなくなる
    const capability = JSON.parse(
      readFileSync(
        new URL("../src-tauri/capabilities/default.json", import.meta.url),
        "utf8",
      ),
    ) as { permissions: string[] };
    expect(capability.permissions).toContain("core:window:allow-destroy");
  });

  test("test_施錠と解除は_保存を止めて動かし_書けていない字があれば施錠しない（31-10）", () => {
    const bodyOf = (name: string) => {
      const start = source.indexOf(`async function ${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      return source.slice(start, source.indexOf("\n  }\n", start));
    };
    // 動かす間に打った字の自動保存が旧パスに書くと、平文の `.md` が蘇る
    expect(bodyOf("lockPath")).toContain("noteCommands.relocate(");
    expect(bodyOf("unlockCurrent")).toContain("noteCommands.relocate(");
    // 鍵を替える間に古い鍵で書くと、そのノートだけ開けなくなる
    expect(bodyOf("changeLockPassword")).toContain("noteCommands.whileHeld(");
    // 施錠ノートは平文を退避しないので、書けないまま閉じると打った字が消える
    const now = bodyOf("lockNow");
    expect(now.indexOf("!settled")).toBeGreaterThan(-1);
    expect(now.indexOf("!settled")).toBeLessThan(now.indexOf("lockForget()"));
  });

  test("test_施錠・パスワードの変更・Qiita_の窓は_失敗をステータスに出す（33-14）", () => {
    for (const [id, call] of [
      ["qiita-publish", "openQiitaPublish"],
      ["lock-password", "openLockPasswordChange"],
      ["unlock-note", "unlockCurrent"],
    ]) {
      const start = source.indexOf(`"${id}": () =>`);
      expect(start, id).toBeGreaterThan(-1);
      const action = source.slice(start, source.indexOf(`${call}()`, start));
      expect(action, id).toContain("runWithStatus(setStatus,");
    }
    // 施錠は自動でも走るので、中で受ける（鍵を消せなければ、施錠したと言わない）
    const start = source.indexOf("async function lockNow(");
    const now = source.slice(start, source.indexOf("\n  }\n", start));
    expect(now).toMatch(
      /try \{\s*await lockForget\(\);\s*\} catch \(error\) \{\s*setStatus\(failureText\("施錠", error\)\);\s*return false;/,
    );
  });

  test("test_保存できていない字があるまま_ファイルを読み直す操作へ進まない（32-1）", () => {
    const bodyOf = (name: string) => {
      const start = source.indexOf(`async function ${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      return source.slice(start, source.indexOf("\n  }\n", start));
    };
    for (const name of [
      "handleDuplicate",
      "openHistory",
      "lockCurrent",
      "openQiitaPublish",
      "handleCleanupAttachments",
    ]) {
      expect(bodyOf(name), name).toContain("if (!(await sync.settle()))");
    }
    // 保管フォルダを替える前は、ノートを替えるときと同じに聞く
    const choose = bodyOf("chooseVault");
    expect(choose.indexOf("noteCommands.mayLeave()")).toBeLessThan(
      choose.indexOf("await openVault("),
    );
    expect(choose).toContain('if (leave === "unsaved") await sync.park()');
  });

  test("test_開いているノートを動かす入口は_すべて_relocate_を通す（24-1）", () => {
    // フォルダの改名・移動は以前、動かした**後**に書き切っていて、待っていた保存が
    // 旧フォルダに書いた。一覧へのドロップも止めも付け替えもしていなかった
    for (const name of [
      "confirmFolderName",
      "handleMoveFolder",
      "handleDropOnFolder",
    ]) {
      const start = source.indexOf(`async function ${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      const body = source.slice(start, source.indexOf("\n  }\n", start));
      expect(body, name).toContain("noteCommands.relocate(");
    }
  });

  test("test_フォルダが動いたら_その中のフォルダでの絞り込みも付け替える（32-14）", () => {
    // 「仕事/2026」で絞ったまま「仕事」の名前を変えると、古い名前が残って
    // 一覧が空になっていた
    for (const name of [
      "confirmFolderName",
      "handleMoveFolder",
      "handleDeleteFolder",
    ]) {
      const start = source.indexOf(`async function ${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      const body = source.slice(start, source.indexOf("\n  }\n", start));
      expect(body, name).toContain("followFolder(");
      expect(body, name).not.toMatch(/folderFilter ===/);
      // 字面の置き換えは `$&` を含む名前で化ける（32-17）
      expect(body, name).not.toContain("currentPath.replace(");
    }
  });

  test("test_全ノートを読む置換のコマンドはメインのスレッドで動かさない（24-5）", () => {
    // 同期のコマンドは Tauri がメインのスレッドで動かすので、走る間は窓が固まる
    const text = readFileSync(
      new URL("../src-tauri/src/commands/text.rs", import.meta.url),
      "utf8",
    );
    for (const name of ["replace_preview", "replace_apply", "tag_rename"]) {
      expect(text, name).toMatch(new RegExp(`pub async fn ${name}\\(`));
    }
  });

  test("test_リンクを書き換えるノートの改名もメインのスレッドで動かさない（31-7）", () => {
    // リンク元が 300 件で約 3.6 秒、窓が固まった
    const text = readFileSync(
      new URL("../src-tauri/src/commands/notes.rs", import.meta.url),
      "utf8",
    );
    expect(text).toMatch(/pub async fn note_rename\(/);
  });

  test("test_索引の同期を待つフォルダの改名と移動もメインのスレッドで動かさない（24-5）", () => {
    // 同期が走っている間は同期の鍵を待つので、同期のコマンドだと終わるまで窓が固まった
    const text = readFileSync(
      new URL("../src-tauri/src/commands/folders.rs", import.meta.url),
      "utf8",
    );
    for (const name of ["folder_rename", "folder_move"]) {
      expect(text, name).toMatch(new RegExp(`pub async fn ${name}\\(`));
    }
  });

  test("test_PDF と読み込みのメニューも失敗を知らせる（24-5）", () => {
    // 中に catch の無い操作は、Rust が断っても無反応に見える（17-6）
    for (const id of [
      "export-pdf",
      "import-pdf",
      "import-pptx",
      "import-image",
      // 文字起こしの前後（部品の確かめ・ファイル選び）の失敗も（レビュー 2026-11-21）
      "import-audio",
    ]) {
      const line =
        new RegExp(`"${id}": \\(\\) =>[\\s\\S]*?\\),\\n`).exec(source)?.[0] ??
        "";
      expect(line, id).toContain("runWithStatus(");
    }
  });

  test("test_Cmd+クリックの外部リンクも失敗を知らせる（24-5）", () => {
    const body =
      /async function handleActivate\([\s\S]*?\n {2}\}\n/.exec(source)?.[0] ??
      "";
    expect(body).not.toContain("void openExternalUrl(action.payload);");
    expect(body).toContain("リンクを開けませんでした");
  });

  test("test_保管フォルダ全体の書き換えは_rewriteNotes_を通す（31-2）", () => {
    // 直に書き換えて adopt すると、待つ間に開いた別のノートへ本文が入る
    for (const name of ["confirmTagName", "handleReplaceAll"]) {
      const start = source.indexOf(`async function ${name}(`);
      const body = source.slice(start, source.indexOf("\n  }\n", start));
      expect(body, name).toContain("noteCommands.rewriteNotes(");
      expect(body, name).not.toContain("adopt(");
    }
  });
});
