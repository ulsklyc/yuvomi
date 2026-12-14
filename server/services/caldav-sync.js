/**
 * Modul: Generic CalDAV Sync
 * Zweck: Multi-Account CalDAV synchronization with calendar selection
 * Abhängigkeiten: tsdav, server/db.js, server/services/ics-parser.js
 *
 * Seit S5 ist die Datei der Einstieg für Routen, Scheduler und Tests und nennt
 * dieselben Exporte wie vorher. Der Code liegt unter caldav-sync/, geschichtet
 * von links nach rechts (ein Teil importiert nur Teile links von ihm):
 *
 *   legacy.js    Legacy-Heilung alter Zeilen ohne Kalender-URL
 *   uploads.js   lokale Termine als ICS hochladen, Wartende zählen
 *   accounts.js  Konten und Kalenderauswahl
 *   run.js       Sync-Läufe (sync, flushOutbound) und Status
 */

import { toICSDatetime } from '../utils/ics-format.js';
import { buildCalDAVICS } from './caldav-sync/uploads.js';

// Historisch hier beheimatet, inzwischen in utils/ics-format.js - der Re-Export
// hält die bestehenden Importpfade (Tests, ics-Export) gültig.
export { toICSDatetime };

export {
  accountExists, addAccount, listAccounts, updateAccount, deleteAccount, getCalendars,
  updateCalendarSelection, countAccountEvents,
} from './caldav-sync/accounts.js';
export { sync, flushOutbound, getStatus } from './caldav-sync/run.js';

// Nur fuer Tests: der ICS-Builder ist der einzige Weg, auf dem ein rein lokaler
// Termin zum Anbieter kommt, und der Sync-Pfad drumherum ist zu gross, um ihn
// dafuer nachzustellen.
export const __test = { buildCalDAVICS };
