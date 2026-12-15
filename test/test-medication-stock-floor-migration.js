/**
 * Test: Negativer Medikamenten-Bestand wird auf 0 gebracht (Migration v293, #3313)
 * Zweck: Die API lehnt einen negativen `stock_qty` jetzt ab (minimum 0 im
 *        Request-Schema), aber ein Bestand, der vor dieser Grenze unter 0
 *        fiel (API-Token oder MCP-Client, am Formular vorbei), steht noch in
 *        der Datenbank. Diese Migration raeumt ihn einmalig auf - auch beim
 *        Wiedereinspielen eines aelteren Backups, das jede Migration erneut
 *        durchlaeuft.
 * Ausführen: node --test test/test-medication-stock-floor-migration.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const dbmod = await import('../server/db.js');
const migration293 = dbmod.MIGRATIONS.find((/** @type {{ version: number }} */ m) => m.version === 293);
assert.ok(migration293, 'Migration 293 fehlt - Nummer in server/migrations/index.ts geaendert?');

/**
 * Nur die eine Spalte, die die Migration anfasst.
 * @param {Array<number | null>} stocks
 */
function medications(stocks) {
  const conn = new DatabaseSync(':memory:');
  conn.exec('CREATE TABLE medications (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, stock_qty REAL);');
  const add = conn.prepare('INSERT INTO medications (name, stock_qty) VALUES (?, ?)');
  stocks.forEach((/** @type {number | null} */ stock, /** @type {number} */ i) => add.run(`M${i}`, stock));
  return conn;
}

/** @param {DatabaseSync} conn */
const stockQtys = (conn) => conn.prepare('SELECT stock_qty FROM medications ORDER BY id').all()
  .map((r) => (/** @type {{ stock_qty: number | null }} */ (r)).stock_qty);

test('ein negativer Bestand wird auf 0 gebracht, 0 und positiv bleiben unberuehrt', () => {
  const conn = medications([-3, 0, 2.5, -0.5, null]);

  migration293.up(conn);

  assert.deepEqual(stockQtys(conn), [0, 0, 2.5, 0, null]);
});
