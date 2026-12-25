// Markdown をスライドの構造に割る（TASKS 4-5 / F-4）。
// 区切りは参照実装 core/slides.py と同じ（ユーザーと決めた並べ方）。

import { describe, expect, it, test } from "vitest";
import { renderBody } from "./export-html";
import {
  cardsOf,
  diagramsAsImages,
  MERMAID_IMAGE_PREFIX,
  plainText,
  splitDeck,
  type SlideBlock,
  codeBlocksOf,
} from "./slides";

/// 本文だけを見たいテスト用（装飾は runs が持つ）
const said = (block: SlideBlock) =>
  "runs" in block ? plainText(block.runs) : "";

/// 装飾ごと見たいテスト用（コード・表には runs が無い）
const runsOf = (block: SlideBlock) => ("runs" in block ? block.runs : []);
const plainOf = (block: SlideBlock) => plainText(runsOf(block));

describe("囲みの行はスライドに出さない（22-P）", () => {
  const blocksOf = (body: string) =>
    splitDeck(`## A\n\n${body}\n`).slides[0].blocks.map((block) => [
      block.kind,
      block.kind === "code" ? block.text : said(block),
    ]);

  test("test_note_と_details_は中身だけ残す", () => {
    expect(blocksOf(":::note warn\n注意\n:::")).toEqual([
      ["paragraph", "注意"],
    ]);
    // 折りたたみの呼び名は太字の段落として残す（24-5。HTML と同じ）
    expect(blocksOf(":::details 詳しく\n中身\n:::")).toEqual([
      ["paragraph", "詳しく"],
      ["paragraph", "中身"],
    ]);
  });

  test("test_前後の段落とは別の段落になる", () => {
    expect(blocksOf("前\n:::note\n注意\n:::\n後")).toEqual([
      ["paragraph", "前"],
      ["paragraph", "注意"],
      ["paragraph", "後"],
    ]);
  });

  test("test_中の箇条書きに閉じの行が混ざらない", () => {
    expect(blocksOf(":::note\n- a\n- b\n:::")).toEqual([
      ["bullet", "a"],
      ["bullet", "b"],
    ]);
  });

  test("test_コードの中の囲みの行はそのまま残す", () => {
    expect(blocksOf("```\n:::note\nx\n:::\n```")).toEqual([
      ["code", ":::note\nx\n:::"],
    ]);
    expect(blocksOf(":::note\n```\n:::\n```\n:::")).toEqual([["code", ":::"]]);
  });

  test("test_寄せの囲みの行も出さない（22-1 で見つけ方に入った。寄せるのは 22-5）", () => {
    expect(blocksOf(":::center\n題\n:::")).toEqual([["paragraph", "題"]]);
  });

  test("test_閉じの無い開きは字のまま（画面と同じ）", () => {
    expect(blocksOf(":::note\n本文")).toEqual([["paragraph", ":::note 本文"]]);
  });
});

describe("段落と見出しを寄せる囲み（22-5 / ADR-0069）", () => {
  const alignsOf = (markdown: string) =>
    splitDeck(markdown).slides.map((slide) =>
      slide.blocks.map((block) => [
        block.kind,
        "runs" in block ? plainText(block.runs) : "",
        "align" in block ? (block.align ?? null) : null,
      ]),
    );

  test("test_中の段落と小見出しに寄せを持たせる", () => {
    expect(
      alignsOf(
        "## A\n\n:::center\n### 小見出し\n段落\n:::\n\n:::right\n署名\n:::\n\n後",
      ),
    ).toEqual([
      [
        ["heading", "小見出し", "center"],
        ["paragraph", "段落", "center"],
        ["paragraph", "署名", "right"],
        ["paragraph", "後", null],
      ],
    ]);
  });

  test("test_箇条書きとコードは寄せない（決定 4）", () => {
    expect(alignsOf("## A\n\n:::center\n- 項目\n\n```\nx\n```\n:::\n")).toEqual(
      [
        [
          ["bullet", "項目", null],
          ["code", "", null],
        ],
      ],
    );
  });

  test("test_寄せの_HTML_も同じに寄せる（23-2）", () => {
    expect(alignsOf('## A\n\n<div align="center">\n段落\n</div>\n')).toEqual([
      [["paragraph", "段落", "center"]],
    ]);
  });

  test("test_1_行の寄せの_HTML_も寄せる（23-2 後半）", () => {
    expect(alignsOf('## A\n\n<p align="right">署名</p>\n\n後')).toEqual([
      [
        ["paragraph", "署名", "right"],
        ["paragraph", "後", null],
      ],
    ]);
  });

  test("test_枚が替わるところで囲みも切れる（`##` から先は寄せない）", () => {
    expect(alignsOf("## A\n\n:::center\n一\n\n## B\n\n二\n:::\n")).toEqual([
      [["paragraph", "一", "center"]],
      [["paragraph", "二", null]],
    ]);
  });
});

describe("行内の書き方（24-5。HTML・Word と同じに組む）", () => {
  const paragraphOf = (body: string) => {
    const block = splitDeck(`## A\n\n${body}\n`).slides[0].blocks[0];
    return block;
  };
  const textOf = (body: string) => said(paragraphOf(body));

  test("test_自動リンクは_URL_を残してリンクにする", () => {
    expect(textOf("see <https://x.example> here")).toBe(
      "see https://x.example here",
    );
    expect(
      runsOf(paragraphOf("see <https://x.example> here")).some(
        (run) => run.link === "https://x.example",
      ),
    ).toBe(true);
  });

  test("test_リンクの題は出さない", () => {
    expect(textOf('[t](https://u.example "ttl")')).toBe("t");
  });

  test("test_文の中の画像の題も出さない（25-3）", () => {
    expect(textOf('![x](a.png "t") and more')).toBe("x and more");
  });

  test("test_メールアドレスの自動リンクは_mailto_にする（25-3）", () => {
    // HTML と同じ。付けないと PowerPoint は相対の道として開こうとする
    const runs = runsOf(paragraphOf("to <a@b.example> now"));
    expect(runs.find((run) => run.link)?.link).toBe("mailto:a@b.example");
    expect(textOf("to <a@b.example> now")).toBe("to a@b.example now");
  });

  test("test_逃がした記号はその字だけにする", () => {
    expect(textOf("1\\*2 と \\# と \\[x\\]")).toBe("1*2 と # と [x]");
  });

  test("test_文字参照は字に戻す", () => {
    expect(textOf("&amp; &lt;b&gt; &quot;q&quot; &#x41;&#66; &copy;")).toBe(
      '& <b> "q" AB ©',
    );
  });

  test("test_バックスラッシュの改行は改行にする（ふつうの改行と同じ）", () => {
    expect(textOf("一\\\n二")).toBe(textOf("一\n二"));
  });
});

describe("PowerPoint だけ落ちていた形（24-5）", () => {
  test("test_下線の見出し（setext）も見出しとして割る", () => {
    const deck = splitDeck(
      "表紙\n===\n\n枚の題\n---\n\n本文\n\n### 小\n\n中身\n",
    );
    expect(deck.title).toBe("表紙");
    expect(deck.slides.map((slide) => slide.title)).toEqual(["枚の題"]);
    expect(
      deck.slides[0].blocks.map((block) => [block.kind, said(block)]),
    ).toEqual([
      ["paragraph", "本文"],
      ["heading", "小"],
      ["paragraph", "中身"],
    ]);
  });

  test("test_リストの中のコードも項目のあとにコードとして残す", () => {
    const deck = splitDeck(
      "## A\n\n- 項目\n\n  ```js\n  code()\n  ```\n- 次\n",
    );
    expect(
      deck.slides[0].blocks.map((block) =>
        block.kind === "code"
          ? ["code", block.text, block.language]
          : [block.kind, said(block)],
      ),
    ).toEqual([
      ["bullet", "項目"],
      ["code", "code()", "js"],
      ["bullet", "次"],
    ]);
  });

  test("test_リストの中の複数行のコードも全部の行を残す（25-1）", () => {
    // リストの中では Lezer がコードを 1 行ずつ別の CodeText に分けるので、最初の
    // 1 つだけ読むと 2 行目から後ろが黙って消えた。項目の中での字下げは残す
    const deck = splitDeck(
      "## A\n\n- 項目\n\n  ```js\n  one()\n    two()\n\n  three()\n  ```\n",
    );
    const code = deck.slides[0].blocks.find((block) => block.kind === "code");
    expect(code?.kind === "code" && code.text).toBe(
      "one()\n  two()\n\nthree()",
    );
  });

  test("test_リストの中の字下げのコードは_1_行目にも空白を残さない（25-3）", () => {
    const deck = splitDeck("## S\n\n- item\n\n      code1\n        code2\n");
    const code = deck.slides[0].blocks.find((block) => block.kind === "code");
    expect(code?.kind === "code" && code.text).toBe("code1\n  code2");
  });

  test("test_タブで字下げしたリストの中のコードもタブを残さない（26-1）", () => {
    // エディタはタブの字下げで書ける（21-4）。空白だけ外していて、行の頭にタブが残った
    const codeOf = (doc: string) => {
      const code = splitDeck(doc).slides[0].blocks.find(
        (block) => block.kind === "code",
      );
      return code?.kind === "code" ? code.text : null;
    };
    expect(codeOf("## A\n\n- a\n\t- ```\n\t  x\n\t    y\n\t  ```\n")).toBe(
      "x\n  y",
    );
    expect(codeOf("## A\n\n-\t```\n\tcode\n\t```\n")).toBe("code");
    // 字下げのコードは項目の字下げ（2 桁）と 4 桁を外す。タブは 4 桁なので 2 桁残る
    // （HTML と同じ。27-1）
    expect(codeOf("## A\n\n- a\n\n\t\tcode\n\t\tmore\n")).toBe(
      "  code\n  more",
    );
  });

  test("test_タブの字下げが項目より深ければ_その分はコードの字下げとして残す（27-1）", () => {
    // タブは 4 桁。項目の字下げ（2 桁）を超えた 2 桁はコードの中の字下げ（HTML と同じ）
    const code = splitDeck(
      "## A\n\n- ```\n\tx\n\t\ty\n  ```\n",
    ).slides[0].blocks.find((block) => block.kind === "code");
    expect(code?.kind === "code" && code.text).toBe("  x\n  \ty");
  });

  test("test_リストの中の空のコードは空のまま", () => {
    const deck = splitDeck("## A\n\n- 項目\n\n  ```\n  ```\n");
    const code = deck.slides[0].blocks.find((block) => block.kind === "code");
    expect(code?.kind === "code" && code.text).toBe("");
  });
});

describe("折りたたみの呼び名（24-5）", () => {
  test("test_:::details_の呼び名を太字の段落として残す", () => {
    const blocks = splitDeck("## A\n\n:::details 詳しい # 話\n中身\n:::\n")
      .slides[0].blocks;
    expect(blocks.map((block) => [block.kind, said(block)])).toEqual([
      ["paragraph", "詳しい # 話"],
      ["paragraph", "中身"],
    ]);
    expect(runsOf(blocks[0]).every((run) => run.bold)).toBe(true);
  });

  test("test_すぐ上の段落に呼び名を繋げない（25-3）", () => {
    // HTML では囲みが段落を切るので別の段落。以前は呼び名が上の段落の続きになった
    const blocks = splitDeck("## S\n\ntext\n:::details 呼び名\nbody\n:::\n")
      .slides[0].blocks;
    expect(blocks.map((block) => [block.kind, said(block)])).toEqual([
      ["paragraph", "text"],
      ["paragraph", "呼び名"],
      ["paragraph", "body"],
    ]);
  });
});

describe("front matter（24-5）", () => {
  test("test_front_matter_は本文として読まない（表紙の題や副題にならない）", () => {
    // YAML のコメント行が表紙の題になり、本当の `# T` が扉に落ちていた。リストや
    // 空行を含む front matter は副題に入っていた
    const deck = splitDeck(
      "---\n# 設定\ntags:\n  - a\n\nslide-font: X\n---\n# T\n\n副題の文\n\n## A\n\n本文\n",
    );
    expect(deck.title).toBe("T");
    expect(deck.subtitle).toBe("副題の文");
    expect(deck.slides.map((slide) => slide.title)).toEqual(["A"]);
  });
});

describe("字下げのコード（24-4）", () => {
  test("test_字下げのコードは全部の行を残す_空行も", () => {
    // Lezer は字下げのコードを 1 行ずつ別の CodeText に分ける。以前は最初の 1 つだけ
    // 読んでいて、2 行目以降が黙って消えた
    const deck = splitDeck("## A\n\n    l1\n    l2\n\n      l3\n");
    const code = deck.slides[0].blocks.find((block) => block.kind === "code");
    expect(code?.kind === "code" && code.text).toBe("l1\nl2\n\n  l3");
  });
});

describe("画像の説明（CFG-72 / TASKS 8-2 の積み残し）", () => {
  it("test_道と説明の両方を持つ", () => {
    const deck = splitDeck("## A\n\n![犬の写真](dog.png)\n");
    expect(deck.slides[0].images).toEqual([
      { url: "dog.png", alt: "犬の写真" },
    ]);
  });

  it("test_説明が無ければ空", () => {
    const deck = splitDeck("## A\n\n![](dog.png)\n");
    expect(deck.slides[0].images[0].alt).toBe("");
  });

  it("test_大きさ指定は説明から外す（6-8 の `|300`）", () => {
    const deck = splitDeck("## A\n\n![犬|300](dog.png)\n");
    expect(deck.slides[0].images[0].alt).toBe("犬");
  });
});

describe("分ける見出しのレベル（CFG-40 / TASKS 8-2）", () => {
  const doc = `# 題

前書き

## A

あ

### A-1

い

## B

う
`;

  it("test_既定は見出し 2 で分ける（今までどおり）", () => {
    const deck = splitDeck(doc);
    expect(deck.title).toBe("題");
    expect(deck.slides.map((s) => s.title)).toEqual(["A", "B"]);
  });

  it("test_見出し 1 で分けると、2 つ目以降の # が本文の枚になる", () => {
    const deck = splitDeck("# 題\n\nあ\n\n# 次\n\nい\n", 1);
    expect(deck.title).toBe("題");
    expect(deck.slides.map((s) => [s.kind, s.title])).toEqual([
      ["content", "次"],
    ]);
  });

  it("test_見出し 3 で分けると、## は扉になり ### が枚になる", () => {
    const deck = splitDeck(doc, 3);
    expect(deck.slides.map((s) => [s.kind, s.title])).toEqual([
      ["section", "A"],
      ["content", "A"], // 扉のすぐ下の本文（32-4）
      ["content", "A-1"],
      ["section", "B"],
      ["content", "B"],
    ]);
  });

  it("test_分ける深さより深い見出しは枚の中の小見出し", () => {
    const deck = splitDeck(doc, 2);
    const found = deck.slides[0].blocks.find((b) => b.kind === "heading");
    expect(found).toBeTruthy();
  });
});

describe("splitDeck", () => {
  test("`#` は表紙。その前後の段落が副題になる", () => {
    const deck = splitDeck(
      "# 発表の題\n\n2026-09-04 / 覚書チーム\n\n## 1 枚目\n",
    );
    expect(deck.title).toBe("発表の題");
    expect(deck.subtitle).toBe("2026-09-04 / 覚書チーム");
    expect(deck.slides.length).toBe(1);
  });

  test("`##` ごとに 1 枚", () => {
    const deck = splitDeck("## A\n\n本文 A\n\n## B\n\n本文 B\n");
    expect(deck.slides.map((slide) => slide.title)).toEqual(["A", "B"]);
    expect(deck.slides[0].blocks.map(said)).toEqual(["本文 A"]);
  });

  test("箇条書きは階層を持つ", () => {
    const deck = splitDeck("## A\n\n- 一段目\n    - 二段目\n");
    expect(deck.slides[0].blocks.map(said)).toEqual(["一段目", "二段目"]);
    expect(deck.slides[0].blocks.map((block) => block.kind)).toEqual([
      "bullet",
      "bullet",
    ]);
    expect(
      deck.slides[0].blocks.map((block) =>
        block.kind === "bullet" ? block.level : null,
      ),
    ).toEqual([0, 1]);
  });

  test("test_番号付きリストは番号を持つ（32-9）", () => {
    const deck = splitDeck(
      "## A\n\n3. 三\n1. 四\n    - 点\n    1. 子\n7. 五\n\n- 点\n",
    );
    expect(
      deck.slides[0].blocks.map((block) =>
        block.kind === "bullet" ? [said(block), block.level, block.number] : [],
      ),
    ).toEqual([
      // 始まりは最初の番号。あとは書いた数字に依らず 1 ずつ進む（Markdown の決まり）
      ["三", 0, 3],
      ["四", 0, 4],
      ["点", 1, undefined],
      ["子", 1, 1],
      ["五", 0, 5],
      ["点", 0, undefined],
    ]);
  });

  test("`###` はスライドの中の小見出し", () => {
    const deck = splitDeck("## A\n\n### 小見出し\n\n本文\n");
    expect(deck.slides[0].blocks[0].kind).toBe("heading");
    expect(said(deck.slides[0].blocks[0])).toBe("小見出し");
  });

  test("画像は本文に混ぜず、右側に置くものとして分ける", () => {
    const deck = splitDeck("## A\n\n本文\n\n![](attachments/図.png)\n");
    expect(deck.slides[0].images).toEqual([
      { url: "attachments/図.png", alt: "" },
    ]);
    expect(deck.slides[0].blocks.map(said)).toEqual(["本文"]);
  });

  test("引用は発表者ノート（スライドには出さない）", () => {
    const deck = splitDeck("## A\n\n> ここは話すこと\n\n本文\n");
    expect(deck.slides[0].notes).toBe("ここは話すこと");
    expect(deck.slides[0].blocks.map(said)).toEqual(["本文"]);
  });

  test("コードは言語ごと持つ", () => {
    const deck = splitDeck("## A\n\n```python\ndef f():\n    return 1\n```\n");
    expect(deck.slides[0].blocks[0]).toEqual({
      kind: "code",
      text: "def f():\n    return 1",
      language: "python",
    });
  });

  test("表はセルごとの run で持つ（区切り行は落とす）", () => {
    const deck = splitDeck("## A\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n");
    expect(deck.slides[0].blocks[0]).toEqual({
      kind: "table",
      rows: [
        [[{ text: "a" }], [{ text: "b" }]],
        [[{ text: "1" }], [{ text: "2" }]],
      ],
    });
  });

  test("test_表のセルの改行の印は改行の字に_本文では今までどおり落とす（33-4）", () => {
    const deck = splitDeck(
      "## A\n\n| h |\n| --- |\n| 一 <br> 二<br> |\n| <br><br>三 |\n\n本<br>文\n",
    );
    const [table, body] = deck.slides[0].blocks;
    expect(
      table.kind === "table" && table.rows.map((row) => plainText(row[0])),
    ).toEqual(["h", "一\n二", "\n\n三"]);
    expect(body.kind === "paragraph" && plainText(body.runs)).toBe("本文");
  });

  test("表のセル: `\\|` は区切りでなく字_装飾は run に_空のセルは列を保つ", () => {
    // 行のまま `split("|")` していたので、`\|` で列がずれ、`**` がそのまま
    // 載っていた（棚卸し 2026-09-17）
    const deck = splitDeck(
      "## A\n\n| a \\| b | **c** |\n| --- | --- |\n| x |  |\n",
    );
    expect(deck.slides[0].blocks[0]).toEqual({
      kind: "table",
      rows: [
        [[{ text: "a | b" }], [{ text: "c", bold: true }]],
        [[{ text: "x" }], []],
      ],
    });
  });

  test("test_行ごとにセル数が違う表は_見出しの列数に揃える（GFM。21-3）", () => {
    // pptxgenjs は列の数を 1 行目から数えるので、揃えないと XML の tc と gridCol が
    // 食い違う（レビュー 2026-09-24）
    const deck = splitDeck(
      "## A\n\n| a | b |\n| --- | --- |\n| 1 | 2 | 3 |\n| 4 |\n",
    );
    expect(deck.slides[0].blocks[0]).toEqual({
      kind: "table",
      rows: [
        [[{ text: "a" }], [{ text: "b" }]],
        [[{ text: "1" }], [{ text: "2" }]],
        [[{ text: "4" }], []],
      ],
    });
  });

  test("test_見出しの色_span_はスライドの題に生で載せない（21-3）", () => {
    const deck = splitDeck(
      '# <span style="color: #e53935">赤</span>い題\n\n## <span style="color: red">青</span>い節\n',
    );
    expect(deck.title).toBe("赤い題");
    expect(deck.slides[0].title).toBe("青い節");
  });

  test("front matter は見ない（アプリの管理情報）", () => {
    const deck = splitDeck("---\npinned: true\n---\n# 題\n\n## A\n");
    expect(deck.title).toBe("題");
    expect(deck.slides.length).toBe(1);
  });

  test("`##` が無ければ表紙だけ", () => {
    const deck = splitDeck("# 題だけ\n\n副題\n");
    expect(deck.slides).toEqual([]);
    expect(deck.subtitle).toBe("副題");
  });

  test("装飾の記号は落とす（スライドに `**` を出さない）", () => {
    const deck = splitDeck("## A\n\n**強調**した本文\n");
    expect(said(deck.slides[0].blocks[0])).toBe("強調した本文");
  });

  // --- 装飾そのものは残す（TASKS 5-1） ---

  test("test_太字_斜体_打ち消し_コードを保つ", () => {
    // **記号は落とすが、装飾は落とさない。** 素の文字になると、書いた人が
    // PowerPoint 側で付け直すことになる
    const deck = splitDeck(
      "## A\n\n**太字**と*斜体*と~~打ち消し~~と`コード`\n",
    );
    expect(runsOf(deck.slides[0].blocks[0])).toEqual([
      { text: "太字", bold: true },
      { text: "と" },
      { text: "斜体", italic: true },
      { text: "と" },
      { text: "打ち消し", strike: true },
      { text: "と" },
      { text: "コード", code: true },
    ]);
  });

  test("test_文字色の span は run の色にし_タグは出さない（ADR-0061）", () => {
    const deck = splitDeck(
      '## A\n\n<span style="color: #E53935">赤い</span>字と**<span style="color: red">太い赤</span>**\n',
    );
    expect(runsOf(deck.slides[0].blocks[0])).toEqual([
      { text: "赤い", color: "E53935" },
      { text: "字と" },
      { text: "太い赤", bold: true, color: "FF0000" },
    ]);
  });

  test("test_マーカーは印を持ち_記号は出さない（34-22）", () => {
    const deck = splitDeck("## A\n\n前の::印と**太い印**::の後\n");
    expect(runsOf(deck.slides[0].blocks[0])).toEqual([
      { text: "前の" },
      { text: "印と", highlight: true },
      { text: "太い印", highlight: true, bold: true },
      { text: "の後" },
    ]);
  });

  test("test_リンクは行き先ごと持つ", () => {
    const deck = splitDeck("## A\n\n[覚書](https://example.com/a) を見る\n");
    expect(runsOf(deck.slides[0].blocks[0])).toEqual([
      { text: "覚書", link: "https://example.com/a" },
      { text: " を見る" },
    ]);
  });

  test("test_入れ子の装飾は重ねる", () => {
    const deck = splitDeck("## A\n\n**太字の*中の斜体*です**\n");
    expect(runsOf(deck.slides[0].blocks[0])).toEqual([
      { text: "太字の", bold: true },
      { text: "中の斜体", bold: true, italic: true },
      { text: "です", bold: true },
    ]);
  });

  test("test_箇条書きと小見出しでも装飾が残る", () => {
    const deck = splitDeck("## A\n\n- **強い**項目\n");
    expect(runsOf(deck.slides[0].blocks[0])).toEqual([
      { text: "強い", bold: true },
      { text: "項目" },
    ]);
  });

  // --- 段組み / カード（TASKS 5-4） ---

  test("test_小見出しが2つ以上あれば横並びの箱にする", () => {
    const deck = splitDeck("## A\n\n### 前\n\n落ちる\n\n### 後\n\n残る\n");
    const cards = cardsOf(deck.slides[0].blocks);
    expect(cards?.map((card) => plainText(card.heading))).toEqual(["前", "後"]);
    expect(cards?.map((card) => card.blocks.map(plainOf))).toEqual([
      ["落ちる"],
      ["残る"],
    ]);
  });

  test("test_小見出しが1つだけなら箱にしない", () => {
    // 1 つを箱にしても段組みにならない。今までどおり縦に流す
    const deck = splitDeck("## A\n\n### 見出し\n\n本文\n");
    expect(cardsOf(deck.slides[0].blocks)).toBeNull();
  });

  test("test_小見出しの前に本文があれば箱にしない", () => {
    // 箱に入らない文が浮く。**迷ったら今までの並べ方に倒す**
    const deck = splitDeck("## A\n\n前置き\n\n### 前\n\nx\n\n### 後\n\ny\n");
    expect(cardsOf(deck.slides[0].blocks)).toBeNull();
  });

  test("test_コードや表があれば箱にしない", () => {
    // 幅が要るものは横に割ると読めなくなる
    const deck = splitDeck(
      "## A\n\n### 前\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n### 後\n\ny\n",
    );
    expect(cardsOf(deck.slides[0].blocks)).toBeNull();
  });

  test("test_箱は4つまで（5つ以上は縦に流す）", () => {
    const many = [
      "## A",
      ...Array.from({ length: 5 }, (_, i) => `### ${i}\n\nx`),
    ].join("\n\n");
    expect(cardsOf(splitDeck(many).slides[0].blocks)).toBeNull();
  });

  // --- スライドの体裁（TASKS 5-3） ---

  test("test_2つ目以降の見出し1はセクション扉になる", () => {
    // いままで**捨てていた**（表紙にしか使わず、2 つ目以降は消えた）
    const deck = splitDeck("# 題\n\n## A\n\n# 第 2 部\n\n## B\n");
    expect(deck.slides.map((slide) => [slide.kind, slide.title])).toEqual([
      ["content", "A"],
      ["section", "第 2 部"],
      ["content", "B"],
    ]);
  });

  test("test_扉のあとの本文はその次のスライドへ", () => {
    // 扉は題だけ。本文が混ざると扉に見えない
    const deck = splitDeck("# 第 2 部\n\n段落\n\n## B\n\n本文\n");
    expect(deck.slides[0].kind).toBe("content");
  });

  // --- 枚の見出しより前の本文（32-4。以前は段落のほかを黙って捨てていた） ---

  test("test_表紙のあとの箇条書き_表_コード_画像は_同じ題の_1_枚に載せる", () => {
    const deck = splitDeck(
      "# 題\n\n副題\n\n- 一\n- 二\n\n続き\n\n| a |\n| - |\n| b |\n\n```js\nx\n```\n\n![図](a.png)\n\n## A\n\n本文\n",
    );
    expect(deck.subtitle).toBe("副題");
    expect(deck.slides.map((slide) => [slide.kind, slide.title])).toEqual([
      ["content", "題"],
      ["content", "A"],
    ]);
    expect(deck.slides[0].blocks.map((block) => block.kind)).toEqual([
      "bullet",
      "bullet",
      "paragraph",
      "table",
      "code",
    ]);
    expect(deck.slides[0].images).toEqual([{ url: "a.png", alt: "図" }]);
  });

  test("test_見出し_1_で分けるときも_最初の見出しの下を捨てない", () => {
    const deck = splitDeck("# 一\n\n- a\n\n### 小\n\n文\n\n# 二\n\n- b\n", 1);
    expect(deck.title).toBe("一");
    expect(deck.slides.map((slide) => slide.title)).toEqual(["一", "二"]);
    expect(deck.slides[0].blocks.map(said)).toEqual(["a", "小", "文"]);
  });

  test("test_扉の下の本文は_扉と同じ題の_1_枚に載せる（表紙の副題に混ぜない）", () => {
    const deck = splitDeck("# 題\n\n## A\n\n# 第 2 部\n\n段落\n\n- 項目\n");
    expect(deck.subtitle).toBe("");
    expect(deck.slides.map((slide) => [slide.kind, slide.title])).toEqual([
      ["content", "A"],
      ["section", "第 2 部"],
      ["content", "第 2 部"],
    ]);
    expect(deck.slides[2].blocks.map(said)).toEqual(["段落", "項目"]);
  });

  test("test_表紙と扉の引用も_発表者ノートに残す", () => {
    const deck = splitDeck("# 題\n\n> 挨拶\n\n# 第 2 部\n\n> 間を置く\n");
    expect(deck.notes).toBe("挨拶");
    expect(deck.slides).toHaveLength(1);
    expect(deck.slides[0].notes).toBe("間を置く");
  });

  test("test_見出しの無いノートの箇条書きも載せる", () => {
    const deck = splitDeck("- a\n- b\n");
    expect(deck.slides.map((slide) => slide.title)).toEqual(["無題"]);
    expect(deck.slides[0].blocks.map(said)).toEqual(["a", "b"]);
  });

  test("test_前後の空白は落として途中の空白は残す", () => {
    const deck = splitDeck("## A\n\n  a **b** c  \n");
    expect(runsOf(deck.slides[0].blocks[0])).toEqual([
      { text: "a " },
      { text: "b", bold: true },
      { text: " c" },
    ]);
  });
});

describe("diagramsAsImages（Mermaid を図として書き出す。要望 2026-09-08）", () => {
  const md =
    "## A\n\n説明。\n\n```mermaid\ngraph TD\n  A --> B\n```\n\n```python\nprint(1)\n```\n";

  test("test_Mermaid のコードは画像に置き換わり_他のコードは残る", () => {
    const deck = diagramsAsImages(splitDeck(md));
    const slide = deck.slides[0];
    expect(slide.blocks.map((b) => b.kind)).toEqual(["paragraph", "code"]);
    expect(slide.images).toEqual([
      { url: `${MERMAID_IMAGE_PREFIX}graph TD\n  A --> B`, alt: "" },
    ]);
  });

  test("test_描けなかった図はコードのまま残す", () => {
    const deck = diagramsAsImages(splitDeck(md), () => false);
    expect(deck.slides[0].blocks.map((b) => b.kind)).toEqual([
      "paragraph",
      "code",
      "code",
    ]);
    expect(deck.slides[0].images).toEqual([]);
  });

  test("test_元の画像の後ろに並ぶ", () => {
    const deck = diagramsAsImages(
      splitDeck("## A\n\n![写真](a.png)\n\n```mermaid\ngraph LR\n```\n"),
    );
    expect(deck.slides[0].images.map((i) => i.url)).toEqual([
      "a.png",
      `${MERMAID_IMAGE_PREFIX}graph LR`,
    ]);
  });
});

describe("codeBlocksOf", () => {
  test("test_全部のスライドのコードの塊を言語つきで集める（12-12）", () => {
    const deck = splitDeck(
      "## A\n\n```js\nconst x = 1;\n```\n\n## B\n\n本文\n\n```\nplain\n```\n",
    );
    expect(codeBlocksOf(deck)).toEqual([
      { language: "js", text: "const x = 1;" },
      { language: "", text: "plain" },
    ]);
  });
});

describe("リストの中のコードは HTML と同じ字になる（27-1 のオラクル）", () => {
  // HTML 書き出し（markdown-it = CommonMark）を正解にして、PowerPoint の読み方を
  // 突き合わせる（inline-oracle.test.ts と同じ構え）。字下げの外し方を変えたら、
  // ここで HTML との食い違いに気付く
  const F = "```";
  const cases: [string, string][] = [
    [
      "空白の字下げ・中の字下げと空行",
      `- a\n\n  ${F}js\n  one()\n    two()\n\n  three()\n  ${F}\n`,
    ],
    ["タブで字下げした入れ子", `- a\n\t- ${F}\n\t  x\n\t    y\n\t  ${F}\n`],
    ["印の直後がタブ", `-\t${F}\n\tcode\n\t${F}\n`],
    ["タブが項目より深い（境目をまたぐタブ）", `- ${F}\n\tx\n\t\ty\n  ${F}\n`],
    ["字下げのコードをタブで", `- a\n\n\t\tcode\n\t\tmore\n`],
    ["字下げのコードを空白で", `- item\n\n      code1\n        code2\n`],
    ["番号付き", `1. x\n\n   ${F}\n   a\n   b\n   ${F}\n`],
    ["2 桁の番号", `10. x\n\n    ${F}\n    a\n      b\n    ${F}\n`],
    ["印のあとの空白が広い", `-   x\n\n    ${F}\n    a\n    ${F}\n`],
    ["入れ子の項目", `- a\n  - b\n\n    ${F}\n    deep\n    ${F}\n`],
    ["フェンスより浅い行", `- a\n\n    ${F}\n    in\n  out\n    ${F}\n`],
    ["チルダのフェンス", `- ~~~\n  t\n  ~~~\n`],
    ["空のコード", `- a\n\n  ${F}\n  ${F}\n`],
    ["タブで開いたフェンス", `- a\n\n\t${F}\n\tx\n\t${F}\n`],
  ];

  const unescapeHtml = (html: string) =>
    html
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");

  it.each(cases)("test_%s", (_name, body) => {
    const doc = `## A\n\n${body}`;
    const pptx = splitDeck(doc)
      .slides[0].blocks.filter((block) => block.kind === "code")
      .map((block) => (block.kind === "code" ? block.text : ""));
    const html = Array.from(
      renderBody(doc).matchAll(/<code[^>]*>([\s\S]*?)<\/code>/g),
      (found) => unescapeHtml(found[1]).replace(/\n$/, ""),
    );
    expect(html.length).toBeGreaterThan(0); // HTML 側がコードとして読んでいること
    expect(pptx).toEqual(html);
  });
});

/// 最初の枚の塊を「種類: 字」で並べる
function shown(source: string, at = 0): string[] {
  return splitDeck(source).slides[at].blocks.map((block) => {
    if (block.kind === "code") return `code: ${block.text}`;
    if (block.kind === "table") {
      return `table: ${block.rows.map((row) => row.map(plainText).join("/")).join(" ")}`;
    }
    const mark = block.kind === "bullet" ? `${block.level}` : "";
    return `${block.kind}${mark}: ${plainText(block.runs)}`;
  });
}

describe("題・表紙・ノートの字（33-7）", () => {
  test("test_題のリンクは字だけにし_逃がしと文字参照は戻す", () => {
    const deck = splitDeck(
      "# [題](https://e.com)の*話*\n\n## a\\*b &amp; <https://e.com>\n\n## ![絵](a.png) 図\n",
    );
    expect(deck.title).toBe("題の話");
    expect(deck.slides.map((slide) => slide.title)).toEqual([
      "a*b & https://e.com",
      "絵 図",
    ]);
  });

  test("test_ノートのリンクと逃がしも同じ", () => {
    const deck = splitDeck(
      "## A\n\n> \\*[題](https://e.com) &lt;1&gt;\n> つづき\n",
    );
    expect(deck.slides[0].notes).toBe("*題 <1> つづき");
  });
});

describe("角かっこの字（33-7）", () => {
  test("test_リンクでない角かっこは残す", () => {
    expect(shown("## A\n\n配列[0]と[注]と a[1][2]\n")).toEqual([
      "paragraph: 配列[0]と[注]と a[1][2]",
    ]);
  });

  test("test_参照リンクは宛先を引いてリンクにする", () => {
    const deck = splitDeck(
      "## A\n\n[題][Ref]と[ref][]と[ref]\n\n[ref]: https://e.com\n",
    );
    const [body] = deck.slides[0].blocks;
    expect(body.kind === "paragraph" && body.runs).toEqual([
      { text: "題", link: "https://e.com" },
      { text: "と" },
      { text: "ref", link: "https://e.com" },
      { text: "と" },
      { text: "ref", link: "https://e.com" },
    ]);
  });
});

describe("黙って消えていた塊（33-6）", () => {
  test("test_数式のブロックは元の式を等幅の枠に置く", () => {
    expect(shown("## A\n\n$$\nx^2\n\\frac{1}{2}\n$$\n")).toEqual([
      "code: x^2\n\\frac{1}{2}",
    ]);
  });

  test("test_HTML_の塊はタグだけ外して中身を残す", () => {
    expect(
      shown(
        '## A\n\n<div class="x">\n中身の**太字**<br>と\n</div>\n\n<!-- 覚え -->\n\n<hr>\n\n後ろ\n',
      ),
    ).toEqual(["paragraph: 中身の太字 と", "paragraph: 後ろ"]);
  });

  test("test_引用の中の箇条書き・コード・表・数式もノートに残す", () => {
    const deck = splitDeck(
      [
        "## A",
        "",
        "> 話す",
        ">",
        "> - 一",
        ">   1. 二",
        ">",
        "> ```js",
        "> let a = 1;",
        ">   b();",
        "> ```",
        ">",
        "> | x | y |",
        "> | --- | --- |",
        "> | 1 | 2 |",
        ">",
        "> $$",
        "> z^2",
        "> $$",
        ">",
        "> > 入れ子",
      ].join("\n"),
    );
    expect(deck.slides[0].notes.split("\n")).toEqual([
      "話す",
      "- 一",
      "  1. 二",
      "let a = 1;",
      "  b();",
      "x | y",
      "1 | 2",
      "z^2",
      "入れ子",
    ]);
  });
});

describe("表のすぐ下の行（33-6）", () => {
  test("test_縦棒の無い行も_表の行として残す（GFM）", () => {
    expect(shown("## A\n\n| a | b |\n| - | - |\n| 1 | 2 |\nつづき\n")).toEqual([
      "table: a/b 1/2 つづき/",
    ]);
  });
});

describe("表紙の無いノートの話すこと（33-6）", () => {
  test("test_最初の見出しより前の引用は_最初の枚のノートの頭に付ける", () => {
    const deck = splitDeck("> 先に話す\n\n## A\n\n> 次に話す\n");
    expect(deck.notes).toBe("");
    expect(deck.slides[0].notes).toBe("先に話す\n次に話す");
  });

  test("test_表紙があれば_表紙のノートのまま", () => {
    const deck = splitDeck("# 題\n\n> 先に話す\n\n## A\n");
    expect(deck.notes).toBe("先に話す");
    expect(deck.slides[0].notes).toBe("");
  });

  test("test_引用だけのノートも_消えない", () => {
    expect(splitDeck("> 話す\n").notes).toBe("話す");
  });
});

describe("脚注（33-6）", () => {
  test("test_脚注は_指した枚の終わりに置く", () => {
    const source =
      "## A\n\n甲[^1]\n\n## B\n\n乙[^注] と丙[^1]\n\n[^1]: 一つ目\n[^注]: 二つ目の **注** です\n    つづき\n";
    expect(shown(source, 0)).toEqual([
      "paragraph: 甲[1]",
      "paragraph: [1] 一つ目",
    ]);
    expect(shown(source, 1)).toEqual([
      "paragraph: 乙[注] と丙[1]",
      "paragraph: [注] 二つ目の 注 です つづき",
      "paragraph: [1] 一つ目",
    ]);
  });

  test("test_題の注も本文に_引用と表紙の注はノートに置く", () => {
    const deck = splitDeck(
      "# 表紙[^a]\n\n## 題[^b]\n\n> 話す[^c]\n\n[^a]: 甲\n[^b]: 乙\n[^c]: 丙\n",
    );
    expect(deck.title).toBe("表紙[a]");
    expect(deck.notes).toBe("[a] 甲");
    expect(deck.slides[0].title).toBe("題[b]");
    expect(
      deck.slides[0].blocks.map(
        (b) => b.kind === "paragraph" && plainText(b.runs),
      ),
    ).toEqual(["[b] 乙"]);
    expect(deck.slides[0].notes).toBe("話す[c]\n[c] 丙");
  });

  test("test_中身の無い印とコードの中の定義は字のまま", () => {
    expect(shown("## A\n\n甲[^9]\n\n```\n[^9]: 例\n```\n")).toEqual([
      "paragraph: 甲[^9]",
      "code: [^9]: 例",
    ]);
  });
});

describe("リスト項目の中の塊（33-8）", () => {
  test("test_項目の中の表は表に_引用はノートに_順番も保つ", () => {
    const source = [
      "## A",
      "",
      "- 甲",
      "",
      "  | a | b |",
      "  | - | - |",
      "  | 1 | 2 |",
      "",
      "  > 話す",
      "",
      "  - 乙",
      "",
      "    ```",
      "    code",
      "    ```",
      "- | c |",
      "  | - |",
      "  | 3 |",
      "- 丙",
    ].join("\n");
    expect(shown(source)).toEqual([
      "bullet0: 甲",
      "table: a/b 1/2",
      "bullet1: 乙",
      "code: code",
      "table: c 3",
      "bullet0: 丙",
    ]);
    expect(splitDeck(source).slides[0].notes).toBe("話す");
  });
});

describe("埋め込み（33-8 / ADR-0058）", () => {
  const embeds = new Map([
    [
      "部品",
      "---\nid: x\n---\n# 部品の題\n\n子の本文[^1]\n\n- 甲\n\n[^1]: 子の注\n",
    ],
    ["節", "## 節の題\n\n節の本文\n"],
    ["外", "中身\n\n![[部品]]\n"],
  ]);
  const slides = (source: string, level: 1 | 2 | 3 = 2) =>
    splitDeck(source, level, embeds).slides.map((slide) => [
      `${slide.kind}: ${slide.title}`,
      ...slide.blocks.map(said),
    ]);

  test("test_行まるごとの埋め込みは中身を置く_見出し_1_は扉でなく枚にする", () => {
    expect(slides("# 表紙\n\n## A\n\n前\n![[部品]]\n後\n\n![[節]]\n")).toEqual([
      ["content: A", "前"],
      ["content: 部品の題", "子の本文[1]", "甲", "後", "[1] 子の注"],
      ["content: 節の題", "節の本文"],
    ]);
  });

  test("test_見出し_1_で分けるときは_そのまま枚になる", () => {
    expect(
      slides("# A\n\n本文\n\n![[部品]]\n", 1).map(([title]) => title),
    ).toEqual(["content: 部品の題"]);
  });

  test("test_親と同じ名前の脚注は_別の番号にする（32-7 と同じく混ぜない）", () => {
    expect(slides("## A\n\n親[^1]\n\n![[部品]]\n\n[^1]: 親の注\n")).toEqual([
      ["content: A", "親[1]", "[1] 親の注"],
      ["content: 部品の題", "子の本文[2]", "甲", "[2] 子の注"],
    ]);
  });

  test("test_解決できないもの・コードの中・1_段より深いものは字のまま", () => {
    expect(
      slides("## A\n\n![[無い]]\n\n```\n![[節]]\n```\n\n![[外]]\n"),
    ).toEqual([["content: A", "![[無い]]", "", "中身", "![[部品]]"]]);
  });

  test.each([
    ["コード", "子\n\n```js\nconst a = 1;\n"],
    ["長いコードの囲み", "子\n\n~~~~\n```\n"],
    ["数式", "子\n\n$$\nx = 1"],
    ["コメント", "子\n\n<!-- 書きかけ"],
    ["HTML", "子\n\n<pre>\n書きかけ\n"],
  ])(
    "test_閉じ忘れの%sがあるノートを埋め込んでも_親の続きは消えない（34-1）",
    (_, child) => {
      const parent = "## A\n\n![[子]]\n\n親の続き\n\n## B\n\n次の文\n";
      const deck = splitDeck(parent, 2, new Map([["子", child]]));
      expect(deck.slides.map((slide) => slide.title)).toEqual(["A", "B"]);
      expect(deck.slides[0].blocks.map(said).slice(-1)).toEqual(["親の続き"]);
      expect(deck.slides[1].blocks.map(said)).toEqual(["次の文"]);
    },
  );

  test("test_閉じてあるコードと数式には何も足さない（34-1）", () => {
    const child = "```\n子\n```\n\n$$\nx\n$$\n";
    const parent = "## A\n\n![[子]]\n\n親\n";
    const [slide] = splitDeck(parent, 2, new Map([["子", child]])).slides;
    expect(slide.blocks).toEqual([
      { kind: "code", text: "子", language: "" },
      { kind: "code", text: "x", language: "" },
      { kind: "paragraph", runs: [{ text: "親" }] },
    ]);
  });
});
