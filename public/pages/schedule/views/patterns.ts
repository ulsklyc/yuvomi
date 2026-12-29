/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { foreign, fieldDefault } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { todayKey } from '/shared/date.ts';
import { memberRanks, memberRankOf } from '/utils/member-order.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { rowActionHtml } from '/utils/row-action.ts';
import { scheduleMod } from '../state.ts';
import { cycleDayHeaderLabel, resolveWinningPatternId } from '../model.ts';
import { canWrite, userName, readOnly } from '../access.ts';
import { formValue } from '../form-values.ts';
import { formField, typeOptions, editDeleteMenu } from '../form-fields.ts';
import type { SchedulePattern, SchedulePerson } from '../types.ts';

type PatternClass = { shiftTypeId: number | string | null; fieldValues: Record<string, string> };
type CycleWindow = { anchor: string; cycleLength: number; validFrom: string | null | undefined; validUntil: string | null | undefined };

// EIN <select> je Zyklustag reichte, solange ein Tag hoechstens eine Klasse
// trug. Fuer einen Stundenplan (mehrere Klassen zu verschiedenen Zeiten am
// selben Tag) traegt jede Position jetzt eine variable Anzahl Zeilen (0..N),
// mit "+"/"x" zum lokalen Hinzufuegen/Entfernen - erst der Save-Klick schreibt
// etwas. save-days' Handler bleibt unveraendert: er sammelt ohnehin JEDES
// [data-day]-Element, unabhaengig davon, wie viele dieselbe Position tragen.
// Der Feld-Unterblock einer Zeile, sourced aus dem Schichttyp des GERADE
// gewaehlten Werts - dieselbe Funktion baut ihn beim ersten Rendern UND beim
// Nachziehen nach einem Schichttyp-Wechsel (siehe der 'change'-Zweig in
// renderShell() weiter unten), damit beide Wege garantiert dasselbe Markup
// erzeugen.
// `writable=false` disabled JEDES Eingabefeld eines Zyklustags mit, nicht nur
// den Entfernen-Knopf: ein fremdes Muster (patternCard()'s `writable`) rendert
// diese Zeile rein lesend, und ein aktives <select>/<input> ohne Speicherpfad
// (save-days schreibt ohnehin nur nach einem Klick auf den - hier fehlenden -
// Speichern-Knopf) waere eine Eingabe, die niemals ankommt.
export function dayRowFieldsHtml(shiftTypeId: number | string | null, fieldValues: Record<string, string> = {}, writable: boolean = true): Markup {
  const type = scheduleMod.state.types.find((t) => Number(t.id) === Number(shiftTypeId));
  if (!type?.fields!.length) return nothing;
  return html`<div class="schedule-day-row-fields" data-day-row-fields>${type.fields!.map((field) =>
    formField(field.name, (id) => html`<input id="${id}" class="form-input" data-field-value="${field.id}" maxlength="500" ${fieldDefault(fieldValues[field.id] ?? '')} ?disabled=${!writable}>`)
  )}</div>`;
}

export function dayRowHtml(position: number, shiftTypeId: number | string | null, writable: boolean, fieldValues: Record<string, string> = {}): Markup {
  const remove = writable ? html`${foreign(rowActionHtml({ icon: 'x', action: 'remove-pattern-day-row', label: t('schedule.removeCycleDayShift', { day: position + 1 }) }))}` : nothing;
  return html`<div class="schedule-day-row" data-day-row><div class="schedule-day-row__main"><select class="form-input" data-day="${position}" aria-labelledby="schedule-day-label-${position}" ?disabled=${!writable}>${typeOptions(shiftTypeId)}</select>${remove}</div>${dayRowFieldsHtml(shiftTypeId, fieldValues, writable)}</div>`;
}

/** Die Zeilen eines Zyklustags aus den gespeicherten Tagen, je Position. */
function patternDaysByPosition(pattern: SchedulePattern): Map<number, PatternClass[]> {
  const assigned = new Map<number, PatternClass[]>();
  for (const day of pattern.days ?? []) {
    const position = Number(day.position);
    if (!assigned.has(position)) assigned.set(position, []);
    assigned.get(position)!.push({ shiftTypeId: day.shift_type_id, fieldValues: day.field_values ?? {} });
  }
  return assigned;
}

/* EIN Zyklustag im Editor: Kopfzeile, seine Zeilen, "Hinzufuegen".
 * S-04: die Kopfzeile nennt das naechste tatsaechliche Datum dieser Position
 * ("1 · Do 10.09."), nicht nur eine nackte Nummer - `data-day-group-label` ist
 * der Anker, an dem updateCycleDayHeadersFor() den Text austauscht, sobald
 * Start oder Zykluslaenge sich aendern, ohne die Zeilen neu zu bauen. */
export function dayGroupHtml(position: number, classes: PatternClass[] | null | undefined, writable: boolean, { anchor, cycleLength, validFrom, validUntil }: CycleWindow): Markup {
  const rows = (classes ?? [{ shiftTypeId: null, fieldValues: {} }]).map((day) => dayRowHtml(position, day.shiftTypeId, writable, day.fieldValues));
  // ONE ROW, ONE PLUS (#1773): a full "Add" under every day stood there seven times
  // over and weighed more than the shifts. The day in its name tells them apart.
  const add = writable ? foreign(rowActionHtml({ icon: 'plus', action: 'add-pattern-day-row', label: t('schedule.addCycleDayShift', { day: position + 1 }), attrs: { 'data-position': position } })) : nothing;
  const label = cycleDayHeaderLabel(anchor, cycleLength, validFrom, validUntil, position + 1);
  return html`<div class="form-field schedule-day-group" data-day-group="${position}"><div class="schedule-day-group__head"><span class="form-label" id="schedule-day-label-${position}" data-day-group-label>${label}</span>${add}</div><div class="schedule-day-rows">${rows}</div></div>`;
}

export function patternDaysEditorHtml(pattern: SchedulePattern, writable: boolean): Markup {
  const assigned = patternDaysByPosition(pattern);
  const window_ = { anchor: pattern.anchor_date, cycleLength: pattern.cycle_length, validFrom: pattern.valid_from, validUntil: pattern.valid_until };
  const days = Array.from({ length: pattern.cycle_length }, (_, position) => dayGroupHtml(position, assigned.get(position), writable, window_));
  return html`<h3 class="u-card-title">${t('schedule.cycleDays')}</h3><p class="u-meta schedule-cycle-hint" data-cycle-hint>${t('schedule.cycleDaysHint', { count: pattern.cycle_length })}</p><div class="schedule-days" data-pattern-days>${days}</div>`;
}

/* EINE ZEILE JE SCHICHTPLAN, BEARBEITEN IM DIALOG (Entscheidung R17, E1). Bis
 * R17 ein Akkordeon mit Angaben-Formular UND Zyklustage-Editor, je mit eigenem
 * "Speichern"; sieben Zyklustage waren mobil 964px Karte. Jetzt dieselbe Zeile
 * wie Ausnahmen und Zusatzschichten. Ein fremder Plan bleibt lesbar: "Details
 * anzeigen" oeffnet denselben Dialog ohne Schreibweg. */
export function patternRow(pattern: SchedulePattern): Markup {
  const writable = canWrite(pattern.user_id);
  // S-05: nur sichtbar, wenn dieser Plan HEUTE tatsaechlich gegen einen anderen
  // aktiven Plan derselben Person konkurriert (resolveWinningPatternId()
  // liefert sonst null) - ein einzelner aktiver Plan traegt kein Abzeichen.
  const winningId = resolveWinningPatternId(scheduleMod.state.patterns, pattern.user_id, todayKey());
  const winsBadge = winningId != null && Number(winningId) === Number(pattern.id)
    ? html`<span class="schedule-wins-badge">${t('schedule.patternWinsBadge')}</span>`
    : nothing;
  const meta = userName(pattern.user_id);
  const actions = writable
    ? editDeleteMenu({ key: `pattern-${pattern.id}`, name: pattern.name, edit: { action: 'edit-pattern', id: pattern.id }, remove: { action: 'delete-pattern', id: pattern.id } })
    : html`<span class="row-actions schedule-row-actions">${foreign(rowActionHtml({ icon: 'eye', action: 'edit-pattern', label: t('common.showDetails') + ': ' + pattern.name, attrs: { 'data-id': pattern.id } }))}</span>`;
  return html`<div class="list-row schedule-pattern-row" data-pattern-row="${pattern.id}"><div class="list-row__main"><span class="list-row__name">${pattern.name}${winsBadge}</span><span class="list-row__meta">${meta}</span></div>${actions}</div>`;
}

/**
 * Vergleich fuer Zeilen, die an einer Person haengen: Haushaltsreihenfolge
 * (#1644), bei Gleichstand die user_id. `state.users` ist das Kontenverzeichnis
 * und traegt die Position; wer dort fehlt, steht am Ende. Die user_id bleibt
 * als letzter Schluessel, damit die Zeilen EINER Person zusammenstehen - das
 * Verschmelzen aufeinanderfolgender Tage darunter verlaesst sich darauf.
 */
export function byPersonThenDate(people: SchedulePerson[] = scheduleMod.state.users): (a: { user_id: number | string; date_key: string }, b: { user_id: number | string; date_key: string }) => number {
  const ranks = memberRanks(people);
  return (a, b) => memberRankOf(ranks, a.user_id) - memberRankOf(ranks, b.user_id)
    || Number(a.user_id) - Number(b.user_id) || a.date_key.localeCompare(b.date_key);
}

/**
 * Die Muster in der Haushaltsreihenfolge ihrer Personen (#1644). Der Server
 * liefert sie nach user_id und darin das juengste zuerst; `sort` ist stabil,
 * die Folge je Person bleibt also, wie sie kam.
 */
export function patternsInMemberOrder(patterns: SchedulePattern[] = scheduleMod.state.patterns, people: SchedulePerson[] = scheduleMod.state.users): SchedulePattern[] {
  const ranks = memberRanks(people);
  return [...patterns].sort((a, b) => memberRankOf(ranks, a.user_id) - memberRankOf(ranks, b.user_id)
    || Number(a.user_id) - Number(b.user_id));
}

// S-07: ohne einen einzigen Schichttyp fuehrt "Schichtplan hinzufuegen" in
// dasselbe Anlege-Formular, dessen Muster-Modus dann nichts zum Waehlen hat
// (typeOptions() liefert nur "Freier Tag") - derselbe Hinweistext wie im
// Anlege-Formular (schedule.noShiftTypesHint, S-02/S-07), hier an die
// Beschreibung angehaengt statt eines zweiten, aehnlich klingenden Schluessels.
export function emptyPatternState(): Markup {
  const description = scheduleMod.state.types.length
    ? t('schedule.emptyPatternsDescription')
    : `${t('schedule.emptyPatternsDescription')} ${t('schedule.noShiftTypesHint')}`;
  return html`${foreign(emptyStateHTML({
    icon: 'calendar-clock',
    title: t('schedule.emptyPatternsTitle'),
    description,
    action: readOnly() ? null : { label: t('schedule.addPattern'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'open-create', 'data-view': 'patterns' } },
  }))}`;
}

/**
 * S-04: Start-/Zykluslaengen-Feld einer Musterkarte hat sich geaendert - die
 * Kopfzeilen ihrer bereits gerenderten Zyklustage neu beschriften, rein aus
 * den LIVE-Formularwerten (noch ungespeichert), ohne die Zeilen selbst
 * anzufassen. Kein Server-Roundtrip, reine Datumsrechnung (cycleDayHeaderLabel()).
 */
export function updateCycleDayHeadersFor(target: (Element & { name?: string }) | null | undefined): void {
  const name = target?.name || target?.getAttribute?.('name');
  if (name !== 'anchor_date' && name !== 'cycle_length' && name !== 'valid_from' && name !== 'valid_until') return;
  const form = target!.closest<HTMLFormElement>('[data-form="pattern-update"]');
  if (!form) return;
  const anchor = formValue(form, 'anchor_date');
  const cycleLength = Number(formValue(form, 'cycle_length'));
  const validFrom = formValue(form, 'valid_from') || null;
  const validUntil = formValue(form, 'valid_until') || null;
  if (!anchor || !cycleLength) return;
  form.querySelectorAll('[data-day-group]').forEach((group) => {
    const position = Number((group as HTMLElement).dataset.dayGroup) + 1;
    const label = group.querySelector('[data-day-group-label]');
    if (label) label.textContent = cycleDayHeaderLabel(anchor, cycleLength, validFrom, validUntil, position);
  });
}
