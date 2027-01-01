/**
 * Tests: how an AI app connection ends (#4175)
 * Focus: 1. The clock: 3600 s, 60 s, 90 days unused, 365 days at the most.
 *        2. A deactivated account: its connections stay ended when it comes back.
 *        3. A restored backup, also through the CLI and with encryption: nothing
 *           that was disconnected works again, a failure stops before the swap,
 *           a backup from before migration 335 restores as before.
 *        4. The cleanup.
 * Run: npm run test:oauth-lifecycle
 */

import { test, after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { freshTestDbPath } from './tmp-db.js';
import { tempDir } from './tmp-dir.js';

const dbPath = freshTestDbPath('oauth-lifecycle');
process.env.SESSION_SECRET = 'oauth-lifecycle-test-secret-32-chars';
process.env.LOG_LEVEL = 'silent';
process.env.DB_ENCRYPTION_AUTO_KEY = 'false';

const { get, backupToFile, restoreFromFile } = await import('../server/db.js');
const { default: Database } = await import('../server/utils/sqlite-driver.js');
const { createOAuthServer } = await import('../server/oauth/http.ts');
const { createClient, listClients, revokeClient } = await import('../server/oauth/clients.ts');
const { removeExpired } = await import('../server/oauth/cleanup.ts');
const { revokeConnections } = await import('../server/oauth/revoke.ts');
const { hashKey } = await import('../server/oauth/adapter.ts');
await import('../server/auth.js'); // makes the table of the sign-ins, which a deactivation empties
const { reactivateUser, removeUser } = await import('../server/services/user-removal.js');
const { createBrowser, household, ORIGIN, pkce, startOAuthApp, ALL } = await import('./helpers/oauth-app.js');

const database = () => /** @type {any} */ (get());
const people = household(database());
process.env.BASE_URL = ORIGIN;
people.setSwitch(true);
const admin = people.addUser('admin');
const oauth = createOAuthServer({ connection: () => database() });
const app = await startOAuthApp(oauth);
after(() => app.close());
afterEach(() => mock.timers.reset());

const REDIRECT = 'https://app.example.net/callback';
const register = () => /** @type {any} */ (createClient(database(), { name: 'App', redirectUris: [REDIRECT], authMethod: 'none', createdBy: admin })).clientId;
let clientId = register(); // a restore ends it, so the tests behind one register again
const keeper = /** @type {any} */ (createClient(database(), { name: 'Keeper', redirectUris: [REDIRECT], authMethod: 'client_secret_post', createdBy: admin }));

/** @param {string} refreshToken */
const refresh = (refreshToken) => app.token({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId });
const connect = async (/** @type {number} */ userId) => {
  const { form } = await app.code({ clientId, redirectUri: REDIRECT, userId });
  const answered = await app.token(form);
  assert.equal(answered.status, 200, answered.text);
  return { tokens: answered.json, form, row: database().prepare('SELECT * FROM oauth_connections ORDER BY id DESC LIMIT 1').get() };
};
const rowOf = (/** @type {number} */ id) => database().prepare('SELECT * FROM oauth_connections WHERE id = ?').get(id);
const recordsOf = (/** @type {number} */ id) => database().prepare('SELECT COUNT(*) AS n FROM oauth_records WHERE connection_id = ?').get(id).n;
const accessToken = async (/** @type {string} */ value) => /** @type {any} */ (await oauth.currentProvider()).AccessToken.find(value);

const DAY = 24 * 60 * 60_000;
const startClock = () => {
  const start = Date.now();
  mock.timers.enable({ apis: ['Date'], now: start });
  return (/** @type {number} */ ms) => mock.timers.setTime(start + ms);
};

test('a code works for 60 seconds, an access token for an hour', async () => {
  const at = startClock();
  const late = await app.code({ clientId, redirectUri: REDIRECT, userId: admin });
  const intime = await app.code({ clientId, redirectUri: REDIRECT, userId: admin });
  at(59_000);
  const answered = await app.token(intime.form);
  assert.equal(answered.status, 200);
  at(61_000);
  assert.equal((await app.token(late.form)).status, 400);
  at(59_000 + 3_590_000);
  assert.ok(await accessToken(answered.json.access_token));
  at(59_000 + 3_601_000);
  assert.equal(await accessToken(answered.json.access_token), undefined);
});

test('90 days without a use end the connection; every refresh starts them again', async () => {
  const at = startClock();
  const { tokens, row } = await connect(admin);
  at(89 * DAY);
  const second = await refresh(tokens.refresh_token);
  assert.equal(second.status, 200);
  assert.notEqual(rowOf(row.id).last_used_at, row.last_used_at);
  at(178 * DAY);
  const third = await refresh(second.json.refresh_token);
  assert.equal(third.status, 200);
  at(178 * DAY + 90 * DAY + 1000);
  const refused = await refresh(third.json.refresh_token);
  assert.equal(refused.status, 400);
  assert.equal(refused.json.error, 'invalid_grant');
});

for (const [name, client] of /** @type {const} */ ([['a rotating', null], ['a kept', keeper]])) {
  test(`365 days after the consent it is over, whatever is refreshed: ${name} refresh token`, async () => {
    const at = startClock();
    const id = client?.clientId ?? clientId;
    /** @type {Record<string, string>} */
    const proof = client ? { client_secret: client.clientSecret } : {};
    const { form } = await app.code({ clientId: id, redirectUri: REDIRECT, userId: admin });
    let tokens = (await app.token({ ...form, ...proof })).json;
    const again = () => app.token({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: id, ...proof });
    for (const day of [80, 160, 240, 320, 364]) {
      at(day * DAY);
      const answered = await again();
      assert.equal(answered.status, 200, `day ${day}: ${answered.text}`);
      tokens = answered.json;
    }
    // The last hour: the access token ends with the connection too.
    at(365 * DAY - 10 * 60_000);
    const last = await again();
    assert.equal(last.status, 200);
    assert.ok(last.json.expires_in <= 600, String(last.json.expires_in));
    tokens = last.json;
    at(365 * DAY + 1000);
    assert.equal((await again()).status, 400);
    assert.equal(await accessToken(tokens.access_token), undefined);
  });
}

test('a deactivated account loses its connections for good, also the ones on their way', async () => {
  const person = people.addUser();
  // A row others see: the account is deactivated, not deleted.
  database().prepare("INSERT INTO notes (content, created_by) VALUES ('shared', ?)").run(person);
  const { tokens, row } = await connect(person);
  const unspent = await app.code({ clientId, redirectUri: REDIRECT, userId: person });
  const browser = createBrowser();
  const { id } = await app.open(browser, { clientId, redirectUri: REDIRECT, challenge: pkce().challenge });
  const answered = await app.decide(browser, { id, userId: person, modules: ALL });
  assert.equal(answered.status, 'approved');
  const other = await connect(admin);

  const result = removeUser(database(), person);
  assert.ok(JSON.stringify(result).includes('deactivated'), JSON.stringify(result));
  assert.ok(rowOf(row.id).revoked_at);
  assert.equal(recordsOf(row.id), 0);
  assert.equal(database().prepare("SELECT COUNT(*) AS n FROM oauth_records WHERE kind = 'Interaction' AND id_hash = ?").get(hashKey(String(id))).n, 0, 'an answered request that was not picked up');
  assert.equal(database().prepare('SELECT COUNT(*) AS n FROM oauth_connections WHERE user_id = ? AND revoked_at IS NULL').get(person).n, 0);

  assert.equal(reactivateUser(database(), person), 'reactivated');
  people.allow(person);
  assert.equal((await refresh(tokens.refresh_token)).status, 400);
  assert.equal(await accessToken(tokens.access_token), undefined);
  assert.equal((await app.token(unspent.form)).status, 400);
  assert.equal((await app.resume(browser, answered.redirectTo)).code, null, 'the answered request is gone too');
  assert.ok(rowOf(row.id).revoked_at);
  assert.equal(rowOf(other.row.id).revoked_at, null, 'nobody else is touched');
  assert.equal((await refresh(other.tokens.refresh_token)).status, 200);
});

test('a deleted account takes its connections and their records with it', async () => {
  const person = people.addUser();
  const { tokens, row } = await connect(person);
  removeUser(database(), person);
  assert.equal(rowOf(row.id), undefined);
  assert.equal(recordsOf(row.id), 0);
  assert.equal((await refresh(tokens.refresh_token)).status, 400);
});

const dir = tempDir('oauth-restore');
const leftovers = () => readdirSync(path.dirname(dbPath)).filter((name) => name.startsWith(`${path.basename(dbPath)}.restore-tmp`));

test('connect, back up, disconnect, restore: it stays disconnected', async () => {
  const { tokens, row } = await connect(admin);
  const kept = await connect(admin);
  const backup = path.join(dir, 'connected.db');
  await backupToFile(backup);
  revokeConnections(database(), { connectionId: row.id });
  await restoreFromFile(backup);
  assert.ok(rowOf(row.id).revoked_at, 'the backup knew it as connected');
  assert.equal((await refresh(tokens.refresh_token)).status, 401, 'the app is revoked as well');
  // Not only because of that: with the app registered as before, its token is refused too.
  database().prepare('UPDATE oauth_clients SET revoked_at = NULL WHERE client_id = ?').run(clientId);
  const refused = await refresh(tokens.refresh_token);
  assert.equal(refused.status, 400);
  assert.equal(refused.json.error, 'invalid_grant');
  // Which ones were ended after the backup cannot be told, so all of them are.
  assert.ok(rowOf(kept.row.id).revoked_at);
  assert.equal((await refresh(kept.tokens.refresh_token)).status, 400);
  assert.equal(database().prepare('SELECT COUNT(*) AS n FROM oauth_records').get().n, 0);
  assert.deepEqual(leftovers(), []);
  assert.equal(database().pragma('journal_mode', { simple: true }), 'wal');
  // Registered again, connecting works.
  clientId = register();
  assert.equal((await refresh((await connect(admin)).tokens.refresh_token)).status, 200);
});

test('a restored backup brings no registered app back, whether it was revoked since or not', async () => {
  const leaked = /** @type {any} */ (createClient(database(), { name: 'Leaked', redirectUris: [REDIRECT], authMethod: 'client_secret_post', createdBy: admin }));
  const kept = register();
  const backup = path.join(dir, 'apps.db');
  await backupToFile(backup);
  revokeClient(database(), leaked.id);
  household(database()).setSwitch(false);
  await restoreFromFile(backup);
  assert.deepEqual(listClients(database()).filter((client) => client.revokedAt === null).map((client) => client.name), []);
  // The switch is a setting like any other and comes from the backup.
  assert.equal(database().prepare("SELECT value FROM sync_config WHERE key = 'ai_connect_enabled'").get().value, '1');
  for (const id of [leaked.clientId, kept]) {
    assert.equal((await app.open(createBrowser(), { clientId: id, redirectUri: REDIRECT, challenge: pkce().challenge })).id, null);
  }
  const answer = await app.token({ grant_type: 'refresh_token', refresh_token: 'x', client_id: leaked.clientId, client_secret: leaked.clientSecret });
  assert.equal(answer.status, 401);
  clientId = register();
});

for (const table of ['oauth_connections', 'oauth_clients']) {
  test(`a failure while ending ${table} stops the restore before the swap`, async () => {
    const backup = path.join(dir, `stubborn-${table}.db`);
    await connect(admin);
    await backupToFile(backup);
    const file = new Database(backup);
    file.exec(`CREATE TRIGGER stubborn BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, 'stubborn'); END`);
    file.close();
    database().prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('oauth_probe', ?)").run(table);
    await assert.rejects(restoreFromFile(backup), /stubborn/);
    assert.equal(database().prepare("SELECT value FROM sync_config WHERE key = 'oauth_probe'").get().value, table, 'the old database is still in place');
    assert.deepEqual(leftovers(), []);
  });
}

test('a backup from before migration 335 restores as before', async () => {
  const backup = path.join(dir, 'old.db');
  await backupToFile(backup);
  const file = new Database(backup);
  file.exec('DROP TABLE oauth_records; DROP TABLE oauth_connections; DROP TABLE oauth_clients; DROP TABLE oauth_signing_key;');
  // Every later migration goes too, with what it made: 336 brought the tables and triggers of the schedule plans.
  file.exec('DROP TRIGGER trg_schedule_entry_times_override_retyped; DROP TRIGGER trg_schedule_entry_times_extra_retyped;');
  for (const table of ['entry_times', 'day_changes', 'plan_items', 'plan_periods', 'plan_blocks', 'plans', 'subjects']) file.exec(`DROP TABLE schedule_${table}`);
  file.exec('DELETE FROM schema_migrations WHERE version >= 335');
  file.close();
  await restoreFromFile(backup);
  assert.equal(database().prepare('SELECT COUNT(*) AS n FROM oauth_connections').get().n, 0);
  assert.deepEqual(leftovers(), []);
  const next = /** @type {any} */ (createClient(database(), { name: 'App', redirectUris: [REDIRECT], authMethod: 'none', createdBy: admin }));
  assert.ok((await app.code({ clientId: next.clientId, redirectUri: REDIRECT, userId: admin })).code, 'with a new signing key');
});

test('the restore script ends them as well, from a plain and from an encrypted backup', async () => {
  const run = (/** @type {string} */ from, /** @type {string} */ target) => promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('../scripts/restore-backup.js', import.meta.url)), from,
  ], { cwd: dir, env: { ...process.env, DB_PATH: target, DB_ENCRYPTION_KEY: KEY, LOG_LEVEL: 'error' } });
  const KEY = 'oauth-lifecycle-database-key';
  const open = (/** @type {string} */ file) => {
    const connection = /** @type {any} */ (new Database(file));
    connection.pragma("cipher = 'sqlcipher'");
    connection.pragma(`key="x'${Buffer.from(KEY).toString('hex')}'"`);
    return connection;
  };
  const state = (/** @type {string} */ file) => {
    const connection = open(file);
    const answer = connection.prepare('SELECT COUNT(*) AS connections, SUM(revoked_at IS NULL) AS open, (SELECT COUNT(*) FROM oauth_records) AS records, (SELECT COUNT(*) FROM oauth_clients WHERE revoked_at IS NULL) AS apps FROM oauth_connections').get();
    connection.close();
    return answer;
  };
  // One row, whatever ran before.
  database().prepare(`INSERT INTO oauth_connections (user_id, client_id, client_name, redirect_host, scopes, grant_hash)
    VALUES (?, 'c', 'c', 'h', '[]', ?)`).run(admin, hashKey('cli'));
  register();
  const plain = path.join(dir, 'plain.db');
  await backupToFile(plain);
  const first = path.join(tempDir('oauth-cli-a'), 'first.db');
  await run(plain, first);
  const after1 = state(first);
  assert.ok(after1.connections >= 1);
  assert.deepEqual([after1.open, after1.records, after1.apps], [0, 0, 0]);

  const connection = open(first);
  connection.exec("UPDATE oauth_connections SET revoked_at = NULL; UPDATE oauth_clients SET revoked_at = NULL; INSERT INTO oauth_records (kind, id_hash, payload, expires_at) VALUES ('Grant', 'x', '{}', 9999999999)");
  connection.pragma('journal_mode = DELETE');
  connection.close();
  const second = path.join(tempDir('oauth-cli-b'), 'second.db');
  await run(first, second);
  const after2 = state(second);
  assert.deepEqual([after2.connections, after2.open, after2.records, after2.apps], [after1.connections, 0, 0, 0]);
  assert.ok(existsSync(first));
});

test('the cleanup removes what is over and keeps what still says something', async () => {
  const at = startClock();
  const next = /** @type {any} */ (createClient(database(), { name: 'App', redirectUris: [REDIRECT], authMethod: 'none', createdBy: admin }));
  const flow = { clientId: next.clientId, redirectUri: REDIRECT, userId: admin };
  const used = await app.code(flow);
  const tokens = (await app.token(used.form)).json;
  const usedRow = database().prepare('SELECT * FROM oauth_connections ORDER BY id DESC LIMIT 1').get();
  await app.code(flow); // the app never comes for its token
  const unusedRow = database().prepare('SELECT * FROM oauth_connections ORDER BY id DESC LIMIT 1').get();
  await app.open(createBrowser(), { ...flow, challenge: pkce().challenge });
  const kinds = () => Object.fromEntries(database().prepare('SELECT kind, COUNT(*) AS n FROM oauth_records GROUP BY kind').all().map((/** @type {any} */ r) => [r.kind, r.n]));

  const refreshWith = (/** @type {string} */ value) => app.token({ grant_type: 'refresh_token', refresh_token: value, client_id: next.clientId });
  assert.equal((await refreshWith(tokens.refresh_token)).status, 200);
  removeExpired(database());
  assert.equal(kinds().Interaction, 1);
  at(2 * 60 * 60_000);
  removeExpired(database());
  assert.deepEqual(kinds(), { Grant: 1, RefreshToken: 2 });
  assert.equal(rowOf(unusedRow.id), undefined);
  assert.equal(rowOf(usedRow.id).revoked_at, null);
  // The used refresh token is still known, so using it again counts as theft.
  assert.equal((await refreshWith(tokens.refresh_token)).status, 400);
  assert.ok(rowOf(usedRow.id).revoked_at);
});
