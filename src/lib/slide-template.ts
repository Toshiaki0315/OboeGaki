/// テンプレート `.pptx` の配色と書体を借りる（TASKS 5-6 / ADR-0045 案 A）。
///
/// **借りるのは配色（`clrScheme`）と書体（`fontScheme`）だけ。** 背景の
/// 飾りやロゴはマスタとレイアウトが持っていて、こちらのスライドは
/// プレースホルダを使っていないので効かない（ADR-0045 の実測）。
/// 図形の塗り方（`fmtScheme`）もこちらのまま — 借りると、こちらが置いた
/// 箱や罫線の見え方まで変わって、崩れ方が読めなくなる。
///
/// **テンプレートの中身は信じない。** 人が選ぶファイルなので、壊れていたり
/// PowerPoint 以外の zip だったりする。読めなければ既定のまま出す。

import { contrastRatio, contrastVerdict, luminance } from "./contrast";
import { CODE_RUN_COLORS, CODE_RUN_COLORS_DARK } from "./export-code";

/// 紙・字・地・副の字に、配色のどの色を使うか（マスタの `clrMap`）。
///
/// PowerPoint の暗いテーマは、配色の白黒ではなく**これを入れ替えて**暗くしている
type ColorMap = Record<"bg1" | "tx1" | "bg2" | "tx2", string>;

const LIGHT_MAP: ColorMap = { bg1: "lt1", tx1: "dk1", bg2: "lt2", tx2: "dk2" };

export type ThemeParts = {
  /// `<a:clrScheme>…</a:clrScheme>` の丸ごと。紙と字は、マスタの割り当てを済ませた色
  colors: string;
  /// `<a:fontScheme>…</a:fontScheme>` の丸ごと
  fonts: string;
};

const COLORS = /<a:clrScheme[\s\S]*?<\/a:clrScheme>/;
const FONTS = /<a:fontScheme[\s\S]*?<\/a:fontScheme>/;

/// テンプレートの `theme1.xml` から借りるところを取り出す。
/// **両方そろって初めて借りる** — 片方だけ入れ替えると、色と字が別の
/// テンプレート由来になって混ざる。
///
/// 暗いテンプレートは、紙（lt1）と字（dk1）の枠に実際に使う色を入れて返す（34-24）。
/// **こちらのマスタの割り当ては変えない** — 入れ替えるとクイックルックが紙を白く描く
export function themeParts(
  themeXml: string,
  masterXml = "",
): ThemeParts | null {
  const colors = COLORS.exec(themeXml)?.[0];
  const fonts = FONTS.exec(themeXml)?.[0];
  if (!colors || !fonts) return null;
  const map = colorMap(masterXml, schemeColors(colors));
  return { colors: assigned(colors, map), fonts };
}

/// 配色の名前 → 色（`RRGGBB`）
type Scheme = ReadonlyMap<string, string>;

function schemeColors(colors: string): Scheme {
  const found = new Map<string, string>();
  for (const [, name, body] of colors.matchAll(
    /<a:([a-z]+\d?)>([\s\S]*?)<\/a:\1>/gi,
  )) {
    // 白と黒は「窓の色」（sysClr）で書いてあり、実際の色は lastClr が持つ
    const hex =
      /(?:lastClr|srgbClr val)="([0-9a-f]{6})"/i.exec(body)?.[1] ?? null;
    if (hex) found.set(name, hex.toUpperCase());
  }
  return found;
}

function colorMap(masterXml: string, scheme: Scheme): ColorMap {
  const attributes = /<p:clrMap\b([^>]*)>/.exec(masterXml)?.[1] ?? "";
  // 値は配色の 4 つの名前だけ通す。1 つでも読めなければ、明るい割り当てとみなす
  const read = (name: string) =>
    new RegExp(`\\b${name}="(dk1|lt1|dk2|lt2)"`).exec(attributes)?.[1];
  const [bg1, tx1, bg2, tx2] = ["bg1", "tx1", "bg2", "tx2"].map(read);
  const map =
    bg1 && tx1 && bg2 && tx2 ? { bg1, tx1, bg2, tx2 } : { ...LIGHT_MAP };

  // 割り当ては明るいまま、背景だけを暗く塗ったテンプレートもある。字は枠ごとに白く
  // してあって借りられないので、紙と字を入れ替えて合わせる
  const paper = scheme.get(map.bg1);
  const painted = backdrop(masterXml, map, scheme);
  if (!paper || !painted || isDark(paper) === isDark(painted)) return map;
  return { bg1: map.tx1, tx1: map.bg1, bg2: map.tx2, tx2: map.bg2 };
}

/// 割り当てどおりに、紙・字・地・副の字の枠を埋め直した配色
function assigned(colors: string, map: ColorMap): string {
  const scheme = schemeColors(colors);
  let filled = colors;
  for (const role of ["bg1", "tx1", "bg2", "tx2"] as const) {
    const slot = LIGHT_MAP[role];
    const hex = scheme.get(map[role]);
    if (map[role] === slot || !hex) continue;
    filled = filled.replace(
      new RegExp(`<a:${slot}>[\\s\\S]*?</a:${slot}>`),
      `<a:${slot}><a:srgbClr val="${hex}"/></a:${slot}>`,
    );
  }
  return filled;
}

/// マスタの背景の色。絵の背景は明るさが分からないので null
function backdrop(
  masterXml: string,
  map: ColorMap,
  scheme: Scheme,
): string | null {
  const painted = /<p:bg\b[^>]*>([\s\S]*?)<\/p:bg>/.exec(masterXml)?.[1];
  if (!painted || painted.includes("<a:blip")) return null;
  const found =
    /<a:(?:schemeClr|srgbClr) val="(\w+)"\s*(?:\/>|>([\s\S]*?)<\/a:)/.exec(
      painted,
    );
  if (!found) return null;
  const hex = resolve(found[1], map, scheme);
  if (!hex) return null;
  // 「黒、テキスト 1、白 + 基本色 15%」のような濃淡
  const part = (name: string, fallback: number) => {
    const value = new RegExp(`<a:${name} val="(\\d+)"`).exec(found[2] ?? "");
    return value ? Number(value[1]) / 100000 : fallback;
  };
  const [mod, off] = [part("lumMod", 1), part("lumOff", 0)];
  return [0, 2, 4]
    .map((at) => parseInt(hex.slice(at, at + 2), 16))
    .map((value) => Math.min(255, Math.round(value * mod + 255 * off)))
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

/// 色の名前（`bg1`・`dk2`・`accent1`）か `RRGGBB` を、`RRGGBB` にする
function resolve(color: string, map: ColorMap, scheme: Scheme): string | null {
  const name = color in map ? map[color as keyof ColorMap] : color;
  return (
    scheme.get(name) ??
    (/^[0-9a-f]{6}$/i.test(name) ? name.toUpperCase() : null)
  );
}

/// 白い字のほうが読める地か（黒との比と白との比が並ぶ明るさが境）
const isDark = (hex: string) => luminance(hex) < 0.179;

/// 紙の明るさで変わる塗り方
export type Paint = {
  /// 題と小見出しの字
  heading: string;
  /// 見出しの色で塗った上の字（表の見出し）
  onAccent: string;
  /// コードの字句の種類 → 色。無いものは地の文字色
  code: Record<string, string>;
  /// マーカー `::…::` の地と字（34-22）
  marker: { highlight: string; color: string };
};

/// 地は HTML の `mark`（半透明の黄）を、白い紙・黒い紙に置いた色。**字の色も一緒に置く** —
/// 表の見出しの白い字は、黄色の上で読めない。暗い紙で白い字にするのは、マーカーの地を
/// 描かない道具（クイックルック）で、黒い字が紙に消えるため
const MARKER_ON_WHITE = { highlight: "FFEB85", color: "000000" };
const MARKER_ON_BLACK = { highlight: "806B05", color: "FFFFFF" };

/// 借りた配色の上での塗り方（34-24）。**明るい紙では何も変えない。**
export function paintOn(parts: ThemeParts | null, accent: string): Paint {
  const light = {
    heading: accent,
    onAccent: "bg1",
    code: CODE_RUN_COLORS,
    marker: MARKER_ON_WHITE,
  };
  if (!parts) return light;
  const scheme = schemeColors(parts.colors);
  const hexOf = (color: string) => resolve(color, LIGHT_MAP, scheme);
  const [paper, ink, box, main] = ["bg1", "tx1", "bg2", accent].map(hexOf);
  if (!paper || !ink || !box || !main || !isDark(paper)) return light;

  const reads = (front: string, back: string) =>
    contrastVerdict(front, back).heading === "ok";
  // 小見出しは箱（bg2）の上にも載る。**書いた色（16 進）は替えない**
  const sinks = !(reads(main, paper) && reads(main, box));
  const code = isDark(box) ? CODE_RUN_COLORS_DARK : CODE_RUN_COLORS;
  return {
    heading: accent === "accent1" && sinks ? "tx1" : accent,
    onAccent:
      contrastRatio(ink, main) > contrastRatio(paper, main) ? "tx1" : "bg1",
    code: Object.fromEntries(
      Object.entries(code).filter(([, color]) => reads(color, box)),
    ),
    marker: MARKER_ON_BLACK,
  };
}

/// こちらの `theme1.xml` の配色と書体を差し替える。
/// 差し替えられなければ元のまま返す（書き出しは止めない）。
export function applyThemeParts(themeXml: string, parts: ThemeParts): string {
  if (!COLORS.test(themeXml) || !FONTS.test(themeXml)) return themeXml;
  return themeXml.replace(COLORS, parts.colors).replace(FONTS, parts.fonts);
}

/// マスタの背景をテーマの紙の色（`bg1`）にする（34-23）。
///
/// pptxgenjs のマスタには背景の指定が無く、白い紙になる。字はテーマの文字色を指すので、
/// 紙の暗い配色を借りると白い紙に白い字になる。**レイアウトではなくマスタに置く** —
/// レイアウトに置くと、PowerPoint の「デザイン」で替えたテーマの背景を隠してしまう
export function withPaper(masterXml: string): string {
  if (masterXml.includes("<p:bg>")) return masterXml;
  return masterXml.replace(
    "<p:cSld><p:spTree>",
    '<p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>',
  );
}

/// 発表者ノートのマスタを、白い紙に黒い字へ戻す（34-24）。pptxgenjs はノートにも
/// スライドと同じテーマを使うので、暗い配色を借りるとノートまで黒い紙で刷られる
export function withLightNotes(masterXml: string, parts: ThemeParts): string {
  const paper = schemeColors(parts.colors).get(LIGHT_MAP.bg1);
  if (!paper || !isDark(paper)) return masterXml;
  const swapped: ColorMap = { bg1: "dk1", tx1: "lt1", bg2: "dk2", tx2: "lt2" };
  return masterXml.replace(/<p:clrMap\b[^>]*>/, (tag) =>
    tag.replace(
      /\b(bg1|tx1|bg2|tx2)="\w+"/g,
      (_whole, role: keyof ColorMap) => `${role}="${swapped[role]}"`,
    ),
  );
}
