/**
 * The reports tab with its month stepper and the place of its period control.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { api } from '/api.js';
import { t, formatDayMonth } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { periodStepperHtml, syncPeriodReset, swapPeriod, periodArrowKeys, wirePeriodArrowKeys } from '/utils/period-stepper.js';
import { metricGlanceHtml } from '/utils/metric-glance.js';
import { renderPageColumns } from '/utils/page-layout.js';
import { housekeepingState, state, housekeepingHooks } from '../state.ts';
import { formatMonthLabel, currentMonthKey, shiftMonth, amountsHidden, money } from '../common.ts';
import { reportVisitsPath, applyVisitReport, reportLoadError, loadData } from '../data.ts';
import { visitRowHtml, wireVisitRows } from './visit-row.ts';
import type { HousekeepingVisit, VisitTotals } from '../types.ts';

/* Monats-Stepper des Berichte-Tabs (#1137) in der Grammatik, die Budget
 * vorgibt und #1164 fuer Kalender und Mahlzeiten uebernimmt: Pfeil, Monat,
 * Pfeil, dahinter der Reset, und der Reset ist im laufenden Monat verborgen.
 * Die Pfeile beschreiben sich ueber den Monat, damit ein Screenreader nach dem
 * Schritt auch sagt, wo er gelandet ist.
 *
 * UEBER DEM INHALT, NICHT IN DER KARTE (Critique 2026-09-26, A3 P2-4) - und
 * seit R17 UNTER DEN REITERN statt im Kopf: dort schob er die Reiterleiste
 * mobil um eine Zeile nach unten. Er steht in der Zeile zwischen Kopf und
 * Inhalt (#housekeeping-period, Begruendung in renderShell()).
 *
 * VERBORGEN PER `.is-current` + `inert`, NICHT PER `hidden` - dieselbe Regel
 * wie Budget und Kalender (#1200): `hidden` nahm den Reset aus dem Fluss, das
 * Label wuchs in den freien Platz, und der Weiter-Pfeil ruckte um die
 * Knopfbreite, sobald man den laufenden Monat verliess. */
export function reportMonthNavHtml(shownMonth: string, isCurrentMonth: boolean) {
  // Markup und Reihenfolge kommen aus dem EINEN Baustein (utils/period-stepper.js).
  const keys = periodArrowKeys();
  return periodStepperHtml({
    prev: { id: 'housekeeping-report-prev', label: t('housekeeping.prevMonth'), keys: keys.prev, attrs: { 'aria-describedby': 'housekeeping-report-month' } },
    value: { id: 'housekeeping-report-month', className: `housekeeping-month-nav__label${isCurrentMonth ? '' : ' period-stepper__value--away'}`, text: formatMonthLabel(shownMonth) },
    next: { id: 'housekeeping-report-next', label: t('housekeeping.nextMonth'), keys: keys.next, attrs: { 'aria-describedby': 'housekeeping-report-month' } },
    reset: { id: 'housekeeping-report-current', className: 'housekeeping-month-nav__current', label: t('housekeeping.currentMonth'), current: isCurrentMonth },
  });
}

/* Ab dieser Breite steht der Zeitraum in der Titelzeile: dieselbe Schwelle,
 * ab der die Kopf-Pille andockt (dockFabIntoToolbar in router.js) und der
 * Aktions-Slot die Titelzeile auf einer Hoehe haelt (housekeeping.css). */
export const REPORT_PERIOD_HEAD_QUERY = '(min-width: 1024px)';

/**
 * Haengt den Zeitraum-Slot an seinen Platz: `inHead` = Center-Slot der
 * Titelzeile (vor den Aktionen), sonst die Zeile zwischen Kopf und Inhalt.
 * Der Knoten wandert samt Stepper und Zuhoerern; steht er schon richtig,
 * passiert nichts (ein erneutes Einhaengen naehme dem Pfeil den Fokus).
 */
export function placeReportPeriod(page: Element | null | undefined, inHead: boolean) {
  const slot = page?.querySelector?.<HTMLElement>('#housekeeping-period');
  const head = page?.querySelector?.<HTMLElement>('.housekeeping-toolbar');
  if (!slot || !head) return;
  const actions = head.querySelector('.page-toolbar__actions');
  if (inHead && actions) {
    if (slot.parentNode !== head) head.insertBefore(slot, actions);
    slot.classList.add('page-toolbar__center');
  } else {
    if (slot.parentNode === head) head.after(slot);
    slot.classList.remove('page-toolbar__center');
  }
}

/* Die Seite entsteht bei jedem Aufruf neu: der alte Zuhoerer faellt, bevor der
 * neue haengt, sonst verschoebe jede fruehere Seite ihren abgehaengten Slot. */
export function watchReportPeriodPlace(page: Element) {
  if (housekeepingState.reportPeriodMedia && housekeepingState.reportPeriodMediaHandler) {
    housekeepingState.reportPeriodMedia.removeEventListener('change', housekeepingState.reportPeriodMediaHandler);
  }
  housekeepingState.reportPeriodMedia = typeof window.matchMedia === 'function' ? window.matchMedia(REPORT_PERIOD_HEAD_QUERY) : null;
  housekeepingState.reportPeriodMediaHandler = null;
  if (!housekeepingState.reportPeriodMedia) return;
  housekeepingState.reportPeriodMediaHandler = (event) => placeReportPeriod(page, event.matches);
  housekeepingState.reportPeriodMedia.addEventListener('change', housekeepingState.reportPeriodMediaHandler);
  placeReportPeriod(page, housekeepingState.reportPeriodMedia.matches);
}

/** Der Zeitraum-Slot (Titelzeile oder Zeile unter den Reitern) der Seite, zu der `content` gehoert. */
function reportPeriodSlot(content: HTMLElement | null | undefined) {
  return content?.closest?.('.housekeeping-page')?.querySelector<HTMLElement>('#housekeeping-period') ?? null;
}

/**
 * Stellt die Zeitraum-Zeile auf den Tab ein: im Berichte-Tab der Stepper
 * des angezeigten Monats, sonst ein leerer, verborgener Slot.
 *
 * Steht der Stepper schon, werden nur Label und Reset nachgezogen, nicht die
 * Knoepfe neu gebaut: sonst verloere der Pfeil, auf dem jemand gerade den Monat
 * schaltet, nach jedem Schritt den Fokus.
 */
export function syncReportPeriod(content: HTMLElement) {
  const slot = reportPeriodSlot(content);
  if (!slot) return null;
  if (state.tab !== 'reports') {
    slot.replaceChildren();
    slot.hidden = true;
    return slot;
  }
  const shownMonth = state.visitReport?.month || currentMonthKey();
  const isCurrentMonth = shownMonth === currentMonthKey();
  const label = slot.querySelector<HTMLElement>('#housekeeping-report-month');
  const reset = slot.querySelector<HTMLElement>('#housekeeping-report-current');
  if (label && reset) {
    label.textContent = formatMonthLabel(shownMonth);
    // Verbergen, Fokus-Uebergabe und `inert`: die eine Regel in period-stepper.js.
    syncPeriodReset(slot, { reset: '#housekeeping-report-current', isCurrent: isCurrentMonth, prev: '#housekeeping-report-prev', next: '#housekeeping-report-next' });
  } else {
    slot.replaceChildren();
    slot.insertAdjacentHTML('beforeend', reportMonthNavHtml(shownMonth, isCurrentMonth));
    slot.querySelector('#housekeeping-report-prev')?.addEventListener('click', () => stepReportMonth(content, -1));
    slot.querySelector('#housekeeping-report-next')?.addEventListener('click', () => stepReportMonth(content, 1));
    slot.querySelector('#housekeeping-report-current')?.addEventListener('click', () => (
      showReportMonth(content, currentMonthKey(), 'housekeeping-report-current')
    ));
    // Links/Rechts blaettern am Stepper (utils/period-stepper.js, Critique R21).
    wirePeriodArrowKeys(slot);
    if (window.lucide) window.lucide.createIcons({ el: slot });
  }
  slot.hidden = false;
  return slot;
}

/* Der gewaehlte Monat ist SEITENZUSTAND (#1137): loadData() liest ihn bei
 * jedem Neuladen. Gesetzt wird er vor dem Abruf, damit zwei schnelle Schritte
 * zwei Monate weit gehen; eine Antwort, die ein spaeterer Klick schon
 * ueberholt hat, wird verworfen, und ein Fehler stellt den Monat zurueck. */
export async function showReportMonth(content: HTMLElement | null | undefined, monthValue: string, focusId: string | null = null) {
  // Richtung gegen den Monat, den der Bericht gerade ZEIGT ('YYYY-MM' als Text):
  // der neue Monat kommt von der Seite, zu der man blaettert (swapPeriod).
  const shownBefore = state.visitReport?.month || currentMonthKey();
  const towards = monthValue === shownBefore ? 0 : (monthValue < shownBefore ? -1 : 1);
  state.reportMonth = monthValue === currentMonthKey() ? null : monthValue;
  const request = ++housekeepingState.reportMonthRequest;
  const seq = ++housekeepingState.reportFetchSeq;
  housekeepingState.reportStepInFlight = seq;
  try {
    const res = await api.get(reportVisitsPath(monthValue));
    if (request !== housekeepingState.reportMonthRequest) return;
    housekeepingState.reportStepInFlight = 0;
    // Ein Neuladen, das NACH diesem Schritt gestartet ist, hat denselben Monat
    // schon frischer angewandt: dann bleibt dessen Stand, gerendert wird trotzdem.
    if (seq > housekeepingState.appliedReportSeq) {
      applyVisitReport(res.data || { month: monthValue, visits: [], totals: {} });
      housekeepingState.appliedReportSeq = seq;
    }
    if (!content?.isConnected || state.tab !== 'reports') return;
    swapPeriod(content, towards, () => renderReports(content));
    // Der Reset verschwindet im laufenden Monat - dann bleibt der Fokus am
    // vorherigen Pfeil statt auf <body> zu fallen. Der Stepper steht in der
    // Zeitraum-Zeile ueber dem Inhalt, nicht im Inhalt.
    const head = reportPeriodSlot(content) ?? content;
    const target = focusId ? head.querySelector<HTMLElement>(`#${focusId}`) : null;
    (target && !target.inert ? target : head.querySelector<HTMLElement>('#housekeeping-report-prev'))
      ?.focus({ preventScroll: true });
  } catch (err) {
    if (request !== housekeepingState.reportMonthRequest) return;
    housekeepingState.reportStepInFlight = 0;
    // Zurueck auf den Monat, den der Bericht ZEIGT - nicht auf den Wert vor
    // diesem Aufruf: bei zwei schnellen Schritten war das schon das Ziel des
    // ersten, dessen Antwort verworfen wurde, und Anzeige und Stepper liefen
    // auseinander.
    const shown = state.visitReport?.month || currentMonthKey();
    state.reportMonth = shown === currentMonthKey() ? null : shown;
    reportLoadError(err);
  }
}

export function stepReportMonth(content: HTMLElement, dir: number) {
  const base = state.reportMonth || currentMonthKey();
  return showReportMonth(content, shiftMonth(base, dir),
    dir < 0 ? 'housekeeping-report-prev' : 'housekeeping-report-next');
}

/**
 * Der Berichte-Tab: die Kennzahlzeile des Monats, darunter die Besuche als
 * Zeilen. Den Monat waehlt der Stepper darueber (syncReportPeriod()).
 *
 * DIE KENNZAHLEN SPRECHEN WIE DIE DER BESUCHE: seit R24 (E2) beide Reiter als
 * statische Kurzzeile (`metricGlanceHtml({ everywhere })`), vorher
 * `.metric-card` und davor eine graue `--inset`-Fassung in einer Karte - zwei
 * KPI-Looks im selben Modul (Critique 2026-09-26, A3 P2-4).
 *
 * DIE BESUCHSZEILE IST EINE `.list-row` wie im Personal-Protokoll: Avatar |
 * Name + Datum, Betrag, Status | Aktionen. Vorher stand „Als bezahlt
 * markieren" als beschrifteter Knopf in der Zeile und der Bericht-Knopf
 * darunter in einer eigenen - mobil 197px pro Besuch. Bezahlen ist jetzt
 * dieselbe `.row-action` wie im Protokoll (`banknote`), beschriftet
 * per `aria-label` mit dem Datum der Zeile. Sichtbar steht das Datum ohne
 * Jahr: den Monat samt Jahr nennt der Stepper darueber, und mit Jahr brach die
 * Metazeile mobil um. Das `aria-label` behaelt das volle Datum.
 */
export function renderReports(content: HTMLElement) {
  content.replaceChildren();
  const totals: VisitTotals = state.visitReport?.totals || {};
  const visits: HousekeepingVisit[] = state.reports || [];
  const shownMonth = state.visitReport?.month || currentMonthKey();
  const isCurrentMonth = shownMonth === currentMonthKey();
  const rows = visits.map((visit) => {
    const paid = !!visit.paid_at;
    const visitDate = dateText(visit.check_in);
    // Ohne Jahr: den Monat samt Jahr nennt der Stepper darueber. Das
    // `aria-label` der Aktionen behaelt das volle Datum.
    return visitRowHtml(visit, {
      dateText: formatDayMonth(visit.check_in),
      visitDate,
      paymentText: paid ? t('housekeeping.paymentPaid') : t('housekeeping.paymentPending'),
      className: 'list-row--tight housekeeping-report-item housekeeping-report-item--visit',
    });
  }).join('');

  // EINE KENNZAHLKARTE OBEN (Critique R24, E2): drei Karten standen als Turm in
  // der Seitenspalte (Besuche, Offen, Bezahlt) - mobil schon als Kurzzeile.
  // Jetzt in jeder Breite die Kurzzeile ueber der Liste (`everywhere`): die
  // offene Summe fuehrt (sie ist, was man hier nachsieht), Besuche und
  // Bezahltes stehen leise daneben. Ohne Betragsrecht (R20) fuehrt die Zahl
  // der Besuche.
  const noAmounts = amountsHidden(state.visitReport?.totals ?? null);
  const glance = noAmounts
    ? metricGlanceHtml({ label: t('housekeeping.reportVisitsCount'), value: String(visits.length), everywhere: true })
    : metricGlanceHtml({
      label: t('housekeeping.pendingPayments'),
      value: money(totals.pending || 0),
      lead: true,
      everywhere: true,
      flows: [
        { label: t('housekeeping.reportVisitsCount'), amount: String(visits.length) },
        { label: t('housekeeping.paymentPaid'), amount: money(totals.paid || 0) },
      ],
    });
  content.insertAdjacentHTML('beforeend', renderPageColumns({
    main: `
    ${glance}
    <section class="housekeeping-reports${rows ? ' row-carrier' : ''}" aria-label="${esc(t('housekeeping.recentReports'))}">
      ${rows || `<p class="housekeeping-muted">${esc(isCurrentMonth
    ? t('housekeeping.noVisitReports')
    : t('housekeeping.noVisitReportsInMonth', { month: formatMonthLabel(shownMonth) }))}</p>`}
    </section>`,
  }));
  if (window.lucide) window.lucide.createIcons({ el: content });
  syncReportPeriod(content);

  // Dieselben Wege wie in Uebersicht und Protokoll (wireVisitRows); bei
  // `read` haengen nur Monatswahl und Bericht.
  wireVisitRows(content, visits, async () => {
    await loadData();
    if (content.isConnected) renderReports(content);
  }, { onEdit: (visit) => housekeepingHooks.openVisitEditModal(visit, content, { onDone: renderReports }) });
}
