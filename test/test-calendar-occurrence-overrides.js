/**
 * Linked local recurrence overrides: schema and model primitive contract (#975).
 *
 * This suite intentionally builds the narrow migration fixture that downstream
 * occurrence-route tests will use, rather than importing the app database.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { freshTestDbPath } from './tmp-db.js';

freshTestDbPath('calendar-occurrence-overrides');

import { openSchemaDb } from './helpers/schema-db.js';
import {
  baseOccurrenceFor,
  CalendarAttachmentCloneRequiredError,
  CalendarOccurrenceError,
  deleteOccurrence,
  isEligibleLocalSeries,
  isLinkedOccurrence,
  loadLinkedOverrides,
  OVERRIDE_FIELDS,
  parseOverrideFields,
  recurrenceIdFor,
  resolveEventRows,
  resolveOccurrence,
  seriesIdFor,
  splitSeries,
  truncateSeries,
  upsertOccurrenceOverride,
  updateSeriesWithOverrides,
} from '../server/services/calendar-occurrence-overrides.js';
import {
  expandRecurringEvents, MAX_EXPANSION_ITERATIONS,
} from '../server/services/calendar-events.js';
import { utcToWall } from '../server/utils/timezone.js';
import {
  BODY_FREE_EVENT_COLUMNS, expandAndResolveEventRows, eventProjectionSql,
} from '../server/services/calendar-event-reader.js';

const { serializeEvent, serializeEvents } = await import('../server/routes/calendar/helpers.js');
const { __test: appleCalendarTest } = await import('../server/services/apple-calendar.js');

test('calendar expansion stays independent from occurrence reader orchestration', () => {
  const source = readFileSync(
    new URL('../server/services/calendar-events.js', import.meta.url),
    'utf8',
  );
  // Auch kein Teil unter calendar-occurrence-overrides/ (S6): core.js importiert
  // calendar-events.js, ein Rueckimport waere ein Zyklus.
  assert.doesNotMatch(source, /calendar-occurrence-overrides(\.js|\/)/);
});

test('calendar expansion, resolution and reader orchestration import concurrently', async () => {
  const [expansion, resolution, reader] = await Promise.all([
    import('../server/services/calendar-events.js?reader-boundary-smoke'),
    import('../server/services/calendar-occurrence-overrides.js?reader-boundary-smoke'),
    import('../server/services/calendar-event-reader.js?reader-boundary-smoke'),
  ]);
  assert.equal(typeof expansion.expandRecurringEvents, 'function');
  assert.equal(typeof resolution.resolveEventRows, 'function');
  assert.equal(typeof reader.expandAndResolveEventRows, 'function');
});

test('event projection reads calendar columns once per database connection', () => {
  const database = new DatabaseSync(':memory:');
  database.exec('CREATE TABLE calendar_events (id INTEGER PRIMARY KEY, title TEXT)');
  const originalPrepare = database.prepare.bind(database);
  let pragmaReads = 0;
  database.prepare = (sql) => {
    if (/PRAGMA table_info\(calendar_events\)/i.test(String(sql))) pragmaReads += 1;
    return originalPrepare(sql);
  };
  assert.equal(eventProjectionSql(database, 'a'), 'a.id,\n           a.title');
  assert.equal(eventProjectionSql(database, 'b'), 'b.id,\n           b.title');
  assert.equal(pragmaReads, 1);
});

// #1155: BODY_FREE_EVENT_COLUMNS is a hand-maintained mirror of calendar_events.
// eventProjectionSql() silently drops listed columns the schema lacks, but it
// cannot add a column the list lacks: a migration that adds one would vanish
// from /calendar/upcoming, the dashboard tile and the ICS feed with no test red.
test('body-free event projection mirrors every calendar_events column but the inline attachment body', async () => {
  const { get } = await import('../server/db.js');
  // Deliberate exclusion, not an oversight: legacy inline attachment bodies can
  // be megabytes and never belong in a compact read path.
  // outbound_snapshot (#1956): what the last aligned push sent. Its only reader
  // is the inbound sync, with its own SELECT; no read path needs it, and an API
  // answer should not carry it.
  // seen_on_server (#1839): sync bookkeeping, read and written only by the
  // inbound prune with its own SELECT; no read path or API answer needs it.
  // feed_original (D#2330): the feed's values as the last sync saw them, read and
  // written only by the ICS sync and the reset with their own statements; an API
  // answer should not carry it.
  const EXCLUDED = ['attachment_data', 'outbound_snapshot', 'seen_on_server', 'feed_original'];
  const schema = get().prepare('PRAGMA table_info(calendar_events)').all()
    .map((column) => column.name);
  assert.ok(EXCLUDED.every((name) => schema.includes(name)),
    'an excluded column that no longer exists should leave the exclusion list');
  assert.equal(new Set(BODY_FREE_EVENT_COLUMNS).size, BODY_FREE_EVENT_COLUMNS.length,
    'a column listed twice would be selected twice');
  assert.deepEqual(
    [...BODY_FREE_EVENT_COLUMNS].sort(),
    schema.filter((name) => !EXCLUDED.includes(name)).sort(),
    'a new calendar_events column must be added to BODY_FREE_EVENT_COLUMNS on purpose '
      + '(server/services/calendar-event-reader.js), or named in EXCLUDED with a reason',
  );
});

function createDatabase() {
  const database = openSchemaDb(); // volles Schema aus der Baseline (test/helpers/schema-db.js)
  database.prepare(`
    INSERT INTO users (id, username, display_name, password_hash, role)
    VALUES (1, 'admin', 'Admin', 'x', 'admin'),
           (2, 'member', 'Member', 'x', 'member'),
           (3, 'other', 'Other', 'x', 'member')
  `).run();
  // series()/child() and several fixtures attach documents 100 and 200; the
  // schema holds calendar_events.attachment_document_id to family_documents.
  database.prepare(`
    INSERT INTO family_documents
      (id, name, description, category, status, visibility, original_name, mime_type,
       file_size, content_data, storage_provider, storage_key, created_by)
    VALUES (100, 'Series doc', 'fixture', 'other', 'active', 'family', 'series.txt', 'text/plain',
            12, 'series bytes', 'local', 'fixture-100', 1),
           (200, 'Child doc', 'fixture', 'other', 'active', 'family', 'child.txt', 'text/plain',
            5, 'child', 'local', 'fixture-200', 1)
  `).run();
  setHouseholdTimeZone(database, 'Europe/Berlin');
  return database;
}

/**
 * An Outlook account with the columns the schema requires (tokens are placeholders).
 * @param {import('node:sqlite').DatabaseSync} database
 * @param {{ id: number, autoSyncCalendarId?: string | null, ownerUserId?: number | null }} account
 */
function insertOutlookAccount(database, { id, autoSyncCalendarId = null, ownerUserId = null }) {
  database.prepare(`
    INSERT INTO outlook_accounts
      (id, name, access_token, refresh_token, auto_sync_calendar_id, owner_user_id)
    VALUES (?, ?, 'test-access', 'test-refresh', ?, ?)
  `).run(id, `Outlook ${id}`, autoSyncCalendarId, ownerUserId);
}

/**
 * Die Zone des Haushalts gehoert in die Fixture, nicht an die Maschine.
 *
 * Seit #1291 wird `reminders.remind_at` hier als UTC-Zeitpunkt geschrieben, und
 * `householdTimeZone()` faellt ohne gesetzte Zone auf `TZ` oder die Systemzone
 * zurueck - dieselben erwarteten Zeilen waeren dann in Berlin gruen und in
 * Chicago rot. Die Vorgabe ist bewusst Europe/Berlin und NICHT UTC: ein Offset
 * von 0 versteckt genau den Fehler, um den es geht.
 */
function setHouseholdTimeZone(database, zone) {
  database.prepare(`
    INSERT INTO sync_config (key, value) VALUES ('household_timezone', ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value
  `).run(zone);
}

function insertEvent(database, values = {}) {
  return database.prepare(`
    INSERT INTO calendar_events (
      title, description, start_datetime, end_datetime, assigned_to, created_by, recurrence_rule,
      recurrence_parent_id, recurrence_id, overridden_fields, external_source,
      external_calendar_id, visibility
    ) VALUES (
      @title, @description, @start_datetime, @end_datetime, @assigned_to, @created_by, @recurrence_rule,
      @recurrence_parent_id, @recurrence_id, @overridden_fields, @external_source,
      @external_calendar_id, @visibility
    )
  `).run({
    title: 'Event',
    description: null,
    start_datetime: '2026-10-31T09:00:00',
    end_datetime: null,
    assigned_to: null,
    created_by: 1,
    recurrence_rule: null,
    recurrence_parent_id: null,
    recurrence_id: null,
    overridden_fields: null,
    external_source: 'local',
    external_calendar_id: null,
    visibility: 'all',
    ...values,
  }).lastInsertRowid;
}

function insertSeries(database, values = {}) {
  return insertEvent(database, { recurrence_rule: 'FREQ=MONTHLY', ...values });
}

function series(values = {}) {
  return {
    id: 10,
    title: 'Series title',
    description: 'Series description',
    start_datetime: '2026-10-01T09:00',
    end_datetime: '2026-10-01T10:00',
    all_day: 0,
    location: 'Series location',
    color: '#123456',
    icon: 'calendar',
    assigned_to: 1,
    assigned_name: 'Admin',
    assigned_color: '#007AFF',
    assigned_users_json: '[{"id":1,"display_name":"Admin","color":"#007AFF","avatar_data":null}]',
    created_by: 1,
    external_calendar_id: null,
    external_source: 'local',
    recurrence_rule: 'FREQ=DAILY',
    subscription_id: null,
    calendar_ref_id: null,
    external_object_url: null,
    target_google_calendar_id: null,
    target_caldav_account_id: null,
    target_caldav_calendar_url: null,
    target_outlook_account_id: null,
    target_outlook_calendar_id: null,
    visibility: 'all',
    countdown: 0,
    attachment_name: 'series.txt',
    attachment_mime: 'text/plain',
    attachment_size: 12,
    attachment_data: null,
    attachment_document_id: 100,
    tzid: null,
    ...values,
  };
}

function child(values = {}) {
  return {
    id: 20,
    title: 'Child title',
    description: 'Stale child description',
    start_datetime: '2026-10-02T09:00',
    end_datetime: '2026-10-02T10:00',
    all_day: 0,
    location: 'Stale child location',
    color: '#abcdef',
    icon: 'tooth',
    assigned_to: 2,
    assigned_name: 'Member',
    assigned_color: '#ff0000',
    assigned_users_json: '[{"id":2,"display_name":"Member","color":"#ff0000","avatar_data":null}]',
    visibility: 'private',
    countdown: 1,
    attachment_name: 'child.txt',
    attachment_mime: 'text/plain',
    attachment_size: 5,
    attachment_data: null,
    attachment_document_id: 200,
    recurrence_parent_id: 10,
    recurrence_id: '2026-10-02',
    overridden_fields: '["title"]',
    ...values,
  };
}

function assertInvalidIdentity(master, recurrenceId) {
  assert.throws(() => baseOccurrenceFor(master, recurrenceId), (error) =>
    error instanceof CalendarOccurrenceError
    && error.status === 400
    && error.code === 'invalid_recurrence_id'
  );
}

test('migration 194 links one replacement to one original series slot', () => {
  const database = createDatabase();
  const parent = insertSeries(database);
  const child = insertEvent(database, {
    recurrence_parent_id: parent,
    recurrence_id: '2026-10-31',
    overridden_fields: '["title"]',
  });

  assert.throws(() => insertEvent(database, {
    recurrence_parent_id: parent,
    recurrence_id: '2026-10-31',
    overridden_fields: '["location"]',
  }), /UNIQUE/);
  database.prepare('DELETE FROM calendar_events WHERE id = ?').run(parent);
  assert.equal(database.prepare('SELECT id FROM calendar_events WHERE id = ?').get(child), undefined);
});

test('migration 194 adds nullable metadata and the parent/start lookup index', () => {
  const database = createDatabase();
  const columns = new Map(database.prepare('PRAGMA table_info(calendar_events)').all().map((column) => [column.name, column]));

  for (const name of ['recurrence_parent_id', 'recurrence_id', 'overridden_fields']) {
    assert.equal(columns.get(name)?.notnull, 0, `${name} must leave legacy events nullable`);
  }
  assert.equal(columns.get('recurrence_parent_id')?.type, 'INTEGER');
  assert.equal(columns.get('recurrence_id')?.type, 'TEXT');
  assert.equal(columns.get('overridden_fields')?.type, 'TEXT');
  assert.deepEqual(database.prepare('PRAGMA foreign_key_list(calendar_events)').all()
    .filter((foreignKey) => foreignKey.from === 'recurrence_parent_id')
    .map((foreignKey) => ({ table: foreignKey.table, to: foreignKey.to, on_delete: foreignKey.on_delete })),
  [{ table: 'calendar_events', to: 'id', on_delete: 'CASCADE' }]);
  assert.equal(database.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_calendar_occurrence_override_range'")
    .get()?.sql.replace(/\s+/g, ' '),
  'CREATE INDEX idx_calendar_occurrence_override_range ON calendar_events(recurrence_parent_id, start_datetime) WHERE recurrence_parent_id IS NOT NULL');

  const legacy = insertEvent(database);
  const legacyMetadata = database.prepare(`
    SELECT recurrence_parent_id, recurrence_id, overridden_fields FROM calendar_events WHERE id = ?
  `).get(legacy);
  assert.equal(legacyMetadata.recurrence_parent_id, null);
  assert.equal(legacyMetadata.recurrence_id, null);
  assert.equal(legacyMetadata.overridden_fields, null);
});

test('override fields use the closed canonical vocabulary and reject malformed metadata', () => {
  assert.deepEqual(OVERRIDE_FIELDS, [
    'title', 'description', 'start_datetime', 'end_datetime', 'all_day', 'location', 'color', 'icon',
    'assignments', 'visibility', 'countdown', 'is_marker', 'attachment', 'reminders',
  ]);
  assert.deepEqual(parseOverrideFields('["location", "title", "location"]'), ['location', 'title']);

  for (const value of [null, '', 'not json', '{}', '[]', '["unknown"]', '[1]']) {
    assert.throws(() => parseOverrideFields(value), (error) =>
      error instanceof CalendarOccurrenceError
      && error.status === 400
      && error.code === 'invalid_override_fields'
    );
  }
});

test('linked occurrence helpers preserve the original series and expansion identities', () => {
  const linked = {
    id: 22,
    recurrence_parent_id: 11,
    recurrence_id: '2026-10-31',
    overridden_fields: '["title"]',
    start_datetime: '2026-11-02T09:00:00',
  };
  assert.equal(isLinkedOccurrence(linked), true);
  assert.equal(seriesIdFor(linked), 11);
  assert.equal(recurrenceIdFor(linked), '2026-10-31');
  assert.equal(seriesIdFor({ id: 7, recurrence_rule: 'FREQ=DAILY' }), 7);
  assert.equal(recurrenceIdFor({ recurrence_rule: 'FREQ=DAILY', recurrence_identity: '2026-11-05', start_datetime: '2026-11-04T09:00:00' }), '2026-11-05');
  assert.equal(recurrenceIdFor({ recurrence_rule: 'FREQ=DAILY', start_datetime: '2026-11-04T09:00:00' }), '2026-11-04T09:00:00');
  assert.equal(recurrenceIdFor({ start_datetime: '2026-11-04T09:00:00' }), null);
  assert.equal(isLinkedOccurrence({ ...linked, overridden_fields: null }), false);
  assert.equal(isLinkedOccurrence({ ...linked, recurrence_id: null }), false);
  assert.equal(isLinkedOccurrence({ ...linked, recurrence_parent_id: null }), false);
  assert.equal(isLinkedOccurrence({ ...linked, overridden_fields: '["unknown"]' }), false);
});

test('visible members get the same local-series occurrence rights as whole-series edits', () => {
  const database = createDatabase();
  const eligible = database.prepare('SELECT * FROM calendar_events WHERE id = ?')
    .get(insertSeries(database));
  assert.deepEqual(isEligibleLocalSeries(database, eligible, 1, false), { eligible: true, reason: null });
  assert.deepEqual(isEligibleLocalSeries(database, eligible, 2, false), { eligible: true, reason: null });
  assert.deepEqual(isEligibleLocalSeries(database, eligible, 2, true), { eligible: true, reason: null });

  const privateSeries = database.prepare('SELECT * FROM calendar_events WHERE id = ?')
    .get(insertSeries(database, { visibility: 'private' }));
  assert.deepEqual(isEligibleLocalSeries(database, privateSeries, 2, false), {
    eligible: false, reason: 'not_authorized',
  });
  assert.deepEqual(isEligibleLocalSeries(database, privateSeries, 2, true), {
    eligible: false, reason: 'not_authorized',
  }, 'admin status must not bypass event visibility');
  const assignedSeries = database.prepare('SELECT * FROM calendar_events WHERE id = ?')
    .get(insertSeries(database, { visibility: 'assignees' }));
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)')
    .run(assignedSeries.id, 2);
  assert.deepEqual(isEligibleLocalSeries(database, assignedSeries, 2, false), {
    eligible: true, reason: null,
  });

  for (const invalid of [
    { recurrence_rule: null },
    { external_source: 'google' },
    { external_calendar_id: 'remote-id' },
    { calendar_ref_id: 8 },
    { subscription_id: 9 },
    { external_object_url: 'https://calendar.example.test/event.ics' },
    { target_google_calendar_id: 'family@example.test' },
    { target_caldav_account_id: 4 },
    { target_caldav_calendar_url: 'https://caldav.example.test/family/' },
    { target_outlook_account_id: 5 },
    { target_outlook_calendar_id: 'AAMkAG...' },
    { recurrence_parent_id: 99 },
  ]) {
    assert.deepEqual(isEligibleLocalSeries(database, { ...eligible, ...invalid }, 1, true), {
      eligible: false,
      reason: 'ineligible_series',
    });
  }

  const generatedId = insertSeries(database);
  database.prepare('INSERT INTO birthdays (name, birth_date, calendar_event_id, created_by) VALUES (?, ?, ?, ?)')
    .run('Generated', '2000-01-01', generatedId, 1);
  const generated = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(generatedId);
  assert.deepEqual(isEligibleLocalSeries(database, generated, 1, true), { eligible: false, reason: 'ineligible_series' });
});

test('local recurring series with an Outlook push link is ineligible without an explicit target', () => {
  const database = createDatabase();
  const eventId = insertSeries(database);
  const event = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(eventId);

  insertOutlookAccount(database, { id: 77 });
  database.prepare(`
    INSERT INTO outlook_event_links (event_id, account_id, outlook_calendar_id, outlook_event_id)
    VALUES (?, ?, ?, ?)
  `).run(eventId, 77, 'calendar-77', 'outlook-event-77');

  assert.deepEqual(isEligibleLocalSeries(database, event, 1, true), {
    eligible: false,
    reason: 'ineligible_series',
  });
});

test('Apple outbound collector excludes linked state but preserves deletion-only series', () => {
  const database = createDatabase();
  const plainId = Number(insertSeries(database, { title: 'Apple plain local series' }));
  const masterId = Number(insertSeries(database, { title: 'Apple master' }));
  insertEvent(database, {
    title: 'Apple linked child',
    recurrence_parent_id: masterId,
    recurrence_id: '2026-11-30',
    overridden_fields: '["title"]',
  });
  database.prepare(`
    INSERT INTO calendar_event_exceptions (event_id, exception_date)
    VALUES (?, '2026-11-30')
  `).run(masterId);
  const deletionOnlyId = Number(insertSeries(database, { title: 'Apple deletion-only series' }));
  database.prepare(`
    INSERT INTO calendar_event_exceptions (event_id, exception_date)
    VALUES (?, '2026-11-30')
  `).run(deletionOnlyId);

  const outbound = appleCalendarTest.collectLocalOutboundEvents(database);
  assert.equal(outbound.some((event) => Number(event.id) === plainId), true);
  assert.equal(outbound.some((event) => Number(event.id) === masterId), false);
  assert.equal(outbound.some((event) => Number(event.id) === deletionOnlyId), true);
  assert.equal(outbound.some((event) => Number(event.recurrence_parent_id) === masterId), false);
});

test('Outlook auto-sync eligibility follows visible event ownership and assignments', () => {
  const database = createDatabase();
  insertOutlookAccount(database, { id: 20, autoSyncCalendarId: 'family-calendar', ownerUserId: 2 });
  database.prepare(`INSERT INTO outlook_calendar_selection
    (account_id, calendar_id, calendar_name, enabled, can_edit) VALUES (20, 'family-calendar', 'Family', 1, 1)`).run();

  const publicEvent = database.prepare('SELECT * FROM calendar_events WHERE id = ?')
    .get(insertSeries(database));
  const serialized = serializeEvent(publicEvent, { database, actorId: 1 });
  assert.equal(serialized.is_local_recurring_series, true);
  assert.equal(serialized.can_override_occurrence, false);
  assert.equal(serialized.can_detach_occurrence, true);
  assert.deepEqual(isEligibleLocalSeries(database, publicEvent, 1, true), {
    eligible: false,
    reason: 'ineligible_series',
  });

  const assignedId = insertSeries(database, { visibility: 'assignees' });
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(assignedId, 2);
  const assignedEvent = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(assignedId);
  assert.deepEqual(isEligibleLocalSeries(database, assignedEvent, 1, true), {
    eligible: false,
    reason: 'ineligible_series',
  });

  const privateEvent = database.prepare('SELECT * FROM calendar_events WHERE id = ?')
    .get(insertSeries(database, { visibility: 'private' }));
  assert.deepEqual(isEligibleLocalSeries(database, privateEvent, 1, true), { eligible: true, reason: null });

  database.prepare('UPDATE outlook_accounts SET needs_reauth = 1 WHERE id = 20').run();
  assert.deepEqual(isEligibleLocalSeries(database, publicEvent, 1, true), {
    eligible: false,
    reason: 'ineligible_series',
  });
});

/**
 * A private series whose creator is stored as TEXT: '0x2' stays TEXT in SQLite
 * (only a restore or direct database access writes one; foreign keys off), and SQL
 * `created_by = 2` never matches it. `numeric` stores the integer 2 instead, as the
 * control that the same row is otherwise in reach of account 2.
 * @param {any} database
 * @param {{ numeric?: boolean, [column: string]: unknown }} [options]
 */
function textCreatorSeries(database, { numeric = false, ...values } = {}) {
  database.exec('PRAGMA foreign_keys = OFF;');
  try {
    const id = Number(insertSeries(database, { visibility: 'private', created_by: numeric ? 2 : '0x2', ...values }));
    const row = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
    assert.equal(typeof row.created_by, numeric ? 'number' : 'string');
    return row;
  } finally {
    database.exec('PRAGMA foreign_keys = ON;');
  }
}

/** serializeEvent with its options typed loosely (its JSDoc names no options). */
const serializeWith = /** @type {(row: any, options: any) => any} */ (serializeEvent);

test('Outlook target check reads a TEXT creator through Number(): the series stays ineligible_series', () => {
  // Decision in #2740: the target check keeps comparing the creator through Number().
  // The target's owner (account 2) counts as seeing a private series created by
  // '0x2', so a writable auto-sync target exists and the series takes no linked
  // overrides - a narrower answer would grant a capability nobody had before.
  const database = createDatabase();
  insertOutlookAccount(database, { id: 20, autoSyncCalendarId: 'family-calendar', ownerUserId: 2 });
  database.prepare(`INSERT INTO outlook_calendar_selection
    (account_id, calendar_id, calendar_name, enabled, can_edit) VALUES (20, 'family-calendar', 'Family', 1, 1)`).run();
  const row = textCreatorSeries(database);
  assert.deepEqual(isEligibleLocalSeries(database, row, 1), { eligible: false, reason: 'ineligible_series' });
  assert.deepEqual(isEligibleLocalSeries(database, row, 2), { eligible: false, reason: 'ineligible_series' });
  assert.equal(serializeWith(row, { database, actorId: 1 }).can_override_occurrence, false);
});

test('a series the caller does not see, TEXT creator: no override and no detach through a shared occurrence', () => {
  // #2740: the occurrence capabilities ask rowVisible like the whole-series routes,
  // and rowVisible compares a TEXT creator as SQL does - account 2 does not own a
  // series created by '0x2'. The numeric control shows the same rows grant both.
  for (const numeric of [false, true]) {
    const database = createDatabase();
    // Override: an eligible private series, reached through a linked occurrence
    // that is shared with the household.
    const master = textCreatorSeries(database, { numeric });
    const childId = Number(insertEvent(database, {
      created_by: 1,
      visibility: 'all',
      recurrence_parent_id: master.id,
      recurrence_id: '2026-11-30T09:00:00',
      overridden_fields: '["visibility"]',
      start_datetime: '2026-11-30T09:00:00',
    }));
    const childRow = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(childId);
    const shared = serializeWith(resolveOccurrence(database, childRow, master), { database, actorId: 2 });
    assert.equal(shared.is_occurrence_override, true);
    assert.equal(shared.can_override_occurrence, numeric, `override, numeric creator: ${numeric}`);

    // Detach: a local series that cannot take linked overrides (an Outlook push
    // link) and has no linked child.
    const pushed = textCreatorSeries(database, { numeric, title: 'Pushed' });
    insertOutlookAccount(database, { id: 77 });
    database.prepare(`INSERT INTO outlook_event_links (event_id, account_id, outlook_calendar_id, outlook_event_id)
      VALUES (?, 77, 'calendar-77', 'outlook-event-77')`).run(pushed.id);
    const detached = serializeWith(pushed, { database, actorId: 2 });
    assert.equal(detached.is_local_recurring_series, true);
    assert.equal(detached.can_override_occurrence, false);
    assert.equal(detached.can_detach_occurrence, numeric, `detach, numeric creator: ${numeric}`);
  }
});

test('disabled, read-only and missing Outlook targets preserve linked capabilities and mutation eligibility', () => {
  for (const selection of [{ enabled: 0, canEdit: 1 }, { enabled: 1, canEdit: 0 }, null]) {
    const database = createDatabase();
    insertOutlookAccount(database, { id: 20, autoSyncCalendarId: 'family-calendar', ownerUserId: 2 });
    if (selection) database.prepare(`INSERT INTO outlook_calendar_selection
      (account_id, calendar_id, calendar_name, enabled, can_edit) VALUES (20, 'family-calendar', 'Family', ?, ?)`)
      .run(selection.enabled, selection.canEdit);
    const seriesId = Number(insertSeries(database, {
      start_datetime: '2026-10-01T09:00:00', recurrence_rule: 'FREQ=DAILY',
    }));
    const row = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(seriesId);
    const serialized = serializeEvents([row], { database, actorId: 1 })[0];
    assert.equal(serialized.can_override_occurrence, true);
    assert.equal(serialized.can_detach_occurrence, false);
    assert.deepEqual(isEligibleLocalSeries(database, row, 1), { eligible: true, reason: null });
    const child = upsertOccurrenceOverride(database, {
      seriesId, recurrenceId: '2026-10-04', actorId: 1, changes: { title: 'Still linked' },
    });
    assert.equal(child.event.recurrence_parent_id, seriesId);
  }
});

test('visibility and assignment changes keep linked overrides when Outlook target cannot push', () => {
  for (const selection of [{ enabled: 0, canEdit: 1 }, { enabled: 1, canEdit: 0 }, null]) {
    for (const mode of ['visibility', 'assignments']) {
      for (const scope of ['series', 'following']) {
        const database = createDatabase();
        insertOutlookAccount(database, { id: 20, autoSyncCalendarId: 'family-calendar', ownerUserId: 2 });
        if (selection) database.prepare(`INSERT INTO outlook_calendar_selection
          (account_id, calendar_id, calendar_name, enabled, can_edit) VALUES (20, 'family-calendar', 'Family', ?, ?)`)
          .run(selection.enabled, selection.canEdit);
        const seriesId = Number(insertSeries(database, {
          visibility: mode === 'visibility' ? 'private' : 'assignees',
          start_datetime: '2026-10-01T09:00:00', recurrence_rule: 'FREQ=DAILY',
        }));
        upsertOccurrenceOverride(database, {
          seriesId, recurrenceId: '2026-10-04', actorId: 1, changes: { title: 'Preserved override' },
        });
        const options = {
          seriesId, actorId: 1,
          changes: mode === 'visibility' ? { visibility: 'all' } : {},
          ...(mode === 'assignments' ? { assignments: [2] } : {}),
        };
        const result = scope === 'series'
          ? updateSeriesWithOverrides(database, options)
          : splitSeries(database, { ...options, recurrenceId: '2026-10-03' });
        assert.equal(result.orphanedOverrideCount, 0);
        assert.equal(database.prepare("SELECT recurrence_parent_id FROM calendar_events WHERE title = 'Preserved override'")
          .get().recurrence_parent_id, Number(result.series.id));
      }
    }
  }
});

test('daily recurrence identity resolves the exact timed occurrence', () => {
  const base = baseOccurrenceFor(series(), '2026-10-04');

  assert.equal(base.recurrence_identity, '2026-10-04T09:00:00');
  assert.equal(base.start_datetime, '2026-10-04T09:00');
  assert.equal(base.end_datetime, '2026-10-04T10:00');
});

test('daily recurrence identity reaches a valid slot after one thousand occurrences', () => {
  const master = series({
    start_datetime: '2026-01-01T09:00',
    end_datetime: '2026-01-01T10:00',
  });
  assert.equal(expandRecurringEvents([master], '2028-09-28', '2028-09-28').length, 0);
  const base = baseOccurrenceFor(master, '2028-09-28');

  assert.equal(base.recurrence_identity, '2028-09-28T09:00:00');
  assert.equal(base.start_datetime, '2028-09-28T09:00');
  assert.equal(base.end_datetime, '2028-09-28T10:00');
});

test('weekly BYDAY interval identity reaches a bounded long-running slot', () => {
  const master = series({
    start_datetime: '2020-01-06T09:00',
    end_datetime: '2020-01-06T10:00',
    recurrence_rule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE',
  });
  const base = baseOccurrenceFor(master, '2039-12-12');

  assert.equal(base.recurrence_identity, '2039-12-12T09:00:00');
  assert.equal(base.start_datetime, '2039-12-12T09:00');
  assert.equal(base.end_datetime, '2039-12-12T10:00');
});

test('weekly BYDAY recurrence identity rejects a weekday outside the rule', () => {
  const master = series({
    start_datetime: '2026-10-01T09:00',
    end_datetime: '2026-10-01T10:00',
    recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO,WE',
  });

  assert.equal(baseOccurrenceFor(master, '2026-10-05').start_datetime, '2026-10-05T09:00');
  assertInvalidIdentity(master, '2026-10-06');
});

test('monthly fixed-day recurrence identity follows the anchored day', () => {
  const master = series({
    start_datetime: '2026-01-31T09:00',
    end_datetime: '2026-01-31T10:00',
    recurrence_rule: 'FREQ=MONTHLY',
  });

  assert.equal(baseOccurrenceFor(master, '2026-02-28').start_datetime, '2026-02-28T09:00');
});

test('monthly last-day recurrence identity resolves the calendar month end', () => {
  const master = series({
    start_datetime: '2026-09-30T09:00',
    end_datetime: '2026-09-30T10:00',
    recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
  });

  assert.equal(baseOccurrenceFor(master, '2026-10-31').start_datetime, '2026-10-31T09:00');
  assertInvalidIdentity(master, '2026-10-30');
});

test('yearly recurrence identity retains its leap-day anchor', () => {
  const master = series({
    start_datetime: '2024-02-29T09:00',
    end_datetime: '2024-02-29T10:00',
    recurrence_rule: 'FREQ=YEARLY',
  });

  assert.equal(baseOccurrenceFor(master, '2025-02-28').start_datetime, '2025-02-28T09:00');
  assert.equal(baseOccurrenceFor(master, '2028-02-29').start_datetime, '2028-02-29T09:00');
});

test('COUNT recurrence identity rejects a slot after the final occurrence', () => {
  const master = series({ recurrence_rule: 'FREQ=DAILY;COUNT=2' });

  assert.equal(baseOccurrenceFor(master, '2026-10-02').start_datetime, '2026-10-02T09:00');
  assertInvalidIdentity(master, '2026-10-03');
});

test('UNTIL recurrence identity includes its boundary and rejects later slots', () => {
  const master = series({ recurrence_rule: 'FREQ=DAILY;UNTIL=20261003' });

  assert.equal(baseOccurrenceFor(master, '2026-10-03').start_datetime, '2026-10-03T09:00');
  assertInvalidIdentity(master, '2026-10-04');
});

test('all-day recurrence identity preserves the date-only duration', () => {
  const master = series({
    start_datetime: '2026-10-01',
    end_datetime: '2026-10-03',
    all_day: 1,
  });
  const base = baseOccurrenceFor(master, '2026-10-04');

  assert.equal(base.start_datetime, '2026-10-04');
  assert.equal(base.end_datetime, '2026-10-06');
});

test('TZID recurrence identity preserves wall time across DST', () => {
  const master = series({
    start_datetime: '2026-03-28T08:00:00Z',
    end_datetime: '2026-03-28T09:00:00Z',
    recurrence_rule: 'FREQ=DAILY',
    tzid: 'Europe/Berlin',
  });
  const base = baseOccurrenceFor(master, '2026-03-29');

  assert.equal(base.start_datetime, '2026-03-29T07:00:00Z');
  assert.equal(base.end_datetime, '2026-03-29T08:00:00Z');
});

test('recurrence identity rejects malformed, pre-series, and non-series slots', () => {
  assertInvalidIdentity(series(), '2026-02-30');
  assertInvalidIdentity(series(), '2026-09-30');
  assertInvalidIdentity(series({ recurrence_rule: null }), '2026-10-01');
});

test('a moved replacement resolves from its original recurrence identity', () => {
  const database = createDatabase();
  const master = series({
    start_datetime: '2026-09-30T09:00',
    end_datetime: '2026-09-30T10:00',
    recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
  });
  const resolved = resolveOccurrence(database, child({
    recurrence_id: '2026-10-31',
    start_datetime: '2026-11-02T11:00',
    end_datetime: '2026-11-02T12:00',
    overridden_fields: '["start_datetime","end_datetime"]',
  }), master);

  assert.equal(resolved.id, 20);
  assert.equal(resolved.series_id, 10);
  assert.equal(resolved.recurrence_id, '2026-10-31');
  assert.equal(resolved.start_datetime, '2026-11-02T11:00');
  assert.equal(resolved.end_datetime, '2026-11-02T12:00');
  assert.equal(resolved.recurrence_rule, 'FREQ=MONTHLY;BYMONTHDAY=-1');
  assert.equal(resolved.external_source, 'local');
  assert.equal(resolved.is_occurrence_override, true);
  assert.equal(resolved.is_recurring_instance, 1);
});

test('occurrence mutation rejects a merged interval whose end precedes its start', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-31T09:00:00',
    end_datetime: '2026-10-31T10:00:00',
    recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
  }));

  assert.throws(() => upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-31',
    actorId: 1,
    changes: { start_datetime: '2026-11-02T11:00:00' },
  }), (error) => error instanceof CalendarOccurrenceError
    && error.status === 400
    && error.code === 'invalid_occurrence_interval');
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?
  `).get(seriesId).count, 0);
});

test('an occurrence takes the ends POST /calendar takes: a day without a time, compared on the household clock (#4051)', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-31T12:00', end_datetime: '2026-10-31T13:00', recurrence_rule: 'FREQ=DAILY',
  }));
  const write = (/** @type {Record<string, unknown>} */ changes) => upsertOccurrenceOverride(database, /** @type {any} */ ({
    seriesId, recurrenceId: '2026-11-02T12:00:00', actorId: 1, changes,
  }));
  assert.doesNotThrow(() => write({ end_datetime: '2026-11-02' }));
  assert.throws(() => write({ end_datetime: '2026-11-01' }), { code: 'invalid_occurrence_interval' });
});

test('resolved occurrence fields inherit unless their closed marker overrides them', () => {
  const database = createDatabase();
  const master = series({
    title: 'Current series title',
    description: 'Current series description',
    start_datetime: '2026-10-01T09:00',
    end_datetime: '2026-10-01T10:00',
    location: 'Current series location',
    visibility: 'all',
    countdown: 0,
  });
  const resolved = resolveOccurrence(database, child({
    title: 'Occurrence title',
    description: 'Old child description',
    start_datetime: '2026-10-02T11:00',
    end_datetime: '2026-10-02T12:00',
    location: 'Old child location',
    visibility: 'private',
    countdown: 1,
    overridden_fields: '["title","start_datetime","assignments","attachment","reminders"]',
  }), master);

  assert.equal(resolved.title, 'Occurrence title');
  assert.equal(resolved.description, 'Current series description');
  assert.equal(resolved.start_datetime, '2026-10-02T11:00');
  assert.equal(resolved.end_datetime, '2026-10-02T10:00');
  assert.equal(resolved.location, 'Current series location');
  assert.equal(resolved.visibility, 'all');
  assert.equal(resolved.countdown, 0);
  assert.equal(resolved.assigned_to, 2);
  assert.equal(resolved.assigned_users_json, child().assigned_users_json);
  assert.equal(resolved.attachment_document_id, 200);
  assert.equal(resolved.assignment_owner_id, 20);
  assert.equal(resolved.attachment_owner_id, 20);
  assert.equal(resolved.reminder_owner_id, 20);
  assert.equal(resolved.reminder_anchor_start, '2026-10-02T11:00');
});

test('resolved occurrence owners and temporal fields inherit from the series', () => {
  const database = createDatabase();
  const master = series();
  const resolved = resolveOccurrence(database, child({ overridden_fields: '["title"]' }), master);

  assert.equal(resolved.start_datetime, '2026-10-02T09:00');
  assert.equal(resolved.end_datetime, '2026-10-02T10:00');
  assert.equal(resolved.assigned_to, 1);
  assert.equal(resolved.assigned_users_json, master.assigned_users_json);
  assert.equal(resolved.attachment_document_id, 100);
  assert.equal(resolved.assignment_owner_id, 10);
  assert.equal(resolved.attachment_owner_id, 10);
  assert.equal(resolved.reminder_owner_id, 10);
  assert.equal(resolved.reminder_anchor_start, '2026-10-01T09:00');
});

test('resolveOccurrence loads its master and resolveEventRows handles multiple parents', () => {
  const database = createDatabase();
  const firstParent = Number(insertSeries(database, {
    title: 'First series',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const secondParent = Number(insertSeries(database, {
    title: 'Second series',
    start_datetime: '2026-10-05T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const firstChild = Number(insertEvent(database, {
    title: 'First override',
    start_datetime: '2026-10-02T09:00:00',
    recurrence_parent_id: firstParent,
    recurrence_id: '2026-10-02',
    overridden_fields: '["title"]',
  }));
  const secondChild = Number(insertEvent(database, {
    title: 'Second override',
    start_datetime: '2026-10-06T09:00:00',
    recurrence_parent_id: secondParent,
    recurrence_id: '2026-10-06',
    overridden_fields: '["title"]',
  }));
  const rows = database.prepare('SELECT * FROM calendar_events WHERE id IN (?, ?) ORDER BY id').all(firstChild, secondChild);
  const legacy = { id: 999, title: 'Unrelated row' };
  const resolved = resolveEventRows(database, [...rows, legacy]);

  assert.deepEqual(resolved.map((row) => row.series_id ?? row.id), [firstParent, secondParent, 999]);
  assert.deepEqual(resolved.map((row) => row.title), ['First override', 'Second override', 'Unrelated row']);
  assert.strictEqual(resolved[2], legacy);
  assert.equal(resolveOccurrence(database, rows[0]).series_id, firstParent);
});

test('resolveEventRows degrades an unreachable linked child to a flagged standalone event', () => {
  const database = createDatabase();
  const parentId = Number(insertSeries(database, {
    title: 'Changed series',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY;COUNT=1',
  }));
  const childId = Number(insertEvent(database, {
    title: 'Still useful occurrence',
    start_datetime: '2026-10-09T11:00:00',
    recurrence_parent_id: parentId,
    recurrence_id: '2026-10-09',
    overridden_fields: '["title","start_datetime"]',
  }));
  const childRow = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(childId);

  const resolved = resolveEventRows(database, [childRow])[0];
  assert.equal(resolved.id, childId);
  assert.equal(resolved.title, 'Still useful occurrence');
  assert.equal(resolved.start_datetime, '2026-10-09T11:00:00');
  assert.equal(resolved.recurrence_parent_id, null);
  assert.equal(resolved.is_occurrence_override, false);
  assert.equal(resolved.occurrence_override_unreachable, true);
});

test('single and batch resolution inherit real parent assignment presentation', () => {
  const database = createDatabase();
  const parentId = Number(insertSeries(database, {
    assigned_to: 2,
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(parentId, 2);
  const childId = Number(insertEvent(database, {
    assigned_to: 1,
    recurrence_parent_id: parentId,
    recurrence_id: '2026-10-02',
    overridden_fields: '["title"]',
  }));
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(childId, 1);
  const childRow = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(childId);
  const unprojectedParent = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(parentId);

  for (const resolved of [
    resolveOccurrence(database, childRow),
    resolveOccurrence(database, childRow, unprojectedParent),
    resolveEventRows(database, [childRow])[0],
  ]) {
    const serialized = serializeEvent(resolved, { database, actorId: 1, isAdmin: false });
    assert.equal(serialized.assigned_to, 2);
    assert.equal(serialized.assigned_name, 'Member');
    assert.equal(serialized.assigned_color, '#007AFF');
    assert.deepEqual(serialized.assigned_users, [{
      id: 2,
      display_name: 'Member',
      color: '#007AFF',
      avatar_data: null,
    }]);
    assert.equal(serialized.assignment_owner_id, parentId);
  }
});

test('loadLinkedOverrides loads multiple parents by displayed overlap range', () => {
  const database = createDatabase();
  const firstParent = Number(insertSeries(database));
  const secondParent = Number(insertSeries(database, { start_datetime: '2026-10-05T09:00:00' }));
  const moved = Number(insertEvent(database, {
    start_datetime: '2026-11-02T11:00:00',
    recurrence_parent_id: firstParent,
    recurrence_id: '2026-10-31',
    overridden_fields: '["start_datetime"]',
  }));
  const overlapping = Number(insertEvent(database, {
    start_datetime: '2026-10-31',
    end_datetime: '2026-11-02',
    recurrence_parent_id: secondParent,
    recurrence_id: '2026-10-31',
    overridden_fields: '["end_datetime"]',
  }));
  insertEvent(database, {
    start_datetime: '2026-12-01T09:00:00',
    recurrence_parent_id: firstParent,
    recurrence_id: '2026-12-01',
    overridden_fields: '["title"]',
  });

  assert.deepEqual(
    loadLinkedOverrides(database, [firstParent, secondParent], '2026-11-01', '2026-11-30').map((row) => Number(row.id)),
    [overlapping, moved],
  );
  assert.deepEqual(
    loadLinkedOverrides(database, [firstParent], '2026-11-01', '2026-11-30').map((row) => Number(row.id)),
    [moved],
  );
  assert.equal(loadLinkedOverrides(database, []).length, 0);
  assert.equal(loadLinkedOverrides(database, [firstParent]).length, 2);
});

test('shared range reader replaces an EXDATE slot with its moved linked occurrence', () => {
  const database = createDatabase();
  const parentId = Number(insertSeries(database, {
    title: 'Current series title',
    description: 'Current inherited description',
    start_datetime: '2026-10-31T09:00:00',
    end_datetime: '2026-10-31T10:00:00',
    recurrence_rule: 'FREQ=DAILY;COUNT=3',
  }));
  const childId = Number(insertEvent(database, {
    title: 'Moved override',
    description: 'Stale materialized description',
    start_datetime: '2026-11-04T11:00:00',
    end_datetime: '2026-11-04T12:00:00',
    recurrence_parent_id: parentId,
    recurrence_id: '2026-10-31',
    overridden_fields: '["title","start_datetime","end_datetime","attachment","reminders"]',
  }));
  database.prepare(`
    INSERT INTO calendar_event_exceptions (event_id, exception_date)
    VALUES (?, '2026-10-31')
  `).run(parentId);

  const masters = database.prepare(`
    SELECT * FROM calendar_events
    WHERE recurrence_rule IS NOT NULL AND DATE(start_datetime) <= '2026-11-05'
  `).all();
  const movedChildren = loadLinkedOverrides(database, [parentId], '2026-11-01', '2026-11-05');
  const rows = expandAndResolveEventRows(
    database,
    [...masters, ...movedChildren],
    '2026-11-01',
    '2026-11-05',
  );
  const moved = rows.find((row) => Number(row.id) === childId);

  assert.ok(moved, 'the displayed-range child must be present');
  assert.equal(moved.title, 'Moved override');
  assert.equal(moved.description, 'Current inherited description');
  assert.equal(moved.start_datetime, '2026-11-04T11:00:00');
  assert.equal(moved.series_id, parentId);
  assert.equal(moved.recurrence_id, '2026-10-31');
  assert.equal(moved.attachment_owner_id, childId);
  assert.equal(moved.reminder_owner_id, childId);
  assert.equal(rows.some((row) => Number(row.id) === parentId
    && row.recurrence_identity === '2026-10-31'), false,
  'the master EXDATE must suppress the original slot');
});

test('serializeEvent appends recurrence metadata and owner identities', () => {
  const database = createDatabase();
  const parentId = Number(insertSeries(database, { title: 'Serialized series' }));
  const master = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(parentId);
  const childRow = child({ recurrence_parent_id: parentId, recurrence_id: '2026-10-31' });
  const resolved = resolveOccurrence(database, childRow, master);
  const serialized = serializeEvent(resolved, { database, actorId: 1, isAdmin: false });

  assert.equal(serialized.series_id, parentId);
  assert.equal(serialized.recurrence_id, '2026-10-31');
  assert.equal(serialized.is_occurrence_override, true);
  assert.equal(serialized.is_local_recurring_series, true);
  assert.equal(serialized.can_override_occurrence, true);
  assert.equal(serialized.assignment_owner_id, parentId);
  assert.equal(serialized.attachment_owner_id, parentId);
  assert.equal(serialized.reminder_owner_id, parentId);
  assert.equal(serialized.reminder_anchor_start, master.start_datetime);
  for (const internal of ['recurrence_parent_id', 'recurrence_identity', 'overridden_fields']) {
    assert.equal(Object.hasOwn(serialized, internal), false, `${internal} must stay internal`);
  }
});

test('serializeEvent exposes visibility-equivalent capability without changing legacy row shape', () => {
  const database = createDatabase();
  const masterId = Number(insertSeries(database));
  const master = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(masterId);
  const serializedMaster = serializeEvent(master, { database, actorId: 1, isAdmin: false });
  const serializedVisibleMember = serializeEvent(master, { database, actorId: 2, isAdmin: false });
  const legacy = {
    id: 99,
    title: 'Standalone',
    recurrence_parent_id: null,
    recurrence_id: null,
    overridden_fields: null,
  };
  const serializedLegacy = serializeEvent(legacy, { database, actorId: 1, isAdmin: false });

  assert.deepEqual({
    series_id: serializedMaster.series_id,
    recurrence_id: serializedMaster.recurrence_id,
    is_occurrence_override: serializedMaster.is_occurrence_override,
    is_local_recurring_series: serializedMaster.is_local_recurring_series,
    can_override_occurrence: serializedMaster.can_override_occurrence,
    assignment_owner_id: serializedMaster.assignment_owner_id,
    attachment_owner_id: serializedMaster.attachment_owner_id,
    reminder_owner_id: serializedMaster.reminder_owner_id,
    reminder_anchor_start: serializedMaster.reminder_anchor_start,
  }, {
    series_id: masterId,
    recurrence_id: '2026-10-31T09:00:00',
    is_occurrence_override: false,
    is_local_recurring_series: true,
    can_override_occurrence: true,
    assignment_owner_id: masterId,
    attachment_owner_id: masterId,
    reminder_owner_id: masterId,
    reminder_anchor_start: '2026-10-31T09:00:00',
  });
  assert.equal(serializedVisibleMember.can_override_occurrence, true);
  assert.equal(serializedVisibleMember.is_local_recurring_series, true);
  for (const key of [
    'recurrence_parent_id', 'recurrence_id', 'overridden_fields', 'series_id',
    'is_occurrence_override', 'is_local_recurring_series', 'can_override_occurrence', 'assignment_owner_id',
    'attachment_owner_id', 'reminder_owner_id', 'reminder_anchor_start',
  ]) {
    assert.equal(Object.hasOwn(serializedLegacy, key), false, `${key} must not change a standalone event shape`);
  }
});

test('bulk serialization query count follows distinct masters instead of expanded occurrences', () => {
  const database = createDatabase();
  const firstId = Number(insertSeries(database, {
    title: 'First long series',
    start_datetime: '2026-01-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const secondId = Number(insertSeries(database, {
    title: 'Second long series',
    start_datetime: '2026-01-01T10:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const first = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(firstId);
  const second = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(secondId);
  const hundred = expandRecurringEvents([first], '2026-01-01', '2026-04-10');
  const twoHundred = expandRecurringEvents([first, second], '2026-01-01', '2026-04-10');
  assert.equal(hundred.length, 100);
  assert.equal(twoHundred.length, 200);

  const originalPrepare = database.prepare.bind(database);
  let prepareCount = 0;
  database.prepare = (sql) => {
    prepareCount += 1;
    return originalPrepare(sql);
  };
  const countFor = (events) => {
    prepareCount = 0;
    const serialized = serializeEvents(events, {
      database,
      actorId: 1,
      isAdmin: false,
    });
    assert.equal(serialized.length, events.length);
    return prepareCount;
  };

  const oneMasterQueries = countFor(hundred);
  const twoMasterQueries = countFor(twoHundred);
  // 11 since the bell in the lists: `has_reminder` asks one statement per list
  // (services/reminder-flags.js), not one per master or occurrence.
  assert.ok(oneMasterQueries <= 11, `one master used ${oneMasterQueries} statements`);
  assert.ok(twoMasterQueries <= oneMasterQueries + 3,
    `a second master grew statements from ${oneMasterQueries} to ${twoMasterQueries}`);
});

test('base occurrence identity opt-in does not change legacy expansion rows', () => {
  const master = series();
  const legacyExpanded = expandRecurringEvents([master], '2026-10-02', '2026-10-02');

  assert.equal(Object.hasOwn(legacyExpanded[0], 'recurrence_identity'), false);
});

test('occurrence upsert is idempotent and stores one child with one EXDATE', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Daily standup',
    start_datetime: '2026-10-01T09:00:00',
    end_datetime: '2026-10-01T10:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const options = {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    isAdmin: false,
    changes: { title: 'Delayed standup' },
  };

  upsertOccurrenceOverride(database, options);
  // Dasselbe Vorkommen in exakter Form (#2034) trifft dieselbe Zeile.
  upsertOccurrenceOverride(database, { ...options, recurrenceId: '2026-10-02T09:00:00' });

  const children = database.prepare(`
    SELECT recurrence_id, overridden_fields, title
    FROM calendar_events
    WHERE recurrence_parent_id = ?
  `).all(seriesId).map((row) => ({ ...row }));
  assert.deepEqual(children, [{
    recurrence_id: '2026-10-02T09:00:00',
    overridden_fields: '["title"]',
    title: 'Delayed standup',
  }]);
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM calendar_event_exceptions
    WHERE event_id = ? AND exception_date = ?
  `).get(seriesId, '2026-10-02T09:00:00').count, 1);
});

test('a write inside an open outer transaction on node:sqlite nests and rolls back with it', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));

  database.exec('BEGIN');
  upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Nested override' },
  });
  database.exec('ROLLBACK');

  assert.equal(database.prepare(
    'SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?'
  ).get(seriesId).count, 0);
  assert.equal(database.prepare(
    'SELECT COUNT(*) AS count FROM calendar_event_exceptions WHERE event_id = ?'
  ).get(seriesId).count, 0);
});

test('occurrence child and EXDATE roll back together', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  database.exec(`
    CREATE TRIGGER fail_occurrence_exception
    BEFORE INSERT ON calendar_event_exceptions
    BEGIN SELECT RAISE(ABORT, 'probe'); END;
  `);

  assert.throws(() => upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    isAdmin: false,
    changes: { title: 'Must roll back' },
  }), /probe/);

  assert.equal(database.prepare(
    'SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?'
  ).get(seriesId).count, 0);
  assert.equal(database.prepare(
    'SELECT COUNT(*) AS count FROM calendar_event_exceptions WHERE event_id = ?'
  ).get(seriesId).count, 0);
});

test('deleting an occurrence rolls back its child delete when the EXDATE write fails', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  upsertOccurrenceOverride(database, /** @type {any} */ ({
    seriesId, recurrenceId: '2026-10-02', actorId: 1, changes: { title: 'Child to keep' },
  }));
  database.exec('DELETE FROM calendar_event_exceptions');
  database.exec(`
    CREATE TEMP TRIGGER fail_delete_exception
    BEFORE INSERT ON calendar_event_exceptions
    BEGIN SELECT RAISE(ABORT, 'delete probe'); END;
  `);

  assert.throws(() => deleteOccurrence(database, { seriesId, recurrenceId: '2026-10-02', actorId: 1 }), /delete probe/);

  assert.deepEqual(database.prepare(
    'SELECT title FROM calendar_events WHERE recurrence_parent_id = ?'
  ).all(seriesId).map((/** @type {any} */ row) => row.title), ['Child to keep']);
});

test('truncating a series rolls back its child deletes when the rule update fails', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  upsertOccurrenceOverride(database, /** @type {any} */ ({
    seriesId, recurrenceId: '2026-10-09', actorId: 1, changes: { title: 'Future child' },
  }));
  database.exec(`
    CREATE TEMP TRIGGER fail_truncate_rule
    BEFORE UPDATE OF recurrence_rule ON calendar_events
    BEGIN SELECT RAISE(ABORT, 'truncate probe'); END;
  `);

  assert.throws(() => truncateSeries(database, { seriesId, recurrenceId: '2026-10-05', actorId: 1 }), /truncate probe/);

  assert.deepEqual(database.prepare(
    'SELECT title FROM calendar_events WHERE recurrence_parent_id = ?'
  ).all(seriesId).map((/** @type {any} */ row) => row.title), ['Future child']);
  assert.deepEqual({ ...database.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?').get(seriesId) }, { recurrence_rule: 'FREQ=DAILY' });
});

test('a series update rolls back its master write when a later step throws', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Title before',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));

  assert.throws(() => updateSeriesWithOverrides(database, /** @type {any} */ ({
    seriesId,
    actorId: 1,
    changes: { title: 'Must roll back' },
    createAttachment: () => { throw new Error('attachment probe'); },
  })), /attachment probe/);

  assert.deepEqual({ ...database.prepare('SELECT title FROM calendar_events WHERE id = ?').get(seriesId) }, { title: 'Title before' });
});

test('saving no actual difference restores the expanded master occurrence', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Inherited title',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const options = {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    isAdmin: false,
  };

  upsertOccurrenceOverride(database, {
    ...options,
    changes: { title: 'Temporary title' },
  });
  const restored = upsertOccurrenceOverride(database, {
    ...options,
    changes: { title: 'Inherited title' },
  });

  assert.equal(restored.restored, true);
  assert.equal(restored.event.title, 'Inherited title');
  assert.equal(database.prepare(
    'SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?'
  ).get(seriesId).count, 0);
  assert.equal(database.prepare(
    'SELECT COUNT(*) AS count FROM calendar_event_exceptions WHERE event_id = ?'
  ).get(seriesId).count, 0);
});

test('only-this update rejects a slot excluded without a linked replacement', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Deleted slot master',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  deleteOccurrence(database, {
    seriesId,
    recurrenceId: '2026-10-07',
    actorId: 1,
  });

  assert.throws(() => upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-07',
    actorId: 1,
    changes: { title: 'Must stay deleted' },
  }), (error) => error instanceof CalendarOccurrenceError
    && error.code === 'invalid_recurrence_id');
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM calendar_event_exceptions
    WHERE event_id = ? AND exception_date = '2026-10-07T09:00:00'
  `).get(seriesId).count, 1);
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM calendar_events
    WHERE recurrence_parent_id = ? AND recurrence_id IN ('2026-10-07', '2026-10-07T09:00:00')
  `).get(seriesId).count, 0);
});

test('only-this updates reject a slot owned by a detached replacement', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Detached no-op master',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, '2026-09-30T09:00:00', 1)
  `).run(seriesId);
  upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-07',
    actorId: 1,
    changes: { title: 'Detached 2026-10-07' },
  });
  updateSeriesWithOverrides(database, {
    seriesId,
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH' },
    confirmedOrphanCount: 1,
  });
  updateSeriesWithOverrides(database, {
    seriesId,
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=DAILY' },
  });

  for (const mutation of [
    { changes: {} },
    { changes: { title: 'New linked title' } },
    { changes: {}, reminderOffsets: [1440] },
  ]) {
    assert.throws(() => upsertOccurrenceOverride(database, {
      seriesId,
      recurrenceId: '2026-10-07',
      actorId: 1,
      ...mutation,
    }), (error) => error instanceof CalendarOccurrenceError
      && error.code === 'invalid_recurrence_id');
  }
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM calendar_event_exceptions
    WHERE event_id = ? AND exception_date = '2026-10-07T09:00:00'
  `).get(seriesId).count, 1);
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM calendar_events
    WHERE recurrence_parent_id = ? AND recurrence_id IN ('2026-10-07', '2026-10-07T09:00:00')
  `).get(seriesId).count, 0);

  const rows = database.prepare('SELECT * FROM calendar_events').all();
  const expanded = expandAndResolveEventRows(database, rows, '2026-10-07', '2026-10-07');
  assert.deepEqual(expanded.map((event) => event.title), ['Detached 2026-10-07']);
});

test('occurrence ownership markers control assignments reminders and attachments', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Owned fields',
    start_datetime: '2026-10-01T09:00:00',
    end_datetime: '2026-10-01T10:00:00',
    assigned_to: 1,
    recurrence_rule: 'FREQ=DAILY',
  }));
  database.prepare('UPDATE calendar_events SET attachment_document_id = 100 WHERE id = ?').run(seriesId);
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(seriesId, 1);
  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, '2026-09-30T09:00:00', 1)
  `).run(seriesId);

  const result = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    isAdmin: false,
    changes: {},
    assignments: [2],
    attachment: {
      attachment_name: 'occurrence.txt',
      attachment_mime: 'text/plain',
      attachment_size: 10,
      attachment_data: null,
      attachment_document_id: 200,
    },
    reminderOffsets: [60],
  });
  const childId = Number(result.event.id);
  const child = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(childId);

  assert.equal(child.overridden_fields, '["assignments","attachment","reminders"]');
  assert.equal(child.assigned_to, 2);
  assert.deepEqual(database.prepare(
    'SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id'
  ).all(childId).map((row) => row.user_id), [2]);
  assert.equal(child.attachment_document_id, 200);
  assert.deepEqual(database.prepare(`
    SELECT remind_at, created_by FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
  `).all(childId).map((row) => ({ ...row })), [{
    remind_at: '2026-10-02T06:00:00',
    created_by: 1,
  }, {
    remind_at: '2026-10-02T06:00:00',
    created_by: 2,
  }]);
  assert.equal(result.event.assignment_owner_id, childId);
  assert.equal(result.event.attachment_owner_id, childId);
  assert.equal(result.event.reminder_owner_id, childId);
});

test('restoring owned fields to series defaults removes child reminder rows', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Restored owned fields',
    start_datetime: '2026-10-01T09:00:00',
    assigned_to: 1,
    recurrence_rule: 'FREQ=DAILY',
  }));
  database.prepare('UPDATE calendar_events SET attachment_document_id = 100 WHERE id = ?')
    .run(seriesId);
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)')
    .run(seriesId);
  // Ein Tag Vorlauf auf 2026-10-01 09:00 Europe/Berlin, als UTC-Zeitpunkt
  // geschrieben: 2026-09-30 09:00 Ortszeit = 07:00 UTC (#1291). Der Vorlauf der
  // Serie muss dem des Vorkommens entsprechen, sonst faellt das Vorkommen nicht
  // auf die Serie zurueck.
  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, '2026-09-30T07:00:00', 1)
  `).run(seriesId);
  const options = {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
  };
  const childId = Number(upsertOccurrenceOverride(database, {
    ...options,
    assignments: [2],
    attachment: { attachment_document_id: 200 },
    reminderOffsets: [60],
  }).event.id);

  const restored = upsertOccurrenceOverride(database, {
    ...options,
    assignments: [1],
    attachment: { attachment_document_id: 100 },
    reminderOffsets: [1440],
  });

  assert.equal(restored.restored, true);
  assert.equal(database.prepare('SELECT 1 FROM calendar_events WHERE id = ?').get(childId), undefined);
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
  `).get(childId).count, 0);
  // Faellt der Ersatz erst ueber die Erinnerungen auf die Serie zurueck, geht
  // seine EXDATE mit - sonst bliebe der Slot ohne Vorkommen.
  assert.equal(/** @type {{ count: number }} */ (database.prepare(
    'SELECT COUNT(*) AS count FROM calendar_event_exceptions WHERE event_id = ?'
  ).get(seriesId)).count, 0);
});

test('occurrence reminder ownership keeps inherited assignment projection and fanout', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Occurrence fanout',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1), (?, 2)')
    .run(seriesId, seriesId);
  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, '2026-10-01T08:30:00', 1)
  `).run(seriesId);

  const childId = Number(upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    reminderOffsets: [60],
  }).event.id);

  assert.deepEqual(database.prepare(`
    SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id
  `).all(childId).map((row) => row.user_id), [1, 2]);
  assert.deepEqual(database.prepare(`
    SELECT created_by, assigned_from, remind_at FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? ORDER BY created_by
  `).all(childId).map((row) => ({ ...row })), [
    { created_by: 1, assigned_from: null, remind_at: '2026-10-02T06:00:00' },
    { created_by: 2, assigned_from: 1, remind_at: '2026-10-02T06:00:00' },
  ]);
});

/**
 * #1291: Der Anker einer Vorkommens-Erinnerung ist ein ZEITPUNKT.
 *
 * `start_datetime` einer lokalen Serie ist zonenlose Wanduhrzeit. Wer sie als
 * UTC liest und den Vorlauf davon abzieht, legt die Erinnerung um den
 * Zonenoffset daneben - oestlich von UTC NACH dem Beginn, westlich davon zu
 * frueh. Deshalb misst dieser Test in drei Zonenlagen und in KEINER davon in
 * UTC: bei Offset 0 stimmt auch die kaputte Rechnung.
 *
 * Gemessen wird der echte Schreibweg (`upsertOccurrenceOverride`) und danach
 * die Zustellung: die Auswahl der faelligen Zeilen ist dieselbe
 * String-Ordnung, mit der `processDueNotifications()` in
 * server/services/notifications.js `remind_at <= <jetzt als ISO>` prueft.
 */
test('an occurrence reminder anchors on the household instant, east and west of UTC', () => {
  // ALLE DREI LAGEN IN EINEM VERGLEICH. Je Zone eine eigene Zusicherung liesse
  // den Lauf schon an Berlin abbrechen, und die Richtung des Versatzes westlich
  // von UTC - der zweite halbe Befund - waere nie gemessen worden.
  const observed = [];
  const fixtures = [
    {
      label: 'Europe/Berlin, Sommerzeit (UTC+2)',
      zone: 'Europe/Berlin',
      seriesStart: '2026-10-01T09:00:00',
      recurrenceId: '2026-10-02',
      // 09:00 Ortszeit = 07:00 UTC, eine Stunde Vorlauf = 06:00 UTC.
      expected: '2026-10-02T06:00:00',
      dueAt: '2026-10-02T06:00:00.000Z',
      notYetAt: '2026-10-02T05:59:00.000Z',
    },
    {
      label: 'Europe/Berlin, Winterzeit (UTC+1)',
      zone: 'Europe/Berlin',
      // Nach dem Zeitumstellungswochenende: derselbe Ort, ein anderer Offset.
      // Ein fest verdrahteter Offset statt einer echten Zonenrechnung waere
      // hier rot.
      seriesStart: '2026-11-01T09:00:00',
      recurrenceId: '2026-11-02',
      // 09:00 Ortszeit = 08:00 UTC, eine Stunde Vorlauf = 07:00 UTC.
      expected: '2026-11-02T07:00:00',
      dueAt: '2026-11-02T07:00:00.000Z',
      notYetAt: '2026-11-02T06:59:00.000Z',
    },
    {
      label: 'America/New_York (UTC-4)',
      zone: 'America/New_York',
      seriesStart: '2026-10-01T09:00:00',
      recurrenceId: '2026-10-02',
      // 09:00 Ortszeit = 13:00 UTC, eine Stunde Vorlauf = 12:00 UTC. Westlich
      // von UTC liegt der gespeicherte Wert also SPAETER als die Wanduhrzeit,
      // oestlich davon frueher - die Richtung des Versatzes steht damit fest.
      expected: '2026-10-02T12:00:00',
      dueAt: '2026-10-02T12:00:00.000Z',
      notYetAt: '2026-10-02T11:59:00.000Z',
    },
  ];
  for (const fixture of fixtures) {
    const database = createDatabase();
    setHouseholdTimeZone(database, fixture.zone);
    const seriesId = Number(insertSeries(database, {
      title: 'Occurrence reminder anchor',
      start_datetime: fixture.seriesStart,
      recurrence_rule: 'FREQ=DAILY',
    }));
    const childId = Number(upsertOccurrenceOverride(database, {
      seriesId,
      recurrenceId: fixture.recurrenceId,
      actorId: 1,
      reminderOffsets: [60],
    }).event.id);

    const due = database.prepare(`
      SELECT COUNT(*) AS count FROM reminders
      WHERE entity_type = 'event' AND entity_id = ? AND remind_at <= ?
    `);
    observed.push({
      label: fixture.label,
      remindAt: database.prepare(`
        SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?
      `).all(childId).map((row) => row.remind_at),
      dueOneMinuteEarlier: due.get(childId, fixture.notYetAt).count,
      dueAtTheLeadTime: due.get(childId, fixture.dueAt).count,
    });
  }

  assert.deepEqual(observed, fixtures.map((fixture) => ({
    label: fixture.label,
    remindAt: [fixture.expected],
    dueOneMinuteEarlier: 0,
    dueAtTheLeadTime: 1,
  })));
});

/**
 * #1291, die LESENDE Seite: `reminderState()` vergleicht Vorlaeufe.
 *
 * Seit der Anker dieses PRs ein Zeitpunkt ist, darf ihn der Vergleich nicht
 * mehr als Wanduhrzeit lesen. Tat er es, stand in `offsetMs` nicht der Vorlauf,
 * sondern `Vorlauf + Zonenoffset` - und der Zonenoffset wechselt an der
 * DST-Grenze. Zwei Vorkommen beidseits des 25.10.2026 heben den Unterschied
 * damit genau auf: 60 Minuten Vorlauf in der Sommerzeit und 120 Minuten in der
 * Winterzeit ergeben beide 180.
 *
 * `sameReminderState()` meldet die beiden dann als gleich, und der Aufrufer
 * nimmt das woertlich: er loescht die Erinnerungen des Kindes, streicht
 * `reminders` aus `overridden_fields` und raeumt, wenn nichts uebrig bleibt,
 * das Kind-Ereignis samt Ausnahmezeile ab. Die abweichende Erinnerung des
 * Nutzers verschwindet still.
 *
 * BEIDE RICHTUNGEN IN EINEM VERGLEICH. Ein Test nur auf „bleibt erhalten" waere
 * auch von einem Vergleich gruen, der nie wieder etwas gleich findet; die
 * zweite Lage haelt fest, dass ein wirklich gleicher Vorlauf weiterhin auf die
 * Serie zurueckfaellt. Gemessen wird der Datenbankzustand nach dem Schreiben,
 * nicht der Rueckgabewert allein.
 */
test('an occurrence reminder lead survives the DST boundary its zone offset would cancel', () => {
  const fixtures = [
    {
      label: 'abweichender Vorlauf (120 statt 60) bleibt ein Override',
      occurrenceOffset: 120,
      // 2026-11-02 09:00 Europe/Berlin ist Winterzeit (UTC+1) = 08:00 UTC,
      // 120 Minuten Vorlauf = 06:00 UTC. Die Serie steht auf 06:00 UTC mit 60
      // Minuten Vorlauf aus der Sommerzeit - DIESELBE Uhrzeit, ein anderer
      // Vorlauf. Auf der Wanduhr-Achse gelesen sind beide 180 Minuten.
      expected: {
        restored: false,
        childReminders: ['2026-11-02T06:00:00'],
        overriddenFields: '["reminders"]',
        exceptionRows: 1,
      },
    },
    {
      label: 'gleicher Vorlauf (60) faellt weiterhin auf die Serie zurueck',
      occurrenceOffset: 60,
      // 08:00 UTC minus 60 Minuten = 07:00 UTC. Derselbe Vorlauf wie die Serie,
      // also kein Override - das Kind-Ereignis und seine Ausnahmezeile gehen.
      expected: {
        restored: true,
        childReminders: [],
        overriddenFields: null,
        exceptionRows: 0,
      },
    },
  ];
  const observed = fixtures.map((fixture) => {
    const database = createDatabase();
    setHouseholdTimeZone(database, 'Europe/Berlin');
    const seriesId = Number(insertSeries(database, {
      title: 'Reminder lead across the DST boundary',
      start_datetime: '2026-10-01T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
    }));
    // Die Erinnerung der Serie, so wie der Dialog sie schreibt: naiv-UTC.
    // 2026-10-01 09:00 Europe/Berlin ist Sommerzeit (UTC+2) = 07:00 UTC,
    // 60 Minuten Vorlauf = 06:00 UTC.
    database.prepare(`
      INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, '2026-10-01T06:00:00', 1)
    `).run(seriesId);

    const result = upsertOccurrenceOverride(database, {
      seriesId,
      recurrenceId: '2026-11-02',
      actorId: 1,
      reminderOffsets: [fixture.occurrenceOffset],
    });
    const child = database.prepare(`
      SELECT id, overridden_fields FROM calendar_events
      WHERE recurrence_parent_id = ? AND recurrence_id = ?
    `).get(seriesId, '2026-11-02T09:00:00');
    return {
      label: fixture.label,
      restored: result.restored === true,
      childReminders: child ? database.prepare(`
        SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?
        ORDER BY remind_at
      `).all(child.id).map((row) => row.remind_at) : [],
      overriddenFields: child ? child.overridden_fields : null,
      exceptionRows: database.prepare(`
        SELECT COUNT(*) AS count FROM calendar_event_exceptions
        WHERE event_id = ? AND exception_date = ?
      `).get(seriesId, '2026-11-02T09:00:00').count,
      // Die Erinnerung der Serie bleibt in beiden Lagen unangetastet.
      seriesReminders: database.prepare(`
        SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?
      `).all(seriesId).map((row) => row.remind_at),
    };
  });

  assert.deepEqual(observed, fixtures.map((fixture) => ({
    label: fixture.label,
    ...fixture.expected,
    seriesReminders: ['2026-10-01T06:00:00'],
  })));
});

/**
 * #1300: Wird ein Termin verschoben, nimmt seine Erinnerung den VORLAUF mit -
 * nicht ihre Uhrzeit.
 *
 * Die drei Verschiebe-Stellen dieses Moduls (`shiftOwnedReminders()`,
 * `copyReminderState()`, `copyResolvedReminderState()`) bildeten den Abstand
 * zwischen altem und neuem Anker auf der WANDUHR-Achse und addierten ihn auf
 * `reminders.remind_at` - eine Spalte, die einen ZEITPUNKT meint. Innerhalb
 * derselben Zonenlage geht das auf, ueber eine DST-Grenze nicht: zwischen
 * 2026-03-20T09:00 und 2026-07-20T09:00 Europe/Berlin liegen 122 Wanduhr-Tage,
 * aber nur 121 Tage und 23 Stunden echte Zeit. Diese Stunde wanderte in die
 * Erinnerung, und bei 60 Minuten Vorlauf landete sie exakt auf dem
 * Terminbeginn. Weil "zum Startzeitpunkt" ein gueltiges Preset ist, sieht
 * Vorlauf 0 gewollt aus und meldet sich nie.
 *
 * #1291/#1302 haben die schreibende und die lesende Seite auf die
 * Zeitpunkt-Achse geholt (`reminderAnchorInstantMs()`/`remindAtInstantMs()`);
 * die drei Verschiebe-Stellen wurden damals nicht mitgezogen.
 *
 * GEMESSEN WIRD DER WECKER, NICHT NUR DIE ZEILE. `2026-07-20T07:00:00` sagt
 * niemandem etwas; erst in der Haushaltszone zurueckgerechnet steht dort
 * 09:00 - der Terminbeginn. Jede Lage traegt deshalb beide Werte.
 *
 * Die dritte Lage jeder Tabelle ueberquert KEINE Grenze: sie haelt fest, dass
 * eine gewoehnliche Verschiebung unveraendert bleibt.
 */

/** Die Erinnerungen eines Termins als gespeicherte Zeile UND als Ortszeit-Wecker. */
function reminderWallTimes(database, eventId, zone) {
  return database.prepare(`
    SELECT remind_at FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
    ORDER BY remind_at, created_by
  `).all(eventId).map((row) => ({
    stored: row.remind_at,
    // Die Spalte ist naiv-UTC: das angehaengte "Z" benennt die Zone, in der die
    // Zeile wirklich steht - anders als in `wallTimeMs()`, wo es eine Notluege
    // ist, damit sich zwei Wanduhrzeiten abziehen lassen.
    local: utcToWall(`${row.remind_at}Z`, zone),
  }));
}

test('a moved series keeps its reminder lead across a DST boundary', () => {
  const fixtures = [
    {
      label: 'nach vorn ueber die Grenze: Maerz (UTC+1) -> Juli (UTC+2)',
      start: '2026-03-20T09:00:00',
      // 09:00 Europe/Berlin ist am 20.03. Winterzeit (UTC+1) = 08:00 UTC,
      // 60 Minuten Vorlauf = 07:00 UTC.
      reminder: '2026-03-20T07:00:00',
      moved: '2026-07-20T09:00:00',
      // 09:00 Ortszeit ist am 20.07. Sommerzeit (UTC+2) = 07:00 UTC, der
      // Vorlauf also 06:00 UTC. Die Wanduhr-Rechnung addierte 122 volle Tage
      // und kam auf 07:00 UTC - den Terminbeginn selbst, Vorlauf 0.
      expected: [{ stored: '2026-07-20T06:00:00', local: { date: '2026-07-20', time: '08:00:00' } }],
    },
    {
      label: 'zurueck ueber die Grenze: Juli (UTC+2) -> Maerz (UTC+1)',
      start: '2026-07-20T09:00:00',
      reminder: '2026-07-20T06:00:00',
      moved: '2026-03-20T09:00:00',
      // Gegenrichtung: die Wanduhr-Rechnung lieferte hier 06:00 UTC und damit
      // 120 Minuten Vorlauf statt 60. Eine Grenze, die nur in EINE Richtung
      // geprueft wird, laesst den halben Fehler stehen.
      expected: [{ stored: '2026-03-20T07:00:00', local: { date: '2026-03-20', time: '08:00:00' } }],
    },
    {
      label: 'ohne Grenze: derselbe Zonenversatz auf beiden Seiten',
      start: '2026-07-20T09:00:00',
      reminder: '2026-07-20T06:00:00',
      moved: '2026-07-27T10:30:00',
      // Nicht-Regression: ohne Grenzueberquerung sind Wanduhr- und
      // Zeitpunkt-Abstand gleich, das Ergebnis darf sich nicht aendern.
      expected: [{ stored: '2026-07-27T07:30:00', local: { date: '2026-07-27', time: '09:30:00' } }],
    },
    {
      label: 'ganztaegig ueber die Grenze: reines Datum als Anker',
      start: '2026-03-20',
      reminder: '2026-03-20T07:00:00',
      moved: '2026-07-20',
      // Ein ganztaegiges Vorkommen hat keine Uhrzeit; `reminderAnchorInstantMs()`
      // setzt es auf 09:00 Ortszeit - dieselbe Annahme, die der Dialog trifft.
      // Der Anker wandert damit von 08:00 auf 07:00 UTC, der Vorlauf bleibt.
      expected: [{ stored: '2026-07-20T06:00:00', local: { date: '2026-07-20', time: '08:00:00' } }],
    },
  ];
  const observed = fixtures.map((fixture) => {
    const database = createDatabase();
    const seriesId = Number(insertSeries(database, {
      title: 'Moved across the boundary',
      start_datetime: fixture.start,
      recurrence_rule: 'FREQ=MONTHLY',
    }));
    database.prepare(`
      INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, ?, 1)
    `).run(seriesId, fixture.reminder);
    updateSeriesWithOverrides(database, {
      seriesId,
      actorId: 1,
      changes: { start_datetime: fixture.moved },
    });
    return {
      label: fixture.label,
      start: database.prepare('SELECT start_datetime FROM calendar_events WHERE id = ?')
        .get(seriesId).start_datetime,
      reminders: reminderWallTimes(database, seriesId, 'Europe/Berlin'),
    };
  });
  assert.deepEqual(observed, fixtures.map((fixture) => ({
    label: fixture.label,
    start: fixture.moved,
    reminders: fixture.expected,
  })));
});

/**
 * Dieselbe Achse an `copyReminderState()`, ueber ihren echten Aufrufweg.
 *
 * Erreicht wird sie, wenn ein Vorkommen seine Erinnerungen NICHT besitzt und
 * trotzdem eigene bekommt - hier ueber eine abweichende Zuweisung. Die
 * Erinnerung der Serie wird dann auf den Anker des Vorkommens kopiert, und
 * `fanOutEventReminders()` verteilt sie an die Zugewiesenen. Ein Aufruf des
 * Helfers von aussen wuerde genau diese Verdrahtung nicht messen.
 */
test('an occurrence inheriting series reminders copies the lead, not the clock time', () => {
  const fixtures = [
    {
      label: 'nach vorn ueber die Grenze',
      start: '2026-03-20T09:00:00',
      reminder: '2026-03-20T07:00:00',
      recurrenceId: '2026-07-20',
      stored: '2026-07-20T06:00:00',
      local: { date: '2026-07-20', time: '08:00:00' },
    },
    {
      label: 'zurueck ueber die Grenze',
      start: '2026-07-20T09:00:00',
      reminder: '2026-07-20T06:00:00',
      recurrenceId: '2026-11-20',
      stored: '2026-11-20T07:00:00',
      local: { date: '2026-11-20', time: '08:00:00' },
    },
    {
      label: 'ohne Grenze',
      start: '2026-07-20T09:00:00',
      reminder: '2026-07-20T06:00:00',
      recurrenceId: '2026-08-20',
      stored: '2026-08-20T06:00:00',
      local: { date: '2026-08-20', time: '08:00:00' },
    },
  ];
  const observed = fixtures.map((fixture) => {
    const database = createDatabase();
    const seriesId = Number(insertSeries(database, {
      title: 'Inherited occurrence reminder',
      start_datetime: fixture.start,
      recurrence_rule: 'FREQ=MONTHLY',
      assigned_to: 2,
    }));
    database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 2)')
      .run(seriesId);
    database.prepare(`
      INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, ?, 1)
    `).run(seriesId, fixture.reminder);

    const child = upsertOccurrenceOverride(database, {
      seriesId,
      recurrenceId: fixture.recurrenceId,
      actorId: 1,
      assignments: [2, 3],
    }).event;
    return {
      label: fixture.label,
      reminders: reminderWallTimes(database, Number(child.id), 'Europe/Berlin'),
      // Die Serie behaelt ihre eigene Zeile unveraendert.
      seriesReminders: reminderWallTimes(database, seriesId, 'Europe/Berlin')
        .map((row) => row.stored),
    };
  });
  assert.deepEqual(observed, fixtures.map((fixture) => ({
    label: fixture.label,
    // Die kopierte Zeile der Erstellerin plus die zwei verteilten Kopien -
    // alle drei auf demselben Zeitpunkt.
    reminders: [
      { stored: fixture.stored, local: fixture.local },
      { stored: fixture.stored, local: fixture.local },
      { stored: fixture.stored, local: fixture.local },
    ],
    seriesReminders: [fixture.reminder],
  })));
});

/**
 * Und dieselbe Achse an `copyResolvedReminderState()`, ueber den Schnitt
 * "dieser und alle folgenden": die Erinnerungen der alten Serie ziehen auf die
 * Nachfolgerin um, deren Anker der Schnitttag ist.
 */
test('a following split carries the reminder lead across a DST boundary', () => {
  const fixtures = [
    {
      label: 'nach vorn ueber die Grenze',
      start: '2026-03-20T09:00:00',
      reminder: '2026-03-20T07:00:00',
      splitAt: '2026-07-20',
      stored: '2026-07-20T06:00:00',
      local: { date: '2026-07-20', time: '08:00:00' },
    },
    {
      label: 'zurueck ueber die Grenze',
      start: '2026-07-20T09:00:00',
      reminder: '2026-07-20T06:00:00',
      splitAt: '2026-11-20',
      stored: '2026-11-20T07:00:00',
      local: { date: '2026-11-20', time: '08:00:00' },
    },
    {
      label: 'ohne Grenze',
      start: '2026-07-20T09:00:00',
      reminder: '2026-07-20T06:00:00',
      splitAt: '2026-08-20',
      stored: '2026-08-20T06:00:00',
      local: { date: '2026-08-20', time: '08:00:00' },
    },
  ];
  const observed = fixtures.map((fixture) => {
    const database = createDatabase();
    const seriesId = Number(insertSeries(database, {
      title: 'Split across the boundary',
      start_datetime: fixture.start,
      recurrence_rule: 'FREQ=MONTHLY',
    }));
    database.prepare(`
      INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, ?, 1)
    `).run(seriesId, fixture.reminder);

    const successorId = Number(splitSeries(database, {
      seriesId,
      recurrenceId: fixture.splitAt,
      actorId: 1,
      changes: { title: 'Successor' },
    }).series.id);
    return {
      label: fixture.label,
      reminders: reminderWallTimes(database, successorId, 'Europe/Berlin'),
      // Die abgeschnittene Serie behaelt ihre eigene Erinnerung.
      seriesReminders: reminderWallTimes(database, seriesId, 'Europe/Berlin')
        .map((row) => row.stored),
    };
  });
  assert.deepEqual(observed, fixtures.map((fixture) => ({
    label: fixture.label,
    reminders: [{ stored: fixture.stored, local: fixture.local }],
    seriesReminders: [fixture.reminder],
  })));
});

/**
 * #1300, zweite Runde: die Umrechnung selbst muss eindeutig sein.
 *
 * Die erste Fassung rechnete den Anker ueber `storedToInstantMs()` und damit
 * ueber `localToUTC()` - die Ein-Durchgang-Fassung. Die liest die lokalen
 * Ziffern als UTC, bestimmt den Zonen-Offset AN DIESEM falschen Punkt und
 * wendet ihn einmal an. Rund um eine DST-Grenze bildet das ein ganzes
 * Wanduhr-Band auf DENSELBEN Zeitpunkt ab; gemessen in Europe/Berlin
 * (`localToUTC` -> `utcToWall`, Rundlauf):
 *
 *   2026-03-29T00:30 -> 2026-03-28T23:30:00Z -> zurueck 2026-03-29T00:30  ok
 *   2026-03-29T01:30 -> 2026-03-28T23:30:00Z -> zurueck 2026-03-29T00:30  daneben
 *   2026-03-29T02:30 -> 2026-03-29T00:30:00Z -> zurueck 2026-03-29T01:30  daneben
 *   2026-10-25T01:30 -> 2026-10-25T00:30:00Z -> zurueck 2026-10-25T02:30  daneben
 *
 * 00:30 und 01:30 ergeben denselben Zeitpunkt. Betroffen ist nicht nur die
 * Luecken- oder die doppelte Stunde, sondern jede Wanduhrzeit von 01:00 bis
 * 01:59 am Umstelltag. Auf dieser Achse wurde die Differenz zweier Anker
 * gebildet - eine Verschiebung von 00:30 auf 01:30 kam als NULL heraus, eine
 * Verschiebung aus dem Februar in dieses Band um eine Stunde zu kurz. Der
 * Anker laeuft deshalb seit dieser Runde ueber `storedToInstantMsPrecise()`
 * und damit ueber die Zwei-Pass-Fixpunkt-Fassung `localToUTCPrecise()`.
 *
 * GEMESSEN WIRD DER VORLAUF, NICHT DIE UHRZEIT. Der erwartete Zeitpunkt des
 * Terminbeginns steht als handabgeleitete UTC-Konstante in der Vorgabe, der
 * Vorlauf faellt aus ihr und der beobachteten Zeile. Ein Vergleich gegen die
 * Ortszeit taugt hier nicht: in der doppelten Stunde ist die Wanduhrzeit
 * zweideutig, sie kann die Antwort also gar nicht ausdruecken.
 *
 * FUENF DER SECHS LAGEN WAREN ROT, DIE SECHSTE NICHT. Die doppelte Stunde
 * (25.10. 02:30) rechneten beide Fassungen gleich; sie steht hier nicht als
 * Regressionswaechter, sondern weil es dort ZWEI richtige Antworten gibt und
 * eine Zusicherung, die offenliesse welche, nichts hielte. Welche es ist und
 * warum, steht an der Lage selbst.
 *
 * Die 2026er Grenzen von Europe/Berlin: 2026-03-29T01:00:00Z springt die Uhr
 * von 02:00 CET (+01:00) auf 03:00 CEST (+02:00), 2026-10-25T01:00:00Z faellt
 * sie von 03:00 CEST auf 02:00 CET zurueck.
 */
test('a moved series keeps its reminder lead inside the hour the conversion could not tell apart', () => {
  const fixtures = [
    {
      label: 'von ausserhalb ins Band: Februar -> 29.03. 01:30 (noch CET)',
      // 09:00 am 20.02. ist CET (+01:00) = 08:00Z, 60 Minuten Vorlauf = 07:00Z.
      start: '2026-02-20T09:00:00',
      reminder: '2026-02-20T07:00:00',
      // 01:30 am 29.03. liegt VOR dem Sprung um 01:00Z, ist also noch CET
      // (+01:00) = 2026-03-29T00:30:00Z.
      moved: '2026-03-29T01:30:00',
      movedUtc: '2026-03-29T00:30:00Z',
      // Die Ein-Durchgang-Fassung las den Zielanker als 2026-03-28T23:30:00Z,
      // eine Stunde zu frueh; der Vorlauf wuchs damit auf 120 Minuten. Diese
      // Lage ist zugleich ein Regressionswaechter: vor #1300 rechnete die
      // Stelle auf der Wanduhr-Achse und lag hier RICHTIG.
      stored: '2026-03-28T23:30:00',
    },
    {
      label: 'innerhalb des Tages ueber den Sprung: 01:30 (CET) -> 03:30 (CEST)',
      start: '2026-03-29T01:30:00',
      reminder: '2026-03-28T23:30:00',
      // 03:30 liegt NACH dem Sprung, ist CEST (+02:00) = 2026-03-29T01:30:00Z.
      moved: '2026-03-29T03:30:00',
      movedUtc: '2026-03-29T01:30:00Z',
      // Der Quellanker war um eine Stunde zu frueh gelesen, die Verschiebung
      // damit um eine Stunde zu gross: die Erinnerung landete exakt auf dem
      // Terminbeginn, Vorlauf 0 - genau das Symptom, das #1300 beseitigt.
      stored: '2026-03-29T00:30:00',
    },
    {
      label: 'aus dem Band heraus: 29.03. 01:30 -> April',
      start: '2026-03-29T01:30:00',
      reminder: '2026-03-28T23:30:00',
      moved: '2026-04-20T09:00:00',
      movedUtc: '2026-04-20T07:00:00Z',
      stored: '2026-04-20T06:00:00',
    },
    {
      label: 'eine Stunde innerhalb des Bandes: 00:30 -> 01:30, beide CET',
      // Beide Uhrzeiten gibt es wirklich, und sie liegen eine echte Stunde
      // auseinander. Die Ein-Durchgang-Fassung bildete beide auf
      // 2026-03-28T23:30:00Z ab: die Verschiebung kam als 0 heraus, der
      // Fruehausstieg auf `shift === 0` liess `remind_at` stehen, und der
      // Vorlauf wuchs still von 60 auf 120 Minuten. Der Termin bewegte sich,
      // die Erinnerung nicht, und nichts meldete es.
      start: '2026-03-29T00:30:00',
      reminder: '2026-03-28T22:30:00',
      moved: '2026-03-29T01:30:00',
      movedUtc: '2026-03-29T00:30:00Z',
      stored: '2026-03-28T23:30:00',
    },
    {
      label: 'ins Herbstband: September -> 25.10. 01:30 (noch CEST)',
      // 09:00 am 20.09. ist CEST (+02:00) = 07:00Z, Vorlauf 60 = 06:00Z.
      start: '2026-09-20T09:00:00',
      reminder: '2026-09-20T06:00:00',
      // 01:30 am 25.10. liegt VOR dem Ruecksprung um 01:00Z und ist damit
      // eindeutig CEST (+02:00) = 2026-10-24T23:30:00Z. Die
      // Ein-Durchgang-Fassung las 2026-10-25T00:30:00Z, eine Stunde zu spaet.
      moved: '2026-10-25T01:30:00',
      movedUtc: '2026-10-24T23:30:00Z',
      stored: '2026-10-24T22:30:00',
    },
    {
      label: 'in die doppelte Stunde: September -> 25.10. 02:30',
      start: '2026-09-20T09:00:00',
      reminder: '2026-09-20T06:00:00',
      // 02:30 am 25.10. gibt es ZWEIMAL: einmal als CEST (+02:00,
      // 2026-10-25T00:30:00Z) und einmal als CET (+01:00,
      // 2026-10-25T01:30:00Z). Beide waeren richtig, und eine Zusicherung, die
      // offenliesse welche, wuerde nichts halten.
      //
      // Gewaehlt ist die SPAETERE, also die Lage nach der Umstellung (CET).
      // Das ist keine Vorliebe, sondern das dokumentierte Ergebnis von
      // `localToUTCPrecise()`: der erste Durchgang liest den Offset an
      // 2026-10-25T02:30:00Z ab, das ist CET, und findet mit ihm bei
      // 01:30:00Z sofort seinen Fixpunkt. Dieselbe Regel gilt im
      // Schichtplan-Sync, der denselben Helfer benutzt.
      moved: '2026-10-25T02:30:00',
      movedUtc: '2026-10-25T01:30:00Z',
      stored: '2026-10-25T00:30:00',
    },
  ];
  const observed = fixtures.map((fixture) => {
    const database = createDatabase();
    const seriesId = Number(insertSeries(database, {
      title: 'Moved inside the ambiguous band',
      start_datetime: fixture.start,
      recurrence_rule: 'FREQ=MONTHLY',
    }));
    database.prepare(`
      INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, ?, 1)
    `).run(seriesId, fixture.reminder);
    updateSeriesWithOverrides(database, {
      seriesId,
      actorId: 1,
      changes: { start_datetime: fixture.moved },
    });
    const rows = database.prepare(`
      SELECT remind_at FROM reminders
      WHERE entity_type = 'event' AND entity_id = ?
      ORDER BY remind_at
    `).all(seriesId);
    return {
      label: fixture.label,
      reminders: rows.map((row) => ({
        stored: row.remind_at,
        // Der Vorlauf faellt aus dem handabgeleiteten Zielzeitpunkt und der
        // beobachteten Zeile - kein Helfer aus dem Modul unter Test.
        leadMinutes: (Date.parse(fixture.movedUtc) - Date.parse(`${row.remind_at}Z`)) / 60000,
      })),
    };
  });
  assert.deepEqual(observed, fixtures.map((fixture) => ({
    label: fixture.label,
    reminders: [{ stored: fixture.stored, leadMinutes: 60 }],
  })));
});

test('restoring the actor reminder keeps every other owner state reachable', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Complete reminder state',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 2,
    created_by: 2,
  }));
  database.prepare(`
    INSERT INTO event_assignments (event_id, user_id) VALUES (?, 2), (?, 3)
  `).run(seriesId, seriesId);
  database.prepare(`
    INSERT INTO reminders
      (entity_type, entity_id, remind_at, dismissed, created_by, assigned_from)
    VALUES ('event', ?, '2026-10-01T08:00:00', 0, 2, NULL),
           ('event', ?, '2026-10-01T08:00:00', 1, 3, 2)
  `).run(seriesId, seriesId);

  const created = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    isAdmin: true,
    changes: { title: 'Admin edits occurrence' },
    reminderOffsets: [30],
  }).event;
  database.prepare(`
    DELETE FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? AND created_by = 3
  `).run(created.id);
  database.prepare(`
    INSERT INTO reminders
      (entity_type, entity_id, remind_at, dismissed, created_by, assigned_from)
    VALUES ('event', ?, '2026-10-02T07:00:00', 1, 3, NULL)
  `).run(created.id);

  const restoredActor = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    isAdmin: true,
    reminderOffsets: [],
  }).event;
  const child = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(created.id);

  assert.equal(child.overridden_fields, '["title","reminders"]');
  assert.equal(restoredActor.reminder_owner_id, Number(created.id));
  assert.deepEqual(database.prepare(`
    SELECT created_by, assigned_from, remind_at, dismissed FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
    ORDER BY created_by, assigned_from
  `).all(created.id).map((row) => ({ ...row })), [
    { created_by: 2, assigned_from: null, remind_at: '2026-10-02T08:00:00', dismissed: 0 },
    { created_by: 3, assigned_from: null, remind_at: '2026-10-02T07:00:00', dismissed: 1 },
  ]);
});

test('only-this deletion removes a replacement but preserves its EXDATE', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  for (const recurrenceId of ['2026-10-02', '2026-10-03']) {
    upsertOccurrenceOverride(database, {
      seriesId,
      recurrenceId,
      actorId: 1,
      changes: { title: `Override ${recurrenceId}` },
    });
  }

  deleteOccurrence(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
  });

  assert.deepEqual(database.prepare(`
    SELECT recurrence_id FROM calendar_events
    WHERE recurrence_parent_id = ? ORDER BY recurrence_id
  `).all(seriesId).map((row) => row.recurrence_id), ['2026-10-03T09:00:00']);
  assert.deepEqual(database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions
    WHERE event_id = ? ORDER BY exception_date
  `).all(seriesId).map((row) => row.exception_date), ['2026-10-02T09:00:00', '2026-10-03T09:00:00']);
});

test('following deletion truncates later state and delegates the first slot to whole deletion', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  for (const recurrenceId of ['2026-10-02', '2026-10-03']) {
    upsertOccurrenceOverride(database, {
      seriesId,
      recurrenceId,
      actorId: 1,
      changes: { title: `Override ${recurrenceId}` },
    });
  }
  database.prepare(`
    INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)
  `).run(seriesId, '2026-10-04');

  const truncated = truncateSeries(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
  });

  assert.equal(truncated.wholeSeries, false);
  assert.equal(database.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
    .get(seriesId).recurrence_rule, 'FREQ=DAILY;UNTIL=20261002');
  assert.deepEqual(database.prepare(`
    SELECT recurrence_id FROM calendar_events
    WHERE recurrence_parent_id = ? ORDER BY recurrence_id
  `).all(seriesId).map((row) => row.recurrence_id), ['2026-10-02T09:00:00']);
  assert.deepEqual(database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions
    WHERE event_id = ? ORDER BY exception_date
  `).all(seriesId).map((row) => row.exception_date), [
    '2026-10-02T09:00:00',
    '2026-10-03T09:00:00',
    '2026-10-04',
  ]);

  const wholeId = Number(insertSeries(database, {
    start_datetime: '2026-11-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  upsertOccurrenceOverride(database, {
    seriesId: wholeId,
    recurrenceId: '2026-11-02',
    actorId: 1,
    changes: { title: 'Cascades with parent' },
  });
  const whole = truncateSeries(database, {
    seriesId: wholeId,
    recurrenceId: '2026-11-01',
    actorId: 1,
  });
  assert.equal(whole.wholeSeries, true);
  assert.equal(database.prepare('SELECT 1 FROM calendar_events WHERE id = ?').get(wholeId), undefined);
});

test('following deletion keeps detached and deleted slots suppressed after rule extension', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Truncated master',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-07',
    actorId: 1,
    changes: { title: 'Detached 2026-10-07' },
  });
  updateSeriesWithOverrides(database, {
    seriesId,
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH' },
    confirmedOrphanCount: 1,
  });
  updateSeriesWithOverrides(database, {
    seriesId,
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=DAILY' },
  });
  deleteOccurrence(database, {
    seriesId,
    recurrenceId: '2026-10-06',
    actorId: 1,
  });

  truncateSeries(database, {
    seriesId,
    recurrenceId: '2026-10-05',
    actorId: 1,
  });
  assert.deepEqual(database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions
    WHERE event_id = ? ORDER BY exception_date
  `).all(seriesId).map((row) => row.exception_date), ['2026-10-06T09:00:00', '2026-10-07T09:00:00']);

  updateSeriesWithOverrides(database, {
    seriesId,
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=DAILY' },
  });
  const rows = database.prepare('SELECT * FROM calendar_events').all();
  const expanded = expandAndResolveEventRows(database, rows, '2026-10-06', '2026-10-07');
  assert.equal(expanded.some((event) => event.start_datetime.startsWith('2026-10-06')), false);
  const detachedSlot = expanded.filter((event) =>
    event.start_datetime.startsWith('2026-10-07'));
  assert.equal(detachedSlot.length, 1);
  assert.equal(detachedSlot[0].title, 'Detached 2026-10-07');
});

test('following edit splits, reparents and recomputes replacement markers', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Old title',
    description: 'Old description',
    start_datetime: '2026-10-01T09:00:00',
    end_datetime: '2026-10-01T10:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'New title' },
  });
  upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    changes: { description: 'Third-day note' },
  });
  database.prepare(`
    INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)
  `).run(seriesId, '2026-10-04');

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: {
      title: 'New title',
      start_datetime: '2026-10-02T09:00:00',
      end_datetime: '2026-10-02T10:00:00',
      recurrence_rule: 'FREQ=DAILY',
    },
  });
  const successorId = Number(result.series.id);

  assert.notEqual(successorId, seriesId);
  assert.equal(database.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
    .get(seriesId).recurrence_rule, 'FREQ=DAILY;UNTIL=20261001');
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM calendar_events
    WHERE recurrence_parent_id = ? AND recurrence_id = '2026-10-02T09:00:00'
  `).get(successorId).count, 0, 'the selected replacement became successor defaults');
  const future = database.prepare(`
    SELECT title, description, overridden_fields, recurrence_parent_id
    FROM calendar_events WHERE recurrence_id = '2026-10-03T09:00:00'
  `).get();
  assert.equal(Number(future.recurrence_parent_id), successorId);
  assert.equal(future.title, 'New title');
  assert.equal(future.description, 'Third-day note');
  assert.equal(future.overridden_fields, '["description"]');
  for (const child of database.prepare(`
    SELECT * FROM calendar_events WHERE recurrence_parent_id = ?
  `).all(successorId)) {
    assert.doesNotThrow(() => resolveOccurrence(database, child, result.series));
  }
  assert.deepEqual(database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions
    WHERE event_id = ? ORDER BY exception_date
  `).all(successorId).map((row) => row.exception_date), ['2026-10-03T09:00:00', '2026-10-04T09:00:00'],
  'die alte Ausnahme wandert umgeschluesselt mit (#2034)');
});

test('following update rejects excluded first and later slots without linked replacements', () => {
  for (const recurrenceId of ['2026-10-01', '2026-10-07']) {
    const database = createDatabase();
    const seriesId = Number(insertSeries(database, {
      title: 'Deleted split slot master',
      start_datetime: '2026-10-01T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
    }));
    deleteOccurrence(database, { seriesId, recurrenceId, actorId: 1 });
    const storedKey = `${recurrenceId}T09:00:00`;

    assert.throws(() => splitSeries(database, {
      seriesId,
      recurrenceId,
      actorId: 1,
      changes: { title: 'Must stay deleted' },
    }), (error) => error instanceof CalendarOccurrenceError
      && error.code === 'invalid_recurrence_id');
    assert.equal(database.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
      .get(seriesId).recurrence_rule, 'FREQ=DAILY');
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM calendar_event_exceptions
      WHERE event_id = ? AND exception_date = ?
    `).get(seriesId, storedKey).count, 1);
    assert.equal(database.prepare(`
      SELECT COUNT(*) AS count FROM calendar_events
      WHERE id != ? AND recurrence_rule IS NOT NULL
    `).get(seriesId).count, 0);
  }
});

test('following update revalidates an excluded slot inside its write transaction', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Concurrent delete master',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-07',
    actorId: 1,
    changes: { title: 'Linked before split' },
  });

  const originalExec = database.exec.bind(database);
  let injectedDelete = false;
  database.exec = (sql) => {
    // The write transaction opens here (withTx: BEGIN, or SAVEPOINT inside an outer one).
    if (!injectedDelete && /^(BEGIN|SAVEPOINT)\b/i.test(String(sql).trim())) {
      injectedDelete = true;
      database.prepare(`
        DELETE FROM calendar_events
        WHERE recurrence_parent_id = ? AND recurrence_id = '2026-10-07T09:00:00'
      `).run(seriesId);
    }
    return originalExec(sql);
  };

  assert.throws(() => splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-07',
    actorId: 1,
    changes: { title: 'Must not become a successor' },
  }), (error) => error instanceof CalendarOccurrenceError
    && error.code === 'invalid_recurrence_id');
  assert.equal(injectedDelete, true);
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM calendar_event_exceptions
    WHERE event_id = ? AND exception_date = '2026-10-07T09:00:00'
  `).get(seriesId).count, 1);
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM calendar_events
    WHERE id != ? AND recurrence_rule IS NOT NULL
  `).get(seriesId).count, 0);
});

test('following split preserves an occurrence-specific assignment primary', () => {
  const database = createDatabase();
  database.prepare('UPDATE users SET avatar_color = ? WHERE id = 2').run('#FF9500');
  const seriesId = Number(insertSeries(database, {
    title: 'Primary assignment series',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 1,
  }));
  database.prepare(`
    INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1), (?, 2)
  `).run(seriesId, seriesId);
  const future = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    assignments: [2, 1],
  }).event;

  const split = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=DAILY' },
  });
  const child = database.prepare(`
    SELECT e.*, u.display_name AS assigned_name, u.avatar_color AS assigned_color,
           (SELECT json_group_array(json_object(
             'id', au.id, 'display_name', au.display_name, 'color', au.avatar_color,
             'avatar_data', au.avatar_data
           )) FROM event_assignments ea JOIN users au ON au.id = ea.user_id
             WHERE ea.event_id = e.id) AS assigned_users_json
    FROM calendar_events e LEFT JOIN users u ON u.id = e.assigned_to
    WHERE e.id = ?
  `).get(future.id);
  const resolved = resolveOccurrence(database, child, split.series);

  assert.equal(child.overridden_fields, '["assignments"]');
  assert.equal(child.assigned_to, 2);
  assert.equal(resolved.assigned_to, 2);
  assert.equal(resolved.assigned_color, '#FF9500');
});

test('following edit absorbs the selected replacement even when its new defaults differ', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Original default',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const selected = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Selected old value' },
    reminderOffsets: [15],
  }).event;

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: {
      title: 'Successor new default',
      recurrence_rule: 'FREQ=DAILY',
    },
    reminderOffsets: [30],
  });
  const successorId = Number(result.series.id);

  assert.equal(database.prepare('SELECT title FROM calendar_events WHERE id = ?')
    .get(successorId).title, 'Successor new default');
  assert.equal(database.prepare('SELECT 1 FROM calendar_events WHERE id = ?')
    .get(selected.id), undefined);
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM calendar_events
    WHERE recurrence_parent_id = ? AND recurrence_id = '2026-10-02'
  `).get(successorId).count, 0);
  assert.deepEqual(database.prepare(`
    SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?
  `).all(successorId).map((row) => row.remind_at), ['2026-10-02T06:30:00']);
});

test('following split recomputes a stale exact count before detaching anchor-incompatible children', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Moved split anchor',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Selected child' },
  });
  const future = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    changes: { description: 'Future child' },
  }).event;

  const options = {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: {
      start_datetime: '2026-11-02T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
    },
  };
  assert.throws(() => splitSeries(database, options), (error) =>
    error instanceof CalendarOccurrenceError
    && error.status === 409
    && error.code === 'calendar_override_orphans'
    && error.orphanedOverrideCount === 1);
  assert.equal(database.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
    .get(seriesId).recurrence_rule, 'FREQ=DAILY');
  assert.equal(database.prepare('SELECT recurrence_parent_id FROM calendar_events WHERE id = ?')
    .get(future.id).recurrence_parent_id, seriesId);

  const later = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-04',
    actorId: 1,
    changes: { title: 'Later child' },
  }).event;
  assert.throws(() => splitSeries(database, {
    ...options,
    confirmedOrphanCount: 1,
  }), (error) => error instanceof CalendarOccurrenceError
    && error.status === 409
    && error.orphanedOverrideCount === 2);

  const confirmed = splitSeries(database, { ...options, confirmedOrphanCount: 2 });
  assert.equal(confirmed.orphanedOverrideCount, 2);
  for (const id of [future.id, later.id]) {
    assert.deepEqual({ ...database.prepare(`
      SELECT recurrence_parent_id, recurrence_id, overridden_fields
      FROM calendar_events WHERE id = ?
    `).get(id) }, {
      recurrence_parent_id: null,
      recurrence_id: null,
      overridden_fields: null,
    });
  }
});

test('confirmed following split detaches only incompatible children with attachments and reminders resolved', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Changed split rule',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const incompatible = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    changes: { title: 'Saturday child' },
    attachment: {
      attachment_name: 'saturday.txt',
      attachment_mime: 'text/plain',
      attachment_size: 8,
      attachment_data: null,
      attachment_document_id: 200,
    },
    reminderOffsets: [45],
  }).event;
  const compatible = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-09',
    actorId: 1,
    changes: { description: 'Friday child' },
  }).event;

  const options = {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR' },
  };
  assert.throws(() => splitSeries(database, options), (error) =>
    error instanceof CalendarOccurrenceError
    && error.status === 409
    && error.orphanedOverrideCount === 1);

  const result = splitSeries(database, { ...options, confirmedOrphanCount: 1 });
  assert.equal(result.orphanedOverrideCount, 1);
  assert.deepEqual({ ...database.prepare(`
    SELECT title, start_datetime, attachment_document_id,
           recurrence_parent_id, recurrence_id, overridden_fields
    FROM calendar_events WHERE id = ?
  `).get(incompatible.id) }, {
    title: 'Saturday child',
    start_datetime: '2026-10-03T09:00:00',
    attachment_document_id: 200,
    recurrence_parent_id: null,
    recurrence_id: null,
    overridden_fields: null,
  });
  assert.deepEqual(database.prepare(`
    SELECT remind_at, created_by FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? ORDER BY created_by
  `).all(incompatible.id).map((row) => ({ ...row })), [{
    remind_at: '2026-10-03T06:15:00',
    created_by: 1,
  }]);
  assert.equal(database.prepare('SELECT recurrence_parent_id FROM calendar_events WHERE id = ?')
    .get(compatible.id).recurrence_parent_id, result.series.id);
  assert.deepEqual(database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions
    WHERE event_id = ? ORDER BY exception_date
  `).all(seriesId).map((row) => row.exception_date), []);
});

test('confirmed split gives every inherited orphan an independent attachment ACL and lifecycle', () => {
  const database = createDatabase();
  const insertDocument = ({ name, visibility, storageKey }) => Number(database.prepare(`
    INSERT INTO family_documents
      (name, description, category, status, visibility, original_name, mime_type,
       file_size, content_data, storage_provider, storage_key, created_by)
    VALUES (?, 'clone probe', 'other', 'active', ?, ?, 'text/plain',
            12, 'source bytes', 'local', ?, 1)
  `).run(name, visibility, `${name}.txt`, storageKey).lastInsertRowid);
  const sourceDocumentId = insertDocument({
    name: 'Inherited source',
    visibility: 'private',
    storageKey: 'source-key',
  });
  const childOwnedDocumentId = insertDocument({
    name: 'Child owned',
    visibility: 'family',
    storageKey: 'child-owned-key',
  });
  const seriesId = Number(insertSeries(database, {
    title: 'Inherited orphan documents',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 1,
    visibility: 'private',
  }));
  database.prepare(`
    UPDATE calendar_events
    SET attachment_name = 'source.txt', attachment_mime = 'text/plain',
        attachment_size = 12, attachment_document_id = ?
    WHERE id = ?
  `).run(sourceDocumentId, seriesId);
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)')
    .run(seriesId);

  const familyOrphan = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    changes: { title: 'Family orphan', visibility: 'all' },
    assignments: [2],
  }).event;
  const restrictedOrphan = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-04',
    actorId: 1,
    changes: { title: 'Restricted orphan', visibility: 'assignees' },
    assignments: [3],
  }).event;
  const ownedOrphan = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-05',
    actorId: 1,
    changes: { title: 'Owned orphan', visibility: 'all' },
    attachment: {
      attachment_name: 'child-owned.txt',
      attachment_mime: 'text/plain',
      attachment_size: 12,
      attachment_data: null,
      attachment_document_id: childOwnedDocumentId,
    },
  }).event;

  const clonedByOwner = new Map();
  const cloneDocument = (owner, inheritedDocumentId) => {
    const source = database.prepare('SELECT * FROM family_documents WHERE id = ?')
      .get(inheritedDocumentId);
    const documentId = insertDocument({
      name: `${owner} clone`,
      visibility: source.visibility,
      storageKey: `${owner}-clone-key`,
    });
    clonedByOwner.set(owner, documentId);
    return {
      attachment_name: 'source.txt',
      attachment_mime: 'text/plain',
      attachment_size: 12,
      attachment_data: null,
      attachment_document_id: documentId,
    };
  };

  assert.throws(() => splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR' },
    confirmedOrphanCount: 3,
    cloneAttachment: (sourceId) => cloneDocument('successor', sourceId),
  }), (error) => {
    assert.equal(error instanceof CalendarAttachmentCloneRequiredError, true);
    assert.deepEqual(error.requests.map((request) => ({
      owner: request.owner,
      childId: request.childId,
      sourceDocumentId: request.sourceDocumentId,
    })), [
      { owner: 'detached', childId: Number(familyOrphan.id), sourceDocumentId },
      { owner: 'detached', childId: Number(restrictedOrphan.id), sourceDocumentId },
    ]);
    return true;
  });
  assert.equal(clonedByOwner.size, 0);

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR' },
    confirmedOrphanCount: 3,
    cloneAttachment: (sourceId) => cloneDocument('successor', sourceId),
    cloneDetachedAttachment: (childId, sourceId) => cloneDocument(`orphan-${childId}`, sourceId),
    // Die Route reicht das nur mit Dokumente-Schreibrecht und Sicht auf das
    // Dokument herein (#1358); ohne es bleibt das Dokument unangetastet (#1443).
    mayWidenAttachment: () => true,
  });

  const attachmentIdFor = (eventId) => Number(database.prepare(`
    SELECT attachment_document_id FROM calendar_events WHERE id = ?
  `).get(eventId).attachment_document_id);
  const familyDocumentId = attachmentIdFor(familyOrphan.id);
  const restrictedDocumentId = attachmentIdFor(restrictedOrphan.id);
  const successorDocumentId = attachmentIdFor(result.series.id);
  assert.equal(attachmentIdFor(seriesId), sourceDocumentId);
  assert.equal(successorDocumentId, clonedByOwner.get('successor'));
  assert.equal(familyDocumentId, clonedByOwner.get(`orphan-${familyOrphan.id}`));
  assert.equal(restrictedDocumentId, clonedByOwner.get(`orphan-${restrictedOrphan.id}`));
  assert.equal(attachmentIdFor(ownedOrphan.id), childOwnedDocumentId);
  assert.equal(new Set([
    sourceDocumentId,
    successorDocumentId,
    familyDocumentId,
    restrictedDocumentId,
    childOwnedDocumentId,
  ]).size, 5);

  // Each copy now belongs to an event whose audience differs from the master's,
  // whose audience the source followed - so the owner's copy follows its event (#1443).
  assert.deepEqual(database.prepare(`
    SELECT id, visibility FROM family_documents
    WHERE id IN (?, ?, ?) ORDER BY id
  `).all(sourceDocumentId, familyDocumentId, restrictedDocumentId).map((row) => ({ ...row })), [
    { id: sourceDocumentId, visibility: 'private' },
    { id: familyDocumentId, visibility: 'family' },
    { id: restrictedDocumentId, visibility: 'restricted' },
  ]);
  assert.deepEqual(database.prepare(`
    SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id
  `).all(restrictedDocumentId).map((row) => Number(row.user_id)), [3]);

  database.prepare('DELETE FROM family_documents WHERE id = ?').run(familyDocumentId);
  assert.equal(database.prepare('SELECT id FROM family_documents WHERE id = ?')
    .get(familyDocumentId), undefined);
  for (const [eventId, expectedDocumentId] of [
    [seriesId, sourceDocumentId],
    [result.series.id, successorDocumentId],
    [restrictedOrphan.id, restrictedDocumentId],
    [ownedOrphan.id, childOwnedDocumentId],
  ]) {
    assert.equal(attachmentIdFor(eventId), expectedDocumentId);
  }
});

test('split copies of an inherited attachment follow a narrower occurrence, not the master (#1443, review)', () => {
  // Die Quelle folgt dem Publikum des Serienkopfs (fuer alle, also family). Ein
  // privater Serientermin, der den Anhang nur erbt, bekommt beim Teilen oder
  // Abloesen eine Kopie - die muss seinem Publikum folgen, sonst entstuende aus
  // einem privaten Termin ein neues Familien-Dokument.
  const database = createDatabase();
  const insertDocument = (name, visibility) => Number(database.prepare(`
    INSERT INTO family_documents
      (name, visibility, original_name, mime_type, file_size, content_data, created_by)
    VALUES (?, ?, ?, 'text/plain', 4, 'body', 1)
  `).run(name, visibility, `${name}.txt`).lastInsertRowid);
  const sourceDocumentId = insertDocument('family source', 'family');
  const seriesId = Number(insertSeries(database, {
    title: 'Family series',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 1,
    visibility: 'all',
  }));
  database.prepare(`
    UPDATE calendar_events
    SET attachment_name = 'source.txt', attachment_mime = 'text/plain',
        attachment_size = 4, attachment_document_id = ?
    WHERE id = ?
  `).run(sourceDocumentId, seriesId);
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)').run(seriesId);
  for (const recurrenceId of ['2026-10-02', '2026-10-04']) {
    upsertOccurrenceOverride(database, {
      seriesId, recurrenceId, actorId: 1, changes: { title: `Private ${recurrenceId}`, visibility: 'private' },
    });
  }
  const clones = new Map();
  const clone = (owner, sourceId) => {
    const source = database.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(sourceId);
    const documentId = insertDocument(`${owner} clone`, source.visibility);
    clones.set(owner, documentId);
    return {
      attachment_name: 'source.txt', attachment_mime: 'text/plain', attachment_size: 4,
      attachment_data: null, attachment_document_id: documentId,
    };
  };
  splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR' },
    confirmedOrphanCount: 1,
    cloneAttachment: (sourceId) => clone('successor', sourceId),
    cloneDetachedAttachment: (childId, sourceId) => clone('detached', sourceId),
    mayWidenAttachment: () => true,
  });
  const visibility = (id) => database.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(id).visibility;
  assert.equal(clones.size, 2, 'successor and detached orphan each got a copy');
  assert.equal(visibility(sourceDocumentId), 'family', 'the source stays as it was');
  assert.equal(visibility(clones.get('successor')), 'private', 'the successor copy follows the private occurrence');
  assert.equal(visibility(clones.get('detached')), 'private', 'the detached copy follows the private occurrence');
});

test('confirmed following detachment rolls back orphan materialization and EXDATE cleanup atomically', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Rollback split',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const child = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    changes: { title: 'Must stay linked' },
    reminderOffsets: [30],
  }).event;
  database.exec(`
    CREATE TRIGGER fail_split_successor
    BEFORE INSERT ON calendar_events
    WHEN NEW.recurrence_rule = 'FREQ=WEEKLY;BYDAY=FR'
    BEGIN SELECT RAISE(ABORT, 'split rollback probe'); END;
  `);

  assert.throws(() => splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR' },
    confirmedOrphanCount: 1,
  }), /split rollback probe/);
  assert.equal(database.prepare('SELECT recurrence_parent_id FROM calendar_events WHERE id = ?')
    .get(child.id).recurrence_parent_id, seriesId);
  assert.equal(database.prepare('SELECT overridden_fields FROM calendar_events WHERE id = ?')
    .get(child.id).overridden_fields, '["title","reminders"]');
  assert.deepEqual(database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions WHERE event_id = ?
  `).all(seriesId).map((row) => row.exception_date), ['2026-10-03T09:00:00']);
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM reminders WHERE entity_type = 'event' AND entity_id = ?
  `).get(child.id).count, 1);
});

test('following edit preserves timezone and the remaining unchanged COUNT', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Finite Prague series',
    start_datetime: '2026-10-24T07:00:00Z',
    recurrence_rule: 'FREQ=DAILY;COUNT=5',
  }));
  database.prepare('UPDATE calendar_events SET tzid = ? WHERE id = ?')
    .run('Europe/Prague', seriesId);

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-26',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=DAILY;COUNT=5' },
  });
  const successor = database.prepare('SELECT * FROM calendar_events WHERE id = ?')
    .get(result.series.id);
  assert.equal(successor.tzid, 'Europe/Prague');
  assert.equal(successor.recurrence_rule, 'FREQ=DAILY;COUNT=3');
  const oldMaster = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(seriesId);
  const oldRows = expandRecurringEvents([oldMaster], '2026-10-01', '2026-11-10', new Map());
  const newRows = expandRecurringEvents([successor], '2026-10-01', '2026-11-10', new Map());
  assert.equal(oldRows.length + newRows.length, 5);
});

test('following edit preserves COUNT beyond the default expansion limit', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Long finite series',
    start_datetime: '2026-01-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY;COUNT=1500',
  }));

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2028-09-27',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=DAILY;COUNT=1500' },
  });
  const oldMaster = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(seriesId);
  const successor = database.prepare('SELECT * FROM calendar_events WHERE id = ?')
    .get(result.series.id);

  assert.equal(successor.recurrence_rule, 'FREQ=DAILY;COUNT=500');
  const expansionOptions = { maxIterations: MAX_EXPANSION_ITERATIONS };
  const oldRows = expandRecurringEvents(
    [oldMaster], '2026-01-01', '2030-12-31', new Map(), expansionOptions,
  );
  const newRows = expandRecurringEvents(
    [successor], '2026-01-01', '2030-12-31', new Map(), expansionOptions,
  );
  assert.equal(oldRows.length, 1000);
  assert.equal(newRows.length, 500);
  assert.equal(oldRows.length + newRows.length, 1500);
});

test('following edit honors an explicitly changed successor COUNT', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY;COUNT=5',
  }));
  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=DAILY;COUNT=4' },
  });
  assert.equal(database.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
    .get(result.series.id).recurrence_rule, 'FREQ=DAILY;COUNT=4');
});

test('following edit confirms all linked children before successor enters Outlook auto-sync', () => {
  for (const mode of ['visibility', 'assignments', 'selected assignments']) {
    const database = createDatabase();
    const seriesId = Number(insertSeries(database, {
      start_datetime: '2026-10-01T09:00:00',
      visibility: mode === 'visibility' ? 'private' : 'assignees',
      recurrence_rule: 'FREQ=DAILY',
    }));
    insertOutlookAccount(database, { id: 20, autoSyncCalendarId: 'family-calendar', ownerUserId: 2 });
    database.prepare(`INSERT INTO outlook_calendar_selection
      (account_id, calendar_id, calendar_name, enabled, can_edit) VALUES (20, 'family-calendar', 'Family', 1, 1)`).run();
    for (const date of ['2026-10-03', '2026-10-04']) {
      upsertOccurrenceOverride(database, {
        seriesId, recurrenceId: date, actorId: 1, changes: { title: `Edited ${date}` },
      });
    }
    if (mode === 'selected assignments') {
      upsertOccurrenceOverride(database, {
        seriesId, recurrenceId: '2026-10-02', actorId: 1, changes: {}, assignments: [2],
      });
    }
    const options = {
      seriesId, recurrenceId: '2026-10-02', actorId: 1,
      changes: mode === 'visibility' ? { visibility: 'all' } : {},
      ...(mode === 'assignments' ? { assignments: [2] } : {}),
    };
    for (const confirmedOrphanCount of [undefined, 1]) {
      assert.throws(() => splitSeries(database, { ...options, confirmedOrphanCount }),
        (error) => error.code === 'calendar_override_orphans' && error.orphanedOverrideCount === 2, mode);
    }
    const result = splitSeries(database, { ...options, confirmedOrphanCount: 2 });
    assert.equal(result.orphanedOverrideCount, 2);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE recurrence_parent_id = ?')
      .get(result.series.id).n, 0);
    assert.equal(database.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE title LIKE 'Edited %' AND recurrence_parent_id IS NULL")
      .get().n, 2);
  }
});

test('following edit retains unreachable deletion-only exceptions on the successor', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  database.prepare(`
    INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)
  `).run(seriesId, '2026-10-03');
  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR' },
  });
  assert.deepEqual(database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions WHERE event_id = ?
  `).all(result.series.id).map((row) => row.exception_date), ['2026-10-03T09:00:00']);
});

test('following edit with an outbound target suppresses every detached replacement slot', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Outbound split master',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-04',
    actorId: 1,
    changes: { title: 'Future outbound override' },
  });

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { target_google_calendar_id: 'family@test' },
    confirmedOrphanCount: 1,
  });
  const successorId = Number(result.series.id);
  assert.deepEqual(database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions WHERE event_id = ?
  `).all(successorId).map((row) => row.exception_date), ['2026-10-04T09:00:00']);

  const rows = database.prepare('SELECT * FROM calendar_events').all();
  const expanded = expandAndResolveEventRows(database, rows, '2026-10-04', '2026-10-04');
  assert.deepEqual(expanded.map((event) => event.title), ['Future outbound override']);
});

test('following rule split keeps orphan and deletion slots suppressed after a round trip', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Rule split master',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    changes: { title: 'Saturday override' },
  });
  deleteOccurrence(database, {
    seriesId,
    recurrenceId: '2026-10-05',
    actorId: 1,
  });

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR' },
    confirmedOrphanCount: 1,
  });
  const successorId = Number(result.series.id);
  assert.deepEqual(database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions
    WHERE event_id = ? ORDER BY exception_date
  `).all(successorId).map((row) => row.exception_date), ['2026-10-03T09:00:00', '2026-10-05T09:00:00']);

  updateSeriesWithOverrides(database, {
    seriesId: successorId,
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=DAILY' },
  });
  const rows = database.prepare('SELECT * FROM calendar_events').all();
  const expanded = expandAndResolveEventRows(database, rows, '2026-10-03', '2026-10-05');
  const detachedSlot = expanded.filter((event) =>
    event.start_datetime.startsWith('2026-10-03'));
  assert.equal(detachedSlot.length, 1);
  assert.equal(detachedSlot[0].title, 'Saturday override');
  assert.equal(expanded.some((event) => event.start_datetime.startsWith('2026-10-05')), false);
});

test('following edit preserves selected and future occurrence-owned attachments and reminders', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Owned split state',
    start_datetime: '2026-10-01T09:00:00',
    end_datetime: '2026-10-01T10:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const selected = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    attachment: {
      attachment_name: 'selected.txt',
      attachment_mime: 'text/plain',
      attachment_size: 8,
      attachment_data: null,
      attachment_document_id: 100,
    },
    reminderOffsets: [30],
  }).event;
  const future = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    attachment: {
      attachment_name: 'future.txt',
      attachment_mime: 'text/plain',
      attachment_size: 6,
      attachment_data: null,
      attachment_document_id: 200,
    },
    reminderOffsets: [15],
  }).event;

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=DAILY' },
  });
  const successorId = Number(result.series.id);

  assert.equal(database.prepare('SELECT 1 FROM calendar_events WHERE id = ?').get(selected.id), undefined);
  assert.deepEqual({ ...database.prepare(`
    SELECT attachment_document_id, attachment_name FROM calendar_events WHERE id = ?
  `).get(successorId) }, {
    attachment_document_id: 100,
    attachment_name: 'selected.txt',
  });
  assert.deepEqual(database.prepare(`
    SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?
  `).all(successorId).map((row) => row.remind_at), ['2026-10-02T06:30:00']);
  assert.deepEqual({ ...database.prepare(`
    SELECT recurrence_parent_id, attachment_document_id, overridden_fields
    FROM calendar_events WHERE id = ?
  `).get(future.id) }, {
    recurrence_parent_id: successorId,
    attachment_document_id: 200,
    overridden_fields: '["attachment","reminders"]',
  });
  assert.deepEqual(database.prepare(`
    SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?
  `).all(future.id).map((row) => row.remind_at), ['2026-10-03T06:45:00']);
});

test('following edit refreshes future inherited projections and shifts owned reminders', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Projected split state',
    start_datetime: '2026-10-01T09:00:00',
    end_datetime: '2026-10-01T10:00:00',
    assigned_to: 1,
    recurrence_rule: 'FREQ=DAILY',
  }));
  database.prepare('UPDATE calendar_events SET attachment_document_id = 100 WHERE id = ?')
    .run(seriesId);
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)')
    .run(seriesId);
  const future = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    changes: { description: 'Future owned note' },
    reminderOffsets: [30],
  }).event;

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: {
      start_datetime: '2026-10-02T10:00:00',
      end_datetime: '2026-10-02T11:00:00',
      recurrence_rule: 'FREQ=DAILY',
    },
    assignments: [2],
    attachment: { attachment_document_id: 200 },
  });
  const successorId = Number(result.series.id);

  assert.deepEqual({ ...database.prepare(`
    SELECT recurrence_parent_id, recurrence_id, description, start_datetime, assigned_to,
           attachment_document_id, overridden_fields
    FROM calendar_events WHERE id = ?
  `).get(future.id) }, {
    recurrence_parent_id: successorId,
    // Der Ersatz haengt unter dem Schluessel der Folgeserie (10:00), nicht mehr unter 09:00.
    recurrence_id: '2026-10-03T10:00:00',
    description: 'Future owned note',
    start_datetime: '2026-10-03T10:00:00',
    assigned_to: 2,
    attachment_document_id: 200,
    overridden_fields: '["description","reminders"]',
  });
  assert.deepEqual(database.prepare(`
    SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id
  `).all(future.id).map((row) => row.user_id), [2]);
  assert.deepEqual(database.prepare(`
    SELECT remind_at FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? AND assigned_from IS NULL
  `).all(future.id).map((row) => row.remind_at), ['2026-10-03T07:30:00']);
});

test('following split clones inherited attachment ownership for divergent ACLs and lifecycle', () => {
  const cases = [
    {
      label: 'private to family',
      oldVisibility: 'private',
      oldAssignments: [1],
      newVisibility: 'all',
      newAssignments: [2],
      expectedOldDocumentVisibility: 'private',
      expectedOldAccess: [],
      expectedNewDocumentVisibility: 'family',
      expectedNewAccess: [],
      deleteSide: 'new',
    },
    {
      label: 'family to private',
      oldVisibility: 'all',
      oldAssignments: [1],
      newVisibility: 'private',
      newAssignments: [2],
      expectedOldDocumentVisibility: 'family',
      expectedOldAccess: [],
      expectedNewDocumentVisibility: 'private',
      expectedNewAccess: [],
      deleteSide: 'old',
    },
    {
      label: 'divergent restricted memberships',
      oldVisibility: 'assignees',
      oldAssignments: [1],
      newVisibility: 'assignees',
      newAssignments: [2, 3],
      expectedOldDocumentVisibility: 'restricted',
      expectedOldAccess: [1],
      expectedNewDocumentVisibility: 'restricted',
      expectedNewAccess: [2, 3],
      deleteSide: 'new',
    },
  ];

  for (const scenario of cases) {
    const database = createDatabase();
    const originalDocumentId = Number(database.prepare(`
      INSERT INTO family_documents
        (name, description, category, status, visibility, original_name, mime_type,
         file_size, content_data, storage_provider, storage_key, created_by)
      VALUES (?, 'source metadata', 'other', 'active', ?, 'source.txt', 'text/plain',
              12, 'source bytes', 'local', NULL, 1)
    `).run(`Attachment ${scenario.label}`, scenario.expectedOldDocumentVisibility).lastInsertRowid);
    for (const userId of scenario.expectedOldAccess) {
      database.prepare(`
        INSERT INTO family_document_access (document_id, user_id) VALUES (?, ?)
      `).run(originalDocumentId, userId);
    }
    const seriesId = Number(insertSeries(database, {
      title: `Split ${scenario.label}`,
      start_datetime: '2026-10-01T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
      assigned_to: scenario.oldAssignments[0],
      visibility: scenario.oldVisibility,
    }));
    database.prepare(`
      UPDATE calendar_events
      SET attachment_name = 'source.txt', attachment_mime = 'text/plain',
          attachment_size = 12, attachment_document_id = ?
      WHERE id = ?
    `).run(originalDocumentId, seriesId);
    for (const userId of scenario.oldAssignments) {
      database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)')
        .run(seriesId, userId);
    }

    let clonedDocumentId = null;
    const result = splitSeries(database, {
      mayWidenAttachment: () => true, // Aufrufer mit Dokumente-Schreibrecht und Sicht (#1358)
      seriesId,
      recurrenceId: '2026-10-02',
      actorId: 1,
      changes: {
        visibility: scenario.newVisibility,
        recurrence_rule: 'FREQ=DAILY',
      },
      assignments: scenario.newAssignments,
      cloneAttachment() {
        const source = database.prepare('SELECT * FROM family_documents WHERE id = ?')
          .get(originalDocumentId);
        clonedDocumentId = Number(database.prepare(`
          INSERT INTO family_documents
            (name, description, category, status, visibility, original_name, mime_type,
             file_size, content_data, storage_provider, storage_key, created_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          source.name,
          source.description,
          source.category,
          source.status,
          source.visibility,
          source.original_name,
          source.mime_type,
          source.file_size,
          source.content_data,
          source.storage_provider,
          source.storage_key,
          source.created_by,
        ).lastInsertRowid);
        return {
          attachment_name: 'source.txt',
          attachment_mime: 'text/plain',
          attachment_size: 12,
          attachment_data: null,
          attachment_document_id: clonedDocumentId,
        };
      },
    });

    const oldDocument = database.prepare(`
      SELECT visibility, content_data FROM family_documents WHERE id = ?
    `).get(originalDocumentId);
    const newDocument = database.prepare(`
      SELECT visibility, content_data FROM family_documents WHERE id = ?
    `).get(clonedDocumentId);
    const accessFor = (documentId) => database.prepare(`
      SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id
    `).all(documentId).map((row) => Number(row.user_id));

    assert.notEqual(clonedDocumentId, originalDocumentId, `${scenario.label}: document identity`);
    assert.equal(database.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
      .get(seriesId).attachment_document_id, originalDocumentId, `${scenario.label}: old series owner`);
    assert.equal(database.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
      .get(result.series.id).attachment_document_id, clonedDocumentId, `${scenario.label}: successor owner`);
    assert.deepEqual({ ...oldDocument }, {
      visibility: scenario.expectedOldDocumentVisibility,
      content_data: 'source bytes',
    }, `${scenario.label}: old document`);
    assert.deepEqual({ ...newDocument }, {
      visibility: scenario.expectedNewDocumentVisibility,
      content_data: 'source bytes',
    }, `${scenario.label}: cloned document`);
    assert.deepEqual(accessFor(originalDocumentId), scenario.expectedOldAccess,
      `${scenario.label}: old ACL`);
    assert.deepEqual(accessFor(clonedDocumentId), scenario.expectedNewAccess,
      `${scenario.label}: new ACL`);

    const deletedDocumentId = scenario.deleteSide === 'old'
      ? originalDocumentId
      : clonedDocumentId;
    const survivingDocumentId = scenario.deleteSide === 'old'
      ? clonedDocumentId
      : originalDocumentId;
    database.prepare('DELETE FROM family_documents WHERE id = ?').run(deletedDocumentId);
    assert.ok(database.prepare('SELECT id FROM family_documents WHERE id = ?')
      .get(survivingDocumentId), `${scenario.label}: other lifecycle remains intact`);
  }
});

test('following edit from the first slot applies whole-series owned fields', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'First-slot split',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)')
    .run(seriesId);

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-01',
    actorId: 1,
    changes: { title: 'Updated whole series' },
    assignments: [2],
    attachment: { attachment_document_id: 200 },
    reminderOffsets: [30],
  });

  assert.equal(result.wholeSeries, true);
  assert.equal(Number(result.series.id), seriesId);
  assert.deepEqual({ ...database.prepare(`
    SELECT title, assigned_to, attachment_document_id FROM calendar_events WHERE id = ?
  `).get(seriesId) }, {
    title: 'Updated whole series',
    assigned_to: 2,
    attachment_document_id: 200,
  });
  assert.deepEqual(database.prepare(`
    SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id
  `).all(seriesId).map((row) => row.user_id), [2]);
  assert.deepEqual(database.prepare(`
    SELECT created_by, assigned_from, remind_at FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? ORDER BY created_by
  `).all(seriesId).map((row) => ({ ...row })), [
    { created_by: 1, assigned_from: null, remind_at: '2026-10-01T06:30:00' },
    { created_by: 2, assigned_from: 1, remind_at: '2026-10-01T06:30:00' },
  ]);
});

test('first visible following edit preserves off-rule master anchors and applies only the edit delta', () => {
  for (const fixture of [
    {
      label: 'BYMONTHDAY',
      start: '2026-01-15T09:00:00',
      end: '2026-01-15T10:00:00',
      recurrenceId: '2026-01-31',
      displayedStart: '2026-01-31T09:00:00',
      displayedEnd: '2026-01-31T10:00:00',
      rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
    },
    {
      label: 'BYDAY',
      start: '2026-01-07T09:00:00',
      end: '2026-01-07T10:00:00',
      recurrenceId: '2026-01-12',
      displayedStart: '2026-01-12T09:00:00',
      displayedEnd: '2026-01-12T10:00:00',
      rule: 'FREQ=WEEKLY;BYDAY=MO',
    },
  ]) {
    const database = createDatabase();
    const seriesId = Number(insertSeries(database, {
      title: fixture.label,
      start_datetime: fixture.start,
      end_datetime: fixture.end,
      recurrence_rule: fixture.rule,
    }));
    database.prepare(`
      INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, ?, 1)
    `).run(seriesId, fixture.start.replace('09:00:00', '08:00:00'));

    const noOp = splitSeries(database, {
      seriesId,
      recurrenceId: fixture.recurrenceId,
      actorId: 1,
      changes: {
        start_datetime: fixture.displayedStart,
        end_datetime: fixture.displayedEnd,
      },
    });
    assert.equal(noOp.wholeSeries, true, `${fixture.label}: first slot`);
    assert.deepEqual({ ...database.prepare(`
      SELECT start_datetime, end_datetime FROM calendar_events WHERE id = ?
    `).get(seriesId) }, {
      start_datetime: fixture.start,
      end_datetime: fixture.end,
    }, `${fixture.label}: no-op does not reanchor`);
    assert.equal(database.prepare(`
      SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?
    `).get(seriesId).remind_at, fixture.start.replace('09:00:00', '08:00:00'));

    splitSeries(database, {
      seriesId,
      recurrenceId: fixture.recurrenceId,
      actorId: 1,
      changes: {
        start_datetime: fixture.displayedStart.replace('09:00:00', '11:00:00'),
        end_datetime: fixture.displayedEnd.replace('10:00:00', '12:00:00'),
      },
    });
    assert.deepEqual({ ...database.prepare(`
      SELECT start_datetime, end_datetime FROM calendar_events WHERE id = ?
    `).get(seriesId) }, {
      start_datetime: fixture.start.replace('09:00:00', '11:00:00'),
      end_datetime: fixture.end.replace('10:00:00', '12:00:00'),
    }, `${fixture.label}: only submitted delta reaches master`);
    assert.equal(database.prepare(`
      SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?
    `).get(seriesId).remind_at, fixture.start.replace('09:00:00', '10:00:00'),
    `${fixture.label}: reminder follows master delta`);
  }
});

test('first visible following edit preserves submitted all-day and timed representations', () => {
  for (const fixture of [
    {
      label: 'all-day to timed',
      start: '2026-01-15',
      end: '2026-01-16',
      submittedStart: '2026-01-31T09:30',
      submittedEnd: '2026-02-01T10:45',
      allDay: false,
      expectedStart: '2026-01-15T09:30',
      expectedEnd: '2026-01-16T10:45',
    },
    {
      label: 'timed to all-day',
      start: '2026-01-15T09:00',
      end: '2026-01-15T10:00',
      submittedStart: '2026-01-31',
      submittedEnd: '2026-01-31',
      allDay: true,
      expectedStart: '2026-01-15',
      expectedEnd: '2026-01-15',
    },
  ]) {
    const database = createDatabase();
    const seriesId = Number(insertSeries(database, {
      title: fixture.label,
      start_datetime: fixture.start,
      end_datetime: fixture.end,
      recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
    }));
    database.prepare('UPDATE calendar_events SET all_day = ? WHERE id = ?')
      .run(fixture.allDay ? 0 : 1, seriesId);
    const result = splitSeries(database, {
      seriesId,
      recurrenceId: '2026-01-31',
      actorId: 1,
      changes: {
        all_day: fixture.allDay,
        start_datetime: fixture.submittedStart,
        end_datetime: fixture.submittedEnd,
      },
    });
    assert.equal(result.wholeSeries, true, fixture.label);
    assert.deepEqual({ ...database.prepare(`
      SELECT start_datetime, end_datetime, all_day FROM calendar_events WHERE id = ?
    `).get(seriesId) }, {
      start_datetime: fixture.expectedStart,
      end_datetime: fixture.expectedEnd,
      all_day: fixture.allDay ? 1 : 0,
    }, fixture.label);
  }

  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-01-15T09:00',
    end_datetime: '2026-01-15T10:00',
    recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
  }));
  splitSeries(database, {
    seriesId,
    recurrenceId: '2026-01-31',
    actorId: 1,
    changes: {
      start_datetime: '2026-01-31T09:00',
      end_datetime: '2026-01-31T10:00',
    },
  });
  assert.deepEqual({ ...database.prepare(`
    SELECT start_datetime, end_datetime FROM calendar_events WHERE id = ?
  `).get(seriesId) }, {
    start_datetime: '2026-01-15T09:00',
    end_datetime: '2026-01-15T10:00',
  }, 'minute precision stays stable');
});

test('occurrence assignment changes own only the effective reminder recipients', () => {
  for (const fixture of [
    { label: 'removed omitted', assignments: [1], reminderOffsets: undefined },
    { label: 'removed explicit', assignments: [1], reminderOffsets: [60] },
    { label: 'added omitted', assignments: [1, 2, 3], reminderOffsets: undefined },
    { label: 'added explicit', assignments: [1, 2, 3], reminderOffsets: [60] },
  ]) {
    const database = createDatabase();
    const seriesId = Number(insertSeries(database, {
      title: fixture.label,
      start_datetime: '2026-10-01T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
      assigned_to: 1,
    }));
    database.prepare(`
      INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1), (?, 2)
    `).run(seriesId, seriesId);
    // 06:00 UTC ist 08:00 in Europe/Berlin und damit die Stunde vor dem Beginn -
    // so schreibt der Dialog die Erinnerung des ganzen Termins (naiv-UTC,
    // public/pages/calendar/reminders.ts#reminderTimesFromOffsets). Stuende hier die
    // Wanduhrzeit, traefe die geerbte Zeile den neu gerechneten Vorlauf nicht
    // mehr und verloere ihr `dismissed` (#1291).
    database.prepare(`
      INSERT INTO reminders
        (entity_type, entity_id, remind_at, dismissed, created_by, assigned_from)
      VALUES ('event', ?, '2026-10-01T06:00:00', 0, 1, NULL),
             ('event', ?, '2026-10-01T06:00:00', 1, 2, 1)
    `).run(seriesId, seriesId);
    const result = upsertOccurrenceOverride(database, {
      seriesId,
      recurrenceId: '2026-10-02',
      actorId: 1,
      assignments: fixture.assignments,
      reminderOffsets: fixture.reminderOffsets,
    }).event;
    const recipients = database.prepare(`
      SELECT created_by, assigned_from, dismissed FROM reminders
      WHERE entity_type = 'event' AND entity_id = ? ORDER BY created_by
    `).all(result.id).map((row) => ({ ...row }));

    assert.equal(database.prepare('SELECT overridden_fields FROM calendar_events WHERE id = ?')
      .get(result.id).overridden_fields, '["assignments","reminders"]', fixture.label);
    if (fixture.assignments.includes(2)) {
      assert.deepEqual(recipients, [
        { created_by: 1, assigned_from: null, dismissed: 0 },
        { created_by: 2, assigned_from: 1, dismissed: 1 },
        { created_by: 3, assigned_from: 1, dismissed: 0 },
      ], fixture.label);
    } else {
      assert.deepEqual(recipients, [
        { created_by: 1, assigned_from: null, dismissed: 0 },
      ], fixture.label);
    }
  }
});

test('rule changes detach confirmed orphans but retain deleted slots across a round trip', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  for (const recurrenceId of ['2026-10-02', '2026-10-08']) {
    upsertOccurrenceOverride(database, {
      seriesId,
      recurrenceId,
      actorId: 1,
      changes: { title: `Override ${recurrenceId}` },
    });
  }
  database.prepare(`
    INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)
  `).run(seriesId, '2026-10-04');

  const options = {
    seriesId,
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH' },
  };
  for (const confirmedOrphanCount of [undefined, 0]) {
    assert.throws(() => updateSeriesWithOverrides(database, {
      ...options,
      confirmedOrphanCount,
    }), (error) => error instanceof CalendarOccurrenceError
      && error.status === 409
      && error.code === 'calendar_override_orphans'
      && error.orphanedOverrideCount === 1);
  }

  const updated = updateSeriesWithOverrides(database, {
    ...options,
    confirmedOrphanCount: 1,
  });
  assert.equal(updated.orphanedOverrideCount, 1);
  assert.equal(database.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
    .get(seriesId).recurrence_rule, 'FREQ=WEEKLY;BYDAY=TH');
  const detached = database.prepare(`
    SELECT recurrence_parent_id, recurrence_id, overridden_fields
    FROM calendar_events WHERE title = 'Override 2026-10-02'
  `).get();
  assert.deepEqual({ ...detached }, {
    recurrence_parent_id: null,
    recurrence_id: null,
    overridden_fields: null,
  });
  assert.equal(database.prepare(`
    SELECT recurrence_parent_id FROM calendar_events WHERE title = 'Override 2026-10-08'
  `).get().recurrence_parent_id, seriesId);
  assert.deepEqual(database.prepare(`
    SELECT exception_date FROM calendar_event_exceptions
    WHERE event_id = ? ORDER BY exception_date
  `).all(seriesId).map((row) => row.exception_date), [
    '2026-10-02T09:00:00',
    '2026-10-04',
    '2026-10-08T09:00:00',
  ]);
  updateSeriesWithOverrides(database, {
    seriesId, actorId: 1, changes: { recurrence_rule: 'FREQ=DAILY' },
  });
  const rows = database.prepare('SELECT * FROM calendar_events').all();
  const restored = expandAndResolveEventRows(database, rows, '2026-10-01', '2026-10-10');
  const detachedSlot = restored.filter((event) =>
    event.start_datetime.startsWith('2026-10-02'));
  assert.equal(detachedSlot.length, 1);
  assert.equal(detachedSlot[0].title, 'Override 2026-10-02');
  assert.equal(restored.some((event) => event.start_datetime.startsWith('2026-10-04')), false);
});

test('a supplied orphan confirmation must equal a recomputed zero count', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Restored before confirmation',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Temporary difference' },
  });
  upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Restored before confirmation' },
  });

  assert.throws(() => updateSeriesWithOverrides(database, {
    seriesId,
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH' },
    confirmedOrphanCount: 1,
  }), (error) => error instanceof CalendarOccurrenceError
    && error.status === 409
    && error.orphanedOverrideCount === 0);
  assert.equal(database.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
    .get(seriesId).recurrence_rule, 'FREQ=DAILY');

  const accepted = updateSeriesWithOverrides(database, {
    seriesId,
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH' },
    confirmedOrphanCount: 0,
  });
  assert.equal(accepted.orphanedOverrideCount, 0);
});

test('outbound target detachment uses the same exact-count confirmation', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  for (const recurrenceId of ['2026-10-02', '2026-10-03']) {
    upsertOccurrenceOverride(database, {
      seriesId,
      recurrenceId,
      actorId: 1,
      changes: { title: `Target override ${recurrenceId}` },
    });
  }
  const options = {
    seriesId,
    actorId: 1,
    changes: { target_google_calendar_id: 'family@test' },
  };

  assert.throws(() => updateSeriesWithOverrides(database, options), (error) =>
    error instanceof CalendarOccurrenceError
    && error.status === 409
    && error.orphanedOverrideCount === 2
  );
  assert.equal(database.prepare('SELECT target_google_calendar_id FROM calendar_events WHERE id = ?')
    .get(seriesId).target_google_calendar_id, null);

  updateSeriesWithOverrides(database, { ...options, confirmedOrphanCount: 2 });
  assert.equal(database.prepare('SELECT target_google_calendar_id FROM calendar_events WHERE id = ?')
    .get(seriesId).target_google_calendar_id, 'family@test');
  assert.equal(database.prepare(
    'SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?'
  ).get(seriesId).count, 0);
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM calendar_events
    WHERE title LIKE 'Target override %' AND recurrence_parent_id IS NULL
  `).get().count, 2);
  const rows = database.prepare('SELECT * FROM calendar_events').all();
  const expanded = expandAndResolveEventRows(database, rows, '2026-10-01', '2026-10-05');
  for (const recurrenceId of ['2026-10-02', '2026-10-03']) {
    const detachedSlot = expanded.filter((event) =>
      event.start_datetime.startsWith(recurrenceId));
    assert.equal(detachedSlot.length, 1, recurrenceId);
    assert.equal(detachedSlot[0].title, `Target override ${recurrenceId}`, recurrenceId);
  }
});

test('non-first following target selection persists on the successor and detaches only future children', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Target split',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const selected = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Successor title' },
  }).event;
  const future = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    changes: { title: 'Detached future' },
  }).event;
  const options = {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { target_google_calendar_id: 'family@test' },
  };

  assert.throws(() => splitSeries(database, options), (error) =>
    error instanceof CalendarOccurrenceError
    && error.status === 409
    && error.orphanedOverrideCount === 1);
  const result = splitSeries(database, { ...options, confirmedOrphanCount: 1 });

  assert.equal(result.wholeSeries, false);
  assert.equal(result.orphanedOverrideCount, 1);
  assert.equal(database.prepare('SELECT 1 FROM calendar_events WHERE id = ?').get(selected.id), undefined);
  assert.equal(database.prepare('SELECT target_google_calendar_id FROM calendar_events WHERE id = ?')
    .get(seriesId).target_google_calendar_id, null);
  assert.equal(database.prepare('SELECT target_google_calendar_id FROM calendar_events WHERE id = ?')
    .get(result.series.id).target_google_calendar_id, 'family@test');
  assert.equal(database.prepare('SELECT recurrence_parent_id FROM calendar_events WHERE id = ?')
    .get(future.id).recurrence_parent_id, null);
});

test('orphan detachment reconciles inherited reminder fan-out with owned assignments', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Reminder detach source',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 1,
  }));
  database.prepare(`
    INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1), (?, 2)
  `).run(seriesId, seriesId);
  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, assigned_from)
    VALUES ('event', ?, '2026-10-01T08:00:00', 1, NULL),
           ('event', ?, '2026-10-01T08:00:00', 2, 1)
  `).run(seriesId, seriesId);
  const child = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Detached occurrence' },
    assignments: [1, 3],
  }).event;
  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, assigned_from)
    VALUES ('event', ?, '2026-10-02T07:30:00', 3, NULL)
  `).run(child.id);

  updateSeriesWithOverrides(database, {
    seriesId,
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH' },
    confirmedOrphanCount: 1,
  });

  assert.deepEqual(database.prepare(`
    SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id
  `).all(child.id).map((row) => row.user_id), [1, 3]);
  assert.deepEqual(database.prepare(`
    SELECT created_by, assigned_from, remind_at FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
    ORDER BY created_by, remind_at
  `).all(child.id).map((row) => ({ ...row })), [
    { created_by: 1, assigned_from: null, remind_at: '2026-10-02T08:00:00' },
    { created_by: 3, assigned_from: null, remind_at: '2026-10-02T07:30:00' },
  ]);
});

test('orphan detachment preserves every resolved self-owned reminder and derived dismissal state', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Multi-user detach source',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 1,
  }));
  database.prepare(`
    INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1), (?, 2), (?, 3)
  `).run(seriesId, seriesId, seriesId);
  database.prepare(`
    INSERT INTO reminders
      (entity_type, entity_id, remind_at, dismissed, created_by, assigned_from)
    VALUES ('event', ?, '2026-10-01T08:00:00', 1, 1, NULL),
           ('event', ?, '2026-10-01T08:00:00', 1, 2, 1),
           ('event', ?, '2026-10-01T07:00:00', 1, 3, NULL)
  `).run(seriesId, seriesId, seriesId);
  const childRow = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Multi-user detached occurrence' },
  }).event;

  updateSeriesWithOverrides(database, {
    seriesId,
    actorId: 1,
    changes: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH' },
    confirmedOrphanCount: 1,
  });

  assert.deepEqual(database.prepare(`
    SELECT created_by, assigned_from, remind_at, dismissed FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
    ORDER BY created_by, assigned_from
  `).all(childRow.id).map((row) => ({ ...row })), [
    { created_by: 1, assigned_from: null, remind_at: '2026-10-02T08:00:00', dismissed: 1 },
    { created_by: 2, assigned_from: 1, remind_at: '2026-10-02T08:00:00', dismissed: 1 },
    { created_by: 3, assigned_from: null, remind_at: '2026-10-02T07:00:00', dismissed: 1 },
  ]);
});

test('following split carries all users reminder ownership, anchors and dismissals to the successor', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Multi-user split source',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 1,
  }));
  database.prepare(`
    INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1), (?, 2), (?, 3)
  `).run(seriesId, seriesId, seriesId);
  database.prepare(`
    INSERT INTO reminders
      (entity_type, entity_id, remind_at, dismissed, created_by, assigned_from)
    VALUES ('event', ?, '2026-10-01T08:00:00', 0, 1, NULL),
           ('event', ?, '2026-10-01T08:00:00', 1, 2, 1),
           ('event', ?, '2026-10-01T07:00:00', 1, 3, NULL)
  `).run(seriesId, seriesId, seriesId);

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { start_datetime: '2026-10-02T11:00:00' },
  });
  const successorId = Number(result.series.id);

  assert.deepEqual(database.prepare(`
    SELECT created_by, assigned_from, remind_at, dismissed FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
    ORDER BY created_by, assigned_from
  `).all(successorId).map((row) => ({ ...row })), [
    { created_by: 1, assigned_from: null, remind_at: '2026-10-02T10:00:00', dismissed: 0 },
    { created_by: 2, assigned_from: 1, remind_at: '2026-10-02T10:00:00', dismissed: 1 },
    { created_by: 3, assigned_from: null, remind_at: '2026-10-02T09:00:00', dismissed: 1 },
  ]);
});

test('following split compares reminder inheritance for every owner before dropping child state', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Per-owner reminder split source',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 2,
    created_by: 2,
  }));
  database.prepare(`
    INSERT INTO event_assignments (event_id, user_id) VALUES (?, 2), (?, 3)
  `).run(seriesId, seriesId);
  database.prepare(`
    INSERT INTO reminders
      (entity_type, entity_id, remind_at, dismissed, created_by, assigned_from)
    VALUES ('event', ?, '2026-10-01T08:00:00', 0, 2, NULL),
           ('event', ?, '2026-10-01T08:00:00', 1, 3, 2)
  `).run(seriesId, seriesId);
  const future = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 1,
    isAdmin: true,
    changes: { title: 'Admin-owned reminder override' },
    reminderOffsets: [30],
  }).event;

  const result = splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 2,
    changes: {
      start_datetime: '2026-10-02T11:00:00',
      recurrence_rule: 'FREQ=DAILY',
    },
  });

  assert.equal(database.prepare('SELECT overridden_fields FROM calendar_events WHERE id = ?')
    .get(future.id).overridden_fields, '["title","reminders"]');
  assert.deepEqual(database.prepare(`
    SELECT created_by, assigned_from, remind_at, dismissed FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
    ORDER BY created_by, assigned_from
  `).all(future.id).map((row) => ({ ...row })), [
    { created_by: 1, assigned_from: null, remind_at: '2026-10-03T08:30:00', dismissed: 0 },
    { created_by: 2, assigned_from: null, remind_at: '2026-10-03T10:00:00', dismissed: 0 },
    { created_by: 3, assigned_from: 2, remind_at: '2026-10-03T10:00:00', dismissed: 1 },
  ]);
  assert.deepEqual(database.prepare(`
    SELECT created_by, assigned_from, remind_at, dismissed FROM reminders
    WHERE entity_type = 'event' AND entity_id = ?
    ORDER BY created_by, assigned_from
  `).all(result.series.id).map((row) => ({ ...row })), [
    { created_by: 2, assigned_from: null, remind_at: '2026-10-02T10:00:00', dismissed: 0 },
    { created_by: 3, assigned_from: 2, remind_at: '2026-10-02T10:00:00', dismissed: 1 },
  ]);
});

test('following split drops reminder ownership only when every user state inherits', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Equal reminder split source',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 2,
    created_by: 2,
  }));
  database.prepare(`
    INSERT INTO event_assignments (event_id, user_id) VALUES (?, 2), (?, 3)
  `).run(seriesId, seriesId);
  database.prepare(`
    INSERT INTO reminders
      (entity_type, entity_id, remind_at, dismissed, created_by, assigned_from)
    VALUES ('event', ?, '2026-10-01T08:00:00', 0, 2, NULL),
           ('event', ?, '2026-10-01T08:00:00', 1, 3, 2)
  `).run(seriesId, seriesId);
  const future = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-03',
    actorId: 2,
    changes: { title: 'Title remains owned' },
  }).event;
  database.prepare(`
    UPDATE calendar_events SET overridden_fields = '["title","reminders"]' WHERE id = ?
  `).run(future.id);
  database.prepare(`
    INSERT INTO reminders
      (entity_type, entity_id, remind_at, dismissed, created_by, assigned_from)
    VALUES ('event', ?, '2026-10-03T08:00:00', 0, 2, NULL),
           ('event', ?, '2026-10-03T08:00:00', 1, 3, 2)
  `).run(future.id, future.id);

  splitSeries(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 2,
    changes: { recurrence_rule: 'FREQ=DAILY' },
  });

  assert.equal(database.prepare('SELECT overridden_fields FROM calendar_events WHERE id = ?')
    .get(future.id).overridden_fields, '["title"]');
  assert.equal(database.prepare(`
    SELECT COUNT(*) AS count FROM reminders WHERE entity_type = 'event' AND entity_id = ?
  `).get(future.id).count, 0);
});

test('whole-series updates refresh inherited child projections and assignments atomically', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Old projected title',
    start_datetime: '2026-10-01T09:00:00',
    end_datetime: '2026-10-01T10:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)')
    .run(seriesId, 1);
  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, '2026-10-01T08:00:00', 1)
  `).run(seriesId);
  const child = upsertOccurrenceOverride(database, {
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { description: 'Owned note' },
    reminderOffsets: [30],
  }).event;

  updateSeriesWithOverrides(database, {
    seriesId,
    actorId: 1,
    changes: {
      title: 'New projected title',
      start_datetime: '2026-10-01T10:00:00',
      end_datetime: '2026-10-01T11:00:00',
    },
    applyUpdate(db) {
      db.prepare(`
        UPDATE calendar_events
        SET title = 'New projected title',
            start_datetime = '2026-10-01T10:00:00',
            end_datetime = '2026-10-01T11:00:00',
            assigned_to = 2
        WHERE id = ?
      `).run(seriesId);
      db.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(seriesId);
      db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 2)').run(seriesId);
    },
  });

  const projected = database.prepare(`
    SELECT title, description, start_datetime, end_datetime, assigned_to, overridden_fields
    FROM calendar_events WHERE id = ?
  `).get(child.id);
  assert.deepEqual({ ...projected }, {
    title: 'New projected title',
    description: 'Owned note',
    start_datetime: '2026-10-02T10:00:00',
    end_datetime: '2026-10-02T11:00',
    assigned_to: 2,
    overridden_fields: '["description","reminders"]',
  });
  assert.deepEqual(database.prepare(`
    SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id
  `).all(child.id).map((row) => row.user_id), [2]);
  assert.deepEqual(database.prepare(`
    SELECT created_by, assigned_from, remind_at FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? ORDER BY created_by
  `).all(child.id).map((row) => ({ ...row })), [
    { created_by: 1, assigned_from: null, remind_at: '2026-10-02T07:30:00' },
    { created_by: 2, assigned_from: 1, remind_at: '2026-10-02T07:30:00' },
  ]);
});

test('whole-series projection refresh synchronizes occurrence-owned attachment ACLs', () => {
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Attachment ACL source',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 1,
    visibility: 'all',
  }));
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)')
    .run(seriesId);
  const documentId = Number(database.prepare(`
    INSERT INTO family_documents
      (name, visibility, original_name, mime_type, file_size, content_data, created_by)
    VALUES ('Occurrence attachment', 'family', 'occurrence.txt', 'text/plain', 4, 'body', 1)
  `).run().lastInsertRowid);
  const child = upsertOccurrenceOverride(database, {
    mayWidenAttachment: () => true, // Aufrufer mit Dokumente-Schreibrecht und Sicht (#1358)
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Attachment-owning occurrence' },
    attachment: {
      attachment_name: 'occurrence.txt',
      attachment_mime: 'text/plain',
      attachment_size: 4,
      attachment_data: null,
      attachment_document_id: documentId,
    },
  }).event;

  const access = () => database.prepare(`
    SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id
  `).all(documentId).map((row) => Number(row.user_id));
  const visibility = () => database.prepare(
    'SELECT visibility FROM family_documents WHERE id = ?'
  ).get(documentId).visibility;
  const update = (eventVisibility, assignments) => updateSeriesWithOverrides(database, {
    mayWidenAttachment: () => true, // Aufrufer mit Dokumente-Schreibrecht und Sicht (#1358)
    seriesId,
    actorId: 1,
    changes: { visibility: eventVisibility },
    assignments,
  });

  update('private', [2]);
  assert.equal(visibility(), 'private');
  assert.deepEqual(access(), []);
  assert.deepEqual({ ...database.prepare(`
    SELECT visibility, assigned_to, attachment_document_id FROM calendar_events WHERE id = ?
  `).get(child.id) }, {
    visibility: 'private',
    assigned_to: 2,
    attachment_document_id: documentId,
  });

  update('all', [2]);
  assert.equal(visibility(), 'family');
  assert.deepEqual(access(), []);

  update('assignees', [2]);
  assert.equal(visibility(), 'restricted');
  assert.deepEqual(access(), [2]);

  update('assignees', [3]);
  assert.equal(visibility(), 'restricted');
  assert.deepEqual(access(), [3]);
});

test('whole-series refresh leaves an occurrence attachment untouched without the right to manage it (#1443)', () => {
  // Ohne `mayWidenAttachment` (kein Dokumente-Schreibrecht, keine Sicht oder
  // nicht die Besitzerin) aendert das Speichern die Rechte des Dokuments nicht:
  // weder Sichtbarkeit noch die Freigaben, die die Besitzerin gesetzt hat.
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Attachment ACL keeper',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 1,
    visibility: 'assignees',
  }));
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)')
    .run(seriesId);
  const documentId = Number(database.prepare(`
    INSERT INTO family_documents
      (name, visibility, original_name, mime_type, file_size, content_data, created_by)
    VALUES ('Owner shares', 'restricted', 'owner.txt', 'text/plain', 4, 'body', 1)
  `).run().lastInsertRowid);
  upsertOccurrenceOverride(database, {
    mayWidenAttachment: () => true, // die Besitzerin haengt an
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Attachment-owning occurrence' },
    attachment: {
      attachment_name: 'owner.txt',
      attachment_mime: 'text/plain',
      attachment_size: 4,
      attachment_data: null,
      attachment_document_id: documentId,
    },
  });
  // Danach setzt die Besitzerin im Dokumente-Modul ihre eigenen Freigaben: 2 und 3.
  database.prepare("UPDATE family_documents SET visibility = 'restricted' WHERE id = ?").run(documentId);
  database.prepare('DELETE FROM family_document_access WHERE document_id = ?').run(documentId);
  const grant = database.prepare('INSERT INTO family_document_access (document_id, user_id) VALUES (?, ?)');
  grant.run(documentId, 2);
  grant.run(documentId, 3);
  const state = () => ({
    visibility: database.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(documentId).visibility,
    access: database.prepare('SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id')
      .all(documentId).map((row) => Number(row.user_id)),
  });
  const owned = state();
  assert.deepEqual(owned, { visibility: 'restricted', access: [2, 3] });

  for (const [eventVisibility, assignments] of [['assignees', [2]], ['private', [2]], ['assignees', [1]]]) {
    updateSeriesWithOverrides(database, {
      seriesId,
      actorId: 1,
      changes: { visibility: eventVisibility },
      assignments,
    });
    assert.deepEqual(state(), owned, `${eventVisibility} ${assignments}: the owner's rights stay`);
  }
});

test('whole-series refresh re-syncs an owner\'s occurrence attachment only when its audience changes (#1443)', () => {
  // Auch mit Verwaltungsrecht: ein Speichern, das nur Titel oder Zeit aendert,
  // laesst die Freigaben stehen, die die Besitzerin im Dokumente-Modul gesetzt hat.
  const database = createDatabase();
  const seriesId = Number(insertSeries(database, {
    title: 'Attachment audience',
    start_datetime: '2026-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    assigned_to: 2,
    visibility: 'assignees',
  }));
  database.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 2)').run(seriesId);
  const documentId = Number(database.prepare(`
    INSERT INTO family_documents
      (name, visibility, original_name, mime_type, file_size, content_data, created_by)
    VALUES ('Audience doc', 'family', 'audience.txt', 'text/plain', 4, 'body', 1)
  `).run().lastInsertRowid);
  const owner = () => true;
  upsertOccurrenceOverride(database, {
    mayWidenAttachment: owner,
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Attachment-owning occurrence' },
    attachment: {
      attachment_name: 'audience.txt',
      attachment_mime: 'text/plain',
      attachment_size: 4,
      attachment_data: null,
      attachment_document_id: documentId,
    },
  });
  const state = () => ({
    visibility: database.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(documentId).visibility,
    access: database.prepare('SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id')
      .all(documentId).map((row) => Number(row.user_id)),
  });
  assert.deepEqual(state(), { visibility: 'restricted', access: [2] });
  database.prepare('INSERT INTO family_document_access (document_id, user_id) VALUES (?, 3)').run(documentId);

  const update = (changes, assignments) => updateSeriesWithOverrides(database, {
    mayWidenAttachment: owner, seriesId, actorId: 1, changes, assignments,
  });
  update({ title: 'Renamed series' });
  assert.deepEqual(state(), { visibility: 'restricted', access: [2, 3] }, 'a title change keeps the share');
  update({ start_datetime: '2026-10-01T10:00:00' });
  assert.deepEqual(state(), { visibility: 'restricted', access: [2, 3] }, 'a time change keeps the share');
  upsertOccurrenceOverride(database, {
    mayWidenAttachment: owner,
    seriesId,
    recurrenceId: '2026-10-02',
    actorId: 1,
    changes: { title: 'Renamed occurrence' },
  });
  assert.deepEqual(state(), { visibility: 'restricted', access: [2, 3] }, 'an occurrence title change keeps the share');
  update({}, [2, 1]);
  assert.deepEqual(state(), { visibility: 'restricted', access: [1, 2] }, 'new assignees: the document follows');
});
