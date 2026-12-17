/**
 * The lit-html twins of shared string helpers: the interval sentence and the attributes of an
 * amount field. The column frame of the tabs is the shared utils/page-columns-frame.ts.
 * Part of the housekeeping page; the entry and the order of the parts: housekeeping/index.ts.
 */

import { html, nothing } from 'lit-html';
import { directive } from 'lit-html/directive.js';
import { ElementAttributes } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { amountPlaceholder, amountToInput } from '/utils/money.js';
import { sentenceParts } from '/utils/interval-sentence.js';

/* DER INTERVALL-SATZ ALS LIT-ZWILLING von `intervalSentenceHtml()`
 * (utils/interval-sentence.js) fuer den Fall dieser Seite: ein Satzschluessel,
 * keine Einheitenwahl. Die Woerter kommen aus demselben `sentenceParts()`; der
 * Dokument-Listener des Helfers setzt sie beim Tippen wie gehabt neu. Der
 * String-Helfer nimmt das Zahlfeld als Markup-Text, hier ist es eine Vorlage.
 * Paritaetstest: test-housekeeping-ui, "Intervall-Satz-Zwilling". */
const intervalWord = (text: string, role: string): Markup => (text
  ? html`<span class="interval-sentence__word" data-interval-part=${role}>${text}</span>`
  : nothing);

export function intervalSentenceFrame({ key, count, countPart, labelledBy }: { key: string; count: number | string; countPart: Markup; labelledBy: string }): Markup {
  const { before, suffix, after } = sentenceParts(key, count);
  return html`<div class="interval-sentence" role="group" aria-labelledby=${labelledBy} data-interval-key=${key}>${intervalWord(before, 'before')}${countPart}${intervalWord(suffix, 'suffix')}${intervalWord(after, 'after')}</div>`;
}

class AmountAttributes extends ElementAttributes {
  override render(_currency: string, _value: number | string | null): unknown {
    return nothing;
  }

  protected attributes([currency, value]: unknown[]) {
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

/* DIE ATTRIBUTE EINES BETRAGSFELDS ALS LIT-ZWILLING von `amountInputAttrs()`
 * (utils/amount-field.js): `<input name="x" ${amountAttrs(currency, value)}>`
 * setzt dieselben sechs Attribute, die der Helfer als Text anhaengt -
 * Platzhalter und Startwert aus denselben Funktionen in utils/money.js.
 * `value` ist der Startwert eines Dialogs, der einmal je Oeffnen gezeichnet
 * wird (wie `fieldDefault()`). Paritaetstest: test-housekeeping-ui,
 * "Betragsfeld-Zwilling". */
export const amountAttrs = directive(AmountAttributes);
