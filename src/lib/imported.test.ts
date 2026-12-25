// 取り込んだ文字を Markdown に整える（TASKS 4-6 / F-1）。
// 判断の物差しは「間違えたときにどちらが困るか」。迷ったら残す。

import { describe, expect, test } from "vitest";
import { importTitle, importFilter, toMarkdown } from "./imported";

describe("toMarkdown", () => {
  test("ページの頭が見出しらしければ `##` にする", () => {
    // 資料は 1 ページ = 1 枚のことが多く、先頭行が題である
    const md = toMarkdown(["背景と目的\nここから本文が始まります。"], "資料");
    expect(md).toContain("# 資料");
    expect(md).toContain("## 背景と目的");
    expect(md).toContain("ここから本文が始まります。");
  });

  test("折り返された行を 1 つの段落に戻す（和文は詰めて繋ぐ）", () => {
    // PDF は幅で折り返すので、途中の行は端まで伸び、最後の行だけ短い
    // 1 行目は見出しの長さ（30 字）を超えるので本文として扱われる
    const page = [
      "これは長い段落の一行目で、ページの右端いっぱいまで文字が伸びている行です",
      "そして二行目もページの右端いっぱいまで文字が伸びているところの行です",
      "最後の行。",
    ].join("\n");
    const md = toMarkdown([page]);
    expect(md).toContain(
      "これは長い段落の一行目で、ページの右端いっぱいまで文字が伸びている行ですそして二行目もページの右端いっぱいまで文字が伸びているところの行です最後の行。",
    );
  });

  test("欧文は空白で繋ぐ", () => {
    const page = [
      "This is a long paragraph that reaches the right edge of",
      "the page and continues here.",
    ].join("\n");
    expect(toMarkdown([page])).toContain("edge of the page");
  });

  test("行頭記号は箇条書きにする", () => {
    const md = toMarkdown(["・一つ目\n・二つ目"]);
    expect(md).toContain("- 一つ目\n- 二つ目");
  });

  test("ページ番号だけの行は落とす", () => {
    const md = toMarkdown(["本文です。\n- 3 -"]);
    expect(md).not.toContain("- 3 -");
    expect(md).toContain("本文です。");
  });

  test("**迷ったら残す**（年や見出し番号は消さない）", () => {
    expect(toMarkdown(["2026\n本文です。"])).toContain("2026");
  });

  test("test_数字だけの行は_ページの順に進む番号だけを落とす（33-10）", () => {
    const page = (n: number, body = "本文です。") =>
      `題 ${n}\n${body}\n${n + 2}`;
    const md = toMarkdown([
      page(1),
      page(2, "85\n1/3\nP5\n中の行です。"),
      page(3),
    ]);
    for (const number of ["3", "4", "5"]) {
      expect(md.split("\n")).not.toContain(number);
    }
    // 途中の数字は中身（得点・割合・記号）
    for (const kept of ["85", "1/3", "P5"]) expect(md).toContain(kept);
  });

  test("test_番号の無いページや書き方の違いがあっても_順に進めば落とす", () => {
    expect(
      toMarkdown([
        "表紙\n資料です。",
        "2 / 5\n二枚目です。",
        "図だけです。",
        "4 / 5\n四枚目です。",
      ]),
    ).not.toMatch(/\d/);
  });

  test("test_1_ページだけなら_数字だけの行も残す（番号と決められない）", () => {
    expect(toMarkdown(["満足度\n85"])).toContain("85");
    expect(toMarkdown(["12ページ\n本文です。"])).toContain("12ページ");
  });

  test("test_端の数字でも_ページと一緒に進まなければ残す", () => {
    const md = toMarkdown(["東です。\n85", "西です。\n40", "南です。\n62"]);
    for (const kept of ["85", "40", "62"]) expect(md).toContain(kept);
  });

  test("test_マイナスの数を箇条書きにしない（33-11）", () => {
    const md = toMarkdown([
      "気温の記録です。\n-5℃ まで下がりました。\n-項目\n– 二つ目",
    ]);
    expect(md).toContain("\n-5°C まで下がりました。");
    expect(md).toContain("- 項目\n- 二つ目");
  });

  test("ページごとに区切って繋ぐ", () => {
    const md = toMarkdown(["一枚目の題\n本文です。", "二枚目の題\n本文です。"]);
    expect(md).toContain("## 一枚目の題");
    expect(md).toContain("## 二枚目の題");
  });

  test("中身が無ければ空（題名だけのノートを作らせない）", () => {
    expect(toMarkdown([], "資料")).toBe("");
    expect(toMarkdown(["", "  "], "資料")).toBe("");
  });

  test("制御文字（改ページなど）は落とす", () => {
    expect(toMarkdown(["本文です。\f"])).not.toContain("\f");
  });
});

describe("読み込んだファイルの題名", () => {
  test("test_読める形式の拡張子は落とす_大小は問わない", () => {
    // 絵の拡張子が残って「写真.png」というノートになっていた（15-14）
    expect(importTitle("写真.png")).toBe("写真");
    expect(importTitle("写真.JPEG")).toBe("写真");
    expect(importTitle("資料.pptx")).toBe("資料");
    expect(importTitle("報告.PDF")).toBe("報告");
  });

  test("test_知らない拡張子はそのまま_空なら「資料」", () => {
    expect(importTitle("メモ.txt")).toBe("メモ.txt");
    expect(importTitle("")).toBe("資料");
  });
});

describe("読み込みの窓の絞り込み（要望 2026-09-13）", () => {
  test("test_形式ごとに拡張子を絞る", () => {
    expect(importFilter("pdf")).toEqual({ name: "PDF", extensions: ["pdf"] });
    expect(importFilter("pptx")).toEqual({
      name: "PowerPoint",
      extensions: ["pptx"],
    });
    // 絵は読み取りに回す（ADR-0041）。HEIC と TIFF も受ける
    expect(importFilter("image").extensions).toEqual([
      "png",
      "jpg",
      "jpeg",
      "heic",
      "tiff",
      "tif",
    ]);
  });
});
