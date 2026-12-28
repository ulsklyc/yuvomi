/**
 * Test: die Spalte `recipes.preparation` (Migration v294, #1751)
 * Zweck: Ein Bestand mit Rezepten geht Zeile fuer Zeile unveraendert durch die
 *        Migration; die neue Spalte ist leer, nichts wandert aus `notes`.
 *        Dazu `recipe_ingredients.group_title` (v312, #2822): dieselbe Zusage
 *        fuer die Zutaten, und ein zweiter Lauf scheitert nicht.
 * Ausfuehren: npm run test:recipe-preparation-migration
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import migration from '../server/migrations/0294.ts';
import groupTitle from '../server/migrations/0312.ts';
import { MIGRATIONS } from '../server/migrations/index.ts';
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

test('bestehende Zutaten bleiben, wie sie sind, group_title ist leer, und ein zweiter Lauf aendert nichts (#2822)', (t) => {
  const db = openSchemaDb({ upTo: MIGRATIONS[MIGRATIONS.indexOf(groupTitle) - 1].version });
  t.after(() => db.close());
  db.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1, 'owner', 'Owner', 'x', 'admin');
    INSERT INTO recipes (id, title, created_by) VALUES (1, 'Suppe', 1);
    INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (1, 'Salz', '1 TL', 'Gewuerze'), (1, 'Wasser', NULL, 'Sonstiges');
  `);
  const rows = () => db.prepare('SELECT * FROM recipe_ingredients ORDER BY id').all().map((r) => ({ ...r }));
  const before = rows();
  migrateTo(db, groupTitle.version);
  const after = before.map((r) => ({ ...r, group_title: null }));
  assert.deepEqual(rows(), after);
  groupTitle.up(/** @type {any} */ (db));
  assert.deepEqual(rows(), after);
});
