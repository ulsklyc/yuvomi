/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { openModal } from '/components/modal.js';
import { scheduleMod } from './state.ts';
import { scheduleEntryMatchKey, clockLabel } from './model.ts';
import { userName } from './access.ts';
import type { ScheduleEntry } from './types.ts';

// Sucht in BEIDEN moeglichen Quellen (Heute-Karte und Uebersicht-Tab laden
// unabhaengig voneinander) - der Schluessel ist global eindeutig (Datum +
// Person + Herkunft + Herkunfts-Id), welche Liste ihn traegt, ist fuer die
// Suche selbst gleichgueltig.
export function findScheduleEntry(key: string): ScheduleEntry | undefined {
  return [...scheduleMod.state.entries, ...scheduleMod.overview.entries].find((entry) => scheduleEntryMatchKey(entry) === key);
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
function renderScheduleEntryDetailContent(entry: ScheduleEntry): string {
  const type = entry.shift_type;
  const swatchColor = type ? type.color : 'var(--color-border)';
  const icon = type?.icon ? '<i data-lucide="' + esc(type.icon) + '" class="schedule-type-icon" aria-hidden="true"></i>' : '';
  const label = type ? esc(shiftTypeLabel(type)) : esc(t('schedule.freeDay'));
  const time = type ? esc(clockLabel(type)) : '';
  const fieldRows = (type?.fields ?? [])
    .filter((field) => entry.field_values?.[field.id])
    .map((field) => '<div class="schedule-entry-detail__row"><dt>' + esc(field.name) + '</dt><dd>' + esc(entry.field_values![field.id]) + '</dd></div>')
    .join('');
  return '<div class="schedule-entry-detail">'
    + '<div class="schedule-entry-detail__head"><span class="schedule-swatch" style="--schedule-color:' + esc(swatchColor) + '"></span>' + icon + '<span class="u-card-title u-compact">' + label + '</span>' + (time ? '<small>' + time + '</small>' : '') + '</div>'
    + '<dl class="schedule-entry-detail__rows">'
    + '<div class="schedule-entry-detail__row"><dt>' + esc(t('schedule.owner')) + '</dt><dd>' + esc(userName(entry.user_id)) + '</dd></div>'
    + (entry.note ? '<div class="schedule-entry-detail__row"><dt>' + esc(t('schedule.note')) + '</dt><dd>' + esc(entry.note) + '</dd></div>' : '')
    + fieldRows
    + '<div class="schedule-entry-detail__row"><dt>' + esc(t('schedule.origin')) + '</dt><dd>' + esc(scheduleEntryOriginLabel(entry)) + '</dd></div>'
    + '</dl></div>';
}

export function openScheduleEntryDetailModal(entry: ScheduleEntry): void {
  // dirtyGuard:false - reine Leseansicht ohne Formularfelder, es gibt nichts
  // zu verwerfen.
  openModal({ title: t('schedule.entryDetailTitle'), size: 'sm', content: renderScheduleEntryDetailContent(entry), dirtyGuard: false });
}
