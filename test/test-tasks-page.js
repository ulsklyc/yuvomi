/**
 * Tests: die Aufgaben-Seite als Programm - Haken, Wisch und Griff an der
 *        gezeichneten Liste.
 * Module: public/pages/tasks/ (render() und seine Teile)
 *
 * Die Faelle zeichnen die echte Seite (test/tasks-harness.js) und messen, was
 * ein Tipp, ein Wisch oder ein Druck dort tut. Bis Aufgaben PR 3 hielten
 * test-tasks-errors.js, test-task-series-feedback.js, test-tasks-reorder-ui.js
 * und test-module-readonly-ui.js dieselben Zusagen als Schreibweise des
 * Quelltexts (tasksSource(), mit PR 3b gefallen).
 *
 * Ausfuehren: npm run test:tasks-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { awayPage } from './overview-harness/index.js';
import { readFileSync } from './read-source.js';
import { withTasks, taskRow, settle, rowsDrawn } from './tasks-harness.js';
import * as litMarkup from './lit-markup.js';
import { pushOverlay, dropOverlay, whenHistorySettled } from '../public/utils/overlay-history.ts';
import { sheet, stylesheet, token, DESKTOP, PHONE } from './css-cascade.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

/**
 * Das erste Element, das `selector` in `root` trifft - Pflicht.
 * @param {{ querySelector(sel: string): any }} root @param {string} selector
 */
function one(root, selector) {
  const el = root.querySelector(selector);
  assert.ok(el, `nichts gefunden: ${selector}`);
  return el;
}

/** Ein Versprechen, das der Fall selbst einloest oder verwirft. */
function deferred() {
  /** @type {(value: unknown) => void} */
  let resolve = () => {};
  /** @type {(err: unknown) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/**
 * Wartet, bis `cond()` gilt (hoechstens 2 s) - statt fester Takte: die Seite
 * wartet selbst auf Timer (whenHistorySettled, Haltezeiten).
 * @param {() => boolean} cond
 */
async function until(cond) {
  const end = Date.now() + 2000;
  while (!cond() && Date.now() < end) await new Promise((resolve) => { setTimeout(resolve, 10); });
}

/** Ein Fehler, wie api.js ihn wirft. @param {number} status @param {string} [reason] */
const failure = (status, reason) => Object.assign(new Error('x'), { status, data: { reason } });

/**
 * Die beiden Wege zum Statuswechsel an derselben Zeile: der Haken (Klick auf
 * den Statusknopf) und der Wisch nach vorn (die Seite, die wireSwipeGestures
 * verdrahtet).
 * @type {Record<string, (page: Awaited<ReturnType<typeof import('./tasks-harness.js').renderTasks>>) => Promise<void>>}
 */
const WAYS = {
  async Haken(page) {
    one(page.container, '.task-card [data-action="toggle-status"]').click();
  },
  async Wisch(page) {
    const options = /** @type {any} */ (page.tasks.wireSwipeGestures(/** @type {any} */ (page.container)));
    const row = one(page.container, '[data-swipe-id="7"]');
    void options.leading.run(row);
  },
};

for (const [way, act] of Object.entries(WAYS)) {
  test(`${way}: ein zurueckgerollter Statuswechsel sagt den Satz der App mit dem Namen der Aufgabe`, async () => {
    await withTasks({ write: () => { throw failure(500); } }, async (page) => {
      await act(page);
      await settle(40);
      assert.ok(page.asked.includes('PATCH /tasks/7/status'), 'der Wechsel ging an den Server');
      const danger = page.toasts.filter((x) => x[1] === 'danger').map((x) => x[0]);
      assert.deepEqual(danger, ['common.errorCheckRolledBack{"name":"Muell rausbringen"}'],
        'der Satz aus toggleFailedSentence, nicht err.message');
    });
  });

  test(`${way}: die Quittung steht vor der Antwort und bekommt die laufende Anfrage`, async () => {
    const answer = deferred();
    await withTasks({ write: () => answer.promise }, async (page) => {
      await act(page);
      await settle(4);
      const quittung = page.toasts.find((x) => x[1] === 'default');
      assert.ok(quittung, 'die Quittung steht, bevor der Server antwortet');
      assert.match(String(quittung[0]), /^tasks\.checkedDone/, 'der Satz des Abhakens');
      assert.equal(typeof quittung[3], 'function', 'mit Rueckgaengig');
      // Rueckgaengig wartet auf DIESELBE Anfrage: vor der Antwort geht nichts raus.
      const undo = /** @type {() => Promise<void>} */ (quittung[3]);
      const undone = undo();
      await settle(4);
      assert.equal(page.asked.filter((x) => x === 'PATCH /tasks/7/status').length, 1, 'vor der Antwort kein zweiter Wechsel');
      answer.resolve({ data: taskRow({ status: 'done' }) });
      await undone;
      await settle(20);
      assert.equal(page.asked.filter((x) => x === 'PATCH /tasks/7/status').length, 2, 'nach der Antwort nimmt Rueckgaengig zurueck');
    });
  });
}

/**
 * Haelt die Zeile `card` an `target` so lange, wie der Long-Press braucht,
 * und laesst los. Gibt zurueck, ob die Personenauswahl aufging.
 * @param {FakeEl} card @param {FakeEl} target
 */
async function holdAndRelease(card, target) {
  const panel = one(card, '.popover-menu[id^="task-doer-"]');
  let shown = 0;
  Object.assign(panel, { showPopover: () => { shown += 1; }, matches: () => false });
  const at = { pointerType: 'touch', button: 0, clientX: 20, clientY: 20 };
  target.dispatchEvent(/** @type {any} */ ({ type: 'pointerdown', ...at }));
  await new Promise((resolve) => { setTimeout(resolve, 560); });
  target.dispatchEvent(/** @type {any} */ ({ type: 'pointerup', ...at }));
  await new Promise((resolve) => { setTimeout(resolve, 10); });
  return shown > 0;
}

test('Griff: ein Halten am Griff der Handordnung oeffnet keine Personenauswahl, an der Zeile schon', async () => {
  const users = [{ id: 1, display_name: 'Linda' }, { id: 2, display_name: 'Tom' }];
  await withTasks({ users, tasks: [taskRow({ sort_order: 1 })] }, async (page) => {
    const card = one(page.container, '.task-card');
    const grip = one(page.container, '.list-row__drag');
    assert.equal(await holdAndRelease(card, one(card, '.task-card__title, .task-title, [data-action="open-task"]')), true,
      'an der Zeile oeffnet das Halten die Personenauswahl - sonst maesse der Griff nichts');
    assert.equal(await holdAndRelease(card, grip), false, 'am Griff beginnt das Umsortieren, kein Long-Press');
  });
});

// Der Ring laedt unter dem Zeiger ein, in jedem Zustand. `.check-ring` steht in
// list-row.css (`@layer components`), die Zustandsfarbe im Seitenblatt (`@layer pages`):
// sie schlug die Einladung, und erledigt und begonnen blieben stumm (#3700).
test('#3700: der Statusring laedt am Zeiger in jedem Zustand ein, am Finger behaelt er die Zustandsfarbe', async () => {
  const css = stylesheet('../public/styles/tasks.css', "@import url('/styles/list-row.css');\n@import url('/styles/tasks.css');");
  for (const [status, ruhend] of [['done', token('--color-success')], ['in_progress', token('--color-warning')]]) {
    await withTasks({ tasks: [taskRow({ id: 7, status })] }, async (page) => {
      const knopf = one(page.container, '.task-card button.task-status-btn');
      const farbe = (/** @type {typeof PHONE} */ env, /** @type {string[]} */ zustand) => css.value(knopf, 'border-color', { env, pseudo: 'after', state: new Map([[knopf, new Set(zustand)]]) });
      assert.equal(farbe(DESKTOP, []), ruhend, `${status}: in Ruhe die Zustandsfarbe`);
      assert.equal(farbe(DESKTOP, ['hover']), css.resolve('var(--module-accent, var(--color-accent))', knopf, { env: DESKTOP }), `${status}: unter dem Zeiger der Modulton`);
      assert.equal(farbe(PHONE, ['hover']), ruhend, `${status}: am Finger bleibt :hover nach dem Tipp haengen, der Ring nicht`);
    });
  }
});

test('Sammelaktionen: nur im Auswahlmodus und mit Schreibrecht, ueber den Baustein Liste + Detail (D5, R19)', async () => {
  for (const access of /** @type {const} */ (['write', 'read'])) {
    await withTasks({ access, tasks: [taskRow(), taskRow({ id: 8, title: 'Fenster' })] }, async (page) => {
      assert.equal(page.container.querySelector('#bulk-actions-bar'), null, 'keine eigene Sammelaktionsleiste ueber der Liste');
      /** @type {unknown[]} */
      const specs = [];
      page.tasks.useTaskMd(/** @type {any} */ ({ setBulk: (/** @type {unknown} */ spec) => { specs.push(spec); }, isSplit: () => true, select() {}, destroy() {} }));
      try {
        page.state.bulkSelectMode = false;
        page.tasks.updateBulkActionsBar(/** @type {any} */ (page.container));
        assert.equal(specs.at(-1), null, `${access}: ausserhalb des Auswahlmodus steht keine Auswahl`);
        page.state.bulkSelectMode = true;
        page.state.selectedTaskIds.clear();
        page.tasks.updateBulkActionsBar(/** @type {any} */ (page.container));
        if (access === 'read') {
          assert.equal(specs.at(-1), null, 'Nur-lesen: auch im Auswahlmodus keine Auswahl');
          return;
        }
        const leer = /** @type {any} */ (specs.at(-1));
        assert.equal(leer.label, 'tasks.bulkSelectedCount{"count":0}');
        assert.deepEqual(leer.actions.map((/** @type {any} */ a) => a.label), ['tasks.bulkFinish'], 'ohne Auswahl nur Beenden');
        page.state.selectedTaskIds.add(7);
        page.tasks.updateBulkActionsBar(/** @type {any} */ (page.container));
        const eine = /** @type {any} */ (specs.at(-1));
        assert.equal(eine.label, 'tasks.bulkSelectedCount{"count":1}');
        assert.deepEqual(eine.actions.map((/** @type {any} */ a) => a.label),
          ['tasks.bulkMarkDone', 'tasks.bulkArchive', 'tasks.bulkDelete', 'tasks.bulkFinish'], 'mit Auswahl die Aktionen am Gegenstand');
        const del = eine.actions[2];
        assert.deepEqual([del.count, del.danger, del.confirm?.question], [1, true, 'tasks.bulkDeleteAsk{"count":1}'], 'Loeschen nennt die Zahl und fragt, bevor es loescht');
      } finally {
        page.state.bulkSelectMode = false;
        page.state.selectedTaskIds.clear();
        page.tasks.useTaskMd(null);
      }
    });
  }
});

test('Filter-Achsen halten Listen: Anfang, Abfrage je Wert, Zuruecksetzen (#671, R16)', async () => {
  await withTasks({}, async (page) => {
    const standard = { status: ['open', 'in_progress'], priority: [], assigned_to: [], category: [], tags: [], creator: null };
    assert.deepEqual(page.state.filters, standard, 'die Seite beginnt mit dem Standard: je Achse eine Liste');
    assert.ok(page.asked.includes('/tasks?status=open&status=in_progress'), 'und fragt mit genau diesem Standard - eine begonnene Aufgabe bleibt sichtbar (#4163)');
    Object.assign(page.state.filters, { status: ['open', 'in_progress'], priority: ['high', 'urgent'], assigned_to: [1, 2], category: ['household', 'garden'] });
    const query = new URLSearchParams(page.tasks.taskQuery().slice(1));
    for (const [axis, values] of [['status', ['open', 'in_progress']], ['priority', ['high', 'urgent']], ['assigned_to', ['1', '2']], ['category', ['household', 'garden']]]) {
      assert.deepEqual(query.getAll(/** @type {string} */ (axis)), values, `${axis}: jeder Wert als eigener Parameter`);
    }
    await page.tasks.resetTaskFilters(/** @type {any} */ (page.container));
    assert.deepEqual(page.state.filters, standard, '"Alle Filter loeschen" hinterlaesst Listen, keine leeren Strings');
  });
});

/**
 * Tippt eine Zeilenaktion der Karte 7 an, wie ihr Menue sie anbietet (das
 * Menue legt seine Eintraege erst beim Oeffnen ins Dokument), und gibt die
 * Leseansicht zurueck, die daraufhin aufgeht, samt ihren Knoten im Dokument.
 * @param {Awaited<ReturnType<typeof import('./tasks-harness.js').renderTasks>>} page
 * @param {string} action
 */
async function openFromRow(page, action) {
  /** @type {any[]} */
  const views = [];
  let prompted = 0;
  const g = /** @type {any} */ (globalThis);
  g.__openDetailView = (/** @type {any} */ o) => { views.push(o); };
  g.__promptModal = () => { prompted += 1; return null; };
  try {
    one(page.container, '.task-card').insertAdjacentHTML('beforeend', `<button type="button" data-action="${action}" data-parent="7" data-id="7"></button>`);
    one(page.container, `.task-card [data-action="${action}"]`).click();
    await page.quiet();
  } finally {
    delete g.__openDetailView;
    delete g.__promptModal;
  }
  assert.equal(views.length, 1, 'die Leseansicht geht auf');
  const host = page.doc.createElement('div');
  page.doc.body.appendChild(host);
  for (const section of views[0].sections) if (section?.node?.tagName) host.appendChild(section.node);
  await new Promise((resolve) => { setTimeout(resolve, 120); });
  return { host, prompted };
}

test('Teilaufgabe aus der Liste: kein Dialog, die Leseansicht oeffnet mit offener Eingabezeile (A3 P1-1)', async () => {
  await withTasks({ width: 500, answers: { '/tasks/7': { data: taskRow() } } }, async (page) => {
    const { host, prompted } = await openFromRow(page, 'add-subtask');
    assert.equal(prompted, 0, 'kein promptModal nach dem Titel');
    const form = one(host, 'form.detail-subtask-compose');
    assert.equal(form.hasAttribute('hidden'), false, 'die Eingabezeile steht offen');
    assert.equal(one(host, '.detail-subtask--add').hasAttribute('hidden'), true, 'und ersetzt den Knopf');
  });
  // Gegenprobe: dieselbe Ansicht aus "Ansehen" haelt die Zeile zu.
  await withTasks({ width: 500, answers: { '/tasks/7': { data: taskRow() } } }, async (page) => {
    const { host } = await openFromRow(page, 'open-task');
    assert.equal(one(host, 'form.detail-subtask-compose').hasAttribute('hidden'), true, 'ohne den Weg ueber die Zeile bleibt sie zu');
  });
});

/**
 * Zeichnet das Aufgabenformular (neu oder `task`) als Dialog ins Dokument und
 * gibt das Formular zurueck, mit den Feldern unter ihrem Namen wie im Browser.
 * @param {Awaited<ReturnType<typeof import('./tasks-harness.js').renderTasks>>} page
 * @param {Record<string, string>} values
 * @param {Record<string, unknown> | null} [task]
 */
function drawTaskForm(page, values, task = null) {
  const { markupOf } = /** @type {typeof import('./lit-markup.js')} */ (litMarkup);
  page.doc.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay"><div class="modal-panel">${markupOf(page.tasks.renderModalContent(/** @type {any} */ ({ task, users: [], reminder: null })))}</div></div>`);
  const form = one(page.doc, '#task-form');
  for (const field of form.querySelectorAll('[name]')) {
    const name = String(field.getAttribute('name'));
    const value = name in values ? values[name] : (/** @type {any} */ (field).value ?? field.getAttribute('value') ?? '');
    Object.assign(field, { value, focus() {} });
    /** @type {any} */ (form)[name] = field;
  }
  return form;
}

/** Die Wiederholung eines Formulars ohne Serie, wie renderRRuleFields sie liest. */
const RRULE_NONE = { is_recurring: 0, recurrence_rule: null, valid_until: true };

test('Anlegen: die neue Zeile zieht erst ein, wenn der Dialog zu ist und die Liste neu steht (R17, R18)', async () => {
  const created = taskRow({ id: 9, title: 'Fenster putzen' });
  let list = [taskRow()];
  await withTasks({
    answers: { '/tasks': () => ({ data: structuredClone(list) }) },
    write: (method, path) => (method === 'POST' && path === '/tasks' ? { data: created } : { data: {} }),
  }, async (page) => {
    /** @type {string[]} */
    const order = [];
    const closed = deferred();
    const g = /** @type {any} */ (globalThis);
    g.__whenModalClosed = () => closed.promise;
    g.__rruleValues = RRULE_NONE;
    g.__expandIn = (/** @type {FakeEl} */ el) => { order.push(`expand:${el.dataset.swipeId ?? el.getAttribute('data-swipe-id')}`); };
    try {
      const form = drawTaskForm(page, { title: 'Fenster putzen' });
      await page.tasks.handleFormSubmit(/** @type {any} */ ({ preventDefault() {}, target: form }), {
        container: /** @type {any} */ (page.container),
        onChanged: async () => {
          order.push('changed');
          list = [taskRow(), created];
          page.state.tasks = structuredClone(list);
          page.tasks.renderTaskList(/** @type {any} */ (page.container));
          await rowsDrawn(page.container);
        },
      });
      // So lange warten, wie der Einzug ohne den Dialog braeuchte: bis die
      // History steht (overlay-history, bis zu 1s nach einem eigenen Schritt).
      await whenHistorySettled();
      await settle(20);
      assert.ok(page.asked.includes('POST /tasks'), 'angelegt - sonst maesse der Rest nichts');
      assert.deepEqual(order, ['changed'], 'solange der Dialog offen ist, zieht nichts ein');
      closed.resolve(undefined);
      await until(() => order.length > 1);
      assert.deepEqual(order, ['changed', 'expand:9'], 'nach dem Schliessen zieht die neue Zeile ein, nach dem Neuzeichnen');
    } finally {
      delete g.__whenModalClosed;
      delete g.__expandIn;
      delete g.__rruleValues;
    }
  });
});

test('Bearbeiten: keine Ankunft, auch nach dem Schliessen (R17)', async () => {
  await withTasks({ write: () => ({ data: taskRow() }) }, async (page) => {
    /** @type {string[]} */
    const order = [];
    const g = /** @type {any} */ (globalThis);
    g.__expandIn = () => { order.push('expand'); };
    g.__rruleValues = RRULE_NONE;
    try {
      const form = drawTaskForm(page, { title: 'Muell raus' }, taskRow({ tags: [], documents: [], assigned_users: [] }));
      await page.tasks.handleFormSubmit(/** @type {any} */ ({ preventDefault() {}, target: form }), {
        container: /** @type {any} */ (page.container), onChanged: async () => { order.push('changed'); },
      });
      await settle(40);
      assert.ok(page.asked.includes('PUT /tasks/7'), 'gespeichert - sonst maesse der Rest nichts');
      assert.deepEqual(order, ['changed'], 'eine bearbeitete Aufgabe zieht nicht neu ein');
    } finally {
      delete g.__expandIn;
      delete g.__rruleValues;
    }
  });
});

test('R20: die Liste ersetzt ihre Zeichen in Sicht-Reihenfolge, nicht alle auf einmal', async () => {
  /** @type {Array<[FakeEl, any]>} */
  const drawn = [];
  /** @type {unknown[]} */
  const created = [];
  const g = /** @type {any} */ (globalThis);
  g.__iconStub = (/** @type {FakeEl} */ el, /** @type {any} */ opts) => { drawn.push([el, opts]); };
  try {
    await withTasks({ yuvomi: {}, globals: {} }, async (page) => {
      g.window.lucide = { createIcons: (/** @type {any} */ o) => { created.push(o?.el); } };
      drawn.length = 0;
      page.tasks.renderTaskList(/** @type {any} */ (page.container));
      await rowsDrawn(page.container);
      const listEl = one(page.container, '#task-list');
      assert.ok(drawn.some(([el, opts]) => el === listEl && opts?.rowSelector === '.swipe-row'), 'die Liste zeichnet ueber drawIconsInSightOrder, Zeile fuer Zeile');
      assert.ok(!created.includes(listEl), 'kein lucide.createIcons ueber die ganze Liste');
    });
  } finally {
    delete g.__iconStub;
  }
});

// #3319 gab draw() das Materialisieren der Zeichen. Die Liste muss ihre
// Platzhalter trotzdem behalten: sonst stuende jedes Zeichen schon im Frame
// des Wechsels, und drawIconsInSightOrder faende kein `i[data-lucide]` mehr.
test('R20 nach #3319: draw() laesst die Zeichen der Liste stehen, sie kommen in Sicht-Reihenfolge', async () => {
  const g = /** @type {any} */ (globalThis);
  /** @type {unknown[]} */
  const scoped = [];
  // Die gescopte Fassung aus lucide-scope.js, kurz: ersetzt unter `el`.
  const createIcons = Object.assign((/** @type {any} */ { el }) => {
    scoped.push(el);
    for (const node of el.querySelectorAll('i[data-lucide]')) {
      const svg = node.ownerDocument.createElement('svg');
      svg.setAttribute('data-lucide', node.getAttribute('data-lucide'));
      node.replaceWith(svg);
    }
  }, { scoped: true });
  g.__iconStub = () => {};
  try {
    await withTasks({ yuvomi: {}, globals: {} }, async (page) => {
      g.window.lucide = { createIcons };
      g.lucide = g.window.lucide;
      page.tasks.renderTaskList(/** @type {any} */ (page.container));
      await rowsDrawn(page.container);
      const listEl = one(page.container, '#task-list');
      const rows = /** @type {any[]} */ ([...listEl.querySelectorAll('.swipe-row')]);
      assert.ok(rows.length > 0, 'die Liste hat Zeilen');
      const waiting = rows.flatMap((row) => [...row.querySelectorAll('i[data-lucide]')]);
      const drawn = rows.flatMap((row) => [...row.querySelectorAll('svg[data-lucide]')]);
      assert.ok(waiting.length > 0, 'die Zeilen tragen ihre Platzhalter fuer drawIconsInSightOrder');
      assert.equal(drawn.length, 0, 'kein Zeichen einer Zeile ist schon im Frame des Wechsels materialisiert');
    });
  } finally {
    delete g.__iconStub;
    delete g.lucide;
  }
});

test('R20: ab der zweiten Gruppe rechnet eine Gruppe erst in Sicht, mit gemerkter Hoehe', async () => {
  const css = sheet('tasks.css');
  await withTasks({ tasks: [taskRow(), taskRow({ id: 8, category: 'garden' })] }, async (page) => {
    const [first, second] = page.container.querySelectorAll('.task-group');
    assert.ok(first && second, 'zwei Gruppen gezeichnet');
    assert.notEqual(css.value(first, 'content-visibility', { env: DESKTOP }), 'auto', 'die erste Gruppe rechnet sofort');
    assert.equal(css.value(second, 'content-visibility', { env: DESKTOP }), 'auto', 'die zweite erst in Sicht');
    assert.match(css.value(second, 'contain-intrinsic-size', { env: DESKTOP }) ?? '', /^auto none auto \d+px$/, 'mit gemerkter Hoehe');
    assert.notEqual(css.value(second, 'content-visibility', { env: { ...DESKTOP, supports: false } }), 'auto', 'nur unter @supports');
  });
});

test('R24: Verlauf und Filterblatt fuehren die EINE Personenzeile (personChipsHtml), keinen Umschalter-Dialekt', async () => {
  const { parseHtml, select } = await import('./fake-dom.js');
  const users = [{ id: 1, display_name: 'Linda Johnson' }, { id: 2, display_name: 'Tom Johnson' }];
  await withTasks({ users, local: [['yuvomi-tasks-view', 'history']], answers: { '/tasks/completions': { data: [], has_more: false, next_cursor: null } } }, async (page) => {
    await page.quiet();
    assert.equal(page.state.viewMode, 'history', 'der Verlauf steht - sonst maesse der Rest nichts');
    const row = one(page.container, '[data-person-chips="history-user"]');
    assert.ok(row.classList.contains('page-chip-row') && row.classList.contains('history-people'), 'die Personenzeile des Verlaufs');
    assert.deepEqual(row.querySelectorAll('button[data-value]').map((/** @type {any} */ b) => b.getAttribute('data-value')), ['', '1', '2'], '"Alle" vorn, dann die Personen');
    assert.equal(page.container.querySelectorAll('.group-toggle.history-people, .history-people__mark, [data-history-user]').length, 0, 'kein Umschalter-Dialekt');
    const person = page.tasks.filterSheetGroups().find((/** @type {any} */ g) => g.heading === 'tasks.filterGroupPerson');
    assert.ok(person, 'das Filterblatt hat die Gruppe Person');
    assert.equal(select(parseHtml(String(person.html)), '[data-person-chips="assigned_to"] button[data-value="2"]').length, 1, 'mit derselben Personenzeile');
  });
});

for (const [way, act] of Object.entries(WAYS)) {
  test(`${way}: eine Elternaufgabe mit offenen Teilaufgaben quittiert mit Titel und "Alle abhaken" (R23 D6, N1)`, async () => {
    const parent = taskRow({ subtasks: [{ id: 71, title: 'Tonne', status: 'open' }, { id: 72, title: 'Sack', status: 'done' }] });
    let calls = 0;
    const answer = deferred();
    await withTasks({
      // Nach dem Haken blendet der Filter die erledigte Aufgabe aus: die
      // Quittung muss den Titel trotzdem nennen (Stand von vor dem Wechsel).
      answers: { '/tasks': () => ({ data: calls++ === 0 ? [structuredClone(parent)] : [] }) },
      write: (method, path) => (path === '/tasks/7/status' ? answer.promise : { data: {} }),
    }, async (page) => {
      await act(page);
      await settle(4);
      const [message, kind, , action] = /** @type {any[]} */ (page.toasts.find((x) => x[1] === 'default') ?? []);
      assert.equal(message, 'tasks.doneSubtasksOpen{"title":"Muell rausbringen","count":1}', 'nennt Titel und die EINE offene Teilaufgabe');
      assert.equal(kind, 'default');
      assert.equal(action?.label, 'tasks.checkAllSubtasks', 'und bietet "Alle abhaken" an');
      answer.resolve({ data: taskRow({ status: 'done' }) });
      await page.quiet();
      assert.equal(page.state.tasks.length, 0, 'die Liste ist ohne die Aufgabe neu geladen');
      await action.onClick();
      await page.quiet();
      assert.ok(page.asked.includes('PATCH /tasks/71/status'), 'Alle abhaken hakt die offene Teilaufgabe ab');
      assert.ok(!page.asked.includes('PATCH /tasks/72/status'), 'die erledigte nicht noch einmal');
      assert.ok(page.toasts.some((x) => x[0] === 'tasks.subtasksAllDone{"title":"Muell rausbringen"}'), 'und sagt es mit dem Titel');
    });
  });
}

// ── Liste + Detail am Seiten-Signal ─────────────────────────────────────────

test('verlaesst jemand die Seite, gehen die Zieh-Instanzen von Liste und Kanban mit (R20)', async () => {
  const g = /** @type {any} */ (globalThis);
  for (const search of ['', '?view=kanban']) {
    const page = new AbortController();
    /** @type {{ el: unknown }[]} */
    const made = [];
    /** @type {unknown[]} */
    const gone = [];
    Object.assign(g, { __sortableCalls: made, __sortableDestroyed: gone });
    try {
      await withTasks({ signal: page.signal, search, local: [['yuvomi-tasks-group', 'category']] }, async (p) => {
        await p.quiet();
        assert.ok(made.length > 0, `Reichweite: ${search || 'die Liste'} haengt das Ziehen ein`);
        const standing = made.length - gone.length;
        assert.ok(standing > 0, 'solange die Seite steht, stehen ihre Instanzen');
        page.abort();
        assert.equal(made.length - gone.length, 0, `${search || 'Liste'}: eine Instanz ueberlebt das Verlassen und haelt die alte Liste`);
      });
    } finally { delete g.__sortableCalls; delete g.__sortableDestroyed; }
  }
});

test('Ladefehler: Wiederholen baut mit dem Seiten-Signal neu auf - nach dem Verlassen nichts mehr', async (t) => {
  // Die Seite meldet den Ladefehler in der Konsole - hier gewollt, also leise.
  t.mock.method(console, 'error', () => {});
  for (const leave of [false, true]) {
    const page = new AbortController();
    let fail = true;
    await withTasks({
      signal: page.signal,
      answers: { '/tasks': () => { if (fail) throw Object.assign(new Error('x'), { status: 500 }); return { data: [taskRow()] }; } },
    }, async (p) => {
      const retry = one(p.container, '#task-list button');
      fail = false;
      if (leave) page.abort();
      const before = p.asked.length;
      retry.click();
      await p.quiet();
      const again = p.asked.slice(before).filter((x) => x.startsWith('/tasks?'));
      if (leave) {
        assert.deepEqual(again, [], 'die Seite ist verlassen: kein Neuaufbau, keine Anfrage');
        assert.ok(p.container.querySelector('#task-list button'), 'und der Fehlerzustand bleibt, wie er war');
      } else {
        assert.equal(again.length, 1, 'Wiederholen laedt neu');
        one(p.container, '[data-swipe-id="7"]');
      }
    });
  }
});

test('?open= ausserhalb der Liste: das Blatt laedt erst und geht nach dem Verlassen nicht mehr auf', async () => {
  for (const leave of [false, true]) {
    const page = new AbortController();
    const held = deferred();
    /** @type {any[]} */
    const views = [];
    const g = /** @type {any} */ (globalThis);
    g.__openDetailView = (/** @type {any} */ o) => { views.push(o); };
    try {
      await withTasks({
        // Unter der Schwelle (65rem = 1040px) steht keine Spalte (tasks.css);
        // die Stage hat kein Layout, also sagt `computed` es an.
        width: 500, search: '?open=99', signal: page.signal,
        computed: (/** @type {any} */ el) => (el.classList?.contains('split-view__detail') ? { display: 'none' } : {}),
        answers: { '/tasks/99': () => held.promise },
      }, async (p) => {
        assert.ok(p.asked.includes('/tasks/99'), 'der Rueckfall laedt die Aufgabe ausserhalb der Liste');
        if (leave) page.abort();
        held.resolve({ data: taskRow({ id: 99, title: 'Archiviert' }) });
        await p.quiet();
        assert.equal(views.length, leave ? 0 : 1, leave ? 'verlassen: kein Blatt ueber der Zielseite' : 'auf der Seite: das Blatt geht auf');
        assert.equal(globalThis.location.search, '?open=99', 'solange das Blatt offen ist, behaelt die Adresse den Link');
        // Das Blatt schliesst (das letzte Overlay geht): `?open=` geht mit ihm,
        // aber nur, solange die Seite steht (R22, D2).
        dropOverlay(pushOverlay(() => {}));
        await settle();
        assert.equal(globalThis.location.search, leave ? '?open=99' : '',
          leave ? 'verlassen: die Adresse der Zielseite bleibt unberuehrt' : 'zu: der Link geht mit dem Blatt');
      });
    } finally {
      delete g.__openDetailView;
    }
  }
});

test('unter der Schwelle: ein zweiter Klick ueberholt das Blatt, das noch laedt', async () => {
  // Der Baustein bricht das Signal des ersten Oeffnens ab, sobald ein zweites
  // kommt; die Seite reicht es an das Laden des Blatts weiter.
  const held = { '7': deferred(), '8': deferred() };
  /** @type {any[]} */
  const views = [];
  const g = /** @type {any} */ (globalThis);
  g.__openDetailView = (/** @type {any} */ o) => { views.push(o.title); };
  try {
    await withTasks({
      width: 500,
      computed: (/** @type {any} */ el) => (el.classList?.contains('split-view__detail') ? { display: 'none' } : {}),
      tasks: [taskRow(), taskRow({ id: 8, title: 'Tisch decken' })],
      answers: { '/tasks/7': () => held['7'].promise, '/tasks/8': () => held['8'].promise },
    }, async (p) => {
      for (const id of ['7', '8']) {
        const card = one(p.container, `[data-swipe-id="${id}"] .task-card`);
        card.insertAdjacentHTML('beforeend', `<button type="button" data-action="open-task" data-id="${id}"></button>`);
        one(card, '[data-action="open-task"]').click();
        await settle();
      }
      held['7'].resolve({ data: taskRow() });
      held['8'].resolve({ data: taskRow({ id: 8, title: 'Tisch decken' }) });
      await p.quiet();
      assert.deepEqual(views, ['Tisch decken'], 'nur das zuletzt gewollte Blatt geht auf');
    });
  } finally {
    delete g.__openDetailView;
  }
});

test('Spalte: scheitert nach dem Erledigen das Nachladen, zeichnet die Seite das Detail neu', async () => {
  // Der Weg zurueck (task-detail ruft onStale): frisch vom Server oder der
  // Fehlerzustand mit Erneut versuchen - nie die alten Knoepfe.
  /** @type {any[]} */
  const views = [];
  const g = /** @type {any} */ (globalThis);
  g.__openDetailView = (/** @type {any} */ o) => { views.push(o); };
  let listFails = false;
  try {
    await withTasks({
      search: '?open=7',
      answers: {
        '/tasks': () => { if (listFails) throw Object.assign(new Error('offline'), { status: 0 }); return { data: [taskRow()] }; },
        '/tasks/7': { data: taskRow() },
      },
    }, async (p) => {
      await until(() => views.some((v) => v.pane));
      const pane = views.filter((v) => v.pane).at(-1);
      const before = p.asked.filter((x) => x === '/tasks/7').length;
      listFails = true;
      await pane.actions.find((/** @type {any} */ a) => a.id === 'task-detail-finish')
        .onClick({ button: { id: 'task-detail-finish' }, close: async () => {} });
      await p.quiet();
      assert.ok(p.asked.includes('PATCH /tasks/7/status'), 'erledigt wurde');
      assert.equal(p.asked.filter((x) => x === '/tasks/7').length, before + 1,
        'die Spalte laedt die Aufgabe neu, statt den alten Stand stehen zu lassen');
    });
  } finally {
    delete g.__openDetailView;
  }
});

test('Verlauf mit ?open=: die Zeile steht, bevor der Baustein einhaengt - kein Blatt ueber der Spalte', async () => {
  // Im Verlauf kommen die Zeilen aus einer eigenen Anfrage. Haengte render()
  // den Baustein vorher ein, fehlte die Zeile zu `?open=`, und der Rueckfall
  // fuer „Aufgabe ohne Zeile" oeffnete ein Blatt.
  /** @type {any[]} */
  const views = [];
  const g = /** @type {any} */ (globalThis);
  g.__openDetailView = (/** @type {any} */ o) => { views.push(o); };
  try {
    await withTasks({
      search: '?open=7',
      local: [['yuvomi-tasks-view', 'history']],
      answers: {
        '/tasks/completions': () => new Promise((resolve) => {
          setTimeout(() => resolve({
            data: [{ id: 1, task_id: 7, title: 'Tisch decken', completed_at: '2026-09-30T08:00:00Z', user_id: 2, person_name: 'Linda' }],
            has_more: false, next_cursor: null,
          }), 20);
        }),
        '/tasks/7': { data: taskRow({ title: 'Tisch decken', status: 'done' }) },
      },
    }, async (p) => {
      await p.quiet();
      assert.equal(p.state.viewMode, 'history', 'der Verlauf steht - sonst maesse der Rest nichts');
      one(p.container, '[data-md-id="7"]');
      assert.deepEqual(views.filter((v) => !v.pane).map((v) => v.title), [], 'kein Blatt: die Zeile war da');
      assert.equal(views.filter((v) => v.pane).length, 1, 'die Zeile ist in der Spalte gewaehlt');
    });
  } finally {
    delete g.__openDetailView;
  }
});

test('R24 S13: im Brett auf der Spaltenflaeche scrollt die Liste selbst', async () => {
  // Das Brett behaelt die Hoehenkette der Spaltenform (Liste -> Kanban ohne
  // Shift). Ohne die Regel waechst die Liste ueber die Kette hinaus. Zwei
  // Aufbauten: css-cascade merkt sich den Wert je Element.
  const css = sheet('tasks.css');
  for (const split of [false, true]) {
    await withTasks({ local: [['yuvomi-tasks-view', 'kanban']] }, async (p) => {
      assert.equal(p.state.viewMode, 'kanban', 'das Brett steht - sonst maesse der Rest nichts');
      const page = one(p.container, '.tasks-page');
      const list = one(p.container, '.split-view__list');
      assert.ok(!page.classList.contains('app-page--list-detail'), 'das Brett ist Flaeche, nicht Liste + Detail');
      // Die Stage hat kein Layout: syncSplitHeight sieht keine Breite. Die
      // Klasse steht deshalb hier von Hand - gemessen wird das Blatt.
      page.classList.toggle('tasks-page--split', split);
      if (!split) {
        assert.notEqual(css.value(list, 'overflow-y', { env: DESKTOP }), 'auto', 'ohne Kette scrollt die Seite');
        return;
      }
      for (const [prop, want] of [['flex', '1 1 auto'], ['min-height', '0'], ['overflow-y', 'auto']]) {
        assert.equal(css.value(list, prop, { env: DESKTOP }), want, `${prop} in der Kette`);
      }
    });
  }
});

// -------------------------------------------------------------------------
// Der Riegel in der Liste (vorher Textleser in test:module-readonly-ui)
//
// Ausgeblendet ist nicht dasselbe wie unerreichbar: ein Knopf, den die Liste
// vor einem Rechtewechsel gezeichnet hat oder den jemand per Devtools
// wiederbelebt, erreicht denselben Handler. Gemessen wird der Handler selbst:
// eingeschobene Knoepfe jeder schreibenden Aktion, angetippt mit Leserecht.
// -------------------------------------------------------------------------

/** Schiebt einen Knopf mit `action` in die Karte 7 und tippt ihn an; gibt die Schreibabrufe und offenen Dialoge zurueck. */
async function antippen(/** @type {any} */ page, /** @type {string} */ action) {
  const vorher = { writes: page.asked.filter((/** @type {string} */ a) => a.includes(' ')).length, opened: page.opened.length };
  const card = one(page.container, '.task-card[data-task-id="7"]');
  // `pick-doer` traegt die Person; die Aufgabe nennt das Menue, in dem er steht.
  card.insertAdjacentHTML('beforeend', action === 'pick-doer'
    ? '<div class="popover-menu" id="task-doer-7"><button type="button" data-action="pick-doer" data-id="2"></button></div>'
    : `<button type="button" data-action="${action}" data-id="7" data-parent="7" data-status="open"></button>`);
  const knopf = card.querySelectorAll(`[data-action="${action}"]`).at(-1);
  knopf.click();
  await page.quiet();
  knopf.remove();
  return {
    writes: page.asked.filter((/** @type {string} */ a) => a.includes(' ')).slice(vorher.writes),
    opened: page.opened.length - vorher.opened,
  };
}

const LEUTE = [{ id: 1, display_name: 'Ana', role: 'member' }, { id: 2, display_name: 'Ben', role: 'member' }];
const SCHREIBEND = ['toggle-status', 'toggle-subtask', 'edit-task', 'archive-task', 'add-subtask', 'pick-doer'];

test('Riegel: mit Leserecht erreicht keine schreibende Aktion den Handler - mit Schreibrecht jede', async () => {
  const g = /** @type {any} */ (globalThis);
  const views = [];
  g.__openDetailView = (/** @type {any} */ o) => { views.push(o); };
  g.__promptModal = () => null;
  try {
    for (const access of /** @type {const} */ (['write', 'read'])) {
      // Je Aktion eine frische Seite: ein offener Dialog oder ein offenes Blatt
      // der vorigen Aktion soll die naechste nicht schlucken.
      for (const action of SCHREIBEND) {
        await withTasks({ access, users: LEUTE, tasks: [taskRow({ id: 7, subtasks: [{ id: 71, title: 'Teller', status: 'open' }], subtask_total: 1 })] }, async (page) => {
          const viewsVorher = views.length;
          const { writes, opened } = await antippen(page, action);
          const wirkung = writes.length + opened + (views.length - viewsVorher);
          if (access === 'write') assert.ok(wirkung > 0, `Gegenfall: ${action} wirkt mit Schreibrecht`);
          else assert.equal(wirkung, 0, `${action} mit Leserecht: ${JSON.stringify(writes)}, Dialoge ${opened}`);
        });
      }
    }
  } finally {
    delete g.__openDetailView;
    delete g.__promptModal;
  }
});

test('"Edit" in the row menu opens the form, the title keeps opening the read view (#3736)', async () => {
  const g = /** @type {any} */ (globalThis);
  /** @type {any[]} */
  const views = [];
  g.__openDetailView = (/** @type {any} */ o) => { views.push(o); };
  try {
    await withTasks({ tasks: [taskRow({ id: 7 })] }, async (page) => {
      const edit = await antippen(page, 'edit-task');
      assert.deepEqual([page.opened.map((/** @type {any} */ o) => o.title), views.length], [['tasks.editTask'], 0]);
      assert.equal(edit.opened, 1);
      const read = await antippen(page, 'open-task');
      assert.deepEqual([read.opened, views.length], [0, 1]);
    });
  } finally {
    delete g.__openDetailView;
  }
});

test('Brettkarte und Wisch am Zeilenende fuehren in die Leseansicht, nicht ins Formular', async () => {
  const g = /** @type {any} */ (globalThis);
  /** @type {any[]} */
  const views = [];
  g.__openDetailView = (/** @type {any} */ o) => { views.push(o); };
  try {
    for (const [viewMode, tap] of /** @type {[string, (page: any) => unknown][]} */ ([
      ['kanban', (page) => one(page.container, '.kanban-card[data-task-id="7"] .kanban-card__title').click()],
      ['list', (page) => page.tasks.wireSwipeGestures(page.container).trailing.run(one(page.container, '.swipe-row[data-swipe-id="7"]'))],
    ])) {
      const task = taskRow({ id: 7, title: 'Giessen' });
      await withTasks({ width: 390, local: [['yuvomi-tasks-view', viewMode]], tasks: [task], answers: { '/tasks/7': { data: task } } }, async (page) => {
        views.length = 0;
        await tap(page);
        await until(() => views.length > 0);
        // Ohne `pane`: ein Blatt. In der Spaltenform waehlt der Wisch nur aus.
        assert.deepEqual([views.map((view) => [view.title, Boolean(view.pane)]), page.opened.length], [[['Giessen', false]], 0], viewMode);
      });
    }
  } finally {
    delete g.__openDetailView;
  }
});

test('Riegel: Lesen bleibt mit Leserecht offen - die Aufgabe oeffnen, die Teilaufgaben aufklappen', async () => {
  const g = /** @type {any} */ (globalThis);
  const views = [];
  g.__openDetailView = (/** @type {any} */ o) => { views.push(o.title); };
  try {
    await withTasks({ access: 'read', tasks: [taskRow({ id: 7, subtasks: [{ id: 71, title: 'Teller', status: 'open' }], subtask_total: 1 })] }, async (page) => {
      const auf = one(page.container, '[data-action="toggle-subtasks"]');
      auf.click();
      await page.quiet();
      assert.equal(auf.getAttribute('aria-expanded'), 'true', 'die Teilaufgaben klappen auf');
      assert.ok(one(page.container, '#subtasks-7').classList.contains('subtask-list--visible'));
      const { writes } = await antippen(page, 'open-task');
      assert.equal(views.length, 1, 'die Leseansicht geht auf');
      assert.deepEqual(writes, [], 'Lesen schreibt nichts');
    });
  } finally {
    delete g.__openDetailView;
  }
});

test('Riegel: die Display-Ausnahme haengt am Geraet, nicht an der Liste der Leseaktionen', async () => {
  // Stuende `pick-doer` in READ_SAFE_ACTIONS, stuende es auch einem Menschen
  // mit `tasks: read` offen. Am Display ist die Personenauswahl der eine
  // erlaubte Schreibweg (#1209) - mit demselben Leserecht.
  for (const [wer, user] of /** @type {const} */ ([['Mensch', { id: 1, role: 'member' }], ['Display', { id: 9, role: 'member', access_scope: 'display' }]])) {
    await withTasks({ access: 'read', user, users: LEUTE, tasks: [taskRow({ id: 7 })] }, async (page) => {
      page.state.displayPeople = LEUTE;
      const { writes } = await antippen(page, 'pick-doer');
      if (wer === 'Display') assert.ok(writes.some((/** @type {string} */ w) => w.includes('/tasks/7')), `am Display hakt die Personenauswahl ab: ${JSON.stringify(writes)}`);
      else assert.deepEqual(writes, [], 'der Mensch mit Leserecht erreicht sie nicht');
    });
  }
});

test('Harness selbst: ein eigenes yuvomi ersetzt den Toast-Sammler nicht, ein scheiternder Aufbau raeumt ab', async () => {
  const g = /** @type {any} */ (globalThis);
  await withTasks({ yuvomi: { showToast() {} }, tasks: [taskRow({ id: 7 })], write: () => { throw Object.assign(new Error('weg'), { status: 500 }); } }, async (page) => {
    one(page.container, '.task-card [data-action="toggle-status"]').click();
    await page.quiet();
    assert.ok(page.toasts.length > 0, 'der Fehlschlag kommt im Sammler an, obwohl der Aufrufer showToast mitgab');
  });
  const vorher = g.__apiStub;
  await assert.rejects(withTasks({ tasks: [taskRow({ id: 7 })], computed: () => { throw new Error('Aufbau scheitert'); } }, async () => {}));
  assert.equal(g.__apiStub, vorher, 'nach dem gescheiterten Aufbau steht der Stub nicht mehr');
});

test('a11y (#3279): eine Zeile, die row-fill erst nach dem ersten Bild zeichnet, traegt trotzdem "Position N von M" am Griff und ihre Wischgeste', async () => {
  // test/fake-dom.js liefert jeder Zeile ein 0x0-Rechteck (kein Layout): keine
  // Zeile gilt beim ersten Aufbau als "im Bild", row-fill.js zeichnet die
  // ganze Gruppe erst ueber seine Happen nach dem ersten Bild - genau der Fall
  // aus der Problembeschreibung, nur fuer jede statt nur spaete Zeilen.
  // `rowsDrawn()` (in withTasks()/renderTasks()) wartet, bis kein Platzhalter
  // mehr steht; danach muessen ALLE Griffe die Position tragen.
  const tasks = Array.from({ length: 24 }, (_, i) => taskRow({ id: i + 1, title: `Aufgabe ${i + 1}`, sort_order: i + 1 }));
  await withTasks({ tasks }, async (page) => {
    const griffe = page.container.querySelectorAll('.list-row__drag');
    assert.equal(griffe.length, 24, 'row-fill hat jede Zeile nachgezeichnet');
    for (const row of page.container.querySelectorAll('.swipe-row')) assert.equal(/** @type {any} */ (row).listeners.get('touchstart')?.length, 1, 'R22-F F2.1: die nachgekommene Zeile laesst sich wischen');
    griffe.forEach((griff, i) => {
      assert.match(
        String(griff.getAttribute('aria-label')),
        new RegExp(`reorderPosition\\{"index":${i + 1},"total":24\\}$`),
        `Griff ${i + 1}: traegt die Position, nicht nur den Grundtext "reorderHandle"`,
      );
    });
  });
});

test('R18: die Quittung startet der Tipp - am Haken und an der Teilaufgabe, aufs Abhaken gross, aufs Zuruecknehmen klein', async () => {
  // Das Stylesheet traegt keine Animation an der Zustandsklasse mehr (test:display-task-entry-points,
  // test:motion); der bedienbare Knopf behaelt seine Quittung, weil der Handler sie startet.
  for (const [status, gross] of /** @type {const} */ ([['open', true], ['done', false]])) {
    await withTasks({ tasks: [taskRow({ id: 7, status, subtasks: [{ id: 71, title: 'Teller', status }], subtask_total: 1, subtask_done: status === 'done' ? 1 : 0 })] }, async (page) => {
      for (const sel of ['.task-card [data-action="toggle-status"]', '[data-action="toggle-subtask"]']) {
        const knopf = one(page.container, sel);
        /** @type {Array<{ checked?: boolean }>} */
        const quittungen = [];
        const g = /** @type {any} */ (globalThis);
        g.__acknowledgeCheckStub = (/** @type {any} */ el, /** @type {any} */ opts) => { if (el === knopf) quittungen.push(opts ?? {}); };
        try {
          knopf.click();
          await page.quiet();
        } finally {
          delete g.__acknowledgeCheckStub;
        }
        assert.equal(quittungen.length, 1, `${sel} (${status}): genau eine Quittung je Tipp, am getippten Knopf`);
        assert.equal(quittungen[0].checked, gross, `${sel} (${status}): checked folgt der Richtung (utils/tactile.ts waehlt danach gross oder klein)`);
      }
    });
  }
});

/** Packt die aufgeschobenen Eintraege der Zeilenmenues aus, wie das Oeffnen des Menues es tut. @param {any} root */
function menusOpen(root) {
  for (const tpl of root.querySelectorAll('template[data-popover-entries]')) tpl.replaceWith(tpl.content);
}

test('#748: eine Teilaufgabe laesst sich im Zeilenmenue umbenennen und mit Rueckweg loeschen', async () => {
  const g = /** @type {any} */ (globalThis);
  /** @type {any[]} */
  const prompts = [];
  /** @type {any[]} */
  const undos = [];
  g.__undoStub = (/** @type {any} */ opts) => { undos.push(opts); };
  g.__promptModal = (/** @type {unknown[]} */ ...args) => { prompts.push(args); return 'Tonne raus'; };
  try {
    await withTasks({ tasks: [taskRow({ id: 7, subtasks: [{ id: 71, title: 'Tonnne', status: 'open' }], subtask_total: 1 })] }, async (page) => {
      menusOpen(page.container);
      const item = one(page.container, '.subtask-item[data-subtask-id="71"]');
      const [rename, remove] = ['rename-subtask', 'delete-subtask'].map((action) => one(item, `.popover-menu [data-action="${action}"]`));
      assert.ok(remove.classList.contains('popover-menu__item--danger') && !rename.classList.contains('popover-menu__item--danger'), 'nur Loeschen ist der rote Eintrag');
      rename.click();
      await page.quiet();
      assert.equal(prompts.length, 1, 'Umbenennen fragt nach dem neuen Titel');
      assert.ok(page.asked.includes('PUT /tasks/71') || page.asked.includes('PATCH /tasks/71'), `und schreibt ihn: ${page.asked}`);
      // Loeschen: keine Rueckfrage, die Zeile tritt ab, der Server erfaehrt es erst nach der Frist (utils/undo-delete.ts).
      menusOpen(page.container);
      const row = one(page.container, '.subtask-item[data-subtask-id="71"]');
      const deletes = () => page.asked.filter((/** @type {string} */ a) => a.startsWith('DELETE'));
      one(row, '[data-action="delete-subtask"]').click();
      await settle(5);
      assert.deepEqual([undos.length, row.hidden, page.opened.length, deletes()], [1, true, 0, []], 'sofort weg, ohne Dialog, noch nicht geloescht');
      assert.match(undos[0].message, /common\.deletedNamed/);
      undos[0].restore();
      assert.equal(row.hidden, false, 'Rueckgaengig holt sie zurueck');
      await undos[0].commit({ keepalive: false });
      await page.quiet();
      assert.deepEqual(deletes(), ['DELETE /tasks/71'], 'nach der Frist');
    });
  } finally {
    delete g.__promptModal;
    delete g.__undoStub;
  }
});

test('#868: die Aufgabenliste zaehlt das Nav-Badge nicht selbst - ihre Liste ist gefiltert', async () => {
  const { navBadgeRoutes, resetNavBadges, setNavBadge } = await import('../public/utils/nav-badges.ts');
  const { invalidateModuleCounts, registerModules } = await import('../public/shell/modules.ts');
  let asked = 0;
  registerModules(/** @type {any} */ ({ invalidateModuleCounts: () => { asked += 1; } }));
  resetNavBadges();
  try {
    await withTasks({ tasks: [taskRow({ id: 7, due_date: '2020-01-01' }), taskRow({ id: 8, due_date: '2020-01-02' })] }, async () => {
      assert.ok(!navBadgeRoutes().includes('/tasks'), `gesetzt: ${navBadgeRoutes()}`);
      assert.equal(asked, 0, 'das Zeichnen fragt auch keine neuen Zahlen an: die Meldung haengt am Schreiben (test:shell-slots)');
      invalidateModuleCounts();
      assert.equal(asked, 1, 'Gegenprobe: die Meldung kaeme hier an');
      setNavBadge('/tasks', 2);
      assert.ok(navBadgeRoutes().includes('/tasks'), 'Gegenprobe: ein gesetztes Badge steht in der Liste');
    });
  } finally {
    resetNavBadges();
    registerModules(/** @type {any} */ (null));
  }
});

test('das Aufgabenformular traegt fuer Datum und Uhrzeit den geteilten Waehler, kein natives Feld (#442)', async () => {
  // Freies Tippen samt Trennzeichen lebt im Bauteil, nicht im Formular.
  const { markupOf } = /** @type {typeof import('./lit-markup.js')} */ (litMarkup);
  await withTasks({}, async (page) => {
    for (const task of [null, taskRow({ id: 7, start_date: '2026-09-01', due_date: '2026-09-02', due_time: '08:30' })]) {
      const form = page.doc.createElement('div');
      form.insertAdjacentHTML('beforeend', markupOf(page.tasks.renderModalContent(/** @type {any} */ ({ task, users: [], reminder: null }))));
      const pickers = Object.fromEntries(form.querySelectorAll('yuvomi-datepicker').map((el) => [el.getAttribute('name'), el.getAttribute('type')]));
      assert.deepEqual([pickers.start_date, pickers.due_date, pickers.due_time], ['date', 'date', 'time'], task ? 'bearbeiten' : 'neu');
      assert.deepEqual(form.querySelectorAll('input[type="date"], input[type="time"]').length, 0);
    }
  });
});

test('#1503: die Sammelaktion heisst in jeder Sprache anders als der Zustand "Erledigt" und als das Beenden', () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 27, `Reichweite: ${files.length} Sprachen`);
  for (const file of files) {
    const { tasks } = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    assert.notEqual(tasks.bulkMarkDone, tasks.statusDone, `${file}: die Aktion nennt sich wie ihr Ergebnis`);
    assert.notEqual(tasks.bulkMarkDone, tasks.bulkFinish, file);
  }
});

// ── Die Zahlen ueber dem Verlauf (#3841) ──────────────────────────────────

/** Eine Antwort von GET /tasks/stats. @param {number} open */
const statsAnswer = (open, days = 30) => ({
  data: { counts: { open, in_progress: 0, done: 0 }, days: Array.from({ length: days }, (_, i) => ({ date: `2026-09-${String((i % 28) + 1).padStart(2, '0')}`, count: 1 })) },
});
const ENTRY = { id: 1, task_id: 7, title: 'Tisch decken', completed_at: '2026-09-30T08:00:00Z', user_id: 1, person_name: 'Linda', is_recurring: 0 };
const FEED = { data: [ENTRY], has_more: false, next_cursor: null };

/**
 * Der Verlauf, dessen Statistik-Abrufe der Fall der Reihe nach selbst beantwortet.
 * @param {(page: any, asks: Array<ReturnType<typeof deferred> & { path: string }>, shown: () => { open?: string, error: boolean, days: string[] }) => Promise<void>} fn
 * @param {Record<string, unknown>} [state]
 */
async function withHistory(fn, state = {}) {
  /** @type {Array<ReturnType<typeof deferred> & { path: string }>} */
  const asks = [];
  await withTasks({
    answers: {
      '/tasks/stats': (/** @type {string} */ path) => { const ask = { ...deferred(), path }; asks.push(ask); return ask.promise; },
      '/tasks/completions': FEED,
    },
  }, async (page) => {
    Object.assign(page.state, state);
    page.tasks.setViewMode(/** @type {any} */ (page.container), 'history');
    await until(() => asks.length === 1);
    await fn(page, asks, () => ({
      open: page.container.querySelector('[data-stats-count="open"] dd')?.textContent,
      error: page.container.textContent.includes('tasks.statsLoadError'),
      days: page.container.querySelectorAll('[data-stats-days]').map((/** @type {any} */ el) => String(el.dataset.statsDays)),
    }));
    for (const ask of asks) ask.resolve(statsAnswer(0));
  });
}

test('#3841: nur der juengste Abruf der Statistik schreibt, auch wenn der aeltere spaeter antwortet oder scheitert', async () => {
  for (const late of ['resolve', 'reject']) {
    await withHistory(async (page, asks, shown) => {
      asks[0].resolve(statsAnswer(3));
      await until(() => shown().open === '3');
      one(page.container, '[data-stats-days="7"]').click();
      one(page.container, '[data-stats-days="90"]').click();
      await until(() => asks.length === 3);
      asks[2].resolve(statsAnswer(9, 90));
      await until(() => shown().open === '9');
      if (late === 'reject') asks[1].reject(failure(500));
      else asks[1].resolve(statsAnswer(7, 7));
      await settle(20);
      assert.deepEqual([shown().open, shown().error], ['9', false], late);
      assert.equal(one(page.container, '[data-stats-days="90"]').getAttribute('aria-pressed'), 'true');
    });
  }
});

test('#3841: gleicher Zeitraum, andere Filter: die aeltere Antwort gewinnt nicht', async () => {
  await withHistory(async (page, asks, shown) => {
    asks[0].resolve(statsAnswer(3));
    await until(() => shown().open === '3');
    const again = one(page.container, '[data-stats-days="30"]');
    again.click();
    page.state.filters.priority = ['high'];
    again.click();
    await until(() => asks.length === 3);
    assert.notEqual(asks[1].path, asks[2].path, 'zwei Abrufe mit verschiedenen Filtern');
    asks[2].resolve(statsAnswer(2));
    await until(() => shown().open === '2');
    asks[1].resolve(statsAnswer(5));
    await settle(20);
    assert.equal(shown().open, '2');
    page.state.filters.priority = [];
  });
});

test('#3841: der Verlauf wartet nicht auf die Statistik; kommt sie, bleibt er stehen', async () => {
  await withHistory(async (page, asks, shown) => {
    await until(() => !!page.container.querySelector('[data-history-task="7"]'));
    const row = one(page.container, '[data-history-task="7"]');
    assert.deepEqual(shown().days, ['7', '30', '90'], 'der Zeitraum steht schon da');
    asks[0].resolve(statsAnswer(4));
    await until(() => shown().open === '4');
    assert.equal(one(page.container, '[data-history-task="7"]'), row, 'dieselbe Zeile, nicht neu gezeichnet');
    assert.equal(page.container.querySelectorAll('.task-stats').length, 1);
  });
});

test('#3841: scheitert die Statistik, bleiben Ueberschrift und Zeitraum, und "Erneut versuchen" laedt sie', async () => {
  await withHistory(async (page, asks, shown) => {
    asks[0].reject(failure(500));
    await until(() => shown().error);
    assert.deepEqual(shown().days, ['7', '30', '90']);
    assert.equal(one(page.container, '.task-stats__title').textContent, 'tasks.statsPerDay');
    const retry = one(page.container, '[data-stats-retry]');
    assert.equal(retry.textContent.trim(), 'common.retry');
    retry.focus();
    retry.click();
    await until(() => asks.length === 2);
    asks[1].resolve(statsAnswer(6));
    await until(() => shown().open === '6');
    assert.equal(shown().error, false);
    assert.equal(page.doc.activeElement, one(page.container, '[data-stats-days="30"]'), 'der Fokus faellt nicht aus dem Abschnitt');
  });
});

test('#3841: der Satz ueber die Filter steht nur da, wenn er stimmt', async () => {
  const cases = /** @type {Array<[string, Record<string, unknown>, string | null]>} */ ([
    ['ohne Filter', {}, null],
    ['nur kuenftige einschliessen', { showFuture: true }, null],
    ['nur "Bis heute faellig"', { dueToday: true }, null],
    ['nur die Suche', { searchQuery: 'tisch' }, null],
    ['Prioritaet', { priority: ['high'] }, 'tasks.statsFiltered'],
    ['Prioritaet und Suche', { priority: ['high'], searchQuery: 'tisch' }, 'tasks.statsFilteredPart{"filter":"tasks.filterDueToday"}'],
    ['Prioritaet und "Bis heute faellig"', { priority: ['high'], dueToday: true }, 'tasks.statsFilteredPart{"filter":"tasks.filterDueToday"}'],
  ]);
  for (const [name, { priority = [], ...state }, expected] of cases) {
    await withHistory(async (page, asks, shown) => {
      page.state.filters.priority = priority;
      asks[0].resolve(statsAnswer(1));
      await until(() => shown().open === '1');
      const note = page.container.querySelectorAll('.task-stats__note').map((/** @type {any} */ el) => String(el.textContent)).find((/** @type {string} */ text) => text.startsWith('tasks.statsFiltered'));
      assert.equal(note ?? null, expected, name);
      page.state.filters.priority = [];
    }, state);
  }
});

// The overview links to `?due=today`; the page said "Tasks" and "Filter 3" and nothing else (#1503).
test('"Due by today" stands on the page while it filters, and its chip takes it off again (#1503)', async () => {
  await withTasks({ search: '?due=today', tasks: [taskRow()] }, async (page) => {
    const row = () => one(page.container, '#tasks-due-row');
    assert.equal(row().hidden, false, 'the filter is named without opening the sheet');
    const chip = one(row(), '[data-clear-due-today]');
    assert.match(String(chip.textContent), /tasks\.filterDueToday/);
    assert.equal(chip.getAttribute('aria-label'), 'subscriptions.removeFilter{"label":"tasks.filterDueToday"}');
    one(page.container, '[data-view="history"]').click();
    assert.equal(row().hidden, false, 'the row goes with the old body, not before it');
    await page.quiet();
    assert.equal(row().hidden, true, 'the history has no filter');
    one(page.container, '[data-view="list"]').click();
    await page.quiet();
    assert.equal(row().hidden, false);
    const before = page.asked.length;
    one(row(), '[data-clear-due-today]').click();
    await page.quiet();
    assert.equal(page.state.dueToday, false);
    assert.equal(row().hidden, true);
    assert.equal(row().querySelector('[data-clear-due-today]'), null);
    assert.ok(page.asked.slice(before).some((path) => path.includes('/tasks')), 'the list is loaded again');
  });
});

test('#3841: Arabisch hat fuer 7 Tage die Form fuer 3 bis 10', () => {
  const { tasks } = JSON.parse(readFileSync(new URL('../public/locales/ar.json', import.meta.url), 'utf8'));
  assert.equal(new Intl.PluralRules('ar').select(7), 'few');
  assert.equal(tasks.statsDays_few, '{{count}} أيام');
  assert.notEqual(tasks.statsDays_few, tasks.statsDays);
});

test('#3800: the page loads the reminder lists for its filter; without them it still stands', async () => {
  const list = { id: 4, name: 'Garten', account_name: null };
  // The harness hands on `data` of an answer as the body (it stands for /tasks/meta/options).
  await withTasks({ answers: { '/tasks/synced-lists': { data: [list] } } }, async (page) => {
    assert.deepEqual(page.state.syncedLists, [list]);
  });
  await withTasks({ answers: { '/tasks/synced-lists': () => { throw failure(500); } } }, async (page) => {
    assert.equal(page.state.loadError, null, 'an older server or a failure costs the filter group, not the list');
    assert.deepEqual(page.state.syncedLists, [], 'and never shows the lists of the last visit');
    assert.equal(page.state.metaStale.syncedLists, true);
  });
});

test('#3800: a list filter the sheet can no longer show is dropped, and the tasks are asked again', async () => {
  const list = { id: 4, name: 'Garten', account_name: null };
  for (const [name, lists, kept] of /** @type {Array<[string, unknown, string[]]>} */ ([
    ['the list is gone', { data: [list] }, ['4']],
    ['the lists did not load', () => { throw failure(500); }, []],
  ])) {
    await withTasks({ answers: { '/tasks/synced-lists': lists } }, async (page) => {
      page.state.filters.synced_list = ['4', '7'];
      const from = page.asked.length;
      const { render } = await import('../public/pages/tasks/index.ts');
      await render(/** @type {any} */ (page.container), { user: /** @type {any} */ (page.state.user), signal: new AbortController().signal });
      const lists = page.asked.slice(from).filter((/** @type {string} */ path) => path === '/tasks' || path.startsWith('/tasks?'));
      assert.deepEqual(page.state.filters.synced_list, kept, name);
      assert.equal(lists.length, 2, `${name}: the first answer was narrowed by a filter nobody sees`);
      assert.doesNotMatch(lists[1], /synced_list=7/, name);
      page.state.filters.synced_list = [];
    });
  }
});

test('#3930: back on the page while a move is still being saved, the list is asked for once it is', async () => {
  const { taskState } = await import('../public/pages/tasks/state.ts');
  const { render } = await import('../public/pages/tasks/index.ts');
  await withTasks({}, async (page) => {
    const saving = deferred();
    const done = saving.promise.finally(() => taskState.orderRuns.delete('household'));
    taskState.orderRuns.set('household', /** @type {any} */ ({ done }));
    const from = page.asked.length;
    const lists = () => page.asked.slice(from).filter((/** @type {string} */ path) => path === '/tasks' || path.startsWith('/tasks?')).length;
    const drawn = render(/** @type {any} */ (page.container), { user: /** @type {any} */ (page.state.user), signal: new AbortController().signal });
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    const early = lists();
    saving.resolve(undefined);
    await drawn;
    assert.deepEqual([early, lists()], [0, 1], 'an answer from before the move would show the old order');
  });
});

for (const viewMode of /** @type {const} */ (['list', 'kanban'])) {
  test(`#2994: ein Neuzeichnen von aussen gibt den Fokus demselben Knopf zurueck, nie dem einer anderen Aufgabe (${viewMode})`, async () => {
    const { keepPlace } = await import('../public/utils/keep-place.ts');
    const subtasks = (/** @type {number} */ id) => [1, 2].map((n) => ({ id: id * 10 + n, title: `Teil ${id}${n}`, status: 'open' }));
    const row = (/** @type {number} */ id, /** @type {string} */ category) => taskRow({ id, title: `Aufgabe ${id}`, category, sort_order: id, tags: ['Garten'], subtasks: subtasks(id), subtask_total: 2, subtask_done: 0 });
    const tasks = [row(5, 'household'), row(6, 'household'), row(7, 'school'), row(8, 'school')];
    await withTasks({ tasks }, async (page) => {
      const root = /** @type {any} */ (page.container);
      const redraw = async (/** @type {any[]} */ list) => {
        page.state.tasks = structuredClone(list);
        page.tasks.renderTaskList(root);
        await rowsDrawn(page.container);
      };
      /** Wessen Knopf es ist und welcher: Aufgabe, Teilaufgabe, Gruppe, Klasse. */
      const which = (/** @type {FakeEl | null} */ el) => el && [
        el.closest('[data-task-id]')?.getAttribute('data-task-id'), el.closest('[data-subtask-id]')?.getAttribute('data-subtask-id'),
        el.getAttribute('data-group-reset'), el.getAttribute('data-tag-filter'), el.getAttribute('data-action'), el.className,
      ].join('|');
      page.state.viewMode = viewMode;
      await redraw(tasks);
      const count = page.container.querySelectorAll('#task-list button').length;
      /** @type {string[]} */
      const back = [];
      for (let i = 0; i < count; i += 1) {
        await redraw(tasks);
        const button = page.container.querySelectorAll('#task-list button')[i];
        const before = which(button);
        button.focus();
        // Ein anderes Geraet hat die erste Aufgabe geloescht: alles rueckt auf.
        await keepPlace(root, () => redraw(tasks.slice(1)));
        const active = page.doc.activeElement;
        if (!active || active === page.doc.body) continue;
        assert.equal(which(active), before, 'der Fokus steht auf einem anderen Knopf');
        back.push(String(before));
      }
      const expected = viewMode === 'list' ? ['list-row__drag', 'toggle-status', 'list-group__reset'] : ['kanban-card__status-btn', 'kanban-card__title'];
      for (const name of expected) assert.ok(back.some((x) => x.includes(name)), `${name}: der Fokus kommt zurueck`);
    });
  });
}

/** The history on screen while a live refresh waits for its answer; `fn` decides what the person does meanwhile. */
async function whileHistoryLoads(/** @type {(page: any, answer: (value: any) => void, refreshed: Promise<boolean>) => Promise<void>} */ fn, /** @type {(page: any) => void} */ before = () => {}, /** @type {Record<string, unknown>} */ answers = {}) {
  const entry = (/** @type {number} */ id) => ({ id, task_id: id, title: `Erledigt ${id}`, completed_at: '2026-12-20T10:00:00Z', person_user_id: 1, person_name: 'Anna' });
  /** @type {((value: any) => void) | null} */
  let answer = null;
  let hold = false;
  const completions = () => (hold ? new Promise((resolve, reject) => { answer = (value) => (value instanceof Error ? reject(value) : resolve(value)); }) : { data: [entry(1)], has_more: false });
  await withTasks({ tasks: [taskRow({ id: 5, title: 'Offene Aufgabe' })], answers: { '/tasks/completions': completions, ...answers } }, async (page) => {
    page.tasks.setViewMode(page.container, 'history');
    await page.quiet();
    assert.match(page.container.textContent, /Erledigt 1/, 'Reichweite: der Verlauf steht');
    before(page);
    hold = true;
    const refreshed = page.tasks.refreshTaskList(/** @type {any} */ (page.container), () => /** @type {any} */ (page).interrupted === true);
    while (!answer) await new Promise((resolve) => { setTimeout(resolve, 5); });
    hold = false;
    await fn(Object.assign(page, { entry }), answer, refreshed);
  });
}

test('#3936: wer waehrend des Nachladens den Verlauf verlaesst, bekommt ihn nicht ueber die neue Ansicht gezeichnet', async () => {
  await whileHistoryLoads(async (page, answer, refreshed) => {
    page.tasks.setViewMode(page.container, 'list');
    await rowsDrawn(page.container);
    assert.match(page.container.querySelector('#task-list').textContent, /Offene Aufgabe/, 'Reichweite: die Liste steht');
    answer({ data: [page.entry(2)], has_more: false });
    assert.equal(await refreshed, false, 'nichts gezeichnet: spaeter noch einmal');
    assert.match(page.container.querySelector('#task-list').textContent, /Offene Aufgabe/);
    assert.doesNotMatch(page.container.querySelector('#task-list').textContent, /Erledigt/);
  });
});

test('#3936: scheitert das Nachladen des Verlaufs, bleibt er stehen und wird spaeter noch einmal geladen', async () => {
  await whileHistoryLoads(async (page, answer, refreshed) => {
    answer(new Error('offline'));
    assert.equal(await refreshed, false);
    assert.match(page.container.querySelector('#task-list').textContent, /Erledigt 1/);
  });
});

test('#3937: wer waehrend des Nachladens in das Suchfeld geht oder rollt, bleibt dort', async () => {
  await whileHistoryLoads(async (page, answer, refreshed) => {
    const field = page.doc.querySelector('#elsewhere');
    field.focus();
    page.doc.querySelector('#main-content').scrollTop = 120;
    answer({ data: [page.entry(1), page.entry(2)], has_more: false });
    assert.equal(await refreshed, true);
    assert.match(page.container.querySelector('#task-list').textContent, /Erledigt 2/, 'Reichweite: neu gezeichnet');
    assert.equal(page.doc.activeElement, field);
    assert.equal(page.doc.querySelector('#main-content').scrollTop, 120);
  }, (page) => {
    page.container.insertAdjacentHTML('beforeend', '<input id="elsewhere">');
    page.doc.querySelector('#main-content').scrollTop = 30;
    const row = page.container.querySelector('[data-history-task="1"]');
    row.focus();
    assert.equal(page.doc.activeElement, row, 'Reichweite: der Fokus stand im Verlauf');
  });
});

test('#3936: eine Kopie aus dem Offline-Speicher gilt nicht als neuer Verlauf', async () => {
  await whileHistoryLoads(async (page, answer, refreshed) => {
    answer({ data: [], has_more: false, fromCache: true });
    assert.equal(await refreshed, false, 'spaeter noch einmal');
    assert.match(page.container.querySelector('#task-list').textContent, /Erledigt 1/);
  });
});

test('#3937: wer waehrend des Nachladens einen Dialog oeffnet, bekommt nichts neu gezeichnet', async () => {
  await whileHistoryLoads(async (page, answer, refreshed) => {
    const row = page.container.querySelector('[data-history-task="1"]');
    page.interrupted = true;
    answer({ data: [page.entry(1), page.entry(2)], has_more: false });
    assert.equal(await refreshed, false, 'spaeter noch einmal');
    assert.equal(page.container.querySelector('[data-history-task="1"]'), row, 'dieselbe Zeile');
  });
});

test('#3936: scheitert beim stillen Nachladen nur die Statistik, bleiben ihre Zahlen stehen', async () => {
  /** @type {() => unknown} */
  let stats = () => statsAnswer(3);
  for (const bad of [() => { throw failure(500); }, () => ({ ...statsAnswer(1), fromCache: true })]) {
    stats = () => statsAnswer(3);
    await whileHistoryLoads(async (page, answer, refreshed) => {
      answer({ data: [page.entry(1), page.entry(2)], has_more: false });
      assert.equal(await refreshed, false, 'die Zahlen fehlen noch: spaeter noch einmal');
      assert.match(page.container.querySelector('#task-list').textContent, /Erledigt 2/, 'Reichweite: der Verlauf ist neu');
      assert.equal(one(page.container, '[data-stats-count="open"] dd').textContent, '3');
      assert.equal(page.container.querySelector('[data-stats-retry]'), null);
    }, (page) => {
      assert.equal(one(page.container, '[data-stats-count="open"] dd').textContent, '3', 'Reichweite: die Zahlen stehen');
      stats = bad;
    }, { '/tasks/stats': () => stats() });
  }
});

test('#3936: das stille Nachladen nimmt einem laufenden "Mehr laden" nichts weg', async () => {
  const entry = (/** @type {number} */ id) => ({ id, task_id: id, title: `Erledigt ${id}`, completed_at: '2026-12-20T10:00:00Z', person_user_id: 1, person_name: 'Anna' });
  const rows = (/** @type {number} */ from) => Array.from({ length: 50 }, (_, i) => entry(from + i));
  const more = deferred();
  await withTasks({ answers: { '/tasks/completions': (/** @type {string} */ path) => (path.includes('before_id')
    ? more.promise
    : { data: rows(1), has_more: true, next_cursor: { before_at: '2026-12-20T10:00:00Z', before_id: 50 } }) } }, async (page) => {
    page.tasks.setViewMode(/** @type {any} */ (page.container), 'history');
    await page.quiet();
    one(page.container, '#history-more').click();
    await until(() => page.asked.some((/** @type {string} */ path) => path.includes('before_id')));
    const refreshed = page.tasks.refreshTaskList(/** @type {any} */ (page.container), () => false);
    await settle(20);
    more.resolve({ data: rows(51), has_more: false });
    assert.equal(await refreshed, false, 'spaeter noch einmal');
    await page.quiet();
    assert.equal(page.state.history.entries.length, 100);
  });
});

test('#3936: laedt der Verlauf nach einem Personenwechsel noch, zeichnet er nicht ueber die Liste', async () => {
  const slow = deferred();
  await withTasks({ tasks: [taskRow({ id: 5, title: 'Offene Aufgabe' })], answers: { '/tasks/completions': () => slow.promise } }, async (page) => {
    page.state.viewMode = 'history';
    const loaded = page.tasks.renderTaskList(/** @type {any} */ (page.container));
    page.tasks.setViewMode(/** @type {any} */ (page.container), 'list');
    await rowsDrawn(page.container);
    slow.resolve(FEED);
    await loaded;
    assert.match(one(page.container, '#task-list').textContent, /Offene Aufgabe/);
    assert.doesNotMatch(one(page.container, '#task-list').textContent, /Tisch decken/);
  });
});

test('R20 D3: im Auswahlmodus waehlt ein Tipp irgendwo auf der Zeile, die Seite traegt den Modus, die Zeile ihre Wahl', async () => {
  await withTasks({ tasks: [taskRow({ id: 7 }), taskRow({ id: 8, title: 'Fenster' })] }, async (page) => {
    const root = one(page.container, '.tasks-page');
    const card = () => one(page.container, '.task-card[data-task-id="8"]');
    assert.equal(root.classList.contains('is-selecting'), false);
    page.state.bulkSelectMode = true;
    try {
      page.tasks.renderTaskList(/** @type {any} */ (page.container));
      await rowsDrawn(page.container);
      assert.ok(root.classList.contains('is-selecting'));
      const before = page.opened.length;
      one(card(), '.task-card__meta, .task-card__body').click();
      await page.quiet();
      assert.deepEqual([...page.state.selectedTaskIds].map(Number), [8], 'die Metazeile waehlt');
      assert.ok(card().classList.contains('task-card--selected'));
      assert.equal(page.opened.length, before, 'und oeffnet nichts');
    } finally {
      page.state.bulkSelectMode = false;
      page.state.selectedTaskIds.clear();
    }
  });
});

test('R22-F F2.1: unter 65rem fragt der Aufbau der Liste kein Layout der Detailspalte ab', async () => {
  // getComputedStyle loest die Container-Abfrage auf und erzwang mobil zweimal je Wechsel ein Layout (4x CPU: 13 ms).
  for (const [width, asks] of /** @type {[number, boolean][]} */ ([[390, false], [1039, false], [1280, true]])) {
    let detail = 0;
    await withTasks({ width, computed: (/** @type {any} */ el) => { if (el?.classList?.contains('split-view__detail')) detail += 1; return {}; } }, () => {});
    assert.equal(detail > 0, asks, `${width}px: ${detail} Abfragen`);
  }
});

// --------------------------------------------------------
// Eine Aufgabe, von einer anderen Seite geoeffnet (#918)
// --------------------------------------------------------

const AWAY_TASK = { ...taskRow({ id: 77, title: 'Giessen', category: 'household', tags: ['Balkon', 'Sommer'], created_by: 5 }) };
/**
 * openTaskById() ueber einer Seite, die keine Aufgabenliste haelt.
 * @param {{ categories?: unknown[], onSheet?: (away: ReturnType<typeof awayPage>, link: any) => void }} options
 * @param {(view: any, page: { away: ReturnType<typeof awayPage>, doc: any, container: FakeEl }) => void | Promise<void>} fn
 */
async function openedAway({ categories = [{ key: 'household', label: 'Haushalt' }], onSheet }, fn) {
  const away = awayPage({
    get: (path) => {
      if (path === '/tasks/77') return { data: structuredClone(AWAY_TASK) };
      if (path === '/tasks/meta/options') return { users: [{ id: 5, display_name: 'Linda' }], categories, tags: [] };
      return { data: path === '/preferences' ? {} : [] };
    },
  });
  const { openTaskById, __test: tasks } = await import('../public/pages/tasks/index.ts');
  const before = { ...tasks.state };
  Object.assign(tasks.state, { users: [], categories: [] });
  try {
    const doc = /** @type {any} */ (globalThis.document);
    doc.body.insertAdjacentHTML('beforeend', '<main><button data-object-kind="task" data-object-id="77"></button><button data-object-kind="event" data-object-id="77"></button></main>');
    const container = one(doc, 'main');
    const opening = openTaskById(77, { user: { id: 5, role: 'member' }, container: /** @type {any} */ (container) });
    await until(() => away.head.some((el) => el.href === '/styles/tasks.css'));
    await settle(20);
    const link = away.head.find((el) => el.href === '/styles/tasks.css');
    assert.ok(link, 'die fremde Seite traegt tasks.css nicht, also holt der Einstieg es');
    assert.equal(away.details.length, 0, 'und wartet darauf - sonst stuende der Inhalt einmal roh da');
    if (onSheet) onSheet(away, link);
    else /** @type {any} */ (link).onload();
    await opening;
    assert.equal(away.details.length, 1, 'die Leseansicht geht auf');
    await fn(away.details[0], { away, doc, container });
  } finally {
    Object.assign(tasks.state, before);
    away.restore();
  }
}

test('#918: von aussen geoeffnet holt die Aufgabe ihr Blatt; fehlt es, geht sie trotzdem auf', async () => {
  await openedAway({}, (view) => {
    assert.equal(view.title, 'Giessen');
    assert.ok(view.edit, 'die eigene Aufgabe laesst sich bearbeiten: der Mensch reist mit');
  });
  await openedAway({ onSheet: (_, link) => link.onerror() }, (view) => assert.equal(view.title, 'Giessen'));
});

test('#918: ohne Kategorien kein Bearbeiten - das Formular schickte eine leere Kategorie', async () => {
  await openedAway({ categories: [] }, (view) => assert.equal(view.edit ?? null, null));
});

test('#918: das Formular ueber einer fremden Seite traegt die Tags der Aufgabe, und sein Loeschen blendet deren Zeile aus', async () => {
  await openedAway({}, async (view, { doc, container }) => {
    doc.body.insertAdjacentHTML('beforeend', '<div id="panel"><div id="pane"></div></div>');
    const panel = one(doc, '#panel');
    view.edit.mount(panel, one(doc, '#pane'));
    assert.match(one(panel, '#task-tags-chips').textContent, /Balkon[\s\S]*Sommer/);
    assert.ok(panel.querySelector('[data-action="close-modal"]'), 'Abbrechen geht ueber den Dialog, der es am Overlay hoert (#738)');
    const [task, event] = container.querySelectorAll('button');
    one(panel, '[data-action="delete-task"]').click();
    await until(() => task.style.display === 'none');
    assert.equal(task.style.display, 'none', 'die Zeile geht mit dem Tipp, nicht erst nach dem Rueckgaengig-Streifen');
    assert.notEqual(event.style.display, 'none', 'ein Termin mit derselben Nummer bleibt');
  });
});

test('R19: der Countdown steht ausgeschaltet hinter "Weitere Angaben", gesetzt im Hauptteil, und der Aufklapper nennt ihn', async () => {
  await withTasks({}, (page) => {
    for (const [countdown, tucked] of /** @type {[number, boolean][]} */ ([[0, true], [1, false]])) {
      const task = taskRow({ countdown, due_date: '2026-10-10' });
      page.doc.body.insertAdjacentHTML('beforeend', `<div id="form-${countdown}">${litMarkup.markupOf(page.tasks.renderModalContent({ task, users: [], reminder: null }))}</div>`);
      const form = one(page.doc, `#form-${countdown}`);
      assert.equal(one(form, '#task-countdown').closest('.task-form__tucked') !== null, tucked, `countdown ${countdown}`);
      assert.equal(form.querySelectorAll('#task-countdown').length, 1);
    }
    const fresh = litMarkup.markupOf(page.tasks.renderModalContent({ task: null, users: [], reminder: null }));
    assert.match(fresh, /tasks\.startDateLabel[^<]{1,8}dashboard\.countdownTitle/);
  });
});

test('der FAB der Aufgaben oeffnet das leere Formular, keine Leseansicht', async () => {
  await withTasks({}, async (page) => {
    const before = page.opened.length;
    one(page.doc, '#fab-new-task').click();
    await until(() => page.opened.length > before);
    assert.equal(page.opened.length, before + 1);
    assert.equal(/** @type {any} */ (page.opened.at(-1)).title, 'tasks.newTask');
  });
});

test('ein Etikett, das heisst wie die eigene Prioritaet, faellt weg - in der Liste und im Brett', async () => {
  // Eine VTODO traegt ihre Dringlichkeit als PRIORITY und noch einmal als CATEGORIES.
  const twin = 'tasks.priorityUrgent';
  const tasks = [
    taskRow({ priority: 'urgent', tags: [` ${twin.toUpperCase()} `, 'garten'] }),
    taskRow({ id: 8, priority: 'low', tags: [twin] }),
  ];
  for (const view of ['list', 'kanban']) {
    await withTasks({ tasks, local: [['yuvomi-tasks-view', view]] }, async (page) => {
      await page.quiet();
      const tags = page.container.querySelectorAll('.task-tag--filter').map((/** @type {any} */ el) => el.getAttribute('data-tag-filter'));
      assert.deepEqual(tags.sort(), ['garten', twin], `${view}: verglichen wird das angezeigte Wort, und nur mit der eigenen Prioritaet`);
    });
  }
});
