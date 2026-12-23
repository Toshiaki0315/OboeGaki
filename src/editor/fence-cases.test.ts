// コードの囲みの見分け方（31-5）。見本は Rust（src-tauri/src/fence.rs）と共有。
// **見本そのものを、画面と同じパーサ（Lezer）で確かめる** — 行だけで見る近道の
// 規則が、画面の見え方とずれないように

import { readFileSync } from "node:fs";
import { language } from "@codemirror/language";
import { describe, expect, test } from "vitest";
import { stateOf } from "./test-utils";
import { fenceTracker } from "../markdown/fence";

const cases: { name: string; text: string; code: boolean[] }[] = JSON.parse(
  readFileSync("fixtures/fence-cases.json", "utf8"),
);

/// Lezer が FencedCode と見た行
function fencedLines(text: string): boolean[] {
  const state = stateOf(text);
  const parser = state.facet(language)?.parser;
  if (!parser) throw new Error("言語が無い");
  const found = text.split("\n").map(() => false);
  parser.parse(text).iterate({
    enter: (node) => {
      if (node.name !== "FencedCode") return;
      const last = state.doc.lineAt(node.to).number;
      for (let n = state.doc.lineAt(node.from).number; n <= last; n++) {
        found[n - 1] = true;
      }
    },
  });
  return found;
}

describe("fenceTracker: 共有の見本（fixtures/fence-cases.json）", () => {
  for (const { name, text, code } of cases) {
    test(`test_${name}`, () => {
      const step = fenceTracker();
      expect(text.split("\n").map((line) => step(line) !== "text")).toEqual(
        code,
      );
    });
    test(`test_見本は画面と同じ_${name}`, () => {
      // 末尾の空行や囲みの直後の空行は、画面の木では囲みに入ることがある
      const lines = text.split("\n");
      const seen = fencedLines(text).map((on, i) => on && lines[i] !== "");
      expect(seen).toEqual(code.map((on, i) => on && lines[i] !== ""));
    });
  }
});
