// @vitest-environment jsdom
// スライドの下絵（環境設定 PowerPoint タブのプレビュー）の検証。

import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { DEFAULT_PPTX_SETTINGS } from "../lib/pptx-settings";
import { previewOf, SAMPLE_DECKS } from "../lib/slide-preview";
import { SlidePreview } from "./SlidePreview";

describe("SlidePreview", () => {
  test("test_枚の題名を読み上げ名にした絵になる", () => {
    const view = previewOf(SAMPLE_DECKS[0].markdown, DEFAULT_PPTX_SETTINGS);
    render(<SlidePreview page={view.pages[0]} view={view} />);
    expect(
      screen.getByRole("img", { name: `${view.pages[0].title} のプレビュー` }),
    ).toBeTruthy();
  });

  test("test_横並びの箱を_箱の数だけ描く（32-8）", () => {
    const view = previewOf(
      "## A\n\n### 一\n\n文\n\n### 二\n",
      DEFAULT_PPTX_SETTINGS,
    );
    const { container } = render(
      <SlidePreview page={view.pages[0]} view={view} />,
    );
    expect(container.querySelectorAll(".sp-card")).toHaveLength(2);
    // 中身の無い箱には本文の線を引かない（題だけの箱）
    expect(container.querySelectorAll(".sp-line")).toHaveLength(2);
  });

  test("test_紙の縦横比は用紙に従う", () => {
    const view = previewOf(SAMPLE_DECKS[0].markdown, DEFAULT_PPTX_SETTINGS);
    render(<SlidePreview page={view.pages[0]} view={view} />);
    const height = (100 * view.heightIn) / view.widthIn;
    expect(screen.getByRole("img").getAttribute("viewBox")).toBe(
      `0 0 100 ${height}`,
    );
  });
});
