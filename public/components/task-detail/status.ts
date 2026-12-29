/**
 * Module: the writes of the footer (phase 4, R3)
 * Purpose: move the status on, finish for someone, put away, clear the due date - each locks its
 *          neighbours, says a refusal in the words of the app and leaves the view once the server
 *          has confirmed.
 * Dependencies: ./writes.ts, /components/modal/index.ts, /components/detail-view/index.ts,
 *               /utils/task-due.ts, /utils/undo-delete.ts, /utils/friendly-error.ts
 */
import { api } from '/api.js';
import { t } from '/i18n.js';
import { closeDetailView } from '/components/detail-view/index.ts';
import { btnLoading } from '/components/form-feedback.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { offerUndo } from '/utils/undo-delete.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { refresh as refreshReminders } from '/reminders.ts';
import { navModuleAccess } from '/permissions.ts';
import { clearTaskDue, ownRemindAts } from '/utils/task-due.ts';
import { isArchived, seriesDoneText } from '/utils/task-fields.ts';
import { setTaskArchived } from './writes.ts';
import type { DetailClose } from '/components/detail-view/index.ts';
import type { DetailTask, LoadingButton, StatusStep, TaskPerson, TaskReminders, WritableTask, WriteContext } from './types.ts';

/** The button that asks who did it, and its menu. */
export const DOER_BUTTON_ID = 'task-detail-done-by';

// Wohin eine Aufgabe aus ihrem aktuellen Status gebracht werden kann. Abgelegte
// Aufgaben führen keine Weiterschaltung: sie sind aus dem Lauf genommen, nicht
// angehalten - ihr Knopf holt zurück (siehe openTaskDetail).
//
// EINE OFFENE AUFGABE HAT ZWEI ZIELE, und das ist der Punkt. Bis v2.67.0 stand
// hier eine Kette: `open` führte ausschließlich nach `in_progress`, `done` war
// erst von dort erreichbar. Wer abhaken wollte, musste also erst STARTEN, die
// Ansicht erneut öffnen und dann erledigen - zwei Durchgänge für den Vorgang,
// der laut dem Kommentar an der Aktionsliste der häufigste Grund ist, eine
// Aufgabe überhaupt zu öffnen. Auf dem Handy war dieser Weg zusätzlich der
// einzige: die Listenkarte blendet ihre Inline-Aktionen unter 640px aus
// (tasks.css), und die Übersicht zeigt gar keinen Statusknopf, sondern öffnet
// diese Ansicht (dashboard.js, `openTaskFromOverview`). Dazwischen war nichts
// zu sehen - die Übersichtszeile trägt den Status nicht, sah nach dem ersten
// Tipp also aus wie davor, und der Tipp wirkte verschluckt (#1251).
//
// Das Zwischenstadium bleibt: `in_progress` ist eine Angabe über die Aufgabe,
// keine Durchgangsstation. Es steht nur nicht mehr im Weg.
export const STATUS_ACTIONS: Record<string, StatusStep[]> = {
  open: [
    // ERLEDIGEN IST DIE HAUPTAKTION DER AUFGABE (Critique R18, 2026-10-07;
    // Ulas 2026-10-16). Der haeufigste Grund, eine Aufgabe zu oeffnen, ist sie
    // abzuhaken. Deshalb ist die Aufgabe die EINE benannte Ausnahme von
    // "Bearbeiten ist ueberall primaer" (withPrimaryEdit, `keepPrimary`):
    // Erledigen bleibt gefuellt, Bearbeiten tritt sekundaer davor.
    { id: 'task-detail-finish', status: 'done',        labelKey: 'tasks.detailFinish', icon: 'check',      variant: 'primary' },
    { id: 'task-detail-start',  status: 'in_progress', labelKey: 'tasks.detailStart',  icon: 'circle-dot', variant: 'ghost' },
  ],
  in_progress: [
    { id: 'task-detail-finish', status: 'done',        labelKey: 'tasks.detailFinish', icon: 'check',      variant: 'primary' },
  ],
  // Fuer eine erledigte Aufgabe ist der Rueckweg dasselbe: Wieder oeffnen.
  done: [
    { id: 'task-detail-reopen', status: 'open',        labelKey: 'tasks.detailReopen', icon: 'rotate-ccw', variant: 'primary' },
  ],
};

export const CLEAR_DUE_BUTTON_ID = 'task-detail-clear-due';

/**
 * Darf die Leseansicht die Faelligkeit selbst entfernen?
 *
 * Nur dort, wo dasselbe auch im Formular ginge, und nur dort, wo es mit einem
 * Tipp FERTIG ist:
 *   - es gibt eine Faelligkeit (Datum oder Uhrzeit);
 *   - die Aufgabendefinition darf geaendert werden (`canEdit`, gesperrte
 *     Aufgaben #830, `tasks: read`) und sie liegt nicht in der Ablage;
 *   - KEINE SERIE: eine wiederkehrende Aufgabe rechnet ihre naechste Instanz
 *     von der Faelligkeit aus. Das ist eine Entscheidung, die man mit der
 *     Wiederholung vor Augen trifft - im Formular, wo es den Knopf weiter gibt;
 *   - KEINE ERINNERUNG, DIE MITGEHEN MUESSTE UND NICHT DARF: ohne Schreibrecht
 *     auf den Kalender bleibt die eigene Erinnerung stehen, und das Formular
 *     verweigert genau diesen Uebergang (`tasks.reminderLockedNeedsDueDate`).
 *     Ein Knopf, der dann eine Aufgabe ohne Datum mit Erinnerung hinterliesse,
 *     braeche die Regel, die das Formular schuetzt.
 *
 * @param {any} task
 * @param {object|object[]|null} reminders
 * @param {{canEdit: boolean}} viewer
 * @returns {boolean}
 */
export function mayClearDueHere(task: DetailTask, reminders: TaskReminders, { canEdit }: { canEdit: boolean }): boolean {
  if (!canEdit) return false;
  if (!task?.due_date && !task?.due_time) return false;
  if (isArchived(task) || task.is_recurring) return false;
  if (ownRemindAts(reminders).length && navModuleAccess('calendar') !== 'write') return false;
  return true;
}

/**
 * Entfernt die Faelligkeit aus der Leseansicht (Eintrag im Menue „Mehr") und
 * bietet „Rueckgaengig" an. Der Server nimmt Countdown und ALLE Erinnerungen
 * der Aufgabe mit (#2705, utils/task-due.ts); „Rueckgaengig" holt nur die
 * eigene zurueck, und der Toast sagt es, wenn auch fremde gegangen sind.
 *
 * Danach wie jede Fuss-Aktion (Status, Ablage): Ansicht abmelden, Umgebung
 * nachladen (`afterConfirmedWrite`). In der Spalte malt das Detail frisch vom
 * Server, mit neuem Kopf - die Ansicht zeichnet ihn nicht selbst nach.
 *
 * @param {any} task
 * @param {object|object[]|null} reminders  die eigenen Erinnerungen an der Aufgabe
 * @param {any} button
 * @param {any} ctx
 * @param {Function} [close]
 */
export async function clearDueFromDetail(task: WritableTask, reminders: TaskReminders, button: LoadingButton, ctx: WriteContext, close: DetailClose = closeDetailView) {
  const stop = btnLoading(button as HTMLButtonElement);
  let result;
  try {
    result = await clearTaskDue(api, task as Parameters<typeof clearTaskDue>[1], reminders);
  } catch (err) {
    stop();
    await sayWriteFailed(err, ctx, close);
    return;
  }
  if (result.ownReminderGone || result.othersRemoved) refreshReminders();
  let message = t('tasks.dueCleared');
  if (result.othersRemoved) message = t('tasks.dueClearedOthers');
  else if (result.ownReminderGone) message = t('tasks.dueAndReminderCleared');
  offerUndo({
    message,
    undo: async () => {
      await result.restore();
      if (result.ownReminderGone) refreshReminders();
      await ctx.onChanged();
      // In der Spalte laedt `onChanged` still nach und laesst das Detail stehen
      // (es kam ja aus ihm); hier hat sich die Ansicht aber schon abgemeldet und
      // zeigt den Stand OHNE Datum. `onStale` zeichnet sie frisch vom Server.
      ctx.onStale?.();
    },
    onError: (err: unknown) => showToast(errorSentence(err), 'danger'),
  });
  await afterConfirmedWrite(ctx, close);
}

// Ein Datum will gelesen werden: laenger als die drei Sekunden der Vorgabe,
// dieselbe Frist wie die Quittungen der Liste.
const SERIES_TOAST_MS = 5000;

export async function completeFor(task: WritableTask, person: TaskPerson, button: LoadingButton, ctx: WriteContext, close: DetailClose) {
  const stop = btnLoading(button as HTMLButtonElement);
  const siblings = statusActionButtons().filter((el) => el !== button);
  siblings.forEach((el) => { el.disabled = true; });
  let response;
  try {
    response = await api.patch(`/tasks/${task.id}/status`, { status: 'done', done_by_user_id: person.id });
  } catch (err) {
    stop();
    siblings.forEach((el) => { el.disabled = false; });
    await sayWriteFailed(err, ctx, close);
    return;
  }
  task.status = 'done';
  // EIN Toast, nie zwei: bei einer Serie sagt derselbe Satz, wer es war UND
  // wann es weitergeht (#1603).
  const name = person.display_name ?? '';
  const seriesText = seriesDoneText(response, { name });
  if (seriesText) showToast(seriesText, 'default', SERIES_TOAST_MS);
  else showToast(t('tasks.doneByToast', { name }));
  await afterConfirmedWrite(ctx, close);
}

/**
 * Die Statusknoepfe, die gerade in der Ansicht stehen.
 *
 * Gebraucht, seit eine offene Aufgabe ZWEI davon traegt (#1251). Vorher war je
 * Status genau einer da, und `btnLoading()` - das nur den angeklickten sperrt -
 * war damit ein vollstaendiger Riegel. Jetzt stehen Erledigen und Starten
 * nebeneinander, jeder mit eigenem Listener, und die Ansicht bleibt offen, bis
 * die Antwort da ist.
 *
 * WAS OHNE DEN RIEGEL PASSIERT, und es ist kein kosmetischer Schaden: wer auf
 * einer langsamen Leitung Erledigen tippt und dann Starten, schickt zwei
 * Schreibvorgaenge los. Der erste bucht Punkte, schreibt die Erledigung fort
 * und legt bei einer Serie die naechste Instanz an. Der zweite liest `prev`
 * frisch, findet `done` vor, und weil `prev.status === 'done' && status !==
 * 'done'` gilt, storniert er die Gutschrift, verwirft die Erledigung und
 * LOESCHT die eben angelegte Folgeinstanz (`discardRecurrenceFollowup` in
 * server/routes/tasks.js). Uebrig bleibt eine laufende Aufgabe, deren
 * Erledigung verschwunden ist - und bei einer Serie ihr naechster Termin dazu.
 */
const STATUS_ACTION_IDS = Object.values(STATUS_ACTIONS).flat().map((step) => step.id);

function statusActionButtons(): HTMLButtonElement[] {
  // Die Personenwahl (R9 M1) ist ein dritter Weg nach „erledigt" und wird
  // mitgesperrt, solange ein anderer laeuft.
  return [...new Set([...STATUS_ACTION_IDS, DOER_BUTTON_ID])]
    .map((id) => document.getElementById(id))
    .filter(Boolean) as HTMLButtonElement[];
}

/**
 * Status aus der Detailansicht weiterschalten. Optimistisch: Der Knopf zeigt
 * den neuen Stand sofort, weil das Abhaken sonst wie ein verschluckter Klick
 * wirkt. Scheitert der Aufruf, kommt die alte Beschriftung zurück.
 */
export async function advanceTaskStatus(task: WritableTask, status: string, button: LoadingButton, ctx: WriteContext, close: DetailClose = closeDetailView) {
  const previous = task.status;
  const stop = btnLoading(button as HTMLButtonElement);
  // Die Geschwister werden nur gesperrt, nicht in den Ladezustand versetzt: der
  // Spinner gehoert an den Knopf, den jemand gedrueckt hat.
  const siblings = statusActionButtons().filter((el) => el !== button);
  siblings.forEach((el) => { el.disabled = true; });
  let response;
  try {
    response = await api.patch(`/tasks/${task.id}/status`, { status });
  } catch (err) {
    task.status = previous;
    stop();
    siblings.forEach((el) => { el.disabled = false; });
    // Gescheitert ist ein Schreibvorgang, kein Laden - tasks.loadError („Aufgabe
    // konnte nicht geladen werden") beschriebe den falschen Vorgang.
    await sayWriteFailed(err, ctx, close);
    return;
  }
  task.status = status;
  // Eine erledigte Serie sagt, wann es weitergeht (#1603): die Ansicht schliesst
  // gleich, und die Umgebung zeigt danach eine offene Zeile, die aussieht wie
  // diese. Ohne Serie bleibt es still wie bisher - der Knopf selbst und die
  // verschwindende Zeile sind dort die Quittung.
  const seriesText = status === 'done' ? seriesDoneText(response, { title: task.title }) : null;
  if (seriesText) showToast(seriesText, 'default', SERIES_TOAST_MS);
  await afterConfirmedWrite(ctx, close);
}

/**
 * Ein Schreibvorgang aus der Ansicht ist gescheitert: der Satz der App, nie der
 * des Servers (#1909). Gibt es die Aufgabe nicht mehr (geloescht oder privat
 * gestellt), hat die Ansicht nichts mehr zu zeigen - sie geht zu, und die
 * Umgebung kommt frisch, wie nach einem Erfolg.
 */
async function sayWriteFailed(err: unknown, ctx: WriteContext, close: DetailClose) {
  showToast(errorSentence(err), 'danger');
  if (isAlreadyDeleted(err, 'tasks_task_not_found')) await afterConfirmedWrite(ctx, close);
}

/**
 * Nach einem BESTAETIGTEN Schreibvorgang: Ansicht abmelden, Umgebung nachladen.
 *
 * GETRENNT VOM SCHREIBEN, weil ein Fehler hier etwas anderes heisst. Stand
 * beides in einem catch, stellte ein gescheitertes Nachladen den alten Status
 * wieder her und gab die alten Knoepfe frei - in der Spalte, wo `close()` das
 * DOM nicht entfernt, stand dann nach einem erledigten Serientermin „Starten"
 * bedienbar da, und der Server haette die Erledigung umgekehrt und die
 * Folgeinstanz verworfen. Hier bleibt der neue Stand, die alten Aktionen
 * bleiben gesperrt, und die Umgebung zeichnet neu (`onStale`).
 */
async function afterConfirmedWrite(ctx: WriteContext, close: DetailClose) {
  try {
    // Der Stand steht bereits beim Server - eine Verwerfen-Frage danach böte
    // an, etwas rückgängig zu machen, was gar nicht mehr aussteht (#625).
    //
    // `close` ist das Schliessen DIESER Ansicht, nicht das globale der
    // Detailansicht: in der Detailspalte meldet es die Ansicht nur ab - das
    // globale ginge blind an das Modal und schloesse dort ein fremdes.
    await close({ force: true });
    await ctx.onChanged();
    // Der Fokus-Merker gehoert zu einem geschlossenen Dialog. In der Spalte hat
    // es keinen gegeben - ein Nachfassen setzte den Fokus in einen fremden
    // Zusammenhang; dort fuehrt die Umgebung ihn selbst.
    if (!ctx.inPane) refocusAfterRender();
  } catch {
    showToast(t('tasks.listLoadError'), 'danger');
    ctx.onStale?.();
  }
}

/**
 * Ablegen bzw. Zurückholen aus der Detailansicht. Wie advanceTaskStatus schließt
 * die Ansicht danach: die Aufgabe wechselt die Liste, und ein Panel, das über
 * einem verschwundenen Eintrag stehen bleibt, hat nichts mehr zu zeigen.
 */
export async function toggleTaskArchive(task: WritableTask, button: LoadingButton, ctx: WriteContext, close: DetailClose = closeDetailView) {
  const stop = btnLoading(button as HTMLButtonElement);
  const archived = isArchived(task);
  try {
    await setTaskArchived(task.id, !archived);
  } catch (err) {
    stop();
    await sayWriteFailed(err, ctx, close);
    return;
  }
  task.archived_at = archived ? null : new Date().toISOString();
  showToast(archived ? t('tasks.unarchivedToast') : t('tasks.archivedToast'), 'success');
  // Derselbe Grund wie beim Status: ein gescheitertes Nachladen gibt den
  // Ablage-Knopf nicht frei - er zeigte den alten Stand und schaltete zurueck.
  await afterConfirmedWrite(ctx, close);
}
