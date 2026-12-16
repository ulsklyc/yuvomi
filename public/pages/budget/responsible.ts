/**
 * Part of the budget page; the entry and the order of the layers: budget/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { renderUserMultiSelect } from '/components/user-multi-select.js';
import { withChosenPeople } from '/utils/people-picker.js';
import type { BudgetEntry, BudgetMember, BudgetPageState } from './types.ts';

/**
 * Der Zustaendigen-Picker einer Buchung (#1057), als eigene Funktion, damit
 * sich pruefen laesst, wann er erscheint und wen er anbietet.
 */
export function responsiblePickerHtml({ members, entry, isEdit }: { members: BudgetMember[]; entry: BudgetEntry | null; isEdit: boolean }): Markup {
  // Gezaehlt wird die ERGAENZTE Liste: nennt eine Buchung schon Personal oder
  // einen Gast, gibt es auch mit einem Mitglied etwas zu sehen und zu entfernen.
  const people = withChosenPeople(members, isEdit ? entry!.responsible_users : []);
  return people.length > 1 ? html`<div class="form-group js-entry-field">
      ${foreign(renderUserMultiSelect(people as Array<{ id: number; display_name: string | null | undefined; avatar_color?: string | null }>, isEdit ? (entry!.responsible_users ?? []).map((u) => u.id) : [], 'bm-responsible', 'budget.responsibleLabel'))}
      <p class="form-hint">${t('budget.responsibleHint')}</p>
      ${/* Der Weg von der Zuschreibung zur Forderung (#1057) - und er ist
          * ausdruecklich ein Weg und keine Verschmelzung: hier entsteht nichts,
          * dort bestaetigt die Person, was entsteht. Nur beim Bearbeiten, weil
          * eine noch nicht gespeicherte Buchung nichts zu uebergeben hat. */ nothing}
      ${isEdit && (entry!.responsible_users ?? []).length ? html`
      <button type="button" class="btn btn--secondary btn--sm" id="bm-to-split">
        <i data-lucide="arrow-right-left" class="icon-sm" aria-hidden="true"></i>${t('budget.handoverToSplit')}
      </button>` : nothing}
    </div>` : nothing;
}

/**
 * Der Name auf dem Zustaendigen-Filterchip. Den Filter setzt ein Klick auf den
 * Avatar-Stapel einer Buchung - der kann auch Hauspersonal oder einen Gast
 * nennen, den die Mitgliederliste nicht kennt (#1207). Dann traegt der Chip
 * den Namen aus der Buchung selbst statt eines leeren Etiketts.
 */
export function responsibleFilterName(id: number | string | null, { members = [], entries = [] }: { members?: BudgetMember[]; entries?: BudgetEntry[] } = {}) {
  const same = (person: { id: number | string; display_name?: string } | null | undefined) => Number(person?.id) === Number(id);
  return members.find(same)?.display_name
    ?? entries.flatMap((entry) => entry.responsible_users ?? []).find(same)?.display_name
    ?? '';
}

/**
 * Setzt den Zustaendigen-Filter - oder hebt ihn auf, wenn dieselbe Person
 * erneut gewaehlt wird. Der Name wird beim Setzen gemerkt: der Filter bleibt
 * ueber einen Monatswechsel aktiv, und nennt im neuen Monat keine Buchung mehr
 * Hauspersonal oder einen Gast, kennt ihn sonst niemand mehr - der Chip waere
 * leer, die Liste gefiltert (#1207).
 */
export function toggleResponsibleFilter(target: BudgetPageState, id: number | string) {
  target.responsibleFilterId = target.responsibleFilterId === id ? null : id;
  target.responsibleFilterCachedName = target.responsibleFilterId == null
    ? ''
    : responsibleFilterName(target.responsibleFilterId, target);
}

/** Die Beschriftung des aktiven Zustaendigen-Filterchips. */
export function responsibleFilterLabel(source: BudgetPageState) {
  return responsibleFilterName(source.responsibleFilterId, source) || source.responsibleFilterCachedName || '';
}
