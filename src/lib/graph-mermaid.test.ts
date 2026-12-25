// @vitest-environment jsdom
// リンクの図の文を、本物の Mermaid が読めるか（34-9）。Mermaid は名札の掃除に DOM を
// 使うので、graph.test.ts とは分ける

import { describe, expect, test } from "vitest";
import mermaid from "mermaid";
import { buildGraph, graphToMermaid } from "./graph";

describe("リンクの図の文", () => {
  test.each(["参考(旧)", "a{b}", "<甲>", "x --> y", "end", "1. 甲;", "例/注"])(
    "test_続柄が_%s_でも読める",
    async (relation) => {
      const links = [{ from: "a", to: "b(c)", relation }];
      const text = graphToMermaid(buildGraph("a", links, { depth: 1 }), ["a"]);
      await expect(mermaid.parse(text)).resolves.toBeTruthy();
    },
  );
});
