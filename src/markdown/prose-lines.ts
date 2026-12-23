// front matter とコードフェンスの外の行（19-3）。埋め込みの収集・最初の見出し・
// 文体の検査が各自で ``` のトグルと `---` の読み飛ばしを書いていた（3 か所）。
// front matter の判定は front-matter.ts と同じ（閉じていない `---` は本文）。
// 囲みの見分け方は fence.ts（Rust と共通の規則。31-5）

import { fenceTracker } from "./fence";
import { frontMatterRange } from "./front-matter";

export function proseLines(text: string): { offset: number; line: string }[] {
  const found: { offset: number; line: string }[] = [];
  const bodyStart = frontMatterRange(text)?.bodyStart ?? 0;
  let offset = 0;
  const step = fenceTracker();
  for (const line of text.split("\n")) {
    const start = offset;
    offset += line.length + 1;
    if (start < bodyStart) continue;
    if (step(line) !== "text") continue;
    found.push({ offset: start, line });
  }
  return found;
}
