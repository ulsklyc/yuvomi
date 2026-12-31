/**
 * Module: notice to the admins when a CalDAV account or ICS subscription keeps failing
 *         to sync (#3663, point 2 of the open points)
 * Purpose: one push per streak that crosses CONSECUTIVE_FAILURE_THRESHOLD, reset and
 *          re-armed by a clean run, without ever reaching a real server (stubbed push,
 *          and the CalDAV side driven through recordOutcome() directly - the same
 *          function server/services/caldav-sync/run.js calls after every real attempt).
 *          The ICS side is driven through the real ics-subscription.js sync() against a
 *          local HTTP server, since its failure streak is counted inside syncOne() itself.
 * Run: node --test test/test-connection-failure-notice.js
 */
process.env.DB_PATH = ':memory:';
process.env.ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK = 'true';

import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const db = (await import('../server/db.js')).get();
const { announceConnectionFailuresNeeded, CONSECUTIVE_FAILURE_THRESHOLD } =
  await import('../server/services/connection-failure-notice.js');
const { recordOutcome } = await import('../server/services/caldav-outcome.js');
const icsSubscription = await import('../server/services/ics-subscription.js');
const { pushService } = await import('../server/services/push.js');

const user = (/** @type {string} */ name, /** @type {string} */ role) => Number(db.prepare(
  "INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', ?)",
).run(name, name, role).lastInsertRowid);
const adminId = user('admin', 'admin');
user('member', 'member');

/** @type {any[]} */
let pushes = [];
pushService.sendPushToUser = async (_db, userId, payload) => {
  pushes.push({ userId, ...payload });
  return 1;
};
function caldavAccount(name = 'My Radicale') {
  return Number(db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES (?, 'https://dav.example/', ?, 'p')
  `).run(name, name).lastInsertRowid);
}
/** `failed=true` bumps the streak the same way caldav-sync/run.js does on a real refusal. */
function caldavAttempt(/** @type {number} */ id, /** @type {boolean} */ failed) {
  recordOutcome(db, id, 'sync', failed ? { reason: 'caldav_sync_failed' } : null);
}
function caldavRow(/** @type {number} */ id) {
  return db.prepare('SELECT sync_consecutive_failures AS failures, sync_failure_notified AS notified FROM caldav_accounts WHERE id = ?').get(id);
}

beforeEach(() => {
  db.exec('DELETE FROM caldav_accounts; DELETE FROM ics_subscriptions;');
  pushes = [];
});

describe('CalDAV: a connection that keeps failing', () => {
  it('says nothing before the threshold', async () => {
    const id = caldavAccount();
    for (let i = 0; i < CONSECUTIVE_FAILURE_THRESHOLD - 1; i++) caldavAttempt(id, true);
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 0);
  });

  it('tells each admin, and only admins, once the threshold is reached', async () => {
    const id = caldavAccount('My Radicale');
    for (let i = 0; i < CONSECUTIVE_FAILURE_THRESHOLD; i++) caldavAttempt(id, true);
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].userId, adminId);
    assert.equal(pushes[0].tag, `calendar-connection-failing-caldav-${id}`);
    assert.equal(pushes[0].url, '/settings/modules/calendar-sync?section=sync-calendar');
    assert.match(pushes[0].body, /My Radicale/);
    assert.doesNotMatch(JSON.stringify(pushes[0]), /caldav_sync_failed/);
  });

  it('does not say it again while it keeps failing', async () => {
    const id = caldavAccount();
    for (let i = 0; i < CONSECUTIVE_FAILURE_THRESHOLD; i++) caldavAttempt(id, true);
    await announceConnectionFailuresNeeded(db);
    caldavAttempt(id, true);
    caldavAttempt(id, true);
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 1);
  });

  it('a single success resets the streak and re-arms the notice', async () => {
    const id = caldavAccount();
    for (let i = 0; i < CONSECUTIVE_FAILURE_THRESHOLD; i++) caldavAttempt(id, true);
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 1);

    caldavAttempt(id, false);
    assert.deepEqual(caldavRow(id), { failures: 0, notified: 0 });

    for (let i = 0; i < CONSECUTIVE_FAILURE_THRESHOLD; i++) caldavAttempt(id, true);
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 2, 'told again about the new streak');
  });

  it('a success between failures never lets the streak reach the threshold', async () => {
    const id = caldavAccount();
    for (let i = 0; i < 10; i++) {
      caldavAttempt(id, true);
      caldavAttempt(id, false);
    }
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 0);
    assert.deepEqual(caldavRow(id), { failures: 0, notified: 0 });
  });

  it('counts each account on its own, under its own tag', async () => {
    const a = caldavAccount('A');
    const b = caldavAccount('B');
    for (let i = 0; i < CONSECUTIVE_FAILURE_THRESHOLD; i++) { caldavAttempt(a, true); caldavAttempt(b, true); }
    await announceConnectionFailuresNeeded(db);
    assert.deepEqual(new Set(pushes.map((p) => p.tag)), new Set([
      `calendar-connection-failing-caldav-${a}`, `calendar-connection-failing-caldav-${b}`,
    ]));
  });

  it('tries again while no admin could be reached', async () => {
    const id = caldavAccount();
    for (let i = 0; i < CONSECUTIVE_FAILURE_THRESHOLD; i++) caldavAttempt(id, true);
    const deliver = pushService.sendPushToUser;
    pushService.sendPushToUser = async () => 0;
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 0);
    assert.equal(caldavRow(id).notified, 0, 'nobody reached is nobody told');
    pushService.sendPushToUser = deliver;
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 1);
  });
});

describe('ICS: a feed that keeps failing', () => {
  /** @type {http.Server} */
  let server;
  let status = 500;
  /** @type {number} */
  let port;

  before(async () => {
    server = http.createServer((_req, res) => {
      if (status === 200) {
        res.writeHead(200, { 'content-type': 'text/calendar' }).end('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n');
      } else {
        res.writeHead(status).end('nope');
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
    const address = server.address();
    port = typeof address === 'object' && address ? address.port : 0;
  });
  after(() => new Promise((resolve) => server.close(resolve)));

  function icsSub(name = 'Waste pickups') {
    return Number(db.prepare(`
      INSERT INTO ics_subscriptions (name, url) VALUES (?, ?)
    `).run(name, `http://127.0.0.1:${port}/feed.ics`).lastInsertRowid);
  }
  function icsRow(/** @type {number} */ id) {
    return db.prepare('SELECT consecutive_failures AS failures, failure_notified AS notified FROM ics_subscriptions WHERE id = ?').get(id);
  }

  beforeEach(() => { status = 500; });

  it('says nothing before the threshold, then once it is reached', async () => {
    const id = icsSub();
    for (let i = 0; i < CONSECUTIVE_FAILURE_THRESHOLD - 1; i++) { await icsSubscription.sync(id); }
    assert.equal(icsRow(id).failures, CONSECUTIVE_FAILURE_THRESHOLD - 1);
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 0);

    await icsSubscription.sync(id);
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].tag, `calendar-connection-failing-ics-${id}`);
    assert.match(pushes[0].body, /Waste pickups/);
  });

  it('resets and re-arms after a successful fetch', async () => {
    const id = icsSub();
    for (let i = 0; i < CONSECUTIVE_FAILURE_THRESHOLD; i++) await icsSubscription.sync(id);
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 1);

    status = 200;
    await icsSubscription.sync(id);
    assert.deepEqual(icsRow(id), { failures: 0, notified: 0 });

    status = 500;
    for (let i = 0; i < CONSECUTIVE_FAILURE_THRESHOLD; i++) await icsSubscription.sync(id);
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 2);
  });

  it('a success between failures never lets the streak reach the threshold', async () => {
    const id = icsSub();
    for (let i = 0; i < 10; i++) {
      status = 500; await icsSubscription.sync(id);
      status = 200; await icsSubscription.sync(id);
    }
    await announceConnectionFailuresNeeded(db);
    assert.equal(pushes.length, 0);
    assert.deepEqual(icsRow(id), { failures: 0, notified: 0 });
  });
});
