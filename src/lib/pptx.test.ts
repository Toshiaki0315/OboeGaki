// PowerPoint 書き出し（TASKS 4-5 / 5-1〜5-3）。
//
// **出来上がった .pptx を開いて確かめる。** pptxgenjs に渡した値が
// そのまま形式に載るとは限らないので、zip を解いて XML を見る。

import { describe, expect, it, test } from "vitest";
import JSZip from "jszip";
import {
  buildPptx,
  DEFAULT_PPTX_OPTIONS,
  readTemplateTheme,
  type PptxOptions,
} from "./pptx";
import { CODE_RUN_COLORS, CODE_RUN_COLORS_DARK } from "./export-code";
import { codeKey } from "./export-html";
import { diagramsAsImages, MERMAID_IMAGE_PREFIX, splitDeck } from "./slides";
import { DEFAULT_SLIDE_THEME, readSlideTheme } from "./slide-theme";
import { slideMetrics } from "./slide-grid";
import { buildDeck } from "./slide-split";
import { DEFAULT_PPTX_SETTINGS, type PptxSettings } from "./pptx-settings";

async function open(markdown: string) {
  const base64 = await buildPptx(
    splitDeck(markdown),
    async () => null,
    readSlideTheme(markdown),
  );
  const zip = await JSZip.loadAsync(base64, { base64: true });
  const slide = async (index: number) =>
    (await zip.file(`ppt/slides/slide${index}.xml`)?.async("string")) ?? "";
  const count = Object.keys(zip.files).filter((name) =>
    /^ppt\/slides\/slide\d+\.xml$/.test(name),
  ).length;
  return { zip, slide, count };
}

describe("コードの色分け（TASKS 12-12）", () => {
  test("test_run の色分けを渡すと_コードの枠が字句ごとの色になる", async () => {
    const markdown = "## A\n\n```js\nconst x = 1;\n```\n";
    const deck = splitDeck(markdown);
    const block = deck.slides[0].blocks.find((b) => b.kind === "code")!;
    const runs = new Map([
      [
        codeKey(block.language, block.text),
        [
          { text: "const", cls: "tok-keyword", breakLine: false },
          { text: " x = ", cls: null, breakLine: false },
          { text: "1", cls: "tok-number", breakLine: false },
          { text: ";", cls: null, breakLine: true },
        ],
      ],
    ]);
    const base64 = await buildPptx(
      deck,
      async () => null,
      readSlideTheme(markdown),
      null,
      {
        ...DEFAULT_PPTX_OPTIONS,
        codeRuns: runs,
      },
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const xml =
      (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
    expect(xml).toContain(`<a:srgbClr val="${CODE_RUN_COLORS["tok-keyword"]}"`);
    expect(xml).toContain(`<a:srgbClr val="${CODE_RUN_COLORS["tok-number"]}"`);
    expect(xml).toContain("const");
  });
  test("test_渡さなければ今までどおり単色", async () => {
    const { slide } = await open("## A\n\n```js\nconst x = 1;\n```\n");
    const xml = await slide(1);
    expect(xml).not.toContain(
      `<a:srgbClr val="${CODE_RUN_COLORS["tok-keyword"]}"`,
    );
  });
});

describe("文字色（ADR-0061）", () => {
  test("test_色の span は run の srgbClr になる", async () => {
    const { slide } = await open(
      '## A\n\n<span style="color: #E53935">赤い</span>字\n',
    );
    const xml = await slide(1);
    expect(xml).toContain('<a:srgbClr val="E53935"');
    expect(xml).not.toContain("&lt;span");
  });
});

describe("マーカー（34-22）", () => {
  const MARKED = '<a:highlight><a:srgbClr val="FFEB85"/></a:highlight>';
  /// その字の run の `<a:rPr>…</a:rPr>`
  const propsOf = (xml: string, text: string) =>
    new RegExp(
      `<a:r><a:rPr((?:(?!</a:r>).)*)</a:rPr><a:t>${text}</a:t>`,
      "s",
    ).exec(xml)?.[1] ?? "";

  test("test_本文と箇条書きと小見出しのマーカーに_黄色の地が付く", async () => {
    const { slide } = await open(
      "## A\n\n素の字と::段落::です\n\n- ::項目::\n\n### ::小見出し::\n",
    );
    const xml = await slide(1);
    for (const text of ["段落", "項目", "小見出し"]) {
      expect(propsOf(xml, text), text).toContain(MARKED);
    }
    expect(propsOf(xml, "素の字と")).not.toContain("a:highlight");
    expect(xml).not.toContain("::");
  });

  test("test_横並びの箱でも付く", async () => {
    const { slide } = await open(
      "## A\n\n### ::左::\n\n::左の字::\n\n### 右\n\n右の字\n",
    );
    const xml = await slide(1);
    expect(propsOf(xml, "左")).toContain(MARKED);
    expect(propsOf(xml, "左の字")).toContain(MARKED);
    expect(propsOf(xml, "右の字")).not.toContain("a:highlight");
  });

  test("test_表の見出しと本体のセルでも付く", async () => {
    const { slide } = await open("## A\n\n| ::頭:: |\n| --- |\n| ::体:: |\n");
    const xml = await slide(1);
    expect(propsOf(xml, "頭")).toContain(MARKED);
    expect(propsOf(xml, "体")).toContain(MARKED);
  });

  test("test_字は黒にする（表の見出しの白い字は黄色の上で読めない）", async () => {
    const { slide } = await open(
      "## A\n\n::本文::\n\n| ::頭:: |\n| --- |\n| 体 |\n",
    );
    const xml = await slide(1);
    const black = '<a:solidFill><a:srgbClr val="000000"/></a:solidFill>';
    // 順番も決まっている（schema: 字の色 → highlight → 書体）
    expect(propsOf(xml, "本文")).toContain(black + MARKED);
    expect(propsOf(xml, "頭")).toContain(black + MARKED);
  });

  test("test_書いた文字色_リンク_コードは_マーカーの中でも残る", async () => {
    const { slide } = await open(
      '## A\n\n::<span style="color: #E53935">赤</span>と[題](https://example.com/a)と`code`::\n',
    );
    const xml = await slide(1);
    expect(propsOf(xml, "赤")).toContain('<a:srgbClr val="E53935"/>');
    expect(propsOf(xml, "赤")).toContain(MARKED);
    expect(propsOf(xml, "題")).toContain("<a:hlinkClick");
    expect(propsOf(xml, "題")).toContain(MARKED);
    expect(propsOf(xml, "code")).toContain('typeface="Menlo"');
    expect(propsOf(xml, "code")).toContain(MARKED);
  });
});

describe("環境設定からの体裁（TASKS 8-2）", () => {
  const build = async (markdown: string, options: PptxOptions) => {
    const base64 = await buildPptx(
      splitDeck(markdown),
      async () => null,
      readSlideTheme(markdown),
      null,
      options,
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    // **マスタとレイアウトの両方を見る。** pptxgenjs はマスタに置いた
    // 図形をレイアウト側の XML に書く（実測 2026-09-06）
    const parts: string[] = [];
    for (const name of Object.keys(zip.files)) {
      if (!/^ppt\/slide(Masters|Layouts)\/.*\.xml$/.test(name)) continue;
      parts.push((await zip.file(name)?.async("string")) ?? "");
    }
    return {
      master: parts.join("\n"),
      slide: (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "",
    };
  };

  it("test_CFG_50_ページ番号を切れる", async () => {
    const on = await build("# 題\n\n## A\n\nあ\n", DEFAULT_PPTX_OPTIONS);
    expect(on.master).toContain("slidenum");
    const off = await build("# 題\n\n## A\n\nあ\n", {
      ...DEFAULT_PPTX_OPTIONS,
      footer: { ...DEFAULT_PPTX_OPTIONS.footer, pageNumber: false },
    });
    expect(off.master).not.toContain("slidenum");
  });

  it("test_CFG_51_フッタの字を決められる（空なら題名）", async () => {
    const named = await build("# 題\n\n## A\n\nあ\n", {
      ...DEFAULT_PPTX_OPTIONS,
      footer: { ...DEFAULT_PPTX_OPTIONS.footer, text: "社外秘" },
    });
    expect(named.master).toContain("社外秘");
    expect(named.master).not.toContain(">題<");
    const bare = await build("# 題\n\n## A\n\nあ\n", DEFAULT_PPTX_OPTIONS);
    expect(bare.master).toContain("題");
  });

  it("test_CFG_52_日付を出せる", async () => {
    const dated = await build("# 題\n\n## A\n\nあ\n", {
      ...DEFAULT_PPTX_OPTIONS,
      footer: { ...DEFAULT_PPTX_OPTIONS.footer, showDate: true },
      today: new Date(2026, 8, 6),
    });
    expect(dated.master).toContain("2026-09-06");
  });

  it("test_絵は縦横比を保って置く（枠の形に引き伸ばさない）", async () => {
    // IHDR だけの PNG（幅 4000 × 高さ 1000）。大きさはヘッダから読む
    const header = new Uint8Array(33);
    header.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    header.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
    new DataView(header.buffer).setUint32(16, 4000);
    new DataView(header.buffer).setUint32(20, 1000);
    const wide = `data:image/png;base64,${btoa(String.fromCharCode(...header))}`;
    const doc = "## A\n\n![横長](wide.png)\n";
    const base64 = await buildPptx(
      splitDeck(doc),
      async () => wide,
      readSlideTheme(doc),
      null,
      DEFAULT_PPTX_OPTIONS,
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const xml =
      (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
    const pic = xml.slice(xml.indexOf("<p:pic>"), xml.indexOf("</p:pic>"));
    const ext = /<a:ext cx="(\d+)" cy="(\d+)"/.exec(pic);
    expect(ext).not.toBeNull();
    expect(Number(ext![1]) / Number(ext![2])).toBeCloseTo(4, 2);
    // 切り抜き・余白（srcRect）で見かけを変えていない
    expect(pic).not.toMatch(/<a:srcRect l="-?[1-9]/);
  });

  it("test_寄せの囲みの中の段落と小見出しは枠の中で寄せる（22-5）", async () => {
    const doc =
      "## A\n\n:::center\n中央の文\n:::\n\n:::right\n右の文\n:::\n\n左の文\n";
    const base64 = await buildPptx(
      splitDeck(doc),
      async () => null,
      readSlideTheme(doc),
      null,
      DEFAULT_PPTX_OPTIONS,
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const xml =
      (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
    const paragraphOf = (text: string) =>
      xml.split("<a:p>").find((part) => part.includes(text)) ?? "";
    expect(paragraphOf("中央の文")).toContain('algn="ctr"');
    expect(paragraphOf("右の文")).toContain('algn="r"');
    expect(paragraphOf("左の文")).not.toMatch(/algn="(ctr|r)"/);
  });

  it("test_横並びの箱の見出しも寄せる（22-5）", async () => {
    const doc = "## A\n\n:::center\n### 一\n本文一\n\n### 二\n本文二\n:::\n";
    const base64 = await buildPptx(
      splitDeck(doc),
      async () => null,
      readSlideTheme(doc),
      null,
      DEFAULT_PPTX_OPTIONS,
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const xml =
      (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
    const paragraphOf = (text: string) =>
      xml.split("<a:p>").find((part) => part.includes(text)) ?? "";
    expect(paragraphOf(">一<")).toContain('algn="ctr"');
    expect(paragraphOf("本文二")).toContain('algn="ctr"');
  });

  it("test_CFG_72_画像の説明を出せる（既定は出さない）", async () => {
    const doc = "## A\n\n![犬の写真](dog.png)\n";
    const withImage = async (imageCaption: boolean) => {
      const base64 = await buildPptx(
        splitDeck(doc),
        async () => "data:image/png;base64,iVBORw0KGgo=",
        readSlideTheme(doc),
        null,
        {
          ...DEFAULT_PPTX_OPTIONS,
          decoration: { ...DEFAULT_PPTX_OPTIONS.decoration, imageCaption },
        },
      );
      const zip = await JSZip.loadAsync(base64, { base64: true });
      return (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
    };
    expect(await withImage(true)).toContain("犬の写真");
    expect(await withImage(false)).not.toContain("犬の写真");
  });

  it("test_CFG_73_コードの言語名を出す（既定は出す）", async () => {
    const shown = await build(
      "## A\n\n```js\nlet a = 1;\n```\n",
      DEFAULT_PPTX_OPTIONS,
    );
    expect(shown.slide).toContain("js");
    const hidden = await build("## A\n\n```js\nlet a = 1;\n```\n", {
      ...DEFAULT_PPTX_OPTIONS,
      decoration: {
        ...DEFAULT_PPTX_OPTIONS.decoration,
        codeLanguageLabel: false,
      },
    });
    expect(hidden.slide).not.toContain(">js<");
  });

  it("test_言語を書いていないコードには何も足さない", async () => {
    const plain = await build(
      "## A\n\n```\nlet a = 1;\n```\n",
      DEFAULT_PPTX_OPTIONS,
    );
    expect(plain.slide).toContain("let a = 1;");
  });
});

describe("用紙サイズ（TASKS 8-3 / GR-06）", () => {
  const build = async (settings: PptxSettings) => {
    const base64 = await buildPptx(
      splitDeck("# 題\n\n## A\n\nあ\n"),
      async () => null,
      DEFAULT_SLIDE_THEME,
      null,
      { ...DEFAULT_PPTX_OPTIONS, metrics: slideMetrics(settings) },
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    return (await zip.file("ppt/presentation.xml")?.async("string")) ?? "";
  };
  const withPage = (page: Partial<PptxSettings["page"]>): PptxSettings => ({
    ...DEFAULT_PPTX_SETTINGS,
    page: { ...DEFAULT_PPTX_SETTINGS.page, ...page },
  });

  /// PowerPoint は EMU（1in = 914400）で持つ
  const emu = (inches: number) => Math.round(inches * 914400);

  it("test_既定は 16 対 9（13.333 × 7.5in）", async () => {
    const xml = await build(DEFAULT_PPTX_SETTINGS);
    expect(xml).toContain(`cx="${emu(13.333)}"`);
    expect(xml).toContain(`cy="${emu(7.5)}"`);
  });

  it("test_4 対 3 を選ぶとその大きさで出る", async () => {
    const xml = await build(withPage({ preset: "4:3" }));
    expect(xml).toContain(`cx="${emu(10)}"`);
    expect(xml).toContain(`cy="${emu(7.5)}"`);
  });

  it("test_縦の用紙は縦で出る", async () => {
    const xml = await build(withPage({ preset: "a4-portrait" }));
    // 8.27 × 11.69in（高さのほうが大きい）
    const width = Number(/sldSz[^>]*cx="(\d+)"/.exec(xml)?.[1] ?? 0);
    const height = Number(/sldSz[^>]*cy="(\d+)"/.exec(xml)?.[1] ?? 0);
    expect(height).toBeGreaterThan(width);
  });

  it("test_カスタムの大きさも通る", async () => {
    const xml = await build(
      withPage({ preset: "custom", customWidthIn: 20, customHeightIn: 10 }),
    );
    expect(xml).toContain(`cx="${emu(20)}"`);
  });
});

describe("縦の用紙では縦に積む（TASKS 8-4 / GR-04）", () => {
  const cardDoc = "## A\n\n### 一\n\nあ\n\n### 二\n\nい\n";
  const build = async (preset: PptxSettings["page"]["preset"]) => {
    const settings = {
      ...DEFAULT_PPTX_SETTINGS,
      page: { ...DEFAULT_PPTX_SETTINGS.page, preset },
    };
    const base64 = await buildPptx(
      splitDeck(cardDoc),
      async () => null,
      DEFAULT_SLIDE_THEME,
      null,
      { ...DEFAULT_PPTX_OPTIONS, metrics: slideMetrics(settings) },
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const xml =
      (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
    // 箱（roundRect）の位置を拾う。**形の直前の `<a:off>` が箱の位置**
    // （DrawingML は xfrm → prstGeom の順に書く）
    return [...xml.matchAll(/prst="roundRect"/g)].map((found) => {
      const before = xml.slice(0, found.index);
      const offsets = [
        ...before.matchAll(/<a:off x="(-?\d+)" y="(-?\d+)"\/>/g),
      ];
      const last = offsets[offsets.length - 1];
      return { x: Number(last[1]), y: Number(last[2]) };
    });
  };

  it("test_横の用紙では横に並ぶ（x が違い y が同じ）", async () => {
    const boxes = await build("16:9");
    expect(boxes[0].y).toBe(boxes[1].y);
    expect(boxes[0].x).not.toBe(boxes[1].x);
  });

  it("test_縦の用紙では縦に積む（x が同じで y が違う）", async () => {
    const boxes = await build("a4-portrait");
    expect(boxes[0].x).toBe(boxes[1].x);
    expect(boxes[1].y).toBeGreaterThan(boxes[0].y);
  });
});

describe("読めない画像（33-13）", () => {
  it("test_絵の場所に説明を字で置く_説明が無ければファイル名", async () => {
    const { slide } = await open(
      "## A\n\n本文\n\n![売上の図](a.png)\n\n![](attachments/%E5%9B%B3.png)\n",
    );
    const xml = await slide(1);
    expect(xml).toContain("［画像: 売上の図］");
    expect(xml).toContain("［画像: 図.png］");
    expect(xml).toContain("本文");
  });
});

describe("縦の用紙では画像を上に積む（GR-04 の残り）", () => {
  const doc = "## A\n\n本文の行。\n\n![写真](a.png)\n";
  const boxes = async (preset: PptxSettings["page"]["preset"]) => {
    const settings = {
      ...DEFAULT_PPTX_SETTINGS,
      page: { ...DEFAULT_PPTX_SETTINGS.page, preset },
    };
    const base64 = await buildPptx(
      splitDeck(doc),
      async () => "data:image/png;base64,iVBORw0KGgo=",
      DEFAULT_SLIDE_THEME,
      null,
      { ...DEFAULT_PPTX_OPTIONS, metrics: slideMetrics(settings) },
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const xml =
      (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
    // 絵（pic）と、本文の枠（最初の sp）の位置
    const pic = /<p:pic>[\s\S]*?<a:off x="(\d+)" y="(\d+)"/.exec(xml);
    // **2 つ目の枠が本文**（1 つ目は枚の題）
    const sps = [...xml.matchAll(/<p:sp>[\s\S]*?<a:off x="(\d+)" y="(\d+)"/g)];
    return {
      image: { x: Number(pic?.[1]), y: Number(pic?.[2]) },
      body: { x: Number(sps[1][1]), y: Number(sps[1][2]) },
    };
  };

  it("test_横の用紙では本文の右に置く", async () => {
    const found = await boxes("16:9");
    expect(found.image.x).toBeGreaterThan(found.body.x);
  });

  it("test_縦の用紙では本文の上に置く", async () => {
    const found = await boxes("a4-portrait");
    expect(found.image.y).toBeLessThan(found.body.y);
    // 左端は本文と同じ（全幅を使う）
    expect(found.image.x).toBe(found.body.x);
  });
});

describe("buildPptx", () => {
  it("test_太字と斜体とコードが形式に載る", async () => {
    const deck = await open("## A\n\n**太字**と*斜体*と`コード`\n");
    const xml = await deck.slide(1);
    expect(xml).toContain('b="1"'); // 太字
    expect(xml).toContain('i="1"'); // 斜体
    expect(xml).toContain("Menlo"); // インラインコード
  });

  it("test_リンクは押せる形で載る", async () => {
    const deck = await open("## A\n\n[覚書](https://example.com/a)\n");
    const xml = await deck.slide(1);
    expect(xml).toContain("hlinkClick");
    const rels =
      (await deck.zip
        .file("ppt/slides/_rels/slide1.xml.rels")
        ?.async("string")) ?? "";
    expect(rels).toContain("https://example.com/a");
  });

  it("test_表の見出しの行を塗る", async () => {
    const deck = await open("## A\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n");
    const xml = await deck.slide(1);
    // **テーマの色で塗る**（ADR-0045 案 A）。生の値だとテンプレートを
    // 当てても表の見出しだけ変わらない
    expect(xml).toContain('schemeClr val="accent1"');
  });

  it("test_2つ目以降の見出し1は扉の1枚になる", async () => {
    // **捨てない**（TASKS 5-3）。表紙 + A + 扉 + B の 4 枚
    const deck = await open("# 題\n\n## A\n\n# 第 2 部\n\n## B\n");
    expect(deck.count).toBe(4);
    expect(await deck.slide(3)).toContain("第 2 部");
  });

  it("test_ページ番号を入れる", async () => {
    const deck = await open("## A\n\n本文\n");
    const master =
      (await deck.zip
        .file("ppt/slideMasters/slideMaster1.xml")
        ?.async("string")) ?? "";
    const layouts = Object.keys(deck.zip.files).filter((name) =>
      name.startsWith("ppt/slideLayouts/"),
    );
    expect(master.length + layouts.length).toBeGreaterThan(0);
    expect(await deck.slide(1)).toContain("slidenum");
  });
});

describe("見た目とカード（TASKS 5-4 / 5-5）", () => {
  it("test_小見出しが2つあれば箱が並ぶ", async () => {
    const deck = await open("## A\n\n### 前\n\nx\n\n### 後\n\ny\n");
    const xml = await deck.slide(1);
    // 角丸の箱が 2 つ（`roundRect` は prstGeom で出る）
    expect(xml.match(/roundRect/g)?.length).toBe(2);
  });

  it("test_箱にできないスライドは今までどおり縦に流す", async () => {
    const deck = await open("## A\n\n### 前\n\nx\n");
    expect(await deck.slide(1)).not.toContain("roundRect");
  });

  it("test_front_matter の色と書体が載る", async () => {
    const deck = await open(
      [
        "---",
        "slide-accent: '#0A84FF'",
        "slide-mono: Courier New",
        "---",
        "",
        "## A",
        "",
        "`コード` と本文",
        "",
        "| a |",
        "| --- |",
        "| 1 |",
      ].join("\n"),
    );
    const xml = await deck.slide(1);
    expect(xml).toContain("0A84FF"); // 題と表の見出し
    expect(xml).toContain("Courier New"); // インラインコードの書体
  });
});

describe("テンプレートの配色と書体（TASKS 5-6 / ADR-0045 案 A）", () => {
  /// テンプレートの代役。中身は本物と同じ形の theme1.xml だけ持つ
  async function fakeTemplate(): Promise<Uint8Array> {
    const zip = new JSZip();
    zip.file(
      "ppt/theme/theme1.xml",
      `<a:theme xmlns:a="x"><a:themeElements>` +
        `<a:clrScheme name="社内"><a:dk1><a:srgbClr val="111111"/></a:dk1>` +
        `<a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>` +
        `<a:accent1><a:srgbClr val="C8102E"/></a:accent1></a:clrScheme>` +
        `<a:fontScheme name="社内"><a:majorFont><a:latin typeface="Meiryo"/></a:majorFont>` +
        `<a:minorFont><a:latin typeface="Meiryo"/></a:minorFont></a:fontScheme>` +
        `<a:fmtScheme name="社内"/></a:themeElements></a:theme>`,
    );
    return zip.generateAsync({ type: "uint8array" });
  }

  it("test_テンプレートの配色と書体が入る", async () => {
    const parts = await readTemplateTheme(await fakeTemplate());
    expect(parts).not.toBeNull();
    const base64 = await buildPptx(
      splitDeck("## A\n\n本文\n"),
      async () => null,
      DEFAULT_SLIDE_THEME,
      parts,
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const theme = await zip.file("ppt/theme/theme1.xml")!.async("string");
    expect(theme).toContain("C8102E"); // 社内の色
    expect(theme).toContain("Meiryo"); // 社内の書体
    // 図形の塗り方はこちらのまま（借りるのは色と字だけ）
    expect(theme).toContain("fmtScheme");
    expect(theme).not.toContain('name="社内"><a:fillStyleLst');
  });

  it("test_字はどれもテーマの文字色を指す（34-23）", async () => {
    const { slide, count } = await open(
      "# 表紙\n\n副題\n\n## A\n\n本文\n\n- 項目\n\n1. 番号\n\n| 頭 |\n| --- |\n| 体 |\n\n" +
        "# 扉\n\n## B\n\n### 左\n\n左の字\n\n### 右\n\n右の字\n",
    );
    let xml = "";
    for (let index = 1; index <= count; index++) xml += await slide(index);
    const colorOf = (text: string) =>
      new RegExp(
        `<a:r><a:rPr(?:(?!</a:r>).)*?<a:(?:schemeClr|srgbClr) val="(\\w+)"(?:(?!</a:r>).)*<a:t>${text}</a:t>`,
        "s",
      ).exec(xml)?.[1];
    for (const text of ["本文", "項目", "番号", "体", "左の字", "右の字"]) {
      expect(colorOf(text), text).toBe("tx1");
    }
    for (const text of ["表紙", "扉"]) {
      expect(colorOf(text), text).toBe("tx1");
    }
    expect(colorOf("頭")).toBe("bg1"); // 塗った地の上なので、紙の色
    expect(xml).not.toContain('val="000000"');
  });

  it("test_表の中のリンクは_テーマのリンクの色のまま（34-23）", async () => {
    const { slide } = await open(
      "## A\n\n| 頭 |\n| --- |\n| 前 [題](https://example.com/a) |\n",
    );
    const xml = await slide(1);
    const link = /<a:r><a:rPr((?:(?!<\/a:r>).)*)<a:t>題<\/a:t>/s.exec(xml)![1];
    expect(link).toContain("<a:hlinkClick");
    expect(link).not.toContain("<a:solidFill>");
  });

  it("test_テンプレートを当てたら_背景もその紙の色になる（34-23）", async () => {
    // マスタに背景の指定が無いと、暗い配色で字だけ白くなり、白い紙に消える
    const base64 = await buildPptx(
      splitDeck("## A\n\n本文\n"),
      async () => null,
      DEFAULT_SLIDE_THEME,
      await readTemplateTheme(await fakeTemplate()),
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const master = await zip
      .file("ppt/slideMasters/slideMaster1.xml")!
      .async("string");
    expect(master).toContain(
      '<p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>',
    );
    // 明るいテンプレートでは、発表者ノートの割り当ても変えない（34-24）
    const notes = await zip
      .file("ppt/notesMasters/notesMaster1.xml")!
      .async("string");
    expect(notes).toContain('<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2"');
  });

  /// 暗いテンプレート（34-24）。本物と同じで、配色の白黒はふつうのまま、マスタの
  /// 割り当てで暗くしてある。1 枚目のマスタは別のテーマのもの
  async function darkTemplate(): Promise<Uint8Array> {
    const zip = new JSZip();
    const color = (name: string, value: string) =>
      `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`;
    zip.file(
      "ppt/theme/theme1.xml",
      `<a:theme><a:clrScheme name="暗">${color("dk1", "000000")}${color("lt1", "FFFFFF")}` +
        `${color("dk2", "1E5155")}${color("lt2", "EBEBEB")}${color("accent1", "B01513")}</a:clrScheme>` +
        `<a:fontScheme name="暗"></a:fontScheme></a:theme>`,
    );
    const maps = [
      'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2"',
      'bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2"',
    ];
    maps.forEach((map, at) => {
      zip.file(
        `ppt/slideMasters/slideMaster${at + 1}.xml`,
        `<p:sldMaster><p:cSld><p:spTree/></p:cSld><p:clrMap ${map} accent1="accent1"/></p:sldMaster>`,
      );
      zip.file(
        `ppt/slideMasters/_rels/slideMaster${at + 1}.xml.rels`,
        `<Relationships><Relationship Id="rId1" Target="../theme/theme${2 - at}.xml"/></Relationships>`,
      );
    });
    return zip.generateAsync({ type: "uint8array" });
  }

  it("test_暗いテンプレートでは_暗い紙に明るい字で書き出す（34-24）", async () => {
    const markdown =
      "## A\n\n本文\n\n::印::\n\n| 頭 |\n| --- |\n| ::体の印:: |\n| 体 |\n\n```js\nconst\n```\n";
    const deck = splitDeck(markdown);
    const code = deck.slides[0].blocks.find((b) => b.kind === "code")!;
    const base64 = await buildPptx(
      deck,
      async () => null,
      DEFAULT_SLIDE_THEME,
      await readTemplateTheme(await darkTemplate()),
      {
        ...DEFAULT_PPTX_OPTIONS,
        codeRuns: new Map([
          [
            codeKey(code.language, code.text),
            [{ text: "const", cls: "tok-keyword", breakLine: true }],
          ],
        ]),
      },
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    // 紙の枠に黒、字の枠に白を入れて書く。マスタの割り当て（clrMap）を入れ替えると、
    // クイックルックが紙を白く描く（実測 2026-12-25）
    const theme = await zip.file("ppt/theme/theme1.xml")!.async("string");
    expect(theme).toContain('<a:lt1><a:srgbClr val="000000"/></a:lt1>');
    expect(theme).toContain('<a:dk1><a:srgbClr val="FFFFFF"/></a:dk1>');
    const master = await zip
      .file("ppt/slideMasters/slideMaster1.xml")!
      .async("string");
    expect(master).toContain('<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2"');
    expect(master).toContain('<p:bgRef idx="1001"><a:schemeClr val="bg1"/>');
    // 発表者ノートは同じテーマを見るので、割り当てを逆にして白い紙に黒い字へ戻す
    const notes = await zip
      .file("ppt/notesMasters/notesMaster1.xml")!
      .async("string");
    expect(notes).toContain(
      '<p:clrMap bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1"',
    );

    const xml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    const propsOf = (text: string) =>
      new RegExp(
        `<a:r><a:rPr((?:(?!</a:r>).)*)</a:rPr><a:t>${text}</a:t>`,
        "s",
      ).exec(xml)?.[1];
    for (const text of ["本文", "体", "A", "頭"]) {
      // 題と表の見出しは、濃い赤（accent1）が黒に沈むので白にする
      expect(propsOf(text), text).toContain('<a:schemeClr val="tx1"/>');
    }
    for (const text of ["印", "体の印"]) {
      expect(propsOf(text), text).toContain(
        '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:highlight><a:srgbClr val="806B05"/></a:highlight>',
      );
    }
    expect(propsOf("const")).toContain(
      `<a:srgbClr val="${CODE_RUN_COLORS_DARK["tok-keyword"]}"/>`,
    );
  });

  it("test_テンプレートでない zip は借りない（書き出しは止めない）", async () => {
    const zip = new JSZip();
    zip.file("hello.txt", "これは pptx ではない");
    expect(
      await readTemplateTheme(await zip.generateAsync({ type: "uint8array" })),
    ).toBeNull();
  });

  it("test_壊れたファイルでも落ちない", async () => {
    expect(await readTemplateTheme(new Uint8Array([1, 2, 3]))).toBeNull();
  });
});

describe("枠は紙の中に収まる（実機報告 2026-09-08: コードと表が下からはみ出た）", () => {
  const EMU = 914400;
  /// 枚の中の枠（off / ext の組）の下端をインチで
  const bottoms = (xml: string): number[] => {
    const found: number[] = [];
    const re = /<a:off x="-?\d+" y="(-?\d+)"\/><a:ext cx="\d+" cy="(\d+)"\/>/g;
    for (const m of xml.matchAll(re)) {
      found.push((Number(m[1]) + Number(m[2])) / EMU);
    }
    return found;
  };
  const code = (lang: string) =>
    "```" + lang + "\nline 1\nline 2\nline 3\nline 4\nline 5\nline 6\n```\n";

  it("test_本文 1 行とコード 2 つの枚で_どの枠も紙の下を越えない", async () => {
    const { slide } = await open(
      `## 実装\n\n短い説明。\n\n${code("python")}\n${code("javascript")}`,
    );
    const xml = await slide(1);
    const found = bottoms(xml);
    expect(found.length).toBeGreaterThanOrEqual(4); // 題・本文・コード 2 つ
    for (const bottom of found) expect(bottom).toBeLessThanOrEqual(7.5 + 0.001);
  });

  it("test_本文と表の枚で_表が本文の直後に始まる", async () => {
    const table = "| a | b |\n| :-- | :-- |\n| 1 | 2 |\n| 3 | 4 |\n| 5 | 6 |\n";
    const { slide } = await open(`## 役割\n\n説明の文。\n\n${table}`);
    const xml = await slide(1);
    const frame = xml.match(
      /<p:graphicFrame>[\s\S]*?<a:off x="\d+" y="(\d+)"\/>/,
    );
    expect(frame).not.toBeNull();
    const tableTop = Number(frame![1]) / EMU;
    // 以前は本文の枠を固定の高さ（約 4in）で置いていたので表が 6in より下に落ちた
    expect(tableTop).toBeLessThan(4);
  });
});

describe("Mermaid は図として書き出す（要望 2026-09-08）", () => {
  const PNG =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const md = "## 流れ\n\n説明。\n\n```mermaid\ngraph TD\n  A --> B\n```\n";

  it("test_図は画像として置かれ_コードの文字は出ない", async () => {
    const deck = diagramsAsImages(splitDeck(md));
    const base64 = await buildPptx(
      deck,
      async (url) => (url.startsWith(MERMAID_IMAGE_PREFIX) ? PNG : null),
      readSlideTheme(md),
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const xml =
      (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
    expect(xml).toContain("<p:pic>");
    expect(xml).not.toContain("graph TD");
  });
});

describe("表のセル（棚卸し 2026-09-17）", () => {
  async function allSlides(markdown: string) {
    const { slide, count } = await open(markdown);
    let xml = "";
    for (let index = 1; index <= count; index++) xml += await slide(index);
    return xml;
  }

  test("test_逃がした縦棒は区切りにせず_装飾は記号を出さずに run へ", async () => {
    const xml = await allSlides(
      "# 題\n\n## A\n\n| a \\| b | **c** |\n| --- | --- |\n| 1 | 2 |\n",
    );
    expect((xml.match(/<a:tc>/g) ?? []).length).toBe(4);
    expect(xml).toContain("a | b");
    expect(xml).not.toContain("**");
    // c は太字の run（見出しの行は元から太字なので、本体の行で確かめる）
    const body = await allSlides(
      "# 題\n\n## A\n\n| h1 | h2 |\n| --- | --- |\n| **c** | `d` |\n",
    );
    expect(body).not.toContain("**");
    expect(body).not.toContain("`");
    expect(body).toMatch(
      /<a:rPr[^>]*\bb="1"[^>]*>(?:(?!<\/a:r>).)*<a:t>c<\/a:t>/s,
    );
  });

  test("test_三つ並べた印は_太字と斜体の両方になる（34-11）", async () => {
    const xml = await allSlides("## A\n\n***両方***の話\n");
    const run = /<a:rPr([^>]*)>(?:(?!<\/a:r>).)*<a:t>両方<\/a:t>/s.exec(xml);
    expect(run?.[1]).toContain('b="1"');
    expect(run?.[1]).toContain('i="1"');
  });

  test("test_セルの中のリンクは押せる（34-4）", async () => {
    const { zip, slide } = await open(
      "## A\n\n| [見出し](https://example.com/head) |\n| --- |\n| 前 [**表示**](https://example.com/body) |\n| <https://example.com/auto> |\n",
    );
    const xml = await slide(1);
    const rels =
      (await zip.file("ppt/slides/_rels/slide1.xml.rels")?.async("string")) ??
      "";
    for (const name of ["head", "body", "auto"]) {
      const id = new RegExp(
        `<Relationship [^>]*Target="https://example.com/${name}"[^>]*>`,
      )
        .exec(rels)?.[0]
        .match(/Id="([^"]+)"/)?.[1];
      expect(id).toBeDefined();
      expect(xml).toContain(`<a:hlinkClick r:id="${id}"`);
    }
  });

  test("test_セルの中の改行の印は改行になる（ADR-0028 / 33-4）", async () => {
    const xml = await allSlides(
      "# 題\n\n## A\n\n| h |\n| --- |\n| 一<br>**二**<BR/><br>三<br> |\n",
    );
    const cell = /<a:tc>(?:(?!<\/a:tc>).)*一.*?<\/a:tc>/s.exec(xml)![0];
    const lines = cell
      .split(/<a:br\/?>|<\/a:p>/)
      .map((part) =>
        [...part.matchAll(/<a:t>([^<]*)/g)].map((m) => m[1]).join(""),
      );
    expect(lines.slice(0, 4)).toEqual(["一", "二", "", "三"]);
    expect(lines.slice(4).join("")).toBe("");
  });
});

describe("GR-01: pptx.ts に枠の数字を直に書かない（21-15）", () => {
  test("test_位置・大きさ・字の大きさは_slideMetrics_から取る", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./pptx.ts", import.meta.url), "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    // `h: 0.3` や `fontSize: 10` のような決め打ち（線の高さ 0 だけは許す）
    const fixed = [
      ...source.matchAll(
        /\b(fontSize|h|w|x|y|rectRadius|margin):\s*-?\d+(\.\d+)?\b/g,
      ),
    ]
      .map((m) => m[0])
      .filter((text) => text !== "h: 0");
    expect(fixed).toEqual([]);
    // `left + 0.2` や `height - 0.95` のような足し引きの決め打ち
    const offsets = [...source.matchAll(/[+-]\s*\d*\.\d+\b/g)].map((m) => m[0]);
    expect(offsets).toEqual([]);
  });
});

describe("XML が許さない制御文字（24-4）", () => {
  it("test_本文とフッタに制御文字があっても_壊れた_PowerPoint_にしない", async () => {
    const doc = "## 題\u000b続き\n\n本文\u000bの\u0001字\n";
    const base64 = await buildPptx(
      splitDeck(doc),
      async () => null,
      readSlideTheme(doc),
      null,
      {
        ...DEFAULT_PPTX_OPTIONS,
        footer: { ...DEFAULT_PPTX_OPTIONS.footer, text: "足\u000cもと" },
      },
    );
    const zip = await JSZip.loadAsync(base64, { base64: true });
    for (const name of Object.keys(zip.files).filter((n) =>
      n.endsWith(".xml"),
    )) {
      const xml = (await zip.file(name)?.async("string")) ?? "";
      // eslint-disable-next-line no-control-regex -- 制御文字を見分けるための正規表現（24-4）
      expect(xml, name).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/);
    }
    const slide =
      (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
    expect(slide).toContain("本文");
    expect(slide).toContain("字");
  });
});

describe("書体名の記号（24-5）", () => {
  it("test_書体名の_&_や引用符で_壊れた_PowerPoint_にしない", async () => {
    // pptxgenjs は書体名を逃がさずに属性へ置く。`&` 1 字で開けないファイルになった
    const doc =
      '---\nslide-font: A&B "Sans"\nslide-mono: M<ono>\n---\n\n## 題\n\n`x` と本文\n\n```\ncode\n```\n';
    const { zip } = await open(doc);
    for (const name of Object.keys(zip.files).filter((n) =>
      n.endsWith(".xml"),
    )) {
      const xml = (await zip.file(name)?.async("string")) ?? "";
      // 裸の & と、属性の中で閉じてしまう書体名が無いこと
      expect(xml, name).not.toMatch(/&(?!(?:amp|lt|gt|quot|apos|#\d+);)/);
      expect(xml, name).not.toMatch(/typeface="[^"]*"[^ />]/);
    }
    const theme =
      (await zip.file("ppt/theme/theme1.xml")?.async("string")) ?? "";
    expect(theme).toContain('typeface="A&amp;B &quot;Sans&quot;"');
    const slide =
      (await zip.file("ppt/slides/slide1.xml")?.async("string")) ?? "";
    expect(slide).toContain('typeface="M&lt;ono&gt;"');
  });
});

// 区切り行の `:` は画面と HTML だけに効き、PowerPoint には出ていなかった（31-9）
describe("表の列の揃え（31-9）", () => {
  test("test_区切り行の揃えが_見出しにも中のセルにも出る", async () => {
    const { slide } = await open(
      "## A\n\n| 左 | 中 | 右 | 無 |\n| :-- | :-: | --: | --- |\n| a | b | c | d |\n",
    );
    const cells = ((await slide(1)).match(/<a:tc>.*?<\/a:tc>/gs) ?? []).map(
      (cell) => /<a:pPr[^>]* algn="(\w+)"/.exec(cell)?.[1] ?? null,
    );
    const row = ["l", "ctr", "r", null];
    expect(cells).toEqual([...row, ...row]);
  });
});

describe("番号付きリスト（32-9）", () => {
  const numbers = (xml: string) =>
    Array.from(
      xml.matchAll(/<a:buAutoNum type="arabicPeriod" startAt="(\d+)"/g),
      ([, start]) => Number(start),
    );

  test("test_番号の印になる_途中の段が入っても同じ並びのまま", async () => {
    const { slide } = await open(
      "## A\n\n1. 一\n    - 点\n2. 二\n\n段落\n\n5. 五\n6. 六\n\n- 点\n",
    );
    const xml = await slide(1);
    // 同じ並びは同じ始まり（PowerPoint が数える。あとから足しても番号がずれない）
    expect(numbers(xml)).toEqual([1, 1, 5, 5]);
    expect(xml.match(/<a:buChar/g)).toHaveLength(2);
  });

  test("test_枚をまたいだら_続きの番号から始める", async () => {
    const settings: PptxSettings = {
      ...DEFAULT_PPTX_SETTINGS,
      layout: { ...DEFAULT_PPTX_SETTINGS.layout, maxBulletItems: 3 },
    };
    const deck = buildDeck(
      "## A\n\n1. a\n2. b\n3. c\n4. d\n5. e\n",
      settings,
      slideMetrics(settings),
    );
    const zip = await JSZip.loadAsync(await buildPptx(deck, async () => null), {
      base64: true,
    });
    const second = await zip.file("ppt/slides/slide2.xml")?.async("string");
    expect(numbers(second ?? "")).toEqual([4, 4]);
  });
});
