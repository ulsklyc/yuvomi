/**
 * Test: Negativer Bestand/Nachbestellpunkt wird auf 0 gebracht (Migration v293, #3313)
 * Zweck: Die API lehnt einen negativen `stock_qty`/`refill_threshold` jetzt
 *        ab (minimum 0 im Request-Schema), aber ein Wert, der vor dieser
 *        Grenze unter 0 fiel (API-Token oder MCP-Client, am Formular
 *        vorbei), steht noch in der Datenbank. Diese Migration raeumt ihn
 *        einmalig auf - auch beim Wiedereinspielen eines aelteren Backups,
 *        das jede Migration erneut durchlaeuft.
 * Ausführen: node --test test/test-medication-stock-floor-migration.js
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import migration from '../server/migrations/0293.ts';
import { migrateTo, openSchemaDb } from './helpers/schema-db.js';

test('ein negativer Bestand und Nachbestellpunkt werden auf 0 gebracht, 0 und positiv bleiben unberuehrt', (t) => {
  // `migration.version - 1` would be 292, which does not exist yet (#2706
  // is still open) - once it lands this becomes the next free number and
  // this test's `upTo` moves with it.
  const db = openSchemaDb({ upTo: 291 });
  t.after(() => db.close());
  db.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role)
      VALUES (1, 'owner', 'Owner', 'x', 'admin');
    INSERT INTO medications (id, user_id, name, stock_qty, refill_threshold)
      VALUES
        (1, 1, 'Minus', -3, -1),
        (2, 1, 'Null', 0, 0),
        (3, 1, 'Positiv', 2.5, 5),
        (4, 1, 'Unbekannt', NULL, NULL);
  `);

  migrateTo(db, migration.version);

  assert.deepEqual(
    db.prepare('SELECT stock_qty, refill_threshold FROM medications ORDER BY id').all().map((r) => ({ ...r })),
    [
      { stock_qty: 0, refill_threshold: 0 },
      { stock_qty: 0, refill_threshold: 0 },
      { stock_qty: 2.5, refill_threshold: 5 },
      { stock_qty: null, refill_threshold: null },
    ],
  );
});
