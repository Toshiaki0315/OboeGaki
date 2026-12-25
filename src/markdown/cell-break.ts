// 表のセルの中の強制改行 `<br>`（ADR-0028）。`<br/>` `<BR />` も同義。
//
// **意味を持つのは表のセルの中だけ** — 本文の `<br>` は字のまま。画面・HTML・Word・
// PowerPoint が同じ綴りを受けるように、ここに 1 つだけ置く。

/// 文字列の頭が改行の印か
export const CELL_BREAK_RE = /^<br\s*\/?>/i;

/// タグ全体が改行の印か（構文木のタグ 1 つを見るとき）
export function isCellBreak(tag: string): boolean {
  return CELL_BREAK_RE.exec(tag)?.[0].length === tag.length;
}
