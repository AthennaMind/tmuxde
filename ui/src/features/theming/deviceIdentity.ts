import {
  THEME_DEVICE_KEY_PATTERN,
  THEME_NAME_MAX_LENGTH,
  THEME_STRING_MAX_BYTES,
  isSafeThemeText,
  utf8Length,
} from "@/protocol";
import { defaultDeviceName } from "@/features/e2ee/pairing";

/**
 * Who this browser is in `themes.json` `devices`.
 *
 * The id is 16 random lower case hex characters, made once and kept in
 * localStorage. It names no person and no machine. The name is for people:
 * it starts as `defaultDeviceName()`, such as "Safari on iPhone", and can
 * be renamed in the Theming tab.
 *
 * A name passes the same rules as the hub: 1 to 64 characters, at most 128
 * bytes, and none of `; { } < > \` or `url(`. Those are removed on rename,
 * until none is left, since a removal can join a new `url(`.
 * When storage is blocked, the identity lives in memory for this page.
 */

export const DEVICE_IDENTITY_KEY = "tmuxde-theme-device";

export interface DeviceIdentity {
  id: string;
  name: string;
}

const UNSAFE_NAME_TEXT = /[;{}<>\\]|url\(/gi;

let memory: DeviceIdentity | null = null;
/** The stored text `memory` came from, so reads return the same object. */
let memoryText: string | null = null;
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function randomId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A name the themes document accepts. Unsafe text is removed, spaces are
 * collapsed and the length is capped. Empty means there is no usable name.
 */
export function cleanDeviceName(text: string): string {
  // One pass can join a new `url(`, as in `uurl(rl(`. Each pass shortens
  // the text, so this ends.
  let name = text;
  for (let next = name.replace(UNSAFE_NAME_TEXT, ""); next !== name;) {
    name = next;
    next = name.replace(UNSAFE_NAME_TEXT, "");
  }
  name = name.replace(/\s+/g, " ").trim();
  // Whole code points, so a cut never leaves half an emoji.
  const points = Array.from(name);
  if (points.length > THEME_NAME_MAX_LENGTH) name = points.slice(0, THEME_NAME_MAX_LENGTH).join("");
  while (name.length > THEME_NAME_MAX_LENGTH || utf8Length(name) > THEME_STRING_MAX_BYTES) {
    name = Array.from(name).slice(0, -1).join("");
  }
  name = name.trim();
  // The hub's rule, checked once more so no path can publish a name it refuses.
  return isSafeThemeText(name) ? name : "";
}

function fallbackName(): string {
  return cleanDeviceName(defaultDeviceName()) || "Browser";
}

/** True when `name` is the name this browser gets without a rename. */
export function isDefaultDeviceName(name: string): boolean {
  return name === fallbackName();
}

function parse(text: string | null): DeviceIdentity | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== "object") return null;
    const { id, name } = value as { id?: unknown; name?: unknown };
    if (typeof id !== "string" || !THEME_DEVICE_KEY_PATTERN.test(id)) return null;
    const clean = typeof name === "string" ? cleanDeviceName(name) : "";
    return { id, name: clean || fallbackName() };
  } catch {
    return null;
  }
}

function write(identity: DeviceIdentity): void {
  const text = JSON.stringify(identity);
  memory = identity;
  memoryText = text;
  try {
    storage()?.setItem(DEVICE_IDENTITY_KEY, text);
  } catch {
    // Full or blocked storage. The identity holds for this page.
  }
}

function readText(): string | null {
  try {
    return storage()?.getItem(DEVICE_IDENTITY_KEY) ?? null;
  } catch {
    return null;
  }
}

/**
 * This browser's identity. Made and stored on first use. The same object
 * comes back until it changes, so it works as a `useSyncExternalStore`
 * snapshot with `subscribeDeviceIdentity`.
 */
export function getDeviceIdentity(): DeviceIdentity {
  const text = readText();
  if (memory && text === memoryText) return memory;
  const stored = parse(text);
  if (stored) {
    memory = stored;
    memoryText = text;
    return stored;
  }
  if (memory) return memory;
  const identity = { id: randomId(), name: fallbackName() };
  write(identity);
  return identity;
}

/**
 * Give this device a new name. An empty or unusable name goes back to the
 * default. Returns the identity as stored.
 */
export function renameDevice(name: string): DeviceIdentity {
  const current = getDeviceIdentity();
  const next = { id: current.id, name: cleanDeviceName(name) || fallbackName() };
  if (next.name === current.name) return current;
  write(next);
  for (const listener of listeners) listener();
  return next;
}

/**
 * Drop this browser's identity, as Forget this device does. The next read
 * makes a new id, so this browser no longer matches its old `devices`
 * entry.
 */
export function forgetDeviceIdentity(): void {
  memory = null;
  memoryText = null;
  try {
    storage()?.removeItem(DEVICE_IDENTITY_KEY);
  } catch {
    // Blocked storage held no identity either.
  }
}

/** Called after a rename. Returns the unsubscribe function. */
export function subscribeDeviceIdentity(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetDeviceIdentityForTests(): void {
  memory = null;
  memoryText = null;
  listeners.clear();
}
