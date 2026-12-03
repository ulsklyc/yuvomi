/**
 * Testhelfer: die echte Uebersicht auf der Buehne aus
 * test/c3-dashboard-clarity-dom.js (test:dashboard-clarity).
 *
 * Was die Klarheits-Runde bisher am Quelltext las (die Reihenfolge im
 * Neuaufbau, der Weg ueber den gemerkten Stand, die Slices der stillen
 * Nachfrage, der Rundgang), laeuft hier als Programm: der Neuaufbau aus
 * session/draw.ts an einem Sitzungsobjekt, render() mit gemerktem Stand, die
 * Nachfrage aus session/refresh.ts mit den Slices aus session/slices.ts und
 * showOnboarding() aus onboarding.ts. Geprueft wird in der Suite.
 */
import { withOverviewStage } from './c3-dashboard-clarity-dom.js';

/** @typedef {import('./c3-dashboard-clarity-dom.js').FakeElement} FakeElement */
/** @typedef {ReturnType<typeof import('./c3-dashboard-clarity-dom.js').createFakeDocument>} FakeDocument */
/** @typedef {import('../public/pages/dashboard/session/types.ts').OverviewSession} OverviewSession */
/** @typedef {import('../public/pages/dashboard/session/types.ts').SessionUser} SessionUser */
/** @typedef {{ get?: (path: string) => Promise<unknown> }} ApiStub */

/** Der Stub von /api.js (test/test-browser-loader.mjs) liest `globalThis.__apiStub`. */
const stubHost = /** @type {{ __apiStub?: ApiStub }} */ (/** @type {unknown} */ (globalThis));

/**
 * Eine Uebersicht, die `rebuildDashboard()` aus pages/dashboard/session/draw.ts
 * wirklich zeichnet - in den Baum der Buehne. Der Neuaufbau lebt in der
 * Sitzung von render(); `installDraw()` haengt ihn an ein Sitzungsobjekt, und
 * hier steht dieses Objekt mit genau dem Zustand, den der Fall braucht. Was
 * `rebuildDashboard()` darueber hinaus aufruft (Verdrahtung, Anpassen-Modus),
 * sind Attrappen, die mitschreiben.
 * @param {FakeDocument} doc
 * @param {Record<string, unknown>} [overrides]
 */
export async function drawnOverview(doc, overrides = {}) {
  const { installDraw } = await import('../public/pages/dashboard/session/draw.ts');
  const scroller = doc.createElement('main');
  scroller.className = 'app-content';
  doc.body.appendChild(scroller);
  const container = doc.createElement('div');
  scroller.appendChild(container);
  container.insertAdjacentHTML('beforeend', '<div id="dashboard-shell"></div>');
  const calls = { rerender: 0 };
  const ses = /** @type {OverviewSession} */ (/** @type {unknown} */ ({
    container,
    user: { id: 1, display_name: 'Anna', role: 'admin' },
    signal: new AbortController().signal,
    wallMode: false,
    loadFailed: false,
    isCustomizing: false,
    renderedCustomizing: null,
    glanceVisible: false,
    data: {
      shoppingLists: [
        { id: 7, name: 'Drogerie', open_count: 1, total_count: 1, items: [{ id: 70, name: 'Zahnpasta' }] },
        { id: 3, name: 'Baumarkt', open_count: 2, total_count: 2, items: [{ id: 30, name: 'Duebel' }] },
      ],
      shoppingOpenCount: 3,
      users: [],
    },
    weather: null,
    followsDefault: true,
    canPublish: false,
    currency: 'EUR',
    visibleMealTypes: [],
    desktopWidgetConfig: null,
    phoneWidgetConfig: null,
    followsPhoneDefault: true,
    quietScrollTop: null,
    focusAfterRebuild: null,
    widgetConfig: [
      { id: 'shopping', visible: true, order: 0, size: '1x2' },
      { id: 'notes', visible: true, order: 1, size: '1x1' },
    ],
    disposeNoteCategories() {},
    disposeFastingClock() {},
    syncLeaveGuard() {},
    wireRowFill() {},
    refreshAfterSheet: async () => {},
    rerender: async () => { calls.rerender += 1; },
    saveDashboardConfig: async () => {},
    requestCancelDashboardConfig: async () => {},
    resetDashboardConfig: async () => {},
    publishHouseholdDefault: async () => {},
    resetPhoneConfig: async () => {},
    wireDashboardEditMode() {},
    ...overrides,
  }));
  installDraw(ses);
  const shell = /** @type {FakeElement} */ (container.querySelector('#dashboard-shell'));
  return { ses, shell, scroller, calls, rebuild: () => ses.rebuildDashboard(ses.widgetConfig) };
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
 * Den Rundgang der Uebersicht (pages/dashboard/onboarding.ts) wirklich zeigen
 * und durchklicken: je Schritt Zeichen, Text und wo der Lichtring liegt.
 * Seitenleiste, Kapsel und Plus-Knopf stehen an verschiedenen Stellen, damit
 * der Ring verraet, auf welches Element ein Schritt zeigt. Vor dem sichtbaren
 * Plus-Knopf steht ein unsichtbarer (der Knopf einer verlassenen Ebene):
 * gemeint ist der sichtbare.
 * @param {number} width
 * @param {{ fabShown?: boolean, sidebarShown?: boolean }} [opts]
 */
export async function walkOnboarding(width, { fabShown = true, sidebarShown = true } = {}) {
  const { showOnboarding } = await import('../public/pages/dashboard/onboarding.ts');
  // Der Stub von /api.js kennt `markOnboardingSeen` nicht; der Rundgang ruft es beim Schliessen.
  const { auth } = /** @type {{ auth: Record<string, unknown> }} */ (await import(/** @type {string} */ ('/api.js')));
  const hadSeen = 'markOnboardingSeen' in auth;
  auth.markOnboardingSeen ??= async () => {};
  try {
    return await withOverviewStage(async ({ doc, window }) => {
      /** @type {Map<string, Function[]>} */
      const onWindow = new Map();
      window.addEventListener = (/** @type {string} */ type, /** @type {Function} */ fn) => onWindow.set(type, [...(onWindow.get(type) ?? []), fn]);
      window.removeEventListener = (/** @type {string} */ type, /** @type {Function} */ fn) => onWindow.set(type, (onWindow.get(type) ?? []).filter((f) => f !== fn));
      doc.body.insertAdjacentHTML('beforeend', '<nav class="nav-sidebar"></nav><div class="nav-bottom__items"></div><button class="page-fab" data-off-screen></button><button class="page-fab"></button><main id="main-content"></main>');
      /** @type {Record<string, number>} */
      const at = { '.nav-sidebar': 10, '.nav-bottom__items': 100, '.page-fab': 200 };
      /** @param {FakeElement} el */
      const hidden = (el) => el.hasAttribute('data-off-screen') || (!fabShown && el.matches('.page-fab')) || (!sidebarShown && el.matches('.nav-sidebar'));
      doc.rectOf = (el) => {
        if (hidden(el)) return null;
        for (const [selector, left] of Object.entries(at)) {
          if (el.matches(selector)) return { left, top: 20, width: 40, height: 40 };
        }
        return null;
      };
      const app = /** @type {FakeElement} */ (doc.body.querySelector('#main-content'));
      showOnboarding(/** @type {HTMLElement} */ (/** @type {unknown} */ (app)));
      const overlay = /** @type {FakeElement} */ (app.querySelector('.onboarding-overlay'));
      const spot = /** @type {FakeElement} */ (overlay.querySelector('.onboarding-spotlight'));
      const pointsAt = () => {
        if (!overlay.classList.contains('onboarding-overlay--spot')) return null;
        const x = Number.parseFloat(spot.style.getPropertyValue('--spot-x'));
        return Object.entries(at).find(([, left]) => left - 6 === x)?.[0] ?? `x=${x}`;
      };
      /** @type {Array<{ mark: string | null, icon: string | null, body: string, pointsAt: string | null }>} */
      const steps = [];
      for (let i = 0; i < 3; i += 1) {
        const mark = overlay.querySelector('.onboarding-mark');
        steps.push({
          mark: mark ? mark.querySelector('svg')?.getAttribute('viewBox') ?? 'leer' : null,
          icon: overlay.querySelector('.onboarding-icon')?.getAttribute('data-lucide') ?? null,
          body: overlay.querySelector('.onboarding-body')?.textContent ?? '',
          pointsAt: pointsAt(),
        });
        overlay.querySelector('.onboarding-actions .btn--primary')?.click();
      }
      return { steps, spotHidden: spot.getAttribute('aria-hidden'), resizeAfter: (onWindow.get('resize') ?? []).length };
    }, { width });
  } finally {
    if (!hadSeen) delete auth.markOnboardingSeen;
  }
}

/**
 * Die Uebersicht einmal ueber render() aufbauen, mit oder ohne gemerkten
 * Stand, gegen einen Server, der `answer` liefert. Gemessen: was das erste
 * Bild zeigt, welche Anfragen gingen (und ob die Zeile der Liste dabei schon
 * stand), ob die stille Nachfrage neu gezeichnet hat.
 * @param {{ memo: boolean, stored: object, answer: object, prefs: object, user: SessionUser }} opts
 */
export async function visitOverview({ memo, stored, answer, prefs, user }) {
  const { render, __test } = await import('../public/pages/dashboard/index.ts');
  const { todayKey } = await import('../public/shared/date.js');
  const prevStub = stubHost.__apiStub;
  try {
    return await withOverviewStage(async ({ doc }) => {
      const container = doc.createElement('div');
      doc.body.appendChild(container);
      /** @type {string[]} */
      const firstFrame = [];
      const write = container.insertAdjacentHTML.bind(container);
      container.insertAdjacentHTML = (/** @type {string} */ position, /** @type {string} */ html) => { firstFrame.push(html); write(position, html); };
      const row = () => container.querySelector('[data-route="/shopping?list=7"]');
      /** @type {Array<{ path: string, drawn: boolean }>} */
      const asked = [];
      stubHost.__apiStub = {
        get: async (path) => {
          asked.push({ path, drawn: Boolean(row()) });
          if (path.startsWith('/dashboard')) return structuredClone(answer);
          if (path === '/preferences') return { data: prefs };
          return { data: null };
        },
      };
      __test.setOverviewMemo(memo ? /** @type {import('../public/pages/dashboard/state.ts').OverviewMemo} */ (/** @type {unknown} */ ({
        key: __test.overviewMemoKey(user), at: new Date(), day: todayKey(), data: structuredClone(stored), weatherRes: { data: null }, prefs, lastLoadedAt: new Date(),
      })) : null);
      const route = new AbortController();
      try {
        await render(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)), { user, signal: route.signal });
        const drawn = row();
        for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve));
        const later = row();
        return {
          skeletonFirst: /skeleton/.test(firstFrame[0] ?? ''),
          overview: asked.filter((entry) => entry.path.startsWith('/dashboard')),
          redrawn: Boolean(drawn) && later !== drawn,
          name: later?.textContent ?? '',
        };
      } finally {
        route.abort();
        __test.setOverviewMemo(null);
      }
    });
  } finally {
    stubHost.__apiStub = prevStub;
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
  const { installSlices } = await import('../public/pages/dashboard/session/slices.ts');
  const { installRefresh } = await import('../public/pages/dashboard/session/refresh.ts');
  const prevStub = stubHost.__apiStub;
  try {
    return await withOverviewStage(async ({ doc }) => {
      /** @type {string[]} */
      const asked = [];
      stubHost.__apiStub = {
        get: async (path) => {
          asked.push(path);
          if (path === '/waste/occurrences/next') return { data: [{ type: { id: 1, name: 'Papier' }, next: { date_key: '2026-11-05' } }] };
          if (path === '/waste/sources') return { data: [] };
          if (path === '/health/cycle/periods') return { data: [{ start_date: '2026-10-29' }] };
          if (path === '/health/cycle/settings') return { data: {} };
          if (path.startsWith('/dashboard')) return { urgentTasks: [] };
          return { data: [] };
        },
      };
      /** @type {Array<{ waste: any, cycle: any }>} */
      const stamps = [];
      const ses = /** @type {OverviewSession} */ (/** @type {unknown} */ ({
        container: doc.createElement('div'),
        signal: new AbortController().signal,
        wallMode: false,
        isCustomizing: false,
        loadFailed: false,
        refreshInFlight: null,
        refreshAgain: false,
        data: { waste: old.waste, cycle: old.cycle, schedule: null },
        widgetConfig,
        phoneWidgetConfig: null,
        overviewRequest: (/** @type {string} */ query) => query,
        markLoaded() {},
        rememberOverview: () => stamps.push({ waste: ses.data.waste, cycle: ses.data.cycle }),
        closeLeavingRows: async () => {},
        rebuildDashboard() {},
        dashboardShellHtml: () => '',
      }));
      installSlices(ses);
      installRefresh(ses);
      await ses.refreshDashboardData();
      return { asked, stamps };
    });
  } finally {
    stubHost.__apiStub = prevStub;
  }
}

/**
 * `fn` mit den Rechten eines Admins (alle Module, alle Kacheln), danach ohne.
 * @template T
 * @param {() => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function asAdmin(fn) {
  const { setPermissions, clearPermissions } = await import('../public/permissions.js');
  setPermissions({ admin: true, modules: {}, widgets: {}, capabilities: {} });
  try {
    return await fn();
  } finally {
    clearPermissions();
  }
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
  const { todayKey } = await import('../public/shared/date.js');
  const today = todayKey();
  const tasks = Array.from({ length: 9 }, (_, i) => ({ id: i + 1, title: `Aufgabe ${i}`, priority: 'none', status: 'open', due_date: today }));
  /** @type {any} */
  const t = __test;
  return wrap(() => ({
    overview: t.renderDashboardOverview({ display_name: 'Linda' }, false, null, {}),
    cockpit: t.renderTodayCockpit({ urgentTasks: tasks, users: [] }, [], false, { now: new Date() }),
    family: t.renderFamilyWidget([{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Leo' }], { memberTodayTasks: [{ user_id: 1, open_count: 2 }] }),
    budget: renderBudgetWidget({ income: 100, expenses: 40, balance: 60, entryCount: 2 }, 'EUR'),
    tasks: t.renderUrgentTasks(tasks.slice(0, 5), 12),
    birthdays: renderUpcomingBirthdays(/** @type {any} */ ([{ id: 4, name: 'Mike', next_birthday: '2026-11-02', days_until: 25, next_age: 41 }]), '1x1', 3),
    rewards: t.renderRewardsWidget({ view: 'approver', me: 1, standings: [{ id: 1, display_name: 'Kim', balance: 3 }], participantCount: 2, pending: 2, catalog: [] }, '1x2'),
    metrics: t.renderMetricTiles({
      housekeeping: { configured: true, present: true, presentSince: new Date().toISOString(), visitsThisMonth: 9 },
      health: { hasMeds: true, dosesTotal: 3, dosesTaken: 1, dosesSkipped: 0, lowStockCount: 0, nextDose: { time: '20:00', name: 'D3' } },
    }, 'EUR'),
  }));
}
