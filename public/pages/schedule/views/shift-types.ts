/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { rowActionHtml } from '/utils/row-action.js';
import { scheduleMod } from '../state.ts';
import { clockLabel } from '../model.ts';
import { canEditType, readOnly, userName } from '../access.ts';
import { option } from '../form-values.ts';
import { visibleQuickstartTemplates } from '../presets.ts';
import { editDeleteMenu } from '../form-fields.ts';
import type { ShiftType, ShiftTypeField, CustomField } from '../types.ts';

/**
 * SCHICHTARTEN NACH TAGESZEIT, GANZTAEGIGES FUER SICH (R20, Re-Critique
 * 2026-10-17 a3 P3). Die Liste kam lexikalisch vom Server: "24 · 24-Stunden",
 * "E · Fruehschicht", "S · Krank", "N · Nachtschicht", "LAB · Praktikum" -
 * Urlaub zwischen Vorlesung und Tagschicht. Jetzt zwei Gruppen: mit Uhrzeit,
 * nach Beginn sortiert (dann Name), und ganztaegig (Urlaub, Krank) nach Name.
 * Pure, damit test:schedule die Ordnung ohne DOM prueft.
 */
export function shiftTypeGroups(types: ShiftType[] = scheduleMod.state.types) {
  const byName = (a: ShiftType, b: ShiftType) => String(a.name ?? '').localeCompare(String(b.name ?? ''));
  const timed = types.filter((type) => type.start_time && type.end_time)
    .sort((a, b) => a.start_time!.localeCompare(b.start_time!) || byName(a, b));
  const allDay = types.filter((type) => !(type.start_time && type.end_time)).sort(byName);
  return [
    { key: 'timed', label: t('schedule.typesWithTime'), types: timed },
    { key: 'allDay', label: t('schedule.allDay'), types: allDay },
  ].filter((group) => group.types.length);
}

export function shiftTypeListHtml(types: ShiftType[] = scheduleMod.state.types): Markup {
  const groups = shiftTypeGroups(types);
  // Eine Gruppe allein braucht keinen Titel - die Liste heisst schon "Schichtarten".
  if (groups.length === 1) return html`<div class="row-carrier">${groups[0].types.map(shiftTypeRow)}</div>`;
  return html`${groups.map((group) => html`<div class="schedule-type-group" data-type-group="${group.key}"><h3 class="schedule-type-group__title">${group.label}</h3><div class="row-carrier">${group.types.map(shiftTypeRow)}</div></div>`)}`;
}

export function shiftTypeRow(type: ShiftType): Markup {
  const editable = canEditType(type);
  const icon = type.icon ? html`<i data-lucide="${type.icon}" class="schedule-type-icon" aria-hidden="true"></i>` : nothing;
  const name = shiftTypeLabel(type);
  const owner = editable || readOnly() ? '' : (type?.created_by == null
    ? t('schedule.typeOrphaned')
    : t('schedule.typeOwnedBy', { user: userName(type.created_by) }));
  const meta = [clockLabel(type), owner].filter(Boolean).join(' · ');
  const actions = editable
    ? editDeleteMenu({ key: `type-${type.id}`, name, edit: { action: 'edit-shift-type', id: type.id }, remove: { action: 'delete-shift', id: type.id } })
    : nothing;
  return html`<div class="list-row schedule-type-row" data-shift-type="${type.id}"><span class="schedule-swatch" style="--schedule-color:${type.color}"></span>${icon}<div class="list-row__main"><span class="list-row__name">${name}</span><span class="list-row__meta">${meta}</span></div>${actions}</div>`;
}

export function shiftTypeFieldRow(field: ShiftTypeField): Markup {
  return html`<div class="schedule-type-field-row" data-type-field-row data-custom-field-id="${field.id}"><button type="button" class="schedule-type-field-row__handle" aria-hidden="true" tabindex="-1"><i data-lucide="grip-vertical" aria-hidden="true"></i></button><span class="schedule-type-field-row__name">${field.name}</span><label class="toggle schedule-type-field-row__overlay"><input type="checkbox" role="switch" data-show-in-overlay ?checked=${Boolean(field.show_in_overlay)}><span class="toggle__track" aria-hidden="true"></span>${t('schedule.showInOverlay')}</label><button type="button" class="btn btn--secondary btn--icon" data-action="move-type-field" data-direction="up" aria-label="${t('schedule.moveUp')}"><i data-lucide="chevron-up" aria-hidden="true"></i></button><button type="button" class="btn btn--secondary btn--icon" data-action="move-type-field" data-direction="down" aria-label="${t('schedule.moveDown')}"><i data-lucide="chevron-down" aria-hidden="true"></i></button>${foreign(rowActionHtml({ icon: 'x', action: 'remove-type-field', label: t('common.removeNamed', { name: field.name }) }))}</div>`;
}

// Der Abschnitt "Eigene Felder" im Bearbeiten-Dialog einer Schichtart: rein
// lokale Aenderungen (hinzufuegen/entfernen/umsortieren/Overlay-Haken), die
// das EINE "Speichern" des Dialogs mitschreibt (saveShiftTypeEdit()). Bis R17
// trug der Abschnitt einen zweiten Speichern-Knopf neben dem der Angaben.
/** Pure: die Felder des Haushalts, die an dieser Schichtart (noch) nicht haengen. */
export function availableTypeFields(customFields: CustomField[], attachedIds: Iterable<number | string | undefined>): CustomField[] {
  const taken = new Set([...attachedIds].map(Number));
  return customFields.filter((field) => !taken.has(Number(field.id)));
}

export function shiftTypeFieldsEditor(type: ShiftType): Markup {
  const available = availableTypeFields(scheduleMod.state.customFields, type.fields!.map((field) => field.id));
  const rows = type.fields!.map(shiftTypeFieldRow);
  // DIE AUSWAHL STEHT IMMER IM MARKUP (#1775), ohne waehlbares Feld nur
  // `hidden`. Vorher fehlte sie ganz, wenn alle Felder angehaengt waren - ein
  // versehentlich entferntes Feld liess sich im selben Dialog nicht wieder
  // anhaengen, weil es nichts gab, wohin es haette zurueckkehren koennen.
  // syncTypeFieldPicker() fuehrt sie nach jedem Anhaengen und Entfernen nach.
  // Kein sichtbares Label an der Auswahl: die Abschnittsueberschrift steht
  // direkt darueber. Ohne Namen sagt ein Screenreader nur "Kombinationsfeld"
  // und den Namen des ersten Feldes als Wert (#1782).
  const picker = html`<div class="schedule-type-field-add" data-field-add ?hidden=${!available.length}><select class="form-input" data-field-picker="${type.id}" aria-label="${t('schedule.fieldPickerLabel')}">${available.map((field) => option(field.id, field.name))}</select><button type="button" class="btn btn--secondary" data-action="add-type-field" data-id="${type.id}">${t('common.add')}</button></div>`;
  const body = html`<div class="schedule-type-fields-rows" data-type-fields-rows="${type.id}">${rows.length ? rows : html`<p class="u-meta">${t('schedule.noFieldsAttached')}</p>`}</div>${picker}`;
  return advancedSectionMarkup(body, { label: t('schedule.attachedFields'), open: type.fields!.length > 0 });
}

/* WAS "ENTFERNEN" MITNAHM, BRINGT "HINZUFUEGEN" ZURUECK (#1775, Review). Die
 * Zeile traegt den Haken "Im Overlay zeigen"; wer ein Feld versehentlich
 * entfernte und wieder anhaengte, bekam es ohne den Haken zurueck, und
 * Speichern schrieb das fest - das Feld verschwand still aus Plan, Kalender
 * und ICS. Gemerkt wird je Formular, also je geoeffnetem Dialog. */
export const removedOverlayState = new WeakMap();

/**
 * Zieht die Feld-Auswahl im Schichtart-Dialog auf den Stand der Zeilen nach:
 * waehlbar ist jedes Feld des Haushalts, das gerade KEINE Zeile hat, in der
 * Reihenfolge der Feldliste. Eine Quelle fuer beide Richtungen - ein
 * angehaengtes Feld verlaesst die Auswahl, ein entferntes kehrt zurueck
 * (#1775: vorher loeschte "Entfernen" nur die Zeile). Ohne waehlbares Feld
 * ist die Auswahl `hidden`.
 */
export function syncTypeFieldPicker(scope: Element | null | undefined): void {
  const picker = scope?.querySelector('[data-field-picker]') as HTMLSelectElement | null | undefined;
  if (!picker) return;
  const attached = [...scope!.querySelectorAll('[data-type-field-row]')].map((row) => (row as HTMLElement).dataset.customFieldId);
  const available = availableTypeFields(scheduleMod.state.customFields, attached);
  const keep = String(picker.value ?? '');
  draw(picker, html`${available.map((field) => option(field.id, field.name, String(field.id) === keep))}`);
  picker.closest('[data-field-add]')?.toggleAttribute('hidden', available.length === 0);
}

// Ein Feld gehoert dem Haushalt, nicht einer Person - definiert einmal, an
// beliebig viele Schichttypen anheftbar (Phase 2), damit "Raum" nicht pro
// Schichttyp neu getippt werden muss. Anlegen darf jeder, aendern/loeschen
// nur wer es angelegt hat oder ein Admin - derselbe Massstab wie bei
// Schichttypen (canEditType() liest ohnehin nur created_by/canManageOthers,
// unabhaengig von der Tabelle).
function customFieldRow(field: CustomField): Markup {
  const editable = canEditType(field);
  const actions = editable
    ? editDeleteMenu({ key: `field-${field.id}`, name: field.name, edit: { action: 'edit-custom-field', id: field.id }, remove: { action: 'delete-custom-field', id: field.id } })
    : nothing;
  return html`<div class="list-row schedule-custom-field-row"><div class="list-row__main"><span class="list-row__name">${field.name}</span></div>${actions}</div>`;
}

// EIN VOLLER LEERZUSTAND JE SEITE (R18, 2026-10-07). "Eigene Felder" ist ein
// Nebenabschnitt unter den Schichtarten: sein Kopf nennt den Kontext, also
// traegt er die kompakte Form (ein Satz, der Anlege-Weg darunter) - nicht ein
// zweites Zeichen mit zweiter Ueberschrift unter der Liste.
export function emptyCustomFieldsState(): Markup {
  return html`${foreign(emptyStateHTML({
    compact: true,
    description: t('schedule.emptyCustomFieldsDescription'),
    actions: readOnly() ? [] : [{ label: t('schedule.createCustomField'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'open-create-custom-field' } }],
  }))}`;
}

// Eigene Felder haengen an Schichtarten - ohne eine gibt es nichts, woran ein
// Feld stuende, und der Abschnitt war nur ein zweiter Leerzustand mit eigenem
// Anlege-Knopf unter dem ersten (A2 P2).
export function customFieldsSection(): Markup {
  if (!scheduleMod.state.types.length) return nothing;
  const hasFields = Boolean(scheduleMod.state.customFields.length);
  return html`<section class="schedule-library schedule-library--custom-fields"><div class="schedule-library__head"><h2 class="u-section-title">${t('schedule.customFields')}</h2>${hasFields && !readOnly() ? html`<button type="button" class="btn btn--secondary" data-action="open-create-custom-field"><i data-lucide="plus" aria-hidden="true"></i>${t('schedule.createCustomField')}</button>` : nothing}</div>${hasFields ? html`<div class="row-carrier">${scheduleMod.state.customFields.map(customFieldRow)}</div>` : emptyCustomFieldsState()}</section>`;
}

// Eine leere Typenliste zwingt sonst dazu, jeden Preset einzeln ueber das
// Anlegen-Formular durchzuklicken, obwohl der Waehler dort (shiftPresetOptions)
// sie schon alle kennt - der Reibungspunkt war die Wiederholung, nicht das
// Fehlen der Presets selbst. Drei Vorlagen statt einer, weil dieselbe
// Bequemlichkeit fuer Schule/Uni genauso gilt wie fuer Arbeit. „Manuell
// anlegen" bleibt letzte Wahl (Grammatik-Praezedenz), fuer wer lieber sofort
// einen eigenen Typ benennt.
export function emptyShiftTypesState(): Markup {
  return html`${foreign(emptyStateHTML({
    icon: 'calendar-clock',
    title: t('schedule.emptyShiftTypesTitle'),
    description: t('schedule.emptyShiftTypesDescription'),
    // DER FAB IST DER EINE ANLEGE-WEG (Critique 2026-10-16, D5): „+ Schichtart"
    // steht auf diesem Reiter immer da. Hier stand er ein zweites Mal als
    // vierte gleichrangige Pille neben den drei Vorlagen; die Vorlagen bleiben
    // als kleine Sekundaerknoepfe - ein Angebot neben dem Weg, kein zweiter.
    actions: readOnly() ? [] : visibleQuickstartTemplates().map(([key, labelKey]) => ({
      label: t(labelKey), icon: 'sparkles', tone: 'secondary', className: 'btn--sm',
      attrs: { 'data-action': 'quick-start-shifts', 'data-template': key },
    })),
  }))}`;
}
