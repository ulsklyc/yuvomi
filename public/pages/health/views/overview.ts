/**
 * The overview area: loading, the shell and its wiring.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { expandIn } from '/utils/collapse.ts';
import { addLocalDays, todayKey } from '/shared/date.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { personSwitcherMarkup } from '/utils/health-person-switcher.ts';
import { readHealthPerson, readHealthPersonParam } from '/utils/health-person.ts';
import { vitalsPath } from '/utils/health-vitals-window.ts';
import { healthState } from '../state.ts';
import { areaLoadingMarkup, mountAreaLoadError } from '../common.ts';
import { isPhone } from '../charts.ts';
import { canEditFor, readOnly } from '../access.ts';
import { OVERVIEW_ADHERENCE_DAYS, OVERVIEW_EXPORT_DAYS, overview } from './overview-model.ts';
import { loadHealthSummary, overviewVitals, readRoute, readSummary, type AreaRead } from '../summary.ts';
import { disclaimerMarkup, readOnlyBannerMarkup, wirePersonSwitcher, wireTablistKeys } from '../ui-parts.ts';
import { vitals } from '../vitals-state.ts';
import { beginLoad, visibleRows } from '../undo-delete.ts';
import { syncHoists, syncPriorityRegion } from '../detail-chrome.ts';
import { applyOverviewStatuses, maybeRevealAreaStatuses } from '../area-status.ts';
import { refreshHealthFab } from '../fab.ts';
import { adoptSessionPerson, beginPersonRead, chosenPerson, loadHealthMembers } from './vitals.ts';
import { doseAttempts, prnListMarkup, prnMeds } from './meds-doses.ts';
import { medsWithPlansPath, splitMedPlans, wirePrn, withoutPendingSchedules } from './meds.ts';
import { handleOverviewDose, overviewAdherenceMarkup, overviewBriefMarkup, overviewCard, overviewCycleTileMarkup, overviewDueMarkup, overviewUpcomingMarkup, overviewVitalsMarkup } from './overview-tiles.ts';
import { navigate } from '/shell/navigation.ts';

export function maybeMountOverview(activeRoute: string) {
  if (activeRoute !== '/health') return;
  const root = healthState._container?.querySelector<HTMLElement>('[data-overview-root]');
  if (!root) return;
  adoptSessionPerson(overview);
  if (overview.root === root && overview.loaded) return;
  overview.root = root;
  mountOverview();
}

async function mountOverview() {
  draw(overview.root!, areaLoadingMarkup('overview', 'list'));

  let current = false;
  try {
    const today = todayKey();
    overview.exportRange = { from: addLocalDays(today, -(OVERVIEW_EXPORT_DAYS - 1)), to: today };
    // EINE WELLE STATT ZWEI (Critique R18). Die Mitgliederliste bestimmt die
    // gezeigte Person nur, wenn noch keine feststeht und auch die eigene nicht
    // bekannt ist (loadHealthMembers). Sonst haengt loadOverview() nicht an ihr -
    // die Person steht dann hier schon fest, und beide laufen gleichzeitig.
    // Nennt die Adresse (`?person=`) oder die Sitzung eine fremde Person und
    // kennt die Uebersicht ihre
    // Mitglieder noch nicht, erst die Liste: nur gegen sie laesst sich die
    // Person pruefen (pickHealthPerson), bevor ihre Daten geladen werden.
    const named = [readHealthPersonParam(globalThis.location?.search), readHealthPerson(overview.meId)];
    const unchecked = named.some((id) => id != null && id !== overview.meId);
    const person = overview.members.length
      ? chosenPerson(overview)
      : (unchecked ? null : overview.meId);
    if (person) {
      overview.personId = person;
      [, current] = await Promise.all([loadHealthMembers(overview, healthState.healthUser), loadOverview(entryRead)]);
      // The address named somebody else while the list was read (#4145).
      if (!current && overview.personId !== person) current = await loadOverview(entryRead);
    } else {
      await loadHealthMembers(overview, healthState.healthUser);
      current = await loadOverview(entryRead);
    }
    overview.loaded = true;
    if (!current) return;
    overview.error = false;
  } catch (err) {
    console.error('[Health] overview mount error:', err);
    overview.error = err;
  }
  overview.loaded = true;
  renderOverviewShell();
}

/** Entering reads the overview from the summary (#2360), the request the area list shares. */
function entryRead(): AreaRead {
  const ownView = overview.personId === overview.meId;
  const areas = ownView
    ? undefined
    : ['vitals', 'medications', ...(healthState.cycleEnabled ? ['cycle_periods', 'cycle_logs'] : [])];
  return readSummary(loadHealthSummary(overview.personId, { fresh: true, areas }));
}

/** @returns false when a newer read or another person came meanwhile; the newer read draws */
async function loadOverview(source?: () => AreaRead) {
  const startedAt = Date.now();
  const scheduleLoad = beginLoad('medSchedules');
  // After the two lines above: the summary request leaves here.
  const read = source ? source() : readRoute;
  const query = overview.personId ? `?user_id=${encodeURIComponent(overview.personId)}` : '';

  // Nur laden, wenn der Zyklus-Tab fuer DIESEN Betrachter ueberhaupt
  // erreichbar waere (cycleEnabled, siehe Dateikopf) - sonst zwei zusaetzliche
  // Anfragen fuer eine Kachel, die renderOverviewShell() ohnehin nie zeigt.
  // Einstellungen (privat) nur in der eigenen Ansicht, exakt wie loadCycle()
  // im Zyklus-Tab selbst - fuer eine fremde Person bleibt es bei der aus
  // ihrer Perioden-Historie abgeleiteten Standardvorhersage.
  const ownView = overview.personId === overview.meId;
  const empty = { data: [] };

  // EINE WELLE (Critique R18). Vitalwerte, Medikamente und die drei
  // Zyklus-Abrufe haengen nicht voneinander ab, liefen aber in drei Wellen
  // hintereinander (gemessen am gedrosselten Telefon: 1698, 1880, 2055 ms nach
  // dem Start, je rund 175 ms Rundreise). WER was laden darf, entscheidet
  // weiter dieselbe Regel wie oben - sie waehlt nur noch, welche Abrufe in der
  // Welle stehen. Ein Fehler bei den Einstellungen bleibt folgenlos (leere
  // Einstellungen), jeder andere bricht das Laden ab wie vorher.
  const isCurrent = beginPersonRead(overview);
  const answers = await Promise.all([
    // The month the tiles draw, and per type the latest reading and the one before.
    read('vitals', vitalsPath(overview.personId, overviewVitals())),
    read('medications', medsWithPlansPath(query, OVERVIEW_ADHERENCE_DAYS)),
    healthState.cycleEnabled ? read('cycle_periods', `/health/cycle/periods${query}`) : empty,
    healthState.cycleEnabled ? read('cycle_logs', `/health/cycle/logs${query}`) : empty,
    healthState.cycleEnabled && ownView
      ? read('cycle_settings', '/health/cycle/settings').then((res) => res.data || {}, () => ({}))
      : null,
  ]).catch((err) => {
    if (isCurrent()) throw err;
    return null;
  });
  if (!answers || !isCurrent()) return false;
  const [vRes, mRes, cpRes, clRes, cycleSettings] = answers;
  overview.vitals = vRes.data || [];
  overview.vitalUnits = vRes.unit_counts ?? null;
  const medPlans = splitMedPlans(mRes.data, OVERVIEW_ADHERENCE_DAYS);
  overview.meds = medPlans.list;
  overview.schedulesByMed = withoutPendingSchedules(medPlans.schedulesByMed, scheduleLoad);
  // Ein Dosis-Eintrag in der Loeschfrist fehlt auch hier (R23 S11, Rest aus
  // S4): reloadMedViews zeichnet die Uebersicht neu, und der Server kennt den
  // Eintrag noch - er stand fuenf Sekunden weiter in Zaehlern und Liste.
  overview.logsByMed = Object.fromEntries(Object.entries(medPlans.logsByMed)
    .map(([id, rows]) => [id, visibleRows('medLogs', rows)]));
  overview.cyclePeriods = cpRes.data || [];
  overview.cycleLogs = clRes.data || [];
  overview.cycleSettings = cycleSettings;

  doseAttempts.confirmedBy(startedAt, overview.meds.map((m) => m.id));
  return true;
}

async function switchOverviewPerson() {
  try {
    if (!await loadOverview()) return;
    overview.error = false;
  } catch (err) {
    console.error('[Health] overview load error:', err);
    overview.error = err;
  }
  renderOverviewShell();
}

export async function reloadOverview() {
  try {
    if (!await loadOverview()) return;
    overview.error = false;
  } catch (err) {
    console.error('[Health] overview reload error:', err);
    overview.error = err;
  }
  renderOverviewShell();
}

export function renderOverviewShell() {
  if (!overview.root?.isConnected) return;
  overview.root.replaceChildren();

  if (overview.error) {
    mountAreaLoadError(overview, 'overview', mountOverview);
    // Es kommt nichts mehr, das vor die Liste zieht - das Skelett geht.
    healthState._priorityPending = false;
    syncPriorityRegion();
    maybeRevealAreaStatuses();
    return;
  }

  draw(overview.root, html`
    ${foreign(personSwitcherMarkup(overview.members, overview.personId, overview.meId,
      { menuId: 'health-person-menu-overview', label: t('health.overview.personsLabel') }))}
    ${readOnlyBannerMarkup(overview.members, overview.personId, canEditFor(overview.personId, overview.meId), overview.meId)}
    ${overviewBriefMarkup()}
    ${overviewGridMarkup()}
    ${disclaimerMarkup()}
  `);
  wireOverview();
  applyOverviewStatuses();
  maybeRevealAreaStatuses();
  syncHoists();
  // Das Erfassen-Menue am FAB kennt jetzt Person und Recht (R24, E9).
  refreshHealthFab();
}

/**
 * Die Karten der Uebersicht.
 *
 * OHNE EXPORT-KARTE (Critique 2026-10-05, R16). Der CSV-Export stand als
 * 374px hohe Karte am Ende der Uebersicht - mobil also am Ende einer 2711px
 * langen Startseite, vor der Bereichsliste eines jeden, der nie exportiert.
 * Er ist ein Werkzeug des Moduls, kein Wert des Tages, und steht deshalb im
 * Kopf (`healthToolsHtml`, `openHealthExport`) - auf jeder Breite.
 */
export function overviewGridMarkup({ phone = isPhone() } = {}) {
  const due = overviewCard('calendar-check', 'health.overview.dueToday.title', overviewDueMarkup(), 'due');
  /* "SCHNELL ERFASSEN" IST WEG (R24, E9; Critique G5 P1-1). Die Karte bot
   * Messwert, Training und Einnahme - dieselben Wege wie das Menue am FAB
   * „+ Erfassen", zwei Anlegewege auf einer Seite. Erfasst wird ueber den FAB. */
  /* AM TELEFON NENNT DIE KARTE, WAS SIE ZEIGT (R24, Critique G5 P2-7): dort
   * stehen nur die zwei zuletzt gemessenen Werte, „Letzte Vitalwerte"
   * versprach alle neun. */
  const vitalsCard = overviewCard('activity', phone ? 'health.overview.vitals.recentTitle' : 'health.overview.vitals.title',
    overviewVitalsMarkup(), 'vitals', { action: 'ov-go-vitals' });
  const prnHtml = prnMeds('overview').length
    ? overviewCard('pill', 'health.meds.prn.title', prnListMarkup('overview'), 'prn') : nothing;
  const adherence = { title: t('health.overview.adherence.title'), html: overviewCard('trending-up', 'health.overview.adherence.title', overviewAdherenceMarkup()) };
  const cycleHtml = overviewCycleTileMarkup();
  const cycleTile = cycleHtml !== nothing ? { title: t('health.cycle.status.nextPeriod'), html: cycleHtml } : null;
  const reminders = { title: t('health.overview.reminders.title'), html: overviewCard('bell', 'health.overview.reminders.title', overviewUpcomingMarkup()) };

  if (!phone) {
    // Breit: alle Karten, in der bisherigen Reihenfolge.
    return html`
    <div class="health-overview__grid">
      ${due}
      ${prnHtml}
      ${adherence.html}
      ${vitalsCard}
      ${cycleTile?.html ?? nothing}
      ${reminders.html}
    </div>`;
  }

  // Titel und Markup zusammen: die Zeile nennt, was hinter ihr liegt.
  const rest = [adherence, cycleTile, reminders].filter(Boolean) as Array<{ title: string; html: Markup }>;

  /* TELEFON: WAS HEUTE ANSTEHT ZUERST, DER REST HINTER EINER ZEILE (R16, R24).
   * Die Wurzel des Moduls IST dort die Uebersicht - „Heute faellig" und
   * „Bei Bedarf" ziehen vor die Bereichsliste (health-hoist.js), beides ist,
   * was man heute einnimmt (R24, Critique G5 P2-7: „Bei Bedarf" lag mit
   * seinem Ring in der Falte). Der Bereichsliste folgen die zwei zuletzt
   * gemessenen Werte (der Titel fuehrt zu allen) und EINE Zeile, die den Rest
   * aufklappt und nennt, was sie haelt. Die Reihenfolge im Baum ist die im
   * Bild, damit der Fokus dem Auge folgt. */
  const open = overview.moreExpanded;
  return html`
    <div class="health-overview__grid">
      ${due}
      ${prnHtml}
      ${vitalsCard}
      <div class="row-divided health-vitals__more-list health-overview__more-list">
        <button type="button" class="health-vitals__more-row health-overview__more-toggle"
                aria-expanded="${open ? 'true' : 'false'}" aria-controls="health-overview-more">
          <span class="health-vitals__more-text">
            <span class="health-vitals__more-title">${t('health.overview.moreTitle')}</span>
            <span class="health-vitals__more-names">${rest.map((card) => card.title).join(', ')}</span>
          </span>
          <i data-lucide="chevron-down" class="icon-sm health-vitals__more-chevron" aria-hidden="true"></i>
        </button>
      </div>
      <div class="health-overview__more" id="health-overview-more" ?hidden=${!open}>
        ${rest.map((card) => card.html)}
      </div>
    </div>`;
}

export function wireOverview() {
  wireTablistKeys(overview.root);
  installPopoverMenus(overview.root!);
  wirePersonSwitcher(overview, switchOverviewPerson);

  // Kein `return` als Riegel: dieser Tab mischt lesende und schreibende
  // Verdrahtungen (Kachel-Navigation, Tabwechsel und die Export-Zeitraeume
  // lesen), deshalb stehen die drei schreibenden Bloecke je in einer Bedingung
  // (#1265).
  // Ausserhalb der Bedingung, aus demselben Grund wie in wireMeds(): der
  // Bedarfs-Countdown ist Auskunft und braucht seinen Ticker auch ohne Recht.
  wirePrn(overview.root!);

  if (!readOnly()) {
    overview.root!.querySelectorAll<HTMLButtonElement>('[data-ov-dose-take]').forEach((btn) =>
      btn.addEventListener('click', () => handleOverviewDose(btn, 'take')));
    overview.root!.querySelectorAll<HTMLButtonElement>('[data-ov-dose-skip]').forEach((btn) =>
      btn.addEventListener('click', () => handleOverviewDose(btn, 'skip')));
  }

  overview.root!.querySelectorAll<HTMLElement>('[data-vital-nav]').forEach((card) =>
    card.addEventListener('click', () => {
      vitals.selectedType = card.dataset.vitalNav!;
      navigate('/health/vitals');
    }));

  overview.root!.querySelector('[data-action="ov-go-cycle"]')
    ?.addEventListener('click', () => navigate('/health/cycle'));
  overview.root!.querySelector('[data-action="ov-go-vitals"]')
    ?.addEventListener('click', () => navigate('/health/vitals'));

  // Telefon: "Alle Werte anzeigen" - derselbe Schalter wie "Weitere Messwerte".
  const moreToggle = overview.root!.querySelector('.health-overview__more-toggle');
  const more = overview.root!.querySelector<HTMLElement>('#health-overview-more');
  moreToggle?.addEventListener('click', () => {
    overview.moreExpanded = !overview.moreExpanded;
    moreToggle.setAttribute('aria-expanded', String(overview.moreExpanded));
    if (more) {
      more.hidden = !overview.moreExpanded;
      if (overview.moreExpanded) expandIn(more);
    }
  });
}
