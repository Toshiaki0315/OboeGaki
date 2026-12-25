// 見出しとファイル名の追従（ADR-0005 追記、要望 2026-09-10）。
//
// 題名の真実は本文（T1）。「名前を変更」は Rust 側が本文の見出しを書き換え
// （`Vault::rename` → `with_title`）、ここは逆向き — 本文の H1 が変わったら
// 保存のあとでファイル名を追わせる — の判断材料を出す純関数。

import { proseLines } from "../markdown/prose-lines";
import { stripMarks } from "../markdown/inline-marks";

/// 最初の `# ` の行そのものと位置（改名で見出しだけ差し替えるため。21-5）
export function firstHeadingLine(
  text: string,
): { from: number; to: number; line: string } | null {
  for (const { offset, line } of proseLines(text)) {
    if (/^# +\S/.test(line)) {
      return { from: offset, to: offset + line.length, line };
    }
  }
  return null;
}

/// 最初の H1 の文字。front matter とコードフェンスの中は見ない。
/// `##` 以下は「一番上の見出し」ではないので数えない。無ければ null
export function firstHeading(text: string): string | null {
  for (const { line } of proseLines(text)) {
    const found = /^# +(\S.*)$/.exec(line);
    if (found) {
      const cleaned = stripInline(found[1])
        .split(/\s+/)
        .filter(Boolean)
        .join(" ");
      if (cleaned) return cleaned;
    }
  }
  return null;
}

/// ファイル名の幹の長さの上限（バイト）。Rust の MAX_FILENAME_BYTES と同じ
const MAX_STEM_BYTES = 200;

/// ファイル名の幹に直したときの形（Rust の `sanitize_filename` と同じ規則の
/// 写し。共有の見本 fixtures/filename-cases.json が両側を見張る）。「今の
/// ファイル名は見出しに従っているか」を見るための比較用で、実際の名前は
/// Rust が決める。空なら「無題」、200 バイトで切る（棚卸し 2026-09-17）
export function sanitizeStem(title: string): string {
  let text = "";
  for (const character of title.normalize("NFC")) {
    if (/[\p{Cc}\p{Cf}]/u.test(character) && !/\s/.test(character)) continue;
    text += /[/:\\]/.test(character) ? "-" : character;
  }
  let stem = text
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .replace(/^\.+/, "")
    .trim();
  const encoder = new TextEncoder();
  while (encoder.encode(stem).length > MAX_STEM_BYTES) {
    stem = Array.from(stem).slice(0, -1).join("");
  }
  return stem || "無題";
}

/// 見出しの装飾を落として素の文字にする（実機 2026-09-11: 色と打ち消しを
/// 付けた H1 がそのままファイル名とタイトルバーに出た）。本文は触らない —
/// 題名に持ち込まないだけ。
/// - HTML タグは全部落とす（色の span も、受けない style も）
/// - 画像は説明、リンクは文字、WikiLink は表示名（無ければ名前）
/// - 強調・打ち消し・コード・マーカーの記号を落とす
export function stripInline(text: string): string {
  const shown = text
    .replace(/<[^>]+>/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(
      /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
      (_, name: string, shown?: string) => shown ?? name,
    )
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  // **対になっているものだけ**を落とす。`std::vector` や `2**10` は字（32-11）
  return ["**", "__", "~~", "::"]
    .reduce(stripMarks, shown)
    .replace(/`/g, "")
    .replace(/(^|[\s(（])[*_](?=\S)/g, "$1")
    .replace(/(?<=\S)[*_](?=[\s)）,.。、]|$)/g, "")
    .trim();
}
