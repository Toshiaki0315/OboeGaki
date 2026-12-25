// 情報密度で枚を割る（TASKS 8-5 / CFG-41 / 42 / 43 / 46）。
//
// **溢れは許さない**（CFG-46）。「詳しく」を選んでも、収まらないぶんは
// 次の枚へ送る — 字を勝手に縮めたり、書いた文を削ったりはしない
// （ADR-0039 の「ざっくり作って手で整える」構えを崩さない）。
//
// 物差しは見張り（`slide-lint.ts`）と同じものを使う。別々に測ると
// 「割ったのに溢れている」が起きる。

import type { Deck, Slide, SlideBlock } from "./slides";
import { plainText, diagramsAsImages, splitDeck } from "./slides";
import type { SlideMetrics } from "./slide-grid";
import type { PptxSettings } from "./pptx-settings";
import { bodyLayout, bodyNeedIn, cardFrames } from "./slide-frame";

/// 設定に合わせて枚を割り直す。**扉と表紙は触らない。**
export function splitForDensity(
  deck: Deck,
  settings: PptxSettings,
  metrics: SlideMetrics,
): Deck {
  const slides: Slide[] = [];
  for (const slide of deck.slides) {
    if (slide.kind !== "content") {
      slides.push(slide);
      continue;
    }
    slides.push(...splitOne(slide, settings, metrics));
  }
  return { ...deck, slides };
}

function splitOne(
  slide: Slide,
  settings: PptxSettings,
  metrics: SlideMetrics,
): Slide[] {
  const { density, maxBulletItems, continuationSuffix } = settings.layout;
  // 要点のみ: 段落は発表者ノートへ回す（CFG-45 の言い方どおりの動き）
  let blocks = slide.blocks;
  let notes = slide.notes;
  if (density === "sparse") {
    const moved = blocks.filter((block) => block.kind === "paragraph");
    blocks = blocks.filter((block) => block.kind !== "paragraph");
    // **既定は残す**（CFG-60）。切ったときは書き出したスライドから消える
    // ——ノートの本文は消えない（.md は触っていない）
    if (settings.notes.keepOriginalText) {
      const said = moved.map((block) => plainText(block.runs)).join("\n");
      if (said) notes = notes ? `${notes}\n${said}` : said;
    }
  }
  const layout = bodyLayout(metrics, slide.images.length);
  // 横並びの箱に収まるなら、縦に積むと溢れる量でも 1 枚でよい（32-8）
  const fits = (page: SlideBlock[]) =>
    (slide.images.length === 0 && cardFrames(page, metrics) !== null) ||
    bodyNeedIn(page, layout, settings.decoration.codeLanguageLabel, metrics) <=
      layout.bodyH;

  // 1 枚ぶんずつ詰めていく。**必ず 1 つは載せる** — 載せられないものが
  // あっても、そこで止まると枚が無限に増える
  const pages: SlideBlock[][] = [];
  let page: SlideBlock[] = [];
  let bullets = 0;
  const flush = () => {
    if (page.length > 0) pages.push(page);
    page = [];
    bullets = 0;
  };
  for (const block of blocks) {
    const tooMany =
      block.kind === "bullet" && bullets + 1 > Math.max(1, maxBulletItems);
    const tooTall = page.length > 0 && !fits([...page, block]);
    if (tooMany || tooTall) {
      // 枚の終わりの小見出しは、中身と一緒に次の枚へ送る（33-9）
      let end = page.length;
      while (end > 0 && page[end - 1].kind === "heading") end -= 1;
      const headings = page.splice(end);
      flush();
      // 小見出しを足すと入らないだけなら分ける。1 つで溢れる塊なら、分けても
      // 溢れは消えないので小見出しと並べる
      if (headings.length > 0 && !fits([...headings, block]) && fits([block])) {
        pages.push(headings);
      } else page = headings;
    }
    page.push(block);
    if (block.kind === "bullet") bullets += 1;
  }
  flush();
  if (pages.length === 0) pages.push([]);

  return pages.map((blocksOfPage, index) => ({
    ...slide,
    // **続きの枚には印を付ける**（CFG-43）。同じ題が並ぶと、資料を配った
    // ときにどれが続きなのか分からない
    title: index === 0 ? slide.title : `${slide.title}${continuationSuffix}`,
    blocks: blocksOfPage,
    // 画像と発表者ノートは最初の枚に置く（続きへ写すと二重に出る）
    images: index === 0 ? slide.images : [],
    notes: index === 0 ? notes : "",
  }));
}

/// デッキを組む: 見出しで分ける → Mermaid を絵に → 量で割る（CFG-40 / CFG-46）。
/// App（書き出し）・設定画面（見直し）・プレビューが同じ 3 行を各自で書いていた
/// （19-3）。順序を変えるならここだけ。`canDraw` は描けた図（描けない図はコードのまま）
export function buildDeck(
  text: string,
  settings: PptxSettings,
  metrics: SlideMetrics,
  canDraw: (source: string) => boolean = () => true,
  embeds?: ReadonlyMap<string, string>,
): Deck {
  return splitForDensity(
    diagramsAsImages(
      splitDeck(text, settings.layout.splitLevel, embeds),
      canDraw,
    ),
    settings,
    metrics,
  );
}
