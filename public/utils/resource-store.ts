/**
 * Shared in-memory resource store for lists, preferences and master data.
 * Stage 1 of #1806.
 *
 * - `peekResource` gives the last answer of this session, `readResource` asks
 *   again; a page draws the first and replaces it with the second.
 * - Dependency-free: callers pass the fetcher so this module never imports
 *   api.ts (avoiding an import cycle while api.ts drives account lifecycle and
 *   central write invalidation).
 * - Deduplicates concurrent in-flight requests per resource key.
 * - Invalidates centrally on writes and guards against pre-write responses
 *   being remembered.
 * - Account-switch & wall-tablet safety: cleared completely on sign-out, 401
 *   expiry, pairing, and account change. An epoch counter discards any late
 *   in-flight response that started before the clear or switch.
 */

export type ResourceResult<T> = {
  data: T;
  /** The answer is the service worker's offline copy, not the server's. */
  fromCache: boolean;
};

type CacheEntry = {
  data: unknown;
  accountId: string | null;
};

type InFlightEntry = {
  promise: Promise<ResourceResult<unknown>>;
  epoch: number;
  version: number;
  accountId: string | null;
};

const WRITE_EVENT = 'yuvomi:write';

/**
 * Extra invalidation targets when a mutation path affects a shared master-data
 * list under a different URL prefix.
 */
const WRITE_ALIASES: ReadonlyArray<readonly [prefix: string, keys: readonly string[]]> = [
  ['/auth/me/profile', ['/auth/users', '/family/members', '/contacts']],
  ['/auth/users', ['/family/members', '/contacts']],
  ['/auth/invites/accept', ['/auth/users', '/family/members', '/contacts']],
  ['/family/members', ['/auth/users', '/contacts']],
  // The other routes that write contact rows, or change how the list reads
  // (the name order is a preference).
  ['/birthdays', ['/contacts']],
  ['/split-expenses', ['/contacts']],
  ['/housekeeping', ['/contacts']],
  ['/backup', ['/contacts']],
  ['/preferences', ['/contacts']],
];

const entries = new Map<string, CacheEntry>();
const inFlight = new Map<string, InFlightEntry>();
const keyVersions = new Map<string, number>();

/** The signed-in account as every tab of this browser sees it. */
const ACCOUNT_MARK = 'yuvomi:account';

let activeAccount: string | null = null;
let epoch = 0;

function pathMatchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function bumpKeyVersion(key: string): void {
  keyVersions.set(key, resourceVersion(key) + 1);
}

function supersededError(): Error {
  const err = new Error('Resource request superseded.');
  err.name = 'AbortError';
  return err;
}

function normalizePath(path: string): string {
  return path.split('?')[0];
}

function invalidateKey(key: string): void {
  bumpKeyVersion(key);
  entries.delete(key);
  inFlight.delete(key);
}

function markAccount(accountId: string | null): void {
  try {
    if (accountId === null) globalThis.localStorage?.removeItem(ACCOUNT_MARK);
    else globalThis.localStorage?.setItem(ACCOUNT_MARK, accountId);
  } catch { /* blocked storage: the mark then never matches, nothing is shown from memory */ }
}

/** Another tab signed out, or someone else signed in there. */
function accountChangedElsewhere(): boolean {
  try {
    const mark = globalThis.localStorage?.getItem(ACCOUNT_MARK);
    return mark !== undefined && mark !== activeAccount;
  } catch {
    return true;
  }
}

/** The last answer remembered for `key` and the active account, if any. */
export function peekResource<T>(key: string): T | undefined {
  const cached = entries.get(key);
  if (!cached || cached.accountId !== activeAccount || accountChangedElsewhere()) return undefined;
  return cached.data as T;
}

/** Changes with every write that drops `key`: an answer asked for earlier may predate it. */
export function resourceVersion(key: string): number {
  return keyVersions.get(key) ?? 0;
}

/** Asks for `key` again, shares a request already on its way, and remembers the answer. */
export function readResource<T>(
  key: string,
  fetcher: () => Promise<ResourceResult<T>>,
): Promise<ResourceResult<T>> {
  const reqEpoch = epoch;
  const reqVersion = resourceVersion(key);
  const reqAccount = activeAccount;
  const askedForAnother = accountChangedElsewhere();

  const existing = inFlight.get(key);
  if (existing && existing.epoch === reqEpoch && existing.version === reqVersion && existing.accountId === reqAccount) {
    return existing.promise as Promise<ResourceResult<T>>;
  }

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
      // never remember it and never hand old data to callers.
      if (reqEpoch !== epoch || reqAccount !== activeAccount) {
        throw supersededError();
      }
      if (inFlight.get(key) === entry) inFlight.delete(key);

      // A write invalidated this key after the GET started: do not remember
      // the pre-write response.
      if (reqVersion !== resourceVersion(key)) {
        return { data: result.data, fromCache: result.fromCache };
      }

      // The tabs share one session cookie: with another account signed in elsewhere,
      // this answer is theirs and must not be kept under the account of this tab.
      if (askedForAnother || accountChangedElsewhere()) return result;

      // Never replace a remembered answer with the offline copy.
      if (!result.fromCache || !entries.has(key)) {
        entries.set(key, { data: result.data, accountId: reqAccount });
      }
      return result;
    })
    .catch((err) => {
      if (reqEpoch === epoch && inFlight.get(key) === entry) {
        inFlight.delete(key);
      }
      throw err;
    });

  entry = { promise, epoch: reqEpoch, version: reqVersion, accountId: reqAccount };
  inFlight.set(key, entry);
  return promise as Promise<ResourceResult<T>>;
}

/** Invalidates a single resource key and rejects any in-flight response for it from caching. */
export function invalidateResource(key: string): void {
  invalidateKey(key);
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
  markAccount(null);
}

/**
 * Binds the store to the signed-in account. Switching accounts (or discovering
 * an account id while unowned entries exist) clears the store and advances the
 * epoch so no previous account's data can leak across a wall tablet or switch.
 */
export function setResourceStoreAccount(accountId: string | number | null | undefined): void {
  const next = accountId === null || accountId === undefined || accountId === '' ? null : String(accountId);
  if (next === activeAccount) {
    markAccount(next);
    return;
  }
  if (next === null) {
    clearResourceStore();
    return;
  }
  if (activeAccount === null && entries.size === 0 && inFlight.size === 0) {
    activeAccount = next;
    markAccount(next);
    return;
  }
  clearResourceStore();
  activeAccount = next;
  markAccount(next);
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener(WRITE_EVENT, (event: Event) => {
    const path = (event as CustomEvent<{ path?: string }>).detail?.path;
    if (typeof path === 'string') invalidateResourcesForWrite(path);
  });
  // Every place that finds the session expired announces it with this event.
  window.addEventListener('auth:expired', clearResourceStore);
}
