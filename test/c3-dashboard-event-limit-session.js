/**
 * Modul: Test-Infrastruktur - die Kalenderkachel der Uebersicht als Programm.
 * Zweck: Zwei Treiber fuer test-dashboard-event-limit.js. `drawOverview()`
 *        zeichnet die echte Uebersicht (test/c3-first-steps-overview.js) mit
 *        genau der Kalenderkachel und liefert, was sie dem Zahlenspeicher der
 *        Navigation reicht (`primeModuleCountsFrom` ueber `window.yuvomi`).
 *        `saveWithNewLimit()` faehrt Speichern und "Als Vorgabe fuer alle"
 *        (installConfig/installSlices aus pages/dashboard/session/) an einer
 *        Sitzung, die die Kachel von fuenf auf zwoelf Termine stellt, und
 *        liefert die Reihenfolge von Schreiben, Abruf und Neuzeichnen.
 * Ausfuehren: keine eigene Suite - Helfer von test-dashboard-event-limit.js.
 */
import { WIDGET_IDS } from '../public/utils/dashboard-widgets.js';
import { FakeEl, overviewPage } from './c3-first-steps-overview.js';

const ADMIN_USER = { id: 1, role: 'admin', display_name: 'Anna' };

/** Die Haken der Suite an der Laufzeit (test-browser-loader.mjs). */
const hooks = /** @type {Record<string, any>} */ (/** @type {unknown} */ (globalThis));

/**
 * Ein Layout mit genau der Kalenderkachel (alle anderen ausgeblendet).
 * @param {{ limit?: number }} [options]
 */
const onlyCalendar = (options) => WIDGET_IDS.map((id, order) => (
  id === 'calendar' ? { id, visible: true, order, size: '1x2', ...(options ? { options } : {}) } : { id, visible: false, order, size: '1x1' }
));

/**
 * @param {{ hintQuery?: string | null, wall?: boolean, options?: { limit?: number }, events?: unknown[] }} [setup]
 * @returns {Promise<{ primed: unknown[], requests: string[] }>}
 */
export async function drawOverview({ hintQuery = null, wall = false, options, events = [] } = {}) {
  /** @type {unknown[]} */
  const primed = [];
  /** @type {[string, string][]} */
  const local = [['yuvomi-onboarded', '1']];
  if (hintQuery) local.push(['yuvomi-dash-layout-hint', JSON.stringify({ sizes: ['1x2'], query: hintQuery })]);
  const page = await overviewPage({
    user: ADMIN_USER, local, wall,
    // Das Raster steht im Markup; der Aufbau verdrahtet es nach dem Zeichnen.
    nodes: { '#dashboard-widget-grid': new FakeEl('div'), '#dashboard-shell': new FakeEl('div') },
    yuvomi: { primeModuleCountsFrom: /** @param {unknown} _data @param {unknown} opts */ (_data, opts) => primed.push(opts) },
    preferences: { dashboard_widgets: onlyCalendar(options) },
    dashboard: () => ({ users: [], upcomingEvents: events, weekEvents: [] }),
  });
  try {
    await page.loaded();
    return { primed, requests: page.requests };
  } finally {
    page.close();
  }
}

/**
 * @param {(count: number) => unknown[]} tileEvents die Termine, wie die Route sie liefert
 * @param {(ses: any) => Promise<unknown>} action Speichern oder Veroeffentlichen
 * @returns {Promise<string[]>}
 */
export async function saveWithNewLimit(tileEvents, action) {
  const { installConfig } = await import('../public/pages/dashboard/session/config.ts');
  const { installSlices } = await import('../public/pages/dashboard/session/slices.ts');
  const prev = { stub: hooks.__apiStub, confirm: hooks.__confirmModal, window: hooks.window, ls: hooks.localStorage };
  /** @type {string[]} */
  const log = [];
  const fresh = { upcomingEvents: tileEvents(12), weekEvents: [] };
  hooks.__apiStub = {
    /** @param {string} path */
    put: async (path) => { log.push(`PUT ${path}`); return { data: null }; },
    /** @param {string} path */
    get: async (path) => { log.push(`GET ${path}`); return fresh; },
  };
  hooks.__confirmModal = async () => true;
  hooks.window = { yuvomi: { showToast() {} } };
  hooks.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  /** @param {{ limit?: number }} [options] */
  const calendarTile = (options) => [{ id: 'calendar', visible: true, order: 0, size: '1x2', ...(options ? { options } : {}) }];
  /** @type {any} */
  const ses = {
    savedWidgetConfig: calendarTile(undefined), widgetConfig: calendarTile({ limit: 12 }),
    glanceVisible: true, savedGlanceVisible: true, followsDefault: true, desktopWidgetConfig: null,
    data: { upcomingEvents: tileEvents(5) }, overviewRequest: /** @param {string} query */ (query) => query, markLoaded() {},
    rebuildDashboard: () => log.push(`DRAW ${ses.data.upcomingEvents.length}`),
  };
  try {
    installSlices(ses);
    installConfig(ses);
    await action(ses);
    return log;
  } finally {
    hooks.__apiStub = prev.stub;
    hooks.__confirmModal = prev.confirm;
    hooks.window = prev.window;
    hooks.localStorage = prev.ls;
  }
}
