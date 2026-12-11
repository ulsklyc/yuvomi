/**
 * The waste types of one import label as chips, shared by the import assistant and the source dialog.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { state } from '../state.ts';

/**
 * EIN EINTRAG, MEHRERE TONNEN (#2273): die Abfallarten eines Labels als Chips
 * des Kanons (`.filter-chip`, `aria-pressed`) in einer benannten Gruppe, wie
 * die Wochentage im Termin-Dialog. Dresden nennt Bio- und Blaue Tonne in einem
 * Eintrag; beide Chips an heisst ein Termin je Art. Kein Chip an heisst: das
 * Label wird nicht uebernommen - das sagt die Zeile darunter, statt dass
 * "Ignorieren" wie eine weitere Abfallart zwischen den Arten steht.
 *
 * Eine archivierte Art steht nur da, wenn sie schon gewaehlt ist, damit eine
 * inzwischen archivierte Zuordnung als gewaehlt erscheint, statt still
 * wegzufallen. `createNew` ist `null`, wo es keinen "Neue Abfallart"-Chip gibt
 * (die Zuordnungen einer Quelle legen keine Art an).
 */
export function labelTypeChipsHtml({ labelId, typeIds, createNew = null }: { labelId: string; typeIds: number[]; createNew?: boolean | null }) {
  const chosen = new Set(typeIds);
  const types = state.types.filter((t2) => !t2.archived || chosen.has(t2.id));
  const chip = (attrs: string, on: boolean, icon: string, color: string | null, text: string) => `
        <button type="button" class="filter-chip${on ? ' filter-chip--active' : ''}" ${attrs} aria-pressed="${on ? 'true' : 'false'}">`
    + `<i data-lucide="${esc(icon)}"${color ? ` style="color:${esc(color)}"` : ''} aria-hidden="true"></i><span>${esc(text)}</span></button>`;
  const none = !chosen.size && !createNew;
  // Die Wahl steht zusaetzlich in einem versteckten Feld (wie bei den
  // Wochentagen): nur Felder sieht der Verwerfen-Schutz des Dialogs, und ohne
  // es ginge eine Aenderung nur an den Chips beim Schliessen still verloren.
  return `
      <div class="waste-label-types" role="group" aria-labelledby="${esc(labelId)}" data-role="label-types">
        ${types.map((t2) => chip(`data-type-chip="${t2.id}"`, chosen.has(t2.id), t2.icon || 'trash-2', t2.color, t2.name)).join('')}
        ${createNew === null ? '' : chip('data-new-type-chip', !!createNew, 'plus', null, t('waste.importCreateNewType'))}
        <input type="hidden" name="${esc(labelId)}-types" data-role="label-types-value" value="${esc(labelTypesValue([...chosen], createNew))}">
      </div>
      <p class="waste-label-types__ignored" data-role="label-ignored"${none ? '' : ' hidden'}>${esc(t('waste.importLabelIgnoredHint'))}</p>`;
}

/** Pure: the hidden field's value for one row's choice - what the dialog's discard guard compares. */
export function labelTypesValue(typeIds: number[], createNew: boolean | null) {
  return [...[...typeIds].sort((a, b) => a - b), ...(createNew ? ['new'] : [])].join(',');
}

/** Reads one row's chips back: the pressed types and whether "new type" is on. */
export function labelTypeSelection(row: HTMLElement) {
  return {
    typeIds: [...row.querySelectorAll<HTMLElement>('[data-type-chip][aria-pressed="true"]')].map((el) => Number(el.dataset.typeChip)),
    createNew: row.querySelector('[data-new-type-chip]')?.getAttribute('aria-pressed') === 'true',
  };
}

/**
 * Schaltet einen Chip und haelt die Zeile nach: der Satz "wird nicht
 * uebernommen", sobald nichts mehr gewaehlt ist, und das Namensfeld der neuen
 * Art, solange ihr Chip an ist. Gibt die Zeile zurueck, oder null, wenn der
 * Klick keinen Chip traf.
 */
export function toggleLabelTypeChip(event: Event, rowSelector: string) {
  const chip = (event.target as HTMLElement).closest<HTMLElement>('[data-type-chip], [data-new-type-chip]');
  const row = chip?.closest<HTMLElement>(rowSelector);
  if (!chip || !row) return null;
  const on = chip.getAttribute('aria-pressed') !== 'true';
  chip.setAttribute('aria-pressed', on ? 'true' : 'false');
  chip.classList.toggle('filter-chip--active', on);
  syncLabelRow(row);
  row.querySelector('[data-role="label-types-value"]')?.dispatchEvent(new Event('input', { bubbles: true }));
  if (on && chip.hasAttribute('data-new-type-chip')) row.querySelector<HTMLElement>('[data-role="label-new-type-name"]')?.focus();
  return row;
}

export function syncLabelRow(row: HTMLElement) {
  const { typeIds, createNew } = labelTypeSelection(row);
  const ignored = row.querySelector<HTMLElement>('[data-role="label-ignored"]');
  if (ignored) ignored.hidden = typeIds.length > 0 || createNew;
  const name = row.querySelector<HTMLElement>('[data-role="label-new-type-name"]');
  if (name) name.hidden = !createNew;
  const value = row.querySelector<HTMLInputElement>('[data-role="label-types-value"]');
  if (value) value.value = labelTypesValue(typeIds, createNew);
}
