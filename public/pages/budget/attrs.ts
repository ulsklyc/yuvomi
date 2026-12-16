/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { nothing } from 'lit-html';
import { directive } from 'lit-html/directive.js';
import { ElementAttributes } from '/utils/lit-draw.ts';

class OptionalAttribute extends ElementAttributes {
  override render(_name: string, _value: string): unknown {
    return nothing;
  }

  protected attributes([name, value]: unknown[]) {
    return name && value !== '' && value != null ? { [String(name)]: String(value) } : {};
  }
}

/**
 * Ein Attribut, das nur mit Wert dasteht (`<span ${optionalAttr('data-texture', texture)}>`):
 * was die Markup-Strings als `${x ? ` name="${x}"` : ''}` schrieben. Leerer
 * Name oder leerer Wert setzt nichts. Beide Argumente sind Strings, damit
 * `sameMarkup` sie vergleicht (lit-draw.ts, ElementAttributes).
 */
export const optionalAttr = directive(OptionalAttribute);

class NamedAttribute extends ElementAttributes {
  override render(_name: string, _value: string): unknown {
    return nothing;
  }

  protected attributes([name, value]: unknown[]) {
    return { [String(name)]: String(value) };
  }
}

/**
 * Ein Attribut, dessen NAME der Aufrufer waehlt (`<button ${namedAttr('data-ledger-sort', id)}>`):
 * lit bindet keinen Attributnamen (LIT-BINDING). Der Wert steht auch leer da
 * (`data-ledger-account=""` heisst "alle Konten").
 */
export const namedAttr = directive(NamedAttribute);
