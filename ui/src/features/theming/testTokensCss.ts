import { readFileSync } from "node:fs";

/**
 * The text of `theme/tokens.css` for tests, read from disk.
 *
 * `vitest.config.ts` lets `tokens.css` through the CSS stub, so
 * `baseTokens.ts` reads the real file in tests too. Tests that check the
 * parser against the file itself import its text from here.
 */
export default readFileSync(new URL("../../theme/tokens.css", import.meta.url), "utf8");
