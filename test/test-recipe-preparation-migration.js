/**
 * Test: die Spalte `recipes.preparation` (Migration v294, #1751)
 * Zweck: Ein Bestand mit Rezepten geht Zeile fuer Zeile unveraendert durch die
 *        Migration; die neue Spalte ist leer, nichts wandert aus `notes`.
 * Ausfuehren: npm run test:recipe-preparation-migration
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import migration from '../server/migrations/0294.ts';
import { migrateTo, openSchemaDb } from './helpers/schema-db.js';

test('bestehende Rezepte bleiben, wie sie sind, und preparation ist leer', (t) => {
  const db = openSchemaDb({ upTo: migration.version - 1 });
  t.after(() => db.close());
  db.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1, 'owner', 'Owner', 'x', 'admin');
    INSERT INTO recipes (id, title, notes, recipe_url, servings, created_by)
      VALUES (1, 'Suppe', '1. Kochen.', 'https://example.org', 4, 1), (2, 'Brot', NULL, NULL, NULL, 1);
    INSERT INTO recipe_ingredients (recipe_id, name) VALUES (1, 'Salz');
  `);
  const rows = () => db.prepare('SELECT * FROM recipes ORDER BY id').all().map((r) => ({ ...r }));
  const before = rows();

  migrateTo(db, migration.version);

  assert.deepEqual(rows(), before.map((r) => ({ ...r, preparation: null })));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM recipe_ingredients').get()?.n, 1);
});
