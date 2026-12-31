/**
 * Test: the personal daily summary (#3798)
 * Purpose: a member switches it on, chooses the time, and gets today's events and
 *          the tasks due today once a day: in their language, on the household's
 *          clock, with nothing they could not open in the app, and never through a
 *          channel the household shares.
 * Run: npm run test:medication-scheduler (the other scheduler that sends without `reminders` rows)
 */
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreferencesApp, PUSH_PREFIX } from './preferences-app.js';

const dbmod = await import('../server/db.js');
const { processDailySummaries } = await import('../server/services/daily-summary.ts');
const { runDuePushes } = await import('../server/services/push-scheduler.js');
const { buildRouter } = await import('../server/routes/push.js');
const { removeUser } = await import('../server/services/user-removal.js');
const db = dbmod.get();

db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('household_timezone', 'Europe/Berlin')").run();

/** @param {string} name @param {{ role?: string }} [options] */
function user(name, { role = 'member' } = {}) {
  return Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', ?)")
    .run(name, name, role).lastInsertRowid);
}
let serial = 0;
const freshUser = () => user(`person${serial += 1}`);

/** @param {string} title @param {string} start @param {Record<string, any>} [more] */
function event(title, start, { by = AUTHOR, visibility = 'all', end = null, allDay = 0, rule = null, people = [] } = {}) {
  const id = Number(db.prepare(`INSERT INTO calendar_events
    (title, start_datetime, end_datetime, all_day, created_by, visibility, recurrence_rule) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(title, start, end, allDay, by, visibility, rule).lastInsertRowid);
  for (const person of people) db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, person);
  return id;
}
/** @param {string} title @param {string | null} due @param {Record<string, any>} [more] */
function task(title, due, { by = AUTHOR, visibility = 'all', status = 'open', archived = null, people = [] } = {}) {
  const id = Number(db.prepare(`INSERT INTO tasks (title, due_date, created_by, visibility, status, archived_at)
    VALUES (?, ?, ?, ?, ?, ?)`).run(title, due, by, visibility, status, archived).lastInsertRowid);
  for (const person of people) db.prepare('INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)').run(id, person);
  return id;
}
const AUTHOR = user('author', { role: 'admin' });

function clear() {
  for (const table of ['calendar_events', 'tasks', 'daily_summary_settings', 'push_subscriptions', 'access_permissions']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  db.prepare("DELETE FROM sync_config WHERE key IN ('disabled_modules', 'time_format', 'language')").run();
}
/** @param {number} userId @param {Record<string, any>} [more] */
function switchOn(userId, { time = '07:00', locale = 'de', lastDay = null } = {}) {
  db.prepare('INSERT INTO daily_summary_settings (user_id, enabled, send_time, locale, last_day) VALUES (?, 1, ?, ?, ?)')
    .run(userId, time, locale, lastDay);
}

/** What went out. @param {{ channels?: any[], pushAnswer?: () => number }} [options] */
function outlets({ channels = [], pushAnswer = () => 1 } = {}) {
  /** @type {{ userId: number, payload: any }[]} */
  const pushed = [];
  /** @type {{ channel: any, payload: any }[]} */
  const channelled = [];
  return {
    pushed,
    channelled,
    pushService: { async sendPushToUser(/** @type {any} */ _db, /** @type {number} */ userId, /** @type {any} */ payload) { pushed.push({ userId, payload }); return pushAnswer(); } },
    channelStore: { listEnabledChannelsForUser: () => channels },
    providers: { gotify: { async send(/** @type {any} */ sent) { channelled.push(sent); } } },
  };
}
// 15 June 2026, 07:05 in Berlin is 05:05 UTC.
const AT_0705 = new Date('2026-06-15T05:05:00Z');
const TODAY = '2026-06-15';
/** @param {any} out @param {Date} [now] */
const run = (out, now = AT_0705) => processDailySummaries(db, { ...out, now });

test('today\'s events and the tasks due today arrive as one message, events by time', async () => {
  clear();
  const me = freshUser();
  switchOn(me);
  event('Training', `${TODAY}T18:00`);
  event('Zahnarzt', `${TODAY}T09:30`);
  event('Ferien', TODAY, { allDay: 1 });
  event('Morgen erst', '2026-06-16T09:00');
  task('Müll rausbringen', TODAY);
  task('Überfällig', '2026-06-14');
  task('Morgen fällig', '2026-06-16');
  task('Erledigt', TODAY, { status: 'done' });
  task('Archiviert', TODAY, { archived: '2026-06-01T00:00:00Z' });
  const out = outlets();
  await run(out);
  assert.equal(out.pushed.length, 1);
  assert.equal(out.pushed[0].userId, me);
  const { payload } = out.pushed[0];
  assert.equal(payload.title, 'Tagesübersicht');
  assert.equal(payload.body, 'Ferien\n09:30 Zahnarzt\n18:00 Training\nAufgaben: Müll rausbringen');
  assert.equal(payload.url, '/');
  assert.equal(payload.tag, `daily-summary-${TODAY}`);
});

test('a series, an imported instant and an event that began yesterday are read on the household clock', async () => {
  clear();
  switchOn(freshUser());
  event('Wochentreffen', '2026-06-01T10:00', { rule: 'FREQ=WEEKLY' });
  event('Aus dem Abgleich', `${TODAY}T12:00:00Z`);
  event('Spät am Abend', `${TODAY}T21:30:00Z`);
  event('Schon morgen', `${TODAY}T22:30:00Z`);
  event('Reise', '2026-06-14T18:00', { end: '2026-06-16T12:00' });
  const out = outlets();
  await run(out);
  assert.equal(out.pushed[0].payload.body, 'Reise\n10:00 Wochentreffen\n14:00 Aus dem Abgleich\n23:30 Spät am Abend');
});

test('west of UTC an evening event of today is not lost', async () => {
  clear();
  switchOn(freshUser());
  db.prepare("UPDATE sync_config SET value = 'America/Los_Angeles' WHERE key = 'household_timezone'").run();
  try {
    event('Kino', '2026-06-16T03:00:00Z'); // 20:00 on the 15th
    const out = outlets();
    await run(out, new Date('2026-06-15T14:05:00Z'));
    assert.equal(out.pushed[0]?.payload.body, '20:00 Kino');
  } finally {
    db.prepare("UPDATE sync_config SET value = 'Europe/Berlin' WHERE key = 'household_timezone'").run();
  }
});

test('what is already over is left out, so an evening summary does not list the morning', async () => {
  clear();
  switchOn(freshUser(), { time: '17:00' });
  event('Vorbei', `${TODAY}T09:00`, { end: `${TODAY}T10:00` });
  event('Kommt noch', `${TODAY}T19:00`);
  const out = outlets();
  await run(out, new Date('2026-06-15T15:01:00Z'));
  assert.equal(out.pushed[0].payload.body, '19:00 Kommt noch');
});

test('it carries what is mine or nobody\'s, and nothing I may not see', async () => {
  clear();
  const me = freshUser();
  const other = freshUser();
  switchOn(me);
  event('Meins', `${TODAY}T09:00`, { people: [me] });
  event('Von allen', `${TODAY}T10:00`);
  event('Nur anderer', `${TODAY}T11:00`, { people: [other] });
  event('Privat', `${TODAY}T12:00`, { by: other, visibility: 'private' });
  event('Beteiligte', `${TODAY}T13:00`, { by: other, visibility: 'assignees', people: [other] });
  task('Meine Aufgabe', TODAY, { people: [other, me] });
  task('Fremde Aufgabe', TODAY, { people: [other] });
  task('Private Aufgabe', TODAY, { by: other, visibility: 'private' });
  const out = outlets();
  await run(out);
  assert.equal(out.pushed[0].payload.body, '09:00 Meins\n10:00 Von allen\nAufgaben: Meine Aufgabe');
});

test('an imported occurrence of a birthday goes to the people the birthday names, or to all (#4030)', async () => {
  clear();
  const [me, other] = [freshUser(), freshUser()];
  switchOn(me);
  const day = TODAY.replaceAll('-', '');
  for (const [name, people] of /** @type {[string, number[]][]} */ ([['Meine Feier', [me]], ['Fremde Feier', [other]], ['Feier', []]])) {
    const series = event(name, `2000-01-01T00:00`, { people });
    const occurrence = event(name, `${TODAY}T10:00`);
    const link = db.prepare("UPDATE calendar_events SET external_source = 'google', external_calendar_id = ? WHERE id = ?");
    link.run(`g${series}`, series);
    link.run(`g${series}_${day}`, occurrence);
    const birthday = db.prepare("INSERT INTO birthdays (name, birth_date, calendar_event_id, created_by) VALUES (?, '2000-01-01', ?, ?)").run(name, series, AUTHOR).lastInsertRowid;
    for (const person of people) db.prepare('INSERT INTO birthday_people (birthday_id, user_id) VALUES (?, ?)').run(birthday, person);
  }
  const out = outlets();
  await run(out);
  db.prepare('DELETE FROM birthdays').run();
  assert.equal(out.pushed[0].payload.body, '10:00 Meine Feier\n10:00 Feier');
});

test('a module that is off or denied to the member stays out', async () => {
  clear();
  const me = freshUser();
  switchOn(me);
  event('Termin', `${TODAY}T09:00`);
  task('Aufgabe', TODAY);
  db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', 'tasks', 'none')`).run(String(me));
  const denied = outlets();
  await run(denied);
  assert.equal(denied.pushed[0].payload.body, '09:00 Termin');

  db.prepare('UPDATE daily_summary_settings SET last_day = NULL').run();
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('disabled_modules', '[\"calendar\"]')").run();
  const off = outlets();
  await run(off);
  assert.equal(off.pushed.length, 0, 'calendar off and tasks denied: nothing is left to say');
});

test('a day with nothing in it stays silent', async () => {
  clear();
  switchOn(freshUser());
  const out = outlets();
  await run(out);
  assert.equal(out.pushed.length, 0);
});

test('once a day: not again on the next tick or after a restart, and again the next day', async () => {
  clear();
  switchOn(freshUser());
  event('Täglich', '2026-06-01T09:00', { rule: 'FREQ=DAILY' });
  const out = outlets();
  await Promise.all([run(out), run(out)]);
  await run(out, new Date('2026-06-15T05:06:00Z'));
  assert.equal(out.pushed.length, 1);
  await run(out, new Date('2026-06-16T05:00:00Z'));
  assert.equal(out.pushed.length, 2);
});

test('not before its time, caught up for three hours after an outage, not later', async () => {
  clear();
  const me = freshUser();
  switchOn(me);
  event('Abendessen', `${TODAY}T20:00`);
  const out = outlets();
  await run(out, new Date('2026-06-15T04:59:00Z'));
  assert.equal(out.pushed.length, 0, '06:59');
  await run(out, new Date('2026-06-15T08:01:00Z'));
  assert.equal(out.pushed.length, 0, '10:01');
  await run(out, new Date('2026-06-15T08:00:00Z'));
  assert.equal(out.pushed.length, 1, '10:00');
});

test('it speaks the member\'s language and the household\'s time format', async () => {
  clear();
  const fr = freshUser();
  switchOn(fr, { locale: 'fr' });
  const none = freshUser();
  switchOn(none, { locale: null });
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('time_format', '12h'), ('language', 'en')").run();
  event('Dentist', `${TODAY}T15:30`);
  task('Bins', TODAY);
  const out = outlets();
  await run(out);
  const bodyOf = (/** @type {number} */ id) => out.pushed.find((sent) => sent.userId === id)?.payload.body;
  assert.equal(bodyOf(fr), '3:30 PM Dentist\nTâches: Bins');
  assert.equal(bodyOf(none), '3:30 PM Dentist\nTasks: Bins', 'without a stored language the household\'s');
});

test('a long day is cut to a readable message', async () => {
  clear();
  switchOn(freshUser());
  for (let i = 0; i < 12; i += 1) event(`Termin ${i} ${'x'.repeat(200)}`, `${TODAY}T${String(8 + i).padStart(2, '0')}:00`);
  for (let i = 0; i < 12; i += 1) task(`Aufgabe ${i}`, TODAY);
  const out = outlets();
  await run(out);
  const lines = out.pushed[0].payload.body.split('\n');
  assert.equal(lines.length, 8);
  assert.equal(lines[6], '+6');
  assert.match(lines[7], /^Aufgaben: Aufgabe 0, .*Aufgabe 5, \+6$/);
  assert.ok(Buffer.byteLength(JSON.stringify(out.pushed[0].payload)) < 2000);
});

test('own channels get it, a channel the household shares never does', async () => {
  clear();
  switchOn(freshUser());
  event('Zahnarzt', `${TODAY}T09:30`);
  const out = outlets({
    channels: [
      { id: 1, provider: 'gotify', name: 'own', scope: 'user' },
      { id: 2, provider: 'gotify', name: 'household', scope: 'household' },
      { id: 3, provider: 'gotify', name: 'unknown' },
    ],
  });
  await run(out);
  assert.deepEqual(out.channelled.map(({ channel }) => channel.id), [1]);
});

test('a failed delivery is tried again, three times in all', async () => {
  clear();
  const me = freshUser();
  switchOn(me);
  db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/x', 'p', 'a')").run(me);
  event('Zahnarzt', `${TODAY}T09:30`);
  const out = outlets({ pushAnswer: () => 0 });
  await run(out);
  await run(out, new Date('2026-06-15T05:06:00Z'));
  assert.equal(out.pushed.length, 1, 'a minute later is too early');
  for (const minute of ['10', '15', '20', '25']) await run(out, new Date(`2026-06-15T05:${minute}:00Z`));
  assert.equal(out.pushed.length, 3, 'at :05, :10 and :15, not in between and not after');
});

// The session store creates its table itself, outside the migrations.
db.exec('CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, sess TEXT NOT NULL, expired_at TEXT)');

test('whoever is removed, switches it off or takes a channel away while a delivery hangs gets nothing more', async () => {
  const own = [
    { id: 1, provider: 'gotify', name: 'phone', scope: 'user' },
    { id: 2, provider: 'gotify', name: 'tablet', scope: 'user' },
  ];
  /** @param {(ids: { first: number, second: number, out: any }) => void} meanwhile */
  const duringFirstPush = async (meanwhile) => {
    clear();
    const [first, second] = [freshUser(), freshUser()];
    switchOn(first);
    switchOn(second);
    event('Zahnarzt', `${TODAY}T09:30`);
    const out = outlets({ channels: own });
    const send = out.pushService.sendPushToUser;
    out.pushService.sendPushToUser = async (...args) => {
      if (!out.pushed.length) meanwhile({ first, second, out });
      return send(...args);
    };
    await run(out);
    return { first, second, out };
  };

  const removed = await duringFirstPush(({ first, second }) => {
    removeUser(/** @type {any} */ (db), first);
    removeUser(/** @type {any} */ (db), second);
  });
  assert.deepEqual(removed.out.pushed.map(({ userId }) => userId), [removed.first], 'only the push that was already under way');
  assert.equal(removed.out.channelled.length, 0);

  const off = await duringFirstPush(({ second }) => {
    db.prepare('UPDATE daily_summary_settings SET enabled = 0 WHERE user_id = ?').run(second);
  });
  assert.deepEqual(off.out.pushed.map(({ userId }) => userId), [off.first]);
  assert.equal(off.out.channelled.length, 2);

  const gone = await duringFirstPush(({ out }) => { out.channelStore.listEnabledChannelsForUser = () => own.slice(1); });
  assert.deepEqual(gone.out.channelled.map(({ channel }) => channel.id), [2, 2], 'the channel that is gone gets nothing');
});

test('channels of one member that cannot be read do not keep the others from their summary', async () => {
  clear();
  const [first, second] = [freshUser(), freshUser()];
  switchOn(first);
  switchOn(second);
  event('Zahnarzt', `${TODAY}T09:30`);
  const out = outlets();
  out.channelStore.listEnabledChannelsForUser = (/** @type {any} */ ...[userId]) => {
    if (userId === first) throw new Error('unreadable');
    return [];
  };
  await run(out);
  await run(out, new Date('2026-06-15T05:15:00Z'));
  assert.deepEqual(out.pushed.map(({ userId }) => userId), [first, second], 'each once: the push of the first one arrived');
});

test('a full calendar of others does not hide what is mine later today', async () => {
  clear();
  const [me, other] = [freshUser(), freshUser()];
  switchOn(me);
  for (let i = 0; i < 205; i += 1) event(`Fremd ${i}`, `${TODAY}T08:00`, { people: [other] });
  event('Meins', `${TODAY}T18:00`, { people: [me] });
  const out = outlets();
  await run(out);
  assert.equal(out.pushed[0]?.payload.body, '18:00 Meins');
});

test('switched off again it stays silent', async () => {
  clear();
  const me = freshUser();
  switchOn(me);
  event('Zahnarzt', `${TODAY}T09:30`);
  db.prepare('UPDATE daily_summary_settings SET enabled = 0 WHERE user_id = ?').run(me);
  const out = outlets();
  await run(out);
  assert.equal(out.pushed.length, 0);
});

test('a very long title is shortened, without breaking a character', async () => {
  clear();
  switchOn(freshUser());
  event('🎂'.repeat(100), TODAY, { allDay: 1 });
  const out = outlets();
  await run(out);
  assert.equal(out.pushed[0].payload.body, `${'🎂'.repeat(77)}...`);
});

test('a former member gets nothing', async () => {
  clear();
  const me = freshUser();
  switchOn(me);
  event('Zahnarzt', `${TODAY}T09:30`);
  db.prepare("UPDATE users SET deactivated_at = '2026-06-01T00:00:00Z' WHERE id = ?").run(me);
  const out = outlets();
  await run(out);
  assert.equal(out.pushed.length, 0);
});

test('the push scheduler runs it', async () => {
  clear();
  switchOn(freshUser());
  event('Zahnarzt', `${TODAY}T09:30`);
  const out = outlets();
  await runDuePushes(/** @type {any} */ ({ ...out, now: AT_0705 }));
  assert.equal(out.pushed.length, 1);
});

// ── the setting ────────────────────────────────────────────────────────────

let actor = AUTHOR;
let clock = AT_0705;
const app = await createPreferencesApp({
  mount: ['preferences'],
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
    req.authUserId = actor;
    req.authRole = 'member';
    req.authMethod = 'session';
    req.session = { userId: actor, role: 'member' };
    req.sessionModuleAccess = null;
    req.authScopes = null;
    next();
  },
  after: [[PUSH_PREFIX, buildRouter({ database: db, now: () => clock })]],
});
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.on('listening', resolve));
test.after(() => { server.close(); });
/** @param {string} method @param {unknown} [body] */
async function call(method, body) {
  const res = await fetch(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}${PUSH_PREFIX}/daily-summary`, {
    method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: /** @type {any} */ (await res.json()) };
}
const stored = (/** @type {number} */ id) => /** @type {any} */ (db.prepare('SELECT * FROM daily_summary_settings WHERE user_id = ?').get(id));

test('it is off by default, and a member changes only their own', async () => {
  clear();
  actor = freshUser();
  assert.deepEqual(await call('GET'), { status: 200, body: { data: { enabled: false, time: '07:00', locale: null } } });
  assert.deepEqual(await call('PUT', { enabled: true, time: '06:15', locale: 'fr' }),
    { status: 200, body: { data: { enabled: true, time: '06:15', locale: 'fr' } } });
  assert.deepEqual((await call('PUT', { time: '08:00' })).body.data, { enabled: true, time: '08:00', locale: 'fr' }, 'the rest stays');
  actor = freshUser();
  assert.equal((await call('GET')).body.data.enabled, false);
});

test('a new language on a device follows only where a summary was set up', async () => {
  clear();
  actor = freshUser();
  await call('PUT', { locale: 'it' });
  assert.equal(stored(actor), undefined, 'a language alone sets nothing up');
  await call('PUT', { enabled: true, locale: 'fr' });
  await call('PUT', { locale: 'it' });
  assert.equal(stored(actor).locale, 'it');
});

test('a time that has passed today starts tomorrow, a later one today, and never twice a day', async () => {
  clear();
  actor = freshUser();
  clock = new Date('2026-06-15T06:00:00Z'); // 08:00
  event('Täglich', '2026-06-01T20:00', { rule: 'FREQ=DAILY' });
  await call('PUT', { enabled: true, time: '07:00', locale: 'de' });
  const out = outlets();
  await run(out, new Date('2026-06-15T06:01:00Z'));
  assert.equal(out.pushed.length, 0, 'switched on at 08:00 for 07:00: nothing right away');
  await run(out, new Date('2026-06-16T05:00:00Z'));
  assert.equal(out.pushed.length, 1);
  clock = new Date('2026-06-16T05:30:00Z');
  await call('PUT', { time: '09:00' });
  await run(out, new Date('2026-06-16T07:00:00Z'));
  assert.equal(out.pushed.length, 1, 'today\'s was already sent');

  actor = freshUser();
  await call('PUT', { enabled: true, time: '08:00', locale: 'de' });
  await run(out, new Date('2026-06-16T06:00:00Z'));
  assert.equal(out.pushed.length, 2, 'a time still ahead counts today');
  clock = AT_0705;
});

test('switched on after the preset time, a later time chosen next still counts today', async () => {
  clear();
  actor = freshUser();
  event('Täglich', '2026-06-01T20:00', { rule: 'FREQ=DAILY' });
  clock = new Date('2026-06-15T06:00:00Z'); // 08:00
  await call('PUT', { enabled: true, locale: 'de' });
  await call('PUT', { time: '09:00' });
  const out = outlets();
  await run(out, new Date('2026-06-15T06:01:00Z'));
  assert.equal(out.pushed.length, 0);
  await run(out, new Date('2026-06-15T07:00:00Z'));
  assert.equal(out.pushed.length, 1, 'the switch comes before the time: nothing was sent yet today');
  clock = new Date('2026-06-15T07:30:00Z');
  await call('PUT', { time: '07:00' });
  await call('PUT', { time: '10:00' });
  await run(out, new Date('2026-06-15T08:00:00Z'));
  assert.equal(out.pushed.length, 1, 'back and forth never brings a second one');
  clock = AT_0705;
});

test('the schema refuses a time that is none and a language the app does not have', async () => {
  clear();
  actor = freshUser();
  for (const body of [{ time: '24:00' }, { time: '7:00' }, { enabled: 'yes' }, { locale: 'xx' }, {}]) {
    const res = await call('PUT', body);
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal(stored(actor), undefined);
});

test('deactivating an account removes the setting', () => {
  clear();
  const me = freshUser();
  switchOn(me);
  task('Eine Spur', null, { by: me });
  // The session store creates its table, not a migration.
  assert.equal(removeUser(/** @type {any} */ (db), me).outcome, 'deactivated');
  assert.equal(stored(me), undefined);
});
