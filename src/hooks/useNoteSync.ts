// 開いているノートとファイルを揃え続ける（ADR-0049）。自動保存（spec §7.4）・
// 退避（H-1）・外部変更の取り込みと競合の 3 択（spec §7.5）・外部削除・
// 前回の未保存。本文は手（readText / replaceText）で触り、EditorView は
// 持たない（T2）。Rust への包みは lib/ipc。

import { isLockedPath, NOTE_EXTENSION } from "../lib/note-path";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLatest } from "./useLatest";
import { createDebouncer } from "../lib/debounce";
import {
  clearRecovery,
  conflictCopy,
  discardStash,
  noteExists,
  pendingRecovery,
  readNote,
  restoreRecovery,
  stashNote,
  subscribeVaultChanged,
  writeNote,
  moveStash,
  parkStash,
} from "../lib/ipc";

const AUTOSAVE_DELAY_MS = 800; // spec §7.4
/// 退避の間隔（H-1）。打つたびに書くとディスクを叩きすぎるので間を空ける。
/// 自動保存が 800ms で走るのでここまで来ることは少ないが、**打ち続けて
/// いる間**（デバウンスが伸び続ける）と保存できない状態の保険になる
const STASH_INTERVAL_MS = 2000;
/// 外部変更のあと、一覧をまとめて引き直すまでの間
const REFRESH_DELAY_MS = 300;

export type Conflict = { path: string; externalText: string };

export type NoteSyncInput = {
  vaultRoot: string | null;
  currentPath: string | null;
  /// 履歴を残す間隔（分）。保存のたびに最新値を読む
  historyMinutes: number;
  /// 開いているノートの本文を読む / 差し替える
  readText: () => string;
  replaceText: (text: string) => void;
  onStatus: (text: string) => void;
  /// 一覧を引き直す（外部変更のあと・復元のあと）
  refreshLists: () => Promise<void>;
  /// 外部で消されたノートを閉じる（選択と文書を外す）
  onCloseNote: () => void;
  /// 前回の未保存を別ファイルにしたあと、その書いた先（1 つ目を開くなど）
  onRecovered: (written: string[]) => Promise<void>;
};

export function useNoteSync({
  vaultRoot,
  currentPath,
  historyMinutes,
  readText,
  replaceText,
  onStatus,
  refreshLists,
  onCloseNote,
  onRecovered,
}: NoteSyncInput) {
  // 一度だけ登録する購読と、非同期の後始末が読む値は ref 経由
  const vaultRootRef = useLatest(vaultRoot);
  const currentPathRef = useLatest(currentPath);
  const historyMinutesRef = useLatest(historyMinutes);
  const readTextRef = useLatest(readText);
  const replaceTextRef = useLatest(replaceText);
  const onStatusRef = useLatest(onStatus);
  const refreshListsRef = useLatest(refreshLists);

  const autosave = useMemo(() => createDebouncer(AUTOSAVE_DELAY_MS), []);
  // 改名の往復中は予約を発火させない（書き先が確定していない）。保留中の
  // flush は解除を待ってから書く — 待たないと、その間に別のノートを開いた
  // ときの flush が空振りして打った字が消える（再レビュー 2026-09-25 / 21-7）
  const held = useRef<{ promise: Promise<void>; release: () => void } | null>(
    null,
  );
  const pendingSchedule = useRef<(() => void) | null>(null);
  const refreshSoon = useMemo(() => createDebouncer(REFRESH_DELAY_MS), []);
  // 予約された保存。flush が完了を待てるよう Promise を返す
  const pendingSave = useRef<(() => Promise<void>) | null>(null);
  const pendingTarget = useRef<{ path: string } | null>(null);
  const dirty = useRef(false); // 保存されていない編集があるか
  // 打鍵の数。保存が書き始めてから打たれていないかを見る（24-1）
  const edits = useRef(0);
  // 予約した保存が失敗したまま、次の予約が無い（24-1）。予約を使い切るので、
  // これが無いと Cmd+S も切り替え前の書き切りも何も書かなかった
  const failed = useRef<(() => Promise<void>) | null>(null);
  // ディスクにあると分かっている本文（開いた・書いた・採用した）。外部変更の
  // イベントが来ても中身がこれと同じなら、外部の変更ではない — 自分の保存の
  // 残響（抑制窓 1.5 秒を過ぎて届く）や、同期ソフト（iCloud など）が
  // 上げ終わったあとにファイルを触り直したもの（実機 2026-09-09）
  const known = useRef<{ path: string; text: string } | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  // 退避してあるノート（保存できたら捨てに行くため覚えておく）
  const stashed = useRef(new Set<string>());
  const lastStash = useRef(0);

  /// 退避する。書けたら true
  async function keepStash(root: string, path: string, text: string) {
    // **投げた時点で**覚える。書き終えてから覚えると、書いている間に改名・保存が
    // 走ったとき捨て損ね、次回の起動で幽霊ノートになる（21-10）
    stashed.current.add(path);
    try {
      await stashNote(root, path, text);
      // 書いている間に改名や保存で捨てられていたら、書き終えた退避も捨てる
      if (!stashed.current.has(path)) void discardStash(root, path);
      return true;
    } catch (error) {
      // 退避に失敗しても編集は続けられる。ここで止めない。集合からは外さない
      // （前に書けた退避が残っているかもしれない。捨てに行くのは無害）
      console.warn("未保存内容の退避に失敗した", error);
      return false;
    }
  }
  function dropStash(root: string, path: string) {
    if (stashed.current.delete(path)) void discardStash(root, path);
  }

  /// 打鍵ごとに呼ぶ。未保存の印・保存の予約・間隔ごとの退避
  function noteChanged(getText: () => string) {
    const root = vaultRootRef.current;
    const path = currentPathRef.current;
    if (!root || !path) return;
    // 別のノートの予約が残っていたら、先に書き切る（24-1）。予約は 1 つの入れ物を
    // 使い回すので、B の読み込みを待つ間に A へ打った字の予約が、B の打鍵で置き換え
    // られて消えていた。掴んだ保存（下の `attempt`）を今すぐ発射する
    if (pendingTarget.current && pendingTarget.current.path !== path) {
      void autosave.flush();
    }
    dirty.current = true;
    // この打鍵の番号。getText は**この打鍵の本文**を返すので、書けたかどうかも
    // この番号で比べる（25-1。書き始めの時点で数を読むと、前の書き込みの後ろに
    // 並んで待つ間に打った字まで書けたことになった）
    const stamp = ++edits.current;
    onStatusRef.current("未保存");
    // 書き先は**箱に入れて**持つ。見出しに合わせて改名したら `renamed` が
    // 箱の中身を付け替える（捕まえたパスのままだと消した旧ファイルが蘇る）
    const target = { path };
    pendingTarget.current = target;
    const save = async () => {
      const path = target.path;
      const text = getText();
      await writeNote(root, path, text, historyMinutesRef.current);
      // 完了する頃には別のノートが開いているかもしれない。共有の
      // dirty と表示と **known** を触るのは**今もそのノートを開いているときだけ**
      //（レビュー 2026-09-04: 取り違えると次の外部変更が「未編集」と
      // 判定され、打ったばかりの内容が静かにリロードで消える。
      // 棚卸し 2026-09-17: known を上書きすると今のノートの「開いた時の
      // 本文」が消え、同期ソフトの触り直しで偽の競合が出る）
      failed.current = null;
      if (currentPathRef.current === path) {
        known.current = { path, text };
        // 書いている間に打たれていたら、その字はまだ書けていない。未保存のまま
        // にする — 「保存済み」にすると、次の自動保存より先に来た外部の変更を
        // 未編集と見て黙って読み直し、打った字が消えた（24-1）
        if (edits.current === stamp) {
          dirty.current = false;
          onStatusRef.current("保存済み");
          setSavedAt(Date.now());
        }
      }
      // 書けたので保険は要らない。**退避したときだけ**捨てに行く
      // （毎回の保存でディスクを余分に叩かない）
      dropStash(root, path);
    };
    pendingSave.current = save;
    // 打ち続けている間はデバウンスが伸びて保存が走らない。その間も
    // 一定の間隔で退避しておく（H-1）
    const now = Date.now();
    if (now - lastStash.current >= STASH_INTERVAL_MS) {
      lastStash.current = now;
      void keepStash(root, path, getText());
    }
    // 保存を試す。失敗はここで受け止め、知らせて退避し、書き切りで試し直せる
    // ように覚える（24-1）
    // **この打鍵の保存を掴んで**試す（発射の時点の入れ物を読むと、別のノートの
    // 保存に置き換わっていることがある。24-1）
    const attempt = async (): Promise<void> => {
      await save().catch((error) => {
        // 書き先は箱で追う（改名で付け替わる。退避も同じパスで）
        if (currentPathRef.current === target.path) {
          onStatusRef.current(`保存に失敗: ${String(error)}`);
        }
        failed.current = attempt;
        // 保存できないまま落ちても書いたものを失わない（H-1）
        void keepStash(root, target.path, getText());
      });
    };
    // Promise を返す（= flush が完了を待てる）
    const schedule = () => autosave.schedule(attempt);
    if (held.current) {
      pendingSchedule.current = schedule; // 解除したときに予約する
      return;
    }
    schedule();
  }

  /// 改名の往復中など、書き先が確定するまで予約を止める。返り値で解除する
  function holdSaves(): () => void {
    if (held.current) return () => {};
    let release: () => void = () => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    const mine = { promise, release };
    held.current = mine;
    return () => {
      // 自分が始めた止めだけを解く。2 度目の呼び出しが、間に始まった別の操作の
      // 止めを解かないように（31-7）
      if (held.current !== mine) return;
      held.current = null;
      const schedule = pendingSchedule.current;
      pendingSchedule.current = null;
      schedule?.();
      release();
    };
  }

  /// 予約を今すぐ書き切る（切り替え・書き出し・読ませる前）。保留中なら
  /// 解除を待ってから
  const flush = async () => {
    if (held.current) await held.current.promise;
    await autosave.flush();
    // 予約が失敗したまま次の予約が無ければ、ここで試し直す（24-1）
    const retry = failed.current;
    if (retry && dirty.current) {
      failed.current = null;
      await retry();
    }
  };
  /// 書き切って、**書き切れたか**を返す。保存の失敗・競合の答え待ちなら false。
  /// ノートを替える・動かす・ファイルを読んで書き出す前は `flush` でなくこれを通す —
  /// 失敗を見ずに進むと、打った字を捨てる・古い本文を出すことになる（31-10 / 32-1）
  const settle = async (): Promise<boolean> => {
    await flush();
    // 書いている間に打たれた字は、もう一度書き切る（失敗とは別）
    if (dirty.current && !failed.current) await flush();
    // ノートを開いていなければ、離れて困る字は無い（印は前のノートの名残り）
    return !dirty.current || currentPathRef.current === null;
  };
  /// 書けていない字を退避に残す。残せたら true。施錠ノートは平文を退避しない決まり
  /// なので false（Rust は書かずに Ok を返すので、ここで見分ける。ADR-0062）
  const secure = async (): Promise<boolean> => {
    const root = vaultRootRef.current;
    const path = currentPathRef.current;
    if (!root || !path || isLockedPath(path)) return false;
    return keepStash(root, path, readTextRef.current());
  };
  /// 書けないままノートを離れる（32-1）。退避を脇へ置く — そのままだと、戻って
  /// 打った字の退避で上書きされ、次の保存が通ると捨てられる
  const park = async (): Promise<void> => {
    const root = vaultRootRef.current;
    const path = currentPathRef.current;
    if (!root || !path) return;
    if (!(await secure())) return;
    stashed.current.delete(path);
    await parkStash(root, path);
  };
  /// アプリを終える前（メニューの「終了」。24-1）。書き切り、それでも書けて
  /// いなければ**退避を書き終えるまで**待つ — 保存の失敗で投げる退避は待たない
  /// ので、そのまま終えると打った字がどこにも残らない。書けも退避もできなければ
  /// false（聞いてから終える。32-1）
  const prepareToQuit = async (): Promise<boolean> =>
    (await settle()) || (await secure());
  /// 予約を破棄する（聞く前・戻す前）
  /// 予約を捨てる。保留中に貯めた予約も一緒に捨てる — 残すと解除で蘇り、
  /// 競合の問いに答える前に自分の版で外部の変更を潰す（21-8）
  function discardScheduled() {
    autosave.cancel();
    pendingSchedule.current = null;
    failed.current = null; // 試し直しも捨てる（聞く前・戻す前に書かない）
  }
  const cancel = () => discardScheduled();
  /// 予約も未保存の印も捨てる（開いているノートを捨てるとき）
  function dropPending() {
    discardScheduled();
    pendingSave.current = null;
    dirty.current = false;
  }
  /// 開いているノートのパスが変わった（見出しに合わせた改名。本文は同じ）。
  /// 予約の書き先・既知の本文・今のパスを新しい方へ付け替える。props の
  /// 更新を待たない — 直後の打鍵が旧パスを掴む
  function renamed(from: string, to: string) {
    // 同じ名前に落ちた改名（sanitize 後に同名）では何も動いていない。退避を
    // 捨ててはいけない（21-9）
    if (from === to) return;
    // エディタが `from` を表示しているか（再退避の本文に今のエディタを使ってよいか）
    const showing = currentPathRef.current === from;
    if (showing) currentPathRef.current = to;
    if (pendingTarget.current?.path === from) pendingTarget.current.path = to;
    if (known.current?.path === from)
      known.current = { ...known.current, path: to };
    // 旧パスの退避は捨てる。残すと次回の起動で「未保存が 1 件」と聞かれ、
    // 復元すると旧名の幽霊ノートが生える（21-8）。まだ保存していない字が
    // あれば**新パスで退避し直す** — 捨てるだけだと、保存が終わるまでの間に
    // 落ちたとき打った字がどこにも残らない（21-9）
    // 再退避はエディタが `from` を表示しているときだけ — 見出し追従の改名は保存を
    // 止めないので、往復中に別のノートを開いていると、その本文を `to` の名前で
    // 退避してしまう（21-10）
    const root = vaultRootRef.current;
    if (root && stashed.current.delete(from)) {
      if (showing && dirty.current) {
        void discardStash(root, from);
        void keepStash(root, to, readTextRef.current());
      } else if (showing) {
        void discardStash(root, from); // 保存済み。退避は要らない
      } else {
        // 表示していないノート: エディタの本文は別のノートのものなので使えない。
        // 退避の中身ごと新しいパスへ付け替える（捨てると、保存の失敗と改名が
        // 重なったとき書いたものが消える。21-15）
        stashed.current.add(to);
        void moveStash(root, from, to).catch((error) =>
          console.warn("退避の付け替えに失敗した", error),
        );
      }
    }
  }
  /// ノートを開いた直後: 未編集で、保存時刻はまだ無い
  function markOpened(opened?: { path: string; text: string }) {
    dirty.current = false;
    failed.current = null;
    setSavedAt(null);
    if (opened) known.current = opened;
  }
  /// エディタが今そのノートを表示しているか（31-2）。**開いた本文の持ち主（known）で
  /// 見る** — currentPath の更新は次の描画まで遅れるので、開いた直後・改名の直後は
  /// 古いままのことがある
  function showing(path: string): boolean {
    if (currentPathRef.current === null) return false;
    return (known.current?.path ?? currentPathRef.current) === path;
  }
  /// 予約を捨てて本文を差し替える（版の復元・外部の採用・改名）。**どのノートの本文か
  /// を必ず受け取り**、表示しているノートと違えば何もしない — 待つ間に別のノートへ
  /// 移っていると、そのノートを前のノートの中身で上書きした（31-2）
  function adopt({ path, text }: { path: string; text: string }) {
    if (!showing(path)) return;
    discardScheduled();
    pendingSave.current = null;
    dirty.current = false;
    known.current = { path, text };
    replaceTextRef.current(text);
  }
  /// ディスクの本文が変わった（外部の変更・ピン留め・置換）。表示しているノートの
  /// ものだけ受け取る。未編集なら静かに差し替えて true。打ちかけがあれば競合の
  /// 3 択に回す
  function receive({ path, text }: { path: string; text: string }): boolean {
    if (!showing(path)) return false;
    // 中身が変わっていなければ外部の変更ではない（known の説明を参照）。
    // 画面と同じでも同様 — 読み直してもキャレットが動くだけ
    if (known.current?.text === text || text === readTextRef.current()) {
      return false;
    }
    if (!dirty.current) {
      known.current = { path, text };
      replaceTextRef.current(text); // 静かにリロード（キャレット維持）
      return true;
    }
    // 競合。3 択（外部 / 自分 / 両方残す = spec §7.5）をアプリ内の
    // ダイアログで聞く（ネイティブの ask は 2 択しかできない）。
    // **予約は先に破棄する** — 残したまま聞くと、答える前に自動保存が
    // 発火して自分の版で外部の変更を潰す（レビュー 2026-09-04）
    discardScheduled();
    setConflict({ path, externalText: text });
    // 競合の解決を待つ間は保存できない。**その間も保険は要る**（H-1）
    const root = vaultRootRef.current;
    if (root) void keepStash(root, path, readTextRef.current());
    return false;
  }

  // アンマウント時（ウィンドウを閉じる直前の React 破棄）にも書き切る
  useEffect(
    () => () => {
      void autosave.flush(); // 完了は待てない（React の破棄は同期）
    },
    [autosave],
  );

  // ---- 外部変更（spec §7.5）。一覧は少し待ってまとめて更新し、開いている
  // ノートは未編集なら静かにリロード、編集中なら確認を挟む
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [deleted, setDeleted] = useState<string | null>(null);

  async function handleExternalChange(change: { path: string; kind: string }) {
    const root = vaultRootRef.current;
    if (!root) return;
    refreshSoon.schedule(() =>
      refreshListsRef
        .current()
        .catch((error) =>
          onStatusRef.current(`一覧を更新できませんでした: ${String(error)}`),
        ),
    );
    if (change.path !== currentPathRef.current) return;
    if (change.kind === "removed") {
      // 改名・ゴミ箱移動の途中経過でも届くので、**本当に無いときだけ聞く**
      const gone = !(await noteExists(root, change.path));
      // 確かめる間に別のノートへ移っていたら、そのノートの予約を捨てない（31-2）
      if (!gone || !showing(change.path)) return;
      // **自動保存を止める。** 止めないと、聞いている間に予約が起きて
      // 消えたファイルを黙って作り直してしまう
      discardScheduled();
      // 聞いている間は保存できない状態。書いたものは退避しておく（H-1）
      void keepStash(root, change.path, readTextRef.current());
      setDeleted(change.path);
      return;
    }
    receive({ path: change.path, text: await readNote(root, change.path) });
  }

  // 登録は一度だけ。ハンドラが読む値はすべて ref 経由。読み直しの失敗
  // （modified の直後に消された、など）は知らせるだけで落とさない
  useEffect(
    () =>
      subscribeVaultChanged((change) =>
        handleExternalChange(change).catch((error) =>
          onStatusRef.current(`読み直せませんでした: ${String(error)}`),
        ),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ノートを切り替えたら、前のノートについての問い（競合・外部削除）は捨てる。
  // 残したまま答えると**別のノートの本文を差し替える**（棚卸し 2026-09-17）
  useEffect(() => {
    setConflict(null);
    setDeleted(null);
  }, [currentPath]);

  async function resolveConflict(choice: "external" | "mine" | "both") {
    const root = vaultRootRef.current;
    if (!conflict || !root) return;
    const found = conflict;
    setConflict(null);
    // 問いが出たノートを開いていないなら何もしない（別のノートを壊さない）
    if (currentPathRef.current !== found.path) return;
    // どの道を選んでも「保存できない状態」は終わる。保険は捨てる
    dropStash(root, found.path);
    const outside = { path: found.path, text: found.externalText };
    if (choice === "external") {
      adopt(outside);
      onStatusRef.current("外部の変更を読み込みました");
      return;
    }
    if (choice === "mine") {
      // flush は予約が無いと何もしない（保存が一度失敗した後など）。
      // 予約の有無に関わらず、必ず今の本文を書く（レビュー 2026-09-04）
      await autosave.flush();
      if (dirty.current) {
        try {
          await pendingSave.current?.();
        } catch (error) {
          onStatusRef.current(`保存に失敗: ${String(error)}`);
          return;
        }
      }
      onStatusRef.current("自分の版で上書きしました");
      return;
    }
    // 両方残す: 自分の版を競合コピーへ、このノートは外部の版に
    const copy = await conflictCopy(root, found.path, readTextRef.current());
    adopt(outside);
    await refreshListsRef.current();
    onStatusRef.current(
      `自分の版を「${copy.slice(root.length + 1).replace(NOTE_EXTENSION, "")}」に残しました`,
    );
  }

  /// 外部で消されたノートを、編集中の内容で作り直す
  async function recreateDeleted() {
    const root = vaultRootRef.current;
    const path = deleted;
    if (!root || !path) return;
    setDeleted(null);
    try {
      const text = readTextRef.current();
      await writeNote(root, path, text, historyMinutesRef.current);
      known.current = { path, text };
      dirty.current = false;
      dropStash(root, path);
      await refreshListsRef.current();
      onStatusRef.current("編集中の内容で作り直しました");
    } catch (error) {
      onStatusRef.current(`作り直せませんでした: ${String(error)}`);
    }
  }

  /// 作り直さずに閉じる。**本文だけ消すのでは足りない** — 題名や
  /// 未保存の予約に消えたノートが残ると、表示が嘘をつく。
  function closeDeleted() {
    setDeleted(null);
    dropPending();
    onCloseNote();
    onStatusRef.current(
      "外部で削除されたので閉じました（退避は残してあります）",
    );
  }

  // ---- 前回の未保存内容（クラッシュ退避 / H-1）。0 件なら聞かない
  const [recovery, setRecovery] = useState(0);
  useEffect(() => {
    if (!vaultRoot) return;
    let alive = true;
    void pendingRecovery(vaultRoot)
      .then((found) => {
        if (alive) setRecovery(found.length);
      })
      .catch(() => {}); // 退避が読めないせいで起動を止めない
    return () => {
      alive = false;
    };
  }, [vaultRoot]);

  async function handleRecovery(restore: boolean) {
    const root = vaultRootRef.current;
    if (!root) return;
    const count = recovery;
    setRecovery(0);
    if (!restore) {
      try {
        await clearRecovery(root);
      } catch (error) {
        // 退避は残っている。黙って消えたように見せず、もう一度選べるようにする（24-5）
        setRecovery(count);
        onStatusRef.current(
          `未保存の内容を捨てられませんでした: ${String(error)}`,
        );
      }
      return;
    }
    try {
      const written = await restoreRecovery(root);
      await refreshListsRef.current();
      await onRecovered(written);
      onStatusRef.current(
        `未保存の内容を ${written.length} 件、別ファイルに復元しました`,
      );
    } catch (error) {
      // 退避は残っている。件数を戻してもう一度選べるようにする
      setRecovery(count);
      onStatusRef.current(`復元できませんでした: ${String(error)}`);
    }
  }

  return {
    savedAt,
    noteChanged,
    flush,
    prepareToQuit,
    holdSaves,
    settle,
    secure,
    park,
    cancel,
    dropPending,
    markOpened,
    renamed,
    adopt,
    receive,
    conflict,
    resolveConflict,
    deleted,
    recreateDeleted,
    closeDeleted,
    recovery,
    handleRecovery,
  };
}
