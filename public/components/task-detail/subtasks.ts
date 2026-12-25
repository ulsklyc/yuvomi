/**
 * Module: the steps of a task (phase 4, R3, lit-html)
 * Purpose: the list of steps with their state, a tick at each, and the field that adds one after
 *          another in place.
 * Dependencies: ./writes.ts, /permissions.ts, /utils/task-fields.ts
 */
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw, elementsOf } from '/utils/lit-draw.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { isNavModuleReadOnly } from '/permissions.ts';
import { canEditTaskDefinition, isArchived, statusLabel } from '/utils/task-fields.ts';
import { addSubtask, toggleSubtaskStatus } from './writes.ts';
import type { DetailTask, SubtaskContext, TaskStep } from './types.ts';

const stepClass = (status: string | undefined, readOnly: boolean) => [
  'detail-subtask',
  status === 'done' ? 'detail-subtask--done' : '',
  readOnly ? 'detail-subtask--static' : '',
].filter(Boolean).join(' ');

// DERSELBE RING WIE IN DER ZEILE (R23, D7): `.check-ring--sm`, erledigt in
// Erfolgsfarbe mit Haken - bis R23 ein Lucide-Kreis von 12px, das dritte
// Zeichen fuer dieselbe Geste. Die Zeile ist der Knopf, der Ring nur Bild.
const stepFace = (status: string | undefined, title: string) => html`<span class="${
  ['detail-subtask__ring', 'check-ring', 'check-ring--sm', 'check-ring--static', status === 'done' ? 'check-ring--done' : ''].filter(Boolean).join(' ')}" aria-hidden="true"><i
  class="check-ring__check" data-lucide="check" aria-hidden="true"></i></span><span class="detail-subtask__title">${title}</span>`;

/**
 * ZUSTAND ANZEIGEN ODER UMSCHALTEN - dieselbe Zeile, zwei Bauarten (#467).
 * Wer nur lesen darf, bekommt sie als `span` mit einer Beschriftung, die den
 * ZUSTAND nennt. Ein `disabled`-Knopf waere hier doppelt falsch: er traegt
 * Trefflaeche und Hover weiter und verspricht „als erledigt markieren" fuer
 * eine Beruehrung, die nichts tut - und `.detail-subtask:disabled` bedeutet
 * in diesem Stylesheet „gerade unterwegs" (cursor: progress), also haette die
 * Zeile dauerhaft einen Ladecursor getragen. Dieselbe Entscheidung wie an der
 * Teilaufgabe der Liste (public/pages/tasks) und am Tablett (#1209).
 *
 * Die Zeile BLEIBT auch ohne Schreibrecht - sie sagt, ob der Teilschritt
 * erledigt ist, und das ist auch der Auskunft wert, die niemand umschalten
 * darf. Der Anlegen-Knopf darunter haengt dagegen an `mayAdd` und faellt ganz
 * weg; er sagt nichts, er tut nur etwas.
 */
function stepSign(step: TaskStep) {
  return html`<span class="${stepClass(step.status, true)}" data-subtask-id="${step.id}" data-status="${step.status}"
    role="img" aria-label="${`${step.title}: ${statusLabel(step.status)}`}">${stepFace(step.status, step.title)}</span>`;
}

/** Eine Zeile zum Abhaken. Beim Umschalten bleibt der Knopf stehen, der den Fokus hat; neu gezeichnet wird, was darin steht. */
function stepButton(step: TaskStep, task: DetailTask, ctx: SubtaskContext) {
  const paint = (row: HTMLElement, status: string | undefined) => {
    row.className = stepClass(status, false);
    row.dataset.status = status!;
    row.setAttribute('aria-pressed', String(status === 'done'));
    draw(row, stepFace(status, step.title));
  };
  const toggle = async (event: Event) => {
    const row = event.currentTarget as HTMLButtonElement;
    const previous = row.dataset.status;
    row.disabled = true;
    // Optimistisch umschalten: ein Abhaken, das erst nach der Antwort
    // reagiert, fühlt sich wie ein verschluckter Klick an.
    paint(row, previous === 'done' ? 'open' : 'done');
    try {
      await toggleSubtaskStatus(step.id, previous);
      // Die Umgebung im Hintergrund trägt den Fortschrittsbalken der
      // Elternkarte - die Liste, das Widget, der Kalendertag.
      await ctx.onChanged();
    } catch (err) {
      showToast(errorSentence(err), 'danger');
      if (isAlreadyDeleted(err, 'tasks_task_not_found')) {
        // Den Teilschritt gibt es nicht mehr: die Zeile geht, die Umgebung
        // (Fortschritt der Elternkarte) kommt frisch.
        row.remove();
        task.subtasks = (task.subtasks ?? []).filter((sub) => sub.id !== step.id);
        await Promise.resolve(ctx.onChanged()).catch(() => {});
        return;
      }
      paint(row, previous);
    } finally {
      row.disabled = false;
    }
  };
  return html`<button type="button" class="${stepClass(step.status, false)}" data-subtask-id="${step.id}" data-status="${step.status}"
    aria-pressed="${String(step.status === 'done')}" aria-label="${t('tasks.subtaskMarkDone', { title: step.title })}" @click=${toggle}>${stepFace(step.status, step.title)}</button>`;
}

/** Teilaufgaben mit ihrem Stand - die Liste führt sie, also führt die Ansicht sie auch. */
/**
 * Teilaufgaben in der Detailansicht - abhakbar, nicht nur lesbar (#671).
 *
 * Bis v1.78.0 waren die Zeilen hier reine Anzeige, während dieselbe Teilaufgabe
 * in der Listenkarte einen Schalter hatte. Wer eine Teilaufgabe anlegte und
 * danach die Aufgabe öffnete, sah sie also, kam aber nicht mehr an sie heran -
 * genau die Beobachtung aus der Meldung.
 *
 * Der Klick-Handler des Seiten-Containers greift hier nicht: Die Detailansicht
 * rendert in den Top-Layer, außerhalb von `container`. Deshalb hängt die
 * Delegation am Wrapper selbst.
 *
 * Der Abschnitt bleibt auch leer stehen, solange er etwas anzubieten hat -
 * dieselbe Regel wie bei der Unterhaltung ganz unten, und hier aus einem
 * gemessenen Grund: die Karte blendet ihre Inline-Aktionen unter 640px aus
 * (tasks.css, HIG-Dichte), und der erste Teilschritt hängt genau an dem Knopf,
 * den sie dabei mitnimmt. Der gedachte Ersatzweg war diese Ansicht - nur bot
 * sie den Einstieg nie an, weil sie ohne Teilaufgaben gar nicht erst erschien.
 * Auf dem iPhone gab es damit keinen Weg zur ERSTEN Teilaufgabe, während jede
 * weitere über die aufgeklappte Liste ging (#925).
 */
export function subtaskListNode(task: DetailTask, ctx: SubtaskContext) {
  const mayAdd = canEditTaskDefinition(task, null, ctx) && !isArchived(task) && !task.parent_task_id;
  if (!task.subtasks?.length && !mayAdd) return null;
  const readOnly = isNavModuleReadOnly('tasks');
  const row = (step: TaskStep) => (readOnly ? stepSign(step) : stepButton(step, task, ctx));
  const [wrap] = elementsOf(html`<div class="detail-subtasks">${(task.subtasks ?? []).map(row)}</div>`);
  if (!mayAdd) return wrap;

  // Derselbe Weg wie in der Liste, nicht ein zweiter: addSubtask legt an und
  // meldet die Änderung an die Umgebung, die Zeile hängt sich die neue
  // Teilaufgabe selbst an - ohne das müsste diese Ansicht sich schließen, um
  // den neuen Schritt zu zeigen.
  const composer = subtaskComposer(task, ctx, {
    onCreated: (created) => {
      task.subtasks = [...(task.subtasks ?? []), created];
      draw(composer.add, row(created), 'beforebegin');
    },
  });
  wrap.append(composer.add, composer.form);
  // Aus der Liste gekommen („Teilaufgabe hinzufügen" an der Karte): das Feld
  // steht offen, sobald die Ansicht im Dokument haengt.
  // Nach dem Einhaengen und NACH dem Anfangsfokus des Blatts (detail-view
  // setzt ihn synchron auf "Bearbeiten"), sonst naehme der ihn wieder weg.
  if (ctx.composeSubtask) {
    const tryOpen = (left: number) => {
      if (composer.form.isConnected) composer.open();
      else if (left > 0) setTimeout(() => tryOpen(left - 1), 50);
    };
    setTimeout(() => tryOpen(10), 0);
  }
  return wrap;
}

/**
 * Die Eingabezeile „Teilaufgabe hinzufügen" an Ort und Stelle (A3 P1-1).
 *
 * Wie in Erinnerungen und Things: der Knopf wird zum Feld, Enter oder der
 * Knopf „Hinzufügen" daneben legt an und lässt den Fokus für die nächste Zeile
 * stehen, Escape schließt und gibt den
 * Fokus an den Knopf zurück. Enter auf leerem Feld schließt ebenfalls, ein
 * leeres Feld schließt auch, wenn der Fokus es verlässt. Escape bleibt hier:
 * das Blatt, in dem das Feld steht, schließt sonst mit (modal.js hört auf
 * `document`).
 *
 * `onCreated(sub)` hängt die neue Zeile an; der Anlegeweg ist `addSubtask`.
 */
function subtaskComposer(task: DetailTask, ctx: SubtaskContext, { onCreated }: { onCreated: (created: TaskStep) => void }) {
  let pending = false;
  const open = () => {
    add.hidden = true;
    form.hidden = false;
    input.focus();
  };
  const close = ({ refocus = true } = {}) => {
    input.value = '';
    form.hidden = true;
    add.hidden = false;
    if (refocus) add.focus();
  };
  const save = async (e: Event) => {
    e.preventDefault();
    if (pending) return;
    const title = input.value.trim();
    if (!title) { close(); return; }
    pending = true;
    form.setAttribute('aria-busy', 'true');
    submit.disabled = true;
    try {
      const created = await addSubtask(task.id, title, ctx);
      if (!created) return;
      onCreated(created);
      // Nur leeren, was angelegt ist: ein Fehler laesst den Titel stehen.
      if (input.value.trim() === title) input.value = '';
    } finally {
      pending = false;
      form.removeAttribute('aria-busy');
      submit.disabled = false;
      if (!form.hidden) input.focus();
    }
  };
  const escape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  const leave = (e: FocusEvent) => {
    if (pending || form.contains(e.relatedTarget as Node | null)) return;
    if (!input.value.trim()) close({ refocus: false });
  };

  // DER SICHTBARE WEG (#1598). Das Feld allein verliess sich auf Enter, und
  // das Blatt verschluckte es: der Focus-Trap von modal.js klickte den ersten
  // Absende-Knopf des Panels ("Kommentieren"). Auf dem Telefon, wo die Ansicht
  // immer ein Blatt ist, blieb kein Weg, eine Teilaufgabe anzulegen. Der Knopf
  // ist der Absender DIESES Formulars - der Trap findet ihn zuerst, und wer
  // Enter nicht kennt oder keine Taste dafuer hat, tippt ihn an.
  const [add, form] = elementsOf(html`<button type="button" class="detail-subtask detail-subtask--add" @click=${open}><i
    class="icon-sm" data-lucide="plus" aria-hidden="true"></i><span>${t('tasks.subtaskAdd')}</span></button><form
    class="detail-subtask-compose" hidden novalidate @submit=${save} @focusout=${leave}><input type="text" class="form-input detail-subtask-compose__input"
    maxlength="500" autocomplete="off" enterkeyhint="done" placeholder="${t('tasks.subtaskAdd')}" aria-label="${t('tasks.subtaskAddNamed', { title: task.title })}"
    @keydown=${escape}><button type="submit" class="btn btn--secondary detail-subtask-compose__submit">${t('common.add')}</button></form>`);
  const input = form.querySelector('input') as HTMLInputElement;
  const submit = form.querySelector('button') as HTMLButtonElement;
  return { add, form, open };
}
