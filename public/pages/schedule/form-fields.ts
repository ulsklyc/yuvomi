/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { t } from '/i18n.js';
import { esc, REQUIRED_MARK } from '/utils/html.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { shiftTypeLabel } from '/utils/shift-label.js';
import { todayKey } from '/shared/date.js';
import { advancedSection } from '/components/modal.js';
import { rowMenuHtml } from '/utils/row-action.js';
import { formSwitchRowHtml } from '/settings/components.js';
import { colorPickerHtml } from '/utils/color-picker.js';
import { reminderOffsetOptions } from '/utils/schedule-reminder-offset.js';
import { scheduleMod } from './state.ts';
import { option } from './form-values.ts';
import { SHIFT_COLOR_FALLBACK } from './presets.ts';
import type { ShiftType, SchedulePattern, SchedulePerson, ScheduleOverride, ScheduleExtra } from './types.ts';

// Vorlauf-Auswahl (Presets, eigene Eingabe): utils/schedule-reminder-offset.js,
// geteilt mit dem Einstellungsblatt des Moduls (settings/pages/personal-schedule.js).

// Ein eigener Vorlauf je Extra, unabhaengig vom haushaltweiten Feld unten -
// eine Bereitschaft will vielleicht einen laengeren Vorlauf als die eigene
// regulaere Schicht (server/services/schedule-reminders.js#syncExtraRemindersForUser).
// Gleiches Umschalter-plus-Auswahl-Muster wie der eigene Vorlauf im Modulblatt
// (settings/pages/personal-schedule.js),
// damit sich beide Stellen gleich bedienen, auch wenn diese hier in einem
// Formular statt einer Karte lebt.
export function reminderOffsetField(selectedMinutes: number | null | undefined): string {
  const active = selectedMinutes != null;
  return formSwitchRowHtml({ label: t('schedule.extraReminderOffset'), checked: active, attrs: { name: 'reminder_enabled' } })
    + '<select class="form-input" name="reminder_offset_minutes" aria-label="' + esc(t('schedule.extraReminderOffset')) + '"' + (active ? '' : ' disabled') + '>' + reminderOffsetOptions(selectedMinutes) + '</select>';
}

/**
 * Woche neu laden, wenn overview.weekCursor sich aendert - die Auswahl der
 * Personen (overview.selectedIds) loest NIE einen Fetch aus, nur eine
 * Neuzeichnung; nur der Wochenwechsel tut das (siehe activateView()/
 * navigateOverviewWeek()).
 *
 * Liest `overviewRequestId` bewusst OHNE Parameter, aus demselben Grund wie
 * refreshStatistics() oben: der Aufrufer erhoeht den Zaehler synchron direkt
 * vor diesem Aufruf, ohne await dazwischen - was hier gelesen wird, ist also
 * garantiert die gerade reservierte Nummer. Kommt die Antwort zurueck,
 * nachdem ein juengerer Wochen-/Tab-Wechsel den Zaehler weitergedreht hat, ist
 * sie veraltet und darf `overview` nicht mehr ueberschreiben (schnelles
 * Vor-/Zurueck-Klicken liess sonst manchmal die AELTERE Woche gewinnen).
 */
/* LADEN ZEIGT DIE FORM DES INHALTS, NICHT EINEN SATZ (R16, Bewegung). Hier
 * stand eine Karte mit dem Wort "Laedt..." - die einzige Textkarte der App an
 * der Stelle, an der jedes andere Modul sein Skelett zeigt, und sie sprang
 * beim Eintreffen der Daten auf eine voellig andere Hoehe. Der Satz bleibt
 * fuer Screenreader (`role="status"`), sichtbar ist das geteilte Skelett:
 * eine Zeile je gewaehlter Person in der Uebersicht, drei Bloecke in der
 * Auswertung. */
export function scheduleLoadingHtml({ rows, lines }: { rows?: number; lines?: number }): string {
  return `<div class="schedule-stat-loading" role="status" aria-live="polite"><span class="sr-only">${esc(t('common.loading'))}</span>${renderSkeletonList({ rows, lines })}</div>`;
}

export function typeOptions(selected: number | string | null | undefined, includeFree = true): string {
  const free = includeFree ? option('', t('schedule.freeDay'), selected == null || selected === '') : '';
  return `${free}${scheduleMod.state.types.map((type) => option(type.id, shiftTypeLabel(type), Number(selected) === Number(type.id))).join('')}`;
}
/**
 * Wer als Besitzer:in angeboten wird (#1207): die Haushaltsmitglieder aus
 * GET /schedule/household-members und wer schon einen Plan hat. `state.users`
 * bleibt das Namensverzeichnis fuer bestehende Zeilen - auch Hauspersonal kann
 * einen Plan haben -, angeboten wird daraus aber niemand, der nichts besitzt
 * und kein Mitglied ist. Die Vorauswahl eines NEUEN Formulars (selectedOwner())
 * macht niemanden waehlbar: POST /schedule/patterns lehnt so jemanden ab.
 */
function ownerIds() {
  const ids = new Set((scheduleMod.overview.people ?? []).map((person) => Number(person.id)));
  for (const row of [...scheduleMod.state.patterns, ...scheduleMod.state.overrides, ...scheduleMod.state.extras]) ids.add(Number(row.user_id));
  return ids;
}
export function userOptions(selected: number | string | null | undefined): string {
  const eligible = ownerIds();
  return scheduleMod.state.users.filter((user) => eligible.has(Number(user.id)) && (scheduleMod.canManageOthers || Number(user.id) === Number(scheduleMod.currentUserId))).map((user) => option(user.id, user.display_name || user.username, Number(selected) === Number(user.id))).join('');
}

/** Nur fuer Tests: den Zustand setzen, aus dem die Besitzer-Auswahl liest. */
export function setOwnerContext({ users = [], people = [], patterns = [], overrides = [], extras = [], me = null, mayManageOthers = false }: {
  users?: SchedulePerson[];
  people?: SchedulePerson[];
  patterns?: SchedulePattern[];
  overrides?: ScheduleOverride[];
  extras?: ScheduleExtra[];
  me?: number | null;
  mayManageOthers?: boolean;
} = {}) {
  scheduleMod.state = { ...scheduleMod.state, users, patterns, overrides, extras };
  scheduleMod.overview = { ...scheduleMod.overview, people };
  scheduleMod.currentUserId = me;
  scheduleMod.canManageOthers = mayManageOthers;
}
const LABELABLE_CONTROL = /<(input|select|textarea)\b(?![^>]*\stype="hidden")([^>]*)>/;
// DER STERN FOLGT DER PFLICHT (R23, D8, Q1): traegt das Feld `required`, steht
// hinter seinem Label `REQUIRED_MARK` - die Dialoge mischen Pflicht- und
// Kannfelder. Filterzeilen (Statistik-Zeitraum) fragen nichts ab, was man
// vergessen koennte, und schalten ihn mit `{ star: false }` ab.
const REQUIRED_CONTROL = /^\s*<(?:input|select|textarea|yuvomi-datepicker)\b(?![^>]*type="color")[^>]*\srequired\b/;
export function formField(label: string, control: string, className = '', { star = true }: { star?: boolean } = {}): string {
  let html = control;
  let forAttr = '';
  const match = LABELABLE_CONTROL.exec(control);
  if (match) {
    const own = /\sid="([^"]+)"/.exec(match[2]);
    const id = own ? own[1] : 'schedule-field-' + (++scheduleMod.formFieldSeq);
    if (!own) html = control.slice(0, match.index) + '<' + match[1] + ' id="' + id + '"' + control.slice(match.index + 1 + match[1].length);
    forAttr = ' for="' + id + '"';
  }
  const mark = star && REQUIRED_CONTROL.test(control) ? REQUIRED_MARK : '';
  return '<div class="form-field ' + className + '"><label class="form-label"' + forAttr + '>' + esc(label) + mark + '</label>' + html + '</div>';
}

// Die Farbe ist der geteilte Waehler (utils/color-picker.js, Critique R24
// E6): eine radiogroup, also eine Gruppe mit sichtbarem Namen statt eines
// `<label for>` - formField() wuerde sonst das "Eigene"-Feld darin benennen.
function colorField(value: string | null | undefined) {
  const labelId = 'schedule-color-label-' + (++scheduleMod.formFieldSeq);
  return '<div class="form-field schedule-color-field"><span class="form-label" id="' + labelId + '">' + esc(t('schedule.color')) + '</span>'
    + colorPickerHtml({ name: 'color', value: value ?? SHIFT_COLOR_FALLBACK, labelledBy: labelId }) + '</div>';
}

export function shiftFields(type: Partial<ShiftType> = {}): string {
  return [
    formField(t('schedule.name'), '<input class="form-input" required name="name" maxlength="200" value="' + esc(type.name ?? '') + '">'),
    formField(t('schedule.shortCode'), '<input class="form-input" name="short_code" maxlength="12" value="' + esc(type.short_code ?? '') + '">'),
    colorField(type.color),
    // EIN Bedienelement fuer das Symbol (Critique R24 G1-Schichtplan-P2-3):
    // ohne Symbol steht kein durchgestrichenes Bild ("image-off" las sich wie
    // ein Fehler), sondern das Plus der Auswahl, die man gleich oeffnet.
    formField(t('schedule.icon'), '<button type="button" class="btn btn--secondary schedule-icon-picker" data-action="pick-shift-icon">'
      + '<i data-lucide="' + esc(type.icon || 'plus') + '" aria-hidden="true"></i>'
      + '<span>' + esc(t('schedule.chooseIcon')) + '</span></button>'
      + '<input type="hidden" name="icon" value="' + esc(type.icon ?? '') + '">'),
    // Beginn und Ende in EINER Zeile (`.form-pair`, Critique R24
    // G1-Schichtplan-P2-3) - die Zeitspanne liest sich wie im Termin-Dialog
    // als ein Paar; im schmalen Blatt faellt sie von selbst untereinander.
    '<div class="form-pair schedule-time-pair">'
      + formField(t('schedule.startTime'), '<yuvomi-datepicker name="start_time" type="time" label="' + esc(t('schedule.startTime')) + '" value="' + esc(type.start_time ?? '') + '"></yuvomi-datepicker>')
      + formField(t('schedule.endTime'), '<yuvomi-datepicker name="end_time" type="time" label="' + esc(t('schedule.endTime')) + '" value="' + esc(type.end_time ?? '') + '"></yuvomi-datepicker>')
      + '</div>',
  ].join('');
}

// "Zyklus beginnt am" und "Gueltig ab" standen als zwei Datumsfelder direkt
// untereinander (Re-Critique 2026-09-27, W2/A2): wer woertlich liest, sieht
// zweimal dasselbe. Das Gueltigkeitsfenster ist die seltene Einstellung (ein
// Muster gilt meist unbegrenzt) und steht hinter "Weitere Einstellungen" -
// aufgeklappt, sobald eine Grenze gesetzt ist, damit nichts Gesetztes
// verschwindet. Die Felder bleiben im DOM (advancedSection), die Vorschau der
// Zyklustage liest sie weiter ueber das Formular.
export function patternFields(pattern: Partial<SchedulePattern> = {}): string {
  const active = pattern.is_active === false || pattern.is_active === 0 ? '' : ' checked';
  const hasWindow = Boolean(pattern.valid_from || pattern.valid_until);
  return [
    formField(t('schedule.name'), '<input class="form-input" required name="name" maxlength="200" value="' + esc(pattern.name ?? '') + '">'),
    formField(t('schedule.anchorDate'), '<yuvomi-datepicker required name="anchor_date" type="date" label="' + esc(t('schedule.anchorDate')) + '" value="' + esc(pattern.anchor_date ?? todayKey()) + '"></yuvomi-datepicker>'),
    formField(t('schedule.cycleLength'), '<input class="form-input" required name="cycle_length" type="number" min="1" max="366" value="' + esc(String(pattern.cycle_length ?? 7)) + '">'),
    formSwitchRowHtml({ label: t('schedule.active'), checked: Boolean(active), attrs: { name: 'is_active' } }),
    advancedSection([
      formField(t('schedule.validFrom'), '<yuvomi-datepicker name="valid_from" type="date" label="' + esc(t('schedule.validFrom')) + '" value="' + esc(pattern.valid_from ?? '') + '"></yuvomi-datepicker>'),
      formField(t('schedule.validUntil'), '<yuvomi-datepicker name="valid_until" type="date" label="' + esc(t('schedule.validUntil')) + '" value="' + esc(pattern.valid_until ?? '') + '"></yuvomi-datepicker>'),
    ].join(''), { open: hasWindow, hint: `${t('schedule.validFrom')}, ${t('schedule.validUntil')}` }),
  ].join('');
}

/* EINE ZEILE JE SCHICHTART, BEARBEITEN IM DIALOG (Entscheidung R17, E1). Bis
 * R17 war jede Schichtart ein Akkordeon mit dem ganzen Formular und zwei
 * "Speichern" (Angaben, eigene Felder). Jetzt dieselbe Zeile wie Ausnahmen und
 * Zusatzschichten darunter: Punkt, Symbol, Name, Uhrzeit, rechts "Bearbeiten"
 * und "Loeschen". Wer die Schichtart nicht aendern darf, liest in der
 * Metazeile, wem sie gehoert. */
/**
 * Bearbeiten und Loeschen einer Listenzeile als EIN Mehr-Knopf (Entscheidung
 * 2026-10-07, utils/row-action.js). Hier standen je Zeile zwei Textkapseln,
 * "Bearbeiten" und ein rot umrandetes "Loeschen" - fuenf Listen, in den
 * Schichtarten sieben rote Rahmen untereinander, und unter 640px eine zweite
 * Zeile nur fuer die zwei Knoepfe. Die Eintraege tragen dieselben
 * data-Attribute wie die Knoepfe vorher; action() liest sie unveraendert.
 */
export function editDeleteMenu({ key, name, edit, remove }: {
  key: string;
  name: string;
  edit: { action: string; id?: number | string; attrs?: Record<string, string | number | boolean | null | undefined> };
  remove: { action: string; id?: number | string; attrs?: Record<string, string | number | boolean | null | undefined> };
}): string {
  return '<span class="row-actions schedule-row-actions">' + rowMenuHtml({
    id: `schedule-menu-${key}`,
    label: t('common.moreActionsNamed', { name }),
    items: [
      { ...edit, icon: 'pencil', label: t('common.edit') },
      { ...remove, icon: 'trash-2', label: t('schedule.delete'), danger: true },
    ],
  }) + '</span>';
}
