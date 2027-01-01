/**
 * Verifies that a page refresh survives the category manager modal closing
 * before its asynchronous DELETE request completes.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pageSource, pageSourceFiles } from './page-files.js';
import { litDocument, markupOf } from './lit-markup.js';

globalThis.HTMLElement = class HTMLElement extends EventTarget {};
globalThis.CustomEvent = class CustomEvent extends Event {
  constructor(type, init = {}) {
    super(type, init);
    this.detail = init.detail;
  }
};
globalThis.window = { yuvomi: { showToast() {} } };
globalThis.CSS = { escape: String };

let CategoryManager;
globalThis.customElements = {
  define(name, constructor) {
    if (name === 'yuvomi-category-manager') CategoryManager = constructor;
  },
};

const { api } = await import('/api.js');
await import('../public/components/category-manager/index.ts');
const { deleteCategory, renameCategory } = await import('../public/components/category-manager/mutations.ts');
const { groupSection, rowActionsHtml, rowMark, unifiedAddForm } = await import('../public/components/category-manager/markup.ts');
const { persistOrder, persistSubOrder, warnDragUnavailable } = await import('../public/components/category-manager/reorder.ts');
const { chooseAddIcon, chooseIcon } = await import('../public/components/category-manager/icons.ts');

function managerWithCategory(options = {}) {
  const manager = new CategoryManager();
  manager._renderShell = () => {};
  manager._load = () => {};
  manager.configure({ basePath: '/notes/categories', ...options });
  manager._cats = [{ id: 7, name: 'Old', scope: 'personal' }];
  manager._renderGroup = () => {};
  return manager;
}

test('the caller deleteConfirmKey reaches the confirmation dialog', async () => {
  let question;
  globalThis.__confirmOverModal = (...args) => { [question] = args; return false; };
  try {
    const manager = managerWithCategory({ deleteConfirmKey: 'shopping.deleteShopConfirm' });
    await deleteCategory(manager, '7');
    assert.match(question, /^shopping\.deleteShopConfirm/);
    assert.equal(manager._cats.length, 1);
  } finally {
    delete globalThis.__confirmOverModal;
  }
});

test('scope help supports focus, hover, touch and Escape before modal dismissal', () => {
  const attrs = new Map([['aria-expanded', 'false']]);
  const button = new EventTarget();
  button.setAttribute = (name, value) => attrs.set(name, value);
  button.getAttribute = (name) => attrs.get(name);
  const manager = managerWithCategory();
  manager._groupsEl = new EventTarget();
  manager._groupsEl.querySelector = () => button;
  const previousDocument = globalThis.document;
  globalThis.document = { activeElement: button };
  try {
    manager._wireScopeHelp();
    button.dispatchEvent(new Event('focus'));
    assert.equal(attrs.get('aria-expanded'), 'true');
    let stopped = false;
    const escape = new Event('keydown');
    escape.key = 'Escape';
    escape.stopPropagation = () => { stopped = true; };
    manager._groupsEl.dispatchEvent(escape);
    assert.ok(stopped, 'Escape must not dismiss the containing modal');
    assert.equal(attrs.get('aria-expanded'), 'false');
    button.dispatchEvent(new Event('click'));
    assert.equal(attrs.get('aria-expanded'), 'true');
    button.dispatchEvent(new Event('blur'));
    assert.equal(attrs.get('aria-expanded'), 'false');
    globalThis.document.activeElement = null;
    button.dispatchEvent(new Event('mouseenter'));
    assert.equal(attrs.get('aria-expanded'), 'true');
    button.dispatchEvent(new Event('mouseleave'));
    assert.equal(attrs.get('aria-expanded'), 'false');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('configured row icon resolver controls the rendered category glyph', () => {
  const manager = managerWithCategory({
    rowIconResolver: (category) => category.scope === 'personal' ? 'user-round' : 'house',
  });

  const markup = markupOf(rowMark(manager, { id: 7, name: 'Old', scope: 'personal', icon: 'fallback' }));

  assert.match(markup, /data-lucide="user-round"/);
  assert.doesNotMatch(markup, /data-lucide="fallback"/);
});

test('configured scope label key labels the unified scope selector', () => {
  const manager = managerWithCategory({
    unifiedAdd: true,
    groups: [
      { key: 'personal', labelKey: 'personal.label' },
      { key: 'household', labelKey: 'household.label' },
    ],
    addScopeLabelKey: 'custom.scope.label',
  });

  assert.match(markupOf(unifiedAddForm(manager)), /aria-label="custom\.scope\.label"/);
});

test('configured add-name limit reaches the unified category input', () => {
  const legacy = managerWithCategory({ unifiedAdd: true });
  const notes = managerWithCategory({ unifiedAdd: true, addMaxLength: 80 });

  assert.match(markupOf(unifiedAddForm(legacy)), /maxlength="60"/);
  assert.match(markupOf(unifiedAddForm(notes)), /maxlength="80"/);
});

test('configured group field renders categories returned with a scope', () => {
  const manager = managerWithCategory({
    groupField: 'scope',
    groups: [
      { key: 'personal', labelKey: 'personal.label' },
      { key: 'household', labelKey: 'household.label' },
    ],
  });
  manager._cats = [
    { id: 7, name: 'Mine', scope: 'personal' },
    { id: 8, name: 'Family', scope: 'household' },
  ];

  const markup = markupOf(groupSection(manager, manager._groups[1]));

  assert.match(markup, />Family</);
  assert.doesNotMatch(markup, />Mine</);
});

test('configured group field submits a household category with the API scope contract', async () => {
  let posted;
  api.post = async (path, body) => {
    posted = { path, body };
    return { data: { id: 8, ...body } };
  };
  const manager = managerWithCategory({
    groupField: 'scope',
    groups: [
      { key: 'personal', labelKey: 'personal.label' },
      { key: 'household', labelKey: 'household.label' },
    ],
    unifiedAdd: true,
  });
  const input = { value: 'Family' };
  const form = {
    dataset: { group: 'personal' },
    querySelector(selector) {
      return selector === 'input' ? input : { value: 'household' };
    },
  };

  await manager._onSubmit({
    preventDefault() {},
    target: { closest: (selector) => selector === '.cat-add-form' ? form : null },
  });

  assert.deepEqual(posted, {
    path: '/notes/categories',
    body: { name: 'Family', scope: 'household' },
  });
  assert.equal(manager._cats.at(-1).scope, 'household');
});

test('a 409 reopens rename with the rejected value', async () => {
  const previousPut = api.put;
  const defaults = [];
  const answers = ['Rejected', null];
  let attempts = 0;
  globalThis.__promptModal = (_label, defaultValue) => {
    defaults.push(defaultValue);
    return answers.shift();
  };
  api.put = async () => {
    attempts += 1;
    throw Object.assign(new Error('exists'), { status: 409 });
  };
  try {
    const manager = managerWithCategory();
    await renameCategory(manager, '7');

    assert.deepEqual(defaults, ['Old', 'Rejected']);
    assert.equal(attempts, 1);
    assert.equal(manager._cats[0].name, 'Old');
  } finally {
    api.put = previousPut;
    delete globalThis.__promptModal;
  }
});

test('a non-409 rename error stops without reopening', async () => {
  const previousPut = api.put;
  const defaults = [];
  globalThis.__promptModal = (_label, defaultValue) => {
    defaults.push(defaultValue);
    return 'Offline name';
  };
  api.put = async () => {
    throw Object.assign(new Error('offline'), { status: 0 });
  };
  try {
    const manager = managerWithCategory();
    await renameCategory(manager, '7');

    assert.deepEqual(defaults, ['Old']);
    assert.equal(manager._cats[0].name, 'Old');
  } finally {
    api.put = previousPut;
    delete globalThis.__promptModal;
  }
});

test('a successful retry persists the accepted rename', async () => {
  const previousPut = api.put;
  const defaults = [];
  const answers = ['Taken', 'Accepted'];
  let attempts = 0;
  globalThis.__promptModal = (_label, defaultValue) => {
    defaults.push(defaultValue);
    return answers.shift();
  };
  api.put = async (_path, body) => {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error('exists'), { status: 409 });
    return { data: { id: 7, name: body.name, scope: 'personal' } };
  };
  try {
    const manager = managerWithCategory();
    let changes = 0;
    manager.addEventListener('category-manager-changed', () => { changes += 1; });
    await renameCategory(manager, '7');

    assert.deepEqual(defaults, ['Old', 'Taken']);
    assert.equal(attempts, 2);
    assert.equal(manager._cats[0].name, 'Accepted');
    assert.equal(changes, 1);
  } finally {
    api.put = previousPut;
    delete globalThis.__promptModal;
  }
});

test('a stale 409 reports the error without reopening rename in a newer modal context', async () => {
  const previousPut = api.put;
  const previousShowToast = globalThis.window.yuvomi.showToast;
  const defaults = [];
  const toasts = [];
  let contextId = 'rename-context';
  let attempts = 0;
  globalThis.__modalContextId = () => contextId;
  globalThis.__promptModal = (_label, defaultValue) => {
    defaults.push(defaultValue);
    return defaults.length === 1 ? 'Rejected' : null;
  };
  globalThis.window.yuvomi.showToast = (message, tone) => { toasts.push({ message, tone }); };
  api.put = async () => {
    attempts += 1;
    contextId = 'newer-modal-context';
    throw Object.assign(new Error('exists'), { status: 409 });
  };
  try {
    const manager = managerWithCategory();
    await renameCategory(manager, '7');

    assert.deepEqual(defaults, ['Old']);
    assert.equal(attempts, 1);
    // Der Satz der App, nie der Text des Fehlers (#1909).
    assert.deepEqual(toasts, [{ message: 'common.errorGeneric', tone: 'danger' }]);
    assert.equal(manager._cats[0].name, 'Old');
  } finally {
    api.put = previousPut;
    globalThis.window.yuvomi.showToast = previousShowToast;
    delete globalThis.__modalContextId;
    delete globalThis.__promptModal;
  }
});

test('cancelling rename sends no request and keeps the category', async () => {
  const previousPut = api.put;
  let attempts = 0;
  globalThis.__promptModal = () => null;
  api.put = async () => {
    attempts += 1;
    return { data: { id: 7, name: 'Unexpected', scope: 'personal' } };
  };
  try {
    const manager = managerWithCategory();
    await renameCategory(manager, '7');

    assert.equal(attempts, 0);
    assert.equal(manager._cats[0].name, 'Old');
  } finally {
    api.put = previousPut;
    delete globalThis.__promptModal;
  }
});

test('das verzoegerte DELETE meldet sich beim Zuhoerer, der sich nicht abgemeldet hat', async () => {
  let finishDelete;
  let signalDeleteStarted;
  const deleteStarted = new Promise((resolve) => { signalDeleteStarted = resolve; });
  api.delete = () => {
    signalDeleteStarted();
    return new Promise((resolve) => { finishDelete = resolve; });
  };

  const details = [];
  const manager = managerWithCategory();
  manager.addEventListener('category-manager-changed', (e) => { details.push(e.detail); });

  // test-browser-loader.mjs loest confirmOverModal() bereits zu true auf. Auf die
  // Anfrage selbst warten, statt anzunehmen, dass dynamischer Import und Bestaetigung
  // nach einer Runde der Ereignisschleife beide durch sind.
  const deletion = deleteCategory(manager, '7');
  await deleteStarted;

  // Der Loeschdialog hat das Modal an dieser Stelle laengst geschlossen. Der
  // Zuhoerer haengt am Element, nicht am Dokument, und meldet sich nicht ab -
  // genau das haelt der Wachhund in test-frontend-audit.js ueber alle Aufrufer fest.
  finishDelete({ data: null });
  await deletion;

  assert.deepEqual(details.map(({ action, key }) => ({ action, key })), [{ action: 'delete', key: '7' }]);
  assert.deepEqual(manager._cats, []);
});

test('ein fehlgeschlagenes DELETE behaelt die Kategorie und meldet keine Aenderung', async () => {
  api.delete = async () => { throw new Error('offline'); };
  let eventCount = 0;
  const manager = managerWithCategory();
  manager.addEventListener('category-manager-changed', () => { eventCount += 1; });

  await deleteCategory(manager, '7');

  assert.equal(eventCount, 0);
  assert.equal(manager._cats.length, 1);
});

test('ohne Argument traegt das Ereignis ein leeres detail, kein undefined', () => {
  // `refresh(e.detail)` in notes/dialogs/category-manager.ts liest `change.action` - kaeme hier `undefined`
  // heraus, wuerde jede Mutation ausser dem Loeschen am Zugriff scheitern.
  let seen = 'nicht gefeuert';
  const manager = managerWithCategory();
  manager.addEventListener('category-manager-changed', (e) => { seen = e.detail; });

  manager._notifyChanged();

  assert.deepEqual(seen, {});
});

// --------------------------------------------------------------------------
// Sprache der Liste (#1859)
// --------------------------------------------------------------------------
// Budget ist der eine Aufrufer, dessen Route die Labels auf dem Server
// uebersetzt. Ohne `lang` antwortet sie in der Haushaltssprache - die
// Oberflaeche ist aber je Browser gewaehlt, und ein Mitglied mit anderer
// Browsersprache saehe sonst im Verwalter eine andere Sprache als ringsum.
async function listPathFor(options, locale) {
  const previousGet = api.get;
  const previousLocale = globalThis.__locale;
  const paths = [];
  api.get = async (path) => { paths.push(path); return { data: [{ key: 'housing', name: 'Housing' }] }; };
  if (locale === undefined) delete globalThis.__locale; else globalThis.__locale = locale;
  try {
    const manager = managerWithCategory(options);
    await manager._fetch();
    assert.deepEqual(manager._cats, [{ key: 'housing', name: 'Housing' }]);
    return paths;
  } finally {
    api.get = previousGet;
    if (previousLocale === undefined) delete globalThis.__locale; else globalThis.__locale = previousLocale;
  }
}

test('localizedLabels: die Liste wird in der Oberflaechensprache des Browsers angefragt', async () => {
  assert.deepEqual(
    await listPathFor({ basePath: '/budget/categories', localizedLabels: true }, 'en'),
    ['/budget/categories?lang=en'],
  );
  // Die Sprache wird je Abruf gelesen, nicht beim configure() eingefroren, und
  // ein Tag mit Region geht unverstuemmelt durch.
  assert.deepEqual(
    await listPathFor({ basePath: '/budget/categories', localizedLabels: true }, 'pt-BR'),
    ['/budget/categories?lang=pt-BR'],
  );
});

test('ohne localizedLabels bleibt der Listenpfad der nackte basePath', async () => {
  // Die acht uebrigen Aufrufer uebersetzen im Browser; ihre Routen kennen kein
  // `lang`, und ein angehaengter Parameter waere nur ein zweiter Cache-Schluessel
  // neben dem, unter dem die Seite dieselbe Liste holt.
  assert.deepEqual(await listPathFor({ basePath: '/tasks/categories' }, 'en'), ['/tasks/categories']);
});

test('localizedLabels: Schreibwege tragen die Sprache nicht', async () => {
  const previousPut = api.put;
  const previousDelete = api.delete;
  const paths = [];
  globalThis.__promptModal = () => 'New';
  globalThis.__confirmOverModal = () => true;
  api.put = async (path) => { paths.push(path); return { data: { id: 7, name: 'New' } }; };
  api.delete = async (path) => { paths.push(path); return { data: null }; };
  try {
    const manager = managerWithCategory({ basePath: '/budget/categories', localizedLabels: true });
    await renameCategory(manager, '7');
    await deleteCategory(manager, '7');
    assert.deepEqual(paths, ['/budget/categories/7', '/budget/categories/7']);
  } finally {
    api.put = previousPut;
    api.delete = previousDelete;
    delete globalThis.__promptModal;
    delete globalThis.__confirmOverModal;
  }
});

// #1909: der Verwalter zeigt den Satz der App, nicht den des Servers - dort,
// wo der Aufrufer es verlangt (`errorFallbackKey`, heute der Einkauf).
const serverAnswer = (status, error, reason) => Object.assign(new Error(error), {
  status, data: { error, code: status, ...(reason ? { reason } : {}) },
});

test('errorFallbackKey: ein Fehler ohne bekannten Grund zeigt den allgemeinen Satz, nie den des Servers', () => {
  const manager = managerWithCategory({ basePath: '/shopping/stores', errorFallbackKey: 'common.errorGeneric' });
  assert.equal(manager._errMsg(serverAnswer(400, 'Name ist erforderlich.')), 'common.errorGeneric');
  assert.equal(manager._errMsg(serverAnswer(409, 'Diesen Laden gibt es schon.', 'some_future_reason')), 'common.errorGeneric');
  // Ein Fall, den die App kennt, bekommt seinen Satz - auch ein fremder des Verwalters.
  assert.equal(manager._errMsg(serverAnswer(409, 'Store already exists.', 'shopping_store_exists')), 'shopping.errorStoreExists');
  assert.equal(manager._errMsg(serverAnswer(404, 'Store not found.', 'shopping_store_not_found')), 'shopping.errorStoreGone');
  assert.equal(manager._errMsg(serverAnswer(403, 'Not authorized.')), 'common.errorNoPermission');
  // Die eigenen Gruende des Verwalters bleiben, wie sie waren.
  assert.equal(manager._errMsg(serverAnswer(409, 'Category already exists.', 'category_exists')), 'category.errorExists');
  assert.equal(manager._errMsg(serverAnswer(400, 'The last category cannot be deleted.', 'category_last')), 'category.errorLast');
});

// Seit der letzten Scheibe von #1909 nennen alle Module ihre Faelle: auch ohne
// errorFallbackKey kommt der Text des Servers nie mehr in den Toast.
test('ohne errorFallbackKey sagt der Verwalter den allgemeinen Satz, nie den des Servers', () => {
  const manager = managerWithCategory();
  assert.equal(manager._errMsg(serverAnswer(400, 'Name ist erforderlich.')), 'common.errorGeneric');
  assert.equal(manager._errMsg(serverAnswer(404, 'Category not found.')), 'common.errorGeneric');
  assert.equal(manager._errMsg(serverAnswer(409, 'Category already exists.', 'category_exists')), 'category.errorExists');
  for (const [reason, key] of [
    ['budget_category_not_found', 'category.errorGone'],
    ['budget_subcategory_not_found', 'category.errorSubGone'],
    ['tasks_category_not_found', 'category.errorGone'],
    ['contacts_category_not_found', 'category.errorGone'],
    ['notes_category_not_found', 'category.errorGone'],
    ['pantry_location_not_found', 'pantry.errorLocationGone'],
    ['pantry_location_exists', 'pantry.errorLocationExists'],
    ['pantry_location_last', 'pantry.errorLocationLast'],
  ]) {
    assert.equal(manager._errMsg(serverAnswer(reason.endsWith('_last') ? 400 : 404, 'Server sentence.', reason)), key, reason);
  }
});

test('laesst sich SortableJS nicht laden, warnt der Verwalter einmal und schweigt danach', () => {
  const manager = managerWithCategory();
  const warn = console.warn;
  let warned = 0;
  console.warn = () => { warned += 1; };
  try {
    warnDragUnavailable(manager, new Error('offline'));
    warnDragUnavailable(manager, new Error('offline'));
  } finally {
    console.warn = warn;
  }
  assert.equal(warned, 1);
});

test('die eigenen Gruende des Verwalters sagen seinen Satz, mit der Zahl der Eintraege', () => {
  const manager = managerWithCategory();
  for (const [reason, sentence] of [
    ['category_in_use', 'category.errorInUse{"count":3}'], ['category_last', 'category.errorLast'], ['category_exists', 'category.errorExists'],
    ['subcategory_in_use', 'category.errorSubInUse{"count":3}'], ['subcategory_last', 'category.errorSubLast'], ['subcategory_exists', 'category.errorSubExists'],
  ]) assert.equal(manager._errMsg({ status: 409, data: { reason, count: 3 } }), sentence, reason);
});

// Der Server zaehlt nur, was die Person sieht (test:household-visibility): bei 0
// steht der Satz ohne Zahl da, und nichts deutet auf verborgene Eintraege.
test('eine Kategorie in Benutzung ohne sichtbaren Eintrag sagt den Satz ohne Zahl', () => {
  const manager = managerWithCategory();
  assert.equal(manager._errMsg({ status: 409, data: { reason: 'category_in_use', count: 0 } }), 'category.errorStillInUse');
});

test('ein Inventar-Ort mit Gegenstaenden anderer sagt seinen eigenen Satz', () => {
  const manager = managerWithCategory({ errorFallbackKey: 'common.errorGeneric' });
  assert.equal(manager._errMsg(Object.assign(new Error('x'), { status: 403, data: { reason: 'inventory_holds_items_of_others' } })), 'inventory.errorHoldsItemsOfOthers');
});

// Der Einkauf verlangt den allgemeinen Satz an beiden Verwaltern: test:shopping-page
// misst errorFallbackKey an dem, was die Seite den beiden Verwaltern uebergibt.

// #1909: sagt der Server, dass es die Zeile nicht mehr gibt (jemand anderes hat
// sie geloescht, waehrend der Dialog offen war), holt der Manager seine Liste
// selbst neu und meldet dem Aufrufer eine Aenderung - der Satz raet nicht mehr
// zum Neuladen. Gefahren wird das echte `_delete` bis in sein catch.
async function deleteAnswering(err, { connected = true, options = {} } = {}) {
  const manager = managerWithCategory({ basePath: '/shopping/stores', errorFallbackKey: 'common.errorGeneric', ...options });
  let loads = 0;
  manager._load = () => { loads += 1; };
  manager.isConnected = connected;
  let changed = 0;
  const details = [];
  manager.addEventListener('category-manager-changed', (e) => { changed += 1; details.push(e.detail); });
  const toasts = [];
  const previousToast = globalThis.window.yuvomi.showToast;
  globalThis.window.yuvomi.showToast = (text, kind) => toasts.push([text, kind]);
  globalThis.__confirmOverModal = () => true;
  // Direkt gesetzt wie in den Faellen oben: sie haben `api.delete` ersetzt.
  const previousDelete = api.delete;
  api.delete = async () => { throw err; };
  try {
    await deleteCategory(manager, '7');
  } finally {
    delete globalThis.__confirmOverModal;
    api.delete = previousDelete;
    globalThis.window.yuvomi.showToast = previousToast;
  }
  // Nicht aufzaehlbar: die Faelle oben vergleichen das Ergebnis als Ganzes.
  return Object.defineProperties({ loads, changed, toasts }, {
    details: { value: details }, rows: { value: manager._cats.length },
  });
}

test('a row that is gone on the server reloads the manager and tells the page', async () => {
  const gone = serverAnswer(404, 'Store not found.', 'shopping_store_not_found');
  assert.deepEqual(await deleteAnswering(gone), {
    loads: 1, changed: 1, toasts: [['shopping.errorStoreGone', 'danger']],
  });
  // Beim Loeschen ist das Element schon aus dem Dokument: nichts zu zeichnen,
  // aber die Seite darunter muss es trotzdem erfahren.
  const detached = await deleteAnswering(gone, { connected: false });
  assert.equal(detached.loads, 0);
  assert.equal(detached.changed, 1);
});

test('any other failure reloads nothing', async () => {
  for (const err of [
    serverAnswer(404, 'Not found.'),
    serverAnswer(409, 'Store already exists.', 'shopping_store_exists'),
    serverAnswer(403, 'Not authorized.', 'shopping_store_not_found'),
    serverAnswer(500, 'Internal error.'),
  ]) {
    const { loads, changed, toasts } = await deleteAnswering(err);
    assert.equal(loads, 0);
    assert.equal(changed, 0);
    assert.equal(toasts.length, 1);
  }
});

test('a failing load does not start another load', async () => {
  const manager = new CategoryManager();
  manager._renderShell = () => {};
  let fetches = 0;
  let changed = 0;
  manager.addEventListener('category-manager-changed', () => { changed += 1; });
  manager._fetch = async () => { fetches += 1; throw serverAnswer(404, 'Store not found.', 'shopping_store_not_found'); };
  await manager._load();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetches, 1);
  assert.equal(changed, 0);
});

// #1909, Folge: wer eine Zeile loescht, die jemand anderes schon geloescht hat,
// hat sein Ziel erreicht. Den Grund dafuer nennt der AUFRUFER
// (`alreadyDeletedReason`) - die Komponente kennt keinen Grund eines Moduls,
// und ohne die Option aendert sich fuer niemanden etwas.
test('alreadyDeletedReason: deleting a row that is already gone takes the success path', async () => {
  for (const [basePath, reason] of [
    ['/shopping/stores', 'shopping_store_not_found'],
    ['/shopping/categories', 'shopping_category_not_found'],
  ]) {
    const result = await deleteAnswering(serverAnswer(404, 'Not found.', reason), {
      options: { basePath, alreadyDeletedReason: reason },
    });
    assert.deepEqual(result.toasts, [['category.deleted', 'default']], reason);
    assert.equal(result.rows, 0, 'the row left the manager');
    assert.equal(result.changed, 1);
    assert.deepEqual(result.details.map(({ action, key, item }) => ({ action, key, id: item?.id })),
      [{ action: 'delete', key: '7', id: 7 }], 'the same event detail as any delete');
    // Der Erfolgsweg laedt nicht neu - das tut nur `_fail`.
    assert.equal(result.loads, 0);
  }
});

test('alreadyDeletedReason: any other failure of a delete stays a failure', async () => {
  const options = { alreadyDeletedReason: 'shopping_store_not_found' };
  for (const [err, sentence, toldPage] of [
    [serverAnswer(404, 'Not found.'), 'common.errorGeneric', false],
    [serverAnswer(500, 'Internal error.'), 'common.errorGeneric', false],
    [serverAnswer(403, 'Not authorized.', 'shopping_store_not_found'), 'common.errorNoPermission', false],
    [serverAnswer(404, 'Not found.', 'some_future_not_found'), 'common.errorGeneric', false],
    [serverAnswer(400, 'The last category cannot be deleted.', 'category_last'), 'category.errorLast', false],
    // Ein anderes Ding ist weg, nicht diese Zeile: Fehler, und `_fail` laedt neu.
    [serverAnswer(404, 'Category not found.', 'shopping_category_not_found'), 'shopping.errorCategoryGone', true],
    [Object.assign(new Error('offline'), { status: 0 }), 'common.errorOfflineMutation', false],
  ]) {
    const result = await deleteAnswering(err, { options });
    assert.deepEqual(result.toasts, [[sentence, 'danger']]);
    assert.equal(result.rows, 1, 'the row stays');
    assert.equal(result.changed, toldPage ? 1 : 0);
    assert.ok(result.details.every((d) => d.action !== 'delete'));
  }
});

test('alreadyDeletedReason: a reason outside the allowlist of gone reasons never counts', async () => {
  // `isAlreadyDeleted` fragt GONE_REASONS: ein Aufrufer kann keinen beliebigen
  // Grund zum Erfolg erklaeren (etwa "in Benutzung").
  for (const reason of ['category_in_use', 'category_last', 'some_future_not_found']) {
    const result = await deleteAnswering(serverAnswer(409, 'Refused.', reason), {
      options: { alreadyDeletedReason: reason },
    });
    assert.equal(result.rows, 1, reason);
    assert.equal(result.toasts[0][1], 'danger', reason);
  }
});

test('without alreadyDeletedReason a failed delete stays a failure', async () => {
  // Eine blanke 404 ohne Grund, und selbst ein Grund des Einkaufs zaehlt ohne
  // die Option nicht.
  const base = { basePath: '/notes/categories', errorFallbackKey: undefined };
  const blank = await deleteAnswering(serverAnswer(404, 'Category not found.'), { options: base });
  assert.deepEqual(blank.toasts, [['common.errorGeneric', 'danger']], 'nie der Text des Servers (#1909)');
  assert.equal(blank.rows, 1);
  assert.equal(blank.changed, 0);
  const named = await deleteAnswering(serverAnswer(404, 'Store not found.', 'shopping_store_not_found'), { options: base });
  assert.equal(named.rows, 1);
  assert.equal(named.toasts[0][1], 'danger');
  for (const ignored of ['', null, 42, {}]) {
    const result = await deleteAnswering(serverAnswer(404, 'Store not found.', 'shopping_store_not_found'), {
      options: { alreadyDeletedReason: ignored },
    });
    assert.equal(result.rows, 1, `alreadyDeletedReason: ${JSON.stringify(ignored)}`);
  }
});

test('every page names the alreadyDeletedReason of its manager, once per manager', async () => {
  const { readFileSync } = await import('node:fs');
  const { withoutCommentsKeepingLines } = await import('./source-text.js');
  const dir = new URL('../public/pages/', import.meta.url);
  const found = [];
  for (const file of pageSourceFiles()) {
    const page = withoutCommentsKeepingLines(readFileSync(new URL(file, dir), 'utf8'));
    for (const m of page.matchAll(/alreadyDeletedReason:\s*'([^']+)'/g)) found.push(`${file}: ${m[1]}`);
  }
  assert.deepEqual(found.sort(), [
    // #1909: die Orte und Kategorien des Inventars nennen ihr "gibt es nicht mehr",
    // seit der letzten Scheibe auch Budget, Aufgaben, Kontakte, Notizen und Vorrat.
    'budget/dialogs/category-manager.ts: budget_category_not_found',
    'contacts/dialogs/category-manager.ts: contacts_category_not_found',
    'inventory/dialogs/managers.ts: inventory_category_not_found',
    'inventory/dialogs/managers.ts: inventory_location_not_found',
    'notes/dialogs/category-manager.ts: notes_category_not_found',
    'pantry/dialogs/locations.ts: pantry_location_not_found',
    'shopping/dialogs/managers.ts: shopping_category_not_found',
    'shopping/dialogs/managers.ts: shopping_store_not_found',
    'tasks/dialogs/tags.ts: routine_area_not_found',
    'tasks/dialogs/tags.ts: tasks_category_not_found',
  ]);
});

// #1929: der Einkauf verwaltet mit dieser Komponente Laeden. Die Rueckfrage hatte
// schon eigene Keys, die drei Erfolgs-Toasts und der Name des Loeschknopfs nicht:
// wer einen Laden loeschte, las "Kategorie geloescht". Gefahren werden die echten
// Wege (`_onSubmit`, `_rename`, `_delete`, `_rowActionsHtml`), je einmal MIT den
// Optionen und einmal OHNE - ohne sie bleibt exakt der bisherige Key.
const STORE_WORDING = {
  addedKey: 'shopping.storeAdded',
  renamedKey: 'shopping.storeRenamed',
  deletedKey: 'shopping.storeDeleted',
  deleteNamedKey: 'shopping.storeDeleteNamed',
};

/** Anlegen, umbenennen und loeschen: die drei Toasts in dieser Reihenfolge. */
async function successToasts(options) {
  const manager = managerWithCategory(options);
  const toasts = [];
  const previousToast = globalThis.window.yuvomi.showToast;
  globalThis.window.yuvomi.showToast = (text, kind) => toasts.push([text, kind]);
  const previous = { post: api.post, put: api.put, delete: api.delete };
  api.post = async (_path, body) => ({ data: { id: 8, ...body } });
  api.put = async (_path, body) => ({ data: { id: 7, ...body } });
  api.delete = async () => ({ data: null });
  globalThis.__promptModal = () => 'Renamed';
  globalThis.__confirmOverModal = () => true;
  try {
    const input = { value: 'Fresh' };
    const form = { dataset: { group: '' }, querySelector: (selector) => (selector === 'input' ? input : null) };
    await manager._onSubmit({
      preventDefault() {},
      target: { closest: (selector) => (selector === '.cat-add-form' ? form : null) },
    });
    await renameCategory(manager, '7');
    await deleteCategory(manager, '7');
  } finally {
    Object.assign(api, previous);
    delete globalThis.__promptModal;
    delete globalThis.__confirmOverModal;
    globalThis.window.yuvomi.showToast = previousToast;
  }
  return toasts;
}

/** Die Namen der Zeilenaktionen, wie `t` aus dem Loader sie schreibt. Seit R19
 *  stehen sie als Eintraege im Mehr-Menue der Zeile (Text des Eintrags). */
function rowActionLabels(options, rowOptions = {}) {
  const manager = managerWithCategory(options);
  const html = rowActionsHtml(manager, 'Rewe', { isFirst: false, isLast: false, ...rowOptions });
  return [...html.matchAll(/class="popover-menu__item[^"]*"[\s\S]*?<span>([a-zA-Z.]+)\{/g)].map((m) => m[1]);
}

// R19 (Critique 2026-10-16): "Lagerorte verwalten" kuerzte die Namen mobil auf
// fuenf Zeichen - vier 48px-Icons standen in jeder Zeile. Jetzt EIN Mehr-Knopf
// (Regel R18: hoechstens zwei sichtbare Zeilenaktionen plus Mehr); der Name
// bleibt das Umbenennen-Ziel, Auf/Ab stehen fuer Tastatur und Schalter im Menue.
test('R19: eine Kategoriezeile traegt einen Mehr-Knopf statt vier Icons', () => {
  const manager = managerWithCategory({});
  const html = rowActionsHtml(manager, 'Rewe', { isFirst: true, isLast: false });
  assert.equal((html.match(/class="row-action /g) ?? []).length, 1, 'genau ein sichtbarer Zeilenknopf');
  assert.match(html, /class="row-action row-action--more[^"]*"[^>]*aria-label="common\.moreActionsNamed\{/);
  assert.match(html, /data-action="up"[^>]*disabled|disabled[^>]*data-action="up"/, 'an der Kante ist der Schritt gesperrt');
  assert.match(html, /popover-menu__item--danger[^"]*"\s*data-action="delete"/, 'Loeschen bleibt als Gefahr markiert');
});

test('wording options: a manager configured for stores names the store in all three toasts', async () => {
  assert.deepEqual(await successToasts(STORE_WORDING), [
    ['shopping.storeAdded', 'success'],
    ['shopping.storeRenamed', 'success'],
    ['shopping.storeDeleted', 'default'],
  ]);
});

test('wording options: without them the three toasts are exactly the keys they were', async () => {
  assert.deepEqual(await successToasts({}), [
    ['category.added', 'success'],
    ['category.renamed', 'success'],
    ['category.deleted', 'default'],
  ]);
});

test('wording options: the delete button is named after the caller\'s thing', () => {
  assert.deepEqual(rowActionLabels(STORE_WORDING), [
    'category.renameNamed', 'category.moveUpNamed', 'category.moveDownNamed', 'shopping.storeDeleteNamed',
  ]);
  // Eine Unterzeile ist keine Zeile des Aufrufers: sie behaelt ihren eigenen Namen.
  assert.equal(rowActionLabels(STORE_WORDING, { sub: true }).at(-1), 'category.deleteSubNamed');
});

test('wording options: without them the delete button keeps today\'s name', () => {
  assert.deepEqual(rowActionLabels({}), [
    'category.renameNamed', 'category.moveUpNamed', 'category.moveDownNamed', 'category.deleteNamed',
  ]);
  assert.equal(rowActionLabels({}, { sub: true }).at(-1), 'category.deleteSubNamed');
});

test('wording options: an empty or missing value never blanks a text', async () => {
  const blank = { addedKey: '', renamedKey: null, deletedKey: undefined, deleteNamedKey: '' };
  assert.deepEqual((await successToasts(blank)).map(([text]) => text), [
    'category.added', 'category.renamed', 'category.deleted',
  ]);
  assert.equal(rowActionLabels(blank).at(-1), 'category.deleteNamed');
});

// #2810: a manager whose keys are ids (the pantry locations) sends the order as
// numbers; every other manager keeps sending the key text its route reads.
/** @param {Record<string, unknown>} options */
async function sentOrder(options) {
  const manager = managerWithCategory(options);
  manager._fetch = async () => {};
  manager._notifyChanged = () => {};
  const previousPatch = api.patch;
  /** @type {any} */
  let sent = null;
  api.patch = async (/** @type {string} */ _path, /** @type {any} */ body) => { sent = body; return { data: [] }; };
  try {
    await persistOrder(manager, '', ['5', '3', '12'], '3');
  } finally {
    api.patch = previousPatch;
  }
  return sent?.order;
}

test('numericKeys: the order goes out as numbers', async () => {
  assert.deepEqual(await sentOrder({ numericKeys: true }), [5, 3, 12]);
});

test('without numericKeys the order stays the key text', async () => {
  assert.deepEqual(await sentOrder({}), ['5', '3', '12']);
  assert.deepEqual(await sentOrder({ numericKeys: 'yes' }), ['5', '3', '12'], 'only a real true switches it on');
});

// The order of the sub rows (child locations of the inventory) follows the
// same option: `PATCH basePath/{parent}/subcategories/reorder`.
/** @param {Record<string, unknown>} options */
async function sentSubOrder(options) {
  const manager = managerWithCategory(options);
  manager._fetch = async () => {};
  manager._renderSublist = () => {};
  manager._notifyChanged = () => {};
  const previousPatch = api.patch;
  /** @type {any} */
  let sent = null;
  /** @type {string} */
  let sentPath = '';
  api.patch = async (/** @type {string} */ path, /** @type {any} */ body) => { sentPath = path; sent = body; return { data: [] }; };
  try {
    await persistSubOrder(manager, '7', ['5', '3', '12'], '3');
  } finally {
    api.patch = previousPatch;
  }
  return { path: sentPath, order: sent?.order };
}

test('numericKeys: the order of the sub rows goes out as numbers too', async () => {
  const sent = await sentSubOrder({ numericKeys: true });
  assert.match(sent.path, /\/7\/subcategories\/reorder$/);
  assert.deepEqual(sent.order, [5, 3, 12]);
});

test('without numericKeys the order of the sub rows stays the key text', async () => {
  assert.deepEqual((await sentSubOrder({})).order, ['5', '3', '12']);
});

// The shopping categories joined in #2810 (group 8): their keys are row ids too,
// and the route reads the order as numbers.
test('numericKeys: only the managers keyed by row ids switch it on (pantry and inventory locations, shopping categories, routine areas)', async () => {
  const { readFileSync } = await import('node:fs');
  const { withoutCommentsKeepingLines } = await import('./source-text.js');
  const dir = new URL('../public/pages/', import.meta.url);
  const found = [];
  for (const file of pageSourceFiles()) {
    const page = withoutCommentsKeepingLines(readFileSync(new URL(file, dir), 'utf8'));
    for (const m of page.matchAll(/basePath:\s*'([^']+)'[\s\S]*?\}\);/g)) {
      if (/numericKeys:\s*true/.test(m[0])) found.push(`${file}: ${m[1]}`);
    }
  }
  assert.deepEqual(found.sort(), ['inventory/dialogs/managers.ts: /inventory/locations', 'pantry/dialogs/locations.ts: /pantry/locations', 'shopping/dialogs/managers.ts: /shopping/categories', 'tasks/dialogs/tags.ts: /tasks/routine-areas']);
});

// ── Icons of one's own categories (#1991) ───────────────────────────────────

/**
 * A manager with icon picking on, and a picker that answers with `choice`.
 * @param {string | null} [choice]
 * @param {Record<string, unknown>} [options]
 * @returns {any}
 */
function iconManager(choice, options = {}) {
  const manager = /** @type {any} */ (managerWithCategory({ basePath: '/pantry/locations', iconFallback: 'package', ...options }));
  manager._cats = [{ id: 7, name: 'Old', icon: 'leaf' }];
  manager.asked = [];
  manager._pickIcon = async (/** @type {string} */ current) => { manager.asked.push(current); return choice; };
  manager.changes = 0;
  manager.addEventListener('category-manager-changed', () => { manager.changes++; });
  return manager;
}

/**
 * @param {(path: string, body: any) => unknown} put
 * @param {(calls: any[]) => Promise<void>} run
 */
async function withPut(put, run) {
  const previous = api.put;
  /** @type {any[]} */
  const calls = [];
  api.put = async (/** @type {string} */ path, /** @type {any} */ body) => { calls.push({ path, body }); return put(path, body); };
  try { await run(calls); } finally { api.put = previous; }
}

const saved = (/** @type {string} */ _path, /** @type {any} */ body) => ({ data: { id: 7, name: 'Old', ...body } });

test('choosing a row icon sends the icon alone and tells the page', async () => {
  await withPut(saved, async (calls) => {
    const manager = iconManager('bike');
    await chooseIcon(manager, '7');
    assert.deepEqual(manager.asked, ['leaf']);
    assert.deepEqual(calls, [{ path: '/pantry/locations/7', body: { icon: 'bike' } }]);
    assert.equal(manager._cats[0].icon, 'bike');
    assert.equal(manager.changes, 1);
  });
});

test('closing the picker or choosing the same icon sends nothing', async () => {
  await withPut(saved, async (calls) => {
    await chooseIcon(iconManager(undefined), '7');
    await chooseIcon(iconManager('leaf'), '7');
    assert.deepEqual(calls, []);
  });
});

test('"no icon" stores the module default', async () => {
  await withPut(saved, async (calls) => {
    await chooseIcon(iconManager(null), '7');
    assert.deepEqual(calls[0].body, { icon: 'package' });
  });
});

test('a failed icon save keeps the old icon and can be tried again', async () => {
  let fail = true;
  await withPut((path, body) => {
    if (fail) throw Object.assign(new Error('offline'), { status: 0 });
    return saved(path, body);
  }, async (calls) => {
    const manager = iconManager('bike');
    await chooseIcon(manager, '7');
    assert.equal(manager._cats[0].icon, 'leaf');
    assert.equal(manager.changes, 0);
    fail = false;
    await chooseIcon(manager, '7');
    assert.equal(calls.length, 2);
    assert.equal(manager._cats[0].icon, 'bike');
  });
});

test('a second tap during a slow save asks nothing and sends nothing', async () => {
  /** @type {() => void} */
  let release = () => {};
  await withPut((path, body) => new Promise((resolve) => { release = () => resolve(saved(path, body)); }), async (calls) => {
    const manager = iconManager('bike');
    const first = chooseIcon(manager, '7');
    await new Promise((resolve) => setImmediate(() => resolve(undefined)));
    await chooseIcon(manager, '7');
    release();
    await first;
    assert.equal(manager.asked.length, 1);
    assert.equal(calls.length, 1);
  });
});

/** A drawn icon button: its slot, its attributes, and how often it got the focus. */
function drawnButton() {
  const slot = litDocument.createElement('span');
  /** @type {Map<string, string>} */
  const attributes = new Map();
  const button = {
    slot, attributes, focused: 0,
    focus() { button.focused++; },
    closest: () => null,
    setAttribute: (/** @type {string} */ name, /** @type {string} */ value) => { attributes.set(name, value); },
    removeAttribute: (/** @type {string} */ name) => { attributes.delete(name); },
    querySelector: () => slot,
    glyph: () => /data-lucide="([^"]+)"/.exec(slot.innerHTML)?.[1],
  };
  return button;
}

test('the row button gets the focus back, says busy while the save runs, and draws the new icon', async () => {
  /** @type {() => void} */
  let release = () => {};
  await withPut((path, body) => new Promise((resolve) => { release = () => resolve(saved(path, body)); }), async () => {
    const button = drawnButton();
    const row = {
      querySelector: (/** @type {string} */ s) => (s === '[data-action="icon"]' ? button : null),
      querySelectorAll: (/** @type {string} */ s) => (s === '[data-icon-slot]' ? [button.slot] : [button]),
    };
    const manager = iconManager('bike');
    manager.querySelector = (/** @type {string} */ s) => (s === '.cat-row[data-key="7"]' ? row : null);
    const choosing = chooseIcon(manager, '7');
    await new Promise((resolve) => setImmediate(() => resolve(undefined)));
    assert.equal(button.focused, 1);
    assert.deepEqual([...button.attributes], [['aria-busy', 'true'], ['aria-disabled', 'true']]);
    assert.equal(button.glyph(), undefined, 'nothing new before the server said yes');
    release();
    await choosing;
    assert.deepEqual([...button.attributes], []);
    assert.equal(button.glyph(), 'bike');

    manager._pickIcon = async () => undefined;
    await chooseIcon(manager, '7');
    assert.equal(button.focused, 2, 'also after closing the picker without a choice');
  });
});

test('the icon button of the add form gets the focus back and draws the choice', async () => {
  const button = drawnButton();
  const manager = iconManager('bike');
  manager.querySelector = (/** @type {string} */ s) => (s === '.cat-add-form[data-group=""] [data-action="add-icon"]' ? button : null);
  await chooseAddIcon(manager, '');
  assert.deepEqual([button.focused, button.glyph()], [1, 'bike']);
});

test('a manager closed while the picker was open saves nothing', async () => {
  await withPut(saved, async (calls) => {
    const manager = iconManager('bike');
    Object.defineProperty(manager, 'isConnected', { value: false });
    await chooseIcon(manager, '7');
    assert.deepEqual(calls, []);
  });
});

test('a rename by somebody else while the picker was open survives and is drawn', async () => {
  await withPut((_path, body) => ({ data: { id: 7, name: 'Renamed elsewhere', ...body } }), async () => {
    const manager = iconManager('bike');
    /** @type {string[]} */
    const drawn = [];
    manager._renderGroup = (/** @type {string} */ key) => drawn.push(key);
    await chooseIcon(manager, '7');
    assert.equal(manager._cats[0].name, 'Renamed elsewhere');
    assert.equal(drawn.length, 1);
  });
});

test('the add form sends the chosen icon once, and none without a choice', async () => {
  const previous = api.post;
  /** @type {any[]} */
  const bodies = [];
  api.post = async (/** @type {string} */ _path, /** @type {any} */ body) => { bodies.push(body); return { data: { id: 8 + bodies.length, ...body } }; };
  try {
    const manager = iconManager('bike');
    const input = { value: 'Garage' };
    const form = { dataset: { group: '' }, querySelector: (/** @type {string} */ selector) => (selector === 'input' ? input : null) };
    const submit = () => manager._onSubmit({ preventDefault() {}, target: { closest: (/** @type {string} */ s) => (s === '.cat-add-form' ? form : null) } });
    await chooseAddIcon(manager, '');
    assert.match(markupOf(groupSection(manager, manager._groups[0])), /data-lucide="bike"/);
    await submit();
    await submit();
    assert.deepEqual(bodies, [{ name: 'Garage', icon: 'bike' }, { name: 'Garage' }]);
  } finally {
    api.post = previous;
  }
});

test('the row icon is a named button; an unknown stored name draws the default', () => {
  const previous = globalThis.window.lucide;
  globalThis.window.lucide = { icons: { Leaf: [], Package: [] } };
  try {
    const manager = iconManager();
    const markup = markupOf(rowMark(manager, { id: 7, name: 'Old', icon: 'leaf' }));
    assert.match(markup, /<button[^>]*data-action="icon"/);
    assert.match(markup, /aria-label="category\.iconNamed[^"]*Old/);
    assert.match(markup, /data-lucide="leaf"/);
    for (const icon of ['no-such-icon', '"><img onerror=1>', null]) {
      const unknown = markupOf(rowMark(manager, { id: 7, name: 'Old', icon }));
      assert.match(unknown, /data-lucide="package"/);
      assert.doesNotMatch(unknown, /no-such|onerror/);
    }
  } finally {
    globalThis.window.lucide = previous;
  }
});

test('a manager with a palette keeps the mark for colour and offers the icon in its strip', () => {
  const manager = iconManager(undefined, { iconFallback: 'tag', colors: ['var(--color-success)'] });
  const markup = markupOf(groupSection(manager, manager._groups[0]));
  assert.match(markup, /data-action="color"[^>]*aria-label="category\.iconAndColorNamed/);
  assert.match(markup, /cat-row__colors[\s\S]*data-action="icon"/);
});

test('a manager without iconFallback draws no icon button', () => {
  const manager = managerWithCategory();
  const markup = markupOf(groupSection(manager, manager._groups[0]));
  assert.doesNotMatch(markup, /data-action="(add-)?icon"/);
});

test('exactly the four managers with an icon column turn the choice on', () => {
  const calls = (/** @type {string} */ page) => pageSource(page).match(/iconFallback: '[a-z-]+'/g) ?? [];
  assert.deepEqual(calls('shopping'), ["iconFallback: 'tag'"]);
  assert.deepEqual(calls('contacts'), ["iconFallback: 'tag'"]);
  assert.deepEqual(calls('inventory'), ["iconFallback: 'package'"]);
  assert.deepEqual(calls('pantry'), ["iconFallback: 'package'"]);
  for (const page of ['budget', 'notes', 'tasks']) assert.deepEqual(calls(page), [], page);
});

test('read-only views draw the chosen icon and survive an unknown one', async () => {
  const { categoryIcon } = await import('../public/pages/contacts/common.ts');
  const { state: contacts } = await import('../public/pages/contacts/state.ts');
  const { placeChips } = await import('../public/pages/pantry/views/filters.ts');
  const { itemReadMarkup } = await import('../public/pages/pantry/dialogs/item.ts');
  const { state: pantry } = await import('../public/pages/pantry/state.ts');
  const { filterChipHtml } = await import('../public/utils/filter-sheet.ts');
  const previous = globalThis.window.lucide;
  globalThis.window.lucide = { icons: { Bike: [], Tag: [], MapPin: [] } };
  try {
    contacts.categories = [{ key: 'a', name: 'A', icon: 'bike' }, { key: 'b', name: 'B', icon: 'gone-icon' }];
    assert.match(markupOf(categoryIcon('a')), /data-lucide="bike"/);
    assert.match(markupOf(categoryIcon('b')), /data-lucide="tag"/);

    pantry.locations = [{ id: 1, name: 'Shed', icon: 'bike' }, { id: 2, name: 'Attic', icon: 'gone-icon' }];
    assert.deepEqual(placeChips(/** @type {any} */ ([{ location_id: 1 }, { location_id: 2 }])).map((chip) => chip.icon), ['bike', 'map-pin']);

    const read = markupOf(itemReadMarkup(/** @type {any} */ ({ id: 1, name: 'x', quantity: 1, unit: 'pcs', location_id: 1, location_name: 'Shed', location_icon: 'bike' })));
    assert.match(read, /data-lucide="bike"/);
    assert.doesNotMatch(read, /data-lucide="map-pin"/);

    const { renderItemDetail } = await import('../public/pages/inventory/views/detail-rows.ts');
    const categoryRowIcon = (/** @type {string} */ icon) => /** @type {any[]} */ (renderItemDetail(/** @type {any} */ ({ id: 1, name: 'x', category: 'other', category_name: 'Other', condition: 'good', status: 'owned', category_icon: icon }), null, null, false))
      .find((row) => row.label === 'inventory.categoryLabel').icon;
    assert.equal(categoryRowIcon('bike'), 'bike');
    assert.equal(categoryRowIcon('gone-icon'), 'package');

    assert.match(filterChipHtml({ filter: 'c', value: 'a', label: 'A', active: false, icon: 'bike' }), /data-lucide="bike"/);
    assert.doesNotMatch(filterChipHtml({ filter: 'c', value: '', label: 'All', active: false }), /data-lucide/);
  } finally {
    globalThis.window.lucide = previous;
  }
});
