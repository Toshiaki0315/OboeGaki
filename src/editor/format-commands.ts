// テキスト変換コマンド（spec §5.4）。参照実装 editor/commands.py の移植。
//
// Cmd+B などのトグルとリンク挿入。判断は純関数で、テキストと選択範囲から
// Replacement を返すだけ。トグルは「既に囲まれていれば外す」という分岐が
// 本体なので、GUI 越しではなくここで網羅的に検査する。

import type { EditorState, StateCommand } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { colonContainers } from "../markdown/containers";
import { pairedMarks, stripMarks } from "../markdown/inline-marks";
import { codeLineTest, fenceLineRanges } from "./code-lines";
import { inlineSegments, type Segment } from "./inline-segments";
import { listBlockAround } from "./input-assist";
import { renumberList, settleIndent } from "./list-depth";
import {
  ATX_HEADING_RE as HEADING_RE,
  BULLET_ITEM_RE as UNORDERED_RE,
  LIST_HEAD_RE as BULLET_RE,
  LIST_TASK_RE as TASK_RE,
  ORDERED_ITEM_RE as ORDERED_RE,
} from "../markdown/syntax";

/// `[start, end)` を `text` で置き換え、そのあと `[selectStart, selectEnd)` を選ぶ。
export type Replacement = {
  start: number;
  end: number;
  text: string;
  selectStart: number;
  selectEnd: number;
};

/// `at` の直前・直後に続く `*` の数
function starsBefore(text: string, at: number): number {
  let count = 0;
  while (text[at - count - 1] === "*") count += 1;
  return count;
}
function starsAfter(text: string, at: number): number {
  let count = 0;
  while (text[at + count] === "*") count += 1;
  return count;
}

/// 斜体（`*`）を外そうとしているが、そこにあるのは太字の `**` だけか。`**` の内側の
/// 1 本を斜体の記号と取り違えると、太字が外れて斜体になる（31-10）。`***` は両方
function isStrongOnly(marker: string, before: number, after: number): boolean {
  return marker === "*" && Math.min(before, after) === 2;
}

/// `text` の両端の記号が**ひとつの対**か。`**a** と **b**` の両端は別々の太字の
/// もので、外すと `a** と **b` に崩れる（32-12）
function isOnePair(text: string, marker: string): boolean {
  const pairs = pairedMarks(text, marker);
  if (pairs.length === 0) return true; // 空白で始まるなど。書いたとおりに外す
  const [{ open, close }] = pairs;
  return open.from === 0 && close.to === text.length;
}

/// 選択範囲を `marker` で囲む。既に囲まれていれば外す。
/// 「外す」が無いと、間違えて押したときに戻す手段が Cmd+Z しかなくなる。
/// 中に同じ記号の対があれば落としてから囲む（同じ記号は入れ子にできない。32-12）
export function toggleWrap(
  text: string,
  start: number,
  end: number,
  marker: string,
): Replacement {
  const width = marker.length;

  if (start === end) {
    // 選択が無いときは記号だけ置いて、間にキャレットを入れる
    return {
      start,
      end: start,
      text: marker + marker,
      selectStart: start + width,
      selectEnd: start + width,
    };
  }

  const around = text.slice(start - width, end + width);
  if (
    isWrappedOutside(text, start, end, marker) &&
    !isOnePair(around, marker)
  ) {
    return wrapped(around, start - width, marker);
  }
  return (
    unwrap(text, start, end, marker) ??
    wrapped(text.slice(start, end), start, marker)
  );
}

/// 選択のすぐ外側に記号があるか（`**強調**` の `強調` だけを選んだ状態）
function isWrappedOutside(
  text: string,
  start: number,
  end: number,
  marker: string,
): boolean {
  const width = marker.length;
  return (
    text.slice(Math.max(0, start - width), start) === marker &&
    text.slice(end, end + width) === marker &&
    !isStrongOnly(marker, starsBefore(text, start), starsAfter(text, end))
  );
}

/// 選択を囲んでいる記号を外す。囲まれていなければ null
function unwrap(
  text: string,
  start: number,
  end: number,
  marker: string,
): Replacement | null {
  const width = marker.length;
  const selected = text.slice(start, end);

  // マーカーが選択の外側にある（`**強調**` の `強調` だけを選んだ状態）
  if (
    isWrappedOutside(text, start, end, marker) &&
    isOnePair(text.slice(start - width, end + width), marker)
  ) {
    return {
      start: start - width,
      end: end + width,
      text: selected,
      selectStart: start - width,
      selectEnd: end - width,
    };
  }

  // マーカーが選択の内側にある（`**強調**` ごと選んだ状態）
  if (
    selected.length >= width * 2 &&
    selected.startsWith(marker) &&
    selected.endsWith(marker) &&
    !isStrongOnly(
      marker,
      starsAfter(selected, 0),
      starsBefore(selected, selected.length),
    ) &&
    isOnePair(selected, marker)
  ) {
    const inner = selected.slice(width, selected.length - width);
    return {
      start,
      end,
      text: inner,
      selectStart: start,
      selectEnd: start + inner.length,
    };
  }
  return null;
}

/// `start` から始まる `text` を、中の同じ記号を落として囲む。中身を選んだままにする
function wrapped(text: string, start: number, marker: string): Replacement {
  const inner = stripMarks(text, marker);
  const selectStart = start + marker.length;
  return {
    start,
    end: start + text.length,
    text: `${marker}${inner}${marker}`,
    selectStart,
    selectEnd: selectStart + inner.length,
  };
}

/// 選択文字を `[選択](url)` にする（spec §5.4 の Cmd+K）。
/// URL が空なら `()` の中にキャレットを置く。URL があればリンク全体の後ろへ。
export function insertLink(
  text: string,
  start: number,
  end: number,
  url = "",
): Replacement {
  const label = text.slice(start, end);
  const body = `[${label}](${url})`;
  const caret = start + (url ? body.length : label.length + 3);
  return { start, end, text: body, selectStart: caret, selectEnd: caret };
}

// 3 文字までの字下げは見出しの一部（CommonMark）。字下げを見ずに先頭へ `#`
// を足すと `#   # 題` になっていた（棚卸し 2026-09-17）
const HEADING_INDENT_RE = /^ {0,3}/;
const MAX_HEADING_LEVEL = 6;

/// 見出しレベルを増減する（spec §5.4 の Cmd+Ctrl+↑/↓）。
/// delta が正なら `#` が増えて見出しが深くなる。段落は delta > 0 で
/// 見出しになり、H1 でさらに上げると段落へ戻る。変化しないときは null。
export function shiftHeading(line: string, delta: number): string | null {
  const { indent, current, body } = headingParts(line);
  const level = current + delta;
  if (level === current || level < 0 || level > MAX_HEADING_LEVEL) return null;
  if (level === 0) return `${indent}${body}`;
  return `${indent}${"#".repeat(level)} ${body}`;
}

/// 行を字下げ・見出しの深さ・本文に分ける（見出しでなければ深さ 0）
function headingParts(line: string): {
  indent: string;
  current: number;
  body: string;
} {
  const heading = HEADING_RE.exec(line);
  if (heading) {
    return {
      indent: heading[1],
      current: heading[2].length,
      body: line.slice(heading[0].length),
    };
  }
  const indent = HEADING_INDENT_RE.exec(line)?.[0] ?? "";
  return { indent, current: 0, body: line.slice(indent.length) };
}

/// 行頭の引用の印（入れ子もまとめて）
const QUOTE_HEAD_RE = /^(?: {0,3}> ?)+/;

/// 行の種類。呼び出し側が構文木から判定して渡す
export type LineContext = "list" | "heading" | "code" | "paragraph";

/// チェックボックスを切り替える（spec §5.4 の Cmd+Shift+T）。
/// タスクなら往復、リスト項目なら付与、ただの行はリスト化して付与。
/// 見出しとコードは変えない（事故防止）。引用の中では、引用の印のあとを見る
/// （32-12。`- [ ] > - [ ] a` になっていた）
export function toggleCheckbox(
  line: string,
  context: LineContext,
): string | null {
  const quote = QUOTE_HEAD_RE.exec(line)?.[0];
  if (quote) {
    const inner = toggleCheckbox(line.slice(quote.length), context);
    return inner === null ? null : quote + inner;
  }
  const task = TASK_RE.exec(line);
  if (task) {
    const state = task[2] === " " ? "x" : " ";
    return `${task[1]}[${state}] ${line.slice(task[0].length)}`;
  }
  const bullet = BULLET_RE.exec(line);
  if (bullet) {
    return `${bullet[1]}[ ] ${line.slice(bullet[0].length)}`;
  }
  if (context === "heading" || context === "code") return null;
  return `- [ ] ${line}`;
}

/// 片側の記号だけを含む範囲を、中身だけに縮める。続けて押すと選択は「最初の中身から
/// 最後の中身まで」なので、端の段落では閉じ（か開き）の記号だけが入っている
function withoutHalfPair(
  text: string,
  { from, to }: Segment,
  marker: string,
): Segment {
  const unit = marker[0] === "*" ? "*" : marker;
  const width = unit.length;
  const marks = (at: number) => text.slice(at, at + width) === unit;
  let tail = 0;
  while (
    from + tail + width < to &&
    marks(from - tail - width) &&
    marks(to - tail - width)
  ) {
    tail += width;
  }
  let head = 0;
  while (head + width < to - from && marks(from + head) && marks(to + head)) {
    head += width;
  }
  return { from: from + head, to: to - tail };
}

/// 段落・項目・見出し・セルごとに付け外しする（34-6）。行のトグルと同じ約束で、
/// 全部付いていれば外し、一部だけなら残りを揃える
function toggleEach(
  text: string,
  parts: readonly Segment[],
  marker: string,
): Replacement[] {
  const segments = parts.map((part) => withoutHalfPair(text, part, marker));
  const removed = segments.map(({ from, to }) =>
    unwrap(text, from, to, marker),
  );
  const removing = removed.every((entry) => entry !== null);
  return segments.map(({ from, to }, index) => {
    const off = removed[index];
    if (off && removing) return off;
    if (!off) return toggleWrap(text, from, to, marker);
    const same = text.slice(from, to);
    return {
      start: from,
      end: to,
      text: same,
      selectStart: from,
      selectEnd: to,
    };
  });
}

/// 前から順の置き換えを 1 つの変更にまとめ、最初の中身から最後の中身までを選ぶ
function joined(replacements: readonly Replacement[]) {
  let shift = 0;
  let anchor = 0;
  let head = 0;
  const changes = replacements.map((entry, index) => {
    if (index === 0) anchor = entry.selectStart;
    head = entry.selectEnd + shift;
    shift += entry.text.length - (entry.end - entry.start);
    return { from: entry.start, to: entry.end, insert: entry.text };
  });
  return { changes, selection: { anchor, head } };
}

function wrapCommand(marker: string): StateCommand {
  return ({ state, dispatch }) => {
    const { from, to } = state.selection.main;
    const text = state.doc.toString();
    const segments = from < to ? inlineSegments(state, from, to) : [];
    const { changes, selection } = joined(
      segments.length
        ? toggleEach(text, segments, marker)
        : [toggleWrap(text, from, to, marker)],
    );
    dispatch(
      state.update({
        changes,
        selection,
        userEvent: "input",
        scrollIntoView: true,
      }),
    );
    return true;
  };
}

const linkCommand: StateCommand = ({ state, dispatch }) => {
  const range = state.selection.main;
  const replacement = insertLink(state.doc.toString(), range.from, range.to);
  dispatch(
    state.update({
      changes: {
        from: replacement.start,
        to: replacement.end,
        insert: replacement.text,
      },
      selection: { anchor: replacement.selectStart },
      userEvent: "input",
      scrollIntoView: true,
    }),
  );
  return true;
};

/// カーソル行の種類を構文木から判定する（toggleCheckbox の事故防止用）。
function lineContextAt(
  state: Parameters<StateCommand>[0]["state"],
  pos: number,
): LineContext {
  const tree = syntaxTree(state);
  for (
    let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(
      pos,
      1,
    );
    node;
    node = node.parent
  ) {
    if (node.name === "FencedCode" || node.name === "CodeBlock") return "code";
    if (/^ATXHeading|^SetextHeading/.test(node.name)) return "heading";
    if (node.name === "ListItem") return "list";
  }
  return "paragraph";
}

function lineCommand(
  transform: (line: string, context: LineContext) => string | null,
): StateCommand {
  return ({ state, dispatch }) => {
    const line = state.doc.lineAt(state.selection.main.head);
    const next = transform(line.text, lineContextAt(state, line.from));
    if (next === null) return false;
    const column = state.selection.main.head - line.from;
    // 行頭のマーカー分の増減にキャレットを追従させる（行の範囲に丸める）
    const delta = next.length - line.text.length;
    const anchor =
      line.from + Math.max(0, Math.min(next.length, column + delta));
    dispatch(
      state.update({
        changes: { from: line.from, to: line.to, insert: next },
        selection: { anchor },
        userEvent: "input",
        scrollIntoView: true,
      }),
    );
    return true;
  };
}

// ------------------------------------------------- 行単位のトグル（B-1）
//
// 複数行を選んで押すのが普通なので、行の並びを受けて並びを返す。
// 3 つに共通の約束（参照実装 TestLineTogglesShareRules と同じ）:
// - 全部付いていれば外す。一部だけなら揃える
// - 行数を変えない。字下げは保つ

const TOOLBAR_MAX_HEADING_LEVEL = 3;
const INDENT_RE = /^[ \t]*/;
const QUOTE_RE = /^> ?/;

/// 段落 → H1 → H2 → H3 → 段落 と一周させる。行き止まりを作らない —
/// 手で打った H4 以下は段落へ戻す。
export function cycleHeading(line: string): string {
  const { indent, current, body } = headingParts(line);
  const level = current < TOOLBAR_MAX_HEADING_LEVEL ? current + 1 : 0;
  return level ? `${indent}${"#".repeat(level)} ${body}` : `${indent}${body}`;
}

/// リスト記号を外した行と、その行の字下げ。チェックボックスは記号の
/// 一部として扱わない（`[ ] 買う` が残るのが正しい）。
function withoutListMarker(line: string): [string, string] {
  const indent = INDENT_RE.exec(line)?.[0] ?? "";
  for (const pattern of [ORDERED_RE, UNORDERED_RE]) {
    const found = pattern.exec(line);
    if (found) return [line.slice(found[0].length), indent];
  }
  return [line.slice(indent.length), indent];
}

/// 空行は触らない（`- ` だけの行は役に立たない）。ただし空行しか
/// 無いときは付ける — 「これから書く」という意思なので。
function toggleList(lines: readonly string[], numbered: boolean): string[] {
  const wanted = numbered ? ORDERED_RE : UNORDERED_RE;
  let targets = lines
    .map((line, index) => (line.trim() ? index : -1))
    .filter((index) => index >= 0);
  if (targets.length === 0) targets = lines.map((_, index) => index);
  const removing = targets.every((index) => wanted.test(lines[index]));

  const result = [...lines];
  let number = 0;
  for (const index of targets) {
    const [stripped, indent] = withoutListMarker(lines[index]);
    if (removing) {
      result[index] = stripped;
      continue;
    }
    number += 1;
    const marker = numbered ? `${number}. ` : "- ";
    result[index] = `${indent}${marker}${stripped.replace(/^\s+/, "")}`;
  }
  return result;
}

export function toggleBullet(lines: readonly string[]): string[] {
  return toggleList(lines, false);
}

export function toggleOrdered(lines: readonly string[]): string[] {
  return toggleList(lines, true);
}

/// 引用にする / 外す。空行も引用にする（抜けると引用が途切れる）が、
/// 付いているかの判定には空行を入れない。入れ子は作らない。
export function toggleQuote(lines: readonly string[]): string[] {
  const targets = lines.filter((line) => line.trim());
  const judged = targets.length > 0 ? targets : [...lines];
  if (judged.every((line) => QUOTE_RE.test(line))) {
    return lines.map((line) => line.replace(QUOTE_RE, ""));
  }
  return lines.map((line) =>
    QUOTE_RE.test(line) ? line : line ? `> ${line}` : "> ",
  );
}

/// 書き換える行の範囲（`first`〜`last`）と新しい字面。`before` と `after` は、
/// 選んだ行（`lines`）に合わせて整える前後の行
type LinesEdit = {
  state: EditorState;
  first: number;
  last: number;
  before: readonly string[];
  lines: readonly string[];
  after: readonly string[];
};

/// 箇条書きの印を付けたあと、リスト全体の字下げと番号を整える（ADR-0066 / 34-7）。
/// `- ` を `1. ` に変えると本文の桁が 1 つ増えるので、そのままでは子が書き出しで
/// 平らになる。**選んでいない子も**付いてこさせる
function settleList(edit: LinesEdit): LinesEdit {
  const { state, lines } = edit;
  if (!lines.some((line) => BULLET_RE.test(line))) return edit; // 外した
  const [first] = listBlockAround(state, edit.first);
  const [, last] = listBlockAround(state, edit.last);
  const texts = (from: number, to: number) =>
    Array.from(
      { length: Math.max(0, to - from + 1) },
      (_, index) => state.doc.line(from + index).text,
    );
  const head = edit.first - first;
  const settled = settleIndent(
    renumberList(
      settleIndent([
        ...texts(first, edit.first - 1),
        ...lines,
        ...texts(edit.last + 1, last),
      ]),
    ),
  );
  return {
    state,
    first,
    last,
    before: settled.slice(0, head),
    lines: settled.slice(head, head + lines.length),
    after: settled.slice(head + lines.length),
  };
}

/// 選択行の並びをまとめて書き換える StateCommand を作る。
function linesCommand(
  transform: (lines: readonly string[]) => readonly string[],
  finish: (edit: LinesEdit) => LinesEdit = (edit) => edit,
): StateCommand {
  return ({ state, dispatch }) => {
    const { from, to } = state.selection.main;
    const first = state.doc.lineAt(from);
    // 行を末尾の改行込みで選ぶと `to` は次の行頭に来る。そこで止めないと
    // 選んでいない行まで巻き込む（棚卸し 2026-09-17）
    const endsAtLineStart = to > from && state.doc.lineAt(to).from === to;
    const last = state.doc.lineAt(endsAtLineStart ? to - 1 : to);
    const lines: string[] = [];
    for (let n = first.number; n <= last.number; n++) {
      lines.push(state.doc.line(n).text);
    }
    const next = transform(lines);
    if (next.join("\n") === lines.join("\n")) return false;
    const edit = finish({
      state,
      first: first.number,
      last: last.number,
      before: [],
      lines: next,
      after: [],
    });
    const lead = edit.before.map((line) => `${line}\n`).join("");
    const insert = edit.lines.join("\n");
    const start = state.doc.line(edit.first).from;
    dispatch(
      state.update({
        changes: {
          from: start,
          to: state.doc.line(edit.last).to,
          insert:
            lead + insert + edit.after.map((line) => `\n${line}`).join(""),
        },
        // 触った行の並びを選び直す（続けて別のトグルを押せる）
        selection: {
          anchor: start + lead.length,
          head: start + lead.length + insert.length,
        },
        userEvent: "input",
        scrollIntoView: true,
      }),
    );
    return true;
  };
}

/// 選んだ行を寄せの囲み（`:::center` / `:::right`）で包む・外す（ADR-0069 の
/// 決定 5 / 23-1）。
///
/// - 同じ寄せの中（区切りの行を含む）なら外す。別の寄せの中なら種類を替える
/// - `:::note` などの中や、囲みにまたがる選択では何もしない（入れ子を作らない。
///   決定 3）
/// - コードの**途中**には差し込まない（フェンスごと包むのはよい）
///
/// 囲みの見つけ方は画面と同じ（markdown/containers の 1 本 + フェンスの行を飛ばす）
function alignCommand(kind: "center" | "right"): StateCommand {
  return ({ state, dispatch }) => {
    const { from, to } = state.selection.main;
    const endsAtLineStart = to > from && state.doc.lineAt(to).from === to;
    const first = state.doc.lineAt(from);
    const last = state.doc.lineAt(endsAtLineStart ? to - 1 : to);
    const top = first.number - 1; // 0 始まり
    const bottom = last.number - 1;
    const containers = colonContainers(
      state.doc.iterLines(),
      codeLineTest(state),
    );
    const around = containers.find(
      (entry) => entry.open <= top && bottom <= entry.close,
    );
    if (around) {
      if (around.kind !== "center" && around.kind !== "right") return false;
      const open = state.doc.line(around.open + 1);
      const close = state.doc.line(around.close + 1);
      // 1 行の形（`<p align="center">題</p>`。23-2）は行ごと書き直す。中身を残す
      if (around.inline) {
        const content = open.text.slice(around.inline.from, around.inline.to);
        const head = around.kind === kind ? "" : `:::${kind}\n`;
        const insert =
          around.kind === kind ? content : `${head}${content}\n:::`;
        dispatch(
          state.update({
            changes: { from: open.from, to: open.to, insert },
            selection: {
              anchor: open.from + head.length,
              head: open.from + head.length + content.length,
            },
            userEvent: "input",
            scrollIntoView: true,
          }),
        );
        return true;
      }
      if (around.kind !== kind) {
        // 向きを替える。寄せの HTML（`<div align="center">` … `</div>`）も `:::` の
        // 区切りに書き直す — 開きだけ替えると閉じの `</div>` が残って囲みが
        // 壊れた（レビュー 2026-09-29）。書く形は `:::` だけ（ADR-0069 の決定 6）
        dispatch(
          state.update({
            changes: [
              { from: open.from, to: open.to, insert: `:::${kind}` },
              { from: close.from, to: close.to, insert: ":::" },
            ],
            userEvent: "input",
          }),
        );
        return true;
      }
      // 外す: 開きと閉じの行を改行ごと消し、中身を選び直す
      const changes = state.changes([
        { from: open.from, to: Math.min(open.to + 1, state.doc.length) },
        { from: Math.max(close.from - 1, open.to), to: close.to },
      ]);
      const bodyFrom = changes.mapPos(open.to + 1, 1);
      const bodyTo = changes.mapPos(close.from - 1, -1);
      dispatch(
        state.update({
          changes,
          selection: {
            anchor: Math.min(bodyFrom, bodyTo),
            head: Math.max(bodyFrom, bodyTo),
          },
          userEvent: "input",
          scrollIntoView: true,
        }),
      );
      return true;
    }
    // 別の囲みにかかる選択は包まない（包むと入れ子になる）
    if (
      containers.some((entry) => entry.open <= bottom && top <= entry.close)
    ) {
      return false;
    }
    // フェンスの途中（開きの行より後ろ・閉じの行より前）には差し込まない
    for (const [open, close] of fenceLineRanges(state)) {
      if ((open < top && top <= close) || (open <= bottom && bottom < close)) {
        return false;
      }
    }
    const head = `:::${kind}\n`;
    dispatch(
      state.update({
        changes: [
          { from: first.from, insert: head },
          { from: last.to, insert: "\n:::" },
        ],
        // 包んだ中身を選び直す（続けて別の書式を押せる）
        selection: {
          anchor: first.from + head.length,
          head: last.to + head.length,
        },
        userEvent: "input",
        scrollIntoView: true,
      }),
    );
    return true;
  };
}

/// 書式の種類。**入口はショートカット・メニュー・ツールバーの 3 つあるが、
/// 変換は 1 つ**（参照実装 ui/format_toolbar.py の言）。ここが台帳。
export const FORMAT_KINDS = [
  "strong",
  "emphasis",
  "strike",
  "code",
  "highlight",
  "heading",
  "bullet",
  "ordered",
  "checkbox",
  "quote",
  "center",
  "right",
  "link",
] as const;

export type FormatKind = (typeof FORMAT_KINDS)[number];

export const FORMAT_COMMANDS: Record<FormatKind, StateCommand> = {
  strong: wrapCommand("**"),
  emphasis: wrapCommand("*"),
  strike: wrapCommand("~~"),
  code: wrapCommand("`"),
  highlight: wrapCommand("::"),
  // 見出しは循環（段落 → H1 → H2 → H3 → 段落）。押すたびに 1 段深くなる
  heading: linesCommand((lines) => lines.map(cycleHeading)),
  bullet: linesCommand(toggleBullet, settleList),
  ordered: linesCommand(toggleOrdered, settleList),
  checkbox: lineCommand(toggleCheckbox),
  quote: linesCommand(toggleQuote),
  center: alignCommand("center"),
  right: alignCommand("right"),
  link: linkCommand,
};

/// 割り当てているショートカット。**登録できる形で持つ**（`Mod-b`）。
/// 見せる形（`⌘B`）に直すのは format-toolbar の仕事 — 2 通りの書き方を
/// 台帳に置くと、片方だけ直したときに食い違う（参照実装で踏んだ）。
export const FORMAT_KEYS: Partial<Record<FormatKind, string>> = {
  strong: "Mod-b",
  emphasis: "Mod-i",
  strike: "Mod-Shift-x",
  code: "Mod-e",
  highlight: "Mod-Shift-h",
  checkbox: "Mod-Shift-t",
  link: "Mod-k",
};

/// spec §5.4 の書式ショートカット。**台帳から作る**（登録漏れが起きない）。
export const formatKeymap = keymap.of([
  ...Object.entries(FORMAT_KEYS).map(([kind, key]) => ({
    key,
    run: FORMAT_COMMANDS[kind as FormatKind],
  })),
  // 見出しの上げ下げだけはツールバーに出さない（循環のボタンで足りる）
  { key: "Mod-Ctrl-ArrowDown", run: lineCommand((l) => shiftHeading(l, 1)) },
  { key: "Mod-Ctrl-ArrowUp", run: lineCommand((l) => shiftHeading(l, -1)) },
]);
