// 書き出しの強調と取り消し線が、画面と同じ規則で対になるか（33-2 / ADR-0072）。

import { describe, expect, test } from "vitest";
import { syntaxTree } from "@codemirror/language";
import { stateOf } from "../editor/test-utils";
import { renderBody } from "./export-html";

const NONE = new Map<string, string>();
const html = (text: string) => renderBody(text, NONE, NONE, NONE).trim();

describe("書き出しの強調（33-2）", () => {
  test.each([
    ["**「強調」**です", "<p><strong>「強調」</strong>です</p>"],
    ["**強調。**です", "<p><strong>強調。</strong>です</p>"],
    ["これは**「重要」**な点", "<p>これは<strong>「重要」</strong>な点</p>"],
    ["**`code`**で", "<p><strong><code>code</code></strong>で</p>"],
    ["*（注）*を見る", "<p><em>（注）</em>を見る</p>"],
    ["***「両方」***です", "<p><em><strong>「両方」</strong></em>です</p>"],
    ["~~「消す」~~です", "<p><s>「消す」</s>です</p>"],
  ])("test_日本語の約物に接していても効く: %s", (text, expected) => {
    expect(html(text)).toBe(expected);
  });

  test.each([
    ["snake_case_name", "<p>snake_case_name</p>"],
    ["2 * 3 * 4", "<p>2 * 3 * 4</p>"],
    ["\\*\\*字のまま\\*\\*", "<p>**字のまま**</p>"],
    ["****四つ****", "<p>****四つ****</p>"],
    ["**長さが違う*", "<p>**長さが違う*</p>"],
    ["~一つ~ と ~~~三つ~~~", "<p>~一つ~ と ~~~三つ~~~</p>"],
    ["**閉じが無い", "<p>**閉じが無い</p>"],
  ])("test_対にしないものは字のまま: %s", (text, expected) => {
    expect(html(text)).toBe(expected);
  });

  test("test_リンクの字と表のセルの中でも効く", () => {
    expect(html("[**「題」**の話](https://example.com)")).toBe(
      '<p><a href="https://example.com"><strong>「題」</strong>の話</a></p>',
    );
    expect(html("| a |\n| --- |\n| **「値」**です |")).toContain(
      "<td><strong>「値」</strong>です</td>",
    );
  });

  test("test_入れ子と交差は_画面と同じ組になる", () => {
    // 画面（Lezer）の対と、書き出しの対を突き合わせる
    const TAGS: Record<string, string> = {
      StrongEmphasis: "strong",
      Emphasis: "em",
      Strikethrough: "s",
      Highlight: "mark",
    };
    for (const text of [
      "**太字の*「斜体」*です**。",
      "*a **b* c** d",
      "**a ~~b** c~~ d",
      "~~「a」**「b」**~~c",
      "*a*b*c*",
      "**a** b **c",
      "a**b *c** d*",
      "_a **「b」**c_ d",
      "::印が\n行をまたぐ::。",
      "**::a** b:: c",
      "::「a」:: と std::vector::size と :::三つ:::",
      "12:30 から ::13:30:: まで",
    ]) {
      const shown: string[] = [];
      syntaxTree(stateOf(text)).iterate({
        enter: (node) => {
          const tag = TAGS[node.name];
          if (tag) {
            const inner = text.slice(node.from, node.to).replace(/[*~_:]/g, "");
            shown.push(`${tag}:${inner}`);
          }
        },
      });
      const written = [
        ...html(text).matchAll(/<(strong|em|s|mark)>(?=(.*?)<\/\1>)/gs),
      ].map((m) => `${m[1]}:${m[2].replace(/<[^>]*>|[*~_:]/g, "")}`);
      expect(written, text).toEqual(shown);
    }
  });
});
