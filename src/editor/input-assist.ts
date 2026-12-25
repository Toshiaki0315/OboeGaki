// Enter / Tab の入力補助（spec §5.5）。参照実装 editor/input_handler.py の移植。
//
// 判断は StateCommand（EditorState だけで動く）に閉じ込め、ヘッドレスで
// テストする。入力補助は条件分岐が多く、GUI 越しでは組み合わせを網羅
// できないため（参照実装と同じ方針）。
//
// IME ガード（T5）: キーマップ側で view.composing 中は発火させない。
// 変換中の Enter は候補の確定、Tab は候補選択であって、リスト継続や
// インデントではない。ここは自動テストで再現できないので手動チェック
// （docs/manual_test.md）で担保する。

import type { EditorState, Line, StateCommand } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { insertTab } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";

import {
  BULLET_ITEM_RE as BULLET_RE,
  BULLET_TASK_RE as TASK_RE,
  ORDERED_PARTS_RE as ORDERED_RE,
} from "../markdown/syntax";
import {
  deeperLead,
  renumberList,
  settleIndent,
  shallowerLead,
} from "./list-depth";

const QUOTE_RE = /^[ \t]*>[ \t]?/;
const LEADING_SPACE_RE = /^[ \t]+/;

type MarkerKind = "task" | "ordered" | "bullet" | "quote";
type Marker = { kind: MarkerKind; length: number };

/// 行頭の引用の頭（`> ` の繰り返し）。無ければ空
function quoteHead(line: string): string {
  let head = "";
  let rest = line;
  for (;;) {
    const found = QUOTE_RE.exec(rest);
    if (!found) return head;
    head += found[0];
    rest = rest.slice(found[0].length);
  }
}

/// 行頭のマーカーを判定する。順番が大事: タスクは箇条書きより先に見る。
/// 引用の中のリスト（`> - a`）はリストとして扱い、`length` は引用の頭込み
/// （以前は引用としてしか見えず、Enter で `- ` が落ちた。21-4）
function markerOf(line: string): Marker | null {
  const head = quoteHead(line);
  const rest = line.slice(head.length);
  const task = TASK_RE.exec(rest);
  if (task) return { kind: "task", length: head.length + task[0].length };
  const ordered = ORDERED_RE.exec(rest);
  if (ordered)
    return { kind: "ordered", length: head.length + ordered[0].length };
  const bullet = BULLET_RE.exec(rest);
  if (bullet) return { kind: "bullet", length: head.length + bullet[0].length };
  if (head) return { kind: "quote", length: head.length };
  return null;
}

/// この行を含むコードフェンス。無ければ null。
function fenceAround(state: EditorState, pos: number) {
  for (
    let node: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(
      state,
    ).resolveInner(pos, 1);
    node;
    node = node.parent
  ) {
    if (node.name === "FencedCode") return node;
  }
  return null;
}

/// フェンスの中身の行か（フェンス行そのものは含まない）。
function isFenceBody(
  state: EditorState,
  fence: { from: number; to: number; getChildren: (n: string) => unknown[] },
  line: Line,
): boolean {
  const first = state.doc.lineAt(fence.from);
  if (line.number <= first.number) return false;
  // 閉じフェンスがある（CodeMark が 2 つ）なら最終行はフェンス行
  const closed = fence.getChildren("CodeMark").length >= 2;
  const last = state.doc.lineAt(fence.to);
  if (closed && line.number >= last.number) return false;
  return line.number <= last.number;
}

/// 継続時に次の行へ引き継ぐ接頭辞。引用の中のリストは引用の頭を付け戻す
function continuation(whole: string, marker: Marker): string {
  const head = marker.kind === "quote" ? "" : quoteHead(whole);
  const line = whole.slice(head.length);
  const bare: Marker = {
    kind: marker.kind,
    length: marker.length - head.length,
  };
  return head + continuationOf(line, bare);
}

function continuationOf(line: string, marker: Marker): string {
  switch (marker.kind) {
    case "task": {
      const task = TASK_RE.exec(line);
      // 済んだ項目の次に済んだ項目が来るのはおかしいので必ず未チェック
      return task ? `${task[1]}[ ]${task[2]}` : line.slice(0, marker.length);
    }
    case "ordered": {
      const ordered = ORDERED_RE.exec(line);
      if (!ordered) return line.slice(0, marker.length);
      // 以降の番号は振り直さない（§5.5-3）。ソースの diff を最小にするため
      const number = Number(ordered[2]) + 1;
      return `${ordered[1]}${number}${ordered[3]}${ordered[4]}`;
    }
    default:
      return line.slice(0, marker.length);
  }
}

/// 空の項目を 1 段浅くする（§5.5-2 の 2 段階解除）。
function outdent(state: EditorState, at: Line, marker: Marker): string {
  const line = at.text;
  if (marker.kind === "quote") {
    const stripped = line.replace(QUOTE_RE, "");
    return stripped.trim() ? stripped : stripped.trimEnd();
  }
  // 引用の中のリスト: リストの印だけ外して引用の頭は残す
  const head = quoteHead(line);
  if (head) return head;
  const lead = shallowerLead(linesUpTo(state, at.number), at.number - 1);
  return lead === null ? "" : lead + line.trimStart();
}

/// 文書の先頭から `lineNumber` 行目まで（親の項目を上に探すため）。コードの中の
/// `- ` は項目ではないので、空行に見せる
function linesUpTo(state: EditorState, lineNumber: number): string[] {
  const end = state.doc.line(lineNumber).to;
  const lines = state.sliceDoc(0, end).split("\n");
  syntaxTree(state).iterate({
    to: end,
    enter: (node) => {
      if (node.name !== "FencedCode") return;
      const last = Math.min(state.doc.lineAt(node.to).number, lineNumber);
      for (let n = state.doc.lineAt(node.from).number; n <= last; n++) {
        lines[n - 1] = "";
      }
    },
  });
  return lines;
}

/// Enter: リスト・引用のマーカー継続、空項目の段階的解除、コードの字下げ継承。
export const continueMarkup: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main;
  if (!range.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(range.head);
  const column = range.head - line.from;

  const fence = fenceAround(state, line.from);
  if (fence) {
    // コードは字下げが意味を持つので前の行の字下げを引き継ぐ。
    // それ以外の補助（リスト等）はフェンス内では発火させない
    if (!isFenceBody(state, fence, line)) return false;
    const leading = LEADING_SPACE_RE.exec(line.text);
    if (!leading || column < leading[0].length) return false;
    const insert = `\n${leading[0]}`;
    dispatch(
      state.update({
        changes: { from: range.head, insert },
        selection: { anchor: range.head + insert.length },
        userEvent: "input",
        scrollIntoView: true,
      }),
    );
    return true;
  }

  const marker = markerOf(line.text);
  if (!marker) return false;
  if (column < marker.length) {
    // マーカーの内側にキャレットがある。ここで継承すると壊れた行ができる。
    // ただし引用の頭より後ろ（`> ｜- a` や `> -｜ a`）は引用の行として振る舞い、
    // 引用だけ継続する — 以前は quote と見ていたので `> ` が継続していた（21-5）
    const head = quoteHead(line.text);
    if (marker.kind === "quote" || !head || column < head.length) return false;
    const insert = `\n${head}`;
    dispatch(
      state.update({
        changes: { from: range.head, insert },
        selection: { anchor: range.head + insert.length },
        userEvent: "input",
        scrollIntoView: true,
      }),
    );
    return true;
  }

  if (!line.text.slice(marker.length).trim()) {
    // 空の項目: 改行せず 1 段浅くする
    const text = outdent(state, line, marker);
    dispatch(
      state.update({
        changes: { from: line.from, to: line.to, insert: text },
        selection: { anchor: line.from + text.length },
        userEvent: "input",
        scrollIntoView: true,
      }),
    );
    return true;
  }

  const insert = `\n${continuation(line.text, marker)}`;
  dispatch(
    state.update({
      changes: { from: range.head, insert },
      selection: { anchor: range.head + insert.length },
      userEvent: "input",
      scrollIntoView: true,
    }),
  );
  return true;
};

/// この行を含むリストの範囲（空行・地の文・コードで切る。項目に続く字下げした行は
/// 含める）。行番号の [先頭, 末尾]
export function listBlockAround(
  state: EditorState,
  lineNumber: number,
): [number, number] {
  const isPart = (n: number) => {
    const { text, from } = state.doc.line(n);
    const kind = markerOf(text)?.kind;
    if (kind === "quote" || fenceAround(state, from)) return false;
    return kind !== undefined || /^[ \t]+(?!`{3}|~{3})\S/.test(text);
  };
  let start = lineNumber;
  while (start > 1 && isPart(start - 1)) start--;
  let end = lineNumber;
  while (end < state.doc.lines && isPart(end + 1)) end++;
  return [start, end];
}

/// 書き換えうる行頭の長さ（番号の項目は番号まで、点の項目は字下げだけ）
function headLength(line: string): number {
  return (
    (ORDERED_RE.exec(line) ?? LEADING_SPACE_RE.exec(line))?.[0].length ?? 0
  );
}

/// 選択に掛かるリストの項目（行番号。上から順）。選択が無ければカーソルの行だけ
function pickedItems(state: EditorState): number[] {
  const { from, to } = state.selection.main;
  // 行を末尾の改行込みで選ぶと `to` は次の行頭に来る。その行は選んでいない
  const atLineStart = to > from && state.doc.lineAt(to).from === to;
  const last = state.doc.lineAt(atLineStart ? to - 1 : to).number;
  const items: number[] = [];
  for (let n = state.doc.lineAt(from).number; n <= last; n++) {
    const line = state.doc.line(n);
    // 引用の中のリスト（`> - a`）は `>` の前に空白を足すことになるので、通常の
    // タブ挿入に譲る（引用の入れ子にはならない。再レビュー 2026-09-25 / 21-5）
    if (!markerOf(line.text) || quoteHead(line.text)) continue;
    if (!fenceAround(state, line.from)) items.push(n);
  }
  return items;
}

function indentList(forward: boolean): StateCommand {
  return ({ state, dispatch }) => {
    const items = pickedItems(state);
    if (items.length === 0) return false;
    // 上から順に書き換えていく字面。後の項目は、先に動いた項目を見て深さを決める
    // （入れ子ごと選んで Tab を押すと、形を保って動く。34-12）
    const [, bottom] = listBlockAround(state, items[items.length - 1]);
    const lines = linesUpTo(state, bottom);
    const put = (start: number, next: readonly string[]) =>
      next.forEach((line, offset) => void (lines[start - 1 + offset] = line));
    // 1 つの取り消しで戻るよう、全部同じ transaction に載せる
    const changes: { from: number; to: number; insert: string }[] = [];
    let moved = false;
    for (let index = 0; index < items.length;) {
      // 字下げを変えたあとの字面で、リスト全体の字下げと番号を整える（ADR-0066）
      const [start, end] = listBlockAround(state, items[index]);
      put(start, settleIndent(lines.slice(start - 1, end)));
      const shifted = new Set<number>();
      for (; index < items.length && items[index] <= end; index++) {
        const at = items[index] - 1;
        const lead = forward ? deeperLead(lines, at) : shallowerLead(lines, at);
        if (lead === null) continue; // これ以上浅くならない
        lines[at] = lead + lines[at].trimStart();
        shifted.add(at - (start - 1));
      }
      if (shifted.size === 0) continue;
      moved = true;
      // 振り直しで親の番号の桁が変わると、子の字下げも変わる
      put(
        start,
        settleIndent(renumberList(lines.slice(start - 1, end)), shifted),
      );
      for (let n = start; n <= end; n++) {
        const current = state.doc.line(n);
        const next = lines[n - 1];
        if (next === current.text) continue;
        // 行頭（字下げ + 番号）だけを書き換える。本文はカーソルごと動かさない
        const oldHead = headLength(current.text);
        changes.push({
          from: current.from,
          to: current.from + oldHead,
          insert: next.slice(0, next.length - (current.length - oldHead)),
        });
      }
    }
    if (!moved) return false;
    dispatch(
      state.update({
        changes,
        userEvent: forward ? "input.indent" : "delete.dedent",
      }),
    );
    return true;
  };
}

/// Tab: 選んだリスト項目を 1 段深くする。リスト行以外は通常のタブ挿入に任せる。
export const indentListMore: StateCommand = indentList(true);

/// Shift+Tab: 選んだリスト項目を 1 段浅くする。
export const indentListLess: StateCommand = indentList(false);

/// キーマップ。defaultKeymap より先に並べること（先勝ち）。
export const inputAssist = keymap.of([
  { key: "Enter", run: (view) => !view.composing && continueMarkup(view) },
  { key: "Tab", run: (view) => !view.composing && indentListMore(view) },
  { key: "Tab", run: insertTab },
  { key: "Shift-Tab", run: (view) => !view.composing && indentListLess(view) },
]);
