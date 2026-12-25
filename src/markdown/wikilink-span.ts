// ノートへのリンク `[[名前]]` / `[[名前|表示]]` の範囲の検出（ADR-0011 / ADR-0064）。
// CM6 に依存しない純関数で、エディタの解析（extended-inline）と HTML・Word の
// 書き出しが同じ判定を使う（math-span と同じ作り）。

export type WikiLinkSpan = {
  /// `]]` の次の位置
  end: number;
  /// 読むときに見える字の範囲。別名があれば縦棒の後ろ、無ければ名前
  shown: { from: number; to: number };
};

/// `text[start]` から始まるリンク。リンクでなければ null。
///
/// 名前も表示も行をまたがない（24-3。またぐと、名前と縦棒を隠す範囲が改行を含み、
/// CM6 が投げてノートが開けなくなった。Obsidian も同じ規則）。名前の中は解釈しない
/// （`[[a_b_c]]` の `_` は名前の一部）
export function wikiLinkSpanAt(
  text: string,
  start: number,
): WikiLinkSpan | null {
  if (!text.startsWith("[[", start)) return null;
  const from = start + 2;
  let to = from;
  // 名前の終わりは `]]` か、最初の `|`（そこから先は表示の字）
  let pipe = -1;
  while (to < text.length && text[to] !== "]") {
    if (text[to] === "[" || text[to] === "\n") return null;
    if (text[to] === "|" && pipe < 0) pipe = to;
    to++;
  }
  if (!text.startsWith("]]", to)) return null;
  if (!text.slice(from, pipe < 0 ? to : pipe).trim()) return null; // 名前が無い
  // 表示が空（`[[名前|]]`）なら別名扱いにしない。`名前|` まで隠すと行に何も残らず
  // 押せなくなる（レビュー 2026-09-14）
  const aliased = pipe >= 0 && text.slice(pipe + 1, to).trim() !== "";
  return { end: to + 2, shown: { from: aliased ? pipe + 1 : from, to } };
}
