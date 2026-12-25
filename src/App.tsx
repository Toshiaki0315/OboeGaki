import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Editor, type EditorHandle } from "./editor/Editor";
import { useAssistant } from "./hooks/useAssistant";
import { useNoteSync } from "./hooks/useNoteSync";
import { useCaptureShortcut } from "./hooks/useCaptureShortcut";
import { useSearch } from "./hooks/useSearch";
import { useFreshImages } from "./hooks/useFreshImages";
import { useMcpHidden } from "./hooks/useMcpHidden";
import { useLatest } from "./hooks/useLatest";
import { useAppMenu } from "./hooks/useAppMenu";
import { useSaveOnLeave } from "./hooks/useSaveOnLeave";
import { useNoteCommands } from "./hooks/useNoteCommands";
import { useExport } from "./hooks/useExport";
import { useOutline } from "./hooks/useOutline";
import { usePreferences } from "./hooks/usePreferences";
import { editModeChecks, engineChecks } from "./lib/menu-checks";
import { failureText, runWithStatus } from "./lib/run-command";
import { editModeOf, nextEditMode, type EditMode } from "./lib/edit-mode";
import {
  rememberSidePane,
  restoreSidePane,
  toggleSidePane,
  type SideKind,
} from "./lib/side-pane";
import {
  AppContextMenus,
  menuOpener,
  type MenuKind,
  type OpenMenu,
} from "./components/AppContextMenus";
import {
  isPrompt,
  promptSpec,
  type OpenDialog,
  type OpenPrompt,
} from "./components/app-dialogs";
import { AssistantPane } from "./components/AssistantPane";
import { BacklinkBar } from "./components/BacklinkBar";
import { ChoiceDialog } from "./components/ChoiceDialog";
import { FolderSection } from "./components/FolderSection";
import { FormatToolbar } from "./components/FormatToolbar";
import { FuzzyPalette } from "./components/FuzzyPalette";
import { GraphDialog } from "./components/GraphDialog";
import { HistoryDialog } from "./components/HistoryDialog";
import { QiitaPublishDialog } from "./components/QiitaPublishDialog";
import { UnlockDialog } from "./components/UnlockDialog";
import { LockPasswordDialog } from "./components/LockPasswordDialog";
import { TranscribeProgressDialog } from "./components/TranscribeProgressDialog";
import { useTranscribe } from "./hooks/useTranscribe";
import { useAutoLock } from "./hooks/useAutoLock";
import { qiitaDraft } from "./lib/qiita";
import { parseFrontMatterMeta } from "./markdown/front-matter";
import { ListControls } from "./components/ListControls";

import { ListPalette } from "./components/ListPalette";
import { NoteActions } from "./components/NoteActions";
import { NoteTitle } from "./components/NoteTitle";
import { NoteRows } from "./components/NoteRows";
import { OutlinePane } from "./components/OutlinePane";
import { PreferencesDialog } from "./components/PreferencesDialog";
import { PromptDialog } from "./components/PromptDialog";
import { SavedSearchSection } from "./components/SavedSearchSection";
import { SearchHits } from "./components/SearchHits";
import { ReplacePanel } from "./components/ReplacePanel";
import { StatusBar } from "./components/StatusBar";
import { StyleCheckDialog } from "./components/StyleCheckDialog";

import { TableDialog } from "./components/TableDialog";
import { TagSection } from "./components/TagSection";
import { TaskSection } from "./components/TaskSection";
import { TrashRows } from "./components/TrashRows";

import {
  confirmMessage,
  dictUrl,
  handoffUrl,
  needsConfirm,
  searchUrl,
  type Handoff,
} from "./lib/handoff";
import { finderTarget, TRASH_FOLDER } from "./lib/finder";
import { APP_NAME } from "./lib/app-name";
import { isLockedPath, movedUnder, noteStem } from "./lib/note-path";
import {
  isHiddenFromMcp,
  relativeIn,
  hiddenByAncestor,
} from "./lib/mcp-hidden";
import { heldBackText, quitQuestion } from "./lib/unsaved";
import { windowTitle } from "./lib/window-title";
import { tagRenamePlan } from "./lib/tag-rename";
import { completeMatching, lineStartOffset } from "./markdown/tasks";
import { sectionOf, splitEmbedTarget } from "./markdown/section";
import type { EmbedResolver } from "./editor/embed";
import { startupAction } from "./lib/startup-note";
import {
  canDropAny,
  parseNoteDrag,
  rangeSelection,
  toggleSelection,
} from "./lib/note-selection";
import {
  folderDepth,
  folderLabel,
  newNoteFolder,
  splitFolders,
} from "./lib/folder-tree";
import { dayValue } from "./lib/day";
import { folderFilterLabel } from "./lib/trash-label";
import { canDropInto, isFileDrag, isNoteDrag } from "./lib/note-drop";
import { fontStack } from "./lib/fonts";
import type { Activation } from "./editor/activation";
import type { OutlineItem } from "./editor/outline";
import { renderMermaid, type MermaidTheme } from "./editor/mermaid";
import {
  referenceLives,
  restoreRightPane,
  RIGHT_PANE_KEY,
  type RightPane,
  togglePane,
} from "./lib/right-pane";
import { collectEmbeds } from "./lib/export-html";
import { extractNote } from "./lib/extract";
import { buildGraph, DEFAULT_DEPTH, graphToMermaid } from "./lib/graph";
import { checkStyle } from "./lib/style-check";
import { DEFAULT_FONT_PX, FONT_STEP_PX, zoomActionFor } from "./lib/font-size";
import {
  forgetLastNote,
  lastNoteFor,
  restoreLastVault,
  saveLastVault,
  vaultErrorText,
} from "./lib/last-vault";
import { contentWidthCss, resolveTheme } from "./lib/settings";
import {
  createNote,
  historyList,
  historyRead,
  historyUsage,
  NOTE_LOCKED,
  attachmentOpen,
  lockChangePassword,
  lockForget,
  lockState,
  lockUnlock,
  noteLock,
  noteUnlock,
  qiitaPublish,
  qiitaTokenClear,
  qiitaTokenSaved,
  qiitaTokenSet,
  llmModels,
  createFolder,
  duplicateNote,
  registerTemplate,
  deleteFolder,
  linkMap,
  moveNote,
  noteBacklinks,
  moveFolder,
  renameFolder,
  syncIndex,
  trashAttachments,
  unusedAttachments,
  historyRestore,
  imageSource,
  mcpConfig,
  templateList,
  readNote,
  saveAttachment,
  renameTag,
  subscribeVaultChanged,
  replaceApply,
  taskComplete,
  replacePreview,
  type ReplaceOptions,
  vaultIsEmpty,
  setWindowTitle,
  writeNote,
  type Backlink,
  type HistoryEntry,
  confirmDialog,
  defaultVault,
  openExternalUrl,
  openHandoffApp,
  openHandoffUrl,
  openInFinder as openInFinderIpc,
  pickFile,
  pickFolder,
  readClipboardText,
  revealInFinder,
  startupElapsedMs,
  subscribeIndexUpdated,
  subscribeIndexSynced,
  subscribeIndexSyncFailed,
  writeClipboardText,
  exitApp,
} from "./lib/ipc";
import { useAppStore } from "./stores/app";
import "./App.css";

// Phase 1 の骨格 UI: フォルダを開く → ノート一覧 → 編集 → 800ms 自動保存 →
// 新規・改名・ゴミ箱。3 ペイン構成・タグ・検索（spec §5.1）は後のフェーズで載せる。

/// 触らないまま施錠するまでの分（ADR-0062）
const AUTO_LOCK_MINUTES = 5;

/// Qiita のトークンの出し入れ（14-1）。参照を固定する（タブは変わるたびに聞き直す）
const QIITA_TOKEN = {
  saved: qiitaTokenSaved,
  save: qiitaTokenSet,
  clear: qiitaTokenClear,
};

function App() {
  const {
    vaultRoot,
    notes,
    tags,
    folders,
    trashNotes,
    tasks,
    currentPath,
    openVault,
    refresh,
    selectNote,
  } = useAppStore();
  const [status, setStatus] = useState("");
  // Claude（MCP）に渡さないもの。真実は `.mcp-ignore`（T1 と同じ構え）で、
  // ここはその写し（読み直しと付け外しは hooks/useMcpHidden）
  useFreshImages();
  const { hidden: mcpHiddenList, setHidden: setMcpHiddenFlag } =
    useMcpHidden(vaultRoot);
  const editorRef = useRef<EditorHandle>(null);
  // メニューのハンドラは一度だけ登録するので、最新値は ref で読む
  const vaultRootRef = useLatest(vaultRoot);
  const currentPathRef = useLatest(currentPath);
  // 検索・絞り込み・並び順は hook に（ADR-0049）。欄のフォーカスと
  // 「検索を保存」の窓だけをここで持つ
  const search = useSearch({
    vaultRoot,
    notes,
    storage: localStorage,
    onStatus: setStatus,
  });
  const {
    query,
    hits,
    searches,
    tagFilter,
    folderFilter,
    trashView,
    sortOrder,
    sortedNotes,
    setQuery: handleQueryChanged,
    filterByTag,
    filterByFolder,
    changeSort,
  } = search;
  // メニューのハンドラは一度だけ登録するので、最新の式は ref で読む
  const queryRef = useLatest(query);
  const searchInputRef = useRef<HTMLInputElement>(null);
  // 今開いているダイアログ（パレット・問い・環境設定・履歴・図…）。
  // **1 つの状態で持つ**ので、同時に 2 つ開くことが表現できない（20-2。
  // 外部の変更・削除・復元の 3 択は useNoteSync が持つ）
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const closeDialog = () => setDialog(null);

  function confirmSaveSearch(query: string, name: string) {
    closeDialog();
    search.rememberSearch(name, query);
    setStatus(`検索「${name}」を保存しました`);
  }

  // 環境設定・文字サイズ・PowerPoint の設定（19-4 で hooks/usePreferences に）
  const {
    settings,
    settingsRef,
    changeSettings,
    resetPreferences,
    startResize,
    fontSize,
    changeFontSize,
    pptxSettings,
    changePptxSettings,
    resetPptxSettings,
  } = usePreferences();
  // 自動保存・退避・外部変更・競合は hook に（ADR-0049）。本文はエディタ
  // から手で読み書きし、hook は EditorView を持たない
  const sync = useNoteSync({
    vaultRoot,
    currentPath,
    historyMinutes: settings.historyMinutes,
    readText: () => editorRef.current?.getText() ?? "",
    replaceText: (text) => editorRef.current?.replaceText(text),
    onStatus: setStatus,
    refreshLists: refresh,
    onCloseNote: () => noteCommands.closeNote(),
    onRecovered: async (written) => {
      if (written[0]) await noteCommands.openNote(written[0]);
    },
  });
  // フォーカスが外れる・隠れる・窓を閉じるときにも書き切る（spec §7.4 / 24-1）
  useSaveOnLeave(sync.flush, () => mayQuit());
  const { savedAt } = sync;
  // 開いているノートと、ノートへの操作（19-4 で hooks/useNoteCommands に）
  const noteCommands = useNoteCommands({
    vaultRoot,
    currentPath,
    notes,
    trashCount: trashNotes.length,
    savedAt,
    selectNote,
    refreshLists: refresh,
    // 改名で見出しの行だけ差し替える口（21-5）。編集として扱われ自動保存が走る
    sync: {
      ...sync,
      replaceRange: (from, to, insert) =>
        editorRef.current?.replaceRange(from, to, insert),
    },
    onStatus: setStatus,
    onOpened: () => discardPrintBody(), // 前のノートの印刷用の組みを捨てる（ADR-0038）
    onLocked: (path) => setDialog({ kind: "unlock", path }),
    editorText: () => editorRef.current?.getText(),
    defaultFolder: () => newNoteFolder(folderFilter),
    clearSelection: () => setSelectedNotes(new Set()),
  });
  const {
    doc,
    initialCursor,
    editorSession,
    openNote,
    adopt,
    clearDoc,
    create: handleCreate,
    daily: handleDailyNote,
    rename: handleRename,
    trash: handleTrash,
    trashMany: handleTrashMany,
    pin: handlePin,
    restore: handleRestore,
    deleteForever: handleDeleteForever,
    emptyTrash: handleEmptyTrash,
  } = noteCommands;
  const handlePlaceManual = () =>
    runWithStatus(setStatus, "手引きを置く", () =>
      noteCommands.place("manual"),
    );
  const handlePlaceMcpManual = () =>
    runWithStatus(setStatus, "MCP の手引きを置く", () =>
      noteCommands.place("mcp"),
    );
  /// 雛形の窓を閉じてから作る
  async function handleCreateFromTemplate(template: string) {
    closeDialog();
    await noteCommands.fromTemplate(template);
  }
  /// 開いているノート（右クリックからは開いていないノートも = target）をフォルダへ
  async function handleMoveNote(target: string | null, folder: string) {
    const path = target ?? currentPath;
    if (!vaultRoot || !path) return;
    closeDialog();
    await noteCommands.moveTo(path, folder);
  }
  // 環境設定ダイアログ（components/PreferencesDialog）。**開閉だけ**をここで
  // 持ち、タブやキャンセル用のスナップショットはダイアログの中で閉じる
  function openPreferences() {
    setDialog({ kind: "preferences" });
  }

  /// 履歴フォルダの大きさ（環境設定の「履歴の使用量」）。vault が無ければ 0。
  /// ダイアログが開いている間に何度も聞かないよう、参照を固定する
  const loadHistoryUsage = useCallback((): Promise<number> => {
    const root = vaultRootRef.current;
    return root ? historyUsage(root) : Promise.resolve(0);
  }, [vaultRootRef]); // ref は不変。lint が useLatest を ref と知らないので並べる

  /// Ollama に入っているモデル名（設定のモデル欄の選択肢）
  const loadInstalledModels = useCallback(
    (): Promise<string[]> => llmModels(settingsRef.current.llmPort),
    [settingsRef],
  );

  /// 左のペインは、中身が 1 つも無ければ畳む（空の帯を残さない）
  const leftVisible = settings.notesVisible || settings.treesVisible;

  const fontSizeRef = useLatest(fontSize);

  // 一覧の右クリックメニュー（ui/note_actions.py の役目）
  // 掴んでいるノートのパス。**ref で持つ** — dragover は毎フレーム飛ぶので、
  // 掴んだものまで state にすると打鍵と同じだけ再描画が走る
  // 掴んでいるノート（複数選択ならその全部。要望 2026-09-10）
  const draggingNotes = useRef<string[]>([]);
  // 一覧の複数選択。開いているノートとは別の集合（lib/note-selection）
  const [selectedNotes, setSelectedNotes] = useState<Set<string>>(new Set());
  // 保管フォルダを替えたら前の vault の選択は捨てる（検索・絞り込みは useSearch が捨てる）
  useEffect(() => {
    setSelectedNotes(new Set());
  }, [vaultRoot]);
  // 施錠ノートを解錠しているか（ADR-0062）。鍵そのものは Rust の中にだけある。
  // 保管フォルダを替えたら Rust も鍵を捨てる（vault_open）
  const [unlocked, setUnlocked] = useState(false);
  useEffect(() => {
    setUnlocked(false);
  }, [vaultRoot]);
  // 横に開いたノート（U-1）。**読むだけ**なので、保存も監視も繋がない
  // 横に開いた回数。Editor の作り直しは key だけなので、同じノートを開き直しても
  // 本文が新しくなるよう数える（再レビュー 2026-09-25 / 21-5）
  const [referenceSession, setReferenceSession] = useState(0);
  const [reference, setReference] = useState<{
    path: string;
    title: string;
    text: string;
  } | null>(null);
  // 右クリックのメニュー 8 種（本文・歯車・新規・ノート・タグ・フォルダ・目次・
  // ゴミ箱）。**1 つの状態で持つ**ので、同時に 2 つ開くことが表現できない（20-2）
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const closeMenu = () => setMenu(null);
  const openMenu = <K extends MenuKind>(kind: K) => menuOpener(setMenu, kind);

  /// 開いているノートを起点に、リンクの図を出す。
  /// **絞らないと開けない**ので、深さで区切る（M-2）。
  async function showLinkGraph(depth: number) {
    if (!vaultRoot || !currentPath) return;
    setStatus("リンクの図を組んでいます…");
    try {
      const links = (await linkMap(vaultRoot)).map(([from, to, relation]) => ({
        from,
        to,
        relation,
      }));
      const known = useAppStore
        .getState()
        .notes.map((entry) => noteStem(entry.path));
      const start = noteStem(currentPath);
      const built = buildGraph(start, links, { depth, known });
      const svg = await renderMermaid(
        graphToMermaid(built, [start]),
        diagramTheme,
      );
      if (!svg) {
        setStatus("図を組めませんでした");
        return;
      }
      setDialog({ kind: "graph", svg, dropped: built.dropped, depth });
      setStatus("");
    } catch (error) {
      setStatus(failureText("リンクの図を表示", error));
    }
  }

  /// 選んだところを別のノートに切り出し、元の場所に `[[題名]]` を残す
  /// （M-1 = 仮身化）。**題名は本文から決まる**ので、リンクの先は必ず解決する。
  async function handleExtract() {
    if (!vaultRoot || !currentPath) return;
    const selection = editorRef.current?.getSelection() ?? "";
    const taken = useAppStore
      .getState()
      .notes.map((entry) => noteStem(entry.path));
    const found = extractNote(selection, taken);
    if (!found) {
      setStatus("切り出す範囲を選んでください");
      return;
    }
    try {
      const path = await createNote(vaultRoot, found.title);
      await writeNote(
        vaultRoot,
        path,
        found.text,
        settingsRef.current.historyMinutes,
      );
      // **元の場所にはリンクだけ残す**（書いた文は新しいノートへ移った）。
      // リンクは**実際にできたファイル名**から組む — 題名の sanitize
      //（/ や : の置換、衝突時の連番）で found.title とずれると、
      // クリックのたびに 2 つ目のノートができる（レビュー 2026-09-04）
      const created = noteStem(path);
      // 作る間に別のノートへ移った・選び直したなら、そこには差し込まない（31-2）
      if (
        currentPathRef.current !== currentPath ||
        editorRef.current?.getSelection() !== selection
      ) {
        await refresh();
        setStatus(
          `「${created}」に写しました（選択が変わったので、元の文は残しています）`,
        );
        return;
      }
      editorRef.current?.replaceSelection(`[[${created}]]`);
      await sync.flush();
      await refresh();
      setStatus(`「${created}」に切り出しました`);
    } catch (error) {
      setStatus(`切り出せませんでした: ${String(error)}`);
    }
  }

  async function handleDuplicate(path: string) {
    if (!vaultRoot) return;
    // 打ちかけを書き切ってから写す。書けなければ、写しに入らないので見送る（32-1）
    if (!(await sync.settle())) return void setStatus(heldBackText("複製"));
    try {
      const copy = await duplicateNote(vaultRoot, path);
      await refresh();
      await openNote(copy);
      setStatus("複製しました");
    } catch (error) {
      setStatus(String(error));
    }
  }

  async function confirmRegisterTemplate(path: string, typed: string) {
    if (!vaultRoot) return;
    closeDialog();
    try {
      await registerTemplate(vaultRoot, path, typed);
      setStatus(`「${typed}」として登録しました（Cmd+Shift+N で使えます）`);
    } catch (error) {
      setStatus(String(error));
    }
  }

  /// 「Claude に渡さない」の付け外し（ピン留めと同じ手触り）。
  /// **フォルダでもノートでも同じ道**（`.mcp-ignore` に 1 行増える・減る）
  async function toggleMcpHidden(path: string) {
    if (!vaultRoot) return;
    const relative = relativeIn(vaultRoot, path);
    if (!relative) return;
    // 親フォルダごと隠れているなら、自分の 1 行を消しても何も変わらない。
    // 「渡します」と言って渡らないのが最悪なので、ここでも断る
    const ancestor = hiddenByAncestor(mcpHiddenList, relative);
    if (ancestor) {
      setStatus(`「${ancestor}」ごと隠れています。そちらで切り替えてください`);
      return;
    }
    const hidden = isHiddenFromMcp(mcpHiddenList, relative);
    try {
      await setMcpHiddenFlag(relative, !hidden);
      setStatus(
        hidden
          ? `「${relative}」を Claude に渡します`
          : `「${relative}」は Claude に渡しません`,
      );
    } catch (error) {
      setStatus(`変えられませんでした: ${String(error)}`);
    }
  }

  /// MCP の設定（Claude Desktop 用の JSON 断片）をクリップボードへ（10-6）。
  /// **パスを手で打たせない** — 束ねた `.app` の中のバイナリの場所も、
  /// 保管フォルダの場所も、アプリ側が知っている
  async function copyMcpConfig(): Promise<boolean> {
    if (!vaultRoot) return false;
    try {
      const snippet = await mcpConfig(vaultRoot);
      await writeClipboardText(snippet);
      setStatus(
        "MCP の設定をコピーしました（Claude Desktop の設定に貼って開き直してください）",
      );
      return true;
    } catch (error) {
      // 画面下の知らせは環境設定の裏に隠れる。**閉じたあとに残る**ぶんは
      // ここで、**その場で見えるぶん**は MCP タブが出す
      setStatus(failureText("コピー", error));
      return false;
    }
  }

  /// `[[名前]]` の形でクリップボードへ（別のノートから指すときに打ち直さない）。
  /// **知らせを出す** — クリップボードは目に見えないので、入ったか分からない。
  async function copyNoteLink(path: string) {
    const link = `[[${noteStem(path)}]]`;
    try {
      await writeClipboardText(link);
      setStatus(`${link} をコピーしました`);
    } catch (error) {
      setStatus(failureText("コピー", error));
    }
  }

  /// 文体を見る。**まずパレットで出す** — 本文に波線を引くのは打鍵ごとの
  /// 経路に入る（spec §6.6 の 16ms）ので、「見たいときに見る」形から始める。
  /// **空のパレットは出さない**（何も無いことが分かればよい）。
  function checkStyleNow() {
    const text = editorRef.current?.getText() ?? "";
    const found = checkStyle(text);
    if (found.length === 0) {
      setStatus("気になるところはありませんでした");
      return;
    }
    setDialog({ kind: "styleCheck", findings: found });
  }

  // 見出しパレット（Cmd+R、C-2）。**飛んだら閉じる道具**なので、
  // 出しっぱなしのアウトライン（Cmd+5）とは別に持つ
  /// 今のノートの見出しでパレットを開く。**空のパレットは出さない**
  /// （何も無いことが分かればよい）。
  function openHeadingPalette() {
    const found = editorRef.current?.getOutline() ?? [];
    if (found.length === 0) {
      setStatus("このノートには見出しがありません");
      return;
    }
    setDialog({ kind: "headings", items: found });
  }

  function jumpToHeading(item: OutlineItem | undefined) {
    if (!item) return;
    closeDialog();
    editorRef.current?.revealPos(item.from);
  }

  /// 開いているノートの本文を返す。環境設定の PowerPoint タブが「このノート」
  /// の下絵と収まり具合の見直し（GR-05）に使う。開いていなければ null。
  /// **currentPath ごとに 1 つ**にして、打鍵のたびに測り直させない
  const noteText = useMemo(
    () => (currentPath ? () => editorRef.current?.getText() ?? "" : null),
    [currentPath],
  );

  // 「直下」は行ではなく見出しに出す（要望 2026-09-05）
  const { root: rootNotes, sub: subFolders } = splitFolders(folders);

  // 左下のフォルダ / タグは排他で開く（ユーザー要望 2026-09-04）。
  // 両方開くと一覧が痩せすぎる。開いた側が縦の約 1/3 を使う
  const [sideOpen, setSideOpen] = useState<SideKind | null>(() =>
    restoreSidePane(localStorage),
  );
  function toggleSide(kind: SideKind) {
    setSideOpen((current) => {
      const next = toggleSidePane(current, kind);
      rememberSidePane(localStorage, next);
      return next;
    });
  }

  /// 表の挿入（TASKS 2-6）。行 × 列を聞いてから差し込む
  const openTableDialog = () => setDialog({ kind: "table" });
  // このノートを指しているノート（E-6）。本文の下に畳んで出す
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);

  /// 版の履歴（ADR-0023）。差分の「今の本文」は開いた時点で書き切ったもの
  /// （ADR-0054）
  async function openHistory() {
    if (!vaultRoot || !currentPath) return;
    if (isLockedPath(currentPath)) {
      setStatus("施錠したノートは版の履歴を残しません（ADR-0062）");
      return;
    }
    // 未保存分を書き切ってから一覧を出す。書けないまま版を戻すと、「今の内容も履歴に
    // 残ります」が嘘になる（32-1）
    if (!(await sync.settle())) return void setStatus(heldBackText("版の履歴"));
    try {
      const base = editorRef.current?.getText() ?? "";
      const entries = await historyList(vaultRoot, currentPath);
      setDialog({ kind: "history", entries, base });
    } catch (error) {
      setStatus(`履歴を開けませんでした: ${String(error)}`);
    }
  }

  async function restoreVersion(entry: HistoryEntry) {
    if (!vaultRoot || !currentPath) return;
    // **予約は聞く前に破棄する。** 確認ダイアログ中や書き戻しの直後に
    // 自動保存が発火すると、戻したはずの版が今の本文で潰れる
    //（レビュー 2026-09-04。openHistory が書き切っているので失うものは無い）
    sync.cancel();
    const ok = await confirmDialog(
      `${entry.stamp} の版に戻しますか？\n（今の内容も履歴に残ります）`,
      { title: APP_NAME, kind: "warning" },
    );
    if (!ok) return;
    let text: string;
    try {
      text = await historyRestore(vaultRoot, currentPath, entry.path);
    } catch (error) {
      setStatus(`版を戻せませんでした: ${String(error)}`);
      return;
    }
    adopt({ path: currentPath, text });
    closeDialog();
    setStatus(`${entry.stamp} の版に戻しました`);
  }

  // 右のペイン（アウトライン Cmd+5 / アシスタント Cmd+6）。**1 つの状態で
  // 持つ**ので、同時に開くことがそもそも表現できない（ADR-0022 / lib/right-pane）
  const [rightPane, setRightPane] = useState<RightPane>(() =>
    restoreRightPane(localStorage),
  );
  const outlineOpen = rightPane === "outline";
  // 出ていないときは数えない（ADR-0022）。**登録し直さない購読**（エディタの
  // コールバック）から見るので ref で持つ
  // 目次と統計（19-4 で hooks/useOutline に）。本文は EditorView から読む
  const outline = useOutline({
    open: outlineOpen,
    doc,
    currentPath,
    getOutline: () => editorRef.current?.getOutline() ?? [],
    getStats: () =>
      editorRef.current?.getStats() ?? { characters: 0, lines: 0 },
  });
  function toggleOutline() {
    const next = togglePane(rightPane, "outline");
    setRightPane(next);
    try {
      localStorage.setItem(RIGHT_PANE_KEY, next === "outline" ? "1" : "0");
    } catch {
      // 保存できなくても開閉自体は生かす
    }
  }

  /// 終えてよいか（終了と、本文の窓を閉じる前。24-1 / 32-1）。書き切れたか退避に残せて
  /// いればそのまま。どちらもできなければ聞く（施錠ノートは平文を退避しない）
  async function mayQuit(): Promise<boolean> {
    if (await sync.prepareToQuit()) return true;
    const open = currentPathRef.current;
    return confirmDialog(quitQuestion(open ? noteStem(open) : ""), {
      title: APP_NAME,
      kind: "warning",
    });
  }
  async function quit() {
    // 確かめるのに失敗しても終える（終えられないアプリにしない）
    if (await mayQuit().catch(() => true)) await exitApp();
  }

  async function chooseVault() {
    const picked = await pickFolder();
    if (typeof picked !== "string") return;
    // 前の vault の未保存分を書き切ってから移る。書けなければ聞く（32-1）
    const leave = await noteCommands.mayLeave();
    if (leave === "stay") {
      setStatus(heldBackText("保管フォルダの変更"));
      return;
    }
    if (leave === "unsaved") await sync.park();
    try {
      await openVault(picked, settingsRef.current.trashDays);
    } catch (error) {
      // 二重起動の断りも含めて、開けない理由をそのまま見せる
      setStatus(vaultErrorText(error));
      return;
    }
    // 選び直した vault は索引を**作り直す**（要望 2026-09-10）。よそで使って
    // いた・古いアプリで開いていた vault の索引は疑わしい。背景で走り、
    // 終わると index-synced が知らせて一覧を引き直す
    void syncIndex(picked, true);
    saveLastVault(localStorage, picked);
    clearDoc();
  }

  // アシスタント（TASKS 4-8 / ADR-0025）。**無ければ機能ごと畳む**
  const assistantOpen = rightPane === "assistant";

  // 設定で切られたら、開いていても閉じる（切ったのに出たままにしない）
  useEffect(() => {
    if (!settings.assistantEnabled && assistantOpen) setRightPane("none");
  }, [settings.assistantEnabled, assistantOpen]);
  // Ollama の状態と処理は hook に（ADR-0049）。本文はエディタから手で読む
  const assistant = useAssistant({
    open: assistantOpen,
    vaultRoot,
    currentPath,
    notes,
    settings,
    flushEdits: () => sync.flush(),
    noteText: () => editorRef.current?.getText() ?? "",
    onStatus: setStatus,
  });

  // 表示モード（通常 / ソース）。**ノートを跨いで続く** — 切り替えボタンが
  // 見えているのに、ノートを開き直すと戻るのは筋が悪い
  const [sourceMode, setSourceMode] = useState(false);
  // プレビューモード（ADR-0065）。持ち主はエディタで、ここはその写し
  const [wysiwygMode, setWysiwygMode] = useState(false);
  // 見え方の今（メニューと歯車の印に使う。要望 2026-09-13）。**持ち主は
  // エディタ**で、ここはその写し
  const [editorModes, setEditorModes] = useState({
    focus: false,
    typewriter: false,
  });

  // 図の見た目（ADR-0021）。新しく開くノートにも渡す
  const [diagramTheme, setDiagramTheme] = useState<MermaidTheme>("light");

  // 書き出し・印刷・取り込み（19-4 で hooks/useExport に切り出した）
  const {
    printBody,
    discardPrintBody,
    handlePrint,
    handleExport,
    handleExportDocx,
    handleExportQiita,
    handleExportPptx,
    handleImport,
  } = useExport({
    vaultRoot,
    currentPath,
    settings,
    pptxSettings,
    diagramTheme,
    settle: sync.settle,
    resolveEmbeds,
    onStatus: setStatus,
    refreshLists: refresh,
    openNote,
    // 取り込みも新しいノートと同じく、選んでいるフォルダに作る（要望 2026-10-01）
    defaultFolder: () => newNoteFolder(folderFilter),
  });

  // 見た目（テーマ）。**「システムに合わせる」も含めて data-theme を書く** —
  // CSS 側に @media を持たせると、手で選んだ設定と 2 か所で決まってずれる
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const resolved = resolveTheme(settings.theme, media.matches);
      document.documentElement.dataset.theme = resolved;
      setDiagramTheme(resolved);
      // 図もテーマに合わせて描き直す（ADR-0021）
      editorRef.current?.setDiagramTheme(resolved);
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [settings.theme]);

  // 開いた vault で**前回開いていたノート**を開く（要望 2026-09-08）。
  // 覚えが無い・もう無ければ**一番上のノート**（要望 2026-09-04）。
  //
  // **vault ごとに一度だけ。** 一覧が変わるたびに開き直すと、ノートを
  // 捨てたり絞り込んだりしたときに、勝手に別のノートへ飛んでしまう。
  // 既に何か開いていれば触らない（復元や引き継ぎを上書きしない）。
  //
  // 空の vault では**ディスクを見てから**「無題」を作る（要望 2026-09-10。
  // 判断は lib/startup-note）
  const openedFirstFor = useRef<string | null>(null);
  // ディスクにノートが無いか（一覧が空のときだけ聞く。vault ごと）
  const [emptyOnDisk, setEmptyOnDisk] = useState<{
    root: string;
    empty: boolean;
  } | null>(null);
  useEffect(() => {
    if (!vaultRoot || currentPath) return;
    if (openedFirstFor.current === vaultRoot) return;
    const action = startupAction({
      remembered: lastNoteFor(localStorage, vaultRoot),
      notes,
      sorted: sortedNotes,
      emptyOnDisk: emptyOnDisk?.root === vaultRoot ? emptyOnDisk.empty : null,
    });
    if (action.kind === "wait") return; // 索引が育つ（index-updated）のを待つ
    if (action.kind === "ask-disk") {
      const root = vaultRoot;
      vaultIsEmpty(root)
        .then((empty) => setEmptyOnDisk({ root, empty }))
        .catch(() => {});
      return;
    }
    openedFirstFor.current = vaultRoot;
    if (action.kind === "create") {
      void handleCreate("");
      return;
    }
    if (action.forget) forgetLastNote(localStorage);
    void openNote(action.path);
    // openNote / handleCreate は毎描画で作り直されるが、開くかどうかは
    // 上の条件で決まる
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vaultRoot, currentPath, notes, sortedNotes, emptyOnDisk]);

  // 前回の vault を開き直す（TASKS 1-1）。覚えが無ければ既定の場所を開く
  // （ADR-0032 決定 3）。開けなければ黙って選択画面のまま
  useEffect(() => {
    if (vaultRootRef.current) return;
    const days = settingsRef.current.trashDays;
    void restoreLastVault(localStorage, (root) => openVault(root, days))
      .then(async (restored) => {
        if (restored) return;
        // **覚えていない人にフォルダを選ばせない。** 既定の場所を開いて、
        // 無ければそこに作る（`vault_open` が中身を整える）。
        // 場所を保存はしない — 保存すると、あとで新しい既定へ移った人が
        // 旧い場所に留まってしまう（既定値運用のまま置いておく）
        const fallback = await defaultVault();
        await openVault(fallback, days);
      })
      .catch((error) => {
        // 別の窓が同じ vault を開いている（記憶は消さない）
        setStatus(vaultErrorText(error));
      });
    // 起動時に一度だけ
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /// 「＋ 新規」に添える置き場所の説明（要望 2026-09-07。絞っているフォルダの中）
  const newNoteTitle = newNoteFolder(folderFilter)
    ? `「${newNoteFolder(folderFilter)}」の中に作る`
    : "直下に作る";

  /// テンプレートを選ぶ（Cmd+Shift+N）。**題名は聞かない** — 雛形の名前を
  /// そのまま題名にする（題名の欄で直せば見出しも追いかける = ADR-0005）。
  /// ダイアログを 2 枚重ねるより、開いてすぐ書けるほうが速い。
  async function chooseTemplate() {
    if (!vaultRoot) return;
    const found = await templateList(vaultRoot);
    if (found.length === 0) {
      setStatus(`「${vaultRoot}/templates」に .md を置くと、ここから使えます`);
      return;
    }
    setDialog({ kind: "templates", paths: found });
  }

  /// 日付を選ぶ窓（7-5）。既定は今日。
  function openDayDialog() {
    setDialog({ kind: "day", date: dayValue(new Date()) });
  }
  function confirmDay(day: string) {
    closeDialog();
    void handleDailyNote(day);
  }

  /// フォルダが動いたら（`to` が null なら消えたら）、そこやその中のフォルダでの
  /// 絞り込みを付け替える（32-14。古い名前が残ると一覧が空になる）
  function followFolder(from: string, to: string | null) {
    if (folderFilter === null) return;
    const next = movedUnder(folderFilter, from, to ?? "");
    if (next !== folderFilter) filterByFolder(to === null ? null : next);
  }

  async function confirmFolderName(
    dialog: Extract<OpenDialog, { kind: "folder" }>,
    typed: string,
  ) {
    if (!vaultRoot) return;
    closeDialog();
    try {
      if (dialog.mode === "create") {
        const parent = dialog.folder ? `${dialog.folder}/` : "";
        await createFolder(vaultRoot, `${parent}${typed}`);
        setStatus(`フォルダ「${typed}」を作りました`);
      } else {
        // 開いているノートがこの中なら、そのパスも変わる。改名と同じ手順で動かし
        // （書き切り・保存を止める・書き先を付け替える。24-1）、開き直して追いかける。
        // 以前は動かした**後**に書き切っていて、待っていた保存が旧フォルダに書いた
        const inside = `${vaultRoot}/${dialog.folder}`;
        let renamed = dialog.folder;
        if (currentPath?.startsWith(`${inside}/`)) {
          const moved = await noteCommands.relocate(currentPath, async () => {
            renamed = await renameFolder(vaultRoot, dialog.folder, typed);
            return movedUnder(currentPath, inside, `${vaultRoot}/${renamed}`);
          });
          await openNote(moved);
        } else {
          renamed = await renameFolder(vaultRoot, dialog.folder, typed);
        }
        followFolder(dialog.folder, renamed);
        setStatus(`フォルダの名前を「${typed}」に変えました`);
      }
      await refresh();
    } catch (error) {
      setStatus(String(error));
    }
  }

  /// 名前を 1 つ聞く窓 5 種の決定。字面は components/app-dialogs.promptSpec
  function confirmPrompt(prompt: OpenPrompt, typed: string) {
    switch (prompt.kind) {
      case "day":
        return confirmDay(typed);
      case "tag":
        return void confirmTagName(prompt.tag, typed);
      case "folder":
        return void confirmFolderName(prompt, typed);
      case "saveSearch":
        return confirmSaveSearch(prompt.query, typed);
      case "template":
        return void confirmRegisterTemplate(prompt.path, typed);
    }
  }

  /// タグの改名・統合（ADR-0055 / 12-4）。統合なら確認を 1 回挟む。開いて
  /// いるノートは先に書き切り、対象だったら読み直す
  async function confirmTagName(from: string, typed: string) {
    closeDialog();
    if (!vaultRoot) return;
    const plan = tagRenamePlan(
      tags.map((entry) => entry.tag),
      from,
      typed,
    );
    if (plan.kind === "same") return;
    if (plan.kind === "invalid") {
      setStatus("タグの名前に空白と # は使えません");
      return;
    }
    if (plan.kind === "merge") {
      const ok = await confirmDialog(
        `「#${from}」を「#${plan.to}」に統合しますか？\n（全ノートの #${from} が #${plan.to} になります）`,
        { title: APP_NAME, kind: "warning" },
      );
      if (!ok) return;
    }
    try {
      const outcome = await noteCommands.rewriteNotes(() =>
        renameTag(vaultRoot, from, plan.to),
      );
      if (tagFilter === from) filterByTag(plan.to.toLowerCase());
      await refresh();
      const head =
        plan.kind === "merge"
          ? `「#${from}」を「#${plan.to}」に統合しました（${outcome.notes} 件のノート）`
          : `「#${from}」を「#${plan.to}」にしました（${outcome.notes} 件のノート）`;
      setStatus(
        outcome.failed.length
          ? `${head}（書けなかった: ${outcome.failed.join("、")}）`
          : head,
      );
    } catch (error) {
      setStatus(failureText("タグを改名", error));
    }
  }

  /// やること一覧から、そのノートのその行へ（ADR-0056）。行番号は 0 始まり
  async function openTask(relative: string, line: number) {
    if (!vaultRoot) return;
    const path = `${vaultRoot}/${relative}`;
    try {
      const text = await readNote(vaultRoot, path);
      await openNote(path, lineStartOffset(text, line) ?? 0);
    } catch (error) {
      setStatus(`開けませんでした: ${String(error)}`);
    }
  }

  /// やること一覧の箱を押した: 完了にする。開いているノートならエディタで
  /// 書く（自動保存が走る）。閉じているノートは Rust が書き、索引を更新する
  async function completeTask(relative: string, line: number, text: string) {
    if (!vaultRoot) return;
    const path = `${vaultRoot}/${relative}`;
    if (path === currentPath && editorRef.current) {
      // 一覧の行番号は保存後の索引の写し。開いているノートは保存前の字が先に
      // 進んでいることがあるので、文も突き合わせる（閉じているノートの
      // task_complete と同じ規則。レビュー 2026-09-27）
      const found = completeMatching(editorRef.current.getText(), line, text);
      if (found.kind === "edit") {
        const { from, to, insert } = found.edit;
        editorRef.current.replaceRange(from, to, insert);
      }
      // 一覧は保存のあとの索引更新で消える。待たずに手元で消す。ずれていたときも
      // 保存して索引を今の本文に揃えれば、一覧が正しい行番号で出直す
      await sync.flush();
      await refresh();
      if (found.kind === "mismatch") {
        setStatus(
          "やることの行がずれていました。一覧を更新したので、もう一度お試しください",
        );
      }
      return;
    }
    try {
      await taskComplete(vaultRoot, path, line, text);
      await refresh();
    } catch (error) {
      setStatus(failureText("完了に", error));
    }
  }

  /// 埋め込み `![[名前]]` の解決（ADR-0058）。名前はノートの題名（ファイル名の
  /// 幹）で、`[[…]]` を開くときと同じ規則。見張りは vault-changed をパスで絞る
  const embedResolverForEditor: EmbedResolver = {
    resolve: async (name) => {
      if (!vaultRoot) return null;
      const wanted = name.toLowerCase();
      const entry = useAppStore
        .getState()
        .notes.find((note) => noteStem(note.path).toLowerCase() === wanted);
      // 施錠ノートの中身を、埋め込みで普通のノート（とその書き出し）へ出さない（ADR-0062）
      if (!entry || isLockedPath(entry.path)) return null;
      try {
        return {
          path: entry.path,
          text: await readNote(vaultRoot, entry.path),
        };
      } catch {
        return null;
      }
    },
    open: (path) => void openNote(path),
    watch: (path, onChange) =>
      subscribeVaultChanged((change) => {
        if (change.path === path) onChange();
      }),
  };

  /// 書き出し・印刷の前に埋め込みの中身を集める（HTML / PDF は展開する。
  /// 読む側に元のノートは無い）。深さは 1
  async function resolveEmbeds(text: string): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const target of collectEmbeds(text)) {
      const { name, heading } = splitEmbedTarget(target);
      const source = await embedResolverForEditor.resolve(name);
      if (!source) continue;
      const body = heading ? sectionOf(source.text, heading) : source.text;
      if (body !== null) found.set(target, body);
    }
    return found;
  }

  /// パスワードで解錠し、開こうとしていたノートを開く（13-3）。違えば窓に出す
  async function unlockAndOpen(path: string, password: string) {
    if (!vaultRoot) return;
    await lockUnlock(vaultRoot, password);
    setUnlocked(true);
    closeDialog();
    await openNote(path);
  }

  /// 施錠する（13-3）。**書き切ってから鍵を消し**、開いている施錠ノートを閉じる —
  /// 先に鍵を消すと、打ちかけのぶんを書けずに失う。
  /// 開いている施錠ノートに書けていない字があれば見送って false を返す（31-10）—
  /// 平文は退避しないので、鍵を消して閉じるとその字がどこにも残らない
  async function lockNow(): Promise<boolean> {
    const settled = await sync.settle();
    const open = currentPathRef.current;
    if (open && isLockedPath(open) && !settled) {
      setStatus(
        "保存できていない字があるので、施錠を見送りました（施錠すると消えます）",
      );
      return false;
    }
    try {
      await lockForget();
    } catch (error) {
      setStatus(failureText("施錠", error));
      return false;
    }
    setUnlocked(false);
    // 待つ間に別のノートへ移っていることがあるので、いま開いているもので見る
    const shown = currentPathRef.current;
    if (shown && isLockedPath(shown)) noteCommands.closeNote();
    // 横に出した施錠ノートも閉じる（平文を画面に残さない）
    if (reference && isLockedPath(reference.path)) closeReference();
    setStatus("施錠しました");
    return true;
  }

  /// 開いているノートを施錠する（13-5）。解錠していればそのまま、していなければ
  /// パスワードを聞く（保管フォルダで最初なら決めてもらう）
  async function lockCurrent() {
    if (!vaultRoot || !currentPath) return;
    if (isLockedPath(currentPath)) {
      setStatus("このノートは施錠してあります");
      return;
    }
    if (!(await sync.settle())) return void setStatus(heldBackText("施錠"));
    const state = await lockState(vaultRoot);
    if (!state.unlocked) {
      setDialog({
        kind: "lockPassword",
        mode: state.hasLockedNotes ? "enter" : "create",
        path: currentPath,
      });
      return;
    }
    const ok = await confirmDialog(
      `「${noteStem(currentPath)}」を施錠しますか？\n（このノートの版の履歴は消えます）`,
      { title: APP_NAME, kind: "warning" },
    );
    if (ok) await lockPath(currentPath);
  }

  /// 施錠して、施錠したノートを開き直す。password は解錠していないときだけ
  async function lockPath(path: string, password?: string) {
    if (!vaultRoot) return;
    // 改名と同じ手順で動かす。間に打った字の自動保存が旧パスに書くと、平文の `.md` が
    // 蘇る（31-10）
    const locked = await noteCommands.relocate(path, () =>
      noteLock(vaultRoot, path, password),
    );
    setUnlocked(true);
    closeDialog();
    await refresh();
    await openNote(locked);
    setStatus("施錠しました（このノートの版の履歴は消しました）");
  }

  /// 開いている施錠ノートの施錠を外す（13-5）。中身は普通のノートとして保存される
  async function unlockCurrent() {
    if (!vaultRoot || !currentPath) return;
    if (!isLockedPath(currentPath)) {
      setStatus("このノートは施錠していません");
      return;
    }
    const ok = await confirmDialog(
      `「${noteStem(currentPath)}」の施錠を外しますか？\n（中身は普通のノートとして保存され、検索にも出ます）`,
      { title: APP_NAME, kind: "warning" },
    );
    if (!ok) return;
    try {
      const plain = await noteCommands.relocate(currentPath, () =>
        noteUnlock(vaultRoot, currentPath),
      );
      await refresh();
      await openNote(plain);
      setStatus("施錠を外しました");
    } catch (error) {
      setStatus(`施錠を外せませんでした: ${String(error)}`);
    }
  }

  /// 施錠のパスワードを変える（13-5）
  async function changeLockPassword(next: string, current: string) {
    if (!vaultRoot) return;
    // 書き直しの間に古い鍵で保存すると、そのノートだけ新しい鍵で開けなくなる（31-10）
    const count = await noteCommands.whileHeld(() =>
      lockChangePassword(vaultRoot, current, next),
    );
    setUnlocked(true);
    closeDialog();
    setStatus(
      `${count} 件の施錠したノートを新しいパスワードで施錠し直しました`,
    );
  }

  async function openLockPasswordChange() {
    if (!vaultRoot) return;
    if (!(await lockState(vaultRoot)).hasLockedNotes) {
      setStatus("施錠したノートがありません");
      return;
    }
    setDialog({ kind: "lockPassword", mode: "change", path: null });
  }

  // 音声・動画から議事録のノートを作る（ADR-0070 / 28-4）
  const transcribe = useTranscribe({
    vaultRoot,
    settings,
    defaultFolder: () => newNoteFolder(folderFilter),
    refreshLists: refresh,
    openNote,
    onStatus: setStatus,
  });

  // 触らないまま 5 分で施錠する（ADR-0062 決定 2: 席を外した隙に読まれない）
  useAutoLock({
    unlocked,
    minutes: AUTO_LOCK_MINUTES,
    onLock: lockNow,
  });

  /// Qiita への投稿の小窓を開く（14-5 / ADR-0063）。未保存分を書き切ってから送る形を
  /// 整える。トークンが無ければ窓を出さずに入れ場所を言う（押してから断らない）
  async function openQiitaPublish() {
    if (!vaultRoot || !currentPath) return;
    if (isLockedPath(currentPath)) {
      setStatus("施錠したノートは Qiita に出せません");
      return;
    }
    if (!(await qiitaTokenSaved())) {
      setStatus(
        "Qiita のトークンが入っていません。環境設定の「Qiita」で入れてください",
      );
      return;
    }
    // 投稿のあと Rust がファイルに記事 ID を書いた本文で差し替えるので、書けて
    // いない字が消える（32-1）
    if (!(await sync.settle())) return void setStatus(heldBackText("投稿"));
    const text = editorRef.current?.getText() ?? "";
    const draft = qiitaDraft(
      text,
      noteStem(currentPath),
      await resolveEmbeds(text),
    );
    const update = parseFrontMatterMeta(text).qiita !== undefined;
    setDialog({ kind: "qiita", draft, update });
  }

  /// 決めたタグで送る。成功したら front matter（記事 ID）を書き戻した本文を読み直し、
  /// 記事をブラウザで開くか聞く。失敗は窓に出す（reject のまま返す）
  async function publishToQiita(
    draft: { title: string; body: string },
    tags: string[],
  ) {
    if (!vaultRoot || !currentPath) return;
    const path = currentPath;
    const result = await qiitaPublish(vaultRoot, path, { ...draft, tags });
    adopt({ path, text: result.text });
    closeDialog();
    await refresh();
    const done = result.created
      ? "Qiita に限定共有で出しました"
      : "Qiita の記事を更新しました";
    setStatus(done);
    const open = await confirmDialog(
      result.created
        ? `${done}。ブラウザで開いて読み返しますか？（公開は Qiita の画面で押してください）`
        : `${done}。ブラウザで開きますか？`,
      { title: APP_NAME, kind: "info" },
    );
    if (open) await openExternalUrl(result.url);
  }

  /// 保管フォルダ全体の置換（ADR-0055 / 12-3）。開いているノートは先に書き
  /// 切り、置換の対象だったら読み直して本文を差し替える（Rust は書いた
  /// ノートを監視から抑制しているので、ここで自分で追いかける）
  async function handleReplaceAll(to: string, options: ReplaceOptions) {
    if (!vaultRoot) return;
    const from = query;
    const ok = await confirmDialog(
      `「${from}」を「${to}」に置き換えます。元には戻せません（各ノートの履歴には残ります）。続けますか？`,
      { title: APP_NAME, kind: "warning" },
    );
    if (!ok) return;
    try {
      const outcome = await noteCommands.rewriteNotes(() =>
        replaceApply(vaultRoot, from, to, options),
      );
      await refresh();
      const head = `${outcome.notes} 件のノート・${outcome.occurrences} 箇所を置換しました`;
      setStatus(
        outcome.failed.length
          ? `${head}（書けなかった: ${outcome.failed.join("、")}）`
          : head,
      );
    } catch (error) {
      setStatus(failureText("置換", error));
    }
  }

  /// フォルダを別のフォルダの中へ移す（サイドバーの Drag & Drop。要望
  /// 2026-09-10）。開いているノートがその中なら、新しいパスで開き直す
  async function handleMoveFolder(folder: string, into: string) {
    if (!vaultRoot) return;
    try {
      // 開いているノートがこの中なら、改名と同じ手順で動かす（24-1）
      const inside = `${vaultRoot}/${folder}`;
      let moved = folder;
      if (currentPath?.startsWith(`${inside}/`)) {
        const movedPath = await noteCommands.relocate(currentPath, async () => {
          moved = await moveFolder(vaultRoot, folder, into);
          return movedUnder(currentPath, inside, `${vaultRoot}/${moved}`);
        });
        if (moved === folder) return;
        await openNote(movedPath);
      } else {
        moved = await moveFolder(vaultRoot, folder, into);
        if (moved === folder) return;
      }
      followFolder(folder, moved);
      setStatus(`フォルダ「${folder}」を「${into || "直下"}」へ移しました`);
      await refresh();
    } catch (error) {
      setStatus(String(error));
    }
  }

  /// フォルダを消す。**ノートが入っていたら Rust 側が断る**（フォルダの
  /// 削除にゴミ箱は無いので、中身ごと消える操作は用意しない）。
  async function handleDeleteFolder(folder: string) {
    if (!vaultRoot) return;
    const ok = await confirmDialog(`フォルダ「${folder}」を削除しますか？`, {
      title: "フォルダの削除",
      kind: "warning",
    });
    if (!ok) return;
    try {
      await deleteFolder(vaultRoot, folder);
      followFolder(folder, null);
      await refresh();
      setStatus(`フォルダ「${folder}」を削除しました`);
    } catch (error) {
      setStatus(String(error));
    }
  }

  /// このフォルダの行がこの落下を受けるか。
  ///
  /// **掴んでいるものは ref から見る。** 途中では `getData` が読めない
  /// 決まりなので、どのノートかは ref が知っている。ref を取り逃した
  /// ときのために、載せた目印（型）でも見分けられるようにしておく。
  function acceptsDrop(
    event: { dataTransfer: DataTransfer },
    folder: string,
  ): boolean {
    const dragged = draggingNotes.current;
    if (dragged.length > 0) return canDropAny(vaultRoot ?? "", dragged, folder);
    return isNoteDrag(Array.from(event.dataTransfer.types));
  }

  /// フォルダの行へ落とされたノートを移す（要望 2026-09-04）。
  ///
  /// **メニューの「フォルダへ移動…」と同じ道を通す**（`moveNote`）。
  /// 落としたのが開いているノートなら、動いた先を開き直す。
  async function handleDropOnFolder(paths: string[], folder: string) {
    if (!vaultRoot) return;
    const moving = paths.filter((path) => canDropInto(vaultRoot, path, folder));
    if (moving.length === 0) return;
    let movedOpen: string | null = null;
    const failed: string[] = [];
    for (const path of moving) {
      try {
        // 開いているノートは改名と同じ手順で動かす（書き切り・保存を止める・書き先を
        // 付け替える。24-1）。以前は書き切るだけで、動かす間の保存が旧パスに書いた
        const moved = await noteCommands.relocate(path, () =>
          moveNote(vaultRoot, path, folder),
        );
        if (path === currentPath) movedOpen = moved;
      } catch (error) {
        failed.push(`${noteStem(path)}: ${String(error)}`);
      }
    }
    await refresh();
    setSelectedNotes(new Set());
    if (movedOpen) await openNote(movedOpen);
    const where = folder ? `「${folder}」` : "直下";
    const done =
      moving.length - failed.length === 1 && failed.length === 0
        ? `「${noteStem(moving[0])}」を${where}へ移しました`
        : `${moving.length - failed.length} 件を${where}へ移しました`;
    setStatus(
      failed.length ? `${done}（移せなかった: ${failed.join("、")}）` : done,
    );
  }

  // どこからでも書き取り（ADR-0057）。設定のショートカットを OS に登録する
  const captureShortcut = useCaptureShortcut(settings.captureShortcut);

  // タイトルバーに文書の題名（要望 2026-09-10）。改名にも追従する
  useEffect(() => {
    setWindowTitle(windowTitle(currentPath)).catch(() => {});
  }, [currentPath]);

  /// PowerPoint のテンプレートを選ぶ（TASKS 5-6）。
  /// **場所を覚えるだけ** — 中身は書き出すときに読む（選んだあとに
  /// 差し替えられても、そのときの中身が使われる）。
  async function chooseSlideTemplate() {
    const picked = await pickFile({
      filters: [{ name: "PowerPoint", extensions: ["pptx"] }],
    });
    if (typeof picked !== "string") return;
    changeSettings({ slideTemplate: picked });
  }

  /// ノートを横に開く（U-1）。**本文は入れ替えない** — 書いているノートを
  /// 奪わずに、もう 1 枚を並べるための道。読むだけなので保存も監視も繋がない。
  async function openBeside(path: string) {
    if (!vaultRoot) return;
    try {
      const text = await readNote(vaultRoot, path);
      setReference({ path, title: noteStem(path), text });
      setReferenceSession((session) => session + 1);
      setRightPane("reference");
    } catch (error) {
      setStatus(
        String(error) === NOTE_LOCKED
          ? "施錠したノートは、解錠してから横に開いてください"
          : `横に開けませんでした: ${String(error)}`,
      );
    }
  }

  /// 横のペインを閉じる。**本文は触らない。**
  function closeReference() {
    setReference(null);
    setRightPane("none");
  }

  // 横に出したノートが消えていたら畳む（参照実装 _forget_gone_reference）。
  // **もう無いものを読ませ続けない** — 直したつもりの内容を読み違える
  useEffect(() => {
    if (!reference) return;
    if (
      referenceLives(
        reference.path,
        notes.map((entry) => entry.path),
      )
    )
      return;
    setReference(null);
    setRightPane((pane) => (pane === "reference" ? "none" : pane));
  }, [notes, reference]);

  /// フォルダを Finder で開く（要望 2026-09-05）。
  ///
  /// **開ける先は保管フォルダの中だけ。** 画面から来た道をそのまま渡すと
  /// どこでも開けてしまうので、中かどうかは Rust 側で確かめる。
  async function openInFinder(folder: string) {
    const root = vaultRootRef.current;
    if (!root) return;
    try {
      await openInFinderIpc(root, finderTarget(root, folder));
    } catch (error) {
      setStatus(String(error));
    }
  }

  /// 選んだ語を手元の辞書で引く（TASKS 7-2。ポメラの電子辞書相当）。
  ///
  /// **外へ出ない**（macOS の辞書が開くだけ）ので、確認の窓は挟まない。
  async function lookUpInDictionary() {
    const selected = editorRef.current?.getSelection() ?? "";
    const url = dictUrl(selected);
    if (!url) {
      setStatus("辞書で引くには、語を短く選んでください");
      return;
    }
    try {
      await openHandoffUrl(url);
    } catch (error) {
      setStatus(String(error));
    }
  }

  /// 選んだ文字を外のサービスへ渡す（要望 2026-09-05）。
  ///
  /// **このアプリで初めて、ノートの中身が外へ出る道。** 押したときだけ動き、
  /// 渡すのは選んだところだけ。生成 AI の前には確認を挟む（環境設定で切れる）。
  async function handOff(handoff: Handoff) {
    const selected = editorRef.current?.getSelection() ?? "";
    if (!selected.trim()) return;
    if (needsConfirm(handoff, settingsRef.current.confirmHandoff)) {
      const ok = await confirmDialog(confirmMessage(handoff, selected), {
        title: APP_NAME,
        kind: "warning",
      });
      if (!ok) return;
    }
    try {
      if (handoff.search) {
        await openExternalUrl(searchUrl(selected));
        return;
      }
      // 文字ごと渡せるアプリには直接渡す（貼り付けが要らない）。
      // 渡せないアプリと、URL に載せきれない長さは**クリップボードに倒す**
      const direct = handoffUrl(handoff, selected);
      if (direct) {
        await openHandoffUrl(direct);
        setStatus(`${handoff.app} に渡しました`);
        return;
      }
      await writeClipboardText(selected);
      await openHandoffApp(handoff.app ?? "");
      setStatus(
        `クリップボードに入れて ${handoff.app} を開きました（⌘V で貼り付け）`,
      );
    } catch (error) {
      setStatus(String(error));
    }
  }

  /// 本文の切り取り・コピー・貼り付け（右クリックのメニューから）。
  ///
  /// **クリップボードは Rust 側から触る。** WebView の
  /// `navigator.clipboard.readText()` は許可が下りず、貼り付けが動かなかった
  /// （実機報告 2026-09-04）。それでも失敗したときは Cmd+V を案内する。
  async function editorClipboard(action: "cut" | "copy" | "paste") {
    const editor = editorRef.current;
    if (!editor) return;
    try {
      if (action === "paste") {
        const text = await readClipboardText();
        if (text) editor.replaceSelection(text);
        return;
      }
      const selected = editor.getSelection();
      if (!selected) return;
      await writeClipboardText(selected);
      if (action === "cut") editor.replaceSelection("");
    } catch {
      setStatus(
        action === "paste"
          ? "貼り付けられませんでした（Cmd+V で貼れます）"
          : "コピーできませんでした（Cmd+C で取れます）",
      );
    }
  }

  /// タグ名をコピーする。**`#` ごと**（本文に貼ればそのままタグになる）。
  async function copyTag(tag: string) {
    try {
      await writeClipboardText(`#${tag}`);
      setStatus(`#${tag} をコピーしました`);
    } catch (error) {
      setStatus(failureText("コピー", error));
    }
  }

  /// このタグで全ノート検索する（絞り込みと違い、本文まで見る）。
  ///
  /// **検索欄に打ったのと同じ道を通す**（`handleQueryChanged`）。
  /// `setQuery` だけでは欄の字が変わるだけで、探しに行かない。
  function searchByTag(tag: string) {
    handleQueryChanged(`#${tag}`);
    searchInputRef.current?.focus();
  }

  // このノートを指しているノートを引き直す（索引が更新されたときも）
  useEffect(() => {
    if (!vaultRoot || !currentPath) {
      setBacklinks([]);
      return;
    }
    let alive = true;
    const self = currentPath.slice(vaultRoot.length + 1);
    void noteBacklinks(vaultRoot, noteStem(currentPath))
      .then((found) => {
        // 自分自身は出さない（本文に `[[自分の題名]]` と書ける）
        if (alive) setBacklinks(found.filter((entry) => entry.path !== self));
      })
      .catch(() => {
        if (alive) setBacklinks([]);
      });
    return () => {
      alive = false;
    };
  }, [vaultRoot, currentPath, notes]);

  // Cmd+クリック（ADR-0010/0011）。ノートは無ければ作る
  async function handleActivate(action: Activation) {
    const root = vaultRootRef.current;
    if (!root) return;
    if (action.kind === "link") {
      // 断られたら言う（24-5。黙っていると押しても無反応に見える）
      void openExternalUrl(action.payload).catch((error: unknown) =>
        setStatus(`リンクを開けませんでした: ${String(error)}`),
      );
      return;
    }
    if (action.kind === "tag") {
      filterByTag(action.payload);
      return;
    }
    if (action.kind === "file") {
      // 添付（録音・動画など）を既定のアプリで（ADR-0070）。断られたら言う
      void attachmentOpen(root, action.payload).catch((error: unknown) =>
        setStatus(`添付を開けませんでした: ${String(error)}`),
      );
      return;
    }
    // 名前は NFC で来る（wikilinkTarget）。題名側も寄せて比べる — macOS の
    // ファイル名は分解形で来ることがある
    const wanted = action.payload.toLowerCase();
    const target = useAppStore
      .getState()
      .notes.find(
        (entry) =>
          noteStem(entry.path).normalize("NFC").toLowerCase() === wanted,
      );
    if (target) {
      await openNote(target.path);
      return;
    }
    await runWithStatus(setStatus, "ノートの作成", async () => {
      const created = await createNote(root, action.payload);
      await refresh();
      await openNote(created);
    });
  }

  function handleDocChanged(getText: () => string) {
    sync.noteChanged(getText);
    outline.docChanged();
  }

  // グローバルショートカット（spec §5.4）。ハンドラは一度だけ登録し、
  // 最新の状態は ref 経由で読む
  function applyZoom(action: "in" | "out" | "reset") {
    if (action === "reset") changeFontSize(DEFAULT_FONT_PX);
    else
      changeFontSize(
        fontSizeRef.current + (action === "in" ? FONT_STEP_PX : -FONT_STEP_PX),
      );
  }
  const shortcutActions = useRef({ zoom: applyZoom });
  shortcutActions.current = { zoom: applyZoom };
  // **メニューに載せたショートカットはここで拾わない。** アクセラレータは
  // メニュー経由でも届くので、両方で拾うと 1 回の打鍵で動作が 2 回走る。
  // トグル（Cmd+5 / Cmd+O）は往復して何も起きず、Cmd+N は 2 枚できる
  // （実機で発覚 2026-09-04: アシスタントからアウトラインへ切り替わらない）。
  // ここに残すのは、メニュー側にアクセラレータを**あえて付けていない**
  // 文字サイズだけ（JIS 配列で Cmd+= が化けるため。lib.rs のコメント参照）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.metaKey || event.ctrlKey || event.altKey) return;
      // 文字サイズ（TASKS 1-5）。JIS 配列で正しく効くよう event.key で見る
      const zoom = zoomActionFor(event.key, event.shiftKey);
      if (zoom) {
        event.preventDefault();
        shortcutActions.current.zoom(zoom);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ネイティブのメニューバーとの配線（19-4 で hooks/useAppMenu に）。印は状態が
  // 変わるたびに全部まとめて送り、押されたら最新の動作を呼ぶ
  const appMenu = useAppMenu({
    // 窓が開いている間はナビゲーション系を通さない（窓の対象が入れ替わる・
    // 打ちかけの名前が消える）。保存と、クイックオープンを閉じる Cmd+O だけ通す
    allow: (id) => {
      // 同期の 3 択（復元・外部削除・競合）も窓（再レビュー 2026-09-25 / 21-5）
      const blocked =
        dialog !== null ||
        sync.recovery > 0 ||
        sync.deleted !== null ||
        sync.conflict !== null;
      // 終了も通す（窓が開いていても、書き切ってから終える。24-1）
      if (!blocked || id === "save" || id === "app-quit") return true;
      // パレット（クイックオープン・見出し・雛形）の間の Cmd+O は切り替えに使う
      const palette =
        dialog?.kind === "quickOpen" ||
        dialog?.kind === "headings" ||
        dialog?.kind === "templates";
      return id === "quick-open" && palette;
    },
    checks: {
      "toggle-trees": settings.treesVisible,
      "toggle-notes": settings.notesVisible,
      outline: outlineOpen,
      assistant: assistantOpen,
      ...editModeChecks({ source: sourceMode, preview: wysiwygMode }),
      "focus-mode": editorModes.focus,
      typewriter: editorModes.typewriter,
      ...engineChecks(settings.llmEngine),
    },
    actions: {
      "new-note": () => void handleCreate(),
      "new-from-template": () =>
        void runWithStatus(setStatus, "雛形の一覧", () => chooseTemplate()),
      "daily-note": () => void handleDailyNote(),
      "pick-day": openDayDialog,
      "move-note": () => {
        if (currentPathRef.current) setDialog({ kind: "move", path: null });
      },
      "place-manual": () => void handlePlaceManual(),
      "place-mcp-manual": () => void handlePlaceMcpManual(),
      preferences: openPreferences,
      "open-vault": () => void chooseVault(),
      resync: () =>
        void runWithStatus(setStatus, "同期", () => handleSync(false)),
      "rebuild-index": () =>
        void runWithStatus(setStatus, "同期", () => handleSync(true)),
      "cleanup-attachments": () =>
        void runWithStatus(setStatus, "添付の片づけ", () =>
          handleCleanupAttachments(),
        ),
      save: () => sync.flush(),
      "export-html": () =>
        void runWithStatus(setStatus, "HTML の書き出し", () => handleExport()),
      "export-pptx": () =>
        void runWithStatus(setStatus, "PowerPoint の書き出し", () =>
          handleExportPptx(),
        ),
      "export-docx": () =>
        void runWithStatus(setStatus, "Word の書き出し", () =>
          handleExportDocx(),
        ),
      "export-pdf": () =>
        void runWithStatus(setStatus, "PDF の書き出し", () =>
          handlePrint(true),
        ),
      "import-pdf": () =>
        void runWithStatus(setStatus, "読み込み", () => handleImport("pdf")),
      "import-pptx": () =>
        void runWithStatus(setStatus, "読み込み", () => handleImport("pptx")),
      "import-audio": () =>
        void runWithStatus(setStatus, "文字起こし", () => transcribe.start()),
      "import-image": () =>
        void runWithStatus(setStatus, "読み込み", () => handleImport("image")),
      "export-qiita": () =>
        void runWithStatus(setStatus, "Qiita 用の書き出し", () =>
          handleExportQiita(),
        ),
      "qiita-publish": () =>
        void runWithStatus(setStatus, "投稿の用意", () => openQiitaPublish()),
      "lock-now": () => void lockNow(),
      "lock-note": () =>
        void runWithStatus(setStatus, "施錠", () => lockCurrent()),
      "unlock-note": () =>
        void runWithStatus(setStatus, "施錠を解除", () => unlockCurrent()),
      "lock-password": () =>
        void runWithStatus(setStatus, "パスワードの変更", () =>
          openLockPasswordChange(),
        ),
      print: () => void runWithStatus(setStatus, "印刷", () => handlePrint()),
      history: () => void openHistory(),
      trash: () => void handleTrash(),
      "quick-open": () => {
        setDialog((open) =>
          open?.kind === "quickOpen" ? null : { kind: "quickOpen" },
        );
      },
      "search-all": () => searchInputRef.current?.focus(),
      "save-search": () => {
        const typed = queryRef.current.trim();
        if (!typed) {
          setStatus("保存する検索式がありません（検索欄に打ってから）");
          return;
        }
        setDialog({ kind: "saveSearch", query: typed });
      },
      outline: toggleOutline,
      assistant: () => {
        // **切ってあるときは出さない**（要望 2026-09-04）。ただし黙って
        // 無視すると壊れて見えるので、どこで戻せるかを言う
        if (!settings.assistantEnabled) {
          setStatus(
            "アシスタントは環境設定で切ってあります（Cmd+, で戻せます）",
          );
          return;
        }
        setRightPane((pane) => togglePane(pane, "assistant"));
      },
      "llm-unload": () => void assistant.unloadModel(),
      // アシスタントの頼み先（ADR-0071）。議事録もこれに従う
      "llm-engine-ollama": () => {
        changeSettings({ llmEngine: "ollama" });
        setStatus("アシスタントの頼み先を Ollama にしました");
      },
      "llm-engine-fm": () => {
        changeSettings({ llmEngine: "fm" });
        setStatus("アシスタントの頼み先を macOS の AI（fm）にしました");
      },
      "heading-palette": openHeadingPalette,
      "style-check": checkStyleNow,
      "toggle-trees": () =>
        changeSettings({ treesVisible: !settingsRef.current.treesVisible }),
      "toggle-notes": () =>
        changeSettings({ notesVisible: !settingsRef.current.notesVisible }),
      // メニューの「終了」（Cmd+Q）。書き切ってから終える（24-1）。書けなかった
      // ときも退避を書き終えてから終える（次の起動で復元を聞く）
      "app-quit": () => void quit(),
      "format-heading": () => editorRef.current?.applyFormat("heading"),
      "format-bullet": () => editorRef.current?.applyFormat("bullet"),
      "format-ordered": () => editorRef.current?.applyFormat("ordered"),
      "format-quote": () => editorRef.current?.applyFormat("quote"),
      "format-center": () => editorRef.current?.applyFormat("center"),
      "format-right": () => editorRef.current?.applyFormat("right"),
      extract: () => void handleExtract(),
      "link-graph": () =>
        void runWithStatus(setStatus, "リンクの図", () =>
          showLinkGraph(DEFAULT_DEPTH),
        ),
      "insert-table": () => {
        if (currentPathRef.current) openTableDialog();
      },
      "zoom-in": () => changeFontSize(fontSizeRef.current + FONT_STEP_PX),
      "zoom-out": () => changeFontSize(fontSizeRef.current - FONT_STEP_PX),
      "zoom-reset": () => changeFontSize(DEFAULT_FONT_PX),
      // 編集モード（要望 2026-09-15）。上 3 つは排他: インラインは「両方切」、
      // ソースとプレビューは押すと入り、もう一度押すとインラインへ戻る
      // （`Cmd+/` を今までどおり行き帰りに使えるように、選ぶだけの radio に
      // はしない）
      "inline-mode": () => applyEditMode("inline"),
      "source-mode": () => editorRef.current?.toggleSourceMode(),
      "preview-mode": () => editorRef.current?.toggleWysiwygMode(),
      "focus-mode": () => editorRef.current?.toggleFocusMode(),
      typewriter: () => editorRef.current?.toggleTypewriterMode(),
    },
  });

  /// 一覧を引き直し、できなければステータスに出す（3 か所にあった同じ catch を 1 つに）
  function refreshOrStatus(): Promise<void> {
    return useAppStore
      .getState()
      .refresh()
      .catch((error) => setStatus(failureText("一覧を更新", error)));
  }

  /// 編集モードを指定して入る（メニューの「インラインモード」と右上のボタン）。
  /// ソースとプレビューの排他は field 側が持つので、入れたいほうを立てるだけ
  function applyEditMode(mode: EditMode) {
    const editor = editorRef.current;
    if (!editor) return;
    if (mode === "inline") {
      editor.setSourceMode(false);
      editor.setWysiwygMode(false);
    } else if (mode === "source") {
      editor.setSourceMode(true);
    } else {
      editor.setWysiwygMode(true);
    }
  }

  /// 使っていない添付を片づける（E-5）。
  ///
  /// **手で走らせる。** 起動のたびに動かすと、参照の取りこぼしが
  /// 「気づかないうちにファイルが動く」に直結する。件数を見せて、
  /// 押したときだけ動かす。
  async function handleCleanupAttachments() {
    if (!vaultRoot) return;
    // **書きかけの本文も数える。** 先に保存しないと、貼ったばかりの画像が
    // 「どこからも指されていない」ことになって消える
    if (!(await sync.settle())) return void setStatus(heldBackText("片づけ"));
    const found = await unusedAttachments(vaultRoot);
    if (found.length === 0) {
      setStatus("どの添付もノートから使われています");
      return;
    }
    const names = found
      .slice(0, 10)
      .map((path) => `・${path.split("/").pop()}`)
      .join("\n");
    const more = found.length > 10 ? `\n…ほか ${found.length - 10} 件` : "";
    const ok = await confirmDialog(
      `どのノートからも使われていない添付が ${found.length} 件あります。\n` +
        `ゴミ箱へ移しますか？（${settingsRef.current.trashDays} 日は戻せます）\n\n${names}${more}`,
      { title: "使っていない添付を片づける", kind: "warning" },
    );
    if (!ok) return;
    const moved = await trashAttachments(vaultRoot, found);
    await refresh();
    setStatus(`${moved} 件をゴミ箱へ移しました`);
  }

  /// ファイルと索引を手で合わせ直す（M-6）。**打ちかけを先に書く**
  /// （走査は保存済みのものを読む）。
  async function handleSync(full: boolean) {
    if (!vaultRoot) return;
    await sync.flush();
    const started = await syncIndex(vaultRoot, full);
    if (!started) {
      setStatus("いま同期しています。終わるまでお待ちください");
      return;
    }
    setStatus(
      full
        ? "索引を作り直しています…（ノートの数だけ時間がかかります）"
        : "最新の情報に同期しています…",
    );
  }

  // 走査の結果を知らせる（M-6）。**「変わりはありません」まで言う** —
  // 変わらなかったことを言わないと、押した人には失敗と区別が付かない
  useEffect(() => {
    const unlisten = subscribeIndexSynced((full, result) => {
      {
        const parts = [
          result.added > 0 && `${result.added} 件増えました`,
          result.updated > 0 && `${result.updated} 件変わりました`,
          result.removed > 0 && `${result.removed} 件消えました`,
        ].filter(Boolean);
        const head = full ? "索引を作り直しました" : "最新の情報に同期しました";
        setStatus(
          parts.length
            ? `${head}（${parts.join("、")}）`
            : `${head}（変わりはありません）`,
        );
        void refreshOrStatus();
      }
    });
    return unlisten;
  }, []);

  useEffect(() => {
    return subscribeIndexSyncFailed((message) =>
      setStatus(`索引の同期に失敗しました: ${message}`),
    );
  }, []);

  // 背景の索引同期が終わったら一覧を引き直す（大きな vault の初回同期）
  useEffect(() => {
    return subscribeIndexUpdated(() => void refreshOrStatus());
  }, []);

  // 起動時間の実測（spec §6.6）。ベンチ時は Rust 側が印字して終了する
  useEffect(() => {
    startupElapsedMs()
      .then((ms) => console.info(`起動 → UI マウント: ${ms}ms`))
      .catch(() => {}); // Tauri 外（素のブラウザ）では黙って無視
  }, []);

  if (!vaultRoot) {
    return (
      <main className="app app-empty">
        <h1>{APP_NAME}</h1>
        <button onClick={() => void chooseVault()}>保管フォルダを開く</button>
        {/* 開けなかった理由（二重起動の断りなど）はここにしか出せない */}
        {status && <p className="empty-note">{status}</p>}
      </main>
    );
  }

  return (
    <>
      <main
        className="app"
        style={
          {
            "--editor-font-px": `${fontSize}px`,
            "--content-width": contentWidthCss(settings.contentWidth),
            "--list-width": `${settings.listWidth}px`,
            "--outline-width": `${settings.outlineWidth}px`,
            // フォントは空なら既定（システム / 既定の等幅スタック）のまま
            // **後ろに逃げ道を足す**（lib/fonts）。別の Mac で開いたときに
            // 無いフォントを指したままだと、本文が既定のセリフ体になる
            ...(settings.bodyFont
              ? { "--body-font": fontStack(settings.bodyFont) }
              : {}),
            ...(settings.monoFont
              ? {
                  "--mono-font": fontStack(
                    settings.monoFont,
                    "ui-monospace, Menlo, monospace",
                  ),
                }
              : {}),
          } as CSSProperties
        }
        data-spacing={settings.lineSpacing}
        // **窓ぜんぶで「動かす」として受けておく。** WebView（wry）は
        // 画面が「受けない」と答えた場所を **Copy に読み替える**ので、
        // macOS が緑の ＋ を出してしまう（wry 0.55.1 の
        // wkwebview/drag_drop.rs: None を NSDragOperation::Copy にする）。
        // 実際に動かすのはフォルダの行だけで、ここは受けるふりに徹する
        // **ファイルの落下も窓ぜんぶで受ける。** CM6 のイベントは本文の
        // 文字の領域にしか付かず、余白や題名の周りに落とすと誰も受けない。
        // 受けないと WebKit がそのファイルをページとして開いてしまう
        // （実機報告 2026-09-08: 画像が窓いっぱいに出た）
        onDragEnter={(event) => {
          const types = Array.from(event.dataTransfer.types);
          if (!isNoteDrag(types) && !isFileDrag(types)) return;
          event.preventDefault();
        }}
        onDragOver={(event) => {
          const types = Array.from(event.dataTransfer.types);
          if (isNoteDrag(types)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
          } else if (isFileDrag(types)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "copy";
          }
        }}
        onDrop={(event) => {
          const types = Array.from(event.dataTransfer.types);
          if (isNoteDrag(types)) {
            // フォルダの行で受けたものはそこで処理済み。ここへ来るのは
            // 落とし先でない場所なので、静かに捨てる（本文に文字を
            // 落とさない）
            event.preventDefault();
            draggingNotes.current = [];
            return;
          }
          if (!isFileDrag(types)) return;
          // 本文の文字の上で落とされたぶんは CM6 が受けて preventDefault
          // 済みで届く。二重に挿さない
          const handled = event.defaultPrevented;
          event.preventDefault(); // どこに落とされても WebKit にページを開かせない
          if (handled) return;
          const files = Array.from(event.dataTransfer.files);
          const taken = editorRef.current?.dropFiles(files, {
            x: event.clientX,
            y: event.clientY,
          });
          if (!taken && currentPath === null) {
            setStatus("画像を貼り込むには、先にノートを開いてください");
          }
        }}
      >
        <div
          className={
            `app-split${rightPane !== "none" ? " with-outline" : ""}` +
            (leftVisible ? "" : " no-list")
          }
        >
          {leftVisible && (
            <aside className="note-list">
              {/* 一覧を畳んでいるときだけ、見出しに「＋ 新規」を残す。
                保管フォルダの変更は環境設定にある（要望 2026-09-04）。
                同じことをする入口を一覧の上にも置かない */}
              {!settings.notesVisible && (
                <header>
                  <button
                    title={newNoteTitle}
                    onClick={() => void handleCreate()}
                  >
                    ＋ 新規
                  </button>
                </header>
              )}
              {/* 検索欄 → 絞り込みのラベル → 並び順と「＋ 新規」の 3 段
                （要望 2026-09-07）。一覧と一緒に出し入れし、一覧より上に
                固定する（一緒にスクロールしない） */}
              {settings.notesVisible && (
                <>
                  <input
                    ref={searchInputRef}
                    className="search-input"
                    type="search"
                    placeholder="検索"
                    value={query}
                    onChange={(event) =>
                      handleQueryChanged(event.currentTarget.value)
                    }
                  />
                  {tagFilter && (
                    <div className="tag-filter-row">
                      <span className="tag-filter-name">#{tagFilter}</span>
                      <button
                        className="tag-filter-clear"
                        onClick={() => filterByTag(null)}
                        title="絞り込みを解除"
                      >
                        ✕
                      </button>
                    </div>
                  )}
                  {folderFilter !== null && (
                    <div className="tag-filter-row">
                      <span className="tag-filter-name">
                        {folderFilterLabel(folderFilter)}
                      </span>
                      <button
                        className="tag-filter-clear"
                        onClick={() => filterByFolder(null)}
                        title="絞り込みを解除"
                      >
                        ✕
                      </button>
                    </div>
                  )}
                  <ListControls
                    sortOrder={sortOrder}
                    onSort={changeSort}
                    // 並び順はゴミ箱と検索の結果には効かない
                    showSort={!trashView && !query.trim()}
                    newTitle={newNoteTitle}
                    onNew={() => void handleCreate()}
                    onNewMenu={openMenu("new")}
                  />
                </>
              )}
              {!settings.notesVisible ? null : query.trim() ? (
                <>
                  <SearchHits
                    hits={hits}
                    onOpen={(path) => void openNote(`${vaultRoot}/${path}`)}
                  />
                  {/* 保管フォルダ全体の置換（ADR-0055）。検索欄の字を置き換える */}
                  <ReplacePanel
                    key={query}
                    query={query}
                    onPreview={(options) =>
                      replacePreview(vaultRoot, query, options)
                    }
                    onApply={(to, options) => handleReplaceAll(to, options)}
                  />
                </>
              ) : (
                <div className="note-scroll">
                  {trashView ? (
                    <TrashRows
                      vaultRoot={vaultRoot}
                      entries={trashNotes}
                      currentPath={currentPath}
                      trashDays={settings.trashDays}
                      onOpen={(path) => void openNote(path)}
                      onMenu={openMenu("trash")}
                    />
                  ) : (
                    <NoteRows
                      notes={sortedNotes}
                      currentPath={currentPath}
                      emptyText={
                        tagFilter
                          ? "このタグのノートはありません"
                          : folderFilter !== null
                            ? "このフォルダにノートはありません"
                            : null
                      }
                      onOpen={(path) => {
                        setSelectedNotes(new Set([path]));
                        void openNote(path);
                      }}
                      onMenu={openMenu("note")}
                      onDragStart={(paths) => {
                        draggingNotes.current = paths;
                      }}
                      onDragEnd={() => {
                        draggingNotes.current = [];
                      }}
                      selected={selectedNotes}
                      onToggleSelect={(path) =>
                        setSelectedNotes((current) =>
                          toggleSelection(current, path),
                        )
                      }
                      onRangeSelect={(path) =>
                        setSelectedNotes(
                          rangeSelection(
                            sortedNotes.map((entry) => entry.path),
                            currentPath,
                            path,
                          ),
                        )
                      }
                      isHiddenFromMcp={(path) =>
                        isHiddenFromMcp(
                          mcpHiddenList,
                          relativeIn(vaultRoot ?? "", path),
                        )
                      }
                    />
                  )}
                </div>
              )}
              {settings.treesVisible && searches.length > 0 && (
                <SavedSearchSection
                  searches={searches}
                  onRun={(query) => {
                    // 結果は一覧ペイン側に出る。閉じたままだと押しても
                    // 無反応に見える（レビュー 2026-09-04）
                    if (!settingsRef.current.notesVisible) {
                      changeSettings({ notesVisible: true });
                    }
                    handleQueryChanged(query);
                  }}
                  onRemove={search.forgetSearch}
                />
              )}
              {settings.treesVisible && (
                <FolderSection
                  folders={subFolders}
                  rootCount={rootNotes}
                  trashCount={trashNotes.length}
                  folderFilter={folderFilter}
                  open={sideOpen === "folders"}
                  onToggle={() => toggleSide("folders")}
                  onFilter={filterByFolder}
                  onFolderMenu={openMenu("folder")}
                  onTrashMenu={({ x, y }) =>
                    setMenu({ kind: "trash", path: null, x, y })
                  }
                  acceptsDrop={acceptsDrop}
                  onDrop={(folder, carried) => {
                    const dragged = draggingNotes.current.length
                      ? draggingNotes.current
                      : parseNoteDrag(carried);
                    draggingNotes.current = [];
                    if (dragged.length)
                      void handleDropOnFolder(dragged, folder);
                  }}
                  onDropTrash={(carried) => {
                    const dragged = draggingNotes.current.length
                      ? draggingNotes.current
                      : parseNoteDrag(carried);
                    draggingNotes.current = [];
                    // ピン留めの断りと確認は handleTrash / handleTrashMany が持つ
                    if (dragged.length) void handleTrashMany(dragged);
                  }}
                  onDropFolder={(into, folder) =>
                    void handleMoveFolder(folder, into)
                  }
                  storage={localStorage}
                />
              )}
              {settings.treesVisible && tags.length > 0 && (
                <TagSection
                  tags={tags}
                  tagFilter={tagFilter}
                  open={sideOpen === "tags"}
                  onToggle={() => toggleSide("tags")}
                  onFilter={filterByTag}
                  onMenu={openMenu("tag")}
                />
              )}
              {settings.treesVisible && (
                <TaskSection
                  tasks={tasks}
                  open={sideOpen === "tasks"}
                  onToggle={() => toggleSide("tasks")}
                  onOpen={(path, line) => void openTask(path, line)}
                  onComplete={(path, line, text) =>
                    void completeTask(path, line, text)
                  }
                />
              )}
            </aside>
          )}
          {/* 幅を掴む帯（spec §5.1）。**ペインの外に置く** — 中に入れると
          一覧のスクロールに乗って、下までスクロールすると掴めなくなる */}
          {leftVisible && (
            <div
              className="pane-resizer list"
              title="幅を変える"
              onPointerDown={(event) => startResize(event, "listWidth", 1)}
            />
          )}
          {rightPane !== "none" && (
            <div
              className="pane-resizer outline"
              title="幅を変える"
              onPointerDown={(event) => startResize(event, "outlineWidth", -1)}
            />
          )}
          {dialog?.kind === "headings" && (
            <FuzzyPalette
              placeholder="見出しへ飛ぶ"
              // 空の見出し（`##` だけの行）も選べるようにする
              labels={dialog.items.map(
                (item) => item.text || "（無題の見出し）",
              )}
              limit={30}
              // 字下げで階層を見せる（深さを数字で出しても読み取りにくい）
              indentOf={(index) => (dialog.items[index].level - 1) * 0.9}
              onChoose={(index) => jumpToHeading(dialog.items[index])}
              onClose={closeDialog}
            />
          )}
          {dialog?.kind === "quickOpen" && (
            <FuzzyPalette
              placeholder="ノート名で開く"
              labels={notes.map((entry) => entry.label)}
              limit={20}
              onChoose={(index) => {
                closeDialog();
                void openNote(notes[index].path);
              }}
              onClose={closeDialog}
            />
          )}
          <section className="editor-pane">
            {doc !== null && currentPath !== null ? (
              <>
                {/* 題名の行は本文と同じ幅で中央に置くので、区切り線は
                  外側の帯に引く（線だけが短いと途中で切れて見える） */}
                <div className="note-header-bar">
                  <NoteTitle
                    key={currentPath}
                    path={currentPath}
                    onRename={(name) => void handleRename(name)}
                  />
                  {/* 操作はアイコンでペインの右端に寄せる（題名の 46rem 幅とは
                    独立。ユーザー要望 2026-09-04）。並びは
                    ピン → 書き出し → 履歴 → ゴミ箱 → 編集モード（3 つを巡る） */}
                  <NoteActions
                    pinned={
                      notes.find((entry) => entry.path === currentPath)
                        ?.pinned ?? false
                    }
                    editMode={editModeOf({
                      source: sourceMode,
                      preview: wysiwygMode,
                    })}
                    onPin={() => void handlePin()}
                    onExport={() =>
                      void runWithStatus(setStatus, "HTML の書き出し", () =>
                        handleExport(),
                      )
                    }
                    onHistory={() => void openHistory()}
                    onTrash={() => void handleTrash()}
                    onCycleMode={() =>
                      applyEditMode(
                        nextEditMode(
                          editModeOf({
                            source: sourceMode,
                            preview: wysiwygMode,
                          }),
                        ),
                      )
                    }
                  />
                </div>
                <FormatToolbar
                  onFormat={(kind) => editorRef.current?.applyFormat(kind)}
                  onColor={(hex) => editorRef.current?.applyColor(hex)}
                  onTable={openTableDialog}
                />
                <Editor
                  // **ノートを開いた回数で作り直す。パスでは作り直さない** —
                  // 見出しに合わせた改名（3-30）でパスが変わると、開いたときの
                  // 本文で初期化され、打った内容が消える（実機 2026-09-10）。
                  // 打った内容はエディタだけが持つ（T2）
                  key={editorSession}
                  ref={editorRef}
                  initialDoc={doc}
                  // 環境設定の 3 つ。7-4 で参照ペインにだけ渡していて、本文には
                  // 届いていなかった（レビュー 2026-09-24 / 21-2）
                  tabWidth={settings.tabWidth}
                  lineNumbers={settings.lineNumbers}
                  indentedCode={settings.indentedCode}
                  onDocChanged={handleDocChanged}
                  resolveImage={(url) => imageSource(vaultRoot, url)}
                  onActivate={(action) => void handleActivate(action)}
                  resolveEmbed={embedResolverForEditor}
                  onCodeCopied={(ok) =>
                    setStatus(
                      ok
                        ? "コードをコピーしました"
                        : "コードをコピーできませんでした",
                    )
                  }
                  onCursorChanged={outline.cursorMoved}
                  // **OS の既定のメニューを出さない**（要望 2026-09-04）。
                  // 「Google で検索」「共有」など、本文を外へ出す道が並ぶ
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({
                      kind: "editor",
                      x: event.clientX,
                      y: event.clientY,
                      selected:
                        (editorRef.current?.getSelection() ?? "") !== "",
                    });
                  }}
                  saveAttachment={(data, name) =>
                    saveAttachment(vaultRoot, data, name)
                  }
                  // 索引の持つタグを補完に出す。ストアから直に読む（tags を
                  // props で渡すと、タグが増えるたびにエディタが作り直される）
                  knownTags={() =>
                    useAppStore.getState().tags.map((entry) => entry.tag)
                  }
                  // `[[` 補完の候補。題名はファイル名の幹（ADR-0005）なので
                  // 一覧から作れる（打鍵ごとに Rust を呼ばない）
                  knownNotes={() =>
                    useAppStore
                      .getState()
                      .notes.map((entry) => noteStem(entry.path))
                  }
                  initialCursor={initialCursor}
                  diagramTheme={diagramTheme}
                  sourceMode={sourceMode}
                  wysiwyg={wysiwygMode}
                  focusMode={editorModes.focus}
                  typewriter={editorModes.typewriter}
                  onModesChanged={(modes) => {
                    setSourceMode(modes.source);
                    setWysiwygMode(modes.wysiwyg);
                    setEditorModes({
                      focus: modes.focus,
                      typewriter: modes.typewriter,
                    });
                  }}
                />
              </>
            ) : (
              <p className="placeholder">ノートを選んでください</p>
            )}
            {backlinks.length > 0 && (
              <BacklinkBar
                backlinks={backlinks}
                onOpen={(path) => void openNote(`${vaultRoot}/${path}`)}
              />
            )}
          </section>
          {dialog?.kind === "templates" && (
            <ListPalette
              title="テンプレートを選ぶ"
              items={dialog.paths.map((path) => ({
                key: path,
                label: noteStem(path),
              }))}
              onChoose={(index) =>
                void runWithStatus(setStatus, "雛形からの作成", () =>
                  handleCreateFromTemplate(dialog.paths[index]),
                )
              }
              onClose={closeDialog}
            />
          )}
          {/* 名前や日付を 1 つ聞く窓 5 種（日付・タグ・フォルダ・検索の保存・
              テンプレートの登録）。字面は promptSpec、決定は confirmPrompt */}
          {dialog !== null && isPrompt(dialog) && (
            <PromptDialog
              {...promptSpec(dialog)}
              onConfirm={(typed) => confirmPrompt(dialog, typed)}
              onClose={closeDialog}
            />
          )}
          {dialog?.kind === "move" && (
            <ListPalette
              title="フォルダへ移動"
              items={folders.map(({ folder }) => ({
                key: folder || ".",
                label: folderLabel(folder),
                indent: folderDepth(folder),
              }))}
              onChoose={(index) =>
                void handleMoveNote(dialog.path, folders[index].folder)
              }
              onClose={closeDialog}
            />
          )}
          {dialog?.kind === "preferences" && (
            <PreferencesDialog
              settings={settings}
              onChangeSettings={changeSettings}
              fontSize={fontSize}
              onChangeFontSize={changeFontSize}
              vaultRoot={vaultRoot}
              onChooseVault={() => void chooseVault()}
              onCopyMcpConfig={copyMcpConfig}
              onChooseSlideTemplate={() => void chooseSlideTemplate()}
              pptxSettings={pptxSettings}
              onChangePptxSettings={changePptxSettings}
              onResetPptxSettings={resetPptxSettings}
              onReset={resetPreferences}
              onClose={closeDialog}
              noteText={noteText}
              resolveEmbeds={resolveEmbeds}
              historyUsage={loadHistoryUsage}
              installedModels={loadInstalledModels}
              qiitaToken={QIITA_TOKEN}
              captureShortcutError={captureShortcut.error}
            />
          )}
          {dialog?.kind === "table" && (
            <TableDialog
              onInsert={(rows, columns) => {
                closeDialog();
                editorRef.current?.insertTable(rows, columns);
              }}
              onClose={closeDialog}
            />
          )}
          {sync.recovery > 0 && (
            <ChoiceDialog
              title="保存されていない変更が見つかりました"
              text={`前回終了したときに保存されていない変更が ${sync.recovery} 件あります。別のファイルとして復元しますか？（今あるノートは書き換えません）`}
              choices={[
                {
                  label: "復元しない",
                  onChoose: () => void sync.handleRecovery(false),
                },
                {
                  label: "復元する",
                  onChoose: () => void sync.handleRecovery(true),
                },
              ]}
            />
          )}
          <AppContextMenus
            menu={menu}
            onClose={closeMenu}
            // 左クリックは無題のノート。ここは**別の作り方**だけを並べる
            // （メニューバーの「ファイル」と同じ動作を使い回す）
            newNote={{
              onTemplate: () =>
                void runWithStatus(setStatus, "雛形の一覧", () =>
                  chooseTemplate(),
                ),
              onDaily: () => void handleDailyNote(),
            }}
            note={{
              facts: (path) => ({
                pinned:
                  notes.find((entry) => entry.path === path)?.pinned ?? false,
                hiddenFromMcp: isHiddenFromMcp(
                  mcpHiddenList,
                  relativeIn(vaultRoot ?? "", path),
                ),
                hiddenBy: hiddenByAncestor(
                  mcpHiddenList,
                  relativeIn(vaultRoot ?? "", path),
                ),
              }),
              actions: {
                onPin: (path) => void handlePin(path),
                onToggleMcpHidden: (path) => void toggleMcpHidden(path),
                onOpenBeside: (path) => void openBeside(path),
                onDuplicate: (path) => void handleDuplicate(path),
                onMove: (path) => setDialog({ kind: "move", path }),
                onSaveTemplate: (path) => setDialog({ kind: "template", path }),
                onCopyLink: (path) => void copyNoteLink(path),
                onReveal: (path) => void revealInFinder(path),
                onTrash: (path) => void handleTrash(path),
              },
            }}
            editor={{
              onClipboard: (action) => void editorClipboard(action),
              onFormat: (kind) => editorRef.current?.applyFormat(kind),
              onInsertTable: openTableDialog,
              onHandOff: (handoff) => void handOff(handoff),
              onDictionary: () => void lookUpInDictionary(),
            }}
            gear={{
              facts: {
                treesVisible: settings.treesVisible,
                notesVisible: settings.notesVisible,
                outlineOpen,
                assistantEnabled: settings.assistantEnabled,
                assistantOpen,
                sourceMode,
                wysiwygMode,
                focus: editorModes.focus,
                typewriter: editorModes.typewriter,
              },
              actions: {
                onPreferences: openPreferences,
                onToggleTrees: () => appMenu.run("toggle-trees"),
                onToggleNotes: () => appMenu.run("toggle-notes"),
                onToggleOutline: toggleOutline,
                onToggleAssistant: () => appMenu.run("assistant"),
                onInlineMode: () => appMenu.run("inline-mode"),
                onSourceMode: () => appMenu.run("source-mode"),
                onPreviewMode: () => appMenu.run("preview-mode"),
                onFocusMode: () => appMenu.run("focus-mode"),
                onTypewriter: () => appMenu.run("typewriter"),
              },
            }}
            tag={{
              filtered: (tag) => tag === tagFilter,
              actions: {
                onFilter: filterByTag,
                onSearch: searchByTag,
                onCopy: (tag) => void copyTag(tag),
                onRename: (tag) => setDialog({ kind: "tag", tag }),
              },
            }}
            folder={{
              facts: (folder) => ({
                hiddenFromMcp: isHiddenFromMcp(mcpHiddenList, folder),
                hiddenBy: hiddenByAncestor(mcpHiddenList, folder),
              }),
              actions: {
                onNewNote: (folder) => void handleCreate(folder),
                onNewFolder: (folder) =>
                  setDialog({ kind: "folder", mode: "create", folder }),
                onReveal: (folder) => void openInFinder(folder),
                onToggleMcpHidden: (folder) => void toggleMcpHidden(folder),
                onRename: (folder) =>
                  setDialog({ kind: "folder", mode: "rename", folder }),
                onDelete: (folder) => void handleDeleteFolder(folder),
              },
            }}
            // 節ごと動かす（7-1。ポメラのアウトライン相当）。端では押しても
            // 何も起きないので、知らせを出す
            outline={{
              onMove: (from, delta) => {
                if (!editorRef.current?.moveSection(from, delta)) {
                  setStatus(
                    delta < 0
                      ? "これより上には動かせません"
                      : "これより下には動かせません",
                  );
                }
              },
            }}
            trash={{
              onReveal: () => void openInFinder(TRASH_FOLDER),
              onEmpty: () =>
                void runWithStatus(setStatus, "ゴミ箱を空にする", () =>
                  handleEmptyTrash(),
                ),
              onRestore: (path) =>
                void runWithStatus(setStatus, "戻す", () =>
                  handleRestore(path),
                ),
              onDeleteForever: (path) =>
                void runWithStatus(setStatus, "完全な削除", () =>
                  handleDeleteForever(path),
                ),
            }}
          />
          {dialog?.kind === "styleCheck" && (
            <StyleCheckDialog
              findings={dialog.findings}
              text={editorRef.current?.getText() ?? ""}
              onJump={(pos) => {
                closeDialog();
                editorRef.current?.revealPos(pos);
              }}
              onClose={closeDialog}
            />
          )}
          {dialog?.kind === "graph" && (
            <GraphDialog
              svg={dialog.svg}
              dropped={dialog.dropped}
              depth={dialog.depth}
              onDepth={(depth) =>
                void runWithStatus(setStatus, "リンクの図", () =>
                  showLinkGraph(depth),
                )
              }
              onClose={closeDialog}
            />
          )}
          {sync.deleted !== null && (
            <ChoiceDialog
              title="ファイルが削除されました"
              text={`「${noteStem(sync.deleted)}」は外部で削除されました。編集中の内容で作り直しますか？`}
              choices={[
                { label: "閉じる", onChoose: sync.closeDeleted },
                {
                  label: "作り直す",
                  onChoose: () => void sync.recreateDeleted(),
                },
              ]}
            />
          )}
          {sync.conflict !== null && (
            <ChoiceDialog
              title="このノートは外部でも変更されています。どうしますか？"
              choices={[
                {
                  label: "外部の変更を採用（自分の編集を捨てる）",
                  onChoose: () => void sync.resolveConflict("external"),
                },
                {
                  label: "自分の版で上書き（外部の変更を捨てる）",
                  onChoose: () => void sync.resolveConflict("mine"),
                },
                {
                  label:
                    "両方残す（自分の版を「名前 (競合 日付 この Mac の名前)」に保存）",
                  onChoose: () => void sync.resolveConflict("both"),
                },
              ]}
            />
          )}
          {dialog?.kind === "history" && (
            <HistoryDialog
              entries={dialog.entries}
              currentText={dialog.base}
              readVersion={(entry) =>
                vaultRoot && currentPath
                  ? historyRead(vaultRoot, currentPath, entry.path)
                  : Promise.resolve("")
              }
              onRestore={(entry) => void restoreVersion(entry)}
              onClose={closeDialog}
              historyMinutes={settings.historyMinutes}
            />
          )}
          {dialog?.kind === "unlock" && (
            <UnlockDialog
              title={noteStem(dialog.path)}
              onUnlock={(password) => unlockAndOpen(dialog.path, password)}
              onClose={closeDialog}
            />
          )}
          {transcribe.progress && (
            <TranscribeProgressDialog
              progress={transcribe.progress}
              onStop={() => void transcribe.stop()}
            />
          )}
          {dialog?.kind === "lockPassword" && (
            <LockPasswordDialog
              mode={dialog.mode}
              title={dialog.path ? noteStem(dialog.path) : ""}
              onSubmit={(password, current) =>
                dialog.mode === "change"
                  ? changeLockPassword(password, current)
                  : dialog.path
                    ? lockPath(dialog.path, password)
                    : Promise.resolve()
              }
              onClose={closeDialog}
            />
          )}
          {dialog?.kind === "qiita" && (
            <QiitaPublishDialog
              draft={dialog.draft}
              update={dialog.update}
              onPublish={(tags) => publishToQiita(dialog.draft, tags)}
              onClose={closeDialog}
            />
          )}
          {assistantOpen && (
            <AssistantPane
              hasNote={currentPath !== null}
              llmReady={assistant.llmReady}
              engine={settings.llmEngine}
              thinking={assistant.thinking}
              answer={assistant.answer}
              question={assistant.question}
              onQuestionChange={assistant.setQuestion}
              sources={assistant.sources}
              related={assistant.related}
              relatedShown={assistant.relatedShown}
              onStop={assistant.stop}
              onRelated={assistant.showRelated}
              onAsk={(task) => void assistant.ask(task)}
              onAskQuestion={() => void assistant.askQuestion()}
              onOpen={(path) => void openNote(`${vaultRoot}/${path}`)}
            />
          )}
          {rightPane === "reference" && reference && (
            // 横に開いたノート（U-1）。**読むだけ** — 保存も監視も繋がない
            <aside className="reference-pane">
              <header>
                {/* どのノートを見ているかが分からないと参照にならない */}
                <span className="reference-title">{reference.title}</span>
                <button
                  className="reference-close"
                  title="閉じる"
                  aria-label="閉じる"
                  onClick={closeReference}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path
                      d="M4 4l8 8M12 4l-8 8"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </header>
              {/* **本文と同じエディタを読み取り専用で使う**（別の描き方を
                用意すると、帯や折りたたみが 2 系統になる） */}
              <Editor
                key={referenceSession}
                readOnly
                initialDoc={reference.text}
                resolveImage={(url) => imageSource(vaultRoot, url)}
                diagramTheme={diagramTheme}
                tabWidth={settings.tabWidth}
                lineNumbers={settings.lineNumbers}
                indentedCode={settings.indentedCode}
              />
            </aside>
          )}
          {outlineOpen && (
            <OutlinePane
              items={outline.items}
              currentIndex={outline.currentIndex}
              onJump={(from) => editorRef.current?.revealPos(from)}
              onMenu={openMenu("outline")}
            />
          )}
        </div>
        <StatusBar
          status={status}
          stats={currentPath !== null ? outline.stats : null}
          savedAt={savedAt}
          onMenu={openMenu("gear")}
        />
      </main>
      {/* 印刷用（ADR-0038）。画面では隠れていて、紙にはここだけが出る。
          中身は書き出しと同じ本文（markdown-it が組んだもの） */}
      <div
        className="print-root"
        dangerouslySetInnerHTML={{ __html: printBody?.html ?? "" }}
      />
    </>
  );
}

export default App;
