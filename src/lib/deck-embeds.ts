// スライドに割る前に、行まるごとの埋め込み `![[名前]]` を中身に置き換える
// （33-8 / ADR-0058）。HTML と Word は 1 つの箱として組むが、スライドには箱が無いので、
// 書いた場所に本文としてそのまま流し込む。
//
// - 展開は 1 段だけ（中の埋め込みは字のまま。HTML と同じ）
// - 埋め込んだノートの `# 題` は、表紙や扉ではなく**枚の題**にする
// - 閉じ忘れたコードや数式は、親の続きを飲み込まないように閉じる（34-1）
// - 脚注の名前が親とぶつかったら、空いている番号に替える（32-7 と同じく混ぜない）

import { bodyText } from "../markdown/front-matter";
import { closeDangling, verbatimLines } from "./container-lines";
import { DEFINITION_RE } from "./footnotes";

const EMBED_RE = /^([ \t]*)!\[\[([^\]|]+)\]\][ \t]*$/;
const FOOTNOTE_RE = /\[\^([^\]\s]+)\]/g;

export function withEmbeds(
  text: string,
  embeds: ReadonlyMap<string, string>,
  splitLevel: number,
): string {
  if (embeds.size === 0 || !text.includes("![[")) return text;
  const verbatim = verbatimLines(text);
  const labels = new Set([...text.matchAll(FOOTNOTE_RE)].map((m) => m[1]));
  return text
    .split("\n")
    .flatMap((line, index) => {
      const found = verbatim.has(index) ? null : EMBED_RE.exec(line);
      const body = found && embeds.get(found[2].trim());
      if (!found || typeof body !== "string") return [line];
      // 前後の段落とくっつかないように空行で挟む。リストの中なら字下げも合わせる
      const inner = embeddedLines(
        closeDangling(bodyText(body)),
        splitLevel,
        labels,
      );
      return ["", ...inner.map((one) => (one ? found[1] + one : one)), ""];
    })
    .join("\n");
}

/// 埋め込む本文の行。`labels` は使われている脚注の名前（ここで足す）
function embeddedLines(
  text: string,
  splitLevel: number,
  labels: Set<string>,
): string[] {
  const lines = text.split("\n");
  const verbatim = verbatimLines(text);
  const mark = "#".repeat(splitLevel);
  const renamed = new Map<string, string>();
  lines.forEach((line, index) => {
    const label = verbatim.has(index) ? null : DEFINITION_RE.exec(line)?.[1];
    if (!label || renamed.has(label)) return;
    let name = label;
    for (let n = 1; labels.has(name); n++) name = String(n);
    labels.add(name);
    renamed.set(label, name);
  });
  return lines.map((line, index) => {
    if (verbatim.has(index)) return line;
    // 下線の見出し 1（`題\n===`）は `#` の形にしてから深さを揃える
    if (/^ {0,3}=+[ \t]*$/.test(line) && lines[index - 1]?.trim()) return "";
    const underlined =
      line.trim() !== "" && /^ {0,3}=+[ \t]*$/.test(lines[index + 1] ?? "");
    const heading = underlined ? `# ${line.trim()}` : line;
    return heading
      .replace(
        /^( {0,3})(#{1,6})(?=[ \t]|$)/,
        (_, lead: string, own: string) =>
          lead + (own.length < splitLevel ? mark : own),
      )
      .replace(FOOTNOTE_RE, (whole, label: string) => {
        const name = renamed.get(label);
        return name === undefined ? whole : `[^${name}]`;
      });
  });
}
