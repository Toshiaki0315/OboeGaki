// 対になっている装飾の記号（`**` `::` `~~` など）を字面から見つける（32-11 / 32-12）。
//
// 本文の装飾は構文木が決める（editor 層）。ここは**構文木の無い所** — 見出しから
// 題名を作る・選んだ範囲の記号を付け外しする — のための、同じ規則の字面版。
// 記号をただの字の並びとして消すと、`std::vector` が「stdvector」になった。

export type Mark = { from: number; to: number };

const ASCII_WORD = /[A-Za-z0-9_]/;
const BLANK_LINE = /\n[ \t]*\n/;
const CODE_SPAN = /(?<!`)(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g;

/// 記号の位置。`*` は並びの長さで分ける（1 = 斜体、2 = 太字、3 = 両方）。英単語に
/// 食い込む `::` `__`、`\` で逃がした記号、コードの中は記号ではない
function marksIn(text: string, marker: string): Mark[] {
  const code =
    marker === "`"
      ? []
      : Array.from(text.matchAll(CODE_SPAN), (match) => ({
          from: match.index,
          to: match.index + match[0].length,
        }));
  const found: Mark[] = [];
  const isStar = marker[0] === "*";
  for (let at = 0; at < text.length; at++) {
    if (!text.startsWith(isStar ? "*" : marker, at)) continue;
    const from = at;
    let to = from + marker.length;
    if (isStar) {
      to = from;
      while (text[to] === "*") to++;
    }
    at = to - 1;
    if (isStar && to - from !== marker.length && to - from !== 3) continue;
    if (text[from - 1] === "\\") continue;
    if (code.some((span) => span.from <= from && from < span.to)) continue;
    const inWord =
      ASCII_WORD.test(text[from - 1] ?? "") && ASCII_WORD.test(text[to] ?? "");
    if (inWord && (marker === "::" || marker === "__")) continue;
    found.push({ from, to });
  }
  return found;
}

/// 対になっている記号。開き = 直後が空白でない、閉じ = 直前が空白でない（T4）
export function pairedMarks(
  text: string,
  marker: string,
): { open: Mark; close: Mark }[] {
  const pairs: { open: Mark; close: Mark }[] = [];
  let open: Mark | null = null;
  for (const mark of marksIn(text, marker)) {
    // 空行をまたぐ対は無い（段落の切れ目で装飾は終わる）
    if (open && BLANK_LINE.test(text.slice(open.to, mark.from))) open = null;
    if (open && mark.from > open.to && /\S/.test(text[mark.from - 1])) {
      pairs.push({ open, close: mark });
      open = null;
    } else if (/\S/.test(text[mark.to] ?? "")) {
      open = mark;
    }
  }
  return pairs;
}

/// 対になっている記号だけを落とす（中身は残す）
export function stripMarks(text: string, marker: string): string {
  let result = "";
  let from = 0;
  for (const { open, close } of pairedMarks(text, marker)) {
    result += text.slice(from, open.from);
    result += text.slice(open.from + marker.length, close.from);
    from = close.from + marker.length;
  }
  return result + text.slice(from);
}
