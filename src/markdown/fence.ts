// コードの囲み（``` / ~~~）の中かどうかを、行を上から順に渡して答える（31-5）。
//
// やること・タグ・リンク・見出しの走査が、行頭の ``` を数えるだけの粗い規則を各自で
// 持っていた。`- ```js` のようにリスト項目の頭で始めると開きを見落とし、閉じを開きと
// 取り違えて、**以降が全部コード扱い**になった。1 行の ```` ```x``` ```` や、長さの違う
// 囲みの入れ子でも同じ。
//
// 規則は CommonMark の、行だけで決められるところ。Rust の `fence.rs` と同じで、共有の
// 見本 fixtures/fence-cases.json が両側を見張る（見本は画面のパーサとも突き合わせる）。
// 開きの字下げは深さを問わない（字下げのコードは既定でコードにしない = ADR-0033）。

export type FenceLine = "text" | "fence" | "code";

type Open = {
  mark: string;
  length: number;
  /// 囲みが入っている引用の深さ。引用が終わったら囲みも終わる
  quotes: number;
  /// リスト項目の頭で開いたときの中身の桁。字下げがここより戻ったら終わる（0 は項目の外）
  content: number;
};

/// 行を順に渡すと、囲みの外（text）・囲みの行（fence）・中（code）を返す
export function fenceTracker(): (line: string) => FenceLine {
  let open: Open | null = null;
  return (line) => {
    if (open) {
      const { depth, rest } = stripQuotes(line, open.quotes);
      const left =
        depth < open.quotes ||
        (open.content > 0 &&
          rest.trim() !== "" &&
          indentWidth(rest) < open.content);
      if (!left) {
        if (!closes(open, rest)) return "code";
        open = null;
        return "fence";
      }
      open = null;
    }
    open = openingOf(line);
    return open ? "fence" : "text";
  };
}

/// 閉じは**同じ字で同じ長さ以上**、後ろは空白だけ
function closes(open: Open, rest: string): boolean {
  const run = fenceRun(rest.trimStart());
  return (
    run !== null &&
    run.mark === open.mark &&
    run.length >= open.length &&
    run.info.trim() === ""
  );
}

const LIST_MARK_RE = /^(?:[-*+]|\d{1,9}[.)])[ \t]/;

/// その行が囲みの開きなら、その姿。引用の `>` とリストの印は外して見る
function openingOf(line: string): Open | null {
  const quoted = stripQuotes(line, Number.POSITIVE_INFINITY);
  let rest = quoted.rest;
  let content = 0;
  for (;;) {
    const trimmed = rest.trimStart();
    const mark = LIST_MARK_RE.exec(trimmed)?.[0];
    if (mark === undefined) break;
    content += indentWidth(rest) + mark.length;
    rest = trimmed.slice(mark.length);
  }
  const run = fenceRun(rest.trimStart());
  // バッククォートの囲みの説明にバッククォートは書けない（```` ```x``` ```` は 1 行のコード）
  if (!run || (run.mark === "`" && run.info.includes("`"))) return null;
  return { mark: run.mark, length: run.length, quotes: quoted.depth, content };
}

function fenceRun(
  text: string,
): { mark: string; length: number; info: string } | null {
  const run = /^(?:`{3,}|~{3,})/.exec(text)?.[0];
  return run
    ? { mark: run[0], length: run.length, info: text.slice(run.length) }
    : null;
}

/// 行頭の引用の印を limit 個まで外す
function stripQuotes(
  line: string,
  limit: number,
): { depth: number; rest: string } {
  let rest = line;
  let depth = 0;
  while (depth < limit) {
    const found = /^[ \t]*> ?/.exec(rest)?.[0];
    if (found === undefined) break;
    rest = rest.slice(found.length);
    depth += 1;
  }
  return { depth, rest };
}

/// 行頭の空白の幅（タブは 4 桁）
function indentWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    if (char === " ") width += 1;
    else if (char === "\t") width += 4;
    else break;
  }
  return width;
}
