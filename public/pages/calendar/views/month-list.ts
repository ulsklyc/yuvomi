/**
 * The day list below the month on phones.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { requestHeadCollapse } from '/utils/collapsing-header.ts';
import { periodSwipeLock } from '/utils/period-swipe.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { dayHeading } from '/utils/day-label.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { calHooks, calState, state } from '../state.ts';
import { MONTH_TITLES_KEY, readOnly } from '../constants.ts';
import { syncPeriodArrows } from '../dates.ts';
import { dayGroup, dayGroupIsEmpty } from '../day-items.ts';
import { openEventModal } from '../event-form.ts';
import { switchToDayView } from '../period-title.ts';
import { agendaDayHeadHtml, dayGroupHtml, handleDayRowActivation } from './agenda.ts';

/** Die Tagesliste unter dem Raster: fester Kopf, darunter der Scrollport. */
export function monthListHtml() {
  return `
    <section class="month-list" id="month-list" aria-labelledby="month-open-day">
      <div class="month-list__head">
        <h2 class="month-list__title">
          <button type="button" class="month-list__open" id="month-open-day"></button>
        </h2>
        <div class="month-list__tools">
          <button type="button" class="btn btn--icon month-list__tool" id="month-titles-toggle"
                  aria-pressed="${state.monthTitles ? 'true' : 'false'}"
                  aria-label="${esc(t('calendar.toggleMonthTitles'))}" title="${esc(t('calendar.toggleMonthTitles'))}">
            <i data-lucide="letter-text" aria-hidden="true"></i>
          </button>
          <button type="button" class="btn btn--icon month-list__tool" id="month-collapse" aria-controls="month-grid"></button>
        </div>
      </div>
      ${/* data-head-collapse="module": das Scrollen der Liste faltet den Kopf
            nicht selbst - er folgt dem Raster (syncMonthCollapse, D9). */ ''}
      <div class="agenda-view month-list__rows page-scrollport" id="month-list-rows" data-scroll-port="calendar-month-list" data-head-collapse="module"></div>
    </section>
  `;
}

/**
 * Kopf und Zeilen der Liste für den gewählten Tag (state.cursor).
 *
 * Die Liste steht NEBEN `.month-view`, nicht darin: die Punkt- und
 * Titelregeln des Rasters sind an `.month-view` geschnitten
 * (`.month-view:not(.month-view--titles) .cal-task-chip` macht jeden
 * Aufgaben-Chip zum 10px-Quadrat), und in der Liste hätten sie die Aufgaben
 * zu Punkten ohne Titel geschrumpft. Die Wischgeste bewegt ausserdem nur das
 * erste Kind von #cal-body - das Raster wechselt den Monat, die Liste steht.
 */
// EIN TAGESKOPF (R19, Critique 2026-10-16): Die Liste unter dem Monat nannte
// "17.10.2026 Samstag", die Agenda "Heute Samstag, 17. Oktober" - derselbe Tag
// in zwei Schreibweisen. Liste, Agenda und Suchtreffer tragen jetzt denselben
// Kopf aus agendaDayHeadHtml (utils/day-label.ts dayHeading).
export function renderMonthList(list = calState._container?.querySelector<HTMLElement>('#month-list'), { fresh = false }: { fresh?: boolean } = {}) {
  if (!list) return;
  const date = state.cursor!;

  const open = list.querySelector<HTMLElement>('#month-open-day')!;
  open.classList.toggle('month-list__open--today', date === state.today);
  open.setAttribute('aria-label', t('calendar.monthOpenDay', { date: dayHeading(date).full }));
  open.replaceChildren();
  open.insertAdjacentHTML('beforeend', `
    ${agendaDayHeadHtml(date)}
    <i data-lucide="chevron-right" class="icon-sm month-list__chevron" aria-hidden="true"></i>
  `);

  const group = dayGroup(date);
  const rows = list.querySelector<HTMLElement>('#month-list-rows')!;
  rows.replaceChildren();
  rows.insertAdjacentHTML('beforeend', dayGroupIsEmpty(group)
    ? emptyStateHTML({
      compact: true,
      className: 'month-list__empty',
      title: t('calendar.agendaDayEmpty'),
      // Ruhig: ein freier Tag ist kein Fehlerfall, die Aktion ist ein Angebot.
      action: readOnly() ? undefined : { label: t('calendar.addEvent'), tone: 'secondary', icon: 'plus', attrs: { id: 'month-list-cta' } },
    })
    : `<div class="agenda-day" data-date="${esc(date)}">${dayGroupHtml(group)}</div>`);
  calState._monthListQuietUntil = performance.now() + 250;
  // Eine eben gebaute Liste steht oben. Das Setzen erzwang sonst mitten im
  // Aufbau das erste volle Layout der Seite (R22-F, F1 Punkt 5: 4x CPU 14 ms
  // Layout plus 4 ms Stil); ein anderer Tag in derselben Liste setzt zurueck.
  if (!fresh) rows.scrollTop = 0;
  if (window.lucide) lucide.createIcons({ el: list });
}

export function syncMonthCollapse(view: HTMLElement, list: HTMLElement) {
  view.classList.toggle('month-view--collapsed', calState._monthCollapsed);
  // Eingeklappt gehen die Pfeile wochenweise (periodStepOf) - ihr Name folgt.
  syncPeriodArrows();
  // DER KOPF FALTET MIT (Critique R21, D9): eingeklappt stand das Raster auf
  // einer Woche, der Kopf darueber blieb zweizeilig (117px). Dieselbe Geste
  // faltet jetzt beide; der Kopf gleitet wie beim Scrollen (utils/collapsing-header.ts).
  requestHeadCollapse(calState._container?.querySelector('#cal-toolbar') as Element | null, calState._monthCollapsed);
  const btn = list.querySelector<HTMLElement>('#month-collapse');
  if (!btn) return;
  const label = t(calState._monthCollapsed ? 'calendar.monthShowMonth' : 'calendar.monthShowWeek');
  btn.setAttribute('aria-expanded', calState._monthCollapsed ? 'false' : 'true');
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.replaceChildren();
  btn.insertAdjacentHTML('beforeend',
    `<i data-lucide="${calState._monthCollapsed ? 'chevrons-up-down' : 'chevrons-down-up'}" aria-hidden="true"></i>`);
  if (window.lucide) lucide.createIcons({ el: btn });
}

/**
 * Wann das Scrollen mit Rad oder Taste (Finger: monthPullStep) das Raster auf die Woche einklappt - als reine Entscheidung,
 * damit die zwei Fallen ohne Browser prüfbar sind:
 *
 * EINKLAPPEN nur beim Scrollen nach unten UND nur, wenn die Liste danach noch
 * scrollen kann. Sonst wächst sie um die eingeklappten Zeilen, ihr scrollTop
 * klemmt auf 0 - und genau das ist das Signal zum Ausklappen: das Raster
 * pumpte auf und zu.
 *
 * AUSKLAPPEN, wenn die Liste an ihren Anfang zurückkommt (scrollTop 0 nach
 * einer Bewegung nach oben). Nach einem ausdrücklichen Ausklappen per Knopf
 * mitten in der Liste klappt erst der nächste Weg über den Anfang wieder ein,
 * sonst nähme der nächste Wisch die Entscheidung des Nutzers zurück.
 */
export function monthCollapseStep({ collapsed, top, lastTop, room, hold }: { collapsed: boolean; top: number; lastTop: number; room: number; hold: boolean }) {
  const THRESHOLD = 12;
  if (!collapsed) {
    if (hold) return top <= 0 ? 'release' : 'stay';
    return (top > THRESHOLD && top > lastTop && room > THRESHOLD) ? 'collapse' : 'stay';
  }
  return (top <= 0 && lastTop > 0) ? 'expand' : 'stay';
}

/** How far a finger travels before the grid folds or opens: a tap that slips or a short nudge does neither. */
const PULL_PX = 48;

/**
 * What one drag of the finger over the list does (#3576). Up folds the month to the week; down opens it
 * only when the finger went down with the list at its top. So reading back up to the first event leaves
 * the grid alone, and the next pull opens it. A sideways drag means neither.
 */
function monthPullStep({ collapsed, atTop, dx, dy, hold }: { collapsed: boolean; atTop: boolean; dx: number; dy: number; hold: boolean }) {
  if (Math.abs(dy) < PULL_PX || Math.abs(dy) <= Math.abs(dx)) return 'stay';
  if (collapsed) return dy > 0 && atTop ? 'expand' : 'stay';
  return dy < 0 && !hold ? 'collapse' : 'stay';
}

export function wireMonthList(view: HTMLElement, list: HTMLElement) {
  const rows = list.querySelector<HTMLElement>('#month-list-rows')!;
  const grid = view.querySelector<HTMLElement>('#month-grid')!;
  syncMonthCollapse(view, list);
  renderMonthList(list, { fresh: true });

  let lastTop = 0;
  let hold = false;
  // The list moves because of a finger (its momentum too), not a wheel or a key.
  let byFinger = false;
  const setCollapsed = (value: boolean) => {
    calState._monthCollapsed = value;
    syncMonthCollapse(view, list);
    // Die Umstellung aendert die Listenhoehe und damit scrollTop - die eigene
    // Folge darf nicht als naechste Geste gelesen werden.
    calState._monthListQuietUntil = performance.now() + 320;
  };

  rows.addEventListener('scroll', () => {
    const top = rows.scrollTop;
    if (performance.now() < calState._monthListQuietUntil) { lastTop = top; return; }
    // Wie viel die Liste nach dem Einklappen noch scrollen koennte: ihr
    // Ueberlauf minus der Zeilen, die ihr zuwachsen.
    const weeks = Number(view.style.getPropertyValue('--month-weeks')) || 5;
    const room = rows.scrollHeight - rows.clientHeight - grid.offsetHeight * (weeks - 1) / weeks;
    const step = monthCollapseStep({ collapsed: calState._monthCollapsed, top, lastTop, room, hold });
    // A finger decides by its own way (monthPullStep): 12px of scrolling folded the month at once, and
    // one drag there and back folded and opened it again (#3576).
    if (byFinger && step !== 'release') { lastTop = top; return; }
    if (step === 'collapse') setCollapsed(true);
    else if (step === 'expand') setCollapsed(false);
    else if (step === 'release') hold = false;
    lastTop = top;
  }, { passive: true });

  // DIE GESTE AM FINGER, NICHT DAS SCROLL-EREIGNIS. Ein Tag mit drei Terminen
  // ueberlaeuft die Liste um ein paar Pixel oder gar nicht - dann kommt nie ein
  // Scroll, der einklappen duerfte, und am Listenanfang nie einer, der aufklappt.
  // EINE GESTE, HOECHSTENS EIN WECHSEL: danach ist `pull` leer, bis der Finger neu aufsetzt.
  let pull: { x: number; y: number; atTop: boolean; lock: ReturnType<typeof periodSwipeLock> } | null = null;
  const pulled = (touch: Touch | undefined) => {
    if (!pull || !touch) return;
    const dx = touch.clientX - pull.x;
    const dy = touch.clientY - pull.y;
    // The same finger is paging to the next period: the grid must not fold under the neighbour it shows.
    pull.lock ??= periodSwipeLock(dx, dy);
    if (pull.lock === 'swipe') return;
    const step = monthPullStep({ collapsed: calState._monthCollapsed, atTop: pull.atTop, dx, dy, hold });
    if (step === 'stay') return;
    pull = null;
    setCollapsed(step === 'collapse');
  };
  rows.addEventListener('touchstart', (e) => {
    byFinger = true;
    // Another day put the list back at its top without a scroll that would say so.
    if (rows.scrollTop <= 0) hold = false;
    pull = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, atTop: rows.scrollTop <= 0, lock: null } : null;
  }, { passive: true });
  rows.addEventListener('touchmove', (e) => pulled(e.touches[0]), { passive: true });
  // Chrome hands out moves of a scrolling finger only every 200ms: a quick flick is over before the first.
  rows.addEventListener('touchend', (e) => { pulled(e.changedTouches[0]); pull = null; }, { passive: true });
  rows.addEventListener('touchcancel', () => { pull = null; }, { passive: true });
  for (const type of ['wheel', 'keydown', 'mousedown']) rows.addEventListener(type, () => { byFinger = false; }, { passive: true });

  list.querySelector<HTMLElement>('#month-collapse')!.addEventListener('click', () => {
    const next = !calState._monthCollapsed;
    hold = !next && rows.scrollTop > 0;
    setCollapsed(next);
  });

  list.querySelector<HTMLElement>('#month-titles-toggle')!.addEventListener('click', () => {
    state.monthTitles = !state.monthTitles;
    try { localStorage.setItem(MONTH_TITLES_KEY, state.monthTitles ? 'true' : 'false'); } catch {}
    calHooks.renderView!();
    calState._container?.querySelector<HTMLElement>('#month-titles-toggle')?.focus();
  });

  list.querySelector<HTMLElement>('#month-open-day')!.addEventListener('click', () => switchToDayView(state.cursor!));

  rows.addEventListener('click', (e) => {
    if ((e.target as Element).closest('#month-list-cta')) {
      openEventModal({ mode: 'create', date: state.cursor });
      return;
    }
    handleDayRowActivation(e);
  });
  rows.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    handleDayRowActivation(e, { keyboard: true });
  });
}
