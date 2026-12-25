// @vitest-environment jsdom
// 外で描き直した画像を、ウィンドウに戻ったときに出し直す（34-17）

import { renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("../lib/ipc", () => ({ forgetImages: vi.fn() }));
vi.mock("../editor/live-preview", () => ({ repaintImages: vi.fn() }));

import { repaintImages } from "../editor/live-preview";
import { forgetImages } from "../lib/ipc";
import { useFreshImages } from "./useFreshImages";

beforeEach(() => vi.clearAllMocks());

test("test_窓に戻ると_控えを捨ててから_出ている絵を描き直す", () => {
  const { unmount } = renderHook(() => useFreshImages());
  expect(forgetImages).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("focus"));
  expect(forgetImages).toHaveBeenCalledTimes(1);
  expect(repaintImages).toHaveBeenCalledWith(document);
  // 逆の順だと、捨てる前の控えで描き直してしまう
  expect(vi.mocked(forgetImages).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(repaintImages).mock.invocationCallOrder[0],
  );
  unmount();
  window.dispatchEvent(new Event("focus"));
  expect(forgetImages).toHaveBeenCalledTimes(1);
});
