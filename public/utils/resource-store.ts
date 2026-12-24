/**
 * Shared in-memory resource store for preferences and master data (users,
 * categories, meta). Stage 1 of #1806.
 *
 * - Dependency-free: callers pass the fetcher so this module never imports
 *   api.ts (avoiding an import cycle while api.ts drives account lifecycle and
 *   central write invalidation).
 * - Stale-while-revalidate: a cached entry belonging to the active account is
 *   returned immediately (`fromCache: true`) while a quiet background refresh
 *   runs. Callers always know whether an answer is cached or fresh.
 * - Deduplicates concurrent in-flight requests per resource key.
 * - Invalidates centrally on writes (prefix-aware plus explicit user/profile
 *   aliases) and guards against pre-write responses overwriting newer state.
 * - Account-switch & wall-tablet safety: cleared completely on sign-out, 401
 *   expiry, pairing, and account change. An epoch counter discards any late
 *   in-flight response that started before the clear or switch.
 */

export type ResourceResult<T> = {
  data: T;
  fromCache: boolean;
};

export type ReadResourceOptions<T> = {
  /** Called once when a quiet background refresh returns fresh (non-cached) data. */
  onFresh?: (data: T) => void;
  /** Called if a quiet background refresh fails. */
  onError?: (err: unknown) => void;
  /** Bypass the cached entry and wait for the network/fetcher (still deduped). */
  fresh?: boolean;
  /** Unsubscribes background callbacks when aborted; does not cancel a shared fetch. */
  signal?: AbortSignal;
};

type CacheEntry = {
  data: unknown;
  fromCache: boolean;
  accountId: string | null;
};

type RefreshListener = {
  onFresh?: (data: unknown) => void;
  onError?: (err: unknown) => void;
  signal?: AbortSignal;
};

type InFlightEntry = {
  promise: Promise<ResourceResult<unknown>>;
  epoch: number;
  version: number;
  accountId: string | null;
  listeners: Set<RefreshListener>;
};

const WRITE_EVENT = 'yuvomi:write';

/**
 * Extra invalidation targets when a mutation path affects a shared master-data
 * list under a different URL prefix.
 */
const WRITE_ALIASES: ReadonlyArray<readonly [prefix: string, keys: readonly string[]]> = [
  ['/auth/me/profile', ['/auth/users', '/family/members']],
  ['/auth/users', ['/family/members']],
  ['/auth/invites/accept', ['/auth/users', '/family/members']],
  ['/family/members', ['/auth/users']],
];

const entries = new Map<string, CacheEntry>();
const inFlight = new Map<string, InFlightEntry>();
const keyVersions = new Map<string, number>();

let activeAccount: string | null = null;
let epoch = 0;

function pathMatchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function getKeyVersion(key: string): number {
  return keyVersions.get(key) ?? 0;
}

function bumpKeyVersion(key: string): void {
  keyVersions.set(key, getKeyVersion(key) + 1);
}

function supersededError(): Error {
  const err = new Error('Resource request superseded.');
  err.name = 'AbortError';
  return err;
}

function notifyFresh(listeners: Set<RefreshListener>, data: unknown): void {
  for (const listener of listeners) {
    if (listener.signal?.aborted) continue;
    try {
      listener.onFresh?.(data);
    } catch (err) {
      console.error('[ResourceStore] onFresh callback failed:', err);
    }
  }
}

function notifyError(listeners: Set<RefreshListener>, err: unknown): void {
  for (const listener of listeners) {
    if (listener.signal?.aborted) continue;
    try {
      listener.onError?.(err);
    } catch (cbErr) {
      console.error('[ResourceStore] onError callback failed:', cbErr);
    }
  }
}

function normalizePath(path: string): string {
  return path.split('?')[0];
}

function invalidateKey(key: string): void {
  bumpKeyVersion(key);
  entries.delete(key);
  inFlight.delete(key);
}

function startOrJoinFetch<T>(
  key: string,
  fetcher: () => Promise<ResourceResult<T>>,
  listener?: RefreshListener,
): Promise<ResourceResult<T>> {
  const reqEpoch = epoch;
  const reqVersion = getKeyVersion(key);
  const reqAccount = activeAccount;

  const existing = inFlight.get(key);
  if (existing && existing.epoch === reqEpoch && existing.version === reqVersion && existing.accountId === reqAccount) {
    if (listener && !listener.signal?.aborted) existing.listeners.add(listener);
    return existing.promise as Promise<ResourceResult<T>>;
  }

  const listeners = new Set<RefreshListener>();
  if (listener && !listener.signal?.aborted) listeners.add(listener);

  let entry!: InFlightEntry;
  let fetchPromise: Promise<ResourceResult<T>>;
  try {
    fetchPromise = Promise.resolve(fetcher());
  } catch (err) {
    fetchPromise = Promise.reject(err);
  }
  const promise = fetchPromise
    .then((result): ResourceResult<unknown> => {
      // Account changed or store was cleared while this request was in flight:
      // never cache and never notify listeners or hand old data to callers.
      if (reqEpoch !== epoch || reqAccount !== activeAccount) {
        throw supersededError();
      }
      if (inFlight.get(key) === entry) inFlight.delete(key);

      // A write invalidated this key after the GET started: do not cache the
      // pre-write response and do not notify background refresh listeners.
      if (reqVersion !== getKeyVersion(key)) {
        return { data: result.data, fromCache: true };
      }

      if (result.fromCache) {
        // Keep a previously fresh entry intact; never downgrade it with an
        // offline SW cache response and never fire onFresh for cached data.
        if (!entries.has(key)) {
          entries.set(key, { data: result.data, fromCache: true, accountId: reqAccount });
        }
        return { data: result.data, fromCache: true };
      }

      entries.set(key, { data: result.data, fromCache: false, accountId: reqAccount });
      notifyFresh(listeners, result.data);
      return { data: result.data, fromCache: false };
    })
    .catch((err) => {
      if (reqEpoch === epoch && inFlight.get(key) === entry) {
        inFlight.delete(key);
      }
      if (reqEpoch === epoch && reqVersion === getKeyVersion(key) && reqAccount === activeAccount) {
        notifyError(listeners, err);
      }
      throw err;
    });

  entry = { promise, epoch: reqEpoch, version: reqVersion, accountId: reqAccount, listeners };
  inFlight.set(key, entry);
  return promise as Promise<ResourceResult<T>>;
}

/**
 * Reads a shared resource key with stale-while-revalidate semantics:
 * - On a warm cache hit for the active account (and unless `fresh: true`),
 *   returns `{ data, fromCache: true }` immediately and starts or joins a
 *   quiet background refresh.
 * - On a cold cache (or `fresh: true`), awaits the shared in-flight request.
 */
export function readResource<T>(
  key: string,
  fetcher: () => Promise<ResourceResult<T>>,
  options: ReadResourceOptions<T> = {},
): Promise<ResourceResult<T>> {
  const { onFresh, onError, fresh = false, signal } = options;
  const cached = !fresh ? entries.get(key) : undefined;

  if (cached && cached.accountId === activeAccount) {
    const listener: RefreshListener | undefined =
      (onFresh || onError) && !signal?.aborted
        ? {
          onFresh: onFresh ? (data) => onFresh(data as T) : undefined,
          onError,
          signal,
        }
        : undefined;
    // Kick off or join the quiet background refresh without delaying the hit.
    // Errors are swallowed here because callers already received the cached
    // entry and may observe failures via `onError`.
    startOrJoinFetch(key, fetcher, listener).catch(() => {});
    return Promise.resolve({ data: cached.data as T, fromCache: true });
  }

  return startOrJoinFetch(key, fetcher);
}

/** Invalidates a single resource key and rejects any in-flight response for it from caching. */
export function invalidateResource(key: string): void {
  invalidateKey(key);
}

/** Invalidates every resource key starting with `prefix`. */
export function invalidateResourcePrefix(prefix: string): void {
  const keys = new Set<string>([...entries.keys(), ...inFlight.keys()]);
  for (const key of keys) {
    if (key.startsWith(prefix)) invalidateKey(key);
  }
}

/**
 * Invalidates cached resources affected by a successful write to `path`.
 * Matches any cached/in-flight key equal to `base` or a parent prefix of `base`
 * (e.g. `/contacts/categories/reorder` invalidates `/contacts/categories`), plus
 * the explicit user/profile aliases above.
 */
export function invalidateResourcesForWrite(path: string): void {
  const base = normalizePath(path);
  if (!base) return;

  const targets = new Set<string>();
  const knownKeys = new Set<string>([...entries.keys(), ...inFlight.keys()]);
  for (const key of knownKeys) {
    if (pathMatchesPrefix(base, key)) targets.add(key);
  }
  for (const [prefix, keys] of WRITE_ALIASES) {
    if (pathMatchesPrefix(base, prefix)) {
      for (const key of keys) targets.add(key);
    }
  }
  for (const key of targets) invalidateKey(key);
}

/** Empties the store completely and advances the epoch so late responses are dropped. */
export function clearResourceStore(): void {
  epoch += 1;
  activeAccount = null;
  entries.clear();
  inFlight.clear();
  keyVersions.clear();
}

/**
 * Binds the store to the signed-in account. Switching accounts (or discovering
 * an account id while unowned entries exist) clears the store and advances the
 * epoch so no previous account's data can leak across a wall tablet or switch.
 */
export function setResourceStoreAccount(accountId: string | number | null | undefined): void {
  const next = accountId === null || accountId === undefined || accountId === '' ? null : String(accountId);
  if (next === activeAccount) return;
  if (next === null) {
    clearResourceStore();
    return;
  }
  if (activeAccount === null && entries.size === 0 && inFlight.size === 0) {
    activeAccount = next;
    return;
  }
  clearResourceStore();
  activeAccount = next;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener(WRITE_EVENT, (event: Event) => {
    const path = (event as CustomEvent<{ path?: string }>).detail?.path;
    if (typeof path === 'string') invalidateResourcesForWrite(path);
  });
  // Every place that finds the session expired announces it with this event.
  window.addEventListener('auth:expired', clearResourceStore);
}
