/**
 * Module: notice to the admins when Google or Outlook refuses the stored sign-in (#3663)
 * Purpose: one push per change into "needs reconnect", for both providers, without ever
 *          reaching Google or Microsoft (stubbed calendar and fetch).
 * Run: node test/test-calendar-reauth-notice.js
 */
process.env.DB_PATH = ':memory:';
process.env.MS_CLIENT_ID = 'test-client';
process.env.MS_CLIENT_SECRET = 'test-secret';
process.env.MS_REDIRECT_URI = 'http://localhost/api/v1/calendar/outlook/callback';

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp-dir.js';

// No provider is ever called: a stub that is passed wrongly must fail, not reach the network.
globalThis.fetch = async (url) => { throw new Error(`network call in a test: ${url}`); };

const db = (await import('../server/db.js')).get();
const google = await import('../server/services/google-calendar.js');
const outlook = await import('../server/services/outlook-calendar.js');
const { announceReauthNeeded } = await import('../server/services/calendar-reauth-notice.js');
const { pushService } = await import('../server/services/push.js');
const { setRestoreRunning, hasActiveExternalJobs } = await import('../server/utils/restore-state.js');

const user = (/** @type {string} */ name, /** @type {string} */ role) => Number(db.prepare(
  "INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', ?)",
).run(name, name, role).lastInsertRowid);
const adminId = user('admin', 'admin');
user('member', 'member');

/** What left the app. `reach` is what the push service answers: subscriptions delivered to. */
/** @type {any[]} */
let pushes = [];
let reach = 1;
let fail = false;
pushService.sendPushToUser = async (_db, userId, payload) => {
  if (fail) throw new Error('push service down');
  pushes.push({ userId, ...payload });
  return reach;
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

const cfg = (/** @type {string} */ key, /** @type {string} */ value) => db.prepare(
  'INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
).run(key, value);

function connectGoogle(token = 'refresh-1') {
  cfg('google_access_token', 'access');
  cfg('google_refresh_token', token);
  db.prepare("DELETE FROM sync_config WHERE key = 'google_needs_reauth'").run();
}

/** A Google client whose refresh is refused. */
/** @returns {any} */
const refusedCalendar = () => ({
  context: { _options: { auth: {
    getAccessToken: async () => {
      throw Object.assign(new Error('invalid_grant'), { response: { data: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } } });
    },
  } } },
});
const refusedGoogleSync = () => assert.rejects(google.sync({ createCalendar: refusedCalendar }), /Reconnect required/);

const refusedFetch = async () => ({
  ok: false, status: 400, headers: { get: () => null },
  json: async () => ({ error: 'invalid_grant', error_description: 'AADSTS70000 secret detail' }),
});
const outlookAccount = (/** @type {string} */ email, token = 'ms-refresh') => Number(db.prepare(
  "INSERT INTO outlook_accounts (name, email, access_token, refresh_token) VALUES (?, ?, 'expired', ?)",
).run(`Name of ${email}`, email, token).lastInsertRowid);

beforeEach(() => {
  db.exec("DELETE FROM sync_config; DELETE FROM outlook_accounts;");
  pushes = []; reach = 1; fail = false;
});

describe('Google', () => {
  it('tells each admin, and only admins, as soon as the sign-in is refused', async () => {
    cfg('language', 'de');
    connectGoogle();
    await refusedGoogleSync();
    await settle();
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].userId, adminId);
    assert.equal(pushes[0].tag, 'calendar-reauth-google');
    assert.equal(pushes[0].url, '/settings/modules/calendar-sync?section=sync-calendar');
    assert.equal(pushes[0].title, 'Kalender neu verbinden');
    assert.match(pushes[0].body, /Google Calendar.*Einstellungen > Module > Kalender-Synchronisation/);
    assert.doesNotMatch(JSON.stringify(pushes[0]), /expired or revoked|invalid_grant/);
  });

  it('says it once: not on later ticks and not on the next run', async () => {
    connectGoogle();
    await refusedGoogleSync();
    await settle();
    await announceReauthNeeded(db);
    await assert.rejects(google.sync({ createCalendar: refusedCalendar }));
    await settle();
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 1);
  });

  it('tells about a connection that was already broken before the update', async () => {
    connectGoogle();
    cfg('google_needs_reauth', '1');
    await announceReauthNeeded(db);
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 1);
  });

  it('says it once when two checks overlap', async () => {
    connectGoogle();
    cfg('google_needs_reauth', '1');
    await Promise.all([announceReauthNeeded(db), announceReauthNeeded(db)]);
    assert.equal(pushes.length, 1);
  });

  it('is armed again by reconnecting, even before the next tick saw the healthy state', async () => {
    connectGoogle('refresh-1');
    cfg('google_needs_reauth', '1');
    await announceReauthNeeded(db);
    connectGoogle('refresh-2');
    cfg('google_needs_reauth', '1');
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 2);
  });

  it('is armed again once the connection was healthy or gone', async () => {
    connectGoogle();
    cfg('google_needs_reauth', '1');
    await announceReauthNeeded(db);
    google.disconnect(db);
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 1, 'a removed connection needs no notice');
    connectGoogle();
    cfg('google_needs_reauth', '1');
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 2);
  });

  it('tries again while no admin could be reached, and stops after one was', async () => {
    connectGoogle();
    cfg('google_needs_reauth', '1');
    reach = 0;
    await announceReauthNeeded(db);
    fail = true;
    await announceReauthNeeded(db);
    fail = false; reach = 1; pushes = [];
    await announceReauthNeeded(db);
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 1);
  });

  it('a failing push leaves the sync outcome as it was', async () => {
    connectGoogle();
    fail = true;
    await refusedGoogleSync();
    await settle();
    assert.equal(/** @type {any} */ (google.getStatus(db)).needsReauth, true);
  });
});

describe('Outlook', () => {
  it('tells the admins once, without account name, address or error text', async () => {
    outlookAccount('private@example.com');
    await outlook.sync({ fetchImpl: refusedFetch });
    await settle();
    assert.equal(pushes.length, 1, 'told by the refused run itself, not only by the next tick');
    await outlook.sync({ fetchImpl: refusedFetch });
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 1);
    assert.equal(pushes[0].tag, 'calendar-reauth-outlook');
    assert.match(pushes[0].body, /Outlook/);
    assert.doesNotMatch(JSON.stringify(pushes[0]), /private|Name of|AADSTS/);
  });

  it('counts each account on its own, under one tag', async () => {
    outlookAccount('a@example.com', 'token-a');
    await outlook.sync({ fetchImpl: refusedFetch });
    await settle();
    outlookAccount('b@example.com', 'token-b');
    await outlook.sync({ fetchImpl: refusedFetch });
    await settle();
    await announceReauthNeeded(db);
    assert.deepEqual(pushes.map((p) => p.tag), ['calendar-reauth-outlook', 'calendar-reauth-outlook']);
  });
});

describe('both at once', () => {
  it('a slow push for one does not let an older look at the other repeat its notice', async () => {
    connectGoogle();
    cfg('google_needs_reauth', '1');
    const id = outlookAccount('a@example.com');
    const deliver = pushService.sendPushToUser;
    /** @type {() => void} */
    let release = () => {};
    const held = new Promise((resolve) => { release = () => resolve(undefined); });
    pushService.sendPushToUser = async (...args) => {
      if (args[2].tag === 'calendar-reauth-google') await held;
      return deliver(...args);
    };
    try {
      const first = announceReauthNeeded(db); // Outlook still healthy, Google's push hangs
      db.prepare('UPDATE outlook_accounts SET needs_reauth = 1 WHERE id = ?').run(id);
      await announceReauthNeeded(db);
      release();
      await first;
      await announceReauthNeeded(db);
    } finally {
      pushService.sendPushToUser = deliver;
    }
    assert.equal(pushes.filter((p) => p.tag === 'calendar-reauth-outlook').length, 1);
  });
});

describe('a notice that finishes late', () => {
  /** Runs `meanwhile` while the first push hangs, then lets it finish. @param {() => unknown} meanwhile */
  async function during(meanwhile) {
    const deliver = pushService.sendPushToUser;
    /** @type {() => void} */
    let release = () => {};
    const held = new Promise((resolve) => { release = () => resolve(undefined); });
    let first = true;
    pushService.sendPushToUser = async (...args) => {
      if (first) { first = false; await held; }
      return deliver(...args);
    };
    try {
      const late = announceReauthNeeded(db);
      await meanwhile();
      release();
      await late;
    } finally {
      release();
      pushService.sendPushToUser = deliver;
    }
  }
  const marks = () => db.prepare("SELECT key FROM sync_config WHERE key LIKE '%reauth_notified%'").all();

  it('does not replace the mark of a newer Google sign-in', async () => {
    connectGoogle('refresh-1');
    cfg('google_needs_reauth', '1');
    await during(async () => {
      connectGoogle('refresh-2');
      cfg('google_needs_reauth', '1');
      await announceReauthNeeded(db);
    });
    assert.equal(pushes.length, 2, 'one for each sign-in');
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 2, 'the newer one is not told about again');
  });

  it('does not replace the mark of a newer Outlook sign-in', async () => {
    const id = outlookAccount('a@example.com', 'old');
    const refuse = db.prepare('UPDATE outlook_accounts SET refresh_token = ?, needs_reauth = 1 WHERE id = ?');
    refuse.run('old', id);
    await during(async () => {
      refuse.run('new', id);
      await announceReauthNeeded(db);
    });
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 2);
  });

  it('leaves no mark for a sign-in that works again', async () => {
    connectGoogle('refresh-1');
    cfg('google_needs_reauth', '1');
    await during(() => connectGoogle('refresh-1'));
    assert.deepEqual(marks(), []);
    cfg('google_needs_reauth', '1');
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 2, 'refused once more, told once more');
  });

  it('leaves no mark for an account that was removed meanwhile', async () => {
    const id = outlookAccount('a@example.com');
    db.prepare('UPDATE outlook_accounts SET needs_reauth = 1 WHERE id = ?').run(id);
    await during(() => db.prepare('DELETE FROM outlook_accounts WHERE id = ?').run(id));
    assert.deepEqual(marks(), []);
  });
});

describe('reconnecting', () => {
  const tokens = (/** @type {string} */ refresh) => ({ access_token: 'new', refresh_token: refresh, expires_in: 1 });
  const answer = (/** @type {any} */ body, status = 200) => ({
    ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body),
  });
  /** Microsoft: the code is exchanged for `refresh`, the account is always the same one. */
  const microsoft = (/** @type {string} */ refresh) => async (/** @type {string} */ url) => {
    if (String(url).endsWith('/token')) return answer(tokens(refresh));
    return String(url).includes('/me?') ? answer({ id: 'ms-1', mail: 'a@example.com' }) : answer({ value: [] });
  };

  it('an attempt that fails says nothing new, one that works and is refused again does', async () => {
    const id = outlookAccount('a@example.com');
    db.prepare("UPDATE outlook_accounts SET ms_user_id = 'ms-1' WHERE id = ?").run(id);
    await outlook.sync({ fetchImpl: refusedFetch });
    await settle();
    assert.equal(pushes.length, 1);

    await assert.rejects(outlook.handleCallback(db, 'code', /** @type {any} */ (refusedFetch)));
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 1, 'the same connection is still the broken one');

    await outlook.handleCallback(db, 'code', /** @type {any} */ (microsoft('ms-refresh-2')));
    await outlook.sync({ fetchImpl: refusedFetch });
    await settle();
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 2);
  });
});

describe('a late refusal', () => {
  it('of the replaced Outlook sign-in leaves the new connection alone', async () => {
    const id = outlookAccount('a@example.com', 'old');
    await outlook.sync({ fetchImpl: async () => {
      // The admin reconnects while Microsoft still thinks about the old token.
      db.prepare("UPDATE outlook_accounts SET refresh_token = 'new' WHERE id = ?").run(id);
      return refusedFetch();
    } });
    await settle();
    await announceReauthNeeded(db);
    assert.deepEqual(db.prepare('SELECT needs_reauth, last_error FROM outlook_accounts').get(), { needs_reauth: 0, last_error: null });
    assert.equal(pushes.length, 0);
  });
});

describe('a restore', () => {
  it('waits for a notice on its way, and none starts while it runs', async () => {
    connectGoogle();
    cfg('google_needs_reauth', '1');
    const deliver = pushService.sendPushToUser;
    /** @type {() => void} */
    let release = () => {};
    const held = new Promise((resolve) => { release = () => resolve(undefined); });
    try {
      setRestoreRunning(true);
      await announceReauthNeeded(db);
      setRestoreRunning(false);
      assert.equal(pushes.length, 0);
      pushService.sendPushToUser = async (...args) => { await held; return deliver(...args); };
      const sent = announceReauthNeeded(db);
      assert.equal(hasActiveExternalJobs(), true);
      release();
      await sent;
    } finally {
      release();
      setRestoreRunning(false);
      pushService.sendPushToUser = deliver;
    }
    assert.equal(pushes.length, 1);
  });
});

describe('the running server', { timeout: 60_000 }, () => {
  /** Starts the server on `dbPath`, waits for its first sync tick and returns the notices it sent. */
  const pushesOfOneRun = async (/** @type {string} */ dbPath) => {
    /** @type {Record<string, string | undefined>} */
    const env = {
      ...process.env, DB_PATH: dbPath, SESSION_SECRET: 'test-reauth-notice-secret-min-32-characters',
      PORT: '0', BIND_ADDRESS: '127.0.0.1', BACKUP_ENABLED: 'false',
    };
    delete env.DB_ENCRYPTION_KEY;
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, [fileURLToPath(new URL('./helpers/reauth-notice-server.js', import.meta.url))], { env });
    const exited = new Promise((resolve) => child.once('exit', resolve));
    let output = '';
    try {
      await new Promise((resolve, reject) => {
        const read = (/** @type {Buffer} */ chunk) => { output += chunk; if (/^TICK$/m.test(output)) resolve(undefined); };
        child.stdout.on('data', read);
        child.stderr.on('data', read);
        exited.then(() => reject(new Error(`the server ended before its first tick:\n${output}`)));
      });
    } finally {
      child.kill('SIGKILL');
      await exited;
    }
    return output.match(/^PUSH .+$/gm) ?? [];
  };

  it('tells about a broken connection on its first tick, and not again after a restart', async () => {
    const dbPath = join(tempDir('yuvomi-test-reauth-'), 'yuvomi.db');
    assert.deepEqual(await pushesOfOneRun(dbPath), ['PUSH calendar-reauth-google']);
    assert.deepEqual(await pushesOfOneRun(dbPath), []);
  });
});

describe('nothing to say', () => {
  const http = (/** @type {number} */ status, /** @type {string} */ error) => Object.assign(new Error(error), { response: { status, data: { error } } });
  for (const [name, error] of /** @type {[string, Error][]} */ ([
    ['no network', Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })],
    ['a timeout', Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })],
    ['a 500', http(500, 'internal_failure')],
    ['a 503', http(503, 'backendError')],
    ['a 429', http(429, 'rate_limit_exceeded')],
  ])) {
    it(`${name} while the sign-in is renewed is no refused sign-in`, async () => {
      connectGoogle();
      const calendar = /** @type {any} */ ({ context: { _options: { auth: { getAccessToken: async () => { throw error; } } } } });
      await assert.rejects(google.sync({ createCalendar: () => calendar }));
      outlookAccount('a@example.com');
      const response = /** @type {any} */ (error).response;
      await outlook.sync({ fetchImpl: async () => {
        if (!response) throw error;
        // A gateway answers with a page, not with JSON.
        return { ok: false, status: response.status, headers: { get: () => null }, json: async () => { throw new SyntaxError('<html>'); } };
      } });
      await settle();
      await announceReauthNeeded(db);
      assert.equal(pushes.length, 0);
      assert.equal(/** @type {any} */ (google.getStatus(db)).needsReauth, false);
      assert.equal(db.prepare('SELECT needs_reauth AS n FROM outlook_accounts').get().n, 0);
    });
  }

  it('healthy connections and other sync errors stay quiet', async () => {
    connectGoogle();
    cfg('google_last_error', 'quota exceeded');
    outlookAccount('a@example.com');
    db.prepare("UPDATE outlook_accounts SET last_error = 'ENOTFOUND'").run();
    await announceReauthNeeded(db);
    assert.equal(pushes.length, 0);
  });
});
