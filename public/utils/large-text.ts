/**
 * Module: larger text per member (#2886)
 * Purpose: The one writer of `data-large-text` on <html> (styles/reset.css raises the rem basis
 *          there) and of its copy on this device, which theme-init.js reads before the first
 *          paint. The preference itself belongs to the account (`large_text`, GET /preferences).
 * Dependencies: none.
 */
const KEY = 'yuvomi-large-text';
const ATTRIBUTE = 'data-large-text';

// Counts the member's choices and session ends: an answer from before the last one is out of date.
let revision = 0;
// A choice whose save has not been answered yet: returning to the sheet reads this, not a stale cache.
let pending: { on: boolean; mark: number } | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function applyLargeText(on: boolean): void {
  document.documentElement.toggleAttribute(ATTRIBUTE, on);
  try {
    if (on) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch { /* storage unavailable: the size holds until the next load */ }
}

export function isLargeTextOn(): boolean {
  return document.documentElement.hasAttribute(ATTRIBUTE);
}

export function pendingLargeText(): boolean | null {
  return pending ? pending.on : null;
}

export function onLargeTextChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The size the appearance switch should draw for a preferences answer whose read began at `mark`. */
export function displayedLargeText(fetched: boolean | undefined, mark: number): boolean {
  if (pending !== null) return pending.on;
  if (typeof fetched === 'boolean' && mark === revision) return fetched;
  return isLargeTextOn();
}

/** The session ended: the default size, and nothing still on its way may change it. */
export function forgetLargeText(): void {
  revision += 1;
  pending = null;
  applyLargeText(false);
  notify();
}

/** The member's choice. It applies after the server's yes, unless the session or a newer choice moved on. */
export async function saveLargeText(on: boolean, save: () => Promise<unknown>): Promise<void> {
  const mine = ++revision;
  pending = { on, mark: mine };
  notify();
  try {
    await save();
    if (mine !== revision) return;
    // Once more: a read that started during the save may hold the state from before it.
    revision += 1;
    applyLargeText(on);
  } finally {
    if (pending?.mark === mine) {
      pending = null;
      notify();
    }
  }
}

/** Taken before a read of `/preferences` and handed to applyFetchedLargeText() with its answer. */
export function largeTextMark(): number {
  return revision;
}

export function applyFetchedLargeText(on: boolean | undefined, mark: number): void {
  if (pending !== null) return;
  if (typeof on === 'boolean' && mark === revision) applyLargeText(on);
}

/**
 * What `/preferences` says at the start of a session. An answer without the field switches it off
 * (another account, a paired display). The offline snapshot (sw.js) does not carry it and may be
 * older than the choice, so it leaves the device copy alone.
 */
export function applyStoredLargeText(response: { offlineSnapshot?: boolean; data?: { large_text?: boolean } | null } | null | undefined, mark = revision): void {
  if (!response?.data || response.offlineSnapshot || mark !== revision) return;
  applyLargeText(response.data.large_text === true);
}
