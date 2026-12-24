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

before(async () => {
  harness = await startHarness();
  page = await openPage(harness, { device: 'mobile', locale: 'en' });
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
