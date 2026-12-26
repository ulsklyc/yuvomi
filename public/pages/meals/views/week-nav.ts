/**
 * The week stepper of the header: label, the today reset and the start week.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 */

import { t, formatDayMonth } from '/i18n.js';
import { dateRangeText } from '/utils/date-format.ts';
import { periodStepperHtml, syncPeriodReset, periodArrowKeys } from '/utils/period-stepper.ts';
import { todayKey } from '/shared/date.ts';
import { state, mealsState } from '../state.ts';
import { addDays, getWeekStartOf } from '../common.ts';
import { loadPreferences } from '../data.ts';

/**
 * Schmale Telefone (PR #1200 Review, Blocking 2): das volle Datum an beiden
 * Enden - "14.09.2026 - 20.09.2026" - lief in de/fr/uk bei 320/375px 21-112px
 * ueber die Zeile. Seit #1164 lebt `#week-today` in derselben Zeile wie das
 * Label und macht sie um seine Breite enger; auf main war der schlechteste
 * Fall 9px bei 320px, hier gemessen bis 112px. Seit Runde 5 (unten,
 * `syncTodayButton()`) ist `#week-today` unter 640px nur noch ein Icon ohne
 * Text - der reservierte Platz bleibt dadurch in jeder Sprache gleich schmal
 * (~44-48px wie ein Pfeil), statt mit dem uebersetzten Wort zu wachsen.
 *
 * Unter 640px faellt das Jahr an BEIDEN Enden weg (`formatDayMonth` statt
 * `formatDate`) - verwandt mit dem Muster, das der Kalender fuer sein eigenes
 * schmales Wochen-Label nutzt (`updateLabel()`, calendar.js:
 * `calendar.dayRangeLabel`), dort behaelt nur der Endtag sein Jahr. Hier
 * fällt es an BEIDEN Tagen weg: eine Kalenderwoche liegt so gut wie nie über
 * einen Jahreswechsel, und die zusätzliche Breite (nicht nur ein Datum,
 * sondern zwei) war noetig, um die von Reviewern gemessenen 112px in fr
 * sicher aufzufangen.
 */
const NARROW_WEEK_LABEL_QUERY = '(max-width: 639px)';

export function formatWeekLabel(monday: string) {
  const sunday = addDays(monday, 6);
  const narrow = window.matchMedia?.(NARROW_WEEK_LABEL_QUERY).matches;
  // Unter 640px faellt das Jahr an BEIDEN Enden weg (`formatDayMonth`): die
  // Kalenderwoche liegt so gut wie nie ueber einen Jahreswechsel, und die
  // gesparte Breite ist hier der knappere Preis - eine Woche wie
  // "28.12. - 03.01." bleibt trotzdem eindeutig genug fuer den Kopf einer
  // Seite, die ohnehin "diese Woche" zeigt.
  // Breit (R23, D11): das Jahr hoechstens einmal und nur ausserhalb des
  // laufenden - "19.10.2026 - 25.10.2026" trug es doppelt (utils/date-format.ts).
  if (!narrow) return dateRangeText(monday, sunday);
  return `${formatDayMonth(monday)} - ${formatDayMonth(sunday)}`;
}

/**
 * PR #1200 Review Runde 3, Nice-to-have 4: `formatWeekLabel()` liest
 * `matchMedia` nur beim Rendern - ein Fenster, das ueber die 640px-Schwelle
 * gezogen wird, behielt bis zum naechsten Wochenwechsel das alte Format.
 *
 * EINE gehaltene `MediaQueryList` statt eines
 * `window.matchMedia(...).addEventListener(...)` in einem Rutsch: ohne
 * gehaltene Referenz darf die Engine die Liste einsammeln, und der Listener
 * verstummt irgendwann still - dasselbe Muster wie shell/router/page-style.ts' `darkSchemeQuery`.
 * Modul-Top-Level statt in `render()`: `render()` laeuft bei jeder Navigation
 * zur Seite neu, ein dort gebundener Listener wuerde sich mit jedem Besuch
 * verdoppeln.
 *
 * `_container?.isConnected` (wie beim Fokus-Rueckstoss weiter unten) haelt den
 * Listener nach einer Navigation weg von /meals stumm - ohne die Prüfung
 * rendert er in einen Container, den niemand mehr sieht.
 *
 * PR #1200 Review Runde 4, Should-fix 2: hier stand `renderWeekGrid()` statt
 * `updateWeekLabel()` - eine Bildschirmdrehung ueber die 640px-Schwelle riss
 * damit das GANZE Wochengitter neu auf (jede Karte, den Stagger, den Scroll
 * zur heutigen Spalte), obwohl nur das Label ein anderes Format braucht.
 * Stand der Fokus auf einer Mahlzeit-Karte, landete er nach dem Neuaufbau auf
 * `<body>` - eine Kartenreferenz, die `renderWeekGrid()` wegwirft, ueberlebt
 * den Wechsel nicht. `updateWeekLabel()` ruehrt nur `#week-label` und den
 * Reset-Knopf an, beide unabhaengig vom Karten-DOM - der Fokus bleibt daher
 * unberuehrt, wo immer er gerade steht.
 */
export function onNarrowWeekLabelQueryChange() {
  if (mealsState._container?.isConnected) updateWeekLabel();
}
const _narrowWeekLabelQuery = typeof window !== 'undefined' ? window.matchMedia?.(NARROW_WEEK_LABEL_QUERY) ?? null : null;
_narrowWeekLabelQuery?.addEventListener('change', onNarrowWeekLabelQueryChange);

// --------------------------------------------------------
// Render
// --------------------------------------------------------

/**
 * Der Zeitraum-Kopf: zurueck, Wert, vor - und DAHINTER der Reset. „Heute" ist
 * ein Reset, kein Navigationsschritt: hinter dem Stepper statt zwischen den
 * Inhalts-Aktionen. Das ist die Regel, die budget.js an „Aktuell" festhaelt,
 * und seit #1164 gilt sie fuer alle drei Zeitraum-Koepfe (Kalender,
 * Wochenplan, Budget). Vorher stand „Heute" im Actions-Slot neben
 * „Zufallsplan" und „+ Gericht" - Inhalts-Aktionen einer ganz anderen
 * Gewichtung - und landete unter ~768px auf einer zweiten Zeile, getrennt vom
 * Stepper, den es zuruecksetzt. Als eigener Baustein, damit der
 * Verhaltenstest die GERENDERTE Reihenfolge prueft (test-meals.js), statt
 * Quelltext zu lesen.
 */
export function weekNavHtml() {
  // Markup und Reihenfolge kommen aus dem EINEN Baustein (utils/period-stepper.ts).
  const keys = periodArrowKeys();
  return periodStepperHtml({
    prev: { id: 'week-prev', label: t('meals.prevWeek'), keys: keys.prev },
    value: { id: 'week-label', className: 'week-nav__label' },
    next: { id: 'week-next', label: t('meals.nextWeek'), keys: keys.next },
    reset: { id: 'week-today', className: 'week-nav__today', label: t('meals.today') },
  });
}

/**
 * „Heute" erscheint nur, wenn die aktuelle Woche nicht zu sehen ist -
 * dieselbe Sichtbarkeitsregel wie syncTodayButton() im Kalender (#1164).
 *
 * `.is-current` statt `hidden` (PR #1200 Review): `hidden` entfernte die Box
 * aus dem Fluss, und `.week-nav__label` daneben (`flex: 1`) wuchs in den frei
 * gewordenen Platz - "›" ruckte dadurch um die Knopfbreite, sobald der Reset
 * erschien oder verschwand. `.is-current` (layout.css, `.btn.is-current`)
 * blendet nur per `visibility` aus; die Box bleibt im Fluss, der Slot bleibt
 * gleich breit. `inert` nimmt dem Knopf zusaetzlich Zeiger, Fokus und
 * A11y-Baum.
 *
 * War der Knopf fokussiert (Enter auf „Heute" fuehrt genau in den Zustand, der
 * ihn gleich verbirgt), holt sich der Fokus vorher einen Stepper daneben -
 * sonst faellt er auf `<body>`, denn ein `inert`es Element blurred wie
 * `display: none` es taete.
 *
 * PR #1200 Review Runde 5, Should-fix: unter 640px wird der Knopf hier
 * zusaetzlich auf ein reines Icon umgeschaltet (kein sichtbarer Text mehr) -
 * dieselbe `NARROW_WEEK_LABEL_QUERY`-Schwelle wie `formatWeekLabel()`, damit
 * beide zusammen kippen. Der uebersetzte Text von `meals.today` bleibt
 * erhalten, wandert aber auf `aria-label`/`title` statt auf den sichtbaren
 * Inhalt - Icons skalieren nicht mit der Wortlaenge der Uebersetzung, anders
 * als der vorherige Text-Knopf (Runde 3/4). `dataset.iconOnly` haelt fest,
 * welche Darstellung gerade steht, damit ein Aufruf ohne Wechsel (z. B. bei
 * jedem Wochenwechsel) das Icon nicht unnoetig neu erzeugt.
 */
export function syncTodayButton(root = mealsState._container) {
  const btn = root?.querySelector<HTMLButtonElement>('#week-today');
  if (!btn) return;
  const isCurrent = state.currentWeek === getWeekStartOf(todayKey());
  // Verbergen, Fokus-Uebergabe und `inert`: die eine Regel in period-stepper.js.
  syncPeriodReset(root, { reset: '#week-today', isCurrent, prev: '#week-prev', next: '#week-next' });

  const label = t('meals.today');
  btn.setAttribute('aria-label', label);
  btn.title = label;
  const narrow = typeof window !== 'undefined'
    ? Boolean(window.matchMedia?.(NARROW_WEEK_LABEL_QUERY).matches)
    : false;
  if (narrow) {
    if (btn.dataset.iconOnly !== 'true') {
      btn.textContent = '';
      btn.insertAdjacentHTML('beforeend', '<i data-lucide="calendar-check" aria-hidden="true"></i>');
      btn.dataset.iconOnly = 'true';
      if (window.lucide) lucide.createIcons({ el: btn });
    }
  } else if (btn.dataset.iconOnly === 'true') {
    btn.textContent = label;
    btn.dataset.iconOnly = 'false';
  }
}

// Lädt Präferenzen, berechnet den korrekten Wochenanfang für `today`,
// setzt state.currentWeek und syncTodayButton(). Exportiert für Tests.
export async function startWeek(today: string) {
  await loadPreferences();
  const weekBegin = getWeekStartOf(today);
  state.currentWeek = weekBegin;
  syncTodayButton();
  return weekBegin;
}

// --------------------------------------------------------
// Wochengitter
// --------------------------------------------------------

/**
 * Aktualisiert NUR Label und Reset-Knopf der Wochen-Navigation - ohne das
 * Wochengitter anzufassen. Eigene Funktion statt zweier Zeilen inline in
 * `renderWeekGrid()` (PR #1200 Review Runde 4, Should-fix 2): der
 * Breakpoint-Handler unten braucht GENAU diese zwei Zeilen, keine der
 * Karten-Neuaufbauten, die im Rest von `renderWeekGrid()` folgen.
 */
export function updateWeekLabel() {
  const label = mealsState._container?.querySelector('#week-label');
  if (label) label.textContent = formatWeekLabel(state.currentWeek!);
  syncTodayButton();
}
