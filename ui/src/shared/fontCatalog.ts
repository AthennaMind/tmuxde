import type { ThemeFontSurface } from "@/protocol";

/**
 * Bundled font families.
 *
 * Every family here has `@font-face` rules in `app/fonts.css` under the same
 * name, with its files and license in `public/fonts`. A face downloads only
 * when text uses it, so a family costs nothing until someone picks it.
 * Pickers read this list. Users can still name fonts installed on the device.
 *
 * Feature labels come from upstream docs or from the names the font gives
 * its own stylistic sets. Tags are OpenType feature tags, the same form a
 * theme stores in `features`, such as `ss01` or `cv01=2`.
 *
 * Names: a `CatalogFeature` is a feature a font offers, with a label for a
 * picker. `FontFeature` in `features/theming/typography.ts` is a feature a
 * theme sets, a tag and a value. `FontSurface` is defined here once, as the
 * protocol's surfaces, and typography uses it.
 */

export type FontKind = "mono" | "sans";

/** SPDX ids of the licenses in `public/fonts`. */
export type FontLicense = "OFL-1.1" | "MIT AND Bitstream-Vera";

/** A feature a font offers, for a picker. */
export interface CatalogFeature {
  /** OpenType tag, four lowercase letters or digits. */
  tag: string;
  /** Short label for a picker. */
  label: string;
  /** Highest value when the feature takes more than on and off, as `cv01=4`. */
  max?: number;
}

export interface CatalogFont {
  /** Stable id, camelCase. */
  id: string;
  /** Family name exactly as `app/fonts.css` declares it. */
  family: string;
  kind: FontKind;
  /** Lightest and heaviest weight a file covers. */
  weight: { min: number; max: number };
  /** One file per style covers every weight from min to max. */
  variable: boolean;
  /** Weights in steps of 100 that draw without synthesis. */
  weights: readonly number[];
  /** An italic or slanted face exists. Without one the browser slants the upright. */
  italic: boolean;
  /** Draws coding ligatures such as `->` and `!=` by default. */
  ligatures: boolean;
  features: readonly CatalogFeature[];
  license: FontLicense;
  /** License file name in `public/fonts`. */
  licenseFile: string;
  /** woff2 file names in `public/fonts`. */
  files: readonly string[];
  /** Size of all files, in bytes. */
  bytes: number;
}

/** Icon glyphs only. Code and terminal stacks end with it, then monospace. */
export const SYMBOLS_FONT_FAMILY = "Symbols Nerd Font Mono";

type FontInput = Omit<CatalogFont, "weights" | "weight" | "variable" | "license"> & {
  /** `[min, max]` for a variable family, or the list of static weights. */
  weight: { variable: readonly [number, number] } | { static: readonly number[] };
  license?: FontLicense;
};

function font(input: FontInput): CatalogFont {
  const { weight, license = "OFL-1.1", ...rest } = input;
  if ("variable" in weight) {
    const [min, max] = weight.variable;
    const weights: number[] = [];
    for (let step = Math.ceil(min / 100) * 100; step <= max; step += 100) weights.push(step);
    return { ...rest, license, weight: { min, max }, variable: true, weights };
  }
  const weights = [...weight.static].sort((a, b) => a - b);
  return {
    ...rest,
    license,
    weight: { min: weights[0]!, max: weights[weights.length - 1]! },
    variable: false,
    weights,
  };
}

/** Features that take a list of tags and labels. */
function features(pairs: Record<string, string>): CatalogFeature[] {
  return Object.entries(pairs).map(([tag, label]) => ({ tag, label }));
}

const SLASHED_ZERO = "Slashed zero";

const MONASPACE_SETS = features({
  ss01: "Equals ligatures",
  ss02: "Comparison ligatures",
  ss03: "Arrow ligatures",
  ss04: "HTML tag ligatures",
  ss05: "F# ligatures",
  ss06: "Markdown ligatures",
  ss07: "Centered colon",
  ss08: "Centered period",
  ss09: "Double arrow ligatures",
  ss10: "Other tag ligatures",
});

/**
 * Monaspace features. Variants that only some members have are passed in.
 * cv01 takes 1 plain, 2 slash, 3 reverse slash, 4 cut out slash.
 */
function monaspaceFeatures(extra: Record<string, string>): CatalogFeature[] {
  return [
    ...MONASPACE_SETS,
    { tag: "cv01", label: "Alternate zero", max: 4 },
    ...features({ cv02: "Plain one", ...extra }),
    ...features({
      cv30: "Raised asterisk",
      cv31: "Six point asterisk",
      cv32: "Angled ≤ and ≥",
      cv60: "<= drawn like =>",
      cv61: "Closed [] ligature",
      cv62: "@_ ligature",
    }),
  ];
}

function monaspace(name: string, bytes: number, extra: Record<string, string>): CatalogFont {
  const slug = name.toLowerCase();
  return font({
    id: `monaspace${name}`,
    family: `Monaspace ${name}`,
    kind: "mono",
    weight: { variable: [200, 800] },
    italic: true,
    ligatures: false,
    features: monaspaceFeatures(extra),
    licenseFile: "LICENSE-monaspace.txt",
    files: [`monaspace-${slug}-v1.400.woff2`],
    bytes,
  });
}

const MONASPACE_LI = { cv10: "Alternate l and i" };
const MONASPACE_JFRT = { cv11: "Alternate j, f, r and t" };

export const FONT_CATALOG: readonly CatalogFont[] = [
  font({
    id: "cascadiaCode",
    family: "Cascadia Code",
    kind: "mono",
    weight: { variable: [200, 700] },
    italic: true,
    ligatures: true,
    features: features({
      ss01: "Cursive italic",
      ss02: "Alternate not equals ~=",
      ss03: "Serbian italic forms",
      ss19: SLASHED_ZERO,
      ss20: "Control character pictures",
    }),
    licenseFile: "LICENSE-cascadia-code.txt",
    files: ["cascadia-code-v2407.24.woff2", "cascadia-code-italic-v2407.24.woff2"],
    bytes: 378584,
  }),
  font({
    id: "jetbrainsMono",
    family: "JetBrains Mono",
    kind: "mono",
    weight: { variable: [100, 800] },
    italic: true,
    ligatures: true,
    features: features({
      zero: SLASHED_ZERO,
      ss01: "Classic construction",
      ss02: "Closed construction",
      ss19: "Gaps in == and != ligatures",
      ss20: "Raised bar in f",
      cv01: "l with even foot",
      cv02: "t with curly tail",
      cv03: "Complex g",
      cv04: "j with curly descender",
      cv05: "l with curly tail",
      cv06: "m with short leg",
      cv07: "W and w with low joint",
      cv08: "K and k with sharp joint",
      cv09: "f with extra bar",
      cv10: "Open r",
      cv11: "Alternate y",
      cv12: "Traditional u",
      cv14: "$ with broken bar",
      cv15: "Alternate &",
      cv16: "Q with bent tail",
      cv17: "f with curly top",
      cv18: "Alternate 2, 6 and 9",
      cv19: "Old style 8",
      cv20: "Old style 5",
    }),
    licenseFile: "LICENSE-jetbrains-mono.txt",
    files: ["jetbrains-mono-v2.305.woff2", "jetbrains-mono-italic-v2.305.woff2"],
    bytes: 236832,
  }),
  font({
    id: "firaCode",
    family: "Fira Code",
    kind: "mono",
    weight: { variable: [300, 700] },
    italic: false,
    ligatures: true,
    features: features({
      zero: SLASHED_ZERO,
      onum: "Old style figures",
      ss01: "Sans serif r",
      ss02: "<= and >= with flat bar",
      ss03: "Traditional &",
      ss04: "Light $",
      ss05: "Traditional @",
      ss06: "Thin backslash",
      ss07: "Regex =~ and !~ ligatures",
      ss08: "Gaps in == and === ligatures",
      ss09: "<<= >>= ||= |= as arrows",
      ss10: "Tl Fl fi fj fl ft ligatures",
      cv01: "Single storey a",
      cv02: "Single storey g",
      cv03: "i, style 1",
      cv04: "i, style 2",
      cv05: "i, style 3",
      cv06: "i, style 4",
      cv07: "l, style 1",
      cv08: "l, style 2",
      cv09: "l, style 3",
      cv10: "l, style 4",
      cv11: "Zero, style 1",
      cv12: "Zero, style 2",
      cv13: "Zero, style 3",
      cv14: "Flat top 3",
      cv15: "Top aligned asterisk",
      cv16: "Hexagonal asterisk",
      cv17: "Alternate ~",
      cv18: "Alternate %",
      cv19: "<= with flat bar",
      cv20: "<= as arrow",
      cv21: "=< ligature",
      cv22: "=< with flat bar",
      cv23: ">= with flat bar",
      cv24: "/= as not equal",
      cv25: ".- ligature",
      cv26: ":- ligature",
      cv27: "[] ligature",
      cv28: "{. .} ligature",
      cv29: "Alternate braces",
      cv30: "Tall bar |",
      cv31: "Alternate parentheses",
      cv32: ".= ligature",
    }),
    licenseFile: "LICENSE-fira-code.txt",
    files: ["fira-code-v6.2.woff2"],
    bytes: 113088,
  }),
  font({
    id: "sourceCodePro",
    family: "Source Code Pro",
    kind: "mono",
    weight: { variable: [200, 900] },
    italic: true,
    ligatures: false,
    features: features({
      zero: SLASHED_ZERO,
      onum: "Old style figures",
      cv01: "Single storey a",
      cv02: "Single storey g",
      cv04: "Serif i and l",
      cv14: "Typographic hyphen",
      cv15: "Typographic asterisk",
      cv16: "Slashed $",
      cv17: "Alternate one",
    }),
    licenseFile: "LICENSE-source-code-pro.txt",
    files: ["source-code-pro-v1.026.woff2", "source-code-pro-italic-v1.026.woff2"],
    bytes: 165440,
  }),
  font({
    id: "ibmPlexMono",
    family: "IBM Plex Mono",
    kind: "mono",
    weight: { static: [400, 500, 600] },
    italic: false,
    ligatures: false,
    features: [],
    licenseFile: "LICENSE-ibm-plex-mono.txt",
    files: ["ibm-plex-mono-400.woff2", "ibm-plex-mono-500.woff2", "ibm-plex-mono-600.woff2"],
    bytes: 30232,
  }),
  font({
    id: "hack",
    family: "Hack",
    kind: "mono",
    weight: { static: [400, 700] },
    italic: true,
    ligatures: false,
    features: [],
    license: "MIT AND Bitstream-Vera",
    licenseFile: "LICENSE-hack.txt",
    files: [
      "hack-400-v3.003.woff2",
      "hack-400-italic-v3.003.woff2",
      "hack-700-v3.003.woff2",
      "hack-700-italic-v3.003.woff2",
    ],
    bytes: 439116,
  }),
  font({
    id: "robotoMono",
    family: "Roboto Mono",
    kind: "mono",
    weight: { variable: [100, 700] },
    italic: true,
    ligatures: false,
    features: [],
    licenseFile: "LICENSE-roboto-mono.txt",
    files: [
      "roboto-mono-latin-v3.001.woff2",
      "roboto-mono-latin-ext-v3.001.woff2",
      "roboto-mono-italic-latin-v3.001.woff2",
      "roboto-mono-italic-latin-ext-v3.001.woff2",
    ],
    bytes: 115448,
  }),
  font({
    id: "inconsolata",
    family: "Inconsolata",
    kind: "mono",
    weight: { variable: [200, 900] },
    italic: false,
    ligatures: false,
    features: [],
    licenseFile: "LICENSE-inconsolata.txt",
    files: ["inconsolata-latin-v3.001.woff2", "inconsolata-latin-ext-v3.001.woff2"],
    bytes: 65268,
  }),
  font({
    id: "geistMono",
    family: "Geist Mono",
    kind: "mono",
    weight: { variable: [100, 900] },
    italic: true,
    ligatures: false,
    features: features({
      ss01: "a without tail",
      ss02: "Alternate a",
      ss03: "Alternate l",
      ss04: "Alternate R",
      ss06: "Alternate G",
      ss07: "Alternate arrows",
      ss08: "Rounded dots",
      ss09: "Plain zero",
      ss10: "Alternate enclosed shapes",
      ss11: "Coding ligatures",
    }),
    licenseFile: "LICENSE-geist.txt",
    files: ["geist-mono-v1.900.woff2", "geist-mono-italic-v1.900.woff2"],
    bytes: 150384,
  }),
  monaspace("Neon", 510832, { ...MONASPACE_LI, ...MONASPACE_JFRT }),
  monaspace("Argon", 540384, { ...MONASPACE_LI, ...MONASPACE_JFRT }),
  monaspace("Xenon", 583680, MONASPACE_LI),
  monaspace("Radon", 796308, MONASPACE_LI),
  monaspace("Krypton", 445408, {}),
  font({
    id: "commitMono",
    family: "Commit Mono",
    kind: "mono",
    weight: { static: [400, 700] },
    italic: true,
    ligatures: false,
    features: features({
      ss01: "Ligatures <= != ===",
      ss02: "Arrow ligatures",
      ss03: "Smart case",
      ss04: "Symbol spacing",
      ss05: "Smart kerning",
      cv01: "Single storey a",
      cv02: "Single storey g",
      cv03: "Square dots",
      cv04: "Sans serif i",
      cv05: "Traditional @",
      cv06: "Open 6 and 9",
      cv07: "Dotted zero",
      cv08: "Alternate italic a, e, f, g and y",
      cv09: "Small asterisk",
      cv10: "l with serif foot",
      cv11: "Round top 1",
    }),
    licenseFile: "LICENSE-commit-mono.txt",
    files: [
      "commit-mono-400-v1.143.woff2",
      "commit-mono-400-italic-v1.143.woff2",
      "commit-mono-700-v1.143.woff2",
      "commit-mono-700-italic-v1.143.woff2",
    ],
    bytes: 196672,
  }),
  font({
    id: "mapleMono",
    family: "Maple Mono",
    kind: "mono",
    weight: { static: [400, 700] },
    italic: true,
    ligatures: true,
    features: features({
      zero: SLASHED_ZERO,
      ss01: "Broken multiple equals",
      ss02: "Broken compare and equals",
      ss03: "Any case in tags",
      ss04: "Broken multiple underscores",
      ss05: "Thin backslash in escapes",
      ss06: "Unjoined italic strokes",
      ss07: "Looser >> ligatures",
      ss08: "Double and reverse arrows",
      ss09: "~= as not equal",
      ss10: "Approximately equal ligatures",
      ss11: "Equals and punctuation ligatures",
      cv01: "Even special symbols",
      cv02: "a with top arm",
      cv03: "i without left foot",
      cv04: "l with left foot",
      cv05: "Double storey g",
      cv06: "i without foot",
      cv07: "J without top bar",
      cv08: "r with foot",
      cv09: "7 with middle bar",
      cv10: "Z and z with middle bar",
      cv11: "f with foot",
      cv31: "Italic a with top arm",
      cv32: "Italic f without tail",
      cv33: "Italic i and j with foot",
      cv34: "Italic k without loop",
      cv35: "Italic l without tail",
      cv36: "Italic x without tails",
      cv37: "Italic straight y",
      cv38: "Italic double storey g",
      cv39: "Italic i without foot",
      cv40: "Italic J without top bar",
      cv41: "Italic r with foot",
      cv42: "Italic 7 with middle bar",
      cv43: "Italic Z and z with middle bar",
      cv44: "Italic f with foot",
      cv61: "Straight tail on , and ;",
      cv62: "Open ?",
      cv63: "<= as arrow",
      cv64: "<= and >= with flat bar",
      cv65: "Handwritten &",
      cv66: "Pipe arrows",
    }),
    licenseFile: "LICENSE-maple-mono.txt",
    files: [
      "maple-mono-400-v7.9.woff2",
      "maple-mono-400-italic-v7.9.woff2",
      "maple-mono-700-v7.9.woff2",
      "maple-mono-700-italic-v7.9.woff2",
    ],
    bytes: 323044,
  }),
  font({
    id: "victorMono",
    family: "Victor Mono",
    kind: "mono",
    weight: { static: [400, 700] },
    italic: true,
    ligatures: true,
    features: features({
      ss01: "Single storey a",
      ss02: "Slashed zero, style 1",
      ss03: "Slashed zero, style 2",
      ss04: "Slashed zero, style 3",
      ss05: "Slashed zero, style 4",
      ss06: "Slashed seven",
      ss07: "Straighter 6 and 9",
      ss08: "Fishier ::< turbofish",
    }),
    licenseFile: "LICENSE-victor-mono.txt",
    files: [
      "victor-mono-400-v1.5.6.woff2",
      "victor-mono-400-italic-v1.5.6.woff2",
      "victor-mono-700-v1.5.6.woff2",
      "victor-mono-700-italic-v1.5.6.woff2",
    ],
    bytes: 318500,
  }),
  font({
    id: "iosevka",
    family: "Iosevka",
    kind: "mono",
    weight: { static: [400, 700] },
    italic: false,
    ligatures: true,
    features: features({
      zero: SLASHED_ZERO,
      onum: "Old style figures",
      dlig: "More ligatures",
      ss01: "Andale Mono style",
      ss02: "Anonymous Pro style",
      ss03: "Consolas style",
      ss04: "Menlo style",
      ss05: "Fira Mono style",
      ss06: "Liberation Mono style",
      ss07: "Monaco style",
      ss08: "Pragmata Pro style",
      ss09: "Source Code Pro style",
      ss10: "Envy Code R style",
      ss11: "X Window style",
      ss12: "Ubuntu Mono style",
      ss13: "Lucida style",
      ss14: "JetBrains Mono style",
      ss15: "IBM Plex Mono style",
      ss16: "PT Mono style",
      ss17: "Recursive Mono style",
      ss18: "Input Mono style",
      ss20: "Curly style",
    }),
    licenseFile: "LICENSE-iosevka.txt",
    files: ["iosevka-400-v34.9.2.woff2", "iosevka-700-v34.9.2.woff2"],
    bytes: 2302340,
  }),
  font({
    id: "intelOneMono",
    family: "Intel One Mono",
    kind: "mono",
    weight: { static: [400, 700] },
    italic: true,
    ligatures: false,
    features: features({
      ss01: "Programming ligatures",
      ss02: "Arrow style <= and >=",
      ss03: "www ligature",
      ss04: "Round top 3",
      ss11: "Raised colon in numbers",
      ss12: "Raised colon",
    }),
    licenseFile: "LICENSE-intel-one-mono.txt",
    files: [
      "intel-one-mono-400-v1.5.0.woff2",
      "intel-one-mono-400-italic-v1.5.0.woff2",
      "intel-one-mono-700-v1.5.0.woff2",
      "intel-one-mono-700-italic-v1.5.0.woff2",
    ],
    bytes: 213564,
  }),
  font({
    id: "martianMono",
    family: "Martian Mono",
    kind: "mono",
    weight: { variable: [100, 800] },
    italic: false,
    ligatures: true,
    features: features({
      ss03: "Spacing ligatures",
      cv01: "Percent, style 1",
      cv02: "Percent, style 2",
      cv03: "Alternate &",
    }),
    licenseFile: "LICENSE-martian-mono.txt",
    files: ["martian-mono-v1.1.0.woff2"],
    bytes: 83044,
  }),
  font({
    id: "zeroXProto",
    family: "0xProto",
    kind: "mono",
    weight: { static: [400, 700] },
    italic: true,
    ligatures: true,
    features: [],
    licenseFile: "LICENSE-0xproto.txt",
    files: [
      "0xproto-400-v2.502.woff2",
      "0xproto-400-italic-v2.502.woff2",
      "0xproto-700-v2.502.woff2",
    ],
    bytes: 176212,
  }),
  font({
    id: "departureMono",
    family: "Departure Mono",
    kind: "mono",
    weight: { static: [400] },
    italic: false,
    ligatures: false,
    features: features({ ss01: "Classic ampersand", ss02: "Centered asterisk" }),
    licenseFile: "LICENSE-departure-mono.txt",
    files: ["departure-mono-v1.500.woff2"],
    bytes: 22496,
  }),
  font({
    id: "spaceMono",
    family: "Space Mono",
    kind: "mono",
    weight: { static: [400, 700] },
    italic: true,
    ligatures: false,
    features: [],
    licenseFile: "LICENSE-space-mono.txt",
    files: [
      "space-mono-400-latin-v1.003.woff2",
      "space-mono-400-latin-ext-v1.003.woff2",
      "space-mono-400-italic-latin-v1.003.woff2",
      "space-mono-400-italic-latin-ext-v1.003.woff2",
      "space-mono-700-latin-v1.003.woff2",
      "space-mono-700-latin-ext-v1.003.woff2",
      "space-mono-700-italic-latin-v1.003.woff2",
      "space-mono-700-italic-latin-ext-v1.003.woff2",
    ],
    bytes: 136760,
  }),
  font({
    id: "recursiveMono",
    family: "Recursive Mono",
    kind: "mono",
    weight: { static: [400, 700] },
    italic: true,
    ligatures: false,
    features: features({
      zero: SLASHED_ZERO,
      dlig: "Code ligatures",
      ss01: "Single storey a",
      ss02: "Single storey g",
      ss03: "Simple f",
      ss04: "Simple i",
      ss05: "Simple l",
      ss06: "Simple r",
      ss07: "Simple italic diagonals",
      ss08: "L and Z without serifs",
      ss09: "Simple 6 and 9",
      ss10: "Dotted zero",
      ss11: "Simple 1",
      ss12: "Simple @",
      ss20: "Slashed zero, alternate",
    }),
    licenseFile: "LICENSE-recursive.txt",
    files: [
      "recursive-mono-400-v1.085.woff2",
      "recursive-mono-400-italic-v1.085.woff2",
      "recursive-mono-700-v1.085.woff2",
      "recursive-mono-700-italic-v1.085.woff2",
    ],
    bytes: 429432,
  }),
  font({
    id: "ibmPlexSans",
    family: "IBM Plex Sans",
    kind: "sans",
    weight: { static: [400, 500, 600] },
    italic: false,
    ligatures: false,
    features: [],
    licenseFile: "LICENSE-ibm-plex-sans.txt",
    files: ["ibm-plex-sans-400.woff2", "ibm-plex-sans-500.woff2", "ibm-plex-sans-600.woff2"],
    bytes: 120720,
  }),
  font({
    id: "inter",
    family: "Inter",
    kind: "sans",
    weight: { variable: [100, 900] },
    italic: true,
    ligatures: false,
    features: features({
      tnum: "Tabular figures",
      zero: SLASHED_ZERO,
      ss01: "Open digits",
      ss02: "Disambiguation",
      ss03: "Round quotes and commas",
      ss04: "Disambiguation without slashed zero",
      ss05: "Circled characters",
      ss06: "Squared characters",
      ss07: "Square punctuation",
      ss08: "Square quotes",
      cv01: "Alternate one",
      cv02: "Open four",
      cv03: "Open six",
      cv04: "Open nine",
      cv05: "l with tail",
      cv06: "Simple u",
      cv07: "Alternate ß",
      cv08: "I with serifs",
      cv09: "Flat top three",
      cv10: "G with spur",
      cv11: "Single storey a",
      cv12: "Compact f",
      cv13: "Compact t",
      cv14: "Alternate capital ẞ",
    }),
    licenseFile: "LICENSE-inter.txt",
    files: ["inter-v4.1.woff2", "inter-italic-v4.1.woff2"],
    bytes: 740216,
  }),
  font({
    id: "geist",
    family: "Geist",
    kind: "sans",
    weight: { variable: [100, 900] },
    italic: true,
    ligatures: false,
    features: features({
      tnum: "Tabular figures",
      ss01: "a without tail",
      ss02: "Alternate a",
      ss03: "Alternate l",
      ss04: "Alternate R",
      ss05: "Alternate I",
      ss06: "Alternate G",
      ss07: "Alternate arrows",
      ss08: "Rounded dots",
      ss09: "Alternate numbers",
      ss10: "Alternate enclosed shapes",
      ss11: "Contextual brand styles",
    }),
    licenseFile: "LICENSE-geist.txt",
    files: ["geist-v1.900.woff2", "geist-italic-v1.900.woff2"],
    bytes: 142532,
  }),
  font({
    id: "sourceSans3",
    family: "Source Sans 3",
    kind: "sans",
    weight: { variable: [200, 900] },
    italic: true,
    ligatures: false,
    features: [],
    licenseFile: "LICENSE-source-sans-3.txt",
    files: [
      "source-sans-3-latin-v3.052.woff2",
      "source-sans-3-latin-ext-v3.052.woff2",
      "source-sans-3-italic-latin-v3.052.woff2",
      "source-sans-3-italic-latin-ext-v3.052.woff2",
    ],
    bytes: 176916,
  }),
  font({
    id: "atkinsonHyperlegibleNext",
    family: "Atkinson Hyperlegible Next",
    kind: "sans",
    weight: { variable: [200, 800] },
    italic: true,
    ligatures: false,
    features: features({ tnum: "Tabular figures" }),
    licenseFile: "LICENSE-atkinson-hyperlegible-next.txt",
    files: [
      "atkinson-hyperlegible-next-latin-v2.001.woff2",
      "atkinson-hyperlegible-next-latin-ext-v2.001.woff2",
      "atkinson-hyperlegible-next-italic-latin-v2.001.woff2",
      "atkinson-hyperlegible-next-italic-latin-ext-v2.001.woff2",
    ],
    bytes: 110864,
  }),
  font({
    id: "spaceGrotesk",
    family: "Space Grotesk",
    kind: "sans",
    weight: { variable: [300, 700] },
    italic: false,
    ligatures: false,
    features: features({
      tnum: "Tabular figures",
      zero: SLASHED_ZERO,
      ss01: "Alternate a",
      ss02: "Alternate g",
      ss03: "Alternate y",
      ss04: "Alternate B, D and J",
      ss05: "Alternate I",
    }),
    licenseFile: "LICENSE-space-grotesk.txt",
    files: ["space-grotesk-v2.0.0.woff2"],
    bytes: 49256,
  }),
  font({
    id: "manrope",
    family: "Manrope",
    kind: "sans",
    weight: { variable: [200, 800] },
    italic: false,
    ligatures: false,
    features: features({ tnum: "Tabular figures" }),
    licenseFile: "LICENSE-manrope.txt",
    files: ["manrope-latin-v4.505.woff2", "manrope-latin-ext-v4.505.woff2"],
    bytes: 39692,
  }),
];

const BY_ID = new Map(FONT_CATALOG.map((entry) => [entry.id, entry]));
const BY_FAMILY = new Map(FONT_CATALOG.map((entry) => [entry.family.toLowerCase(), entry]));

export function fontById(id: string): CatalogFont | undefined {
  return BY_ID.get(id);
}

/** CSS matches family names without regard to ASCII case, so this does too. */
export function fontByFamily(family: string): CatalogFont | undefined {
  return BY_FAMILY.get(family.trim().toLowerCase());
}

/**
 * Where a font list is used: `chrome` (sidebar, tab strip and names),
 * `sans` (body text), `code` (files, diffs and the editor) or `terminal`.
 */
export type FontSurface = ThemeFontSurface;

/** The same rule `parseFontFamily` in features/theming applies to one name. */
const FAMILY_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._+&-]*$/u;
const FAMILY_NAME_MAX = 64;
const GENERIC = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
]);
const SANS_TAIL = ["ui-sans-serif", "system-ui", "sans-serif"];

/**
 * A CSS font list for one family on one surface, or null when `family` is
 * not a plain family name. Code and terminal lists end with the icon face,
 * then monospace. Chrome keeps the icon face too, since names can hold
 * icons. The generic tail of chrome and sans follows the family's kind, a
 * catalog family by its entry, any other by the surface.
 */
export function fontStack(family: string, surface: FontSurface): string | null {
  const name = family.trim();
  if (name.length === 0 || name.length > FAMILY_NAME_MAX || !FAMILY_NAME.test(name)) return null;
  if (GENERIC.has(name.toLowerCase())) return null;
  const kind = fontByFamily(name)?.kind ?? (surface === "sans" ? "sans" : "mono");
  const tail =
    surface === "code" || surface === "terminal" || kind === "mono" ? ["monospace"] : SANS_TAIL;
  const icons = surface === "sans" ? [] : [`"${SYMBOLS_FONT_FAMILY}"`];
  const isIcons = name.toLowerCase() === SYMBOLS_FONT_FAMILY.toLowerCase();
  const head = isIcons && icons.length > 0 ? [] : [`"${name}"`];
  return [...head, ...icons, ...tail].join(", ");
}
