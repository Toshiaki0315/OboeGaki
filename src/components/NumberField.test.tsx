// @vitest-environment jsdom
// 数を打つ欄（32-10）。打っている途中の数で丸めない。

import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";
import { NumberField } from "./NumberField";

function setup(initial = 16) {
  const onChange = vi.fn();
  function Host() {
    const [value, setValue] = useState(initial);
    return (
      <NumberField
        aria-label="大きさ"
        min={10}
        max={40}
        value={value}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
      />
    );
  }
  render(<Host />);
  const field = screen.getByLabelText("大きさ") as HTMLInputElement;
  const type = (value: string) =>
    fireEvent.change(field, { target: { value } });
  return { field, type, onChange };
}

describe("NumberField", () => {
  test("test_1_字ずつ打てる（「1」で下限に丸まらない）", () => {
    const { field, type, onChange } = setup();
    type("");
    type("1");
    expect(field.value).toBe("1");
    expect(onChange).not.toHaveBeenCalled(); // 範囲の外では決めない
    type("18");
    expect(field.value).toBe("18");
    expect(onChange).toHaveBeenCalledExactlyOnceWith(18);
  });

  test("test_範囲の外のまま離れたら_端に丸める", () => {
    const { field, type, onChange } = setup();
    type("99");
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.blur(field);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(40);
    expect(field.value).toBe("40");
  });

  test("test_Enter_でも決まる", () => {
    const { field, type, onChange } = setup();
    type("3");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onChange).toHaveBeenCalledExactlyOnceWith(10);
    expect(field.value).toBe("10");
  });

  test("test_空のまま離れたら_元の値に戻す", () => {
    const { field, type, onChange } = setup();
    type("");
    fireEvent.blur(field);
    expect(field.value).toBe("16");
    expect(onChange).not.toHaveBeenCalled();
  });
});
