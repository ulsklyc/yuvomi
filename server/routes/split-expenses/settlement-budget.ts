/**
 * Module: Split Expenses - settlement budget income link (#2593)
 * Purpose: Optional, user-confirmed creation of a Budget income entry from a
 *          settlement, default account/owner resolution, edit detection via
 *          creation snapshot, and safe reversal handling.
 */

import { str, date as validateDate, MAX_TITLE } from '../../api/formats.ts';
import {
  budgetDetailsVisibleWhere,
  canEditEntry,
  normalizeBudgetVisibility,
  resolveBudgetMode,
  visibleWhere,
} from '../../authorize/index.ts';
import { accountGoneFor, listAccounts, budgetFilter } from '../budget/helpers.js';
import { householdMemberSql } from '../../services/household-members.js';
import { minorToDecimal, minorUnit, parseMoneyToMinor } from '../../services/split-expenses.js';
import { todayKey } from '../../utils/timezone.js';
import { householdCurrency } from '../../utils/household-currency.js';
import { Refusal, isSplitGuest, mayChangeGroupRecord, userId } from './core.ts';

type Db = ReturnType<typeof import('../../db.js').get>;

const PREFERRED_INCOME_CATEGORY = 'Geschenke & Transfers';

interface BudgetEntryRow {
  id: number;
  title: string;
  amount: number;
  category: string;
  subcategory?: string | null;
  date: string;
  account_id: number | null;
  owner_id: number | null;
  created_by: number;
  visibility: string;
  transfer_entry_id?: number | null;
  is_recurring?: number;
  is_pending?: number;
}

function incomeEntrySnapshot(entry: {
  title: string;
  amount: number;
  category: string;
  subcategory?: string | null;
  date: string;
  account_id: number | null;
  owner_id: number | null;
  visibility: string;
}, bookedBy: number) {
  return JSON.stringify({
    booked_by: bookedBy,
    title: entry.title,
    amount: Number(entry.amount),
    category: entry.category,
    subcategory: entry.subcategory || '',
    date: entry.date,
    account_id: entry.account_id ?? null,
    owner_id: entry.owner_id ?? null,
    visibility: entry.visibility,
  });
}

/**
 * What hangs on the entry and would go, or lose its hold, with it: responsible people, receipts,
 * inventory links and the occurrences or the remembered rhythm of a series that was ended again.
 */
function hasAdditions(database: Db, entryId: number): boolean {
  return Boolean(database.prepare(`
    SELECT 1 FROM budget_entry_responsibles WHERE entry_id = @id
    UNION ALL SELECT 1 FROM budget_entry_attachments WHERE entry_id = @id
    UNION ALL SELECT 1 FROM inventory_item_entries WHERE entry_id = @id
    UNION ALL SELECT 1 FROM budget_entries WHERE recurrence_parent_id = @id
    UNION ALL SELECT 1 FROM budget_series_ended WHERE anchor_id = @id
    LIMIT 1
  `).get({ id: entryId }));
}

function readSnapshot(settlement: { budget_entry_snapshot?: string | null }): Record<string, unknown> | null {
  try {
    const snap = JSON.parse(settlement.budget_entry_snapshot || 'null');
    return snap && typeof snap === 'object' ? snap : null;
  } catch {
    return null;
  }
}

function isLinkedIncomeEdited(
  database: Db,
  settlement: { budget_entry_snapshot?: string | null },
  entry: BudgetEntryRow,
): boolean {
  const snap = readSnapshot(settlement);
  if (!snap) return true;
  // Created as a single booked entry: a series or a planned one is a later change.
  if (entry.is_recurring || entry.is_pending) return true;
  if (hasAdditions(database, entry.id)) return true;
  return snap.title !== entry.title
    || Number(snap.amount) !== Number(entry.amount)
    || snap.category !== entry.category
    || (snap.subcategory || '') !== (entry.subcategory || '')
    || snap.date !== entry.date
    || (snap.account_id ?? null) !== (entry.account_id ?? null)
    || (snap.owner_id ?? null) !== (entry.owner_id ?? null)
    || snap.visibility !== entry.visibility;
}

/**
 * May this person remove the income along with its payment? In a personal budget its owner may,
 * and who booked it for them while it is as it was booked: that takes back the own booking and
 * is no right to the entry. The right to reverse the payment comes on top (the route checks it).
 */
function mayRemoveWithPayment(
  database: Db,
  settlement: { budget_entry_snapshot?: string | null },
  entry: BudgetEntryRow,
  me: number,
  edited: boolean,
): boolean {
  if (resolveBudgetMode(database) !== 'personal' || canEditEntry(entry, { id: me })) return true;
  return !edited && readSnapshot(settlement)?.booked_by === me;
}

function defaultIncomeCategory(database: Db): string {
  const preferred = database.prepare(
    "SELECT key FROM budget_categories WHERE key = ? AND type = 'income'",
  ).get(PREFERRED_INCOME_CATEGORY) as { key: string } | undefined;
  if (preferred) return preferred.key;
  const first = database.prepare(
    "SELECT key FROM budget_categories WHERE type = 'income' ORDER BY sort_order ASC, name COLLATE NOCASE ASC LIMIT 1",
  ).get() as { key: string } | undefined;
  return first?.key || 'Sonstiges Einkommen';
}

function isHouseholdMember(database: Db, id: number): boolean {
  return Boolean(
    database.prepare(`SELECT 1 FROM users u WHERE u.id = ? AND ${householdMemberSql('u')}`).get(id),
  );
}

/** The currency an entry on this account is booked in; without an own one, the household's. */
function bookingCurrency(database: Db, accountId: number | null | undefined): string {
  const account = accountId
    ? database.prepare('SELECT currency FROM budget_accounts WHERE id = ?').get(accountId) as { currency?: string | null } | undefined
    : undefined;
  return account?.currency || householdCurrency(database);
}

function defaultIncomeAccount(
  database: Db,
  ownerId: number,
  viewerId: number,
  mode: 'shared' | 'personal',
): { accountId: number | null; source: 'last_income' | 'default_account' | 'none' } {
  const visClause = mode === 'personal' ? ` AND ${visibleWhere('budget', 'e', '?', { mode })}` : '';
  const visParams = mode === 'personal' ? [viewerId] : [];
  const lastIncome = database.prepare(`
    SELECT e.account_id
    FROM budget_entries e
    JOIN budget_accounts a ON a.id = e.account_id
    WHERE e.owner_id = ?
      AND e.amount > 0
      AND e.is_recurring = 0
      AND e.recurrence_parent_id IS NULL
      AND e.transfer_entry_id IS NULL
      AND e.account_id IS NOT NULL
      AND a.archived = 0
      AND NOT EXISTS (SELECT 1 FROM budget_loan_payments lp WHERE lp.budget_entry_id = e.id)
      AND NOT EXISTS (SELECT 1 FROM settlements st WHERE st.budget_entry_id = e.id)
      ${visClause}
    ORDER BY e.date DESC, e.id DESC
    LIMIT 1
  `).get(ownerId, ...visParams) as { account_id: number } | undefined;
  if (lastIncome?.account_id) {
    return { accountId: lastIncome.account_id, source: 'last_income' };
  }
  const ownDefault = database.prepare(`
    SELECT id
    FROM budget_accounts
    WHERE created_by = ? AND archived = 0
    ORDER BY sort_order ASC, id ASC
    LIMIT 1
  `).get(ownerId) as { id: number } | undefined;
  if (ownDefault?.id) {
    return { accountId: ownDefault.id, source: 'default_account' };
  }
  return { accountId: null, source: 'none' };
}

/**
 * Who may book a payment as income: its receiver, its payer, and whoever may
 * change it. A payment has room for one income, so an uninvolved member could
 * otherwise take it from the receiver.
 */
export function mayBookSettlementIncome(
  settlement: { group_id: number; payer_id: number; payee_id: number; created_by: number },
  req: any,
  manages?: boolean,
): boolean {
  if (isSplitGuest(req)) return false;
  const me = userId(req);
  return settlement.payee_id === me || settlement.payer_id === me || mayChangeGroupRecord(settlement, req, manages);
}

export function settlementIncomeDefaults(database: Db, req: any, rawPayeeId: unknown) {
  const me = userId(req);
  const mode = resolveBudgetMode(database);
  const requested = rawPayeeId !== undefined && rawPayeeId !== null && rawPayeeId !== ''
    ? Number(rawPayeeId)
    : me;
  const ownerId = Number.isInteger(requested) && requested > 0 && isHouseholdMember(database, requested)
    ? requested
    : me;
  const { accountId, source } = defaultIncomeAccount(database, ownerId, me, mode);
  const owner = database.prepare('SELECT display_name FROM users WHERE id = ?').get(ownerId) as { display_name: string } | undefined;
  const accounts = listAccounts(false, budgetFilter(req, 'e', { scoped: false }) as any)
    .map((a: any) => ({ id: a.id, name: a.name, currency: a.currency ?? null }));
  const categories = database.prepare(
    "SELECT key, name FROM budget_categories WHERE type = 'income' ORDER BY sort_order ASC, name COLLATE NOCASE ASC",
  ).all();
  return {
    owner_id: ownerId,
    owner_name: owner?.display_name ?? '',
    account_id: accountId,
    account_source: source,
    category: defaultIncomeCategory(database),
    date: todayKey(database),
    currency: householdCurrency(database),
    accounts,
    categories,
  };
}

function canSeeLinkedIncome(
  database: Db,
  entry: BudgetEntryRow | undefined,
  req: any,
): boolean {
  if (!entry || isSplitGuest(req)) return false;
  const me = userId(req);
  const mode = resolveBudgetMode(database);
  if (mode !== 'personal') return true;
  // Details, not mere visibility: an amount-only entry keeps its title and category.
  // Having booked it for someone else gives no view of it.
  return Boolean(database.prepare(
    `SELECT 1 FROM budget_entries e WHERE e.id = ? AND ${budgetDetailsVisibleWhere('e', '?', { mode })}`,
  ).get(entry.id, me));
}

export function budgetIncomeMeta(
  settlement: { budget_entry_id?: number | null; budget_entry_snapshot?: string | null },
  entry: BudgetEntryRow | undefined,
  database: Db,
  req: any,
) {
  if (!settlement.budget_entry_id || !entry || !canSeeLinkedIncome(database, entry, req)) {
    return null;
  }
  const edited = isLinkedIncomeEdited(database, settlement, entry);
  return {
    id: entry.id,
    title: entry.title,
    amount: entry.amount,
    currency: bookingCurrency(database, entry.account_id),
    date: entry.date,
    account_id: entry.account_id ?? null,
    owner_id: entry.owner_id ?? null,
    category: entry.category,
    edited,
    can_remove: mayRemoveWithPayment(database, settlement, entry, userId(req), edited),
  };
}

function parsePositiveAmount(rawAmount: unknown, currency: string): number {
  const text = typeof rawAmount === 'number' ? String(rawAmount) : String(rawAmount ?? '').trim();
  const minor = parseMoneyToMinor(text, currency);
  const decimal = minorToDecimal(minor, currency);
  const value = Number(decimal);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Refusal(400, 'Amount must be greater than zero.', 'amount_invalid');
  }
  return value;
}

/** The number of the payment, with the decimals of the currency it is booked in. */
function settlementAmountIn(settlement: { amount_minor: number; currency: string }, currency: string): number {
  // Rounded in whole minor units: 2.675 as a floating point number lies below the half.
  const minor = Math.round(settlement.amount_minor * 10 ** (minorUnit(currency) - minorUnit(settlement.currency)));
  const value = Number(minorToDecimal(minor, currency));
  if (value <= 0) throw new Refusal(400, 'Amount must be greater than zero.', 'amount_invalid');
  return value;
}

export function createLinkedSettlementIncome(
  database: Db,
  settlement: any,
  group: any,
  body: Record<string, any>,
  req: any,
) {
  if (isSplitGuest(req)) throw new Refusal(403, 'Not authorized.', 'split_guest_scope');
  const me = userId(req);

  const ownerId = body.owner_id !== undefined && body.owner_id !== null
    ? Number(body.owner_id)
    : Number(settlement.payee_id);
  if (!Number.isInteger(ownerId) || ownerId <= 0 || !isHouseholdMember(database, ownerId)) {
    throw new Refusal(400, 'Income owner must be an active household member.', 'budget_owner_invalid');
  }
  // The money is the receiver's. Only a receiver without a budget here (a guest) leaves it to who books it.
  const allowedOwner = isHouseholdMember(database, Number(settlement.payee_id)) ? Number(settlement.payee_id) : me;
  if (ownerId !== allowedOwner) {
    throw new Refusal(400, 'Income owner must be the receiver of the settlement, or yourself when the receiver is a guest.', 'budget_owner_invalid');
  }

  let accountId: number | null = null;
  if (body.account_id !== undefined && body.account_id !== null && body.account_id !== '') {
    const candidate = Number(body.account_id);
    if (!Number.isInteger(candidate) || candidate <= 0) {
      throw new Refusal(400, 'account_id must be a valid account id.', 'budget_account_invalid');
    }
    const accountRow = database.prepare('SELECT id, archived FROM budget_accounts WHERE id = ?').get(candidate) as { id: number; archived: number } | undefined;
    if (!accountRow || accountRow.archived !== 0 || accountGoneFor(accountRow, budgetFilter(req, 'e', { scoped: false }) as any)) {
      throw new Refusal(400, 'Account not found or archived.', 'budget_account_invalid');
    }
    accountId = candidate;
  }

  const amount = body.amount !== undefined && body.amount !== null && body.amount !== ''
    ? parsePositiveAmount(body.amount, bookingCurrency(database, accountId))
    : settlementAmountIn(settlement, bookingCurrency(database, accountId));

  let category: string;
  if (body.category !== undefined && body.category !== null && body.category !== '') {
    const key = String(body.category);
    const known = database.prepare("SELECT key FROM budget_categories WHERE key = ? AND type = 'income'").get(key) as { key: string } | undefined;
    if (!known) throw new Refusal(400, 'Unknown income category.', 'budget_category_invalid');
    category = known.key;
  } else {
    category = defaultIncomeCategory(database);
  }

  const vDate = body.date !== undefined && body.date !== null && body.date !== ''
    ? validateDate(body.date, 'Date', true)
    : { value: todayKey(database), error: null };
  if (vDate.error) throw new Refusal(400, vDate.error, 'budget_date_invalid');

  let title: string;
  if (body.title !== undefined && body.title !== null && String(body.title).trim() !== '') {
    const vTitle = str(body.title, 'Title', { max: MAX_TITLE });
    if (vTitle.error) throw new Refusal(400, vTitle.error, 'budget_title_invalid');
    title = vTitle.value!;
  } else {
    const payer = database.prepare('SELECT display_name FROM users WHERE id = ?').get(settlement.payer_id) as { display_name?: string } | undefined;
    title = payer?.display_name
      ? `Settlement: ${payer.display_name}`
      : `Settlement: ${group?.name || ''}`.trim();
  }

  const mode = resolveBudgetMode(database);
  // As POST /budget: an entry in a personal budget starts private, whoever books it.
  const defaultVis = mode === 'personal' ? 'private' : 'shared';
  const visibility = normalizeBudgetVisibility(body.visibility, defaultVis);

  // The receiver is owner AND creator, as of every entry of their own: canEditEntry gives the
  // creator every write right, and a personal budget is not the payer's to change. Who booked
  // it stands in the snapshot at the payment.
  const insert = database.prepare(`
    INSERT INTO budget_entries
      (title, amount, category, subcategory, date, is_recurring, recurrence_rule,
       recurrence_interval, recurrence_interval_count, recurrence_virtual,
       recurrence_confirm, is_pending, recurrence_full_amount, account_id,
       created_by, owner_id, visibility)
    VALUES (?, ?, ?, '', ?, 0, NULL, 'monthly', 1, 0, 0, 0, NULL, ?, ?, ?, ?)
  `).run(title, amount, category, vDate.value, accountId, ownerId, ownerId, visibility);

  const entryId = Number(insert.lastInsertRowid);
  const entry = database.prepare('SELECT * FROM budget_entries WHERE id = ?').get(entryId) as BudgetEntryRow;
  const snapshot = incomeEntrySnapshot(entry, me);
  database.prepare('UPDATE settlements SET budget_entry_id = ?, budget_entry_snapshot = ? WHERE id = ?')
    .run(entryId, snapshot, settlement.id);
  return entry;
}

/**
 * Removes the linked income together with its payment, if asked for and allowed
 * (mayRemoveWithPayment). Otherwise it stays (`kept`), also with
 * `confirm_edited_budget_income`, and the payment is reversed all the same.
 */
export function removeLinkedIncomeOnReversal(
  database: Db,
  settlement: any,
  body: Record<string, any> | undefined,
  req: any,
): 'removed' | 'kept' | 'none' {
  if (body?.remove_budget_income !== true) return 'none';
  if (isSplitGuest(req)) throw new Refusal(403, 'Not authorized.', 'split_guest_scope');
  if (!settlement.budget_entry_id) return 'none';

  const entry = database.prepare('SELECT * FROM budget_entries WHERE id = ?').get(settlement.budget_entry_id) as BudgetEntryRow | undefined;
  if (!entry) {
    database.prepare('UPDATE settlements SET budget_entry_id = NULL, budget_entry_snapshot = NULL WHERE id = ?').run(settlement.id);
    return 'none';
  }

  const edited = isLinkedIncomeEdited(database, settlement, entry);
  if (!mayRemoveWithPayment(database, settlement, entry, userId(req), edited)) return 'kept';
  if (entry.transfer_entry_id != null) {
    throw new Refusal(409, 'The linked budget entry is a transfer and cannot be removed here.', 'budget_entry_transfer');
  }
  const loanLinked = database.prepare('SELECT 1 FROM budget_loan_payments WHERE budget_entry_id = ?').get(entry.id);
  if (loanLinked) {
    throw new Refusal(409, 'The linked budget entry belongs to a loan payment and cannot be removed here.', 'budget_entry_loan');
  }
  if (edited && body?.confirm_edited_budget_income !== true) {
    throw new Refusal(
      409,
      'The linked budget income was edited after creation. Confirm removal explicitly to delete it.',
      'budget_income_edited',
    );
  }

  database.prepare('DELETE FROM budget_entries WHERE id = ?').run(entry.id);
  database.prepare('UPDATE settlements SET budget_entry_id = NULL, budget_entry_snapshot = NULL WHERE id = ?').run(settlement.id);
  return 'removed';
}
