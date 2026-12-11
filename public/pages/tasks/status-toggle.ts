/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { api } from '/api.js';
import { offerUndo } from '/utils/ux.js';
import { t } from '/i18n.js';
import { seriesDoneText, repeatsElsewhere } from '/utils/task-fields.js';
import { errorSentence } from '/utils/friendly-error.js';
import { state } from './state.ts';
import { actingAsDisplay } from './access.ts';
import { reloadIfTaskGone } from './common.ts';
import { loadTasks } from './data.ts';
import { reloadWithRowMotion } from './row-motion.ts';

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
export async function toggleTaskStatus(id: number | string, currentStatus: string, doneByUserId: number | null = null) {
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
export function acknowledgeStatusToggle(container: HTMLElement | null, taskId: number | string, nextStatus: string, answer: any, before: any = null) {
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
    pending.then((res: any) => {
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
export function taskSnapshot(taskId: number | string) {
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
function statusToggleSentence(taskId: number | string, nextStatus: string, knownTitle: string | null | undefined = null) {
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
export function toggleFailedSentence(err: unknown, taskId: number | string, nextStatus: string) {
  const title = state.tasks.find((x) => String(x.id) === String(taskId))?.title;
  if (!title) return errorSentence(err);
  return errorSentence(err, nextStatus === 'done' ? 'common.errorCheckRolledBack' : 'common.errorUncheckRolledBack', { name: title });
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
export async function completeTaskFor(container: HTMLElement | null, taskId: number | string, userId: number) {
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
