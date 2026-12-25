/** Account transfers are facts written in pairs, never by a mirroring trigger. */

import { withTx } from '../db/tx.ts';

export const TRANSFER_INCOME_CATEGORY = 'Geschenke & Transfers';
export const TRANSFER_SAVING_CATEGORY = 'financial_other';
export const TRANSFER_SAVING_SUBCATEGORY = 'saving';

export function transferIncomeCategory(database) {
  return database.prepare(`SELECT key FROM budget_categories WHERE type = 'income'
    ORDER BY (key = ?) DESC, sort_order ASC, name COLLATE NOCASE ASC LIMIT 1`)
    .get(TRANSFER_INCOME_CATEGORY)?.key;
}

export function transferPair(database, entry) {
  const partner = database.prepare('SELECT * FROM budget_entries WHERE id = ?').get(entry.transfer_entry_id);
  if (!partner || partner.transfer_entry_id !== entry.id) throw new Error('Broken transfer pair');
  return partner;
}

export function linkTransfer(database, firstId, secondId) {
  // Both rows exist before either immediate foreign key is set.
  database.prepare('UPDATE budget_entries SET transfer_entry_id = ? WHERE id = ?').run(secondId, firstId);
  database.prepare('UPDATE budget_entries SET transfer_entry_id = ? WHERE id = ?').run(firstId, secondId);
}

export function createTransfer(database, values) {
  return withTx(database, () => {
    const insert = database.prepare(`
      INSERT INTO budget_entries (title, amount, category, subcategory, date, account_id,
        is_recurring, recurrence_interval, recurrence_interval_count, recurrence_confirm, is_pending,
        created_by, owner_id, visibility)
      VALUES (@title, @amount, @category, @subcategory, @date, @account_id,
        @is_recurring, @recurrence_interval, @recurrence_interval_count, @recurrence_confirm, @is_pending,
        @created_by, @owner_id, @visibility)
    `);
    const rowValues = { is_pending: 0, ...values };
    const outgoing = insert.run({ ...rowValues, amount: -values.amount, account_id: values.from_account_id }).lastInsertRowid;
    const incoming = insert.run({ ...rowValues, amount: values.amount, account_id: values.to_account_id,
      category: transferIncomeCategory(database), subcategory: '' }).lastInsertRowid;
    linkTransfer(database, outgoing, incoming);
    return database.prepare('SELECT * FROM budget_entries WHERE id = ?').get(outgoing);
  });
}

/** Runs inside the transaction that changed the entry, including confirmation. */
export function mirrorTransfer(database, id) {
  const entry = database.prepare('SELECT * FROM budget_entries WHERE id = ?').get(id);
  const partner = transferPair(database, entry);
  database.prepare(`UPDATE budget_entries SET amount = ?, title = ?, date = ?,
    visibility = ?, is_pending = ?, confirmed_at = ?, covers_until = ?, due_date = ? WHERE id = ?`)
    .run(-entry.amount, entry.title, entry.date, entry.visibility, entry.is_pending, entry.confirmed_at, entry.covers_until, entry.due_date, partner.id);
}

export function deleteTransfer(database, entry) {
  return withTx(database, () => {
    const partner = transferPair(database, entry);
    for (const row of [entry, partner]) {
      // Wie DELETE /:id: eine offene aus einem früheren Rhythmus gibt ihren Tag frei (#3489).
      if (row.recurrence_parent_id && (row.confirmed_at || !row.covers_until)) database.prepare(`
        INSERT OR IGNORE INTO budget_recurrence_skipped (parent_id, date) VALUES (?, ?)
      `).run(row.recurrence_parent_id, row.due_date ?? row.date);
    }
    // Deleting a series anchor ends both series and removes their instances.
    if (entry.is_recurring || partner.is_recurring) database.prepare(`
      DELETE FROM budget_entries WHERE recurrence_parent_id IN (?, ?)
    `).run(entry.id, partner.id);
    database.prepare('DELETE FROM budget_entries WHERE id = ?').run(entry.id);
  });
}
