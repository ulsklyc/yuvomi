/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { state, recipesMod } from '../state.ts';
import { renderRecipeList } from './list.ts';

// Mehrwege-Filter (Alle/Nativ/pro Provider) als Trigger + Popover-Menü im
// __actions-Slot, dieselbe Behandlung wie „Lagerorte verwalten" im Vorrat -
// ein btn--icon im Kopf statt einer eigenen Zeile, die auf schmalen
// Bildschirmen für wenige Optionen (fast immer "Alle" aktiv) eine ganze
// Kopf-Zeile kostete. Bleibt versteckt, solange kein Provider-Account
// gespiegelte Rezepte liefert - der Filter wäre sonst leere Ornamentik.
export function renderSourceFilter() {
  const el = recipesMod._container!.querySelector<HTMLElement>('#recipes-source-filter');
  if (!el) return;

  const hasMirrored = state.recipes.some((r) => r.source !== 'native');
  if (!hasMirrored) {
    el.hidden = true;
    state.sourceFilter = 'all';
    return;
  }

  el.hidden = false;
  const options = [
    { value: 'all', label: t('recipes.sourceAll') },
    { value: 'native', label: t('recipes.sourceNative') },
    ...[...new Set(state.recipes.map((r) => r.source).filter((s) => s !== 'native'))].sort().map((s) => ({
      value: s, label: t(`recipes.source${s[0].toUpperCase()}${s.slice(1)}`),
    })),
  ];
  const activeLabel = options.find((o) => o.value === state.sourceFilter)?.label ?? '';

  const choose = (value: string) => {
    if (state.sourceFilter === value) return;
    state.sourceFilter = value;
    renderSourceFilter();
    renderRecipeList();
  };
  draw(el, html`
    <button type="button" class="btn btn--ghost btn--icon popover-menu__trigger"
            popovertarget="recipes-source-filter-menu" aria-haspopup="menu" aria-expanded="false"
            aria-label="${t('recipes.sourceFilterLabel')}: ${activeLabel}"
            title="${t('recipes.sourceFilterLabel')}: ${activeLabel}">
      <i data-lucide="filter" class="icon-md" aria-hidden="true"></i>
    </button>
    <div class="popover-menu recipes-source-filter-menu" id="recipes-source-filter-menu" popover role="menu"
         aria-label="${t('recipes.sourceFilterLabel')}">
      ${options.map((opt) => {
        const active = state.sourceFilter === opt.value;
        return html`
          <button type="button" role="menuitemradio" aria-checked="${active}"
                  class="popover-menu__item" data-source-value="${opt.value}" @click=${() => choose(opt.value)}>
            <i data-lucide="check" class="icon-md popover-menu__item-check${active ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i>
            <span>${opt.label}</span>
          </button>`;
      })}
    </div>`);
}
