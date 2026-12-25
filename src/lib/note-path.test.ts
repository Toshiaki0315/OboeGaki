import { describe, expect, test } from "vitest";
import {
  isLockedPath,
  movedUnder,
  nfcUnder,
  noteFolder,
  noteLabel,
  noteStem,
} from "./note-path";

describe("noteStem", () => {
  test("test_フォルダと拡張子を外した幹", () => {
    expect(noteStem("/v/仕事/会議.md")).toBe("会議");
    expect(noteStem("/v/a.markdown")).toBe("a");
  });
  test("test_大文字の拡張子も外す", () => {
    expect(noteStem("/v/A.MD")).toBe("A");
  });
});

describe("noteLabel", () => {
  test("test_root_の直下だけを相対にする（root に似た別の場所は触らない。21-4）", () => {
    expect(noteLabel("/vault", "/vault2/a.md")).toBe("/vault2/a");
    expect(noteLabel("/vault", "/vault/日記/a.md")).toBe("日記/a");
  });

  test("test_保管フォルダからの相対で_フォルダは残す", () => {
    expect(noteLabel("/v", "/v/仕事/会議.md")).toBe("仕事/会議");
  });
  test("test_保管フォルダの外はそのまま", () => {
    expect(noteLabel("/v", "/elsewhere/x.md")).toBe("/elsewhere/x");
  });
});

describe("noteFolder", () => {
  test("test_入っているフォルダの相対パス", () => {
    expect(noteFolder("/v", "/v/仕事/会議/議事録.md")).toBe("仕事/会議");
  });
  test("test_直下は空", () => {
    expect(noteFolder("/v", "/v/メモ.md")).toBe("");
  });
});

describe("nfcUnder", () => {
  test("test_root からの相対部分を NFC に揃え_root は触らない（ADR-0050）", () => {
    // 実機 2026-09-09: 一覧に出ていた NFD の行を開いて終了 → 次の起動で
    // NFD のパスのまま開き、NFC で届く監視イベントと字面が合わず読み直されなかった
    const nfd = "99_テスト/フ\u{309A}ロシ\u{3099}ェクト.md";
    expect(nfcUnder("/v/ノ\u{3099}ート", `/v/ノ\u{3099}ート/${nfd}`)).toBe(
      "/v/ノ\u{3099}ート/99_テスト/プロジェクト.md",
    );
  });
  test("test_root の外はそのまま", () => {
    expect(nfcUnder("/v", "/other/フ\u{309A}.md")).toBe("/other/フ\u{309A}.md");
  });
});

describe("施錠ノート（TASKS 13-2 / ADR-0062）", () => {
  test("test_.md.enc_は施錠ノートで_題からは印ごと外す", () => {
    expect(isLockedPath("/v/仕事/秘密.md.enc")).toBe(true);
    expect(isLockedPath("/v/仕事/秘密.MD.ENC")).toBe(true);
    expect(isLockedPath("/v/仕事/秘密.md")).toBe(false);
    expect(isLockedPath("/v/.md.enc")).toBe(false);
    expect(noteStem("/v/仕事/秘密.md.enc")).toBe("秘密");
    expect(noteLabel("/v", "/v/仕事/秘密.md.enc")).toBe("仕事/秘密");
  });
});

describe("movedUnder", () => {
  test("test_動いたフォルダそのものと_その中を付け替える（32-14）", () => {
    expect(movedUnder("仕事", "仕事", "業務")).toBe("業務");
    expect(movedUnder("仕事/2026/7月", "仕事", "業務")).toBe("業務/2026/7月");
  });
  test("test_名前が似ているだけのフォルダは触らない", () => {
    expect(movedUnder("仕事2/a", "仕事", "業務")).toBe("仕事2/a");
    expect(movedUnder("家/仕事", "仕事", "業務")).toBe("家/仕事");
  });
  test("test_名前に_$_があっても化けない（32-17）", () => {
    expect(movedUnder("/v/a/n.md", "/v/a", "/v/$&-$1")).toBe("/v/$&-$1/n.md");
  });
});
