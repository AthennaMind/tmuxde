import { describe, expect, it } from "vitest";
import { fromHex, toHex, utf8 } from "./bytes";
import { hkdf } from "./kdf";
import { derivePairPsk, encodePairCode, parsePairCode } from "./pairCode";

// RFC 4648 base32 of 00 01 02 ... 0f is AAAQEAYEAUDAOCAJBIFQYDIOB4 plus "======".
const secret = fromHex("000102030405060708090a0b0c0d0e0f");
const code = "ABCDAAAQEAYEAUDAOCAJBIFQYDIOB4";

describe("pair code", () => {
  it("parses a code", () => {
    const parsed = parsePairCode(code);
    expect(parsed?.codeId).toBe("ABCD");
    expect(toHex(parsed?.secret ?? new Uint8Array(0))).toBe(toHex(secret));
  });

  it("accepts lowercase, spaces and hyphens", () => {
    const parsed = parsePairCode(" abcd-aaaq eaye-audao cajb-ifqy-dio b4 ");
    expect(parsed?.codeId).toBe("ABCD");
    expect(parsed?.secret).toEqual(secret);
  });

  it("round trips through encode", () => {
    const random = crypto.getRandomValues(new Uint8Array(16));
    const text = encodePairCode({ codeId: "Z7Q2", secret: random });
    expect(text).toHaveLength(30);
    expect(parsePairCode(text)).toEqual({ codeId: "Z7Q2", secret: random });
    expect(encodePairCode({ codeId: "ABCD", secret })).toBe(code);
  });

  it("rejects bad codes", () => {
    expect(parsePairCode("")).toBeNull();
    expect(parsePairCode(code.slice(0, 29))).toBeNull();
    expect(parsePairCode(`${code}A`)).toBeNull();
    expect(parsePairCode(code.replace("A", "1"))).toBeNull();
    expect(parsePairCode(code.replace("B4", "B8"))).toBeNull();
    // B5 sets one of the two trailing bits.
    expect(parsePairCode(code.replace(/B4$/, "B5"))).toBeNull();
    expect(parsePairCode(code.replace(/B4$/, "B7"))).toBeNull();
  });

  it("derives psk_pair with code ID as info", async () => {
    const parsed = parsePairCode(code);
    if (!parsed) throw new Error("code did not parse");
    const psk = await derivePairPsk(parsed);
    expect(psk).toEqual(await hkdf(secret, utf8("tmuxde v2 pair psk"), utf8("ABCD"), 32));
    const other = await derivePairPsk({ codeId: "ABCE", secret });
    expect(other).not.toEqual(psk);
  });
});
