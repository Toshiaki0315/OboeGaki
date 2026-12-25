// 外のアプリで描き直した画像を、ウィンドウに戻ったときに出し直す（34-17）。
// 画像は `.md` ではないので監視が拾わない（useMcpHidden と同じ構え）

import { useEffect } from "react";
import { repaintImages } from "../editor/live-preview";
import { forgetImages } from "../lib/ipc";

export function useFreshImages(): void {
  useEffect(() => {
    const refresh = () => {
      forgetImages(); // 先に捨てる。出ていない画像も、次に出るとき読み直す
      repaintImages(document);
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
}
