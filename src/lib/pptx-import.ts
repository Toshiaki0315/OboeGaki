// PowerPoint を読んで Markdown にする（TASKS 4-5 / F-3）。
//
// **ざっくり読んで手で直す**前提。元のレイアウト（配色・段組み・位置）は
// 復元しない。復元できるのは**中身**だけで、これは形式の側に情報が
// 残っていないため（参照実装 editor/pptx_import.py と同じ構え）。
//
// 手掛かりも参照実装のものを引き継ぐ:
//
// | 手掛かり | 使い道 |
// | --- | --- |
// | スライドのタイトル枠 | `##` |
// | タイトル枠が無ければ、いちばん大きい字の短い枠 | `##`（要望 2026-10-01） |
// | 太字の数字だけの小さな枠（カードの番号） | いちばん近い枠の頭に付ける（同上） |
// | 番号の行頭記号（`buAutoNum`） | 番号付きリスト（33-11） |
// | 中央に揃えた短い行だけの枠（カードのラベル） | 枠ごとに 1 項目（同上） |
// | 題以上に大きな字の番号だけの枠（章の扉） | 題の頭に付ける（18-8） |
// | 本文の枠で `buNone`（行頭記号を外した）の短い段落 | `###`（ただの文字の枠では見ない。18-8） |
// | 文の終わりの記号で終わる段落 | 本文。それ以外は `- ` |
// | 等幅フォント | コードブロック。すぐ上の 1 語の札は囲みの言語（32-5） |
// | 太字の run | `**強調**` |
//
// **平文と第 1 階層の箇条書きは、形式の上では見分けが付かない。**
// PowerPoint の本文枠は既定で全段落に行頭記号が付くため。上の「文の終わりの
// 記号」はその埋め合わせで、外れることがあるが**目で見て直せる**。

export type ImportedRun = { text: string; bold: boolean; mono: boolean };

export type ImportedParagraph = {
  runs: ImportedRun[];
  /// 0 から始まる階層。
  level: number;
  /// 行頭記号を消してある段落（`buNone`）。
  bulletNone: boolean;
  /// 番号付き（`buAutoNum`）なら始まりの番号
  numbered?: number;
  /// 中央に揃えた段落（`algn="ctr"`）。カードのラベルの手掛かり
  centered?: boolean;
};

export type ImportedShape =
  | {
      kind: "text";
      paragraphs: ImportedParagraph[];
      /// 枠まるごとが等幅（コードブロックとして扱う）。
      mono?: boolean;
      /// コードの言語（枠のすぐ上に添えた札から。32-5）
      language?: string;
      /// ただの文字の枠（placeholder でない）。行頭記号が元々付かないので、
      /// `buNone` を「記号を外した = 見出し」の印として読まない（18-8）
      freeText?: boolean;
    }
  | { kind: "table"; rows: string[][] };

export type ImportedSlide = {
  title: string;
  shapes: ImportedShape[];
  notes: string;
};

// 取り込みの共通部（文字の正規化・ページ番号・見出しらしさ）は
// lib/imported.ts が持つ。**2 か所に置くと片方だけ直されてずれる**
// （PDF の取り込みと PowerPoint の取り込みで、同じ文字が違う形になる）。
import {
  isPageNumber,
  looksLikeHeading,
  normalizeText,
  pageNumberIn,
  runningNumbers,
  SENTENCE_END,
} from "./imported";

// 箇条書き 1 段ぶんの字下げ（このアプリの既定）
const INDENT = "    ";

/// スライドの並びを Markdown にする。
///
/// **中身が無ければ空を返す**（題名だけのノートを作らせない）。
export function slidesToMarkdown(
  title: string,
  slides: ImportedSlide[],
): string {
  const parts: string[] = [];
  slides.forEach((slide, index) => {
    const heading = normalizeText(slide.title).trim();
    const blocks: string[] = [];
    for (const shape of slide.shapes) {
      blocks.push(...shapeBlocks(shape));
    }
    const notes = normalizeText(slide.notes).trim();
    if (heading) parts.push(`## ${heading}`);
    // 題が無くても 1 枚は 1 枚（要望 2026-10-01）。`##` が無いと書き出すときに
    // 前のスライドへ混ざり、枚数が減る。仮の題を置き、手で直してもらう
    else if (blocks.length > 0 || notes) parts.push(`## スライド ${index + 1}`);
    parts.push(...blocks);
    if (notes) {
      parts.push(
        notes
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n"),
      );
    }
  });
  if (parts.length === 0) return "";
  return `# ${title}\n\n${parts.join("\n\n")}\n`;
}

function shapeBlocks(shape: ImportedShape): string[] {
  if (shape.kind === "table") return tableBlocks(shape.rows);
  if (shape.mono) return codeBlocks(shape.paragraphs, shape.language ?? "");
  const lines = shape.paragraphs.map((paragraph) =>
    linesIn(normalizeText(paragraphText(paragraph))).join("\n"),
  );
  if (lines.every((line) => !line)) return [];

  const label = labelLine(shape.paragraphs, lines);
  if (label !== null) return [`- ${label}`];

  const blocks: string[] = [];
  let bullets: string[] = [];
  // いま開いている項目（浅い順）。番号付きなら最後に振った番号
  let open: { level: number; number: number | null }[] = [];
  const flush = () => {
    if (bullets.length > 0) blocks.push(bullets.join("\n"));
    bullets = [];
    open = [];
  };
  shape.paragraphs.forEach((paragraph, index) => {
    const line = lines[index];
    if (!line || isPageNumber(line)) return;
    const oneLine = joinWords(line.split("\n")); // 見出しは 1 行にしか書けない
    if (paragraph.bulletNone && !shape.freeText && looksLikeHeading(oneLine)) {
      flush();
      blocks.push(`### ${oneLine}`);
      return;
    }
    // **文の終わりの記号で終わるものを本文とする**（字下げされていれば
    // 書いた人が階層を意識しているので箇条書き）
    if (
      paragraph.level === 0 &&
      paragraph.numbered === undefined &&
      SENTENCE_END.includes(line[line.length - 1])
    ) {
      flush();
      blocks.push(line);
      return;
    }
    // 深さは**前の項目から数える**。資料の階層をそのまま字下げにすると、本文の
    // 下に第 2 階層から始まる枠がコードブロックになった（33-11）
    while (open.length > 0 && open[open.length - 1].level > paragraph.level) {
      open.pop();
    }
    const first = open[open.length - 1]?.level !== paragraph.level;
    if (first) open.push({ level: paragraph.level, number: null });
    const here = open[open.length - 1];
    here.number =
      paragraph.numbered === undefined
        ? null
        : here.number === null
          ? paragraph.numbered
          : here.number + 1;
    const indent = INDENT.repeat(open.length - 1);
    const mark = here.number === null ? "- " : `${here.number}. `;
    // 1 以外で始まる番号は、親の項目の字のすぐ下には書けない（CommonMark）
    const gap =
      first && open.length > 1 && (here.number ?? 1) !== 1 ? "\n" : "";
    // 段落の中の改行は、項目の続きの行にする（字下げを揃えないと項目から外れる）
    const next = `\n${indent}${" ".repeat(mark.length)}`;
    bullets.push(`${gap}${indent}${mark}${line.replace(/\n/g, next)}`);
  });
  flush();
  return blocks;
}

/// 等幅の枠をコードブロックにする。**中は触らない** — 字下げも記号もコードの一部で、
/// 等幅の印（`` ` ``）も付けない（32-5。各行がインラインコードになっていた）
function codeBlocks(
  paragraphs: readonly ImportedParagraph[],
  language: string,
): string[] {
  const code = normalizeText(
    paragraphs
      .map((paragraph) => paragraph.runs.map((run) => run.text).join(""))
      .join("\n"),
  )
    .replace(/^(?:[^\S\n]*\n)+/, "")
    .trimEnd();
  if (!code) return [];
  // 中にある `` ` `` の並びより長く囲む
  const longest = Math.max(
    2,
    ...Array.from(code.matchAll(/`+/g), (match) => match[0].length),
  );
  const fence = "`".repeat(longest + 1);
  return [`${fence}${language}\n${code}\n${fence}`];
}

/// 字を行に分ける。空の行は落とす（段落の中の改行 `a:br` は `\n` で持っている）
function linesIn(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

/// カードのラベル（**中央に揃えた短い行だけ**の枠）なら、行を空白 1 つで繋いだ 1 行。
/// 違えば null（要望 2026-10-01）。行ごとに箇条書きにすると 1 枚のカードが 2 項目に
/// なり、書き出しで「（続き）」の枚が増えた。行は空白で繋ぐ — 「技能継承断絶」と
/// 「人手不足」のような 2 つの言葉を貼り合わせない（折り返しただけの言葉にも空白が
/// 入るが、手で直せる）。文の行・長い行・字下げのある枠はまとめない
function labelLine(
  paragraphs: readonly ImportedParagraph[],
  lines: readonly string[],
): string | null {
  const kept = paragraphs
    .flatMap((paragraph, index) =>
      linesIn(lines[index]).map((line) => ({ paragraph, line })),
    )
    .filter(({ line }) => !isPageNumber(line));
  if (kept.length < 2) return null;
  const isLabel = kept.every(
    ({ paragraph, line }) =>
      paragraph.centered === true &&
      paragraph.level === 0 &&
      paragraph.numbered === undefined &&
      plainLength(line) <= MAX_LABEL_LENGTH &&
      !SENTENCE_END.includes(line[line.length - 1]),
  );
  return isLabel ? kept.map(({ line }) => line).join(" ") : null;
}

/// ラベルの 1 行とみなす字数の上限（記号を除いた字数）
const MAX_LABEL_LENGTH = 30;

/// 太字や等幅の記号を除いた字数
function plainLength(line: string): number {
  return line.replace(/\*\*|`/g, "").length;
}

function tableBlocks(rows: string[][]): string[] {
  if (rows.length === 0) return [];
  // セルの縦棒は逃がす（CSV の取り込みと同じ。24-5）。逃がさないと列の数が区切り行と
  // 合わず、表ごと段落に崩れた
  const cells = rows.map((row) =>
    row.map((cell) => normalizeText(cell).trim().replace(/\|/g, "\\|")),
  );
  const header = `| ${cells[0].join(" | ")} |`;
  const divider = `| ${cells[0].map(() => "---").join(" | ")} |`;
  const body = cells.slice(1).map((row) => `| ${row.join(" | ")} |`);
  return [[header, divider, ...body].join("\n")];
}

/// run の書式を記号に戻して繋ぐ。
///
/// **等幅は段落の中に混ざる。** インラインコード（`` `AWS` ``）がそう
/// 書かれているので、枠ごとコードにせず記号で囲み直す。
function paragraphText(paragraph: ImportedParagraph): string {
  return mergeRuns(paragraph.runs)
    .map((run) => {
      if (!run.text.trim()) return run.text;
      const head = run.text.slice(
        0,
        run.text.length - run.text.trimStart().length,
      );
      const tail = run.text.slice(run.text.trimEnd().length);
      let body = run.text.trim();
      if (run.mono) body = `\`${body}\``;
      if (run.bold) body = `**${body}**`;
      return `${head}${body}${tail}`;
    })
    .join("");
}

/// 書式の同じ隣り合う run をまとめる（24-5）。実際の .pptx は、言語や校正の印の違い
/// だけで同じ太字が細かく割れる。1 つずつ囲むと `**太字****続き**` になり、`****` が
/// 字のまま出た
function mergeRuns(runs: readonly ImportedRun[]): ImportedRun[] {
  const merged: ImportedRun[] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && last.bold === run.bold && last.mono === run.mono) {
      merged[merged.length - 1] = { ...last, text: last.text + run.text };
    } else {
      merged.push({ ...run });
    }
  }
  return merged;
}

// ------------------------------------------------------------ .pptx を読む

/// 等幅として扱うフォント名（小文字で部分一致）。コードブロックの手掛かり。
const MONO_FONTS = [
  "consolas",
  "menlo",
  "monaco",
  "courier",
  "mono",
  "source code",
  "sf mono",
];

/// `.pptx` のバイト列からスライドの並びを取り出す。
///
/// **読めなければ空。** 1 つのスライドが読めなくても、そこだけ飛ばす
/// （取り込みを止めない）。
export async function readPptx(bytes: Uint8Array): Promise<ImportedSlide[]> {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(bytes);
  const read = async (name: string) =>
    zip.files[name] ? await zip.files[name].async("string") : null;

  const pages: { doc: Document; notes: string }[] = [];
  for (const name of await slideOrder(Object.keys(zip.files), read)) {
    const xml = await read(name);
    if (xml === null) continue;
    pages.push({
      doc: new DOMParser().parseFromString(xml, "application/xml"),
      notes: (await notesOf(name, read)) ?? "",
    });
  }
  const numbers = pageNumberShapes(pages.map(({ doc }) => doc));
  return pages.map(({ doc, notes }) => parseSlide(doc, notes, numbers));
}

/// ただの文字の枠で置いたページ番号（生成した資料に多い）。**どの枚でも同じ場所に
/// あり、枚と一緒に進む**小さな数字だけを選ぶ（33-10）。大きい字は章の番号、太字は
/// カードや手順の番号なので触らない
function pageNumberShapes(docs: readonly Document[]): Set<Element> {
  const candidates = docs.flatMap((doc, page) =>
    Array.from(doc.getElementsByTagName("p:sp")).flatMap((shape) => {
      const value = pageNumberIn(normalizeText(shapeText(shape)));
      const rect = rectOf(shape);
      const bold = shape.querySelector('[b="1"]') !== null;
      if (value === null || !rect || bold) return [];
      if (largestSize(shape) >= MIN_CHAPTER_SIZE) return [];
      return [{ page, value, place: `${rect.left},${rect.top}`, shape }];
    }),
  );
  return new Set(Array.from(runningNumbers(candidates), ({ shape }) => shape));
}

type ReadPart = (name: string) => Promise<string | null>;

/// スライドの並び。**資料（presentation.xml）が指す順**で読む（31-6）。並べ替えた
/// 資料ではファイルの番号と順序が合わず、番号順に読むと元の並びに戻った。指し先を
/// 読めなければ番号順（今までどおり）
async function slideOrder(names: string[], read: ReadPart): Promise<string[]> {
  const main = "ppt/presentation.xml";
  const presentation = await read(main);
  if (presentation !== null) {
    const targets = new Map(
      (await relationsOf(main, read))?.map((one) => [one.id, one.target]),
    );
    const doc = new DOMParser().parseFromString(
      presentation,
      "application/xml",
    );
    const listed = Array.from(doc.getElementsByTagName("p:sldId"))
      .map((one) => targets.get(one.getAttribute("r:id") ?? ""))
      .filter((name): name is string => !!name && names.includes(name));
    if (listed.length > 0) return listed;
  }
  return (
    names
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name))
      // `slide10` が `slide2` より先に来ないよう番号で並べる
      .sort((a, b) => slideNumber(a) - slideNumber(b))
  );
}

/// そのスライドの発表者ノート。**スライドが指すもの**を読む（31-6）。ノートの番号は
/// 作った順に振られ、スライドの番号とは合わない（番号で引くと別の枚に付いた）。
/// 指し先の表が無い資料だけ番号で引く
async function notesOf(slide: string, read: ReadPart): Promise<string | null> {
  const relations = await relationsOf(slide, read);
  if (relations !== null) {
    const found = relations.find((one) => one.type.endsWith("/notesSlide"));
    return found ? read(found.target) : null;
  }
  return read(`ppt/notesSlides/notesSlide${slideNumber(slide)}.xml`);
}

type Relation = { id: string; type: string; target: string };

/// 部品の指し先の表（`_rels/〜.rels`）。無ければ null
async function relationsOf(
  part: string,
  read: ReadPart,
): Promise<Relation[] | null> {
  const cut = part.lastIndexOf("/") + 1;
  const folder = part.slice(0, cut);
  const xml = await read(`${folder}_rels/${part.slice(cut)}.rels`);
  if (xml === null) return null;
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  return Array.from(doc.getElementsByTagName("Relationship")).map((one) => ({
    id: one.getAttribute("Id") ?? "",
    type: one.getAttribute("Type") ?? "",
    target: partPath(folder, one.getAttribute("Target") ?? ""),
  }));
}

/// 指し先を zip の中の名前に直す。`/` 始まりは根から、ほかは部品のあるフォルダから
function partPath(folder: string, target: string): string {
  const parts: string[] = [];
  for (const part of (target.startsWith("/") ? target : folder + target).split(
    "/",
  )) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

function slideNumber(name: string): number {
  return Number(/slide(\d+)\.xml$/.exec(name)?.[1] ?? 0);
}

/// 枠の字を行の並びで。段落の中の改行（`a:br`）でも分ける（32-5。以前は改行を
/// 見ておらず、題が「QuarterlyReport」になった）
function plainLines(paragraphs: readonly ImportedParagraph[]): string[] {
  return paragraphs.flatMap((paragraph) =>
    linesIn(paragraph.runs.map((run) => run.text).join("")),
  );
}

const shapeText = (shape: Element) => titleText(readParagraphs(shape));

/// 段落を 1 行の題にする
function titleText(paragraphs: readonly ImportedParagraph[]): string {
  return joinWords(plainLines(paragraphs));
}

/// 行を 1 行に繋ぐ。境目に空白を挟むのは**英数字どうしのときだけ**
/// （「課題への個別対応は」+「「モグラ叩き」になる」に空白を入れない）
function joinWords(lines: readonly string[]): string {
  return lines.reduce(
    (joined, line) =>
      !joined
        ? line
        : /[\x21-\x7e]$/.test(joined) && /^[\x21-\x7e]/.test(line)
          ? `${joined} ${line}`
          : `${joined}${line}`,
    "",
  );
}

/// 題とみなす枠の字数の上限（2 行に折った題まで入る長さ）
const MAX_TITLE_LENGTH = 60;

/// 題の候補になる文字の枠。字の大きさ（sz。1/100 pt）と上からの位置
type TitleCandidate = { index: number; text: string; size: number; y: number };

/// タイトル枠（placeholder）が無いスライドの題を決める（要望 2026-10-01）。
///
/// 生成した資料などは題をただの文字の枠で置いている。**いちばん大きい字の、短い
/// 枠**を題とみなす（同じ大きさなら上にある方）。章の扉の大きな「1」のような
/// 番号だけの枠と、長い文は題にしない。字の大きさが書いていなければ決めない
/// （当てずっぽうで本文を題にしない。今までどおり `##` 無し）
function guessTitle(
  candidates: readonly TitleCandidate[],
): TitleCandidate | null {
  let best: TitleCandidate | null = null;
  for (const candidate of candidates) {
    if (candidate.size <= 0) continue;
    if (
      !best ||
      candidate.size > best.size ||
      (candidate.size === best.size && candidate.y < best.y)
    ) {
      best = candidate;
    }
  }
  return best;
}

/// 章の番号とみなす字の大きさの下限（1/100 pt。28pt）。ページ番号は 10〜14pt ほど
const MIN_CHAPTER_SIZE = 2800;

/// 章の扉の大きな「2」を選ぶ（18-8）。番号だけの枠はページ番号として落としていたので、
/// 章の番号が消えた。**題以上の大きさ（かつ 28pt 以上）**の番号だけを章の番号とし、
/// いくつもあればいちばん大きいもの。タイトル枠は字の大きさを書かない（型から継ぐ）
/// ことが多いので、そのときは 28pt だけで見る
function chapterNumber(
  numbers: readonly { index: number; text: string; size: number }[],
  titleSize: number,
): { index: number; text: string } | null {
  const floor = Math.max(titleSize, MIN_CHAPTER_SIZE);
  let best: { index: number; text: string; size: number } | null = null;
  for (const number of numbers) {
    if (number.size >= floor && (!best || number.size > best.size))
      best = number;
  }
  return best;
}

/// 枠の位置と大きさ（EMU）。書いていなければ null
type Rect = { left: number; top: number; right: number; bottom: number };

function rectOf(shape: Element): Rect | null {
  // 位置は枠の a:xfrm の中から読む。名前の拡張（a:extLst の a:ext）も同じ名前なので、
  // 枠の中を丸ごと探すと取り違える
  const transform = shape.getElementsByTagName("a:xfrm")[0];
  const offset = transform?.getElementsByTagName("a:off")[0];
  const extent = transform?.getElementsByTagName("a:ext")[0];
  if (!offset || !extent) return null;
  const left = Number(offset.getAttribute("x") ?? NaN);
  const top = Number(offset.getAttribute("y") ?? NaN);
  const width = Number(extent.getAttribute("cx") ?? NaN);
  const height = Number(extent.getAttribute("cy") ?? NaN);
  if (![left, top, width, height].every(Number.isFinite)) return null;
  return { left, top, right: left + width, bottom: top + height };
}

/// 番号を付ける枠とみなす近さ（EMU。0.5 インチ）
const BADGE_REACH = 457200;
/// これより近さの差が小さければ同じ近さとみなす（EMU。0.05 インチ）。生成した資料は
/// 1 EMU ずれた位置に並ぶことがあり、その差で見出しより説明を選んでいた
const BADGE_TIE = 45720;

/// 番号の枠から見た近さ。**同じ行（縦が重なる）なら横の隙間だけ**、行が違えば
/// 縦の隙間を重く見る — 「1」の右の見出しを、すぐ下の枠より先に選ぶ
function badgeDistance(badge: Rect, target: Rect): number {
  const gapX = Math.max(
    0,
    target.left - badge.right,
    badge.left - target.right,
  );
  const gapY = Math.max(
    0,
    target.top - badge.bottom,
    badge.top - target.bottom,
  );
  const sameRow = badge.top < target.bottom && target.top < badge.bottom;
  return sameRow ? gapX : gapX + 2 * gapY;
}

/// カードや手順の頭に置いた「1」「2」の枠（太字の数字だけ）を、**いちばん近い枠の
/// 頭に付ける**（要望 2026-10-01）。1 つずつ箇条書きにすると項目が増え、書き出しで
/// 「（続き）」の枚が増えた。番号が先にまとめて並んでいる資料もあるので、順番では
/// なく位置で選ぶ。太字でない数字（ページ番号）と、近くに枠の無い番号は触らない。
/// 付けた番号の枠の位置を返す（本文から外す）
function attachBadges(
  entries: readonly {
    shape: ImportedShape;
    rect: Rect | null;
    badge: string | null;
  }[],
  skip: ReadonlySet<number>,
): Set<number> {
  const attached = new Set<number>();
  entries.forEach((entry, index) => {
    const badge = entry.rect;
    if (entry.badge === null || !badge) return;
    let best: { index: number; distance: number; drift: number } | null = null;
    for (const [at, target] of entries.entries()) {
      if (at === index || skip.has(at) || target.badge !== null) continue;
      const rect = target.rect;
      if (!rect || target.shape.kind !== "text" || target.shape.mono) continue;
      const distance = badgeDistance(badge, rect);
      if (distance > BADGE_REACH) continue;
      // 同じ近さなら、縦の中心が近い方（見出しと、その下の説明が並ぶとき）
      const drift = Math.abs(
        (rect.top + rect.bottom) / 2 - (badge.top + badge.bottom) / 2,
      );
      if (
        !best ||
        distance < best.distance - BADGE_TIE ||
        (distance <= best.distance + BADGE_TIE && drift < best.drift)
      ) {
        best = { index: at, distance, drift };
      }
    }
    if (!best) return;
    const target = entries[best.index].shape;
    if (target.kind !== "text" || target.paragraphs.length === 0) return;
    target.paragraphs[0].runs.unshift({
      text: `${entry.badge} `,
      bold: true,
      mono: false,
    });
    attached.add(index);
  });
  return attached;
}

/// 言語の札とみなす、コードの枠との隙間の上限（EMU。0.1 インチ）
const LABEL_REACH = 91440;

/// コードの枠のすぐ上に添えた言語の札（書き出しの CFG-73）を、囲みの言語に戻す
/// （32-5。以前は `- js` という箇条書きになった）。左端が揃っていて、すぐ上にある
/// 1 語だけを札とみなす。札の枠の位置を返す（本文から外す）
function attachLanguages(
  entries: readonly { shape: ImportedShape; rect: Rect | null }[],
): Set<number> {
  const attached = new Set<number>();
  for (const { shape: code, rect } of entries) {
    if (code.kind !== "text" || !code.mono || !rect) continue;
    const at = entries.findIndex(
      ({ shape, rect: label }) =>
        shape.kind === "text" &&
        !shape.mono &&
        shape.freeText === true &&
        label !== null &&
        Math.abs(label.left - rect.left) <= LABEL_REACH &&
        rect.top >= label.bottom &&
        rect.top - label.bottom <= LABEL_REACH &&
        /^[A-Za-z][\w+#.-]{0,19}$/.test(titleText(shape.paragraphs)),
    );
    const label = entries[at]?.shape;
    if (label?.kind !== "text") continue;
    code.language = titleText(label.paragraphs);
    attached.add(at);
  }
  return attached;
}

function parseSlide(
  doc: Document,
  notesXml: string,
  pageNumbers: ReadonlySet<Element>,
): ImportedSlide {
  const slide: ImportedSlide = { title: "", shapes: [], notes: "" };
  const candidates: TitleCandidate[] = [];
  const entries: {
    shape: ImportedShape;
    rect: Rect | null;
    badge: string | null;
  }[] = [];
  // 番号だけの枠（章の番号の候補。18-8）
  const numbers: { index: number; text: string; size: number }[] = [];
  let titleSize = 0;

  for (const shape of Array.from(doc.getElementsByTagName("p:sp"))) {
    if (isMargin(shape) || pageNumbers.has(shape)) continue;
    const all = readParagraphs(shape);
    const paragraphs = all.filter((paragraph) => paragraph.runs.length > 0);
    if (paragraphs.length === 0) continue;
    if (isTitle(shape)) {
      slide.title = titleText(paragraphs);
      titleSize = largestSize(shape);
      continue;
    }
    // 枠の run が全部等幅ならコードブロックとして扱う
    const mono = paragraphs.every((paragraph) =>
      paragraph.runs.every((run) => run.mono || !run.text.trim()),
    );
    const text = titleText(paragraphs);
    const lines = plainLines(paragraphs).length;
    if (
      !mono &&
      text &&
      lines <= 2 &&
      text.length <= MAX_TITLE_LENGTH &&
      !/^\d+$/.test(text) &&
      pageNumberIn(text) === null
    ) {
      candidates.push({
        index: entries.length,
        text,
        size: largestSize(shape),
        y: rectOf(shape)?.top ?? 0,
      });
    }
    const bold = paragraphs.every((paragraph) =>
      paragraph.runs.every((run) => run.bold || !run.text.trim()),
    );
    if (!mono && /^\d{1,2}$/.test(text)) {
      numbers.push({ index: entries.length, text, size: largestSize(shape) });
    }
    entries.push({
      shape: {
        kind: "text",
        paragraphs: mono ? all : paragraphs, // コードの空行は残す
        mono,
        freeText: shape.getElementsByTagName("p:ph").length === 0,
      },
      rect: rectOf(shape),
      badge: !mono && bold && /^\d{1,2}$/.test(text) ? text : null,
    });
  }
  const removed = attachLanguages(entries);
  if (!slide.title) {
    const guessed = guessTitle(
      candidates.filter((candidate) => !removed.has(candidate.index)),
    );
    if (guessed) {
      slide.title = guessed.text;
      titleSize = guessed.size;
      removed.add(guessed.index); // 題は `##` に。本文に重ねて出さない
    }
  }
  const chapter = chapterNumber(numbers, titleSize);
  if (chapter && slide.title) {
    slide.title = `${chapter.text} ${slide.title}`;
    removed.add(chapter.index);
    entries[chapter.index].badge = null; // カードの番号として他の枠に付けない
  }
  for (const index of attachBadges(entries, removed)) removed.add(index);
  entries.forEach((entry, index) => {
    if (!removed.has(index)) slide.shapes.push(entry.shape);
  });

  for (const table of Array.from(doc.getElementsByTagName("a:tbl"))) {
    const rows = Array.from(table.getElementsByTagName("a:tr")).map((row) =>
      Array.from(row.getElementsByTagName("a:tc")).map((cell) =>
        // セルに改行は置けない。CSV の取り込みと同じく空白で繋ぐ
        plainLines(readParagraphs(cell)).join(" "),
      ),
    );
    if (rows.length > 0) slide.shapes.push({ kind: "table", rows });
  }

  if (notesXml) {
    const notes = new DOMParser().parseFromString(notesXml, "application/xml");
    slide.notes = Array.from(notes.getElementsByTagName("p:sp"))
      .filter((shape) => !isMargin(shape))
      .flatMap((shape) => plainLines(readParagraphs(shape)))
      .join("\n");
  }
  return slide;
}

/// 枠の中でいちばん大きい字（sz。1/100 pt）。書いていなければ 0
function largestSize(shape: Element): number {
  let largest = 0;
  for (const style of Array.from(shape.getElementsByTagName("a:rPr"))) {
    const size = Number(style.getAttribute("sz") ?? 0);
    if (size > largest) largest = size;
  }
  return largest;
}

function isTitle(shape: Element): boolean {
  return Array.from(shape.getElementsByTagName("p:ph")).some((holder) => {
    const type = holder.getAttribute("type") ?? "";
    return type === "title" || type === "ctrTitle";
  });
}

/// 紙の余白に置く枠（フッタ・日付・スライド番号・ヘッダ）。どの枚にも同じ字が並ぶ
/// だけで中身ではない（32-5。以前は枚ごとに箇条書きになった）
const MARGIN_HOLDERS = new Set(["ftr", "dt", "sldNum", "hdr"]);

function isMargin(shape: Element): boolean {
  return Array.from(shape.getElementsByTagName("p:ph")).some((holder) =>
    MARGIN_HOLDERS.has(holder.getAttribute("type") ?? ""),
  );
}

/// 枠の中の段落。中身の無い段落（空行）も返す
function readParagraphs(shape: Element): ImportedParagraph[] {
  return Array.from(shape.getElementsByTagName("a:p")).map((paragraph) => {
    const properties = paragraph.getElementsByTagName("a:pPr")[0];
    return {
      runs: Array.from(paragraph.children).flatMap((child) => {
        // 段落の中の改行。書式の無い `\n` の 1 字として持つ
        if (child.tagName === "a:br")
          return [{ text: "\n", bold: false, mono: false }];
        if (child.tagName === "a:r") return [readRun(child)];
        // 数式などの代わりの字（mc:Fallback の中の a:r）
        return Array.from(child.getElementsByTagName("a:r"), readRun);
      }),
      level: Number(properties?.getAttribute("lvl") ?? 0),
      bulletNone:
        (properties?.getElementsByTagName("a:buNone").length ?? 0) > 0,
      centered: properties?.getAttribute("algn") === "ctr",
      ...numberingOf(properties),
    };
  });
}

/// 番号の行頭記号（33-11）。始まりを書いていなければ 1。字の形（a. ⅰ. ①）は
/// Markdown に無いので、どれも数字にする
function numberingOf(properties: Element | undefined): { numbered?: number } {
  const mark = properties?.getElementsByTagName("a:buAutoNum")[0];
  if (!mark) return {};
  return { numbered: Number(mark.getAttribute("startAt")) || 1 };
}

function readRun(run: Element): ImportedRun {
  const style = run.getElementsByTagName("a:rPr")[0];
  const typeface =
    style?.getElementsByTagName("a:latin")[0]?.getAttribute("typeface") ?? "";
  return {
    text: run.getElementsByTagName("a:t")[0]?.textContent ?? "",
    bold: style?.getAttribute("b") === "1",
    mono: MONO_FONTS.some((name) => typeface.toLowerCase().includes(name)),
  };
}

// 取り込みの共通部を、この入口からも使えるようにしておく
// （PowerPoint の取り込みを見ている人が探しに行かなくて済む）
export { isPageNumber, looksLikeHeading, normalizeText };
