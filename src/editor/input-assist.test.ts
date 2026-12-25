// 入力補助（Enter / Tab、spec §5.5）の検証。StateCommand なので DOM 無しで
// 押した結果の文書とカーソルを検査できる。

import { describe, expect, test } from "vitest";
import { continueMarkup, indentListLess, indentListMore } from "./input-assist";
import { EditorState, type StateCommand } from "@codemirror/state";
import { LANG, press } from "./test-utils";
import { renderBody } from "../lib/export-html";

describe("Enter の入力補助", () => {
  test("箇条書きを継続する", () => {
    expect(press(continueMarkup, "- 項目｜")).toBe("- 項目\n- ｜");
  });

  test("タスクは継続時に必ず未チェックにする", () => {
    expect(press(continueMarkup, "- [x] 済み｜")).toBe("- [x] 済み\n- [ ] ｜");
  });

  test("番号付きは次の番号を振る（以降は振り直さない）", () => {
    expect(press(continueMarkup, "2. 二番目｜\n3. 三番目")).toBe(
      "2. 二番目\n3. ｜\n3. 三番目",
    );
  });

  test("引用を継続する", () => {
    expect(press(continueMarkup, "> 引用｜")).toBe("> 引用\n> ｜");
  });

  test("行の途中の Enter は残りを次の行へ連れて行く", () => {
    expect(press(continueMarkup, "- 前｜後")).toBe("- 前\n- ｜後");
  });

  test("空の項目は改行せず 1 段浅くする（2 段階解除）", () => {
    expect(press(continueMarkup, "  - ｜")).toBe("- ｜");
    expect(press(continueMarkup, "- ｜")).toBe("｜");
  });

  test("引用の中のリストは_引用の頭ごと継続する（21-4）", () => {
    // 以前は `> ` だけ継続して `- ` が落ちた
    expect(press(continueMarkup, "> - 項目｜")).toBe("> - 項目\n> - ｜");
    expect(press(continueMarkup, "> 1. 一｜")).toBe("> 1. 一\n> 2. ｜");
    // 空の項目は引用を残してリストだけ外す
    expect(press(continueMarkup, "> - ｜")).toBe("> ｜");
  });

  test("タブで字下げしたリストも_空の項目の解除と_Shift+Tab_が効く（21-4）", () => {
    expect(press(continueMarkup, "\t- ｜")).toBe("- ｜");
    expect(press(indentListLess, "\t- a｜")).toBe("- a｜");
  });

  test("引用の中のリストで_Tab_は通常の挿入に譲り_引用の頭の直後の_Enter_は引用を継続する（21-5）", () => {
    expect(press(indentListMore, "> - a｜")).toBeNull();
    expect(press(continueMarkup, "> ｜- a")).toBe("> \n> ｜- a");
    // リストの印の内側でも引用の行として振る舞う（引用の外へ落とさない）
    expect(press(continueMarkup, "> -｜ a")).toBe("> -\n> ｜ a");
  });

  test("空の引用は改行せずマーカーを外す", () => {
    expect(press(continueMarkup, "> ｜")).toBe("｜");
  });

  test("マーカーの内側にカーソルがあるときは何もしない", () => {
    expect(press(continueMarkup, "-｜ 項目")).toBeNull();
  });

  test("段落では何もしない", () => {
    expect(press(continueMarkup, "ただの文｜")).toBeNull();
  });

  test("コードブロックの中は字下げだけを引き継ぐ", () => {
    expect(press(continueMarkup, "```\n    x = 1｜\n```")).toBe(
      "```\n    x = 1\n    ｜\n```",
    );
    // 字下げの途中で改行したときは何もしない
    expect(press(continueMarkup, "```\n  ｜  x = 1\n```")).toBeNull();
    // フェンス内ではリストの補助を発火させない
    expect(press(continueMarkup, "```\n- 項目｜\n```")).toBeNull();
  });
});

describe("Tab の入力補助", () => {
  test("リスト項目を 1 段深くする", () => {
    expect(press(indentListMore, "- 項｜目")).toBe("  - 項｜目");
  });

  test("Shift+Tab はリスト項目を 1 段浅くする", () => {
    expect(press(indentListLess, "  - 項｜目")).toBe("- 項｜目");
    expect(press(indentListLess, "- 項｜目")).toBeNull(); // これ以上浅くならない
  });

  test("番号付きとタスクにも効く", () => {
    expect(press(indentListMore, "1. 番号｜")).toBe("  1. 番号｜");
    expect(press(indentListMore, "- [ ] やる｜")).toBe("  - [ ] やる｜");
  });

  test("リスト行以外では何もしない（通常のタブ挿入に任せる）", () => {
    expect(press(indentListMore, "ただの文｜")).toBeNull();
    expect(press(indentListMore, "```\n- 中身｜\n```")).toBeNull();
  });
});

// 要望 2026-09-17: 番号付きを字下げしたら、入れ子は 1 から数え直し、親は続きから
// （ADR-0066）。Enter の継続は振り直さない（§5.5-3）のはそのまま
describe("番号付きの字下げで番号を振り直す（ADR-0066）", () => {
  const list = "1. あ\n2. か\n3. さ｜\n4. た\n5. な\n6. お";

  test("Tab で入れ子は 1 から、続く親は詰める", () => {
    expect(press(indentListMore, list)).toBe(
      "1. あ\n2. か\n   1. さ｜\n3. た\n4. な\n5. お",
    );
  });

  test("続けて次の行も Tab すると入れ子の 2 になる", () => {
    expect(
      press(indentListMore, "1. あ\n2. か\n   1. さ\n3. た｜\n4. な\n5. お"),
    ).toBe("1. あ\n2. か\n   1. さ\n   2. た｜\n3. な\n4. お");
  });

  test("Shift+Tab で親に戻すと親の続きになり、後ろも詰め直す", () => {
    expect(
      press(indentListLess, "1. あ\n2. か\n   1. さ\n   2. た｜\n3. な\n4. お"),
    ).toBe("1. あ\n2. か\n   1. さ\n3. た｜\n4. な\n5. お");
  });

  test("先頭の番号は保つ（3 から始めたリストは 3 のまま）。`)` も保つ", () => {
    expect(press(indentListMore, "3) a\n4) b｜\n5) c")).toBe(
      "3) a\n   1) b｜\n4) c",
    );
  });

  test("空行で切れた別のリストと、点の箇条書きは触らない", () => {
    expect(press(indentListMore, "1. a\n2. b｜\n\n1. x\n2. y")).toBe(
      "1. a\n   1. b｜\n\n1. x\n2. y",
    );
    // 点の行が間にあると、同じ深さの番号はそこで切れて 1 から
    expect(press(indentListMore, "- 点\n1. a\n2. b｜")).toBe(
      "- 点\n1. a\n   1. b｜",
    );
  });

  test("桁が変わってもカーソルは字に付いていく", () => {
    const ten = Array.from({ length: 10 }, (_, i) => `${i + 1}. 項`).join("\n");
    // 10 行目を字下げ → 入れ子の 1
    const result = press(indentListMore, ten.replace("10. 項", "10. 項｜"));
    expect(result?.split("\n")[9]).toBe("   1. 項｜");
    // 2 行目を字下げ → 3〜10 が 2〜9 に（10. → 9. で桁が減る）
    const shifted = press(indentListMore, ten.replace("2. 項", "2. 項｜"));
    expect(shifted?.split("\n").slice(-2)).toEqual(["8. 項", "9. 項"]);
    expect(shifted?.split("\n")[1]).toBe("   1. 項｜");
  });
});

// 番号の下は、親の本文が始まる桁（`1. ` なら 3）まで下げないと入れ子にならない。
// 2 つだけ下げると、画面では入れ子・書き出しでは平らになっていた
describe("書き出しでも入れ子になる字下げ（33-3 / ADR-0066 の追記）", () => {
  /// 書き出した HTML の、項目ごとの深さ（`あ1 か1 さ2`）
  function depths(source: string): string {
    const html = renderBody(source, new Map(), new Map(), new Map());
    let depth = 0;
    let out = "";
    for (const [, tag, text] of html.matchAll(
      /<(\/?[ou]l)[^>]*>|<[^>]*>|([^<>\s]+)/g,
    )) {
      if (tag) depth += tag.startsWith("/") ? -1 : 1;
      else if (text) out += `${out ? " " : ""}${text}${depth}`;
    }
    return out;
  }

  test("test_番号の下に下げた項目は_書き出しでも入れ子", () => {
    const result = press(indentListMore, "1. あ\n2. か\n3. さ｜\n4. た");
    expect(result).toBe("1. あ\n2. か\n   1. さ｜\n3. た");
    expect(depths(result!.replace("｜", ""))).toBe("あ1 か1 さ2 た1");
  });

  test("test_番号の下に点の項目を下げる", () => {
    expect(press(indentListMore, "1. 甲\n- 乙｜\n")).toBe("1. 甲\n   - 乙｜\n");
  });

  test("test_点の下は空白 2 つのまま", () => {
    expect(press(indentListMore, "- 甲\n- 乙｜")).toBe("- 甲\n  - 乙｜");
    expect(press(indentListMore, "- [ ] 甲\n- [ ] 乙｜")).toBe(
      "- [ ] 甲\n  - [ ] 乙｜",
    );
  });

  test("test_2 桁の番号の下は空白 4 つ", () => {
    expect(press(indentListMore, "10. 甲\n11. 乙｜")).toBe(
      "10. 甲\n    1. 乙｜",
    );
  });

  test("test_先に下げた項目があれば_同じ桁に揃える", () => {
    expect(press(indentListMore, "- 甲\n\t- 乙\n- 丙｜")).toBe(
      "- 甲\n\t- 乙\n\t- 丙｜",
    );
    expect(press(indentListMore, "1. 甲\n    1. 乙\n2. 丙｜")).toBe(
      "1. 甲\n    1. 乙\n    2. 丙｜",
    );
  });

  test("test_空行や続きの段落が挟まっても_親の桁まで下げる", () => {
    expect(press(indentListMore, "1. 甲\n\n2. 乙｜")).toBe(
      "1. 甲\n\n   2. 乙｜",
    );
    expect(press(indentListMore, "1. 甲\n   つづき\n2. 乙｜")).toBe(
      "1. 甲\n   つづき\n   1. 乙｜",
    );
  });

  test("test_前の版で空白 2 つにした入れ子も_同じリストの字下げで整える", () => {
    const result = press(
      indentListMore,
      "1. あ\n2. か\n  1. さ\n3. た｜\n4. な",
    );
    expect(result).toBe("1. あ\n2. か\n   1. さ\n   2. た｜\n3. な");
    expect(depths(result!.replace("｜", ""))).toBe("あ1 か1 さ2 た2 な1");
  });

  test("test_振り直しで親の番号の桁が増えたら_子も下げ直す", () => {
    const before = [
      ...Array.from({ length: 8 }, (_, i) => `${i + 1}. 項`),
      "   1. 子",
      "9. 親",
      "   1. 孫",
    ].join("\n");
    const result = press(indentListLess, before.replace("子", "子｜"));
    expect(result?.split("\n").slice(-3)).toEqual([
      "9. 子｜",
      "10. 親",
      "    1. 孫",
    ]);
    expect(depths(result!.replace("｜", ""))).toMatch(/子1 親1 孫2$/);
  });

  test("test_Shift_Tab_は親と同じ桁へ戻す_下げすぎた項目は子の桁へ", () => {
    expect(press(indentListLess, "1. 甲\n   - 乙｜")).toBe("1. 甲\n- 乙｜");
    expect(press(indentListLess, "- 甲\n    - 乙｜")).toBe("- 甲\n  - 乙｜");
    expect(press(indentListLess, "- 甲\n\t- 乙\n\t\t- 丙｜")).toBe(
      "- 甲\n\t- 乙\n\t- 丙｜",
    );
  });

  test("test_空の項目の_Enter_も親と同じ桁へ戻す", () => {
    expect(press(continueMarkup, "1. 甲\n   1. 乙\n   2. ｜")).toBe(
      "1. 甲\n   1. 乙\n2. ｜",
    );
  });

  test("test_入れ子になった番号は_いつも 1 から（1 以外は段落を割れない）", () => {
    const result = press(indentListMore, "- 甲\n7. 乙｜");
    expect(result).toBe("- 甲\n  1. 乙｜");
    expect(depths(result!.replace("｜", ""))).toBe("甲1 乙2");
  });

  test("test_子を持つ項目を動かしても_子は子のまま", () => {
    // `- ` の下（2）へ動かすと、3 に居た子が 1 字だけ深い並びになる
    const more = press(indentListMore, "- 甲\n1. 乙｜\n   - 丙");
    expect(more).toBe("- 甲\n  1. 乙｜\n     - 丙");
    // 浅くすると、子が下げすぎになる（段落の続きと読まれる）
    const less = press(indentListLess, "- 甲\n\t- 乙｜\n\t\t- 丙");
    expect(less).toBe("- 甲\n- 乙｜\n  - 丙");
    expect(depths(less!.replace("｜", ""))).toBe("甲1 乙1 丙2");
  });

  test("test_項目の中のコードは_リストとして数えない・変えない", () => {
    const code = "   ```\n         1. 例\n   7. 例\n   ```";
    expect(press(indentListMore, `1. 甲\n${code}\n2. 乙｜`)).toBe(
      `1. 甲\n${code}\n   2. 乙｜`,
    );
  });

  test("test_1 字だけずれた並びは_作りを変えない", () => {
    // CommonMark では同じ段の項目。字下げの意図かどうか分からないので触らない
    expect(press(indentListMore, "- 甲\n - 乙\n- 丙\n- 丁｜")).toBe(
      "- 甲\n - 乙\n- 丙\n  - 丁｜",
    );
  });
});

/// `［` から `］` までを選んで走らせ、結果の文書を返す（対象外なら null）
function pressRange(command: StateCommand, marked: string): string | null {
  const from = marked.indexOf("［");
  const to = marked.indexOf("］") - 1;
  const state = EditorState.create({
    doc: marked.replace(/[［］]/g, ""),
    selection: { anchor: from, head: to },
    extensions: [LANG],
  });
  let result: string | null = null;
  const handled = command({
    state,
    dispatch: (tr) => void (result = tr.newDoc.toString()),
  });
  return handled ? result : null;
}

// 選んでも最後の 1 行しか動かなかった（34-12）
describe("選んだ項目をまとめて字下げする（34-12 / ADR-0066 の追記）", () => {
  test("test_並んだ項目は_同じ段になる", () => {
    expect(pressRange(indentListMore, "- 甲\n［- 乙\n- 丙］\n- 丁")).toBe(
      "- 甲\n  - 乙\n  - 丙\n- 丁",
    );
    expect(pressRange(indentListLess, "- 甲\n［  - 乙\n  - 丙］")).toBe(
      "- 甲\n- 乙\n- 丙",
    );
  });

  test("test_入れ子ごと選ぶと_形を保って動く", () => {
    const flat = "- 甲\n［- 乙\n  - 丙\n- 丁］";
    const deep = "- 甲\n［  - 乙\n    - 丙\n  - 丁］";
    expect(pressRange(indentListMore, flat)).toBe(deep.replace(/[［］]/g, ""));
    expect(pressRange(indentListLess, deep)).toBe(flat.replace(/[［］]/g, ""));
  });

  test("test_番号は_入れ子を_1_から_親を続きから数え直す", () => {
    expect(pressRange(indentListMore, "1. 甲\n［2. 乙\n3. 丙］\n4. 丁")).toBe(
      "1. 甲\n   1. 乙\n   2. 丙\n2. 丁",
    );
  });

  test("test_次の行の頭で終わる選択は_その行を動かさない", () => {
    expect(pressRange(indentListMore, "- 甲\n［- 乙\n］- 丙")).toBe(
      "- 甲\n  - 乙\n- 丙",
    );
  });

  test("test_離れたリストは別々に数え_間の文とコードは動かさない", () => {
    expect(
      pressRange(
        indentListMore,
        "1. 甲\n［2. 乙\n\n文\n\n```\n- 例\n```\n\n1. 丙\n2. 丁］",
      ),
    ).toBe("1. 甲\n   1. 乙\n\n文\n\n```\n- 例\n```\n\n  1. 丙\n  2. 丁");
  });

  test("test_リストの無い選択は_通常のタブに任せる", () => {
    expect(pressRange(indentListMore, "［文\n文］")).toBeNull();
    expect(pressRange(indentListLess, "［- 甲\n- 乙］")).toBeNull();
  });
});
