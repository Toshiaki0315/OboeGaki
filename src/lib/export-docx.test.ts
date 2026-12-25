// Word（.docx）書き出し（ADR-0059 / 12-8）。出来上がった document.xml で確かめる
import JSZip from "jszip";
import { describe, expect, test } from "vitest";
import { buildDocx } from "./export-docx";

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

async function documentXml(
  markdown: string,
  resolveImage: (url: string) => Promise<string | null> = async () => null,
  embeds?: Map<string, string>,
): Promise<string> {
  const base64 = await buildDocx(markdown, {
    title: "t",
    resolveImage,
    embeds,
  });
  const zip = await JSZip.loadAsync(base64, { base64: true });
  return (await zip.file("word/document.xml")?.async("string")) ?? "";
}

describe("buildDocx", () => {
  test("test_見出しは Word の見出しスタイルに割り当て_装飾は run に写す", async () => {
    const xml = await documentXml(
      "# 題\n\n## 小見出し\n\n**太字**と*斜体*と~~打ち消し~~と`code`と[リンク](https://x.com)\n",
    );
    expect(xml).toContain('w:val="Heading1"');
    expect(xml).toContain('w:val="Heading2"');
    expect(xml).toContain("<w:b/>");
    expect(xml).toContain("<w:i/>");
    expect(xml).toContain("<w:strike/>");
    expect(xml).toMatch(/w:ascii="[^"]*(Menlo|Consolas|Courier)/);
    expect(xml).toContain("<w:hyperlink");
    expect(xml).not.toContain("**");
  });

  test("test_箇条書きと番号付きは番号付けを持ち_表は表になる", async () => {
    const xml = await documentXml(
      "- a\n  - b\n\n1. x\n2. y\n\n| 見出し | 数 |\n| --- | --- |\n| りんご | 3 |\n",
    );
    expect(xml).toContain("<w:numPr>");
    expect(xml).toContain("<w:tbl>");
    expect(xml).toContain("りんご");
    expect(xml).toContain('<w:ilvl w:val="1"/>'); // 入れ子
  });

  test("test_コードは等幅と地の色_引用は字下げ_水平線は罫線", async () => {
    const xml = await documentXml(
      "```js\nconst x = 1;\n```\n\n> 引用\n\n---\n",
    );
    expect(xml).toContain("const x = 1;");
    expect(xml).toContain("<w:shd");
    expect(xml).toContain("引用");
    expect(xml).toContain("<w:ind");
    expect(xml).toContain("<w:pBdr>");
  });

  test("test_画像は埋め込み_読めない画像は説明を字で残す_文字色は run の色（33-13）", async () => {
    const xml = await documentXml(
      '![絵](a.png)\n\n![無い](missing.png)\n\n<span style="color: #e53935">赤</span>\n',
      async (url) => (url === "a.png" ? PNG : null),
    );
    expect(xml).toContain("<w:drawing>");
    expect((xml.match(/<w:drawing>/g) ?? []).length).toBe(1);
    expect(xml).toContain("［画像: 無い］");
    expect(xml).not.toContain("［画像: 絵］");
    expect(xml).toContain('<w:color w:val="E53935"/>');
  });

  test("test_埋め込んだノートの脚注も_本文に出る（32-7）", async () => {
    const xml = await documentXml(
      "親[^1]\n\n![[n]]\n\n[^1]: 親の注\n",
      undefined,
      new Map([["n", "子[^1]\n\n[^1]: 子の注\n"]]),
    );
    const words = xml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(words).toMatch(/親 \[1\].*子 \[1\].*子の注.*親の注/);
    expect(words).not.toContain("[^1]");
  });

  // 背景色だけの span は、外の字の色を消さない（32-6）
  test("test_重ねた文字色は_それぞれの字の色になる", async () => {
    const xml = await documentXml(
      '<span style="color: #e53935">赤<span style="color: #1e88e5">青</span><span style="background-color: #ffff00">印</span>赤</span>地\n',
    );
    const runs = Array.from(xml.matchAll(/<w:r>.*?<\/w:r>/g), ([run]) => [
      /<w:t[^>]*>([^<]*)</.exec(run)?.[1],
      /<w:color w:val="([^"]*)"/.exec(run)?.[1],
    ]);
    expect(runs).toEqual([
      ["赤", "E53935"],
      ["青", "1E88E5"],
      ["印", "E53935"],
      ["赤", "E53935"],
      ["地", undefined],
    ]);
  });

  test("test_front matter の title は表題に_front matter 自体は出さない", async () => {
    const xml = await documentXml("---\ntitle: 報告書\nid: x\n---\n本文\n");
    expect(xml).toContain('w:val="Title"');
    expect(xml).toContain("報告書");
    expect(xml).not.toContain("id: x");
  });

  test("test_数式は元の LaTeX を等幅で置く", async () => {
    const xml = await documentXml("和は $a+b$ です\n");
    expect(xml).toContain("a+b");
    expect(xml).not.toContain("<math");
  });
});

describe("棚卸しレビュー 2026-09-17（Word 書き出し）", () => {
  test("test_やることの印は残す", async () => {
    // markdown-it-task-lists の <input> は html_inline で来て、捨てられていた
    const xml = await documentXml("- [ ] todo\n- [x] done\n");
    expect(xml).toContain("☐");
    expect(xml).toContain("☑");
    expect(xml).toContain("todo");
  });

  test("test_画像の大きさ指定（|100）を写す", async () => {
    // 6-8 の `![a|100](a.png)` は HTML では width になるのに Word は自然サイズだけだった
    const xml = await documentXml("![a|100](a.png)\n", async () => PNG);
    expect(xml).toMatch(/<wp:extent cx="952500"/); // 100px = 952500 EMU
  });

  test("test_JPEG_の写真も絵として載る（PNG 以外が黙って消えていた。21-2）", async () => {
    // SOI + APP0 + SOF0（高さ 2・幅 3）+ EOI だけの最小の JPEG
    const jpeg = `data:image/jpeg;base64,${btoa(
      String.fromCharCode(
        0xff,
        0xd8,
        0xff,
        0xe0,
        0,
        4,
        0x4a,
        0x46,
        0xff,
        0xc0,
        0,
        17,
        8,
        0,
        2,
        0,
        3,
        3,
        1,
        0x22,
        0,
        2,
        0x11,
        1,
        3,
        0x11,
        1,
        0xff,
        0xd9,
      ),
    )}`;
    const xml = await documentXml("![写真](p.jpg)\n", async () => jpeg);
    expect(xml).toContain("<w:drawing>");
    expect(xml).toMatch(/<wp:extent cx="28575" cy="19050"/); // 3px × 2px
    // Word に渡せない種類（WebP）は飛ばす（呼び手が PNG にしてから渡す約束）
    const webp = await documentXml(
      "![w](w.webp)\n",
      async () => "data:image/webp;base64,UklGRg==",
    );
    expect(webp).not.toContain("<w:drawing>");
  });

  test("test_コードのファイル名を出す（ADR-0008: 画面にも書き出しにも）", async () => {
    const xml = await documentXml("```js:index.js\nconst x = 1;\n```\n");
    expect(xml).toContain("index.js");
    expect(xml).toContain("const x = 1;");
  });

  test("test_脚注の本文にも番号が付く", async () => {
    const xml = await documentXml("本文[^1]\n\n[^1]: 注の中身\n");
    // 本文側の [1] と、注の側の [1] 注の中身
    expect((xml.match(/\[1\]/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(xml).toMatch(/\[1\][^<]*<\/w:t>(?:(?!<\/w:p>).)*注の中身/s);
  });

  test("test_番号付きの開始値を写す", async () => {
    const xml = await documentXml("3. x\n4. y\n");
    expect(xml).toContain("x");
    // 開始値は numbering.xml 側に出るので document ではなく zip 全体で見る
    const base64 = await buildDocx("3. x\n4. y\n", {
      title: "t",
      resolveImage: async () => null,
    });
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const numbering =
      (await zip.file("word/numbering.xml")?.async("string")) ?? "";
    expect(numbering).toContain('<w:start w:val="3"/>');
  });

  test("test_0_から始まる並びは_0_から（24-5）", async () => {
    // 以前は `Number(start) || 1` で 0 が 1 に化けた
    const base64 = await buildDocx("0. x\n1. y\n", {
      title: "t",
      resolveImage: async () => null,
    });
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const numbering =
      (await zip.file("word/numbering.xml")?.async("string")) ?? "";
    expect(numbering).toContain('<w:start w:val="0"/>');
  });
});

describe("段落と見出しを寄せる囲み（22-4 / ADR-0069）", () => {
  /// その字を含む段落（`<w:p>` 1 つ）
  const paragraphOf = (xml: string, text: string) =>
    xml.split("<w:p>").find((part) => part.includes(text)) ??
    xml.split(/<w:p[ >]/).find((part) => part.includes(text)) ??
    "";

  test("test_中の段落と見出しに揃えを渡す", async () => {
    const xml = await documentXml(
      ":::center\n## 中央の題\n中央の文\n:::\n\n:::right\n署名\n:::\n\n後の文\n",
    );
    expect(paragraphOf(xml, "中央の題")).toContain('<w:jc w:val="center"/>');
    expect(paragraphOf(xml, "中央の文")).toContain('<w:jc w:val="center"/>');
    expect(paragraphOf(xml, "署名")).toMatch(/<w:jc w:val="(right|end)"\/>/);
    expect(paragraphOf(xml, "後の文")).not.toContain("<w:jc");
  });

  test("test_箇条書き・引用・表は囲みの中でも寄せない（決定 4）", async () => {
    const xml = await documentXml(
      ":::center\n- 項目\n\n> 引用\n\n| a |\n| - |\n| セル |\n:::\n",
    );
    for (const text of ["項目", "引用", "セル"]) {
      expect(paragraphOf(xml, text), text).not.toContain("<w:jc");
    }
  });

  test("test_寄せの_HTML_も同じに寄せる（23-2）", async () => {
    const xml = await documentXml(
      '<div align="center">\nHTML の中央\n</div>\n',
    );
    expect(paragraphOf(xml, "HTML の中央")).toContain('<w:jc w:val="center"/>');
  });

  test("test_1_行の寄せの_HTML_も寄せる（23-2 後半）", async () => {
    const xml = await documentXml('<p align="right">1 行の署名</p>\n');
    expect(paragraphOf(xml, "1 行の署名")).toMatch(
      /<w:jc w:val="(right|end)"\/>/,
    );
  });

  test("test_寄せの中に寄せを持つノートを埋め込んでも_後ろの段落は外の寄せのまま（レビュー 2026-09-29）", async () => {
    const base64 = await buildDocx(
      ":::center\n前の文\n\n![[署名]]\n\n後の文\n:::\n",
      {
        title: "t",
        resolveImage: async () => null,
        embeds: new Map([["署名", ":::right\n野村\n:::\n"]]),
      },
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const xml = (await zip.file("word/document.xml")?.async("string")) ?? "";
    expect(paragraphOf(xml, "前の文")).toContain('<w:jc w:val="center"/>');
    expect(paragraphOf(xml, "野村")).toMatch(/<w:jc w:val="(right|end)"\/>/);
    // 以前は埋め込みの閉じで寄せを忘れ、ここが寄らなかった（HTML は寄る）
    expect(paragraphOf(xml, "後の文")).toContain('<w:jc w:val="center"/>');
  });

  test("test_段落の中の画像も段落ごと寄る", async () => {
    const xml = await documentXml(
      ":::center\n![絵](a.png)\n:::\n",
      async () => PNG,
    );
    expect(paragraphOf(xml, "<w:drawing>")).toContain('<w:jc w:val="center"/>');
  });
});

describe("XML が許さない制御文字（24-4）", () => {
  test("test_貼った改行_U+000B_や制御文字があっても_壊れた_Word_にしない", async () => {
    // PowerPoint や Word から貼った文には U+000B（段落内の改行）や U+000C が残る。
    // 以前はそのまま document.xml に入り、Word が「壊れている」と言った
    const xml = await documentXml("前\u000b後\u000cあと\u0001の字\n");
    // eslint-disable-next-line no-control-regex -- 制御文字を見分けるための正規表現（24-4）
    expect(xml).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
    for (const text of ["前", "後", "あと", "の字"])
      expect(xml).toContain(text);
  });

  test("test_埋め込んだノートの制御文字も落とす（25-1）", async () => {
    // 以前は本文だけ掃除して、埋め込みの本文はそのまま document.xml に入った
    const base64 = await buildDocx("前\n\n![[他]]\n", {
      title: "t",
      resolveImage: async () => null,
      embeds: new Map([["他", "埋め\u000bこみ\u0001の字"]]),
    });
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const xml = (await zip.file("word/document.xml")?.async("string")) ?? "";
    // eslint-disable-next-line no-control-regex -- 制御文字を見分けるための正規表現（24-4）
    expect(xml).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
    for (const text of ["埋め", "こみ", "の字"]) expect(xml).toContain(text);
  });
});

describe("折りたたみの呼び名（24-5）", () => {
  test("test_:::details_の呼び名を太字の段落として残す（HTML と同じ）", async () => {
    // 以前は貼った <details> の形だけ呼び名を出し、:::details の形は落としていた
    const xml = await documentXml(":::details 詳しい話\n\n中身\n\n:::\n");
    const summary =
      xml.split("<w:p>").find((part) => part.includes("詳しい話")) ?? "";
    expect(summary).toContain("<w:b/>");
    expect(xml).toContain("中身");
    // 呼び名を書かなければ「詳細」（HTML と同じ）
    expect(await documentXml(":::details\n中身\n:::\n")).toContain("詳細");
  });
});

// 区切り行の `:` は画面と HTML だけに効き、Word には出ていなかった（31-9）
describe("表の列の揃え（31-9）", () => {
  test("test_区切り行の揃えが_見出しにも中のセルにも出る", async () => {
    const xml = await documentXml(
      "| 左 | 中 | 右 | 無 |\n| :-- | :-: | --: | --- |\n| a | b | c | d |\n",
    );
    const cells = (xml.match(/<w:tc>.*?<\/w:tc>/gs) ?? []).map(
      (cell) => /<w:jc w:val="(\w+)"\/>/.exec(cell)?.[1] ?? null,
    );
    const row = ["left", "center", "right", null];
    expect(cells).toEqual([...row, ...row]);
  });
});

describe("表のセルの改行とノートへのリンク（33-4 / 33-5）", () => {
  test("test_セルの改行の印は改行になり_リンクは名前だけになる", async () => {
    const xml = await documentXml(
      "| a |\n| --- |\n| 一<br>二<br> |\n\n[[設計|手引き]]を見る\n",
    );
    expect(xml).not.toContain("&lt;br");
    expect(xml.match(/<w:br\/>/g)).toHaveLength(1);
    expect(xml).toContain("手引き");
    expect(xml).not.toContain("[[");
  });
});
