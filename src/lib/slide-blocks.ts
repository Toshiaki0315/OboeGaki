// スライドに載せる塊（リスト・コード・表・画像）を木から読み取る。
// 枚への割り付けは slides、行内の字は slide-runs が持つ。

import type { SyntaxNode } from "@lezer/common";
import { splitImageAlt } from "../markdown/image-size";
import type { Run } from "../markdown/runs";
import { tableAlign, type TableAlign } from "../markdown/table-align";
import { plainText } from "../markdown/runs";
import { runsOf, slideParser, type SlideSource } from "./slide-runs";
import type { SlideBlock, SlideImage } from "./slides";

export type ListedItem = { node: SyntaxNode; number?: number };

/// リストの項目（この階層だけ）。番号付きなら番号も持つ
export function listItems(text: string, list: SyntaxNode): ListedItem[] {
  // 番号は最初の項目の数字から 1 ずつ（Markdown の決まり。書いた数字には依らない）
  const mark = list.getChild("ListItem")?.getChild("ListMark");
  const first =
    list.name === "OrderedList"
      ? parseInt(mark ? text.slice(mark.from, mark.to) : "1", 10)
      : null;
  return list
    .getChildren("ListItem")
    .map((node, index) =>
      first === null ? { node } : { node, number: first + index },
    );
}

export function fencedCode(text: string, node: SyntaxNode): SlideBlock {
  if (node.name === "CodeBlock") {
    // 字下げのコード。Lezer は 1 行ずつ別の CodeText に分けるので、最初の 1 つだけ
    // 読むと 2 行目以降が黙って消えた（24-4）。行の範囲から字下げ（空白 4 つか
    // タブ 1 つ）を外して読む。空行もそのまま残す
    const start = text.lastIndexOf("\n", node.from - 1) + 1;
    const lines = text
      .slice(start, node.to)
      .replace(/\n+$/, "")
      .split("\n")
      .map((line) => line.replace(/^(?: {1,4}|\t)/, ""));
    return { kind: "code", text: lines.join("\n"), language: "" };
  }
  const info = node.getChild("CodeInfo");
  const body = node.getChild("CodeText");
  return {
    kind: "code",
    text: body ? text.slice(body.from, body.to) : "",
    language: info ? text.slice(info.from, info.to).trim() : "",
  };
}

/// タブの桁（CommonMark と同じく 4 桁ごとに止まる）
const TAB_STOP = 4;

/// 行の頭の `from`〜`to` の桁数（タブは次の止まりまで）
function columnsOf(line: string, from: number, to: number): number {
  let column = 0;
  for (let at = from; at < to; at += 1) {
    column =
      line[at] === "\t" ? column + TAB_STOP - (column % TAB_STOP) : column + 1;
  }
  return column;
}

/// 行の頭から `columns` 桁ぶんの空白とタブを外す。タブが境目をまたぐときは、
/// はみ出た桁を空白で残す（CommonMark と同じ読み方。27-1）
function stripColumns(line: string, columns: number): string {
  let column = 0;
  let at = 0;
  while (at < line.length && column < columns) {
    const char = line[at];
    if (char === " ") {
      column += 1;
    } else if (char === "\t") {
      const next = column + TAB_STOP - (column % TAB_STOP);
      if (next > columns)
        return " ".repeat(next - columns) + line.slice(at + 1);
      column = next;
    } else {
      break;
    }
    at += 1;
  }
  return line.slice(at);
}

/// 項目の中身が始まる桁（印のあとの空白 1〜4 桁まで。5 桁以上なら印 + 1 桁）
function contentColumn(text: string, item: SyntaxNode): number {
  const mark = item.getChild("ListMark");
  const lineStart = text.lastIndexOf("\n", item.from - 1) + 1;
  const line = text.slice(lineStart, text.indexOf("\n", item.from) >>> 0);
  if (!mark) return columnsOf(line, 0, item.from - lineStart);
  const markEnd = mark.to - lineStart;
  const markColumn = columnsOf(line, 0, markEnd);
  let after = markEnd;
  while (line[after] === " " || line[after] === "\t") after += 1;
  const gap = columnsOf(line, 0, after) - markColumn;
  // 印のあとが空（空の項目）か 5 桁以上なら、中身は印 + 1 桁から（残りは字下げのコード）
  return gap === 0 || gap > 4 || after >= line.length
    ? markColumn + 1
    : markColumn + gap;
}

/// リストの項目の中のコード。**行の範囲から読み、どの行からも字下げを桁で外す**
/// （25-1。リストの中では Lezer がコードを 1 行ずつ別の CodeText に分けるので、
/// 最初の 1 つだけ読むと 2 行目から後ろが黙って消えた）。
/// - フェンス: 開きのフェンスの桁まで外す（それより深いぶんはコードの字下げ）
/// - 字下げのコード: 項目の中身の桁 + 4 桁を外す（25-3）
///
/// 字の数ではなく**桁で**数える。タブは 4 桁なので、項目の字下げ（2 桁）より深い
/// タブは、超えたぶんをコードの字下げとして残す（27-1。HTML と同じ）
export function listedCode(text: string, node: SyntaxNode): SlideBlock {
  const block = fencedCode(text, node);
  if (block.kind !== "code") return block;
  const lineStart = text.lastIndexOf("\n", node.from - 1) + 1;
  let from: number;
  let to: number;
  let columns: number;
  if (node.name === "CodeBlock") {
    from = lineStart;
    to = node.to;
    const item = node.parent;
    columns =
      (item?.name === "ListItem" ? contentColumn(text, item) : 0) + TAB_STOP;
  } else {
    const opened = text.indexOf("\n", node.from);
    if (opened < 0 || opened >= node.to) return { ...block, text: "" };
    from = opened + 1;
    // 閉じていれば、閉じのフェンスの行の手前まで
    const marks = node.getChildren("CodeMark");
    to =
      marks.length >= 2
        ? text.lastIndexOf("\n", marks[marks.length - 1].from - 1)
        : node.to;
    if (to < from) return { ...block, text: "" };
    columns = columnsOf(
      text.slice(lineStart, node.from),
      0,
      node.from - lineStart,
    );
  }
  return {
    ...block,
    text: text
      .slice(from, to)
      .replace(/\n+$/, "")
      .split("\n")
      .map((line) => stripColumns(line, columns))
      .join("\n"),
  };
}

/// 画像だけの段落ならその URL。違えば null。
export function imageOnly(text: string, node: SyntaxNode): SlideImage | null {
  const body = text.slice(node.from, node.to).trim();
  const image = node.firstChild;
  if (!image || image.name !== "Image") return null;
  if (text.slice(image.from, image.to).trim() !== body) return null;
  const url = image.getChild("URL");
  if (!url) return null;
  // `![説明](道)` の説明。`|300` の大きさ指定は説明ではない（6-8）
  const marks = image.getChildren("LinkMark");
  const raw = marks.length >= 2 ? text.slice(marks[0].to, marks[1].from) : "";
  return {
    url: text.slice(url.from, url.to),
    alt: splitImageAlt(raw).alt,
  };
}

/// 区切り行（表の直下の TableDelimiter）から列の揃えを読む
export function columnAligns(
  text: string,
  table: SyntaxNode,
): { aligns?: TableAlign[] } {
  const rule = table.getChild("TableDelimiter");
  if (!rule) return {};
  const aligns = cellRanges(text, rule.from, rule.to).map((range) =>
    tableAlign(text.slice(range.from, range.to)),
  );
  return aligns.some((align) => align !== null) ? { aligns } : {};
}

/// 表の行をセルごとの run にする。区切り行（TableDelimiter）は形式の飾りで
/// 中身を持たない。セルの境目は**字面の縦棒**で見る（Lezer は中身の無い
/// セルに TableCell ノードを作らないので、ノードだけ数えると列がずれる。
/// `\|` は区切りにしない = GFM のリテラルなパイプ）
export function tableRows(source: SlideSource, table: SyntaxNode): Run[][][] {
  const { text } = source;
  const rows: Run[][][] = [];
  for (
    let row: SyntaxNode | null = table.firstChild;
    row;
    row = row.nextSibling
  ) {
    if (row.name !== "TableHeader" && row.name !== "TableRow") continue;
    const cells = row.getChildren("TableCell");
    const width = rows[0]?.length;
    rows.push(
      squareTo(
        width,
        cellRanges(text, row.from, row.to).map((range) => {
          const cell = cells.find(
            (found) => found.from >= range.from && found.to <= range.to,
          );
          if (!cell) return [];
          return runsOf(source, cell, true).map((run) => ({
            ...run,
            text: run.text.replace(/\\\|/g, "|"),
          }));
        }),
      ),
    );
  }
  return rows;
}

/// 列数を見出しの行に揃える（GFM: 多い分は切り、足りない分は空のセル）。
/// pptxgenjs は列の数を 1 行目から数えるので、揃えないと tc と gridCol の数が
/// 食い違う XML になる（レビュー 2026-09-24 / 21-3）
function squareTo(width: number | undefined, cells: Run[][]): Run[][] {
  if (width === undefined) return cells;
  if (cells.length > width) return cells.slice(0, width);
  return [...cells, ...Array.from({ length: width - cells.length }, () => [])];
}

/// 行の中のセルの範囲（先頭・末尾の縦棒の外は数えない。`\|` は区切りでない）
function cellRanges(
  text: string,
  from: number,
  to: number,
): { from: number; to: number }[] {
  const line = text.slice(from, to);
  const pipes: number[] = [];
  for (let index = 0; index < line.length; index++) {
    if (line[index] === "|" && line[index - 1] !== "\\") pipes.push(index);
  }
  // 縦棒の無い行も、表のすぐ下に続けば 1 つのセルの行（GFM）
  if (pipes.length === 0) return line.trim() ? [{ from, to }] : [];
  const start = line.search(/\S/);
  const end = line.replace(/\s+$/, "").length;
  const bounds = [...pipes];
  if (pipes[0] !== start) bounds.unshift(start - 1);
  if (pipes[pipes.length - 1] !== end - 1) bounds.push(end);
  const ranges: { from: number; to: number }[] = [];
  for (let index = 0; index + 1 < bounds.length; index++) {
    ranges.push({
      from: from + bounds[index] + 1,
      to: from + bounds[index + 1],
    });
  }
  return ranges;
}

/// 塊の行から、入れ物の頭（引用の `>`・リストの字下げ）を外す。塊の最初の行が
/// 始まる桁までを頭とみなす
function innerLines(
  text: string,
  node: { from: number; to: number },
): string[] {
  const column = node.from - (text.lastIndexOf("\n", node.from - 1) + 1);
  return text
    .slice(node.from, node.to)
    .split("\n")
    .map((line, index) => {
      if (index === 0) return line;
      let at = 0;
      while (at < column && /[ \t>]/.test(line[at] ?? "")) at++;
      return line.slice(at);
    });
}

/// 数式ブロックの元の式（`$$` の行は外す）。PowerPoint に式の形で渡す手が無いので、
/// Word と同じく書いた LaTeX を等幅で置く（33-6）
export function mathSource(text: string, node: SyntaxNode): string {
  // 節は行の頭から始まる（引用の `>` を含む）ので、`$$` の位置から数える
  const from = text.indexOf("$$", node.from);
  const lines = innerLines(text, { from, to: node.to }).slice(1);
  if (lines[lines.length - 1]?.trim() === "$$") lines.pop();
  return lines.join("\n").trim();
}

/// HTML の塊の中身の字（タグは外す）。中身が無ければ空（33-6。以前は塊ごと消えた）
export function htmlRuns(source: SlideSource, node: SyntaxNode): Run[] {
  const text = innerLines(source.text, node)
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
  return text ? inlineRuns(source, text) : [];
}

/// 切り出した Markdown を 1 続きの run にする（HTML の塊・脚注の中身）
export function inlineRuns(source: SlideSource, text: string): Run[] {
  const inner = { ...source, text };
  const runs: Run[] = [];
  const top = slideParser.parse(text).topNode;
  for (let node = top.firstChild; node; node = node.nextSibling) {
    const found =
      node.name === "Paragraph"
        ? runsOf(inner, node)
        : [{ text: noteLines(inner, node).join(" ") }];
    if (plainText(found) === "") continue;
    if (runs.length > 0) runs.push({ text: " " });
    runs.push(...found);
  }
  return runs;
}

/// 塊を発表者ノートの行にする（33-6）。ノートは字だけなので、箇条書きは印ごと、
/// 表は縦棒で区切って残す。以前は段落の字しか拾わず、引用の中の箇条書きとコードが
/// 黙って消えた
export function noteLines(
  source: SlideSource,
  node: SyntaxNode,
  level = 0,
): string[] {
  const { text } = source;
  const inside = (parent: SyntaxNode): string[] => {
    const lines: string[] = [];
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      lines.push(...noteLines(source, child));
    }
    return lines;
  };
  switch (node.name) {
    case "Blockquote":
      return inside(node);
    case "BulletList":
    case "OrderedList":
      return listItems(text, node).flatMap(({ node: item, number }) => {
        const mark = number === undefined ? "-" : `${number}.`;
        const said = plainText(runsOf(source, item));
        const lines = [`${"  ".repeat(level)}${mark} ${said}`];
        for (let child = item.firstChild; child; child = child.nextSibling) {
          if (ITEM_TEXT.has(child.name)) continue;
          lines.push(...noteLines(source, child, level + 1));
        }
        return lines;
      });
    case "FencedCode": {
      const lines = innerLines(text, node).slice(1);
      if (node.getChildren("CodeMark").length >= 2) lines.pop();
      return lines;
    }
    case "CodeBlock":
      return innerLines(text, node);
    case "Table":
      return tableRows(source, node).map((row) =>
        row.map((cell) => plainText(cell).replace(/\n/g, " ")).join(" | "),
      );
    case "MathBlock":
      return mathSource(text, node).split("\n");
    case "HTMLBlock":
      return [plainText(htmlRuns(source, node))].filter(Boolean);
    case "QuoteMark":
    case "HorizontalRule":
    case "CommentBlock":
    case "LinkReference":
      return [];
    default:
      return [plainText(runsOf(source, node))].filter(Boolean);
  }
}

export const LISTS = new Set(["BulletList", "OrderedList"]);
/// 項目の字として拾うもの（ほかの塊は項目のあとに置く）
export const ITEM_TEXT = new Set([
  "ListMark",
  "Paragraph",
  "Task",
  "QuoteMark",
]);
