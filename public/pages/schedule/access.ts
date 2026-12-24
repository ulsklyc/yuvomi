/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { isNavModuleReadOnly } from '/permissions.ts';
import { scheduleMod } from './state.ts';
import type { ShiftType } from './types.ts';
export const userName = (id: number | string | null | undefined): string => scheduleMod.state.users.find((user) => Number(user.id) === Number(id))?.display_name
  || scheduleMod.state.users.find((user) => Number(user.id) === Number(id))?.username
  || String(id);
export const selectedOwner = (): number | string => scheduleMod.currentUserId ?? scheduleMod.state.users[0]?.id ?? '';

/**
 * Nur-lesen-Mitglied fuer das Schedule-Modul (Modulrecht 'read'): der Server
 * blockt jedes POST/PUT/DELETE unter /schedule ohnehin mit 403 (zentrales Gate,
 * server/index.js + moduleAccessVerdict()) - diese Abfrage ist die ehrliche
 * UI-Entsprechung dazu, nicht die eigentliche Sperre. Als Funktion statt einer
 * Konstante, weil ein Rechtewechsel ohne Reload ankommt und jedes Re-Render neu
 * fragen soll. Selbes Muster wie readOnly() in public/pages/waste.js.
 */
export function readOnly() {
  return isNavModuleReadOnly('schedule');
}

// canWrite/canEditType tragen jetzt BEIDE Achsen: die Eigentuemer-Pruefung
// (wem gehoert die Zeile) UND das Modul-Nur-lesen-Recht (darf diese Person
// ueberhaupt etwas im Modul schreiben, egal wessen Zeile). Eine zentrale
// Stelle statt eines Extra-`&& !readOnly()` an jeder Aufrufstelle - patternCard(),
// shiftTypeCard(), customFieldRow(), overrideRows() und extraRows() lesen
// beide Funktionen ohnehin schon fuer ihre "gehoert es mir"-Frage.
export const canWrite = (userId: number | string | null | undefined): boolean => !readOnly() && (scheduleMod.canManageOthers || Number(userId) === Number(scheduleMod.currentUserId));

// Ein Schichttyp gehoert dem Haushalt und nicht einer Person: jeder darf einen
// anlegen, aendern und loeschen nur der Ersteller oder ein Admin. Ein Typ, dessen
// Ersteller nicht mehr da ist, traegt `created_by = null` und liegt bei den Admins.
// Ohne diese Pruefung stuenden Formular und Loeschknopf bei jedem - und endeten
// verlaesslich in 403.
export const canEditType = (type: ShiftType | null | undefined): boolean => !readOnly() && (scheduleMod.canManageOthers
  || (type?.created_by != null && Number(type.created_by) === Number(scheduleMod.currentUserId)));
