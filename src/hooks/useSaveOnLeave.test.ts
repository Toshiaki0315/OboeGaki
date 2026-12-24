// @vitest-environment jsdom
// フォーカスが外れる・隠れる・窓を閉じるときに書き切る（spec §7.4 / 24-1）。
// 以前はどれも受けておらず、打って 0.8 秒以内に Cmd+Q や窓を閉じると最後の字が消えた

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

let closeHandler: (() => Promise<boolean>) | null = null;
vi.mock("../lib/ipc", () => ({
  onMainWindowCloseRequested: vi.fn((handler: () => Promise<boolean>) => {
    closeHandler = handler;
    return () => {
      closeHandler = null;
    };
  }),
}));

import { useSaveOnLeave } from "./useSaveOnLeave";

const mayClose = vi.fn(() => Promise.resolve(true));

beforeEach(() => {
  closeHandler = null;
  mayClose.mockReset().mockResolvedValue(true);
});

describe("useSaveOnLeave", () => {
  test("test_フォーカスが外れたら書き切る", () => {
    const flush = vi.fn(() => Promise.resolve());
    renderHook(() => useSaveOnLeave(flush, mayClose));
    window.dispatchEvent(new Event("blur"));
    expect(flush).toHaveBeenCalledTimes(1);
  });

  test("test_窓が隠れたら書き切る", () => {
    const flush = vi.fn(() => Promise.resolve());
    renderHook(() => useSaveOnLeave(flush, mayClose));
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(flush).toHaveBeenCalledTimes(1);
  });

  test("test_窓を閉じる前に_閉じてよいかを待つ", async () => {
    const flush = vi.fn(() => Promise.resolve());
    let answer: (ok: boolean) => void = () => {};
    mayClose.mockImplementation(
      () => new Promise<boolean>((resolve) => (answer = resolve)),
    );
    renderHook(() => useSaveOnLeave(flush, mayClose));
    let closed: boolean | null = null;
    const closing = closeHandler!().then((ok) => {
      closed = ok;
    });
    await Promise.resolve();
    expect(closed).toBeNull(); // 答えが出るまで閉じない
    answer(false);
    await closing;
    expect(closed).toBe(false); // 打った字が消えるなら閉じない（32-1）
  });

  test("test_確かめるのに失敗したら閉じる（閉じられない窓にしない）", async () => {
    mayClose.mockRejectedValue(new Error("x"));
    renderHook(() => useSaveOnLeave(() => Promise.resolve(), mayClose));
    expect(await closeHandler!()).toBe(true);
  });

  test("test_外すと受けなくなる", () => {
    const flush = vi.fn(() => Promise.resolve());
    const { unmount } = renderHook(() => useSaveOnLeave(flush, mayClose));
    unmount();
    window.dispatchEvent(new Event("blur"));
    expect(flush).not.toHaveBeenCalled();
    expect(closeHandler).toBeNull();
  });
});
