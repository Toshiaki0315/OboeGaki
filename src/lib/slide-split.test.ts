// 情報密度で枚を割る（TASKS 8-5 / CFG-41 / 42 / 43 / 46）。

import { describe, expect, it } from "vitest";
import { splitDeck } from "./slides";
import { slideMetrics } from "./slide-grid";
import { DEFAULT_PPTX_SETTINGS, type PptxSettings } from "./pptx-settings";
import { buildDeck, splitForDensity } from "./slide-split";
import { overflowingSlides } from "./slide-lint";

const settings = (
  patch: Partial<PptxSettings["layout"]> = {},
): PptxSettings => ({
  ...DEFAULT_PPTX_SETTINGS,
  layout: { ...DEFAULT_PPTX_SETTINGS.layout, ...patch },
});

const run = (markdown: string, config = settings()) =>
  splitForDensity(splitDeck(markdown), config, slideMetrics(config));

describe("CFG-42 箇条書きの上限", () => {
  const many = (count: number) =>
    `## A\n\n${Array.from({ length: count }, (_, i) => `- 項目${i + 1}`).join("\n")}\n`;
  // 既定の上限に依らずに確かめる（既定は 2026-10-01 に 6 → 10）
  const limit = DEFAULT_PPTX_SETTINGS.layout.maxBulletItems;

  it("test_上限までなら 1 枚のまま", () => {
    expect(run(many(limit)).slides).toHaveLength(1);
  });

  it("test_超えたら次の枚へ送る", () => {
    const deck = run(many(limit + 1));
    expect(deck.slides).toHaveLength(2);
    expect(deck.slides[0].blocks).toHaveLength(limit);
    expect(deck.slides[1].blocks).toHaveLength(1);
  });

  it("test_続きの枚には印を付ける（CFG-43）", () => {
    expect(run(many(limit + 1)).slides[1].title).toBe("A（続き）");
  });

  it("test_印は設定で変えられる", () => {
    const deck = run(
      many(limit + 1),
      settings({ continuationSuffix: " のつづき" }),
    );
    expect(deck.slides[1].title).toBe("A のつづき");
  });

  it("test_上限は設定で変えられる（3〜10）", () => {
    expect(run(many(7), settings({ maxBulletItems: 10 })).slides).toHaveLength(
      1,
    );
    expect(run(many(7), settings({ maxBulletItems: 3 })).slides).toHaveLength(
      3,
    );
  });
});

describe("CFG-46 溢れは許さない（詳しくでも割る）", () => {
  it("test_横並びの箱に収まるなら_縦に積むと溢れる量でも割らない（32-8）", () => {
    const card = (name: string) =>
      `### ${name}\n\n${"短い段落。\n\n".repeat(6)}`;
    const deck = run(`## A\n\n${card("一")}${card("二")}${card("三")}`);
    expect(deck.slides).toHaveLength(1);
  });

  it("test_箱に収まらない量は_縦に流して割る", () => {
    const card = (name: string) =>
      `### ${name}\n\n${"説明の文がここに入ります。".repeat(40)}\n\n`;
    const deck = run(`## A\n\n${card("一")}${card("二")}${card("三")}`);
    expect(deck.slides.length).toBeGreaterThan(1);
  });

  const long = `## A\n\n${Array.from({ length: 12 }, (_, i) => `${"あ".repeat(200)}${i}`).join("\n\n")}\n`;

  it("test_収まらない枚は割る", () => {
    const deck = run(long, settings({ density: "full" }));
    expect(deck.slides.length).toBeGreaterThan(1);
  });

  it("test_割ったあとは溢れが消える", () => {
    const config = settings({ density: "full" });
    const deck = run(long, config);
    expect(overflowingSlides(deck, slideMetrics(config))).toEqual([]);
  });

  it("test_1 つで溢れる塊はそのまま置く（無限に割らない）", () => {
    const huge = `## A\n\n${"あ".repeat(6000)}\n`;
    const deck = run(huge);
    expect(deck.slides).toHaveLength(1);
    expect(deck.slides[0].blocks).toHaveLength(1);
  });
});

describe("小見出しは中身と同じ枚に置く（33-9）", () => {
  const items = (count: number) =>
    Array.from({ length: count }, (_, i) => `- 項目${i + 1}\n`).join("");
  const kinds = (markdown: string, config = settings()) =>
    run(markdown, config).slides.map((slide) =>
      slide.blocks.map((block) => block.kind).join(" "),
    );
  const three = settings({ maxBulletItems: 3 });

  it("test_枚が替わるところの小見出しは_次の枚へ送る", () => {
    expect(kinds(`## A\n\n${items(3)}\n### 小\n\n${items(2)}`, three)).toEqual([
      "bullet bullet bullet",
      "heading bullet bullet",
    ]);
  });

  it("test_続いた小見出しは_まとめて送る", () => {
    expect(
      kinds(`## A\n\n${items(3)}\n### 小\n\n#### 孫\n\n${items(1)}`, three),
    ).toEqual(["bullet bullet bullet", "heading heading bullet"]);
  });

  it("test_中身の無い最後の小見出しは_動かさない", () => {
    expect(kinds(`## A\n\n${items(3)}\n### 小\n`, three)).toEqual([
      "bullet bullet bullet heading",
    ]);
  });

  it("test_1_枚に収まらない塊でも_小見出しだけの枚を作らない", () => {
    const huge = "あ".repeat(6000);
    expect(kinds(`## A\n\n前の段落\n\n### 小\n\n${huge}\n`)).toEqual([
      "paragraph",
      "heading paragraph",
    ]);
    expect(kinds(`## A\n\n### 小\n\n${huge}\n`)).toEqual(["heading paragraph"]);
  });
});

describe("CFG-41 要点のみ", () => {
  const doc = "## A\n\n本文の段落。\n\n- 箇条書き\n";

  it("test_標準では本文を残す", () => {
    const deck = run(doc, settings({ density: "normal" }));
    expect(deck.slides[0].blocks).toHaveLength(2);
  });

  it("test_要点のみでは段落を発表者ノートへ回す", () => {
    const deck = run(doc, settings({ density: "sparse" }));
    expect(deck.slides[0].blocks.map((b) => b.kind)).toEqual(["bullet"]);
    expect(deck.slides[0].notes).toContain("本文の段落。");
  });

  it("test_元からある発表者ノートは消さない", () => {
    const withNote = "## A\n\n> 話すこと\n\n本文。\n";
    const deck = run(withNote, settings({ density: "sparse" }));
    expect(deck.slides[0].notes).toContain("話すこと");
    expect(deck.slides[0].notes).toContain("本文。");
  });
});

describe("CFG-60 原文を発表者ノートに残す", () => {
  const doc = "## A\n\n本文の段落。\n\n- 箇条書き\n";
  const sparse = (keepOriginalText: boolean): PptxSettings => ({
    ...settings({ density: "sparse" }),
    notes: { keepOriginalText, llmSummary: false },
  });

  it("test_既定は残す（スライドから外れた段落がノートに入る）", () => {
    const config = sparse(true);
    const deck = splitForDensity(splitDeck(doc), config, slideMetrics(config));
    expect(deck.slides[0].notes).toContain("本文の段落。");
  });

  it("test_切ると残らない（書き出したスライドから消える）", () => {
    const config = sparse(false);
    const deck = splitForDensity(splitDeck(doc), config, slideMetrics(config));
    expect(deck.slides[0].blocks.map((b) => b.kind)).toEqual(["bullet"]);
    expect(deck.slides[0].notes).toBe("");
  });

  it("test_切っても、元から書いてある引用のノートは消さない", () => {
    const config = sparse(false);
    const withNote = "## A\n\n> 話すこと\n\n本文。\n";
    const deck = splitForDensity(
      splitDeck(withNote),
      config,
      slideMetrics(config),
    );
    expect(deck.slides[0].notes).toBe("話すこと");
  });

  it("test_標準では関わらない（そもそも段落を外さない）", () => {
    const config: PptxSettings = {
      ...settings({ density: "normal" }),
      notes: { keepOriginalText: false, llmSummary: false },
    };
    const deck = splitForDensity(splitDeck(doc), config, slideMetrics(config));
    expect(deck.slides[0].blocks).toHaveLength(2);
  });
});

describe("触らないもの", () => {
  it("test_扉と表紙はそのまま", () => {
    const deck = run("# 題\n\n副題\n\n# 扉\n\n## A\n\nあ\n");
    expect(deck.title).toBe("題");
    expect(deck.subtitle).toBe("副題");
    expect(deck.slides[0].kind).toBe("section");
  });

  it("test_画像と発表者ノートは最初の枚に残す", () => {
    const doc = `## A\n\n![](a.png)\n\n> 話すこと\n\n${Array.from(
      { length: 9 },
      (_, i) => `- 項目${i}`,
    ).join("\n")}\n`;
    const deck = run(doc, settings({ maxBulletItems: 6 }));
    expect(deck.slides[0].images).toHaveLength(1);
    expect(deck.slides[0].notes).toBe("話すこと");
    expect(deck.slides[1].images).toEqual([]);
    expect(deck.slides[1].notes).toBe("");
  });
});

// デッキの組み立て（分ける → 図を絵に → 量で割る）は App / 設定画面 / プレビューの
// 3 か所に同じ 3 行があった（19-3）。順序が 1 か所に固定される
describe("buildDeck", () => {
  it("test_splitDeck_diagramsAsImages_splitForDensity_を同じ順で通す", () => {
    const text = "# 題\n\n## 一\n\n- a\n\n```mermaid\ngraph TD; A-->B\n```\n";
    const settings: PptxSettings = DEFAULT_PPTX_SETTINGS;
    const metrics = slideMetrics(settings);
    const built = buildDeck(text, settings, metrics);
    expect(built.slides.length).toBeGreaterThan(0);
    // 図は絵として置かれる（描ける前提）: 画像の url が `mermaid:` で始まる
    expect(JSON.stringify(built)).toContain('"url":"mermaid:');
    // 描けない図はコードのまま
    const asCode = buildDeck(text, settings, metrics, () => false);
    expect(JSON.stringify(asCode)).not.toContain('"url":"mermaid:');
    expect(JSON.stringify(asCode)).toContain('"language":"mermaid"');
  });
});
