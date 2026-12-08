import type { ClientMessage, ServerMessage } from "@/protocol";
import type { StopReason } from "@/features/connection/wsClient";
import type { DeviceSocket } from "./deviceLink";

// Fake device sockets for tests. Production code never imports this.

type Status = DeviceSocket["status"];

/** A socket that connects when told and records what it sends. */
export class FakeSocket implements DeviceSocket {
  status: Status = "disconnected";
  stopReason: StopReason | null = null;
  sent: ClientMessage[] = [];
  disconnected = false;
  #messages = new Set<(message: ServerMessage) => void>();
  #statuses = new Set<(status: Status) => void>();
  #stops = new Set<(reason: StopReason) => void>();
  /** Answers every sent message, when set. */
  answer: ((message: ClientMessage) => ServerMessage | null) | null = null;

  constructor(readonly machineId: string) {}

  connect(): void {
    this.setStatus("connecting");
  }

  disconnect(): void {
    this.disconnected = true;
    this.setStatus("disconnected");
  }

  send(message: ClientMessage): void {
    this.sent.push(message);
    const reply = this.answer?.(message);
    if (reply) queueMicrotask(() => this.emit(reply));
  }

  onMessage(handler: (message: ServerMessage) => void): () => void {
    this.#messages.add(handler);
    return () => this.#messages.delete(handler);
  }

  onStatusChange(handler: (status: Status) => void): () => void {
    this.#statuses.add(handler);
    return () => this.#statuses.delete(handler);
  }

  onStop(handler: (reason: StopReason) => void): () => void {
    this.#stops.add(handler);
    return () => this.#stops.delete(handler);
  }

  setStatus(status: Status): void {
    this.status = status;
    for (const handler of this.#statuses) handler(status);
  }

  emit(message: ServerMessage): void {
    for (const handler of this.#messages) handler(message);
  }

  stop(reason: StopReason): void {
    this.stopReason = reason;
    for (const handler of this.#stops) handler(reason);
    this.setStatus("disconnected");
  }
}

/** Connects every socket as soon as it connects. */
export function autoConnect(socket: FakeSocket): void {
  socket.connect = () => {
    socket.setStatus("connecting");
    queueMicrotask(() => socket.setStatus("connected"));
  };
}
