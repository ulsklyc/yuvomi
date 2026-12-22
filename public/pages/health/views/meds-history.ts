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
 * Teil von loadMeds(): nach einer Korrektur oder einem neuen Eintrag so weit
 * zurueck neu lesen, wie schon geblaettert war. Eine andere Person faengt vorn
 * an. Scheitert es, faellt der alte Stand weg - Rechte koennen sich geaendert
 * haben.
 */
export async function refreshHistory() {
  const old = meds.history;
  const samePerson = old.personId === meds.personId;
  const history = { ...emptyHistory(meds.personId), open: samePerson && old.open };
  meds.history = history;
  // Laeuft schon ein Nachlesen (zwei Dosen kurz hintereinander), gilt dessen Ziel.
  const depth = old.loaded ? old.rows.length : old.depth;
  if (!samePerson || depth === undefined) return;
  history.depth = depth;
  // Waehrenddessen blaettert niemand: sonst haengte sich eine Seite doppelt an.
  history.loading = true;
  const wanted = Math.max(PAGE_SIZE, depth);
  try {
    let next: string | null = null;
    do {
      const page: LogPage = await fetchPage(history, next, Math.min(MAX_PAGE_SIZE, wanted - history.rows.length));
      history.rows = [...history.rows, ...page.data];
      next = page.next_cursor;
    } while (next && history.rows.length < wanted);
    history.next = next;
    history.loaded = true;
  } catch (err) {
    console.error('[Health] med log history refresh error:', err);
    history.rows = [];
    history.error = true;
  }
  history.loading = false;
}

/**
 * Zeichnet NUR den Aufklapper neu: Aufklappen und Blaettern bauen nicht die
 * ganze Seite um. Der Fokus, der darin lag, geht auf `focus` der neuen Knoten.
 */
function redrawMedLog(root: HTMLElement, focus: (details: HTMLElement) => HTMLElement | null) {
  const old = root.querySelector('details.health-medlog');
  if (!old) return;
  const hadFocus = old.contains(document.activeElement);
  draw(old, medLogHistoryMarkup(), 'afterend');
  old.remove();
  wireMedLog(root);
  const next = root.querySelector<HTMLElement>('details.health-medlog');
  if (hadFocus && next) focus(next)?.focus();
}

const summaryOf = (details: HTMLElement) => details.querySelector<HTMLElement>('summary');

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
    // Der Fokus geht zur ersten neuen Zeile, ohne Schreibrecht (oder am Ende)
    // zum Knopf oder zur Ueberschrift.
    loadOlder(() => redrawMedLog(root, (next) => next.querySelectorAll('.health-medlog__row')[shown]?.querySelector('button')
      ?? next.querySelector<HTMLElement>('[data-medlog-older]') ?? summaryOf(next)));
  });
  if (readOnly()) return;
  // Eine Zeile im Einnahmeprotokoll korrigieren (#701).
  details.querySelectorAll<HTMLElement>('[data-medlog-edit]').forEach((row) =>
    row.addEventListener('click', () => openMedLogModal(Number(row.dataset.medlogEdit))));
}
