// 脚注の定義 `[^1]: 中身` を本文から取り出す（スライド用。33-6）。
//
// Lezer は脚注の定義を知らず、`[^1]: 中身` を参照リンクの定義（字の出ない行）か
// ふつうの段落として読む。スライドでは「指した枚の終わりに置く」ので、先に本文から
// 抜いておく。HTML と Word は markdown-it-footnote が同じ形を読む。

/// 脚注の定義の行（名前と 1 行目の中身）
export const DEFINITION_RE = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]*(.*)$/;
/// 段落の続きではない行（見出し・リスト・引用・表・コードの始まり）
const BLOCK_START_RE =
  /^ {0,3}(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|>|\||`{3}|~{3})/;

export type Footnotes = {
  /// 定義の行を空行にした本文（行の数は変えない）
  text: string;
  /// 印の名前 → 中身の Markdown。同じ名前は先の定義が勝つ
  notes: Map<string, string>;
};

/// `verbatim` は字のまま読まれる行（コード・数式ブロックの中）を答える。脚注が
/// 無いノートでは解析を省けるよう、要るときだけ呼ぶ
export function takeFootnotes(
  text: string,
  verbatim: () => ReadonlySet<number>,
): Footnotes {
  const notes = new Map<string, string>();
  if (!text.includes("[^")) return { text, notes };
  const lines = text.split("\n");
  const skip = verbatim();
  for (let at = 0; at < lines.length; at++) {
    const found = skip.has(at) ? null : DEFINITION_RE.exec(lines[at]);
    if (!found) continue;
    const body = [found[2]];
    lines[at] = "";
    // 続き: 同じ段落の行と、空行を挟んでも 4 つ以上字下げした行
    let next = at + 1;
    let blank = false;
    for (; next < lines.length; next++) {
      const line = lines[next];
      const indented = /^(?: {4}|\t)/.test(line);
      if (!line.trim()) blank = true;
      else if (indented) blank = false;
      else if (blank || DEFINITION_RE.test(line) || BLOCK_START_RE.test(line)) {
        break;
      }
      body.push(line.replace(/^(?: {1,4}|\t)/, ""));
      lines[next] = "";
    }
    if (!notes.has(found[1])) notes.set(found[1], body.join("\n").trim());
    at = next - 1;
  }
  return { text: lines.join("\n"), notes };
}
