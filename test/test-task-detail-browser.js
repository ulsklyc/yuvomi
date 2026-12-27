/**
 * Module: the shared read view of a task in the browser (phase 4, R3)
 * Purpose: what a person does with components/task-detail in the sheet: reads the rows, ticks a
 *          step or a line of the note, adds steps one after another, writes, changes and removes
 *          a comment (with the menu, by keyboard, with the way back), and changes the task from
 *          the footer. Written against the one-file component before it was cut and redrawn with
 *          lit-html: the suite reads the drawn page only, never the source.
 * Run: npm run test:task-detail-browser (builds the test layout first; hangs in
 *      test:document-guards and in the CI job `renderer-browser`)
 *
 * NOT HERE: the look (page masters `components-tasks` and `tasks`), which sentence stands for
 * which refusal (test:task-detail-errors), what the viewer may do (test:module-readonly-ui), the
 * footer of each status (test:task-detail-finish), the sheet itself (test:detail-view-browser).
 */
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './document-guards-harness.js';
import { openComponentPage } from './component-harness.js';
import { appStylesheets } from './page-golden.js';

process.env.DB_PATH = process.env.DB_PATH || ':memory:';

const MODULE = '/components/task-detail/index.js';
const DETAIL = '/components/detail-view/index.js';
const PERMISSIONS = '/permissions.js';
const MARKUP = '<img src=x onerror="window.__xss=1">&amp;';
const API = '/api/v1';
const COMMENTS = `${API}/tasks/7/comments`;

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openComponentPage>>} */
let components;
/** Every write the page sent: method, path, body. @type {Array<[string, string, any]>} */
const sent = [];

before(async () => {
  harness = await startHarness();
  components = await openComponentPage(harness, {
    scripts: ['/lucide.min.js', '/lucide-scope.js'],
    styles: appStylesheets(await (await fetch(`${harness.baseUrl}/`)).text()),
  });
  components.page.on('request', (req) => {
    if (req.method() === 'GET') return;
    const body = req.postData();
    sent.push([req.method(), new URL(req.url()).pathname.slice(API.length), body ? JSON.parse(body) : null]);
  });
  // The back gesture reaches an overlay through the router; the empty page has none.
  await components.page.evaluate(async (path) => {
    const { handleBackNavigation } = await import(path);
    addEventListener('popstate', () => { void handleBackNavigation(); });
  }, '/utils/overlay-history.js');
});

afterEach(async () => {
  assert.equal(await components.page.evaluate(() => /** @type {any} */ (window).__xss ?? null), null, 'a text ran as markup');
  await components.page.evaluate(async (detail) => { await (await import(detail)).closeDetailView({ force: true, fokus: false }); }, DETAIL);
  await until(() => !document.querySelector('.modal-overlay'));
  await components.page.evaluate(async (permissions) => {
    (await import(permissions)).clearPermissions();
    document.querySelectorAll('.toast').forEach((el) => el.remove());
  }, PERMISSIONS);
  await components.clear();
  sent.length = 0;
  // A refused request is part of a case: the browser reports the status itself.
  assert.deepEqual(components.takeErrors().filter((e) => !/status of (404|409|500)/.test(e)), [], 'the page reported errors');
});

after(async () => {
  await components?.close();
  await harness?.close();
});

const ME = { id: 2, display_name: 'Ada' };
const LEO = { id: 3, display_name: 'Leo Berg' };
const LEA = { id: 4, display_name: 'Lea' };
const TASK = { id: 7, title: MARKUP, status: 'open', visibility: 'all', created_by: 2, category: 'household', subtasks: [] };
const VIEW = '.detail-view';

/**
 * Opens the read view of `task`. `window.__changed` counts the calls to the surroundings;
 * `comments: null` makes the conversation fail to load.
 * @param {any} [task] @param {{ comments?: any[] | null, options?: any, permissions?: any }} [with_]
 */
async function open(task = {}, { comments = [], options = {}, permissions = null } = {}) {
  if (comments) components.stub('GET', COMMENTS, { data: comments });
  else components.stub('GET', COMMENTS, { error: 'x', code: 500 }, 500);
  components.stub('GET', `${API}/reminders/pending`, { data: [] });
  await components.render(MODULE, async (root, mod, paths, data, opts, perms) => {
    const w = /** @type {any} */ (window);
    w.__xss = null;
    w.__changed = 0;
    for (const id of ['toast-container-polite', 'toast-container-assertive']) {
      document.getElementById(id)?.remove();
      document.body.append(Object.assign(document.createElement('div'), { id, className: 'toast-container' }));
    }
    w.yuvomi = { showToast: (await import(paths.toasts)).showToast };
    if (perms) (await import(paths.permissions)).setPermissions(perms);
    const row = document.createElement('div');
    row.dataset.taskId = String(data.id);
    row.textContent = 'row';
    // The overview names its object by kind, and one task may stand there twice (#918).
    row.insertAdjacentHTML('beforeend', `<input type="checkbox" data-task-id="${data.id}">`);
    root.append(row);
    root.insertAdjacentHTML('beforeend', `<div class="cockpit" data-object-kind="task" data-object-id="${data.id}">row</div><div class="other" data-object-kind="event" data-object-id="${data.id}">row</div>`);
    w.__task = data;
    mod.openTaskDetail({ task: data, currentUserId: 2, categories: [{ key: 'household' }], container: root, onChanged: () => { w.__changed += 1; }, ...opts });
  }, { toasts: '/utils/toast-show.js', permissions: PERMISSIONS }, { ...TASK, ...task }, options, permissions);
  // The view before it stays for its exit, and the conversation arrives after the sheet.
  await until((loading) => !document.querySelector('.modal-overlay--closing') && document.querySelector('.task-comments__list')?.textContent !== loading, await said('common.loading'));
}
const READ_ONLY = { admin: false, modules: { tasks: 'read' }, widgets: {}, capabilities: {} };

/** @param {string} key @param {Record<string, unknown>} [params] @returns {Promise<string>} */
const said = (key, params = {}) => components.page.evaluate(async (path, k, p) => (await import(path)).t(k, p), '/i18n.js', key, params);
/** Waits until `fn(...args)` is true in the page. @param {(...args: any[]) => any} fn @param {...any} args */
const until = (fn, ...args) => components.page.waitForFunction(fn, { timeout: 5000 }, ...args);
/** @param {() => boolean} fn */
async function untilHere(fn) {
  for (let i = 0; i < 100 && !fn(); i += 1) await new Promise((r) => { setTimeout(r, 20); });
  assert.ok(fn(), 'it never happened');
}
/** @param {string} selector @returns {Promise<Array<string | undefined>>} */
const texts = (selector) => components.page.$$eval(selector, (els) => els.map((el) => el.textContent?.trim()));
/** @param {string} selector */
const click = (selector) => components.page.$eval(selector, (el) => /** @type {HTMLElement} */ (el).click());
/** @param {string} selector */
const count = (selector) => components.page.$$eval(selector, (els) => els.length);
/** @param {string} selector @param {string} name */
const attr = (selector, name) => components.page.$eval(selector, (el, n) => el.getAttribute(n), name);
const changed = () => components.page.evaluate(() => /** @type {any} */ (window).__changed);
const focused = () => components.page.evaluate(() => document.activeElement?.id || document.activeElement?.className);
const toasts = () => texts('.toast > span:not(.toast__count)');
const sheetStands = () => components.page.evaluate(() => !!document.querySelector('.modal-overlay:not(.modal-overlay--closing) .detail-view'));
/** Ends what stands as its own time would: the action behind its "Undo" runs. */
const expireToast = () => components.page.evaluate(async (path) => (await import(path)).endFeedbackToasts(), '/utils/toast-show.js');
/** The row with `label`: its value element's class and text. @param {string} label */
const row = (label) => components.page.$$eval('.detail-row', (els, l) => {
  const hit = els.find((el) => el.querySelector('.detail-row__label')?.textContent === l);
  const value = hit?.querySelector('.detail-row__value');
  return value ? [value.className, value.textContent?.trim()] : null;
}, label);

// ── the rows ───────────────────────────────────────────────────────────

test('rows: priority with its dot, tags as chips, every text as text, and no icon left undrawn', async () => {
  await open({ priority: 'high', tags: [MARKUP, 'garden'], points: 3, start_date: '2020-03-04', category: 'household', created_by_name: MARKUP, created_at: '2020-03-04T10:00:00Z' },
    { options: { reminder: [{ remind_at: '2020-03-04T09:00:00' }, { remind_at: '' }] } });
  assert.deepEqual(await texts('.modal-panel__title'), [MARKUP]);
  assert.deepEqual(await components.page.$eval('.detail-priority', (el) => [el.textContent, [...el.children].map((c) => c.className)]), [await said('tasks.priorityHigh'), ['priority-dot priority-dot--high']]);
  assert.deepEqual(await components.page.$eval('.detail-chips', (el) => [...el.children].map((c) => [c.className, c.textContent])), [['tag task-tag', MARKUP], ['tag task-tag', 'garden']]);
  assert.match((await row(await said('reminders.sectionTitle')))?.[1] ?? '', /^[^,]*10:00/, 'the stored instant in the zone of the reader, the empty one left out');
  assert.equal(await count(`${VIEW} i[data-lucide]`), 0);
  const visibility = await said('common.visibility.label');
  assert.equal(await row(visibility), null, 'for all: nothing to say');
  await open({ priority: 'none', tags: [], visibility: 'private' });
  assert.deepEqual([await count('.detail-priority'), await count('.detail-chips'), (await row(visibility))?.[1]], [0, 0, await said('common.visibility.private')]);
});

test('documents: pictures as previews, the rest as named links, each in its own tab', async () => {
  components.stub('GET', `${API}/documents/1/preview`, {});
  await open({ documents: [{ id: 1, name: MARKUP, mime_type: 'image/png' }, { id: 2, name: 'Rent', mime_type: 'application/pdf' }, { id: 3, original_name: 'b.docx', mime_type: '' }, { id: null, name: 'gone' }] });
  assert.deepEqual(await components.page.$$eval('.task-detail__docs a', (els) => els.map((el) => [el.className, el.getAttribute('href'), el.getAttribute('target'), el.getAttribute('rel'), el.getAttribute('title'), el.textContent?.trim()])), [
    ['task-detail__doc-preview', '/api/v1/documents/1/preview', '_blank', 'noopener', MARKUP, ''],
    ['task-doc-chip', '/api/v1/documents/2/preview', '_blank', 'noopener', null, 'Rent'],
    ['task-doc-chip', '/api/v1/documents/3/download', '_blank', 'noopener', null, 'b.docx'],
  ]);
  assert.deepEqual(await components.page.$eval('.task-detail__doc-previews img', (el) => [el.getAttribute('loading'), el.getAttribute('alt'), el.getAttribute('src')]), ['lazy', MARKUP, '/api/v1/documents/1/preview']);
  assert.equal(await count('.task-doc-chip > svg.task-doc-chip__icon.icon-sm[aria-hidden="true"]'), 2);
});

test('history: a series tells who did it when, and who ticked it for them', async () => {
  const completions = components.hold('GET', `${API}/tasks/7/completions`);
  await open({ is_recurring: 1, recurrence_rule: 'FREQ=WEEKLY' });
  assert.deepEqual(await texts('.detail-history'), [await said('common.loading')]);
  await completions.answer({ data: [
    { completed_at: '2020-03-04T10:00:00Z', person_name: MARKUP, user_name: 'Ada', user_id: 2, done_by_user_id: 3 },
    { completed_at: '2020-03-03T10:00:00Z', person_name: 'Ada', user_id: 2, done_by_user_id: 2 },
    { completed_at: '2020-03-02T10:00:00Z', source: 'caldav' }, { completed_at: '2020-03-01T10:00:00Z' },
  ] });
  await until(() => document.querySelectorAll('.detail-history__row').length === 4);
  assert.deepEqual(await texts('.detail-history__who'), [MARKUP, 'Ada', await said('tasks.historyViaSync'), await said('tasks.historyUnknownMember')]);
  assert.deepEqual(await components.page.$$eval('.detail-history__row', (els) => els.map((el) => [...el.children].map((c) => c.className))), [
    ['detail-history__when', 'detail-history__who', 'detail-history__by'], ...Array(3).fill(['detail-history__when', 'detail-history__who'])]);
  assert.deepEqual(await texts('.detail-history__by'), [await said('tasks.historyTickedBy', { name: 'Ada' })]);
  for (const [status, body, key] of /** @type {const} */ ([[200, { data: [] }, 'tasks.historySeriesEmpty'], [500, {}, 'tasks.historySeriesLoadError']])) {
    components.stub('GET', `${API}/tasks/7/completions`, body, status);
    await open({ is_recurring: 1, recurrence_rule: 'FREQ=WEEKLY' });
    await until((text) => document.querySelector('.detail-history')?.textContent === text, await said(key));
  }
});

// ── the note ───────────────────────────────────────────────────────────

const box = '.task-detail__note .note-md-box';
test('note: a tick stands at once, sends the line it means, and falls back when the text has moved on', async () => {
  const check = components.hold('PATCH', `${API}/tasks/7/check`);
  await open({ description: 'Shop\n- [ ] milk\n- [x] bread' });
  assert.deepEqual(await components.page.$$eval(box, (els) => els.map((el) => [el.tagName, el.getAttribute('aria-checked')])), [['BUTTON', 'false'], ['BUTTON', 'true']]);
  await click(box);
  assert.equal(await attr(box, 'aria-checked'), 'true', 'before the answer');
  assert.equal(await components.page.$eval('.note-md-check', (el) => el.classList.contains('is-checked')), true);
  await untilHere(() => check.asked() === 1);
  assert.deepEqual(sent, [['PATCH', '/tasks/7/check', { line: 1, checked: true, expect: '- [ ] milk' }]]);
  await check.answer({ data: { description: 'Shop\n- [x] milk\n- [x] bread' } });
  await until(() => /** @type {any} */ (window).__task.description.includes('[x] milk'));
  await click(box);
  await untilHere(() => check.asked() === 1);
  assert.equal(sent[1][2].expect, '- [x] milk', 'the second tick starts from the answer');
  await check.answer({ error: 'x', code: 409 }, 409);
  await until((text) => document.querySelector('.toast')?.textContent === text, await said('tasks.checkConflict'));
  assert.equal(await attr(box, 'aria-checked'), 'true', 'and falls back');
});

test('note: a nested box ticks its own line and paints itself alone, also under a blank first line (#3794)', async () => {
  const check = components.hold('PATCH', `${API}/tasks/7/check`);
  await open({ description: '\n  - [ ] milk\n    - [ ] milk\n      - [ ] milk' });
  /** Colour of each ring, and whether its text is struck through. */
  const painted = () => components.page.$$eval('.task-detail__note .note-md-check', (els) => els.map((el) => {
    const [ring, text] = [...el.children].map((child) => getComputedStyle(child));
    return [ring.backgroundColor !== 'rgba(0, 0, 0, 0)', text.textDecorationLine === 'line-through'];
  }));
  assert.deepEqual(await painted(), [[false, false], [false, false], [false, false]]);
  await click('.note-md-check .note-md-check > .note-md-box');
  await untilHere(() => check.asked() === 1);
  assert.deepEqual(sent, [['PATCH', '/tasks/7/check', { line: 2, checked: true, expect: '    - [ ] milk' }]]);
  assert.deepEqual(await painted(), [[false, false], [true, true], [false, false]], 'neither the item above nor the one below');
  await check.answer({ data: { description: '\n  - [ ] milk\n    - [x] milk\n      - [ ] milk' } });
});

test('note: every level stands below its parent and further in, and code stays inside the sheet (#3794)', async () => {
  const before = components.page.viewport();
  await components.page.setViewport({ width: 390, height: 844 });
  try {
    const long = 'word '.repeat(30);
    await open({ description: `- [ ] ${long}\n  - [ ] ${long}\n    1. ${long}\n       - ${long}\n         - deeper\n\n\`\`\`\n${'x'.repeat(200)}\n  ${MARKUP}\n\`\`\`` });
    const note = await components.page.$eval('.task-detail__note', (el) => {
      const edge = el.getBoundingClientRect();
      const lists = [...el.querySelectorAll('ul, ol')];
      const first = (/** @type {Element} */ list) => {
        const range = document.createRange();
        const li = /** @type {Element} */ (list.firstElementChild);
        range.selectNodeContents(li.querySelector(':scope > span:not(.note-md-box)') ?? /** @type {Node} */ (li.firstChild));
        return range.getBoundingClientRect();
      };
      const at = lists.map(first);
      return {
        depth: lists.length,
        below: at.slice(1).every((r, i) => r.top >= at[i].bottom - 1),
        inward: at.slice(1).every((r, i) => r.left >= at[i].left + 8),
        narrowest: Math.min(...at.map((r) => r.width)),
        overflow: Math.max(...[...el.querySelectorAll('*')].map((c) => c.getBoundingClientRect().right)) - edge.right,
        code: el.querySelector('pre code')?.textContent,
      };
    });
    assert.deepEqual([note.depth, note.below, note.inward], [4, true, true], JSON.stringify(note));
    assert.ok(note.narrowest > 150, `the deepest text keeps room to be read: ${note.narrowest}px`);
    assert.ok(note.overflow <= 0.5, `nothing sticks out on the right: ${note.overflow}px`);
    assert.equal(note.code, `${'x'.repeat(200)}\n  ${MARKUP}`, 'the code is text');
  } finally {
    await components.page.setViewport(before);
  }
});

// ── the steps ──────────────────────────────────────────────────────────

const STEPS = [{ id: 11, title: MARKUP, status: 'open' }, { id: 12, title: 'Forks', status: 'done' }];
const step = (/** @type {number} */ id) => `.detail-subtask[data-subtask-id="${id}"]`;
const steps = () => components.page.$$eval('.detail-subtask[data-subtask-id]', (els) => els.map((el) => [el.className, el.getAttribute('aria-pressed'), el.textContent, el.querySelector('.check-ring')?.classList.contains('check-ring--done')]));

test('steps: a tick stands at once and goes to the server; a refusal takes it back, a step that is gone goes', async () => {
  const status = components.hold('PATCH', `${API}/tasks/11/status`);
  await open({ subtasks: STEPS });
  assert.deepEqual(await steps(), [['detail-subtask', 'false', MARKUP, false], ['detail-subtask detail-subtask--done', 'true', 'Forks', true]]);
  assert.equal(await attr(step(11), 'aria-label'), await said('tasks.subtaskMarkDone', { title: MARKUP }));
  await components.page.$eval(step(11), (el) => { /** @type {any} */ (window).__row = el; /** @type {HTMLElement} */ (el).click(); });
  assert.deepEqual((await steps())[0], ['detail-subtask detail-subtask--done', 'true', MARKUP, true], 'before the answer');
  assert.equal(await components.page.$eval(step(11), (el) => /** @type {HTMLButtonElement} */ (el).disabled), true);
  assert.equal(await count(`${step(11)} svg.check-ring__check`), 1);
  await untilHere(() => status.asked() === 1);
  await status.answer({ data: {} });
  await until((sel) => !document.querySelector(sel).disabled, step(11));
  assert.deepEqual([sent, await changed()], [[['PATCH', '/tasks/11/status', { status: 'done' }]], 1]);
  assert.equal(await components.page.$eval(step(11), (el) => el === /** @type {any} */ (window).__row), true, 'the row keeps its place and its focus');

  await click(step(11));
  await untilHere(() => status.asked() === 1);
  assert.deepEqual([sent[1][2], (await steps())[0][1]], [{ status: 'open' }, 'false']);
  await status.answer({ error: 'x', code: 500 }, 500);
  await until((sel) => !document.querySelector(sel).disabled, step(11));
  assert.deepEqual([(await steps())[0][1], await toasts(), await changed()], ['true', [await said('common.errorGeneric')], 1]);

  await click(step(11));
  await untilHere(() => status.asked() === 1);
  await status.answer({ error: 'x', code: 404, reason: 'tasks_task_not_found' }, 404);
  await until((sel) => !document.querySelector(sel), step(11));
  assert.deepEqual([await components.page.evaluate(() => /** @type {any} */ (window).__task.subtasks.map((/** @type {any} */ s) => s.id)), await changed()], [[12], 2]);
});

const field = '.detail-subtask-compose__input';
test('steps: the button turns into a field, Enter adds one after another, Escape closes the field and not the sheet', async () => {
  const post = components.hold('POST', `${API}/tasks`);
  await open({ subtasks: STEPS });
  assert.deepEqual([await attr('.detail-subtask-compose', 'hidden'), await attr(field, 'aria-label'), await attr(field, 'maxlength'), await attr(field, 'enterkeyhint')], ['', await said('tasks.subtaskAddNamed', { title: MARKUP }), '500', 'done']);
  await click('.detail-subtask--add');
  assert.match(await focused() ?? '', /compose__input/);
  // Seen, not only `hidden`: a rule with `display` would beat the attribute (#1340).
  const seen = () => components.page.$$eval('.detail-subtask--add, .detail-subtask-compose', (els) => els.map((el) => /** @type {HTMLElement} */ (el).offsetParent !== null));
  assert.deepEqual(await seen(), [false, true], 'the field stands where the button stood');
  for (const [i, title] of ['Knives', 'Plates'].entries()) {
    await components.page.keyboard.type(` ${title} `);
    await components.page.keyboard.press('Enter');
    await untilHere(() => post.asked() === 1);
    assert.deepEqual([await attr('.detail-subtask-compose', 'aria-busy'), await components.page.$eval('.detail-subtask-compose__submit', (el) => /** @type {HTMLButtonElement} */ (el).disabled)], ['true', true]);
    await components.page.keyboard.press('Enter');
    assert.equal(post.asked(), 1, 'one Enter, one step');
    await post.answer({ data: { id: 20 + i, title, status: 'open' } });
    await until((n) => document.querySelectorAll('.detail-subtask[data-subtask-id]').length === n, 3 + i);
    await until((sel) => document.activeElement?.matches(sel) && document.querySelector(sel).value === '', field);
  }
  assert.deepEqual(sent.map((s) => s[2]), [{ title: 'Knives', parent_task_id: 7 }, { title: 'Plates', parent_task_id: 7 }]);
  assert.deepEqual(await components.page.$$eval('.detail-subtasks > *', (els) => els.map((el) => /** @type {HTMLElement} */ (el).dataset.subtaskId ?? el.tagName)), ['11', '12', '20', '21', 'BUTTON', 'FORM'], 'new steps stand before the button');
  await components.page.keyboard.press('Escape');
  assert.match(await focused() ?? '', /detail-subtask--add/);
  assert.deepEqual([await seen(), await sheetStands()], [[true, false], true]);
  components.stub('PATCH', `${API}/tasks/20/status`, { data: {} });
  await click(step(20));
  await until((sel) => document.querySelector(sel).getAttribute('aria-pressed') === 'true', step(20));
});

test('steps: a refused title stays in the field; an empty field closes on Enter and when it is left', async () => {
  components.stub('POST', `${API}/tasks`, { error: 'x', code: 500 }, 500);
  await open();
  await click('.detail-subtask--add');
  await components.page.keyboard.type('Knives');
  await components.page.keyboard.press('Enter');
  await until(() => !!document.querySelector('.toast') && !document.querySelector('.detail-subtask-compose[aria-busy]'));
  const formHidden = () => components.page.$eval('.detail-subtask-compose', (el) => /** @type {HTMLElement} */ (el).hidden);
  assert.deepEqual([await components.page.$eval(field, (el) => /** @type {HTMLInputElement} */ (el).value), await formHidden()], ['Knives', false]);
  await components.page.focus('.task-comment__input');
  assert.equal(await formHidden(), false, 'what was typed is not thrown away by a look elsewhere');
  await components.page.$eval(field, (el) => { /** @type {HTMLInputElement} */ (el).value = ''; /** @type {HTMLInputElement} */ (el).focus(); });
  await components.page.keyboard.press('Enter');
  assert.equal(await formHidden(), true);
  await click('.detail-subtask--add');
  await components.page.focus('.task-comment__input');
  assert.equal(await formHidden(), true);
  assert.match(await focused() ?? '', /task-comment__input/, 'the focus stays where it went');
});

test('steps: from the menu of the row the field stands open, with the focus', async () => {
  await open({}, { options: { composeSubtask: true } });
  await until((sel) => document.activeElement?.matches(sel), field);
});

// ── the conversation ───────────────────────────────────────────────────

/** @param {number} id @param {number} user_id @param {any} [more] */
const comment = (id, user_id, more = {}) => ({ id, task_id: 7, user_id, author_name: user_id === 2 ? 'Ada' : 'Leo Berg', comment: `note ${id}`, created_at: '2020-03-04T10:00:00Z', ...more });
const PEOPLE = { users: [ME, LEO, LEA] };
const area = '.task-comments__form textarea';
const menuOf = (/** @type {number} */ id) => `#task-comment-menu-${id}`;

test('conversation: authors, times, mentions; the own one can be changed, a foreign one only by an admin removed', async () => {
  const list = [comment(1, 2, { comment: `Hi @Leo Berg and @Ada ${MARKUP}`, author_name: null }), comment(2, 3, { updated_at: '2020-03-05T10:00:00Z' })];
  await open({}, { comments: list, options: PEOPLE });
  assert.deepEqual(await components.page.$eval('.task-comment__text', (el) => [el.textContent, [...el.children].map((c) => [c.className, c.textContent])]),
    [`Hi @Leo Berg and @Ada ${MARKUP}`, [['task-comment__mention', '@Leo Berg'], ['task-comment__mention task-comment__mention--me', '@Ada']]]);
  const [mine, theirs] = await components.page.$$eval('.task-comment', (els) => els.map((el) => [el.querySelector('.task-comment__author')?.textContent, el.querySelector('.task-comment__when')?.textContent, el.querySelectorAll('button:not([role])').length]));
  assert.equal(mine[0], await said('tasks.commentUnknownAuthor'));
  assert.match(String(mine[1]), /11:00/);
  assert.deepEqual([mine[2], theirs[0], theirs[2]], [2, 'Leo Berg', 0]);
  assert.match(String(theirs[1]), new RegExp((await said('tasks.commentEditedAt', { date: '', time: '' })).trim().split(/\s/)[0]));
  assert.equal(await attr(`[popovertarget="${menuOf(1).slice(1)}"]`, 'aria-label'), await said('common.moreActionsNamed', { name: `${mine[0]}, ${mine[1]}` }));
  await open({}, { comments: list, options: { ...PEOPLE, isAdmin: true } });
  assert.deepEqual(await components.page.$$eval('.task-comment', (els) => els.map((el) => [!!el.querySelector('svg[data-lucide="pencil"], .lucide-pencil'), !!el.querySelector('[data-action="delete-comment"]')])), [[true, true], [false, true]]);
  assert.equal(await count('.task-comments i[data-lucide]'), 0);
});

test('conversation: removing one goes by keyboard through the menu, hides it at once and has a way back', async () => {
  components.stub('DELETE', `${COMMENTS}/1`, {});
  await open({}, { comments: [comment(1, 2), comment(2, 2)], options: PEOPLE });
  const visible = () => components.page.$$eval('.task-comment', (els) => els.filter((el) => /** @type {HTMLElement} */ (el).offsetParent !== null).map((el) => el.querySelector('.task-comment__text')?.textContent));
  const remove = async () => {
    await components.page.focus(`[popovertarget="${menuOf(1).slice(1)}"]`);
    await components.page.keyboard.press('Enter');
    await until((sel) => document.querySelector(sel).matches(':popover-open') && document.querySelector(sel).contains(document.activeElement), menuOf(1));
    await components.page.keyboard.press('Enter');
    await until(() => !!document.querySelector('.toast__undo'));
  };
  await remove();
  assert.deepEqual([await visible(), await toasts(), sent, await sheetStands()], [['note 2'], [await said('tasks.commentDeletedToast')], [], true], 'nothing is sent while the way back stands');
  await click('.toast__undo');
  assert.deepEqual([await visible(), sent], [['note 1', 'note 2'], []]);
  await remove();
  components.stub('GET', COMMENTS, { data: [comment(2, 2)] });
  await expireToast();
  await until(() => document.querySelectorAll('.task-comment').length === 1);
  assert.deepEqual(sent, [['DELETE', '/tasks/7/comments/1', null]]);
});

test('conversation: a refused removal brings the comment back and says so', async () => {
  components.stub('DELETE', `${COMMENTS}/1`, { error: 'x', code: 500 }, 500);
  await open({}, { comments: [comment(1, 2)], options: PEOPLE });
  await click(`${menuOf(1)} [data-action="delete-comment"]`);
  await expireToast();
  await until(() => !!document.querySelector('.toast--danger') && !(/** @type {HTMLElement} */ (document.querySelector('.task-comment'))).hidden);
  assert.deepEqual(await toasts(), [await said('common.errorGeneric')]);
});

test('conversation: changing one happens in its place; Cancel brings it back whole, saving sends the new text', async () => {
  const patch = components.hold('PATCH', `${COMMENTS}/1`);
  await open({}, { comments: [comment(1, 2, { comment: MARKUP })], options: PEOPLE });
  const pencil = '.task-comment__actions > button:not([popovertarget])';
  assert.deepEqual([await attr(pencil, 'aria-label'), await attr(pencil, 'title')], Array(2).fill(await said('tasks.commentEdit')));
  await click(pencil);
  assert.deepEqual(await components.page.$eval('.task-comment__edit textarea', (el) => { const a = /** @type {HTMLTextAreaElement} */ (el); return [a.value, a.rows, a.maxLength, a === document.activeElement]; }), [MARKUP, 3, 5000, true]);
  await click('.task-comment__edit .btn--secondary');
  assert.deepEqual([await texts('.task-comment__text'), await count('.task-comment__edit'), await count('.task-comment i[data-lucide]')], [[MARKUP], 0, 0]);
  await click(pencil);
  await components.page.keyboard.press('End');
  await components.page.keyboard.type('!');
  await click('.task-comment__edit [type="submit"]');
  await untilHere(() => patch.asked() === 1);
  assert.equal(await components.page.$eval('.task-comment__edit [type="submit"]', (el) => /** @type {HTMLButtonElement} */ (el).disabled), true);
  assert.deepEqual(sent, [['PATCH', '/tasks/7/comments/1', { comment: `${MARKUP}!` }]]);
  components.stub('GET', COMMENTS, { data: [comment(1, 2, { comment: 'new' })] });
  await patch.answer({ data: {} });
  await until(() => document.querySelector('.task-comment__text')?.textContent === 'new');
  await click(`${menuOf(1)} [data-action="delete-comment"]`);
  assert.equal(await components.page.$eval('.task-comment', (el) => /** @type {HTMLElement} */ (el).hidden), true, 'the redrawn row still acts');
  await click('.toast__undo');
});

test('conversation: an emptied change is not sent, a refused one keeps the field', async () => {
  await open({}, { comments: [comment(1, 2)], options: PEOPLE });
  await click('.task-comment__actions > button:not([popovertarget])');
  await components.page.$eval('.task-comment__edit textarea', (el) => { /** @type {HTMLTextAreaElement} */ (el).value = '  '; });
  await click('.task-comment__edit [type="submit"]');
  assert.deepEqual(sent, []);
  components.stub('PATCH', `${COMMENTS}/1`, { error: 'x', code: 500 }, 500);
  await components.page.$eval('.task-comment__edit textarea', (el) => { /** @type {HTMLTextAreaElement} */ (el).value = 'kept'; });
  await click('.task-comment__edit [type="submit"]');
  await until(() => !!document.querySelector('.toast--danger'));
  assert.deepEqual(await components.page.$eval('.task-comment__edit', (el) => [el.querySelector('textarea')?.value, /** @type {HTMLButtonElement} */ (el.querySelector('[type="submit"]')).disabled]), ['kept', false]);
  assert.deepEqual(sent, [['PATCH', '/tasks/7/comments/1', { comment: 'kept' }]], 'the emptied one never went');
});

test('conversation: writing one sends it once, empties the field and shows it; a refusal keeps the text', async () => {
  const post = components.hold('POST', COMMENTS);
  await open({}, { options: PEOPLE });
  assert.deepEqual(await texts('.task-comments__status'), [await said('tasks.commentsEmpty')]);
  assert.deepEqual([await attr(area, 'rows'), await attr(area, 'maxlength'), await attr(area, 'aria-label'), await attr('.task-comments__send', 'aria-label'), await attr('.task-comments__send', 'title')],
    ['1', '5000', await said('tasks.commentsLabel'), await said('tasks.commentSubmit'), await said('tasks.commentSubmit')]);
  await components.page.focus(area);
  const send = async (/** @type {'Control' | 'Meta'} */ key) => { await components.page.keyboard.down(key); await components.page.keyboard.press('Enter'); await components.page.keyboard.press('Enter'); await components.page.keyboard.up(key); };
  await send('Control');
  assert.deepEqual(sent, [], 'nothing to say');
  await components.page.keyboard.type(' one');
  await components.page.keyboard.press('Enter');
  await components.page.keyboard.type('two ');
  await send('Meta');
  await untilHere(() => post.asked() === 1);
  await post.answer({ error: 'x', code: 500 }, 500);
  await until((sel) => !!document.querySelector('.toast--danger') && !document.querySelector(sel).disabled, '.task-comments__send');
  assert.deepEqual([await components.page.$eval(area, (el) => /** @type {HTMLTextAreaElement} */ (el).value), sent], [' one\ntwo ', [['POST', '/tasks/7/comments', { comment: 'one\ntwo' }]]]);
  await components.page.focus(area);
  await send('Control');
  await untilHere(() => post.asked() === 1);
  components.stub('GET', COMMENTS, { data: [comment(1, 2)] });
  await post.answer({ data: {} });
  await until(() => document.querySelectorAll('.task-comment').length === 1);
  assert.equal(await components.page.$eval(area, (el) => /** @type {HTMLTextAreaElement} */ (el).value), '');
  await components.page.type(area, 'three');
  await click('.task-comments__send');
  await untilHere(() => post.asked() === 1);
  assert.deepEqual(sent.at(-1), ['POST', '/tasks/7/comments', { comment: 'three' }], 'the arrow sends as well');
  await post.answer({ data: {} });
});

test('conversation: what cannot be loaded says so and leaves the field', async () => {
  await open({}, { comments: null });
  assert.deepEqual(await texts('.task-comments__list > *'), [await said('tasks.commentsLoadError')]);
  assert.ok(await count(area));
});

test('mentions: an @ offers the people, arrows choose, Enter takes one, and the sheet keeps Escape out', async () => {
  await open({}, { options: PEOPLE });
  const offered = () => components.page.$$eval('.task-comment__suggest [role="option"]', (els) => els.map((el) => [el.textContent, el.getAttribute('aria-selected'), el.classList.contains('is-active')]));
  await components.page.focus(area);
  await components.page.keyboard.type('mail a@l');
  assert.deepEqual(await offered(), [], 'an address is no mention');
  await components.page.keyboard.type(' @l');
  assert.deepEqual(await offered(), [['Leo Berg', 'true', true], ['Lea', 'false', false]]);
  assert.deepEqual(await components.page.$eval('.task-comment__suggest', (el) => [el.getAttribute('role'), el.parentElement?.className]), ['listbox', 'task-comments__field']);
  const down = (/** @type {'ArrowDown' | 'ArrowUp'} */ key) => components.page.keyboard.press(key);
  await down('ArrowDown');
  assert.deepEqual(await offered(), [['Leo Berg', 'false', false], ['Lea', 'true', true]]);
  await down('ArrowDown');
  assert.equal((await offered())[0][2], true, 'round and round');
  await down('ArrowUp');
  assert.equal((await offered())[1][2], true, 'and back round');
  await down('ArrowUp');
  // Taken with the arrow still down: its release reads the caret again and must not reopen the list.
  await components.page.keyboard.down('ArrowDown');
  await components.page.keyboard.press('Enter');
  await components.page.keyboard.up('ArrowDown');
  const value = () => components.page.$eval(area, (el) => { const a = /** @type {HTMLTextAreaElement} */ (el); return [a.value, a.selectionStart]; });
  const [text, caret] = await value();
  assert.deepEqual([String(text).trimEnd(), caret, await count('.task-comment__suggest')], ['mail a@l @Lea', String(text).length, 0]);
  await components.page.keyboard.type('@leo');
  await components.page.keyboard.press('Escape');
  assert.deepEqual([await count('.task-comment__suggest'), await sheetStands()], [0, true]);
  await components.page.keyboard.type(' ');
  await components.page.keyboard.press('Backspace');
  assert.equal(await count('.task-comment__suggest'), 1);
  await components.page.keyboard.press('Home');
  assert.equal(await count('.task-comment__suggest'), 0, 'the caret went elsewhere');
  await components.page.keyboard.press('End');
  assert.equal(await count('.task-comment__suggest'), 1);
  const option = /** @type {import('puppeteer').ElementHandle<Element>} */ (await components.page.$('.task-comment__suggest [role="option"]'));
  await option.click();
  assert.match(String((await value())[0]), /@Leo Berg/);
  assert.match(await focused() ?? '', /task-comment__input/);
  await components.page.keyboard.type('@l');
  await components.page.focus('.modal-panel__close');
  await until(() => !document.querySelector('.task-comment__suggest'));
});

// ── who may only read ──────────────────────────────────────────────────

test('locked by somebody else (#830): the steps can be ticked, none can be added', async () => {
  await open({ subtasks: STEPS, locked: 1, created_by: 9 }, { options: PEOPLE });
  assert.deepEqual([await count('.detail-subtasks > button'), await count('.detail-subtask--add'), await count('#task-detail-archive')], [2, 0, 0]);
  await open({ subtasks: STEPS, locked: 1, created_by: 2 }, { options: PEOPLE });
  assert.equal(await count('.detail-subtask--add'), 1);
});

test('read only: steps and ticks are signs with their state, and nothing invites to write', async () => {
  await open({ subtasks: STEPS, description: '- [x] milk' }, { comments: [comment(1, 2)], options: PEOPLE, permissions: READ_ONLY });
  assert.deepEqual(await components.page.$$eval('.detail-subtasks > *', (els) => els.map((el) => [el.tagName, el.className, el.getAttribute('role'), el.getAttribute('aria-label')])), [
    ['SPAN', 'detail-subtask detail-subtask--static', 'img', `${MARKUP}: ${await said('tasks.statusOpen')}`],
    ['SPAN', 'detail-subtask detail-subtask--done detail-subtask--static', 'img', `Forks: ${await said('tasks.statusDone')}`]]);
  assert.deepEqual([await count('.task-comments form'), await count('.task-comment button'), await count('.task-detail__note button'), await count('.modal-panel__footer button')], [0, 0, 0, 0]);
});

// ── the footer ─────────────────────────────────────────────────────────

const MORE = '#task-detail-more';
const entries = (/** @type {string} */ panel) => components.page.$$eval(`${panel} [role="menuitem"]`, (els) => els.map((el) => [el.textContent, el.className.includes('--danger'), el.querySelector('svg.icon-md') !== null]));

test('footer: one menu carries the rare actions, by name, and each entry presses the real button', async () => {
  const status = components.hold('PATCH', `${API}/tasks/7/status`);
  await open({ due_date: '2020-03-04' }, { options: PEOPLE });
  assert.deepEqual(await components.page.$eval(MORE, (el) => [el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('aria-haspopup'), el.getAttribute('aria-expanded'), el.getAttribute('popovertarget'), el.nextElementSibling?.id]),
    [await said('common.moreActionsNamed', { name: MARKUP }), await said('common.moreActionsNamed', { name: MARKUP }), 'menu', 'false', 'task-detail-more-7', 'task-detail-more-7']);
  const words = [];
  for (const key of ['tasks.doneByMenuItem', 'tasks.detailStart', 'tasks.clearDue', 'tasks.saveAsTemplate', 'tasks.archiveButton', 'common.delete']) words.push(await said(key));
  assert.deepEqual(await entries('#task-detail-more-7'), words.map((word, i) => [word, i === 5, true]));
  assert.deepEqual(await components.page.$$eval('.modal-panel__footer .btn', (els) => els.filter((el) => /** @type {HTMLElement} */ (el).offsetParent !== null).map((el) => el.id)), ['task-detail-finish', 'task-detail-more'], 'what the menu carries stands nowhere else');
  await components.page.focus(MORE);
  await components.page.keyboard.press('Enter');
  await until(() => document.querySelector('#task-detail-more-7')?.matches(':popover-open'));
  await until((sel) => document.querySelector(sel).getAttribute('aria-expanded') === 'true', MORE);
  await click('#task-detail-more-7 [role="menuitem"]:nth-child(2)');
  await untilHere(() => status.asked() === 1);
  assert.deepEqual([sent, await components.page.$eval('#task-detail-more-7', (el) => el.matches(':popover-open'))], [[['PATCH', '/tasks/7/status', { status: 'in_progress' }]], false]);
  assert.deepEqual(await components.page.$$eval('#task-detail-finish, #task-detail-done-by', (els) => els.map((el) => /** @type {HTMLButtonElement} */ (el).disabled)), [true, true], 'one way at a time');
  await status.answer({ data: {} });
  await until(() => !document.querySelector('.modal-overlay'));
  assert.equal(await changed(), 1);
});

test('footer: "Done by" opens the people over the menu button, and a person finishes the task', async () => {
  components.stub('PATCH', `${API}/tasks/7/status`, { data: { id: 7 } });
  await open({}, { options: PEOPLE });
  await click(MORE);
  await click('#task-detail-more-7 [role="menuitem"]');
  await until(() => document.querySelector('#task-detail-doer-7')?.matches(':popover-open'));
  assert.equal(await attr('#task-detail-done-by', 'aria-label'), await said('tasks.doneByPick', { title: MARKUP }));
  assert.deepEqual(await entries('#task-detail-doer-7'), ['Ada', 'Leo Berg', 'Lea'].map((name) => [name, false, true]));
  assert.equal(await components.page.evaluate(() => {
    const people = /** @type {HTMLElement} */ (document.querySelector('#task-detail-doer-7')).getBoundingClientRect();
    const more = /** @type {HTMLElement} */ (document.querySelector('#task-detail-more')).getBoundingClientRect();
    return people.bottom <= more.top + 1 && people.left < more.right && people.right > more.left;
  }), true, 'not in the corner of the window');
  await click('#task-detail-doer-7 [data-id="3"]');
  await until(() => !document.querySelector('.modal-overlay'));
  assert.deepEqual([sent, await toasts(), await changed()], [[['PATCH', '/tasks/7/status', { status: 'done', done_by_user_id: 3 }]], [await said('tasks.doneByToast', { name: 'Leo Berg' })], 1]);
});

test('footer on a wall tablet: one button with its word names who did it, on a phone width too (#3353)', async () => {
  const before = components.page.viewport();
  for (const width of [1180, 390]) {
    await components.page.setViewport({ width, height: 820 });
    sent.length = 0;
    components.stub('PATCH', `${API}/tasks/7/status`, { data: { id: 7 } });
    await open({}, { options: { displayPeople: [LEO] }, permissions: READ_ONLY });
    const button = '#task-detail-done-by';
    assert.deepEqual(await components.page.$$eval('.modal-panel__footer .btn', (els) => els.map((el) => [el.id, /** @type {HTMLElement} */ (el).innerText.trim(), el.getAttribute('aria-label')])),
      [['task-detail-done-by', await said('tasks.doneByMenuItem'), null]], `${width}px: the word is visible and is the name`);
    // A real pointer, so the sheet has to have arrived first.
    await until(() => document.getAnimations().every((a) => a.playState !== 'running'));
    await until((sel) => { const box = document.querySelector(sel).getBoundingClientRect(); return box.height > 0 && box.bottom <= innerHeight; }, button);
    await components.page.click(button);
    await until(() => document.querySelector('#task-detail-doer-7')?.matches(':popover-open'));
    assert.deepEqual(await entries('#task-detail-doer-7'), [['Leo Berg', false, true]]);
    await click('#task-detail-doer-7 [data-id="3"]');
    await until(() => !document.querySelector('.modal-overlay'));
    assert.deepEqual([sent, await changed()], [[['PATCH', '/tasks/7/status', { status: 'done', done_by_user_id: 3 }]], 1]);
  }
  await components.page.setViewport(before);
});

test('footer: putting away and removing leave the view; removing has a way back for the row', async () => {
  components.stub('PATCH', `${API}/tasks/7/archive`, { data: {} });
  await open();
  await click('#task-detail-archive');
  await until(() => !document.querySelector('.modal-overlay'));
  assert.deepEqual([sent, await toasts(), await changed()], [[['PATCH', '/tasks/7/archive', { archived: true }]], [await said('tasks.archivedToast')], 1]);
  sent.length = 0;
  components.stub('DELETE', `${API}/tasks/7`, {});
  const shown = () => components.page.$$eval('div[data-task-id="7"], .cockpit, .other', (els) => els.map((el) => /** @type {HTMLElement} */ (el).offsetParent !== null));
  for (const back of [true, false]) {
    await open();
    await click('#task-detail-delete');
    await until(() => !!document.querySelector('.toast__undo') && !document.querySelector('.modal-overlay'));
    assert.deepEqual([await shown(), sent, await toasts()], [[false, false, true], [], [await said('tasks.deletedToast')]]);
    if (back) { await click('.toast__undo'); assert.deepEqual(await shown(), [true, true, true]); } else await expireToast();
  }
  await until(() => /** @type {any} */ (window).__changed === 1);
  assert.deepEqual(sent, [['DELETE', '/tasks/7', null]]);
});

test('footer: a refused write keeps the view and gives its buttons back', async () => {
  components.stub('PATCH', `${API}/tasks/7/status`, { error: 'x', code: 500 }, 500);
  await open({}, { options: PEOPLE });
  await click('#task-detail-finish');
  await until(() => !!document.querySelector('.toast--danger') && !(/** @type {HTMLButtonElement} */ (document.querySelector('#task-detail-start'))).disabled);
  assert.deepEqual([await sheetStands(), await changed(), await components.page.$eval('#task-detail-finish', (el) => /** @type {HTMLButtonElement} */ (el).disabled)], [true, 0, false]);
});

test('footer: the due date goes and comes back', async () => {
  components.stub('PUT', `${API}/tasks/7`, { data: { reminders_removed_others: 0 } });
  await open({ due_date: '2020-03-04', due_time: '18:00' });
  await click('#task-detail-clear-due');
  await until(() => !document.querySelector('.modal-overlay') && !!document.querySelector('.toast__undo'));
  assert.deepEqual([sent.map((s) => s[2]), await toasts()], [[{ due_date: null, due_time: null }], [await said('tasks.dueCleared')]]);
  await click('.toast__undo');
  await until(() => /** @type {any} */ (window).__changed === 2);
  assert.deepEqual(sent[1][2], { due_date: '2020-03-04', due_time: '18:00' });
});
