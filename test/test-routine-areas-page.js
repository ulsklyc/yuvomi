/**
 * Tests: household routine areas on the tasks page (#2400) - the grouping of the
 *        routines tab, the area field of the task dialog and what a save carries.
 * Module: public/pages/tasks/
 * Run: npm run test:routine-areas-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { awayPage } from './overview-harness/index.js';
import { withTasks, taskRow, settle } from './tasks-harness.js';
import * as litMarkup from './lit-markup.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

/** @param {any} root @param {string} selector */
function one(root, selector) {
  const el = root.querySelector(selector);
  assert.ok(el, `nichts gefunden: ${selector}`);
  return el;
}

/** @param {() => boolean} cond */
async function until(cond) {
  const end = Date.now() + 2000;
  while (!cond() && Date.now() < end) await new Promise((resolve) => { setTimeout(resolve, 10); });
}

/**
 * The task form as a dialog in the document, its fields under their names as in a browser.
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

const RRULE_NONE = { is_recurring: 0, recurrence_rule: null, valid_until: true };

const AWAY_TASK = { ...taskRow({ id: 77, title: 'Giessen', category: 'household', tags: ['Balkon', 'Sommer'], created_by: 5 }) };
/**
 * openTaskById() ueber einer Seite, die keine Aufgabenliste haelt.
 * @param {{ categories?: unknown[], areas?: unknown[], onSheet?: (away: ReturnType<typeof awayPage>, link: any) => void }} options
 * @param {(view: any, page: { away: ReturnType<typeof awayPage>, doc: any, container: FakeEl }) => void | Promise<void>} fn
 */
async function openedAway({ categories = [{ key: 'household', label: 'Haushalt' }], areas = [], onSheet }, fn) {
  const away = awayPage({
    get: (path) => {
      if (path === '/tasks/77') return { data: structuredClone(AWAY_TASK) };
      if (path === '/tasks/routine-areas') return { data: areas };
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

test('#2400: routines view switches between turn and area grouping, hides manage button when read-only', async () => {
  // A day long past: every routine is due now.
  const today = '2020-01-01';
  const areas = [
    { id: 10, name: 'Kitchen', sort_order: 0 },
    { id: 20, name: 'Bathroom', sort_order: 1 },
  ];
  const tasks = [
    taskRow({ id: 1, title: 'Wipe stove', is_recurring: 1, recurrence_rule: 'FREQ=DAILY', is_routine: 1, due_date: today, area_id: 10, category: 'household' }),
    taskRow({ id: 2, title: 'Clean mirror', is_recurring: 1, recurrence_rule: 'FREQ=WEEKLY', is_routine: 1, due_date: today, area_id: 20, category: 'household' }),
    taskRow({ id: 3, title: 'Air rooms', is_recurring: 1, recurrence_rule: 'FREQ=DAILY', is_routine: 1, due_date: today, area_id: null, category: 'household' }),
  ];

  await withTasks({
    tasks,
    local: [['yuvomi-tasks-view', 'routines']],
    answers: { '/tasks/routine-areas': { data: areas } },
  }, async (page) => {
    await page.quiet();
    // Default is turn view
    assert.ok(page.container.querySelector('[data-group-id="routines-now"]'), 'default turn view renders routines-now');
    assert.ok(page.container.querySelector('[data-action="manage-routine-areas"]'), 'manage areas button visible when writable');

    // Switch to area view
    one(page.container, '[data-routine-view="area"]').click();
    await settle();
    const groupIds = page.container.querySelectorAll('.task-group').map((/** @type {any} */ el) => el.getAttribute('data-group-id'));
    assert.deepEqual(groupIds, ['routine-area-10', 'routine-area-20', 'routine-area-none']);

    // Area selector in routine form stays independent of category
    const formHtml = litMarkup.markupOf(page.tasks.renderModalContent({ task: tasks[0], users: [], reminder: null }));
    page.doc.body.insertAdjacentHTML('beforeend', `<div id="area-form">${formHtml}</div>`);
    const areaSelect = one(page.doc, '#area-form #task-area');
    assert.ok(areaSelect, 'task dialog renders #task-area');
    assert.ok(page.doc.querySelector('#area-form #task-category'), 'category selector stays separate');
    assert.equal(areaSelect.querySelectorAll('option').length, 3, 'none + 2 areas');
  });

  await withTasks({
    access: 'read',
    tasks,
    local: [['yuvomi-tasks-view', 'routines']],
    answers: { '/tasks/routine-areas': { data: areas } },
  }, async (page) => {
    await page.quiet();
    assert.equal(page.container.querySelector('[data-action="manage-routine-areas"]'), null, 'hidden when read-only');
  });
});

test('#2400: a dialog opened away from the tasks page asks for the areas itself', async () => {
  await openedAway({ areas: [{ id: 10, name: 'Kitchen', sort_order: 0 }] }, async (view, { doc }) => {
    doc.body.insertAdjacentHTML('beforeend', '<div id="panel"><div id="pane"></div></div>');
    const panel = one(doc, '#panel');
    view.edit.mount(panel, one(doc, '#pane'));
    const select = one(panel, '#task-area');
    await until(() => select.querySelectorAll('option').length === 2);
    assert.deepEqual(select.querySelectorAll('option').map((/** @type {any} */ o) => o.textContent), ['tasks.routineAreaNone', 'Kitchen']);
    assert.equal(select.dataset.changed, undefined);
    select.dispatchEvent({ type: 'change', bubbles: true });
    assert.equal(select.dataset.changed, '1');
  });
});

test('#2400: a save carries the area only after the person changed it', async () => {
  for (const changed of [false, true]) {
    /** @type {any[]} */
    const bodies = [];
    await withTasks({ write: (_method, _path, body) => { bodies.push(body); return { data: taskRow() }; } }, async (page) => {
      const g = /** @type {any} */ (globalThis);
      g.__rruleValues = RRULE_NONE;
      try {
        // Stored in area 10, which this browser's list does not know (yet).
        const task = taskRow({ tags: [], documents: [], assigned_users: [], is_routine: 1, recurrence_rule: 'FREQ=DAILY', area_id: 10 });
        const form = drawTaskForm(page, { title: 'Wipe', area_id: '' }, task);
        if (changed) one(form, '#task-area').dataset.changed = '1';
        await page.tasks.handleFormSubmit(/** @type {any} */ ({ preventDefault() {}, target: form }), {
          container: /** @type {any} */ (page.container), onChanged: async () => {},
        });
        await settle(40);
        assert.equal(bodies.length >= 1, true, 'saved');
        assert.equal('area_id' in bodies[0], changed);
        if (changed) assert.equal(bodies[0].area_id, null);
      } finally {
        delete g.__rruleValues;
      }
    });
  }
});
