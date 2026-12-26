/**
 * Modul: Statement-Cache der Verbindung
 * Zweck: server/db.js kompiliert wiederkehrendes SQL nur einmal
 *        (server/db/statement-cache.ts). Diese Suite haelt, dass das an keiner
 *        Stelle zu sehen ist: Modi wie pluck() bleiben privat, ein laufender
 *        Iterator stoert keinen zweiten Aufruf, Schemaaenderungen und ein
 *        getauschter Handle wirken wie vorher, und der Cache bleibt begrenzt.
 * Ausfuehren: node --test test/test-statement-cache.js
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from '../server/utils/sqlite-driver.js';
import { cacheStatements, MAX_CACHED_STATEMENTS } from '../server/db/statement-cache.ts';

process.env.DB_PATH = ':memory:';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const SELECT = 'SELECT id, name FROM t ORDER BY id';

function open() {
  const db = new Database(':memory:');
  cacheStatements(db);
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO t VALUES (1, 'a'), (2, 'b')");
  return db;
}

test('the connection db.js hands out compiles the same SQL once', async () => {
  const { get } = await import('../server/db.js');
  assert.equal(get().prepare('SELECT 1 AS n'), get().prepare('SELECT 1 AS n'));
});

test('the same SQL gives the same statement, with fresh parameters on every call', () => {
  const db = open();
  const sql = 'SELECT name FROM t WHERE id = ?';
  assert.equal(db.prepare(sql), db.prepare(sql));
  assert.deepEqual(db.prepare(sql).get(1), { name: 'a' });
  assert.deepEqual(db.prepare(sql).get(2), { name: 'b' });
  assert.throws(() => db.prepare(sql).get(), /parameter/i);
});

test('pluck, raw, expand, safeIntegers and bind never change what another caller gets', () => {
  const db = open();
  const plain = db.prepare(SELECT);
  assert.deepEqual(db.prepare(SELECT).pluck().all(), [1, 2]);
  assert.deepEqual(db.prepare(SELECT).raw().get(), [1, 'a']);
  assert.deepEqual(db.prepare(SELECT).expand().get(), { t: { id: 1, name: 'a' } });
  assert.equal(db.prepare(SELECT).safeIntegers().get().id, 1n);
  const one = 'SELECT name FROM t WHERE id = ?';
  assert.deepEqual(db.prepare(one).bind(2).get(), { name: 'b' });
  assert.deepEqual(db.prepare(one).get(1), { name: 'a' });
  assert.deepEqual(plain.get(), { id: 1, name: 'a' });
  assert.deepEqual(db.prepare(SELECT).get(), { id: 1, name: 'a' });
});

test('a statement that is iterating does not block a second use of the same SQL', () => {
  const db = open();
  const seen = [];
  for (const row of db.prepare(SELECT).iterate()) {
    seen.push(row.id, db.prepare(SELECT).all().length);
    for (const inner of db.prepare(SELECT).iterate()) seen.push(inner.id);
  }
  assert.deepEqual(seen, [1, 2, 1, 2, 2, 2, 1, 2]);
});

test('a column added after the first call shows up in SELECT *', () => {
  const db = open();
  assert.deepEqual(Object.keys(db.prepare('SELECT * FROM t').get()), ['id', 'name']);
  db.exec('ALTER TABLE t ADD COLUMN extra TEXT');
  assert.deepEqual(Object.keys(db.prepare('SELECT * FROM t').get()), ['id', 'name', 'extra']);
  db.exec('DROP TABLE t');
  assert.throws(() => db.prepare('SELECT * FROM t').get(), /no such table/);
});

test('statements that are not plain reads or writes are compiled each time', () => {
  const db = open();
  assert.notEqual(db.prepare('PRAGMA user_version'), db.prepare('PRAGMA user_version'));
});

test('the cache is bounded and drops the oldest entry first', () => {
  const db = open();
  const first = db.prepare('SELECT 0');
  for (let i = 1; i <= MAX_CACHED_STATEMENTS; i++) db.prepare(`SELECT ${i}`);
  assert.notEqual(db.prepare('SELECT 0'), first);
});

test('very long SQL is not held', () => {
  const db = open();
  const sql = `SELECT '${'x'.repeat(17000)}'`;
  assert.notEqual(db.prepare(sql), db.prepare(sql));
});

test('a closed connection fails on prepare as before', () => {
  const db = open();
  db.prepare(SELECT);
  db.close();
  assert.throws(() => db.prepare(SELECT), /not open/);
});
