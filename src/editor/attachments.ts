// 画像の貼り付け / ドロップ取り込み（TASKS 1-2、参照実装 editor/attachments.py）。
//
// 判定と組み立ては純関数に置き、DOM イベント処理は薄い橋渡しに保つ。
// 「添付として扱うつもり」なら、読めなくても既定動作を止める —
// 素通しすると `file:///...png` という文字列が本文へ落ちる。

import { EditorView } from "@codemirror/view";
import type { EditorState, Extension, Text } from "@codemirror/state";

// 落とされたファイルを画像として扱う拡張子（参照実装 IMAGE_SUFFIXES に
// svg を足した — 要望 2026-09-09。Qt は QtSvg が無いと描けなかったが、
// WebView は `<img>` で素のまま描ける）
const IMAGE_SUFFIXES = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "tiff",
  "heic",
  "svg",
]);

type FileLike = { name?: string; type?: string };

export function isImageFile(file: FileLike): boolean {
  if (file.type?.startsWith("image/")) return true;
  const name = file.name ?? "";
  const dot = name.lastIndexOf(".");
  if (dot < 0) return false;
  return IMAGE_SUFFIXES.has(name.slice(dot + 1).toLowerCase());
}

export function pickImages<T extends FileLike>(files: readonly T[]): T[] {
  return files.filter(isImageFile);
}

export function looksLikeAttachment(files: readonly FileLike[]): boolean {
  return pickImages(files).length > 0;
}

/// 保存できた分の Markdown を改行で繋ぐ（参照実装 _insert_attachments）。
export function markdownFor(links: readonly (string | null)[]): string {
  return links.filter((link): link is string => Boolean(link)).join("\n");
}

/// 添付を保存して本文へ挿す Markdown（`![](attachments/…)`）を返す。
/// 保存できなかったら null（その分は本文に何も入れない）。
export type SaveAttachment = (
  data: Uint8Array,
  name: string,
) => Promise<string | null>;

/// 保存が終わったあとの挿し込み先。保存を待っている間に文書が変わって
/// いたら、捕まえた位置ではなく**今のカーソル位置**へ挿す — 古い位置は
/// 打ち込んだ文字の途中を指し得るし、文書が縮んでいれば範囲外で落ちる
///（レビュー 2026-09-04）。Text は不変なので同一性で「変わったか」が分かる。
export function insertionTarget(
  startDoc: Text,
  captured: { from: number; to: number },
  state: EditorState,
): { from: number; to: number } {
  if (
    state.doc === startDoc &&
    captured.from <= state.doc.length &&
    captured.to <= state.doc.length
  ) {
    return captured;
  }
  const head = state.selection.main.head;
  return { from: head, to: head };
}

async function saveAll(
  save: SaveAttachment,
  files: readonly File[],
): Promise<string> {
  const links = await Promise.all(
    files.map(async (file) => {
      try {
        return await save(new Uint8Array(await file.arrayBuffer()), file.name);
      } catch {
        return null;
      }
    }),
  );
  return markdownFor(links);
}

/// 変換が済むまで確かめ直す間隔（ms）
const COMPOSING_POLL_MS = 50;

/// 変換中でなくなってから `run` する（24-5 / T5）。保存や読み込みを待つ間に
/// 変換が始まっていることがあり、その最中に dispatch すると変換中の字と
/// 入れ違って壊れる。挿す位置は `run` の中で取り直すこと（待つ間に文書が変わる）。
/// 閉じたエディタは待たない（二度と変換が終わらない）
export function afterComposition(view: EditorView, run: () => void): void {
  if (!view.dom.isConnected) return;
  if (!view.composing) {
    run();
    return;
  }
  setTimeout(() => afterComposition(view, run), COMPOSING_POLL_MS);
}

function insertAt(view: EditorView, from: number, to: number, text: string) {
  if (!text) return;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + text.length },
    userEvent: "input.paste",
  });
}

/// 貼り付け・ドロップの画像を vault へ取り込む拡張。
export function attachmentEvents(save: SaveAttachment): Extension {
  return EditorView.domEventHandlers({
    paste: (event, view) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (!looksLikeAttachment(files)) return false;
      event.preventDefault();
      if (view.state.readOnly) return true;
      const startDoc = view.state.doc;
      const captured = {
        from: view.state.selection.main.from,
        to: view.state.selection.main.to,
      };
      void saveAll(save, pickImages(files)).then((text) =>
        afterComposition(view, () => {
          const target = insertionTarget(startDoc, captured, view.state);
          insertAt(view, target.from, target.to, text);
        }),
      );
      return true;
    },
    drop: (event, view) => {
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (!dropFiles(view, files, { x: event.clientX, y: event.clientY }, save))
        return false;
      event.preventDefault();
      return true;
    },
  });
}

/// 落とされたファイルを本文へ取り込む。画像が無ければ false（既定の処理へ）。
///
/// CM6 のイベントは `.cm-content` にしか付かないので、本文の外（余白・
/// 題名の周り）に落とされたぶんは App の外側で受けてここへ渡す（ADR-0043。
/// 誰も受けないと WebKit がそのファイルを開いてしまう）。
/// `at` は落とした座標。本文の外なら今のカーソル位置へ挿す。
export function dropFiles(
  view: EditorView,
  files: readonly File[],
  at: { x: number; y: number } | null,
  save: SaveAttachment,
): boolean {
  if (!looksLikeAttachment(files)) return false;
  // 読むだけのペインには入れない（34-16。dispatch は readOnly では止まらない）。
  // 受け取ったことにして、WebView がファイルを開くのは止める
  if (view.state.readOnly) return true;
  const startDoc = view.state.doc;
  const pos =
    (at ? view.posAtCoords(at) : null) ?? view.state.selection.main.head;
  void saveAll(save, pickImages(files)).then((text) =>
    afterComposition(view, () => {
      const target = insertionTarget(
        startDoc,
        { from: pos, to: pos },
        view.state,
      );
      insertAt(view, target.from, target.to, text);
    }),
  );
  return true;
}
