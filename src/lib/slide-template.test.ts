// テンプレート .pptx の配色と書体を借りる（TASKS 5-6 / ADR-0045 案 A）。
//
// **テンプレートの中身は信じない。** 人が選ぶファイルなので、壊れていたり
// PowerPoint 以外の zip だったりする。読めなければ既定のまま出す。

import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast";
import { CODE_RUN_COLORS, CODE_RUN_COLORS_DARK } from "./export-code";
import { applyThemeParts, paintOn, themeParts } from "./slide-template";

const THEME = `<?xml version="1.0"?>
<a:theme xmlns:a="x" name="社内"><a:themeElements>
<a:clrScheme name="社内"><a:dk1><a:srgbClr val="111111"/></a:dk1><a:accent1><a:srgbClr val="C8102E"/></a:accent1></a:clrScheme>
<a:fontScheme name="社内"><a:majorFont><a:latin typeface="Meiryo"/></a:majorFont><a:minorFont><a:latin typeface="Meiryo"/></a:minorFont></a:fontScheme>
<a:fmtScheme name="社内"/></a:themeElements></a:theme>`;

describe("themeParts", () => {
  it("test_配色と書体を取り出す", () => {
    const parts = themeParts(THEME);
    expect(parts?.colors).toContain('val="C8102E"');
    expect(parts?.fonts).toContain("Meiryo");
  });

  it("test_配色か書体が無ければ借りない", () => {
    // 片方だけ入れ替えると、色と字が別のテンプレート由来になって混ざる
    expect(themeParts("<a:theme><a:clrScheme/></a:theme>")).toBeNull();
    expect(themeParts("")).toBeNull();
  });
});

describe("applyThemeParts", () => {
  const ours = `<a:theme><a:themeElements><a:clrScheme name="Office"><a:dk1/></a:clrScheme><a:fontScheme name="Office"><a:majorFont/></a:fontScheme><a:fmtScheme/></a:themeElements></a:theme>`;

  it("test_こちらの配色と書体を差し替える", () => {
    const parts = themeParts(THEME)!;
    const applied = applyThemeParts(ours, parts);
    expect(applied).toContain('val="C8102E"');
    expect(applied).toContain("Meiryo");
    expect(applied).not.toContain('name="Office"');
    // 図形の見た目（fmtScheme）はこちらのまま（テンプレートの塗りは借りない）
    expect(applied).toContain("<a:fmtScheme/>");
  });

  it("test_差し替えられなければ元のまま返す", () => {
    expect(applyThemeParts("<a:theme/>", themeParts(THEME)!)).toBe(
      "<a:theme/>",
    );
  });
});

// 暗いテンプレート（34-24 / ADR-0045 の追記）
describe("暗いテンプレート", () => {
  type Scheme = Record<"dk1" | "lt1" | "dk2" | "lt2" | "accent1", string>;
  const BERLIN: Scheme = {
    dk1: "000000",
    lt1: "FFFFFF",
    dk2: "9D360E",
    lt2: "E7E6E6",
    accent1: "F09415",
  };
  const ION: Scheme = { ...BERLIN, dk2: "1E5155", accent1: "B01513" };
  const OFFICE: Scheme = { ...BERLIN, dk2: "44546A", accent1: "4472C4" };

  const themeOf = (scheme: Scheme) =>
    `<a:theme><a:clrScheme name="t">` +
    // 白と黒は、本物では「窓の色」で書いてある
    `<a:dk1>\n<a:sysClr val="windowText" lastClr="${scheme.dk1}"/></a:dk1>` +
    `<a:lt1><a:sysClr val="window" lastClr="${scheme.lt1}"/></a:lt1>` +
    `<a:dk2><a:srgbClr val="${scheme.dk2}"/></a:dk2>` +
    `<a:lt2><a:srgbClr val="${scheme.lt2}"/></a:lt2>` +
    `<a:accent1><a:srgbClr val="${scheme.accent1}"/></a:accent1></a:clrScheme>` +
    `<a:fontScheme name="t"></a:fontScheme></a:theme>`;
  const LIGHT = { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" };
  const DARK = { bg1: "dk1", tx1: "lt1", bg2: "dk2", tx2: "lt2" };
  const masterOf = (map: Record<string, string>, bg = "") =>
    `<p:sldMaster><p:cSld>${bg}<p:spTree/></p:cSld><p:clrMap ` +
    Object.entries(map)
      .map(([name, to]) => `${name}="${to}"`)
      .join(" ") +
    ` accent1="accent1"/></p:sldMaster>`;
  /// 借りた配色の、紙（lt1）と字（dk1）と地（lt2）と副の字（dk2）
  const slotsOf = (map: Record<string, string>, bg = "") => {
    const parts = themeParts(themeOf(OFFICE), masterOf(map, bg))!;
    return ["lt1", "dk1", "lt2", "dk2"].map(
      (name) =>
        new RegExp(`<a:${name}>[^/]*(?:lastClr|srgbClr val)="(\\w{6})"`).exec(
          parts.colors,
        )?.[1],
    );
  };
  const ON_WHITE = ["FFFFFF", "000000", "E7E6E6", "44546A"];
  const ON_BLACK = ["000000", "FFFFFF", "44546A", "E7E6E6"];

  it("test_マスタの割り当て（どの色を紙と字に使うか）どおりの配色にする", () => {
    expect(slotsOf(DARK)).toEqual(ON_BLACK);
    expect(slotsOf(LIGHT)).toEqual(ON_WHITE);
  });

  it("test_明るいテンプレートの配色は_1 字も変えない", () => {
    const theme = themeOf(OFFICE);
    expect(theme).toContain(themeParts(theme, masterOf(LIGHT))!.colors);
  });

  it("test_マスタが読めなければ_明るい割り当てとみなす", () => {
    const theme = themeOf(OFFICE);
    expect(theme).toContain(themeParts(theme)!.colors);
    expect(slotsOf({ ...DARK, bg1: '"/><x a=' })).toEqual(ON_WHITE);
    expect(slotsOf({ bg1: "dk1" })).toEqual(ON_WHITE);
  });

  it("test_背景だけを暗く塗ったマスタも_暗いとみなす", () => {
    const solid = (color: string) =>
      `<p:bg bwMode="auto"><p:bgPr><a:solidFill>${color}</a:solidFill></p:bgPr></p:bg>`;
    expect(slotsOf(LIGHT, solid('<a:srgbClr val="0B1F3A"/>'))).toEqual(
      ON_BLACK,
    );
    expect(slotsOf(LIGHT, solid('<a:schemeClr val="tx1"/>'))).toEqual(ON_BLACK);
    // 「黒、テキスト 1、白 + 基本色 15%」と「白、背景 1、黒 + 基本色 95%」
    expect(
      slotsOf(
        LIGHT,
        solid(
          '<a:schemeClr val="tx1"><a:lumMod val="85000"/><a:lumOff val="15000"/></a:schemeClr>',
        ),
      ),
    ).toEqual(ON_BLACK);
    expect(
      slotsOf(
        LIGHT,
        solid('<a:schemeClr val="bg1"><a:lumMod val="5000"/></a:schemeClr>'),
      ),
    ).toEqual(ON_BLACK);
  });

  it("test_明るい背景と_絵の背景では_割り当てを変えない", () => {
    for (const bg of [
      '<p:bg><p:bgRef idx="1003"><a:schemeClr val="bg2"/></p:bgRef></p:bg>',
      '<p:bg><p:bgPr><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="10000"/><a:lumOff val="90000"/></a:schemeClr></a:solidFill></p:bgPr></p:bg>',
      '<p:bg><p:bgPr><a:blipFill><a:blip r:embed="rId1"><a:duotone><a:srgbClr val="000000"/></a:duotone></a:blip></a:blipFill></p:bgPr></p:bg>',
    ]) {
      expect(slotsOf(LIGHT, bg), bg).toEqual(ON_WHITE);
    }
  });

  const paint = (scheme: Scheme, map = DARK, accent = "accent1") =>
    paintOn(themeParts(themeOf(scheme), masterOf(map)), accent);

  it("test_明るいときの塗り方は変えない", () => {
    const before = {
      heading: "accent1",
      onAccent: "bg1",
      code: CODE_RUN_COLORS,
      marker: { highlight: "FFEB85", color: "000000" },
    };
    expect(paintOn(null, "accent1")).toEqual(before);
    expect(paint(OFFICE, LIGHT)).toEqual(before);
    expect(paint(BERLIN, LIGHT)).toEqual(before);
  });

  it("test_題の色が暗い紙に沈むときだけ_字の色にする", () => {
    expect(paint(BERLIN).heading).toBe("accent1"); // 明るい橙は読める
    expect(paint(ION).heading).toBe("tx1"); // 濃い赤は読めない
    expect(paint(ION, DARK, "0A84FF").heading).toBe("0A84FF"); // 書いた色が勝つ
  });

  it("test_表の見出しの字は_塗った色の上で読めるほう", () => {
    expect(paint(BERLIN).onAccent).toBe("bg1"); // 橙に黒
    expect(paint(ION).onAccent).toBe("tx1"); // 赤に白
    expect(paint(ION, DARK, "FFE066").onAccent).toBe("bg1");
  });

  it("test_暗い紙のマーカーは_地を描かない道具でも字が読める", () => {
    // クイックルックはマーカーの地を描かない（実測 2026-12-25）。黒い字だと消える
    const { highlight, color } = paint(BERLIN).marker;
    expect(contrastRatio(color, highlight)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(color, BERLIN.dk1)).toBeGreaterThanOrEqual(4.5);
  });

  it("test_コードの字は_地の上で読める色だけにする", () => {
    expect(paint(OFFICE).code["tok-keyword"]).toBe(
      CODE_RUN_COLORS_DARK["tok-keyword"],
    );
    for (const scheme of [BERLIN, ION, OFFICE]) {
      for (const color of Object.values(paint(scheme).code)) {
        expect(contrastRatio(color, scheme.dk2)).toBeGreaterThanOrEqual(3);
      }
    }
  });
});
