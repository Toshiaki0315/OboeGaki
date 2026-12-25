// @vitest-environment jsdom
// 開いているノートと、ノートへの操作（19-4 で App.tsx から切り出した）。
// Tauri は lib/ipc を差し替え、同期は口（NoteSyncPort）を偽物にして見る

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../lib/ipc", () => ({
  confirmDialog: vi.fn(),
  createFromTemplate: vi.fn(),
  createNote: vi.fn(),
  dailyNote: vi.fn(),
  deleteForever: vi.fn(),
  emptyTrash: vi.fn(),
  moveNote: vi.fn(),
  pinNote: vi.fn(),
  placeManual: vi.fn(),
  placeMcpManual: vi.fn(),
  readNote: vi.fn(),
  renameNote: vi.fn(),
  restoreNote: vi.fn(),
  trashNote: vi.fn(),
}));

import * as ipc from "../lib/ipc";
import { LAST_NOTE_KEY } from "../lib/last-vault";
import {
  useNoteCommands,
  type NoteCommandsInput,
  type NoteSyncPort,
} from "./useNoteCommands";

const mocked = vi.mocked(ipc);

function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
    clear: () => map.clear(),
    key: () => null,
    get length() {
      return map.size;
    },
  };
}

function port(): NoteSyncPort {
  return {
    flush: vi.fn(async () => {}),
    settle: vi.fn(async () => true),
    secure: vi.fn(async () => true),
    park: vi.fn(async () => {}),
    markOpened: vi.fn(),
    dropPending: vi.fn(),
    adopt: vi.fn(),
    receive: vi.fn(() => true),
    renamed: vi.fn(),
    replaceRange: vi.fn(),
    holdSaves: vi.fn(() => vi.fn()),
  };
}

function input(over: Partial<NoteCommandsInput> = {}): NoteCommandsInput {
  return {
    vaultRoot: "/v",
    currentPath: null,
    notes: [],
    trashCount: 0,
    savedAt: null,
    selectNote: vi.fn(),
    refreshLists: vi.fn(async () => {}),
    sync: port(),
    onStatus: vi.fn(),
    onOpened: vi.fn(),
    editorText: () => undefined,
    defaultFolder: () => "",
    clearSelection: vi.fn(),
    storage: fakeStorage(),
    ...over,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocked.readNote.mockResolvedValue("# 題\n本文\n");
});

describe("useNoteCommands: 見出しに合わせた改名（21-11）", () => {
  test("test_保存のあと見出しが変わっていたら改名し_選択と予約の書き先を付け替える", async () => {
    mocked.renameNote.mockResolvedValue({
      path: "/v/新.md",
      rewritten: 0,
      failed: [],
    });
    mocked.readNote.mockResolvedValue("# 旧\n本文\n");
    const base = input({
      currentPath: "/v/旧.md",
      editorText: () => "# 新\n本文\n",
    });
    const { result, rerender } = renderHook(
      (props: NoteCommandsInput) => useNoteCommands(props),
      { initialProps: base },
    );
    await act(() => result.current.openNote("/v/旧.md")); // 表示中にする
    await act(async () => {
      rerender({ ...base, savedAt: 1 });
    });
    await vi.waitFor(() =>
      expect(base.selectNote).toHaveBeenCalledWith("/v/新.md"),
    );
    expect(base.sync.renamed).toHaveBeenCalledWith("/v/旧.md", "/v/新.md");
  });

  test("test_追従の改名の間は保存を止め_書き先を付け替えてから解く（31-7）", async () => {
    // 改名は長いと数秒かかる。間に打った字の自動保存が旧パスに書くと旧ファイルが蘇る
    const order: string[] = [];
    mocked.renameNote.mockImplementation(async () => {
      order.push("rename");
      return { path: "/v/新.md", rewritten: 0, failed: [] };
    });
    const sync = port();
    vi.mocked(sync.holdSaves).mockImplementation(() => {
      order.push("hold");
      return () => void order.push("release");
    });
    vi.mocked(sync.renamed).mockImplementation(() => void order.push("moved"));
    mocked.readNote.mockResolvedValue("# 旧\n本文\n");
    const base = input({
      currentPath: "/v/旧.md",
      editorText: () => "# 新\n本文\n",
      sync,
    });
    const { result, rerender } = renderHook(
      (props: NoteCommandsInput) => useNoteCommands(props),
      { initialProps: base },
    );
    await act(() => result.current.openNote("/v/旧.md"));
    await act(async () => rerender({ ...base, savedAt: 1 }));
    expect(order.slice(0, 4)).toEqual(["hold", "rename", "moved", "release"]);
  });

  test("test_追従の改名に失敗しても_止めた保存を解く（31-7）", async () => {
    mocked.renameNote.mockRejectedValue("失敗");
    const release = vi.fn();
    const sync = port();
    vi.mocked(sync.holdSaves).mockReturnValue(release);
    mocked.readNote.mockResolvedValue("# 旧\n本文\n");
    const base = input({
      currentPath: "/v/旧.md",
      editorText: () => "# 新\n本文\n",
      sync,
    });
    const { result, rerender } = renderHook(
      (props: NoteCommandsInput) => useNoteCommands(props),
      { initialProps: base },
    );
    await act(() => result.current.openNote("/v/旧.md"));
    await act(async () => rerender({ ...base, savedAt: 1 }));
    expect(release).toHaveBeenCalled();
  });

  test("test_B_を押した保存が追従を起動し_B_が先に開いても_選択を戻さない（実機の順序。21-12）", async () => {
    let finishRename: (outcome: {
      path: string;
      rewritten: number;
      failed: string[];
    }) => void = () => {};
    mocked.renameNote.mockImplementation(
      () => new Promise((resolve) => (finishRename = resolve)),
    );
    let finishReadB: (text: string) => void = () => {};
    mocked.readNote.mockImplementation((_root, path) =>
      path === "/v/b.md"
        ? new Promise<string>((resolve) => (finishReadB = resolve))
        : Promise.resolve("# 旧\n本文\n"),
    );
    const base = input({
      currentPath: "/v/旧.md",
      editorText: () => "# 新\n本文\n",
    });
    const { result, rerender } = renderHook(
      (props: NoteCommandsInput) => useNoteCommands(props),
      { initialProps: base },
    );
    // まず A（旧）を開いておく
    await act(() => result.current.openNote("/v/旧.md"));
    (base.selectNote as ReturnType<typeof vi.fn>).mockClear();
    // B を押す: 「開く」が世代を進め、A の未保存分を書き切る
    let opening: Promise<void> = Promise.resolve();
    act(() => {
      opening = result.current.openNote("/v/b.md");
    });
    // その保存で savedAt が進み、見出し追従が改名を始める（まだ A を表示中）
    await act(async () => {
      rerender({ ...base, savedAt: 1 });
    });
    await vi.waitFor(() => expect(mocked.renameNote).toHaveBeenCalled());
    // B が先に開き終える
    await act(async () => {
      finishReadB("# B\n");
      await opening;
    });
    expect(base.selectNote).toHaveBeenLastCalledWith("/v/b.md");
    // 遅れて改名が返る
    await act(async () => {
      finishRename({ path: "/v/新.md", rewritten: 0, failed: [] });
    });
    expect(base.selectNote).not.toHaveBeenCalledWith("/v/新.md");
    expect(base.selectNote).toHaveBeenLastCalledWith("/v/b.md");
  });

  test("test_同じノートを開き直す読み込みの間に改名が済んだら_新しいパスで開く（21-13）", async () => {
    mocked.readNote.mockResolvedValue("# 旧\n本文\n");
    const base = input({
      currentPath: "/v/旧.md",
      editorText: () => "# 新\n本文\n",
    });
    const { result, rerender } = renderHook(
      (props: NoteCommandsInput) => useNoteCommands(props),
      { initialProps: base },
    );
    await act(() => result.current.openNote("/v/旧.md"));
    let finishRename: (outcome: {
      path: string;
      rewritten: number;
      failed: string[];
    }) => void = () => {};
    mocked.renameNote.mockImplementation(
      () => new Promise((resolve) => (finishRename = resolve)),
    );
    let finishRead: (text: string) => void = () => {};
    mocked.readNote.mockImplementation((_root, path) =>
      path === "/v/新.md"
        ? Promise.resolve("# 新\n本文\n") // 動いた先での読み直し（21-15）
        : new Promise<string>((resolve) => (finishRead = resolve)),
    );
    // 見出し追従が改名を始める
    await act(async () => {
      rerender({ ...base, savedAt: 1 });
    });
    await vi.waitFor(() => expect(mocked.renameNote).toHaveBeenCalled());
    // 同じノートを開き直す（クイックオープン）。読み込みは改名の前に済んだが、
    // 応答は改名より後に返る
    let reopening: Promise<void> = Promise.resolve();
    act(() => {
      reopening = result.current.openNote("/v/旧.md");
    });
    await vi.waitFor(() => expect(mocked.readNote).toHaveBeenCalledTimes(2));
    await act(async () => {
      finishRename({ path: "/v/新.md", rewritten: 0, failed: [] });
    });
    await act(async () => {
      finishRead("# 新\n本文\n");
      await reopening;
    });
    // 旧パスで開き直さない（開くと旧パスへ書いて旧ファイルが蘇る）
    expect(base.selectNote).toHaveBeenLastCalledWith("/v/新.md");
    expect(base.sync.markOpened).toHaveBeenLastCalledWith({
      path: "/v/新.md",
      text: "# 新\n本文\n",
    });
  });

  test("test_開き直しの間に改名が輪になっても_最新の位置で開く（21-14）", async () => {
    mocked.readNote.mockResolvedValue("# A\n本文\n");
    const heading = { current: "# B\n本文\n" };
    const base = input({
      currentPath: "/v/A.md",
      editorText: () => heading.current,
    });
    const { result, rerender } = renderHook(
      (props: NoteCommandsInput) => useNoteCommands(props),
      { initialProps: base },
    );
    await act(() => result.current.openNote("/v/A.md"));
    // 開き直しの読み込みを止めておく
    let finishRead: (text: string) => void = () => {};
    mocked.readNote.mockImplementation(
      (_root, path) =>
        path === "/v/A.md"
          ? new Promise<string>((resolve) => (finishRead = resolve))
          : Promise.resolve("# B\n本文\n"), // 動いた先での読み直し（21-15）
    );
    let reopening: Promise<void> = Promise.resolve();
    act(() => {
      reopening = result.current.openNote("/v/A.md");
    });
    // その間に見出し追従が A→B→C→B と 3 回改名する
    const hops: [string, string, string][] = [
      ["/v/A.md", "/v/B.md", "# C\n本文\n"],
      ["/v/B.md", "/v/C.md", "# B\n本文\n"],
      ["/v/C.md", "/v/B.md", "# B\n本文\n"],
    ];
    let saved = 1;
    for (const [from, to, next] of hops) {
      mocked.renameNote.mockResolvedValueOnce({
        path: to,
        rewritten: 0,
        failed: [],
      });
      const calls = mocked.renameNote.mock.calls.length;
      await act(async () => {
        rerender({ ...base, currentPath: from, savedAt: saved++ });
      });
      await vi.waitFor(() =>
        expect(mocked.renameNote.mock.calls.length).toBe(calls + 1),
      );
      heading.current = next;
    }
    await act(async () => {
      finishRead("# B\n本文\n");
      await reopening;
    });
    // 実物は B にある（C ではない）
    expect(base.sync.markOpened).toHaveBeenLastCalledWith({
      path: "/v/B.md",
      text: "# B\n本文\n",
    });
  });

  test("test_改名が読み込みより先に済んで旧パスが読めなくても_動いた先で開く（21-15）", async () => {
    mocked.readNote.mockResolvedValue("# 旧\n本文\n");
    const base = input({
      currentPath: "/v/旧.md",
      editorText: () => "# 新\n本文\n",
    });
    const { result, rerender } = renderHook(
      (props: NoteCommandsInput) => useNoteCommands(props),
      { initialProps: base },
    );
    await act(() => result.current.openNote("/v/旧.md"));
    let finishRename: (outcome: {
      path: string;
      rewritten: number;
      failed: string[];
    }) => void = () => {};
    mocked.renameNote.mockImplementation(
      () => new Promise((resolve) => (finishRename = resolve)),
    );
    let failRead: (error: Error) => void = () => {};
    mocked.readNote.mockImplementation((_root, path) =>
      path === "/v/旧.md"
        ? new Promise<string>((_resolve, reject) => (failRead = reject))
        : Promise.resolve("# 新\n本文\n"),
    );
    await act(async () => {
      rerender({ ...base, savedAt: 1 });
    });
    await vi.waitFor(() => expect(mocked.renameNote).toHaveBeenCalled());
    let reopening: Promise<void> = Promise.resolve();
    act(() => {
      reopening = result.current.openNote("/v/旧.md");
    });
    await act(async () => {
      finishRename({ path: "/v/新.md", rewritten: 0, failed: [] });
    });
    await act(async () => {
      failRead(new Error("見つからない"));
      await reopening;
    });
    expect(base.onStatus).not.toHaveBeenCalledWith(
      expect.stringContaining("開けませんでした"),
    );
    expect(base.sync.markOpened).toHaveBeenLastCalledWith({
      path: "/v/新.md",
      text: "# 新\n本文\n",
    });
  });

  test("test_改名の往復中に別のノートを開いたら_選択を戻さない", async () => {
    let finish: (outcome: {
      path: string;
      rewritten: number;
      failed: string[];
    }) => void = () => {};
    mocked.renameNote.mockImplementation(
      () => new Promise((resolve) => (finish = resolve)),
    );
    mocked.readNote.mockResolvedValue("# B\n");
    const base = input({
      currentPath: "/v/旧.md",
      editorText: () => "# 新\n本文\n",
    });
    const { result, rerender } = renderHook(
      (props: NoteCommandsInput) => useNoteCommands(props),
      { initialProps: base },
    );
    await act(async () => {
      rerender({ ...base, savedAt: 1 });
    });
    await vi.waitFor(() => expect(mocked.renameNote).toHaveBeenCalled());
    // 往復の間に B を開き終える
    await act(() => result.current.openNote("/v/b.md"));
    expect(base.selectNote).toHaveBeenLastCalledWith("/v/b.md");
    await act(async () => {
      finish({ path: "/v/新.md", rewritten: 0, failed: [] });
    });
    // 予約の書き先は付け替えるが、選択は B のまま（A' に戻さない）
    expect(base.sync.renamed).toHaveBeenCalledWith("/v/旧.md", "/v/新.md");
    expect(base.selectNote).not.toHaveBeenCalledWith("/v/新.md");
    expect(base.selectNote).toHaveBeenLastCalledWith("/v/b.md");
  });
});

describe("useNoteCommands", () => {
  test("test_改名は開いている本文を差し替え_エディタは作り直さない（21-4）", async () => {
    mocked.renameNote.mockResolvedValue({
      path: "/v/新.md",
      rewritten: 0,
      failed: [],
    });
    mocked.readNote.mockResolvedValue("# 新\n本文\n");
    const given = input({ currentPath: "/v/旧.md" });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.rename("新"));
    expect(given.sync.adopt).toHaveBeenCalledWith({
      path: "/v/新.md",
      text: "# 新\n本文\n",
    });
    expect(given.sync.markOpened).toHaveBeenCalledWith({
      path: "/v/新.md",
      text: "# 新\n本文\n",
    });
    expect(result.current.editorSession).toBe(0);
  });

  test("test_改名の往復の間に打った字は消さず_見出しの行だけ差し替える（21-5）", async () => {
    mocked.renameNote.mockResolvedValue({
      path: "/v/新.md",
      rewritten: 0,
      failed: [],
    });
    mocked.readNote.mockResolvedValue("# 新\n本文\n");
    const editorText = vi
      .fn<() => string | undefined>()
      .mockReturnValueOnce("# 旧\n本文\n")
      .mockReturnValue("# 旧\n本文\n打った\n");
    const given = input({ currentPath: "/v/旧.md", editorText });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.rename("新"));
    expect(given.sync.adopt).not.toHaveBeenCalled();
    expect(given.sync.replaceRange).toHaveBeenCalledWith(0, 3, "# 新");
    expect(given.sync.markOpened).toHaveBeenCalledWith({
      path: "/v/新.md",
      text: "# 新\n本文\n",
    });
    // 予約の書き先はファイルが動いた直後に付け替える（旧パスが蘇らない。21-6）
    expect(given.sync.renamed).toHaveBeenCalledWith("/v/旧.md", "/v/新.md");
    const order = (given.sync.renamed as ReturnType<typeof vi.fn>).mock
      .invocationCallOrder[0];
    const replaced = (given.sync.replaceRange as ReturnType<typeof vi.fn>).mock
      .invocationCallOrder[0];
    expect(order).toBeLessThan(replaced);
  });

  test("test_見出しの無いノートを改名したら_Rust が足した見出しを先頭に差し込む（21-6）", async () => {
    mocked.renameNote.mockResolvedValue({
      path: "/v/新.md",
      rewritten: 0,
      failed: [],
    });
    // Rust の実出力の形（front matter の後ろに見出し。21-7）
    mocked.readNote.mockResolvedValue("---\nid: 1\n---\n# 新\n\n本文\n");
    const editorText = vi
      .fn<() => string | undefined>()
      .mockReturnValueOnce("---\nid: 1\n---\n本文\n")
      .mockReturnValue("---\nid: 1\n---\n本文\n打った\n");
    const given = input({ currentPath: "/v/無題.md", editorText });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.rename("新"));
    expect(given.sync.adopt).not.toHaveBeenCalled();
    expect(given.sync.replaceRange).toHaveBeenCalledWith(14, 14, "# 新\n\n");
    // 改名中は予約を止め、書き先を付け替えてから解く
    expect(given.sync.holdSaves).toHaveBeenCalledTimes(1);
    const release = (given.sync.holdSaves as ReturnType<typeof vi.fn>).mock
      .results[0].value as ReturnType<typeof vi.fn>;
    expect(release).toHaveBeenCalled();
    expect(release.mock.invocationCallOrder[0]).toBeGreaterThan(
      (given.sync.renamed as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0],
    );
  });

  test("test_閉じ区切りで終わる_front_matter_だけのノートでも_本文の先頭に見出しを差し込む（21-7）", async () => {
    mocked.renameNote.mockResolvedValue({
      path: "/v/新.md",
      rewritten: 0,
      failed: [],
    });
    mocked.readNote.mockResolvedValue("---\nid: 1\n---\n# 新\n");
    // 閉じ区切りの直後に打つと front matter のガードが改行を補う（21-2）ので、
    // エディタの本文はこの形になる
    const editorText = vi
      .fn<() => string | undefined>()
      .mockReturnValueOnce("---\nid: 1\n---")
      .mockReturnValue("---\nid: 1\n---\nx");
    const given = input({ currentPath: "/v/無題.md", editorText });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.rename("新"));
    expect(given.sync.replaceRange).toHaveBeenCalledWith(14, 14, "# 新\n\n");
  });

  test("test_改名の往復中に別のノートを開いたら_改名側は選択と本文を触らない（21-5）", async () => {
    let finishRename: (outcome: {
      path: string;
      rewritten: number;
      failed: string[];
    }) => void = () => {};
    mocked.renameNote.mockImplementation(
      () => new Promise((resolve) => (finishRename = resolve)),
    );
    mocked.readNote.mockResolvedValue("# B\n");
    const given = input({ currentPath: "/v/旧.md" });
    const { result } = renderHook(() => useNoteCommands(given));
    const renaming = result.current.rename("新");
    await act(() => result.current.openNote("/v/b.md"));
    await act(async () => {
      finishRename({ path: "/v/新.md", rewritten: 0, failed: [] });
      await renaming;
    });
    expect(given.selectNote).toHaveBeenCalledTimes(1);
    expect(given.selectNote).toHaveBeenCalledWith("/v/b.md");
    expect(given.sync.adopt).not.toHaveBeenCalled();
  });

  test("test_続けて別のノートを開いたら_遅れて解決した前のノートは捨てる（21-3）", async () => {
    let resolveA: (text: string) => void = () => {};
    mocked.readNote.mockImplementation((_root, path) =>
      path.endsWith("a.md")
        ? new Promise<string>((resolve) => (resolveA = resolve))
        : Promise.resolve("# B\n"),
    );
    const given = input();
    const { result } = renderHook(() => useNoteCommands(given));
    const first = result.current.openNote("/v/a.md");
    await act(() => result.current.openNote("/v/b.md"));
    expect(result.current.doc).toBe("# B\n");
    await act(async () => {
      resolveA("# A\n");
      await first;
    });
    expect(result.current.doc).toBe("# B\n");
    expect(given.selectNote).toHaveBeenCalledTimes(1);
    expect(given.selectNote).toHaveBeenCalledWith("/v/b.md");
  });

  test("test_開くと本文を持ち_選択と記憶と同期に知らせ_後始末を呼ぶ", async () => {
    const given = input();
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.openNote("/v/a.md", 3));
    expect(given.sync.settle).toHaveBeenCalled();
    expect(result.current.doc).toBe("# 題\n本文\n");
    expect(result.current.initialCursor).toBe(3);
    expect(result.current.editorSession).toBe(1);
    expect(given.selectNote).toHaveBeenCalledWith("/v/a.md");
    expect(given.sync.markOpened).toHaveBeenCalledWith({
      path: "/v/a.md",
      text: "# 題\n本文\n",
    });
    expect(given.storage!.getItem(LAST_NOTE_KEY)).toContain("a.md");
    expect(given.onOpened).toHaveBeenCalled();
  });

  test("test_読めなければ知らせて何も変えない", async () => {
    mocked.readNote.mockRejectedValue(new Error("gone"));
    const given = input();
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.openNote("/v/a.md"));
    expect(result.current.doc).toBeNull();
    expect(given.onStatus).toHaveBeenCalledWith(
      "開けませんでした: Error: gone",
    );
    expect(given.selectNote).not.toHaveBeenCalled();
  });

  test("test_作ると一覧を引き直してから開く", async () => {
    mocked.createNote.mockResolvedValue("/v/仕事/無題.md");
    const given = input({ defaultFolder: () => "仕事" });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.create());
    expect(mocked.createNote).toHaveBeenCalledWith("/v", "無題", "仕事");
    expect(given.refreshLists).toHaveBeenCalled();
    expect(given.selectNote).toHaveBeenCalledWith("/v/仕事/無題.md");
  });

  test("test_ピン留め中はゴミ箱へ移せない_確認も出さない", async () => {
    const given = input({
      notes: [
        { path: "/v/a.md", label: "a", preview: "", mtimeMs: 0, pinned: true },
      ],
    });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.trash("/v/a.md"));
    expect(mocked.confirmDialog).not.toHaveBeenCalled();
    expect(mocked.trashNote).not.toHaveBeenCalled();
    expect(given.onStatus).toHaveBeenCalledWith(
      "ピン留め中のノートはゴミ箱へ移せません（先にピンを外す）",
    );
  });

  test("test_開いているノートを捨てると予約を捨てて閉じる", async () => {
    mocked.confirmDialog.mockResolvedValue(true);
    mocked.trashNote.mockResolvedValue("/v/.trash/a.md");
    const given = input({ currentPath: "/v/a.md" });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.openNote("/v/a.md"));
    await act(() => result.current.trash());
    expect(given.sync.dropPending).toHaveBeenCalled();
    expect(result.current.doc).toBeNull();
    expect(given.selectNote).toHaveBeenLastCalledWith(null);
    expect(given.storage!.getItem(LAST_NOTE_KEY)).toBeNull();
  });

  test.each([
    ["1 件", ["/v/a.md"]],
    ["まとめて", ["/v/a.md", "/v/c.md"]],
  ])(
    "test_ゴミ箱へ移した直後に開いた別のノートを閉じない_%s（33-14）",
    async (_name, paths) => {
      mocked.confirmDialog.mockResolvedValue(true);
      mocked.trashNote.mockResolvedValue("/v/.trash/a.md");
      let listed: () => void = () => {};
      const given = input({
        currentPath: "/v/a.md",
        refreshLists: vi.fn(
          () => new Promise<void>((resolve) => (listed = resolve)),
        ),
      });
      const { result } = renderHook(() => useNoteCommands(given));
      await act(() => result.current.openNote("/v/a.md"));
      let trashing: Promise<void> = Promise.resolve();
      await act(async () => {
        trashing = result.current.trashMany(paths);
      });
      // 一覧の読み直しを待つ間に、別のノートを開いた
      await act(() => result.current.openNote("/v/b.md"));
      await act(async () => {
        listed();
        await trashing;
      });
      expect(result.current.doc).not.toBeNull();
      expect(given.selectNote).toHaveBeenLastCalledWith("/v/b.md");
    },
  );

  test("test_ゴミ箱へ移せなければ予約を捨てない（24-5）", async () => {
    // 以前は移す前に予約を捨てていて、移すのに失敗すると未保存の字が消えた
    mocked.confirmDialog.mockResolvedValue(true);
    mocked.trashNote.mockRejectedValue("移せない");
    const given = input({ currentPath: "/v/a.md" });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.openNote("/v/a.md"));
    await act(() => result.current.trash());
    expect(given.sync.dropPending).not.toHaveBeenCalled();
    expect(given.onStatus).toHaveBeenLastCalledWith("移せない");
    // 保存の止めは解く（止めたままだと以後の字が書かれない）
    const release = (given.sync.holdSaves as ReturnType<typeof vi.fn>).mock
      .results[0].value;
    expect(release).toHaveBeenCalled();
  });

  test("test_開いているノートは書き切ってから移し_移すまで保存を止める（24-5）", async () => {
    const order = (fn: unknown) =>
      (fn as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    mocked.confirmDialog.mockResolvedValue(true);
    mocked.trashNote.mockResolvedValue("/v/.trash/a.md");
    const given = input({ currentPath: "/v/a.md" });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.openNote("/v/a.md"));
    await act(() => result.current.trash());
    // ゴミ箱の中身に最後の字まで入る。移したあとの保存で元の場所に蘇らせない
    expect(order(given.sync.flush)).toBeLessThan(order(mocked.trashNote));
    const release = (given.sync.holdSaves as ReturnType<typeof vi.fn>).mock
      .results[0].value;
    expect(order(given.sync.dropPending)).toBeLessThan(order(release));
  });

  test("test_まとめて移すとき_開いているノートが移せなければ予約を捨てない（24-5）", async () => {
    mocked.confirmDialog.mockResolvedValue(true);
    mocked.trashNote.mockImplementation(async (_root: string, path: string) => {
      if (path === "/v/a.md") throw "移せない";
      return "/v/.trash/b.md";
    });
    const given = input({ currentPath: "/v/a.md" });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.openNote("/v/a.md"));
    await act(() => result.current.trashMany(["/v/a.md", "/v/b.md"]));
    expect(given.sync.dropPending).not.toHaveBeenCalled();
    expect(result.current.doc).not.toBeNull(); // 開いたまま
  });

  test("test_ピンは開いているノートなら本文を受け取り直す", async () => {
    mocked.pinNote.mockResolvedValue("---\npinned: true\n---\n# 題\n");
    const given = input({
      currentPath: "/v/a.md",
      notes: [
        { path: "/v/a.md", label: "a", preview: "", mtimeMs: 0, pinned: false },
      ],
    });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.pin());
    expect(mocked.pinNote).toHaveBeenCalledWith("/v", "/v/a.md", true);
    expect(given.sync.receive).toHaveBeenCalledWith({
      path: "/v/a.md",
      text: "---\npinned: true\n---\n# 題\n",
    });
    expect(given.onStatus).toHaveBeenCalledWith("ピン留めしました");
  });
});

describe("useNoteCommands: 開いているノートを動かす（24-1）", () => {
  const order = (fn: unknown) =>
    (fn as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];

  test("test_フォルダへ移す間は保存を止め_書き先を付け替えてから解く", async () => {
    mocked.moveNote.mockResolvedValue("/v/f/a.md");
    const given = input({ currentPath: "/v/a.md" });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.moveTo("/v/a.md", "f"));
    // 以前は止めも付け替えもせず、移す間に打った字の保存が旧パスに書いて
    // 旧ファイルが蘇った（開いた新しいパスには字が無い）
    expect(given.sync.holdSaves).toHaveBeenCalledTimes(1);
    expect(given.sync.renamed).toHaveBeenCalledWith("/v/a.md", "/v/f/a.md");
    const release = (given.sync.holdSaves as ReturnType<typeof vi.fn>).mock
      .results[0].value;
    expect(order(release)).toBeGreaterThan(order(given.sync.renamed));
  });

  test("test_開いていないノートを移すときは保存を止めない", async () => {
    mocked.moveNote.mockResolvedValue("/v/f/b.md");
    const given = input({ currentPath: "/v/a.md" });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.moveTo("/v/b.md", "f"));
    expect(given.sync.holdSaves).not.toHaveBeenCalled();
    expect(given.sync.renamed).not.toHaveBeenCalled();
  });

  test("test_フォルダの改名などでも同じ手順で動かせる（relocate）", async () => {
    const given = input({ currentPath: "/v/旧/a.md" });
    const { result } = renderHook(() => useNoteCommands(given));
    let moved = "";
    await act(async () => {
      moved = await result.current.relocate("/v/旧/a.md", async () => {
        // 動かしている最中は保存が止まっている
        expect(given.sync.holdSaves).toHaveBeenCalledTimes(1);
        return "/v/新/a.md";
      });
    });
    expect(moved).toBe("/v/新/a.md");
    expect(given.sync.settle).toHaveBeenCalled();
    expect(order(given.sync.settle)).toBeLessThan(order(given.sync.holdSaves));
    expect(given.sync.renamed).toHaveBeenCalledWith("/v/旧/a.md", "/v/新/a.md");
  });

  test("test_動かすのに失敗しても保存の止めは解く", async () => {
    const given = input({ currentPath: "/v/a.md" });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(async () => {
      await expect(
        result.current.relocate("/v/a.md", async () => {
          throw new Error("移せない");
        }),
      ).rejects.toThrow("移せない");
    });
    const release = (given.sync.holdSaves as ReturnType<typeof vi.fn>).mock
      .results[0].value;
    expect(release).toHaveBeenCalled();
    expect(given.sync.renamed).not.toHaveBeenCalled();
  });
});

describe("useNoteCommands: 施錠ノート（TASKS 13-3 / ADR-0062）", () => {
  test("test_鍵が無くて開けなければ_開けなかったとは言わず解錠を頼む", async () => {
    mocked.readNote.mockRejectedValue("note-locked");
    const given = input({ onLocked: vi.fn() });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.openNote("/v/秘密.md.enc"));
    expect(given.onLocked).toHaveBeenCalledWith("/v/秘密.md.enc");
    expect(given.onStatus).not.toHaveBeenCalledWith(
      expect.stringContaining("開けませんでした"),
    );
    expect(given.selectNote).not.toHaveBeenCalled();
  });

  test("test_ほかの失敗は今までどおり開けなかったと言う", async () => {
    mocked.readNote.mockRejectedValue("消えています");
    const given = input({ onLocked: vi.fn() });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.openNote("/v/a.md"));
    expect(given.onLocked).not.toHaveBeenCalled();
    expect(given.onStatus).toHaveBeenCalledWith(
      "開けませんでした: 消えています",
    );
  });
});

// 本文を書き換える操作の間は保存を止め、書き終えた本文を「どのノートのものか」
// ごと受け取らせる（31-2 / レビュー 2026-12-24）
describe("useNoteCommands: 開いているノートの書き換え（31-2）", () => {
  test("test_ピンは_書き切り_保存を止め_受け取らせてから_止めを解く", async () => {
    const order: string[] = [];
    const sync = port();
    vi.mocked(sync.flush).mockImplementation(async () => {
      order.push("flush");
    });
    vi.mocked(sync.holdSaves).mockImplementation(() => {
      order.push("hold");
      return () => order.push("release");
    });
    vi.mocked(sync.receive).mockImplementation(() => {
      order.push("receive");
      return true;
    });
    mocked.pinNote.mockImplementation(async () => {
      order.push("pin");
      return "---\npinned: true\n---\n# 題\n";
    });
    const given = input({ currentPath: "/v/a.md", sync });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.pin());
    expect(order).toEqual(["flush", "hold", "pin", "receive", "release"]);
    expect(sync.receive).toHaveBeenCalledWith({
      path: "/v/a.md",
      text: "---\npinned: true\n---\n# 題\n",
    });
  });

  test("test_まとめての書き換えは_開いているノートが対象だったときだけ読み直す", async () => {
    mocked.readNote.mockResolvedValue("置換後");
    const given = input({ currentPath: "/v/a.md" });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(async () => {
      await result.current.rewriteNotes(async () => ({ paths: ["/v/b.md"] }));
    });
    expect(given.sync.receive).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.rewriteNotes(async () => ({ paths: ["/v/a.md"] }));
    });
    expect(given.sync.receive).toHaveBeenCalledWith({
      path: "/v/a.md",
      text: "置換後",
    });
  });

  test("test_書き換えが失敗しても_保存の止めは解く", async () => {
    const release = vi.fn();
    const sync = port();
    vi.mocked(sync.holdSaves).mockReturnValue(release);
    const given = input({ currentPath: "/v/a.md", sync });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(async () => {
      await expect(
        result.current.rewriteNotes(async () => {
          throw new Error("だめ");
        }),
      ).rejects.toThrow("だめ");
    });
    expect(release).toHaveBeenCalled();
  });
});

describe("useNoteCommands: 保存できていない字があるとき（32-1）", () => {
  function stuck(over: Partial<NoteSyncPort> = {}): NoteSyncPort {
    return { ...port(), settle: vi.fn(async () => false), ...over };
  }

  test("test_続けないと答えたら_切り替えずに知らせる", async () => {
    mocked.confirmDialog.mockResolvedValue(false);
    const given = input({ currentPath: "/v/a.md", sync: stuck() });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.openNote("/v/b.md"));
    expect(mocked.confirmDialog).toHaveBeenCalledTimes(1);
    expect(mocked.confirmDialog.mock.calls[0][0]).toContain("「a」");
    expect(mocked.readNote).not.toHaveBeenCalled();
    expect(given.selectNote).not.toHaveBeenCalled();
    expect(given.sync.park).not.toHaveBeenCalled();
    expect(given.onStatus).toHaveBeenLastCalledWith(
      expect.stringContaining("保存できていない字がある"),
    );
  });

  test("test_続けると答えたら_退避を脇に置いてから切り替える", async () => {
    const order: string[] = [];
    mocked.confirmDialog.mockResolvedValue(true);
    const sync = stuck({
      park: vi.fn(async () => void order.push("park")),
      markOpened: vi.fn(() => void order.push("opened")),
    });
    const given = input({ currentPath: "/v/a.md", sync });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.openNote("/v/b.md"));
    expect(given.selectNote).toHaveBeenCalledWith("/v/b.md");
    expect(order).toEqual(["park", "opened"]);
  });

  test("test_退避できていなければ_消えると言って聞く", async () => {
    mocked.confirmDialog.mockResolvedValue(false);
    const sync = stuck({ secure: vi.fn(async () => false) });
    const given = input({ currentPath: "/v/秘密.md.enc", sync });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.openNote("/v/b.md"));
    expect(mocked.confirmDialog.mock.calls[0][0]).toContain("消えます");
  });

  test("test_改名は見送る（本文を読み直すので_打った字が消える）", async () => {
    const given = input({ currentPath: "/v/a.md", sync: stuck() });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.rename("新"));
    expect(mocked.renameNote).not.toHaveBeenCalled();
    expect(given.onStatus).toHaveBeenLastCalledWith(
      expect.stringContaining("保存できていない字がある"),
    );
  });

  test("test_フォルダへ移すのも見送る", async () => {
    const given = input({ currentPath: "/v/a.md", sync: stuck() });
    const { result } = renderHook(() => useNoteCommands(given));
    await act(() => result.current.moveTo("/v/a.md", "仕事"));
    expect(mocked.moveNote).not.toHaveBeenCalled();
    expect(given.onStatus).toHaveBeenLastCalledWith(
      "保存できていない字があるので、見送りました",
    );
  });
});
