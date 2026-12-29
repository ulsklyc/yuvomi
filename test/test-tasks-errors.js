/**
 * Tests: die Fehler der Aufgaben-Seite (#1909)
 * Module: server/routes/tasks/; public/pages/tasks.js
 *
 * Die Seite zeigte bei jedem gescheiterten Schreibweg `err.message` - den Text
 * des Servers ("Task not found.") oder den des Browsers, in jeder Sprache der
 * App derselbe. Jetzt nennt der Server den Fall (`reason`), und die Seite sagt
 * den Satz der App. Eine Aufgabe, die es nicht mehr gibt (geloescht oder privat
 * gestellt), laedt die Liste frisch; das Loeschen einer schon geloeschten
 * Aufgabe ist ein Erfolg, und das Bearbeiten-Formular geht dann zu.
 *
 * Gefahren wird auf beiden Seiten der ECHTE Code:
 * - Server: der echte Router ueber einer migrierten In-Memory-DB.
 * - Seite: die echten Handler bis in ihr catch, ueber den api-Stub des Loaders
 *   (`__apiStub`), den Modal-Stub (`__closeModal`) und den Ruecknahme-Stub
 *   (`__undoStub`).
 *
 * Ausfuehren: npm run test:tasks-errors
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import Database from 'better-sqlite3-multiple-ciphers';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'tasks-errors-test-secret';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
globalThis.localStorage = globalThis.localStorage ?? { getItem: () => null, setItem() {}, removeItem() {}, clear() {} };
const { installMiniDom } = await import('./mini-dom.js');
installMiniDom();
globalThis.document.documentElement.classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
globalThis.CSS = globalThis.CSS ?? { escape: (v) => String(v) };
const toasts = [];
globalThis.window.yuvomi = {
  ...globalThis.window.yuvomi,
  showToast: (text, kind, _duration, onUndo = null) => { toasts.push([text, kind, onUndo]); },
};
Object.defineProperty(globalThis, 'navigator', { value: { ...globalThis.navigator, onLine: true }, configurable: true, writable: true });

const { MIGRATIONS, get, _setTestDatabase } = await import('../server/db.js');
const { createTasksApp } = await import('./tasks-app.js');
const { setPermissions } = await import('../public/permissions.ts');
const { __test: tasks } = await import('../public/pages/tasks/index.ts');
const { CASE_MESSAGES, GONE_REASONS } = await import('../public/utils/friendly-error.ts');

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

function buildTestDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
  for (const m of MIGRATIONS) {
    if (typeof m.up === 'function') m.up(db); else db.exec(m.up);
    if (typeof m.afterUp === 'function') m.afterUp(db);
    db.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)').run(m.version, m.description);
  }
  return db;
}

const moduleDb = get();
const db = buildTestDb();
_setTestDatabase(db);
moduleDb.close();
test.after(() => db.close());
const admin = db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('ada', 'Ada', '$2b$12$x', 'admin')`).run().lastInsertRowid;

const app = await createTasksApp({
  auth: (req, _res, next) => {
    req.authUserId = admin;
    req.authRole = 'admin';
    req.session = { userId: admin, role: 'admin' };
    next();
  },
  jsonLimit: '1mb',
});
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
test.after(() => new Promise((r) => server.close(r)));
const base = `http://127.0.0.1:${server.address().port}/api/v1`;

async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const GONE = 999999;

test('Server: eine Aufgabe, die es nicht mehr gibt - jeder Weg nennt tasks_task_not_found, englisch', async () => {
  for (const [method, path, body] of [
    ['GET', `/tasks/${GONE}`, null],
    ['PUT', `/tasks/${GONE}`, { title: 'x' }],
    ['DELETE', `/tasks/${GONE}`, null],
    ['PATCH', `/tasks/${GONE}/status`, { status: 'done' }],
    ['PATCH', `/tasks/${GONE}/archive`, { archived: true }],
    ['PATCH', `/tasks/${GONE}/check`, { line: 0, checked: true }],
    ['GET', `/tasks/${GONE}/completions`, null],
    ['GET', `/tasks/${GONE}/comments`, null],
    ['POST', `/tasks/${GONE}/comments`, { comment: 'x' }],
    ['PATCH', '/tasks/reorder', { order: [GONE] }],
    ['POST', '/tasks/reorder/reset', { ids: [GONE] }],
  ]) {
    const r = await call(method, path, body);
    const label = `${method} ${path}: ${JSON.stringify(r.body)}`;
    // Der Status bleibt, wie er war.
    assert.equal(r.status, 404, label);
    assert.equal(r.body?.reason, 'tasks_task_not_found', label);
    assert.equal(r.body?.error, 'Task not found.', label);
  }
});

test('Server: ein Stichwort, das es nicht mehr gibt, nennt tasks_tag_not_found (#1909)', async () => {
  for (const [method, body] of [['PUT', { name: 'neu' }], ['DELETE', null]]) {
    const r = await call(method, '/tasks/tags/gibt-es-nicht', body);
    assert.equal(r.status, 404, JSON.stringify(r.body));
    assert.equal(r.body?.reason, 'tasks_tag_not_found');
  }
});

test('Server: eine Kategorie, die es nicht mehr gibt, nennt tasks_category_not_found (#1909)', async () => {
  for (const [method, body] of [['PUT', { name: 'neu' }], ['DELETE', null]]) {
    const r = await call(method, '/tasks/categories/gibt-es-nicht', body);
    assert.equal(r.status, 404, JSON.stringify(r.body));
    assert.equal(r.body?.reason, 'tasks_category_not_found');
    assert.equal(r.body?.error, 'Category not found.');
  }
});

test('Server: eine Aufgabe, die es gibt, bekommt keinen Grund untergeschoben', async () => {
  const created = await call('POST', '/tasks', { title: 'Blumen giessen' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const r = await call('GET', `/tasks/${created.body.data.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.reason, undefined);
});

test('der Grund hat seinen Satz und ist als "gibt es nicht mehr" bekannt', () => {
  assert.equal(CASE_MESSAGES.get('tasks_task_not_found'), 'tasks.errorTaskGone');
  assert.ok(GONE_REASONS.has('tasks_task_not_found'));
});

// ---------------------------------------------------------------------------
// Seite
// ---------------------------------------------------------------------------

setPermissions({ admin: true, modules: {}, widgets: {}, capabilities: {} });

const SERVER_TEXT = 'Server sentence.';
const fehler = (status, reason) => Object.assign(new Error(SERVER_TEXT), {
  name: 'ApiError', status,
  data: { error: SERVER_TEXT, code: status, ...(reason ? { reason } : {}) },
});
const GONE_ERR = () => fehler(404, 'tasks_task_not_found');

const messages = () => toasts.map(([text, kind]) => [text, kind]);
const assertNoServerText = () => {
  for (const [text] of toasts) assert.doesNotMatch(String(text), /Server sentence/, 'der Text des Servers im Toast');
};

const container = () => ({ querySelector: () => null, querySelectorAll: () => [], isConnected: true });

/** Mit einem api-Stub laufen lassen; `calls` schreibt jede Anfrage mit, `closed` jedes Schliessen. */
async function mit(antworten, lauf) {
  toasts.length = 0;
  const calls = [];
  const closed = [];
  const stub = {
    get: async (path) => { calls.push(['GET', path]); return antworten.get?.(path) ?? { data: [] }; },
    getWithSource: async (path) => { calls.push(['GET', path]); return { data: { data: [] }, fromCache: false }; },
  };
  for (const verb of ['post', 'put', 'patch', 'delete']) {
    stub[verb] = async (path, body) => {
      calls.push([verb.toUpperCase(), path]);
      if (!antworten[verb]) throw new Error(`kein Stub fuer ${verb} ${path}`);
      return antworten[verb](path, body);
    };
  }
  const zuvor = { api: globalThis.__apiStub, close: globalThis.__closeModal };
  globalThis.__apiStub = stub;
  globalThis.__closeModal = (opts) => { closed.push(opts ?? {}); return true; };
  try {
    await lauf();
    for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r));
  } finally {
    globalThis.__apiStub = zuvor.api;
    globalThis.__closeModal = zuvor.close;
  }
  return { calls, closed };
}

const reloaded = (calls) => calls.some(([verb, path]) => verb === 'GET' && /^\/tasks(\?|$)/.test(path));

const FAELLE = [
  [GONE_ERR(), 'tasks.errorTaskGone'],
  [fehler(403, 'task_locked'), 'tasks.errorLocked'],
  [fehler(400), 'common.errorGeneric'],
  [fehler(500), 'common.errorGeneric'],
];

test('Personenwahl: der Fall wird sein Satz, nie der Text des Servers', async () => {
  tasks.state.users = [{ id: 3, display_name: 'Mia' }];
  for (const [err, expected] of FAELLE) {
    const { calls } = await mit({ patch: async () => { throw err; } }, () => tasks.completeTaskFor(/** @type {any} */ (container()), 7, 3));
    assert.deepEqual(messages(), [[expected, 'danger']], `${err.status} ${err.data.reason ?? ''}`);
    assertNoServerText();
    assert.ok(reloaded(calls), 'die Liste kommt frisch');
  }
  tasks.state.users = [];
});

test('Rueckgaengig nach dem Abhaken: eine verschwundene Aufgabe sagt es und laedt die Liste, alles andere nur den Satz', async () => {
  for (const [err, expected] of FAELLE) {
    const { calls } = await mit({ patch: async () => { throw err; } }, async () => {
      tasks.acknowledgeStatusToggle(/** @type {any} */ (container()), 7, 'done', { data: { id: 7 } });
      const undo = toasts[0][2];
      toasts.length = 0;
      await undo();
    });
    const label = `${err.status} ${err.data.reason ?? ''}`;
    assert.deepEqual(messages(), [[expected, 'danger']], label);
    assertNoServerText();
    assert.equal(reloaded(calls), err.data.reason === 'tasks_task_not_found', `${label}: Liste frisch`);
  }
});

test('Brett: ein gescheiterter Spaltenwechsel sagt den Satz der App', async () => {
  tasks.state.viewMode = 'kanban';
  try {
    for (const [err, expected] of FAELLE) {
      await mit({ patch: async () => { throw err; } }, () => tasks.runColumnMove(/** @type {any} */ ({ id: 7, status: 'open', archived_at: null }), 'done', /** @type {any} */ (container())));
      assert.deepEqual(messages(), [[expected, 'danger']], `${err.status}`);
      assertNoServerText();
    }
  } finally {
    tasks.state.viewMode = 'list';
  }
});

test('Reihenfolge zuruecksetzen: der Satz der App, und eine verschwundene Aufgabe laedt die Liste', async () => {
  const group = {
    dataset: { groupId: 'g' },
    querySelector: (sel) => (sel === '.row-carrier'
      ? { children: [], querySelectorAll: () => [{ dataset: { swipeId: '7' }, classList: { contains: () => false } }] }
      : null),
  };
  for (const [err, expected] of FAELLE) {
    const { calls } = await mit({ post: async () => { throw err; } }, () => tasks.resetTaskOrder(/** @type {any} */ (group), /** @type {any} */ (container())));
    if (!calls.some(([verb]) => verb === 'POST')) assert.fail('resetTaskOrder hat nicht gesendet - die Attrappe der Gruppe passt nicht mehr');
    const label = `${err.status} ${err.data.reason ?? ''}`;
    assert.deepEqual(messages(), [[expected, 'danger']], label);
    assertNoServerText();
    assert.equal(reloaded(calls), err.data.reason === 'tasks_task_not_found', `${label}: Liste frisch`);
  }
});

test('Mehrere loeschen: eine schon geloeschte Aufgabe zaehlt als geloescht; alles andere stellt zurueck und sagt den Satz', async () => {
  for (const [err, expectedToasts] of [
    [GONE_ERR(), []],
    [fehler(403, 'task_locked'), [['tasks.errorLocked', 'danger']]],
    [fehler(500), [['common.errorGeneric', 'danger']]],
  ]) {
    let opts = null;
    const deleted = [];
    await mit({
      delete: async (path) => {
        if (path === '/tasks/7') throw err;
        deleted.push(path);
        return null;
      },
    }, async () => {
      globalThis.__undoStub = (o) => { opts = o; };
      tasks.state.selectedTaskIds = new Set([7, 8]);
      try {
        await tasks.runBulkAction('delete', /** @type {any} */ (container()));
      } finally {
        delete globalThis.__undoStub;
      }
      assert.ok(opts, 'kein Ruecknahme-Fenster');
      toasts.length = 0;
      try { await opts.commit({ keepalive: true }); } catch (e) { opts.restore(e); }
    });
    assert.deepEqual(messages(), expectedToasts, `${err.status} ${err.data.reason ?? ''}`);
    assertNoServerText();
    assert.deepEqual(deleted, ['/tasks/8']);
  }
});

// --- Formular ----------------------------------------------------------------

const feld = (value = '') => ({ value: String(value) });

/** @param {any} err Antwort auf das Speichern; null: gelungen @param {string} [taskId] @param {any} [reloadErr] Fehler beim Neuladen der Liste danach */
async function saveInEditForm(err, taskId = '7', reloadErr = null) {
  let changed = 0;
  let searched = 0;
  const nodes = {
    'task-form-error': { hidden: true, textContent: '' },
    'task-submit-btn': { disabled: false, textContent: '', classList: { add() {}, remove() {} } },
    'task-id': feld(taskId),
  };
  const realDocument = globalThis.document;
  const form = { querySelector: () => null };
  for (const [name, value] of Object.entries({
    title: 'Blumen giessen', description: '', priority: 'none', category: 'household',
    start_date: '', due_date: '2030-06-15', due_time: '', points: '0',
  })) form[name] = feld(value);
  globalThis.__rruleValues = { is_recurring: 0, valid_until: true };
  // Der erste Schritt auf dem Weg zur neuen Zeile; weiter geht es hier nicht, die Seite dazu fehlt.
  /** @type {any} */ (globalThis).__whenModalClosed = () => { searched += 1; return new Promise(() => {}); };
  const result = await mit({
    put: async () => { if (err) throw err; return { data: { id: 7 } }; },
    post: async () => { if (err) throw err; return { data: { id: 7 } }; },
    delete: async () => null,
  }, async () => {
    globalThis.document = /** @type {any} */ ({ getElementById: (/** @type {any} */ id) => nodes[id] ?? null, documentElement: realDocument.documentElement, addEventListener() {} });
    try {
      await tasks.handleFormSubmit(/** @type {any} */ ({ preventDefault() {}, target: /** @type {any} */ (form) }), { container: null, onChanged: async () => { changed += 1; if (reloadErr) throw reloadErr; } });
    } finally {
      globalThis.document = realDocument;
      delete globalThis.__rruleValues;
      delete (/** @type {any} */ (globalThis)).__whenModalClosed;
    }
  });
  return { ...result, changed, searched, button: nodes['task-submit-btn'], errorLine: nodes['task-form-error'].hidden ? null : nodes['task-form-error'].textContent };
}

test('Formular: eine verschwundene Aufgabe schliesst das Formular und laedt die Liste; alles andere bleibt offen mit dem Satz der App', async () => {
  const gone = await saveInEditForm(GONE_ERR());
  assert.deepEqual(messages(), [['tasks.errorTaskGone', 'danger']]);
  assert.equal(gone.closed.length, 1, 'das Formular geht zu');
  assert.equal(gone.changed, 1, 'die Liste kommt frisch');
  assert.equal(gone.errorLine, null);

  for (const [err, expected] of [[fehler(403, 'task_locked'), 'tasks.errorLocked'], [fehler(400), 'common.errorGeneric']]) {
    const r = await saveInEditForm(err);
    assert.equal(r.errorLine, expected, `${err.status}`);
    assert.equal(r.closed.length, 0, `${err.status}: bleibt offen`);
    assert.equal(r.changed, 0);
    assertNoServerText();
  }
  // Beim Anlegen gibt es nichts, das verschwinden koennte: Fehlerzeile, offen.
  const created = await saveInEditForm(GONE_ERR(), '');
  assert.equal(created.closed.length, 0);
  assert.equal(created.errorLine, 'tasks.errorTaskGone');
});

// Das Formular schliesst sofort, die Liste laedt danach: scheitert das, gibt es Knopf und Fehlerzeile nicht mehr.
// Gespeichert IST die Aufgabe - also eine Meldung auf der Seite, kein zweiter Versuch am Formular (Codex zu #1794).
test('Formular: scheitert das Neuladen NACH dem Schliessen, steht das auf der Seite, nicht am geschlossenen Formular', async () => {
  for (const taskId of ['7', '']) {
    const r = await saveInEditForm(null, taskId, fehler(500));
    assert.deepEqual([r.closed.length, r.closed[0]?.force, r.changed], [1, true, 1], 'erst zu, dann neu geladen');
    assert.deepEqual(messages().map(([, kind]) => kind), ['success', 'danger'], 'der gruene Toast allein verschweigt die alte Liste');
    assertNoServerText();
    assert.deepEqual([r.errorLine, r.button.disabled], [null, true], 'die Meldung haengt am geschlossenen Formular');
    assert.equal(r.searched, 0, 'ohne frische Liste gibt es keine neue Zeile zu zeigen');
  }
  assert.equal((await saveInEditForm(null, '')).searched, 1, 'Reichweite: gelungen angelegt, wird die neue Zeile gezeigt');
});

// --- #1997: eine spaete Erfolgsantwort schliesst nur ihren EIGENEN Dialog -----

// Kommt die Antwort erst, nachdem der Nutzer den Dialog geschlossen und einen
// anderen geoeffnet hat, darf das force-Schliessen nur den eigenen treffen. Ob
// der Slot noch denselben Dialog haelt, entscheidet closeModal({ context }) in
// components/modal/ (am echten Modul gemessen in test-modal-dead-time.js);
// hier zaehlt die Verdrahtung: Speichern im Formular und Schlagwoerter der
// Mehrfachauswahl reichen den Kontext von VOR der Anfrage hinein. Gefahren
// wird je Weg der echte Handler; die schreibende Anfrage wechselt den Kontext.
test('#1997: Erfolg nach Dialogwechsel - Aufgabe speichern und Schlagwort setzen schliessen nur mit dem Kontext von VOR der Anfrage', async () => {
  const realDocument = globalThis.document;
  const formularAbsenden = (taskId) => async () => {
    const nodes = {
      'task-form-error': { hidden: true, textContent: '' },
      'task-submit-btn': { disabled: false, textContent: '', classList: { add() {}, remove() {} } },
      'task-id': feld(taskId),
    };
    const form = { querySelector: () => null };
    for (const [name, value] of Object.entries({
      title: 'Blumen giessen', description: '', priority: 'none', category: 'household',
      start_date: '', due_date: '2030-06-15', due_time: '', points: '0',
    })) form[name] = feld(value);
    globalThis.__rruleValues = { is_recurring: 0, valid_until: true };
    globalThis.document = /** @type {any} */ ({ getElementById: (/** @type {any} */ id) => nodes[id] ?? null, documentElement: realDocument.documentElement, addEventListener() {} });
    try {
      await tasks.handleFormSubmit(/** @type {any} */ ({ preventDefault() {}, target: /** @type {any} */ (form) }), { container: null, onChanged: async () => {} });
    } finally {
      globalThis.document = realDocument;
      delete globalThis.__rruleValues;
    }
  };
  const schlagwort = async () => {
    let opts = null;
    globalThis.__openModal = (o) => { opts = o; };
    try { tasks.openBulkTagDialog([7, 8], 'add', /** @type {any} */ (container())); } finally { delete globalThis.__openModal; }
    assert.ok(opts, 'der Dialog wurde geoeffnet');
    const handlers = {};
    const form = { elements: { tag: feld('garten') }, addEventListener(type, fn) { handlers[type] = fn; } };
    opts.onSave({ querySelector: (sel) => (sel === '#bulk-tag-form' ? form : null), querySelectorAll: () => [] });
    await handlers.submit({ preventDefault() {} });
  };
  const WEGE = [
    ['Aufgabe aendern', formularAbsenden('7')],
    ['Aufgabe anlegen', formularAbsenden('')],
    ['Schlagwort setzen (Mehrfachauswahl)', schlagwort],
  ];
  for (const [name, lauf] of WEGE) {
    let kontext = 'eigener-dialog';
    const geschrieben = [];
    const schreibe = (verb) => (path) => {
      geschrieben.push(`${verb} ${path}`);
      kontext = 'ein-anderer-dialog';
      return { data: { id: 7, title: 'Blumen giessen', tags: [], updated: 2, skipped: 0 } };
    };
    globalThis.__modalContextId = () => kontext;
    try {
      const { closed } = await mit({ post: schreibe('POST'), put: schreibe('PUT') }, lauf);
      assert.equal(geschrieben.length, 1, `${name}: der Weg schreibt (${JSON.stringify(geschrieben)})`);
      assert.equal(toasts.some(([, art]) => art === 'danger'), false, `${name}: der Erfolg ist kein Fehler (${JSON.stringify(messages())})`);
      assert.equal(closed.length, 1, `${name}: genau ein Schliessen (${JSON.stringify(closed)})`);
      assert.equal(closed[0].force, true, `${name}: force wie bisher`);
      assert.equal(closed[0].context, 'eigener-dialog',
        `${name}: geschlossen wird ohne den Kontext von vor der Anfrage - die spaete Antwort traefe den Dialog, der jetzt offen ist`);
    } finally {
      delete globalThis.__modalContextId;
    }
  }
});

/* ZURUECKGEROLLT NENNT AUFGABE, STAND UND NAECHSTEN SCHRITT (Critique R21,
 * D15). Scheiterte das Abhaken (Haken in der Zeile oder Wisch), stand nur
 * "Ein Fehler ist aufgetreten." da - die Liste lud neu, und die Aufgabe stand
 * wieder offen, ohne dass es jemand sagte. */
test('Abhaken scheitert: der Satz nennt die Aufgabe und ihren Stand - ein bekannter Fall behaelt seinen (Critique R21)', () => {
  const vorher = tasks.state.tasks;
  tasks.state.tasks = [{ id: 7, title: 'Muell rausbringen', status: 'open' }];
  try {
    assert.equal(tasks.toggleFailedSentence(fehler(500), 7, 'done'), 'common.errorCheckRolledBack{"name":"Muell rausbringen"}');
    assert.equal(tasks.toggleFailedSentence(fehler(500), '7', 'open'), 'common.errorUncheckRolledBack{"name":"Muell rausbringen"}');
    assert.equal(tasks.toggleFailedSentence(fehler(403, 'task_locked'), 7, 'done'), 'tasks.errorLocked', 'der bekannte Fall sagt seinen Satz');
    assert.equal(tasks.toggleFailedSentence(fehler(500), 99, 'done'), 'common.errorGeneric', 'ohne Aufgabe kein erfundener Name');
  } finally {
    tasks.state.tasks = vorher;
  }
});

test('Phase 4 (2c): der Schlagwort-Dialog zeichnet seine Vorschlaege als Daten', async () => {
  const { mountedMarkup } = await import('./lit-markup.js');
  const { parseHtml, select } = await import('./fake-dom.js');
  const tag = '"><img src=x onerror=alert(1)>';
  const before = tasks.state.allTags;
  tasks.state.allTags = [{ tag, count: 1 }, { tag: 'garten', count: 1 }];
  /** @type {any} */
  let opts = null;
  /** @type {any} */ (globalThis).__openModal = (/** @type {any} */ o) => { opts = o; };
  try { tasks.openBulkTagDialog([7, 8], 'add', /** @type {any} */ (container())); } finally {
    delete (/** @type {any} */ (globalThis)).__openModal;
    tasks.state.allTags = before;
  }
  const root = parseHtml(mountedMarkup(opts));
  assert.equal(select(root, 'img').length, 0, 'ein Schlagwort wird kein Element');
  assert.deepEqual(select(root, '#bulk-tag-suggestions option').map((o) => o.getAttribute('value')), [tag, 'garten']);
  assert.equal(select(root, 'form#bulk-tag-form input#bulk-tag-input[name="tag"]').length, 1, 'das Feld, das das Absenden liest');
  assert.match(select(root, '.task-field-hint')[0]?.textContent ?? '', /tasks\.bulkTagHint/);
});
