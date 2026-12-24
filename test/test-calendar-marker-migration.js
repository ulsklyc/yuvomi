/**
 * Test: calendar_events.is_marker (Migration v301, #2501)
 * Verifies existing rows default to 0, re-running up() is idempotent,
 * is_marker is not mirrored outbound, and is not mapped to TRANSP:TRANSPARENT.
 * Run: npm run test:calendar-marker-migration
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import migration from '../server/migrations/0301.ts';
import { MIRRORED_FIELDS } from '../server/services/calendar-outbound/policy.js';
import { __test as icsExportTest } from '../server/services/ics-export.js';
import { migrateTo, openSchemaDb } from './helpers/schema-db.js';

test('existing calendar events stay intact and default is_marker to 0', (t) => {
  const db = openSchemaDb({ upTo: migration.version - 1 });
  t.after(() => db.close());
  db.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1, 'owner', 'Owner', 'x', 'admin');
    INSERT INTO calendar_events (id, title, start_datetime, end_datetime, all_day, visibility, created_by, external_source, countdown)
      VALUES
        (1, 'Holiday', '2026-12-20', '2026-12-27', 1, 'all', 1, 'local', 0),
        (2, 'Garage', '2026-12-21', '2026-12-23', 1, 'all', 1, 'caldav', 1);
  `);
  const rows = () => db.prepare('SELECT * FROM calendar_events ORDER BY id').all().map((r) => ({ ...r }));
  const before = rows();

  migrateTo(db, migration.version);
  assert.deepEqual(rows(), before.map((r) => ({ ...r, is_marker: 0 })));

  // Re-running up() is idempotent.
  assert.doesNotThrow(() => migration.up(db));
});

test('is_marker is Yuvomi-local: not in MIRRORED_FIELDS and never mapped to TRANSP:TRANSPARENT', () => {
  assert.equal(MIRRORED_FIELDS.includes('is_marker'), false);
  const vevent = icsExportTest.buildVEvent({
    id: 42,
    title: 'Family holiday',
    description: 'Away for a week',
    start_datetime: '2026-12-20',
    end_datetime: '2026-12-27',
    all_day: 1,
    is_marker: 1,
    external_source: 'local',
    visibility: 'all',
    created_by: 1,
  }, '20261220T000000Z', false, /** @type {any} */ ('Europe/Berlin'));
  const ics = vevent.join('\r\n');
  assert.equal(ics.includes('Family holiday'), true);
  assert.equal(ics.includes('TRANSP:TRANSPARENT'), false);
});
