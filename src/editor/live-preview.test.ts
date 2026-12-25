// ブロック系装飾（§6.4 のリビール表のブロック分）の検証。
// previewDecorations は EditorState だけで動く純関数なので DOM 無しで
// テストできる（widget の描画は除く — それは実機で見る）。

import { describe, expect, test, vi } from "vitest";
import {
  EditorSelection,
  EditorState,
  RangeSet,
  type Range,
} from "@codemirror/state";
import type { Decoration, DecorationSet } from "@codemirror/view";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { highlightTree, tagHighlighter, tags } from "@lezer/highlight";
import { FORMAT_COMMANDS } from "./format-commands";
import {
  bulletGlyph,
  blockWidgetDecorations,
  editorHighlights,
  blockWidgetField,
  previewDecorations,
  setSourceMode,
  setWysiwyg,
  sourceModeField,
  sourceModeFlipped,
  tableDecorations,
  tableField,
  typingLineField,
  wysiwygField,
  type TableData,
} from "./live-preview";
import { CheckboxWidget } from "./live-preview-widgets";
import { LANG } from "./test-utils";
import { markdownConfig } from "./extensions";

type Deco = {
  from: number;
  to: number;
  kind: string; // "hide" | "line:<class>" | "mark:<class>" | "bullet:<glyph>" | "checkbox:<checked>" | "hr"
  style?: string; // line / mark の style 属性（ぶら下げ幅など）
};

function stateOf(doc: string, anchor: number): EditorState {
  return EditorState.create({ doc, selection: { anchor }, extensions: [LANG] });
}

function decorationsOf(doc: string, anchor: number): Deco[] {
  return previewDecorations(stateOf(doc, anchor), 0, doc.length).map(simplify);
}

function blocksOf(doc: string, anchor: number): Deco[] {
  return blockWidgetDecorations(stateOf(doc, anchor)).map(simplify);
}

function tableWidgetOf(doc: string, anchor: number): TableData | null {
  const found = tableDecorations(stateOf(doc, anchor))
    .map((r) => r.value.spec as { widget?: { data?: TableData } })
    .find((spec) => spec.widget?.data !== undefined);
  return found?.widget?.data ?? null;
}

function simplify(range: Range<Decoration>): Deco {
  const spec = range.value.spec as {
    class?: string;
    attributes?: { class?: string; style?: string };
    widget?: {
      glyph?: string;
      checked?: boolean;
      url?: string;
      embedName?: string;
      mathml?: string;
      code?: string;
      summary?: string;
      rule?: boolean;
    };
  };
  let kind = "hide";
  if (spec.class) kind = `line:${spec.class}`;
  else if (spec.attributes?.class) kind = `mark:${spec.attributes.class}`;
  else if (spec.widget?.glyph !== undefined)
    kind = `bullet:${spec.widget.glyph}`;
  else if (spec.widget?.checked !== undefined)
    kind = `checkbox:${spec.widget.checked}`;
  else if (spec.widget?.url !== undefined) kind = `image:${spec.widget.url}`;
  else if (spec.widget?.embedName !== undefined)
    kind = `embed:${spec.widget.embedName}`;
  else if (spec.widget?.mathml !== undefined) kind = "math";
  else if (spec.widget?.code !== undefined) kind = "mermaid";
  else if (spec.widget?.summary !== undefined)
    kind = `summary:${spec.widget.summary}`;
  else if (spec.widget?.rule) kind = "setext";
  else if (spec.widget) kind = "hr";
  const style = spec.attributes?.style;
  return style
    ? { from: range.from, to: range.to, kind, style }
    : { from: range.from, to: range.to, kind };
}

/// 行クラスは複数付く（帯 + 上下の端）ので、**含むか**で見る。
const hasLineClass = (decos: Deco[], from: number, className: string) =>
  decos.some(
    (deco) =>
      deco.from === from &&
      deco.kind.startsWith("line:") &&
      deco.kind.slice("line:".length).split(" ").includes(className),
  );

const has = (decos: Deco[], expected: Deco) =>
  decos.some(
    (d) =>
      d.from === expected.from &&
      d.to === expected.to &&
      d.kind === expected.kind,
  );

describe("別名つきノートリンク（ADR-0064）", () => {
  const doc = "詳細は [[会議メモ|前回のまとめ]] を見よ";
  const open = doc.indexOf("[[");

  test("test_読むときは表示の字だけが残る", () => {
    const decos = decorationsOf(doc, 0); // カーソルは行の外
    // `[[` と `名前|` と `]]` を隠す
    expect(has(decos, { from: open, to: open + 2, kind: "hide" })).toBe(true);
    expect(
      has(decos, { from: open + 2, to: doc.indexOf("|") + 1, kind: "hide" }),
    ).toBe(true);
    const close = doc.indexOf("]]");
    expect(has(decos, { from: close, to: close + 2, kind: "hide" })).toBe(true);
  });

  test("test_カーソルを行に置くと生の字が出る（§6.4 のリビール）", () => {
    const decos = decorationsOf(doc, open + 3);
    expect(has(decos, { from: open, to: open + 2, kind: "hide" })).toBe(false);
    expect(
      has(decos, { from: open + 2, to: doc.indexOf("|") + 1, kind: "hide" }),
    ).toBe(false);
  });

  test("test_表示が空なら名前を隠さない（消えて押せなくなる）", () => {
    // `[[名前|]]` で 3 つのマークが全幅を覆うと、行に何も残らない
    // （レビュー 2026-09-14）。名前は残し、`[[` `]]` だけ隠す
    const empty = "[[会議メモ|]] を見よ";
    const decos = decorationsOf(empty, empty.length);
    expect(has(decos, { from: 0, to: 2, kind: "hide" })).toBe(true);
    const pipe = empty.indexOf("|");
    expect(has(decos, { from: 2, to: pipe + 1, kind: "hide" })).toBe(false);
    expect(has(decos, { from: pipe + 1, to: pipe + 3, kind: "hide" })).toBe(
      true,
    );
  });
});

describe("bulletGlyph", () => {
  test("深さで ● ○ ■ を巡回する（ADR-0026）", () => {
    expect([0, 1, 2, 3].map(bulletGlyph)).toEqual(["●", "○", "■", "●"]);
  });
});

describe("previewDecorations（ブロック系）", () => {
  test("引用は > を隠して行に縦バーのクラスを付ける", () => {
    const doc = "> 引用です\n\n本文";
    const decos = decorationsOf(doc, doc.length); // カーソルは引用の外
    expect(has(decos, { from: 0, to: 2, kind: "hide" })).toBe(true);
    expect(hasLineClass(decos, 0, "cm-blockquote-line")).toBe(true);
  });

  test("引用の行にカーソルがあると > を見せる（縦バーは維持）", () => {
    const doc = "> 引用です\n\n本文";
    const decos = decorationsOf(doc, 3); // 引用行の中
    expect(has(decos, { from: 0, to: 2, kind: "hide" })).toBe(false);
    expect(hasLineClass(decos, 0, "cm-blockquote-line")).toBe(true);
  });

  test("**中身の行にだけ**背景を付け、フェンス行を隠す", () => {
    // フェンス（```）は書き方であって中身ではない（`:::note` と同じ扱い）
    const doc = "本文\n\n```js\nconst a = 1;\n```\n\nあと";
    const decos = decorationsOf(doc, 0); // ブロックの外
    const fenceOpen = doc.indexOf("```js");
    const codeLine = doc.indexOf("const");
    const fenceClose = doc.lastIndexOf("```");
    expect(hasLineClass(decos, codeLine, "cm-codeblock-line")).toBe(true);
    expect(hasLineClass(decos, fenceOpen, "cm-codeblock-line")).toBe(false);
    expect(hasLineClass(decos, fenceClose, "cm-codeblock-line")).toBe(false);
    // 帯の上下の端には印が付く（内側に余白を作るため）
    expect(hasLineClass(decos, codeLine, "cm-codeblock-line-first")).toBe(true);
    expect(hasLineClass(decos, codeLine, "cm-codeblock-line-last")).toBe(true);
    expect(
      has(decos, { from: fenceOpen, to: fenceOpen + 5, kind: "hide" }),
    ).toBe(true);
    expect(
      has(decos, { from: fenceClose, to: fenceClose + 3, kind: "hide" }),
    ).toBe(true);
  });

  test("コードブロックの中にカーソルがあるとフェンスを見せる（背景は維持）", () => {
    const doc = "本文\n\n```js\nconst a = 1;\n```\n\nあと";
    const decos = decorationsOf(doc, doc.indexOf("const") + 2);
    const fenceOpen = doc.indexOf("```js");
    expect(
      has(decos, { from: fenceOpen, to: fenceOpen + 5, kind: "hide" }),
    ).toBe(false);
    // 背景は中身の行に残る（フェンス行には元から付けない）
    expect(hasLineClass(decos, doc.indexOf("const"), "cm-codeblock-line")).toBe(
      true,
    );
    expect(hasLineClass(decos, fenceOpen, "cm-codeblock-line")).toBe(false);
  });

  test("ファイル名があるときはラベルの行もブロックの中に入れる（Qiita風）", () => {
    // ラベルが帯の外に浮くと、どのブロックの名前か一目で結び付かない
    // （実機報告 2026-09-04）。ラベル行を帯の上端にしてブロックへ収める
    const doc = "本文\n\n```python:aaa.py\nx = 1\n```\n\nあと";
    const decos = decorationsOf(doc, 0);
    const fenceOpen = doc.indexOf("```python");
    const codeLine = doc.indexOf("x = 1");
    expect(hasLineClass(decos, fenceOpen, "cm-codeblock-line")).toBe(true);
    expect(hasLineClass(decos, fenceOpen, "cm-codeblock-line-first")).toBe(
      true,
    );
    // 中身の行は上端ではなくなる（余白と角丸はラベル行が持つ）
    expect(hasLineClass(decos, codeLine, "cm-codeblock-line")).toBe(true);
    expect(hasLineClass(decos, codeLine, "cm-codeblock-line-first")).toBe(
      false,
    );
  });

  test("test_リストの行で開いたフェンスでも箇条書きの印を消さない（24-5）", () => {
    // 以前は開きフェンスの**行ごと**隠していて、同じ行の `- ` まで消えた
    const doc = "- 項目\n- ```js\n  x\n  ```\n\nあと";
    const decos = decorationsOf(doc, doc.length);
    const mark = doc.indexOf("- ```");
    const fence = doc.indexOf("```js");
    expect(
      decos.some((d) => d.kind === "hide" && d.from <= mark && d.to > mark),
    ).toBe(false);
    expect(
      decos.some((d) => d.from === mark && d.kind.startsWith("bullet:")),
    ).toBe(true);
    expect(has(decos, { from: fence, to: fence + 5, kind: "hide" })).toBe(true);
  });

  test("ファイル名が無ければフェンス行は今まで通り帯の外", () => {
    const doc = "本文\n\n```js\nconst a = 1;\n```\n\nあと";
    const decos = decorationsOf(doc, 0);
    const fenceOpen = doc.indexOf("```js");
    expect(hasLineClass(decos, fenceOpen, "cm-codeblock-line")).toBe(false);
  });

  test("水平線は線の描画に置き換え、カーソルが乗ると原文を見せる", () => {
    const doc = "a\n\n---\n\nb";
    const hrFrom = doc.indexOf("---");
    const away = decorationsOf(doc, 0);
    expect(has(away, { from: hrFrom, to: hrFrom + 3, kind: "hr" })).toBe(true);
    const onLine = decorationsOf(doc, hrFrom + 1);
    expect(has(onLine, { from: hrFrom, to: hrFrom + 3, kind: "hr" })).toBe(
      false,
    );
  });

  test("箇条書きの点は深さで描き分け、番号付きは残す", () => {
    const doc = "- 親\n  - 子\n\n1. 番号\n\n他";
    const decos = decorationsOf(doc, doc.length);
    expect(has(decos, { from: 0, to: 2, kind: "bullet:●" })).toBe(true);
    const child = doc.indexOf("- 子");
    expect(has(decos, { from: child, to: child + 2, kind: "bullet:○" })).toBe(
      true,
    );
    const ordered = doc.indexOf("1.");
    // 番号は隠さない・置き換えない（幅を揃える印は付く — 下のぶら下げのテスト）
    expect(
      decos.some(
        (d) =>
          d.from === ordered &&
          (d.kind === "hide" || d.kind.startsWith("bullet:")),
      ),
    ).toBe(false);
  });

  test("箇条書きの折り返しは点や番号の後ろに揃える（ぶら下げ。要望 2026-09-10）", () => {
    const hangOf = (decos: Deco[], from: number) =>
      decos.find((d) => d.from === from && d.kind === "line:cm-hang")?.style;
    // 点: 点の幅。点は 0.7em の字で描く（1.2em × 0.7 = 行の字で 0.84em）。
    // 行の字で 1.2em を取ると半字ぶん右へずれる（実機 2026-09-10）。
    // 入れ子は先頭の空白の字数ぶん（ch）を足す
    const bullets = "- 親\n  - 子\n\n他";
    const b = decorationsOf(bullets, bullets.length);
    expect(hangOf(b, 0)).toBe("--hang: calc(0ch + 0.84em)");
    expect(hangOf(b, bullets.indexOf("  - 子"))).toBe(
      "--hang: calc(2ch + 0.84em)",
    );
    // 番号: 「1. 」は 3ch、「10. 」は 4ch。番号の印にも同じ幅を付けて、
    // 字の幅が違うフォントでも折り返しの位置と揃う
    const ordered = "1. 一\n\n10. 十\n\n他";
    const o = decorationsOf(ordered, ordered.length);
    expect(hangOf(o, 0)).toBe("--hang: calc(0ch + 3ch)");
    expect(has(o, { from: 0, to: 3, kind: "mark:cm-list-number" })).toBe(true);
    expect(
      o.find((d) => d.from === 0 && d.kind === "mark:cm-list-number")?.style,
    ).toBe("width: 3ch");
    const ten = ordered.indexOf("10.");
    expect(hangOf(o, ten)).toBe("--hang: calc(0ch + 4ch)");
    // タスク: チェックボックスの幅（1.15em + 余白 0.4em）
    const task = "- [ ] やる\n\n他";
    expect(hangOf(decorationsOf(task, task.length), 0)).toBe(
      "--hang: calc(0ch + 1.55em)",
    );
    // カーソルが乗って原文を見せている間も、ぶら下げは外さない（行が跳ねない）
    expect(hangOf(decorationsOf(bullets, 2), 0)).toBe(
      "--hang: calc(0ch + 0.84em)",
    );
  });

  test("箇条書きの行にカーソルがあると原文を見せる", () => {
    const doc = "- 項目\n\n他";
    const decos = decorationsOf(doc, 3);
    expect(decos.some((d) => d.kind.startsWith("bullet:"))).toBe(false);
  });

  test("タスクはチェックボックスに置き換え、完了状態を反映する", () => {
    const doc = "- [ ] やる\n- [x] 済み\n\n他";
    const decos = decorationsOf(doc, doc.length);
    expect(has(decos, { from: 0, to: 6, kind: "checkbox:false" })).toBe(true);
    const done = doc.indexOf("- [x]");
    expect(
      has(decos, { from: done, to: done + 6, kind: "checkbox:true" }),
    ).toBe(true);
  });

  test("ソースモード中はすべての装飾を止めて全表示にする", () => {
    const doc = "# 見出し\n\n**強調**と > 引用\n\n- 項目";
    const base = EditorState.create({
      doc,
      extensions: [LANG, sourceModeField],
    });
    expect(previewDecorations(base, 0, doc.length).length).toBeGreaterThan(0);
    const raw = base.update({ effects: setSourceMode.of(true) }).state;
    expect(previewDecorations(raw, 0, doc.length)).toEqual([]);
    const back = raw.update({ effects: setSourceMode.of(false) }).state;
    expect(previewDecorations(back, 0, doc.length).length).toBeGreaterThan(0);
  });

  test("選択範囲が交差する行は、選択の外のマーカーも全表示する", () => {
    const doc = "これは**強調**と*斜体*の行\n\nよそは**太字**のまま";
    const state = EditorState.create({
      doc,
      // 行頭の「これ」だけを選択（強調のマーカーにも端にも触れていない）
      selection: EditorSelection.single(0, 2),
      extensions: [LANG],
    });
    const decos = previewDecorations(state, 0, doc.length).map(simplify);
    const strong = doc.indexOf("**強調**");
    const other = doc.indexOf("**太字**");
    // 選択と同じ行のマーカーは隠さない
    expect(has(decos, { from: strong, to: strong + 2, kind: "hide" })).toBe(
      false,
    );
    // 選択の無い行のマーカーは隠したまま
    expect(has(decos, { from: other, to: other + 2, kind: "hide" })).toBe(true);
  });

  test("行まるごと画像の行は絵に置き換え、カーソルが乗るとソースを見せる", () => {
    const doc = "前\n\n![図](attachments/a.png)\n\n後";
    const from = doc.indexOf("![");
    const to = from + "![図](attachments/a.png)".length;
    const away = decorationsOf(doc, 0);
    expect(has(away, { from, to, kind: "image:attachments/a.png" })).toBe(true);
    // 置き換えた行では、内側のマーカー隠しを重ねない
    expect(
      away.some((d) => d.kind === "hide" && d.from >= from && d.to <= to),
    ).toBe(false);
    const onLine = decorationsOf(doc, from + 2);
    expect(onLine.some((d) => d.kind.startsWith("image:"))).toBe(false);
  });

  test("文中の画像とリモート画像は絵にしない（参照実装 ADR-0004 と同じ）", () => {
    const mid = "文中の ![図](attachments/a.png) は絵にしない\n\n他";
    expect(
      decorationsOf(mid, mid.length).some((d) => d.kind.startsWith("image:")),
    ).toBe(false);
    const remote = "![外](https://example.com/a.png)\n\n他";
    expect(
      decorationsOf(remote, remote.length).some((d) =>
        d.kind.startsWith("image:"),
      ),
    ).toBe(false);
  });

  test("previewDecorations はブロック構造に触れない（ViewPlugin の制約）", () => {
    // 実機で発覚: block widget や改行をまたぐ replace を ViewPlugin から
    // 出すと CM6 が拒否し、表が描かれなかった（2026-09-04）。
    // ブロック構造を変える装飾は StateField（tableDecorations）に置く
    const doc =
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n![図](attachments/a.png)\n\n---\n\n文";
    const state = stateOf(doc, doc.length - 1);
    for (const range of previewDecorations(state, 0, doc.length)) {
      const spec = range.value.spec as { block?: boolean };
      expect(spec.block ?? false, `block at ${range.from}`).toBe(false);
      if (range.from !== range.to) {
        expect(
          state.sliceDoc(range.from, range.to).includes("\n"),
          `改行またぎ at ${range.from}..${range.to}`,
        ).toBe(false);
      }
    }
  });

  test("表は範囲外にカーソルがあるとき table widget に置き換える", () => {
    const doc =
      "前\n\n| 名前 | 数 |\n| :--- | ---: |\n| りんご | 3 |\n| **太字** | 1 |\n\n後";
    const data = tableWidgetOf(doc, 0);
    expect(data).toEqual({
      header: [[{ text: "名前", kinds: [] }], [{ text: "数", kinds: [] }]],
      aligns: ["left", "right"],
      rows: [
        [[{ text: "りんご", kinds: [] }], [{ text: "3", kinds: [] }]],
        [[{ text: "太字", kinds: ["strong"] }], [{ text: "1", kinds: [] }]],
      ],
    });
    // 置き換えた範囲では内側のマーカー隠しを重ねない
    const from = doc.indexOf("|");
    const decos = decorationsOf(doc, 0);
    expect(decos.some((d) => d.kind === "hide" && d.from >= from)).toBe(false);
  });

  test("空のセルは空のまま残し、後ろのセルを前へ詰めない（実機 2026-09-10）", () => {
    // Lezer の Table は中身の無いセルに TableCell ノードを作らないので、
    // ノードだけ数えると左上の空セルが消えて bbb/ccc が 1 つ左へずれる
    const head =
      "|  | aaa | bbb | ccc |\n| --- | --- | --- | --- |\n| テスト | 123 | 456 | 789 |\n\n他";
    const first = tableWidgetOf(head, head.length)!;
    expect(first.header).toEqual([
      [],
      [{ text: "aaa", kinds: [] }],
      [{ text: "bbb", kinds: [] }],
      [{ text: "ccc", kinds: [] }],
    ]);
    expect(first.rows[0]).toHaveLength(4);
    // 途中の空セルも同じ
    const middle =
      "| aaa |  | bbb | ccc |\n| --- | --- | --- | --- |\n| テスト | 123 | 456 | 789 |\n\n他";
    const second = tableWidgetOf(middle, middle.length)!;
    expect(
      second.header.map((cell) => cell.map((s) => s.text).join("")),
    ).toEqual(["aaa", "", "bbb", "ccc"]);
    // 行の側の空セル（末尾）も残す
    const tail = "| A | B |\n| --- | --- |\n| 1 |  |\n\n他";
    expect(tableWidgetOf(tail, tail.length)!.rows[0]).toEqual([
      [{ text: "1", kinds: [] }],
      [],
    ]);
  });

  test("文字色の span はタグを隠して中の文字に色を付け_触れると生のタグを見せる（ADR-0061）", () => {
    const doc = '前 <span style="color: red">大事</span> 後\n\n他';
    const open = doc.indexOf("<span");
    const openEnd = doc.indexOf(">") + 1;
    const close = doc.indexOf("</span>");
    const away = decorationsOf(doc, doc.length);
    expect(has(away, { from: open, to: openEnd, kind: "hide" })).toBe(true);
    expect(has(away, { from: close, to: close + 7, kind: "hide" })).toBe(true);
    const mark = away.find((d) => d.kind === "mark:cm-text-color");
    expect(mark).toBeTruthy();
    expect(mark!.from).toBe(openEnd);
    expect(mark!.to).toBe(close);
    expect(mark!.style).toBe("--text-color: red");
    // 触れている間は隠さない（色は付いたまま）
    const near = decorationsOf(doc, openEnd + 1);
    expect(near.some((d) => d.kind === "hide" && d.from === open)).toBe(false);
    expect(near.some((d) => d.kind === "mark:cm-text-color")).toBe(true);
  });

  test("受けない style の span は素のまま（隠さない・色も付けない）", () => {
    const doc = '<span style="color: red; font-size: 3em">大</span>\n\n他';
    const decos = decorationsOf(doc, doc.length);
    expect(decos.some((d) => d.kind === "mark:cm-text-color")).toBe(false);
    expect(decos.some((d) => d.kind === "hide" && d.from === 0)).toBe(false);
  });

  test("行まるごとの埋め込みは widget に置き換え_触れると原文_文中は置き換えない（ADR-0058）", () => {
    const doc = "前\n\n![[会議メモ#決定]]\n\n後";
    const from = doc.indexOf("![[");
    const to = from + "![[会議メモ#決定]]".length;
    const away = decorationsOf(doc, 0);
    expect(has(away, { from, to, kind: "embed:会議メモ#決定" })).toBe(true);
    const onLine = decorationsOf(doc, from + 3);
    expect(onLine.some((d) => d.kind.startsWith("embed:"))).toBe(false);
    const mid = "文中の ![[会議メモ]] は置き換えない\n\n他";
    expect(
      decorationsOf(mid, mid.length).some((d) => d.kind.startsWith("embed:")),
    ).toBe(false);
  });

  test("セル内のインライン記法を描き分ける（ADR-0031）", () => {
    const doc =
      "| A | B |\n| --- | --- |\n| `Cmd+N` を押す | a~~打ち消し~~と::目立つ:: |\n| [説明](https://x.com) | #タグ です |\n\n他";
    const data = tableWidgetOf(doc, doc.length)!;
    expect(data.rows[0][0]).toEqual([
      { text: "Cmd+N", kinds: ["code"] },
      { text: " を押す", kinds: [] },
    ]);
    expect(data.rows[0][1]).toEqual([
      { text: "a", kinds: [] },
      { text: "打ち消し", kinds: ["strike"] },
      { text: "と", kinds: [] },
      { text: "目立つ", kinds: ["highlight"] },
    ]);
    // リンクは対象外: 記号だけ消すと URL が見えなくなるので生のまま
    expect(data.rows[1][0]).toEqual([
      { text: "[説明](https://x.com)", kinds: [] },
    ]);
    // タグは # ごと描く
    expect(data.rows[1][1]).toEqual([
      { text: "#タグ", kinds: ["tag"] },
      { text: " です", kinds: [] },
    ]);
  });

  test("セル内の入れ子は種類の集合で持つ", () => {
    // 入れ子の形はオラクル済みの「**bold *em* here**」型を使う
    // （`**…*…***` のように閉じを繋げた形は参照実装でも対にならない）
    const doc = "| A |\n| --- |\n| **太字の*斜体*も** |\n\n他";
    const data = tableWidgetOf(doc, doc.length)!;
    expect(data.rows[0][0]).toEqual([
      { text: "太字の", kinds: ["strong"] },
      { text: "斜体", kinds: ["strong", "em"] },
      { text: "も", kinds: ["strong"] },
    ]);
  });

  test("表の中にカーソルがあるときは生のソースを見せる（表単位リビール）", () => {
    const doc = "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n他";
    expect(tableWidgetOf(doc, doc.indexOf("1"))).toBeNull();
    expect(tableWidgetOf(doc, doc.length)).not.toBeNull();
  });

  test("表に関わらない編集では表の装飾セットを使い回す（性能）", () => {
    // ベンチで発覚: 打鍵・カーソル移動のたびに全表を再抽出すると
    // 10,000 語 + 多数の表で p95 が 16ms を割る
    const doc =
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n本文の段落。\n\nもう一つの段落。";
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, tableField],
    });
    const before = state.field(tableField);
    expect(before.size).toBe(1);

    // 表から離れた場所での挿入 → 同じ装飾セットのまま（位置写像のみ）
    const typed = state.update({
      changes: { from: doc.length, insert: "あ" },
      selection: { anchor: doc.length + 1 },
    }).state;
    expect(typed.field(tableField).size).toBe(1);
    expect((typed.field(tableField) as unknown) === (before as unknown)).toBe(
      false,
    ); // 写像で新しいインスタンスにはなる
    // 表の外どうしのカーソル移動 → 再計算しない（同一インスタンス）
    const moved = typed.update({
      selection: { anchor: doc.indexOf("段落") },
    }).state;
    expect(moved.field(tableField)).toBe(typed.field(tableField));

    // 表へカーソルが入る → リビール（装飾が消える）
    const inTable = moved.update({ selection: { anchor: 2 } }).state;
    expect(inTable.field(tableField).size).toBe(0);
    // 表から出る → 表が戻る
    const outAgain = inTable.update({
      selection: { anchor: doc.indexOf("本文") },
    }).state;
    expect(outAgain.field(tableField).size).toBe(1);

    // 表の中身を編集 → 再抽出される（古いセルのまま残らない）
    const edited = outAgain.update({
      changes: {
        from: doc.indexOf("1"),
        to: doc.indexOf("1") + 1,
        insert: "9",
      },
    }).state;
    const data = (
      edited.field(tableField).iter().value?.spec as {
        widget?: { data?: TableData };
      }
    ).widget?.data;
    expect(data?.rows).toEqual([
      [[{ text: "9", kinds: [] }], [{ text: "2", kinds: [] }]],
    ]);
  });

  test("チェックボックスへのイベントは CM6 に渡さない（実機の回帰）", () => {
    // ignoreEvent が false だと、mousedown で CM6 がカーソルをその行に置き、
    // リビールで widget が消えて click が成立しない（2026-09-03 実機で発覚）
    const doc = "- [ ] やる\n\n他";
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG],
    });
    const checkbox = previewDecorations(state, 0, doc.length)
      .map(
        (r) =>
          r.value.spec as {
            widget?: { checked?: boolean; ignoreEvent?: (e: Event) => boolean };
          },
      )
      .find((spec) => spec.widget?.checked !== undefined)?.widget;
    expect(checkbox).toBeDefined();
    expect(checkbox!.ignoreEvent!(new Event("mousedown"))).toBe(true);
  });
});

describe("セル内の <br>（ADR-0028）", () => {
  test("test_brで断片が分かれ改行として描かれる", () => {
    const doc = "| 列A |\n| --- |\n| 一行目<br>二行目 |\n";
    const data = tableWidgetOf(doc, doc.length);
    expect(data).not.toBeNull();
    expect(data!.rows[0][0]).toEqual([
      { text: "一行目", kinds: [] },
      { text: "\n", kinds: ["br"] },
      { text: "二行目", kinds: [] },
    ]);
  });

  test("test_変種のbrも同義", () => {
    const doc = "| 列A |\n| --- |\n| a<br/>b<BR />c |\n";
    const data = tableWidgetOf(doc, doc.length);
    const kinds = data!.rows[0][0].map((s) => s.kinds.join(","));
    expect(kinds).toEqual(["", "br", "", "br", ""]);
  });

  test("test_本文のbrは文字のまま", () => {
    // <br> が意味を持つのは表のセルの中だけ（ADR-0028）
    const doc = "本文の<br>はそのまま\n";
    const decos = decorationsOf(doc, doc.length);
    expect(decos.every((d) => d.kind !== "hide")).toBe(true);
  });
});

describe("数式（ADR-0036）", () => {
  test("インライン数式を組んで置き換える", () => {
    const doc = "式は $E = mc^2$ です";
    const from = doc.indexOf("$");
    const to = doc.lastIndexOf("$") + 1;
    expect(has(decorationsOf(doc, 0), { from, to, kind: "math" })).toBe(true);
  });

  test("キャレットが触れている間は生の LaTeX に戻す", () => {
    const doc = "式は $E = mc^2$ です";
    const inside = doc.indexOf("mc");
    expect(decorationsOf(doc, inside).some((d) => d.kind === "math")).toBe(
      false,
    );
  });

  test("組めない式は置き換えない（直せる状態を保つ）", () => {
    const doc = "壊れた $\\frac{a$ です";
    expect(decorationsOf(doc, 0).some((d) => d.kind === "math")).toBe(false);
  });

  test("値段は数式にしない", () => {
    const doc = "価格は $100 と $200 です";
    expect(decorationsOf(doc, 0).some((d) => d.kind === "math")).toBe(false);
  });

  test("行をまたぐ `$$` ブロックを組む", () => {
    const doc = "本文\n\n$$\n\\frac{a}{b}\n$$\n\n続き";
    const from = doc.indexOf("$$");
    const to = doc.lastIndexOf("$$") + 2;
    expect(has(blocksOf(doc, 0), { from, to, kind: "math" })).toBe(true);
  });

  test("ブロックはどの行に触れても式全体が生に戻る", () => {
    const doc = "$$\n\\frac{a}{b}\n$$\n";
    const middle = doc.indexOf("frac");
    expect(blocksOf(doc, middle).some((d) => d.kind === "math")).toBe(false);
  });

  test("閉じの無い `$$` はブロックにしない（以降が全部数式にならない）", () => {
    const doc = "$$\n\\frac{a}{b}\n\nふつうの本文";
    expect(blocksOf(doc, 0).some((d) => d.kind === "math")).toBe(false);
  });

  test("コードの中は数式にしない", () => {
    const doc = "`$x$` と書く";
    expect(decorationsOf(doc, 0).some((d) => d.kind === "math")).toBe(false);
  });
});

describe("Mermaid 図（ADR-0021）", () => {
  const doc = "本文\n\n```mermaid\ngraph TD;\n  A-->B;\n```\n\n続き";

  test("ブロックまるごと図に置き換える", () => {
    const from = doc.indexOf("```");
    const to = doc.lastIndexOf("```") + 3;
    expect(has(blocksOf(doc, 0), { from, to, kind: "mermaid" })).toBe(true);
  });

  test("キャレットが触れている間はコードのまま（式と同じ判断）", () => {
    const inside = doc.indexOf("graph");
    expect(blocksOf(doc, inside).some((d) => d.kind === "mermaid")).toBe(false);
  });

  test("他の言語のフェンスは図にしない", () => {
    const code = "```js\nlet a = 1;\n```\n";
    expect(blocksOf(code, 0).some((d) => d.kind === "mermaid")).toBe(false);
  });
});

describe("ゾーン単位の差し替え（レビュー 2026-09-24 / 21-3）", () => {
  function widgetsOf(set: DecorationSet): unknown[] {
    const out: unknown[] = [];
    for (let cursor = set.iter(); cursor.value; cursor.next()) {
      out.push((cursor.value.spec as { widget?: unknown }).widget);
    }
    return out;
  }

  test("表の中の 1 字の編集は_その表だけ作り直し_ほかの表の widget はそのまま", () => {
    const doc =
      "| A | B |\n| --- | --- |\n| 1 | 2 |\n\n本文\n\n| C | D |\n| --- | --- |\n| 3 | 4 |\n\n末尾";
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, tableField],
    });
    const before = widgetsOf(state.field(tableField));
    expect(before).toHaveLength(2);
    // キャレットは末尾のまま、1 つ目の表のセルを書き換える（置換や色付けの経路）
    const at = doc.indexOf("1");
    const edited = state.update({
      changes: { from: at, to: at + 1, insert: "9" },
    }).state;
    const after = widgetsOf(edited.field(tableField));
    expect(after).toHaveLength(2);
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).toBe(before[1]);
    const data = (after[0] as { data: TableData }).data;
    expect(data.rows[0][0]).toEqual([{ text: "9", kinds: [] }]);
  });

  test("行が増える編集は表の分割かもしれないので数え直す（表が 2 つになる）", () => {
    const doc = "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\n末尾";
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, tableField],
    });
    expect(state.field(tableField).size).toBe(1);
    const at = doc.indexOf("| 3");
    const split = state.update({
      changes: { from: at, insert: "\n段落\n\n| E | F |\n| --- | --- |\n" },
    }).state;
    expect(split.field(tableField).size).toBe(2);
  });

  test("キャレットが外のまま数式ブロックの中身が置き換わると_widget も新しくなる", () => {
    const doc = "$$\na\n+\nb\n$$\n\n続き";
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, blockWidgetField],
    });
    const plus = doc.indexOf("+");
    const edited = state.update({
      changes: { from: plus, to: plus + 1, insert: "-" },
    }).state;
    const [widget] = widgetsOf(edited.field(blockWidgetField)) as {
      mathml: string;
    }[];
    expect(widget.mathml).not.toContain("<mo>+</mo>");
    expect(widget.mathml).toMatch(/<mo>[-−]<\/mo>/);
  });

  test("キャレットが外のまま図のコードが置き換わると_widget のコードも新しくなる", () => {
    const doc = "```mermaid\ngraph TD\nA-->B\nB-->C\nC-->D\n```\n\n続き";
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, blockWidgetField],
    });
    const at = doc.indexOf("B-->C");
    const edited = state.update({
      changes: { from: at, to: at + 5, insert: "B-->X" },
    }).state;
    const [widget] = widgetsOf(edited.field(blockWidgetField)) as {
      code: string;
    }[];
    expect(widget.code).toContain("B-->X");
  });

  test("チェックボックスの等価は印の状態だけ（上で 1 字打っても作り直さない）", () => {
    expect(new CheckboxWidget(false).eq(new CheckboxWidget(false))).toBe(true);
    expect(new CheckboxWidget(true).eq(new CheckboxWidget(false))).toBe(false);
  });

  test("引用の中の mermaid はコードの帯で見せる（生テキストにしない）", () => {
    const doc = "> ```mermaid\n> graph TD\n> A-->B\n> ```\n";
    const decos = decorationsOf(doc, doc.length);
    expect(decos.some((d) => d.kind.includes("cm-codeblock-line"))).toBe(true);
    // トップレベルの図は blockWidgetField が描くので、帯は掛けない
    const top = "```mermaid\ngraph TD\nA-->B\n```\n";
    expect(
      decorationsOf(top, top.length).some((d) =>
        d.kind.includes("cm-codeblock-line"),
      ),
    ).toBe(false);
  });
});

describe("差分更新は作り直しと同じ答えを出す（再レビュー 2026-09-25 / 21-5）", () => {
  type Shape = { from: number; to: number; widget: string }[];
  function shapeOf(set: DecorationSet): Shape {
    const out: Shape = [];
    for (let cursor = set.iter(); cursor.value; cursor.next()) {
      const spec = cursor.value.spec as {
        widget?: { data?: unknown; mathml?: string; code?: string };
        class?: string;
      };
      out.push({
        from: cursor.from,
        to: cursor.to,
        widget: JSON.stringify(
          spec.widget?.data ??
            spec.widget?.mathml ??
            spec.widget?.code ??
            spec.class,
        ),
      });
    }
    return out;
  }
  /// 解析を最後まで済ませた状態（済んでいれば同じ状態）。作った直後の木も、打鍵の
  /// あとの木も時間の予算の中で読めたところまでで、テストを並べて走らせて重いと
  /// 片方だけ途中で止まり、突き合わせの答えが揺れた（make check で 21-7 の乱数が
  /// たまに落ちた。2026-09-29）。済ませたら空の transaction で数え直させる
  function settled(state: EditorState): EditorState {
    if (syntaxTree(state).length >= state.doc.length) return state;
    ensureSyntaxTree(state, state.doc.length, 10_000);
    return state.update({}).state;
  }
  function rebuilt(doc: string, anchor: number, field: typeof tableField) {
    return shapeOf(
      settled(
        EditorState.create({
          doc,
          selection: { anchor },
          extensions: [LANG, sourceModeField, field],
        }),
      ).field(field),
    );
  }
  /// 決め打ちの乱数（毎回同じ列。落ちたら doc と操作の列を印字する）
  function rng(seed: number) {
    let x = seed;
    return () => {
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      return x / 0x7fffffff;
    };
  }

  test("表の先頭の縦棒を消す_見出し行を消す_引用の頭を足す", () => {
    const doc = "| a | b |\n| --- | --- |\n| 1 | 2 |\n\n本文";
    for (const change of [
      { from: 0, to: 1, insert: "" },
      { from: 0, to: 9, insert: "" },
      { from: 0, to: 0, insert: "> " },
    ]) {
      const state = EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [LANG, sourceModeField, tableField],
      });
      const next = state.update({ changes: change }).state;
      expect(shapeOf(next.field(tableField))).toEqual(
        rebuilt(next.doc.toString(), next.selection.main.head, tableField),
      );
    }
  });

  test("表の中で打った字がフェンスを開いて下の表を飲んでも数え直す（21-6）", () => {
    const doc =
      "| a | b |\n| --- | --- |\n| 1 | 2 |\n\n| c | d |\n| --- | --- |\n| 3 | 4 |\n";
    let state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, tableField],
    });
    const at = doc.indexOf("| 1");
    for (let n = 0; n < 3; n++) {
      state = state.update({ changes: { from: at + n, insert: "`" } }).state;
    }
    expect(shapeOf(state.field(tableField))).toEqual(
      rebuilt(state.doc.toString(), state.selection.main.head, tableField),
    );
  });

  test("離れた場所の_HTML_コメントが表と数式を飲んでも数え直す（21-6）", () => {
    const doc =
      "x\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n$$\nx+y\n$$\n\n続き";
    for (const field of [tableField, blockWidgetField]) {
      const state = EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [LANG, sourceModeField, field],
      });
      const next = state.update({ changes: { from: 0, insert: "<!--" } }).state;
      expect(shapeOf(next.field(field))).toEqual(
        rebuilt(next.doc.toString(), next.selection.main.head, field),
      );
    }
  });

  test("HTML_ブロック型_3〜5（処理命令・宣言・CDATA）が表と数式を飲んでも数え直す（21-7）", () => {
    const doc =
      "y\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n$$\nx+y\n$$\n\n続き";
    for (const opener of ["<?", "<!X", "<![CDATA["]) {
      for (const field of [tableField, blockWidgetField]) {
        const state = EditorState.create({
          doc,
          selection: { anchor: doc.length },
          extensions: [LANG, sourceModeField, field],
        });
        const next = state.update({
          changes: { from: 0, to: 1, insert: opener },
        }).state;
        expect(shapeOf(next.field(field)), opener).toEqual(
          rebuilt(next.doc.toString(), next.selection.main.head, field),
        );
      }
    }
  });

  test("HTML_の塊の開閉は記号でなく木で見る_型_4_の閉じと型_6_の空行（21-8）", () => {
    const head = "<!X\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n本文";
    const cases: {
      doc: string;
      change: { from: number; to?: number; insert: string };
    }[] = [
      // 型 4: `<!X` の下の本文に `>` を打つと $$ が解放される
      {
        doc: `${head}\n\n$$\nx+y\n$$\n`,
        change: { from: head.length, insert: ">" },
      },
      // 型 4: `>` を消すと再び飲まれる
      {
        doc: `${head}>\n\n$$\nx+y\n$$\n`,
        change: { from: head.length, to: head.length + 1, insert: "" },
      },
      // 型 6: `<div>` と表の間に見出しが 1 行ある（記号の ±1 行に `|` が無い）
      {
        doc: "y\n# h\n| a | b |\n| --- | --- |\n| 1 | 2 |\n",
        change: { from: 0, to: 1, insert: "<div>" },
      },
      // 型 6: 空行で閉じると表が現れる
      {
        doc: "<div>\nfoo\nbar\n| a | b |\n| --- | --- |\n| 1 | 2 |\n",
        change: { from: "<div>\nfoo".length, insert: "\n" },
      },
    ];
    for (const { doc, change } of cases) {
      for (const field of [tableField, blockWidgetField]) {
        const state = EditorState.create({
          doc,
          selection: { anchor: doc.length },
          extensions: [LANG, sourceModeField, field],
        });
        const next = state.update({ changes: change }).state;
        expect(shapeOf(next.field(field)), doc).toEqual(
          rebuilt(next.doc.toString(), next.selection.main.head, field),
        );
      }
    }
  });

  test("挿入の後ろ側で_HTML_の塊が生まれても数え直す_Enter_と貼り付け（21-10）", () => {
    const table = "\n# h\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n$$\nx+y\n$$\n";
    const cases: { doc: string; change: { from: number; insert: string } }[] = [
      // `<div>` の直前で Enter → `<div>` が塊として始まり、下の表と数式を飲む
      { doc: `foo<div>${table}`, change: { from: 3, insert: "\n" } },
      // 段落の途中へ `x\n\n<div>` を貼り付ける
      { doc: `foo bar${table}`, change: { from: 3, insert: "x\n\n<div>" } },
    ];
    for (const { doc, change } of cases) {
      for (const field of [tableField, blockWidgetField]) {
        const state = EditorState.create({
          doc,
          selection: { anchor: doc.length },
          extensions: [LANG, sourceModeField, field],
        });
        const next = state.update({ changes: change }).state;
        expect(shapeOf(next.field(field)), JSON.stringify(change)).toEqual(
          rebuilt(next.doc.toString(), next.selection.main.head, field),
        );
      }
    }
  });

  test("タグだけの行（型_7）は上の行しだいで塊になる_次の行も見る（21-10）", () => {
    const cases: {
      doc: string;
      change: { from: number; to?: number; insert: string };
    }[] = [
      // 空行に字を打つ → `<x-y>` は段落を割り込めず塊でなくなる（表が現れる）
      {
        doc: "foo\n\n<x-y>\n| a | b |\n| --- | --- |\n| 1 | 2 |\n",
        change: { from: 4, insert: "x" },
      },
      // 段落の字を消して空行にする → `<x-y>` が塊として始まり表を飲む
      {
        doc: "f\n<x-y>\n| a | b |\n| --- | --- |\n| 1 | 2 |\n",
        change: { from: 0, to: 1, insert: "" },
      },
      // 段落の行頭に `# ` を打って見出しにする → 同じく塊が始まる
      {
        doc: "f\n<x-y>\n| a | b |\n| --- | --- |\n| 1 | 2 |\n",
        change: { from: 0, insert: "# " },
      },
    ];
    for (const { doc, change } of cases) {
      const state = EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [LANG, sourceModeField, tableField],
      });
      const next = state.update({ changes: change }).state;
      expect(shapeOf(next.field(tableField)), JSON.stringify(change)).toEqual(
        rebuilt(next.doc.toString(), next.selection.main.head, tableField),
      );
    }
  });

  test("型_7_は下線入りの名前と_引用符の中の_>_も受ける（lezer と同じ判定。21-11）", () => {
    for (const tag of ["<x_y>", '<a title="x>y">']) {
      const doc = `# h\n${tag}\n| a | b |\n| --- | --- |\n| 1 | 2 |\n`;
      const state = EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [LANG, sourceModeField, tableField],
      });
      // 見出しを段落にする → タグ行は段落を割り込めず、塊でなくなる（表が現れる）
      const next = state.update({
        changes: { from: 0, to: 2, insert: "" },
      }).state;
      expect(shapeOf(next.field(tableField)), tag).toEqual(
        rebuilt(next.doc.toString(), next.selection.main.head, tableField),
      );
    }
  });

  test("型_6_の閉じタグの直上の段落を打っても_外の表と数式は作り直さない（21-11）", () => {
    const widgetsOf = (set: DecorationSet): unknown[] => {
      const out: unknown[] = [];
      for (let cursor = set.iter(); cursor.value; cursor.next()) {
        const widget = (cursor.value.spec as { widget?: unknown }).widget;
        if (widget) out.push(widget);
      }
      return out;
    };
    const doc =
      "<div>\n\n段落\n</div>\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n$$\nx+y\n$$\n";
    for (const field of [tableField, blockWidgetField]) {
      const state = EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [LANG, sourceModeField, field],
      });
      const before = widgetsOf(state.field(field));
      expect(before.length).toBeGreaterThan(0);
      const at = doc.indexOf("段落") + 2;
      const next = state.update({ changes: { from: at, insert: "z" } }).state;
      expect(widgetsOf(next.field(field))[0]).toBe(before[0]);
      expect(shapeOf(next.field(field))).toEqual(
        rebuilt(next.doc.toString(), next.selection.main.head, field),
      );
    }
  });

  test("行頭に空白のある型_6_の行は_上の行がリストかどうかで塊が変わる（21-12）", () => {
    const cases: {
      doc: string;
      change: { from: number; to?: number; insert: string };
    }[] = [
      // `- ` を消す → `  </details>` がリストから外れ、塊が伸びて表を飲む
      {
        doc: "段落\n- 項目\n  </details>\n| a | b |\n| --- | --- |\n| 1 | 2 |\n",
        change: { from: 3, to: 5, insert: "" },
      },
      // `- ` を足す → 逆に塊が項目の終わりで閉じ、表が現れる
      {
        doc: "段落\n項目\n  </details>\n| a | b |\n| --- | --- |\n| 1 | 2 |\n",
        change: { from: 3, insert: "- " },
      },
      // `  <div>` の下の数式も同じ
      {
        doc: "段落\n- 項目\n  <div>\n$$\nx+y\n$$\n",
        change: { from: 3, to: 5, insert: "" },
      },
    ];
    for (const { doc, change } of cases) {
      for (const field of [tableField, blockWidgetField]) {
        const state = EditorState.create({
          doc,
          selection: { anchor: doc.length },
          extensions: [LANG, sourceModeField, field],
        });
        const next = state.update({ changes: change }).state;
        expect(shapeOf(next.field(field)), doc).toEqual(
          rebuilt(next.doc.toString(), next.selection.main.head, field),
        );
      }
    }
  });

  test("塊の最初の行の字下げの中の編集と_表のすぐ下の空行を消す編集も数え直す（21-12）", () => {
    const cases: {
      doc: string;
      change: { from: number; to?: number; insert: string };
    }[] = [
      // `  <an>` の字下げの中に字を打つと塊が壊れ、飲まれていた表が現れる
      {
        doc: "text\n\n  <an>\n<x-y/>\n| a | b |\n| --- | --- |\n| 1 | 2 |\n",
        change: { from: 6, insert: "!" },
      },
      // 最後の行が `|` を持たない表の下の空行を消すと、表が伸びる
      {
        doc: "| a |\n| - |\nlast\n\npara\n<div>\n",
        change: {
          from: "| a |\n| - |\nlast\n".length,
          to: "| a |\n| - |\nlast\n\n".length,
          insert: "",
        },
      },
    ];
    for (const { doc, change } of cases) {
      const state = EditorState.create({
        doc,
        selection: { anchor: 0 },
        extensions: [LANG, sourceModeField, tableField],
      });
      const next = state.update({
        changes: change,
        selection: { anchor: 0 },
      }).state;
      expect(shapeOf(next.field(tableField)), doc).toEqual(
        rebuilt(next.doc.toString(), next.selection.main.head, tableField),
      );
    }
  });

  test("入れ子のゾーン_外側を差し替えても中の囲みの帯が消えない（21-12）", () => {
    const cases: { doc: string; at: number }[] = [
      // `<details>` の囲みの中の `:::note`。囲みの下のほうに打つ
      {
        doc: "<details>\n段落\n:::note\n中身\n:::\n\n本文\n\n</details>\n",
        at: "<details>\n段落\n:::note\n中身\n:::\n\n本".length,
      },
      // 閉じた数式の中に入った `:::note`（`$$` の対がずれた形）。数式の中で打つ
      {
        doc: "$$\nx\n:::note\n中身\n:::\ny\n$$\n\n続き",
        at: "$$\nx\n:::note\n中身\n:::\ny".length,
      },
    ];
    for (const { doc, at } of cases) {
      const state = EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [LANG, sourceModeField, blockWidgetField],
      });
      const next = state.update({ changes: { from: at, insert: "z" } }).state;
      expect(shapeOf(next.field(blockWidgetField)), doc).toEqual(
        rebuilt(
          next.doc.toString(),
          next.selection.main.head,
          blockWidgetField,
        ),
      );
    }
  });

  test("入れ子のゾーンが上限を超えたら全部数え直しても_作り直しと同じ答え（21-13）", () => {
    // 1 つの `<details>` の中に `:::note` を 40 個。外側に触れるとまとまりが上限を超える
    const notes = Array.from(
      { length: 40 },
      (_, i) => `:::note\n中身${i}\n:::\n`,
    ).join("\n");
    const doc = `<details>\n\n${notes}\n末尾\n\n</details>\n`;
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, blockWidgetField],
    });
    const at = doc.indexOf("末尾") + 1;
    const next = state.update({ changes: { from: at, insert: "z" } }).state;
    expect(shapeOf(next.field(blockWidgetField))).toEqual(
      rebuilt(next.doc.toString(), next.selection.main.head, blockWidgetField),
    );
    // キャレットを中へ入れて出す（差し替えの経路）でも同じ
    const inside = next.update({
      selection: { anchor: doc.indexOf("中身20") },
    }).state;
    expect(shapeOf(inside.field(blockWidgetField))).toEqual(
      rebuilt(
        inside.doc.toString(),
        inside.selection.main.head,
        blockWidgetField,
      ),
    );
  });

  test("リビール状態が一度に大量に変わっても_作り直しと同じ答え（21-14）", () => {
    // 囲みと数式を 40 組。全選択すると全部のゾーンのリビール状態が変わる
    const doc = Array.from(
      { length: 40 },
      (_, i) => `:::note\n中身${i}\n:::\n\n$$\nx_${i}\n$$\n`,
    ).join("\n");
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, blockWidgetField],
    });
    const all = state.update({
      selection: { anchor: 0, head: doc.length },
    }).state;
    expect(shapeOf(all.field(blockWidgetField))).toEqual(
      shapeOf(
        EditorState.create({
          doc,
          selection: { anchor: 0, head: doc.length },
          extensions: [LANG, sourceModeField, blockWidgetField],
        }).field(blockWidgetField),
      ),
    );
    const back = all.update({ selection: { anchor: doc.length } }).state;
    expect(shapeOf(back.field(blockWidgetField))).toEqual(
      rebuilt(back.doc.toString(), back.selection.main.head, blockWidgetField),
    );
  });

  test("setext_の下線を挟んだ_2_行上の編集でも_型_7_の塊の変化を数え直す（21-15）", () => {
    const doc = "a\n===\n<x-y>\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";
    const changes: { from: number; to?: number; insert: string }[] = [
      { from: 0, to: 1, insert: "" }, // 見出しの字を消す → 下線が段落になる
      { from: 0, insert: "# " }, // ATX 見出しにする → 下線は段落
      { from: 0, insert: "    " }, // 字下げでコードにする
    ];
    for (const change of changes) {
      const state = EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [LANG, sourceModeField, tableField],
      });
      const next = state.update({ changes: change }).state;
      expect(shapeOf(next.field(tableField)), JSON.stringify(change)).toEqual(
        rebuilt(next.doc.toString(), next.selection.main.head, tableField),
      );
    }
  });

  test("表のリビール状態が一度に大量に変わったら_1_表ずつ差し替えず全部数え直す（レビュー 2026-09-27）", () => {
    // 差し替えは変わった表ごとに RangeSet を組み直すので「変わった数 × 全表」に
    // なる。表 1,000 個で全選択して戻すと 19ms（全部数え直せば 5ms）だった。
    // ブロックの装飾は 21-14 で上限を入れたが、表には無かった
    const doc = Array.from(
      { length: 40 },
      (_, i) => `| A${i} | B |\n| --- | --- |\n| 1 | 2 |\n\n段落 ${i}\n`,
    ).join("\n");
    // **解析を最後まで済ませた**状態で作る。作った直後の木は時間枠の中で読めた
    // ところまでで、テストを並べて走らせて重いときは 40 個のうち 24 個で止まり、
    // 見比べる相手の答えが揺れた。済ませたら空の transaction で数え直させる
    //（解析が進んだら数え直す経路）
    const settled = (anchor: number, head = anchor) => {
      const created = EditorState.create({
        doc,
        selection: { anchor, head },
        extensions: [LANG, sourceModeField, tableField],
      });
      ensureSyntaxTree(created, created.doc.length, 10_000);
      return created.update({}).state;
    };
    const state = settled(doc.length);
    expect(state.field(tableField).size).toBe(40);
    const updates = vi.spyOn(RangeSet.prototype, "update");
    try {
      const all = state.update({
        selection: { anchor: 0, head: doc.length },
      }).state;
      all.field(tableField);
      expect(updates).not.toHaveBeenCalled();
      // 全選択の間は全部の表がソースに戻る（同じ選択で作り直したものと同じ）
      expect(shapeOf(all.field(tableField))).toEqual(
        shapeOf(settled(0, doc.length).field(tableField)),
      );
      const back = all.update({ selection: { anchor: doc.length } }).state;
      back.field(tableField);
      expect(updates).not.toHaveBeenCalled();
      expect(shapeOf(back.field(tableField))).toEqual(
        shapeOf(settled(doc.length).field(tableField)),
      );
      // 少しだけ変わるとき（キャレットが 1 つの表に入る）は今までどおり差し替え
      const at = doc.indexOf("A5");
      const one = back.update({ selection: { anchor: at } }).state;
      one.field(tableField);
      expect(updates).toHaveBeenCalled();
      expect(shapeOf(one.field(tableField))).toEqual(
        shapeOf(settled(at).field(tableField)),
      );
    } finally {
      updates.mockRestore();
    }
  });

  test("HTML_の塊の中の普通の打鍵では_外の表と数式を作り直さない（21-9）", () => {
    // 範囲が変わらない編集は写像だけで済ませる（以前は毎打鍵で全部数え直した）
    const widgetsOf = (set: DecorationSet): unknown[] => {
      const out: unknown[] = [];
      for (let cursor = set.iter(); cursor.value; cursor.next()) {
        const widget = (cursor.value.spec as { widget?: unknown }).widget;
        if (widget) out.push(widget);
      }
      return out;
    };
    const doc =
      "<div>\nabc\n</div>\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n$$\nx+y\n$$\n\n続き";
    for (const field of [tableField, blockWidgetField]) {
      const state = EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [LANG, sourceModeField, field],
      });
      const before = widgetsOf(state.field(field));
      expect(before.length).toBeGreaterThan(0);
      const at = doc.indexOf("abc") + 1;
      const next = state.update({ changes: { from: at, insert: "z" } }).state;
      const after = widgetsOf(next.field(field));
      expect(after).toEqual(before); // 同じ widget の実体のまま
      expect(after[0]).toBe(before[0]);
      expect(shapeOf(next.field(field))).toEqual(
        rebuilt(next.doc.toString(), next.selection.main.head, field),
      );
    }
  });

  test("表の行頭に飲み込む記号を打って消す_狙い撃ちの乱数（21-7）", () => {
    // 300 手の乱数は表が序盤に壊れて新しい分岐に届かない。表の行頭に限って
    // 開きと閉じを打ち、毎手で作り直しと突き合わせる
    const random = rng(20260926);
    const openers = ["```", "~~~", "<!--", "<?", "<pre>", "<![CDATA["];
    const base =
      "| a | b |\n| --- | --- |\n| 1 | 2 |\n\n本文\n\n| c | d |\n| --- | --- |\n| 3 | 4 |\n\n$$\nx+y\n$$\n";
    let state = EditorState.create({
      doc: base,
      selection: { anchor: base.length },
      extensions: [LANG, sourceModeField, tableField, blockWidgetField],
    });
    for (let step = 0; step < 60; step++) {
      const lines = state.doc.toString().split("\n");
      const starts: number[] = [];
      let offset = 0;
      for (const line of lines) {
        if (line.startsWith("|")) starts.push(offset);
        offset += line.length + 1;
      }
      if (starts.length === 0) break;
      const at = starts[Math.floor(random() * starts.length)];
      const opener = openers[Math.floor(random() * openers.length)];
      const check = (label: string) => {
        const doc = state.doc.toString();
        const head = state.selection.main.head;
        const caught = settled(state);
        expect(
          shapeOf(caught.field(tableField)),
          `${label} 表 step ${step}\n${doc}`,
        ).toEqual(rebuilt(doc, head, tableField));
        expect(
          shapeOf(caught.field(blockWidgetField)),
          `${label} ブロック step ${step}\n${doc}`,
        ).toEqual(rebuilt(doc, head, blockWidgetField));
      };
      for (let n = 0; n < opener.length; n++) {
        state = state.update({
          changes: { from: at + n, insert: opener[n] },
        }).state;
        check(`打つ ${opener}`);
      }
      state = state.update({
        changes: { from: at, to: at + opener.length, insert: "" },
      }).state;
      check(`消す ${opener}`);
    }
  });

  test("閉じの無い数式が下の囲みを包んでも_中で打つと囲みの装飾が消えない", () => {
    const doc = "$$\n:::note\n中\n:::\n$\nx+y\n\n続き";
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, blockWidgetField],
    });
    const at = doc.indexOf("x+y") + 1;
    const next = state.update({ changes: { from: at, insert: "z" } }).state;
    expect(shapeOf(next.field(blockWidgetField))).toEqual(
      rebuilt(next.doc.toString(), next.selection.main.head, blockWidgetField),
    );
  });

  test("乱数の編集_300_手で表と数式の差分更新が作り直しと一致する", () => {
    const random = rng(20260925);
    const parts = [
      "# 題\n",
      "| a | b |\n| --- | --- |\n| 1 | 2 |\n",
      "本文の段落。\n",
      "$$\nx+y\n$$\n",
      "| c | d |\n| --- | --- |\n| 3 | 4 |\n| 5 | 6 |\n",
      ":::note\n囲み\n:::\n",
      "```mermaid\ngraph TD\nA-->B\n```\n",
      "> 引用\n",
    ];
    let state = EditorState.create({
      doc: parts.join("\n"),
      selection: { anchor: 0 },
      extensions: [LANG, sourceModeField, tableField, blockWidgetField],
    });
    const pieces = [
      "|",
      "\n",
      "$$",
      "a",
      " ",
      "-",
      ":",
      "`",
      "$",
      "```",
      "<!--",
      "-->",
      "<pre>",
      "# ",
      "> ",
    ];
    const log: string[] = [];
    for (let step = 0; step < 300; step++) {
      const length = state.doc.length;
      const at = Math.floor(random() * (length + 1));
      const kind = random();
      const change =
        kind < 0.4 && at < length
          ? {
              from: at,
              to: Math.min(length, at + 1 + Math.floor(random() * 3)),
              insert: "",
            }
          : { from: at, insert: pieces[Math.floor(random() * pieces.length)] };
      const caret = Math.floor(random() * (length + 1));
      log.push(JSON.stringify({ change, caret }));
      // 編集とカーソル移動を別の transaction にする（両方の経路を通す）
      state = state.update({ changes: change }).state;
      state = state.update({
        selection: { anchor: Math.min(caret, state.doc.length) },
      }).state;
      const doc = state.doc.toString();
      const head = state.selection.main.head;
      expect(
        shapeOf(state.field(tableField)),
        `表 step ${step}\n${log.slice(-3).join("\n")}\n${doc}`,
      ).toEqual(rebuilt(doc, head, tableField));
      expect(
        shapeOf(state.field(blockWidgetField)),
        `ブロック step ${step}\n${log.slice(-3).join("\n")}\n${doc}`,
      ).toEqual(rebuilt(doc, head, blockWidgetField));
    }
  });
});

describe("長いノートの下のほうにある表（実機で発覚 2026-09-04）", () => {
  // 開いた時点では文書の途中までしか解析されていない。スクロールで解析が
  // 進んだことは docChanged にも selection にも出ないので、それを見ないと
  // **表が生のまま残る**
  const doc =
    "本文の行です。\n".repeat(4000) + "\n| a | b |\n| --- | --- |\n| 1 | 2 |\n";

  test("解析が届いていない間は表が見つからない（前提の確認）", () => {
    const state = EditorState.create({ doc, extensions: [LANG, tableField] });
    expect(state.field(tableField).size).toBe(0);
  });

  test("解析が進んだら数え直して表になる", () => {
    const state = EditorState.create({ doc, extensions: [LANG, tableField] });
    ensureSyntaxTree(state, doc.length, 5000);
    // 解析が進んだあとに来るトランザクション（中身は空でもよい）
    const next = state.update({}).state;
    expect(next.field(tableField).size).toBe(1);
  });
});

describe("plugin 由来の装飾は行をまたがない（実機で発覚 2026-09-04）", () => {
  // CM6 はブロック構造を変える装飾を plugin 由来の装飾に許さず、**投げる**
  // （画面が真っ白になる）。ADR-0035 が表で踏んだ罠を、数式と図でもう一度
  // 踏んだ。**この不変条件を試験で固定する**
  const docs = [
    "本文\n\n$$\n\\frac{a}{b}\n$$\n\n続き",
    "本文\n\n```mermaid\ngraph TD;\n  A-->B;\n```\n\n続き",
    "| a | b |\n| --- | --- |\n| 1 | 2 |\n",
    "# 見出し\n\n- 箇条書き\n\n> 引用\n\n```js\nlet a = 1;\n```\n",
  ];

  test("previewDecorations が返す範囲に改行が入らない", () => {
    for (const doc of docs) {
      for (const range of previewDecorations(stateOf(doc, 0), 0, doc.length)) {
        const spec = range.value.spec as { class?: string };
        if (spec.class) continue; // 行クラスは範囲を置き換えない
        expect(doc.slice(range.from, range.to)).not.toContain("\n");
      }
    }
  });
});

describe("囲みの見つけ方を 1 本の走査に寄せる（22-1）", () => {
  const noteLines = (doc: string) =>
    blocksOf(doc, doc.length).filter((deco) =>
      deco.kind.includes("cm-note-line"),
    );

  test("test_コードブロックを含む_note_も囲みにする（HTML 書き出しと同じ）", () => {
    // 以前はフェンスと重なる囲みを丸ごと外していて、帯も区切りの隠しも出なかった
    const doc = "前\n\n:::note warn\n```\ncode\n```\n:::\n\n後";
    expect(noteLines(doc).length).toBeGreaterThan(0);
  });

  test("test_フェンスの中の_:::_では_note_を閉じない", () => {
    const doc = ":::note\n```\n:::\n```\n本文\n:::\n\n後";
    const lines = noteLines(doc);
    // 帯は本文の行まで届く（フェンスの中の `:::` で閉じると本文に掛からない）
    expect(lines.some((deco) => deco.from === doc.indexOf("本文"))).toBe(true);
  });

  test("test_note_の中の_details_と_center_の中の_note_は囲みにしない（入れ子を許さない）", () => {
    const inNote = ":::note\n:::details 内\n中\n:::\n:::\n\n後";
    expect(
      blocksOf(inNote, inNote.length).some((deco) =>
        deco.kind.includes("cm-details-line"),
      ),
    ).toBe(false);
    const inCenter = ":::center\n:::note\n中\n:::\n:::\n\n後";
    expect(noteLines(inCenter)).toEqual([]);
  });
});

describe("段落と見出しを寄せる囲み（22-2 / ADR-0069）", () => {
  const aligned = (doc: string, anchor = doc.length) =>
    blocksOf(doc, anchor)
      .filter((deco) => deco.kind.includes("cm-align-"))
      .map((deco) => [
        doc.slice(deco.from, doc.indexOf("\n", deco.from)),
        deco.kind.replace("line:", ""),
      ]);
  const hidden = (doc: string, anchor = doc.length) =>
    blocksOf(doc, anchor)
      .filter((deco) => deco.kind === "hide")
      .map((deco) => doc.slice(deco.from, deco.to));

  test("test_中の段落を寄せ_囲みの行を隠す", () => {
    const doc = "前\n\n:::center\n題\n:::\n\n:::right\n署名\n:::\n\n後";
    expect(aligned(doc)).toEqual([
      ["題", "cm-align-center"],
      ["署名", "cm-align-right"],
    ]);
    expect(hidden(doc)).toEqual([":::center", ":::", ":::right", ":::"]);
  });

  test("test_寄せるのは段落と見出しだけ（決定 4）", () => {
    const doc = [
      ":::center",
      "# 見出し",
      "段落",
      "![絵](a.png)",
      "- 項目",
      "",
      "> 引用",
      "",
      "```",
      "コード",
      "```",
      "",
      "| a |",
      "| - |",
      "| 1 |",
      "",
      ":::",
      "",
      "後",
    ].join("\n");
    expect(aligned(doc).map(([text]) => text)).toEqual([
      "# 見出し",
      "段落",
      "![絵](a.png)",
    ]);
  });

  test("test_触れている間は囲みの行を見せ_寄せはそのまま", () => {
    const doc = ":::center\n題\n:::\n\n後";
    const inside = doc.indexOf("題");
    expect(hidden(doc, inside)).toEqual([]);
    expect(aligned(doc, inside)).toEqual([["題", "cm-align-center"]]);
  });

  test("test_中身だけで読む_直前の引用の続きにならない（外の編集で寄せが変わらない）", () => {
    // 文書全体の木では `署名` が引用の続き（lazy continuation）になる。中身だけで
    // 読めば段落（HTML 書き出しの markdown-it-container と同じ）
    const doc = "> q\n:::right\n署名\n:::\n\n後";
    expect(aligned(doc)).toEqual([["署名", "cm-align-right"]]);
    // 上の引用を見出しに変えても（囲みの外の編集）、寄せは作り直したものと同じ
    const alignedIn = (state: EditorState) => {
      const found: number[] = [];
      for (let c = state.field(blockWidgetField).iter(); c.value; c.next()) {
        const spec = c.value.spec as { class?: string };
        if (spec.class?.includes("cm-align-")) found.push(c.from);
      }
      return found;
    };
    const edited = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, blockWidgetField],
    }).update({ changes: { from: 0, insert: "#" } }).state;
    expect(alignedIn(edited)).toEqual([doc.indexOf("署名") + 1]);
  });

  test("test_寄せの_HTML_も同じに寄せ_タグの行を隠す（23-2）", () => {
    const doc = '前\n\n<div align="center">\n\n題\n\n</div>\n\n後';
    expect(aligned(doc)).toEqual([["題", "cm-align-center"]]);
    expect(hidden(doc)).toEqual(['<div align="center">', "</div>"]);
  });

  test("test_寄せの_HTML_のタグの行を書き換えたら数え直す（23-2。乱数で見つけた形）", () => {
    const fresh = (state: EditorState) =>
      EditorState.create({
        doc: state.doc,
        selection: state.selection,
        extensions: [LANG, sourceModeField, blockWidgetField],
      });
    const shape = (state: EditorState) => {
      const out: string[] = [];
      for (let c = state.field(blockWidgetField).iter(); c.value; c.next()) {
        const spec = c.value.spec as { class?: string };
        out.push(`${c.from}-${c.to}:${spec.class ?? "hide"}`);
      }
      return out;
    };
    const cases = [
      // 閉じのタグの中に 1 字打って閉じでなくする（seed 4）
      {
        doc: '- item\n\n<p align="right">\nsig\n</p>\n後',
        at: "</p>",
        insert: "_",
        offset: 2,
      },
      // 閉じのタグの行を次の行とつなぐ（seed 26）
      {
        doc: '<p align="right">\nsi\n</p>\n<x>',
        at: "</p>",
        insert: "",
        offset: 4,
        remove: 1,
      },
    ];
    for (const { doc, at, insert, offset, remove = 0 } of cases) {
      const pos = doc.indexOf(at) + offset;
      const state = EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [LANG, sourceModeField, blockWidgetField],
      }).update({ changes: { from: pos, to: pos + remove, insert } }).state;
      expect(shape(state), doc).toEqual(shape(fresh(state)));
    }
  });

  test("test_1_行の寄せの_HTML_はその行を寄せ_前後のタグを隠す（23-2 後半）", () => {
    const doc = '前\n\n<p align="center">題</p>\n\n後';
    expect(aligned(doc)).toEqual([
      ['<p align="center">題</p>', "cm-align-center"],
    ]);
    expect(hidden(doc)).toEqual(['<p align="center">', "</p>"]);
    // 触れている間はタグを見せる（寄せは残す）
    expect(hidden(doc, doc.indexOf("題"))).toEqual([]);
  });

  test("test_字下げコードの設定ごとに中身を読み直す（控えは解析の設定ごと。レビュー 2026-09-29）", () => {
    const doc = ":::center\n    字下げの行\n:::\n\n後";
    const alignedWith = (indentedCode: boolean) =>
      blockWidgetDecorations(
        EditorState.create({
          doc,
          selection: { anchor: doc.length },
          extensions: [markdownConfig(indentedCode)],
        }),
      ).filter((range) =>
        String((range.value.spec as { class?: string }).class ?? "").includes(
          "cm-align-",
        ),
      ).length;
    // 字下げコードを切れば段落なので寄せる。入れればコードなので寄せない。
    // 以前は中身の字だけで控えていて、先に数えた方の答えが返った
    expect(alignedWith(false)).toBe(1);
    expect(alignedWith(true)).toBe(0);
  });

  test("test_閉じの無い囲みは寄せない", () => {
    expect(aligned(":::center\n題\n\n後")).toEqual([]);
  });

  test("test_打鍵とキャレットの移動のあとも作り直したものと同じ", () => {
    const shape = (state: EditorState) => {
      const out: string[] = [];
      for (
        let cursor = state.field(blockWidgetField).iter();
        cursor.value;
        cursor.next()
      ) {
        const spec = cursor.value.spec as { class?: string };
        out.push(`${cursor.from}-${cursor.to}:${spec.class ?? "hide"}`);
      }
      return out;
    };
    const fresh = (state: EditorState) =>
      shape(
        EditorState.create({
          doc: state.doc,
          selection: state.selection,
          extensions: [LANG, sourceModeField, blockWidgetField],
        }),
      );
    const doc = "前\n\n:::center\n題\n本文\n:::\n\n後";
    let state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, blockWidgetField],
    });
    // 中に入る → 本文の行頭に `- ` を打って箇条書きにする → 外へ出る
    const steps = [
      { selection: { anchor: doc.indexOf("本文") } },
      {
        changes: { from: doc.indexOf("本文"), insert: "- " },
        selection: { anchor: doc.indexOf("本文") + 2 },
      },
      { selection: { anchor: doc.length + 2 } },
    ];
    for (const step of steps) {
      state = state.update(step).state;
      expect(shape(state), JSON.stringify(step)).toEqual(fresh(state));
    }
    expect(
      shape(state).some((entry) => entry.includes("cm-align-center")),
    ).toBe(true);
  });
});

describe("`:::note` の囲み（B-3）", () => {
  const doc = "前\n\n:::note warn\n注意です。\n:::\n\n後";

  test("**中身の行にだけ**色を付け、区切り行を隠す", () => {
    // 区切り（`:::note …` と `:::`）は書き方であって中身ではない
    const found = blocksOf(doc, 0);
    const lines = found.filter((deco) => deco.kind.startsWith("line:"));
    expect(lines).toHaveLength(1); // 本文の 1 行だけ
    expect(lines[0].kind).toContain("cm-note-warn");
    expect(lines[0].from).toBe(doc.indexOf("注意です。"));
    const hidden = found.filter((deco) => deco.kind === "hide");
    expect(hidden).toHaveLength(2); // 開きと閉じの行
  });

  test("区切り行が見えているときも、その行には色を付けない", () => {
    // 綴り違いは区切り行を隠さないが、帯は中身だけに掛かる
    const warm = ":::note warm\n本文\nもう 1 行\n:::\n";
    const lines = blocksOf(warm, 0).filter((deco) =>
      deco.kind.startsWith("line:"),
    );
    expect(lines).toHaveLength(2); // 本文の 2 行だけ
    expect(lines[0].from).toBe(warm.indexOf("本文"));
  });

  test("中身の無い囲みでも壊れない", () => {
    const empty = ":::note info\n:::\n";
    expect(() => blocksOf(empty, 0)).not.toThrow();
    expect(
      blocksOf(empty, 0).filter((deco) => deco.kind.startsWith("line:")),
    ).toHaveLength(0);
  });

  test("キャレットが触れている間は区切り行を見せる", () => {
    const inside = doc.indexOf("注意");
    const hidden = blocksOf(doc, inside).filter((d) => d.kind === "hide");
    expect(hidden).toHaveLength(0);
  });

  test("**知らない綴りは区切り行も隠さない**（間違いに気づける）", () => {
    const warm = "​:::note warm\n本文\n:::\n".replace("​", "");
    const found = blocksOf(warm, 0);
    expect(found.some((deco) => deco.kind.includes("cm-note-unknown"))).toBe(
      true,
    );
    expect(found.filter((deco) => deco.kind === "hide")).toHaveLength(0);
  });

  test("囲みの中の強調はふつうに効く（木を触っていない）", () => {
    const bold = ":::note info\n**強調**です\n:::\n";
    const marks = decorationsOf(bold, 0).filter((deco) => deco.kind === "hide");
    // `**` の開きと閉じが隠れている
    expect(marks.length).toBeGreaterThanOrEqual(2);
  });
});

describe("ソースモードの見た目（実機報告 2026-09-06）", () => {
  test("test_ソースモードでは装飾を 1 つも入れない", () => {
    // 記号を出すだけで太字や見出しの大きさが残っていると、
    // 「書いたとおり」に見えない
    expect(editorHighlights(true)).toEqual([]);
  });

  test("test_ふだんは装飾を入れる", () => {
    expect(editorHighlights(false).length).toBeGreaterThan(0);
  });
});

describe("折りたたみ（6-2）", () => {
  const doc = "前\n\n:::details 詳しく\n中身\n:::\n\n後";

  test("test_呼び名の行を差し替え、中身に線を引き、閉じを隠す", () => {
    const found = blocksOf(doc, 0);
    expect(found).toContainEqual({
      from: doc.indexOf(":::details"),
      to: doc.indexOf(":::details") + ":::details 詳しく".length,
      kind: "summary:詳しく",
    });
    expect(hasLineClass(found, doc.indexOf("中身"), "cm-details-line")).toBe(
      true,
    );
    expect(found.filter((deco) => deco.kind === "hide")).toHaveLength(1);
  });

  test("test_Qiita から貼った HTML も同じ見た目になる", () => {
    const pasted =
      "前\n\n<details><summary>詳しく</summary>\n中身\n</details>\n\n後";
    const found = blocksOf(pasted, 0);
    expect(found.some((deco) => deco.kind === "summary:詳しく")).toBe(true);
    expect(hasLineClass(found, pasted.indexOf("中身"), "cm-details-line")).toBe(
      true,
    );
  });

  test("test_呼び名が無ければ既定の呼び名を見せる", () => {
    const bare = "前\n\n:::details\n中身\n:::\n";
    expect(blocksOf(bare, 0).some((deco) => deco.kind === "summary:詳細")).toBe(
      true,
    );
  });

  test("test_キャレットが触れている間は生のまま", () => {
    const inside = doc.indexOf("中身");
    const found = blocksOf(doc, inside);
    expect(found.some((deco) => deco.kind.startsWith("summary:"))).toBe(false);
    expect(found.filter((deco) => deco.kind === "hide")).toHaveLength(0);
    // 中身の線は触れていても残す（`:::note` の帯と同じ作法）
    expect(hasLineClass(found, inside, "cm-details-line")).toBe(true);
  });

  test("test_コードフェンスの中では効かない", () => {
    const fenced = "```\n:::details 例\n中身\n:::\n```\n";
    expect(
      blocksOf(fenced, 0).some((deco) => deco.kind.startsWith("summary:")),
    ).toBe(false);
  });
});

describe("blockWidgetField の再計算の間引き（性能）", () => {
  // レビューで発覚: 毎打鍵・毎カーソル移動で全行走査 + 全数式の組み直しが
  // 走り、打鍵 p95 が 16ms を割った（実測 17〜25ms）。表と同じ
  // 「ゾーン + 位置写像 + リビール鍵」で間引く
  const doc = "$$\nx = 1\n$$\n\n:::note\n中身\n:::\n\n本文の段落。\nもう一つ。";

  function fieldStates() {
    return EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField, blockWidgetField],
    });
  }

  test("test_数式にも囲みにも関わらない編集では装飾セットを写像で使い回す", () => {
    const state = fieldStates();
    const before = state.field(blockWidgetField);
    expect(before.size).toBeGreaterThan(0);
    const typed = state.update({
      changes: { from: doc.length, insert: "あ" },
      selection: { anchor: doc.length + 1 },
    }).state;
    // 写像はするが再抽出はしない（中身のインスタンスが保たれる）
    const widgetsBefore = [...iterWidgets(before)];
    const widgetsAfter = [...iterWidgets(typed.field(blockWidgetField))];
    expect(widgetsAfter.length).toBe(widgetsBefore.length);
    expect(widgetsAfter[0]).toBe(widgetsBefore[0]);
  });

  test("test_ゾーンの外どうしのカーソル移動では再計算しない", () => {
    const state = fieldStates();
    const moved = state.update({
      selection: { anchor: doc.indexOf("本文") },
    }).state;
    expect(moved.field(blockWidgetField)).toBe(state.field(blockWidgetField));
  });

  test("test_数式へ入るとリビールし出ると戻る", () => {
    const state = fieldStates();
    const before = state.field(blockWidgetField).size;
    const inside = state.update({ selection: { anchor: 1 } }).state;
    expect(inside.field(blockWidgetField).size).toBeLessThan(before);
    const outside = inside.update({
      selection: { anchor: doc.indexOf("本文") },
    }).state;
    expect(outside.field(blockWidgetField).size).toBe(before);
  });

  test("test_数式の中身の編集では再抽出される", () => {
    const state = fieldStates();
    const edited = state.update({
      changes: {
        from: doc.indexOf("1"),
        to: doc.indexOf("1") + 1,
        insert: "2",
      },
    }).state;
    const widgets = [...iterWidgets(edited.field(blockWidgetField))];
    expect(
      widgets.some((w) => (w as { mathml?: string }).mathml?.includes("2")),
    ).toBe(true);
  });
});

function* iterWidgets(set: ReturnType<EditorState["field"]>) {
  const cursor = (
    set as {
      iter: () => {
        value: { spec: { widget?: object } } | null;
        next: () => void;
      };
    }
  ).iter();
  while (cursor.value) {
    if (cursor.value.spec.widget) yield cursor.value.spec.widget;
    cursor.next();
  }
}

describe("オートリンクの表示（レビュー 2026-09-04）", () => {
  test("test_山括弧だけ隠れてURLは見える", () => {
    const doc = "見よ <https://a.jp> を\n";
    const decos = decorationsOf(doc, doc.length);
    const url = [doc.indexOf("https"), doc.indexOf(">")];
    // URL 本体を覆う隠しが無いこと
    expect(
      decos.some(
        (d) => d.kind === "hide" && d.from <= url[0] && d.to >= url[1],
      ),
    ).toBe(false);
    // 山括弧（< と >）は隠れること
    expect(
      decos.filter(
        (d) =>
          d.kind === "hide" &&
          (d.from === doc.indexOf("<") || d.from === doc.indexOf(">")),
      ),
    ).toHaveLength(2);
  });

  test("test_ふつうのリンクのURLは今まで通り隠す", () => {
    const doc = "[説明](https://a.jp)\n";
    const decos = decorationsOf(doc, doc.length);
    expect(
      decos.some(
        (d) =>
          d.kind === "hide" &&
          d.from <= doc.indexOf("https") &&
          d.to >= doc.indexOf(")"),
      ),
    ).toBe(true);
  });
});

describe(":::note はコードフェンスの中では効かない（レビュー 2026-09-04）", () => {
  test("test_フェンス内の囲み記法は装飾しない", () => {
    const doc = "```markdown\n:::note\n中身\n:::\n```\n";
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField],
    });
    const decos = blockWidgetDecorations(state);
    expect(decos).toEqual([]);
  });

  test("test_フェンスの外の囲みは今まで通り効く", () => {
    const doc = ":::note\n中身\n:::\n";
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [LANG, sourceModeField],
    });
    expect(blockWidgetDecorations(state).length).toBeGreaterThan(0);
  });
});

describe("プレビューモード（ADR-0065。要望 2026-09-15）", () => {
  // カーソルを置いただけでは記法を出さず、**書き込んでいる行だけ**出す。
  // 直しは書式ツールバーの絵から行う前提
  const doc = "**太字** の行\n次の行";
  const inside = 3; // 「太」の中
  const wysiwyg = (anchor: number) =>
    EditorState.create({
      doc,
      selection: { anchor },
      extensions: [LANG, wysiwygField.init(() => true), typingLineField],
    });
  const marks = (state: EditorState) =>
    previewDecorations(state, 0, state.doc.length).map(simplify);
  const typeAt = (state: EditorState, pos: number) =>
    state.update({
      changes: { from: pos, insert: "あ" },
      selection: { anchor: pos + 1 },
      userEvent: "input.type",
    }).state;

  test("test_カーソルを置いただけでは記法を出さない", () => {
    expect(has(marks(wysiwyg(inside)), { from: 0, to: 2, kind: "hide" })).toBe(
      true,
    );
    // ふつうのライブプレビューなら同じ位置で現れる（§6.4）
    expect(
      has(decorationsOf(doc, inside), { from: 0, to: 2, kind: "hide" }),
    ).toBe(false);
  });

  test("test_書き込んでいる行だけ記法が出る", () => {
    const typed = typeAt(wysiwyg(inside), inside);
    expect(has(marks(typed), { from: 0, to: 2, kind: "hide" })).toBe(false);
  });

  test("test_別の行へ移ると再び隠れる", () => {
    const typed = typeAt(wysiwyg(inside), inside);
    const moved = typed.update({
      selection: { anchor: typed.doc.length },
    }).state;
    expect(has(marks(moved), { from: 0, to: 2, kind: "hide" })).toBe(true);
  });

  test("test_選択しただけでも出さない（見たままにするのが目的）", () => {
    const selected = EditorState.create({
      doc,
      selection: EditorSelection.range(0, 6),
      extensions: [LANG, wysiwygField.init(() => true), typingLineField],
    });
    expect(has(marks(selected), { from: 0, to: 2, kind: "hide" })).toBe(true);
  });

  test("test_ソースモードとは排他_片方を入れると他方が切れる", () => {
    const base = EditorState.create({
      doc,
      extensions: [LANG, sourceModeField, wysiwygField, typingLineField],
    });
    const seeing = base.update({ effects: setWysiwyg.of(true) }).state;
    expect(seeing.field(wysiwygField)).toBe(true);
    const source = seeing.update({ effects: setSourceMode.of(true) }).state;
    expect(source.field(sourceModeField)).toBe(true);
    expect(source.field(wysiwygField)).toBe(false);
    const back = source.update({ effects: setWysiwyg.of(true) }).state;
    expect(back.field(wysiwygField)).toBe(true);
    expect(back.field(sourceModeField)).toBe(false);
  });
});

describe("sourceModeFlipped（ソースの入り切りは値で見る。実機 2026-09-15）", () => {
  // ソース → プレビューでは `setSourceMode` の効果が流れず、field の排他で
  // ソースが黙って切れる。効果だけを見ていた Editor が装飾（太字・見出しの
  // 大きさ）を戻さず、プレビューに入っても素の字のままだった
  const base = EditorState.create({
    doc: "**太字**",
    extensions: [LANG, sourceModeField, wysiwygField, typingLineField],
  });
  const inSource = base.update({ effects: setSourceMode.of(true) }).state;

  test("test_ソースからプレビューに入るとソースが切れたと分かる", () => {
    const toPreview = inSource.update({ effects: setWysiwyg.of(true) }).state;
    expect(toPreview.field(sourceModeField)).toBe(false);
    expect(sourceModeFlipped(inSource, toPreview)).toBe(true);
  });

  test("test_ソースが切のままプレビューに入っても_ソースは変わっていない", () => {
    const toPreview = base.update({ effects: setWysiwyg.of(true) }).state;
    expect(sourceModeFlipped(base, toPreview)).toBe(false);
  });

  test("test_ソースの入り切りそのものも拾う", () => {
    expect(sourceModeFlipped(base, inSource)).toBe(true);
    expect(sourceModeFlipped(inSource, inSource)).toBe(false);
  });
});

describe("プレビューモードでもブロックのウィジェットはカーソルで現れる（実機 2026-09-15）", () => {
  // 表・図・数式は**書く面を持たない**（ウィジェットのまま直せない）ので、
  // プレビューモードでもカーソルが入れば生の記法に戻す。インラインと同じ作法
  const table = "前\n\n| 見出し1 | 見出し2 |\n| --- | --- |\n|  |  |\n\n後";
  const previewState = (doc: string, anchor: number) =>
    EditorState.create({
      doc,
      selection: { anchor },
      extensions: [LANG, wysiwygField.init(() => true), typingLineField],
    });
  const tableWidgetIn = (state: EditorState) =>
    tableDecorations(state).some(
      (r) => (r.value.spec as { widget?: unknown }).widget !== undefined,
    );

  test("test_表の外にカーソルがあれば表はウィジェット", () => {
    expect(tableWidgetIn(previewState(table, 0))).toBe(true);
  });

  test("test_表の中にカーソルを置くと生の記法に戻る（セルを直せる）", () => {
    const inCell = table.indexOf("| --- |") + 2;
    expect(tableWidgetIn(previewState(table, inCell))).toBe(false);
    // 書き込んでいなくても現れる（インライン記法の規則とは別）
  });

  test("test_数式ブロックも同じ", () => {
    const math = "前\n\n$$\nx^2\n$$\n\n後";
    const outside = blockWidgetDecorations(previewState(math, 0)).map(simplify);
    expect(
      outside.some(
        (d) =>
          d.kind.startsWith("hide") ||
          d.kind.includes("math") ||
          d.kind.includes("widget"),
      ),
    ).toBe(true);
    const inside = blockWidgetDecorations(
      previewState(math, math.indexOf("x^2")),
    ).map(simplify);
    expect(inside.length).toBeLessThan(outside.length);
  });
});

describe("棚卸しレビュー 2026-09-17（エディタ層）", () => {
  test("test_中身の無い色_span_で装飾が丸ごと死なない", () => {
    // 開きと閉じが隣接すると mark が空になり、CM6 が「Mark decorations may not
    // be empty」を投げて hideMarkers プラグインごと止まる → その文書では点も
    // 見出し隠しも全部消えていた
    const doc = '前 <span style="color: red"></span> 後\n\n- 項目';
    const ranges = previewDecorations(stateOf(doc, 0), 0, doc.length);
    expect(() => RangeSet.of(ranges, true)).not.toThrow();
    const decos = ranges.map(simplify);
    expect(decos.some((d) => d.kind.startsWith("bullet:"))).toBe(true);
  });

  test("test_プレビューモードで書式ツールバーを押しても記法は出ない", () => {
    // ADR-0065: 直しはツールバーから。コマンドの userEvent は "input" なので
    // 「打った」と見なして行を開いてしまっていた
    const base = EditorState.create({
      doc: "太字 の行\n次",
      selection: { anchor: 0, head: 2 },
      extensions: [LANG, wysiwygField.init(() => true), typingLineField],
    });
    let next = base;
    FORMAT_COMMANDS.strong({
      state: base,
      dispatch: (tr) => void (next = tr.state),
    });
    expect(next.doc.toString()).toBe("**太字** の行\n次");
    const decos = previewDecorations(next, 0, next.doc.length).map(simplify);
    expect(has(decos, { from: 0, to: 2, kind: "hide" })).toBe(true);
  });

  test("test_プレビューモードで行を移っても表の装飾は作り直さない", () => {
    // ブロックのウィジェットは「書き込んでいる行」を見ないので、その移り変わり
    // で数え直す理由が無い。全行走査 + JSON.stringify が行を移るごとに走っていた
    const doc =
      "| a | b |\n| --- | --- |\n| 1 | 2 |\n\n本文の段落。\nもう一つ。";
    const base = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [
        LANG,
        sourceModeField,
        wysiwygField.init(() => true),
        typingLineField,
        tableField,
      ],
    });
    const typed = base.update({
      changes: { from: doc.length, insert: "あ" },
      selection: { anchor: doc.length + 1 },
      userEvent: "input.type",
    }).state;
    const moved = typed.update({
      selection: { anchor: doc.indexOf("本文") },
    }).state;
    expect(moved.field(tableField)).toBe(typed.field(tableField));
  });

  test("test_脚注の定義行の本文は隠さない（参照実装と同じ）", () => {
    // `[^1]: 定義の本文` は Lezer では LinkReference。URL 扱いで本文まで隠れ、
    // 画面には `[^1]` だけが残っていた
    const doc = "本文[^1]。\n\n[^1]: 定義の本文\n";
    const decos = decorationsOf(doc, 0);
    const body = doc.indexOf("定義の本文");
    expect(
      decos.some(
        (d) => d.kind === "hide" && d.from <= body && d.to >= body + 5,
      ),
    ).toBe(false);
  });

  test("test_閉じの無いフェンスでも最後の行に帯が付く", () => {
    // 書きかけで打っている当の行が帯から外れて素の背景になっていた
    const doc = "```js\nconst a = 1;\nconst b = 2;";
    const decos = decorationsOf(doc, 0);
    expect(
      hasLineClass(decos, doc.indexOf("const b"), "cm-codeblock-line"),
    ).toBe(true);
  });
});

describe("棚卸しレビュー 2026-09-17（エディタ層の残り）", () => {
  test("test_引用の中の表とフェンスでも_2_行目以降の_>_を隠す", () => {
    // Lezer は継続行の QuoteMark を葉ブロック（Table / FencedCode）の子に置く。
    // そこへ潜らなかったので 1 行目の `> ` だけ隠れ、2 行目以降は生のまま出ていた
    const table = "> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n\n後";
    const decos = decorationsOf(table, table.length);
    for (const line of table.split("\n").slice(0, 3)) {
      const from = table.indexOf(line);
      expect(has(decos, { from, to: from + 2, kind: "hide" })).toBe(true);
    }
    const fence = "> ```\n> code\n> ```\n\n後";
    const fenced = decorationsOf(fence, fence.length);
    for (const line of fence.split("\n").slice(0, 3)) {
      const from = fence.indexOf(line);
      expect(has(fenced, { from, to: from + 2, kind: "hide" })).toBe(true);
    }
  });

  test("test_番号付きのやること_1._[_]_もチェックボックスになる", () => {
    // TaskList 拡張は番号付きでも Task ノードを作る（GFM もやること）。番号は
    // 残したまま `[ ]` だけを箱にする
    const doc = "1. [ ] やる\n2. [x] 済み\n\n他";
    const decos = decorationsOf(doc, doc.length);
    const first = doc.indexOf("[ ]");
    const second = doc.indexOf("[x]");
    expect(
      decos.some((d) => d.kind === "checkbox:false" && d.from === first),
    ).toBe(true);
    expect(
      decos.some((d) => d.kind === "checkbox:true" && d.from === second),
    ).toBe(true);
    // 番号は隠さない（ADR-0026）
    expect(has(decos, { from: 0, to: 2, kind: "hide" })).toBe(false);
  });
});

describe("17-4 の残り（2026-09-17 に決めた）", () => {
  test("test_Setext_見出しの下線は細い線として描く（空行が残らない）", () => {
    // `===` を隠すだけだと下線の行が空の 1 行として残っていた
    const doc = "題\n===\n\n本文";
    const decos = decorationsOf(doc, doc.length);
    expect(has(decos, { from: 2, to: 5, kind: "setext" })).toBe(true);
    expect(has(decos, { from: 2, to: 5, kind: "hide" })).toBe(false);
    const dashed = "題\n---\n\n本文";
    expect(
      has(decorationsOf(dashed, dashed.length), {
        from: 2,
        to: 5,
        kind: "setext",
      }),
    ).toBe(true);
    // 行にカーソルがあれば生の字
    expect(decorationsOf(doc, 3).some((d) => d.kind === "setext")).toBe(false);
  });

  test("test_プレビューモードでも水平線と埋め込みはカーソルで生に戻る_画像は絵のまま", () => {
    const preview = (doc: string, anchor: number) =>
      previewDecorations(
        EditorState.create({
          doc,
          selection: { anchor },
          extensions: [LANG, wysiwygField.init(() => true), typingLineField],
        }),
        0,
        doc.length,
      ).map(simplify);
    const hr = "a\n\n---\n\nb";
    expect(preview(hr, 0).some((d) => d.kind === "hr")).toBe(true);
    expect(
      preview(hr, hr.indexOf("---") + 1).some((d) => d.kind === "hr"),
    ).toBe(false);
    const embed = "前\n\n![[会議メモ]]\n\n後";
    expect(preview(embed, 0).some((d) => d.kind.startsWith("embed:"))).toBe(
      true,
    );
    expect(
      preview(embed, embed.indexOf("![[") + 2).some((d) =>
        d.kind.startsWith("embed:"),
      ),
    ).toBe(false);
    // 画像はつまみで大きさを変えられるので、カーソルを置いても絵のまま
    const image = "前\n\n![a](x.png)\n\n後";
    expect(
      preview(image, image.indexOf("![a") + 2).some((d) =>
        d.kind.startsWith("image:"),
      ),
    ).toBe(true);
  });

  test("test_引用とフェンスの行クラスは可視範囲の中だけ（T6）", () => {
    const doc = "> a\n> b\n> c\n\n```\nx\ny\nz\n```\n";
    const state = stateOf(doc, doc.length);
    // 1 行目だけが見えているとき、2 行目以降には行の装飾を積まない
    const partial = previewDecorations(state, 0, 3).map(simplify);
    expect(hasLineClass(partial, 0, "cm-blockquote-line")).toBe(true);
    expect(
      hasLineClass(partial, doc.indexOf("> b"), "cm-blockquote-line"),
    ).toBe(false);
    const fenceOnly = previewDecorations(
      state,
      doc.indexOf("x\n"),
      doc.indexOf("x\n") + 1,
    ).map(simplify);
    expect(
      hasLineClass(fenceOnly, doc.indexOf("x\n"), "cm-codeblock-line"),
    ).toBe(true);
    expect(
      hasLineClass(fenceOnly, doc.indexOf("z\n"), "cm-codeblock-line"),
    ).toBe(false);
  });
});

// `***` は太字と斜体の両方（HTML・Word・参照実装と同じ）。太字だけになっていた（34-11）
describe("三つ並べた * は太字と斜体（34-11）", () => {
  test("test_画面の字に両方の飾りが付く", () => {
    const doc = "前 ***強調*** 後";
    const styles = new Map<string, string>();
    highlightTree(
      syntaxTree(stateOf(doc, 0)),
      tagHighlighter([
        { tag: tags.strong, class: "strong" },
        { tag: tags.emphasis, class: "em" },
      ]),
      (from, to, classes) => void styles.set(doc.slice(from, to), classes),
    );
    const classes = [...styles].find(([text]) => text.includes("強調"))?.[1];
    expect(classes?.split(" ").sort()).toEqual(["em", "strong"]);
  });

  test("test_表のセルでも両方の種類になる", () => {
    const doc = "| A |\n| --- |\n| ***両方*** |\n\n他";
    expect(tableWidgetOf(doc, doc.length)?.rows[0][0]).toEqual([
      { text: "両方", kinds: ["strong", "em"] },
    ]);
  });
});

describe("リンクの題と参照の名前も隠す（34-14）", () => {
  const shown = (doc: string) => {
    let text = doc;
    for (const { from, to } of decorationsOf(doc, doc.length)
      .filter((deco) => deco.kind === "hide")
      .sort((a, b) => b.from - a.from)) {
      text = text.slice(0, from) + text.slice(to);
    }
    return text.split("\n")[0];
  };
  test("test_題は前の空白ごと隠す", () => {
    expect(shown('前[表示](https://example.com "題")後\n\n他')).toBe(
      "前表示後",
    );
  });
  test("test_定義のある参照リンクは_字だけにする", () => {
    const definition = "\n\n[Ref  A]: https://example.com\n\n他";
    expect(shown(`前[甲][ref a]後${definition}`)).toBe("前甲後");
    expect(shown(`前[Ref A][]後${definition}`)).toBe("前Ref A後");
  });
  test("test_定義の無い_甲_乙_は_書いた字を隠さない", () => {
    expect(shown("前[甲][乙]後\n\n他")).toContain("[乙]");
  });
});
