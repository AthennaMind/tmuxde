import { type Bytes, utf8 } from "./bytes";
import { hkdf } from "./kdf";

// Pair code: ID(4) ‖ secret(26) in RFC 4648 base32, uppercase, no padding.
// The 26 secret characters carry 16 bytes. Their 2 trailing bits must be 0.
// psk_pair = HKDF(ikm=secret16, salt="tmuxde v2 pair psk", info=code_id, 32).

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const PAIR_CODE_ID_LENGTH = 4;
export const PAIR_SECRET_LENGTH = 16;
const SECRET_CHARS = 26;
export const PAIR_CODE_LENGTH = PAIR_CODE_ID_LENGTH + SECRET_CHARS;
const PAIR_PSK_SALT = "tmuxde v2 pair psk";

export interface PairCode {
  /** Four base32 characters, uppercase. Sent in the pair hello. */
  codeId: string;
  /** 16 secret bytes. Never sent. */
  secret: Bytes;
}

function base32Value(char: string): number {
  return ALPHABET.indexOf(char);
}

/**
 * Parses a pair code as typed by a person. Accepts lowercase, spaces and
 * hyphens. Returns null when the code is not well formed.
 */
export function parsePairCode(input: string): PairCode | null {
  const text = input.replace(/[\s-]/g, "").toUpperCase();
  if (text.length !== PAIR_CODE_LENGTH) return null;
  for (const char of text) if (base32Value(char) < 0) return null;
  const codeId = text.slice(0, PAIR_CODE_ID_LENGTH);
  const secret = new Uint8Array(PAIR_SECRET_LENGTH);
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const char of text.slice(PAIR_CODE_ID_LENGTH)) {
    buffer = ((buffer << 5) | base32Value(char)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      secret[index++] = (buffer >> bits) & 0xff;
    }
  }
  // 26 characters hold 130 bits. The 2 left over must be zero.
  if (index !== PAIR_SECRET_LENGTH || bits !== 2 || (buffer & 0b11) !== 0) {
    secret.fill(0);
    return null;
  }
  return { codeId, secret };
}

/** Encodes a code as 30 uppercase characters without grouping. */
export function encodePairCode(code: PairCode): string {
  if (code.secret.length !== PAIR_SECRET_LENGTH)
    throw new RangeError("pair secret must be 16 bytes");
  if (!/^[A-Z2-7]{4}$/.test(code.codeId))
    throw new RangeError("pair code ID must be 4 base32 chars");
  let out = code.codeId;
  let buffer = 0;
  let bits = 0;
  for (const byte of code.secret) {
    buffer = ((buffer << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >> bits) & 0x1f];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 0x1f];
  return out;
}

/**
 * Encodes a code for display, as `tmuxde pair` prints it: six groups of
 * five characters joined by hyphens.
 */
export function formatPairCode(code: PairCode): string {
  return (encodePairCode(code).match(/.{1,5}/g) ?? []).join("-");
}

/** psk_pair for a parsed code. */
export function derivePairPsk(code: PairCode): Promise<Bytes> {
  return hkdf(code.secret, PAIR_PSK_SALT, utf8(code.codeId), 32);
}
