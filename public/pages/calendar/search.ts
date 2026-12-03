/**
 * Event search (#471).
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { api } from '/api.js';
import { stagger } from '/utils/ux.js';
import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { localizeBirthdayEvent } from '/utils/birthday-event.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { searchEmptyEl } from '/utils/empty-state.js';
import { calHooks, calState, state } from './state.ts';
import type { CalendarEvent } from './state.ts';
import { localDate } from './dates.ts';
import { openEventDetail, renderAgendaEvent } from './detail.ts';
import { switchToDayView } from './period-title.ts';
import { agendaDayHeadHtml } from './views/agenda.ts';

// The icon library is a classic script (lucide.min.js) that sets window.lucide; this names
// the global for the checker. The declaration is erased, so the call below stays as it was.
declare const lucide: { createIcons(options?: { el?: Element | null }): void };

export function onCalendarSearchInput(raw: string | null | undefined): void {
  if (!String(raw ?? '').trim()) {
    closeCalendarSearch();
    return;
  }
  if (!calState.searchActive) {
    calState.searchActive  = true;
    calState.searchQuery   = '';
    calState.searchResults = [];
  }
  runCalendarSearch(raw);
}

export function closeCalendarSearch({ restoreView = true }: { restoreView?: boolean } = {}): void {
  if (!calState.searchActive) return;
  calState.searchActive  = false;
  calState.searchQuery   = '';
  calState.searchResults = [];
  // Das Feld leert sich mit (ein gefundener Termin, ein Ansichtswechsel):
  // ein stehender Begriff ueber der wiederhergestellten Ansicht behauptete
  // eine Suche, die nicht mehr laeuft.
  const input = calState._container?.querySelector?.<HTMLInputElement>('#cal-search-input');
  if (input && input.value) {
    input.value = '';
    const clear = input.closest('.page-search__control')?.querySelector<HTMLElement>('[data-page-search-clear]');
    if (clear) clear.hidden = true;
  }
  setSearchLive('');
  if (restoreView) calHooks.renderView!();
}

async function runCalendarSearch(raw: string | null | undefined): Promise<void> {
  if (!calState.searchActive) return;
  const q = String(raw ?? '').trim();
  calState.searchQuery = q;

  if (q.length < 2) {
    calState.searchResults = [];
    calState.searchTotal = 0;
    renderCalendarSearchState('hint');
    return;
  }

  renderCalendarSearchState('loading');
  try {
    const res = await api.get(`/calendar/search?q=${encodeURIComponent(q)}`);
    // Verworfen, wenn die Suche zwischenzeitlich geschlossen oder weitergetippt wurde.
    if (!calState.searchActive || calState.searchQuery !== q) return;
    calState.searchResults = (res.data ?? []).map(localizeBirthdayEvent);
    calState.searchTotal = Number.isFinite(res.total) ? res.total : calState.searchResults.length;
    renderCalendarSearchState(calState.searchResults.length ? 'results' : 'empty');
  } catch (err) {
    if (!calState.searchActive || calState.searchQuery !== q) return;
    console.warn('[Calendar] Suche fehlgeschlagen:', err);
    renderCalendarSearchState('error');
  }
}

// Aktualisiert die persistente sr-only-Live-Region in der Suchleiste. Bewusst
// getrennt von der sichtbaren Trefferliste, damit Screenreader Statuswechsel
// zuverlässig ansagen (ein bei jedem Render neu erzeugtes role=status wird oft
// nicht vorgelesen).
function setSearchLive(message: string): void {
  const live = calState._container!.querySelector<HTMLElement>('#cal-search-live');
  if (live) live.textContent = message;
}

function calendarSearchCountLabel(): string {
  return calState.searchTotal > calState.searchResults.length
    ? t('calendar.searchCountCapped', { shown: calState.searchResults.length, total: calState.searchTotal })
    : t('calendar.searchCount', { count: calState.searchResults.length });
}

type CalendarSearchKind = 'hint' | 'loading' | 'empty' | 'error' | 'results';

function renderCalendarSearchState(kind: CalendarSearchKind): void {
  const body = calState._container!.querySelector<HTMLElement>('#cal-body');
  if (!body) return;
  body.replaceChildren();

  if (kind === 'hint') {
    body.insertAdjacentHTML('beforeend', `
      <div class="cal-search-status">
        <i data-lucide="search" class="cal-search-status__icon" aria-hidden="true"></i>
        <p class="cal-search-status__text">${esc(t('calendar.searchHint'))}</p>
      </div>`);
    setSearchLive(t('calendar.searchHint'));
  } else if (kind === 'loading') {
    body.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 5, lines: 2 }));
    setSearchLive(t('common.loading'));
  } else if (kind === 'empty') {
    // DER EINE LEERZUSTAND DER SUCHE (R23, Critique G1/Q4): hier stand ein
    // Eigenbau mit eigenem Satz und einem zweiten "Neuer Termin" neben dem FAB.
    // Jetzt der Baustein: "Keine Treffer", der Begriff als Chip, "Suche
    // zuruecksetzen" - zurueck in die Ansicht, der Fokus zurueck ins Feld.
    // Der Satz mit dem Begriff bleibt der Live-Region (setSearchLive).
    body.appendChild(searchEmptyEl({
      query: calState.searchQuery,
      onReset: () => {
        closeCalendarSearch();
        calState._container?.querySelector?.<HTMLInputElement>('#cal-search-input')?.focus();
      },
    }));
    setSearchLive(t('calendar.searchEmpty', { query: calState.searchQuery }));
  } else if (kind === 'error') {
    body.insertAdjacentHTML('beforeend', `
      <div class="cal-search-status">
        <i data-lucide="alert-triangle" class="cal-search-status__icon cal-search-status__icon--error" aria-hidden="true"></i>
        <p class="cal-search-status__text">${esc(t('calendar.searchError'))}</p>
        <button class="btn btn--secondary" id="cal-search-retry">${esc(t('common.retry'))}</button>
      </div>`);
    body.querySelector('#cal-search-retry')?.addEventListener('click', () => runCalendarSearch(calState.searchQuery));
    setSearchLive(t('calendar.searchError'));
  } else if (kind === 'results') {
    renderCalendarSearchResults(body);
    setSearchLive(calendarSearchCountLabel());
  }

  if (window.lucide) lucide.createIcons({ el: body });
}

interface SearchDayGroup {
  date: string;
  events: CalendarEvent[];
}

function renderCalendarSearchResults(body: HTMLElement): void {
  // Treffer nach Tag gruppieren; der Endpoint liefert bereits chronologisch sortiert.
  const groups: SearchDayGroup[] = [];
  const byDate = new Map<string, SearchDayGroup>();
  for (const ev of calState.searchResults) {
    const d = localDate(ev.start_datetime);
    if (!byDate.has(d)) {
      const g: SearchDayGroup = { date: d, events: [] };
      byDate.set(d, g);
      groups.push(g);
    }
    byDate.get(d)!.events.push(ev);
  }

  body.insertAdjacentHTML('beforeend', `
    <div class="agenda-view page-scrollport cal-search-results" data-scroll-port="calendar-search" id="cal-search-results">
      <p class="cal-search-results__count" aria-hidden="true">${esc(calendarSearchCountLabel())}</p>
      ${groups.map(({ date, events }) => `
        <div class="agenda-day" data-date="${esc(date)}">
          <h2 class="agenda-day__header ${date === state.today ? 'agenda-day__header--today' : ''}">
            ${agendaDayHeadHtml(date)}
          </h2>
          <div class="row-carrier">${events.map((ev) => renderAgendaEvent(ev, date)).join('')}</div>
        </div>
      `).join('')}
    </div>
  `);

  const results = body.querySelector<HTMLElement>('#cal-search-results')!;
  // Traeger ist `#cal-body`: `#cal-search-results` entsteht mit jedem Tastendruck neu.
  stagger(results.querySelectorAll('.agenda-event'), { host: body });

  const activateResult = (evEl: HTMLElement) => {
    const ev = calState.searchResults.find((x) => String(x.id) === evEl.dataset.id);
    if (ev) openFoundEvent(ev);
  };
  results.addEventListener('click', (e) => {
    const evEl = (e.target as Element).closest<HTMLElement>('.agenda-event');
    if (evEl) activateResult(evEl);
  });
  results.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const evEl = (e.target as Element).closest<HTMLElement>('.agenda-event');
    if (!evEl) return;
    e.preventDefault();
    activateResult(evEl);
  });

  // Auf den nächsten kommenden Treffer scrollen - Vergangenes bleibt darüber
  // erreichbar, aber der Blick startet beim relevantesten (heute/zukünftig).
  const upcoming = groups.find((g) => g.date >= state.today);
  if (upcoming) {
    results.querySelector(`.agenda-day[data-date="${CSS.escape(upcoming.date)}"]`)
      ?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
}

// Öffnet einen gefundenen Termin im Kontext: springt in die Tagesansicht des
// Termindatums und zeigt das Detail-Popup (Fallback: Bearbeiten-Modal).
async function openFoundEvent(ev: CalendarEvent): Promise<void> {
  const date = localDate(ev.start_datetime);
  closeCalendarSearch({ restoreView: false });
  await switchToDayView(date);

  // Das Vorkommen AN DIESEM TAG, nicht das erste geladene der Serie (#1607):
  // das Ladefenster beginnt einen Tag vor dem angezeigten.
  const full = state.events.find((e) => e.id === ev.id && localDate(e.start_datetime) === date)
    || state.events.find((e) => e.id === ev.id) || ev;
  const idSel = `[data-id="${CSS.escape(String(ev.id))}"]`;
  const chip = calState._container!.querySelector<HTMLElement>(`${idSel}[data-occurrence="${CSS.escape(String(full.start_datetime ?? ''))}"]`)
    ?? calState._container!.querySelector<HTMLElement>(idSel);
  if (chip) {
    chip.scrollIntoView({ block: 'center', behavior: 'instant' });
    openEventDetail(full, chip);
  } else {
    openEventDetail(full);
  }
}
