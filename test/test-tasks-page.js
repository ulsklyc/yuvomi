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
import { withTasks, taskRow, settle } from './tasks-harness.js';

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
