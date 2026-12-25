// `*` の flanking 緩和(hitofude R4 相当)。スパイク #1 の成果の TS 移植。
//
// 参照実装（hitofude/core/inline_scanner.py)の規則:
//   - `*` は「開き = 直後が空白でない」「閉じ = 直前が空白でない」に緩める
//   - `_` は CommonMark 厳密のまま（snake_case を守る）→ 組み込みに任せる
//   - デリミタ列は長さ完全一致（1/2/3）でのみ対になる。4 個以上は対にしない
//
// Lezer 内部の強調サイズ処理は非公開デリミタ型との同一性判定に紐付いていて
// 再利用できないが、長さごとに別のデリミタ型を割り当てれば、汎用の
// ペアリングが「完全一致長 + 直近の開きを閉じる」= 参照実装と同じ結果を出す。
// 検証: spikes/01-flanking/（参照実装オラクルと fixtures 段落 113/113 一致）

import type { DelimiterType, MarkdownConfig } from "@lezer/markdown";
import { tags } from "@lezer/highlight";

const delimForLength: readonly (DelimiterType | null)[] = [
  null,
  { resolve: "Emphasis", mark: "EmphasisMark" }, // *em*
  { resolve: "StrongEmphasis", mark: "EmphasisMark" }, // **strong**
  { resolve: "StrongEm", mark: "EmphasisMark" }, // ***strong em***
];

const ASTERISK = 42;

/// 緩和の本体（T4）。CommonMark の句読点の条件を外し、空白だけを見る。
/// `before` と `after` は印の列の前後の 1 字（端なら空）。`~~` `::` と、書き出しの
/// markdown-it（lib/relaxed-delimiters）も同じ規則で対にする
export function relaxedFlanking(
  before: string,
  after: string,
): { canOpen: boolean; canClose: boolean } {
  return {
    canOpen: after !== "" && !/\s/.test(after),
    canClose: before !== "" && !/\s/.test(before),
  };
}

export const relaxedAsterisk: MarkdownConfig = {
  // `***` は太字と斜体の両方（参照実装の STRONG_EM）。StrongEmphasis に寄せていたので、
  // 画面と PowerPoint だけ太字になっていた（34-11）
  defineNodes: [
    {
      name: "StrongEm",
      style: { "StrongEm/...": [tags.strong, tags.emphasis] },
    },
  ],
  parseInline: [
    {
      name: "RelaxedAsteriskEmphasis",
      before: "Emphasis",
      parse(cx, next, pos) {
        if (next !== ASTERISK) return -1;
        let end = pos + 1;
        while (end < cx.end && cx.char(end) === ASTERISK) end++;
        const length = end - pos;
        // 参照実装は完全一致長でしか対にしないので、4 個以上はただの文字
        if (length > 3) return end;
        const { canOpen, canClose } = relaxedFlanking(
          pos > cx.offset ? cx.slice(pos - 1, pos) : "",
          end < cx.end ? cx.slice(end, end + 1) : "",
        );
        if (!canOpen && !canClose) return end; // 消費だけして装飾にしない
        return cx.addDelimiter(
          delimForLength[length]!,
          pos,
          end,
          canOpen,
          canClose,
        );
      },
    },
  ],
};
