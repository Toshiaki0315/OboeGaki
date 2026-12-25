// 取り消し線 `~~` とハイライト `::`（hitofude 独自記法）。
//
// 参照実装（inline_scanner.py の _DELIMITER_PASSES）の規則:
//   - どちらも長さ 2 の完全一致でだけ対になる（`~~~` は取り消しにしない）
//   - flanking は relaxedAsterisk と同じ緩和（開き = 直後が空白でない /
//     閉じ = 直前が空白でない）
//   - `::` は ASCII の単語に食い込んでいるときはマーカーにしない。
//     `std::vector::size` の `::` は識別子の一部（日本語は ASCII 単語
//     文字ではないので `これは::目立つ::です` には影響しない）
//
// GFM の Strikethrough 拡張は厳密 flanking なので使わず、同名のノードを
// 自前で定義する（ハイライトは対応するものが無いので Tag ごと新設）。

import type {
  DelimiterType,
  InlineContext,
  MarkdownConfig,
} from "@lezer/markdown";
import { Tag, tags } from "@lezer/highlight";
import { mathSpanAt } from "../markdown/math-span";
import { relaxedFlanking } from "./relaxed-emphasis";

/// ハイライト（`::目立つ::`）のスタイル付けに使う専用タグ。
export const highlightTag = Tag.define();
/// `#タグ`（ピル表示）のスタイル付けに使う専用タグ。
export const hashtagTag = Tag.define();
/// ノートリンク `[[名前]]` のスタイル付けに使う専用タグ。
export const wikiLinkTag = Tag.define();
/// 数式（`$…$`）のスタイル付けに使う専用タグ。
export const mathTag = Tag.define();
/// 脚注参照 `[^1]` のスタイル付けに使う専用タグ（B-3。リンクと同系色）。
export const footnoteTag = Tag.define();

const StrikeDelim: DelimiterType = {
  resolve: "Strikethrough",
  mark: "StrikethroughMark",
};
const HighlightDelim: DelimiterType = {
  resolve: "Highlight",
  mark: "HighlightMark",
};

const TILDE = 126; // ~
const CARET = 94; // ^
const H_LOWER = 104; // h
const COLON = 58; // :
const HASH = 35; // #
const BRACKET = 91; // [
const BANG = 33; // `!`
const CLOSE_BRACKET = 93; // ]
const NEWLINE = 10; // \n
const PIPE = 124; // |
const DOLLAR = 36; // $

/// ASCII の単語の字か（`::` が識別子に食い込んでいるかを見る。空は false）
export function asciiWord(char: string): boolean {
  return /[A-Za-z0-9_]/.test(char);
}

function asciiWordAt(cx: InlineContext, pos: number): boolean {
  if (pos < cx.offset || pos >= cx.end) return false;
  return asciiWord(cx.slice(pos, pos + 1));
}

/// 長さ 2 完全一致のデリミタを、緩和 flanking で登録する共通部。
function parsePair(
  cx: InlineContext,
  pos: number,
  code: number,
  delim: DelimiterType,
): number {
  let end = pos + 1;
  while (end < cx.end && cx.char(end) === code) end++;
  // 参照実装は完全一致長でしか対にしないので、2 以外はただの文字
  if (end - pos !== 2) return end;
  const { canOpen, canClose } = relaxedFlanking(
    pos > cx.offset ? cx.slice(pos - 1, pos) : "",
    end < cx.end ? cx.slice(end, end + 1) : "",
  );
  if (!canOpen && !canClose) return end;
  return cx.addDelimiter(delim, pos, end, canOpen, canClose);
}

export const extendedInline: MarkdownConfig = {
  defineNodes: [
    {
      name: "Strikethrough",
      style: { "Strikethrough/...": tags.strikethrough },
    },
    { name: "StrikethroughMark", style: tags.processingInstruction },
    { name: "Highlight", style: { "Highlight/...": highlightTag } },
    { name: "HighlightMark", style: tags.processingInstruction },
    { name: "Hashtag", style: hashtagTag },
    { name: "FootnoteRef", style: footnoteTag },
    { name: "BareURL", style: tags.link },
    { name: "WikiLink", style: { "WikiLink/...": wikiLinkTag } },
    // 埋め込み `![[名前]]`（ADR-0058）。字面はリンクと同じ色
    { name: "Embed", style: { "Embed/...": wikiLinkTag } },
    { name: "EmbedMark", style: tags.processingInstruction },
    { name: "WikiLinkMark", style: tags.processingInstruction },
    { name: "InlineMath", style: mathTag },
    { name: "MathBlock", block: true, style: mathTag },
  ],
  parseBlock: [
    {
      // 行をまたぐ数式ブロック（ADR-0036）。`$$` だけの行で開き、
      // 次の `$$` だけの行で閉じる。**閉じが無ければ文書末まで**
      // （コードフェンスと同じ。ADR-0036 追記 2026-09-04）。
      //
      // かつては「閉じが無ければブロックにしない」だったが、BlockParser の
      // 契約では false を返すとき nextLine で進んではいけない — 進んでから
      // false を返すと、以降の本文がどのパーサにも渡らず**木から丸ごと
      // 消える**（レビューで実証）。巻き戻す手段は無いので、フェンスと
      // 同じ「末まで消費」に揃える。閉じの無いブロックを絵にしない判断は
      // 描画側（blockWidgetDecorations）が持つ
      name: "MathBlock",
      before: "FencedCode",
      parse(cx, line) {
        if (line.text.slice(line.pos).trim() !== "$$") return false;
        const start = cx.lineStart;
        let end = cx.lineStart + line.text.length;
        while (cx.nextLine()) {
          // 入れ物（引用・リスト）が終わったらブロックも終わる（コードフェンスと同じ
          // 条件。24-5）。見ないと、引用の中の `> $$` が引用の外まで伸び、下の見出しや
          // 本文の装飾が消えて引用の線が付いた。その行は次のブロックへ渡す
          // `depth` は Lezer の内部の値（公開の型に無い）だが、組み込みのコード
          // フェンスが同じ値で判定している。名前が変わったら回帰テストが落ちる
          if ((line as unknown as { depth: number }).depth < cx.depth) break;
          end = cx.lineStart + line.text.length;
          // 開きと同じく line.pos から見る（引用の中の `> $$` でも閉じる）
          if (line.text.slice(line.pos).trim() === "$$") {
            cx.nextLine();
            break;
          }
        }
        cx.addElement(cx.elt("MathBlock", start, end));
        return true;
      },
    },
  ],
  parseInline: [
    {
      // 数式 `$…$` / `$$…$$`（ADR-0036）。**コードより後、強調より先**に
      // 見る（`$a_b$` の `_` を強調に取られない）。誤検出の条件は
      // math.ts の mathSpanAt が持つ（`$` は値段にも出てくる）
      name: "InlineMath",
      before: "Emphasis",
      parse(cx, next, pos) {
        if (next !== DOLLAR) return -1;
        // 行の中だけを見る（式は行をまたがない。またぐものは MathBlock）
        const line = cx.slice(cx.offset, cx.end);
        const found = mathSpanAt(line, pos - cx.offset);
        if (!found) return -1;
        return cx.addElement(cx.elt("InlineMath", pos, cx.offset + found.end));
      },
    },
    {
      // `#タグ`（参照実装 core/tags.py の TAG_RE）。直前が空白か行頭の
      // ときだけ。名前は空白と `#` 以外の連続。`#` 自体は隠さない（§6.4）
      name: "Hashtag",
      before: "Emphasis",
      parse(cx, next, pos) {
        if (next !== HASH) return -1;
        if (pos > cx.offset && !/\s/.test(cx.slice(pos - 1, pos))) return -1;
        let end = pos + 1;
        while (end < cx.end) {
          const code = cx.char(end);
          if (code === HASH || /\s/.test(cx.slice(end, end + 1))) break;
          end++;
        }
        if (end === pos + 1) return -1; // 名前が無い
        return cx.addElement(cx.elt("Hashtag", pos, end));
      },
    },
    {
      // 埋め込み `![[名前]]` / `![[名前#見出し]]`（ADR-0058）。画像 `![…](…)`
      // より先に見る。名前の規則は WikiLink と同じ（`[` `|` と空名は拾わない）
      name: "Embed",
      before: "Image",
      parse(cx, next, pos) {
        if (
          next !== BANG ||
          cx.char(pos + 1) !== BRACKET ||
          cx.char(pos + 2) !== BRACKET
        ) {
          return -1;
        }
        let end = pos + 3;
        while (end < cx.end && cx.char(end) !== CLOSE_BRACKET) {
          const code = cx.char(end);
          // 名前は行をまたがない（24-3。Obsidian も同じ）
          if (code === BRACKET || code === PIPE || code === NEWLINE) return -1;
          end++;
        }
        if (end + 1 >= cx.end || cx.char(end + 1) !== CLOSE_BRACKET) return -1;
        if (!cx.slice(pos + 3, end).trim()) return -1;
        const close = end + 2;
        return cx.addElement(
          cx.elt("Embed", pos, close, [
            cx.elt("EmbedMark", pos, pos + 3),
            cx.elt("EmbedMark", close - 2, close),
          ]),
        );
      },
    },
    {
      // ノートリンク `[[名前]]` / `[[名前|表示]]`（E-6 / ADR-0011 / ADR-0064）。
      // ふつうのリンクより先に見る（あとに回すと `[[a]](b)` の `[a]` が先に
      // リンク化して範囲がずれる）。空名は拾わない。名前の中は解釈しない
      // （`[[a_b_c]]` の `_` は名前の一部）
      name: "WikiLink",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== BRACKET || cx.char(pos + 1) !== BRACKET) return -1;
        let end = pos + 2;
        // 名前の終わりは `]]` か、最初の `|`（そこから先は表示の字）
        let pipe = -1;
        while (end < cx.end && cx.char(end) !== CLOSE_BRACKET) {
          const code = cx.char(end);
          // 名前も表示も行をまたがない（24-3。またぐと、名前と縦棒を隠す範囲が
          // 改行を含み、CM6 が投げてノートが開けなくなった。Obsidian も同じ規則）
          if (code === BRACKET || code === NEWLINE) return -1;
          if (code === PIPE && pipe < 0) pipe = end;
          end++;
        }
        if (end + 1 >= cx.end && cx.char(end + 1) !== CLOSE_BRACKET) return -1;
        if (cx.char(end + 1) !== CLOSE_BRACKET) return -1;
        const nameEnd = pipe < 0 ? end : pipe;
        if (!cx.slice(pos + 2, nameEnd).trim()) return -1; // 名前が無い
        // 表示が空（`[[名前|]]`）なら別名扱いにしない。`名前|` まで隠すと
        // 3 つのマークが全幅を覆い、行に何も残らず押せなくなる
        // （レビュー 2026-09-14）
        const aliased = pipe >= 0 && cx.slice(pipe + 1, end).trim() !== "";
        const close = end + 2;
        return cx.addElement(
          cx.elt("WikiLink", pos, close, [
            cx.elt("WikiLinkMark", pos, pos + 2),
            // 別名のときは「名前と縦棒」もマーカー扱いにする。ライブ
            // プレビューが隠すので、読むときは**表示の字だけ**が残る
            // （カーソルを行に置けば生の字が出る = §6.4 のリビール）
            ...(aliased ? [cx.elt("WikiLinkMark", pos + 2, pipe + 1)] : []),
            cx.elt("WikiLinkMark", close - 2, close),
          ]),
        );
      },
    },
    {
      // 脚注参照 `[^label]`（B-3、参照実装 _FOOTNOTE_RE）。ラベルは
      // 空白と角括弧以外の 1 文字以上。ふつうのリンクより先に見る
      name: "FootnoteRef",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== BRACKET || cx.char(pos + 1) !== CARET) return -1;
        let end = pos + 2;
        while (end < cx.end && cx.char(end) !== CLOSE_BRACKET) {
          const ch = cx.slice(end, end + 1);
          if (ch === "[" || /\s/.test(ch)) return -1;
          end++;
        }
        if (end >= cx.end || end === pos + 2) return -1; // 閉じ無し・空ラベル
        return cx.addElement(cx.elt("FootnoteRef", pos, end + 1));
      },
    },
    {
      // 裸 URL（参照実装 _BARE_URL_RE）。https?:// で始まり、空白・
      // <>()[]・引用符・日本語の句読点で止まる。`(...)` の丸括弧グループは
      // URL の一部として拾う（Wikipedia の `犬_(動物)` など）。
      // 直前が単語文字か `/` なら反応しない（xhttps:// はただの語）
      name: "BareURL",
      parse(cx, next, pos) {
        if (next !== H_LOWER) return -1;
        const head = cx.slice(pos, Math.min(cx.end, pos + 8));
        if (!/^https?:\/\//.test(head)) return -1;
        if (pos > cx.offset && /[\w/]/.test(cx.slice(pos - 1, pos))) return -1;
        // 参照実装の止め文字（\s <>()[] "' 、。）に全角の括弧類を足した。
        // 「（URL）」の形は日本語で頻出で、）を含めると必ず切れたリンクになる
        const stop = /[\s<>()[\]"'、。（）「」]/;
        let end = pos + (head.startsWith("https") ? 8 : 7);
        let advanced = false;
        while (end < cx.end) {
          const ch = cx.slice(end, end + 1);
          if (ch === "(") {
            // 丸括弧グループ: 空白と括弧を含まない中身 + 閉じ括弧
            let probe = end + 1;
            while (
              probe < cx.end &&
              !/[\s()]/.test(cx.slice(probe, probe + 1))
            ) {
              probe++;
            }
            if (probe < cx.end && cx.char(probe) === 41) {
              end = probe + 1;
              advanced = true;
              continue;
            }
            break;
          }
          if (stop.test(ch)) break;
          end++;
          advanced = true;
        }
        if (!advanced) return -1; // `https://` だけでは URL ではない
        return cx.addElement(cx.elt("BareURL", pos, end));
      },
    },
    {
      name: "RelaxedStrikethrough",
      before: "Emphasis",
      parse(cx, next, pos) {
        if (next !== TILDE) return -1;
        return parsePair(cx, pos, TILDE, StrikeDelim);
      },
    },
    {
      name: "HighlightInline",
      before: "Emphasis",
      parse(cx, next, pos) {
        if (next !== COLON) return -1;
        let end = pos + 1;
        while (end < cx.end && cx.char(end) === COLON) end++;
        // 両側とも ASCII 単語の中なら識別子の一部で確定（std::vector）
        if (asciiWordAt(cx, pos - 1) && asciiWordAt(cx, end)) return end;
        if (end - pos !== 2) return end;
        return parsePair(cx, pos, COLON, HighlightDelim);
      },
    },
  ],
};

/// `[[…]]` の中身からノート名を取る（ADR-0064: 縦棒の前）。**Rust の
/// `wikilink::normalize` と同じ形に整える** — NFC に寄せ、中の空白を 1 つに
/// 畳み、前後を落とす。索引はこの形で持つので、ここがずれると題名の照合に
/// 外れて別のノートを新しく作ってしまう（レビュー 2026-09-14）
export function wikilinkTarget(raw: string): string {
  // 表のセルでは縦棒を `\|` と逃がす（Obsidian と同じ）。その `\` は
  // 名前に入れない。Rust の `spans_in_line` と同じ規則
  const pipe = raw.indexOf("|");
  const name = pipe < 0 ? raw : raw.slice(0, pipe).replace(/\\$/, "");
  return name.normalize("NFC").trim().split(/\s+/).filter(Boolean).join(" ");
}
