// 書き出しの `*` `~~` `::` を、画面と同じ緩和した規則で対にする（ADR-0072）。
//
// markdown-it の規則は CommonMark 厳密なので、`**「強調」**です` のように日本語の
// 約物に接した印を対にせず、`**` を字のまま出していた。画面では太字に見えている
// ので、書き出して初めて気づく。
//
// 開き・閉じの判断は画面と同じ relaxedFlanking（T4。規則の置き場は 1 か所）。
// 対にするところは markdown-it の balance_pairs に任せる — **長さごとに別の印の番号**を
// 渡せば「長さが完全に一致する、いちばん近い開き」と対になり、Lezer と同じ結果に
// なる。`_` は CommonMark 厳密のまま、組み込みの規則に任せる。

import type MarkdownIt from "markdown-it";
import { asciiWord } from "../editor/extended-inline";
import { relaxedFlanking } from "../editor/relaxed-emphasis";

type Md = InstanceType<typeof MarkdownIt>;
type InlineRule = Parameters<Md["inline"]["ruler"]["before"]>[2];
type StateInline = Parameters<InlineRule>[0];

type Part = { type: string; tag: string; markup: string };
const EM: Part = { type: "em", tag: "em", markup: "*" };
const STRONG: Part = { type: "strong", tag: "strong", markup: "**" };
const STRIKE: Part = { type: "s", tag: "s", markup: "~~" };
const MARK: Part = { type: "mark", tag: "mark", markup: "::" };

/// 対になる印。ここに無い長さ（`****` `~` など）はただの字。`marker` は
/// markdown-it が対を探すときの番号で、組み込みの印（文字コード）と重ならなければよい
const RUNS = new Map<string, { marker: number; parts: Part[] }>([
  ["*", { marker: 0x10001, parts: [EM] }],
  ["**", { marker: 0x10002, parts: [STRONG] }],
  ["***", { marker: 0x10003, parts: [EM, STRONG] }],
  ["~~", { marker: 0x10004, parts: [STRIKE] }],
  ["::", { marker: 0x10005, parts: [MARK] }],
]);
const PARTS_BY_MARKER = new Map(
  [...RUNS.values()].map(({ marker, parts }) => [marker, parts]),
);

const scanRun: InlineRule = (state, silent) => {
  const { src, pos, posMax } = state;
  const char = src[pos];
  if (silent || (char !== "*" && char !== "~" && char !== ":")) return false;
  let end = pos + 1;
  while (end < posMax && src[end] === char) end++;
  const run = RUNS.get(src.slice(pos, end));
  const before = pos > 0 ? src[pos - 1] : "";
  const after = end < posMax ? src[end] : "";
  const { canOpen, canClose } = relaxedFlanking(before, after);
  // 識別子の `std::vector` は印ではない（画面と同じ）
  const inWord = char === ":" && asciiWord(before) && asciiWord(after);
  state.pos = end;
  if (!run || inWord || (!canOpen && !canClose)) {
    state.pending += src.slice(pos, end);
    return true;
  }
  // 対になるまでは字。`***` は 2 つに分けておき、対になったら入れ子のタグに変える
  for (const part of run.parts) state.push("text", "", 0).content = part.markup;
  state.delimiters.push({
    marker: run.marker,
    length: 0, // CommonMark の「3 の倍数」の決まりを効かせない
    token: state.tokens.length - run.parts.length,
    end: -1,
    open: canOpen,
    close: canClose,
  });
  return true;
};

/// 対になった印の字を、開きと閉じのタグに変える
function resolvePairs(
  state: StateInline,
  delimiters: StateInline["delimiters"],
): void {
  for (const open of delimiters) {
    const parts = PARTS_BY_MARKER.get(open.marker);
    if (!parts || open.end < 0) continue;
    const close = delimiters[open.end];
    parts.forEach((part, index) => {
      // 閉じは開きの逆順（`<em><strong>…</strong></em>`）
      const last = close.token + parts.length - 1 - index;
      for (const [at, nesting, suffix] of [
        [open.token + index, 1, "open"],
        [last, -1, "close"],
      ] as const) {
        const token = state.tokens[at];
        token.type = `${part.type}_${suffix}`;
        token.tag = part.tag;
        token.nesting = nesting;
        token.markup = part.markup;
        token.content = "";
      }
    });
  }
}

export function relaxedDelimiters(md: Md): void {
  md.inline.ruler.before("emphasis", "oboegaki_relaxed_run", scanRun);
  md.inline.ruler2.after("balance_pairs", "oboegaki_relaxed_pairs", (state) => {
    resolvePairs(state, state.delimiters);
    for (const meta of state.tokens_meta) {
      if (meta?.delimiters) resolvePairs(state, meta.delimiters);
    }
    return true;
  });
}
