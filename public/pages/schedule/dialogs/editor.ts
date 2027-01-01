/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import { draw, isEmptyMarkup } from '/utils/lit-draw.ts';
import { makeSortable } from '/utils/sortable.ts';
import { wireColorPicker } from '/utils/color-picker.ts';
import { scheduleMod } from '../state.ts';
import { formValue } from '../form-values.ts';
import { pickShiftIcon } from '../presets.ts';
import { removedOverlayState, shiftTypeFieldRow, syncTypeFieldPicker } from '../views/shift-types.ts';
import { dayRowFieldsHtml, dayRowHtml, dayGroupHtml } from '../views/patterns.ts';
import { rowActionHtml } from '/utils/row-action.ts';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { formField, typeOptions } from '../form-fields.ts';
import type { SortableOptions, ScheduleOverrideEntry } from '../types.ts';

export function overrideEntryRowHtml(entry: ScheduleOverrideEntry): Markup {
  const remove = html`${foreign(rowActionHtml({ icon: 'x', action: 'remove-override-entry-row', label: t('schedule.removeOverrideEntry') }))}`;
  return html`<div class="schedule-override-entry-row" data-override-entry-row>
    <div class="schedule-override-entry-row__main">
      <select class="form-input" data-override-shift-type aria-label="${t('schedule.shiftType')}">${typeOptions(entry.shift_type_id, false)}</select>
      ${remove}
    </div>
    <div class="form-pair schedule-override-entry-row__times">
      ${formField(t('schedule.startTime'), html`<yuvomi-datepicker data-override-start type="time" label="${t('schedule.startTime')}" value="${entry.start_time ?? ''}"></yuvomi-datepicker>`)}
      ${formField(t('schedule.endTime'), html`<yuvomi-datepicker data-override-end type="time" label="${t('schedule.endTime')}" value="${entry.end_time ?? ''}"></yuvomi-datepicker>`)}
    </div>
  </div>`;
}

/**
 * After the list changed: the custom fields belong to the first entry's type, and
 * an empty list says so. Values typed into a field both types have are kept.
 */
export function syncOverrideList(form: Element | null) {
  const section = form?.querySelector('.schedule-override-entries-field');
  if (!form || !section) return;
  const typeId = section.querySelector<HTMLSelectElement>('[data-override-shift-type]')?.value ?? '';
  const existing = form.querySelector('[data-day-row-fields]');
  const fields = dayRowFieldsHtml(typeId, collectFieldValues(form));
  if (existing) {
    draw(existing, fields, 'afterend');
    existing.remove();
  } else if (!isEmptyMarkup(fields)) {
    const note = form.querySelector('[name="note"]')?.closest('.form-field');
    if (note) draw(note, fields, 'afterend');
  }
  const hint = form?.querySelector<HTMLElement>('[data-override-free-hint]');
  if (!hint) return;
  const count = form.querySelectorAll('[data-override-entry-row]').length;
  hint.hidden = count > 0;
}

// Drag ist NIE der einzige Weg (siehe utils/sortable.ts) - die Auf/Ab-Knoepfe
// in shiftTypeFieldRow() bedienen dieselbe lokale Umsortierung tastaturbasiert.
// `onEnd` bleibt bewusst leer: SortableJS hat das DOM bereits physisch
// umgestellt, und wie beim Zyklustage-Editor schreibt erst der eigene
// Speichern-Klick etwas - keine Instanz-Nachverfolgung noetig, `renderPage()`
// ersetzt den ganzen Teilbaum bei jeder Aenderung ohnehin neu.
export function wireShiftTypeFieldSortables(body: HTMLElement) {
  body.querySelectorAll<HTMLElement>('[data-type-fields-rows]').forEach((listEl) => {
    makeSortable(listEl, { handle: '.schedule-type-field-row__handle', onEnd: () => {} } as SortableOptions).catch(() => {});
  });
}

// Die Override-/Extra-Modale haengen am document.body, ausserhalb von `root` -
// der Klick-/Change-Delegierte in renderShell() erreicht sie nicht, deshalb
// hier eigens verdrahtet (derselbe Grund wie pick-shift-icon). Ein Feld-
// Unterblock direkt nach dem Schichttyp-Feld, neu gebaut bei jedem Wechsel -
// dieselbe dayRowFieldsHtml(), die auch der Zyklustage-Editor benutzt.
// JEDES [name="shift_type_id"] im Bereich wird verdrahtet, nicht nur das
// erste - das gemeinsame Anlege-Formular (openScheduleCreateModal) traegt
// zwei davon (Ersetzen/Hinzufuegen, je ein eigenes <fieldset>, per
// disabled/hidden nur eines davon aktiv), und jedes braucht seinen eigenen,
// auf sein EIGENES Fieldset begrenzten Feld-Unterblock.
export function wireOccurrenceFieldReactivity(scope: HTMLElement | null) {
  scope?.querySelectorAll<HTMLSelectElement>('[name="shift_type_id"]').forEach((select) => {
    select.addEventListener('change', () => {
      const container = select.closest('fieldset') ?? select.closest('form');
      const existing = container?.querySelector('[data-day-row-fields]');
      const fields = dayRowFieldsHtml(select.value);
      if (existing) {
        draw(existing, fields, 'afterend');
        existing.remove();
      } else if (!isEmptyMarkup(fields)) {
        const field = select.closest('.form-field');
        if (field) draw(field, fields, 'afterend');
      }
    });
  });
}

// `[data-field-value]`-Eingaben tragen bewusst kein `name` - ihr Schluessel
// ist die Feld-Id, nicht ein fester Formularname, deshalb liest sie die
// native FormData() nicht mit. Auf den uebergebenen Bereich begrenzt statt
// das ganze Formular zu durchsuchen: das gemeinsame Anlege-Formular haelt
// bis zu zwei Feld-Unterbloecke gleichzeitig im DOM (Ersetzen/Hinzufuegen je
// eigenes <fieldset>), nur einer davon aktiv - sonst laesen bereits
// getippte, aber inzwischen verlassene Werte des anderen Modus mit hinein.
export function collectFieldValues(scope: Element | null) {
  const values: Record<string, string> = {};
  scope?.querySelectorAll<HTMLInputElement>('[data-field-value]').forEach((input) => {
    if (input.value.trim()) values[input.dataset.fieldValue as string] = input.value.trim();
  });
  return values;
}

/**
 * Die rein lokalen Handgriffe der beiden Bearbeiten-Dialoge: Zeilen eines
 * Zyklustags und eigene Felder einer Schichtart hinzufuegen, entfernen,
 * umsortieren, das Symbol waehlen. Kein API-Aufruf - erst das EINE "Speichern"
 * des Dialogs schreibt. Die Dialoge haengen an document.body, ausserhalb von
 * `root`; der Klick-Delegierte der Seite erreicht sie nicht, deshalb verdrahtet
 * jeder Dialog diese Funktion selbst (wireEditorActions()).
 */
export function editorAction(button: HTMLElement) {
  const kind = button.dataset.action;
  if (kind === 'pick-shift-icon') { pickShiftIcon(button); return; }
  if (kind === 'add-pattern-day-row') {
    const rows = button.closest('[data-day-group]')?.querySelector('.schedule-day-rows');
    if (!rows) return;
    draw(rows, dayRowHtml(Number(button.dataset.position), null, true), 'beforeend');
    // The plus stands above the rows: what it added is the next thing to fill in.
    rows.lastElementChild?.querySelector<HTMLElement>('select[data-day]')?.focus();
    return;
  }
  if (kind === 'remove-pattern-day-row') {
    button.closest('[data-day-row]')?.remove();
    return;
  }
  if (kind === 'add-override-entry-row') {
    const form = button.closest('form');
    const host = form?.querySelector<HTMLElement>('[data-override-entries]');
    const firstType = scheduleMod.state.types[0];
    if (!host || !firstType) return;
    draw(host, overrideEntryRowHtml({ shift_type_id: firstType.id, start_time: null, end_time: null }), 'beforeend');
    syncOverrideList(form);
    host.lastElementChild?.querySelector<HTMLElement>('[data-override-shift-type]')?.focus();
    return;
  }
  if (kind === 'remove-override-entry-row') {
    const form = button.closest('form');
    button.closest('[data-override-entry-row]')?.remove();
    syncOverrideList(form);
    return;
  }
  if (kind === 'add-type-field') {
    const scope = button.closest('form');
    const container = scope?.querySelector<HTMLElement>('[data-type-fields-rows]');
    const picker = scope?.querySelector<HTMLSelectElement>('[data-field-picker]');
    if (!container || !picker?.value) return;
    const field = scheduleMod.state.customFields.find((item) => Number(item.id) === Number(picker.value));
    if (!field) return;
    container.querySelector('.u-meta')?.remove();
    // Ein Feld, das in DIESEM Dialog entfernt wurde, kommt mit seinem Haken
    // zurueck (removedOverlayState); ein neues beginnt ohne.
    const overlay = removedOverlayState.get(scope as Element)?.get(String(field.id)) ?? false;
    draw(container, shiftTypeFieldRow({ ...field, show_in_overlay: overlay }), 'beforeend');
    syncTypeFieldPicker(scope);
    // War das das letzte waehlbare Feld, ist die Auswahl samt diesem Knopf
    // jetzt verborgen - der Fokus geht auf die neue Zeile statt ins Leere.
    if (button.closest('[hidden]')) container.lastElementChild?.querySelector<HTMLElement>('[data-action="remove-type-field"]')?.focus();
    return;
  }
  if (kind === 'remove-type-field') {
    const row = button.closest<HTMLElement>('[data-type-field-row]');
    const container = row?.closest<HTMLElement>('[data-type-fields-rows]');
    const scope = button.closest<HTMLFormElement>('form');
    if (row && scope) {
      if (!removedOverlayState.has(scope)) removedOverlayState.set(scope, new Map());
      removedOverlayState.get(scope)!.set(String(row.dataset.customFieldId), Boolean(row.querySelector<HTMLInputElement>('[data-show-in-overlay]')?.checked));
    }
    row?.remove();
    if (container && !container.children.length) draw(container, html`<p class="u-meta">${t('schedule.noFieldsAttached')}</p>`, 'beforeend');
    // Das entfernte Feld kehrt in die Auswahl zurueck (#1775).
    syncTypeFieldPicker(scope);
    return;
  }
  // Tastaturbedienbarer Reorder-Pfad neben dem Ziehen ueber makeSortable()
  // (utils/sortable.ts verlangt genau das).
  if (kind === 'move-type-field') {
    const row = button.closest<HTMLElement>('[data-type-field-row]');
    const sibling = button.dataset.direction === 'up' ? row?.previousElementSibling : row?.nextElementSibling;
    if (!row || !sibling) return;
    if (button.dataset.direction === 'up') row.parentElement!.insertBefore(row, sibling);
    else row.parentElement!.insertBefore(sibling, row);
  }
}

export function wireEditorActions(form: HTMLFormElement | null) {
  wireColorPicker(form as HTMLFormElement);
  form?.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (button && button.dataset.action !== 'close-modal') editorAction(button);
  });
}

/** Die eigenen Felder einer Schichtart, wie sie im Dialog gerade stehen. */
export function collectShiftTypeFields(form: HTMLFormElement) {
  const container = form.querySelector<HTMLElement>('[data-type-fields-rows]');
  if (!container) return null;
  return [...container.querySelectorAll<HTMLElement>('[data-type-field-row]')].map((row, index) => ({
    custom_field_id: Number(row.dataset.customFieldId),
    position: index,
    show_in_overlay: row.querySelector<HTMLInputElement>('[data-show-in-overlay]')?.checked ?? false,
  }));
}

/** Collect override entry rows from the override edit dialog. */
export function collectOverrideEntries(form: HTMLFormElement): { entries: ScheduleOverrideEntry[]; error: string | null } {
  const entries: ScheduleOverrideEntry[] = [];
  for (const row of form.querySelectorAll<HTMLElement>('[data-override-entry-row]')) {
    const select = row.querySelector<HTMLSelectElement>('[data-override-shift-type]');
    const startEl = row.querySelector<HTMLInputElement>('[data-override-start]');
    const endEl = row.querySelector<HTMLInputElement>('[data-override-end]');
    const startTime = (startEl?.value || startEl?.getAttribute('value') || '').trim() || null;
    const endTime = (endEl?.value || endEl?.getAttribute('value') || '').trim() || null;
    if ((startTime == null) !== (endTime == null)) {
      return { entries: [], error: t('schedule.overrideTimesPaired') };
    }
    entries.push({
      shift_type_id: Number(select?.value),
      start_time: startTime,
      end_time: endTime,
    });
  }
  return { entries, error: null };
}

/** Die Zyklustage, wie sie im Dialog gerade stehen - eine Zeile je Schicht. */
export function collectPatternDays(form: HTMLFormElement) {
  // Ohne die verborgenen Gruppen: das sind Tage jenseits der getippten
  // Zykluslaenge, die syncPatternDayGroups() nur zurueckhaelt.
  return [...form.querySelectorAll<HTMLElement>('[data-day-group]:not([hidden]) [data-day-row]')].map((row) => {
    const select = row.querySelector('[data-day]') as HTMLSelectElement;
    return { position: Number(select.dataset.day), shift_type_id: select.value ? Number(select.value) : null, field_values: collectFieldValues(row) };
  });
}

/**
 * Stellt den Zyklustage-Editor auf die getippte Zykluslaenge ein: fehlende
 * Tage kommen leer dazu, ueberzaehlige werden VERBORGEN, nicht entfernt. Das
 * laeuft bei jedem Tastendruck im Laengenfeld: wer 7 durch 14 ersetzt, tippt
 * zuerst "1" - entfernte Gruppen kamen danach leer zurueck, und "Speichern"
 * schrieb die leeren Tage ueber die belegten (ebenso 7 -> 5 -> 7). Verborgene
 * Gruppen zaehlt collectPatternDays() nicht mit; waechst die Laenge wieder,
 * stehen sie mit ihren Schichten und Feldwerten wieder da.
 * So speichert EIN Knopf Angaben
 * und Tage zusammen - bis R17 musste man erst die Laenge speichern, um die
 * neuen Tage zu sehen, und die alte Laenge mit belegten Tagen wies der Server
 * ab. Die Zahl bleibt in den Grenzen des Felds (1-366); alles andere laesst
 * den Editor stehen und ueberlaesst die Meldung dem Feld.
 */
export function syncPatternDayGroups(form: HTMLFormElement) {
  const host = form.querySelector<HTMLElement>('[data-pattern-days]');
  const cycleLength = Number(formValue(form, 'cycle_length'));
  if (!host || !Number.isInteger(cycleLength) || cycleLength < 1 || cycleLength > 366) return;
  const groups = [...host.querySelectorAll<HTMLElement>('[data-day-group]')];
  for (const group of groups) group.hidden = Number(group.dataset.dayGroup) >= cycleLength;
  const window_ = { anchor: formValue(form, 'anchor_date'), cycleLength, validFrom: formValue(form, 'valid_from') || null, validUntil: formValue(form, 'valid_until') || null };
  for (let position = groups.length; position < cycleLength; position += 1) {
    draw(host, dayGroupHtml(position, null, true, window_), 'beforeend');
  }
  const hint = form.querySelector('[data-cycle-hint]');
  if (hint) hint.textContent = t('schedule.cycleDaysHint', { count: cycleLength });
}
