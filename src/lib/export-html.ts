// Markdown → HTML の書き出し（ADR-0007 の CM6 版）。
// 参照実装 core/html.py と同じく markdown-it 系で組む
// （commonmark + table + strikethrough + 脚注 + タスク）。
// 数式は Temml で MathML にする（ADR-0036）。**画面と同じ文字列**なので、
// 書き出した HTML はフォントも JS も埋めずにどのブラウザでも組める。
// コンテナは対象外。生の HTML は無効（html: false）。
//
// 画像の src は相対パスのまま出す。埋め込み（data URL 化）は vault を
// 知っている呼び出し側の仕事。

import MarkdownIt from "markdown-it";
import container from "markdown-it-container";
import { forMarkdownIt } from "./container-lines";
import { renderMath } from "../editor/math";
import { mathSpanAt } from "../markdown/math-span";
import { CELL_BREAK_RE } from "../markdown/cell-break";
import { wikiLinkSpanAt } from "../markdown/wikilink-span";
import { bodyText } from "../markdown/front-matter";
import { splitFenceInfo } from "../markdown/fence-info";
import { DEFAULT_SUMMARY } from "../editor/details-container";
import { splitImageAlt } from "../markdown/image-size";
import { escapeHtml } from "./html-escape";
import { relaxedDelimiters } from "./relaxed-delimiters";
import { parseColorSpan, styleAttribute } from "./text-color";
import {
  DEFAULT_NOTE_KIND,
  NOTE_ICONS,
  NOTE_KINDS,
  UNKNOWN_NOTE_KIND,
} from "../editor/note-container";
import footnote from "markdown-it-footnote";
import taskLists from "markdown-it-task-lists";
import { proseLines } from "../markdown/prose-lines";

// ruler.before が期待する規則の型をそのまま借りる（.mjs/.d.mts の二重解決で
// 名前で import すると別物と判定されるため）
type Md = InstanceType<typeof MarkdownIt>;
type InlineRule = Parameters<Md["inline"]["ruler"]["before"]>[2];

const COLOR_SPAN_OPEN_RE = /^<span\s+style\s*=\s*"([^"]*)"\s*>/i;
const SPAN_OPEN_RE = /^<span(?:\s[^>]*)?>/i;
const SPAN_CLOSE_RE = /^<\/span\s*>/i;

/// `from` から見て対になる `</span>` の範囲。入れ子は深さで数え、コードなどの中は
/// 飛ばす（エディタの colorSpanAt と同じ見つけ方。32-6）。無ければ null
function spanCloseFrom(
  state: Parameters<InlineRule>[0],
  from: number,
): { from: number; to: number } | null {
  const saved = state.pos;
  let depth = 0;
  let found: { from: number; to: number } | null = null;
  state.pos = from;
  while (state.pos < state.posMax) {
    const at = state.pos;
    if (state.src.charCodeAt(at) === 0x3c /* < */) {
      const rest = state.src.slice(at);
      const close = SPAN_CLOSE_RE.exec(rest);
      if (close && depth === 0) {
        found = { from: at, to: at + close[0].length };
        break;
      }
      const tag = close ?? SPAN_OPEN_RE.exec(rest);
      if (tag) {
        depth += close ? -1 : 1;
        state.pos = at + tag[0].length;
        continue;
      }
    }
    state.md.inline.skipToken(state);
  }
  state.pos = saved;
  return found;
}

/// `<span style="color: …">…</span>` を、受けるものだけ組み直して通す
/// （ADR-0061）。閉じが無い・受けない style は素の文字として逃がす
const colorSpanRule: InlineRule = (state, silent) => {
  const source = state.src;
  const start = state.pos;
  if (source.charCodeAt(start) !== 0x3c /* < */) return false;
  const opened = COLOR_SPAN_OPEN_RE.exec(source.slice(start));
  if (!opened) return false;
  const color = parseColorSpan(opened[1]);
  if (!color) return false;
  const innerStart = start + opened[0].length;
  // 最初の `</span>` ではなく**対になる**閉じ（32-6。色を重ねると、内側の開きと
  // 外側の閉じが字のまま出た）
  const close = spanCloseFrom(state, innerStart);
  if (!close) return false;
  if (!silent) {
    const open = state.push("color_span_open", "span", 1);
    open.attrSet("style", styleAttribute(color));
    // 中身はふつうの Markdown として組む（太字・リンクが効く）。
    // **入れ子の解析には別の配列を渡す。** 同じ配列に組ませると、
    // markdown-it の後処理（強調・打ち消し）が自分の `tokens_meta` と
    // 食い違って落ちる — `***太字の斜体***` と色つきの字が同じ段落にあると
    // 再現した（見本づくりで発覚 2026-09-13）
    const inner: typeof state.tokens = [];
    state.md.inline.parse(
      source.slice(innerStart, close.from),
      state.md,
      state.env,
      inner,
    );
    state.tokens.push(...inner);
    state.push("color_span_close", "span", -1);
  }
  state.pos = close.to;
  return true;
};

/// `$…$` / `$$…$$`（1 行）を MathML にする独自インライン規則。
/// 検出の規則はエディタと**同じ mathSpanAt**（2 か所に書くと画面と
/// 書き出しで見えるものがずれる）。
const mathRule: InlineRule = (state, silent) => {
  const found = mathSpanAt(state.src, state.pos);
  if (!found) return false;
  const mathml = renderMath(found.latex, found.display);
  if (!mathml) return false; // 組めない式は書いたまま出す
  if (!silent) {
    const token = state.push("html_inline", "", 0);
    token.content = mathml;
    token.meta = { latex: found.latex }; // Word 書き出しは MathML を置けないので元の字を使う
  }
  state.pos = found.end;
  return true;
};

/// `[[名前]]` / `[[名前|表示]]` を、画面で読める字だけにする（33-5）。行き先の
/// ノートは書き出した先に無いので、リンクにはしない（PowerPoint と Qiita と同じ）
const wikiLinkRule: InlineRule = (state, silent) => {
  const { src, pos } = state;
  // 下見（silent）では譲る。リンクの字の中（`[[[設計]]](URL)`）で一気に進むと、
  // markdown-it が入れ子のリンクと見て、外側をリンクにしない
  if (silent || !src.startsWith("[[", pos)) return false;
  // 埋め込み `![[名前]]` は別の記法（展開できないものは字のまま。ADR-0058）
  if (src[pos - 1] === "!" && src[pos - 2] !== "\\") return false;
  const found = wikiLinkSpanAt(src.slice(0, state.posMax), pos);
  if (!found) return false;
  state.pending += src.slice(found.shown.from, found.shown.to);
  state.pos = found.end;
  return true;
};

/// 表のセルの中の `<br>` を改行にする（ADR-0028 / 33-4）。セルの外では字のまま
const cellBreakRule: InlineRule = (state, silent) => {
  if (state.src[state.pos] !== "<") return false;
  if (!(state.env as InlineEnv).inCell) return false;
  const found = CELL_BREAK_RE.exec(state.src.slice(state.pos, state.posMax));
  if (!found) return false;
  if (!silent) state.push("hardbreak", "br", 0);
  state.pos += found[0].length;
  return true;
};

/// 字の段の解析に渡す印。いま表のセルを組んでいるか
type InlineEnv = { inCell?: boolean };

/// `$$` だけの行で挟んだブロックを MathML にする（エディタの MathBlock と対）。
const mathBlockRule = (
  state: Parameters<Parameters<Md["block"]["ruler"]["before"]>[2]>[0],
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean => {
  const lineAt = (index: number) =>
    state.src.slice(
      state.bMarks[index] + state.tShift[index],
      state.eMarks[index],
    );
  if (lineAt(startLine).trim() !== "$$") return false;
  let line = startLine + 1;
  while (line < endLine && lineAt(line).trim() !== "$$") line++;
  if (line >= endLine) return false; // 閉じが無い
  const latex = [];
  for (let index = startLine + 1; index < line; index++) {
    latex.push(lineAt(index));
  }
  const mathml = renderMath(latex.join("\n").trim(), true);
  if (!mathml) return false;
  if (!silent) {
    const token = state.push("html_block", "", 0);
    token.content = `${mathml}\n`;
    token.meta = { latex: latex.join("\n").trim() };
    token.map = [startLine, line + 1];
  }
  state.line = line + 1;
  return true;
};

/// 行まるごとの `![[名前]]` / `![[名前#見出し]]`（ADR-0058）
const EMBED_LINE_RE = /^!\[\[([^\]|]+)\]\]\s*$/;

/// 本文の中の埋め込みの対象（`名前#見出し` の字面）。書き出しの前に App が
/// 解決して `embeds` に入れる
export function collectEmbeds(markdownText: string): string[] {
  const found: string[] = [];
  for (const { line } of proseLines(markdownText)) {
    const match = EMBED_LINE_RE.exec(line.trim());
    if (match && !found.includes(match[1].trim())) found.push(match[1].trim());
  }
  return found;
}

/// 埋め込んだノートの字の単位は、もう組んである（外側の解析で二度組まない）
type EmbeddedMeta = { embedded?: boolean; noteId?: string };

/// 埋め込んだノートを**それだけで**組む（32-7）。脚注と参照リンクは、そのノートの中で
/// 完結させる — 以前は字の段の解析を外側のノートに任せていて、`[^1]` や
/// `[参照][r]` が字のまま残り、外側に同じ番号の脚注があるとそちらを指した。
/// 脚注の一覧は埋め込みの箱の終わりに付く。`noteId` は脚注の行き先を分ける印
function embeddedTokens(
  md: Md,
  text: string,
  noteId: string,
): ReturnType<Md["parse"]> {
  // 埋め込んだノートの front matter も落とす（本文と同じ。24-4）。落とさないと
  // `id:` や `modified:` が見出しや区切り線になって紙や Word に出た
  const tokens = md.parse(forMarkdownIt(bodyText(text)), {});
  for (const token of tokens) {
    if (token.type === "inline") {
      token.meta = { ...token.meta, embedded: true } satisfies EmbeddedMeta;
    }
    for (const one of [token, ...(token.children ?? [])]) {
      if (one.type.startsWith("footnote_") && one.meta) {
        one.meta = { ...one.meta, noteId };
      }
    }
  }
  return tokens;
}

/// 埋め込みの展開（ADR-0058）。`env.embeds`（対象 → 本文）にあるものだけ。
/// 中身の解析には embeds を渡さない（深さ 1。中の埋め込みは字面のまま）
const embedRule = (
  state: Parameters<Parameters<Md["block"]["ruler"]["before"]>[2]>[0],
  startLine: number,
  _endLine: number,
  silent: boolean,
): boolean => {
  const line = state.src
    .slice(
      state.bMarks[startLine] + state.tShift[startLine],
      state.eMarks[startLine],
    )
    .trim();
  const match = EMBED_LINE_RE.exec(line);
  if (!match) return false;
  const embeds = (state.env as { embeds?: Map<string, string> }).embeds;
  const text = embeds?.get(match[1].trim());
  if (text === undefined) return false;
  if (silent) return true;
  const open = state.push("embed_open", "section", 1);
  open.info = match[1].trim();
  open.map = [startLine, startLine + 1];
  state.tokens.push(...embeddedTokens(state.md, text, `embed${startLine}`));
  state.push("embed_close", "section", -1);
  state.line = startLine + 1;
  return true;
};

/// Qiita から貼った `<details><summary>…</summary>` … `</details>` を
/// 本物の折りたたみとして通す（TASKS 6-2 の「読むときだけ受ける」）。
///
/// **通すのはこの形だけ。** `html: false` は変えない — ここで開けると
/// 貼り付けた本文の中の任意のタグが素通りする。開き・閉じ・呼び名以外は
/// ふつうの Markdown として組む。
const detailsHtmlRule = (
  state: Parameters<Parameters<Md["block"]["ruler"]["before"]>[2]>[0],
  startLine: number,
  endLine: number,
  silent: boolean,
): boolean => {
  const lineAt = (index: number) =>
    state.src.slice(
      state.bMarks[index] + state.tShift[index],
      state.eMarks[index],
    );
  const opened = DETAILS_HTML_OPEN.exec(lineAt(startLine).trim());
  if (!opened) return false;
  let line = startLine + 1;
  while (line < endLine && !DETAILS_HTML_CLOSE.test(lineAt(line).trim())) {
    line++;
  }
  if (line >= endLine) return false; // 閉じが無い
  if (silent) return true;
  const open = state.push("details_open", "details", 1);
  open.block = true;
  open.info = opened[1]?.trim() ?? "";
  open.map = [startLine, line + 1];
  // 中身はふつうの Markdown（囲みと同じ）
  const lineMax = state.lineMax;
  state.lineMax = line;
  state.md.block.tokenize(state, startLine + 1, line);
  state.lineMax = lineMax;
  const close = state.push("details_close", "details", -1);
  close.block = true;
  state.line = line + 1;
  return true;
};

const DETAILS_HTML_OPEN = /^<details>[ \t]*(?:<summary>(.*?)<\/summary>)?$/;
const DETAILS_HTML_CLOSE = /^<\/details>$/;

/// 折りたたみの開きのタグ。呼び名は文字として出す（`<` を書いても壊れない）。
///
/// **書き出しでは開いた形で出す**（`open`）。畳んだまま出すと、印刷したときに
/// その中身が紙から丸ごと消える。読む人は畳める（畳む手は残っている）。
function detailsOpen(summary: string): string {
  return `<details open>\n<summary>${escapeHtml(summary || DEFAULT_SUMMARY)}</summary>\n`;
}

/// `:::note warn` の `warn`。省略は `info`、知らない綴りは別扱い
/// （**画面と同じ規則**。片方だけ寄せ方を変えると、画面は灰色なのに
/// 書き出しは青、という食い違いが起きる）。
function noteKind(info: string): string {
  const parts = info.trim().split(/\s+/);
  if (parts.length <= 1) return DEFAULT_NOTE_KIND;
  return (NOTE_KINDS as readonly string[]).includes(parts[1])
    ? parts[1]
    : UNKNOWN_NOTE_KIND;
}

/// 寄せの箱の開きと閉じ
function alignRender(kind: "center" | "right") {
  return (tokens: { nesting: number }[], index: number) =>
    tokens[index].nesting === 1 ? `<div class="align-${kind}">\n` : "</div>\n";
}

function renderer() {
  const md = new MarkdownIt("commonmark", { html: false })
    .enable(["table"])
    // `*` `~~` `::` は画面と同じ規則で対にする（ADR-0072）
    .use(relaxedDelimiters)
    .use(footnote)
    .use(taskLists)
    // `:::note info` の囲み（B-3 / Qiita 記法）
    .use(container, "note", {
      // `note` と種類で 2 語まで（`:::note warn extra` は囲みにしない）
      validate: (params: string) => {
        const parts = params.trim().split(/\s+/);
        return parts[0] === "note" && parts.length <= 2;
      },
      render: (tokens: { nesting: number; info: string }[], index: number) =>
        tokens[index].nesting === 1
          ? `<div class="note note-${noteKind(tokens[index].info)}">\n`
          : "</div>\n",
    })
    // `:::details 呼び名` の折りたたみ（6-2）。呼び名は何語でもよい
    .use(container, "details", {
      validate: (params: string) => /^details(\s|$)/.test(params.trim()),
      render: (tokens: { nesting: number; info: string }[], index: number) =>
        tokens[index].nesting === 1
          ? detailsOpen(
              tokens[index].info.trim().slice("details".length).trim(),
            )
          : "</details>\n",
    })
    // `:::center` / `:::right`（ADR-0069 / 22-3）。語は付けない（画面と同じ）。
    // 寄せるのは CSS（段落と見出しだけ）
    .use(container, "center", {
      validate: (params: string) => params.trim() === "center",
      render: alignRender("center"),
    })
    .use(container, "right", {
      validate: (params: string) => params.trim() === "right",
      render: alignRender("right"),
    });
  md.core.ruler.at("inline", (state) => {
    const env = state.env as InlineEnv;
    state.tokens.forEach((token, index) => {
      if (token.type !== "inline" || token.meta?.embedded) return;
      const children = (token.children ??= []);
      env.inCell = /^t[dh]_open$/.test(state.tokens[index - 1]?.type ?? "");
      state.md.inline.parse(token.content, state.md, state.env, children);
      // 終わりの改行の印は空の行を作らない（ADR-0028 の追記。ブラウザと同じ）
      if (env.inCell && children[children.length - 1]?.type === "hardbreak") {
        children.pop();
      }
    });
    delete env.inCell;
  });
  // 脚注の行き先（`#fn1`）。埋め込んだノートの脚注は別の行き先にする（32-7）
  md.renderer.rules.footnote_anchor_name = (tokens, index) => {
    const { id, noteId } = tokens[index].meta as { id: number } & EmbeddedMeta;
    return `${noteId ? `-${noteId}-` : ""}${id + 1}`;
  };
  md.inline.ruler.before("link", "oboegaki_wikilink", wikiLinkRule);
  md.inline.ruler.before("emphasis", "oboegaki_cell_break", cellBreakRule);
  // 文字色の span（ADR-0061）。生の HTML は通さないまま、色だけ組み直す
  md.inline.ruler.before("emphasis", "oboegaki_color_span", colorSpanRule);
  md.renderer.rules.color_span_open = (tokens, index) =>
    `<span style="${escapeHtml(String(tokens[index].attrGet("style") ?? ""))}">`;
  md.renderer.rules.color_span_close = () => "</span>";
  // 数式はコードより後、強調より先（`$a_b$` の `_` を強調に取られない）
  md.inline.ruler.before("emphasis", "oboegaki_math", mathRule);
  md.block.ruler.before("fence", "oboegaki_math_block", mathBlockRule);
  // 貼り付けた `<details>`。フェンスより後に見るので、コード例は素通り
  md.block.ruler.before("paragraph", "oboegaki_details_html", detailsHtmlRule);
  // 埋め込み `![[名前]]`（ADR-0058）。渡された本文を Markdown として組む。
  // 解決できないものは素の文字のまま（段落）
  md.block.ruler.before("paragraph", "oboegaki_embed", embedRule);
  md.renderer.rules.embed_open = (tokens, index) =>
    `<section class="embed" data-note="${escapeHtml(tokens[index].info)}">\n`;
  md.renderer.rules.embed_close = () => "</section>\n";
  // 画像の大きさ（6-8）。`![説明|300](道)` の `|300` を幅と高さに移す
  const image = md.renderer.rules.image;
  md.renderer.rules.image = (tokens, index, options, env, self) => {
    const token = tokens[index];
    const raw = token.children?.reduce((text, c) => text + c.content, "") ?? "";
    const { alt, width, height } = splitImageAlt(raw);
    if (width !== undefined) {
      // **説明から大きさの字は落とす**（読み上げに `|300` を混ぜない）
      const src = String(token.attrGet("src") ?? "");
      const size =
        ` width="${width}"` +
        (height === undefined ? "" : ` height="${height}"`);
      return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}"${size}>`;
    }
    return image
      ? image(tokens, index, options, env, self)
      : self.renderToken(tokens, index, options);
  };
  md.renderer.rules.details_open = (tokens, index) =>
    detailsOpen(tokens[index].info);
  md.renderer.rules.details_close = () => "</details>\n";
  return md;
}

/// 印の CSS（画面と同じ表から作る）。色は囲みの枠色を継ぐ。
const NOTE_ICON_CSS = Object.entries(NOTE_ICONS)
  .map(
    ([kind, glyph]) =>
      // 丸は種類の色、文字は囲みの地の色。綴り違い（--note-unknown は
      // 置いていない）は既定の灰色に落ちる
      `  .note-${kind} > :first-child::before { content: "${glyph}";` +
      ` background: var(--note-${kind}, rgba(128,128,128,0.6));` +
      ` color: var(--note-${kind}-bg, #fff); }`,
  )
  .join("\n");

const STYLE = `
  body { font-family: -apple-system, "Hiragino Sans", sans-serif;
         line-height: 1.8; max-width: 46rem; margin: 2rem auto; padding: 0 1rem; }
  h1, h2, h3 { line-height: 1.4; }
  code { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 0.9em;
         background: rgba(0,0,0,0.06); border-radius: 3px; padding: 0 0.2em; }
  /* コードだけは明暗どちらでも濃い地（6-4。画面と同じ） */
  pre { background: var(--code-bg); color: var(--code-fg); border-radius: 6px;
        padding: 0.8em 1em; overflow-x: auto; }
  pre code { background: none; padding: 0; }
  blockquote { border-left: 3px solid rgba(0,0,0,0.25); margin-left: 0;
               padding-left: 1em; color: rgba(0,0,0,0.7); }
  table { border-collapse: collapse; }
  th, td { border: 1px solid rgba(0,0,0,0.3); padding: 0.3em 0.8em; text-align: left; }
  th { background: rgba(0,0,0,0.06); }
  img { max-width: 100%; }
  mark { background: rgba(255, 214, 10, 0.5); border-radius: 2px; }
  hr { border: none; border-top: 2px solid rgba(0,0,0,0.2); }
  /* 字の大きさに合わせる（画面と同じ。入力部品は font-size を継がない） */
  input[type="checkbox"] { font-size: inherit; width: 1.15em; height: 1.15em;
                           margin-right: 0.4em; vertical-align: -0.25em; }
  /* コードの配色（TASKS 4-4 / ADR-0008）。App.css と同じ組を持たせる。
     **スタイルシートも JS も外から読まない**ので、1 枚で完結したまま
     読む人の明暗に合う */
  :root { --code-bg: #22272e; --code-fg: #d5dae1;
          --code-name-bg: #63636b; --code-name-fg: #ffffff;
          --code-keyword: #ff7b72; --code-string: #a5d6ff; --code-comment: #8b949e;
          --code-number: #79c0ff; --code-type: #ffa657; --code-func: #d2a8ff;
          --code-def: #d2a8ff; --code-prop: #7ee787; }
  @media (prefers-color-scheme: dark) {
    /* 字の組は共通（6-4 で一本化）。地だけ本文との差を付ける */
    :root { --code-bg: #14171c; --code-name-bg: #5a5a63; --code-name-fg: #f5f5f7; }
  }
  .tok-keyword { color: var(--code-keyword); }
  .tok-string { color: var(--code-string); }
  .tok-comment { color: var(--code-comment); font-style: italic; }
  .tok-number { color: var(--code-number); }
  .tok-type { color: var(--code-type); }
  .tok-func { color: var(--code-func); }
  .tok-def { color: var(--code-def); }
  .tok-prop { color: var(--code-prop); }
  .code-block { margin: 1em 0; }
  /* 埋め込み（ADR-0058）。左に線を引いて「別のノートの中身」と分かるように */
  .embed { border-left: 3px solid #c8c8c8; padding-left: 0.9em; margin: 1em 0; }
  /* ラベルはコードと同じ大きさ（要望 2026-09-05） */
  .code-name { display: inline-block; font-size: 0.9em; padding: 0.1em 0.6em;
               border-radius: 6px 6px 0 0; background: var(--code-name-bg);
               color: var(--code-name-fg); font-family: ui-monospace, Menlo, monospace; }
  .code-block pre { margin-top: 0; border-top-left-radius: 0; }
  /* 段落と見出しを寄せる囲み（ADR-0069 / 22-3）。寄せるのは段落と見出しだけ
     （画面と同じ）。段落の中の画像も一緒に寄る */
  .align-center > p, .align-center > h1, .align-center > h2, .align-center > h3,
  .align-center > h4, .align-center > h5, .align-center > h6 { text-align: center; }
  .align-right > p, .align-right > h1, .align-right > h2, .align-right > h3,
  .align-right > h4, .align-right > h5, .align-right > h6 { text-align: right; }
  /* :::note の囲み（B-3）。画面と同じ組を持たせる */
  :root { --note-info: #2E9E5B; --note-warn: #B26B00; --note-alert: #C0392B;
          --note-info-bg: #E8F5E9; --note-warn-bg: #FFF8E1; --note-alert-bg: #FDECEC; }
  @media (prefers-color-scheme: dark) {
    :root { --note-info: #7CC47F; --note-warn: #E0A100; --note-alert: #FF6B5E;
            --note-info-bg: #1E2B21; --note-warn-bg: #2E2913; --note-alert-bg: #2E1D1B; }
  }
  .note { border-left: 3px solid currentColor; padding: 0.6em 1em;
          margin: 1em 0; border-radius: 0 6px 6px 0; }
  .note-info { border-color: var(--note-info); background: var(--note-info-bg); }
  .note-warn { border-color: var(--note-warn); background: var(--note-warn-bg); }
  .note-alert { border-color: var(--note-alert); background: var(--note-alert-bg); }
  .note-unknown { border-color: rgba(128,128,128,0.6); background: rgba(128,128,128,0.08); }
  .note > :first-child { margin-top: 0; }
  .note > :last-child { margin-bottom: 0; }
  /* 頭の印（要望 2026-09-05）。丸の色は種類の色、文字は囲みの地の色 */
  .note > :first-child::before {
    display: inline-block; width: 1.3em; height: 1.3em; line-height: 1.3em;
    margin-right: 0.45em; border-radius: 50%; text-align: center;
    font-size: 0.85em; font-weight: 700; vertical-align: 0.05em;
  }
${NOTE_ICON_CSS}
`;

/// 本文に出てくるコードブロック（言語と中身）。**色分けは非同期**
/// （パーサを読み込む）なので、書き出しの前に集めて済ませておく。
export function collectCodeBlocks(
  markdownText: string,
): { info: string; code: string }[] {
  return renderer()
    .parse(forMarkdownIt(markdownText), {})
    .filter((token) => token.type === "fence" && token.info.trim())
    .map((token) => ({ info: token.info.trim(), code: token.content }));
}

/// 色分け済みコードの鍵（言語 + 中身）。
export function codeKey(info: string, code: string): string {
  return `${info}\n${code}`;
}

/// 本文を markdown-it のトークンにする（Word 書き出し = ADR-0059 が使う）。
/// HTML と**同じ解析**（同じ規則・同じ拡張）なので、書き出し先で崩れ方が
/// 違わない。front matter は落とす
export function markdownTokens(
  markdownText: string,
  embeds?: Map<string, string>,
): ReturnType<Md["parse"]> {
  const md = renderer();
  return md.parse(forMarkdownIt(bodyText(markdownText)), { embeds });
}

/// 本文だけを HTML にする（印刷 = ADR-0038 が使う）。
///
/// 書き出しと**同じ文字列**を作る（経路を分けると片方だけ直す事故が起きる
/// = ADR-0007 の判断）。
///
/// **front matter は落とす**（参照実装 core/html.py と同じ）。`id` や
/// `modified` はアプリの管理情報で、読む人には意味がない。画面にも
/// 出していないもの（frontMatterHide）を、紙や配布物にだけ出さない。
export function renderBody(
  markdownText: string,
  diagrams?: Map<string, string>,
  code?: Map<string, string>,
  /// 埋め込みの対象 → 本文（ADR-0058。App が先に解決する）
  embeds?: Map<string, string>,
): string {
  const md = renderer();
  const fallback = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, index, options, env, self) => {
    const token = tokens[index];
    const info = token.info.trim();
    if (info === "mermaid") {
      const svg = diagrams?.get(token.content.trim());
      // **SVG をそのまま埋める**（外部リソースを参照しない = ADR-0007）
      if (svg) return `<figure class="mermaid">${svg}</figure>\n`;
    }
    if (!info) {
      return fallback
        ? fallback(tokens, index, options, env, self)
        : self.renderToken(tokens, index, options);
    }
    // **言語のクラスは言語だけにする**（`language-js:index.js` のままだと
    // 受け取った側の色分けが言語を見つけられない。ADR-0008）
    const { lang, fileName } = splitFenceInfo(info);
    const colored = code?.get(codeKey(info, token.content));
    const body =
      `<pre><code${lang ? ` class="language-${escapeHtml(lang)}"` : ""}>` +
      `${colored ?? escapeHtml(token.content)}</code></pre>\n`;
    // ファイル名は画面にも書き出しにも出す（ADR-0008。片方だけは片手落ち）
    return fileName
      ? `<div class="code-block"><div class="code-name">${escapeHtml(fileName)}</div>${body}</div>\n`
      : body;
  };
  return md.render(forMarkdownIt(bodyText(markdownText)), { embeds });
}

/// 完結した HTML 文書を返す。
///
/// `diagrams` は描き終えた Mermaid 図（コード → SVG）。**描画は非同期**
/// なので呼ぶ側が先に済ませて渡す（ここは純関数のまま保つ）。無い図は
/// コードブロックのまま出す。
export function renderHtml(
  markdownText: string,
  title: string,
  diagrams?: Map<string, string>,
  code?: Map<string, string>,
  embeds?: Map<string, string>,
): string {
  const body = renderBody(markdownText, diagrams, code, embeds);
  return [
    "<!doctype html>",
    '<html lang="ja">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${escapeHtml(title)}</title>`,
    `<style>${STYLE}</style>`,
    "</head>",
    "<body>",
    body,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
