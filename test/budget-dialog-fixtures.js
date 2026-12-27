/**
 * Modul: Test-Infrastruktur - Datensaetze und Griffe der Budget-Dialoge.
 * Zweck: Was mehrere Dialog-Suiten brauchen: je ein gespeichertes Darlehen, Abo, eine
 *        Ausgabe usw., die Buehne je Reiter (`mitAbos()` ...), die Tueren zu den
 *        Dialogmodulen und die Eingabe (Feld setzen, tippen, absenden).
 *        Ausgelagert aus test/test-budget-dialogs.js an deren Zeilengrenze.
 *
 * Ausfuehren: keine eigene Suite - test:budget-dialogs, test:budget-money-fields.
 */
import assert from 'node:assert/strict';
import { entryRow, accountRow, META } from './budget-harness.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {Awaited<ReturnType<typeof import('./budget-harness.js').renderBudget>>} Page */

/** Das Ereignis der Buehne (die Harness setzt es fuer die Dauer eines Falls). */
export const event = (/** @type {string} */ type, /** @type {unknown} */ target) => new (/** @type {any} */ (globalThis).Event)(type, { target, bubbles: true });

/** Setzt ein Feld wie eine Eingabe (input und change). */
export const set = (/** @type {FakeEl} */ panel, /** @type {string} */ id, /** @type {string} */ value) => {
  const el = /** @type {any} */ (panel.querySelector(`#${id}`));
  assert.ok(el, `Feld #${id} fehlt`);
  el.value = value;
  el.dispatchEvent(event('input', el));
  el.dispatchEvent(event('change', el));
};
/** Was die Seite geschrieben hat: [Methode, Pfad, Body]. */
export const writes = (/** @type {Page} */ page) => /** @type {Array<[string, string, any]>} */ (page.bodies);
export const ERWARTET = entryRow({ id: 41, title: 'Stromabschlag', amount: -84.5, category: 'housing', date: '2026-10-03', is_pending: 1 });
export const GRUPPE = {
  '/split-expenses/groups/1/expenses': { data: [] },
  '/split-expenses/groups/1/balances': { data: { balances: [], simplified_debts: [] } },
  '/split-expenses/groups/1/activity': { data: [] },
  '/split-expenses/groups/1/members': { data: [] },
  '/split-expenses/groups/1/recurring': { data: [] },
  '/split-expenses/groups': { data: [{ id: 1, name: 'WG', archived: 0, members: [{ id: 1, name: 'A', user_id: 1 }, { id: 2, name: 'B' }] }] },
};
export const ZWEI_KONTEN = [accountRow({ id: 3, name: 'Giro' }), accountRow({ id: 4, name: 'Tagesgeld', sort_order: 1 })];
/** Was `new FormData(form)` im Browser laese: die benannten Felder, ohne gesperrte und nicht gesetzte. */
export class FormularDaten {
  /** @param {FakeEl} form */
  constructor(form) {
    this.felder = [...form.querySelectorAll('[name]')].map((el) => /** @type {any} */ (el))
      .filter((el) => !el.disabled && (!['checkbox', 'radio'].includes(el.getAttribute('type') ?? '') || el.checked))
      .map((el) => [el.getAttribute('name'), String(el.value ?? '')]);
  }
  [Symbol.iterator]() { return this.felder[Symbol.iterator](); }
}
export const RATE = { id: 31, installment_number: 4, amount: 100, paid_date: '2026-10-01', budget_entry_id: 77 };
export const DARLEHEN = { id: 9, title: 'Auto', borrower: 'Bank', direction: 'borrowed', status: 'active', currency: 'EUR', interest_mode: 'none', start_month: '2026-07',
  total_amount: 1200, remaining_amount: 800, paid_amount: 400, paid_installments: 4, installment_count: 12, installment_amount: 100, next_installment_number: 5, next_due_month: '2026-11', is_settled: 0, payments: [RATE] };
export const ABO = { id: 4, name: 'Streaming', amount: 12, currency: 'EUR', billing_cycle: 'monthly', billing_interval: 1, next_payment_date: '2026-11-01', start_date: '2026-01-01', status: 'active', enabled: true, category_id: 1, payment_method_id: 1 };
export const ABO_META = {
  categories: [{ id: 1, name: 'Musik', color: '#123456', usage_count: 0 }, { id: 2, name: 'Film', color: '#654321', usage_count: 0 }],
  payment_methods: [{ id: 1, name: 'Karte', usage_count: 0 }, { id: 2, name: 'Bank', usage_count: 0 }], billing_cycles: ['weekly', 'monthly', 'quarterly', 'yearly'], accounts: [],
};
export const ZAHLUNG = { id: 6, can_reverse: true, reversed_at: null, payer_id: 1, payee_id: 2, payer_name: 'A', payee_name: 'B', amount: '5.00', currency: 'EUR' };
export const AUSGABE = { id: 12, title: 'Pizza', amount: '20.00', currency: 'EUR', payer_id: 1, split_method: 'equal', expense_date: '2026-10-02', splits: [{ user_id: 1, amount: '10.00' }, { user_id: 2, amount: '10.00' }], can_edit: true };
export const DAUER = { id: 13, title: 'Putzen', amount: '20.00', currency: 'EUR', payer_id: 1, split_method: 'equal', frequency: 'monthly', interval_count: 1, next_run_date: '2026-11-02', participants: [1, 2], splits: [], can_edit: true, is_active: 1 };
export const WG = { id: 1, name: 'WG', type: 'household', default_currency: 'EUR', archived: 0, members: [{ id: 1, name: 'A', user_id: 1 }, { id: 2, name: 'B' }] };

export const mitAufteilung = () => ({ tab: 'split-expenses', answers: { ...GRUPPE,
  '/split-expenses/groups': { data: [WG] },
  '/split-expenses/groups/1/expenses': { data: [AUSGABE] },
  '/split-expenses/groups/1/recurring': { data: [DAUER] },
  '/split-expenses/groups/1/activity': { data: [{ id: 1, type: 'settlement', settlement: ZAHLUNG }] },
  '/split-expenses/groups/1/members': { data: [{ user_id: 1, display_name: 'A', role: 'admin' }, { user_id: 2, display_name: 'B', role: 'guest' }] },
  '/family/members': { data: [{ id: 1, display_name: 'A' }, { id: 2, display_name: 'B' }, { id: 3, display_name: 'C' }] },
  '/split-expenses/groups/1/member-candidates': { data: [{ source: 'user', user_id: 3, display_name: 'C' }] },
} });
export const mitAbos = () => ({ tab: 'subscriptions', answers: {
  '/budget/subscriptions': { data: { subscriptions: [ABO], summary: { active_count: 1, base_currency: 'EUR', monthly_total: 12, monthly_budget: 0, remaining_budget: null, by_category: [], by_payment_method: [] }, rates: null } },
  '/budget/subscriptions/meta': { data: ABO_META },
} });
export const mitDarlehen = () => ({ tab: 'loans', answers: { '/budget/loans': { data: { loans: [DARLEHEN], summary: { active_count: 1, remaining_amount: 800, remaining_installments: 8 } } }, '/budget?loan_id=9': { data: [entryRow({ id: 77, loan_payment_id: 31, loan_id: 9 })] } } });
export const mitPlan = () => ({ tab: 'plan', answers: { '/budget/plans': { data: { plans: [{ category: 'food', planned: 300, actual: 100 }], savings: { planned: 50, actual: 0 }, isCurrentMonth: true } } } });

export const UMBUCHUNG = entryRow({ id: 61, title: 'Sparen', amount: -50, account_id: 3, transfer_entry_id: 62, transfer_account_id: 4 });
export const mitUmbuchung = () => ({ answers: { '/budget/transfers/61': { data: { id: 61, title: 'Sparen', from_amount: 50, to_amount: 50, amount: 50, from_account_id: 3, to_account_id: 4, date: '2026-10-06', category: 'financial_other', subcategory: 'saving' } } } });

export const seiten = '../public/pages';
export const konto = () => import(`${seiten}/budget/dialogs/account.ts`);
export const darlehen = () => import(`${seiten}/budget/dialogs/loan-save.ts`);
export const buchung = () => import(`${seiten}/budget/entry-actions.ts`);
export const formular = () => import(`${seiten}/budget/dialogs/entry-form.ts`);
export const plan = () => import(`${seiten}/budget/plans.ts`);
export const aboTat = () => import(`${seiten}/subscriptions/actions.ts`);
export const aboMeta = () => import(`${seiten}/subscriptions/dialogs/metadata.ts`);
export const gruppeTat = () => import(`${seiten}/split-expenses/group-actions.ts`);
export const gruppeDialog = () => import(`${seiten}/split-expenses/dialogs/group.ts`);
export const mitglied = () => import(`${seiten}/split-expenses/dialogs/member.ts`);
// Der Griff traegt seinen Selektor: daraus liest der Vollstaendigkeitsfall unten, was gemessen ist.
export const klick = (/** @type {string} */ selector) => Object.assign(async (/** @type {Page} */ _page, /** @type {FakeEl} */ panel) => {
  const el = /** @type {any} */ (panel.querySelector(selector));
  assert.ok(el, `${selector} fehlt im Dialog`);
  el.click();
}, { selector });
export const absenden = (/** @type {string} */ selector) => Object.assign(async (/** @type {Page} */ _page, /** @type {FakeEl} */ panel) => {
  const form = /** @type {FakeEl} */ (panel.querySelector(selector));
  assert.ok(form, `${selector} fehlt im Dialog`);
  form.dispatchEvent(event('submit', form));
}, { selector });
export const feld = (/** @type {FakeEl} */ panel, /** @type {string} */ selector, /** @type {string} */ value) => {
  const el = /** @type {any} */ (panel.querySelector(selector));
  assert.ok(el, `${selector} fehlt im Dialog`);
  el.value = value;
};
export const ISO_FELDER = { amount: -200, category: 'food', subcategory: META.subcategories.food[1].key, date: '2026-10-05' };
