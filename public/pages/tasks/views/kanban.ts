/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { api } from '/api.js';
import { confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { rowActionHtml } from '/utils/row-action.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { searchEmptyHTML } from '/utils/empty-state.ts';
import { makeSortable } from '/utils/sortable.ts';
import { isArchived, formatDueDate, seriesDoneText } from '/utils/task-fields.ts';
import { setTaskArchived } from '/components/task-detail/writes.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { feedbackScope, showToast } from '/utils/toast-show.ts';
import { taskState, taskHooks, state } from '../state.ts';
import { readOnly } from '../access.ts';
import { taskSortNow, sortTasks } from '../common.ts';
import { isKanbanColCollapsed, toggleKanbanCol } from '../groups.ts';
import { filteredTasks, loadTasks, loadTaskForEdit, loadReminderForTask } from '../data.ts';
import type { KanbanCol, SortableOptions, Task } from '../types.ts';
import { renderPriorityBadge, renderRoutineDue, renderLockedBadge, renderReminderBadge, wireTaskSearchReset, TAG_BADGES_VISIBLE, renderTagBadges } from './card.ts';

// --------------------------------------------------------
// Kanban-Ansicht
// --------------------------------------------------------

// Die Spalten sind der Weg einer Aufgabe. Die letzte ist keine Station dieses
// Wegs, sondern die Ablage daneben (#688) - deshalb steht dort 'archived' und
// nicht ein vierter Status.
export const KANBAN_COLS = () => [
  { status: 'open',        label: t('tasks.kanbanOpen'),       colorVar: '--color-text-secondary' },
  { status: 'in_progress', label: t('tasks.kanbanInProgress'), colorVar: '--color-warning'        },
  { status: 'done',        label: t('tasks.kanbanDone'),       colorVar: '--color-success'        },
  { status: 'archived',    label: t('tasks.kanbanArchived'),   colorVar: '--color-text-tertiary'  },
];

/** In welcher Spalte steht die Aufgabe? Die Ablage sticht den Status. */
function kanbanColumnOf(task: Task) {
  return isArchived(task) ? 'archived' : task.status;
}

function kanbanNextStatus(status: string) {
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
async function moveTaskToColumn(before: Pick<Task, 'id' | 'status' | 'archived_at'>, column: string) {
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
function applyColumnLocally(task: Task, column: string) {
  if (column === 'archived') {
    task.archived_at = new Date().toISOString();
    return;
  }
  task.archived_at = null;
  task.status = column;
}

/** Board-Bewegung mit optimistischem Vorgriff - der eine Weg für alle drei Gesten. */
export async function runColumnMove(task: Task, column: string, container: HTMLElement) {
  // Der Schreibweg des Boards - Knopf UND Zug muenden hier. Vor dem
  // OPTIMISTISCHEN `applyColumnLocally`: sonst spraenge die Karte erst in die
  // neue Spalte und nach dem 403 zurueck, genau das Symptom aus dem Review.
  if (readOnly()) return;
  const before = { id: task.id, status: task.status, archived_at: task.archived_at };
  applyColumnLocally(task, column);
  renderKanban(container);
  let seriesText = null;
  const scope = feedbackScope();
  try {
    const response = await moveTaskToColumn(before, column);
    if (column === 'done') seriesText = seriesDoneText(response, { title: task.title });
  } catch (err) {
    showToast(errorSentence(err), 'danger');
  }
  await loadTasks(container);
  // NACH dem Neuladen, wie in der Liste: die Karte liegt in „Erledigt", und in
  // „Offen" ist im selben Moment eine gleich aussehende aufgetaucht. Der Satz
  // sagt, dass das die naechste ist und nicht dieselbe (#1603). Ohne Serie
  // bleibt das Brett still - die gewanderte Karte ist dort die Quittung.
  if (seriesText) showToast(seriesText, 'default', 5000, null, { scope });
}

export function renderKanbanCard(task: Task): Markup {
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
  // Ohne Zuweisung haelt ein leeres <span> den Platz links im Fuss.
  const avatars = renderAvatarStack(task.assigned_users ?? [], { size: 22 });
  return html`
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
      <button type="button" class="kanban-card__title u-row-title">${task.title}</button>
      <div class="kanban-card__meta">
        ${renderPriorityBadge(task.priority)}
        ${/* Eine Routine wartet, sie ist nie ueberfaellig (#1713), auch hier unter "Bis heute faellig". */ nothing}
        ${task.is_routine && task.status !== 'done' && !archived ? renderRoutineDue(task) : due ? html`<span class="due-date ${due.cls}"><i data-lucide="clock" class="icon-sm" aria-hidden="true"></i> ${due.label}</span>` : nothing}
        ${renderReminderBadge(task)}
        ${renderLockedBadge(task)}
        ${renderTagBadges(task.tags, TAG_BADGES_VISIBLE, task.priority)}
      </div>
      <div class="kanban-card__footer">
        ${avatars ? foreign(avatars) : html`<span></span>`}
        ${/* Der Weiterschalt-Knopf ist reine Handlung: WO die Aufgabe steht,
              sagt ihre Spalte, nicht dieser Knopf. Bei `tasks: read` faellt er
              weg - zusammen mit dem Ziehen, das dieselbe Bewegung macht. */ nothing}
        ${readOnly() ? nothing : html`
        <button class="kanban-card__status-btn" type="button"
                data-next-status="${next}" title="${nextLabel}" aria-label="${nextName}">
          <i data-lucide="${icon}" aria-hidden="true"></i><span class="kanban-card__status-verb">${nextVerb}</span>
        </button>`}
      </div>
    </div>`;
}

export function renderKanban(container: HTMLElement) {
  const listEl = container.querySelector<HTMLElement>('#task-list');
  if (!listEl) return;

  const cols = KANBAN_COLS();
  const grouped: Record<string, Task[]> = {};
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
    draw(listEl, html`${foreign(searchEmptyHTML({ query: state.searchQuery, resetAttrs: { 'data-tasks-reset-search': '' } }))}`);
    wireTaskSearchReset(container, listEl);
    return;
  }

  draw(listEl, html`${kanbanPager(cols, grouped)}${kanbanBoard(cols, grouped)}`);

  wireKanbanSortable(container);
  wireKanbanClicks(container);
  wireKanbanPager(container);
}

/* PUNKTE -> TEXT-REITER (Critique R24, G2-Aufgaben-P3-4). Vier Punkte sagten
 * nur die Lage; welche Spalte "der dritte" ist, wusste nur, wer das Brett am
 * Desktop kannte (die Namen standen allein im aria-label). Jetzt nennt jeder
 * Reiter seine Spalte und ihre Zahl - "Offen 11", "In Bearbeitung 1" - wie
 * die Kapseln eines Segments; die Zeile scrollt, wenn eine Sprache sie
 * sprengt. `grouped` fehlt nur im Test, dann ohne Zahl. */
export function kanbanPager(cols: KanbanCol[], grouped: Record<string, Task[]> | null = null): Markup {
  const current = cols.some((col) => col.status === taskState.kanbanPage) ? taskState.kanbanPage : cols[0]?.status;
  return html`
    <div class="kanban-pager" role="group" aria-label="${t('tasks.kanbanView')}">
      ${cols.map((col) => html`
      <button type="button" class="kanban-pager__tab" data-kanban-page="${col.status}" aria-current="${col.status === current ? 'true' : nothing}">
        <span>${col.label}</span>${grouped ? html`<span class="kanban-pager__count">${grouped[col.status]?.length ?? 0}</span>` : nothing}
      </button>`)}
    </div>`;
}

export function wireKanbanPager(container: HTMLElement) {
  taskState.kanbanPagerObserver?.disconnect();
  taskState.kanbanPagerObserver = null;
  const board = container.querySelector<HTMLElement>('.kanban-board');
  const pager = container.querySelector<HTMLElement>('.kanban-pager');
  if (!board || !pager) return;

  const columnOf = (status: string) => board.querySelector(`.kanban-col[data-status="${status}"]`);
  const mark = (status: string | undefined) => {
    if (!status) return;
    taskState.kanbanPage = status;
    pager.querySelectorAll<HTMLElement>('[data-kanban-page]').forEach((dot) => {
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
  const scrollToColumn = (status: string, behavior: ScrollBehavior) => {
    const col = columnOf(status);
    if (!col) return;
    const delta = col.getBoundingClientRect().left - board.getBoundingClientRect().left;
    if (delta) board.scrollTo({ left: (board.scrollLeft || 0) + delta, behavior });
  };

  pager.addEventListener('click', (e) => {
    const dot = (e.target as Element).closest?.<HTMLElement>('[data-kanban-page]');
    if (!dot) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    scrollToColumn(dot.dataset.kanbanPage!, reduce ? 'auto' : 'smooth');
    mark(dot.dataset.kanbanPage);
  });

  // Nur wenn das Brett wirklich blaettert (mobil) - am Desktop stehen alle
  // Spalten nebeneinander, und dort gibt es nichts nachzuziehen.
  if (board.scrollWidth <= board.clientWidth) return;
  if (taskState.kanbanPage) scrollToColumn(taskState.kanbanPage, 'auto');

  // `scrollsnapchange` meldet die Spalte, auf der der Traeger zur Ruhe kommt
  // (Chrome/Edge); Safari und Firefox kennen es nicht, dort zieht ein
  // IntersectionObserver die Punkte nach - schon waehrend des Wischens.
  if ('onscrollsnapchange' in window) {
    board.addEventListener('scrollsnapchange', (e: any) => mark(e.snapTargetInline?.dataset?.status));
  } else if (typeof IntersectionObserver === 'function') {
    taskState.kanbanPagerObserver = new IntersectionObserver((entries) => {
      const seen = entries.find((entry) => entry.isIntersecting);
      if (seen) mark((seen.target as HTMLElement).dataset.status);
    }, { root: board, threshold: 0.6 });
    board.querySelectorAll('.kanban-col').forEach((col) => taskState.kanbanPagerObserver!.observe(col));
  }
}

export function destroyKanbanSortables() {
  taskState.kanbanSortables.forEach((inst) => { try { inst.destroy(); } catch { /* schon abgeraeumt */ } });
  taskState.kanbanSortables = [];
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
export const KANBAN_COL_CAP = 50;
export const kanbanColsShown = new Set<string>();

export function showWholeKanbanCol(status: string) {
  kanbanColsShown.add(status);
}

function kanbanColCards(status: string, tasks: Task[]): Markup {
  if (kanbanColsShown.has(status) || tasks.length <= KANBAN_COL_CAP) {
    return html`${tasks.map((task) => renderKanbanCard(task))}`;
  }
  const rest = tasks.length - KANBAN_COL_CAP;
  return html`${tasks.slice(0, KANBAN_COL_CAP).map((task) => renderKanbanCard(task))}
            <button type="button" class="kanban-col__more" data-kanban-more="${status}">
              ${t('tasks.kanbanShowMore', { count: rest })}
            </button>`;
}

export function kanbanBoard(cols: KanbanCol[], grouped: Record<string, Task[]>): Markup {
  return html`
    <div class="kanban-board">
      ${cols.map((col) => {
        const collapsed = isKanbanColCollapsed(col.status);
        // DIE LEERE ABLAGE NIMMT KEIN VIERTEL (Critique R24, G2-Aufgaben-P3-1):
        // "Archiviert" ohne Karte stand 280px breit mit "Keine Aufgaben" neben
        // drei arbeitenden Spalten. Leer ist sie am Desktop nur so breit wie
        // ihr Kopf (`.kanban-col--vacant`, tasks.css) - und bleibt Ablageziel.
        const vacant = col.status === 'archived' && !grouped[col.status].length;
        const bodyId = `kanban-col-${col.status}`;
        return html`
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
                * der hob den Erledigt-Kopf 20px ueber seine Nachbarn (A3 P2-1). */ nothing}
            ${col.status === 'done' && grouped.done.length && !readOnly()
              ? foreign(rowActionHtml({
                icon: 'archive',
                label: t('tasks.kanbanArchiveDone'),
                className: 'kanban-col__action',
                attrs: { 'data-kanban-archive-done': true, title: t('tasks.kanbanArchiveDone') },
              }))
              : nothing}
          </div>
          <div class="kanban-col__body" id="${bodyId}" data-drop-zone="${col.status}" ?hidden=${collapsed}>
            ${grouped[col.status].length
              ? kanbanColCards(col.status, grouped[col.status])
              : html`<div class="kanban-col__empty">
                   <span class="kanban-col__empty-idle">${t('tasks.kanbanColEmpty')}</span>
                   <span class="kanban-col__empty-drop">${t('tasks.kanbanDropHint')}</span>
                 </div>`}
          </div>
        </div>
      `;
      })}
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
export async function archiveDoneColumn(container: HTMLElement) {
  const ids = filteredTasks().filter((task) => kanbanColumnOf(task) === 'done').map((task) => task.id);
  if (!ids.length) return;
  const ok = await confirmModal(t('tasks.kanbanArchiveDoneConfirm'), {
    confirmLabel: t('tasks.kanbanArchiveDoneAction'),
  });
  if (!ok) return;
  await taskHooks.archiveTaskIds!(ids, container);
  // Die Rueckfrage gibt den Fokus beim Schliessen zurueck, das Neuzeichnen
  // nimmt den Knopf dann weg - ohne das landete er auf document.body.
  refocusAfterRender();
}

export function wireKanbanSortable(container: HTMLElement) {
  const board = container.querySelector('.kanban-board');
  if (!board) return;
  // Das Ziehen IST der Spaltenwechsel (runColumnMove -> PATCH /tasks/:id/status).
  // Ohne diesen Riegel blieb die Geste als einziger Schreibweg der Seite offen,
  // nachdem der Knopf daneben verschwunden war.
  if (readOnly()) { destroyKanbanSortables(); return; }
  // renderKanban() baut die Spalten bei jedem Zug neu. Ohne das Abraeumen
  // haengen die alten Instanzen an Knoten, die es nicht mehr gibt.
  destroyKanbanSortables();

  board.querySelectorAll<HTMLElement>('[data-drop-zone]').forEach((zone) => {
    // Eine zugeklappte Spalte ist kein Ziel (#1250). `hidden` nimmt sie aus der
    // Anzeige, aber SortableJS urteilt nicht darueber: eine Instanz auf einem
    // versteckten Knoten nimmt eine Karte weiterhin entgegen, und sie
    // verschwindet dann in einer Spalte, die niemand sieht.
    if (isKanbanColCollapsed(zone.dataset.dropZone!)) return;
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
      onEnd: (evt: any) => {
        const column = evt.to?.dataset.dropZone;
        const task = state.tasks.find((t) => String(t.id) === String(evt.item?.dataset.taskId));
        if (!column || !task || kanbanColumnOf(task) === column) return;
        runColumnMove(task, column, container);
      },
    } as SortableOptions).then((inst) => { if (inst) taskState.kanbanSortables.push(inst); })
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
function wireKanbanClicks(container: HTMLElement) {
  const board = container.querySelector('.kanban-board');
  if (!board) return;

  board.addEventListener('click', async (e) => {
    // Der Spaltenkopf zuerst (#1250). Er liegt ausserhalb der Karten, faellt
    // also ohnehin nicht auf sie durch - er steht hier vorn, weil er die
    // billigste Antwort ist und das Brett neu zeichnet, bevor irgendein
    // Nachladen anlaeuft. Und er gilt AUCH bei `tasks: read`: Zuklappen aendert
    // nichts an den Daten, es ist eine Ansichtssache.
    const colToggle = (e.target as Element).closest<HTMLElement>('[data-kanban-toggle]');
    if (colToggle) {
      toggleKanbanCol(colToggle.dataset.kanbanToggle!);
      renderKanban(container);
      return;
    }

    // Die ganze Spalte zeigen (KANBAN_COL_CAP). Der Fokus geht auf die erste
    // nachgeladene Karte, nicht zurueck an den Anfang des Bretts: der Knopf,
    // auf dem er stand, gibt es danach nicht mehr.
    const more = (e.target as Element).closest<HTMLElement>('[data-kanban-more]');
    if (more) {
      const status = more.dataset.kanbanMore!;
      showWholeKanbanCol(status);
      renderKanban(container);
      container.querySelector<HTMLElement>(`.kanban-col[data-status="${CSS.escape(status)}"] .kanban-card:nth-child(${KANBAN_COL_CAP + 1}) .kanban-card__title`)?.focus();
      return;
    }

    if ((e.target as Element).closest<HTMLElement>('[data-kanban-archive-done]')) {
      if (readOnly()) return;
      await archiveDoneColumn(container);
      return;
    }

    const statusBtn = (e.target as Element).closest<HTMLElement>('[data-next-status]');
    // Bei `tasks: read` gibt es den Knopf nicht mehr; taucht er doch auf (per
    // Devtools), faellt der Klick bewusst DURCH auf die Karte und oeffnet die
    // Leseansicht - der Weg, den die Karte an dieser Stelle ohnehin anbietet.
    if (statusBtn && !readOnly()) {
      e.stopPropagation();
      const card = statusBtn.closest<HTMLElement>('.kanban-card[data-task-id]');
      if (!card) return;
      const task = state.tasks.find((t) => String(t.id) === String(card.dataset.taskId));
      if (!task) return;
      // Der Knopf einer abgelegten Karte holt zurueck, statt weiterzuschalten -
      // sein data-next-status traegt dann den Status, den die Aufgabe behalten hat.
      await runColumnMove(task, statusBtn.dataset.nextStatus!, container);
      return;
    }

    const card = (e.target as Element).closest<HTMLElement>('.kanban-card[data-task-id]');
    if (!card) return;
    try {
      const [task, reminder] = await Promise.all([
        loadTaskForEdit(card.dataset.taskId!),
        loadReminderForTask(card.dataset.taskId!),
      ]);
      taskHooks.openTaskView!(task, reminder, container);
    } catch {
      showToast(t('tasks.loadError'), 'danger');
    }
  });
}
