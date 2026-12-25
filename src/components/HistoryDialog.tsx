// 版の履歴（ADR-0023）。一覧を見せて「戻す」を親に知らせる — 書き戻しと
// 自動保存の取り回しは親（App）が持つ。
//
// 版を選ぶと**差分**を出す（ADR-0054）。何が変わったか分からないと「戻すか」
// を決められない。比べる相手は「今の本文」か「1 つ前の版」。

import { useEffect, useMemo, useState } from "react";
import { diffLines, foldSame } from "../lib/diff";
import type { HistoryEntry } from "../lib/ipc";
import { Dialog } from "./Dialog";

type Compare = "current" | "previous";

export function HistoryDialog({
  entries,
  currentText,
  readVersion,
  onRestore,
  onClose,
  historyMinutes,
}: {
  entries: HistoryEntry[];
  /// 版を残す間隔（分。0 は「なし」）。空のときの案内に使う（21-4）
  historyMinutes?: number;
  /// 今の本文（開いた時点で書き切ったもの）
  currentText: string;
  /// 版の本文を読む（読むだけ。書き戻しは onRestore）
  readVersion: (entry: HistoryEntry) => Promise<string>;
  onRestore: (entry: HistoryEntry) => void;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const [compare, setCompare] = useState<Compare>("current");
  /// 読んだ版の本文。読めなかった版は null（空の本文として比べると、全部が
  /// 足されたように見える。32-13）
  const [texts, setTexts] = useState<Record<string, string | null>>({});

  const chosen = selected === null ? null : entries[selected];
  // 一覧は新しい順なので「1 つ前の版」は次の要素
  const previous =
    selected !== null && selected + 1 < entries.length
      ? entries[selected + 1]
      : null;

  useEffect(() => {
    const wanted = [chosen, compare === "previous" ? previous : null].filter(
      (entry): entry is HistoryEntry => entry !== null,
    );
    for (const entry of wanted) {
      if (texts[entry.path] !== undefined) continue;
      readVersion(entry)
        .then((text) =>
          setTexts((current) => ({ ...current, [entry.path]: text })),
        )
        .catch(() =>
          setTexts((current) => ({ ...current, [entry.path]: null })),
        );
    }
    // texts は増えるだけ。読んだものを鍵に再入しない
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosen, previous, compare]);

  // 差分は**古い側 → 新しい側**で見る（足された行が緑）。「今の本文」なら
  // 版 → 今、「1 つ前の版」なら前の版 → この版
  const chosenText = chosen ? texts[chosen.path] : undefined;
  const [before, after] =
    compare === "current"
      ? [chosenText, currentText]
      : [previous ? texts[previous.path] : undefined, chosenText];
  const unreadable = before === null || after === null;
  // 描き直すたびに比べ直さない
  const lines = useMemo(
    () =>
      typeof before === "string" && typeof after === "string"
        ? diffLines(before, after)
        : null,
    [before, after],
  );

  return (
    <Dialog
      label="版の履歴"
      title="版の履歴（新しい順・戻す前に今の内容も残ります）"
      className="history-palette"
      onClose={onClose}
    >
      <ul>
        {entries.map((entry, index) => (
          <li
            key={entry.path}
            className={`history-row${index === selected ? " selected" : ""}`}
          >
            <button
              className="history-stamp"
              onClick={() => setSelected(index)}
              aria-pressed={index === selected}
            >
              <span>{entry.stamp}</span>
              {/* 共有フォルダで誰が変えたか（ADR-0052 / 11-2） */}
              <span className="history-author">{entry.author ?? "不明"}</span>
            </button>
            <button onClick={() => onRestore(entry)}>戻す</button>
          </li>
        ))}
        {entries.length === 0 && (
          <li className="no-hits">
            {historyMinutes === 0
              ? "まだ版がありません（環境設定で履歴を「なし」にしています）"
              : `まだ版がありません（保存から ${historyMinutes ?? 60} 分間隔で残ります）`}
          </li>
        )}
      </ul>
      {chosen && (
        <section aria-label="差分">
          <div className="history-compare">
            <button
              aria-pressed={compare === "current"}
              onClick={() => setCompare("current")}
            >
              今の本文と比べる
            </button>
            <button
              aria-pressed={compare === "previous"}
              disabled={previous === null}
              onClick={() => setCompare("previous")}
            >
              1 つ前の版と比べる
            </button>
          </div>
          {unreadable ? (
            <p className="no-hits">この版を読めませんでした</p>
          ) : lines === null ? (
            <p className="no-hits">読み込み中…</p>
          ) : lines.every((line) => line.kind === "same") ? (
            <p className="no-hits">違いはありません</p>
          ) : (
            <pre className="diff-view">
              {foldSame(lines).map((row, index) =>
                row.kind === "skip" ? (
                  <span key={index} className="diff-skip">
                    … {row.count} 行は同じ …{"\n"}
                  </span>
                ) : (
                  <span key={index} className={`diff-${row.kind}`}>
                    {row.text}
                    {"\n"}
                  </span>
                ),
              )}
            </pre>
          )}
        </section>
      )}
    </Dialog>
  );
}
