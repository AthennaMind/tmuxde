import { z } from "zod";
import { UPLOADED_FONT_MAX_BYTES, checkFamilyName, type UploadedFont } from "./fontFiles";

/**
 * Uploaded font files and their facts, in IndexedDB on this device.
 *
 * Two stores share one database. `fonts` holds the facts, `files` the
 * file as a Blob under the same id. Reading a Blob back gives a handle,
 * not the bytes, so listing stays cheap. Every record is checked again
 * when read, and one that fails is left out. Nothing here is synced.
 */

const DB_NAME = "tmuxde-fonts";
const DB_VERSION = 1;
const FONTS = "fonts";
const FILES = "files";

export interface StoredFont {
  font: UploadedFont;
  blob: Blob;
}

export interface FontStorage {
  /** Every stored font with a handle to its file, oldest first. */
  list(): Promise<StoredFont[]>;
  /** Stores a font unless `max` are stored already. False then. */
  add(font: UploadedFont, blob: Blob, max: number): Promise<boolean>;
  /** Replaces the facts of a stored font. False when it is gone. */
  update(font: UploadedFont): Promise<boolean>;
  remove(id: string): Promise<void>;
}

const weight = z.number().int().min(1).max(1000);

const fontRecord = z.object({
  id: z.string().min(1).max(64),
  family: z.string().refine((text) => checkFamilyName(text).ok),
  weight: z.object({ min: weight, max: weight }).refine((range) => range.min <= range.max),
  style: z.enum(["normal", "italic"]),
  format: z.enum(["woff2", "ttf", "otf"]),
  size: z.number().int().min(1).max(UPLOADED_FONT_MAX_BYTES),
  addedAt: z.number(),
  fileName: z.string().max(255),
});

/** A stored pair as the app may use it, or null. The file must be as big as the facts say. */
export function readStoredFont(record: unknown, file: unknown): StoredFont | null {
  const parsed = fontRecord.safeParse(record);
  if (!parsed.success) return null;
  const blob = (file as { blob?: unknown } | undefined)?.blob;
  if (!(blob instanceof Blob) || blob.size !== parsed.data.size) return null;
  return { font: parsed.data, blob };
}

function byAge(a: StoredFont, b: StoredFont): number {
  return a.font.addedAt - b.font.addedAt || a.font.id.localeCompare(b.font.id);
}

/** Fonts in page memory, for tests and browsers without IndexedDB. */
export function memoryFontStorage(): FontStorage {
  const fonts = new Map<string, StoredFont>();
  return {
    list: () => Promise.resolve([...fonts.values()].sort(byAge)),
    add: (font, blob, max) => {
      if (fonts.size >= max) return Promise.resolve(false);
      fonts.set(font.id, { font: { ...font }, blob });
      return Promise.resolve(true);
    },
    update: (font) => {
      const stored = fonts.get(font.id);
      if (!stored) return Promise.resolve(false);
      fonts.set(font.id, { font: { ...font }, blob: stored.blob });
      return Promise.resolve(true);
    },
    remove: (id) => {
      fonts.delete(id);
      return Promise.resolve();
    },
  };
}

function openDb(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of [FONTS, FILES]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"));
    req.onblocked = () => reject(new Error("indexedDB open blocked"));
  });
}

/**
 * One transaction over both stores. `run` issues its requests at once or
 * from their success handlers, and the promise settles when it commits.
 */
function transact<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  run: (fonts: IDBObjectStore, files: IDBObjectStore) => () => T,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([FONTS, FILES], mode);
    const result = run(tx.objectStore(FONTS), tx.objectStore(FILES));
    tx.oncomplete = () => resolve(result());
    tx.onerror = () => reject(tx.error ?? new Error("indexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("indexedDB transaction aborted"));
  });
}

/**
 * Fonts in IndexedDB. The database opens on first use and stays open
 * until another tab upgrades it. Without IndexedDB every call rejects.
 */
export function indexedDbFontStorage(
  factory: IDBFactory | undefined = typeof indexedDB === "undefined" ? undefined : indexedDB,
): FontStorage {
  let opened: Promise<IDBDatabase> | null = null;
  const db = (): Promise<IDBDatabase> => {
    if (!factory) return Promise.reject(new Error("indexedDB is not available"));
    opened ??= openDb(factory).then(
      (database) => {
        database.onversionchange = () => {
          database.close();
          opened = null;
        };
        return database;
      },
      (error: unknown) => {
        opened = null;
        throw error;
      },
    );
    return opened;
  };

  return {
    async list() {
      const database = await db();
      const read = await transact(database, "readonly", (fonts, files) => {
        const records = fonts.getAll();
        const blobs = files.getAll();
        return () => ({ records: records.result as unknown[], blobs: blobs.result as unknown[] });
      });
      const filesById = new Map<string, unknown>();
      for (const entry of read.blobs) {
        const id = (entry as { id?: unknown } | undefined)?.id;
        if (typeof id === "string") filesById.set(id, entry);
      }
      const stored: StoredFont[] = [];
      for (const record of read.records) {
        const id = (record as { id?: unknown } | undefined)?.id;
        const font = typeof id === "string" ? readStoredFont(record, filesById.get(id)) : null;
        if (font) stored.push(font);
      }
      return stored.sort(byAge);
    },

    async add(font, blob, max) {
      const database = await db();
      return transact(database, "readwrite", (fonts, files) => {
        let added = false;
        // The count and the writes share one transaction, so two tabs cannot pass the limit.
        const count = fonts.count();
        count.onsuccess = () => {
          if (count.result >= max) return;
          fonts.put({ ...font, weight: { ...font.weight } });
          files.put({ id: font.id, blob });
          added = true;
        };
        return () => added;
      });
    },

    async update(font) {
      const database = await db();
      return transact(database, "readwrite", (fonts) => {
        let found = false;
        const current = fonts.get(font.id);
        current.onsuccess = () => {
          if (current.result === undefined) return;
          fonts.put({ ...font, weight: { ...font.weight } });
          found = true;
        };
        return () => found;
      });
    },

    async remove(id) {
      const database = await db();
      await transact(database, "readwrite", (fonts, files) => {
        fonts.delete(id);
        files.delete(id);
        return () => undefined;
      });
    },
  };
}
