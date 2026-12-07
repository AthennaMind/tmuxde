import { describe, expect, it } from "vitest";
import { fromHex, toHex, utf8 } from "./bytes";
import { hkdf, hkdfExpand, hkdfExtract, hmacSha256, sha256, sha3256 } from "./kdf";

describe("kdf", () => {
  it("matches RFC 5869 test case 1", async () => {
    const ikm = new Uint8Array(22).fill(0x0b);
    const salt = fromHex("000102030405060708090a0b0c");
    const info = fromHex("f0f1f2f3f4f5f6f7f8f9");
    const prk = await hkdfExtract(salt, ikm);
    expect(toHex(prk)).toBe("077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5");
    expect(toHex(await hkdfExpand(prk, info, 42))).toBe(
      "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865",
    );
  });

  it("matches RFC 5869 test case 3 with empty salt and info", async () => {
    const ikm = new Uint8Array(22).fill(0x0b);
    const prk = await hkdfExtract(new Uint8Array(0), ikm);
    expect(toHex(prk)).toBe("19ef24a32c717b167f33a91d6f648bdf96596776afdb6377ac434c1c293ccb04");
    expect(toHex(await hkdf(ikm, new Uint8Array(0), new Uint8Array(0), 42))).toBe(
      "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8",
    );
  });

  it("matches RFC 4231 HMAC-SHA256 test case 2", async () => {
    const mac = await hmacSha256(utf8("Jefe"), utf8("what do ya want for nothing?"));
    expect(toHex(mac)).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  });

  it("hashes with SHA-256 and SHA3-256", async () => {
    expect(toHex(await sha256(utf8("abc")))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(toHex(sha3256(utf8("abc")))).toBe(
      "3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532",
    );
  });

  it("rejects bad expand lengths", async () => {
    await expect(hkdfExpand(new Uint8Array(32), "x", 0)).rejects.toThrow();
    await expect(hkdfExpand(new Uint8Array(32), "x", 255 * 32 + 1)).rejects.toThrow();
  });
});
