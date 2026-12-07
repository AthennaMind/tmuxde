import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DirectTransport } from "./transport";

/** Minimal WebSocket stand-in the tests drive by hand. */
class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeSocket[] = [];

  readyState = FakeSocket.CONNECTING;
  binaryType = "blob";
  bufferedAmount = 0;
  sent: unknown[] = [];
  closed = false;

  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: unknown) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.();
  }

  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
}

const latest = () => FakeSocket.instances[FakeSocket.instances.length - 1]!;

function handlers() {
  const opened: number[] = [];
  const messages: ArrayBuffer[] = [];
  const closes: number[] = [];
  return {
    onOpen: () => opened.push(1),
    onMessage: (frame: ArrayBuffer) => messages.push(frame),
    onClose: () => closes.push(1),
    opened,
    messages,
    closes,
  };
}

beforeEach(() => {
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
});

afterEach(() => vi.unstubAllGlobals());

describe("DirectTransport", () => {
  it("moves binary frames in both directions", () => {
    const h = handlers();
    const t = new DirectTransport("ws://relay.test/_relay");
    t.connect(h);
    expect(latest().binaryType).toBe("arraybuffer");
    latest().open();
    expect(h.opened).toHaveLength(1);

    const frame = Uint8Array.of(2, 0, 1);
    t.send(frame);
    expect(latest().sent).toEqual([frame]);

    const inbound = Uint8Array.of(2, 1, 3).buffer;
    latest().onmessage?.({ data: inbound });
    expect(h.messages).toEqual([inbound]);
  });

  it("closes on a text frame and reports the close once", () => {
    const h = handlers();
    const t = new DirectTransport("ws://relay.test/_relay");
    t.connect(h);
    const ws = latest();
    ws.open();
    ws.onmessage?.({ data: '{"type":"pong","timestamp":1}' });
    expect(h.messages).toEqual([]);
    expect(h.closes).toHaveLength(1);
    expect(ws.closed).toBe(true);
    expect(t.isOpen).toBe(false);
    // The detached socket's own close event stays quiet.
    ws.onclose?.();
    expect(h.closes).toHaveLength(1);
  });

  it("drops sends before the socket is open", () => {
    const t = new DirectTransport("ws://relay.test/_relay");
    t.connect(handlers());
    t.send(Uint8Array.of(1));
    expect(latest().sent).toEqual([]);
  });

  it("detaches on close so a late event cannot call back", () => {
    const h = handlers();
    const t = new DirectTransport("ws://relay.test/_relay");
    t.connect(h);
    const ws = latest();
    ws.open();

    t.close();
    // A real browser can still deliver these after close().
    ws.onclose?.();
    ws.onmessage?.({ data: new ArrayBuffer(4) });
    expect(h.closes).toHaveLength(0);
    expect(h.messages).toEqual([]);
  });

  it("reports a construction failure as a close", () => {
    vi.stubGlobal(
      "WebSocket",
      class {
        constructor() {
          throw new Error("blocked");
        }
      },
    );
    const h = handlers();
    new DirectTransport("ws://relay.test/_relay").connect(h);
    expect(h.closes).toHaveLength(1);
  });

  it("exposes the socket's buffered amount for backpressure", () => {
    const t = new DirectTransport("ws://relay.test/_relay");
    t.connect(handlers());
    latest().open();
    latest().bufferedAmount = 4096;
    expect(t.bufferedAmount).toBe(4096);
  });
});
