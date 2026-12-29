/**
 * Modul: Aufgaben - Handordnung in der Liste (Oberflaeche)
 * Zweck: Was die Route nicht sieht: wann die Liste Griffe zeigt und wie die
 *        Kategorie-Gruppe sortiert.
 *
 *        Deckt ab:
 *          - sortTasksManual: Rang vor Standardordnung, Rangloses danach
 *          - canReorderTasks: nur Liste + Kategorie, nicht im Auswahlmodus,
 *            nicht bei `tasks: read`, nicht am Wandtablett
 *          - renderTaskCard: der Griff erscheint nur mit `reorderable`
 *          - der Griff traegt keine data-action (ein Klick darauf darf nichts
 *            ausloesen), die Wischgeste ignoriert ihn
 *          - die VERDRAHTUNG, gefahren gegen eine Fake-Liste: ein Pfeil am Griff
 *            ordnet die Zeilen um und sendet PATCH /tasks/reorder mit der neuen
 *            ID-Reihenfolge; ohne Berechtigung haengt gar kein Sortable dran
 *          - das Zuruecksetzen einer Gruppe sendet POST /tasks/reorder/reset
 * Ausfuehren: npm run test:tasks-reorder-ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { markupOf, litDocument, nodesMarkup } from './lit-markup.js';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
};
globalThis.document = globalThis.document ?? {
  documentElement: { classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } } },
};

const { __test: tasks } = await import('../public/pages/tasks/index.ts');
const { loadTasks, fetchTasks } = await import('../public/pages/tasks/data.ts');
const { reloadWithRowMotion } = await import('../public/pages/tasks/row-motion.ts');
const { taskHooks, taskState } = await import('../public/pages/tasks/state.ts');
const { setPermissions, clearPermissions } = await import('../public/permissions.ts');

const task = (over = {}) => ({
  id: 1, title: 'X', status: 'open', category: 'household', priority: 'none',
  due_date: null, visibility: 'all', subtasks: [], ...over,
});
const NOW = new Date('2030-01-01T12:00:00Z');
const ids = (list) => list.map((t) => t.id);

test('sortTasksManual: eingeordnete Aufgaben nach Rang, ohne Ruecksicht auf Faelligkeit', () => {
  const frueh = task({ id: 1, sort_order: 2, due_date: '2030-01-02' });
  const spaet = task({ id: 2, sort_order: 1, due_date: '2030-06-01' });
  assert.deepEqual(ids([frueh, spaet].sort((a, b) => tasks.sortTasksManual(a, b, /** @type {any} */ (NOW)))), [2, 1]);
});

test('sortTasksManual: Rangloses steht hinter allem Eingeordneten', () => {
  const dringend = task({ id: 1, sort_order: null, priority: 'urgent', due_date: '2030-01-02' });
  const ranked = task({ id: 2, sort_order: 5 });
  const sorted = [dringend, ranked].sort((a, b) => tasks.sortTasksManual(a, b, /** @type {any} */ (NOW)));
  assert.deepEqual(ids(sorted), [2, 1], 'auch eine dringende neue Aufgabe verschiebt die Handordnung nicht');
});

test('sortTasksManual: ohne jeden Rang gilt die bisherige Ordnung', () => {
  const a = task({ id: 1, priority: 'low', due_date: '2030-02-01' });
  const b = task({ id: 2, priority: 'high', due_date: '2030-01-05' });
  const manual = [a, b].sort((x, y) => tasks.sortTasksManual(x, y, /** @type {any} */ (NOW)));
  const standard = [a, b].sort((x, y) => tasks.sortTasks(x, y, /** @type {any} */ (NOW)));
  assert.deepEqual(ids(manual), ids(standard));
});

test('sortTasksManual: gleicher Rang faellt auf die bisherige Ordnung zurueck', () => {
  const a = task({ id: 1, sort_order: 3, priority: 'low' });
  const b = task({ id: 2, sort_order: 3, priority: 'urgent' });
  assert.deepEqual(ids([a, b].sort((x, y) => tasks.sortTasksManual(x, y, /** @type {any} */ (NOW)))), [2, 1]);
});

function mitZustand(patch, fn) {
  const s = tasks.state;
  const vorher = { viewMode: s.viewMode, bulkSelectMode: s.bulkSelectMode, user: s.user };
  Object.assign(s, { viewMode: 'list', bulkSelectMode: false, user: { id: 2 } }, patch);
  try { return fn(); } finally { Object.assign(s, vorher); }
}

test('canReorderTasks: nur in der Liste, gruppiert nach Kategorie', () => {
  mitZustand({}, () => {
    assert.equal(tasks.canReorderTasks('category'), true);
    assert.equal(tasks.canReorderTasks('due'), false, 'nach Faelligkeit hat die Position keine Aussage');
  });
  mitZustand({ viewMode: 'kanban' }, () => assert.equal(tasks.canReorderTasks('category'), false));
  mitZustand({ viewMode: 'history' }, () => assert.equal(tasks.canReorderTasks('category'), false));
});

test('canReorderTasks: nicht im Auswahlmodus und nicht am Wandtablett', () => {
  mitZustand({ bulkSelectMode: true }, () => assert.equal(tasks.canReorderTasks('category'), false));
  mitZustand({ user: { id: 4, access_scope: 'display' } }, () => {
    assert.equal(tasks.canReorderTasks('category'), false);
  });
});

test('renderTaskCard: Griff nur mit reorderable, ohne data-action', () => {
  const mit = mitZustand({}, () => markupOf(tasks.renderTaskCard(task(), { reorderable: true })));
  const ohne = mitZustand({}, () => markupOf(tasks.renderTaskCard(task(), {})));
  assert.match(mit, /class="row-action list-row__drag"/, 'Gegenfall: der Griff wird gezeichnet');
  assert.ok(!ohne.includes('list-row__drag'), 'ohne reorderable kein Griff');
  const griff = mit.match(/<button[^>]*list-row__drag[^>]*>/)[0];
  assert.ok(!griff.includes('data-action'), 'ein Klick auf den Griff darf keine Listenaktion ausloesen');
  assert.match(griff, /aria-label=/, 'der Griff hat einen Namen');
});

test('tasks: read - keine Griffe, auch wenn alles andere stimmt', () => {
  // DER GEGENFALL ZUERST: mit Schreibrecht zeigt dieselbe Lage Griffe.
  mitZustand({}, () => assert.equal(tasks.canReorderTasks('category'), true));
  setPermissions({ admin: false, modules: { tasks: 'read' }, widgets: {}, capabilities: {} });
  try {
    mitZustand({}, () => {
      assert.equal(tasks.canReorderTasks('category'), false);
      const html = markupOf(tasks.renderTaskCard(task(), { reorderable: tasks.canReorderTasks('category') }));
      assert.ok(!html.includes('list-row__drag'), 'die Zeile traegt keinen Griff');
    });
  } finally {
    clearPermissions();
  }
});

test('die Wischgeste ignoriert den Griff', () => {
  // `wireSwipeGestures` baut die Optionen und gibt sie zurueck (siehe dort). Mit
  // einer Liste wird verdrahtet, der Griff steht in `ignore`: ein Zug daran ist
  // Umsortieren, kein Wisch. Gegenprobe: ohne Liste kommt gar nichts zurueck.
  assert.equal(tasks.wireSwipeGestures(/** @type {any} */ ({ querySelector: () => null })), undefined);
  const liste = { querySelectorAll: () => [], querySelector: () => null, addEventListener() {} };
  const optionen = tasks.wireSwipeGestures(/** @type {any} */ ({ querySelector: (sel) => (sel === '#task-list' ? liste : null) }));
  assert.equal(optionen.ignore, '.list-row__drag');
});

// --------------------------------------------------------
// Verdrahtung gegen eine Fake-Liste
// --------------------------------------------------------

/** Eine Gruppe mit Zeilen, soviel DOM, wie moveTaskRow und die Sicherung anfassen. */
function fakeGroup(titles, groupId = 'household') {
  const handles = [];
  const rowsEl = {
    children: [],
    querySelectorAll: (sel) => (sel === ':scope > .swipe-row' ? [...rowsEl.children] : []),
    insertBefore(node, ref) {
      this.children.splice(this.children.indexOf(node), 1);
      this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, node);
    },
    closest: (sel) => (sel === '.task-group' ? group : null),
  };
  titles.forEach(([id, title]) => {
    const handle = { attrs: {}, focused: false, setAttribute(k, v) { this.attrs[k] = v; }, focus() { this.focused = true; } };
    handles.push(handle);
    const row = {
      dataset: { swipeId: String(id) },
      parentElement: rowsEl,
      get nextSibling() { return rowsEl.children[rowsEl.children.indexOf(this) + 1] ?? null; },
      querySelector: (sel) => (sel === '.list-row__drag' ? handle : sel === '.task-card__title' ? { textContent: title } : null),
    };
    rowsEl.children.push(row);
  });
  // Der Gruppenkopf nimmt den Knopf zum Zuruecksetzen auf, sobald der erste Zug gesichert ist.
  const title = {
    html: '',
    querySelector(sel) { return sel === '[data-group-reset]' && this.html ? {} : null; },
    // Der Kopf bekommt den Knopf ueber draw() (lit-draw.ts): ein Fragment aus
    // dem Dokument von lit-html, angehaengt mit append().
    ownerDocument: litDocument,
    /** @param {...unknown} nodes */
    append(...nodes) { this.html += nodesMarkup(nodes); },
  };
  const group = {
    dataset: { groupId },
    querySelector: (sel) => (sel === '.row-carrier' ? rowsEl
      : sel === '.list-group__toggle span' ? { textContent: 'Haushalt' }
      : sel === '.list-group__title' ? title : null),
  };
  return { group, rowsEl, handles, title };
}

/** Ein Container mit #task-list, der Gruppen und die zwei Listener kennt. */
function fakeContainer(groups) {
  const listeners = {};
  const live = { textContent: '' };
  const listEl = {
    dataset: {},
    querySelectorAll: (sel) => (sel === '.task-group' ? groups : []),
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
  const container = {
    querySelector: (sel) => (sel === '#task-list' ? listEl : sel === '#tasks-reorder-announce' ? live : null),
    querySelectorAll: () => [],
  };
  return { container, listEl, listeners, live };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const idsOf = (rowsEl) => rowsEl.children.map((r) => Number(r.dataset.swipeId));

async function mitApi(fn) {
  const calls = [];
  globalThis.__apiStub = {
    patch: async (path, body) => { calls.push({ method: 'PATCH', path, body }); return { data: [] }; },
    post: async (path, body) => { calls.push({ method: 'POST', path, body }); return { data: [] }; },
    get: async () => ({ data: [] }),
  };
  try { return await fn(calls); } finally { delete globalThis.__apiStub; }
}

test('Pfeil am Griff: ordnet die Zeilen um und sendet PATCH /tasks/reorder mit der neuen Reihenfolge', async () => {
  await mitApi(async (calls) => {
    const { group, rowsEl, handles, title } = fakeGroup([[11, 'A'], [12, 'B'], [13, 'C']]);
    const { container, listEl, listeners, live } = fakeContainer([group]);
    globalThis.__sortableCalls = [];
    try {
      mitZustand({ groupMode: 'category' }, () => tasks.wireTaskReorder(/** @type {any} */ (container)));
      await tick();
      assert.equal(globalThis.__sortableCalls.length, 1, 'ein Sortable je Gruppe');
      assert.equal(globalThis.__sortableCalls[0].el, rowsEl);
      assert.equal(globalThis.__sortableCalls[0].opts.handle, '.list-row__drag');
      assert.ok(typeof listeners.keydown === 'function', 'der Tastaturpfad ist eingehaengt');
      assert.equal(listEl.dataset.reorderWired, '1');
      assert.match(handles[0].attrs['aria-label'], /A/, 'der Griff traegt den Namen');

      // ArrowDown am Griff der ersten Zeile.
      let prevented = false;
      listeners.keydown({
        key: 'ArrowDown',
        preventDefault: () => { prevented = true; },
        target: { closest: (sel) => (sel === '.list-row__drag' ? { closest: () => rowsEl.children[0] } : null) },
      });
      await tick();

      assert.ok(prevented, 'die Taste wird dem Browser abgenommen');
      assert.deepEqual(idsOf(rowsEl), [12, 11, 13], 'die erste Zeile ist eine Stelle nach unten gerutscht');
      assert.equal(handles[0].focused, true, 'der Fokus bleibt am Griff');
      assert.deepEqual(calls, [{ method: 'PATCH', path: '/tasks/reorder', body: { order: [12, 11, 13] } }]);
      // Der Loader-Stub von t() liefert Schluessel und Parameter zurueck.
      assert.match(live.textContent, /"name":"A","position":2,"total":3/, 'die neue Position der bewegten Zeile wird angesagt');
      assert.match(title.html, /data-group-reset="household"/, 'mit dem ersten gesicherten Zug erscheint der Knopf zum Zuruecksetzen');
      // Ein zweiter Zug haengt keinen zweiten Knopf an.
      listeners.keydown({
        key: 'ArrowDown',
        preventDefault() {},
        target: { closest: (sel) => (sel === '.list-row__drag' ? { closest: () => rowsEl.children[1] } : null) },
      });
      await tick();
      assert.equal(title.html.match(/data-group-reset/g).length, 1, 'der Knopf steht nur einmal da');
    } finally {
      delete globalThis.__sortableCalls;
    }
  });
});

test('#2994: eine Liste von vor dem Zug wird nicht gezeichnet, solange die neue Reihenfolge gesichert wird', async () => {
  const { rowsEl } = fakeGroup([[31, 'A'], [32, 'B']]);
  const { container } = fakeContainer([]);
  const page = /** @type {any} */ (container);
  const before = tasks.state.tasks;
  const mine = [task({ id: 31 }), task({ id: 32 })];
  tasks.state.tasks = mine;
  /** @type {(answer: any) => void} */
  let saved = () => {};
  const g = /** @type {any} */ (globalThis);
  g.__apiStub = {
    patch: () => new Promise((resolve) => { saved = resolve; }),
    get: async () => ({ data: [task({ id: 99 })] }),
  };
  try {
    tasks.moveTaskRow(/** @type {any} */ (rowsEl.children[0]), 1, page);
    // Erst die Bestaende, dann das Ergebnis: gezeichnet wird auf dieser Fake-Seite nie.
    const answer = tasks.refreshTaskList(page, () => false);
    await tick();
    assert.equal(tasks.state.tasks, mine, 'sonst schickte der naechste Zug die alte Reihenfolge zurueck');
    assert.equal(await answer, false, 'die Antwort ist zu alt: spaeter noch einmal');
  } finally {
    saved({ data: [] });
    await tick();
    tasks.state.tasks = before;
    delete g.__apiStub;
  }
});

test('ein Zug, der waehrend der Auffrischung beginnt und endet, macht ihre Antwort zu alt (#3930)', async () => {
  const listing = deferred();
  const mine = [task({ id: 11, sort_order: 1 }), task({ id: 12, sort_order: 2 })];
  const before = tasks.state.tasks;
  tasks.state.tasks = mine;
  setApiStub({ getWithSource: () => listing.promise, patch: async () => ({ data: ranked([12, 11], [1, 2]) }) });
  try {
    const { group, rowsEl } = fakeGroup([[11, 'A'], [12, 'B']]);
    const { container } = fakeContainer([group]);
    const page = /** @type {any} */ (container);
    const answer = tasks.refreshTaskList(page, () => false);
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (rowsEl.children[0]), 1, page));
    await tick();
    listing.resolve({ data: ranked([11, 12], [1, 2]), fromCache: false });
    assert.equal(await answer, false, 'spaeter noch einmal');
    assert.deepEqual(tasks.state.tasks.map((t) => [t.id, t.sort_order]), [[11, 2], [12, 1]]);
  } finally {
    tasks.state.tasks = before;
    clearApiStub();
  }
});

test('die Raenge im State kommen aus der Antwort des Servers, nicht aus der Position (Review an #1646)', async () => {
  // Der Server verteilt Raenge um und vergibt kein 1..n. Eine Gruppe, die nur
  // eine Teilmenge zeigt (Suche), hat deshalb Raenge wie 3 und 6 - mit `idx + 1`
  // im Client stimmte die Reihenfolge nach dem Loeschen des Filters nicht mehr.
  const calls = [];
  globalThis.__apiStub = {
    patch: async (path, body) => {
      calls.push({ path, body });
      return { data: body.order.map((id, i) => ({ id, sort_order: [3, 6][i] })) };
    },
    get: async () => ({ data: [] }),
  };
  const vorher = tasks.state.tasks;
  tasks.state.tasks = [task({ id: 11, sort_order: 3 }), task({ id: 12, sort_order: 6 })];
  try {
    const { group, rowsEl } = fakeGroup([[11, 'A'], [12, 'B']]);
    const { container, listeners } = fakeContainer([group]);
    mitZustand({ groupMode: 'category' }, () => tasks.wireTaskReorder(/** @type {any} */ (container)));
    listeners.keydown({
      key: 'ArrowDown',
      preventDefault() {},
      target: { closest: (sel) => (sel === '.list-row__drag' ? { closest: () => rowsEl.children[0] } : null) },
    });
    await tick();
    assert.deepEqual(calls[0].body, { order: [12, 11] });
    const rank = (id) => tasks.state.tasks.find((t) => t.id === id).sort_order;
    assert.equal(rank(12), 3, 'der Rang steht, wie der Server ihn vergeben hat');
    assert.equal(rank(11), 6);
    assert.ok(![1, 2].includes(/** @type {any} */ (rank(11))) && ![1, 2].includes(/** @type {any} */ (rank(12))), 'nicht 1..n');
  } finally {
    tasks.state.tasks = vorher;
    delete globalThis.__apiStub;
  }
});

test('Pfeil an der Kante bewegt nichts und sendet nichts', async () => {
  await mitApi(async (calls) => {
    const { group, rowsEl } = fakeGroup([[1, 'A'], [2, 'B']]);
    const { container, listeners } = fakeContainer([group]);
    mitZustand({ groupMode: 'category' }, () => tasks.wireTaskReorder(/** @type {any} */ (container)));
    listeners.keydown({
      key: 'ArrowUp',
      preventDefault() {},
      target: { closest: (sel) => (sel === '.list-row__drag' ? { closest: () => rowsEl.children[0] } : null) },
    });
    await tick();
    assert.deepEqual(idsOf(rowsEl), [1, 2]);
    assert.deepEqual(calls, []);
  });
});

test('ohne Berechtigung haengt gar kein Sortable und kein Tastaturpfad dran', async () => {
  const zaehle = async (patch) => {
    const { group } = fakeGroup([[1, 'A'], [2, 'B']]);
    const { container, listeners } = fakeContainer([group]);
    globalThis.__sortableCalls = [];
    try {
      mitZustand(patch, () => tasks.wireTaskReorder(/** @type {any} */ (container)));
      await tick();
      return { sortables: globalThis.__sortableCalls.length, keyboard: 'keydown' in listeners };
    } finally {
      delete globalThis.__sortableCalls;
    }
  };
  // Der Gegenfall zuerst: mit Recht ist beides da.
  assert.deepEqual(await zaehle({ groupMode: 'category' }), { sortables: 1, keyboard: true });
  assert.deepEqual(await zaehle({ groupMode: 'due' }), { sortables: 0, keyboard: false }, 'nach Faelligkeit');
  assert.deepEqual(await zaehle({ groupMode: 'category', bulkSelectMode: true }), { sortables: 0, keyboard: false }, 'im Auswahlmodus');
  assert.deepEqual(await zaehle({ groupMode: 'category', user: { id: 4, access_scope: 'display' } }), { sortables: 0, keyboard: false }, 'am Wandtablett');
  setPermissions({ admin: false, modules: { tasks: 'read' }, widgets: {}, capabilities: {} });
  try {
    assert.deepEqual(await zaehle({ groupMode: 'category' }), { sortables: 0, keyboard: false }, 'bei tasks: read');
  } finally {
    clearPermissions();
  }
});

test('Zuruecksetzen: sendet die IDs der Gruppe an POST /tasks/reorder/reset und laedt neu', async () => {
  const fehler = [];
  globalThis.window = { yuvomi: /** @type {any} */ ({ showToast: (/** @type {any} */ msg) => fehler.push(msg) }) };
  try {
    await mitApi(async (calls) => {
      const { group } = fakeGroup([[21, 'A'], [22, 'B']]);
      // Ohne #task-list zeichnet renderTaskList nichts - es geht hier um die
      // Anfragen, nicht um das Markup.
      const live = { textContent: '' };
      const container = {
        querySelector: (sel) => (sel === '#tasks-reorder-announce' ? live : null),
        querySelectorAll: () => [],
      };
      await mitZustand({ groupMode: 'category' }, () => tasks.resetTaskOrder(/** @type {any} */ (group), /** @type {any} */ (container)));
      assert.deepEqual(calls.filter((c) => c.method === 'POST'),
        [{ method: 'POST', path: '/tasks/reorder/reset', body: { ids: [21, 22] } }]);
      assert.deepEqual(fehler, [], 'kein Fehler-Toast');
      assert.match(live.textContent, /tasks\.resetOrderDone/, 'die Rueckmeldung wird angesagt');
    });
  } finally {
    delete globalThis.window;
  }
});

test('der Knopf "Automatisch sortieren" steht nur in einer Gruppe mit Handordnung', () => {
  const render = (tasksList, groupMode = 'category', patch = {}) => mitZustand({ groupMode, ...patch }, () =>
    markupOf(tasks.renderTaskGroups(tasksList, groupMode)));
  const ohne = render([task({ id: 1 }), task({ id: 2 })]);
  const mit = render([task({ id: 1, sort_order: 1 }), task({ id: 2 })]);
  assert.ok(!ohne.includes('data-group-reset'), 'ohne Rang kein Knopf');
  assert.match(mit, /data-group-reset="household"/, 'mit Rang steht er am Gruppenkopf');
  assert.ok(!render([task({ id: 1, sort_order: 1 })], 'due').includes('data-group-reset'), 'nach Faelligkeit nie');
  assert.ok(!render([task({ id: 1, sort_order: 1 })], 'category', { bulkSelectMode: true }).includes('data-group-reset'),
    'im Auswahlmodus nie');
});

function deferred() {
  /** @type {(value?: any) => void} */
  let resolve = () => {};
  /** @type {(reason?: any) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** @param {any} stub */
function setApiStub(stub) {
  /** @type {any} */ (globalThis).__apiStub = stub;
}

function clearApiStub() {
  delete /** @type {any} */ (globalThis).__apiStub;
}

/** @param {number} id */
const rankOf = (id) => tasks.state.tasks.find((t) => t.id === id)?.sort_order;

/** @param {number[]} order @param {number[]} ranks */
const ranked = (order, ranks) => order.map((id, i) => ({ id, sort_order: ranks[i] }));

/**
 * Eine Abfrage laeuft, da beginnt ein Zug in der Gruppe 11, 12. Die erste Antwort traegt den
 * Stand vor dem Zug, die zweite den danach; `calls` haelt fest, was wann hinausging.
 * @param {(container: any) => Promise<unknown>} start
 * @param {any[]} before @param {any[]} after
 * @returns {Promise<any[]>}
 */
async function zugWaehrendAbfrage(start, before, after) {
  const firstGet = deferred();
  const patch = deferred();
  /** @type {string[]} */
  const calls = [];
  /** @type {any[]} */
  const renders = [];
  const prevTasks = tasks.state.tasks;
  const prevRender = taskHooks.renderTaskList;
  tasks.state.tasks = [task({ id: 11, sort_order: 1 }), task({ id: 12, sort_order: 2 })];
  taskHooks.renderTaskList = () => { renders.push(tasks.state.tasks.map((t) => [t.id, t.sort_order])); };
  setApiStub({
    get: async () => { calls.push('get'); return calls.filter((c) => c === 'get').length === 1 ? firstGet.promise : { data: after }; },
    patch: async (/** @type {string} */ _path, /** @type {any} */ body) => { calls.push(`patch ${body.order}`); return patch.promise; },
  });
  try {
    const { group, rowsEl } = fakeGroup([[11, 'A'], [12, 'B']]);
    const { container } = fakeContainer([group]);
    const pending = start(container);
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (rowsEl.children[0]), 1, /** @type {any} */ (container)));
    firstGet.resolve({ data: before });
    await tick();
    assert.deepEqual(renders, [], 'der Stand vor dem Zug wird nicht gezeichnet');
    assert.deepEqual(calls, ['get', 'patch 12,11'], 'neu gefragt wird erst, wenn der Zug gesichert ist');
    patch.resolve({ data: ranked([12, 11], [1, 2]) });
    await pending;
    assert.deepEqual(calls, ['get', 'patch 12,11', 'get']);
    return renders;
  } finally {
    tasks.state.tasks = prevTasks;
    taskHooks.renderTaskList = prevRender;
    clearApiStub();
  }
}

test('ein Zug waehrend des Ladens: die Reihenfolge bleibt, und die neue Aufgabe kommt an (#3930)', async () => {
  const renders = await zugWaehrendAbfrage((container) => loadTasks(container),
    [task({ id: 11, sort_order: 1 }), task({ id: 12, sort_order: 2 }), task({ id: 13 })],
    [task({ id: 12, sort_order: 1 }), task({ id: 11, sort_order: 2 }), task({ id: 13 })]);
  assert.deepEqual(renders, [[[12, 1], [11, 2], [13, undefined]]]);
});

test('ein Zug waehrend das Abhaken nachlaedt: die Reihenfolge bleibt, die Zeile geht (#3930)', async () => {
  const renders = await zugWaehrendAbfrage((container) => reloadWithRowMotion(container, 99),
    [task({ id: 11, sort_order: 1 }), task({ id: 12, sort_order: 2 })],
    [task({ id: 12, sort_order: 1 }), task({ id: 11, sort_order: 2 })]);
  assert.deepEqual(renders, [[[12, 1], [11, 2]]]);
});

test('eine Abfrage waehrend ein Zug gesichert wird wartet auf ihn (#3930)', async () => {
  const patch = deferred();
  /** @type {string[]} */
  const calls = [];
  const prevTasks = tasks.state.tasks;
  setApiStub({ get: async () => { calls.push('get'); return { data: [] }; }, patch: async () => { calls.push('patch'); return patch.promise; } });
  try {
    const { group, rowsEl } = fakeGroup([[11, 'A'], [12, 'B']]);
    const { container } = fakeContainer([group]);
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (rowsEl.children[0]), 1, /** @type {any} */ (container)));
    const pending = fetchTasks();
    await tick();
    assert.deepEqual(calls, ['patch']);
    patch.resolve({ data: [] });
    await pending;
    assert.deepEqual(calls, ['patch', 'get']);
  } finally {
    tasks.state.tasks = prevTasks;
    clearApiStub();
  }
});

// Drehte `orderSaved()` ohne Ende, kaeme auch kein Zeitgeber mehr dran: der Test hinge.
test('ein Lauf traegt sich auch nach einem geworfenen Fehler aus, und das Laden kehrt zurueck (#3930)', async () => {
  const patch = deferred();
  const prevTasks = tasks.state.tasks;
  setApiStub({ get: async () => ({ data: [task({ id: 77 })] }), patch: () => patch.promise });
  try {
    const { group, rowsEl } = fakeGroup([[11, 'A'], [12, 'B']]);
    const { container } = fakeContainer([group]);
    const runs = taskState.orderRuns;
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (rowsEl.children[0]), 1, /** @type {any} */ (container)));
    // Noch derselbe synchrone Schritt: wer den Lauf sieht, sieht auch sein Versprechen.
    const [run] = [...runs.values()];
    assert.ok(run.done instanceof Promise);
    const pending = fetchTasks();
    // Ein Fehler, an dem schon die Fehlermeldung scheitert, verlaesst sendTaskOrder().
    patch.reject(new Proxy({}, { get() { throw new Error('unlesbar'); } }));
    await assert.rejects(run.done, /unlesbar/);
    assert.equal(runs.size, 0, 'ausgetragen');
    await pending;
    assert.deepEqual(tasks.state.tasks.map((t) => t.id), [77]);
  } finally {
    tasks.state.tasks = prevTasks;
    clearApiStub();
  }
});

test('zweiter Zug nach Neuzeichnen waehrend laufendem PATCH liest die lebende Gruppe (#3930)', async () => {
  const patch1 = deferred();
  /** @type {Array<{ path: string, body: any }>} */
  const patches = [];
  const prevTasks = tasks.state.tasks;
  tasks.state.tasks = [
    task({ id: 11, sort_order: 3 }),
    task({ id: 12, sort_order: 6 }),
    task({ id: 13, sort_order: 9 }),
    task({ id: 42, sort_order: 99, title: 'ausserhalb des Filters' }),
  ];
  setApiStub({
    patch: async (/** @type {string} */ path, /** @type {any} */ body) => {
      patches.push({ path, body });
      if (patches.length === 1) return patch1.promise;
      return { data: ranked(body.order, [3, 6, 9]) };
    },
    get: async () => ({ data: [] }),
  });
  try {
    const g1 = fakeGroup([[11, 'A'], [12, 'B'], [13, 'C']], 'household');
    const g2 = fakeGroup([[12, 'B'], [11, 'A'], [13, 'C']], 'household');
    let liveGroups = [g1.group];
    const live = { textContent: '' };
    const listEl = {
      dataset: {},
      querySelectorAll: (/** @type {string} */ sel) => (sel === '.task-group' ? liveGroups : []),
      addEventListener() {},
    };
    const container = {
      querySelector: (/** @type {string} */ sel) => (sel === '#task-list' ? listEl : sel === '#tasks-reorder-announce' ? live : null),
      querySelectorAll: () => [],
    };

    mitZustand({ groupMode: 'category' }, () => tasks.wireTaskReorder(/** @type {any} */ (container)));
    // Zug 1 auf g1: [11, 12, 13] -> [12, 11, 13]
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (g1.rowsEl.children[0]), 1, /** @type {any} */ (container)));
    await tick();
    assert.deepEqual(patches, [{ path: '/tasks/reorder', body: { order: [12, 11, 13] } }]);
    assert.equal(g1.handles[0].focused, true, 'Fokus am Griff nach Zug 1');

    // Liste wird neu gezeichnet: g1 ist abgehaengt, g2 steht auf der Seite.
    liveGroups = [g2.group];
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (g2.rowsEl.children[1]), 1, /** @type {any} */ (container)));
    assert.deepEqual(idsOf(g2.rowsEl), [12, 13, 11]);
    assert.equal(g2.handles[1].focused, true, 'Fokus am Griff nach Zug 2');

    // Jetzt trifft Antwort 1 ein. Der zweite Lauf muss g2 lesen (nicht g1!).
    patch1.resolve({ data: ranked([12, 11, 13], [3, 6, 9]) });
    await tick();
    await tick();

    assert.equal(patches.length, 2, 'zweiter Zug wird wirklich gesendet');
    assert.deepEqual(patches[1], { path: '/tasks/reorder', body: { order: [12, 13, 11] } });
    assert.equal(g1.title.html, '', 'kein Reset-Knopf am abgehaengten Gruppenkopf');
    assert.match(g2.title.html, /data-group-reset="household"/, 'Reset-Knopf landet am lebenden Gruppenkopf');
    assert.equal(rankOf(12), 3);
    assert.equal(rankOf(13), 6);
    assert.equal(rankOf(11), 9);
    assert.equal(rankOf(42), 99, 'andere Aufgaben bleiben unberuehrt');
  } finally {
    tasks.state.tasks = prevTasks;
    clearApiStub();
  }
});

// Eine eigene Kategorie kann `today` heissen wie die Gruppe "Heute" nach Faelligkeit: deren
// Knopf setzte Aufgaben fremder Kategorien zurueck.
test('nach einem Wechsel der Gruppierung oder in die Auswahl kommt kein Knopf zum Zuruecksetzen (#3930)', async () => {
  const s = tasks.state;
  const saved = { tasks: s.tasks, groupMode: s.groupMode, bulkSelectMode: s.bulkSelectMode };
  try {
    for (const [now, shown] of /** @type {Array<[Record<string, unknown>, boolean]>} */ ([
      [{}, true], [{ groupMode: 'due' }, false], [{ bulkSelectMode: true }, false],
    ])) {
      Object.assign(s, { groupMode: 'category', bulkSelectMode: false });
      const patch = deferred();
      setApiStub({ get: async () => ({ data: [] }), patch: () => patch.promise });
      const { group, rowsEl, title } = fakeGroup([[11, 'A'], [12, 'B']]);
      const { container } = fakeContainer([group]);
      tasks.moveTaskRow(/** @type {any} */ (rowsEl.children[0]), 1, /** @type {any} */ (container));
      Object.assign(s, now);
      patch.resolve({ data: ranked([12, 11], [1, 2]) });
      await tick();
      assert.equal(title.html.includes('data-group-reset'), shown, JSON.stringify(now));
    }
  } finally {
    Object.assign(s, saved);
    clearApiStub();
  }
});

test('fehlerhafter PATCH mit wartendem zweitem Zug laedt neu und raeumt orderRuns auf (#3930)', async () => {
  const patch1 = deferred();
  /** @type {number[][]} */
  const patches = [];
  let gets = 0;
  /** @type {Array<{ msg: string, type: string }>} */
  const toasts = [];
  const prevWindow = globalThis.window;
  const prevRender = taskHooks.renderTaskList;
  taskHooks.renderTaskList = () => {};
  globalThis.window = /** @type {any} */ ({ yuvomi: { showToast: (/** @type {string} */ msg, /** @type {string} */ type) => toasts.push({ msg, type }) } });
  setApiStub({
    patch: async (/** @type {string} */ _path, /** @type {any} */ body) => {
      patches.push(body.order);
      if (patches.length === 1) return patch1.promise;
      return { data: [] };
    },
    get: async () => { gets += 1; return { data: [] }; },
  });
  try {
    const g = fakeGroup([[11, 'A'], [12, 'B'], [13, 'C']], 'work');
    const { container } = fakeContainer([g.group]);
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (g.rowsEl.children[0]), 1, /** @type {any} */ (container)));
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (g.rowsEl.children[1]), 1, /** @type {any} */ (container)));
    await tick();
    assert.equal(patches.length, 1);

    patch1.reject(new Error('offline'));
    await tick();
    await tick();

    assert.equal(toasts.length, 1);
    assert.equal(gets, 1, 'Fehler laedt die Serverreihenfolge nach');
    assert.equal(patches.length, 1, 'nach Fehler wird kein zweiter Zug aus dem abgebrochenen Lauf gesendet');

    // Ein weiterer Zug startet wieder sauber einen neuen Lauf.
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (g.rowsEl.children[0]), 1, /** @type {any} */ (container)));
    await tick();
    assert.equal(patches.length, 2, 'orderRuns wurde aufgeraeumt');
  } finally {
    taskHooks.renderTaskList = prevRender;
    if (prevWindow === undefined) delete /** @type {any} */ (globalThis).window; else globalThis.window = prevWindow;
    clearApiStub();
  }
});

test('ein Zug waehrend der Haltezeit: die abgehakte Zeile geht trotzdem, die Reihenfolge bleibt (#3930)', async () => {
  const prevTasks = tasks.state.tasks;
  const prevRender = taskHooks.renderTaskList;
  /** @type {any[]} */
  const renders = [];
  /** @type {any} */
  let gone = null;
  tasks.state.tasks = [task({ id: 11, sort_order: 1 }), task({ id: 12, sort_order: 2 }), task({ id: 99, sort_order: 3 })];
  taskHooks.renderTaskList = () => { renders.push(tasks.state.tasks.map((t) => [t.id, t.sort_order])); };
  let gets = 0;
  setApiStub({
    get: async () => {
      gets += 1;
      return { data: gets === 1 ? [task({ id: 11, sort_order: 1 }), task({ id: 12, sort_order: 2 })] : [task({ id: 12, sort_order: 1 }), task({ id: 11, sort_order: 2 })] };
    },
    patch: async (/** @type {string} */ _path, /** @type {any} */ body) => ({ data: ranked(body.order, [1, 2]) }),
  });
  try {
    const g = fakeGroup([[11, 'A'], [12, 'B'], [99, 'Exit']], 'household');
    Object.assign(g.group, { querySelectorAll: (/** @type {string} */ sel) => (sel === '.swipe-row' ? g.rowsEl.children : []) });
    /** @type {any} */
    const exitRow = g.rowsEl.children[2];
    exitRow.isConnected = true;
    for (const row of g.rowsEl.children) Object.assign(row, { contains: (/** @type {any} */ other) => other === row });
    exitRow.closest = (/** @type {string} */ sel) => (sel === '.task-group' ? g.group : null);
    /** @type {any} */ (globalThis).__collapseOutStub = (/** @type {any} */ el) => { gone = el; };
    const listEl = {
      dataset: {},
      querySelectorAll: (/** @type {string} */ sel) => (sel === '#task-list .swipe-row' ? g.rowsEl.children : sel === '.task-group' ? [g.group] : []),
      addEventListener() {},
    };
    const container = {
      querySelector: (/** @type {string} */ sel) => (sel === '#task-list' ? listEl : null),
      querySelectorAll: (/** @type {string} */ sel) => (sel === '#task-list .swipe-row' ? g.rowsEl.children : []),
    };
    const pendingMotion = mitZustand({ groupMode: 'category', viewMode: 'list' }, () =>
      reloadWithRowMotion(/** @type {any} */ (container), 99, { holdUntil: performance.now() + 40 }));
    await tick();
    // Waehrend der Haltezeit verschiebt die Person Zeile 11 unter 12.
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (g.rowsEl.children[0]), 1, /** @type {any} */ (container)));
    await pendingMotion;

    assert.equal(gone, exitRow, 'die Zeile klappt weg');
    assert.deepEqual(renders, [[[12, 1], [11, 2]]], 'gezeichnet wird der Stand nach dem Zug, ohne die abgehakte');
  } finally {
    tasks.state.tasks = prevTasks;
    taskHooks.renderTaskList = prevRender;
    delete /** @type {any} */ (globalThis).__collapseOutStub;
    clearApiStub();
  }
});

test('zwei Zuege ueberstehen ein Neuzeichnen und ein Einklappen waehrend des PATCH (#3930)', async () => {
  // 1) Zweites Neuzeichnen (g3) nach Zug 2, vor Antwort 1: aus dem Bestand, der noch keinen
  //    der beiden Zuege kennt -> PATCH 2 liest g2, die Gruppe des juengsten Zugs.
  const patch1 = deferred();
  /** @type {number[][]} */
  const patches = [];
  setApiStub({
    patch: async (/** @type {string} */ _path, /** @type {any} */ body) => {
      patches.push(body.order);
      if (patches.length === 1) return patch1.promise;
      return { data: [] };
    },
    get: async () => ({ data: [] }),
  });
  try {
    const g1 = fakeGroup([[11, 'A'], [12, 'B'], [13, 'C']], 'household');
    const g2 = fakeGroup([[12, 'B'], [11, 'A'], [13, 'C']], 'household');
    const g3 = fakeGroup([[11, 'A'], [12, 'B'], [13, 'C']], 'household');
    /** @type {any[]} */
    let liveGroups = [g1.group];
    const listEl = { dataset: {}, querySelectorAll: (/** @type {string} */ sel) => (sel === '.task-group' ? liveGroups : []), addEventListener() {} };
    const container = { querySelector: (/** @type {string} */ sel) => (sel === '#task-list' ? listEl : null), querySelectorAll: () => [] };

    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (g1.rowsEl.children[0]), 1, /** @type {any} */ (container)));
    await tick();
    liveGroups = [g2.group];
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (g2.rowsEl.children[1]), 1, /** @type {any} */ (container)));
    liveGroups = [g3.group];
    patch1.resolve({ data: [] });
    await tick();
    await tick();
    assert.deepEqual(patches, [[12, 11, 13], [12, 13, 11]], 'beide Zuege kommen an');
    assert.equal(g1.title.html, '');
    assert.equal(g2.title.html, '');
    assert.match(g3.title.html, /data-group-reset="household"/);

    // 2) Gruppe verschwindet ohne zweiten Zug -> kein Reset-Knopf am abgehaengten Kopf.
    patches.length = 0;
    const patch2 = deferred();
    setApiStub({
      patch: async (/** @type {string} */ _path, /** @type {any} */ body) => { patches.push(body.order); return patch2.promise; },
      get: async () => ({ data: [] }),
    });
    const g4 = fakeGroup([[21, 'X'], [22, 'Y']], 'gone');
    liveGroups = [g4.group];
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (g4.rowsEl.children[0]), 1, /** @type {any} */ (container)));
    await tick();
    liveGroups = [];
    patch2.resolve({ data: [] });
    await tick();
    await tick();
    assert.equal(g4.title.html, '', 'kein Reset-Knopf auf abgehaengter Gruppe');

    // 3) Gruppe eingeklappt (ohne .row-carrier), bevor der zweite Zug gesendet ist -> er geht trotzdem hinaus.
    patches.length = 0;
    const patch3 = deferred();
    setApiStub({
      patch: async (/** @type {string} */ _path, /** @type {any} */ body) => { patches.push(body.order); return patch3.promise; },
      get: async () => ({ data: [] }),
    });
    const g5 = fakeGroup([[31, 'P'], [32, 'Q']], 'folded');
    const folded = { dataset: { groupId: 'folded' }, querySelector: () => null };
    liveGroups = [g5.group];
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (g5.rowsEl.children[0]), 1, /** @type {any} */ (container)));
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (g5.rowsEl.children[1]), -1, /** @type {any} */ (container)));
    await tick();
    liveGroups = [folded];
    patch3.resolve({ data: [] });
    await tick();
    await tick();
    assert.deepEqual(patches, [[32, 31], [31, 32]], 'der zweite Zug geht nicht mit der eingeklappten Gruppe verloren');
  } finally {
    clearApiStub();
  }
});

/** The order the list draws from the state right now. */
const drawnOrder = () => ids([...tasks.state.tasks].sort((a, b) => tasks.sortTasksManual(a, b, /** @type {any} */ (NOW))));

for (const [name, start, answer] of /** @type {[string, (number | null)[], number[]][]} */ ([
  ['with ranks', [3, 6, 9], [3, 6, 9]],
  ['without any rank', [null, null, null], [100, 101, 102]],
])) {
  test(`a redraw while a move is being saved keeps the new order, and so does the next move, ${name} (#3930)`, async () => {
    const patch1 = deferred();
    const patch2 = deferred();
    /** @type {number[][]} */
    const patches = [];
    const prevTasks = tasks.state.tasks;
    const titles = /** @type {Record<number, string>} */ ({ 11: 'A', 12: 'B', 13: 'C' });
    tasks.state.tasks = [11, 12, 13].map((id, i) => task({ id, title: titles[id], sort_order: start[i] }));
    setApiStub({
      patch: async (/** @type {string} */ _path, /** @type {any} */ body) => {
        patches.push(body.order);
        return patches.length === 1 ? patch1.promise : patch2.promise;
      },
      get: async () => ({ data: [] }),
    });
    try {
      /** @type {any[]} */
      const live = [];
      const { container } = fakeContainer(live);
      /** What a collapse or a tab change does: the group again, from the state. */
      const redraw = () => {
        const group = fakeGroup(drawnOrder().map((/** @type {number} */ id) => [id, titles[id]]), 'household');
        live.splice(0, live.length, group.group);
        return group.rowsEl;
      };
      const move = (/** @type {any} */ rowsEl, /** @type {number} */ index) => mitZustand({ groupMode: 'category' },
        () => tasks.moveTaskRow(/** @type {any} */ (rowsEl.children[index]), 1, /** @type {any} */ (container)));

      move(redraw(), 0);
      await tick();
      const again = redraw();
      assert.deepEqual(idsOf(again), [12, 11, 13], 'the redrawn group shows the move');
      move(again, 1);
      patch1.resolve({ data: ranked([12, 11, 13], answer) });
      await tick();
      await tick();
      assert.deepEqual(patches, [[12, 11, 13], [12, 13, 11]], 'the second save holds both moves');
      assert.deepEqual(drawnOrder(), [12, 13, 11], 'the answer to the first move does not undo the second');
      patch2.resolve({ data: ranked([12, 13, 11], answer) });
      await tick();
      assert.deepEqual([12, 13, 11].map(rankOf), answer, 'in the end the ranks are those of the server');
    } finally {
      tasks.state.tasks = prevTasks;
      clearApiStub();
    }
  });
}

test('a move that could not be saved leaves the ranks the server knows, also when the reload fails (#3930)', async () => {
  const prevTasks = tasks.state.tasks;
  const prevWindow = globalThis.window;
  globalThis.window = /** @type {any} */ ({ yuvomi: { showToast() {} } });
  tasks.state.tasks = [task({ id: 11, sort_order: 3 }), task({ id: 12, sort_order: null })];
  const listing = deferred();
  setApiStub({ patch: async () => { throw new Error('offline'); }, get: () => listing.promise });
  try {
    const { group, rowsEl } = fakeGroup([[11, 'A'], [12, 'B']]);
    const { container } = fakeContainer([group]);
    mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (rowsEl.children[0]), 1, /** @type {any} */ (container)));
    assert.deepEqual(drawnOrder(), [12, 11], 'shown at once');
    await tick();
    assert.deepEqual([rankOf(11), rankOf(12)], [3, null]);
  } finally {
    tasks.state.tasks = prevTasks;
    if (prevWindow === undefined) delete /** @type {any} */ (globalThis).window; else globalThis.window = prevWindow;
    clearApiStub();
  }
});

test('the first move is saved, the second is refused: the ranks go back to the first answer (#3930)', async () => {
  const prevTasks = tasks.state.tasks;
  const prevWindow = globalThis.window;
  globalThis.window = /** @type {any} */ ({ yuvomi: { showToast() {} } });
  tasks.state.tasks = [11, 12, 13].map((id, i) => task({ id, sort_order: 3 * (i + 1) }));
  const first = deferred();
  const listing = deferred();
  let sent = 0;
  setApiStub({
    patch: async () => { sent += 1; if (sent === 1) return first.promise; throw new Error('offline'); },
    get: () => listing.promise,
  });
  try {
    const { group, rowsEl } = fakeGroup([[11, 'A'], [12, 'B'], [13, 'C']]);
    const { container } = fakeContainer([group]);
    const move = (/** @type {number} */ index) => mitZustand({ groupMode: 'category' }, () => tasks.moveTaskRow(/** @type {any} */ (rowsEl.children[index]), 1, /** @type {any} */ (container)));
    move(0);
    move(1);
    first.resolve({ data: ranked([12, 11, 13], [3, 6, 9]) });
    await tick();
    await tick();
    assert.equal(sent, 2);
    assert.deepEqual(drawnOrder(), [12, 11, 13]);
  } finally {
    tasks.state.tasks = prevTasks;
    if (prevWindow === undefined) delete /** @type {any} */ (globalThis).window; else globalThis.window = prevWindow;
    clearApiStub();
  }
});
