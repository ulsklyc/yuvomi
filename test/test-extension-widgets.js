/**
 * Test: Extension dashboard widgets (client utils)
 * Run: node --test test/test-extension-widgets.js
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mountedMarkup } from './lit-markup.js';
import { routerSource } from './page-files.js';

const ext = await import('../public/utils/extension-widgets.ts');

const savedExtWidget = {
  id: 'akahu:balance',
  visible: true,
  order: 1,
  size: '2x2',
  options: { account: 'savings' },
};

const sampleModules = [{
  id: 'demo-ext',
  enabled: true,
  status: 'enabled',
  capabilities: {
    permissionModuleKey: 'ext:demo-ext',
    widgets: [{
      id: 'demo-ext:summary',
      shortId: 'summary',
      entry: '/api/v1/modules/assets/demo-ext/widgets/summary.js',
      label: 'Summary',
      icon: 'box',
      defaultSize: '1x2',
      defaultVisible: false,
      moduleKey: 'ext:demo-ext',
    }],
  },
}];

test('extension widget ids merge with core widgets', () => {
  ext.setExtensionModules(sampleModules);
  const ids = ext.allWidgetIds();
  assert.ok(ids.includes('tasks'));
  assert.ok(ids.includes('demo-ext:summary'));
});

test('normalizeDashboardConfigWithExtensions keeps extension widget ids', () => {
  ext.setExtensionModules(sampleModules);
  const cfg = ext.normalizeDashboardConfigWithExtensions([
    { id: 'demo-ext:summary', visible: true, order: 0, size: '1x2' },
  ]);
  assert.ok(cfg.some((w) => w.id === 'demo-ext:summary'));
});

test('isExtensionWidget detects namespaced ids', () => {
  assert.equal(ext.isExtensionWidget('demo-ext:summary'), true);
  assert.equal(ext.isExtensionWidget('budget'), false);
});

test('buildDefaultWidgetConfig inserts extension widgets before weather', () => {
  ext.setExtensionModules(sampleModules);
  const cfg = ext.buildDefaultWidgetConfig();
  const summaryIdx = cfg.findIndex((w) => w.id === 'demo-ext:summary');
  const weatherIdx = cfg.findIndex((w) => w.id === 'weather');
  assert.ok(summaryIdx >= 0);
  assert.ok(weatherIdx >= 0);
  assert.ok(summaryIdx < weatherIdx);
});

test('normalizeDashboardConfigWithExtensions inserts a missing first id at 0, not the end', () => {
  ext.setExtensionModules(sampleModules);
  const cfg = ext.normalizeDashboardConfigWithExtensions([
    { id: 'calendar', visible: true, order: 0, size: '1x2' },
  ]);
  assert.equal(cfg[0].id, 'tasks');
  assert.notEqual(cfg[cfg.length - 1].id, 'tasks');
});

test('selectThirdPartyModuleList keeps the previous list when the request fails', () => {
  const previous = [{ id: 'akahu', enabled: true, status: 'enabled' }];
  assert.deepEqual(
    ext.selectThirdPartyModuleList(previous, { ok: false }),
    previous,
  );
  assert.deepEqual(
    ext.selectThirdPartyModuleList(previous, { ok: false, data: [] }),
    previous,
  );
});

test('selectThirdPartyModuleList treats a successful empty array as "no modules exist"', () => {
  const previous = [{ id: 'akahu', enabled: true, status: 'enabled' }];
  assert.deepEqual(ext.selectThirdPartyModuleList(previous, { ok: true, data: [] }), []);
});

test('selectThirdPartyModuleList keeps previous when a successful body is not an array', () => {
  const previous = [{ id: 'akahu' }];
  assert.deepEqual(ext.selectThirdPartyModuleList(previous, { ok: true, data: null }), previous);
  assert.deepEqual(ext.selectThirdPartyModuleList(previous, { ok: true, data: { id: 'x' } }), previous);
});

test('syncThirdPartyModules uses selectThirdPartyModuleList instead of clearing on error', () => {
  const raw = routerSource();
  const start = raw.indexOf('async function syncThirdPartyModules');
  const end = raw.indexOf('function moduleSnapshot', start);
  assert.ok(start >= 0 && end > start, 'syncThirdPartyModules must precede moduleSnapshot');
  const body = raw.slice(start, end).replace(/^\s*\/\/.*$/gm, '');
  assert.equal(body.includes('selectThirdPartyModuleList'), true);
  assert.equal(/catch\s*\{[^}]*_thirdPartyModules\s*=\s*\[\]/.test(body), false);
});

test('normalizeDashboardConfigWithExtensions keeps unknown ext widgets when the catalog is empty', () => {
  ext.setExtensionModules([]);
  const cfg = ext.normalizeDashboardConfigWithExtensions([savedExtWidget]);
  const kept = cfg.find((w) => w.id === 'akahu:balance');
  assert.ok(kept, 'akahu:balance must survive an empty catalog');
  assert.equal(kept.visible, true);
  assert.equal(kept.size, '2x2');
  assert.deepEqual(kept.options, { account: 'savings' });
});

test('normalizeDashboardConfigWithExtensions keeps ext widgets of a disabled module', () => {
  ext.setExtensionModules([{
    id: 'akahu',
    enabled: false,
    status: 'disabled',
    capabilities: {
      widgets: [{ id: 'akahu:balance', defaultSize: '1x2' }],
    },
  }]);
  const cfg = ext.normalizeDashboardConfigWithExtensions([savedExtWidget]);
  const kept = cfg.find((w) => w.id === 'akahu:balance');
  assert.ok(kept, 'disabled-module layout must come back on re-enable');
  assert.deepEqual(kept.options, { account: 'savings' });
  assert.equal(kept.size, '2x2');
});

test('normalizeDashboardConfigWithExtensions still drops unknown core widget ids', () => {
  ext.setExtensionModules(sampleModules);
  const cfg = ext.normalizeDashboardConfigWithExtensions([
    { id: 'not-a-widget', visible: true, order: 0, size: '1x2' },
  ]);
  assert.equal(cfg.some((w) => w.id === 'not-a-widget'), false);
});

// An extension widget whose optionsSchema has no fields used to say "no task
// categories yet" - the copy of the tasks dialog. The dialog is opened through
// the real openWidgetOptions; the modal stub (test-browser-loader) hands back
// its content.
test('openExtensionWidgetOptions uses its own empty-schema copy, not the task-categories one', async () => {
  const { __test: dash } = await import('../public/pages/dashboard/index.ts');
  ext.setExtensionModules([{
    id: 'demo-ext', enabled: true, status: 'enabled',
    capabilities: { widgets: [{ id: 'demo-ext:summary', defaultSize: '1x2', optionsSchema: {} }] },
  }]);
  /** @type {{ __openModal?: (config: { content?: string, mount?: (body: any, lifecycle: { signal: AbortSignal }) => unknown, onClose?: () => void }) => void }} */
  const hooks = /** @type {any} */ (globalThis);
  /** @param {string} id @returns {Promise<string>} */
  const opened = async (id) => {
    const prev = hooks.__openModal;
    let content = '';
    hooks.__openModal = (config) => { content = mountedMarkup(config); config.onClose?.(); };
    try {
      await dash.openWidgetOptions(id, {});
      return content;
    } finally {
      hooks.__openModal = prev;
    }
  };
  const extension = await opened('demo-ext:summary');
  assert.match(extension, /dashboard\.optionExtensionEmpty/);
  assert.doesNotMatch(extension, /optionTaskCategoriesEmpty/);
  // Reach: the tasks dialog without categories still says its own sentence.
  assert.match(await opened('tasks'), /dashboard\.optionTaskCategoriesEmpty/);
});

test('a widget of a module gets the shell as `app`, taken before its script arrives', async () => {
  const { mountExtensionWidgets } = await import('../public/pages/dashboard/layout.ts');
  const { endModuleFeedback } = await import('../public/utils/toast-show.ts');
  const globals = /** @type {any} */ (globalThis);
  const before = { window: globals.window, document: globals.document, told: globals.__widgetTold };
  const entry = `data:text/javascript,${encodeURIComponent('export function renderWidget(container, context) { globalThis.__widgetTold = context; }')}`;
  ext.setExtensionModules([{ ...sampleModules[0], capabilities: { ...sampleModules[0].capabilities, widgets: [{ ...sampleModules[0].capabilities.widgets[0], entry }] } }]);
  /** @type {string[]} */
  const asked = [];
  const mount = { closest: () => ({ dataset: { widgetId: 'demo-ext:summary' } }), replaceChildren() {} };
  try {
    globals.window = {};
    globals.document = { getElementById: (/** @type {string} */ id) => { asked.push(id); return null; }, querySelectorAll: () => [] };
    const mounted = mountExtensionWidgets(/** @type {any} */ ({ querySelectorAll: () => [mount] }), /** @type {any} */ ([{ id: 'demo-ext:summary', size: '1x2' }]), /** @type {any} */ ({ id: 1 }));
    // The person leaves the overview while the script of the widget is still on its way.
    endModuleFeedback();
    await mounted;
    const { app, ...rest } = globals.__widgetTold;
    assert.deepEqual(rest, { size: '1x2', options: {}, user: { id: 1 } });
    assert.deepEqual([Object.keys(app).sort(), Object.isFrozen(app)], [['navigate', 'showToast'], true]);
    app.showToast('Saved', 'success');
    assert.deepEqual(asked, [], 'the toast belongs to the overview, not to the next module');
    app.showToast('Not saved', 'danger');
    assert.equal(asked.length, 1);
  } finally {
    ext.setExtensionModules(sampleModules);
    Object.assign(globals, { window: before.window, document: before.document, __widgetTold: before.told });
  }
});
