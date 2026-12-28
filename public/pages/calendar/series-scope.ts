/**
 * Confirmations, error sentences and the scope choice shared by saving and deleting.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { api } from '/api.js';
import { openModal as openSharedModal, closeModal, confirmModal, confirmOverModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { seriesEndsBeforeStart } from '/utils/recurrence-scope.ts';
import { dateText } from '/utils/date-format.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { calHooks, calState } from './state.ts';
import type { CalendarEvent } from './state.ts';
import { localDate } from './dates.ts';
import { AGENDA_SELECTED_ROW } from './day-items.ts';
import { reloadCalendarEventsOnly } from './data.ts';
import { showToast } from '/utils/toast-show.ts';

/** The part of an API error these helpers read: the HTTP status and the reason the server gives. */
export interface ApiErrorLike {
  status?: number;
  data?: { reason?: string };
}

/** The attachment state of the event form: whether it changed, and whether it was removed. */
export interface AttachmentState {
  changed: boolean;
  removed: boolean;
}

/** The answer to the scope question: this occurrence, this and the following ones, or the whole series. */
export type RecurringScope = 'this' | 'following' | 'series';

/** Steht die Kalenderseite gerade im Dokument? */
export function hostedHere() {
  return Boolean(calState._container?.isConnected);
}

/** Der Termin ist geschrieben: die Seite darunter frischt auf. */
export async function notifyAwayChanged() {
  if (hostedHere() || !calState._away?.onChanged) return;
  try { await calState._away.onChanged(); } catch (err) { console.warn('[Calendar] Seite unter dem Blatt nicht aufgefrischt:', err); }
}

/**
 * WAS DAS FORMULAR GERADE SAGT - als Vergleichswert fuer „nichts geaendert"
 * (#1284).
 *
 * Bearbeitet jemand einen Termin einer lokalen Serie, fragt das Speichern, ob
 * die Aenderung fuer diesen Termin, diesen und die folgenden oder die ganze
 * Serie gilt. Wer nichts geaendert hat, bekommt die Frage nicht: das Speichern
 * schliesst dann nur. Das ist eine Entscheidung ueber Daten - ein „nichts
 * geaendert", das sich irrt, schliesst das Formular und verwirft die Eingabe.
 *
 * Deshalb liest der Vergleich keine Feldliste, sondern JEDES Bedienelement im
 * Formular: Wert oder Haken jedes input/select/textarea, dazu der Zustand jedes
 * Knopfes, der ihn per aria-pressed/aria-checked traegt (Farbfelder, Wochentage
 * der Wiederholung). Ein Feld, das spaeter dazukommt, zaehlt damit von selbst
 * mit; eine Liste haette es vergessen koennen. Irrt der Vergleich, dann in die
 * harmlose Richtung: er meldet eine Aenderung, und die Frage kommt einmal zu
 * oft. Eine neue Erinnerungszeile oder eine entfernte aendert die Menge der
 * Elemente und zaehlt ebenso. Ein entfernter Anhang hinterlaesst kein Feld mit
 * anderem Wert, er meldet sich ueber seinen eigenen Zustand
 * (`attachmentState.changed`).
 */
export const eventFormBaselines = new WeakMap<HTMLElement, ReturnType<typeof readEventFormState>>();

export function readEventFormState(panel: HTMLElement) {
  const fields = new Map<Element, string | boolean | null>();
  for (const el of panel.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')) {
    fields.set(el, el.type === 'checkbox' || el.type === 'radio' ? (el as HTMLInputElement).checked : el.value);
  }
  for (const el of panel.querySelectorAll<HTMLElement>('[aria-pressed], [aria-checked]')) {
    fields.set(el, el.getAttribute('aria-pressed') ?? el.getAttribute('aria-checked'));
  }
  return fields;
}

/** Nimmt den jetzigen Wert eines Feldes in den Ausgangsstand auf. */
export function rememberEventFormField(panel: HTMLElement, el: Element) {
  eventFormBaselines.get(panel)?.set(el, readEventFormState(panel).get(el)!);
}

export function eventFormChanged(panel: HTMLElement, attachmentState: AttachmentState | null) {
  const baseline = eventFormBaselines.get(panel);
  // Ohne Ausgangsstand laesst sich nichts ausschliessen - also fragen.
  if (!baseline || attachmentState?.changed) return true;
  const now = readEventFormState(panel);
  // Eine entfernte Erinnerungszeile faellt nur an der Zahl auf.
  if (now.size !== baseline.size) return true;
  for (const [el, value] of now) {
    if (baseline.get(el) !== value) return true;
  }
  return false;
}

export function confirmCalendarOverrideOrphans(count: number) {
  return confirmOverModal(t('calendar.overrideOrphanConfirmTitle', { count }), {
    closeOnConfirm: false,
    detail: t('calendar.overrideOrphanConfirmDetail'),
    confirmLabel: t('calendar.overrideOrphanConfirmAction'),
  });
}

export function confirmLocalWholeSeriesEdit(event: CalendarEvent) {
  return confirmOverModal(t('calendar.editWholeSeriesOnlyTitle'), {
    closeOnConfirm: false,
    detail: t('calendar.editWholeSeriesOnlyDetail', { title: event.title }),
    confirmLabel: t('calendar.editWholeSeriesOnlyConfirm'),
  });
}

export function confirmLocalWholeSeriesDelete(event: CalendarEvent) {
  return confirmModal(t('calendar.deleteWholeSeriesOnlyTitle'), {
    detail: t('calendar.deleteWholeSeriesOnlyDetail', { title: event.title }),
    confirmLabel: t('calendar.deleteWholeSeriesOnlyConfirm'),
    danger: true,
  } as Parameters<typeof confirmModal>[1]);
}

/**
 * Die Meldung zu einem abgewiesenen Speichern - nie der Text des Servers
 * (#1909). Die beiden Anhang-Absagen (#1358) liest nur diese Seite, die Gruende
 * einer Einzelausnahme occurrenceErrorMessage; alles andere kommt aus
 * CASE_MESSAGES oder ist der allgemeine Satz.
 */
export function calendarSaveErrorMessage(err: ApiErrorLike) {
  const reason = err?.data?.reason;
  if (reason === 'ATTACHMENT_CHANGE_REFUSED') return t('calendar.attachmentChangeRefused');
  if (reason === 'ATTACHMENT_UPLOAD_REFUSED') return t('calendar.attachmentUploadRefused');
  return occurrenceErrorMessage(err) ?? errorSentence(err, 'calendar.saveError');
}

/**
 * Der Satz fuer die Gruende, mit denen der Server ein Vorkommen ablehnt
 * (#2034, #1909-Muster) - oder nichts, dann gilt errorSentence. Erreicht wird
 * er, wenn der Kalender veraltet ist: das gewaehlte Vorkommen oder die ganze
 * Serie gibt es nicht mehr, sein Schluessel kam nicht lesbar an, oder die
 * Folgeserie haette ab ihrem Start keinen Termin.
 */
export function occurrenceErrorMessage(err: ApiErrorLike) {
  const reason = err?.data?.reason;
  if (reason === 'invalid_recurrence_id') return t('calendar.occurrenceGoneError');
  if (reason === 'malformed_recurrence_id') return t('calendar.occurrenceMalformedError');
  if (err?.status === 404 && reason === 'calendar_series_not_found') return t('calendar.errorEventGone');
  if (reason === 'empty_successor_series') return t('calendar.errorSeriesNoOccurrence');
  return null;
}

/**
 * Gibt es den Termin (oder seine Serie) nicht mehr? Geloescht von jemand
 * anderem im Haushalt, oder fuer diese Person nicht mehr sichtbar (#1909).
 * Ein Loeschen mit diesem Grund hat erreicht, was es wollte.
 */
export function eventGone(err: ApiErrorLike) {
  return isAlreadyDeleted(err, 'calendar_event_not_found')
    || (err?.status === 404 && err?.data?.reason === 'calendar_series_not_found');
}

/**
 * Nach einem Termin, den es nicht mehr gibt: der Kalender holt seine Termine
 * frisch (reloadForView laedt nur bei geaendertem Bereich) - true heisst, der
 * Aufrufer zeichnet neu; ueber einer fremden Seite frischt diese sich auf.
 */
export async function reloadEventsAfterGone() {
  if (!hostedHere()) {
    await notifyAwayChanged();
    return false;
  }
  await reloadAfterSave(() => reloadCalendarEventsOnly());
  return true;
}

/**
 * Setzt einen lokal geaenderten ICS-Termin auf den Feed zurueck (D#2330). Der
 * Reset aendert Termine, nicht den Zeitraum: reloadForView() laedt nur bei
 * geaendertem Bereich, die Ansicht holt ihre Termine deshalb selbst frisch.
 */
export async function resetIcsEvent(ev: CalendarEvent, close: (opts?: { force?: boolean }) => Promise<unknown>) {
  try {
    const res = await api.post(`/calendar/${ev.id}/reset`, {});
    // Der Schreibvorgang ist durch - ohne force fragte der Dirty-Guard
    // nach dem Verwerfen von Änderungen, die der Reset ohnehin
    // zurückgenommen hat (#625).
    await close({ force: true });
    if (hostedHere()) {
      await reloadAfterSave(() => reloadCalendarEventsOnly());
      calHooks.renderView!();
      refocusAfterRender();
      // In der Detailspalte schliesst nichts, es gibt keinen Merker: der Fokus
      // stand im Menue der Spalte, das der Neuaufbau mitgenommen hat.
      if (document.activeElement === document.body) calState._container!.querySelector<HTMLElement>(AGENDA_SELECTED_ROW)?.focus();
    } else {
      await notifyAwayChanged();
    }
    // D#2330: ohne gespeicherten Feed-Stand (Altbestand) stellt der Reset
    // erst beim nächsten Abgleich den Originaltext her. Das sagt der Hinweis.
    const pending = res?.data?.restored === false;
    showToast(
      t(pending ? 'calendar.ics.resetPendingToast' : 'calendar.ics.resetToast'),
      'success',
    );
  } catch (err) {
    // Der Satz der App, nie der Text des Servers (#1909). Gibt es den
    // Termin nicht mehr, schliesst die Ansicht und der Kalender laedt nach.
    showToast(errorSentence(err, 'calendar.saveError'), 'danger');
    if (eventGone(err as ApiErrorLike)) {
      await close({ force: true });
      if (await reloadEventsAfterGone()) {
        calHooks.renderView!();
        refocusAfterRender();
      }
    }
  }
}

/** Ein Loeschen, das schon jemand anderes erledigt hat, ist kein Fehler (#1909). */
export async function deleteUnlessGone(request: () => Promise<unknown>) {
  try {
    await request();
  } catch (err) {
    if (!eventGone(err as ApiErrorLike)) throw err;
  }
}

/**
 * Wuerde dieses Speichern eine Serie schreiben, die vor ihrem Start endet?
 * (#1607)
 *
 * Gefragt wird nur, wenn das Speichern Regel oder Starttag AENDERT - siehe
 * den Aufruf in saveEvent().
 *
 * DER STARTTAG WIRD IN EINER DARSTELLUNG VERGLICHEN. Das Formular liefert den
 * Tag der Anzeigezone; die Zeile eines synchronisierten Termins traegt einen
 * Instant, dessen UTC-Tag der Nachbartag sein kann. Am rohen Text verglichen
 * galt ein reiner Titel-Edit dort als Startaenderung, und eine eingelesene
 * Serie mit so einer Regel liess sich nicht mehr bearbeiten. `localDate()`
 * ist dieselbe Umrechnung, mit der das Formular sein Startfeld fuellt.
 */
export function seriesEndConflict(mode: 'create' | 'edit', event: CalendarEvent | null, ruleToSave: string | null, startDatetime: string) {
  const seriesTouched = mode !== 'edit'
    || ruleToSave !== (event?.recurrence_rule ?? null)
    || String(startDatetime).slice(0, 10) !== localDate(event?.start_datetime);
  return seriesTouched && seriesEndsBeforeStart(ruleToSave, startDatetime);
}

// Die drei Antworten, in der Reihenfolge, in der sie im Dialog stehen.
const RECURRING_SCOPES = [
  ['this', 'calendar.recurringScopeThis'],
  ['following', 'calendar.recurringScopeFollowing'],
  ['series', 'calendar.recurringScopeSeries'],
];

/**
 * WELCHES VORKOMMEN GEMEINT IST, STEHT IM DIALOG (#1284, Review zu #1295).
 *
 * Bis #1284 nannte ein nachgefuehrter Hinweis unter dem Auswahlfeld das Datum
 * (`calendar.recurringScopeHint*`). Mit drei Knoepfen ist jeder Knopf bereits
 * die Wahl, ein nachgefuehrter Hinweis hat also niemanden mehr, der ihn
 * nachfuehrt - und ohne ihn fiel das Datum ersatzlos weg. Beim LOESCHEN wiegt
 * das am schwersten: die Liste bzw. die Detailansicht ist da schon zu, der
 * Dialog ist das Einzige auf dem Schirm, und wer das falsche Vorkommen
 * angetippt hat, saehe nicht, wo „Diesen und folgende" die Serie abschneidet.
 *
 * Deshalb EINE Zeile ueber der Frage statt drei unter den Knoepfen: das Datum
 * ist kein Merkmal einer der drei Antworten, sondern der Punkt, an dem alle
 * drei ansetzen - dreimal dasselbe Datum waere dreimal dieselbe Auskunft, und
 * unter „Ganze Serie" haette sie gar nichts zu suchen. Die Zeile benennt die
 * Gruppe nicht (das tut „Gilt für"), sie beschreibt sie: `aria-describedby`,
 * damit die Vorlesehilfe den Namen des Knopfes nicht mit dem Termintitel
 * verlaengert.
 *
 * DAS DATUM KOMMT AUS `localDate(start_datetime)` - derselbe Weg, auf dem
 * `eventWhenText` den Tag eines Termins anzeigt, und damit die Anzeigezone des
 * Haushalts (#829). Ein `toISOString().slice(0, 10)` waere der UTC-Tag und
 * kippte je nach Zone auf den Nachbartag; bei einem Vorkommen kurz nach
 * Mitternacht ist das der Regelfall, nicht der Rand. Der Server nennt dasselbe
 * Vorkommen als `recurrence_id`, und genau das tragen die Endpunkte der Wahl -
 * bei einer lokalen Serie (zonenlose Wanduhrzeit) sind beide derselbe Tag.
 */
function renderRecurringScopeChoices(action: 'save' | 'delete', event: CalendarEvent | null, allowOccurrence = true) {
  const tone = action === 'delete' ? 'btn--danger-outline' : 'btn--secondary';
  const choices = RECURRING_SCOPES.filter(([scope]) => allowOccurrence || scope !== 'this').map(([scope, key]) => `
        <button type="button" class="btn ${tone}" data-scope="${scope}">${esc(t(key))}</button>`).join('');
  const occurrence = esc(t('calendar.recurringScopeOccurrence', {
    title: event?.title ?? '',
    date: dateText(localDate(event?.start_datetime)),
  }));
  return `
    <p class="modal-confirm__detail" id="recurring-scope-occurrence">${occurrence}</p>
    <p class="modal-confirm__detail" id="recurring-scope-label">${esc(t('calendar.recurringScopeLabel'))}</p>
    <div class="modal-actions modal-actions--stack">
      <div class="modal-actions modal-actions--stack" role="group" aria-labelledby="recurring-scope-label" aria-describedby="recurring-scope-occurrence">${choices}
      </div>
      <button type="button" class="btn btn--secondary" id="recurring-scope-cancel">${esc(t('common.cancel'))}</button>
    </div>`;
}

/**
 * DIE FRAGE NACH DER REICHWEITE - EINE, fuer Speichern und Loeschen (#532, #1284).
 *
 * Seit #532 teilen Bearbeiten und Loeschen dieselbe Auswahl. Bis #1284 war das
 * ein Select mit der Vorgabe „Nur diesen Termin": im Loeschdialog die ganze
 * Frage, im Bearbeiten-Formular aber ein Feld unter den Wiederholungsfeldern,
 * das man beim Speichern nicht sah - wer eine Person anhakte, gab sie genau
 * einem Termin. Jetzt kommt die Frage in beiden Faellen erst im Moment der
 * Handlung, als eigener Dialog mit drei Knoepfen und ohne Vorauswahl: eine
 * Vorgabe, die man ueberlesen kann, ist hier eine Antwort, die niemand gegeben
 * hat. Der Fokus geht beim Oeffnen in den Dialog (auf das Schliessen-X, wie bei
 * jeder Rueckfrage ohne Eingabefeld), Escape, X, Overlay und „Abbrechen"
 * liefern null.
 *
 * `action` ist 'save' oder 'delete'; es waehlt nur Titel und Ton der Knoepfe.
 * Optionen, Texte und Bedienung sind dieselben - zwei Dialogarten fuer dieselbe
 * Frage wuerden auseinanderlaufen. `event` ist das angetippte Vorkommen; beide
 * Aufrufstellen haben es zur Hand, und der Dialog nennt es (siehe
 * `renderRecurringScopeChoices`).
 *
 * Loest zu 'this' | 'following' | 'series' | null.
 */
export function recurringScopeChoice({ action, event, allowOccurrence = true }: { action: 'save' | 'delete'; event: CalendarEvent | null; allowOccurrence?: boolean }): Promise<RecurringScope | null> {
  return new Promise<RecurringScope | null>((resolve) => {
    let resolved = false;
    const finish = (value: RecurringScope | null) => {
      if (resolved) return;
      resolved = true;
      closeModal({ force: true });
      resolve(value);
    };
    openSharedModal({
      pointerDeadTime: true,
      title: action === 'delete' ? t('calendar.deleteRecurringTitle') : t('calendar.saveRecurringTitle'),
      size: 'sm',
      content: renderRecurringScopeChoices(action, event, allowOccurrence),
      onClose: () => finish(null),
      onSave(panel: HTMLElement) {
        for (const button of panel.querySelectorAll<HTMLButtonElement>('[data-scope]')) {
          button.addEventListener('click', () => finish(button.dataset.scope as RecurringScope));
        }
        panel.querySelector<HTMLButtonElement>('#recurring-scope-cancel')?.addEventListener('click', () => finish(null));
      },
    });
  });
}
