/**
 * The tasks tab: the task rows, their swipe, the list.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { emptyStateHTML } from '/utils/empty-state.js';
import { redrawList } from '/utils/list-motion.js';
import { wireSwipeRows, maybeShowSwipeHint } from '/utils/swipe-row.js';
import { state, housekeepingHooks } from '../state.ts';
import { urgencyLabel, TASK_ROW } from '../common.ts';
import { readOnly } from '../access.ts';
import { pageColumnsFrame } from '/utils/page-columns-frame.ts';
import { completeTask, deleteTask } from '../task-actions.ts';
import type { HousekeepingTask } from '../types.ts';

/**
 * Eine Aufgabenzeile in der Listengrammatik (list-row.css): Kreis | Titel +
 * Meta | Aktionen. Bei `housekeeping: read` bleibt die AUSKUNFT - Name,
 * Bereich, Rhythmus und die Dringlichkeit (Toenung und Beschriftung) -, und
 * alle Bedienelemente fallen weg: der Kreis links, das Bearbeiten und das
 * Loeschen.
 *
 * DER KREIS IST KEIN ZUSTAND. Anders als der Haken einer Aufgabe
 * (`.task-status-btn--static`) sieht er an jeder Zeile gleich aus - er heisst
 * „jetzt erledigt" und setzt die Frist zurueck, sagt aber nicht, ob etwas
 * erledigt ist. Deshalb ist er ein LEERER Ring: der gefuellte Kreis mit Haken
 * las sich an jeder Zeile wie „schon erledigt" (Critique 2026-09-26, A3). Den
 * Zustand der Zeile traegt die Dringlichkeit, und die bleibt. Ohne Kreis rueckt
 * der Text an die Kante; eine reservierte Spalte gibt es in der Flex-Zeile nicht.
 *
 * „OK" STEHT NICHT IN DER ZEILE. Nur ein faelliger Zustand hat etwas zu sagen
 * (heute, ueberfaellig) - ein Wort an jeder ruhigen Zeile war Rauschen.
 *
 * DIE ZEILE SELBST OEFFNET DAS BEARBEITEN (Re-Critique 2026-09-27, R11 H6), wie
 * die Geburtstagszeile seit R8: mit Schreibrecht ist die Hauptspalte ein Knopf
 * (`.list-row__main--interactive`), ein Tipp auf Name oder Meta oeffnet den
 * Editor. Vorher tat ein Tipp auf die Zeile nichts, und mobil war der Stift
 * das einzige Ziel. Weil ein Knopf nur Phrasing-Inhalt traegt, ist der Name
 * dort ein `span`; bei `housekeeping: read` verspricht die Spalte nichts und
 * bleibt die Ueberschrift.
 *
 * KEINE ZEILENAKTIONEN MEHR (Critique 2026-10-05, R16 P1). Stift und
 * Papierkorb standen als 2 x 48px mit 4px Abstand am Zeilenende: der Stift
 * oeffnete denselben Dialog wie der Zeilenkoerper (zwei Tab-Stopps, eine
 * Wirkung), der Papierkorb lag einen Daumen neben ihm, und der Name bekam
 * mobil 198 von 358px. Jetzt gilt die Zeilenregel aus DESIGN.md: der Tipp
 * oeffnet, Loeschen steht im Dialogfuss (auch der Tastaturweg) und liegt auf
 * Touch auf dem Wisch zum Zeilenende. ignore.md haelt fest, dass sichtbare
 * Zeilenaktionen sichtbar BLEIBEN - und nennt als Hebel die Zahl; die ist
 * hier null.
 *
 * KEIN ZURUECKNEHMEN-KNOPF MEHR IN DER ZEILE. Er setzte `last_completed` auf
 * leer statt auf den Stand davor und nahm dem Titel mobil 48px. Das Erledigen
 * meldet sich jetzt mit einem Toast samt „Rueckgaengig", der den vorherigen
 * Zeitpunkt wiederherstellt (completeTask()).
 */
function taskRow(task: HousekeepingTask): Markup {
  const ro = readOnly();
  const due = task.urgency_status === 'overdue' || task.urgency_status === 'today';
  const meta = html`${due ? html`<span class="housekeeping-task__status">${urgencyLabel(task.urgency_status)}</span> · ` : nothing}${task.area} · ${t('housekeeping.everyDays', { days: task.frequency_days })}`;
  return html`
    <div class="swipe-row${ro ? ' swipe-row--static' : ''}" data-swipe-id="${task.id}">
      ${ro ? nothing : html`
      <div class="swipe-reveal swipe-reveal--done swipe-reveal--leading" aria-hidden="true">
        <i data-lucide="check" class="icon-md"></i>
        <span>${t('tasks.swipeDone')}</span>
      </div>
      <div class="swipe-reveal swipe-reveal--delete swipe-reveal--trailing" aria-hidden="true">
        <i data-lucide="trash-2" class="icon-md"></i>
        <span>${t('common.delete')}</span>
      </div>`}
    <article class="list-row housekeeping-task housekeeping-task--${task.urgency_status}${ro ? ' housekeeping-task--readonly' : ''}">
      ${ro ? nothing : html`
      <button class="housekeeping-task__check check-ring" type="button" data-complete-task="${task.id}"
              aria-label="${t('housekeeping.completeTask', { name: task.name })}">
        <i data-lucide="check" aria-hidden="true"></i>
      </button>`}
      ${ro ? html`
      <div class="list-row__main housekeeping-task__body">
        <h2 class="list-row__name">${task.name}</h2>
        <p class="list-row__meta">${meta}</p>
      </div>` : html`
      <button type="button" class="list-row__main list-row__main--interactive housekeeping-task__body" data-edit-task="${task.id}">
        <span class="list-row__name">${task.name}</span>
        <span class="list-row__meta">${meta}</span>
      </button>`}
    </article>
    </div>
  `;
}

/* Die Liste baut ihre Zeilen bei jeder Aenderung neu. redrawList() haelt die
 * Lage davor fest und bewegt danach, was sich geaendert hat: eine erledigte
 * Aufgabe gleitet an ihre neue Stelle (die Frist setzt zurueck, die Zeile
 * bleibt), eine per "Rueckgaengig" zurueckgekehrte zieht auf, der erste Aufbau
 * blendet gestaffelt ein (utils/list-motion.js). */
export function renderTasks(content: HTMLElement) {
  redrawList(content, () => drawTasks(content), { selector: TASK_ROW, keyAttr: 'data-swipe-id' });
}

function drawTasks(content: HTMLElement) {
  const taskRows = state.tasks.map(taskRow);
  const empty = emptyStateHTML({
    icon: 'list-checks',
    title: t('housekeeping.noTasks'),
    ...(readOnly() ? {} : { action: { tone: 'secondary', label: t('housekeeping.addTask'), icon: 'plus', attrs: { 'data-create-task': '' } } }),
  });

  // KEINE KENNZAHLSPALTE (Critique R24, E2): "Faellig" und "Erledigt im Monat"
  // standen hier als zwei grosse Karten fuer zwei Ziffern - dieselben wie auf
  // "Besuche". Die Liste sagt selbst, was faellig ist (die ueberfaelligen
  // stehen oben, rot benannt); die Spur bleibt leer, statt Zahlen zu doppeln.
  draw(content, pageColumnsFrame({
    main: html`
    <section class="housekeeping-task-list row-carrier" aria-label="${t('housekeeping.tasks')}">
      ${taskRows.length ? taskRows : foreign(empty)}
    </section>`,
  }));
  if (window.lucide) window.lucide.createIcons({ el: content });
  // Jede Verdrahtung darunter schreibt - bei `read` haengt keine.
  if (readOnly()) return;

  content.querySelector('[data-create-task]')?.addEventListener('click', () => housekeepingHooks.openTaskCreateModal(content));

  content.querySelectorAll<HTMLElement>('[data-complete-task]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const task = state.tasks.find((it) => String(it.id) === btn.dataset.completeTask);
      if (task) completeTask(task, content, btn);
    });
  });

  content.querySelectorAll<HTMLElement>('[data-edit-task]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const task = state.tasks.find((it) => String(it.id) === btn.dataset.editTask);
      if (task) housekeepingHooks.openTaskEditModal(task, content);
    });
  });

  wireTaskSwipe(content);
}

/**
 * Wischbedienung der Aufgabenliste, dieselbe Zuordnung wie im Einkauf
 * (DESIGN.md, Wischbedienung): der Zeilenanfang traegt das Positive -
 * erledigen -, das Zeilenende das Destruktive. Beide federn zurueck: die
 * erledigte Aufgabe BLEIBT in der Liste (sie setzt nur ihre Frist zurueck),
 * und das Loeschen ist fuenf Sekunden lang widerrufbar - eine hinausgeflogene
 * Karte haette in beiden Faellen behauptet, die Zeile sei weg.
 *
 * Bei `housekeeping: read` bleibt die Verdrahtung aus (renderTasks() kehrt
 * vorher um), und die Zeile traegt `.swipe-row--static`, also keinen Chevron.
 * Der Rueckgabewert ist fuer die Messung da (Bauart `wireBirthdaySwipe`).
 */
function wireTaskSwipe(content: HTMLElement) {
  const taskOf = (row: HTMLElement) => state.tasks.find((it) => String(it.id) === row.dataset.swipeId);
  const optionen = {
    card: '.housekeeping-task',
    leading: {
      reveal: '.swipe-reveal--done',
      run: (row: HTMLElement) => {
        const task = taskOf(row);
        if (task) completeTask(task, content, row.querySelector<HTMLElement>('[data-complete-task]'));
      },
    },
    trailing: {
      reveal: '.swipe-reveal--delete',
      run: (row: HTMLElement) => {
        const task = taskOf(row);
        if (task) deleteTask(task, content);
      },
    },
  };
  wireSwipeRows(content, optionen);
  maybeShowSwipeHint(content);
  return optionen;
}
