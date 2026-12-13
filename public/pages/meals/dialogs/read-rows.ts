/**
 * The rows of the meal read view as lit-html templates.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 *
 * ZWILLING VON utils/read-row.js (readRowHtml): dasselbe Markup, dieselben
 * Klassen - nur als Vorlage, damit Bezeichnung und Wert von lit-html als Text
 * gesetzt werden statt maskiert in einen String. Das Original bleibt fuer die
 * Seiten, die noch Strings bauen (Aufgaben, Vorrat, Einkauf); der
 * Paritaetstest in test/test-meals.js vergleicht beide.
 *
 * Statt `valueHtml` (fertiges Markup) nimmt der Zwilling `valueMarkup`, eine
 * Vorlage; ob sie leer ist, entscheidet der Aufrufer (`nothing` = keine Zeile),
 * wie das Original eine leere Markup-Zeichenkette wegliess.
 */

import { html, nothing } from 'lit-html';
import type { Markup } from '/utils/lit-draw.ts';

export function readRowTemplate({ icon, label, value, valueMarkup, multiline = false }: {
  icon: string;
  label: string;
  value?: string | null;
  valueMarkup?: Markup;
  multiline?: boolean;
}): Markup {
  if (value != null && valueMarkup !== undefined) {
    throw new TypeError('readRowTemplate: entweder `value` (Text) oder `valueMarkup` (Vorlage), nicht beides');
  }
  let inner: Markup | string;
  if (valueMarkup !== undefined) {
    if (valueMarkup === nothing) return nothing;
    inner = valueMarkup;
  } else {
    inner = value == null ? '' : String(value);
    if (!inner.trim()) return nothing;
  }
  return html`
        <div class="detail-row${multiline ? ' detail-row--multiline' : ''}">
          <i class="detail-row__icon" data-lucide="${icon}" aria-hidden="true"></i>
          <div class="detail-row__text">
            <span class="detail-row__label">${label}</span>
            <span class="detail-row__value">${inner}</span>
          </div>
        </div>`;
}
