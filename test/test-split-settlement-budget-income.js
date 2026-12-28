/**
 * Test: Settlement-to-Budget-Income link and safe reversal (#2593)
 * Run: npm run test:split-settlement-budget-income
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'split-settlement-budget-income',
  env: { SESSION_SECRET: 'test-split-settlement-income-secret-32c', RATE_LIMIT_MAX_ATTEMPTS: '100' },
});
const db = (await import('../server/db.js')).get();
const { default: m0310 } = await import('../server/migrations/0310.ts');

/** @param {string} username @param {string} password */
async function login(username, password) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  const me = await (await fetch(`${BASE}/api/v1/auth/me`, { headers: { Cookie: cookie } })).json();
  return { cookie, csrfToken: me.csrfToken };
}

/** @param {{ cookie: string, csrfToken: string }} session */
function as(session) {
  const headers = {
    'Content-Type': 'application/json',
    Cookie: session.cookie,
    'X-CSRF-Token': session.csrfToken,
  };
  /** @param {string} method @param {string} path @param {Record<string, unknown>} [body] */
  return async (method, path, body) => {
    const res = await fetch(`${BASE}/api/v1${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    return { status: res.status, body: json };
  };
}

await fetch(`${BASE}/api/v1/auth/setup`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }),
});
const adminCall = as(await login('admin', 'adminpass123'));

/** @param {string} username @param {string} displayName */
async function createMember(username, displayName) {
  const r = await adminCall('POST', '/auth/users', { username, display_name: displayName, password: `${username}pass123` });
  assert.equal(r.status, 201, `create ${username}`);
  return { id: r.body.user.id, call: as(await login(username, `${username}pass123`)) };
}

const ALICE = await createMember('alice', 'Alice');
const BOB = await createMember('bob', 'Bob');
const CAROL = await createMember('carol', 'Carol');
const READER = await createMember('reader', 'Reader');

assert.equal((await adminCall('PUT', `/permissions/user/${READER.id}`, { modules: { budget: 'read' } })).status, 200);

const groupRes = await ALICE.call('POST', '/split-expenses/groups', { name: 'Flatshare', type: 'household', default_currency: 'EUR' });
assert.equal(groupRes.status, 201);
const GROUP = groupRes.body.data.id;
for (const u of [BOB, CAROL, READER]) {
  assert.equal((await ALICE.call('POST', `/split-expenses/groups/${GROUP}/members`, { user_id: u.id, role: 'admin' })).status, 201);
}

const guestRes = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/guests`, {
  display_name: 'Guesty',
  password: 'guestpassword123',
});
assert.equal(guestRes.status, 201);
const GUEST_ID = guestRes.body.data.user_id ?? guestRes.body.data.id;
const guestUsername = db.prepare('SELECT username FROM users WHERE id = ?').get(GUEST_ID).username;
const GUEST = { id: GUEST_ID, call: as(await login(guestUsername, 'guestpassword123')) };

/** @param {number} payerId @param {number} payeeId @param {string} [amount] @param {Record<string, unknown>} [extra] */
async function recordSettlement(payerId, payeeId, amount = '25.00', extra = {}) {
  const r = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements`, {
    payer_id: payerId,
    payee_id: payeeId,
    amount,
    currency: 'EUR',
    ...extra,
  });
  assert.equal(r.status, 201, `recordSettlement: ${JSON.stringify(r.body)}`);
  return r.body.data;
}

/** @param {{ call: ReturnType<typeof as> }} caller @param {number} settlementId */
async function activityItemFor(caller, settlementId) {
  const r = await caller.call('GET', `/split-expenses/groups/${GROUP}/activity?limit=100`);
  assert.equal(r.status, 200);
  return r.body.data.find((/** @type {any} */ a) => a.type === 'payment_registered' && a.entity_id === settlementId);
}

function budgetEntryCount() {
  return db.prepare('SELECT COUNT(*) AS n FROM budget_entries').get().n;
}

test('recording a settlement never creates a budget entry automatically', async () => {
  const before = budgetEntryCount();
  const s = await recordSettlement(BOB.id, ALICE.id, '15.00');
  assert.equal(budgetEntryCount(), before);
  const item = await activityItemFor(ALICE, s.id);
  assert.equal(item.settlement.budget_income, undefined);
});

test('settlement-income-defaults prefers last manual income account, falls back to receiver default account', async () => {
  // No accounts yet -> none.
  const noneRes = await ALICE.call('GET', `/split-expenses/groups/${GROUP}/settlement-income-defaults?payee_id=${BOB.id}`);
  assert.equal(noneRes.status, 200);
  assert.equal(noneRes.body.data.owner_id, BOB.id);
  assert.equal(noneRes.body.data.account_id, null);
  assert.equal(noneRes.body.data.account_source, 'none');

  // Create two accounts for Bob (first is his default by sort_order/id).
  const bobDefault = (await BOB.call('POST', '/budget/accounts', { name: 'Bob Checking', type: 'checking', currency: 'EUR' })).body.data.id;
  const bobSavings = (await BOB.call('POST', '/budget/accounts', { name: 'Bob Savings', type: 'savings', currency: 'EUR' })).body.data.id;
  const bobArchived = (await BOB.call('POST', '/budget/accounts', { name: 'Bob Old', type: 'checking', currency: 'EUR' })).body.data.id;
  await BOB.call('PUT', `/budget/accounts/${bobArchived}`, { archived: true });

  // No manual income yet -> default_account.
  const fallbackRes = await ALICE.call('GET', `/split-expenses/groups/${GROUP}/settlement-income-defaults?payee_id=${BOB.id}`);
  assert.equal(fallbackRes.status, 200);
  assert.equal(fallbackRes.body.data.owner_id, BOB.id);
  assert.equal(fallbackRes.body.data.account_id, bobDefault);
  assert.equal(fallbackRes.body.data.account_source, 'default_account');

  // Recurring income, expense, and archived account income must not win over manual active income.
  await BOB.call('POST', '/budget', {
    title: 'Expense', amount: -40, category: 'food', date: '2026-12-01', account_id: bobSavings,
  });
  await BOB.call('POST', '/budget', {
    title: 'Salary', amount: 2000, category: 'Erwerbseinkommen', date: '2026-12-05', is_recurring: true, recurrence_interval: 'monthly', account_id: bobSavings,
  });
  await BOB.call('POST', '/budget', {
    title: 'Old Income', amount: 100, category: 'Sonstiges Einkommen', date: '2026-12-10', account_id: bobArchived,
  });
  const stillDefault = await ALICE.call('GET', `/split-expenses/groups/${GROUP}/settlement-income-defaults?payee_id=${BOB.id}`);
  assert.equal(stillDefault.body.data.account_id, bobDefault);
  assert.equal(stillDefault.body.data.account_source, 'default_account');

  // Manual income on bobSavings -> last_income wins.
  await BOB.call('POST', '/budget', {
    title: 'Freelance', amount: 300, category: 'Erwerbseinkommen', date: '2026-12-02', account_id: bobSavings,
  });
  const manualRes = await ALICE.call('GET', `/split-expenses/groups/${GROUP}/settlement-income-defaults?payee_id=${BOB.id}`);
  assert.equal(manualRes.status, 200);
  assert.equal(manualRes.body.data.owner_id, BOB.id);
  assert.equal(manualRes.body.data.account_id, bobSavings);
  assert.equal(manualRes.body.data.account_source, 'last_income');
});

test('split guests and budget read-only members cannot use budget-income endpoints or see linked income', async () => {
  const s = await recordSettlement(BOB.id, ALICE.id, '20.00');
  assert.equal((await GUEST.call('GET', `/split-expenses/groups/${GROUP}/settlement-income-defaults?payee_id=${ALICE.id}`)).status, 403);
  assert.equal((await GUEST.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { amount: '20.00' })).status, 403);
  assert.equal((await READER.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { amount: '20.00' })).status, 403);

  const created = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, {
    title: 'Reimbursement from Bob',
    amount: '20.00',
    owner_id: ALICE.id,
    date: '2026-12-22',
  });
  assert.equal(created.status, 201);

  const guestItem = await activityItemFor(GUEST, s.id);
  assert.equal(guestItem.settlement.budget_income, undefined);
  assert.equal(guestItem.settlement.budget_entry_id, undefined);
  assert.equal((await GUEST.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/reverse`, { remove_budget_income: true })).status, 403);
});

test('confirmed budget-income validates inputs and prevents duplicates or reversed settlements', async () => {
  const acc = (await ALICE.call('POST', '/budget/accounts', { name: 'Alice Main', type: 'checking', currency: 'EUR' })).body.data.id;
  const archived = (await ALICE.call('POST', '/budget/accounts', { name: 'Alice Archived', type: 'checking', currency: 'EUR' })).body.data.id;
  await ALICE.call('PUT', `/budget/accounts/${archived}`, { archived: true });

  const s = await recordSettlement(CAROL.id, ALICE.id, '30.00');

  assert.equal((await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { owner_id: GUEST_ID, amount: '30.00' })).status, 400);
  assert.equal((await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { account_id: archived, amount: '30.00' })).status, 400);
  assert.equal((await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { amount: '0' })).status, 400);
  assert.equal((await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { category: 'food', amount: '30.00' })).status, 400);

  const ok = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, {
    title: 'Carol paid share',
    amount: '30.00',
    owner_id: ALICE.id,
    account_id: acc,
    date: '2026-12-20',
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.budget_entry.amount, 30);
  assert.equal(ok.body.data.budget_entry.owner_id, ALICE.id);
  assert.equal(ok.body.data.budget_entry.account_id, acc);
  assert.equal(ok.body.data.budget_entry.date, '2026-12-20');

  // Duplicate rejected.
  const dup = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { amount: '30.00' });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.reason, 'budget_income_exists');

  // Reversed settlement cannot add income.
  const sRev = await recordSettlement(CAROL.id, ALICE.id, '10.00');
  assert.equal((await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${sRev.id}/reverse`, {})).status, 200);
  const onRev = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${sRev.id}/budget-income`, { amount: '10.00' });
  assert.equal(onRev.status, 409);
  assert.equal(onRev.body.reason, 'settlement_reversed');
});

test('the income belongs to the receiver of the payment, whoever books it', async () => {
  // Admin is a household member outside this group, Carol one inside it, Alice books.
  const outsider = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
  const s = await recordSettlement(ALICE.id, BOB.id, '11.00');
  const before = budgetEntryCount();
  for (const owner of [CAROL.id, outsider, ALICE.id]) {
    const refused = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { owner_id: owner });
    assert.equal(refused.status, 400, `owner ${owner}`);
    assert.equal(refused.body.reason, 'budget_owner_invalid');
  }
  assert.equal(budgetEntryCount(), before);

  const defs = await ALICE.call('GET', `/split-expenses/groups/${GROUP}/settlement-income-defaults?payee_id=${BOB.id}`);
  assert.deepEqual([defs.body.data.owner_id, defs.body.data.owner_name], [BOB.id, 'Bob']);

  const forBob = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, {});
  assert.equal(forBob.body.data?.budget_entry.owner_id, BOB.id, JSON.stringify(forBob.body));
});

test('a payment to a split guest can only be booked for oneself', async () => {
  const s = await recordSettlement(ALICE.id, GUEST_ID, '9.00');
  const defs = await ALICE.call('GET', `/split-expenses/groups/${GROUP}/settlement-income-defaults?payee_id=${GUEST_ID}`);
  assert.deepEqual([defs.body.data.owner_id, defs.body.data.owner_name], [ALICE.id, 'Alice']);
  for (const body of [{ owner_id: GUEST_ID }, { owner_id: CAROL.id }, {}]) {
    const refused = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, body);
    assert.equal(refused.body.reason, 'budget_owner_invalid', JSON.stringify(body));
  }
  const own = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { owner_id: ALICE.id });
  assert.equal(own.body.data?.budget_entry.owner_id, ALICE.id, JSON.stringify(own.body));
});

test('only the receiver, the payer and who may change the payment can book it', async () => {
  // Plain members (the group role is called `guest`, the accounts are household members): neither manages the group nor recorded these payments (Alice did).
  const [dora, emil, fred] = [await createMember('dora', 'Dora'), await createMember('emil', 'Emil'), await createMember('fred', 'Fred')];
  for (const u of [dora, emil, fred]) {
    assert.equal((await ALICE.call('POST', `/split-expenses/groups/${GROUP}/members`, { user_id: u.id, role: 'guest' })).status, 201);
  }
  const path = (/** @type {any} */ s) => `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`;
  const offered = async (/** @type {{ call: ReturnType<typeof as> }} */ who, /** @type {any} */ s) => (await activityItemFor(who, s.id)).settlement.can_add_income;

  const s = await recordSettlement(dora.id, emil.id, '14.00');
  const before = budgetEntryCount();
  for (const body of [{}, { owner_id: fred.id }, { owner_id: emil.id }]) {
    const refused = await fred.call('POST', path(s), body);
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.equal(refused.body.reason, 'budget_income_forbidden');
  }
  assert.equal(budgetEntryCount(), before);
  assert.equal(await offered(fred, s), false);

  // The receiver finds the payment free, then the offer is gone for everybody.
  assert.equal(await offered(emil, s), true);
  assert.equal((await emil.call('POST', path(s), {})).body.data?.budget_entry.owner_id, emil.id);
  assert.equal(await offered(emil, s), false);
  assert.equal(await offered(ALICE, s), false);

  // The payer and a manager book it for the receiver.
  for (const who of [dora, ALICE]) {
    const next = await recordSettlement(dora.id, emil.id, '14.00');
    assert.equal(await offered(who, next), true);
    assert.equal((await who.call('POST', path(next), {})).body.data?.budget_entry.owner_id, emil.id);
  }
  // So does the member who recorded a payment between two others; a guest is never offered it.
  const recorded = await fred.call('POST', `/split-expenses/groups/${GROUP}/settlements`, { payer_id: dora.id, payee_id: emil.id, amount: '5.00', currency: 'EUR' });
  assert.equal(recorded.status, 201, JSON.stringify(recorded.body));
  assert.equal(await offered(fred, recorded.body.data), true);
  assert.equal(await offered(GUEST, recorded.body.data), undefined);
  assert.equal((await fred.call('POST', path(recorded.body.data), {})).body.data?.budget_entry.owner_id, emil.id);

  // A reversed payment offers nothing.
  const gone = await recordSettlement(dora.id, emil.id, '3.00');
  assert.equal((await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${gone.id}/reverse`, {})).status, 200);
  assert.equal(await offered(emil, gone), false);
});

test('the budget module right decides first: read cannot book, none cannot even see the defaults', async () => {
  // Group admins and payees, so only the module right can refuse them.
  const [reads, none] = [await createMember('rhea', 'Rhea'), await createMember('nora', 'Nora')];
  for (const u of [reads, none]) {
    assert.equal((await ALICE.call('POST', `/split-expenses/groups/${GROUP}/members`, { user_id: u.id, role: 'admin' })).status, 201);
  }
  const attempt = async (/** @type {typeof reads} */ who) => {
    const s = await recordSettlement(ALICE.id, who.id, '12.00');
    const base = `/split-expenses/groups/${GROUP}`;
    const answers = [
      await who.call('GET', `${base}/settlement-income-defaults?payee_id=${who.id}`),
      await who.call('POST', `${base}/settlements/${s.id}/budget-income`, {}),
      await who.call('POST', `${base}/settlements/${s.id}/reverse`, { remove_budget_income: true }),
    ];
    return answers.map((r) => [r.status, r.body.reason]);
  };
  const before = budgetEntryCount();
  assert.equal((await adminCall('PUT', `/permissions/user/${reads.id}`, { modules: { budget: 'read' } })).status, 200);
  assert.deepEqual(await attempt(reads), [[200, undefined], [403, 'module_read_only'], [403, 'module_read_only']]);
  assert.equal((await adminCall('PUT', `/permissions/user/${none.id}`, { modules: { budget: 'none' } })).status, 200);
  assert.deepEqual(await attempt(none), [[403, 'module_access_denied'], [403, 'module_access_denied'], [403, 'module_access_denied']]);
  assert.equal(budgetEntryCount(), before);
});

test('reversing a settlement never silently deletes its linked income', async () => {
  const s = await recordSettlement(BOB.id, CAROL.id, '42.00');
  const linked = await CAROL.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, {
    title: 'Settlement from Bob',
    amount: '42.00',
    owner_id: CAROL.id,
    date: '2026-12-21',
  });
  assert.equal(linked.status, 201);
  const entryId = linked.body.data.budget_entry.id;

  const rev = await CAROL.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/reverse`, {});
  assert.equal(rev.status, 200);
  assert.ok(db.prepare('SELECT id FROM budget_entries WHERE id = ?').get(entryId), 'linked income must remain');
});

test('reversing with remove_budget_income removes an unedited linked income atomically', async () => {
  const s = await recordSettlement(BOB.id, CAROL.id, '18.50');
  const linked = await CAROL.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, {
    title: 'Bob repayment',
    amount: '18.50',
    owner_id: CAROL.id,
    date: '2026-12-21',
  });
  const entryId = linked.body.data.budget_entry.id;

  const rev = await CAROL.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/reverse`, {
    remove_budget_income: true,
  });
  assert.equal(rev.status, 200);
  assert.equal(rev.body.data.budget_income_removed, true);
  assert.equal(db.prepare('SELECT id FROM budget_entries WHERE id = ?').get(entryId), undefined);
  assert.equal(db.prepare('SELECT budget_entry_id FROM settlements WHERE id = ?').get(s.id).budget_entry_id, null);
});

test('edited linked income is detected even in the same second and requires explicit confirmation to remove', async () => {
  const s = await recordSettlement(BOB.id, ALICE.id, '50.00');
  const linked = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, {
    title: 'Initial title',
    amount: '50.00',
    owner_id: ALICE.id,
    date: '2026-12-22',
  });
  const entryId = linked.body.data.budget_entry.id;

  let item = await activityItemFor(ALICE, s.id);
  assert.equal(item.settlement.budget_income.edited, false);

  // Edit the budget entry immediately (same second as creation).
  const edit = await ALICE.call('PUT', `/budget/${entryId}`, {
    title: 'Edited title',
    amount: 55,
    category: 'Geschenke & Transfers',
    date: '2026-12-22',
  });
  assert.equal(edit.status, 200);

  item = await activityItemFor(ALICE, s.id);
  assert.equal(item.settlement.budget_income.edited, true);

  // Attempt to remove without confirm_edited_budget_income -> 409 and rollback!
  const refused = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/reverse`, {
    remove_budget_income: true,
  });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.reason, 'budget_income_edited');
  assert.ok(db.prepare('SELECT id FROM budget_entries WHERE id = ?').get(entryId), 'edited entry kept');
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM expense_ledger_entries WHERE source_type = 'settlement_reversal' AND source_id = ?").get(s.id).n,
    0,
    'settlement reversal rolled back',
  );

  // Explicit confirmation removes both atomically.
  const confirmed = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/reverse`, {
    remove_budget_income: true,
    confirm_edited_budget_income: true,
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.data.budget_income_removed, true);
  assert.equal(db.prepare('SELECT id FROM budget_entries WHERE id = ?').get(entryId), undefined);
});

test('personal budget mode hides private linked income, and the payer cannot remove what its owner changed', async () => {
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('budget_mode', 'personal')").run();
  try {
    const bobPriv = (await BOB.call('POST', '/budget/accounts', { name: 'Bob Secret Bank', type: 'checking', currency: 'EUR' })).body.data.id;
    await BOB.call('POST', '/budget', {
      title: 'Bob Secret Bonus', amount: 500, category: 'Erwerbseinkommen', date: '2026-12-22', account_id: bobPriv, visibility: 'private',
    });

    // Bob himself sees his private manual income account.
    const defsForBob = await BOB.call('GET', `/split-expenses/groups/${GROUP}/settlement-income-defaults?payee_id=${BOB.id}`);
    assert.equal(defsForBob.status, 200);
    assert.equal(defsForBob.body.data.account_id, bobPriv);
    assert.equal(defsForBob.body.data.account_source, 'last_income');

    // Carol cannot see Bob's private manual income entry, so bobPriv must not leak as last_income.
    const defsForCarol = await CAROL.call('GET', `/split-expenses/groups/${GROUP}/settlement-income-defaults?payee_id=${BOB.id}`);
    assert.equal(defsForCarol.status, 200);
    assert.notEqual(defsForCarol.body.data.account_id, bobPriv, 'private manual income must not leak to another viewer');

    const s = await recordSettlement(CAROL.id, BOB.id, '19.00');
    const linked = await BOB.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, {
      title: 'Bob private settlement income',
      amount: '19.00',
      owner_id: BOB.id,
      date: '2026-12-22',
    });
    assert.equal(linked.status, 201);
    const entryId = linked.body.data.budget_entry.id;

    assert.equal((await BOB.call('PUT', `/budget/${entryId}`, { title: 'Bob renamed it' })).status, 200);

    // Carol (admin in the group, not the owner of Bob's private entry) does not see details and cannot remove it.
    const carolItem = await activityItemFor(CAROL, s.id);
    assert.equal(carolItem.settlement.budget_income, undefined);
    const reversed = await CAROL.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/reverse`, {
      remove_budget_income: true,
      confirm_edited_budget_income: true,
    });
    assert.equal(reversed.status, 200, 'the payment is hers to reverse');
    assert.deepEqual([reversed.body.data.budget_income_removed, reversed.body.data.budget_income_kept], [undefined, true]);
    assert.equal(db.prepare('SELECT title FROM budget_entries WHERE id = ?').get(entryId)?.title, 'Bob renamed it');
  } finally {
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('budget_mode', 'shared')").run();
  }
});

test('an income booked in another currency is read in that currency, not the settlement one', async () => {
  const acc = (await ALICE.call('POST', '/budget/accounts', { name: 'Alice Euro', type: 'checking', currency: 'EUR' })).body.data.id;
  const s = await recordSettlement(BOB.id, ALICE.id, '5000', { currency: 'JPY' });
  const defs = await ALICE.call('GET', `/split-expenses/groups/${GROUP}/settlement-income-defaults?payee_id=${ALICE.id}`);
  assert.equal(defs.body.data.currency, 'EUR', 'the household currency, for a booking without an account');

  // The converted amount carries cents, which the yen settlement itself cannot.
  const linked = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, {
    amount: '30.50', owner_id: ALICE.id, account_id: acc,
  });
  assert.equal(linked.status, 201, JSON.stringify(linked.body));
  assert.equal(linked.body.data.budget_entry.amount, 30.5);
  assert.equal((await activityItemFor(ALICE, s.id)).settlement.budget_income.currency, 'EUR');
});

test('a linked income turned into a series or a planned entry counts as edited', async () => {
  for (const change of [{ is_recurring: true, recurrence_interval: 'monthly' }, { is_pending: true }]) {
    const s = await recordSettlement(BOB.id, ALICE.id, '8.00');
    const linked = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { owner_id: ALICE.id });
    const entryId = linked.body.data.budget_entry.id;
    assert.equal((await ALICE.call('PUT', `/budget/${entryId}`, change)).status, 200);
    assert.equal((await activityItemFor(ALICE, s.id)).settlement.budget_income.edited, true, JSON.stringify(change));
    const refused = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/reverse`, { remove_budget_income: true });
    assert.equal(refused.body.reason, 'budget_income_edited', JSON.stringify(change));
  }
});

test('an amount-only income shows nobody else its title, and still reads as recorded', async () => {
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('budget_mode', 'personal')").run();
  try {
    const s = await recordSettlement(CAROL.id, BOB.id, '7.00');
    const linked = await BOB.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, {
      title: 'Purpose Bob keeps to himself', owner_id: BOB.id, visibility: 'shared_amount',
    });
    assert.equal(linked.status, 201);
    const carol = (await activityItemFor(CAROL, s.id)).settlement;
    assert.equal(carol.budget_income, undefined);
    assert.equal(carol.budget_income_recorded, true, 'no second "add as income" that could only answer 409');
    assert.equal((await activityItemFor(BOB, s.id)).settlement.budget_income.title, 'Purpose Bob keeps to himself');
  } finally {
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('budget_mode', 'shared')").run();
  }
});

test('in personal mode an income booked for someone else is private to that person, also from who booked it', async () => {
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('budget_mode', 'personal')").run();
  try {
    const s = await recordSettlement(ALICE.id, BOB.id, '23.00');
    const linked = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { owner_id: BOB.id, title: 'Alice pays Bob back' });
    assert.equal(linked.status, 201, JSON.stringify(linked.body));
    const entryId = linked.body.data.budget_entry.id;
    assert.equal(linked.body.data.budget_entry.visibility, 'private', 'as POST /budget does, not visible to the household');

    // Bob corrects his own entry; what he keeps there is his.
    assert.equal((await BOB.call('PUT', `/budget/${entryId}`, { title: 'Bob keeps this to himself' })).status, 200);
    assert.equal((await activityItemFor(BOB, s.id)).settlement.budget_income.title, 'Bob keeps this to himself');
    const alice = (await activityItemFor(ALICE, s.id)).settlement;
    assert.equal(alice.budget_income, undefined, 'having booked it gives no view of it');
    assert.equal(alice.budget_income_recorded, true);
  } finally {
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('budget_mode', 'shared')").run();
  }
});

/** @param {() => Promise<void>} fn */
async function inPersonalMode(fn) {
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('budget_mode', 'personal')").run();
  try {
    await fn();
  } finally {
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('budget_mode', 'shared')").run();
  }
}

/** Alice pays Bob and books the income for him; gives the payment and the entry. */
async function bookedForBob() {
  const s = await recordSettlement(ALICE.id, BOB.id, '31.00');
  const linked = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, {
    owner_id: BOB.id, title: 'Alice pays Bob back', date: '2026-12-22',
  });
  assert.equal(linked.status, 201, JSON.stringify(linked.body));
  return { settlementId: s.id, entryId: linked.body.data.budget_entry.id };
}

const entryRow = (/** @type {number} */ id) => db.prepare('SELECT title, amount, visibility, created_by, owner_id FROM budget_entries WHERE id = ?').get(id);
const reverse = (/** @type {{ call: ReturnType<typeof as> }} */ who, /** @type {number} */ id, body = {}) => who.call('POST', `/split-expenses/groups/${GROUP}/settlements/${id}/reverse`, body);

test('in personal mode who booked the income for the receiver gets no right to it: not in the list, no change, no deletion', async () => {
  await inPersonalMode(async () => {
    const { entryId } = await bookedForBob();
    assert.equal((await BOB.call('PUT', `/budget/${entryId}`, { title: 'Bob keeps this to himself' })).status, 200);
    const before = entryRow(entryId);

    const list = await ALICE.call('GET', '/budget?month=2026-12');
    assert.equal(list.status, 200);
    assert.ok(!list.body.data.some((/** @type {any} */ e) => e.id === entryId), 'not in her list');
    for (const [what, method, body] of /** @type {Array<[string, string, Record<string, unknown> | undefined]>} */ ([
      ['change', 'PUT', { title: 'Alice was here' }],
      ['make visible', 'PUT', { visibility: 'shared' }],
      ['delete', 'DELETE', undefined],
    ])) {
      const refused = await ALICE.call(method, `/budget/${entryId}`, body);
      assert.equal(refused.status, 403, what);
      assert.ok(!JSON.stringify(refused.body).includes('Bob keeps this'), `${what}: the answer names nothing`);
    }
    assert.deepEqual(entryRow(entryId), before);
    assert.deepEqual([before.owner_id, before.created_by], [BOB.id, BOB.id]);
    assert.equal((await BOB.call('DELETE', `/budget/${entryId}`)).status, 204, 'the receiver has every right');
  });
});

test('in personal mode reversing removes the untouched income for who booked it, and for the receiver', async () => {
  await inPersonalMode(async () => {
    for (const who of [ALICE, BOB]) {
      const { settlementId, entryId } = await bookedForBob();
      const rev = await reverse(who, settlementId, { remove_budget_income: true });
      assert.equal(rev.status, 200, JSON.stringify(rev.body));
      assert.deepEqual([rev.body.data.budget_income_removed, rev.body.data.budget_income_kept], [true, undefined]);
      assert.equal(entryRow(entryId), undefined);
    }
  });
});

test('in personal mode the right to reverse the payment does not reach an income someone else booked', async () => {
  await inPersonalMode(async () => {
    // Carol manages the group and neither pays, receives nor books.
    const byAlice = await bookedForBob();
    // Alice recorded this payment, but Bob booked his income himself, for the household to see.
    const s = await recordSettlement(ALICE.id, BOB.id, '33.00');
    const own = await BOB.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { visibility: 'shared' });
    assert.equal((await activityItemFor(ALICE, s.id)).settlement.budget_income.can_remove, false);
    for (const [who, settlementId, entryId] of /** @type {Array<[any, number, number]>} */ ([
      [CAROL, byAlice.settlementId, byAlice.entryId], [ALICE, s.id, own.body.data.budget_entry.id],
    ])) {
      const rev = await reverse(who, settlementId, { remove_budget_income: true, confirm_edited_budget_income: true });
      assert.equal(rev.status, 200, JSON.stringify(rev.body));
      assert.deepEqual([rev.body.data.budget_income_removed, rev.body.data.budget_income_kept], [undefined, true]);
      assert.ok(entryRow(entryId));
    }
  });
});

test('a snapshot that does not say who booked the income leaves it to its owner; no answer names the snapshot', async () => {
  await inPersonalMode(async () => {
    for (const [who, kept] of /** @type {Array<[any, boolean]>} */ ([[ALICE, true], [BOB, false]])) {
      const { settlementId, entryId } = await bookedForBob();
      assert.equal(JSON.parse(db.prepare('SELECT budget_entry_snapshot AS s FROM settlements WHERE id = ?').get(settlementId).s).booked_by, ALICE.id);
      db.prepare("UPDATE settlements SET budget_entry_snapshot = json_remove(budget_entry_snapshot, '$.booked_by') WHERE id = ?").run(settlementId);
      const feed = await who.call('GET', `/split-expenses/groups/${GROUP}/activity?limit=50`);
      const rev = await reverse(who, settlementId, { remove_budget_income: true });
      assert.equal(rev.status, 200, JSON.stringify(rev.body));
      assert.equal(Boolean(entryRow(entryId)), kept);
      assert.doesNotMatch(JSON.stringify([feed.body, rev.body]), /booked_by|snapshot/);
    }
  });
});

test('a receipt, an inventory link and a series that was ended again count as a change of the income', async () => {
  await inPersonalMode(async () => {
    const doc = db.prepare("INSERT INTO family_documents (name, original_name, mime_type, file_size, content_data, created_by) VALUES ('Receipt', 'r.pdf', 'application/pdf', 1, 'x', ?)").run(BOB.id).lastInsertRowid;
    const item = db.prepare("INSERT INTO inventory_items (name, created_by) VALUES ('Bike', ?)").run(BOB.id).lastInsertRowid;
    const put = async (/** @type {number} */ id, /** @type {Record<string, unknown>} */ body) => {
      const res = await BOB.call('PUT', `/budget/${id}`, body);
      assert.equal(res.status, 200, JSON.stringify(res.body));
    };
    /** @type {Record<string, (id: number) => Promise<unknown> | unknown>} */
    const additions = {
      receipt: (id) => db.prepare('INSERT INTO budget_entry_attachments (entry_id, document_id, created_by) VALUES (?, ?, ?)').run(id, doc, BOB.id),
      inventory: (id) => db.prepare('INSERT INTO inventory_item_entries (item_id, entry_id, created_by) VALUES (?, ?, ?)').run(item, id, BOB.id),
      'ended series': async (id) => {
        await put(id, { is_recurring: true });
        await put(id, { is_recurring: false });
      },
      'occurrence of a series': async (id) => {
        await put(id, { is_recurring: true });
        assert.equal((await BOB.call('GET', '/budget?month=2027-01')).status, 200);
        await put(id, { is_recurring: false });
        db.prepare('DELETE FROM budget_series_ended WHERE anchor_id = ?').run(id);
        assert.ok(db.prepare('SELECT 1 FROM budget_entries WHERE recurrence_parent_id = ?').get(id), 'the occurrence is there');
      },
    };
    for (const [what, add] of Object.entries(additions)) {
      const { settlementId, entryId } = await bookedForBob();
      assert.equal((await activityItemFor(BOB, settlementId)).settlement.budget_income.edited, false, what);
      await add(entryId);
      assert.equal((await activityItemFor(BOB, settlementId)).settlement.budget_income.edited, true, what);
      assert.equal((await reverse(ALICE, settlementId, { remove_budget_income: true })).body.data?.budget_income_kept, true, what);
      assert.ok(entryRow(entryId), what);
    }
  });
});

test('in personal mode an income its receiver changed or added to stays when someone else reverses the payment', async () => {
  await inPersonalMode(async () => {
    for (const change of [{ title: 'Changed' }, { visibility: 'shared' }, { responsible_user_ids: [BOB.id] }]) {
      const { settlementId, entryId } = await bookedForBob();
      assert.equal((await BOB.call('PUT', `/budget/${entryId}`, change)).status, 200, JSON.stringify(change));
      if (change.visibility) {
        // Alice can read this one: the activity must not offer her what the reversal does not do.
        const shown = (await activityItemFor(ALICE, settlementId)).settlement.budget_income;
        assert.equal(shown.can_remove, false);
      }
      const rev = await reverse(ALICE, settlementId, { remove_budget_income: true, confirm_edited_budget_income: true });
      assert.equal(rev.status, 200, JSON.stringify(rev.body));
      assert.deepEqual([rev.body.data.budget_income_removed, rev.body.data.budget_income_kept], [undefined, true], JSON.stringify(change));
      assert.ok(entryRow(entryId), JSON.stringify(change));
    }
    // Booked visibly and untouched: she reads it, may remove it, and does.
    const open = await recordSettlement(ALICE.id, BOB.id, '32.00');
    const booked = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${open.id}/budget-income`, { owner_id: BOB.id, visibility: 'shared' });
    assert.equal((await activityItemFor(ALICE, open.id)).settlement.budget_income.can_remove, true);
    assert.equal((await reverse(ALICE, open.id, { remove_budget_income: true })).body.data.budget_income_removed, true);
    assert.equal(entryRow(booked.body.data.budget_entry.id), undefined);

    // Its receiver decides about the own one, with the confirmation as before.
    const { settlementId, entryId } = await bookedForBob();
    assert.equal((await BOB.call('PUT', `/budget/${entryId}`, { title: 'Changed' })).status, 200);
    assert.equal((await reverse(BOB, settlementId, { remove_budget_income: true })).body.reason, 'budget_income_edited');
    assert.equal((await reverse(BOB, settlementId, { remove_budget_income: true, confirm_edited_budget_income: true })).body.data.budget_income_removed, true);
    assert.equal(entryRow(entryId), undefined);
  });
});

test('an income on an account with three decimals is booked as entered (#3996)', async () => {
  const account = (await ALICE.call('POST', '/budget/accounts', { name: 'Kuwait', type: 'checking', currency: 'EUR' })).body.data.id;
  // No longer selectable, but an account that has the currency keeps it.
  db.prepare("UPDATE budget_accounts SET currency = 'KWD' WHERE id = ?").run(account);
  for (const amount of ['1.234', '0.005', '0.001']) {
    const s = await recordSettlement(BOB.id, ALICE.id, '15.00');
    const linked = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { amount, account_id: account, owner_id: ALICE.id });
    assert.equal(linked.body.data?.budget_entry.amount, Number(amount), `${amount}: ${JSON.stringify(linked.body)}`);
  }
  const yen = (await ALICE.call('POST', '/budget/accounts', { name: 'Yen', type: 'checking', currency: 'JPY' })).body.data.id;
  // Without an amount: the number of the payment, with the decimals of the currency it is booked in.
  // Half a cent goes up, and the decimals are those the payment is stored with (IQD: three).
  for (const [accountId, currency, minor, expected] of /** @type {Array<[number | null, string, number, number]>} */ ([
    [account, 'KWD', 2345, 2.345], [account, 'IQD', 1234, 1.234], [null, 'KWD', 2345, 2.35], [null, 'KWD', 2675, 2.68], [null, 'KWD', 1005, 1.01],
    [yen, 'EUR', 1550, 16],
  ])) {
    db.prepare('UPDATE budget_accounts SET currency = ? WHERE id = ?').run(currency, account);
    const s = await recordSettlement(BOB.id, ALICE.id, '15.00');
    db.prepare('UPDATE settlements SET amount_minor = ?, currency = ? WHERE id = ?').run(minor, currency, s.id);
    const linked = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { account_id: accountId, owner_id: ALICE.id });
    assert.equal(linked.body.data?.budget_entry.amount, expected, `${minor} ${currency}: ${JSON.stringify(linked.body)}`);
  }
  const tiny = await recordSettlement(BOB.id, ALICE.id, '0.49');
  const refused = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${tiny.id}/budget-income`, { account_id: yen, owner_id: ALICE.id });
  assert.deepEqual([refused.status, refused.body.reason], [400, 'amount_invalid'], 'less than half a yen is no income');
});

test('reversing names the linked entry only to who may read its purpose', async () => {
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('budget_mode', 'personal')").run();
  try {
    for (const visibility of ['shared_amount', 'private']) {
      const s = await recordSettlement(CAROL.id, BOB.id, '6.00');
      const linked = await BOB.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, { owner_id: BOB.id, visibility });
      assert.equal(linked.status, 201);
      const rev = await CAROL.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/reverse`, {});
      assert.equal(rev.status, 200);
      assert.equal(rev.body.data.budget_entry_id, undefined, visibility);
    }
  } finally {
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('budget_mode', 'shared')").run();
  }
});

test('deleting the linked budget entry manually clears the link cleanly', async () => {
  const s = await recordSettlement(BOB.id, ALICE.id, '12.00');
  const linked = await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/budget-income`, {
    title: 'Manual delete test',
    amount: '12.00',
    owner_id: ALICE.id,
    date: '2026-12-22',
  });
  const entryId = linked.body.data.budget_entry.id;
  assert.equal((await ALICE.call('DELETE', `/budget/${entryId}`)).status, 204);
  assert.equal(db.prepare('SELECT budget_entry_id FROM settlements WHERE id = ?').get(s.id).budget_entry_id, null);
  const item = await activityItemFor(ALICE, s.id);
  assert.equal(item.settlement.budget_income, undefined);
  assert.equal((await ALICE.call('POST', `/split-expenses/groups/${GROUP}/settlements/${s.id}/reverse`, { remove_budget_income: true })).status, 200);
});

test('migration 0310 is idempotent', () => {
  assert.doesNotThrow(() => m0310.up(db));
  assert.doesNotThrow(() => m0310.up(db));
  const cols = db.prepare('PRAGMA table_info(settlements)').all().map((/** @type {any} */ c) => c.name);
  assert.ok(cols.includes('budget_entry_id'));
  assert.ok(cols.includes('budget_entry_snapshot'));
});
