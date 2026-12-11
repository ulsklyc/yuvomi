/**
 * Parts of the meal dialog as lit-html templates.
 * Part of the meals page; the entry and the order of the parts: meals/index.ts.
 *
 * ZWILLING VON advancedSection() (components/modal.js): das Aufklappelement
 * "Weitere Angaben" mit demselben Markup, dessen Inhalt dort ein String sein
 * muss. modal.js bleibt ohne lit-html (es liegt im Kern-Bundle); die Gleichheit
 * der beiden haelt ein Paritaetstest in test/test-meals.js fest (wie
 * health/ui-parts.ts fuer die Gesundheitsdialoge).
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';

export function advancedSectionTemplate(inner: unknown, { label, open = false, hint = '' }: { label?: string; open?: boolean; hint?: string } = {}) {
  const text = label ?? t('modal.moreDetails');
  const labelPart = hint
    ? html`<span class="form-advanced__label"><span>${text}</span><span class="form-advanced__hint">${hint}</span></span>`
    : html`<span>${text}</span>`;
  return html`
    <details class="form-advanced" ?open=${open}>
      <summary class="form-advanced__summary">
        ${labelPart}
        <i data-lucide="chevron-down" class="form-advanced__chevron" aria-hidden="true"></i>
      </summary>
      <div class="form-advanced__body">
        ${inner}
      </div>
    </details>`;
}
