import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { PRIORITY_LABELS, formatDueDate } from '../format.ts';
import { routineDueText } from '/utils/task-fields.ts';
import { fillRows, listMoreLine, listRowCap, listTotal, tileSpan } from '../tile-grid.ts';
import { foreign } from '../markup.ts';
import { TASK_STATUS_IN_PROGRESS, widgetEmpty, widgetHeader, widgetRows } from '../tile-parts.ts';
import type { AssignedUser } from './family.ts';

export interface Task {
  id: number | string;
  title: string;
  status?: string | null;
  priority: 'urgent' | 'high' | 'medium' | 'low' | 'none';
  due_date?: string | null;
  due_time?: string | null;
  is_routine?: number | boolean | null;
  assigned_users?: AssignedUser[] | null;
}

/* Die Zeilen folgen der Groesse wie bei jeder Liste (`listRowCap`, #2087):
 * der Server liefert die fuenf dringendsten fuer die hohe Fassung, eine
 * 1x1-Kachel zeigt davon drei. Ohne Groesse ist es die Vorgabe der Kachel. */
export function renderUrgentTasks(allTasks: Task[], openTotal: number | null = null, size = '1x2') {
  const cap = listRowCap(size);
  const fill = fillRows(allTasks.length, cap);
  const tasks = allTasks.slice(0, cap + fill);
  const span = tileSpan((s: string, k = 0) => ({ items: allTasks.length, total: listTotal(openTotal, allTasks.length), cap: listRowCap(s) + k }), size, fill);
  if (!tasks.length) {
    return html`<div class="widget widget--tasks" ${span}>
      ${widgetHeader('tasks', t('nav.tasks'), 0, '/tasks')}
      ${widgetEmpty(t('dashboard.allDone'))}
    </div>`;
  }

  const items = tasks.map((t: Task, index) => {
    // A routine is never overdue (#1713): its own words, no danger tone.
    const routine = t.is_routine ? routineDueText(t.due_date) : null;
    const due = routine
      ? { text: routine.label, overdue: false, soon: routine.days <= 1 }
      : formatDueDate(t.due_date, t.due_time);
    // Begonnen traegt dasselbe Zeichen wie in der Aufgabenliste (#1251), keine
    // eigene Bauart, und es steht in der Fuehrung der Zeile: dort, wo sonst der
    // Prioritaetspunkt steht (DW-P1-4 - EIN Zeichen je Fuehrung). Das Wort steht
    // als sr-only daneben, weil die Zeile role="button" ist und ihre Kinder damit
    // keine eigene Rolle mehr tragen - ein role="img" am Ring waere dort verloren.
    const started = t.status === 'in_progress';
    const lead = started
      ? html`<span class="task-status-btn task-status-btn--in_progress task-status-btn--static" aria-hidden="true"></span>`
      : t.priority !== 'none'
        ? html`<span class="task-item__priority task-item__priority--${t.priority}" title="${PRIORITY_LABELS()[t.priority] ?? t.priority}"></span>`
        : nothing;
    return html`
      <div class="list-row task-item" data-task-id="${t.id}" data-task-title="${t.title}" role="button" tabindex="0" ?data-fill-row=${index >= cap}>
        <span class="list-row__lead task-item__lead" aria-hidden="true">${lead}</span>
        <span class="sr-only">${(PRIORITY_LABELS() as Record<string, string>)[t.priority] ?? t.priority}</span>
        ${started ? html`<span class="sr-only">${TASK_STATUS_IN_PROGRESS()}</span>` : nothing}
        <div class="list-row__main task-item__content">
          <div class="list-row__name task-item__title">${t.title}</div>
          ${due ? html`<div class="list-row__meta task-item__meta${due.overdue ? ' task-item__meta--overdue' : ''}${due.soon ? ' task-item__meta--soon' : ''}">${due.text}</div>` : nothing}
        </div>
        ${foreign(renderAvatarStack(t.assigned_users ?? [], { size: 28 }))}
      </div>
    `;
  });

  // `urgentTasks` sind die fuenf dringendsten, `openTaskCount` alle offenen
  // (siehe listTotal); die Fusszeile nennt, was nicht in DIESER Groesse steht.
  const total = listTotal(openTotal, allTasks.length);
  return html`<div class="widget widget--tasks" ${span}>
    ${widgetHeader('tasks', t('nav.tasks'), total, '/tasks')}
    <div class="widget__body widget__body--rows">${widgetRows(items)}${listMoreLine('dashboard.tasksMore', total - Math.min(tasks.length, cap), fill)}</div>
  </div>`;
}

/* BEENDETE TERMINE TRETEN ZURUECK, UND DAS LIMIT ZAEHLT NUR KOMMENDES (#1449).
 *
 * Die Kachel las nie die Endzeit: ein Termin, der um 9:00 vorbei war, sah aus
 * wie einer um 18:00, und fuenf vorbeie fuellten das Limit, waehrend der um
 * 21:00 fehlte. Der Server liefert das Kommende jetzt ungedeckelt vom
 * Vergangenen (`keepEndedToday`); hier entscheidet die Uhr, was davon vorbei
 * ist - auch zwischen zwei Abrufen.
 *
 * Die zwei juengsten beendeten stehen zurueckgetreten UEBER dem Kommenden
 * (chronologisch sind sie frueher), der Rest faltet sich in eine Zahl: an einem
 * vollen Tag waeren sonst sechs vergangene Zeilen der Inhalt der Kachel.
 * Zurueckgetreten heisst: Farbe statt Deckung (#1230) und ein Wort im Etikett
 * statt „Heute" - der Zustand haengt nicht an der Farbe allein.
 *
 * SEIT #2087 ZAEHLEN SIE INNERHALB DER ZEILEN, aber NACH dem Kommenden. Die
 * Kachel hat so viele Zeilen, wie ihre Groesse erlaubt (`calendarRowCap`);
 * zwei beendete obendrauf machten eine 1x1-Kachel fuenf Zeilen hoch und
 * streckten die Rasterzeile ihrer Nachbarn. Das Kommende fuellt zuerst, die
 * beendeten nehmen nur, was frei bleibt (hoechstens zwei) - abends, wenn
 * nicht mehr viel kommt, stehen sie also wieder da. Den Kern von #1449 haelt
 * das: ein Vergangenes verdraengt nie ein Kommendes. */
export const ENDED_EVENTS_SHOWN = 2;
