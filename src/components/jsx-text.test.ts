// 画面に出る文の見張り（32-17）。JSX の地の文に書くと、
// - Markdown の `**` や `` ` `` は、記号のまま画面に出る
// - 途中の改行は空白 1 つになり、日本語の文の途中に隙間が空く
// 長い文は {"…"} で 1 本の字にする。

import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, test } from "vitest";

const HERE = new URL("./", import.meta.url);
const FILES = [
  "../App.tsx",
  ...readdirSync(HERE).filter((name) => /(?<!\.test)\.tsx$/.test(name)),
];

/// 部品の中の地の文（JsxText）を、行番号を添えて集める
function jsxTexts(): { where: string; text: string }[] {
  return FILES.flatMap((name) => {
    const source = ts.createSourceFile(
      name,
      readFileSync(new URL(name, HERE), "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const found: { where: string; text: string }[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isJsxText(node) && node.text.trim()) {
        const at = source.getLineAndCharacterOfPosition(node.getStart()).line;
        found.push({ where: `${name}:${at + 1}`, text: node.text });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  });
}

/// かな・漢字と、文の区切り（「＋ 新規」のような記号の後ろの空白は意図なので見ない）
const JAPANESE = "[\\u3001-\\u30ff\\u4e00-\\u9fff\\uff08\\uff09\\uff1a]";

describe("画面に出る文（32-17）", () => {
  const texts = jsxTexts();

  test("test_地の文に_Markdown_の記号を書かない", () => {
    expect(texts.length).toBeGreaterThan(50); // 集められている
    expect(texts.filter(({ text }) => /\*\*|`/.test(text))).toEqual([]);
  });

  test("test_日本語の途中に空白や改行を挟まない", () => {
    const gap = new RegExp(`${JAPANESE}\\s+${JAPANESE}`);
    expect(
      texts.filter(({ text }) => gap.test(text)).map(({ where }) => where),
    ).toEqual([]);
  });
});
