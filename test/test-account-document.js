/**
 * test:account-document - one document belongs to one account (public/utils/account-document.ts).
 *
 * The decision without a browser: who may go on in the page that stands, and that a full load
 * comes even when the offline cache cannot be emptied. navigate() runs as the program it is
 * (test/router-navigate-harness.js). What a person sees - late answers, both ways out, the locked
 * sign-in page, Back - stands in test/test-router-shell-browser.js ("account: ...").
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAccountDocument, CLEAR_DEADLINE_MS } from '../public/utils/account-document.ts';
import { createNavigateHarness } from './router-navigate-harness.js';

const ADA = { id: 4, access_scope: 'household' };
const BEA = { id: 9, access_scope: 'household' };
const settle = async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); };

/** @param {() => Promise<unknown>} [clear] */
function setUp(clear = async () => {}) {
  /** @type {string[]} */
  const log = [];
  const account = createAccountDocument({
    clear: () => { log.push('clear'); return clear(); }, lock: () => { log.push('lock'); }, open: (path) => { log.push(`open ${path}`); },
  });
  return { account, log };
}

test('the first account and the same one go on, another one opens the destination anew', async () => {
  const { account, log } = setUp();
  assert.equal(account.claim(null, '/'), true, 'an answer without an account decides nothing');
  assert.equal(account.claim(ADA, '/'), true);
  assert.equal(account.claim({ id: '4' }, '/'), true, 'the same id in another type');
  assert.deepEqual([account.isLeft(), log], [false, []]);
  assert.equal(account.claim(BEA, '/tasks?list=1'), false);
  assert.equal(account.isLeft(), true, 'at once, not after the cache');
  assert.deepEqual(log, ['lock'], 'locked before anything is waited for');
  await settle();
  assert.deepEqual(log, ['lock', 'clear', 'open /tasks?list=1']);
  assert.equal(account.claim(ADA, '/notes'), false, 'the document is given up, for everyone');
  await settle();
  assert.equal(log.length, 3, 'one load');
});

test('a cache that cannot be emptied does not keep the new account out', async () => {
  for (const clear of [async () => { throw new Error('blocked'); }, () => { throw new Error('blocked at once'); }]) {
    const { account, log } = setUp(clear);
    account.claim(ADA, '/');
    account.claim(BEA, '/');
    await settle();
    assert.deepEqual(log, ['lock', 'clear', 'open /']);
  }
});

test('a cache that hangs is waited for until the deadline, then the load comes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { account, log } = setUp(() => new Promise(() => {}));
  account.claim(ADA, '/');
  account.claim(BEA, '/');
  t.mock.timers.tick(CLEAR_DEADLINE_MS - 1);
  await settle();
  assert.deepEqual(log, ['lock', 'clear']);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(log, ['lock', 'clear', 'open /']);
});

test('navigate(): signing in as another account draws and starts nothing in the old document', async () => {
  const { navigate, env, log, expire } = createNavigateHarness({ user: ADA });
  await navigate('/tasks');
  expire();
  await settle();
  const before = { rendered: log.rendered.length, history: log.history.length, push: log.push, reminders: log.reminders };
  await navigate('/', BEA);
  await settle();
  assert.deepEqual([log.loaded, log.locked], [['/'], 1]);
  assert.equal(env.currentUser, null, 'the old document never carries the new account');
  assert.deepEqual({ rendered: log.rendered.length, history: log.history.length, push: log.push, reminders: log.reminders }, before);
  await navigate('/budget');
  expire();
  await settle();
  assert.equal(log.rendered.length, before.rendered, 'nothing draws any more');
});

test('navigate(): the same account goes on, the first one of a document as well', async () => {
  const again = createNavigateHarness({ user: ADA });
  await again.navigate('/tasks');
  again.expire();
  await settle();
  await again.navigate('/', ADA);
  assert.deepEqual([again.log.loaded, again.log.rendered.at(-1)], [[], '/']);
  const first = createNavigateHarness();
  await first.navigate('/login');
  await first.navigate('/', BEA);
  assert.deepEqual([first.log.loaded, first.log.rendered.at(-1)], [[], '/']);
});

test('navigate(): the session of another account, found by the guard, opens the asked address', async () => {
  const { navigate, log, expire } = createNavigateHarness({ user: ADA, sessionUser: BEA });
  await navigate('/tasks');
  expire();
  await settle();
  const drawn = log.rendered.length;
  await navigate('/budget');
  await settle();
  assert.deepEqual([log.loaded, log.rendered.length], [['/budget'], drawn]);
});
