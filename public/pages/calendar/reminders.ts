/**
 * Reminder helpers of the event form.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { api } from '/api.js';
import { t, parseTimeInput } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { parseRemindAtAsUtc, naiveUtc } from '/utils/reminder-offset.js';
// EINE Schalterform, auch hier. Das Primitiv liegt unter `/settings/`, weil
// dort sein Anlass lag (vier Schalterformen nebeneinander, Critique
// 2026-07-27) - die Funktion selbst ist geteiltes UI-Vokabular und kein
// Einstellungs-Bauteil. Eine Kopie im Kalender waeren zwei Wahrheiten ueber
// dieselbe Form; der Umzug nach `/utils/` beruehrt zehn Blaetter und gehoert
// in eine eigene Runde. Der Import benennt die Schuld, statt sie zu umgehen.
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { wallTimeToInstantMs } from '/shared/timezone.ts';
import { dateTimeText } from '/utils/date-format.js';
import { state } from './state.ts';
import type { CalendarEvent } from './state.ts';
import { readDateInput } from './dates.ts';

// --------------------------------------------------------
// Reminder-Helfer für Kalender-Events
// --------------------------------------------------------

/** A reminder as `/reminders/all` lists it; this part of the page reads the fire time only. */
export interface CalendarReminder {
  remind_at: string;
}

/** An event as the reminder helpers read it: the API adds these two fields to the event row. */
export type ReminderEvent = CalendarEvent & {
  reminder_owner_id?: number | null;
  reminder_anchor_start?: string | null;
};

/**
 * One row of the reminder section: what the form reads from its DOM (`reminderRowsFromForm`)
 * or what a saved reminder becomes (`reminderRowFromReminder`).
 */
export interface ReminderRow {
  offset?: string;
  amount?: string | number;
  unit?: string;
  storedAt?: string | null;
  when?: string;
  kept?: boolean;
  select?: HTMLSelectElement | null;
}

export async function loadReminderForEvent(eventId: number | string): Promise<CalendarReminder[]> {
  try {
    const data = await api.get(`/reminders/all?entity_type=event&entity_id=${eventId}`);
    return Array.isArray(data.data) ? data.data : [];
  } catch {
    return [];
  }
}

export function reminderOwnerId(event: ReminderEvent | null) {
  return Number(event?.reminder_owner_id ?? event?.id);
}

// Obergrenze für mehrere Erinnerungen je Termin - muss mit dem Server-Cap
// (MAX_REMINDERS_PER_ENTITY in server/routes/reminders.js) übereinstimmen.
const MAX_CALENDAR_REMINDERS = 5;

export const REMINDER_OFFSETS = () => [
  { value: '',     label: t('reminders.offsetNone')   },
  { value: '0',    label: t('reminders.offsetAtTime') },
  { value: '15',   label: t('reminders.offset15min')  },
  { value: '60',   label: t('reminders.offset1hour')  },
  { value: '1440', label: t('reminders.offset1day')   },
  { value: '2880', label: t('reminders.offset2days')  },
  { value: '10080', label: t('reminders.offset1week') },
  { value: '20160', label: t('reminders.offset2weeks') },
  { value: 'custom', label: t('reminders.offsetCustom') },
];

/**
 * Der Wert der Auswahl fuer eine Erinnerung, die NACH dem Terminbeginn liegt.
 *
 * `remind_at` ist ein absoluter Zeitpunkt, die Auswahl kennt nur Vorlaeufe.
 * Verschiebt jemand den Beginn eines Termins hinter eine bestehende
 * Erinnerung - per Ziehen im Raster, ueber einen Sync, ueber die API -, liegt
 * die Erinnerung danach, und kein Vorlauf beschreibt sie. Vorher fiel dieser
 * Fall auf „Benutzerdefiniert, 1 Minute" zurueck, und das naechste Speichern
 * rechnete aus dieser Notluege einen neuen Zeitpunkt: die Erinnerung wanderte
 * Tage nach vorn, ohne dass jemand die Zeile angefasst hatte (#1260).
 *
 * Der Zustand bekommt deshalb einen eigenen Namen, wie im Aufgaben-Dialog
 * (`offset_after_due`, #1261). Man waehlt ihn nicht aus, man ist darin.
 */
const REMINDER_AFTER_START = 'after_start';

const REMINDER_PRESET_MINUTES = [0, 15, 60, 1440, 2880, 10080, 20160];

/** Der Zeitpunkt, an dem sich die Erinnerungen dieses Termins ausrichten. */
function reminderAnchorStart(event: ReminderEvent | null) {
  return event?.reminder_anchor_start ?? event?.start_datetime;
}

/**
 * Ein Termin-Start als Zeitpunkt in Millisekunden; ein reines Datum gilt als
 * 09:00.
 *
 * Der Beginn ist Wanduhrzeit der HAUSHALTSZONE, `remind_at` ein Zeitpunkt.
 * `new Date(start)` las die Ziffern in der Zone des Geraets, und auf einem
 * Geraet ausserhalb des Haushalts lag jede Erinnerung um den Zonenabstand
 * daneben (#1522). Dieselbe Lesart wie `reminderAnchorInstantMs()` auf dem
 * Server, damit Dialog und Server denselben Anker haben.
 */
function reminderStartMs(startDatetime: string) {
  return wallTimeToInstantMs(reminderStartValue(startDatetime)) ?? NaN;
}

/** Vorlauf in ganzen Minuten - positiv heisst „vor dem Beginn". */
function reminderLeadMinutes(anchorMs: number, remindAt: string) {
  return Math.round((anchorMs - parseRemindAtAsUtc(remindAt).getTime()) / 60000);
}

/**
 * Die Zeile, die einen Vorlauf von `diffMin` Minuten beschreibt.
 *
 * EIN VORLAUF KANN NEGATIV SEIN, und dann beschreibt ihn kein Preset. Unter
 * einer Minute bleibt es in BEIDE Richtungen bei „Zum Startzeitpunkt" - sonst
 * hinge an ein paar Sekunden Rundung eine Warnung (dieselbe Grenze wie
 * `resolveReminderPreset`). Die Custom-Felder eines Nachlaufs stehen auf dem
 * Vorgabewert einer neuen Zeile, 1 Tag, statt auf der „1 Minute", die frueher
 * aus dem weggeklemmten negativen Wert entstand.
 */
function reminderRowForLead(diffMin: number) {
  if (diffMin < 0) return { offset: REMINDER_AFTER_START, amount: 1, unit: 'days' };
  const preset = REMINDER_PRESET_MINUTES.find((o) => o === diffMin);
  let custom;
  if (diffMin % 10080 === 0 && diffMin >= 10080) custom = { amount: diffMin / 10080, unit: 'weeks' };
  else if (diffMin % 1440 === 0 && diffMin >= 1440) custom = { amount: diffMin / 1440, unit: 'days' };
  else if (diffMin % 60 === 0 && diffMin >= 60) custom = { amount: diffMin / 60, unit: 'hours' };
  else custom = { amount: Math.max(diffMin, 1), unit: 'minutes' };
  return { offset: preset !== undefined ? String(preset) : 'custom', ...custom };
}

export function reminderOffsetFromEvent(event: ReminderEvent | null, reminder: CalendarReminder | null | undefined): string {
  const anchor = reminderAnchorStart(event);
  if (!reminder || !anchor) return '';
  return reminderRowForLead(reminderLeadMinutes(reminderStartMs(anchor), reminder.remind_at)).offset;
}

function customReminderFromEvent(event: ReminderEvent | null, reminder: CalendarReminder | null | undefined) {
  const fallback = { amount: 1, unit: 'days' };
  const anchor = reminderAnchorStart(event);
  if (!reminder || !anchor) return fallback;
  const { amount, unit } = reminderRowForLead(reminderLeadMinutes(reminderStartMs(anchor), reminder.remind_at));
  return { amount, unit };
}

/**
 * Der Zeitpunkt einer Erinnerung als lesbarer Text in der Anzeigezone.
 *
 * Aus einem Date, nicht aus dem String: `remind_at` ist naiv-UTC, und als
 * String gelesen hielte die Formatierung ihn fuer Wanduhrzeit. Und bewusst
 * NICHT ueber `formatDateTime` - das erkennt die Uhrzeit an der Laenge eines
 * Strings, bekommt hier aber ein Date und liess sie deshalb weg. Die
 * Leseansicht nannte so nur den Tag einer Erinnerung, nie die Uhrzeit.
 */
export function reminderWhenText(reminder: CalendarReminder | null | undefined) {
  if (!reminder?.remind_at) return '';
  const at = parseRemindAtAsUtc(reminder.remind_at);
  if (Number.isNaN(at.getTime())) return '';
  return dateTimeText(at);
}

function customReminderMinutes(amount: string | number | undefined, unit: string | undefined) {
  const value = Math.max(parseInt(amount as string, 10) || 1, 1);
  if (unit === 'weeks') return value * 10080;
  if (unit === 'days') return value * 1440;
  if (unit === 'hours') return value * 60;
  return value;
}

function reminderStartValue(startDatetime: string) {
  return startDatetime?.includes('T') ? startDatetime : `${startDatetime}T09:00`;
}

export function canonicalReminderOffsets(rows: ReminderRow[], enabled = true): number[] {
  if (!enabled) return [];
  const offsets: number[] = [];
  for (const row of rows) {
    if (row.offset == null || row.offset === '') continue;
    const offset = row.offset === 'custom'
      ? customReminderMinutes(row.amount, row.unit)
      : Number(row.offset);
    if (!Number.isInteger(offset) || offset < 0 || offsets.includes(offset)) continue;
    offsets.push(offset);
    if (offsets.length === MAX_CALENDAR_REMINDERS) break;
  }
  return offsets;
}

/** Die Erinnerungen, die der Dialog bekommt - eine, mehrere oder keine. */
export function reminderList(reminders: CalendarReminder | CalendarReminder[] | null | undefined): CalendarReminder[] {
  return Array.isArray(reminders) ? reminders : (reminders ? [reminders] : []);
}

/**
 * Die Zeile, mit der eine gespeicherte Erinnerung im Dialog steht.
 *
 * Nur eine Zeile NACH dem Beginn traegt ihren gespeicherten Zeitpunkt mit: sie
 * ist die einzige, deren Zeitpunkt sich aus der Zeile nicht zurueckrechnen
 * laesst. Alle anderen bleiben Vorlaeufe und wandern mit dem Beginn wie bisher.
 */
export function reminderRowFromReminder(event: ReminderEvent | null, reminder: CalendarReminder): ReminderRow {
  const offset = reminderOffsetFromEvent(event, reminder) || '0';
  const row: ReminderRow = { offset, ...customReminderFromEvent(event, reminder) };
  if (offset === REMINDER_AFTER_START) {
    row.storedAt = reminder.remind_at;
    row.when = reminderWhenText(reminder);
  }
  return row;
}

/**
 * Die Zeilen, wie das Formular sie gerade zeigt.
 *
 * `kept` heisst: die Zeile steht noch fuer ihren gespeicherten Zeitpunkt. Das
 * setzt der Renderer bei einer Zeile nach dem Beginn, und nur eine Hand nimmt
 * es wieder weg (siehe wireReminderRows).
 */
export function reminderRowsFromForm(overlay: HTMLElement): { enabled: boolean; rows: ReminderRow[] } {
  const enabled = overlay.querySelector<HTMLInputElement>('#modal-reminder-toggle')?.checked === true;
  const rows = [...(overlay.querySelector<HTMLElement>('#modal-reminder-rows')
    ?.querySelectorAll<HTMLElement>('[data-reminder-row]') ?? [])].map((row): ReminderRow => ({
    offset: row.querySelector<HTMLSelectElement>('.js-reminder-offset')?.value,
    amount: row.querySelector<HTMLInputElement>('.js-reminder-custom-amount')?.value,
    unit: row.querySelector<HTMLSelectElement>('.js-reminder-custom-unit')?.value,
    storedAt: row.dataset?.reminderStoredAt || null,
    kept: row.dataset?.reminderKept !== undefined,
    select: row.querySelector<HTMLSelectElement>('.js-reminder-offset'),
  }));
  return { enabled, rows };
}

/** Reicht diese Zeile ihren gespeicherten Zeitpunkt durch, statt zu rechnen? */
export function keepsStoredInstant(row: ReminderRow): boolean {
  return row.kept === true && Boolean(row.storedAt);
}

function reminderTimesFromOffsets(offsets: number[], anchorStart: string): string[] {
  const startMs = reminderStartMs(anchorStart);
  return offsets.map((offset) =>
    new Date(startMs - offset * 60000).toISOString().slice(0, 19));
}

/**
 * Die Erinnerungen eines Termins, an den Beginn seiner Kopie gehaengt (#1632):
 * derselbe Abstand zum Beginn, damit sie mit dem neuen Tag wandern. Eine
 * Erinnerung NACH dem Beginn faellt weg - das Formular kann nur Vorlaeufe
 * ausdruecken, und ihr Zeitpunkt gehoert dem Original.
 */
export function remindersForCopy(event: ReminderEvent, reminders: CalendarReminder[], copyStart: string): CalendarReminder[] {
  const anchor = reminderAnchorStart(event);
  if (!anchor) return [];
  const anchorMs = reminderStartMs(anchor);
  const leads = reminders.map((r) => reminderLeadMinutes(anchorMs, r.remind_at)).filter((lead) => lead >= 0);
  return reminderTimesFromOffsets(leads, copyStart).map((remind_at) => ({ remind_at }));
}

/**
 * Die Zeitpunkte, die das Speichern ueber `PUT /reminders` schreibt - je Zeile
 * einer, in Formularreihenfolge, ohne Doppelte, hoechstens fuenf.
 *
 * DIE ENTSCHEIDUNG FAELLT JE ZEILE, NICHT JE DIALOG. Eine Zeile, die noch fuer
 * ihren gespeicherten Zeitpunkt steht, RECHNET NICHT: fuer sie gibt es keinen
 * Vorlauf, aus dem sich etwas rechnen liesse, und gerechnet wuerde hier stets
 * das Falsche. Sie reicht den gespeicherten Zeitpunkt durch - auch dann, wenn
 * der Beginn im Dialog verschoben wurde; die Anzeige der Zeile folgt dem neuen
 * Beginn, der Zeitpunkt bleibt. Jede andere Zeile rechnet wie bisher vom Beginn
 * aus. Doppelte fallen am ZEITPUNKT heraus, nicht am Vorlauf: eine
 * durchgereichte Zeile und eine gerechnete koennen denselben treffen.
 *
 * `untouched` nennt den Beginn, an dem die Vorlaeufe gelesen wurden, wenn er
 * nicht der ist, von dem gerechnet wird (eine fremde Serie, deren Vorkommen
 * offen ist): trifft eine Zeile von dort einen gespeicherten Zeitpunkt, hat sie
 * niemand angefasst, und er bleibt. Vom Serienbeginn zu rechnen waere fuer eine
 * NEUE Zeile falsch: er kann Jahre zurueckliegen, und sie wuerde sofort faellig.
 */
export function reminderTimesFromRows(rows: ReminderRow[], anchorStart: string, enabled = true, untouched: { anchorStart: string; storedAts: Array<string | null> } | null = null): string[] {
  if (!enabled) return [];
  const times: string[] = [];
  for (const row of rows) {
    let at: string | null = null;
    if (keepsStoredInstant(row)) {
      at = naiveUtc(row.storedAt!);
    } else {
      const [offset] = canonicalReminderOffsets([row]);
      if (offset === undefined) continue;
      const [kept] = untouched ? reminderTimesFromOffsets([offset], untouched.anchorStart) : [];
      [at] = untouched?.storedAts.includes(kept) ? [kept] : reminderTimesFromOffsets([offset], anchorStart);
    }
    if (!at || times.includes(at)) continue;
    times.push(at);
    if (times.length === MAX_CALENDAR_REMINDERS) break;
  }
  return times;
}

/**
 * Die Vorlaeufe fuer die Vorkommens-Endpunkte („nur dieser", „dieser und alle
 * folgenden") - oder null, wenn eine Zeile keinen Vorlauf HAT.
 *
 * Diese Endpunkte nehmen nur Vorlaeufe ab 0 an und rechnen sie serverseitig
 * gegen den Beginn des Vorkommens. Eine Zeile nach dem Beginn hat keinen, und
 * ihn als „1 Minute vorher" zu schicken, waere derselbe Fehler auf einem
 * anderen Weg. Das null entscheidet der Aufrufer (saveEvent).
 *
 * Es zaehlt dieselbe Frage wie in reminderTimesFromRows: reicht die Zeile noch
 * durch? Nicht, was sie anzeigt - nach einer Verschiebung des Beginns zeigt
 * sie den Vorlauf, der nun gilt, und der gegen den NEUEN Beginn des Vorkommens
 * gerechnet verschoebe den gespeicherten Zeitpunkt.
 */
export function occurrenceReminderOffsets(rows: ReminderRow[], enabled = true): number[] | null {
  if (!enabled) return [];
  if (rows.some(keepsStoredInstant)) return null;
  return canonicalReminderOffsets(rows, true);
}

/**
 * Steht der Erinnerungs-Abschnitt noch so da, wie er geoeffnet wurde?
 *
 * Verglichen wird, was gespeichert wuerde, nicht was angezeigt wird: eine
 * Zeile nach dem Beginn zaehlt als unveraendert, solange sie ihren Zeitpunkt
 * noch durchreicht, jede andere, solange ihr Vorlauf derselbe ist.
 */
export function reminderRowsUnchanged({ enabled, rows }: { enabled: boolean; rows: ReminderRow[] }, loadedRows: ReminderRow[]) {
  if (enabled !== loadedRows.length > 0) return false;
  if (!enabled) return true;
  if (rows.length !== loadedRows.length) return false;
  return rows.every((row, i) => {
    const before = loadedRows[i];
    if (before.storedAt) return keepsStoredInstant(row) && row.storedAt === before.storedAt;
    if (keepsStoredInstant(row)) return false;
    return canonicalReminderOffsets([row])[0] === canonicalReminderOffsets([before])[0];
  });
}

/**
 * Der Beginn, den das Formular gerade traegt - dieselbe Zusammensetzung, mit
 * der saveEvent ihn speichert. Leer, solange er nicht vollstaendig ist.
 */
export function eventStartFromForm(root: HTMLElement) {
  if (root.querySelector<HTMLInputElement>('#modal-allday')?.checked) {
    return readDateInput(root, '#modal-allday-start') || readDateInput(root, '#modal-start-date');
  }
  const sd = readDateInput(root, '#modal-start-date');
  const st = parseTimeInput(root.querySelector<HTMLInputElement>('#modal-start-time')?.value || '');
  return st ? `${sd}T${st}` : sd;
}

/** Das Ende, das das Formular gerade traegt - Gegenstueck zu eventStartFromForm. */
export function eventEndFromForm(root: HTMLElement) {
  if (root.querySelector<HTMLInputElement>('#modal-allday')?.checked) {
    return readDateInput(root, '#modal-allday-end') || readDateInput(root, '#modal-end-date') || null;
  }
  const ed = readDateInput(root, '#modal-end-date');
  const et = parseTimeInput(root.querySelector<HTMLInputElement>('#modal-end-time')?.value || '');
  return ed ? (et ? `${ed}T${et}` : ed) : null;
}

/**
 * Beginn, Ende und „ganztaegig", wie das Formular sie beim Oeffnen zeigte
 * (#1958). Gegen diesen Stand prueft das Speichern, ob jemand die Zeit
 * angefasst hat - siehe eventTimesUntouched().
 */
export const eventTimeBaselines = new WeakMap<HTMLElement, ReturnType<typeof eventTimesFromForm>>();

export function eventTimesFromForm(root: HTMLElement) {
  return {
    allDay: !!root.querySelector<HTMLInputElement>('#modal-allday')?.checked,
    start: eventStartFromForm(root),
    end: eventEndFromForm(root),
  };
}

/**
 * Zeigt das Formular noch dieselbe Zeit wie beim Oeffnen? (#1958)
 *
 * Gefragt wird nach den ZUSAMMENGESETZTEN Werten, nicht nach den einzelnen
 * Feldern: die Datums- und Zeitfelder sind `<yuvomi-datepicker>`-Hosts, die
 * der Feld-Ausgangsstand von #1284 (`input, select, textarea`) gar nicht
 * sieht. Ohne Ausgangsstand gilt die Zeit als angefasst - im Zweifel geht sie
 * mit, wie vor #1958.
 */
export function eventTimesUntouched(root: HTMLElement) {
  const before = eventTimeBaselines.get(root);
  if (!before) return false;
  const now = eventTimesFromForm(root);
  return now.allDay === before.allDay && now.start === before.start && now.end === before.end;
}

/**
 * Wie eine Zeile nach dem Beginn heissen muss, wenn der Beginn im Dialog
 * verschoben wurde.
 *
 * „Nach dem Beginn" ist keine Eigenschaft der Erinnerung, sondern das
 * VERHAELTNIS zweier Zeitpunkte. Der gespeicherte Zeitpunkt bleibt, der Beginn
 * wandert - also wird die Zeile gegen den NEUEN Beginn neu bewertet. Liegt sie
 * jetzt davor, zeigt sie den Vorlauf, der nun gilt; sonst bleibt sie beim
 * Zustand nach dem Beginn.
 *
 * Der neue Anker ist der alte plus die Verschiebung im Formular, nicht das
 * Formular selbst: bei einem Serientermin richten sich die Erinnerungen am
 * Beginn der Serie aus (`reminder_anchor_start`), nicht an dem des Vorkommens,
 * das gerade offen ist.
 *
 * @returns {{offset: string, amount: number, unit: string}|null} null, solange
 *          der Beginn nicht lesbar ist (halb getippt) oder etwas fehlt
 */
export function afterStartResolution(storedAt: string | null | undefined, { anchorStart, openedAt, currentStart }: { anchorStart?: string | null; openedAt?: string | null; currentStart?: string | null } = {}) {
  if (!storedAt || !anchorStart || !openedAt || !currentStart) return null;
  const anchorMs = reminderStartMs(anchorStart) + (reminderStartMs(currentStart) - reminderStartMs(openedAt));
  const remindMs = parseRemindAtAsUtc(storedAt).getTime();
  if (!Number.isFinite(anchorMs) || !Number.isFinite(remindMs)) return null;
  return reminderRowForLead(reminderLeadMinutes(anchorMs, storedAt));
}

/**
 * Rendert eine einzelne Erinnerungs-Zeile (Offset-Select + Custom-Felder +
 * Entfernen-Button). Ohne Argument entsteht eine leere Standardzeile (#436).
 *
 * Eine Zeile nach dem Beginn bekommt dazu den Eintrag, der ihren Zustand
 * nennt, einen Warnton mit dem tatsaechlichen Zeitpunkt und den gespeicherten
 * Zeitpunkt als Attribut. Der Eintrag bleibt im DOM, auch wenn jemand die
 * Zeile umstellt - die Wahl ist innerhalb des Dialogs umkehrbar.
 */
function reminderRowHtml({ offset = '0', amount = 1, unit = 'days', storedAt = null, when = '' }: { offset?: string; amount?: string | number; unit?: string; storedAt?: string | null; when?: string } = {}) {
  const isCustom = offset === 'custom';
  const afterStart = offset === REMINDER_AFTER_START && Boolean(storedAt);
  const keptAttrs = afterStart
    ? ` data-reminder-stored-at="${esc(storedAt)}" data-reminder-kept="true"`
    : '';
  return `
    <div class="reminder-row" data-reminder-row${keptAttrs}>
      <div class="reminder-row__main">
        <select class="form-input js-reminder-offset" aria-label="${esc(t('reminders.offsetLabel'))}">
          ${afterStart ? `<option value="${REMINDER_AFTER_START}" selected>${esc(t('reminders.offsetAfterStart'))}</option>` : ''}
          ${REMINDER_OFFSETS().filter((o) => o.value !== '').map((o) =>
            `<option value="${o.value}" ${offset === o.value ? 'selected' : ''}>${esc(o.label)}</option>`
          ).join('')}
        </select>
        <button type="button" class="btn btn--ghost btn--icon js-reminder-remove" aria-label="${esc(t('reminders.removeReminder'))}">
          <i data-lucide="x" class="icon-md" aria-hidden="true"></i>
        </button>
      </div>
      ${afterStart ? `<p class="form-hint field-hint--warn js-reminder-after-start-hint" role="status"><i data-lucide="alert-triangle" aria-hidden="true"></i><span>${t('reminders.afterStartHint', { when: esc(when) })}</span></p>` : ''}
      <div class="modal-grid modal-grid--2 reminder-custom js-reminder-custom" ${isCustom ? '' : 'hidden'}>
        <div class="form-group">
          <label class="form-label">${t('reminders.customAmountLabel')}</label>
          <input class="form-input js-reminder-custom-amount" type="number" min="1" max="999" value="${amount}">
        </div>
        <div class="form-group">
          <label class="form-label">${t('reminders.customUnitLabel')}</label>
          <select class="form-input js-reminder-custom-unit">
            <option value="minutes" ${unit === 'minutes' ? 'selected' : ''}>${t('reminders.customMinutes')}</option>
            <option value="hours" ${unit === 'hours' ? 'selected' : ''}>${t('reminders.customHours')}</option>
            <option value="days" ${unit === 'days' ? 'selected' : ''}>${t('reminders.customDays')}</option>
            <option value="weeks" ${unit === 'weeks' ? 'selected' : ''}>${t('reminders.customWeeks')}</option>
          </select>
        </div>
      </div>
    </div>`;
}

export function renderCalendarReminderSection(reminders: CalendarReminder | CalendarReminder[] | null | undefined = [], event: ReminderEvent | null = null, defaultOffsets: number[] = []): string {
  const list = reminderList(reminders);
  let rows = list.map((rem) => reminderRowFromReminder(event, rem));
  // Neue Termine ohne bestehende Erinnerung: Standard-Erinnerungen vorbelegen (#497).
  // Die Default-Offsets decken sich mit den Preset-Werten des Offset-Selects.
  if (rows.length === 0 && Array.isArray(defaultOffsets) && defaultOffsets.length) {
    rows = defaultOffsets.map((min) => ({ offset: String(min), amount: 1, unit: 'days' }));
  }
  const enabled = rows.length > 0;
  const rowsHtml = (enabled ? rows : [{ offset: '0', amount: 1, unit: 'days' }])
    .map((r) => reminderRowHtml(r)).join('');
  /* NUR WER DEN TERMIN ANGELEGT HAT, TEILT SEINE ERINNERUNG (#921) - und nur
   * der bekommt den Hinweis. Fuer alle anderen waere er unwahr: wer sich an
   * einem fremden Termin einen Merker setzt, setzt ihn fuer sich, damit nicht
   * der halbe Haushalt eine Meldung bekommt, weil ein Einzelner sich etwas
   * notiert hat. Ein neuer Termin gehoert dem, der ihn gerade anlegt. */
  const sharesReminder = !event || event.created_by === state.currentUserId;
  // Der Schalter spricht wie „Ganztägig" ueber ihm, nicht wie eine
  // Abschnittsueberschrift: seit der Critique 2026-09-24 ist die Erinnerung
  // ein Feld in der Reihe des Termin-Dialogs, kein eigener Abschnitt mehr
  // (seit R23 dieselbe Schalterzeile wie alle Dialoge, formSwitchRowHtml).
  return `
    <div class="reminder-section">
      <div class="reminder-section__header">
        ${formSwitchRowHtml({ label: t('reminders.enableLabel'), checked: enabled, attrs: { id: 'modal-reminder-toggle' } })}
      </div>
      <div id="modal-reminder-fields" class="reminder-fields" ${enabled ? '' : 'style="display:none"'}>
        <div class="reminder-rows" id="modal-reminder-rows">
          ${rowsHtml}
        </div>
        <button type="button" class="btn btn--secondary btn--sm" id="modal-reminder-add">
          <i data-lucide="plus" class="icon-sm" aria-hidden="true"></i>
          ${t('reminders.addReminder')}
        </button>
        ${sharesReminder ? `<p class="form-hint">${t('reminders.sharedWithAssignees')}</p>` : ''}
      </div>
    </div>`;
}

/**
 * Haelt jede Zeile nach dem Beginn an ihrem ZUSTAND, nicht am Ladezeitpunkt.
 *
 * Zwei Wege fuehren hierher: wer die Auswahl einer Zeile umstellt, soll den
 * Warnton nicht mehr sehen (wer zurueckgeht, wieder); und wer den Beginn
 * verschiebt, aendert das Verhaeltnis, aus dem der Zustand ueberhaupt
 * entsteht. Beide enden in derselben Regel, damit sie nicht auseinanderlaufen.
 *
 * Umgestellt wird nur eine Zeile, die noch fuer ihren Zeitpunkt steht - wer
 * selbst einen Vorlauf gewaehlt hat, hat entschieden. Der Eintrag „Nach dem
 * Terminbeginn" ist nur waehlbar, solange er stimmt.
 */
function syncReminderAfterStart(panel: HTMLElement, { anchorStart = null, openedAt = '' }: { anchorStart?: string | null; openedAt?: string } = {}) {
  const rows = panel.querySelector<HTMLElement>('#modal-reminder-rows')?.querySelectorAll<HTMLElement>('[data-reminder-row]') ?? [];
  const currentStart = eventStartFromForm(panel);
  for (const row of rows) {
    const storedAt = row.dataset?.reminderStoredAt;
    const select = row.querySelector<HTMLSelectElement>('.js-reminder-offset');
    if (!storedAt || !select) continue;
    const next = afterStartResolution(storedAt, { anchorStart, openedAt, currentStart });
    if (next) {
      const applies = next.offset === REMINDER_AFTER_START;
      const kept = row.dataset.reminderKept !== undefined;
      // Nur schreiben, was die Auswahl auch fuehrt - sonst setzte der Browser
      // sie stillschweigend auf den ersten Eintrag.
      if (kept && [...select.options].some((o) => o.value === next.offset)) {
        select.value = next.offset;
        const amount = row.querySelector<HTMLInputElement>('.js-reminder-custom-amount');
        const unit   = row.querySelector<HTMLSelectElement>('.js-reminder-custom-unit');
        const custom = row.querySelector<HTMLElement>('.js-reminder-custom');
        if (amount) amount.value = String(next.amount);
        if (unit) unit.value = next.unit;
        // Ein programmatisch gesetzter Wert loest KEIN `change` aus, der
        // Listener in wireReminderRows blendet die Felder also nicht ein.
        if (custom) custom.hidden = next.offset !== 'custom';
      }
      const option = [...select.options].find((o) => o.value === REMINDER_AFTER_START);
      if (option) { option.disabled = !applies; option.hidden = !applies; }
    }
    const hint = row.querySelector<HTMLElement>('.js-reminder-after-start-hint');
    if (hint) hint.hidden = select.value !== REMINDER_AFTER_START;
  }
}

/**
 * Verdrahtet die Mehrfach-Erinnerungs-Liste im Event-Modal (#436):
 * Toggle, „Hinzufügen"/„Entfernen" und die Custom-Feld-Umschaltung je Zeile.
 *
 * Dazu die Zeilen nach dem Beginn (#1260): welche Hand eine Zeile anfasst,
 * nimmt ihr das Durchreichen weg, und eine Verschiebung des Beginns bewertet
 * sie neu.
 */
export function wireReminderRows(panel: HTMLElement, { event = null }: { event?: ReminderEvent | null } = {}) {
  const toggle = panel.querySelector<HTMLInputElement>('#modal-reminder-toggle');
  const fields = panel.querySelector<HTMLElement>('#modal-reminder-fields');
  const rowsEl = panel.querySelector<HTMLElement>('#modal-reminder-rows');
  const addBtn = panel.querySelector<HTMLButtonElement>('#modal-reminder-add');
  if (!rowsEl) return;

  const rowCount = () => rowsEl.querySelectorAll('[data-reminder-row]').length;
  const syncAddState = () => {
    if (addBtn) addBtn.disabled = rowCount() >= MAX_CALENDAR_REMINDERS;
  };

  const appendRow = () => {
    rowsEl.insertAdjacentHTML('beforeend', reminderRowHtml());
    const newRow = rowsEl.lastElementChild;
    if (window.lucide && newRow) lucide.createIcons({ el: newRow });
    syncAddState();
  };

  // Der Beginn, MIT DEM der Dialog aufging, und der Anker der Erinnerungen -
  // aus beiden rechnet die Neubewertung den Anker nach einer Verschiebung.
  const afterStartContext = { anchorStart: reminderAnchorStart(event) ?? null, openedAt: eventStartFromForm(panel) };
  const syncAfterStart = () => syncReminderAfterStart(panel, afterStartContext);

  // Custom-Felder je Zeile ein-/ausblenden.
  rowsEl.addEventListener('change', (e) => {
    const sel = (e.target as Element).closest<HTMLSelectElement>('.js-reminder-offset');
    if (!sel) return;
    const row = sel.closest<HTMLElement>('[data-reminder-row]');
    const custom = row?.querySelector<HTMLElement>('.js-reminder-custom');
    if (custom) custom.hidden = sel.value !== 'custom';
    // WER DIE ZEILE SELBST UMSTELLT, ENTSCHEIDET. Ein Vorlauf rechnet ab jetzt
    // wie jede andere Zeile; wer zurueck auf „Nach dem Terminbeginn" geht,
    // bekommt den gespeicherten Zeitpunkt wieder.
    if (row?.dataset.reminderStoredAt) {
      if (sel.value === REMINDER_AFTER_START) row.dataset.reminderKept = 'true';
      else delete row.dataset.reminderKept;
    }
    syncAfterStart();
  });

  // Ein neuer Betrag oder eine neue Einheit ist ebenfalls eine Hand an der
  // Zeile - auch nach einer Neubewertung, die sie auf „Benutzerdefiniert"
  // gestellt hat. `input` mit, damit ein Tippen direkt vor „Speichern" zaehlt.
  const releaseKept = (e: Event) => {
    const lead = (e.target as Element).closest('.js-reminder-custom-amount') ?? (e.target as Element).closest('.js-reminder-custom-unit');
    const row = lead?.closest<HTMLElement>('[data-reminder-row]');
    if (row?.dataset.reminderKept !== undefined) delete row.dataset.reminderKept;
  };
  rowsEl.addEventListener('change', releaseKept);
  rowsEl.addEventListener('input', releaseKept);

  // Zeile entfernen.
  rowsEl.addEventListener('click', (e) => {
    const rm = (e.target as Element).closest('.js-reminder-remove');
    if (!rm) return;
    rm.closest('[data-reminder-row]')?.remove();
    syncAddState();
  });

  addBtn?.addEventListener('click', () => {
    if (rowCount() >= MAX_CALENDAR_REMINDERS) return;
    appendRow();
  });

  toggle?.addEventListener('change', () => {
    const on = toggle!.checked;
    if (fields) fields.style.display = on ? '' : 'none';
    if (on && rowCount() === 0) appendRow();
  });

  // Der Beginn aendert das Verhaeltnis, aus dem „nach dem Beginn" entsteht.
  // `change` wie `input`, sonst haengt die Anzeige je nach Bedienweg
  // (Kalenderblatt vs. Tastatur) hinterher; dazu der Ganztags-Schalter, der
  // das Feld wechselt, aus dem der Beginn gelesen wird.
  for (const sel of ['#modal-start-date', '#modal-start-time', '#modal-allday-start']) {
    const field = panel.querySelector<HTMLElement>(sel);
    field?.addEventListener('change', syncAfterStart);
    field?.addEventListener('input', syncAfterStart);
  }
  panel.querySelector<HTMLInputElement>('#modal-allday')?.addEventListener('change', syncAfterStart);

  syncAddState();
}
