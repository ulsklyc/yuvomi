/**
 * Shared account presentation order for the ledger filter and Accounts tab.
 * The server supplies accounts in their saved sort_order; alternate views only
 * reorder a copy in this browser and never change household data.
 *
 * @typedef {'checking'|'savings'|'cash'|'credit'|'investment'|'other'} AccountType
 * @typedef {{ id?: number|string|null, name?: string|null, type?: string|null }} AccountOrderItem
 */

/** @type {AccountType[]} */
export const ACCOUNT_TYPES = ['checking', 'savings', 'cash', 'credit', 'investment', 'other'];
/** @type {Array<'default'|'name'>} */
export const ACCOUNT_SORTS = ['default', 'name'];
export const DEFAULT_ACCOUNT_SORT = 'default';
export const DEFAULT_ACCOUNT_GROUP = 'none';

/**
 * @param {unknown} value
 * @returns {'default'|'name'} A valid sort, otherwise the unchanged default.
 */
export function normalizeAccountSort(value) {
  return value === 'name' ? 'name' : DEFAULT_ACCOUNT_SORT;
}

/**
 * @param {unknown} value
 * @returns {'none'|'type'} A valid group, otherwise the ungrouped default.
 */
export function normalizeAccountGroup(value) {
  return value === 'type' ? 'type' : DEFAULT_ACCOUNT_GROUP;
}

/**
 * @param {unknown} value
 * @returns {value is AccountType}
 */
function isAccountType(value) {
  return typeof value === 'string' && ACCOUNT_TYPES.some((type) => type === value);
}

/**
 * @param {AccountOrderItem|null|undefined} account
 * @returns {AccountType}
 */
function accountTypeKey(account) {
  const type = account?.type;
  return isAccountType(type) ? type : 'other';
}

/**
 * @template {AccountOrderItem} T
 * @param {T[]|null|undefined} accounts Accounts in server order.
 * @param {string|null|undefined} [sort=DEFAULT_ACCOUNT_SORT] 'default' | 'name'.
 * @param {string|string[]|undefined} [locale=undefined] Locale used for name collation.
 * @returns {T[]} A new array; the input is never mutated.
 */
export function sortAccounts(accounts, sort = DEFAULT_ACCOUNT_SORT, locale = undefined) {
  const list = [...(accounts ?? [])];
  if (normalizeAccountSort(sort) !== 'name') return list;
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  return list
    .map((account, index) => ({ account, index }))
    .sort((a, b) => collator.compare(String(a.account?.name ?? ''), String(b.account?.name ?? ''))
      || (Number(a.account?.id) || 0) - (Number(b.account?.id) || 0)
      || a.index - b.index)
    .map(({ account }) => account);
}

/**
 * Return one ungrouped section, or non-empty sections in ACCOUNT_TYPES order.
 * Unknown types are presented as "other" by the UI as well.
 *
 * @template {AccountOrderItem} T
 * @param {T[]|null|undefined} accounts
 * @param {{ sort?: string|null|undefined, group?: string|null|undefined, locale?: string|string[]|undefined }} [options={}]
 * @returns {Array<{ type: AccountType|null, accounts: T[] }>}
 */
export function groupAccounts(accounts, { sort = DEFAULT_ACCOUNT_SORT, group = DEFAULT_ACCOUNT_GROUP, locale = undefined } = {}) {
  const sorted = sortAccounts(accounts, sort, locale);
  if (normalizeAccountGroup(group) !== 'type') return [{ type: null, accounts: sorted }];
  return ACCOUNT_TYPES
    .map((type) => ({ type, accounts: sorted.filter((account) => accountTypeKey(account) === type) }))
    .filter((section) => section.accounts.length > 0);
}
