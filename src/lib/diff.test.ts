import { describe, expect, test, vi } from "vitest";
import { diffLines, foldSame } from "./diff";

// 履歴の差分（ADR-0054）。行単位の LCS。語単位の強調はしない
describe("diffLines", () => {
  test("test_足した行と消した行と同じ行を並べる", () => {
    expect(diffLines("a\nb\nc", "a\nx\nc\nd")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "add", text: "x" },
      { kind: "same", text: "c" },
      { kind: "add", text: "d" },
    ]);
  });
  test("test_同じ本文なら全部 same_空からは全部 add", () => {
    expect(diffLines("a\nb", "a\nb").every((l) => l.kind === "same")).toBe(
      true,
    );
    expect(diffLines("", "a\nb")).toEqual([
      { kind: "add", text: "a" },
      { kind: "add", text: "b" },
    ]);
  });
  test("test_末尾の改行は行として数えない", () => {
    expect(diffLines("a\n", "a\n")).toEqual([{ kind: "same", text: "a" }]);
  });

  // 行数の積の表を作っていて、2 万行で 2.4 秒・1.6GB かかった（32-13）
  describe("長いノート（32-13）", () => {
    const numbered = (count: number, name: string) =>
      Array.from({ length: count }, (_, i) => `${name} ${i}`);
    const sides = (rows: ReturnType<typeof diffLines>) => ({
      before: rows.filter((r) => r.kind !== "add").map((r) => r.text),
      after: rows.filter((r) => r.kind !== "del").map((r) => r.text),
    });

    test("test_2_万行の離れた_2_か所の変更でも_変わった行だけを挙げる", () => {
      const before = numbered(20_000, "行");
      const after = [...before];
      after[10] = "変えた";
      after.splice(19_000, 1);
      const rows = diffLines(before.join("\n"), after.join("\n"));
      expect(rows.filter((r) => r.kind !== "same")).toEqual([
        { kind: "del", text: "行 10" },
        { kind: "add", text: "変えた" },
        { kind: "del", text: "行 19000" },
      ]);
    });

    test("test_表は行数の積では作らない", () => {
      const made = vi.spyOn(globalThis, "Uint32Array");
      const before = numbered(20_000, "行");
      // 目印になる行が無い（全部が 2 回ずつ出る）いちばん悪い形
      const after = numbered(10_000, "別").flatMap((line) => [line, "行 1"]);
      diffLines([...before, ...before].join("\n"), after.join("\n"));
      const cells = made.mock.calls.map((args: unknown[]) => Number(args[0]));
      made.mockRestore();
      expect(Math.max(0, ...cells)).toBeLessThanOrEqual(5_000_000);
    });

    test("test_全部が違っても_両方の本文を組み直せる", () => {
      const before = numbered(6_000, "行").flatMap((line) => [line, ""]);
      const after = numbered(6_000, "別").flatMap((line) => [line, "", "行 7"]);
      const rows = diffLines(before.join("\n") + "\n", after.join("\n"));
      expect(sides(rows)).toEqual({ before, after });
    });
  });
});

describe("foldSame", () => {
  test("test_同じ行の長い並びは前後 3 行を残して畳む", () => {
    const lines = [
      ...Array.from({ length: 10 }, (_, i) => ({
        kind: "same" as const,
        text: `s${i}`,
      })),
      { kind: "add" as const, text: "x" },
    ];
    const folded = foldSame(lines, 3);
    expect(folded[0]).toEqual({ kind: "skip", count: 7 });
    expect(
      folded.slice(1, 4).map((l) => (l.kind === "same" ? l.text : "")),
    ).toEqual(["s7", "s8", "s9"]);
    expect(folded[4]).toEqual({ kind: "add", text: "x" });
  });
  test("test_短い並びは畳まない_変化が無ければ全部畳んで 1 つの skip", () => {
    const short = [
      { kind: "same" as const, text: "a" },
      { kind: "add" as const, text: "b" },
      { kind: "same" as const, text: "c" },
    ];
    expect(foldSame(short, 3)).toEqual(short);
    const none = Array.from({ length: 5 }, (_, i) => ({
      kind: "same" as const,
      text: `${i}`,
    }));
    expect(foldSame(none, 3)).toEqual([{ kind: "skip", count: 5 }]);
  });
});
