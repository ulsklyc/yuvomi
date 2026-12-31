/**
 * Module: oxlint rule MONEY-NUMBER - no amount field is an `<input type="number">`
 * Purpose: Chrome reads "1.200" in a number field under de as 1.2 and stores a thousandth of
 *          what was meant; "1.234,56" it refuses (Critique R23, D1). Money is taken by one
 *          part only, amountInputAttrs()/amountAttrs() (public/utils/amount-field.ts): a text
 *          field whose value goes through parseAmountInput(). A number field is an amount as
 *          soon as its name says so or it calls a money helper, in markup or in the object a
 *          form builder gets (`{ id, attrs: { type: 'number' } }`). On for public/**.
 * Silent:  percentages, rates and counters (lm-fixed-rate, lm-exchange-rate) and the "amount" of
 *          a reminder (reminder-custom-amount: three days before).
 * Blind:   a type that is itself bound (`type="${kind}"`), an input built with createElement.
 * WHY: moved out of the text guard in test/test-budget-ui.js (phase 4, R8).
 */
const MESSAGE = 'MONEY-NUMBER: an amount is a text field, amountInputAttrs()/amountAttrs() (public/utils/amount-field.ts); a number field reads "1.200" as 1.2.';
// Each `$` has one way to match: `${...}` whole, or a lone `$` (no backtracking on many holes).
const INPUT = /<input\b(?:\$\{[^}]*\}|\$(?!\{)|[^$>])*>/g;
const MONEY_NAME = /^(?!.*reminder).*(?:amount|price|balance|budget|credit-limit|principal|daily_rate|hourly_rate|extras)/;
const NAMED = /(?:id|name)="(?![^"]*reminder)[^"]*(?:amount|price|balance|budget|credit-limit|principal|daily_rate|hourly_rate|extras)[^"]*"/;
const HELPER = /amount(?:Placeholder|Step|Min|FieldValue|ToInput)\(|currency/i;

/** @param {any} prop */
const keyOf = (prop) => (prop?.type === 'Property' && !prop.computed ? (prop.key?.name ?? prop.key?.value) : null);

/** @param {any} node @param {any} source @returns {boolean} */
function isMoneyObject(node, source) {
  if (node?.type !== 'ObjectExpression') return false;
  for (const prop of node.properties) {
    const key = keyOf(prop);
    if ((key === 'id' || key === 'name') && prop.value?.type === 'Literal' && typeof prop.value.value === 'string' && MONEY_NAME.test(prop.value.value)) {
      return true;
    }
    if (key && key !== 'type' && HELPER.test(source.getText(prop.value))) return true;
  }
  return false;
}

export const moneyNumber = {
  create(/** @type {any} */ context) {
    const source = context.sourceCode;
    /** @param {any} node */
    const check = (node) => {
      for (let p = node.parent; p; p = p.parent) if (p.type === 'TemplateLiteral') return; // read as part of the outer template
      const text = source.getText(node);
      for (const { 0: input, index } of text.matchAll(INPUT)) {
        if (!/\btype="number"/.test(input) || !(NAMED.test(input) || HELPER.test(input))) continue;
        context.report({ loc: source.getLocFromIndex(node.range[0] + index), message: MESSAGE });
      }
    };
    return {
      TemplateLiteral: check,
      Literal(/** @type {any} */ node) { if (typeof node.value === 'string') check(node); },
      ObjectExpression(/** @type {any} */ node) {
        const typeProp = node.properties.find((/** @type {any} */ p) => keyOf(p) === 'type');
        if (!typeProp || typeProp.value?.type !== 'Literal' || typeProp.value.value !== 'number') return;
        const owner = node.parent?.type === 'Property' && keyOf(node.parent) === 'attrs' ? node.parent.parent : null;
        if (isMoneyObject(node, source) || isMoneyObject(owner, source)) {
          context.report({ node: typeProp, message: MESSAGE });
        }
      },
    };
  },
};
