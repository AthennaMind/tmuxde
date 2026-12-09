import { describe, expect, it } from "vitest";
import { FONT_FAMILIES_MAX, parseFontFamily } from "./fontFamily";

function css(text: string): string {
  const result = parseFontFamily(text);
  if (!result.ok) throw new Error(result.reason);
  return result.value.css;
}

describe("parseFontFamily", () => {
  it("quotes every name and keeps generic families bare", () => {
    expect(css('"Cascadia Code", monospace')).toBe('"Cascadia Code", monospace');
    expect(css("'IBM Plex Sans' ,  sans-serif")).toBe('"IBM Plex Sans", sans-serif');
    expect(css("Fira   Code, ui-monospace, SFMono-Regular, MONOSPACE")).toBe(
      '"Fira Code", ui-monospace, "SFMono-Regular", monospace',
    );
    expect(css('"Noto Sans CJK JP", "ヒラギノ角ゴ ProN", system-ui')).toBe(
      '"Noto Sans CJK JP", "ヒラギノ角ゴ ProN", system-ui',
    );
  });

  it("lists the family names", () => {
    const result = parseFontFamily('"JetBrains Mono", Menlo, monospace');
    expect(result.ok && result.value.families).toEqual(["JetBrains Mono", "Menlo", "monospace"]);
  });

  it.each([
    ['url("https://example.com/f.woff2")'],
    ["local(Arial)"],
    ['"Fira Code"; color: red'],
    ['"Fira Code"} body { display: none'],
    ['"Fira\\" Code"'],
    ['"Fira /* x */ Code"'],
    ["var(--font-mono)"],
    ["expression(alert(1))"],
    ['"Fira Code'],
    ['"Fira Code", , monospace'],
    [""],
    ['"<script>"'],
    ["@import x"],
    ["Fira:Code"],
    ['"' + "a".repeat(70) + '"'],
    [Array.from({ length: FONT_FAMILIES_MAX + 1 }, (_, i) => `Font${i}`).join(", ")],
    ["x".repeat(300)],
  ])("rejects %s", (text) => {
    expect(parseFontFamily(text).ok).toBe(false);
  });

  it("rejects anything but text", () => {
    expect(parseFontFamily(12).ok).toBe(false);
    expect(parseFontFamily(null).ok).toBe(false);
  });
});
