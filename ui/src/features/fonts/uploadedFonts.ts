import { create } from "zustand";
import {
  FONT_FORMAT_MIME,
  FONT_HEAD_BYTES,
  UPLOADED_FONTS_MAX,
  checkFontFile,
  checkUploadName,
  defaultFamily,
  keptFileName,
  nameFacts,
  readTableFacts,
  resolveFace,
  type FontCheck,
  type UploadedFont,
} from "./fontFiles";
import { browserReadsFont, documentFaceRegistry, type FaceRegistry } from "./fontFaces";
import { indexedDbFontStorage, type FontStorage, type StoredFont } from "./fontStorage";

/**
 * Fonts uploaded on this device: the list, add, rename, remove and a
 * change event.
 *
 * `startUploadedFonts` reads the stored list after first paint and makes
 * every font a face CSS can use, without reading the files. Each action
 * writes IndexedDB first, then the faces, then the store, then tells
 * listeners and other tabs of this browser. Nothing here leaves the
 * browser: no upload reaches the server, settings or themes sync.
 *
 * Change events: `list` when fonts come, go or change name, with the
 * families involved; `loaded` when the browser finished loading a face,
 * because text used it. A terminal measures its cells once, so it listens
 * and measures again when its family shows up in either.
 */

export type UploadedFontsStatus = "idle" | "loading" | "ready" | "unavailable";

export interface UploadedFontsState {
  status: UploadedFontsStatus;
  /** Sorted by family, then style and weight. */
  fonts: readonly UploadedFont[];
  /** Ids of fonts whose file the browser could not read. */
  failed: readonly string[];
  /** Counts list changes, for caches that depend on the list. */
  revision: number;
}

export interface UploadedFontsChange {
  kind: "list" | "loaded";
  /** Families involved, as stored. A rename names the old and the new. */
  families: readonly string[];
}

/** What a picked file became: a stored font, or why not. */
export type AddOutcome =
  | { fileName: string; ok: true; font: UploadedFont }
  | { fileName: string; ok: false; reason: string };

/**
 * The last add's lines that still hold: errors, and fonts still listed
 * under the name they were added with. A remove or a rename drops its line.
 */
export function currentOutcomes(
  outcomes: readonly AddOutcome[],
  fonts: readonly UploadedFont[],
): AddOutcome[] {
  return outcomes.filter(
    (outcome) =>
      !outcome.ok ||
      fonts.some((font) => font.id === outcome.font.id && font.family === outcome.font.family),
  );
}

/** The browser parts the store works through. Tests pass their own. */
export interface UploadedFontsDeps {
  storage: FontStorage;
  /** Null where the page has no FontFace API. Fonts are listed but not drawn then. */
  faces: FaceRegistry | null;
  /** Whether the browser decodes the bytes as a font. */
  canRead: (bytes: ArrayBuffer) => Promise<boolean>;
  /** Tells other tabs of this browser that the list changed. */
  channel: Pick<BroadcastChannel, "postMessage" | "close" | "onmessage"> | null;
  now: () => number;
  newId: () => string;
}

const CHANNEL = "tmuxde-fonts";

const INITIAL: UploadedFontsState = { status: "idle", fonts: [], failed: [], revision: 0 };

export const useUploadedFontsStore = create<UploadedFontsState>(() => INITIAL);

interface Registered {
  font: UploadedFont;
  blob: Blob;
  dispose: () => void;
}

let deps: UploadedFontsDeps | null = null;
let started: Promise<void> | null = null;
const registered = new Map<string, Registered>();
const listeners = new Set<(change: UploadedFontsChange) => void>();
let queue: Promise<unknown> = Promise.resolve();

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The browser's parts, each built only when not given. */
function withBrowserDeps(given: Partial<UploadedFontsDeps>): UploadedFontsDeps {
  const has = (key: keyof UploadedFontsDeps) => key in given;
  return {
    storage: given.storage ?? indexedDbFontStorage(),
    faces: has("faces") ? (given.faces ?? null) : documentFaceRegistry(),
    canRead: given.canRead ?? browserReadsFont,
    channel: has("channel")
      ? (given.channel ?? null)
      : typeof BroadcastChannel === "function"
        ? new BroadcastChannel(CHANNEL)
        : null,
    now: given.now ?? Date.now,
    newId: given.newId ?? randomId,
  };
}

/** One action at a time, so counts and names stay right within a tab. */
function serial<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => {});
  return next;
}

function emit(change: UploadedFontsChange): void {
  for (const listener of listeners) {
    try {
      listener(change);
    } catch {}
  }
}

/**
 * Listen for fonts that come, go, change name or finish loading. Returns
 * the function that stops listening.
 */
export function onUploadedFontsChange(listener: (change: UploadedFontsChange) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function byFamily(a: UploadedFont, b: UploadedFont): number {
  return (
    a.family.localeCompare(b.family, undefined, { sensitivity: "base" }) ||
    a.style.localeCompare(b.style) ||
    a.weight.min - b.weight.min ||
    a.addedAt - b.addedAt
  );
}

function markFailed(id: string): void {
  const state = useUploadedFontsStore.getState();
  if (!registered.has(id) || state.failed.includes(id)) return;
  useUploadedFontsStore.setState({ failed: [...state.failed, id] });
}

function register(font: UploadedFont, blob: Blob): void {
  const dispose =
    deps?.faces?.add(font, blob, {
      loaded: () => emit({ kind: "loaded", families: [font.family] }),
      failed: () => markFailed(font.id),
    }) ?? (() => {});
  registered.set(font.id, { font, blob, dispose });
}

function unregister(id: string): void {
  registered.get(id)?.dispose();
  registered.delete(id);
}

/** Publish the registered fonts to the store, and tell listeners which families changed. */
function publish(families: readonly string[]): void {
  const fonts = [...registered.values()].map((entry) => entry.font).sort(byFamily);
  const state = useUploadedFontsStore.getState();
  useUploadedFontsStore.setState({
    fonts,
    failed: state.failed.filter((id) => registered.has(id)),
    revision: state.revision + 1,
  });
  emit({ kind: "list", families: [...new Set(families)] });
}

function tellOtherTabs(): void {
  try {
    deps?.channel?.postMessage("changed");
  } catch {}
}

function sameFace(a: UploadedFont, b: UploadedFont): boolean {
  return (
    a.family === b.family &&
    a.style === b.style &&
    a.format === b.format &&
    a.weight.min === b.weight.min &&
    a.weight.max === b.weight.max
  );
}

/**
 * Make the registered faces match the stored list. A font whose face
 * changed is registered again. Only the first 20 by age count.
 */
function reconcile(stored: readonly StoredFont[]): void {
  const kept = stored.slice(0, UPLOADED_FONTS_MAX);
  const next = new Map(kept.map((entry) => [entry.font.id, entry]));
  const families: string[] = [];
  let changed = false;
  for (const [id, entry] of registered) {
    const now = next.get(id);
    if (now && sameFace(now.font, entry.font)) {
      if (now.font.fileName !== entry.font.fileName) changed = true;
      entry.font = now.font;
      continue;
    }
    unregister(id);
    families.push(entry.font.family);
  }
  for (const entry of kept) {
    if (registered.has(entry.font.id)) continue;
    register(entry.font, entry.blob);
    families.push(entry.font.family);
  }
  if (families.length > 0 || changed) publish(families);
}

async function reload(): Promise<void> {
  if (!deps) return;
  reconcile(await deps.storage.list());
}

/**
 * Read the stored fonts and register them. Idempotent: later calls return
 * the first one's promise. It never blocks paint. The app starts it from
 * `fontsBoot.ts` after the first render.
 */
export function startUploadedFonts(overrides: Partial<UploadedFontsDeps> = {}): Promise<void> {
  if (started) return started;
  deps = withBrowserDeps(overrides);
  const channel = deps.channel;
  if (channel) {
    channel.onmessage = () => {
      void serial(reload).catch(() => {});
    };
  }
  useUploadedFontsStore.setState({ status: "loading" });
  started = serial(reload).then(
    () => {
      useUploadedFontsStore.setState({ status: "ready" });
    },
    () => {
      useUploadedFontsStore.setState({ status: "unavailable" });
    },
  );
  return started;
}

/** Take every face away and forget the list. For tests and hot reload. */
export function stopUploadedFonts(): void {
  for (const id of registered.keys()) unregister(id);
  deps?.channel?.close();
  deps = null;
  started = null;
  queue = Promise.resolve();
  listeners.clear();
  useUploadedFontsStore.setState(INITIAL);
}

/*
 * Dev only. A hot update runs this module again as a new copy. Vite runs
 * `dispose` only for the module that accepts the update, which this one is
 * not, so the old copy hands its stop over in `hot.data`. The new copy
 * stops it, and registers the faces again when the old one had started.
 */
if (import.meta.hot) {
  const data = import.meta.hot.data as { stopFonts?: () => boolean };
  const stopOld = data.stopFonts;
  data.stopFonts = () => {
    const running = started !== null;
    stopUploadedFonts();
    return running;
  };
  if (stopOld?.()) void startUploadedFonts();
}

async function ready(): Promise<UploadedFontsDeps | null> {
  await startUploadedFonts();
  return useUploadedFontsStore.getState().status === "ready" ? deps : null;
}

const UNAVAILABLE = "This browser does not let TmuxDE keep fonts. Private windows often block it.";

function storageError(error: unknown): string {
  return (error as { name?: unknown } | null)?.name === "QuotaExceededError"
    ? "This browser has no room left to keep the font."
    : "Unable to keep the font on this device. Try again.";
}

async function addOne(file: File, using: UploadedFontsDeps): Promise<AddOutcome> {
  const fileName = keptFileName(file.name);
  const failure = (reason: string): AddOutcome => ({ fileName, ok: false, reason });
  const fonts = [...registered.values()].map((entry) => entry.font);
  const head = new Uint8Array(await file.slice(0, FONT_HEAD_BYTES).arrayBuffer());
  const check = checkFontFile(file, head, fonts.length);
  if (!check.ok) return failure(check.reason);
  const format = check.value;
  const tables = await readTableFacts(head, format, file.size, async (offset, length) => {
    return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
  });
  const named = nameFacts(file.name);
  const face = resolveFace(tables, named);
  const bytes = await file.arrayBuffer();
  if (!(await using.canRead(bytes))) {
    return failure("This browser cannot read the font. The file may be damaged.");
  }
  const font: UploadedFont = {
    id: using.newId(),
    family: defaultFamily(named.family, face, fonts),
    ...face,
    format,
    size: file.size,
    addedAt: using.now(),
    fileName,
  };
  const blob = new Blob([bytes], { type: FONT_FORMAT_MIME[format] });
  try {
    if (!(await using.storage.add(font, blob, UPLOADED_FONTS_MAX))) {
      return failure(`This device keeps at most ${UPLOADED_FONTS_MAX} fonts. Remove one first.`);
    }
  } catch (error) {
    return failure(storageError(error));
  }
  register(font, blob);
  publish([font.family]);
  return { fileName, ok: true, font };
}

/**
 * Check and keep picked or dropped files, one at a time. Each file gets
 * its own outcome, so one bad file does not stop the rest.
 */
export function addUploadedFonts(files: readonly File[]): Promise<AddOutcome[]> {
  return (async () => {
    const using = await ready();
    if (!using) {
      return files.map((file) => ({
        fileName: keptFileName(file.name),
        ok: false as const,
        reason: UNAVAILABLE,
      }));
    }
    return serial(async () => {
      const outcomes: AddOutcome[] = [];
      for (const file of files) {
        try {
          outcomes.push(await addOne(file, using));
        } catch {
          outcomes.push({
            fileName: keptFileName(file.name),
            ok: false,
            reason: "Unable to read the file.",
          });
        }
      }
      if (outcomes.some((outcome) => outcome.ok)) tellOtherTabs();
      return outcomes;
    });
  })();
}

/** Give a stored font another family name. The name rule and collisions apply. */
export function renameUploadedFont(id: string, text: string): Promise<FontCheck<string>> {
  return (async () => {
    const using = await ready();
    if (!using) return { ok: false as const, reason: UNAVAILABLE };
    return serial(async (): Promise<FontCheck<string>> => {
      const entry = registered.get(id);
      if (!entry) return { ok: false, reason: "This font is gone." };
      const fonts = [...registered.values()].map((item) => item.font);
      const check = checkUploadName(text, entry.font, fonts);
      if (!check.ok || check.value === entry.font.family) return check;
      const before = entry.font.family;
      const next = { ...entry.font, family: check.value };
      try {
        if (!(await using.storage.update(next))) {
          await reload();
          return { ok: false, reason: "This font is gone." };
        }
      } catch (error) {
        return { ok: false, reason: storageError(error) };
      }
      unregister(id);
      register(next, entry.blob);
      publish([before, next.family]);
      tellOtherTabs();
      return check;
    });
  })();
}

/** Delete a stored font and its face. */
export function removeUploadedFont(id: string): Promise<boolean> {
  return (async () => {
    const using = await ready();
    if (!using) return false;
    return serial(async () => {
      const entry = registered.get(id);
      try {
        await using.storage.remove(id);
      } catch {
        return false;
      }
      if (!entry) return true;
      unregister(id);
      publish([entry.font.family]);
      tellOtherTabs();
      return true;
    });
  })();
}

/** Uploaded family names, one per family, sorted. */
export function uploadedFamilies(fonts: readonly UploadedFont[]): string[] {
  const seen = new Map<string, string>();
  for (const font of fonts) {
    const key = font.family.toLowerCase();
    if (!seen.has(key)) seen.set(key, font.family);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

/** True when a font uploaded on this device has the family. CSS matches without ASCII case. */
export function isUploadedFamily(family: string): boolean {
  const key = family.trim().toLowerCase();
  return useUploadedFontsStore.getState().fonts.some((font) => font.family.toLowerCase() === key);
}
