// スライドの行内の字を、装飾を持った run にする（TASKS 5-1 / ADR-0068）。
//
// **解析はエディタと同じ Lezer**。ここは木の 1 つの塊（段落・見出し・表のセル）を
// run の並びにするところだけを持つ。塊の読み取りは slide-blocks、枚への割り付けは
// slides が決める。

import { markdown } from "@codemirror/lang-markdown";
import MarkdownIt from "markdown-it";
import { Table, TaskList } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";
import { sameStyle, type Run } from "../markdown/runs";
import { isCellBreak } from "../markdown/cell-break";
import {
  hexForPptx,
  isSpanClose,
  parseColorSpan,
  spanStyleOf,
} from "./text-color";
import { relaxedAsterisk } from "../editor/relaxed-emphasis";
import { extendedInline } from "../editor/extended-inline";

export const slideParser = markdown({
  extensions: [relaxedAsterisk, extendedInline, TaskList, Table],
}).language.parser;

/// 木と一緒に持ち回るもの
export type SlideSource = {
  text: string;
  /// 参照リンク `[題][ref]` の宛先（`[ref]: https://…`。名前は小文字に揃える）
  links: ReadonlyMap<string, string>;
  /// 中身のある脚注の名前。無い `[^9]` は字のまま（HTML と同じ）
  footnotes: ReadonlySet<string>;
};

const linkKey = (label: string) =>
  label.trim().replace(/\s+/g, " ").toLowerCase();

/// 参照リンクの定義を集める。同じ名前は先の定義が勝つ（CommonMark）
export function referenceLinks(text: string, top: SyntaxNode) {
  const links = new Map<string, string>();
  top.cursor().iterate((node) => {
    if (node.name !== "LinkReference") return;
    const label = node.node.getChild("LinkLabel");
    const url = node.node.getChild("URL");
    if (!label || !url) return;
    const key = linkKey(text.slice(label.from + 1, label.to - 1));
    if (!links.has(key)) links.set(key, text.slice(url.from, url.to));
  });
  return links;
}

// 装飾の記号（スライドに `**` を出さない）。本文の写しを作るだけで、
// ソースには触れない
const MARKS = new Set([
  "EmphasisMark",
  "StrikethroughMark",
  "HighlightMark",
  "CodeMark",
  "LinkMark",
  "WikiLinkMark",
  "HeaderMark",
  "QuoteMark",
  "ListMark",
]);

/// 装飾の名前 → 付ける印。Lezer のノード名で引く。
const STYLES: Record<string, Omit<Run, "text"> | undefined> = {
  StrongEmphasis: { bold: true },
  Emphasis: { italic: true },
  StrongEm: { bold: true, italic: true },
  Strikethrough: { strike: true },
  InlineCode: { code: true },
  Highlight: { highlight: true },
  Link: {}, // 行き先は linkTarget が読む
};

/// 別のブロックとして拾うもの（本文には混ぜない）。
const SKIP = new Set([
  "BulletList",
  "OrderedList",
  "FencedCode",
  "CodeBlock",
  "Table",
  "Blockquote",
  "MathBlock",
  "HTMLBlock",
  "CommentBlock",
  "LinkReference",
]);

/// リンクか画像の宛先。`[題](URL)` か、定義のある `[題][ref]` `[ref]`。
/// Lezer は定義を見ずに角かっこを全部リンクにするので、**宛先が引けないものは
/// null**（`配列[0]` の `[0]` はただの字。33-7）
function linkTarget(source: SlideSource, node: SyntaxNode): string | null {
  const { text, links } = source;
  const url = node.getChild("URL");
  if (url) return text.slice(url.from, url.to);
  const marks = node.getChildren("LinkMark");
  const label = node.getChild("LinkLabel");
  const named = label ? text.slice(label.from + 1, label.to - 1) : "";
  const shown = marks.length >= 2 ? text.slice(marks[0].to, marks[1].from) : "";
  return links.get(linkKey(named || shown)) ?? null;
}

/// 逃がし（`\*`）と文字参照（`&amp;`）を字に戻す。HTML 書き出しと同じ markdown-it の
/// 規則を使う（自前の表を持つと、戻せる文字参照が HTML と食い違う）
let unescaper: ((raw: string) => string) | null = null;
function unescapeInline(raw: string): string {
  if (!unescaper) {
    const md = new MarkdownIt();
    unescaper = (value) => md.utils.unescapeAll(value);
  }
  return unescaper(raw);
}

const linkOf = (link: string | null) => (link === null ? {} : { link });

/// 装飾ごと拾った本文（TASKS 5-1）。
///
/// **記号は落とすが、装飾は落とさない。** 太字を素の文字にすると、書いた人が
/// PowerPoint 側で付け直すことになる。入れ子のリストとコードは含めない
/// （それぞれ別のブロックとして拾う）。`inCell` は表のセル（`<br>` が改行になる。
/// ADR-0028。改行は run の字の `\n` で持つ）
export function runsOf(
  source: SlideSource,
  node: SyntaxNode,
  inCell = false,
): Run[] {
  const { text } = source;
  const runs: Run[] = [];
  const styles: Run[] = [];
  let pos = node.from;

  const style = (): Omit<Run, "text"> =>
    styles.reduce<Omit<Run, "text">>((merged, item) => {
      const { text: _drop, ...rest } = item;
      return { ...merged, ...rest };
    }, {});

  const emit = (to: number) => {
    if (to <= pos) return;
    const slice = text.slice(pos, to);
    pos = to;
    if (slice) runs.push({ text: slice, ...style() });
  };

  // **「自分自身か」を範囲で見ない。** 段落の全体が太字のとき
  // （`**…**` だけの行）、StrongEmphasis の範囲は段落と同じになり、
  // 自分と取り違えて装飾を取りこぼす（実測 2026-09-05）。
  // 最初に入るのは必ず自分なので、数えて判じる
  let entered = 0;
  // 色の span（ADR-0061）: 開きで色を積み、対になる閉じで降ろす。タグは出さない
  const colorStack: number[] = []; // 積んだときの styles の深さ
  node.cursor().iterate(
    (child) => {
      if (++entered === 1) return true;
      if (child.name === "HTMLTag") {
        const tag = text.slice(child.from, child.to);
        emit(child.from);
        pos = Math.max(pos, child.to);
        if (inCell && isCellBreak(tag)) {
          runs.push({ text: "\n", ...style() });
          return false;
        }
        const span = spanStyleOf(tag);
        if (span !== null) {
          const parsed = parseColorSpan(span);
          const hex = parsed?.color ? hexForPptx(parsed.color) : undefined;
          styles.push(hex ? { text: "", color: hex } : { text: "" });
          colorStack.push(styles.length);
        } else if (isSpanClose(tag) && colorStack.length > 0) {
          styles.length = colorStack.pop()! - 1;
        }
        return false;
      }
      // 自動リンク `<https://…>`: URL を字として残し、リンクにする（24-5。以前は
      // URL を記号として捨てて字が消えた）
      if (child.name === "Autolink") {
        emit(child.from);
        const url = child.node.getChild("URL");
        if (url) {
          const target = text.slice(url.from, url.to);
          // メールアドレスは mailto: にする（25-3。HTML と同じ。付けないと
          // PowerPoint は相対の道として開こうとする）
          const link =
            target.includes("@") && !/^[a-z][a-z0-9+.-]*:/i.test(target)
              ? `mailto:${target}`
              : target;
          runs.push({ text: target, ...style(), link });
        }
        pos = Math.max(pos, child.to);
        return false;
      }
      // 逃がし `\*` と文字参照 `&amp;`: HTML と同じ字に戻す（24-5）
      if (child.name === "Escape" || child.name === "Entity") {
        emit(child.from);
        const raw = text.slice(child.from, child.to);
        runs.push({ text: unescapeInline(raw), ...style() });
        pos = Math.max(pos, child.to);
        return false;
      }
      // `\` の改行: ふつうの改行と同じに扱う（24-5。以前は `\` が字で残った）
      if (child.name === "HardBreak") {
        emit(child.from);
        runs.push({ text: "\n", ...style() });
        pos = Math.max(pos, child.to);
        return false;
      }
      // 脚注の印は `[1]`（Word と同じ）。中身は枚の終わりに置く（33-6）
      if (child.name === "FootnoteRef") {
        const label = text.slice(child.from + 2, child.to - 1);
        if (!source.footnotes.has(label)) return false; // 字のまま
        emit(child.from);
        runs.push({ text: `[${label}]`, ...style() });
        pos = Math.max(pos, child.to);
        return false;
      }
      // リンクと画像の URL から後ろ（題 `"ttl"` と閉じ）は本文に出さない（24-5。
      // 以前は題が本文に出た。文の中の画像も同じ = 25-3）
      const owner = child.node.parent;
      if (
        child.name === "URL" &&
        owner &&
        (owner.name === "Link" || owner.name === "Image")
      ) {
        emit(child.from);
        pos = Math.max(pos, owner.to);
        return false;
      }
      if (child.name === "LinkMark" || child.name === "LinkLabel") {
        // 宛先の引けない角かっこはただの字
        if (owner && linkTarget(source, owner) === null) return false;
      }
      if (
        SKIP.has(child.name) ||
        MARKS.has(child.name) ||
        child.name === "URL" ||
        child.name === "LinkLabel"
      ) {
        // 記号と、別に拾うもの（入れ子のリスト・コード）は本文に出さない
        emit(child.from);
        // 引用の `>` は、後ろの空白 1 つまでが印（残すと行の継ぎ目が 2 字空く）
        const gap =
          child.name === "QuoteMark" && text[child.to] === " " ? 1 : 0;
        pos = Math.max(pos, child.to + gap);
        return false;
      }
      const styled = STYLES[child.name];
      if (styled) {
        emit(child.from);
        styles.push(
          child.name === "Link"
            ? { text: "", ...linkOf(linkTarget(source, child.node)) }
            : { text: "", ...styled },
        );
      }
      return true;
    },
    (child) => {
      if (!STYLES[child.name] || styles.length === 0) return;
      emit(child.to);
      styles.pop();
    },
  );
  emit(node.to);
  return tidy(runs, inCell);
}

/// 改行を空白に畳み、両端を落とし、同じ装飾の隣どうしを繋ぐ。
/// **途中の空白は残す**（`a **b** c` の空白が消えると語が繋がる）。
/// 表のセルの改行は書いた改行なので残す。終わりの 1 つだけ落とす（ADR-0028 の追記）
function tidy(runs: Run[], keepBreaks = false): Run[] {
  const folded = runs
    .map((run) =>
      keepBreaks ? run : { ...run, text: run.text.replace(/\s*\n\s*/g, " ") },
    )
    .filter((run) => run.text !== "");
  const merged: Run[] = [];
  for (const run of folded) {
    const last = merged[merged.length - 1];
    if (last && sameStyle(last, run)) last.text += run.text;
    else merged.push({ ...run });
  }
  if (merged.length > 0) {
    const first = merged[0];
    const last = merged[merged.length - 1];
    if (keepBreaks) {
      for (const run of merged) {
        run.text = run.text.replace(/[ \t]*\n[ \t]*/g, "\n");
      }
      first.text = first.text.replace(/^[ \t]+/, "");
      last.text = last.text.replace(/[ \t]+$/, "").replace(/\n$/, "");
    } else {
      first.text = first.text.replace(/^\s+/, "");
      last.text = last.text.replace(/\s+$/, "");
    }
  }
  return merged.filter((run) => run.text !== "");
}
