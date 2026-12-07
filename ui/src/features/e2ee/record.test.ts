import { describe, expect, it } from "vitest";
import { concatBytes, utf8 } from "./bytes";
import { Channel, FrameKind, SEAL_OVERHEAD, SealError, buildFrame, parseFrame } from "./frame";
import { OrderedQueue, RecordOpener, RecordSealer } from "./record";

const secret = new Uint8Array(32).fill(0x11);
const text = new TextDecoder();

function pair(
  options: { startSeq?: number; channel?: (typeof Channel)[keyof typeof Channel] } = {},
) {
  const channel = options.channel ?? Channel.node;
  return {
    sealer: new RecordSealer({ channel, trafficSecret: secret, startSeq: options.startSeq }),
    opener: new RecordOpener({ channel, trafficSecret: secret, startSeq: options.startSeq }),
  };
}

async function reason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SealError);
    return (error as SealError).reason;
  }
  throw new Error("expected SealError");
}

describe("record layer", () => {
  it("round trips in order", async () => {
    const { sealer, opener } = pair();
    const frames = await Promise.all(["a", "bb", "ccc"].map((m) => sealer.seal(utf8(m))));
    expect(frames.map((f) => parseFrame(f).seq)).toEqual([0, 1, 2]);
    expect(frames[0]).toHaveLength(1 + SEAL_OVERHEAD);
    expect(sealer.nextSeq).toBe(3);
    const opened = await Promise.all(frames.map((f) => opener.open(f)));
    expect(opened.map((p) => text.decode(p))).toEqual(["a", "bb", "ccc"]);
    expect(opener.expectedSeq).toBe(3);
  });

  it("strips trailing zero padding unless asked to keep it", async () => {
    const { sealer, opener } = pair();
    const padded = concatBytes(utf8('{"type":"ping"}'), new Uint8Array(5));
    const frame = await sealer.seal(padded);
    expect(text.decode(await opener.open(frame))).toBe('{"type":"ping"}');
    const keeper = new RecordOpener({
      channel: Channel.node,
      trafficSecret: secret,
      keepTrailingZeros: true,
    });
    expect(await keeper.open(frame)).toEqual(padded);
  });

  it("crosses key epochs the same way on both paths", async () => {
    const { sealer, opener } = pair({ startSeq: 65534 });
    const frames = [];
    for (const m of ["x", "y", "z"]) frames.push(await sealer.seal(utf8(m)));
    expect(frames.map((f) => parseFrame(f).seq)).toEqual([65534, 65535, 65536]);
    for (const [i, m] of ["x", "y", "z"].entries()) {
      expect(text.decode(await opener.open(frames[i] as Uint8Array))).toBe(m);
    }
    const direct = new RecordOpener({
      channel: Channel.node,
      trafficSecret: secret,
      startSeq: 65536,
    });
    expect(text.decode(await direct.open(frames[2] as Uint8Array))).toBe("z");

    // Same plaintext under epoch 0 and epoch 1 differs beyond the header.
    const early = await new RecordSealer({ channel: Channel.node, trafficSecret: secret }).seal(
      utf8("z"),
    );
    expect(early.subarray(11)).not.toEqual((frames[2] as Uint8Array).subarray(11));
  });

  it("rejects gaps, replays and reorders and stays closed", async () => {
    const { sealer, opener } = pair();
    const f0 = await sealer.seal(utf8("0"));
    const f1 = await sealer.seal(utf8("1"));
    expect(await reason(opener.open(f1))).toBe("sequence");
    expect(await reason(opener.open(f0))).toBe("closed");

    const second = pair();
    const g0 = await second.sealer.seal(utf8("0"));
    await second.opener.open(g0);
    expect(await reason(second.opener.open(g0))).toBe("sequence");
  });

  it("rejects tampering, wrong channel and wrong kind", async () => {
    const { sealer } = pair();
    const frame = await sealer.seal(utf8("hello"));

    const flipped = frame.slice();
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 1;
    expect(await reason(pair().opener.open(flipped))).toBe("decrypt");

    const header = frame.slice();
    header[1] = Channel.hub;
    expect(await reason(pair().opener.open(header))).toBe("malformed");
    const hubOpener = new RecordOpener({ channel: Channel.hub, trafficSecret: secret });
    expect(await reason(hubOpener.open(header))).toBe("decrypt");

    const truncated = frame.subarray(0, frame.length - 1);
    expect(await reason(pair().opener.open(truncated))).toBe("decrypt");
    expect(await reason(pair().opener.open(frame.subarray(0, 20)))).toBe("malformed");

    const alert = buildFrame(Channel.node, FrameKind.alert, Uint8Array.of(5));
    expect(await reason(pair().opener.open(alert))).toBe("malformed");

    const wrongKey = new RecordOpener({
      channel: Channel.node,
      trafficSecret: new Uint8Array(32).fill(0x12),
    });
    expect(await reason(wrongKey.open(frame))).toBe("decrypt");
  });

  it("enforces plaintext limits", async () => {
    const sealer = new RecordSealer({
      channel: Channel.node,
      trafficSecret: secret,
      maxPlaintext: 4,
    });
    expect(await reason(sealer.seal(new Uint8Array(5)))).toBe("limit");
    expect(sealer.nextSeq).toBe(0);
    const big = await new RecordSealer({ channel: Channel.node, trafficSecret: secret }).seal(
      new Uint8Array(5),
    );
    const opener = new RecordOpener({
      channel: Channel.node,
      trafficSecret: secret,
      maxPlaintext: 4,
    });
    expect(await reason(opener.open(big))).toBe("limit");
  });

  it("refuses to start at 2^40", () => {
    // Sealing near 2^40 would need 2^24 key updates first, so only the bound is checked here.
    // frame.test.ts covers the header side.
    expect(
      () => new RecordSealer({ channel: Channel.node, trafficSecret: secret, startSeq: 2 ** 40 }),
    ).toThrow();
    expect(
      () => new RecordOpener({ channel: Channel.node, trafficSecret: secret, startSeq: -1 }),
    ).toThrow();
  });

  it("fails after close", async () => {
    const { sealer, opener } = pair();
    sealer.close();
    opener.close();
    expect(await reason(sealer.seal(utf8("x")))).toBe("closed");
    expect(
      await reason(opener.open(buildFrame(Channel.node, FrameKind.data, new Uint8Array(16)))),
    ).toBe("closed");
  });
});

describe("OrderedQueue", () => {
  it("runs tasks one at a time in order", async () => {
    const queue = new OrderedQueue();
    const log: string[] = [];
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const results = await Promise.all([
      queue.run(async () => {
        log.push("a start");
        await delay(10);
        log.push("a end");
        return 1;
      }),
      queue
        .run(() => {
          log.push("b");
          throw new Error("b failed");
        })
        .catch(() => 2),
      queue.run(async () => {
        log.push("c");
        return 3;
      }),
    ]);
    expect(results).toEqual([1, 2, 3]);
    expect(log).toEqual(["a start", "a end", "b", "c"]);
  });
});
