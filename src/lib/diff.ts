// 履歴の差分（ADR-0054）。行単位の LCS。語単位の強調はしない —
// 日本語は分かち書きが無く文字単位になって読めない。

export type DiffLine = { kind: "same" | "add" | "del"; text: string };
export type DiffRow = DiffLine | { kind: "skip"; count: number };

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  // 末尾の改行は「最後の行の終わり」であって空行ではない
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/// LCS の表の大きさの上限（2,000 行 × 2,000 行）。表は行数の**積**で大きくなるので、
/// これを超える範囲は目印の行で分けてから比べる（32-13。2 万行で 2.4 秒・1.6GB だった）
const MAX_CELLS = 4_000_000;

/// 比べる範囲（`a` の [aFrom, aTo) と `b` の [bFrom, bTo)）
type Range = { aFrom: number; aTo: number; bFrom: number; bTo: number };

/// before → after の行の差分。
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  const out: DiffLine[] = [];
  const same = (from: number, to: number) => {
    for (let i = from; i < to; i++) out.push({ kind: "same", text: a[i] });
  };
  const changed = ({ aFrom, aTo, bFrom, bTo }: Range) => {
    for (let i = aFrom; i < aTo; i++) out.push({ kind: "del", text: a[i] });
    for (let j = bFrom; j < bTo; j++) out.push({ kind: "add", text: b[j] });
  };

  const walk = ({ aFrom, aTo, bFrom, bTo }: Range) => {
    // 前後の同じ部分は比べるまでもない。ふつうの編集はここでほとんど片付く
    let head = 0;
    while (
      aFrom + head < aTo &&
      bFrom + head < bTo &&
      a[aFrom + head] === b[bFrom + head]
    ) {
      head++;
    }
    let tail = 0;
    while (
      aTo - tail > aFrom + head &&
      bTo - tail > bFrom + head &&
      a[aTo - tail - 1] === b[bTo - tail - 1]
    ) {
      tail++;
    }
    const middle = {
      aFrom: aFrom + head,
      aTo: aTo - tail,
      bFrom: bFrom + head,
      bTo: bTo - tail,
    };
    same(aFrom, middle.aFrom);
    const rows = middle.aTo - middle.aFrom;
    const columns = middle.bTo - middle.bFrom;
    if (rows === 0 || columns === 0) {
      changed(middle);
    } else if ((rows + 1) * (columns + 1) <= MAX_CELLS) {
      out.push(...byTable(a, b, middle));
    } else {
      // 目印（両側に 1 回ずつだけ出る行）で分けて、間をそれぞれ比べる。
      // 目印も無ければ、まるごと書き換えたものとして出す
      let from = middle;
      for (const [i, j] of anchors(a, b, middle)) {
        walk({ ...from, aTo: i, bTo: j });
        same(i, i + 1);
        from = { ...middle, aFrom: i + 1, bFrom: j + 1 };
      }
      if (from === middle) changed(middle);
      else walk(from);
    }
    same(middle.aTo, aTo);
  };
  walk({ aFrom: 0, aTo: a.length, bFrom: 0, bTo: b.length });
  return out;
}

/// 範囲の差分を LCS の表で求める
function byTable(
  a: readonly string[],
  b: readonly string[],
  { aFrom, aTo, bFrom, bTo }: Range,
): DiffLine[] {
  const n = aTo - aFrom;
  const m = bTo - bFrom;
  // LCS の長さの表（後ろから）。行数分の Uint32 の帯で持つ
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] =
        a[aFrom + i] === b[bFrom + j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[aFrom + i] === b[bFrom + j]) {
      out.push({ kind: "same", text: a[aFrom + i] });
      i++;
      j++;
    } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
      out.push({ kind: "del", text: a[aFrom + i++] });
    } else {
      out.push({ kind: "add", text: b[bFrom + j++] });
    }
  }
  while (i < n) out.push({ kind: "del", text: a[aFrom + i++] });
  while (j < m) out.push({ kind: "add", text: b[bFrom + j++] });
  return out;
}

/// 範囲の中で両側に 1 回ずつだけ出る行を、順番の揃うものだけ [a の行, b の行] で返す
/// （patience diff と同じ考え方。並びは最長の増加列）
function anchors(
  a: readonly string[],
  b: readonly string[],
  { aFrom, aTo, bFrom, bTo }: Range,
): [number, number][] {
  const once = (lines: readonly string[], from: number, to: number) => {
    const at = new Map<string, number>(); // 2 回以上出た行は -1
    for (let i = from; i < to; i++) at.set(lines[i], at.has(lines[i]) ? -1 : i);
    return at;
  };
  const inB = once(b, bFrom, bTo);
  const pairs: [number, number][] = [];
  for (const [line, i] of once(a, aFrom, aTo)) {
    const j = inB.get(line) ?? -1;
    if (i >= 0 && j >= 0) pairs.push([i, j]);
  }
  pairs.sort((x, y) => x[0] - y[0]);

  // 長さ k+1 の増加列の終わりとして、いちばん小さい b の行を持つ組
  const ends: number[] = [];
  const before = new Array<number>(pairs.length);
  pairs.forEach(([, j], index) => {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (pairs[ends[middle]][1] < j) low = middle + 1;
      else high = middle;
    }
    before[index] = low > 0 ? ends[low - 1] : -1;
    ends[low] = index;
  });
  const chain: [number, number][] = [];
  for (let at = ends[ends.length - 1] ?? -1; at >= 0; at = before[at]) {
    chain.push(pairs[at]);
  }
  return chain.reverse();
}

/// 変わらない行の長い並びを畳む。変化の前後 `context` 行は残し、それより
/// 内側は `skip`（何行畳んだか）にする。変化が無ければ全部 1 つの skip
export function foldSame(lines: readonly DiffLine[], context = 3): DiffRow[] {
  const out: DiffRow[] = [];
  let run: DiffLine[] = [];
  const flush = (atStart: boolean, atEnd: boolean) => {
    if (run.length === 0) return;
    const keepHead = atStart ? 0 : context;
    const keepTail = atEnd ? 0 : context;
    if (run.length <= keepHead + keepTail) {
      out.push(...run);
    } else {
      out.push(...run.slice(0, keepHead));
      out.push({ kind: "skip", count: run.length - keepHead - keepTail });
      out.push(...run.slice(run.length - keepTail));
    }
    run = [];
  };
  let seenChange = false;
  for (const line of lines) {
    if (line.kind === "same") {
      run.push(line);
      continue;
    }
    flush(!seenChange, false);
    seenChange = true;
    out.push(line);
  }
  flush(!seenChange, true);
  return out;
}
