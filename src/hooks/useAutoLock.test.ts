// @vitest-environment jsdom
// 自動施錠（TASKS 13-3 / ADR-0062）。解錠している間、触らないまま一定時間が過ぎたら施錠する。

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useAutoLock } from "./useAutoLock";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const MINUTE = 60_000;

describe("useAutoLock", () => {
  test("test_触らないまま時間が過ぎたら施錠する", () => {
    const onLock = vi.fn(async () => true);
    renderHook(() => useAutoLock({ unlocked: true, minutes: 5, onLock }));
    act(() => vi.advanceTimersByTime(4 * MINUTE));
    expect(onLock).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1.5 * MINUTE));
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  test("test_打っている間は施錠しない", () => {
    const onLock = vi.fn(async () => true);
    renderHook(() => useAutoLock({ unlocked: true, minutes: 5, onLock }));
    for (let i = 0; i < 4; i++) {
      act(() => vi.advanceTimersByTime(3 * MINUTE));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    }
    expect(onLock).not.toHaveBeenCalled();
  });

  test("test_スクロールだけで読んでいる間も施錠しない（33-14）", () => {
    const onLock = vi.fn(async () => true);
    renderHook(() => useAutoLock({ unlocked: true, minutes: 5, onLock }));
    for (let i = 0; i < 4; i++) {
      act(() => vi.advanceTimersByTime(3 * MINUTE));
      document.body.dispatchEvent(new Event("wheel", { bubbles: true }));
    }
    expect(onLock).not.toHaveBeenCalled();
  });

  test("test_解錠していなければ何もしない", () => {
    const onLock = vi.fn(async () => true);
    renderHook(() => useAutoLock({ unlocked: false, minutes: 5, onLock }));
    act(() => vi.advanceTimersByTime(60 * MINUTE));
    expect(onLock).not.toHaveBeenCalled();
  });

  test("test_画面を閉じて戻ってきたときも_過ぎていれば施錠する", () => {
    // スリープ中はタイマーが止まる。戻った瞬間に見る
    const onLock = vi.fn(async () => true);
    renderHook(() => useAutoLock({ unlocked: true, minutes: 5, onLock }));
    vi.setSystemTime(Date.now() + 10 * MINUTE);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(onLock).toHaveBeenCalledTimes(1);
  });

  test("test_施錠を見送ったら_触らなくても次の見回りで頼み直す（31-10）", async () => {
    // 保存できていない字があると見送る。そのまま忘れると、席を外している間ずっと開いたまま
    const onLock = vi.fn(async () => onLock.mock.calls.length >= 3);
    renderHook(() => useAutoLock({ unlocked: true, minutes: 5, onLock }));
    await act(() => vi.advanceTimersByTimeAsync(6 * MINUTE));
    expect(onLock).toHaveBeenCalledTimes(3); // 施錠できたら止む
  });
});
