/**
 * Module: the attributes of an amount field as a lit-html directive
 * Purpose: the twin of `amountInputAttrs()` (utils/amount-field.ts) for a form
 *          drawn with lit-html: `<input id="x" ${amountAttrs(currency, value)}>`
 *          sets the same six attributes the helper appends as text, placeholder
 *          and start value from the same functions in utils/money.ts. `value`
 *          is the start value of a dialog drawn once per open (like
 *          `fieldDefault()`).
 * WHY A TWIN. amount-field.js stays a string helper for every string page.
 *          The parity of the pair is held by test:inventory-list-detail
 *          ("Betragsfeld-Zwilling"). housekeeping/frames.ts still keeps its
 *          own copy of this directive until it moves onto this one.
 * Dependencies: lit-html, /utils/lit-draw.ts, /utils/money.ts
 */
import { nothing } from 'lit-html';
import { directive } from 'lit-html/directive.js';
import { ElementAttributes } from '/utils/lit-draw.ts';
import { amountPlaceholder, amountToInput } from '/utils/money.ts';

class AmountAttributes extends ElementAttributes {
  override render(_currency: string, _value?: number | string | null): unknown {
    return nothing;
  }

  protected attributes([currency, value]: [string | null | undefined, unknown?]) {
    return {
      type: 'text',
      inputmode: 'decimal',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: amountPlaceholder(currency),
      value: amountToInput(value ?? '', currency),
    };
  }
}

export const amountAttrs = directive(AmountAttributes);
