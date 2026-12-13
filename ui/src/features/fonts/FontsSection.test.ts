import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { UploadedFont } from "./fontFiles";
import { FontPicker, type FontPickerProps } from "./FontPicker";
import { SAMPLE_WINDOW } from "./fontSamples";
import { FontsList } from "./FontsSection";
import { currentOutcomes, type UploadedFontsStatus } from "./uploadedFonts";

function font(index: number, overrides: Partial<UploadedFont> = {}): UploadedFont {
  return {
    id: `id${index}`,
    family: `Face ${index}`,
    weight: { min: 400, max: 400 },
    style: "normal",
    format: "ttf",
    size: 1536,
    addedAt: Date.UTC(2026, 11, 9),
    fileName: `face-${index}.ttf`,
    ...overrides,
  };
}

function section(
  fonts: readonly UploadedFont[],
  status: UploadedFontsStatus = "ready",
  failed: readonly string[] = [],
): string {
  return renderToStaticMarkup(createElement(FontsList, { fonts, failed, status }));
}

describe("fonts section", () => {
  it("lists each font with its face, format, size and actions", () => {
    const html = section([
      font(1, { family: "My Mono", weight: { min: 700, max: 700 }, style: "italic" }),
    ]);
    expect(html).toContain("Fonts on this device");
    expect(html).toContain("Not synced or sent to the server.");
    expect(html).toContain("My Mono");
    expect(html).toContain("Bold 700, italic. TTF, 1.5 KB. Added");
    expect(html).toContain('aria-label="Rename My Mono"');
    expect(html).toContain('aria-label="Remove My Mono"');
    expect(html).toContain("1 of 20 used.");
    expect(html).toContain("WOFF2, TTF or OTF, up to 10 MB each.");
    // The sample draws this face: its family, weight and style.
    expect(html).toMatch(
      /font-family:&quot;My Mono&quot;, &quot;Symbols Nerd Font Mono&quot;, monospace;font-weight:700;font-style:italic/,
    );
  });

  it("draws only the first rows in their face until they show", () => {
    const fonts = Array.from({ length: SAMPLE_WINDOW + 3 }, (_, index) => font(index + 1));
    const html = section(fonts);
    const drawn = html.match(/font-family:&quot;Face \d+&quot;/g) ?? [];
    expect(drawn).toHaveLength(SAMPLE_WINDOW);
    expect(html).not.toContain(`font-family:&quot;Face ${SAMPLE_WINDOW + 1}&quot;`);
  });

  it("says when the list is full, empty, loading, broken or unavailable", () => {
    const full = section(Array.from({ length: 20 }, (_, index) => font(index + 1)));
    expect(full).toContain("20 of 20 used.");
    expect(full).toContain("Remove a font to add another.");
    expect(full).toMatch(/<button[^>]*disabled=""[^>]*>.*Add fonts/);
    expect(section([])).toContain("No fonts yet.");
    expect(section([], "loading")).toContain("Reading fonts on this device");
    expect(section([font(1)], "ready", ["id1"])).toContain("could not read the file");
    expect(section([], "unavailable")).toContain("does not let TmuxDE keep fonts");
  });
});

describe("add results", () => {
  it("drops the line of a font removed or renamed since, and keeps errors", () => {
    const kept = font(1);
    const renamed = font(2);
    const outcomes = [
      { fileName: "a.ttf", ok: true as const, font: kept },
      { fileName: "b.ttf", ok: true as const, font: renamed },
      { fileName: "c.ttf", ok: true as const, font: font(3) },
      { fileName: "d.txt", ok: false as const, reason: "Not a font file." },
    ];
    const listed = [kept, { ...renamed, family: "Other" }];
    expect(currentOutcomes(outcomes, listed).map((outcome) => outcome.fileName)).toEqual([
      "a.ttf",
      "d.txt",
    ]);
  });
});

function picker(props: Partial<FontPickerProps> = {}): string {
  return renderToStaticMarkup(
    createElement(FontPicker, {
      label: "Terminal font",
      value: "",
      surface: "terminal",
      onChange: () => {},
      ...props,
    }),
  );
}

describe("font picker", () => {
  it("names itself, or takes the name of the row around it", () => {
    const own = picker({ shown: '"Hack", monospace' });
    expect(own).toContain(">Terminal font</span>");
    expect(own).toContain(">Hack</span>");
    expect(own).toContain(">Inherited</span>");
    const inRow = picker({
      labelledBy: "row-label",
      unsetLabel: "From theme",
      describedBy: "row-hint",
    });
    expect(inRow).not.toContain(">Terminal font</span>");
    expect(inRow).toMatch(/aria-labelledby="row-label [^"]+"/);
    expect(inRow).toContain('aria-describedby="row-hint"');
    expect(inRow).toContain(">From theme</span>");
  });

  it("shows the set list and drops the unset word", () => {
    const html = picker({ value: '"Fira Code", monospace' });
    expect(html).toContain(">Fira Code</span>");
    expect(html).not.toContain("Inherited");
    expect(html).toContain('value="&quot;Fira Code&quot;, monospace"');
  });

  it("leaves the font list field without a hint while nothing is missing", () => {
    const html = picker({ value: '"Fira Code", monospace' });
    expect(html).not.toMatch(/id="[^"]*-hint"/);
    expect(html).not.toContain("aria-describedby");
  });
});
