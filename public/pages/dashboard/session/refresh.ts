/** The quiet refresh of the overview data. */
import type { OverviewSession } from './types.ts';
import { rowsArriving, rowsLeaving, shownRowKeys } from '../rebuild.ts';
import { overviewSignature } from '../overview-memo.ts';
import { todayKey as householdToday } from '/shared/date.ts';
import { api } from '/api.js';
import { loadPendingReminders, storedQuery } from './helpers.ts';
import { localizeEventLists } from '../events.ts';
import { setCountdownAvailability } from '../widgets.ts';
import { expandIn } from '/utils/collapse.ts';
import { loadWallPeople } from '../wall/tick-off.ts';
import { dashboardQuery, sameWidgetConfig } from '/utils/dashboard-widgets.ts';
import { buildDefaultWidgetConfig, normalizeDashboardConfigWithExtensions } from '/utils/extension-widgets.ts';
import { rememberLayoutHint } from '/utils/dashboard-layout-hint.ts';
import { drawnSpanOf } from '../tile-grid.ts';

export function installRefresh(ses: OverviewSession): void {
  /** The day whose "today" and "tomorrow" are on screen. */
  let drawnDay = householdToday();
  // Was der neue Stand nicht mehr nennt, klappt aus, bevor die Flaeche ohne
  // es neu entsteht (utils/list-motion.ts: collapseRow VOR dem Neuzeichnen).
  // Nachgeladen, nicht im Startgraphen: gebraucht wird es erst nach einem
  // Schreibvorgang (test:startup-preload).
  ses.closeLeavingRows = async function closeLeavingRows(cfg) {
    const shell = ses.container.querySelector('#dashboard-shell');
    if (!shell || ses.wallMode) return;
    const leaving = rowsLeaving(shell, ses.dashboardShellHtml(cfg));
    if (!leaving.length) return;
    const { collapseRow } = await import('/utils/list-motion.ts');
    await Promise.all(leaving.map((row) => collapseRow(row)));
  };
  // `onlyIfChanged`: die stille Nachfrage nach einem Aufbau aus dem gemerkten
  // Stand (`_overviewMemo`) - gleiche Antwort, kein Neuaufbau.
  ses.refreshDashboardData = async function refreshDashboardData({ onlyIfChanged = false, interrupted = () => false } = {}) {
    if (ses.isCustomizing || ses.loadFailed) return true;
    if (ses.refreshInFlight) { ses.refreshAgain = true; return ses.refreshInFlight; }
    let ok = true;
    let settled!: (ok?: boolean) => void;
    ses.refreshInFlight = new Promise((resolve) => { settled = resolve; });
    const before = onlyIfChanged ? overviewSignature(ses.data) : null;
    // Its own function: an early way out must not fix the answer before the second try
    // in `finally` has run (#2994).
    const load = async (): Promise<boolean | void> => {
      const requestDay = householdToday();
      const query = storedQuery(ses);
      const isDisplay = ses.user?.access_scope === 'display';
      // Die Erinnerungen haengen an nichts davon: sie laufen neben der
      // Uebersicht, nicht danach - nach einer Blatt-Aktion wartet die Flaeche
      // sonst eine Runde laenger auf ihren neuen Stand.
      const [{ data: fresh, fromCache }, pendingReminders, wallPeople, displayPrefsRes] = await Promise.all([
        api.getWithSource(ses.overviewRequest(query)),
        loadPendingReminders(ses.overviewRequest),
        ses.wallMode ? loadWallPeople(ses.user) : null,
        isDisplay ? api.get('/preferences').catch(() => null) : null,
      ]);
      if (ses.signal.aborted) return;
      // The service worker's copy is older than what is on screen, or the same (#3936).
      // Only a new day still needs a redraw: "today" and "tomorrow" move on without the server.
      if (fromCache) {
        if (drawnDay !== requestDay && !interrupted()) {
          drawnDay = requestDay;
          ses.rebuildDashboard(ses.widgetConfig);
        }
        return false;
      }
      // A display re-reads its arrangement on each silent refresh and rebuilds
      // only when it changed; a member's device never polls or rebuilds (#1833).
      let arrangementChanged = false;
      if (isDisplay && displayPrefsRes?.data && !displayPrefsRes.offlineSnapshot && !interrupted()) {
        const nextWidgets = normalizeDashboardConfigWithExtensions(displayPrefsRes.data.dashboard_widgets ?? buildDefaultWidgetConfig());
        const nextGlance = displayPrefsRes.data.dashboard_today_glance !== false;
        if (!sameWidgetConfig(ses.savedWidgetConfig, nextWidgets) || ses.savedGlanceVisible !== nextGlance) {
          ses.takeArrangement(displayPrefsRes.data);
          // The remembered state (back from another page) is drawn from these.
          ses.weatherPrefs = displayPrefsRes.data;
          rememberLayoutHint(ses.widgetConfig, dashboardQuery(ses.widgetConfig), drawnSpanOf);
          arrangementChanged = true;
          if (storedQuery(ses) !== query) {
            ses.refreshAgain = true;
            return;
          }
        }
      }
      localizeEventLists(fresh);
      if (wallPeople) ses.wallPeople = wallPeople;
      // DIE EIGENEN SLICES WERDEN NEU GEHOLT, NICHT WEITERGEREICHT. /dashboard
      // liefert Zyklus (owner-only), Dienstplan und Abfuhr nie mit, und ein
      // Refresh darf sie nicht auf „nie geladen" zurueckwerfen - nur
      // mitschleppen darf er sie auch nicht: "wer heute Dienst hat" blieb sonst
      // bis zu 15 Minuten stehen und ueberlebte sogar einen Mitternachts-
      // Wechsel auf dem Wandtablet (M-6a). Seit dem gemerkten Stand (R21,
      // `_overviewMemo`) fragt ein Aufbau daraus die Slices gar nicht, und
      // diese Nachfrage stempelt ihn neu - ein Weiterreichen hielte einen alten
      // Abholtermin oder einen auf einem anderen Geraet geaenderten Zyklus
      // unbegrenzt, solange man unter einer Minute wiederkommt (Review zu
      // R21). Also vor der Uebernahme zuruecksetzen und neu laden - derselbe
      // Weg, den ein frisch eingeblendetes Widget in persistWidgetConfig()
      // schon nimmt. Das heilt nebenbei auch einen zuvor gescheiterten Slice
      // (M-6b) beim naechsten stillen Takt, statt auf den Retry-Knopf zu warten.
      const refreshPhoneIds = new Set((ses.phoneWidgetConfig ?? []).filter((w) => w.visible).map((w) => w.id));
      if (ses.widgetConfig.some((w) => w.id === 'cycle' && w.visible) || refreshPhoneIds.has('cycle')) {
        ses.data.cycle = undefined;
        await ses.ensureCycleSlice();
        if (ses.signal.aborted) return;
      }
      fresh.cycle = ses.data.cycle;
      if (ses.widgetConfig.some((w) => w.id === 'schedule' && w.visible) || refreshPhoneIds.has('schedule')) {
        ses.data.schedule = undefined;
        await ses.ensureScheduleSlice();
        if (ses.signal.aborted) return;
      }
      fresh.schedule = ses.data.schedule;
      if (ses.widgetConfig.some((w) => w.id === 'waste' && w.visible) || refreshPhoneIds.has('waste')) {
        ses.data.waste = undefined;
        await ses.ensureWasteSlice();
        if (ses.signal.aborted) return;
      }
      fresh.waste = ses.data.waste;
      fresh.pendingReminders = pendingReminders;
      // Inzwischen gelten andere Filter: diese Antwort kennt sie nicht, der Nachlauf fragt neu (#3717).
      if (storedQuery(ses) !== query) { ses.refreshAgain = true; return; }
      // The person took hold of the page while this loaded (#2994): keep the old
      // state, so the next try still sees a difference.
      if (interrupted()) return false;
      const unchanged = before !== null && overviewSignature(fresh) === before;
      ses.data = fresh;
      // Wie der Aufbau: ob die Countdown-Kachel steht, sagt der neue Stand -
      // ein im Blatt angelegter Countdown bringt sie mit (Review zu #2314).
      setCountdownAvailability(ses.data?.countdowns);
      ses.markLoaded(requestDay);
      const sameDay = drawnDay === requestDay;
      drawnDay = requestDay;
      ses.rememberOverview();
      if (unchanged && sameDay && !arrangementChanged) return;
      const scrollTop = ses.container.querySelector('#dashboard-shell')?.closest?.('.app-content')?.scrollTop ?? null;
      await ses.closeLeavingRows(ses.widgetConfig);
      // Waehrenddessen verlassen oder ins Anpassen gewechselt: dort hat der
      // eigene Aufbau den neuen Stand schon gezeichnet.
      if (ses.signal.aborted || ses.isCustomizing) return;
      ses.quietScrollTop = scrollTop;
      const known = shownRowKeys(ses.container.querySelector('#dashboard-shell'));
      ses.rebuildDashboard(ses.widgetConfig);
      rowsArriving(ses.container.querySelector('#dashboard-shell'), known).forEach((row) => expandIn(row));
    };
    try { ok = await load() !== false; } catch { ok = false; /* Hintergrund-Refresh: bewusst still */ }
    finally {
      ses.refreshInFlight = null;
      // Wer waehrenddessen fragte, wartet auf den Nachlauf mit.
      if (ses.refreshAgain && !ses.signal.aborted) {
        ses.refreshAgain = false;
        ok = await ses.refreshDashboardData() !== false;
      }
      settled(ok);
    }
    return ok;
  };
}
