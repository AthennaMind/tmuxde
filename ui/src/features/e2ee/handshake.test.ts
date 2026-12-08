import { describe, expect, it } from "vitest";
import { type Bytes, concatBytes, constantTimeEqual, toHex, utf8 } from "./bytes";
import {
  Alert,
  type AlertCode,
  Channel,
  FrameKind,
  HEADER_LENGTH,
  SealError,
  buildAlertFrame,
  buildFrame,
  encodeHeader,
  parseFrame,
} from "./frame";
import { createHello, deriveHubPsk } from "./handshake";
import { hkdf, hkdfExpand, hkdfExtract, hmacSha256, sha256 } from "./kdf";
import { derivePairPsk } from "./pairCode";
import { RecordOpener, RecordSealer } from "./record";
import {
  type HybridKeyPair,
  decapsulate,
  deviceIdHex,
  encapsulate,
  fingerprint,
  generateKeyPair,
  keyId,
} from "./xwing";

// In-test responder. It follows the wire spec independently of the
// initiator code paths, using only the shared primitives.

const LABEL = "tmuxde-seal-v2";
const text = new TextDecoder();

interface Schedule {
  th: Bytes;
  tsI: Bytes;
  tsR: Bytes;
  tagI: Bytes;
  tagR: Bytes;
}

async function schedule(transcript: Uint8Array, ikm: Uint8Array): Promise<Schedule> {
  const th = await sha256(transcript);
  const prk = await hkdfExtract(th, ikm);
  const kcI = await hkdfExpand(prk, "tmuxde v2 confirm i", 32);
  const kcR = await hkdfExpand(prk, "tmuxde v2 confirm r", 32);
  return {
    th,
    tsI: await hkdfExpand(prk, "tmuxde v2 c2s", 32),
    tsR: await hkdfExpand(prk, "tmuxde v2 s2c", 32),
    tagI: await hmacSha256(kcI, th),
    tagR: await hmacSha256(kcR, th),
  };
}

async function respondDevice(
  hello: Uint8Array,
  node: HybridKeyPair,
  devices: Map<string, Uint8Array>,
): Promise<{ reply: Bytes; keys: Schedule } | { alert: AlertCode }> {
  const frame = parseFrame(hello);
  expect(frame.channel).toBe(Channel.node);
  expect(frame.kind).toBe(FrameKind.hello);
  const p = frame.payload;
  expect(p).toHaveLength(2377);
  expect(p[0]).toBe(1);
  if (!constantTimeEqual(p.subarray(1, 9), await keyId(node.publicKey))) {
    return { alert: Alert.nodeKey };
  }
  if (devices.size === 0) return { alert: Alert.unpaired };
  const pkE = p.subarray(9, 9 + 1216);
  const ctA = p.subarray(1225, 1225 + 1120);
  const sealedId = p.subarray(2345);
  const ssA = await decapsulate(ctA, node.privateKey);
  const sealedPart = frame.bytes.subarray(0, HEADER_LENGTH + 2345);
  const salt = await sha256(
    concatBytes(utf8(LABEL), sealedPart, await fingerprint(node.publicKey)),
  );
  const kId = await hkdf(ssA, salt, "tmuxde v2 device id", 32);
  const aes = await crypto.subtle.importKey("raw", kId, "AES-GCM", false, ["decrypt"]);
  let idHex: string;
  try {
    const id = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(12), additionalData: sealedPart },
      aes,
      sealedId,
    );
    idHex = toHex(new Uint8Array(id));
  } catch {
    return { alert: Alert.unknownDevice };
  }
  const pkD = devices.get(idHex);
  if (!pkD) return { alert: Alert.unknownDevice };
  const encD = await encapsulate(pkD);
  const encE = await encapsulate(pkE);
  const replyNoTag = buildFrame(
    Channel.node,
    FrameKind.reply,
    concatBytes(Uint8Array.of(1), encD.ciphertext, encE.ciphertext),
  );
  const keys = await schedule(
    concatBytes(
      utf8(LABEL),
      hello,
      replyNoTag,
      await fingerprint(node.publicKey),
      await fingerprint(pkD),
    ),
    concatBytes(ssA, encD.sharedSecret, encE.sharedSecret),
  );
  return { reply: concatBytes(replyNoTag, keys.tagR), keys };
}

async function respondPsk(
  hello: Uint8Array,
  mode: 2 | 3,
  psk: Uint8Array,
): Promise<{ reply: Bytes; keys: Schedule }> {
  const frame = parseFrame(hello);
  const channel = mode === 3 ? Channel.hub : Channel.node;
  expect(frame.channel).toBe(channel);
  expect(frame.payload[0]).toBe(mode);
  const pkE = frame.payload.subarray(mode === 2 ? 5 : 1);
  expect(pkE).toHaveLength(1216);
  const enc = await encapsulate(pkE);
  const reply = buildFrame(
    channel,
    FrameKind.reply,
    concatBytes(Uint8Array.of(mode), enc.ciphertext),
  );
  const keys = await schedule(
    concatBytes(utf8(LABEL), hello, reply),
    concatBytes(enc.sharedSecret, psk),
  );
  return { reply, keys };
}

async function reason(promise: Promise<unknown>): Promise<SealError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SealError);
    return error as SealError;
  }
  throw new Error("expected SealError");
}

describe("device handshake", () => {
  it("completes and carries data both ways", async () => {
    const node = await generateKeyPair();
    const device = await generateKeyPair();
    const devices = new Map([[await deviceIdHex(device.publicKey), device.publicKey]]);

    const { hello, state } = await createHello({
      mode: "device",
      nodePublicKey: node.publicKey,
      device,
    });
    expect(hello).toHaveLength(HEADER_LENGTH + 2377);
    expect(toHex(hello.subarray(0, HEADER_LENGTH))).toBe("0201010000000000000000");

    const response = await respondDevice(hello, node, devices);
    if (!("reply" in response)) throw new Error(`unexpected alert ${response.alert}`);
    const result = await state.onReply(response.reply);
    const session = result.session;
    if (!session) throw new Error("device mode must return the session");
    expect(session.mode).toBe("device");
    expect(session.sealer.nextSeq).toBe(1);
    expect(session.opener.expectedSeq).toBe(0);

    // Node checks the initiator confirm at seq 0 with exact bytes.
    const nodeOpener = new RecordOpener({
      channel: Channel.node,
      trafficSecret: response.keys.tsI,
      keepTrailingZeros: true,
    });
    expect(parseFrame(result.confirm).seq).toBe(0);
    expect(await nodeOpener.open(result.confirm)).toEqual(response.keys.tagI);

    const nodeSealer = new RecordSealer({
      channel: Channel.node,
      trafficSecret: response.keys.tsR,
    });
    const fromNode = await nodeSealer.seal(utf8('{"type":"hello"}'));
    expect(parseFrame(fromNode).seq).toBe(0);
    expect(text.decode(await session.opener.open(fromNode))).toBe('{"type":"hello"}');

    const fromBrowser = await session.sealer.seal(utf8('{"type":"ping"}'));
    expect(parseFrame(fromBrowser).seq).toBe(1);
    expect(text.decode(await nodeOpener.open(fromBrowser))).toBe('{"type":"ping"}');

    await expect(state.onReply(response.reply)).rejects.toMatchObject({ reason: "closed" });
    await expect(state.onConfirm(fromNode)).rejects.toMatchObject({ reason: "closed" });
  });

  it("rejects a reply with a bad node tag", async () => {
    const node = await generateKeyPair();
    const device = await generateKeyPair();
    const devices = new Map([[await deviceIdHex(device.publicKey), device.publicKey]]);
    const { hello, state } = await createHello({
      mode: "device",
      nodePublicKey: node.publicKey,
      device,
    });
    const response = await respondDevice(hello, node, devices);
    if (!("reply" in response)) throw new Error("unexpected alert");
    const reply = response.reply.slice();
    reply[reply.length - 1] = (reply[reply.length - 1] ?? 0) ^ 1;
    expect((await reason(state.onReply(reply))).reason).toBe("confirm");
  });

  it("does not finish when the node key is not the pinned one", async () => {
    const pinned = await generateKeyPair();
    const actual = await generateKeyPair();
    const device = await generateKeyPair();
    const { hello, state } = await createHello({
      mode: "device",
      nodePublicKey: pinned.publicKey,
      device,
    });
    const response = await respondDevice(hello, actual, new Map());
    expect(response).toEqual({ alert: Alert.nodeKey });
    const error = await reason(state.onReply(buildAlertFrame(Channel.node, Alert.nodeKey)));
    expect(error.reason).toBe("node-key");
    expect(error.alert).toBe(Alert.nodeKey);
  });

  it("is refused for an unknown device", async () => {
    const node = await generateKeyPair();
    const device = await generateKeyPair();
    const other = await generateKeyPair();
    const devices = new Map([[await deviceIdHex(other.publicKey), other.publicKey]]);
    const { hello, state } = await createHello({
      mode: "device",
      nodePublicKey: node.publicKey,
      device,
    });
    const response = await respondDevice(hello, node, devices);
    expect(response).toEqual({ alert: Alert.unknownDevice });
    expect(
      (await reason(state.onReply(buildAlertFrame(Channel.node, Alert.unknownDevice)))).reason,
    ).toBe("unknown-device");
  });

  it("binds the sealed device ID to the hello prefix", async () => {
    const node = await generateKeyPair();
    const device = await generateKeyPair();
    const devices = new Map([[await deviceIdHex(device.publicKey), device.publicKey]]);
    const { hello } = await createHello({ mode: "device", nodePublicKey: node.publicKey, device });
    const tampered = hello.slice();
    // Flip a byte of pk_E. The node still decapsulates ct_A, but the seal fails.
    tampered[HEADER_LENGTH + 20] = (tampered[HEADER_LENGTH + 20] ?? 0) ^ 1;
    expect(await respondDevice(tampered, node, devices)).toEqual({ alert: Alert.unknownDevice });
  });

  it("rejects malformed replies", async () => {
    const node = await generateKeyPair();
    const device = await generateKeyPair();
    const make = () => createHello({ mode: "device", nodePublicKey: node.publicKey, device });

    let { state } = await make();
    const short = buildFrame(Channel.node, FrameKind.reply, Uint8Array.of(1));
    expect((await reason(state.onReply(short))).reason).toBe("malformed");

    ({ state } = await make());
    const wrongChannel = buildFrame(Channel.hub, FrameKind.reply, new Uint8Array(2273));
    expect((await reason(state.onReply(wrongChannel))).reason).toBe("malformed");

    ({ state } = await make());
    const wrongMode = new Uint8Array(2273);
    wrongMode[0] = 2;
    expect(
      (await reason(state.onReply(buildFrame(Channel.node, FrameKind.reply, wrongMode)))).reason,
    ).toBe("malformed");
  });
});

describe("PSK handshakes", () => {
  it("pair mode confirms in order and carries data", async () => {
    const psk = await derivePairPsk({ codeId: "AB2C", secret: new Uint8Array(16).fill(5) });
    const { hello, state } = await createHello({ mode: "pair", codeId: "AB2C", psk });
    expect(hello).toHaveLength(HEADER_LENGTH + 1 + 4 + 1216);
    expect(text.decode(hello.subarray(HEADER_LENGTH + 1, HEADER_LENGTH + 5))).toBe("AB2C");

    const { reply, keys } = await respondPsk(hello, 2, psk);
    const result = await state.onReply(reply);
    expect(result.session).toBeUndefined();

    // Node checks the initiator confirm, then sends its own at seq 0.
    const nodeOpener = new RecordOpener({
      channel: Channel.node,
      trafficSecret: keys.tsI,
      keepTrailingZeros: true,
    });
    expect(await nodeOpener.open(result.confirm)).toEqual(keys.tagI);
    const nodeSealer = new RecordSealer({ channel: Channel.node, trafficSecret: keys.tsR });
    const nodeConfirm = await nodeSealer.seal(keys.tagR);
    const session = await state.onConfirm(nodeConfirm);

    const pairNode = await nodeSealer.seal(utf8('{"type":"pair:node"}'));
    expect(parseFrame(pairNode).seq).toBe(1);
    expect(session.opener.expectedSeq).toBe(1);
    expect(text.decode(await session.opener.open(pairNode))).toBe('{"type":"pair:node"}');
    const pairDevice = await session.sealer.seal(utf8('{"type":"pair:device"}'));
    expect(parseFrame(pairDevice).seq).toBe(1);
    expect(text.decode(await nodeOpener.open(pairDevice))).toBe('{"type":"pair:device"}');
  });

  it("hub mode fails confirm on a wrong token and reports the alert hint", async () => {
    const browserPsk = await deriveHubPsk("token-one");
    const hubPsk = await deriveHubPsk("token-two");
    const { hello, state } = await createHello({ mode: "hub", psk: browserPsk });
    expect(toHex(hello.subarray(0, HEADER_LENGTH + 1))).toBe("020001000000000000000003");

    const { reply, keys } = await respondPsk(hello, 3, hubPsk);
    const result = await state.onReply(reply);
    const hubOpener = new RecordOpener({
      channel: Channel.hub,
      trafficSecret: keys.tsI,
      keepTrailingZeros: true,
    });
    await expect(hubOpener.open(result.confirm)).rejects.toMatchObject({ reason: "decrypt" });

    const error = await reason(state.onConfirm(buildAlertFrame(Channel.hub, Alert.auth)));
    expect(error.reason).toBe("auth");
    expect(error.alert).toBe(Alert.auth);
  });

  it("hub mode rejects a wrong responder confirm", async () => {
    const psk = await deriveHubPsk("token");
    const { hello, state } = await createHello({ mode: "hub", psk });
    const { reply, keys } = await respondPsk(hello, 3, psk);
    await state.onReply(reply);
    const hubSealer = new RecordSealer({ channel: Channel.hub, trafficSecret: keys.tsR });
    const wrong = await hubSealer.seal(keys.tagI);
    expect((await reason(state.onConfirm(wrong))).reason).toBe("confirm");
    await expect(state.onConfirm(wrong)).rejects.toMatchObject({ reason: "closed" });
  });

  it("refuses application data before the responder confirm", async () => {
    const psk = await deriveHubPsk("token");
    const { hello, state } = await createHello({ mode: "hub", psk });
    const { reply, keys } = await respondPsk(hello, 3, psk);
    const result = await state.onReply(reply);
    expect(result.session).toBeUndefined();
    const hubSealer = new RecordSealer({ channel: Channel.hub, trafficSecret: keys.tsR });
    const early = await hubSealer.seal(utf8('{"type":"auth:success"}'));
    expect((await reason(state.onConfirm(early))).reason).toBe("confirm");
  });

  it("checks hello parameters", async () => {
    const psk = new Uint8Array(32);
    await expect(createHello({ mode: "pair", codeId: "ab2c", psk })).rejects.toThrow();
    await expect(createHello({ mode: "pair", codeId: "AB2", psk })).rejects.toThrow();
    await expect(createHello({ mode: "hub", psk: new Uint8Array(31) })).rejects.toThrow();
    const device = await generateKeyPair();
    await expect(
      createHello({ mode: "device", nodePublicKey: new Uint8Array(1215), device }),
    ).rejects.toThrow();
  });

  it("uses a header without seq for hello and reply", () => {
    expect(encodeHeader(Channel.node, FrameKind.reply)).toEqual(
      Uint8Array.of(2, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0),
    );
  });
});
