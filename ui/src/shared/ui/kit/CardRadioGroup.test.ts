import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CardRadioGroup } from "./CardRadioGroup";

function render(value: string | undefined): string {
  return renderToStaticMarkup(
    createElement(CardRadioGroup<string>, {
      name: "palette",
      "aria-labelledby": "label",
      value,
      onChange: () => {},
      options: [
        { value: "one", label: "One", preview: createElement("b", null, "preview one") },
        {
          value: "two",
          label: "Two",
          preview: createElement("b", null, "preview two"),
          badges: createElement("i", null, "Yours"),
          actions: createElement("button", { type: "button" }, "Edit"),
        },
      ],
    }),
  );
}

describe("CardRadioGroup", () => {
  it("renders native radios that share a name, with the chosen one checked", () => {
    const markup = render("two");
    expect(markup).toContain('role="radiogroup" aria-labelledby="label"');
    const radios = [...markup.matchAll(/<input [^>]*>/g)].map((match) => match[0]);
    expect(radios).toHaveLength(2);
    for (const radio of radios) {
      expect(radio).toContain('type="radio"');
      expect(radio).toContain('name="palette"');
    }
    expect(radios.filter((radio) => radio.includes('checked=""'))).toEqual([
      expect.stringContaining('value="two"'),
    ]);
  });

  it("hides previews and keeps actions outside the radio's label", () => {
    const markup = render(undefined);
    expect(markup).not.toContain('checked=""');
    expect(markup).toContain('<div aria-hidden="true"><b>preview one</b></div>');
    const labels = markup.match(/<label[\s\S]*?<\/label>/g) ?? [];
    expect(labels).toHaveLength(2);
    expect(labels[1]).toContain("Yours");
    expect(labels.join("")).not.toContain("Edit");
    expect(markup).toContain(">Edit</button>");
  });
});
