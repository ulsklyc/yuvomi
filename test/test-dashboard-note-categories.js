process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { dashboardPaths } from '../server/openapi/paths/dashboard.js';

test('OpenAPI documents the repeatable AND note-category filter', () => {
  const parameter = dashboardPaths()['/api/v1/dashboard'].get.parameters.find((item) => item.name === 'notes_category');
  assert.ok(parameter);
  assert.equal(parameter.in, 'query');
  // Das Schema dokumentiert Form und Grenze; geprueft wird `x-accepts`, Text
  // ohne Muster und ohne Hoechstzahl, denn ein fremder Wert faellt weg
  // (#2810 Gruppe 10 Entscheidung 9, #3035).
  assert.deepEqual(parameter.schema, { type: 'array', items: { type: 'integer', minimum: 1 }, maxItems: 50 });
  assert.deepEqual(parameter['x-accepts'], { type: 'array', items: { type: 'string' } });
  assert.match(parameter.description, /positive category IDs, deduplicated and capped at 50/);
  assert.match(parameter.description, /AND/);
});

const dbmod = await import('../server/db.js');
const { createCalendarApp } = await import('./calendar-app.js');
const { listVisibleCategories } = await import('../server/services/note-categories.js');
const db = dbmod.get();

const userId = Number(db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('notes-dashboard', 'Notes Dashboard', 'x', 'member')
`).run().lastInsertRowid);
const otherId = Number(db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('notes-dashboard-other', 'Other', 'x', 'member')
`).run().lastInsertRowid);
const addCategory = db.prepare('INSERT INTO note_categories (name, name_key, scope, owner_user_id, created_by) VALUES (?, ?, ?, ?, ?)');
const home = Number(addCategory.run('Home', 'home', 'household', null, userId).lastInsertRowid);
const school = Number(addCategory.run('School', 'school', 'personal', userId, userId).lastInsertRowid);
const hidden = Number(addCategory.run('Hidden', 'hidden', 'personal', otherId, otherId).lastInsertRowid);
const addNote = db.prepare("INSERT INTO notes (content, pinned, created_by, updated_at) VALUES (?, 1, ?, ?)");
for (let index = 0; index < 6; index++) {
  addNote.run(`Newer non-match ${index}`, userId, `2026-08-${String(index + 10).padStart(2, '0')}T12:00:00Z`);
}
const both = Number(addNote.run('Both', userId, '2020-01-01T00:00:00Z').lastInsertRowid);
const onlyHome = Number(addNote.run('Only home', userId, '2020-01-02T00:00:00Z').lastInsertRowid);
const invisible = Number(addNote.run('Invisible personal', userId, '2020-01-03T00:00:00Z').lastInsertRowid);
const assign = db.prepare('INSERT INTO note_category_assignments (note_id, category_id, assigned_by) VALUES (?, ?, ?)');
assign.run(both, home, userId);
assign.run(both, school, userId);
assign.run(onlyHome, home, userId);
assign.run(invisible, hidden, otherId);

// createCalendarApp (test/calendar-app.js): echter Praefix, defaultEmptyBody und
// der zentrale Fehlerhandler, wie validateRequest() sie braucht (#2810).
const app = await createCalendarApp({
  mount: ['dashboard'],
  auth: (req, _res, next) => {
    req.authUserId = userId;
    req.authRole = 'member';
    req.session = { userId, role: 'member' };
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((resolve) => server.on('listening', () => resolve(`http://127.0.0.1:${server.address().port}/api/v1/dashboard`)));

test('dashboard note category filters are AND and run before the row limit', async () => {
  const response = await fetch(`${baseUrl}/?notes_category=${home}&notes_category=${school}`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.pinnedNotes.map((note) => note.content), ['Both']);
  assert.deepEqual(body.pinnedNotes[0].categories.map((category) => category.name), ['Home', 'School']);
  assert.equal(body.pinnedNotesCount, 1);
});

test('another user personal category id cannot reveal matching notes', async () => {
  const response = await fetch(`${baseUrl}/?notes_category=${hidden}`);
  const body = await response.json();
  assert.deepEqual(body.pinnedNotes, []);
  assert.equal(body.pinnedNotesCount, 0);
  assert.equal(body.notesTotal, 0, 'auch die Gesamtzahl der Kachel verraet nichts');
});

test('notesTotal counts the set the preview draws from, behind the same filter', async () => {
  // Die Kachel-Badge nennt diese Zahl (Critique 2026-09-23): ohne Filter alle
  // neun Notizen, nicht die fuenf der Vorschau; mit Filter nur die Treffer.
  const all = await (await fetch(`${baseUrl}/`)).json();
  assert.equal(all.pinnedNotes.length, 5, 'Vorbedingung: die Vorschau ist geschnitten');
  assert.equal(all.notesTotal, 9);
  const homeOnly = await (await fetch(`${baseUrl}/?notes_category=${home}`)).json();
  assert.equal(homeOnly.notesTotal, 2);
});

// #2601: die Sichtbarkeitsregel steht jetzt an einer Stelle
// (categoryVisibleWhere() in note-categories.js); dieser Test haelt fest,
// dass das Dashboard-Filter kein eigenes, abweichendes Set akzeptiert -
// genau die beiden Haushalts-/eigene Kategorien, nicht die fremde.
test('die Kategorien, die der Dashboard-Filter annimmt, sind genau die, die listVisibleCategories() nennt', async () => {
  const visible = new Set(listVisibleCategories(db, userId).map((category) => category.id));
  assert.deepEqual(visible, new Set([home, school]), 'Vorbedingung: home und school sichtbar, hidden nicht');

  for (const id of [home, school]) {
    const body = await (await fetch(`${baseUrl}/?notes_category=${id}`)).json();
    assert.notEqual(body.notesTotal, 0, `${id} ist sichtbar und muss etwas finden`);
  }
  const hiddenBody = await (await fetch(`${baseUrl}/?notes_category=${hidden}`)).json();
  assert.equal(hiddenBody.notesTotal, 0, 'hidden ist nicht sichtbar und darf nichts finden');
});

test.after(() => server.close());
