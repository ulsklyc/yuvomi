/**
 * Modul: Test-Infrastruktur - der Optionen-Knopf im Anpassen-Modus der Uebersicht.
 * Zweck: installCustomize() aus pages/dashboard/session/customize.ts verdrahtet
 *        die Leisten am EINEN Zuhoerer der Flaeche; der Klick auf "Optionen"
 *        geht hier durch denselben Zuhoerer wie im Browser, der Dialog ueber die
 *        Modal-Attrappe des Loaders (test/test-browser-loader.mjs), die Listen
 *        ueber `__apiStub`. Gemessen wird, was danach im Layout steht und ob die
 *        Kachel neu gezeichnet wird.
 * Ausfuehren: keine eigene Suite - Helfer von test-dashboard-shopping-selection.js.
 */
import assert from 'node:assert/strict';

/** Die Haken der Suite an der Laufzeit (test-browser-loader.mjs). */
const hooks = /** @type {Record<string, any>} */ (/** @type {unknown} */ (globalThis));

/**
 * @param {(path: string) => Promise<unknown>} get die Antwort der Netzschicht
 * @param {number[]} [picked] was beim Speichern angehakt ist
 * @returns {Promise<{ options: unknown, patched: number, opened: boolean }>}
 */
export async function editShoppingOptions(get, picked = []) {
  const { installCustomize } = await import('../public/pages/dashboard/session/customize.ts');
  const prev = { stub: hooks.__apiStub, open: hooks.__openModal, close: hooks.__closeModal, window: hooks.window };
  /** @type {((event: { target: unknown }) => void)[]} */
  const clicks = [];
  const shell = {
    dataset: {}, contains: () => true, querySelector: () => null,
    /** @param {string} type @param {(event: { target: unknown }) => void} fn */
    addEventListener: (type, fn) => { if (type === 'click') clicks.push(fn); },
  };
  const grid = { dataset: {}, isConnected: false, addEventListener() {}, querySelectorAll: () => [] };
  const container = {
    dataset: {}, addEventListener() {},
    /** @param {string} sel */
    querySelector: (sel) => (sel === '#dashboard-shell' ? shell : sel === '#dashboard-widget-grid' ? grid : null),
  };
  /** @type {any} */
  const ses = {
    container, isCustomizing: true, signal: new AbortController().signal, syncGridHint() {},
    widgetConfig: [{ id: 'shopping', visible: true, order: 0, size: '1x2', options: { lists: [7] } }],
  };
  let patched = 0;
  let opened = false;
  hooks.window = { yuvomi: { showToast() {} } };
  hooks.__apiStub = { get };
  hooks.__closeModal = () => true;
  hooks.__openModal = /** @param {{ onSave: (panel: unknown) => void }} config */ (config) => {
    opened = true;
    /** @type {(event: { preventDefault(): void }) => void} */
    let submit = () => {};
    config.onSave({
      /** @param {string} sel */
      querySelector: (sel) => (sel === '#widget-options-form'
        ? { addEventListener: /** @param {string} _t @param {typeof submit} fn */ (_t, fn) => { submit = fn; } }
        : { addEventListener() {} }),
      /** @param {string} sel */
      querySelectorAll: (sel) => (sel === 'input[name="shopping-list"]:checked' ? picked.map((v) => ({ value: String(v) })) : []),
    });
    submit({ preventDefault() {} });
  };
  try {
    installCustomize(ses);
    ses.patchCustomize = () => { patched += 1; };
    ses.wireDashboardEditMode();
    /** @type {any} */
    const button = {
      dataset: { widgetOptions: 'shopping' }, disabled: false,
      /** @param {string} sel */
      closest: (sel) => (sel.includes('[data-widget-options]') ? button : null),
      /** @param {string} sel */
      matches: (sel) => sel === '[data-widget-options]',
    };
    assert.equal(clicks.length, 1, 'die Flaeche hat ihren einen Zuhoerer');
    clicks[0]({ target: button });
    for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    return { options: ses.widgetConfig[0].options, patched, opened };
  } finally {
    hooks.__apiStub = prev.stub;
    hooks.__openModal = prev.open;
    hooks.__closeModal = prev.close;
    hooks.window = prev.window;
  }
}
