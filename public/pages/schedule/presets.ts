/**
 * Part of the schedule page; the entry and the order of the layers: schedule/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { USER_COLOR_DEFAULT } from '/utils/color.js';
import { setColorPickerValue } from '/utils/color-picker.js';
import { scheduleMod } from './state.ts';
import { option } from './form-values.ts';
import type { ShiftType } from './types.ts';
type Preset = {
  key: string;
  shortCode: string;
  startTime: string | null;
  endTime: string | null;
  color: string;
  icon: string;
};
// Schichtfarben sind NUTZERFARBEN (freier Waehler im Formular); die Presets
// sind nur Startwerte. Eine Grenze gilt trotzdem: keine davon darf die STIMME
// imitieren. „Spaet" trug #7C3AED - eine Ziffer neben der Marke #6C3AED - und
// der Waehler-Default war die Marke selbst: eine Schicht im Quasi-Markenviolett
// liest sich im Kalender als Systemzustand statt als Inhalt (Eine-Stimme-Regel;
// Critique 2026-08-27 + Detektor design-system-color). Jetzt Magenta fuer die
// Abendschicht, und neue Typen starten auf dem Fruehschicht-Cyan.
// SEIT R14 (Re-Critique 2026-09-28, P9) stammt JEDER Preset-Ton aus der EINEN
// Startpalette `USER_COLORS` (utils/color.js), die in Light UND Dark >= 3:1 auf
// der Kartenflaeche haelt - die alten 700-900er Toene waren nur gegen Weiss
// gewaehlt und fielen im Dark unter 2:1 (Nacht, Pruefung, Urlaub und Labor
// sahen gleich aus). Nur Startwerte: angelegte Schichtarten behalten ihre Farbe.
// test-schedule.js prueft jedes Farbliteral dieser Datei gegen die Palette.
// `vacation`/`sick` tragen bewusst KEINE Uhrzeiten (start_time/end_time bleiben
// beide NULL - der CHECK der Tabelle verlangt genau das paarweise): sie sind
// keine Arbeitsschicht, sondern ein Tages-ETIKETT ohne Dauer. Das Datenmodell
// erlaubt das schon seit Migration 165 (ein Schichttyp ohne Zeiten rendert als
// "ganztaegig", clockLabel() oben), nur bot bisher nichts diesen Weg an - eine
// Ausnahme liess sich nur ueber "Freier Tag" (kein Typ) oder eine echte Schicht
// abbilden, nichts dazwischen. Eigene Farben ausserhalb der fuenf Arbeits-Presets:
// Blaugrau fuer Urlaub (Abwesenheit, keine Dringlichkeit), Rot fuer krank
// (der einzige Rot-Ton unter den Presets).
// Absenz ist kontextunabhaengig - ob Arbeit, Schule oder Uni, es braucht immer
// einen Weg, einen Tag als "nicht da" zu kennzeichnen. Deshalb an jede
// Vorlage angehaengt statt dreifach dupliziert.
const SHARED_PRESETS: readonly Preset[] = Object.freeze([
  { key: 'vacation', shortCode: 'V', startTime: null, endTime: null, color: '#78808C', icon: 'tree-palm' },
  { key: 'sick', shortCode: 'S', startTime: null, endTime: null, color: '#EF4444', icon: 'thermometer' },
]);
// Drei Vorlagen statt einer einzigen festen Liste - derselbe Quickstart-Weg
// (vormals nur Arbeitsschichten) deckt jetzt auch Schule und Universitaet ab.
// Die Zeiten sind Startwerte zum Anpassen, keine Behauptung universeller
// Richtigkeit - dieselbe Haltung wie die bestehenden Arbeits-Presets schon
// immer hatten ("Fruehschicht" 06-14 Uhr passt auch nicht jedem Betrieb).
export const PRESET_TEMPLATES: Readonly<Record<string, readonly Preset[]>> = Object.freeze({
  work: Object.freeze([
    { key: 'early', shortCode: 'E', startTime: '06:00', endTime: '14:00', color: '#0891B2', icon: 'sunrise' },
    { key: 'late', shortCode: 'L', startTime: '14:00', endTime: '22:00', color: '#D946EF', icon: 'sunset' },
    { key: 'night', shortCode: 'N', startTime: '22:00', endTime: '06:00', color: '#3B82F6', icon: 'moon' },
    { key: 'day', shortCode: 'D', startTime: '08:00', endTime: '16:00', color: '#16A34A', icon: 'sun' },
    { key: 'fullDay', shortCode: '24', startTime: '10:00', endTime: '10:00', color: '#D97706', icon: 'clock' },
    ...SHARED_PRESETS,
  ]),
  school: Object.freeze([
    { key: 'period1', shortCode: 'P1', startTime: '08:00', endTime: '08:45', color: '#3B82F6', icon: 'book-open' },
    { key: 'period2', shortCode: 'P2', startTime: '08:55', endTime: '09:40', color: '#059669', icon: 'book-open' },
    { key: 'period3', shortCode: 'P3', startTime: '09:55', endTime: '10:40', color: '#EA580C', icon: 'book-open' },
    { key: 'period4', shortCode: 'P4', startTime: '10:50', endTime: '11:35', color: '#EC4899', icon: 'book-open' },
    { key: 'exam', shortCode: 'EX', startTime: '09:00', endTime: '11:00', color: '#D97706', icon: 'file-text' },
    ...SHARED_PRESETS,
  ]),
  university: Object.freeze([
    { key: 'lecture', shortCode: 'VL', startTime: '09:00', endTime: '10:30', color: '#3B82F6', icon: 'presentation' },
    { key: 'seminar', shortCode: 'SE', startTime: '10:45', endTime: '12:15', color: '#059669', icon: 'users' },
    { key: 'lab', shortCode: 'LAB', startTime: '13:00', endTime: '15:00', color: '#16A34A', icon: 'flask-conical' },
    { key: 'exam', shortCode: 'EX', startTime: '09:00', endTime: '11:00', color: '#D97706', icon: 'file-text' },
    ...SHARED_PRESETS,
  ]),
});
// Fuer den EINZEL-Vorlagen-Waehler im "Schichtart erstellen"-Formular
// (shiftPresetOptions()/applyShiftPreset() weiter unten) - der darf aus JEDER
// Vorlage waehlen, nicht nur aus Arbeit, unabhaengig davon, welche Vorlage
// zuletzt per Quickstart lief. Ein Map-Umweg entdoppelt exam/vacation/sick,
// die in mehreren Vorlagen mit identischen Werten auftauchen.
const ALL_PRESETS: readonly Preset[] = Object.freeze([...new Map(
  [...PRESET_TEMPLATES.work, ...PRESET_TEMPLATES.school, ...PRESET_TEMPLATES.university].map((preset): [string, Preset] => [preset.key, preset]),
).values()]);
export const SHIFT_COLOR_FALLBACK = USER_COLOR_DEFAULT;

// DER KURZCODE SPRICHT DIE SPRACHE DES HAUSHALTS (R20, Re-Critique 2026-10-17
// a3 P2-3). `shortCode` oben ist der englische Stand ("E", "L", "S"), und er
// stand so in jeder Sprache: "S · Krank" neben "L · Spätschicht". Der Code
// kommt jetzt aus `schedule.presetCodes.<key>` (in jeder Vorlage eindeutig,
// test:schedule prueft das je Locale); Stunden heissen ueberall 1-4 und die
// 24-Stunden-Schicht "24" - Ziffern brauchen keine Uebersetzung. Gespeichert
// wird der Code beim Anlegen; bestehende Schichtarten behalten ihren.
export const NUMERIC_PRESET_CODES: Readonly<Record<string, string>> = Object.freeze({ period1: '1', period2: '2', period3: '3', period4: '4', fullDay: '24' });
export function presetShortCode(preset: Preset): string {
  if (NUMERIC_PRESET_CODES[preset.key]) return NUMERIC_PRESET_CODES[preset.key];
  const key = `schedule.presetCodes.${preset.key}`;
  const code = t(key);
  return code && code !== key ? code : preset.shortCode;
}

/**
 * Hat der Haushalt diese Vorlage schon? Ja bei ihrem Code von heute, dem
 * englischen von frueher (vor R20 angelegt), ihrem Namen in der eigenen
 * Sprache - ODER Symbol und Farbe der Vorlage. Code und Name allein reichen
 * nicht, weil die Vorlage beide in der Sprache dessen anlegt, der getippt hat:
 * eine deutsche "Frühschicht" mit Code F traf weder das englische E noch
 * "Early shift", und "Arbeit" legte sie ein zweites Mal an (Codex-Review
 * PR #2053, dasselbe Muster wie die Abfallvorlagen in pages/waste.js). Symbol
 * und Farbe schreibt die Vorlage in jeder Sprache gleich, und kein Paar steht
 * in zwei Vorlagen (test:schedule).
 */
export function presetAlreadyThere(preset: Preset, types: ShiftType[] = scheduleMod.state.types): boolean {
  const codes = new Set(types.map((type) => type.short_code));
  const names = new Set(types.map((type) => String(type.name ?? '').trim().toLowerCase()));
  const looks = new Set(types.map((type) => `${type.icon ?? ''}|${String(type.color ?? '').toUpperCase()}`));
  return codes.has(presetShortCode(preset)) || codes.has(preset.shortCode)
    || names.has(shiftPresetLabel(preset.key).trim().toLowerCase())
    || looks.has(`${preset.icon}|${preset.color.toUpperCase()}`);
}

// Welche Vorlagen ueberhaupt als Knopf angeboten werden, ist selbst haushalt-
// weit konfigurierbar (server/routes/preferences.js#schedule_hidden_templates,
// Settings > Module > Optionen) - ein Haushalt, der nur Arbeit braucht, muss
// nicht dauerhaft Schule/Uni-Knoepfe sehen. `PRESET_TEMPLATES` selbst bleibt
// unveraendert (die Vorlagen existieren weiter, nur ihr Einstiegsknopf kann
// fehlen); bereits angelegte Schichtarten sind davon ohnehin unberuehrt.
const QUICKSTART_TEMPLATES = [['work', 'schedule.templateWork'], ['school', 'schedule.templateSchool'], ['university', 'schedule.templateUniversity']];
export function visibleQuickstartTemplates() {
  const hidden = new Set(scheduleMod.state.hiddenTemplates ?? []);
  return QUICKSTART_TEMPLATES.filter(([key]) => !hidden.has(key));
}

export function shiftPresetLabel(key: string): string {
  const labels: Record<string, string> = {
    early: t('schedule.presets.early'),
    late: t('schedule.presets.late'),
    night: t('schedule.presets.night'),
    day: t('schedule.presets.day'),
    fullDay: t('schedule.presets.fullDay'),
    vacation: t('schedule.presets.vacation'),
    sick: t('schedule.presets.sick'),
    period1: t('schedule.presets.period1'),
    period2: t('schedule.presets.period2'),
    period3: t('schedule.presets.period3'),
    period4: t('schedule.presets.period4'),
    exam: t('schedule.presets.exam'),
    lecture: t('schedule.presets.lecture'),
    seminar: t('schedule.presets.seminar'),
    lab: t('schedule.presets.lab'),
  };
  return labels[key] ?? '';
}

// S-22 (UX-Audit): 15 Presets in einer einzigen flachen Liste liessen sich
// nur am Namen erkennen, aus welcher Vorlage sie stammen ("Periode 2" neben
// "Vorlesung" neben "Fruehschicht"). Optgroups je Vorlage - dieselben drei,
// die auch die Schnellstart-Knoepfe zeigen, plus eine gemeinsame Gruppe fuer
// die vorlagenuebergreifenden Presets (Urlaub/Krank/Klausur, ueberall
// identisch). Respektiert dieselbe Haushalts-Einstellung wie die Knoepfe
// (visibleQuickstartTemplates()) - ein Haushalt, der nur "Arbeit" braucht,
// sieht hier ebenso wenig Schule/Uni-Eintraege.
function shiftPresetOptgroups() {
  const shared = new Set(SHARED_PRESETS.map((preset) => preset.key));
  shared.add('exam'); // identisch in Schule/Uni, eine gemeinsame Gruppe statt zwei Dopplungen.
  const visible = new Set(visibleQuickstartTemplates().map(([key]) => key));
  const groups: { label: string; presets: Preset[] }[] = [];
  for (const [templateKey, labelKey] of QUICKSTART_TEMPLATES) {
    if (!visible.has(templateKey)) continue;
    const presets = PRESET_TEMPLATES[templateKey].filter((preset) => !shared.has(preset.key));
    if (presets.length) groups.push({ label: t(labelKey), presets });
  }
  const sharedPresets = ALL_PRESETS.filter((preset) => shared.has(preset.key));
  if (sharedPresets.length) groups.push({ label: t('schedule.presetShared'), presets: sharedPresets });
  return groups;
}

export function shiftPresetOptions(): string {
  const groupsHtml = shiftPresetOptgroups().map((group) => '<optgroup label="' + esc(group.label) + '">'
    + group.presets.map((preset) => option(preset.key, shiftPresetLabel(preset.key))).join('')
    + '</optgroup>').join('');
  return option('', t('schedule.presetCustom'), true) + groupsHtml;
}

export function setShiftIconButtonIcon(button: Element, iconName: string | null | undefined): void {
  button.querySelectorAll('i[data-lucide], svg.lucide').forEach((el) => el.remove());
  button.insertAdjacentHTML('afterbegin', '<i data-lucide="' + esc(iconName || 'plus') + '" aria-hidden="true"></i>');
  window.lucide?.createIcons({ el: button });
}

export function applyShiftPreset(form: HTMLFormElement): void {
  const selected = ALL_PRESETS.find((preset) => preset.key === (form.elements as unknown as Record<string, HTMLInputElement>).shift_preset?.value);
  if (!selected) return;
  (form.elements as unknown as Record<string, HTMLInputElement>).name.value = shiftPresetLabel(selected.key);
  (form.elements as unknown as Record<string, HTMLInputElement>).short_code.value = presetShortCode(selected);
  (form.elements as unknown as Record<string, HTMLInputElement>).start_time.value = selected.startTime as string;
  (form.elements as unknown as Record<string, HTMLInputElement>).end_time.value = selected.endTime as string;
  setColorPickerValue(form.querySelector('[data-color-picker]')!, selected.color);
  (form.elements as unknown as Record<string, HTMLInputElement>).icon.value = selected.icon ?? '';
  const iconButton = form.querySelector('[data-action="pick-shift-icon"]');
  if (iconButton) setShiftIconButtonIcon(iconButton, selected.icon);
}

/**
 * Oeffnet die Symbolauswahl fuer den Knopf, der gerade geklickt wurde, und
 * schreibt das Ergebnis ins versteckte `icon`-Feld desselben Formulars -
 * gemeinsame Logik fuer beide Wege dorthin: den Klick-Delegierten von
 * action() (Inline-Bearbeitung, im DOM von `root`) und die Verdrahtung in
 * openScheduleCreateModal()'s onSave (das Modal haengt an document.body,
 * ausserhalb von `root`, der Delegierte erreicht es nicht).
 */
export async function pickShiftIcon(button: Element): Promise<void> {
  const form = button.closest('form') as (HTMLFormElement & { elements: Record<string, HTMLInputElement> }) | null;
  const hidden = form?.elements?.icon;
  if (!hidden) return;
  const { openIconPicker } = await import('/components/icon-picker.js');
  const chosen = await openIconPicker(hidden.value || null, { owner: button });
  if (chosen === undefined) return;
  hidden.value = chosen ?? '';
  setShiftIconButtonIcon(button, chosen);
}
