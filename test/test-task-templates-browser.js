/**
 * Module: task templates in the app (#1278) - browser probe
 * Purpose: the three ways a person reaches a template: "Save as template" in the menu of a
 *          task, "New from template" in the dialog the add button opens, and renaming and
 *          deleting in that picker, which says what to do while it is empty.
 * Run: npm run test:task-templates-browser (hangs in test:document-guards)
 */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness, openPage, gotoRoute } from './document-guards-harness.js';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {import('puppeteer').Page} */
let page;
/** What a test answers in place of the server; answers true if it did. @type {((request: import('puppeteer').HTTPRequest) => boolean) | null} */
let intercept = null;

before(async () => {
  harness = await startHarness();
  page = await openPage(harness, { device: 'mobile', locale: 'en', requestInterceptor: (request) => intercept?.(request) ?? false });
});

after(async () => {
  await harness?.close();
});

/** @param {string} method @param {string} path @param {object} [body] @returns {Promise<any>} */
const api = (method, path, body) => page.evaluate(async (/** @type {string} */ m, /** @type {string} */ p, /** @type {object | undefined} */ b) => {
  const csrf = document.cookie.split('; ').find((/** @type {string} */ c) => c.startsWith('csrf-token='))?.split('=')[1] ?? '';
  const res = await fetch(`/api/v1${p}`, {
    method: m,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    body: b ? JSON.stringify(b) : undefined,
  });
  return res.status === 204 ? null : (await res.json()).data;
}, method, path, body);

/** Clicks what a person can see, once it is there and no dialog animation is in the way. */
async function press(/** @type {string} */ selector) {
  await page.waitForSelector(selector, { visible: true, timeout: 10000 });
  await page.locator(selector).click();
}

async function openPicker() {
  await press('#fab-new-task');
  await press('#task-form [data-action="from-template"]');
  await page.waitForSelector('.task-templates', { visible: true, timeout: 10000 });
}

const rows = () => page.$$eval('.task-templates [data-template-id] .task-templates__name', (els) => els.map((el) => el.textContent.trim()));

test('the picker without templates says how to make one', async () => {
  await gotoRoute(page, '/tasks');
  await openPicker();

  const empty = await page.$eval('.task-templates .empty-state', (el) => el.textContent);
  assert.match(empty, /No templates yet/);
  assert.match(empty, /Save as template/);
});

test('a task is saved from its menu, and the picker makes a new one from it', async () => {
  const source = await api('POST', '/tasks', { title: 'Pack for the lake' });
  for (const title of ['Towels', 'Sunscreen']) await api('POST', '/tasks', { title, parent_task_id: source.id });

  await gotoRoute(page, `/tasks?open=${source.id}`);
  await press('#task-detail-more');
  await press('#task-detail-more-' + source.id + ' ::-p-text(Save as template)');
  await page.waitForSelector('#prompt-modal-input', { visible: true });
  assert.equal(await page.$eval('#prompt-modal-input', (el) => /** @type {HTMLInputElement} */ (el).value), 'Pack for the lake');
  await page.locator('#prompt-modal-input').fill('Lake day');
  await press('#prompt-modal-ok');
  await page.waitForSelector('::-p-text(Template saved.)');

  await gotoRoute(page, '/tasks');
  await openPicker();
  assert.deepEqual(await rows(), ['Lake day']);
  await press('.task-templates [data-template="use"]');

  // Its row is shown like any other new task's.
  await page.waitForSelector('#task-list ::-p-text(Pack for the lake)', { visible: true });
  await page.waitForSelector('.task-templates', { hidden: true });
  const made = (await api('GET', '/tasks')).filter((/** @type {any} */ t) => t.title === 'Pack for the lake' && t.id !== source.id);
  assert.equal(made.length, 1);
  assert.deepEqual(made[0].subtasks.map((/** @type {any} */ s) => [s.title, s.status]), [['Towels', 'open'], ['Sunscreen', 'open']]);
});

test('a template is renamed and deleted in the picker, and the delete is asked about first', async () => {
  await gotoRoute(page, '/tasks');
  await openPicker();

  await press('.task-templates [data-template="rename"]');
  await page.locator('.task-templates input[name="name"]').fill('Beach day');
  await press('.task-templates [data-template="save-name"]');
  await page.waitForSelector('.task-templates__name ::-p-text(Beach day), .task-templates__name::-p-text(Beach day)');
  assert.equal((await api('GET', '/tasks/templates'))[0].name, 'Beach day');

  await press('.task-templates [data-template="delete"]');
  await page.waitForSelector('.task-templates [data-template="confirm-delete"]', { visible: true });
  assert.equal((await api('GET', '/tasks/templates')).length, 1);
  await press('.task-templates [data-template="confirm-delete"]');
  await page.waitForSelector('.task-templates .empty-state', { visible: true });
  assert.deepEqual(await api('GET', '/tasks/templates'), []);
});

/** @param {import('puppeteer').HTTPRequest} request @param {number} status @param {unknown} body */
const answer = (request, status, body) => {
  request.respond({ status, contentType: 'application/json', body: JSON.stringify(body) });
  return true;
};

/** A task with a template of the same name, saved over the API. @param {string} name @returns {Promise<any>} */
async function template(name) {
  const task = await api('POST', '/tasks', { title: name });
  return api('POST', '/tasks/templates', { task_id: task.id, name });
}

async function withoutTemplates() {
  for (const t of await api('GET', '/tasks/templates')) await api('DELETE', `/tasks/templates/${t.id}`);
}

/** The control of the picker that has the focus, as "row name: control", or the tag name. */
const focused = () => page.evaluate(() => {
  const el = /** @type {HTMLElement} */ (document.activeElement);
  const row = el.closest('.task-templates [data-template-id]');
  if (!row) return el.getAttribute('data-action') ?? el.tagName;
  return `${row.querySelector('.task-templates__name')?.textContent?.trim()}: ${el.getAttribute('data-template')}`;
});

/** @param {number} row @param {string} control */
const button = (row, control) => `.task-templates [data-template-id="${row}"] [data-template="${control}"]`;

test('the question for the name of a new template stops at the length the server takes', async () => {
  const source = await api('POST', '/tasks', { title: 'x'.repeat(200) });
  await gotoRoute(page, `/tasks?open=${source.id}`);
  await press('#task-detail-more');
  await press('#task-detail-more-' + source.id + ' ::-p-text(Save as template)');
  await page.waitForSelector('#prompt-modal-input', { visible: true });

  assert.equal(await page.$eval('#prompt-modal-input', (el) => el.getAttribute('maxlength')), '200');
  await press('#prompt-modal-cancel');
  await page.waitForSelector('#prompt-modal-input', { hidden: true });
});

test('a name of spaces only is reported at the field', async () => {
  await withoutTemplates();
  const made = await template('Kept');
  await gotoRoute(page, '/tasks');
  await openPicker();
  await press(button(made.id, 'rename'));
  await page.locator('.task-templates input[name="name"]').fill('   ');

  await press(button(made.id, 'save-name'));

  await page.waitForSelector('.task-templates input[name="name"][aria-invalid="true"]', { timeout: 3000 });
  assert.equal((await api('GET', '/tasks/templates'))[0].name, 'Kept');
});

test('cancel, rename and delete leave the focus on the row, or on the next one', async () => {
  await withoutTemplates();
  const [alpha, bravo, charlie] = [await template('Alpha'), await template('Bravo'), await template('Charlie')];
  await gotoRoute(page, '/tasks');
  await openPicker();

  for (const control of ['rename', 'delete']) {
    await press(button(bravo.id, control));
    await press(`.task-templates [data-template-id="${bravo.id}"] .btn--secondary`);
    await page.waitForSelector(button(bravo.id, control));
    assert.equal(await focused(), `Bravo: ${control}`);
  }

  await press(button(alpha.id, 'rename'));
  await page.locator('.task-templates input[name="name"]').fill('Delta');
  await press(button(alpha.id, 'save-name'));
  await page.waitForSelector('.task-templates__name ::-p-text(Delta), .task-templates__name::-p-text(Delta)');
  assert.equal(await focused(), 'Delta: rename');

  const remove = async (/** @type {number} */ id) => {
    await press(button(id, 'delete'));
    await press(button(id, 'confirm-delete'));
    await page.waitForSelector(`.task-templates [data-template-id="${id}"]`, { hidden: true });
  };
  await remove(bravo.id);
  assert.equal(await focused(), 'Charlie: use');
  await remove(alpha.id);
  assert.equal(await focused(), 'Charlie: use');
  await remove(charlie.id);
  assert.equal(await focused(), 'close-modal');
});

test('with "assignees only" as the default the picker says who will see the task', async () => {
  await withoutTemplates();
  await template('Seen');
  const hint = /only you can see this entry/i;
  const pickerText = async () => {
    await gotoRoute(page, '/dashboard');
    await gotoRoute(page, '/tasks');
    await openPicker();
    await page.waitForSelector('.task-templates__name', { visible: true });
    return page.$eval('.task-templates', (el) => el.textContent);
  };

  assert.doesNotMatch(await pickerText(), hint);
  await api('PUT', '/preferences', { tasks_default_visibility: 'assignees' });
  assert.match(await pickerText(), hint);
  await api('PUT', '/preferences', { tasks_default_visibility: 'all' });
});

/** Uses the one template and answers the body the app sent. @param {{ id: number }} made @param {object[]} lists */
async function useWithLists(made, lists) {
  /** @type {any} */
  let sent;
  intercept = (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === '/api/v1/tasks/sync-targets') return answer(request, 200, { data: { caldav: lists } });
    if (pathname === `/api/v1/tasks/templates/${made.id}/tasks`) {
      sent = JSON.parse(request.postData() ?? '{}');
      return answer(request, 201, { data: { id: 1 } });
    }
    return false;
  };
  try {
    await gotoRoute(page, '/dashboard');
    await gotoRoute(page, '/tasks');
    await openPicker();
    await press(button(made.id, 'use'));
    await page.waitForSelector('.task-templates', { hidden: true });
    return sent;
  } finally {
    intercept = null;
  }
}

test('a task from a template is sent to the default reminder list while the form would offer it', async () => {
  await withoutTemplates();
  const made = await template('Synced');
  const listUrl = 'https://dav.example/chores/';
  await api('PUT', '/preferences', { tasks_default_target: `caldav:1|${listUrl}` });

  const offered = await useWithLists(made, [{ accountId: 1, accountName: 'Home', listUrl, listName: 'Chores' }]);
  assert.equal(offered.sync_target, `caldav:1|${listUrl}`);

  const gone = await useWithLists(made, []);
  assert.equal(gone.sync_target ?? '', '');
  await api('PUT', '/preferences', { tasks_default_target: '' });
});

test('a list that cannot be read after a task was made is said, and the focus is kept', async () => {
  await withoutTemplates();
  const made = await template('Reload');
  await gotoRoute(page, '/tasks');
  await openPicker();
  let used = false;
  intercept = (request) => {
    const { pathname } = new URL(request.url());
    if (pathname === `/api/v1/tasks/templates/${made.id}/tasks`) used = true;
    if (used && request.method() === 'GET' && pathname === '/api/v1/tasks') return answer(request, 500, { error: 'no', code: 500 });
    return false;
  };
  try {
    await press(button(made.id, 'use'));

    await page.waitForSelector('::-p-text(the view could not be refreshed)', { timeout: 5000 });
    await page.waitForSelector('.task-templates', { hidden: true });
    assert.notEqual(await focused(), 'BODY');
  } finally {
    intercept = null;
  }
});
