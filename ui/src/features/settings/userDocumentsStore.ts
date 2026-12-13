import { create } from "zustand";
import { z } from "zod";
import {
  DeviceAppearance,
  THEME_DEVICES_MAX,
  THEME_DEVICE_KEY_PATTERN,
  THEMES_MAX,
  ThemeEntry,
  ThemesDocument,
  USER_DOCUMENT_EMPTY,
  USER_DOCUMENT_NAMES,
  UserSettingsDocument,
  type UserDocumentName,
} from "@/protocol";
import {
  getUserDocument,
  putUserDocument,
  type UserDocumentResult,
} from "@/features/connection/userDocumentsApi";
import {
  validateSettingsDocument,
  type DocumentIssue,
  type SettingsDocument,
  type SettingsPatch,
} from "./settingsSchema";

/**
 * The hub's three user documents, `settings`, `keybindings` and `themes`,
 * in one store.
 *
 * Text is kept exactly as the server holds it. Loads and saves for one
 * document run one at a time, so this browser never races its own `ifMatch`.
 * A copy of every document and its etag sits in localStorage, so settings,
 * bindings and themes apply before the first fetch and while offline.
 *
 * After every successful load or save the document goes to its sink. The
 * settings bridge registers the settings sink and applies the resolved
 * values to the stores. The keymap registers the keybindings sink. The
 * theming feature registers the themes sink. Sinks keep this file free of
 * imports from those features.
 *
 * State and cache are recorded before a sink runs. A sink that throws is
 * reported on its own and never stops a load or save.
 *
 * Conflict: a `STALE` answer reloads the server copy, which wins and
 * applies. Status turns `conflict` until `dismissConflict` or the next save.
 *
 * `updateSettings` waits out a short pause before it saves, so a change is
 * on the hub soon after it is made. `flushSettingsSave` ends the pause
 * early, for a hidden page or an unmount. When no other request for
 * settings runs and the hub socket is connected, it hands the save to the
 * socket before it returns, so a sign-out that drops the token right after
 * cannot stop it.
 *
 * Themes work the same way with `updateThemesDocument` and
 * `flushThemesSave`, with one difference. A change is a pure mutation of
 * the parsed document, not a patch. A `STALE` answer reloads the server copy
 * and applies the same mutations to it once more. Only a second `STALE`
 * turns the status to `conflict`. Until a save ends, every server copy the
 * sink gets carries its mutations, so the sink never shows the document
 * without the local change. The copy that wins a final conflict comes
 * without them.
 *
 * A themes file edited in a shell can hold parts the hub refuses. A save
 * writes the document without them only when a caller asks for `repair`,
 * after the user confirmed. Other saves, such as this device's published
 * appearance, refuse to touch such a file, so nothing is deleted in the
 * background.
 */

export const USER_DOCUMENTS_CACHE_KEY = "tmuxde-user-documents";
export const SETTINGS_SAVE_DELAY_MS = 400;
export const THEMES_SAVE_DELAY_MS = 400;
export const CONFLICT_MESSAGE = "Settings changed in another browser";
export const THEMES_CONFLICT_MESSAGE = "Themes changed in another browser";

/** The message for a save that lost to a change from another browser. */
export function conflictMessage(name: UserDocumentName): string {
  return name === "themes" ? THEMES_CONFLICT_MESSAGE : CONFLICT_MESSAGE;
}

/**
 * Id of the toast the sync shows when a save of `name` loses to another
 * browser or fails. A caller that tells the same failure in its own words
 * passes this id, so its toast replaces that one instead of stacking.
 */
export function documentToastId(name: UserDocumentName, outcome: SaveOutcome): string {
  return outcome === "conflict" ? "user-documents-conflict" : `user-documents-error-${name}`;
}

export type UserDocumentStatus = "idle" | "loading" | "ready" | "saving" | "conflict" | "error";

export interface UserDocumentState {
  /** Raw document text, as stored on the hub. */
  text: string;
  /** Etag of `text`. Null until a load or the cache provides one. */
  etag: string | null;
  status: UserDocumentStatus;
  lastError: string | null;
}

export type SaveOutcome = "saved" | "unchanged" | "conflict" | "invalid" | "error";

interface UserDocumentsStore {
  documents: Record<UserDocumentName, UserDocumentState>;
  /** Fetch the server copy. True when it arrived. */
  load: (name: UserDocumentName) => Promise<boolean>;
  /** Replace the whole document. Skips the request when the text is the same. */
  save: (name: UserDocumentName, text: string) => Promise<SaveOutcome>;
  /** Patch settings keys. Undefined deletes a key. Saves after a pause. */
  updateSettings: (patch: SettingsPatch) => void;
  /** A `settings:changed` broadcast. Reloads unless the etag is known. */
  noteChanged: (name: UserDocumentName, etag: string) => Promise<void>;
  /** Apply the cached copies. True when anything was cached. */
  hydrateFromCache: () => boolean;
  /** Back to ready after the user saw the server copy win. */
  dismissConflict: (name: UserDocumentName) => void;
}

/** One value per document name. */
function perDocument<T>(make: (name: UserDocumentName) => T): Record<UserDocumentName, T> {
  const entries = USER_DOCUMENT_NAMES.map((name) => [name, make(name)] as const);
  return Object.fromEntries(entries) as Record<UserDocumentName, T>;
}

function emptyDocument(name: UserDocumentName): UserDocumentState {
  return {
    text: USER_DOCUMENT_EMPTY[name],
    etag: null,
    status: "idle",
    lastError: null,
  };
}

function emptyDocuments(): Record<UserDocumentName, UserDocumentState> {
  return perDocument(emptyDocument);
}

type SettingsSink = (document: SettingsDocument) => void;
type KeybindingsSink = (text: string) => void;
/**
 * Takes the themes document with its invalid parts dropped, and an issue
 * for each dropped part.
 */
export type ThemesSink = (document: ThemesDocument, issues: DocumentIssue[]) => void;
/**
 * A change to the themes document. It gets a copy of the current document
 * and returns the next one. It may run more than once, so it must not have
 * side effects.
 */
export type ThemesMutation = (document: ThemesDocument) => ThemesDocument;

export interface ThemesUpdateOptions {
  /**
   * Save even when the stored file has parts the hub refuses, without those
   * parts. Only for a change the user confirmed. Without it such a file is
   * left alone and the save ends `invalid`.
   */
  repair?: boolean;
}

/** The mutations of one flush. `shown` turns true once a delivery applied them. */
interface ThemesBatch {
  readonly mutations: readonly ThemesMutation[];
  shown: boolean;
  /** One of the mutations asked for `repair`. */
  readonly repair: boolean;
}

let settingsSink: SettingsSink | null = null;
let keybindingsSink: KeybindingsSink | null = null;
let themesSink: ThemesSink | null = null;

/** Bumped by the test reset, so work from before it cannot land after it. */
let epoch = 0;
let chains: Record<UserDocumentName, Promise<unknown>> = perDocument(() => Promise.resolve());
/** Tasks queued or running per document. Zero means its chain is idle. */
let busy: Record<UserDocumentName, number> = perDocument(() => 0);
let pendingPatch: SettingsPatch = {};
let timer: ReturnType<typeof setTimeout> | null = null;
let pendingThemes: ThemesMutation[] = [];
/** A delivery showed the waiting mutations. Their batch starts as shown. */
let pendingShown = false;
/** A waiting mutation asked for `repair`. */
let pendingRepair = false;
/**
 * Batches taken out of `pendingThemes` for a save that has not ended yet,
 * oldest first. A batch leaves right before the delivery that ends its save.
 */
let inflightThemes: ThemesBatch[] = [];
/** Callers of `updateThemesDocument` waiting for the save of their mutation. */
let themesWaiters: ((outcome: SaveOutcome) => void)[] = [];
let themesTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Run `task` after the earlier tasks of the document. With `now`, an idle
 * chain runs it at once instead of on the next tick, so its request starts
 * before the caller returns.
 */
function serial<T>(name: UserDocumentName, task: () => Promise<T>, now = false): Promise<T> {
  const at = epoch;
  const idle = busy[name] === 0;
  busy[name] += 1;
  const counted = async () => {
    try {
      return await task();
    } finally {
      if (at === epoch) busy[name] -= 1;
    }
  };
  const run = now && idle ? counted() : chains[name].then(counted);
  chains[name] = run.catch(() => undefined);
  return run;
}

function current(name: UserDocumentName): UserDocumentState {
  return useUserDocumentsStore.getState().documents[name];
}

function update(name: UserDocumentName, at: number, partial: Partial<UserDocumentState>): void {
  if (at !== epoch) return;
  useUserDocumentsStore.setState((state) => ({
    documents: { ...state.documents, [name]: { ...state.documents[name], ...partial } },
  }));
}

function jsonIssue(text: string): DocumentIssue | null {
  try {
    JSON.parse(text);
    return null;
  } catch (error) {
    const reason = error instanceof Error ? error.message : "parse error";
    return { severity: "error", message: `Invalid JSON: ${reason}` };
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Read settings text in two steps.
 *
 * The protocol schema checks the shape the hub accepts on save. Then
 * `validateSettingsDocument` checks each key against the registry. Both find
 * most problems, so a schema issue is added only for a key the registry check
 * found no error in. A file edited in a shell can fail the schema and still
 * apply its good keys. `valid` is false when the text is not a JSON object,
 * and the current values then stay.
 */
export function readSettingsText(text: string): {
  document: SettingsDocument;
  issues: DocumentIssue[];
  valid: boolean;
} {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "parse error";
    return {
      document: {},
      issues: [{ severity: "error", message: `Invalid JSON: ${reason}` }],
      valid: false,
    };
  }
  const shape = UserSettingsDocument.safeParse(data);
  const { document, issues } = validateSettingsDocument(shape.success ? shape.data : data);
  if (!isObject(data)) return { document, issues, valid: false };
  if (shape.success) return { document, issues, valid: true };

  const flagged = new Set(
    issues.filter((issue) => issue.severity === "error").map((issue) => issue.path),
  );
  for (const problem of shape.error.issues) {
    const [first] = problem.path;
    const path = typeof first === "string" ? first : undefined;
    if (flagged.has(path)) continue;
    flagged.add(path);
    issues.push({ severity: "error", message: problem.message, ...(path ? { path } : {}) });
  }
  return { document, issues, valid: true };
}

/**
 * A document with the unsaved patch on top. A reload that lands during the
 * pause before a save must not flip a value the user just changed.
 */
function withPendingPatch(document: SettingsDocument): SettingsDocument {
  const keys = Object.keys(pendingPatch);
  if (keys.length === 0) return document;
  const next = { ...document };
  for (const key of keys) {
    if (pendingPatch[key] === undefined) delete next[key];
    else next[key] = pendingPatch[key];
  }
  return next;
}

/** Text of an issue path such as `themes[0].colors`. */
function pathText(path: readonly PropertyKey[]): string | undefined {
  if (path.length === 0) return undefined;
  return path
    .map((part, index) =>
      typeof part === "number" ? `[${part}]` : index ? `.${String(part)}` : String(part),
    )
    .join("");
}

function issueAt(path: readonly PropertyKey[], message: string): DocumentIssue {
  const text = pathText(path);
  return { severity: "error", message, ...(text ? { path: text } : {}) };
}

/** Zod issues below `prefix`, each with `outcome` added to its message. */
function zodIssues(
  error: z.ZodError,
  prefix: readonly PropertyKey[],
  outcome: string,
): DocumentIssue[] {
  return error.issues.map((problem) =>
    issueAt([...prefix, ...problem.path], `${problem.message}. ${outcome}`),
  );
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

const THEME_CORE = ThemeEntry.pick({ id: true, name: true, scheme: true });

/**
 * One theme with its invalid blocks dropped. Null when id, name or scheme
 * is invalid, since the theme cannot be used without them.
 */
function repairTheme(
  raw: unknown,
  path: readonly PropertyKey[],
  issues: DocumentIssue[],
): ThemeEntry | null {
  const whole = ThemeEntry.safeParse(raw);
  if (whole.success) return whole.data;
  if (!isObject(raw)) {
    issues.push(issueAt(path, "Expected a theme object. It is ignored."));
    return null;
  }
  const core = THEME_CORE.safeParse({ id: raw.id, name: raw.name, scheme: raw.scheme });
  if (!core.success) {
    issues.push(...zodIssues(core.error, path, "This theme is ignored."));
    return null;
  }
  const shape = ThemeEntry.shape as Record<string, z.ZodType>;
  const theme: Record<string, unknown> = { ...core.data };
  for (const [key, value] of Object.entries(raw)) {
    if (key === "id" || key === "name" || key === "scheme") continue;
    // Own keys only, so `__proto__` or `constructor` never reach the shape.
    if (!hasOwn(shape, key)) {
      issues.push(issueAt([...path, key], "Unknown field. It is ignored."));
      continue;
    }
    const field = shape[key]!.safeParse(value);
    if (field.success) theme[key] = field.data;
    else issues.push(...zodIssues(field.error, [...path, key], `${key} is ignored.`));
  }
  return theme as ThemeEntry;
}

function repairThemeList(value: unknown, issues: DocumentIssue[]): ThemeEntry[] {
  if (!Array.isArray(value)) {
    issues.push(issueAt(["themes"], "Expected an array. Themes are ignored."));
    return [];
  }
  const kept: ThemeEntry[] = [];
  const ids = new Set<string>();
  value.forEach((raw, index) => {
    const path = ["themes", index];
    const theme = repairTheme(raw, path, issues);
    if (!theme) return;
    if (ids.has(theme.id)) {
      issues.push(
        issueAt([...path, "id"], `Duplicate theme id ${theme.id}. This theme is ignored.`),
      );
      return;
    }
    if (kept.length >= THEMES_MAX) {
      issues.push(issueAt(path, `More than ${THEMES_MAX} themes. This theme is ignored.`));
      return;
    }
    ids.add(theme.id);
    kept.push(theme);
  });
  return kept;
}

function repairDevices(value: unknown, issues: DocumentIssue[]): Record<string, DeviceAppearance> {
  const kept: Record<string, DeviceAppearance> = {};
  if (!isObject(value)) {
    issues.push(issueAt(["devices"], "Expected an object. Device choices are ignored."));
    return kept;
  }
  let count = 0;
  for (const [key, raw] of Object.entries(value)) {
    const path = ["devices", key];
    if (!THEME_DEVICE_KEY_PATTERN.test(key)) {
      issues.push(issueAt(path, "Not a device key. This device is ignored."));
      continue;
    }
    const device = DeviceAppearance.safeParse(raw);
    if (!device.success) {
      issues.push(...zodIssues(device.error, path, "This device is ignored."));
      continue;
    }
    if (count >= THEME_DEVICES_MAX) {
      issues.push(issueAt(path, `More than ${THEME_DEVICES_MAX} devices. This device is ignored.`));
      continue;
    }
    // The key pattern allows hex only, so this never sets a prototype.
    kept[key] = device.data;
    count += 1;
  }
  return kept;
}

export interface ThemesRead {
  /** The document with every invalid part dropped. It passes `ThemesDocument`. */
  document: ThemesDocument;
  /** One issue per dropped part. Empty when the hub would take the text. */
  issues: DocumentIssue[];
  /** False when the text is not a JSON object. The current themes then stay. */
  valid: boolean;
}

/**
 * Read themes text. Never throws.
 *
 * Text the hub would take passes through unchanged. A file edited in a shell
 * may break a rule. Then each part that breaks one is dropped with an issue,
 * and the rest applies: an unknown top level field, a theme without a valid
 * id, name or scheme, one invalid block of a theme, a duplicate id, a theme
 * past the limit, or an invalid device entry.
 */
export function readThemesText(text: string): ThemesRead {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "parse error";
    return {
      document: {},
      issues: [{ severity: "error", message: `Invalid JSON: ${reason}` }],
      valid: false,
    };
  }
  if (!isObject(data)) {
    return {
      document: {},
      issues: [{ severity: "error", message: "Themes must be a JSON object." }],
      valid: false,
    };
  }
  const whole = ThemesDocument.safeParse(data);
  if (whole.success) return { document: whole.data, issues: [], valid: true };

  const issues: DocumentIssue[] = [];
  const document: ThemesDocument = {};
  for (const key of Object.keys(data)) {
    if (key !== "themes" && key !== "devices") {
      issues.push(issueAt([key], "Unknown field. It is ignored."));
    }
  }
  if (hasOwn(data, "themes")) document.themes = repairThemeList(data.themes, issues);
  if (hasOwn(data, "devices")) document.devices = repairDevices(data.devices, issues);
  return { document, issues, valid: true };
}

/**
 * Apply mutations in order to a copy of `document`. The result must pass
 * `ThemesDocument`. A string is the reason it failed.
 */
function applyThemesMutations(
  document: ThemesDocument,
  mutations: readonly ThemesMutation[],
): ThemesDocument | string {
  let next = document;
  try {
    for (const mutate of mutations) next = mutate(structuredClone(next));
  } catch (error) {
    return error instanceof Error ? error.message : "Theme change failed";
  }
  const parsed = ThemesDocument.safeParse(next);
  if (parsed.success) return parsed.data;
  const [first] = parsed.error.issues;
  const path = first ? pathText(first.path) : undefined;
  return `Invalid themes${path ? ` at ${path}` : ""}: ${first?.message ?? "unknown problem"}`;
}

/** JSON of a valid themes document with keys in schema order. */
function canonicalThemes(document: ThemesDocument): string {
  const parsed = ThemesDocument.safeParse(document);
  return JSON.stringify(parsed.success ? parsed.data : document);
}

/**
 * The themes document with the unsaved mutations on top, like
 * `withPendingPatch`: first those of saves in flight, then the waiting ones.
 * A server copy loaded during a save, by its first load or by a `STALE`
 * retry, then still shows the local change. A mutation that fails leaves
 * the document as it is.
 */
function withUnsavedThemes(document: ThemesDocument): ThemesDocument {
  const unsaved = [...inflightThemes.flatMap((batch) => batch.mutations), ...pendingThemes];
  if (unsaved.length === 0) return document;
  const next = applyThemesMutations(document, unsaved);
  if (typeof next === "string") return document;
  for (const batch of inflightThemes) batch.shown = true;
  if (pendingThemes.length > 0) pendingShown = true;
  return next;
}

/**
 * Throw `error` outside the store, like `rethrowLater` in the session
 * driver. It shows up as an uncaught error, and the load or save that
 * called the sink still ends normally.
 */
function reportLater(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

/**
 * Hand a document to its sink. Callers record text, etag, status and cache
 * first. A sink that throws is reported and the error stops here.
 */
function deliver(name: UserDocumentName, text: string): void {
  try {
    if (name === "settings") {
      if (!settingsSink) return;
      const parsed = readSettingsText(text);
      // Broken text leaves the current values alone rather than resetting them.
      if (parsed.valid) settingsSink(withPendingPatch(parsed.document));
      return;
    }
    if (name === "themes") {
      if (!themesSink) return;
      const read = readThemesText(text);
      // As for settings, text that is not an object keeps the current themes.
      if (read.valid) themesSink(withUnsavedThemes(read.document), read.issues);
      return;
    }
    keybindingsSink?.(text);
  } catch (error) {
    reportLater(error);
  }
}

function failureMessage(
  name: UserDocumentName,
  result: Exclude<UserDocumentResult, { kind: "ok" }>,
): string {
  switch (result.kind) {
    case "conflict":
      return conflictMessage(name);
    case "invalid":
      return result.message;
    case "unauthorized":
      return "Not signed in";
    case "notFound":
      return "Unknown document";
    case "tooLarge":
      return "Document is too large";
    case "network":
      return result.message;
  }
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

const CachedDocument = z.object({ text: z.string(), etag: z.string() });
const CacheSchema = z.object({
  settings: CachedDocument.optional(),
  keybindings: CachedDocument.optional(),
  themes: CachedDocument.optional(),
});

function writeCache(at: number): void {
  if (at !== epoch) return;
  const { documents } = useUserDocumentsStore.getState();
  const cache: Partial<Record<UserDocumentName, { text: string; etag: string }>> = {};
  for (const name of USER_DOCUMENT_NAMES) {
    const { text, etag } = documents[name];
    if (etag !== null) cache[name] = { text, etag };
  }
  try {
    storage()?.setItem(USER_DOCUMENTS_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Full or blocked storage. The server copy still applies.
  }
}

function readCache(): z.infer<typeof CacheSchema> | null {
  try {
    const text = storage()?.getItem(USER_DOCUMENTS_CACHE_KEY);
    if (!text) return null;
    const parsed = CacheSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Remove the cached copies, for device erase and disconnect. */
export function clearUserDocumentsCache(): void {
  try {
    storage()?.removeItem(USER_DOCUMENTS_CACHE_KEY);
  } catch {
    // Blocked storage holds no cache either.
  }
}

/** Fetch the server copy. `settle` runs right before it is delivered. */
async function loadNow(name: UserDocumentName, at: number, settle?: () => void): Promise<boolean> {
  update(name, at, { status: "loading" });
  const result = await getUserDocument(name);
  if (at !== epoch) return false;
  if (result.kind !== "ok") {
    update(name, at, { status: "error", lastError: failureMessage(name, result) });
    return false;
  }
  update(name, at, { text: result.text, etag: result.etag, status: "ready", lastError: null });
  writeCache(at);
  settle?.();
  deliver(name, result.text);
  return true;
}

/** A save needs an etag. Without one, fetch the server copy first. */
async function ensureEtag(name: UserDocumentName, at: number): Promise<boolean> {
  if (current(name).etag === null) await loadNow(name, at);
  return at === epoch && current(name).etag !== null;
}

/** The server copy, already loaded, won over this save. */
function refuse(name: UserDocumentName, at: number): SaveOutcome {
  update(name, at, { status: "conflict", lastError: conflictMessage(name) });
  return "conflict";
}

interface PutOptions {
  /**
   * What a `STALE` answer does after it loads the server copy. With
   * `reload` the caller retries, so the status stays as the load left it.
   * With `refuse` the server copy wins and the status turns `conflict`.
   */
  onConflict?: "refuse" | "reload";
  /**
   * Runs right before the delivery that ends the save: the saved text, or
   * the server copy that won with `refuse`. It does not run when no such
   * delivery comes.
   */
  settle?: () => void;
}

/** Send `text` against the known etag. On `STALE` the server copy is loaded. */
async function putNow(
  name: UserDocumentName,
  text: string,
  at: number,
  { onConflict = "refuse", settle }: PutOptions = {},
): Promise<SaveOutcome> {
  const before = current(name);
  if (text === before.text) {
    if (before.status === "conflict" || before.status === "error") {
      update(name, at, { status: "ready", lastError: null });
    }
    return "unchanged";
  }
  const syntax = jsonIssue(text);
  if (syntax) {
    update(name, at, { status: "error", lastError: syntax.message });
    return "invalid";
  }

  if (before.etag === null) return "error";
  update(name, at, { status: "saving" });
  const result = await putUserDocument(name, text, before.etag);
  if (at !== epoch) return "error";

  switch (result.kind) {
    case "ok": {
      update(name, at, { text, etag: result.etag, status: "ready", lastError: null });
      writeCache(at);
      settle?.();
      deliver(name, text);
      return "saved";
    }
    case "conflict": {
      const loaded = await loadNow(name, at, onConflict === "refuse" ? settle : undefined);
      if (onConflict === "reload") return loaded ? "conflict" : "error";
      return refuse(name, at);
    }
    case "invalid":
      update(name, at, { status: "error", lastError: result.message });
      return "invalid";
    default:
      update(name, at, { status: "error", lastError: failureMessage(name, result) });
      return "error";
  }
}

/**
 * Apply a patch to settings text.
 *
 * Null when the text is not a JSON object. Unknown keys stay. The result has
 * two space indent and a trailing newline. `changed` is false when the patch
 * sets nothing new, so the caller can skip the save.
 */
export function applySettingsPatch(
  text: string,
  patch: SettingsPatch,
): { text: string; changed: boolean } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const before = parsed as SettingsDocument;
  const next: SettingsDocument = { ...before };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return {
    text: `${JSON.stringify(next, null, 2)}\n`,
    changed: JSON.stringify(before) !== JSON.stringify(next),
  };
}

/**
 * Save the pending settings patch now instead of after the pause.
 *
 * With a known etag, no other settings request running and the hub socket
 * connected, the save is handed to the socket before this returns.
 * Otherwise it waits its turn.
 */
export function flushSettingsSave(): Promise<SaveOutcome> {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  const patch = pendingPatch;
  pendingPatch = {};
  const at = epoch;
  return serial(
    "settings",
    async () => {
      if (Object.keys(patch).length === 0) return "unchanged";
      // No await when the etag is known, so the save below starts at once.
      if (current("settings").etag === null && !(await ensureEtag("settings", at))) return "error";
      // Patch the newest text, which may have arrived during the pause.
      const next = applySettingsPatch(current("settings").text, patch);
      if (!next) {
        update("settings", at, {
          status: "error",
          lastError: "Settings file is not a JSON object. Import a working file or reset settings.",
        });
        return "invalid";
      }
      if (!next.changed) return "unchanged";
      return putNow("settings", next.text, at);
    },
    true,
  );
}

/**
 * Save one batch of theme mutations and take it out of `inflightThemes`.
 * A save that ends without its own delivery, after a delivery showed the
 * batch, hands the sink the stored copy again. The sink then shows what the
 * hub holds.
 */
async function saveThemeMutations(batch: ThemesBatch, at: number): Promise<SaveOutcome> {
  let settled = false;
  const settle = () => {
    settled = true;
    if (at === epoch) inflightThemes = inflightThemes.filter((other) => other !== batch);
  };
  try {
    return await saveThemeAttempts(batch, at, settle);
  } finally {
    if (!settled) {
      settle();
      if (batch.shown && at === epoch) deliverCurrent("themes");
    }
  }
}

/**
 * Save theme mutations against the newest server copy. A `STALE` answer
 * reloads that copy and applies the same mutations once more. A second
 * `STALE` lets the server copy win. `settle` runs before the delivery that
 * ends the save. A copy with parts the hub refuses is saved without them
 * only for a batch that asked for `repair`.
 */
async function saveThemeAttempts(
  { mutations, repair }: ThemesBatch,
  at: number,
  settle: () => void,
): Promise<SaveOutcome> {
  for (let attempt = 0; ; attempt += 1) {
    // No await when the etag is known, so the save below starts at once.
    if (current("themes").etag === null && !(await ensureEtag("themes", at))) return "error";
    const read = readThemesText(current("themes").text);
    if (!read.valid) {
      update("themes", at, {
        status: "error",
        lastError: "Themes file is not a JSON object. Fix it on the server or reset themes.",
      });
      return "invalid";
    }
    if (read.issues.length > 0 && !repair) {
      update("themes", at, {
        status: "error",
        lastError: "Themes file has parts the hub refuses. Fix it on the server or reset themes.",
      });
      return "invalid";
    }
    const next = applyThemesMutations(read.document, mutations);
    if (typeof next === "string") {
      update("themes", at, { status: "error", lastError: next });
      return "invalid";
    }
    // Both through the schema, so key order cannot tell them apart.
    if (JSON.stringify(next) === canonicalThemes(read.document)) {
      const { status } = current("themes");
      if (status === "conflict" || status === "error") {
        update("themes", at, { status: "ready", lastError: null });
      }
      return "unchanged";
    }
    const retry = attempt === 0;
    const outcome = await putNow("themes", `${JSON.stringify(next, null, 2)}\n`, at, {
      onConflict: retry ? "reload" : "refuse",
      settle,
    });
    if (outcome !== "conflict" || !retry) return outcome;
  }
}

/**
 * Save the waiting theme mutations now instead of after the pause. Like
 * `flushSettingsSave`, an idle chain with a known etag hands the save to
 * the hub socket before this returns.
 */
export function flushThemesSave(): Promise<SaveOutcome> {
  if (themesTimer !== null) {
    clearTimeout(themesTimer);
    themesTimer = null;
  }
  const waiters = themesWaiters;
  // In flight from here, so a load queued before this save still applies it.
  // A reload during the pause may have shown the mutations already.
  const batch: ThemesBatch | null =
    pendingThemes.length === 0
      ? null
      : { mutations: pendingThemes, shown: pendingShown, repair: pendingRepair };
  if (batch) inflightThemes = [...inflightThemes, batch];
  pendingThemes = [];
  pendingShown = false;
  pendingRepair = false;
  themesWaiters = [];
  const at = epoch;
  const run = serial(
    "themes",
    async (): Promise<SaveOutcome> => (batch ? saveThemeMutations(batch, at) : "unchanged"),
    true,
  );
  void run.then(
    (outcome) => waiters.forEach((resolve) => resolve(outcome)),
    () => waiters.forEach((resolve) => resolve("error")),
  );
  return run;
}

/**
 * Change the themes document. `mutate` gets a copy of the current parsed
 * document, with invalid parts dropped, and returns the next one. The save
 * waits out a short pause, so changes made close together go out as one.
 * On a stale etag the store reloads and applies `mutate` once more. The
 * promise resolves with the outcome of that save and never rejects.
 *
 * When the stored file has parts the hub refuses, the save ends `invalid`
 * and leaves the file alone, unless a change in the same save asked for
 * `repair`.
 */
export function updateThemesDocument(
  mutate: ThemesMutation,
  options: ThemesUpdateOptions = {},
): Promise<SaveOutcome> {
  pendingThemes = [...pendingThemes, mutate];
  if (options.repair) pendingRepair = true;
  if (themesTimer !== null) clearTimeout(themesTimer);
  themesTimer = setTimeout(() => void flushThemesSave(), THEMES_SAVE_DELAY_MS);
  return new Promise((resolve) => {
    themesWaiters.push(resolve);
  });
}

export const useUserDocumentsStore = create<UserDocumentsStore>()(() => ({
  documents: emptyDocuments(),
  load: (name) => {
    const at = epoch;
    return serial(name, () => loadNow(name, at));
  },
  save: (name, text) => {
    const at = epoch;
    // The caller built the text from this copy. A reload that lands before
    // the save goes out brings a newer etag. Sending the text against it
    // would drop the other browser's change, so that counts as a conflict.
    const base = current(name).etag;
    return serial(name, async () => {
      if (!(await ensureEtag(name, at))) return "error";
      const now = current(name);
      if (base !== null && now.etag !== base && now.text !== text) return refuse(name, at);
      return putNow(name, text, at);
    });
  },
  updateSettings: (patch) => {
    pendingPatch = { ...pendingPatch, ...patch };
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => void flushSettingsSave(), SETTINGS_SAVE_DELAY_MS);
  },
  noteChanged: (name, etag) => {
    const at = epoch;
    // Queued behind a save in flight, so the broadcast of this browser's own
    // save finds its etag already known.
    return serial(name, async () => {
      if (current(name).etag === etag) return;
      await loadNow(name, at);
    });
  },
  hydrateFromCache: () => {
    const cache = readCache();
    if (!cache) return false;
    let hydrated = false;
    for (const name of USER_DOCUMENT_NAMES) {
      const entry = cache[name];
      // A server copy is newer than any cache.
      if (!entry || current(name).etag !== null) continue;
      update(name, epoch, { text: entry.text, etag: entry.etag });
      deliver(name, entry.text);
      hydrated = true;
    }
    return hydrated;
  },
  dismissConflict: (name) => {
    const doc = current(name);
    update(name, epoch, {
      status: doc.status === "conflict" ? "ready" : doc.status,
      lastError: doc.status === "conflict" ? null : doc.lastError,
    });
  },
}));

function deliverCurrent(name: UserDocumentName): boolean {
  const doc = current(name);
  if (doc.etag === null) return false;
  deliver(name, doc.text);
  return true;
}

/**
 * Hand the held settings document to its sink once more, with the unsaved
 * patch on top. The settings bridge calls it when another tab changed this
 * browser's device settings. False when no document is held.
 */
export function redeliverSettings(): boolean {
  return deliverCurrent("settings");
}

/** The settings bridge applies each settings document through this. */
export function registerSettingsSink(sink: SettingsSink): () => void {
  settingsSink = sink;
  deliverCurrent("settings");
  return () => {
    if (settingsSink === sink) settingsSink = null;
  };
}

/** The keymap takes each keybindings text through this. */
export function registerKeybindingsSink(sink: KeybindingsSink): () => void {
  keybindingsSink = sink;
  deliverCurrent("keybindings");
  return () => {
    if (keybindingsSink === sink) keybindingsSink = null;
  };
}

/**
 * The theming feature takes each themes document through this, parsed and
 * with invalid parts dropped. See `readThemesText`.
 */
export function registerThemesSink(sink: ThemesSink): () => void {
  themesSink = sink;
  deliverCurrent("themes");
  return () => {
    if (themesSink === sink) themesSink = null;
  };
}

export function resetUserDocumentsForTests(): void {
  epoch += 1;
  if (timer !== null) clearTimeout(timer);
  timer = null;
  pendingPatch = {};
  if (themesTimer !== null) clearTimeout(themesTimer);
  themesTimer = null;
  pendingThemes = [];
  pendingShown = false;
  pendingRepair = false;
  inflightThemes = [];
  themesWaiters = [];
  chains = perDocument(() => Promise.resolve());
  busy = perDocument(() => 0);
  settingsSink = null;
  keybindingsSink = null;
  themesSink = null;
  useUserDocumentsStore.setState({ documents: emptyDocuments() });
}
