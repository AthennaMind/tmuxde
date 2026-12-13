import { parseColor, toHex, type Oklch } from "@/shared/color";

/**
 * What a ColorField shows for its text, without React. The swatch and the
 * native picker read only our own hex output, never the typed text, so no
 * user string reaches CSS.
 */
export interface ColorFieldView {
  /** The field holds a value of its own. Unset shows the inherited value. */
  set: boolean;
  /** The text is empty or parses as a color. */
  valid: boolean;
  /** `#rrggbb`, or `#rrggbbaa` when not opaque. Null when nothing parses. */
  swatch: string | null;
  /** `#rrggbb` for `<input type="color">`, which takes nothing else. */
  picker: string;
}

const PICKER_FALLBACK = "#000000";

/** The color on show: the field's own, else the inherited one while unset. */
function shownColor(value: string, inherited: string | undefined): Oklch | null {
  const text = value.trim();
  if (text) return parseColor(text);
  return inherited ? parseColor(inherited) : null;
}

export function colorFieldView(value: string, inherited?: string): ColorFieldView {
  const set = value.trim() !== "";
  const color = shownColor(value, inherited);
  return {
    set,
    valid: !set || color !== null,
    swatch: color ? toHex(color, color.alpha < 1) : null,
    picker: color ? toHex(color) : PICKER_FALLBACK,
  };
}

/**
 * The text for a color from the native picker. The picker knows no alpha,
 * so a translucent color keeps its alpha. Null for a value the picker
 * should never send.
 */
export function colorFromPicker(picked: string, value: string, inherited?: string): string | null {
  const color = parseColor(picked);
  if (!color) return null;
  const alpha = shownColor(value, inherited)?.alpha ?? 1;
  return alpha < 1 ? toHex({ ...color, alpha }, true) : toHex(color);
}
