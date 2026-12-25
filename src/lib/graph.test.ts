// リンクの図（TASKS 4-9 / M-2）。起点からの深さで絞る。

import { describe, expect, test } from "vitest";
import { buildGraph, graphToMermaid } from "./graph";

const links = [
  { from: "会議メモ", to: "日報", relation: "参考文献" },
  { from: "日報", to: "予算", relation: "" },
  { from: "予算", to: "決裁", relation: "" },
  { from: "無関係", to: "別の話", relation: "" },
];

describe("buildGraph", () => {
  test("起点からの深さで絞る（**絞らないと開けない**）", () => {
    const graph = buildGraph("会議メモ", links, { depth: 1 });
    expect(graph.nodes.map((node) => node.title)).toEqual(["会議メモ", "日報"]);
  });

  test("深さを増やすと先まで辿る", () => {
    const graph = buildGraph("会議メモ", links, { depth: 2 });
    expect(graph.nodes.map((node) => node.title)).toEqual([
      "会議メモ",
      "日報",
      "予算",
    ]);
  });

  test("指されている側からも辿る（向きは残す）", () => {
    const graph = buildGraph("日報", links, { depth: 1 });
    expect(graph.nodes.map((node) => node.title).sort()).toEqual(
      ["予算", "日報", "会議メモ"].sort(),
    );
    expect(graph.edges).toContainEqual({
      from: "会議メモ",
      to: "日報",
      relation: "参考文献",
    });
  });

  test("まだ無いノートも点にする（中抜きで描く）", () => {
    // known に無い題名だけが「まだ無い」。known 自体が空のときは
    // 索引が用意できていないだけなので中抜きにしない（2026-09-04）
    const graph = buildGraph("会議メモ", links, {
      depth: 1,
      known: ["会議メモ", "予算"],
    });
    expect(graph.nodes.find((node) => node.title === "日報")?.exists).toBe(
      false,
    );
    expect(graph.nodes.find((node) => node.title === "会議メモ")?.exists).toBe(
      true,
    );
  });

  test("上限で落としたら**黙って減らさない**", () => {
    const many = Array.from({ length: 30 }, (_, index) => ({
      from: "起点",
      to: `先 ${index}`,
      relation: "",
    }));
    const graph = buildGraph("起点", many, { depth: 1, maxNodes: 10 });
    expect(graph.nodes.length).toBe(10);
    expect(graph.dropped).toBe(21); // 起点 + 30 - 10
  });

  test("繋がっていないノートは出さない", () => {
    const graph = buildGraph("会議メモ", links, { depth: 3 });
    expect(graph.nodes.map((node) => node.title)).not.toContain("無関係");
  });
});

describe("graphToMermaid", () => {
  test("続柄は矢印の名札にする", () => {
    const graph = buildGraph("会議メモ", links, { depth: 1 });
    const text = graphToMermaid(graph, ["会議メモ"]);
    expect(text).toContain("graph LR");
    expect(text).toContain('|"参考文献"|');
  });

  test("題名の記号は名札の中で壊れない", () => {
    const graph = buildGraph("a", [{ from: "a", to: 'b"c', relation: "" }], {
      depth: 1,
    });
    const text = graphToMermaid(graph, ["a"]);
    expect(text).not.toContain('"b"c"'); // 引用符がそのまま入らない
  });

  test("test_題名の正規化の違い（NFD・空白）でも辺が消えない（21-3）", () => {
    // 点の重複排除は NFC + 空白畳み込みで行うのに、Mermaid の id は生の小文字で
    // 引いていた。Finder 由来の NFD の題名を指す辺だけ黙って消えた
    const nfd = "プロジェクト".normalize("NFD");
    const graph = buildGraph("a", [{ from: "a", to: nfd, relation: "" }], {
      depth: 1,
      known: ["プロジェクト"],
    });
    const text = graphToMermaid(graph, ["a"]);
    expect(text).toMatch(/n0 --> n1|n1 --> n0/);
    // 起点も同じ鍵で引く（NFD の起点が目立たなかった。21-5）
    expect(graphToMermaid(graph, [nfd])).toMatch(/class n\d+ start/);
  });

  test("起点は目立たせる", () => {
    const graph = buildGraph("会議メモ", links, { depth: 1 });
    expect(graphToMermaid(graph, ["会議メモ"])).toContain("classDef start");
  });
});

describe("レビュー 2026-09-04 の修正", () => {
  test("test_上限で落とした点は同じ題名を二重に数えない", () => {
    // 別々の frontier ノードから同じ未追加ノートへ届くと、dropped が
    // 実際より大きく出て「N 件を省いています」が信用できなかった
    const links = [
      { from: "起点", to: "あ", relation: "" },
      { from: "起点", to: "い", relation: "" },
      { from: "あ", to: "多い", relation: "" },
      { from: "い", to: "多い", relation: "" },
    ];
    const graph = buildGraph("起点", links, { maxNodes: 3, depth: 2 });
    expect(graph.dropped).toBe(1); // 「多い」1 点だけ
  });

  test("test_knownが空のときは中抜きにしない", () => {
    // 索引の初回同期中は known が空になり得る。全点を「まだ無い」で
    // 描くのは嘘なので、分からないときは実在扱いに倒す
    const graph = buildGraph("起点", [
      { from: "起点", to: "隣", relation: "" },
    ]);
    expect(graph.nodes.every((n) => n.exists)).toBe(true);
  });

  test("test_knownはNFCと空白畳み込みで突き合わせる", () => {
    // links.target は Rust 側で正規化済み。known（一覧の題名 = ファイル名）
    // が NFD だと、実在するのに中抜きで描かれる
    const graph = buildGraph(
      "起点",
      [{ from: "起点", to: "会議がメモ", relation: "" }],
      { known: ["起点", "会議か\u3099メモ"] },
    );
    const node = graph.nodes.find((n) => n.title === "会議がメモ");
    expect(node?.exists).toBe(true);
  });
});
