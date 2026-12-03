/**
 * Modul: Aufgaben (Tasks)
 * Zweck: Listenansicht mit Filtern, Gruppierung, CRUD-Modal, Subtask-Verwaltung
 * Abhängigkeiten: /api.js
 */

import { api } from '/api.js';
import { renderRRuleFields, bindRRuleEvents, getRRuleValues } from '/rrule-ui.js';
import { openModal as openSharedModal, closeModal, whenModalClosed, wireBlurValidation, validateAll, btnError, btnLoading, promptModal, confirmModal, advancedSection, refocusAfterRender, captureModalContext, dialogInitialFocus, reportFieldError } from '/components/modal.js';
import { whenHistorySettled } from '/utils/overlay-history.js';
import { beginRowFill, drawRowIcons, flushRowFill } from '/utils/row-fill.js';
import { stagger, vibrate, scheduleUndoableDelete, offerUndo, acknowledgeCheck, collapseOut, expandIn, wireScrollFade, isImeComposing, drawIconsInSightOrder } from '/utils/ux.js';
import { wireSwipeRows, maybeShowSwipeHint, deferredRevealHtml } from '/utils/swipe-row.js';
import { t, getLocale, formatTime, timeSuffix, formatDateInput, parseDateInput, isDateInputValid, formatTimeInput, parseTimeInput } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { rowActionHtml, rowMenuHtml } from '/utils/row-action.js';
import { renderMarkdownToolbar, wireMarkdownToolbar } from '/utils/markdown-toolbar.js';
import { refresh as refreshReminders } from '/reminders.js';
import { renderUserMultiSelect, getSelectedUserIds, bindUserMultiSelect, renderAvatarStack } from '/components/user-multi-select.js';
import { withChosenPeople } from '/utils/people-picker.js';
import { resolveReminderPreset, remindAtFromPreset, parseRemindAtAsUtc } from '/utils/reminder-offset.js';
import { navModuleAccess } from '/permissions.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { renderDocumentAttachField, bindDocumentAttachField } from '/components/document-attach.js';
import { emptyStateHTML, mountLoadError, searchEmptyHTML } from '/utils/empty-state.js';
import '/components/category-manager.js';
import '/components/tag-manager.js';
import { findPageFab } from '/utils/fab.js';
import { canReorderTasks as mayReorderHousehold, isNavModuleReadOnly } from '/permissions.js';
import { isSoloHousehold, hidesPrivacyControls } from '/utils/household.js';
import { popoverMenuHtml, installPopoverMenus, pageToolsMenuHtml, pageToolsActionEl, syncPopoverMenuItem, showPopoverMenuAt } from '/utils/popover-menu.js';
import { filterButtonHtml, syncFilterButton, openFilterSheet, filterChipsHtml, personChipsHtml } from '/utils/filter-sheet.js';
import { initials } from '/utils/initials.js';
import { getReadableTextColor, safeHexColor } from '/utils/color.js';
import { toggleRowHtml, formSwitchRowHtml } from '/settings/components.js';
import { wireTablist } from '/utils/tablist.js';
import { attachSegmentIndicator } from '/utils/segment-indicator.js';
import { todayKey, parseLocalDateKey } from '/shared/date.js';
import { makeSortable } from '/utils/sortable.js';
import { mountMasterDetail, splitViewDetailHtml, setSelectionBulk, releaseAddressOnClose } from '/utils/master-detail.js';
import { zonedDateKey, zonedTimeKey } from '/shared/timezone.js';
import { historyDayLabel } from '/utils/day-label.js';
import {
  PRIORITIES, PRIO_ORDER, STATUSES, FILTER_STATUSES, PRIORITY_LABELS, STATUS_LABELS, statusLabel,
  FALLBACK_CATEGORY, isArchived, formatDueDate, normalizeTagList, seriesDoneText, repeatsElsewhere,
  catLabel as catLabelOf, catSortIndex as catSortIndexOf,
  canEditTaskDefinition as canEditTaskDefinitionFor,
} from '/utils/task-fields.js';
import {
  openTaskDetail, deleteTaskWithUndo,
  setTaskArchived, toggleSubtaskStatus,
} from '/components/task-detail.js';
import { reloadAfterSave } from '/utils/reload-after-save.js';
import { errorSentence, isAlreadyDeleted, loadErrorSentence } from '/utils/friendly-error.js';

/**
 * "GIBT ES NICHT MEHR" (#1909): ein anderes Haushaltsmitglied hat die Aufgabe
 * geloescht oder privat gestellt. Die 404 heisst fuer diese Person in beiden
 * Faellen: weg. Der Toast sagt das in der Sprache der App, und die Liste kommt
 * frisch, damit die Zeile nicht stehen bleibt - nur bei genau diesem Grund,
 * nie bei einer blanken 404. Gibt true zurueck, wenn nachgeladen wurde.
 */
async function reloadIfTaskGone(err, container) {
  if (!isAlreadyDeleted(err, 'tasks_task_not_found') || !container) return false;
  await loadTasks(container).catch(() => {});
  return true;
}

// --------------------------------------------------------
// Die geteilten Regeln, mit dem Blickwinkel DIESER Seite
//
// Was ein Feld bedeutet, steht seit #918 in utils/task-fields.js, damit die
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
function readOnly() {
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
const READ_SAFE_ACTIONS = new Set(['open-task', 'toggle-subtasks']);

/**
 * Die eine Schreib-Aktion, die ein gekoppeltes Display erreichen darf (#1209):
 * abhaken fuer eine am Geraet benannte Person. Der Server fuehrt sie als
 * benannte Route (`DISPLAY_WRITE_ROUTES`, server/display-scopes.js), nicht als
 * Modulrecht - das Tablett hat `tasks:read` wie jeder Nur-lesen-Nutzer, und
 * ohne diese Ausnahme naehme der Riegel unten ihm seinen einzigen Zweck.
 */
const DISPLAY_WRITE_ACTIONS = new Set(['pick-doer']);

function canEditTaskDefinition(task, parent = null) {
  return canEditTaskDefinitionFor(task, parent, viewer());
}

function catLabel(key, categories = state.categories) {
  return catLabelOf(key, categories);
}

function catSortIndex(key, categories = state.categories) {
  return catSortIndexOf(key, categories);
}

// --------------------------------------------------------
// Verknüpfte Dokumente (#503, #733)
//
// Das Feld ist seit #733 die geteilte Komponente aus components/document-attach.js
// - dieselbe, die Budget, Gemeinsame Ausgaben und Inventar benutzen. Vorher
// führten die Aufgaben als einziges Modul eine eigene Auswahlliste, und die
// konnte nur verknüpfen, was schon abgelegt war: eine Datei AN der Aufgabe
// hochzuladen ging nirgends, obwohl der Baustein dafür seit #583 im Haus liegt.
//
// `taskDocuments` ist der Controller des offenen Formulars. commit() lädt
// wartende Dateien hoch und liefert die vollständige ID-Liste, die
// handleFormSubmit als Replace-Set an PUT /tasks/:id/documents gibt.
let taskDocuments = null;

// --------------------------------------------------------
// Hilfsfunktionen
// --------------------------------------------------------

// Sichtbarkeits-Indikator (#474): nur für eingeschränkte Elemente ein dezentes
// Icon — „Alle" bleibt icon-los (keine visuelle Flut, „Kraft ohne Lärm").
function renderVisibilityBadge(visibility) {
  if (!visibility || visibility === 'all') return '';
  const icon  = visibility === 'private' ? 'lock' : 'users';
  const label = visibility === 'private'
    ? t('common.visibility.private')
    : t('common.visibility.assignees');
  return `<span class="due-date task-card__visibility" title="${esc(label)}" aria-label="${esc(label)}">
            <i data-lucide="${icon}" class="icon-sm" aria-hidden="true"></i>
          </span>`;
}

/**
 * Gruppiert die Aufgaben und gibt je Gruppe `{ id, label, tasks }`.
 *
 * Die `id` ist bewusst NICHT das angezeigte Label: eingeklappte Gruppen werden
 * gespeichert (#812), und ein uebersetzter Name als Schluessel haette den
 * Zustand bei jedem Sprachwechsel verloren - „Heute" und „Today" waeren zwei
 * verschiedene Gruppen. Die Kategorie bringt ihren stabilen Schluessel schon
 * mit, die Faelligkeits-Gruppen bekommen hier feste Namen.
 */
/** Schluessel einer Gruppe im Speicher: Modus und Id zusammen. */
function groupKey(mode, id) {
  return `${mode}:${id}`;
}

function isGroupCollapsed(mode, id) {
  return state.collapsedGroups.has(groupKey(mode, id));
}

/**
 * Klappt eine Gruppe um und merkt sich das (#812).
 *
 * Gespeichert wird nur, was EINGEKLAPPT ist: eine neue Gruppe - eine frisch
 * angelegte Kategorie, „Ueberfaellig" beim ersten ueberfaelligen Eintrag -
 * erscheint damit offen. Die Umkehrung haette sie versteckt, obwohl niemand sie
 * je zugeklappt hat.
 */
function toggleGroup(mode, id) {
  const key = groupKey(mode, id);
  if (state.collapsedGroups.has(key)) state.collapsedGroups.delete(key);
  else state.collapsedGroups.add(key);
  try {
    localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...state.collapsedGroups]));
  } catch { /* Privatmodus/Quota: der Zustand gilt dann nur fuer diese Sitzung */ }
}

function loadCollapsedGroups() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_GROUPS_KEY) ?? '[]');
    state.collapsedGroups = new Set(Array.isArray(raw) ? raw.filter((k) => typeof k === 'string') : []);
  } catch {
    state.collapsedGroups = new Set();
  }
}

/**
 * Dasselbe fuer die Spalten des Bretts (#1250).
 *
 * WARUM DAS BRETT DAS BRAUCHT, und zwar mehr als die Liste: "Erledigt" und
 * "Abgelegt" wachsen monoton. Die Liste laedt nur Offenes, das Brett haengt
 * seinen Statusfilter bewusst NICHT an die Abfrage (siehe `taskQuery`) und
 * holt zusaetzlich das ganze Archiv - es zeigt also jede Aufgabe, die der
 * Haushalt je hatte, und nichts altert aus. Ein Fenster auf der Serverseite
 * scheidet aus (docs/SCOPE.md: "lists are not paginated"), also klappt man zu.
 *
 * Gespeichert wird wie bei den Gruppen nur das EINGEKLAPPTE - eine Spalte, die
 * jemand nie zugeklappt hat, steht offen da.
 */
function isKanbanColCollapsed(status) {
  return state.collapsedKanbanCols.has(status);
}

function toggleKanbanCol(status) {
  if (state.collapsedKanbanCols.has(status)) state.collapsedKanbanCols.delete(status);
  else state.collapsedKanbanCols.add(status);
  try {
    localStorage.setItem(COLLAPSED_KANBAN_KEY, JSON.stringify([...state.collapsedKanbanCols]));
  } catch { /* Privatmodus/Quota: der Zustand gilt dann nur fuer diese Sitzung */ }
}

function loadCollapsedKanbanCols() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_KANBAN_KEY) ?? '[]');
    state.collapsedKanbanCols = new Set(Array.isArray(raw) ? raw.filter((k) => typeof k === 'string') : []);
  } catch {
    state.collapsedKanbanCols = new Set();
  }
}

function groupBy(tasks, mode, categories = state.categories) {
  const groups = {};

  if (mode === 'category') {
    for (const t of tasks) {
      const key = t.category || FALLBACK_CATEGORY;
      (groups[key] = groups[key] || []).push(t);
    }
    return Object.entries(groups)
      // Unbekannte Keys landen alle auf demselben Index - erst dahinter darf
      // das Alphabet entscheiden, und dann über das Label in der aktiven
      // Sprache statt über den Schlüssel.
      .sort(([a], [b]) => catSortIndex(a, categories) - catSortIndex(b, categories)
        || catLabel(a, categories).localeCompare(catLabel(b, categories), getLocale()))
      .map(([key, list]) => ({ id: key, label: catLabel(key, categories), tasks: list }));
  }

  // mode === 'due'
  const groupOverdue  = t('tasks.groupOverdue');
  const groupToday    = t('tasks.groupToday');
  const groupThisWeek = t('tasks.groupThisWeek');
  const groupNextWeek = t('tasks.groupNextWeek');
  const groupLater    = t('tasks.groupLater');
  const groupNoDate   = t('tasks.groupNoDate');

  for (const task of tasks) {
    let key;
    if (!task.due_date)                  key = groupNoDate;
    else {
      // Beide Seiten als KALENDERTAG rechnen, nicht als Instant.
      //
      // `new Date('2026-08-24')` ist UTC-Mitternacht, `setHours(0,0,0,0)` die
      // lokale - die Differenz trug damit den Zonen-Offset mit. Ab +12 Stunden
      // rundete sie auf einen ganzen Tag auf, und eine heute faellige Aufgabe
      // stand in Neuseeland unter „Diese Woche" statt unter „Heute" (in
      // Kiritimati ebenso). Der Kalendertag kommt jetzt aus `todayKey()` und
      // folgt damit derselben Zone wie der Rest der App (#829).
      const diff = Math.round(
        (parseLocalDateKey(task.due_date) - parseLocalDateKey(todayKey())) / 86400000,
      );
      if (diff < 0)       key = groupOverdue;
      else if (diff === 0) key = groupToday;
      else if (diff <= 3)  key = groupThisWeek;
      else if (diff <= 7)  key = groupNextWeek;
      else                 key = groupLater;
    }
    (groups[key] = groups[key] || []).push(task);
  }

  const order = [
    ['overdue',  groupOverdue],
    ['today',    groupToday],
    ['thisWeek', groupThisWeek],
    ['nextWeek', groupNextWeek],
    ['later',    groupLater],
    ['noDate',   groupNoDate],
  ];
  return order
    .filter(([, label]) => groups[label])
    .map(([id, label]) => ({ id, label, tasks: groups[label] }));
}

// --------------------------------------------------------
// Render-Bausteine
// --------------------------------------------------------

// Die Stufe steht am PUNKT, nicht am Etikett: seit die Fuellung entfallen ist
// (Skalen-Regel, DESIGN.md) traegt `.priority-badge` keine Farbe mehr, und eine
// Modifier-Klasse ohne Regel ist tote Auszeichnung.
function renderPriorityBadge(priority) {
  if (priority === 'none') return '';
  return `<span class="priority-badge">
    <span class="priority-dot priority-dot--${priority}"></span>
    ${PRIORITY_LABELS()[priority] ?? priority}
  </span>`;
}

function renderDueDate(dateStr, timeStr, isDone = false) {
  const d = formatDueDate(dateStr, timeStr, isDone);
  if (!d) return '';
  // Das Label steht in einem eigenen Span, damit es mit Ellipse enden kann
  // (R9 M1): am Flex-Chip selbst greift `text-overflow` nicht, dort wurde
  // „Überfällig - 24.09." hart abgeschnitten.
  return `<span class="due-date ${d.cls}">
    <i data-lucide="clock" class="icon-sm" aria-hidden="true"></i> <span class="due-date__label">${d.label}</span>
  </span>`;
}

/* Der Start-Badge vergleicht KEYS, und "heute" ist der Tag des Haushalts.
 *
 * Hier stand `new Date(); setHours(0, 0, 0, 0)` gegen `new Date(key + 'T00:00:00')`:
 * beides Mitternacht der GERAETE-Zone. Mit Haushalt in Berlin und Telefon in
 * New York stand kurz nach Berliner Mitternacht an einer ab heute laufenden
 * Aufgabe noch "Beginnt am ...". Und `formatDate` bekam das Date statt des Keys
 * und rechnete es in die Anzeigezone um - mit Geraet in Berlin und Haushalt auf
 * Honolulu zeigte der Badge den Vortag. */
function renderStartDateBadge(startDateStr) {
  if (!startDateStr) return '';
  const startKey = String(startDateStr).slice(0, 10);
  if (startKey <= todayKey()) return '';
  return `<span class="due-date">
    <i data-lucide="calendar-clock" class="icon-sm" aria-hidden="true"></i> <span class="due-date__label">${t('tasks.startsOn', { date: dateText(startKey) })}</span>
  </span>`;
}

function renderSwipeRow(task, innerHtml) {
  const isDone = task.status === 'done';
  return `
    <div class="swipe-row" data-swipe-id="${task.id}" data-swipe-status="${task.status}">
      <div class="swipe-reveal swipe-reveal--done swipe-reveal--leading" aria-hidden="true">${deferredRevealHtml(`
        <i data-lucide="${isDone ? 'rotate-ccw' : 'check'}" class="icon-xl" aria-hidden="true"></i>
        <span>${isDone ? t('tasks.swipeOpen') : t('tasks.swipeDone')}</span>`)}
      </div>
      <div class="swipe-reveal swipe-reveal--edit swipe-reveal--trailing" aria-hidden="true">${deferredRevealHtml(`
        <i data-lucide="eye" class="icon-xl" aria-hidden="true"></i>
        <span>${t('tasks.swipeView')}</span>`)}
      </div>
      ${innerHtml}
    </div>`;
}

// --------------------------------------------------------
// Sync-Ziel einer neuen Aufgabe (#695)
// --------------------------------------------------------

/**
 * Das Ziel-Feld des Aufgaben-Dialogs.
 *
 * Es fehlt in zwei Faellen, und beide sind Aussagen ueber die Aufgabe, nicht
 * ueber die Oberflaeche:
 *
 * - Unteraufgaben tragen kein eigenes Ziel. Sie gehoeren zu ihrer Elternaufgabe,
 *   und als eigenstaendiges VTODO stuenden sie auf dem Server gleichrangig
 *   daneben.
 * - Eine bereits hochgeladene Aufgabe kann ihre Liste nicht mehr wechseln: einen
 *   Umzug zwischen Listen gibt es bewusst nicht. Statt eines toten Dropdowns
 *   steht dort ein Satz, der sagt, dass sie abgeglichen wird - sonst sieht die
 *   Maske aus, als haette man die Wahl vergessen.
 */
function syncTargetFieldHtml(task) {
  if (task?.parent_task_id) return '';

  if (task?.external_source === 'caldav') {
    return `
      <div class="form-group">
        <span class="label">${t('tasks.syncTargetLabel')}</span>
        <p class="form-hint">${t('tasks.syncTargetMirrored')}</p>
      </div>
`;
  }

  return `
      <div class="form-group">
        <label class="label" for="task-sync-target">${t('tasks.syncTargetLabel')}</label>
        <select class="input" id="task-sync-target" name="sync_target">
          <option value="">${t('tasks.syncTargetLocal')}</option>
        </select>
        <small class="form-hint">${t('tasks.syncTargetHint')}</small>
      </div>
`;
}

/**
 * Fuellt das Ziel-Feld aus /tasks/sync-targets.
 *
 * Faellt der Aufruf aus, bleibt die einzige Option "nur lokal" stehen - das ist
 * derselbe Zustand wie ohne eingerichtete Erinnerungsliste und verliert nichts:
 * ein nicht gesetztes Ziel laesst die Aufgabe lokal, so wie bisher jede.
 *
 * Ein gespeichertes, aber nicht mehr angebotenes Ziel wird nachgetragen, damit
 * die Maske nicht "nur lokal" behauptet, waehrend die Aufgabe auf eine Liste
 * wartet. Der persoenliche Standard dagegen wird NICHT nachgetragen: er soll
 * eine neue Aufgabe nicht auf eine Liste richten, die es nicht mehr gibt.
 */
async function wireSyncTarget(panel, task) {
  const select = panel.querySelector('#task-sync-target');
  if (!select) return;

  let lists = [];
  try {
    const res = await api.get('/tasks/sync-targets');
    lists = res.data?.caldav ?? [];
  } catch (err) {
    console.warn('[Tasks] Sync-Ziele nicht ladbar:', err);
  }

  const current = task?.target_caldav_account_id && task?.target_caldav_list_url
    ? `caldav:${task.target_caldav_account_id}|${task.target_caldav_list_url}`
    : '';

  const byAccount = new Map();
  for (const list of lists) {
    if (!byAccount.has(list.accountName)) byAccount.set(list.accountName, []);
    byAccount.get(list.accountName).push(list);
  }

  for (const [accountName, group] of byAccount) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = accountName;
    for (const list of group) {
      const option = document.createElement('option');
      option.value = `caldav:${list.accountId}|${list.listUrl}`;
      option.textContent = list.listName || list.listUrl;
      optgroup.appendChild(option);
    }
    select.appendChild(optgroup);
  }

  if (current && !Array.from(select.options).some((o) => o.value === current)) {
    const option = document.createElement('option');
    option.value = current;
    option.textContent = t('tasks.syncTargetUnavailable');
    select.appendChild(option);
  }

  const wanted = current || (task ? '' : state.defaultSyncTarget);
  if (wanted && Array.from(select.options).some((o) => o.value === wanted)) {
    select.value = wanted;
  }
}

/**
 * Das Schloss einer gesperrten Aufgabe - EINE Bauart fuer Liste und Brett
 * (#1607: das Brett liess es weg, wer die Ansicht wechselte, erfuhr die Sperre
 * erst am abgelehnten Zug). `role="img"`, damit das `aria-label` gilt.
 */
/**
 * Eine Serie, deren Regel eine andere App fuehrt (#2506, #2515): iOS
 * Erinnerungen oder Tasks.org. Abgehakt wird dort, sonst endete die Serie
 * (der Server sagt `task_foreign_series`). Dasselbe Zeichen wie eine Serie in
 * Yuvomi - es IST eine Serie -, das Label sagt, wo sie gefuehrt wird.
 */
function renderForeignSeriesBadge(task) {
  if (!repeatsElsewhere(task)) return '';
  const label = esc(t('tasks.foreignSeries'));
  return `<span class="due-date" role="img" aria-label="${label}" title="${label}"><i data-lucide="repeat" class="icon-sm" aria-hidden="true"></i></span>`;
}

function renderLockedBadge(task) {
  if (!task.locked) return '';
  const label = esc(t('tasks.lockedBadge'));
  return `<span class="due-date" role="img" aria-label="${label}" title="${label}"><i data-lucide="lock" class="icon-sm" aria-hidden="true"></i></span>`;
}

/**
 * EINE Metazeile, und sie bricht nicht um.
 *
 * Die Zeile trug bis zu acht Elemente mit `flex-wrap: wrap` und wurde damit je
 * nach Aufgabe zwei- bis dreizeilig - der eigentliche Höhentreiber der Liste,
 * nicht die Polsterung. Drei Regeln nehmen das zurück, ohne Information zu
 * verstecken, die es nur hier gibt:
 *
 * 1. ZWEI DATEN SIND EINS ZU VIEL. Das Startdatum erscheint nur, wenn es keine
 *    Fälligkeit gibt. Steht beides an, ist die Fälligkeit die Frage, die die
 *    Liste beantwortet; der Beginn steht in der Detailfläche.
 * 2. DIE KATEGORIE STEHT NICHT ZWEIMAL. Beim Gruppieren nach Kategorie ist der
 *    Gruppenkopf darüber schon die Antwort - das Etikett wiederholte ihn in
 *    jeder Zeile der Gruppe.
 * 3. EIN TAG STATT DREI, der Rest als „+N". Der Marker existiert bereits
 *    (.task-tag--more) und sagt, dass etwas fehlt - das tut ein Abschnitt nicht.
 *
 * Anhänge werden zur reinen Glyphe: die Zahl daneben war die einzige Stelle der
 * Zeile, an der eine Anzahl OHNE ihren Gegenstand stand.
 */
/**
 * DER STAND DER TEILAUFGABEN IST EINE ANGABE DER METAZEILE (Critique R24,
 * G2-Aufgaben-P3-2). Hier stand unter jeder Elternzeile ein 26px hoher Balken
 * ueber die ganze Breite - ein Fortschrittsbalken als Knopf, kleiner als jedes
 * Ziel der App und lauter als der Titel. Jetzt steht "0/2" mit Chevron in der
 * Metazeile wie Faelligkeit und Prioritaet; der Knopf ist so klein wie seine
 * Schrift, die Trefferflaeche 44 hoch (tasks.css `.subtask-toggle::before`).
 * Ohne Listen-Zeichen davor: die Zeile ist schon mit Prioritaet, Faelligkeit
 * und Etikett voll, und der Chevron sagt "klappt auf". Hilfstechnik hoert
 * "Teilaufgaben 0/2", `aria-expanded` sagt den Zustand.
 */
function subtaskToggleHtml(task, expanded) {
  return `<button type="button" class="subtask-toggle" data-action="toggle-subtasks" data-id="${task.id}"
                    aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="subtasks-${task.id}">
              <span class="sr-only">${esc(t('tasks.subtasksLabel'))}</span>
              <span>${task.subtask_done}/${task.subtask_total}</span>
              <i data-lucide="chevron-down" class="icon-sm subtask-toggle__chevron" aria-hidden="true"></i>
            </button>`;
}

function renderTaskCard(task, opts = {}) {
  const { expandedSubtasks = false, selecting = false, selected = false, showCategory = true, reorderable = false } = opts;
  const isDone = task.status === 'done';
  const archived = isArchived(task);
  // Gesperrte Aufgabe (#830): abhaken bleibt, umschreiben nicht. Die Knoepfe,
  // die in einem 403 endeten, stehen deshalb gar nicht erst da.
  const canEdit = canEditTaskDefinition(task);
  const hasSubtasks = task.subtask_total > 0;

  // WER DARF HIER PER TIPP ABHAKEN? Zwei Gruende sagen nein, und beide fuehren
  // zu DEMSELBEN Zeichen statt zu zwei Bauarten nebeneinander: ein Tablett hat
  // keine Person, der die Erledigung gehoerte (#1209), ein Mensch mit
  // `tasks: read` darf die Route gar nicht (#467).
  //
  // ZUSTAND BLEIBT, HANDLUNG FAELLT WEG - aber als `span`, nicht als
  // `disabled`-Knopf. Die Begruendung steht seit #1209 an der Teilaufgabe und
  // gilt hier Wort fuer Wort: ein gesperrter Knopf sieht aus wie ein
  // Bedienelement, traegt Trefflaeche und Hover-Rahmen weiter, und sein
  // `aria-label` verspricht „als erledigt markieren" fuer eine Beruehrung, die
  // nichts tut. Die Beschriftung nennt deshalb den ZUSTAND.
  //
  // Die Knoepfe daneben (bearbeiten, ablegen, Unteraufgabe) sagen gar nichts -
  // sie verschwinden ueber canEditTaskDefinition(), das bei `tasks: read` fuer
  // jede Aufgabe `false` liefert.
  const darfAbhaken = !actingAsDisplay() && !readOnly();

  const subtasksHtml = task.subtasks?.length
    ? task.subtasks.map((s) => `
        <div class="subtask-item ${s.status === 'done' ? 'subtask-item--done' : ''}"
             data-subtask-id="${s.id}">
          ${/* AM TABLETT IST DIE TEILAUFGABE ZU LESEN, NICHT ZU TIPPEN (#1209).
               Sie fuehrt auf dieselbe Route wie der Haken, aber ohne die
               Personenauswahl - am Display gaebe es also niemanden, dem die
               Erledigung gehoerte, und der Server antwortete mit 400.

               DESHALB IST SIE DORT KEIN KNOPF, sondern ein Zustandszeichen.
               Ein `disabled`-Knopf war der erste Anlauf und die halbe Loesung:
               er sieht aus wie ein Bedienelement, traegt die Trefflaeche und
               den Hover-Rahmen weiter, und sein `aria-label` versprach
               „als erledigt markieren" fuer eine Beruehrung, die nichts tut -
               genau das Angebot, das der Statusknopf daneben vermeidet, indem
               er gar nicht erst erscheint. Jetzt nennt die Beschriftung den
               ZUSTAND statt einer Handlung, und ein `span` verspricht nichts.
               Dass eine Teilaufgabe am Display spaeter eine eigene
               Personenauswahl bekommt, ist eine Folgeentscheidung.

               IM AUSWAHLMODUS GILT DASSELBE (Codex an #1483): dort ersetzte
               nur der Auswahlkreis den Statuskreis der Elternaufgabe, Haken,
               Umbenennen, Loeschen und „Teilaufgabe hinzufuegen" darunter
               blieben bedienbar - ein Tipp in die Karte aenderte eine
               Teilaufgabe, statt die Aufgabe auszuwaehlen. Wie die
               Zeilenaktionen treten sie ab; der Zustand bleibt als Zeichen.
               Der Fortschritts-Umschalter bleibt: er klappt nur auf und zu
               (READ_SAFE_ACTIONS) und zeigt, was man gerade auswaehlt. */''}
          ${darfAbhaken && !selecting ? `
          <button class="subtask-item__checkbox check-ring check-ring--sm${s.status === 'done' ? ' check-ring--done' : ''}"
                  data-action="toggle-subtask" data-id="${s.id}"
                  data-status="${s.status}" aria-label="${t('tasks.subtaskMarkDone', { title: esc(s.title) })}">
            <i data-lucide="check" class="check-ring__check" aria-hidden="true"></i>
          </button>` : `
          <span class="subtask-item__checkbox subtask-item__checkbox--static check-ring check-ring--sm check-ring--static${s.status === 'done' ? ' check-ring--done' : ''}"
                role="img" aria-label="${esc(`${s.title}: ${statusLabel(s.status)}`)}">
            <i data-lucide="check" class="check-ring__check" aria-hidden="true"></i>
          </span>`}
          <span class="subtask-item__title">${esc(s.title)}</span>
          ${/* UMBENENNEN UND LOESCHEN IM ZEILENMENUE (R23, D7): Stift und
               Papierkorb standen dauerhaft an jeder Teilaufgabe - zwei
               Handlungen neben dem Haken, der Papierkorb sichtbar rot. Dieselbe
               Endzone wie die Aufgabe darueber: EIN Mehr-Knopf. */ ''}
          ${!selecting && canEditTaskDefinition(s, task) ? rowMenuHtml({
            id: `subtask-menu-${s.id}`,
            label: t('common.moreActionsNamed', { name: s.title }),
            className: 'subtask-item__action',
            defer: true,
            items: [
              { action: 'rename-subtask', id: s.id, icon: 'pencil', label: t('common.edit'), attrs: { 'data-title': s.title } },
              { action: 'delete-subtask', id: s.id, icon: 'trash-2', label: t('common.delete'), danger: true, attrs: { 'data-title': s.title } },
            ],
          }) : ''}
        </div>`).join('')
    : '';

  return `
    <div class="task-card ${isDone ? 'task-card--done' : ''} ${archived ? 'task-card--archived' : ''}${selected ? ' task-card--selected' : ''}" data-task-id="${task.id}" data-md-id="${task.id}">
      <div class="list-row list-row--roomy task-card__main">
        ${/* IM AUSWAHLMODUS ERSETZT DER AUSWAHLKREIS DEN STATUSKREIS - er
             steht nicht daneben (Re-Critique 2026-09-27, D5; Muster: Apples
             Erinnerungen). Vorher sass eine native Checkbox im Browser-Blau
             VOR Haken und Personenwahl: drei Kreise in einer Zeile, und der
             Tipp auf den falschen hakte ab statt auszuwaehlen. Ein Modus, ein
             Kreis, eine Bedeutung - die Zeilenaktionen treten solange ab. */ ''}
        ${selecting ? `
        <button type="button" class="select-circle task-select-btn${selected ? ' select-circle--on' : ''}"
                data-action="toggle-select" data-id="${task.id}" aria-pressed="${selected}"
                aria-label="${esc(t('tasks.selectTaskNamed', { title: task.title }))}">
          <i data-lucide="check" class="select-circle__check" aria-hidden="true"></i>
        </button>
        ` : `
        ${darfAbhaken ? `
        <button class="task-status-btn task-status-btn--${task.status} check-ring"
                data-action="toggle-status" data-id="${task.id}" data-status="${task.status}"
                aria-label="${isDone ? t('tasks.markOpen', { title: esc(task.title) }) : t('tasks.markDone', { title: esc(task.title) })}">
          <i data-lucide="check" class="task-status-btn__check" aria-hidden="true"></i>
        </button>
        ` : actingAsDisplay() ? '' : `
        ${/* NUR BEI `tasks: read`, NICHT AM DISPLAY. Dort tritt die
             Personenauswahl an diese Stelle und traegt denselben Ring - ein
             Zeichen davor waere ein zweiter Kreis in derselben Zeile. Ein
             Mensch mit Leserecht bekommt keinen Picker, und ohne dieses
             Zeichen verschwaende die Zeile die Auskunft, die der Haken traegt:
             ob die Aufgabe erledigt ist. */''}
        <span class="task-status-btn task-status-btn--${task.status} task-status-btn--static check-ring check-ring--static"
              role="img" aria-label="${esc(`${task.title}: ${statusLabel(task.status)}`)}">
          <i data-lucide="check" class="task-status-btn__check" aria-hidden="true"></i>
        </span>
        `}
        ${/* AM TABLETT GAR KEIN STATUSKNOPF, auch nicht bei einer erledigten
             Aufgabe. Er zeigte dort auf das Zuruecknehmen, und genau das darf
             ein Display nicht: es storniert Punkte und verwirft die
             Folgeinstanz einer Serie. Stehen zu lassen hiesse, ein Angebot zu
             zeichnen, das der Server mit 403 beantwortet - der Befund, der an
             #1241 als eigener Faden offen steht. Eine erledigte Aufgabe traegt
             am Display also gar keinen Knopf, und der Picker darunter zeichnet
             sich fuer sie ohnehin nicht. */''}
        ${renderDoerPicker(task, isDone, archived)}
        `}

        <div class="task-card__body">
          <button type="button" class="task-card__title u-row-title" data-action="open-task" data-id="${task.id}" data-md-focus>
            ${esc(task.title)}
          </button>
          <div class="task-card__meta">
            ${archived ? `<span class="due-date task-card__archived"><i data-lucide="archive" class="icon-sm" aria-hidden="true"></i>${t('tasks.statusArchived')}</span>` : ''}
            ${renderPriorityBadge(task.priority)}
            ${task.due_date ? '' : renderStartDateBadge(task.start_date)}
            ${renderDueDate(task.due_date, task.due_time, isDone || archived)}
            ${hasSubtasks ? subtaskToggleHtml(task, expandedSubtasks) : ''}
            ${/* `role="img"`, sonst wertet keine Hilfstechnik das `aria-label` aus:
                an einem generischen <span> ohne Rolle ist es wirkungslos. Solange
                die Ziffer noch danebenstand, las der Screenreader wenigstens sie -
                seit der Dichte-Runde traegt das Label die Anzahl allein. Dieselbe
                Marke im Budget (budget.js, `.budget-recur-mark`) macht es richtig;
                hier standen zwei Kopien ohne Rolle (PR-Review #754). */ ''}
            ${task.is_recurring ? `<span class="due-date" role="img" aria-label="${esc(t('tasks.recurring'))}"><i data-lucide="repeat" class="icon-sm" aria-hidden="true"></i></span>` : ''}
            ${task.is_recurring ? '' : renderForeignSeriesBadge(task)}
            ${task.document_count > 0 ? `<span class="due-date task-card__docs" role="img" aria-label="${esc(t('tasks.documentsCount', { count: task.document_count }))}"><i data-lucide="paperclip" class="icon-sm" aria-hidden="true"></i></span>` : ''}
            ${renderLockedBadge(task)}
            ${renderVisibilityBadge(task.visibility)}
            ${showCategory && task.category !== FALLBACK_CATEGORY ? `<span class="due-date task-card__category">${esc(catLabel(task.category))}</span>` : ''}
            ${renderTagBadges(task.tags, ROW_TAG_BADGES_VISIBLE, task.priority)}
          </div>
        </div>

        ${/* 24px STATT 28 (R9 M1): mobil steht der Stapel in der Metazeile
              (tasks.css, Raster unter 640px), und die ist 25px hoch - eine
              28er-Scheibe haette jede Zeile um 3px gestreckt. */ ''}
        ${renderAvatarStack(task.assigned_users ?? [], { size: 24 })}

        ${/* Bleibt auch mit vorhandenen Unteraufgaben: bis D#1017 verschwand der
              Einstieg nach der ersten, und der zweite Einstieg lag am Ende der
              eingeklappten Liste - gelesen als "nur eine Unteraufgabe je Aufgabe". */ ''}
        ${/* EIN MEHR-KNOPF (Entscheidung 2026-10-07, utils/row-action.js): die
              Zeile trug drei Dauer-Aktionen (Unteraufgabe, Stift, Archiv)
              neben Haken und Avataren. Der Tipp auf den Titel oeffnet die
              Aufgabe; Bearbeiten, Unteraufgabe und Archivieren sind Eintraege
              mit Wort. Die Eintraege tragen dieselben data-Attribute wie die
              Knoepfe vorher - der delegierte Handler liest sie unveraendert. */ ''}
        ${!selecting && canEdit ? rowMenuHtml({
          id: `task-menu-${task.id}`,
          label: t('common.moreActionsNamed', { name: task.title }),
          className: 'task-card__inline-action',
          defer: true,
          items: [
            { action: 'edit-task', id: task.id, icon: 'pencil', label: t('common.edit') },
            !archived && !task.parent_task_id
              ? { action: 'add-subtask', icon: 'list-plus', label: t('tasks.subtaskAdd'), attrs: { 'data-parent': task.id } }
              : null,
            { action: archived ? 'unarchive-task' : 'archive-task', id: task.id,
              icon: archived ? 'archive-restore' : 'archive',
              label: archived ? t('tasks.unarchiveButton') : t('tasks.archiveButton') },
          ],
        }) : ''}
        ${/* GRIFF FUER DIE HANDORDNUNG - ein Button ohne data-action: die
             Pfeiltasten am fokussierten Griff sind der Tastaturpfad (wie im
             Einkauf, #678), ein Klick tut nichts. Beschriftung und Position
             setzt refreshTaskHandleLabels(). */''}
        ${reorderable ? `
        <button type="button" class="row-action list-row__drag"
                aria-label="${esc(t('shopping.reorderHandle', { name: task.title }))}"
                title="${t('shopping.reorderHandleHint')}">
          <i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>
        </button>` : ''}
      </div>

      ${task.subtasks?.length ? `
        <div class="subtask-list ${expandedSubtasks ? 'subtask-list--visible' : ''}"
             id="subtasks-${task.id}">
          ${subtasksHtml}
          ${!selecting && canEdit ? `
          <button type="button" class="subtask-item__add" data-action="add-subtask" data-parent="${task.id}">
            <i data-lucide="plus" class="icon-sm" aria-hidden="true"></i><span>${t('tasks.subtaskAdd')}</span>
          </button>` : ''}
        </div>` : ''}
    </div>`;
}

/* Effektive Faelligkeit als Wanduhr-Stempel des Haushalts ('YYYY-MM-DDTHH:MM'),
 * ohne due_time das Tagesende ('T23:59:59').
 *
 * `due_date`/`due_time` sind zonenlose Wanduhrzeit - dieselbe Regel wie in
 * `formatDueDate` (utils/task-fields.js). Hier stand ein Umweg ueber
 * `new Date(`${due_date}T${due_time}`)`, und der las die Ziffern in der Zone des
 * GERAETS: in dessen Zeitumstellungs-Luecke rueckte eine Uhrzeit um eine Stunde
 * vor und ueberholte eine spaetere Aufgabe desselben Tages, und "jetzt" war die
 * Uhr des Geraets statt die des Haushalts. Als Stempel derselben Zone sind beide
 * Seiten als Text vergleichbar. */
function effectiveDue(task) {
  if (!task.due_date) return null;
  const day = String(task.due_date).slice(0, 10);
  // Ohne Uhrzeit das Tagesende 23:59:59: als Text hinter einem ausdruecklichen
  // 23:59, sonst fiele der Vergleich bei Gleichstand auf die Prioritaet.
  const time = task.due_time ? String(task.due_time).slice(0, 5) : '23:59:59';
  return `${day}T${time}`;
}

/** Jetzt als Wanduhr-Stempel des Haushalts - einmal je Sortierlauf, nicht je Vergleich. */
function taskSortNow(now = new Date()) {
  return `${zonedDateKey(now)}T${zonedTimeKey(now)}`;
}

// Einheitliche Sortierung: überfällig zuerst → Datum/Zeit ASC → Prio als Tiebreaker
function sortTasks(a, b, nowStamp) {
  const aDue = effectiveDue(a);
  const bDue = effectiveDue(b);
  const aOver = aDue && aDue < nowStamp ? 1 : 0;
  const bOver = bDue && bDue < nowStamp ? 1 : 0;
  if (bOver !== aOver) return bOver - aOver;
  if (!aDue && !bDue) return (PRIO_ORDER[a.priority] ?? 4) - (PRIO_ORDER[b.priority] ?? 4);
  if (!aDue) return 1;
  if (!bDue) return -1;
  if (aDue !== bDue) return aDue < bDue ? -1 : 1;
  return (PRIO_ORDER[a.priority] ?? 4) - (PRIO_ORDER[b.priority] ?? 4);
}

/**
 * Reihenfolge innerhalb einer Kategorie: von Hand eingeordnete Aufgaben
 * (sort_order gesetzt) zuerst nach ihrem Rang, danach der Rest in der
 * bisherigen Ordnung. Eine neue Aufgabe steht damit am Ende ihrer Kategorie,
 * statt sich vor eine bestehende Handordnung zu schieben.
 */
function sortTasksManual(a, b, now) {
  const aRank = a.sort_order ?? null;
  const bRank = b.sort_order ?? null;
  if (aRank !== null && bRank !== null && aRank !== bRank) return aRank - bRank;
  if ((aRank === null) !== (bRank === null)) return aRank === null ? 1 : -1;
  return sortTasks(a, b, now);
}

/**
 * Ob die Liste Griffe zum Umsortieren zeigt. Nur beim Gruppieren nach
 * Kategorie: dort steht der Rang je Kategorie, und nur dort sagt die Position
 * in der Gruppe etwas aus. Nicht im Auswahlmodus (die Zeile ist dann
 * Auswahlflaeche), nicht bei `tasks: read` und nicht am Wandtablett.
 */
function canReorderTasks(groupMode) {
  // Die Handordnung gehoert dem Haushalt (R23, D15): ohne
  // `tasks_reorder_family` liest man sie, Griffe und "Zuruecksetzen" fehlen.
  return groupMode === 'category' && state.viewMode === 'list'
    && !state.bulkSelectMode && !readOnly() && !actingAsDisplay() && mayReorderHousehold();
}

/** Der Knopf am Gruppenkopf, der die Gruppe zur automatischen Reihenfolge zurueckbringt. */
function taskResetButtonHtml(id, label) {
  return `
        <button type="button" class="list-group__reset" data-group-reset="${esc(id)}"
                aria-label="${esc(t('tasks.resetOrderAria', { group: label }))}">
          ${esc(t('tasks.resetOrder'))}
        </button>`;
}

/** „Suche zuruecksetzen" im Leerzustand einer leeren Suche (Liste und Brett). */
function wireTaskSearchReset(container, listEl) {
  listEl.querySelector('[data-tasks-reset-search]')?.addEventListener('click', () => {
    state.searchQuery = '';
    const input = container.querySelector('#tasks-search');
    if (input) input.value = '';
    container.querySelector('[data-page-search-clear]')?.setAttribute('hidden', '');
    renderTaskList(container);
    input?.focus();
  });
}

/**
 * @param {object[]} tasks
 * @param {string} groupMode
 * @param {(items: object[], render: (task: object) => string) => string} [rowsHtml]
 *   baut die Zeilen einer Gruppe - der erste Aufbau setzt dort Platzhalter
 *   (utils/row-fill.js, Critique R22-F F2.1)
 */
function renderTaskGroups(tasks, groupMode, rowsHtml = (items, render) => items.map(render).join('')) {
  if (!tasks.length) {
    // Leere Suche ≠ leeres Modul: bei aktiver Suche wäre „Noch keine Aufgaben"
    // schlicht falsch und der Anlegen-CTA die falsche Antwort (Notizen-Muster).
    const isFiltered = state.searchQuery.trim().length > 0;
    // Der Suchbegriff geht ROH in den Renderer: der escapt selbst. Vorher stand
    // hier ein `esc()` vor der Uebergabe, weil das Ergebnis in ein
    // Template-Literal floss - ueber den Renderer waere daraus eine zweite
    // Maskierung geworden und „a&b" haette als „a&amp;b" auf dem Schirm gestanden.
    // EIN Leerzustand fuer jede leere Suche (searchEmptyHTML, R19): hier stand
    // "Keine Treffer" OHNE Ausweg, im Brett daneben "Suche leeren".
    return isFiltered
      ? searchEmptyHTML({ query: state.searchQuery, resetAttrs: { 'data-tasks-reset-search': '' } })
      : emptyStateHTML({
        icon: 'circle-check-big',
        title: t('tasks.emptyTitle'),
        description: t('tasks.emptyDescription'),
        hint: t('emptyHint.tasks'),
        // Der CTA klickt den FAB, und den gibt es bei `tasks: read` nicht mehr.
        // Ohne diese Zeile blieb er als einziger Knopf einer leeren Seite
        // stehen und tat beim Antippen nichts.
        action: readOnly() ? undefined : { tone: 'secondary', label: t('tasks.emptyAction'), icon: 'plus', attrs: { id: 'empty-cta-tasks' } },
      });
  }

  const now = taskSortNow();
  const groups = groupBy(tasks, groupMode);
  const reorderable = canReorderTasks(groupMode);
  const compare = groupMode === 'category' ? sortTasksManual : sortTasks;
  return groups.map(({ id, label, tasks: groupTasks }) => {
    const sorted = [...groupTasks].sort((a, b) => compare(a, b, now));
    const collapsed = isGroupCollapsed(groupMode, id);
    return `
    <div class="task-group list-group" data-group-id="${esc(id)}">
      <!-- Gruppenkopf als echte Ueberschrift (Critique 2026-08-10): /tasks
           hatte genau EIN h-Element im ganzen Dokument, und wer per H-Taste
           navigiert, kam damit auf den Seitentitel und nicht weiter. Der
           Seitentitel ist h1, die Gruppe darunter also h2.

           Die FORM kommt seit der Zusammenfuehrung aus der geteilten
           Gruppen-Grammatik (styles/list-row.css), wie im Einkauf und im
           Vorrat: Label und Zaehlstand stehen NEBENEINANDER. Vorher trug der
           Kopf ein eigenes space-between und schob die Zahl an die rechte
           Traegerkante - auf 1280px stand sie damit 640px vom Gruppennamen
           entfernt und las sich als unverbundener Wert. Genau diesen Befund
           hatte der Einkauf am 2026-07-30 schon einmal. -->
      <h2 class="list-group__title">
        <!-- Der Kopf ist ein Knopf, keine anklickbare Ueberschrift (#812): nur
             so kennt ihn die Tastatur, und nur so kann aria-expanded den
             Zustand ueberhaupt melden. -->
        <button type="button" class="list-group__toggle" data-group-toggle="${esc(id)}"
                aria-expanded="${collapsed ? 'false' : 'true'}">
          <i data-lucide="chevron-down" aria-hidden="true"
             class="list-group__chevron${collapsed ? ' list-group__chevron--collapsed' : ''}"></i>
          <span>${esc(label)}</span>
        </button>
        <span class="list-group__count">${groupTasks.length}</span>
        ${reorderable && groupTasks.some((x) => x.sort_order != null) ? taskResetButtonHtml(id, label) : ''}
      </h2>
      ${collapsed ? '' : `<div class="row-carrier">
        ${rowsHtml(sorted, (t) => renderSwipeRow(t, renderTaskCard(t, {
          selecting: state.bulkSelectMode,
          selected: state.bulkSelectMode && state.selectedTaskIds.has(t.id),
          expandedSubtasks: state.subtasksExpandedByDefault,
          showCategory: groupMode !== 'category',
          reorderable,
        })))}
      </div>`}
    </div>`;
  }).join('');
}

// --------------------------------------------------------
// Task-Modal (Erstellen / Bearbeiten)
// --------------------------------------------------------

// --------------------------------------------------------
// Tags (#586)
// Freie Etiketten, gespiegelt aus VTODO CATEGORIES. Bewusst getrennt von der
// Kategorie: eine Aufgabe liegt in einer Schublade, trägt aber beliebig viele
// Etiketten.
// --------------------------------------------------------
// Working-Set des offenen Bearbeiten-Dialogs, analog zu den verknüpften
// Dokumenten. Wird beim Öffnen aus der Aufgabe gefüllt und beim Speichern gelesen.
let modalTags = [];
/** Zeichnet die Chips des Tag-Editors neu. */
function renderTagChips(container) {
  const wrap = container.querySelector('#task-tags-chips');
  if (!wrap) return;
  wrap.replaceChildren();

  modalTags.forEach((tag, index) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'tag task-tag task-tag--editable';
    chip.dataset.tagIndex = String(index);
    chip.setAttribute('aria-label', t('tasks.tagRemove', { tag }));
    chip.appendChild(document.createTextNode(tag));

    const icon = document.createElement('i');
    icon.setAttribute('data-lucide', 'x');
    icon.className = 'icon-sm';
    icon.setAttribute('aria-hidden', 'true');
    chip.appendChild(icon);

    wrap.appendChild(chip);
  });

  if (window.lucide) window.lucide.createIcons({ el: wrap });
}

/**
 * Verdrahtet den Tag-Editor: Enter oder Komma übernimmt, Klick auf ein Chip
 * entfernt, Backspace im leeren Feld nimmt das letzte zurück.
 */
function wireTagEditor(panel) {
  const input = panel.querySelector('#task-tag-input');
  const chips = panel.querySelector('#task-tags-chips');
  if (!input || !chips) return;

  const commit = () => {
    // Eine eingefügte Liste („Garten, Haus") in einem Rutsch übernehmen.
    const added = input.value.split(',');
    if (!added.some((v) => v.trim())) return;
    modalTags = normalizeTagList([...modalTags, ...added]);
    input.value = '';
    renderTagChips(panel);
  };

  input.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ',') && !isImeComposing(e)) {
      // Enter darf im Tag-Feld nicht das Formular abschicken.
      e.preventDefault();
      commit();
      return;
    }
    if (e.key === 'Backspace' && !input.value && modalTags.length) {
      modalTags = modalTags.slice(0, -1);
      renderTagChips(panel);
    }
  });

  // Verlassen des Feldes übernimmt ebenfalls: sonst geht ein getippter Tag beim
  // Speichern still verloren.
  input.addEventListener('blur', commit);
  // Auswahl aus der Vorschlagsliste löst kein keydown aus.
  input.addEventListener('change', commit);

  chips.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-tag-index]');
    if (!chip) return;
    modalTags.splice(Number(chip.dataset.tagIndex), 1);
    renderTagChips(panel);
  });
}

// Wie viele Tags eine Karte zeigt, bevor sie zusammenfasst. Analog zum
// Avatar-Stack: eine Karte, die 32 Etiketten ausrollt, ist keine Karte mehr.
const TAG_BADGES_VISIBLE = 3;

/* In der LISTENZEILE steht genau ein Etikett, im Kanban bleiben es drei: dort
 * ist die Karte die ganze Darstellung der Aufgabe und hat die Höhe dafür, hier
 * teilt sich das Etikett die Zeile mit Priorität, Fälligkeit und Avatar. */
const ROW_TAG_BADGES_VISIBLE = 1;

/**
 * Tag-Chips einer Aufgabe für Karten und Kanban.
 *
 * Die Chips sind Buttons, keine Beschriftungen: ein Tag anzuklicken und die
 * Liste darauf zu filtern ist die Geste, die man von einem Etikett erwartet.
 * Den Klick fängt die Delegation in wireTagBadgeFilter ab, die ihn auch vom
 * Karten-Klick (Aufgabe öffnen) trennt.
 */
/**
 * @param {string} [priority]  Die Priorität der Aufgabe, deren Etiketten das
 *   hier sind. Ein Etikett, das GENAU SO heisst wie sie, wird weggelassen.
 *
 * WARUM: gemessen stand auf /tasks der Prioritäts-Chip „• Dringend" direkt
 * neben dem gespiegelten CalDAV-Etikett „dringend" - zwei Formen, dasselbe
 * Wort, in einer Metazeile, die seit dem Zeilenschnitt einzeilig ist und jedes
 * Element bezahlt. Beide kommen aus derselben Quelle: eine VTODO trägt ihre
 * Dringlichkeit als PRIORITY und noch einmal als CATEGORIES.
 *
 * NUR DIE EIGENE PRIORITÄT, nicht jedes Prioritätswort: trägt eine Aufgabe mit
 * Priorität „hoch" ein Etikett „dringend", ist das keine Doppelung, sondern ein
 * Widerspruch - und den soll man sehen.
 *
 * Verglichen wird gegen das ANGEZEIGTE Label, nicht gegen den Schlüssel: das
 * Etikett kommt aus einer fremden Liste und ist in der Sprache geschrieben, in
 * der der Nutzer es dort angelegt hat.
 */
function renderTagBadges(tags, limit = TAG_BADGES_VISIBLE, priority = null) {
  if (!tags?.length) return '';
  const eigenes = priority && priority !== 'none' ? PRIORITY_LABELS()[priority] : null;
  if (eigenes) {
    const norm = (s) => String(s).trim().toLocaleLowerCase();
    tags = tags.filter((tag) => norm(tag) !== norm(eigenes));
    if (!tags.length) return '';
  }
  const shown = tags.slice(0, limit);
  const rest  = tags.length - shown.length;
  const chips = shown.map((tag) => `
    <button type="button" class="tag task-tag task-tag--filter" data-tag-filter="${esc(tag)}"
            aria-label="${esc(t('tasks.tagFilterBy', { tag }))}">${esc(tag)}</button>`);
  // Der Rest bleibt lesbar statt anklickbar: er benennt keinen einzelnen Tag,
  // also gäbe es auch nichts, worauf ein Klick filtern könnte.
  if (rest > 0) {
    chips.push(`<span class="tag task-tag task-tag--more"
                      title="${esc(tags.slice(limit).join(', '))}">+${rest}</span>`);
  }
  return chips.join('');
}

/**
 * Klick auf ein Tag-Chip filtert die Liste danach (#586).
 *
 * Delegiert, weil Karten laufend neu gezeichnet werden - und in der
 * Capture-Phase, nicht beim Bubbling. Im Kanban öffnet ein Klick irgendwo auf
 * der Karte den Bearbeiten-Dialog, und dieser Handler sitzt am Board, also
 * unterhalb des Containers: beim Bubbling käme er zuerst dran und hätte den
 * Dialog längst geöffnet, bevor ein stopPropagation hier noch etwas ausrichtet.
 */
function wireTagBadgeFilter(container) {
  container.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-tag-filter]');
    if (!chip || !container.contains(chip)) return;
    e.preventDefault();
    e.stopPropagation();
    await toggleTagFilter(chip.dataset.tagFilter, container);
  }, true);

  // Gruppenkopf auf- und zuklappen (#812).
  //
  // DIE ZEILEN KLAPPEN, STATT ZU SPRINGEN (Critique 2026-09-26, A3 P1-4). Die
  // Liste zeichnet eine zugeklappte Gruppe ohne `.row-carrier` - also klappt
  // beim Zuklappen erst die alte Zeilenflaeche weg und danach wird neu
  // gezeichnet; beim Aufklappen wird erst gezeichnet und die neue Flaeche von
  // null aufgezogen. Der Winkel dreht dabei ueber seine eigene Transition
  // (list-row.css), auch am frisch gezeichneten Knopf. Der Fokus bleibt auf dem
  // Kopf: das Neuzeichnen ersetzt den Knopf, und ohne Rueckgabe landete er auf
  // <body>.
  container.addEventListener('click', async (e) => {
    const toggle = e.target.closest('[data-group-toggle]');
    if (!toggle || !container.contains(toggle)) return;
    if (toggle.dataset.moving) return;
    const id = toggle.dataset.groupToggle;
    const collapsing = !isGroupCollapsed(state.groupMode, id);
    const hadFocus = document.activeElement === toggle;
    if (collapsing) {
      toggle.dataset.moving = '1';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.querySelector('.list-group__chevron')?.classList.add('list-group__chevron--collapsed');
      await collapseOut(toggle.closest('.list-group')?.querySelector('.row-carrier'));
    }
    toggleGroup(state.groupMode, id);
    renderTaskList(container);
    const fresh = [...container.querySelectorAll('[data-group-toggle]')]
      .find((btn) => btn.dataset.groupToggle === id);
    if (!fresh) return;
    if (hadFocus) fresh.focus();
    if (!collapsing) {
      const chevron = fresh.querySelector('.list-group__chevron');
      if (chevron) {
        // Vom zugeklappten Winkel aus starten, damit die Transition etwas hat,
        // wovon sie ausgeht - das Neuzeichnen setzt ihn sonst ohne Uebergang.
        // Der Hinweg OHNE Transition: `focus()` oben hat den Stil des neuen
        // Winkels schon berechnet, und ein Hinweg mit Transition kehrte sich
        // beim Entfernen der Klasse sofort um - gemessen: keine Drehung.
        chevron.style.transition = 'none';
        chevron.classList.add('list-group__chevron--collapsed');
        void getComputedStyle(chevron).transform;
        chevron.style.transition = '';
        chevron.classList.remove('list-group__chevron--collapsed');
      }
      expandIn(fresh.closest('.list-group')?.querySelector('.row-carrier'));
    }
  });
}

/**
 * Die Rotationsmodi einer Serie - die Werte sind das Vokabular von
 * server/services/task-rotation.js, und dabei muss es bleiben: ein eigener Name
 * hier waere beim Speichern ein 400 des Servers. Die leere Option („ohne
 * Rotation") steht nicht in dieser Liste - sie ist der Abwaehler des Feldes,
 * kein Modus. Nur die feste Reihenfolge (upstream #1763): Verteilung nach Last
 * oder Gerechtigkeit ist dort ausdruecklich ausserhalb des Rahmens.
 */
const ROTATION_MODES = [
  { value: 'round_robin', labelKey: 'tasks.rotationModeRoundRobin' },
];

/**
 * Was hinter „Weitere Einstellungen" des Aufgabendialogs liegt, als Hinweis
 * unter dem Aufklapper (DESIGN.md: „Weitere Einstellungen nennt, was dahinter
 * liegt"; A3 P1-2). Dieselbe Bauart wie eventAdvancedTopics() im Kalender.
 */
function taskAdvancedTopics({ privacy = true, recurrence = false, rotation = false, reminder = false, countdown = false } = {}) {
  const topics = [
    t('tasks.startDateLabel'),
    countdown ? t('dashboard.countdownTitle') : null,
    t('tasks.pointsLabel'),
    t('tasks.tagsLabel'),
    t('tasks.statusLabel'),
    privacy ? t('common.visibility.label') : null,
    t('tasks.documentsLabel'),
    // Nur solange sie leer hinter dem Aufklapper liegen (R16) - der Hinweis
    // nennt, was dahinter IST, nicht was dort sein koennte.
    recurrence ? t('rrule.labelRepeat') : null,
    // Rotation reist mit der Wiederholung ein und aus (siehe
    // renderRotationSection) - also nennt der Hinweis sie genau dann, wenn er
    // die Wiederholung nennt.
    rotation ? t('tasks.rotationLabel') : null,
    reminder ? t('reminders.sectionTitle') : null,
  ].filter(Boolean);
  try {
    return new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(topics);
  } catch {
    return topics.join(', ');
  }
}

/**
 * DER ROTATIONS-ABSCHNITT - eine Serien-Angabe, keine Aufgaben-Angabe.
 *
 * Rotation beantworten zwei Zahlen: ein Modus und ein Pool mit mindestens zwei
 * Koepfen (server/services/task-rotation.js: unter zwei Koepfen ist "Rotation"
 * dieselbe Person in anderem Kostuem, der Server antwortet mit 400). Beides
 * haengt an der Wiederholung - ohne zweite Instanz verteilt sich nichts. Der
 * Abschnitt haengt deshalb an der Wiederholungsfrage mit: er ist verborgen,
 * solange das Formular keine Regel zeigt (wireRotationGate loest ihn mit dem
 * Frequenzfeld), und ein GESETZTER Modus holt ihn zurueck - beim Bearbeiten
 * darf nichts Gesetztes versteckt sein (R16, dieselbe Regel wie beim
 * Wiederholungsfeld selbst).
 *
 * Der Pool ist eine Reihung, keine Hakenliste (upstream #1763: "An order, not
 * a set"): renderRotationPool zeigt die gesetzten Koepfe in der gespeicherten
 * Ablieferungsreihenfolge, nicht in der Reihenfolge der Mitgliederliste, und
 * jede Zeile hat die beiden Schritte hoch/runter (dieselbe Zeilenaktion wie in
 * der Kategorieverwaltung). Die Reihenfolge der Zeilen ist die Reihenfolge der
 * naechsten Abloesungen - der Hinweis sagt es, damit sie keine Entdeckung ist.
 * Der zweite Hinweis nennt die Regel, die das Formular selbst nicht zeigt:
 * die Rotation rueckt weiter, auch wenn eine andere Person abhakt (#1763).
 *
 * FEHLT DER KNOTEN GANZ (Ein-Personen-Haushalt), sendet der Absende-Pfad das
 * Feld nicht - und der Server laesst einen etwaig gespeicherten Stand in Ruhe,
 * statt ihn ueber einen nicht bedienbaren Weg zu loeschen. Deaktivierte
 * Mitglieder (#1381) zeigt der Pool nicht - der Server behaelt sie durch
 * jeden Save durch (mergeRotationPool), ihr Loeschen gibt es hier bewusst nicht.
 */
function renderRotationSection(users = [], task = null) {
  if (users.length < 2) return '';
  // Ein Bestandswert ausserhalb der Liste faellt auf „ohne" zurueck - wie das
  // Statusfeld oben: der Browser wuerde sonst die erste Option zeigen, waehrend
  // die Zusammenfassung den alten Wert nennt.
  const mode = ROTATION_MODES.some((m) => m.value === task?.rotation_mode) ? task.rotation_mode : '';
  const pool = Array.isArray(task?.rotation_pool) ? task.rotation_pool.map(Number) : [];
  const shown = !!task?.recurrence_rule || !!mode;
  const modeOptions = [
    { value: '', label: t('tasks.rotationModeNone') },
    ...ROTATION_MODES.map((m) => ({ value: m.value, label: t(m.labelKey) })),
  ].map((o) =>
    `<option value="${o.value}" ${mode === o.value ? 'selected' : ''}>${o.label}</option>`
  ).join('');
  return `
      <div class="form-group" id="task-rotation-section"${shown ? '' : ' hidden'}>
        <label class="label" for="task-rotation-mode">${t('tasks.rotationLabel')}</label>
        <select class="input" id="task-rotation-mode" name="rotation_mode">${modeOptions}</select>
        <!-- Der Pool steht unter seinem Modus, nicht daneben: ohne Modus ist er
             unbedienbar (welche Reihenfolge sollte man ohne Rotation schon
             pflegen?), und ein Feld, das man nicht braucht, ist ein Feld zu viel. -->
        <div id="task-rotation-pool"${mode ? '' : ' hidden'}>
          ${renderRotationPool(users, pool)}
          <p class="task-field-hint">${t('tasks.rotationPoolHint')}</p>
          <p class="task-field-hint">${t('tasks.rotationAdvancesHint')}</p>
        </div>
      </div>`;
}

/**
 * Der Pool-Editor: gesetzte Koepfe zuerst, in gespeicherter Ablieferungs-
 * reihenfolge, dann die uebrigen Mitglieder. Dieselben Bausteine wie das
 * Personen-Picker-Muster (Scheibe, Kaestchen, `data-ms-input` - der Absende-
 * Pfad liest die Auswahl unveraendert in DOM-Reihenfolge), dazu pro Zeile die
 * zwei Schritte hoch/runter als geteilte Zeilenaktion (`.row-action`, wie in
 * der Kategorieverwaltung). Am oberen und unteren Rand der gesetzten Reihung
 * ist der jeweilige Schritt deaktiviert - es gibt nichts vorbei.
 */
function renderRotationPool(users = [], pool = []) {
  const poolIds = [...new Set(pool)];
  const poolSet = new Set(poolIds);
  const ordered = [
    ...poolIds.map((id) => users.find((u) => u.id === id)).filter(Boolean),
    ...users.filter((u) => !poolSet.has(u.id)),
  ];
  const checkedTotal = ordered.filter((u) => poolSet.has(u.id)).length;
  let checkedSeen = 0;
  const items = ordered.map((u) => {
    const checked = poolSet.has(u.id);
    const ordinal = checked ? checkedSeen++ : -1;
    const inner = u.avatar_data
      ? `<img src="${esc(u.avatar_data)}" alt="${esc(u.display_name ?? '')}" loading="lazy">`
      : esc(initials(u.display_name));
    const move = (dir, labelKey, disabled) => `
        <button type="button" class="row-action rotation-pool__move" data-rotation-move="${dir}" data-user-id="${u.id}"
                aria-label="${esc(t(labelKey, { name: u.display_name ?? '' }))}"${disabled ? ' disabled' : ''}>
          <i data-lucide="chevron-${dir}" class="icon-md" aria-hidden="true"></i>
        </button>`;
    return `
      <li class="rotation-pool__item" data-rotation-row data-user-id="${u.id}">
        <label class="user-ms__option rotation-pool__pick">
          <input type="checkbox" class="user-ms__checkbox" value="${u.id}"${checked ? ' checked' : ''}
                 data-ms-input="task_rotation">
          <span class="user-ms__avatar" style="background-color:${safeHexColor(u.avatar_color)};color:${getReadableTextColor(safeHexColor(u.avatar_color))}">
            ${inner}
          </span>
          <span class="user-ms__name">${esc(u.display_name ?? '')}</span>
        </label>
        <span class="rotation-pool__moves">
          ${move('up', 'tasks.rotationMoveUp', !checked || ordinal === 0)}
          ${move('down', 'tasks.rotationMoveDown', !checked || ordinal === checkedTotal - 1)}
        </span>
      </li>`;
  });
  return `
    <div class="user-ms" data-ms-name="task_rotation">
      <label class="label">${t('tasks.rotationPoolLabel')}</label>
      <ol class="rotation-pool__list">${items.join('')}</ol>
    </div>`;
}

function renderModalContent({ task = null, users = [], reminder = null } = {}) {
  const isEdit = !!task;

  const selectedIds = task?.assigned_users?.map((u) => u.id) ?? (task?.assigned_to ? [task.assigned_to] : []);
  // Wen der Zustaendigen-Picker anbietet: die Mitglieder und wer schon an der
  // Aufgabe steht. Versteckt wird er nur, wenn darin wirklich eine Person steht.
  const assigneePeople = withChosenPeople(users, task?.assigned_users);
  const visibility = isEdit ? (task?.visibility || 'all') : (state.defaultVisibility || 'all');
  const locked = isEdit ? !!task?.locked : (state.defaultLocked === true);

  const selectedCat = task?.category ?? FALLBACK_CATEGORY;
  const categoryOptions = state.categories.map((c) =>
    `<option value="${esc(c.key)}" ${selectedCat === c.key ? 'selected' : ''}>${esc(catLabel(c.key))}</option>`
  ).join('');

  const priorityOptions = PRIORITIES().map((p) =>
    `<option value="${p.value}" ${(task?.priority ?? 'none') === p.value ? 'selected' : ''}>${p.label}</option>`
  ).join('');

  // Punkte neuer Aufgaben mit dem Haushalt-Standard vorbelegen (#578).
  const prefillPoints = !isEdit && state.defaultPoints > 0 ? state.defaultPoints : 0;
  const pointsValue = isEdit
    ? (Number(task?.points) > 0 ? Number(task.points) : '')
    : (prefillPoints || '');

  /* WAS IN DER SEKTION STEHT, NENNT IHRE ZUSAMMENFASSUNG - dann muss sie nicht
   * auf (Critique 2026-08-10, P1 „Enterprise-SaaS-Antireferenz").
   *
   * Das Formular mass 29 Labels und `scrollHeight 1410` in `clientHeight 528`,
   * also 2,7 Bildschirme, um eine Aufgabe zu aendern - die haeufigste Handlung
   * der App auf ihrem ueberladensten Screen. Die progressive Offenlegung war
   * dabei nicht etwa nicht gebaut: sie war gebaut und abgeschaltet, und der
   * Schalter war diese eine Zeile.
   *
   * `advancedFieldsOpen` verlangte „einen Wert abseits der Defaults", zaehlte
   * dazu aber `category !== FALLBACK_CATEGORY`. Eine Kategorie hat fast jede
   * Aufgabe - die Bedingung war also praktisch immer wahr, und die Sektion kam
   * praktisch immer offen. Eine Regel, die jeden Fall zur Ausnahme erklaert,
   * hat keine Ausnahme mehr.
   *
   * Der Grund hinter der Bedingung war richtig: ein gesetzter Wert darf nicht
   * unsichtbar sein. Nur ist Aufklappen dafuer die teuerste Antwort. Das Muster
   * fuer die billige stand schon zwei Zeilen weiter unten - bei den
   * vorbelegten Punkten, wo der Aufklapper ZU blieb und die Zusammenfassung den
   * Wert nannte. Es gilt jetzt fuer alle Sekundaerfelder.
   *
   * Die Beschreibung traegt die Zusammenfassung nicht: sie ist Freitext, und
   * eine gekuerzte Notiz im Summary waere eine schlechtere Notiz. Sie steht
   * deshalb OBEN beim Titel - Titel und Notiz sichtbar, alles andere hinter
   * einem Einstieg, genau wie Apple Erinnerungen es haelt. */
  // Der Anfangswert des Statusfelds. Ein Bestandswert ausserhalb der Liste
  // (bis v1.86.2 stand 'archived' darin) faellt auf den ersten Status zurueck -
  // vorher waehlte in dem Fall der Browser die erste Option, waehrend die
  // Zusammenfassung noch den alten Wert nannte.
  const statusValue = STATUSES().find((s) => s.value === task?.status)?.value ?? STATUSES()[0].value;

  // Prioritaet und Kategorie stehen nicht mehr in der Zusammenfassung: sie
  // stehen offen im Hauptteil (A3 P1-2, siehe unten).
  const advancedSummary = [];
  if (isEdit && task.start_date) advancedSummary.push(dateText(task.start_date));
  const summaryPoints = isEdit ? Number(task.points) : prefillPoints;
  if (summaryPoints > 0) advancedSummary.push(t('tasks.pointsSummary', { count: summaryPoints }));
  if (isEdit && task.tags?.length) advancedSummary.push(task.tags.join(', '));
  // Der Schwanz hinter dem Aufklapper ist eingezogen (Critique 2026-08-31):
  // Status, Sync-Ziel, Sichtbarkeit, Sperre und Anhaenge standen als offene
  // Feldgruppen NACH der Sektion - dieselbe Sorte Sekundaerfeld, nur an der
  // Regel vorbei. Sie stehen jetzt darin, und gesetzte Werte nennt die
  // Zusammenfassung, wie bei allen anderen. (Sync-Ziel fehlt in der Summary:
  // sein Anzeigename kommt asynchron aus /tasks/sync-targets.)
  if (statusValue !== STATUSES()[0].value) {
    advancedSummary.push(STATUSES().find((s) => s.value === statusValue).label);
  }
  if (!hidesPrivacyControls('tasks') && visibility !== 'all') advancedSummary.push(t(`common.visibility.${visibility}`));
  if (!hidesPrivacyControls('tasks') && locked) advancedSummary.push(t('tasks.lockedBadge'));
  if (task?.documents?.length) advancedSummary.push(task.documents.map((d) => d.name).join(', '));

  const advancedLabel = advancedSummary.length
    ? `${t('modal.moreDetails')} · ${advancedSummary.join(' · ')}`
    : undefined;
  /* WIEDERHOLUNG UND ERINNERUNG LIEGEN HINTER DEM AUFKLAPPER, SOLANGE SIE LEER
   * SIND (Critique 2026-10-05, R16). Beide standen offen unter ihm - eine
   * Auswahl "Keine" samt Hinweis und ein ausgeschalteter Schalter, zusammen
   * rund 200px fuer zwei Angaben, die die meisten Aufgaben nicht tragen. Ein
   * GESETZTER Wert bleibt offen an seinem alten Platz: beim Bearbeiten darf
   * nichts Gesetztes versteckt sein, und eine Serie in eine Zusammenfassung zu
   * kuerzen hiesse, ihre Regel zu verschweigen. Der Abschnitt selbst entfaellt
   * ohne Recht (`renderReminderSection` liefert dann nichts). */
  const recurrenceHtml = renderRRuleFields('task', task?.recurrence_rule, {
    allowFromCompletion: true,
    fromCompletion: !!task?.recurrence_from_completion,
    // AUSDRUECKLICH FALSE, nicht weggelassen (#960). Eine Aufgabe ist eine
    // Zeile mit einem Faelligkeitsdatum, das Liste, Ueberfaelligkeit und
    // Countdown direkt lesen - sie wird nicht wie eine Kalenderserie vom
    // Startdatum aus expandiert. Der Monatsletzten-Hinweis muss das sagen,
    // sonst verspricht er einen Termin, den es hier nicht gibt.
    expandsFromStart: false,
  });
  const reminderHtml = renderReminderSection(task, reminder);
  // Rotation und Wiederholung sind ein Paar: derselbe Platz, dasselbe Ein- und
  // Ausklappen (renderRotationSection erklaert die Regel).
  const rotationHtml = renderRotationSection(users, task);
  const recurrenceTucked = !task?.recurrence_rule;
  const reminderTucked = !reminder && reminderHtml !== '';
  const advancedHint = taskAdvancedTopics({
    countdown: !task?.countdown,
    privacy: !hidesPrivacyControls('tasks'),
    recurrence: recurrenceTucked,
    // Nur wenn der Abschnitt wirklich existiert (R16): der Hinweis nennt, was
    // dahinter IST - im Ein-Personen-Haushalt baut renderRotationSection kein
    // Feld, also darf die Zeile auch keines versprechen.
    rotation: recurrenceTucked && rotationHtml !== '',
    reminder: reminderTucked,
  });

  // DER COUNTDOWN LIEGT HINTER DEM AUFKLAPPER, SOLANGE ER AUS IST (R19,
  // Critique 2026-10-16: "Aufgabe bearbeiten" mobil 1027px Formular in 591px).
  // Dieselbe Regel wie Wiederholung und Erinnerung (R16): ein GESETZTER
  // Schalter bleibt offen an seinem Platz, beim Bearbeiten ist nichts
  // Gesetztes versteckt. #647 stellte ihn in den Hauptteil, damit man ihn
  // findet - das leistet jetzt die Zeile des Aufklappers, die ihn nennt.
  const countdownTucked = !task?.countdown;
  const countdownHtml = `
      <!-- #647: die Haelfte, die @jamespurnama1 beschrieben hat. Fuehrerschein
           und Luftfilter sind keine Termine, und ihre Ruecksetzung haengt an
           einer DAUER, nicht an einem Datum - das ist genau eine wiederkehrende
           Aufgabe „ab Erledigung" (#658), die es hier schon gibt. Der Schalter
           haengt deshalb an der Aufgabe und nicht an einem dritten Objekt.
           Ausgeschaltet steht er seit R19 hinter dem Aufklapper, dessen Zeile
           ihn nennt (countdownTucked oben). -->
      <div class="form-group">
        ${formSwitchRowHtml({
          label: t('tasks.countdownToggle'), checked: Boolean(task?.countdown),
          hint: t('tasks.countdownHint'), hintId: 'task-countdown-hint', attrs: { id: 'task-countdown', name: 'countdown' },
        })}
        <!-- DER SCHALTER SPERRT SICH SELBST, statt sich auf die Zeile darueber
             zu verlassen. Ein Hinweis ist keine Fehlervermeidung: ohne
             Faelligkeit war der Schalter voll bedienbar, speicherte, meldete
             „Aufgabe erstellt." - und der Countdown erschien nie. Wer sich
             darauf verlaesst, erfaehrt es, wenn die Frist vorbei ist. -->
        <p class="task-field-hint field-hint--warn" id="task-countdown-warning" role="status" hidden><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('tasks.countdownNeedsDue')}</span></p>
      </div>`;

  const advancedFieldsHtml = `
      <div class="modal-grid modal-grid--2">
        <div class="form-group">
          <label class="label" for="task-start-date">${t('tasks.startDateLabel')}</label>
          <yuvomi-datepicker type="date" id="task-start-date" name="start_date"
                 value="${esc(formatDateInput(task?.start_date))}"></yuvomi-datepicker>
        </div>
        <div class="form-group">
          <label class="label" for="task-points">${t('tasks.pointsLabel')}</label>
          <input class="input" type="number" id="task-points" name="points" inputmode="numeric"
                 min="0" step="1" value="${pointsValue}"
                 placeholder="0">
          <p class="task-field-hint">${prefillPoints
            ? t('tasks.pointsDefaultHint', { count: prefillPoints })
            : t('tasks.pointsHint')}</p>
        </div>
      </div>

      <div class="form-group task-tags-field">
        <label class="label" for="task-tag-input">${t('tasks.tagsLabel')}</label>
        <div class="task-tags-editor" id="task-tags-editor">
          <div class="task-tags-editor__chips" id="task-tags-chips"></div>
          <input class="input task-tags-editor__input" type="text" id="task-tag-input"
                 list="task-tag-suggestions" autocomplete="off"
                 placeholder="${t('tasks.tagsPlaceholder')}">
          <datalist id="task-tag-suggestions">
            ${state.allTags.map((entry) => `<option value="${esc(entry.tag)}"></option>`).join('')}
          </datalist>
        </div>
        <p class="task-field-hint">${t('tasks.tagsHint')}</p>
      </div>

      <!-- DAS FELD STAND BIS #807 NUR IM BEARBEITEN-ZWEIG. Vergessen war es
           nicht, aber die Annahme darunter stimmte nicht: notiert wird oft
           etwas, das laengst laeuft, und dafuer brauchte es bisher zwei
           Schritte - anlegen, wieder oeffnen, umstellen. Die Vorauswahl bleibt
           der erste Status, damit ein Anlegen, das das Feld nicht beruehrt,
           sich genau wie vorher verhaelt. -->
      <div class="form-group">
        <label class="label" for="task-status">${t('tasks.statusLabel')}</label>
        <select class="input" id="task-status" name="status">
          ${STATUSES().map((s) =>
            `<option value="${s.value}" ${statusValue === s.value ? 'selected' : ''}>${s.label}</option>`
          ).join('')}
        </select>
      </div>
${syncTargetFieldHtml(task)}
      <!-- EINE QUELLE, NICHT ZWEI: die Bedingung war "users.length > 1" und
           beantwortete dieselbe Frage wie der Solo-Schalter, nur aus einer
           anderen Zahl - der geladenen Nutzerliste dieses Moduls statt der
           gezaehlten Haushaltsgroesse. Zwei Quellen fuer eine Frage laufen
           auseinander, sobald eine von beiden einen Sonderfall bekommt
           (Split-Gaeste zaehlen in der Nutzerliste mit, im Haushalt nicht).

           UND VERBORGEN, NICHT ENTFERNT - das ist hier kein Stilfrage, sondern
           die Regel selbst. Der Absende-Pfad liest
           "#task-visibility?.value || 'all'" (unten): ohne den Knoten schreibt
           JEDES Speichern im Solo-Haushalt "all" ueber den gespeicherten Wert,
           und eine als "private" angelegte Aufgabe verliert ihre Sichtbarkeit
           stillschweigend. Der Fehler steckte schon in der alten
           users.length-Bedingung; die Solo-Regel sagt ausdruecklich, dass sie
           keine Daten aendert (utils/household.js), also muss der Knoten
           stehenbleiben. Dokumente machen es an ihrer Stelle genauso. -->
      <div class="form-group"${hidesPrivacyControls('tasks') ? ' hidden' : ''}>
        <label class="label" for="task-visibility">${t('common.visibility.label')}</label>
        <select class="input" id="task-visibility" name="visibility">
          <option value="all"       ${visibility === 'all'       ? 'selected' : ''}>${t('common.visibility.all')}</option>
          <option value="assignees" ${visibility === 'assignees' ? 'selected' : ''}>${t('common.visibility.assignees')}</option>
          <option value="private"   ${visibility === 'private'   ? 'selected' : ''}>${t('common.visibility.private')}</option>
        </select>
        <p class="task-field-hint">${t('common.visibility.hint')}</p>
        <p class="task-field-hint field-hint--warn" id="task-visibility-warning" role="status" hidden><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('common.visibility.assigneesNobodyHint')}</span></p>
        <p class="task-field-hint field-hint--warn" id="task-visibility-private-warning" role="status" hidden><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('common.visibility.privateAssignedHint')}</span></p>
      </div>

      <!-- #830: Die Sperre steht neben der Sichtbarkeit, weil beide dieselbe
           Frage beantworten - wer darf hier was. Sichtbarkeit regelt das Sehen,
           die Sperre das Aendern. In einem Ein-Personen-Haushalt sagen beide
           nichts, also verschwinden sie zusammen (isSoloHousehold). -->
      <div class="form-group"${hidesPrivacyControls('tasks') ? ' hidden' : ''}>
        ${formSwitchRowHtml({
          label: t('tasks.lockedToggle'), checked: locked,
          hint: t('tasks.lockedHint'), hintId: 'task-locked-hint', attrs: { id: 'task-locked', name: 'locked' },
        })}
      </div>

      ${renderDocumentAttachField({
        attachments: (task?.documents ?? []).map((doc) => ({ document_id: doc.id, name: doc.name, mime_type: doc.mime_type })),
        label: t('tasks.documentsLabel'),
      })}
${countdownTucked ? `<div class="task-form__tucked">${countdownHtml}</div>` : ''}
${recurrenceTucked ? `<div class="task-form__tucked">${recurrenceHtml}${rotationHtml}</div>` : ''}
${reminderTucked ? `<div class="task-form__tucked">${reminderHtml}</div>` : ''}`;

  return `
    <form id="task-form" class="form-stack" novalidate>
      <input type="hidden" id="task-id" value="${task?.id ?? ''}">

      <div class="form-group">
        <div class="form-field">
          <label class="label" for="task-title">${t('tasks.titleLabel')}${REQUIRED_MARK}</label>
          <input class="input" type="text" id="task-title" name="title"
                 value="${esc(task?.title)}" placeholder="${t('tasks.titlePlaceholder')}"
                 required autocomplete="off">
          <div class="form-field__error">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                 stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/>
                 <line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12" y2="16.01"/>
            </svg>
            ${t('common.required')}
          </div>
        </div>
      </div>

      ${/* FAELLIGKEIT UND UHRZEIT IN EINER ZEILE, AUCH AM TELEFON (R22 D17).
          * `modal-grid--2` fiel unter 480px Modalbreite einspaltig: zwei volle
          * Zeilen fuer ein Datum und eine Uhrzeit, und die Personen rutschten
          * unter die Falz. `.form-pair` misst die Spalten (8rem passen zweimal
          * ins 364px-Sheet) und faellt erst einspaltig, wenn das nicht mehr
          * geht. `modal-grid` bleibt fuer seinen Rhythmus (die Gruppen darin
          * ohne eigenen Rand, layout.css); die Spalten setzt `.form-pair`, das
          * im Blatt danach steht. */ ''}
      <div class="modal-grid form-pair">
        <div class="form-group">
          <label class="label" for="task-due-date">${t('tasks.dueDateLabel')}</label>
          <yuvomi-datepicker type="date" id="task-due-date" name="due_date"
                 value="${esc(formatDateInput(task?.due_date))}"></yuvomi-datepicker>
        </div>
        <div class="form-group">
          <label class="label" for="task-due-time">${t('tasks.dueTimeLabel')}</label>
          <yuvomi-datepicker type="time" id="task-due-time" name="due_time"
                 value="${esc(formatTimeInput(task?.due_time ?? ''))}"></yuvomi-datepicker>
          <p class="task-field-hint" id="task-due-time-reminder" role="status" hidden></p>
        </div>
      </div>
      ${renderDueClear(task, reminder)}

      <!-- „Zugewiesen an" bot einer Solo-Nutzerin eine Chip-Reihe mit ihr selbst
           und „- Niemand -" (Critique 2026-08-10). Das Feld bleibt im DOM und
           behaelt seinen Wert, es wird nur verborgen - der Absende-Pfad liest
           es unveraendert (utils/household.js). -->
      <div class="form-group"${isSoloHousehold() && assigneePeople.length <= 1 ? ' hidden' : ''}>
        ${renderUserMultiSelect(assigneePeople, selectedIds, 'task_assigned', 'tasks.assignedLabel')}
      </div>

      ${countdownTucked ? '' : countdownHtml}

      ${/* PRIORITAET UND KATEGORIE IM HAUPTTEIL, als kompakte Zeile (A3 P1-2).
          * Die Liste ist standardmaessig nach Kategorie gruppiert; wer sie
          * hinter „Weitere Einstellungen" nicht fand, landete unter
          * „Sonstiges", und „Wichtig" suchte man dort gar nicht erst. */ ''}
      <div class="modal-grid modal-grid--2 task-form__prio-cat">
        <div class="form-group">
          <label class="label" for="task-priority">${t('tasks.priorityLabel')}</label>
          <select class="input" id="task-priority" name="priority">
            ${priorityOptions}
          </select>
        </div>
        <div class="form-group">
          <label class="label" for="task-category">${t('tasks.categoryLabel')}</label>
          <select class="input" id="task-category" name="category">
            ${categoryOptions}
          </select>
        </div>
      </div>

      <!-- DIE NOTIZ STEHT NACH DEM, WAS EINE AUFGABE AUSMACHT (Critique
           2026-10-05, R16). Sie stand direkt unter dem Titel, und mit ihrer
           Formatierleiste lag die Faelligkeit mobil bei y=700 von 844 - wann,
           wer und wie wichtig kamen erst nach dem Freitext. Im Hauptteil
           bleibt sie trotzdem: eine Zusammenfassung kann Freitext nicht
           tragen (#731), hinter den Aufklapper gehoert sie nicht. Die Leiste
           erscheint erst mit dem Fokus im Feld (utils/markdown-toolbar.js). -->
      <div class="form-group">
        <label class="label" for="task-description">${t('tasks.descriptionLabel')}</label>
        ${renderMarkdownToolbar()}
        <textarea class="input" id="task-description" name="description"
                  rows="6" placeholder="${t('tasks.descriptionPlaceholder')}"
                 >${esc(task?.description)}</textarea>
        <small class="form-hint">${t('tasks.descriptionMarkdownHint')}</small>
      </div>

      ${advancedSection(advancedFieldsHtml, { label: advancedLabel, hint: advancedHint })}

      ${recurrenceTucked ? '' : `${recurrenceHtml}${rotationHtml}`}

      ${reminderTucked ? '' : reminderHtml}

      <div id="task-form-error" class="form-error" role="alert" hidden></div>

      <div class="modal-panel__footer modal-panel__footer--plain">
        ${isEdit ? `
          <button type="button" class="btn btn--danger-outline" data-action="delete-task"
                  data-id="${task.id}">
            <i data-lucide="trash-2" class="icon-md" aria-hidden="true"></i>${t('common.delete')}
          </button>` : ''}
        <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
        <button type="submit" class="btn btn--primary" id="task-submit-btn">
          ${isEdit ? t('common.save') : t('common.add')}
        </button>
      </div>
    </form>`;
}

// --------------------------------------------------------
// Seiten-State
// --------------------------------------------------------

/**
 * Der Ruhezustand des Statusfilters: die Liste zeigt, was zu tun ist.
 *
 * EINE QUELLE fuer drei Stellen (Critique 2026-10-05, R16): den Startwert des
 * Zustands, den Zaehler am Filterknopf und das Zuruecksetzen im Blatt. Sie
 * liefen auseinander - der Startwert war „Offen", der Zaehler zaehlte ihn als
 * Filter („Filter 1" im Ruhezustand), und „Alle Filter aufheben" fuehrte in
 * einen dritten Zustand mit leerem Status, der auch Erledigtes zeigt.
 */
const DEFAULT_STATUS_FILTER = Object.freeze(['open']);
const defaultFilters = () => ({ status: [...DEFAULT_STATUS_FILTER], priority: [], assigned_to: [], category: [], tags: [] });

let state = {
  tasks:           [],
  // Das Fehlerobjekt des letzten Ladeversuchs, oder null. Nicht `true`:
  // `mountLoadError` liest daraus den Statuscode.
  loadError:       null,
  // Der angemeldete Nutzer, wie ihn render() bekommt. Gehalten fuer den
  // Wiederholen-Weg des Ladefehlers: aus `currentUserId` allein liesse sich
  // `isAdmin` nicht rekonstruieren, und der Retry haette die Rechte gesenkt.
  user:            null,
  users:           [],
  categories:      [],
  allTags:         [],       // [{ tag, count }] für Filterleiste und Vorschläge (#586)
  /** Welche Referenzlisten sind gerade NICHT nachweislich frisch?
   *
   *  Zwei Wege dorthin, und beide enden gleich. Erstens der Offline-Cache:
   *  `/tasks` steht in `API_CACHE_WHITELIST` (sw.js), also auch
   *  `/tasks/meta/options`, `/tasks/tags` und `/tasks/categories` - und
   *  `networkFirstApi` antwortet bei Netzfehler mit dem Cache und Status 200.
   *  Zweitens eine fehlgeschlagene Auffrischung, die die alte Liste stehen
   *  laesst (`refreshTags`). In beiden Faellen sind die Listen beliebig alt,
   *  und eine Filterentscheidung darauf ist keine. Siehe `getRecentFilters`.
   *
   *  Deshalb heisst das Feld nicht `metaFromCache`: der Cache ist nur der
   *  haeufigere der beiden Wege.
   *
   *  UND JE LISTE, nicht als ein Flag fuer drei. Die drei Endpunkte sind
   *  getrennte Cache-Eintraege und werden getrennt aufgefrischt: `refreshTags`
   *  holt nur `/tasks/tags`, der Kategorie-Manager nur `/tasks/categories`,
   *  und allein `/tasks/meta/options` bringt alle drei. Als EIN gemeinsames
   *  Flag erklaerte eine netzfrische Tag-Auffrischung die noch gecachten
   *  Kategorien und Mitglieder fuer autoritativ - und das Beschneiden warf
   *  dann ein Chip weg, das es noch gibt. */
  metaStale:       { users: false, categories: false, tags: false },
  defaultPoints:   0,        // Haushalt-Standard für neue Aufgaben (#578), 0 = aus
  currentUserId:   null,
  isAdmin:         false,    // darf fremde Kommentare entfernen (#734)
  /** Wer an diesem Wandtablett abhaken darf (#1209) - leer fuer jeden Menschen. */
  displayPeople:   [],
  // `tags` ist eine Liste, keine Auswahl: mehrere Tags engen UND-verknüpft ein,
  // wie jeder andere Filter in dieser Leiste auch (#586).
  // Status, Priorität und Person halten mehrere Werte (#671); innerhalb einer
  // Achse wirken sie ODER, zwischen den Achsen UND. Tags bleiben UND-verknüpft.
  filters:         defaultFilters(),
  groupMode:       'category',   // 'category' | 'due'
  viewMode:        'list',       // 'list' | 'kanban' | 'history' (resolved at render time)
  // Der Verlauf (#791) hat einen eigenen Bestand, weil er etwas anderes zeigt
  // als `tasks`: nicht Aufgaben, sondern Vorgänge. Er wird geblättert statt
  // gefiltert - deshalb ein Cursor und kein Seitenindex.
  history:         { entries: [], hasMore: false, cursor: null, userId: null, loading: null, error: null },
  showFuture:      false,
  subtasksExpandedByDefault: false,
  // Persönliche Standard-Erinnerungsliste für neue Aufgaben (#695), leer = nur
  // lokal. Wird beim Öffnen des Dialogs als Vorauswahl gesetzt.
  defaultSyncTarget: '',
  expandedTasks:   new Set(),
  // Eingeklappte Gruppen (#812), als "<modus>:<gruppen-id>" - derselbe Name
  // kann in beiden Gruppierungen vorkommen und meint dort Verschiedenes.
  collapsedGroups: new Set(),
  // Eingeklappte Brett-Spalten (#1250), als Status. Eine EIGENE Ablage neben
  // den Gruppen: die Liste gruppiert nach Kategorie oder Faelligkeit, das Brett
  // nach Status, und ein gemeinsamer Speicher haette den Status "done" der
  // einen Ansicht in der anderen verschwinden lassen.
  collapsedKanbanCols: new Set(),
  // Das offene Filterblatt (Modal-Panel), damit ein Filterwechsel von aussen
  // - Tag an der Karte, geloeschte Kategorie - seine Chips nachzieht. `null`,
  // solange keins offen ist; ein geschlossenes erkennt renderFilters am
  // fehlenden isConnected.
  filterSheet:     null,
  bulkSelectMode:  false,
  selectedTaskIds: new Set(),
  searchQuery:     '',
  // „Bis heute faellig" (Re-Critique 2026-09-27): ein Filter, den die ADRESSE
  // setzt (`?due=today`, der Link „+n weitere heute" der Uebersicht) und das
  // Filterblatt wieder nimmt. Bewusst nicht gemerkt: er gehoert zum Besuch,
  // nicht zum Geraet - wer die Aufgaben spaeter normal oeffnet, sieht alle.
  dueToday:        false,
  // Hat „Bis heute faellig" den Standard-Status selbst geweitet? Nur dann nimmt
  // das Ausschalten die Weitung zurueck - ein bewusst gewaehlter Status bleibt.
  dueTodayWidened: false,
};

/**
 * `?due=today` in der Adresse? Andere Werte kennt die Seite (noch) nicht und
 * laesst sie still fallen, statt eine leere Liste zu zeigen.
 */
function dueTodayFromSearch(search) {
  return new URLSearchParams(search || '').get('due') === 'today';
}

/**
 * „Bis heute faellig" an- oder ausschalten - der EINE Weg fuer beide Einstiege,
 * die Adresse beim Betreten und den Schalter im Blatt. Beim Einschalten weitet
 * der Statusfilter sich vom Standard „Offen" auf „Offen" + „In Bearbeitung":
 * die Heute-Liste der Uebersicht zeigt begonnene Aufgaben mit, und der Link
 * verspricht genau diese Zeilen. Die zwei Chips stehen sichtbar im Blatt, die
 * Zahl am Knopf zaehlt sie - nichts wird still umgestellt. Einen vom Nutzer
 * gesetzten Statusfilter laesst der Filter stehen. Beim Ausschalten nimmt er
 * nur die EIGENE Weitung zurueck, und nur, solange niemand den Status seither
 * geaendert hat.
 *
 * Vorher weitete nur die Adresse; der Schalter im Blatt filterte bloss die
 * geladene Liste. Derselbe Filter zeigte dann je Einstieg andere Zeilen, und
 * ein Neuladen der geschriebenen Adresse vergroesserte die Liste (Review R11).
 * Nachladen muss der Aufrufer: der Seitenaufbau laedt ohnehin gleich danach.
 */
function setDueToday(on) {
  state.dueToday = !!on;
  const status = state.filters.status;
  if (state.dueToday) {
    if (status.length === 1 && status[0] === 'open') {
      state.filters.status = ['open', 'in_progress'];
      state.dueTodayWidened = true;
    }
    // Sonst bleibt die Marke, wie sie ist: aus dem Aus-Zustand kommend ist sie
    // schon false, und ein zweites Einschalten ueber einer eigenen Weitung
    // (erneuter Besuch mit ?due=today) behaelt sie.
    return;
  }
  if (state.dueTodayWidened && status.length === 2 && status[0] === 'open' && status[1] === 'in_progress') {
    state.filters.status = ['open'];
  }
  state.dueTodayWidened = false;
}

/** Die Adresse beim Betreten lesen - ueber denselben Weg wie das Blatt. */
function applyDueTodayFromAddress(search) {
  setDueToday(dueTodayFromSearch(search));
}

/**
 * Offen und bis heute faellig - UEBERFAELLIGES eingeschlossen, wie die
 * Heute-Liste der Uebersicht, auf die der Link verweist, und wie „Heute" in
 * Apples Erinnerungen. Der Tag kommt aus `todayKey()` (Haushaltszone), der
 * Vergleich ist ein reiner Schluesselvergleich YYYY-MM-DD.
 */
function isDueByToday(task, today = todayKey()) {
  return task.status !== 'done' && !!task.due_date && String(task.due_date).slice(0, 10) <= today;
}

/**
 * Den Filter in die Adresse schreiben bzw. herausnehmen - per replaceState,
 * wie der Budget-Reiter: ein Filter ist kein Ort, zu dem „Zurueck" einzeln
 * fuehren soll. `path` im State, weil der Router ihn bei popstate liest.
 */
function writeDueTodayToUrl(on) {
  const loc = globalThis.location;
  const hist = globalThis.history;
  if (!loc || typeof hist?.replaceState !== 'function') return;
  const params = new URLSearchParams(loc.search || '');
  if (on) params.set('due', 'today');
  else params.delete('due');
  const search = params.toString() ? `?${params}` : '';
  if (search === (loc.search || '')) return;
  const path = `${loc.pathname}${search}${loc.hash || ''}`;
  hist.replaceState({ ...(hist.state ?? {}), path }, '', path);
}

/**
 * Aufgaben nach der Toolbar-Suche gefiltert. Rein clientseitig über Titel und
 * Beschreibung — die Serverfilter (Status/Priorität/Person) laufen weiter über
 * loadTasks(). state.tasks bleibt ungefiltert, damit Zähler wie das
 * Überfällig-Badge die Gesamtlage melden und nicht die Suchtreffer.
 */
function filteredTasks() {
  const q = state.searchQuery.trim().toLowerCase();
  const base = state.dueToday
    ? state.tasks.filter((task) => isDueByToday(task))
    : state.tasks;
  if (!q) return base;
  return base.filter((task) =>
    (task.title       || '').toLowerCase().includes(q) ||
    (task.description || '').toLowerCase().includes(q) ||
    (task.tags ?? []).some((tag) => tag.toLowerCase().includes(q))
  );
}

// --------------------------------------------------------
// API-Aktionen
// --------------------------------------------------------

/**
 * Query-String für /tasks aus dem aktuellen Filterzustand.
 *
 * Geteilt zwischen dem ersten Aufbau der Seite und jedem Nachladen: die Liste
 * stand zweimal da und ist beim Hinzukommen des Tag-Filters prompt
 * auseinandergelaufen.
 */
function taskQuery() {
  const params = new URLSearchParams();
  // Kanban-Spalten SIND der Status: den Statusfilter dort nicht an den Server
  // senden, sonst blieben "In Bearbeitung"/"Erledigt" trotz vorhandener Aufgaben
  // leer (Audit A1-07/P3). In der Liste wirkt er normal; state bleibt erhalten,
  // sodass der Filter beim Zurückwechseln wieder greift.
  // append statt set: jeder Wert ist ein eigener Parameter. Bei den Tags, damit
  // ein Tag mit Komma im Namen am Server nicht in zwei zerfällt; bei den übrigen
  // Achsen, weil sie seit #671 mehrere Werte tragen (ODER-verknüpft).
  if (state.viewMode !== 'kanban') state.filters.status.forEach((v) => params.append('status', v));
  // Im Kanban ist die Ablage eine Spalte — sie muss also mitkommen, obwohl der
  // Server sie sonst ausblendet (#688).
  else params.set('archived', '1');
  state.filters.priority.forEach((v) => params.append('priority', v));
  state.filters.assigned_to.forEach((v) => params.append('assigned_to', v));
  // Der Server kannte die Achse schon (normalizeCategoryFilter, mehrere Werte
  // ODER-verknuepft); nur das Panel hatte sie nie angeboten (D#1017).
  state.filters.category.forEach((v) => params.append('category', v));
  state.filters.tags.forEach((tag) => params.append('tag', tag));
  if (state.showFuture)          params.set('include_future', '1');
  return params.toString() ? `?${params}` : '';
}

async function loadTasks(container, renderOpts = {}) {
  // Ohne Container steht diese Seite gar nicht - die Aufgabe wurde von der
  // Uebersicht oder aus dem Kalender geoeffnet (#918), und dort frischt der
  // Aufrufer seine eigene Ansicht auf.
  if (!container) return;
  await fetchTasks();
  renderTaskList(container, renderOpts);
}

/** Nur der Bestand, ohne Neuzeichnen - fuer Wege, die dazwischen noch eine Bewegung spielen. */
async function fetchTasks() {
  persistAssignedToMe();
  const data  = await api.get(`/tasks${taskQuery()}`);
  state.tasks = data.data ?? [];
}

/*
 * AUSTRITT BEIM ABHAKEN (Critique 2026-09-26, A3 P1-4).
 *
 * Vorher: die abgehakte Zeile verschwand ohne Uebergang, und weil jedes
 * Neuzeichnen stagger() rief, fuhr der ganze Rest von 8px unten neu ein. Jetzt
 * bleibt die Zeile einen Moment im Erledigt-Zustand stehen - man SIEHT, was man
 * getan hat -, dann klappt ihre Hoehe weg und die Nachbarn ruecken nach. Erst
 * danach zeichnet die Liste neu, und die ist dann schon so hoch wie das Bild.
 *
 * NUR WENN DIE ZEILE DIE ANSICHT WIRKLICH VERLAESST. Ob sie das tut, weiss erst
 * der neue Bestand (Statusfilter, Suche): die Frage geht an `filteredTasks()`
 * NACH dem Laden. Bleibt sie stehen - „Erledigt" im Filter, Liste ohne
 * Statusfilter -, wird nur neu gezeichnet. Ist sie die letzte ihrer Gruppe,
 * geht die ganze Gruppe mit, sonst stuende ein leerer Kopf bis zum Neuzeichnen.
 *
 * Der umgekehrte Weg („Rueckgaengig" im Toast) zieht eine zurueckgekehrte Zeile
 * auf, statt sie hineinspringen zu lassen.
 */
const EXIT_HOLD_MS = 450;

function taskRowEl(container, taskId) {
  return [...(container.querySelectorAll?.('#task-list .swipe-row') ?? [])]
    .find((row) => row.dataset.swipeId === String(taskId)) ?? null;
}

async function reloadWithRowMotion(container, taskId, { holdUntil = 0 } = {}) {
  if (!container) return;
  await fetchTasks();
  const row = state.viewMode === 'list' ? taskRowEl(container, taskId) : null;
  const staysInView = filteredTasks().some((task) => String(task.id) === String(taskId));
  if (row && row.isConnected && !staysInView) {
    const wait = holdUntil - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const group = row.closest('.task-group');
    const lastInGroup = group && group.querySelectorAll('.swipe-row').length === 1;
    previewGroupCounts(container);
    await collapseOut(lastInGroup ? group : row);
    if (patchRowRemoval(container, taskId)) return;
  }
  renderTaskList(container);
  if (!row && staysInView && state.viewMode === 'list') expandIn(taskRowEl(container, taskId));
}

/**
 * DER ZAEHLER WECHSELT MIT DER ZEILE (Critique R21, D3). Er zog erst nach dem
 * Austritt nach (patchRowRemoval) - gemessen ~900ms nach dem Haken, 400ms
 * nachdem die Zeile zu gehen begann. Der neue Bestand steht schon vor dem
 * Austritt fest (reloadWithRowMotion laedt vorher); die Zaehler nehmen ihn im
 * selben Frame an, in dem die Zeile ausblendet. Eine Gruppe, die mit ihrer
 * letzten Zeile geht, behaelt ihre Zahl, bis sie weg ist.
 */
function previewGroupCounts(container) {
  const listEl = container?.querySelector?.('#task-list');
  if (!listEl || state.viewMode !== 'list') return;
  const counts = new Map(groupBy(filteredTasks(), state.groupMode).map((g) => [String(g.id), g.tasks.length]));
  for (const el of listEl.querySelectorAll(':scope > .task-group')) {
    const n = counts.get(el.dataset.groupId);
    const count = el.querySelector(':scope > .list-group__title > .list-group__count');
    if (n == null || !count || count.textContent === String(n)) continue;
    count.textContent = String(n);
  }
}

/**
 * EINE ZEILE GEHT, DIE LISTE BLEIBT (R20, Re-Critique 2026-10-17 a6 P2). Nach
 * dem Abhaken zeichnete die Liste alle Zeilen neu - bei 200 Aufgaben ein
 * Frame von 497 ms (4x CPU), plus die Toast-Messung auf frischem Layout.
 * Ist nach dem Neuladen alles andere unveraendert (dieselben Gruppen in
 * derselben Folge, in jeder Gruppe dieselben Zeilen in derselben Folge,
 * dieselben Ruecksetz-Knoepfe), faellt nur die Zeile - bzw. ihre letzte
 * Gruppe - aus dem Baum, und die Zaehler ziehen nach. Sonst (Sortierung
 * geaendert, Gruppe gewechselt, eine Serie bringt ihre naechste Instanz)
 * zeichnet die Liste wie bisher neu.
 * @returns {boolean} ob gepatcht wurde
 */
function patchRowRemoval(container, taskId) {
  const listEl = container?.querySelector?.('#task-list');
  const row = taskRowEl(container, taskId);
  if (!listEl || !row || state.viewMode !== 'list' || state.loadError) return false;
  const id = String(taskId);
  const rowGroup = row.closest('.task-group');
  const goneGroup = rowGroup && [...rowGroup.querySelectorAll('.swipe-row')].every((r) => r === row || r.contains(row) || row.contains(r));
  const domGroups = [...listEl.querySelectorAll(':scope > .task-group')].filter((g) => !(goneGroup && g === rowGroup));
  const groups = groupBy(filteredTasks(), state.groupMode);
  if (!groups.length || domGroups.length !== groups.length) return false;
  const now = taskSortNow();
  const compare = state.groupMode === 'category' ? sortTasksManual : sortTasks;
  const reorderable = canReorderTasks(state.groupMode);
  for (let i = 0; i < groups.length; i += 1) {
    const g = groups[i];
    const el = domGroups[i];
    if (el.dataset.groupId !== String(g.id)) return false;
    const expected = isGroupCollapsed(state.groupMode, g.id)
      ? []
      : [...g.tasks].sort((a, b) => compare(a, b, now)).map((task) => String(task.id));
    const shown = [...el.querySelectorAll('.swipe-row')].map((r) => r.dataset.swipeId).filter((x) => x !== id);
    if (shown.join(',') !== expected.join(',')) return false;
    const wantsReset = reorderable && g.tasks.some((task) => task.sort_order != null);
    if (Boolean(el.querySelector('[data-group-reset]')) !== wantsReset) return false;
  }
  const orderBefore = mdRowIds(listEl);
  (goneGroup ? rowGroup : row).remove();
  domGroups.forEach((el, i) => {
    const count = el.querySelector(':scope > .list-group__title > .list-group__count');
    if (count) count.textContent = String(groups[i].tasks.length);
  });
  syncPaneAfterRender(listEl, orderBefore);
  updateBulkActionsBar(container);
  return true;
}

/**
 * DIE NEUE AUFGABE KOMMT AN (Critique R17). Nach dem Anlegen zeichnete die
 * Liste hart neu: die Zeile stand irgendwo zwischen den anderen - bei einer
 * langen Liste unter dem Falz, in einer zugeklappten Gruppe gar nicht - und
 * rechts blieb die vorher gewaehlte Aufgabe stehen. Man sah einen Toast und
 * suchte. Jetzt: die Gruppe der neuen Aufgabe geht auf, ihre Zeile zieht mit
 * der Listenbewegung ein (`expandIn`, wie nach einem Statuswechsel), rollt ins
 * Bild und ist in der Spaltenform ausgewaehlt - die Detailspalte zeigt, was
 * man gerade angelegt hat.
 *
 * Nichts davon, wenn die Aufgabe die Ansicht nicht erreicht (ein Filter
 * schliesst sie aus, das Brett statt der Liste, eine fremde Seite ohne
 * Container): dann bleibt es beim Toast.
 *
 * @returns {boolean} ob die Zeile in der Liste steht
 */
function revealCreatedTask(container, taskId) {
  if (!container || taskId == null || state.viewMode !== 'list') return false;
  const task = filteredTasks().find((entry) => String(entry.id) === String(taskId));
  if (!task) return false;
  let row = taskRowEl(container, taskId);
  if (!row) {
    // Die Gruppe ist eingeklappt: die Aufgabe, die man eben angelegt hat, ist
    // ein Grund, sie zu oeffnen (und der Zustand bleibt, wie beim Tipp auf den Kopf).
    const group = groupBy([task], state.groupMode)[0];
    if (!group || !isGroupCollapsed(state.groupMode, group.id)) return false;
    toggleGroup(state.groupMode, group.id);
    renderTaskList(container);
    row = taskRowEl(container, taskId);
    if (!row) return false;
  }
  // ERST ins Bild, dann einziehen: die Zeile hat jetzt ihre volle Hoehe. Nach
  // dem Start von expandIn ist sie 0px hoch, und `nearest` holte nur ihre
  // Oberkante an den Rand - der Rest zoege unter dem Falz auf.
  row.scrollIntoView?.({ block: 'nearest' });
  expandIn(row);
  // Wie ein Klick auf die Zeile: ein Eintrag in der History, Zurueck fuehrt
  // zur vorher gewaehlten Aufgabe.
  if (taskMd?.isSplit()) taskMd.select(String(taskId), { history: 'push' });
  return true;
}

/**
 * Vergebene Tags nachladen (#586). Nur nach dem Speichern nötig, nicht bei jedem
 * Filterwechsel - die Liste ändert sich ausschließlich durch Bearbeiten.
 * Scheitert der Aufruf, bleibt die alte Liste stehen: veraltete Vorschläge sind
 * harmloser als eine plötzlich verschwundene Filtergruppe.
 */
async function refreshTags() {
  try {
    const { data, fromCache } = await api.getWithSource('/tasks/tags');
    state.allTags = data.data ?? [];
    // NUR die Tags: ueber Kategorien und Mitglieder sagt dieser Rundlauf
    // nichts, ihr Zustand bleibt, wie er war.
    state.metaStale.tags = fromCache === true;
  } catch {
    // Alte Liste behalten - aber sie ist ab jetzt nicht mehr nachweislich
    // frisch, und `getRecentFilters` darf nicht mehr dagegen beschneiden.
    state.metaStale.tags = true;
  }
}

/**
 * @param {number|string} id
 * @param {string} currentStatus
 * @param {number|null} [doneByUserId] wer es erledigt hat (#1205). Nur beim
 *        Uebergang nach „erledigt" sinnvoll; der Server verwirft die Angabe an
 *        jedem anderen Wechsel still, damit eine Sammelaktion nicht an einem
 *        mitgeschickten Feld scheitert.
 * @returns {Promise<object>} die Antwort des Servers. Sie traegt bei einer
 *        erledigten Serie `next_due_date` (#1603) - wer abhakt, reicht sie an
 *        die Quittung weiter (`seriesDoneText`).
 */
async function toggleTaskStatus(id, currentStatus, doneByUserId = null) {
  const next = currentStatus === 'done' ? 'open' : 'done';
  return api.patch(`/tasks/${id}/status`, doneByUserId == null
    ? { status: next }
    : { status: next, done_by_user_id: doneByUserId });
}

/**
 * Die Quittung nach Haken oder Wisch in der Liste - EINE fuer beide Gesten.
 *
 * Derselbe Rueckweg an beiden: die Geste hatte zwei Endpunkte mit zwei
 * Antworten, der Wisch bot Undo an, der Tipp - die haeufigere Bedienung - liess
 * den Eintrag kommentarlos aus dem gefilterten Bild verschwinden.
 *
 * BEI EINER SERIE NENNT SIE DAS NAECHSTE MAL (#1603): dort verschwindet nichts,
 * die Folgeinstanz steht nach dem Neuladen an derselben Stelle, und „Als
 * erledigt markiert." neben einer offenen Zeile las sich wie ein Fehler.
 *
 * Die Schluessel heissen weiter `swiped*`: ihr TEXT ist gestenneutral ("Als
 * erledigt markiert."), nur der Name nennt die Wischgeste. Ein Rename kostet
 * jede Locale-Datei fuer eine Namensschuld, die kein Nutzer sieht - vermerkt
 * statt bezahlt.
 *
 * DIE QUITTUNG KOMMT MIT DEM TIPP (Critique R24, G0-Shell-P1-2). Sie stand
 * hinter `await toggleTaskStatus` UND `await reloadWithRowMotion` - 700 bis
 * 1500 ms nach dem Haken, und wer in der Zeit das Modul wechselte, las sie im
 * Kalender. Das Ergebnis eines Hakens steht fest (DESIGN.md "Eine Geste, deren
 * Ergebnis feststeht, wartet nicht auf den Server"): Haken und Wisch reichen
 * die LAUFENDE Anfrage herein, die Quittung steht sofort, "Rueckgaengig"
 * wartet auf die Anfrage (offerUndo `pending`). Die naechste Faelligkeit einer
 * Serie kennt erst die Antwort - sie traegt den Satz nach, statt einen zweiten
 * Toast zu zeigen. Eine schon fertige Antwort (Tests, Personenwahl) gilt
 * sofort.
 *
 * @param {HTMLElement|null} container
 * @param {number|string} taskId
 * @param {string} nextStatus der Status NACH dem Wechsel
 * @param {object|Promise<object>} answer die Antwort von `toggleTaskStatus` oder die laufende Anfrage
 */
function acknowledgeStatusToggle(container, taskId, nextStatus, answer, before = null) {
  const pending = typeof answer?.then === 'function' ? answer : null;
  const response = pending ? null : answer;
  // DIE QUITTUNG NENNT DIE AUFGABE AUCH NACH DEM AUSTRITT (Critique R23, N1).
  // `before` ist der Stand von VOR dem Haken: nach `reloadWithRowMotion` steht
  // eine erledigte Aufgabe, die der Filter ausblendet, nicht mehr in
  // `state.tasks`, und der Satz fiel auf das titellose "Als erledigt markiert."
  // zurueck - R22-D17 griff genau dort nicht, wo die Zeile geht.
  const snap = before ?? taskSnapshot(taskId);
  const seriesText = seriesDoneText(response, { title: snap?.title });
  // ELTERNAUFGABE MIT OFFENEN TEILAUFGABEN (R23, D6): sie schloss still, die
  // offenen Teilaufgaben blieben unsichtbar zurueck. Der Toast sagt es und
  // bietet "Alle abhaken" an; zurueck geht es ueber den Haken der Zeile. Eine
  // Serie sagt stattdessen ihr naechstes Mal (wie bisher die Antwort).
  if (nextStatus === 'done' && snap?.openSubtaskIds.length && !seriesText && !snap.recurring) {
    const ids = snap.openSubtaskIds;
    offerUndo({
      message: t('tasks.doneSubtasksOpen', { title: snap.title, count: ids.length }),
      label: t('tasks.checkAllSubtasks'),
      pending,
      undo: async () => {
        for (const id of ids) await api.patch(`/tasks/${id}/status`, { status: 'done' });
        await reloadWithRowMotion(container, taskId);
        window.yuvomi.showToast(t('tasks.subtasksAllDone', { title: snap.title }), 'success');
      },
      onError: async (err) => {
        window.yuvomi.showToast(errorSentence(err), 'danger');
        await reloadIfTaskGone(err, container);
      },
    });
    return;
  }
  const receipt = offerUndo({
    message: seriesText ?? statusToggleSentence(taskId, nextStatus, snap?.title),
    pending,
    undo: async () => {
      await toggleTaskStatus(taskId, nextStatus);
      await reloadWithRowMotion(container, taskId);
    },
    onError: async (err) => {
      window.yuvomi.showToast(errorSentence(err), 'danger');
      await reloadIfTaskGone(err, container);
    },
  });
  if (pending && nextStatus === 'done') {
    pending.then((res) => {
      const text = seriesDoneText(res, { title: snap?.title });
      if (text) receipt?.update?.(text);
    }, () => {});
  }
}

/**
 * Was die Quittung von einer Aufgabe braucht, gelesen VOR dem Statuswechsel:
 * Titel und die offenen Teilaufgaben, die man sehen darf.
 * @returns {{ title: string, recurring: boolean, foreignSeries: boolean, openSubtaskIds: number[] } | null}
 */
function taskSnapshot(taskId) {
  const task = state.tasks.find((x) => String(x.id) === String(taskId));
  if (!task) return null;
  const subs = Array.isArray(task.subtasks) ? task.subtasks : [];
  return {
    title: task.title,
    recurring: Boolean(task.is_recurring),
    foreignSeries: repeatsElsewhere(task),
    openSubtaskIds: subs.filter((sub) => sub && sub.status !== 'done' && sub.id != null).map((sub) => sub.id),
  };
}

/**
 * DIE QUITTUNG NENNT DIE AUFGABE (R22 D17). „Als erledigt markiert." sagte
 * nicht, WAS - nach einem Wisch ist die Zeile weg, und wer zwei schnell
 * nacheinander abhakt, sieht zwei gleiche Saetze (der zweite ersetzt den
 * ersten, D18). Ohne Titel (weder vorher gemerkt noch im Zustand) bleibt der
 * alte Satz.
 */
function statusToggleSentence(taskId, nextStatus, knownTitle = null) {
  const title = knownTitle ?? state.tasks.find((x) => String(x.id) === String(taskId))?.title;
  if (title) return t(nextStatus === 'done' ? 'tasks.checkedDoneNamed' : 'tasks.checkedOpenNamed', { title });
  return t(nextStatus === 'done' ? 'tasks.swipedDoneToast' : 'tasks.swipedOpenToast');
}

/**
 * Der Satz, wenn ein Haken nicht ankam (Critique R21, D15): welche Aufgabe, in
 * welchem Stand sie nach dem Neuladen wieder steht, und dass es noch einmal
 * geht - statt "Ein Fehler ist aufgetreten.". Ein bekannter Fall (gesperrt,
 * geloescht, offline) behaelt seinen eigenen Satz (errorSentence).
 * @param {unknown} err
 * @param {number|string} taskId
 * @param {string} nextStatus der Status, der geschrieben werden sollte
 */
function toggleFailedSentence(err, taskId, nextStatus) {
  const title = state.tasks.find((x) => String(x.id) === String(taskId))?.title;
  if (!title) return errorSentence(err);
  return errorSentence(err, nextStatus === 'done' ? 'common.errorCheckRolledBack' : 'common.errorUncheckRolledBack', { name: title });
}

async function loadTaskForEdit(id) {
  const data = await api.get(`/tasks/${id}`);
  return data.data;
}

async function loadReminderForTask(taskId) {
  // Ohne JEDEN Kalenderzugriff antwortet `/reminders` mit 403, und das catch
  // unten macht daraus dasselbe null - nur eine Anfrage spaeter. Der Dialog
  // zeigt den Abschnitt in diesem Fall ohnehin nicht (siehe
  // renderReminderSection), also wird hier gar nicht erst gefragt.
  // `reminderAccess` steht weiter unten und ist als Funktionsdeklaration
  // gehoistet.
  if (reminderAccess() === 'none') return null;
  try {
    const data = await api.get(`/reminders?entity_type=task&entity_id=${taskId}`);
    return data.data;
  } catch {
    return null;
  }
}

/**
 * Der Zeitpunkt einer Erinnerung als lesbarer Text in der Anzeigezone.
 *
 * `remind_at` ist naiv-UTC ohne Zonen-Suffix und darf deshalb NICHT als String
 * weitergereicht werden - `zonedFields` laese ihn dann als Wanduhrzeit und
 * zeigte in einer gesetzten Haushaltszone die falsche Stunde an. Der Umweg
 * ueber `parseRemindAtAsUtc` macht daraus erst einen Zeitpunkt.
 */
function reminderWhenText(reminder) {
  if (!reminder?.remind_at) return '';
  const at = parseRemindAtAsUtc(reminder.remind_at);
  if (Number.isNaN(at.getTime())) return '';
  return `${dateText(at)} ${formatTime(at)} ${timeSuffix()}`.trimEnd();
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
function reminderAccess() {
  return navModuleAccess('calendar');
}

/**
 * DER DIALOG NENNT AUCH DEN ZUSTAND, DEN SEINE PRESETS NICHT ABBILDEN.
 *
 * Die Auswahl kennt nur Vorlaeufe, `remind_at` ist aber ein absoluter
 * Zeitpunkt. Wer die Faelligkeit VOR eine bestehende Erinnerung zieht, hat
 * keinen Vorlauf mehr, sondern einen Nachlauf - und den gab es in der Liste
 * nicht. Der Rueckfall lautete `offset_at_time`: der Dialog sagte „Zum
 * Startzeitpunkt", waehrend die Erinnerung Tage spaeter feuerte, und das
 * naechste Speichern rechnete aus dieser falschen Anzeige einen neuen
 * Zeitpunkt - die Erinnerung wanderte, ohne dass jemand sie angefasst hatte.
 *
 * Der Zustand bekommt deshalb einen eigenen Eintrag mit Warnton statt einer
 * Notluege. Er steht NUR in der Liste, wenn er gerade zutrifft (man waehlt ihn
 * nicht aus, man ist darin), bleibt danach aber im DOM, damit die Wahl
 * innerhalb des Dialogs umkehrbar ist: wer versehentlich einen Vorlauf
 * anklickt, findet den alten Zustand noch vor.
 *
 * Der gespeicherte Zeitpunkt reist im versteckten Feld mit, weil das Speichern
 * ihn braucht - es rechnet fuer diesen Eintrag NICHT, sondern reicht ihn durch.
 */
function renderReminderSection(task = null, reminder = null) {
  const access = reminderAccess();
  // GESPERRT WIRD NUR, WO ES ZUSTAND GIBT. `none` hat keinen (das Lesen
  // antwortet mit 403), aber `read` ohne Erinnerung genauso wenig: ein
  // gesperrter leerer Schalter ist keine Auskunft, sondern eine Tuer, die nie
  // aufgeht - im Anlege-Dialog, wo es die Aufgabe noch gar nicht gibt, und
  // ebenso an einer Aufgabe, an der nie eine Erinnerung hing. Beide Faelle
  // messbar in test:module-readonly-ui, beide waren in der ersten Fassung
  // dieses Riegels da (Review-Runde 1).
  if (access === 'none' || (access === 'read' && !reminder)) return '';
  // Ein gesperrter Abschnitt zeigt weiter, WAS eingestellt ist, und nimmt
  // nichts an: `disabled` an jedem Bedienelement. Der Riegel im Formular
  // (handleFormSubmit) haengt nicht daran - `checked` liesse sich auch an einem
  // disabled-Kaestchen ablesen -, er fragt reminderAccess() selbst.
  //
  // `disabled` nimmt die Felder auch aus der TAB-ORDNUNG - der gespeicherte
  // Wert ist dann sichtbar, aber per Tastatur nicht erreichbar. Fuer Knoepfe
  // kennt das Haus dafuer `aria-disabled` (layout.css `.btn[aria-disabled]`);
  // ein Kontrollkaestchen kann kein `readonly` tragen, ein `aria-disabled`-
  // Kaestchen bliebe also bedienbar und muesste im Skript zurueckgesetzt
  // werden. Das ist der Tausch, den diese Stelle bewusst macht.
  //
  // Die Hinweiszeile traegt `.task-field-hint` aus tasks.css und KEINE eigene
  // Klasse: derselbe Satz in derselben Rolle darf nicht dreimal verschieden
  // aussehen. (Der Kalender-Dialog hatte dafuer `.cal-field-hint`; seit
  // `.form-hint` global in layout.css steht, nimmt er diese.) Tragfaehig ist
  // das, weil BEIDE Wege in dieses Markup
  // tasks.css mitbringen - die Route /tasks laedt es als Seiten-Blatt, und
  // `openTaskById()` (Dashboard, Kalender) awaitet vorher `ensureTaskStyles()`.
  const locked = access === 'read';
  const off = locked ? ' disabled' : '';
  // `off` haengt auch am versteckten Transportfeld weiter unten, obwohl das
  // nichts annimmt. Der Riegel aus #1253 prueft die REGEL („jedes Feld des
  // Abschnitts"), nicht eine gepflegte Aufzaehlung - und genau deshalb hat er
  // das neu dazugekommene Feld gefunden. Ihn dafuer aufzuweichen hiesse, ihn
  // fuer das naechste Feld blind zu machen. Folgenlos ist es ohnehin: `.value`
  // laesst sich auch gesperrt lesen, und ohne Schreibrecht wird die Erinnerung
  // gar nicht erst gespeichert.
  // Die Faelligkeit, MIT DER dieser Dialog geoeffnet wurde, fuers Speichern -
  // dort entscheidet sie darueber, ob dieser Nutzer gerade ein Datum WEGRAEUMT
  // oder ob die Aufgabe schon ohne eines kam (Review-Runde 3). Sie reist am
  // Abschnitt mit, weil es ihn genau dann gibt, wenn eine gesperrte Erinnerung
  // haengt - kein zusaetzlicher Modulzustand, der neben dem Dialog altern
  // koennte.
  const lockedDue = locked ? ` data-locked-due="${esc(task?.due_date ?? '')}"` : '';
  const hasReminder = !!reminder;
  const resolved = resolveReminderPreset(task, reminder);
  const showCustom = hasReminder && resolved.preset === 'offset_custom';
  const afterDue = hasReminder && resolved.preset === 'offset_after_due';
  const whenText = afterDue ? reminderWhenText(reminder) : '';

  return `
    <div class="reminder-section"${lockedDue}>
      <div class="reminder-section__header">
        ${formSwitchRowHtml({ label: t('reminders.enableLabel'), checked: hasReminder, disabled: Boolean(off), attrs: { id: 'reminder-toggle' } })}
      </div>
      ${locked ? `<p class="task-field-hint">${t('reminders.readOnlyNotice')}</p>` : ''}
      <div id="reminder-fields" class="reminder-fields" ${hasReminder ? '' : 'style="display:none"'}>
        <div class="form-group">
          <label class="label" for="reminder-offset">${t('reminders.offsetLabel')}</label>
          <select class="input" id="reminder-offset"${off}>
            <option value="offset_none">${t('reminders.offsetNone')}</option>
            ${afterDue ? `<option value="offset_after_due" selected>${t('reminders.offsetAfterDue')}</option>` : ''}
            <option value="offset_at_time" ${resolved.preset === 'offset_at_time' ? 'selected' : ''}>${t('reminders.offsetAtTime')}</option>
            <option value="offset_15m" ${resolved.preset === 'offset_15m' ? 'selected' : ''}>${t('reminders.offset15min')}</option>
            <option value="offset_1h" ${resolved.preset === 'offset_1h' ? 'selected' : ''}>${t('reminders.offset1hour')}</option>
            <option value="offset_1d" ${resolved.preset === 'offset_1d' ? 'selected' : ''}>${t('reminders.offset1day')}</option>
            <option value="offset_2d" ${resolved.preset === 'offset_2d' ? 'selected' : ''}>${t('reminders.offset2days')}</option>
            <option value="offset_1w" ${resolved.preset === 'offset_1w' ? 'selected' : ''}>${t('reminders.offset1week')}</option>
            <option value="offset_2w" ${resolved.preset === 'offset_2w' ? 'selected' : ''}>${t('reminders.offset2weeks')}</option>
            <option value="offset_custom" ${resolved.preset === 'offset_custom' ? 'selected' : ''}>${t('reminders.offsetCustom')}</option>
          </select>
          <p class="task-field-hint field-hint--warn" id="reminder-after-due-warning" role="status" ${afterDue ? '' : 'hidden'}><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('reminders.afterDueHint', { when: esc(whenText) })}</span></p>
          <input type="hidden" id="reminder-stored-at" value="${esc(reminder?.remind_at ?? '')}"${off}>
        </div>
        <div class="modal-grid modal-grid--2" id="reminder-custom-fields" style="${showCustom ? '' : 'display:none'};margin-top:var(--space-3)">
          <div class="form-group">
            <label class="label" for="reminder-custom-amount">${t('reminders.customAmountLabel')}</label>
            <input class="input" type="number" min="1" step="1" id="reminder-custom-amount" value="${resolved.amount}"${off}>
          </div>
          <div class="form-group">
            <label class="label" for="reminder-custom-unit">${t('reminders.customUnitLabel')}</label>
            <select class="input" id="reminder-custom-unit"${off}>
              <option value="minutes" ${resolved.unit === 'minutes' ? 'selected' : ''}>${t('reminders.customMinutes')}</option>
              <option value="hours" ${resolved.unit === 'hours' ? 'selected' : ''}>${t('reminders.customHours')}</option>
              <option value="days" ${resolved.unit === 'days' ? 'selected' : ''}>${t('reminders.customDays')}</option>
              <option value="weeks" ${resolved.unit === 'weeks' ? 'selected' : ''}>${t('reminders.customWeeks')}</option>
            </select>
          </div>
        </div>
      </div>
    </div>`;
}

/**
 * Das Preset, das die Auswahl nach einer Aenderung der Faelligkeit zeigen muss.
 *
 * DER ZUSTAND KANN SICH IM DIALOG HEILEN, und dann darf die Beschriftung nicht
 * stehenbleiben. „Nach der Faelligkeit" ist keine Eigenschaft der Erinnerung,
 * sondern das VERHAELTNIS zweier Zeitpunkte - schiebt jemand die Faelligkeit
 * nach hinten (der naheliegende Weg, das Problem zu beheben), liegt die
 * Erinnerung wieder davor, und der Dialog behauptete sonst weiter einen
 * Nachlauf. Das waere derselbe Fehler, den dieser Abschnitt beseitigen soll,
 * nur in die andere Richtung.
 *
 * Neu aufgeloest wird NUR, solange die Auswahl noch auf `offset_after_due`
 * steht. Wer selbst einen Vorlauf gewaehlt hat, hat entschieden; ihm die Wahl
 * beim naechsten Tastendruck im Datumsfeld umzustellen, waere Bevormundung.
 *
 * ES IST DIE GANZE AUFLOESUNG, NICHT NUR DAS PRESET. Ein geheilter Zustand
 * landet fast immer auf `offset_custom` - ein Datum ohne Uhrzeit faellt auf
 * 23:59:59, und der Abstand dorthin trifft selten einen runden Vorlauf. Nur die
 * Auswahl umzustellen, hiesse die Felder darunter auf ihrem Render-Stand stehen
 * zu lassen: die Auswahl saegte „Benutzerdefiniert", darunter staenden 1 Tag,
 * und das Speichern verschoebe die Erinnerung doch - derselbe Schaden, in einem
 * neuen Gewand. Das Heilen macht deshalb genau das, was das Oeffnen tut.
 *
 * @param {string} currentValue aktueller Wert der Auswahl
 * @returns {{preset: string, amount: string, unit: string}|null} die neue
 *          Auffuellung, oder null wenn nichts umzustellen ist
 */
function afterDueResolution(currentValue, { dueDate = '', dueTime = null, storedRemindAt = null } = {}) {
  if (currentValue !== 'offset_after_due') return null;
  if (!dueDate || !storedRemindAt) return null;
  const resolved = resolveReminderPreset(
    { due_date: dueDate, due_time: dueTime },
    { remind_at: storedRemindAt },
  );
  return resolved.preset === 'offset_after_due' ? null : resolved;
}

/**
 * Der Zeitpunkt, den der ausgefuellte Erinnerungs-Abschnitt ergibt.
 *
 * DIE NAHT ZWISCHEN MARKUP UND SPEICHERN, und sie steht bewusst als eigene
 * Funktion da: welche Felder `renderReminderSection` schreibt und welche das
 * Speichern liest, war vorher nur im Quelltext behauptet und an keiner Stelle
 * messbar. Ein Test kann hier das ECHTE Markup vorne hineingeben und den
 * Zeitpunkt hinten herausnehmen.
 *
 * Gerechnet wird in `remindAtFromPreset` - hier steht nur, was hineingeht. Der
 * Zustand „liegt nach der Faelligkeit" hat keinen Vorlauf, aus dem sich etwas
 * rechnen liesse; er reicht den gespeicherten Zeitpunkt durch und laesst die
 * Erinnerung damit stehen, wo sie steht.
 *
 * @returns {string|null} naiv-UTC `remind_at`, oder null bei „keine" bzw. einer
 *          unbrauchbaren Eingabe
 */
function reminderRemindAtFromForm(form, { dueDate, dueTime = null } = {}) {
  const preset = form.querySelector('#reminder-offset')?.value || 'offset_none';
  if (preset === 'offset_none') return null;
  return remindAtFromPreset(preset, {
    dueDate,
    dueTime,
    amount: form.querySelector('#reminder-custom-amount')?.value,
    unit: form.querySelector('#reminder-custom-unit')?.value || 'days',
    storedRemindAt: form.querySelector('#reminder-stored-at')?.value || null,
  });
}

// --------------------------------------------------------
// Modal-Verwaltung (delegiert an Shared Modal-System)
// --------------------------------------------------------

// Zwei Hinweise an der Sichtbarkeit, beide warnen nur und aendern nichts
// (dieselbe Regel wie im Termin-Dialog, pages/calendar.js):
// - „Nur Zugewiesene" ohne Person: dann sieht faktisch nur der Ersteller den
//   Eintrag (#474 Guard).
// - „Nur ich" mit mindestens einer anderen Person als dem Ersteller: die Zugewiesenen sehen den Eintrag
//   nicht. Die Kombination bleibt erlaubt und die
//   Zuweisung stehen - Bestandsdaten und API-Clients fuehren sie.
function wireVisibilityWarning(panel, selectSel, msName, warnSel, privateWarnSel, creatorId = null, poolMsName = null) {
  const select = panel.querySelector(selectSel);
  const warn   = panel.querySelector(warnSel);
  if (!select || !warn) return;
  const privateWarn = privateWarnSel ? panel.querySelector(privateWarnSel) : null;
  const ms = panel.querySelector(`.user-ms[data-ms-name="${msName}"]`);
  // #1763: eine Rotation rotiert die naechste Instanz an ein Pool-Mitglied -
  // bliebe die Warnung an den aktuellen Zustaendigen haengen, warnte sie still
  // am Fall vorbei: ein privater Plan, der an jemanden rotiert, der ihn nicht
  // sehen kann, ist der genaue Fehlerfall. Der Pool zaehlt bei der
  // Privat-Warnung mit; die Zuordnungs-Warnung bleibt pro Instanz (sie meint
  // die aktuellen Zustaendigen).
  const poolMs = poolMsName ? panel.querySelector(`.user-ms[data-ms-name="${poolMsName}"]`) : null;
  const update = () => {
    const ids = getSelectedUserIds(panel, msName).map(Number);
    warn.hidden = !(select.value === 'assignees' && ids.length === 0);
    // Wer den Eintrag angelegt hat, sieht ihn auch als „Nur ich": gezaehlt
    // werden nur die anderen. Massgeblich ist `created_by` des Eintrags, nicht
    // wer ihn gerade bearbeitet; ein neuer gehoert dem angemeldeten Konto.
    const seen = poolMsName ? [...ids, ...getSelectedUserIds(panel, poolMsName).map(Number)] : ids;
    const others = creatorId == null ? seen : seen.filter((id) => id !== Number(creatorId));
    if (privateWarn) privateWarn.hidden = !(select.value === 'private' && others.length > 0);
    // Die Sichtbarkeit steht unter „Weitere Einstellungen", die Personen
    // darueber: aufklappen, nie zuklappen.
    const shown = [warn, privateWarn].find((el) => el && !el.hidden);
    shown?.closest('details')?.setAttribute('open', '');
  };
  select.addEventListener('change', update);
  ms?.addEventListener('click', () => setTimeout(update, 0));
  poolMs?.addEventListener('click', () => setTimeout(update, 0));
  update();
}

/**
 * Wann kommt die Erinnerung, wenn die Uhrzeit geht? (#2705, Frage 3)
 *
 * Ohne Uhrzeit gilt das Tagesende (23:59:59), und die Erinnerung behaelt ihren
 * Vorlauf: aus „1 Stunde vor 18:00" wird 22:59. Das war richtig gerechnet, aber
 * still - wer nur die Uhrzeit leerte, merkte nicht, dass die Erinnerung in die
 * Nacht rutscht. Der Hinweis am Uhrzeit-Feld nennt den neuen Zeitpunkt, mit
 * derselben Rechnung, die auch speichert (`reminderRemindAtFromForm`), kein
 * zweiter Rechenweg.
 *
 * Er antwortet auf den UEBERGANG: nur wenn die Aufgabe beim Oeffnen eine
 * Uhrzeit hatte, die jetzt leer ist, ein Datum bleibt und die Erinnerung an
 * und bedienbar ist. Eine Aufgabe, die nie eine Uhrzeit hatte, bekommt keinen
 * Hinweis aufs Tagesende, das sie immer schon hatte.
 *
 * @param {{querySelector: (selector: string) => any}} panel
 */
function wireReminderArrival(panel) {
  const time = panel.querySelector('#task-due-time');
  const date = panel.querySelector('#task-due-date');
  const hint = panel.querySelector('#task-due-time-reminder');
  if (!time || !date || !hint) return;
  const hadTime = !!time.value;
  const toggle = panel.querySelector('#reminder-toggle');
  const sync = () => {
    hint.hidden = true;
    if (!hadTime || time.value || !toggle?.checked || toggle.disabled) return;
    const dueDate = parseDateInput(date.value || '');
    if (!dueDate) return;
    const when = reminderWhenText({ remind_at: reminderRemindAtFromForm(panel, /** @type {any} */ ({ dueDate, dueTime: null })) });
    if (!when) return;
    hint.textContent = t('tasks.reminderArrivesAt', { when });
    hint.hidden = false;
  };
  for (const sel of ['#task-due-date', '#task-due-time', '#reminder-offset', '#reminder-custom-amount', '#reminder-custom-unit']) {
    const field = panel.querySelector(sel);
    field?.addEventListener('input', sync);
    field?.addEventListener('change', sync);
  }
  toggle?.addEventListener('change', sync);
  sync();
}

/**
 * „Faelligkeit entfernen" unter Datum und Uhrzeit.
 *
 * EINE AKTION STATT DREIER. Wer eine Aufgabe ohne Faelligkeit haben wollte,
 * leerte Datum und Uhrzeit einzeln (von Hand oder je ueber das Kalender- bzw.
 * Uhr-Symbol und „Loeschen") - und hing eine Erinnerung daran, verweigerte das
 * Speichern danach mit einer Meldung ganz unten im Dialog, die man erst nach
 * dem Scrollen sah. Der Knopf leert beide Felder in einem Zug; was ohne
 * Faelligkeit nicht stehen kann, geht mit: der Countdown ueber seinen eigenen
 * Riegel (`wireCountdownGate` hoert auf dieselben Ereignisse), die Erinnerung
 * ueber ihren Schalter.
 *
 * Er steht nur da, wenn es etwas zu entfernen gibt, und gar nicht, wenn eine
 * gesperrte Erinnerung an der Aufgabe haengt (`calendar: read`): dort verweigert
 * das Speichern genau diesen Uebergang (`tasks.reminderLockedNeedsDueDate`),
 * und ein Knopf, der in diese Meldung fuehrt, waere eine Falle.
 *
 * @param {any} [task]
 * @param {object|null} [reminder]
 * @returns {string}
 */
function renderDueClear(task = null, reminder = null) {
  if (reminder && reminderAccess() === 'read') return '';
  const hasDue = !!(task?.due_date || task?.due_time);
  return `
      <div class="task-due-clear" id="task-due-clear-row"${hasDue ? '' : ' hidden'}>
        <button type="button" class="btn btn--ghost btn--sm task-due-clear__btn" id="task-due-clear"${hasDue ? '' : ' hidden'}>
          <i data-lucide="calendar-x" class="icon-sm" aria-hidden="true"></i>${t('tasks.clearDue')}
        </button>
        <p class="task-field-hint field-hint--warn" id="task-due-clear-hint" role="status" hidden><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('tasks.clearDueReminderHint')}</span></p>
      </div>`;
}

/**
 * Verdrahtet „Faelligkeit entfernen" (renderDueClear).
 *
 * DER HINWEIS ANTWORTET AUF DEN KLICK, nicht auf den Zustand: er steht da, wenn
 * dieser Knopf eine GESPEICHERTE Erinnerung abgeschaltet hat - nur dann wird
 * beim Speichern etwas geloescht, das es vorher gab. Schaltet jemand die
 * Erinnerung wieder ein, geht er weg (das Speichern verlangt dann ein Datum, und
 * diese Meldung steht am Datumsfeld).
 *
 * Der Fokus geht danach ins Datumsfeld: der Knopf verschwindet unter ihm, und
 * wer die Faelligkeit nur neu setzen wollte, tippt dort weiter.
 *
 * @param {{querySelector: (selector: string) => any}} panel
 */
function wireDueClear(panel) {
  const row = panel.querySelector('#task-due-clear-row');
  const btn = panel.querySelector('#task-due-clear');
  const hint = panel.querySelector('#task-due-clear-hint');
  const date = panel.querySelector('#task-due-date');
  const time = panel.querySelector('#task-due-time');
  if (!row || !btn || !date || !time) return;
  const toggle = panel.querySelector('#reminder-toggle');
  const storedReminder = !!panel.querySelector('#reminder-stored-at')?.value;
  let switchedOff = false;
  const sync = () => {
    btn.hidden = !(date.value || time.value);
    if (hint) hint.hidden = !(switchedOff && toggle && !toggle.checked);
    row.hidden = btn.hidden && (!hint || hint.hidden);
  };
  btn.addEventListener('click', () => {
    for (const field of [date, time]) {
      field.value = '';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (toggle && !toggle.disabled && toggle.checked) {
      toggle.checked = false;
      toggle.dispatchEvent(new Event('change', { bubbles: true }));
      switchedOff = storedReminder;
    }
    sync();
    (date.querySelector?.('input') ?? date).focus?.();
  });
  for (const field of [date, time]) {
    field.addEventListener('input', sync);
    field.addEventListener('change', sync);
  }
  toggle?.addEventListener('change', sync);
  sync();
}

/**
 * Der Countdown-Schalter haengt an der Faelligkeit (#647).
 *
 * GESPERRT UND NICHT NUR BESCHRIFTET. Die Hilfszeile sagte „Braucht ein
 * Faelligkeitsdatum" und der Schalter liess sich trotzdem setzen: gespeichert
 * wurde `countdown: 1` bei `due_date: null`, der Toast meldete Erfolg, und der
 * Eintrag erschien nie auf der Uebersicht. Ein Hinweis erklaert einen Fehler,
 * er verhindert ihn nicht.
 *
 * Der Haken wird beim Sperren MITGENOMMEN, nicht stehengelassen: ein
 * abgehakter, grauer Schalter behauptet einen Zustand, den der Server nicht
 * kennt. Wer die Faelligkeit wieder setzt, findet ihn aus - das ist ehrlicher
 * als ein Haken, der zurueckkommt, ohne dass jemand ihn gesetzt hat.
 *
 * `yuvomi-datepicker` meldet seine Aenderung als `change` am eigenen Element;
 * `input` kommt aus dem inneren Feld beim Tippen. Beide anhoeren, sonst haengt
 * der Schalter je nach Bedienweg (Kalenderblatt vs. Tastatur) hinterher.
 */
function wireCountdownGate(panel) {
  const toggle = panel.querySelector('#task-countdown');
  const due    = panel.querySelector('#task-due-date');
  const warn   = panel.querySelector('#task-countdown-warning');
  if (!toggle || !due) return;
  // DIE WARNUNG ANTWORTET AUF EINEN VERSUCH, sie kuendigt keinen an (Critique
  // 2026-09-26): sie stand orange auf jedem frischen Formular, bevor jemand
  // irgendetwas eingegeben hatte - eine Fehlermeldung ohne Fehler. Sie
  // erscheint jetzt, wenn jemand den gesperrten Schalter antippt, oder wenn
  // das Entfernen der Faelligkeit einen gesetzten Haken mitnimmt; beides ist
  // ein Moment, in dem jemand wissen will, warum. Der gesperrte Schalter
  // selbst und die Hilfszeile darunter bleiben die stille Auskunft.
  let asked = false;
  const update = () => {
    const hasDue = !!parseDateInput(due.value || '');
    if (!hasDue && toggle.checked) {
      toggle.checked = false;
      asked = true;
    }
    toggle.disabled = !hasDue;
    if (warn) warn.hidden = hasDue || !asked;
  };
  // Ein gesperrtes Feld meldet keinen Klick, sein Label schon - der Tipp auf
  // Bahn oder Text landet dort.
  toggle.closest?.('label')?.addEventListener('click', () => {
    if (!toggle.disabled) return;
    asked = true;
    update();
  });
  due.addEventListener('change', update);
  due.addEventListener('input', update);
  update();
}

/**
 * Haelt Auswahl und Warnton am ZUSTAND, nicht am Ladezeitpunkt.
 *
 * Zwei Wege fuehren hierher: wer die Auswahl verlaesst, hat das Problem
 * entschieden und soll den Warnton nicht mehr sehen (wer zurueckgeht, wieder);
 * und wer die Faelligkeit verschiebt, aendert das Verhaeltnis, aus dem der
 * Zustand ueberhaupt entsteht. Beide enden in derselben Regel, damit sie nicht
 * auseinanderlaufen koennen.
 */
function syncReminderAfterDue(panel) {
  const offset = panel.querySelector('#reminder-offset');
  const warn   = panel.querySelector('#reminder-after-due-warning');
  if (!offset) return;
  // EIN GESPERRTER ABSCHNITT WIRD AUCH HIER NICHT ANGEFASST. Das
  // Faelligkeitsdatum gehoert dem Aufgaben-Modul und ist mit `calendar: read`
  // bedienbar, die Erinnerung daneben nicht - ein Feld, das sich unter der Hand
  // aendert, obwohl es gesperrt ist, behauptete einen gespeicherten Zustand,
  // den es nicht gibt (das Speichern fasst die Erinnerung ohne Schreibrecht
  // gar nicht an). Gelesen wird der Riegel, den `renderReminderSection` schon
  // gesetzt hat, statt die Rechtefrage ein zweites Mal zu stellen.
  if (offset.disabled) return;
  const next = afterDueResolution(offset.value, {
    dueDate: parseDateInput(panel.querySelector('#task-due-date')?.value || ''),
    dueTime: parseTimeInput(panel.querySelector('#task-due-time')?.value || '') || null,
    storedRemindAt: panel.querySelector('#reminder-stored-at')?.value || null,
  });
  // Nur schreiben, wenn die Auswahl den Eintrag auch fuehrt - sonst faende der
  // Browser ihn nicht und setzte die Auswahl stillschweigend auf den ersten:
  // aus „1 Tag vorher" wuerde „Keine", und das Speichern loeschte die
  // Erinnerung.
  if (next && [...offset.options].some((o) => o.value === next.preset)) {
    offset.value = next.preset;
    const amount = panel.querySelector('#reminder-custom-amount');
    const unit   = panel.querySelector('#reminder-custom-unit');
    const custom = panel.querySelector('#reminder-custom-fields');
    if (amount) amount.value = next.amount;
    if (unit) unit.value = next.unit;
    // Ein programmatisch gesetzter Wert loest KEIN `change` aus, der Listener
    // daneben blendet die Felder also nicht ein. Hier steht es deshalb selbst.
    if (custom) custom.style.display = next.preset === 'offset_custom' ? '' : 'none';
  }
  if (warn) warn.hidden = offset.value !== 'offset_after_due';
}

/**
 * Die Faelligkeit aendert das Verhaeltnis, aus dem „nach der Faelligkeit"
 * entsteht - beide Felder werden gehoert, `change` wie `input`, aus demselben
 * Grund wie bei `wireCountdownGate`: sonst haengt die Anzeige je nach
 * Bedienweg (Kalenderblatt vs. Tastatur) hinterher.
 */
function wireReminderAfterDue(panel) {
  for (const sel of ['#task-due-date', '#task-due-time']) {
    const field = panel.querySelector(sel);
    if (!field) continue;
    field.addEventListener('change', () => syncReminderAfterDue(panel));
    field.addEventListener('input', () => syncReminderAfterDue(panel));
  }
}

function openTaskModal({ task = null, users = [], reminder = null, onChanged } = {}, container) {
  // Der letzte Riegel vor dem Formular - hinter FAB, Kopfknopf und
  // Leerzustands-CTA, die alle hierher fuehren.
  if (readOnly()) return;
  const isEdit = !!task;
  // Working-Set VOR dem Rendern setzen: renderTagChips liest ihn direkt danach.
  modalTags = normalizeTagList(task?.tags);
  openSharedModal({
    title: isEdit ? t('tasks.editTask') : t('tasks.newTask'),
    // Erst die Buehne, dann das Formular (modal.js `staged`, Critique R21 a6):
    // das Markup entsteht erst im zweiten Schritt.
    content: () => renderModalContent({ task, users, reminder }),
    staged: !isEdit,
    size: 'lg',
    // Eine neue Aufgabe startet weiterhin mit dem Fokus im Titelfeld - hier ist
    // Tippen die Absicht. Beim Bearbeiten dieselbe Regel wie jeder Dialog
    // (DESIGN.md D4, `dialogInitialFocus`): am Zeiger ins erste Feld, am
    // Finger keine Tastatur ueber dem Formular, das man erst lesen will.
    initialFocus: dialogInitialFocus(isEdit),
    // `onChanged` nur ueber einer fremden Seite (openNewTask): ohne ihn gilt
    // der Default von wireTaskForm, die Liste dieser Seite.
    onSave(panel) { wireTaskForm(panel, { task, container, onChanged }); },
  });
}

/**
 * Verdrahtet das Aufgaben-Formular. Eigene Funktion, weil das Formular an zwei
 * Orten entsteht: als eigenes Modal (neue Aufgabe) und als zweites Pane der
 * Detailansicht, das erst beim Wechsel gemountet wird.
 */
/**
 * Die Dokument-Sichtbarkeit, die zur Sichtbarkeit der Aufgabe passt.
 *
 * Die beiden Vokabulare sind nicht dasselbe: eine Aufgabe kennt
 * `all|assignees|private`, ein Dokument `family|restricted|private`. Uebersetzt
 * wird auf die jeweils engere Entsprechung - eine offene Aufgabe teilt ihren
 * Anhang mit dem Haushalt, eine private behaelt ihn, und „nur Beteiligte" wird
 * zur ausdruecklichen Freigabeliste.
 */
function taskDocumentVisibility(panel) {
  const value = panel.querySelector('#task-visibility')?.value || 'all';
  if (value === 'private') return 'private';
  if (value === 'assignees') return 'restricted';
  return 'family';
}

/**
 * Die Verdrahtung des Rotationsabschnitts. Der Abschnitt haelt seine
 * Sichtbarkeit nicht selbst - er haelt sie gar nicht, wenn die Aufgabe nie
 * wiederkehren sollte - sondern folgt dem Frequenzfeld desselben Formulars:
 *
 * - Frequenz gewaehlt  => der Abschnitt darf mitreden (noch ohne Pool: erst ein
 * Modus macht die Personenfrage zur Frage).
 * - Frequenz geraeumt  => der Abschnitt verschwindet, aber der Modus bleibt
 * stehen, wenn einer gesetzt ist: ein versehentlicher Wechsel und zurueck
 * verschluckt ihn nicht (dieselbe Regel wie der Wochentags-Haken im
 * RRULE-Baustein). Und solange ein Modus gesetzt ist, bleibt der Abschnitt
 * sichtbar - die Absende-Pruefung meldet die Kombination erst, statt sie
 * still zu loeschen.
 * - Modus gewaehlt     => der Pool tritt hervor.
 *
 * Das Frequenzfeld liegt im geteilten RRULE-Baustein; der Lauscher haengt hier,
 * weil die Frage „gibt es diese Aufgabe zweimal?" nur das Formular beantworten
 * kann, nicht der Baustein.
 */
function wireRotationGate(panel) {
  const section = panel.querySelector('#task-rotation-section');
  if (!section) return;
  const modeSelect = panel.querySelector('#task-rotation-mode');
  const poolWrap = panel.querySelector('#task-rotation-pool');
  // Dasselbe Dokument wie in bindRRuleEvents oben: der Dialog haengt im
  // Dokument, nicht in einem Shadow-Tree, und das Frequenzfeld kennt nur diese
  // eine Instanz je Formular.
  const freqSelect = document.querySelector('#task-rrule-freq');
  const sync = () => {
    const hasRule = !!freqSelect?.value;
    const hasMode = !!modeSelect?.value;
    section.hidden = !(hasRule || hasMode);
    if (poolWrap) poolWrap.hidden = !hasMode;
  };
  freqSelect?.addEventListener('change', sync);
  modeSelect?.addEventListener('change', sync);
  sync();
}

/** Die gesetzten Zeilen des Pool-Editors, in DOM-Reihenfolge (= Ablieferungsreihenfolge). */
function rotationCheckedRows(listEl) {
  return [...listEl.children].filter((li) => li.querySelector('input.user-ms__checkbox')?.checked);
}

/**
 * Eine Pool-Zeile um `delta` Plaetze innerhalb der gesetzten Reihung verschieben
 * (dieselbe Bauart wie moveTaskRow: Verschieben im DOM, der Absende-Pfad liest
 * die Reihenfolge danach unveraendert aus dem Markup). Ueber die Raender der
 * Reihung hinaus gibt es nichts - false, wenn nichts zu tun war.
 */
function moveRotationRow(row, delta) {
  const listEl = row.parentElement;
  if (!listEl) return false;
  const checked = rotationCheckedRows(listEl);
  const idx = checked.indexOf(row);
  const target = idx + delta;
  if (idx === -1 || target < 0 || target >= checked.length) return false;
  if (delta < 0) listEl.insertBefore(row, checked[target]);
  else listEl.insertBefore(row, checked[target].nextSibling ?? null);
  return true;
}

/** Rand-Knoepfe: oben gibt es kein hoch, unten kein runter (wie in der Kategorieverwaltung). */
function syncRotationPoolButtons(listEl) {
  const checked = rotationCheckedRows(listEl);
  for (const li of listEl.children) {
    const ordinal = checked.indexOf(li);
    for (const dir of ['up', 'down']) {
      const btn = li.querySelector(`[data-rotation-move="${dir}"]`);
      if (!btn) continue;
      const disabled = ordinal === -1 || ordinal === (dir === 'up' ? 0 : checked.length - 1);
      if (disabled) btn.setAttribute('disabled', '');
      else btn.removeAttribute('disabled');
    }
  }
}

/**
 * Die beiden Schritte pro Zeile: Klick delegation, Tausch im DOM, Rand neu.
 * Das Haerkchen aendert die Reihung nicht (Abwahl ist Aussage genug) - nur die
 * Raender wandern mit.
 */
function wireRotationOrder(panel) {
  const listEl = panel.querySelector('#task-rotation-pool .rotation-pool__list');
  if (!listEl) return;
  listEl.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-rotation-move]');
    if (!btn || btn.disabled) return;
    const row = btn.closest('[data-rotation-row]');
    if (!row) return;
    if (moveRotationRow(row, btn.dataset.rotationMove === 'up' ? -1 : 1)) vibrate(15);
    syncRotationPoolButtons(listEl);
  });
  listEl.addEventListener('change', (e) => {
    if (e.target?.matches?.('.user-ms__checkbox')) syncRotationPoolButtons(listEl);
  });
  syncRotationPoolButtons(listEl);
}

/**
 * @param {HTMLElement} panel
 * @param {{task?: object|null, container?: HTMLElement|null,
 *          onChanged?: () => (void|Promise<void>)}} opts
 *        `onChanged` frischt auf, was nach dem Speichern anders aussieht.
 *        Voreingestellt ist die Liste dieser Seite; wer das Formular von
 *        aussen mountet (#918, openTaskById), setzt seine eigene Ansicht ein -
 *        die Uebersicht haelt keine Aufgabenliste, die sich neu zeichnen liesse.
 */
function wireTaskForm(panel, { task = null, container = null, onChanged = () => loadTasks(container) }) {
  panel.querySelector('.modal-panel__body')?.classList.add('modal-panel__body--tasks-fit');
  // RRULE-Events binden
  bindRRuleEvents(document, 'task');
  bindUserMultiSelect(panel, 'task_assigned');
  // Der Pool ist dieselbe Personenauswahl wie die Zustaendigen; seine Kaestchen
  // brauchen keine Bindung - ohne „Niemand"-Chip tut die Checkbox genau das, was
  // sie zeigt. Die Leere ist hier kein Zustand, sondern der Fehler, den die
  // Absende-Pruefung nennt.
  wireRotationGate(panel);
  wireVisibilityWarning(panel, '#task-visibility', 'task_assigned', '#task-visibility-warning', '#task-visibility-private-warning',
    task?.created_by ?? state.currentUserId, 'task_rotation');
  wireRotationOrder(panel);
  wireCountdownGate(panel);
  wireDueClear(panel);

  // Tag-Editor (#586)
  renderTagChips(panel);
  wireTagEditor(panel);

  // Formatierungsleiste ueber der Notiz (#731). Die Leseansicht rendert sie
  // seit v2.7.0 als Markdown, geschrieben werden musste sie aber von Hand -
  // dieselbe Leiste, die die Notizen seit jeher haben, dieselbe Datei.
  const description = panel.querySelector('#task-description');
  if (description) wireMarkdownToolbar(panel, description);

  // Verknüpfte Dokumente: hochladen oder ein abgelegtes wählen (#503, #733).
  // Die Vorbelegung steckt bereits im Markup (task.documents aus GET /tasks/:id),
  // hier wird nur noch verdrahtet.
  taskDocuments = bindDocumentAttachField(panel, {
    category: 'other',
    folderKey: 'tasks',
    folderName: t('documents.tasksFolder'),
    // Die Datei erbt die Sichtbarkeit ihrer Aufgabe. Ohne das laege der Beleg
    // einer PRIVATEN Aufgabe als familiensichtbares Dokument im Dokumente-Modul:
    // die Aufgabe waere verborgen, der Zettel darin fuer alle lesbar. Bei
    // „nur Beteiligte" traegt das Dokument dieselbe Liste - `restricted` mit den
    // zugewiesenen Personen. Ausgewertet wird erst beim Hochladen, weil das
    // Sichtbarkeitsfeld bis dahin noch umgestellt werden kann.
    //
    // Eine MOMENTAUFNAHME, kein Dauerabgleich: wechselt die Aufgabe spaeter ihre
    // Sichtbarkeit oder ihre Zuweisungen, bleibt die Freigabe des Dokuments
    // stehen. Sie nachzuziehen hiesse, in Dokumente hineinzuschreiben, wo die
    // Datei danach lebt und wo sie jemand bewusst anders freigegeben haben kann
    // - eine Aufgabenzuweisung darf keine fremde Freigabe ueberschreiben.
    visibility: () => taskDocumentVisibility(panel),
    // Wer die Aufgabe sieht, sieht ihren Anhang: bei „nur Beteiligte" sind das
    // die Zugewiesenen UND die Person, die die Aufgabe angelegt hat. Ohne sie
    // laedt eine zugewiesene Person eine Datei hoch, und der Ersteller - der die
    // Aufgabe oeffnen darf - findet dort eine Zeile weniger als vorhanden ist.
    allowedMemberIds: () => {
      const ids = getSelectedUserIds(panel, 'task_assigned').map(Number);
      const creator = Number(task?.created_by ?? state.currentUserId);
      if (Number.isInteger(creator) && !ids.includes(creator)) ids.push(creator);
      return ids;
    },
  });

  // Sync-Ziel nachladen (#695). Ohne await: die Liste kommt aus dem Netz, und
  // bis sie da ist, steht "nur lokal" - das ist der richtige Zwischenzustand.
  wireSyncTarget(panel, task);

  // Blur-Validierung für required-Felder aktivieren
  wireBlurValidation(panel);

  // Reminder-Toggle: Felder ein-/ausblenden
  const toggle = panel.querySelector('#reminder-toggle');
  const fields = panel.querySelector('#reminder-fields');
  const offset = panel.querySelector('#reminder-offset');
  const customFields = panel.querySelector('#reminder-custom-fields');
  // `fields?.` statt `fields.`: die beiden Suchen sind unabhaengig, und seit
  // der Abschnitt ganz fehlen kann (renderReminderSection gibt '' zurueck),
  // haengt die Sicherheit dieser Zeile sonst allein daran, dass `toggle` im
  // SELBEN Fall null ist und der Listener nie haengt. Das ist wahr, aber keine
  // Zusicherung, die diese Stelle selbst traegt.
  toggle?.addEventListener('change', () => {
    if (fields) fields.style.display = toggle.checked ? '' : 'none';
  });
  offset?.addEventListener('change', () => {
    if (customFields) customFields.style.display = offset.value === 'offset_custom' ? '' : 'none';
    syncReminderAfterDue(panel);
  });
  wireReminderAfterDue(panel);
  wireReminderArrival(panel);
  // Form-Events
  panel.querySelector('#task-form')
    ?.addEventListener('submit', (e) => handleFormSubmit(e, { container, onChanged }));

  panel.querySelector('[data-action="delete-task"]')
    ?.addEventListener('click', (e) => deleteTaskWithUndo(e.currentTarget.dataset.id, {
      container, onChanged,
    }));
}

// --------------------------------------------------------
// Tag-Verwaltung und Bulk-Vergabe (#586)
// --------------------------------------------------------

/**
 * Tags haushaltsweit umbenennen, zusammenführen und entfernen.
 * Nach jeder Änderung wandert die frische Liste direkt in den State - der
 * Server liefert sie in derselben Antwort mit, ein Nachladen entfällt.
 */
function openTagManager(container) {
  if (readOnly()) return;
  let manager = null;
  const onChanged = async (e) => {
    state.allTags = e.detail?.tags ?? state.allTags;
    // Ein Tag, der gerade umbenannt oder gelöscht wurde, kann noch im Filter
    // stehen. Bliebe er dort, filterte die Liste auf einen Namen, den es nicht
    // mehr gibt, und zeigte dauerhaft nichts an.
    const known = new Set(state.allTags.map((entry) => entry.tag.toLowerCase()));
    state.filters.tags = state.filters.tags.filter((tag) => known.has(tag.toLowerCase()));
    renderFilters(container);
    await loadTasks(container);
  };
  openSharedModal({
    title: t('tasks.manageTags'),
    content: '<yuvomi-tag-manager></yuvomi-tag-manager>',
    size: 'lg',
    onSave: (panel) => {
      manager = panel.querySelector('yuvomi-tag-manager');
      manager.addEventListener('tag-manager-changed', onChanged);
    },
    onClose: () => manager?.removeEventListener('tag-manager-changed', onChanged),
  });
}

/**
 * Tag an die ausgewählten Aufgaben hängen oder von ihnen nehmen.
 *
 * Beim Entfernen kommen die Vorschläge aus den ausgewählten Aufgaben selbst,
 * nicht aus dem Gesamtbestand: einen Tag anzubieten, den keine der markierten
 * Aufgaben trägt, wäre eine Aktion, die garantiert nichts tut.
 */
function openBulkTagDialog(taskIds, mode, container) {
  if (readOnly()) return;
  const selected = state.tasks.filter((task) => taskIds.includes(task.id));
  const pool = mode === 'remove'
    ? [...new Map(selected.flatMap((task) => task.tags ?? [])
        .map((tag) => [tag.toLowerCase(), tag])).values()].sort((a, b) =>
          a.localeCompare(b, getLocale(), { sensitivity: 'base' }))
    : state.allTags.map((entry) => entry.tag);

  openSharedModal({
    title: mode === 'add' ? t('tasks.bulkTagAdd') : t('tasks.bulkTagRemove'),
    size: 'sm',
    content: `
      <form id="bulk-tag-form">
        <div class="form-group">
          <label class="label" for="bulk-tag-input">${t('tasks.tagsLabel')}</label>
          <input class="input" type="text" id="bulk-tag-input" name="tag" autocomplete="off"
                 list="bulk-tag-suggestions" maxlength="64"
                 placeholder="${t('tasks.tagsPlaceholder')}">
          <datalist id="bulk-tag-suggestions">
            ${pool.map((tag) => `<option value="${esc(tag)}"></option>`).join('')}
          </datalist>
          <p class="task-field-hint">${t('tasks.bulkTagHint', { count: taskIds.length })}</p>
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary">${t('common.apply')}</button>
        </div>
      </form>`,
    onSave: (panel) => {
      const form = panel.querySelector('#bulk-tag-form');
      panel.querySelector('#bulk-tag-input')?.focus();
      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const tag = form.elements.tag.value.trim();
        if (!tag) return;
        // Geschlossen wird nur dieser Dialog, nicht einer, der waehrend der
        // Anfrage aufgegangen ist (#1997).
        const dialog = captureModalContext();
        try {
          const body = mode === 'add' ? { ids: taskIds, add: [tag] } : { ids: taskIds, remove: [tag] };
          const res = await api.post('/tasks/tags/apply', body);
          state.allTags = res.data?.tags ?? state.allTags;
          // Der Server ueberspringt gesperrte Aufgaben, statt den ganzen Aufruf
          // abzuweisen (#830). Eine stille Teilausfuehrung waere schlimmer als
          // ein Fehler, also sagt der Toast, was liegen blieb.
          const skipped = res.data?.skipped ?? 0;
          window.yuvomi.showToast(
            skipped
              ? `${t('tasks.tagsUpdated', { count: res.data?.updated ?? 0 })} ${t('tasks.tagsSkippedLocked', { count: skipped })}`
              : t('tasks.tagsUpdated', { count: res.data?.updated ?? 0 }),
            'success');
          closeModal({ force: true, context: dialog });
          state.selectedTaskIds.clear();
          updateBulkActionsBar(container);
          renderFilters(container);
          await reloadAfterSave(() => loadTasks(container));
          refocusAfterRender();
        } catch (err) {
          window.yuvomi.showToast(errorSentence(err), 'danger');
        }
      });
    },
  });
}

// --------------------------------------------------------
// Kategorie-Verwaltung (#494)
// --------------------------------------------------------

function openTaskCategoryManager(container) {
  if (readOnly()) return;
  // Die Auffrischung haengt am Ereignis, nicht am Schliessen: beim Loeschen
  // raeumt `confirmOverModal` das Modal darunter ab, bevor `api.delete` laeuft
  // (siehe `_notifyChanged` in components/category-manager.js).
  const onChanged = async () => {
    try {
      const { data, fromCache } = await api.getWithSource('/tasks/categories');
      state.categories = data.data ?? [];
      state.metaStale.categories = fromCache === true;
      // Loeschbar ist die UNBENUTZTE Kategorie, also gerade die, nach der jemand
      // gefiltert haben kann. Bliebe ihr Key in `state.filters.category`, fragte
      // die Seite den Server weiter nach einer Kategorie, die es nicht mehr
      // gibt: dauerhaft leere Liste, dazu ein Chip, der sie weiter benennt.
      const bekannt = new Set(state.categories.map((c) => c.key));
      const behalten = state.filters.category.filter((key) => bekannt.has(key));
      const filterBereinigt = behalten.length !== state.filters.category.length;
      state.filters.category = behalten;
      // Die Leiste IMMER neu bauen, nicht nur beim Bereinigen: das Filter-Panel
      // kann hinter dem Manager offen stehen. Es boete sonst weiter die eben
      // geloeschte Kategorie zur Auswahl an - ein Klick darauf installierte den
      // toten Key erneut -, und nach Umbenennen oder Anlegen stuenden dort die
      // alten Namen.
      renderFilters(container);
      if (filterBereinigt) {
        await loadTasks(container); // die Abfrage hat sich geaendert; laedt und rendert
        return;
      }
      renderTaskList(container);
    } catch (err) {
      // NICHT „meldet der Manager selbst": der quittiert nur seine eigene
      // Mutation, und `_notifyChanged()` kommt erst nach deren Erfolg. Was hier
      // ankommt, ist immer ein Fehler DIESER Auffrischung - und der erklaert als
      // einziger, warum die Seite den alten Stand behaelt.
      console.error('[Tasks] Auffrischen nach Kategorie-Aenderung fehlgeschlagen:', err);
      // Ein Ladefehler: sein Satz, nie der Text des Servers (#1909).
      window.yuvomi?.showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
    }
  };
  openSharedModal({
    title: t('tasks.manageCategories'),
    content: '<yuvomi-category-manager></yuvomi-category-manager>',
    size: 'lg',
    onSave: (panel) => {
      const manager = panel.querySelector('yuvomi-category-manager');
      manager.addEventListener('category-manager-changed', onChanged);
      manager.configure({
        basePath: '/tasks/categories',
        groups: [{ key: '', addLabelKey: 'tasks.addCategory' }],
        labelResolver: (item) => (item.label_key ? t(item.label_key) : (item.name || item.key)),
        titleKey: 'tasks.manageCategories',
        hintKey: 'category.manageHint',
        deleteDetailKey: 'category.deleteConfirmDetail',
        // Schon geloescht ist ein Erfolg (#1909).
        alreadyDeletedReason: 'tasks_category_not_found',
      });
    },
    // Bewusst KEIN onClose, das den Listener abmeldet - es liefe vor dem
    // Loeschen. Das Element entsteht je Oeffnen neu und geht mit dem Overlay.
  });
}

// --------------------------------------------------------
// Formular-Handler
// --------------------------------------------------------

async function handleFormSubmit(e, { container = null, onChanged = () => loadTasks(container) } = {}) {
  e.preventDefault();
  // Das Formular steht bei `tasks: read` gar nicht erst offen (openTaskModal
  // riegelt ab, die Leseansicht bekommt keinen Mounter). Der Riegel hier faengt
  // den Rest: ein Dialog, der noch offen war, als die Rechte sich aenderten.
  if (readOnly()) return;
  const form      = e.target;
  const errorEl   = document.getElementById('task-form-error');
  // The form always renders its submit button; the save paths below use it unguarded.
  const submitBtn = /** @type {HTMLButtonElement} */ (document.getElementById('task-submit-btn'));
  const taskId    = document.getElementById('task-id').value;

  // Alle required-Felder sofort validieren (auch unberührte)
  if (!validateAll(form)) return;

  errorEl.hidden = true;
  submitBtn.disabled = true;
  submitBtn.textContent = t('common.saving');
  const dialog = captureModalContext();

  const originalLabel = taskId ? t('common.save') : t('common.add');

  const startDateRaw = form.start_date?.value || '';
  const startDate = parseDateInput(startDateRaw);
  const dueDateRaw = form.due_date?.value || '';
  const dueDate = parseDateInput(dueDateRaw);
  const rrule = getRRuleValues(document, 'task');
  const reminderToggle = form.querySelector('#reminder-toggle');
  // MELDUNGEN ZUR FAELLIGKEIT STEHEN AM FELD (reportFieldError: Text darunter,
  // Fokus und Scroll dorthin). Unten im Dialog lagen sie unter der Falz - wer
  // speicherte, sah keinen Fehler, nur einen Knopf, der nichts tat.
  const failAt = (/** @type {Element} */ field, /** @type {string} */ msg) => {
    const btn = /** @type {HTMLButtonElement} */ (submitBtn);
    btn.disabled = false;
    btn.textContent = originalLabel;
    reportFieldError(field, msg);
  };
  const dueDateField = form.querySelector('#task-due-date');
  if (!(startDateRaw && !isDateInputValid(startDateRaw)) && !isDateInputValid(dueDateRaw) && dueDateField) {
    failAt(dueDateField, t('calendar.invalidDate'));
    return;
  }
  if ((startDateRaw && !isDateInputValid(startDateRaw)) || !isDateInputValid(dueDateRaw) || !rrule.valid_until) {
    errorEl.textContent = t('calendar.invalidDate');
    errorEl.hidden = false;
    errorEl?.scrollIntoView?.({ block: 'nearest' });
    submitBtn.disabled = false;
    submitBtn.textContent = originalLabel;
    return;
  }
  // Ein noch nicht übernommener Tag im Eingabefeld zählt mit — wer tippt und
  // direkt speichert, hat ihn gemeint.
  const pendingTag = form.querySelector('#task-tag-input')?.value ?? '';
  const tags = normalizeTagList([...modalTags, ...pendingTag.split(',')]);

  const body = {
    title:           form.title.value.trim(),
    description:     form.description.value.trim() || null,
    priority:        form.priority.value,
    category:        form.category.value,
    tags,
    start_date:      startDate || null,
    due_date:        dueDate || null,
    assigned_to:     getSelectedUserIds(form, 'task_assigned'),
    visibility:      form.querySelector('#task-visibility')?.value || 'all',
    is_recurring:    rrule.is_recurring ? 1 : 0,
    recurrence_rule: rrule.recurrence_rule,
    recurrence_from_completion: rrule.recurrence_from_completion ? 1 : 0,
    countdown:       form.querySelector('#task-countdown')?.checked ? 1 : 0,
    locked:          form.querySelector('#task-locked')?.checked ? 1 : 0,
    points:          Math.max(0, Math.trunc(Number(form.points?.value)) || 0),
  };
  // Das Feld fehlt bei Unteraufgaben und bei bereits gespiegelten Aufgaben - in
  // beiden Fällen soll gar kein Ziel mitgeschickt werden, sonst nähme der Server
  // das Fehlen als "auf lokal zurücksetzen" (#695).
  const syncTargetField = form.querySelector('#task-sync-target');
  if (syncTargetField) body.sync_target = syncTargetField.value;
  const dueTimeRaw = form.due_time?.value || '';
  const dueTime = parseTimeInput(dueTimeRaw);
  const resetSubmit = (msg) => {
    errorEl.textContent = msg;
    errorEl.hidden = false;
    // Die Zeile steht am Ende des Dialogs; ohne den Sprung blieb sie unter der
    // Falz, und das Speichern sah aus, als haette es nichts getan.
    errorEl?.scrollIntoView?.({ block: 'nearest' });
    submitBtn.disabled = false;
    submitBtn.textContent = originalLabel;
  };
  const dueTimeField = form.querySelector('#task-due-time');
  if (dueTimeRaw && !dueTime) {
    if (dueTimeField) failAt(dueTimeField, t('calendar.invalidDate'));
    else resetSubmit(t('calendar.invalidDate'));
    return;
  }
  body.due_time = dueTime || null;
  if (form.status) body.status = form.status.value;

  /* ROTATION - dieselbe Regel wie auf dem Server (parseRotationInput in
   * server/routes/tasks.js), vor dem Absenden: ein Modus ohne wiederkehrende
   * Aufgabe und ein Modus mit einem Pool unter zwei Koepfen sind dort 400.
   * Der Dialog kennt beide Bedingungen und nennt sie am Feld, das der Nutzer
   * bedienen kann, statt die Aufgabe gegen die Absage zu schicken und auf
   * Englisch zu beantworten (dieselbe Lehre wie beim Faelligkeitsdatum der
   * Erinnerung).
   *
   * OHNE KNOTEN sendet dieses Formular nichts: dort, wo der Abschnitt nie
  * stand (Ein-Personen-Haushalt), bleibt der gespeicherte Stand unangetastet - 
   * das Fehlen ist keine Abwahl. */
  const rotationModeEl = form.querySelector('#task-rotation-mode');
  if (rotationModeEl) {
    const rotationMode = rotationModeEl.value || null;
    if (rotationMode && !rrule.is_recurring) { resetSubmit(t('tasks.rotationNeedsRecurring')); return; }
    body.rotation_mode = rotationMode;
    if (rotationMode) {
      const rotationPool = getSelectedUserIds(form, 'task_rotation');
      if (rotationPool.length < 2) { resetSubmit(t('tasks.rotationNeedsPool')); return; }
      body.rotation_pool = rotationPool;
    }
  }

  // Erinnerungs-Vorbedingungen VOR dem Speichern prüfen — verhindert den
  // widersprüchlichen Zustand "Aufgabe gespeichert (Erfolgs-Toast) + roter
  // Fehler", wenn Reminder ohne Fälligkeit/Offset gesetzt wird (Critique P2).
  //
  // OHNE SCHREIBRECHT AUF DEN KALENDER FAELLT DIESER TEIL GANZ WEG (siehe
  // reminderAccess). Der Abschnitt steht dann gesperrt im Dialog, und was
  // darin steht, ist der GESPEICHERTE Stand - ihn erneut zu schicken hiesse,
  // einen unveraenderten Wert gegen einen 403 zu senden. Der Riegel sitzt VOR
  // der Vorbedingungspruefung, nicht erst vor dem Schreiben: sonst blockierte
  // ein geleertes Faelligkeitsdatum das Speichern mit einer Meldung ueber ein
  // Feld, das dieser Nutzer gar nicht bedienen kann.
  const canWriteReminder = reminderAccess() === 'write';
  const wantsReminder = canWriteReminder && !!reminderToggle?.checked;
  // DIE EINE VORBEDINGUNG, DIE AUCH OHNE SCHREIBRECHT GILT: eine Erinnerung
  // braucht ein Faelligkeitsdatum. Die Regel ist nicht neu - mit Schreibrecht
  // verweigert die Zeile darunter genau diese Kombination -, aber der Riegel
  // oben machte sie fuer `calendar: read` brechbar: das Datum gehoert dem
  // Aufgaben-Modul, ist also bedienbar, und wer es leerraeumt, liess bis
  // Review-Runde 2 eine Erinnerung an einer Aufgabe OHNE Faelligkeit zurueck
  // (`server/routes/tasks.js` fasst die Tabelle nicht an). Nachgemessen: die
  // Aufgabe ging mit `due_date: null` durch, ohne Meldung.
  //
  // Der harte Block von vorher kommt damit NICHT zurueck. Er nannte den
  // Erinnerungs-Schalter, den dieser Nutzer nicht bedienen kann; diese Meldung
  // nennt das Faelligkeitsdatum, das er bedienen kann, und sagt dazu, warum es
  // gebraucht wird. Ein Datums-WECHSEL bleibt erlaubt - er bricht die Regel
  // nicht, sondern verschiebt nur den angezeigten Vorlauf. Der eigene Faden,
  // auf den diese Zeile verwies, ist inzwischen eingeloest: ein negativer
  // Versatz heisst jetzt `offset_after_due` und wird benannt statt verschwiegen
  // (siehe renderReminderSection). Fuer diesen Nutzer aendert das nichts - der
  // Abschnitt ist gesperrt, und gesperrt bleibt er auch beim Datumswechsel.
  //
  // GEMESSEN WIRD DER UEBERGANG, NICHT DER ZUSTAND (Review-Runde 3). Eine
  // Aufgabe kann schon OHNE Faelligkeit ankommen, waehrend eine gesperrte
  // Erinnerung an ihr haengt, und daran ist dieser Nutzer dann unschuldig:
  // Erinnerungen sind pro `created_by` gefuehrt (`server/routes/reminders.js`
  // filtert GET, Upsert und DELETE danach), niemand erzwingt die Regel
  // tabellenuebergreifend, also raeumt ein ZWEITES Mitglied das Datum weg und
  // loescht dabei nur seine eigene - nicht vorhandene - Zeile. Ein Riegel auf
  // den Endzustand haette den Erstbesitzer danach aus der Aufgabe ausgesperrt,
  // bei JEDER Aenderung, auch einer Titelkorrektur, und ohne Ausweg: den
  // Schalter, der die Meldung verursacht, kann er nicht bedienen.
  const lockedReminderPresent = !canWriteReminder && !!reminderToggle?.checked;
  const dueDateWhenOpened = form.querySelector('.reminder-section[data-locked-due]')?.dataset.lockedDue || '';
  if (lockedReminderPresent && dueDateWhenOpened && !dueDate) {
    if (dueDateField) failAt(dueDateField, t('tasks.reminderLockedNeedsDueDate'));
    else resetSubmit(t('tasks.reminderLockedNeedsDueDate'));
    return;
  }
  let remindAt = null;
  if (wantsReminder) {
    if (!dueDate) {
      if (dueDateField) failAt(dueDateField, t('tasks.reminderNeedsDueDate'));
      else resetSubmit(t('tasks.reminderNeedsDueDate'));
      return;
    }
    const offsetField = form.querySelector('#reminder-offset');
    const offsetPreset = offsetField?.value || 'offset_none';
    // ES FEHLT DER VORLAUF, NICHT DAS DATUM (#2705, Frage 5). Schalter an,
    // Auswahl auf „Keine": die Meldung nannte hier bis jetzt das
    // Faelligkeitsdatum, das in diesem Fall gesetzt ist. Sie nennt jetzt, was
    // fehlt, und steht an der Auswahl, die es aufloest (reportFieldError:
    // Text darunter, Fokus und Scroll dorthin) - unten im Dialog laege sie
    // unter der Falz.
    if (offsetPreset === 'offset_none') {
      if (offsetField) failAt(offsetField, t('tasks.reminderNeedsOffset'));
      else resetSubmit(t('tasks.reminderNeedsOffset'));
      return;
    }
    remindAt = reminderRemindAtFromForm(form, { dueDate, dueTime: body.due_time });
    if (!remindAt) { resetSubmit(t('common.invalidInput')); return; }
  }

  // Wartende Uploads VOR dem Speichern der Aufgabe (#733): scheitert der
  // Upload, soll die Aufgabe nicht mit dem Gefühl gespeichert sein, der Beleg
  // hänge dran. Dasselbe Vorgehen wie bei den Belegen im Budget.
  // null heißt „kein Feld im Formular" und ist NICHT dasselbe wie „keine
  // Dokumente": ein PUT mit leerer Liste löscht als Replace-Set alles, was an
  // der Aufgabe hängt.
  let documentIds = null;
  try {
    documentIds = taskDocuments ? await taskDocuments.commit() : null;
  } catch (err) {
    // Der Upload eines Belegs: der Satz der App, nie der des Servers oder
    // des Browsers (#1909).
    resetSubmit(errorSentence(err));
    btnError(submitBtn);
    return;
  }

  try {
    let savedTaskId = taskId;
    if (taskId) {
      // Das Status-Feld hakt genauso ab wie die Checkbox, und der Server legt
      // dabei genauso die Folgeinstanz an (#1620). Ohne den Hinweis schloss das
      // Formular mit „gespeichert" ueber einer offenen Zeile, die aussieht wie
      // die eben erledigte. Derselbe Helfer wie auf jedem anderen Abhak-Weg,
      // und wie in der Detailansicht haengt der Hinweis am Erledigen selbst:
      // PUT liefert `next_due_date` nur beim Uebergang nach „erledigt".
      const response = await api.put(`/tasks/${taskId}`, body);
      const seriesText = body.status === 'done' ? seriesDoneText(response, { title: body.title }) : null;
      // Mit dem Datum gehen ALLE Erinnerungen der Aufgabe (#2705, Trigger aus
      // Migration 288) - auch die anderer Mitglieder, die dieser Dialog nie
      // gezeigt hat. Das sagt die Quittung, statt sie still verschwinden zu lassen.
      const othersGone = Number(response?.data?.reminders_removed_others) > 0;
      window.yuvomi.showToast(seriesText ?? t(othersGone ? 'tasks.savedOthersRemindersRemoved' : 'tasks.savedToast'), 'success');
    } else {
      const res = await api.post('/tasks', body);
      savedTaskId = res.data?.id;
      window.yuvomi.showToast(t('tasks.createdToast'), 'success');
    }

    // Erinnerung speichern oder löschen (Vorbedingungen bereits oben geprüft).
    // `canWriteReminder` gilt auch für den Löschzweig: das stumme catch dort
    // fängt einen 403 zwar weg, aber der Aufruf wäre eine Löschanfrage für eine
    // Erinnerung, die dieser Nutzer nicht anfassen darf - und an einer
    // unveränderten Aufgabe hat er sie auch nicht abgewählt.
    if (savedTaskId) {
      if (canWriteReminder) {
        if (wantsReminder) {
          // A number, as the API schema names it: on an edit the id comes from
          // the form field as text (#2810).
          await api.post('/reminders', { entity_type: 'task', entity_id: Number(savedTaskId), remind_at: remindAt });
          refreshReminders();
        } else {
          try {
            await api.delete(`/reminders?entity_type=task&entity_id=${savedTaskId}`);
            refreshReminders();
          } catch { /* kein Reminder vorhanden - ignorieren */ }
        }
      }

      // Dokument-Verknüpfungen als Replace-Set übernehmen (#503).
      //
      // Der Fehler wird nicht mehr verschluckt: seit hier hochgeladen werden
      // kann (#733), liegt bei einem Fehlschlag eine frische Datei unverknüpft
      // im Dokumente-Modul, während die Aufgabe sich als gespeichert meldet -
      // der Nutzer glaubt, der Zettel hänge dran. Die Aufgabe IST gespeichert,
      // deshalb bleibt das kein Abbruch, sondern eine Meldung, die den einen
      // Teil benennt, der nicht geklappt hat.
      if (documentIds) {
        try {
          await api.put(`/tasks/${savedTaskId}/documents`, { document_ids: documentIds });
        } catch (err) {
          console.error('[Tasks] document link error:', err);
          // Das Formular bleibt STEHEN: die Aufgabe ist gespeichert, aber die
          // Datei haengt nicht an ihr, und ein zuklappendes Modal mit gruenem
          // Haken behauptete das Gegenteil. So bleibt der Weg zum zweiten
          // Versuch offen - die Chips sind noch da, ein erneutes Speichern
          // schickt dieselbe Liste.
          resetSubmit(t('tasks.documentsLinkFailed'));
          btnError(submitBtn);
          await reloadAfterSave(() => refreshTags());
          await onChanged();
          return;
        }
      }
    }

    // DER DIALOG SCHLIESST SOFORT (Critique R18, Bewegung). Hier stand ein
    // gruener Haken im Knopf und 700ms spaeter das Schliessen: gemessen begann
    // der Ausgang 739-750ms nach dem Klick, die neue Zeile war nach 887-901ms
    // zu sehen (Notizen: 25ms). Die Quittung ist die Zeile, die aufzieht, dazu
    // der Toast oben - ein Knopf, hinter dem beides wartet, haelt nur auf.
    // `btnSuccess` bleibt der Baustein fuer Formulare, die offen bleiben.
    // Nur dieser Dialog, nicht einer, der waehrend der Anfrage aufgegangen
    // ist (#1997).
    closeModal({ force: true, context: dialog });
    // Erst die Tag-Liste, dann neu zeichnen: ein gerade vergebener Tag soll
    // sofort in Filterleiste und Vorschlägen stehen (#586).
    //
    // EIGENER catch: der Dialog ist zu. Der aeussere schreibt an Knopf und
    // Fehlerzeile des Formulars - die gibt es hier nicht mehr, und oben steht
    // schon der gruene Toast. Scheitert das Neuladen, ist die Aufgabe trotzdem
    // gespeichert; die Liste ist nur alt, und das muss man auf der Seite lesen.
    try {
      await refreshTags();
      await onChanged();
      // Der Dialog ist jetzt VOR dem Neuzeichnen zu: sein Fokus-Rueckweg (der
      // Stift der bearbeiteten Zeile) wird mit der Liste ersetzt. Im selben
      // Block wie das Neuzeichnen: ohne neue Liste steht das alte Ziel noch.
      refocusAfterRender();
    } catch (err) {
      console.error('[Tasks] reload after save failed:', err);
      // Ein Ladefehler: sein Satz (Netz, Bremse, Server), nie der Text des
      // Servers (#1909).
      window.yuvomi.showToast(loadErrorSentence(err) ?? t('common.errorGeneric'), 'danger');
      return;
    }
    // Angelegt, nicht bearbeitet: die neue Zeile zeigen (siehe revealCreatedTask).
    // ERST WENN DER DIALOG WEG IST und die History wieder der Seite gehoert:
    // er gibt beim Schliessen seinen Marker per `history.back()` zurueck. Eine Auswahl davor schriebe `?open=` auf den
    // Marker-Eintrag, und das `back()` truege die alte Adresse wieder herein
    // (gemessen: rechts die neue Aufgabe, in der Adresse die alte). Und die
    // Zeile zieht so ein, wenn man sie sieht, nicht hinter dem Dialog.
    if (!taskId && savedTaskId) {
      whenModalClosed()
        .then(() => whenHistorySettled())
        .then(() => {
          // Kann die Gruppe aufklappen und dabei die Liste noch einmal zeichnen.
          revealCreatedTask(container, savedTaskId);
          refocusAfterRender();
        });
    }
  } catch (err) {
    // Die Aufgabe gibt es nicht mehr (#1909): nichts mehr zu speichern - das
    // Formular geht zu, solange es das offene ist, und die Liste kommt frisch.
    if (taskId && isAlreadyDeleted(err, 'tasks_task_not_found')) {
      window.yuvomi.showToast(errorSentence(err), 'danger');
      closeModal({ force: true, context: dialog });
      await Promise.resolve(onChanged()).catch(() => {});
      refocusAfterRender();
      return;
    }
    resetSubmit(errorSentence(err));
    btnError(submitBtn);
  }
}

// Ein Teilschritt ist eine gewöhnliche Aufgabe mit parent_task_id, also tragen
// Umbenennen und Löschen die vorhandenen Task-Routen (#748). Bis dahin war der
// einzige Weg zu einem Tippfehler: abhaken und neu tippen.
async function handleRenameSubtask(id, currentTitle, container) {
  const title = await promptModal(t('tasks.subtaskRenamePrompt'), currentTitle);
  // Abbruch (null) und "unverändert" gehen beide ohne Request weiter; ein
  // leergeräumtes Feld ist kein gültiger Titel, das meldet promptModal selbst
  // am Feld und bleibt offen (#1607).
  if (!title || title.trim() === currentTitle) return;
  try {
    await api.put(`/tasks/${id}`, { title: title.trim() });
    await reloadAfterSave(() => loadTasks(container));
    refocusAfterRender();
  } catch (err) {
    window.yuvomi.showToast(errorSentence(err), 'danger');
    await reloadIfTaskGone(err, container);
  }
}

function handleDeleteSubtask(id, title, container) {
  // LOESCHEN MIT RUECKWEG STATT RUECKFRAGE (R23 D6, Rest aus S5). Eine
  // Teilaufgabe ist kein Behaelter - nichts haengt an ihr, also keine Kaskade,
  // die eine Rueckfrage rechtfertigte. Wie die Aufgabe selbst: sofort weg,
  // fuenf Sekunden "Rueckgaengig", erst dann der Server. Ausgeblendet wird
  // jede Darstellung der Zeile (Liste und Detailspalte).
  const els = [...container.querySelectorAll(`[data-subtask-id="${CSS.escape(String(id))}"]`)];
  // Der Fokus stand auf dem Menue der Zeile, die gleich abtritt: er geht an
  // den Fortschritts-Umschalter der Elternaufgabe, nicht ins Leere.
  const parentToggle = els[0]?.closest('[data-task-id]')?.querySelector('[data-action="toggle-subtasks"]');
  for (const el of els) el.hidden = true;
  if (els.some((el) => el.contains(document.activeElement)) || document.activeElement === document.body) parentToggle?.focus();
  scheduleUndoableDelete({
    message: t('common.deletedNamed', { name: title }),
    commit: async ({ keepalive }) => {
      try {
        await api.delete(`/tasks/${id}`, { keepalive });
      } catch (err) {
        // SCHON GELOESCHT IST EIN ERFOLG (#1909): jemand anderes war schneller.
        if (!isAlreadyDeleted(err, 'tasks_task_not_found')) throw err;
      }
      if (keepalive) return;
      await loadTasks(container);
    },
    restore: (err) => {
      for (const el of els) el.hidden = false;
      if (err) window.yuvomi.showToast(errorSentence(err), 'danger');
    },
  });
}

// --------------------------------------------------------
// Kanban-Ansicht
// --------------------------------------------------------

// Die Spalten sind der Weg einer Aufgabe. Die letzte ist keine Station dieses
// Wegs, sondern die Ablage daneben (#688) - deshalb steht dort 'archived' und
// nicht ein vierter Status.
const KANBAN_COLS = () => [
  { status: 'open',        label: t('tasks.kanbanOpen'),       colorVar: '--color-text-secondary' },
  { status: 'in_progress', label: t('tasks.kanbanInProgress'), colorVar: '--color-warning'        },
  { status: 'done',        label: t('tasks.kanbanDone'),       colorVar: '--color-success'        },
  { status: 'archived',    label: t('tasks.kanbanArchived'),   colorVar: '--color-text-tertiary'  },
];

/** In welcher Spalte steht die Aufgabe? Die Ablage sticht den Status. */
function kanbanColumnOf(task) {
  return isArchived(task) ? 'archived' : task.status;
}

function kanbanNextStatus(status) {
  if (status === 'open')        return 'in_progress';
  if (status === 'in_progress') return 'done';
  return 'open';
}

/**
 * Eine Aufgabe in eine Spalte bewegen - der einzige Weg, auf dem das Board
 * schreibt (Maus-Drop, Touch-Drop und der Weiterschalt-Knopf).
 *
 * Aus der Ablage zurück heißt: zurückholen, Status unangetastet lassen. Genau
 * das ging vorher nicht, weil die Spalte den Status SETZTE - eine erledigte
 * Aufgabe kam als offene zurück (#688).
 */
async function moveTaskToColumn(before, column) {
  // `before` ist der Stand VOR dem optimistischen Update - der State ist zu
  // diesem Zeitpunkt schon umgeschrieben, und die Entscheidung, ob überhaupt ein
  // Statuswechsel nötig ist, muss sich auf den alten Stand beziehen.
  if (column === 'archived') {
    await setTaskArchived(before.id, true);
    return null;
  }
  if (before.archived_at) await setTaskArchived(before.id, false);
  // Die Antwort des Statuswechsels geht zurueck: an ihr haengt die Quittung
  // einer erledigten Serie (#1603). Ohne Statuswechsel gibt es keine.
  if (before.status !== column) return api.patch(`/tasks/${before.id}/status`, { status: column });
  return null;
}

/** Optimistisches Spiegelbild von moveTaskToColumn auf dem State-Objekt. */
function applyColumnLocally(task, column) {
  if (column === 'archived') {
    task.archived_at = new Date().toISOString();
    return;
  }
  task.archived_at = null;
  task.status = column;
}

/** Board-Bewegung mit optimistischem Vorgriff - der eine Weg für alle drei Gesten. */
async function runColumnMove(task, column, container) {
  // Der Schreibweg des Boards - Knopf UND Zug muenden hier. Vor dem
  // OPTIMISTISCHEN `applyColumnLocally`: sonst spraenge die Karte erst in die
  // neue Spalte und nach dem 403 zurueck, genau das Symptom aus dem Review.
  if (readOnly()) return;
  const before = { id: task.id, status: task.status, archived_at: task.archived_at };
  applyColumnLocally(task, column);
  renderKanban(container);
  let seriesText = null;
  const scope = window.yuvomi?.feedbackScope?.() ?? null;
  try {
    const response = await moveTaskToColumn(before, column);
    if (column === 'done') seriesText = seriesDoneText(response, { title: task.title });
  } catch (err) {
    window.yuvomi.showToast(errorSentence(err), 'danger');
  }
  await loadTasks(container);
  // NACH dem Neuladen, wie in der Liste: die Karte liegt in „Erledigt", und in
  // „Offen" ist im selben Moment eine gleich aussehende aufgetaucht. Der Satz
  // sagt, dass das die naechste ist und nicht dieselbe (#1603). Ohne Serie
  // bleibt das Brett still - die gewanderte Karte ist dort die Quittung.
  if (seriesText) window.yuvomi.showToast(seriesText, 'default', 5000, null, { scope });
}

function renderKanbanCard(task) {
  const archived = isArchived(task);
  const due  = formatDueDate(task.due_date, task.due_time, task.status === 'done' || archived);
  // Aus der Ablage führt nur ein Schritt: zurück. Wohin, sagt der Status, den
  // die Aufgabe die ganze Zeit behalten hat.
  const next = archived ? task.status : kanbanNextStatus(task.status);
  const icon = archived ? 'archive-restore'
    : next === 'done' ? 'check' : next === 'in_progress' ? 'circle-dot-dashed' : 'rotate-ccw';
  const nextLabel = archived
    ? t('tasks.unarchiveButton')
    : next === 'done'
      ? t('tasks.kanbanMoveToDone')
      : next === 'in_progress'
        ? t('tasks.kanbanMoveToInProgress')
        : t('tasks.kanbanMoveToOpen');
  // DAS VERB STEHT DA (Critique R24, G2-Aufgaben-P3-4). Der Knopf war ein
  // 24px-Kreis mit wechselndem Zeichen - gestrichelter Kreis, Haken, Pfeil
  // zurueck - und sagte nur per Tooltip und aria-label, was er tut. Jetzt
  // traegt er das kurze Verb der Leseansicht ("Starten", "Erledigen",
  // "Wieder oeffnen"), dieselben Woerter wie ihr Fuss.
  const nextVerb = archived
    ? t('tasks.kanbanRestore')
    : next === 'done'
      ? t('tasks.detailFinish')
      : next === 'in_progress'
        ? t('tasks.detailStart')
        : t('tasks.detailReopen');
  // DER NAME NENNT DIE AUFGABE (#1607). Der Knopf ist ein Icon ohne Text; mit
  // dem Verb allein hiessen alle Knoepfe einer Spalte gleich, und ein
  // Screenreader konnte sie nicht auseinanderhalten. Der Tooltip bleibt beim
  // Verb - die Karte, ueber der er steht, zeigt ihren Titel selbst.
  const nextName = archived
    ? t('tasks.unarchiveNamed', { title: task.title })
    : next === 'done'
      ? t('tasks.kanbanMoveToDoneNamed', { title: task.title })
      : next === 'in_progress'
        ? t('tasks.kanbanMoveToInProgressNamed', { title: task.title })
        : t('tasks.kanbanMoveToOpenNamed', { title: task.title });
  return `
    <!-- KEIN draggable-Attribut, obwohl die Karte ziehbar ist: SortableJS zieht
         ueber seine draggable-OPTION (einen Selektor), und ein echtes
         DOM-draggable aktiviert natives HTML5-DnD, das der Pointer-Geste den Zug
         wegnimmt (gemessen 2026-09-02: kein Ghost, kein Spaltenwechsel, sogar
         der Titel-Klick blieb aus). Fuer Sonde 7 ist die Karte deshalb ueber
         CARD_OBJECT_EXEMPT ausgenommen, nicht ueber das Attribut. -->
    <div class="kanban-card ${task.status === 'done' ? 'kanban-card--done' : ''}"
         data-task-id="${task.id}">
      <!-- Button statt div: einziger Tastaturweg in die Kartendetails; der
           Board-Klick-Handler fängt ihn über die umschließende
           .kanban-card[data-task-id]. -->
      <button type="button" class="kanban-card__title u-row-title">${esc(task.title)}</button>
      <div class="kanban-card__meta">
        ${renderPriorityBadge(task.priority)}
        ${due ? `<span class="due-date ${due.cls}"><i data-lucide="clock" class="icon-sm" aria-hidden="true"></i> ${due.label}</span>` : ''}
        ${renderLockedBadge(task)}
        ${renderTagBadges(task.tags, TAG_BADGES_VISIBLE, task.priority)}
      </div>
      <div class="kanban-card__footer">
        ${renderAvatarStack(task.assigned_users ?? [], { size: 22 }) || '<span></span>'}
        ${/* Der Weiterschalt-Knopf ist reine Handlung: WO die Aufgabe steht,
              sagt ihre Spalte, nicht dieser Knopf. Bei `tasks: read` faellt er
              weg - zusammen mit dem Ziehen, das dieselbe Bewegung macht. */ ''}
        ${readOnly() ? '' : `
        <button class="kanban-card__status-btn" type="button"
                data-next-status="${next}" title="${esc(nextLabel)}" aria-label="${esc(nextName)}">
          <i data-lucide="${icon}" aria-hidden="true"></i><span class="kanban-card__status-verb">${esc(nextVerb)}</span>
        </button>`}
      </div>
    </div>`;
}

function renderKanban(container) {
  const listEl = container.querySelector('#task-list');
  if (!listEl) return;

  const cols = KANBAN_COLS();
  const grouped = {};
  for (const col of cols) grouped[col.status] = [];
  for (const t of filteredTasks()) {
    const column = kanbanColumnOf(t);
    if (grouped[column]) grouped[column].push(t);
    else grouped['open'].push(t);
  }

  const now = taskSortNow();
  for (const col of cols) {
    grouped[col.status].sort((a, b) => sortTasks(a, b, now));
  }

  // Bei aktiver Suche ohne Treffer wäre ein Board aus lauter „Keine Aufgaben"-
  // Spalten irreführend (wirkt wie ein leeres Modul statt wie ein leeres Such-
  // ergebnis). Stattdessen ein board-weiter Treffer-Empty analog zur Liste,
  // inkl. expliziter Zurücksetzen-Affordanz (Critique P3).
  const isFiltered   = state.searchQuery.trim().length > 0;
  const totalVisible = cols.reduce((n, c) => n + grouped[c.status].length, 0);
  if (isFiltered && totalVisible === 0) {
    listEl.replaceChildren();
    listEl.insertAdjacentHTML('beforeend', searchEmptyHTML({ query: state.searchQuery, resetAttrs: { 'data-tasks-reset-search': '' } }));
    if (window.lucide) window.lucide.createIcons({ el: listEl });
    wireTaskSearchReset(container, listEl);
    return;
  }

  const kanbanHtml = kanbanPagerHtml(cols, grouped) + kanbanBoardHtml(cols, grouped);
  listEl.replaceChildren();
  listEl.insertAdjacentHTML('beforeend', kanbanHtml);

  if (window.lucide) window.lucide.createIcons({ el: listEl });
  wireKanbanSortable(container);
  wireKanbanClicks(container);
  wireKanbanPager(container);
}

/**
 * MOBIL IST DAS BRETT EIN BLAETTERN, KEINE LAENGERE LISTE (R9 M2, A3 P2-7).
 *
 * Gemessen 390x844 vorher: die Spalten standen untereinander, „In Bearbeitung"
 * begann bei y=1561 - zwei Bildschirme Wischen bis zur zweiten Spalte. Unter
 * 640px legt tasks.css die Spalten nebeneinander in einen Scroll-Snap-Traeger,
 * eine Spalte je Seite. Die Punkte darueber sagen, wo man ist, und fuehren per
 * Tipp dorthin - der Spaltenkopf nennt Titel und Zahl, die Punkte nur die Lage.
 * Ab 640px sind sie ausgeblendet; dort stehen die Spalten ohnehin nebeneinander.
 *
 * DIE SEITE UEBERLEBT DAS NEUZEICHNEN. renderKanban() baut das Brett nach
 * jedem Spaltenwechsel neu, und ohne den Merker spraenge es danach auf die
 * erste Spalte zurueck - genau dann, wenn man in einer anderen arbeitet.
 */
let kanbanPage = null;
let kanbanPagerObserver = null;

/* PUNKTE -> TEXT-REITER (Critique R24, G2-Aufgaben-P3-4). Vier Punkte sagten
 * nur die Lage; welche Spalte "der dritte" ist, wusste nur, wer das Brett am
 * Desktop kannte (die Namen standen allein im aria-label). Jetzt nennt jeder
 * Reiter seine Spalte und ihre Zahl - "Offen 11", "In Bearbeitung 1" - wie
 * die Kapseln eines Segments; die Zeile scrollt, wenn eine Sprache sie
 * sprengt. `grouped` fehlt nur im Test, dann ohne Zahl. */
function kanbanPagerHtml(cols, grouped = null) {
  const current = cols.some((col) => col.status === kanbanPage) ? kanbanPage : cols[0]?.status;
  return `
    <div class="kanban-pager" role="group" aria-label="${esc(t('tasks.kanbanView'))}">
      ${cols.map((col) => `
      <button type="button" class="kanban-pager__tab" data-kanban-page="${col.status}"${col.status === current ? ' aria-current="true"' : ''}>
        <span>${esc(col.label)}</span>${grouped ? `<span class="kanban-pager__count">${grouped[col.status]?.length ?? 0}</span>` : ''}
      </button>`).join('')}
    </div>`;
}

function wireKanbanPager(container) {
  kanbanPagerObserver?.disconnect();
  kanbanPagerObserver = null;
  const board = container.querySelector('.kanban-board');
  const pager = container.querySelector('.kanban-pager');
  if (!board || !pager) return;

  const columnOf = (status) => board.querySelector(`.kanban-col[data-status="${status}"]`);
  const mark = (status) => {
    if (!status) return;
    kanbanPage = status;
    pager.querySelectorAll('[data-kanban-page]').forEach((dot) => {
      if (dot.dataset.kanbanPage === status) {
        dot.setAttribute('aria-current', 'true');
        // Die Reiterzeile scrollt, wenn sie breiter ist als das Telefon: der
        // aktuelle Reiter bleibt sichtbar - nur waagerecht in der Zeile
        // (kein scrollIntoView: das zoege auch die Seite senkrecht mit).
        const box = pager.getBoundingClientRect?.();
        const tab = dot.getBoundingClientRect?.();
        if (box && tab && typeof pager.scrollBy === 'function') {
          if (tab.left < box.left) pager.scrollBy({ left: tab.left - box.left });
          else if (tab.right > box.right) pager.scrollBy({ left: tab.right - box.right });
        }
      } else dot.removeAttribute('aria-current');
    });
  };
  // Relativ zur Lage im Traeger statt ueber offsetLeft: so stimmt es auch in
  // einer RTL-Sprache, wo die erste Spalte rechts steht.
  //
  // `scrollTo` AUF DIE ZIELLAGE, NICHT `scrollBy` UM DEN ABSTAND (R24): der
  // Traeger rastet mit `scroll-snap-stop: always`, und Chromium behandelt ein
  // weiches scrollBy wie einen Wisch - es hielt an der naechsten Spalte. Ein
  // Tipp auf "Erledigt" aus "Offen" landete in "In Bearbeitung" (gemessen
  // scrollLeft 370 statt 740). Eine absolute Lage waehlt die Spalte dort.
  const scrollToColumn = (status, behavior) => {
    const col = columnOf(status);
    if (!col) return;
    const delta = col.getBoundingClientRect().left - board.getBoundingClientRect().left;
    if (delta) board.scrollTo({ left: (board.scrollLeft || 0) + delta, behavior });
  };

  pager.addEventListener('click', (e) => {
    const dot = e.target.closest?.('[data-kanban-page]');
    if (!dot) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    scrollToColumn(dot.dataset.kanbanPage, reduce ? 'auto' : 'smooth');
    mark(dot.dataset.kanbanPage);
  });

  // Nur wenn das Brett wirklich blaettert (mobil) - am Desktop stehen alle
  // Spalten nebeneinander, und dort gibt es nichts nachzuziehen.
  if (board.scrollWidth <= board.clientWidth) return;
  if (kanbanPage) scrollToColumn(kanbanPage, 'auto');

  // `scrollsnapchange` meldet die Spalte, auf der der Traeger zur Ruhe kommt
  // (Chrome/Edge); Safari und Firefox kennen es nicht, dort zieht ein
  // IntersectionObserver die Punkte nach - schon waehrend des Wischens.
  if ('onscrollsnapchange' in window) {
    board.addEventListener('scrollsnapchange', (e) => mark(e.snapTargetInline?.dataset?.status));
  } else if (typeof IntersectionObserver === 'function') {
    kanbanPagerObserver = new IntersectionObserver((entries) => {
      const seen = entries.find((entry) => entry.isIntersecting);
      if (seen) mark(seen.target.dataset.status);
    }, { root: board, threshold: 0.6 });
    board.querySelectorAll('.kanban-col').forEach((col) => kanbanPagerObserver.observe(col));
  }
}

/**
 * Die Karten des Boards, gezogen ueber den projektweiten Sortable-Wrapper.
 *
 * VORHER STANDEN HIER ZWEI IMPLEMENTIERUNGEN: natives HTML5-DnD fuer die Maus
 * und eine eigene Touch-Simulation mit selbstgebautem Ghost-Element daneben.
 * Die Touch-Haelfte war der Grund fuer #808 - sie hatte eine Schwelle, aber die
 * falsche Sorte: acht Pixel Weg und KEINE Zeit. Wer auf dem Telefon ueber einer
 * Karte scrollte, hatte die acht Pixel nach einem Wimpernschlag zusammen, und
 * `preventDefault()` nahm der Geste danach das Scrollen weg. Die Karte fuhr mit.
 *
 * Der Wrapper macht seit jeher genau die Unterscheidung, die der Melder
 * vorgeschlagen hat: `delay: 120` mit `delayOnTouchOnly` - halten greift,
 * Wischen bleibt Scrollen, und die Maus zieht unveraendert sofort.
 *
 * ZWEI DINGE, DIE DIE UMSTELLUNG MITTRAGEN MUSSTE:
 *
 * 1. Der Drop haengt an mehr als der Geste. Zwischen den Spalten liegt ein
 *    Statuswechsel, und die vierte Spalte ist gar kein Status, sondern die
 *    Ablage (#688). Beides entscheidet unveraendert `runColumnMove` - der eine
 *    Weg, den auch der Weiterschalt-Knopf geht. Hier wird nur noch die Spalte
 *    abgelesen.
 * 2. `sort: false`. Das Board speichert KEINE Reihenfolge innerhalb einer
 *    Spalte, und was es nicht speichert, darf es nicht anbieten: eine
 *    umsortierte Karte bliebe sonst an ihrem neuen Platz liegen, bis
 *    irgendetwas anderes neu zeichnet. Zwischen den Spalten bleibt der Zug
 *    erlaubt - genau das ist `sort: false` mit `group`.
 */
let kanbanSortables = [];

function destroyKanbanSortables() {
  kanbanSortables.forEach((inst) => { try { inst.destroy(); } catch { /* schon abgeraeumt */ } });
  kanbanSortables = [];
}

/**
 * Das Brett als Markup - eine reine Funktion, damit messbar ist, WAS bei einem
 * gegebenen Zustand herauskommt (#1250).
 *
 * DER SPALTENKOPF IST EIN KNOPF, keine anklickbare Ueberschrift - dieselbe
 * Begruendung wie bei den Listengruppen (#812): nur so kennt ihn die Tastatur,
 * und nur so kann `aria-expanded` den Zustand ueberhaupt melden. Der Zaehler
 * steht wie dort NEBEN dem Knopf und nicht darin: eine zugeklappte Spalte muss
 * sagen koennen, wie viel sie verbirgt, sonst klappt man sie zum Nachsehen
 * wieder auf.
 *
 * DER KOERPER WIRD VERSTECKT, NICHT WEGGELASSEN, und das ist der Unterschied
 * zur Liste: `aria-controls` braucht ein Ziel, das es gibt. Die Ablegezone
 * verschwindet damit trotzdem aus der Bedienung - `hidden` nimmt sie aus dem
 * Baum, und `wireKanbanSortable` ueberspringt sie zusaetzlich, weil ein
 * unsichtbares Ziel fuer SortableJS sonst ein gueltiges bleibt.
 */
/**
 * EINE SPALTE ZEIGT HOECHSTENS KANBAN_COL_CAP KARTEN (Critique R22, D17/D22).
 * "Offen" trug im Seed eines Haushalts mit Vorlauf 158 Karten untereinander -
 * eine Spalte, durch die niemand mehr blaettert, und jede Karte kostete beim
 * Aufbau Knoten und Zeichen. Darunter steht "N weitere anzeigen"; der Tipp
 * zeigt die ganze Spalte, bis die Seite verlassen wird (`kanbanColsShown`).
 * Die Zahl im Spaltenkopf zaehlt weiter alle Karten, und das Ziehen in die
 * Spalte bleibt moeglich - die neue Karte haengt sich an.
 */
const KANBAN_COL_CAP = 50;
const kanbanColsShown = new Set();

function showWholeKanbanCol(status) {
  kanbanColsShown.add(status);
}

function kanbanColCards(status, tasks) {
  if (kanbanColsShown.has(status) || tasks.length <= KANBAN_COL_CAP) {
    return tasks.map((task) => renderKanbanCard(task)).join('');
  }
  const rest = tasks.length - KANBAN_COL_CAP;
  return tasks.slice(0, KANBAN_COL_CAP).map((task) => renderKanbanCard(task)).join('') + `
            <button type="button" class="kanban-col__more" data-kanban-more="${status}">
              ${esc(t('tasks.kanbanShowMore', { count: rest }))}
            </button>`;
}

function kanbanBoardHtml(cols, grouped) {
  return `
    <div class="kanban-board">
      ${cols.map((col) => {
        const collapsed = isKanbanColCollapsed(col.status);
        // DIE LEERE ABLAGE NIMMT KEIN VIERTEL (Critique R24, G2-Aufgaben-P3-1):
        // "Archiviert" ohne Karte stand 280px breit mit "Keine Aufgaben" neben
        // drei arbeitenden Spalten. Leer ist sie am Desktop nur so breit wie
        // ihr Kopf (`.kanban-col--vacant`, tasks.css) - und bleibt Ablageziel.
        const vacant = col.status === 'archived' && !grouped[col.status].length;
        const bodyId = `kanban-col-${col.status}`;
        return `
        <div class="kanban-col${collapsed ? ' kanban-col--collapsed' : ''}${vacant ? ' kanban-col--vacant' : ''}" data-status="${col.status}">
          <div class="kanban-col__header">
            <button type="button" class="kanban-col__toggle" data-kanban-toggle="${col.status}"
                    aria-expanded="${collapsed ? 'false' : 'true'}" aria-controls="${bodyId}"
                    title="${collapsed ? t('tasks.kanbanColExpand') : t('tasks.kanbanColCollapse')}">
              <i data-lucide="chevron-down" aria-hidden="true"
                 class="list-group__chevron${collapsed ? ' list-group__chevron--collapsed' : ''}"></i>
              <span class="kanban-col__title" style="color:${col.colorVar.startsWith('--') ? `var(${col.colorVar})` : col.colorVar}">
                ${col.label}
              </span>
            </button>
            <span class="kanban-col__count">${grouped[col.status].length}</span>
            ${/* Die Archiv-Aktion ist eine Zeilenaktion (Kanon), kein 44px-Knopf:
                * der hob den Erledigt-Kopf 20px ueber seine Nachbarn (A3 P2-1). */ ''}
            ${col.status === 'done' && grouped.done.length && !readOnly()
              ? rowActionHtml({
                icon: 'archive',
                label: t('tasks.kanbanArchiveDone'),
                className: 'kanban-col__action',
                attrs: { 'data-kanban-archive-done': true, title: t('tasks.kanbanArchiveDone') },
              })
              : ''}
          </div>
          <div class="kanban-col__body" id="${bodyId}" data-drop-zone="${col.status}"${collapsed ? ' hidden' : ''}>
            ${grouped[col.status].length
              ? kanbanColCards(col.status, grouped[col.status])
              : `<div class="kanban-col__empty">
                   <span class="kanban-col__empty-idle">${t('tasks.kanbanColEmpty')}</span>
                   <span class="kanban-col__empty-drop">${t('tasks.kanbanDropHint')}</span>
                 </div>`}
          </div>
        </div>
      `;
      }).join('')}
    </div>`;
}

/**
 * „Alles Erledigte ablegen" am Kopf der Erledigt-Spalte (#1250).
 *
 * Es gehen genau die Karten, die die Spalte gerade zeigt - samt Such- und
 * Filtereinschraenkung -, nicht „alles mit Status erledigt" auf dem Server.
 * Was jemand anderes erledigt, waehrend das Brett offen ist, bleibt liegen,
 * bis es zu sehen war. Die Rueckfrage steht davor, weil der Rueckweg eine
 * Karte nach der anderen waere.
 */
async function archiveDoneColumn(container) {
  const ids = filteredTasks().filter((task) => kanbanColumnOf(task) === 'done').map((task) => task.id);
  if (!ids.length) return;
  const ok = await confirmModal(t('tasks.kanbanArchiveDoneConfirm'), {
    confirmLabel: t('tasks.kanbanArchiveDoneAction'),
  });
  if (!ok) return;
  await archiveTaskIds(ids, container);
  // Die Rueckfrage gibt den Fokus beim Schliessen zurueck, das Neuzeichnen
  // nimmt den Knopf dann weg - ohne das landete er auf document.body.
  refocusAfterRender();
}

function wireKanbanSortable(container) {
  const board = container.querySelector('.kanban-board');
  if (!board) return;
  // Das Ziehen IST der Spaltenwechsel (runColumnMove -> PATCH /tasks/:id/status).
  // Ohne diesen Riegel blieb die Geste als einziger Schreibweg der Seite offen,
  // nachdem der Knopf daneben verschwunden war.
  if (readOnly()) { destroyKanbanSortables(); return; }
  // renderKanban() baut die Spalten bei jedem Zug neu. Ohne das Abraeumen
  // haengen die alten Instanzen an Knoten, die es nicht mehr gibt.
  destroyKanbanSortables();

  board.querySelectorAll('[data-drop-zone]').forEach((zone) => {
    // Eine zugeklappte Spalte ist kein Ziel (#1250). `hidden` nimmt sie aus der
    // Anzeige, aber SortableJS urteilt nicht darueber: eine Instanz auf einem
    // versteckten Knoten nimmt eine Karte weiterhin entgegen, und sie
    // verschwindet dann in einer Spalte, die niemand sieht.
    if (isKanbanColCollapsed(zone.dataset.dropZone)) return;
    makeSortable(zone, {
      // Ohne `draggable` waeren auch der Leerzustands-Hinweis und alles andere
      // im Spaltenkoerper ziehbar.
      draggable: '.kanban-card',
      // DER WEITERSCHALT-KNOPF WIRD NICHT ZUM GRIFF. Der alte Touch-Handler nahm
      // ihn ausdruecklich aus (`e.target.closest('[data-next-status]')`), und
      // beim Umstellen ging genau diese Zeile verloren: ohne Filter kennt
      // SortableJS nur `a` und `img`, also haette ein Druck auf den Knopf, der
      // laenger als 120 ms dauert und dabei fuenf Pixel wandert, die Karte
      // aufgenommen statt sie weiterzuschalten - und sie womoeglich in einer
      // anderen Spalte abgelegt. Der Knopf ist zugleich der Tastaturweg des
      // Boards; er darf am wenigsten von allem zur Drag-Flaeche werden.
      //
      // Der Titel bleibt greifbar: an ihm nimmt man die Karte auf, das war
      // vorher so und ist die einzige grosse Flaeche, die dafuer taugt.
      filter: '[data-next-status]',
      group: 'kanban-board',
      sort: false,
      onEnd: (evt) => {
        const column = evt.to?.dataset.dropZone;
        const task = state.tasks.find((t) => String(t.id) === String(evt.item?.dataset.taskId));
        if (!column || !task || kanbanColumnOf(task) === column) return;
        runColumnMove(task, column, container);
      },
    }).then((inst) => { if (inst) kanbanSortables.push(inst); })
      .catch(() => { /* ohne SortableJS bleibt der Weiterschalt-Knopf jeder Karte */ });
  });
}

/**
 * Die Klicks des Boards: Weiterschalten und Kartendetails.
 *
 * Sie standen bis #808 im Drag-Verdrahter, weil beides am selben Board hing.
 * Der Test auf eine Karte lief ueber `[draggable]` - ein Attribut, das der
 * Wrapper nicht mehr setzt. Ein Selektor, der die Karte an ihrer Ziehbarkeit
 * erkennt, haette die Details beim Umstellen lautlos verschlossen.
 */
function wireKanbanClicks(container) {
  const board = container.querySelector('.kanban-board');
  if (!board) return;

  board.addEventListener('click', async (e) => {
    // Der Spaltenkopf zuerst (#1250). Er liegt ausserhalb der Karten, faellt
    // also ohnehin nicht auf sie durch - er steht hier vorn, weil er die
    // billigste Antwort ist und das Brett neu zeichnet, bevor irgendein
    // Nachladen anlaeuft. Und er gilt AUCH bei `tasks: read`: Zuklappen aendert
    // nichts an den Daten, es ist eine Ansichtssache.
    const colToggle = e.target.closest('[data-kanban-toggle]');
    if (colToggle) {
      toggleKanbanCol(colToggle.dataset.kanbanToggle);
      renderKanban(container);
      return;
    }

    // Die ganze Spalte zeigen (KANBAN_COL_CAP). Der Fokus geht auf die erste
    // nachgeladene Karte, nicht zurueck an den Anfang des Bretts: der Knopf,
    // auf dem er stand, gibt es danach nicht mehr.
    const more = e.target.closest('[data-kanban-more]');
    if (more) {
      const status = more.dataset.kanbanMore;
      showWholeKanbanCol(status);
      renderKanban(container);
      container.querySelector(`.kanban-col[data-status="${CSS.escape(status)}"] .kanban-card:nth-child(${KANBAN_COL_CAP + 1}) .kanban-card__title`)?.focus();
      return;
    }

    if (e.target.closest('[data-kanban-archive-done]')) {
      if (readOnly()) return;
      await archiveDoneColumn(container);
      return;
    }

    const statusBtn = e.target.closest('[data-next-status]');
    // Bei `tasks: read` gibt es den Knopf nicht mehr; taucht er doch auf (per
    // Devtools), faellt der Klick bewusst DURCH auf die Karte und oeffnet die
    // Leseansicht - der Weg, den die Karte an dieser Stelle ohnehin anbietet.
    if (statusBtn && !readOnly()) {
      e.stopPropagation();
      const card = statusBtn.closest('.kanban-card[data-task-id]');
      if (!card) return;
      const task = state.tasks.find((t) => String(t.id) === String(card.dataset.taskId));
      if (!task) return;
      // Der Knopf einer abgelegten Karte holt zurueck, statt weiterzuschalten -
      // sein data-next-status traegt dann den Status, den die Aufgabe behalten hat.
      await runColumnMove(task, statusBtn.dataset.nextStatus, container);
      return;
    }

    const card = e.target.closest('.kanban-card[data-task-id]');
    if (!card) return;
    try {
      const [task, reminder] = await Promise.all([
        loadTaskForEdit(card.dataset.taskId),
        loadReminderForTask(card.dataset.taskId),
      ]);
      openTaskView(task, reminder, container);
    } catch (err) {
      window.yuvomi.showToast(t('tasks.loadError'), 'danger');
    }
  });
}

// --------------------------------------------------------
// Verlauf (#791)
//
// Die dritte Ansicht neben Liste und Board, und die einzige, die keine Aufgaben
// zeigt, sondern Vorgänge: wer wann was abgehakt hat. Sie hängt an demselben
// `#task-list` wie die beiden anderen - eine zweite Fläche daneben hieße, dass
// jede Änderung am Seitenlayout an zwei Stellen nachgezogen werden muss.
//
// SIE BEGINNT LEER. Aufgezeichnet wird seit der Migration, und was davor
// abgehakt wurde, hat niemand aufgeschrieben. Der Leerzustand sagt das, statt
// „nichts erledigt" zu behaupten - das wäre für einen Haushalt, der seit Monaten
// Aufgaben abhakt, schlicht gelogen.
// --------------------------------------------------------

/**
 * Einträge nach dem Kalendertag der Anzeigezone bündeln.
 *
 * Über `zonedDateKey` und nicht über `completed_at.slice(0, 10)`: der
 * gespeicherte Zeitpunkt ist UTC, und ein Haken um 23:30 Ortszeit landete damit
 * westlich von UTC unter dem Tag danach - dieselbe Falle, gegen die
 * `toLocalDateKey()` in der ganzen App steht.
 */
function groupHistoryByDay(entries) {
  const groups = [];
  const index = new Map();
  for (const entry of entries) {
    const day = zonedDateKey(entry.completed_at);
    if (!index.has(day)) {
      index.set(day, { day, entries: [] });
      groups.push(index.get(day));
    }
    index.get(day).entries.push(entry);
  }
  return groups;
}

/**
 * Ein Vorgang: wer, was, wann.
 *
 * Auf der geteilten Zeilen-Grammatik (styles/list-row.css) und mit demselben
 * Avatar wie ueberall sonst - `renderAvatarStack` traegt schon die Frage, ob
 * Bild oder Initialen, und welche Textfarbe auf dieser Nutzerfarbe lesbar ist.
 * Ein eigener Avatar hier haette dieselbe Kontrastrechnung ein zweites Mal
 * anstellen muessen, und die erste hat sie beim Avatar der Mitglieder bereits
 * einmal falsch gehabt.
 */
/**
 * Die Personenauswahl beim Abhaken: „wer hat das getan" (#1205).
 *
 * ZWEITES ZIEL STATT ZWEITER BEDEUTUNG FUER DEN HAKEN. Der Haken hakt ab wie
 * immer, ein Tipp, unveraendert - das ist der haeufige Fall und er darf nicht
 * teurer werden. Wer jemand anderen nennen will, tippt daneben. Die beiden
 * verworfenen Alternativen scheiterten je an einer Haelfte davon: ein
 * Long-Press auf dem Haken gibt es am Schreibtisch nicht und findet niemand
 * ohne Hinweis, und nur im Aufgaben-Popover zu fragen macht aus dem einen Tipp
 * am Wandtablett drei - also genau das, wogegen #1205 gebaut ist.
 *
 * ER ERSCHEINT NUR, WO ER EINE FRAGE BEANTWORTET. Ein Menue mit einem einzigen
 * Eintrag fragt nichts, also braucht es zwei Personen - im Solo-Haushalt sind
 * das nie zwei. Gemessen wird das an der geladenen Mitgliederliste und NICHT an
 * `isSoloHousehold()` wie beim Personenfilter darunter: beide Zahlen zaehlen
 * dieselben Menschen, aber nur diese hier ist die Bedingung, an der es wirklich
 * haengt (und nur sie stimmt auch, solange `/meta/options` noch unterwegs ist).
 * Die zusaetzliche Abfrage stand hier zuerst und fiel wieder raus, weil keine
 * Mutation sie rot bekam - ein Zweig, den kein Test halten kann, ist kein
 * Schutz, sondern nur eine zweite Stelle, die spaeter auseinanderlaufen kann.
 *
 * An einer bereits erledigten oder abgelegten Aufgabe gibt es nichts zu
 * benennen: die Angabe haengt am UEBERGANG nach „erledigt", und der hat hier
 * schon stattgefunden. Korrigiert wird sie darum auch nicht hier, sondern indem
 * man das Abhaken zuruecknimmt und neu abhakt - denselben Weg gehen die Punkte.
 */
/**
 * DIE AUFGABE STEHT AM PANEL, DIE PERSON AM EINTRAG. `data-id` ist im
 * delegierten Handler dieser Seite durchgehend die Aufgaben-ID; ein Eintrag,
 * der dort die Person hineinschriebe, waere dieselbe Schreibweise mit zwei
 * Bedeutungen. Das Panel traegt die Aufgabe ohnehin schon in seiner ID - also
 * liest der Handler sie von dort, und beide Seiten teilen sich dieses eine
 * Praefix statt zweier Zeichenketten, die auseinanderlaufen koennen.
 */
const DOER_PANEL_PREFIX = 'task-doer-';

/**
 * Handelt gerade ein Wandtablett (#1209)?
 *
 * DIE FRAGE IST NICHT „darf ich schreiben", SONDERN „bin ich jemand". An einem
 * Display ist „ich" niemand: das Konto ist kein Haushaltsmitglied, verdient
 * keine Punkte und hat nichts getan. Ein Haken, der ohne Nachfrage abhakt,
 * schriebe also eine Erledigung auf ein Geraet - deshalb haengt hier eine
 * andere Bedienung dran und nicht nur ein anderes Recht.
 */
function actingAsDisplay() {
  return state.user?.access_scope === 'display';
}

function doerPanelTaskId(el) {
  const panel = el.closest?.('.popover-menu');
  if (!panel?.id?.startsWith(DOER_PANEL_PREFIX)) return null;
  const id = Number(panel.id.slice(DOER_PANEL_PREFIX.length));
  return Number.isInteger(id) ? id : null;
}

function renderDoerPicker(task, isDone, archived) {
  if (isDone || archived) return '';
  // AM TABLETT IST DIESE AUSWAHL DER EINE ERLAUBTE SCHREIBWEG (#1209), fuer
  // einen MENSCHEN mit `tasks: read` ist sie eine reine Handlung und faellt weg
  // - sie zeigt keinen Zustand, den der Haken daneben nicht schon traegt. Die
  // Reihenfolge ist deshalb nicht beliebig: `actingAsDisplay()` zuerst, sonst
  // naehme die Modulregel dem Geraet genau die Funktion, fuer die es haengt.
  if (!actingAsDisplay() && readOnly()) return '';
  const tablett = actingAsDisplay();
  // AM TABLETT IST DIESE AUSWAHL DER EINZIGE WEG, und deshalb gilt die
  // Zwei-Personen-Schwelle dort nicht. Fuer einen Menschen ist der Picker ein
  // ZWEITES Ziel neben dem Haken: hakt er selbst ab, braucht er ihn nie, und in
  // einem Haushalt mit einer Person gaebe es ohnehin nichts zu waehlen. Am
  // Display gibt es kein „selbst" - auch die einzige Person des Haushalts muss
  // benannt werden, sonst traegt der Verlauf ein Geraet als Erledigerin.
  const members = tablett ? (state.displayPeople ?? []) : (state.users ?? []);
  if (!tablett && members.length < 2) return '';
  if (tablett && members.length === 0) return '';
  return popoverMenuHtml({
    id: `${DOER_PANEL_PREFIX}${task.id}`,
    // DERSELBE SCHLUESSEL FUER BEIDE, und das ist kein Sparen am falschen Ende.
    // „Wer hat X erledigt?" ist am Tablett genau die Frage, die der Knopf
    // stellt - er hakt ab, indem er sie beantworten laesst. Ein zweiter
    // Schluessel haette denselben Satz in 24 Sprachen ein zweites Mal gekostet,
    // und zwei Schluessel mit einem Wortlaut laufen frueher oder spaeter
    // auseinander.
    label: t('tasks.doneByPick', { title: task.title }),
    // AM TABLETT TRAEGT DIESER KNOPF DEN HAKEN - er ERSETZT den Statusknopf,
    // er steht nicht daneben. Zwei Knoepfe waeren zwei Angebote fuer dieselbe
    // Handlung, und eines davon fuehrte in eine 403.
    icon: tablett ? 'check' : 'user-round-check',
    triggerClass: tablett
      ? 'task-status-btn task-status-btn--open task-status-btn--pick check-ring'
      : 'btn btn--ghost btn--icon btn--icon-sm task-doer-btn',
    items: members.map((u) => ({
      action: 'pick-doer', id: u.id, label: u.display_name, icon: 'user-round',
    })),
    // Je Zeile ein Menue, geoeffnet fast nie: die Eintraege entstehen erst
    // beim Oeffnen (R22, D22; popover-menu.js `defer`).
    defer: true,
  });
}

/**
 * Wen eine Verlaufszeile nennt. Ein Eintrag ohne Person kommt aus zwei
 * Richtungen: die Person hat den Haushalt verlassen, oder der CalDAV-Sync hat
 * einen auf dem Telefon gesetzten Haken uebernommen und weiss nicht, von wem
 * (#1836) - "Nicht mehr im Haushalt" waere fuer den zweiten Fall falsch.
 */
function historyPersonLabel(entry) {
  if (entry.person_name) return entry.person_name;
  return entry.source === 'caldav' ? t('tasks.historyViaSync') : t('tasks.historyUnknownMember');
}

/**
 * DER VERLAUF NENNT, WER ES GETAN HAT (#1205). `person_*` ist die benannte
 * erledigende Person und ohne Benennung die abhakende - der Server loest das in
 * EINEM Ausdruck auf, damit die Rueckfallregel nicht in jedem Renderer noch
 * einmal steht, und filtert nach demselben Ausdruck. Wer abgehakt hat, faellt
 * damit nicht unter den Tisch: unterscheiden sich die beiden, steht es in der
 * Metazeile daneben. Es wegzulassen waere die teurere Auskunft - „Lea hat
 * aufgeraeumt" liest sich sonst wie Leas eigener Eintrag, obwohl Mama ihn
 * gesetzt hat.
 */
function renderHistoryEntry(entry) {
  const name = historyPersonLabel(entry);
  const tickedBy = entry.done_by_user_id && entry.done_by_user_id !== entry.user_id
    ? (entry.user_name || t('tasks.historyUnknownMember'))
    : null;
  const avatar = renderAvatarStack(
    [{ display_name: name, color: entry.person_color, avatar_data: entry.person_avatar }],
    { size: 32, maxVisible: 1 },
  );
  // Der Avatar traegt hier NICHTS bei, was nicht daneben stuende: der Name
  // steht als Text in der Metazeile. Ohne aria-hidden liest die Sprachausgabe
  // „AJ ... Alex Johnson" - derselbe Mensch zweimal, einmal als Kuerzel.
  //
  // LISTE + DETAIL (#1550): die Zeile ist eine Zeile des Bausteins wie eine
  // Aufgabe in der Liste. `data-md-id` ist die AUFGABE, nicht der Vorgang -
  // `?open=` nennt in der ganzen App eine Aufgabe, und eine Aufgabe ist
  // hoechstens einmal erledigt (uniq_task_completion), also traegt keine
  // zweite Zeile dieselbe ID. `data-task-id` laesst das Loeschen aus der
  // Spalte die Zeile sofort ausblenden (taskRowsIn in task-detail.js), wie in
  // der Liste. Die Zeile ist selbst der Knopf, also braucht sie kein
  // `data-md-focus`: Pfeile, Enter und Esc landen auf ihr.
  return `
    <button type="button" class="list-row history-row" data-history-task="${entry.task_id}" data-md-id="${entry.task_id}" data-task-id="${entry.task_id}">
      <span class="history-row__avatar" aria-hidden="true">${avatar}</span>
      <span class="list-row__main history-row__main">
        <span class="list-row__name">${esc(entry.title)}</span>
        <span class="list-row__meta">
          ${esc(name)}${tickedBy ? ` <span class="history-row__by">${esc(t('tasks.historyTickedBy', { name: tickedBy }))}</span>` : ''}${entry.is_recurring
            ? ` <i data-lucide="repeat" class="icon-sm" aria-hidden="true"></i>` : ''}
        </span>
      </span>
      <time class="history-row__time" datetime="${esc(entry.completed_at)}">${esc(formatTime(entry.completed_at))}</time>
    </button>`;
}

/** Die Personenauswahl - „Alle" plus je ein Mitglied.
 *
 * EINE PERSONENZEILE (Critique R24 G2-Quer-P2-1): dieselbe Zeile wie im
 * Filterblatt und in den Belohnungen (`personChipsHtml`, utils/filter-sheet.js) -
 * Chips mit Scheibe und Vorname, "Alle" als Text. Bis R24 stand hier der alte
 * Umschalter-Dialekt `.group-toggle` (den tasks.js fuer die Ansicht laengst
 * ersetzt hatte): am Desktop in eine halbe Breite gekappt, "Leo Joh..."
 * abgeschnitten, mobil nur Avatar-Kuerzel ohne Namen (#1068 musste den Namen
 * deshalb ins aria-label retten). Die Zeile scrollt erst, wenn sie nicht passt.
 *
 * ZWEI FELDNAMEN FUER DIESELBE FARBE: `state.users` kommt aus
 * `/tasks/meta/options` und heisst dort `avatar_color` - das liest der
 * Baustein selbst. Ein Haushalt aus einer Person braucht die Auswahl nicht. */
function renderHistoryPeople() {
  if (isSoloHousehold()) return '';
  return personChipsHtml({
    filter: 'history-user',
    label: t('tasks.historyPersonFilter'),
    people: state.users,
    isActive: (u) => state.history.userId === u.id,
    all: { label: t('common.all'), active: state.history.userId === null },
    className: 'page-chip-row history-people',
  });
}

/** Die Personen-Chips verdrahten - beide Zweige von renderHistory zeigen sie. */
function wireHistoryPeople(root, container) {
  const people = root.querySelector('.history-people');
  // Die Reihe scrollt, sobald sie nicht passt - in der Listenbahn neben dem
  // Detail (#1550, 420-520px) schon mit vier Mitgliedern. Ohne Anriss saehe
  // sie dort vollstaendig aus (DESIGN.md, Scroll-Affordanz).
  wireScrollFade(people);
  root.querySelectorAll('[data-filter="history-user"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.value;
      state.history.userId = raw === '' ? null : Number(raw);
      loadHistory(container);
    });
  });
}

function renderHistory(container, { afterWrite = false, quiet = false } = {}) {
  const listEl = container.querySelector('#task-list');
  if (!listEl) return;
  // Die Reihenfolge VOR dem Neuzeichnen - fuer das Weiterruecken der Spalte,
  // wie in der Liste (syncHistoryPane).
  const orderBefore = mdRowIds(listEl);

  if (state.history.error) {
    // Die Personenauswahl bleibt STEHEN. Ohne sie war ein Fehler unter einem
    // aktiven Personenfilter eine Sackgasse: „Erneut versuchen" schickte
    // dieselbe scheiternde Abfrage los, und es gab kein „Alle", auf das man
    // haette ausweichen koennen.
    listEl.replaceChildren();
    listEl.insertAdjacentHTML('beforeend', renderHistoryPeople());
    const errorBox = document.createElement('div');
    listEl.appendChild(errorBox);
    mountLoadError(errorBox, {
      title: t('tasks.historyLoadError'),
      description: t('common.loadErrorDescription'),
      error: state.history.error,
      retryLabel: t('common.retry'),
      onRetry: () => loadHistory(container),
    });
    wireHistoryPeople(listEl, container);
    if (window.lucide) window.lucide.createIcons({ el: listEl });
    syncHistoryPane(listEl, orderBefore, { afterWrite, quiet });
    return;
  }

  const { entries, hasMore } = state.history;
  const body = entries.length
    ? groupHistoryByDay(entries).map(({ day, entries: dayEntries }) => `
        <div class="task-group list-group">
          <h2 class="list-group__title">
            <span>${esc(historyDayLabel(day))}</span>
            <span class="list-group__count">${dayEntries.length}</span>
          </h2>
          <div class="row-carrier">${dayEntries.map(renderHistoryEntry).join('')}</div>
        </div>`).join('')
    // Ein Leerzustand ohne Anlegen-Knopf: „erledige etwas" ist keine Handlung,
    // die dieser Bildschirm anbieten kann, und der Hinweis erklärt stattdessen,
    // warum hier auch in einem gut geführten Haushalt nichts stehen kann.
    : emptyStateHTML({
      icon: 'history',
      title: state.history.userId === null ? t('tasks.historyEmptyTitle') : t('tasks.historyEmptyPersonTitle'),
      description: t('tasks.historyEmptyDescription'),
      // Der Hinweis erklaert, warum der Verlauf des HAUSHALTS leer sein kann,
      // obwohl seit Monaten abgehakt wird. Unter einem Personenfilter erklaert
      // er die falsche Sache: dort ist die Antwort schlicht, dass diese Person
      // nichts abgehakt hat.
      hint: state.history.userId === null ? t('tasks.historyEmptyHint') : undefined,
    });

  listEl.replaceChildren();
  listEl.insertAdjacentHTML('beforeend', `
    ${renderHistoryPeople()}
    ${body}
    ${hasMore ? `<div class="history-more">
      <button type="button" class="btn btn--secondary" id="history-more">${t('tasks.historyLoadMore')}</button>
    </div>` : ''}
  `);
  if (window.lucide) window.lucide.createIcons({ el: listEl });
  stagger(listEl.querySelectorAll('.history-row'), { host: listEl });

  wireHistoryPeople(listEl, container);
  listEl.querySelector('#history-more')?.addEventListener('click', (e) => {
    // Kein Zuruecksetzen noetig und keins moeglich: `loadHistory` faengt seinen
    // Fehler selbst ab und wirft nie, und danach baut `renderHistory` die
    // Flaeche samt diesem Knopf neu auf - der Spinner geht mit ihm.
    btnLoading(e.currentTarget);
    loadHistory(container, { append: true });
  });
  listEl.querySelectorAll('[data-history-task]').forEach((row) => {
    row.addEventListener('click', () => openHistoryEntry(row.dataset.historyTask, row, container));
  });
  syncHistoryPane(listEl, orderBefore, { afterWrite, quiet });
}

/**
 * Ein Verlaufseintrag fuehrt zu seiner Aufgabe - der einzige Weg von hier weg.
 *
 * DERSELBE WEG WIE DER TITEL EINER AUFGABE IN DER LISTE (#1550): ab der
 * Schwelle waehlt der Klick die Zeile aus und die Aufgabe steht rechts in der
 * Spalte, darunter geht ihr Blatt auf (openTaskSheet ueber `openNarrow`).
 * Bis dahin oeffnete der Verlauf das Blatt auf jeder Breite selbst, und neben
 * der 720px-Bahn blieb die rechte Haelfte leer.
 */
function openHistoryEntry(id, trigger, container) {
  if (taskMd) taskMd.open(id, trigger);
  else openTaskSheet(id, container);
}

/**
 * Verlauf laden. `append` hängt die nächste Seite an, alles andere fängt vorn
 * an - ein Personenwechsel darf keine Mischung aus zwei Abfragen stehen lassen.
 *
 * `afterWrite`: nachgeladen, weil etwas geschrieben wurde (renderTaskList) -
 * die Spalte zieht dann nach (syncHistoryPane); `quiet`: die Aenderung kam
 * aus der Spalte selbst, sie zeigt sie schon.
 */
async function loadHistory(container, { append = false, afterWrite = false, quiet = false, beforeRender = null } = {}) {
  // Ein zweiter Aufruf, waehrend einer laeuft, WARTET auf den ersten und faehrt
  // dann selbst - er wird nicht verworfen. Ein blosses `return` hier hatte den
  // Klick auf ein Personen-Chip stillschweigend geschluckt: `userId` war schon
  // umgestellt, geladen wurde nichts, und ohne ein abschliessendes Zeichnen
  // blieb die alte Liste unter dem neu markierten Chip stehen.
  while (state.history.loading) {
    // eslint-disable-next-line no-await-in-loop
    await state.history.loading;
  }
  let release;
  state.history.loading = new Promise((r) => { release = r; });
  const params = new URLSearchParams({ limit: '50' });
  if (state.history.userId !== null) params.set('user_id', String(state.history.userId));
  if (append && state.history.cursor) {
    params.set('before_at', state.history.cursor.before_at);
    params.set('before_id', String(state.history.cursor.before_id));
  }
  try {
    const res = await api.get(`/tasks/completions?${params}`);
    state.history.entries = append ? [...state.history.entries, ...(res.data ?? [])] : (res.data ?? []);
    state.history.hasMore = !!res.has_more;
    state.history.cursor = res.next_cursor ?? null;
    state.history.error = null;
  } catch (err) {
    console.error('[Tasks] Verlauf-Ladefehler:', err);
    state.history.error = err;
    if (!append) { state.history.entries = []; state.history.hasMore = false; state.history.cursor = null; }
  } finally {
    state.history.loading = null;
    release();
    // `beforeRender` (setViewMode): stellt den Kopf im selben Task um, in dem
    // der Verlauf zeichnet - oder sagt `false`, wenn inzwischen eine andere
    // Ansicht gewaehlt ist.
    if (!beforeRender || beforeRender() !== false) renderHistory(container, { afterWrite, quiet });
  }
}

// --------------------------------------------------------
// Partielle DOM-Updates
// --------------------------------------------------------

/** So viele Zeilen bekommen ihre Zeichen sofort - mehr stehen auf keinem Bildschirm. */
const ICON_ROWS_NOW = 30;

/**
 * DIE ZEICHEN DER LISTE KOMMEN IN SICHT-REIHENFOLGE (R20, Re-Critique
 * 2026-10-17 a6 P2). Jede Zeile traegt mehrere Lucide-Platzhalter; bei 200
 * Aufgaben ersetzte `createIcons` rund tausend davon im Frame des Wechsels
 * (210 ms bei 4x CPU). Die ersten ICON_ROWS_NOW Zeilen - der Bildschirm und
 * mehr - bekommen ihre Zeichen sofort, der Rest danach in Happen je Task.
 * Seit R22 (D22) je ZEILE statt je Gruppe und als geteilter Baustein
 * (`drawIconsInSightOrder`, utils/ux.js): eine Gruppe mit 120 Aufgaben war
 * sonst ein einziger Happen im Frame des Wechsels.
 */
function drawTaskIcons(listEl) {
  drawIconsInSightOrder(listEl, { rowSelector: '.swipe-row', rowsNow: ICON_ROWS_NOW });
}

function renderTaskList(container, { paneQuiet = false } = {}) {
  // Der Modus steht an der Seitenwurzel (`.is-selecting`, wie in den
  // Kontakten): die Shell nimmt daran Kapsel und FAB weg (layout.css,
  // "Auswahlmodus"), die Zeilen ihren Wisch-Pfeil.
  container.querySelector('.tasks-page')?.classList.toggle('is-selecting', state.bulkSelectMode);
  // Gruppieren und Auswahl entscheiden, ob es eine Handordnung gibt.
  syncSortMode(container);
  // VOR dem Ladefehler der Aufgaben: der Verlauf hat seinen eigenen Bestand und
  // seinen eigenen Fehler. Ein gescheitertes `/tasks` sagt nichts darüber, ob
  // die Vorgänge zu haben sind - stünde die Weiche danach, zeigte der Verlauf
  // den Fehler einer Abfrage, die er gar nicht braucht.
  if (state.viewMode === 'history') {
    // NEU LADEN, nicht den zwischengespeicherten Bestand neu malen. Jeder
    // schreibende Weg endet auf `loadTasks() -> renderTaskList()`, und genau
    // dort aendert sich der Verlauf mit: ein wieder geoeffneter Haken loescht
    // seinen Eintrag serverseitig. Ohne das Nachladen blieb die zurueckgenommene
    // Erledigung stehen, bis jemand die Ansicht verliess.
    // Das Versprechen geht zurueck: render() wartet beim Einstieg darauf, bevor
    // es Liste + Detail einhaengt (der Deep-Link braucht die Zeilen).
    return loadHistory(container, { afterWrite: true, quiet: paneQuiet });
  }
  // VOR der Kanban-Weiche: nach einem Ladefehler ist `state.tasks` ebenfalls
  // leer, und beide Ansichten haengen an demselben `#task-list`. Nur die
  // Reihenfolge trennt hier „nichts angelegt" von „nicht geladen".
  if (state.loadError) {
    const listEl = container.querySelector('#task-list');
    if (listEl) {
      mountLoadError(listEl, {
        title: t('tasks.listLoadError'),
        description: t('common.loadErrorDescription'),
        error: state.loadError,
        retryLabel: t('common.retry'),
        onRetry: () => render(container, { user: state.user, signal: pageSignal }),
      });
    }
    return;
  }
  if (state.viewMode === 'kanban') {
    renderKanban(container);
    return;
  }
  const listEl = container.querySelector('#task-list');
  if (!listEl) return;
  // Die Reihenfolge VOR dem Neuzeichnen: verlaesst die ausgewaehlte Zeile die
  // Ansicht, rueckt die Auswahl auf ihre Nachbarin (syncPaneAfterRender).
  const orderBefore = mdRowIds(listEl);
  // DER ERSTE AUFBAU ZEICHNET NUR, WAS IM BILD STEHT (Critique R22-F, F2.1):
  // jede andere Zeile steht als Platzhalter in ihrer Hoehe und kommt in
  // Happen nach (utils/row-fill.js). Mobil 4x CPU, 261 Aufgaben: der Frame des
  // Wechsels hielt das alte Bild 276 ms. Jeder spaetere Aufbau zeichnet ganz.
  const fill = beginRowFill(listEl, { group: '.task-group' });
  listEl.replaceChildren();
  listEl.insertAdjacentHTML('beforeend', renderTaskGroups(filteredTasks(), state.groupMode, fill.rows));
  // Nachgekommene Zeilen bekommen Zeichen und Wischgeste wie die ersten
  // (die Verdrahtung uebergeht Zeilen, die sie schon haben).
  fill.start({ onRows: (rows) => { drawRowIcons(rows); wireSwipeGestures(container); } });
  drawTaskIcons(listEl);
  syncPaneAfterRender(listEl, orderBefore, { quiet: paneQuiet });
  stagger(listEl.querySelectorAll('.swipe-row, .kanban-card'), { host: listEl });
  updateBulkActionsBar(container);
  wireSwipeGestures(container);
  wireTaskReorder(container);
  // Kein Hinweis auf eine Geste, die der Auswahlmodus gerade abschaltet.
  if (!state.bulkSelectMode) maybeShowSwipeHint(container);
  wireTaskSearchReset(container, listEl);
  listEl.querySelector('#empty-cta-tasks')?.addEventListener('click', () => {
    document.querySelector('.page-fab')?.click();
  });
}

/**
 * Wie viele Filter gerade wirken - die ZAHL am Knopf „Filter (n)".
 *
 * Sie ersetzt die Chipzeile, die bis zur Kopfregel mobil (2026-09-26) unter
 * dem Kopf stand und dort 54px kostete: der Zustand ist jetzt eine Zahl am
 * Knopf, die Filter selbst stehen beschriftet im Blatt (Kalender-Muster).
 *
 * Im Kanban zaehlt der Statusfilter nicht mit: die Spalten SIND der Status,
 * er wird dort weder gesendet noch angeboten, und eine Zahl, die ihn mitzaehlt,
 * behauptete einen unsichtbaren Filter (Audit P3). „Geplante anzeigen" zaehlt
 * dagegen mit, obwohl es die Liste erweitert statt sie einzuengen: auch das ist
 * ein gesetzter Zustand, den man von aussen sehen muss - vorher trug ihn ein
 * eigener Chip, jetzt nur noch diese Zahl.
 */
function activeFilterCount() {
  return statusDeviationCount()
    + state.filters.priority.length
    + state.filters.assigned_to.length
    + state.filters.category.length
    + state.filters.tags.length
    + (state.showFuture ? 1 : 0)
    + (state.dueToday ? 1 : 0);
}

/**
 * Wie viele Filter der Statusachse zaehlen: nur eine ABWEICHUNG vom Standard.
 *
 * - Der Standard „Offen" zaehlt nicht - er ist der Ruhezustand, und ein Knopf,
 *   der im Ruhezustand „Filter 1" in Aktiv-Farbe traegt, sagt nichts mehr.
 * - Im Brett wirkt die Achse nicht (die Spalten SIND der Status).
 * - Die Weitung, die „Bis heute faellig" selbst gesetzt hat, ist Teil DIESES
 *   Filters und zaehlt nicht doppelt.
 * - Sonst jeder gewaehlte Wert; der leere Status („alle") ist eine Abweichung
 *   und zaehlt als einer.
 */
function statusDeviationCount() {
  if (state.viewMode === 'kanban') return 0;
  const status = state.filters.status;
  const isDefault = status.length === DEFAULT_STATUS_FILTER.length
    && DEFAULT_STATUS_FILTER.every((value) => status.includes(value));
  if (isDefault) return 0;
  const widenedByDueToday = state.dueToday && state.dueTodayWidened
    && status.length === 2 && status.includes('open') && status.includes('in_progress');
  if (widenedByDueToday) return 0;
  return Math.max(1, status.length);
}

/**
 * Die Eintraege des EINEN Werkzeugmenues im Kopf.
 *
 * Die Mehrfachauswahl gibt es nur in der Liste: im Brett ist ein Eintrag
 * `disabled` statt weg, damit das Menue beim Ansichtswechsel nicht umspringt.
 * Nur-lesen (#467) nimmt die schreibenden Eintraege ganz heraus - Auswahl
 * fuehrt nur zur Sammelaktionsleiste, und die schreibt in jeder Spalte.
 */
function toolsMenuItems() {
  const isList = state.viewMode === 'list';
  // DIE ANSICHT IM MENUE, NUR UNTER 768px (D1; tasks.css blendet je Breite
  // EINEN der beiden Wege aus, wie in den Dokumenten). Darueber waehlt das
  // Segment im Kopf.
  const items = [{
    group: t('tasks.viewToggleLabel'),
    // DER VERLAUF IST DIE DRITTE ANSICHT (R19, Critique 2026-10-16): er
    // stand als Schalter mit Haken im Menue, und waehrend er offen war, zeigte
    // das Segment NICHTS als aktiv - eine Ansicht ohne Ort. Jetzt ist er die
    // dritte Wahl derselben Gruppe, im Segment wie hier.
    items: [
      { action: 'view-list', label: t('tasks.listView'), icon: 'list', checked: isList, attrs: { 'data-view-choice': 'list' } },
      { action: 'view-kanban', label: t('tasks.kanbanView'), icon: 'columns', checked: state.viewMode === 'kanban', attrs: { 'data-view-choice': 'kanban' } },
      { action: 'view-history', label: t('tasks.historyView'), icon: 'history', checked: state.viewMode === 'history', attrs: { 'data-view-choice': 'history' } },
    ],
  }, { separator: true }];
  // DER FILTER IM MENUE, NUR IN EINEM MODUL UNTER 390px (#2425; tasks.css blendet
  // je Breite EINEN der beiden Wege aus). Dort tragen Titel und drei Knoepfe die Zeile
  // nicht: bei 360px bleiben "Aufgaben" 136 von 144px. Er steht vor dem
  // Schreibenden, weil Nur-lesen (#467) ihn genauso braucht.
  items.push({ action: 'open-filters', label: t('common.filters'), icon: 'sliders-horizontal' });
  if (!readOnly()) {
    items.push({ action: 'bulk-select', label: t('tasks.bulkSelect'), icon: 'list-checks',
      checked: state.bulkSelectMode, disabled: !isList });
    // Nur am Finger (layout.css): holt die Griffe der Handordnung zurueck
    // (R23, D13, list-row.css). Abgeschaltet, wo es keine Handordnung gibt
    // (syncSortMode).
    items.push({ action: 'sort-mode', label: t('common.sortMode'), icon: 'arrow-up-down',
      checked: false, disabled: !canReorderTasks(state.groupMode) });
    // Nur waehrend der Auswahl sichtbar (syncBulkMenu): die drei Sammelaktionen,
    // die in der einzeiligen Pille keinen Platz haben.
    items.push(
      { action: 'bulk-archive', label: t('tasks.bulkArchive'), icon: 'archive', disabled: true },
      { action: 'bulk-tag-add', label: t('tasks.bulkTagAdd'), icon: 'tag', disabled: true },
      { action: 'bulk-tag-remove', label: t('tasks.bulkTagRemove'), icon: 'eraser', disabled: true },
    );
  }
  if (!readOnly()) {
    items.push(
      { separator: true },
      { action: 'manage-categories', label: t('tasks.manageCategories'), icon: 'folder-tree' },
      // Das Etiketten-Icon fuer die Tags, der Ordnerbaum fuer die Kategorien:
      // die beiden Achsen sind bewusst getrennt, dieselbe Bildsprache haette
      // sie wieder eingeebnet.
      { action: 'manage-tags', label: t('tasks.manageTags'), icon: 'tags' },
    );
  }
  return items;
}

/**
 * Die Gruppen des Filterblatts, als `{ heading, html }` fuer openFilterSheet.
 *
 * Eine reine Funktion des Zustands: gemessen wird, WAS das Blatt anbietet,
 * nicht wie es aufgeht (test:task-filters).
 *
 * - Zuletzt verwendet: die gemerkten Sets als Aktions-Chips (kein Ein/Aus,
 *   deshalb ohne aria-pressed), zuerst, weil sie die schnellste Wahl sind.
 * - Anzeigen: „Bis heute faellig" als Schalter.
 * - „Mir zugewiesen" ist der erste Schalter der Personengruppe, darunter die
 *   Personen-Chips - dieselbe Stelle wie im Kalender (utils/filter-sheet.js,
 *   „Der eine Filterblatt-Baustein").
 * - Gruppieren nach: nur in der Liste; das Brett gruppiert nach Status.
 * - Status (nicht im Kanban, Audit A1-07), Prioritaet, Person, Kategorie
 *   (D#1017), Tag: je Wert ein Chip, Mehrfachauswahl je Achse (#671).
 */
function filterSheetGroups() {
  const groups = [];
  const chipsHtml = (key, label, items) => filterChipsHtml(key, label, items.map((item) => ({
    ...item,
    active: key === 'tag' ? hasTagFilter(item.value) : hasFilter(key, item.value),
  })));

  const statusLabels = STATUS_LABELS();
  const priorityLabels = PRIORITY_LABELS();
  const recent = getRecentFilters().map((f) => {
    const parts = [];
    // Jeder Wert jeder Achse wird benannt: seit #671 kann ein gemerktes Set
    // "Hoch" UND "Mittel" enthalten, und ein Chip, der nur den ersten nennt,
    // schaltete beim Klick mehr, als er behauptet. Die Tags gehoeren dazu,
    // weil der Chip sie mitsetzt (#586).
    f.status.forEach((v) => parts.push(statusLabels[v] ?? v));
    f.priority.forEach((v) => parts.push(priorityLabels[v] ?? v));
    f.assigned_to.forEach((v) => {
      const u = state.users.find((user) => user.id === Number(v));
      if (u) parts.push(u.display_name);
    });
    f.category.forEach((v) => parts.push(catLabel(v)));
    parts.push(...f.tags);
    return parts.length ? { set: f, label: parts.join(' · ') } : null;
  }).filter(Boolean);
  if (recent.length) {
    groups.push({
      heading: t('tasks.filterGroupRecent'),
      html: `<div class="filter-panel__chips">${recent.map((r) => `
        <button type="button" class="filter-chip filter-chip--sm filter-chip--recent"
                data-recent-filter="${esc(JSON.stringify(r.set))}">${esc(r.label)}</button>`).join('')}</div>`,
    });
  }

  groups.push({ heading: t('tasks.filterGroupShow'),
    html: toggleRowHtml({ label: t('tasks.filterDueToday'), icon: 'calendar-check', checked: state.dueToday,
      control: 'switch', attrs: { 'data-filter-due-today': 'true' } }) });

  if (state.viewMode !== 'kanban') {
    groups.push({ heading: t('tasks.filterGroupStatus'),
      html: chipsHtml('status', t('tasks.filterGroupStatus'), FILTER_STATUSES().map((s) => ({ value: s.value, label: s.label }))) });
  }
  groups.push({ heading: t('tasks.filterGroupPriority'),
    html: chipsHtml('priority', t('tasks.filterGroupPriority'), PRIORITIES().map((p) => ({ value: p.value, label: p.label }))) });
  if (state.users.length > 1) {
    // Am Wandtablett nicht (#1808): „mir" waere das Display-Konto, dem nie eine
    // Aufgabe zugewiesen ist - der Schalter leerte die Liste.
    const mine = state.currentUserId != null && !actingAsDisplay()
      ? toggleRowHtml({ label: t('tasks.assignedToMe'), icon: 'user', checked: isAssignedToMe(),
        control: 'switch', attrs: { 'data-filter-mine': 'true' } })
      : '';
    // Die EINE Personenzeile (utils/filter-sheet.js, Critique R24): Scheibe +
    // Vorname wie im Kalenderblatt und im Verlauf.
    groups.push({ heading: t('tasks.filterGroupPerson'),
      html: mine + personChipsHtml({
        filter: 'assigned_to', label: t('tasks.filterGroupPerson'), people: state.users,
        isActive: (u) => hasFilter('assigned_to', String(u.id)),
      }) });
  }
  // KATEGORIE UND TAG SIND EINGEKLAPPT, SOLANGE NICHTS GEWAEHLT IST (Critique
  // 2026-10-05, R16). Das Blatt mass 35 Bedienelemente und 1084px in 591px;
  // die beiden langen Achsen - je Haushalt ein Dutzend Chips und mehr - sind
  // die seltenen. Eine gesetzte Wahl steht offen: was wirkt, ist nie hinter
  // einem Aufklapper versteckt (dieselbe Regel wie im Aufgaben-Dialog).
  if (state.categories.length) {
    groups.push({ heading: t('tasks.categoryLabel'),
      fold: state.filters.category.length ? 'open' : 'closed',
      html: chipsHtml('category', t('tasks.categoryLabel'), state.categories.map((c) => ({ value: c.key, label: catLabel(c.key) }))) });
  }
  // Tags nur, wenn welche vergeben sind - sonst stuende eine leere Gruppe da (#586).
  if (state.allTags.length) {
    groups.push({ heading: t('tasks.filterGroupTag'),
      fold: state.filters.tags.length ? 'open' : 'closed',
      html: chipsHtml('tag', t('tasks.filterGroupTag'), state.allTags.map((entry) => ({ value: entry.tag, label: entry.tag }))) });
  }

  // ANSICHT, ABGESETZT AM ENDE (R16). „Gruppieren nach" und „Geplante anzeigen"
  // standen zwischen den Filtern, engen aber nichts ein: das eine ordnet die
  // Liste, das andere weitet sie um das, was noch nicht dran ist. Sie stehen
  // jetzt als eigener Abschnitt hinter allen Achsen.
  const viewRows = [];
  if (state.viewMode === 'list') {
    const modes = [['category', 'tasks.categoryLabel', 'folder'], ['due', 'tasks.dueDateLabel', 'calendar-clock']];
    viewRows.push(`
        <div class="segmented tasks-group-mode" id="group-mode-toggle" role="radiogroup" aria-label="${esc(t('tasks.groupToggleLabel'))}">
          ${modes.map(([mode, key, icon]) => {
            const on = state.groupMode === mode;
            return `<button type="button" class="segmented__item${on ? ' is-active' : ''}" role="radio"
                    data-tab-id="${mode}" aria-checked="${on}" tabindex="${on ? '0' : '-1'}">
              <i data-lucide="${icon}" aria-hidden="true"></i>${esc(t(key))}</button>`;
          }).join('')}
        </div>`);
  }
  viewRows.push(toggleRowHtml({ label: t('tasks.showFuture'), icon: 'calendar-clock', checked: state.showFuture,
    control: 'switch', attrs: { 'data-filter-future': 'true' } }));
  groups.push({ heading: t('tasks.viewToggleLabel'), variant: 'view', html: viewRows.join('') });
  return groups;
}

/**
 * Zieht den Zustand eines OFFENEN Blatts nach, ohne es neu zu bauen.
 *
 * Neu bauen hiesse: der gerade getippte Chip ist danach ein anderer Knoten,
 * und der Fokus fiele aufs Dokument - genau der Fehler, den #1373 im alten
 * Inline-Panel zweimal hatte. Also nur Klassen, `aria-pressed` und Haken.
 */
function syncFilterSheet(panel) {
  if (!panel?.isConnected) return;
  panel.querySelectorAll('[data-filter]').forEach((chip) => {
    const on = chip.dataset.filter === 'tag'
      ? hasTagFilter(chip.dataset.value)
      : hasFilter(chip.dataset.filter, chip.dataset.value);
    chip.classList.toggle('filter-chip--active', on);
    chip.setAttribute('aria-pressed', String(on));
    // WAS WIRKT, STEHT OFFEN - auch wenn es NACH dem Oeffnen des Blatts gesetzt
    // wurde. Ein gemerktes Set ("Zuletzt benutzt") kann Kategorie oder Tag
    // setzen, waehrend deren Aufklapper zu ist: der Chip wurde aktiv, blieb
    // aber verborgen. Nur aufklappen, nie zuklappen und nichts neu bauen - der
    // Fokus steht vielleicht gerade in der Falte.
    if (on) {
      const fold = chip.closest('details.filter-sheet__fold');
      if (fold && !fold.open) fold.open = true;
    }
  });
  const mine = panel.querySelector('[data-filter-mine]');
  if (mine) mine.checked = isAssignedToMe();
  const future = panel.querySelector('[data-filter-future]');
  if (future) future.checked = state.showFuture;
  const dueToday = panel.querySelector('[data-filter-due-today]');
  if (dueToday) dueToday.checked = state.dueToday;
}

/**
 * Knopf und offenes Blatt auf den Filterzustand ziehen.
 *
 * Der Name bleibt aus der Zeit der Chipzeile: jeder Pfad, der einen Filter
 * aendert (Tag an der Karte, Kategorie geloescht, gemerktes Set), ruft ihn
 * schon. Er baut nichts mehr, er gleicht ab.
 */
function renderFilters(container) {
  syncFilterButton(container?.querySelector?.('#tasks-filter-btn'), activeFilterCount());
  syncFilterMenu(container);
  if (state.filterSheet && !state.filterSheet.isConnected) state.filterSheet = null;
  syncFilterSheet(state.filterSheet);
}

/**
 * Der Filter im Werkzeugmenue (#2425): Eintrag und Zahl am "...".
 *
 * Aktive Filter bleiben sichtbar (Kopfregel mobil, Regel 3): unter 390px steht
 * die Zahl am Menueknopf statt am Filterknopf und im Namen beider. Welcher Weg
 * sichtbar ist, entscheidet allein die Abfrage in tasks.css; der zugaengliche
 * Name fragt deshalb, ob die Zahl steht, statt die Schwelle zu wiederholen -
 * sonst nennte das "..." ab 390px die Zahl des Knopfs daneben ein zweites Mal.
 * Im Verlauf gibt es keinen Filter (`syncViewChrome`), also auch keinen Eintrag
 * und keine Zahl.
 */
function syncFilterMenu(container) {
  const toolbar = container?.querySelector?.('.tasks-toolbar');
  const trigger = toolbar?.querySelector('.page-tools-btn');
  if (!trigger) return;
  const isHistory = state.viewMode === 'history';
  const count = isHistory ? 0 : activeFilterCount();
  const active = count ? t('common.filtersActive', { count }) : '';

  const entry = toolbar.querySelector('.popover-menu__item[data-action="open-filters"]');
  if (entry) {
    entry.hidden = isHistory;
    entry.querySelector('span').textContent = active || t('common.filters');
  }

  if (!trigger.querySelector('.tasks-tools-btn__count')) {
    trigger.insertAdjacentHTML('beforeend', '<span class="page-filter-btn__count tasks-tools-btn__count" aria-hidden="true" hidden></span>');
  }
  const badge = trigger.querySelector('.tasks-tools-btn__count');
  badge.hidden = count === 0;
  badge.textContent = count ? String(count) : '';

  const shown = count > 0 && getComputedStyle(badge).display !== 'none';
  trigger.classList.toggle('tasks-tools-btn--active', count > 0);
  const label = t('common.moreActions');
  const name = shown ? `${label}, ${active}` : label;
  if (trigger.getAttribute('aria-label') !== name) trigger.setAttribute('aria-label', name);
}

/**
 * Das Filterblatt oeffnen - EIN Knopf im Kopf statt einer Chipzeile darunter.
 *
 * Ein Ansichtsblatt, kein Formular: jeder Chip und jeder Schalter wirkt sofort
 * (utils/filter-sheet.js). Das alte Inline-Panel stand im Fluss, schob die
 * Liste um seine Hoehe nach unten und lief am Desktop 1156px ueber einer
 * 720px-Liste (A3 P2-8); Schliessen per Esc, Tipp daneben und Zurueck-Geste
 * bringt das Blatt jetzt von der Modal-Schicht mit, den Fokus gibt sie an den
 * Knopf zurueck. Ab 1024px ist es ein Popover am Knopf ohne Overlay
 * (utils/filter-sheet.js, `anchor`).
 */
function openTaskFilters(container) {
  const panel = openFilterSheet({
    // Am Desktop haengen die Filter als Popover am Knopf (E13): die Liste
    // dahinter bleibt sichtbar und filtert live.
    anchor: () => container?.querySelector?.('#tasks-filter-btn') ?? null,
    groups: filterSheetGroups(),
    // Der Reset-Text ist der des Bausteins („Filter zuruecksetzen"): der Knopf
    // stellt den Standard her (Status „Offen"), wie der des Kalenders seinen.
    onChange: (input) => onFilterSheetChange(input, container),
    onReset: () => { resetTaskFilters(container); },
  });
  if (!panel) return null;
  state.filterSheet = panel;
  panel.addEventListener('click', (e) => onFilterSheetClick(e, container));
  wireGroupMode(panel, container);
  return panel;
}

/** Der Umschalter „Gruppieren nach" im Blatt. */
function wireGroupMode(panel, container) {
  const groupMode = panel.querySelector('#group-mode-toggle');
  if (!groupMode) return;
  wireTablist(groupMode, {
    activeId: state.groupMode,
    activeClass: 'is-active',
    mode: 'select',
    onChange: (mode) => setGroupMode(container, mode),
  });
  attachSegmentIndicator(groupMode);
}

/** Schalter im Blatt (Checkboxen der toggle-rows). */
async function onFilterSheetChange(input, container) {
  if (input.matches('[data-filter-mine]')) {
    // „Mir zugewiesen" nimmt die eigene ID in den Personenfilter auf bzw.
    // wieder heraus. Seit #671 eine Achse mit mehreren Werten: eine bereits
    // gewaehlte zweite Person bleibt dabei stehen.
    await toggleValueFilter('assigned_to', state.currentUserId, container);
    return;
  }
  if (input.matches('[data-filter-future]')) {
    state.showFuture = input.checked;
    try { localStorage.setItem(SHOW_FUTURE_KEY, state.showFuture ? '1' : '0'); } catch {}
    renderFilters(container);
    await loadTasks(container);
    return;
  }
  if (input.matches('[data-filter-due-today]')) {
    // Derselbe Weg wie die Adresse (setDueToday): die Statusweitung laeuft mit,
    // also muss der Bestand nachgeladen werden - wie bei „Geplante anzeigen".
    // Die Adresse zieht mit, damit ein Neuladen dasselbe zeigt.
    setDueToday(input.checked);
    writeDueTodayToUrl(state.dueToday);
    renderFilters(container);
    await loadTasks(container);
  }
}

/** Chips im Blatt: ein Wert je Achse an/aus, oder ein gemerktes Set. */
async function onFilterSheetClick(e, container) {
  const recent = e.target.closest('[data-recent-filter]');
  if (recent) {
    try {
      state.filters = normalizeFilterSet(JSON.parse(recent.dataset.recentFilter));
    } catch { return; }
    renderFilters(container);
    await loadTasks(container);
    return;
  }
  const chip = e.target.closest('[data-filter]');
  if (!chip) return;
  if (chip.dataset.filter === 'tag') {
    await toggleTagFilter(chip.dataset.value, container);
    return;
  }
  await toggleValueFilter(chip.dataset.filter, chip.dataset.value, container);
}

/**
 * „Filter zuruecksetzen": zurueck auf den STANDARD (Status „Offen", sonst
 * nichts), und auch „Geplante anzeigen" aus - sonst bliebe nach dem
 * Zuruecksetzen eine Zahl am Knopf stehen, die das Blatt gerade weggenommen
 * haben will. Bis R16 leerte der Knopf auch den Status: ein dritter Zustand,
 * der Erledigtes mitzeigt und weder Ruhezustand noch gewaehlt war.
 */
async function resetTaskFilters(container) {
  state.filters = defaultFilters();
  state.showFuture = false;
  state.dueToday = false;
  state.dueTodayWidened = false;
  writeDueTodayToUrl(false);
  try { localStorage.setItem(SHOW_FUTURE_KEY, '0'); } catch {}
  renderFilters(container);
  await loadTasks(container);
}

/* DIESES MODUL FUEHRT DIE ZAHL NICHT MEHR (#868).
 *
 * Das Badge beantwortet „wie viele Aufgaben im Haushalt sind ueberfaellig".
 * `state.tasks` beantwortet eine andere Frage: es ist die GEFILTERTE Liste
 * dieser Ansicht. Der Standardfilter zeigt nur `open` (schliesst also
 * „In Bearbeitung" aus), das Kanban laesst den Statusfilter ganz weg, und
 * Priorität, Zuweisung und Tags engen zusaetzlich ein. Aus dieser Liste
 * gezaehlt sprang die Zahl beim blossen Wechsel zwischen Liste und Kanban -
 * ohne dass sich an den Daten etwas geaendert haette. Dieselbe Zahl stand
 * ausserdem in zwei ZONEN: der Server rechnet in der Haushaltszone, eine
 * Client-Rechnung im Automatikmodus in der des Browsers.
 *
 * Der Server zaehlt also, und dass sich etwas geaendert hat, meldet nicht
 * dieses Modul, sondern die API-Schicht (`notifyCountedMutation` in api.js) -
 * eine Stelle statt siebzehn Schreibpfaden allein hier. Es gibt deshalb keine
 * `updateOverdueBadge()` mehr; sie hing am RENDERN und feuerte bei jedem
 * Tastenanschlag in der Suche. */

// --------------------------------------------------------
// Swipe-Gesten (Mobil: links = erledigt, rechts = bearbeiten)
// --------------------------------------------------------

const RECENT_FILTERS_KEY = 'yuvomi:recentTaskFilters';
const RECENT_FILTERS_MAX = 3;
const COLLAPSED_GROUPS_KEY = 'yuvomi:taskCollapsedGroups';
const COLLAPSED_KANBAN_KEY = 'yuvomi:taskCollapsedKanbanCols';
const SHOW_FUTURE_KEY = 'yuvomi:taskShowFuture';
const ASSIGNED_TO_ME_KEY = 'yuvomi:taskAssignedToMe';
const GROUP_MODE_KEY = 'yuvomi-tasks-group';
const GROUP_MODES = ['category', 'due'];

// Die Gruppierung gehoert wie die Ansicht (`yuvomi-tasks-view`) dem Geraet, nicht
// dem Konto (D#2397). Ein unbekannter Wert faellt auf den Standard zurueck.
function restoreGroupMode() {
  let saved = null;
  try { saved = localStorage.getItem(GROUP_MODE_KEY); } catch {}
  state.groupMode = GROUP_MODES.includes(saved) ? saved : 'category';
}

function setGroupMode(container, mode) {
  state.groupMode = mode;
  try { localStorage.setItem(GROUP_MODE_KEY, mode); } catch {}
  renderTaskList(container);
}

// „Mir zugewiesen" ist ein Schnellzugriff auf den assigned_to-Filter mit der
// eigenen User-ID. Wird pro Gerät gemerkt und beim Laden aus dem gespeicherten
// assigned_to-Wert (== eigene ID) abgeleitet, damit Panel-Auswahl und Chip synchron bleiben.
function isAssignedToMe() {
  return state.currentUserId != null && hasFilter('assigned_to', state.currentUserId);
}

/**
 * „Mir zugewiesen" pro Geraet wiederherstellen (setzt assigned_to auf die eigene ID).
 *
 * NICHT AM WANDTABLETT (#1808). Der Schluessel liegt im Browser, nicht am
 * Konto: wer am selben Geraet vorher als Mensch angemeldet war, hinterlaesst
 * ihn, und das Koppeln raeumt ihn nicht weg. Am Display hiesse „mir" das
 * Display-Konto - die Liste bliebe leer. Er wird hier UEBERGANGEN statt
 * geloescht: meldet sich am Geraet wieder ein Mensch an, gilt seine Wahl weiter.
 */
function restoreAssignedToMe() {
  if (actingAsDisplay()) return;
  try {
    if (state.currentUserId != null && localStorage.getItem(ASSIGNED_TO_ME_KEY) === '1') {
      if (!hasFilter('assigned_to', state.currentUserId)) {
        state.filters.assigned_to = [...state.filters.assigned_to, String(state.currentUserId)];
      }
    }
  } catch {}
}

function persistAssignedToMe() {
  // Am Display nie schreiben: der Filter ist dort nie gesetzt, das erste Laden
  // schriebe '0' ueber die Wahl des Menschen, die oben stehen bleiben soll.
  if (actingAsDisplay()) return;
  try { localStorage.setItem(ASSIGNED_TO_ME_KEY, isAssignedToMe() ? '1' : '0'); } catch {}
}

/** Ist dieser Tag gerade gefiltert? Schreibweise zählt dabei nicht. */
function hasTagFilter(tag) {
  const key = String(tag).toLowerCase();
  return state.filters.tags.some((active) => active.toLowerCase() === key);
}

/**
 * Tag im Filter an- oder abwählen. Mehrere Tags engen UND-verknüpft ein, also
 * fügt ein Klick hinzu statt zu ersetzen.
 */
async function toggleTagFilter(tag, container) {
  const key = String(tag).toLowerCase();
  state.filters.tags = hasTagFilter(tag)
    ? state.filters.tags.filter((active) => active.toLowerCase() !== key)
    : [...state.filters.tags, tag];
  if (state.filters.tags.length) saveRecentFilter(state.filters);
  renderFilters(container);
  await loadTasks(container);
}

/**
 * Ein gespeichertes Filter-Set auf die aktuelle Form bringen.
 *
 * Einzelne Strings stammen aus Einträgen, die vor der jeweiligen Mehrfachauswahl
 * im localStorage gelandet sind - `tag` vor der Tag-Auswahl, `status`,
 * `priority` und `assigned_to` vor #671. Ohne die Umschreibung wären das dort
 * keine Arrays, und der erste `.includes` darauf risse die Seite auf, für Werte,
 * die niemand mehr absichtlich gesetzt hat.
 */
function normalizeFilterSet(f = {}) {
  const asList = (value) => (Array.isArray(value) ? value : (value ? [value] : [])).filter(Boolean).map(String);
  return {
    status:      asList(f.status),
    priority:    asList(f.priority),
    assigned_to: asList(f.assigned_to),
    category:    asList(f.category),
    tags:        asList(Array.isArray(f.tags) ? f.tags : (f.tag ? [f.tag] : [])),
  };
}

/** Ist dieser Wert in der Achse gerade gewählt? */
function hasFilter(key, value) {
  return (state.filters[key] || []).includes(String(value));
}

/**
 * Wert einer ODER-Achse an- oder abwählen. Ein Klick ergänzt, statt zu
 * ersetzen - sonst bliebe es bei einem Wert pro Reihe (#671).
 */
async function toggleValueFilter(key, value, container) {
  const current = state.filters[key] || [];
  const next = String(value);
  state.filters[key] = current.includes(next)
    ? current.filter((v) => v !== next)
    : [...current, next];
  if (state.filters[key].length) saveRecentFilter(state.filters);
  renderFilters(container);
  await loadTasks(container);
}

/**
 * Die gemerkten Sets, wie sie im Speicher STEHEN - ohne Veraltungsfilter.
 *
 * Getrennt von `getRecentFilters()`, weil `saveRecentFilter()` sonst die
 * gefilterte Fassung zurueckschriebe: das waere Bereinigen beim Schreiben durch
 * die Hintertuer, und ein einmal unvollstaendiger Referenzbestand (Ladefehler,
 * noch nicht geladene Tags) haette die Chips fuer immer entfernt.
 */
function storedRecentFilters() {
  try {
    return JSON.parse(localStorage.getItem(RECENT_FILTERS_KEY) ?? '[]').map(normalizeFilterSet);
  } catch { return []; }
}

/**
 * Die gemerkten Sets, wie sie ANGEBOTEN werden duerfen.
 *
 * Was ein Set nennt, kann verschwinden, nachdem es gespeichert wurde: eine
 * geloeschte Kategorie, ein umbenannter oder zusammengefuehrter Tag, ein
 * entferntes Haushaltsmitglied. Bliebe der Wert im Chip, brachte ein Klick ihn
 * in `state.filters` zurueck, die Liste filterte auf etwas, das es nicht mehr
 * gibt - dauerhaft leer, und ein Neuladen aenderte nichts, weil der Wert im
 * localStorage steht.
 *
 * Lesend statt beim Schreiben (#984, read-side transformation): so gilt die
 * Regel an EINER Stelle und stimmt nach jeder Auffrischung von selbst, auch
 * wenn die Aenderung in einem anderen Tab oder auf einem anderen Geraet
 * passiert ist. Der Speicher bleibt unangetastet - eine wieder angelegte
 * Kategorie bringt ihr Chip mit.
 *
 * Status und Prioritaet stehen bewusst nicht drin: das sind feste Konstanten
 * dieser Datei, sie koennen nicht veralten.
 */
function getRecentFilters() {
  const sets = storedRecentFilters();
  // Nach einem Ladefehler stehen `users`, `categories` und `allTags` auf `[]`
  // (siehe den catch-Zweig in render()). „Leer" hiesse dann „gibt es nicht",
  // und ein Serverfehler naehme dem Nutzer seine gemerkten Filter weg - genau
  // die Verwechslung aus dem Leer-Zweig, die der Ladefehler-Zustand behebt.
  //
  // Und ebenso wenig gegen Referenzlisten, die nicht nachweislich frisch sind -
  // aus dem Offline-Cache oder von einer fehlgeschlagenen Auffrischung: die
  // koennen beliebig alt sein. Vor dem Cache-Zeitpunkt angelegte Werte fehlten dort und
  // versteckten ein gueltiges Chip; danach geloeschte staenden noch drin und
  // boeten weiter einen toten an. Offline gilt dasselbe wie beim Ladefehler -
  // nichts wegnehmen, was jemand gespeichert hat.
  if (state.loadError) return sets;

  // JE ACHSE: eine Liste, die gerade nicht nachweislich frisch ist, beschneidet
  // nicht - die beiden anderen schon. `null` heisst hier „kein Urteil".
  const stale = state.metaStale;
  const knownCategories = stale.categories ? null : new Set(state.categories.map((c) => c.key));
  const knownTags       = stale.tags       ? null : new Set(state.allTags.map((entry) => entry.tag.toLowerCase()));
  const knownUsers      = stale.users      ? null : new Set(state.users.map((u) => String(u.id)));

  const beschnitten = sets
    .map((f) => ({
      ...f,
      assigned_to: knownUsers ? f.assigned_to.filter((id) => knownUsers.has(String(id))) : f.assigned_to,
      category:    knownCategories ? f.category.filter((key) => knownCategories.has(key)) : f.category,
      // Tag-Vergleich kleingeschrieben, wie ueberall sonst in dieser Datei
      // (`hasTagFilter`): der Server behaelt die Schreibweise des Anlegens.
      tags:        knownTags ? f.tags.filter((tag) => knownTags.has(String(tag).toLowerCase())) : f.tags,
    }))
    // Ein Set, von dem nichts uebrig bleibt, ist kein Chip mehr. Es bliebe
    // sonst als leere Pille stehen und setzte beim Klick alle Filter zurueck.
    .filter((f) => f.status.length || f.priority.length || f.assigned_to.length
      || f.category.length || f.tags.length);

  // Und was nach dem Beschneiden gleich AUSSIEHT, ist auch gleich: „Offen +
  // Garten" faellt mit „Offen" zusammen, sobald es Garten nicht mehr gibt.
  // Zwei sicht- und verhaltensgleiche Pillen nebeneinander sind keine Auswahl.
  // `saveRecentFilter` kann die Dublette nicht verdraengen - es vergleicht die
  // UNGEFILTERTEN Schluessel, und die gehen ja gerade noch auseinander.
  // Entdoppelt wird deshalb die ANSICHT, nicht der Speicher: kommt Garten
  // zurueck, sind es wieder zwei verschiedene Sets.
  const gesehen = new Set();
  return beschnitten.filter((f) => {
    const key = recentFilterKey(f);
    if (gesehen.has(key)) return false;
    gesehen.add(key);
    return true;
  });
}

/**
 * Kennung eines Filter-Sets.
 *
 * Jede Achse gehört mit allen ihren Werten hinein: sonst verdrängte
 * „Offen + Garten" den Eintrag „Offen + Haus", weil beide auf dieselbe Kennung
 * fielen - seit #671 gilt dasselbe für zwei Prioritäten statt einer.
 *
 * EINE Formel für zwei Verwendungen: `saveRecentFilter` verdrängt damit den
 * gleichen Eintrag im Speicher, `getRecentFilters` entdoppelt damit die
 * Ansicht. Zwei Kopien davon liefen genau dann auseinander, wenn eine neue
 * Achse dazukommt - und dann still.
 */
function recentFilterKey(f) {
  // STRUKTURELL KODIERT, NICHT MIT TRENNZEICHEN VERKETTET.
  //
  // Hier stand `join(',')` INNERHALB einer Achse, und das Komma darf in einem
  // Wert vorkommen: `normalizeTags` splittet nur eine STRING-Eingabe an
  // Kommas, ein Array-Element behaelt seines (`normalizeTags(['a,b'])` ->
  // `['a,b']`), und die Route nimmt Arrays. Damit ergaben der eine Tag `a,b`
  // und die zwei Tags `a` und `b` denselben Schluessel: `getRecentFilters`
  // verbarg den einen Chip als Dublette, und `saveRecentFilter` verdraengte
  // beim Speichern den jeweils anderen.
  //
  // Das `join('|')` DARUEBER war dagegen in Ordnung, auch wenn ein Tag ein
  // `|` tragen darf: die Achsenzahl ist fest, also bleibt jede Position
  // eindeutig. Eine Probe dafuer stand hier kurz und wurde wieder entfernt -
  // sie blieb gruen, wenn man den alten Trenner zuruecknahm, und maass damit
  // nichts. Ersetzt wird er trotzdem mit, weil eine Formel mit zwei Regeln
  // schwerer zu halten ist als eine ohne.
  //
  // Der Server hat dieselbe Frage schon beantwortet und begruendet
  // (`tagsKey` in server/utils/task-tags.js trennt mit U+0000, "weil ein Tag
  // Leerzeichen enthalten darf"). JSON braucht die Frage gar nicht erst zu
  // stellen: es kodiert die Achsen als Struktur, also kann kein Wert seinen
  // eigenen Trenner tragen. Der Schluessel wird bei jedem Aufruf neu gerechnet
  // und nirgends gespeichert - die geaenderte Form braucht keine Migration.
  const axis = (values) => [...values].map((v) => String(v).toLowerCase()).sort();
  return JSON.stringify([f.status, f.priority, f.assigned_to, f.category, f.tags].map(axis));
}

function saveRecentFilter(filters) {
  const set = normalizeFilterSet(filters);
  if (!set.status.length && !set.priority.length && !set.assigned_to.length && !set.category.length && !set.tags.length) return;
  const key = recentFilterKey(set);
  const recent = storedRecentFilters().filter((f) => recentFilterKey(f) !== key);
  recent.unshift(set);
  try { localStorage.setItem(RECENT_FILTERS_KEY, JSON.stringify(recent.slice(0, RECENT_FILTERS_MAX))); } catch {}
}

function wireSwipeGestures(container) {
  const listEl = container.querySelector('#task-list');
  if (!listEl) return;

  // DER RUECKGABEWERT IST FUER DIE MESSUNG DA, und er kostet nichts: kein
  // Aufrufer liest ihn. Ob eine SEITE der Geste verdrahtet wird, ist sonst
  // nirgends sichtbar - die Wischgeste hat kein Markup, an dem sich das pruefen
  // liesse, und ein Zaehler auf dem Aufruf beantwortet nur, DASS verdrahtet
  // wurde, nicht WELCHE Seite. Genau der Unterschied ist hier die Regel: am
  // Display faellt die Schreib-Seite weg und die Lese-Seite bleibt.
  const optionen = {
    card: '.task-card',
    // Der Zug am Griff ist Umsortieren, kein Wisch.
    ignore: '.list-row__drag',
    // Vor 2.0.0 öffnete derselbe Wisch hier den Bearbeiten-Dialog: eine der
    // zwei Listen, in denen die Seiten wirklich getauscht haben.
    sidesSwapped: true,
    // Zeilenanfang: Status umschalten - die primäre positive Aktion der Liste
    // (§2: dieselbe Kante trägt sie in jeder Liste). Die Karte fliegt hinaus,
    // weil die Zeile danach in einer anderen Gruppe steht - ohne den Flug
    // spränge sie einfach weg.
    // AM WANDTABLETT UND BEI `tasks: read` FEHLT NUR DIE SCHREIB-SEITE.
    //
    // Der Wisch nach vorn ist der dritte Weg zu demselben Statuswechsel - neben
    // Haken und Popover -, und der einzige, der die Person nicht erfragen kann:
    // er hat keinen Ort, an dem eine Auswahl aufgehen koennte, und hakt sofort
    // ab. Am Display liefe er ohne benannte Person in die 400 des Servers, mit
    // englischem Text auf deutscher Oberflaeche.
    //
    // ABER NUR DIESE SEITE. Der erste Anlauf kehrte vor `wireSwipeRows` zurueck
    // und nahm damit auch den Wisch nach hinten mit - der oeffnet die
    // Detailansicht und ist reines LESEN, das ein Display ueberall sonst darf
    // (der Titel derselben Karte oeffnet dieselbe Ansicht ohne jede Pruefung).
    // `wireSwipeRows` laesst eine Seite ausdruecklich weg, wenn sie `null` ist,
    // also kostet die Verengung nichts.
    //
    // DER ZWEITE GRUND IST DERSELBE SCHNITT (#467): ein Mensch mit
    // `tasks: read` darf ueberhaupt nicht abhaken, und anders als am Tablett
    // hilft ihm auch keine Personenauswahl darueber hinweg. Beide Gruende
    // nehmen genau diese eine Kante.
    leading: (actingAsDisplay() || readOnly()) ? null : {
      reveal: '.swipe-reveal--done',
      flyOut: true,
      run: async (row) => {
        const taskId = row.dataset.swipeId;
        const capturedStatus = row.dataset.swipeStatus;
        const nextStatus = capturedStatus === 'done' ? 'open' : 'done';
        // Die Karte ist hinausgeflogen, und `resetCard(false)` hat sie eben
        // ohne Uebergang zurueckgesetzt: unsichtbar halten, bis die Liste neu
        // steht - sonst blitzt sie fuer den Roundtrip wieder auf, und der
        // Austritt klappte eine Zeile zusammen, die gerade zurueckkam. Das
        // Neuzeichnen (auch im Fehlerfall) bringt eine frische Karte.
        const card = row.querySelector('.task-card');
        if (card) card.style.visibility = 'hidden';
        const before = taskSnapshot(taskId);
        // Die Quittung steht mit dem Wisch, nicht nach dem Roundtrip (R24).
        const pending = toggleTaskStatus(taskId, capturedStatus);
        acknowledgeStatusToggle(container, taskId, nextStatus, pending, before);
        try {
          await pending;
          await reloadWithRowMotion(container, taskId);
        } catch (err) {
          window.yuvomi.showToast(toggleFailedSentence(err, taskId, nextStatus), 'danger');
          await loadTasks(container);
        }
      },
    },
    // Zeilenende: Detailansicht - hier die sekundäre Aktion, weil die Liste
    // eine positive führt. Die Zeile bleibt, also federt die Karte zurueck.
    trailing: {
      reveal: '.swipe-reveal--edit',
      run: async (row) => {
        const taskId = row.dataset.swipeId;
        // In der Spaltenform ist „Ansehen" das Auswaehlen - das Detail steht
        // daneben, ein Sheet darueber verdeckte es.
        if (taskMd?.isSplit()) { taskMd.select(taskId); return; }
        try {
          const [task, reminder] = await Promise.all([
            loadTaskForEdit(taskId),
            loadReminderForTask(taskId),
          ]);
          openTaskView(task, reminder, container);
        } catch (err) {
          window.yuvomi.showToast(t('tasks.loadError'), 'danger');
        }
      },
    },
  };
  // IM AUSWAHLMODUS GAR KEINE WISCHGESTE (Codex an #1483). Die Karten stecken
  // weiter in `renderSwipeRow()`, und ein Wisch hakte die Aufgabe ab (fuehrend)
  // oder oeffnete sie (nachlaufend) - mitten in einer Auswahl, die nur
  // auswaehlen soll. Der Modus nimmt beide Seiten, und die Zeilen bekommen gar
  // keine Beruehrungs-Hoerer: auch eine Geste ohne Seite schoebe die Karte
  // sichtbar unter dem Finger weg. Beim Verlassen zeichnet `exitBulkSelect`
  // die Liste neu, und dieser Aufruf verdrahtet wieder beide Seiten.
  if (state.bulkSelectMode) {
    optionen.leading = null;
    optionen.trailing = null;
    return optionen;
  }
  wireSwipeRows(listEl, optionen);
  return optionen;
}

// --------------------------------------------------------
// Handordnung innerhalb einer Kategorie
// --------------------------------------------------------

let taskSortables = [];

function destroyTaskSortables() {
  taskSortables.forEach((inst) => { try { inst.destroy(); } catch { /* schon abgeraeumt */ } });
  taskSortables = [];
}

/** Zeilen einer Gruppe in DOM-Reihenfolge. */
function taskRows(rowsEl) {
  return Array.from(rowsEl.querySelectorAll(':scope > .swipe-row'));
}

/**
 * Position und Gesamtzahl in die Griff-Beschriftungen. Nach jedem Zug erneut:
 * bei der Tastaturbedienung ist der Griff das fokussierte Element, und seine
 * Beschriftung die einzige Rueckmeldung darueber, wo die Aufgabe jetzt steht.
 */
function refreshTaskHandleLabels(rowsEl) {
  if (!rowsEl) return;
  const rows = taskRows(rowsEl);
  rows.forEach((row, idx) => {
    const handle = row.querySelector('.list-row__drag');
    const name = row.querySelector('.task-card__title')?.textContent?.trim() ?? '';
    handle?.setAttribute('aria-label', `${t('shopping.reorderHandle', { name })}, ${
      t('shopping.reorderPosition', { index: idx + 1, total: rows.length })}`);
  });
}

function announceTaskMove(container, row) {
  const el = container?.querySelector('#tasks-reorder-announce');
  if (!el || !row) return;
  const rows = taskRows(row.parentElement);
  const idx = rows.indexOf(row);
  if (idx === -1) return;
  el.textContent = t('category.reorderAnnounce', {
    name: row.querySelector('.task-card__title')?.textContent?.trim() ?? '',
    position: idx + 1,
    total: rows.length,
  });
}

/** Gruppen mit laufender Sicherung: Gruppen-ID -> { again }. */
const taskOrderRuns = new Map();

/** Liest die Reihenfolge JETZT aus dem DOM und schickt sie. @returns {Promise<boolean>} */
async function sendTaskOrder(groupEl, container) {
  const rowsEl = groupEl.querySelector('.row-carrier');
  if (!rowsEl) return true;
  const order = taskRows(rowsEl).map((row) => Number(row.dataset.swipeId));
  if (!order.length) return true;
  try {
    const res = await api.patch('/tasks/reorder', { order });
    // Nur den State nachziehen, nicht neu zeichnen: das DOM steht schon richtig,
    // und ein Neuzeichnen nahm dem Griff mitten in einer Tastaturbedienung den
    // Fokus.
    //
    // DIE RAENGE KOMMEN AUS DER ANTWORT, nicht aus der Position. Der Server
    // verteilt die Raenge der genannten Aufgaben neu und vergibt kein 1..n; ein
    // selbst gerechnetes `idx + 1` widerspricht ihm, sobald die Gruppe nur eine
    // Teilmenge zeigt (Suche, "heute faellig"): beide Filter wirken im Client und
    // zeichnen aus dem State neu - die Reihenfolge nach dem Loeschen des Filters
    // stimmte dann nicht mit dem Server ueberein, und der naechste Zug machte
    // sie dauerhaft.
    for (const { id, sort_order: rank } of res?.data ?? []) {
      const task = state.tasks.find((x) => x.id === id);
      if (task) task.sort_order = rank;
    }
    // Der Knopf zum Zuruecksetzen erscheint mit dem ERSTEN Zug, nicht erst beim
    // naechsten Neuzeichnen: ohne ihn wuesste man nach einem versehentlichen
    // Zug nicht, dass es einen Weg zurueck gibt.
    const title = groupEl.querySelector('.list-group__title');
    if (title && !title.querySelector('[data-group-reset]')) {
      const label = groupEl.querySelector('.list-group__toggle span')?.textContent?.trim() ?? '';
      title.insertAdjacentHTML('beforeend', taskResetButtonHtml(groupEl.dataset.groupId, label));
    }
    return true;
  } catch (err) {
    window.yuvomi.showToast(errorSentence(err), 'danger');
    // Das DOM zeigt eine Reihenfolge, die der Server nicht kennt.
    await loadTasks(container);
    return false;
  }
}

/**
 * Sichert die Reihenfolge einer Gruppe. Ein Lauf je Gruppe zur Zeit: zwei Zuege
 * kurz hintereinander duerfen sich nicht ueberholen, sonst gewaenne der aeltere
 * Request. Weitere Zuege waehrend eines Laufs werden zu EINER Nachfolge
 * zusammengefasst - die liest die dann aktuelle Reihenfolge.
 */
function persistTaskOrder(groupEl, container, movedRow) {
  const key = groupEl?.dataset.groupId;
  if (!groupEl || key === undefined) return;

  refreshTaskHandleLabels(groupEl.querySelector('.row-carrier'));
  announceTaskMove(container, movedRow);

  const running = taskOrderRuns.get(key);
  if (running) { running.again = true; return; }

  const run = { again: false, done: null };
  taskOrderRuns.set(key, run);
  run.done = (async () => {
    try {
      let ok = true;
      do {
        run.again = false;
        ok = await sendTaskOrder(groupEl, container);
      } while (run.again && ok);
    } finally {
      taskOrderRuns.delete(key);
    }
  })();
}

/** Verschiebt eine Zeile um einen Platz (Tastaturpfad) und haelt den Fokus am Griff. */
function moveTaskRow(row, delta, container) {
  const rowsEl = row.parentElement;
  const rows = taskRows(rowsEl);
  const idx = rows.indexOf(row);
  const target = idx + delta;
  if (idx === -1 || target < 0 || target >= rows.length) return;

  if (delta < 0) rowsEl.insertBefore(row, rows[target]);
  else rowsEl.insertBefore(row, rows[target].nextSibling);

  vibrate(15);
  row.querySelector('.list-row__drag')?.focus();
  persistTaskOrder(rowsEl.closest('.task-group'), container, row);
}

/**
 * Zurueck zur automatischen Reihenfolge: loescht die Raenge der Aufgaben, die
 * diese Gruppe gerade zeigt, und laedt neu. Die Gruppe sortiert sich danach
 * wieder nach Faelligkeit und Prioritaet. Der Fokus geht auf den Gruppenkopf,
 * weil der Knopf mit dem Neuzeichnen verschwindet.
 */
async function resetTaskOrder(groupEl, container) {
  const rowsEl = groupEl?.querySelector('.row-carrier');
  const key = groupEl?.dataset.groupId;
  if (!rowsEl || key === undefined) return;
  const ids = taskRows(rowsEl).map((row) => Number(row.dataset.swipeId));
  if (!ids.length) return;
  const label = groupEl.querySelector('.list-group__toggle span')?.textContent?.trim() ?? '';
  try {
    // Ein Zug derselben Gruppe, der noch gesichert wird, wuerde das Zuruecksetzen
    // ueberholen, und die Raenge waeren wieder da. Erst abwarten.
    await taskOrderRuns.get(key)?.done;
    await api.post('/tasks/reorder/reset', { ids });
    await reloadAfterSave(() => loadTasks(container));
    const el = container.querySelector('#tasks-reorder-announce');
    if (el) el.textContent = t('tasks.resetOrderDone', { group: label });
    const toggles = [...container.querySelectorAll('[data-group-toggle]')];
    toggles.find((b) => b.dataset.groupToggle === key)?.focus();
  } catch (err) {
    window.yuvomi.showToast(errorSentence(err), 'danger');
    await reloadIfTaskGone(err, container);
  }
}

/**
 * Je Kategorie-Gruppe eine eigene Instanz und kein `group`-Verbund: ein Zug in
 * eine andere Gruppe waere ein Kategoriewechsel, keine Umsortierung - dafuer
 * gibt es den Bearbeiten-Dialog.
 */
function wireTaskReorder(container) {
  destroyTaskSortables();
  const listEl = container.querySelector('#task-list');
  if (!listEl || !canReorderTasks(state.groupMode)) return;

  listEl.querySelectorAll('.task-group').forEach((groupEl) => {
    const rowsEl = groupEl.querySelector('.row-carrier');
    if (!rowsEl) return;
    refreshTaskHandleLabels(rowsEl);
    makeSortable(rowsEl, {
      handle: '.list-row__drag',
      draggable: '.swipe-row',
      onEnd: (evt) => persistTaskOrder(groupEl, container, evt?.item),
    }).then((inst) => { if (inst) taskSortables.push(inst); })
      .catch(() => { /* ohne SortableJS bleibt der Tastaturpfad */ });
  });

  // Einmal pro #task-list-Element: renderTaskList() tauscht nur dessen Inhalt
  // aus, ein Listener je Aufruf stapelte sich mit jedem Neuzeichnen.
  if (listEl.dataset.reorderWired) return;
  listEl.dataset.reorderWired = '1';
  listEl.addEventListener('click', (e) => {
    const reset = e.target.closest?.('[data-group-reset]');
    if (reset) resetTaskOrder(reset.closest('.task-group'), container);
  });
  listEl.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const handle = e.target.closest?.('.list-row__drag');
    if (!handle) return;
    e.preventDefault();
    moveTaskRow(handle.closest('.swipe-row'), e.key === 'ArrowUp' ? -1 : 1, container);
  });
}

// --------------------------------------------------------
// Event-Verdrahtung
// --------------------------------------------------------


/**
 * Alles am Seitenkopf, was von der gewaehlten Ansicht abhaengt - an EINER
 * Stelle.
 *
 * Vorher stand dieselbe Bedingung zweimal da: einmal als Interpolation im
 * Anfangs-Markup, einmal im Klick-Handler des Umschalters. Mit zwei Ansichten
 * ging das gerade noch gut; mit der dritten waeren es zwei Listen gewesen, die
 * auseinanderlaufen koennen, und eine davon haette den Verlauf vergessen.
 *
 * Sichtbarkeit ueber [hidden] statt style.display: ein Zustand, den auch
 * assistive Technik als „nicht vorhanden" liest.
 */
function syncViewToggle(container) {
  container.querySelectorAll('#view-toggle [data-view]').forEach((b) => {
    const on = b.dataset.view === state.viewMode;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

function syncViewChrome(container) {
  const mode = state.viewMode;
  const isList = mode === 'list';
  const isHistory = mode === 'history';

  syncViewToggle(container);

  // EIN KOPF, EINE BREITE (#1012, nach der Kalender-Entscheidung vom
  // 2026-08-27): der Kopf steht ueber drei Koerpern und haelt die Kante des
  // breitesten, des Kanban-Boards. Bis dahin toggelte der Kopf seinen
  // Lesemass-Modifier mit der Ansicht (Critique 2026-08-13) und sprang beim
  // Wechsel - genau das, was @Kyrodan gemeldet hat. Das Lesemass haengt jetzt
  // wie im Kalender an der SEITE: die Wurzel ist `app-page--full` (kein Mass),
  // Liste und Verlauf holen sich die Lesebahn per `is-reading-measure` zurueck,
  // ihre Zeilen kappen sich selbst daran (layout.css, Lesemass-Liste), das
  // Board bleibt ungekappt. Das gilt auch fuer die Kopfregel mobil
  // (2026-09-26): der Kopf wird NICHT --narrow, obwohl die Liste bei 720px
  // endet - ein Kopf, der mit der Ansicht die Breite wechselt, ist genau der
  // Sprung aus #1012 (DECISIONS.md §3).
  // Die Gegenrichtung - Seite auf Lesemass, Kopf freigeben - gibt es nicht:
  // PAGE-016 verlangt, dass ein Mass, das etwas kappt, im Kopf sichtbar ist.
  container.querySelector('.tasks-page')?.classList.toggle('is-reading-measure', !isKanbanMode());
  // LISTE + DETAIL IN LISTE UND VERLAUF (#1550, Entscheidung 2026-09-29). Ab
  // der Schwelle steht neben einem Verlaufseintrag seine Aufgabe, so wie neben
  // einer Zeile der Liste - damit enden Liste, Brett und Verlauf an derselben
  // Aussenkante. Unter der Schwelle behaelt der Verlauf wie die Liste die
  // Lesebahn (`is-reading-measure` oben). Bis dahin endete er bei 1440 436px
  // vor dem Kopf: die leere rechte Haelfte, die die Breitenregel nicht mehr
  // zulaesst. Das Brett bleibt Flaeche; ohne die Klasse ist die Wurzel dort
  // auch kein Container: die Detailspalte bleibt verborgen, und nichts im
  // Brett bezieht sich auf einen neuen Containing Block (Drag-Ghosts,
  // fixierte Ebenen). Die Auswahl raeumt setViewMode bei jedem Wechsel ab.
  container.querySelector('.tasks-page')?.classList.toggle('app-page--list-detail', !isKanbanMode());
  syncSplitHeight(container);

  // Suche, Filter und Sammelauswahl fragen alle nach AUFGABEN. Der Verlauf
  // zeigt Vorgaenge - ein Statusfilter darueber waere eine Auswahl, die nichts
  // veraendern kann. Die Gruppierung steht im Filterblatt und fragt dort beim
  // Oeffnen selbst nach der Ansicht.
  //
  // DER KOPF BEHAELT SEINE FORM (R23, D13; Critique G2 "Verlauf verschiebt
  // Kopf"). Der Filterknopf verschwand im Verlauf mit `hidden`, und Segment,
  // Menue und Primaerknopf rueckten um seine 48px nach rechts - der Kopf
  // sprang bei jedem Wechsel. Er bleibt jetzt stehen. Die Suche steht links
  // vor dem Segment, ihr Weggang verschiebt nichts, was rechts steht.
  //
  // SEIN PLATZ BLEIBT, DER KNOPF GEHT (Critique R24, G2-Aufgaben-P3-3). Seit
  // R23 stand er im Verlauf ausgegraut da - ein Werkzeug, das sichtbar nichts
  // tut und nicht sagt, warum. Jetzt haelt er nur seinen Platz
  // (`.is-vacant` = `visibility: hidden`, tasks.css): nichts rueckt, und es
  // gibt weder ein totes Ziel fuer den Finger noch eines fuer die Tastatur
  // oder den Screenreader (`visibility` nimmt ihn aus beiden).
  const search = container.querySelector('.tasks-toolbar__search');
  if (search) search.hidden = isHistory;
  const filterBtn = container.querySelector('#tasks-filter-btn');
  if (filterBtn) {
    filterBtn.hidden = false;
    filterBtn.disabled = false;
    filterBtn.classList.toggle('is-vacant', isHistory);
  }
  syncFilterMenu(container);
  if (!isList) {
    state.bulkSelectMode = false;
    state.selectedTaskIds.clear();
  }
  // Das Menue wird nicht neu gebaut (Fokus, offener Zustand): Haken und
  // Sperre der beiden Eintraege, die an der Ansicht haengen, zieht es nach.
  const menu = container.querySelector('#tasks-tools-menu');
  syncPopoverMenuItem(menu, 'view-history', isHistory);
  syncPopoverMenuItem(menu, 'view-list', mode === 'list');
  syncPopoverMenuItem(menu, 'view-kanban', mode === 'kanban');
  syncPopoverMenuItem(menu, 'bulk-select', state.bulkSelectMode);
  const bulkItem = menu?.querySelector('.popover-menu__item[data-action="bulk-select"]');
  if (bulkItem) bulkItem.disabled = !isList;
  syncSortMode(container);
  // Die Auswahl zu LEEREN raeumt die Pille nicht weg: sie steht, bis
  // updateBulkActionsBar sie abraeumt. Ohne diesen Aufruf blieb
  // „Erledigt / Archivieren / Loeschen" ueber dem Verlauf stehen - mit leerer
  // Auswahl, also Kapseln ohne Gegenstand.
  updateBulkActionsBar(container);
}

/**
 * SORTIERMODUS AM FINGER (R23, D13). Ohne schwebenden Zeiger stehen die Griffe
 * der Handordnung nur, solange die Seitenwurzel `.is-sorting` traegt
 * (list-row.css) - Mehr-Knopf und Griff lagen sonst nebeneinander an der
 * Daumenkante. Der Eintrag im Werkzeugmenue schaltet um und traegt den Haken;
 * wo es keine Handordnung gibt (anderes Gruppieren, Brett, Verlauf, Auswahl,
 * ohne Recht), ist er abgeschaltet und der Modus aus.
 */
function setSortMode(container, on) {
  const page = container.querySelector('.tasks-page');
  const allowed = canReorderTasks(state.groupMode);
  page?.classList.toggle('is-sorting', Boolean(on && allowed));
  syncSortMode(container);
}

function syncSortMode(container) {
  const page = container.querySelector('.tasks-page');
  const allowed = canReorderTasks(state.groupMode);
  if (!allowed) page?.classList.remove('is-sorting');
  const menu = container.querySelector('#tasks-tools-menu');
  syncPopoverMenuItem(menu, 'sort-mode', Boolean(page?.classList.contains('is-sorting')));
  const item = menu?.querySelector('.popover-menu__item[data-action="sort-mode"]');
  if (item) item.disabled = !allowed;
}

/** Zaehler der Ansichtswechsel - nur der juengste zeichnet (setViewMode). */
let viewSwitchSeq = 0;

/** Nimmt die Ansicht die volle Content-Spalte ein? */
function isKanbanMode() {
  return state.viewMode === 'kanban';
}

function wireViewToggle(container) {
  const toggle = container.querySelector('#view-toggle');
  if (!toggle) return;
  syncViewChrome(container);
  toggle.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => setViewMode(container, btn.dataset.view));
  });
  // Die Kapsel gleitet zwischen Liste, Kanban und Verlauf
  // (utils/segment-indicator.js, D8) und folgt `aria-pressed` aus
  // syncViewChrome selbst.
  attachSegmentIndicator(toggle);
}

/**
 * Ansicht wechseln - aus dem Segment (Liste/Kanban/Verlauf) und aus dem
 * Menue (mobil), ueber EINEN Weg, damit Merker, Kopf und Abfrage nie auseinander-
 * laufen.
 */
function setViewMode(container, mode) {
  if (mode === state.viewMode) return;
  state.viewMode = mode;
  localStorage.setItem('yuvomi-tasks-view', state.viewMode);
  // DIE AUSWAHL GEHOERT ZU DEN ZEILEN DER ANSICHT, DIE GEHT. Liste und Verlauf
  // teilen sich EINE Spalte (#1550), aber nicht ihre Zeilen: eine Aufgabe aus
  // der Liste stuende rechts neben einem Verlauf ohne ihre Zeile. Ein Wechsel
  // ist ein neuer Zusammenhang wie ein Ordnerwechsel in Mail - die neue
  // Ansicht waehlt ihre erste Zeile vor, sobald sie steht (`repick`), das
  // Brett gar keine (dort steht keine Spalte). Ersetzt, nicht gestapelt: der
  // Wechsel selbst schreibt keinen Zurueck-Schritt.
  taskMd?.clear({ history: 'replace', repick: true });
  renderFilters(container);
  // Das Segment antwortet sofort (die Kapsel gleitet), der Koerper erst, wenn
  // die neue Ansicht steht.
  syncViewToggle(container);

  // KEIN ZWISCHENBILD (R23, D13; Critique G2: 13-76 ms blasse Liste, Shift
  // 0,61). Bis hier dimmte der Wechsel die alte Ansicht auf 0,4 und stellte
  // Kopfmass und Spaltenform (`is-reading-measure`, Liste + Detail) sofort um -
  // die alte Liste stand ein paar Frames blass in der Breite des Bretts. Jetzt
  // bleibt die alte Ansicht unveraendert stehen, bis die neue geladen ist; dann
  // tauschen Kopf und Koerper im selben Task, also im selben Bild (R22-D1: ein
  // Schnitt, kein Sprung). Ein zweiter Wechsel waehrend des Ladens gewinnt:
  // der erste zeichnet dann nichts mehr.
  const seq = ++viewSwitchSeq;
  const current = () => seq === viewSwitchSeq && state.viewMode === mode;
  const swap = () => {
    if (!current()) return false;
    syncViewChrome(container);
    return true;
  };
  // Der Verlauf holt Vorgaenge, die beiden anderen Ansichten Aufgaben - zwei
  // Abfragen, und der Umschalter darf nicht die falsche fahren. Ein
  // gemeinsames loadTasks() haette den Verlauf mit einer Aufgabenliste
  // befuellt, die er gar nicht anzeigt.
  if (mode === 'history') {
    loadHistory(container, { beforeRender: swap });
    return;
  }
  // Task-Menge neu laden: der Kanban lädt alle Stati (kein status-Param),
  // die Liste wendet den Statusfilter wieder an (Audit A1-07/P3). Fällt bei
  // Netzfehler auf ein reines Re-Render der vorhandenen Aufgaben zurück.
  fetchTasks().catch(() => {}).then(() => {
    if (!swap()) return;
    renderTaskList(container);
    updateBulkActionsBar(container);
  });
}

/**
 * Das Werkzeugmenue und der Filterknopf im Kopf. Die Menue-Eintraege tragen
 * `data-action`; ein Listener am Kopf reicht (das Panel liegt im Top-Layer,
 * haengt im DOM aber im Kopf - ein Klick darin steigt dorthin auf).
 */
function wireToolbar(container) {
  const toolbar = container.querySelector('.tasks-toolbar');
  if (!toolbar) return;
  toolbar.addEventListener('click', (e) => {
    if (e.target.closest('#tasks-filter-btn')) {
      openTaskFilters(container);
      return;
    }
    const item = pageToolsActionEl(e.target);
    if (!item || item.disabled) return;
    // Der Fokus steht auf einem Eintrag, den das Menue gerade versteckt hat.
    // Ein Dialog (Kategorien, Tags) gaebe ihn beim Schliessen dorthin zurueck,
    // und er fiele aufs Dokument - also vorher auf den Menueknopf.
    toolbar.querySelector('.page-tools-btn')?.focus();
    switch (item.dataset.action) {
      case 'view-history':
        setViewMode(container, 'history');
        break;
      case 'view-list':
        setViewMode(container, 'list');
        break;
      case 'view-kanban':
        setViewMode(container, 'kanban');
        break;
      case 'bulk-select':
        toggleBulkSelect(container);
        break;
      case 'sort-mode':
        setSortMode(container, !container.querySelector('.tasks-page')?.classList.contains('is-sorting'));
        break;
      case 'bulk-archive':
        runBulkAction('archive', container);
        break;
      case 'bulk-tag-add':
        runBulkAction('tag-add', container);
        break;
      case 'bulk-tag-remove':
        runBulkAction('tag-remove', container);
        break;
      case 'open-filters':
        openTaskFilters(container);
        break;
      case 'manage-categories':
        if (!readOnly()) openTaskCategoryManager(container);
        break;
      case 'manage-tags':
        if (!readOnly()) openTagManager(container);
        break;
      default:
    }
  });
  // Die Zahl am "..." steht von Anfang an, und eine Drehung ueber die Schwelle
  // zieht ihren Namen nach (#2425).
  syncFilterMenu(container);
  if (typeof ResizeObserver === 'function') {
    const resize = new ResizeObserver(() => syncFilterMenu(container));
    resize.observe(toolbar);
    pageSignal?.addEventListener('abort', () => resize.disconnect(), { once: true });
  }
}

function wireNewTaskBtn(container) {
  const handler = () => {
    // Der FAB liegt in der Shell-Layer (am Zeigergeraet im Kopf angedockt) und
    // wird ueber html[data-module-readonly] per CSS ausgeblendet (layout.css).
    // Der Riegel bleibt trotzdem: eine CSS-Regel ist keine Sperre.
    if (readOnly()) return;
    openTaskModal({ users: state.users }, container);
  };
  findPageFab('fab-new-task')?.addEventListener('click', handler);
}

/**
 * Die Sammelaktionen der Mehrfachauswahl - in der Pille der Shell
 * (utils/bulk-pill.js), wie Einkauf, Kontakte und Vorrat (Re-Critique
 * 2026-09-27, D5). Vorher stand hier eine eigene Leiste ueber der Liste mit
 * sechs `.btn`-Knoepfen und einem gefuellten roten „Loeschen", ohne Weg
 * zurueck ausser ueber das Menue.
 *
 * DIE PILLE IST EINZEILIG, und ihre Kapseln schrumpfen nie - also traegt sie
 * drei: den Status, Loeschen und „Fertig", den sichtbaren Ausstieg. Der Status
 * ist EINE Kapsel, die dem Bestand folgt: sind alle gewaehlten Aufgaben
 * erledigt, heisst sie „Offen", sonst „Erledigt". Ablegen und die beiden
 * Tag-Aktionen stehen waehrend der Auswahl beschriftet im Werkzeugmenue
 * (syncBulkMenu). Gemessen bei 390px (2026-09-27): mit „Archivieren" als
 * vierter Kapsel blieben dem Subjekt auf Deutsch 30 von 86px („3 …"), und
 * Ungarisch („Befejezettként jelölés") liefe ueber die Pille hinaus.
 *
 * Loeschen fragt in der Pille (`confirm`) und bleibt danach fuenf Sekunden
 * rueckgaengig zu machen (handleBulkDelete) - die Frage schuetzt vor dem
 * Fehltipp neben „Fertig", das Rueckgaengig vor dem Irrtum.
 */
function updateBulkActionsBar(container) {
  // Ein spaet ankommender Neuaufbau einer verlassenen Seite darf die Pille
  // eines anderen Moduls nicht abraeumen.
  if (container && container.isConnected === false) return;
  syncBulkMenu(container);
  // EIN WEG FUER DIE AUSWAHL (R19): in der Spalte „N ausgewaehlt" (Muster
  // Mail), im Brett und unter der Schwelle die Pille - setSelectionBulk.
  if (!state.bulkSelectMode || readOnly()) { setSelectionBulk(taskMd, null); return; }
  const n = state.selectedTaskIds.size;
  const actions = [];
  if (n > 0) {
    const chosen = state.tasks.filter((task) => state.selectedTaskIds.has(task.id));
    const allDone = chosen.length > 0 && chosen.every((task) => task.status === 'done');
    actions.push(
      {
        label: t(allDone ? 'tasks.bulkMarkOpen' : 'tasks.bulkMarkDone'),
        onClick: () => runBulkAction(allDone ? 'mark-open' : 'mark-done', container),
      },
      // ABLEGEN AUCH FUER OFFENE AUFGABEN, SICHTBAR (R20, Re-Critique
      // 2026-10-17, Alex): in der Spalte stand nur „Erledigt" - wer offene
      // Aufgaben ablegen wollte, musste den Eintrag im Werkzeugmenue kennen.
      // In der Spalte ist Platz; in der Pille bleibt es beim Menue (siehe
      // oben, Ungarisch bei 390px), daher `paneOnly`.
      ...(chosen.some((task) => !isArchived(task)) ? [{
        label: t('tasks.bulkArchive'),
        paneOnly: true,
        onClick: () => runBulkAction('archive', container),
      }] : []),
      {
        label: t('tasks.bulkDelete'),
        // Der Name ist eine Aussage, die Frage gehoert dem Bestaetigungsschritt (#1723).
        ariaLabel: t('tasks.bulkDeleteLabel', { count: n }),
        count: n,
        danger: true,
        confirm: { question: t('tasks.bulkDeleteAsk', { count: n }) },
        onClick: () => runBulkAction('delete', container),
      },
    );
  }
  actions.push({ label: t('tasks.bulkFinish'), onClick: () => exitBulkSelect(container) });
  setSelectionBulk(taskMd, { label: t('tasks.bulkSelectedCount', { count: n }), actions });
}

/**
 * Ablegen und die Tag-Eintraege des Werkzeugmenues gibt es nur waehrend der
 * Auswahl, und erst mit einer Aufgabe darin sind sie bedienbar.
 */
function syncBulkMenu(container) {
  const menu = container?.querySelector?.('#tasks-tools-menu');
  if (!menu) return;
  const on = state.bulkSelectMode && !readOnly();
  menu.querySelectorAll('.popover-menu__item[data-action="bulk-archive"], .popover-menu__item[data-action^="bulk-tag-"]').forEach((item) => {
    item.hidden = !on;
    item.disabled = !on || state.selectedTaskIds.size === 0;
  });
}

/** Eine Sammelaktion auf die aktuelle Auswahl. */
async function runBulkAction(action, container) {
  if (readOnly()) return;
  const taskIds = [...state.selectedTaskIds];
  if (taskIds.length === 0) return;

  // Löschen läuft über dasselbe Optimistic-Undo-Muster wie der Einzel-Delete.
  if (action === 'delete') {
    handleBulkDelete(taskIds, container);
    return;
  }

  if (action === 'tag-add' || action === 'tag-remove') {
    openBulkTagDialog(taskIds, action === 'tag-add' ? 'add' : 'remove', container);
    return;
  }

  if (action === 'archive') {
    state.selectedTaskIds.clear();
    updateBulkActionsBar(container);
    await archiveTaskIds(taskIds, container);
    return;
  }

  const scope = window.yuvomi?.feedbackScope?.() ?? null;
  try {
    if (action === 'mark-done' || action === 'mark-open') {
      const status = action === 'mark-done' ? 'done' : 'open';
      await Promise.all(taskIds.map(id => api.patch(`/tasks/${id}/status`, { status })));
      window.yuvomi.showToast(t('tasks.bulkStatusChanged'), 'success', 3000, null, { scope });
    }

    state.selectedTaskIds.clear();
    updateBulkActionsBar(container);
    await loadTasks(container);
  } catch (err) {
    window.yuvomi.showToast(errorSentence(err), 'danger');
    await reloadIfTaskGone(err, container);
  }
}

/**
 * Mehrfachauswahl an/aus - ein Schalter im Werkzeugmenue (menuitemcheckbox).
 * Den Zustand traegt der Haken im Menue; sichtbar ist er ausserdem an den
 * Auswahlkreisen jeder Zeile und an der Pille.
 */
function toggleBulkSelect(container) {
  if (state.bulkSelectMode) { exitBulkSelect(container); return; }
  // Die Mehrfachauswahl existiert nur fuer die Sammelaktionen, und die
  // schreiben alle. Ohne sie waere sie eine Auswahl ohne Verb.
  if (readOnly() || state.viewMode !== 'list') return;
  state.bulkSelectMode = true;
  state.selectedTaskIds.clear();
  syncPopoverMenuItem(container.querySelector('#tasks-tools-menu'), 'bulk-select', true);
  renderTaskList(container);
}

/**
 * Der Ausstieg - aus „Fertig" in der Pille, dem Menue-Haken oder Escape.
 * Stand der Fokus in der Pille, die gleich verschwindet, geht er an den
 * Menueknopf, ueber den man hineingekommen ist - sonst fiele er auf <body>.
 */
function exitBulkSelect(container) {
  if (!state.bulkSelectMode) return;
  const pillHadFocus = !!document.activeElement?.closest?.('.list-bulkbar');
  state.bulkSelectMode = false;
  state.selectedTaskIds.clear();
  syncPopoverMenuItem(container.querySelector('#tasks-tools-menu'), 'bulk-select', false);
  renderTaskList(container);
  if (pillHadFocus) container.querySelector('.tasks-toolbar .page-tools-btn')?.focus();
}

/** Escape beendet die Auswahl - ein Modus, den nur das Menue verlaesst, waere eine Falle. */
function wireBulkEscape(container) {
  const onKey = (e) => {
    if (e.key !== 'Escape' || !state.bulkSelectMode || e.defaultPrevented) return;
    if (!container.isConnected) { document.removeEventListener('keydown', onKey); return; }
    // Ein offener Dialog oder ein offenes Menue schliesst zuerst selbst.
    if (document.querySelector('.modal-overlay')) return;
    try { if (document.querySelector(':popover-open')) return; } catch { /* alter Browser */ }
    exitBulkSelect(container);
  };
  document.addEventListener('keydown', onKey, pageSignal ? { signal: pageSignal } : undefined);
}

/** Ein Tipp auf den Auswahlkreis: in die Auswahl oder heraus. */
function toggleTaskSelection(btn, container) {
  const taskId = Number(btn.dataset.id);
  if (!Number.isInteger(taskId)) return;
  const on = !state.selectedTaskIds.has(taskId);
  if (on) state.selectedTaskIds.add(taskId);
  else state.selectedTaskIds.delete(taskId);
  btn.classList.toggle('select-circle--on', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.closest('.task-card')?.classList.toggle('task-card--selected', on);
  vibrate(10);
  updateBulkActionsBar(container);
}

// Server-Obergrenze von POST /tasks/archive (MAX_BULK_TASKS in
// server/routes/tasks.js). Mehr als das schickt der Client in Teilen.
const ARCHIVE_BATCH = 500;

/**
 * Mehrere Aufgaben ablegen - ein Aufruf je 500 IDs statt einer je Aufgabe
 * (#1250). Die Mehrfachauswahl lief vorher als Promise.all ueber
 * PATCH /:id/archive: bei einer gesperrten Aufgabe oder dem Ratenlimit brach
 * sie mit einer Fehlermeldung ab und lud NICHT neu, obwohl der Rest schon
 * abgelegt war - die Liste zeigte dann Aufgaben, die es dort nicht mehr gab.
 *
 * Geschickt werden die IDs, die die Ansicht zeigt, nie "alles Erledigte": was
 * jemand anderes erledigt, nachdem die Liste gezeichnet war, bleibt liegen.
 * Gesperrte Aufgaben ueberspringt der Server und zaehlt sie; der Toast sagt
 * das, statt eine stille Teilausfuehrung als Erfolg zu melden. Neu geladen
 * wird in jedem Fall, auch nach einem Fehler.
 */
async function archiveTaskIds(taskIds, container) {
  let skipped = 0;
  const scope = window.yuvomi?.feedbackScope?.() ?? null;
  try {
    for (let i = 0; i < taskIds.length; i += ARCHIVE_BATCH) {
      const res = await api.post('/tasks/archive', { ids: taskIds.slice(i, i + ARCHIVE_BATCH) });
      skipped += res?.data?.skipped ?? 0;
    }
    window.yuvomi.showToast(
      skipped
        ? `${t('tasks.bulkArchived')} ${t('tasks.tagsSkippedLocked', { count: skipped })}`
        : t('tasks.bulkArchived'),
      'success', 3000, null, { scope });
  } catch (err) {
    window.yuvomi.showToast(errorSentence(err), 'danger');
  }
  // Wie beim Ansichtswechsel: scheitert das Nachladen am Netz, wird wenigstens
  // der vorhandene Bestand neu gezeichnet.
  await loadTasks(container).catch(() => renderTaskList(container));
}

// Bulk-Delete mit Optimistic-Update + Undo-Toast — spiegelt handleDeleteTask
// für mehrere Aufgaben: Karten sofort ausblenden, 5s Undo-Fenster, dann erst
// die API-Aufrufe. Ersetzt den nativen window.confirm-Dialog (Critique P1).
function handleBulkDelete(taskIds, container) {
  const els = taskIds
    .map(id => container.querySelector(`[data-task-id="${id}"]`))
    .filter(Boolean);
  const prevDisplay = new Map();
  els.forEach(el => { prevDisplay.set(el, el.style.display); el.style.display = 'none'; });

  state.selectedTaskIds.clear();
  updateBulkActionsBar(container);

  // DIE SPALTE FOLGT SOFORT, nicht erst nach dem Rueckgaengig-Fenster. Stand
  // die angezeigte Aufgabe in der Loeschung, blieben ihre Aktionen (Bearbeiten,
  // Status, Ablage, Loeschen) sonst fuenf Sekunden bedienbar neben einer Liste,
  // in der sie schon fehlt. Dieselbe Regel wie beim Austritt einer einzelnen
  // Zeile: weiter auf die Nachbarin, sonst Leerzustand.
  const listEl = container.querySelector('#task-list');
  const shown = taskMd?.selectedId() ?? null;
  const shownGoes = shown != null && listEl && taskIds.some((id) => String(id) === String(shown));
  if (shownGoes) moveSelectionOn(listEl, mdRowIds(listEl), shown);
  const movedTo = shownGoes ? (taskMd?.selectedId() ?? null) : null;

  const restore = () => {
    els.forEach(el => { el.style.display = prevDisplay.get(el) ?? ''; });
    // Rueckgaengig: die Aufgabe kommt auch rechts zurueck - ausser der Nutzer
    // hat in der Zwischenzeit selbst etwas anderes gewaehlt.
    if (shownGoes && taskMd && taskMd.selectedId() === movedTo && taskMd.isSplit()) {
      taskMd.select(shown, { history: 'replace' });
    }
  };

  scheduleUndoableDelete({
    message: t('tasks.bulkDeleted'),
    commit: async ({ keepalive }) => {
      // Erinnerungen gehen mit der Aufgabe - serverseitig, siehe
      // deleteTaskWithUndo() in components/task-detail.js.
      // Je Aufgabe: schon geloescht ist ein Erfolg (#1909).
      await Promise.all(taskIds.map(async (id) => {
        try {
          await api.delete(`/tasks/${id}`, { keepalive });
        } catch (err) {
          if (!isAlreadyDeleted(err, 'tasks_task_not_found')) throw err;
        }
      }));
      if (keepalive) return; // Seite verschwindet — kein UI-Refresh mehr
      refreshReminders();
      await loadTasks(container);
    },
    restore: (err) => {
      restore();
      if (err) window.yuvomi.showToast(errorSentence(err), 'danger');
    },
  });
}

/**
 * Abhaken mit benannter Person (#1205) - der zweite Weg zu demselben Uebergang.
 *
 * ER NIMMT DIE OPTIMISTISCHE ANIMATION BEWUSST NICHT MIT. Die gehoert zum
 * gedrueckten Haken (die Quittung gehoert genau dieser Beruehrung); hier wurde
 * ein Menueeintrag gewaehlt, und der Haken hat niemand angefasst. Was bleibt,
 * ist der Teil, der die Bedienung traegt: Neuladen und dieselbe Quittung mit
 * Rueckweg wie Tipp und Wisch - mit dem Namen darin, weil sonst nichts auf dem
 * Schirm verriete, wem die Erledigung gerade zugeschrieben wurde.
 *
 * AM WANDTABLETT OHNE RUECKWEG (#1209), und das ist die Fortsetzung derselben
 * Regel, die den Statusknopf dort weglaesst: ein Display darf nicht
 * zuruecknehmen. Der Toast bot den Weg trotzdem an - im Browser gemessen: ein
 * Tipp auf „Rueckgaengig" lief in 403 und zeigte die rohe englische
 * Serverantwort auf einer deutschen Oberflaeche. Den Knopf wegzulassen und den
 * Rueckweg fuenf Sekunden lang daneben zu legen ist dasselbe falsche Angebot,
 * nur fluechtiger.
 */
async function completeTaskFor(container, taskId, userId) {
  // AM DISPLAY AUS `displayPeople`, SONST AUS `state.users`. Beide Listen
  // tragen den Namen, aber nur die erste ist die, aus der die Wahl kam - und
  // sie ist die einzige, die das Tablett sicher hat: `/tasks/meta/options`
  // liegt heute in seinem Scope, und faellt das je weg, hiesse die Quittung
  // „Erledigt von ." statt zu scheitern.
  const quelle = actingAsDisplay() ? (state.displayPeople ?? []) : (state.users ?? []);
  const person = quelle.find((u) => u.id === userId);
  // Die Quittung braucht die Antwort (Serie, #1603) - sie kommt nach dem
  // Roundtrip, aber nie im naechsten Modul (Modul-Marke, R24).
  const scope = window.yuvomi?.feedbackScope?.() ?? null;
  try {
    const response = await toggleTaskStatus(taskId, 'open', userId);
    await reloadWithRowMotion(container, taskId);
    // EIN Toast, nie zwei: bei einer Serie sagt derselbe Satz, wer es war UND
    // wann es weitergeht (#1603) - auch am Wandtablett, wo die neue Zeile sonst
    // wie ein Haken aussieht, der nicht gehalten hat.
    const name = person?.display_name ?? '';
    window.yuvomi.showToast(
      seriesDoneText(response, { name }) ?? t('tasks.doneByToast', { name }),
      'default',
      5000,
      actingAsDisplay() ? null : async () => {
        try {
          await toggleTaskStatus(taskId, 'done');
          await reloadWithRowMotion(container, taskId);
        } catch (err) {
          window.yuvomi.showToast(errorSentence(err), 'danger');
          await reloadIfTaskGone(err, container);
        }
      },
      { scope },
    );
  } catch (err) {
    window.yuvomi.showToast(errorSentence(err), 'danger');
    await loadTasks(container);
  }
}

/**
 * DIE PERSONENWAHL AM KONTEXTMENUE DER ZEILE (R9 M1).
 *
 * Mobil steht der Knopf „Wer hat erledigt?" nicht mehr in der Zeile (tasks.css,
 * Raster unter 640px): er nahm dem Titel 44px, und sein Ziel lag 0px neben dem
 * Haken - gemessen 7 von 12 Titeln abgeschnitten, Fehlgriff Haken/Picker
 * (Re-Critique 2026-09-27, A3 P1-1). Die Frage bleibt an drei Stellen offen:
 * in der Detailansicht (task-detail.js), per Long-Press auf die Zeile und per
 * Kontextmenue (Rechtsklick, Menue-Taste, Android-Long-Press). Alle drei
 * oeffnen DASSELBE Panel, das renderDoerPicker schon rendert - kein zweites
 * Menue mit eigener Liste, das auseinanderlaufen koennte.
 *
 * GEOEFFNET WIRD ERST NACH DEM LOSLASSEN, und das ist keine Geschmacksfrage:
 * das Light-Dismiss der Popover-API schliesst beim `pointerup` jedes Popover,
 * das nicht schon beim `pointerdown` offen war. Ein Menue, das mitten im
 * Druck aufgeht, ginge beim Loslassen sofort wieder zu. Waehrend des Drucks
 * quittiert deshalb nur die Vibration, dass er erkannt ist.
 */
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;

function doerPanelOf(card) {
  return card?.querySelector?.(`.popover-menu[id^="${DOER_PANEL_PREFIX}"]`) ?? null;
}

/**
 * DAS MENUE GEHT DORT AUF, WO DIE ZEILE ANGEFASST WURDE (R22 S9). Sein Knopf
 * steht unsichtbar am Zeilenanfang; an ihm gerechnet hing es am Laptop ueber
 * der Seitenleiste neben der Liste. Die Menue-Taste liefert keinen Zeiger
 * (0/0) - dann steht es unter dem Zeilenanfang, wo der Fokusring ist.
 */
function doerMenuPoint(card, e) {
  if (e && (e.clientX || e.clientY)) return { x: e.clientX, y: e.clientY };
  const rect = card?.getBoundingClientRect?.();
  return rect ? { x: rect.left + 12, y: rect.bottom } : null;
}

function openDoerMenu(card, point) {
  return showPopoverMenuAt(doerPanelOf(card), point);
}

function wireDoerContextMenu(listEl) {
  let press = null;
  let swallowClick = false;
  const clear = () => {
    if (press?.timer) clearTimeout(press.timer);
    press = null;
  };
  const openAfterRelease = (card, primary, point) => {
    // Der Klick, der dem Loslassen folgt, gehoert zum Druck und nicht zur
    // Zeile - sonst hakte er ab oder oeffnete das Detail. Nur fuer die
    // Primaertaste: ein Rechtsklick erzeugt keinen `click`, und ein stehen
    // gebliebener Riegel schluckte den naechsten echten.
    if (primary) {
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, LONG_PRESS_MS);
    }
    setTimeout(() => openDoerMenu(card, point), 0);
  };

  listEl.addEventListener('pointerdown', (e) => {
    clear();
    if (state.bulkSelectMode) return;
    // Der Griff der Handordnung gehoert dem Umsortieren: ein Halten daran ohne
    // Bewegung oeffnete sonst beim Loslassen die Personenauswahl.
    if (e.target.closest?.('.list-row__drag')) return;
    const card = e.target.closest?.('.task-card');
    if (!doerPanelOf(card) || e.target.closest('.popover-menu')) return;
    const primary = e.pointerType !== 'mouse' || e.button === 0;
    press = { card, x: e.clientX, y: e.clientY, armed: false, primary, timer: null };
    // Die Maus hat ihr Kontextmenue (Rechtsklick) - ein Halten mit der
    // linken Taste ist dort ein Markieren, keine Frage nach der Person.
    if (e.pointerType !== 'mouse') {
      press.timer = setTimeout(() => {
        if (!press) return;
        press.timer = null;
        press.armed = true;
        vibrate(15);
      }, LONG_PRESS_MS);
    }
  });
  listEl.addEventListener('pointermove', (e) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > LONG_PRESS_SLOP) clear();
  });
  listEl.addEventListener('pointerup', () => {
    if (press?.armed) openAfterRelease(press.card, press.primary, { x: press.x, y: press.y });
    clear();
  });
  // Der Browser uebernimmt die Geste (Scrollen, Systemmenue): war der Druck
  // schon erkannt, steht die Frage trotzdem - sonst verpuffte er.
  listEl.addEventListener('pointercancel', () => {
    if (press?.armed) openAfterRelease(press.card, false, { x: press.x, y: press.y });
    clear();
  });
  listEl.addEventListener('contextmenu', (e) => {
    if (state.bulkSelectMode) return;
    const card = e.target.closest?.('.task-card');
    if (!doerPanelOf(card)) return;
    e.preventDefault();
    // Waehrend eines Drucks (macOS-Rechtsklick, Android-Long-Press) erst nach
    // dem Loslassen oeffnen; sonst sofort (Menue-Taste, Windows nach mouseup).
    if (press && press.card === card) {
      if (press.timer) clearTimeout(press.timer);
      press.timer = null;
      press.armed = true;
      return;
    }
    openDoerMenu(card, doerMenuPoint(card, e));
  });
  listEl.addEventListener('click', (e) => {
    if (!swallowClick) return;
    swallowClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, { capture: true });
}

function wireTaskList(container) {
  const listEl = container.querySelector('#task-list');
  if (!listEl) return;

  // Positionierung, Light-Dismiss und Pfeiltasten der Personenauswahl kommen
  // aus der geteilten Popover-Mechanik. Die Wurzel ist `container` und nicht
  // `listEl`: `toggle`/`beforetoggle` steigen nicht auf, und die Panels sitzen
  // im Top-Layer - ein Listener an der Liste selbst sieht sie nie.
  installPopoverMenus(container);
  wireDoerContextMenu(listEl);

  listEl.addEventListener('click', async (e) => {
    const target = e.target.closest('[data-action]');
    if (!target) {
      // IM AUSWAHLMODUS IST DIE GANZE ZEILE DAS ZIEL (R20, Re-Critique
      // 2026-10-17 A1 P2-5). Nur Kreis und Titel waehlten aus; ein Tipp auf
      // die Metazeile oder die Avatare darunter tat nichts - eine tote Flaeche
      // mitten in einer Zeile, die gerade als Ganzes waehlbar sein soll.
      if (state.bulkSelectMode && !readOnly()) {
        const circle = e.target.closest('.task-card__main')?.querySelector('[data-action="toggle-select"]');
        if (circle) toggleTaskSelection(circle, container);
      }
      return;
    }
    const action = target.dataset.action;
    const id     = target.dataset.id;

    // Der eine Riegel fuer alle Zeilen-Aktionen (siehe READ_SAFE_ACTIONS).
    // Ausgeblendet ist nicht dasselbe wie unerreichbar: ein Knopf, den es im
    // Markup nicht mehr gibt, kann trotzdem noch am Bildschirm stehen, wenn die
    // Liste ihn vor einem Rechtewechsel gezeichnet hat.
    const erlaubt = READ_SAFE_ACTIONS.has(action)
      || (actingAsDisplay() && DISPLAY_WRITE_ACTIONS.has(action));
    if (readOnly() && !erlaubt) return;

    if (action === 'toggle-select') {
      toggleTaskSelection(target, container);
      return;
    }
    // Im Auswahlmodus waehlt auch der Titel aus, statt zu oeffnen - die ganze
    // Zeile ist dann Auswahlflaeche, wie in Apples Erinnerungen.
    if (action === 'open-task' && state.bulkSelectMode) {
      const circle = target.closest('.task-card')?.querySelector('[data-action="toggle-select"]');
      if (circle) toggleTaskSelection(circle, container);
      return;
    }

    if (action === 'toggle-status') {
      const status = target.dataset.status;
      const nextStatus = status === 'done' ? 'open' : 'done';
      // Eine fremde Serie hakt die andere App ab (#2506): kein Haken, der beim
      // Neuladen zurueckspringt, sondern gleich der Satz, wo es geht.
      if (nextStatus === 'done' && taskSnapshot(id)?.foreignSeries) {
        window.yuvomi.showToast(t('tasks.errorForeignSeries'), 'default');
        return;
      }
      vibrate(15);
      // Beide Zustandsklassen führen, nicht nur die neue anhängen: der Knopf
      // trug sonst `--open` UND `--done` gleichzeitig (gemessen 2026-08-28),
      // und die Regel, die zuletzt im Stylesheet steht, gewann das Aussehen.
      target.classList.toggle('task-status-btn--done', nextStatus === 'done');
      target.classList.toggle('task-status-btn--open', nextStatus !== 'done');
      target.closest('.task-card')?.classList.toggle('task-card--done', nextStatus === 'done');
      // Die Quittung startet JETZT und läuft neben dem Roundtrip, nicht danach:
      // `loadTasks()` ersetzt den Knopf, und ohne dieses Warten war sie in 0
      // von 6 Messungen zu sehen. Seit R18 loest sie dieser Handler aus, nicht
      // mehr die Zustandsklasse (siehe acknowledgeCheck()) - auch beim
      // Zuruecknehmen.
      const settled = acknowledgeCheck(target, { checked: nextStatus === 'done' });
      // Die Haltezeit laeuft ab dem Tipp, neben dem Roundtrip - ein langsames
      // Netz verlaengert sie nicht noch einmal (EXIT_HOLD_MS).
      const holdUntil = performance.now() + EXIT_HOLD_MS;
      const before = taskSnapshot(id);
      // Derselbe Rückweg wie beim Wischen - und dieselbe Quittung, mit dem
      // Tipp (R24): sie wartet weder auf den Server noch auf den Austritt.
      const pending = toggleTaskStatus(id, status);
      acknowledgeStatusToggle(container, id, nextStatus, pending, before);
      try {
        await pending;
        await settled;
        await reloadWithRowMotion(container, id, { holdUntil });
      } catch (err) {
        window.yuvomi.showToast(toggleFailedSentence(err, id, nextStatus), 'danger');
        await loadTasks(container);
      }
    }

    if (action === 'pick-doer') {
      const taskId = doerPanelTaskId(target);
      const userId = Number(target.dataset.id);
      if (taskId && Number.isInteger(userId)) {
        vibrate(15);
        await completeTaskFor(container, taskId, userId);
      }
      return;
    }

    if (action === 'toggle-subtasks') {
      const subtaskList = document.getElementById(`subtasks-${id}`);
      if (subtaskList) {
        const open = subtaskList.classList.toggle('subtask-list--visible');
        target.setAttribute('aria-expanded', String(open));
      }
    }

    if (action === 'toggle-subtask') {
      // DER RIEGEL NEBEN DEM WEGGELASSENEN ATTRIBUT. `disabled` im Markup
      // verhindert den Klick, aber dieser Handler haengt delegiert an der
      // Liste, und die Liste wird auch von anderen Stellen neu gezeichnet - ein
      // Zustand, in dem beides auseinanderlaeuft, faellt sonst still in die 400
      // des Servers. Zwei Zeilen fuer eine Zusicherung, die sonst an einem
      // Attribut haengt.
      if (actingAsDisplay()) return;
      // Wie der grosse Haken: Zustand und Quittung im Moment des Tipps, das
      // Neuzeichnen wartet auf beides (R18 - vorher kam der Haken erst mit der
      // Antwort, und die Quittung spielte auf JEDER erledigten Teilaufgabe).
      const subtaskDone = target.dataset.status !== 'done';
      target.classList.toggle('check-ring--done', subtaskDone);
      const settled = acknowledgeCheck(target, { checked: subtaskDone });
      try {
        await toggleSubtaskStatus(id, target.dataset.status);
        await settled;
        await loadTasks(container);
      } catch (err) {
        // Der vorgezogene Haken geht zurueck - der Server kennt ihn nicht.
        target.classList.toggle('check-ring--done', !subtaskDone);
        window.yuvomi.showToast(errorSentence(err), 'danger');
        await reloadIfTaskGone(err, container);
      }
    }

    // LISTE + DETAIL: ab der Schwelle waehlt der Titel die Zeile aus, und das
    // Detail steht rechts daneben; darunter oeffnet er wie bisher das Sheet.
    // Der Stift steht in der Spaltenform nicht (tasks.css), er fuehrt deshalb
    // weiter den Weg unter der Schwelle.
    if (action === 'open-task') {
      if (taskMd) taskMd.open(id, target);
      else await openTaskSheet(id, container);
    }

    if (action === 'edit-task') await openTaskSheet(id, container);

    if (action === 'archive-task' || action === 'unarchive-task') {
      const archive = action === 'archive-task';
      const scope = window.yuvomi?.feedbackScope?.() ?? null;
      try {
        await setTaskArchived(id, archive);
        window.yuvomi.showToast(archive ? t('tasks.archivedToast') : t('tasks.unarchivedToast'), 'success', 3000, null, { scope });
        await loadTasks(container);
      } catch (err) {
        window.yuvomi.showToast(errorSentence(err), 'danger');
        await reloadIfTaskGone(err, container);
      }
    }

    // TEILAUFGABE AUS DER LISTE: die Leseansicht der Aufgabe oeffnet sich mit
    // der Eingabezeile (A3 P1-1) - dort legt Enter an und laesst den Fokus fuer
    // die naechste stehen. Frueher fragte hier ein modaler Prompt je Punkt.
    // Steht die Aufgabe schon rechts in der Spalte, geht nur das Feld dort auf.
    if (action === 'add-subtask') {
      const parentId = String(target.dataset.parent);
      const paneComposer = taskMd?.isSplit() && String(taskMd.selectedId()) === parentId
        ? container.querySelector('.detail-subtask--add')
        : null;
      if (paneComposer) {
        paneComposer.click();
      } else {
        composeSubtaskFor = parentId;
        if (taskMd) taskMd.open(parentId, target);
        else await openTaskSheet(parentId, container);
      }
    }

    if (action === 'rename-subtask') {
      await handleRenameSubtask(id, target.dataset.title, container);
    }

    if (action === 'delete-subtask') {
      handleDeleteSubtask(id, target.dataset.title, container);
    }
  });
}

// --------------------------------------------------------
// Haupt-Render
// --------------------------------------------------------

/**
 * Die geteilte Leseansicht mit dem Kontext DIESER Seite.
 *
 * Das Bearbeiten-Formular wird hier eingehaengt und nicht in der Komponente:
 * es gehoert dem Aufgabenmodul. Die Ansicht selbst kommt ohne aus (#918) - wer
 * sie ohne Mounter oeffnet, bekommt eine ohne Bearbeiten-Knopf statt einen,
 * der ins Leere fuehrt.
 */
// Die Aufgabe, deren Leseansicht mit offener Teilaufgaben-Zeile aufgehen soll
// (Aktion `add-subtask` der Liste). Einmal gelesen, dann verbraucht - sonst
// oeffnete jede spaetere Ansicht derselben Aufgabe das Feld mit.
let composeSubtaskFor = null;

function openTaskView(task, reminder, container, { pane = null } = {}) {
  const composeSubtask = composeSubtaskFor != null && composeSubtaskFor === String(task.id);
  composeSubtaskFor = null;
  openTaskDetail({
    task,
    composeSubtask,
    reminder,
    users: state.users,
    currentUserId: state.currentUserId,
    isAdmin: state.isAdmin,
    categories: state.categories,
    container,
    // In der Spalte zeigt die Ansicht ihre eigene Aenderung (Teilaufgabe,
    // Kommentar) schon selbst - die Liste zieht nach, ohne das Detail neu zu
    // malen und dabei den Fokus aus dem Knopf zu reissen, der ihn gerade hat.
    onChanged: pane ? () => loadTasks(container, { paneQuiet: true }) : () => loadTasks(container),
    pane,
    onClose: pane ? () => onPaneActionClosed(container) : undefined,
    // Bestaetigt geschrieben, Nachladen gescheitert: die Spalte neu zeichnen -
    // frisch vom Server oder als Fehlerzustand mit „Erneut versuchen".
    onStale: pane ? () => taskMd?.refresh({ repaint: true }) : undefined,
    // Ohne Mounter baut die geteilte Ansicht keinen Bearbeiten-Knopf (#918) -
    // besser als einer, der ins Leere fuehrt. openTaskDetail zieht denselben
    // Schluss ohnehin noch einmal ueber canEditTaskDefinition(); der Verzicht
    // hier spart den Umweg und sagt es an der Stelle, an der das Formular
    // eingehaengt wuerde.
    edit: readOnly() ? null : {
      mount: (panel, pane) => {
        // Working-Set VOR dem Rendern setzen: renderTagChips in wireTaskForm
        // liest ihn direkt danach.
        modalTags = normalizeTagList(task.tags);
        pane.insertAdjacentHTML('beforeend', renderModalContent({ task, users: state.users, reminder }));
        wireTaskForm(panel, { task, container });
      },
      // Aus der Detailspalte: das regulaere Formular-Modal, mit Fusszeile,
      // Verwerfen-Frage und Fokusfuehrung (detail-view.js, openInPane).
      standalone: pane ? () => openTaskModal({ task, users: state.users, reminder }, container) : undefined,
    },
  });
}

// --------------------------------------------------------
// Liste + Detail (Breitenregel, DESIGN.md; utils/master-detail.js)
//
// Ab der Schwelle steht rechts neben der Liste das Detail der AUSGEWAEHLTEN
// Aufgabe - wie in Erinnerungen auf dem Mac. In der Liste und im Verlauf
// (#1550: neben einem Eintrag steht seine Aufgabe), nicht im Brett: das
// braucht die ganze Flaeche. Die Wurzel traegt `.app-page--list-detail`
// deshalb nur dort (syncViewChrome), darunter und im Brett bleibt alles, wie
// es war. Beide Ansichten zeichnen in dasselbe `#task-list` und teilen sich
// EINE Instanz des Bausteins (es gibt je Seite hoechstens eine).
//
// Die Adresse ist `?open=<id>` und nicht `?id=`: diesen Deep-Link gibt es seit
// der globalen Suche (router.js), und EIN Parameter fuer beide Regime heisst,
// dass derselbe Link am Handy das Sheet oeffnet und am Desktop die Zeile waehlt.
// --------------------------------------------------------

/** Handle des Bausteins, solange die Seite steht; sonst null. */
let taskMd = null;
/** Das Router-Signal der Seite - der Wiederholen-Weg des Ladefehlers baut damit neu auf. */
let pageSignal = null;
/** Stand der ausgewaehlten Aufgabe beim letzten Zeichnen des Details. */
let paneTaskSig = null;
/** Eine Aktion der Spalte (Status, Ablage) hat sie abgemeldet - neu malen. */
let paneRepaintDue = false;

const TASK_DETAIL_PARAM = 'open';

/** Alle Zeilen-IDs in Dokumentreihenfolge (auch verborgene). */
function mdRowIds(listEl) {
  return [...listEl.querySelectorAll('[data-md-id]')].map((row) => row.dataset.mdId);
}

/** Die IDs der Zeilen, die gerade zu sehen sind. */
function visibleMdIds(listEl) {
  return new Set([...listEl.querySelectorAll('[data-md-id]')]
    .filter((row) => !row.hidden && row.getClientRects().length > 0)
    .map((row) => row.dataset.mdId));
}

/**
 * Die Nachbarin einer Zeile, die gegangen ist: zuerst die naechste darunter,
 * dann die darueber - wie Mail nach dem Loeschen einer Nachricht. `null`, wenn
 * keine mehr steht (dann Leerzustand).
 */
function neighborMdId(order, goneId, visible) {
  const index = order.indexOf(String(goneId));
  if (index < 0) return null;
  for (let i = index + 1; i < order.length; i += 1) if (visible.has(order[i])) return order[i];
  for (let i = index - 1; i >= 0; i -= 1) if (visible.has(order[i])) return order[i];
  return null;
}

/** Fingerabdruck einer Aufgabe aus der Liste - aendert er sich, ist das Detail alt. */
function taskSig(id) {
  const task = state.tasks.find((x) => String(x.id) === String(id));
  return task ? JSON.stringify(task) : null;
}

/**
 * Nach jedem Neuzeichnen der Liste: Auswahl halten, nachziehen oder weiterruecken.
 *
 * - Die Zeile steht noch: Auswahl bleibt (Abhaken, Filter, Suche). Hat sich
 *   die Aufgabe geaendert (Status aus der Liste, gespeichertes Formular),
 *   malt das Detail neu - ausser die Aenderung kam aus dem Detail selbst.
 * - Die Aufgabe ist noch da, nur nicht gezeichnet (Gruppe eingeklappt): die
 *   Auswahl bleibt stehen, bis die Zeile zurueckkommt.
 * - Sie hat die Ansicht verlassen (abgehakt unter „Offen", abgelegt,
 *   geloescht, weggefiltert): die Auswahl rueckt auf die Nachbarin, sonst
 *   Leerzustand. Die Adresse wird ersetzt, nicht gestapelt - das Weiterruecken
 *   ist keine Navigation, die ein Zurueck verdiente.
 */
function syncPaneAfterRender(listEl, orderBefore, { quiet = false } = {}) {
  if (!taskMd) return;
  const selected = taskMd.selectedId();
  if (selected == null) { taskMd.refresh(); return; }
  const row = listEl.querySelector(`[data-md-id="${CSS.escape(selected)}"]`);
  if (row) {
    const sig = taskSig(selected);
    const repaint = paneRepaintDue || (!quiet && paneTaskSig != null && sig !== paneTaskSig);
    paneRepaintDue = false;
    paneTaskSig = sig;
    taskMd.refresh({ repaint });
    return;
  }
  if (filteredTasks().some((task) => String(task.id) === selected)) return;
  moveSelectionOn(listEl, orderBefore, selected);
}

/**
 * Dasselbe fuer den Verlauf (#1550) - nach jedem Neuzeichnen seiner Eintraege.
 *
 * Der Verlauf hat keinen eigenen Bestand an Aufgaben, an dem sich ein
 * Fingerabdruck messen liesse (`taskSig` liest `state.tasks`, und dort steht
 * eine erledigte Aufgabe unter dem Statusfilter gar nicht). Die Frage ist
 * deshalb, WARUM neu gezeichnet wurde:
 *
 * - Nach einem Schreibvorgang (`afterWrite`, renderTaskList): die Zeile steht
 *   noch, dann malt das Detail neu - ausser die Aenderung kam aus ihm selbst
 *   (`quiet`). Ist sie weg (Haken zurueckgenommen, geloescht), rueckt die
 *   Auswahl auf die Nachbarin wie in der Liste.
 * - Sonst (Person gewechselt, Erneut versuchen, „Mehr anzeigen"): ein neuer
 *   Zusammenhang oder nur mehr Zeilen. Das entscheidet der Baustein selbst
 *   (refresh): bleibt die Zeile, bleibt die Auswahl; fiel eine gezeigte weg,
 *   steht die erste rechts.
 */
function syncHistoryPane(listEl, orderBefore, { afterWrite = false, quiet = false } = {}) {
  if (!taskMd) return;
  const selected = taskMd.selectedId();
  if (selected == null) { taskMd.refresh(); return; }
  if (listEl.querySelector(`[data-md-id="${CSS.escape(selected)}"]`)) {
    const repaint = paneRepaintDue || (afterWrite && !quiet);
    paneRepaintDue = false;
    taskMd.refresh({ repaint });
    return;
  }
  if (afterWrite) moveSelectionOn(listEl, orderBefore, selected);
  else taskMd.refresh();
}

/** Die ausgewaehlte Zeile ist weg: auf die Nachbarin oder in den Leerzustand. */
function moveSelectionOn(listEl, order, goneId) {
  paneRepaintDue = false;
  const next = taskMd.isSplit() ? neighborMdId(order, goneId, visibleMdIds(listEl)) : null;
  // Stand der Fokus auf der gegangenen Zeile, faellt er mit ihr auf <body>.
  // Dann geht er mit der Auswahl - Tastaturbedienung verliert sonst ihren Ort.
  const focusLost = !document.activeElement || document.activeElement === document.body;
  if (next) taskMd.select(next, { history: 'replace', focus: focusLost ? 'row' : false });
  else taskMd.clear({ history: 'replace' });
}

/**
 * Eine Aktion im Detail hat die Ansicht abgemeldet (detail-view.js ruft
 * `onClose` aus `close()`). Status und Ablage laden danach die Liste nach -
 * dort entscheidet syncPaneAfterRender. Das Loeschen blendet die Zeile sofort
 * aus und laedt erst nach dem Rueckgaengig-Fenster; die Auswahl rueckt deshalb
 * gleich weiter, statt fuenf Sekunden eine geloeschte Aufgabe zu zeigen.
 */
function onPaneActionClosed(container) {
  paneRepaintDue = true;
  setTimeout(() => {
    const listEl = container.querySelector('#task-list');
    const selected = taskMd?.selectedId();
    if (!listEl || selected == null || !taskMd.isSplit()) return;
    if (visibleMdIds(listEl).has(selected)) return;
    if (!listEl.querySelector(`[data-md-id="${CSS.escape(selected)}"]`)) return;
    moveSelectionOn(listEl, mdRowIds(listEl), selected);
  }, 0);
}

/**
 * Das Sheet bzw. Popover einer Aufgabe - der Weg unter der Schwelle.
 *
 * Erst zwei Anfragen, dann das Blatt. `signal` kommt vom Baustein (openNarrow)
 * und bricht ab, wenn in der Zwischenzeit Zurueck gedrueckt, das Fenster breit
 * (Detail in der Spalte) oder die Seite verlassen wurde - dann gilt das
 * Ergebnis nicht mehr, und ein Blatt legte sich ueber die neue Lage.
 */
async function openTaskSheet(id, container, signal = null) {
  try {
    const [task, reminder] = await Promise.all([
      loadTaskForEdit(id),
      loadReminderForTask(id),
    ]);
    if (signal?.aborted) return;
    openTaskView(task, reminder, container);
  } catch (err) {
    if (!signal?.aborted) window.yuvomi.showToast(t('tasks.loadError'), 'danger');
  }
}

/**
 * Das Detail einer Aufgabe in die Spalte zeichnen.
 *
 * Geladen wird die volle Aufgabe wie fuer das Sheet: die Listenzeile traegt
 * weder Beschreibung noch Dokumente. Dauert es, weicht der alte Inhalt einem
 * Skelett - sonst stuende die vorige Aufgabe neben der neuen Auswahl.
 */
async function renderTaskPane(id, body, signal, container) {
  const slow = setTimeout(() => {
    if (signal.aborted) return;
    body.replaceChildren();
    body.insertAdjacentHTML('beforeend', `
      <div class="tasks-pane-skeleton" aria-hidden="true">
        <div class="skeleton skeleton-line skeleton-line--medium"></div>
        <div class="skeleton skeleton-line skeleton-line--full"></div>
        <div class="skeleton skeleton-line skeleton-line--short"></div>
      </div>`);
  }, 150);
  let task = null;
  let reminder = null;
  try {
    [task, reminder] = await Promise.all([loadTaskForEdit(id), loadReminderForTask(id)]);
  } catch (err) {
    clearTimeout(slow);
    if (signal.aborted) return undefined;
    // Weg oder nicht (mehr) sichtbar: `false`, der Baustein faellt still in
    // den Leerzustand und nimmt `?open=` weg. Alles andere (Netz, 500) ist
    // voruebergehend: werfen - die Auswahl bleibt, und die Spalte zeigt den
    // Fehler mit „Erneut versuchen" (Vertrag in utils/master-detail.js).
    if (err?.status === 404 || err?.status === 403) return false;
    throw err;
  }
  clearTimeout(slow);
  if (signal.aborted) return undefined;
  if (!task) return false;
  paneTaskSig = taskSig(id);
  openTaskView(task, reminder, container, { pane: body });
  return undefined;
}

/**
 * Die Hoehenkette der Spaltenform. Beide Spalten scrollen fuer sich - dafuer
 * braucht `.split-view` eine feste Hoehe, und die bekommt sie nur, wenn die
 * Seite die Hauptspalte fuellt statt mit ihrem Inhalt zu wachsen. Eine
 * Container-Abfrage kann ihren eigenen Container nicht gestalten, also setzt
 * diese Funktion die Klasse - gefragt wird dabei das CSS (steht die
 * Detailspalte?), nicht eine zweite Schwelle.
 */
function syncSplitHeight(container) {
  const page = container.querySelector('.tasks-page');
  const detail = page?.querySelector('.split-view__detail');
  if (!page || !detail) return;
  // Unter 65rem Fensterbreite gibt es die Spalte sicher nicht (die Seite ist
  // nie breiter als das Fenster) - ohne die Abfrage loeste getComputedStyle
  // die Container-Abfrage auf und erzwang mobil zweimal je Wechsel ein Layout
  // (4x CPU: 13 ms, Critique R22-F F2.1).
  const wide = typeof window.matchMedia !== 'function' || window.matchMedia('(min-width: 65rem)').matches;
  // DAS BRETT BLEIBT IN DER KETTE (R24 S13, Critique G2-Aufgaben-P2-1). Ohne
  // `app-page--list-detail` hat das Brett keine Detailspalte, die man fragen
  // koennte; es gab die Kette deshalb ab, das Scrollen wanderte von der Liste
  // an `.app-content`, und Liste -> Kanban meldete bei 1440 einen Shift von
  // 0,0538 an `#task-list` (Chrome rechnete die alte Lage im Raum des alten
  // Scrollports). Jetzt fragt das Brett dieselbe Schwelle wie die Spalte -
  // 65rem Modulflaeche, `--layout-split-threshold` - an der Seitenbreite:
  // traegt die Flaeche Liste + Detail, scrollt im Brett die Liste selbst, nur
  // breiter, und der Wechsel ist ein Schnitt ohne Shift (D13).
  const split = wide && (isKanbanMode()
    ? page.clientWidth >= 65 * parseFloat(getComputedStyle(document.documentElement).fontSize)
    : getComputedStyle(detail).display !== 'none');
  page.classList.toggle('tasks-page--split', split);
  // In der Spaltenform scrollt die Liste selbst, nicht mehr `.app-content` -
  // sie traegt dann die Rolle, damit der Nachlauf der Shell-Flaechen (FAB,
  // Banner, Pille) an IHREM Ende reitet (layout.css, „Der Nachlauf gehoert an
  // das, was wirklich scrollt"). Darunter faellt die Rolle weg, und die Seite
  // scrollt wie bisher als Ganzes.
  page.querySelector('#task-list')?.classList.toggle('page-scrollport', split);
}

function mountTaskSplit(container, signal) {
  const root = container.querySelector('.tasks-split');
  const page = container.querySelector('.tasks-page');
  if (!root || !page || signal?.aborted) return;

  // Ein Deep-Link auf eine Aufgabe, die in dieser Liste nicht steht (erledigt,
  // abgelegt, weggefiltert - die globale Suche findet alle): keine Auswahl
  // ohne Zeile, sondern das Sheet wie bisher. Der Link BLEIBT in der Adresse,
  // solange das Blatt offen ist (Kopieren, Neuladen, Vor - Codex an #1477;
  // beim Schliessen geht er, R22 D2); der Baustein laesst nur diese
  // Anfangsauswahl liegen, statt sie ohne Zeile zu beanspruchen.
  const initial = new URLSearchParams(location.search).get(TASK_DETAIL_PARAM);
  // Die verlinkte Zeile muss stehen, auch wenn sie im ersten Aufbau erst
  // spaeter gekommen waere (utils/row-fill.js).
  if (initial) flushRowFill(container.querySelector('#task-list'));
  const sheetFor = initial && !root.querySelector(`[data-md-id="${CSS.escape(initial)}"]`) ? initial : null;

  taskMd = mountMasterDetail({
    root,
    param: TASK_DETAIL_PARAM,
    signal,
    deepLinkNarrow: true,
    claimInitial: sheetFor == null,
    // Die Spalte steht erst ab 65rem Seitenbreite (layout.css, module-surface);
    // darunter fragt der Baustein die Box nicht ab - das erzwang mobil im
    // Frame des Wechsels ein Layout der ganzen Liste (4x CPU: 13-18 ms).
    splitMedia: '(min-width: 65rem)',
    renderDetail: (id, body, ctx) => renderTaskPane(id, body, ctx.signal, container),
    openNarrow: (id, _trigger, { signal }) => openTaskSheet(id, container, signal),
    // Enter auf der gewaehlten Zeile: Bearbeiten, wie der Knopf im Kopf der
    // Spalte - ohne Schreibrecht steht dort keiner, dann fuehrt Enter ins
    // Detail.
    onEnter: () => {
      const edit = root.querySelector('#detail-pane-edit');
      if (edit) edit.click();
      else root.querySelector('.split-view__detail')?.focus();
    },
  });
  const handle = taskMd;
  // Eine laufende Auswahl zieht in die neue Spalte um (Neuaufbau der Liste).
  if (state.bulkSelectMode) updateBulkActionsBar(container);
  signal?.addEventListener('abort', () => {
    if (taskMd === handle) taskMd = null;
    paneTaskSig = null;
    paneRepaintDue = false;
  }, { once: true });

  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => syncSplitHeight(container));
    ro.observe(page);
    signal?.addEventListener('abort', () => ro.disconnect(), { once: true });
  }
  syncSplitHeight(container);
  // Ein Deep-Link weiter unten in der Liste: die gewaehlte Zeile ins Bild,
  // sonst steht rechts ein Detail, dessen Zeile niemand sieht.
  const chosen = taskMd.isSplit() && taskMd.selectedId() != null
    ? root.querySelector(`[data-md-id="${CSS.escape(taskMd.selectedId())}"]`)
    : null;
  chosen?.scrollIntoView?.({ block: 'nearest' });
  // Mit dem Signal der Seite: verlaesst der Nutzer sie waehrend der Anfragen,
  // geht kein Blatt ueber der Zielseite auf.
  if (sheetFor) {
    openTaskSheet(sheetFor, container, signal);
    // Das Blatt schliesst - `?open=` geht mit ihm (R22, D2).
    releaseAddressOnClose(TASK_DETAIL_PARAM, sheetFor, { signal });
  }
}

/**
 * Das Blatt dieses Moduls sicherstellen, wenn es von aussen geoeffnet wird.
 *
 * DER ROUTER HAELT GENAU EIN SEITEN-BLATT (loadPageStyle in router.js). Auf der
 * Uebersicht ist das dashboard.css, im Kalender calendar.css - tasks.css ist
 * dort nicht geladen. Die Leseansicht einer Aufgabe UND das Bearbeiten-Formular
 * holen ihr Aussehen aber von dort: Kommentare, Dokument-Chips,
 * Bildvorschauen, Etiketten, Prioritaets-Abzeichen, der Serienverlauf, und im
 * Formular die Tag-Zeile und die Feldhinweise. Ohne dieses Blatt erscheint das
 * alles fast ungestaltet - gemessen kam ein Etikett mit `border-radius: 0`
 * heraus und die Autorenzeile eines Kommentars mit Gewicht 400.
 *
 * EIN Blatt statt zweier Haelften, und das ist die eigentliche Entscheidung:
 * Die Regeln zwischen einem geteilten und einem Seiten-Blatt aufzuteilen hiesse,
 * bei jeder neuen Regel richtig einzusortieren - eine Sortierarbeit, die still
 * schiefgeht und zweimal schiefgegangen ist (`.priority-badge` blieb zurueck,
 * die Formularregeln alle). Wer das Modul von aussen oeffnet, bekommt sein
 * Blatt; das ist eine Regel statt einer Liste.
 *
 * GEWARTET WIRD DARAUF, sonst zeigt die Ansicht ihren Inhalt einmal roh.
 * Dasselbe Muster wie `loadReminderStyles` im Router, nur mit dem `onload`
 * davor. Der Fehlerfall loest ebenfalls auf: ein fehlendes Blatt ist ein
 * Schoenheitsfehler, kein Grund, die Aufgabe nicht zu zeigen.
 */
function ensureTaskStyles() {
  const href = '/styles/tasks.css';
  // Auch das Seiten-Blatt des Routers zaehlt: steht man auf /tasks, ist es da.
  if ([...document.styleSheets].some((sheet) => (sheet.href ?? '').endsWith(href))) return Promise.resolve();
  const vorhanden = document.querySelector(`link[data-task-styles][href="${href}"]`);
  if (vorhanden) return vorhanden.dataset.ready === '1'
    ? Promise.resolve()
    : new Promise((resolve) => vorhanden.addEventListener('load', resolve, { once: true }));

  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.taskStyles = '';
  const ready = new Promise((resolve) => {
    link.onload = () => { link.dataset.ready = '1'; resolve(); };
    link.onerror = () => { link.dataset.ready = '1'; resolve(); };
  });
  document.head.appendChild(link);
  return ready;
}

/**
 * Was Ansicht und Formular brauchen, wenn diese Seite nie stand (#918):
 * Mitglieder, Kategorien und Tags einmal holen, dazu den angemeldeten
 * Menschen. Ohne sie blieben @-Erwaehnungen unaufgeloest, die Kategoriezeile
 * zeigte ihren internen Schluessel und das Formular haette keine Auswahl
 * anzubieten. Geteilt von openTaskById und openNewTask.
 *
 * `meta` kommt OHNE `data`-Huelle: /tasks/meta/options antwortet mit den
 * Feldern direkt (server/routes/tasks.js), anders als die uebrigen Routen
 * dieses Moduls. Ein `meta.data?.users` daneben laese still `undefined`.
 */
async function ensureAwayMeta(user) {
  if (!state.users.length || !state.categories.length) {
    try {
      const { data: meta = {}, fromCache } = await api.getWithSource('/tasks/meta/options');
      const alleStale = fromCache === true;
      state.metaStale = { users: alleStale, categories: alleStale, tags: alleStale };
      state.users         = meta.users      ?? state.users;
      state.categories    = meta.categories ?? state.categories;
      state.allTags       = meta.tags       ?? state.allTags;
      state.defaultPoints = Number(meta.default_points) || state.defaultPoints;
    } catch { /* Ansicht steht auch ohne - nur weniger aufgeloest, siehe die Aufrufer. */ }
  }
  if (user) {
    state.currentUserId = user.id ?? null;
    state.isAdmin       = user.role === 'admin';
  }
}

/**
 * Die persoenlichen Vorgaben fuer eine NEUE Aufgabe (#695, #2125) aus den
 * Praeferenzen in den Zustand: Ziel, Sichtbarkeit, Sperre. EINE Stelle fuer
 * beide Wege - die Aufgabenseite (render) und "+ Neu > Aufgabe" vom Dashboard
 * (openNewTask). Mit #2130 las nur die Seite Sichtbarkeit und Sperre, und das
 * Formular vom Dashboard stand auf "alle"/offen, solange die Seite nicht da war.
 * @param {object|null|undefined} prefs  der Rumpf von `/preferences`
 */
function applyNewTaskDefaults(prefs) {
  state.defaultSyncTarget = prefs?.tasks_default_target || '';
  state.defaultVisibility = prefs?.tasks_default_visibility || 'all';
  state.defaultLocked = prefs?.tasks_default_locked === true;
}

/**
 * EINE NEUE AUFGABE ANLEGEN, OHNE AUF DIESER SEITE ZU STEHEN (DW, Ulas U2).
 * "+ Neu > Aufgabe" auf der Uebersicht wechselte hierher und klickte den FAB:
 * die Uebersicht war weg, und nach dem Speichern stand man in der Liste statt
 * dort, wo man angefangen hatte. Jetzt geht dasselbe Formular ueber der
 * aufrufenden Seite auf (wie openTaskById fuers Lesen), und nach dem Speichern
 * frischt `onChanged` genau diese Seite auf.
 *
 * Kein `container`: die aufrufende Seite haelt keine Aufgabenliste, in die
 * revealCreatedTask die neue Zeile einziehen liesse - mit der Uebersicht als
 * Container suchte es dort eine Zeile und zeichnete womoeglich die Liste
 * hinein.
 *
 * OHNE KATEGORIEN KEIN FORMULAR (wie in openTaskById): die Auswahl kaeme leer,
 * und das Speichern liefe in einen Fehler. Dann wirft der Aufruf, und der
 * Aufrufer nimmt den Weg ins Modul.
 * @param {{user?: object|null, onChanged?: () => (void|Promise<void>), signal?: AbortSignal|null}} [opts]
 *        `signal` ist das der aufrufenden Seite: geht sie, bevor das Formular
 *        bereit ist, geht es nicht mehr auf.
 */
export async function openNewTask({ user = null, onChanged = () => {}, signal = null } = {}) {
  if (readOnly() || signal?.aborted) return;
  // DAS STANDARDZIEL KOMMT MIT (Review p11, B7). Bis U2 lief "+ Neu > Aufgabe"
  // ueber die Aufgabenseite, deren render() die Praeferenzen las; ohne sie
  // stand das Formular auf "Nur lokal", und die Aufgabe kam nie in der
  // eingestellten CalDAV-Liste an. Scheitert die Anfrage, bleibt der Stand.
  const [,, prefs] = await Promise.all([
    ensureTaskStyles(),
    ensureAwayMeta(user),
    api.get('/preferences').catch(() => null),
  ]);
  // DIE SEITE DARUNTER IST GEGANGEN, waehrend geladen wurde (Review p11): das
  // Formular ginge sonst ueber der neuen Seite auf, mit `onChanged` der alten.
  if (signal?.aborted) return;
  if (prefs) applyNewTaskDefaults(prefs.data);
  if (!state.categories.length) throw new Error(t('tasks.loadError'));
  openTaskModal({ users: state.users, onChanged }, null);
}

/**
 * Eine Aufgabe oeffnen, ohne auf dieser Seite zu stehen (#918).
 *
 * Der Einstieg fuer die Uebersicht, die vier Kalenderansichten, das
 * Dringend-Widget und das Cockpit. Sie zeigen alle dieselbe Aufgabe an und
 * hatten bis dahin nur zwei Moeglichkeiten: ein eigenes, kleineres Kaertchen
 * bauen oder den Nutzer hierher schicken. Beide waren im Einsatz.
 *
 * Geladen wird hier, nicht beim Aufrufer: was eine Aufgabe zum Anzeigen
 * braucht - die vollstaendige Zeile, ihre Erinnerung, die Mitglieder und die
 * Kategorien des Haushalts - weiss dieses Modul, und ein Widget, das sich das
 * selbst zusammensucht, waere die naechste Fassung, die auseinanderlaeuft.
 *
 * `state` wird dabei nur gefuellt, soweit die Ansicht es liest; die Liste
 * dieser Seite bleibt unberuehrt, weil sie in diesem Fall gar nicht steht.
 *
 * @param {number|string} taskId
 * @param {{user?: object|null, container?: HTMLElement|null,
 *          onChanged?: () => (void|Promise<void>)}} opts
 *        `user` ist der angemeldete Mensch, so wie der Router ihn der
 *        aufrufenden Seite gibt. Er steht im Aufruf und wird NICHT aus einem
 *        Global geraten: an ihm haengt, wem seine eigenen Kommentare gehoeren
 *        und wer eine gesperrte Aufgabe umschreiben darf (#830). Fehlt er,
 *        bietet die Ansicht weniger an, als erlaubt waere - still und falsch.
 *        `container` ist die Umgebung, aus der geoeffnet wurde - sie liefert
 *        die Zeile fuers optimistische Ausblenden beim Loeschen. `onChanged`
 *        frischt genau diese Umgebung auf.
 */
export async function openTaskById(taskId, { user = null, container = null, onChanged = () => {} } = {}) {
  const [task, reminder] = await Promise.all([
    loadTaskForEdit(taskId),
    loadReminderForTask(taskId),
    ensureTaskStyles(),
  ]);
  if (!task) throw new Error(t('tasks.loadError'));
  await ensureAwayMeta(user);

  // OHNE KATEGORIEN KEIN FORMULAR. Die Auswahl wird aus `state.categories`
  // gebaut; blieb der Aufruf oben ohne Antwort, stuende dort ein leeres
  // Auswahlfeld, und ein Speichern schickte eine leere Kategorie, die der
  // Server ablehnt - nachdem wartende Datei-Uploads bereits durch sind. Die
  // Leseansicht bleibt, der Bearbeiten-Knopf faellt weg: kein Knopf ist
  // ehrlicher als einer, der in einen Fehler laeuft (dieselbe Regel wie beim
  // fehlenden Mounter).
  const canOfferEdit = state.categories.length > 0;

  openTaskDetail({
    task,
    reminder,
    users: state.users,
    currentUserId: state.currentUserId,
    isAdmin: state.isAdmin,
    categories: state.categories,
    container,
    onChanged,
    edit: !canOfferEdit ? null : {
      mount: (panel, pane) => {
        modalTags = normalizeTagList(task.tags);
        pane.insertAdjacentHTML('beforeend', renderModalContent({ task, users: state.users, reminder }));
        // `container` reist MIT, obwohl es hier die Uebersicht ist und keine
        // Aufgabenliste haelt: sein zweiter Zweck ist das Ausblenden der Zeile
        // beim Loeschen. Ohne ihn haette derselbe Loeschbefehl zwei Verhalten -
        // ueber den Knopf der Leseansicht ginge die Zeile sofort, ueber den im
        // Formular bliebe sie den ganzen Rueckgaengig-Streifen lang stehen.
        // Nachgeladen wird trotzdem nichts Fremdes: `onChanged` ist gesetzt und
        // verdraengt den `loadTasks`-Default.
        wireTaskForm(panel, { task, container, onChanged });
      },
    },
  });
}

export async function render(container, { user, signal } = {}) {
  // Ein Wiederholen, das erst nach dem Wegnavigieren ankommt, baut nichts mehr:
  // es raeumte sonst unten die Instanz ab, die eine NEUE Aufgaben-Seite schon
  // eingehaengt hat.
  if (signal?.aborted) return;
  pageSignal = signal ?? null;
  // Jeder Besuch beginnt mit gedeckelten Spalten (KANBAN_COL_CAP).
  kanbanColsShown.clear();
  // Beim Verlassen gehen die Zieh-Instanzen mit (R20): sie hingen in einer
  // Modulvariablen und hielten ueber ihre Rueckrufe die ganze alte Liste fest.
  signal?.addEventListener('abort', () => { destroyTaskSortables(); destroyKanbanSortables(); }, { once: true });
  // Ein Neuaufbau (auch der Wiederholen-Weg des Ladefehlers) haengt die
  // Detailspalte frisch ein; die alte Instanz gehoert zur alten Wurzel.
  taskMd?.destroy();
  taskMd = null;
  paneTaskSig = null;
  paneRepaintDue = false;
  state.user = user ?? null;
  state.currentUserId = user?.id ?? null;
  // Die Auswahl gehoert zum Besuch, nicht zum Modul: die Shell raeumt die
  // Pille beim Seitenwechsel ab (router.js), also faengt auch der Modus neu an.
  state.bulkSelectMode = false;
  state.selectedTaskIds.clear();
  loadCollapsedGroups();
  loadCollapsedKanbanCols();
  // Die Rolle entscheidet nur darüber, ob ein fremder Kommentar entfernt werden
  // darf (#734) - der Server prüft dieselbe Bedingung noch einmal.
  state.isAdmin = user?.role === 'admin';

  restoreAssignedToMe();
  restoreGroupMode();

  // View-Mode: URL-Parameter > localStorage > Default 'list'
  const urlView = new URLSearchParams(window.location.search).get('view');
  const savedView = localStorage.getItem('yuvomi-tasks-view');
  const KNOWN_VIEWS = ['list', 'kanban', 'history'];
  state.viewMode = KNOWN_VIEWS.includes(urlView) ? urlView
    : KNOWN_VIEWS.includes(savedView) ? savedView
    : 'list';

  // showFuture aus localStorage wiederherstellen
  try { state.showFuture = localStorage.getItem(SHOW_FUTURE_KEY) === '1'; } catch {}
  // „Bis heute faellig" kommt nur aus der Adresse (siehe state.dueToday).
  applyDueTodayFromAddress(window.location.search);

  const isKanban = state.viewMode === 'kanban';
  // Was nur die Aufgabenliste betrifft, blendet `syncViewChrome` gleich nach
  // dem Einhängen aus - hier steht bewusst keine zweite Fassung derselben
  // Bedingung. `isHistory` traegt nur den Anfangszustand des Umschalters.
  const isHistory = state.viewMode === 'history';

  // Initiales Skeleton (all values are from i18n keys or hardcoded constants, no user data)
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <div class="tasks-page app-page app-page--full${state.viewMode !== 'kanban' ? ' app-page--list-detail' : ''}" data-composition="full">
      <div class="page-toolbar page-toolbar--wrap page-toolbar--title-tools tasks-toolbar">
        <h1 class="page-toolbar__title">${t('tasks.title')}</h1>
        ${renderPageSearch({
          id: 'tasks-search',
          label: t('tasks.searchPlaceholder'),
          placeholder: t('tasks.searchPlaceholder'),
          value: state.searchQuery,
          clearLabel: t('common.searchClear'),
          className: 'tasks-toolbar__search page-toolbar__center',
        })}
        <div class="page-toolbar__actions">
          <!-- KOPFREGEL MOBIL (2026-09-26): unter dem Large Title EINE Zeile -
               Such-Icon, Ansicht, „Filter (n)" und EIN Werkzeugmenue, wie in
               den Dokumenten. Vorher standen hier sechs lose Knoepfe (Liste,
               Kanban, Verlauf, Mehrfachauswahl, Kategorien, Tags), die Suche
               fiel dadurch allein in eine dritte Zeile, und darunter kam noch
               eine Chipzeile: Kopf 176px, erste Aufgabe bei y=287 (A3 P1-2).
               Die Chipzeile ist ins Filterblatt gewandert - "Offen", "Mir
               zugewiesen", "Geplante" und die Gruppierung stehen dort
               beschriftet, die ZAHL am Knopf sagt, dass etwas gesetzt ist
               (Kalender-Muster). Der Verlauf ist seit R19 die dritte Wahl im
               Segment: als Menue-Schalter hatte er keinen aktiven Ort. -->
          ${/* DIE ANSICHTSWAHL IST DAS KANON-SEGMENT (D1, Critique 2026-10-16):
                `.segmented` in der Icon-Variante mit gleitender Kapsel statt des
                eigenen `.group-toggle`. Unter 768px steht sie als Einfachauswahl
                im Werkzeugmenue (wie in den Dokumenten): Lupe, Filter und Menue
                passen dann neben den Large Title, und die zweite Kopfzeile
                entfaellt (Kopfregel mobil 1a). Unter 390px passen nur noch
                zwei Knoepfe, der Filter steht dort ebenfalls im Menue (#2425). */ ''}
          <div class="segmented segmented--icons tasks-view-toggle" id="view-toggle" role="group" aria-label="${t('tasks.viewToggleLabel')}">
            <button type="button" class="segmented__item${isKanban || isHistory ? '' : ' is-active'}" data-view="list"
                    title="${t('tasks.listView')}" aria-label="${t('tasks.listView')}" aria-pressed="${!isKanban && !isHistory}">
              <i data-lucide="list" class="icon-md" aria-hidden="true"></i>
              <span class="tasks-view-toggle__label">${t('tasks.listView')}</span>
            </button>
            <button type="button" class="segmented__item${isKanban ? ' is-active' : ''}" data-view="kanban"
                    title="${t('tasks.kanbanView')}" aria-label="${t('tasks.kanbanView')}" aria-pressed="${isKanban}">
              <i data-lucide="columns" class="icon-md" aria-hidden="true"></i>
              <span class="tasks-view-toggle__label">${t('tasks.kanbanView')}</span>
            </button>
            <button type="button" class="segmented__item${isHistory ? ' is-active' : ''}" data-view="history"
                    title="${t('tasks.historyView')}" aria-label="${t('tasks.historyView')}" aria-pressed="${isHistory}">
              <i data-lucide="history" class="icon-md" aria-hidden="true"></i>
              <span class="tasks-view-toggle__label">${t('tasks.historyView')}</span>
            </button>
          </div>
          ${/* D2: der Ausloeser ist ein Kopf-Icon-Knopf, die Zahl aktiver Filter
                steht als Badge daran - kein Wort "Filter" mehr, das mobil die
                Titelzeile sprengte. */ ''}
          ${filterButtonHtml({ id: 'tasks-filter-btn', count: activeFilterCount(), className: 'tasks-toolbar__filter' })}
          ${/* Alles, was die Seite VERWALTET statt zeigt, steht beschriftet
                im Menue (documents-tools-btn). Die schreibenden Eintraege
                fehlen bei Nur-lesen (#467), der Verlauf bleibt: er zeigt nur. */ ''}
          ${pageToolsMenuHtml({ id: 'tasks-tools-menu', label: t('common.moreActions'), items: toolsMenuItems() })}
          ${/* DIE PRIMAERAKTION IST DER FAB (#fab-new-task, unten): die Shell
                dockt ihn am Zeigergeraet mit seinem Nomen hier an
                (dockFabIntoToolbar), wie in jedem Modul. Ein eigener Kopfknopf
                war die zweite Bauart derselben Handlung (Re-Critique
                2026-09-27, D3). */ ''}
        </div>
      </div>

      <div class="tasks-body">
        ${/* DIE SAMMELAKTIONEN STEHEN IN DER PILLE DER SHELL
              (utils/bulk-pill.js, updateBulkActionsBar), wie in Einkauf,
              Kontakten und Vorrat - nicht mehr als eigene Leiste ueber der
              Liste (Re-Critique 2026-09-27, D5). */ ''}
        <div class="sr-only" role="status" aria-live="polite" id="tasks-reorder-announce"></div>
        <div class="split-view tasks-split">
        <div id="task-list" class="split-view__list" data-scroll-port="tasks">
          ${[1,2,3].map(() => `
            <div class="widget-skeleton" style="margin-bottom:var(--space-2)">
              <div class="skeleton skeleton-line skeleton-line--medium" style="height:18px;margin-bottom:var(--space-3)"></div>
              <div class="skeleton skeleton-line skeleton-line--full" style="height:14px;margin-bottom:var(--space-2)"></div>
              <div class="skeleton skeleton-line skeleton-line--short" style="height:12px"></div>
            </div>`).join('')}
        </div>
        ${splitViewDetailHtml({
          id: 'tasks',
          label: t('tasks.detailPaneLabel'),
          empty: { icon: 'list-checks', title: t('tasks.pickOne'), hint: t('tasks.pickOneHint') },
        })}
        </div>
        ${readOnly() ? '' : `
        <button class="page-fab" id="fab-new-task" aria-label="${t('tasks.newTask')}" data-dock-label="${t('newLabel.tasks')}">
          <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
        </button>`}
      </div>
    </div>
  `);

  if (window.lucide) window.lucide.createIcons({ el: container });
  // Schon das Skelett steht in der Spaltenform, nicht erst die Liste.
  syncSplitHeight(container);

  // Daten laden (Filter-State aus vorheriger Session berücksichtigen)
  try {
    const [tasksData, metaData, preferencesData, displayPeople] = await Promise.all([
      api.get(`/tasks${taskQuery()}`),
      api.getWithSource('/tasks/meta/options'),
      // Reine Anzeigepräferenz: ein Fehler hier darf die Aufgabenliste nicht
      // mit in den Ladefehler ziehen, deshalb eigener Fallback.
      api.get('/preferences').catch(() => ({ data: {} })),
      // WER AN DIESEM TABLETT ABHAKEN DARF (#1209) - und warum nicht die Liste
      // aus `/tasks/meta/options`, die daneben schon geladen wird: die traegt
      // jedes Haushaltsmitglied, auch eines ohne Schreibrecht auf Aufgaben.
      // Der Picker bekaeme damit Namen, deren Wahl der Server mit 403
      // beantwortet, und an einer Kuechenwand sieht das aus wie ein kaputtes
      // Geraet. `/displays/people` beantwortet dieselbe Frage MIT der
      // Rechtelage, aus derselben Aufloesung wie die Absage.
      //
      // Der Fallback ist eine LEERE Liste und kein Rueckfall auf `meta.users`:
      // ohne Antwort weiss diese Seite nicht, wer abhaken darf, und eine
      // geratene Liste waere die zweite Wahrheit. Ohne Liste zeichnet sich kein
      // Picker - das ist die richtige Richtung fuer einen Irrtum.
      actingAsDisplay() ? api.get('/displays/people').catch(() => ({ data: [] })) : Promise.resolve({ data: [] }),
    ]);
    state.loadError = null;
    // `metaData` traegt jetzt `{ data, fromCache }` - der Rumpf steht in `.data`.
    const meta = metaData.data ?? {};
    // `/tasks/meta/options` bringt als einziger Pfad alle drei.
    const alleStale = metaData.fromCache === true;
    state.metaStale = { users: alleStale, categories: alleStale, tags: alleStale };
    state.tasks = tasksData.data ?? [];
    state.users = meta.users ?? [];
    state.displayPeople = (displayPeople.data ?? []).filter((p) => p.can_tick_off);
    state.categories = meta.categories ?? [];
    state.allTags = meta.tags ?? [];
    state.defaultPoints = Number(meta.default_points) || 0;
    state.subtasksExpandedByDefault = preferencesData.data?.tasks_subtasks_expanded === true;
    applyNewTaskDefaults(preferencesData.data);
  } catch (err) {
    console.error('[Tasks] Ladefehler:', err);
    // Der Toast allein war die falsche Antwort: er verging, und darunter blieb
    // „Keine Aufgaben - alles erledigt?" mit „Aufgabe erstellen" stehen. Bei
    // einem Serverfehler behauptet das nicht nur Datenverlust, es behauptet
    // Erledigung - und bietet als einzigen Ausweg eine schreibende Handlung.
    // Dieselbe Verwechslung, die Einkauf und Essensplan 2026-07-30 hatten
    // (Critique P0); `renderTaskList` prueft das Feld jetzt VOR dem Leer-Zweig.
    state.loadError = err;
    state.tasks = [];
    state.users = [];
    state.displayPeople = [];
    state.categories = [];
    state.allTags = [];
    state.metaStale = { users: false, categories: false, tags: false };
    state.defaultPoints = 0;
    state.subtasksExpandedByDefault = false;
    applyNewTaskDefaults(null);
  }

  // UI verdrahten
  installPopoverMenus(container);
  wireViewToggle(container);
  wireToolbar(container);
  wireNewTaskBtn(container);
  wireTaskList(container);
  wireBulkEscape(container);
  wireTagBadgeFilter(container);
  renderFilters(container);
  // Im Verlauf holt renderTaskList den Bestand selbst nach - er steckt nicht in
  // `/tasks`, und sein Ladefehler ist ein eigener.
  const firstPaint = renderTaskList(container);

  wirePageSearch(container, {
    id: 'tasks-search',
    onQuery: (value) => {
      state.searchQuery = value;
      renderTaskList(container);
    },
  });

  // Liste + Detail einhaengen - erst jetzt, weil die Zeilen stehen muessen:
  // der Deep-Link `?open=<id>` waehlt ab der Schwelle seine Zeile aus und
  // oeffnet darunter (und im Brett) die Detailansicht wie bisher. Der Verlauf
  // zeichnet seine Zeilen erst nach einer eigenen Anfrage (#1550): ohne das
  // Warten fehlte die Zeile beim Einhaengen, und ein `?open=` auf einen
  // Eintrag ginge als Blatt ueber der Spalte auf statt ihn auszuwaehlen.
  // `loadHistory` faengt seinen Fehler selbst ab und wirft nie.
  if (state.viewMode === 'history') await firstPaint;
  mountTaskSplit(container, signal);
}

// Testfläche: nur reine Funktionen, deren Vertrag außerhalb dieser Datei zählt.
export const __test = {
  groupBy, groupKey, formatDueDate, normalizeFilterSet, taskQuery, state,
  // Critique R21 (D15): der Satz eines zurueckgerollten Hakens.
  toggleFailedSentence,
  // E13: am Desktop haengen die Filter als Popover am Knopf (utils/filter-sheet.js).
  openTaskFilters,
  // R17: die neue Aufgabe kommt an (Gruppe auf, Zeile zieht ein, rollt ins Bild, ausgewaehlt).
  revealCreatedTask, toggleGroup,
  // R20: nach dem Abhaken faellt nur die Zeile, die Liste bleibt stehen.
  patchRowRemoval,
  // Die Quittung nach dem Abhaken (#1603), je Weg am laufenden Aufruf: Haken
  // und Wisch teilen sich eine, die Personenwahl und das Brett haben je ihre.
  acknowledgeStatusToggle, completeTaskFor, runColumnMove,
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
  kanbanBoardHtml, KANBAN_COLS, toggleKanbanCol, taskAdvancedTopics,
  // R22 (D17): eine Spalte zeigt hoechstens KANBAN_COL_CAP Karten, bis
  // "N weitere anzeigen" sie ganz zeigt.
  KANBAN_COL_CAP, showWholeKanbanCol,
  // Mobil blaettert das Brett (R9 M2): die Punkte ueber den Spalten und ihr
  // Tipp, der zur Spalte fuehrt.
  kanbanPagerHtml, wireKanbanPager,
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
  useTaskMd: (md) => { taskMd = md; paneTaskSig = null; paneRepaintDue = false; },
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
