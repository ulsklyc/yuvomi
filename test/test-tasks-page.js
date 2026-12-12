/**
 * Tests: die Aufgaben-Seite als Programm - Haken, Wisch und Griff an der
 *        gezeichneten Liste.
 * Module: public/pages/tasks/ (render() und seine Teile)
 *
 * Die Faelle zeichnen die echte Seite (test/tasks-harness.js) und messen, was
 * ein Tipp, ein Wisch oder ein Druck dort tut. Bis Aufgaben PR 3 hielten
 * test-tasks-errors.js, test-task-series-feedback.js und
 * test-tasks-reorder-ui.js dieselben Zusagen als Schreibweise des Quelltexts
 * (tasksSource()).
 *
 * Ausfuehren: npm run test:tasks-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withTasks, taskRow, settle, rowsDrawn } from './tasks-harness.js';
import * as litMarkup from './lit-markup.js';
import { sheet, DESKTOP } from './css-cascade.js';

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
    const standard = { status: ['open'], priority: [], assigned_to: [], category: [], tags: [], creator: null };
    assert.deepEqual(page.state.filters, standard, 'die Seite beginnt mit dem Standard: je Achse eine Liste');
    assert.ok(page.asked.includes('/tasks?status=open'), 'und fragt mit genau diesem Standard');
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
        container: page.container,
        onChanged: async () => {
          order.push('changed');
          list = [taskRow(), created];
          page.state.tasks = structuredClone(list);
          page.tasks.renderTaskList(/** @type {any} */ (page.container));
          await rowsDrawn(page.container);
        },
      });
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
        container: page.container, onChanged: async () => { order.push('changed'); },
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
    assert.deepEqual(row.querySelectorAll('button[data-value]').map((b) => b.getAttribute('data-value')), ['', '1', '2'], '"Alle" vorn, dann die Personen');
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
