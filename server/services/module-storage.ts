/**
 * Module: settings storage for third-party modules (#4279)
 * Purpose: the few values a module keeps for one account (table `module_storage`),
 *          so that it needs neither a service of its own nor a note the whole
 *          family sees. Settings, not records: no queries, nothing shared between
 *          accounts, and no secrets (the page of the module reads every value).
 * Used by: server/routes/module-storage.ts, server/services/module-install.js
 */

import type * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { HttpError } from '../utils/http-error.js';
import { listModules } from './modules.js';

type Database = ReturnType<typeof db.get>;

/** Largest value, as JSON text in UTF-8. */
const MAX_VALUE_BYTES = 16 * 1024;
/**
 * All values of one module for one account. The names of the keys count as well:
 * without them, thousands of one-byte values would fit under the limit.
 */
const MAX_TOTAL_BYTES = 64 * 1024;

const bytes = (text: string): number => Buffer.byteLength(text, 'utf8');

/**
 * Does this module have a storage right now? Only an enabled module that declares
 * `capabilities.storage`. Reads the modules folder like the asset route does, and
 * with it brings the catalog of `ext:<id>` rights up to date.
 */
export async function hasModuleStorage(database: Database, moduleId: string): Promise<boolean> {
  const modules = await listModules(database);
  return modules.some((module: any) => module.id === moduleId && module.capabilities?.storage === true);
}

/** Every value of the account, key -> value. */
export function readAllValues(database: Database, moduleId: string, userId: number): Record<string, unknown> {
  const rows = database
    .prepare('SELECT key, value FROM module_storage WHERE module_id = ? AND user_id = ? ORDER BY key')
    .all(moduleId, userId) as { key: string; value: string }[];
  return Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.value)]));
}

/** One value, or null when nothing is stored under the key. */
export function readValue(database: Database, moduleId: string, userId: number, key: string) {
  const row = database
    .prepare('SELECT value, updated_at FROM module_storage WHERE module_id = ? AND user_id = ? AND key = ?')
    .get(moduleId, userId, key) as { value: string; updated_at: string } | undefined;
  return row ? { key, value: JSON.parse(row.value) as unknown, updated_at: row.updated_at } : null;
}

/** Creates or replaces one value. Refuses with 413 above a limit and then changes nothing. */
export function writeValue(database: Database, moduleId: string, userId: number, key: string, value: unknown) {
  const text = JSON.stringify(value);
  if (bytes(text) > MAX_VALUE_BYTES) {
    throw new HttpError(413, `The value is too large. The limit is ${MAX_VALUE_BYTES / 1024} KB per value.`, {
      reason: 'module_storage_value_too_large',
    });
  }
  return withTx(database, () => {
    const { used } = database.prepare(`
      SELECT COALESCE(SUM(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))), 0) AS used
      FROM module_storage WHERE module_id = ? AND user_id = ? AND key <> ?
    `).get(moduleId, userId, key) as { used: number };
    if (used + bytes(key) + bytes(text) > MAX_TOTAL_BYTES) {
      throw new HttpError(413, `The storage of this module is full. The limit is ${MAX_TOTAL_BYTES / 1024} KB per module and account.`, {
        reason: 'module_storage_full',
      });
    }
    database.prepare(`
      INSERT INTO module_storage (module_id, user_id, key, value) VALUES (?, ?, ?, ?)
      ON CONFLICT (module_id, user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(moduleId, userId, key, text);
    return readValue(database, moduleId, userId, key);
  });
}

/** Deletes one value; false when there was none. */
export function deleteValue(database: Database, moduleId: string, userId: number, key: string): boolean {
  return database
    .prepare('DELETE FROM module_storage WHERE module_id = ? AND user_id = ? AND key = ?')
    .run(moduleId, userId, key).changes > 0;
}

/** Deletes the values of a module for every account; returns how many there were. */
export function clearModuleStorage(database: Database, moduleId: string): number {
  return Number(database.prepare('DELETE FROM module_storage WHERE module_id = ?').run(moduleId).changes);
}
