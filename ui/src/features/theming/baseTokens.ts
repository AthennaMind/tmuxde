import tokensCss from "@/theme/tokens.css?raw";
import type { ThemeScheme } from "@/protocol";
import { formatOklch, parseColor, type Oklch } from "@/shared/color";
import { THEME_TOKENS, tokenByCssVar } from "./tokenRegistry";

/**
 * Base values of every themable token, read from `theme/tokens.css`.
 *
 * The tmuxde themes are `tokens.css` itself, so the engine compiles every
 * theme on top of these values and writes only what differs. Reading the
 * file keeps one source of truth: a token edited there moves the base here
 * with no second copy to forget.
 */

/** One token as one scheme block of `tokens.css` declares it. */
export interface BaseToken {
  /** Declared text without comments, such as `var(--brand)`. */
  declared: string;
  /** Public key of the token it follows when declared as `var()`. */
  alias?: string;
  /** Resolved color of a color token. Null for shadows and unreadable values. */
  color: Oklch | null;
  /** Resolved CSS text. Our `oklch()` form for colors, the declared text otherwise. */
  value: string;
}

/** Base tokens of one scheme by public key. */
export type BaseScheme = Readonly<Record<string, BaseToken>>;

export type BaseTokens = Readonly<Record<ThemeScheme, BaseScheme>>;

/** Opening selector of each scheme block in `tokens.css`. */
const SCHEME_BLOCKS: Record<ThemeScheme, string> = { light: ":root {", dark: ".dark {" };

const ALIAS = /^var\(\s*(--[\w-]+)\s*\)$/;

/** Most `var()` hops followed before a value counts as unreadable. */
const MAX_ALIAS_HOPS = 8;

/** Declarations of the first block opened by `selector`. Comments are removed first. */
export function readBlock(css: string, selector: string): Map<string, string> {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = new Map<string, string>();
  const start = text.indexOf(selector);
  if (start < 0) return out;
  const open = text.indexOf("{", start);
  let depth = 0;
  let close = text.length;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === "{") depth += 1;
    else if (text[index] === "}" && --depth === 0) {
      close = index;
      break;
    }
  }
  const body = text.slice(open + 1, close);
  for (const match of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    out.set(match[1]!, match[2]!.trim());
  }
  return out;
}

function readScheme(block: Map<string, string>): BaseScheme {
  const colorOf = (declared: string, hops: number): Oklch | null => {
    const alias = ALIAS.exec(declared);
    if (!alias) return parseColor(declared);
    const target = block.get(alias[1]!);
    return target === undefined || hops >= MAX_ALIAS_HOPS ? null : colorOf(target, hops + 1);
  };
  const out: Record<string, BaseToken> = {};
  for (const token of THEME_TOKENS) {
    const declared = block.get(token.cssVar);
    if (declared === undefined) continue;
    const target = ALIAS.exec(declared)?.[1];
    const alias = target ? tokenByCssVar(target)?.key : undefined;
    const color = token.kind === "color" ? colorOf(declared, 0) : null;
    out[token.key] = {
      declared,
      ...(alias ? { alias } : {}),
      color,
      value: color ? formatOklch(color) : declared,
    };
  }
  return out;
}

/** Base tokens of both schemes from the text of `tokens.css`. Tokens it lacks are left out. */
export function parseBaseTokens(css: string): BaseTokens {
  return {
    light: readScheme(readBlock(css, SCHEME_BLOCKS.light)),
    dark: readScheme(readBlock(css, SCHEME_BLOCKS.dark)),
  };
}

/** The base tokens of this build. */
export const BASE_TOKENS: BaseTokens = parseBaseTokens(tokensCss);
