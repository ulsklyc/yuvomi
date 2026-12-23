/**
 * Paging back through the intake log (#2879): GET /health/logs behind the
 * "Intake log" disclosure. The markup is medLogHistoryMarkup() in meds-doses.ts.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { draw } from '/utils/lit-draw.ts';
import { readOnly } from '../access.ts';
import { openMedLogModal } from '../dialogs/med-log.ts';
import { medLogHistoryMarkup } from './meds-doses.ts';
import type { MedicationHistoryRow, MedLogHistory } from '../types.ts';
import { emptyHistory, meds } from './meds-model.ts';

const PAGE_SIZE = 20;
/** The most the server hands out in one page. */
const MAX_PAGE_SIZE = 100;

interface LogPage { data: MedicationHistoryRow[]; next_cursor: string | null }

async function fetchPage(history: MedLogHistory, before: string | null, limit: number): Promise<LogPage> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (history.personId) query.set('user_id', String(history.personId));
  if (before) query.set('before', before);
  return await api.get(`/health/logs?${query}`) as LogPage;
}

/** The first page, or the one after the last entry shown. */
export async function loadOlder(redraw: () => void) {
  const history = meds.history;
  if (history.loading) return;
  history.loading = true;
  history.error = false;
  redraw();
  try {
    const page = await fetchPage(history, history.next, PAGE_SIZE);
    // Ein Personenwechsel waehrenddessen hat einen neuen Stand angelegt.
    if (meds.history !== history) return;
    // Ein anderswo nach hinten korrigierter Eintrag kommt noch einmal: der neue Stand gilt.
    const again = new Set(page.data.map((l) => l.id));
    history.rows = [...history.rows.filter((l) => !again.has(l.id)), ...page.data];
    history.next = page.next_cursor;
    history.loaded = true;
  } catch (err) {
    console.error('[Health] med log history error:', err);
    history.error = true;
  }
  history.loading = false;
  if (meds.history === history) redraw();
}

/**
 * Part of loadMeds(): the state of the log after a new answer. A closed log and
 * another person start empty, opening it reads the first page. An open one keeps
 * its entries on the page until rereadHistory() has brought the new state.
 */
export function carryHistory() {
  const old = meds.history;
  const history = emptyHistory(meds.personId);
  meds.history = history;
  if (old.personId !== meds.personId || !old.open) return;
  history.open = true;
  // A re-read under way (two doses in quick succession): its goal still holds.
  const depth = old.depth ?? (old.loaded ? old.rows.length : undefined);
  if (depth === undefined) return;
  Object.assign(history, { depth, rows: old.rows, next: old.next, loaded: old.loaded, loading: true });
}

/**
 * Reads the open log again as far back as it was paged, after the page itself is
 * drawn. If that fails, the old state goes: rights may have changed.
 */
export async function rereadHistory(redraw: () => void) {
  const history = meds.history;
  if (history.depth === undefined) return;
  const wanted = Math.max(PAGE_SIZE, history.depth);
  let rows: MedicationHistoryRow[] = [];
  let next: string | null = null;
  try {
    do {
      const page: LogPage = await fetchPage(history, next, Math.min(MAX_PAGE_SIZE, wanted - rows.length));
      if (meds.history !== history) return;
      rows = [...rows, ...page.data];
      next = page.next_cursor;
    } while (next && rows.length < wanted);
    Object.assign(history, { rows, next, loaded: true });
  } catch (err) {
    console.error('[Health] med log history refresh error:', err);
    if (meds.history !== history) return;
    Object.assign(history, { rows: [], next: null, loaded: false, error: true });
  }
  history.depth = undefined;
  history.loading = false;
  redraw();
}

/**
 * Zeichnet NUR den Aufklapper neu: Aufklappen und Blaettern bauen nicht die
 * ganze Seite um. Der Fokus, der darin lag, geht auf `focus` der neuen Knoten.
 */
function redrawMedLog(root: HTMLElement, focus: (details: HTMLElement) => HTMLElement | null) {
  const old = root.querySelector('details.health-medlog');
  if (!old) return;
  const hadFocus = old.contains(document.activeElement);
  const entry = document.activeElement?.closest<HTMLElement>('[data-medlog-edit]')?.dataset.medlogEdit;
  draw(old, medLogHistoryMarkup(), 'afterend');
  old.remove();
  wireMedLog(root);
  const next = root.querySelector<HTMLElement>('details.health-medlog');
  if (!hadFocus || !next) return;
  const same = entry ? next.querySelector<HTMLElement>(`[data-medlog-edit="${entry}"]`) : null;
  // Without `preventScroll` the page would jump: the target takes the place of the old one.
  (same ?? focus(next))?.focus({ preventScroll: true });
}

const summaryOf = (details: HTMLElement) => details.querySelector<HTMLElement>('summary');

/** The end of the list, or the heading where nothing older is left. */
const endOf = (details: HTMLElement) => details.querySelector<HTMLElement>('[data-medlog-older]') ?? summaryOf(details);

/** The entry at `index`: its button, or without write access the row itself. */
function entryAt(details: HTMLElement, index: number) {
  const row = details.querySelectorAll<HTMLElement>('.health-medlog__row')[index];
  const button = row?.querySelector<HTMLElement>('button');
  if (row && !button) row.tabIndex = -1;
  return button ?? row ?? null;
}

/** The step after renderMedsShell(): the open log catches up with what was booked. */
export function rereadMedLog() {
  return rereadHistory(() => {
    if (!meds.root) return;
    const onHeading = Boolean(document.activeElement?.closest('details.health-medlog > summary'));
    redrawMedLog(meds.root, onHeading ? summaryOf : endOf);
  });
}

export function wireMedLog(root: HTMLElement) {
  const details = root.querySelector<HTMLDetailsElement>('details.health-medlog');
  if (!details) return;
  details.addEventListener('toggle', () => {
    meds.history.open = details.open;
    // Erst beim Aufklappen: der Einstieg in die Gesundheit bleibt bei einer
    // Anfrage fuer alle Medikamente (R23 S11).
    if (details.open && !meds.history.loaded && !meds.history.error) loadOlder(() => redrawMedLog(root, summaryOf));
  });
  details.querySelector('[data-medlog-older]')?.addEventListener('click', () => {
    const shown = details.querySelectorAll('.health-medlog__row').length;
    // Der Fokus geht zur ersten neuen Zeile; solange sie laedt, bleibt er auf dem Knopf.
    loadOlder(() => redrawMedLog(root, (next) => entryAt(next, shown) ?? endOf(next)));
  });
  if (readOnly()) return;
  // Eine Zeile im Einnahmeprotokoll korrigieren (#701).
  details.querySelectorAll<HTMLElement>('[data-medlog-edit]').forEach((row) =>
    row.addEventListener('click', () => openMedLogModal(Number(row.dataset.medlogEdit))));
}
