/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { foreign, fieldDefault } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { shiftTypeLabel } from '/utils/shift-label.ts';
import { todayKey } from '/shared/date.ts';
import { advancedSectionMarkup } from '/utils/fold-markup.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import { colorPickerHtml } from '/utils/color-picker.ts';
import { reminderOffsetOptions } from '/utils/schedule-reminder-offset.ts';
import { scheduleMod } from './state.ts';
import { option } from './form-values.ts';
import { SHIFT_COLOR_FALLBACK } from './presets.ts';
import type { ShiftType, SchedulePattern, SchedulePerson, ScheduleOverride, ScheduleExtra } from './types.ts';

// Vorlauf-Auswahl (Presets, eigene Eingabe): utils/schedule-reminder-offset.ts,
// geteilt mit dem Einstellungsblatt des Moduls (settings/pages/personal-schedule.ts).

// Ein eigener Vorlauf je Extra, unabhaengig vom haushaltweiten Feld unten -
// eine Bereitschaft will vielleicht einen laengeren Vorlauf als die eigene
// regulaere Schicht (server/services/schedule-reminders.js#syncExtraRemindersForUser).
// Gleiches Umschalter-plus-Auswahl-Muster wie der eigene Vorlauf im Modulblatt
// (settings/pages/personal-schedule.ts),
// damit sich beide Stellen gleich bedienen, auch wenn diese hier in einem
// Formular statt einer Karte lebt.
export function reminderOffsetField(selectedMinutes: number | null | undefined): Markup {
  const active = selectedMinutes != null;
  return html`${foreign(formSwitchRowHtml({ label: t('schedule.extraReminderOffset'), checked: active, attrs: { name: 'reminder_enabled' } }))}<select class="form-input" name="reminder_offset_minutes" aria-label="${t('schedule.extraReminderOffset')}" ?disabled=${!active}>${foreign(reminderOffsetOptions(selectedMinutes))}</select>`;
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
export function scheduleLoadingHtml({ rows, lines }: { rows?: number; lines?: number }): Markup {
  return html`<div class="schedule-stat-loading" role="status" aria-live="polite"><span class="sr-only">${t('common.loading')}</span>${foreign(renderSkeletonList({ rows, lines }))}</div>`;
}

export function typeOptions(selected: number | string | null | undefined, includeFree = true): Markup {
  const free = includeFree ? option('', t('schedule.freeDay'), selected == null || selected === '') : nothing;
  return html`${free}${scheduleMod.state.types.map((type) => option(type.id, shiftTypeLabel(type), Number(selected) === Number(type.id)))}`;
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
export function userOptions(selected: number | string | null | undefined): Markup {
  const eligible = ownerIds();
  return html`${scheduleMod.state.users.filter((user) => eligible.has(Number(user.id)) && (scheduleMod.canManageOthers || Number(user.id) === Number(scheduleMod.currentUserId))).map((user) => option(user.id, user.display_name || user.username, Number(selected) === Number(user.id)))}`;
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
// DER STERN FOLGT DER PFLICHT (R23, D8, Q1): traegt das Feld `required`, steht
// hinter seinem Label `REQUIRED_MARK` - die Dialoge mischen Pflicht- und
// Kannfelder. Filterzeilen (Statistik-Zeitraum) fragen nichts ab, was man
// vergessen koennte, und schalten ihn mit `{ star: false }` ab.
//
// SEIT DER LIT-SEITE (Schichtplan PR 2c) LIEST formField() SEIN FELD NICHT
// MEHR AUS DEM MARKUP: bis dahin suchte ein Muster im String das erste
// beschriftbare Feld (input, select, textarea, nie `type="hidden"`), spleisste
// ihm eine id ein und sah nach `required`. Ein Template ist kein String; der
// Aufrufer sagt es jetzt selbst. Ein beschriftbares Feld kommt als Funktion,
// die die id bekommt, die das Label nennt (`(id) => html\`<input id="${id}" ...>\``);
// alles andere (Datumswaehler, Knopf) als Markup ohne `for`. `required` sagt,
// ob das Feld Pflicht ist - der Stern haengt daran wie vorher am Attribut.
// Die id wird in derselben Reihenfolge vergeben wie zuvor: beim Aufruf.
/** The control of a form field: a labelable one gets the id its label points at. */
export type FieldControl = Markup | ((id: string) => Markup);

export function formField(label: string, control: FieldControl, className = '', { star = true, required = false }: { star?: boolean; required?: boolean } = {}): Markup {
  const id = typeof control === 'function' ? 'schedule-field-' + (++scheduleMod.formFieldSeq) : null;
  const drawn = typeof control === 'function' ? control(id as string) : control;
  const mark = star && required ? foreign(REQUIRED_MARK) : nothing;
  const labelEl = id
    ? html`<label class="form-label" for="${id}">${label}${mark}</label>`
    : html`<label class="form-label">${label}${mark}</label>`;
  return html`<div class="form-field ${className}">${labelEl}${drawn}</div>`;
}

// Die Farbe ist der geteilte Waehler (utils/color-picker.ts, Critique R24
// E6): eine radiogroup, also eine Gruppe mit sichtbarem Namen statt eines
// `<label for>` - formField() wuerde sonst das "Eigene"-Feld darin benennen.
function colorField(value: string | null | undefined): Markup {
  const labelId = 'schedule-color-label-' + (++scheduleMod.formFieldSeq);
  return html`<div class="form-field schedule-color-field"><span class="form-label" id="${labelId}">${t('schedule.color')}</span>${foreign(colorPickerHtml({ name: 'color', value: value ?? SHIFT_COLOR_FALLBACK, labelledBy: labelId }))}</div>`;
}

export function shiftFields(type: Partial<ShiftType> = {}): Markup {
  return html`${[
    formField(t('schedule.name'), (id) => html`<input id="${id}" class="form-input" required name="name" maxlength="200" ${fieldDefault(type.name ?? '')}>`, '', { required: true }),
    formField(t('schedule.shortCode'), (id) => html`<input id="${id}" class="form-input" name="short_code" maxlength="12" ${fieldDefault(type.short_code ?? '')}>`),
    colorField(type.color),
    // EIN Bedienelement fuer das Symbol (Critique R24 G1-Schichtplan-P2-3):
    // ohne Symbol steht kein durchgestrichenes Bild ("image-off" las sich wie
    // ein Fehler), sondern das Plus der Auswahl, die man gleich oeffnet.
    formField(t('schedule.icon'), html`<button type="button" class="btn btn--secondary schedule-icon-picker" data-action="pick-shift-icon"><i data-lucide="${type.icon || 'plus'}" aria-hidden="true"></i><span>${t('schedule.chooseIcon')}</span></button><input type="hidden" name="icon" ${fieldDefault(type.icon ?? '')}>`),
    // Beginn und Ende in EINER Zeile (`.form-pair`, Critique R24
    // G1-Schichtplan-P2-3) - die Zeitspanne liest sich wie im Termin-Dialog
    // als ein Paar; im schmalen Blatt faellt sie von selbst untereinander.
    html`<div class="form-pair schedule-time-pair">${formField(t('schedule.startTime'), html`<yuvomi-datepicker name="start_time" type="time" label="${t('schedule.startTime')}" value="${type.start_time ?? ''}"></yuvomi-datepicker>`)}${formField(t('schedule.endTime'), html`<yuvomi-datepicker name="end_time" type="time" label="${t('schedule.endTime')}" value="${type.end_time ?? ''}"></yuvomi-datepicker>`)}</div>`,
  ]}`;
}

// "Zyklus beginnt am" und "Gueltig ab" standen als zwei Datumsfelder direkt
// untereinander (Re-Critique 2026-09-27, W2/A2): wer woertlich liest, sieht
// zweimal dasselbe. Das Gueltigkeitsfenster ist die seltene Einstellung (ein
// Muster gilt meist unbegrenzt) und steht hinter "Weitere Einstellungen" -
// aufgeklappt, sobald eine Grenze gesetzt ist, damit nichts Gesetztes
// verschwindet. Die Felder bleiben im DOM (advancedSection), die Vorschau der
// Zyklustage liest sie weiter ueber das Formular.
export function patternFields(pattern: Partial<SchedulePattern> = {}): Markup {
  const active = pattern.is_active === false || pattern.is_active === 0 ? '' : ' checked';
  const hasWindow = Boolean(pattern.valid_from || pattern.valid_until);
  return html`${[
    formField(t('schedule.name'), (id) => html`<input id="${id}" class="form-input" required name="name" maxlength="200" ${fieldDefault(pattern.name ?? '')}>`, '', { required: true }),
    formField(t('schedule.anchorDate'), html`<yuvomi-datepicker required name="anchor_date" type="date" label="${t('schedule.anchorDate')}" value="${pattern.anchor_date ?? todayKey()}"></yuvomi-datepicker>`, '', { required: true }),
    formField(t('schedule.cycleLength'), (id) => html`<input id="${id}" class="form-input" required name="cycle_length" type="number" min="1" max="366" ${fieldDefault(String(pattern.cycle_length ?? 7))}>`, '', { required: true }),
    foreign(formSwitchRowHtml({ label: t('schedule.active'), checked: Boolean(active), attrs: { name: 'is_active' } })),
    advancedSectionMarkup([
      formField(t('schedule.validFrom'), html`<yuvomi-datepicker name="valid_from" type="date" label="${t('schedule.validFrom')}" value="${pattern.valid_from ?? ''}"></yuvomi-datepicker>`),
      formField(t('schedule.validUntil'), html`<yuvomi-datepicker name="valid_until" type="date" label="${t('schedule.validUntil')}" value="${pattern.valid_until ?? ''}"></yuvomi-datepicker>`),
    ], { open: hasWindow, hint: `${t('schedule.validFrom')}, ${t('schedule.validUntil')}` }),
  ]}`;
}

/* EINE ZEILE JE SCHICHTART, BEARBEITEN IM DIALOG (Entscheidung R17, E1). Bis
 * R17 war jede Schichtart ein Akkordeon mit dem ganzen Formular und zwei
 * "Speichern" (Angaben, eigene Felder). Jetzt dieselbe Zeile wie Ausnahmen und
 * Zusatzschichten darunter: Punkt, Symbol, Name, Uhrzeit, rechts "Bearbeiten"
 * und "Loeschen". Wer die Schichtart nicht aendern darf, liest in der
 * Metazeile, wem sie gehoert. */
/**
 * Bearbeiten und Loeschen einer Listenzeile als EIN Mehr-Knopf (Entscheidung
 * 2026-10-07, utils/row-action.ts). Hier standen je Zeile zwei Textkapseln,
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
}): Markup {
  return html`<span class="row-actions schedule-row-actions">${foreign(rowMenuHtml({
    id: `schedule-menu-${key}`,
    label: t('common.moreActionsNamed', { name }),
    items: [
      { ...edit, icon: 'pencil', label: t('common.edit') },
      { ...remove, icon: 'trash-2', label: t('schedule.delete'), danger: true },
    ],
  }))}</span>`;
}
