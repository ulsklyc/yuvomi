/**
 * The period title of the toolbar, its fit, the view menu state, and the switch to the day view.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t, formatDayMonth, formatMonthYear } from '/i18n.js';
import { syncPeriodReset } from '/utils/period-stepper.ts';
import { dateText } from '/utils/date-format.ts';
import { calHooks, calState, state } from './state.ts';
import type { CalendarView } from './state.ts';
import { MOBILE_MEDIA_QUERY, MONTH_NAMES, VIEW_LABELS } from './constants.ts';
import { addDays, dayHeadingText, getAgendaRange, getRangeForView, isMonthSplit, mobileWeekDays, offeredViews, startOfWeekOf, syncPeriodArrows, visibleDayRange } from './dates.ts';
import { reloadForView } from './data.ts';

/**
 * DER KNOPF NENNT DIE AKTIVE ANSICHT IN WORTEN, SEIN ZEICHEN STEHT (D1,
 * Critique 2026-10-16; vorher R17 E11). E11 hatte dem Knopf die Glyphe der
 * aktiven Ansicht gegeben - damit wechselte das Zeichen eines Knopfs mit
 * seinem Zustand, und ein Erstnutzer erkannte ihn nach dem Wechsel nicht
 * wieder. Jetzt ist er ein Pop-up-Knopf wie bei Apple: das Wort der Ansicht
 * ("Woche") und dahinter das feste Auf/Ab-Zeichen einer Auswahl. Er steht am
 * Ende der Zeitraum-Zeile, die dafuer den Reset auf den Wert legt
 * (calendar.css). Der Name bleibt "Ansicht: Woche".
 */
export function viewMenuLabel(current: CalendarView = state.view): string {
  return `${t('calendar.viewSwitcher')}: ${VIEW_LABELS()[current] ?? ''}`;
}

/** Den Haken im Ansichtsmenue der aktuellen Ansicht nachziehen. */
function syncViewMenu(root: ParentNode | null | undefined = calState._container): void {
  for (const item of root?.querySelectorAll?.<HTMLElement>('[data-cal-view]') ?? []) {
    const on = item.dataset.calView === state.view;
    item.setAttribute('aria-checked', String(on));
    item.querySelector<HTMLElement>('.popover-menu__item-check')?.classList.toggle('popover-menu__item-check--hidden', !on);
  }
  // Der Ausloeser zieht Wort und Namen nach; sein Zeichen bleibt stehen.
  const trigger = root?.querySelector?.<HTMLElement>('#cal-views-menu');
  if (!trigger || trigger.dataset.view === state.view) return;
  trigger.dataset.view = state.view;
  const label = viewMenuLabel(state.view);
  trigger.setAttribute('aria-label', label);
  trigger.setAttribute('title', label);
  const word = trigger.querySelector<HTMLElement>('.cal-toolbar__view-menu-label');
  if (word) word.textContent = VIEW_LABELS()[state.view] ?? '';
}

/**
 * EINE ZEILE NUR, WENN SIE PASST (D1; Sonde 19, #882).
 *
 * Ab 1024px traegt der Kalenderkopf Zeitraum, Segment, Suchfeld, Filter,
 * Verwalten und die Pille in EINER Zeile - aber nur, wenn die Content-Spalte
 * sie hergibt. Neben der Seitenleiste (1024-1279px) und in langen Locales (uk:
 * "Порядок денний") reicht sie nicht. CSS allein kann das nicht entscheiden:
 * per `order` steht die Bar-Zeile vor den Aktionen, und bricht sie um, nimmt
 * sie Verwalten und Pille mit in Zeile 2 - die Titelzeile baut dann zwei
 * Zeilen, genau der #882-Fall. Darum misst dieser Waechter: passt die Summe
 * der Titelzeile plus dem MINDESTMASS der Bar-Zeile (Segment, Filter, ein
 * schmales Suchfeld), setzt er `cal-toolbar--one-row`; sonst steht die
 * Bar-Zeile kontrolliert als eigene, volle zweite Zeile unter Titel, Zeitraum
 * und Aktionen (die Werkzeugzeilen-Regel der Shell). Die Breiten, die er
 * liest, haengen nicht vom Modus ab - die Entscheidung pendelt nicht.
 */
export const ONE_ROW_MEDIA = '(min-width: 1024px)';

/**
 * DAS ZEITRAUM-LABEL WIRD NIE GEKAPPT (Critique R21, D9; Handoff 2).
 *
 * Das Label hat eine feste Breite, damit die Pfeile in allen vier Ansichten
 * stillstehen (calendar.css). In langen Sprachen reichte sie nicht: mobil kappte
 * uk "21.10. - 23.10.2026" um 24px (el/it 13, ru 11, vi 8, hu 6, fr 3) - der
 * Knopf der Ansicht traegt dort "Порядок денний" -, am Desktop en "Wednesday,
 * 21.10.2026" um 20px und de "Mittwoch, 21.10.2026" um 1px. Statt der Ellipse
 * nimmt das Label die naechst kuerzere Fassung DESSELBEN Zeitraums, gemessen in
 * der echten Breite:
 *   - eine Spanne im laufenden Jahr verliert das Jahr ("21.10. - 23.10.") - wie
 *     Apples Kalender das laufende Jahr nicht nennt; ein anderes Jahr bleibt;
 *   - ein Tag nimmt den kurzen Wochentag ("Mi, 21.10.2026"), wie mobil.
 * Passt auch das nicht, kuerzt die Ellipse wie bisher. Die Box bleibt, wie sie
 * ist - kein Pfeil bewegt sich.
 */
export function periodLabelFallbacks() {
  const year = state.today.slice(0, 4);
  if (state.view === 'day') return [dayHeadingText(state.cursor!, { year: true })];
  const span = state.view === 'agenda'
    ? getAgendaRange(state.cursor!)
    : state.view === 'week' && window.matchMedia(MOBILE_MEDIA_QUERY).matches
      ? { from: mobileWeekDays(state.cursor!)[0], to: mobileWeekDays(state.cursor!)[2] }
      : state.view === 'blocks' || state.view === 'people'
        ? getRangeForView(state.view, state.cursor!)
        : null;
  // Over the year end the days themselves say which years are meant.
  if (!span || (span.from.slice(0, 4) !== year && span.to.slice(0, 4) !== year)) return [];
  return [t('calendar.dayRangeLabel', { from: formatDayMonth(span.from), to: formatDayMonth(span.to) })];
}

export function fitPeriodLabel(lbl: HTMLElement): void {
  // ERST FRAGEN, OB ES EINE KUERZERE FASSUNG GIBT, DANN MESSEN (R22-F, F1
  // Punkt 5). Die Messung erzwingt mitten im Aufbau ein Layout (4x CPU je
  // 5-6 ms, beim Seitenwechsel zweimal); Monat und Desktop-Woche haben gar
  // keine Ersatzfassung - dort kuerzt die Ellipse, und gemessen wurde umsonst.
  const fallbacks = periodLabelFallbacks();
  if (!fallbacks.length) return;
  // Ohne Layout (verborgen, Test-Umgebung) gibt es nichts zu messen.
  if (!(lbl?.clientWidth > 0) || lbl.scrollWidth <= lbl.clientWidth) return;
  for (const text of fallbacks) {
    lbl.textContent = text;
    if (lbl.scrollWidth <= lbl.clientWidth) return;
  }
}

/**
 * DAS JAHR IM ZEITRAUM-TITEL (#1797). Ab 1024px steht es in der
 * Sekundaerfarbe, wie Apples Kalender „Oktober 2026" setzt - aber nur, wo es
 * ein eigenes Wort ist (Monat, Kalenderwoche; im Koreanischen und Japanischen
 * samt Jahreszeichen). In einem Datum („21.10.2026") bleibt es Teil des Datums.
 */
export function periodTitleParts(text: string, year: string): { before: string; year: string; after: string } | null {
  const m = new RegExp(`(^|\\s)(${year}(?:[年년]|(?!\\d)))`).exec(text ?? '');
  if (!m) return null;
  const start = m.index + m[1].length;
  return { before: text.slice(0, start), year: m[2], after: text.slice(start + m[2].length) };
}

function setPeriodTitle(lbl: HTMLElement, text: string): void {
  const parts = periodTitleParts(text, state.cursor!.slice(0, 4));
  if (!parts || typeof lbl.replaceChildren !== 'function') {
    lbl.textContent = text;
    return;
  }
  const year = document.createElement('span');
  year.className = 'page-toolbar__period-year';
  year.textContent = parts.year;
  lbl.replaceChildren(parts.before, year, parts.after);
}

function periodTitleCandidates(view: CalendarView, year: number): string[] {
  if (view === 'month') return Array.from({ length: 12 }, (_, i) => formatMonthYear(year, i + 1));
  if (view === 'week') return MONTH_NAMES().map((month) => t('calendar.weekNumberLabel', { week: 52, month, year }));
  if (view === 'day') {
    return Array.from({ length: 7 }, (_, i) => dayHeadingText(addDays(state.cursor!, i), { long: true, year: true }));
  }
  // Agenda, Blocks, People: a span. Two digits on both days are its widest form.
  return Array.from({ length: 12 }, (_, i) => {
    const from = `${year}-${String(i + 1).padStart(2, '0')}-28`;
    return rangeTitle(from, view === 'agenda' ? getAgendaRange(from).to : addDays(from, 6));
  });
}

/** Views whose title keeps the width of its widest form; a span stands in its own. */
const STEADY_TITLES: CalendarView[] = ['month', 'week', 'day'];

/**
 * The widest title of every offered view, measured in one go: a change of view then
 * measures nothing, and the head can keep room for the widest of them (#2358).
 */
function measurePeriodTitles(lbl: HTMLElement): Partial<Record<CalendarView, number>> {
  const year = Number(state.cursor!.slice(0, 4));
  const key = `${offeredViews().join()}|${document.documentElement.lang}|${year}`;
  if (calState.periodTitleMeasure.key === key) return calState.periodTitleMeasure.px;
  const probes = offeredViews().map((view) => ({ view, spans: periodTitleCandidates(view, year).map((text) => {
    const probe = document.createElement('span');
    probe.className = `${lbl.className} page-toolbar__period-probe`;
    probe.setAttribute('aria-hidden', 'true');
    setPeriodTitle(probe, text);
    return probe;
  }) }));
  const all = probes.flatMap(({ spans }) => spans);
  lbl.after(...all);
  const px: Partial<Record<CalendarView, number>> = {};
  for (const { view, spans } of probes) px[view] = Math.ceil(Math.max(...spans.map((p) => p.getBoundingClientRect().width)));
  all.forEach((p) => p.remove());
  calState.periodTitleMeasure = { key, px };
  return px;
}

/** The widest title any offered view can show here, 0 without a layout. */
export function widestPeriodTitle(lbl: HTMLElement | null): number {
  if (!lbl?.style || !lbl.isConnected) return 0;
  return Math.max(0, ...Object.values(measurePeriodTitles(lbl)));
}

function syncPeriodTitleWidth(lbl: HTMLElement): void {
  // Ohne Layout (Testumgebung, verborgen) gibt es nichts zu messen.
  if (!lbl.style) return;
  if (!window.matchMedia?.(ONE_ROW_MEDIA).matches || !lbl.isConnected) {
    lbl.style.removeProperty('--period-title-min');
    return;
  }
  const px = STEADY_TITLES.includes(state.view) ? measurePeriodTitles(lbl)[state.view] ?? 0 : 0;
  if (px > 0) lbl.style.setProperty('--period-title-min', `${px}px`);
  else lbl.style.removeProperty('--period-title-min');
}

/**
 * Blocks and People name their seven days: an ISO week number would not fit a
 * week that starts on Sunday or Saturday. Across the year end both years show.
 */
function sevenDaysTitle(): string {
  const { from, to } = getRangeForView(state.view, state.cursor!);
  return rangeTitle(from, to);
}

/** Two days as one title; the first names its year only where it differs. */
function rangeTitle(from: string, to: string): string {
  return t('calendar.dayRangeLabel', {
    from: from.slice(0, 4) === to.slice(0, 4) ? formatDayMonth(from) : dateText(from, { year: true }),
    to: dateText(to, { year: true }),
  });
}

export function updateLabel(): void {
  const lbl = calState._container!.querySelector<HTMLElement>('#cal-label');
  if (!lbl) return;
  const d    = new Date(state.cursor! + 'T00:00:00');
  const year = d.getFullYear();
  const mon  = MONTH_NAMES()[d.getMonth()];

  // Die Reihenfolge von Monat und Jahr ist Sache der Sprache (#1607):
  // "${mon} ${year}" ergab im Koreanischen "10월 2026" statt "2026년 10월".
  if (state.view === 'month')  setPeriodTitle(lbl, formatMonthYear(year, d.getMonth() + 1));
  if (state.view === 'week') {
    // Mobil zeigt die "Woche" ein 3-Tage-Fenster ab dem Cursor (mobileWeekDays);
    // ein "KW 30"-Label würde dann einen Bereich behaupten, der nicht zu sehen
    // ist (Audit A1-19). Das Label nennt stattdessen den sichtbaren Bereich.
    setPeriodTitle(lbl, window.matchMedia(MOBILE_MEDIA_QUERY).matches
      ? t('calendar.dayRangeLabel', { from: formatDayMonth(mobileWeekDays(state.cursor!)[0]), to: dateText(mobileWeekDays(state.cursor!)[2], { year: true }) })
      : t('calendar.weekNumberLabel', { week: getRowWeekNumber(state.cursor!), month: mon, year }));
  }
  // Mobil der kurze Wochentag: „Donnerstag, 24.09.2026" brauchte 186px und
  // lief damit ueber die feste Breite des Labels hinaus - der Weiter-Pfeil
  // stand in der Tagesansicht 30px weiter rechts als in den drei anderen
  // (Critique 2026-09-24). „Do, 24.09.2026" traegt dieselbe Auskunft.
  if (state.view === 'day')    lbl.textContent = dayHeadingText(state.cursor!, { long: !window.matchMedia(MOBILE_MEDIA_QUERY).matches, year: true });
  if (state.view === 'blocks' || state.view === 'people') lbl.textContent = sevenDaysTitle();
  // DIE AGENDA NENNT IHRE SPANNE, nicht nur ihren Anfang. „Ab 24.09.2026"
  // sagte nicht, wie weit die Liste reicht, und „Weiter" sprang dann still
  // auf „Ab 24.10.2026" (Critique 2026-09-24). Die Spanne ist die, die
  // getAgendaRange() laedt und renderAgendaView() zeigt.
  if (state.view === 'agenda') {
    const { from, to } = getAgendaRange(state.cursor!);
    lbl.textContent = t('calendar.dayRangeLabel', { from: formatDayMonth(from), to: dateText(to, { year: true }) });
  }
  syncPeriodTitleWidth(lbl);
  fitPeriodLabel(lbl);

  syncPeriodArrows();
  syncTodayButton();
  syncViewPanel();
  syncViewMenu();
}

/**
 * DER KOERPER IST DAS PANEL DER TABLEISTE - EINES, NICHT VIER.
 *
 * Die Leiste trug `role="tablist"` mit vier `role="tab"`, aber es gab kein
 * `role="tabpanel"` im Dokument und kein `aria-controls`: fuer einen
 * Screenreader endete die Beziehung beim Tab, und was er umschaltet, stand
 * nirgends.
 *
 * Der geteilte Helfer `syncTabPanels` (utils/sub-tabs.ts) passt hier nicht,
 * und das ist kein Versehen: er verwaltet N Panels und versteckt die
 * inaktiven per `hidden`. Der Kalender hat EIN `#cal-body`, dessen INHALT bei
 * jedem Wechsel ersetzt wird - es gibt kein zweites Panel zum Verstecken. Die
 * Beziehung ist deshalb umgekehrt gerichtet: das Panel nennt den Tab, der es
 * gerade beschriftet, und nur der aktive Tab traegt `aria-controls`. Ein
 * inaktiver Tab, der auf dasselbe Panel zeigt, waere die Zusage, dass es
 * SEINEN Inhalt enthaelt - und die ist falsch.
 */
function syncViewPanel(): void {
  const body = calState._container?.querySelector<HTMLElement>('#cal-body');
  if (!body) return;
  body.setAttribute('role', 'tabpanel');
  body.setAttribute('aria-labelledby', `cal-view-tab-${state.view}`);

  for (const btn of calState._container!.querySelectorAll<HTMLElement>('.cal-toolbar__view-btn')) {
    if (btn.dataset.tabId === state.view) btn.setAttribute('aria-controls', 'cal-body');
    else btn.removeAttribute('aria-controls');
  }
}

/**
 * „HEUTE" ERSCHEINT NUR, WENN HEUTE NICHT ZU SEHEN IST.
 *
 * Ein Knopf, der an den aktuellen Zeitraum zurueckfuehrt, ist sinnlos, solange
 * man dort steht - Apple Kalender und Fantastical blenden ihn genau dann aus.
 *
 * `.is-current` STATT `hidden` (PR #1200 Review): `hidden` loeste in
 * `display: none` auf und entfernte die Box aus dem Fluss - das Label daneben
 * traegt `flex: 1 1 auto` und wuchs in den frei gewordenen Platz, wodurch "›"
 * beim Erscheinen/Verschwinden des Knopfes um dessen Breite ruckte. Ein Klick
 * auf "›", der den aktuellen Zeitraum verlaesst, liess den Reset dadurch genau
 * an der Stelle auftauchen, an der eben noch "›" stand - ein zweiter Klick
 * ohne Mausbewegung traf den Reset statt des Pfeils (gemessen 7/11 ueber 33
 * Layouts). `.is-current` (layout.css) blendet nur per `visibility` aus, die
 * Box bleibt im Fluss und der Slot bleibt gleich breit, egal ob der Knopf zu
 * sehen ist. `inert` nimmt ihm zusaetzlich Zeiger, Fokus und A11y-Baum, ohne
 * ihn wie `hidden` aus dem Layout zu nehmen.
 *
 * War der Knopf fokussiert, als er aktuell wurde (Enter/Space auf "Heute"
 * fuehrt genau dorthin), holt sich `syncTodayButton()` selbst den Fokus vorher
 * auf einen Stepper daneben (kein eigener Helfer - die paar Zeilen weiter
 * unten, direkt vor dem `inert`-Zuweisen) - sonst faellt er auf `<body>`, weil
 * `inert` ein fokussiertes Element ebenso blurred wie `display: none` es taete.
 *
 * Die Frage „ist heute zu sehen" beantwortet der ANGEZEIGTE BEREICH, nicht
 * eine Fallunterscheidung je Ansicht - und zwar `visibleDayRange`, die eine
 * Rechnung dafuer, die auch „+" fragt (newEventDate). NICHT `getRangeForView`:
 * das ist die LADESPANNE, und sie ist zweimal groesser als das Bild.
 *
 * TAG (PR #1673 Review): geladen werden der Tag plus die Folgetage fuer die
 * Seitenspalte. Gezeigt wird EIN Tag; die Spalte ist Ausblick und am Telefon
 * gar nicht da. Mit dem Cursor auf einem der sieben Tage vor heute lag heute
 * in der Spanne, und der Reset verschwand, obwohl heute nicht der angezeigte
 * Tag war.
 *
 * TELEFON-WOCHE (Critique R21, a3): geladen wird die ganze 7-Tage-Woche plus
 * das 3-Tage-Fenster, gezeigt nur die drei Tage ab dem Cursor. Nach „Weiter"
 * stand heute nicht mehr auf dem Schirm, lag aber in der Woche - der Reset
 * blieb inert, und es gab keinen Weg zurueck zu heute.
 */
export function syncTodayButton(root: ParentNode | null | undefined = calState._container): void {
  const btn = root?.querySelector('#cal-today');
  if (!btn) return;
  // Dieselbe Telefonbreite, die renderWeekView das 3-Tage-Fenster zeichnen laesst.
  const { from, to } = visibleDayRange(state.view, state.cursor!, state.weekStart, { mobile: isMonthSplit() });
  // In der Tagesansicht und im geteilten Monat ist „heute" ein TAG, nicht der
  // Zeitraum: steht die Auswahl auf einem anderen Tag, führt der Reset zu heute
  // zurück und bleibt sichtbar.
  const isCurrent = (state.view === 'day' || (state.view === 'month' && isMonthSplit()))
    ? state.cursor === state.today
    : state.today >= from && state.today <= to;
  // Verbergen, Fokus-Uebergabe und `inert`: die eine Regel in period-stepper.js.
  syncPeriodReset(root, { reset: '#cal-today', isCurrent, prev: '#cal-prev', next: '#cal-next' });
}

function getWeekNumber(dateStr: string): number {
  // ISO-8601: Woche 1 enthält den ersten Donnerstag des Jahres; Wochen beginnen
  // montags. Verhindert die Off-by-one-Abweichung des naiven Jan-1-Ansatzes an
  // Jahresgrenzen.
  const d = new Date(dateStr + 'T00:00:00');
  // The checker types a Date as an object: both dates carry a type-only cast on their declaration.
  const target = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) as Date & number;
  const dayNr = (target.getUTCDay() + 6) % 7; // Mo=0 … So=6
  target.setUTCDate(target.getUTCDate() - dayNr + 3); // Donnerstag dieser Woche
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4)) as Date & number;
  const firstDayNr = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - firstDayNr + 3);
  return 1 + Math.round((target - firstThursday) / (7 * 86400000));
}

/**
 * Die Kalenderwoche der WOCHE, in der `dateStr` nach dem Wochenstart des
 * Haushalts liegt - eine Regel fuer den Titel der Wochenansicht und die Zeilen
 * des Monats (#2878). Beginnt die Woche sonntags oder samstags, reicht sie in
 * zwei ISO-Wochen; es zaehlt die ihres Donnerstags, also die der Mehrzahl ihrer
 * Tage. Mit Montag als Wochenstart ist es schlicht die ISO-Woche des Tags.
 */
export function getRowWeekNumber(dateStr: string, weekStart = state.weekStart): number {
  return getWeekNumber(addDays(startOfWeekOf(dateStr, weekStart), (4 - weekStart + 7) % 7));
}

/**
 * Drill-in aus einer Tageszelle - EINE NAVIGATION, KEINE EINSTELLUNG.
 *
 * Hier stand `setSavedCalendarView('day')`. Eine Geste, die „zeig mir diesen
 * Tag" meint, schrieb damit still die STANDARDANSICHT des Kalenders um: wer
 * dreimal auf eine Monatszelle tippte, oeffnete den Kalender fortan in der
 * Tagesansicht und bekam dafuer weder eine Rueckmeldung noch einen Rueckweg -
 * verifiziert, `yuvomi:calendar:view` stand nach einem Tap auf `"day"` und
 * ueberlebte den Reload.
 *
 * `state.view` und `viewTabs.sync` wechseln die Ansicht fuer die Sitzung, und
 * genau das ist gemeint. Gespeichert wird die Ansicht nur dort, wo der Nutzer
 * sie WAEHLT: im `onChange` der Tablist.
 */
export async function switchToDayView(date: string): Promise<void> {
  state.cursor = date;
  state.view = 'day';
  calState.viewTabs?.sync!('day');
  await reloadForView();
  updateLabel();
  calHooks.renderView!();
}
