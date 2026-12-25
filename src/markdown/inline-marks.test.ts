// 対になっている記号（`**` `::` など）の見つけ方（32-11 / 32-12）。

import { describe, expect, test } from "vitest";
import { pairedMarks, stripMarks } from "./inline-marks";

describe("stripMarks", () => {
  test("test_対になっている記号だけを落とす", () => {
    expect(stripMarks("**太い** と **もう一つ**", "**")).toBe(
      "太い と もう一つ",
    );
    expect(stripMarks("::目立つ::字", "::")).toBe("目立つ字");
    expect(stripMarks("片方だけ ** の字", "**")).toBe("片方だけ ** の字");
    expect(stripMarks("2**10 の話", "**")).toBe("2**10 の話");
  });

  test("test_英単語に食い込む記号は記号ではない", () => {
    expect(stripMarks("std::vector と std::map", "::")).toBe(
      "std::vector と std::map",
    );
    expect(stripMarks("std::vector の ::要点::", "::")).toBe(
      "std::vector の 要点",
    );
    expect(stripMarks("a__b と c__d", "__")).toBe("a__b と c__d");
  });

  test("test_コードの中と逃がした記号は触らない", () => {
    expect(stripMarks("**a `2**3` b**", "**")).toBe("a `2**3` b");
    expect(stripMarks("\\** と **b**", "**")).toBe("\\** と b");
  });

  test("test_星は長さで太字と斜体を分ける_3_つなら両方", () => {
    expect(stripMarks("**太** *斜*", "*")).toBe("**太** 斜");
    expect(stripMarks("**太** *斜*", "**")).toBe("太 *斜*");
    expect(stripMarks("***両方***", "**")).toBe("*両方*");
    expect(stripMarks("***両方***", "*")).toBe("**両方**");
  });
});

describe("pairedMarks", () => {
  test("test_対の両端の範囲を返す", () => {
    expect(pairedMarks("a **b** c", "**")).toEqual([
      { open: { from: 2, to: 4 }, close: { from: 5, to: 7 } },
    ]);
    expect(pairedMarks("** a **", "**")).toEqual([]); // 空白で始まる
    expect(pairedMarks("**a\n\nb**", "**")).toEqual([]); // 空行をまたぐ
    expect(pairedMarks("**a\nb**", "**")).toHaveLength(1);
  });
});
