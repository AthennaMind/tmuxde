import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Disclosure } from "./Disclosure";
import { Swatch } from "./Swatch";

function disclosure(open: boolean): string {
  return renderToStaticMarkup(
    createElement(
      Disclosure,
      {
        title: "Palette",
        open,
        onOpenChange: () => {},
        badge: createElement("b", null, "2"),
        actions: createElement("button", { type: "button" }, "Fix all"),
        id: "palette",
      },
      createElement("p", null, "Swatches"),
    ),
  );
}

describe("Disclosure", () => {
  it("is a heading with one button that tells its state", () => {
    const open = disclosure(true);
    expect(open).toContain('id="palette"');
    expect(open).toMatch(/<h3[^>]*><button[^>]*aria-expanded="true"/);
    expect(open).toContain("<b>2</b></button></h3>");
    expect(open).toContain("Swatches");
    // Actions sit outside the button, since a button may not hold another.
    expect(open).toMatch(/<\/h3><div[^>]*><button type="button">Fix all<\/button>/);
  });

  it("renders nothing inside while closed", () => {
    const closed = disclosure(false);
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain("Swatches");
  });
});

describe("Swatch", () => {
  it("is a pressed button with a name when it picks", () => {
    const markup = renderToStaticMarkup(
      createElement(
        Swatch,
        {
          color: "#112233",
          label: "accent",
          selected: true,
          size: "tile",
          textColor: "#ffffff",
          onClick: () => {},
        },
        "accent",
      ),
    );
    expect(markup).toContain('aria-label="accent"');
    expect(markup).toContain('aria-pressed="true"');
    expect(markup).toContain("background-color:#112233");
    expect(markup).toContain("color:#ffffff");
  });

  it("draws an empty dashed box for text that is not our hex", () => {
    const markup = renderToStaticMarkup(
      createElement(Swatch, { color: "red;background:url(x)", label: "Bad" }),
    );
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain("border-dashed");
    expect(markup).not.toContain("url(");
    expect(markup).not.toContain("background-color");
  });

  it("shows the whole text of a tile as a tooltip", () => {
    const tile = (onClick?: () => void) =>
      renderToStaticMarkup(
        createElement(
          Swatch,
          { color: "#112233", label: "$lineStrong", title: "$lineStrong", size: "tile", onClick },
          "lineStrong",
        ),
      );
    expect(tile(() => {})).toContain('aria-label="$lineStrong" title="$lineStrong"');
    expect(tile()).toContain('title="$lineStrong"');
  });

  it("leaves a tile's width to the caller", () => {
    const markup = renderToStaticMarkup(
      createElement(Swatch, { color: "#112233", label: "accent", size: "tile", className: "w-24" }),
    );
    expect(markup).toContain("w-24");
    expect(markup).not.toContain("w-full");
  });

  it("shows alpha over a checkerboard", () => {
    const markup = renderToStaticMarkup(
      createElement(Swatch, { color: "#11223380", label: "Line" }),
    );
    expect(markup).toContain("bg-checkerboard");
  });
});
