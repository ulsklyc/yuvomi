/**
 * Module: oxlint rule MONEY-NUMBER - no amount field is an `<input type="number">`
 * Purpose: Chrome reads "1.200" in a number field under de as 1.2 and stores a thousandth of
 *          what was meant; "1.234,56" it refuses (Critique R23, D1). Money is taken by one
 *          part only, amountInputAttrs()/amountAttrs() (public/utils/amount-field.ts): a text
 *          field whose value goes through parseAmountInput(). A number field is an amount as
 *          soon as its name says so or it calls a money helper. On for public/**.
 * Silent:  percentages, rates and counters (lm-fixed-rate, lm-exchange-rate) and the "amount" of
 *          a reminder (reminder-custom-amount: three days before).
 * Blind:   a type that is itself bound (`type="${kind}"`), an input built with createElement.
 * WHY: moved out of the text guard in test/test-budget-ui.js (phase 4, R8).
 */
const MESSAGE = 'MONEY-NUMBER: an amount is a text field, amountInputAttrs()/amountAttrs() (public/utils/amount-field.ts); a number field reads "1.200" as 1.2.';
// Each `$` has one way to match: `${...}` whole, or a lone `$` (no backtracking on many holes).
const INPUT = /<input\b(?:\$\{[^}]*\}|\$(?!\{)|[^$>])*>/g;
const NAMED = /(?:id|name)="(?![^"]*reminder)[^"]*(?:amount|price|balance|budget|credit-limit|principal|daily_rate|hourly_rate|extras)[^"]*"/;
const HELPER = /amount(?:Placeholder|Step|Min|FieldValue|ToInput)\(|currency/i;

export const moneyNumber = {
  create(/** @type {any} */ context) {
    /** @param {any} node */
    const check = (node) => {
      for (let p = node.parent; p; p = p.parent) if (p.type === 'TemplateLiteral') return; // read as part of the outer template
      const text = context.sourceCode.getText(node);
      for (const { 0: input, index } of text.matchAll(INPUT)) {
        if (!/\btype="number"/.test(input) || !(NAMED.test(input) || HELPER.test(input))) continue;
        context.report({ loc: context.sourceCode.getLocFromIndex(node.range[0] + index), message: MESSAGE });
      }
    };
    return {
      TemplateLiteral: check,
      Literal(/** @type {any} */ node) { if (typeof node.value === 'string') check(node); },
    };
  },
};
