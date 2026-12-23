// HTML の逃がし。属性値にも置くので `"` `'` まで落とす（`alt` や `class` を
// 突き破らせない）。export-html と export-code が同文で 2 つ持っていた（17-6）

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/// escapeHtml の逆。属性から字面を取り出して名前として引くとき用。`&amp;` は最後 —
/// 先に戻すと、字として書かれた `&amp;lt;` が `<` になる
export function unescapeHtml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}
