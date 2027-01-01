/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t, parseDateInput } from '/i18n.js';
import { reminderAccess } from '../access.ts';
import { reminderRemindAtFromForm, reminderWhenText } from './reminder.ts';
import type { Task } from '../types.ts';

/** Eine Erinnerung, wie dieser Baustein sie liest: ob es ueberhaupt eine gibt. */
type DueReminder = { remind_at?: string | null; from_default?: number } | null;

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
 */
export function wireReminderArrival(panel: HTMLElement) {
  const time = panel.querySelector<HTMLInputElement>('#task-due-time');
  const date = panel.querySelector<HTMLInputElement>('#task-due-date');
  const hint = panel.querySelector<HTMLElement>('#task-due-time-reminder');
  if (!time || !date || !hint) return;
  const hadTime = !!time.value;
  const toggle = panel.querySelector<HTMLInputElement>('#reminder-toggle');
  const sync = () => {
    hint.hidden = true;
    if (!hadTime || time.value || !toggle?.checked || toggle.disabled) return;
    // The default reminder has its own time, set by the server.
    if (panel.querySelector<HTMLSelectElement>('#reminder-offset')?.value === 'offset_default') return;
    const dueDate = parseDateInput(date.value || '');
    if (!dueDate) return;
    // Dieselbe Rechnung wie beim Speichern. `reminderRemindAtFromForm` liest
    // nur Felder (`querySelector`) - der Dialog ist die Quelle, nicht ein Form.
    const remindAt = reminderRemindAtFromForm(panel as unknown as HTMLFormElement, { dueDate, dueTime: null });
    const when = remindAt ? reminderWhenText({ remind_at: remindAt }) : '';
    if (!when) return;
    hint.textContent = t('tasks.reminderArrivesAt', { when });
    hint.hidden = false;
  };
  for (const sel of ['#task-due-date', '#task-due-time', '#reminder-offset', '#reminder-custom-amount', '#reminder-custom-unit']) {
    const field = panel.querySelector<HTMLElement>(sel);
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
 */
export function renderDueClear(task: Task | null = null, reminder: DueReminder = null) {
  if (reminder && !reminder.from_default && reminderAccess() === 'read') return nothing;
  const hasDue = !!(task?.due_date || task?.due_time);
  return html`
      <div class="task-due-clear" id="task-due-clear-row" ?hidden=${!hasDue}>
        <button type="button" class="btn btn--ghost btn--sm task-due-clear__btn" id="task-due-clear" ?hidden=${!hasDue}>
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
 */
export function wireDueClear(panel: HTMLElement) {
  const row = panel.querySelector<HTMLElement>('#task-due-clear-row');
  const btn = panel.querySelector<HTMLButtonElement>('#task-due-clear');
  const hint = panel.querySelector<HTMLElement>('#task-due-clear-hint');
  const date = panel.querySelector<HTMLInputElement>('#task-due-date');
  const time = panel.querySelector<HTMLInputElement>('#task-due-time');
  if (!row || !btn || !date || !time) return;
  const toggle = panel.querySelector<HTMLInputElement>('#reminder-toggle');
  const storedReminder = !!panel.querySelector<HTMLInputElement>('#reminder-stored-at')?.value;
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
