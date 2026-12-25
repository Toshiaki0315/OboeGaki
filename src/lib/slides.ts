// Markdown をスライドの構造に割る（TASKS 4-5 / F-4）。
//
// **書き出しの土台。** ここは純関数で、PowerPoint そのものは知らない
// （組み立ては lib/pptx.ts）。分けておくと、割り方の規則をヘッドレスで
// 固定できる。
//
// 区切りは参照実装（core/slides.py）がユーザーと決めたものをそのまま:
//
// - `#` は**表紙**。その周りの段落が副題になる
// - `##` ごとに 1 枚
// - `###` 以下はスライドの中の小見出し
// - 画像は**右側**に置くので、本文とは分けて持つ
// - `>` の引用は**発表者ノート**（スライドには出さない）
//
// **解析はエディタと同じ Lezer に任せる。** パーサを 2 本にしない
// （ADR-0007 の判断）。フェンス・表・引用の細かい規則を書き直さずに済む。

import type { SyntaxNode } from "@lezer/common";
import type { TableAlign } from "../markdown/table-align";
import { containersOf, verbatimLines } from "./container-lines";
import { DEFAULT_SUMMARY } from "../editor/details-container";
import { xmlSafeText } from "./xml-safe";
import { bodyText } from "../markdown/front-matter";
import { plainText, type Run } from "../markdown/runs";
import { withEmbeds } from "./deck-embeds";
import { takeFootnotes } from "./footnotes";
import {
  referenceLinks,
  runsOf,
  slideParser,
  type SlideSource,
} from "./slide-runs";
import {
  columnAligns,
  fencedCode,
  htmlRuns,
  imageOnly,
  inlineRuns,
  ITEM_TEXT,
  listedCode,
  listItems,
  LISTS,
  mathSource,
  noteLines,
  tableRows,
} from "./slide-blocks";

/// 装飾を持った文字のかたまり（TASKS 5-1）。Word と共有（ADR-0068 / markdown/runs）
export type { Run } from "../markdown/runs";
export { plainText } from "../markdown/runs";

/// 段落と小見出しの寄せ（`:::center` / `:::right`。ADR-0069 / 22-5）。
/// 無ければ左（既定）
export type SlideAlign = "center" | "right";

export type SlideBlock =
  | { kind: "paragraph"; runs: Run[]; align?: SlideAlign }
  | { kind: "heading"; runs: Run[]; align?: SlideAlign }
  /// 箇条書き。番号付きリストの項目は番号も持つ（32-9）
  | { kind: "bullet"; runs: Run[]; level: number; number?: number }
  | { kind: "code"; text: string; language: string }
  /// 表。区切り行は落とし、セルごとに run で持つ（`\|` は字、`**` は装飾に。
  /// 棚卸し 2026-09-17: 行のまま持って `split("|")` していたので列がずれ、
  /// 記号がそのまま載っていた）
  /// aligns は区切り行の `:` で決まる列の揃え（31-9）。どの列にも無ければ持たない
  | { kind: "table"; rows: Run[][][]; aligns?: TableAlign[] };

/// スライドに載せる画像。**説明も持つ**（CFG-72 の見出しに使う）。
export type SlideImage = { url: string; alt: string };

export type Slide = {
  /// `section` は扉（題だけの 1 枚）。2 つ目以降の `#` がこれになる
  kind: "content" | "section";
  title: string;
  blocks: SlideBlock[];
  /// 右側に置く画像のパス。**本文とは分ける**（並びに混ぜない）。
  images: SlideImage[];
  /// 発表者ノート。スライドには出さない。
  notes: string;
};

export type Deck = {
  title: string;
  subtitle: string;
  /// 表紙の発表者ノート（最初の枚より前の引用。32-4）
  notes: string;
  slides: Slide[];
};

/// 題の無い枚と表紙に出す字
export const UNTITLED = "無題";

// 下線の見出し（setext: `題\n===`）も見出しとして割る（24-5。HTML と Word は見出しに
// するのに、PowerPoint だけ `#` の形しか見ておらず、下線の見出しが消えていた）
const HEADING = /^(?:ATX|Setext)Heading(\d)$/;
/// 何番目の見出しでスライドを分けるか（CFG-40。既定は 2 = `##`）。
///
/// **浅い見出しは扉、同じ深さは本文の枚、深い見出しは枚の中の小見出し**。
/// この 1 本の規則で 1 / 2 / 3 のどれでも同じように割れる。
export type SplitLevel = 1 | 2 | 3;

/// `:::` の囲み（`:::note` / `:::details` / `:::center` / `:::right`）の開きと
/// 閉じの行を、同じ長さの空白に置き換える（22-P。寄せの囲みは 22-1 から）。スライドの解析（Lezer）は囲みを知らず、`:::note warn 注意 :::` が
/// 1 つの段落として字のまま PowerPoint に出ていた。空白の行は空行なので、中身は
/// 前後と別の段落になる（HTML 書き出しの markdown-it-container と同じ切れ方）。
/// 長さを保つので、本文の中の位置はずれない。コード・数式ブロックの中の `:::` は
/// 囲みにしない（見つけ方は lib/container-lines。HTML 書き出しと同じ）
function withoutContainerLines(text: string): {
  text: string;
  /// 寄せの囲みの中身の範囲（書き換えたあとの本文の中の位置）
  aligns: { kind: SlideAlign; from: number; to: number }[];
} {
  const { lines, containers } = containersOf(text);
  if (containers.length === 0) return { text, aligns: [] };
  for (const { kind, info, open, close, inline } of containers) {
    if (inline) {
      // 1 行の形（`<p align="center">題</p>`。23-2 後半）: 中身だけを残す
      lines[open] = lines[open].slice(inline.from, inline.to);
      continue;
    }
    // 折りたたみの呼び名は太字の段落として残す（24-5。HTML と同じ。以前は開きの
    // 行ごと空白にして消えていた）。記号は逃がす（`#` で見出しにならないように）。
    // 前後に空行を置く — 前に無いと、すぐ上の段落の続きになった（25-3。HTML では
    // 囲みが段落を切る）
    lines[open] =
      kind === "details"
        ? `\n**${escapeMarkdown(info || DEFAULT_SUMMARY)}**\n`
        : " ".repeat(lines[open].length);
    lines[close] = " ".repeat(lines[close].length);
  }
  // 寄せの範囲は書き換えたあとの行から数える（呼び名の行で長さが変わる）
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const aligns: { kind: SlideAlign; from: number; to: number }[] = [];
  for (const { kind, open, close, inline } of containers) {
    if (kind !== "center" && kind !== "right") continue;
    aligns.push(
      inline
        ? {
            kind,
            from: starts[open],
            to: starts[open] + lines[open].length + 1,
          }
        : { kind, from: starts[open + 1], to: starts[close] },
    );
  }
  return { text: lines.join("\n"), aligns };
}

/// Markdown の記号（ASCII の約物）を逃がす。呼び名などを字のまま段落に置くため
function escapeMarkdown(text: string): string {
  return text.replace(/[!-/:-@[-`{-~]/g, (char) => `\\${char}`);
}

export function splitDeck(
  markdownText: string,
  splitLevel: SplitLevel = 2,
  /// 埋め込みの対象 → 本文（ADR-0058。App が先に解決する）
  embeds: ReadonlyMap<string, string> = new Map(),
): Deck {
  // XML が許さない制御文字を入口で落とす（24-4。貼った U+000B で壊れた PowerPoint に
  // なった）。枚の中の字はすべてここから作る
  // front matter も本文として読まない（HTML・Word と同じ。24-5）。読むと YAML の
  // コメント行が表紙の題になり、リストや空行を含むものは副題に入った。書体などの
  // 見た目は呼び手が front matter から別に読む（readSlideTheme）
  const body = xmlSafeText(
    withEmbeds(bodyText(markdownText), embeds, splitLevel),
  );
  const { text: prose, notes } = takeFootnotes(body, () => verbatimLines(body));
  const { text, aligns } = withoutContainerLines(prose);
  const top = slideParser.parse(text).topNode;
  const source: SlideSource = {
    text,
    links: referenceLinks(text, top),
    footnotes: new Set(notes.keys()),
  };
  // その位置の寄せ（段落と小見出しにだけ使う。決定 4）
  const alignAt = (pos: number): { align?: SlideAlign } => {
    const found = aligns.find((range) => range.from <= pos && pos < range.to);
    return found ? { align: found.kind } : {};
  };
  const deck: Deck = { title: "", subtitle: "", notes: "", slides: [] };
  const subtitle: string[] = [];
  let current: Slide | null = null;
  let section: Slide | null = null; // いま下にいる扉。無ければ表紙

  const open = (title: string): Slide => {
    current = { kind: "content", title, blocks: [], images: [], notes: "" };
    deck.slides.push(current);
    return current;
  };
  // 本文を置く枚。表紙と扉の下（枚の見出しより前）なら、**同じ題の枚を開く**
  // （32-4）。以前はここで黙って捨てていて、箇条書き・表・コード・画像が消えた
  const page = (): Slide =>
    current ?? open((section?.title ?? deck.title) || UNTITLED);
  const add = (block: SlideBlock) => {
    page().blocks.push(block);
  };

  /// いま本文と話すことを受け取るもの（枚・扉・表紙）
  const owner = (): Slide | Deck => current ?? section ?? deck;
  const say = (to: Slide | Deck, lines: readonly string[]) => {
    const said = lines.join("\n");
    if (said) to.notes = to.notes ? `${to.notes}\n${said}` : said;
  };

  // 脚注は指した枚の終わりに置く（33-6）。題と本文で指したものと、話すことの中で
  // 指したものを分けて覚えておく
  const cited = new Map<Slide | Deck, { shown: string[]; said: string[] }>();
  const cite = (node: SyntaxNode, where: "shown" | "said") => {
    if (notes.size === 0) return;
    const to = owner();
    node.cursor().iterate((child) => {
      if (child.name !== "FootnoteRef") return;
      const label = text.slice(child.from + 2, child.to - 1);
      if (!notes.has(label)) return;
      const labels = cited.get(to) ?? { shown: [], said: [] };
      if (!labels[where].includes(label)) labels[where].push(label);
      cited.set(to, labels);
    });
  };

  const placeList = (list: SyntaxNode, level: number) => {
    for (const { node: item, number } of listItems(text, list)) {
      const runs = runsOf(source, item);
      const blocks: SyntaxNode[] = [];
      for (let child = item.firstChild; child; child = child.nextSibling) {
        if (!ITEM_TEXT.has(child.name)) blocks.push(child);
      }
      // 字が無くほかの塊だけの項目（`- | a | b |`）は、空の点を残さない
      if (plainText(runs) !== "" || blocks.length === 0) {
        add({
          kind: "bullet",
          runs,
          level,
          ...(number === undefined ? {} : { number }),
        });
      }
      // 項目の中の塊は、書いた順に項目のあとへ置く（24-5 / 33-8。以前は表が項目の
      // 字に混ざって 1 行になり、引用もくっついた）
      for (const block of blocks) {
        if (LISTS.has(block.name)) placeList(block, level + 1);
        else if (block.name === "FencedCode" || block.name === "CodeBlock") {
          add(listedCode(text, block));
        } else place(block);
      }
    }
  };

  const place = (node: SyntaxNode) => {
    switch (node.name) {
      case "Paragraph": {
        const image = imageOnly(text, node);
        if (image !== null) {
          // **右側に置くので本文に混ぜない**（決めた並べ方）
          page().images.push(image);
          break;
        }
        const runs = runsOf(source, node);
        if (plainText(runs) === "") break;
        // 表紙に載る文章は副題へ。扉の下の文章は表紙のものではない（32-4）
        if (current || section) {
          add({ kind: "paragraph", runs, ...alignAt(node.from) });
        } else subtitle.push(plainText(runs));
        break;
      }
      case "Blockquote":
        say(owner(), noteLines(source, node)); // 話すことは枚を増やさない
        break;
      case "BulletList":
      case "OrderedList":
        placeList(node, 0);
        break;
      case "FencedCode":
      case "CodeBlock":
        add(fencedCode(text, node));
        break;
      case "MathBlock": {
        const latex = mathSource(text, node);
        if (latex) add({ kind: "code", text: latex, language: "" });
        break;
      }
      case "HTMLBlock": {
        const runs = htmlRuns(source, node);
        if (runs.length > 0) add({ kind: "paragraph", runs });
        break;
      }
      case "Table":
        add({
          kind: "table",
          rows: tableRows(source, node),
          ...columnAligns(text, node),
        });
        break;
      default:
        break;
    }
  };

  const placeHeading = (node: SyntaxNode, level: number) => {
    // 題は装飾を持たないが、読み方は本文と同じ（33-7。以前は別の読み方で、
    // リンクの URL や `\*` が字のまま題に出た）
    const title = plainText(runsOf(source, node));
    // 枚が替わる見出しで寄せの囲みも切れる（ADR-0069 の決定 4。囲みの中に
    // `##` を書いたら、そこから先は寄せない）
    if (level <= splitLevel) {
      for (const range of aligns) {
        if (range.from <= node.from && node.from < range.to) {
          range.to = node.from;
        }
      }
    }
    if (level === 1 && !deck.title) {
      deck.title = title;
    } else if (level < splitLevel) {
      // **2 つ目以降の `#` は扉にする**（TASKS 5-3）。これまでは捨てて
      // いたので、書いた区切りが PowerPoint 側に届かなかった
      section = { kind: "section", title, blocks: [], images: [], notes: "" };
      deck.slides.push(section);
      current = null; // 扉に本文は載せない（下に本文があれば次の枚を開く）
    } else if (level === splitLevel) {
      open(title);
    } else {
      add({
        kind: "heading",
        runs: runsOf(source, node),
        ...alignAt(node.from),
      });
    }
  };

  for (let node = top.firstChild; node; node = node.nextSibling) {
    const heading = HEADING.exec(node.name);
    if (heading) placeHeading(node, Number(heading[1]));
    else place(node);
    cite(node, node.name === "Blockquote" ? "said" : "shown");
  }
  deck.subtitle = subtitle.join("\n");

  for (const [to, { shown, said }] of cited) {
    const runs = (label: string): Run[] => [
      { text: `[${label}] ` },
      ...inlineRuns(source, notes.get(label) ?? ""),
    ];
    // 表紙と扉には本文を置く場所が無いので、注もノートへ
    if ("kind" in to && to.kind === "content") {
      for (const label of shown) {
        to.blocks.push({ kind: "paragraph", runs: runs(label) });
      }
    } else
      say(
        to,
        shown.map((label) => plainText(runs(label))),
      );
    say(
      to,
      said
        .filter((label) => !shown.includes(label))
        .map((label) => plainText(runs(label))),
    );
  }
  // 表紙を作らない（題も副題も無い）ときは、最初の枚で話す（33-6。以前は消えた）
  const first = deck.slides[0];
  if (first && deck.notes && !deck.title && !deck.subtitle) {
    first.notes = [deck.notes, first.notes].filter(Boolean).join("\n");
    deck.notes = "";
  }
  return deck;
}

/// 横並びの箱（TASKS 5-4）。小見出しごとに 1 つ。
export type Card = { heading: Run[]; blocks: SlideBlock[]; align?: SlideAlign };

/// 箱にできる数の上限。**5 つ以上は細すぎて読めない**（横幅の割り算）。
const MAX_CARDS = 4;

/// スライドを横並びの箱に割る。割らないほうがよければ null。
///
/// **新しい記法を作らない。** 小見出し（`###`）がそのまま箱になる。書く側は
/// 今までどおりの書き方で、段組みが要るときだけ小見出しを 2 つ以上置く。
///
/// 割らない場合:
/// - 小見出しが 1 つだけ（横に並ばない）
/// - 小見出しの前に本文がある（箱に入らない文が浮く）
/// - コードや表がある（幅が要るものを横に割ると読めない）
/// - 箱が 5 つ以上（細すぎる）
///
/// **迷ったら今までの並べ方に倒す。** 崩れた段組みより、縦に流れるほうがよい。
export function cardsOf(blocks: readonly SlideBlock[]): Card[] | null {
  if (blocks.some((block) => block.kind === "code" || block.kind === "table")) {
    return null;
  }
  if (blocks.length === 0 || blocks[0].kind !== "heading") return null;
  const cards: Card[] = [];
  for (const block of blocks) {
    if (block.kind === "heading") {
      cards.push({
        heading: block.runs,
        blocks: [],
        ...(block.align ? { align: block.align } : {}),
      });
    } else {
      cards[cards.length - 1].blocks.push(block);
    }
  }
  if (cards.length < 2 || cards.length > MAX_CARDS) return null;
  return cards;
}

/// Mermaid の図を指す画像の url の頭。`mermaid:<ソース>` の形で、書き出し側が
/// 描いた PNG と突き合わせる（ファイルではないので resolveImage で見分ける）。
export const MERMAID_IMAGE_PREFIX = "mermaid:";

/// Mermaid のコードブロックを図（画像）に置き換える（要望 2026-09-08）。
/// 画像と同じ置き方（横の用紙では本文の右）になる。**描けなかった図は
/// コードのまま残す** — 何も出ないより、コードが見えるほうがよい。
export function diagramsAsImages(
  deck: Deck,
  canDraw: (source: string) => boolean = () => true,
): Deck {
  return {
    ...deck,
    slides: deck.slides.map((slide) => {
      if (slide.kind !== "content") return slide;
      const images = [...slide.images];
      const blocks = slide.blocks.filter((block) => {
        if (block.kind !== "code" || block.language !== "mermaid") return true;
        if (!canDraw(block.text)) return true;
        images.push({ url: `${MERMAID_IMAGE_PREFIX}${block.text}`, alt: "" });
        return false;
      });
      return { ...slide, blocks, images };
    }),
  };
}

/// デッキの中のコードの塊（言語と本文）。書き出しの前に字句の色分けを
/// 済ませるために使う（TASKS 12-12）
export function codeBlocksOf(deck: Deck): { language: string; text: string }[] {
  const found: { language: string; text: string }[] = [];
  for (const slide of deck.slides) {
    for (const block of slide.blocks) {
      if (block.kind === "code") {
        found.push({ language: block.language, text: block.text });
      }
    }
  }
  return found;
}
