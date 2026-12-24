import { describe, expect, test } from "vitest";
import { heldBackText, leaveQuestion, UnsavedError } from "./unsaved";

describe("保存できていない字があるときの文言（32-1）", () => {
  test("test_見送った操作を言う_無ければ見送ったことだけ", () => {
    expect(heldBackText("書き出し")).toBe(
      "保存できていない字があるので、書き出しを見送りました",
    );
    expect(heldBackText()).toBe("保存できていない字があるので、見送りました");
  });

  test("test_投げたものを文字にすると_知らせの文だけになる", () => {
    expect(String(new UnsavedError())).toBe(heldBackText());
  });

  test("test_退避できたかで_字の行き先を言い分ける", () => {
    expect(leaveQuestion("a", true)).toContain("別のノートとして戻せます");
    expect(leaveQuestion("a", false)).toContain("消えます");
  });
});
