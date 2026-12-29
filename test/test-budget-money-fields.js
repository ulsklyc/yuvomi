/**
 * Tests: die Betragsfelder der Budget-Dialoge (Budget, Abos, Aufteilung) beim Speichern.
 * Modul: public/utils/amount-field.ts ueber jeden Dialog, der Geld annimmt, an der echten
 *        Seite (test/budget-harness.js).
 *
 * WARUM: test-budget-ui.js suchte `original` im Quelltext jedes Aufrufs von amountFieldError().
 * Hier steht, was das bewirkt: 13 Dialoge, je mit einem Bestand neben dem Raster der Waehrung.
 * Haushaltshilfe und Inventar: test:housekeeping-page, test:inventory-page.
 *
 * Ausfuehren: npm run test:budget-money-fields
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBudget, entryRow, accountRow, settle, META } from './budget-harness.js';
import {
  set, writes, ERWARTET, ZWEI_KONTEN, FormularDaten, DARLEHEN, ABO, AUSGABE, DAUER, mitAufteilung, mitAbos, mitDarlehen, UMBUCHUNG, mitUmbuchung, seiten, konto, darlehen, buchung, formular, klick, absenden, feld, ISO_FELDER,
} from './budget-dialog-fixtures.js';
import { markupOf } from './lit-markup.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {Awaited<ReturnType<typeof import('./budget-harness.js').renderBudget>>} Page */

// Unter der alten Oberflaeche mit fester Schrittweite 0,01 konnten Betraege entstehen, die nicht ins Raster
// ihrer Waehrung passen. Eine unbedingte Pruefung sperrte an solchen Eintraegen auch Titel und Notiz.
// Gelesen wird der Text des Feldes (parseAmountInput): Number() machte aus "1.200" unter de still 1,2.
test('Ein Bestandsbetrag neben dem Raster bleibt unangetastet speicherbar; neu eingetippt oder gruppiert wird er am Feld abgewiesen', async () => {
  const SCHIEF = 12.345;
  const subs = `${seiten}/subscriptions/dialogs`;
  const teilt = `${seiten}/split-expenses/dialogs`;
  const mitZins = { ...DARLEHEN, interest_mode: 'fixed', interest: { principal: SCHIEF, fixed_rate: 3, initial_repayment_rate: 2, fixed_period_months: null, followup_rate: null } };
  /** Name, Buehne, Dialog oeffnen, Feld, Speichern, was sonst noch geaendert sein muss. @type {Array<[string, Record<string, any>, (page: Page) => unknown, string, string, ((panel: FakeEl) => unknown)?]>} */
  const faelle = [
    ['Buchung', {}, async () => (await formular()).openBudgetModal({ mode: 'edit', entry: /** @type {any} */ (entryRow({ id: 8, title: 'Brot', ...ISO_FELDER, amount: -SCHIEF })) }), '#bm-amount', '#bm-save'],
    ['Bestaetigen', { entries: [{ ...ERWARTET, amount: -SCHIEF }] }, async () => (await buchung()).openConfirmBookingModal(ERWARTET.id), '#cb-amount', '#cb-save'],
    ['Umbuchung', { answers: { '/budget/transfers/61': { data: { ...mitUmbuchung().answers['/budget/transfers/61'].data, from_amount: SCHIEF, to_amount: SCHIEF, amount: SCHIEF } } } },
      async () => (await formular()).openBudgetModal({ mode: 'edit', entry: /** @type {any} */ ({ ...UMBUCHUNG, amount: -SCHIEF }) }), '#bt-amount', '#bt-save'],
    ['Startsaldo', { accounts: [accountRow({ id: 3, name: 'Giro', starting_balance: SCHIEF })] }, async (page) => (await konto()).openAccountModal(page.state.accounts[0]), '#am-balance', '#am-save'],
    ['Kreditrahmen', { accounts: [accountRow({ id: 3, name: 'Karte', type: 'credit', credit_limit: SCHIEF })] }, async (page) => (await konto()).openAccountModal(page.state.accounts[0]), '#am-credit-limit', '#am-save'],
    ['Darlehen', mitDarlehen(), async () => (await darlehen()).openLoanModal(/** @type {any} */ ({ ...DARLEHEN, total_amount: SCHIEF })), '#lm-amount', '#lm-save'],
    ['Darlehen mit Zins', mitDarlehen(), async () => (await darlehen()).openLoanModal(/** @type {any} */ (mitZins)), '#lm-principal', '#lm-save', (panel) => set(panel, 'lm-interest-mode', 'fixed')],
    ['Plan', { tab: 'plan', answers: { '/budget/plans': { data: { plans: [{ category: 'food', planned: SCHIEF, actual: 100 }], savings: { planned: 50, actual: 0 }, isCurrentMonth: true } } } }, (page) => page.tap('.budget-plan-row'), '#plan-amount', '#plan-save'],
    ['Abo', mitAbos(), async () => (await import(`${subs}/subscription.ts`)).openSubscriptionModal(/** @type {any} */ ({ ...ABO, amount: SCHIEF })), '#subscription-amount', '#subscription-form', (panel) => { /** @type {any} */ (panel.querySelector('#subscription-logo')).files = []; }],
    ['Abo-Budget', mitAbos(), async () => { (await import(`${seiten}/subscriptions/state.ts`)).state.settings.monthly_budget = SCHIEF; (await import(`${subs}/settings.ts`)).openSettingsModal(); }, '#subscriptions-budget', '#subscriptions-settings-form'],
    ['Ausgabe', mitAufteilung(), async () => (await import(`${teilt}/expense.ts`)).openExpenseModal(/** @type {any} */ ({ ...AUSGABE, amount: String(SCHIEF) })), '[name="amount"]', '#split-expense-form'],
    ['Dauerausgabe', mitAufteilung(), async () => (await import(`${teilt}/recurring.ts`)).openRecurringModal(/** @type {any} */ ({ ...DAUER, amount: String(SCHIEF) })), '[name="amount"]', '#split-recurring-form', (panel) => feld(panel, '[name="title"]', 'Putzplan')],
    ['Zahlung einer Schuld', mitAufteilung(), async () => { (await import(`${seiten}/split-expenses/state.ts`)).state.balances.simplified_debts = [{ from_user_id: 1, to_user_id: 2, amount: String(SCHIEF), currency: 'EUR' }]; (await import(`${teilt}/settlement.ts`)).openSettlementModal(); }, '[name="amount"]', '#split-settlement-form'],
  ];
  for (const [name, options, open, sel, save, fill] of faelle) {
    for (const [eingabe, geht] of /** @type {const} */ ([[null, true], ['7,891', false], ['1.200', false]])) {
      await withBudget({ entries: [ERWARTET], accounts: ZWEI_KONTEN, globals: { FormData: FormularDaten }, ...options }, async (page) => {
        await open(page);
        await settle(20);
        const panel = await page.dialog();
        assert.equal(/** @type {any} */ (panel.querySelector(sel))?.value, '12,345', `${name}: der Bestand steht ungerundet im Feld`);
        fill?.(panel);
        if (eingabe) feld(panel, sel, eingabe);
        const vorher = page.bodies.length;
        await (save.endsWith('form') ? absenden(save) : klick(save))(page, panel);
        await settle(40);
        const wo = `${name}, ${eingabe ?? 'unangetastet'}`;
        const geschickt = writes(page).slice(vorher);
        assert.equal(geschickt.length, geht ? 1 : 0, `${wo}: ${JSON.stringify([geschickt, page.fieldErrors])}`);
        if (geht) {
          const zahlen = Object.values(geschickt[0][2]).filter((v) => typeof v !== 'object' && /^-?\d+[.,]\d+$/.test(String(v)));
          assert.ok(zahlen.every((z) => Math.abs(Number(z)) === SCHIEF), `${wo}: nichts gerundet, ein Punkt als Trenner (${zahlen})`);
        } else {
          // Die Aufteilung nennt einen sperrenden Betrag in ihrem eigenen Satz unter dem Feld.
          const satz = /** @type {any} */ (panel.querySelector('#split-amount-reason'));
          assert.equal(page.fieldErrors.length + (satz && !satz.hidden && satz.textContent ? 1 : 0), 1, `${wo}: der Grund steht am Feld`);
        }
      });
    }
  }
});

test('Ein Gratis-Tarif ist ein gueltiges Abo, ein negativer Preis nicht', async () => {
  for (const [eingabe, geht] of /** @type {const} */ ([['0', true], ['-1', false]])) {
    await withBudget({ entries: [], globals: { FormData: FormularDaten }, ...mitAbos() }, async (page) => {
      const panel = await (async () => { (await import(`${seiten}/subscriptions/dialogs/subscription.ts`)).openSubscriptionModal(/** @type {any} */ (ABO)); return page.dialog(); })();
      /** @type {any} */ (panel.querySelector('#subscription-logo')).files = [];
      feld(panel, '#subscription-amount', eingabe);
      await absenden('#subscription-form')(page, panel);
      await settle(40);
      assert.deepEqual(writes(page).map(([m, , body]) => [m, Number(body.amount)]), geht ? [['PUT', 0]] : [], eingabe);
    });
  }
});

test('Ein Abo mit null Zahlungen und unlesbarem Betrag nennt beide Fehler auf einmal', async () => {
  await withBudget({ entries: [], globals: { FormData: FormularDaten }, ...mitAbos() }, async (page) => {
    (await import(`${seiten}/subscriptions/dialogs/subscription.ts`)).openSubscriptionModal(/** @type {any} */ (ABO));
    const panel = await page.dialog();
    /** @type {any} */ (panel.querySelector('#subscription-logo')).files = [];
    feld(panel, '#subscription-end-type', 'after_count');
    feld(panel, '#subscription-end-count', '0');
    feld(panel, '#subscription-amount', '1.200');
    await absenden('#subscription-form')(page, panel);
    await settle(40);
    assert.deepEqual(page.fieldErrors.map((/** @type {any} */ e) => e.field).sort(), ['subscription-amount', 'subscription-end-count']);
    assert.equal(writes(page).length, 0, 'geschickt wird nichts');
  });
});

test('#1689: a new loan starts as borrowed, a stored one keeps its direction', async () => {
  const cases = /** @type {[string, any, string, string][]} */ ([
    ['new', null, 'borrowed', 'budget.loanLenderLabel'],
    ['stored as lent', { ...DARLEHEN, direction: 'lent' }, 'lent', 'budget.loanBorrowerLabel'],
    ['stored before the direction existed', { ...DARLEHEN, direction: undefined }, 'lent', 'budget.loanBorrowerLabel'],
    ['stored as borrowed', { ...DARLEHEN, direction: 'borrowed' }, 'borrowed', 'budget.loanLenderLabel'],
  ]);
  for (const [name, loan, direction, label] of cases) {
    await withBudget(mitDarlehen(), async (page) => {
      (await darlehen()).openLoanModal(loan);
      const dialog = /** @type {any} */ (await page.dialog());
      const chosen = [...dialog.querySelectorAll('#lm-direction option')].filter((o) => o.hasAttribute('selected')).map((o) => o.getAttribute('value'));
      assert.deepEqual([chosen, String(dialog.querySelector('#lm-borrower-label').textContent).trim()], [[direction], label], name);
    });
  }
});

test('#4072: a transfer marks the subcategory only while there is a choice, and asks for the date at its field', async () => {
  const own = (/** @type {string} */ key) => ({ key, name: key, type: 'expense', sort_order: 90 });
  const subcategories = { ...META.subcategories, one: [{ key: 'only', category_key: 'one', name: 'Only', sort_order: 1 }], none: [] };
  const meta = { ...META, categories: [...META.categories, own('one'), own('none')], subcategories };
  await withBudget({ entries: [], accounts: ZWEI_KONTEN, answers: { '/budget/meta': { data: meta } } }, async (page) => {
    await (await formular()).openBudgetModal({ mode: 'create' });
    await settle(20);
    const panel = await page.dialog();
    await page.tap('#type-transfer');
    set(panel, 'bt-amount', '50');
    const select = /** @type {any} */ (panel.querySelector('#bt-subcategory'));
    const marked = () => !(/** @type {FakeEl} */ (panel.querySelector('#bt-subcategory-group .required-marker'))).hasAttribute('hidden');
    for (const [key, choice] of /** @type {const} */ ([['one', false], ['food', true], ['none', false], ['financial_other', true]])) {
      set(panel, 'bt-category', key);
      assert.deepEqual([marked(), Boolean(select.required)], [choice, choice], key);
    }
    set(panel, 'bt-category', 'financial_other');
    set(panel, 'bt-subcategory', 'saving');
    set(panel, 'bt-from', '3');
    set(panel, 'bt-to', '4');
    set(panel, 'bt-date', '');
    await page.tap('#bm-save');
    assert.deepEqual([writes(page).length, page.fieldErrors], [0, [{ field: 'bt-date', message: 'budget.dateRequired' }]]);
  });
});

test('#4072: the scope of a recurring transfer has no mark, it always has a value', async () => {
  const { transferFields } = await import(`${seiten}/budget/dialogs/transfer.ts`);
  const html = markupOf(transferFields({ transfer: { id: 1, amount: 5, is_recurring: 1 }, accounts: ZWEI_KONTEN, categories: META.categories, month: '2026-10', currency: 'EUR', budgetMode: 'personal' }));
  const label = (/** @type {string} */ id) => html.match(new RegExp(`<label[^>]*for="${id}"[^>]*>([\\s\\S]*?)</label>`))?.[1] ?? '';
  assert.match(label('bt-date'), /required-marker/, 'precondition');
  for (const id of ['bt-scope', 'bt-visibility']) { assert.ok(label(id), id); assert.doesNotMatch(label(id), /required-marker/, id); }
});
