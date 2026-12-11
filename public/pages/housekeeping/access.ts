/**
 * Read-only rule of the page (#467, #1265 P6) and who may manage the staff profiles.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { isNavModuleReadOnly } from '/permissions.js';
import { state } from './state.ts';

// --------------------------------------------------------
// Nur-lesen (#467, #1265 P6)
// --------------------------------------------------------

/**
 * Darf dieser Nutzer in der Haushaltshilfe schreiben?
 *
 * Die VERBINDLICHE Sperre liegt am Server: das Gate an /api/v1 beantwortet
 * jedes POST/PUT/PATCH/DELETE unter /housekeeping mit 403, sobald das Modul auf
 * `read` steht. Dies ist die ehrliche UI-Entsprechung. Ohne sie trug die Seite
 * bei `read` fast jeden Schreibweg voll bedienbar - ein- und auschecken,
 * Aufgaben aus einer Vorlage oder dem Formular anlegen, abhaken, zuruecknehmen,
 * bearbeiten und loeschen, ein Profil aus dem Leerzustand anlegen -, und jeder
 * endete am 403. Die Besuchszeilen waren schon ehrlich: dort bietet der Server
 * je Besuch an (`can_edit`, `can_delete`, `can_mark_paid`, #1135/#1136) und
 * rechnet das Modulrecht mit ein (`mayWriteHousekeeping()` in
 * server/routes/housekeeping/). Die Seite fragt dort trotzdem selbst, weil
 * ein Rechtewechsel ohne Neuladen ankommt und die Felder so alt sind wie die
 * letzte Antwort.
 *
 * `housekeeping` ist ein echter Rechte-Schluessel (server/permissions.js,
 * `NAV_TO_MODULE` in /permissions.js); `!mayWritePath('/housekeeping')` ist
 * dasselbe Urteil. Als Funktion und nicht als Konstante, damit jedes Neuzeichnen
 * neu fragt. Vorbild: `waste.js`, `health.js`.
 *
 * DREI LINIEN, weil diese Seite ihre Knoepfe einzeln verdrahtet:
 *   1. das Markup nimmt die Affordanz,
 *   2. `readOnlyLatch()` nimmt dem uebrig gebliebenen Knoten die Wirkung
 *      (Positivliste `READ_SAFE_CONTROLS`),
 *   3. die schreibende Verdrahtung haengt gar nicht erst, und jeder Einstieg
 *      (Dialog, Buchung, Check-in, Anlegen) fragt selbst noch einmal - auch
 *      beim Absenden eines Dialogs, der vor einem Rechtewechsel aufging.
 *
 * KEIN WANDTABLETT, KEIN PERSONAL. Ein Display fuehrt `housekeeping` nicht in
 * seiner Scope-Liste (server/display-scopes.js), bekommt das Modul deshalb als
 * `none` und erreicht diese Seite gar nicht; `DISPLAY_WRITE_ROUTES` nennt keine
 * Route hierher. Ein Konto der Haushaltshilfe selbst meldet sich auf keinem Weg
 * an (`canSignIn` in server/auth.js, #243). Ein `actingAsDisplay()` vor der
 * Modulregel braucht es hier also nicht.
 */
export function readOnly() {
  return isNavModuleReadOnly('housekeeping');
}

/**
 * Darf dieser Nutzer ein Profil anlegen oder bearbeiten?
 *
 * Eine ZWEITE Grenze neben dem Modulrecht: `POST /housekeeping/worker` prueft
 * `requireAdmin` (server/routes/housekeeping/workers.ts), denn das Profil traegt das
 * Arbeitsverhaeltnis - Satz, Zahlungsrhythmus, Anmeldename. Ein Mitglied mit
 * Schreibrecht am Modul checkt ein und aus und pflegt offene Besuche, aber kein
 * Profil. Vorher fragte die Seite nur `readOnly()`: das Mitglied sah
 * "Profil anlegen" und den Bearbeiten-Stift, und jeder Weg endete am 403
 * (gefunden bei #1976). Ohne das Recht fuehrt die Personenzeile in die
 * Leseansicht, wie bei `read`.
 *
 * Die Rolle entscheidet der Server (`can_manage`), die Seite baut sie nicht
 * nach - wie `can_mark_unpaid` an den Besuchen. `readOnly()` fragt sie
 * trotzdem selbst, weil ein Rechtewechsel ohne Neuladen ankommt.
 */
export function mayManageWorkers() {
  return !readOnly() && state.canManageWorkers;
}

/**
 * Die Bedienelemente dieser Seite, die NICHT schreiben. Alles andere sperrt
 * `readOnlyLatch()` bei `read`.
 *
 * Eine POSITIVLISTE wie `READ_SAFE_ACTIONS` in waste.js und health.js, nur aus
 * Selektoren statt Aktionsnamen: diese Seite hat keinen `data-action`-Verteiler,
 * jeder Knopf traegt seinen eigenen Haken. Eine Liste der schreibenden Haken
 * saehe zu jedem morgen ergaenzten Knopf Ja; so ist er gesperrt, bis ihn jemand
 * hier als lesend eintraegt.
 *
 * Tab wechseln, einen Einsatzbericht oeffnen (Uebersicht, Protokoll, Berichte),
 * das Profil einer Person lesen, eine Person fuer ihr Protokoll waehlen, den
 * Monat des Berichts oder des Protokolls wechseln. Verglichen wird das Bedienelement SELBST (`matches`),
 * nicht ein Vorfahr: die Personenzeile ist lesend, ihr Bearbeiten-Knopf nicht.
 */
export const READ_SAFE_CONTROLS = [
  '.housekeeping-tab',
  '[data-open-visit]',
  '[data-open-worker]',
  '.housekeeping-staff-row__select',
  '#housekeeping-report-prev',
  '#housekeeping-report-next',
  '#housekeeping-report-current',
  '#housekeeping-staff-month',
].join(', ');

// Was als Bedienelement zaehlt. Ein `label` nicht: sein Klick kommt als eigener
// Klick am Feld an und wird dort beurteilt - sonst sperrte die Beschriftung des
// Monatsfilters den Filter.
const LATCHED_CONTROLS = 'button, input, select, textarea, form, [role="button"]';

/**
 * Der eine Riegel fuer alle Bedienelemente der Seite, in der ERFASSUNGSPHASE an
 * `.housekeeping-page` (Klick und Absenden, siehe `renderShell()`).
 *
 * WARUM CAPTURE: die Listener haengen an den Knoepfen selbst, nicht an einem
 * gemeinsamen Verteiler - ein Riegel in der Blasenphase kaeme zu spaet, der
 * Dialog stuende dann schon (dieselbe Begruendung wie in health.js). Die Dialoge
 * selbst liegen ausserhalb der Seite; sie fragen in ihrem Einstieg und beim
 * Absenden.
 */
export function readOnlyLatch(event: Event) {
  if (!readOnly()) return;
  const target = event.target as Element | null;
  if (typeof target?.closest !== 'function') return;
  const control = target.closest(LATCHED_CONTROLS);
  if (!control || control.matches(READ_SAFE_CONTROLS)) return;
  event.preventDefault();
  event.stopPropagation();
}
