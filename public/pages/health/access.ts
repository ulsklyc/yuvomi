/**
 * Health preferences, visibility defaults, care grants and the read-only latch.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { canUseFasting, isNavModuleReadOnly } from '/permissions.js';
import { healthState } from './state.ts';
import { isOwnCycleView } from './views/cycle-model.ts';
import { takeStartPreferences } from '/shell/navigation.ts';

export async function loadHealthPrefs() {
  try {
    // Ist die Gesundheit die erste Seite, hat der Start `/preferences` schon
    // angefragt (utils/start-handoff.js): diese Antwort statt eines zweiten
    // Abrufs (Critique R24 G5-Gesundheit-P3-8, doppelt je Einstieg).
    const res = await (takeStartPreferences() ?? api.get('/preferences'));
    healthState.cycleEnabled = res?.data?.health_cycle_effective !== false;
    healthState.fastingEnabled = canUseFasting();
  } catch {
    healthState.cycleEnabled = true;
    healthState.fastingEnabled = canUseFasting();
  }
}

/** Was das Formular dieses Bereichs vorauswaehlt. */
export function defaultVisibility(scopeKey: string) {
  return healthState.visibilityDefaults[scopeKey] === 'family' ? 'family' : 'private';
}

/** Scope-Schluessel einer Vitalmetrik - dieselbe Schreibweise wie im Server. */
export function vitalScopeKey(type: string) {
  return `vital:${String(type || '')}`;
}

export async function loadVisibilityDefaults() {
  try {
    healthState.visibilityDefaults = (await api.get('/health/visibility-defaults'))?.data?.defaults || {};
  } catch {
    healthState.visibilityDefaults = {};
  }
}

export async function loadCareGrants() {
  try {
    const res = await api.get('/health/caregivers/me');
    healthState.careFor = Array.isArray(res?.data) ? res.data : [];
  } catch {
    // Keine Auskunft heißt keine Betreuung: im Zweifel weniger Rechte anzeigen,
    // nicht mehr. Ein Schreibversuch scheiterte ohnehin serverseitig.
    healthState.careFor = [];
  }
}

/**
 * Steht das Gesundheitsmodul fuer diesen Nutzer auf „Nur lesen"? (#1265, P2)
 *
 * Die VERBINDLICHE Sperre liegt am Server - das zentrale Gate an /api/v1
 * beantwortet jedes POST/PUT/PATCH/DELETE unter /health mit 403, sobald das
 * Modul auf `read` steht. Diese Abfrage ist die ehrliche UI-Entsprechung dazu:
 * ohne sie trug die groesste Seite der App acht Tabs voll bedienbar - Dosen
 * buchen, Messungen loeschen, Befunde bearbeiten, Perioden starten -, und
 * JEDER dieser Wege endete erst im ausgefuellten Formular an einem 403.
 *
 * `health` ist ein ECHTER Rechte-Schluessel (server/permissions.js, und
 * `NAV_TO_MODULE` in /permissions.js fuehrt alle acht Health-Routen darauf
 * zurueck). Die Frage nach einem Modulnamen, den es nicht gibt, faellt still
 * auf `write` durch - deshalb steht sie hier einmal und nicht an 40 Knoepfen.
 *
 * Als Funktion und nicht als Konstante, weil ein Rechtewechsel (Admin passt
 * Modulrechte an) ohne Reload ankommt und jedes Re-Render neu fragen soll.
 * Vorbild: `waste.js`, `notes.js`.
 *
 * DREI LINIEN, weil diese Seite ihre Knoepfe einzeln verdrahtet:
 *   1. das Markup nimmt die Affordanz (`canEditFor()`, `cycleCanEdit()`),
 *   2. `readOnlyLatch()` nimmt dem uebrig gebliebenen Knoten die Wirkung -
 *      Positivliste, siehe `READ_SAFE_ACTIONS`,
 *   3. die Verdrahtung haengt gar nicht erst (`if (readOnly()) return` in den
 *      `wire*`-Funktionen) und jeder Einstieg (Dialog, Dosis, Loeschweg) fragt
 *      selbst noch einmal.
 */
export function readOnly() {
  return isNavModuleReadOnly('health');
}

/**
 * Darf in der Ansicht dieser Person geschrieben werden - eigene Daten oder die
 * einer betreuten Person? Ersetzt die fünf gleichlautenden `isOwn*View()`, die
 * jeder Tab für sich trug; geblieben ist `isOwnCycleView()`, denn dort stellt
 * sich weiterhin die andere Frage ("bin ich das selbst?") - der Zyklus-Tab ist
 * von der Betreuung bewusst ausgenommen.
 *
 * DAS MODULRECHT STEHT VOR DER BETREUUNG (#1265). Beide beantworten dieselbe
 * Frage - „darf hier geschrieben werden?" -, und sie ist erst mit Ja zu
 * beantworten, wenn beide Ja sagen: eine Betreuungs-Freigabe fuer das Kind
 * hilft nichts, wenn der Haushalt das ganze Modul auf `read` gestellt hat.
 * Deshalb steht das Recht hier IN der Funktion und nicht als zweite Abfrage an
 * jedem der rund vierzig Aufrufer - eine vergessene waere ein Knopf, der ins
 * 403 fuehrt. Die Trennung, die dabei bleibt: dies regelt die OBERFLAECHE beim
 * Modulrecht, nicht die Sichtbarkeit einzelner Zeilen (`visibility`,
 * `resolveOwner()` am Server) - was eine fremde Zeile preisgibt, entscheidet
 * weiterhin allein der Server.
 */
export function canEditFor(personId: number | null, meId: number | null) {
  if (readOnly()) return false;
  if (personId == null) return false;
  return personId === meId || healthState.careFor.includes(personId);
}

/**
 * Darf im Zyklus-Tab geschrieben werden?
 *
 * BEWUSST NICHT IN `isOwnCycleView()` HINEIN: das beantwortet „bin ich das
 * selbst?" und steuert damit auch LESENDES - den Intimitaets-Marker im
 * Kalender, das PMS-Fenster, die Formulierung der Statistik-Herkunft. Wer das
 * Recht dort einbaut, nimmt einem Nur-lesen-Mitglied genau die Auskunft ueber
 * die EIGENEN Daten, die es lesen darf (zwei Bedeutungen unter einem Namen,
 * siehe Regel 6 im Kopf von utils/module-access.js). Also eine zweite,
 * benannte Frage - und die Renderer bekommen beide Antworten getrennt.
 */
export function cycleCanEdit() {
  return isOwnCycleView() && !readOnly();
}

/**
 * Jede benannte Aktion (`data-action`) dieser Seite, die NICHT schreibt.
 *
 * Eine Positivliste, damit eine morgen ergaenzte Schreib-Aktion standardmaessig
 * gesperrt ist statt standardmaessig offen - eine Ausschlussliste sagt zu jedem
 * unbekannten Namen Ja, und an dieser Seite kommen laufend Namen dazu. Die
 * Markup-Unterdrueckung (`canEditFor()`/`cycleCanEdit()` in den Renderern) ist
 * die erste Verteidigungslinie, der Riegel in `readOnlyLatch()` die zweite: ein
 * Knopf aus einem aelteren Render oder aus den Devtools findet denselben
 * Riegel. Muster wie `READ_SAFE_ACTIONS` in waste.js/schedule.js/tasks.js.
 *
 * `cancel` schliesst nur einen Dialog; `ov-go-cycle`/`ov-go-vitals` wechseln nur
 * den Bereich. Alles andere schreibt. `ov-go-meds` stand bis R24 in der Karte
 * „Schnell erfassen"; im Erfassen-Menue am FAB (E9) gibt es ihn nur mit
 * Schreibrecht, das Menue prueft selbst (onCaptureMenuClick).
 */
export const READ_SAFE_ACTIONS = new Set(['cancel', 'ov-go-cycle', 'ov-go-vitals', 'health-export']);

/**
 * Die schreibenden Bedienhaken OHNE `data-action`.
 *
 * Diese Seite verdrahtet ihre Knoepfe einzeln (`querySelectorAll`) statt ueber
 * einen `data-action`-Verteiler, deshalb tragen die meisten Schreibwege einen
 * eigenen `data-`Haken. Der Riegel muss sie am Knoten wiedererkennen; der Guard
 * in test/test-module-readonly-ui.js haelt die Liste gegen den Quelltext, damit
 * ein morgen ergaenzter Haken nicht still daran vorbeilaeuft.
 */
export const WRITE_HOOKS = [
  '[data-med-edit]', '[data-medlog-edit]', '[data-dose-take]', '[data-dose-skip]',
  '[data-ov-dose-take]', '[data-ov-dose-skip]', '[data-prn-take]',
  '[data-activity-edit]', '[data-prevention-edit]', '[data-vital-edit]',
  '[data-nutrition-edit]', '[data-nutrition-target]',
  '[data-cycle-day]', '[data-cycle-edit]',
].join(', ');

/**
 * Der eine Riegel fuer alle Bedienelemente der Panels (Erfassungsphase).
 *
 * WARUM CAPTURE: die Listener haengen an den Knoepfen selbst, nicht an einem
 * gemeinsamen Verteiler - ein Riegel in der Blasenphase kaeme zu spaet, der
 * Dialog stuende dann schon.
 *
 * WARUM NICHT UEBER DEM FASTEN-PANEL: `/health/fasting` ist ein eigenes
 * Seitenmodul (pages/health-fasting.js), das seit jeher selbst fragt
 * (`moduleAccess('health') === 'write'`, `requireFastingWrite()`) und im
 * Nur-lesen-Fall eine vollstaendige Leseansicht mit Verlauf, Filtern, Export
 * und Statistik zeigt. Ein zweiter, grober Riegel darueber wuerde genau die
 * lesenden Knoepfe dort erschlagen.
 */
export function readOnlyLatch(event: Event) {
  if (!readOnly()) return;
  const target = event.target as HTMLElement;
  if (typeof target?.closest !== 'function') return;
  if (target.closest('[data-fasting-root]')) return;
  const named = target.closest<HTMLElement>('[data-action]');
  if (named && !READ_SAFE_ACTIONS.has(named.dataset.action as string)) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (target.closest(WRITE_HOOKS)) {
    event.preventDefault();
    event.stopPropagation();
  }
}

/**
 * Eigentümer-Feld für einen POST: nur gesetzt, wenn für eine andere Person
 * eingetragen wird. Ohne das Feld verhält sich die API wie bisher.
 */
export function ownerField(personId: number | null, meId: number | null) {
  return personId != null && personId !== meId ? { user_id: personId } : {};
}
