import { createEvent, fireEvent } from "@testing-library/react";

/// WebKit の「変換の確定のすぐ後に、`isComposing: false` で届くキー」を打つ（T5）。
///
/// **時刻をはっきり渡す。** 判定（lib/ime）は 2 つの間が 50ms より近いかを見るので、
/// 実時間に任せると、重い機械ではテストの実行だけで 50ms を超えて落ちる
export function pressRightAfterComposition(target: Element, key: string): void {
  const at = (event: Event, timeStamp: number) => {
    Object.defineProperty(event, "timeStamp", { value: timeStamp });
    fireEvent(target, event);
  };
  at(createEvent.compositionEnd(target), 1000);
  at(createEvent.keyDown(target, { key }), 1005);
}
