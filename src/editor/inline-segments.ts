// 選んだ範囲のうち、字の装飾（`**…**` など）で包める所（34-6）。
//
// 装飾は段落・見出し・表のセルの中でだけ対になる。範囲の両端に記号を置くと、
// 段落や項目をまたいだときに記号が字のまま残り、リストの印まで巻き込んでいた。
// ここは構文木から「中身だけ」の範囲を出す。行頭の印（`#`・`- `・`> `・`[ ]`）、
// 囲みの行（`:::`）、コードや数式は含めない。

import type { EditorState } from "@codemirror/state";
import type { SyntaxNodeRef } from "@lezer/common";
import { frontMatterRange } from "../markdown/front-matter";
import { treeOf } from "./parse-tree";

export type Segment = { from: number; to: number };

/// 段落の行頭に残る印（引用の `> ` と字下げ）
const LINE_LEAD_RE = /^(?:[ \t]*>)*[ \t]*/;
const CONTAINER_LINE_RE = /^:::/;

/// 前後の空白を除いて `[from, to)` に収める。空なら null（`** 甲**` は装飾に
/// ならない — 開きの直後と閉じの直前は空白でない字に限る。T4）
function clip(
  state: EditorState,
  part: Segment,
  from: number,
  to: number,
): Segment | null {
  let start = Math.max(part.from, from);
  const end = Math.min(part.to, to);
  if (start >= end) return null;
  const line = state.doc.lineAt(start);
  if (start === line.from) {
    start += LINE_LEAD_RE.exec(line.text)?.[0].length ?? 0;
  }
  const text = start < end ? state.sliceDoc(start, end) : "";
  if (!text.trim()) return null;
  return {
    from: start + (text.length - text.trimStart().length),
    to: end - (text.length - text.trimEnd().length),
  };
}

/// 見出しの中身（`#` と、setext の下線を除く）
function headingBody(ref: SyntaxNodeRef): Segment {
  const marks = ref.node.getChildren("HeaderMark");
  const opens = marks[0]?.from === ref.from;
  const closing = marks[opens ? 1 : 0];
  return {
    from: opens ? marks[0].to : ref.from,
    to: closing ? closing.from : ref.to,
  };
}

/// 段落の中身を、囲みの行（`:::`）で切り分ける。改行だけでは切らない
function paragraphParts(state: EditorState, from: number, to: number) {
  const parts: Segment[] = [];
  let start = from;
  for (let at = from; at < to;) {
    const line = state.doc.lineAt(at);
    if (at === line.from && CONTAINER_LINE_RE.test(line.text)) {
      parts.push({ from: start, to: line.from });
      start = Math.min(line.to + 1, to);
    }
    at = line.to + 1;
  }
  parts.push({ from: start, to });
  return parts;
}

/// `[from, to)` の中の、字の装飾で包める所（出てくる順）。無ければ空
export function inlineSegments(
  state: EditorState,
  from: number,
  to: number,
): Segment[] {
  const found: Segment[] = [];
  const bodyStart = frontMatterRange(state.doc.toString())?.bodyStart ?? 0;
  const add = (part: Segment) => {
    const segment = clip(state, part, Math.max(from, bodyStart), to);
    if (segment) found.push(segment);
  };
  treeOf(state, to).iterate({
    from,
    to,
    enter(ref) {
      if (/^(?:ATX|Setext)Heading/.test(ref.name)) {
        add(headingBody(ref));
        return false;
      }
      switch (ref.name) {
        case "Task": {
          const marker = ref.node.getChild("TaskMarker");
          add({ from: marker?.to ?? ref.from, to: ref.to });
          return false;
        }
        case "Paragraph":
          paragraphParts(state, ref.from, ref.to).forEach(add);
          return false;
        case "TableCell":
          add(ref);
          return false;
        case "FencedCode":
        case "CodeBlock":
        case "MathBlock":
        case "HTMLBlock":
        case "CommentBlock":
          return false;
      }
    },
  });
  return found;
}
