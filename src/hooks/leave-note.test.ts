// @vitest-environment jsdom
// 保存できないままノートを替えたとき、打った字が残るか（32-1）。開く操作
// （useNoteCommands）と保存（useNoteSync）を本物どうしで繋いで見る

import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../lib/ipc", () => ({
  confirmDialog: vi.fn(),
  readNote: vi.fn(),
  writeNote: vi.fn(),
  stashNote: vi.fn(),
  discardStash: vi.fn(),
  parkStash: vi.fn(),
  moveStash: vi.fn(),
  noteExists: vi.fn(),
  pendingRecovery: vi.fn(async () => []),
  subscribeVaultChanged: vi.fn(() => () => {}),
}));

import * as ipc from "../lib/ipc";
import { useNoteCommands } from "./useNoteCommands";
import { useNoteSync } from "./useNoteSync";

const mocked = vi.mocked(ipc);

/// ディスクと退避の偽物。退避は Rust と同じく、脇へ置くと別の場所に移る
let disk: Record<string, string> = {};
let stash: Record<string, string> = {};
let parked: string[] = [];
let full = false;

beforeEach(() => {
  localStorage.clear();
  disk = { "/v/A.md": "# A\n元\n", "/v/B.md": "# B\n" };
  stash = {};
  parked = [];
  full = false;
  mocked.confirmDialog.mockReset().mockResolvedValue(true);
  mocked.readNote.mockImplementation(async (_root, path) => disk[path]);
  mocked.writeNote.mockImplementation(async (_root, path, text) => {
    if (full) throw new Error("No space left on device");
    disk[path] = text;
  });
  mocked.stashNote.mockImplementation(async (_root, path, text) => {
    stash[path] = text;
  });
  mocked.discardStash.mockImplementation(async (_root, path) => {
    delete stash[path];
  });
  mocked.parkStash.mockImplementation(async (_root, path) => {
    parked.push(stash[path]);
    delete stash[path];
  });
});

function setup() {
  let text = "";
  const { result } = renderHook(() => {
    const [path, selectNote] = useState<string | null>(null);
    const common = {
      vaultRoot: "/v",
      currentPath: path,
      onStatus: () => {},
      refreshLists: async () => {},
    };
    const sync = useNoteSync({
      ...common,
      historyMinutes: 60,
      readText: () => text,
      replaceText: (next) => void (text = next),
      onCloseNote: () => {},
      onRecovered: async () => {},
    });
    const commands = useNoteCommands({
      ...common,
      notes: [],
      trashCount: 0,
      savedAt: null,
      selectNote,
      sync: { ...sync, replaceRange: () => {} },
      editorText: () => text,
      defaultFolder: () => "",
      clearSelection: () => {},
    });
    return { sync, commands, path };
  });
  return {
    result,
    open: async (path: string) => {
      await act(() => result.current.commands.openNote(path));
      if (result.current.path === path) text = disk[path];
    },
    type: (next: string) => {
      text = next;
      act(() => result.current.sync.noteChanged(() => next));
    },
  };
}

describe("保存できないままノートを替える（32-1）", () => {
  test("test_替えると答えたら_戻って別の字が保存できても_前の字は退避に残る", async () => {
    const app = setup();
    await app.open("/v/A.md");
    full = true;
    app.type("# A\n元\n大事な追記\n");
    await app.open("/v/B.md");
    expect(app.result.current.path).toBe("/v/B.md");
    full = false;
    await app.open("/v/A.md");
    app.type("# A\n元\n別の字\n");
    await act(() => app.result.current.sync.flush());
    expect(disk["/v/A.md"]).toContain("別の字");
    expect(parked).toEqual(["# A\n元\n大事な追記\n"]);
  });

  test("test_替えないと答えたら_そのノートのまま_保存できるようになれば書ける", async () => {
    mocked.confirmDialog.mockResolvedValue(false);
    const app = setup();
    await app.open("/v/A.md");
    full = true;
    app.type("# A\n元\n大事な追記\n");
    await app.open("/v/B.md");
    expect(app.result.current.path).toBe("/v/A.md");
    full = false;
    await app.open("/v/B.md");
    expect(app.result.current.path).toBe("/v/B.md");
    expect(disk["/v/A.md"]).toContain("大事な追記");
    expect(mocked.confirmDialog).toHaveBeenCalledTimes(1);
  });

  test("test_保存できていれば聞かない", async () => {
    const app = setup();
    await app.open("/v/A.md");
    app.type("# A\n元\n追記\n");
    await app.open("/v/B.md");
    expect(mocked.confirmDialog).not.toHaveBeenCalled();
    expect(disk["/v/A.md"]).toContain("追記");
  });
});
