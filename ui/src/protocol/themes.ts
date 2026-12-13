import { z } from "zod";

/**
 * The `themes` user document, `themes.json` on the hub. It holds user themes
 * and the appearance each device chose. The hub applies the same rules in
 * internal/hub/settings/themes.go. Keep both sides identical.
 *
 * Every object is strict: an unknown field is an error. These rules are
 * structural. Strict color and font grammar is checked in the browser when a
 * theme is applied, and a bad value falls back with an issue there.
 */

/** Most themes in the document. */
export const THEMES_MAX = 64;
/** Most keys in `colors` of one theme. */
export const THEME_COLORS_MAX = 200;
/** Most keys in `monaco.colors` of one theme. */
export const THEME_MONACO_COLORS_MAX = 300;
/** Longest key in `colors` and in `monaco.colors`, in characters. */
export const THEME_COLOR_KEY_MAX_LENGTH = 128;
/** Most entries in `monaco.rules` of one theme. */
export const THEME_MONACO_RULES_MAX = 200;
/** Most layers in `shadows.ambient` and in `shadows.float`. */
export const THEME_SHADOW_LAYERS_MAX = 4;
/** Most entries in `devices`. */
export const THEME_DEVICES_MAX = 32;
/** Longest theme and device name, in UTF-16 code units as JavaScript counts. */
export const THEME_NAME_MAX_LENGTH = 64;
/** Longest string value, in UTF-8 bytes. */
export const THEME_STRING_MAX_BYTES = 128;
/** Longest font family list, in UTF-8 bytes. */
export const THEME_FONT_MAX_BYTES = 256;
/** Longest `updatedAt`, in characters. */
export const THEME_UPDATED_AT_MAX_LENGTH = 40;
/** Most entries in `palette` of one theme. */
export const THEME_PALETTE_MAX = 32;
/** Most OpenType features of one font surface. */
export const THEME_FONT_FEATURES_MAX = 16;

/** A theme id. Also used by `extends` and by device theme choices. */
export const THEME_ID_PATTERN = /^[a-z][a-zA-Z0-9]{0,47}$/;
/** A token key in `colors`, such as `surface.panel`. */
export const THEME_TOKEN_KEY_PATTERN = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)*$/;
/** A Monaco color id, such as `editor.lineHighlightBackground`. */
export const THEME_MONACO_COLOR_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9]*([.-][a-zA-Z0-9]+)*$/;
/** A Monaco token scope. Empty is the default rule. */
export const THEME_MONACO_TOKEN_PATTERN = /^[a-zA-Z0-9.-]{0,64}$/;
/** Font style words joined by one space, or empty. */
export const THEME_FONT_STYLE_PATTERN =
  /^((italic|bold|underline|strikethrough)( (italic|bold|underline|strikethrough))*)?$/;
/** A palette key, such as `bg` or `accent2`. A color refers to it as `$bg`. */
export const THEME_PALETTE_KEY_PATTERN = /^[a-z][a-zA-Z0-9]{0,31}$/;
/**
 * An OpenType feature of a font surface: a four character tag with an
 * optional value from 0 to 99, such as `ss01`, `zero` or `cv02=3`.
 */
export const THEME_FONT_FEATURE_PATTERN = /^[a-z0-9]{4}(=(0|[1-9][0-9]?))?$/;
/** A device key: 16 lower case hex characters. */
export const THEME_DEVICE_KEY_PATTERN = /^[a-f0-9]{16}$/;
/** A terminal palette name or a user theme id. */
export const THEME_TERMINAL_PALETTE_PATTERN = /^[a-zA-Z0-9]{1,64}$/;
/** RFC 3339 date and time with upper case T and Z, as `Date.toISOString` writes. */
export const THEME_UPDATED_AT_PATTERN =
  /^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:([0-5][0-9]|60)(\.[0-9]{1,9})?(Z|[+-]([01][0-9]|2[0-3]):[0-5][0-9])$/;

/**
 * Text no string value may contain, checked on the hub as well: `;`, `{`,
 * `}`, `<`, `>`, a backslash, or `url(` in any case. Defense in depth, since
 * the browser never writes a user string into CSS.
 */
export const THEME_UNSAFE_TEXT_PATTERN = /[;{}<>\\]|[uU][rR][lL]\(/;

export function isSafeThemeText(text: string): boolean {
  return !THEME_UNSAFE_TEXT_PATTERN.test(text);
}

const encoder = new TextEncoder();

/** UTF-8 length. A lone surrogate counts as U+FFFD, as on the hub. */
export function utf8Length(text: string): number {
  return encoder.encode(text).length;
}

/** A string value under the byte limit and the charset rule. */
function themeText(schema: z.ZodString = z.string(), maxBytes = THEME_STRING_MAX_BYTES) {
  return schema
    .refine((text) => utf8Length(text) <= maxBytes, { message: `At most ${maxBytes} bytes` })
    .refine(isSafeThemeText, { message: "May not contain ; { } < > \\ or url(" });
}

/**
 * A color string, or a palette reference such as `$bg` or `$bg/40`. Its
 * grammar is checked on apply, not here.
 */
export const ThemeColor = themeText();

export const ThemeId = themeText(z.string().regex(THEME_ID_PATTERN));

const ThemeName = themeText(z.string().min(1).max(THEME_NAME_MAX_LENGTH));

const FontFamily = themeText(z.string(), THEME_FONT_MAX_BYTES);

export const ThemeScheme = z.enum(["dark", "light"]);
export type ThemeScheme = z.infer<typeof ThemeScheme>;

export const ThemeSeeds = z.strictObject({
  background: ThemeColor.optional(),
  foreground: ThemeColor.optional(),
  accent: ThemeColor.optional(),
});
export type ThemeSeeds = z.infer<typeof ThemeSeeds>;

/**
 * A key of `colors` or `monaco.colors`. The length check runs first and stops
 * a long key before the pattern, as on the hub.
 */
function colorKey(pattern: RegExp) {
  return z.string().max(THEME_COLOR_KEY_MAX_LENGTH, { abort: true }).regex(pattern);
}

/**
 * A record that refuses an own `__proto__` key. Zod skips that key without
 * an issue and leaves it out of its output. The hub refuses it, since it
 * fails every key pattern, so the browser must refuse it too. Otherwise a
 * file the hub would refuse reads as clean, and the next save drops the
 * key without asking.
 */
function strictRecord<T extends z.ZodType>(schema: T) {
  return z.preprocess((value, ctx) => {
    if (value && typeof value === "object" && Object.hasOwn(value, "__proto__")) {
      ctx.addIssue({ code: "custom", message: "Invalid key", path: ["__proto__"] });
    }
    return value;
  }, schema);
}

export const ThemeColors = strictRecord(
  z
    .record(colorKey(THEME_TOKEN_KEY_PATTERN), ThemeColor)
    .refine((colors) => Object.keys(colors).length <= THEME_COLORS_MAX, {
      message: `At most ${THEME_COLORS_MAX} colors`,
    }),
);
export type ThemeColors = z.infer<typeof ThemeColors>;

/**
 * Named colors of a theme. Every other color value can refer to an entry
 * as `$key`, or `$key/NN` for NN percent alpha.
 */
export const ThemePalette = strictRecord(
  z
    .record(z.string().regex(THEME_PALETTE_KEY_PATTERN), ThemeColor)
    .refine((palette) => Object.keys(palette).length <= THEME_PALETTE_MAX, {
      message: `At most ${THEME_PALETTE_MAX} palette colors`,
    }),
);
export type ThemePalette = z.infer<typeof ThemePalette>;

/** Keys of a theme's `terminal` block, the fields of a terminal palette. */
export const THEME_TERMINAL_KEYS = [
  "foreground",
  "background",
  "cursor",
  "cursorAccent",
  "selectionBackground",
  "selectionForeground",
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;
export type ThemeTerminalKey = (typeof THEME_TERMINAL_KEYS)[number];

export const ThemeTerminal = z.strictObject({
  foreground: ThemeColor.optional(),
  background: ThemeColor.optional(),
  cursor: ThemeColor.optional(),
  cursorAccent: ThemeColor.optional(),
  selectionBackground: ThemeColor.optional(),
  selectionForeground: ThemeColor.optional(),
  black: ThemeColor.optional(),
  red: ThemeColor.optional(),
  green: ThemeColor.optional(),
  yellow: ThemeColor.optional(),
  blue: ThemeColor.optional(),
  magenta: ThemeColor.optional(),
  cyan: ThemeColor.optional(),
  white: ThemeColor.optional(),
  brightBlack: ThemeColor.optional(),
  brightRed: ThemeColor.optional(),
  brightGreen: ThemeColor.optional(),
  brightYellow: ThemeColor.optional(),
  brightBlue: ThemeColor.optional(),
  brightMagenta: ThemeColor.optional(),
  brightCyan: ThemeColor.optional(),
  brightWhite: ThemeColor.optional(),
});
export type ThemeTerminal = z.infer<typeof ThemeTerminal>;

export const ThemeMonacoRule = z.strictObject({
  token: themeText(z.string().regex(THEME_MONACO_TOKEN_PATTERN)),
  foreground: ThemeColor.optional(),
  background: ThemeColor.optional(),
  fontStyle: themeText(z.string().regex(THEME_FONT_STYLE_PATTERN)).optional(),
});
export type ThemeMonacoRule = z.infer<typeof ThemeMonacoRule>;

export const ThemeMonaco = z.strictObject({
  colors: strictRecord(
    z
      .record(colorKey(THEME_MONACO_COLOR_KEY_PATTERN), ThemeColor)
      .refine((colors) => Object.keys(colors).length <= THEME_MONACO_COLORS_MAX, {
        message: `At most ${THEME_MONACO_COLORS_MAX} colors`,
      }),
  ).optional(),
  rules: z.array(ThemeMonacoRule).max(THEME_MONACO_RULES_MAX).optional(),
});
export type ThemeMonaco = z.infer<typeof ThemeMonaco>;

/** Font weights a theme can set, 100 to 900 in steps of 100. */
export const THEME_FONT_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900] as const;
export const ThemeFontWeight = z.literal(THEME_FONT_WEIGHTS);
export type ThemeFontWeight = (typeof THEME_FONT_WEIGHTS)[number];

/** Code and terminal font size in px. */
export const THEME_FONT_SIZE_MIN = 9;
export const THEME_FONT_SIZE_MAX = 28;
/** Line height as a multiple of the font size. */
export const THEME_LINE_HEIGHT_MIN = 1;
export const THEME_LINE_HEIGHT_MAX = 2;
/** Letter spacing in em. */
export const THEME_LETTER_SPACING_MIN = -0.05;
export const THEME_LETTER_SPACING_MAX = 0.2;

const FontSize = z.number().min(THEME_FONT_SIZE_MIN).max(THEME_FONT_SIZE_MAX);
const LineHeight = z.number().min(THEME_LINE_HEIGHT_MIN).max(THEME_LINE_HEIGHT_MAX);
const LetterSpacing = z.number().min(THEME_LETTER_SPACING_MIN).max(THEME_LETTER_SPACING_MAX);

/** One OpenType feature, such as `ss01` or `cv02=3`. */
export const ThemeFontFeature = themeText(z.string().regex(THEME_FONT_FEATURE_PATTERN));
const FontFeatures = z.array(ThemeFontFeature).max(THEME_FONT_FEATURES_MAX);

/** The interface font (`chrome`) and the reading font (`sans`). */
export const ThemeTextFont = z.strictObject({
  family: FontFamily.optional(),
  weight: ThemeFontWeight.optional(),
  letterSpacing: LetterSpacing.optional(),
  ligatures: z.boolean().optional(),
  features: FontFeatures.optional(),
});
export type ThemeTextFont = z.infer<typeof ThemeTextFont>;

/** The font of files, diffs and the editor. */
export const ThemeCodeFont = z.strictObject({
  family: FontFamily.optional(),
  weight: ThemeFontWeight.optional(),
  size: FontSize.optional(),
  lineHeight: LineHeight.optional(),
  letterSpacing: LetterSpacing.optional(),
  ligatures: z.boolean().optional(),
  features: FontFeatures.optional(),
});
export type ThemeCodeFont = z.infer<typeof ThemeCodeFont>;

/** The terminal font. */
export const ThemeTerminalFont = z.strictObject({
  family: FontFamily.optional(),
  weight: ThemeFontWeight.optional(),
  boldWeight: ThemeFontWeight.optional(),
  size: FontSize.optional(),
  lineHeight: LineHeight.optional(),
  letterSpacing: LetterSpacing.optional(),
});
export type ThemeTerminalFont = z.infer<typeof ThemeTerminalFont>;

/** Fonts per surface. */
export const ThemeFonts = z.strictObject({
  chrome: ThemeTextFont.optional(),
  sans: ThemeTextFont.optional(),
  code: ThemeCodeFont.optional(),
  terminal: ThemeTerminalFont.optional(),
});
export type ThemeFonts = z.infer<typeof ThemeFonts>;
export type ThemeFontSurface = keyof ThemeFonts;

export const ThemeDensity = z.enum(["compact", "default", "comfortable"]);
export type ThemeDensity = z.infer<typeof ThemeDensity>;

export const THEME_UI_SCALE_MIN = 0.85;
export const THEME_UI_SCALE_MAX = 1.3;
/** Multiplier of the radius ramp. 0 is square, 1 today's corners. */
export const THEME_RADIUS_MIN = 0;
export const THEME_RADIUS_MAX = 2;
/** Border widths in px. */
export const THEME_BORDER_WIDTHS = [1, 2] as const;
/** Focus outline width in whole px. */
export const THEME_FOCUS_WIDTH_MIN = 1;
export const THEME_FOCUS_WIDTH_MAX = 4;

export const ThemeLayout = z.strictObject({
  density: ThemeDensity.optional(),
  uiScale: z.number().min(THEME_UI_SCALE_MIN).max(THEME_UI_SCALE_MAX).optional(),
  radius: z.number().min(THEME_RADIUS_MIN).max(THEME_RADIUS_MAX).optional(),
  borderWidth: z.literal(THEME_BORDER_WIDTHS).optional(),
  focusWidth: z.number().int().min(THEME_FOCUS_WIDTH_MIN).max(THEME_FOCUS_WIDTH_MAX).optional(),
});
export type ThemeLayout = z.infer<typeof ThemeLayout>;

export const ThemeShadowLayer = z.strictObject({
  x: z.number().int().min(-64).max(64),
  y: z.number().int().min(-64).max(64),
  blur: z.number().int().min(0).max(128),
  spread: z.number().int().min(-64).max(64),
  color: ThemeColor,
});
export type ThemeShadowLayer = z.infer<typeof ThemeShadowLayer>;

const ShadowLayers = z.array(ThemeShadowLayer).max(THEME_SHADOW_LAYERS_MAX);

export const ThemeShadows = z.strictObject({
  ambient: ShadowLayers.optional(),
  float: ShadowLayers.optional(),
});
export type ThemeShadows = z.infer<typeof ThemeShadows>;

/** One user theme. It lists only what differs from the theme it extends. */
export const ThemeEntry = z.strictObject({
  id: ThemeId,
  name: ThemeName,
  scheme: ThemeScheme,
  extends: ThemeId.optional(),
  /** Id of the theme of the other scheme that goes with this one. */
  pair: ThemeId.optional(),
  palette: ThemePalette.optional(),
  seeds: ThemeSeeds.optional(),
  colors: ThemeColors.optional(),
  terminal: ThemeTerminal.optional(),
  monaco: ThemeMonaco.optional(),
  fonts: ThemeFonts.optional(),
  layout: ThemeLayout.optional(),
  shadows: ThemeShadows.optional(),
});
export type ThemeEntry = z.infer<typeof ThemeEntry>;

export const ThemeMode = z.enum(["light", "dark", "system"]);
export type ThemeMode = z.infer<typeof ThemeMode>;

/** The appearance one device chose, published so other devices can adopt it. */
export const DeviceAppearance = z.strictObject({
  name: ThemeName,
  mode: ThemeMode,
  darkTheme: ThemeId,
  lightTheme: ThemeId,
  terminalTheme: themeText(z.string().regex(THEME_TERMINAL_PALETTE_PATTERN)).optional(),
  updatedAt: themeText(z.string().max(THEME_UPDATED_AT_MAX_LENGTH).regex(THEME_UPDATED_AT_PATTERN)),
});
export type DeviceAppearance = z.infer<typeof DeviceAppearance>;

export const ThemeList = z
  .array(ThemeEntry)
  .max(THEMES_MAX)
  .superRefine((themes, ctx) => {
    const seen = new Set<string>();
    themes.forEach((theme, index) => {
      if (seen.has(theme.id)) {
        ctx.addIssue({ code: "custom", message: "Duplicate theme id", path: [index, "id"] });
      }
      seen.add(theme.id);
    });
  });

export const ThemeDevices = strictRecord(
  z
    .record(z.string().regex(THEME_DEVICE_KEY_PATTERN), DeviceAppearance)
    .refine((devices) => Object.keys(devices).length <= THEME_DEVICES_MAX, {
      message: `At most ${THEME_DEVICES_MAX} devices`,
    }),
);
export type ThemeDevices = z.infer<typeof ThemeDevices>;

/** The whole `themes` document. Both keys are optional. */
export const ThemesDocument = z.strictObject({
  themes: ThemeList.optional(),
  devices: ThemeDevices.optional(),
});
export type ThemesDocument = z.infer<typeof ThemesDocument>;
