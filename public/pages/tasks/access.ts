/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { navModuleAccess } from '/permissions.ts';
import { isNavModuleReadOnly } from '/permissions.ts';
import { canEditTaskDefinition as canEditTaskDefinitionFor } from '/utils/task-fields.ts';
import { state } from './state.ts';
import type { Task } from './types.ts';

// --------------------------------------------------------
// Die geteilten Regeln, mit dem Blickwinkel DIESER Seite
//
// Was ein Feld bedeutet, steht seit #918 in utils/task-fields.ts, damit die
// Leseansicht dieselbe Antwort gibt, egal wer sie oeffnet. Zwei dieser Regeln
// brauchen Kontext, den nur eine Ansicht hat: wer gerade schaut und welche
// Kategorien der Haushalt fuehrt. Die Wrapper hier setzen ihn ein, damit die
// Aufrufe in dieser Datei so kurz bleiben wie zuvor.
// --------------------------------------------------------

/** Wer schaut - fuer die Sperrregel aus #830. */
function viewer() {
  return { isAdmin: state.isAdmin, currentUserId: state.currentUserId };
}

/**
 * Darf dieser Nutzer in Aufgaben ueberhaupt schreiben? (#467)
 *
 * Nicht dasselbe wie `canEditTaskDefinition()`: das fragt nach EINER Aufgabe
 * (wem gehoert sie, ist sie gesperrt), dies nach dem Modul. Der Unterschied ist
 * der Grund fuer beide Funktionen - die Sammelauswahl, die Kategorien- und
 * Etikettenverwaltung und der Anlegeweg haengen an keiner einzelnen Aufgabe und
 * kaemen sonst an der Rechtepruefung vorbei.
 *
 * Selbes Muster wie readOnly() in public/pages/waste.js und schedule.js.
 */
export function readOnly() {
  return isNavModuleReadOnly('tasks');
}

/**
 * Jede `data-action` der Liste, die NICHT schreibt. Positivliste, damit eine
 * spaeter ergaenzte Schreib-Aktion standardmaessig gesperrt ist statt
 * standardmaessig offen (siehe READ_SAFE_ACTIONS in waste.js/schedule.js). Die
 * Markup-Unterdrueckung in renderTaskCard() ist die erste Verteidigungslinie,
 * der Wachposten in wireTaskList() die zweite.
 *
 * `toggle-status` und `toggle-subtask` stehen NICHT darin: bei `tasks: read`
 * steht an ihrer Stelle ein `span`, der nur den Zustand nennt - taucht der
 * Knopf trotzdem auf (Devtools, oder eine Liste, die von anderer Stelle neu
 * gezeichnet wurde), findet er hier denselben Riegel.
 *
 * `pick-doer` steht ebenfalls nicht darin, OBWOHL ein Wandtablett genau ueber
 * diese Aktion abhakt: sie SCHREIBT, und die Liste sagt, was nicht schreibt.
 * Die Display-Ausnahme steht deshalb im Riegel selbst und nicht hier - sonst
 * waere sie fuer einen Menschen mit `tasks: read` gleich mit geoeffnet.
 */
export const READ_SAFE_ACTIONS = new Set(['open-task', 'toggle-subtasks', 'set-routine-view']);

/**
 * Die eine Schreib-Aktion, die ein gekoppeltes Display erreichen darf (#1209):
 * abhaken fuer eine am Geraet benannte Person. Der Server fuehrt sie als
 * benannte Route (`DISPLAY_WRITE_ROUTES`, server/display-scopes.js), nicht als
 * Modulrecht - das Tablett hat `tasks:read` wie jeder Nur-lesen-Nutzer, und
 * ohne diese Ausnahme naehme der Riegel unten ihm seinen einzigen Zweck.
 */
export const DISPLAY_WRITE_ACTIONS = new Set(['pick-doer']);

export function canEditTaskDefinition(task: Task | null, parent: Task | null = null) {
  return canEditTaskDefinitionFor(task, parent, viewer());
}

/**
 * Wie weit darf dieser Dialog an der Erinnerung ruehren: 'write'|'read'|'none'.
 *
 * ERINNERUNGEN GEHOEREN DEM KALENDER, NICHT DEN AUFGABEN. `server/scopes.js`
 * fuehrt die Praefixe `calendar`, `reminders` und `birthdays` unter EINEM
 * Schluessel (`calendar`); der Aufgaben-Dialog schreibt aber ueber
 * `/reminders`. Wer `tasks: write` und `calendar: read` traegt, sah hier
 * deshalb einen Schalter, dessen Speichern serverseitig mit 403 endete - die
 * Aufgabe war gespeichert, die Erinnerung nicht, und zu sehen bekam er nur
 * eine Fehlermeldung.
 *
 * Drei Zustaende, nach der Faustregel „Zustand wird gesperrt, eine reine
 * Handlung verschwindet":
 *   write → unveraendert,
 *   read  → gesperrt. Eine bestehende Erinnerung IST Zustand und bleibt
 *           sichtbar; `GET /reminders` laesst `calendar: read` durch, der
 *           Wert steht also wirklich da und ist nicht geraten.
 *   none  → weg. Es gibt keinen Zustand zu zeigen: `GET /reminders` antwortet
 *           mit 403, `loadReminderForTask()` liefert ohnehin null, und ein
 *           leerer Schalter waere nur ein Versprechen auf einen 403.
 *
 * Gemessen wird am Nav-Modul `calendar` (dieselbe Karte wie im Router), nicht
 * am Pfad - `navModuleAccess()` faellt ohne geladene Rechte auf 'write'
 * zurueck, wie alles in permissions.js. Der Server bleibt das Gate.
 */
export function reminderAccess() {
  return navModuleAccess('calendar');
}

/**
 * Handelt gerade ein Wandtablett (#1209)?
 *
 * DIE FRAGE IST NICHT „darf ich schreiben", SONDERN „bin ich jemand". An einem
 * Display ist „ich" niemand: das Konto ist kein Haushaltsmitglied, verdient
 * keine Punkte und hat nichts getan. Ein Haken, der ohne Nachfrage abhakt,
 * schriebe also eine Erledigung auf ein Geraet - deshalb haengt hier eine
 * andere Bedienung dran und nicht nur ein anderes Recht.
 */
export function actingAsDisplay() {
  return state.user?.access_scope === 'display';
}
