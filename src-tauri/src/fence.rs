// コードの囲み（``` / ~~~）の中かどうかを、行を上から順に渡して答える（31-5）。
//
// やること・タグ・リンク・置換・題の走査が、行頭の ``` を数えるだけの粗い規則を各自で
// 持っていた。`- ```js` のようにリスト項目の頭で始めると開きを見落とし、閉じを開きと
// 取り違えて、**以降が全部コード扱い**になった（一覧から漏れ、改名のリンクの書き換え
// からも漏れる）。
//
// 規則は TS の `src/markdown/fence.ts` と同じ。共有の見本 fixtures/fence-cases.json が
// 両側を見張り、見本は画面のパーサとも突き合わせてある。

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FenceLine {
    /// 囲みの外
    Text,
    /// 囲みの開きか閉じの行
    Fence,
    /// 囲みの中
    Code,
}

struct Open {
    mark: char,
    length: usize,
    /// 囲みが入っている引用の深さ。引用が終わったら囲みも終わる
    quotes: usize,
    /// リスト項目の頭で開いたときの中身の桁。字下げがここより戻ったら終わる（0 は項目の外）
    content: usize,
}

#[derive(Default)]
pub struct Fences {
    open: Option<Open>,
}

impl Fences {
    pub fn new() -> Self {
        Self::default()
    }

    /// 次の行を渡す（行末の改行は付いていてもよい）
    pub fn step(&mut self, line: &str) -> FenceLine {
        let line = line.trim_end_matches(['\n', '\r']);
        if let Some(open) = self.open.take() {
            let (depth, rest) = strip_quotes(line, open.quotes);
            let left = depth < open.quotes
                || (open.content > 0
                    && !rest.trim().is_empty()
                    && indent_width(rest) < open.content);
            if !left {
                if closes(&open, rest) {
                    return FenceLine::Fence;
                }
                self.open = Some(open);
                return FenceLine::Code;
            }
        }
        self.open = opening_of(line);
        if self.open.is_some() {
            FenceLine::Fence
        } else {
            FenceLine::Text
        }
    }

    /// 次の行が囲みの外か
    pub fn is_text(&mut self, line: &str) -> bool {
        self.step(line) == FenceLine::Text
    }
}

/// 閉じは**同じ字で同じ長さ以上**、後ろは空白だけ
fn closes(open: &Open, rest: &str) -> bool {
    fence_run(rest.trim_start()).is_some_and(|(mark, length, info)| {
        mark == open.mark && length >= open.length && info.trim().is_empty()
    })
}

/// その行が囲みの開きなら、その姿。引用の `>` とリストの印は外して見る
fn opening_of(line: &str) -> Option<Open> {
    let (quotes, mut rest) = strip_quotes(line, usize::MAX);
    let mut content = 0;
    loop {
        let trimmed = rest.trim_start();
        let Some(mark) = list_mark_len(trimmed) else {
            break;
        };
        content += indent_width(rest) + mark;
        rest = &trimmed[mark..];
    }
    let (mark, length, info) = fence_run(rest.trim_start())?;
    // バッククォートの囲みの説明にバッククォートは書けない（```` ```x``` ```` は 1 行のコード）
    if mark == '`' && info.contains('`') {
        return None;
    }
    Some(Open {
        mark,
        length,
        quotes,
        content,
    })
}

/// リストの印（`- ` `* ` `+ ` `1. ` `12) `）の長さ（バイト。ASCII だけ）
fn list_mark_len(text: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let after = match bytes.first()? {
        b'-' | b'*' | b'+' => 1,
        _ => {
            let digits = bytes.iter().take_while(|b| b.is_ascii_digit()).count();
            if digits == 0 || digits > 9 || !matches!(bytes.get(digits), Some(b'.' | b')')) {
                return None;
            }
            digits + 1
        }
    };
    matches!(bytes.get(after), Some(b' ' | b'\t')).then_some(after + 1)
}

/// 囲みの印（字・本数・後ろの説明）。3 本未満は None
fn fence_run(text: &str) -> Option<(char, usize, &str)> {
    let mark = text.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let length = text.chars().take_while(|c| *c == mark).count();
    (length >= 3).then(|| (mark, length, &text[length..]))
}

/// 行頭の引用の印を limit 個まで外す
fn strip_quotes(line: &str, limit: usize) -> (usize, &str) {
    let mut rest = line;
    let mut depth = 0;
    while depth < limit {
        let Some(inner) = rest.trim_start_matches([' ', '\t']).strip_prefix('>') else {
            break;
        };
        rest = inner.strip_prefix(' ').unwrap_or(inner);
        depth += 1;
    }
    (depth, rest)
}

/// 行頭の空白の幅（タブは 4 桁）
fn indent_width(text: &str) -> usize {
    text.chars()
        .map_while(|c| match c {
            ' ' => Some(1),
            '\t' => Some(4),
            _ => None,
        })
        .sum()
}

#[cfg(test)]
#[allow(non_snake_case)]
mod tests {
    use super::*;

    #[test]
    fn test_共有の見本と同じ答え() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/fence-cases.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let mut fences = Fences::new();
            let seen: Vec<bool> = case["text"]
                .as_str()
                .unwrap()
                .split('\n')
                .map(|line| fences.step(line) != FenceLine::Text)
                .collect();
            let want: Vec<bool> = case["code"]
                .as_array()
                .unwrap()
                .iter()
                .map(|on| on.as_bool().unwrap())
                .collect();
            assert_eq!(seen, want, "{}", case["name"]);
        }
    }

    /// 走査するところが全部この規則を使っている（リスト項目の頭の囲みの後ろを見失わない）
    #[test]
    fn test_リスト項目の頭の囲みの後ろも読む() {
        let text = "- ```js\n  npm test\n  ```\n\n- [ ] 本物 #仕事\n[[会議]] 旧い\n";
        assert_eq!(crate::tasks::extract_tasks(text).len(), 1);
        assert_eq!(crate::tags::extract_tags(text), ["仕事"]);
        assert_eq!(crate::wikilink::links(text), ["会議"]);
        assert!(crate::wikilink::rewrite_wikilinks(text, "会議", "定例").is_some());
        assert!(crate::text_rewrite::rename_tag(text, "仕事", "業務").is_some());
        assert!(
            crate::text_rewrite::replace_outside_code(text, "旧い", "新しい", true, false)
                .is_some()
        );
        assert_eq!(
            crate::vault::with_title("- ```\n  x\n  ```\n\n# 旧\n", "新"),
            "- ```\n  x\n  ```\n\n# 新\n"
        );
    }
}
