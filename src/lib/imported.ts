// 取り込んだ文字を Markdown に整える（TASKS 4-6 / F-1）。
//
// PDF（F-2）と PowerPoint（F-3）の両方がここを通る。**ざっくり整えて手で
// 直す**前提で、元の見た目の再現は狙わない。
//
// 判断の物差しは「**間違えたときにどちらが困るか**」で揃える。消しすぎると
// 本文が減って気づけないので、迷ったら残す。見出しの推定も外れることが
// あるが、`##` が余分に付くのは目で見て直せる（参照実装 core/imported.py）。

/// 見出しらしさの上限。これより長い行は、句点が無くても本文として扱う。
const MAX_HEADING_LENGTH = 30;

/// 折り返しの続きと見なす行の長さ（そのページでいちばん長い行に対する割合）。
///
/// **PDF には空行が無い。** 段落の切れ目は「行が短いこと」でしか分からない
/// ので、ページの中で相対的に見る。これを入れないと 1 ページが 1 段落に潰れる。
const CONTINUATION_RATIO = 0.6;

/// 箇条書きに見える行頭記号。PDF も PowerPoint もこの手の記号で出てくる。
/// 数字がすぐ続く線はマイナス（`-5℃`。33-11）
const BULLET_RE = /^\s*(?:[・•‣▪▫◦·※●○◆◇■□▶▸*]|[-–—](?!\.?\d))\s*(?<body>.*)$/;

/// 文の終わりに見える記号。
export const SENTENCE_END = "。．.！？!?";

/// ページ番号の形をした行（`12` `3 / 12` `P.5` `12ページ`）。`2026`（年）や `12345` を
/// 入れないよう 3 桁までに絞る。**形だけでは決められない** — 得点の「85」や割合の
/// 「1/3」も同じ形なので、落とすのは並びを見てから（runningNumbers）
const NUMBER_RE =
  /^\s*(?:(\d{1,3})\s*\/\s*\d{1,3}|[Pp]\.?\s*(\d{1,3})|(\d{1,3})\s*(?:ページ|頁)|(\d{1,3}))\s*$/;

/// 両側に線を添えた番号（`- 12 -`）。本文には出てこない形なので、1 行でも決められる
const DASHED_NUMBER_RE = /^\s*[-–—]\s*\d{1,3}\s*[-–—]\s*$/;

/// 落とす制御文字。PDF には改ページ（\f）や NUL が混ざる。
// eslint-disable-next-line no-control-regex -- 制御文字そのものを狙う正規表現
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

const CJK_RE = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/;

/// 取り込んだ文字を揃える。
///
/// **NFKC は飾りではない。** 書き出した資料を読み戻すと `本⽇`
/// （KANGXI RADICAL SUN）が出てきて、**「本日」では検索に掛からない**。
/// 取り込んだ瞬間に揃えないと、あとから気づけない。
///
/// **全角の約物は変えない。** NFKC は `（）` を `()` にするが、取り込んだ
/// だけで句読点が変わるのは筋が悪い。退避してから正規化する。
export function normalizeText(text: string): string {
  const keep = "（）［］｛｝「」『』、。！？：；〜ー－―";
  const marks: string[] = [];
  const stashed = text
    .replace(CONTROL_RE, "\n")
    .replace(new RegExp(`[${keep}]`, "g"), (mark) => {
      marks.push(mark);
      return ` \u0001${marks.length - 1}\u0001 `;
    });
  return (
    stashed
      .normalize("NFKC")
      // eslint-disable-next-line no-control-regex -- \u0001 は退避の目印
      .replace(/ \u0001(\d+)\u0001 /g, (_, index) => marks[Number(index)])
  );
}

/// その行がページ番号だけか（`- 12 -`）。
///
/// **迷ったら残す。** 消しすぎると本文が減り、読み手は減ったことに
/// 気づけない（`2026` や `1. はじめに` のほか、ただの `85` も残す。33-10）。
export function isPageNumber(line: string): boolean {
  return DASHED_NUMBER_RE.test(line);
}

/// ページ番号の形をした行なら、その番号
export function pageNumberIn(line: string): number | null {
  const found = NUMBER_RE.exec(line);
  return found ? Number(found.slice(1).find(Boolean)) : null;
}

/// ページ番号かもしれない行や枠。`page` は何ページ目か、`place` は置き場所
export type NumberCandidate = { page: number; value: number; place: string };

/// これだけ離れたページまでを「となり」とみなす（番号の無い図のページを挟める）
const NEAR_PAGES = 2;

/// ページ番号を選ぶ: **同じ場所で、近くのページと一緒に進む数字**だけ（33-10）。
/// 得点の「85」のような数字は、となりのページで 86 になっていないので残る
export function runningNumbers<T extends NumberCandidate>(
  candidates: readonly T[],
): Set<T> {
  const key = ({ place, value, page }: NumberCandidate) =>
    `${place}/${value - page}`;
  const pages = new Map<string, Set<number>>();
  for (const one of candidates) {
    const seen = pages.get(key(one)) ?? new Set();
    pages.set(key(one), seen.add(one.page));
  }
  return new Set(
    candidates.filter((one) =>
      [...(pages.get(key(one)) ?? [])].some(
        (page) => page !== one.page && Math.abs(page - one.page) <= NEAR_PAGES,
      ),
    ),
  );
}

/// その行が見出しらしいか。短くて、文の終わりの記号が無く、箇条書きでもない。
/// **外れることがある**が、`##` が余分に付くのは目で見て直せる。
export function looksLikeHeading(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > MAX_HEADING_LENGTH) return false;
  if (BULLET_RE.test(trimmed) || pageNumberIn(trimmed) !== null) return false;
  return !SENTENCE_END.includes(trimmed[trimmed.length - 1]);
}

/// ページごとの文字を 1 つの Markdown にする。
///
/// **ページの頭が見出しらしければ `##` にする。** 資料は 1 ページ = 1 枚の
/// スライドで、その先頭行が題であることが多い（PowerPoint の取り込みも
/// 同じ `##` 区切り）。
///
/// **中身が無ければ空**（題名だけのノートを作らせない）。
export function toMarkdown(pages: string[], title = ""): string {
  const read = pages.map((page) =>
    normalizeText(page)
      .split("\n")
      .map((line) => line.trim()),
  );
  const parts = withoutPageNumbers(read).flatMap(pageBlocks);
  if (parts.length === 0) return "";
  const head = title.trim() ? [`# ${title.trim()}`] : [];
  return `${[...head, ...parts].join("\n\n")}\n`;
}

/// ページの端から何行目までを、番号の置き場所とみなすか
const EDGE_LINES = 2;

/// ページ番号の行を空行にする。番号はページの上か下の端にあるものだけを見る
function withoutPageNumbers(pages: readonly string[][]): string[][] {
  const candidates = pages.flatMap((lines, page) => {
    const filled = lines.flatMap((line, at) => (line ? [at] : []));
    return [
      { place: "上", edge: filled.slice(0, EDGE_LINES) },
      { place: "下", edge: filled.slice(-EDGE_LINES) },
    ].flatMap(({ place, edge }) =>
      edge.flatMap((at) => {
        const value = pageNumberIn(lines[at]);
        return value === null ? [] : [{ page, value, place, at }];
      }),
    );
  });
  const result = pages.map((lines) => [...lines]);
  for (const { page, at } of runningNumbers(candidates)) result[page][at] = "";
  return result;
}

/// 1 ページぶんを、段落・箇条書き・見出しの並びにする。
///
/// **行が続いているかは「長さ」で見る。** PDF は幅で折り返すので、途中の
/// 行はページの端まで伸び、段落の最後の行だけが短くなる。
function pageBlocks(lines: string[]): string[] {
  const limit =
    Math.max(0, ...lines.map((line) => line.length)) * CONTINUATION_RATIO;
  const blocks: string[] = [];
  let paragraph: string[] = [];
  let bullets: string[] = [];
  let headingTaken = false;

  const flush = () => {
    if (paragraph.length > 0) {
      blocks.push(join(paragraph));
      paragraph = [];
    }
    if (bullets.length > 0) {
      blocks.push(bullets.join("\n"));
      bullets = [];
    }
  };

  for (const line of lines) {
    if (!line || isPageNumber(line)) {
      flush();
      continue;
    }
    const bullet = BULLET_RE.exec(line);
    if (bullet) {
      if (paragraph.length > 0) flush();
      const body = (bullet.groups?.body ?? "").trim();
      if (body) bullets.push(`- ${body}`);
      continue;
    }
    if (bullets.length > 0) flush();
    if (
      !headingTaken &&
      blocks.length === 0 &&
      paragraph.length === 0 &&
      looksLikeHeading(line)
    ) {
      blocks.push(`## ${line}`);
      headingTaken = true;
      continue;
    }
    // 前の行が短い、または文として終わっていれば、そこで段落が切れている
    if (
      paragraph.length > 0 &&
      !continues(paragraph[paragraph.length - 1], limit)
    ) {
      flush();
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}

/// その行のあとに文章が続いているか。
///
/// ページの端まで伸びていて、文の終わりの記号で終わっていないなら、次の行は
/// 折り返しの続き。**短い行は段落の終わり**（あるいは箇条書きや小見出しの
/// ような独立した 1 行）と見なす。
function continues(line: string, limit: number): boolean {
  return line.length >= limit && !SENTENCE_END.includes(line[line.length - 1]);
}

/// 折り返された行を 1 つの段落に戻す。
///
/// **和文は詰めて繋ぐ。** PDF は行ごとに切れて出るので、空白を挟むと文の
/// 途中に隙間ができる。欧文は単語が続くので空白で繋ぐ。
function join(lines: string[]): string {
  let joined = lines[0];
  for (const line of lines.slice(1)) {
    const tail = joined.slice(-1);
    const separator = CJK_RE.test(tail) && CJK_RE.test(line[0]) ? "" : " ";
    joined += separator + line;
  }
  return joined;
}

/// 読み込める形式（メニューの「インポート」の 2 階層目 = 要望 2026-09-13）
export type ImportKind = "pdf" | "pptx" | "image";

/// 選ぶ窓の絞り込み。**形式を決めてから探す**ので、関係ないファイルが
/// 並ばない（絵は読み取りに回る = ADR-0041）
export function importFilter(kind: ImportKind): {
  name: string;
  extensions: string[];
} {
  switch (kind) {
    case "pdf":
      return { name: "PDF", extensions: ["pdf"] };
    case "pptx":
      return { name: "PowerPoint", extensions: ["pptx"] };
    case "image":
      return {
        name: "画像",
        extensions: ["png", "jpg", "jpeg", "heic", "tiff", "tif"],
      };
  }
}

/// 読み込んだファイルの題名（ノート名）。**読める形式の拡張子だけ**落とす —
/// 絵の拡張子が残って「写真.png」というノートになっていた（15-14）。
/// 拡張子の一覧は `importFilter` と同じところから取る（増やしたら両方に効く）
export function importTitle(fileName: string): string {
  const known = (["pdf", "pptx", "image"] as ImportKind[])
    .flatMap((kind) => importFilter(kind).extensions)
    .join("|");
  const title = fileName.replace(new RegExp(`\\.(${known})$`, "i"), "");
  return title || "資料";
}
