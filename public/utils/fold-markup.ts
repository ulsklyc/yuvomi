/**
 * Module: the two folds of a form as lit-html templates
 * Purpose: `advancedSection()` (components/modal/advanced-section.ts) and `hintFoldHtml()`
 *          (utils/hint-fold.ts) take their inside as a finished markup string.
 *          A dialog drawn with lit-html builds that inside as a template, and
 *          a string of its own would bring back the escaping these templates
 *          took away. These two draw the same markup with a template inside.
 * WHY TWINS AND NOT ONE. modal.js and hint-fold.js stay without lit-html: they
 *          sit in the core bundle and serve every string page. The equality of
 *          each pair is held by test:documents-dialogs ("die Faltungen").
 *          health/ui-parts.ts keeps its own `advancedSectionTemplate` until the
 *          health page moves onto this one.
 * Dependencies: lit-html, /i18n.js
 */
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';

/** "Weitere Angaben": the same `<details>` as `advancedSection()`. */
export function advancedSectionMarkup(inner: unknown, { label, open = false, hint = '' }: { label?: string; open?: boolean; hint?: string } = {}) {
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

/** "Mehr dazu": the same fold as `hintFoldHtml()`, its inside as a template. */
export function hintFoldMarkup({ lead = '', more, className = '' }: { lead?: string; more: unknown; className?: string }) {
  return html`
    <div class="settings-hint-fold${className ? ` ${className}` : ''}">
      ${lead ? html`<p class="form-hint">${lead}</p>` : nothing}
      <details class="settings-hint-fold__more">
        <summary class="settings-hint-fold__summary">${t('settings.hintMore')}<i data-lucide="chevron-down" class="settings-hint-fold__icon" aria-hidden="true"></i></summary>
        <div class="settings-hint-fold__body">${more}</div>
      </details>
    </div>`;
}
