/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { openModal } from '/components/modal/index.ts';
import { scheduleMod } from './state.ts';
import { scheduleEntryMatchKey, clockLabel } from './model.ts';
import { canWrite, userName } from './access.ts';
import { normalizedOverrideEntries } from './views/occurrences.ts';
import { openOverrideEditModal } from './dialogs/occurrence-edit.ts';
import type { ScheduleEntry, ScheduleOverrideEntry } from './types.ts';

// Sucht in BEIDEN moeglichen Quellen (Heute-Karte und Uebersicht-Tab laden
// unabhaengig voneinander) - der Schluessel ist global eindeutig (Datum +
// Person + Herkunft + Herkunfts-Id), welche Liste ihn traegt, ist fuer die
// Suche selbst gleichgueltig.
export function findScheduleEntry(key: string): ScheduleEntry | undefined {
  return [...scheduleMod.state.entries, ...scheduleMod.overview.entries].find((entry) => scheduleEntryMatchKey(entry) === key);
}

function prefillEntriesForDay(userId: number, dateKey: string): { entries: ScheduleOverrideEntry[]; note: string; field_values: Record<string, string> } {
  const existing = scheduleMod.state.overrides.find((ov) => Number(ov.user_id) === Number(userId) && ov.date_key === dateKey);
  if (existing) {
    return {
      entries: normalizedOverrideEntries(existing),
      note: existing.note ?? '',
      field_values: existing.field_values ?? {},
    };
  }
  const seen = new Set<string>();
  const entries: ScheduleOverrideEntry[] = [];
  // An override has one set of custom fields, for its first entry's type.
  let fieldValues: Record<string, string> = {};
  for (const item of [...scheduleMod.state.entries, ...scheduleMod.overview.entries]) {
    if (Number(item.user_id) !== Number(userId) || item.date_key !== dateKey) continue;
    if (item.source === 'extra' || !item.shift_type || item.is_free) continue;
    const key = scheduleEntryMatchKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!entries.length) fieldValues = item.field_values ?? {};
    entries.push({ shift_type_id: Number(item.shift_type.id), start_time: null, end_time: null });
  }
  return { entries, note: '', field_values: fieldValues };
}

function scheduleEntryOriginLabel(entry: ScheduleEntry): string {
  if (entry.source === 'pattern') {
    const pattern = scheduleMod.state.patterns.find((item) => Number(item.id) === Number(entry.pattern_id));
    return pattern ? `${t('schedule.pattern')} · ${pattern.name}` : t('schedule.pattern');
  }
  if (entry.source === 'override') return t('schedule.override');
  return t('schedule.extraBadgeLabel');
}

/**
 * S-17: read-only Detailinhalt fuer EIN aufgeloestes Vorkommen - kein neues
 * Popover-System (DESIGN.md untersagt eine weitere Kontextmenue-/Popover-
 * Implementierung), dasselbe kleine Modal wie ueberall sonst im Modul.
 * Feldwerte OHNE die show_in_overlay-Einschraenkung von overlayMeta(): die
 * Detailansicht ist ein bewusster Klick, keine beilaeufige Kachel, jedes
 * gepflegte Feld darf hier stehen.
 */
function renderScheduleEntryDetailContent(entry: ScheduleEntry): Markup {
  const type = entry.shift_type;
  const swatchColor = type ? type.color : 'var(--color-border)';
  const icon = type?.icon ? html`<i data-lucide="${type.icon}" class="schedule-type-icon" aria-hidden="true"></i>` : nothing;
  const label = type ? shiftTypeLabel(type) : t('schedule.freeDay');
  const time = type ? clockLabel(type) : '';
  const fieldRows = (type?.fields ?? [])
    .filter((field) => entry.field_values?.[field.id])
    .map((field) => html`<div class="schedule-entry-detail__row"><dt>${field.name}</dt><dd>${entry.field_values![field.id]}</dd></div>`);
  const footer = canWrite(entry.user_id)
    ? html`<div class="modal-panel__footer modal-panel__footer--plain"><button type="button" class="btn btn--secondary" data-action="close-modal">${t('common.close')}</button><button type="button" class="btn btn--primary" data-action="adjust-day">${t('schedule.adjustDay')}</button></div>`
    : nothing;
  return html`<div class="schedule-entry-detail"><div class="schedule-entry-detail__head"><span class="schedule-swatch" style="--schedule-color:${swatchColor}"></span>${icon}<span class="u-card-title u-compact">${label}</span>${time ? html`<small>${time}</small>` : nothing}</div><dl class="schedule-entry-detail__rows"><div class="schedule-entry-detail__row"><dt>${t('schedule.owner')}</dt><dd>${userName(entry.user_id)}</dd></div>${entry.note ? html`<div class="schedule-entry-detail__row"><dt>${t('schedule.note')}</dt><dd>${entry.note}</dd></div>` : nothing}${fieldRows}<div class="schedule-entry-detail__row"><dt>${t('schedule.origin')}</dt><dd>${scheduleEntryOriginLabel(entry)}</dd></div></dl>${footer}</div>`;
}

export function openScheduleEntryDetailModal(entry: ScheduleEntry): void {
  // dirtyGuard:false - reine Leseansicht ohne Formularfelder, es gibt nichts
  // zu verwerfen.
  openModal({
    title: t('schedule.entryDetailTitle'),
    size: 'sm',
    mount: (body: HTMLElement) => draw(body, renderScheduleEntryDetailContent(entry)),
    dirtyGuard: false,
    onSave: (modal) => {
      modal.querySelector('[data-action="adjust-day"]')?.addEventListener('click', () => {
        const prefill = prefillEntriesForDay(entry.user_id, entry.date_key);
        openOverrideEditModal({
          user_id: entry.user_id,
          shift_type_id: prefill.entries[0]?.shift_type_id ?? null,
          entries: prefill.entries,
          note: prefill.note,
          field_values: prefill.field_values,
          from: entry.date_key,
          to: entry.date_key,
        });
      });
    },
  });
}
