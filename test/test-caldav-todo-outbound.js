/**
 * Test: ausgehender CalDAV-VTODO-Sync (#617)
 * Zweck: Der VTODO-Spiegel war einseitig - eine hier abgehakte, umbenannte oder
 *        gelöschte Aufgabe blieb auf dem Server stehen, und der nächste Inbound
 *        machte die lokale Änderung wieder rückgängig. Diese Suite hält die
 *        Rückrichtung fest, und zwar an den Stellen, an denen sie brechen kann:
 *
 *          - Ein PUT ersetzt das ganze Kalenderobjekt. Der Patcher darf nur die
 *            gespiegelten Properties tauschen, sonst ist jede Bearbeitung ein
 *            Datenverlust auf dem Server (Alarme, Unterlisten, Kategorien).
 *          - Erledigt liest jeder Client woanders ab: STATUS, COMPLETED und
 *            PERCENT-COMPLETE müssen zusammen wandern - und COMPLETED beim
 *            Wiederöffnen verschwinden, sonst bleibt die Aufgabe erledigt.
 *          - Yuvomi kennt vier Prioritätsstufen und vier Status, VTODO drei
 *            Bänder und kein „in Arbeit". Der Inbound darf die feineren lokalen
 *            Angaben nicht bei jedem Lauf plattmachen.
 *          - Der Inbound darf weder eine noch nicht gepushte Bearbeitung
 *            überschreiben noch einen lokal gelöschten Eintrag wieder anlegen.
 *
 *        Netz-frei: der tsdav-Client ist eine Attrappe.
 * Ausführen: node --test test/test-caldav-todo-outbound.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const {
  MODULES, dueField, priorityToVtodo, icsFieldsForTask, icsFieldsForShoppingItem,
  markTodoOutbound, queueTodoDeletion, queueTodoDeletions,
  pendingDeletions, pendingDeletionUids, pendingUpdateUids,
  processPendingDeletions, processPendingUpdates, flushOutbound,
  pendingCreations, processPendingCreations, buildTodoICS, todoUidFor,
  fetchObjectsByUrl,
} = await import('../server/services/caldav-todo-outbound.js');
const { patchICSTodo } = await import('../server/utils/ics-patch.js');
const { mapVtodoPriority, mapVtodoStatus, splitDue, sync, upsertTask } =
  await import('../server/services/caldav-reminders-sync.js');
const { deleteAccount } = await import('../server/services/caldav-sync.js');
const { parseVTODO } = await import('../server/services/ics-parser.js');
const { loadTags, loadItemTags, setTags, tagsKey } = await import('../server/utils/task-tags.js');
const { MAX_OUTBOUND_ATTEMPTS } = await import('../server/services/calendar-outbound.js');
const { withTableGone } = await import('./helpers/forced-db-error.js');

db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin','Admin','x','admin')").run();

const LIST_URL = 'https://dav.example/dav/u/reminders/';
const OBJ_URL  = `${LIST_URL}todo-1.ics`;

// ── Fixtures ────────────────────────────────────────────────────────────────────

/** Realistisches Serverobjekt: VTODO mit Alarm und Apple-Eigenheiten. */
function serverTodo({ uid = 'todo-1@test', completed = false, extra = [], alarm = 'TRIGGER:-PT15M', after = [] } = {}) {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Apple Inc.//iOS 18.0//EN',
    'BEGIN:VTODO',
    `UID:${uid}`,
    'DTSTAMP:20260701T080000Z',
    'SUMMARY:Milch kaufen',
    'X-APPLE-SORT-ORDER:12',
    'CATEGORIES:Haushalt',
    ...(completed
      ? ['STATUS:COMPLETED', 'COMPLETED:20260701T090000Z', 'PERCENT-COMPLETE:100']
      : ['STATUS:NEEDS-ACTION']),
    ...extra,
    ...(alarm ? ['BEGIN:VALARM', 'ACTION:DISPLAY', alarm, 'END:VALARM'] : []),
    'END:VTODO',
    ...after,
    'END:VCALENDAR',
  ].join('\r\n');
}

function reset() {
  db.prepare('DELETE FROM caldav_todo_pending_deletions').run();
  db.prepare('DELETE FROM tasks').run();
  db.prepare('DELETE FROM shopping_items').run();
  db.prepare('DELETE FROM shopping_lists').run();
  db.prepare('DELETE FROM caldav_reminder_selection').run();
  db.prepare('DELETE FROM caldav_accounts').run();
  const acc = db.prepare(`INSERT INTO caldav_accounts (name, caldav_url, username, password)
              VALUES ('Radicale', 'https://dav.example/', 'u', 'p')`).run();
  return Number(acc.lastInsertRowid);
}

function enableList(accountId, targetModule = 'tasks', targetListId = null) {
  db.prepare(`
    INSERT INTO caldav_reminder_selection (account_id, list_url, list_name, target_module, enabled, target_list_id)
    VALUES (?, ?, 'Erinnerungen', ?, 1, ?)
  `).run(accountId, LIST_URL, targetModule, targetListId);
}

function insertTask({
  accountId, uid = 'todo-1@test', objectUrl = OBJ_URL, source = 'caldav', ...fields
} = {}) {
  const f = {
    title: 'Milch kaufen', description: null, priority: 'none', status: 'open',
    due_date: null, due_time: null, ...fields,
  };
  const r = db.prepare(`
    INSERT INTO tasks (title, description, priority, status, due_date, due_time, created_by,
                       external_uid, external_source, external_account_id, external_object_url)
    VALUES (@title, @description, @priority, @status, @due_date, @due_time, 1,
            @uid, @source, @accountId, @objectUrl)
  `).run({ ...f, uid, source, accountId: accountId ?? null, objectUrl });
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(r.lastInsertRowid);
}

function insertShoppingItem({ accountId, uid = 'todo-1@test', objectUrl = OBJ_URL, ...fields } = {}) {
  const listId = db.prepare(
    "INSERT INTO shopping_lists (name, created_by) VALUES ('Einkauf', 1) RETURNING id"
  ).get().id;
  const f = { name: 'Milch', is_checked: 0, ...fields };
  const r = db.prepare(`
    INSERT INTO shopping_items (list_id, name, is_checked, external_uid, external_source,
                                external_account_id, external_object_url)
    VALUES (@listId, @name, @is_checked, @uid, 'caldav', @accountId, @objectUrl)
  `).run({ ...f, listId, uid, accountId, objectUrl });
  return db.prepare('SELECT * FROM shopping_items WHERE id = ?').get(r.lastInsertRowid);
}

function reloadTask(id) {
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
}

/**
 * Attrappe: sammelt die Aufrufe und beantwortet sie nach Skript.
 * @param {{ objects?: any[], onUpdate?: ((args: any) => any) | null,
 *   onDelete?: ((args: any) => any) | null, onCreate?: ((args: any) => any) | null }} [opts]
 */
function fakeClient({ objects = [], onUpdate = null, onDelete = null, onCreate = null } = {}) {
  const calls = { updated: [], deleted: [], fetched: [], created: [] };
  return {
    calls,
    fetchCalendars: async () => [{ url: LIST_URL, displayName: 'Erinnerungen', components: ['VTODO'] }],
    fetchCalendarObjects: async (args) => { calls.fetched.push(args); return objects; },
    updateCalendarObject: async (args) => {
      calls.updated.push(args.calendarObject);
      if (onUpdate) return onUpdate(args);
      return {};
    },
    deleteCalendarObject: async (args) => {
      calls.deleted.push(args.calendarObject);
      if (onDelete) return onDelete(args);
      return {};
    },
    createCalendarObject: async (args) => {
      calls.created.push(args);
      if (onCreate) return onCreate(args);
      return {};
    },
  };
}

function indexOf(uid, data = serverTodo(), url = OBJ_URL, etag = 'etag-1') {
  return new Map([[uid, { url, etag, data }]]);
}

// ── Feld-Abbildung ──────────────────────────────────────────────────────────────

test('DUE ohne Uhrzeit ist ein reines Datum, mit Uhrzeit ein UTC-Zeitstempel', () => {
  assert.deepStrictEqual(dueField('2026-08-04', null), { value: '20260804', params: ';VALUE=DATE' });
  // due_time ist Wanduhrzeit im Haushalt (hier Europe/Berlin, Sommerzeit UTC+2).
  assert.deepStrictEqual(dueField('2026-08-04', '14:30'), { value: '20260804T123000Z', params: '' });
  // Im Winter greift derselbe Weg mit einem anderen Offset (UTC+1).
  assert.deepStrictEqual(dueField('2026-01-14', '14:30'), { value: '20260114T133000Z', params: '' });
  assert.strictEqual(dueField(null, '14:30'), null);
});

test('Eine Fälligkeit mit Uhrzeit überlebt den Roundtrip als derselbe Zeitpunkt', () => {
  // Der Weg, den eine Aufgabe wirklich geht: Serverobjekt → Parser → Anzeigefelder
  // → zurück ins Objekt. Vor dem Fix stand hier 12:30 statt 14:30, verschoben um
  // genau den Zonenoffset - und der Rückweg schrieb die Verschiebung fest.
  const [todo] = parseVTODO([
    'BEGIN:VCALENDAR', 'BEGIN:VTODO', 'UID:todo-1@test', 'SUMMARY:Milch kaufen',
    'DUE;TZID=Europe/Berlin:20260804T143000', 'END:VTODO', 'END:VCALENDAR',
  ].join('\r\n'));

  const { date, time } = splitDue(todo.due);
  assert.deepStrictEqual({ date, time }, { date: '2026-08-04', time: '14:30' },
    'Yuvomi zeigt die Uhrzeit, die auch der Server-Client zeigt');
  assert.deepStrictEqual(dueField(date, time), { value: '20260804T123000Z', params: '' });
  assert.strictEqual(
    new Date('20260804T123000Z'.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z')).toISOString(),
    new Date(todo.due).toISOString(),
    'derselbe Instant wie im Serverobjekt'
  );
});

test('A due time next to a clock change is sent and read at its own instant (#4086)', () => {
  for (const [zone, date, time, sent] of [
    ['Australia/Sydney', '2027-04-03', '19:00', '20270403T080000Z'],
    ['America/New_York', '2027-03-14', '04:00', '20270314T080000Z'],
    ['Europe/Berlin', '2027-03-28', '01:30', '20270328T003000Z'],
    ['Pacific/Auckland', '2027-09-26', '00:30', '20270925T123000Z'],
  ]) {
    const field = dueField(date, time, zone);
    assert.deepStrictEqual(field, { value: sent, params: '' }, zone);
    const [todo] = parseVTODO(`BEGIN:VTODO\r\nUID:t\r\nSUMMARY:T\r\nDUE:${field.value}\r\nEND:VTODO`);
    assert.deepStrictEqual(splitDue(todo.due, zone), { date, time }, zone);
  }
});

test('Eine Fälligkeit ohne Zonenangabe ist bereits Wanduhrzeit', () => {
  // Floating: der Server sagt „14:30", ohne zu sagen wo. Umrechnen wäre geraten.
  const [todo] = parseVTODO([
    'BEGIN:VCALENDAR', 'BEGIN:VTODO', 'UID:todo-1@test', 'SUMMARY:x',
    'DUE:20260804T143000', 'END:VTODO', 'END:VCALENDAR',
  ].join('\r\n'));
  assert.deepStrictEqual(splitDue(todo.due), { date: '2026-08-04', time: '14:30' });

  // Ganztägig bleibt ganztägig - eine Zone hat ein reines Datum nicht.
  assert.deepStrictEqual(splitDue('2026-08-04'), { date: '2026-08-04', time: null });
  assert.deepStrictEqual(splitDue(null), { date: null, time: null });
});

test('Priorität überlebt den Roundtrip bandtreu, urgent bleibt urgent', () => {
  assert.strictEqual(priorityToVtodo('urgent'), '1');
  assert.strictEqual(priorityToVtodo('high'),   '2');
  assert.strictEqual(priorityToVtodo('medium'), '5');
  assert.strictEqual(priorityToVtodo('low'),    '9');
  assert.strictEqual(priorityToVtodo('none'),   null);

  // Rückweg: dasselbe Band lässt die feinere lokale Angabe stehen.
  assert.strictEqual(mapVtodoPriority(1, 'urgent'), 'urgent');
  assert.strictEqual(mapVtodoPriority(2, 'urgent'), 'urgent');
  assert.strictEqual(mapVtodoPriority(1, 'high'),   'high');
  // Ein Bandwechsel auf dem Server gewinnt trotzdem.
  assert.strictEqual(mapVtodoPriority(5, 'urgent'), 'medium');
  assert.strictEqual(mapVtodoPriority(null, 'urgent'), 'none');
  // Ohne lokalen Stand unverändert zur bisherigen Abbildung.
  assert.strictEqual(mapVtodoPriority(1), 'high');
  assert.strictEqual(mapVtodoPriority(9), 'low');
});

test('Status: erledigt gewinnt, in Arbeit überlebt ein NEEDS-ACTION', () => {
  const open = { completed: false, status: 'needs-action' };
  assert.strictEqual(mapVtodoStatus({ completed: true, status: 'completed' }, 'open'), 'done');
  assert.strictEqual(mapVtodoStatus({ completed: false, status: 'in-process' }, 'open'), 'in_progress');
  assert.strictEqual(mapVtodoStatus(open, 'in_progress'), 'in_progress');
  assert.strictEqual(mapVtodoStatus(open, 'done'), 'open', 'Wiederöffnen auf dem Server gewinnt');
  assert.strictEqual(mapVtodoStatus(open), 'open');
  // Die Ablage steht seit #688 nicht mehr im Statusfeld - sie kann hier also
  // weder ankommen noch überschrieben werden. Eine abgelegte Aufgabe trägt ihren
  // echten Status, und der wird wie jeder andere abgeglichen.
  assert.strictEqual(mapVtodoStatus(open, 'archived'), 'open');
});

test('Erledigt-Zustand wandert als STATUS, COMPLETED und PERCENT-COMPLETE', () => {
  const done = icsFieldsForTask({ title: 'x', status: 'done' }, false);
  assert.strictEqual(done.STATUS, 'COMPLETED');
  assert.strictEqual(done['PERCENT-COMPLETE'], '100');
  assert.match(done.COMPLETED, /^\d{8}T\d{6}Z$/);

  // Bereits erledigt: der ursprüngliche Zeitpunkt bleibt stehen.
  assert.ok(!('COMPLETED' in icsFieldsForTask({ title: 'x', status: 'done' }, true)));

  const open = icsFieldsForTask({ title: 'x', status: 'open' }, true);
  assert.strictEqual(open.STATUS, 'NEEDS-ACTION');
  assert.strictEqual(open.COMPLETED, null, 'null entfernt die Property');
  assert.strictEqual(open['PERCENT-COMPLETE'], null);

  assert.strictEqual(icsFieldsForTask({ title: 'x', status: 'in_progress' }).STATUS, 'IN-PROCESS');
  assert.strictEqual(icsFieldsForShoppingItem({ name: 'Milch', is_checked: 1 }).STATUS, 'COMPLETED');
  assert.strictEqual(icsFieldsForShoppingItem({ name: 'Milch', is_checked: 0 }).STATUS, 'NEEDS-ACTION');
});

// ── Patcher ─────────────────────────────────────────────────────────────────────

test('patchICSTodo tauscht nur die verwalteten Properties', () => {
  const out = patchICSTodo(serverTodo(), 'todo-1@test', icsFieldsForTask({
    title: 'Hafermilch kaufen', description: 'ohne Zucker', status: 'done',
    due_date: '2026-08-04', due_time: null, priority: 'urgent',
  }));

  assert.ok(out.includes('SUMMARY:Hafermilch kaufen'));
  assert.ok(out.includes('DESCRIPTION:ohne Zucker'));
  assert.ok(out.includes('DUE;VALUE=DATE:20260804'));
  assert.ok(out.includes('PRIORITY:1'));
  assert.ok(out.includes('STATUS:COMPLETED'));
  assert.ok(out.includes('PERCENT-COMPLETE:100'));
  assert.ok(/COMPLETED:\d{8}T\d{6}Z/.test(out));

  // Alles, was Yuvomi nicht kennt, bleibt Zeichen für Zeichen stehen.
  assert.ok(out.includes('X-APPLE-SORT-ORDER:12'), 'fremde Property bleibt');
  // Ohne geladene Tags gilt CATEGORIES als unbekannt, nicht als leer (#586) -
  // sonst löschte jeder Aufrufer mit einer rohen Zeile die Tags des Servers.
  assert.ok(out.includes('CATEGORIES:Haushalt'), 'Tags ohne Kenntnisstand bleiben');
  assert.ok(out.includes('BEGIN:VALARM') && out.includes('TRIGGER:-PT15M'), 'Alarm bleibt');
  assert.ok(out.includes('SEQUENCE:1'), 'SEQUENCE wird gesetzt, damit Clients die Kopie erneuern');
  assert.strictEqual(out.match(/BEGIN:VTODO/g).length, 1);
});

// ── Tags ⇄ CATEGORIES (#586) ────────────────────────────────────────────────────

test('CATEGORIES kommt als Tag-Liste an: mehrfach, kommasepariert, escapt', () => {
  // Drei Eigenheiten auf einmal, weil jede für sich einen naiven Parser bricht:
  // die Property darf mehrfach vorkommen, das Komma trennt, und `\,` ist ein
  // Komma IM Wert. Der Dedup eint zusätzlich die Schreibweise.
  const todo = parseVTODO(serverTodo({
    extra: ['CATEGORIES:Garten,Haus\\, Hof', 'CATEGORIES:garten'],
  }))[0];
  assert.deepStrictEqual(todo.tags, ['Haushalt', 'Garten', 'Haus, Hof']);
});

test('Ein VTODO ohne CATEGORIES liefert eine leere Liste, nicht undefined', () => {
  const bare = ['BEGIN:VTODO', 'UID:x@test', 'SUMMARY:Ohne', 'END:VTODO'].join('\r\n');
  assert.deepStrictEqual(parseVTODO(bare)[0].tags, []);
});

test('Der Inbound spiegelt CATEGORIES in die Tags der Aufgabe', async () => {
  const accountId = reset();
  enableList(accountId, 'tasks');
  const client = fakeClient({
    objects: [{ url: OBJ_URL, etag: 'e1', data: serverTodo({ extra: ['CATEGORIES:Garten'] }) }],
  });

  await sync({ createClient: async () => client });

  const task = db.prepare("SELECT id FROM tasks WHERE external_uid = 'todo-1@test'").get();
  assert.deepStrictEqual(loadTags(db, task.id), ['Garten', 'Haushalt']);
});

test('Der Server führt die Tags: entfernte CATEGORIES verschwinden auch lokal', async () => {
  const accountId = reset();
  enableList(accountId, 'tasks');

  const withTags = fakeClient({ objects: [{ url: OBJ_URL, etag: 'e1', data: serverTodo() }] });
  await sync({ createClient: async () => withTags });
  const task = db.prepare("SELECT id FROM tasks WHERE external_uid = 'todo-1@test'").get();
  assert.deepStrictEqual(loadTags(db, task.id), ['Haushalt']);

  // Dieselbe Aufgabe, auf dem Server entkategorisiert.
  const stripped = serverTodo().replace('CATEGORIES:Haushalt\r\n', '');
  const without = fakeClient({ objects: [{ url: OBJ_URL, etag: 'e2', data: stripped }] });
  await sync({ createClient: async () => without });
  assert.deepStrictEqual(loadTags(db, task.id), []);
});

test('Eine reine Tag-Änderung löst einen Push aus', () => {
  const accountId = reset();
  const task = insertTask({ accountId });
  // Ohne den mitgereichten Schlüssel bliebe die Änderung unbemerkt: Tags liegen
  // in task_tags, der Feldvergleich sieht nur die Zeile selbst.
  const pending = markTodoOutbound(
    'tasks',
    { ...task, tags_key: tagsKey([]) },
    { ...task, tags_key: tagsKey(['Garten']) },
  );
  assert.strictEqual(pending, true);
  assert.strictEqual(db.prepare('SELECT outbound_dirty FROM tasks WHERE id = ?').get(task.id).outbound_dirty, 1);
});

test('Bloßes Umsortieren derselben Tags ist keine Änderung', () => {
  const accountId = reset();
  const task = insertTask({ accountId });
  const pending = markTodoOutbound(
    'tasks',
    { ...task, tags_key: tagsKey(['Garten', 'Haus']) },
    { ...task, tags_key: tagsKey(['Haus', 'Garten']) },
  );
  assert.strictEqual(pending, false, 'sonst pushte jeder Speichervorgang erneut');
});

test('Eine andere Schreibweise ist sehr wohl eine Änderung', () => {
  // Die Gegenprobe. Würde tagsKey die Schreibweise einebnen, käme ein
  // Umbenennen von "garten" auf "Garten" nie beim Server an: lokal stünde die
  // neue Schreibweise, hier fiele die Entscheidung "nichts zu tun", und der
  // nächste Sync-Lauf holte die alte zurück.
  const accountId = reset();
  const task = insertTask({ accountId });
  const pending = markTodoOutbound(
    'tasks',
    { ...task, tags_key: tagsKey(['garten']) },
    { ...task, tags_key: tagsKey(['Garten']) },
  );
  assert.strictEqual(pending, true);
});

test('Der Push schreibt die vollständige Tag-Liste nach CATEGORIES', async () => {
  const accountId = reset();
  const task = insertTask({ accountId });
  setTags(db, task.id, ['Garten', 'Haus, Hof']);
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);

  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf('todo-1@test'));

  const sent = client.calls.updated[0].data;
  // Das trennende Komma bleibt roh, das Komma im Wert bleibt escapt - genau
  // andersherum wäre aus einem Tag zwei geworden.
  assert.ok(sent.includes('CATEGORIES:Garten,Haus\\, Hof'), `CATEGORIES fehlt oder ist falsch escapt:\n${sent}`);
  assert.deepStrictEqual(parseVTODO(sent)[0].tags, ['Garten', 'Haus, Hof'], 'Roundtrip muss verlustfrei sein');
});

test('Sind lokal alle Tags weg, verschwindet CATEGORIES auf dem Server', async () => {
  const accountId = reset();
  const task = insertTask({ accountId });
  setTags(db, task.id, []);
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);

  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf('todo-1@test'));

  const sent = client.calls.updated[0].data;
  assert.ok(!/^CATEGORIES:/m.test(sent), `CATEGORIES hätte entfernt werden müssen:\n${sent}`);
  // Der Rest des fremden Objekts bleibt trotzdem unangetastet.
  assert.ok(sent.includes('X-APPLE-SORT-ORDER:12') && sent.includes('BEGIN:VALARM'));
});

test('Wiederöffnen entfernt COMPLETED, sonst bliebe die Aufgabe erledigt', () => {
  const out = patchICSTodo(
    serverTodo({ completed: true }), 'todo-1@test',
    icsFieldsForTask({ title: 'Milch kaufen', status: 'open' }, true)
  );
  assert.ok(out.includes('STATUS:NEEDS-ACTION'));
  assert.ok(!/^COMPLETED[;:]/m.test(out), 'COMPLETED muss verschwinden');
  assert.ok(!/^PERCENT-COMPLETE[;:]/m.test(out), 'PERCENT-COMPLETE muss verschwinden');
});

test('Fällt die Fälligkeit weg, verschwindet auch DUE', () => {
  const withDue = patchICSTodo(serverTodo(), 'todo-1@test',
    icsFieldsForTask({ title: 'x', status: 'open', due_date: '2026-08-04', due_time: '14:30' }));
  assert.ok(withDue.includes('DUE:20260804T123000Z'));

  const withoutDue = patchICSTodo(withDue, 'todo-1@test',
    icsFieldsForTask({ title: 'x', status: 'open' }));
  assert.ok(!/^DUE[;:]/m.test(withoutDue));
});

test('Ein Objekt ohne passende UID wird nicht angefasst', () => {
  assert.strictEqual(patchICSTodo(serverTodo(), 'fremd@test', { SUMMARY: 'x' }), null);
  // Auch ein VEVENT-Objekt ist kein Ziel: sonst würde ein Termin als Aufgabe gepatcht.
  const vevent = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:todo-1@test\r\nEND:VEVENT\r\nEND:VCALENDAR';
  assert.strictEqual(patchICSTodo(vevent, 'todo-1@test', { SUMMARY: 'x' }), null);
});

// ── Vormerkung ──────────────────────────────────────────────────────────────────

test('Nur gespiegelte Einträge und nur gespiegelte Felder lösen einen Push aus', () => {
  const accountId = reset();
  const task = insertTask({ accountId });

  assert.strictEqual(markTodoOutbound('tasks', task, { ...task, title: 'Neu' }), true);
  assert.strictEqual(reloadTask(task.id).outbound_dirty, 1);

  db.prepare('UPDATE tasks SET outbound_dirty = 0 WHERE id = ?').run(task.id);
  assert.strictEqual(
    markTodoOutbound('tasks', task, { ...task, category: 'misc', points: 5 }), false,
    'Kategorie und Punkte kennt VTODO nicht'
  );
  assert.strictEqual(reloadTask(task.id).outbound_dirty, 0);

  const local = insertTask({ accountId: null, source: 'local', uid: null, objectUrl: null });
  assert.strictEqual(
    markTodoOutbound('tasks', local, { ...local, title: 'Neu' }), false,
    'eine rein lokale Aufgabe geht nirgendwohin'
  );
});

test('Ein Tombstone überlebt den gelöschten Eintrag und ist idempotent', () => {
  const accountId = reset();
  const task = insertTask({ accountId });

  assert.strictEqual(queueTodoDeletion('tasks', task), true);
  assert.strictEqual(queueTodoDeletion('tasks', task), true, 'zweimal vormerken ist erlaubt');
  db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);

  const rows = pendingDeletions(db, accountId, 'tasks');
  assert.strictEqual(rows.length, 1, 'genau ein Tombstone');
  assert.strictEqual(rows[0].uid, 'todo-1@test');
  assert.strictEqual(rows[0].object_url, OBJ_URL);

  // Module teilen sich die Tabelle, aber nicht ihre UID-Räume.
  assert.deepStrictEqual([...pendingDeletionUids(db, accountId, 'shopping')], []);
});

test('Eine lokale Aufgabe hinterlässt keinen Tombstone', () => {
  const accountId = reset();
  const local = insertTask({ accountId: null, source: 'local', uid: null, objectUrl: null });
  assert.strictEqual(queueTodoDeletions('tasks', [local]), 0);
  assert.strictEqual(pendingDeletions(db, accountId, 'tasks').length, 0);
});

// ── Gelöschtes Konto ────────────────────────────────────────────────────────────
//
// external_account_id trägt keinen Fremdschlüssel (v45), die Tombstone-Tabelle
// sehr wohl: eine Zeile, die auf ein gelöschtes Konto zeigt, ließ sich nicht
// mehr löschen - der Tombstone scheiterte, das lokale DELETE kam nie dazu, und
// die entfernte Kopie blieb ohnehin unerreichbar stehen.

test('Das Löschen eines Kontos gibt seine gespiegelten Zeilen frei (#1885, #1906)', () => {
  const accountId = reset();
  const task = insertTask({ accountId });
  const item = insertShoppingItem({ accountId, uid: 'todo-2@test' });
  db.prepare('UPDATE tasks SET outbound_dirty = 1, outbound_attempts = 2 WHERE id = ?').run(task.id);

  deleteAccount(dbmod.get(), accountId);

  for (const [label, row] of [
    ['Aufgabe', reloadTask(task.id)],
    ['Einkaufsposten', db.prepare('SELECT * FROM shopping_items WHERE id = ?').get(item.id)],
  ]) {
    assert.ok(row, `${label}: Nutzerdaten bleiben, nur die Verbindung geht`);
    // Wie bei Terminen: die Zeile bleibt Spiegel ihrer UID, und das nächste
    // Konto, das die UID liefert, übernimmt sie statt einer zweiten Zeile.
    assert.strictEqual(row.external_source, 'caldav', `${label}: bleibt Spiegel ihrer UID`);
    assert.strictEqual(row.external_account_id, null, `${label}: keine tote Kontokennung`);
    assert.ok(row.external_uid, `${label}: die UID bleibt, damit ein anderes Konto sie übernimmt`);
    assert.strictEqual(row.outbound_dirty, 0, `${label}: es gibt niemanden mehr, der das empfinge`);
    assert.strictEqual(row.outbound_attempts, 0);
  }
});

test('Das Löschen eines Kontos räumt das Upload-Ziel lokaler Aufgaben ab (#1885)', () => {
  const accountId = reset();
  const task = insertTask({ source: 'local', uid: null, objectUrl: null });
  db.prepare('UPDATE tasks SET target_caldav_account_id = ?, target_caldav_list_url = ? WHERE id = ?')
    .run(accountId, LIST_URL, task.id);

  deleteAccount(dbmod.get(), accountId);

  const row = reloadTask(task.id);
  assert.ok(row, 'die Aufgabe ging mit dem Konto verloren');
  assert.strictEqual(row.external_source, 'local');
  assert.strictEqual(row.target_caldav_account_id, null, 'das Ziel zeigt auf ein gelöschtes Konto');
  assert.strictEqual(row.target_caldav_list_url, null, 'die Listenadresse des gelöschten Kontos steht noch');
});

test('Eine entkoppelte Aufgabe lässt sich löschen, ohne am Fremdschlüssel zu scheitern', () => {
  const accountId = reset();
  const task = insertTask({ accountId });
  deleteAccount(dbmod.get(), accountId);

  // Der Löschpfad in routes/tasks/crud.ts liest die Zeile vor dem DELETE - nach der
  // Entkopplung ist sie lokal, also gibt es nichts vorzumerken.
  const doomed = reloadTask(task.id);
  assert.strictEqual(queueTodoDeletion('tasks', doomed), false);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);
  assert.strictEqual(reloadTask(task.id), undefined);
});

test('Eine Zeile mit toter Kontokennung wird still übersprungen statt zu werfen', () => {
  // Gedriftete Datenbank: das Konto ist weg, die Kennung steht noch. Ohne
  // Vorprüfung warf der INSERT in caldav_todo_pending_deletions hier einen
  // Fremdschlüsselfehler - und der Route-Handler daraufhin eine 500, ohne je
  // beim lokalen DELETE anzukommen.
  const accountId = reset();
  const task = insertTask({ accountId });
  const item = insertShoppingItem({ accountId, uid: 'todo-2@test' });
  db.prepare('DELETE FROM caldav_accounts WHERE id = ?').run(accountId);

  assert.strictEqual(queueTodoDeletion('tasks', task), false);
  assert.strictEqual(queueTodoDeletions('shopping', [item]), 0);
  // Auch die Bearbeitung: ohne Konto gibt es niemanden, der den Push abholt.
  assert.strictEqual(
    markTodoOutbound('tasks', task, { ...task, title: 'Milch und Butter kaufen' }), false
  );
  assert.strictEqual(reloadTask(task.id).outbound_dirty, 0);
});

// ── Ausführung ──────────────────────────────────────────────────────────────────

test('Eine vorgemerkte Änderung landet als PUT auf der Objekt-URL', async () => {
  const accountId = reset();
  const task = insertTask({ accountId, title: 'Hafermilch kaufen', status: 'done' });
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);

  const client = fakeClient();
  const pushed = await processPendingUpdates(db, client, accountId, 'tasks', indexOf('todo-1@test'));

  assert.strictEqual(pushed, 1);
  assert.strictEqual(client.calls.updated.length, 1);
  assert.strictEqual(client.calls.updated[0].url, OBJ_URL);
  assert.strictEqual(client.calls.updated[0].etag, 'etag-1', 'etag mitschicken, sonst überschreibt der PUT blind');
  assert.ok(client.calls.updated[0].data.includes('SUMMARY:Hafermilch kaufen'));
  assert.ok(client.calls.updated[0].data.includes('STATUS:COMPLETED'));
  assert.strictEqual(reloadTask(task.id).outbound_dirty, 0, 'erledigt, also nicht mehr vorgemerkt');
});

test('Ohne Originalobjekt wird nichts gepusht - ein Neubau verlöre den Rest', async () => {
  const accountId = reset();
  const task = insertTask({ accountId });
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);

  const client = fakeClient();
  const pushed = await processPendingUpdates(db, client, accountId, 'tasks', new Map());

  assert.strictEqual(pushed, 0);
  assert.strictEqual(client.calls.updated.length, 0);
  assert.strictEqual(reloadTask(task.id).outbound_dirty, 1, 'bleibt für den nächsten Lauf vorgemerkt');
});

test('Ein Serverfehler zählt Versuche hoch und gibt erst am Limit auf', async () => {
  const accountId = reset();
  const task = insertTask({ accountId });
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);

  const boom = () => { const e = new Error('kaputt'); e.code = 503; throw e; };
  const client = fakeClient({ onUpdate: boom });

  for (let i = 1; i < MAX_OUTBOUND_ATTEMPTS; i++) {
    await processPendingUpdates(db, client, accountId, 'tasks', indexOf('todo-1@test'));
    const row = reloadTask(task.id);
    assert.strictEqual(row.outbound_attempts, i);
    assert.strictEqual(row.outbound_dirty, 1, 'noch nicht aufgegeben');
  }

  await processPendingUpdates(db, client, accountId, 'tasks', indexOf('todo-1@test'));
  assert.strictEqual(reloadTask(task.id).outbound_dirty, 0, 'nach dem letzten Versuch aufgegeben');
});

test('Ein 404 gilt als erledigt: das Objekt ist auf dem Server ohnehin weg', async () => {
  const accountId = reset();
  const task = insertTask({ accountId });
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);

  const gone = () => { const e = new Error('not found'); e.code = 404; throw e; };
  await processPendingUpdates(db, fakeClient({ onUpdate: gone }), accountId, 'tasks', indexOf('todo-1@test'));

  assert.strictEqual(reloadTask(task.id).outbound_dirty, 0);
  assert.strictEqual(reloadTask(task.id).outbound_attempts, 0);
});

test('Eine vorgemerkte Löschung wird als DELETE ausgeführt', async () => {
  const accountId = reset();
  const task = insertTask({ accountId });
  queueTodoDeletion('tasks', task);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);

  const client = fakeClient();
  const removed = await processPendingDeletions(db, client, accountId, 'tasks', indexOf('todo-1@test'));

  assert.strictEqual(removed, 1);
  assert.strictEqual(client.calls.deleted[0].url, OBJ_URL);
  assert.strictEqual(pendingDeletions(db, accountId, 'tasks').length, 0);
});

test('Ohne Objekt-URL bleibt der Tombstone liegen, bis ein voller Lauf ihn klärt', async () => {
  const accountId = reset();
  const task = insertTask({ accountId, objectUrl: null });
  queueTodoDeletion('tasks', task);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);

  // Sofortversuch: nur einzelne Objekte geholt, "der Server führt es nicht mehr"
  // ist nicht belegbar.
  const client = fakeClient();
  assert.strictEqual(await processPendingDeletions(db, client, accountId, 'tasks', new Map(), false), 0);
  assert.strictEqual(pendingDeletions(db, accountId, 'tasks').length, 1);
  assert.strictEqual(client.calls.deleted.length, 0, 'kein DELETE ins Blaue');

  // Voller Lauf: die Liste wurde abgerufen und enthält das Objekt nicht mehr.
  assert.strictEqual(await processPendingDeletions(db, client, accountId, 'tasks', new Map(), true), 1);
  assert.strictEqual(pendingDeletions(db, accountId, 'tasks').length, 0);
});

test('Einkaufsposten laufen über dieselbe Maschinerie', async () => {
  const accountId = reset();
  const item = insertShoppingItem({ accountId, is_checked: 1 });
  db.prepare('UPDATE shopping_items SET outbound_dirty = 1 WHERE id = ?').run(item.id);

  const client = fakeClient();
  const pushed = await processPendingUpdates(db, client, accountId, 'shopping', indexOf('todo-1@test'));

  assert.strictEqual(pushed, 1);
  assert.ok(client.calls.updated[0].data.includes('STATUS:COMPLETED'));
  assert.strictEqual(
    db.prepare('SELECT outbound_dirty FROM shopping_items WHERE id = ?').get(item.id).outbound_dirty, 0
  );
});

test('Ein unbekanntes Modul kommt nie bis zum SQL-Statement', () => {
  assert.throws(() => queueTodoDeletion('notes', {}), /Unknown VTODO module/);
  assert.deepStrictEqual(Object.keys(MODULES).sort(), ['shopping', 'tasks']);
});

// ── Sofortversuch ───────────────────────────────────────────────────────────────

test('flushOutbound holt die Objekte aus der abgeleiteten Collection', async () => {
  const accountId = reset();
  const task = insertTask({ accountId, title: 'Hafermilch kaufen' });
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);

  const client = fakeClient({ objects: [{ url: OBJ_URL, etag: 'e9', data: serverTodo() }] });
  const result = await flushOutbound({ createClient: async () => client });

  assert.strictEqual(result.updated, 1);
  assert.strictEqual(client.calls.fetched[0].calendar.url, LIST_URL,
    'die Collection wird aus der Objekt-URL abgeleitet, denn die Aufgabe kennt nur diese');
  assert.deepStrictEqual(client.calls.fetched[0].objectUrls, [OBJ_URL]);
  assert.strictEqual(reloadTask(task.id).outbound_dirty, 0);
});

test('a new CalDAV shopping item remembers its name once, keeping category and amount (#2806)', async () => {
  const accountId = reset();
  enableList(accountId, 'shopping');
  db.prepare('DELETE FROM shopping_known_names').run();
  db.prepare(`INSERT INTO shopping_known_names (name_key, name, category, quantity, use_count, last_used_at)
              VALUES ('milch kaufen', 'Milch kaufen', 'Milchprodukte', '2 l', 1, '2000-01-01T00:00:00Z')`).run();
  const client = fakeClient({ objects: [{ url: OBJ_URL, etag: 'e1', data: serverTodo() }] });

  await sync({ createClient: async () => client });
  await sync({ createClient: async () => client });

  const rows = db.prepare('SELECT category, quantity, use_count FROM shopping_known_names').all();
  assert.deepStrictEqual(rows.map((/** @type {object} */ row) => ({ ...row })), [{ category: 'Milchprodukte', quantity: '2 l', use_count: 2 }]);
});

test('a CalDAV item with an unknown name is remembered with the category it was filed under (#2806)', async () => {
  const accountId = reset();
  enableList(accountId, 'shopping');
  db.prepare('DELETE FROM shopping_known_names').run();
  const client = fakeClient({ objects: [{ url: OBJ_URL, etag: 'e1', data: serverTodo() }] });

  await sync({ createClient: async () => client });

  const filed = db.prepare("SELECT category FROM shopping_items WHERE external_source = 'caldav'").get();
  assert.ok(filed.category);
  assert.strictEqual(db.prepare('SELECT category FROM shopping_known_names').get().category, filed.category);
});

test('Zwei Sofortversuche laufen nicht ineinander (#593)', async () => {
  // Aufgaben und Einkauf teilen die Buchhaltung derselben Konten. Hinter jeder
  // Schreibroute steht ein Sofortversuch, und zwei davon gleichzeitig laesen
  // einander den Stand zwischen zwei Netzaufrufen weg - dieselbe Regel wie beim
  // Kalender, mit eigenem Schlüssel: server/utils/sync-lock.js.
  const accountId = reset();
  const first  = insertTask({ accountId, title: 'Erste' });
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(first.id);

  let gateResolve;
  const gate = new Promise((resolve) => { gateResolve = resolve; });
  let clients = 0;
  const objects = [{ url: OBJ_URL, etag: 'e9', data: serverTodo() }];

  const running = flushOutbound({
    createClient: async () => {
      clients++;
      const client = fakeClient({ objects });
      const update = client.updateCalendarObject;
      client.updateCalendarObject = async (args) => { await gate; return update(args); };
      return client;
    },
  });
  await new Promise((resolve) => setImmediate(resolve));

  const waiting = [
    flushOutbound({ createClient: async () => { clients++; return fakeClient({ objects }); } }),
    flushOutbound({ createClient: async () => { clients++; return fakeClient({ objects }); } }),
  ];

  gateResolve();
  await running;
  await Promise.all(waiting);

  assert.strictEqual(clients, 1,
    'der Nachlauf findet nichts mehr offen und baut gar keine Verbindung auf');
  assert.strictEqual(reloadTask(first.id).outbound_dirty, 0);
});

test('Ein Sofortversuch wartet auf den laufenden VTODO-Sync (#593)', async () => {
  // Der Sync arbeitet dieselbe Rückrichtung ab wie der Sofortversuch. Beide
  // gleichzeitig hiesse: der eine zählt die Fehlversuche des anderen hoch und
  // verwirft am Ende dessen Arbeit.
  const accountId = reset();
  enableList(accountId);
  const task = insertTask({ accountId, title: 'Wartet' });
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);

  let gateResolve;
  const gate = new Promise((resolve) => { gateResolve = resolve; });
  const syncClient = { fetchCalendars: async () => { await gate; return []; } };
  let flushed = 0;

  const syncing = sync({ createClient: async () => syncClient });
  await new Promise((resolve) => setImmediate(resolve));
  const flushing = flushOutbound({
    createClient: async () => { flushed++; return fakeClient({ objects: [] }); },
  });
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));

  try {
    assert.strictEqual(flushed, 0, 'solange der Sync läuft, baut der Sofortversuch nichts auf');
  } finally {
    // Auch wenn die Zusicherung fällt: der hängende Abruf muss enden, sonst
    // wartet die Suite auf einen Lauf, der nie zurückkehrt.
    gateResolve();
    await Promise.allSettled([syncing, flushing]);
  }
  assert.strictEqual(flushed, 1, 'danach holt er es nach');
});

test('Ohne offene Arbeit baut flushOutbound keinen Client auf', async () => {
  reset();
  let built = 0;
  const result = await flushOutbound({ createClient: async () => { built++; return fakeClient(); } });
  assert.deepStrictEqual(result, { deleted: 0, updated: 0, created: 0 });
  assert.strictEqual(built, 0);
});

// ── Abruf der Aufgabenliste ─────────────────────────────────────────────────────

test('Der Inbound fragt die Liste nach VTODO ab, nicht nach Terminen (#586)', async () => {
  const accountId = reset();
  enableList(accountId, 'tasks');

  // Attrappe eines regelkonformen Servers: der REPORT liefert nur, wonach der
  // comp-filter fragt. Ohne eigene Angabe filtert tsdav auf VEVENT - auf einer
  // Aufgabenliste blieb die Antwort damit leer, die Liste tauchte in den
  // Einstellungen auf und das Modul blieb trotzdem leer.
  const strict = fakeClient({ objects: [{ url: OBJ_URL, etag: 'e1', data: serverTodo() }] });
  const answer = strict.fetchCalendarObjects;
  strict.fetchCalendarObjects = async (args) => {
    const objects = await answer(args);
    return JSON.stringify(args.filters ?? []).includes('VTODO') ? objects : [];
  };

  await sync({ createClient: async () => strict });

  const task = db.prepare("SELECT * FROM tasks WHERE external_uid = 'todo-1@test'").get();
  assert.ok(task, 'die Aufgabe der Liste muss ankommen');
  assert.strictEqual(task.title, 'Milch kaufen');
});

// ── Zusammenspiel mit dem Inbound ───────────────────────────────────────────────

test('Der Inbound überschreibt keine Bearbeitung, die noch auf ihren Push wartet', async () => {
  const accountId = reset();
  enableList(accountId, 'tasks');
  const task = insertTask({ accountId, title: 'Hafermilch kaufen' });
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);

  const client = fakeClient({ objects: [{ url: OBJ_URL, etag: 'e1', data: serverTodo() }] });
  await sync({ createClient: async () => client });

  const after = reloadTask(task.id);
  assert.strictEqual(after.title, 'Hafermilch kaufen', 'der alte Serverstand darf nicht zurückschlagen');
  assert.strictEqual(after.outbound_dirty, 0, 'stattdessen wurde die Änderung im selben Lauf gepusht');
  assert.ok(client.calls.updated[0].data.includes('SUMMARY:Hafermilch kaufen'));
});

test('Der Lauf zählt eine gepushte Bearbeitung in pushedItems', async () => {
  const accountId = reset();
  enableList(accountId, 'tasks');
  const task = insertTask(/** @type {any} */ ({ accountId, title: 'Hafermilch kaufen' }));
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);

  const client = fakeClient({ objects: [{ url: OBJ_URL, etag: 'e1', data: serverTodo() }] });
  const result = await sync({ createClient: async () => client });

  assert.strictEqual(client.calls.updated.length, 1, 'die Bearbeitung ging nicht hinaus - der Fall misst etwas anderes');
  assert.strictEqual(result.pushedItems, 1, 'die gepushte Bearbeitung fehlt im Ergebnis des Laufs');
});

test('Der Inbound legt einen lokal gelöschten Eintrag nicht wieder an', async () => {
  const accountId = reset();
  enableList(accountId, 'tasks');
  const task = insertTask({ accountId });
  queueTodoDeletion('tasks', task);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);

  // Der Server liefert die Aufgabe noch aus - das DELETE ist ja noch nicht raus.
  const client = fakeClient({ objects: [{ url: OBJ_URL, etag: 'e1', data: serverTodo() }] });
  await sync({ createClient: async () => client });

  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n, 0, 'kein Wiedergänger');
  assert.strictEqual(client.calls.deleted.length, 1, 'stattdessen geht die Löschung raus');
  assert.strictEqual(pendingDeletions(db, accountId, 'tasks').length, 0);
});

/**
 * Attrappe, deren Abruf der Test selbst freigibt (#2941): `started` löst sich,
 * sobald der Lauf auf die Objekte wartet; bis `release()` kann der Test eine
 * lokale Änderung dazwischen schieben, wie ein Request während des Abrufs.
 */
function gatedClient(/** @type {any} */ objects) {
  const client = fakeClient({ objects });
  /** @type {() => void} */
  let markStarted = () => {};
  /** @type {() => void} */
  let release = () => {};
  const started = new Promise((resolve) => { markStarted = () => resolve(undefined); });
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  const fetch = client.fetchCalendarObjects;
  client.fetchCalendarObjects = async (args) => {
    markStarted();
    await gate;
    return fetch(args);
  };
  return { client, started, release };
}

// Typisiert für die beiden Fälle darunter; der Import liefert `sync` ohne Signatur.
const syncWith = /** @type {(opts: { createClient: () => Promise<any> }) => Promise<any>} */ (sync);
const seedTask = (/** @type {number} */ accountId) => insertTask(/** @type {any} */ ({ accountId }));

test('Eine Bearbeitung während des Abrufs überschreibt der Inbound nicht (#2941)', async () => {
  const accountId = reset();
  enableList(accountId, 'tasks');
  const task = seedTask(accountId);

  const { client, started, release } = gatedClient([{ url: OBJ_URL, etag: 'e1', data: serverTodo() }]);
  const running = syncWith({ createClient: async () => client });
  await started;
  // Der Lauf hat die wartenden Aufträge schon gelesen; jetzt bearbeitet jemand.
  db.prepare("UPDATE tasks SET title = 'Hafermilch kaufen', outbound_dirty = 1 WHERE id = ?").run(task.id);
  release();
  await running;

  assert.strictEqual(reloadTask(task.id).title, 'Hafermilch kaufen', 'der alte Serverstand darf nicht zurückschlagen');
  const pushed = /** @type {Array<{ data: string }>} */ (client.calls.updated);
  assert.ok(pushed.length === 1 && pushed[0].data.includes('SUMMARY:Hafermilch kaufen'),
    'hinauf geht die Bearbeitung, nicht der überschriebene Stand');
});

test('Eine Löschung während des Abrufs legt der Inbound nicht wieder an (#2941)', async () => {
  const accountId = reset();
  enableList(accountId, 'tasks');
  const task = seedTask(accountId);

  const { client, started, release } = gatedClient([{ url: OBJ_URL, etag: 'e1', data: serverTodo() }]);
  const running = syncWith({ createClient: async () => client });
  await started;
  queueTodoDeletion('tasks', task);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);
  release();
  await running;

  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n, 0, 'kein Wiedergänger');
  assert.strictEqual(client.calls.deleted.length, 1, 'stattdessen geht die Löschung raus');
});

test('Der Inbound trägt die Objekt-URL nach, ohne sie je zu entwerten', async () => {
  const accountId = reset();
  enableList(accountId, 'tasks');
  const task = insertTask({ accountId, objectUrl: null });

  const client = fakeClient({ objects: [{ url: OBJ_URL, etag: 'e1', data: serverTodo() }] });
  await sync({ createClient: async () => client });
  assert.strictEqual(reloadTask(task.id).external_object_url, OBJ_URL);

  // Ein Abruf ohne URL darf den gespeicherten Wert nicht löschen.
  const blind = fakeClient({ objects: [{ etag: 'e1', data: serverTodo() }] });
  await sync({ createClient: async () => blind });
  assert.strictEqual(reloadTask(task.id).external_object_url, OBJ_URL);
});

test('pendingUpdateUids meldet genau die wartenden Bearbeitungen', () => {
  const accountId = reset();
  const task = insertTask({ accountId });
  assert.strictEqual(pendingUpdateUids(db, accountId, 'tasks').size, 0);
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);
  assert.deepStrictEqual([...pendingUpdateUids(db, accountId, 'tasks')], ['todo-1@test']);
});

// ── Unlesbare Vormerkung scheitert laut (#3154) ─────────────────────────────────
//
// Vorher fing ein catch jeden Lesefehler und meldete "nichts vorgemerkt". Der
// Inbound legte dann eine lokal gelöschte Aufgabe wieder an oder überschrieb
// eine lokale Bearbeitung mit dem Serverstand, und ein Aufrufer mit falschen
// Argumenten fiel in keiner Suite auf.

test('pendingDeletionUids und pendingUpdateUids werfen, wenn die Tabelle nicht lesbar ist (#3154)', async () => {
  const accountId = reset();
  await withTableGone(db, 'caldav_todo_pending_deletions', async () => {
    assert.throws(() => pendingDeletionUids(db, accountId, 'tasks'), /no such table: caldav_todo_pending_deletions/);
  });
  await withTableGone(db, 'tasks', async () => {
    assert.throws(() => pendingUpdateUids(db, accountId, 'tasks'), /no such table: tasks/);
  });
});

test('Ein Aufruf ohne Verbindung wirft statt leer zu melden (#3154)', () => {
  const accountId = reset();
  const call = /** @type {(...args: any[]) => Set<string>} */ (pendingDeletionUids);
  const callUpdates = /** @type {(...args: any[]) => Set<string>} */ (pendingUpdateUids);
  // Die Reihenfolge vor Strang 4S Gruppe 9: (accountId, module), ohne Verbindung.
  assert.throws(() => call(accountId, 'tasks'), TypeError);
  // Eine fehlende Verbindung bei sonst richtigen Argumenten.
  assert.throws(() => call(undefined, accountId, 'tasks'), TypeError);
  assert.throws(() => callUpdates(undefined, accountId, 'tasks'), TypeError);
});

test('Verschwindet die Löschvormerkung während des Abrufs, legt der Inbound nichts wieder an (#3154)', async () => {
  const accountId = reset();
  enableList(accountId, 'tasks');
  const task = seedTask(accountId);
  queueTodoDeletion('tasks', task);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(task.id);

  // Der Lauf hat die wartenden Löschungen der Auswahl schon gelesen; erst
  // während des Abrufs wird die Tabelle unlesbar (kaputter Restore).
  // Neben dem gelöschten liefert der Server einen neuen Eintrag: auch der darf
  // nicht ankommen, der Wurf kommt vor jedem Schreiben der Liste.
  const OTHER_URL = `${LIST_URL}todo-2.ics`;
  const listed = [
    { url: OBJ_URL, etag: 'e1', data: serverTodo() },
    { url: OTHER_URL, etag: 'e2', data: serverTodo({ uid: 'todo-2@test' }) },
  ];
  const broken = fakeClient({ objects: listed });
  const fetch = broken.fetchCalendarObjects;
  let gone = false;
  broken.fetchCalendarObjects = async (/** @type {any} */ args) => {
    db.exec('ALTER TABLE caldav_todo_pending_deletions RENAME TO caldav_todo_pending_deletions_gone');
    gone = true;
    return fetch(args);
  };
  try {
    await syncWith({ createClient: async () => broken });
  } finally {
    if (gone) db.exec('ALTER TABLE caldav_todo_pending_deletions_gone RENAME TO caldav_todo_pending_deletions');
  }
  assert.ok(gone, 'der Abruf lief');
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n, 0,
    'kein Wiedergänger und kein halber Stand der Liste');
  assert.strictEqual(pendingDeletions(db, accountId, 'tasks').length, 1, 'die Löschung wartet weiter');
  assert.deepStrictEqual([broken.calls.deleted.length, broken.calls.updated.length, broken.calls.created.length],
    [0, 0, 0], 'nichts ging an den Server');
  assert.strictEqual(db.prepare('SELECT last_sync FROM caldav_accounts WHERE id = ?').get(accountId).last_sync, null,
    'das Konto gilt nicht als synchronisiert');

  // Der nächste Lauf mit lesbarer Tabelle holt die Löschung nach.
  const client = fakeClient({ objects: listed });
  await syncWith({ createClient: async () => client });
  assert.deepStrictEqual(db.prepare('SELECT external_uid FROM tasks').all().map((/** @type {any} */ r) => r.external_uid),
    ['todo-2@test'], 'nur der neue Eintrag kommt an');
  assert.strictEqual(client.calls.deleted.length, 1, 'die Löschung geht raus');
  assert.strictEqual(pendingDeletions(db, accountId, 'tasks').length, 0);
});

// ── Migration v113 gegen eine befüllte Bestands-DB ──────────────────────────────

test('v113 ist additiv und startet mit neutralen Markern', async () => {
  const { tempDir } = await import('./tmp-dir.js');
  const { join } = await import('node:path');
  const { default: Database } = await import('better-sqlite3-multiple-ciphers');
  const { MIGRATIONS } = await import('../server/db.js');

  const apply = (conn, migration) => {
    if (typeof migration.up === 'function') migration.up(conn);
    else conn.exec(migration.up);
    migration.afterUp?.(conn);
  };

  const old = new Database(join(tempDir('yuvomi-todomig-'), 'db.sqlite'));
  for (const migration of MIGRATIONS.filter((m) => m.version <= 112)) apply(old, migration);

  // Bestand, wie ihn ein Nutzer mit VTODO-Spiegel mitbringt.
  old.prepare("INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1,'admin','Admin','x','admin')").run();
  old.prepare(`INSERT INTO caldav_accounts (id, name, caldav_url, username, password)
               VALUES (1, 'Radicale', 'https://dav.example/', 'u', 'p')`).run();
  old.prepare(`INSERT INTO tasks (id, title, created_by, external_uid, external_source, external_account_id)
               VALUES (7, 'Milch kaufen', 1, 'todo-1@test', 'caldav', 1)`).run();
  old.prepare("INSERT INTO shopping_lists (id, name, created_by) VALUES (3, 'Einkauf', 1)").run();
  old.prepare(`INSERT INTO shopping_items (id, list_id, name, external_uid, external_source, external_account_id)
               VALUES (5, 3, 'Butter', 'todo-2@test', 'caldav', 1)`).run();

  const before = old.prepare('SELECT * FROM tasks WHERE id = 7').get();
  apply(old, MIGRATIONS.find((m) => m.version === 113));
  const after = old.prepare('SELECT * FROM tasks WHERE id = 7').get();

  for (const [key, value] of Object.entries(before)) {
    assert.deepStrictEqual(after[key], value, `Spalte ${key} darf sich nicht ändern`);
  }
  assert.strictEqual(after.external_object_url, null, 'kein Backfill, die URL trägt der nächste Inbound nach');
  assert.strictEqual(after.outbound_dirty, 0, 'der erste Sync nach dem Update pusht nichts');
  assert.strictEqual(after.outbound_attempts, 0);
  assert.strictEqual(old.prepare('SELECT outbound_dirty FROM shopping_items WHERE id = 5').get().outbound_dirty, 0);

  // Module teilen die Tombstone-Tabelle, aber nicht ihren UID-Raum.
  const insert = old.prepare(
    'INSERT INTO caldav_todo_pending_deletions (account_id, module, uid) VALUES (?, ?, ?)'
  );
  insert.run(1, 'tasks', 'todo-1@test');
  insert.run(1, 'shopping', 'todo-1@test');
  assert.throws(() => insert.run(1, 'tasks', 'todo-1@test'), /UNIQUE/);
  assert.throws(() => insert.run(1, 'notes', 'todo-1@test'), /CHECK/);

  // Fällt das Konto weg, sind seine offenen Löschungen gegenstandslos.
  old.prepare('PRAGMA foreign_keys = ON').run();
  old.prepare('DELETE FROM caldav_accounts WHERE id = 1').run();
  assert.strictEqual(old.prepare('SELECT COUNT(*) AS n FROM caldav_todo_pending_deletions').get().n, 0);

  old.close();
});

test('v123 entkoppelt den Bestand toter Kontokennungen und lässt lebende in Ruhe', async () => {
  const { tempDir } = await import('./tmp-dir.js');
  const { join } = await import('node:path');
  const { default: Database } = await import('better-sqlite3-multiple-ciphers');
  const { MIGRATIONS } = await import('../server/db.js');

  const apply = (conn, migration) => {
    if (typeof migration.up === 'function') migration.up(conn);
    else conn.exec(migration.up);
    migration.afterUp?.(conn);
  };

  const old = new Database(join(tempDir('yuvomi-detachmig-'), 'db.sqlite'));
  for (const migration of MIGRATIONS.filter((m) => m.version <= 122)) apply(old, migration);

  // Bestand eines Haushalts, der schon einmal ein CalDAV-Konto gelöscht hat:
  // Konto 1 lebt, Konto 2 gab es einmal und die Zeilen wissen nichts davon.
  old.prepare("INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1,'admin','Admin','x','admin')").run();
  old.prepare(`INSERT INTO caldav_accounts (id, name, caldav_url, username, password)
               VALUES (1, 'Radicale', 'https://dav.example/', 'u', 'p')`).run();
  old.prepare("INSERT INTO shopping_lists (id, name, created_by) VALUES (3, 'Einkauf', 1)").run();

  const mkTask = old.prepare(`
    INSERT INTO tasks (id, title, created_by, external_uid, external_source,
                       external_account_id, external_object_url, outbound_dirty, outbound_attempts)
    VALUES (?, ?, 1, ?, 'caldav', ?, 'https://dav.example/o.ics', ?, ?)
  `);
  mkTask.run(7, 'Milch kaufen', 'todo-1@test', 1, 1, 3);   // lebendes Konto
  mkTask.run(8, 'Reifen wechseln', 'todo-2@test', 2, 1, 0); // verwaist
  old.prepare(`INSERT INTO shopping_items (id, list_id, name, external_uid, external_source,
                                           external_account_id, external_object_url)
               VALUES (5, 3, 'Butter', 'todo-3@test', 'caldav', 2, 'https://dav.example/b.ics')`).run();

  apply(old, MIGRATIONS.find((m) => m.version === 123));

  const orphan = old.prepare('SELECT * FROM tasks WHERE id = 8').get();
  assert.strictEqual(orphan.title, 'Reifen wechseln', 'die Aufgabe selbst bleibt - sie ist Nutzerdatum');
  assert.strictEqual(orphan.external_source, 'local');
  assert.strictEqual(orphan.external_account_id, null);
  assert.strictEqual(orphan.external_uid, null);
  assert.strictEqual(orphan.external_object_url, null);
  assert.strictEqual(orphan.outbound_dirty, 0);

  const orphanItem = old.prepare('SELECT * FROM shopping_items WHERE id = 5').get();
  assert.strictEqual(orphanItem.external_source, 'local');
  assert.strictEqual(orphanItem.external_account_id, null);

  // Ein noch verbundenes Konto darf die Migration nicht mit abräumen, sonst
  // stünde nach dem Update ein ganzer Spiegel still.
  const live = old.prepare('SELECT * FROM tasks WHERE id = 7').get();
  assert.strictEqual(live.external_source, 'caldav');
  assert.strictEqual(live.external_account_id, 1);
  assert.strictEqual(live.external_uid, 'todo-1@test');
  assert.strictEqual(live.outbound_dirty, 1, 'eine wartende Bearbeitung bleibt vorgemerkt');
  assert.strictEqual(live.outbound_attempts, 3);

  old.close();
});

test('Der Inbound spiegelt CATEGORIES auch in die Tags eines Einkaufspostens', async () => {
  // Eine Erinnerungsliste kann auf Aufgaben ODER auf den Einkauf zeigen (#617).
  // Bis hierher fielen die CATEGORIES eines Einkaufspostens stillschweigend weg.
  const accountId = reset();
  enableList(accountId, 'shopping');
  const client = fakeClient({
    objects: [{ url: OBJ_URL, etag: 'e1', data: serverTodo({ extra: ['CATEGORIES:Bio'] }) }],
  });

  await sync({ createClient: async () => client });

  const item = db.prepare("SELECT id, category FROM shopping_items WHERE external_uid = 'todo-1@test'").get();
  assert.deepStrictEqual(loadItemTags(db, item.id), ['Bio', 'Haushalt']);
  // Die Kategorie ist hier der Gang im Laden, eine verwaltete Liste: sie darf
  // sich von fremden CATEGORIES nicht befuellen lassen.
  assert.strictEqual(item.category, 'Sonstiges');
});

test('Der Push eines Einkaufspostens fasst CATEGORIES nicht an', () => {
  // Der Einkauf spiegelt CATEGORIES nur herein (#586): er zeigt die Etiketten
  // der Quellliste, verwaltet sie aber nicht. Nähme icsFieldsForShoppingItem
  // CATEGORIES auf, löschte jeder Haken auf einem Posten die Tags, die der
  // Server kennt und Yuvomi nie gesehen hat - genau der Fehler, den die
  // Aufgaben-Seite nur vermeiden darf, weil sie die Liste vollständig führt.
  const fields = icsFieldsForShoppingItem({ id: 1, name: 'Milch', is_checked: 0 });
  assert.ok(!('CATEGORIES' in fields),
    'Ein Feld, das nicht im Patch steht, lässt die Property auf dem Server unberührt');
});

// ── Anlegen: Yuvomi → Server (#695) ─────────────────────────────────────────────

/** Eine hier entstandene Aufgabe mit gewaehltem Ziel. */
function insertLocalTask({ accountId, listUrl = LIST_URL, ...fields } = {}) {
  const f = {
    title: 'Reifen wechseln', description: null, priority: 'none', status: 'open',
    due_date: null, due_time: null, parent: null, ...fields,
  };
  const r = db.prepare(`
    INSERT INTO tasks (title, description, priority, status, due_date, due_time, created_by,
                       parent_task_id, external_source,
                       target_caldav_account_id, target_caldav_list_url)
    VALUES (@title, @description, @priority, @status, @due_date, @due_time, 1,
            @parent, 'local', @accountId, @listUrl)
  `).run({ ...f, accountId: accountId ?? null, listUrl });
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(r.lastInsertRowid);
}

const listsByUrl = () => new Map([[LIST_URL, { url: LIST_URL, displayName: 'Erinnerungen' }]]);

test('Ein neues VTODO traegt die Felder der Aufgabe, gebaut aus demselben Patcher', () => {
  // Der Grund fuer das Geruest-plus-Patch-Verfahren: es darf keine zweite
  // Serialisierung neben icsFieldsForTask geben, sonst laeuft sie beim naechsten
  // Feld auseinander.
  const uid = todoUidFor(db, 'tasks', 42);
  const ics = buildTodoICS(db, 'tasks', {
    id: 42, title: 'Reifen wechseln', description: 'Sommerreifen',
    priority: 'high', status: 'open', due_date: '2026-09-01', due_time: null, tags: ['Auto'],
  }, uid);
  assert.ok(ics, 'kein VTODO gebaut');

  assert.match(ics, /BEGIN:VTODO/);
  assert.match(ics, new RegExp(`UID:${uid.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`));
  assert.match(ics, /SUMMARY:Reifen wechseln/);
  assert.match(ics, /DESCRIPTION:Sommerreifen/);
  assert.match(ics, /DUE;VALUE=DATE:20260901/);
  assert.match(ics, /PRIORITY:2/);
  assert.match(ics, /STATUS:NEEDS-ACTION/);
  assert.match(ics, /CATEGORIES:Auto/);
});

test('Die UID einer neuen Aufgabe haengt an ihrer Id, nicht am Zufall', () => {
  // Scheitert der Schritt NACH dem Upload, nimmt der naechste Lauf dieselbe UID
  // und ueberschreibt das Objekt. Mit einer Zufalls-UID staende die Aufgabe
  // danach doppelt auf dem Server.
  assert.strictEqual(todoUidFor(db, 'tasks', 7), todoUidFor(db, 'tasks', 7));
  assert.notStrictEqual(todoUidFor(db, 'tasks', 7), todoUidFor(db, 'tasks', 8));
});

test('pendingCreations findet nur lokale Aufgaben mit Ziel - keine Spiegel, keine Unteraufgaben', () => {
  const accountId = reset();
  enableList(accountId);
  const wanted = insertLocalTask({ accountId });
  insertLocalTask({ accountId, listUrl: null });          // ohne Ziel
  insertTask({ accountId });                              // bereits gespiegelt
  const parent = insertLocalTask({ accountId, title: 'Umzug' });
  insertLocalTask({ accountId, title: 'Kartons', parent: parent.id });

  const rows = pendingCreations(db, accountId, 'tasks');
  assert.deepStrictEqual(rows.map((r) => r.title), [wanted.title, parent.title]);
});

test('Ein Upload macht die Aufgabe zum Spiegel und raeumt ihr Ziel ab', async () => {
  const accountId = reset();
  enableList(accountId);
  const task = insertLocalTask({ accountId, due_date: '2026-09-01' });
  const client = fakeClient();

  const created = await processPendingCreations(db, client, accountId, 'tasks', listsByUrl());

  assert.strictEqual(created, 1);
  assert.strictEqual(client.calls.created.length, 1);
  assert.match(client.calls.created[0].iCalString, /SUMMARY:Reifen wechseln/);

  const row = reloadTask(task.id);
  assert.strictEqual(row.external_source, 'caldav');
  assert.strictEqual(row.external_uid, todoUidFor(db, 'tasks', task.id));
  assert.strictEqual(row.external_account_id, accountId);
  assert.strictEqual(row.external_object_url, `${LIST_URL}${todoUidFor(db, 'tasks', task.id)}.ics`);
  // Das Ziel ist erledigt und darf nicht als Dauerauftrag stehen bleiben.
  assert.strictEqual(row.target_caldav_account_id, null);
  assert.strictEqual(row.target_caldav_list_url, null);
  // Und ab hier laeuft sie ueber den normalen Aenderungspfad.
  assert.strictEqual(pendingCreations(db, accountId, 'tasks').length, 0);
});

test('Eine verschwundene Zielliste laesst die Aufgabe lokal, statt es ewig zu versuchen', async () => {
  const accountId = reset();
  enableList(accountId);
  const task = insertLocalTask({ accountId, listUrl: 'https://dav.example/dav/u/weg/' });
  const client = fakeClient();

  const created = await processPendingCreations(db, client, accountId, 'tasks', listsByUrl());

  assert.strictEqual(created, 0);
  assert.strictEqual(client.calls.created.length, 0);
  const row = reloadTask(task.id);
  assert.strictEqual(row.external_source, 'local');
  assert.strictEqual(row.target_caldav_list_url, null,
    'Ohne erreichbares Ziel wird die Aufgabe freigegeben - das ist der Zustand vor #695 und kostet nichts');
});

test('Ein gescheiterter Upload bleibt vorgemerkt und gibt nicht auf', async () => {
  // Anders als eine Aenderung hat ein Upload keinen Stand, der veralten koennte.
  // Er darf deshalb nicht nach N Versuchen verworfen werden - sonst waere die
  // Aufgabe still fuer immer lokal.
  const accountId = reset();
  enableList(accountId);
  const task = insertLocalTask({ accountId });
  const client = fakeClient({ onCreate: async () => { throw new Error('503 Service Unavailable'); } });

  const created = await processPendingCreations(db, client, accountId, 'tasks', listsByUrl());

  assert.strictEqual(created, 0);
  const row = reloadTask(task.id);
  assert.strictEqual(row.external_source, 'local');
  assert.strictEqual(row.target_caldav_account_id, accountId);
  assert.strictEqual(pendingCreations(db, accountId, 'tasks').length, 1);
});

test('Der Sofortversuch laedt neue Aufgaben hoch', async () => {
  const accountId = reset();
  enableList(accountId);
  const task = insertLocalTask({ accountId });
  const client = fakeClient();

  const result = await flushOutbound({ createClient: async () => client });

  assert.strictEqual(result.created, 1);
  assert.strictEqual(reloadTask(task.id).external_source, 'caldav');
});

test('Der Sofortversuch laedt nicht in eine Liste, die waehrend des Listenabrufs abgewaehlt wurde (#2947)', async () => {
  // Die Auswahl wird vor dem Abruf der Collections gelesen, einem await; dort
  // wird die Liste abgewaehlt. Danach gilt, was vor dem Lauf gegolten haette.
  const accountId = reset();
  enableList(accountId);
  const task = insertLocalTask(/** @type {any} */ ({ accountId }));
  const client = fakeClient();
  const listed = client.fetchCalendars;
  client.fetchCalendars = async () => {
    db.prepare('UPDATE caldav_reminder_selection SET enabled = 0 WHERE account_id = ?').run(accountId);
    return listed();
  };

  const result = /** @type {any} */ (await flushOutbound({ createClient: async () => client }));

  assert.strictEqual(result.created, 0);
  assert.strictEqual(client.calls.created.length, 0, 'kein Upload in die abgewaehlte Liste');
  assert.strictEqual(reloadTask(task.id).external_source, 'local');
});

test('Der Sync-Lauf laedt hoch, ohne dass der Prune die frische Aufgabe gleich wieder entfernt', async () => {
  // Die Reihenfolge ist der Punkt: der Prune raeumt lokale Spiegel weg, die der
  // Server nicht mehr fuehrt. Liefe der Upload VOR ihm, saehe er eine Aufgabe,
  // die in diesem Lauf noch nicht abgerufen wurde - und loeschte sie sofort.
  const accountId = reset();
  enableList(accountId);
  const task = insertLocalTask({ accountId });
  const client = fakeClient({ objects: [] });

  await sync({ createClient: async () => client });

  const row = reloadTask(task.id);
  assert.ok(row, 'Die Aufgabe hat den Lauf ueberlebt');
  assert.strictEqual(row.external_source, 'caldav');
  assert.strictEqual(client.calls.created.length, 1);
});

test('Eine Liste, die auf den Einkauf zeigt, nimmt keine Aufgaben an', async () => {
  // Sonst kaeme die Aufgabe als Einkaufsposten zurueck. Die Route weist das
  // bereits ab; hier zaehlt der zweite Riegel im Dienst selbst.
  const accountId = reset();
  enableList(accountId, 'shopping');
  const task = insertLocalTask({ accountId });
  const client = fakeClient();

  await sync({ createClient: async () => client });

  assert.strictEqual(client.calls.created.length, 0);
  assert.strictEqual(reloadTask(task.id).external_source, 'local');
});

// ════════════════════════════════════════════════════════════════════════════════
// Neu angelegte Einkaufsartikel hochladen (#831)
//
// Umbenennen, Abhaken und Loeschen liefen laengst zum Server, ein hier
// angelegter Artikel blieb aber fuer immer lokal - die Liste lief nach jedem
// neuen Eintrag auseinander, obwohl die Oberflaeche einen Zwei-Wege-Sync
// verspricht. Anders als eine Aufgabe traegt ein Artikel kein eigenes Ziel:
// die Zuordnung Server-Liste <-> Yuvomi-Liste IST die Zielangabe.
// ════════════════════════════════════════════════════════════════════════════════

function insertShoppingList(name = 'Einkauf') {
  const r = db.prepare('INSERT INTO shopping_lists (name, created_by) VALUES (?, 1)').run(name);
  return Number(r.lastInsertRowid);
}

function insertLocalItem(listId, name = 'Brot') {
  const r = db.prepare(
    "INSERT INTO shopping_items (list_id, name, external_source) VALUES (?, ?, 'local')"
  ).run(listId, name);
  return db.prepare('SELECT * FROM shopping_items WHERE id = ?').get(r.lastInsertRowid);
}

const reloadItem = (id) => db.prepare('SELECT * FROM shopping_items WHERE id = ?').get(id);
const shoppingTargets = (listId) => [{ listUrl: LIST_URL, targetListId: listId }];

test('pendingShoppingCreations findet nur lokale Artikel der zugeordneten Liste', async () => {
  const { pendingShoppingCreations } = await import('../server/services/caldav-todo-outbound.js');
  const accountId = reset();
  const listId    = insertShoppingList();
  const other     = insertShoppingList('Baumarkt');
  enableList(accountId, 'shopping', /** @type {any} */ (listId));

  const local = insertLocalItem(listId);
  insertLocalItem(other, 'Schrauben');
  db.prepare(
    "INSERT INTO shopping_items (list_id, name, external_source, external_uid, external_account_id) VALUES (?, 'Milch', 'caldav', 'todo-1@test', ?)"
  ).run(listId, accountId);

  const rows = pendingShoppingCreations(db, listId);
  assert.deepEqual(rows.map((r) => r.id), [local.id],
    'Ein Spiegel ist kein Kandidat, und eine fremde Liste geht diesen Account nichts an');
});

test('Ein Upload macht den Einkaufsartikel zum Spiegel', async () => {
  const { processPendingShoppingCreations } = await import('../server/services/caldav-todo-outbound.js');
  const accountId = reset();
  const listId    = insertShoppingList();
  enableList(accountId, 'shopping', listId);
  const item   = insertLocalItem(listId);
  const client = fakeClient();

  const created = await processPendingShoppingCreations(db, client, accountId, shoppingTargets(listId), listsByUrl());

  assert.strictEqual(created, 1);
  assert.strictEqual(client.calls.created.length, 1);
  assert.match(client.calls.created[0].iCalString, /SUMMARY:Brot/);

  const row = reloadItem(item.id);
  assert.strictEqual(row.external_source, 'caldav');
  assert.strictEqual(row.external_uid, todoUidFor(db, 'shopping', item.id));
  assert.strictEqual(row.external_account_id, accountId);
  assert.strictEqual(row.external_object_url, `${LIST_URL}${todoUidFor(db, 'shopping', item.id)}.ics`);
});

test('Eine verschwundene Zielliste laesst den Artikel lokal', async () => {
  const { processPendingShoppingCreations } = await import('../server/services/caldav-todo-outbound.js');
  const accountId = reset();
  const listId    = insertShoppingList();
  enableList(accountId, 'shopping', listId);
  const item   = insertLocalItem(listId);
  const client = fakeClient();

  const created = await processPendingShoppingCreations(
    db, client, accountId, [{ listUrl: 'https://dav.example/dav/u/weg/', targetListId: listId }], listsByUrl()
  );

  assert.strictEqual(created, 0);
  assert.strictEqual(client.calls.created.length, 0);
  assert.strictEqual(reloadItem(item.id).external_source, 'local');
});

test('Ein gescheiterter Upload laesst den Artikel als Kandidaten stehen', async () => {
  const { processPendingShoppingCreations, pendingShoppingCreations } =
    await import('../server/services/caldav-todo-outbound.js');
  const accountId = reset();
  const listId    = insertShoppingList();
  enableList(accountId, 'shopping', listId);
  const item   = insertLocalItem(listId);
  const client = fakeClient({ onCreate: () => { throw new Error('507 Insufficient Storage'); } });

  const created = await processPendingShoppingCreations(db, client, accountId, shoppingTargets(listId), listsByUrl());

  assert.strictEqual(created, 0);
  assert.strictEqual(reloadItem(item.id).external_source, 'local');
  assert.strictEqual(pendingShoppingCreations(db, listId).length, 1,
    'Ein Upload hat keinen Stand, der veralten koennte - er laeuft im naechsten Lauf wieder mit');
});

test('Der Sync-Lauf laedt neue Einkaufsartikel hoch (#831)', async () => {
  const accountId = reset();
  const listId    = insertShoppingList();
  enableList(accountId, 'shopping', listId);
  const item   = insertLocalItem(listId);
  const client = fakeClient({ objects: [] });

  await sync({ createClient: async () => client });

  const row = reloadItem(item.id);
  assert.ok(row, 'Der Artikel hat den Lauf ueberlebt - der Prune darf den frischen Spiegel nicht gleich wieder raeumen');
  assert.strictEqual(row.external_source, 'caldav');
  assert.strictEqual(client.calls.created.length, 1);
});

test('Der Sofortversuch laedt neue Einkaufsartikel hoch', async () => {
  const accountId = reset();
  const listId    = insertShoppingList();
  enableList(accountId, 'shopping', listId);
  const item   = insertLocalItem(listId);
  const client = fakeClient();

  const result = await flushOutbound({ createClient: async () => client });

  assert.strictEqual(result.created, 1);
  assert.strictEqual(reloadItem(item.id).external_source, 'caldav');
});

test('Der Sofortversuch laedt keinen Einkaufsartikel in eine Liste, die waehrend des Listenabrufs abgewaehlt wurde (#2947)', async () => {
  const accountId = reset();
  const listId    = insertShoppingList();
  enableList(accountId, 'shopping', /** @type {any} */ (listId));
  const item   = insertLocalItem(listId);
  const client = fakeClient();
  const listed = client.fetchCalendars;
  client.fetchCalendars = async () => {
    db.prepare('UPDATE caldav_reminder_selection SET enabled = 0 WHERE account_id = ?').run(accountId);
    return listed();
  };

  const result = /** @type {any} */ (await flushOutbound({ createClient: async () => client }));

  assert.strictEqual(result.created, 0);
  assert.strictEqual(client.calls.created.length, 0, 'kein Upload in die abgewaehlte Liste');
  assert.strictEqual(reloadItem(item.id).external_source, 'local');
});

test('Der Sofortversuch laedt keinen Einkaufsartikel hoch, dessen Liste waehrend des Listenabrufs eine andere Zuordnung bekam (#2947)', async () => {
  const accountId = reset();
  const listId    = insertShoppingList();
  const other     = insertShoppingList('Baumarkt');
  enableList(accountId, 'shopping', /** @type {any} */ (listId));
  const item   = insertLocalItem(listId);
  const client = fakeClient();
  const listed = client.fetchCalendars;
  client.fetchCalendars = async () => {
    db.prepare('UPDATE caldav_reminder_selection SET target_list_id = ? WHERE account_id = ?').run(other, accountId);
    return listed();
  };

  const result = /** @type {any} */ (await flushOutbound({ createClient: async () => client }));

  assert.strictEqual(result.created, 0);
  assert.strictEqual(client.calls.created.length, 0, 'die Server-Liste gehoert jetzt einer anderen Liste');
  assert.strictEqual(reloadItem(item.id).external_source, 'local');
});

test('Ein Einkaufsartikel, dessen Liste waehrend des Uploads abgewaehlt wurde, bleibt lokal und das Objekt wird zum Loeschen vorgemerkt', async () => {
  // Die Buchung nach dem Upload fragt, ob der Artikel noch auf DIESE Liste
  // wartet (waitsForUploadHere). Ein Artikel erbt sein Ziel von der
  // Zuordnung seiner Liste - zaehlt dabei auch eine abgewaehlte
  // (shoppingSelectionsOf ohne `enabled`), wird er Spiegel einer Liste, die
  // nicht mehr gespiegelt wird.
  const accountId = reset();
  const listId    = insertShoppingList();
  enableList(accountId, 'shopping', /** @type {any} */ (listId));
  const item   = insertLocalItem(listId);
  const client = fakeClient({
    onCreate: () => {
      db.prepare('UPDATE caldav_reminder_selection SET enabled = 0 WHERE account_id = ?').run(accountId);
      return {};
    },
  });

  await flushOutbound({ createClient: async () => client });

  assert.strictEqual(client.calls.created.length, 1, 'der Upload war schon unterwegs');
  assert.strictEqual(reloadItem(item.id).external_source, 'local', 'kein Spiegel einer abgewaehlten Liste');
  const queued = db.prepare(
    "SELECT COUNT(*) AS n FROM caldav_todo_pending_deletions WHERE account_id = ? AND module = 'shopping'"
  ).get(accountId).n;
  assert.strictEqual(queued, 1, 'das gerade angelegte Objekt wird zum Loeschen vorgemerkt');
});

test('Eine Liste, die auf Aufgaben zeigt, nimmt keine Einkaufsartikel an', async () => {
  // Spiegelbild des Riegels fuer Aufgaben: sonst kaeme der Artikel als Aufgabe
  // zurueck.
  const accountId = reset();
  const listId    = insertShoppingList();
  enableList(accountId, 'tasks', listId);
  const item   = insertLocalItem(listId);
  const client = fakeClient({ objects: [] });

  await sync({ createClient: async () => client });

  assert.strictEqual(client.calls.created.length, 0);
  assert.strictEqual(reloadItem(item.id).external_source, 'local');
});

// Der Sofortversuch ordnet ein Objekt der Antwort nur der Zeile zu, nach deren
// Adresse gefragt war. Fehlt das angefragte (404) und nennt der Server dafuer
// ein anderes Objekt mit Daten, galt dieses als "das einzige angefragte" - und
// der Sofortversuch schrieb an seine Adresse.
test('Sofortversuch: ein nicht angefragtes Objekt wird keiner Zeile zugeordnet, ein kodiertes schon', async () => {
  const wanted = [{ uid: 'mine@test', url: 'https://dav.example/cal/todo/mine@test.ics', calendarUrl: 'https://dav.example/cal/todo/' }];
  const answering = (objects) => ({ fetchCalendarObjects: async () => objects });
  const stray = await fetchObjectsByUrl(answering([{ url: 'https://dav.example/cal/todo/someone-else.ics', etag: '"x"', data: 'BEGIN:VCALENDAR' }]), wanted);
  assert.equal(stray.size, 0, 'ein fremdes Objekt wurde der angefragten Zeile zugeordnet');
  const encoded = await fetchObjectsByUrl(answering([{ url: 'https://dav.example/cal/todo/mine%40test.ics', etag: '"y"', data: 'BEGIN:VCALENDAR' }]), wanted);
  assert.equal(encoded.get('mine@test')?.etag, '"y"', 'dieselbe Adresse mit %40 wurde nicht erkannt');
  assert.equal(encoded.get('mine@test')?.url, 'https://dav.example/cal/todo/mine@test.ics', 'geschrieben wird an die angefragte Adresse');
});

// ── Wiederholung als RRULE (#2350) ──────────────────────────────────────────────
//
// Eine in Yuvomi wiederkehrende Aufgabe ging ohne RRULE hinaus: VTODO kannte
// den Patcher nur fuer SUMMARY bis CATEGORIES, und icsFieldsForTask las die
// Wiederholungsspalten nie. Am Telefon war die Serie eine einmalige Aufgabe.

/** Eine von Yuvomi hochgeladene (eigene UID) wiederkehrende Aufgabe. */
function insertOwnRecurringTask(accountId, rule, fields = {}) {
  const task = insertTask({ accountId, uid: null, ...fields });
  const uid = todoUidFor(db, 'tasks', task.id);
  db.prepare('UPDATE tasks SET external_uid = ?, is_recurring = 1, recurrence_rule = ? WHERE id = ?')
    .run(uid, rule, task.id);
  return { task: reloadTask(task.id), uid };
}

test('Eine wiederkehrende Aufgabe traegt ihre Regel als RRULE, in beiden Schreibweisen (#2350)', () => {
  const base = { title: 'Muell', status: 'open', due_date: '2026-11-02', is_recurring: 1 };
  assert.strictEqual(icsFieldsForTask({ ...base, recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO' }).RRULE,
    'FREQ=WEEKLY;BYDAY=MO');
  assert.strictEqual(icsFieldsForTask({ ...base, recurrence_rule: 'RRULE:FREQ=MONTHLY;COUNT=5' }).RRULE,
    'FREQ=MONTHLY;COUNT=5', 'COUNT reist unveraendert, das Praefix nicht doppelt');
  // Reines Datum als DUE: UNTIL bleibt ein Datum (RFC 5545: Werttyp wie DTSTART/DUE).
  assert.strictEqual(icsFieldsForTask({ ...base, recurrence_rule: 'FREQ=DAILY;UNTIL=20261231' }).RRULE,
    'FREQ=DAILY;UNTIL=20261231');
  // Altes Formular-UNTIL mit Uhrzeit an einem Datums-DUE wird zum Datum.
  assert.strictEqual(icsFieldsForTask({ ...base, recurrence_rule: 'FREQ=DAILY;UNTIL=20261231T235959Z' }).RRULE,
    'FREQ=DAILY;UNTIL=20261231');
});

test('Mit Uhrzeit wird UNTIL das Ende des Ortstags in UTC (#2350)', () => {
  const fields = icsFieldsForTask({
    title: 'Muell', status: 'open', due_date: '2026-11-02', due_time: '07:00',
    is_recurring: 1, recurrence_rule: 'FREQ=WEEKLY;UNTIL=20261231',
  }, false, 'Europe/Berlin');
  assert.strictEqual(fields.RRULE, 'FREQ=WEEKLY;UNTIL=20261231T225959Z');
});

test('Ohne Wiederholung, ohne Faelligkeit oder erledigt geht keine Regel hinaus (#2350)', () => {
  const rule = 'FREQ=WEEKLY';
  // Eigene Zeile (kein fremder Spiegel): die Regel wird ausdruecklich entfernt.
  assert.strictEqual(icsFieldsForTask({ title: 'x', status: 'open', due_date: '2026-11-02' }).RRULE, null);
  assert.strictEqual(icsFieldsForTask({ title: 'x', status: 'open', is_recurring: 1, recurrence_rule: rule }).RRULE,
    null, 'ohne DUE fehlt der Anker, an dem ein Client die Serie rechnet');
  // Erledigt: die Serie laeuft in der Folgeinstanz weiter, die ihr eigenes VTODO bekommt.
  assert.strictEqual(icsFieldsForTask({ title: 'x', status: 'done', due_date: '2026-11-02', is_recurring: 1, recurrence_rule: rule }).RRULE,
    null);
});

test('Anlegen und jede spaetere Aenderung schicken die RRULE mit (#2350)', async () => {
  const accountId = reset();
  const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=WEEKLY;BYDAY=MO', { due_date: '2026-11-02' });

  const created = buildTodoICS(db, 'tasks', task, uid);
  assert.match(created, /\r\nRRULE:FREQ=WEEKLY;BYDAY=MO\r\n/);

  // Der Server hat das Objekt mit RRULE; eine Titelaenderung darf sie nicht verlieren.
  db.prepare("UPDATE tasks SET title = 'Altpapier', outbound_dirty = 1 WHERE id = ?").run(task.id);
  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf(uid, created));
  const data = client.calls.updated[0].data;
  assert.ok(data.includes('SUMMARY:Altpapier'));
  assert.strictEqual(data.match(/^RRULE:/gm)?.length, 1);
  assert.match(data, /\r\nRRULE:FREQ=WEEKLY;BYDAY=MO\r\n/);
});

test('Eine geaenderte oder abgeschaltete Regel loest einen Push aus und kommt an (#2350)', async () => {
  const accountId = reset();
  const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=WEEKLY', { due_date: '2026-11-02' });

  assert.strictEqual(markTodoOutbound('tasks', task, { ...task, recurrence_rule: 'FREQ=DAILY' }), true);
  db.prepare('UPDATE tasks SET outbound_dirty = 0 WHERE id = ?').run(task.id);
  assert.strictEqual(markTodoOutbound('tasks', task, { ...task, is_recurring: 0 }), true);

  db.prepare('UPDATE tasks SET is_recurring = 0, recurrence_rule = NULL WHERE id = ?').run(task.id);
  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks',
    indexOf(uid, serverTodo({ uid, extra: ['RRULE:FREQ=WEEKLY'] })));
  assert.ok(!/^RRULE:/m.test(client.calls.updated[0].data), 'abgeschaltete Wiederholung bleibt nicht stehen');
});

test('Die Regel eines fremden Eintrags bleibt stehen, solange Yuvomi keine eigene hat (#2350)', async () => {
  // Der Inbound liest VTODO-RRULE nicht ein: eine in einer anderen App angelegte
  // Serie ist hier nicht wiederkehrend. Ein Push darf ihre Regel nicht loeschen.
  const accountId = reset();
  const task = insertTask({ accountId, title: 'Blumen giessen' });
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);
  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks',
    indexOf('todo-1@test', serverTodo({ extra: ['RRULE:FREQ=DAILY;INTERVAL=3'] })));
  assert.match(client.calls.updated[0].data, /\r\nRRULE:FREQ=DAILY;INTERVAL=3\r\n/);
});

// DTSTART zieht mit der Faelligkeit, statt alt stehen zu bleiben: DUE vor einem
// stehengebliebenen DTSTART weisen strenge Server zurueck.
test('Eine verschobene Faelligkeit nimmt DTSTART der Serie mit (#2350)', async () => {
  const accountId = reset();
  const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=WEEKLY', { due_date: '2026-11-02', due_time: '07:00' });
  const created = buildTodoICS(db, 'tasks', task, uid);
  db.prepare("UPDATE tasks SET due_date = '2026-10-26', outbound_dirty = 1 WHERE id = ?").run(task.id);
  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf(uid, created));
  const data = client.calls.updated[0].data;
  assert.strictEqual(data.match(/^DTSTART;TZID/gm)?.length, 1);
  assert.match(data, /\r\nDTSTART;TZID=Europe\/Berlin:20261026T000000\r\n/);
});

// Codex-Befund auf #2370: an einem fremden Eintrag schrieb das Einschalten eine
// RRULE, das Ausschalten nahm sie nie wieder weg. Die Regel, die Yuvomi dort
// schreibt, traegt deshalb eine Marke; nur eine RRULE, die noch genau ihr
// entspricht, nimmt Yuvomi wieder weg.
test('An einem fremden Eintrag nimmt Yuvomi nur die eigene Regel wieder weg (#2350)', async () => {
  const accountId = reset();
  const task = insertTask({ accountId, title: 'Blumen giessen', due_date: '2026-11-02' });
  db.prepare("UPDATE tasks SET is_recurring = 1, recurrence_rule = 'FREQ=WEEKLY', outbound_dirty = 1 WHERE id = ?").run(task.id);
  let client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf('todo-1@test'));
  const written = client.calls.updated[0].data;
  assert.match(written, /\r\nRRULE:FREQ=WEEKLY\r\n/);

  // Ausschalten: die von Yuvomi geschriebene Regel verschwindet.
  db.prepare('UPDATE tasks SET is_recurring = 0, recurrence_rule = NULL, outbound_dirty = 1 WHERE id = ?').run(task.id);
  client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf('todo-1@test', written));
  assert.ok(!/^RRULE:/m.test(client.calls.updated[0].data), 'Yuvomis Regel blieb auf dem Server stehen');

  // Hat die andere App die Regel inzwischen selbst geaendert, gehoert sie ihr.
  const changedThere = written.replace('RRULE:FREQ=WEEKLY', 'RRULE:FREQ=DAILY');
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);
  client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf('todo-1@test', changedThere));
  assert.match(client.calls.updated[0].data, /\r\nRRULE:FREQ=DAILY\r\n/);
});

// Codex-Befund auf #2370: RRULE und Marke wurden als erste Fundstelle im ganzen
// Objekt gelesen - eine fuehrende VTIMEZONE lieferte ihre STANDARD-Regel, und
// Yuvomis eigene Regel blieb beim Abschalten fuer immer stehen.
test('Marke und Regel werden aus dem VTODO gelesen, nicht aus der VTIMEZONE davor (#2350)', async () => {
  const accountId = reset();
  const task = insertTask({ accountId, title: 'Blumen giessen', due_date: '2026-11-02' });
  const withZone = serverTodo({ extra: ['RRULE:FREQ=WEEKLY', 'X-YUVOMI-RRULE:FREQ=WEEKLY'] }).replace(
    'BEGIN:VTODO',
    ['BEGIN:VTIMEZONE', 'TZID:Europe/Berlin', 'BEGIN:STANDARD', 'DTSTART:19701025T030000',
      'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100',
      'END:STANDARD', 'END:VTIMEZONE', 'BEGIN:VTODO'].join('\r\n'),
  );
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);
  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf('todo-1@test', withZone));
  const data = client.calls.updated[0].data;
  assert.ok(!/RRULE:FREQ=WEEKLY\r\n/.test(data), 'Yuvomis Regel blieb am VTODO stehen');
  assert.match(data, /RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU/, 'die Zonenregel bleibt unberuehrt');
});

// ── Gueltiger, zonierter Anker der Serie (#2374) ────────────────────────────────
//
// Seit #2370 geht eine Serie mit RRULE hinaus, verankert mit DTSTART = DUE in
// UTC. Zwei Fehler: RFC 5545 §3.8.2.3 verlangt DUE strikt nach DTSTART, und ein
// UTC-Anker laesst den Server in UTC rechnen - eine taegliche 07:00-Aufgabe
// stuende nach der Zeitumstellung auf 08:00, ein BYDAY nahe Mitternacht kippte
// auf den Nachbartag. Yuvomi selbst haelt die Wanduhr (`spawnRecurrenceFollowup`).

const ZONED_DAILY = {
  title: 'Tablette', status: 'open', due_date: '2026-11-02', due_time: '07:00',
  is_recurring: 1, recurrence_rule: 'FREQ=DAILY',
};

/** Die Zeilen eines Namens innerhalb des VTODO, ohne die der VTIMEZONE davor. */
function todoLines(ics, name) {
  const block = ics.slice(ics.indexOf('BEGIN:VTODO'), ics.indexOf('END:VTODO'));
  return block.split('\r\n').filter((l) => new RegExp(`^${name}[;:]`).test(l));
}

test('Eine getimte Serie verankert sich in der Haushaltszone, DTSTART vor DUE (#2374)', () => {
  const f = icsFieldsForTask(ZONED_DAILY, false, 'Europe/Berlin');
  assert.deepStrictEqual(f.DUE, { value: '20261102T070000', params: ';TZID=Europe/Berlin' });
  assert.deepStrictEqual(f.DTSTART, { value: '20261102T000000', params: ';TZID=Europe/Berlin' });
  // Eine andere Haushaltszone: dieselben Ziffern, ihre Zone. Ziffern = Wanduhr.
  const ny = icsFieldsForTask(ZONED_DAILY, false, 'America/New_York');
  assert.deepStrictEqual(ny.DUE, { value: '20261102T070000', params: ';TZID=America/New_York' });
});

test('Der Anker bleibt derselbe Ortstag wie die Faelligkeit, auch kurz vor Mitternacht (#2374)', () => {
  // 23:30 in Berlin ist in UTC noch derselbe Tag, 00:30 in Tokio aber der Vortag:
  // ein BYDAY auf UTC-Ziffern kippte genau hier.
  const f = icsFieldsForTask({ ...ZONED_DAILY, due_time: '00:30', recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO' }, false, 'Asia/Tokyo');
  assert.deepStrictEqual(f.DTSTART, { value: '20261102T000000', params: ';TZID=Asia/Tokyo' });
  assert.deepStrictEqual(f.DUE, { value: '20261102T003000', params: ';TZID=Asia/Tokyo' });
});

test('Zur TZID gehoert genau ein VTIMEZONE, vor dem VTODO und aus dem Jahr der Aufgabe (#2374)', async () => {
  const accountId = reset();
  const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=DAILY', { due_date: '2026-11-02', due_time: '07:00' });
  const created = buildTodoICS(db, 'tasks', task, uid);
  assert.strictEqual(created.match(/^BEGIN:VTIMEZONE/gm)?.length, 1, 'RFC 5545 §3.2.19: TZID braucht seinen Block');
  assert.match(created, /^TZID:Europe\/Berlin\r$/m);
  assert.ok(created.indexOf('BEGIN:VTIMEZONE') < created.indexOf('BEGIN:VTODO'));
  assert.match(created, /^BEGIN:DAYLIGHT\r$/m, 'ein 2026er Block kennt die Sommerzeit');

  // Der naechste Push findet den Block vor und legt keinen zweiten daneben.
  db.prepare("UPDATE tasks SET title = 'Vitamin', outbound_dirty = 1 WHERE id = ?").run(task.id);
  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf(uid, created));
  const data = client.calls.updated[0].data;
  assert.strictEqual(data.match(/^BEGIN:VTIMEZONE/gm)?.length, 1);
  assert.strictEqual(todoLines(data, 'DUE').length, 1);
  assert.strictEqual(todoLines(data, 'DTSTART').length, 1);
});

test('Eine Serie ohne Uhrzeit ankert auf DUE, ohne DTSTART und ohne Zone (#2374)', async () => {
  // Ein Datum hat keine Zone. Ein DTSTART davor waere der Vortag: gegen ein BYDAY
  // falsch, und RFC 5545 §3.8.5.3 laesst die Serie dann undefiniert.
  const f = icsFieldsForTask({ ...ZONED_DAILY, due_time: null, recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO' }, false, 'Europe/Berlin');
  assert.deepStrictEqual(f.DUE, { value: '20261102', params: ';VALUE=DATE' });
  assert.strictEqual(f.DTSTART, null, 'null nimmt ein DTSTART = DUE aus der Zeit vor #2374 wieder weg');

  const accountId = reset();
  const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=WEEKLY;BYDAY=MO', { due_date: '2026-11-02' });
  const created = buildTodoICS(db, 'tasks', task, uid);
  assert.deepStrictEqual(todoLines(created, 'DTSTART'), []);
  assert.ok(!created.includes('BEGIN:VTIMEZONE'));

  // Ein schon hinausgegangenes Objekt verliert das ungueltige DTSTART beim Push.
  const legacy = serverTodo({ uid, alarm: null, extra: ['DUE;VALUE=DATE:20261102', 'DTSTART;VALUE=DATE:20261102', 'RRULE:FREQ=WEEKLY;BYDAY=MO'] });
  db.prepare('UPDATE tasks SET outbound_dirty = 1 WHERE id = ?').run(task.id);
  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf(uid, legacy));
  assert.deepStrictEqual(todoLines(client.calls.updated[0].data, 'DTSTART'), []);
});

test('Faellig um Mitternacht: kein DTSTART, das nicht vor DUE laege (#2374)', () => {
  // 00:00 des Tages ist hier DUE selbst, und ein Beginn am Vortag stuende neben
  // BYDAY auf dem falschen Wochentag. Es bleibt der Anker auf DUE, wie beim Datum.
  const f = icsFieldsForTask({ ...ZONED_DAILY, due_time: '00:00' }, false, 'Europe/Berlin');
  assert.deepStrictEqual(f.DUE, { value: '20261102T000000', params: ';TZID=Europe/Berlin' });
  assert.strictEqual(f.DTSTART, null);
  const utc = icsFieldsForTask({ ...ZONED_DAILY, due_time: '00:00' }, false, 'UTC');
  assert.deepStrictEqual(utc.DUE, { value: '20261102T000000Z', params: '' });
  assert.strictEqual(utc.DTSTART, null);
});

test('Eine UTC-Zone oder eine ungesetzte Haushaltszone bleibt eindeutig (#1967, #2374)', () => {
  // UTC hat keine Umstellung, und ein VTIMEZONE ueber 'Etc/UTC' fuehrt nicht jeder
  // Client (`anchorZone`, #938): Z-Werte, aber DTSTART weiterhin vor DUE.
  for (const zone of ['UTC', 'Etc/UTC', 'GMT']) {
    const f = icsFieldsForTask(ZONED_DAILY, false, zone);
    assert.deepStrictEqual(f.DUE, { value: '20261102T070000Z', params: '' }, zone);
    assert.deepStrictEqual(f.DTSTART, { value: '20261102T000000Z', params: '' }, zone);
  }
  // Ohne gewaehlte Zone gilt derselbe Rueckfall, mit dem `due_time` gelesen wird
  // (`householdTimeZone`: TZ der Suite). Eine eigene Annahme gaebe es hier nicht.
  const accountId = reset();
  db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
  const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=DAILY', { due_date: '2026-11-02', due_time: '07:00' });
  assert.deepStrictEqual(todoLines(buildTodoICS(db, 'tasks', task, uid), 'DUE'), ['DUE;TZID=Europe/Berlin:20261102T070000']);
});

test('Ohne Serie bleibt DUE ein UTC-Zeitpunkt, ohne Zone im Objekt (#2374)', async () => {
  const single = icsFieldsForTask({ ...ZONED_DAILY, is_recurring: 0, recurrence_rule: null }, false, 'Europe/Berlin');
  assert.deepStrictEqual(single.DUE, { value: '20261102T060000Z', params: '' });
  assert.strictEqual(single.DTSTART, null);

  // Abgehakt: Regel und Anker gehen weg, die Fortsetzung ist ein eigenes VTODO.
  const done = icsFieldsForTask({ ...ZONED_DAILY, status: 'done' }, false, 'Europe/Berlin');
  assert.deepStrictEqual(done.DUE, { value: '20261102T060000Z', params: '' });
  assert.strictEqual(done.DTSTART, null);

  const accountId = reset();
  const task = insertTask({ accountId, uid: null, due_date: '2026-11-02', due_time: '07:00' });
  const ics = buildTodoICS(db, 'tasks', task, todoUidFor(db, 'tasks', task.id));
  assert.ok(!ics.includes('BEGIN:VTIMEZONE'));
});

test('Ein zonierter Anker kommt unveraendert zurueck, ohne dass die Aufgabe als geaendert gilt (#2374)', () => {
  const accountId = reset();
  // Winter, Sommer und die doppelte Stunde der Umstellung: die Wanduhr bleibt.
  for (const [dueDate, dueTime] of [['2026-11-02', '07:00'], ['2026-07-15', '23:30'], ['2026-10-25', '02:30']]) {
    db.prepare('DELETE FROM tasks').run();
    const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=WEEKLY', { due_date: dueDate, due_time: dueTime });
    const [todo] = parseVTODO(buildTodoICS(db, 'tasks', task, uid));

    assert.deepStrictEqual(splitDue(todo.due), { date: dueDate, time: dueTime });
    upsertTask(db, todo, accountId, task.created_by, OBJ_URL);

    const after = reloadTask(task.id);
    assert.strictEqual(after.due_date, dueDate);
    assert.strictEqual(after.due_time, dueTime);
    assert.strictEqual(after.is_recurring, 1, 'der Inbound liest keine Regel und nimmt auch keine weg');
    assert.strictEqual(after.outbound_dirty, 0, 'ein Rueckweg ist keine Bearbeitung');
  }
});

test('Eine TZID ausserhalb der Haushaltszone wird als Zeitpunkt gelesen, nicht als Ziffern (#2374)', () => {
  // Der Fall nach einem Wechsel der Haushaltszone: das Objekt traegt noch die alte
  // Zone. Dieselbe Aufgabe, also derselbe Zeitpunkt auf der Uhr von jetzt.
  const old = serverTodo({ extra: ['DUE;TZID=America/New_York:20261102T070000'] });
  assert.deepStrictEqual(splitDue(parseVTODO(old)[0].due, 'Europe/Berlin'), { date: '2026-11-02', time: '13:00' });
});

test('An einem fremden Objekt tritt der zonierte Anker an die Stelle des alten (#2374)', async () => {
  const accountId = reset();
  const task = insertTask({ accountId, title: 'Blumen giessen', due_date: '2026-11-02', due_time: '07:00' });
  db.prepare("UPDATE tasks SET is_recurring = 1, recurrence_rule = 'FREQ=WEEKLY', outbound_dirty = 1 WHERE id = ?").run(task.id);
  const foreign = serverTodo({ alarm: 'TRIGGER;RELATED=END:-PT15M', extra: ['DTSTART:20261101T060000Z', 'DUE:20261102T060000Z'] });
  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf('todo-1@test', foreign));
  const data = client.calls.updated[0].data;
  assert.deepStrictEqual(todoLines(data, 'DTSTART'), ['DTSTART;TZID=Europe/Berlin:20261102T000000']);
  assert.deepStrictEqual(todoLines(data, 'DUE'), ['DUE;TZID=Europe/Berlin:20261102T070000']);
  assert.match(data, /X-APPLE-SORT-ORDER:12/, 'alles Fremde bleibt stehen');
  assert.match(data, /BEGIN:VALARM/);
});

// Review auf #2420: am Anker haengen Daten anderer Clients. Ein START-relativer
// Alarm rechnet von DTSTART, EXDATE und RECURRENCE-ID nennen Vorkommen ueber den
// Zeitwert. Rueckte eine unbeteiligte Bearbeitung DTSTART auf Mitternacht, fiele
// der Alarm auf den Vorabend und ein gestrichenes Vorkommen kaeme zurueck. Solche
// Objekte behalten ihren Anker, solange die Faelligkeit gleich bleibt.

const OLD_ANCHOR = ['DTSTART:20261102T060000Z', 'DUE:20261102T060000Z', 'RRULE:FREQ=DAILY'];

/** Patcht `server` nach einer unbeteiligten Bearbeitung; liefert das PUT-Objekt. */
async function pushAfterEdit(accountId, task, uid, server, change = "title = 'Neu'") {
  db.prepare(`UPDATE tasks SET ${change}, outbound_dirty = 1 WHERE id = ?`).run(task.id);
  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf(uid, server));
  return client.calls.updated[0].data;
}

test('Ein START-relativer Alarm haelt den Anker fest (Review auf #2420)', async () => {
  for (const alarm of ['TRIGGER:-PT15M', 'TRIGGER;RELATED=START:-PT15M']) {
    const accountId = reset();
    const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=DAILY', { due_date: '2026-11-02', due_time: '07:00' });
    const data = await pushAfterEdit(accountId, task, uid, serverTodo({ uid, alarm, extra: OLD_ANCHOR }));
    assert.ok(data.includes('SUMMARY:Neu'), 'die Bearbeitung geht trotzdem hinaus');
    assert.deepStrictEqual(todoLines(data, 'DTSTART'), ['DTSTART:20261102T060000Z'], alarm);
    assert.deepStrictEqual(todoLines(data, 'DUE'), ['DUE:20261102T060000Z'], alarm);
  }
});

test('EXDATE und Ueberschreibungen eines anderen Clients halten den Anker fest (Review auf #2420)', async () => {
  const accountId = reset();
  const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=DAILY', { due_date: '2026-11-02', due_time: '07:00' });

  let data = await pushAfterEdit(accountId, task, uid,
    serverTodo({ uid, alarm: null, extra: [...OLD_ANCHOR, 'EXDATE:20261103T060000Z'] }));
  assert.deepStrictEqual(todoLines(data, 'DTSTART'), ['DTSTART:20261102T060000Z']);

  const override = ['BEGIN:VTODO', `UID:${uid}`, 'DTSTAMP:20261001T000000Z', 'RECURRENCE-ID:20261104T060000Z',
    'DTSTART:20261104T090000Z', 'DUE:20261104T090000Z', 'SUMMARY:Einmal spaeter', 'END:VTODO'];
  data = await pushAfterEdit(accountId, task, uid, serverTodo({ uid, alarm: null, extra: OLD_ANCHOR, after: override }));
  assert.deepStrictEqual(todoLines(data, 'DTSTART'), ['DTSTART:20261102T060000Z']);
  assert.ok(data.includes('RECURRENCE-ID:20261104T060000Z'));
});

test('RDATE eines anderen Clients haelt den Anker fest (Review auf #2420)', async () => {
  // Ein Zusatztermin erbt die Dauer DTSTART bis DUE. Mit dem Anker auf 00:00 wuerde
  // aus einem Termin um 07:00 einer um 14:00.
  const accountId = reset();
  const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=DAILY', { due_date: '2026-11-02', due_time: '07:00' });

  const data = await pushAfterEdit(accountId, task, uid,
    serverTodo({ uid, alarm: null, extra: [...OLD_ANCHOR, 'RDATE:20261104T060000Z'] }));
  assert.deepStrictEqual(todoLines(data, 'DTSTART'), ['DTSTART:20261102T060000Z']);
  assert.ok(data.includes('RDATE:20261104T060000Z'));
});

test('Ein START-Alarm verliert sein DTSTART nicht, an Datum und 00:00 (RFC 5545 §3.8.6.3)', async () => {
  // Der Alarm verlangt DTSTART. Ohne Bindung fiele es hier weg (`seriesAnchor`).
  const accountId = reset();
  const dated = insertOwnRecurringTask(accountId, 'FREQ=WEEKLY', { due_date: '2026-11-02' });
  let data = await pushAfterEdit(accountId, dated.task, dated.uid, serverTodo({
    uid: dated.uid, extra: ['DTSTART;VALUE=DATE:20261102', 'DUE;VALUE=DATE:20261102', 'RRULE:FREQ=WEEKLY'],
  }));
  assert.deepStrictEqual(todoLines(data, 'DTSTART'), ['DTSTART;VALUE=DATE:20261102']);

  const midnight = insertOwnRecurringTask(reset(), 'FREQ=WEEKLY', { due_date: '2026-11-02', due_time: '00:00' });
  const accountOfMidnight = reloadTask(midnight.task.id).external_account_id;
  data = await pushAfterEdit(accountOfMidnight, midnight.task, midnight.uid, serverTodo({
    uid: midnight.uid, extra: ['DTSTART:20261101T230000Z', 'DUE:20261101T230000Z', 'RRULE:FREQ=WEEKLY'],
  }));
  assert.deepStrictEqual(todoLines(data, 'DTSTART'), ['DTSTART:20261101T230000Z']);
});

test('Was nicht am Beginn haengt, haelt den Anker nicht fest (Review auf #2420)', async () => {
  // RELATED=END rechnet von DUE, eine feste Zeit von gar nichts.
  for (const alarm of ['TRIGGER;RELATED=END:-PT15M', 'TRIGGER;VALUE=DATE-TIME:20261102T050000Z', null]) {
    const accountId = reset();
    const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=DAILY', { due_date: '2026-11-02', due_time: '07:00' });
    const data = await pushAfterEdit(accountId, task, uid, serverTodo({ uid, alarm, extra: OLD_ANCHOR }));
    assert.deepStrictEqual(todoLines(data, 'DTSTART'), ['DTSTART;TZID=Europe/Berlin:20261102T000000'], String(alarm));
  }
});

test('Ein gehaltener Anker bleibt in seiner Form, auch ein schon zonierter (Review auf #2420)', async () => {
  const accountId = reset();
  const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=DAILY', { due_date: '2026-11-02', due_time: '07:00' });
  const server = serverTodo({
    uid,
    extra: ['DTSTART;TZID=Europe/Berlin:20261102T000000', 'DUE;TZID=Europe/Berlin:20261102T070000', 'RRULE:FREQ=DAILY'],
  });
  const data = await pushAfterEdit(accountId, task, uid, server);
  assert.deepStrictEqual(todoLines(data, 'DUE'), ['DUE;TZID=Europe/Berlin:20261102T070000'], 'DUE kippt nicht zurueck nach UTC');
  assert.deepStrictEqual(todoLines(data, 'DTSTART'), ['DTSTART;TZID=Europe/Berlin:20261102T000000']);

  // Die Regel selbst darf sich trotzdem aendern.
  const ruled = await pushAfterEdit(accountId, task, uid, server, "recurrence_rule = 'FREQ=WEEKLY'");
  assert.deepStrictEqual(todoLines(ruled, 'RRULE'), ['RRULE:FREQ=WEEKLY']);
  assert.deepStrictEqual(todoLines(ruled, 'DUE'), ['DUE;TZID=Europe/Berlin:20261102T070000']);
});

test('Gleiche Faelligkeit heisst derselbe Zeitpunkt, in jeder Schreibweise der DUE-Zeile (Review auf #2420)', async () => {
  // 07:00 Berlin: als Instant, in fremder Zone und floating. Eine andere Uhrzeit
  // am selben Tag ist dagegen eine verschobene Faelligkeit.
  const held = [
    ['DUE;TZID=America/New_York:20261102T010000', 'DTSTART;TZID=America/New_York:20261102T010000'],
    ['DUE:20261102T070000', 'DTSTART:20261102T070000'],
  ];
  for (const [due, start] of held) {
    const accountId = reset();
    const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=DAILY', { due_date: '2026-11-02', due_time: '07:00' });
    const data = await pushAfterEdit(accountId, task, uid, serverTodo({ uid, extra: [start, due, 'RRULE:FREQ=DAILY'] }));
    assert.deepStrictEqual(todoLines(data, 'DUE'), [due]);
    assert.deepStrictEqual(todoLines(data, 'DTSTART'), [start]);
  }
  const accountId = reset();
  const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=DAILY', { due_date: '2026-11-02', due_time: '08:00' });
  const data = await pushAfterEdit(accountId, task, uid, serverTodo({ uid, extra: OLD_ANCHOR }));
  assert.deepStrictEqual(todoLines(data, 'DUE'), ['DUE;TZID=Europe/Berlin:20261102T080000']);
});

test('Eine verschobene Faelligkeit nimmt den Anker auch an solchen Objekten mit (Review auf #2420)', async () => {
  // Bewusste Grenze: ohne das stuende DUE vor DTSTART, und das weisen strenge
  // Server ab. Alarm und Ausnahmen werden nicht umgerechnet.
  const accountId = reset();
  const { task, uid } = insertOwnRecurringTask(accountId, 'FREQ=DAILY', { due_date: '2026-11-02', due_time: '07:00' });
  const data = await pushAfterEdit(accountId, task, uid,
    serverTodo({ uid, extra: [...OLD_ANCHOR, 'EXDATE:20261103T060000Z'] }), "due_date = '2026-10-26'");
  assert.deepStrictEqual(todoLines(data, 'DTSTART'), ['DTSTART;TZID=Europe/Berlin:20261026T000000']);
  assert.deepStrictEqual(todoLines(data, 'DUE'), ['DUE;TZID=Europe/Berlin:20261026T070000']);
  assert.ok(data.includes('TRIGGER:-PT15M') && data.includes('EXDATE:20261103T060000Z'), 'Fremdes bleibt Wort fuer Wort');
});

// ── Fremde Serie (#2506, #2515) ─────────────────────────────────────────────────
// Eine in iOS Erinnerungen oder Tasks.org angelegte Serie kam als Einmal-Aufgabe
// an. Hakte Yuvomi sie ab, ging STATUS:COMPLETED auf den Master mit der RRULE,
// und die besitzende App beendete die ganze Serie. Der Inbound merkt sich die
// fremde Regel (`external_rrule`), und der Push schickt auf einen solchen Master
// nie COMPLETED - auch dann nicht, wenn ein Weg an den Routen vorbei abhakt.

const FOREIGN_SERIES = ['DUE;VALUE=DATE:20261102', 'RRULE:FREQ=WEEKLY;BYMONTHDAY=15;WKST=SU'];

test('Der Inbound merkt sich die RRULE einer fremden Serie woertlich (#2506)', () => {
  const accountId = reset();
  const [todo] = parseVTODO(serverTodo({ extra: FOREIGN_SERIES }));
  assert.strictEqual(todo.rrule, 'FREQ=WEEKLY;BYMONTHDAY=15;WKST=SU');

  const id = upsertTask(db, todo, accountId, 1, OBJ_URL);
  assert.strictEqual(reloadTask(id).external_rrule, 'FREQ=WEEKLY;BYMONTHDAY=15;WKST=SU');
  assert.strictEqual(reloadTask(id).is_recurring, 0, 'PR 1 importiert keine Regel, er sperrt nur');

  // Nimmt die andere App die Wiederholung weg, ist die Aufgabe wieder eine einfache.
  upsertTask(db, parseVTODO(serverTodo({ extra: ['DUE;VALUE=DATE:20261102'] }))[0], accountId, 1, OBJ_URL);
  assert.strictEqual(reloadTask(id).external_rrule, null);
});

test('Eine Ueberschreibung mit RECURRENCE-ID nimmt dem Master seine Regel nicht (#2506)', () => {
  // Thunderbird schreibt Ausnahmen als zweiten VTODO-Block mit derselben UID und
  // ohne RRULE. Der Parser liefert beide; der letzte gewinnt im Upsert.
  const accountId = reset();
  const override = ['BEGIN:VTODO', 'UID:todo-1@test', 'DTSTAMP:20261001T000000Z',
    'RECURRENCE-ID;VALUE=DATE:20261109', 'DUE;VALUE=DATE:20261110', 'SUMMARY:Milch kaufen', 'END:VTODO'];
  const todos = parseVTODO(serverTodo({ extra: FOREIGN_SERIES, after: override }));
  assert.strictEqual(todos.length, 2, 'Vorbedingung: beide Bloecke kommen an');
  let id;
  for (const todo of todos) id = upsertTask(db, todo, accountId, 1, OBJ_URL);
  assert.strictEqual(reloadTask(id).external_rrule, 'FREQ=WEEKLY;BYMONTHDAY=15;WKST=SU');
});

test('Eine Regel, die Yuvomi selbst geschrieben hat, ist keine fremde (#2506)', () => {
  // X-YUVOMI-RRULE markiert die Regel, die Yuvomi an ein fremdes Objekt
  // geschrieben hat (#2350). Sie gehoert der Serie in Yuvomi.
  const accountId = reset();
  const task = insertTask({ accountId, due_date: '2026-11-02' });
  db.prepare("UPDATE tasks SET is_recurring = 1, recurrence_rule = 'FREQ=WEEKLY' WHERE id = ?").run(task.id);
  const marked = serverTodo({ extra: ['DUE;VALUE=DATE:20261102', 'RRULE:FREQ=WEEKLY', 'X-YUVOMI-RRULE:FREQ=WEEKLY'] });
  upsertTask(db, parseVTODO(marked)[0], accountId, 1, OBJ_URL);
  assert.strictEqual(reloadTask(task.id).external_rrule, null);

  // Hat die andere App die Regel danach geaendert, gehoert sie ihr.
  const changed = serverTodo({ extra: ['DUE;VALUE=DATE:20261102', 'RRULE:FREQ=DAILY', 'X-YUVOMI-RRULE:FREQ=WEEKLY'] });
  upsertTask(db, parseVTODO(changed)[0], accountId, 1, OBJ_URL);
  assert.strictEqual(reloadTask(task.id).external_rrule, 'FREQ=DAILY');

  // Ein von Yuvomi angelegtes Objekt fuehrt Yuvomi ganz.
  const own = insertOwnRecurringTask(accountId, 'FREQ=WEEKLY', { due_date: '2026-11-02' });
  const ownIcs = serverTodo({ uid: own.uid, extra: ['DUE;VALUE=DATE:20261102', 'RRULE:FREQ=WEEKLY'] });
  upsertTask(db, parseVTODO(ownIcs)[0], accountId, 1, OBJ_URL);
  assert.strictEqual(reloadTask(own.task.id).external_rrule, null);
});

test('Der Push schickt nie COMPLETED auf den Master einer fremden Serie (#2506)', async () => {
  const accountId = reset();
  const task = insertTask({ accountId, due_date: '2026-11-02' });
  // Ein Weg an den Routen vorbei: die Zeile steht erledigt und wartet auf den Push.
  db.prepare("UPDATE tasks SET status = 'done', outbound_dirty = 1 WHERE id = ?").run(task.id);
  const client = fakeClient();
  await processPendingUpdates(db, client, accountId, 'tasks', indexOf('todo-1@test', serverTodo({ extra: FOREIGN_SERIES })));
  const data = client.calls.updated[0]?.data ?? '';
  assert.deepStrictEqual(todoLines(data, 'STATUS'), ['STATUS:NEEDS-ACTION'], 'die Serie bleibt offen');
  assert.deepStrictEqual(todoLines(data, 'COMPLETED'), []);
  assert.deepStrictEqual(todoLines(data, 'RRULE'), ['RRULE:FREQ=WEEKLY;BYMONTHDAY=15;WKST=SU']);

  // Ohne fremde Regel geht das Abhaken wie immer hinaus.
  const plain = reset();
  const single = insertTask({ accountId: plain });
  db.prepare("UPDATE tasks SET status = 'done', outbound_dirty = 1 WHERE id = ?").run(single.id);
  const second = fakeClient();
  await processPendingUpdates(db, second, plain, 'tasks', indexOf('todo-1@test', serverTodo()));
  assert.deepStrictEqual(todoLines(second.calls.updated[0].data, 'STATUS'), ['STATUS:COMPLETED']);
});
