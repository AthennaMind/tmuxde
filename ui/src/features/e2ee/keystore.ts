import { type Bytes, copyBytes, toHex, utf8, wipe } from "./bytes";
import { SealError } from "./frame";
import { OrderedQueue } from "./record";
import {
  type HybridKeyPair,
  MLKEM_SEED_LENGTH,
  PUBLIC_KEY_LENGTH,
  X25519_KEY_LENGTH,
  fingerprint,
  generateKeyPair,
  importX25519Secret,
} from "./xwing";

// Device key D and node pins, kept in IndexedDB.
//
// The X25519 half of D is a non-extractable CryptoKey. The ML-KEM seed is
// wrapped with a non-extractable AES-GCM key from the same database. This
// stops a script from reading the raw key. It does not stop a copy of the
// whole profile: the wrapping key travels with it.
//
// WebKit reads a stored X25519 CryptoKey back as null (WebKit bugs 312279
// and 328001, fixed in 326139@main). Where a browser cannot clone one, the
// X25519 secret is wrapped like the seed and imported again for each use.
//
// Pins map a machine ID to a node public key pk_A. The server's pin, machine
// "local", comes from pairing. Agent pins come from the server's list. One
// node key is never pinned under two machine IDs. Sign out keeps both.

const SEED_AAD = "tmuxde-v2 device seed";
const X25519_AAD = "tmuxde-v2 device x25519";
const WRAP_IV_LENGTH = 12;
const DB_NAME = "tmuxde-seal";
const DB_VERSION = 1;
const DEVICE_STORE = "device";
const PIN_STORE = "pins";
const DEVICE_KEY = "device";

/** An AES-GCM ciphertext under wrapKey, tag included. */
interface WrappedSecret {
  iv: Bytes;
  ciphertext: Bytes;
}

/**
 * Device key as stored. No CryptoKey can be exported. It holds either the
 * X25519 CryptoKey or the wrapped X25519 secret, never both.
 */
export interface StoredDeviceKey {
  x25519?: CryptoKey;
  /** The 32 byte X25519 secret, where the browser cannot keep x25519. */
  wrappedX25519?: WrappedSecret;
  /** AES-GCM key that wraps the ML-KEM seed, and the X25519 secret if stored. */
  wrapKey: CryptoKey;
  iv: Bytes;
  /** AES-GCM of the 64 byte seed, tag included. */
  wrappedSeed: Bytes;
  /** pk_M ‖ pk_X, 1216 bytes. */
  publicKey: Bytes;
  createdAt: number;
}

/** A node public key pinned for one machine ID. */
export interface MachinePin {
  machineId: string;
  /** pk_A, 1216 bytes. */
  publicKey: Bytes;
  /** fp(pk_A) as lowercase hex. */
  fingerprint: string;
  /** Machine name the node sent at pairing, or the server listed. */
  name: string;
  pairedAt: number;
}

/** Storage under the keystore. Tests use the memory backend. */
export interface KeystoreBackend {
  /** Keys live in page memory only, so a reload loses them. */
  readonly memory?: boolean;
  readDevice(): Promise<StoredDeviceKey | undefined>;
  /** Stores the key unless one exists. Returns the key that is stored. */
  addDevice(key: StoredDeviceKey): Promise<StoredDeviceKey>;
  /** Removes the stored device key. Pins stay. */
  deleteDevice(): Promise<void>;
  readPin(machineId: string): Promise<MachinePin | undefined>;
  readPins(): Promise<MachinePin[]>;
  writePin(pin: MachinePin): Promise<void>;
  deletePin(machineId: string): Promise<void>;
}

export function memoryBackend(): KeystoreBackend {
  let device: StoredDeviceKey | undefined;
  const pins = new Map<string, MachinePin>();
  return {
    memory: true,
    readDevice: () => Promise.resolve(device),
    addDevice: (key) => {
      device ??= key;
      return Promise.resolve(device);
    },
    deleteDevice: () => {
      device = undefined;
      return Promise.resolve();
    },
    readPin: (machineId) => Promise.resolve(pins.get(machineId)),
    readPins: () => Promise.resolve([...pins.values()]),
    writePin: (pin) => {
      pins.set(pin.machineId, pin);
      return Promise.resolve();
    },
    deletePin: (machineId) => {
      pins.delete(machineId);
      return Promise.resolve();
    },
  };
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexedDB request failed"));
  });
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const name of [DEVICE_STORE, PIN_STORE]) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"));
    req.onblocked = () => reject(new Error("indexedDB open blocked"));
  });
}

/** Runs one transaction and resolves with its result once it commits. */
function transact<T>(
  db: IDBDatabase,
  store: string,
  mode: IDBTransactionMode,
  run: (objects: IDBObjectStore) => Promise<T>,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    let result: T;
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error ?? new Error("indexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("indexedDB transaction aborted"));
    run(tx.objectStore(store)).then(
      (value) => {
        result = value;
      },
      (error: unknown) => {
        try {
          tx.abort();
        } catch {}
        reject(error);
      },
    );
  });
}

export function indexedDbBackend(): KeystoreBackend {
  let dbPromise: Promise<IDBDatabase> | undefined;
  const db = (): Promise<IDBDatabase> => {
    dbPromise ??= openDb().catch((error: unknown) => {
      dbPromise = undefined;
      throw error;
    });
    return dbPromise;
  };
  return {
    readDevice: async () =>
      transact(await db(), DEVICE_STORE, "readonly", (store) =>
        request(store.get(DEVICE_KEY) as IDBRequest<StoredDeviceKey | undefined>),
      ),
    // Read and write in one readwrite transaction, so two tabs that start
    // together end up with the same key.
    addDevice: async (key) =>
      transact(await db(), DEVICE_STORE, "readwrite", async (store) => {
        const existing = await request(
          store.get(DEVICE_KEY) as IDBRequest<StoredDeviceKey | undefined>,
        );
        if (existing) return existing;
        await request(store.put(key, DEVICE_KEY));
        return key;
      }),
    deleteDevice: async () => {
      await transact(await db(), DEVICE_STORE, "readwrite", (store) =>
        request(store.delete(DEVICE_KEY)),
      );
    },
    readPin: async (machineId) =>
      transact(await db(), PIN_STORE, "readonly", (store) =>
        request(store.get(machineId) as IDBRequest<MachinePin | undefined>),
      ),
    readPins: async () =>
      transact(await db(), PIN_STORE, "readonly", (store) =>
        request(store.getAll() as IDBRequest<MachinePin[]>),
      ),
    writePin: async (pin) => {
      await transact(await db(), PIN_STORE, "readwrite", (store) =>
        request(store.put(pin, pin.machineId)),
      );
    },
    deletePin: async (machineId) => {
      await transact(await db(), PIN_STORE, "readwrite", (store) =>
        request(store.delete(machineId)),
      );
    },
  };
}

/**
 * True when this browser clones a private X25519 CryptoKey intact.
 * Structured clone runs the same code as IndexedDB.
 */
export async function canKeepX25519Key(): Promise<boolean> {
  try {
    const pair = (await crypto.subtle.generateKey({ name: "X25519" }, false, [
      "deriveBits",
    ])) as CryptoKeyPair;
    const copy: unknown = structuredClone(pair.privateKey);
    return (
      copy instanceof CryptoKey &&
      copy.type === "private" &&
      copy.algorithm.name === "X25519" &&
      copy.usages.includes("deriveBits")
    );
  } catch {
    return false;
  }
}

async function newDeviceKey(keepX25519Key: boolean): Promise<StoredDeviceKey> {
  const secrets = keepX25519Key
    ? undefined
    : {
        x25519Secret: crypto.getRandomValues(new Uint8Array(X25519_KEY_LENGTH)),
        mlkemSeed: crypto.getRandomValues(new Uint8Array(MLKEM_SEED_LENGTH)),
      };
  try {
    const pair = await generateKeyPair(secrets);
    try {
      const wrapKey = (await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ])) as CryptoKey;
      const seed = await wrapSecret(wrapKey, SEED_AAD, pair.publicKey, pair.privateKey.mlkemSeed);
      const stored: StoredDeviceKey = {
        wrapKey,
        iv: seed.iv,
        wrappedSeed: seed.ciphertext,
        publicKey: pair.publicKey,
        createdAt: Date.now(),
      };
      if (secrets) {
        stored.wrappedX25519 = await wrapSecret(
          wrapKey,
          X25519_AAD,
          pair.publicKey,
          secrets.x25519Secret,
        );
      } else {
        stored.x25519 = pair.privateKey.x25519;
      }
      return stored;
    } finally {
      wipe(pair.privateKey.mlkemSeed);
    }
  } finally {
    if (secrets) {
      wipe(secrets.x25519Secret);
      wipe(secrets.mlkemSeed);
    }
  }
}

async function wrapSecret(
  wrapKey: CryptoKey,
  label: string,
  publicKey: Uint8Array,
  secret: Bytes,
): Promise<WrappedSecret> {
  const iv = crypto.getRandomValues(new Uint8Array(WRAP_IV_LENGTH));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: wrapAad(label, publicKey) },
      wrapKey,
      secret,
    ),
  );
  return { iv, ciphertext };
}

/** Opens a wrapped secret. A secret that does not open is a damaged key. */
async function unwrapSecret(
  stored: StoredDeviceKey,
  label: string,
  wrapped: WrappedSecret,
  length: number,
): Promise<Bytes> {
  let secret: Bytes;
  try {
    secret = new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: wrapped.iv, additionalData: wrapAad(label, stored.publicKey) },
        stored.wrapKey,
        wrapped.ciphertext,
      ),
    );
  } catch (error) {
    // The wrapped secret or its key no longer match.
    if (error instanceof DOMException && error.name === "OperationError") throw damaged(error);
    throw error;
  }
  if (secret.length !== length) {
    wipe(secret);
    throw damaged();
  }
  return secret;
}

function wrapAad(label: string, publicKey: Uint8Array): Bytes {
  const prefix = utf8(label);
  const out = new Uint8Array(prefix.length + publicKey.length);
  out.set(prefix, 0);
  out.set(publicKey, prefix.length);
  return out;
}

function damaged(cause?: unknown): SealError {
  return new SealError("device-key", "stored device key is damaged", { cause });
}

function isWrappedSecret(value: WrappedSecret | undefined): value is WrappedSecret {
  return (
    typeof value === "object" &&
    value !== null &&
    ArrayBuffer.isView(value.iv) &&
    ArrayBuffer.isView(value.ciphertext)
  );
}

function isDeviceKey(value: StoredDeviceKey | undefined): value is StoredDeviceKey {
  return (
    typeof value === "object" &&
    value !== null &&
    ArrayBuffer.isView(value.publicKey) &&
    value.publicKey.length === PUBLIC_KEY_LENGTH &&
    ArrayBuffer.isView(value.iv) &&
    ArrayBuffer.isView(value.wrappedSeed) &&
    value.wrapKey instanceof CryptoKey &&
    // Exactly one form of the X25519 half.
    value.x25519 instanceof CryptoKey !== isWrappedSecret(value.wrappedX25519)
  );
}

/**
 * Asks the browser to keep this origin's storage under pressure, so an
 * eviction does not orphan this device on its machines. Safari evicts
 * after a week without a visit unless the site is persisted. Failures and
 * refusals change nothing.
 */
function requestPersistence(): void {
  try {
    const storage = typeof navigator === "undefined" ? undefined : navigator.storage;
    if (typeof storage?.persist !== "function") return;
    storage.persist().catch(() => {});
  } catch {
    // Not offered here.
  }
}

interface KeystoreOptions {
  /** Runs once a new device key is stored. Defaults to navigator.storage.persist. */
  persist?: () => void;
  /** Whether a new key keeps its X25519 CryptoKey. Defaults to canKeepX25519Key. */
  keepX25519Key?: () => Promise<boolean>;
}

export class Keystore {
  readonly #backend: KeystoreBackend;
  readonly #persist: () => void;
  readonly #keepX25519Key: () => Promise<boolean>;
  #device: Promise<StoredDeviceKey> | undefined;
  readonly #pinWrites = new OrderedQueue();

  constructor(backend: KeystoreBackend, options: KeystoreOptions = {}) {
    this.#backend = backend;
    this.#persist = options.persist ?? requestPersistence;
    this.#keepX25519Key = options.keepX25519Key ?? canKeepX25519Key;
  }

  /** Keys live in page memory only: a reload loses the device key and pins. */
  get inMemory(): boolean {
    return this.#backend.memory === true;
  }

  #stored(): Promise<StoredDeviceKey> {
    this.#device ??= (async () => {
      const existing = await this.#backend.readDevice();
      if (isDeviceKey(existing)) return existing;
      if (existing !== undefined) throw damaged();
      const created = await newDeviceKey(await this.#keepX25519Key());
      const stored = await this.#backend.addDevice(created);
      if (!isDeviceKey(stored)) throw damaged();
      // Only the tab that stored the key asks, and only where it lasts.
      if (stored === created && !this.inMemory) this.#persist();
      return stored;
    })().catch((error: unknown) => {
      this.#device = undefined;
      throw error;
    });
    return this.#device;
  }

  /**
   * This device's key pair. Creates it on first use. The seed is a fresh
   * copy: wipe privateKey.mlkemSeed when the handshake is done.
   */
  async deviceKey(): Promise<HybridKeyPair> {
    const stored = await this.#stored();
    const seed = await unwrapSecret(
      stored,
      SEED_AAD,
      { iv: stored.iv, ciphertext: stored.wrappedSeed },
      MLKEM_SEED_LENGTH,
    );
    try {
      return {
        privateKey: { x25519: await this.#x25519(stored), mlkemSeed: seed },
        publicKey: copyBytes(stored.publicKey),
      };
    } catch (error) {
      wipe(seed);
      throw error;
    }
  }

  async #x25519(stored: StoredDeviceKey): Promise<CryptoKey> {
    if (stored.x25519) return stored.x25519;
    const secret = await unwrapSecret(stored, X25519_AAD, stored.wrappedX25519!, X25519_KEY_LENGTH);
    try {
      return await importX25519Secret(secret);
    } finally {
      wipe(secret);
    }
  }

  async devicePublicKey(): Promise<Bytes> {
    return copyBytes((await this.#stored()).publicKey);
  }

  pin(machineId: string): Promise<MachinePin | undefined> {
    return this.#backend.readPin(machineId);
  }

  pins(): Promise<MachinePin[]> {
    return this.#backend.readPins();
  }

  /**
   * Checks that pk_A may be pinned for machineId and returns its
   * fingerprint as hex. Rejects with reason "pin-conflict" when another
   * machine ID holds the same node key.
   */
  async checkPin(machineId: string, publicKey: Uint8Array): Promise<string> {
    if (publicKey.length !== PUBLIC_KEY_LENGTH) {
      throw new SealError("malformed", "node public key must be 1216 bytes");
    }
    const fp = toHex(await fingerprint(publicKey));
    const pins = await this.#backend.readPins();
    const other = pins.find((pin) => pin.fingerprint === fp && pin.machineId !== machineId);
    if (other) {
      throw new SealError(
        "pin-conflict",
        `this node key is already pinned for machine ${other.machineId}`,
      );
    }
    return fp;
  }

  /** Pins pk_A for machineId. Replaces an older pin of that machine. */
  savePin(machineId: string, publicKey: Uint8Array, name: string): Promise<MachinePin> {
    return this.#pinWrites.run(async () => {
      const fp = await this.checkPin(machineId, publicKey);
      const pin: MachinePin = {
        machineId,
        publicKey: copyBytes(publicKey),
        fingerprint: fp,
        name,
        pairedAt: Date.now(),
      };
      await this.#backend.writePin(pin);
      return pin;
    });
  }

  /**
   * Deletes this device's key. The next connection makes a new one, which
   * no machine knows, so every machine needs pairing again. Pins stay.
   */
  async resetDevice(): Promise<void> {
    this.#device = undefined;
    await this.#backend.deleteDevice();
    this.#device = undefined;
  }

  /** Drops the pin of one machine. The device key stays. */
  forgetPin(machineId: string): Promise<void> {
    return this.#pinWrites.run(() => this.#backend.deletePin(machineId));
  }

  /**
   * Deletes the device key and every pin. This browser then has no
   * identity on any machine. Forget this device runs it.
   */
  forgetAll(): Promise<void> {
    return this.#pinWrites.run(async () => {
      this.#device = undefined;
      for (const pin of await this.#backend.readPins()) {
        await this.#backend.deletePin(pin.machineId);
      }
      await this.#backend.deleteDevice();
      this.#device = undefined;
    });
  }
}

let shared: Keystore | undefined;

/**
 * The browser's keystore. Falls back to memory where IndexedDB is missing.
 * Then inMemory is true and the trust screens warn that a reload loses the
 * keys.
 */
export function defaultKeystore(): Keystore {
  shared ??= new Keystore(typeof indexedDB === "undefined" ? memoryBackend() : indexedDbBackend());
  return shared;
}
