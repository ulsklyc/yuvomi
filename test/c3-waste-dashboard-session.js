/**
 * Modul: Test-Infrastruktur - die Abfuhr-Kachel der Uebersicht als Programm.
 * Zweck: Die Sitzungsteile der Uebersicht (pages/dashboard/session/slices.ts,
 *        refresh.ts, config.ts) an einer kleinen Sitzung, die Netzschicht ueber
 *        `globalThis.__apiStub`, die Shell ueber `window.yuvomi` (beides aus
 *        test/test-browser-loader.mjs; die Suite registriert den Loader).
 *        Gemessen wird, was abgerufen wird und was danach in den Daten der
 *        Kachel steht - statt zu lesen, wie `ensureWasteSlice()` geschrieben ist.
 * Ausfuehren: keine eigene Suite - Helfer von test-waste-dashboard.js.
 */

const { installSlices } = await import('../public/pages/dashboard/session/slices.ts');
const { installRefresh } = await import('../public/pages/dashboard/session/refresh.ts');
const { installConfig } = await import('../public/pages/dashboard/session/config.ts');
const { __test } = await import('../public/pages/dashboard/index.ts');
const perms = await import('../public/permissions.js');

/** @typedef {{ id: string, visible: boolean, order: number, size: string, options?: { types?: number[] } }} WasteTile */
/** @typedef {{ items?: { type: { id: number } }[], needsRefresh?: boolean } | null | undefined} WasteSlice */

/** Die Antwort von /waste/occurrences/next: drei Typen. */
export const PICKUPS = [{ type: { id: 1 }, next: null }, { type: { id: 2 }, next: null }, { type: { id: 3 }, next: null }];

/** @param {WasteSlice} waste */
export const typeIds = (waste) => (waste?.items ?? []).map((item) => item.type.id);

/**
 * @param {{ types?: number[] }} [options]
 * @param {boolean} [visible]
 * @returns {WasteTile}
 */
export const wasteTile = (options, visible = true) => ({ id: 'waste', visible, order: 0, size: '1x2', ...(options ? { options } : {}) });

/** Die Haken der Suite an der Laufzeit (test-browser-loader.mjs). */
const hooks = /** @type {Record<string, any>} */ (/** @type {unknown} */ (globalThis));

/**
 * Eine Sitzung der Uebersicht mit Slices, stillem Refresh und Speichern.
 * `waste` ist die Antwort von /waste/occurrences/next (oder ein Fehler),
 * `defaults` das Layout, das PUT /preferences zurueckgibt (die Vorgabe beim Zuruecksetzen).
 * @param {{ config?: WasteTile[], saved?: WasteTile[], defaults?: WasteTile[], data?: Record<string, unknown>, waste?: unknown[] | Error, disabled?: string[] }} setup
 * @param {(ses: any, toasts: unknown[][]) => unknown} run
 */
export async function wasteSession({ config = [wasteTile()], saved = config, defaults = saved, data = {}, waste = PICKUPS, disabled = [] }, run) {
  const prev = { stub: hooks.__apiStub, window: hooks.window, confirm: hooks.__confirmModal, ls: hooks.localStorage };
  /** @type {string[]} */
  const asked = [];
  /** @type {unknown[][]} */
  const toasts = [];
  hooks.window = {
    yuvomi: { isModuleDisabled: /** @param {string} m */ (m) => disabled.includes(m), showToast: /** @param {...unknown} args */ (...args) => toasts.push(args) },
    matchMedia: () => ({ matches: false }),
  };
  hooks.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  hooks.__confirmModal = async () => true;
  hooks.__apiStub = {
    /** @param {string} path */
    get: async (path) => {
      asked.push(path);
      if (path === '/waste/occurrences/next') { if (waste instanceof Error) throw waste; return { data: waste }; }
      if (path === '/waste/sources') return { data: [] };
      if (String(path).startsWith('/dashboard')) return { users: [] };
      return { data: null };
    },
    put: async () => ({ data: { dashboard_widgets: defaults } }),
  };
  perms.setPermissions({ admin: true, modules: {}, widgets: {}, capabilities: {} });
  /** @type {WasteSlice[]} */
  const drawn = [];
  /** @type {any} */
  const ses = {
    container: { querySelector: () => null }, signal: new AbortController().signal,
    widgetConfig: config.map((w) => ({ ...w })), savedWidgetConfig: saved.map((w) => ({ ...w })), phoneWidgetConfig: null, desktopWidgetConfig: null,
    glanceVisible: true, savedGlanceVisible: true, followsDefault: false, user: { id: 1, role: 'admin' },
    data: { ...data }, overviewRequest: /** @param {string} query */ (query) => query, markLoaded() {}, rememberOverview() {},
    rebuildDashboard: () => drawn.push(ses.data.waste),
  };
  try {
    installSlices(ses);
    installRefresh(ses);
    installConfig(ses);
    ses.closeLeavingRows = async () => {};
    await run(ses, toasts);
    return { ses, asked: asked.filter((path) => path.startsWith('/waste/occurrences')), drawn, toasts };
  } finally {
    perms.clearPermissions();
    hooks.__apiStub = prev.stub;
    hooks.window = prev.window;
    hooks.__confirmModal = prev.confirm;
    hooks.localStorage = prev.ls;
  }
}

/**
 * Der Optionen-Dialog der Kachel ohne DOM: der Modal-Stub faengt Inhalt und
 * Speichern; `picked` sind die angehakten Typen beim Speichern.
 * @param {{ types?: number[] }} current
 * @param {number[]} picked
 * @returns {Promise<{ saved: unknown, content: string }>}
 */
export async function openWasteOptions(current, picked) {
  const prev = { open: hooks.__openModal, close: hooks.__closeModal, stub: hooks.__apiStub };
  let content = '';
  hooks.__apiStub = { get: /** @param {string} path */ async (path) => (path === '/waste/types' ? { data: [{ id: 1, name: 'Papier' }, { id: 4, name: 'Bio' }] } : { data: null }) };
  hooks.__closeModal = () => true;
  hooks.__openModal = /** @param {{ content: string, onSave: (panel: unknown) => void }} config */ (config) => {
    content = config.content;
    /** @type {(event: { preventDefault(): void }) => void} */
    let submit = () => {};
    config.onSave({
      /** @param {string} sel */
      querySelector: (sel) => (sel === '#widget-options-form'
        ? { addEventListener: /** @param {string} _t @param {typeof submit} fn */ (_t, fn) => { submit = fn; } }
        : { addEventListener() {} }),
      /** @param {string} sel */
      querySelectorAll: (sel) => (sel === 'input[name="waste-type"]:checked' ? picked.map((v) => ({ value: String(v) })) : []),
    });
    submit({ preventDefault() {} });
  };
  try {
    return { saved: await __test.openWidgetOptions('waste', current), content };
  } finally {
    hooks.__openModal = prev.open;
    hooks.__closeModal = prev.close;
    hooks.__apiStub = prev.stub;
  }
}
