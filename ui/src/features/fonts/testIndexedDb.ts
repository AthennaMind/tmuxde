/**
 * A small IndexedDB in memory, for tests. It covers what font storage
 * uses: open with upgrade, object stores with a key path, get, getAll,
 * count, put and delete, and transactions that commit once their requests
 * are done. Success events fire as tasks, as in a browser. A readonly
 * transaction refuses writes. Values are copied in and out.
 */

type Handler = ((event: Event) => void) | null;

function event(type: string): Event {
  return new Event(type);
}

function copy<T>(value: T): T {
  if (value instanceof Blob) return value;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = Array.isArray(value) ? ([] as never) : {};
    for (const [key, item] of Object.entries(value)) out[key] = copy(item);
    return out as T;
  }
  return value;
}

class FakeRequest<T = unknown> {
  result: T | undefined = undefined;
  error: DOMException | null = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onupgradeneeded: Handler = null;
  onblocked: Handler = null;
}

interface StoreData {
  keyPath: string;
  rows: Map<string, unknown>;
}

class FakeTransaction {
  oncomplete: Handler = null;
  onerror: Handler = null;
  onabort: Handler = null;
  error: DOMException | null = null;
  private pending = 0;
  private done = false;

  constructor(
    private readonly stores: Map<string, StoreData>,
    private readonly names: readonly string[],
    readonly mode: IDBTransactionMode,
  ) {
    // A transaction with no requests still commits.
    setTimeout(() => this.settle(), 0);
  }

  objectStore(name: string): FakeObjectStore {
    const data = this.stores.get(name);
    if (!data || !this.names.includes(name)) throw new DOMException(name, "NotFoundError");
    return new FakeObjectStore(this, data);
  }

  abort(): void {
    if (this.done) return;
    this.done = true;
    this.error = new DOMException("aborted", "AbortError");
    this.onabort?.(event("abort"));
  }

  request<T>(write: boolean, run: () => T): FakeRequest<T> {
    if (this.done) throw new DOMException("finished", "TransactionInactiveError");
    if (write && this.mode === "readonly") throw new DOMException("readonly", "ReadOnlyError");
    const request = new FakeRequest<T>();
    this.pending += 1;
    setTimeout(() => {
      if (this.done) return;
      request.result = run();
      this.pending -= 1;
      request.onsuccess?.(event("success"));
      setTimeout(() => this.settle(), 0);
    }, 0);
    return request;
  }

  private settle(): void {
    if (this.done || this.pending > 0) return;
    this.done = true;
    this.oncomplete?.(event("complete"));
  }
}

class FakeObjectStore {
  constructor(
    private readonly tx: FakeTransaction,
    private readonly data: StoreData,
  ) {}

  get(key: string) {
    return this.tx.request(false, () => copy(this.data.rows.get(key)));
  }

  getAll() {
    return this.tx.request(false, () =>
      [...this.data.rows.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([, value]) => copy(value)),
    );
  }

  count() {
    return this.tx.request(false, () => this.data.rows.size);
  }

  put(value: Record<string, unknown>) {
    const key = value[this.data.keyPath];
    if (typeof key !== "string") throw new DOMException("no key", "DataError");
    return this.tx.request(true, () => {
      this.data.rows.set(key, copy(value));
      return key;
    });
  }

  delete(key: string) {
    return this.tx.request(true, () => {
      this.data.rows.delete(key);
      return undefined;
    });
  }
}

class FakeDatabase {
  onversionchange: Handler = null;
  closed = false;
  upgrading = false;

  constructor(
    readonly name: string,
    public version: number,
    readonly stores: Map<string, StoreData>,
  ) {}

  get objectStoreNames() {
    return { contains: (name: string) => this.stores.has(name) };
  }

  createObjectStore(name: string, options: { keyPath: string }) {
    if (!this.upgrading) throw new DOMException("not upgrading", "InvalidStateError");
    this.stores.set(name, { keyPath: options.keyPath, rows: new Map() });
  }

  transaction(names: string | readonly string[], mode: IDBTransactionMode = "readonly") {
    if (this.closed) throw new DOMException("closed", "InvalidStateError");
    const list = typeof names === "string" ? [names] : names;
    for (const name of list) {
      if (!this.stores.has(name)) throw new DOMException(name, "NotFoundError");
    }
    return new FakeTransaction(this.stores, list, mode);
  }

  close(): void {
    this.closed = true;
  }
}

export interface FakeIndexedDb {
  /** Pass as the IDBFactory. */
  factory: IDBFactory;
  /** Rows of one store, to read or tamper with. */
  rows: (database: string, store: string) => Map<string, unknown>;
  /** Opens fail from now on, as in a browser that blocks storage. */
  failOpens: () => void;
}

export function fakeIndexedDb(): FakeIndexedDb {
  const databases = new Map<string, { version: number; stores: Map<string, StoreData> }>();
  let failing = false;
  const factory = {
    open(name: string, version = 1) {
      const request = new FakeRequest<FakeDatabase>();
      setTimeout(() => {
        if (failing) {
          request.error = new DOMException("blocked", "UnknownError");
          request.onerror?.(event("error"));
          return;
        }
        const stored = databases.get(name) ?? { version: 0, stores: new Map() };
        databases.set(name, stored);
        const db = new FakeDatabase(name, stored.version, stored.stores);
        request.result = db;
        if (version > stored.version) {
          db.upgrading = true;
          request.onupgradeneeded?.(event("upgradeneeded"));
          db.upgrading = false;
          stored.version = version;
          db.version = version;
        }
        request.onsuccess?.(event("success"));
      }, 0);
      return request;
    },
  };
  return {
    factory: factory as unknown as IDBFactory,
    rows: (database, store) => {
      const rows = databases.get(database)?.stores.get(store)?.rows;
      if (!rows) throw new Error(`no store ${database}/${store}`);
      return rows;
    },
    failOpens: () => {
      failing = true;
    },
  };
}
