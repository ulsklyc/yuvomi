/**
 * The grouped form rows of the health dialogs as lit-html templates.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 *
 * ZWILLINGE VON utils/form-row.js (formRowsHtml, formRowHtml, formCompositeHtml):
 * dasselbe Markup, dieselben Klassen, dieselben ids - nur als Vorlage, damit
 * Texte und Werte von lit-html gesetzt werden statt maskiert in einen String.
 * Das Original bleibt fuer die Seiten, die noch Strings bauen (Einstellungen,
 * Kalender, Aufgaben); der Paritaetstest in test/test-health-nav-areas.js
 * vergleicht beide.
 *
 * KEIN GEBUNDENER ATTRIBUTNAME (docs/frontend-templates.md, LIT-BINDING): das
 * Original reicht `attrs` als beliebige Liste durch, lit-html kann Namen nicht
 * binden. Die Zwillinge kennen deshalb genau die Attribute, die die
 * Gesundheitsdialoge setzen; ein neues kommt als eigene Bindung dazu. Der
 * Feldwert eines Teilfelds ist die Eigenschaft (`.value` mit live()), nicht
 * das Attribut.
 */

import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';

/** Ein Attributwert oder `nothing` (fehlt das Attribut ganz). */
const opt = (v: string | number | null | undefined) => (v == null ? nothing : String(v));
const classes = (...names: Array<string | false | null | undefined>) => names.filter(Boolean).join(' ');

/** Die Attribute einer Zeile, die die Dialoge setzen. */
export interface FormRowAttrs {
  id?: string;
  hidden?: boolean;
}

/** Der Traeger: Zeilen untereinander, Haarlinie dazwischen (formRowsHtml). */
export function formRowsTemplate(rows: unknown[], { className = '' }: { className?: string } = {}) {
  return html`<div class="${classes('form-rows', className)}">${rows.filter((r) => r && r !== nothing)}</div>`;
}

/** Die Zeile: Etikett links, Bedienelement rechts (formRowHtml). */
export function formRowTemplate({
  label,
  labelFor = null,
  labelId = null,
  labelExtra = nothing,
  description = '',
  descriptionId = null,
  control = nothing,
  stacked = false,
  wide = false,
  field = false,
  attrs = {},
}: {
  label: string;
  labelFor?: string | null;
  labelId?: string | null;
  labelExtra?: unknown;
  description?: string;
  descriptionId?: string | null;
  control?: unknown;
  stacked?: boolean;
  wide?: boolean;
  field?: boolean;
  attrs?: FormRowAttrs;
}) {
  const rowClass = classes('form-row', stacked && 'form-row--stacked', wide && 'form-row--wide', field && 'form-field');
  const labelTpl = labelFor
    ? html`<label class="form-row__label" id=${opt(labelId)} for="${labelFor}">${label}${labelExtra}</label>`
    : html`<span class="form-row__label" id=${opt(labelId)}>${label}${labelExtra}</span>`;
  const descriptionTpl = description
    ? html`<p class="form-row__description" id=${opt(descriptionId)}>${description}</p>`
    : nothing;
  return html`<div class="${rowClass}" id=${opt(attrs.id)} ?hidden=${Boolean(attrs.hidden)}><div class="form-row__copy">${labelTpl}${descriptionTpl}</div><div class="form-row__control">${control}</div></div>`;
}

/** Die Attribute eines Teilfelds, die die Dialoge setzen. */
export interface FormCompositeInputAttrs {
  type?: string;
  inputmode?: string;
  min?: string | number;
  max?: string | number;
  step?: string | number;
  required?: boolean;
  'data-nutrient'?: string;
  'aria-describedby'?: string | null;
}

/** Ein Teilfeld oder ein Trenner des zusammengesetzten Felds. */
export type FormCompositePart =
  | { separator: string }
  | { id: string; label?: string; value?: string | number | null; placeholder?: string | number | null; suffix?: string; suffixIsLabel?: boolean; attrs?: FormCompositeInputAttrs };

/** Ein zusammengesetztes Feld: Teilfelder mit Trenner und Einheit (formCompositeHtml). */
export function formCompositeTemplate({ labelledBy, parts = [], unit = '' }: { labelledBy?: string; parts?: FormCompositePart[]; unit?: string }) {
  const inputs = parts.filter((part): part is Exclude<FormCompositePart, { separator: string }> => Boolean(part) && !('separator' in part));
  const last = inputs[inputs.length - 1];
  const unitId = unit && inputs.length ? `${last.id}-unit` : null;
  const body = parts.filter(Boolean).map((part) => {
    if ('separator' in part) return html`<span class="form-composite__sep" aria-hidden="true">${part.separator}</span>`;
    const a = part.attrs ?? {};
    const suffixId = part.suffix ? `${part.id}-suffix` : null;
    const describedBy = [a['aria-describedby'], !part.suffixIsLabel && suffixId, part === last && unitId].filter(Boolean).join(' ') || null;
    const input = html`<input class="form-input form-composite__part" type="${a.type ?? 'text'}" inputmode=${opt(a.inputmode)} min=${opt(a.min)} max=${opt(a.max)} step=${opt(a.step)} ?required=${Boolean(a.required)} data-nutrient=${opt(a['data-nutrient'])} id="${part.id}" aria-label=${opt(part.suffixIsLabel ? null : part.label)} aria-describedby=${opt(describedBy)} placeholder=${opt(part.placeholder)} .value=${live(part.value == null ? '' : String(part.value))}>`;
    if (!part.suffix) return input;
    return part.suffixIsLabel
      ? html`${input}<label class="form-composite__unit" for="${part.id}">${part.suffix}</label>`
      : html`${input}<span class="form-composite__unit" id="${suffixId!}">${part.suffix}</span>`;
  });
  const unitTpl = unit ? html`<span class="form-composite__unit" id="${unitId!}">${unit}</span>` : nothing;
  return labelledBy
    ? html`<span class="form-composite" role="group" aria-labelledby="${labelledBy}">${body}${unitTpl}</span>`
    : html`<span class="form-composite">${body}${unitTpl}</span>`;
}
