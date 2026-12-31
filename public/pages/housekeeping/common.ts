/**
 * Month and zone of the page, the formatters every part uses, and the task area list.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { t, getLocale, getNumberFormat } from '/i18n.js';
import { dateText, timeSpanText } from '/utils/date-format.ts';
import { html } from 'lit-html';
import { draw, namedImage } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { initials } from '/utils/initials.ts';
import { repeat } from 'lit-html/directives/repeat.js';
import { canSeeHousekeepingAmounts } from '/permissions.ts';
import { todayKey } from '/shared/date.ts';
import { displayTimeZone } from '/shared/timezone.ts';
import { state } from './state.ts';
import type { HousekeepingVisit, HousekeepingWorker, TaskTemplate } from './types.ts';

// "2026-07" ist ein API-Schlüssel, kein Anzeigetext: Leser bekommen den
// lokalisierten Monatsnamen (Audit A2-23).
export function formatMonthLabel(ym: string, opts: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric' }) {
  if (!/^\d{4}-\d{2}$/.test(String(ym || ''))) return String(ym || '');
  return new Intl.DateTimeFormat(getLocale(), { calendar: 'gregory', ...opts }).format(new Date(`${ym}-01T00:00:00`));
}

/**
 * Die Zone, in der diese Seite "heute" liest: die des Haushalts, ohne
 * Einstellung die des Browsers - dieselbe, aus der `todayKey()` den Tag nimmt.
 * Der Server rechnet darin den Tag und seine Grenzen; ist eine Haushaltszone
 * eingestellt, nimmt er ohnehin seine (#1556). Tag und Offset des Geraets
 * gingen hier vorher mit und legten den Check-in auf Reisen auf den Tag des
 * Geraets.
 */
export function dayTimeZone() {
  return displayTimeZone() || Intl.DateTimeFormat().resolvedOptions().timeZone || '';
}

export function localDayParams() {
  return new URLSearchParams({ timezone: dayTimeZone() });
}

/**
 * Sieht dieser Nutzer Loehne, Zahlungen und Betraege (R20)? Ohne das Recht
 * schickt der Server die Felder als `null` (server/routes/housekeeping/,
 * `housekeeping_view_amounts`). Die Seite fragt BEIDES: das Recht aus
 * /auth/me und die Antwort selbst - eine `null` darf nie als „0,00 €" stehen.
 */
export function amountsHidden(value: unknown) {
  return !canSeeHousekeepingAmounts() || value === null;
}

/** Von-bis eines Besuchs - die Auskunft, die ohne Betraege bleibt. */
export function visitTimeText(visit: HousekeepingVisit) {
  if (!visit?.check_in) return '';
  // "08:30 - 15:53" wie jede Spanne der App (R23, D11), nicht "08:30-15:53".
  return timeSpanText(visit.check_in, visit.check_out, { suffix: false });
}

export function money(value: number | null | undefined) {
  return getNumberFormat({ style: 'currency', currency: state.currency }).format(Number(value || 0));
}

/**
 * Der Betrag ueber einer Diagrammsaeule: immer ganz, kaufmaennisch gerundet
 * (R20, Re-Critique 2026-10-17 a5 P2-5; seit der Folge zu #2772 auch fuer
 * krumme Summen). "380,00 €" lief bei 390px in seiner Spalte ueber die Kante;
 * nach #2772 misst eine Spalte bei 320px Fenster nur 34px, und "1.234,50 €"
 * (59px) stand selbst bei 390px ueber der Nachbarin. Die Beschriftung ist
 * eine Ablesehilfe fuer die Saeule, nicht die Buchung: der genaue Betrag
 * steht im Namen der Spalte und im Titel der Spur (beide aus money()), in
 * "Offene Zahlungen", in den Besuchen und im Bericht.
 */
export function chartMoney(value: number) {
  return getNumberFormat({
    style: 'currency', currency: state.currency, minimumFractionDigits: 0, maximumFractionDigits: 0,
  }).format(Number(value || 0));
}

export function urgencyLabel(status: string | null | undefined) {
  if (status === 'overdue') return t('housekeeping.overdue');
  if (status === 'today') return t('housekeeping.dueToday');
  return t('housekeeping.ok');
}

export function scheduleLabel(value: string | null | undefined) {
  const map: Record<string, string> = {
    daily: t('housekeeping.scheduleDaily'),
    twice_monthly: t('housekeeping.scheduleTwiceMonthly'),
    monthly: t('housekeeping.scheduleMonthly'),
  };
  return map[String(value)] || map.monthly;
}

export function templateLabel(template: TaskTemplate | null | undefined, field: string): string {
  if (!template?.key) return (template?.[field] as string | undefined) || '';
  const key = `housekeeping.taskTemplateData.${template.key}.${field}`;
  const translated = t(key);
  return translated === key ? (template[field] as string) : translated;
}

export function visitTextPayload(worker: HousekeepingWorker | null | undefined, dateValue: string | null | undefined, dailyRate: number | null | undefined, extras: number | null | undefined) {
  const visitDate = dateValue || todayKey();
  const total = Number(dailyRate || 0) + Number(extras || 0);
  const name = worker?.display_name || t('housekeeping.unnamedWorker');
  return {
    event_title: t('housekeeping.calendarVisitTitle', { name }),
    payment_title: t('housekeeping.paymentTaskTitle', { name }),
    payment_description: t('housekeeping.paymentTaskDescription', {
      date: dateText(visitDate),
      amount: money(total),
    }),
  };
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error(t('documents.fileReadError')));
    reader.readAsDataURL(file);
  });
}

/**
 * Der Anlegedialog des Aufgaben-Tabs, hinter dem FAB (mobil) bzw. der
 * Kopf-Pille (Desktop).
 *
 * VORHER standen Vorlagen-Karussell und Formular dauerhaft VOR der Liste: mobil
 * lag die erste Aufgabe bei y=758 von 844, also unter dem Falz - Anlegen (selten)
 * verdraengte Abhaken (haeufig) (Critique 2026-09-26, A3 P1-1). Jetzt ist die
 * Liste der Tab, und das Anlegen ein Dialog: oben die Vorlagen als
 * Schnellauswahl - ein Tipp legt die Aufgabe an, wie vorher im Karussell -,
 * darunter das eigene Formular.
 *
 * Beide Wege legen nur an; bei `housekeeping: read` oeffnet der Dialog gar
 * nicht (der FAB ist dann ohnehin weg, und der `n`-Kurzbefehl fragt dasselbe).
 */
/**
 * DER BEREICH IST EINE AUSWAHL MIT FREITEXT (Critique R24, G2-Haushaltshilfe-P3-1).
 * Ein reines Textfeld legte bei jedem Tippfehler einen neuen Bereich an
 * ("Kueche" neben "Kuche"). Die Liste nennt die Bereiche, die es schon gibt -
 * aus den Arbeiten und den Vorlagen, ohne Dubletten in Gross/klein -, und
 * laesst einen neuen trotzdem zu (`<datalist>`: Vorschlag, kein Zwang).
 */
export const AREA_LIST_ID = 'housekeeping-area-options';

export function knownAreas() {
  const seen = new Map();
  const add = (raw: unknown) => {
    const area = String(raw ?? '').trim();
    if (area && !seen.has(area.toLocaleLowerCase())) seen.set(area.toLocaleLowerCase(), area);
  };
  state.tasks.forEach((task) => add(task.area));
  state.templates.forEach((template) => add(templateLabel(template, 'area')));
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export function areaDatalist() {
  return html`<datalist id="${AREA_LIST_ID}">${repeat(knownAreas(), (area) => area, (area) => html`<option value="${area}"></option>`)}</datalist>`;
}

/**
 * Der Aufgaben-Tab ist die LISTE, sonst nichts: Anlegen sitzt hinter dem FAB
 * (openTaskCreateModal()). Der Leerzustand bietet denselben Weg an.
 */
export const TASK_ROW = '.swipe-row[data-swipe-id]';

export function currentMonthKey() {
  return state.currentMonth || todayKey().slice(0, 7);
}

export function shiftMonth(ym: string, dir: number) {
  const [year, monthIndex] = ym.split('-').map(Number);
  const d = new Date(year, monthIndex - 1 + dir, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** The body of a dialog drawn by lit-html: `openModal({ mount: dialogBody(markup) })`. */
export function dialogBody(markup: Markup) {
  return (body: HTMLElement) => draw(body, markup);
}

/** The face of a person: the uploaded picture named after them, else the initials. */
export function avatarFace(picture: string | null | undefined, name: string, fallback = name): Markup | string {
  return picture ? html`${namedImage(picture, name)}` : initials(fallback);
}
