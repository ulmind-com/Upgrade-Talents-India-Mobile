import * as FileSystem from "expo-file-system/legacy";

/**
 * Stale-while-revalidate cache for read-only API data.
 *
 *  · `peek(key)`      what's in memory right now (sync) — screens render it on the first frame
 *  · `hydrate(key)`   memory, else the copy saved on the phone from the last session
 *  · `cached(key, fn)` the network, but only once: callers asking for the same key at the
 *                     same time share one request, and a result younger than `fresh` ms is
 *                     reused instead of calling again
 *
 * Successful results are kept in memory and (for `persist` keys) written to the
 * cache directory, so the next launch shows the last data instantly while the
 * fresh copy loads quietly in the background. Failures never overwrite good data.
 */

type Entry = { t: number; data: unknown };

const VERSION = 1; // bump to drop every saved copy after a payload shape change
const DIR = `${FileSystem.cacheDirectory}api-cache-v${VERSION}/`;
const mem = new Map<string, Entry>();
const inflight = new Map<string, Promise<unknown>>();
const pendingWrites = new Map<string, ReturnType<typeof setTimeout>>();
let dirReady: Promise<void> | null = null;

const fileFor = (key: string) => DIR + key.replace(/[^a-zA-Z0-9_.-]/g, "_") + ".json";

function ensureDir() {
  if (!dirReady) {
    dirReady = FileSystem.makeDirectoryAsync(DIR, { intermediates: true }).catch(() => {});
  }
  return dirReady;
}

/** In-memory copy, if any (sync). */
export function peek<T>(key: string): T | undefined {
  return mem.get(key)?.data as T | undefined;
}

/** Age in ms of the in-memory copy (Infinity if none). */
export function ageOf(key: string) {
  const e = mem.get(key);
  return e ? Date.now() - e.t : Infinity;
}

/** Memory first, then the copy saved on disk by an earlier session. */
export async function hydrate<T>(key: string): Promise<T | undefined> {
  const hit = mem.get(key);
  if (hit) return hit.data as T;
  try {
    const raw = await FileSystem.readAsStringAsync(fileFor(key));
    const e = JSON.parse(raw) as Entry;
    if (e && "data" in e) {
      // a copy from disk is "old" for freshness purposes, whatever its stamp says,
      // so the first screen that wants it still refreshes it once
      if (!mem.has(key)) mem.set(key, { t: Math.min(e.t, Date.now() - 24 * 3600_000), data: e.data });
      return e.data as T;
    }
  } catch {
    /* nothing saved yet */
  }
  return undefined;
}

function save(key: string, data: unknown, persist: boolean) {
  const e = { t: Date.now(), data };
  mem.set(key, e);
  if (!persist) return;
  // coalesce bursts of writes for the same key
  const prev = pendingWrites.get(key);
  if (prev) clearTimeout(prev);
  pendingWrites.set(
    key,
    setTimeout(() => {
      pendingWrites.delete(key);
      ensureDir()
        .then(() => FileSystem.writeAsStringAsync(fileFor(key), JSON.stringify(e)))
        .catch(() => {});
    }, 400),
  );
}

export type CacheOpts = {
  /** Reuse a result younger than this many ms instead of calling again. Default 30s. */
  fresh?: number;
  /** Also keep a copy on the phone for the next launch. Default true. */
  persist?: boolean;
  /** Ignore freshness and hit the network (pull-to-refresh). Concurrent calls still share one request. */
  force?: boolean;
};

/** Fetch through the cache: one request per key at a time, fresh results reused. */
export function cached<T>(key: string, fn: () => Promise<T>, opts: CacheOpts = {}): Promise<T> {
  const { fresh = 30_000, persist = true, force = false } = opts;
  if (!force && ageOf(key) < fresh) return Promise.resolve(peek<T>(key) as T);
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const p = fn()
    .then((data) => {
      save(key, data, persist);
      return data;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Drop one key (e.g. after the user changes something it shows). */
export function invalidate(key: string) {
  mem.delete(key);
  FileSystem.deleteAsync(fileFor(key), { idempotent: true }).catch(() => {});
}

/** Drop every per-user key on sign-out so the next account never sees the last one's data. */
export function clearUserCache(prefix = "u:") {
  for (const k of [...mem.keys()]) if (k.startsWith(prefix)) invalidate(k);
}
