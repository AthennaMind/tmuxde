import { describe, expect, it } from "vitest";
import { ThemeEntry, isSafeThemeText, utf8Length, type ThemeTerminal } from "@/protocol";
import { parseColor } from "@/shared/color";
import { savedThemeLibrary } from "./themeChoices";
import { cleanTheme, isDraftDirty } from "./themeDraft";
import {
  IMPORTED_NAME,
  TERMINAL_IMPORT_MAX_BYTES,
  domXmlParser,
  guessScheme,
  importedName,
  paletteSeeds,
  pickAccent,
  readTerminalColors,
  readTerminalColorsFile,
  stripJsonComments,
  terminalImportDraft,
  type ImportedPalette,
  type TerminalImport,
} from "./terminalImport";
import { parseTestXml } from "./testXml";

const HEX = /^#[0-9a-f]{6}$/;

/** The palettes of a result that must have read. */
function palettes(result: TerminalImport): ImportedPalette[] {
  if (!result.ok) throw new Error(`Expected a palette, got: ${result.error}`);
  return result.palettes;
}

function error(result: TerminalImport): string {
  if (result.ok) throw new Error("Expected an error");
  return result.error;
}

/** Every color is our own hex, whatever the source wrote. */
function expectOwnHex(terminal: ThemeTerminal): void {
  for (const value of Object.values(terminal)) expect(value).toMatch(HEX);
}

const campbell = {
  name: "Campbell",
  cursorColor: "#FFFFFF",
  selectionBackground: "#FFFFFF",
  background: "#0C0C0C",
  foreground: "#CCCCCC",
  black: "#0C0C0C",
  blue: "#0037DA",
  cyan: "#3A96DD",
  green: "#13A10E",
  purple: "#881798",
  red: "#C50F1F",
  white: "#CCCCCC",
  yellow: "#C19C00",
  brightBlack: "#767676",
  brightBlue: "#3B78FF",
  brightCyan: "#61D6D6",
  brightGreen: "#16C60C",
  brightPurple: "#B4009E",
  brightRed: "#E74856",
  brightWhite: "#F2F2F2",
  brightYellow: "#F9F1A5",
};

describe("Windows Terminal", () => {
  it("reads one scheme object, purple as magenta, in our hex", () => {
    const result = readTerminalColors(JSON.stringify(campbell));
    expect(result.ok && result.format).toBe("windowsTerminal");
    const [palette] = palettes(result);
    expect(palette!.name).toBe("Campbell");
    expect(palette!.scheme).toBe("dark");
    expect(palette!.warnings).toEqual([]);
    expect(palette!.terminal).toMatchObject({
      background: "#0c0c0c",
      foreground: "#cccccc",
      cursor: "#ffffff",
      selectionBackground: "#ffffff",
      magenta: "#881798",
      brightMagenta: "#b4009e",
      brightBlue: "#3b78ff",
    });
    // Windows Terminal has no cursor text or selection text color.
    expect(palette!.terminal.cursorAccent).toBeUndefined();
    expect(palette!.terminal.selectionForeground).toBeUndefined();
    expect(Object.keys(palette!.terminal)).toHaveLength(20);
    // Keys come in the order of the theme schema.
    expect(Object.keys(palette!.terminal).slice(0, 4)).toEqual([
      "foreground",
      "background",
      "cursor",
      "selectionBackground",
    ]);
    expectOwnHex(palette!.terminal);
  });

  it("offers every scheme of a settings file with comments and trailing commas", () => {
    const settings = `// Windows Terminal settings
{
  "$schema": "https://aka.ms/terminal-profiles-schema",
  /* Profiles keep their own paths. */
  "profiles": { "list": [{ "commandline": "C:\\\\Windows\\\\cmd.exe // not a comment", }] },
  "schemes": [
    ${JSON.stringify(campbell)},
    { "name": "Paper", "background": "#fdf6e3", "foreground": "#333333", "red": "#cc0000", }, // light
    { "name": "Broken", "foreground": "#ffffff", "red": "#ff0000" },
    { "name": "Not a scheme" },
  ],
}`;
    const result = readTerminalColors(settings);
    const read = palettes(result);
    expect(read.map((palette) => palette.name)).toEqual(["Campbell", "Paper"]);
    expect(read.map((palette) => palette.scheme)).toEqual(["dark", "light"]);
    // The scheme with no background is named and left out.
    expect(result.ok && result.issues).toEqual([
      {
        severity: "warning",
        message: "Broken has no usable background color. It is left out.",
      },
    ]);
  });

  it("reads a list of schemes", () => {
    const read = palettes(readTerminalColors(JSON.stringify([campbell, campbell])));
    expect(read).toHaveLength(2);
  });

  it("leaves out values that are not colors and never passes their text on", () => {
    const hostile = {
      ...campbell,
      red: "#ff0000; background: url(https://evil.test/x)",
      green: "var(--brand)",
      blue: 12,
      brightRed: "expression(alert(1))",
      cyan: "rgb(255 0 0 / 50%)",
    };
    const [palette] = palettes(readTerminalColors(JSON.stringify(hostile)));
    expect(palette!.warnings.map((warning) => warning.path)).toEqual([
      "red",
      "green",
      "blue",
      "brightRed",
    ]);
    expect(palette!.warnings[0]!.message).toBe("Not a color. It is left out.");
    expect(palette!.terminal.red).toBeUndefined();
    expect(palette!.terminal.green).toBeUndefined();
    // A CSS color form parses. Alpha is dropped.
    expect(palette!.terminal.cyan).toBe("#ff0000");
    expectOwnHex(palette!.terminal);
    expect(JSON.stringify(palette)).not.toContain("url(");
  });

  it("needs a background and a foreground", () => {
    expect(error(readTerminalColors(JSON.stringify({ ...campbell, background: "nope" })))).toBe(
      "Campbell has no usable background color.",
    );
    expect(error(readTerminalColors(JSON.stringify({ ...campbell, foreground: null })))).toBe(
      "Campbell has no usable foreground color.",
    );
  });

  it("refuses JSON of other shapes with a message that says why", () => {
    expect(error(readTerminalColors('{"fontSize": 12}'))).toMatch(/^No Windows Terminal color/);
    expect(error(readTerminalColors("[1, 2]"))).toMatch(/^No Windows Terminal color/);
    expect(error(readTerminalColors('{"schemes": []}'))).toBe(
      "This settings file has no color schemes in its schemes list.",
    );
    expect(error(readTerminalColors('{"themes": []}'))).toBe(
      "This is a TmuxDE theme file. Use Import theme under Theme files.",
    );
    expect(error(readTerminalColors('{"id": "deepSea", "name": "x", "scheme": "dark"}'))).toBe(
      "This is a TmuxDE theme file. Use Import theme under Theme files.",
    );
    expect(error(readTerminalColors('{"background": '))).toMatch(/^Not valid JSON: /);
  });

  it("names a scheme without a name after its file", () => {
    const nameless: Record<string, string> = { ...campbell };
    delete nameless.name;
    const [palette] = palettes(readTerminalColors(JSON.stringify(nameless), "C:\\x\\Night.json"));
    expect(palette!.name).toBe("Night");
  });
});

describe("stripJsonComments", () => {
  it("drops comments and trailing commas, and keeps strings as they are", () => {
    const text = `{
      "a": "// stays", // goes
      "b": "/* stays */", /* goes */
      "c": "\\" , ]", "d": [1, 2, /* x */ ],
    }`;
    expect(JSON.parse(stripJsonComments(text))).toEqual({
      a: "// stays",
      b: "/* stays */",
      c: '" , ]',
      d: [1, 2],
    });
  });
});

/** One iTerm2 color dict. */
function itermColor(red: number | string, green: number, blue: number): string {
  return [
    "<dict>",
    "<key>Alpha Component</key><real>1</real>",
    `<key>Blue Component</key><real>${blue}</real>`,
    "<key>Color Space</key><string>P3</string>",
    `<key>Green Component</key><real>${green}</real>`,
    `<key>Red Component</key><real>${red}</real>`,
    "</dict>",
  ].join("\n");
}

function plist(entries: Record<string, string>): string {
  const body = Object.entries(entries)
    .map(([key, value]) => `\t<key>${key}</key>\n\t${value}`)
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`;
}

/** Ansi 0 to 15 in steps of gray, then the named colors. */
function itermEntries(suffix = "", background = itermColor(0.157, 0.165, 0.212)) {
  const entries: Record<string, string> = {};
  for (let index = 0; index < 16; index += 1) {
    entries[`Ansi ${index} Color${suffix}`] = itermColor(index / 15, 0.2, 0.6);
  }
  entries[`Background Color${suffix}`] = background;
  entries[`Foreground Color${suffix}`] = itermColor(0.973, 0.973, 0.949);
  entries[`Cursor Color${suffix}`] = itermColor(1, 1, 1);
  entries[`Cursor Text Color${suffix}`] = itermColor(0, 0, 0);
  entries[`Selection Color${suffix}`] = itermColor(0.2, 0.4, 0.6);
  entries[`Selected Text Color${suffix}`] = itermColor(1, 1, 1);
  entries[`Link Color${suffix}`] = itermColor(0, 0, 1);
  return entries;
}

describe("iTerm2", () => {
  it("reads an .itermcolors plist, its components to hex, named after the file", () => {
    const result = readTerminalColors(plist(itermEntries()), "Dracula.itermcolors", parseTestXml);
    expect(result.ok && result.format).toBe("iterm");
    const [palette] = palettes(result);
    expect(palette!.name).toBe("Dracula");
    expect(palette!.scheme).toBe("dark");
    expect(palette!.terminal).toMatchObject({
      background: "#282a36",
      foreground: "#f8f8f2",
      cursor: "#ffffff",
      cursorAccent: "#000000",
      selectionBackground: "#336699",
      selectionForeground: "#ffffff",
      black: "#003399",
      brightWhite: "#ff3399",
    });
    expect(Object.keys(palette!.terminal)).toHaveLength(22);
    expectOwnHex(palette!.terminal);
  });

  it("offers dark and light colors when the file keeps both", () => {
    const entries = {
      ...itermEntries(" (Dark)"),
      ...itermEntries(" (Light)", itermColor(0.992, 0.965, 0.89)),
    };
    const read = palettes(readTerminalColors(plist(entries), "Solar.itermcolors", parseTestXml));
    expect(read.map((palette) => [palette.name, palette.scheme])).toEqual([
      ["Solar Dark", "dark"],
      ["Solar Light", "light"],
    ]);
  });

  it("leaves out a color with a bad component", () => {
    const entries = itermEntries();
    entries["Ansi 1 Color"] = itermColor(2, 0, 0);
    entries["Ansi 2 Color"] = itermColor("lots", 0, 0);
    entries["Ansi 3 Color"] = "<string>#ff0000</string>";
    const [palette] = palettes(readTerminalColors(plist(entries), undefined, parseTestXml));
    expect(palette!.name).toBe(IMPORTED_NAME);
    expect(palette!.warnings.map((warning) => warning.path)).toEqual([
      "Ansi 1 Color",
      "Ansi 2 Color",
      "Ansi 3 Color",
    ]);
    expect(palette!.terminal.red).toBeUndefined();
    expect(palette!.terminal.yellow).toBeUndefined();
  });

  it("refuses XML that does not parse or holds no colors", () => {
    expect(error(readTerminalColors("<plist><dict></plist>", undefined, parseTestXml))).toBe(
      "Not a valid .itermcolors file. Its XML does not parse.",
    );
    expect(error(readTerminalColors("<html><body/></html>", undefined, parseTestXml))).toMatch(
      /^No terminal colors in this plist/,
    );
    const noBackground = itermEntries();
    delete noBackground["Background Color"];
    expect(error(readTerminalColors(plist(noBackground), undefined, parseTestXml))).toMatch(
      /^No terminal colors in this plist/,
    );
  });

  it("uses DOMParser by default, which Node lacks", () => {
    expect(domXmlParser("<plist/>")).toBeNull();
    expect(error(readTerminalColors(plist(itermEntries())))).toBe(
      "Not a valid .itermcolors file. Its XML does not parse.",
    );
  });
});

describe("base16", () => {
  const classic = `scheme: "Default Dark"
author: "Chris Kempson (http://chriskempson.com)"
base00: "181818"
base01: "282828"
base02: "383838"
base03: "585858"
base04: "b8b8b8"
base05: "d8d8d8"
base06: "e8e8e8"
base07: "f8f8f8"
base08: "ab4642"
base09: "dc9656"
base0A: "f7ca88"
base0B: "a1b56c"
base0C: "86c1b9"
base0D: "7cafc2"
base0E: "ba8baf"
base0F: "a16946"
`;

  it("maps base00 to base0F like base16-shell", () => {
    const result = readTerminalColors(classic);
    expect(result.ok && result.format).toBe("base16");
    const [palette] = palettes(result);
    expect(palette!.name).toBe("Default Dark");
    expect(palette!.scheme).toBe("dark");
    expect(palette!.terminal).toEqual({
      foreground: "#d8d8d8",
      background: "#181818",
      cursor: "#d8d8d8",
      cursorAccent: "#181818",
      selectionBackground: "#383838",
      selectionForeground: "#d8d8d8",
      black: "#181818",
      red: "#ab4642",
      green: "#a1b56c",
      yellow: "#f7ca88",
      blue: "#7cafc2",
      magenta: "#ba8baf",
      cyan: "#86c1b9",
      white: "#d8d8d8",
      brightBlack: "#585858",
      brightRed: "#ab4642",
      brightGreen: "#a1b56c",
      brightYellow: "#f7ca88",
      brightBlue: "#7cafc2",
      brightMagenta: "#ba8baf",
      brightCyan: "#86c1b9",
      brightWhite: "#f8f8f8",
    });
  });

  it("reads the newer format with a palette block, hashes and comments", () => {
    const text = `system: "base16"
name: 'Paper Light' # a comment
variant: "light"
palette:
${classic
  .split("\n")
  .filter((line) => line.startsWith("base"))
  .map((line) => `  ${line.replace('"', '"#')} # note`)
  .join("\n")
  .replace('"#181818"', '"#fdf6e3"')}
`;
    const [palette] = palettes(readTerminalColors(text));
    expect(palette!.name).toBe("Paper Light");
    expect(palette!.scheme).toBe("light");
    expect(palette!.terminal.background).toBe("#fdf6e3");
  });

  it("names what a scheme lacks and leaves out a value that is not hex", () => {
    const short = classic.replace(/^base0[CD].*\n/gm, "");
    expect(error(readTerminalColors(short))).toBe("This base16 scheme lacks base0C, base0D.");
    const bad = classic.replace('base08: "ab4642"', 'base08: "url(x)"');
    const [palette] = palettes(readTerminalColors(bad));
    // One warning for the key, though red and bright red both read it.
    expect(palette!.warnings).toEqual([
      { severity: "warning", path: "base08", message: "Not a color. It is left out." },
    ]);
    expect(palette!.terminal.red).toBeUndefined();
    expect(palette!.terminal.brightRed).toBeUndefined();
  });
});

describe("readTerminalColors", () => {
  it("refuses empty, unknown and large input", () => {
    expect(error(readTerminalColors("  \n"))).toBe(
      "Nothing to read. Choose a file or paste its text.",
    );
    expect(error(readTerminalColors("name: build\non: push\n"))).toMatch(
      /^Not a color scheme this can read\./,
    );
    const large = `{"name": "${"a".repeat(TERMINAL_IMPORT_MAX_BYTES)}"}`;
    expect(error(readTerminalColors(large))).toBe(
      "Larger than 256 KB. A color scheme is much smaller.",
    );
    // Bytes count, not characters.
    const wide = `{"name": "${"é".repeat(TERMINAL_IMPORT_MAX_BYTES / 2)}"}`;
    expect(wide.length).toBeLessThan(TERMINAL_IMPORT_MAX_BYTES);
    expect(error(readTerminalColors(wide))).toMatch(/^Larger than/);
  });

  it("skips a byte order mark", () => {
    expect(palettes(readTerminalColors(`\uFEFF${JSON.stringify(campbell)}`))).toHaveLength(1);
  });

  it("checks a file's size before reading it", async () => {
    let read = false;
    const big = {
      size: TERMINAL_IMPORT_MAX_BYTES + 1,
      text: async () => {
        read = true;
        return "";
      },
    };
    expect(await readTerminalColorsFile(big)).toEqual({
      error: "Larger than 256 KB. A color scheme is much smaller.",
    });
    expect(read).toBe(false);
    expect(await readTerminalColorsFile({ size: 2, text: async () => "{}" })).toEqual({
      text: "{}",
    });
  });
});

describe("importedName", () => {
  it("keeps only what themes.json allows", () => {
    expect(importedName("  Tokyo   Night\t")).toBe("Tokyo Night");
    const cleaned = importedName("<b>{x};url(evil)\\</b>\u0007");
    expect(isSafeThemeText(cleaned)).toBe(true);
    expect(cleaned).toBe("b x url evil) /b");
    expect(importedName("")).toBe(IMPORTED_NAME);
    expect(importedName(";;;", "Fallback")).toBe("Fallback");
    expect(importedName(42)).toBe(IMPORTED_NAME);
  });

  it("cuts to 64 characters and 128 bytes without splitting a character", () => {
    expect(importedName("a".repeat(100))).toHaveLength(64);
    const wide = importedName("日".repeat(60));
    expect(utf8Length(wide)).toBeLessThanOrEqual(128);
    expect(wide).toBe("日".repeat(42));
    const emoji = importedName(`${"a".repeat(63)}\u{1f600}`);
    expect(emoji).toBe("a".repeat(63));
  });
});

describe("guessScheme", () => {
  it("is dark when white text reads better on the background", () => {
    expect(guessScheme(parseColor("#282a36")!)).toBe("dark");
    expect(guessScheme(parseColor("#808080")!)).toBe("light");
    expect(guessScheme(parseColor("#fdf6e3")!)).toBe("light");
  });
});

describe("pickAccent", () => {
  it("takes bright blue when it has a clear hue", () => {
    expect(pickAccent({ brightBlue: "#3b78ff", red: "#ff0000" })).toBe("#3b78ff");
  });

  it("else takes the most saturated ANSI color", () => {
    expect(pickAccent({ brightBlue: "#8090a0", green: "#40a040", magenta: "#ff00ff" })).toBe(
      "#ff00ff",
    );
  });

  it("gives nothing for grays", () => {
    expect(pickAccent({ black: "#000000", white: "#ffffff", brightBlue: "#777777" })).toBe(
      undefined,
    );
  });

  it("seeds the app from the background, the foreground and the accent", () => {
    expect(
      paletteSeeds({ background: "#0c0c0c", foreground: "#cccccc", brightBlue: "#3b78ff" }),
    ).toEqual({ background: "#0c0c0c", foreground: "#cccccc", accent: "#3b78ff" });
  });
});

describe("terminalImportDraft", () => {
  const [campbellPalette] = palettes(readTerminalColors(JSON.stringify(campbell)));
  const [paper] = palettes(
    readTerminalColors(
      JSON.stringify({ name: "Nord", background: "#fdf6e3", foreground: "#333333", red: "#c00" }),
    ),
  );

  it("extends the tmuxde theme of its scheme and carries the palette", () => {
    const draft = terminalImportDraft(campbellPalette!, {
      tint: false,
      themes: [],
      library: savedThemeLibrary([]),
    });
    expect(draft.savedId).toBeNull();
    expect(draft.theme).toMatchObject({
      id: "campbell",
      name: "Campbell",
      scheme: "dark",
      extends: "tmuxdeDark",
      terminal: campbellPalette!.terminal,
    });
    expect(draft.theme.seeds).toBeUndefined();
    expect(ThemeEntry.safeParse(cleanTheme(draft.theme)).success).toBe(true);
    // Opens as a change, so the editor keeps it for a reload.
    expect(isDraftDirty(draft, [])).toBe(true);
    expect(draft.origin).toEqual({
      id: "campbell",
      name: "Campbell",
      scheme: "dark",
      extends: "tmuxdeDark",
    });
  });

  it("tints the app on request and takes a free name and id", () => {
    const taken: ThemeEntry = { id: "nord2", name: "Nord 2", scheme: "dark" };
    const draft = terminalImportDraft(paper!, {
      tint: true,
      themes: [taken],
      library: savedThemeLibrary([taken]),
    });
    // Nord is a built in theme and a palette, and Nord 2 is saved.
    expect(draft.theme.name).toBe("Nord 3");
    expect(draft.theme.id).toBe("nord3");
    expect(draft.theme.scheme).toBe("light");
    expect(draft.theme.extends).toBe("tmuxdeLight");
    expect(draft.theme.seeds).toEqual({
      background: "#fdf6e3",
      foreground: "#333333",
      accent: "#cc0000",
    });
    expect(ThemeEntry.safeParse(cleanTheme(draft.theme)).success).toBe(true);
  });
});
