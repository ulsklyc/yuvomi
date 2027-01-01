/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { collapseOut, expandIn } from '/utils/collapse.ts';
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { deferredReveal } from '/utils/swipe-reveal.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { isSoloHousehold } from '/utils/household.ts';
import { popoverMenuHtml } from '/utils/popover-menu.ts';
import { todayKey } from '/shared/date.ts';
import { zonedDateKey } from '/shared/timezone.ts';
import { historyDayLabel } from '/utils/day-label.ts';
import { describeRRule } from '/rrule-ui.ts';
import { PRIORITY_LABELS, statusLabel, FALLBACK_CATEGORY, isArchived, formatDueDate, routineDueText, repeatsElsewhere } from '/utils/task-fields.ts';
import { taskHooks, state } from '../state.ts';
import { readOnly, canEditTaskDefinition, reminderAccess, actingAsDisplay } from '../access.ts';
import { catLabel } from '../common.ts';
import { isGroupCollapsed, toggleGroup } from '../groups.ts';
import { toggleTagFilter } from '../filters-store.ts';
import type { Task } from '../types.ts';

// --------------------------------------------------------
// Hilfsfunktionen
// --------------------------------------------------------

// Sichtbarkeits-Indikator (#474): nur für eingeschränkte Elemente ein dezentes
// Icon — „Alle" bleibt icon-los (keine visuelle Flut, „Kraft ohne Lärm").
function renderVisibilityBadge(visibility: string | null | undefined): Markup {
  if (!visibility || visibility === 'all') return nothing;
  const icon  = visibility === 'private' ? 'lock' : 'users';
  const label = visibility === 'private'
    ? t('common.visibility.private')
    : t('common.visibility.assignees');
  return html`<span class="due-date task-card__visibility" title="${label}" aria-label="${label}">
            <i data-lucide="${icon}" class="icon-sm" aria-hidden="true"></i>
          </span>`;
}

// --------------------------------------------------------
// Render-Bausteine
// --------------------------------------------------------

// Die Stufe steht am PUNKT, nicht am Etikett: seit die Fuellung entfallen ist
// (Skalen-Regel, DESIGN.md) traegt `.priority-badge` keine Farbe mehr, und eine
// Modifier-Klasse ohne Regel ist tote Auszeichnung.
export function renderPriorityBadge(priority: string | null | undefined): Markup {
  if (priority === 'none') return nothing;
  return html`<span class="priority-badge">
    <span class="priority-dot priority-dot--${priority}"></span>
    ${PRIORITY_LABELS()[priority!] ?? priority}
  </span>`;
}

function renderDueDate(dateStr: string | null | undefined, timeStr: string | null | undefined, isDone: boolean = false): Markup {
  const d = formatDueDate(dateStr, timeStr, isDone);
  if (!d) return nothing;
  // Das Label steht in einem eigenen Span, damit es mit Ellipse enden kann
  // (R9 M1): am Flex-Chip selbst greift `text-overflow` nicht, dort wurde
  // „Überfällig - 24.09." hart abgeschnitten.
  return html`<span class="due-date ${d.cls}">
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
function renderStartDateBadge(startDateStr: string | null | undefined): Markup {
  if (!startDateStr) return nothing;
  const startKey = String(startDateStr).slice(0, 10);
  if (startKey <= todayKey()) return nothing;
  return html`<span class="due-date">
    <i data-lucide="calendar-clock" class="icon-sm" aria-hidden="true"></i> <span class="due-date__label">${t('tasks.startsOn', { date: dateText(startKey) })}</span>
  </span>`;
}

/** A routine's turn in the words of `routineDueText` (#1713): never "overdue". */
export function renderRoutineDue(task: Task): Markup {
  const due = routineDueText(task.due_date);
  if (!due) return nothing;
  return html`<span class="due-date ${due.cls}"><i data-lucide="calendar-clock" class="icon-sm" aria-hidden="true"></i> <span class="due-date__label">${due.label}</span></span>`;
}

/** The interval and the last completion of a routine, on a line of their own. */
function renderRoutineFacts(task: Task): Markup {
  const last = task.last_completion;
  let done = t('tasks.routineNeverDone');
  if (last) {
    const date = historyDayLabel(zonedDateKey(last.completed_at));
    done = last.person_name
      ? t('tasks.routineLastDone', { date, name: last.person_name })
      : t('tasks.routineLastDoneOn', { date });
  }
  const area = state.routineView !== 'area' && task.area_id != null
    ? state.routineAreas.find((a) => a.id === task.area_id)?.name ?? null
    : null;
  return html`<div class="task-card__routine">
    ${area ? html`<span>${area}</span>` : nothing}
    <span>${describeRRule(task.recurrence_rule)}</span>
    <span>${done}</span>
  </div>`;
}

export function renderSwipeRow(task: Task, inner: Markup): Markup {
  const isDone = task.status === 'done';
  return html`
    <div class="swipe-row" data-swipe-id="${task.id}" data-swipe-status="${task.status}">
      <div class="swipe-reveal swipe-reveal--done swipe-reveal--leading" aria-hidden="true">${deferredReveal(html`
        <i data-lucide="${isDone ? 'rotate-ccw' : 'check'}" class="icon-xl" aria-hidden="true"></i>
        <span>${isDone ? t('tasks.swipeOpen') : t('tasks.swipeDone')}</span>`)}
      </div>
      <div class="swipe-reveal swipe-reveal--edit swipe-reveal--trailing" aria-hidden="true">${deferredReveal(html`
        <i data-lucide="eye" class="icon-xl" aria-hidden="true"></i>
        <span>${t('tasks.swipeView')}</span>`)}
      </div>
      ${inner}
    </div>`;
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
function renderForeignSeriesBadge(task: Task): Markup {
  if (!repeatsElsewhere(task)) return nothing;
  const label = t('tasks.foreignSeries');
  return html`<span class="due-date" role="img" aria-label="${label}" title="${label}"><i data-lucide="repeat" class="icon-sm" aria-hidden="true"></i></span>`;
}

export function renderLockedBadge(task: Task): Markup {
  if (!task.locked) return nothing;
  const label = t('tasks.lockedBadge');
  return html`<span class="due-date" role="img" aria-label="${label}" title="${label}"><i data-lucide="lock" class="icon-sm" aria-hidden="true"></i></span>`;
}

/** DIE GLOCKE: an der Aufgabe meldet sich eine Erinnerung des Betrachters
 * (`has_reminder` aus GET /tasks, services/reminder-flags.js). Bis hierher sah
 * man das nur, wenn man die Aufgabe oeffnete.
 *
 * NICHT AN ERLEDIGTEN UND ABGELEGTEN AUFGABEN (#2687): sie sollen nicht mehr
 * erinnern, und die Glocke heisst „das meldet sich bei dir". Der Server laesst
 * sie dort schon weg; die Frage steht hier noch einmal, damit die Karte nicht
 * vom Alter ihres Zustands abhaengt. Beim Abhaken selbst nimmt tasks.css sie
 * mit dem Haken weg (`.task-card--done`). Nicht ohne Zugang zu
 * den Erinnerungen (reminderAccess): wo die Leseansicht die Zeile nicht zeigt,
 * zeigt die Liste keine Glocke.
 *
 * `role="img"` und das Wort der Leseansicht als Name, wie die Serienmarke
 * daneben - kein neuer Schluessel.
 * @param {{ has_reminder?: boolean, status?: string, archived_at?: string | null }} task */
export function renderReminderBadge(task: Task): Markup {
  if (task.has_reminder !== true || task.status === 'done' || task.archived_at || reminderAccess() === 'none') return nothing;
  return html`<span class="due-date task-card__reminder" role="img" aria-label="${t('reminders.sectionTitle')}"><i data-lucide="bell" class="icon-sm" aria-hidden="true"></i></span>`;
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
function subtaskToggleHtml(task: Task, expanded: boolean): Markup {
  return html`<button type="button" class="subtask-toggle" data-action="toggle-subtasks" data-id="${task.id}"
                    aria-expanded="${expanded ? 'true' : 'false'}" aria-controls="subtasks-${task.id}">
              <span class="sr-only">${t('tasks.subtasksLabel')}</span>
              <span>${task.subtask_done}/${task.subtask_total}</span>
              <i data-lucide="chevron-down" class="icon-sm subtask-toggle__chevron" aria-hidden="true"></i>
            </button>`;
}

/** Die Optionen einer Listenzeile. */
export interface TaskCardOptions {
  expandedSubtasks?: boolean;
  selecting?: boolean;
  selected?: boolean;
  showCategory?: boolean;
  reorderable?: boolean;
}

export function renderTaskCard(task: Task, opts: TaskCardOptions = {}): Markup {
  const { expandedSubtasks = false, selecting = false, selected = false, showCategory = true, reorderable = false } = opts;
  const isDone = task.status === 'done';
  const archived = isArchived(task);
  // Gesperrte Aufgabe (#830): abhaken bleibt, umschreiben nicht. Die Knoepfe,
  // die in einem 403 endeten, stehen deshalb gar nicht erst da.
  const canEdit = canEditTaskDefinition(task);
  const hasSubtasks = task.subtask_total! > 0;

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

  const subtasksMarkup = task.subtasks?.length
    ? task.subtasks.map((s) => html`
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
               (READ_SAFE_ACTIONS) und zeigt, was man gerade auswaehlt. */ nothing}
          ${darfAbhaken && !selecting ? html`
          <button class="subtask-item__checkbox check-ring check-ring--sm${s.status === 'done' ? ' check-ring--done' : ''}"
                  data-action="toggle-subtask" data-id="${s.id}"
                  data-status="${s.status}" aria-label="${t('tasks.subtaskMarkDone', { title: s.title })}">
            <i data-lucide="check" class="check-ring__check" aria-hidden="true"></i>
          </button>` : html`
          <span class="subtask-item__checkbox subtask-item__checkbox--static check-ring check-ring--sm check-ring--static${s.status === 'done' ? ' check-ring--done' : ''}"
                role="img" aria-label="${`${s.title}: ${statusLabel(s.status)}`}">
            <i data-lucide="check" class="check-ring__check" aria-hidden="true"></i>
          </span>`}
          <span class="subtask-item__title">${s.title}</span>
          ${/* UMBENENNEN UND LOESCHEN IM ZEILENMENUE (R23, D7): Stift und
               Papierkorb standen dauerhaft an jeder Teilaufgabe - zwei
               Handlungen neben dem Haken, der Papierkorb sichtbar rot. Dieselbe
               Endzone wie die Aufgabe darueber: EIN Mehr-Knopf. */ nothing}
          ${!selecting && canEditTaskDefinition(s, task) ? foreign(rowMenuHtml({
            id: `subtask-menu-${s.id}`,
            label: t('common.moreActionsNamed', { name: s.title }),
            className: 'subtask-item__action',
            defer: true,
            items: [
              { action: 'rename-subtask', id: s.id, icon: 'pencil', label: t('common.edit'), attrs: { 'data-title': s.title } },
              { action: 'delete-subtask', id: s.id, icon: 'trash-2', label: t('common.delete'), danger: true, attrs: { 'data-title': s.title } },
            ],
          })) : nothing}
        </div>`)
    : nothing;

  return html`
    <div class="task-card ${isDone ? 'task-card--done' : ''} ${archived ? 'task-card--archived' : ''}${selected ? ' task-card--selected' : ''}" data-task-id="${task.id}" data-md-id="${task.id}">
      <div class="list-row list-row--roomy task-card__main">
        ${/* IM AUSWAHLMODUS ERSETZT DER AUSWAHLKREIS DEN STATUSKREIS - er
             steht nicht daneben (Re-Critique 2026-09-27, D5; Muster: Apples
             Erinnerungen). Vorher sass eine native Checkbox im Browser-Blau
             VOR Haken und Personenwahl: drei Kreise in einer Zeile, und der
             Tipp auf den falschen hakte ab statt auszuwaehlen. Ein Modus, ein
             Kreis, eine Bedeutung - die Zeilenaktionen treten solange ab. */ nothing}
        ${selecting ? html`
        <button type="button" class="select-circle task-select-btn${selected ? ' select-circle--on' : ''}"
                data-action="toggle-select" data-id="${task.id}" aria-pressed="${selected}"
                aria-label="${t('tasks.selectTaskNamed', { title: task.title })}">
          <i data-lucide="check" class="select-circle__check" aria-hidden="true"></i>
        </button>
        ` : html`
        ${darfAbhaken ? html`
        <button class="task-status-btn task-status-btn--${task.status} check-ring"
                data-action="toggle-status" data-id="${task.id}" data-status="${task.status}"
                aria-label="${isDone ? t('tasks.markOpen', { title: task.title }) : t('tasks.markDone', { title: task.title })}">
          <i data-lucide="check" class="task-status-btn__check" aria-hidden="true"></i>
        </button>
        ` : actingAsDisplay() ? nothing : html`
        ${/* NUR BEI `tasks: read`, NICHT AM DISPLAY. Dort tritt die
             Personenauswahl an diese Stelle und traegt denselben Ring - ein
             Zeichen davor waere ein zweiter Kreis in derselben Zeile. Ein
             Mensch mit Leserecht bekommt keinen Picker, und ohne dieses
             Zeichen verschwaende die Zeile die Auskunft, die der Haken traegt:
             ob die Aufgabe erledigt ist. */ nothing}
        <span class="task-status-btn task-status-btn--${task.status} task-status-btn--static check-ring check-ring--static"
              role="img" aria-label="${`${task.title}: ${statusLabel(task.status)}`}">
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
             sich fuer sie ohnehin nicht. */ nothing}
        ${renderDoerPicker(task, isDone, archived)}
        `}

        <div class="task-card__body">
          <button type="button" class="task-card__title u-row-title" data-action="open-task" data-id="${task.id}" data-md-focus>
            ${task.title}
          </button>
          <div class="task-card__meta">
            ${archived ? html`<span class="due-date task-card__archived"><i data-lucide="archive" class="icon-sm" aria-hidden="true"></i>${t('tasks.statusArchived')}</span>` : nothing}
            ${renderPriorityBadge(task.priority)}
            ${task.due_date ? nothing : renderStartDateBadge(task.start_date)}
            ${task.is_routine && !isDone && !archived ? renderRoutineDue(task) : renderDueDate(task.due_date, task.due_time, isDone || archived)}
            ${hasSubtasks ? subtaskToggleHtml(task, expandedSubtasks) : nothing}
            ${/* `role="img"`, sonst wertet keine Hilfstechnik das `aria-label` aus:
                an einem generischen <span> ohne Rolle ist es wirkungslos. Solange
                die Ziffer noch danebenstand, las der Screenreader wenigstens sie -
                seit der Dichte-Runde traegt das Label die Anzahl allein. Dieselbe
                Marke im Budget (budget.js, `.budget-recur-mark`) macht es richtig;
                hier standen zwei Kopien ohne Rolle (PR-Review #754). */ nothing}
            ${task.is_recurring ? html`<span class="due-date" role="img" aria-label="${t('tasks.recurring')}"><i data-lucide="repeat" class="icon-sm" aria-hidden="true"></i></span>` : nothing}
            ${task.is_recurring ? nothing : renderForeignSeriesBadge(task)}
            ${renderReminderBadge(task)}
            ${task.document_count! > 0 ? html`<span class="due-date task-card__docs" role="img" aria-label="${t('tasks.documentsCount', { count: task.document_count })}"><i data-lucide="paperclip" class="icon-sm" aria-hidden="true"></i></span>` : nothing}
            ${renderLockedBadge(task)}
            ${renderVisibilityBadge(task.visibility)}
            ${showCategory && task.category !== FALLBACK_CATEGORY ? html`<span class="due-date task-card__category">${catLabel(task.category!)}</span>` : nothing}
            ${/* DER NAME BRAUCHT SEINE ROLLE (Review zu #2451): nackt gelesen
                  stand hier ein Personenname in einer Zeile, in der sonst die
                  Zustaende der Aufgabe stehen - er las sich als die
                  ZUGEWIESENE Person. Das Zeichen und das Etikett sind dieselben,
                  die die Detailansicht fuer `created_by` fuehrt
                  (components/task-detail/rows.ts: `user-pen` + tasks.createdByLabel),
                  also kostet die Rolle hier ein Symbol statt ~70px Text in der
                  engen Metazeile - die Vorlesehilfe hoert das Etikett ganz. */ nothing}
            ${state.showCreator && task.created_by_name && !isSoloHousehold() ? html`<span class="due-date task-card__creator"><i data-lucide="user-pen" class="icon-sm" aria-hidden="true"></i><span class="sr-only">${t('tasks.createdByLabel')} </span>${task.created_by_name}</span>` : nothing}
            ${renderTagBadges(task.tags, ROW_TAG_BADGES_VISIBLE, task.priority)}
          </div>
          ${task.is_routine && !isDone && !archived ? renderRoutineFacts(task) : nothing}
        </div>

        ${/* 24px STATT 28 (R9 M1): mobil steht der Stapel in der Metazeile
              (tasks.css, Raster unter 640px), und die ist 25px hoch - eine
              28er-Scheibe haette jede Zeile um 3px gestreckt. */ nothing}
        ${foreign(renderAvatarStack(task.assigned_users ?? [], { size: 24 }))}

        ${/* Bleibt auch mit vorhandenen Unteraufgaben: bis D#1017 verschwand der
              Einstieg nach der ersten, und der zweite Einstieg lag am Ende der
              eingeklappten Liste - gelesen als "nur eine Unteraufgabe je Aufgabe". */ nothing}
        ${/* EIN MEHR-KNOPF (Entscheidung 2026-10-07, utils/row-action.ts): die
              Zeile trug drei Dauer-Aktionen (Unteraufgabe, Stift, Archiv)
              neben Haken und Avataren. Der Tipp auf den Titel oeffnet die
              Aufgabe; Bearbeiten, Unteraufgabe und Archivieren sind Eintraege
              mit Wort. Die Eintraege tragen dieselben data-Attribute wie die
              Knoepfe vorher - der delegierte Handler liest sie unveraendert. */ nothing}
        ${!selecting && canEdit ? foreign(rowMenuHtml({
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
        })) : nothing}
        ${/* GRIFF FUER DIE HANDORDNUNG - ein Button ohne data-action: die
             Pfeiltasten am fokussierten Griff sind der Tastaturpfad (wie im
             Einkauf, #678), ein Klick tut nichts. Beschriftung und Position
             setzt refreshTaskHandleLabels(). */ nothing}
        ${reorderable ? html`
        <button type="button" class="row-action list-row__drag"
                aria-label="${t('shopping.reorderHandle', { name: task.title })}"
                title="${t('shopping.reorderHandleHint')}">
          <i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>
        </button>` : nothing}
      </div>

      ${task.subtasks?.length ? html`
        <div class="subtask-list ${expandedSubtasks ? 'subtask-list--visible' : ''}"
             id="subtasks-${task.id}">
          ${subtasksMarkup}
          ${!selecting && canEdit ? html`
          <button type="button" class="subtask-item__add" data-action="add-subtask" data-parent="${task.id}">
            <i data-lucide="plus" class="icon-sm" aria-hidden="true"></i><span>${t('tasks.subtaskAdd')}</span>
          </button>` : nothing}
        </div>` : nothing}
    </div>`;
}

/** Der Knopf am Gruppenkopf, der die Gruppe zur automatischen Reihenfolge zurueckbringt. */
export function taskResetButton(id: string | number, label: string): Markup {
  return html`
        <button type="button" class="list-group__reset" data-group-reset="${id}"
                aria-label="${t('tasks.resetOrderAria', { group: label })}">
          ${t('tasks.resetOrder')}
        </button>`;
}

/** „Suche zuruecksetzen" im Leerzustand einer leeren Suche (Liste und Brett). */
export function wireTaskSearchReset(container: HTMLElement, listEl: HTMLElement) {
  listEl.querySelector('[data-tasks-reset-search]')?.addEventListener('click', () => {
    state.searchQuery = '';
    const input = container.querySelector<HTMLInputElement>('#tasks-search');
    if (input) input.value = '';
    container.querySelector('[data-page-search-clear]')?.setAttribute('hidden', '');
    taskHooks.renderTaskList!(container);
    input?.focus();
  });
}

// Wie viele Tags eine Karte zeigt, bevor sie zusammenfasst. Analog zum
// Avatar-Stack: eine Karte, die 32 Etiketten ausrollt, ist keine Karte mehr.
export const TAG_BADGES_VISIBLE = 3;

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
export function renderTagBadges(tags: string[] | null | undefined, limit: number = TAG_BADGES_VISIBLE, priority: string | null = null): Markup {
  if (!tags?.length) return nothing;
  const eigenes = priority && priority !== 'none' ? PRIORITY_LABELS()[priority] : null;
  if (eigenes) {
    const norm = (s: string) => String(s).trim().toLocaleLowerCase();
    tags = tags.filter((tag) => norm(tag) !== norm(eigenes));
    if (!tags.length) return nothing;
  }
  const shown = tags.slice(0, limit);
  const rest  = tags.length - shown.length;
  const chips: Markup[] = shown.map((tag) => html`
    <button type="button" class="tag task-tag task-tag--filter" data-tag-filter="${tag}"
            aria-label="${t('tasks.tagFilterBy', { tag })}">${tag}</button>`);
  // Der Rest bleibt lesbar statt anklickbar: er benennt keinen einzelnen Tag,
  // also gäbe es auch nichts, worauf ein Klick filtern könnte.
  if (rest > 0) {
    chips.push(html`<span class="tag task-tag task-tag--more"
                      title="${tags.slice(limit).join(', ')}">+${rest}</span>`);
  }
  return html`${chips}`;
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
export function wireTagBadgeFilter(container: HTMLElement) {
  container.addEventListener('click', async (e) => {
    const chip = (e.target as HTMLElement).closest<HTMLElement>('[data-tag-filter]');
    if (!chip || !container.contains(chip)) return;
    e.preventDefault();
    e.stopPropagation();
    await toggleTagFilter(chip.dataset.tagFilter!, container);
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
    const toggle = (e.target as HTMLElement).closest<HTMLElement>('[data-group-toggle]');
    if (!toggle || !container.contains(toggle)) return;
    if (toggle.dataset.moving) return;
    const id = toggle.dataset.groupToggle!;
    const collapsing = !isGroupCollapsed(state.groupMode, id);
    const hadFocus = document.activeElement === toggle;
    if (collapsing) {
      toggle.dataset.moving = '1';
      toggle.setAttribute('aria-expanded', 'false');
      toggle.querySelector('.list-group__chevron')?.classList.add('list-group__chevron--collapsed');
      await collapseOut(toggle.closest('.list-group')?.querySelector('.row-carrier')!);
    }
    toggleGroup(state.groupMode, id);
    taskHooks.renderTaskList!(container);
    const fresh = [...container.querySelectorAll<HTMLElement>('[data-group-toggle]')]
      .find((btn) => btn.dataset.groupToggle === id);
    if (!fresh) return;
    if (hadFocus) fresh.focus();
    if (!collapsing) {
      const chevron = fresh.querySelector<HTMLElement>('.list-group__chevron');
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
export const DOER_PANEL_PREFIX = 'task-doer-';

export function doerPanelTaskId(el: Element | null) {
  const panel = el!.closest?.('.popover-menu');
  if (!panel?.id?.startsWith(DOER_PANEL_PREFIX)) return null;
  const id = Number(panel.id.slice(DOER_PANEL_PREFIX.length));
  return Number.isInteger(id) ? id : null;
}

export function renderDoerPicker(task: Task, isDone: boolean, archived: boolean): Markup {
  if (isDone || archived) return nothing;
  // AM TABLETT IST DIESE AUSWAHL DER EINE ERLAUBTE SCHREIBWEG (#1209), fuer
  // einen MENSCHEN mit `tasks: read` ist sie eine reine Handlung und faellt weg
  // - sie zeigt keinen Zustand, den der Haken daneben nicht schon traegt. Die
  // Reihenfolge ist deshalb nicht beliebig: `actingAsDisplay()` zuerst, sonst
  // naehme die Modulregel dem Geraet genau die Funktion, fuer die es haengt.
  if (!actingAsDisplay() && readOnly()) return nothing;
  const tablett = actingAsDisplay();
  // AM TABLETT IST DIESE AUSWAHL DER EINZIGE WEG, und deshalb gilt die
  // Zwei-Personen-Schwelle dort nicht. Fuer einen Menschen ist der Picker ein
  // ZWEITES Ziel neben dem Haken: hakt er selbst ab, braucht er ihn nie, und in
  // einem Haushalt mit einer Person gaebe es ohnehin nichts zu waehlen. Am
  // Display gibt es kein „selbst" - auch die einzige Person des Haushalts muss
  // benannt werden, sonst traegt der Verlauf ein Geraet als Erledigerin.
  const members = tablett ? (state.displayPeople ?? []) : (state.users ?? []);
  if (!tablett && members.length < 2) return nothing;
  if (tablett && members.length === 0) return nothing;
  return html`${foreign(popoverMenuHtml({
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
  }))}`;
}
