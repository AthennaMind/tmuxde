import { describe, expect, it } from "vitest";
import {
  concatBytes,
  constantTimeEqual,
  fromBase64,
  fromHex,
  isAllZero,
  readU64,
  toBase64,
  toHex,
  u64,
} from "./bytes";

describe("bytes", () => {
  it("round trips hex", () => {
    const data = Uint8Array.of(0, 1, 0xab, 0xff);
    expect(toHex(data)).toBe("0001abff");
    expect(fromHex("0001ABff")).toEqual(data);
    expect(() => fromHex("abc")).toThrow();
    expect(() => fromHex("zz")).toThrow();
  });

  it("round trips base64", () => {
    const data = Uint8Array.of(0xfb, 0xff, 0x00, 0x10);
    expect(toBase64(data)).toBe("+/8AEA==");
    expect(fromBase64("+/8AEA==")).toEqual(data);
  });

  it("encodes u64 big-endian", () => {
    expect(toHex(u64(0))).toBe("0000000000000000");
    expect(toHex(u64(65536))).toBe("0000000000010000");
    expect(toHex(u64(2 ** 40))).toBe("0000010000000000");
    expect(toHex(u64(Number.MAX_SAFE_INTEGER))).toBe("001fffffffffffff");
    expect(readU64(u64(2 ** 40 + 7), 0)).toBe(2 ** 40 + 7);
    expect(() => u64(-1)).toThrow();
    expect(() => u64(0.5)).toThrow();
    expect(() => readU64(fromHex("0020000000000000"), 0)).toThrow();
  });

  it("compares and concatenates", () => {
    expect(constantTimeEqual(Uint8Array.of(1, 2), Uint8Array.of(1, 2))).toBe(true);
    expect(constantTimeEqual(Uint8Array.of(1, 2), Uint8Array.of(1, 3))).toBe(false);
    expect(constantTimeEqual(Uint8Array.of(1), Uint8Array.of(1, 0))).toBe(false);
    expect(concatBytes(Uint8Array.of(1), new Uint8Array(0), Uint8Array.of(2, 3))).toEqual(
      Uint8Array.of(1, 2, 3),
    );
    expect(isAllZero(new Uint8Array(4))).toBe(true);
    expect(isAllZero(Uint8Array.of(0, 0, 1))).toBe(false);
  });
});
