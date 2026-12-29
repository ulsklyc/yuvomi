/**
 * The cycle area: loading, the shell and its wiring.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { api } from '/api.js';
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { toLocalDateKey, parseLocalDateKey, todayKey } from '/shared/date.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { personSwitcherMarkup } from '/utils/health-person-switcher.ts';
import { predictCycle } from '/shared/health-cycle/prediction.ts';
import { pmsWindow } from '/shared/health-cycle/calendar.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { healthState } from '../state.ts';
import { mountAreaLoadError } from '../common.ts';
import { cycle, cycleOpenPeriod, currentCycleReader, cycleSettings, isOwnCycleView } from './cycle-model.ts';
import type { CyclePrediction } from './cycle-model.ts';
import type { CycleSettingsRow } from '../types.ts';
import { cycleCanEdit, readOnly } from '../access.ts';
import { readOnlyBannerMarkup, wirePersonSwitcher, wireTablistKeys } from '../ui-parts.ts';
import { visibleRows } from '../undo-delete.ts';
import { reportError } from '../reload.ts';
import { openPeriodModal } from '../dialogs/period.ts';
import { openCycleImportModal } from '../dialogs/cycle-import.ts';
import { openDayLogModal } from '../dialogs/day-log.ts';
import { openCycleSettingsModal } from '../dialogs/cycle-settings.ts';
import { refreshHealthFab } from '../fab.ts';
import { drawHealthCharts } from './vitals-cards.ts';
import { adoptSessionPerson, beginPersonRead, loadHealthMembers } from './vitals.ts';
import { cycleTrendsMarkup } from './cycle-trends.ts';
import { cycleCalendarMarkup } from './cycle-calendar.ts';
import { cycleBubbleMarkup, cyclePregnancyMarkup, cycleRingLegendMarkup, cycleRingMarkup, cycleStatsMarkup } from './cycle-bubble.ts';
import { cycleFooterMarkup, cycleHistoryMarkup } from './cycle-history.ts';
import { feedbackScope, showToast } from '/utils/toast-show.ts';
import { navigate } from '/shell/navigation.ts';

export function maybeMountCycle(activeRoute: string) {
  if (activeRoute !== '/health/cycle') return;
  const root = healthState._container?.querySelector<HTMLElement>('[data-cycle-root]');
  if (!root) return;
  adoptSessionPerson(cycle);
  if (cycle.root === root && cycle.loaded) return;
  cycle.root = root;
  mountCycle();
}

function cycleSkeletonMarkup() {
  // Skeleton statt Spinner/Text: spiegelt die Hero-Silhouette (Ring + Statistik),
  // damit der Layout-Sprung beim Laden ausbleibt (Product-Register).
  return html`
    <div class="cycle-skeleton" aria-hidden="true">
      <div class="cycle-skeleton__ring skeleton"></div>
      <div class="cycle-skeleton__side">
        <div class="skeleton skeleton-line skeleton-line--title"></div>
        <div class="skeleton skeleton-line skeleton-line--medium"></div>
        <div class="skeleton skeleton-line skeleton-line--short"></div>
      </div>
    </div>`;
}

async function mountCycle() {
  draw(cycle.root!, html`<div class="health-cycle__loading" role="status">
    <span class="sr-only">${t('common.loading')}</span>
    ${cycleSkeletonMarkup()}
  </div>`);

  try {
    await loadHealthMembers(cycle, healthState.healthUser);
    const current = await loadCycle();
    cycle.loaded = true;
    if (!current) return;
    cycle.error = false;
  } catch (err) {
    console.error('[Health] cycle mount error:', err);
    cycle.error = err;
  }
  cycle.loaded = true;
  renderCycleShell();
  openCycleSettingsFromQuery();
}

/**
 * `/health/cycle?open=settings` oeffnet die Zyklus-Einstellungen (Critique R21,
 * D7): der Weg aus dem Gesundheitsblatt der Einstellungen und aus deren Suche.
 * Der Parameter verlaesst die Adresse vor dem Dialog, ohne eigenen Eintrag -
 * sonst ginge der Dialog bei jedem Neuladen und Zurueck wieder auf (dieselbe
 * Regel wie `?open=` der Geburtstage). Nur in der eigenen, beschreibbaren
 * Ansicht: openCycleSettingsModal fragt den Riegel selbst noch einmal.
 */
function openCycleSettingsFromQuery({ loc = window.location } = {}) {
  const params = new URLSearchParams(loc.search ?? '');
  if (params.get('open') !== 'settings') return false;
  params.delete('open');
  const rest = params.toString();
  // `path` zieht mit: Zurueck liest den Eintrag vor der Adresse (shell/router/global-events.ts).
  const url = `${loc.pathname}${rest ? `?${rest}` : ''}${loc.hash ?? ''}`;
  history.replaceState({ ...history.state, path: url }, '', url);
  if (cycle.error || !isOwnCycleView() || !cycleCanEdit()) return false;
  openCycleSettingsModal();
  return true;
}

/** @returns false when a newer read or another person came meanwhile; the newer read draws */
async function loadCycle() {
  const query = cycle.personId ? `?user_id=${encodeURIComponent(cycle.personId)}` : '';
  const isCurrent = beginPersonRead(cycle);
  let periodsRes, logsRes;
  try {
    [periodsRes, logsRes] = await Promise.all([
      api.get(`/health/cycle/periods${query}`),
      api.get(`/health/cycle/logs${query}`),
    ]);
  } catch (err) {
    if (!isCurrent()) return false;
    throw err;
  }
  if (!isCurrent()) return false;
  cycle.periods = visibleRows('cyclePeriods', periodsRes.data);
  cycle.logs = visibleRows('cycleLogs', logsRes.data);
  // Einstellungen (und damit persönliche Vorhersage-Parameter) nur in der eigenen
  // Ansicht; für fremde Personen greifen die aus deren Historie abgeleiteten Werte.
  if (isOwnCycleView()) {
    let settings = {} as CycleSettingsRow;
    try { settings = (await api.get('/health/cycle/settings')).data || {}; }
    catch { /* the defaults */ }
    if (!isCurrent()) return false;
    cycle.settings = settings;
  } else {
    cycle.settings = null;
  }
  return true;
}

async function switchCyclePerson() {
  cycle.anchor = todayKey();
  cycle.likelihoodSymptom = null;
  try { if (!await loadCycle()) return; cycle.error = false; }
  catch (err) { console.error('[Health] cycle load error:', err); cycle.error = err; }
  renderCycleShell();
}

export async function reloadCycle() {
  try { if (!await loadCycle()) return; cycle.error = false; }
  catch (err) { console.error('[Health] cycle reload error:', err); cycle.error = err; }
  renderCycleShell();
}

function stepCycleMonth(dir: number) {
  const d = parseLocalDateKey(`${cycle.anchor.slice(0, 7)}-01`);
  d.setMonth(d.getMonth() + dir);
  cycle.anchor = toLocalDateKey(d);
}

export function renderCycleShell() {
  if (!cycle.root?.isConnected) return;
  cycle.root.replaceChildren();

  if (cycle.error) {
    mountAreaLoadError(cycle, 'cycle', mountCycle);
    return;
  }

  const own = isOwnCycleView();
  // ZWEI FRAGEN, GETRENNT GEHALTEN (#1265): `own` entscheidet, was diese Person
  // SEHEN darf (Intimitaets-Marker, PMS-Fenster, Schwangerschafts-Hero), `darf`
  // zusaetzlich, ob sie hier schreiben darf. Bei `health: read` bleibt die
  // eigene Ansicht also vollstaendig lesbar, nur die Handlungen fallen weg.
  const darf = cycleCanEdit();
  // dayLogs mitgeben: Phase 3, ein bestätigter Temperaturanstieg im laufenden
  // Zyklus ersetzt das kalendarische Eisprungdatum (siehe predictCycle()-Doku).
  const prediction = predictCycle(cycle.periods, cycleSettings(), todayKey(), cycle.logs) as CyclePrediction;

  const reader = currentCycleReader();

  // EINMAL pro Render berechnet (vorher zweimal - einmal
  // in der Bubble, einmal im Kalender, macht zusammen ~21 redundante volle
  // Symptom-Historie-Scans) UND NUR in der eigenen Ansicht. cycleSettings()
  // liefert für eine fremde Person ohnehin {} zurück (s. dort) - der Opt-out
  // (show_pms=0) und die luteal_length gehören aber der BEOBACHTETEN Person,
  // nicht der betrachtenden; ohne diese Own-Gate wuerde die Fremdansicht ein
  // PMS-Muster zeigen, dessen Opt-out gar nicht abgefragt werden konnte -
  // dieselbe Konsens-/Datenschutz-Logik wie beim Intimitäts-Marker (own-gated
  // in cycleCalendarMarkup()), hier nur zusätzlich vor der Berechnung selbst
  // statt erst vor der Anzeige.
  const pms = own ? pmsWindow(cycle.logs, cycle.periods, cycleSettings(), todayKey(), reader) : null;

  const persons = html`
    ${foreign(personSwitcherMarkup(cycle.members, cycle.personId, cycle.meId,
      { menuId: 'health-person-menu-cycle', label: t('health.cycle.personsLabel') }))}
    ${readOnlyBannerMarkup(cycle.members, cycle.personId, own, cycle.meId)}`;

  // Schwangerschafts-Modus: Vorhersagen sind pausiert — statt Ring/Prognose wird
  // der Schwangerschafts-Status gezeigt. Logging, Kalender (ohne Projektion) und
  // Historie bleiben verfügbar; ohne Perioden-Historie entfällt nur die Historie.
  if (prediction.isPregnant) {
    draw(cycle.root, html`
      ${persons}
      ${own ? cycleBubbleMarkup(prediction, pms, darf, { reader }) : nothing}
      ${cyclePregnancyMarkup(prediction, darf)}
      ${darf ? cycleTodayActionsMarkup(true) : nothing}
      ${cyclePairMarkup(cycleCalendarMarkup(own, pms, darf, reader), prediction.hasData ? cycleTrendsMarkup(reader) : nothing)}
      ${prediction.hasData ? cycleHistoryMarkup(darf) : nothing}
      ${cycleFooterMarkup(darf)}
    `);
    wireCycle();
    refreshHealthFab();
    return;
  }

  if (!prediction.hasData) {
    draw(cycle.root, html`
      ${persons}
      ${foreign(emptyStateHTML({
    icon: 'droplet',
    title: t('health.cycle.emptyTitle'),
    description: t('health.cycle.emptyDesc'),
    // DER LEERZUSTAND TRAEGT DIE AKTION (R22, D12): Glyphe, Titel, Satz,
    // Aktion - wie jeder leere Bereich. Seit R24 (E9) steht hier auch der FAB
    // („+ Tag"); das Nachtragen ist die andere Handlung und steht deshalb
    // sekundaer daneben - nie zwei Primaere in einer Ansicht (R23 D14).
    action: darf ? { label: t('health.cycle.add'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'cycle-add-period' } } : undefined,
  }))}`);
    wireCycle();
    refreshHealthFab();
    return;
  }

  // DIE HEUTE-KARTE STEHT SCHMAL VOR DEN KENNZAHLEN (R17 Schritt 5, Critique
  // 2026-10-07 A6 P1). Gemessen 390x844: sie begann bei y 667 und war 161px
  // hoch - "Tag protokollieren" lag bei y 768 unter der Navigation (ab 768).
  // Unter 640px steht der Kopfbereich als Spalte; dort kommt die Karte direkt
  // nach dem Ring, vor die Kacheln. Im MARKUP an der Stelle, an der sie zu
  // sehen ist (Tab-Folge = Bild, kein `order`); darueber bleibt sie unter der
  // Legende, wo sie stand. watchCycleTodayPlace() zeichnet beim Wechsel der
  // Breite neu.
  const todayLeads = cycleTodayLeads();
  watchCycleTodayPlace();
  draw(cycle.root, html`
    ${persons}
    ${own ? cycleBubbleMarkup(prediction, pms, darf, { withRing: true, reader }) : nothing}
    <div class="cycle-hero">
      ${cycleRingMarkup(prediction)}
      ${/* DIE LEGENDE STEHT AM RING, DEN SIE ERKLAERT (R21 S7, Critique a5):
            schmal kamen Heute-Karte und vier Kennzahlen dazwischen, und die
            Legende stand 486px unter dem Ring (390px). Dort steht sie jetzt
            direkt darunter - im Markup, damit die Tab-Folge dem Bild folgt. */ nothing}
      ${todayLeads ? cycleRingLegendMarkup(prediction) : nothing}
      ${darf && todayLeads ? cycleTodayActionsMarkup() : nothing}
      <div class="cycle-hero__side">
        ${cycleStatsMarkup(prediction)}
      </div>
    </div>
    ${todayLeads ? nothing : cycleRingLegendMarkup(prediction)}
    ${darf && !todayLeads ? cycleTodayActionsMarkup() : nothing}
    ${cyclePairMarkup(cycleCalendarMarkup(own, pms, darf, reader), cycleTrendsMarkup(reader))}
    ${cycleHistoryMarkup(darf)}
    ${cycleFooterMarkup(darf, prediction)}
  `);
  wireCycle();
  refreshHealthFab();
}

/* KALENDER UND TRENDS NEBENEINANDER, WO ES PASST (Re-Critique 2026-09-27, C7).
 * Die Detailspalte ist bei 1440px 844px breit; der Kalender braucht davon 472,
 * und die Trends standen darunter ueber die volle Breite - der Monat und sein
 * Verlauf lagen einen Bildschirm auseinander. Ab der Breite, in der beide ihr
 * Mindestmass haben (health.css, @container cycle-pair), stehen sie
 * nebeneinander; darunter bleibt es beim Stapel. Ohne Trends (zu wenige
 * Zyklen) gibt es kein Paar - eine leere Spalte waere Platz ohne Aussage. */
export function cyclePairMarkup(calendar: Markup, trends: Markup) {
  if (trends === nothing) return calendar;
  return html`
    <div class="cycle-pair">
      <div class="cycle-pair__cols">${calendar}${trends}</div>
    </div>`;
}

/** Dieselbe Schwelle, an der `.cycle-hero` zur Spalte wird (health.css). */
const CYCLE_TODAY_LEADS_QUERY = '(max-width: 639px)';

function cycleTodayLeads() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia(CYCLE_TODAY_LEADS_QUERY).matches;
}

/* EIN Zuhoerer fuer die Lebenszeit des Moduls: er zeichnet nur, solange die
 * Zyklus-Flaeche im Dokument haengt (renderCycleShell prueft das selbst). */
function watchCycleTodayPlace() {
  if (healthState.cycleTodayMedia || typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  healthState.cycleTodayMedia = window.matchMedia(CYCLE_TODAY_LEADS_QUERY);
  healthState.cycleTodayMedia.addEventListener?.('change', () => renderCycleShell());
}

export function cycleTodayActionsMarkup(pregnant = false) {
  const open = cycleOpenPeriod();
  // Im Schwangerschafts-Modus keine „Periode starten/beenden"-Aktion anbieten —
  // nur das Tages-Protokoll bleibt (z. B. für Schmierblutungen/Symptome), und
  // das traegt seit R24 der FAB („+ Tag"). Die Karte faellt dann weg.
  if (pregnant) return nothing;
  // EIN PRIMAER JE ANSICHT (R24, E9): der FAB ist der Primaer des Bereichs,
  // „Periode gestartet" steht hier sekundaer wie sein Gegenstueck „beendet".
  // „Tag protokollieren" stand als dritter Knopf daneben - das ist jetzt der FAB.
  const action = open
    ? html`<button class="btn btn--secondary" data-action="cycle-end-period"><i data-lucide="check" aria-hidden="true"></i>${t('health.cycle.today.endPeriod')}</button>`
    : html`<button class="btn btn--secondary" data-action="cycle-start-period"><i data-lucide="droplet" aria-hidden="true"></i>${t('health.cycle.today.startPeriod')}</button>`;
  return html`
    <div class="cycle-today">
      <span class="cycle-today__label">${t('health.cycle.today.title')}</span>
      <div class="cycle-today__actions">
        ${action}
      </div>
    </div>`;
}

export async function cycleStartPeriodToday() {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const today = todayKey();
  // Die Quittung kommt nach der Anfrage - nie im naechsten Modul (R24).
  const scope = feedbackScope();
  try {
    await api.post('/health/cycle/periods', { start_date: today });
    cycle.anchor = today;
    showToast(t('health.cycle.today.startedToast'), 'success', 3000, null, { scope });
    await reloadAfterSave(() => reloadCycle());
  } catch (err) {
    console.error('[Health] cycle start error:', err);
    reportError(err, 'health.cycle.saveError', reloadCycle, { fromDialog: false });
  }
}

export async function cycleEndPeriodToday() {
  if (readOnly()) return;  // #1265, dritte Linie: auch ein Aufruf ohne Knopf endet hier
  const open = cycleOpenPeriod();
  if (!open) { showToast(t('health.cycle.today.noOpenPeriod'), 'info'); return; }
  const scope = feedbackScope();
  try {
    await api.patch(`/health/cycle/periods/${open.id}`, { end_date: todayKey() });
    showToast(t('health.cycle.today.endedToast'), 'success', 3000, null, { scope });
    await reloadAfterSave(() => reloadCycle());
  } catch (err) {
    console.error('[Health] cycle end error:', err);
    reportError(err, 'health.cycle.saveError', reloadCycle, { fromDialog: false });
  }
}

// --------------------------------------------------------
// Verdrahtung
// --------------------------------------------------------

export function wireCycle() {
  drawHealthCharts(cycle.root, 'health-cycle');
  wireTablistKeys(cycle.root);
  installPopoverMenus(cycle.root!);
  wirePersonSwitcher(cycle, switchCyclePerson);

  cycle.root!.querySelectorAll<HTMLElement>('[data-cycle-month]').forEach((btn) =>
    btn.addEventListener('click', () => { stepCycleMonth(Number(btn.dataset.cycleMonth)); renderCycleShell(); }));

  // Symptom-Wahrscheinlichkeits-Chip (Phase 4e): erneutes Antippen des schon
  // gewaehlten Chips waehlt ab (Overlay aus) - dieselbe Toggle-Geste wie ein
  // aktiver Filter, kein Extra-"Zuruecksetzen"-Knopf noetig. Reine Anzeige,
  // deshalb steht er VOR dem Riegel: auch ein Nur-lesen-Mitglied darf sein
  // Muster ein- und ausblenden.
  cycle.root!.querySelectorAll<HTMLElement>('[data-likelihood-symptom]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const key = btn.dataset.likelihoodSymptom!;
      cycle.likelihoodSymptom = cycle.likelihoodSymptom === key ? null : key;
      renderCycleShell();
    }));

  // DER RIEGEL VOR DER ERSTEN SCHREIBENDEN VERDRAHTUNG (#1265). Alles darueber
  // liest (Monatswechsel, Personenwechsel, Tastatur); alles darunter oeffnet
  // einen Dialog oder bucht. Bei `health: read` haengt daran gar kein Listener
  // mehr - das Markup traegt die Knoepfe ohnehin nicht, und ein Knoten aus
  // einem aelteren Render faende zusaetzlich readOnlyLatch().
  if (readOnly()) return;

  cycle.root!.querySelectorAll<HTMLElement>('[data-cycle-day]').forEach((btn) =>
    btn.addEventListener('click', () => openDayLogModal(btn.dataset.cycleDay!)));

  cycle.root!.querySelectorAll<HTMLElement>('[data-cycle-edit]').forEach((btn) =>
    btn.addEventListener('click', () => {
      const p = cycle.periods.find((x) => x.id === Number(btn.dataset.cycleEdit));
      if (p) openPeriodModal(p);
    }));

  cycle.root!.querySelectorAll('[data-action="cycle-add-period"]').forEach((btn) =>
    btn.addEventListener('click', () => openPeriodModal(null)));
  cycle.root!.querySelector('[data-action="cycle-start-period"]')?.addEventListener('click', () => cycleStartPeriodToday());
  cycle.root!.querySelector('[data-action="cycle-end-period"]')?.addEventListener('click', () => cycleEndPeriodToday());
  cycle.root!.querySelector('[data-action="cycle-settings"]')?.addEventListener('click', () => openCycleSettingsModal());
  cycle.root!.querySelector('[data-action="cycle-import"]')?.addEventListener('click', () => openCycleImportModal());
  cycle.root!.querySelector<HTMLElement>('[data-cycle-feed-link]')?.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
    event.preventDefault();
    navigate((event.currentTarget as HTMLElement).getAttribute('href')!);
  });

  // C-1: "Heute"-Einblendung - eigene data-action-Namen (siehe cycleBubbleMarkup()),
  // ruft aber dieselben Funktionen wie die bestehende Aktionsleiste auf, keine
  // zweite Speicher-/Navigationslogik.
  cycle.root!.querySelector('[data-action="cycle-bubble-start-period"]')?.addEventListener('click', () => cycleStartPeriodToday());
  // Dieselbe Funktion wie der "Periode beenden"-Knopf
  // der Aktionsleiste, nur unter einem eigenen data-action-Namen (derselbe
  // Grund wie bei cycle-bubble-start-period oben - kein geteilter Listener).
  cycle.root!.querySelector('[data-action="cycle-bubble-end-period"]')?.addEventListener('click', () => cycleEndPeriodToday());
  cycle.root!.querySelector('[data-action="cycle-bubble-log-today"]')?.addEventListener('click', () => openDayLogModal(todayKey()));

}
