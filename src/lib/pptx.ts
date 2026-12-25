// PowerPoint への書き出し（TASKS 4-5 / F-5）。
//
// **ざっくり作って手で整える**前提。凝ったレイアウトは狙わない
// （参照実装 editor/pptx_export.py と同じ構え）。
//
// 割り方は lib/slides.ts（F-4）が決めていて、ここは組み立てだけを持つ。
// 置き方もユーザーと決めたものを引き継ぐ:
// **`#` は表紙、`##` ごとに 1 枚、画像は右側。**
//
// **書き出しは止めない。** 画像が読めなくても、そこだけ飛ばしてファイルを
// 作る。1 枚のリンク切れで書き出せないほうが困る。
//
// pptxgenjs は大きいので動的 import にする（図 = ADR-0037 と同じ）。

import type JSZip from "jszip";
import type { CodeRun } from "./export-code";
import { codeKey } from "./export-html";
import {
  type Deck,
  type Run,
  type SlideBlock,
  type SlideImage,
  UNTITLED,
} from "./slides";
import { DEFAULT_SLIDE_THEME, type SlideTheme } from "./slide-theme";
import {
  applyThemeParts,
  paintOn,
  themeParts,
  withLightNotes,
  withPaper,
  type Paint,
  type ThemeParts,
} from "./slide-template";
import { slideMetrics, type SlideMetrics } from "./slide-grid";
import {
  bodyFrames,
  bodyLayout,
  cardFrames,
  footerText,
  LABEL_H,
  type CardFrame,
  placeImage,
  type BodyLayout,
} from "./slide-frame";
import { dataUrlDimensions, missingImageText } from "./image-bytes";
import { DEFAULT_PPTX_SETTINGS } from "./pptx-settings";
import { escapeHtml } from "./html-escape";

/// 用紙の名前（`defineLayout` に渡す。GR-06）
const LAYOUT_NAME = "OBOEGAKI_PAGE";
/// PowerPoint の箇条書きは 0〜8 段
const MAX_LEVEL = 8;
/// 共通の体裁の名前（スライド番号とフッタを載せる）
const MASTER = "OBOEGAKI_MASTER";

/// 画像を data URL へ解決する（読めなければ null）。vault を知っている
/// 呼び出し側の仕事。
export type ImageResolver = (url: string) => Promise<string | null>;

/// デッキを `.pptx` にして base64 で返す。
/// 書き出しの体裁（環境設定 8-1 から来る。TASKS 8-2）。
///
/// **画面の設定をそのまま渡さない。** ここが要るのは「今の書き出しが
/// 実際に使う値」だけで、増やすときは使う側と一緒に増やす。
export type PptxOptions = {
  footer: { pageNumber: boolean; text: string; showDate: boolean };
  decoration: { imageCaption: boolean; codeLanguageLabel: boolean };
  /// 日付を出すときの「今日」。テストで固定できるように受け取る。
  today?: Date;
  /// 用紙と余白と字の大きさ（8-3）。**唯一の入口は `slideMetrics()`**。
  metrics: SlideMetrics;
  /// コードの字句ごとの色分け（TASKS 12-12）。鍵は `codeKey(言語, 本文)`。
  /// 字句の解析は非同期なので、呼ぶ側が先に済ませて渡す（図と同じ手口）。
  /// 無ければ単色
  codeRuns?: Map<string, CodeRun[]>;
};

export const DEFAULT_PPTX_OPTIONS: PptxOptions = {
  footer: { pageNumber: true, text: "", showDate: false },
  decoration: { imageCaption: false, codeLanguageLabel: true },
  metrics: slideMetrics(DEFAULT_PPTX_SETTINGS),
};

export async function buildPptx(
  deck: Deck,
  resolveImage: ImageResolver,
  /// ノートの front matter から読んだ見た目（TASKS 5-5）
  given: SlideTheme = DEFAULT_SLIDE_THEME,
  /// テンプレートから借りた配色と書体（TASKS 5-6 / ADR-0045 案 A）
  borrowed: ThemeParts | null = null,
  options: PptxOptions = DEFAULT_PPTX_OPTIONS,
): Promise<string> {
  const { default: PptxGenJS } = await import("pptxgenjs");
  const pptx = new PptxGenJS();
  // **用紙は設定から**（GR-01 / GR-06）。`LAYOUT_16x9` は 10in なので使わない
  const sheet = options.metrics;
  pptx.defineLayout({
    name: LAYOUT_NAME,
    width: sheet.width,
    height: sheet.height,
  });
  pptx.layout = LAYOUT_NAME;
  // **書体名は逃がしてから渡す**（24-5）。pptxgenjs は書体名をそのまま属性に置くので、
  // `&` や `"` の入った名前で開けないファイルになった
  const theme: Look = {
    ...given,
    ...paintOn(borrowed, given.accent),
    font: escapeHtml(given.font),
    mono: escapeHtml(given.mono),
  };
  // 書体は全体の既定に置く（枠ごとに書くと、あとで足した枠で付け忘れる）
  if (theme.font) {
    pptx.theme = { headFontFace: theme.font, bodyFontFace: theme.font };
  }
  // 共通の体裁（TASKS 5-3）。**ページ番号とフッタは全部の枚に要る** —
  // 手で足すと抜けが出る。pptxgenjs はテンプレートの .pptx を読めないので、
  // マスタはここで組む（ADR-0039 の道具立ての制約）
  pptx.defineSlideMaster({
    title: MASTER,
    objects: [
      {
        line: {
          x: sheet.margin,
          y: sheet.footerLineY,
          w: sheet.width - sheet.margin * 2,
          h: 0,
          line: { color: "bg2", width: 0.75 },
        },
      },
      ...(footerText(deck, options.footer, options.today)
        ? [
            {
              text: {
                text: footerText(deck, options.footer, options.today),
                options: {
                  x: sheet.margin,
                  y: sheet.footerY,
                  w: sheet.width / 2,
                  h: sheet.sizes.footerH,
                  fontSize: sheet.points.footer,
                  color: "tx2",
                },
              },
            },
          ]
        : []),
    ],
    // ページ番号は出さない設定にもできる（CFG-50）。**表紙と扉には
    // 出さない**という決まりは pptxgenjs のマスタでは表せないので、
    // 今は全枚に出す（CFG-53 は用紙の作り直しと一緒に見直す）
    ...(options.footer.pageNumber
      ? {
          slideNumber: {
            x: sheet.width - sheet.margin - sheet.gutter * 3,
            y: sheet.footerY,
            w: sheet.gutter * 3,
            h: sheet.sizes.footerH,
            align: "right" as const,
            fontSize: sheet.points.footer,
            color: "tx2",
          },
        }
      : {}),
  });

  // **字の色の既定はテーマの文字色**（34-23 / ADR-0045）。枚ごとに置く — 指定の無い字を
  // pptxgenjs は黒の固定で書くので、暗いテーマに替えると読めなくなる
  const addSlide = (masterName?: string): Page => {
    const page = pptx.addSlide(masterName ? { masterName } : undefined);
    page.color = TEXT;
    return page;
  };

  if (deck.title || deck.subtitle) {
    const cover = addSlide();
    cover.addText(deck.title || UNTITLED, {
      x: sheet.margin,
      y: sheet.coverTitleY,
      w: sheet.width - sheet.margin * 2,
      h: sheet.titleH * 1.4,
      fontSize: sheet.points.coverTitle,
      bold: true,
    });
    if (deck.subtitle) {
      cover.addText(deck.subtitle, {
        x: sheet.margin,
        y: sheet.coverSubtitleY,
        w: sheet.width - sheet.margin * 2,
        h: sheet.titleH,
        fontSize: sheet.points.subtitle,
        color: "tx2", // テーマの副色（テンプレートに追従する）
      });
    }
    if (deck.notes) cover.addNotes(deck.notes);
  }

  for (const slide of deck.slides) {
    // 扉は題だけを大きく真ん中に（TASKS 5-3）
    if (slide.kind === "section") {
      const divider = addSlide(MASTER);
      divider.addText(slide.title, {
        x: sheet.margin,
        y: sheet.height / 2 - sheet.titleH / 2,
        w: sheet.width - sheet.margin * 2,
        h: sheet.sizes.dividerH,
        fontSize: sheet.points.divider,
        bold: true,
        align: "center",
        valign: "middle",
      });
      if (slide.notes) divider.addNotes(slide.notes);
      continue;
    }
    const page = addSlide(MASTER);
    page.addText(slide.title, {
      x: sheet.margin,
      y: sheet.titleY,
      w: sheet.width - sheet.margin * 2,
      h: sheet.titleH,
      fontSize: sheet.points.title,
      bold: true,
      color: theme.heading,
    });
    // 本文と画像の割り方は `slide-frame.ts` が決める（**縦の用紙では
    // 画像が上に来る** = GR-04。プレビューも同じ計算を使う）
    const images = await embedImages(slide.images, resolveImage);
    const layout = bodyLayout(sheet, images.length);
    // 小見出しが 2 つ以上あれば横並びの箱にする（TASKS 5-4）
    const cards = images.length === 0 ? cardFrames(slide.blocks, sheet) : null;
    if (cards) placeCards(page, cards, theme, sheet);
    else
      placeBlocks(
        page,
        slide.blocks,
        layout,
        theme,
        sheet,
        options.decoration.codeLanguageLabel,
        options.codeRuns,
      );
    placeImages(page, images, layout, sheet, options.decoration.imageCaption);
    if (slide.notes) page.addNotes(slide.notes);
  }
  const built = (await pptx.write({ outputType: "base64" })) as string;
  return borrowed ? await paintWith(built, borrowed) : built;
}

/// 出来上がった `.pptx` のテーマとマスタを、借りた配色と書体で塗り替える。
///
/// **後段で入れ替える。** pptxgenjs には配色を入れる口が無い
/// （`pptx.theme` は書体だけ。ADR-0045 の実測）。
/// 失敗したら**そのまま返す** — テンプレートが読めないだけで書き出せなく
/// なるほうが困る。
async function paintWith(base64: string, parts: ThemeParts): Promise<string> {
  try {
    const { default: JSZip } = await import("jszip");
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const file = zip.file(THEME_PATH);
    if (!file) return base64;
    zip.file(THEME_PATH, applyThemeParts(await file.async("string"), parts));
    const master = await zip.file(MASTER_PATH)?.async("string");
    if (master) zip.file(MASTER_PATH, withPaper(master));
    const notes = await zip.file(NOTES_PATH)?.async("string");
    if (notes) zip.file(NOTES_PATH, withLightNotes(notes, parts));
    return await zip.generateAsync({ type: "base64" });
  } catch {
    return base64;
  }
}

/// テンプレート（`.pptx` の中身）から借りるところを読む。読めなければ null。
export async function readTemplateTheme(
  bytes: Uint8Array,
): Promise<ThemeParts | null> {
  try {
    const { default: JSZip } = await import("jszip");
    const zip = await JSZip.loadAsync(bytes);
    const file = zip.file(THEME_PATH);
    if (!file) return null;
    return themeParts(await file.async("string"), await masterOf(zip));
  } catch {
    return null; // zip ですらない・壊れている
  }
}

/// 借りるテーマを使っているマスタ。無ければ空（明るい割り当てのまま）
async function masterOf(zip: JSZip): Promise<string> {
  for (const rels of zip.file(/^ppt\/slideMasters\/_rels\/[^/]+\.rels$/)) {
    if (!(await rels.async("string")).includes("/theme1.xml")) continue;
    const path = rels.name.replace("_rels/", "").replace(/\.rels$/, "");
    return (await zip.file(path)?.async("string")) ?? "";
  }
  return "";
}

const THEME_PATH = "ppt/theme/theme1.xml";
const MASTER_PATH = "ppt/slideMasters/slideMaster1.xml";
const NOTES_PATH = "ppt/notesMasters/notesMaster1.xml";

/// 画像を data URL に解決する。**説明も一緒に運ぶ**（CFG-72）。読めないものは
/// 絵の場所に説明を字で置く（33-13。書き出しは止めない）。
type Placed = { data: string | null; alt: string; url: string };

async function embedImages(
  images: readonly SlideImage[],
  resolveImage: ImageResolver,
): Promise<Placed[]> {
  const found: Placed[] = [];
  for (const image of images) {
    found.push({ ...image, data: await resolveImage(image.url) });
  }
  return found;
}

type Page = ReturnType<
  InstanceType<typeof import("pptxgenjs").default>["addSlide"]
>;

/// テーマの文字色
const TEXT = "tx1";

/// 選んだ見た目と、紙の明るさで決まる塗り方
type Look = SlideTheme & Paint;

/// 装飾つきの 1 かたまりを pptxgenjs の形に直す（TASKS 5-1）。
///
/// **書いた装飾をそのまま渡す。** 素の文字にすると、書いた人が PowerPoint
/// 側で付け直すことになる。等幅はインラインコードの印。
function textRun(run: Run, base: object, theme: Look) {
  return {
    text: run.text,
    options: {
      ...base,
      ...(run.bold ? { bold: true } : {}),
      ...(run.italic ? { italic: true } : {}),
      ...(run.strike ? { strike: true } : {}),
      ...(run.code ? { fontFace: theme.mono } : {}),
      ...(run.link ? { hyperlink: { url: run.link } } : {}),
      ...(run.highlight ? theme.marker : {}),
      ...(run.color ? { color: run.color } : {}),
    },
  };
}

/// 横並びの箱（TASKS 5-4）を描く。置き場所は `slide-frame.ts` の cardFrames
function placeCards(
  page: Page,
  frames: CardFrame[],
  theme: Look,
  sheet: SlideMetrics,
): void {
  for (const { card, box, heading, body } of frames) {
    page.addShape("roundRect", {
      ...box,
      fill: { color: "bg2" },
      rectRadius: sheet.sizes.cardRadius,
    });
    page.addText(
      card.heading.map((run, at) =>
        textRun(
          run,
          {
            fontSize: sheet.points.heading,
            bold: true,
            color: theme.heading,
            ...(card.align ? { align: card.align } : {}),
            ...(at === card.heading.length - 1 ? { breakLine: true } : {}),
          },
          theme,
        ),
      ),
      { ...heading, valign: "top" },
    );
    const runs = flowRuns(card.blocks, theme, sheet);
    if (runs.length > 0) page.addText(runs, { ...body, valign: "top" });
  }
}

/// PowerPoint の番号の始まりに置ける範囲（buAutoNum の startAt）
const MAX_START = 32767;

/// 番号付きリストの**始まりの番号**を項目ごとに答える（32-9。番号の無い項目は null）。
///
/// PowerPoint は、始まりの同じ段落が続くあいだ自分で数える。同じ並びには同じ始まりを
/// 渡す — 項目ごとの番号を始まりにすると、向こうで項目を足しても後ろの番号が動かない。
/// 枚や箱をまたいだ続きは、その番号から始める
function numbering(): (block: SlideBlock) => number | null {
  // 階層ごとの、いま数えている並び
  let running: { start: number; next: number }[] = [];
  return (block) => {
    if (block.kind !== "bullet") {
      running = []; // 段落が挟まると、PowerPoint は数え直す
      return null;
    }
    running.length = Math.min(running.length, block.level + 1);
    if (block.number === undefined) {
      delete running[block.level];
      return null;
    }
    const last = running[block.level];
    const start = last?.next === block.number ? last.start : block.number;
    running[block.level] = { start, next: block.number + 1 };
    return Math.min(Math.max(1, start), MAX_START);
  };
}

/// 文章・箇条書き・小見出しを 1 つの枠に流す形に直す。
function flowRuns(
  blocks: readonly SlideBlock[],
  theme: Look,
  sheet: SlideMetrics,
) {
  const listed = numbering();
  return blocks.flatMap((block) => {
    if (block.kind === "code" || block.kind === "table") return [];
    const heading = block.kind === "heading";
    const start = listed(block);
    return block.runs.map((run, index) =>
      textRun(
        run,
        {
          fontSize: heading ? sheet.points.heading : sheet.points.body,
          ...(heading ? { bold: true, color: theme.heading } : {}),
          // 寄せ（22-5）。段落の props は行の頭の run から読まれるので、全部に付ける
          ...("align" in block && block.align ? { align: block.align } : {}),
          ...(index === 0 && block.kind === "bullet"
            ? {
                bullet:
                  start === null
                    ? true
                    : { type: "number" as const, numberStartAt: start },
                indentLevel: Math.min(block.level, MAX_LEVEL),
              }
            : {}),
          ...(index === block.runs.length - 1 ? { breakLine: true } : {}),
        },
        theme,
      ),
    );
  });
}

function placeBlocks(
  page: Page,
  blocks: SlideBlock[],
  layout: BodyLayout,
  theme: Look,
  sheet: SlideMetrics,
  labelCode = DEFAULT_PPTX_OPTIONS.decoration.codeLanguageLabel,
  codeRuns?: Map<string, CodeRun[]>,
): void {
  // 置き場所は `slide-frame.ts` が決める（プレビューと同じ計算 = PV-01）
  for (const frame of bodyFrames(blocks, layout, labelCode, sheet)) {
    if (frame.kind === "flow") {
      page.addText(flowRuns(frame.blocks, theme, sheet), {
        x: frame.x,
        y: frame.y,
        w: frame.w,
        h: frame.h,
        valign: "top",
      });
    } else if (frame.kind === "code" && frame.block.kind === "code") {
      // 言語名を小さく添える（CFG-73）。**書いていないときは足さない**
      if (frame.label) {
        page.addText(frame.label, {
          x: frame.x,
          y: frame.y - LABEL_H,
          w: frame.w,
          h: LABEL_H - sheet.sizes.labelGap,
          fontSize: sheet.points.label,
          color: "tx2",
        });
      }
      // 字句ごとの色分けが渡っていれば run に割る（TASKS 12-12）。
      // 無ければ今までどおりの単色
      const runs = codeRuns?.get(
        codeKey(frame.block.language, frame.block.text),
      );
      const codeText = runs
        ? runs.map((run) => ({
            text: run.text,
            options: {
              ...(run.cls && theme.code[run.cls]
                ? { color: theme.code[run.cls] }
                : {}),
              ...(run.breakLine ? { breakLine: true } : {}),
            },
          }))
        : frame.block.text;
      page.addText(codeText, {
        x: frame.x,
        y: frame.y,
        w: frame.w,
        h: frame.h,
        fontSize: sheet.points.code,
        fontFace: theme.mono,
        fill: { color: "bg2" },
        color: "tx1",
        valign: "top",
        // 字が縁にくっつくと窮屈に見える（画面の帯と同じ考え方）
        margin: sheet.sizes.codeMargin,
      });
    } else if (frame.kind === "table" && frame.block.kind === "table") {
      const { rows: cells, aligns } = frame.block;
      if (cells.length === 0) continue;
      // **見出しの行を塗る**（TASKS 5-2）。1 行目が見出しなのは
      // Markdown の表の決まりで、区切り行は slides.ts が落としている。
      // セルの中身は run ごと（太字・斜体・等幅・色。記号は出さない）
      const rows = cells.map((row, index) =>
        row.map((cell, column) => ({
          text: cell.flatMap(cellLines).map(({ run, breakBefore }) => ({
            text: run.text,
            options: {
              ...(breakBefore ? { softBreakBefore: true } : {}),
              // 表は枚の既定の色を見ない（34-23）。見出しの行はセルの色、リンクは
              // テーマのリンクの色に任せる
              ...(index > 0 && !run.link ? { color: TEXT } : {}),
              ...(run.bold || index === 0 ? { bold: true } : {}),
              ...(run.italic ? { italic: true } : {}),
              ...(run.strike ? { strike: "sngStrike" as const } : {}),
              ...(run.code ? { fontFace: theme.mono } : {}),
              ...(run.link ? { hyperlink: { url: run.link } } : {}),
              ...(run.highlight ? theme.marker : {}),
              ...(run.color ? { color: run.color } : {}),
            },
          })),
          options: {
            ...(index === 0
              ? {
                  bold: true,
                  color: theme.onAccent,
                  fill: { color: theme.accent },
                }
              : index % 2 === 0
                ? { fill: { color: "bg2" } } // 縞にして行を追いやすく
                : {}),
            // 区切り行の `:` で決めた列の揃え（31-9）
            ...(aligns?.[column] ? { align: aligns[column] } : {}),
          },
        })),
      );
      page.addTable(rows, {
        x: frame.x,
        y: frame.y,
        w: frame.w,
        fontSize: sheet.points.table,
        border: { pt: 0.5, color: "bg2" },
        autoPage: false,
      });
    }
  }
}

/// セルの中の改行（`<br>`。ADR-0028）で run を分ける。改行の後ろの run に印を付ける
function cellLines(run: Run): { run: Run; breakBefore: boolean }[] {
  return run.text.split("\n").map((text, index) => ({
    run: { ...run, text },
    breakBefore: index > 0,
  }));
}

function placeImages(
  page: Page,
  images: readonly Placed[],
  layout: BodyLayout,
  sheet: SlideMetrics,
  caption = DEFAULT_PPTX_OPTIONS.decoration.imageCaption,
): void {
  images.forEach(({ data, alt, url }, index) => {
    const box = layout.images[index];
    if (!box) return;
    if (!data) {
      page.addText(missingImageText(alt, url), {
        ...box,
        fontSize: sheet.points.caption,
        color: "tx2",
        align: "center",
        valign: "middle",
      });
      return;
    }
    // 説明を出すぶんだけ絵を縮める（重ねると字が読めない）
    const captionH =
      caption && alt ? sheet.points.body / 72 + sheet.sizes.captionPad : 0;
    // 縦横比は自分で合わせて、その大きさで置く。pptxgenjs の sizing（contain）は
    // 渡した w / h を絵の大きさとみなすので、枠の大きさを渡すと引き伸ばしになる
    const placed = placeImage(box, dataUrlDimensions(data), captionH);
    page.addImage({ data, ...placed.image });
    if (!placed.caption) return;
    page.addText(alt, {
      ...placed.caption,
      fontSize: sheet.points.caption,
      color: "tx2",
      align: "center",
    });
  });
}
