// --------------------------------------------------------
// Ausgehende Änderungen für CalDAV-VTODO (Issue #617).
//
// Der VTODO-Spiegel (caldav-reminders-sync.js) war einseitig: eine hier
// abgehakte, umbenannte oder gelöschte Aufgabe blieb auf dem Server stehen, und
// der nächste Inbound-Lauf machte die lokale Änderung wieder rückgängig. Diese
// Datei ist die Rückrichtung, nach demselben Muster wie die Termine (#593):
//
//   Löschen → Zeile in caldav_todo_pending_deletions (überlebt den Eintrag)
//   Ändern  → outbound_dirty auf der Zeile selbst
//
// Vorgemerkt wird synchron im Route-Handler, ausgeführt wird danach: der
// Server-Aufruf darf die HTTP-Antwort weder verzögern noch scheitern lassen. Was
// nicht durchgeht, bleibt vorgemerkt und läuft im nächsten Sync mit
// (at-least-once).
//
// Ein Umzug zwischen Listen fehlt für AUFGABEN weiterhin bewusst: eine Aufgabe
// gehört zu der Liste, aus der sie kam. Ein Einkaufsartikel kann seit #1700 die
// Liste wechseln, und sein Objekt auf dem Server zieht MIT ("Mitnahme",
// `moveShoppingMirror` und `processPendingShoppingMoves`):
//
//   Umzug   → shopping_items.outbound_move auf der Zeile selbst
//
// Die Zeile steht sofort auf der neuen Liste und zeigt weiter auf ihr Objekt
// am alten Platz. Der Durchgang liest das Original dort, legt es unverändert
// am neuen Platz ab (nur eine hier wartende Bearbeitung ist eingearbeitet),
// bucht die Zeile um und entfernt es ERST DANN am alten Platz. Was zwischen
// diesen Schritten abbricht, führt ein späterer Durchgang zu Ende; an keiner
// Stelle liegt das Objekt an keinem der beiden Plätze. Ist die Zielliste nicht
// gespiegelt, ist der Umzug am Server ein Löschen (`releaseShoppingMirror`).
//
// Das Anlegen dagegen gibt es seit #695. Die alte Begründung ("ohne Zielwahl
// gäbe es keine Liste, in die es gehörte") stimmte nicht mehr: die Zielwahl gibt
// es seit v1.79.0 bei den Terminen (#620), und die Oberfläche versprach die
// Rückrichtung die ganze Zeit über in beide Richtungen. Eine in Yuvomi angelegte
// Aufgabe trägt jetzt ihr Ziel selbst (tasks.target_caldav_account_id +
// target_caldav_list_url, Migration 136) und wird beim nächsten Lauf hochgeladen:
//
//   Anlegen → Zielspalten auf der Zeile, external_source bleibt 'local'
//   Ändern  → outbound_dirty auf der Zeile selbst
//   Löschen → Zeile in caldav_todo_pending_deletions (überlebt den Eintrag)
//
// Nach erfolgreichem Upload ist die Zeile ein gewöhnlicher Spiegel und läuft ab
// da über dieselben Pfade wie eine vom Server geholte Aufgabe.
//
// Die Datei ist der Einstieg für Routen, Dienste und Tests und nennt dieselben
// Exporte wie vor dem Schnitt (S4b), ohne das von hier ungenutzte
// mirroredFieldsChanged (exportiert in queue.js).
//
// Die Dienste nehmen die Verbindung als ersten Parameter (Strang 4S, S-E3);
// der Lauf und der Sofortversuch lesen sie einmal, wenn sie beginnen. Der Code liegt unter
// caldav-todo-outbound/, geschichtet von links nach rechts; ein Teil
// importiert nur Teile links von ihm:
//
//   ics.js     Feld-Abbildung Yuvomi -> VTODO, fremde Wiederholungsregeln
//   core.js    die gespiegelten Module und der Client eines Kontos
//   queue.js   Vormerkung von Löschung, Änderung und Anlegen
//   upload.js  Upload neuer Einträge und der Upload ohne Antwort (#1882)
//   carry.js   Mitnahme eines Einkaufsartikels auf eine andere Liste (#1700)
//   run.js     Ausführung und Sofortversuch (flushOutbound)
// --------------------------------------------------------

export {
  priorityToVtodo, dueField, icsFieldsForTask, foreignRecurrenceRule, mappableForeignRule, foreignRuleFitsDue, continuesForeignSeries, icsFieldsForShoppingItem,
} from './caldav-todo-outbound/ics.js';
export { createTodoClient, MODULES } from './caldav-todo-outbound/core.js';
export {
  detachAccountRows, detachListRows, listStillServes, releaseShoppingMirror, pendingDeletions, pendingDeletionUids, deletionsWaitingForSelection, dropDeletionsOfMissingLists, pendingUpdates, pendingUpdateUids, todoUidFor, adoptOwnUpload, buildTodoICS, pendingCreations, countWaitingTodoUploads, pendingShoppingCreations,
} from './caldav-todo-outbound/queue.js';
// Zwischenstand (Strang 4S): die Routen unter routes/tasks/ und
// routes/shopping/ reichen noch keine Verbindung. Diese Namen sind für sie
// die Hüllen, die sie einmal lesen (queue.js, "Hüllen für die Routen"); die
// Funktionen mit der Verbindung zuerst liegen unter demselben Namen in queue.js
// und kommen mit dem Umbau der Routen wieder hierher.
export {
  queueTodoDeletionForRoutes as queueTodoDeletion,
  queueTodoDeletionsForRoutes as queueTodoDeletions,
  moveShoppingMirrorForRoutes as moveShoppingMirror,
  markTodoOutboundForRoutes as markTodoOutbound,
  recurrenceFollowupTargetForRoutes as recurrenceFollowupTarget,
  handOverForeignSeriesForRoutes as handOverForeignSeries,
  holdsForeignMaster,
  takeBackForeignSeriesForRoutes as takeBackForeignSeries,
} from './caldav-todo-outbound/queue.js';
export {
  isUnbookedOwnUpload, leftoverHoldsCarriedItem, releaseLeftoverTodoUploads, processPendingCreations, processPendingShoppingCreations,
} from './caldav-todo-outbound/upload.js';
export {
  pendingShoppingMoves, releaseStrandedShoppingMoves, returnMovesIntoMissingLists, uidsOfMovesFromUnfetchedLists, movesWaitingForSelection, SHOPPING_MOVE_WAIT_DAYS, movesFromAccount, endWaitingShoppingMoves, processPendingShoppingMoves,
} from './caldav-todo-outbound/carry.js';
export {
  processPendingDeletions, processPendingUpdates, fetchObjectsByUrl, flushOutbound,
} from './caldav-todo-outbound/run.js';
