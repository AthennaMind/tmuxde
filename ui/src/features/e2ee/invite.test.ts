import { describe, expect, it, vi } from "vitest";
import { fromHex, toBase64, toHex, utf8 } from "./bytes";
import {
  FanOut,
  type FanOutTarget,
  createInvite,
  deriveInvitePsk,
  deriveInviteSecret,
  inviteMessage,
  inviteText,
} from "./invite";
import { derivePairPsk, parsePairCode } from "./pairCode";

// Invite vectors, also in PROTOCOL.md and the Go sealed tests:
// K = 00 01 ... 0f, code ID QR7T.
const K = fromHex("000102030405060708090a0b0c0d0e0f");
const VECTORS = [
  {
    machine: "local",
    secret: "7043426f1354b1f7b19b4d160c89861e",
    psk: "5f5e988de868217e599293472bdaba86e6a076d856b60424640b8f0ab5af67f6",
  },
  {
    machine: "alpha",
    secret: "7bebd7b1a32d4cc9854706ac34f41bcd",
    psk: "3bbd1cb7ca7557588696fb95b7f80d69a5bb78b49613f536e6bb81ce3953894e",
  },
];

/** HKDF-SHA256 straight from WebCrypto, apart from the code under test. */
async function webHkdf(ikm: Uint8Array, salt: string, info: string, length: number) {
  const key = await crypto.subtle.importKey("raw", new Uint8Array(ikm), "HKDF", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: utf8(salt), info: utf8(info) },
    key,
    length * 8,
  );
  return new Uint8Array(bits);
}

describe("invite", () => {
  it("makes a code ID and a 128 bit secret in pair code format", () => {
    const invite = createInvite();
    expect(invite.codeId).toMatch(/^[A-Z2-7]{4}$/);
    expect(invite.secret).toHaveLength(16);
    const text = inviteText(invite);
    expect(text).toMatch(/^[A-Z2-7]{5}(-[A-Z2-7]{5}){5}$/);
    expect(parsePairCode(text)).toEqual(invite);
    expect(createInvite().secret).not.toEqual(invite.secret);
  });

  it.each(VECTORS)("derives the share of $machine", async ({ machine, secret, psk }) => {
    const invite = { codeId: "QR7T", secret: new Uint8Array(K) };
    const share = await deriveInviteSecret(invite, machine);
    expect(toHex(share)).toBe(secret);
    expect(share).toEqual(await webHkdf(K, "tmuxde v2 invite", machine, 16));
    const pairPsk = await deriveInvitePsk(invite, machine);
    expect(toHex(pairPsk)).toBe(psk);
    // psk_m is the normal pair PSK of (code ID, secret_m).
    expect(pairPsk).toEqual(await derivePairPsk({ codeId: "QR7T", secret: share }));
    expect(await inviteMessage(invite, machine)).toEqual({
      type: "device:invite",
      codeId: "QR7T",
      psk: toBase64(fromHex(psk)),
    });
    // K stays as it was.
    expect(invite.secret).toEqual(K);
  });

  it("gives each machine its own PSK", async () => {
    const invite = createInvite();
    const a = await deriveInvitePsk(invite, "alpha");
    const b = await deriveInvitePsk(invite, "beta");
    expect(a).not.toEqual(b);
    expect(a).toHaveLength(32);
  });
});

describe("fan out", () => {
  const targets: FanOutTarget[] = [
    { id: "a", name: "Alpha", online: true },
    { id: "b", name: "Beta", online: false },
    { id: "c", name: "Gamma", online: true },
  ];

  it("runs online machines, keeps offline ones waiting and never runs again on its own", async () => {
    const run = vi.fn(async (target: FanOutTarget) => {
      if (target.id === "c") throw new Error("nope");
    });
    const changes: string[][] = [];
    const fanOut = new FanOut({
      targets,
      run,
      describe: (_error, target) => `${target.name} failed`,
      onChange: (entries) => changes.push(entries.map((entry) => entry.state)),
    });
    expect(fanOut.entries.map((entry) => entry.state)).toEqual(["waiting", "offline", "waiting"]);
    await fanOut.start();
    expect(run).toHaveBeenCalledTimes(2);
    expect(fanOut.entries).toEqual([
      { id: "a", name: "Alpha", state: "done" },
      { id: "b", name: "Beta", state: "offline" },
      { id: "c", name: "Gamma", state: "failed", message: "Gamma failed" },
    ]);
    expect(changes[0]).toEqual(["working", "offline", "waiting"]);

    // Nothing happens until a retry.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(run).toHaveBeenCalledTimes(2);

    // A done machine is not run again.
    await fanOut.retry("a");
    expect(run).toHaveBeenCalledTimes(2);

    // Still offline: no run.
    await fanOut.retry("b", false);
    expect(run).toHaveBeenCalledTimes(2);
    expect(fanOut.entries[1]?.state).toBe("offline");

    run.mockImplementation(async () => {});
    await fanOut.retry("b", true);
    await fanOut.retry("c");
    expect(run).toHaveBeenCalledTimes(4);
    expect(fanOut.entries.map((entry) => entry.state)).toEqual(["done", "done", "done"]);
    expect(fanOut.entries[2]?.message).toBeUndefined();
  });

  it("ignores a retry while the machine runs", async () => {
    let release: () => void = () => {};
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const fanOut = new FanOut({
      targets: [{ id: "a", name: "Alpha", online: true }],
      run,
      describe: () => "failed",
    });
    const started = fanOut.start();
    await fanOut.retry("a");
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await started;
    expect(fanOut.entries[0]?.state).toBe("done");
  });
});
