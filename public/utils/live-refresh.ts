/**
 * Module: live refresh (#2994)
 * Purpose: the overview, tasks and calendar load their own data again when
 *          another device changed something. The numbers and the polling are
 *          the shopping list's live feed (utils/live-feed.ts); this adds WHEN
 *          to load: never over what the person is doing, again after a failed
 *          load, and not for the page's own writes (the X-Live-Receipt that
 *          api.ts hands on with `yuvomi:write`).
 */
import { startLiveFeed } from './live-feed.ts';
import { hasPendingUndoableDelete } from './undo-delete.ts';

type LiveArea = 'tasks' | 'calendar' | 'rewards';

type LiveRefreshOptions = {
  areas: LiveArea[];
  /**
   * Loads and draws. Throwing or answering `false` means: try again. A load
   * takes a moment, so it asks `interrupted()` again before it redraws.
   */
  refresh: (interrupted: () => boolean) => unknown;
  signal: AbortSignal;
  /** Something of the page's own that a redraw would break, besides isPersonBusy(). */
  isBusy?: () => boolean;
  fetchVersions?: () => Promise<Array<{ area: string; version: number }>>;
  isHidden?: () => boolean;
};

const POLL_MS = 10_000;
/** How often a waiting load looks whether the person is done. No request. */
const BUSY_CHECK_MS = 1_000;

async function fetchLiveVersions() {
  const { api } = await import('/api.js');
  return (await api.get('/dashboard/versions')).data ?? [];
}

export function startLiveRefresh({
  areas,
  refresh,
  signal,
  isBusy,
  fetchVersions = fetchLiveVersions,
  isHidden = () => (typeof document !== 'undefined' ? document.hidden : false),
}: LiveRefreshOptions): void {
  if (signal.aborted) return;
  const personBusy = typeof document !== 'undefined' ? watchPerson(signal) : () => false;
  const busy = isBusy ? () => isBusy() || personBusy() : personBusy;
  let due = false;
  let loading = false;
  // The person wrote while a load was under way: its answer may be older than the
  // write, and the receipt counts the write as seen, so nothing would load again.
  let wrote = false;
  let waiting: ReturnType<typeof setTimeout> | undefined;

  const later = (ms: number) => {
    clearTimeout(waiting);
    waiting = setTimeout(load, ms);
  };
  async function load() {
    if (!due || loading || signal.aborted) return;
    if (isHidden() || busy()) { later(BUSY_CHECK_MS); return; }
    due = false;
    loading = true;
    wrote = false;
    let ok = false;
    try {
      ok = (await refresh(() => signal.aborted || wrote || busy())) !== false;
    } catch (err) {
      console.warn('[Live] refresh failed:', err);
    }
    loading = false;
    if (!ok || wrote) { due = true; later(POLL_MS); return; }
    load();
  }

  // The first answer only sets where the feed starts. If a question before it failed,
  // a change since the page's own load may already be in it: load once to be sure (#3936).
  let answered = false;
  let failedFirst = false;
  const askVersions = async () => {
    try {
      const rows = await fetchVersions();
      if (!answered && failedFirst) { due = true; queueMicrotask(load); }
      answered = true;
      return rows;
    } catch (err) {
      failedFirst = true;
      throw err;
    }
  };

  const feed = startLiveFeed<string>({
    keyField: 'area',
    fetchVersions: askVersions,
    signal,
    isHidden,
    intervalMs: POLL_MS,
    onChange: (area) => {
      if (!(areas as string[]).includes(area)) return;
      due = true;
      // All areas of one answer are reported first: one load for both.
      queueMicrotask(load);
    },
  });
  feed.poll();

  signal.addEventListener('abort', () => clearTimeout(waiting), { once: true });
  window.addEventListener('yuvomi:write', (event) => {
    wrote = true;
    const receipt: string = (event as CustomEvent).detail?.receipt ?? '';
    for (const part of receipt.split(',')) {
      const [area, before, after] = part.split(':');
      if (after) feed.acknowledge({ area, before: Number(before), after: Number(after) });
    }
  }, { signal });
  if (typeof document === 'undefined') return;
  const wake = () => { if (!isHidden()) feed.poll(); };
  document.addEventListener('visibilitychange', wake, { signal });
  window.addEventListener('focus', wake, { signal });
}

/** Open on top of the page: dialogs, sheets and menus. */
const OPEN_LAYERS = 'dialog[open], .modal-overlay, .popover-menu:popover-open';
/** A drag in progress (SortableJS), and the selection mode of the task list. */
const HANDS_ON = '.sortable-chosen, .sortable-ghost, .is-selecting';
const TEXT_FIELD = 'textarea, select, [contenteditable="true"], input:not([type="button"], [type="submit"], [type="checkbox"], [type="radio"])';
/** A press that never reported its end (pointer left the window) is over after this. */
const PRESS_LIMIT_MS = 30_000;

/**
 * Would a redraw take something away: an open dialog, the field being typed in
 * or left half filled, a finger or mouse button held down (every drag and swipe),
 * a delete that can still be undone.
 */
function watchPerson(signal: AbortSignal): () => boolean {
  let pressedSince = 0;
  const press = () => { pressedSince = Date.now(); };
  const release = () => { pressedSince = 0; };
  const options = { capture: true, passive: true, signal };
  document.addEventListener('pointerdown', press, options);
  document.addEventListener('touchstart', press, options);
  for (const type of ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'dragend']) {
    // A touch drag cancels the pointer while the finger is still down.
    document.addEventListener(type, (event) => {
      if (type === 'pointercancel' && (event as PointerEvent).pointerType === 'touch') return;
      release();
    }, options);
  }
  window.addEventListener('blur', release, { signal });

  return () => {
    if (pressedSince && Date.now() - pressedSince < PRESS_LIMIT_MS) return true;
    if (hasPendingUndoableDelete()) return true;
    if (document.querySelector(`${OPEN_LAYERS}, ${HANDS_ON}`)) return true;
    if (document.activeElement?.matches(TEXT_FIELD)) return true;
    // Typed and left: a search box keeps its words through a redraw.
    return [...document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('.app-content textarea, .app-content input[type="text"]')]
      .some((field) => field.value !== field.defaultValue && field.getClientRects().length > 0
        && !field.closest('[role="search"]') && !field.id.endsWith('-search'));
  };
}
