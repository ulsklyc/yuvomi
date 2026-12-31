/**
 * Modul: Tasks-Routen (Härtung)
 * Zweck: End-to-End über den echten Router - die zuvor ungetesteten
 *        Zweige: PUT /:id (Vollupdate inkl. Zuweisungs-Replace, Punkte-Clamp,
 *        Sichtbarkeit, Housekeeping-/Reward-Kopplung), GET /meta/options,
 *        Kategorie-Umbenennen/Löschen (404/400/409), Listen-Filter, POST-
 *        Verschachtelung (Parent-404, Tiefenlimit), PATCH-Status (400/404),
 *        DELETE (404). Die Feature-Suiten (recurrence, multi-assignment,
 *        visibility, task-documents) decken andere Aspekte ab; hier geht es um
 *        die Route-/Validierungs-Schicht.
 * Ausführen: npm run test:tasks-routes
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import Database from 'better-sqlite3-multiple-ciphers';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'tasks-routes-test-secret';

const { MIGRATIONS, get, _setTestDatabase } = await import('../server/db.js');
const { createTasksApp } = await import('./tasks-app.js');
const { pushService } = await import('../server/services/push.js');
const { default: remindersRouter } = await import('../server/routes/reminders.js');
const { processDueNotifications } = await import('../server/services/notifications.js');
const { createNotificationChannelStore } = await import('../server/services/notification-channels.js');
const { upsertTask } = await import('../server/services/caldav-reminders-sync.js');
const { parseVTODO } = await import('../server/services/ics-parser.js');
const { pendingCreations, processPendingCreations, todoUidFor } =
  await import('../server/services/caldav-todo-outbound.js');

const moduleDatabase = get();
const db = buildMigratedDatabase(MIGRATIONS);
_setTestDatabase(db);
moduleDatabase.close();

function applyMigration(database, migration) {
  if (typeof migration.up === 'function') migration.up(database);
  else database.exec(migration.up);
  if (typeof migration.afterUp === 'function') migration.afterUp(database);
  database.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)')
    .run(migration.version, migration.description);
}

function buildMigratedDatabase(migrations) {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      description TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    )
  `);
  for (const migration of migrations) applyMigration(database, migration);
  return database;
}

function seedUser(prefix, role = 'member') {
  return db.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES (?, ?, 'hash', '#007AFF', ?)
  `).run(`${prefix}-${randomUUID()}`, prefix, role).lastInsertRowid;
}

const ALICE = seedUser('alice', 'admin');
const BOB   = seedUser('bob', 'member');
const WORKER = seedUser('worker', 'member');
// Housekeeping-Kraft: muss aus /meta/options-Nutzern ausgeschlossen werden.
db.prepare('INSERT INTO housekeeping_workers (user_id, daily_rate) VALUES (?, 0)').run(WORKER);

// Aktueller Akteur (Middleware liest ihn zur Request-Zeit).
/** @type {{ id: any, role: string, authMethod?: string }} */
let actor = { id: ALICE, role: 'admin' };
const app = await createTasksApp({
  // Die Erinnerungen fuer die Messung von „Rueckgaengig" (#2705), hinter dem
  // Anmelde-Ersatz, vor dem Fehlerbehandler.
  after: [['/api/v1/reminders', remindersRouter]],
  auth: (req, _res, next) => {
    req.authUserId = actor.id;
    req.authRole = actor.role;
    if (actor.authMethod) req.authMethod = actor.authMethod;
    req.session = { userId: actor.id, role: actor.role };
    next();
  },
});
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/api/v1/tasks`;
const remindersBase = base.replace(/\/tasks$/, '/reminders');

test.after(() => { server.close(); db.close(); });

async function call(method, path, { as, body } = {}) {
  if (as) actor = as;
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

// Eine gültige Kategorie fixieren (aus den migrierten Defaults).
/** @type {string} */
let CATEGORY;
test('setup: Default-Kategorien vorhanden', async () => {
  const r = await call('GET', '/categories', { as: { id: ALICE, role: 'admin' } });
  assert.equal(r.status, 200);
  assert.ok(r.body.data.length >= 2);
  CATEGORY = r.body.data[0].key;
});

// --------------------------------------------------------
// POST: Punkte-Clamp, Verschachtelung (Parent-404, Tiefenlimit)
// --------------------------------------------------------
let PARENT, SUB;
test('POST: Punkte über dem Maximum werden auf 10000 geklemmt', async () => {
  const r = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Viele Punkte', points: 99999 } });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.points, 10000);
});

test('POST: Subtask unter Parent erlaubt; unbekannter Parent → 404', async () => {
  const parent = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Elternaufgabe', category: CATEGORY } });
  PARENT = parent.body.data.id;
  const sub = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Unteraufgabe', parent_task_id: PARENT } });
  assert.equal(sub.status, 201);
  SUB = sub.body.data.id;
  const missing = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Waise', parent_task_id: 999999 } });
  assert.equal(missing.status, 404);
});

test('POST: dritte Verschachtelungsebene → 400', async () => {
  const r = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Zu tief', parent_task_id: SUB } });
  assert.equal(r.status, 400);
});

test('POST: ungültige Priorität → 400', async () => {
  const r = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'X', priority: 'sofort' } });
  assert.equal(r.status, 400);
});

// Vorher 500 (Zahl als Titel, null in Kategorie oder Prioritaet, null als
// Titel im PUT), ein leerer Titel im PUT wurde gespeichert, eine Zahl als
// Beschreibung landete als "5.0", und '' in Tagesfeldern stand als '' in der
// Zeile, danach als null. Seit #2810 ist '' dort die 400 des Schemas: kein
// Tag ist `null`, und das schickt die App.
test('POST/PUT: falsche Formen sind 400, leere Tagesfelder auch', async () => {
  const as = { id: ALICE, role: 'admin' };
  for (const body of [
    { title: 5 },
    { title: 'X', category: null },
    { title: 'X', priority: null },
    { title: 'X', description: 5 },
  ]) {
    assert.equal((await call('POST', '/', { as, body })).status, 400, `POST ${JSON.stringify(body)}`);
  }

  const id = (await call('POST', '/', { as, body: { title: 'Formen', description: 'Text' } })).body.data.id;
  for (const body of [{ title: null }, { title: '' }, { title: 5 }, { category: null }, { priority: null }, { description: 5 }]) {
    assert.equal((await call('PUT', `/${id}`, { as, body })).status, 400, `PUT ${JSON.stringify(body)}`);
  }
  const row = db.prepare('SELECT title, description FROM tasks WHERE id = ?').get(id);
  assert.deepEqual({ ...row }, { title: 'Formen', description: 'Text' });

  // Was die PWA schickt, geht weiter: nur ein Titel, null in der Beschreibung.
  assert.equal((await call('PUT', `/${id}`, { as, body: { title: 'Neu' } })).status, 200);
  assert.equal((await call('PUT', `/${id}`, { as, body: { description: null } })).body.data.description, null);

  for (const field of ['start_date', 'due_date', 'due_time']) {
    const blank = await call('POST', '/', { as, body: { title: 'Leer', [field]: '' } });
    assert.equal(blank.status, 400, field);
    assert.equal(blank.body.reason, 'validation', field);
    assert.ok(blank.body.fields.some((/** @type {any} */ f) => f.path === `body/${field}`), field);
  }
  const none = await call('POST', '/', { as, body: { title: 'Leer', start_date: null, due_date: null, due_time: null } });
  assert.equal(none.status, 201);
  assert.deepEqual(
    [none.body.data.start_date, none.body.data.due_date, none.body.data.due_time],
    [null, null, null],
  );
});

// Vorher: '' in Kategorie lief am eigenen Validator vorbei in die Zeile (der
// Waisen-Key, den Migration v114 geputzt hat), '' in Prioritaet in den CHECK
// (500), und die Beschreibung stand ungetrimmt in der Zeile, '   ' als '   '.
test('POST: leere Kategorie/Prioritaet heissen "nicht angegeben", Beschreibung getrimmt', async () => {
  const as = { id: ALICE, role: 'admin' };
  /** @param {number} id */
  const rowOf = (id) => ({ .../** @type {any} */ (db.prepare('SELECT category, priority, description FROM tasks WHERE id = ?').get(id)) });

  const cat = await call('POST', '/', { as, body: { title: 'Leere Kategorie', category: '' } });
  assert.equal(cat.status, 201);
  assert.equal(rowOf(cat.body.data.id).category, 'misc');

  const prio = await call('POST', '/', { as, body: { title: 'Leere Prioritaet', priority: '' } });
  assert.equal(prio.status, 201, JSON.stringify(prio.body));
  assert.equal(rowOf(prio.body.data.id).priority, 'none');

  const blankDesc = await call('POST', '/', { as, body: { title: 'Leere Beschreibung', description: '   ' } });
  assert.equal(blankDesc.status, 201);
  assert.equal(rowOf(blankDesc.body.data.id).description, null);

  const padded = await call('POST', '/', { as, body: { title: 'Gepolstert', description: '  x  ' } });
  assert.equal(padded.status, 201);
  assert.equal(rowOf(padded.body.data.id).description, 'x');
});

// Beim PUT heisst "weggelassen" "unveraendert": '' in Kategorie oder Prioritaet
// laesst den Bestand stehen, statt einen Waisen-Key oder einen 500 zu erzeugen.
// '' in der Beschreibung ist ein gewolltes Leeren und wird NULL.
test('PUT /:id: leere Kategorie/Prioritaet lassen den Bestand, leere Beschreibung wird NULL', async () => {
  const as = { id: ALICE, role: 'admin' };
  /** @param {number} id */
  const rowOf = (id) => ({ .../** @type {any} */ (db.prepare('SELECT category, priority, description FROM tasks WHERE id = ?').get(id)) });
  const id = (await call('POST', '/', {
    as, body: { title: 'Bestand', category: 'school', priority: 'high', description: 'Text' },
  })).body.data.id;

  assert.equal((await call('PUT', `/${id}`, { as, body: { category: '' } })).status, 200);
  assert.equal(rowOf(id).category, 'school');

  const prio = await call('PUT', `/${id}`, { as, body: { priority: '' } });
  assert.equal(prio.status, 200, JSON.stringify(prio.body));
  assert.equal(rowOf(id).priority, 'high');

  assert.equal((await call('PUT', `/${id}`, { as, body: { description: '  y  ' } })).status, 200);
  assert.equal(rowOf(id).description, 'y');

  assert.equal((await call('PUT', `/${id}`, { as, body: { description: '   ' } })).status, 200);
  assert.equal(rowOf(id).description, null);

  await call('PUT', `/${id}`, { as, body: { description: 'wieder' } });
  assert.equal((await call('PUT', `/${id}`, { as, body: { description: '' } })).status, 200);
  assert.equal(rowOf(id).description, null);
});

// Ein alter Schreibweg liess die Beschreibung ungetrimmt in der Zeile. Wer sie
// an einer gesperrten Aufgabe unveraendert zurueckschickt, aendert nichts an der
// Definition: 200 wie vor dem Trimmen, nicht 403. Leere Kategorie/Prioritaet
// fallen weg und lassen den Bestand - ebenfalls keine Aenderung.
test('PUT /:id: gesperrte Aufgabe mit ungetrimmt gespeicherter Beschreibung bleibt bedienbar', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const bob = { id: BOB, role: 'member' };
  const id = (await call('POST', '/', {
    as: admin, body: { title: 'Gesperrt', category: 'school', priority: 'high', locked: 1 },
  })).body.data.id;
  db.prepare('UPDATE tasks SET description = ? WHERE id = ?').run('  alt  ', id);

  const same = await call('PUT', `/${id}`, {
    as: bob, body: { title: 'Gesperrt', description: '  alt  ', status: 'in_progress' },
  });
  assert.equal(same.status, 200, JSON.stringify(same.body));

  const blanks = await call('PUT', `/${id}`, { as: bob, body: { category: '', priority: '', status: 'open' } });
  assert.equal(blanks.status, 200, JSON.stringify(blanks.body));

  const changed = await call('PUT', `/${id}`, { as: bob, body: { description: 'neu' } });
  assert.equal(changed.status, 403);
  assert.equal(changed.body.reason, 'task_locked');
});

// --------------------------------------------------------
// GET-Filter + GET /:id
// --------------------------------------------------------
test('GET /: Filter status/priority/category/assigned_to greifen', async () => {
  await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Dringend offen', priority: 'urgent', status: 'open', category: CATEGORY, assigned_to: [BOB] } });
  const byStatus = await call('GET', '/?status=open', { as: { id: ALICE, role: 'admin' } });
  assert.ok(byStatus.body.data.every((t) => t.status === 'open'));
  const byPriority = await call('GET', '/?priority=urgent', { as: { id: ALICE, role: 'admin' } });
  assert.ok(byPriority.body.data.some((t) => t.title === 'Dringend offen'));
  const byCategory = await call('GET', `/?category=${CATEGORY}`, { as: { id: ALICE, role: 'admin' } });
  assert.ok(byCategory.body.data.every((t) => t.category === CATEGORY));
  const byAssignee = await call('GET', `/?assigned_to=${BOB}`, { as: { id: ALICE, role: 'admin' } });
  assert.ok(byAssignee.body.data.some((t) => t.title === 'Dringend offen'));
});

test('GET /: include_future blendet zukünftige Startdaten ein/aus', async () => {
  const future = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const created = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Zukunfts-Task', start_date: future } });
  const fid = created.body.data.id;
  const def = await call('GET', '/', { as: { id: ALICE, role: 'admin' } });
  assert.ok(!def.body.data.some((t) => t.id === fid), 'zukünftige Aufgabe standardmäßig ausgeblendet');
  const withFuture = await call('GET', '/?include_future=1', { as: { id: ALICE, role: 'admin' } });
  assert.ok(withFuture.body.data.some((t) => t.id === fid), 'mit include_future sichtbar');
});

// "Heute" fuer den Startdatum-Riegel ist der Tag der Haushaltszone, nicht der
// Prozesszone (CLAUDE.md, Fallen). Gewaehlt wird eine Zone, deren Tag gerade
// vom Prozesstag abweicht; von +14 und -11 ist das immer mindestens eine.
test('GET /: Startdatum-Riegel rechnet "heute" in der Haushaltszone', async (t) => {
  const { todayKey } = await import('../server/utils/timezone.js');
  const { toLocalDateKey } = await import('../public/shared/date.ts');
  const zone = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find((z) => {
    db.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(z);
    return todayKey(db) !== toLocalDateKey();
  });
  t.after(() => db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run());
  assert.ok(zone, 'eine der beiden Zonen weicht immer vom Prozesstag ab');

  const today = todayKey(db);
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const as = { id: ALICE, role: 'admin' };
  const startsToday = (await call('POST', '/', { as, body: { title: 'Ab heute', start_date: today } })).body.data.id;
  const startsTomorrow = (await call('POST', '/', { as, body: { title: 'Ab morgen', start_date: tomorrow } })).body.data.id;

  const ids = (await call('GET', '/', { as })).body.data.map((row) => row.id);
  assert.ok(ids.includes(startsToday), `beginnt heute (${zone}) und ist sichtbar`);
  assert.ok(!ids.includes(startsTomorrow), `beginnt morgen (${zone}) und bleibt ausgeblendet`);
});

test('GET /:id: unbekannte ID → 404', async () => {
  const r = await call('GET', '/999999', { as: { id: ALICE, role: 'admin' } });
  assert.equal(r.status, 404);
});

// --------------------------------------------------------
// PUT /:id: Vollupdate, Zuweisungs-Replace, Sichtbarkeit, Punkte
// --------------------------------------------------------
test('PUT /:id: aktualisiert Felder, ersetzt Zuweisungen, klemmt Punkte', async () => {
  const created = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Ur-Titel', category: CATEGORY, assigned_to: [ALICE] } });
  const id = created.body.data.id;
  const r = await call('PUT', `/${id}`, {
    as: { id: ALICE, role: 'admin' },
    body: { title: 'Neu-Titel', description: 'Beschreibung', priority: 'high', status: 'in_progress', category: CATEGORY, assigned_to: [BOB], points: 99999, visibility: 'all' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.title, 'Neu-Titel');
  assert.equal(r.body.data.priority, 'high');
  assert.equal(r.body.data.status, 'in_progress');
  assert.equal(r.body.data.points, 10000, 'Punkte geklemmt');
  assert.equal(r.body.data.assigned_users.length, 1);
  assert.equal(r.body.data.assigned_users[0].id, BOB, 'Zuweisung ersetzt');
  assert.ok(Array.isArray(r.body.data.subtasks));
});

test('PUT /:id: ohne assigned_to bleiben bestehende Zuweisungen erhalten', async () => {
  const created = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Behalte-Zuweisung', assigned_to: [ALICE, BOB] } });
  const id = created.body.data.id;
  const r = await call('PUT', `/${id}`, { as: { id: ALICE, role: 'admin' }, body: { title: 'Nur Titel neu' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.assigned_users.length, 2, 'Zuweisungen unverändert');
});

// #2569: die Primaerperson ist hier die HOEHERE ID. Der Primaerschluessel
// (task_id, user_id) liefert die Zeilen nach user_id, ein PUT ohne
// `assigned_to` machte so die niedrigste ID zur Primaerperson.
test('PUT /:id: ohne assigned_to bleibt die Primaerperson, Liste fuehrt mit ihr (#2569)', async () => {
  const admin = { id: ALICE, role: 'admin' };
  assert.ok(BOB > ALICE, 'Vorbedingung: Bob hat die hoehere ID');
  const created = await call('POST', '/', { as: admin, body: { title: 'Primaer-hoch', assigned_to: [BOB, ALICE] } });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  assert.equal(created.body.data.assigned_to, BOB);
  assert.deepEqual(created.body.data.assigned_users.map((u) => u.id), [BOB, ALICE], 'POST-Antwort: Primaerperson zuerst');

  const r = await call('PUT', `/${id}`, { as: admin, body: { title: 'Primaer-hoch neu' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.assigned_to, BOB, 'Primaerperson unveraendert');
  assert.deepEqual(r.body.data.assigned_users.map((u) => u.id), [BOB, ALICE], 'PUT-Antwort: Primaerperson zuerst');

  const detail = await call('GET', `/${id}`, { as: admin });
  assert.equal(detail.body.data.assigned_to, BOB);
  assert.deepEqual(detail.body.data.assigned_users.map((u) => u.id), [BOB, ALICE], 'Detail: Primaerperson zuerst');

  const list = await call('GET', '/', { as: admin });
  const row = list.body.data.find((task) => task.id === id);
  assert.deepEqual(row.assigned_users.map((u) => u.id), [BOB, ALICE], 'Liste: Primaerperson zuerst');
});

// The order after the primary person is the order of entry (#2569); the write skips
// rows that are already there (#3981), and a new order is not "already there".
test('PUT /:id: a new order of the same people is kept', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const third = seedUser('order-third', 'member');
  const created = await call('POST', '/', { as: admin, body: { title: 'Order', assigned_to: [ALICE, BOB, third] } });
  assert.equal(created.status, 201);
  const r = await call('PUT', `/${created.body.data.id}`, { as: admin, body: { title: 'Order', assigned_to: [ALICE, third, BOB] } });
  assert.deepEqual(r.body.data.assigned_users.map((/** @type {{ id: number }} */ u) => u.id), [ALICE, third, BOB]);
});

test('PUT /:id: unbekannte ID → 404, ungültiger Status → 400', async () => {
  const missing = await call('PUT', '/999999', { as: { id: ALICE, role: 'admin' }, body: { title: 'X' } });
  assert.equal(missing.status, 404);
  const created = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Statusprobe' } });
  const bad = await call('PUT', `/${created.body.data.id}`, { as: { id: ALICE, role: 'admin' }, body: { status: 'erledigt-vielleicht' } });
  assert.equal(bad.status, 400);
});

test('Schema: trg_tasks_updated_at existiert in der Migration-Kette (nicht nur im Testspiegel)', () => {
  // Migration 1 legt den Trigger an; die Tabelle-Rebuilds (v4/v25/v114)
  // droppten ihn mit, weil `DROP TABLE` die daran hängenden Trigger mitnimmt,
  // und Migration 283 stellt ihn wieder her. Die Prüfung läuft gegen die echte
  // Migration-Kette - der fruehere handgepflegte Testspiegel hatte den
  // Trigger weiter, was den Verlust deshalb unentdeckt ließ.
  const trigger = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_tasks_updated_at'"
  ).get();
  assert.ok(trigger, 'Trigger in migrierter Datenbank vorhanden');
});

test('PUT /:id: updated_at rückt bei echter Änderung vor', async () => {
  const created = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Zeitstempel-Vor' } });
  const id = created.body.data.id;
  const before = db.prepare('SELECT updated_at FROM tasks WHERE id = ?').get(id).updated_at;
  // Die Spalte hat Sekunden-Präzision - nur ein Zeitfenster macht den Vorrücken sichtbar.
  await new Promise((r) => setTimeout(r, 1100));
  const r = await call('PUT', `/${id}`, { as: { id: ALICE, role: 'admin' }, body: { title: 'Zeitstempel-Nach' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.title, 'Zeitstempel-Nach');
  const after = db.prepare('SELECT updated_at FROM tasks WHERE id = ?').get(id).updated_at;
  assert.notEqual(after, before, 'updated_at rückt beim Update vor');
});

// --------------------------------------------------------
// PATCH /:id/status, DELETE /:id
// --------------------------------------------------------
test('PATCH /:id/status: ungültiger Status → 400, unbekannte ID → 404', async () => {
  const bad = await call('PATCH', '/1/status', { as: { id: ALICE, role: 'admin' }, body: { status: 'quatsch' } });
  assert.equal(bad.status, 400);
  const missing = await call('PATCH', '/999999/status', { as: { id: ALICE, role: 'admin' }, body: { status: 'done' } });
  assert.equal(missing.status, 404);
});

test('PATCH /:id/status: gültiger Wechsel persistiert', async () => {
  const created = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Statuswechsel' } });
  const id = created.body.data.id;
  const r = await call('PATCH', `/${id}/status`, { as: { id: ALICE, role: 'admin' }, body: { status: 'done' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.status, 'done');
  const row = db.prepare('SELECT status FROM tasks WHERE id = ?').get(id);
  assert.equal(row.status, 'done');
});

test('DELETE /:id: Erfolg (204/ok) und unbekannte ID → 404', async () => {
  const created = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Löschbar' } });
  const del = await call('DELETE', `/${created.body.data.id}`, { as: { id: ALICE, role: 'admin' } });
  assert.equal(del.status, 200);
  assert.equal(del.body.ok, true);
  const missing = await call('DELETE', '/999999', { as: { id: ALICE, role: 'admin' } });
  assert.equal(missing.status, 404);
});

// tasks.created_by is INTEGER without CHECK: with foreign keys off (a restore,
// direct database access) it can hold TEXT. '0x<id>' stays TEXT in SQLite, the
// list (`created_by = @me`) never matches it, and Number('0x<id>') would. The
// write paths compare the creator like the list: such a task is nobody's own.
test('DELETE/PATCH /:id: a private task whose creator is TEXT reading as my id is not mine (404)', async () => {
  db.pragma('foreign_keys = OFF');
  let id;
  try {
    id = Number(db.prepare("INSERT INTO tasks (title, created_by, visibility) VALUES ('Hex', ?, 'private')")
      .run(`0x${Number(BOB).toString(16)}`).lastInsertRowid);
  } finally {
    db.pragma('foreign_keys = ON');
  }
  assert.equal(db.prepare('SELECT typeof(created_by) AS t FROM tasks WHERE id = ?').get(id).t, 'text');
  const bob = { id: BOB, role: 'member' };
  for (const res of [
    await call('PATCH', `/${id}/status`, { as: bob, body: { status: 'done' } }),
    await call('DELETE', `/${id}`, { as: bob }),
  ]) {
    assert.equal(res.status, 404, JSON.stringify(res.body));
    assert.equal(res.body.reason, 'tasks_task_not_found');
  }
  const row = db.prepare('SELECT status FROM tasks WHERE id = ?').get(id);
  assert.equal(row?.status, 'open', 'the task is still there, unchanged');
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
});

// --------------------------------------------------------
// GET /meta/options
// --------------------------------------------------------
test('GET /meta/options: Nutzer (ohne Housekeeping-Kraft) + Enum-Listen', async () => {
  const r = await call('GET', '/meta/options', { as: { id: ALICE, role: 'admin' } });
  assert.equal(r.status, 200);
  const ids = r.body.users.map((u) => u.id);
  assert.ok(ids.includes(ALICE) && ids.includes(BOB));
  assert.ok(!ids.includes(WORKER), 'Housekeeping-Kraft ausgeschlossen');
  assert.deepEqual(r.body.priorities, ['none', 'low', 'medium', 'high', 'urgent']);
  assert.deepEqual(r.body.statuses, ['open', 'in_progress', 'done', 'archived']);
  assert.ok(Array.isArray(r.body.categories) && r.body.categories.length >= 2);
});

// --------------------------------------------------------
// Kategorie umbenennen / löschen (404/400/409)
// --------------------------------------------------------
test('PUT /categories/:key: umbenennen, 404, leerer Name 400, Konflikt 409', async () => {
  // Zwei frische Kategorien anlegen, um Konflikt/Umbenennung isoliert zu prüfen.
  const a = await call('POST', '/categories', { as: { id: ALICE, role: 'admin' }, body: { name: 'Kat-Alpha' } });
  const b = await call('POST', '/categories', { as: { id: ALICE, role: 'admin' }, body: { name: 'Kat-Beta' } });
  assert.equal(a.status, 201);

  const renamed = await call('PUT', `/categories/${a.body.data.key}`, { as: { id: ALICE, role: 'admin' }, body: { name: 'Kat-Alpha-2' } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.data.name, 'Kat-Alpha-2');
  assert.equal(renamed.body.data.label_key, null);

  const missing = await call('PUT', '/categories/gibtsnicht', { as: { id: ALICE, role: 'admin' }, body: { name: 'X' } });
  assert.equal(missing.status, 404);

  const empty = await call('PUT', `/categories/${a.body.data.key}`, { as: { id: ALICE, role: 'admin' }, body: { name: '' } });
  assert.equal(empty.status, 400);

  const conflict = await call('PUT', `/categories/${a.body.data.key}`, { as: { id: ALICE, role: 'admin' }, body: { name: 'Kat-Beta' } });
  assert.equal(conflict.status, 409);
});

test('DELETE /categories/:key: 404, in Benutzung 409, danach Erfolg', async () => {
  const cat = await call('POST', '/categories', { as: { id: ALICE, role: 'admin' }, body: { name: 'Kat-Weg' } });
  const key = cat.body.data.key;

  const missing = await call('DELETE', '/categories/gibtsnicht', { as: { id: ALICE, role: 'admin' } });
  assert.equal(missing.status, 404);

  // In Benutzung: eine Aufgabe referenziert die Kategorie.
  const task = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Nutzt Kat', category: key } });
  const inUse = await call('DELETE', `/categories/${key}`, { as: { id: ALICE, role: 'admin' } });
  assert.equal(inUse.status, 409);
  assert.equal(inUse.body.reason, 'category_in_use');

  // Referenz lösen, dann löschbar.
  await call('DELETE', `/${task.body.data.id}`, { as: { id: ALICE, role: 'admin' } });
  const ok = await call('DELETE', `/categories/${key}`, { as: { id: ALICE, role: 'admin' } });
  assert.equal(ok.status, 204);
});

// --------------------------------------------------------
// GET /: Mehrfachauswahl je Achse (#671)
//
// Gemeldet: "Filtering the tasklist for e.g. priority only allows one value to
// be filtered by per row/attribute". Innerhalb einer Achse muss ODER gelten -
// eine Aufgabe trägt genau EINE Priorität, ein UND wäre garantiert leer.
// Zwischen den Achsen bleibt es UND.
// --------------------------------------------------------
test('GET /: mehrere Prioritäten verknüpfen sich ODER', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const mk = (title, priority, status = 'open') =>
    call('POST', '/', { as: admin, body: { title, priority, status } });

  const marker = `prio-${randomUUID().slice(0, 8)}`;
  await mk(`${marker}-hoch`, 'high');
  await mk(`${marker}-mittel`, 'medium');
  await mk(`${marker}-niedrig`, 'low');

  const mine = (rows) => rows.filter((r) => r.title.startsWith(marker)).map((r) => r.priority).sort();

  const single = await call('GET', '/?priority=high', { as: admin });
  assert.deepEqual(mine(single.body.data), ['high'], 'ein Wert filtert wie bisher');

  const both = await call('GET', '/?priority=high&priority=medium', { as: admin });
  assert.deepEqual(mine(both.body.data), ['high', 'medium'], 'zwei Werte liefern beide Gruppen');

  const all = await call('GET', '/?priority=high&priority=medium&priority=low', { as: admin });
  assert.deepEqual(mine(all.body.data), ['high', 'low', 'medium']);
});

test('GET /: mehrere Status verknüpfen sich ODER, Achsen untereinander UND', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const marker = `mix-${randomUUID().slice(0, 8)}`;
  await call('POST', '/', { as: admin, body: { title: `${marker}-a`, status: 'open', priority: 'high' } });
  await call('POST', '/', { as: admin, body: { title: `${marker}-b`, status: 'in_progress', priority: 'high' } });
  await call('POST', '/', { as: admin, body: { title: `${marker}-c`, status: 'in_progress', priority: 'low' } });

  const titles = (rows) => rows.filter((r) => r.title.startsWith(marker)).map((r) => r.title).sort();

  const twoStatus = await call('GET', '/?status=open&status=in_progress', { as: admin });
  assert.deepEqual(titles(twoStatus.body.data), [`${marker}-a`, `${marker}-b`, `${marker}-c`]);

  // Achsen-Kombination engt ein: (open ODER in_progress) UND Priorität hoch.
  const narrowed = await call('GET', '/?status=open&status=in_progress&priority=high', { as: admin });
  assert.deepEqual(titles(narrowed.body.data), [`${marker}-a`, `${marker}-b`]);
});

test('GET /: mehrere Personen verknüpfen sich ODER', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const marker = `wer-${randomUUID().slice(0, 8)}`;
  await call('POST', '/', { as: admin, body: { title: `${marker}-alice`, assigned_to: ALICE } });
  await call('POST', '/', { as: admin, body: { title: `${marker}-bob`, assigned_to: BOB } });
  await call('POST', '/', { as: admin, body: { title: `${marker}-niemand` } });

  const titles = (rows) => rows.filter((r) => r.title.startsWith(marker)).map((r) => r.title).sort();

  const one = await call('GET', `/?assigned_to=${BOB}`, { as: admin });
  assert.deepEqual(titles(one.body.data), [`${marker}-bob`]);

  const two = await call('GET', `/?assigned_to=${ALICE}&assigned_to=${BOB}`, { as: admin });
  assert.deepEqual(titles(two.body.data), [`${marker}-alice`, `${marker}-bob`]);
});

test('GET /: ein leerer oder unsinniger Wert engt nicht versehentlich ein', async () => {
  const admin = { id: ALICE, role: 'admin' };
  // Ein leerer Parameter darf nicht als Wert "" gelten und alles wegfiltern.
  const empty = await call('GET', '/?priority=', { as: admin });
  const unfiltered = await call('GET', '/', { as: admin });
  assert.equal(empty.body.data.length, unfiltered.body.data.length);

  // Eine nicht-numerische Person ist seit #2810 die 400 des Schemas, statt
  // still verworfen zu werden; ein unbekannter Status bleibt ein Filter ohne
  // Treffer (die Beschreibung sagt es so).
  const bogus = await call('GET', '/?assigned_to=abc', { as: admin });
  assert.equal(bogus.status, 400);
  assert.equal(bogus.body.reason, 'validation');
  const unknown = await call('GET', '/?status=nope', { as: admin });
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.body.data, []);
});

// --------------------------------------------------------
// Archiv als eigene Achse (#688)
//
// Gemeldet war: eine erledigte Aufgabe kam nach dem Archivieren als unerledigt
// zurück und stand danach in "Heute auf einen Blick", wo sie sich nicht öffnen
// ließ. Ursache war ein überladenes Statusfeld - das Ablegen überschrieb das
// Erledigt-Sein. Diese Tests halten die Trennung fest.
// --------------------------------------------------------
test('Archivieren lässt den Status stehen - auch erledigt bleibt erledigt', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const created = await call('POST', '/', { as: admin, body: { title: `arch-${randomUUID().slice(0, 8)}` } });
  const id = created.body.data.id;

  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });
  const archived = await call('PATCH', `/${id}/archive`, { as: admin, body: { archived: true } });

  assert.equal(archived.status, 200);
  assert.equal(archived.body.data.status, 'done', 'der Status darf sich beim Ablegen nicht ändern');
  assert.ok(archived.body.data.archived_at, 'archived_at wird gesetzt');

  const row = await call('GET', `/${id}`, { as: admin });
  assert.equal(row.body.data.status, 'done');
  assert.ok(row.body.data.archived_at);
});

test('PATCH /status mit "archived" legt ab, statt den Status zu überschreiben', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const created = await call('POST', '/', { as: admin, body: { title: `legacy-${randomUUID().slice(0, 8)}` } });
  const id = created.body.data.id;
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });

  // Der Weg, den Bestandsclients und die MCP-Brücke nehmen.
  const r = await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'archived' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.status, 'done');
  assert.ok(r.body.data.archived_at);

  // Dasselbe über das Vollupdate.
  const other = await call('POST', '/', { as: admin, body: { title: `legacy-put-${randomUUID().slice(0, 8)}` } });
  await call('PATCH', `/${other.body.data.id}/status`, { as: admin, body: { status: 'in_progress' } });
  const put = await call('PUT', `/${other.body.data.id}`, { as: admin, body: { title: 'unverändert', status: 'archived' } });
  assert.equal(put.body.data.status, 'in_progress');
  assert.ok(put.body.data.archived_at);
});

test('Zurückholen setzt den Status nicht zurück', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const created = await call('POST', '/', { as: admin, body: { title: `back-${randomUUID().slice(0, 8)}` } });
  const id = created.body.data.id;
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });
  await call('PATCH', `/${id}/archive`, { as: admin, body: { archived: true } });

  const back = await call('PATCH', `/${id}/archive`, { as: admin, body: { archived: false } });
  assert.equal(back.body.data.status, 'done', 'gemeldet war genau das Gegenteil: sie kam als offen zurück');
  assert.equal(back.body.data.archived_at, null);
});

test('GET /: Abgelegtes bleibt draußen, bis danach gefragt wird', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const marker = `sicht-${randomUUID().slice(0, 8)}`;
  await call('POST', '/', { as: admin, body: { title: `${marker}-offen` } });
  const b = await call('POST', '/', { as: admin, body: { title: `${marker}-abgelegt` } });
  await call('PATCH', `/${b.body.data.id}/archive`, { as: admin, body: { archived: true } });

  const titles = (rows) => rows.filter((r) => r.title.startsWith(marker)).map((r) => r.title).sort();

  const plain = await call('GET', '/', { as: admin });
  assert.deepEqual(titles(plain.body.data), [`${marker}-offen`]);

  // Der Statusfilter allein holt die abgelegte Aufgabe NICHT zurück, obwohl sie
  // weiter auf 'open' steht - genau daran hing die Beobachtung im Dashboard.
  const byStatus = await call('GET', '/?status=open', { as: admin });
  assert.deepEqual(titles(byStatus.body.data), [`${marker}-offen`]);

  const included = await call('GET', '/?archived=1', { as: admin });
  assert.deepEqual(titles(included.body.data), [`${marker}-abgelegt`, `${marker}-offen`]);

  const only = await call('GET', '/?archived=only', { as: admin });
  assert.deepEqual(titles(only.body.data), [`${marker}-abgelegt`]);

  // Der Filterchip der Oberfläche spricht weiter über den Statusparameter.
  const chip = await call('GET', '/?status=archived', { as: admin });
  assert.deepEqual(titles(chip.body.data), [`${marker}-abgelegt`]);

  // Und kombiniert bleibt es eine ODER-Achse wie jede andere.
  const both = await call('GET', '/?status=open&status=archived', { as: admin });
  assert.deepEqual(titles(both.body.data), [`${marker}-abgelegt`, `${marker}-offen`]);
});

test('Ablegen storniert keine Punkte-Gutschrift', async () => {
  const admin = { id: ALICE, role: 'admin' };
  db.prepare('INSERT OR REPLACE INTO reward_participants (user_id, enabled) VALUES (?, 1)').run(BOB);

  const created = await call('POST', '/', { as: admin, body: { title: `punkte-${randomUUID().slice(0, 8)}`, points: 7, assigned_to: [BOB] } });
  const id = created.body.data.id;
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });

  const earned = () => db.prepare("SELECT COALESCE(SUM(delta), 0) AS n FROM reward_ledger WHERE task_id = ? AND type = 'earn'").get(id).n;
  assert.equal(earned(), 7, 'Erledigen bucht');

  await call('PATCH', `/${id}/archive`, { as: admin, body: { archived: true } });
  assert.equal(earned(), 7, 'Ablegen ist keine Rücknahme des Erledigens');
});

// --------------------------------------------------------
// Sync-Ziel einer neuen Aufgabe (#695)
// --------------------------------------------------------

function seedReminderList({ module = 'tasks', enabled = 1, url = 'https://dav.example/dav/u/reminders/' } = {}) {
  // Ein eigenes Konto je Aufruf: (caldav_url, username) ist eindeutig.
  const user = `u-${randomUUID().slice(0, 8)}`;
  const accountId = db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password)
    VALUES ('Synology', 'https://dav.example/', ?, 'p')
  `).run(user).lastInsertRowid;
  db.prepare(`
    INSERT INTO caldav_reminder_selection (account_id, list_url, list_name, target_module, enabled)
    VALUES (?, ?, 'Inbox', ?, ?)
  `).run(accountId, url, module, enabled);
  return { accountId, url };
}

test('GET /sync-targets liefert nur die fuer Aufgaben freigegebenen Listen', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const tasksList = seedReminderList();
  seedReminderList({ module: 'shopping', url: 'https://dav.example/dav/u/einkauf/' });
  seedReminderList({ enabled: 0, url: 'https://dav.example/dav/u/aus/' });

  const r = await call('GET', '/sync-targets', { as: admin });
  assert.equal(r.status, 200);
  const urls = new Set(r.body.data.caldav.map((entry) => entry.listUrl));
  assert.ok(urls.has(tasksList.url));
  assert.ok(!urls.has('https://dav.example/dav/u/einkauf/'),
    'Eine Einkaufsliste als Ziel brächte die Aufgabe als Einkaufsposten zurück');
  assert.ok(!urls.has('https://dav.example/dav/u/aus/'));
  // Kein Feld, das mehr verrät als das Dropdown braucht.
  for (const entry of r.body.data.caldav) {
    assert.deepEqual(Object.keys(entry).sort(), ['accountId', 'accountName', 'listName', 'listUrl']);
  }
});

test('POST mit Sync-Ziel merkt die Aufgabe fuer den Upload vor', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const { accountId, url } = seedReminderList({ url: 'https://dav.example/dav/u/ziel-ok/' });

  const r = await call('POST', '/', {
    as: admin,
    body: { title: 'Reifen wechseln', sync_target: `caldav:${accountId}|${url}` },
  });
  assert.equal(r.status, 201);

  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(r.body.data.id);
  assert.equal(row.target_caldav_account_id, accountId);
  assert.equal(row.target_caldav_list_url, url);
  // Sie bleibt bis zum Upload lokal - erst der Sync macht sie zum Spiegel.
  assert.equal(row.external_source, 'local');
});

test('POST ohne Sync-Ziel laesst die Aufgabe lokal, wie jede bisher', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const r = await call('POST', '/', { as: admin, body: { title: 'Nur hier' } });
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(r.body.data.id);
  assert.equal(row.target_caldav_account_id, null);
  assert.equal(row.target_caldav_list_url, null);
});

test('POST mit einer nicht freigegebenen Liste → 400 statt stiller Wartestellung', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const { accountId } = seedReminderList({ enabled: 0, url: 'https://dav.example/dav/u/abgewaehlt/' });

  const r = await call('POST', '/', {
    as: admin,
    body: { title: 'Ins Leere', sync_target: `caldav:${accountId}|https://dav.example/dav/u/abgewaehlt/` },
  });
  assert.equal(r.status, 400);
});

test('POST mit einem Google-Ziel → 400: Aufgaben gleichen nur ueber CalDAV ab', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const r = await call('POST', '/', { as: admin, body: { title: 'Falsches Ziel', sync_target: 'google:primary' } });
  assert.equal(r.status, 400);
});

test('POST mit kaputtem Ziel-Format → 400', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const r = await call('POST', '/', { as: admin, body: { title: 'Kaputt', sync_target: 'caldav:' } });
  assert.equal(r.status, 400);
});

test('Eine Unteraufgabe bekommt kein eigenes Ziel, auch wenn eines mitkommt', async () => {
  // Als eigenstaendiges VTODO stuende sie gleichrangig neben ihrer Elternaufgabe.
  // Das Feld wird deshalb still verworfen statt mit 400 mitten im Anlegen einer
  // Checkliste abgewiesen.
  const admin = { id: ALICE, role: 'admin' };
  const { accountId, url } = seedReminderList({ url: 'https://dav.example/dav/u/sub/' });
  const parent = await call('POST', '/', { as: admin, body: { title: 'Umzug' } });

  const sub = await call('POST', '/', {
    as: admin,
    body: { title: 'Kartons', parent_task_id: parent.body.data.id, sync_target: `caldav:${accountId}|${url}` },
  });
  assert.equal(sub.status, 201);
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(sub.body.data.id);
  assert.equal(row.target_caldav_account_id, null);
});

test('PUT setzt ein Ziel nach und nimmt es mit leerem Wert zurueck', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const { accountId, url } = seedReminderList({ url: 'https://dav.example/dav/u/nachtraeglich/' });
  const created = await call('POST', '/', { as: admin, body: { title: 'Spaeter doch' } });
  const id = created.body.data.id;

  await call('PUT', `/${id}`, { as: admin, body: { title: 'Spaeter doch', sync_target: `caldav:${accountId}|${url}` } });
  assert.equal(db.prepare('SELECT target_caldav_list_url AS u FROM tasks WHERE id = ?').get(id).u, url);

  await call('PUT', `/${id}`, { as: admin, body: { title: 'Spaeter doch', sync_target: '' } });
  assert.equal(db.prepare('SELECT target_caldav_list_url AS u FROM tasks WHERE id = ?').get(id).u, null);
});

test('Eine bereits hochgeladene Aufgabe wechselt ihre Liste nicht', async () => {
  // Einen Umzug zwischen Listen gibt es bewusst nicht. Das Feld wird still
  // ignoriert, weil der Dialog es in diesem Zustand gar nicht als Auswahl zeigt.
  const admin = { id: ALICE, role: 'admin' };
  const { accountId, url } = seedReminderList({ url: 'https://dav.example/dav/u/schon-oben/' });
  const created = await call('POST', '/', { as: admin, body: { title: 'Laengst oben' } });
  const id = created.body.data.id;
  db.prepare(`
    UPDATE tasks SET external_source = 'caldav', external_uid = 'x@y', external_account_id = ?
     WHERE id = ?
  `).run(accountId, id);

  const r = await call('PUT', `/${id}`, { as: admin, body: { title: 'Laengst oben', sync_target: `caldav:${accountId}|${url}` } });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT target_caldav_list_url AS u FROM tasks WHERE id = ?').get(id).u, null);
});

// --------------------------------------------------------
// Sync-Ziel der Folgeinstanz einer Serie (#1515)
// --------------------------------------------------------
//
// Das Ziel lebt an zwei Stellen, je nachdem wie weit die Vorgaengerin ist:
// solange sie auf ihren Upload wartet, in den Zielspalten; danach ist sie ein
// Spiegel, und processPendingCreations hat die Zielspalten abgeraeumt. Der
// zweite Fall ist der gewoehnliche - der Sofortversuch laeuft direkt nach dem
// Anlegen -, also muessen beide die Folgeinstanz auf dieselbe Liste bringen.

/** Attrappe des tsdav-Clients: haelt nur fest, was hochgeladen wurde. */
function uploadRecorder() {
  const uploads = [];
  return { uploads, client: { createCalendarObject: async (args) => { uploads.push(args); } } };
}

async function createPushedSeries(title, url, accountId) {
  const r = await call('POST', '/', {
    as: { id: ALICE, role: 'admin' },
    body: {
      title, is_recurring: true, recurrence_rule: 'FREQ=WEEKLY', due_date: '2031-03-03',
      sync_target: `caldav:${accountId}|${url}`,
    },
  });
  assert.equal(r.status, 201);
  return r.body.data.id;
}

const followupOf = (id) => db.prepare(
  'SELECT * FROM tasks WHERE recurrence_origin_id = ? AND parent_task_id IS NULL'
).get(id);

test('Die Folgeinstanz einer wartenden Serie behaelt deren Ziel (#1515)', async () => {
  const { accountId, url } = seedReminderList({ url: 'https://dav.example/dav/u/serie-wartend/' });
  const id = await createPushedSeries('Muell rausbringen', url, accountId);

  await call('PATCH', `/${id}/status`, { as: { id: ALICE, role: 'admin' }, body: { status: 'done' } });

  const next = followupOf(id);
  assert.ok(next, 'Abhaken muss eine Folgeinstanz anlegen');
  assert.equal(next.target_caldav_account_id, accountId);
  assert.equal(next.target_caldav_list_url, url);
  assert.equal(next.external_source, 'local', 'erst der Upload macht sie zum Spiegel');
  assert.ok(pendingCreations(db, accountId).some((row) => row.id === next.id),
    'der Outbound-Push muss die Folgeinstanz als Upload-Kandidaten sehen');
});

test('Die Folgeinstanz einer hochgeladenen Serie geht als neues VTODO in dieselbe Liste (#1515)', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const { accountId, url } = seedReminderList({ url: 'https://dav.example/dav/u/serie-oben/' });
  const lists = new Map([[url, { url }]]);
  const id = await createPushedSeries('Pflanzen giessen', url, accountId);

  // Erstes Vorkommen hochladen - danach ist es ein Spiegel ohne Zielspalten.
  const { uploads, client } = uploadRecorder();
  assert.equal(await processPendingCreations(db, client, accountId, 'tasks', lists), 1);
  const first = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  assert.equal(first.external_uid, todoUidFor(db, 'tasks', id));
  assert.equal(first.target_caldav_list_url, null);

  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });

  const next = followupOf(id);
  assert.ok(next, 'Abhaken muss eine Folgeinstanz anlegen');
  assert.equal(next.target_caldav_account_id, accountId);
  assert.equal(next.target_caldav_list_url, url);
  // Eine neue Aufgabe auf dem Server, keine Kopie der Kennung der Vorgaengerin:
  // mit deren UID ueberschriebe der Upload das erledigte Vorkommen.
  assert.equal(next.external_source, 'local');
  assert.equal(next.external_uid, null);
  assert.equal(next.external_object_url, null);

  assert.equal(await processPendingCreations(db, client, accountId, 'tasks', lists), 1);
  assert.equal(uploads.length, 2);
  assert.equal(uploads[1].filename, `${todoUidFor(db, 'tasks', next.id)}.ics`);
  assert.equal(uploads[1].calendar.url, url);
  assert.notEqual(uploads[1].filename, uploads[0].filename);

  // Und auch die dritte bleibt dabei: die hochgeladene Folgeinstanz ist
  // ihrerseits ein hier geborener Spiegel.
  await call('PATCH', `/${next.id}/status`, { as: admin, body: { status: 'done' } });
  assert.equal(followupOf(next.id)?.target_caldav_list_url, url);
});

test('Eine importierte Serie bleibt, wie sie war: die Folgeinstanz bekommt kein Ziel (#1515)', async () => {
  const { accountId, url } = seedReminderList({ url: 'https://dav.example/dav/u/importiert/' });
  const id = db.prepare(`
    INSERT INTO tasks (title, category, priority, status, due_date, created_by, is_recurring, recurrence_rule,
                       external_source, external_uid, external_account_id, external_object_url)
    VALUES ('Vom iPhone', ?, 'none', 'open', '2031-03-03', ?, 1, 'FREQ=WEEKLY', 'caldav', 'apple-1@icloud.com', ?, ?)
  `).run(CATEGORY, ALICE, accountId, `${url}apple-1.ics`).lastInsertRowid;

  await call('PATCH', `/${id}/status`, { as: { id: ALICE, role: 'admin' }, body: { status: 'done' } });

  const next = followupOf(id);
  assert.ok(next);
  assert.equal(next.target_caldav_account_id, null);
  assert.equal(next.target_caldav_list_url, null);
  assert.ok(!pendingCreations(db, accountId).some((row) => row.id === next.id));
});

test('Ist die Liste inzwischen abgewaehlt, bleibt die Folgeinstanz lokal (#1515)', async () => {
  const { accountId, url } = seedReminderList({ url: 'https://dav.example/dav/u/abgewaehlt-spaeter/' });
  const id = await createPushedSeries('Filter wechseln', url, accountId);
  const { client } = uploadRecorder();
  await processPendingCreations(db, client, accountId, 'tasks', new Map([[url, { url }]]));
  db.prepare('UPDATE caldav_reminder_selection SET enabled = 0 WHERE account_id = ?').run(accountId);

  await call('PATCH', `/${id}/status`, { as: { id: ALICE, role: 'admin' }, body: { status: 'done' } });

  const next = followupOf(id);
  assert.ok(next);
  assert.equal(next.target_caldav_list_url, null);
});

test('eine private Unteraufgabe bleibt in der Liste fremd und unantastbar (#748-Review)', async () => {
  const alice = { id: ALICE, role: 'admin' };
  const bob   = { id: BOB, role: 'member' };

  // Geteilte Elternaufgabe, darunter eine PRIVATE Unteraufgabe von Alice.
  const parent = await call('POST', '/', {
    as: alice, body: { title: 'Umzug', category: CATEGORY, visibility: 'all' },
  });
  assert.equal(parent.status, 201);
  const sub = await call('POST', '/', {
    as: alice,
    body: { title: 'Geheim: Kaution zurueckfordern', category: CATEGORY, parent_task_id: parent.body.data.id, visibility: 'private' },
  });
  assert.equal(sub.status, 201);
  const subId = sub.body.data.id;

  // 1) Die LISTE gab den Titel samt ID heraus, obwohl die Detailansicht ihn
  //    korrekt zurueckhielt - und zaehlte ihn im Fortschritt mit.
  const list = await call('GET', '/', { as: bob });
  assert.equal(list.status, 200);
  const seen = list.body.data.find((t) => t.id === parent.body.data.id);
  assert.ok(seen, 'die geteilte Elternaufgabe muss Bob erreichen');
  assert.deepEqual(seen.subtasks, [], 'fremde private Unteraufgabe in der Liste');
  assert.equal(seen.subtask_total, 0, 'fremde private Unteraufgabe im Zaehler');
  assert.equal(seen.subtask_done, 0);

  // 2) Und selbst mit der ID in der Hand kommt Bob nicht heran.
  assert.equal((await call('PUT', `/${subId}`, { as: bob, body: { title: 'entfuehrt' } })).status, 404);
  assert.equal((await call('DELETE', `/${subId}`, { as: bob })).status, 404);

  // 3) Fuer Alice ist alles unveraendert da.
  const own = await call('GET', '/', { as: alice });
  const mine = own.body.data.find((t) => t.id === parent.body.data.id);
  assert.equal(mine.subtask_total, 1);
  assert.deepEqual(mine.subtasks.map((s) => s.id), [subId]);
  assert.equal((await call('PUT', `/${subId}`, { as: alice, body: { title: 'Kaution zurueckfordern' } })).status, 200);
});

test('auch eine gewoehnliche fremde Aufgabe ist nicht loeschbar (#748-Review)', async () => {
  // Der Befund haengt nicht an Unteraufgaben: PUT und DELETE luden die Zeile per
  // id und arbeiteten darauf, ohne die Sichtbarkeit zu fragen.
  const priv = await call('POST', '/', {
    as: { id: ALICE, role: 'admin' },
    body: { title: 'Privat', category: CATEGORY, visibility: 'private' },
  });
  const id = priv.body.data.id;
  assert.equal((await call('PUT', `/${id}`, { as: { id: BOB, role: 'member' }, body: { title: 'x' } })).status, 404);
  assert.equal((await call('DELETE', `/${id}`, { as: { id: BOB, role: 'member' } })).status, 404);
  // Sie steht danach unveraendert da.
  const still = await call('GET', `/${id}`, { as: { id: ALICE, role: 'admin' } });
  assert.equal(still.body.data.title, 'Privat');
});

// --------------------------------------------------------
// PATCH /:id/status fragt die Sichtbarkeit wie jeder andere Schreibweg
// --------------------------------------------------------
//
// PUT, DELETE, /archive und /check pruefen die Sichtbarkeit seit #748/#769
// (bis B8b `mayAccessTask`, seit B8b `rowVisible(db, 'tasks', ...)`). Der
// Statusweg lud die Zeile per id und schrieb darauf - nur der Display-Zweig
// fragte nach der Sichtbarkeit. Gemessen wird deshalb nicht nur der
// Antwortcode, sondern alles, was der Uebergang schreibt: Status, Ablage,
// Punktebuchung, Verlauf und die Folgeinstanz einer Serie.

const STATUS_OWNER    = seedUser('status-owner', 'member');
const STATUS_ASSIGNEE = seedUser('status-assignee', 'member');
const STATUS_OUTSIDER = seedUser('status-outsider', 'member');
// Alle drei nehmen am Punktesystem teil: ohne Einschreibung gaebe es keine
// Buchung, und "keine Buchung" bewiese dann nichts.
for (const id of [STATUS_OWNER, STATUS_ASSIGNEE, STATUS_OUTSIDER]) {
  db.prepare('INSERT INTO reward_participants (user_id, enabled) VALUES (?, 1)').run(id);
}
const statusOwner    = { id: STATUS_OWNER, role: 'member' };
const statusAssignee = { id: STATUS_ASSIGNEE, role: 'member' };
const statusOutsider = { id: STATUS_OUTSIDER, role: 'member' };

/** Alles, was ein Statuswechsel anfassen kann - als ein vergleichbarer Stand. */
function statusFootprint(id) {
  const row = db.prepare('SELECT status, archived_at FROM tasks WHERE id = ?').get(id);
  return {
    status: row.status,
    archived_at: row.archived_at,
    ledger: db.prepare('SELECT user_id, delta, type FROM reward_ledger WHERE task_id = ? ORDER BY id').all(id),
    completions: db.prepare('SELECT COUNT(*) AS n FROM task_completions WHERE task_id = ?').get(id).n,
    followups: db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE recurrence_origin_id = ?').get(id).n,
  };
}

/** Eine taeglich wiederkehrende Aufgabe mit Punkten - jede Nebenwirkung des Abhakens ist an ihr sichtbar. */
async function seriesTask(visibility, extra = {}) {
  const r = await call('POST', '/', {
    as: statusOwner,
    body: {
      title: `status-${visibility}-${randomUUID().slice(0, 8)}`,
      category: CATEGORY, visibility, points: 5,
      due_date: '2030-01-07', is_recurring: 1, recurrence_rule: 'FREQ=DAILY',
      ...extra,
    },
  });
  assert.equal(r.status, 201);
  return r.body.data.id;
}

for (const [label, visibility, extra] of [
  ['private Aufgabe', 'private', {}],
  ['assignees-Aufgabe ohne eigene Zuweisung', 'assignees', { assigned_to: [STATUS_ASSIGNEE] }],
]) {
  test(`PATCH status: ${label} ist fuer ein fremdes Mitglied unantastbar - offen wie erledigt`, async () => {
    const missing = await call('PATCH', '/999999/status', { as: statusOutsider, body: { status: 'done' } });
    assert.equal(missing.status, 404);

    const id = await seriesTask(visibility, extra);
    // Die Voraussetzung, auf der alles steht: die Aufgabe ist fuer den Fremden nicht da.
    assert.equal((await call('GET', `/${id}`, { as: statusOutsider })).status, 404);

    const open = statusFootprint(id);
    assert.equal(open.status, 'open');
    for (const status of ['done', 'in_progress', 'open', 'archived']) {
      const r = await call('PATCH', `/${id}/status`, { as: statusOutsider, body: { status } });
      assert.equal(r.status, 404, `${status} auf unsichtbare Aufgabe`);
      // Dieselbe Antwort wie fuer eine Kennung, die es nie gab - der
      // Unterschied waere die Auskunft.
      assert.deepEqual(r.body, missing.body, `${status}: Antwort verraet die Existenz`);
      assert.deepEqual(statusFootprint(id), open, `${status} hat etwas geschrieben`);
    }
    // Auch eine benannte Person aendert daran nichts.
    const named = await call('PATCH', `/${id}/status`, {
      as: statusOutsider, body: { status: 'done', done_by_user_id: STATUS_OUTSIDER },
    });
    assert.equal(named.status, 404);
    assert.deepEqual(statusFootprint(id), open);

    // Rueckrichtung: wer die Aufgabe sieht, hakt ab - mit Buchung, Verlauf und Folgeinstanz.
    const ticked = await call('PATCH', `/${id}/status`, { as: statusOwner, body: { status: 'done' } });
    assert.equal(ticked.status, 200);
    const done = statusFootprint(id);
    assert.equal(done.status, 'done');
    assert.equal(done.ledger.length, 1, 'die Probe braucht eine Buchung, die storniert werden koennte');
    assert.equal(done.completions, 1);
    assert.equal(done.followups, 1, 'die Probe braucht eine Folgeinstanz, die verworfen werden koennte');

    for (const status of ['open', 'in_progress', 'archived']) {
      const r = await call('PATCH', `/${id}/status`, { as: statusOutsider, body: { status } });
      assert.equal(r.status, 404, `${status} auf erledigte unsichtbare Aufgabe`);
      assert.deepEqual(r.body, missing.body);
      assert.deepEqual(statusFootprint(id), done, `${status} hat storniert, verworfen oder abgelegt`);
    }
  });
}

test('PATCH status: wer die Aufgabe sieht, wechselt den Status weiter - dieselbe Regel wie PUT', async () => {
  // Zugewiesene Person an einer assignees-Aufgabe.
  const shared = await seriesTask('assignees', { assigned_to: [STATUS_ASSIGNEE] });
  assert.equal((await call('PATCH', `/${shared}/status`, { as: statusAssignee, body: { status: 'done' } })).status, 200);
  assert.equal(statusFootprint(shared).status, 'done');
  // Ersteller:in, ohne selbst zugewiesen zu sein - auch zurueck und ins Archiv.
  assert.equal((await call('PATCH', `/${shared}/status`, { as: statusOwner, body: { status: 'open' } })).status, 200);
  assert.equal(statusFootprint(shared).status, 'open');
  assert.equal((await call('PATCH', `/${shared}/status`, { as: statusOwner, body: { status: 'archived' } })).status, 200);
  assert.ok(statusFootprint(shared).archived_at);

  // Ersteller:in an der eigenen privaten Aufgabe.
  const priv = await seriesTask('private');
  assert.equal((await call('PATCH', `/${priv}/status`, { as: statusOwner, body: { status: 'in_progress' } })).status, 200);

  // Eine Aufgabe fuer alle bleibt fuer alle abhakbar - auch fuer den, der weder
  // angelegt hat noch zugewiesen ist.
  const everyone = await seriesTask('all', { assigned_to: [STATUS_ASSIGNEE] });
  assert.equal((await call('PATCH', `/${everyone}/status`, { as: statusOutsider, body: { status: 'done' } })).status, 200);
  assert.equal(statusFootprint(everyone).status, 'done');

  // Kein Admin-Bypass, weder strenger noch lockerer als PUT: die Rolle sagt
  // nichts ueber die Sichtbarkeit (#474).
  const admin = { id: ALICE, role: 'admin' };
  const hidden = await seriesTask('private');
  assert.equal((await call('PUT', `/${hidden}`, { as: admin, body: { title: 'x' } })).status, 404);
  assert.equal((await call('PATCH', `/${hidden}/status`, { as: admin, body: { status: 'done' } })).status, 404);
  assert.equal(statusFootprint(hidden).status, 'open');
});

test('POST: unter eine unsichtbare Aufgabe laesst sich keine Unteraufgabe haengen', async () => {
  // Derselbe Befund eine Route weiter: die Elternaufgabe wurde per id geladen
  // und nur auf Tiefe und Sperre geprueft. 201 gegen 404 verriet, ob es die
  // Kennung gibt, und die Unteraufgabe stand danach in der fremden Checkliste.
  const missing = await call('POST', '/', { as: statusOutsider, body: { title: 'Waise', parent_task_id: 999999 } });
  assert.equal(missing.status, 404);

  for (const [visibility, extra] of [['private', {}], ['assignees', { assigned_to: [STATUS_ASSIGNEE] }]]) {
    const parent = await seriesTask(visibility, extra);
    const r = await call('POST', '/', {
      as: statusOutsider, body: { title: 'Eingeschoben', visibility: 'all', parent_task_id: parent },
    });
    assert.equal(r.status, 404, `${visibility}: Unteraufgabe unter unsichtbarer Elternaufgabe`);
    assert.deepEqual(r.body, missing.body);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE parent_task_id = ?').get(parent).n, 0);
  }

  // Wer die Elternaufgabe sieht, haengt weiter an: Ersteller:in, Zugewiesene, und alle bei `all`.
  const shared = await seriesTask('assignees', { assigned_to: [STATUS_ASSIGNEE] });
  assert.equal((await call('POST', '/', { as: statusAssignee, body: { title: 'Punkt 1', parent_task_id: shared } })).status, 201);
  assert.equal((await call('POST', '/', { as: statusOwner, body: { title: 'Punkt 2', parent_task_id: shared } })).status, 201);
  const everyone = await seriesTask('all');
  assert.equal((await call('POST', '/', { as: statusOutsider, body: { title: 'Punkt 3', parent_task_id: everyone } })).status, 201);
});

// --------------------------------------------------------
// Kommentare an Aufgaben (#734)
// --------------------------------------------------------

let COMMENT_TASK, COMMENT_ID;

test('Kommentare: anlegen, lesen, in Reihenfolge', async () => {
  const task = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Küche streichen' } });
  COMMENT_TASK = task.body.data.id;

  const first = await call('POST', `/${COMMENT_TASK}/comments`, {
    as: { id: ALICE, role: 'admin' }, body: { comment: 'Farbe ist gekauft.' },
  });
  assert.equal(first.status, 201);
  assert.equal(first.body.data.comment, 'Farbe ist gekauft.');
  assert.equal(first.body.data.author_name, 'alice');
  assert.equal(first.body.data.updated_at, null);
  COMMENT_ID = first.body.data.id;

  await call('POST', `/${COMMENT_TASK}/comments`, {
    as: { id: BOB, role: 'member' }, body: { comment: 'Ich bringe die Rolle mit.' },
  });

  // Eine Unterhaltung liest sich vorwärts - ältester Beitrag zuerst.
  const list = await call('GET', `/${COMMENT_TASK}/comments`, { as: { id: BOB, role: 'member' } });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.data.map((c) => c.comment),
    ['Farbe ist gekauft.', 'Ich bringe die Rolle mit.']);
});

test('Kommentare: leer oder nur Leerzeichen → 400', async () => {
  for (const comment of ['', '   ', null]) {
    const res = await call('POST', `/${COMMENT_TASK}/comments`, {
      as: { id: ALICE, role: 'admin' }, body: { comment },
    });
    assert.equal(res.status, 400, `"${comment}" hätte 400 geben müssen`);
  }
});

test('Kommentare: ändern darf nur, wer geschrieben hat', async () => {
  const fremd = await call('PATCH', `/${COMMENT_TASK}/comments/${COMMENT_ID}`, {
    as: { id: BOB, role: 'member' }, body: { comment: 'Übernommen' },
  });
  assert.equal(fremd.status, 403);

  const eigen = await call('PATCH', `/${COMMENT_TASK}/comments/${COMMENT_ID}`, {
    as: { id: ALICE, role: 'admin' }, body: { comment: 'Farbe ist gekauft (2 Eimer).' },
  });
  assert.equal(eigen.status, 200);
  assert.equal(eigen.body.data.comment, 'Farbe ist gekauft (2 Eimer).');
  // Erst die Nachbesserung setzt den Stempel - sonst trüge jeder Beitrag einen.
  assert.ok(eigen.body.data.updated_at, 'updated_at fehlt nach dem Ändern');
});

test('Kommentare: löschen darf der Autor, und ein Admin zum Moderieren', async () => {
  const bobs = await call('POST', `/${COMMENT_TASK}/comments`, {
    as: { id: BOB, role: 'member' }, body: { comment: 'Doppelt geschrieben.' },
  });
  const bobsId = bobs.body.data.id;

  // Alice ist Admin und darf entfernen, obwohl sie nicht geschrieben hat.
  const moderiert = await call('DELETE', `/${COMMENT_TASK}/comments/${bobsId}`, { as: { id: ALICE, role: 'admin' } });
  assert.equal(moderiert.status, 200);

  const eigener = await call('POST', `/${COMMENT_TASK}/comments`, {
    as: { id: BOB, role: 'member' }, body: { comment: 'Und wieder weg.' },
  });
  const selbst = await call('DELETE', `/${COMMENT_TASK}/comments/${eigener.body.data.id}`, { as: { id: BOB, role: 'member' } });
  assert.equal(selbst.status, 200);

  const rest = await call('GET', `/${COMMENT_TASK}/comments`, { as: { id: ALICE, role: 'admin' } });
  assert.equal(rest.body.data.length, 2);
});

test('Kommentare: ein Mitglied ohne Admin-Rolle moderiert nicht', async () => {
  const alices = await call('POST', `/${COMMENT_TASK}/comments`, {
    as: { id: ALICE, role: 'admin' }, body: { comment: 'Steht hier.' },
  });
  const res = await call('DELETE', `/${COMMENT_TASK}/comments/${alices.body.data.id}`, { as: { id: BOB, role: 'member' } });
  assert.equal(res.status, 403);
});

test('Kommentare: eine private Aufgabe teilt ihre Unterhaltung nicht', async () => {
  const privat = await call('POST', '/', {
    as: { id: ALICE, role: 'admin' }, body: { title: 'Geheim', visibility: 'private' },
  });
  const id = privat.body.data.id;
  await call('POST', `/${id}/comments`, { as: { id: ALICE, role: 'admin' }, body: { comment: 'Nur für mich.' } });

  assert.equal((await call('GET', `/${id}/comments`, { as: { id: BOB, role: 'member' } })).status, 404);
  assert.equal((await call('POST', `/${id}/comments`, { as: { id: BOB, role: 'member' }, body: { comment: 'Hallo?' } })).status, 404);
});

test('Kommentare: eine gelöschte Aufgabe nimmt ihre Unterhaltung mit', async () => {
  const task = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Verschwindet' } });
  const id = task.body.data.id;
  await call('POST', `/${id}/comments`, { as: { id: ALICE, role: 'admin' }, body: { comment: 'Bleibt nicht.' } });
  await call('DELETE', `/${id}`, { as: { id: ALICE, role: 'admin' } });
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM task_comments WHERE task_id = ?').get(id).c, 0);
});

test('Kommentare: erwähnt wird gegen dieselbe Personenliste wie im Browser', async () => {
  // Der Server las für die Benachrichtigung ALLE Nutzer, der Browser hebt gegen
  // `meta/options` hervor - und dort sind Haushaltskräfte ausgenommen. Ein Name,
  // den die Ansicht nicht markiert, darf auch keine Push-Meldung mit dem Titel
  // der Aufgabe und dem Kommentartext auslösen.
  const options = await call('GET', '/meta/options', { as: { id: ALICE, role: 'admin' } });
  const sichtbar = options.body.users.map((u) => u.id);
  assert.ok(!sichtbar.includes(WORKER), 'Vorbedingung: die Haushaltskraft steht nicht in meta/options');

  const { mentionedUserIds } = await import('../public/shared/mentions.ts');
  const alleNutzer = db.prepare('SELECT id, display_name FROM users').all();
  const wieDerServer = db.prepare(`
    SELECT id, display_name FROM users u
    WHERE NOT EXISTS (SELECT 1 FROM housekeeping_workers hw WHERE hw.user_id = u.id)
  `).all();

  const text = '@worker kannst du das übernehmen?';
  assert.deepEqual(mentionedUserIds(text, alleNutzer), [WORKER], 'Vorbedingung: der Name träfe ohne Ausschluss');
  assert.deepEqual(mentionedUserIds(text, wieDerServer), [], 'Haushaltskraft wird nicht benachrichtigt');
});

test('Kommentare: eine beim Bearbeiten dazugekommene Erwähnung wird gemeldet', async () => {
  // Wer beim Korrigieren jemanden dazuholt, meint ihn genauso wie beim
  // Schreiben - vorher lief die Benachrichtigung nur im POST-Pfad.
  const task = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Erwähnung nachtragen' } });
  const created = await call('POST', `/${task.body.data.id}/comments`, {
    as: { id: ALICE, role: 'admin' }, body: { comment: 'Wer macht das?' },
  });
  const patched = await call('PATCH', `/${task.body.data.id}/comments/${created.body.data.id}`, {
    as: { id: ALICE, role: 'admin' }, body: { comment: '@bob machst du das?' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.data.comment, '@bob machst du das?');

  // Die Route liest die Empfänger aus dem Text und nur die NEUEN: eine zweite
  // Korrektur an derselben Erwähnung darf nicht noch einmal melden.
  const { mentionedUserIds } = await import('../public/shared/mentions.ts');
  const users = db.prepare('SELECT id, display_name FROM users').all();
  const vorher = mentionedUserIds('Wer macht das?', users);
  const nachher = mentionedUserIds('@bob machst du das?', users);
  assert.deepEqual(nachher.filter((id) => !vorher.includes(id)), [BOB]);
  assert.deepEqual(nachher.filter((id) => !nachher.includes(id)), []);
});

/**
 * Wem notifyMentions() während `fn` einen Push übergibt. Der Versand läuft
 * synchron nach res.json() im selben Handler an (runExternalJob ruft sofort
 * auf), die Aufrufe sind also gezählt, wenn die Antwort da ist.
 *
 * @param {() => Promise<void>} fn
 * @param {Record<string, unknown>[]} [payloads] nimmt auf, was gesendet wurde
 * @returns {Promise<number[]>}
 */
async function mentionPushes(fn, payloads = []) {
  /** @type {number[]} */
  const pushed = [];
  const original = pushService.sendPushToUser;
  pushService.sendPushToUser = async (_db, userId, payload) => { pushed.push(Number(userId)); payloads.push(payload); return 1; };
  try { await fn(); } finally { pushService.sendPushToUser = original; }
  return pushed;
}

test('Kommentare: wem das Modul entzogen ist, bekommt keine Erwähnungs-Meldung', async () => {
  // Sichtbarkeit der Zeile ist nicht die einzige Hürde: wem das Aufgaben-Modul
  // auf `none` steht, der kommt an die Aufgabe gar nicht heran - und bekäme mit
  // dem Push trotzdem ihren Titel und den Anfang des Kommentars zugestellt.
  const { resolvePermissions } = await import('../server/authorize/index.ts');
  const bob = db.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(BOB);
  // Die Aufgabe selbst bleibt für ihn sichtbar (visibility `all`) - genau
  // deshalb reicht `findVisibleTask` als Prüfung nicht aus.
  const task = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Ohne Modulzugriff', visibility: 'all' } });
  // subject_id wird als TEXT gehalten und auch so abgefragt (`loadSubjectRows`)
  db.prepare(`
    INSERT OR REPLACE INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', 'tasks', 'none')
  `).run(String(BOB));
  try {
    const perms = resolvePermissions(db, bob);
    assert.equal(perms.modules.tasks, 'none', 'Vorbedingung: Bob darf die Aufgaben nicht sehen');
    const gesperrt = await mentionPushes(async () => {
      const posted = await call('POST', `/${task.body.data.id}/comments`, {
        as: { id: ALICE, role: 'admin' }, body: { comment: '@bob liest das nicht' },
      });
      assert.equal(posted.status, 201);
    });
    assert.deepEqual(gesperrt, [], 'Bob ist das Aufgaben-Modul entzogen: kein Push');
  } finally {
    // Auch nach einem roten Befund: sonst erben die folgenden Tests Bobs Sperre.
    db.prepare("DELETE FROM access_permissions WHERE subject_id = ? AND resource_key = 'tasks'").run(String(BOB));
  }
  const wieder = resolvePermissions(db, bob);
  assert.notEqual(wieder.modules.tasks, 'none', 'Aufräumen: Bobs Zugriff ist wiederhergestellt');
  // Gegenprobe in derselben Aufgabe: mit Zugriff kommt die Meldung an, die
  // Stille oben lag also an der Modulprüfung und nicht am Aufbau des Tests.
  /** @type {Record<string, unknown>[]} */
  const payloads = [];
  const offen = await mentionPushes(async () => {
    const posted = await call('POST', `/${task.body.data.id}/comments`, {
      as: { id: ALICE, role: 'admin' }, body: { comment: '@bob jetzt schon' },
    });
    assert.equal(posted.status, 201);
  }, payloads);
  assert.deepEqual(offen, [BOB]);
  // Ein Etikett je Aufgabe, und eine weitere Erwähnung ersetzt still: neu melden
  // darf sich nur eine Erinnerung (#3734).
  assert.equal(payloads[0].tag, `task-comment-${task.body.data.id}`);
  assert.ok(!('renotify' in payloads[0]));
});

test('Kommentare: eine Erwähnung erreicht niemanden, der die Aufgabe nicht sieht', async () => {
  // Eine Erwähnung ist kein Weg, jemandem den Titel einer privaten Aufgabe
  // zuzustellen (findVisibleTask in notifyMentions). Bob hat Zugriff auf das
  // Modul, sieht aber Alices private Aufgabe nicht.
  const privat = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Geheimer Umzug', visibility: 'private' } });
  const offen = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Offener Umzug', visibility: 'all' } });
  /** @type {[typeof privat, number[], string][]} */
  const faelle = [[privat, [], 'private Aufgabe'], [offen, [BOB], 'Gegenprobe: sichtbare Aufgabe']];
  for (const [task, erwartet, label] of faelle) {
    const pushed = await mentionPushes(async () => {
      const posted = await call('POST', `/${task.body.data.id}/comments`, {
        as: { id: ALICE, role: 'admin' }, body: { comment: '@bob kannst du?' },
      });
      assert.equal(posted.status, 201);
    });
    assert.deepEqual(pushed, erwartet, label);
  }
});

// --------------------------------------------------------
// Status beim Anlegen (#807)
//
// Der Dialog zeigte das Feld nur beim Bearbeiten, und der Server hatte den
// zweiten Halt: `validateTaskInput` prüfte einen mitgeschickten Status seit
// jeher, das INSERT schrieb ihn nie. Ein Wert, der validiert und dann still
// verworfen wird, ist die schlechtere Hälfte von beidem - deshalb prüfen die
// Tests nicht nur, DASS der Status ankommt, sondern dass er denselben Weg
// nimmt wie beim Abhaken.
// --------------------------------------------------------
test('POST: ohne Status bleibt es beim ersten Status', async () => {
  const r = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'Ohne Status' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.status, 'open');
});

test('POST: mitgeschickter Status wird geschrieben, nicht still verworfen', async () => {
  const r = await call('POST', '/', {
    as: { id: ALICE, role: 'admin' },
    body: { title: 'Schon angefangen', status: 'in_progress' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.status, 'in_progress', 'Antwort trägt den Status');
  const row = db.prepare('SELECT status FROM tasks WHERE id = ?').get(r.body.data.id);
  assert.equal(row.status, 'in_progress', 'und die Zeile auch');
});

test('POST: erledigt angelegt bucht Punkte und schreibt den Verlauf', async () => {
  const admin = { id: ALICE, role: 'admin' };
  db.prepare('INSERT OR REPLACE INTO reward_participants (user_id, enabled) VALUES (?, 1)').run(BOB);

  const r = await call('POST', '/', {
    as: admin,
    body: { title: `erledigt-angelegt-${randomUUID().slice(0, 8)}`, status: 'done', points: 5, assigned_to: [BOB] },
  });
  assert.equal(r.status, 201);
  const id = r.body.data.id;

  // Die Zahl kommt aus derselben Abfrage wie beim Abhaken weiter oben: ein
  // erledigt angelegter Vorgang darf nicht anders zählen als ein erledigt
  // abgehakter, sonst führen Punktekonto und Verlauf zwei Buchhaltungen.
  const earned = db.prepare("SELECT COALESCE(SUM(delta), 0) AS n FROM reward_ledger WHERE task_id = ? AND type = 'earn'").get(id).n;
  assert.equal(earned, 5, 'Anlegen mit done bucht wie das Abhaken');

  const completions = db.prepare('SELECT COUNT(*) AS n FROM task_completions WHERE task_id = ?').get(id).n;
  assert.equal(completions, 1, 'und steht im Verlauf');
});

test('POST: erledigt angelegte Serie legt die nächste Instanz nach', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const marker = `serie-${randomUUID().slice(0, 8)}`;
  // Die Fälligkeit liegt bewusst in der Zukunft. Liegt sie zurück, holt die
  // Serie beim Erledigen übersprungene Vorkommen bis heute auf (#658, gewollt),
  // und der Nachfolger hinge vom Tag des Testlaufs ab: mit '2026-09-07' war der
  // Test bis zum 14.09.2026 grün und ab dem 15.09. rot.
  const r = await call('POST', '/', {
    as: admin,
    body: {
      title: marker, status: 'done', due_date: '2099-09-07',
      is_recurring: 1, recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO',
    },
  });
  assert.equal(r.status, 201);

  // Ohne den Nachfolger endete die Serie in dem Moment, in dem sie entsteht.
  const rows = db.prepare('SELECT status, due_date FROM tasks WHERE title = ? ORDER BY id').all(marker);
  assert.equal(rows.length, 2, 'erledigte Instanz plus Nachfolger');
  assert.equal(rows[0].status, 'done');
  assert.equal(rows[1].status, 'open');
  assert.equal(rows[1].due_date, '2099-09-14', 'der Nachfolger steht eine Woche später');
});

test('POST: status=archived legt nicht ab, sondern fällt auf den ersten Status', async () => {
  // 'archived' ist seit #688 eine eigene Achse. PUT deutet den Wert für
  // Bestandsclients als „ablegen"; beim Anlegen gibt es nichts abzulegen, und
  // eine Aufgabe, die als Leiche zur Welt käme, wäre kein Anlegen.
  const r = await call('POST', '/', {
    as: { id: ALICE, role: 'admin' },
    body: { title: 'Direkt abgelegt?', status: 'archived' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.status, 'open');
  assert.equal(r.body.data.archived_at, null, 'und liegt nicht in der Ablage');
});

test('POST: ein leerer Status ist kein Status, sondern keiner (Review zu #807)', async () => {
  // `v.oneOf` behandelt undefined, null und '' gleich - alle drei heissen "nicht
  // angegeben" und kommen ohne Fehler durch den Validator. Die erste Fassung des
  // Defaults sah nur `undefined`, also trug ein leeres Auswahlfeld den Wert bis
  // ins INSERT: gegen eine NOT-NULL-Spalte mit CHECK, also 500 auf eine Eingabe,
  // die der eigene Validator eben noch akzeptiert hat.
  // Seit #2810 gilt das nur noch fuer null (das Schema nennt es); '' ist die
  // 400 des Schemas und erreicht das INSERT nie.
  const r = await call('POST', '/', {
    as: { id: ALICE, role: 'admin' },
    body: { title: 'leerer-status-null', status: null },
  });
  assert.equal(r.status, 201, 'status: null darf kein Fehler sein');
  assert.equal(r.body.data.status, 'open', 'und faellt auf den ersten Status');
  assert.equal(r.body.data.archived_at, null);
  const blank = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title: 'leerer-status', status: '' } });
  assert.equal(blank.status, 400);
  assert.equal(blank.body.reason, 'validation');
});

test('POST: das eingegebene Faelligkeitsdatum bleibt stehen (#960)', async () => {
  // Der Server hat es einmal auf das erste Vorkommen der Regel gezogen, damit
  // das DTSTART im CalDAV-Push eindeutig ist. Das ist zurueckgenommen:
  // `due_date` haengt an Vorlauf, Erinnerung und Folgeinstanz, und keine dieser
  // Stellen erfaehrt von einer Verschiebung, die erst in der Route passiert -
  // der Client hat seine Erinnerung da laengst auf dem alten Tag gerechnet.
  const admin = { id: ALICE, role: 'admin' };
  const r = await call('POST', '/', {
    as: admin,
    body: {
      title: 'Zaehlerstand ablesen', start_date: '2026-01-10', due_date: '2026-01-15',
      is_recurring: 1, recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
    },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.due_date, '2026-01-15', 'die Faelligkeit bleibt, wie eingegeben');
  assert.equal(r.body.data.start_date, '2026-01-10', 'und der Vorlauf mit ihr');
});

test('POST: eine Aufgabe, deren einziges Vorkommen sie selbst ist, wird angenommen', async () => {
  // GEGENSTUECK ZUM KALENDER, NICHT SEINE KOPIE. Dort weist der Server eine
  // Serie ohne Vorkommen ab, weil allein die Expansion sie zeigt. Bei Aufgaben
  // liest die Liste `due_date` direkt, und die Regel betrifft erst den
  // Nachfolger: eine Aufgabe am 15. mit "am Monatsletzten, endet am 20." ist
  // am 15. faellig und danach fertig - gueltig, nicht leer. Ein aus dem
  // Kalender uebernommener Guard wies genau die ab.
  const admin = { id: ALICE, role: 'admin' };
  const r = await call('POST', '/', {
    as: admin,
    body: {
      title: 'Einmal und fertig', due_date: '2026-01-15',
      is_recurring: 1, recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120',
    },
  });
  assert.equal(r.status, 201, `erwartet 201, bekommen ${r.status}`);
  assert.equal(r.body.data.due_date, '2026-01-15', 'faellig am eingetragenen Tag');
  // UND SIE IST AUCH ZU SEHEN. Das ist der Punkt: waere sie unsichtbar wie ein
  // leerer Kalendertermin, haette der Guard recht gehabt.
  const liste = await call('GET', '/', { as: admin });
  assert.ok(
    liste.body.data.some((t) => t.id === r.body.data.id),
    'die Aufgabe steht in der Liste'
  );
});

test('PUT: die Regel nachtraeglich ankreuzen verschiebt die Faelligkeit nicht (#960)', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const angelegt = await call('POST', '/', { as: admin, body: { title: 'Erst ohne Regel', due_date: '2026-01-15' } });
  assert.equal(angelegt.body.data.due_date, '2026-01-15');

  const bearbeitet = await call('PUT', `/${angelegt.body.data.id}`, {
    as: admin,
    body: { title: 'Erst ohne Regel', is_recurring: 1, recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1' },
  });
  assert.equal(bearbeitet.status, 200);
  assert.equal(bearbeitet.body.data.due_date, '2026-01-15', 'der Server aendert das Datum nicht');
});

test('PUT: eine Serie ohne Nachfolger bleibt bearbeitbar', async () => {
  // Eine Serie, die keinen Nachfolger mehr hervorbringt, ist kein kaputter
  // Datensatz: die Aufgabe selbst bleibt faellig und muss sich weiter
  // bearbeiten lassen. Ein aus dem Kalender uebernommener Guard sperrte diese
  // Zeile - und weil das Formular bei jedem Speichern alle Felder mitschickt,
  // traf es auch reine Titel-Edits.
  const admin = { id: ALICE, role: 'admin' };
  const angelegt = await call('POST', '/', { as: admin, body: { title: 'Leere Serie', due_date: '2026-01-15' } });
  const id = angelegt.body.data.id;
  // Am Guard vorbei in die Zeile schreiben, wie es der Sync tut.
  db.prepare('UPDATE tasks SET is_recurring = 1, recurrence_rule = ? WHERE id = ?')
    .run('FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120', id);

  const nurTitel = await call('PUT', `/${id}`, {
    as: admin,
    body: {
      title: 'Neuer Titel', due_date: '2026-01-15',
      is_recurring: 1, recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120',
    },
  });
  assert.equal(nurTitel.status, 200, `ein Titel-Edit darf nicht scheitern, bekommen ${nurTitel.status}`);
  assert.equal(nurTitel.body.data.title, 'Neuer Titel');

  // Und auch das Verkuerzen der Regel geht durch: die Aufgabe bleibt am 15.
  // faellig, nur ein Nachfolger entsteht nicht mehr.
  const verkuerzt = await call('PUT', `/${id}`, {
    as: admin,
    body: { title: 'Neuer Titel', is_recurring: 1, recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260118' },
  });
  assert.equal(verkuerzt.status, 200, `erwartet 200, bekommen ${verkuerzt.status}`);
  assert.equal(verkuerzt.body.data.due_date, '2026-01-15', 'die Faelligkeit bleibt stehen');
});

test('PUT: ein Titel-Edit laesst eine eingelesene Serie in Ruhe (#756)', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const angelegt = await call('POST', '/', { as: admin, body: { title: 'Fremd', due_date: '2026-01-15' } });
  const id = angelegt.body.data.id;
  db.prepare('UPDATE tasks SET is_recurring = 1, recurrence_rule = ? WHERE id = ?')
    .run('FREQ=MONTHLY;BYMONTHDAY=-1', id);

  const nurTitel = await call('PUT', `/${id}`, { as: admin, body: { title: 'Neuer Titel' } });
  assert.equal(nurTitel.status, 200);
  assert.equal(nurTitel.body.data.due_date, '2026-01-15', 'die Faelligkeit darf sich nicht bewegen');
});

test('PUT: die Wiederholung laesst sich einschalten, auch ohne Nachfolger', async () => {
  // Eine Aufgabe kann eine Regel tragen, ohne dass `is_recurring` gesetzt ist.
  // Wird sie eingeschaltet und bringt die Regel keinen Nachfolger hervor, ist
  // das kein Fehler: die Aufgabe bleibt an ihrem Tag faellig und laeuft danach
  // aus. Genau diesen Fall wies der frühere Guard ab.
  const admin = { id: ALICE, role: 'admin' };
  const angelegt = await call('POST', '/', { as: admin, body: { title: 'Ruhende Regel', due_date: '2026-01-15' } });
  const id = angelegt.body.data.id;
  db.prepare('UPDATE tasks SET recurrence_rule = ? WHERE id = ?')
    .run('FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120', id);

  const ein = await call('PUT', `/${id}`, { as: admin, body: { is_recurring: 1 } });
  assert.equal(ein.status, 200, `das Einschalten ist erlaubt, bekommen ${ein.status}`);

  // Eine Regel MIT Vorkommen laesst sich dagegen einschalten.
  db.prepare('UPDATE tasks SET recurrence_rule = ? WHERE id = ?').run('FREQ=MONTHLY;BYMONTHDAY=-1', id);
  const ok = await call('PUT', `/${id}`, { as: admin, body: { is_recurring: 1 } });
  assert.equal(ok.status, 200, `erwartet 200, bekommen ${ok.status}`);
  assert.equal(ok.body.data.due_date, '2026-01-15', 'und das Datum bleibt stehen');
});

// --------------------------------------------------------
// PATCH /:id/status: wer hat es getan (#1205)
// --------------------------------------------------------
test('PATCH status: done_by_user_id landet im Verlauf und bucht die Punkte dorthin', async () => {
  const admin = { id: ALICE, role: 'admin' };
  db.prepare('INSERT OR IGNORE INTO reward_participants (user_id, enabled) VALUES (?, 1)').run(BOB);

  const created = await call('POST', '/', { as: admin, body: { title: `getan-von-${randomUUID().slice(0, 8)}`, points: 7 } });
  assert.equal(created.status, 201);
  const id = created.body.data.id;

  // ALICE hakt ab, BOB hat es getan - die Aufgabe ist niemandem zugewiesen.
  const r = await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done', done_by_user_id: BOB } });
  assert.equal(r.status, 200);

  const row = db.prepare('SELECT user_id, done_by_user_id FROM task_completions WHERE task_id = ?').get(id);
  assert.equal(row.user_id, ALICE, 'wer abgehakt hat');
  assert.equal(row.done_by_user_id, BOB, 'wer es getan hat');

  const earn = db.prepare("SELECT user_id, delta FROM reward_ledger WHERE task_id = ? AND type = 'earn'").all(id);
  assert.equal(earn.length, 1);
  assert.equal(earn[0].user_id, BOB, 'ohne die Angabe haette ALICE als handelnde Person gebucht');
  assert.equal(earn[0].delta, 7);
});

test('PATCH status: das Zuruecknehmen holt die Punkte der benannten Person zurueck', async () => {
  const admin = { id: ALICE, role: 'admin' };
  db.prepare('INSERT OR IGNORE INTO reward_participants (user_id, enabled) VALUES (?, 1)').run(BOB);

  const created = await call('POST', '/', { as: admin, body: { title: `zurueck-${randomUUID().slice(0, 8)}`, points: 9 } });
  const id = created.body.data.id;
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done', done_by_user_id: BOB } });
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'open' } });

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_completions WHERE task_id = ?').get(id).n, 0);
  // Seit #1607 bleibt die earn-Zeile stehen und eine Gegenbuchung hebt sie auf:
  // gemessen wird deshalb, was bei der Person ankommt, nicht die Zeilenzahl.
  const rows = db.prepare('SELECT user_id, delta, type FROM reward_ledger WHERE task_id = ? ORDER BY id ASC').all(id);
  assert.deepEqual(rows, [
    { user_id: BOB, delta: 9, type: 'earn' },
    { user_id: BOB, delta: -9, type: 'reversal' },
  ], 'die Gegenbuchung trifft die benannte Person, nicht die abhakende');
});

test('PATCH status: eine Person ausserhalb des Haushalts wird abgewiesen', async () => {
  // WORKER ist Haushaltshilfe, also kein Mitglied (#1207) - dieselbe Grenze,
  // die auch das Zuweisen zieht.
  const admin = { id: ALICE, role: 'admin' };
  const created = await call('POST', '/', { as: admin, body: { title: `fremd-${randomUUID().slice(0, 8)}` } });
  const id = created.body.data.id;

  const r = await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done', done_by_user_id: WORKER } });
  assert.equal(r.status, 400);
  assert.equal(db.prepare('SELECT status FROM tasks WHERE id = ?').get(id).status, 'open',
    'der abgewiesene Request darf den Status nicht trotzdem gesetzt haben');
});

test('PATCH status: eine Angabe an einem Wechsel ohne Erledigung wird still verworfen', async () => {
  // Eine Sammelaktion, die alles auf 'open' setzt, schickt dasselbe Feld mit -
  // sie soll daran nicht scheitern, und es soll auch nichts entstehen.
  const admin = { id: ALICE, role: 'admin' };
  const created = await call('POST', '/', { as: admin, body: { title: `kein-done-${randomUUID().slice(0, 8)}` } });
  const id = created.body.data.id;

  const r = await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'in_progress', done_by_user_id: BOB } });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_completions WHERE task_id = ?').get(id).n, 0);
});

test('PATCH status: ohne die Angabe verhaelt sich die Route wie vorher', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const created = await call('POST', '/', { as: admin, body: { title: `wie-vorher-${randomUUID().slice(0, 8)}` } });
  const id = created.body.data.id;

  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });
  const row = db.prepare('SELECT user_id, done_by_user_id FROM task_completions WHERE task_id = ?').get(id);
  assert.equal(row.user_id, ALICE);
  assert.equal(row.done_by_user_id, null);
});

test('PATCH status: eine Person, die es gar nicht gibt, ist 400 und nicht 500', async () => {
  // `newNonMembers` meldet bewusst NUR existierende Nicht-Mitglieder (es sagt
  // das selbst in seinem Kommentar) - eine geloeschte oder erfundene ID kommt
  // durch. Sie landete dann im FK der neuen Spalte, `INSERT OR IGNORE`
  // unterdrueckt FOREIGN-KEY-Verletzungen nicht, die ganze Transaktion rollte
  // zurueck und der Aufrufer bekam 500 statt der zugesagten 400 - samt einem
  // Statuswechsel, der stillschweigend nicht stattgefunden hatte.
  const admin = { id: ALICE, role: 'admin' };
  const created = await call('POST', '/', { as: admin, body: { title: `geist-${randomUUID().slice(0, 8)}` } });
  const id = created.body.data.id;

  const r = await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done', done_by_user_id: 999999 } });
  assert.equal(r.status, 400);
  assert.equal(db.prepare('SELECT status FROM tasks WHERE id = ?').get(id).status, 'open');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_completions WHERE task_id = ?').get(id).n, 0);
});

test('PATCH status: ein unbrauchbares done_by_user_id blockiert keinen Wechsel, der gar nicht abhakt', async () => {
  // Der vorige Test deckt den Weg NACH done ab; hier geht es um jeden anderen.
  // Eine Sammelaktion schickt dieselbe Nutzlast fuer alle Zeilen - sie darf
  // nicht daran scheitern, dass ein Feld mitfaehrt, das an diesem Uebergang
  // ohnehin nichts bewirkt. Der erste Test dazu nahm ein GUELTIGES Mitglied und
  // haette diesen Fall nie gesehen.
  const admin = { id: ALICE, role: 'admin' };
  const created = await call('POST', '/', { as: admin, body: { title: `mitgeschickt-${randomUUID().slice(0, 8)}` } });
  const id = created.body.data.id;

  const toProgress = await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'in_progress', done_by_user_id: 999999 } });
  assert.equal(toProgress.status, 200);
  assert.equal(db.prepare('SELECT status FROM tasks WHERE id = ?').get(id).status, 'in_progress');

  const toWorker = await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'open', done_by_user_id: WORKER } });
  assert.equal(toWorker.status, 200, 'auch ein Nicht-Mitglied blockiert den Weg zurueck nicht');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_completions WHERE task_id = ?').get(id).n, 0);
});

test('PATCH status: eine bereits erledigte Aufgabe nimmt keine neue Benennung an', async () => {
  // done -> done ist kein Uebergang. Wuerde die Pruefung hier greifen, waere
  // das eine Fehlermeldung fuer etwas, das ohnehin nichts schreibt; wuerde die
  // Benennung greifen, waere es eine zweite, stille Korrekturmoeglichkeit neben
  // dem dokumentierten Weg (zuruecknehmen und neu abhaken).
  const admin = { id: ALICE, role: 'admin' };
  const created = await call('POST', '/', { as: admin, body: { title: `schon-done-${randomUUID().slice(0, 8)}` } });
  const id = created.body.data.id;
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done', done_by_user_id: BOB } });

  const again = await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done', done_by_user_id: 999999 } });
  assert.equal(again.status, 200);
  assert.equal(db.prepare('SELECT done_by_user_id FROM task_completions WHERE task_id = ?').get(id).done_by_user_id, BOB);
});

// --------------------------------------------------------
// Wiederöffnen bucht gegen, statt die Gutschrift zu löschen (#1607)
// --------------------------------------------------------

/** Ein frisches, teilnehmendes Mitglied - die Salden der anderen Tests stören nicht. */
function seedEarner(prefix) {
  const id = seedUser(prefix, 'member');
  db.prepare('INSERT INTO reward_participants (user_id, enabled) VALUES (?, 1)').run(id);
  return id;
}

const ledgerOf = (userId) => db.prepare(
  'SELECT delta, type, task_id FROM reward_ledger WHERE user_id = ? ORDER BY id ASC',
).all(userId);
const balanceOf = (userId) => db.prepare(
  'SELECT COALESCE(SUM(delta), 0) AS n FROM reward_ledger WHERE user_id = ?',
).get(userId).n;

test('Wiederöffnen lässt die Gutschrift im Verlauf stehen und bucht sie sichtbar zurück (#1607)', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const kid = seedEarner('kid-reopen');
  const created = await call('POST', '/', { as: admin, body: { title: `reopen-${randomUUID().slice(0, 8)}`, points: 60, assigned_to: [kid] } });
  const id = created.body.data.id;

  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });
  // Die Meldung: 50 Punkte sind schon für eine Prämie reserviert.
  db.prepare("INSERT INTO reward_ledger (user_id, delta, type, reason) VALUES (?, -50, 'redeem', 'Eis')").run(kid);
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'open' } });

  assert.deepEqual(ledgerOf(kid), [
    { delta: 60, type: 'earn', task_id: id },
    { delta: -50, type: 'redeem', task_id: null },
    { delta: -60, type: 'reversal', task_id: id },
  ], 'der Verlauf erzählt alle drei Schritte');
  assert.equal(balanceOf(kid), -50, 'der Saldo ist ehrlich im Minus und erklärt sich aus dem Verlauf');
});

test('Erneutes Erledigen nach dem Wiederöffnen vergibt genau einmal neu (#1607)', async () => {
  const admin = { id: ALICE, role: 'admin' };
  const kid = seedEarner('kid-redo');
  const created = await call('POST', '/', { as: admin, body: { title: `redo-${randomUUID().slice(0, 8)}`, points: 30, assigned_to: [kid] } });
  const id = created.body.data.id;

  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'open' } });
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });
  // done -> done ist kein Übergang und darf nichts buchen.
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });

  assert.deepEqual(ledgerOf(kid).map((r) => [r.type, r.delta]), [
    ['earn', 30], ['reversal', -30], ['earn', 30],
  ]);
  assert.equal(balanceOf(kid), 30);

  // Zweimal zurück: die zweite Rücknahme findet nichts Offenes mehr.
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'open' } });
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'in_progress' } });
  assert.equal(balanceOf(kid), 0);
  assert.equal(ledgerOf(kid).length, 4, 'open -> in_progress bucht nicht noch einmal gegen');
});

test('Eine wiederkehrende Aufgabe bucht beim Weiterrollen keine Gegenbuchung (#1607)', async () => {
  // Die Serie setzt nie dieselbe Zeile zurück: Erledigen legt eine NEUE
  // Instanz an, die erledigte bleibt 'done'. Es gibt also keinen Übergang
  // weg von 'done', an dem eine Gegenbuchung hängen könnte.
  const admin = { id: ALICE, role: 'admin' };
  const kid = seedEarner('kid-serie');
  const created = await call('POST', '/', {
    as: admin,
    body: {
      title: `serie-${randomUUID().slice(0, 8)}`, points: 10, assigned_to: [kid],
      is_recurring: true, recurrence_rule: 'FREQ=WEEKLY', due_date: '2031-03-03',
    },
  });
  const id = created.body.data.id;
  await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });

  const followup = db.prepare('SELECT id, status FROM tasks WHERE recurrence_origin_id = ? AND parent_task_id IS NULL').get(id);
  assert.equal(followup.status, 'open', 'die Folgeinstanz ist eine eigene Zeile');
  assert.equal(db.prepare('SELECT status FROM tasks WHERE id = ?').get(id).status, 'done');
  assert.deepEqual(ledgerOf(kid).map((r) => [r.type, r.delta, r.task_id]), [['earn', 10, id]]);
});

// --------------------------------------------------------
// Eine Serie zahlt je Person einmal am Tag (#1603)
//
// DIE UHR IST FESTGENAGELT. Der Deckel fragt "heute" - mit der echten Uhr
// wäre ein Test um Mitternacht entweder rot oder sagte nichts. Gemockt wird nur
// `Date` (nicht die Timer, an denen fetch und der Server hängen): daraus liest
// der Deckel den Tag, und daraus schreibt er den Zeitpunkt der Gutschrift.
// Die Zone steht ausdrücklich, damit der Lauf nicht an `TZ` der Maschine hängt.
// --------------------------------------------------------

function pinClock(t, iso) {
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'Europe/Berlin') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  t.mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
  t.after(() => db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run());
}

for (const fromCompletion of [true, false]) {
  test(`Serie ${fromCompletion ? 'ab Erledigung' : 'ab Fälligkeit'}: mehrfaches Abhaken am selben Tag bringt eine Gutschrift (#1603)`, async (t) => {
    pinClock(t, '2031-03-03T09:00:00Z');
    const admin = { id: ALICE, role: 'admin' };
    const kid = seedEarner(`kid-deckel-${fromCompletion ? 'e' : 'f'}`);
    const title = `deckel-${randomUUID().slice(0, 8)}`;
    const created = await call('POST', '/', {
      as: admin,
      body: {
        title, points: 10, assigned_to: [kid], is_recurring: true, recurrence_rule: 'FREQ=DAILY',
        recurrence_from_completion: fromCompletion, due_date: '2031-03-04',
      },
    });
    assert.equal(created.status, 201);

    // Dreimal hintereinander: jeder Haken legt eine NEUE Instanz an, die sich
    // sofort wieder abhaken lässt.
    let id = created.body.data.id;
    for (let i = 0; i < 3; i++) {
      const r = await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });
      assert.equal(r.status, 200, 'das Abhaken selbst bleibt erlaubt');
      const next = followupOf(id);
      assert.ok(next, 'und rollt die Serie weiter');
      id = next.id;
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE title = ? AND status = 'done'").get(title).n, 3);
    assert.equal(balanceOf(kid), 10, 'drei Haken an einem Tag sind eine Gutschrift');

    // Am nächsten Haushaltstag zahlt die Serie wieder - genau einmal.
    t.mock.timers.setTime(new Date('2031-03-04T09:00:00Z').getTime());
    await call('PATCH', `/${id}/status`, { as: admin, body: { status: 'done' } });
    await call('PATCH', `/${followupOf(id).id}/status`, { as: admin, body: { status: 'done' } });
    assert.equal(balanceOf(kid), 20);
  });
}

test('Serie: die Gutschrift einer GELÖSCHTEN Vorgängerin sperrt die Folgeinstanz weiter (#1603)', async (t) => {
  // Das Löschen der erledigten Instanz nimmt der Folgeinstanz den Verweis
  // (recurrence_origin_id ist ON DELETE SET NULL) und der Gutschrift die
  // task_id. Hinge der Deckel an der Kette, wäre "erledigen, löschen,
  // erledigen" derselbe Punktehahn wie vorher, nur mit einem Klick mehr.
  pinClock(t, '2031-03-10T09:00:00Z');
  const admin = { id: ALICE, role: 'admin' };
  const kid = seedEarner('kid-geloescht');
  const created = await call('POST', '/', {
    as: admin,
    body: { title: `geloescht-${randomUUID().slice(0, 8)}`, points: 10, assigned_to: [kid], is_recurring: true, recurrence_rule: 'FREQ=DAILY', due_date: '2031-03-11' },
  });
  const a = created.body.data.id;
  await call('PATCH', `/${a}/status`, { as: admin, body: { status: 'done' } });
  const b = followupOf(a).id;
  assert.equal(db.prepare('SELECT recurrence_series_id FROM tasks WHERE id = ?').get(b).recurrence_series_id, a, 'die Serie reist als Wert mit');
  assert.equal((await call('DELETE', `/${a}`, { as: admin })).status < 300, true);
  assert.equal(db.prepare('SELECT recurrence_origin_id FROM tasks WHERE id = ?').get(b).recurrence_origin_id, null, 'Vorbedingung: der Verweis ist weg');

  await call('PATCH', `/${b}/status`, { as: admin, body: { status: 'done' } });
  assert.equal(balanceOf(kid), 10, 'die Gutschrift der gelöschten Instanz zählt für heute weiter');
});

test('Serie: eine Teilaufgabe zahlt am selben Tag nicht noch einmal, auch wenn die Folgeinstanz seit Tagen steht (#1603)', async (t) => {
  // Die Hauptaufgabe wird am 1. abgehakt, ihre Teilaufgabe bleibt liegen. Die
  // Folgeinstanz mit der KOPIE der Teilaufgabe steht dann vier Tage herum. Am
  // 5. werden Original und Kopie abgehakt: dieselbe Teilaufgabe, derselbe Tag.
  pinClock(t, '2031-04-01T09:00:00Z');
  const admin = { id: ALICE, role: 'admin' };
  const kid = seedEarner('kid-teilaufgabe');
  const created = await call('POST', '/', {
    as: admin,
    body: { title: `teil-${randomUUID().slice(0, 8)}`, points: 0, is_recurring: true, recurrence_rule: 'FREQ=DAILY', due_date: '2031-04-02' },
  });
  const a = created.body.data.id;
  const sub = await call('POST', '/', { as: admin, body: { title: 'Schritt', points: 5, parent_task_id: a, assigned_to: [kid] } });
  assert.equal(sub.status, 201);
  const sa = sub.body.data.id;
  await call('PATCH', `/${a}/status`, { as: admin, body: { status: 'done' } });
  const b = followupOf(a).id;
  const sb = db.prepare('SELECT id FROM tasks WHERE parent_task_id = ?').get(b).id;

  t.mock.timers.setTime(new Date('2031-04-05T09:00:00Z').getTime());
  await call('PATCH', `/${sa}/status`, { as: admin, body: { status: 'done' } });
  assert.equal(balanceOf(kid), 5);
  await call('PATCH', `/${sb}/status`, { as: admin, body: { status: 'done' } });
  assert.equal(balanceOf(kid), 5, 'Original und Kopie am selben Tag: eine Gutschrift');

  // Und über mehrere Generationen: die Kopie der Kopie gehört zur selben Serie.
  await call('PATCH', `/${b}/status`, { as: admin, body: { status: 'done' } });
  const sc = db.prepare('SELECT id FROM tasks WHERE parent_task_id = ?').get(followupOf(b).id).id;
  await call('PATCH', `/${sc}/status`, { as: admin, body: { status: 'done' } });
  assert.equal(balanceOf(kid), 5);
  assert.deepEqual(
    db.prepare('SELECT recurrence_series_id AS s FROM tasks WHERE id IN (?, ?) ORDER BY id').all(sb, sc).map((r) => r.s),
    [sa, sa], 'jede Kopie trägt die erste Teilaufgabe als Serie, nicht ihre direkte Vorgängerin',
  );
});

test('Serie: Original und Kopie einer Teilaufgabe zahlen auch in umgekehrter Reihenfolge nur einmal (#1603)', async (t) => {
  // Der Weg aus dem Review: S1 abhaken, Elternaufgabe erledigen (S2 entsteht),
  // S1 wieder öffnen, S2 abhaken, S1 erneut abhaken. Eine Suche, die von S1 aus
  // nur RÜCKWÄRTS über die Vorgänger läuft, findet die Gutschrift der jüngeren
  // Kopie S2 nie - und Teilaufgaben stehen nicht im Verlauf, über den sich die
  // Serie sonst in beide Richtungen fände.
  pinClock(t, '2031-05-05T09:00:00Z');
  const admin = { id: ALICE, role: 'admin' };
  const kid = seedEarner('kid-rueckwaerts');
  const created = await call('POST', '/', {
    as: admin,
    body: { title: `rueck-${randomUUID().slice(0, 8)}`, points: 0, is_recurring: true, recurrence_rule: 'FREQ=DAILY', due_date: '2031-05-06' },
  });
  const tId = created.body.data.id;
  const s1 = (await call('POST', '/', { as: admin, body: { title: 'Schritt', points: 5, parent_task_id: tId, assigned_to: [kid] } })).body.data.id;
  const tick = (id, status) => call('PATCH', `/${id}/status`, { as: admin, body: { status } });

  await tick(s1, 'done');
  await tick(tId, 'done');
  const s2 = db.prepare('SELECT id FROM tasks WHERE parent_task_id = ?').get(followupOf(tId).id).id;
  await tick(s1, 'open');
  assert.equal(balanceOf(kid), 0);
  await tick(s2, 'done');
  assert.equal(balanceOf(kid), 5, 'S2 zahlt: die Gutschrift von S1 ist zurückgenommen');
  await tick(s1, 'done');
  assert.equal(balanceOf(kid), 5, 'S1 zahlt nicht noch einmal: die Serie ist für heute über S2 vergütet');
});

// --------------------------------------------------------
// #2705: Das Faelligkeitsdatum geht, die Erinnerungen gehen mit
// --------------------------------------------------------
// Eine Erinnerung braucht ein Datum. Die Regel stand nur im Formular; der
// Trigger aus Migration 292 haelt sie fuer jeden Schreibweg - auch fuer die
// Erinnerungen ANDERER Mitglieder, die kein Formular je loeschen konnte.

/**
 * @param {number|bigint} taskId
 * @param {number|bigint} userId
 * @param {string} [entityType]
 */
function seedReminder(taskId, userId, entityType = 'task') {
  db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES (?, ?, '2026-11-13T16:00:00', ?)
  `).run(entityType, taskId, userId);
}

/** @param {number|bigint} taskId */
function taskReminderOwners(taskId) {
  return db.prepare("SELECT created_by FROM reminders WHERE entity_type = 'task' AND entity_id = ? ORDER BY created_by")
    .all(taskId).map((/** @type {any} */ r) => Number(r.created_by));
}

/** @param {string} title */
async function dueTask(title) {
  const r = await call('POST', '/', { as: { id: ALICE, role: 'admin' }, body: { title, due_date: '2026-11-13', due_time: '18:00' } });
  assert.equal(r.status, 201);
  return r.body.data.id;
}

test('#2705: PUT ohne due_date loescht alle Erinnerungen der Aufgabe und nennt die der anderen', async () => {
  const id = await dueTask('Stromrechnung bezahlen');
  seedReminder(id, ALICE);
  seedReminder(id, BOB);
  // Dieselbe Zahl als Id einer anderen Art: die bleibt unberuehrt.
  seedReminder(id, BOB, 'event');
  const r = await call('PUT', `/${id}`, { as: { id: ALICE, role: 'admin' }, body: { due_date: null, due_time: null } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.due_date, null);
  assert.deepEqual(taskReminderOwners(id), [], 'die eigene und die fremde Erinnerung sind weg');
  assert.equal(r.body.data.reminders_removed_others, 1, 'eine davon gehoerte Bob');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE entity_type = 'event' AND entity_id = ?").get(id).n, 1);
  db.prepare("DELETE FROM reminders WHERE entity_type = 'event' AND entity_id = ?").run(id);
});

test('#2705 Review: die Antwort nennt ALLE eigenen Erinnerungen, die mitgingen - Rueckgaengig braucht die ganze Menge', async () => {
  const id = await dueTask('Zwei Erinnerungen');
  const ins = db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, pushed_at, dismissed)
    VALUES ('task', ?, ?, ?, ?, ?)
  `);
  // GET /reminders liefert nur die juengste Zeile; PUT /reminders legt bis zu
  // fuenf an. Die Leseansicht kannte also nicht alle eigenen.
  // Die spaetere zuerst: die Antwort sortiert nach Zeitpunkt, nicht nach Zeile.
  ins.run(id, '2026-11-13T16:00:00', ALICE, null, 0);
  ins.run(id, '2026-11-13T08:00:00', ALICE, '2026-11-13T08:00:03.000Z', 0);
  ins.run(id, '2026-11-13T12:00:00', ALICE, null, 1);
  seedReminder(id, BOB);
  const r = await call('PUT', `/${id}`, { as: { id: ALICE, role: 'admin' }, body: { due_date: null, due_time: null } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.reminders_removed_own, [
    { remind_at: '2026-11-13T08:00:00', sent: true },
    { remind_at: '2026-11-13T16:00:00', sent: false },
  ], 'beide eigenen, die weggeklickte nicht, die fremde nicht');
  assert.equal(r.body.data.reminders_removed_others, 1);
  const again = await call('PUT', `/${id}`, { as: { id: ALICE, role: 'admin' }, body: { title: 'Zwei Erinnerungen!' } });
  assert.deepEqual(again.body.data.reminders_removed_own, [], 'ohne Uebergang geht nichts');
});

test('#2705: bleibt das Datum, bleiben die Erinnerungen - auch wenn nur die Uhrzeit geht', async () => {
  const id = await dueTask('Reifen wechseln');
  seedReminder(id, ALICE);
  seedReminder(id, BOB);
  const title = await call('PUT', `/${id}`, { as: { id: ALICE, role: 'admin' }, body: { title: 'Reifen wechseln (Winter)' } });
  assert.equal(title.body.data.reminders_removed_others, 0);
  const time = await call('PUT', `/${id}`, { as: { id: ALICE, role: 'admin' }, body: { due_time: null } });
  assert.equal(time.status, 200);
  assert.equal(time.body.data.due_time, null);
  assert.deepEqual(taskReminderOwners(id), [Number(ALICE), Number(BOB)].sort((a, b) => a - b));
  assert.equal(time.body.data.reminders_removed_others, 0);
});

test('#2705: der Trigger gilt fuer jeden Schreibweg - gemessen wird der Uebergang, nicht der Zustand', () => {
  const id = Number(db.prepare(`
    INSERT INTO tasks (title, category, due_date, created_by) VALUES ('Aus CalDAV', 'misc', '2026-11-13', ?)
  `).run(ALICE).lastInsertRowid);
  seedReminder(id, BOB);
  // So schreibt ein CalDAV-Abruf ein entferntes DUE: direkt in die Zeile.
  db.prepare('UPDATE tasks SET due_date = NULL, due_time = NULL WHERE id = ?').run(id);
  assert.deepEqual(taskReminderOwners(id), []);
  // Eine Aufgabe, die schon ohne Datum dasteht, verliert bei einer anderen
  // Aenderung nichts: der Trigger fragt nach dem Uebergang.
  seedReminder(id, BOB);
  db.prepare("UPDATE tasks SET title = 'Aus CalDAV (neu)', due_date = NULL WHERE id = ?").run(id);
  assert.deepEqual(taskReminderOwners(id), [Number(BOB)]);
  db.prepare("DELETE FROM reminders WHERE entity_type = 'task' AND entity_id = ?").run(id);
});

test('#2705: eine weggeklickte Erinnerung eines anderen wird nicht als verloren gemeldet', async () => {
  const id = await dueTask('Muell rausbringen');
  seedReminder(id, ALICE);
  seedReminder(id, BOB);
  // Bob hat seine Erinnerung gelesen und weggeklickt: nichts Sichtbares geht.
  db.prepare("UPDATE reminders SET dismissed = 1 WHERE entity_type = 'task' AND entity_id = ? AND created_by = ?")
    .run(id, BOB);
  const r = await call('PUT', `/${id}`, { as: { id: ALICE, role: 'admin' }, body: { due_date: null, due_time: null } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.reminders_removed_others, 0, 'weggeklickt zaehlt nicht (wie GET /reminders)');
  assert.deepEqual(taskReminderOwners(id), [], 'die Zeile selbst geht trotzdem mit dem Datum');
});

// --------------------------------------------------------
// #2705, Review: „Rueckgaengig" und die eigene, schon gemeldete Erinnerung
// --------------------------------------------------------
// PUT /reminders schreibt nach dem Loeschen durch den Trigger frische Zeilen
// ohne `pushed_at`. Gemessen: meldet sich eine Erinnerung, die schon
// gegangen war und in der Vergangenheit liegt, nach „Rueckgaengig" noch einmal?

/**
 * Ein Lauf des Meldedienstes; liefert, wie viele Meldungen rausgingen.
 * @param {Date} now
 */
async function deliverDue(now) {
  const sent = [];
  await processDueNotifications(db, {
    channelStore: createNotificationChannelStore({ db }),
    pushService: /** @type {any} */ ({
      sendPushToUser: async (/** @type {unknown} */ _userId, /** @type {unknown} */ payload) => { sent.push(payload); return 1; },
    }),
    now,
  });
  return sent.length;
}

test('#2705 Review: Rueckgaengig bringt eine schon gemeldete Erinnerung nicht noch einmal', async () => {
  // Was frühere Tests offen liessen, zaehlt hier nicht mit.
  db.prepare("UPDATE reminders SET pushed_at = '2000-01-01T00:00:00Z' WHERE pushed_at IS NULL").run();
  // Ohne Abo hat Alice kein Ziel, und die Zeile gilt sofort als erledigt.
  db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/alice', 'k', 'a')").run(ALICE);
  const id = await dueTask('Steuererklaerung abgeben');
  const asAlice = { as: { id: ALICE, role: 'admin' } };
  const put = await fetch(`${remindersBase}/?entity_type=task&entity_id=${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ remind_ats: ['2026-11-13T16:00:00'] }),
  });
  assert.equal(put.status, 200);
  const later = new Date('2026-11-13T17:00:00Z');
  assert.equal(await deliverDue(later), 1, 'Positivkontrolle: die Erinnerung geht beim ersten Lauf raus');
  const pushed = db.prepare("SELECT pushed_at FROM reminders WHERE entity_type = 'task' AND entity_id = ?").get(id);
  assert.ok(pushed.pushed_at, 'Ausgangslage: die Erinnerung ist schon gemeldet');

  const putReminders = (/** @type {object} */ body) => fetch(`${remindersBase}/?entity_type=task&entity_id=${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  // Genau der Undo-Pfad aus task-due.js: Datum entfernen (der Trigger loescht),
  // Datum zurueck, Erinnerungen zurueckschreiben.
  const clearAndRestore = async (/** @type {object} */ body) => {
    await call('PUT', `/${id}`, { ...asAlice, body: { due_date: null, due_time: null } });
    assert.deepEqual(taskReminderOwners(id), []);
    await call('PUT', `/${id}`, { ...asAlice, body: { due_date: '2026-11-13', due_time: '18:00' } });
    assert.equal((await putReminders(body)).status, 200);
  };

  // BEFUND: ohne Hinweis ist die zurueckgeschriebene Zeile frisch, ohne
  // `pushed_at` - und die vergangene Erinnerung geht ein zweites Mal raus.
  await clearAndRestore({ remind_ats: ['2026-11-13T16:00:00'] });
  assert.equal(await deliverDue(later), 1, 'ohne already_sent meldet sich die Erinnerung erneut (der Befund)');

  // FIX: Undo sagt, dass sie schon gemeldet war.
  await clearAndRestore({ remind_ats: ['2026-11-13T16:00:00'], already_sent: ['2026-11-13T16:00:00'] });
  assert.equal(await deliverDue(later), 0, 'mit already_sent meldet sich die vergangene Erinnerung nicht erneut');
  // Eine, die noch NICHT gemeldet war, bleibt ausstehend und geht raus.
  await clearAndRestore({ remind_ats: ['2026-11-13T16:00:00', '2026-11-13T16:30:00'], already_sent: ['2026-11-13T16:00:00'] });
  assert.equal(await deliverDue(later), 1, 'nur die ungemeldete Zeile geht raus');
});

test('#2705 Review: already_sent wird wie remind_ats geprueft und wirkt nur auf Zeitpunkte der Menge', async () => {
  const id = await dueTask('Pruefung already_sent');
  const url = `${remindersBase}/?entity_type=task&entity_id=${id}`;
  const put = (/** @type {object} */ body) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await put({ remind_ats: ['2026-11-13T16:00:00'], already_sent: 'x' })).status, 400, 'kein Array');
  assert.equal((await put({ remind_ats: ['2026-11-13T16:00:00'], already_sent: ['kein Datum'] })).status, 400, 'kein Zeitpunkt');
  // Ein Zeitpunkt, der nicht in der Menge steht, wird ignoriert (und legt nichts an).
  const ok = await put({ remind_ats: ['2026-11-13T16:00:00'], already_sent: ['2026-11-13T09:00:00'] });
  assert.equal(ok.status, 200);
  const rows = db.prepare("SELECT remind_at, pushed_at FROM reminders WHERE entity_type = 'task' AND entity_id = ?").all(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].pushed_at, null, 'nicht genannt, nicht als gemeldet markiert');
  db.prepare("DELETE FROM reminders WHERE entity_type = 'task' AND entity_id = ?").run(id);
});

// --------------------------------------------------------
// #2705, Review: der echte CalDAV-Weg (upsertTask), nicht nur ein UPDATE
// --------------------------------------------------------
const CALDAV_ACCOUNT = Number(db.prepare(
  "INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('Fake', 'https://dav.example/', 'u', 'p')",
).run().lastInsertRowid);

// upsertTask tippt die Objekt-URL als null; der Abruf reicht eine Zeichenkette.
const OBJECT_URL = /** @type {any} */ ('/l/c1.ics');

/** @param {string} uid @param {string|null} due */
const vtodoOf = (uid, due) => parseVTODO([
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//EN',
  'BEGIN:VTODO', `UID:${uid}`, 'DTSTAMP:20261101T090000Z', `SUMMARY:Aufgabe ${uid}`,
  ...(due ? [`DUE;VALUE=DATE:${due}`] : []),
  'END:VTODO', 'END:VCALENDAR',
].join('\r\n'))[0];

test('#2705 Review: ein VTODO, dem die andere App DUE genommen hat, nimmt die Erinnerungen mit - jeder Abruf davor nicht', () => {
  const id = Number(upsertTask(db, vtodoOf('clear-due-1', '20261113'), CALDAV_ACCOUNT, ALICE, OBJECT_URL));
  assert.equal(db.prepare('SELECT due_date FROM tasks WHERE id = ?').get(id).due_date, '2026-11-13');
  seedReminder(id, ALICE);
  seedReminder(id, BOB);
  // Jeder Abruf schreibt due_date erneut, auch unveraendert: keine Wirkung.
  upsertTask(db, vtodoOf('clear-due-1', '20261113'), CALDAV_ACCOUNT, ALICE, OBJECT_URL);
  assert.deepEqual(taskReminderOwners(id), [Number(ALICE), Number(BOB)].sort((a, b) => a - b));
  // Die andere App hat DUE entfernt.
  upsertTask(db, vtodoOf('clear-due-1', null), CALDAV_ACCOUNT, ALICE, OBJECT_URL);
  assert.equal(db.prepare('SELECT due_date FROM tasks WHERE id = ?').get(id).due_date, null);
  assert.deepEqual(taskReminderOwners(id), [], 'alle Erinnerungen gehen mit dem Datum');
  // Und weitere Abrufe ohne DUE aendern nichts mehr (Uebergang, nicht Zustand).
  seedReminder(id, BOB);
  upsertTask(db, vtodoOf('clear-due-1', null), CALDAV_ACCOUNT, ALICE, OBJECT_URL);
  assert.deepEqual(taskReminderOwners(id), [Number(BOB)]);
  db.prepare("DELETE FROM reminders WHERE entity_type = 'task' AND entity_id = ?").run(id);
});

// Eine Teilaufgabe steht mit eigener `visibility` in der Tabelle (Vorgabe 'all').
// Sie ist trotzdem nie sichtbarer als ihre Elternaufgabe - auf keinem Weg, der
// eine Aufgabe ueber ihre Kennung nimmt, und auch fuer Zeilen von vor der Regel.
test('eine Teilaufgabe unter einer verborgenen Elternaufgabe ist fuer andere nicht da', async () => {
  const alice = { id: ALICE, role: 'admin' };
  const bob = { id: BOB, role: 'member' };
  for (const visibility of ['private', 'assignees']) {
    const parent = (await call('POST', '/', { as: alice, body: { title: `Verborgen ${visibility}`, visibility } })).body.data.id;
    const made = await call('POST', '/', { as: alice, body: { title: `Verborgener Schritt ${visibility}`, parent_task_id: parent } });
    assert.equal(made.status, 201);
    const sub = made.body.data.id;
    // Eine Bestandszeile, wie sie frueher entstand: 'all' und Bob zugewiesen.
    db.prepare("UPDATE tasks SET visibility = 'all' WHERE id = ?").run(sub);
    db.prepare('INSERT OR IGNORE INTO task_assignments (task_id, user_id) VALUES (?, ?)').run(sub, BOB);
    const comment = await call('POST', `/${sub}/comments`, { as: alice, body: { comment: 'Notiz' } });
    assert.equal(comment.status, 201);
    const before = JSON.stringify(db.prepare('SELECT * FROM tasks WHERE id IN (?, ?)').all(parent, sub));

    for (const [method, path, body] of [
      ['PUT', `/${sub}`, {}],
      ['PUT', `/${sub}`, { title: 'geaendert' }],
      ['PATCH', `/${sub}/status`, { status: 'done' }],
      ['PATCH', `/${sub}/status`, { status: 'archived' }],
      ['PATCH', `/${sub}/archive`, { archived: true }],
      ['DELETE', `/${sub}`, undefined],
      ['GET', `/${sub}/comments`, undefined],
      ['POST', `/${sub}/comments`, { comment: 'von Bob' }],
      ['PATCH', `/${sub}/comments/${comment.body.data.id}`, { comment: 'von Bob' }],
      ['DELETE', `/${sub}/comments/${comment.body.data.id}`, undefined],
      ['GET', `/${sub}/documents`, undefined],
      ['PUT', `/${sub}/documents`, { document_ids: [] }],
      ['PATCH', `/${sub}/check`, { line: 0, checked: true }],
      ['GET', `/${sub}/completions`, undefined],
      ['POST', '/', { title: 'Enkel', parent_task_id: sub }],
    ]) {
      const res = await call(method, path, { as: bob, body });
      assert.equal(res.status, 404, `${visibility}: ${method} ${path} -> ${JSON.stringify(res.body)}`);
      assert.doesNotMatch(JSON.stringify(res.body), /Verborgen/);
    }
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM tasks WHERE id IN (?, ?)').all(parent, sub)), before, 'nichts geaendert');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_comments WHERE task_id = ?').get(sub).n, 1);
    const reminder = await fetch(remindersBase, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entity_type: 'task', entity_id: sub, remind_at: '2099-01-01T08:00:00Z' }),
    });
    assert.equal(reminder.status, 404, 'keine Erinnerung auf die verborgene Teilaufgabe');

    // Gegenprobe: fuer die Eigentuemerin gilt sie wie bisher, und sobald die
    // Elternaufgabe offen ist, auch fuer Bob.
    assert.equal((await call('PUT', `/${sub}`, { as: alice, body: { title: 'Schritt' } })).status, 200);
    assert.equal((await call('PUT', `/${parent}`, { as: alice, body: { visibility: 'all' } })).status, 200);
    assert.equal((await call('PATCH', `/${sub}/status`, { as: bob, body: { status: 'done' } })).status, 200);
  }
});

// The list's ties must not depend on which index SQLite picks for the filters.
test('GET /: tasks equal in every sort key stand in creation order, with and without a status filter', async () => {
  const add = db.prepare(`
    INSERT INTO tasks (title, status, priority, category, created_by, created_at)
    VALUES (?, ?, 'low', 'misc', ?, '2020-01-01T00:00:00Z')
  `);
  const ids = ['open', 'in_progress', 'open', 'in_progress'].map((/** @type {string} */ status, /** @type {number} */ i) => Number(add.run(`Tie ${i}`, status, ALICE).lastInsertRowid));
  for (const query of ['/', '/?status=open&status=in_progress', '/?include_future=1']) {
    const res = await call('GET', query, { as: { id: ALICE, role: 'admin' } });
    assert.deepEqual(res.body.data.map((/** @type {{id: number}} */ t) => t.id).filter((/** @type {number} */ id) => ids.includes(id)), ids, query);
  }
});

// --------------------------------------------------------
// The reminder list a synced task comes from (#3800)
// --------------------------------------------------------

/**
 * A CalDAV account with its lists, `{ url: name }` below the account's address.
 * @param {string} name @param {Record<string, string>} lists
 */
function seedDavAccount(name, lists) {
  const root = `https://dav.example/${randomUUID()}/`;
  const account = Number(db.prepare("INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES (?, ?, 'dav-user', 'x')")
    .run(name, root).lastInsertRowid);
  const ids = Object.fromEntries(Object.entries(lists).map(([path, listName]) => [path, Number(db.prepare(
    "INSERT INTO caldav_reminder_selection (account_id, list_url, list_name, target_module, enabled) VALUES (?, ?, ?, 'tasks', 1)",
  ).run(account, root + path, listName).lastInsertRowid)]));
  return { account, root, ids };
}

/**
 * A task as the inbound sync leaves it.
 * @param {string} title @param {number} account @param {string | null} url
 * @param {{ by?: number | bigint, visibility?: string }} [options]
 */
function seedSyncedTask(title, account, url, { by = ALICE, visibility = 'all' } = {}) {
  return Number(db.prepare(`INSERT INTO tasks (title, category, created_by, visibility, external_source, external_account_id, external_object_url)
    VALUES (?, ?, ?, ?, 'caldav', ?, ?)`).run(title, CATEGORY, by, visibility, account, url).lastInsertRowid);
}

const asAlice = { as: { id: ALICE, role: 'admin' } };
const asBob = { as: { id: BOB, role: 'member' } };
const asWall = { as: { id: BOB, role: 'member', authMethod: 'display' } };
/** @param {any} r @param {number} id */
const listOf = (r, id) => r.body.data.find((/** @type {any} */ task) => task.id === id)?.synced_list;
/** @param {any} r */
const titlesOf = (r) => r.body.data.map((/** @type {any} */ task) => task.title).sort();

/**
 * Remove what a list test wrote, so the next one starts without a sync.
 * @param {Array<{ account: number }>} accounts
 */
function dropDav(...accounts) {
  for (const { account } of accounts) {
    db.prepare('DELETE FROM tasks WHERE external_account_id = ?').run(account);
    db.prepare('DELETE FROM caldav_accounts WHERE id = ?').run(account);
  }
}

test('synced_list: a household without a sync gets null and no lists (#3800)', async () => {
  db.prepare('DELETE FROM caldav_reminder_selection').run(); // what the sync tests above left
  const all = await call('GET', '/', asAlice);
  assert.ok(all.body.data.length > 0);
  assert.ok(all.body.data.every((/** @type {any} */ task) => task.synced_list === null), 'every task says null');
  const lists = await call('GET', '/synced-lists', asAlice);
  assert.equal(lists.status, 200);
  assert.deepEqual(lists.body, { data: [] });
});

test('synced_list: two lists of the same name in two accounts stay apart, in the answer and in the filter (#3800)', async (t) => {
  const home = seedDavAccount('Zuhause', { 'privat/': 'Privat', 'garten/': 'Garten' });
  const work = seedDavAccount('Arbeit', { 'privat/': 'Privat' });
  t.after(() => dropDav(home, work));
  const a = seedSyncedTask('L-Zuhause', home.account, `${home.root}privat/1.ics`);
  const b = seedSyncedTask('L-Arbeit', work.account, `${work.root}privat/1.ics`);
  const c = seedSyncedTask('L-Garten', home.account, `${home.root}garten/1.ics`);

  const all = await call('GET', '/', asAlice);
  assert.deepEqual(listOf(all, a), { id: home.ids['privat/'], name: 'Privat', account_name: 'Zuhause' });
  assert.deepEqual(listOf(all, b), { id: work.ids['privat/'], name: 'Privat', account_name: 'Arbeit' });
  assert.deepEqual(listOf(all, c), { id: home.ids['garten/'], name: 'Garten', account_name: null },
    'the account is named only where the name alone does not tell the lists apart');
  assert.deepEqual((await call('GET', `/${a}`)).body.data.synced_list, listOf(all, a), 'the single task says the same');
  assert.deepEqual((await call('GET', '/synced-lists')).body.data, [
    { id: home.ids['garten/'], name: 'Garten', account_name: null },
    { id: work.ids['privat/'], name: 'Privat', account_name: 'Arbeit' },
    { id: home.ids['privat/'], name: 'Privat', account_name: 'Zuhause' },
  ]);

  assert.deepEqual(titlesOf(await call('GET', `/?synced_list=${home.ids['privat/']}`)), ['L-Zuhause']);
  assert.deepEqual(titlesOf(await call('GET', `/?synced_list=${work.ids['privat/']}&synced_list=${home.ids['garten/']}`)),
    ['L-Arbeit', 'L-Garten'], 'several lists are OR-ed');
  assert.deepEqual(titlesOf(await call('GET', `/?synced_list=${work.ids['privat/']}&priority=urgent`)), [], 'and narrow with the other filters');

  db.prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(c);
  const stats = await call('GET', `/stats?synced_list=${home.ids['privat/']}&synced_list=${home.ids['garten/']}`);
  assert.deepEqual(stats.body.data.counts, { open: 1, in_progress: 0, done: 1 }, 'the statistics count what the list shows');
});

test('synced_list: the name of a list stays with those who see a task from it (#3800)', async (t) => {
  const dav = seedDavAccount('Zuhause', { 'geschenk/': 'Geschenk Mia', 'offen/': 'Haushalt' });
  t.after(() => dropDav(dav));
  const gift = seedSyncedTask('L-Geheim', dav.account, `${dav.root}geschenk/1.ics`, { visibility: 'private' });
  const open = seedSyncedTask('L-Offen', dav.account, `${dav.root}offen/1.ics`);
  const shared = [{ id: dav.ids['offen/'], name: 'Haushalt', account_name: null }];

  assert.equal((await call('GET', '/synced-lists', asAlice)).body.data.length, 2, 'the author sees both');
  for (const [who, reader] of Object.entries({ 'another member': asBob, 'a wall display': asWall })) {
    const lists = await call('GET', '/synced-lists', reader);
    assert.deepEqual(lists.body.data, shared, `${who}: only the list of the visible task`);
    const all = await call('GET', '/');
    assert.equal(all.body.data.some((/** @type {any} */ task) => task.id === gift), false);
    assert.equal(listOf(all, open).name, 'Haushalt');
    assert.doesNotMatch(JSON.stringify(all.body), /Geschenk/);
    const hidden = await call('GET', `/?synced_list=${dav.ids['geschenk/']}`);
    const unknown = await call('GET', '/?synced_list=999999');
    assert.deepEqual([hidden.status, hidden.body], [unknown.status, unknown.body], `${who}: a hidden list answers like one that does not exist`);
    assert.deepEqual(hidden.body, { data: [] });
  }
});

test('synced_list: a wall display does not name the list of a task only its assignees see (#3800)', async (t) => {
  const dav = seedDavAccount('Zuhause', { 'team/': 'Nur wir zwei' });
  t.after(() => dropDav(dav));
  const id = seedSyncedTask('L-Zugewiesen', dav.account, `${dav.root}team/1.ics`, { visibility: 'assignees' });
  db.prepare('INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)').run(id, BOB);
  assert.deepEqual((await call('GET', '/synced-lists', asBob)).body.data.map((/** @type {any} */ list) => list.name), ['Nur wir zwei']);
  assert.deepEqual((await call('GET', '/synced-lists', asWall)).body.data, [], 'even when the display account is the assignee');
  assert.deepEqual((await call('GET', `/?synced_list=${dav.ids['team/']}`)).body.data, []);
});

test('synced_list: a hidden list of the same name does not show through the account name (#3800)', async (t) => {
  const home = seedDavAccount('Zuhause', { 'privat/': 'Privat' });
  const work = seedDavAccount('Arbeit', { 'privat/': 'Privat' });
  t.after(() => dropDav(home, work));
  const seen = seedSyncedTask('L-Offen', home.account, `${home.root}privat/1.ics`);
  seedSyncedTask('L-Geheim', work.account, `${work.root}privat/1.ics`, { visibility: 'private' });
  assert.equal(listOf(await call('GET', '/', asBob), seen).account_name, null, 'naming the account would say there is a second one');
  assert.equal(listOf(await call('GET', '/', asAlice), seen).account_name, 'Zuhause');
});

test('synced_list: the address may be written differently, a renamed or removed list follows the selection (#3800)', async (t) => {
  const dav = seedDavAccount('Zuhause', { 'user@home/liste': 'Alt' });
  t.after(() => dropDav(dav));
  const id = seedSyncedTask('L-Adresse', dav.account, `${dav.root}user%40home/liste/1.ics`);
  const local = seedSyncedTask('L-Unterwegs', dav.account, null);
  const other = seedSyncedTask('L-Fremd', dav.account, `${dav.root}andere/1.ics`);
  const selection = dav.ids['user@home/liste'];

  const first = await call('GET', '/', asAlice);
  assert.equal(listOf(first, id)?.name, 'Alt', '%40 and @, with and without the closing slash');
  assert.equal(listOf(first, local), null, 'without an address there is no list yet');
  assert.equal(listOf(first, other), null, 'a list the household does not know has no name');
  assert.deepEqual(titlesOf(await call('GET', `/?synced_list=${selection}`)), ['L-Adresse']);

  db.prepare("UPDATE caldav_reminder_selection SET list_name = 'Neu', enabled = 0 WHERE id = ?").run(selection);
  assert.equal(listOf(await call('GET', '/'), id)?.name, 'Neu', 'renamed, and still named once switched off');
  db.prepare('DELETE FROM caldav_reminder_selection WHERE id = ?').run(selection);
  assert.equal(listOf(await call('GET', '/'), id), null);
  assert.deepEqual((await call('GET', '/synced-lists')).body.data, []);
});

test('synced_list: no address and no account id in the new fields (#3800)', async (t) => {
  const dav = seedDavAccount('Zuhause', { 'offen/': 'Haushalt' });
  t.after(() => dropDav(dav));
  const id = seedSyncedTask('L-Offen', dav.account, `${dav.root}offen/1.ics`);
  const one = (await call('GET', `/${id}`, asBob)).body.data.synced_list;
  const [entry] = (await call('GET', '/synced-lists')).body.data;
  for (const answer of [one, entry]) {
    assert.deepEqual(Object.keys(answer).sort(), ['account_name', 'id', 'name']);
    assert.doesNotMatch(JSON.stringify(answer), /dav/);
  }
});
