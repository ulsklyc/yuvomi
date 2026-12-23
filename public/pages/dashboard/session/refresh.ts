/** The quiet refresh of the overview data. */
import type { OverviewSession } from './types.ts';
import { rowsArriving, rowsLeaving, shownRowKeys } from '../rebuild.ts';
import { overviewSignature } from '../overview-memo.ts';
import { todayKey as householdToday } from '/shared/date.ts';
import { api } from '/api.js';
import { dashboardQuery } from '/utils/dashboard-widgets.ts';
import { loadPendingReminders } from './helpers.ts';
import { localizeEventLists } from '../events.ts';
import { setCountdownAvailability } from '../widgets.ts';
import { expandIn } from '/utils/collapse.ts';

export function installRefresh(ses: OverviewSession): void {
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
    let settled!: (ok: boolean) => void;
    ses.refreshInFlight = new Promise((resolve) => { settled = resolve; });
    const before = onlyIfChanged ? overviewSignature(ses.data) : null;
    try {
      const requestDay = householdToday();
      // Die Erinnerungen haengen an nichts davon: sie laufen neben der
      // Uebersicht, nicht danach - nach einer Blatt-Aktion wartet die Flaeche
      // sonst eine Runde laenger auf ihren neuen Stand.
      const [fresh, pendingReminders] = await Promise.all([
        api.get(ses.overviewRequest(dashboardQuery(ses.widgetConfig))),
        loadPendingReminders(ses.overviewRequest),
      ]);
      if (ses.signal.aborted) return ok;
      localizeEventLists(fresh);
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
        if (ses.signal.aborted) return ok;
      }
      fresh.cycle = ses.data.cycle;
      if (ses.widgetConfig.some((w) => w.id === 'schedule' && w.visible) || refreshPhoneIds.has('schedule')) {
        ses.data.schedule = undefined;
        await ses.ensureScheduleSlice();
        if (ses.signal.aborted) return ok;
      }
      fresh.schedule = ses.data.schedule;
      if (ses.widgetConfig.some((w) => w.id === 'waste' && w.visible) || refreshPhoneIds.has('waste')) {
        ses.data.waste = undefined;
        await ses.ensureWasteSlice();
        if (ses.signal.aborted) return ok;
      }
      fresh.waste = ses.data.waste;
      fresh.pendingReminders = pendingReminders;
      // The person took hold of the page while this loaded (#2994): keep the old
      // state, so the next try still sees a difference.
      if (interrupted()) { ok = false; return ok; }
      const unchanged = before !== null && overviewSignature(fresh) === before;
      ses.data = fresh;
      // Wie der Aufbau: ob die Countdown-Kachel steht, sagt der neue Stand -
      // ein im Blatt angelegter Countdown bringt sie mit (Review zu #2314).
      setCountdownAvailability(ses.data?.countdowns);
      ses.markLoaded(requestDay);
      ses.rememberOverview();
      if (unchanged) return ok;
      const scrollTop = ses.container.querySelector('#dashboard-shell')?.closest?.('.app-content')?.scrollTop ?? null;
      await ses.closeLeavingRows(ses.widgetConfig);
      // Waehrenddessen verlassen oder ins Anpassen gewechselt: dort hat der
      // eigene Aufbau den neuen Stand schon gezeichnet.
      if (ses.signal.aborted || ses.isCustomizing) return ok;
      ses.quietScrollTop = scrollTop;
      const known = shownRowKeys(ses.container.querySelector('#dashboard-shell'));
      ses.rebuildDashboard(ses.widgetConfig);
      rowsArriving(ses.container.querySelector('#dashboard-shell'), known).forEach((row) => expandIn(row));
    } catch { ok = false; /* Hintergrund-Refresh: bewusst still */ }
    finally {
      ses.refreshInFlight = null;
      // Wer waehrenddessen fragte, wartet auf den Nachlauf mit.
      if (ses.refreshAgain && !ses.signal.aborted) {
        ses.refreshAgain = false;
        await ses.refreshDashboardData();
      }
      settled(ok);
    }
    return ok;
  };
}
