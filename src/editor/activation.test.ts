// Cmd+クリックの判定（ADR-0010/0011、参照実装 core/activation.py の移植）。

import { describe, expect, test } from "vitest";
import { EditorState } from "@codemirror/state";
import { activationAt } from "./activation";
import { LANG } from "./test-utils";

function at(doc: string, pos: number) {
  const state = EditorState.create({
    doc,
    extensions: [LANG],
  });
  return activationAt(state, pos);
}

describe("ノートリンクの範囲は [start, end)", () => {
  test("test_閉じの直後では発火しない（行末の空きに重ねても押せない）", () => {
    // タグ・URL と同じ規則に揃える。posAtCoords は行末に丸めるので、
    // ここを開けておくと**本文の右の余白**で指差しになる（実測 2026-09-13）
    const doc = "[[会議メモ]]";
    expect(at(doc, doc.length)).toBeNull();
    expect(at(doc, doc.length - 1)).toEqual({
      kind: "note",
      payload: "会議メモ",
    });
  });
});

describe("押せるかどうか（指差しに変える判断と同じ）", () => {
  // 画面の座標から引く側（activationHere）は DOM が要るので、ここでは
  // 「何が押せるか」の判断だけを見る。押せないものは押せそうに見せない
  const doc = "詳細は [[会議メモ]] と #仕事 と https://example.com と 地の文";

  test("test_リンク_タグ_URL は押せる", () => {
    expect(at(doc, doc.indexOf("会議"))?.kind).toBe("note");
    expect(at(doc, doc.indexOf("仕事"))?.kind).toBe("tag");
    expect(at(doc, doc.indexOf("example"))?.kind).toBe("link");
  });

  test("test_地の文は押せない", () => {
    expect(at(doc, doc.indexOf("地の文") + 1)).toBeNull();
  });

  test("test_押せない仕組みの URL は押せない（javascript: など）", () => {
    const risky = "[危ない](javascript:alert(1)) を押しても何も起きない";
    expect(at(risky, 2)).toBeNull();
  });
});

describe("名前は Rust の索引と同じ形に整える（wikilink::normalize）", () => {
  test("test_中の空白は_1_つに畳む", () => {
    // 索引は「会議 メモ」で持つのに、ここが「会議  メモ」を返すと題名の
    // 照合に外れて**別のノートを新しく作る**（レビュー 2026-09-14）
    const doc = "[[会議  メモ]]";
    expect(at(doc, 3)).toEqual({ kind: "note", payload: "会議 メモ" });
  });

  test("test_NFC_に寄せる", () => {
    const doc = "[[か\u3099]]";
    expect(at(doc, 3)).toEqual({ kind: "note", payload: "が" });
  });
});

describe("別名つきのノートリンク（ADR-0064）", () => {
  test("test_逃がした縦棒_backslash_も別名の区切り（表のセルの書き方）", () => {
    const doc = "[[会議メモ\\|前回]]";
    expect(at(doc, 3)).toEqual({ kind: "note", payload: "会議メモ" });
  });

  test("test_縦棒の前を名前として開く", () => {
    const doc = "詳細は [[会議メモ|前回のまとめ]] を見よ";
    expect(at(doc, doc.indexOf("会議") + 1)).toEqual({
      kind: "note",
      payload: "会議メモ",
    });
  });

  test("test_表示の側を押しても同じノートへ行く", () => {
    const doc = "詳細は [[会議メモ|前回のまとめ]] を見よ";
    expect(at(doc, doc.indexOf("前回") + 1)).toEqual({
      kind: "note",
      payload: "会議メモ",
    });
  });

  test("test_前後の空白は名前に入れない", () => {
    const doc = "[[ 会議メモ | 前回 ]]";
    expect(at(doc, 4)).toEqual({ kind: "note", payload: "会議メモ" });
  });

  test("test_名前が空なら拾わない（指す先が無い）", () => {
    const doc = "[[|表示だけ]]";
    expect(at(doc, 5)).toBeNull();
  });
});

describe("activationAt", () => {
  test("タグの上では絞り込み（名前は小文字に正規化）", () => {
    const doc = "本文の #Work/会議 です";
    const pos = doc.indexOf("#") + 2;
    expect(at(doc, pos)).toEqual({ kind: "tag", payload: "work/会議" });
  });

  test("範囲は [start, end)。終端の次の文字では発火しない", () => {
    const doc = "本文の #タグ です";
    const end = doc.indexOf("#") + 3; // "#タグ" の直後
    expect(at(doc, end)).toBeNull();
  });

  test("ノートリンクの上ではノートを開く", () => {
    const doc = "詳細は [[会議メモ]] を見よ";
    expect(at(doc, doc.indexOf("会議メモ") + 1)).toEqual({
      kind: "note",
      payload: "会議メモ",
    });
  });

  test("リンクは http/https/mailto だけ外へ開く", () => {
    const web = "リンクは [説明](https://example.com/a) です";
    expect(at(web, web.indexOf("説明"))).toEqual({
      kind: "link",
      payload: "https://example.com/a",
    });
    const mail = "宛先は [連絡](mailto:a@example.com) へ";
    expect(at(mail, mail.indexOf("連絡"))).toEqual({
      kind: "link",
      payload: "mailto:a@example.com",
    });
    const relative = "ほかは [メモ](notes/a.md) にある";
    expect(at(relative, relative.indexOf("メモ"))).toBeNull();
  });

  test("添付へのリンクはファイルとして開く（録音を聞き直す。ADR-0070）", () => {
    const doc = "[元の動画（1 分）](attachments/20261009-094159.mp4)";
    expect(at(doc, doc.indexOf("元"))).toEqual({
      kind: "file",
      payload: "attachments/20261009-094159.mp4",
    });
    // 空白や括弧で <…> に包んだ名前も
    const wrapped = "[録音](<attachments/会議 (1).m4a>)";
    expect(at(wrapped, wrapped.indexOf("録"))).toEqual({
      kind: "file",
      payload: "attachments/会議 (1).m4a",
    });
  });

  test("test_%_で書いた名前は_字に戻して開く（34-15）", () => {
    const file = (url: string) => at(`[x](${url})`, 1)?.payload;
    expect(file("attachments/%E4%BC%9A%E8%AD%B0%20(1).pdf")).toBe(
      "attachments/会議 (1).pdf",
    );
    // 戻せない `%` は、書いてあるとおりの名前
    expect(file("attachments/100%.pdf")).toBe("attachments/100%.pdf");
  });

  test("添付の外を指す相対パスは開かない", () => {
    for (const url of [
      "attachments/%2e%2e/a.mp4",
      "attachments/..%2Fa.mp4",
      "../attachments/a.mp4",
      "/etc/hosts",
      "attachments/../a.mp4",
    ]) {
      const doc = `[x](${url})`;
      expect(at(doc, 1)).toBeNull();
    }
  });

  test("オートリンクも開ける", () => {
    const doc = "そのまま <https://example.com> と書く";
    expect(at(doc, doc.indexOf("example"))).toEqual({
      kind: "link",
      payload: "https://example.com",
    });
  });

  test("画像とただの本文では何もしない", () => {
    const image = "![図](https://example.com/a.png) の上";
    expect(at(image, image.indexOf("図"))).toBeNull();
    expect(at("ただの本文です", 3)).toBeNull();
  });
});
