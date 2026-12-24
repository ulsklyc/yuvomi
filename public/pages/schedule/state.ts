/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { todayKey } from '/shared/date.ts';
import type { ScheduleModuleState, ScheduleHooks } from './types.ts';
import { accountScopedKey, migrateLegacyAccountKey } from '/shared/account-scoped-storage.ts';
// Die drei Berichtszeitraeume der Auswertung - EINE Liste fuer Segment und
// Auswahlfeld (R9 M11), damit beide nie verschiedene Wahlen anbieten.
export const STATISTICS_RANGES = [['current', 'schedule.currentMonth'], ['months', 'schedule.selectedMonths'], ['custom', 'schedule.customRange']];
// "Uebersicht"-Tab: mehrere Haushaltsmitglieder nebeneinander vergleichen
// (#1018 - Stundenplaene mehrerer Kinder). people kommt vorgefiltert vom
// Server (GET /schedule/household-members, householdMemberSql()); selectedIds
// ist rein clientseitig und loest nie einen Fetch aus - nur der Wochenwechsel
// tut das (siehe refreshOverview()).
const OVERVIEW_SELECTION_KEY = 'yuvomi:schedule:overview:people';
const OVERVIEW_VIEW_KEY = 'yuvomi:schedule:overview:mode';

function loadSavedOverviewViewMode() {
  try { return localStorage.getItem(OVERVIEW_VIEW_KEY) === 'day' ? 'day' : 'week'; } catch { return 'week'; }
}

export function saveOverviewViewMode(mode: string) {
  try { localStorage.setItem(OVERVIEW_VIEW_KEY, mode); } catch {}
}

/**
 * Reine Filterfunktion: eine gespeicherte Auswahl gegen die Liste der heute
 * tatsaechlich waehlbaren Personen pruefen. Eine veraltete Id (Haushaltshilfe
 * geworden, entfernter Gast, geloeschtes Konto) faellt still heraus statt
 * einen Fehler zu werfen - dieselbe Toleranz wie calendar.js'
 * normalizeCalendarView() gegenueber einem unbekannten gespeicherten Wert.
 */
export function normalizeOverviewSelection(rawIds: unknown, eligibleIds: readonly number[]) {
  if (!Array.isArray(rawIds)) return [];
  // IN DER REIHENFOLGE DER WAEHLBAREN, NICHT DER GESPEICHERTEN (#1644). Die
  // Spuren stehen in der Haushaltsreihenfolge, in der `eligibleIds` vom Server
  // kommt. Die gespeicherte Folge war die des Auswahlfelds beim letzten
  // Antippen - nach einem Umordnen der Familie haette sie die alte Ordnung
  // gehalten, bis jemand ein Haekchen anfasst.
  const chosen = new Set(rawIds);
  return [...eligibleIds].filter((id) => chosen.has(id));
}

/** The per-account storage key (#3588): a shared tablet must not hand the next
 * person who signs in the household-member selection of whoever used it before
 * them. */
function overviewSelectionKey() { return accountScopedKey(OVERVIEW_SELECTION_KEY, scheduleMod.currentUserId); }

export function loadSavedOverviewSelection() {
  try {
    const key = overviewSelectionKey();
    if (!key) return [];
    migrateLegacyAccountKey(OVERVIEW_SELECTION_KEY, key);
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.map(Number) : [];
  } catch { return []; }
}

/* Hat die Person je selbst gewaehlt? Eine gespeicherte LEERE Auswahl ist eine
 * Wahl ("Auswahl leeren") und bleibt leer; nur wer nie gewaehlt hat, bekommt
 * die Vorgabe aus initialOverviewSelection(). */
export function hasSavedOverviewSelection() {
  try {
    const key = overviewSelectionKey();
    return key != null && localStorage.getItem(key) !== null;
  } catch { return false; }
}

/**
 * Die Auswahl, mit der der Vergleich aufgeht (Entscheidung R17, E1): die
 * gespeicherte, und ohne eine solche DIE EIGENE PERSON - der Startreiter zeigt
 * sofort einen Plan statt der Aufforderung, erst jemanden zu waehlen. Wer
 * selbst nicht waehlbar ist (kein Haushaltsmitglied in der Liste), startet
 * leer wie bisher. Rein: Eingaben als Parameter, damit ein Test sie belegt.
 */
export function initialOverviewSelection({ saved, hasSaved, eligibleIds, ownId }: {
  saved: number[] | null | undefined;
  hasSaved: boolean;
  eligibleIds: number[];
  ownId: number | string | null | undefined;
}) {
  if (hasSaved) return normalizeOverviewSelection(saved, eligibleIds);
  return normalizeOverviewSelection(ownId == null ? [] : [Number(ownId)], eligibleIds.map(Number));
}

export function saveOverviewSelection(ids: number[]) {
  try { const key = overviewSelectionKey(); if (key) localStorage.setItem(key, JSON.stringify(ids)); } catch {}
}

// --------------------------------------------------------
// Modul-Zustand: die Variablen, die die Teile neu setzen
// --------------------------------------------------------

/** Die frueheren Modul-`let`s von schedule.js, als Felder EINES Objekts: ein Import ist nur lesbar. */
export const scheduleMod: ScheduleModuleState = {

  // ZWEISPALTIG: Schedule is a full-width responsive library and statistics view;
  // constraining its row lists to the narrow reading measure would recreate the
  // unused desktop column this module intentionally avoids.

  root: undefined,
  scheduleFab: null,
  scheduleTablist: null,
  currentUserId: null,
  canManageOthers: false,
  activeView: 'overview',
  // Der letzte Ladeversuch scheiterte: update() rendert dann ganz neu (render()).
  loadFailed: false,
  // Der Vorgabewert oben gilt nur, bevor jemals entschieden wurde - render()
  // setzt ihn beim ALLERERSTEN Laden dieses Moduls (in dieser Sitzung) auf den
  // Startreiter "Vergleich" (R17, siehe dort), aber niemals danach: `activeView` ist ausdruecklich
  // Zustand, der einen Tab-Wechsel und einen Seitenbesuch ueberlebt (Kommentar an
  // render() weiter unten), ein spaeterer Besuch soll die eigene Tab-Wahl der
  // Person nicht wieder ueberschreiben.
  initialViewDecided: false,
  state: { users: [], types: [], customFields: [], patterns: [], overrides: [], extras: [], entries: [], warnings: [], reminderOffsetMinutes: null, weeklyHours: null, overtimeEnabled: true, hiddenTemplates: [] },
  statistics: { userId: null, range: 'current', monthFrom: '', monthTo: '', from: '', to: '', entries: [], bounds: null, loading: false, error: false },
  // Generationszaehler gegen ein Wettrennen zweier ueberlappender Ladevorgaenge
  // (schnelles Tab-Wechseln/Woche-Vor-Zurueck/erneutes Absenden des Filters):
  // jeder Aufruf reserviert sich vor dem eigentlichen Fetch die naechste Nummer,
  // und nur wer beim Zurueckkommen noch die AKTUELLE Nummer traegt, darf sein
  // Ergebnis uebernehmen - eine spaeter gestartete, aber frueher zurueckkommende
  // Anfrage gewinnt sonst gegen eine juengere, die correcter waere. Dasselbe
  // Prinzip wie calendar.js' createCalendarLoadCoordinator(), hier als schlichter
  // lokaler Zaehler statt einer geteilten Abstraktion (kein weiteres Modul
  // braucht das gleiche Muster).
  statisticsRequestId: 0,
  overviewRequestId: 0,
  overview: { people: [], selectedIds: [], weekCursor: todayKey(), viewMode: loadSavedOverviewViewMode(), entries: [], holidays: [], loading: false, error: false },

  /* Richtung des naechsten Reiterwechsels (R16, Bewegung). Der Klick in der
   * Leiste navigiert ueber den Router (navigateToView -> navigate ->
   * update -> activateView); die Richtung reist deshalb nicht als Argument,
   * sondern wartet hier auf GENAU den naechsten activateView() und faellt dann.
   * null = kein Reiterwechsel (Deep-Link, Retry, FAB): tauschen ohne Blende. */
  pendingTabDirection: null,
  // Die naechste fertige Uebersicht stellt die Seite auf die laufende Stunde
  // (alignOverviewToNow()) - beim Oeffnen des Reiters und bei "Heute".
  overviewAlignPending: false,
  // Welcher Reiter zuletzt gezeichnet wurde (renderPage: neuer Reiter beginnt oben).
  renderedView: null,

  // Label und Feld gehoeren zusammen: ohne `for`/`id` hoerte ein Screenreader
  // in beiden Schichtplan-Dialogen nur "Eingabefeld" (A2 P1-1). Das erste
  // beschriftbare Feld des Controls (input ausser hidden, select, textarea)
  // bekommt eine fortlaufende id, sofern es keine eigene traegt; die
  // Datumsauswahl benennt ihr inneres Feld selbst ueber ihr `label`-Attribut,
  // der Symbol-Knopf ueber seinen Text.
  formFieldSeq: 0,
};

/** Die Aufrufe aus einem tieferen Teil hinauf in einen hoeheren (schedule/index.ts setzt sie). */
export const scheduleHooks: ScheduleHooks = {
  renderPage: null,
  reloadAfterWrite: null,
  action: null,
};
