import { describe, expect, it } from "vitest";
import { fromHex, toHex } from "./bytes";
import {
  Alert,
  Channel,
  FrameKind,
  MAX_FRAME_LENGTH,
  SEQ_LIMIT,
  SealError,
  alertError,
  buildAlertFrame,
  buildFrame,
  encodeHeader,
  parseAlert,
  parseFrame,
} from "./frame";

function expectSealError(fn: () => unknown, reason: SealError["reason"]) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SealError);
    expect((error as SealError).reason).toBe(reason);
    return;
  }
  throw new Error("expected SealError");
}

describe("frame", () => {
  it("encodes the 11 byte header", () => {
    expect(toHex(encodeHeader(Channel.node, FrameKind.data, 65536))).toBe("0201030000000000010000");
    expect(toHex(encodeHeader(Channel.hub, FrameKind.hello))).toBe("0200010000000000000000");
    expect(() => encodeHeader(Channel.node, FrameKind.hello, 1)).toThrow();
    expect(() => encodeHeader(Channel.node, FrameKind.data, SEQ_LIMIT)).toThrow();
  });

  it("parses a frame", () => {
    const frame = parseFrame(buildFrame(Channel.stream, FrameKind.data, Uint8Array.of(9, 8), 5));
    expect(frame.channel).toBe(Channel.stream);
    expect(frame.kind).toBe(FrameKind.data);
    expect(frame.seq).toBe(5);
    expect(toHex(frame.header)).toBe("0203030000000000000005");
    expect(toHex(frame.payload)).toBe("0908");
    const fromBuffer = parseFrame(
      buildFrame(Channel.hub, FrameKind.reply, Uint8Array.of(3)).buffer,
    );
    expect(fromBuffer.kind).toBe(FrameKind.reply);
  });

  it("rejects malformed frames", () => {
    expectSealError(() => parseFrame(new Uint8Array(10)), "malformed");
    expectSealError(() => parseFrame(fromHex("0101030000000000000000")), "version");
    expectSealError(() => parseFrame(fromHex("0204030000000000000000")), "malformed");
    expectSealError(() => parseFrame(fromHex("0201050000000000000000")), "malformed");
    expectSealError(() => parseFrame(fromHex("0201000000000000000000")), "malformed");
    expectSealError(() => parseFrame(fromHex("0201010000000000000001")), "malformed");
    expectSealError(() => parseFrame(fromHex("0201030000010000000000")), "sequence");
    expectSealError(() => parseFrame(fromHex("02010300ffffffffffffff")), "sequence");
    expect(parseFrame(fromHex("020103000000ffffffffff")).seq).toBe(SEQ_LIMIT - 1);
    const big = new Uint8Array(MAX_FRAME_LENGTH + 1);
    big.set(fromHex("0201030000000000000000"));
    expectSealError(() => parseFrame(big), "limit");
    expect(parseFrame(big.subarray(0, MAX_FRAME_LENGTH)).payload).toHaveLength(
      MAX_FRAME_LENGTH - 11,
    );
  });

  it("builds and reads alerts", () => {
    const bytes = buildAlertFrame(Channel.node, Alert.nodeKey);
    expect(toHex(bytes)).toBe("020104000000000000000006");
    const frame = parseFrame(bytes);
    expect(parseAlert(frame)).toBe(Alert.nodeKey);
    const error = alertError(parseAlert(frame));
    expect(error.reason).toBe("node-key");
    expect(error.alert).toBe(6);

    expectSealError(() => parseAlert(parseFrame(fromHex("0201040000000000000000"))), "malformed");
    expectSealError(() => parseAlert(parseFrame(fromHex("020104000000000000000009"))), "malformed");
    expectSealError(
      () => parseAlert(parseFrame(fromHex("02010400000000000000000101"))),
      "malformed",
    );
  });

  it("maps every alert code", () => {
    const names = Object.values(Alert).map((code) => alertError(code).reason);
    expect(names).toEqual([
      "version",
      "unpaired",
      "unknown-device",
      "bad-code",
      "auth",
      "node-key",
      "handshake",
      "busy",
    ]);
  });
});
