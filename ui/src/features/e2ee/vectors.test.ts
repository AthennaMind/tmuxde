import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { concatBytes, fromHex, toHex, utf8 } from "./bytes";
import {
  decryptFileChunk,
  fileChunkCount,
  importFileKey,
  sealedChunkLength,
  sealedFileSize,
} from "./fileChunk";
import { type Channel, HEADER_LENGTH, S2C_MAX_PLAINTEXT, parseFrame } from "./frame";
import { type SealSession, createHello, deriveHubPsk, deriveStreamSecrets } from "./handshake";
import { hkdfExpand, hkdfExtract, hmacSha256, sha256 } from "./kdf";
import { derivePairPsk, parsePairCode } from "./pairCode";
import { RecordOpener, RecordSealer } from "./record";
import {
  CIPHERTEXT_LENGTH,
  PUBLIC_KEY_LENGTH,
  decapsulate,
  deviceIdHex,
  encapsulate,
  fingerprint,
  generateKeyPair,
  keyId,
} from "./xwing";

// Cross-language vectors. Go writes them into ui/src/protocol/fixtures/seal
// and both languages verify them byte for byte. All byte strings are
// lowercase hex. A missing file fails its suite.

const sealDir = fileURLToPath(new URL("../../protocol/fixtures/seal", import.meta.url));

function suite<T>(name: string, run: (vectors: T) => void): void {
  // readFileSync throws on a missing file, so the whole run fails.
  const vectors = JSON.parse(fs.readFileSync(path.join(sealDir, name), "utf8")) as T;
  describe(name, () => run(vectors));
}

const hex = (value: string) => fromHex(value);

interface KeySeedJson {
  mlkemSeed: string;
  x25519Secret: string;
}

interface EncapsSeedJson {
  mlkemRandom: string;
  x25519Secret: string;
}

const keySecrets = (k: KeySeedJson) => ({
  mlkemSeed: hex(k.mlkemSeed),
  x25519Secret: hex(k.x25519Secret),
});
const encapsRandom = (e: EncapsSeedJson) => ({
  mlkemRandom: hex(e.mlkemRandom),
  x25519Secret: hex(e.x25519Secret),
});

interface XWingVector {
  name: string;
  mlkemSeed: string;
  x25519Secret: string;
  publicKey: string;
  encapsMlkemRandom: string;
  encapsX25519Secret: string;
  ciphertext: string;
  sharedSecret: string;
}

suite<XWingVector[]>("xwing.json", (vectors) => {
  it("has vectors", () => expect(vectors.length).toBeGreaterThan(0));
  it.each(vectors.map((v) => [v.name, v] as const))("%s", async (_name, v) => {
    const pair = await generateKeyPair({
      mlkemSeed: hex(v.mlkemSeed),
      x25519Secret: hex(v.x25519Secret),
    });
    expect(toHex(pair.publicKey)).toBe(v.publicKey);
    const enc = await encapsulate(pair.publicKey, {
      mlkemRandom: hex(v.encapsMlkemRandom),
      x25519Secret: hex(v.encapsX25519Secret),
    });
    expect(toHex(enc.ciphertext)).toBe(v.ciphertext);
    expect(toHex(enc.sharedSecret)).toBe(v.sharedSecret);
    expect(toHex(await decapsulate(hex(v.ciphertext), pair.privateKey))).toBe(v.sharedSecret);
  });
});

interface RecordVector {
  name: string;
  ts: string;
  channel: number;
  frames: { seq: number; plaintext: string; frame: string }[];
}

suite<RecordVector[]>("record.json", (vectors) => {
  it("covers the epoch boundaries", () => {
    const seqs = new Set(vectors.flatMap((v) => v.frames.map((f) => f.seq)));
    for (const seq of [0, 1, 65535, 65536, 131072]) expect(seqs.has(seq)).toBe(true);
  });
  it.each(vectors.map((v) => [v.name, v] as const))("%s", async (_name, v) => {
    const channel = v.channel as Channel;
    for (const f of v.frames) {
      const options = {
        channel,
        trafficSecret: hex(v.ts),
        startSeq: f.seq,
        maxPlaintext: S2C_MAX_PLAINTEXT,
      };
      const sealed = await new RecordSealer(options).seal(hex(f.plaintext));
      expect(toHex(sealed), `seal seq ${f.seq}`).toBe(f.frame);
      const opener = new RecordOpener({ ...options, keepTrailingZeros: true });
      expect(toHex(await opener.open(hex(f.frame))), `open seq ${f.seq}`).toBe(f.plaintext);
      expect(parseFrame(hex(f.frame)).seq).toBe(f.seq);
    }
  });
});

interface FileVector {
  name: string;
  fileKey: string;
  fileId: string;
  size: number;
  chunks: {
    index: number;
    last: boolean | number;
    nonce: string;
    plaintext: string;
    sealed: string;
  }[];
}

suite<FileVector[]>("file.json", (vectors) => {
  it.each(vectors.map((v) => [v.name, v] as const))("%s", async (_name, v) => {
    const key = await importFileKey(hex(v.fileKey));
    const fileId = hex(v.fileId);
    expect(v.chunks).toHaveLength(fileChunkCount(v.size));
    let total = 0;
    for (const chunk of v.chunks) {
      const sealed = hex(chunk.sealed);
      total += sealed.length;
      expect(sealed).toHaveLength(sealedChunkLength(v.size, chunk.index));
      expect(toHex(sealed.subarray(0, 12))).toBe(chunk.nonce);
      expect(Boolean(chunk.last)).toBe(chunk.index === fileChunkCount(v.size) - 1);
      const plain = await decryptFileChunk({
        key,
        fileId,
        size: v.size,
        index: chunk.index,
        sealed,
      });
      expect(toHex(plain)).toBe(chunk.plaintext);
    }
    expect(total).toBe(sealedFileSize(v.size));
  });
});

interface StreamVector {
  name?: string;
  exporter: string;
  ticket: string;
  tsI: string;
  tsR: string;
}

suite<StreamVector | StreamVector[]>("stream.json", (data) => {
  const vectors = Array.isArray(data) ? data : [data];
  it.each(vectors.map((v, i) => [v.name ?? `stream ${i}`, v] as const))("%s", async (_name, v) => {
    const keys = await deriveStreamSecrets(hex(v.exporter), v.ticket);
    expect(toHex(keys.tsI)).toBe(v.tsI);
    expect(toHex(keys.tsR)).toBe(v.tsR);
  });
});

// Field names follow handshakeInputs in internal/seal/vectors_test.go.
interface HandshakeVector {
  name: string;
  mode: "device" | "pair" | "hub" | "control";
  inputs: {
    node?: KeySeedJson;
    device?: KeySeedJson;
    hub?: KeySeedJson;
    ephemeral: KeySeedJson;
    encaps: {
      ctA?: EncapsSeedJson;
      ctD?: EncapsSeedJson;
      ctH?: EncapsSeedJson;
      ctE: EncapsSeedJson;
    };
    deviceId?: string;
    codeId?: string;
    secret?: string;
    code?: string;
    authToken?: string;
    psk?: string;
  };
  hello: string;
  reply: string;
  th: string;
  tsI: string;
  tsR: string;
  tagI: string;
  tagR: string;
  exporter?: string;
  confirmI: string;
  confirmR?: string;
}

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`vector is missing ${what}`);
  return value;
}

// Checks the key schedule byte for byte through what the initiator emits
// and accepts. Secrets never leave the handshake, so ts_i and tag_i are
// proven by the exact confirm frame and ts_r by opening a frame sealed
// with the vector's ts_r.
async function expectSchedule(
  v: HandshakeVector,
  binding: Uint8Array,
  confirm: Uint8Array,
  session: SealSession,
): Promise<void> {
  const hello = hex(v.hello);
  const reply = hex(v.reply);
  const transcriptReply = v.mode === "device" ? reply.subarray(0, reply.length - 32) : reply;
  const th = await sha256(concatBytes(utf8("tmuxde-seal-v2"), hello, transcriptReply, binding));
  expect(toHex(th)).toBe(v.th);

  expect(toHex(confirm)).toBe(v.confirmI);
  const confirmOpener = new RecordOpener({
    channel: session.channel,
    trafficSecret: hex(v.tsI),
    keepTrailingZeros: true,
  });
  expect(toHex(await confirmOpener.open(confirm))).toBe(v.tagI);

  const message = utf8('{"type":"vector"}');
  const fromInitiator = await session.sealer.seal(message);
  const expectI = await new RecordSealer({
    channel: session.channel,
    trafficSecret: hex(v.tsI),
    startSeq: 1,
  }).seal(message);
  expect(toHex(fromInitiator)).toBe(toHex(expectI));

  const fromResponder = await new RecordSealer({
    channel: session.channel,
    trafficSecret: hex(v.tsR),
    startSeq: session.opener.expectedSeq,
    maxPlaintext: S2C_MAX_PLAINTEXT,
  }).seal(message);
  expect(toHex(await session.opener.open(fromResponder))).toBe(toHex(message));
  session.close();
}

// The responder side of a reply: each ciphertext must replay from its seed.
async function expectReplyCiphertext(
  reply: Uint8Array,
  offset: number,
  publicKey: Uint8Array,
  seed: EncapsSeedJson,
): Promise<void> {
  const enc = await encapsulate(publicKey, encapsRandom(seed));
  const start = HEADER_LENGTH + offset;
  expect(toHex(reply.subarray(start, start + CIPHERTEXT_LENGTH))).toBe(toHex(enc.ciphertext));
}

suite<HandshakeVector[]>("handshake.json", (vectors) => {
  it("covers every mode", () => {
    expect(new Set(vectors.map((v) => v.mode))).toEqual(
      new Set(["device", "pair", "hub", "control"]),
    );
  });

  const byMode = (mode: HandshakeVector["mode"]) =>
    vectors.filter((v) => v.mode === mode).map((v) => [v.name, v] as const);

  it.each(byMode("device"))("device: %s", async (_name, v) => {
    const node = await generateKeyPair(keySecrets(need(v.inputs.node, "node")));
    const device = await generateKeyPair(keySecrets(need(v.inputs.device, "device")));
    expect(await deviceIdHex(device.publicKey)).toBe(v.inputs.deviceId);
    const ephemeral = await generateKeyPair(keySecrets(v.inputs.ephemeral));

    const { hello, state } = await createHello(
      { mode: "device", nodePublicKey: node.publicKey, device },
      {
        ephemeral: keySecrets(v.inputs.ephemeral),
        nodeEncapsulation: encapsRandom(need(v.inputs.encaps.ctA, "encaps.ctA")),
      },
    );
    expect(toHex(hello)).toBe(v.hello);

    const reply = hex(v.reply);
    await expectReplyCiphertext(reply, 1, device.publicKey, need(v.inputs.encaps.ctD, "ctD"));
    await expectReplyCiphertext(
      reply,
      1 + CIPHERTEXT_LENGTH,
      ephemeral.publicKey,
      v.inputs.encaps.ctE,
    );
    expect(toHex(reply.subarray(reply.length - 32))).toBe(v.tagR);

    // onReply checks tag_r against its own schedule before it returns.
    const { confirm, session } = await state.onReply(reply);
    const binding = concatBytes(
      await fingerprint(node.publicKey),
      await fingerprint(device.publicKey),
    );
    await expectSchedule(v, binding, confirm, need(session ?? undefined, "device session"));
  });

  it.each([...byMode("pair"), ...byMode("hub")])("%s", async (_name, v) => {
    let params: Parameters<typeof createHello>[0];
    if (v.mode === "pair") {
      const code = parsePairCode(need(v.inputs.code, "code"));
      expect(code?.codeId).toBe(v.inputs.codeId);
      expect(toHex(code?.secret ?? new Uint8Array(0))).toBe(v.inputs.secret);
      const psk = await derivePairPsk(need(code ?? undefined, "parsed code"));
      expect(toHex(psk)).toBe(v.inputs.psk);
      params = { mode: "pair", codeId: need(v.inputs.codeId, "codeId"), psk };
    } else {
      const psk = await deriveHubPsk(need(v.inputs.authToken, "authToken"));
      expect(toHex(psk)).toBe(v.inputs.psk);
      params = { mode: "hub", psk };
    }
    const ephemeral = await generateKeyPair(keySecrets(v.inputs.ephemeral));
    const { hello, state } = await createHello(params, {
      ephemeral: keySecrets(v.inputs.ephemeral),
    });
    expect(toHex(hello)).toBe(v.hello);

    const reply = hex(v.reply);
    await expectReplyCiphertext(reply, 1, ephemeral.publicKey, v.inputs.encaps.ctE);
    const { confirm, session: early } = await state.onReply(reply);
    expect(early).toBeUndefined();

    // The responder confirm carries exactly tag_r under ts_r at seq 0.
    const confirmR = hex(need(v.confirmR, "confirmR"));
    const tagOpener = new RecordOpener({
      channel: state.channel,
      trafficSecret: hex(v.tsR),
      keepTrailingZeros: true,
    });
    expect(toHex(await tagOpener.open(confirmR))).toBe(v.tagR);
    const session = await state.onConfirm(confirmR);
    expect(session.opener.expectedSeq).toBe(1);
    expect(session.sealer.nextSeq).toBe(1);
    await expectSchedule(v, new Uint8Array(0), confirm, session);
  });

  // TypeScript has no control initiator. Replay its schedule with the
  // primitives so the exporter, and through it stream.json, is covered.
  it.each(byMode("control"))("control schedule: %s", async (_name, v) => {
    const hub = await generateKeyPair(keySecrets(need(v.inputs.hub, "hub")));
    const ephemeral = await generateKeyPair(keySecrets(v.inputs.ephemeral));
    const ctH = await encapsulate(hub.publicKey, encapsRandom(need(v.inputs.encaps.ctH, "ctH")));
    const hello = hex(v.hello);
    const payload = hello.subarray(HEADER_LENGTH);
    expect(payload[0]).toBe(4);
    expect(toHex(payload.subarray(1, 9))).toBe(toHex(await keyId(hub.publicKey)));
    expect(toHex(payload.subarray(9, 9 + PUBLIC_KEY_LENGTH))).toBe(toHex(ephemeral.publicKey));
    expect(toHex(payload.subarray(9 + PUBLIC_KEY_LENGTH))).toBe(toHex(ctH.ciphertext));

    const reply = hex(v.reply);
    const ctE = reply.subarray(HEADER_LENGTH + 1, HEADER_LENGTH + 1 + CIPHERTEXT_LENGTH);
    const ssE = await decapsulate(ctE, ephemeral.privateKey);
    const th = await sha256(
      concatBytes(
        utf8("tmuxde-seal-v2"),
        hello,
        reply.subarray(0, reply.length - 32),
        await fingerprint(hub.publicKey),
      ),
    );
    expect(toHex(th)).toBe(v.th);
    const prk = await hkdfExtract(th, concatBytes(ctH.sharedSecret, ssE));
    expect(toHex(await hkdfExpand(prk, "tmuxde v2 c2s", 32))).toBe(v.tsI);
    expect(toHex(await hkdfExpand(prk, "tmuxde v2 s2c", 32))).toBe(v.tsR);
    expect(toHex(await hkdfExpand(prk, "tmuxde v2 exporter", 32))).toBe(v.exporter);
    const kcR = await hkdfExpand(prk, "tmuxde v2 confirm r", 32);
    expect(toHex(await hmacSha256(kcR, th))).toBe(v.tagR);
    expect(toHex(reply.subarray(reply.length - 32))).toBe(v.tagR);
  });
});
