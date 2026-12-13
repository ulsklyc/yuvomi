/**
 * The loads of the page: overview, pocket money, catalog, ledger.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { api } from '/api.js';
import { state } from './state.ts';
import { isAdmin, actingAsDisplay } from './common.ts';
import type { Redemption } from './types.ts';

export async function loadOverview() {
  // Alte Salden für den Count-up merken, bevor sie überschrieben werden.
  state.prevBalances = new Map((state.overview?.balances || []).map((b): [number, number] => [b.id, b.balance]));
  const res = await api.get('/rewards/overview');
  state.overview = res.data;
  state.catalog = res.data.catalog || [];
  // WER AN DIESEM TABLETT EINLOESEN DARF (#1209). Die Uebersicht selbst
  // beantwortet das nicht: sie kennt Punktestaende, nicht Rechte, und `me` ist
  // hier das Geraet. Der Fallback ist eine LEERE Liste - ohne Antwort weiss
  // diese Seite nicht, fuer wen sie fragen darf, und kein Knopf ist die
  // richtige Richtung fuer einen Irrtum.
  if (actingAsDisplay()) {
    const people = await api.get('/displays/people').catch(() => ({ data: [] }));
    state.displayPeople = people.data ?? [];
  }
  if (isAdmin()) {
    // `kind=all`: ohne die Angabe liefert die Route nur Praemien-Anfragen (#1734).
    const r = await api.get('/rewards/redemptions?status=pending&kind=all');
    state.redemptions = r.data || [];
  } else {
    const r = await api.get('/rewards/redemptions?kind=all');
    state.redemptions = (r.data || []).filter((x: Redemption) => x.user_id === state.overview!.me && x.status === 'pending');
  }
}

/* TASCHENGELD (#1734). Die Antwort ist schon gefiltert: ein Kind bekommt
 * hoechstens sein eigenes Konto, Eltern alle, ein Wandtablett keins. Die Seite
 * zeigt, was ankommt, und filtert nichts nach - was ein Geschwisterkind nicht
 * sehen soll, geht gar nicht erst ueber die Leitung. Am Tablett wird nicht
 * einmal gefragt. Scheitert die Abfrage, bleibt `null` und der Abschnitt
 * entfaellt: eine leere Liste hiesse "es gibt kein Taschengeld". */
export async function loadMoney() {
  if (actingAsDisplay()) { state.money = null; return; }
  try {
    state.money = (await api.get('/rewards/money')).data;
  } catch {
    state.money = null;
  }
}

export async function loadCatalog() {
  const res = await api.get(`/rewards/catalog${isAdmin() ? '?all=1' : ''}`);
  state.catalog = res.data || [];
}

export async function loadLedger() {
  const q = state.ledgerFilter ? `?user_id=${encodeURIComponent(state.ledgerFilter)}` : '';
  const res = await api.get(`/rewards/ledger${q}`);
  state.ledger = res.data || [];
}

/* Die letzten Buchungen fuer die Seitenspalte der Uebersicht - ungefiltert,
 * unabhaengig vom Filter des Verlaufs-Reiters. Scheitert die Abfrage, bleibt
 * der Wert `null` und die Spalte entfaellt: eine leere Liste hiesse "es gibt
 * keine Buchungen", und das weiss die Seite dann gerade nicht. */
const RECENT_LEDGER_ROWS = 6;

export async function loadRecentLedger() {
  try {
    const res = await api.get(`/rewards/ledger?limit=${RECENT_LEDGER_ROWS}`);
    state.recentLedger = (res.data || []).slice(0, RECENT_LEDGER_ROWS);
  } catch {
    state.recentLedger = null;
  }
}
