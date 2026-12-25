// 書き出し前チェック（TASKS 8-5 の見張り / CFG-70）。

import { describe, expect, it } from "vitest";
import { splitDeck } from "./slides";
import { slideMetrics } from "./slide-grid";
import { DEFAULT_PPTX_SETTINGS, type PptxSettings } from "./pptx-settings";
import { overflowingSlides } from "./slide-lint";

const metrics = (patch: Partial<PptxSettings["page"]> = {}) =>
  slideMetrics({
    ...DEFAULT_PPTX_SETTINGS,
    page: { ...DEFAULT_PPTX_SETTINGS.page, ...patch },
  });

describe("overflowingSlides", () => {
  it("test_短い枚は溢れない", () => {
    const deck = splitDeck("# 題\n\n## A\n\n短い本文。\n");
    expect(overflowingSlides(deck, metrics())).toEqual([]);
  });

  it("test_長すぎる本文は溢れる", () => {
    const body = "あ".repeat(2000);
    const deck = splitDeck(`# 題\n\n## A\n\n${body}\n`);
    const found = overflowingSlides(deck, metrics());
    expect(found).toHaveLength(1);
    expect(found[0].title).toBe("A");
  });

  it("test_溢れた枚だけを返す", () => {
    const deck = splitDeck(
      `# 題\n\n## 短い\n\nあ\n\n## 長い\n\n${"い".repeat(2000)}\n`,
    );
    expect(overflowingSlides(deck, metrics()).map((s) => s.title)).toEqual([
      "長い",
    ]);
  });

  it("test_用紙が小さいほど溢れやすい", () => {
    const body = "う".repeat(700);
    const deck = splitDeck(`# 題\n\n## A\n\n${body}\n`);
    const small = metrics({
      preset: "custom",
      customWidthIn: 5,
      customHeightIn: 3.75,
    });
    expect(overflowingSlides(deck, small)).toHaveLength(1);
  });

  it("test_扉は数えない（題だけなので溢れない）", () => {
    const deck = splitDeck("# 題\n\n# 扉\n\n## A\n\nあ\n");
    expect(overflowingSlides(deck, metrics())).toEqual([]);
  });

  // --- 見落としていた溢れ（32-8） ---

  it("test_コードの長い行は_折り返したぶんも数える", () => {
    const line = `const value = ${"argument, ".repeat(40)}end;`;
    const body = Array.from({ length: 6 }, () => line).join("\n");
    const deck = splitDeck(`## A\n\n\`\`\`js\n${body}\n\`\`\`\n`);
    expect(overflowingSlides(deck, metrics())).toHaveLength(1);
  });

  it("test_表の長いセルは_列の幅で折り返したぶんも数える", () => {
    const cell = "説明の文がここに入ります。".repeat(8);
    const row = `| ${cell} | ${cell} | ${cell} | ${cell} |\n`;
    const deck = splitDeck(
      `## A\n\n| a | b | c | d |\n| - | - | - | - |\n${row.repeat(3)}`,
    );
    expect(overflowingSlides(deck, metrics())).toHaveLength(1);
  });

  it("test_言語の札の高さも数える_札を出さない設定なら数えない", () => {
    const sheet = metrics();
    const lines = Math.floor(
      (sheet.bodyH - 0.24) / ((sheet.points.code * 1.2) / 72),
    );
    const code = Array.from({ length: lines }, () => "a").join("\n");
    const deck = splitDeck(`## A\n\n\`\`\`js\n${code}\n\`\`\`\n`);
    expect(overflowingSlides(deck, sheet, true)).toHaveLength(1);
    expect(overflowingSlides(deck, sheet, false)).toEqual([]);
  });

  it("test_置ける高さは_画像に食われたぶんを引いて知らせる", () => {
    const sheet = metrics({ preset: "a4-portrait" });
    const deck = splitDeck(`## A\n\n${"あ".repeat(3000)}\n\n![](a.png)\n`);
    expect(overflowingSlides(deck, sheet)[0].roomIn).toBeLessThan(sheet.bodyH);
  });

  it("test_コードも高さに数える", () => {
    const code = [
      "```",
      ...Array.from({ length: 60 }, () => "let a = 1;"),
      "```",
    ].join("\n");
    const deck = splitDeck(`# 題\n\n## A\n\n${code}\n`);
    expect(overflowingSlides(deck, metrics())).toHaveLength(1);
  });
});
