/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { dateRangeText, shiftTimeText } from '/utils/date-format.ts';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { addLocalDays } from '/shared/date.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { scheduleMod } from '../state.ts';
import { sameFieldValues } from '../model.ts';
import { readOnly, userName, canWrite } from '../access.ts';
import { editDeleteMenu } from '../form-fields.ts';
import { byPersonThenDate } from './patterns.ts';
import type { ScheduleOverrideEntry } from '../types.ts';

export function normalizedOverrideEntries(row: { shift_type_id?: number | null; entries?: ScheduleOverrideEntry[] }): ScheduleOverrideEntry[] {
  if (Array.isArray(row.entries)) {
    return row.entries.map((entry) => ({
      shift_type_id: Number(entry.shift_type_id),
      start_time: entry.start_time ?? null,
      end_time: entry.end_time ?? null,
    }));
  }
  if (row.shift_type_id != null) {
    return [{ shift_type_id: Number(row.shift_type_id), start_time: null, end_time: null }];
  }
  return [];
}

function sameOverrideEntries(a: ScheduleOverrideEntry[], b: ScheduleOverrideEntry[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((item, index) => {
    const other = b[index];
    return Number(item.shift_type_id) === Number(other.shift_type_id)
      && (item.start_time ?? null) === (other.start_time ?? null)
      && (item.end_time ?? null) === (other.end_time ?? null);
  });
}

export function overrideGroups(overrides = scheduleMod.state.overrides) {
  const sorted = [...overrides].sort(byPersonThenDate());
  const groups = [];
  for (const row of sorted) {
    const last = groups[groups.length - 1];
    const rowEntries = normalizedOverrideEntries(row);
    const sameSeries = last
      && Number(last.user_id) === Number(row.user_id)
      && sameOverrideEntries(last.entries, rowEntries);
    // field_values tragen dieselbe "muss uebereinstimmen, um zu verschmelzen"-
    // Regel wie note schon immer - zwei Tage mit unterschiedlichen Werten sind
    // keine eine Reihe, auch wenn Schichttyp und Notiz zufaellig gleich sind.
    const consecutive = sameSeries && (last.note ?? '') === (row.note ?? '') && sameFieldValues(last.field_values, row.field_values) && addLocalDays(last.to, 1) === row.date_key;
    if (consecutive) {
      last.to = row.date_key;
      last.ids.push(row.id);
    } else {
      groups.push({ user_id: row.user_id, shift_type_id: rowEntries[0]?.shift_type_id ?? null, entries: rowEntries, note: row.note, field_values: row.field_values ?? {}, from: row.date_key, to: row.date_key, ids: [row.id] });
    }
  }
  return groups;
}

// Dieselbe Grammatik wie die Muster- und Schichtarten-Leerzustaende
// (emptyStateHTML) statt eines blossen Absatzes - die drei Tabs derselben
// Seite sollen sich wie ein Modul lesen, nicht wie drei verschiedene.
//
// KOMPAKT (R18, 2026-10-07): in der Planung standen drei volle Leerzustaende
// untereinander (Schichtplaene, Ausnahmen, Zusatzschichten) - dreimal
// dasselbe Zeichen, drei Ueberschriften unter drei Abschnittskoepfen. Der
// volle gehoert dem Hauptabschnitt (emptyPatternState); Ausnahmen und
// Zusatzschichten sind Nebenabschnitte und sagen es in einem Satz, mit ihrem
// Anlege-Weg darunter.
export function emptyOverrideState(): Markup {
  return html`${foreign(emptyStateHTML({
    compact: true,
    description: t('schedule.emptyOverridesDescription'),
    action: readOnly() ? null : { label: t('schedule.createOverride'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'open-create-override' } },
  }))}`;
}

export function overrideRows(): Markup {
  const groups = overrideGroups();
  if (!groups.length) return emptyOverrideState();
  return html`<div class="row-carrier">${groups.map((group) => {
    const entries = group.entries ?? [];
    const firstType = entries.length ? scheduleMod.state.types.find((item) => Number(item.id) === Number(entries[0].shift_type_id)) : undefined;
    const swatchColor = firstType ? firstType.color : 'var(--color-border)';
    const typeLabel = entries.length
      ? entries.map((entry) => {
        const itemType = scheduleMod.state.types.find((candidate) => Number(candidate.id) === Number(entry.shift_type_id));
        const base = itemType ? shiftTypeLabel(itemType) : '';
        const customTime = entry.start_time && entry.end_time ? shiftTimeText({ start_time: entry.start_time, end_time: entry.end_time }) : '';
        return customTime ? `${base} (${customTime})` : base;
      }).filter(Boolean).join(', ')
      : t('schedule.freeDay');
    const when = dateRangeText(group.from, group.to);
    const meta = [when, userName(group.user_id), group.note].filter(Boolean).join(' · ');
    const label = typeLabel;
    const actions = canWrite(group.user_id)
      ? editDeleteMenu({
        key: `override-${group.user_id}-${group.from}`,
        name: `${typeLabel}, ${when}`,
        edit: { action: 'edit-override', attrs: { 'data-from': group.from, 'data-user-id': group.user_id } },
        remove: { action: 'delete-override-range', attrs: { 'data-from': group.from, 'data-to': group.to, 'data-user-id': group.user_id } },
      })
      : nothing;
    const icon = firstType?.icon ? html`<i data-lucide="${firstType.icon}" class="schedule-type-icon" aria-hidden="true"></i>` : nothing;
    return html`<div class="list-row schedule-override"><span class="schedule-swatch" style="--schedule-color:${swatchColor}"></span>${icon}<div class="list-row__main"><span class="list-row__name">${label}</span><span class="list-row__meta">${meta}</span></div>${actions}</div>`;
  })}</div>`;
}

// Additiv zu Muster/Override, nie ein Ersatz - dieselbe Kennzeichnung ueberall,
// wo ein Eintrag mit source==='extra' auftauchen kann (Heute-Liste hier,
// Uebersichts-Kachel in dashboard.js, Kalender-Ueberlagerung in calendar.js),
// damit Bereitschaft neben einer regulaeren Schicht auf den ersten Blick als
// ZUSAETZLICH erkennbar bleibt, nicht wie ein zweiter Haupttermin.
function extraBadge(): Markup {
  return html`<i data-lucide="layers" class="schedule-extra-badge" aria-label="${t('schedule.extraBadgeLabel')}"></i>`;
}

export function emptyExtraShiftsState(): Markup {
  return html`${foreign(emptyStateHTML({
    compact: true,
    description: t('schedule.emptyExtraShiftsDescription'),
    action: readOnly() ? null : { label: t('schedule.addExtraShift'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'open-create-extra' } },
  }))}`;
}

/**
 * Dieselbe Zusammenfassung wie overrideGroups(), plus eine Achse, die
 * Overrides nicht kennen: reminder_offset_minutes. "Aufeinanderfolgend"
 * verlangt weiterhin den naechsten Kalendertag - zwei Zusatzschichten am
 * SELBEN Tag (erlaubt, Extras duerfen sich stapeln) verschmelzen deshalb nie,
 * das bleiben zwei Gruppen mit identischem Datum statt einer falsch
 * zusammengefassten.
 */
// Parameter mit state-Default wie overrideGroups(): so laesst sich das
// Verschmelzen behavioral testen, ohne state von aussen zu beschreiben.
export function extraGroups(extras = scheduleMod.state.extras) {
  const sorted = [...extras].sort(byPersonThenDate());
  const groups = [];
  for (const row of sorted) {
    const last = groups[groups.length - 1];
    const sameSeries = last
      && Number(last.user_id) === Number(row.user_id)
      && Number(last.shift_type_id) === Number(row.shift_type_id)
      && (last.note ?? '') === (row.note ?? '')
      && (last.reminder_offset_minutes ?? null) === (row.reminder_offset_minutes ?? null)
      && sameFieldValues(last.field_values, row.field_values);
    const consecutive = sameSeries && addLocalDays(last.to, 1) === row.date_key;
    if (consecutive) {
      last.to = row.date_key;
      last.ids.push(row.id);
    } else {
      groups.push({ user_id: row.user_id, shift_type_id: row.shift_type_id, note: row.note, reminder_offset_minutes: row.reminder_offset_minutes, field_values: row.field_values ?? {}, from: row.date_key, to: row.date_key, ids: [row.id] });
    }
  }
  return groups;
}

export function extraRows(): Markup {
  const groups = extraGroups();
  if (!groups.length) return emptyExtraShiftsState();
  return html`<div class="row-carrier">${groups.map((group) => {
    const type = scheduleMod.state.types.find((item) => Number(item.id) === Number(group.shift_type_id));
    const swatchColor = type ? type.color : 'var(--color-border)';
    // Wie die Ausnahme: die Schicht ist der Titel, Datum und Person die Meta.
    const when = dateRangeText(group.from, group.to);
    const typeLabel = type ? (shiftTypeLabel(type)) : t('schedule.extraBadgeLabel');
    const meta = [when, userName(group.user_id), group.note].filter(Boolean).join(' · ');
    const label = typeLabel;
    const icon = type?.icon ? html`<i data-lucide="${type.icon}" class="schedule-type-icon" aria-hidden="true"></i>` : nothing;
    const actions = canWrite(group.user_id)
      ? editDeleteMenu({
        key: `extra-${group.ids.join('-')}`,
        name: `${typeLabel}, ${when}`,
        edit: { action: 'edit-extra-range', attrs: { 'data-ids': group.ids.join(',') } },
        remove: { action: 'delete-extra-range', attrs: { 'data-ids': group.ids.join(','), 'data-user-id': group.user_id, 'data-from': group.from, 'data-to': group.to } },
      })
      : nothing;
    return html`<div class="list-row schedule-override"><span class="schedule-swatch" style="--schedule-color:${swatchColor}"></span>${icon}${extraBadge()}<div class="list-row__main"><span class="list-row__name">${label}</span><span class="list-row__meta">${meta}</span></div>${actions}</div>`;
  })}</div>`;
}
