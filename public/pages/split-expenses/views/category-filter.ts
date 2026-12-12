/**
 * The category filter of the expense list.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { filterButtonHtml, syncFilterButton, openFilterSheet, filterChipHtml } from '/utils/filter-sheet.js';
import { state, splitState } from '../state.ts';
import { categoryLabel, groupCategories } from '../common.ts';
import { loadGroupData } from '../data.ts';
import { renderExpenseBox } from './expenses.ts';

/**
 * DER KATEGORIEFILTER IST EIN FILTERKNOPF IM ABSCHNITTSKOPF (Critique R24
 * G4-Aufteilung-P2-6). Hier stand ein natives `<select>` "Alle Kategorien"
 * neben dem Titel - die einzige Auswahlliste als Filter im Modul, waehrend Abos
 * und Transaktionen den Knopf mit Zaehler fuehren. Jetzt derselbe Knopf
 * (filterButtonHtml), dahinter die Kategorien als Chips im Filterblatt bzw. am
 * Desktop als Popover. Angeboten wird, was in der Gruppe vorkommt; mit nur
 * einer Kategorie gibt es nichts zu filtern, und der Knopf entfaellt - ausser
 * ein Filter steht schon. Lesen ist keine Handlung: der Knopf steht bei jedem
 * Recht und im Archiv.
 */
export function renderCategoryFilter(): Markup {
  const present = groupCategories();
  const active = state.category || '';
  if (present.length < 2 && !active) return nothing;
  return html`${foreign(filterButtonHtml({ id: 'split-category-filter', count: active ? 1 : 0, className: 'split-category-filter' }))}`;
}

export function openCategoryFilter(_button: HTMLElement) {
  const present = groupCategories();
  const active = state.category || '';
  const offered = active && !present.includes(active) ? [...present, active] : present;
  const chips = [
    filterChipHtml({ filter: 'split-category', value: '', label: t('splitExpenses.allCategories'), active: !active }),
    ...offered.map((key) => filterChipHtml({ filter: 'split-category', value: key, label: categoryLabel(key), active: key === active })),
  ].join('');
  const panel = openFilterSheet({
    groups: [{ heading: t('splitExpenses.categoryLabel'), html: `<div class="filter-panel__chips" role="group">${chips}</div>` }],
    anchor: () => splitState._container?.querySelector<HTMLElement>('#split-category-filter') ?? null,
    onReset: () => setCategoryFilter(''),
  });
  // Der Name der Gruppe als Attribut am Knoten, nicht im Markup-String des Blatts.
  panel?.querySelector('.filter-panel__chips')?.setAttribute('aria-label', t('splitExpenses.categoryFilter'));
  panel?.addEventListener('click', async (e) => {
    const chip = (e.target as Element).closest<HTMLElement>('.filter-chip[data-filter="split-category"]');
    if (!chip) return;
    const value = chip.dataset.value || '';
    panel.querySelectorAll('.filter-chip[data-filter="split-category"]').forEach((el) => {
      const on = el === chip;
      el.classList.toggle('filter-chip--active', on);
      el.setAttribute('aria-pressed', String(on));
    });
    await setCategoryFilter(value);
  });
  return panel;
}

/**
 * Setzt den Kategoriefilter und laedt die Liste dazu vom Server - gefiltert
 * wird dort, das Ergebnis ist also vollstaendig, wie weit die Liste auch
 * geladen war. Neu gezeichnet werden die Liste und der Zaehler am Knopf; der
 * Knopf selbst bleibt (Fokus, offenes Popover).
 */
export async function setCategoryFilter(category: string) {
  const known = category === 'none' || state.budgetCategories.some((c) => c.key === category)
    || groupCategories().includes(category);
  state.category = category && known ? category : '';
  await loadGroupData();
  renderExpenseBox();
  const button = splitState._container?.querySelector<HTMLElement>('#split-category-filter');
  if (button) syncFilterButton(button, state.category ? 1 : 0);
}
