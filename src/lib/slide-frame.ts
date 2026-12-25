// 枚の中の置き場所（TASKS 8-6 の土台）。
//
// **書き出しとプレビューで同じ計算を使う**（PV-01 / VA-04）。別々に組むと
// 数値がずれ、「プレビューでは収まっていたのに .pptx では溢れる」が起きて
// 原因も追えなくなる。ここが唯一の置き場所の決め手。

import {
  cardsOf,
  plainText,
  type Card,
  type Deck,
  type SlideBlock,
} from "./slides";
import type { SlideMetrics } from "./slide-grid";
import type { PptxSettings } from "./pptx-settings";
import { dayValue } from "./day";
import { wrapCount } from "./text-width";
import { xmlSafeText } from "./xml-safe";

/// 置き場所（インチ）。**中身は持たない** — 何を描くかは呼ぶ側が決める。
export type Box = { x: number; y: number; w: number; h: number };

export type Frame =
  /// 文章・箇条書き・小見出しをまとめて流す枠。
  | ({ kind: "flow"; blocks: SlideBlock[] } & Box)
  /// コードの帯。`label` は言語名（出さないときは null）。
  | ({ kind: "code"; block: SlideBlock; label: string | null } & Box)
  /// 表。
  | ({ kind: "table"; block: SlideBlock } & Box);

/// 本文と画像の割り方（GR-04）。
export type BodyLayout = {
  bodyX: number;
  bodyY: number;
  bodyW: number;
  bodyH: number;
  images: Box[];
};

/// 画像があるときの本文の幅（横の用紙。全体に対する割合）。
const BODY_RATIO_WITH_IMAGE = 0.52;
/// 縦の用紙で画像に渡す高さ（本文の高さに対する割合）。
const IMAGE_BAND = 0.42;
/// 画像どうしの隙間。
const IMAGE_GAP = 0.2;

/// 本文と画像をどう割るか。
///
/// **縦の用紙では画像を上、本文を下に積む**（GR-04）。横に並べると本文が
/// 細長い柱になって、字が縦 1 列で落ちてくる。
export function bodyLayout(
  sheet: SlideMetrics,
  imageCount: number,
): BodyLayout {
  const full = {
    bodyX: sheet.margin,
    bodyY: sheet.bodyTop,
    bodyW: sheet.contentW,
    bodyH: sheet.bodyH,
    images: [] as Box[],
  };
  if (imageCount <= 0) return full;

  if (sheet.height > sheet.width) {
    // 縦: 画像の帯を上に、本文を下に
    const bandH = sheet.bodyH * IMAGE_BAND;
    const each = bandH / imageCount;
    return {
      ...full,
      bodyY: sheet.bodyTop + bandH,
      bodyH: sheet.bodyH - bandH,
      images: Array.from({ length: imageCount }, (_, index) => ({
        x: sheet.margin,
        y: sheet.bodyTop + each * index,
        w: sheet.contentW,
        h: each - IMAGE_GAP,
      })),
    };
  }
  // 横: 本文を左、画像を右の柱に
  const bodyW = sheet.width * BODY_RATIO_WITH_IMAGE - sheet.margin * 2;
  const left = sheet.margin + bodyW + sheet.margin * 0.5;
  const width = sheet.width - left - sheet.margin;
  const each = sheet.bodyH / imageCount;
  return {
    ...full,
    bodyW,
    images: Array.from({ length: imageCount }, (_, index) => ({
      x: left,
      y: sheet.bodyTop + each * index,
      w: width,
      h: each - IMAGE_GAP,
    })),
  };
}

/// 絵を枠の中に**縦横比を保って**収める（contain）。説明（`captionH` > 0）は
/// 絵のすぐ下に付け、絵と説明をまとめて枠の真ん中に置く。大きさが読めない絵は
/// 枠いっぱい。以前は枠の大きさをそのまま絵の大きさとして渡していて、横長の
/// 写真も枠の形に引き伸ばされていた（レビュー 2026-09-28）
export function placeImage(
  box: Box,
  size: { width: number; height: number } | null,
  captionH: number,
): { image: Box; caption: Box | null } {
  const areaH = box.h - captionH;
  let w = box.w;
  let h = areaH;
  if (size && size.width > 0 && size.height > 0) {
    const scale = Math.min(box.w / size.width, areaH / size.height);
    w = size.width * scale;
    h = size.height * scale;
  }
  const x = box.x + (box.w - w) / 2;
  const y = box.y + (box.h - (h + captionH)) / 2;
  return {
    image: { x, y, w, h },
    caption:
      captionH > 0 ? { x: box.x, y: y + h, w: box.w, h: captionH } : null,
  };
}

/// 行の高さ（字の大きさの何倍か）。PowerPoint の既定に合わせる。
const LINE = 1.2;
/// 段落と段落のあいだ。
const GAP_IN = 0.12;
/// 表のセルの上下の余白（PowerPoint の既定の内側余白ぶん）。行の高さは
/// 字だけで決まらない — これを見ないと 4 行の表を 1 インチに押し込む
const TABLE_CELL_PAD_IN = 0.1;
/// 表のセルの左右の余白（片側。pptxgenjs の既定）
const TABLE_CELL_SIDE_IN = 0.1;

/// 1 枚ぶんの高さを見積もる（インチ）。**枠を置く側・枚を割る側（8-5）・
/// 見張り（CFG-70）が同じ物差しを使う** — 別々に測ると「割ったのに溢れて
/// いる」「置いたら溢れた」が起きる（実機報告 2026-09-08: 本文の枠を固定の
/// 割合で置いていて、コードと表が紙の下からはみ出た）。
///
/// 測り方は近似（`text-width.ts`）なので、**多めに見積もる**。溢れていると
/// 言って収まっているほうが、逆より困らない。
export function estimateHeightIn(
  blocks: readonly SlideBlock[],
  widthIn: number,
  metrics: SlideMetrics,
): number {
  let total = 0;
  for (const block of blocks) {
    if (block.kind === "code") {
      // 長い行は枠の中で折り返す（32-8。行の数だけを見て溢れを見落としていた）
      const inner = widthIn - (metrics.sizes.codeMargin * 2) / 72;
      const lines = wrapCount(block.text, inner, metrics.points.code, true);
      total += (lines * metrics.points.code * LINE) / 72 + GAP_IN * 2;
      continue;
    }
    if (block.kind === "table") {
      total += tableHeightIn(block.rows, widthIn, metrics) + GAP_IN;
      continue;
    }
    const points =
      block.kind === "heading" ? metrics.points.heading : metrics.points.body;
    const lines = wrapCount(plainText(block.runs), widthIn, points);
    total += (lines * points * LINE) / 72 + GAP_IN;
  }
  return total;
}

/// 表の高さ。列は同じ幅で割られ、**行の高さはいちばん折り返すセル**で決まる（32-8）
function tableHeightIn(
  rows: Extract<SlideBlock, { kind: "table" }>["rows"],
  widthIn: number,
  metrics: SlideMetrics,
): number {
  const columns = Math.max(1, ...rows.map((row) => row.length));
  const inner = widthIn / columns - TABLE_CELL_SIDE_IN * 2;
  const points = metrics.points.table;
  let total = 0;
  for (const row of rows) {
    const lines = Math.max(
      1,
      ...row.map((cell) => wrapCount(plainText(cell), inner, points)),
    );
    total += (lines * points * LINE) / 72 + TABLE_CELL_PAD_IN;
  }
  return total;
}

/// 1 枚の本文に要る高さ。言語の札（`labelCode`）のぶんも数える（32-8）
export function bodyNeedIn(
  blocks: readonly SlideBlock[],
  layout: BodyLayout,
  labelCode: boolean,
  metrics: SlideMetrics,
): number {
  const labels = blocks.filter(
    (block) => block.kind === "code" && labelCode && block.language,
  ).length;
  return estimateHeightIn(blocks, layout.bodyW, metrics) + labels * LABEL_H;
}

/// 横並びの箱（TASKS 5-4）の置き場所。中の見出しと本文の枠も持つ
export type CardFrame = { card: Card; box: Box; heading: Box; body: Box };

/// 小見出しごとの箱を並べる。箱にしない枚は null。
///
/// **箱は同じ幅で割る** — 中身の量で幅を変えると、資料ごとに並びが揺れて
/// 落ち着かない。**縦の用紙では縦に積む**（GR-04）。横に 3 つ並べると 1 つが
/// 細長い帯になって、字が縦 1 列で落ちてくる。
///
/// **箱に入りきらない量なら箱にしない**（32-8）。以前は全幅で測っていて、箱から
/// 溢れても見張りが黙っていた。縦に流せば、収まらないぶんは次の枚へ送れる
export function cardFrames(
  blocks: readonly SlideBlock[],
  sheet: SlideMetrics,
): CardFrame[] | null {
  const cards = cardsOf(blocks);
  if (!cards) return null;
  const gap = sheet.gutter * 1.5;
  const stacked = sheet.height > sheet.width;
  const room = sheet.bodyH - sheet.gutter * 2;
  const share = (total: number) =>
    (total - gap * (cards.length - 1)) / cards.length;
  const w = stacked ? sheet.contentW : share(sheet.contentW);
  const h = stacked ? share(room) : room;
  const frames = cards.map((card, index) => {
    const x = sheet.margin + (stacked ? 0 : (w + gap) * index);
    const y = sheet.bodyTop + (stacked ? (h + gap) * index : 0);
    const inner = {
      x: x + sheet.sizes.cardPad,
      w: w - sheet.sizes.cardPad * 2,
    };
    // 見出しの下から本文を置く。別々の倍率で決めると、縦の用紙で重なった（32-8）
    const headingY = y + sheet.gutter;
    const bodyY = headingY + sheet.sizes.cardHeadingH + sheet.gutter / 4;
    return {
      card,
      box: { x, y, w, h },
      heading: { ...inner, y: headingY, h: sheet.sizes.cardHeadingH },
      body: { ...inner, y: bodyY, h: y + h - sheet.gutter - bodyY },
    };
  });
  const fits = frames.every(
    ({ card, heading, body }) =>
      wrapCount(plainText(card.heading), heading.w, sheet.points.heading) ===
        1 && estimateHeightIn(card.blocks, body.w, sheet) <= body.h,
  );
  return fits ? frames : null;
}

/// フッタに出す字。**空なら題名**（今までどおり）。日付は末尾に足す。
export function footerText(
  deck: Deck,
  footer: PptxSettings["footer"],
  today = new Date(),
): string {
  // 設定から来る字も XML に入る。制御文字を落とす（24-4）
  const base = xmlSafeText(footer.text) || deck.title;
  if (!footer.showDate) return base;
  const day = dayValue(today);
  return base ? `${base}　${day}` : day;
}

/// 本文の枠を上から順に置く。`pptx.ts` もプレビューもこれを描く。
///
/// **枠の高さは中身の分だけ**（`estimateHeightIn` と同じ物差し）。文章だけの
/// 枚は従来どおり本文の高さいっぱいに 1 枠。コードや表が続く枚では、文章の
/// 枠を測った高さにして、その直後からコード・表を積む。
export function bodyFrames(
  blocks: readonly SlideBlock[],
  layout: BodyLayout,
  labelCode: boolean,
  metrics: SlideMetrics,
): Frame[] {
  const frames: Frame[] = [];
  const flow = blocks.filter(
    (block) => block.kind !== "code" && block.kind !== "table",
  );
  const mixed = flow.length < blocks.length;
  let top = layout.bodyY;
  if (flow.length > 0) {
    const h = mixed
      ? estimateHeightIn(flow, layout.bodyW, metrics)
      : layout.bodyH;
    frames.push({
      kind: "flow",
      blocks: flow,
      x: layout.bodyX,
      y: top,
      w: layout.bodyW,
      h,
    });
    top += h;
  }
  for (const block of blocks) {
    if (block.kind === "code") {
      const label = labelCode && block.language ? block.language : null;
      if (label) top += LABEL_H;
      const h = estimateHeightIn([block], layout.bodyW, metrics);
      frames.push({
        kind: "code",
        block,
        label,
        x: layout.bodyX,
        y: top,
        w: layout.bodyW,
        h,
      });
      top += h;
    } else if (block.kind === "table") {
      const h = estimateHeightIn([block], layout.bodyW, metrics);
      frames.push({
        kind: "table",
        block,
        x: layout.bodyX,
        y: top,
        w: layout.bodyW,
        h,
      });
      top += h;
    }
  }
  return frames;
}

/// 言語名の帯の高さ（`code` の枠は**そのぶん下がる**）。
export const LABEL_H = 0.24;
