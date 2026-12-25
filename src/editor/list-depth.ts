// リストの項目の深さ（Tab / Shift+Tab と、空の項目の Enter）。ADR-0066。
//
// **画面で入れ子に見えるものは、書き出しでも入れ子にする**（33-3）。CommonMark では、
// 子の項目は親の本文が始まる桁（`- ` なら 2、`1. ` なら 3、`10. ` なら 4）まで下げないと
// 入れ子にならない。以前は 1 段を空白 2 つに決めていたので、番号の下は画面だけ
// 入れ子に見え、HTML・Word・PowerPoint では平らに並んだ。
//
// ここは行の配列だけを相手にする（EditorState を知らない）。

import { BULLET_ITEM_RE, ORDERED_PARTS_RE } from "../markdown/syntax";
import { indentWidth } from "../markdown/indent";

/// 親が決まらないときの字下げ 1 段
const INDENT = "  ";
const LEADING_SPACE_RE = /^[ \t]*/;

type Item = {
  /// 行頭の空白そのもの（タブを保つ）と、その幅
  lead: string;
  width: number;
  /// 印と後ろの空白の幅。`width + offset` が本文の始まる桁 = 子の字下げ
  offset: number;
};

function itemOf(line: string): Item | null {
  const head = (ORDERED_PARTS_RE.exec(line) ?? BULLET_ITEM_RE.exec(line))?.[0];
  if (head === undefined) return null;
  const lead = LEADING_SPACE_RE.exec(line)?.[0] ?? "";
  const marker = head.slice(lead.length).trimEnd().length;
  const gap = indentWidth(head.slice(lead.length + marker));
  // 本文が空・空白が 5 つ以上なら、本文は印の 1 つ後ろから（CommonMark）
  const empty = !line.slice(head.length).trim();
  return {
    lead,
    width: indentWidth(lead),
    offset: marker + (empty || gap > 4 ? 1 : gap),
  };
}

/// 子の項目の字下げ（親の字下げは字面のまま残す）
function childLead(parent: Item): string {
  return parent.lead + " ".repeat(parent.offset);
}

/// `index` の行より上の項目を近い順に。空行と、項目に続く字下げした行は飛ばし、
/// 字下げの無い地の文で切る
function* itemsAbove(lines: readonly string[], index: number) {
  for (let at = index - 1; at >= 0; at--) {
    const line = lines[at];
    const item = itemOf(line);
    if (item) yield item;
    else if (line.trim() && !/^[ \t]/.test(line)) return;
  }
}

/// 1 段深くしたときの字下げ
export function deeperLead(lines: readonly string[], index: number): string {
  const item = itemOf(lines[index]);
  if (!item) return "";
  // 親の下に先に下げた項目があれば、その桁に揃える
  let sibling: Item | null = null;
  for (const above of itemsAbove(lines, index)) {
    if (above.width > item.width) {
      if (!sibling || above.width < sibling.width) sibling = above;
      continue;
    }
    const lead = childLead(above);
    const width = indentWidth(lead);
    if (sibling && sibling.width >= width) return sibling.lead;
    if (width > item.width) return lead;
    break;
  }
  return INDENT + item.lead; // 親が無い・もう子になっている
}

/// 1 段浅くしたときの字下げ。これ以上浅くならないなら null
export function shallowerLead(
  lines: readonly string[],
  index: number,
): string | null {
  const item = itemOf(lines[index]);
  if (!item || item.width === 0) return null;
  for (const above of itemsAbove(lines, index)) {
    if (above.width >= item.width) continue;
    const lead = childLead(above);
    // 子の桁より深く下げてあるなら、まず子の桁へ。タブは 1 つで 1 段
    const over = item.width > indentWidth(lead) && !item.lead.includes("\t");
    return over ? lead : above.lead;
  }
  if (item.lead.startsWith("\t")) return item.lead.slice(1);
  return item.lead.startsWith(INDENT) ? item.lead.slice(INDENT.length) : null;
}

/// 画面では入れ子に見えるのに桁が足りない項目を、親の本文の桁まで下げ直す。
/// 前の版で空白 2 つにした入れ子と、番号の振り直しで親の桁が増えたとき
/// （`9.` → `10.`）に要る。1 字だけのずれは意図が分からないので触らない。
/// `shifted` は字下げを変えた行。その子は 1 字のずれや下げすぎでも子のままにする
export function settleIndent(
  lines: readonly string[],
  shifted: ReadonlySet<number> = new Set(),
): string[] {
  type Level = Item & { was: number; from: string; moved: boolean };
  const stack: Level[] = [];
  return lines.map((line, index) => {
    const item = itemOf(line);
    if (!item) return line;
    while (stack.length && stack[stack.length - 1].was > item.width) {
      stack.pop();
    }
    const sibling =
      stack[stack.length - 1]?.was === item.width ? stack.pop() : undefined;
    const parent = stack[stack.length - 1];
    let lead = item.lead;
    if (sibling) {
      if (sibling.lead !== sibling.from) lead = sibling.lead;
    } else if (parent) {
      const child = childLead(parent);
      const column = indentWidth(child);
      const slack = parent.moved ? 1 : INDENT.length;
      const short = item.width < column && item.width - parent.was >= slack;
      // 親の本文の桁から 4 つ以上深いと、項目ではなく段落の続きと読まれる
      if (short || (parent.moved && item.width >= column + 4)) lead = child;
    }
    stack.push({
      ...item,
      lead,
      width: indentWidth(lead),
      was: item.width,
      from: item.lead,
      moved: lead !== item.lead || shifted.has(index),
    });
    return lead + line.slice(item.lead.length);
  });
}

/// 番号付きの番号を振り直す（ADR-0066。要望 2026-09-17）。
/// `lines` は空行で切れるまでの 1 つのリスト（字下げを変えたあとの字面）。
/// 同じ深さの並びを 1 つの組として数え、入れ子は 1 から、親は続きから。
/// いちばん外の先頭の組だけ元の番号から始める（`3.` で始めたリストを `1.` に
/// 戻さない）。入れ子を 1 から始めるのは見た目だけの話ではない — CommonMark では、
/// 段落の次の行から始まる番号は 1 でないと項目にならない。
/// 点の箇条書きが同じ深さに挟まると、番号の組はそこで切れる（CommonMark でも
/// 別のリスト）。返すのは行番号（lines の添字）ごとの新しい行。変わらない行は同じ字
export function renumberList(lines: readonly string[]): string[] {
  type Level = { width: number; next: number | null }; // null = 点の組
  const stack: Level[] = [];
  let first = true;
  return lines.map((line) => {
    const ordered = ORDERED_PARTS_RE.exec(line);
    if (!ordered && !BULLET_ITEM_RE.test(line)) return line;
    const width = indentWidth(LEADING_SPACE_RE.exec(line)?.[0] ?? "");
    while (stack.length && stack[stack.length - 1].width > width) stack.pop();
    const top = stack[stack.length - 1];
    if (!ordered) {
      if (top && top.width === width) top.next = null;
      else stack.push({ width, next: null });
      return line;
    }
    const [head, indent, digits, delimiter, gap] = ordered;
    let number: number;
    if (top && top.width === width && top.next !== null) {
      number = top.next;
      top.next = number + 1;
    } else {
      number = first && !stack.length ? Number(digits) : 1;
      if (top && top.width === width) top.next = number + 1;
      else stack.push({ width, next: number + 1 });
    }
    first = false;
    if (String(number) === digits) return line;
    return `${indent}${number}${delimiter}${gap}${line.slice(head.length)}`;
  });
}
