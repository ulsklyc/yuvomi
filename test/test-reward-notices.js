/**
 * Modul: Mitteilungen zu Anfragen im Belohnungsmodul (#1749)
 * Zweck: Eine neue Anfrage (Abhebung, Einzahlung, Praemie) meldet sich bei denen,
 *        die sie entscheiden duerfen; die Entscheidung beim Kind. Gemessen durch
 *        den ECHTEN Server; ersetzt sind nur die Ausgaenge (Web Push und der
 *        ntfy-Versand), damit man sieht, wer was bekommen haette.
 * Ausfuehren: npm run test:reward-notices
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import { rewardMoneyHousehold } from './reward-money-harness.js';

const { db, admin, ADMIN_ID, member, emma, leo, display } = await rewardMoneyHousehold('reward-notices');
const { pushService } = await import('../server/services/push.js');
const { defaultProviders } = await import('../server/services/channel-delivery.js');
const { waitForExternalJobs } = await import('../server/utils/restore-state.js');

/** @type {{ userId: number, payload: any }[]} */
let pushed = [];
/** @type {{ scope: string, userId: number|null, payload: any }[]} */
let channelled = [];
const push = async (/** @type {any} */ _db, /** @type {number} */ userId, /** @type {any} */ payload) => { pushed.push({ userId, payload }); return 1; };
const ntfy = { id: 'ntfy', send: async (/** @type {any} */ { channel, payload }) => { channelled.push({ scope: channel.scope, userId: channel.userId, payload }); } };
beforeEach(() => {
  pushService.sendPushToUser = push;
  defaultProviders.ntfy = /** @type {any} */ (ntfy);
  pushed = [];
  channelled = [];
});

db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('language', 'de')").run();

const account = async (/** @type {string} */ username, extra = '') => {
  const who = await member(username);
  if (extra) db.prepare(extra).run(who.id);
  return who;
};
// Ein zweiter Admin, und vier Konten, die nichts hoeren duerfen.
const otherAdmin = await account('admin2', "UPDATE users SET role = 'admin' WHERE id = ?");
const workerAdmin = await account('worker', "UPDATE users SET role = 'admin' WHERE id = ?");
db.prepare("INSERT INTO housekeeping_workers (user_id, daily_rate) VALUES (?, 0)").run(workerAdmin.id);
const goneAdmin = await account('gone');
db.prepare("UPDATE users SET role = 'admin', deactivated_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(goneAdmin.id);

const channel = (/** @type {string} */ scope, /** @type {number|null} */ userId) => db.prepare(`
  INSERT INTO notification_channels (provider, name, enabled, scope, user_id, config_json, secret_json, created_at, updated_at)
  VALUES ('ntfy', ?, 1, ?, ?, '{"url":"https://ntfy.example","topic":"t"}', '{}', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')
`).run(`${scope}-${userId}`, scope, userId);
channel('household', null);
for (const id of [ADMIN_ID, emma.id, leo.id]) channel('user', id);

const settle = async () => { await new Promise((r) => setImmediate(r)); await waitForExternalJobs(); };
const ids = (/** @type {{ userId: number }[]} */ list) => list.map((n) => n.userId).sort((a, b) => a - b);
const reset = () => { pushed = []; channelled = []; };

/**
 * @param {Function} call
 * @param {Record<string, unknown>} [body]
 */
async function request(call, body = { kind: 'withdrawal', amount: '5.00' }) {
  const res = await call('POST', '/rewards/redemptions', body);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  await settle();
  return res.body.data;
}
/**
 * @param {Function} call
 * @param {number} id
 * @param {string} action
 */
async function decide(call, id, action, status = 200) {
  const res = await call('PATCH', `/rewards/redemptions/${id}`, { action });
  assert.equal(res.status, status, JSON.stringify(res.body));
  await settle();
  return res.body.data;
}
const statusOf = (/** @type {number} */ id) => db.prepare('SELECT status FROM reward_redemptions WHERE id = ?').get(id).status;
/** Jeder Text, der das Haus verliess. */
const texts = () => [...pushed, ...channelled].map((n) => `${n.payload.title} | ${n.payload.body}`);

test('eine Anfrage erreicht jeden Admin, der entscheiden darf, und sonst niemanden', async () => {
  for (const [kind, body] of [
    ['withdrawal', 'emma möchte Taschengeld abheben.'],
    ['deposit', 'emma möchte Taschengeld einzahlen.'],
  ]) {
    reset();
    const row = await request(emma.call, { kind, amount: '5.00', note: 'geheime Notiz 42' });
    assert.deepEqual(ids(pushed), [ADMIN_ID, otherAdmin.id]);
    assert.deepEqual(channelled.map((c) => [c.scope, c.userId]), [['user', ADMIN_ID]], 'nie der Haushaltskanal');
    assert.deepEqual([...new Set(texts())], [`Belohnungen | ${body}`], 'weder Betrag noch Notiz');
    assert.deepEqual([pushed[0].payload.url, pushed[0].payload.tag], ['/rewards', `reward-request-${row.id}`]);
  }
});

test('wer selbst handelt, bekommt keine Mitteilung', async () => {
  const row = await request(admin, { kind: 'withdrawal', amount: '5.00', user_id: emma.id });
  assert.deepEqual(ids(pushed), [otherAdmin.id]);
  reset();
  await decide(admin, row.id, 'reject');
  assert.deepEqual(ids(pushed), [emma.id], 'das Kind hoert die Entscheidung, der Entscheider nicht');
});

test('die Entscheidung erreicht nur das Kind: freigegeben und abgelehnt, ohne Betrag', async () => {
  for (const [action, body] of [
    ['fulfill', 'emma: Deine Auszahlung wurde freigegeben.'],
    ['reject', 'emma: Deine Auszahlung wurde abgelehnt.'],
  ]) {
    const row = await request(emma.call);
    reset();
    await decide(admin, row.id, action);
    assert.deepEqual(ids(pushed), [emma.id]);
    assert.deepEqual(channelled.map((c) => [c.scope, c.userId]), [['user', emma.id]]);
    assert.deepEqual([...new Set(texts())], [`Belohnungen | ${body}`]);
    assert.equal(pushed[0].payload.tag, `reward-decision-${row.id}`);
  }
});

test('eine Praemie geht denselben Weg; am Wandtablett beantragt ebenso', async () => {
  const item = (await admin('POST', '/rewards/catalog', { name: 'Kino', cost: 3, quantity: 1 })).body.data;
  assert.equal((await admin('POST', '/rewards/bonus', { user_id: emma.id, delta: 20 })).status, 201);
  const first = await request(display, { catalog_id: item.id, user_id: emma.id });
  assert.deepEqual(ids(pushed), [ADMIN_ID, otherAdmin.id]);
  assert.equal(pushed[0].payload.body, 'emma möchte eine Prämie einlösen.');
  const second = await request(emma.call, { catalog_id: item.id });
  reset();
  await decide(admin, first.id, 'fulfill');
  assert.deepEqual(texts()[0], 'Belohnungen | emma: Deine Prämie wurde freigegeben.');
  reset();
  // Die letzte Einheit ist weg: die Freigabe wird zur Ablehnung.
  await decide(admin, second.id, 'fulfill', 409);
  assert.equal(statusOf(second.id), 'rejected');
  assert.deepEqual([ids(pushed), pushed[0].payload.body], [[emma.id], 'emma: Deine Prämie wurde abgelehnt.']);
});

test('nichts ohne Anfrage oder Entscheidung: Direktbuchung, Zurueckziehen, Sofort-Einloesung', async () => {
  const booked = await admin('POST', '/rewards/money/entries', { user_id: emma.id, amount: '1.00', direction: 'credit' });
  assert.equal(booked.status, 201);
  await settle();
  assert.deepEqual(texts(), []);
  const row = await request(emma.call);
  reset();
  await decide(emma.call, row.id, 'cancel');
  assert.deepEqual(texts(), []);
  const other = await request(emma.call);
  reset();
  await decide(admin, other.id, 'cancel');
  assert.deepEqual(texts(), [], 'weder freigegeben noch abgelehnt');
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('rewards_require_approval', '0')").run();
  const item = (await admin('POST', '/rewards/catalog', { name: 'Eis', cost: 1 })).body.data;
  await request(emma.call, { catalog_id: item.id });
  db.prepare("DELETE FROM sync_config WHERE key = 'rewards_require_approval'").run();
  assert.deepEqual(texts(), []);
});

test('einmal: gleichzeitige Entscheidungen und dieselbe nach "Rueckgaengig"', async () => {
  const row = await request(emma.call);
  reset();
  const both = await Promise.all([admin, otherAdmin.call].map((call) => call('PATCH', `/rewards/redemptions/${row.id}`, { action: 'fulfill' })));
  await settle();
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  assert.equal(pushed.filter((n) => n.userId === emma.id).length, 1);

  const next = await request(emma.call);
  reset();
  await decide(admin, next.id, 'fulfill');
  await decide(admin, next.id, 'reopen');
  await decide(admin, next.id, 'fulfill');
  assert.deepEqual(ids(pushed), [emma.id]);
  // Ein anderer Ausgang ist eine neue Auskunft.
  await decide(admin, next.id, 'reopen');
  reset();
  await decide(admin, next.id, 'reject');
  assert.deepEqual(pushed.map((n) => n.payload.body), ['emma: Deine Auszahlung wurde abgelehnt.']);
});

// #4131: both notices carry one tag, and a browser replaces a standing one silently without `renotify`.
test('a changed outcome alerts again, the first one does not ask for it', async () => {
  const row = await request(emma.call);
  reset();
  await decide(admin, row.id, 'fulfill');
  await decide(admin, row.id, 'reopen');
  await decide(admin, row.id, 'reject');
  assert.deepEqual(pushed.map((n) => [n.payload.tag, n.payload.renotify]), [
    [`reward-decision-${row.id}`, undefined],
    [`reward-decision-${row.id}`, true],
  ]);
});

/** Holds back every push until `release()`; `sent` are the bodies in the order in which they started. */
function slowPush() {
  /** @type {string[]} */
  const sent = [];
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  pushService.sendPushToUser = async (/** @type {any} */ _db, /** @type {number} */ _userId, /** @type {any} */ payload) => { sent.push(payload.body); await gate; return 1; };
  return { sent, release };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
const APPROVED = 'emma: Deine Auszahlung wurde freigegeben.';
const REJECTED = 'emma: Deine Auszahlung wurde abgelehnt.';

for (const { after, expected } of [
  { after: ['reopen', 'reject'], expected: [APPROVED, REJECTED] },
  { after: ['reopen', 'reject', 'reopen', 'fulfill'], expected: [APPROVED] },
  { after: ['reopen', 'reject', 'reopen'], expected: [APPROVED] },
]) {
  test(`while "approved" is still being sent, ${after.join(' and ')}: the last notice is the outcome that stands`, async () => {
    const row = await request(emma.call);
    const { sent, release } = slowPush();
    try {
      for (const action of ['fulfill', ...after]) {
        const res = await admin('PATCH', `/rewards/redemptions/${row.id}`, { action });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        await tick();
      }
      assert.deepEqual(sent, [APPROVED], 'nothing overtakes the first send');
    } finally {
      release();
    }
    await settle();
    await tick();
    await settle();
    assert.deepEqual(sent, expected);
  });
}

test('ein Kind ohne Zugriff auf das Modul bekommt nichts', async () => {
  const row = await request(admin, { kind: 'deposit', amount: '2.00', user_id: leo.id });
  const denied = await admin('PUT', `/permissions/user/${leo.id}`, { modules: { rewards: 'none' } });
  assert.equal(denied.status, 200, JSON.stringify(denied.body));
  reset();
  await decide(admin, row.id, 'fulfill');
  assert.deepEqual(texts(), []);
});

test('ein Kanal, der scheitert, wirft oder haengt, laesst Buchung und Antwort unberuehrt', async () => {
  let tried = 0;
  for (const broken of [
    async () => { tried += 1; throw new Error('boom'); },
    () => { tried += 1; throw new Error('boom'); },
    () => { tried += 1; return new Promise(() => {}); },
  ]) {
    pushService.sendPushToUser = broken;
    defaultProviders.ntfy = /** @type {any} */ ({ id: 'ntfy', send: broken });
    const res = await emma.call('POST', '/rewards/redemptions', { kind: 'withdrawal', amount: '1.00' });
    assert.equal(res.status, 201);
    const done = await admin('PATCH', `/rewards/redemptions/${res.body.data.id}`, { action: 'fulfill' });
    assert.equal(done.status, 200);
    assert.equal(statusOf(res.body.data.id), 'fulfilled');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reward_ledger WHERE redemption_id = ?').get(res.body.data.id).n, 1);
  }
  assert.ok(tried >= 9, `Vorbedingung: versucht wurde es (${tried})`);
});

