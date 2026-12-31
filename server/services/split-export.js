/**
 * Module: Split Expenses - export (#2591)
 * Purpose: one group as a plain object (JSON) and as CSV. The caller has checked
 *          that the viewer may read the group.
 */

import { csvCell } from './health-export.js';
import { minorToDecimal, storedMinor, usableBookingSql } from './split-expenses.js';
import { householdTimeZone, utcToWall } from '../utils/timezone.js';

/**
 * What the export reads of a group. `balance_changes` is what the ledger booked
 * per expense or settlement and person (`expense:7`, `settlement:3`): the same
 * rows the group's balances are summed from, so the columns of the file add up
 * to them. A reversed or deleted booking sums to zero there.
 *
 * `guestViewer`: a guest gets a category or subcategory by its key (the budget
 * catalog is closed).
 *
 * `mayReadNote`: no view of the app shows the note of a settlement, so the file
 * gives it only to whoever may change that settlement.
 *
 * @param {any} database
 * @param {any} group   the row of expense_groups
 * @param {{ memberOrder: string, guestViewer: boolean, mayReadNote: (settlement: any) => boolean, recurringSplit: (row: any) => { participants: number[] | null, splits: any[] } }} options
 */
export function groupExportData(database, group, { memberOrder, guestViewer, mayReadNote, recurringSplit }) {
  const zone = householdTimeZone(database);
  const all = (/** @type {any} */ sql) => database.prepare(sql).all(group.id);

  const categoryNames = new Map(database.prepare('SELECT key, name FROM budget_categories').all().map((/** @type {any} */ c) => [c.key, c.name]));
  const subcategoryNames = new Map(database.prepare('SELECT key, name FROM budget_subcategories').all().map((/** @type {any} */ c) => [c.key, c.name]));
  const nameOf = (/** @type {Map<any, any>} */ names, /** @type {any} */ key) => (key ? (guestViewer ? key : names.get(key) ?? key) : null);

  const splits = new Map();
  for (const row of all(`
    SELECT s.expense_id, s.user_id, s.amount_minor, s.currency
    FROM expense_splits s
    JOIN expenses e ON e.id = s.expense_id
    LEFT JOIN users u ON u.id = s.user_id
    WHERE e.group_id = ? AND e.status = 'active'
    ORDER BY ${memberOrder}
  `)) {
    if (!splits.has(row.expense_id)) splits.set(row.expense_id, []);
    splits.get(row.expense_id).push(row);
  }

  const expenses = all("SELECT * FROM expenses WHERE group_id = ? AND status = 'active' ORDER BY expense_date, id").map((/** @type {any} */ e) => {
    const rows = splits.get(e.id) || [];
    // An unusable stored amount counts for nobody, as in the balances (usableBookingSql).
    const counted = rows.every((/** @type {any} */ s) => Number.isInteger(s.amount_minor));
    return {
      id: e.id,
      date: e.expense_date,
      title: e.title,
      notes: e.description,
      category: e.category,
      budget_category: e.budget_category,
      category_name: nameOf(categoryNames, e.budget_category),
      budget_subcategory: e.budget_subcategory,
      subcategory_name: nameOf(subcategoryNames, e.budget_subcategory),
      split_method: e.split_method,
      amount: minorToDecimal(e.amount_minor, e.currency),
      currency: e.currency,
      converted_amount: minorToDecimal(e.converted_amount_minor, e.converted_currency),
      converted_currency: e.converted_currency,
      payer_id: e.payer_id,
      recurring_id: e.recurring_rule_id,
      counted,
      shares: rows.map((/** @type {any} */ s) => ({ user_id: s.user_id, amount: minorToDecimal(storedMinor(s.amount_minor), s.currency) })),
    };
  });

  const settlements = all(`
    SELECT s.*,
      (SELECT MIN(r.created_at) FROM expense_ledger_entries r
        WHERE r.source_type = 'settlement_reversal' AND r.source_id = s.id) AS reversed_at
    FROM settlements s
    WHERE s.group_id = ?
    ORDER BY s.created_at, s.id
  `).map((/** @type {any} */ s) => ({
    id: s.id,
    date: utcToWall(s.created_at, zone)?.date ?? String(s.created_at).slice(0, 10),
    created_at: s.created_at,
    payer_id: s.payer_id,
    payee_id: s.payee_id,
    amount: minorToDecimal(s.amount_minor, s.currency),
    currency: s.currency,
    notes: mayReadNote(s) ? s.notes : null,
    reversed_at: s.reversed_at,
  }));

  const recurring = all('SELECT * FROM recurring_expenses WHERE group_id = ? ORDER BY id').map((/** @type {any} */ r) => {
    const input = recurringSplit(r);
    return {
      id: r.id,
      title: r.title,
      notes: r.description,
      category: r.category,
      budget_category: r.budget_category,
      category_name: nameOf(categoryNames, r.budget_category),
      amount: minorToDecimal(r.amount_minor, r.currency),
      currency: r.currency,
      payer_id: r.payer_id,
      split_method: r.split_method,
      participants: input.participants ?? [],
      splits: input.splits,
      frequency: r.frequency,
      next_run_date: r.next_run_date,
      anchor_day: r.anchor_day,
      paused_at: r.paused_at,
    };
  });

  const balanceChanges = new Map();
  for (const row of all(`
    SELECT CASE WHEN l.source_type IN ('expense', 'expense_reversal') THEN 'expense' ELSE 'settlement' END AS kind,
           l.source_id, l.user_id, l.currency, TOTAL(l.amount_minor) AS net_minor
    FROM expense_ledger_entries l
    WHERE l.group_id = ? AND ${usableBookingSql('l')}
    GROUP BY kind, l.source_id, l.user_id, l.currency
  `)) {
    const key = `${row.kind}:${row.source_id}`;
    if (!balanceChanges.has(key)) balanceChanges.set(key, new Map());
    if (row.net_minor) balanceChanges.get(key).set(row.user_id, minorToDecimal(row.net_minor, row.currency));
  }

  // Everyone who is a member or appears in a record: a former member keeps a column.
  const ids = new Set();
  const members = new Map(all('SELECT user_id, role FROM expense_group_members WHERE group_id = ?').map((/** @type {any} */ m) => [m.user_id, m.role]));
  for (const id of members.keys()) ids.add(id);
  for (const e of expenses) { ids.add(e.payer_id); e.shares.forEach((/** @type {any} */ s) => ids.add(s.user_id)); }
  for (const s of settlements) { ids.add(s.payer_id); ids.add(s.payee_id); }
  for (const r of recurring) { ids.add(r.payer_id); r.participants.forEach((/** @type {any} */ id) => ids.add(Number(id))); }
  for (const changes of balanceChanges.values()) for (const id of changes.keys()) ids.add(id);
  // The names behind the ids of the records, not a list of household people.
  const participants = database.prepare(`
    SELECT u.id, u.display_name AS name, g.user_id IS NOT NULL AS guest
    FROM json_each(?) ids
    JOIN users u ON u.id = ids.value
    LEFT JOIN split_expense_guest_users g ON g.user_id = u.id
    ORDER BY ${memberOrder}
  `).all(JSON.stringify([...ids]))
    .map((/** @type {any} */ u) => ({ id: u.id, name: u.name, guest: Boolean(u.guest), role: members.get(u.id) ?? null }));

  return {
    group: {
      id: group.id,
      name: group.name,
      description: group.description,
      type: group.type,
      default_currency: group.default_currency,
      status: group.status,
    },
    participants,
    expenses,
    settlements,
    recurring,
    balanceChanges,
  };
}

/**
 * One row per expense and per settlement, oldest first. `Share: <name>` is the
 * person's part of an expense; `Balance: <name>` is what the row does to the
 * person's balance, so summing it per `Balance currency` gives the balances.
 * Headers are fixed English words, like the other CSV exports. `Subcategory`
 * stands behind the person columns, so no other column moves.
 *
 * Text cells go through csvCell (formula injection). Amounts are written by
 * minorToDecimal and skip it: the guard would turn `-3.00` into text.
 *
 * @param {ReturnType<typeof groupExportData>} data
 */
export function groupExportCsv({ participants, expenses, settlements, balanceChanges }) {
  const count = new Map();
  for (const p of participants) count.set(p.name, (count.get(p.name) || 0) + 1);
  const withId = (/** @type {any} */ p) => `${p.name} (#${p.id})`;
  let labels = new Map(participants.map((/** @type {any} */ p) => [p.id, count.get(p.name) > 1 ? withId(p) : p.name]));
  // Somebody is called "Sam (#1)" beside two Sams: then everyone gets the id.
  if (new Set(labels.values()).size < labels.size) labels = new Map(participants.map((/** @type {any} */ p) => [p.id, withId(p)]));

  const money = (/** @type {any} */ value) => `"${value ?? ''}"`;
  const header = [
    ...['Type', 'Date', 'Title', 'Notes', 'Category', 'Amount', 'Currency', 'Balance amount', 'Balance currency',
      'Paid by', 'Paid to', 'Split method', 'Status'],
    ...participants.map((/** @type {any} */ p) => `Share: ${labels.get(p.id)}`),
    ...participants.map((/** @type {any} */ p) => `Balance: ${labels.get(p.id)}`),
    'Subcategory',
  ].map(csvCell);

  const balanceCells = (/** @type {any} */ key) => participants.map((/** @type {any} */ p) => money(balanceChanges.get(key)?.get(p.id)));

  const rows = [
    ...expenses.map((/** @type {any} */ e) => {
      const shares = new Map(e.counted ? e.shares.map((/** @type {any} */ s) => [s.user_id, s.amount]) : []);
      return {
        date: e.date,
        cells: [
          ...['Expense', e.date, e.title, e.notes, e.category_name].map(csvCell),
          money(e.amount), csvCell(e.currency), money(e.converted_amount), csvCell(e.converted_currency),
          ...[labels.get(e.payer_id), '', e.split_method, e.counted ? 'Booked' : 'Not counted'].map(csvCell),
          ...participants.map((/** @type {any} */ p) => money(shares.get(p.id))),
          ...balanceCells(`expense:${e.id}`),
          csvCell(e.subcategory_name),
        ],
      };
    }),
    ...settlements.map((/** @type {any} */ s) => ({
      date: s.date,
      cells: [
        ...['Settlement', s.date, '', s.notes, ''].map(csvCell),
        money(s.amount), csvCell(s.currency), money(s.amount), csvCell(s.currency),
        ...[labels.get(s.payer_id), labels.get(s.payee_id), '', s.reversed_at ? 'Reversed' : 'Booked'].map(csvCell),
        ...participants.map(() => money(undefined)),
        ...balanceCells(`settlement:${s.id}`),
        csvCell(''),
      ],
    })),
  ].sort((a, b) => a.date.localeCompare(b.date));

  return [header, ...rows.map((r) => r.cells)].map((cells) => cells.join(',')).join('\n');
}

/** `split-<ascii name>-<id>.<ext>`: nothing of the group name reaches the header unfiltered. */
export function groupExportFilename(/** @type {any} */ group, /** @type {any} */ extension) {
  const slug = String(group.name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 48)
    .replace(/^-+|-+$/g, '');
  return `split-${slug ? `${slug}-` : ''}${group.id}.${extension}`;
}
