// 書き出し前チェック（TASKS 8-5 の見張り / CFG-70）。
//
// **溢れているかもしれない枚を知らせるだけ。** 直すのは人の仕事で、
// こちらが勝手に削ったり縮めたりはしない（ADR-0039 の「ざっくり作って
// 手で整える」構え）。
//
// 測り方は近似（`text-width.ts`）なので、**多めに見積もる**。溢れていると
// 言って収まっているほうが、逆より困らない。

import type { Deck } from "./slides";
import type { SlideMetrics } from "./slide-grid";
import { bodyLayout, bodyNeedIn, cardFrames } from "./slide-frame";

export type Overflow = {
  /// 何枚目か（表紙を 1 枚目として数える）。
  index: number;
  title: string;
  /// 要る高さ（インチ）と、置ける高さ。
  needIn: number;
  roomIn: number;
};

/// 収まらないかもしれない枚（CFG-70）。**扉と表紙は数えない** —
/// 題だけなので溢れようがない。
export function overflowingSlides(
  deck: Deck,
  metrics: SlideMetrics,
  /// 言語の札を出すか（CFG-73。札のぶん場所を取る）
  labelCode = true,
): Overflow[] {
  const found: Overflow[] = [];
  // 表紙があるぶん、番号を 1 つずらす（画面の言い方と合わせる）
  const offset = deck.title || deck.subtitle ? 1 : 0;
  deck.slides.forEach((slide, at) => {
    if (slide.kind !== "content") return;
    // 本文に使える幅と高さは `slide-frame.ts` が決める（画像があるとき・
    // 縦の用紙のときで変わる）
    const layout = bodyLayout(metrics, slide.images.length);
    // 横並びの箱は、入りきるときだけ箱になる（箱の幅で測ってある）
    if (slide.images.length === 0 && cardFrames(slide.blocks, metrics)) return;
    const needIn = bodyNeedIn(slide.blocks, layout, labelCode, metrics);
    if (needIn > layout.bodyH) {
      found.push({
        index: at + offset + 1,
        title: slide.title,
        needIn,
        roomIn: layout.bodyH,
      });
    }
  });
  return found;
}
