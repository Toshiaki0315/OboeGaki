// 木を待って受け取る（2026-09-05）。

import { describe, expect, test, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { treeOf } from "./parse-tree";
import { LANG } from "./test-utils";

function stateOf(doc: string) {
  return EditorState.create({
    doc,
    extensions: [LANG],
  });
}

describe("treeOf", () => {
  test("test_長いノートでも文書の終わりまで届く", () => {
    const filler = Array.from({ length: 3000 }, (_, i) => `行 ${i}`).join("\n");
    const state = stateOf(`# 頭\n\n${filler}\n\n## 最後\n`);
    expect(treeOf(state).length).toBe(state.doc.length);
  });

  test("test_途中までで足りるときは、そこまでで答える", () => {
    const state = stateOf("# 頭\n\n本文\n");
    expect(treeOf(state, 3).length).toBeGreaterThanOrEqual(3);
  });

  test("test_解析済みなら syntaxTree と同じ木", () => {
    const state = stateOf("# 頭\n");
    expect(treeOf(state).length).toBe(syntaxTree(state).length);
  });

  test("test_足場は_重い機械でも解析を途中で切り上げない", () => {
    // 時計が 1 回見るたびに 30ms 進む = CodeMirror の持ち時間（20ms）はすぐ尽きる
    let now = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 30));
    const doc = "# 頭\n\n- 一\n- 二\n\n```js\nconst a = 1;\n```\n\n## 最後\n";
    const state = stateOf(doc);
    clock.mockRestore();
    expect(syntaxTree(state).length).toBe(doc.length);
  });
});
