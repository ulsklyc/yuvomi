/**
 * Test: remembered shopping names (migration 336, #2806)
 * Purpose: the backfill turns the items of an existing household into one row
 *          per name key, with the values of the newest item.
 * Run: node --test test/test-shopping-known-names-migration.js
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { openSchemaDb, migrateTo } from './helpers/schema-db.js';

/** @param {import('node:sqlite').DatabaseSync} db */
const rows = (db) => db.prepare(`
  SELECT name_key, name, category, quantity, use_count, last_used_at
    FROM shopping_known_names ORDER BY name_key
`).all().map((row) => ({ ...row }));

/** @param {Array<[string, string, string | null, string]>} items name, category, quantity, created_at */
function migrate(items) {
  const db = openSchemaDb({ upTo: 335 });
  db.exec("INSERT INTO users (id, username, display_name, password_hash) VALUES (1, 'a', 'A', 'x')");
  db.exec("INSERT INTO shopping_lists (id, name, created_by) VALUES (1, 'L', 1)");
  const insert = db.prepare(`
    INSERT INTO shopping_items (list_id, name, category, quantity, created_at) VALUES (1, ?, ?, ?, ?)
  `);
  for (const item of items) insert.run(...item);
  migrateTo(db, 336);
  return db;
}

test('v336: one row per name key, with the values of the newest item', () => {
  // Inserted out of order, so that neither the id nor the last row decides.
  const db = migrate([
    [' ÄPFEL ', 'Obst', '3 kg', '2026-01-02T10:00:00Z'],
    ['äpfel', 'Sonstiges', null, '2026-01-03T10:00:00Z'],
    ['Äpfel', 'Backwaren', '1 kg', '2026-01-01T10:00:00Z'],
    ['Brot  dunkel', 'Backwaren', '1', '2026-01-05T10:00:00Z'],
    // Same second: the higher id is the newer item.
    ['brot dunkel', 'Sonstiges', '2', '2026-01-05T10:00:00Z'],
    ['   ', 'Sonstiges', null, '2026-01-04T10:00:00Z'],
  ]);

  assert.deepEqual(rows(db), [
    { name_key: 'brot dunkel', name: 'brot dunkel', category: 'Sonstiges', quantity: '2', use_count: 2, last_used_at: '2026-01-05T10:00:00Z' },
    { name_key: 'äpfel', name: 'äpfel', category: 'Sonstiges', quantity: null, use_count: 3, last_used_at: '2026-01-03T10:00:00Z' },
  ]);
  db.close();
});

test('v336: a database without items starts empty', () => {
  const db = migrate([]);
  assert.deepEqual(rows(db), []);
  db.close();
});
