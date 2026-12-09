/**
 * Color parsing and math for themes, the terminal and Monaco.
 *
 * Every color a theme supplies goes through `parseColor`. It reads a short
 * list of CSS color forms and nothing else. The result is our own `Oklch`
 * value, and only our own output (`formatOklch`, `toHex`) ever reaches CSS,
 * xterm or Monaco. A string that is not exactly one of those forms is
 * rejected, so `url(`, `var(`, `calc(`, comments and extra declarations
 * cannot pass through.
 *
 * Conversion uses the OKLab matrices by Björn Ottosson. Contrast follows
 * WCAG 2: relative luminance from linear sRGB, clipped to the sRGB gamut.
 */

/** A color in OKLCH. `l` is 0 to 1, `c` is 0 or more, `h` is degrees, `alpha` is 0 to 1. */
export type Oklch = { l: number; c: number; h: number; alpha: number };

/** Inputs longer than this are rejected before any parsing. */
const MAX_LENGTH = 128;

/** Below this chroma a hue has no visible meaning. */
const ACHROMATIC = 1e-4;

/** CSS maps 100% chroma, and 100% of OKLab a and b, to 0.4. */
const PERCENT_CHROMA = 0.4;

/**
 * Highest chroma kept from input. No screen shows more than about 0.37,
 * and a huge chroma would overflow the conversion to sRGB.
 */
const MAX_CHROMA = 0.5;

type Unit = "" | "%" | "deg" | "rad" | "grad" | "turn";
type Component = { value: number; unit: Unit };

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/;
const FUNCTION = /^([a-z]+)\(([^()]*)\)$/;
const COMPONENT = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|deg|rad|grad|turn)?$/;

/**
 * Read a CSS color string. Accepts hex with 3, 4, 6 or 8 digits, `rgb()`,
 * `rgba()`, `hsl()`, `hsla()`, `oklch()`, `oklab()` and `transparent`.
 * Functions take numbers and percents, an optional alpha, and either comma
 * or space syntax. Returns null for anything else.
 */
export function parseColor(text: unknown): Oklch | null {
  if (typeof text !== "string" || text.length > MAX_LENGTH) return null;
  const value = text.trim().toLowerCase();
  if (value === "transparent") return { l: 0, c: 0, h: 0, alpha: 0 };
  if (value.startsWith("#")) return parseHex(value);
  const call = FUNCTION.exec(value);
  if (!call) return null;
  const args = splitArguments(call[2]!);
  if (!args) return null;
  const alpha = args.alpha === undefined ? 1 : readAlpha(args.alpha);
  if (alpha === null) return null;
  switch (call[1]) {
    case "rgb":
    case "rgba":
      return parseRgb(args.parts, alpha);
    case "hsl":
    case "hsla":
      return parseHsl(args.parts, alpha);
    case "oklch":
      return parseOklch(args.parts, alpha);
    case "oklab":
      return parseOklab(args.parts, alpha);
    default:
      return null;
  }
}

/** Our CSS form: `oklch(L C h)`, or `oklch(L C h / a)` when not opaque. */
export function formatOklch(color: Oklch): string {
  // Five decimals keep every 8 bit sRGB color exact through a round trip.
  const l = round(clamp(color.l, 0, 1), 5);
  const c = round(Math.max(0, finite(color.c)), 5);
  let h = c === 0 ? 0 : round(normalizeHue(color.h), 2);
  if (h >= 360) h = 0;
  const alpha = round(clamp(color.alpha, 0, 1), 3);
  return alpha >= 1 ? `oklch(${l} ${c} ${h})` : `oklch(${l} ${c} ${h} / ${alpha})`;
}

/**
 * Lowercase `#rrggbb`, or `#rrggbbaa` with `withAlpha`. Channels outside the
 * sRGB gamut are clipped, like the browser paints them on an sRGB screen.
 */
export function toHex(color: Oklch, withAlpha = false): string {
  const bytes = toLinearSrgb(color).map((channel) => toByte(encodeGamma(clamp(channel, 0, 1))));
  if (withAlpha) bytes.push(toByte(clamp(color.alpha, 0, 1)));
  return `#${bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** True when the color fits sRGB without clipping, within a small tolerance. */
export function inGamut(color: Oklch, epsilon = 0.001): boolean {
  return toLinearSrgb(color).every((channel) => channel >= -epsilon && channel <= 1 + epsilon);
}

/** WCAG 2 contrast ratio, 1 to 21. Alpha is ignored. */
export function contrastRatio(a: Oklch, b: Oklch): number {
  const x = luminance(a);
  const y = luminance(b);
  return x > y ? (x + 0.05) / (y + 0.05) : (y + 0.05) / (x + 0.05);
}

/**
 * Mix in OKLCH like CSS `color-mix(in oklch, a, b t)`. `t` 0 gives `a` and
 * 1 gives `b`. Hue takes the shorter arc. A gray takes the other color's
 * hue. Lightness and chroma are premultiplied by alpha.
 */
export function mixOklch(a: Oklch, b: Oklch, t: number): Oklch {
  const w = clamp(t, 0, 1);
  const alpha = a.alpha + (b.alpha - a.alpha) * w;
  const weightA = alpha === 0 ? 1 - w : (a.alpha * (1 - w)) / alpha;
  const weightB = alpha === 0 ? w : (b.alpha * w) / alpha;
  return {
    l: a.l * weightA + b.l * weightB,
    c: a.c * weightA + b.c * weightB,
    h: mixHue(a, b, w),
    alpha,
  };
}

/** The same color at another lightness, clamped to 0 to 1. */
export function withLightness(color: Oklch, l: number): Oklch {
  return { ...color, l: clamp(l, 0, 1) };
}

/**
 * The same lightness and hue with chroma lowered until the color fits sRGB.
 * A color that fits already comes back unchanged.
 */
export function fitGamut(color: Oklch): Oklch {
  const start = { ...color, l: clamp(color.l, 0, 1), c: Math.max(0, finite(color.c)) };
  if (inGamut(start)) return start;
  let low = 0;
  let high = start.c;
  for (let step = 0; step < 24; step += 1) {
    const middle = (low + high) / 2;
    if (inGamut({ ...start, c: middle })) low = middle;
    else high = middle;
  }
  return { ...start, c: low };
}

/** Distance in OKLab. About 0.02 is the smallest difference most people see. Alpha is ignored. */
export function deltaEOk(a: Oklch, b: Oklch): number {
  const [la, aa, ba] = toLab(a);
  const [lb, ab, bb] = toLab(b);
  return Math.hypot(la - lb, aa - ab, ba - bb);
}

/** A channel of `Oklch` that a slider moves. */
export type OklchChannel = "l" | "c" | "h" | "alpha";

/**
 * Slider bounds per channel. Chroma stops at 0.37, about the most any
 * screen shows. Values past the sRGB edge come back fitted, see
 * `setOklchChannel`.
 */
export const OKLCH_RANGES: Readonly<
  Record<OklchChannel, { min: number; max: number; step: number }>
> = {
  l: { min: 0, max: 1, step: 0.005 },
  c: { min: 0, max: 0.37, step: 0.001 },
  h: { min: 0, max: 360, step: 0.5 },
  alpha: { min: 0, max: 1, step: 0.01 },
};

/**
 * The color with one channel set, clamped to its slider range and fitted
 * into sRGB. Fitting lowers chroma only. A slider should keep its own value
 * as the intent and pass it on every move, so chroma comes back when
 * lightness returns.
 */
export function setOklchChannel(color: Oklch, channel: OklchChannel, value: number): Oklch {
  const range = OKLCH_RANGES[channel];
  const next: Oklch = {
    l: clamp(color.l, 0, 1),
    c: clamp(color.c, 0, MAX_CHROMA),
    h: normalizeHue(color.h),
    alpha: clamp(color.alpha, 0, 1),
  };
  if (channel === "h") next.h = normalizeHue(value);
  else next[channel] = clamp(value, range.min, range.max);
  return fitGamut(next);
}

/** Highest chroma that fits sRGB at this lightness and hue. */
export function maxChroma(l: number, h: number): number {
  return fitGamut({ l, c: OKLCH_RANGES.c.max, h: normalizeHue(h), alpha: 1 }).c;
}

/**
 * Short label text for one channel: lightness and alpha as percents,
 * chroma with three decimals, hue in degrees.
 */
export function formatChannel(channel: OklchChannel, value: number): string {
  switch (channel) {
    case "l":
      return `${round(clamp(value, 0, 1) * 100, 1)}%`;
    case "c":
      return clamp(value, 0, MAX_CHROMA).toFixed(3);
    case "h":
      return `${round(normalizeHue(value), 1) % 360}°`;
    case "alpha":
      return `${Math.round(clamp(value, 0, 1) * 100)}%`;
  }
}

/**
 * Evenly spaced colors along one channel, as hex, for a slider track. The
 * other channels stay as in `color`. Each stop is fitted into sRGB. Alpha
 * stops carry alpha; the rest are opaque.
 */
export function channelStops(color: Oklch, channel: OklchChannel, count = 9): string[] {
  const range = OKLCH_RANGES[channel];
  const steps = Math.max(2, Math.min(64, Math.round(finite(count))));
  const base = channel === "alpha" ? color : { ...color, alpha: 1 };
  return Array.from({ length: steps }, (_, index) => {
    const value = range.min + ((range.max - range.min) * index) / (steps - 1);
    return toHex(setOklchChannel(base, channel, value), channel === "alpha");
  });
}

/** The hue turned by `degrees`. Chroma drops only when the new hue cannot hold it in sRGB. */
export function rotateHue(color: Oklch, degrees: number): Oklch {
  return fitGamut({ ...color, h: normalizeHue(color.h + finite(degrees)) });
}

const WHITE: Oklch = { l: 1, c: 0, h: 0, alpha: 1 };
const BLACK: Oklch = { l: 0, c: 0, h: 0, alpha: 1 };

/**
 * Text color for a fill. The first candidate that reaches `minimum` wins,
 * so callers list them by preference. When none does, the candidate, white
 * or black that reads best comes back. Alpha is ignored, like
 * `contrastRatio`.
 */
export function readableText(fill: Oklch, candidates: readonly Oklch[] = [], minimum = 4.5): Oklch {
  for (const candidate of candidates) {
    if (contrastRatio(candidate, fill) >= minimum) return candidate;
  }
  let best = WHITE;
  let bestRatio = -1;
  for (const option of [...candidates, WHITE, BLACK]) {
    const ratio = contrastRatio(option, fill);
    if (ratio > bestRatio) {
      best = option;
      bestRatio = ratio;
    }
  }
  return best;
}

/**
 * `top` painted over `bottom`, the way a browser composites on an sRGB
 * screen: in gamma encoded sRGB, channels clipped first. Opaque when
 * `bottom` is opaque.
 */
export function blendOver(top: Oklch, bottom: Oklch): Oklch {
  const topAlpha = clamp(top.alpha, 0, 1);
  const bottomAlpha = clamp(bottom.alpha, 0, 1);
  const alpha = topAlpha + bottomAlpha * (1 - topAlpha);
  if (alpha === 0) return { l: 0, c: 0, h: 0, alpha: 0 };
  const a = toSrgb(top);
  const b = toSrgb(bottom);
  const channel = (index: number) =>
    (a[index]! * topAlpha + b[index]! * bottomAlpha * (1 - topAlpha)) / alpha;
  return fromSrgb(channel(0), channel(1), channel(2), alpha);
}

/** OKLab coordinates `[L, a, b]` of a color. Alpha is dropped. */
export function toOklab(color: Oklch): [number, number, number] {
  return toLab(color);
}

/** OKLCH from OKLab coordinates. Chroma is capped like parsed input. */
export function fromOklab(l: number, a: number, b: number, alpha = 1): Oklch {
  const color = fromLab(clamp(l, 0, 1), finite(a), finite(b), clamp(alpha, 0, 1));
  return { ...color, c: Math.min(color.c, MAX_CHROMA) };
}

let linearBytes: Float64Array | null = null;

/**
 * OKLab coordinates of 8 bit sRGB channels, 0 to 255. A table of the 256
 * linear values keeps image work fast.
 */
export function oklabFromRgb(r: number, g: number, b: number): [number, number, number] {
  if (!linearBytes) {
    linearBytes = new Float64Array(256);
    for (let byte = 0; byte < 256; byte += 1) linearBytes[byte] = decodeGamma(byte / 255);
  }
  const lr = linearBytes[clamp(Math.round(r), 0, 255)]!;
  const lg = linearBytes[clamp(Math.round(g), 0, 255)]!;
  const lb = linearBytes[clamp(Math.round(b), 0, 255)]!;
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Gamma encoded sRGB channels, 0 to 1, clipped to the gamut. */
function toSrgb(color: Oklch): number[] {
  return toLinearSrgb(color).map((channel) => encodeGamma(clamp(channel, 0, 1)));
}

function toLab({ l, c, h }: Oklch): [number, number, number] {
  const hr = (h * Math.PI) / 180;
  return [l, c * Math.cos(hr), c * Math.sin(hr)];
}

function parseHex(value: string): Oklch | null {
  const match = HEX.exec(value);
  if (!match) return null;
  let digits = match[1]!;
  if (digits.length <= 4) digits = [...digits].map((digit) => digit + digit).join("");
  const byte = (index: number) => parseInt(digits.slice(index, index + 2), 16);
  const alpha = digits.length === 8 ? byte(6) / 255 : 1;
  return fromSrgb(byte(0) / 255, byte(2) / 255, byte(4) / 255, alpha);
}

/**
 * Split the inside of a color function into three components and an
 * optional alpha. Either all commas, `a, b, c[, alpha]`, or spaces with a
 * slash before alpha, `a b c[ / alpha]`.
 */
function splitArguments(inner: string): { parts: string[]; alpha?: string } | null {
  const body = inner.trim();
  if (body.includes(",")) {
    if (body.includes("/")) return null;
    const parts = body.split(",").map((part) => part.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;
    if (parts.some((part) => part === "" || /\s/.test(part))) return null;
    return { parts: parts.slice(0, 3), alpha: parts[3] };
  }
  const sections = body.split("/");
  if (sections.length > 2) return null;
  const parts = sections[0]!.trim().split(/\s+/);
  if (parts.length !== 3) return null;
  if (sections.length === 1) return { parts };
  const alpha = sections[1]!.trim();
  if (alpha === "" || /\s/.test(alpha)) return null;
  return { parts, alpha };
}

function readComponent(text: string): Component | null {
  if (text === "none") return { value: 0, unit: "" };
  const match = COMPONENT.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  return { value, unit: (match[2] ?? "") as Unit };
}

/** A number or a percent. Angles are not allowed here. */
function readScalar(text: string, percentScale: number): number | null {
  const part = readComponent(text);
  if (!part) return null;
  if (part.unit === "") return part.value;
  if (part.unit === "%") return (part.value / 100) * percentScale;
  return null;
}

function readAlpha(text: string): number | null {
  const value = readScalar(text, 1);
  return value === null ? null : clamp(value, 0, 1);
}

/** A hue in degrees: a number or an angle. */
function readHue(text: string): number | null {
  const part = readComponent(text);
  if (!part) return null;
  switch (part.unit) {
    case "":
    case "deg":
      return normalizeHue(part.value);
    case "rad":
      return normalizeHue((part.value * 180) / Math.PI);
    case "grad":
      return normalizeHue(part.value * 0.9);
    case "turn":
      return normalizeHue(part.value * 360);
    default:
      return null;
  }
}

function parseRgb(parts: string[], alpha: number): Oklch | null {
  const channels = parts.map((part) => readScalar(part, 255));
  if (channels.some((channel) => channel === null)) return null;
  const [r, g, b] = channels.map((channel) => clamp(channel!, 0, 255) / 255);
  return fromSrgb(r!, g!, b!, alpha);
}

function parseHsl(parts: string[], alpha: number): Oklch | null {
  const hue = readHue(parts[0]!);
  const saturation = readScalar(parts[1]!, 100);
  const lightness = readScalar(parts[2]!, 100);
  if (hue === null || saturation === null || lightness === null) return null;
  const s = clamp(saturation, 0, 100) / 100;
  const l = clamp(lightness, 0, 100) / 100;
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return fromSrgb(f(0), f(8), f(4), alpha);
}

function parseOklch(parts: string[], alpha: number): Oklch | null {
  const l = readScalar(parts[0]!, 1);
  const c = readScalar(parts[1]!, PERCENT_CHROMA);
  const h = readHue(parts[2]!);
  if (l === null || c === null || h === null) return null;
  return { l: clamp(l, 0, 1), c: clamp(c, 0, MAX_CHROMA), h, alpha };
}

function parseOklab(parts: string[], alpha: number): Oklch | null {
  const l = readScalar(parts[0]!, 1);
  const a = readScalar(parts[1]!, PERCENT_CHROMA);
  const b = readScalar(parts[2]!, PERCENT_CHROMA);
  if (l === null || a === null || b === null) return null;
  const color = fromLab(clamp(l, 0, 1), a, b, alpha);
  return { ...color, c: Math.min(color.c, MAX_CHROMA) };
}

/** Gamma encoded sRGB channels, 0 to 1, to OKLCH. */
function fromSrgb(r: number, g: number, b: number, alpha: number): Oklch {
  const lr = decodeGamma(r);
  const lg = decodeGamma(g);
  const lb = decodeGamma(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return fromLab(
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    alpha,
  );
}

function fromLab(l: number, a: number, b: number, alpha: number): Oklch {
  const c = Math.hypot(a, b);
  const h = c < ACHROMATIC ? 0 : normalizeHue((Math.atan2(b, a) * 180) / Math.PI);
  return { l, c, h, alpha };
}

/** OKLCH to linear sRGB. No gamma: luminance and clipping want linear light. */
function toLinearSrgb({ l: lightness, c, h }: Oklch): [number, number, number] {
  const hr = (h * Math.PI) / 180;
  const a = c * Math.cos(hr);
  const b = c * Math.sin(hr);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function luminance(color: Oklch): number {
  const [r, g, b] = toLinearSrgb(color).map((channel) => clamp(channel, 0, 1));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function mixHue(a: Oklch, b: Oklch, w: number): number {
  const grayA = a.c < ACHROMATIC;
  const grayB = b.c < ACHROMATIC;
  if (grayA && grayB) return 0;
  if (grayA) return b.h;
  if (grayB) return a.h;
  const delta = ((((b.h - a.h) % 360) + 540) % 360) - 180;
  return normalizeHue(a.h + delta * w);
}

function decodeGamma(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function encodeGamma(channel: number): number {
  return channel <= 0.0031308 ? 12.92 * channel : 1.055 * channel ** (1 / 2.4) - 0.055;
}

function toByte(unit: number): number {
  return Math.round(unit * 255);
}

function normalizeHue(h: number): number {
  const value = finite(h) % 360;
  return value < 0 ? value + 360 : value;
}

/** NaN and infinities count as 0, so bad math never prints "NaN" into CSS. */
function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/** NaN gives `min`. Infinities give the end they point to. */
function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits: number): number {
  // Adding 0 turns -0 into 0, so it never prints as "-0".
  return Number(value.toFixed(digits)) + 0;
}
