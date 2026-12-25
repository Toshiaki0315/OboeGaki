// 数を打つ欄（32-10）。
//
// **打っている途中の数で決めない。** 1 字打つごとに範囲へ丸めると、「18」の「1」で
// 下限の 10 に化けて、キーでは打てなかった。範囲に入っている間だけその場で効かせ、
// 外れたままなら、欄を離れたとき（か Enter）に端へ丸める。空のままなら元に戻す。

import { useState, type ComponentProps } from "react";

type NumberFieldProps = Omit<
  ComponentProps<"input">,
  "type" | "value" | "min" | "max" | "onChange" | "onBlur" | "onKeyDown"
> & {
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
};

export function NumberField({
  value,
  min,
  max,
  onChange,
  ...rest
}: NumberFieldProps) {
  /// 打ちかけの字。無ければ決まっている値を出す
  const [draft, setDraft] = useState<string | null>(null);

  function settle() {
    if (draft === null) return;
    setDraft(null);
    const typed = Number(draft);
    if (!draft.trim() || !Number.isFinite(typed)) return;
    const next = Math.min(max, Math.max(min, typed));
    if (next !== value) onChange(next);
  }

  return (
    <input
      {...rest}
      type="number"
      min={min}
      max={max}
      value={draft ?? value}
      onChange={(event) => {
        const text = event.currentTarget.value;
        setDraft(text);
        const typed = Number(text);
        if (text.trim() && typed >= min && typed <= max) onChange(typed);
      }}
      onBlur={settle}
      onKeyDown={(event) => {
        if (event.key === "Enter") settle();
      }}
    />
  );
}
