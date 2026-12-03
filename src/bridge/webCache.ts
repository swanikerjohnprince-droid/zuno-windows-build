/**
 * The data cache, in IndexedDB.
 *
 * The desktop build keeps it in a directory of one-JSON-file-per-entry under the app
 * cache dir, with an LRU eviction pass on every write. The browser equivalent is a
 * single IndexedDB object store with the same three fields per entry, and the same
 * eviction rule — which matters, because this cache is what makes a library revisit
 * instant and what makes the app usable offline.
 *
 * `localStorage` was not an option: it is synchronous, string-only, and capped around
 * 5 MB. A library snapshot alone outgrows that.
 */

const DB_NAME = "zuno-cache-v1";
const STORE_NAME = "entries";
const META_STORE = "meta";
const DB_VERSION = 1;

const DEFAULT_MAX_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB, matching the Rust default.

type CacheEntry = {
  key: string;
  value: string;
  updatedAtMs: number;
  lastAccessedMs: number;
  byteLength: number;
};

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
        store.createIndex("lastAccessedMs", "lastAccessedMs");
      }
      if (!db.objectStoreNames.contains(META_STORE)) {
        db.createObjectStore(META_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("could not open the cache"));
  });
  return dbPromise;
}

function tx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const request = run(transaction.objectStore(storeName));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("cache request failed"));
  }));
}

async function readMeta<T>(key: string, fallback: T): Promise<T> {
  try {
    const value = await tx<T | undefined>(META_STORE, "readonly", (store) => store.get(key));
    return value === undefined ? fallback : value;
  } catch {
    return fallback;
  }
}

async function writeMeta(key: string, value: unknown): Promise<void> {
  try {
    await tx(META_STORE, "readwrite", (store) => store.put(value, key));
  } catch {
    // A failed metadata write only costs the eviction ceiling.
  }
}

export type CacheStats = {
  maxBytes: number;
  usedBytes: number;
  entryCount: number;
};

export async function cacheGet(key: string): Promise<string | null> {
  try {
    const entry = await tx<CacheEntry | undefined>(STORE_NAME, "readonly", (store) => store.get(key));
    if (!entry) return null;

    // Touch on read, the way the Rust cache does: eviction is by last access, not by age.
    const touched: CacheEntry = { ...entry, lastAccessedMs: Date.now() };
    await tx(STORE_NAME, "readwrite", (store) => store.put(touched));
    return entry.value;
  } catch {
    return null;
  }
}

export async function cacheSet(key: string, value: string): Promise<{ changed: boolean }> {
  const existing = await tx<CacheEntry | undefined>(STORE_NAME, "readonly", (store) => store.get(key));
  const changed = existing?.value !== value;
  const now = Date.now();

  const entry: CacheEntry = {
    key,
    value,
    updatedAtMs: changed ? now : existing?.updatedAtMs ?? now,
    lastAccessedMs: now,
    byteLength: value.length * 2, // UTF-16 code units, which is what the bytes cost.
  };

  await tx(STORE_NAME, "readwrite", (store) => store.put(entry));
  await enforceCacheLimit();
  return { changed };
}

/** Deletes least-recently-accessed entries until the store is under its ceiling. */
async function enforceCacheLimit(): Promise<void> {
  const maxBytes = await readMeta<number>("maxBytes", DEFAULT_MAX_BYTES);
  const entries = await tx<CacheEntry[]>(STORE_NAME, "readonly", (store) => store.getAll());
  if (!entries.length) return;

  let used = entries.reduce((sum, entry) => sum + entry.byteLength, 0);
  if (used <= maxBytes) return;

  entries.sort((a, b) => a.lastAccessedMs - b.lastAccessedMs);
  for (const entry of entries) {
    if (used <= maxBytes) break;
    await tx(STORE_NAME, "readwrite", (store) => store.delete(entry.key));
    used -= entry.byteLength;
  }
}

export async function cacheStats(): Promise<CacheStats> {
  const maxBytes = await readMeta<number>("maxBytes", DEFAULT_MAX_BYTES);
  const entries = await tx<CacheEntry[]>(STORE_NAME, "readonly", (store) => store.getAll());
  return {
    maxBytes,
    usedBytes: entries.reduce((sum, entry) => sum + entry.byteLength, 0),
    entryCount: entries.length,
  };
}

export async function cacheSetMaxBytes(maxBytes: number): Promise<CacheStats> {
  await writeMeta("maxBytes", maxBytes);
  await enforceCacheLimit();
  return cacheStats();
}

export async function cacheClear(): Promise<CacheStats> {
  await tx(STORE_NAME, "readwrite", (store) => store.clear());
  return cacheStats();
}

/** Wipes everything the app stored, for "delete all app data". */
export async function cacheClearAll(): Promise<void> {
  await tx(STORE_NAME, "readwrite", (store) => store.clear());
  await tx(META_STORE, "readwrite", (store) => store.clear());
}
