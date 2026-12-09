import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ColorField } from "./ColorField";
import { colorFieldView, colorFromPicker } from "./colorFieldValue";

describe("colorFieldView", () => {
  it("shows the inherited value while unset", () => {
    expect(colorFieldView("", "#112233")).toEqual({
      set: false,
      valid: true,
      swatch: "#112233",
      picker: "#112233",
    });
  });

  it("shows its own value in our hex form", () => {
    expect(colorFieldView(" #ABC ", "#112233")).toEqual({
      set: true,
      valid: true,
      swatch: "#aabbcc",
      picker: "#aabbcc",
    });
    expect(colorFieldView("rgb(255 0 0 / 50%)").swatch).toBe("#ff000080");
    expect(colorFieldView("rgb(255 0 0 / 50%)").picker).toBe("#ff0000");
  });

  it("marks text that is not a color and never passes it on", () => {
    const view = colorFieldView("url(x)", "#112233");
    expect(view).toEqual({ set: true, valid: false, swatch: null, picker: "#000000" });
  });
});

describe("colorFromPicker", () => {
  it("takes the picked hex", () => {
    expect(colorFromPicker("#A0B0C0", "oklch(0.5 0.1 200)")).toBe("#a0b0c0");
  });

  it("keeps the alpha of the color on show", () => {
    expect(colorFromPicker("#ff0000", "#00ff0080")).toBe("#ff000080");
    expect(colorFromPicker("#ff0000", "", "#0000ff40")).toBe("#ff000040");
  });

  it("ignores a value the picker should never send", () => {
    expect(colorFromPicker("red;}", "")).toBeNull();
  });
});

describe("ColorField", () => {
  function render(props: Partial<Parameters<typeof ColorField>[0]> = {}): string {
    return renderToStaticMarkup(
      createElement(ColorField, {
        id: "panel",
        label: "Panel",
        value: "",
        inherited: "#112233",
        onChange: () => {},
        ...props,
      }),
    );
  }

  it("wires the label to the text field and the picker", () => {
    const markup = render({ hint: "Cards and panels." });
    expect(markup).toContain('<label id="panel-label" for="panel"');
    expect(markup).toContain('placeholder="#112233"');
    expect(markup).toContain('aria-labelledby="panel-label panel-picker"');
    expect(markup).toContain('type="color"');
    expect(markup).toContain('value="#112233"');
    expect(markup.match(/aria-describedby="panel-hint"/g)).toHaveLength(2);
  });

  it("hides reset while unset and shows it once set", () => {
    const unset = render({ onReset: () => {}, resetLabel: "Reset Panel" });
    expect(unset).toContain('aria-label="Reset Panel"');
    expect(unset).toContain("invisible");
    const set = render({ value: "#445566", onReset: () => {}, resetLabel: "Reset Panel" });
    expect(set).not.toContain("invisible");
    expect(set).toContain("background-color:#445566");
  });

  it("marks a bad value invalid and reads the error", () => {
    const markup = render({ value: "nope", error: "Not a color." });
    expect(markup).toContain('aria-invalid="true"');
    expect(markup).toContain('aria-describedby="panel-error"');
    expect(markup).toContain('role="alert"');
    // The swatch gets no inline color. The text field class names a
    // background-color transition, so match the style attribute only.
    expect(markup).not.toMatch(/style="[^"]*background-color/);
  });
});
