/**
 * Module: Task tap link on the page (#1712)
 * Purpose: what `/tasks?tap=<id>` asks before it writes, and the link row of the read
 *          view, in the drawn tasks page (test/tasks-harness.js). Split from
 *          test-task-tap-link.js, which needs a real database.
 * Run: npm run test:task-tap-link
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withTasks, taskRow, settle } from './tasks-harness.js';
import { installGlobals } from './overview-harness/stage.js';

/** @param {{ querySelector(sel: string): any }} root @param {string} selector */
function one(root, selector) {
  const el = root.querySelector(selector);
  assert.ok(el, `not found: ${selector}`);
  return el;
}

/** An error as api.js throws it. @param {number} status @param {string} [reason] */
const failure = (status, reason) => Object.assign(new Error('x'), { status, data: { reason } });

/**
 * Opens the page on a tap link; `confirm` answers the question (true runs its onConfirm).
 * @param {Record<string, unknown>} options @param {boolean} confirm
 * @param {(page: any, question: any) => void | Promise<void>} fn
 */
async function onTapLink({ link = {}, row = {}, ...options }, confirm, fn) {
  const task = taskRow(/** @type {Record<string, unknown>} */ (row));
  /** @type {{ title?: string, opts?: any }} */
  const question = {};
  const restore = installGlobals({
    __confirmModal: async (/** @type {string} */ title, /** @type {any} */ opts) => {
      Object.assign(question, { title, opts });
      if (confirm) await opts.onConfirm?.();
      return confirm;
    },
  });
  try {
    await withTasks({
      search: '?tap=3', tasks: [task], users: [{ id: 1, display_name: 'Ada' }],
      ...options,
      answers: { '/tasks/tap/3': { data: { task_id: 7, state: 'open', done_today: false, .../** @type {object} */ (link) } }, '/tasks/7': { data: task }, .../** @type {object} */ (options.answers ?? {}) },
    }, async (page) => {
      await page.quiet();
      await fn(page, question);
    });
  } finally {
    restore();
  }
}
const TICK = 'PATCH /tasks/7/status';

test('tap link: it asks first, and declining writes nothing', async () => {
  await onTapLink({}, false, (page, question) => {
    assert.equal(question.title, 'Muell rausbringen');
    assert.match(question.opts.detail, /tasks\.tapAsYou/);
    assert.ok(!page.asked.includes(TICK));
  });
});

test('tap link: confirming ticks the open occurrence off as the signed-in person, once', async () => {
  /** @type {unknown[]} */
  const bodies = [];
  const write = (/** @type {string} */ _m, /** @type {string} */ _p, /** @type {unknown} */ body) => { bodies.push(body); return { data: {} }; };
  await onTapLink({ write }, true, (page) => {
    assert.equal(page.asked.filter((/** @type {string} */ x) => x === TICK).length, 1);
    assert.deepEqual(bodies, [{ status: 'done', done_by_user_id: 1 }]);
  });
});

test('tap link: nothing open and view only offer to open the task, never to tick it off', async () => {
  for (const options of [{ link: { state: 'done' } }, { link: { state: 'archived' } }, { access: 'read' }]) {
    await onTapLink(options, false, (page, question) => {
      assert.equal(question.opts.confirmLabel, 'tasks.tapOpenTask', JSON.stringify(options));
      assert.equal(question.opts.onConfirm, undefined);
      assert.ok(!page.asked.includes(TICK));
    });
  }
});

test('tap link: a routine is waiting, never overdue', async () => {
  const due_date = '2020-01-01';
  await onTapLink({ row: { is_recurring: 1, is_routine: 1, due_date } }, false, (_page, question) => {
    assert.match(question.opts.detail, /tasks\.routineWaiting/);
  });
  await onTapLink({ row: { due_date } }, false, (_page, question) => {
    assert.doesNotMatch(question.opts.detail, /tasks\.routineWaiting/);
  });
});

test('tap link: an unknown task says so, and asks nothing', async () => {
  await onTapLink({ answers: { '/tasks/tap/3': () => { throw failure(404, 'tasks_task_not_found'); } } }, true, (page, question) => {
    assert.equal(question.title, undefined);
    assert.deepEqual(page.toasts.map((/** @type {any[]} */ x) => x[0]), ['tasks.tapNotFound']);
  });
});

test('tap link in the read view: fetched on demand, a refusal leaves the button', async () => {
  const { tapLinkNode } = await import('../public/components/task-detail/tap-link.ts');
  let refuse = true;
  const url = 'http://localhost/tasks?tap=3';
  await withTasks({ answers: { '/tasks/7/tap-link': () => { if (refuse) throw failure(500); return { data: { url, qr: 'data:image/svg+xml;base64,AA' } }; } } }, async (page) => {
    const node = tapLinkNode({ id: 7 });
    page.container.appendChild(/** @type {any} */ (node));
    const asked = () => page.asked.filter((x) => x.startsWith('/tasks/7/tap-link')).length;
    assert.equal(asked(), 0, 'nothing is fetched before somebody asks');
    const show = one(/** @type {any} */ (node), '.detail-tap-link__show');
    show.click();
    await settle(20);
    assert.equal(show.disabled, false);
    assert.equal(page.toasts.length, 1);
    refuse = false;
    const { serializeForm } = await import('../public/components/modal/dirty.ts');
    const typed = serializeForm(/** @type {any} */ (page.container));
    show.click();
    await settle(20);
    assert.equal(asked(), 2);
    assert.equal(serializeForm(/** @type {any} */ (page.container)), typed, 'the link field is not an entry: closing the task must not ask "Discard changes?"');
    assert.equal(one(/** @type {any} */ (node), '.detail-tap-link__url').value, url);
    assert.equal(one(/** @type {any} */ (node), '.detail-tap-link__qr').getAttribute('src'), 'data:image/svg+xml;base64,AA');
  });
});
