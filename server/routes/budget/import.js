/**
 * Modul: Budget-Tracker - Bank file import (#1000)
 * Zweck: Takes the rows the client read from a CSV file and writes them as
 *        plain entries in one transaction: a row that fails or that is already
 *        there is left out and reported, the others are written. Also the saved
 *        column mappings, per person, keyed on the header row.
 */

import { createHash } from 'node:crypto';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { validateRequest } from '../../api/validate-request.ts';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { str, date as validateDate, MAX_TITLE } from '../../api/formats.ts';
import { budgetDetailsVisibleWhere, normalizeBudgetVisibility } from '../../authorize/index.ts';
import { householdCurrency } from '../../utils/household-currency.js';
import { CURRENCY_CODES } from '../../../public/shared/currency-codes.ts';
import {
  budgetFilter, getBudgetMode, cents, validCategoryKeys, validateAccountRef, refusal, refuse,
} from './helpers.js';

const router = express.Router();
const MAX_MAPPING_LENGTH = 4000;

/**
 * GET /api/v1/budget/import/mappings
 * Response: { data: [{ header_key, mapping }] }
 */
router.get('/import/mappings', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const rows = db.get().prepare('SELECT header_key, mapping FROM budget_import_mappings WHERE user_id = ? ORDER BY updated_at DESC')
    .all(req.authUserId || req.session.userId);
  res.json({ data: rows.map((/** @type {{ header_key: string, mapping: string }} */ row) => ({ header_key: row.header_key, mapping: JSON.parse(row.mapping) })) });
});

const hash = (/** @type {string} */ key) => createHash('sha256').update(key).digest('hex');

/**
 * The fingerprints the row would have if the entries had been in another currency on the day of its
 * first import (#4017): the client writes the currency first into `key`. None where the file names
 * the currency itself, there another one is another booking.
 * @param {any} row
 * @returns {string[]}
 */
function otherCurrencyFingerprints(row) {
  if (row.names_currency !== false) return [];
  let parts;
  try { parts = JSON.parse(row.key); } catch { return []; }
  if (!Array.isArray(parts) || !CURRENCY_CODES.includes(parts[0])) return [];
  const [own, ...identity] = parts;
  return CURRENCY_CODES.filter((code) => code !== own).map((code) => hash(JSON.stringify([code, ...identity])));
}

/**
 * One row of the file as it would be stored, or why it cannot be.
 * @param {any} row
 * @param {Set<string>} categories
 * @returns {{ problem: string } | { title: string, amount: number, date: string, category: string, subcategory: string, pending: number, fingerprint: string, otherFingerprints: string[] }}
 */
function readRow(row, categories) {
  const vDate = validateDate(row.date, 'Date', true);
  if (vDate.error) return { problem: 'date' };
  const amount = typeof row.amount === 'number' && Number.isFinite(row.amount) && Math.abs(row.amount) < 1e12
    ? cents(row.amount) : null;
  if (amount === null) return { problem: 'amount' };
  const vTitle = typeof row.title === 'string' ? str(row.title, 'Title', { max: MAX_TITLE }) : null;
  if (!vTitle || vTitle.error) return { problem: 'title' };
  // No category is a value of its own here: nothing is assigned on a guess.
  const category = row.category ?? '';
  if (category !== '' && !categories.has(category)) return { problem: 'category' };
  const subcategory = category && row.subcategory ? row.subcategory : '';
  if (subcategory && typeof subcategory !== 'string') return { problem: 'category' };
  if (subcategory && !db.get().prepare('SELECT 1 FROM budget_subcategories WHERE category_key = ? AND key = ?')
    .get(category, subcategory)) return { problem: 'category' };
  // Any length the request itself may have: only its hash is stored.
  if (typeof row.key !== 'string' || !row.key) return { problem: 'columns' };
  return {
    title: /** @type {string} */ (vTitle.value), amount, date: /** @type {string} */ (vDate.value), category, subcategory,
    pending: row.pending === true ? 1 : 0,
    fingerprint: hash(row.key),
    otherFingerprints: otherCurrencyFingerprints(row),
  };
}

/** A header row as the client writes it: a JSON list of column names. @param {string} key */
function isHeaderKey(key) {
  try {
    const cells = JSON.parse(key);
    // Unnamed columns (a file without a header row) identify no format.
    return Array.isArray(cells) && cells.every((c) => typeof c === 'string') && cells.some((c) => c !== '');
  } catch {
    return false;
  }
}

/** @param {number} userId @param {unknown} headerKey @param {unknown} mapping */
function saveMapping(userId, headerKey, mapping) {
  if (typeof headerKey !== 'string' || headerKey.length > MAX_MAPPING_LENGTH || !isHeaderKey(headerKey)) return;
  if (!mapping || typeof mapping !== 'object') return;
  const json = JSON.stringify(mapping);
  if (json.length > MAX_MAPPING_LENGTH) return;
  db.get().prepare(`
    INSERT INTO budget_import_mappings (user_id, header_key, mapping) VALUES (?, ?, ?)
    ON CONFLICT(user_id, header_key) DO UPDATE SET mapping = excluded.mapping, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(userId, headerKey, json);
}

/**
 * POST /api/v1/budget/import
 * Body: { account_id?, header_key?, mapping?, rows: [{ line, date, amount, title, category?, subcategory?, pending?, key, names_currency? }] }
 * Response: { data: { imported, skipped: [{ line, title }], failed: [{ line, problem, title }] } }
 */
router.post('/import', validateRequest(), (/** @type {any} */ req, /** @type {any} */ res) => {
  const accountRef = validateAccountRef(req.body.account_id, budgetFilter(req, 'e', { scoped: false }));
  if ('error' in accountRef) return refuse(res, [refusal('entry_account_invalid', accountRef.error)]);
  const accountId = accountRef.value;

  const me = req.authUserId || req.session.userId;
  const mode = getBudgetMode();
  const visibility = normalizeBudgetVisibility(undefined, mode === 'personal' ? 'private' : 'shared');
  // Only among entries whose purpose the importer may see: a skip would
  // otherwise confirm a guess at somebody else's private or amount-only one.
  const detailsVisible = budgetDetailsVisibleWhere('b', '?', { mode });
  const detailsParams = mode === 'personal' ? [me] : [];
  // Within the account the file belongs to, and what has no account: the same
  // file may have been imported before anybody picked one.
  const accountClause = accountId ? ' AND (b.account_id = ? OR b.account_id IS NULL)' : '';
  const accountParams = accountId ? [accountId] : [];

  const result = withTx(db.get(), () => {
    const count = db.get().prepare(`
      SELECT COUNT(*) AS n FROM budget_import_fingerprints f
      JOIN budget_entries b ON b.id = f.entry_id
      WHERE f.fingerprint = ?${accountClause} AND ${detailsVisible}
    `);
    // Under another currency only among entries that are in the currency of this import today. An
    // entry carries none of its own: it follows its account, and without one there the household.
    const home = householdCurrency(db.get());
    const booked = (accountId && db.get().prepare('SELECT currency FROM budget_accounts WHERE id = ?').get(accountId)?.currency) || home;
    // CROSS JOIN keeps the order: with an account SQLite would read all of its entries for every row.
    const countOther = db.get().prepare(`
      SELECT COUNT(*) AS n FROM budget_import_fingerprints f
      CROSS JOIN budget_entries b ON b.id = f.entry_id
      LEFT JOIN budget_accounts a ON a.id = b.account_id
      WHERE f.fingerprint IN (SELECT value FROM json_each(?)) AND COALESCE(NULLIF(a.currency, ''), ?) = ?${accountClause} AND ${detailsVisible}
    `);
    const insert = db.get().prepare(`
      INSERT INTO budget_entries
        (title, amount, category, subcategory, date, is_pending, account_id, created_by, owner_id, visibility)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const mark = db.get().prepare('INSERT INTO budget_import_fingerprints (entry_id, fingerprint) VALUES (?, ?)');
    const categories = new Set(validCategoryKeys());
    const skipped = [];
    const failed = [];
    /* Two equal rows in one file are two payments (two coffees on a day). So a
     * row is a duplicate only as often as it is already stored: the count is
     * taken before the first insert of its fingerprint and used up row by row. */
    const stored = new Map();
    // The same for the matches under another currency, which only a row that names none may use up.
    const storedOther = new Map();
    const use = (/** @type {Map<string, number>} */ left, /** @type {string} */ fingerprint) => {
      const n = left.get(fingerprint) ?? 0;
      if (n > 0) left.set(fingerprint, n - 1);
      return n > 0;
    };
    let imported = 0;
    for (const raw of req.body.rows) {
      const line = Number.isInteger(raw.line) ? raw.line : 0;
      const row = readRow(raw, categories);
      if ('problem' in row) {
        failed.push({ line, problem: row.problem, title: typeof raw.title === 'string' ? raw.title.slice(0, MAX_TITLE) : '' });
        continue;
      }
      if (!stored.has(row.fingerprint)) {
        stored.set(row.fingerprint, count.get(row.fingerprint, ...accountParams, ...detailsParams).n);
      }
      const others = row.otherFingerprints;
      if (others.length && !storedOther.has(row.fingerprint)) {
        storedOther.set(row.fingerprint, countOther.get(JSON.stringify(others), home, booked, ...accountParams, ...detailsParams).n);
      }
      if ((others.length && use(storedOther, row.fingerprint)) || use(stored, row.fingerprint)) {
        skipped.push({ line, title: row.title });
        continue;
      }
      const { lastInsertRowid } = insert.run(
        row.title, row.amount, row.category, row.subcategory, row.date, row.pending, accountId, me, me, visibility
      );
      mark.run(lastInsertRowid, row.fingerprint);
      imported += 1;
    }
    if (imported || skipped.length) saveMapping(me, req.body.header_key, req.body.mapping);
    return { imported, skipped, failed };
  });

  res.json({ data: result });
});

export default router;
