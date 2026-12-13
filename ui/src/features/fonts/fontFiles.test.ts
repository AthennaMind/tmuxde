import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { FONT_CATALOG } from "@/shared/fontCatalog";
import {
  FONT_HEAD_BYTES,
  UPLOADED_FONTS_MAX,
  UPLOADED_FONT_MAX_BYTES,
  checkFamilyName,
  checkFontFile,
  checkUploadName,
  defaultFamily,
  faceLabel,
  fontSignature,
  nameFacts,
  readFvarWeight,
  readOs2,
  readTableFacts,
  resolveFace,
  sfntTables,
  weightDescriptor,
  woff2Tags,
  type FaceKey,
} from "./fontFiles";
import { fvarTable, os2Table, sfntFont, staticFont, woff2Head } from "./testFontBytes";

const FONTS_DIR = fileURLToPath(new URL("../../../public/fonts", import.meta.url));

function bytes(...values: number[]): Uint8Array {
  return new Uint8Array(values);
}

function ascii(text: string): Uint8Array {
  return new Uint8Array(Array.from(text, (char) => char.charCodeAt(0)));
}

function reader(file: Uint8Array) {
  return (offset: number, length: number) => Promise.resolve(file.slice(offset, offset + length));
}

describe("file signature", () => {
  it("reads the four formats by their magic bytes", () => {
    expect(fontSignature(ascii("wOF2...."))).toBe("woff2");
    expect(fontSignature(bytes(0, 1, 0, 0, 0, 9))).toBe("ttf");
    expect(fontSignature(ascii("true"))).toBe("ttf");
    expect(fontSignature(ascii("OTTO"))).toBe("otf");
  });

  it("names WOFF 1 and collections, and nothing else", () => {
    expect(fontSignature(ascii("wOFF"))).toBe("woff");
    expect(fontSignature(ascii("ttcf"))).toBe("collection");
    expect(fontSignature(ascii("\u0089PNG"))).toBeNull();
    expect(fontSignature(bytes(0, 1, 0))).toBeNull();
    expect(fontSignature(bytes())).toBeNull();
  });
});

describe("file checks", () => {
  const ttf = staticFont();

  it("takes a font within the limits", () => {
    expect(checkFontFile({ size: ttf.length }, ttf, 0)).toEqual({ ok: true, value: "ttf" });
    expect(checkFontFile({ size: UPLOADED_FONT_MAX_BYTES }, ascii("wOF2"), 19)).toEqual({
      ok: true,
      value: "woff2",
    });
    expect(checkFontFile({ size: 10 }, ascii("OTTO"), 0)).toEqual({ ok: true, value: "otf" });
  });

  it("refuses the 21st font, before it reads anything else", () => {
    const check = checkFontFile({ size: 0 }, bytes(), UPLOADED_FONTS_MAX);
    expect(check).toEqual({
      ok: false,
      reason: "This device keeps at most 20 fonts. Remove one first.",
    });
  });

  it("refuses an empty file and one over 10 MB", () => {
    expect(checkFontFile({ size: 0 }, ttf, 0)).toEqual({ ok: false, reason: "The file is empty." });
    expect(checkFontFile({ size: UPLOADED_FONT_MAX_BYTES + 1 }, ttf, 0)).toEqual({
      ok: false,
      reason: "The file is larger than 10 MB.",
    });
  });

  it("says why other files are refused", () => {
    const reason = (head: Uint8Array) => {
      const check = checkFontFile({ size: 100 }, head, 0);
      return check.ok ? null : check.reason;
    };
    expect(reason(ascii("wOFF"))).toMatch(/WOFF 1/);
    expect(reason(ascii("ttcf"))).toMatch(/collections/);
    expect(reason(ascii("<svg"))).toBe("Not a font file. Use WOFF2, TTF or OTF.");
    // The name does not matter, only the bytes.
    expect(reason(ascii("PK\u0003\u0004"))).toBe("Not a font file. Use WOFF2, TTF or OTF.");
  });
});

describe("tables", () => {
  it("reads the weight class and italic bit of OS/2", () => {
    expect(readOs2(os2Table(700, true))).toEqual({ weight: 700, italic: true });
    expect(readOs2(os2Table(300))).toEqual({ weight: 300, italic: false });
    // Out of range weight classes read as Regular.
    expect(readOs2(os2Table(0))).toEqual({ weight: 400, italic: false });
    expect(readOs2(new Uint8Array(20))).toBeNull();
  });

  it("reads the wght axis of fvar, clamped and rounded", () => {
    expect(
      readFvarWeight(
        fvarTable([
          ["opsz", 14, 14, 32],
          ["wght", 100, 400, 900],
        ]),
      ),
    ).toEqual({ min: 100, max: 900 });
    expect(readFvarWeight(fvarTable([["wght", 0.5, 400, 1200.4]]))).toEqual({ min: 1, max: 1000 });
    expect(readFvarWeight(fvarTable([["wdth", 75, 100, 125]]))).toBeNull();
    expect(readFvarWeight(new Uint8Array(8))).toBeNull();
  });

  it("lists sfnt tables and drops records past the file", () => {
    const font = sfntFont({ "OS/2": os2Table(400), fvar: fvarTable([["wght", 200, 400, 800]]) });
    expect(sfntTables(font, font.length).map((table) => table.tag)).toEqual(["OS/2", "fvar"]);
    expect(sfntTables(font, 150).map((table) => table.tag)).toEqual(["OS/2"]);
    expect(sfntTables(bytes(0, 1, 0, 0), 4)).toEqual([]);
  });

  it("reads face facts from OS/2 and fvar", async () => {
    const variable = sfntFont({
      "OS/2": os2Table(400),
      fvar: fvarTable([["wght", 200, 400, 800]]),
    });
    expect(await readTableFacts(variable, "ttf", variable.length, reader(variable))).toEqual({
      variable: true,
      weightRange: { min: 200, max: 800 },
      weight: 400,
      italic: false,
    });
    const bold = sfntFont({ "OS/2": os2Table(700, true) }, "otf");
    expect(await readTableFacts(bold, "otf", bold.length, reader(bold))).toEqual({
      variable: false,
      weight: 700,
      italic: true,
    });
  });

  it("reads WOFF2 table tags, known and spelled out", () => {
    // cmap, glyf with the null transform, fvar.
    expect(woff2Tags(woff2Head([0, 10, 47]))).toEqual(["cmap", "glyf", "fvar"]);
    const spelled = new Uint8Array(woff2Head([]).length + 8);
    spelled.set(woff2Head([]));
    new DataView(spelled.buffer).setUint16(12, 1);
    spelled.set(bytes(63, ...ascii("Zzzz"), 7), 48);
    expect(woff2Tags(spelled)).toEqual(["Zzzz"]);
  });

  it("stops at a malformed WOFF2 entry", () => {
    const head = woff2Head([0, 1]);
    // A leading zero byte in the length of the second entry.
    head[51] = 0x80;
    expect(woff2Tags(head)).toEqual(["cmap"]);
    expect(woff2Tags(ascii("wOF2"))).toEqual([]);
  });

  it("finds fvar in every variable bundled file, and not in static ones", () => {
    const head = (file: string) =>
      new Uint8Array(readFileSync(path.join(FONTS_DIR, file)).subarray(0, FONT_HEAD_BYTES));
    for (const font of FONT_CATALOG) {
      for (const file of font.files) {
        expect(fontSignature(head(file)), file).toBe("woff2");
        const tags = woff2Tags(head(file));
        expect(tags, file).toContain("cmap");
        if (font.variable) expect(tags, file).toContain("fvar");
      }
    }
    for (const file of ["hack-400-v3.003.woff2", "ibm-plex-mono-400.woff2"]) {
      expect(woff2Tags(head(file)), file).not.toContain("fvar");
    }
  });
});

describe("names from files", () => {
  it("takes trailing style words as the weight and style", () => {
    expect(nameFacts("JetBrainsMono-BoldItalic.ttf")).toEqual({
      family: "JetBrainsMono",
      weight: 700,
      italic: true,
    });
    expect(nameFacts("IosevkaTerm-ExtraLightItalic.woff2")).toEqual({
      family: "IosevkaTerm",
      weight: 200,
      italic: true,
    });
    expect(nameFacts("My_Font-Regular.otf")).toEqual({ family: "My Font", weight: 400 });
    expect(nameFacts("Some Font Semibold.otf")).toEqual({ family: "Some Font", weight: 600 });
  });

  it("drops variable font axes", () => {
    expect(nameFacts("Inter-VariableFont_opsz,wght.ttf").family).toBe("Inter");
    expect(nameFacts("Inter[wght].woff2").family).toBe("Inter");
    expect(nameFacts("Recursive-VF.woff2").family).toBe("Recursive");
  });

  it("keeps a lone style word and cleans other marks", () => {
    expect(nameFacts("Bold.ttf")).toEqual({ family: "Bold" });
    expect(nameFacts("font (1).ttf").family).toBe("font 1");
    expect(nameFacts("!!!.ttf").family).toBe("");
    expect(nameFacts(`${"x".repeat(80)}.ttf`).family).toHaveLength(64);
  });
});

describe("faces", () => {
  it("prefers the wght range, then OS/2, then the file name", () => {
    expect(
      resolveFace({ variable: true, weightRange: { min: 100, max: 900 } }, { family: "A" }),
    ).toEqual({ weight: { min: 100, max: 900 }, style: "normal" });
    // WOFF2 hides the range, so a variable font covers 100 to 900.
    expect(resolveFace({ variable: true }, { family: "A", weight: 700 })).toEqual({
      weight: { min: 100, max: 900 },
      style: "normal",
    });
    expect(resolveFace({ variable: false }, { family: "A", weight: 700, italic: true })).toEqual({
      weight: { min: 700, max: 700 },
      style: "italic",
    });
    expect(
      resolveFace({ variable: false, weight: 600, italic: false }, { family: "A", weight: 700 }),
    ).toEqual({ weight: { min: 600, max: 600 }, style: "normal" });
    expect(resolveFace({ variable: false }, { family: "A" })).toEqual({
      weight: { min: 400, max: 400 },
      style: "normal",
    });
  });

  it("describes a face and its weight descriptor", () => {
    expect(faceLabel({ weight: { min: 400, max: 400 }, style: "normal" })).toBe("Regular 400");
    expect(faceLabel({ weight: { min: 700, max: 700 }, style: "italic" })).toBe("Bold 700, italic");
    expect(faceLabel({ weight: { min: 350, max: 350 }, style: "normal" })).toBe("Weight 350");
    expect(faceLabel({ weight: { min: 100, max: 900 }, style: "normal" })).toBe(
      "Weights 100 to 900",
    );
    expect(weightDescriptor({ min: 400, max: 400 })).toBe("400");
    expect(weightDescriptor({ min: 100, max: 900 })).toBe("100 900");
  });
});

describe("family names", () => {
  it("applies the rule of parseFontFamily", () => {
    expect(checkFamilyName("  My   Font ")).toEqual({ ok: true, value: "My Font" });
    expect(checkFamilyName("0xProto Custom")).toEqual({ ok: true, value: "0xProto Custom" });
    expect(checkFamilyName("A.B_C+D&E-F")).toEqual({ ok: true, value: "A.B_C+D&E-F" });
    for (const bad of ["a;b", "url(x)", "-dash", 'say "hi"', "a\\b", "a,b", "é{"]) {
      expect(checkFamilyName(bad).ok, bad).toBe(false);
    }
    expect(checkFamilyName("   ")).toEqual({ ok: false, reason: "Enter a name." });
    expect(checkFamilyName("x".repeat(65))).toEqual({
      ok: false,
      reason: "Use at most 64 characters.",
    });
  });

  it("refuses generic families", () => {
    expect(checkFamilyName("monospace")).toEqual({
      ok: false,
      reason: "monospace is a generic family. Pick another name.",
    });
    expect(checkFamilyName("System-UI").ok).toBe(false);
  });

  const regular = { weight: { min: 400, max: 400 }, style: "normal" as const };
  const uploads: FaceKey[] = [
    { id: "a", family: "My Font", ...regular },
    { id: "b", family: "My Font", weight: { min: 700, max: 700 }, style: "normal" },
    { id: "c", family: "Wide", weight: { min: 100, max: 900 }, style: "normal" },
  ];

  it("refuses bundled families in any case", () => {
    expect(checkUploadName("fira code", regular, [])).toEqual({
      ok: false,
      reason: "fira code is a bundled font. Pick another name.",
    });
    expect(checkUploadName("Symbols Nerd Font Mono", regular, []).ok).toBe(false);
  });

  it("refuses a second upload of the same face, and lets faces of one family group", () => {
    expect(checkUploadName("my font", regular, uploads)).toEqual({
      ok: false,
      reason: "Another font on this device has this name, style and weight.",
    });
    expect(
      checkUploadName("Wide", { weight: { min: 700, max: 700 }, style: "normal" }, uploads).ok,
    ).toBe(false);
    expect(checkUploadName("My Font", { ...regular, style: "italic" }, uploads).ok).toBe(true);
    expect(
      checkUploadName("My Font", { weight: { min: 600, max: 600 }, style: "normal" }, uploads),
    ).toEqual({ ok: true, value: "My Font" });
  });

  it("leaves the font itself out on a rename", () => {
    expect(checkUploadName("My Font", { id: "a", ...regular }, uploads).ok).toBe(true);
    expect(
      checkUploadName(
        "My Font",
        { id: "c", weight: { min: 100, max: 900 }, style: "normal" },
        uploads,
      ).ok,
    ).toBe(false);
  });

  it("picks the first free default name", () => {
    expect(defaultFamily("Fresh", regular, uploads)).toBe("Fresh");
    expect(defaultFamily("My Font", regular, uploads)).toBe("My Font 2");
    expect(
      defaultFamily("My Font", regular, [...uploads, { id: "d", family: "My Font 2", ...regular }]),
    ).toBe("My Font 3");
    expect(defaultFamily("Fira Code", regular, [])).toBe("Fira Code 2");
    expect(defaultFamily("", regular, [])).toBe("Uploaded font");
    expect(defaultFamily("monospace", regular, [])).toBe("Uploaded font");
    const long = "y".repeat(64);
    expect(defaultFamily(long, regular, [{ family: long, ...regular }])).toBe(
      `${"y".repeat(62)} 2`,
    );
  });
});
