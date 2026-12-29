/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { formatDueDate } from '/utils/task-fields.ts';
import { taskState, state, DEFAULT_STATUS_FILTER, defaultFilters } from './state.ts';
import { readOnly, reminderAccess } from './access.ts';
import { taskSortNow, sortTasks, sortTasksManual, canReorderTasks } from './common.ts';
import { groupKey, toggleGroup, toggleKanbanCol, groupBy } from './groups.ts';
import { dueTodayFromSearch, setDueToday, applyDueTodayFromAddress, isDueByToday, restoreGroupMode, setGroupMode, restoreAssignedToMe, persistAssignedToMe, normalizeFilterSet, storedRecentFilters, getRecentFilters, saveRecentFilter } from './filters-store.ts';
import { filteredTasks, taskQuery, refreshTaskList, refreshTags, loadReminderForTask } from './data.ts';
import { renderTaskCard, renderDoerPicker } from './views/card.ts';
import { neighborMdId, syncPaneAfterRender, syncHistoryPane } from './pane-sync.ts';
import { patchRowRemoval, revealCreatedTask } from './row-motion.ts';
import { acknowledgeStatusToggle, toggleFailedSentence, completeTaskFor } from './status-toggle.ts';
import { KANBAN_COLS, runColumnMove, renderKanbanCard, kanbanPager, wireKanbanPager, KANBAN_COL_CAP, showWholeKanbanCol, kanbanBoard, archiveDoneColumn, wireKanbanSortable } from './views/kanban.ts';
import { renderHistoryEntry, openHistoryEntry } from './views/history.ts';
import { activeFilterCount, toolsMenuItems, filterSheetGroups, syncFilterSheet, renderFilters, openTaskFilters, wireGroupMode, onFilterSheetChange, onFilterSheetClick, resetTaskFilters } from './views/filters.ts';
import { renderReminderSection, afterDueResolution, reminderRemindAtFromForm, wireVisibilityWarning, wireCountdownGate, syncReminderAfterDue, wireReminderAfterDue } from './dialogs/reminder.ts';
import { renderDueClear, wireDueClear, wireReminderArrival } from './dialogs/due-clear.ts';
import { ROTATION_MODES, renderRotationSection, renderRotationPool, wireRotationGate, moveRotationRow, wireRotationOrder } from './dialogs/rotation.ts';
import { taskAdvancedTopics, renderModalContent } from './dialogs/task-form.ts';
import { openBulkTagDialog } from './dialogs/tags.ts';
import { handleFormSubmit } from './dialogs/task-save.ts';
import { wireTaskForm } from './dialogs/task-modal.ts';
import { moveTaskRow, resetTaskOrder, wireTaskReorder } from './reorder.ts';
import { updateBulkActionsBar, runBulkAction, toggleTaskSelection, handleBulkDelete } from './bulk.ts';
import { syncViewChrome, setViewMode } from './views/chrome.ts';
import { onPaneActionClosed, openTaskSheet, renderTaskPane, mountTaskSplit } from './master-detail.ts';
import { wireSwipeGestures, wireDoerContextMenu } from './list-events.ts';
import { renderTaskGroups, renderTaskList } from './views/list.ts';
import { pageSkeleton } from './views/skeleton.ts';

// Testfläche: nur reine Funktionen, deren Vertrag außerhalb dieser Datei zählt.
export const __test = {
  groupBy, groupKey, formatDueDate, normalizeFilterSet, taskQuery, state,
  // #4163: der Standard-Statusfilter als EINE Quelle (state.ts) - der Startwert,
  // der Zaehler am Filterknopf und das Zuruecksetzen im Blatt lesen alle von hier.
  DEFAULT_STATUS_FILTER, defaultFilters,
  // Critique R21 (D15): der Satz eines zurueckgerollten Hakens.
  toggleFailedSentence,
  // E13: am Desktop haengen die Filter als Popover am Knopf (utils/filter-sheet.ts).
  openTaskFilters,
  // Phase 4 (2c): der Seitenrahmen vor dem ersten Laden - er gilt nur bis dahin,
  // danach zieht views/chrome.ts Ansicht und Spaltenform nach.
  pageSkeleton,
  // R17: die neue Aufgabe kommt an (Gruppe auf, Zeile zieht ein, rollt ins Bild, ausgewaehlt).
  revealCreatedTask, toggleGroup,
  // R20: nach dem Abhaken faellt nur die Zeile, die Liste bleibt stehen.
  patchRowRemoval,
  // Die Quittung nach dem Abhaken (#1603), je Weg am laufenden Aufruf: Haken
  // und Wisch teilen sich eine, die Personenwahl und das Brett haben je ihre.
  acknowledgeStatusToggle, completeTaskFor, runColumnMove,
  refreshTaskList,
  // Die Reihenfolge innerhalb einer Gruppe (ihr Aufrufer `renderTaskGroups`
  // steht weiter unten): Wanduhr des Haushalts, nicht die des Geraets.
  sortTasks, taskSortNow,
  // `?due=today` (Re-Critique 2026-09-27): was die Adresse setzt, was die
  // Liste daraus zeigt, und dass das Blatt es wieder nimmt - samt Adresse.
  dueTodayFromSearch, isDueByToday, applyDueTodayFromAddress, setDueToday,
  // Das Brett als Markup plus seine Spaltenliste (#1250). Beides steht hier,
  // weil die Spaltenzahl eine Zusicherung GEGEN das Stylesheet ist: das Raster
  // muss so viele Spalten legen, wie diese Liste fuehrt, und genau dort ist es
  // einmal auseinandergelaufen. `toggleKanbanCol` kommt mit, damit der
  // eingeklappte Zustand gesetzt werden kann, ohne in den Speicher zu greifen.
  kanbanBoard, KANBAN_COLS, toggleKanbanCol, taskAdvancedTopics,
  // R22 (D17): eine Spalte zeigt hoechstens KANBAN_COL_CAP Karten, bis
  // "N weitere anzeigen" sie ganz zeigt.
  KANBAN_COL_CAP, showWholeKanbanCol,
  // Mobil blaettert das Brett (R9 M2): die Punkte ueber den Spalten und ihr
  // Tipp, der zur Spalte fuehrt.
  kanbanPager, wireKanbanPager,
  // Das Einhaengen des Ziehens einzeln, weil sein Riegel KEIN Markup hat: eine
  // Ablegezone, die gar nicht erst verdrahtet wird, sieht im HTML aus wie jede
  // andere. SortableJS liest keine Sichtbarkeit - eine Instanz auf einem
  // versteckten Knoten nimmt weiter Karten an, und die verschwinden dann in
  // einer Spalte, die niemand sieht.
  wireKanbanSortable,
  // Sammel-Ablage (#1250): die Mehrfachauswahl und der Kopf der Erledigt-
  // Spalte, beide mit dem Aufruf, den sie absetzen - gezaehlt wird, WIE OFT
  // sie den Server fragen, und das sieht kein Textguard.
  runBulkAction, updateBulkActionsBar, toggleTaskSelection, archiveDoneColumn, filteredTasks,
  // #1997: der Schlagwort-Dialog der Mehrfachauswahl schliesst nur sich selbst.
  openBulkTagDialog,
  // Was ein Wandtablett zu sehen und zu fassen bekommt (#1209). Die Karte
  // traegt drei Wege zum selben Statuswechsel - Haken, Wisch, Teilaufgabe -,
  // und am Display darf nur der erste erscheinen, weil nur er nach der Person
  // fragen kann. Beide Funktionen stehen hier, damit das messbar ist und nicht
  // nur im Quelltext behauptet: die Karte fuer das Markup, das Einhaengen der
  // Wischgeste fuer den Weg, der gar kein Markup hat.
  renderTaskCard, wireSwipeGestures,
  // Handordnung: Vergleich, Griffe, Persistenz (Test: test-tasks-reorder-ui.js).
  sortTasksManual, canReorderTasks, moveTaskRow, wireTaskReorder, resetTaskOrder,
  // #1808: ein Display hat kein „mir" - der gespeicherte Schalter wird dort
  // beim Lesen uebergangen.
  restoreAssignedToMe, persistAssignedToMe,
  restoreGroupMode, setGroupMode, wireGroupMode,
  // Der Aufgaben-Dialog als Markup: welche Felder er zeigt und wen er anbietet.
  renderModalContent,
  // Der Rotationsabschnitt mit seiner Verdrahtung: die Sichtbarkeit ist die
  // halbe Antwort (nur bei wiederkehrender Aufgabe), die Verdrahtung die andere
  // - ein Listener, den niemand anhaengt, hat dieselbe Luecke wie keine Regel.
  renderRotationSection, renderRotationPool, moveRotationRow, wireRotationOrder,
  wireVisibilityWarning, wireRotationGate, ROTATION_MODES,
  // Der Erinnerungs-Abschnitt einzeln, weil er einen Zustand zu BENENNEN hat,
  // den seine Auswahlliste nicht abbildet: eine Erinnerung nach der
  // Faelligkeit. Was der Abschnitt dabei sagt, ist der halbe Fix - die andere
  // Haelfte ist, dass das Speichern daraus nicht rechnet.
  renderReminderSection, reminderRemindAtFromForm, afterDueResolution,
  // Faelligkeit mit einer Aktion entfernen (Knopf unter Datum und Uhrzeit) und
  // der Hinweis, wann die Erinnerung ohne Uhrzeit kommt (#2705).
  renderDueClear, wireDueClear, wireReminderArrival,
  // Die Verdrahtung steht mit hier: die Regel allein zu messen hiesse, den
  // haeufigsten Ausfall auszulassen - einen Listener, den niemand anhaengt.
  syncReminderAfterDue, wireReminderAfterDue,
  // Der Countdown-Riegel und WANN er sich erklaert (Critique 2026-09-26: die
  // Warnung stand auf jedem leeren Formular).
  wireCountdownGate,
  // Und der AUFRUFER dazu: eine Regel, die richtig ist und die niemand ruft,
  // ist derselbe Ausfall wie eine falsche Regel.
  wireTaskForm,
  // Die Personenauswahl beim Abhaken (#1205): WANN sie ueberhaupt erscheint,
  // ist die halbe Entscheidung - ein Solo-Haushalt bekommt sie nie zu sehen.
  renderDoerPicker,
  wireDoerContextMenu,
  // Welche Bedienelemente eine Boardkarte und eine leere Liste ueberhaupt
  // anbieten. Die Nur-lesen-Regel (#467) ist eine Aussage ueber genau dieses
  // Markup: was verschwindet, und was als Zeichen stehen bleibt, das den
  // Zustand nennt. `renderTaskCard` steht schon oben - sie beantwortet beide
  // Fragen, die des Tabletts und diese.
  renderKanbanCard, renderTaskGroups, readOnly,
  // Gemerkte Filter: der Vertrag ist, dass Lesen und Schreiben AUSEINANDER
  // gehen - sonst schriebe das Bereinigen sich fest (siehe getRecentFilters).
  getRecentFilters, storedRecentFilters, saveRecentFilter,
  // Kopf und Filterblatt (Kopfregel mobil, 2026-09-26): was das Menue und
  // das Blatt anbieten, welche Zahl der Knopf zeigt, und dass ein Filter-
  // wechsel ein OFFENES Blatt nachzieht, ohne seine Knoten zu tauschen (der
  // Fokus bleibt auf dem getippten Chip - die Lehre aus #1373). Der Klick-
  // und Schalterweg im Blatt steht mit hier, weil er die Verdrahtung ist.
  renderFilters, activeFilterCount, toolsMenuItems, filterSheetGroups, syncFilterSheet,
  onFilterSheetClick, onFilterSheetChange, resetTaskFilters,
  // Die Frische der Referenzlisten ist nur verhaltensgetrieben pruefbar: sie
  // haengt daran, WIE die Antwort kam, nicht daran, dass eine kam.
  refreshTags,
  // Erinnerungen liegen im Kalender-Modul (siehe reminderAccess). Der Riegel
  // steht an ZWEI Stellen - im Markup und im Speichern -, und nur der zweite
  // entscheidet, ob eine Anfrage rausgeht. Ein Textguard kann das nicht sehen:
  // er liest den Aufruf, nicht das Ausbleiben. Deshalb steht der Handler hier.
  handleFormSubmit, reminderAccess,
  // Liste + Detail: was nach einem Neuzeichnen mit der Auswahl geschieht
  // (bleiben, nachziehen, weiterruecken) - ein Verhalten, das kein Textguard
  // sieht. `useTaskMd` setzt den Baustein ein, wie mountTaskSplit es tut.
  syncPaneAfterRender, neighborMdId, onPaneActionClosed,
  useTaskMd: (md: typeof taskState.taskMd) => { taskState.taskMd = md; taskState.paneTaskSig = null; taskState.paneRepaintDue = false; },
  // Das Blatt unter der Schwelle und die Spalte: beide laden erst, dann
  // entscheidet, ob das Ergebnis noch gilt.
  openTaskSheet, renderTaskPane,
  // Der Aufbau von Liste + Detail samt Rueckfall fuer `?open=` ausserhalb
  // der Liste: was er mit der Adresse tut, ist Verhalten (Codex an #1477).
  mountTaskSplit,
  // Sammel-Loeschen: was die Spalte tut, waehrend das Rueckgaengig-Fenster laeuft.
  handleBulkDelete,
  // Der Verlauf in Liste + Detail (#1550): welche Ansicht die Spalte bekommt
  // (Klassen an der Wurzel), dass ein Wechsel die Auswahl der alten Ansicht
  // abraeumt und die Vorwahl wieder scharf stellt, was eine Zeile traegt, wohin
  // ihr Klick fuehrt und was nach dem Neuzeichnen mit der Auswahl geschieht.
  syncViewChrome, setViewMode, renderHistoryEntry, openHistoryEntry, syncHistoryPane, renderTaskList,
  // Der Lader steht hier, weil die PRAEMISSE des gesperrten Zweigs an ihm
  // haengt: dass `calendar: read` die Erinnerung wirklich bekommt. War das nur
  // Prosa, liess sich das `none` still zu `!== write` verengen und der ganze
  // Abschnitt war toter Code, ohne dass ein Test rot wurde.
  loadReminderForTask,
};
