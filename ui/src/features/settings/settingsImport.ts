import {
  KeybindingsDocument,
  THEMES_MAX,
  ThemeEntry,
  ThemeList,
  ThemesDocument,
  USER_DOCUMENT_MAX_BYTES,
  UserSettingsDocument,
  type UserDocumentName,
} from "@/protocol";
import { parseKeybindingsDocument } from "@/features/keybindings/keybindingsStore";
import { validateSettingsDocument, type DocumentIssue } from "./settingsSchema";

/**
 * Checks for a settings, keybindings or themes text before an import saves
 * it.
 *
 * Two layers. The protocol schemas hold the hub's structural rules, so they
 * decide `valid`: false means the hub would refuse the text. The feature
 * validators know keys, values, chords and commands, so their issues are the
 * ones shown. A wrong value is still valid. The app ignores it and says so.
 *
 * Settings and keybindings imports replace the whole file. A themes import
 * takes a whole themes file, one theme or a list of themes, and merges them
 * by id into the current themes. Device choices in the file are left out.
 */

export interface DocumentCheck {
  /** JSON parses and the hub's structural rules hold. */
  valid: boolean;
  /**
   * Keys in settings, entries in keybindings, themes in a themes file. Zero
   * when the text does not parse.
   */
  count: number;
  issues: DocumentIssue[];
}

const MAX_KB = Math.round(USER_DOCUMENT_MAX_BYTES / 1024);

const TOO_LARGE: DocumentIssue = {
  severity: "error",
  message: `Larger than ${MAX_KB} KB. Keep it at ${MAX_KB} KB or less.`,
};

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

function parseJson(
  text: string,
): { ok: true; data: unknown } | { ok: false; issue: DocumentIssue } {
  try {
    return { ok: true, data: JSON.parse(text) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "parse error";
    return { ok: false, issue: { severity: "error", message: `Not valid JSON: ${reason}` } };
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function zodPath(path: readonly PropertyKey[]): string | undefined {
  if (path.length === 0) return undefined;
  return path
    .map((part, index) =>
      typeof part === "number" ? `[${part}]` : index ? `.${String(part)}` : String(part),
    )
    .join("");
}

function zodIssues(issues: readonly { message: string; path: PropertyKey[] }[]): DocumentIssue[] {
  return issues.map((issue) => {
    const path = zodPath(issue.path);
    return { severity: "error" as const, message: issue.message, ...(path ? { path } : {}) };
  });
}

function entryPath(index: number | null, field: string | undefined): string | undefined {
  if (index === null) return field;
  return field ? `[${index}].${field}` : `[${index}]`;
}

function structuralIssues(name: UserDocumentName, data: unknown): DocumentIssue[] | null {
  const result =
    name === "settings"
      ? UserSettingsDocument.safeParse(data)
      : name === "keybindings"
        ? KeybindingsDocument.safeParse(data)
        : ThemesDocument.safeParse(data);
  if (result.success) return null;
  return zodIssues(result.error.issues);
}

/** `accepted`: the hub takes the text, so a bad entry is saved and then ignored. */
function featureIssues(
  name: UserDocumentName,
  text: string,
  data: unknown,
  accepted: boolean,
): DocumentIssue[] {
  if (name === "settings") return validateSettingsDocument(data).issues;
  // Color and font grammar is checked when a theme applies.
  if (name === "themes") return [];
  return parseKeybindingsDocument(text).issues.map((issue) => {
    const path = entryPath(issue.index, issue.field);
    const message =
      accepted && issue.severity === "error" && issue.index !== null
        ? `${issue.message}. This entry is ignored.`
        : issue.message;
    return { severity: issue.severity, message, ...(path ? { path } : {}) };
  });
}

function countOf(name: UserDocumentName, data: unknown): number {
  if (name === "themes") {
    const themes = isObject(data) ? data.themes : undefined;
    return Array.isArray(themes) ? themes.length : 0;
  }
  if (Array.isArray(data)) return data.length;
  if (data && typeof data === "object") return Object.keys(data).length;
  return 0;
}

/** Check a whole document as it would replace the stored one. */
export function checkUserDocument(name: UserDocumentName, text: string): DocumentCheck {
  if (byteLength(text) > USER_DOCUMENT_MAX_BYTES) {
    return { valid: false, count: 0, issues: [TOO_LARGE] };
  }
  const parsed = parseJson(text);
  if (!parsed.ok) return { valid: false, count: 0, issues: [parsed.issue] };
  const { data } = parsed;
  const structural = structuralIssues(name, data);
  const feature = featureIssues(name, text, data, structural === null);
  // Feature issues say more. The structural ones show only when the feature
  // check found no error, so a refused text always says why.
  const issues =
    structural && !feature.some((issue) => issue.severity === "error")
      ? [...structural, ...feature]
      : feature;
  return { valid: structural === null, count: countOf(name, data), issues };
}

/** One theme: an object with an id or a scheme, and no command as a binding has. */
function looksLikeTheme(value: unknown): boolean {
  return (
    isObject(value) && !hasOwn(value, "command") && (hasOwn(value, "id") || hasOwn(value, "scheme"))
  );
}

/**
 * A themes file holds `themes` or `devices`. Settings keys always hold a
 * dot, so a settings file never has these keys, nor `id` or `scheme`.
 */
function isThemesFile(value: Record<string, unknown>): boolean {
  return hasOwn(value, "themes") || hasOwn(value, "devices");
}

function detectData(data: unknown): UserDocumentName | null {
  if (Array.isArray(data)) {
    return data.length > 0 && data.every(looksLikeTheme) ? "themes" : "keybindings";
  }
  if (!isObject(data)) return null;
  return isThemesFile(data) || looksLikeTheme(data) ? "themes" : "settings";
}

/**
 * Which document a text looks like. An array of themes and an object with
 * themes fields are themes. Any other object is settings, any other array
 * keybindings.
 */
export function detectDocumentName(text: string): UserDocumentName | null {
  const parsed = parseJson(text);
  return parsed.ok ? detectData(parsed.data) : null;
}

/** Themes a file adds, and what they replace. */
export interface ThemesImport {
  /** Themes in the file, in file order. Ids are unique. */
  themes: ThemeEntry[];
  /** Ids of themes in the file that replace a current theme with that id. */
  replaced: string[];
  /** The file holds device choices, which the import leaves out. */
  devices: boolean;
}

type ImportedThemes =
  | { ok: true; themes: ThemeEntry[]; devices: boolean }
  | { ok: false; issues: DocumentIssue[] };

/** Themes of a whole themes file, one theme or a list of themes. */
function readImportedThemes(data: unknown): ImportedThemes {
  if (Array.isArray(data)) {
    const list = ThemeList.safeParse(data);
    return list.success
      ? { ok: true, themes: list.data, devices: false }
      : { ok: false, issues: zodIssues(list.error.issues) };
  }
  if (isObject(data) && (isThemesFile(data) || Object.keys(data).length === 0)) {
    const file = ThemesDocument.safeParse(data);
    return file.success
      ? {
          ok: true,
          themes: file.data.themes ?? [],
          devices: Object.keys(file.data.devices ?? {}).length > 0,
        }
      : { ok: false, issues: zodIssues(file.error.issues) };
  }
  const one = ThemeEntry.safeParse(data);
  return one.success
    ? { ok: true, themes: [one.data], devices: false }
    : { ok: false, issues: zodIssues(one.error.issues) };
}

const NO_THEMES: DocumentIssue = { severity: "error", message: "The file holds no themes." };

/**
 * Check themes for a merge into a document whose themes have the ids
 * `existing`. Valid when every theme passes the hub's rules and the merged
 * list stays within the limit.
 */
function checkThemesImport(
  data: unknown,
  existing: readonly string[],
): { check: DocumentCheck; themes?: ThemesImport } {
  const read = readImportedThemes(data);
  if (!read.ok) return { check: { valid: false, count: 0, issues: read.issues } };
  const count = read.themes.length;
  if (count === 0) return { check: { valid: false, count, issues: [NO_THEMES] } };
  const have = new Set(existing);
  const replaced = read.themes.filter((theme) => have.has(theme.id)).map((theme) => theme.id);
  const total = new Set([...existing, ...read.themes.map((theme) => theme.id)]).size;
  if (total > THEMES_MAX) {
    const message = `With these themes you would have ${total}. At most ${THEMES_MAX} fit.`;
    return { check: { valid: false, count, issues: [{ severity: "error", message }] } };
  }
  return {
    check: { valid: true, count, issues: [] },
    themes: { themes: read.themes, replaced, devices: read.devices },
  };
}

/**
 * Merge themes into a document by id. A theme with a known id replaces that
 * theme in place. New ones go at the end. Devices stay as they are. Pure, so
 * it can run as a themes mutation.
 */
export function mergeThemes(
  document: ThemesDocument,
  themes: readonly ThemeEntry[],
): ThemesDocument {
  const incoming = new Map(themes.map((theme) => [theme.id, theme]));
  const kept = (document.themes ?? []).map((theme) => incoming.get(theme.id) ?? theme);
  const have = new Set(kept.map((theme) => theme.id));
  const added = themes.filter((theme) => !have.has(theme.id));
  return { ...document, themes: [...kept, ...added] };
}

export interface ImportCandidate {
  fileName: string;
  /** Null when the file is not a document this import takes. */
  name: UserDocumentName | null;
  /** The document the file holds when the import takes only another one. */
  other?: UserDocumentName;
  text: string;
  check: DocumentCheck;
  /** For a valid themes file: the themes to merge. */
  themes?: ThemesImport;
}

const NOT_A_DOCUMENT: DocumentIssue = {
  severity: "error",
  message: "Expected a settings object, a keybindings array or themes.",
};

const EXPECTED: Record<UserDocumentName, DocumentIssue> = {
  settings: { severity: "error", message: "Expected a settings object." },
  keybindings: { severity: "error", message: "Expected a keybindings array." },
  themes: {
    severity: "error",
    message: "Expected a themes file, one theme or a list of themes.",
  },
};

/**
 * Check a picked file's text. Pure, so it runs in tests without a File.
 *
 * `only` limits the import to one document. A file holding another one is
 * refused without a check, and `other` says what it holds. Limited to
 * themes, an empty object counts as an empty themes file.
 *
 * `existingThemeIds` are the ids of the current themes. A themes file is
 * checked against them, so the dialog can name the themes it replaces.
 */
export function importCandidate(
  fileName: string,
  text: string,
  only?: UserDocumentName,
  existingThemeIds: readonly string[] = [],
): ImportCandidate {
  const parsed = parseJson(text);
  const detected = parsed.ok ? detectData(parsed.data) : null;
  const emptyObject = parsed.ok && isObject(parsed.data) && Object.keys(parsed.data).length === 0;
  const name = only === "themes" && emptyObject ? "themes" : detected;
  if (name && only && name !== only) {
    return {
      fileName,
      name: null,
      other: name,
      text,
      check: { valid: false, count: 0, issues: [] },
    };
  }
  if (name === "themes" && parsed.ok) {
    if (byteLength(text) > USER_DOCUMENT_MAX_BYTES) {
      return { fileName, name, text, check: { valid: false, count: 0, issues: [TOO_LARGE] } };
    }
    const { check, themes } = checkThemesImport(parsed.data, existingThemeIds);
    return { fileName, name, text, check, ...(themes ? { themes } : {}) };
  }
  if (name) return { fileName, name, text, check: checkUserDocument(name, text) };
  // Broken JSON reports the parser's reason. Valid JSON of another shape
  // reports what was expected.
  const issue = parsed.ok ? (only ? EXPECTED[only] : NOT_A_DOCUMENT) : parsed.issue;
  return { fileName, name: null, text, check: { valid: false, count: 0, issues: [issue] } };
}

/** Read a picked file. A file over the hub's limit is not read at all. */
export async function readImportFile(
  file: Pick<File, "name" | "size" | "text">,
  only?: UserDocumentName,
  existingThemeIds: readonly string[] = [],
): Promise<ImportCandidate> {
  if (file.size > USER_DOCUMENT_MAX_BYTES) {
    return {
      fileName: file.name,
      name: null,
      text: "",
      check: { valid: false, count: 0, issues: [TOO_LARGE] },
    };
  }
  return importCandidate(file.name, await file.text(), only, existingThemeIds);
}

const NOUNS: Record<UserDocumentName, { one: string; other: string }> = {
  settings: { one: "setting", other: "settings" },
  keybindings: { one: "entry", other: "entries" },
  themes: { one: "theme", other: "themes" },
};

function countText(name: UserDocumentName, count: number): string {
  const noun = NOUNS[name];
  return count === 1 ? `1 ${noun.one}` : `${count} ${noun.other}`;
}

/** Where the page takes a file the limited import refused. */
function otherFileReason(other: UserDocumentName, only: UserDocumentName | undefined): string {
  const where =
    only === "themes"
      ? "with Import a file below"
      : other === "keybindings"
        ? "in Keyboard shortcuts"
        : "in Settings files below";
  const choose = only ? `, or choose a ${only} file` : "";
  return `This is a ${other} file. Import it ${where}${choose}.`;
}

/** `a`, `a and b`, `a, b and c`. */
function listText(items: readonly string[]): string {
  if (items.length < 2) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function themesDescription(
  found: string,
  themes: ThemesImport | undefined,
  storedProblems: number,
): string {
  const replaced = themes?.replaced ?? [];
  const replaces =
    replaced.length === 0
      ? ""
      : replaced.length === 1
        ? ` It replaces your theme ${replaced[0]}, which has the same id.`
        : ` It replaces your themes ${listText(replaced)}, which have the same ids.`;
  const devices = themes?.devices ? " Device choices in the file are left out." : "";
  const repair =
    storedProblems > 0
      ? " Your themes file on the server has parts the hub refuses, listed below. The import writes the file without them."
      : "";
  return `${found}${replaces} Themes sync to every browser.${devices}${repair}`;
}

/**
 * Title and description of the import dialog. `only` as given to
 * `importCandidate`. `storedProblems` counts the parts of the current
 * themes file the hub refuses, which a themes import drops.
 */
export function importMessage(
  candidate: ImportCandidate,
  only?: UserDocumentName,
  storedProblems = 0,
): { title: string; description: string } {
  const { name, check, fileName, other } = candidate;
  if (!name || !check.valid) {
    let reason: string;
    if (other) reason = otherFileReason(other, only);
    else if (!name) {
      reason = only
        ? `Choose a ${only} file exported from this page.`
        : "Choose a settings, keybindings or themes file exported from this page.";
    }
    // The right kind of file with a broken entry. Another file is not the fix.
    else reason = "Fix the problems below, then import the file again.";
    return { title: `Unable to import ${fileName}`, description: `${reason} Nothing was changed.` };
  }
  const found = `${fileName} has ${countText(name, check.count)}.`;
  switch (name) {
    case "settings":
      return {
        title: "Import settings?",
        description: `${found} It replaces your synced settings on every browser. Settings marked This device stay as they are.`,
      };
    case "keybindings":
      return {
        title: "Import keybindings?",
        description: `${found} It replaces your keybindings on every browser.`,
      };
    case "themes":
      return {
        title: "Import themes?",
        description: themesDescription(found, candidate.themes, storedProblems),
      };
  }
}
