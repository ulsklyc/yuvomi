/**
 * Test: ausgehender Google-Sync für Löschungen, Änderungen und Umzüge (#593)
 * Zweck: Der Outbound-Zweig kannte nur `events.insert` für neue lokale Termine.
 *        Wer einen bereits gespiegelten Termin in Yuvomi löschte, bearbeitete oder
 *        in einen anderen Kalender legte, änderte damit nichts mehr in Google (die
 *        Inbound-Richtung funktionierte). Diese Suite deckt alle nachgerüsteten
 *        Richtungen ab:
 *          - Löschen: Tombstone-Anlage (queueEventDeletion) inkl. aller Ausschlüsse,
 *            Abarbeitung (processPendingDeletions) inkl. 404/410, Retry, Aufgabe,
 *            disconnect()-Aufräumen
 *          - Ändern:  Vormerkung (markEventOutbound) nur für gespiegelte Felder,
 *            Push (processPendingUpdates) inkl. Zielkalender-Zeitzone, fehlender
 *            Schreibrechte, 404/410, Retry, Aufgabe
 *          - Umziehen: events.move vor dem Patch, Schreibrecht auf beiden Kalendern,
 *            Nachziehen der lokalen Zuordnung, kein Umzug aus Bestandsdaten
 *          - Inbound darf weder einen gelöschten Termin wiederbeleben noch eine
 *            noch nicht gepushte lokale Änderung überschreiben, und ein cancelled
 *            aus Kalender A darf keine Zeile treffen, die inzwischen zu B gehört
 *          - Serien: Google liefert seit der Umstellung auf singleEvents:false
 *            einen Master mit Wiederholungsregel; Abweichungen werden zu eigenen
 *            Terminen mit EXDATE, und der Altbestand aus der Zeit der
 *            Einzelvorkommen geht beim ersten vollen Abgleich in seiner Serie auf
 *          - DELETE /:id und PUT /:id über den echten Router
 *
 *        Netz-frei: der Google-Client wird als Fake injiziert; GOOGLE_CLIENT_ID &
 *        Co. bleiben ungesetzt, damit der Sofortversuch der Routen beim Client-Bau
 *        abbricht statt zu funken.
 * Ausführen: node --test test/test-google-outbound.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const { __test, disconnect, sync, flushOutbound } = await import('../server/services/google-calendar.js');
const { default: calendarRouter } = await import('../server/routes/calendar.js');
const { createCalendarApp } = await import('./calendar-app.js');
const { writeDefaultAssignees } = await import('../server/services/default-assignees.js');
const { localToUTCOccurrence, shiftDateKey, todayKey, utcToWall } = await import('../server/utils/timezone.js');
const { uploadLocalEvents } = await import('../server/services/google-calendar/outbound.js');

db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin','Admin','x','admin')").run();

// ── Fixtures ────────────────────────────────────────────────────────────────────
function connect() {
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_access_token','a')").run();
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_refresh_token','r')").run();
}

function reset() {
  db.prepare('DELETE FROM calendar_pending_deletions').run();
  db.prepare('DELETE FROM calendar_events').run();
  db.prepare('DELETE FROM external_calendars').run();
  db.prepare("DELETE FROM sync_config WHERE key LIKE 'google_%'").run();
  connect();
}

/** Die Kalender, die der Termin-Dialog anbietet: nur ein eingeschalteter wird als neues Ziel angenommen. */
function offer(/** @type {string[]} */ ...calendarIds) {
  db.prepare('DELETE FROM google_calendar_selection').run();
  const add = db.prepare('INSERT INTO google_calendar_selection (calendar_id, name, enabled) VALUES (?, ?, 1)');
  for (const id of calendarIds) add.run(id, id);
}

let seq = 0;
/**
 * Legt ein aus Google stammendes (bzw. dorthin gespiegeltes) Event an.
 * @param {Record<string, any>} [options]
 */
function insertGoogleEvent({ calRefId = null, googleId = `gev-${++seq}`, target = null, ...fields } = {}) {
  const f = {
    title: 'Termin', start_datetime: '2035-03-10T09:00', end_datetime: '2035-03-10T10:00',
    all_day: 0, description: null, location: null, color: '#4285F4', recurrence_rule: null,
    ...fields,
  };
  const r = db.prepare(`
    INSERT INTO calendar_events
      (title, description, start_datetime, end_datetime, all_day, location, color,
       recurrence_rule, external_calendar_id, external_source,
       calendar_ref_id, target_google_calendar_id, created_by)
    VALUES (@title, @description, @start_datetime, @end_datetime, @all_day, @location, @color,
       @recurrence_rule, @googleId, 'google', @calRefId, @target, 1)
  `).run({ ...f, googleId, calRefId, target });
  return db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(r.lastInsertRowid);
}

function reload(id) {
  return db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
}

function tombstones() {
  return db.prepare('SELECT * FROM calendar_pending_deletions ORDER BY id').all();
}

/**
 * Google-Client-Attrappe: zeichnet Aufrufe auf, wirft optional.
 * onDelete/onPatch/onMove bestimmen das Verhalten je Endpunkt, calendars die
 * Antwort von calendarList.get (fehlender Eintrag = 404, also unzugänglich).
 */
function fakeCalendar({ onDelete, onPatch, onMove, calendars } = {}) {
  const deletes = [];
  const patches = [];
  const moves = [];
  const metaCalls = [];
  return {
    deletes,
    patches,
    moves,
    metaCalls,
    events: {
      delete: async (params) => { deletes.push(params); return onDelete?.(params); },
      patch:  async (params) => { patches.push(params); return onPatch?.(params); },
      move:   async (params) => {
        moves.push(params);
        // Google liefert das verschobene Event zurück; die ID bleibt in der Regel
        // gleich, wird hier aber trotzdem aus der Antwort übernommen.
        return onMove ? onMove(params) : { data: { id: params.eventId } };
      },
    },
    calendarList: {
      get: async ({ calendarId }) => {
        metaCalls.push(calendarId);
        const data = (calendars || {})[calendarId];
        if (!data) throw apiError(404);
        return { data };
      },
    },
  };
}

/** Standard-Metadaten: schreibbarer Kalender in einer festen Zone. */
function writableCalendars(ids = ['primary'], extra = {}) {
  return Object.fromEntries(ids.map((id) => [id, {
    accessRole: 'owner', timeZone: 'Europe/Berlin', summary: id, backgroundColor: '#4285F4', ...extra,
  }]));
}

/**
 * Ein Fehler in der Form, die googleapis 185 / gaxios 7.3.1 wirft (gemessen an
 * einem lokalen Server, #2136): `code` und `status` tragen den HTTP-Status, die
 * `error.errors[]` der Antwort stehen als `cause.errors` und unter
 * `response.data.error.errors`.
 */
function apiError(code, reason = null) {
  const err = new Error(`HTTP ${code}${reason ? ` ${reason}` : ''}`);
  err.code = code;
  err.status = code;
  if (reason) {
    const errors = [{ domain: 'global', reason, message: reason }];
    err.cause = { code, message: reason, errors };
    err.response = { status: code, config: {}, data: { error: { code, message: reason, errors } } };
  }
  return err;
}

/** Eine Absage, die dem einzelnen Termin gilt und deshalb einen Versuch kostet. */
function entryError() {
  return apiError(403, 'forbiddenForNonOrganizer');
}

// ── Schema ──────────────────────────────────────────────────────────────────────

test('Migration 103 legt calendar_pending_deletions an', () => {
  const cols = db.prepare('PRAGMA table_info(calendar_pending_deletions)').all().map((c) => c.name);
  for (const c of ['source', 'calendar_external_id', 'event_external_id', 'attempts', 'last_error', 'created_at']) {
    assert.ok(cols.includes(c), `Spalte ${c} fehlt`);
  }
});

test('Migration 104 ergänzt die Outbound-Marker auf calendar_events', () => {
  const cols = db.prepare('PRAGMA table_info(calendar_events)').all();
  for (const name of ['outbound_dirty', 'outbound_attempts']) {
    const col = cols.find((c) => c.name === name);
    assert.ok(col, `Spalte ${name} fehlt`);
    assert.equal(col.dflt_value, '0', `${name} muss auf 0 defaulten`);
  }
});

test('Migration 105 ergänzt outbound_move_to als NULL-Spalte', () => {
  const col = db.prepare('PRAGMA table_info(calendar_events)').all().find((c) => c.name === 'outbound_move_to');
  assert.ok(col, 'Spalte outbound_move_to fehlt');
  assert.equal(col.notnull, 0, 'muss NULL erlauben (NULL = kein Umzug vorgemerkt)');
  assert.equal(col.dflt_value, null);
});

// ── queueEventDeletion ──────────────────────────────────────────────────────────

test('merkt ein gespiegeltes Event mit der Kalender-ID aus calendar_ref_id vor', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'fam@group.calendar.google.com', 'Familie', '#34A853');
  const event = insertGoogleEvent({ calRefId, googleId: 'gev-ref' });

  assert.equal(__test.queueEventDeletion(db, event), true);

  const rows = tombstones();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'google');
  assert.equal(rows[0].calendar_external_id, 'fam@group.calendar.google.com');
  assert.equal(rows[0].event_external_id, 'gev-ref');
  assert.equal(rows[0].attempts, 0);
});

test('fällt ohne calendar_ref_id auf target_google_calendar_id zurück', () => {
  reset();
  const event = insertGoogleEvent({ googleId: 'gev-target', target: 'primary' });

  assert.equal(__test.queueEventDeletion(db, event), true);
  assert.equal(tombstones()[0].calendar_external_id, 'primary');
});

test('ohne bekannte Kalender-ID entsteht kein Tombstone', () => {
  reset();
  const event = insertGoogleEvent({ googleId: 'gev-orphan' });

  assert.equal(__test.queueEventDeletion(db, event), false);
  assert.equal(tombstones().length, 0);
});

test('rein lokale Termine lösen keine Google-Löschung aus', () => {
  reset();
  const r = db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, external_source, created_by)
    VALUES ('Lokal', '2035-03-10T09:00', 'local', 1)
  `).run();
  const event = reload(r.lastInsertRowid);

  assert.equal(__test.queueEventDeletion(db, event), false);
  assert.equal(tombstones().length, 0);
});

test('ohne verbundenes Google-Konto entsteht kein Tombstone', () => {
  reset();
  db.prepare("DELETE FROM sync_config WHERE key = 'google_refresh_token'").run();
  const event = insertGoogleEvent({ googleId: 'gev-off', target: 'primary' });

  assert.equal(__test.queueEventDeletion(db, event), false);
  assert.equal(tombstones().length, 0);
});

test('im Nur-Lesen-Modus entsteht kein Tombstone', () => {
  reset();
  __test.setReadonly(db, true);
  const event = insertGoogleEvent({ googleId: 'gev-ro', target: 'primary' });

  assert.equal(__test.queueEventDeletion(db, event), false);
  assert.equal(tombstones().length, 0);
  __test.setReadonly(db, false);
});

test('doppeltes Vormerken bleibt bei einem Tombstone (UNIQUE)', () => {
  reset();
  const event = insertGoogleEvent({ googleId: 'gev-dup', target: 'primary' });

  __test.queueEventDeletion(db, event);
  __test.queueEventDeletion(db, event);

  assert.equal(tombstones().length, 1);
  assert.equal(__test.pendingDeletionCount(db), 1);
});

// ── processPendingDeletions ─────────────────────────────────────────────────────

test('löscht bei Google und entfernt den Tombstone', async () => {
  reset();
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'gev-ok', target: 'primary' }));

  const calendar = fakeCalendar();
  assert.equal(await __test.processPendingDeletions(db, calendar), 1);

  assert.deepEqual(calendar.deletes, [{ calendarId: 'primary', eventId: 'gev-ok' }]);
  assert.equal(tombstones().length, 0);
});

for (const status of [404, 410]) {
  test(`Löschung: ${status} (bei Google bereits weg) zählt als Erfolg`, async () => {
    reset();
    __test.queueEventDeletion(db, insertGoogleEvent({ googleId: `gev-${status}`, target: 'primary' }));

    const calendar = fakeCalendar({ onDelete: () => { throw apiError(status); } });
    assert.equal(await __test.processPendingDeletions(db, calendar), 1);
    assert.equal(tombstones().length, 0);
  });
}

test('zählt einen echten Fehler hoch und lässt den Tombstone liegen', async () => {
  reset();
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'gev-500', target: 'primary' }));

  const calendar = fakeCalendar({ onDelete: () => { throw entryError(); } });
  assert.equal(await __test.processPendingDeletions(db, calendar), 0);

  const rows = tombstones();
  assert.equal(rows.length, 1, 'Tombstone muss für den nächsten Sync liegen bleiben');
  assert.equal(rows[0].attempts, 1);
  assert.match(rows[0].last_error, /403 forbiddenForNonOrganizer/);
});

test('gibt eine Löschung nach MAX_OUTBOUND_ATTEMPTS auf', async () => {
  reset();
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'gev-hopeless', target: 'primary' }));

  const calendar = fakeCalendar({ onDelete: () => { throw apiError(403); } });
  for (let i = 0; i < __test.MAX_OUTBOUND_ATTEMPTS; i++) {
    await __test.processPendingDeletions(db, calendar);
  }

  assert.equal(calendar.deletes.length, __test.MAX_OUTBOUND_ATTEMPTS);
  assert.equal(tombstones().length, 0, 'Tombstone muss nach dem Limit verworfen sein');
});

test('arbeitet mehrere Tombstones über verschiedene Kalender ab', async () => {
  reset();
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'a1', target: 'primary' }));
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'b1', target: 'fam@g' }));

  const calendar = fakeCalendar();
  assert.equal(await __test.processPendingDeletions(db, calendar), 2);
  assert.deepEqual(calendar.deletes.map((c) => c.calendarId), ['primary', 'fam@g']);
  assert.equal(tombstones().length, 0);
});

test('ohne Tombstones wird der Google-Client gar nicht erst angefasst', async () => {
  reset();
  const calendar = fakeCalendar();
  assert.equal(await __test.processPendingDeletions(db, calendar), 0);
  assert.equal(calendar.deletes.length, 0);
});

// ── markEventOutbound ──────────────────────────────────────────────────────────────

test('markiert ein gespiegeltes Event, wenn ein gespiegeltes Feld sich ändert', () => {
  reset();
  const before = insertGoogleEvent({ googleId: 'gev-edit', target: 'primary' });
  db.prepare("UPDATE calendar_events SET title = 'Neuer Titel' WHERE id = ?").run(before.id);

  assert.equal(__test.markEventOutbound(db, before, reload(before.id)), true);
  assert.equal(reload(before.id).outbound_dirty, 1);
  assert.equal(__test.pendingUpdateCount(db), 1);
});

test('jedes gespiegelte Feld löst für sich einen Push aus', () => {
  const changes = {
    title: 'Anders', description: 'Text', location: 'Küche', color: '#FF0000',
    all_day: 1, start_datetime: '2035-04-01T08:00', end_datetime: '2035-04-01T09:00',
    recurrence_rule: 'FREQ=WEEKLY',
  };
  assert.deepEqual(Object.keys(changes).sort(), [...__test.MIRRORED_FIELDS].sort(),
    'Testabdeckung und MIRRORED_FIELDS müssen deckungsgleich bleiben');

  for (const [field, value] of Object.entries(changes)) {
    reset();
    const before = insertGoogleEvent({ googleId: `gev-${field}`, target: 'primary' });
    db.prepare(`UPDATE calendar_events SET ${field} = ? WHERE id = ?`).run(value, before.id);

    assert.equal(__test.markEventOutbound(db, before, reload(before.id)), true, `${field} muss einen Push auslösen`);
  }
});

test('rein lokale Felder (Sichtbarkeit, Icon) lösen keinen Push aus', () => {
  reset();
  const before = insertGoogleEvent({ googleId: 'gev-internal', target: 'primary' });
  db.prepare("UPDATE calendar_events SET visibility = 'private', icon = 'cake' WHERE id = ?").run(before.id);

  assert.equal(__test.markEventOutbound(db, before, reload(before.id)), false);
  assert.equal(reload(before.id).outbound_dirty, 0);
});

test('ein rein lokaler Termin wird nie für Google markiert', () => {
  reset();
  const r = db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, external_source, created_by)
    VALUES ('Lokal', '2035-03-10T09:00', 'local', 1)
  `).run();
  const before = reload(r.lastInsertRowid);
  db.prepare("UPDATE calendar_events SET title = 'Anders' WHERE id = ?").run(before.id);

  assert.equal(__test.markEventOutbound(db, before, reload(before.id)), false);
});

test('ohne Verbindung oder im Nur-Lesen-Modus wird nicht markiert', () => {
  reset();
  const before = insertGoogleEvent({ googleId: 'gev-noconn', target: 'primary' });
  db.prepare("UPDATE calendar_events SET title = 'Anders' WHERE id = ?").run(before.id);

  db.prepare("DELETE FROM sync_config WHERE key = 'google_refresh_token'").run();
  assert.equal(__test.markEventOutbound(db, before, reload(before.id)), false);

  connect();
  __test.setReadonly(db, true);
  assert.equal(__test.markEventOutbound(db, before, reload(before.id)), false);
  __test.setReadonly(db, false);
});

test('erneutes Markieren setzt den Fehlversuchszähler zurück', () => {
  reset();
  const before = insertGoogleEvent({ googleId: 'gev-retry', target: 'primary' });
  db.prepare('UPDATE calendar_events SET outbound_attempts = 3 WHERE id = ?').run(before.id);
  db.prepare("UPDATE calendar_events SET title = 'Anders' WHERE id = ?").run(before.id);

  __test.markEventOutbound(db, before, reload(before.id));
  assert.equal(reload(before.id).outbound_attempts, 0);
});

// ── processPendingUpdates ───────────────────────────────────────────────────────

/** Legt ein gespiegeltes Event an, ändert Felder und markiert es für den Push. */
function seedDirty(fields = {}, googleId = 'gev-push') {
  const before = insertGoogleEvent({ googleId, target: 'primary' });
  const sets = Object.keys(fields).map((f) => `${f} = @${f}`).join(', ');
  if (sets) db.prepare(`UPDATE calendar_events SET ${sets} WHERE id = @id`).run({ ...fields, id: before.id });
  __test.markEventOutbound(db, before, reload(before.id));
  return reload(before.id);
}

test('pusht die lokale Änderung als events.patch in den richtigen Kalender', async () => {
  reset();
  const event = seedDirty({ title: 'Zahnarzt' });

  const calendar = fakeCalendar({ calendars: writableCalendars() });
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 1);

  assert.equal(calendar.patches.length, 1);
  const [patch] = calendar.patches;
  assert.equal(patch.calendarId, 'primary');
  assert.equal(patch.eventId, 'gev-push');
  assert.equal(patch.requestBody.summary, 'Zahnarzt');
  // Zeitzone des Zielkalenders, nicht die des Servers (#572).
  assert.equal(patch.requestBody.start.timeZone, 'Europe/Berlin');
  assert.equal(reload(event.id).outbound_dirty, 0, 'Marker muss nach dem Push weg sein');
});

test('ohne Änderungen wird weder gepatcht noch nach Metadaten gefragt', async () => {
  reset();
  insertGoogleEvent({ googleId: 'gev-clean', target: 'primary' });

  const calendar = fakeCalendar({ calendars: writableCalendars() });
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 0);
  assert.equal(calendar.patches.length, 0);
  assert.equal(calendar.metaCalls.length, 0);
});

test('holt die Kalender-Metadaten je Lauf nur einmal', async () => {
  reset();
  seedDirty({ title: 'A' }, 'gev-m1');
  seedDirty({ title: 'B' }, 'gev-m2');

  const calendar = fakeCalendar({ calendars: writableCalendars() });
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 2);
  assert.deepEqual(calendar.metaCalls, ['primary']);
});

test('überspringt Kalender ohne Schreibrecht, ohne den Marker liegen zu lassen', async () => {
  reset();
  const event = seedDirty({ title: 'Nur lesbar' }, 'gev-reader');

  const calendar = fakeCalendar({ calendars: writableCalendars(['primary'], { accessRole: 'reader' }) });
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 0);

  assert.equal(calendar.patches.length, 0);
  assert.equal(reload(event.id).outbound_dirty, 0, 'ein unschreibbares Ziel darf nicht ewig nachlaufen');
});

test('unzugängliche Kalender-Metadaten gelten als nicht schreibbar', async () => {
  reset();
  const event = seedDirty({ title: 'Weg' }, 'gev-nometa');

  const calendar = fakeCalendar({ calendars: {} }); // calendarList.get wirft 404
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 0);
  assert.equal(calendar.patches.length, 0);
  assert.equal(reload(event.id).outbound_dirty, 0);
});

for (const status of [404, 410]) {
  test(`Änderung: ${status} (Event bei Google gelöscht) verwirft den Marker`, async () => {
    reset();
    const event = seedDirty({ title: 'Weg' }, `gev-u${status}`);

    const calendar = fakeCalendar({
      calendars: writableCalendars(),
      onPatch: () => { throw apiError(status); },
    });
    assert.equal(await __test.processPendingUpdates(db, calendar, {}), 0);
    assert.equal(reload(event.id).outbound_dirty, 0);
  });
}

test('ein echter Fehler zählt hoch und lässt den Marker stehen', async () => {
  reset();
  const event = seedDirty({ title: 'Fehler' }, 'gev-u500');

  const calendar = fakeCalendar({
    calendars: writableCalendars(),
    onPatch: () => { throw entryError(); },
  });
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 0);

  const row = reload(event.id);
  assert.equal(row.outbound_dirty, 1, 'der nächste Sync muss es erneut versuchen');
  assert.equal(row.outbound_attempts, 1);
});

test('pusht den Stand zum Zeitpunkt des Aufrufs, nicht den der Auswahl', async () => {
  reset();
  const event = seedDirty({ title: 'Alt' }, 'gev-race');

  // Eine Bearbeitung, die eintrifft, während der Lauf schon auf Google wartet.
  const calendar = fakeCalendar({ calendars: writableCalendars() });
  const originalGet = calendar.calendarList.get;
  calendar.calendarList.get = async (params) => {
    db.prepare("UPDATE calendar_events SET title = 'Ganz neu' WHERE id = ?").run(event.id);
    return originalGet(params);
  };

  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.patches[0].requestBody.summary, 'Ganz neu');
});

test('gibt einen Push nach MAX_OUTBOUND_ATTEMPTS auf', async () => {
  reset();
  const event = seedDirty({ title: 'Aussichtslos' }, 'gev-udead');

  const calendar = fakeCalendar({
    calendars: writableCalendars(),
    onPatch: () => { throw entryError(); },
  });
  for (let i = 0; i < __test.MAX_OUTBOUND_ATTEMPTS; i++) {
    await __test.processPendingUpdates(db, calendar, {});
  }

  assert.equal(calendar.patches.length, __test.MAX_OUTBOUND_ATTEMPTS);
  assert.equal(reload(event.id).outbound_dirty, 0);
});

// ── Kalenderwechsel (events.move) ───────────────────────────────────────────────

/** Gespiegeltes Event in Kalender `from`, dessen Ziel per PUT auf `to` wechselt. */
function seedMove(from = 'primary', to = 'fam@g', googleId = 'gev-move') {
  const fromRef = __test.upsertExternalCalendar(db, 'google', from, from, '#34A853');
  const before  = insertGoogleEvent({ calRefId: fromRef, googleId, target: from });
  db.prepare('UPDATE calendar_events SET target_google_calendar_id = ? WHERE id = ?').run(to, before.id);
  __test.markEventOutbound(db, before, reload(before.id));
  return { before, fromRef };
}

test('merkt einen gewechselten Zielkalender als Umzug vor', () => {
  reset();
  const { before } = seedMove();

  const row = reload(before.id);
  assert.equal(row.outbound_move_to, 'fam@g');
  assert.equal(row.outbound_dirty, 0, 'ein reiner Zielwechsel ändert kein gespiegeltes Feld');
  assert.equal(__test.pendingUpdateCount(db), 1);
});

test('verschiebt das Event bei Google und zieht die lokale Zuordnung nach', async () => {
  reset();
  const { before } = seedMove();

  const calendar = fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g']) });
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 1);

  assert.deepEqual(calendar.moves, [{
    calendarId: 'primary', eventId: 'gev-move', destination: 'fam@g',
  }]);
  assert.equal(calendar.patches.length, 0, 'ohne Feldänderung kein zusätzlicher Patch');

  const row = reload(before.id);
  assert.equal(row.outbound_move_to, null);
  // Die lokale Zuordnung muss dem Umzug folgen, sonst ginge ein späteres Löschen
  // an den alten Kalender und der Termin bliebe in Google stehen.
  assert.equal(__test.currentGoogleCalendarId(db, row), 'fam@g');
});

test('übernimmt eine vom Umzug zurückgegebene neue Event-ID', async () => {
  reset();
  const { before } = seedMove();

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g']),
    onMove: () => ({ data: { id: 'gev-move-neu' } }),
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(reload(before.id).external_calendar_id, 'gev-move-neu');
});

test('verschiebt zuerst und patcht danach im Zielkalender', async () => {
  reset();
  const { before } = seedMove('primary', 'fam@g', 'gev-move-edit');
  db.prepare("UPDATE calendar_events SET title = 'Umgezogen und umbenannt' WHERE id = ?").run(before.id);
  __test.markEventOutbound(db, before, reload(before.id));

  const calendar = fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g']) });
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 1);

  assert.equal(calendar.moves.length, 1);
  assert.equal(calendar.patches.length, 1);
  assert.equal(calendar.patches[0].calendarId, 'fam@g', 'der Patch muss im Zielkalender landen');
  assert.equal(calendar.patches[0].requestBody.summary, 'Umgezogen und umbenannt');
  assert.equal(reload(before.id).outbound_dirty, 0);
});

test('lässt den Termin liegen, wenn der Zielkalender nicht schreibbar ist', async () => {
  reset();
  const { before } = seedMove();

  const calendar = fakeCalendar({
    calendars: {
      ...writableCalendars(['primary']),
      ...writableCalendars(['fam@g'], { accessRole: 'reader' }),
    },
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.moves.length, 0);
  const row = reload(before.id);
  assert.equal(row.outbound_move_to, null, 'die Vormerkung darf nicht ewig nachlaufen');
  assert.equal(__test.currentGoogleCalendarId(db, row), 'primary', 'der Termin bleibt, wo er ist');
});

test('patcht nicht im alten Kalender, wenn der Umzug scheitert', async () => {
  reset();
  const { before } = seedMove('primary', 'fam@g', 'gev-move-fail');
  db.prepare("UPDATE calendar_events SET title = 'Neu' WHERE id = ?").run(before.id);
  __test.markEventOutbound(db, before, reload(before.id));

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g']),
    onMove: () => { throw entryError(); },
  });
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 0);

  assert.equal(calendar.patches.length, 0, 'sonst stünde die Änderung im falschen Kalender');
  const row = reload(before.id);
  assert.equal(row.outbound_move_to, 'fam@g', 'der nächste Sync versucht es erneut');
  assert.equal(row.outbound_attempts, 1);
});

test('gibt einen von Google abgelehnten Umzug sofort auf (400)', async () => {
  reset();
  const { before } = seedMove('primary', 'fam@g', 'gev-move-400');

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g']),
    onMove: () => { throw apiError(400); },
  });
  // Ein 400 (z. B. Serieninstanz verschieben) wiederholt sich garantiert.
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 0);

  assert.equal(calendar.moves.length, 1, 'kein zweiter Versuch');
  assert.equal(reload(before.id).outbound_move_to, null);
});

test('ein aufgegebener Umzug nimmt die Feldänderung nicht mit', async () => {
  reset();
  const { before } = seedMove('primary', 'fam@g', 'gev-move-keep');
  db.prepare("UPDATE calendar_events SET title = 'Trotzdem umbenannt' WHERE id = ?").run(before.id);
  __test.markEventOutbound(db, before, reload(before.id));

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g']),
    onMove: () => { throw apiError(400); },
  });
  await __test.processPendingUpdates(db, calendar, {});

  const row = reload(before.id);
  assert.equal(row.outbound_move_to, null, 'der Umzug ist aufgegeben');
  assert.equal(row.outbound_dirty, 1, 'die Umbenennung muss weiter auf ihren Push warten');

  // Der nächste Lauf schickt sie in den bisherigen Kalender.
  const next = fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g']) });
  assert.equal(await __test.processPendingUpdates(db, next, {}), 1);
  assert.equal(next.moves.length, 0);
  assert.equal(next.patches[0].calendarId, 'primary');
  assert.equal(next.patches[0].requestBody.summary, 'Trotzdem umbenannt');
});

test('Bestandsdaten: ein von Anfang an abweichendes Ziel löst keinen Umzug aus', () => {
  reset();
  // Altbestand: target_google_calendar_id zeigt woanders hin als calendar_ref_id,
  // weil das Feld für gespiegelte Termine bisher folgenlos gesetzt werden konnte.
  const fromRef = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  const before  = insertGoogleEvent({ calRefId: fromRef, googleId: 'gev-legacy', target: 'fam@g' });

  // Eine Bearbeitung, die das Ziel NICHT anfasst, darf keinen Umzug erzeugen.
  db.prepare("UPDATE calendar_events SET title = 'Nur umbenannt' WHERE id = ?").run(before.id);
  assert.equal(__test.markEventOutbound(db, before, reload(before.id)), true);

  const row = reload(before.id);
  assert.equal(row.outbound_move_to, null, 'Altdaten dürfen nicht als Umzugswunsch gelesen werden');
  assert.equal(row.outbound_dirty, 1);
});

test('ein Zielwechsel auf den Kalender, in dem der Termin liegt, ist kein Umzug', () => {
  reset();
  const fromRef = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  const before  = insertGoogleEvent({ calRefId: fromRef, googleId: 'gev-same', target: null });
  db.prepare("UPDATE calendar_events SET target_google_calendar_id = 'primary' WHERE id = ?").run(before.id);

  assert.equal(__test.markEventOutbound(db, before, reload(before.id)), false);
  assert.equal(reload(before.id).outbound_move_to, null);
});

// ── Ein widerrufener Umzug ──────────────────────────────────────────────────────
//
// Zwischen Vormerkung und Ausführung liegt mindestens ein Sync-Lauf, und der kann
// scheitern (Google nicht erreichbar, Ziel gerade entzogen). In diesem Fenster darf
// der Nutzer seine Wahl zurücknehmen: markOutbound schreibt das Ziel über COALESCE,
// damit eine Feldänderung einen wartenden Umzug nicht verschluckt - ohne
// ausdrückliches Zurücknehmen kam deshalb keine spätere Wahl mehr dagegen an.

test('nach einem gescheiterten Umzug nimmt die Rückkehr zum aktuellen Kalender ihn zurück', async () => {
  reset();
  const { before } = seedMove();
  const calendars = writableCalendars(['primary', 'fam@g']);
  await __test.processPendingUpdates(db, 
    fakeCalendar({ calendars, onMove: () => { throw apiError(503); } }), {},
  );
  assert.equal(reload(before.id).outbound_move_to, 'fam@g', 'Vorbedingung: der Umzug steht weiter an');

  const current = reload(before.id);
  db.prepare("UPDATE calendar_events SET target_google_calendar_id = 'primary' WHERE id = ?").run(before.id);
  assert.equal(__test.markEventOutbound(db, current, reload(before.id)), false, 'es bleibt nichts auszuführen');
  assert.equal(reload(before.id).outbound_move_to, null);

  const calendar = fakeCalendar({ calendars });
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 0);
  assert.equal(calendar.moves.length, 0, 'der Termin bleibt in dem Kalender, der gewählt ist');
});

test('ein drittes Ziel ersetzt den wartenden Umzug', () => {
  reset();
  const { before } = seedMove();
  const current = reload(before.id);
  db.prepare("UPDATE calendar_events SET target_google_calendar_id = 'work@g' WHERE id = ?").run(before.id);

  assert.equal(__test.markEventOutbound(db, current, reload(before.id)), true);
  assert.equal(reload(before.id).outbound_move_to, 'work@g', 'der letzte Wunsch gilt');
});

test('eine Feldänderung ohne Zielwechsel lässt den wartenden Umzug stehen', () => {
  // Die Gegenprobe zum Zurücknehmen: nur ein Zielwechsel IM REQUEST darf einen
  // Umzug beenden. Der Zustand allein sagt nichts - sonst verlöre jede andere
  // Bearbeitung den wartenden Umzug.
  reset();
  const { before } = seedMove();
  const current = reload(before.id);
  db.prepare("UPDATE calendar_events SET title = 'Anders' WHERE id = ?").run(before.id);

  assert.equal(__test.markEventOutbound(db, current, reload(before.id)), true);
  const row = reload(before.id);
  assert.equal(row.outbound_move_to, 'fam@g');
  assert.equal(row.outbound_dirty, 1);
});

test('ein noch offener Push macht die Rücknahme zum Sofortversuch wert', () => {
  // Der Rückgabewert steuert den Sofortversuch der Route. Er muss den Zustand
  // NACH dem Aufruf melden, nicht nur die Arbeit dieses Aufrufs: bleibt aus einem
  // gescheiterten Versuch ein Push offen, wartete er sonst auf den nächsten Sync.
  reset();
  const { before } = seedMove();
  const renamed = reload(before.id);
  db.prepare("UPDATE calendar_events SET title = 'Anders' WHERE id = ?").run(before.id);
  __test.markEventOutbound(db, renamed, reload(before.id));
  assert.equal(reload(before.id).outbound_dirty, 1, 'Vorbedingung: ein Push steht an');

  const current = reload(before.id);
  db.prepare("UPDATE calendar_events SET target_google_calendar_id = 'primary' WHERE id = ?").run(before.id);

  assert.equal(__test.markEventOutbound(db, current, reload(before.id)), true);
  const row = reload(before.id);
  assert.equal(row.outbound_move_to, null);
  assert.equal(row.outbound_dirty, 1, 'der Push bleibt, nur der Umzug fällt');
});

test('auch im Nur-Lesen-Modus wird ein wartender Umzug zurückgenommen', () => {
  // Zurücknehmen ist eine lokale Buchung und braucht keinen Schreibzugriff. Bliebe
  // der Umzug hier stehen, liefe er nach dem Abschalten des Nur-Lesen-Modus los.
  reset();
  const { before } = seedMove();
  const current = reload(before.id);
  db.prepare("UPDATE calendar_events SET target_google_calendar_id = 'primary' WHERE id = ?").run(before.id);

  __test.setReadonly(db, true);
  assert.equal(__test.markEventOutbound(db, current, reload(before.id)), false, 'kein Sofortversuch, es geht nichts hinaus');
  __test.setReadonly(db, false);

  assert.equal(reload(before.id).outbound_move_to, null);
});

test('im Nur-Lesen-Modus entsteht dagegen kein neuer Umzug', () => {
  // Die Gegenprobe: der Guard fällt nur für das Zurücknehmen, nicht fürs Vormerken.
  reset();
  const fromRef = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  const before  = insertGoogleEvent({ calRefId: fromRef, googleId: 'gev-ro-move', target: 'primary' });
  db.prepare("UPDATE calendar_events SET target_google_calendar_id = 'fam@g' WHERE id = ?").run(before.id);

  __test.setReadonly(db, true);
  assert.equal(__test.markEventOutbound(db, before, reload(before.id)), false);
  __test.setReadonly(db, false);

  assert.equal(reload(before.id).outbound_move_to, null);
});

// ── Inbound-Schutz ──────────────────────────────────────────────────────────────

function inboundItem(id, summary = 'Termin aus Google') {
  return {
    id, summary, status: 'confirmed',
    start: { dateTime: '2035-03-10T09:00:00Z' },
    end:   { dateTime: '2035-03-10T10:00:00Z' },
  };
}

test('Inbound legt ein Event mit offenem Tombstone nicht wieder an', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  const event = insertGoogleEvent({ calRefId, googleId: 'gev-zombie' });
  __test.queueEventDeletion(db, event);
  db.prepare('DELETE FROM calendar_events WHERE id = ?').run(event.id);

  // Full-Resync-Situation: Google liefert das Event noch als aktiv.
  __test.upsertGoogleEvents(db, [inboundItem('gev-zombie')], calRefId);

  const rows = db.prepare("SELECT id FROM calendar_events WHERE external_calendar_id = 'gev-zombie'").all();
  assert.equal(rows.length, 0, 'gelöschter Termin darf nicht zurückkehren');
});

test('Inbound überschreibt eine noch nicht gepushte lokale Änderung nicht', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  const before = insertGoogleEvent({ calRefId, googleId: 'gev-conflict' });
  db.prepare("UPDATE calendar_events SET title = 'Lokal geändert' WHERE id = ?").run(before.id);
  __test.markEventOutbound(db, before, reload(before.id));

  __test.upsertGoogleEvents(db, [inboundItem('gev-conflict', 'Alter Google-Titel')], calRefId);

  assert.equal(reload(before.id).title, 'Lokal geändert');
  assert.equal(reload(before.id).outbound_dirty, 1, 'der Push steht weiter aus');
});

test('Inbound aktualisiert ein Event ohne offene Änderung normal', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  const event = insertGoogleEvent({ calRefId, googleId: 'gev-normal' });

  __test.upsertGoogleEvents(db, [inboundItem('gev-normal', 'Neuer Google-Titel')], calRefId);

  assert.equal(reload(event.id).title, 'Neuer Google-Titel');
});

test('ein cancelled aus dem Quellkalender löscht kein Event, das inzwischen woanders liegt', () => {
  reset();
  const aRef = __test.upsertExternalCalendar(db, 'google', 'kalender-a', 'A', '#34A853');
  const bRef = __test.upsertExternalCalendar(db, 'google', 'kalender-b', 'B', '#4285F4');
  // In Google von A nach B verschoben: B führt das Event bereits, A meldet es
  // im selben Lauf als cancelled - mit derselben Event-ID.
  const event = insertGoogleEvent({ calRefId: bRef, googleId: 'gev-moved' });

  __test.upsertGoogleEvents(db, [{ id: 'gev-moved', status: 'cancelled' }], aRef);

  assert.ok(reload(event.id), 'der Termin darf nicht durch das cancelled aus A verschwinden');
});

test('ein cancelled aus dem eigenen Kalender löscht weiterhin', () => {
  reset();
  const aRef = __test.upsertExternalCalendar(db, 'google', 'kalender-a', 'A', '#34A853');
  const event = insertGoogleEvent({ calRefId: aRef, googleId: 'gev-gone' });

  __test.upsertGoogleEvents(db, [{ id: 'gev-gone', status: 'cancelled' }], aRef);

  assert.equal(reload(event.id), undefined);
});

test('Altzeilen ohne calendar_ref_id werden von einem cancelled weiterhin gelöscht', () => {
  reset();
  const aRef = __test.upsertExternalCalendar(db, 'google', 'kalender-a', 'A', '#34A853');
  // Bestandsdaten aus der Zeit vor external_calendars: kein calendar_ref_id.
  const event = insertGoogleEvent({ googleId: 'gev-legacy-cancel' });

  __test.upsertGoogleEvents(db, [{ id: 'gev-legacy-cancel', status: 'cancelled' }], aRef);

  assert.equal(reload(event.id), undefined, 'sonst kämen echte Löschungen bei Altdaten nie an');
});

// ── Serien: Google liefert Master statt Einzelvorkommen ─────────────────────────
//
// Der Abruf läuft mit singleEvents:false. Eine Serie kommt damit als EIN Master
// mit ihrer Wiederholungsregel, ihre Abweichungen als eigene Items, die auf den
// Master zeigen. Yuvomi expandiert die Serie lokal - so wie bei CalDAV und ICS.

function seriesMaster(id, extra = {}) {
  return {
    id, summary: 'Yoga', status: 'confirmed',
    recurrence: ['RRULE:FREQ=WEEKLY'],
    start: { dateTime: '2035-03-03T18:00:00Z' },
    end:   { dateTime: '2035-03-03T19:00:00Z' },
    ...extra,
  };
}

/** Ein von der Serie abweichendes Vorkommen (verschoben oder abgesagt). */
function occurrence(masterId, originalStamp, extra = {}) {
  const d = `${originalStamp.slice(0, 4)}-${originalStamp.slice(4, 6)}-${originalStamp.slice(6, 8)}`;
  return {
    id: `${masterId}_${originalStamp}`,
    recurringEventId: masterId,
    originalStartTime: { dateTime: `${d}T18:00:00Z` },
    status: 'confirmed',
    summary: 'Yoga',
    start: { dateTime: `${d}T18:00:00Z` },
    end:   { dateTime: `${d}T19:00:00Z` },
    ...extra,
  };
}

function exceptionDates(eventId) {
  return db.prepare('SELECT exception_date FROM calendar_event_exceptions WHERE event_id = ? ORDER BY exception_date')
    .all(eventId).map((r) => r.exception_date);
}

function googleRows() {
  return db.prepare("SELECT * FROM calendar_events WHERE external_source = 'google' ORDER BY id").all();
}

test('eine Serie kommt als ein Termin mit Wiederholungsregel an, nicht als viele', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');

  __test.upsertGoogleEvents(db, [seriesMaster('yoga')], calRefId);

  const rows = googleRows();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].recurrence_rule, 'RRULE:FREQ=WEEKLY');
});

test('die Wiederholungsregel wird gezielt gegriffen, auch wenn ein EXDATE davor steht', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');

  // Googles recurrence-Liste führt neben der Regel auch EXDATE/RDATE; ihre
  // Reihenfolge ist nicht zugesichert.
  __test.upsertGoogleEvents(db, [seriesMaster('yoga', {
    recurrence: ['EXDATE;TZID=Europe/Berlin:20350310T190000', 'RRULE:FREQ=WEEKLY'],
  })], calRefId);

  const [row] = googleRows();
  assert.equal(row.recurrence_rule, 'RRULE:FREQ=WEEKLY', 'sonst stünde ein EXDATE als Regel in der DB');
  assert.deepEqual(exceptionDates(row.id), ['2035-03-10T18:00:00Z'], 'das EXDATE wird zur Ausnahme');
});

test('ein verschobenes Vorkommen wird eigener Termin, sein alter Slot fällt weg', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');

  __test.upsertGoogleEvents(db, [
    seriesMaster('yoga'),
    occurrence('yoga', '20350310T180000Z', {
      summary: 'Yoga (später)',
      start: { dateTime: '2035-03-10T20:00:00Z' },
      end:   { dateTime: '2035-03-10T21:00:00Z' },
    }),
  ], calRefId);

  const rows = googleRows();
  assert.equal(rows.length, 2);
  const master = rows.find((r) => r.external_calendar_id === 'yoga');
  const moved  = rows.find((r) => r.external_calendar_id === 'yoga_20350310T180000Z');
  assert.equal(moved.title, 'Yoga (später)');
  assert.equal(moved.recurrence_rule, null, 'ein Einzelvorkommen ist keine Serie');
  assert.deepEqual(exceptionDates(master.id), ['2035-03-10T18:00:00Z'],
    'ohne die Ausnahme stünde der 10.03. zweimal: aus der Serie und als verschobener Termin');
});

test('ein abgesagtes Vorkommen nimmt sein Datum aus der Serie, ohne sie zu löschen', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');

  __test.upsertGoogleEvents(db, [
    seriesMaster('yoga'),
    occurrence('yoga', '20350317T180000Z', { status: 'cancelled' }),
  ], calRefId);

  const rows = googleRows();
  assert.equal(rows.length, 1, 'die Serie selbst bleibt bestehen');
  assert.deepEqual(exceptionDates(rows[0].id), ['2035-03-17T18:00:00Z']);
});

test('die Reihenfolge in Googles Antwort spielt keine Rolle', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');

  // Abweichung VOR dem Master - ohne Sortierung fände sie ihren Master nicht.
  __test.upsertGoogleEvents(db, [
    occurrence('yoga', '20350317T180000Z', { status: 'cancelled' }),
    seriesMaster('yoga'),
  ], calRefId);

  const master = googleRows().find((r) => r.external_calendar_id === 'yoga');
  assert.deepEqual(exceptionDates(master.id), ['2035-03-17T18:00:00Z']);
});

test('ein Einzeltermin bleibt ein Einzeltermin', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');

  __test.upsertGoogleEvents(db, [inboundItem('solo', 'Zahnarzt')], calRefId);

  const [row] = googleRows();
  assert.equal(row.recurrence_rule, null);
  assert.equal(exceptionDates(row.id).length, 0);
});

// ── Umstellung: Altbestand aus der Zeit der Einzelvorkommen ─────────────────────

/** Wie eine Serie vor der Umstellung gespeichert war: als ihre Vorkommen. */
function seedLegacyOccurrences(masterId, calRefId, stamps) {
  const ins = db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, external_calendar_id, external_source,
       calendar_ref_id, created_by, user_modified)
    VALUES ('Yoga', ?, ?, ?, 'google', ?, 1, ?) RETURNING id
  `);
  return stamps.map(({ stamp, userModified = 0 }) => {
    const d = `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`;
    return ins.get(`${d}T18:00:00Z`, `${d}T19:00:00Z`, `${masterId}_${stamp}`, calRefId, userModified).id;
  });
}

test('beim ersten vollen Abgleich gehen die alten Einzelvorkommen in ihrer Serie auf', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  seedLegacyOccurrences('yoga', calRefId, [
    { stamp: '20350303T180000Z' }, { stamp: '20350310T180000Z' }, { stamp: '20350317T180000Z' },
  ]);

  __test.upsertGoogleEvents(db, [seriesMaster('yoga')], calRefId, '#4285F4', {}, { fullResync: true });

  const rows = googleRows();
  assert.equal(rows.length, 1, 'nur noch die Serie selbst');
  assert.equal(rows[0].external_calendar_id, 'yoga');
});

test('ein angefasstes Vorkommen überlebt als eigener Termin statt gelöscht zu werden', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  const [, assignedId] = seedLegacyOccurrences('yoga', calRefId, [
    { stamp: '20350303T180000Z' }, { stamp: '20350310T180000Z' },
  ]);
  db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)').run(assignedId);

  __test.upsertGoogleEvents(db, [seriesMaster('yoga')], calRefId, '#4285F4', {}, { fullResync: true });

  const kept = reload(assignedId);
  assert.ok(kept, 'eine Zuweisung ist Nutzerarbeit');
  assert.equal(kept.external_source, 'local', 'losgelöst von Google, damit kein Sync sie wieder einsammelt');
  assert.equal(kept.external_calendar_id, null);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM event_assignments WHERE event_id = ?').get(assignedId).c, 1);

  const master = googleRows().find((r) => r.external_calendar_id === 'yoga');
  assert.deepEqual(exceptionDates(master.id), ['2035-03-10'],
    'sonst stünde der Termin doppelt: als eigener Eintrag und aus der Serie');
});

test('ein umgefärbtes Vorkommen überlebt genauso', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  const [, recolouredId] = seedLegacyOccurrences('yoga', calRefId, [
    { stamp: '20350303T180000Z' }, { stamp: '20350310T180000Z', userModified: 1 },
  ]);

  __test.upsertGoogleEvents(db, [seriesMaster('yoga')], calRefId, '#4285F4', {}, { fullResync: true });

  assert.equal(reload(recolouredId)?.external_source, 'local');
});

test('ohne vollen Abgleich wird kein Altbestand angefasst', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  const ids = seedLegacyOccurrences('yoga', calRefId, [{ stamp: '20350303T180000Z' }]);

  // Delta-Lauf: er enthält nur den geänderten Master, nicht die Abweichungen der
  // Serie. Würde hier aufgeräumt, verschwänden echte Ausnahmen aus früheren Läufen.
  __test.upsertGoogleEvents(db, [seriesMaster('yoga')], calRefId);

  assert.ok(reload(ids[0]), 'ein Delta erlaubt keine Unterscheidung von Altbestand und Ausnahme');
});

test('eine echte Ausnahme wird beim vollen Abgleich nicht für Altbestand gehalten', () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');

  __test.upsertGoogleEvents(db, [
    seriesMaster('yoga'),
    occurrence('yoga', '20350310T180000Z', {
      summary: 'Yoga (später)',
      start: { dateTime: '2035-03-10T20:00:00Z' },
      end:   { dateTime: '2035-03-10T21:00:00Z' },
    }),
  ], calRefId, '#4285F4', {}, { fullResync: true });

  const moved = googleRows().find((r) => r.external_calendar_id === 'yoga_20350310T180000Z');
  assert.ok(moved, 'sie steht in derselben Antwort und ist damit als echt erkennbar');
  assert.equal(moved.external_source, 'google');
});

// ── disconnect ──────────────────────────────────────────────────────────────────

test('disconnect() verwirft offene Tombstones', () => {
  reset();
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'gev-bye', target: 'primary' }));
  assert.equal(tombstones().length, 1);

  disconnect(db);

  assert.equal(tombstones().length, 0);
});

// ── Routen ──────────────────────────────────────────────────────────────────────

// createCalendarApp (test/calendar-app.js): echter Praefix, defaultEmptyBody und
// der zentrale Fehlerhandler, wie validateRequest() sie braucht (#2810).
const app = await createCalendarApp({
  mount: ['calendar'],
  auth: (req, _res, next) => {
    req.authUserId = 1;
    req.authRole = 'admin';
    req.session = { userId: 1, role: 'admin' };
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1/calendar`)));
test.after(() => server.close());

function callRoute(method, path, body) {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
}

test('DELETE /:id merkt ein gespiegeltes Event für Google vor', async () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'fam@g', 'Familie', '#34A853');
  const event = insertGoogleEvent({ calRefId, googleId: 'gev-route' });

  const res = await callRoute('DELETE', `/${event.id}`);
  assert.equal(res.status, 204);

  assert.equal(db.prepare('SELECT COUNT(*) c FROM calendar_events WHERE id = ?').get(event.id).c, 0);
  const rows = tombstones();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].calendar_external_id, 'fam@g');
  assert.equal(rows[0].event_external_id, 'gev-route');
});

test('DELETE /:id merkt einen lokalen Termin nicht vor', async () => {
  reset();
  const r = db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, external_source, created_by)
    VALUES ('Lokal', '2035-03-10T09:00', 'local', 1)
  `).run();

  const res = await callRoute('DELETE', `/${r.lastInsertRowid}`);
  assert.equal(res.status, 204);
  assert.equal(tombstones().length, 0);
});

test('DELETE /:id auf unbekannte ID bleibt 404 ohne Tombstone', async () => {
  reset();
  const res = await callRoute('DELETE', '/999999');
  assert.equal(res.status, 404);
  assert.equal(tombstones().length, 0);
});

test('PUT /:id markiert ein gespiegeltes Event für den Push', async () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'fam@g', 'Familie', '#34A853');
  const event = insertGoogleEvent({ calRefId, googleId: 'gev-put' });

  const res = await callRoute('PUT', `/${event.id}`, { title: 'Verschoben' });
  assert.equal(res.status, 200);

  const row = reload(event.id);
  assert.equal(row.title, 'Verschoben');
  assert.equal(row.outbound_dirty, 1);
});

test('PUT /:id markiert nicht, wenn sich kein gespiegeltes Feld ändert', async () => {
  reset();
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'fam@g', 'Familie', '#34A853');
  const event = insertGoogleEvent({ calRefId, googleId: 'gev-put-noop' });

  const res = await callRoute('PUT', `/${event.id}`, { visibility: 'private' });
  assert.equal(res.status, 200);

  const row = reload(event.id);
  assert.equal(row.visibility, 'private');
  assert.equal(row.outbound_dirty, 0);
});

test('PUT /:id merkt einen gewechselten Zielkalender als Umzug vor', async () => {
  reset();
  offer('primary', 'fam@g');
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  const event = insertGoogleEvent({ calRefId, googleId: 'gev-put-move', target: 'primary' });

  const res = await callRoute('PUT', `/${event.id}`, { target_google_calendar_id: 'fam@g' });
  assert.equal(res.status, 200);

  const row = reload(event.id);
  assert.equal(row.outbound_move_to, 'fam@g');
  assert.equal(row.target_google_calendar_id, 'fam@g');
});

test('PUT /:id nimmt einen wartenden Umzug zurück, wenn wieder der eigene Kalender kommt', async () => {
  // Der ganze Weg über die Route: nur wenn sie das gewählte Ziel mitschreibt und
  // den Stand davor übergibt, kann die Rücknahme überhaupt erkannt werden.
  reset();
  offer('primary', 'fam@g');
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  const event = insertGoogleEvent({ calRefId, googleId: 'gev-put-undo', target: 'primary' });

  await callRoute('PUT', `/${event.id}`, { target_google_calendar_id: 'fam@g' });
  assert.equal(reload(event.id).outbound_move_to, 'fam@g', 'Vorbedingung: der Umzug ist vorgemerkt');

  const res = await callRoute('PUT', `/${event.id}`, { target_google_calendar_id: 'primary' });
  assert.equal(res.status, 200);

  const row = reload(event.id);
  assert.equal(row.outbound_move_to, null);
  assert.equal(row.target_google_calendar_id, 'primary');
  assert.equal(__test.pendingUpdateCount(db), 0, 'der Sync findet keine Arbeit mehr');
});

test('PUT /:id markiert einen rein lokalen Termin nicht', async () => {
  reset();
  const r = db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, external_source, created_by)
    VALUES ('Lokal', '2035-03-10T09:00', 'local', 1)
  `).run();

  const res = await callRoute('PUT', `/${r.lastInsertRowid}`, { title: 'Anders' });
  assert.equal(res.status, 200);
  assert.equal(reload(r.lastInsertRowid).outbound_dirty, 0);
});

// ── Bearbeitung während des Google-Aufrufs ──────────────────────────────────────
// Zwischen dem Nachladen und dem Abschluss liegt der await auf Google. Eine
// Bearbeitung, die in dieser Zeit eintrifft, setzt ihre Vormerkung neu, und der
// Abschluss darf nur löschen, was tatsächlich hinausging - sonst hielte Google den
// älteren Stand, und der nächste Inbound überschriebe die neuere lokale Änderung.
// Die Bearbeitung läuft über den echten PUT, damit die Route die Vormerkung so
// setzt wie im Betrieb (ihr Sofortversuch bricht ohne GOOGLE_CLIENT_ID ab).

/** Gespiegeltes Event mit Kalenderzuordnung - ohne sie erkennt die Route keinen Umzug. */
function seedMirrored(googleId, from = 'primary') {
  const calRefId = __test.upsertExternalCalendar(db, 'google', from, from, '#4285F4');
  return insertGoogleEvent({ calRefId, googleId, target: from });
}

async function put(id, body) {
  const res = await callRoute('PUT', `/${id}`, body);
  assert.equal(res.status, 200);
}

test('eine Bearbeitung während des Patches bleibt für den nächsten Push vorgemerkt', async () => {
  reset();
  const event = seedMirrored('gev-edit-in-patch');
  await put(event.id, { title: 'Erste' });

  const calendar = fakeCalendar({
    calendars: writableCalendars(),
    onPatch: () => put(event.id, { title: 'Zweite' }),
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.patches[0].requestBody.summary, 'Erste');
  const row = reload(event.id);
  assert.equal(row.outbound_dirty, 1, 'die zweite Bearbeitung hat Google noch nicht erreicht');

  // Genau davor schützt der Marker: Google liefert noch den gepatchten Stand.
  __test.upsertGoogleEvents(db, [inboundItem('gev-edit-in-patch', 'Erste')], row.calendar_ref_id);
  assert.equal(reload(event.id).title, 'Zweite');

  const next = fakeCalendar({ calendars: writableCalendars() });
  assert.equal(await __test.processPendingUpdates(db, next, {}), 1);
  assert.equal(next.patches[0].requestBody.summary, 'Zweite');
  assert.equal(reload(event.id).outbound_dirty, 0);
});

test('eine Bearbeitung während des Umzugs geht im selben Lauf in den Zielkalender', async () => {
  reset();
  const event = seedMirrored('gev-edit-in-move');
  await put(event.id, { target_google_calendar_id: 'fam@g' });

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g']),
    onMove: async (params) => {
      await put(event.id, { title: 'Unterwegs umbenannt' });
      return { data: { id: params.eventId } };
    },
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.moves.length, 1);
  assert.equal(calendar.patches.length, 1, 'die Auswahl kannte die Umbenennung noch nicht');
  assert.equal(calendar.patches[0].calendarId, 'fam@g');
  assert.equal(calendar.patches[0].requestBody.summary, 'Unterwegs umbenannt');
  const row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'fam@g');
  assert.equal(row.outbound_dirty, 0);
  assert.equal(row.outbound_move_to, null);
});

test('ein Umzug, der während des Patches vorgemerkt wird, bleibt stehen', async () => {
  reset();
  const event = seedMirrored('gev-move-in-patch');
  await put(event.id, { title: 'Umbenannt' });

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g']),
    onPatch: () => put(event.id, { target_google_calendar_id: 'fam@g' }),
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.moves.length, 0);
  let row = reload(event.id);
  assert.equal(row.outbound_move_to, 'fam@g', 'der Umzug hat Google noch nicht erreicht');
  assert.equal(row.outbound_dirty, 0, 'die Umbenennung ist mit dem Patch draussen');

  const next = fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g']) });
  assert.equal(await __test.processPendingUpdates(db, next, {}), 1);
  assert.deepEqual(next.moves, [{ calendarId: 'primary', eventId: 'gev-move-in-patch', destination: 'fam@g' }]);
  row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'fam@g');
  assert.equal(row.outbound_move_to, null);
});

test('ein weiterer Umzug während des Umzugs bleibt vorgemerkt', async () => {
  reset();
  offer('primary', 'fam@g', 'work@g');
  const event = seedMirrored('gev-move-in-move');
  await put(event.id, { target_google_calendar_id: 'fam@g' });

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g', 'work@g']),
    onMove: async (params) => {
      await put(event.id, { target_google_calendar_id: 'work@g' });
      return { data: { id: params.eventId } };
    },
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.moves.length, 1);
  let row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'fam@g');
  assert.equal(row.outbound_move_to, 'work@g', 'der zweite Umzug hat Google noch nicht erreicht');

  const next = fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g', 'work@g']) });
  assert.equal(await __test.processPendingUpdates(db, next, {}), 1);
  assert.deepEqual(next.moves, [{ calendarId: 'fam@g', eventId: 'gev-move-in-move', destination: 'work@g' }]);
  row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'work@g');
  assert.equal(row.outbound_move_to, null);
});

test('ein Rückweg in die Quelle während des Umzugs wird als neuer Umzug vorgemerkt', async () => {
  // Während events.move läuft, steht calendar_ref_id noch auf der Quelle. Die Route
  // sieht im Rückweg dorthin deshalb keinen Umzug und lässt die alte Vormerkung
  // stehen - nach dem Umzug läge der Termin im Ziel, gewählt ist die Quelle.
  reset();
  offer('primary', 'fam@g', 'work@g');
  const event = seedMirrored('gev-move-back');
  await put(event.id, { target_google_calendar_id: 'fam@g' });

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g']),
    onMove: async (params) => {
      await put(event.id, { target_google_calendar_id: 'primary' });
      return { data: { id: params.eventId } };
    },
  });
  await __test.processPendingUpdates(db, calendar, {});

  let row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'fam@g', 'Vorbedingung: der Umzug ins Ziel ist ausgeführt');
  assert.equal(row.outbound_move_to, 'primary', 'der Rückweg läuft im nächsten Durchgang');

  const next = fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g']) });
  assert.equal(await __test.processPendingUpdates(db, next, {}), 1);
  assert.deepEqual(next.moves, [{ calendarId: 'fam@g', eventId: 'gev-move-back', destination: 'primary' }]);
  row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'primary');
  assert.equal(row.outbound_move_to, null);
});

test('ein Zielwechsel während des Umzugs zurück auf das Umzugsziel merkt nichts vor', async () => {
  // Das Gegenstück: liegt das Ziel der Anfrage am Ende dort, wohin der Umzug gerade
  // ging, gibt es nichts mehr zu tun - kein zweiter Umzug an denselben Ort.
  reset();
  const event = seedMirrored('gev-move-same');
  await put(event.id, { target_google_calendar_id: 'fam@g' });
  db.prepare("UPDATE calendar_events SET target_google_calendar_id = 'school@g' WHERE id = ?").run(event.id);

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g', 'school@g']),
    onMove: (params) => {
      db.prepare("UPDATE calendar_events SET target_google_calendar_id = 'fam@g' WHERE id = ?").run(event.id);
      return { data: { id: params.eventId } };
    },
  });
  await __test.processPendingUpdates(db, calendar, {});

  const row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'fam@g');
  assert.equal(row.outbound_move_to, null);
});

test('ein nach dem Umzug scheiternder Patch gibt nach MAX_OUTBOUND_ATTEMPTS auf', async () => {
  // Der Umzug ist erledigt, der Patch im Zielkalender scheitert wiederholt. Bliebe
  // die Umzugs-Vormerkung stehen, setzte jeder Lauf über clearOutboundMove den
  // Zähler zurück, und der Patch ginge bei jedem Sync für immer erneut hinaus.
  reset();
  const { before } = seedMove('primary', 'fam@g', 'gev-move-patch-dead');
  db.prepare("UPDATE calendar_events SET title = 'Umgezogen, Patch scheitert' WHERE id = ?").run(before.id);
  __test.markEventOutbound(db, before, reload(before.id));

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g']),
    onPatch: () => { throw entryError(); },
  });
  await __test.processPendingUpdates(db, calendar, {});
  let row = reload(before.id);
  assert.equal(row.outbound_move_to, null, 'der Umzug selbst ist erledigt');
  assert.equal(row.outbound_attempts, 1);

  for (let i = 1; i < __test.MAX_OUTBOUND_ATTEMPTS; i++) {
    await __test.processPendingUpdates(db, calendar, {});
  }
  assert.equal(calendar.moves.length, 1);
  assert.equal(calendar.patches.length, __test.MAX_OUTBOUND_ATTEMPTS);
  row = reload(before.id);
  assert.equal(row.outbound_dirty, 0, 'der Push ist aufgegeben');
});

test('ein Zwischenziel während des Umzugs verfällt, wenn der Patch wieder aufs Umzugsziel wechselt', async () => {
  // Während events.move wird work@g gewählt (vorgemerkt, der Termin liegt noch in der
  // Quelle), während des Patches wieder fam@g. Dort liegt der Termin inzwischen, die
  // Route merkt nichts vor und kann work@g nicht zurücknehmen.
  reset();
  offer('primary', 'fam@g', 'work@g');
  const event = seedMirrored('gev-move-detour');
  await put(event.id, { title: 'Umbenannt', target_google_calendar_id: 'fam@g' });

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g', 'work@g']),
    onMove: async (params) => {
      await put(event.id, { target_google_calendar_id: 'work@g' });
      return { data: { id: params.eventId } };
    },
    onPatch: () => put(event.id, { target_google_calendar_id: 'fam@g' }),
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.moves.length, 1);
  assert.equal(calendar.patches.length, 1);
  const row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'fam@g');
  assert.equal(row.outbound_move_to, null, 'gewählt ist der Kalender, in dem der Termin liegt');
});

test('eine Bearbeitung während des Umzugs bekommt beim scheiternden Patch ihre eigenen Versuche', async () => {
  // Der Umzug stand auf seinem letzten Versuch; die Bearbeitung setzt den Zähler zurück.
  reset();
  offer('primary', 'fam@g', 'work@g');
  const event = seedMirrored('gev-move-budget');
  await put(event.id, { target_google_calendar_id: 'fam@g' });
  db.prepare('UPDATE calendar_events SET outbound_attempts = ? WHERE id = ?')
    .run(__test.MAX_OUTBOUND_ATTEMPTS - 1, event.id);

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g']),
    onMove: async (params) => {
      await put(event.id, { title: 'Unterwegs umbenannt' });
      return { data: { id: params.eventId } };
    },
    onPatch: () => { throw entryError(); },
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.patches.length, 1);
  const row = reload(event.id);
  assert.equal(row.outbound_dirty, 1, 'die Bearbeitung darf nach einem Fehlversuch nicht verworfen sein');
  assert.equal(row.outbound_attempts, 1);
});

test('ein während des Patches gewählter und wieder verworfener Umzug verfällt', async () => {
  // Ohne Umzug in diesem Lauf: work@g wird vorgemerkt, dann wieder der Kalender
  // gewählt, in dem der Termin liegt. Die Route kann die Vormerkung nicht zurücknehmen.
  reset();
  offer('primary', 'fam@g', 'work@g');
  const event = seedMirrored('gev-patch-detour');
  await put(event.id, { title: 'Umbenannt' });

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'work@g']),
    onPatch: async () => {
      await put(event.id, { target_google_calendar_id: 'work@g' });
      await put(event.id, { target_google_calendar_id: 'primary' });
    },
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.moves.length, 0);
  assert.equal(calendar.patches.length, 1);
  const row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'primary');
  assert.equal(row.outbound_move_to, null, 'gewählt ist der Kalender, in dem der Termin liegt');
  assert.equal(row.outbound_dirty, 0);
});

// ── Fehler, die nicht am Termin hängen ──────────────────────────────────────────
// Vor Push und Umzug fragt der Lauf die Kalender-Metadaten ab (Schreibrecht, Zone).
// Dieser Aufruf scheitert aus denselben Gründen wie jeder andere: Netz weg,
// Token-Refresh, Ratenlimit. Ein solcher Fehler ist kein Kalender ohne Schreibrecht.
// Verworfen, erreichte die Bearbeitung Google nie, und kein Inbound meldete es.

function networkError() {
  const err = new Error('getaddrinfo ENOTFOUND www.googleapis.com');
  err.code = 'ENOTFOUND';
  return err;
}

/** calendarList.get wirft für die genannten Kalender, die übrigen antworten normal. */
function failMeta(calendar, ids, makeError) {
  const originalGet = calendar.calendarList.get;
  calendar.calendarList.get = async (params) => {
    if (ids.includes(params.calendarId)) {
      calendar.metaCalls.push(params.calendarId);
      throw makeError();
    }
    return originalGet(params);
  };
  return calendar;
}

for (const [label, makeError] of [['503', () => apiError(503)], ['ohne HTTP-Status', networkError]]) {
  test(`ein gescheiterter Metadaten-Abruf (${label}) lässt die Änderung vorgemerkt`, async () => {
    reset();
    const event = seedDirty({ title: 'Offline bearbeitet' }, `gev-meta-${label}`);

    const calendar = failMeta(fakeCalendar({ calendars: writableCalendars() }), ['primary'], makeError);
    assert.equal(await __test.processPendingUpdates(db, calendar, {}), 0);

    assert.equal(calendar.patches.length, 0);
    const row = reload(event.id);
    assert.equal(row.outbound_dirty, 1, 'die Bearbeitung hat Google nicht erreicht');
    assert.equal(row.outbound_attempts, 0, 'eine Absage für das ganze Konto kostet keinen Versuch (#2136)');

    const next = fakeCalendar({ calendars: writableCalendars() });
    assert.equal(await __test.processPendingUpdates(db, next, {}), 1);
    assert.equal(next.patches[0].requestBody.summary, 'Offline bearbeitet');
    assert.equal(reload(event.id).outbound_dirty, 0);
  });
}

test('ein dauerhaft scheiternder Metadaten-Abruf gibt nach MAX_OUTBOUND_ATTEMPTS auf', async () => {
  reset();
  const event = seedDirty({ title: 'Nie erreichbar' }, 'gev-meta-dead');

  // Ein 403 ohne Grund hängt am Kalender und zählt; 5xx und Netz warten (#2136).
  const calendar = failMeta(fakeCalendar({ calendars: writableCalendars() }), ['primary'], () => apiError(403));
  for (let i = 0; i < __test.MAX_OUTBOUND_ATTEMPTS - 1; i++) {
    await __test.processPendingUpdates(db, calendar, {});
  }
  assert.equal(reload(event.id).outbound_dirty, 1, 'Vorbedingung: bis zum letzten Versuch bleibt sie stehen');

  await __test.processPendingUpdates(db, calendar, {});
  assert.equal(calendar.patches.length, 0);
  assert.equal(reload(event.id).outbound_dirty, 0);
});

test('ein gescheiterter Abruf des Zielkalenders lässt den Umzug vorgemerkt und patcht nicht in der Quelle', async () => {
  reset();
  const { before } = seedMove('primary', 'fam@g', 'gev-dest-meta');
  db.prepare("UPDATE calendar_events SET title = 'Umzug mit Umbenennung' WHERE id = ?").run(before.id);
  __test.markEventOutbound(db, before, reload(before.id));

  const calendar = failMeta(
    fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g']) }), ['fam@g'], () => apiError(503),
  );
  assert.equal(await __test.processPendingUpdates(db, calendar, {}), 0);

  assert.equal(calendar.moves.length, 0);
  assert.equal(calendar.patches.length, 0, 'sonst stünde die Änderung im falschen Kalender');
  const row = reload(before.id);
  assert.equal(row.outbound_move_to, 'fam@g', 'der nächste Lauf versucht den Umzug erneut');
  assert.equal(row.outbound_dirty, 1);
  assert.equal(row.outbound_attempts, 0, 'ein 503 kostet keinen Versuch (#2136)');
  assert.equal(__test.currentGoogleCalendarId(db, row), 'primary');
});

test('ein während des Zielabrufs gewähltes Ziel fällt nicht mit dem unschreibbaren', async () => {
  // fam@g ist nur lesbar, die Vormerkung dorthin fällt zu Recht. work@g kam während
  // des Abrufs dazu und ist ein anderer Umzug.
  reset();
  const event = seedMirrored('gev-dest-reader-retarget');
  await put(event.id, { target_google_calendar_id: 'fam@g' });

  const calendar = fakeCalendar({
    calendars: {
      ...writableCalendars(['primary', 'work@g']),
      ...writableCalendars(['fam@g'], { accessRole: 'reader' }),
    },
  });
  const originalGet = calendar.calendarList.get;
  calendar.calendarList.get = async (params) => {
    if (params.calendarId === 'fam@g') await put(event.id, { target_google_calendar_id: 'work@g' });
    return originalGet(params);
  };
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.moves.length, 0);
  const row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'primary');
  assert.equal(row.outbound_move_to, 'work@g', 'der zuletzt gewählte Kalender steht weiter an');
});

test('#2944: ein während des Quellabrufs gewähltes Ziel fällt nicht mit dem erledigten Umzug', async () => {
  // Die Zeile nennt einen Umzug in den Kalender, in dem der Termin schon liegt -
  // nichts zu tun, die Vormerkung fällt. Während calendarList.get für die Quelle
  // unterwegs ist, wählt der Nutzer work@g: das ist ein neuer Umzug.
  reset();
  const event = seedMirrored('gev-stale-move-retarget');
  db.prepare("UPDATE calendar_events SET outbound_move_to = 'primary' WHERE id = ?").run(event.id);

  const calendar = fakeCalendar({ calendars: writableCalendars(['primary', 'work@g']) });
  const originalGet = calendar.calendarList.get;
  calendar.calendarList.get = async (params) => {
    if (params.calendarId === 'primary') await put(event.id, { target_google_calendar_id: 'work@g' });
    return originalGet(params);
  };
  await __test.processPendingUpdates(db, /** @type {any} */ (calendar), {});

  assert.equal(calendar.moves.length, 0, 'Vorbedingung: der Lauf entschied über die alte Vormerkung');
  const row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'primary');
  assert.equal(row.outbound_move_to, 'work@g', 'der zuletzt gewählte Kalender steht weiter an');
});

/**
 * Hält calendarList.get für `pauseAt` an und lässt währenddessen `during` laufen.
 * @param {any} calendar
 * @param {string} pauseAt
 * @param {() => Promise<void>} during
 */
function duringMeta(calendar, pauseAt, during) {
  const originalGet = calendar.calendarList.get;
  calendar.calendarList.get = async (/** @type {any} */ params) => {
    if (params.calendarId === pauseAt) await during();
    return originalGet(params);
  };
  return calendar;
}

test('#2944: ein während des Zielabrufs zurückgenommener Umzug läuft nicht los', async () => {
  reset();
  const event = seedMirrored('gev-withdraw-during-dest-meta');
  await put(event.id, { target_google_calendar_id: 'fam@g' });
  assert.equal(reload(event.id).outbound_move_to, 'fam@g', 'Vorbedingung: der Umzug steht an');

  const calendar = duringMeta(fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g']) }),
    'fam@g', () => put(event.id, { target_google_calendar_id: 'primary' }));
  await __test.processPendingUpdates(db, /** @type {any} */ (calendar), {});

  assert.equal(calendar.moves.length, 0, 'der Termin bleibt in dem Kalender, der jetzt gewählt ist');
  const row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'primary');
  assert.equal(row.outbound_move_to, null);
});

test('#2944: ein während des Quellabrufs gewähltes neues Ziel ersetzt den Umzug im Lauf', async () => {
  reset();
  const event = seedMirrored('gev-retarget-during-source-meta');
  await put(event.id, { target_google_calendar_id: 'fam@g' });

  const calendar = duringMeta(fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g', 'work@g']) }),
    'primary', () => put(event.id, { target_google_calendar_id: 'work@g' }));
  await __test.processPendingUpdates(db, /** @type {any} */ (calendar), {});

  assert.equal(calendar.moves.length, 0, 'nicht in den Kalender, der vorher gewählt war');
  let row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'primary');
  assert.equal(row.outbound_move_to, 'work@g', 'der nächste Lauf entscheidet über das neue Ziel');

  const next = fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g', 'work@g']) });
  assert.equal(await __test.processPendingUpdates(db, /** @type {any} */ (next), {}), 1);
  assert.deepEqual(next.moves.map((m) => m.destination), ['work@g']);
  row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'work@g');
  assert.equal(row.outbound_move_to, null);
});

test('ein während des scheiternden Umzugs gewähltes Ziel fällt nicht mit ihm', async () => {
  // Google lehnt den Umzug nach fam@g ab (400, aufgeben). Während des Aufrufs hat der
  // Nutzer work@g gewählt - das ist ein neuer Umzug, kein Teil des abgelehnten.
  reset();
  const event = seedMirrored('gev-move-fail-retarget');
  await put(event.id, { target_google_calendar_id: 'fam@g' });

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g', 'work@g']),
    onMove: async () => {
      await put(event.id, { target_google_calendar_id: 'work@g' });
      throw apiError(400);
    },
  });
  await __test.processPendingUpdates(db, calendar, {});

  let row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'primary');
  assert.equal(row.outbound_move_to, 'work@g', 'der zuletzt gewählte Kalender steht weiter an');

  const next = fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g', 'work@g']) });
  assert.equal(await __test.processPendingUpdates(db, next, {}), 1);
  assert.deepEqual(next.moves, [{ calendarId: 'primary', eventId: 'gev-move-fail-retarget', destination: 'work@g' }]);
  row = reload(event.id);
  assert.equal(__test.currentGoogleCalendarId(db, row), 'work@g');
  assert.equal(row.outbound_move_to, null);
});

test('eine Bearbeitung während des scheiternden Umzugs gibt ihm seine Versuche zurück', async () => {
  // Das Gegenstück zum scheiternden Patch nach dem Umzug: der Umzug stand auf seinem
  // letzten Versuch, die Bearbeitung setzt den Zähler zurück. Aufgegeben wird nach
  // dem Zähler, der jetzt gilt, nicht nach dem aus der Auswahl.
  reset();
  const event = seedMirrored('gev-move-fail-budget');
  await put(event.id, { target_google_calendar_id: 'fam@g' });
  db.prepare('UPDATE calendar_events SET outbound_attempts = ? WHERE id = ?')
    .run(__test.MAX_OUTBOUND_ATTEMPTS - 1, event.id);

  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g']),
    onMove: async () => {
      await put(event.id, { title: 'Unterwegs umbenannt' });
      throw entryError();
    },
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.patches.length, 0);
  const row = reload(event.id);
  assert.equal(row.outbound_move_to, 'fam@g', 'der Umzug hat nach der Bearbeitung wieder Versuche');
  assert.equal(row.outbound_dirty, 1);
  assert.equal(row.outbound_attempts, 1);
});

// ── Zwei Durchgänge auf einmal ──────────────────────────────────────────────────
//
// Das Google-Gegenstück zu den Sperren-Tests in test-caldav-outbound.js. Der
// Sofortversuch hinter jeder Schreibroute und der Sync-Lauf des Schedulers führen
// dieselbe Buchhaltung über awaits hinweg; server/utils/sync-lock.js reiht sie
// unter dem Schlüssel 'google' hintereinander. test-sync-lock.js prüft die Sperre
// für sich - diese Tests prüfen, dass beide Google-Einstiege auch durch sie gehen.

/** Ein Promise, dessen Ende der Test bestimmt - der Ersatz für den Netzaufruf. */
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** Dem Event-Loop mehrfach Luft geben, damit ein zweiter Durchgang wirklich liefe. */
async function settle(times = 5) {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** Attrappe für einen ganzen Sync-Lauf: der liest vor dem Outbound die Farbpalette. */
function syncCalendar(options) {
  return { ...fakeCalendar(options), colors: { get: async () => ({ data: { event: {} } }) } };
}

test('ein Google-Sofortversuch wartet auf einen laufenden Sync-Lauf', async () => {
  reset();
  db.prepare('DELETE FROM google_calendar_selection').run();
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'gev-lock-sync', target: 'primary' }));

  const gate = deferred();
  const running = syncCalendar({ onDelete: () => gate.promise });
  const immediate = fakeCalendar();

  const syncing = sync({ createCalendar: () => running });
  await settle();
  const flushing = flushOutbound({ createCalendar: () => immediate });
  await settle();

  try {
    assert.equal(running.deletes.length, 1, 'der Sync-Lauf hängt in seinem DELETE');
    assert.equal(immediate.deletes.length, 0, 'solange der Sync läuft, löscht der Sofortversuch nichts');
  } finally {
    // Auch wenn die Zusicherung fällt: der hängende Aufruf muss enden, sonst
    // wartet die Suite auf einen Lauf, der nie zurückkehrt.
    gate.resolve();
    await Promise.allSettled([syncing, flushing]);
  }

  assert.equal(immediate.deletes.length, 0, 'danach ist nichts mehr offen: das DELETE ging genau einmal hinaus');
  assert.equal(tombstones().length, 0);
});

test('ein zweiter Google-Sofortversuch arbeitet den Tombstone des ersten nicht mit ab', async () => {
  reset();
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'gev-lock-flush', target: 'primary' }));

  const gate = deferred();
  const first = fakeCalendar({ onDelete: () => gate.promise });
  const second = fakeCalendar();

  const running = flushOutbound({ createCalendar: () => first });
  await settle();
  const waiting = flushOutbound({ createCalendar: () => second });
  await settle();

  try {
    assert.equal(first.deletes.length, 1, 'der erste Durchgang hängt in seinem DELETE');
    assert.equal(second.deletes.length, 0, 'der zweite wartet, statt dasselbe Event noch einmal zu löschen');
  } finally {
    gate.resolve();
    await Promise.allSettled([running, waiting]);
  }

  assert.equal(second.deletes.length, 0);
  assert.equal(tombstones().length, 0);
});

// ── Zone der ausgehenden Wanduhrzeit (#1875) ────────────────────────────────────
// `start_datetime` ist zonenlose Wanduhrzeit, und gelesen wie geschrieben wird sie
// überall in der Haushaltszone. Der Outbound etikettierte sie dagegen mit der Zone
// des ZIELKALENDERS: steht der auf UTC (Familien- und per API angelegte Kalender
// tun das), ging "14:00" als 14:00 UTC hinaus und stand in Amsterdam auf 16:00 -
// und der nächste Inbound holte genau diesen verschobenen Zeitpunkt zurück.
//
// Die GESETZTE Haushaltszone gilt deshalb zuerst. Ohne Einstellung bleibt es bei
// der Kalenderzone (#572): `TZ` ist im Container meist UTC und sagt nichts über
// den Haushalt, die Kalenderzone ist dort die bessere Auskunft.
//
// Zeit und Zone stehen fest: ein Sommertermin 2035, Zone als Einstellung, keine
// Uhr und keine Maschinenzone in der Aussage.

function setHouseholdZone(zone) {
  if (zone) {
    db.prepare(`
      INSERT INTO sync_config (key, value) VALUES ('household_timezone', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(zone);
  } else {
    db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
  }
}

/** Führt `fn` mit dieser Haushaltszone aus und nimmt die Einstellung danach zurück. */
async function withHouseholdZone(zone, fn) {
  setHouseholdZone(zone);
  try { return await fn(); } finally { setHouseholdZone(null); }
}

/** Attrappe für einen ganzen sync()-Lauf: leerer Inbound, aufgezeichnete Inserts. */
function fakeSyncCalendar(calendarTimeZone) {
  const inserts = [];
  return {
    inserts,
    calendarList: {
      get: async ({ calendarId }) => ({
        data: { accessRole: 'owner', timeZone: calendarTimeZone, summary: calendarId, backgroundColor: '#4285F4' },
      }),
    },
    colors: { get: async () => ({ data: { event: {} } }) },
    events: {
      list:   async () => ({ data: { items: [], nextSyncToken: 'token-1' } }),
      insert: async (params) => { inserts.push(params); return { data: { id: `created-${inserts.length}` } }; },
      patch:  async () => ({}),
      delete: async () => ({}),
    },
  };
}

function insertLocalEventFor(target) {
  const r = db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, all_day, external_source, target_google_calendar_id, created_by)
    VALUES ('Zahnarzt', '2035-07-10T14:00', '2035-07-10T15:00', 0, 'local', ?, 1)
  `).run(target);
  return r.lastInsertRowid;
}

test('#1875: der Patch nennt die gesetzte Haushaltszone, nicht die des Kalenders', async () => {
  reset();
  await withHouseholdZone('Europe/Amsterdam', async () => {
    seedDirty({ start_datetime: '2035-07-10T14:00', end_datetime: '2035-07-10T15:00' }, 'gev-zone-patch');

    const calendar = fakeCalendar({ calendars: writableCalendars(['primary'], { timeZone: 'UTC' }) });
    assert.equal(await __test.processPendingUpdates(db, calendar, {}), 1);

    const { start, end } = calendar.patches[0].requestBody;
    assert.equal(start.dateTime, '2035-07-10T14:00:00', 'die Wanduhrzeit geht unverändert hinaus');
    assert.equal(start.timeZone, 'Europe/Amsterdam', '14:00 ist 14:00 im Haushalt, nicht 14:00 UTC');
    assert.equal(end.timeZone, 'Europe/Amsterdam');
  });
});

test('#1875: ein neu angelegter Termin geht über sync() in der gesetzten Haushaltszone hinaus', async () => {
  reset();
  await withHouseholdZone('Europe/Amsterdam', async () => {
    __test.setCalendarEnabled(db, 'family', true, { name: 'Family' });
    const id = insertLocalEventFor('family');

    const calendar = fakeSyncCalendar('UTC');
    await sync({ createCalendar: () => calendar });

    assert.equal(calendar.inserts.length, 1, 'der lokale Termin wurde angelegt');
    const { start, end } = calendar.inserts[0].requestBody;
    assert.equal(start.dateTime, '2035-07-10T14:00:00');
    assert.equal(start.timeZone, 'Europe/Amsterdam');
    assert.equal(end.timeZone, 'Europe/Amsterdam');
    assert.equal(reload(id).external_source, 'google', 'der Termin ist danach gespiegelt');
  });
});

test('#1875: ohne gesetzte Haushaltszone bleibt es bei der Zone des Kalenders (#572)', async () => {
  reset();
  setHouseholdZone(null);

  seedDirty({ start_datetime: '2035-07-10T14:00', end_datetime: '2035-07-10T15:00' }, 'gev-zone-unset');
  const patching = fakeCalendar({ calendars: writableCalendars(['primary'], { timeZone: 'Australia/Adelaide' }) });
  assert.equal(await __test.processPendingUpdates(db, patching, {}), 1);
  assert.equal(patching.patches[0].requestBody.start.timeZone, 'Australia/Adelaide');

  reset();
  __test.setCalendarEnabled(db, 'family', true, { name: 'Family' });
  insertLocalEventFor('family');
  const inserting = fakeSyncCalendar('Australia/Adelaide');
  await sync({ createCalendar: () => inserting });
  assert.equal(inserting.inserts.length, 1);
  assert.equal(inserting.inserts[0].requestBody.start.timeZone, 'Australia/Adelaide');
  assert.equal(inserting.inserts[0].requestBody.start.dateTime, '2035-07-10T14:00:00');
});

test('#1875: meldet Google keine Kalenderzone, gilt die Haushaltszone', async () => {
  reset();
  await withHouseholdZone('Europe/Amsterdam', async () => {
    seedDirty({ start_datetime: '2035-07-10T14:00', end_datetime: '2035-07-10T15:00' }, 'gev-zone-nocal');
    const calendar = fakeCalendar({ calendars: writableCalendars(['primary'], { timeZone: undefined }) });
    assert.equal(await __test.processPendingUpdates(db, calendar, {}), 1);
    assert.equal(calendar.patches[0].requestBody.start.timeZone, 'Europe/Amsterdam');
  });
});

// ── Ein scheiternder Event-Upsert blockiert den syncToken nicht für immer (#3529) ──
// Google liefert nur Änderungen seit dem syncToken (Delta-Sync) - rückt der Token
// trotz eines Fehlschlags weiter, bekommt der nächste Lauf das gescheiterte Event
// nie wieder. Der Token wartet deshalb bis zu drei Läufe; danach holt jeder Lauf
// das Event einzeln, bis es gespeichert oder bei Google gelöscht ist.

/**
 * events.list liefert bei jedem Aufruf dieselben `items` (per Referenz, fuer live Mutation).
 * @param {Record<string, any>[]} items
 * @returns {any}
 */
function fakeInboundCalendar(items, nextSyncToken = 'token-3529') {
  const base  = syncCalendar({ calendars: writableCalendars(['primary']) });
  /** @type {unknown[]} */
  const lists = [];
  /** Was events.get fuer eine ID liefert; ohne Eintrag 404. @type {Map<string, any>} */
  const single = new Map();
  return {
    ...base,
    lists,
    single,
    events: {
      ...base.events,
      insert: async () => ({ data: { id: 'unused' } }),
      list: async (/** @type {unknown} */ params) => {
        lists.push(params);
        return { data: { items, nextSyncToken } };
      },
      get: async (/** @type {{ eventId: string }} */ { eventId }) => {
        const found = single.get(eventId);
        if (!found) throw Object.assign(new Error('Not Found'), { code: 404 });
        if (found instanceof Error) throw found;
        return { data: found };
      },
    },
  };
}

test('#3529: ein Event, dessen Upsert scheitert, haelt den syncToken auf - der naechste Lauf holt es nach', async () => {
  reset();
  db.prepare('DELETE FROM google_calendar_selection').run();
  __test.setCalendarEnabled(db, 'primary', true, { name: 'Primary' });

  // Ohne start/end scheitert der Insert an der NOT-NULL-Spalte - ein
  // realistischer kaputter Google-Eintrag, kein künstlich geworfener Fehler.
  const broken = { id: 'gev-3529-broken', summary: 'Kaputter Eintrag', status: 'confirmed' };
  const ok     = inboundItem('gev-3529-ok', 'Normaler Termin');
  const items  = [broken, ok];

  const calendar = fakeInboundCalendar(items);
  await sync({ createCalendar: () => calendar });

  assert.equal(calendar.lists.length, 1, 'genau ein Abruf im ersten Lauf');
  assert.ok(db.prepare('SELECT 1 FROM calendar_events WHERE external_calendar_id = ?').get('gev-3529-ok'),
    'das unbetroffene Event kommt trotzdem an');
  assert.equal(db.prepare('SELECT 1 FROM calendar_events WHERE external_calendar_id = ?').get('gev-3529-broken'),
    undefined, 'das kaputte Event selbst steht nicht in der DB');
  assert.equal(__test.getSyncToken(db, 'primary') ?? null, null,
    'der syncToken rueckt nicht vor, solange ein Event dieses Laufs scheiterte');

  // Zweiter Lauf: derselbe (alte, nicht vorgerückte) syncToken-Stand liest
  // dieselbe Antwort erneut - diesmal ist der vorher kaputte Eintrag repariert.
  items[0] = inboundItem('gev-3529-broken', 'Jetzt repariert');
  await sync({ createCalendar: () => calendar });

  assert.equal(calendar.lists.length, 2, 'der zweite Lauf ruft erneut ab, weil kein Token gespeichert wurde');
  assert.ok(db.prepare('SELECT 1 FROM calendar_events WHERE external_calendar_id = ?').get('gev-3529-broken'),
    'das reparierte Event kommt im zweiten Lauf an - nicht fuer immer uebersprungen');
  assert.equal(__test.getSyncToken(db, 'primary'), 'token-3529',
    'jetzt, ohne Fehlschlag, speichert der Lauf den syncToken');
});

/** @returns {unknown} der Vermerk der nicht gespeicherten Termine, so wie er in sync_config steht */
const failedEvents = () => {
  const row = /** @type {{ value: string } | undefined} */ (db.prepare("SELECT value FROM sync_config WHERE key = 'google_failed_events'").get());
  return row ? JSON.parse(row.value) : null;
};
const lastError = () => /** @type {{ value: string } | undefined} */ (
  db.prepare("SELECT value FROM sync_config WHERE key = 'google_last_error'").get())?.value ?? null;
const BROKEN = { id: 'gev-3529-never', summary: 'Nie speicherbar', status: 'confirmed' };
function selectPrimary() {
  reset();
  db.prepare('DELETE FROM google_calendar_selection').run();
  __test.setCalendarEnabled(db, 'primary', true, { name: 'Primary' });
}

test('#3529: ein nie speicherbarer Termin haelt den Kalender nur drei Laeufe auf und bleibt vermerkt', async () => {
  selectPrimary();
  const items = [BROKEN, inboundItem('gev-3529-side', 'Normaler Termin')];
  const calendar = fakeInboundCalendar(items);
  for (const attempt of [1, 2]) {
    await sync({ createCalendar: () => calendar });
    assert.equal(__test.getSyncToken(db, 'primary') ?? null, null, `Lauf ${attempt}: der Token wartet`);
    assert.deepEqual(failedEvents(), { primary: { 'gev-3529-never': attempt } }, 'die Versuche stehen in der Datenbank');
  }
  await sync({ createCalendar: () => calendar });
  assert.equal(__test.getSyncToken(db, 'primary'), 'token-3529', 'nach dem dritten Versuch geht es weiter');
  assert.equal(lastError(), '1 event(s) from Google could not be saved.', 'die Statuszeile nennt ihn');

  // Scheitert er nach einer Aenderung bei Google wieder, haelt er nichts mehr auf.
  __test.recordSyncToken(db, 'primary', 'token-alt');
  await sync({ createCalendar: () => calendar });
  assert.equal(__test.getSyncToken(db, 'primary'), 'token-3529');
});

/** Der Kalender nach drei gescheiterten Laeufen; das naechste Delta ist leer. */
async function givenUp(/** @type {Record<string, any>} */ broken = BROKEN) {
  selectPrimary();
  /** @type {Record<string, any>[]} */
  const items = [broken];
  const calendar = fakeInboundCalendar(items);
  for (let i = 0; i < 3; i++) await sync({ createCalendar: () => calendar });
  items.length = 0;
  return { calendar, items, run: () => sync({ createCalendar: () => calendar }) };
}
const mirrored = (/** @type {string} */ id) => /** @type {any} */ (
  db.prepare('SELECT * FROM calendar_events WHERE external_calendar_id = ?').get(id));

test('#3529: ein aufgegebener Termin kommt ohne neue Aenderung bei Google an, sobald er speicherbar ist', async () => {
  const { calendar, run } = await givenUp();
  calendar.single.set(BROKEN.id, BROKEN);
  await run();
  assert.equal(mirrored(BROKEN.id), undefined);
  assert.deepEqual(failedEvents(), { primary: { [BROKEN.id]: 4 } }, 'einzeln erneut versucht');
  assert.match(String(lastError()), /could not be saved/);

  calendar.single.set(BROKEN.id, inboundItem(BROKEN.id, 'Jetzt speicherbar'));
  await run();
  assert.equal(mirrored(BROKEN.id)?.title, 'Jetzt speicherbar');
  assert.equal(failedEvents(), null);
  assert.equal(lastError(), null);
});

test('#3529: ueberspringen loescht nichts - die vorhandene Fassung bleibt Lauf fuer Lauf stehen', async () => {
  selectPrimary();
  /** @type {Record<string, any>[]} */
  const items = [inboundItem(BROKEN.id, 'Stand von vorher'), inboundItem('gev-3529-side', 'Nachbar')];
  const calendar = fakeInboundCalendar(items);
  await sync({ createCalendar: () => calendar });
  const before = [mirrored(BROKEN.id), mirrored('gev-3529-side')];
  assert.equal(before[0].title, 'Stand von vorher');

  items[0] = BROKEN;
  calendar.single.set(BROKEN.id, BROKEN);
  for (let i = 0; i < 3; i++) await sync({ createCalendar: () => calendar });
  items.length = 0;
  await sync({ createCalendar: () => calendar });
  // Auch ein ganzer Abruf (verfallener Token) raeumt ihn nicht weg.
  __test.recordSyncToken(db, 'primary', null);
  await sync({ createCalendar: () => calendar });
  // Und ein Lesefehler ist keine Loeschung.
  calendar.single.set(BROKEN.id, Object.assign(new Error('backend'), { code: 500 }));
  await sync({ createCalendar: () => calendar });
  assert.deepEqual([mirrored(BROKEN.id), mirrored('gev-3529-side')], before);
  assert.ok(failedEvents(), 'der Vermerk steht weiter');
});

test('#3529: erst wenn Google den Termin nicht mehr hat, gehen Vermerk und alte Fassung', async () => {
  for (const gone of [undefined, { ...BROKEN, status: 'cancelled' }]) {
    const { calendar, run } = await givenUp();
    insertGoogleEvent({ googleId: BROKEN.id });
    if (gone) calendar.single.set(BROKEN.id, gone);
    await run();
    assert.equal(mirrored(BROKEN.id), undefined);
    assert.equal(failedEvents(), null);
    assert.equal(lastError(), null);
  }
});

test('#3529: eine nachgeholte Serie loest einen ganzen Abruf aus, damit ihre Ausnahmen greifen', async () => {
  const series = { ...inboundItem('gev-3529-series', 'Serie'), recurrence: ['RRULE:FREQ=DAILY;COUNT=5'] };
  const changed = {
    ...inboundItem('gev-3529-series_20350311T090000Z', 'Verschoben'),
    recurringEventId: series.id, originalStartTime: { dateTime: '2035-03-11T09:00:00Z' },
    start: { dateTime: '2035-03-11T12:00:00Z' }, end: { dateTime: '2035-03-11T13:00:00Z' },
  };
  const broken = { ...series, start: undefined, end: undefined };
  const { calendar, items, run } = await givenUp(broken);
  calendar.single.set(series.id, broken);
  items.push(changed);
  await run();
  items.length = 0;
  calendar.single.set(series.id, series);
  await run();
  assert.equal(__test.getSyncToken(db, 'primary'), null, 'der naechste Lauf liest ganz');
  items.push(series, changed);
  await run();
  const dates = db.prepare('SELECT exception_date FROM calendar_event_exceptions WHERE event_id = ?').all(mirrored(series.id).id);
  assert.deepEqual(dates.map((/** @type {any} */ r) => r.exception_date), ['2035-03-11T09:00:00Z']);
});

test('#3529: einzeln nachgeholt wird, was in der Antwort fehlt, hoechstens 20 je Lauf, das am seltensten versuchte zuerst', async () => {
  const { calendar, run } = await givenUp();
  /** @type {string[]} */
  const got = [];
  const { get } = calendar.events;
  calendar.events.get = async (/** @type {{ eventId: string }} */ p) => { got.push(p.eventId); return get(p); };
  const counts = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`gev-many-${i}`, 30 - i]));
  for (const id of Object.keys(counts)) calendar.single.set(id, { ...BROKEN, id });
  db.prepare("UPDATE sync_config SET value = ? WHERE key = 'google_failed_events'")
    .run(JSON.stringify({ primary: { ...counts, 'gev-waiting': 2 } }));
  await run();
  assert.deepEqual(got, ['gev-waiting', ...Array.from({ length: 19 }, (_, i) => `gev-many-${24 - i}`)]);
});

test('#3529: wird die Verbindung beim Nachholen getrennt, fragt und schreibt der Lauf nichts mehr', async () => {
  const { calendar, run } = await givenUp();
  db.prepare("UPDATE sync_config SET value = ? WHERE key = 'google_failed_events'")
    .run(JSON.stringify({ primary: { 'gev-a': 3, 'gev-b': 3 } }));
  let asked = 0;
  calendar.events.get = async (/** @type {{ eventId: string }} */ { eventId }) => {
    asked += 1;
    disconnect(db);
    return { data: inboundItem(eventId) };
  };
  await run();
  assert.equal(asked, 1);
  assert.equal(mirrored('gev-a'), undefined);
  assert.equal(failedEvents(), null);
});

test('#3529: scheitert eine Serie beim ganzen Abruf, bleiben ihre alten Einzelvorkommen stehen', async () => {
  selectPrimary();
  const series = { ...inboundItem('gev-3529-legacy', 'Serie'), recurrence: ['RRULE:FREQ=DAILY;COUNT=5'] };
  insertGoogleEvent({ googleId: series.id });
  insertGoogleEvent({ googleId: `${series.id}_20350311T090000Z`, start_datetime: new Date().toISOString() });
  const items = [/** @type {Record<string, any>} */ ({ ...series, start: undefined, end: undefined })];
  const calendar = fakeInboundCalendar(items);
  await sync({ createCalendar: () => calendar });
  assert.ok(mirrored(`${series.id}_20350311T090000Z`), 'die gescheiterte Serie deckt es nicht ab');
  items[0] = series;
  await sync({ createCalendar: () => calendar });
  assert.equal(mirrored(`${series.id}_20350311T090000Z`), undefined, 'die gespeicherte schon');
});

// ── #3529: mehrere Seiten, mehrere Kalender, Grenzen des Nachholens ─────────────

const SERIES = { ...inboundItem('gev-p-series', 'Serie'), recurrence: ['RRULE:FREQ=DAILY;COUNT=5'] };
const MOVED = {
  ...inboundItem('gev-p-series_20350311T090000Z', 'Verschoben'),
  recurringEventId: SERIES.id, originalStartTime: { dateTime: '2035-03-11T09:00:00Z' },
  start: { dateTime: '2035-03-11T12:00:00Z' }, end: { dateTime: '2035-03-11T13:00:00Z' },
};
const broken = (/** @type {Record<string, any>} */ item) => ({ ...item, start: undefined, end: undefined });
/** events.list mit Seiten: `pages` liefert je Aufruf die Seiten. */
function paged(/** @type {any} */ calendar, /** @type {Record<string, any>[][]} */ pages) {
  calendar.events.list = async (/** @type {any} */ { pageToken }) => {
    const at = Number(pageToken ?? 0);
    const last = at === pages.length - 1;
    return { data: { items: pages[at], ...(last ? { nextSyncToken: 'token-3529' } : { nextPageToken: String(at + 1) }) } };
  };
  return calendar;
}

test('#3529: wiederholte ganze Abrufe ueber mehrere Seiten lassen ein geaendertes Vorkommen unberuehrt', async () => {
  for (const order of [[[BROKEN, SERIES], [MOVED]], [[MOVED], [SERIES], [BROKEN]]]) {
    selectPrimary();
    const calendar = paged(fakeInboundCalendar([]), order);
    await sync({ createCalendar: () => calendar });
    const id = mirrored(MOVED.id).id;
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)').run(id);
    await sync({ createCalendar: () => calendar });
    assert.deepEqual(failedEvents(), { primary: { [BROKEN.id]: 2 } }, 'der Fehlschlag zaehlt, egal auf welcher Seite');
    await sync({ createCalendar: () => calendar });
    assert.equal(mirrored(MOVED.id).id, id, 'dieselbe Zeile');
    assert.equal(/** @type {any} */ (db.prepare('SELECT COUNT(*) c FROM calendar_events').get()).c, 2, 'keine Kopie');
    assert.deepEqual(exceptionDates(mirrored(SERIES.id).id), ['2035-03-11T09:00:00Z'], 'auch wenn die Serie spaeter kommt');
  }
});

test('#3529: bricht der Abruf mittendrin mit 410 ab, gilt nichts davon als ganze Antwort', async () => {
  const { calendar } = await givenUp();
  let calls = 0;
  calendar.events.list = async () => {
    calls += 1;
    if (calls === 1) return { data: { items: [inboundItem('gev-half')], nextPageToken: '1' } };
    throw Object.assign(new Error('gone'), { code: 410 });
  };
  calendar.single.set(BROKEN.id, BROKEN);
  await sync({ createCalendar: () => calendar });
  assert.equal(calls, 2, 'kein Weiterlesen mit der alten Seite');
  assert.equal(mirrored('gev-half'), undefined);
  assert.equal(__test.getSyncToken(db, 'primary'), null);
  assert.ok(failedEvents());
});

test('#3529: eine aufgegebene Serie, die Google geaendert wieder schickt, loest einen ganzen Abruf aus', async () => {
  const { calendar, items, run } = await givenUp(broken(SERIES));
  calendar.single.set(SERIES.id, broken(SERIES));
  items.push(MOVED);
  await run();
  items.splice(0, 1, SERIES);
  await run();
  assert.equal(__test.getSyncToken(db, 'primary'), null);
  items.push(MOVED);
  await run();
  assert.deepEqual(exceptionDates(mirrored(SERIES.id).id), ['2035-03-11T09:00:00Z']);
  assert.equal(__test.getSyncToken(db, 'primary'), 'token-3529', 'genau einer');
  await run();
  assert.equal(calendar.lists.at(-1).syncToken, 'token-3529');
});

test('#3529: ein ganzer Abruf, der die aufgegebene Serie mitbringt, braucht keinen zweiten', async () => {
  const { items, run } = await givenUp(broken(SERIES));
  __test.recordSyncToken(db, 'primary', null);
  items.push(SERIES, MOVED);
  await run();
  assert.equal(__test.getSyncToken(db, 'primary'), 'token-3529');
});

test('#3529: repariert oder absagt Google einen aufgegebenen Termin im Delta, rueckt der Token normal vor', async () => {
  for (const [first, then] of [[BROKEN, inboundItem(BROKEN.id)], [broken(SERIES), { ...SERIES, status: 'cancelled' }]]) {
    const { items, run } = await givenUp(first);
    items.push(then);
    __test.recordSyncToken(db, 'primary', 'token-alt');
    await run();
    assert.equal(__test.getSyncToken(db, 'primary'), 'token-3529');
    assert.equal(failedEvents(), null);
  }
});

test('#3529: steht ein Termin zweimal in der Antwort, gilt die letzte Fassung', async () => {
  selectPrimary();
  await sync({ createCalendar: () => fakeInboundCalendar([BROKEN, inboundItem(BROKEN.id, 'Zweite Fassung')]) });
  assert.equal(mirrored(BROKEN.id)?.title, 'Zweite Fassung');
  assert.equal(failedEvents(), null);
});

test('#3529: die nachgeholte Serie bekommt ihren ganzen Abruf, auch wenn im selben Lauf ein anderer Termin scheitert', async () => {
  const { calendar, items, run } = await givenUp(broken(SERIES));
  calendar.single.set(SERIES.id, broken(SERIES));
  items.push(MOVED);
  await run();
  items.splice(0, 1, SERIES, BROKEN);
  await run();
  assert.equal(__test.getSyncToken(db, 'primary'), null);
  assert.deepEqual(failedEvents(), { primary: { [BROKEN.id]: 1 } }, 'der andere behaelt seine Versuche');
  items.push(MOVED);
  await run();
  assert.deepEqual(exceptionDates(mirrored(SERIES.id).id), ['2035-03-11T09:00:00Z']);
});

test('#3529: ein Delta oder ein Einzelabruf nur mit der Serie laesst ihr geaendertes Vorkommen stehen', async () => {
  const near = shiftDateKey(todayKey(db), 5);
  const at = (/** @type {string} */ time) => ({ dateTime: `${near}T${time}Z` });
  const series = { ...SERIES, start: at('09:00:00'), end: at('10:00:00') };
  const moved = { ...MOVED, originalStartTime: at('09:00:00'), start: at('12:00:00'), end: at('13:00:00') };
  for (const single of [false, true]) {
    selectPrimary();
    const items = [series, moved];
    const calendar = fakeInboundCalendar(items);
    await sync({ createCalendar: () => calendar });
    const { id } = mirrored(moved.id);
    items.length = 0;
    if (single) {
      calendar.single.set(series.id, { ...series, summary: 'Neu' });
      db.prepare("INSERT INTO sync_config (key, value) VALUES ('google_failed_events', ?)").run(JSON.stringify({ primary: { [series.id]: 3 } }));
    } else items.push({ ...series, summary: 'Neu' });
    await sync({ createCalendar: () => calendar });
    assert.equal(mirrored(series.id).title, 'Neu');
    assert.equal(mirrored(moved.id)?.id, id);
  }
});

test('#3529: ein ganzer Abruf raeumt kein geaendertes Vorkommen weg, das hinter seinem Ende liegt', async () => {
  selectPrimary();
  const items = [SERIES, MOVED];
  const calendar = fakeInboundCalendar(items);
  await sync({ createCalendar: () => calendar });
  const { id } = mirrored(MOVED.id);
  // timeMax ist heute + 365 Tage, das Vorkommen von 2035 steht nicht in der Antwort.
  items.length = 1;
  __test.recordSyncToken(db, 'primary', null);
  await sync({ createCalendar: () => calendar });
  assert.ok(calendar.lists.at(-1).timeMax < '2035');
  assert.equal(mirrored(MOVED.id)?.id, id);
});

test('#3529: ein waehrend des Laufs abgewaehlter Kalender bekommt weder Termine noch Vermerke zurueck', async () => {
  const off = () => __test.setCalendarEnabled(db, 'primary', false);
  selectPrimary();
  const listing = fakeInboundCalendar([]);
  listing.events.list = async () => { off(); return { data: { items: [BROKEN, inboundItem('gev-late')], nextSyncToken: 't' } }; };
  await sync({ createCalendar: () => listing });
  assert.equal(mirrored('gev-late'), undefined);
  assert.equal(failedEvents(), null);
  assert.equal(__test.getSyncToken(db, 'primary'), null);

  for (const answer of [BROKEN, inboundItem(BROKEN.id), Object.assign(new Error('backend'), { code: 500 })]) {
    const { calendar, run } = await givenUp();
    calendar.events.get = async () => { off(); if (answer instanceof Error) throw answer; return { data: answer }; };
    await run();
    assert.equal(mirrored(BROKEN.id), undefined);
    assert.equal(failedEvents(), null);
    assert.equal(lastError(), null);
  }
});

test('#3529: bricht eine spaetere Seite ab, ist nichts gespeichert und der naechste Lauf holt alles', async () => {
  selectPrimary();
  __test.recordSyncToken(db, 'primary', 'token-alt');
  const calendar = paged(fakeInboundCalendar([]), [[inboundItem('gev-1')], [inboundItem('gev-2')]]);
  const { list } = calendar.events;
  calendar.events.list = async (/** @type {any} */ p) => {
    if (p.pageToken) throw Object.assign(new Error('backend'), { code: 503 });
    return list(p);
  };
  await assert.rejects(sync({ createCalendar: () => calendar }), /backend/);
  assert.equal(mirrored('gev-1'), undefined);
  assert.equal(__test.getSyncToken(db, 'primary'), 'token-alt');
  assert.equal(failedEvents(), null);
  calendar.events.list = list;
  await sync({ createCalendar: () => calendar });
  assert.ok(mirrored('gev-1') && mirrored('gev-2'));
});

test('#3529: was hier waehrend des Lesens geloescht oder bearbeitet wird, holt der Abruf nicht zurueck', async () => {
  selectPrimary();
  const deleted = insertGoogleEvent({ googleId: 'gev-deleted', target: 'primary' });
  const edited = insertGoogleEvent({ googleId: 'gev-edited', target: 'primary' });
  const calendar = paged(fakeInboundCalendar([]), [[inboundItem('gev-deleted', 'alt'), inboundItem('gev-edited', 'alt')], []]);
  const { list } = calendar.events;
  calendar.events.list = async (/** @type {any} */ p) => {
    if (p.pageToken) {
      __test.queueEventDeletion(db, deleted);
      db.prepare('DELETE FROM calendar_events WHERE id = ?').run(deleted.id);
      db.prepare("UPDATE calendar_events SET title = 'Hier geaendert', outbound_dirty = 1 WHERE id = ?").run(edited.id);
    }
    return list(p);
  };
  await sync({ createCalendar: () => calendar });
  assert.equal(mirrored('gev-deleted'), undefined);
  assert.equal(mirrored('gev-edited').title, 'Hier geaendert');
});

test('#3529: gelingt eine Serie, solange der Token noch auf sie wartet, braucht es keinen ganzen Abruf', async () => {
  selectPrimary();
  __test.recordSyncToken(db, 'primary', 'token-alt');
  /** @type {any[]} */
  const items = [broken(SERIES), null];
  const calendar = fakeInboundCalendar(items);
  await sync({ createCalendar: () => calendar });
  assert.equal(__test.getSyncToken(db, 'primary'), 'token-alt');
  items[0] = SERIES;
  await sync({ createCalendar: () => calendar });
  assert.equal(__test.getSyncToken(db, 'primary'), 'token-3529');
});

/**
 * Uebernimmt `count` Termine und laesst `during` in der ersten Atempause laufen.
 * `pauses`: wie viele Termine bei jeder Pause schon gespeichert waren.
 * @param {number} count
 * @param {() => void} [during]
 * @param {{ fields?: object, extra?: object }} [options]
 */
async function inPause(count, during = () => {}, { fields = {}, extra = {} } = {}) {
  selectPrimary();
  const items = Array.from({ length: count }, (_, i) => ({ ...inboundItem(`gev-${i}`), ...fields }));
  const calendar = fakeInboundCalendar([]);
  const rows = () => db.prepare("SELECT COUNT(*) FROM calendar_events WHERE external_source = 'google'").pluck().get();
  /** @type {number[]} */
  const pauses = [];
  let running = true;
  const tick = () => {
    if (!running) return;
    pauses.push(rows());
    if (pauses.length === 1) during();
    setImmediate(tick);
  };
  Object.assign(calendar.events, extra, {
    list: async () => { setImmediate(tick); return { data: { items, nextSyncToken: 'token-neu' } }; },
  });
  await sync({ createCalendar: () => calendar });
  running = false;
  assert.equal(pauses[0], 50, 'andere Anfragen kommen dazwischen an die Reihe');
  return { stored: rows(), pauses };
}

test('#3529: ein grosser Abruf gibt dem Server alle 50 Termine Luft und uebernimmt trotzdem alles', async () => {
  const { stored, pauses } = await inPause(170);
  assert.equal(stored, 170);
  assert.deepEqual(pauses.slice(0, 3), [50, 100, 150]);
  assert.equal(__test.getSyncToken(db, 'primary'), 'token-neu');
});

test('#3529: auch das Aufraeumen haelt vor jeder Serie an', async () => {
  const { pauses } = await inPause(60, () => {}, { fields: { recurrence: ['RRULE:FREQ=WEEKLY'] } });
  assert.ok(pauses.length >= 60, `${pauses.length} Pausen bei 60 Serien`);
});

test('#3529: was in einer Atempause geloescht wird, legt der Rest des Abrufs nicht wieder an', async () => {
  await inPause(120, () => __test.queueEventDeletion(db, { external_calendar_id: 'gev-100', external_source: 'google', target_google_calendar_id: 'primary', calendar_ref_id: null }));
  assert.equal(mirrored('gev-100'), undefined);
  assert.ok(mirrored('gev-101'));
});

test('#3529: eine in der Atempause gewaehlte Standard-Person gilt fuer den Rest des Abrufs', async () => {
  const person = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').pluck().get();
  await inPause(120, () => {
    const ref = db.prepare("SELECT id FROM external_calendars WHERE source = 'google' AND external_id = 'primary'").pluck().get();
    writeDefaultAssignees(db, 'calendar', ref, [person]);
  });
  const assigned = (/** @type {string} */ id) => db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ?').pluck().all(mirrored(id).id);
  assert.deepEqual([assigned('gev-10'), assigned('gev-60')], [[], [person]]);
});

test('#3529: in einer Atempause abgewaehlt oder getrennt, kommt nichts mehr dazu und kein Token wird gesetzt', async () => {
  assert.equal((await inPause(120, () => __test.setCalendarEnabled(db, 'primary', false))).stored, 0);
  assert.equal(__test.getSyncToken(db, 'primary'), null);
  assert.equal(failedEvents(), null);
  await inPause(120, () => db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_refresh_token', 'andere')").run());
  assert.equal(mirrored('gev-50'), undefined);
  assert.equal(__test.getSyncToken(db, 'primary'), null);
  assert.equal(db.prepare("SELECT value FROM sync_config WHERE key = 'google_last_sync'").pluck().get(), undefined, 'der Lauf zaehlt nicht als gelungen');
});

test('#3529: ab- und gleich wieder angewaehlt, holt der naechste Lauf den ganzen Kalender', async () => {
  const offAndOn = () => { __test.setCalendarEnabled(db, 'primary', false); __test.setCalendarEnabled(db, 'primary', true); };
  await inPause(120, offAndOn);
  assert.equal(__test.getSyncToken(db, 'primary'), null, 'in einer Atempause');

  // Waehrend des Lesens: das Delta ist leer, die geloeschten Termine kaemen nie wieder.
  selectPrimary();
  const items = [inboundItem('gev-1')];
  const calendar = fakeInboundCalendar(items);
  await sync({ createCalendar: () => calendar });
  const { list } = calendar.events;
  calendar.events.list = async () => { offAndOn(); return { data: { items: [], nextSyncToken: 'token-delta' } }; };
  await sync({ createCalendar: () => calendar });
  assert.equal(__test.getSyncToken(db, 'primary'), null, 'waehrend des Lesens');
  calendar.events.list = list;
  await sync({ createCalendar: () => calendar });
  assert.ok(mirrored('gev-1'));
});

test('#3529: in einen waehrend des Laufs abgewaehlten Kalender laedt derselbe Lauf nichts mehr hoch', async () => {
  /** @type {any[]} */
  const inserted = [];
  await inPause(120, () => {
    __test.setCalendarEnabled(db, 'primary', false);
    insertLocalEventFor('primary');
  }, { extra: { insert: async (/** @type {any} */ p) => { inserted.push(p); return { data: { id: 'neu' } }; } } });
  assert.deepEqual(inserted, []);
});

test('#3529: eine Bearbeitung in der Atempause bleibt, und der Rest gehoert dem dann ersten Nutzer', async () => {
  await inPause(120, () => {
    insertGoogleEvent({ googleId: 'gev-100', title: 'Hier geaendert' });
    db.prepare("UPDATE calendar_events SET outbound_dirty = 1 WHERE external_calendar_id = 'gev-100'").run();
    db.prepare("INSERT INTO users (id, username, display_name, password_hash) VALUES (0, 'frueher', 'Frueher', 'x')").run();
  });
  assert.equal(mirrored('gev-100').title, 'Hier geaendert');
  assert.deepEqual([mirrored('gev-10').created_by, mirrored('gev-60').created_by], [1, 0]);
  db.prepare('DELETE FROM calendar_events').run();
  db.prepare('DELETE FROM users WHERE id = 0').run();
});

test('#3529: ein nachgeholter Einzeltermin laesst den Token stehen und traegt Kalender und Zone', async () => {
  const { calendar, run } = await givenUp();
  calendar.single.set(BROKEN.id, { ...inboundItem(BROKEN.id), start: { date: '2035-03-10' }, end: { date: '2035-03-11' } });
  await run();
  assert.equal(__test.getSyncToken(db, 'primary'), 'token-3529');
  const ref = /** @type {any} */ (db.prepare("SELECT id FROM external_calendars WHERE external_id = 'primary'").get()).id;
  assert.equal(mirrored(BROKEN.id).calendar_ref_id, ref);

  // Eine Serie ohne eigene Zone nimmt die des Kalenders, wie im normalen Abruf.
  selectPrimary();
  await sync({ createCalendar: () => fakeInboundCalendar([SERIES]) });
  const { tzid, start_datetime: start } = mirrored(SERIES.id);
  assert.equal(tzid, 'Europe/Berlin');
  const second = await givenUp(broken(SERIES));
  second.calendar.single.set(SERIES.id, SERIES);
  await second.run();
  assert.deepEqual([mirrored(SERIES.id).tzid, mirrored(SERIES.id).start_datetime], [tzid, start]);
});

test('#3529: ein Vermerk unter drei Versuchen bleibt nicht liegen, wenn Google den Termin nicht mehr schickt', async () => {
  selectPrimary();
  const items = [BROKEN];
  const calendar = fakeInboundCalendar(items);
  await sync({ createCalendar: () => calendar });
  items.length = 0;
  await sync({ createCalendar: () => calendar });
  assert.equal(failedEvents(), null);
  assert.equal(lastError(), null);
});

test('#3529: jeder Kalender fuehrt seine eigenen Vermerke, und ein Nachholen loescht nur im eigenen', async () => {
  selectPrimary();
  __test.setCalendarEnabled(db, 'fam@g', true, { name: 'Familie' });
  /** @type {Record<string, Record<string, any>[]>} */
  const byCalendar = { primary: [BROKEN], 'fam@g': [{ ...BROKEN, id: 'gev-fam' }] };
  const calendar = fakeInboundCalendar([]);
  const metas = /** @type {Record<string, any>} */ (writableCalendars(['primary', 'fam@g']));
  calendar.calendarList.get = async (/** @type {any} */ { calendarId }) => {
    if (!metas[calendarId]) throw Object.assign(new Error('backend'), { code: 503 });
    return { data: metas[calendarId] };
  };
  calendar.events.list = async (/** @type {any} */ { calendarId }) => ({ data: { items: byCalendar[calendarId], nextSyncToken: 't' } });
  for (let i = 0; i < 3; i++) await sync({ createCalendar: () => calendar });
  assert.deepEqual(failedEvents(), { primary: { [BROKEN.id]: 3 }, 'fam@g': { 'gev-fam': 3 } });
  assert.match(String(lastError()), /^2 event/);

  // Bei Google von "primary" nach "fam@g" verschoben; "primary" antwortet einzeln mit 404.
  byCalendar.primary = [];
  byCalendar['fam@g'] = [inboundItem(BROKEN.id, 'Umgezogen')];
  calendar.single.set('gev-fam', { ...BROKEN, id: 'gev-fam' });
  const { get } = calendar.events;
  calendar.events.get = async () => { throw Object.assign(new Error('backend'), { code: 500 }); };
  await sync({ createCalendar: () => calendar });
  byCalendar['fam@g'] = [];
  calendar.events.get = get;
  delete metas.primary;
  await sync({ createCalendar: () => calendar });
  assert.ok(mirrored(BROKEN.id), 'ohne Kalenderangaben wird nichts geloescht');
  Object.assign(metas, writableCalendars(['primary']));
  await sync({ createCalendar: () => calendar });
  assert.equal(mirrored(BROKEN.id)?.title, 'Umgezogen', 'die Zeile gehoert dem anderen Kalender');
  assert.deepEqual(Object.keys(/** @type {any} */ (failedEvents())), ['fam@g']);
});

test('#3529: 410 und ein Status nur in der Antwort heissen auch "gibt es nicht mehr"', async () => {
  for (const err of [{ code: 410 }, { response: { status: 404 } }]) {
    const { calendar, run } = await givenUp();
    calendar.single.set(BROKEN.id, Object.assign(new Error('gone'), err));
    await run();
    assert.equal(failedEvents(), null);
  }
});

test('#3529: ein abgelehntes Token beim Nachholen heisst "neu verbinden", ein anderer Lesefehler zaehlt als Versuch', async () => {
  const { calendar, run } = await givenUp();
  __test.setReadonly(db, true);
  calendar.single.set(BROKEN.id, Object.assign(new Error('backend'), { code: 500 }));
  await run();
  assert.deepEqual(failedEvents(), { primary: { [BROKEN.id]: 4 } }, 'auch im Nur-Lese-Modus wird nachgeholt');
  calendar.single.set(BROKEN.id, Object.assign(new Error('invalid_grant'), { response: { data: { error: 'invalid_grant' } } }));
  await assert.rejects(run());
  assert.equal(__test.needsReauth(db), true);
});

test('#3529: Nachholen ueberschreibt keine wartende Bearbeitung und holt keinen hier geloeschten Termin zurueck', async () => {
  const { calendar, run } = await givenUp();
  __test.setReadonly(db, true);
  calendar.single.set(BROKEN.id, inboundItem(BROKEN.id, 'Von Google'));
  const { id } = insertGoogleEvent({ googleId: BROKEN.id, target: 'primary' });
  db.prepare("UPDATE calendar_events SET title = 'Hier geaendert', outbound_dirty = 1 WHERE id = ?").run(id);
  await run();
  assert.equal(mirrored(BROKEN.id).title, 'Hier geaendert');

  const again = await givenUp();
  again.calendar.single.set(BROKEN.id, inboundItem(BROKEN.id, 'Von Google'));
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: BROKEN.id, target: 'primary' }));
  db.prepare('DELETE FROM calendar_events').run();
  __test.setReadonly(db, true);
  await again.run();
  assert.equal(mirrored(BROKEN.id), undefined);
});

test('#3529: ein unlesbarer Vermerk wird beim Namen genannt, nicht als leer gelesen', async () => {
  const { run } = await givenUp();
  db.prepare("UPDATE sync_config SET value = '{x' WHERE key = 'google_failed_events'").run();
  await assert.rejects(run(), /google_failed_events is not readable/);
});

test('#3529: jeder Termin hat seine eigenen Versuche', async () => {
  selectPrimary();
  const items = [BROKEN];
  const calendar = fakeInboundCalendar(items);
  await sync({ createCalendar: () => calendar });
  await sync({ createCalendar: () => calendar });
  items.push({ ...BROKEN, id: 'gev-3529-late' });
  await sync({ createCalendar: () => calendar });
  assert.equal(__test.getSyncToken(db, 'primary') ?? null, null, 'der spaeter gescheiterte bekommt noch seine Versuche');
  assert.deepEqual(failedEvents(), { primary: { 'gev-3529-never': 3, 'gev-3529-late': 1 } });
});

test('#3529: Abwaehlen des Kalenders und Trennen nehmen die Vermerke mit', async () => {
  for (const leave of [() => __test.setCalendarEnabled(db, 'primary', false), () => { disconnect(db); }]) {
    selectPrimary();
    await sync({ createCalendar: () => fakeInboundCalendar([BROKEN]) });
    assert.ok(failedEvents());
    leave();
    assert.equal(failedEvents(), null);
  }
});

test('#3529: ohne Fehlschlag speichert der erste Lauf den syncToken wie bisher', async () => {
  reset();
  db.prepare('DELETE FROM google_calendar_selection').run();
  __test.setCalendarEnabled(db, 'primary', true, { name: 'Primary' });

  const calendar = fakeInboundCalendar([inboundItem('gev-3529-clean', 'Sauberer Termin')]);
  await sync({ createCalendar: () => calendar });

  assert.equal(__test.getSyncToken(db, 'primary'), 'token-3529');
});

// ── Bearbeitung während des Uploads (#1932) ─────────────────────────────────────
// Ein lokaler Termin mit Google-Ziel geht per `events.insert` hinaus. Wird er
// bearbeitet, während die Anfrage läuft, liegt bei Google der Stand von davor -
// und die Route merkt nichts vor, weil die Zeile noch lokal ist. Die Buchung muss
// deshalb selbst vergleichen, was hinausging und was jetzt in der Zeile steht.
// Alles über den echten sync() und den echten PUT; nur Google ist eine Attrappe,
// die festhält, was bei ihr liegt, und es auf Wunsch im Inbound zurückliefert.

function fakeGoogleHolding() {
  const held = new Map();
  const inserts = [];
  const patches = [];
  // Google liefert einen Zeitpunkt mit Versatz; der Kalender der Attrappe liegt in UTC.
  const asListed = (when) => (when?.dateTime && !/Z|[+-]\d\d:\d\d$/.test(when.dateTime)
    ? { ...when, dateTime: `${when.dateTime}Z` } : when);
  const state = { duringInsert: null, echo: false, patchFails: null };
  return {
    held, inserts, patches, state,
    calendarList: {
      get: async ({ calendarId }) => ({
        data: { accessRole: 'owner', timeZone: 'UTC', summary: calendarId, backgroundColor: '#4285F4' },
      }),
    },
    colors: { get: async () => ({ data: { event: {} } }) },
    events: {
      list: async () => ({
        data: {
          items: state.echo
            ? [...held.values()].map((item) => ({ ...item, start: asListed(item.start), end: asListed(item.end) }))
            : [],
          nextSyncToken: 'token-1932',
        },
      }),
      insert: async (params) => {
        inserts.push(params);
        const id = `created-1932-${inserts.length}`;
        held.set(id, { id, status: 'confirmed', ...params.requestBody });
        if (state.duringInsert) await state.duringInsert(params.requestBody.summary);
        return { data: { id } };
      },
      patch: async (params) => {
        patches.push(params);
        if (state.patchFails) throw state.patchFails;
        held.set(params.eventId, { ...held.get(params.eventId), ...params.requestBody });
        return { data: {} };
      },
      delete: async () => ({}),
    },
  };
}

/** Termin mit Google-Ziel, angelegt über die Route wie im Betrieb. */
async function createTargeted(title) {
  const res = await callRoute('POST', '/', {
    title, start_datetime: '2035-07-10T14:00', end_datetime: '2035-07-10T15:00', target_google_calendar_id: 'family',
  });
  assert.equal(res.status, 201);
  return (await res.json()).data;
}

const EDIT_1932 = { title: 'Neuer Titel', start_datetime: '2035-07-11T16:00', end_datetime: '2035-07-11T17:00' };

/** Lauf 1: `edited` wird in seinem eigenen events.insert bearbeitet, `untouched` nicht. */
async function uploadWithEditInFlight() {
  reset();
  setHouseholdZone(null);
  __test.setCalendarEnabled(db, 'family', true, { name: 'Family' });
  const edited    = await createTargeted('Alter Titel');
  const untouched = await createTargeted('Unberührt');
  const calendar  = fakeGoogleHolding();

  calendar.state.duringInsert = async (summary) => {
    if (summary === 'Alter Titel') await put(edited.id, EDIT_1932);
  };
  await sync({ createCalendar: () => calendar });
  calendar.state.duringInsert = null;

  return { calendar, edited, untouched, run: () => sync({ createCalendar: () => calendar }) };
}

test('#1932: ein während des Uploads bearbeiteter Termin wird Spiegel und bleibt als geändert vorgemerkt', async () => {
  const { calendar, edited, untouched } = await uploadWithEditInFlight();

  assert.deepEqual(calendar.inserts.map((p) => p.requestBody.summary).sort(), ['Alter Titel', 'Unberührt'],
    'hinaus ging der Stand von vor der Bearbeitung');
  const row = reload(edited.id);
  assert.equal(row.external_source, 'google');
  assert.equal(row.external_calendar_id, 'created-1932-1');
  assert.equal(row.title, 'Neuer Titel');
  assert.equal(row.outbound_dirty, 1, 'bei Google liegt der alte Stand, die Bearbeitung muss noch hinaus');
  assert.equal(row.outbound_attempts, 0);
  assert.equal(calendar.held.get('created-1932-1').summary, 'Alter Titel');

  const other = reload(untouched.id);
  assert.equal(other.external_source, 'google');
  assert.equal(other.outbound_dirty, 0, 'wer nicht bearbeitet wurde, ist ein sauberer Spiegel');
});

test('#1932: der nächste Lauf sendet genau einen Patch mit dem bearbeiteten Stand', async () => {
  const { calendar, edited, untouched, run } = await uploadWithEditInFlight();

  calendar.state.echo = true;
  await run();

  assert.equal(calendar.patches.length, 1, 'ein Patch, und keiner für den unberührten Termin');
  const [patch] = calendar.patches;
  assert.equal(patch.calendarId, 'family');
  assert.equal(patch.eventId, 'created-1932-1');
  assert.equal(patch.requestBody.summary, 'Neuer Titel');
  assert.equal(patch.requestBody.start.dateTime, '2035-07-11T16:00:00');
  assert.equal(patch.requestBody.end.dateTime, '2035-07-11T17:00:00');
  assert.equal(calendar.inserts.length, 2, 'nichts wird ein zweites Mal angelegt');

  const row = reload(edited.id);
  assert.equal(row.outbound_dirty, 0);
  assert.equal(row.title, 'Neuer Titel');
  assert.equal(reload(untouched.id).outbound_dirty, 0);

  await run();
  assert.equal(calendar.patches.length, 1, 'danach ist nichts mehr zu senden');
  assert.equal(reload(edited.id).title, 'Neuer Titel');
});

test('#1932: liefert der Inbound den angelegten Eintrag zurück, bevor der Patch durchgeht, bleibt die Bearbeitung', async () => {
  const { calendar, edited, run } = await uploadWithEditInFlight();
  const after = reload(edited.id);

  // Der Patch scheitert vorübergehend, der Inbound desselben Laufs liefert den
  // angelegten Eintrag im alten Stand.
  calendar.state.echo = true;
  calendar.state.patchFails = apiError(503);
  await run();

  const row = reload(edited.id);
  assert.equal(row.title, 'Neuer Titel', 'der alte Google-Stand überschreibt die Bearbeitung nicht');
  assert.equal(row.start_datetime, after.start_datetime);
  assert.equal(row.end_datetime, after.end_datetime);
  assert.equal(row.outbound_dirty, 1);
  assert.equal(calendar.patches.length, 1);
  assert.equal(calendar.held.get('created-1932-1').summary, 'Alter Titel', 'bei Google liegt weiter der alte Stand');

  calendar.state.patchFails = null;
  await run();
  assert.equal(calendar.patches.length, 2);
  assert.equal(calendar.held.get('created-1932-1').summary, 'Neuer Titel');
  assert.equal(reload(edited.id).outbound_dirty, 0);
  assert.equal(reload(edited.id).title, 'Neuer Titel');
});

test('#1932: ohne Bearbeitung während des Uploads wird sauber gebucht und nichts gepatcht', async () => {
  reset();
  setHouseholdZone(null);
  __test.setCalendarEnabled(db, 'family', true, { name: 'Family' });
  const event    = await createTargeted('Ohne Bearbeitung');
  const calendar = fakeGoogleHolding();

  await sync({ createCalendar: () => calendar });
  const row = reload(event.id);
  assert.equal(row.external_source, 'google');
  assert.equal(row.outbound_dirty, 0);

  calendar.state.echo = true;
  await sync({ createCalendar: () => calendar });
  assert.equal(calendar.inserts.length, 1);
  assert.deepEqual(calendar.patches, [], 'kein Patch für einen Termin, der so bei Google liegt, wie er hinausging');
  assert.equal(reload(event.id).outbound_dirty, 0);
  assert.equal(reload(event.id).title, 'Ohne Bearbeitung');
});

test('#1932: eine Bearbeitung ausserhalb der gespiegelten Felder merkt nichts vor', async () => {
  reset();
  setHouseholdZone(null);
  __test.setCalendarEnabled(db, 'family', true, { name: 'Family' });
  const event    = await createTargeted('Nur intern geändert');
  const calendar = fakeGoogleHolding();

  calendar.state.duringInsert = () => put(event.id, { assigned_to: 1 });
  await sync({ createCalendar: () => calendar });

  const row = reload(event.id);
  assert.equal(row.external_source, 'google');
  assert.equal(row.assigned_to, 1, 'die Bearbeitung ist angekommen');
  assert.equal(row.outbound_dirty, 0, 'die Zuweisung geht nicht zu Google, also ist nichts nachzusenden');
});

// ── #2019: ein von Google abgelehntes oder rotiertes Refresh-Token ─────────────
// Gefahren über den ECHTEN OAuth2-Client aus loadAuthorizedClient(); ersetzt ist
// nur sein Transport zum Token-Endpunkt. So laufen Refresh, 'tokens'-Ereignis
// und Fehler genau wie in der Produktion, ohne Netz.
const { google } = await import('googleapis');
const { getStatus } = await import('../server/services/google-calendar.js');
const { queueDeletion } = await import('../server/services/calendar-outbound.js');

const OAUTH_ENV = {
  GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: 'test-client-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost/api/v1/calendar/google/callback',
};

/** Der echte Client mit abgelaufenem Access-Token; `answer` ersetzt den Token-Endpunkt. */
function realClient(answer) {
  const saved = Object.fromEntries(Object.keys(OAUTH_ENV).map((k) => [k, process.env[k]]));
  Object.assign(process.env, OAUTH_ENV);
  try {
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_token_expiry', '1')").run();
    const client = __test.loadAuthorizedClient(db);
    client.tokenRequests = 0;
    client.transporter.request = async (opts) => { client.tokenRequests++; return answer(opts); };
    return client;
  } finally {
    // Die Suite verlässt sich darauf, dass die Routen ohne Credentials keinen Client bauen.
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

function cfg(key) {
  return db.prepare('SELECT value FROM sync_config WHERE key = ?').get(key)?.value ?? null;
}

test('#2019: invalid_grant meldet "neu verbinden", verbraucht keine Vormerkung und pausiert den Sync', async () => {
  reset();
  __test.setCalendarEnabled(db, 'primary', true, { name: 'Primary' });
  queueDeletion(db, { source: 'google', calendarExternalId: 'primary', eventExternalId: 'gev-2019' });
  assert.equal(tombstones().length, 1);

  const client = realClient(() => {
    // So meldet gaxios die Ablehnung am Token-Endpunkt.
    const err = new Error('invalid_grant');
    err.response = { status: 400, config: {}, data: { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' } };
    throw err;
  });
  let built = 0;
  const createCalendar = () => { built++; return google.calendar({ version: 'v3', auth: client }); };

  await assert.rejects(sync({ createCalendar }), (err) => err.reauthRequired === true);

  const status = getStatus(db);
  assert.equal(status.connected, true, 'die Tokens stehen noch');
  assert.equal(status.needsReauth, true, 'die Karte sagt "neu verbinden" statt verbunden');
  assert.match(status.lastError, /Reconnect required/);
  assert.equal(tombstones().length, 1,
    'die Löschung wartet auf das neue Token - invalid_grant kommt als 400 und darf sie nicht verwerfen');

  // Weitere Läufe greifen nicht mehr zu: kein Client, keine Anfrage an Google.
  const requestsBefore = client.tokenRequests;
  queueDeletion(db, { source: 'google', calendarExternalId: 'primary', eventExternalId: 'gev-2019-b' });
  await assert.rejects(sync({ createCalendar }), (err) => err.reauthRequired === true);
  assert.deepEqual(await flushOutbound({ createCalendar }), { deleted: 0, updated: 0 });
  assert.equal(built, 1, 'nach der Ablehnung baut weder Sync noch Sofortversuch einen Client');
  assert.equal(client.tokenRequests, requestsBefore);
  assert.equal(tombstones().length, 2);

  disconnect(db);
  assert.equal(cfg('google_needs_reauth'), null, 'Trennen nimmt den Zustand mit');
});

test('#2019: ein von Google rotiertes Refresh-Token ersetzt das gespeicherte', async () => {
  reset();
  const client = realClient(() => ({
    data: { access_token: 'a-new', refresh_token: 'r-rotated', expires_in: 3600 },
  }));
  await client.getAccessToken();
  assert.equal(client.tokenRequests, 1, 'der Refresh lief über den Token-Endpunkt');
  assert.equal(cfg('google_access_token'), 'a-new');
  assert.equal(cfg('google_refresh_token'), 'r-rotated');

  // Ohne refresh_token in der Antwort bleibt das gespeicherte stehen.
  const plain = realClient(() => ({ data: { access_token: 'a-third', expires_in: 3600 } }));
  await plain.getAccessToken();
  assert.equal(cfg('google_access_token'), 'a-third');
  assert.equal(cfg('google_refresh_token'), 'r-rotated');
});

// Codex-Runde 1 auf #2029: die Kalenderliste läuft ohne die Sperre 'google' -
// vom Terminformular (sync-targets) und von der Kalenderauswahl aus.
const { listCalendars } = await import('../server/services/google-calendar.js');

/** Ersetzt den Refresh JEDES OAuth2-Clients, auch des intern gebauten. */
async function withRefresh(answer, fn) {
  const proto = google.auth.OAuth2.prototype;
  const original = proto.refreshTokenNoCache;
  const saved = Object.fromEntries(Object.keys(OAUTH_ENV).map((k) => [k, process.env[k]]));
  const calls = { n: 0 };
  proto.refreshTokenNoCache = async function refreshStub(token) { calls.n++; return answer(token); };
  Object.assign(process.env, OAUTH_ENV);
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_token_expiry', '1')").run();
  try {
    return await fn(calls);
  } finally {
    proto.refreshTokenNoCache = original;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
}

function invalidGrant() {
  const err = new Error('invalid_grant');
  err.response = { status: 400, config: {}, data: { error: 'invalid_grant' } };
  return err;
}

test('#2019: steht "neu verbinden", fragt die Kalenderliste Google nicht mehr', async () => {
  reset();
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_needs_reauth', '1')").run();
  await withRefresh(() => { throw invalidGrant(); }, async (calls) => {
    assert.deepEqual(await listCalendars(db), [], 'keine Ziele, bis neu verbunden ist');
    assert.equal(calls.n, 0, 'kein Refresh-Versuch bei Google');
  });
});

test('#2019: die Ablehnung eines inzwischen ersetzten Tokens hält die Verbindung nicht an', async () => {
  reset();
  await withRefresh(() => {
    // Während diese Anfrage läuft, speichert ein Refresh nebenan oder ein neues
    // OAuth ein anderes Token; Google lehnt das alte ab.
    db.prepare("UPDATE sync_config SET value = 'r-replaced' WHERE key = 'google_refresh_token'").run();
    throw invalidGrant();
  }, async (calls) => {
    await assert.rejects(listCalendars(db));
    assert.equal(calls.n, 1);
  });
  assert.equal(cfg('google_needs_reauth'), null, 'das gültige neue Token bleibt in Betrieb');
  assert.equal(getStatus(db).needsReauth, false);

  // Gegenstück: dasselbe mit dem noch gespeicherten Token hält an.
  await withRefresh(() => { throw invalidGrant(); }, async () => {
    await assert.rejects(listCalendars(db), (err) => err.reauthRequired === true);
  });
  assert.equal(cfg('google_needs_reauth'), '1');
});

// Codex-Runde 3 auf #2029: ein Lauf mit zwei Refreshes.
test('#2019: rotiert ein Lauf r1 -> r2 und lehnt Google dann r2 ab, steht "neu verbinden"', async () => {
  reset();
  // Ein aktivierter Kalender, damit der Lauf nach der Vorabprobe noch Google fragt.
  __test.setCalendarEnabled(db, 'primary', true, { name: 'Primary' });
  const sent = [];
  const client = realClient((opts) => {
    sent.push(new URLSearchParams(opts.data).get('refresh_token'));
    // Erster Refresh rotiert, mit einem Access-Token, das gleich wieder abläuft;
    // der zweite wird abgelehnt.
    if (sent.length === 1) return { data: { access_token: 'a2', refresh_token: 'r2', expires_in: 1 } };
    throw invalidGrant();
  });
  const createCalendar = () => google.calendar({ version: 'v3', auth: client });

  await assert.rejects(sync({ createCalendar }), (err) => err.reauthRequired === true);
  assert.deepEqual(sent, ['r', 'r2'], 'der zweite Refresh lief mit dem rotierten Token');
  assert.equal(cfg('google_refresh_token'), 'r2');
  assert.equal(cfg('google_needs_reauth'), '1', 'abgelehnt wurde das gespeicherte Token');
});

test('#2019: lehnt Google r1 ab, während schon r3 gespeichert ist, bleibt die Verbindung (Sync-Weg)', async () => {
  reset();
  const client = realClient(() => {
    db.prepare("UPDATE sync_config SET value = 'r3' WHERE key = 'google_refresh_token'").run();
    throw invalidGrant();
  });
  await assert.rejects(sync({ createCalendar: () => google.calendar({ version: 'v3', auth: client }) }),
    (err) => err.reauthRequired !== true);
  assert.equal(cfg('google_needs_reauth'), null);
  assert.equal(cfg('google_refresh_token'), 'r3');
});

// Codex-Runde 4 auf #2029: Refreshes laufen single-flight.
test('#2019: zwei gleichzeitige Kalenderlisten teilen sich EINEN Refresh', async () => {
  reset();
  let open;
  const gate = new Promise((r) => { open = r; });
  await withRefresh(async () => { await gate; throw invalidGrant(); }, async (calls) => {
    const first  = listCalendars(db);
    const second = listCalendars(db);
    await new Promise((r) => setImmediate(r));
    open();
    await assert.rejects(first);
    await assert.rejects(second);
    assert.equal(calls.n, 1, 'ein Refresh-Request für beide');
  });
});

test('#2019: ein gelungener Refresh der aktuellen Generation nimmt "neu verbinden" zurück', async () => {
  reset();
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_needs_reauth', '1')").run();
  const client = realClient(() => ({ data: { access_token: 'a-ok', expires_in: 3600 } }));
  await client.getAccessToken();
  assert.equal(cfg('google_needs_reauth'), null);
  assert.equal(getStatus(db).needsReauth, false);
});

test('#2019: GET /google/calendars meldet ein abgelehntes Token mit eigenem Grund', async () => {
  reset();
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_needs_reauth', '1')").run();
  const res = await callRoute('GET', '/google/calendars');
  assert.equal(res.status, 409);
  assert.equal((await res.json()).reason, 'google_reauth_required');
});

// Guard (#2019): JEDE Google-Route des Kalender-Routers ist eingeordnet. Wer
// Google anspricht oder einen Sync anstößt, meldet ein abgelehntes Token als 409
// mit Grund; wer es nicht tut, steht mit Begründung in der zweiten Liste. Eine
// neue /google/-Route in keiner der beiden ist rot.
const GOOGLE_ROUTES_REACHING_GOOGLE = {
  'GET /google/calendars': null,
  'PATCH /google/calendars': { calendarId: 'primary', enabled: true },
  'POST /google/sync': {},
};
const GOOGLE_ROUTES_LOCAL_ONLY = {
  'GET /google/auth': 'baut nur die OAuth-Adresse',
  'GET /google/callback': 'Weiterleitung zurück in die Einstellungen; das neue Token löscht den Marker vor dem Sync',
  'GET /google/status': 'liest sync_config',
  'DELETE /google/disconnect': 'löscht lokal',
  'DELETE /google/mirrored-events': 'löscht lokal',
  'PUT /google/readonly': 'Schalter in sync_config',
};

function routesOf(router, prefix = '') {
  const found = [];
  for (const layer of router.stack ?? []) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) {
        found.push(`${method.toUpperCase()} ${prefix}${layer.route.path}`);
      }
    } else if (layer.handle?.stack) {
      found.push(...routesOf(layer.handle, prefix));
    }
  }
  return found;
}

test('#2019: jede Google-Route ist eingeordnet, und jede, die Google anspricht, meldet ein abgelehntes Token als 409', async () => {
  const google = [...new Set(routesOf(calendarRouter).filter((r) => r.split(' ')[1].startsWith('/google/')))].sort();
  assert.ok(google.length >= 9, `zu wenige Google-Routen gefunden (${google.length}) - die Aufzählung greift nicht`);
  assert.deepEqual(google,
    [...Object.keys(GOOGLE_ROUTES_REACHING_GOOGLE), ...Object.keys(GOOGLE_ROUTES_LOCAL_ONLY)].sort(),
    'eine Google-Route ist in keiner Liste (oder eine gelistete gibt es nicht mehr)');

  for (const [route, body] of Object.entries(GOOGLE_ROUTES_REACHING_GOOGLE)) {
    reset();
    db.prepare('DELETE FROM google_calendar_selection').run();
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_needs_reauth', '1')").run();
    const [method, path] = route.split(' ');
    const res = await callRoute(method, path, body ?? undefined);
    assert.equal(res.status, 409, `${route}: Status`);
    assert.equal((await res.json()).reason, 'google_reauth_required', `${route}: Grund`);
  }
  assert.deepEqual(__test.listSelection(db).filter((r) => r.enabled), [],
    'PATCH ändert bei abgelehntem Token die Auswahl nicht');
});

test('#2019: POST /google/sync meldet ein abgelehntes Token mit demselben Grund', async () => {
  reset();
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_needs_reauth', '1')").run();
  const res = await callRoute('POST', '/google/sync', {});
  assert.equal(res.status, 409);
  assert.equal((await res.json()).reason, 'google_reauth_required');
});

// Sicherheitsprüfung zu #2029: geteilt wird nur ein Refresh mit DEMSELBEN Token.
async function parallelRefresh(tokens) {
  let open;
  const gate = new Promise((r) => { open = r; });
  return withRefresh(async (token) => {
    await gate;
    return { tokens: { access_token: `access-for-${token}`, expiry_date: Date.UTC(2099, 0, 1) }, res: {} };
  }, async (calls) => {
    const clients = tokens.map((token) => {
      db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_refresh_token', ?)").run(token);
      return __test.loadAuthorizedClient(db);
    });
    const pending = clients.map((c) => c.getAccessToken());
    await new Promise((r) => setImmediate(r));
    open();
    const results = await Promise.all(pending);
    return { requests: calls.n, access: results.map((r) => r.token) };
  });
}

test('#2019: zwei Clients mit verschiedenen Tokens refreshen getrennt und bekommen je ihr Ergebnis', async () => {
  reset();
  const { requests, access } = await parallelRefresh(['r-old', 'r-other-account']);
  assert.equal(requests, 2, 'kein geteilter Refresh über Tokengrenzen');
  assert.deepEqual(access, ['access-for-r-old', 'access-for-r-other-account']);
});

test('#2019: zwei Clients mit demselben Token teilen sich einen Refresh', async () => {
  reset();
  const { requests, access } = await parallelRefresh(['r-same', 'r-same']);
  assert.equal(requests, 1);
  assert.deepEqual(access, ['access-for-r-same', 'access-for-r-same']);
});

// Codex-Runde 2 auf #2029.

test('#2019: invalid_grant aus einem einzelnen Patch verwirft die Änderung nicht und meldet "neu verbinden"', async () => {
  reset();
  const event = seedDirty({ title: 'Zahnarzt' });
  // Die Attrappe hat keinen Auth-Client: die Vorabprobe greift nicht, die
  // Ablehnung kommt erst aus dem Patch - wie bei einem widerrufenen Token,
  // dessen Access-Token lokal noch gültig aussah.
  const calendar = fakeCalendar({ calendars: writableCalendars(), onPatch: () => { throw invalidGrant(); } });

  await assert.rejects(flushOutbound({ createCalendar: () => calendar }), (err) => err.reauthRequired === true);
  assert.equal(calendar.patches.length, 1);
  assert.equal(reload(event.id).outbound_dirty, 1, 'die Änderung bleibt vorgemerkt');
  assert.equal(reload(event.id).outbound_attempts, 0, 'und verbraucht keinen Versuch');
  assert.equal(cfg('google_needs_reauth'), '1');
});

test('#2019: invalid_grant aus einer einzelnen Löschung verwirft den Tombstone nicht', async () => {
  reset();
  queueDeletion(db, { source: 'google', calendarExternalId: 'primary', eventExternalId: 'gev-2019-del' });
  const calendar = fakeCalendar({ onDelete: () => { throw invalidGrant(); } });

  await assert.rejects(flushOutbound({ createCalendar: () => calendar }), (err) => err.reauthRequired === true);
  assert.equal(tombstones().length, 1);
  assert.equal(tombstones()[0].attempts, 0);
  assert.equal(cfg('google_needs_reauth'), '1');
});

test('#2019: ein spätes tokens-Ereignis nach dem Trennen verbindet nicht wieder', () => {
  reset();
  const client = realClient(() => { throw new Error('unused'); });
  disconnect(db);
  client.emit('tokens', { access_token: 'late', refresh_token: 'r-late', expiry_date: 42 });
  assert.equal(getStatus(db).connected, false, 'getrennt bleibt getrennt');
  assert.equal(cfg('google_refresh_token'), null);
});

test('#2019: ein spätes tokens-Ereignis überschreibt die Tokens eines neuen Verbindens nicht', () => {
  reset();
  const client = realClient(() => { throw new Error('unused'); });
  db.prepare("UPDATE sync_config SET value = 'r-reconnected' WHERE key = 'google_refresh_token'").run();
  db.prepare("UPDATE sync_config SET value = 'a-reconnected' WHERE key = 'google_access_token'").run();
  client.emit('tokens', { access_token: 'late', refresh_token: 'r-late', expiry_date: 42 });
  assert.equal(cfg('google_refresh_token'), 'r-reconnected');
  assert.equal(cfg('google_access_token'), 'a-reconnected');
});

test('#2019: Neu verbinden mit einem anderen Konto nimmt die Kalender des alten aus der Auswahl', async () => {
  reset();
  __test.setCalendarEnabled(db, 'old-account-cal', true, { name: 'Alt' });
  __test.setCalendarEnabled(db, 'shared-cal', true, { name: 'Geteilt' });
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_needs_reauth', '1')").run();
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('google_failed_events', ?)")
    .run(JSON.stringify({ 'old-account-cal': { x: 3 }, 'shared-cal': { y: 1 } }));

  const proto = google.auth.OAuth2.prototype;
  const { getToken, request } = proto;
  const saved = Object.fromEntries(Object.keys(OAUTH_ENV).map((k) => [k, process.env[k]]));
  proto.getToken = async () => ({
    tokens: { access_token: 'a-other', refresh_token: 'r-other', expiry_date: Date.UTC(2099, 0, 1) },
  });
  // Die Kalenderliste des neu verbundenen Kontos: der geteilte Kalender ja, der alte nicht.
  proto.request = async () => ({ data: { items: [{ id: 'shared-cal', accessRole: 'owner' }, { id: 'other-own' }] } });
  Object.assign(process.env, OAUTH_ENV);
  try {
    const { handleCallback } = await import('../server/services/google-calendar.js');
    await handleCallback(db, 'code-2019');
  } finally {
    proto.getToken = getToken;
    proto.request = request;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }

  assert.deepEqual(__test.listSelection(db).map((r) => r.calendar_id).sort(), ['shared-cal'],
    'der Kalender des alten Kontos fällt, der weiter angebotene bleibt');
  assert.deepEqual(failedEvents(), { 'shared-cal': { y: 1 } }, 'und mit ihm sein Vermerk (#3529)');
  assert.equal(cfg('google_refresh_token'), 'r-other');
  assert.equal(cfg('google_needs_reauth'), null);
});

// ── Abgelöste Verbindung während eines laufenden Durchgangs (#2035) ────────────
// Neu verbinden (handleCallback) und Trennen laufen außerhalb der google-Sperre.
// Ein Sync oder Sofortversuch, der da gerade auf Google wartet, arbeitet mit dem
// Client der alten Verbindung weiter. Ab dem Wechsel darf er weder Google noch
// die Datenbank im Namen der neuen Verbindung anfassen.

function replaceRefreshToken(token) {
  db.prepare("UPDATE sync_config SET value = ? WHERE key = 'google_refresh_token'").run(token);
}

/** Sync-Attrappe, deren events.list auf `gate` wartet und dann `items` liefert. */
function gatedInboundCalendar(gate, items) {
  const base = syncCalendar({ calendars: writableCalendars(['primary']) });
  const lists = [];
  return {
    ...base,
    lists,
    events: {
      ...base.events,
      list: async (params) => {
        lists.push(params);
        await gate.promise;
        return { data: { items, nextSyncToken: 'sync-token-old-account' } };
      },
    },
  };
}

for (const [label, swap] of [
  ['neu verbunden', () => replaceRefreshToken('r-new')],
  ['getrennt', () => disconnect(db)],
]) {
  test(`#2035: ein Sync, während dessen ${label} wird, importiert nichts und bucht nichts`, async () => {
    reset();
    db.prepare('DELETE FROM google_calendar_selection').run();
    __test.setCalendarEnabled(db, 'primary', true, { name: 'Primary' });
    const gate = deferred();
    const calendar = gatedInboundCalendar(gate, [inboundItem('gev-old-account', 'Termin des alten Kontos')]);

    const running = sync({ createCalendar: () => calendar });
    await settle();
    assert.equal(calendar.lists.length, 1, 'der Lauf wartet auf events.list');
    swap();
    gate.resolve();
    await running;

    assert.equal(googleRows().length, 0, 'kein Termin aus der abgelösten Verbindung');
    assert.equal(__test.getSyncToken(db, 'primary') ?? null, null, 'kein syncToken der alten Verbindung');
    assert.equal(cfg('google_last_sync'), null, 'der abgebrochene Lauf zählt nicht als Sync');
    assert.equal(cfg('google_last_error'), null, 'und meldet der neuen Verbindung keinen Fehler');
  });
}

test('#2035: nach einem Neuverbinden schickt ein laufender Sync keine weiteren Vormerkungen an das alte Konto', async () => {
  reset();
  db.prepare('DELETE FROM google_calendar_selection').run();
  queueDeletion(db, { source: 'google', calendarExternalId: 'primary', eventExternalId: 'gev-2035-a' });
  queueDeletion(db, { source: 'google', calendarExternalId: 'primary', eventExternalId: 'gev-2035-b' });
  const gate = deferred();
  const calendar = syncCalendar({ onDelete: () => gate.promise });

  const running = sync({ createCalendar: () => calendar });
  await settle();
  assert.equal(calendar.deletes.length, 1, 'die erste Löschung hängt');
  replaceRefreshToken('r-new');
  gate.resolve();
  await running;

  assert.equal(calendar.deletes.length, 1, 'die zweite Löschung geht nicht mehr an das alte Konto');
  assert.equal(tombstones().length, 2, 'beide warten auf die neue Verbindung');
});

test('#2035: ein Sofortversuch hört nach einem Neuverbinden genauso auf', async () => {
  reset();
  queueDeletion(db, { source: 'google', calendarExternalId: 'primary', eventExternalId: 'gev-2035-c' });
  queueDeletion(db, { source: 'google', calendarExternalId: 'primary', eventExternalId: 'gev-2035-d' });
  const gate = deferred();
  const calendar = syncCalendar({ onDelete: () => gate.promise });

  const running = flushOutbound({ createCalendar: () => calendar });
  await settle();
  assert.equal(calendar.deletes.length, 1, 'die erste Löschung hängt');
  replaceRefreshToken('r-new');
  gate.resolve();

  assert.deepEqual(await running, { deleted: 0, updated: 0 });
  assert.equal(calendar.deletes.length, 1, 'die zweite Löschung geht nicht mehr an das alte Konto');
  assert.equal(tombstones().length, 2);
});

test('#2035: wird während des Auswahl-Abgleichs erneut verbunden, bleibt die Auswahl', async () => {
  reset();
  db.prepare('DELETE FROM google_calendar_selection').run();
  __test.setCalendarEnabled(db, 'cal-a', true, { name: 'A' });
  __test.setCalendarEnabled(db, 'cal-b', true, { name: 'B' });

  const proto = google.auth.OAuth2.prototype;
  const { getToken, request } = proto;
  const saved = Object.fromEntries(Object.keys(OAUTH_ENV).map((k) => [k, process.env[k]]));
  const gate = deferred();
  let listed = false;
  proto.getToken = async () => ({
    tokens: { access_token: 'a-second', refresh_token: 'r-second', expiry_date: Date.UTC(2099, 0, 1) },
  });
  // Die Liste des zweiten Kontos kennt cal-a und cal-b nicht; sie kommt aber erst,
  // nachdem schon ein drittes Konto verbunden ist.
  proto.request = async () => { listed = true; await gate.promise; return { data: { items: [{ id: 'other' }] } }; };
  Object.assign(process.env, OAUTH_ENV);
  try {
    const { handleCallback } = await import('../server/services/google-calendar.js');
    const callback = handleCallback(db, 'code-2035');
    await settle();
    assert.equal(listed, true, 'der Abgleich wartet auf die Kalenderliste');
    replaceRefreshToken('r-third');
    gate.resolve();
    await callback;
  } finally {
    proto.getToken = getToken;
    proto.request = request;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }

  assert.deepEqual(__test.listSelection(db).map((r) => r.calendar_id).sort(), ['cal-a', 'cal-b'],
    'die Liste eines abgelösten Kontos räumt die Auswahl des aktuellen nicht ab');
});

// ── Absagen für das ganze Konto (#2136) ─────────────────────────────────────────
// Ein Ratenlimit, ein Kontingent, ein 5xx oder ein Netzfehler sagt nichts über den
// einen Termin. Früher kostete jede solche Absage jeden wartenden Auftrag einen
// der fünf Versuche, und das bei jedem Sofortversuch, also je Bearbeitung: nach
// fünf fiel die Löschung (der Termin kam beim nächsten vollen Abgleich zurück),
// die Änderung und der Umzug erreichten Google nie. Jetzt warten sie ohne
// Versuch, und nach der ersten solchen Absage geht in diesem Durchgang keine
// Anfrage mehr an Google. Ein 403, der dem Termin gilt, zählt weiter.

const ACCOUNT_WIDE = [
  ['429', () => apiError(429, 'rateLimitExceeded')],
  ['503', () => apiError(503)],
  ['403 rateLimitExceeded', () => apiError(403, 'rateLimitExceeded')],
  ['403 userRateLimitExceeded', () => apiError(403, 'userRateLimitExceeded')],
  ['403 quotaExceeded', () => apiError(403, 'quotaExceeded')],
  ['Netzfehler', networkError],
];

const PER_ENTRY = [
  ['403 forbiddenForNonOrganizer', () => apiError(403, 'forbiddenForNonOrganizer')],
  ['403 ohne Grund', () => apiError(403)],
];

const PASSES = __test.MAX_OUTBOUND_ATTEMPTS + 1;

for (const [label, makeError] of ACCOUNT_WIDE) {
  test(`#2136: ${label} verwirft nach ${PASSES} Durchgängen keine Löschung`, async () => {
    reset();
    __test.queueEventDeletion(db, insertGoogleEvent({ googleId: `gev-wait-del-${label}`, target: 'primary' }));
    const calendar = fakeCalendar({ onDelete: () => { throw makeError(); } });
    for (let i = 0; i < PASSES; i++) await __test.processPendingDeletions(db, calendar);

    assert.equal(calendar.deletes.length, PASSES, 'jeder Durchgang fragt einmal');
    const rows = tombstones();
    assert.equal(rows.length, 1, 'die Löschung wartet, statt aufgegeben zu werden');
    assert.equal(rows[0].attempts, 0);
  });

  test(`#2136: ${label} verwirft nach ${PASSES} Durchgängen keine Änderung`, async () => {
    reset();
    const event = seedDirty({ title: 'Wartet' }, `gev-wait-chg-${label}`);
    const calendar = fakeCalendar({ calendars: writableCalendars(), onPatch: () => { throw makeError(); } });
    for (let i = 0; i < PASSES; i++) await __test.processPendingUpdates(db, calendar, {});

    assert.equal(calendar.patches.length, PASSES);
    const row = reload(event.id);
    assert.equal(row.outbound_dirty, 1, 'die Änderung wartet');
    assert.equal(row.outbound_attempts, 0);
  });

  test(`#2136: ${label} verwirft nach ${PASSES} Durchgängen keinen Umzug`, async () => {
    reset();
    const { before } = seedMove('primary', 'fam@g', `gev-wait-move-${label}`);
    const calendar = fakeCalendar({
      calendars: writableCalendars(['primary', 'fam@g']), onMove: () => { throw makeError(); },
    });
    for (let i = 0; i < PASSES; i++) await __test.processPendingUpdates(db, calendar, {});

    assert.equal(calendar.moves.length, PASSES);
    const row = reload(before.id);
    assert.equal(row.outbound_move_to, 'fam@g', 'der Umzug wartet');
    assert.equal(row.outbound_attempts, 0);
  });

  test(`#2136: ${label} beim Metadaten-Abruf kostet keinen Versuch`, async () => {
    reset();
    const event = seedDirty({ title: 'Wartet auf Metadaten' }, `gev-wait-meta-${label}`);
    const calendar = failMeta(fakeCalendar({ calendars: writableCalendars() }), ['primary'], makeError);
    for (let i = 0; i < PASSES; i++) await __test.processPendingUpdates(db, calendar, {});

    assert.equal(calendar.patches.length, 0);
    const row = reload(event.id);
    assert.equal(row.outbound_dirty, 1, 'die Änderung gilt nicht als unschreibbar');
    assert.equal(row.outbound_attempts, 0);
  });
}

for (const [label, makeError] of PER_ENTRY) {
  test(`#2136: ${label} beendet Löschung, Änderung und Umzug nach dem fünften Versuch`, async () => {
    reset();
    __test.queueEventDeletion(db, insertGoogleEvent({ googleId: `gev-entry-del-${label}`, target: 'primary' }));
    const changed = seedDirty({ title: 'Fremder Organisator' }, `gev-entry-chg-${label}`);
    const { before: moved } = seedMove('primary', 'fam@g', `gev-entry-move-${label}`);
    const calendar = fakeCalendar({
      calendars: writableCalendars(['primary', 'fam@g']),
      onDelete: () => { throw makeError(); },
      onPatch:  () => { throw makeError(); },
      onMove:   () => { throw makeError(); },
    });
    for (let i = 0; i < __test.MAX_OUTBOUND_ATTEMPTS - 1; i++) {
      await __test.processPendingDeletions(db, calendar);
      await __test.processPendingUpdates(db, calendar, {});
    }
    assert.equal(tombstones().length, 1, 'Vorbedingung: bis zum letzten Versuch bleibt die Löschung');
    assert.equal(reload(changed.id).outbound_dirty, 1);
    assert.equal(reload(moved.id).outbound_move_to, 'fam@g');

    await __test.processPendingDeletions(db, calendar);
    await __test.processPendingUpdates(db, calendar, {});
    assert.equal(tombstones().length, 0, 'der fünfte Versuch beendet die Löschung');
    assert.equal(reload(changed.id).outbound_dirty, 0, 'und die Änderung');
    assert.equal(reload(moved.id).outbound_move_to, null, 'und den Umzug');
  });
}

test('#2136: nach einem 429 geht keine zweite Löschung des Durchgangs hinaus', async () => {
  reset();
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'gev-stop-del-1', target: 'primary' }));
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'gev-stop-del-2', target: 'primary' }));
  const calendar = fakeCalendar({ onDelete: () => { throw apiError(429, 'rateLimitExceeded'); } });
  await __test.processPendingDeletions(db, calendar);

  assert.equal(calendar.deletes.length, 1, 'die zweite wartende Löschung fragt nicht mehr');
  assert.deepEqual(tombstones().map((r) => r.attempts), [0, 0]);
});

test('#2136: nach einem 429 geht keine zweite Änderung des Durchgangs hinaus', async () => {
  reset();
  const first  = seedDirty({ title: 'Erste' }, 'gev-stop-chg-1');
  const second = seedDirty({ title: 'Zweite' }, 'gev-stop-chg-2');
  const calendar = fakeCalendar({
    calendars: writableCalendars(), onPatch: () => { throw apiError(429, 'rateLimitExceeded'); },
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.patches.length, 1, 'die zweite wartende Änderung im selben Kalender fragt nicht mehr');
  for (const event of [first, second]) {
    const row = reload(event.id);
    assert.equal(row.outbound_dirty, 1);
    assert.equal(row.outbound_attempts, 0);
  }
});

test('#2136: nach einem 503 beim Umzug geht kein zweiter Umzug des Durchgangs hinaus', async () => {
  reset();
  seedMove('primary', 'fam@g', 'gev-stop-move-1');
  seedMove('primary', 'fam@g', 'gev-stop-move-2');
  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g']), onMove: () => { throw apiError(503); },
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.moves.length, 1);
  assert.equal(calendar.patches.length, 0);
});

test('#2136: ein Ratenlimit beim Metadaten-Abruf hält auch die Termine anderer Kalender an', async () => {
  reset();
  seedDirty({ title: 'In primary' }, 'gev-stop-meta-1');
  const other = insertGoogleEvent({ googleId: 'gev-stop-meta-2', target: 'fam@g' });
  db.prepare("UPDATE calendar_events SET title = 'In fam' WHERE id = ?").run(other.id);
  __test.markEventOutbound(db, other, reload(other.id));
  const calendar = failMeta(
    fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g']) }), ['primary'],
    () => apiError(403, 'userRateLimitExceeded'),
  );
  await __test.processPendingUpdates(db, calendar, {});

  assert.deepEqual(calendar.metaCalls, ['primary'], 'fam@g wird in diesem Durchgang nicht mehr gefragt');
  assert.equal(calendar.patches.length, 0);
  assert.equal(reload(other.id).outbound_dirty, 1);
});

test('#2136: ein Umzug, dessen Ziel während der Absage wechselt, hält den Durchgang trotzdem an', async () => {
  reset();
  offer('primary', 'fam@g', 'work@g');
  const event = seedMirrored('gev-stop-move-retarget');
  await put(event.id, { target_google_calendar_id: 'fam@g' });
  const later = seedDirty({ title: 'Danach' }, 'gev-stop-move-later');
  const calendar = fakeCalendar({
    calendars: writableCalendars(['primary', 'fam@g', 'work@g']),
    onMove: async () => {
      await put(event.id, { target_google_calendar_id: 'work@g' });
      throw apiError(429, 'rateLimitExceeded');
    },
  });
  await __test.processPendingUpdates(db, calendar, {});

  assert.equal(calendar.moves.length, 1);
  assert.equal(calendar.patches.length, 0, 'die wartende Änderung danach fragt nicht mehr');
  assert.equal(reload(later.id).outbound_dirty, 1);
});

test('#2136: der Sofortversuch teilt den Stopp zwischen Löschen und Ändern', async () => {
  reset();
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'gev-stop-flush-del', target: 'primary' }));
  const changed = seedDirty({ title: 'Wartet nach der Löschung' }, 'gev-stop-flush-chg');
  const calendar = syncCalendar({
    calendars: writableCalendars(), onDelete: () => { throw apiError(429, 'rateLimitExceeded'); },
  });
  await flushOutbound({ createCalendar: () => calendar });

  assert.equal(calendar.deletes.length, 1);
  assert.equal(calendar.metaCalls.length, 0, 'nach dem 429 fragt der Durchgang Google nicht mehr');
  assert.equal(calendar.patches.length, 0);
  assert.equal(tombstones()[0].attempts, 0);
  assert.equal(reload(changed.id).outbound_attempts, 0);
});

test('#2136: der Sync-Lauf teilt den Stopp zwischen Löschen und Ändern', async () => {
  reset();
  db.prepare('DELETE FROM google_calendar_selection').run();
  __test.queueEventDeletion(db, insertGoogleEvent({ googleId: 'gev-stop-sync-del', target: 'primary' }));
  seedDirty({ title: 'Wartet im Sync' }, 'gev-stop-sync-chg');
  const calendar = syncCalendar({
    calendars: writableCalendars(), onDelete: () => { throw apiError(503); },
  });
  await sync({ createCalendar: () => calendar });

  assert.equal(calendar.deletes.length, 1);
  assert.equal(calendar.patches.length, 0, 'nach dem 503 geht im selben Lauf keine Änderung hinaus');
  assert.equal(tombstones()[0].attempts, 0);
});

// ── Sofortversuch für einen neuen Termin (#2565) ────────────────────────────────

test('#2565: ein neuer Termin mit Google-Ziel geht mit dem Sofortversuch hinauf, nicht erst mit dem Lauf', async () => {
  reset();
  __test.setCalendarEnabled(db, 'family', true, { name: 'Family' });
  const id = insertLocalEventFor('family');

  const calendar = fakeSyncCalendar('Europe/Berlin');
  await flushOutbound({ createCalendar: () => calendar });

  assert.equal(calendar.inserts.length, 1, 'der Sofortversuch hat den neuen Termin nicht angelegt');
  assert.equal(calendar.inserts[0].calendarId, 'family');
  assert.equal(reload(id).external_source, 'google', 'der Upload wurde nicht gebucht');
  assert.equal(reload(id).external_calendar_id, 'created-1');

  // Der nächste Lauf legt ihn nicht ein zweites Mal an.
  await sync({ createCalendar: () => calendar });
  assert.equal(calendar.inserts.length, 1, 'der Lauf hat den Termin noch einmal angelegt');
});

test('#2565: im Nur-Lesen-Modus legt auch der Sofortversuch keinen Termin an', async () => {
  reset();
  __test.setCalendarEnabled(db, 'family', true, { name: 'Family' });
  const id = insertLocalEventFor('family');
  __test.setReadonly(db, true);
  try {
    const calendar = fakeSyncCalendar('Europe/Berlin');
    await flushOutbound({ createCalendar: () => calendar });
    assert.equal(calendar.inserts.length, 0, 'im Nur-Lesen-Modus ging ein Termin hinaus');
    assert.equal(reload(id).external_source, 'local');
  } finally {
    __test.setReadonly(db, false);
  }
});

// ── Verbindung je Lauf (Strang 4S, S-E3) ────────────────────────────────────────
// Ein Restore tauscht die Datenbank hinter db.get(). Der naechste Lauf muss die
// neue lesen; ein Dienst, der die erste Verbindung behielte, schriebe in die
// geschlossene alte (oder hier: in die Datenbank der uebrigen Tests).
/** @type {Array<[string, (createCalendar: any) => Promise<unknown>]>} */
const swapRuns = [
  ['sync()', (createCalendar) => sync({ createCalendar })],
  ['flushOutbound()', (createCalendar) => flushOutbound({ createCalendar })],
];
for (const [name, run] of swapRuns) {
  test(`4S: ${name} nach dem Wechsel der Datenbank lädt hoch und bucht in die neue`, async () => {
    // Dieselbe Treiberklasse wie die laufende Verbindung, ohne zweiten Import.
    const Database = /** @type {any} */ (db).constructor;
    const swapped = new Database(':memory:');
    swapped.pragma('foreign_keys = ON');
    dbmod.migrate(swapped);
    try {
      swapped.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('swap','Swap','x','admin')").run();
      swapped.prepare("INSERT INTO sync_config (key, value) VALUES ('google_access_token','a'), ('google_refresh_token','r')").run();
      const event = swapped.prepare(`
        INSERT INTO calendar_events
          (title, start_datetime, end_datetime, all_day, external_source, target_google_calendar_id, created_by)
        VALUES ('Nach dem Restore', '2035-07-10T14:00', '2035-07-10T15:00', 0, 'local', 'swap-cal', 1)
      `).run().lastInsertRowid;
      dbmod._setTestDatabase(swapped);
      __test.setCalendarEnabled(swapped, 'swap-cal', true, { name: 'Neu' });

      const calendar = fakeSyncCalendar('Europe/Berlin');
      /** @type {unknown[]} */
      const handed = [];
      await run((/** @type {unknown} */ conn) => { handed.push(conn); return calendar; });
      assert.ok(handed.length > 0 && handed.every((conn) => conn === swapped), 'der Client entsteht aus der Verbindung des Laufs');
      assert.equal(calendar.inserts.length, 1, 'der Termin der neuen Datenbank ging hinaus');
      assert.equal(calendar.inserts[0].calendarId, 'swap-cal');
      const row = swapped.prepare('SELECT external_source, external_calendar_id FROM calendar_events WHERE id = ?').get(event);
      assert.equal(row.external_source, 'google', 'der Upload ist in der neuen Datenbank gebucht');
      assert.equal(row.external_calendar_id, 'created-1');
    } finally {
      dbmod._resetTestDatabase();
      swapped.close();
    }
  });
}

test('4S: ein abgelaufener syncToken (410) wird verworfen, der naechste Lauf gleicht voll ab', async () => {
  reset();
  __test.setCalendarEnabled(db, 'family', true, { name: 'Family' });
  db.prepare("UPDATE google_calendar_selection SET sync_token = 'stale' WHERE calendar_id = 'family'").run();
  const calendar = fakeSyncCalendar('Europe/Berlin');
  /** @type {any[]} */
  const lists = [];
  calendar.events.list = /** @type {any} */ (async (/** @type {any} */ params) => {
    lists.push(params);
    if (params.syncToken) throw apiError(410);
    return { data: { items: [], nextSyncToken: 'fresh' } };
  });
  const token = () => db.prepare("SELECT sync_token FROM google_calendar_selection WHERE calendar_id = 'family'").get().sync_token;
  await sync({ createCalendar: /** @type {any} */ (() => calendar) });
  assert.equal(token(), null, 'der abgelehnte Token ist verworfen');
  await sync({ createCalendar: /** @type {any} */ (() => calendar) });
  assert.deepEqual(lists.map((p) => p.syncToken ?? null), ['stale', null], 'danach ein voller Abgleich ohne Token');
  assert.equal(token(), 'fresh');
});

// ── #3762: EXDATEs fuer geloeschte Vorkommen an Google senden ───────────────────

function setHouseholdTz(/** @type {string|null} */ tz) {
  if (tz === null) db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
  else db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('household_timezone', ?)").run(tz);
}

function insertException(/** @type {number} */ eventId, /** @type {string} */ key) {
  db.prepare('INSERT OR IGNORE INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)').run(eventId, key);
}

/** @param {Record<string, any>} fields */
function insertLocalSeries(fields = {}) {
  const f = {
    title: 'Wochentermin',
    start_datetime: '2035-03-03T09:00',
    end_datetime: '2035-03-03T10:00',
    all_day: 0,
    recurrence_rule: 'FREQ=WEEKLY;COUNT=4',
    tzid: null,
    target_google_calendar_id: 'family',
    series_authored: 1,
    ...fields,
  };
  const r = db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, all_day, recurrence_rule, tzid,
       external_source, target_google_calendar_id, series_authored, created_by)
    VALUES (@title, @start_datetime, @end_datetime, @all_day, @recurrence_rule, @tzid,
       'local', @target_google_calendar_id, @series_authored, 1)
  `).run(f);
  return reload(r.lastInsertRowid);
}

test('#3762: Upload und spaeteres Update einer eigenen Wochenserie senden und behalten EXDATE', async () => {
  reset();
  setHouseholdTz('Europe/Berlin');
  try {
    __test.setCalendarEnabled(db, 'family', true, { name: 'Family' });
    const series = insertLocalSeries({ recurrence_rule: 'FREQ=WEEKLY;COUNT=4' });
    insertException(series.id, '2035-03-10T09:00:00');

    // Direkter Aufruf wie im Ticket gemessen.
    assert.deepEqual(
      /** @type {any} */ (__test.localEventToGoogle(db, series)).recurrence,
      ['RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE;TZID=Europe/Berlin:20350310T090000'],
    );

    // 1. Erst-Upload (events.insert).
    const calendar = fakeSyncCalendar('Europe/Berlin');
    await flushOutbound({ createCalendar: /** @type {any} */ (() => calendar) });
    assert.equal(calendar.inserts.length, 1);
    assert.deepEqual(
      calendar.inserts[0].requestBody.recurrence,
      ['RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE;TZID=Europe/Berlin:20350310T090000'],
    );

    // 2. Inbound-Echo bringt denselben Tag noch einmal als YYYY-MM-DD (exdatesOf)
    // und setzt series_authored u. U. auf 0 (Google liefert Offset-Zeitstempel).
    const calRefId = __test.upsertExternalCalendar(db, 'google', 'family', 'Family', '#4285F4');
    __test.upsertGoogleEvents(db, [{
      id: 'created-1',
      status: 'confirmed',
      summary: 'Wochentermin',
      start: { dateTime: '2035-03-03T09:00:00+01:00', timeZone: 'Europe/Berlin' },
      end: { dateTime: '2035-03-03T10:00:00+01:00', timeZone: 'Europe/Berlin' },
      recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE;TZID=Europe/Berlin:20350310T090000'],
    }], calRefId, '#4285F4', {}, { calTimeZone: 'Europe/Berlin' });

    // 3. Spaetere Bearbeitung in Yuvomi (events.patch) darf das EXDATE weder
    // verlieren noch doppelt senden.
    db.prepare("UPDATE calendar_events SET title = 'Wochentermin neu', outbound_dirty = 1 WHERE id = ?").run(series.id);
    /** @type {any[]} */
    const patches = [];
    const patchCal = fakeSyncCalendar('Europe/Berlin');
    patchCal.events.patch = /** @type {any} */ (async (/** @type {any} */ params) => {
      patches.push(params);
      return { data: {} };
    });
    await __test.processPendingUpdates(db, /** @type {any} */ (patchCal), {});
    assert.equal(patches.length, 1);
    assert.deepEqual(
      patches[0].requestBody.recurrence,
      ['RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE;TZID=Europe/Berlin:20350310T090000'],
    );
  } finally {
    setHouseholdTz(null);
  }
});

test('#3762: Ganztags-Serie sendet sortierte, deduplizierte EXDATE;VALUE=DATE-Eintraege', () => {
  reset();
  setHouseholdTz('Europe/Berlin');
  try {
    const series = insertLocalSeries({
      all_day: 1,
      start_datetime: '2035-03-03',
      end_datetime: '2035-03-03',
      recurrence_rule: 'FREQ=WEEKLY;COUNT=5',
    });
    insertException(series.id, '2035-03-24');
    insertException(series.id, '2035-03-10');
    assert.deepEqual(
      /** @type {any} */ (__test.localEventToGoogle(db, series)).recurrence,
      ['RRULE:FREQ=WEEKLY;COUNT=5', 'EXDATE;VALUE=DATE:20350310,20350324'],
    );
  } finally {
    setHouseholdTz(null);
  }
});

test('#3762: getimte EXDATEs beachten Zeitzone, UTC und DST-Wechsel und sind sortiert', () => {
  reset();
  // 1. Europe/Berlin ueber Fruehjahrs-Umstellung (2035-03-25): Wanduhr bleibt 09:00.
  setHouseholdTz('Europe/Berlin');
  try {
    const berlin = insertLocalSeries({
      start_datetime: '2035-03-18T09:00',
      end_datetime: '2035-03-18T10:00',
      recurrence_rule: 'FREQ=WEEKLY;COUNT=4',
      tzid: 'Europe/Berlin',
    });
    // Winter (08:00Z) und Sommer (07:00Z) in umgekehrter Einfuegereihenfolge.
    insertException(berlin.id, '2035-04-01T07:00:00Z');
    insertException(berlin.id, '2035-03-25T07:00:00Z');
    assert.deepEqual(
      /** @type {any} */ (__test.localEventToGoogle(db, berlin, {}, 'Europe/Berlin')).recurrence,
      ['RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE;TZID=Europe/Berlin:20350325T090000,20350401T090000'],
    );

    // Fruehjahrs-Luecke (2035-03-25T02:30 gibt es in Berlin nicht -> 03:30 CEST).
    const gap = insertLocalSeries({
      start_datetime: '2035-03-18T02:30',
      end_datetime: '2035-03-18T03:00',
      recurrence_rule: 'FREQ=WEEKLY;COUNT=3',
      tzid: 'Europe/Berlin',
    });
    insertException(gap.id, '2035-03-25');
    assert.deepEqual(
      /** @type {any} */ (__test.localEventToGoogle(db, gap, {}, 'Europe/Berlin')).recurrence,
      ['RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE;TZID=Europe/Berlin:20350325T033000'],
    );

    // Herbst-Doppelstunde (2035-10-28T02:30 -> erstes Auftreten 00:30Z = 02:30 CEST).
    const fallBack = insertLocalSeries({
      start_datetime: '2035-10-21T02:30',
      end_datetime: '2035-10-21T03:00',
      recurrence_rule: 'FREQ=WEEKLY;COUNT=3',
      tzid: 'Europe/Berlin',
    });
    insertException(fallBack.id, '2035-10-28T00:30:00Z');
    assert.deepEqual(
      /** @type {any} */ (__test.localEventToGoogle(db, fallBack, {}, 'Europe/Berlin')).recurrence,
      ['RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE;TZID=Europe/Berlin:20351028T023000'],
    );

    // UTC-Zielkalender nutzt UTC-Stempel mit Z statt TZID=UTC.
    const utc = insertLocalSeries({
      start_datetime: '2035-03-03T10:00',
      end_datetime: '2035-03-03T11:00',
      recurrence_rule: 'FREQ=WEEKLY;COUNT=4',
    });
    insertException(utc.id, '2035-03-24T10:00:00');
    insertException(utc.id, '2035-03-10T10:00:00');
    assert.deepEqual(
      /** @type {any} */ (__test.localEventToGoogle(db, utc, {}, 'UTC')).recurrence,
      ['RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE:20350310T100000Z,20350324T100000Z'],
    );
  } finally {
    setHouseholdTz(null);
  }
});

test('#3762: Google-importiertes verschobenes Vorkommen wird NICHT als EXDATE gesendet', () => {
  reset();
  setHouseholdTz('Europe/Berlin');
  try {
    const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
    __test.upsertGoogleEvents(db, [
      seriesMaster('yoga', {
        recurrence: ['RRULE:FREQ=WEEKLY;COUNT=5'],
        start: { dateTime: '2035-03-03T18:00:00Z', timeZone: 'Europe/Berlin' },
        end: { dateTime: '2035-03-03T19:00:00Z', timeZone: 'Europe/Berlin' },
      }),
      // Verschobenes Vorkommen am 10.03. -> bleibt aktiv, darf kein EXDATE bekommen.
      occurrence('yoga', '20350310T180000Z', {
        summary: 'Yoga (verschoben)',
        start: { dateTime: '2035-03-11T18:00:00Z', timeZone: 'Europe/Berlin' },
        end: { dateTime: '2035-03-11T19:00:00Z', timeZone: 'Europe/Berlin' },
      }),
      // Abgesagtes Vorkommen am 17.03. -> kein Override-Termin, EXDATE bleibt erhalten.
      occurrence('yoga', '20350317T180000Z', { status: 'cancelled' }),
    ], calRefId, '#4285F4', {}, { calTimeZone: 'Europe/Berlin' });

    const master = googleRows().find((/** @type {any} */ r) => r.external_calendar_id === 'yoga');
    assert.deepEqual(exceptionDates(master.id), ['2035-03-10T18:00:00Z', '2035-03-17T18:00:00Z']);
    assert.deepEqual(
      /** @type {any} */ (__test.localEventToGoogle(db, master, {}, 'Europe/Berlin')).recurrence,
      ['RRULE:FREQ=WEEKLY;COUNT=5', 'EXDATE;TZID=Europe/Berlin:20350317T190000'],
    );
  } finally {
    setHouseholdTz(null);
  }
});

test('#3762: Google-Override ueber Mitternacht (UTC vs Ortsdatum) wird NICHT als EXDATE gesendet', () => {
  reset();
  setHouseholdTz('Europe/Berlin');
  try {
    const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
    __test.upsertGoogleEvents(db, [
      seriesMaster('late', {
        recurrence: ['RRULE:FREQ=DAILY;COUNT=4'],
        start: { dateTime: '2035-07-09T22:30:00Z', timeZone: 'Europe/Berlin' },
        end: { dateTime: '2035-07-09T23:00:00Z', timeZone: 'Europe/Berlin' },
      }),
      {
        id: 'late_20350710T223000Z',
        recurringEventId: 'late',
        originalStartTime: { dateTime: '2035-07-11T00:30:00+02:00', timeZone: 'Europe/Berlin' },
        status: 'confirmed',
        summary: 'Late (moved)',
        start: { dateTime: '2035-07-11T02:00:00+02:00', timeZone: 'Europe/Berlin' },
        end: { dateTime: '2035-07-11T02:30:00+02:00', timeZone: 'Europe/Berlin' },
      },
    ], calRefId, '#4285F4', {}, { calTimeZone: 'Europe/Berlin' });

    const master = googleRows().find((/** @type {any} */ r) => r.external_calendar_id === 'late');
    assert.deepEqual(exceptionDates(master.id), ['2035-07-10T22:30:00Z']);
    assert.deepEqual(
      /** @type {any} */ (__test.localEventToGoogle(db, master, {}, 'Europe/Berlin')).recurrence,
      ['RRULE:FREQ=DAILY;COUNT=4'],
    );
  } finally {
    setHouseholdTz(null);
  }
});

test('#3762: verknuepftes lokales Ersatzvorkommen wird NICHT als EXDATE gesendet', () => {
  reset();
  setHouseholdTz('Europe/Berlin');
  try {
    const series = insertLocalSeries({
      start_datetime: '2035-03-03T09:00',
      end_datetime: '2035-03-03T10:00',
      recurrence_rule: 'FREQ=WEEKLY;COUNT=4',
    });
    // Ein verknuepftes Ersatzvorkommen (recurrence_parent_id) fuer den 10.03.,
    // dazu eine echte Loeschung am 17.03.
    db.prepare(`
      INSERT INTO calendar_events
        (title, start_datetime, end_datetime, all_day, external_source,
         recurrence_parent_id, recurrence_id, overridden_fields, created_by)
      VALUES ('Verschoben', '2035-03-10T11:00', '2035-03-10T12:00', 0, 'local',
         ?, '2035-03-10T09:00:00', '["start_datetime","end_datetime"]', 1)
    `).run(series.id);
    insertException(series.id, '2035-03-10T09:00:00');
    insertException(series.id, '2035-03-17T09:00:00');

    assert.deepEqual(
      /** @type {any} */ (__test.localEventToGoogle(db, series, {}, 'Europe/Berlin')).recurrence,
      ['RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE;TZID=Europe/Berlin:20350317T090000'],
    );
  } finally {
    setHouseholdTz(null);
  }
});

test('#3762: ganztaegiges Google-Override wird NICHT als EXDATE gesendet, abgesagter Tag schon', () => {
  reset();
  setHouseholdTz('Europe/Berlin');
  try {
    const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
    __test.upsertGoogleEvents(db, [
      {
        id: 'trip',
        status: 'confirmed',
        summary: 'Ausflug',
        recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'],
        start: { date: '2035-03-03' },
        end: { date: '2035-03-04' },
      },
      {
        id: 'trip_20350310',
        recurringEventId: 'trip',
        originalStartTime: { date: '2035-03-10' },
        status: 'confirmed',
        summary: 'Ausflug (Dienstag)',
        start: { date: '2035-03-12' },
        end: { date: '2035-03-13' },
      },
      {
        id: 'trip_20350317',
        recurringEventId: 'trip',
        originalStartTime: { date: '2035-03-17' },
        status: 'cancelled',
      },
    ], calRefId, '#4285F4', {}, { calTimeZone: 'Europe/Berlin' });

    const master = googleRows().find((/** @type {any} */ r) => r.external_calendar_id === 'trip');
    assert.deepEqual(
      /** @type {any} */ (__test.localEventToGoogle(db, master, {}, 'Europe/Berlin')).recurrence,
      ['RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE;VALUE=DATE:20350317'],
    );
  } finally {
    setHouseholdTz(null);
  }
});

// ── #3762: in Google verschobene Vorkommen nach Zeit- und Kalenderwechsel ──────

/** Eine aus Google eingelesene Serie mit ihren abweichenden Vorkommen. */
function importSeries(/** @type {string} */ id, /** @type {{zone?: string, start: string, end: string, rule?: string}} */ { zone = 'Europe/Berlin', start, end, rule = 'FREQ=WEEKLY;COUNT=5' }, /** @type {any[]} */ exceptions = []) {
  const calRefId = __test.upsertExternalCalendar(db, 'google', 'primary', 'Primär', '#4285F4');
  __test.upsertGoogleEvents(db, [
    seriesMaster(id, {
      recurrence: [`RRULE:${rule}`],
      start: { dateTime: start, timeZone: zone },
      end: { dateTime: end, timeZone: zone },
    }),
    ...exceptions,
  ], calRefId, '#4285F4', {}, { calTimeZone: zone });
  const master = /** @type {any} */ (googleRows().find((/** @type {any} */ r) => r.external_calendar_id === id));
  db.prepare("UPDATE calendar_events SET target_google_calendar_id = 'primary' WHERE id = ?").run(master.id);
  return { master, calRefId };
}

/** `yoga`: woechentlich 18:00Z, 10.03. in Google verschoben, 17.03. dort abgesagt. */
function importYoga(id = 'yoga', moved = `${id}_20350310T180000Z`) {
  return importSeries(id, { start: '2035-03-03T18:00:00Z', end: '2035-03-03T19:00:00Z' }, [
    occurrence(id, '20350310T180000Z', {
      id: moved,
      start: { dateTime: '2035-03-11T18:00:00Z' },
      end: { dateTime: '2035-03-11T19:00:00Z' },
    }),
    occurrence(id, '20350317T180000Z', { status: 'cancelled' }),
  ]);
}

const recurrenceOf = (/** @type {number} */ id, zone = 'Europe/Berlin') =>
  /** @type {any} */ (__test.localEventToGoogle(db, reload(id), {}, zone)).recurrence;

async function putEvent(/** @type {number} */ id, /** @type {any} */ body) {
  const res = await callRoute('PUT', `/${id}`, body);
  assert.equal(res.status, 200, await res.clone().text());
}

/** Laeuft `fn` mit gesetzter Haushaltszone auf leerer Datenbank. */
async function inHousehold(/** @type {() => any} */ fn) {
  reset();
  setHouseholdTz('Europe/Berlin');
  try { await fn(); } finally { setHouseholdTz(null); }
}

test('#3762: nach neuer Uhrzeit in Yuvomi bleibt das verschobene Vorkommen ohne EXDATE', () => inHousehold(async () => {
  const { master } = importYoga();
  await putEvent(master.id, { start_datetime: '2035-03-03T19:00:00Z', end_datetime: '2035-03-03T20:00:00Z' });

  assert.deepEqual(exceptionDates(master.id), ['2035-03-10T19:00:00Z', '2035-03-17T19:00:00Z']);
  assert.deepEqual(recurrenceOf(master.id), ['RRULE:FREQ=WEEKLY;COUNT=5', 'EXDATE;TZID=Europe/Berlin:20350317T200000']);
}));

test('#3762: neuer Wochentag und neue Uhrzeit: das verschobene Vorkommen bleibt ohne EXDATE', () => inHousehold(async () => {
  const { master } = importYoga();
  await putEvent(master.id, {
    start_datetime: '2035-03-04T19:00:00Z', end_datetime: '2035-03-04T20:00:00Z',
    recurrence_rule: 'FREQ=WEEKLY;BYDAY=SU;COUNT=5',
  });

  const line = recurrenceOf(master.id)[1];
  assert.doesNotMatch(line, /20350310/);
  assert.match(line, /20350317T200000/);
}));

test('#3762: nach Kalenderwechsel bleibt das verschobene Vorkommen ohne EXDATE', () => inHousehold(async () => {
  const { master } = importYoga();
  offer('primary', 'fam@g');
  __test.upsertExternalCalendar(db, 'google', 'fam@g', 'Familie', '#34A853');
  await putEvent(master.id, { title: 'Yoga neu', target_google_calendar_id: 'fam@g' });

  const calendar = fakeCalendar({ calendars: writableCalendars(['primary', 'fam@g']) });
  await __test.processPendingUpdates(db, /** @type {any} */ (calendar), {});

  assert.equal(calendar.moves.length, 1);
  assert.equal(__test.currentGoogleCalendarId(db, reload(master.id)), 'fam@g');
  assert.deepEqual(calendar.patches[0].requestBody.recurrence,
    ['RRULE:FREQ=WEEKLY;COUNT=5', 'EXDATE;TZID=Europe/Berlin:20350317T190000']);
}));

test('#3762: spaete Serie, Tag der Serienzone statt UTC-Tag, auch ueber die Zeitumstellung', () => inHousehold(async () => {
  // 23:00 New York: der UTC-Tag ist immer der Folgetag. Umstellung am 11.03.2035.
  const { master } = importSeries('late', {
    zone: 'America/New_York', rule: 'FREQ=DAILY;COUNT=6',
    start: '2035-03-09T23:00:00-05:00', end: '2035-03-09T23:30:00-05:00',
  }, [
    occurrence('late', '20350311T040000Z', {
      originalStartTime: { dateTime: '2035-03-10T23:00:00-05:00' },
      start: { dateTime: '2035-03-10T20:00:00-05:00' },
      end: { dateTime: '2035-03-10T20:30:00-05:00' },
    }),
  ]);
  // In Yuvomi geloescht: das Vorkommen am Ortstag 11.03. - sein Vorgaenger ist
  // verschoben und hat den UTC-Tag 11.03.
  insertException(master.id, '2035-03-12T03:00:00Z');

  assert.deepEqual(recurrenceOf(master.id, 'America/New_York'),
    ['RRULE:FREQ=DAILY;COUNT=6', 'EXDATE;TZID=America/New_York:20350311T230000']);

  await putEvent(master.id, { start_datetime: '2035-03-09T23:30:00-05:00', end_datetime: '2035-03-09T23:59:00-05:00' });
  assert.deepEqual(recurrenceOf(master.id, 'America/New_York'),
    ['RRULE:FREQ=DAILY;COUNT=6', 'EXDATE;TZID=America/New_York:20350311T233000']);
}));

test('#3762: verschobenes und danach geloeschtes Vorkommen bekommt nach neuer Uhrzeit sein EXDATE', () => inHousehold(async () => {
  for (const how of ['google', 'yuvomi']) {
    reset();
    const { master, calRefId } = importYoga();
    await putEvent(master.id, { start_datetime: '2035-03-03T19:00:00Z', end_datetime: '2035-03-03T20:00:00Z' });
    db.prepare('UPDATE calendar_events SET outbound_dirty = 0 WHERE id = ?').run(master.id);
    if (how === 'google') {
      __test.upsertGoogleEvents(db, [occurrence('yoga', '20350310T180000Z', { status: 'cancelled' })],
        calRefId, '#4285F4', {}, { calTimeZone: 'Europe/Berlin' });
    } else {
      const row = /** @type {any} */ (googleRows().find((/** @type {any} */ r) => r.external_calendar_id === 'yoga_20350310T180000Z'));
      assert.equal((await callRoute('DELETE', `/${row.id}`)).status, 204);
    }

    assert.match(recurrenceOf(master.id)[1], /20350310T200000/, how);
  }
}));

test('#3762: Datums-Schluessel aus der Kalenderzone trifft weiter das verschobene Vorkommen', () => inHousehold(() => {
  // 18:00Z ist in Berlin der 10.03., in der Kalenderzone Tokio schon der 11.03.
  const { master } = importYoga();
  db.prepare('DELETE FROM calendar_event_exceptions WHERE event_id = ?').run(master.id);
  insertException(master.id, '2035-03-11');

  assert.deepEqual(recurrenceOf(master.id, 'Asia/Tokyo'), ['RRULE:FREQ=WEEKLY;COUNT=5']);
}));

test('#3762: eine andere Serie mit gleichem ID-Anfang unterdrueckt kein EXDATE', () => inHousehold(() => {
  const { master } = importSeries('yo_a%', { start: '2035-03-03T18:00:00Z', end: '2035-03-03T19:00:00Z' });
  insertException(master.id, '2035-03-10T18:00:00Z');
  const other = __test.upsertExternalCalendar(db, 'google', 'other@g', 'Andere', '#34A853');
  for (const id of ['yo_a%class_20350310T180000Z', 'yo_a%_x_20350310T180000Z', 'yoXaY_20350310T180000Z']) {
    insertGoogleEvent({ calRefId: other, googleId: id });
  }

  assert.match(recurrenceOf(master.id)[1], /20350310T190000/);
}));

test('#3762: Serie mit _R-ID findet Vorkommen mit langer und kurzer ID', () => inHousehold(() => {
  const series = 'abc_R20350303T180000';
  for (const movedId of [`${series}_20350310T180000Z`, 'abc_20350310T180000Z']) {
    reset();
    const { master } = importYoga(series, movedId);
    assert.deepEqual(recurrenceOf(master.id),
      ['RRULE:FREQ=WEEKLY;COUNT=5', 'EXDATE;TZID=Europe/Berlin:20350317T190000'], movedId);
  }
  // Ein Vorkommen der Ursprungsserie von VOR der Teilung gehoert nicht dazu.
  reset();
  const { master } = importSeries(series, { start: '2035-03-03T18:00:00Z', end: '2035-03-03T19:00:00Z' });
  insertException(master.id, '2035-02-24T18:00:00Z');
  insertGoogleEvent({ googleId: 'abc_20350224T180000Z' });
  assert.match(recurrenceOf(master.id)[1], /20350224T190000/);
}));

// ── #3762: die ganze Runde Upload → Abruf → Bearbeitung → Push ──────────────────

/** `2035-03-16T21:00:00` in `zone` als RFC-3339 mit dem Versatz der Kalenderzone, wie Google antwortet. */
function asGoogleTime(/** @type {string} */ wall, /** @type {string} */ zone, /** @type {string} */ calZone) {
  const instant = /(Z|[+-]\d\d:\d\d)$/.test(wall) ? wall : localToUTCOccurrence(wall, zone);
  const shown = /** @type {{date: string, time: string}} */ (utcToWall(instant, calZone));
  const offset = (Date.parse(`${shown.date}T${shown.time}Z`) - Date.parse(instant)) / 60000;
  const pad = (/** @type {number} */ n) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${shown.date}T${shown.time}${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`;
}

/** Was Google beim Abruf fuer einen gesendeten Body liefert. */
function googleAnswer(/** @type {any} */ body, /** @type {string} */ id, /** @type {string} */ calZone) {
  const when = (/** @type {any} */ v) => v.date ? { date: v.date }
    : { dateTime: asGoogleTime(v.dateTime, v.timeZone, calZone), timeZone: v.timeZone };
  return { id, status: 'confirmed', summary: body.summary, recurrence: body.recurrence, start: when(body.start), end: when(body.end) };
}

/** Ein in Google abgesagtes Vorkommen mit Originalstart `wall` (Zone der Serie). */
function googleCancellation(/** @type {string} */ id, /** @type {string} */ wall, /** @type {string} */ zone, /** @type {string} */ calZone) {
  const instant = localToUTCOccurrence(wall, zone);
  return {
    id: `${id}_${instant.replace(/[-:]/g, '')}`,
    recurringEventId: id,
    status: 'cancelled',
    originalStartTime: { dateTime: asGoogleTime(wall, zone, calZone), timeZone: zone },
  };
}

const exdatesSent = (/** @type {any} */ body) => (body.recurrence || [])
  .filter((/** @type {string} */ line) => line.startsWith('EXDATE'))
  .flatMap((/** @type {string} */ line) => line.slice(line.indexOf(':') + 1).split(','))
  .map((/** @type {string} */ value) => value.slice(0, 8)).sort();

/**
 * Eine eigene Serie: Upload, Abruf des Gesendeten, dann dreimal Titel aendern,
 * pushen und wieder abrufen. Liefert die EXDATE-Tage jedes gesendeten Bodys.
 */
async function roundTrip(/** @type {{household: string, calZone: string, start: string, tzid?: string|null, rule?: string, remove?: string[], cancelInGoogle?: string[]}} */ {
  household, calZone, start, tzid = null, rule = 'FREQ=DAILY;COUNT=10', remove = [], cancelInGoogle = [],
}) {
  reset();
  setHouseholdTz(household);
  offer('family');
  const series = insertLocalSeries({ start_datetime: start, end_datetime: start, recurrence_rule: rule, tzid });
  for (const key of remove) {
    const res = await callRoute('POST', `/${series.id}/exceptions`, { recurrence_id: key });
    assert.equal(res.status, 201);
  }
  /** @type {any} */ let body;
  const calendar = fakeCalendar({ calendars: writableCalendars(['family'], { timeZone: calZone }), onPatch: (/** @type {any} */ p) => { body = p.requestBody; } });
  /** @type {any} */ (calendar.events).insert = async (/** @type {any} */ p) => { body = p.requestBody; return { data: { id: 'round' } }; };
  const pull = (/** @type {any[]} */ extra = []) => __test.upsertGoogleEvents(db, [googleAnswer(body, 'round', calZone), ...extra],
    reload(series.id).calendar_ref_id, '#4285F4', {}, { calTimeZone: calZone });

  await uploadLocalEvents(db, /** @type {any} */ (calendar), ['family'], {}, new Map());
  const sent = [exdatesSent(body)];
  const zone = body.start.timeZone;
  pull(cancelInGoogle.map((wall) => googleCancellation('round', wall, zone, calZone)));
  for (let round = 1; round <= 3; round++) {
    await putEvent(series.id, { title: `Runde ${round}` });
    await __test.processPendingUpdates(db, /** @type {any} */ (calendar), {});
    sent.push(exdatesSent(body));
    pull();
  }
  assert.deepEqual(exceptionDates(series.id).filter((/** @type {string} */ key) => key.length === 10), [],
    'der Abruf legt Schluessel ab, keine Tage');
  setHouseholdTz(null);
  return sent;
}

for (const [tzid, key] of [[null, '2035-03-16T21:00:00'], ['America/New_York', '2035-03-17T01:00:00Z']]) {
  test(`#3762: Runde in New York 21:00 mit UTC-Kalender nennt nur den geloeschten Tag (tzid ${tzid})`, async () => {
    const sent = await roundTrip({
      household: 'America/New_York', calZone: 'UTC', start: '2035-03-12T21:00', tzid, remove: [/** @type {string} */ (key)],
    });
    assert.deepEqual(sent, Array(4).fill(['20350316']));
  });
}

test('#3762: Runde in Berlin 00:30 mit UTC-Kalender nennt nur den geloeschten Tag', async () => {
  const sent = await roundTrip({
    household: 'Europe/Berlin', calZone: 'UTC', start: '2035-03-12T00:30', remove: ['2035-03-16T00:30:00'],
  });
  assert.deepEqual(sent, Array(4).fill(['20350316']));
});

test('#3762: Serie in New York, Haushalt in Sydney: in Google abgesagt bleibt genau dieser Tag', async () => {
  reset();
  setHouseholdTz('Australia/Sydney');
  try {
    const { master } = importSeries('nysyd', {
      zone: 'America/New_York', rule: 'FREQ=DAILY;COUNT=20',
      start: '2035-07-10T23:30:00-04:00', end: '2035-07-10T23:45:00-04:00',
    }, [googleCancellation('nysyd', '2035-07-15T23:30:00', 'America/New_York', 'America/New_York')]);
    assert.deepEqual(exdatesSent(__test.localEventToGoogle(db, reload(master.id))), ['20350716']);
  } finally {
    setHouseholdTz(null);
  }
});

test('#3762: ein reines Datum geht an der noch lokalen Serie hinaus, an der Google-Serie nicht mehr', () => inHousehold(async () => {
  setHouseholdTz('America/New_York');
  const series = insertLocalSeries({ start_datetime: '2035-03-12T21:00', end_datetime: '2035-03-12T22:00', recurrence_rule: 'FREQ=DAILY;COUNT=10', tzid: 'America/New_York' });
  // Die alte Form: der UTC-Tag des Vorkommens vom 16.03.
  insertException(series.id, '2035-03-17');
  assert.deepEqual(exdatesSent(__test.localEventToGoogle(db, series)), ['20350316']);

  db.prepare("UPDATE calendar_events SET external_source = 'google', external_calendar_id = 'old' WHERE id = ?").run(series.id);
  assert.deepEqual(exdatesSent(__test.localEventToGoogle(db, reload(series.id))), [],
    'derselbe Wert kann auch der Ortstag aus einem frueheren Abruf sein');
}));

for (const [what, time] of /** @type {const} */ ([['unveraendert', null], ['nach neuer Uhrzeit', '19']])) {
  test(`#3762: ein verschobenes Vorkommen, das der volle Abgleich nicht mehr nennt, wird nicht abgesagt (${what})`, () => inHousehold(async () => {
    const { master, calRefId } = importYoga();
    if (time) {
      await putEvent(master.id, { start_datetime: `2035-03-03T${time}:00:00Z`, end_datetime: '2035-03-03T20:00:00Z' });
      db.prepare('UPDATE calendar_events SET outbound_dirty = 0 WHERE id = ?').run(master.id);
    }
    const hour = time ?? '18';
    __test.upsertGoogleEvents(db, [
      seriesMaster('yoga', {
        recurrence: ['RRULE:FREQ=WEEKLY;COUNT=5'],
        start: { dateTime: `2035-03-03T${hour}:00:00Z`, timeZone: 'Europe/Berlin' },
        end: { dateTime: '2035-03-03T20:00:00Z', timeZone: 'Europe/Berlin' },
      }),
      occurrence('yoga', '20350317T180000Z', { status: 'cancelled' }),
    ], calRefId, '#4285F4', {}, { fullResync: true, calTimeZone: 'Europe/Berlin' });

    assert.equal(googleRows().length, 1, 'die Zeile des verschobenen Vorkommens ist fort');
    assert.deepEqual(exdatesSent(__test.localEventToGoogle(db, reload(master.id))), ['20350317']);
  }));
}

test('#3762: Runden ueber Zonen und Uhrzeiten nennen nie einen Tag, den niemand geloescht hat', async () => {
  // Ueber die Zeitumstellungen beider Seiten (11.03. und 25.03.2035); in der
  // ausgelassenen Stunde gibt es die Wanduhr nicht, sie steht nicht dabei.
  for (const household of ['America/New_York', 'Europe/Berlin', 'Australia/Sydney']) {
    for (const calZone of ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      for (const time of ['00:30', '12:00', '23:30']) {
        for (const tzid of [null, household]) {
          const day = '2035-03-27';
          const wall = `${day}T${time}:00`;
          const sent = await roundTrip({
            household, calZone, tzid, start: `2035-03-08T${time}`, rule: 'FREQ=DAILY;COUNT=30',
            remove: [tzid ? localToUTCOccurrence(wall, tzid) : wall],
            cancelInGoogle: [`2035-03-12T${time}:00`],
          });
          const label = `${household}, ${calZone}, ${time}, tzid ${tzid}`;
          assert.deepEqual(sent, [['20350327'], ...Array(3).fill(['20350312', '20350327'])], label);
        }
      }
    }
  }
});

test('#3762: eine im selben Abgleich gemeldete Absage am Tag einer verschwundenen Zeile bleibt', () => inHousehold(() => {
  const { master, calRefId } = importYoga();
  __test.upsertGoogleEvents(db, [
    seriesMaster('yoga', {
      recurrence: ['RRULE:FREQ=WEEKLY;COUNT=5'],
      start: { dateTime: '2035-03-03T19:00:00Z', timeZone: 'Europe/Berlin' },
      end: { dateTime: '2035-03-03T20:00:00Z', timeZone: 'Europe/Berlin' },
    }),
    occurrence('yoga', '20350310T190000Z', {
      originalStartTime: { dateTime: '2035-03-10T19:00:00Z' }, status: 'cancelled',
    }),
  ], calRefId, '#4285F4', {}, { fullResync: true, calTimeZone: 'Europe/Berlin' });

  assert.ok(exceptionDates(master.id).includes('2035-03-10T19:00:00Z'));
}));
