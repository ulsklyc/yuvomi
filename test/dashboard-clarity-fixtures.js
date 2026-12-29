/**
 * Modul: Test-Infrastruktur - die Messungen von test-dashboard-clarity.js an der Uebersicht.
 * Zweck: Was die Klarheits-Runde frueher am Quelltext las (die Reihenfolge im
 *        Neuaufbau, der Weg ueber den gemerkten Stand, die Slices der stillen
 *        Nachfrage, die Zahlentraeger), laeuft hier als Programm auf dem
 *        gemeinsamen Treiber (test/overview-harness/): der Neuaufbau aus
 *        session/draw.ts an einer Sitzung mit genau dem Zustand des Falls,
 *        render() mit gemerktem Stand, die Nachfrage aus session/refresh.ts mit
 *        den Slices aus session/slices.ts, die Renderer der Zahlentraeger.
 *        Geprueft wird in der Suite.
 * WARUM eine eigene Datei: die Suite steht ueber der Zeilengrenze und darf
 *        nicht wachsen; Daten und Messung gehoeren nur ihr.
 * Ausfuehren: keine eigene Suite - Helfer von test-dashboard-clarity.js.
 */
import { overviewSession, renderOverview, withStage } from './overview-harness/index.js';
import { markupOf } from './lit-markup.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./fake-dom.js').FakeDocument} FakeDocument */
/** @typedef {import('../public/pages/dashboard/session/types.ts').SessionUser} SessionUser */

/**
 * Eine Uebersicht, die `rebuildDashboard()` aus pages/dashboard/session/draw.ts
 * wirklich zeichnet - in den Baum der Buehne: zwei Einkaufslisten und eine
 * Notiz-Kachel. Was der Neuaufbau darueber hinaus ruft (Verdrahtung,
 * Anpassen-Modus), sind Attrappen; `calls.rerender` zaehlt mit.
 * @param {Record<string, unknown>} [overrides]
 */
export async function drawnOverview(overrides = {}) {
  const calls = { rerender: 0 };
  const run = await overviewSession({
    steps: ['draw'],
    user: { id: 1, display_name: 'Anna', role: 'admin' },
    data: {
      shoppingLists: [
        { id: 7, name: 'Drogerie', open_count: 1, total_count: 1, items: [{ id: 70, name: 'Zahnpasta' }] },
        { id: 3, name: 'Baumarkt', open_count: 2, total_count: 2, items: [{ id: 30, name: 'Duebel' }] },
      ],
      shoppingOpenCount: 3,
      users: [],
    },
    widgetConfig: [
      { id: 'shopping', visible: true, order: 0, size: '1x2' },
      { id: 'notes', visible: true, order: 1, size: '1x1' },
    ],
    wireRowFill() {},
    rerender: async () => { calls.rerender += 1; },
    saveDashboardConfig: async () => {},
    requestCancelDashboardConfig: async () => {},
    resetDashboardConfig: async () => {},
    publishHouseholdDefault: async () => {},
    resetPhoneConfig: async () => {},
    wireDashboardEditMode() {},
    ...overrides,
  });
  return { ...run, calls, rebuild: () => run.ses.rebuildDashboard(run.ses.widgetConfig) };
}

/**
 * Lagen vor und nach einem Neuaufbau: die Knoten, die gerade stehen, liegen
 * bei `before`, die neu gezeichneten bei `after` - je Kachel-Id bzw. fuer das
 * Raster. So sieht ein Test, ob die Seite VOR dem Zeichnen misst (alte Lage)
 * und DANACH abspielt (neue Knoten).
 * @param {FakeDocument} doc
 * @param {FakeElement} shell
 * @param {{ tiles?: Record<string, [number, number]>, grid?: [number, number] }} plan  [vorher, nachher] als Oberkante
 */
export function layoutAcrossRebuild(doc, shell, { tiles = {}, grid }) {
  const old = new Set(shell.querySelectorAll('*'));
  doc.rectOf = (el) => {
    const id = el.matches('.widget-wrapper[data-widget-id]') ? el.getAttribute('data-widget-id') : null;
    const tops = id ? tiles[id] : el.getAttribute('id') === 'dashboard-widget-grid' ? grid : null;
    if (!tops) return null;
    return { left: 0, top: old.has(el) ? tops[0] : tops[1], width: 300, height: 100 };
  };
}

/**
 * Die Uebersicht einmal ueber render() aufbauen, mit oder ohne gemerkten
 * Stand, gegen einen Server, der `answer` liefert. Gemessen: ob das erste
 * Bild ein Skelett ist, welche Anfragen an /dashboard gingen (und ob die
 * Zeile der Liste dabei schon stand), ob die stille Nachfrage neu gezeichnet hat.
 * @param {{ memo: boolean, stored: Record<string, unknown>, answer: object, prefs: Record<string, unknown>, user: SessionUser }} opts
 */
export async function visitOverview({ memo, stored, answer, prefs, user }) {
  /** @type {string[]} */
  const firstFrame = [];
  /** @type {Array<{ path: string, drawn: boolean, row: FakeElement | null }>} */
  const overview = [];
  const row = () => /** @type {FakeElement | null} */ (/** @type {any} */ (globalThis.document).querySelector('[data-route="/shopping?list=7"]'));
  const page = await renderOverview({
    user, prefs, memo: memo ? stored : null,
    dashboard: (path) => {
      // Die Laufnummern (#2994) sind keine Nachfrage nach der Uebersicht.
      if (path === '/dashboard/versions') return { data: [] };
      overview.push({ path, drawn: Boolean(row()), row: row() });
      return structuredClone(answer);
    },
    before: () => {
      const container = /** @type {FakeElement} */ (/** @type {any} */ (globalThis.document).querySelector('#main-content > div'));
      const write = container.insertAdjacentHTML;
      container.insertAdjacentHTML = (position, html) => { firstFrame.push(html); write(position, html); };
      // Ein Template kommt als Fragment (utils/lit-draw.ts, draw()).
      const replace = container.replaceChildren;
      container.replaceChildren = (...nodes) => { replace.apply(container, nodes); if (nodes.length) firstFrame.push(container.innerHTML); };
    },
  });
  try {
    const later = row();
    const atAsk = overview[0]?.row ?? null;
    return {
      skeletonFirst: /skeleton/.test(firstFrame[0] ?? ''),
      overview: overview.map(({ path, drawn }) => ({ path, drawn })),
      redrawn: Boolean(atAsk) && later !== atAsk,
      name: later?.textContent ?? '',
    };
  } finally {
    page.restore();
  }
}

/**
 * Die stille Nachfrage aus session/refresh.ts mit den echten Slices aus
 * session/slices.ts, einmal gefahren. Der Server kennt neue Abfuhr- und
 * Zyklusdaten; `rememberOverview` schreibt mit, was gestempelt wurde.
 * @param {Array<{ id: string, visible: boolean, order: number }>} widgetConfig
 * @param {{ waste: unknown, cycle: unknown }} old der gemerkte Stand der Slices
 */
export async function refreshSlices(widgetConfig, old) {
  /** @type {string[]} */
  const asked = [];
  const __apiStub = {
    get: async (/** @type {string} */ path) => {
      asked.push(path);
      if (path === '/waste/occurrences/next') return { data: [{ type: { id: 1, name: 'Papier' }, next: { date_key: '2026-11-05' } }] };
      if (path === '/waste/sources') return { data: [] };
      if (path === '/health/cycle/periods?user_id=7') return { data: [{ start_date: '2026-10-29' }] };
      if (path === '/health/cycle/settings') return { data: {} };
      if (path.startsWith('/dashboard')) return { urgentTasks: [] };
      return { data: [] };
    },
  };
  return withStage({ globals: { __apiStub } }, async () => {
    /** @type {Array<{ waste: any, cycle: any }>} */
    const stamps = [];
    const { ses } = await overviewSession({
      steps: ['slices', 'refresh'], widgetConfig, user: { id: 7, role: 'member', display_name: 'Lea' }, data: { waste: old.waste, cycle: old.cycle, schedule: null },
      overviewRequest: (/** @type {string} */ query) => query,
      rememberOverview: () => stamps.push({ waste: ses.data.waste, cycle: ses.data.cycle }),
      closeLeavingRows: async () => {}, rebuildDashboard() {}, dashboardShellHtml: () => '',
    });
    await ses.refreshDashboardData();
    return { asked, stamps };
  });
}

/**
 * Das Markup der Kacheln und des Kopfs, die Zahlen tragen (Geld, Zeit,
 * Zaehler; Critique R18), aus den echten Renderern - je Teil ein String.
 * `wrap` stellt die Umgebung (window, Rechte), in der die Renderer laufen;
 * gerendert wird synchron darin.
 * @param {<T>(fn: () => T) => Promise<T>} wrap
 */
export async function overviewCarrierMarkup(wrap) {
  const { __test, renderUpcomingBirthdays } = await import('../public/pages/dashboard/index.ts');
  const { renderBudgetWidget } = await import('../public/pages/dashboard/tiles/budget.ts');
  const { todayKey } = await import('../public/shared/date.ts');
  const today = todayKey();
  const tasks = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, title: `Aufgabe ${i}`, priority: 'none', status: 'open', due_date: today }));
  /** @type {any} */
  const t = __test;
  // Renderer geben seit Phase 4 (2c) Vorlagen zurueck: je Teil das gezeichnete Markup.
  return wrap(() => Object.fromEntries(Object.entries({
    overview: markupOf(t.renderDashboardOverview({ display_name: 'Linda' }, false, null, {})),
    cockpit: markupOf(t.renderTodayCockpit({ urgentTasks: tasks, users: [] }, [], false, { now: new Date() })),
    family: t.renderFamilyWidget([{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Leo' }], { memberTodayTasks: [{ user_id: 1, open_count: 2 }] }),
    budget: renderBudgetWidget({ income: 100, expenses: 40, balance: 60, entryCount: 2 }, 'EUR'),
    tasks: t.renderUrgentTasks(tasks.slice(0, 5), 12),
    birthdays: renderUpcomingBirthdays(/** @type {any} */ ([{ id: 4, name: 'Mike', next_birthday: '2026-11-02', days_until: 25, next_age: 41 }]), '1x1', 3),
    rewards: t.renderRewardsWidget({ view: 'approver', me: 1, standings: [{ id: 1, display_name: 'Kim', balance: 3 }], participantCount: 2, pending: 2, catalog: [] }, '1x2'),
    metrics: t.renderMetricTiles({
      housekeeping: { configured: true, present: true, presentSince: new Date().toISOString(), visitsThisMonth: 9 },
      health: { hasMeds: true, dosesTotal: 3, dosesTaken: 1, dosesSkipped: 0, lowStockCount: 0, nextDose: { time: '20:00', name: 'D3' } },
    }, 'EUR'),
  }).map(([part, value]) => [part, markupOf(value)])));
}
