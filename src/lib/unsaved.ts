// 保存できていない字があるとき（ディスクがいっぱい・権限・競合の答え待ち）の文言（32-1）。
// 以前は書き切りに失敗しても切り替え・改名・書き出しが先へ進み、打った字が消えた

/// 見送ったことの知らせ。`what` は見送った操作（「書き出し」「改名」）
export function heldBackText(what = ""): string {
  return `保存できていない字があるので、${what ? `${what}を` : ""}見送りました`;
}

/// ノートを動かす・書き換える前に見送ったときに投げる。呼び手は `String(error)` で
/// 知らせるので、文だけが出るようにする（既定は `Error: …` と頭に付く）
export class UnsavedError extends Error {
  constructor() {
    super(heldBackText());
  }
  override toString(): string {
    return this.message;
  }
}

/// そのまま続けてよいかの問い。`kept` は、書けない字を退避に残せたか（施錠ノートは
/// 平文を残さない決まりなので残せない。ADR-0062）
export function leaveQuestion(name: string, kept: boolean): string {
  const fate = kept
    ? "続けると、その字はこのノートには残りません。退避してあるので、次にこの保管フォルダを開いたときに別のノートとして戻せます。"
    : "退避もできないので、続けるとその字は消えます。";
  return `「${name}」に、保存できていない字があります。\n${fate}\n続けますか？`;
}

/// 終える前の問い。退避できていれば聞かずに終える（次の起動で戻せる）ので、
/// 退避もできないときだけ出る
export function quitQuestion(name: string): string {
  return `「${name}」に、保存できていない字があります。\n退避もできないので、終了するとその字は消えます。\n終了しますか？`;
}
