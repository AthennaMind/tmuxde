import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Slider } from "./Slider";
import { isTranslucent, swatchColor, trackGradient } from "./swatchColor";

function render(props: Partial<Parameters<typeof Slider>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(Slider, {
      label: "Lightness",
      value: 0.42,
      min: 0,
      max: 1,
      step: 0.01,
      onValueChange: () => {},
      format: (value: number) => `${Math.round(value * 100)}%`,
      ...props,
    }),
  );
}

describe("Slider", () => {
  it("renders a labelled range input with the value in the caller's format", () => {
    const markup = render({ hint: "How light the color is." });
    expect(markup).toContain('type="range"');
    expect(markup).toContain(">Lightness</span>");
    expect(markup).toContain('aria-valuetext="42%"');
    expect(markup).toContain(">42%</span>");
    expect(markup).toContain("How light the color is.");
    expect(markup).toMatch(/aria-describedby="[^"]+"/);
    // The range input is named by the visible label.
    const labelledBy = /<input[^>]*aria-labelledby="([^"]+)"/.exec(markup)?.[1];
    expect(labelledBy).toBeTruthy();
    expect(markup).toContain(`id="${labelledBy}"`);
    expect(markup).toMatch(new RegExp(`id="${labelledBy}"[^>]*>Lightness<`));
    // A coarse pointer gets the 44px target.
    expect(markup).toContain("pointer-coarse:h-touch");
  });

  it("paints only our own hex stops on the track", () => {
    const markup = render({ track: ["#000000", "url(x)", "#ffffff80"] });
    expect(markup).toContain("linear-gradient(to right, #000000, #ffffff80)");
    expect(markup).not.toContain("url(");
    expect(markup).toContain("bg-checkerboard");
    // Without stops the track fills in the brand color.
    expect(render()).toContain("bg-brand");
  });
});

describe("swatch colors", () => {
  it("passes our hex and drops anything else", () => {
    expect(swatchColor("#AABBCC")).toBe("#aabbcc");
    expect(swatchColor("#aabbcc80")).toBe("#aabbcc80");
    for (const bad of ["red", "#abc", "var(--x)", "#aabbcc;color:red", "", null, undefined]) {
      expect(swatchColor(bad)).toBeNull();
    }
  });

  it("tells translucent hex apart", () => {
    expect(isTranslucent("#aabbcc")).toBe(false);
    expect(isTranslucent("#aabbccff")).toBe(false);
    expect(isTranslucent("#aabbcc80")).toBe(true);
  });

  it("needs two stops for a gradient", () => {
    expect(trackGradient(["#000000"])).toBeUndefined();
    expect(trackGradient(undefined)).toBeUndefined();
    expect(trackGradient(["#000000", "#ffffff"])).toBe(
      "linear-gradient(to right, #000000, #ffffff)",
    );
  });
});
