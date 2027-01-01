import type { ScheduleView } from './types.ts';
import { showToast } from '/utils/toast-show.ts';
import type { ShiftType, ShiftTypeField } from './types.ts';
import { t, getLocale, formatTime } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { api } from '/api.js';
import { hourAxisText, isolateRange } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { safeHexColor } from '/utils/color.ts';
import { confirmModal } from '/components/modal/index.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { navigate } from '/shell/navigation.ts';
import { scheduleRouteForView } from '/utils/schedule-tabs.ts';
import { canEditType, clockMinutes, deleteUnlessGone, editDeleteMenu, foldHtml, formatHours, isFullDayShift, MINUTES_PER_DAY, openDialog, option, readOnly, renderSchedulePage, requestReload, retiredTypeIds, shiftMinutes, shiftTypeGroups, shiftUnitHtml, state } from './shared.ts';

// ZWEISPALTIG: Teil der vollbreiten Schedule-Seite (pages/schedule/index.ts) - ihre
// Zeilenlisten tragen deren Kopf und Bedienzeilen, kein eigenes Lesemass.

// Schichtfarben sind NUTZERFARBEN (freier Waehler im Formular); die Presets
// sind nur Startwerte. Eine Grenze gilt trotzdem: keine davon darf die STIMME
// imitieren. „Spaet" trug #7C3AED - eine Ziffer neben der Marke #6C3AED - und
// der Waehler-Default war die Marke selbst: eine Schicht im Quasi-Markenviolett
// liest sich im Kalender als Systemzustand statt als Inhalt (Eine-Stimme-Regel;
// Critique 2026-08-27 + Detektor design-system-color). Jetzt Magenta fuer die
// Abendschicht, und neue Typen starten auf dem Fruehschicht-Cyan.
// SEIT R14 (Re-Critique 2026-09-28, P9) stammt JEDER Preset-Ton aus der EINEN
// Startpalette `USER_COLORS` (utils/color.ts), die in Light UND Dark >= 3:1 auf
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
const SHARED_PRESETS = Object.freeze([
  { key: 'vacation', shortCode: 'V', startTime: null, endTime: null, color: '#78808C', icon: 'tree-palm' },
  { key: 'sick', shortCode: 'S', startTime: null, endTime: null, color: '#EF4444', icon: 'thermometer' },
]);

// Drei Vorlagen statt einer einzigen festen Liste - derselbe Quickstart-Weg
// (vormals nur Arbeitsschichten) deckt jetzt auch Schule und Universitaet ab.
// Die Zeiten sind Startwerte zum Anpassen, keine Behauptung universeller
// Richtigkeit - dieselbe Haltung wie die bestehenden Arbeits-Presets schon
// immer hatten ("Fruehschicht" 06-14 Uhr passt auch nicht jedem Betrieb).
export const PRESET_TEMPLATES = Object.freeze({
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
export const ALL_PRESETS = Object.freeze([...new Map(
  [...PRESET_TEMPLATES.work, ...PRESET_TEMPLATES.school, ...PRESET_TEMPLATES.university].map((preset) => [preset.key, preset]),
).values()]);

// DER KURZCODE SPRICHT DIE SPRACHE DES HAUSHALTS (R20, Re-Critique 2026-10-17
// a3 P2-3). `shortCode` oben ist der englische Stand ("E", "L", "S"), und er
// stand so in jeder Sprache: "S · Krank" neben "L · Spätschicht". Der Code
// kommt jetzt aus `schedule.presetCodes.<key>` (in jeder Vorlage eindeutig,
// test:schedule prueft das je Locale); Stunden heissen ueberall 1-4 und die
// 24-Stunden-Schicht "24" - Ziffern brauchen keine Uebersetzung. Gespeichert
// wird der Code beim Anlegen; bestehende Schichtarten behalten ihren.
const NUMERIC_PRESET_CODES = Object.freeze({ period1: '1', period2: '2', period3: '3', period4: '4', fullDay: '24' });

function presetShortCode(preset: any) {
  const numeric = (NUMERIC_PRESET_CODES as Record<string, string>)[preset.key];
  if (numeric) return numeric;
  const key = `schedule.presetCodes.${preset.key}`;
  const code = t(key);
  return code && code !== key ? code : preset.shortCode;
}

/**
 * The short code a preset is saved with: a word ("Early"), not a letter, so the month can show it. Numbers (lessons,
 * 24 h) stay. Matching what a household already has keeps using the letters of before.
 */
export function presetShortWord(preset: any) {
  const code = presetShortCode(preset);
  if (/^\d+$/.test(code)) return code;
  const key = `schedule.presetWords.${preset.key}`;
  const word = t(key);
  return word && word !== key ? word : code;
}

/**
 * Hat der Haushalt diese Vorlage schon? Ja bei ihrem Code von heute, dem
 * englischen von frueher (vor R20 angelegt), ihrem Namen in der eigenen
 * Sprache - ODER Symbol und Farbe der Vorlage. Code und Name allein reichen
 * nicht, weil die Vorlage beide in der Sprache dessen anlegt, der getippt hat:
 * eine deutsche "Frühschicht" mit Code F traf weder das englische E noch
 * "Early shift", und "Arbeit" legte sie ein zweites Mal an (Codex-Review
 * PR #2053, dasselbe Muster wie die Abfallvorlagen in pages/waste/). Symbol
 * und Farbe schreibt die Vorlage in jeder Sprache gleich, und kein Paar steht
 * in zwei Vorlagen (test:schedule).
 */
function presetAlreadyThere(preset: any, types = state.types) {
  const codes = new Set(types.map((type) => type.short_code));
  const names = new Set(types.map((type) => String(type.name ?? '').trim().toLowerCase()));
  const looks = new Set(types.map((type) => `${type.icon ?? ''}|${String(type.color ?? '').toUpperCase()}`));
  return codes.has(presetShortWord(preset)) || codes.has(presetShortCode(preset)) || codes.has(preset.shortCode)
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
// Only work shifts are made here, by button and by the picker: school and university are plans.
const BUTTON_TEMPLATES = new Set(['work']);

const quickstartButtons = () => visibleQuickstartTemplates().filter(([key]) => BUTTON_TEMPLATES.has(key));

function visibleQuickstartTemplates() {
  const hidden = new Set(state.hiddenTemplates ?? []);
  return QUICKSTART_TEMPLATES.filter(([key]) => !hidden.has(key));
}

export function shiftPresetLabel(key: string) {
  const labels = {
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
  return (labels as Record<string, string>)[key] ?? '';
}

// The picker in groups: what the work button makes, then absence, which every household needs. It
// follows the household's hidden sets like the button; school and university are plans.
function shiftPresetOptgroups() {
  const shared = new Set(SHARED_PRESETS.map((preset) => preset.key));
  const groups: any[] = [];
  for (const [templateKey, labelKey] of quickstartButtons()) {
    const presets = PRESET_TEMPLATES[templateKey as keyof typeof PRESET_TEMPLATES].filter((preset: any) => !shared.has(preset.key));
    if (presets.length) groups.push({ label: t(labelKey), presets });
  }
  const sharedPresets = ALL_PRESETS.filter((preset) => shared.has(preset.key));
  if (sharedPresets.length) groups.push({ label: t('schedule.presetShared'), presets: sharedPresets });
  return groups;
}

/** The way to the timetables, under the page's buttons and under the dialog's picker. */
export const plansLineHtml = (action: string) => '<button type="button" class="setup-plans-line" data-action="' + action + '"><span>' + esc(t('schedule.setup.toPlans')) + '</span><i data-lucide="chevron-right" class="sv-flip" aria-hidden="true"></i></button>';

export function shiftPresetOptions() {
  const groupsHtml = shiftPresetOptgroups().map((group) => '<optgroup label="' + esc(group.label) + '">'
    + group.presets.map((preset: any) => option(preset.key, shiftPresetLabel(preset.key))).join('')
    + '</optgroup>').join('');
  return option('', t('schedule.presetCustom'), true) + groupsHtml;
}

// DIE TAGESKARTE (Einrichten, Entwurf "Day map"): jede Schichtart als Zeile mit
// einem Lineal ueber 0-24 Uhr - Beginn, Ende und Dauer lesen sich als Balken, ein
// Nachtdienst laeuft ueber Mitternacht, ein 24-h-Dienst fuellt das ganze Lineal.
const AXIS_HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

/**
 * Pure: die Balken einer Schichtart auf dem 0-24-Uhr-Lineal, in Prozent. Eine
 * Schicht ueber Mitternacht (22-06) liefert ZWEI Stuecke, ein 24-h-Dienst
 * (Beginn = Ende) EINS ueber die volle Breite, eine Schichtart ohne Uhrzeiten
 * keines (sie hat kein Lineal, nur den Ganztags-Balken).
 */
function rulerSegments(type: ShiftType | null | undefined) {
  if (!type?.start_time || !type?.end_time) return [];
  const duration = shiftMinutes(type)!;
  const start = clockMinutes(type.start_time);
  const parts = duration >= MINUTES_PER_DAY ? [[0, MINUTES_PER_DAY]]
    : start + duration > MINUTES_PER_DAY ? [[start, MINUTES_PER_DAY], [0, start + duration - MINUTES_PER_DAY]]
      : [[start, start + duration]];
  return parts.map(([from, to]) => ({ left: (from / MINUTES_PER_DAY) * 100, width: ((to - from) / MINUTES_PER_DAY) * 100 }));
}

const percent = (value: any) => `${Math.round(value * 1000) / 1000}%`;

function rulerHtml(type: ShiftType | null | undefined) {
  const color = 'style="--shift-color:' + esc(safeHexColor(type!.color)) + '"';
  const segments = rulerSegments(type);
  if (!segments.length) return '<span class="setup-ruler setup-ruler--allday" aria-hidden="true" ' + color + '></span>';
  return '<span class="setup-ruler" aria-hidden="true" ' + color + '><span class="setup-ruler__track">'
    + segments.map((segment) => '<span class="setup-ruler__seg" style="left:' + percent(segment.left) + ';width:' + percent(segment.width) + '"></span>').join('')
    + '</span></span>';
}

function axisHtml() {
  return '<div class="setup-map__axis" aria-hidden="true"><span></span><span></span><span class="setup-map__ticks">'
    + AXIS_HOURS.map((hour) => '<span style="left:' + percent((hour / 24) * 100) + '">' + esc(hourAxisText(hour)) + '</span>').join('')
    + '</span><span></span></div>';
}

function shiftTypeListHtml(types = state.types) {
  // Those an earlier timetable left behind stand closed at the end; nothing is deleted.
  const retired = retiredTypeIds({ today: todayKey() });
  const old = types.filter((type) => retired.has(Number(type.id)));
  const groups = shiftTypeGroups(types.filter((type) => !retired.has(Number(type.id))));
  const titles: Record<string, string> = { timed: t('schedule.setup.groupWork'), allDay: t('schedule.setup.groupAway') };
  // Eine Gruppe allein braucht keinen Titel.
  const lone = groups.length === 1;
  const carrier = (list: ShiftType[]) => '<div class="row-carrier">' + list.map(shiftTypeRow).join('') + '</div>';
  // Whose types cannot be changed is said once above them, not in every row.
  const others = !readOnly() && types.some((type) => !canEditType(type));
  return '<div class="setup-map">' + (others ? '<p class="form-hint">' + esc(t('schedule.setup.othersTypes')) + '</p>' : '') + axisHtml() + groups.map((group) => '<div class="schedule-type-group" data-type-group="' + group.key + '">'
    + (lone ? '' : '<h3 class="schedule-type-group__title">' + esc(titles[group.key]) + '</h3>')
    + carrier(group.types) + '</div>').join('')
    + (old.length ? foldHtml('retired-types', t('schedule.setup.retiredTypes'), old.map((type) => type.name).join(', '), carrier(shiftTypeGroups(old).flatMap((group) => group.types))) : '')
    + '</div>';
}

/** Pure: die eine Zeile Uhrzeit einer Schichtart. */
function typeTimes(type: ShiftType | null | undefined) {
  if (!type?.start_time || !type?.end_time) return t('schedule.allDay');
  if (isFullDayShift(type)) return t('schedule.setup.fromTime', { time: formatTime(type.start_time) });
  return isolateRange(`${formatTime(type.start_time)}\u2013${formatTime(type.end_time)}`);
}

/** Pure: die Metazeile einer Schichtart - Uhrzeit, Dauer, Besitzer. */
function shiftTypeMeta(type: ShiftType | null | undefined, { owner = '' } = {}) {
  const minutes = shiftMinutes(type);
  return [typeTimes(type), minutes ? formatHours(minutes) : '', owner].filter(Boolean).join(' · ');
}

function shiftTypeRow(type: ShiftType) {
  const editable = canEditType(type);
  const name = type.name ?? '';
  const actions = editable
    ? editDeleteMenu({ key: `type-${type.id}`, name, edit: { action: 'edit-shift-type', id: type.id }, remove: { action: 'delete-shift', id: type.id } })
    : '';
  return `<div class="list-row schedule-type-row setup-map-row" data-shift-type="${type.id}"><span class="setup-map-row__lead">${shiftUnitHtml(type, { variant: 'tile' })}</span><div class="list-row__main"><span class="list-row__name">${esc(name)}</span><span class="list-row__meta">${esc(shiftTypeMeta(type))}</span></div><span class="setup-map-row__ruler">${rulerHtml(type)}</span>${actions}</div>`;
}

/** Die Schichtarten, an denen ein Feld haengt. */
function typesCarryingField(field: ShiftTypeField, types = state.types) {
  return types.filter((type) => (type.fields ?? []).some((item: any) => Number(item.id) === Number(field.id)));
}

// Ein Feld gehoert dem Haushalt, nicht einer Person - definiert einmal, an
// beliebig viele Schichttypen anheftbar (Phase 2), damit "Raum" nicht pro
// Schichttyp neu getippt werden muss. Anlegen darf jeder, aendern/loeschen
// nur wer es angelegt hat oder ein Admin - derselbe Massstab wie bei
// Schichttypen (canEditType() liest ohnehin nur created_by/canManageOthers,
// unabhaengig von der Tabelle).
function customFieldRow(field: ShiftTypeField) {
  const editable = canEditType(field);
  const actions = editable
    ? editDeleteMenu({ key: `field-${field.id}`, name: field.name, edit: { action: 'edit-custom-field', id: field.id }, remove: { action: 'delete-custom-field', id: field.id } })
    : '';
  // Where the field hangs is one sentence with the names; no tiles beside it.
  const carrying = typesCarryingField(field);
  const names = () => new Intl.ListFormat(getLocale(), { style: 'long', type: 'conjunction' }).format(carrying.map((type) => String(type.name ?? '')));
  const meta = carrying.length ? t('schedule.setup.fieldUsedBy', { types: names() }) : t('schedule.setup.fieldUnattached');
  return '<div class="list-row schedule-custom-field-row setup-field-row"><div class="list-row__main"><span class="list-row__name">' + esc(field.name) + '</span><span class="list-row__meta">' + esc(meta) + '</span></div>' + actions + '</div>';
}

/** The fields, those only the closed types carry closed at the end like them. */
function customFieldListHtml(fields = state.customFields) {
  const retired = retiredTypeIds({ today: todayKey() });
  const old = fields.filter((field) => {
    const carrying = typesCarryingField(field);
    return carrying.length > 0 && carrying.every((type) => retired.has(Number(type.id)));
  });
  const current = fields.filter((field) => !old.includes(field));
  const carrier = (list: ShiftTypeField[]) => '<div class="row-carrier">' + list.map(customFieldRow).join('') + '</div>';
  return (current.length ? carrier(current) : '')
    + (old.length ? foldHtml('retired-fields', t('schedule.setup.retiredTypes'), old.map((field) => field.name).join(', '), carrier(old)) : '');
}

// EIN VOLLER LEERZUSTAND JE SEITE (R18, 2026-10-07). "Eigene Felder" ist ein
// Nebenabschnitt unter den Schichtarten: sein Kopf nennt den Kontext, also
// traegt er die kompakte Form (ein Satz, der Anlege-Weg darunter) - nicht ein
// zweites Zeichen mit zweiter Ueberschrift unter der Liste.
function emptyCustomFieldsState() {
  return emptyStateHTML({
    compact: true,
    description: t('schedule.emptyCustomFieldsDescription'),
    actions: readOnly() ? [] : [{ label: t('schedule.createCustomField'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'open-create-custom-field' } }],
  });
}

// Eigene Felder haengen an Schichtarten - ohne eine gibt es nichts, woran ein
// Feld stuende, und der Abschnitt war nur ein zweiter Leerzustand mit eigenem
// Anlege-Knopf unter dem ersten (A2 P2).
function customFieldsSection() {
  if (!state.types.length) return '';
  return '<section class="schedule-library schedule-library--custom-fields"><div class="schedule-library__head"><h2 class="u-section-title">' + esc(t('schedule.customFields')) + '</h2>'
    + (state.customFields.length && !readOnly() ? '<button type="button" class="btn btn--secondary btn--sm" data-action="open-create-custom-field"><i data-lucide="plus" aria-hidden="true"></i>' + esc(t('schedule.createCustomField')) + '</button>' : '') + '</div>'
    + (state.customFields.length ? customFieldListHtml() : emptyCustomFieldsState())
    + '</section>';
}

// Eine leere Typenliste zwingt sonst dazu, jeden Preset einzeln ueber das
// Anlegen-Formular durchzuklicken, obwohl der Waehler dort (shiftPresetOptions)
// sie schon alle kennt - der Reibungspunkt war die Wiederholung, nicht das
// Fehlen der Presets selbst. Drei Vorlagen statt einer, weil dieselbe
// Bequemlichkeit fuer Schule/Uni genauso gilt wie fuer Arbeit. „Manuell
// anlegen" bleibt letzte Wahl (Grammatik-Praezedenz), fuer wer lieber sofort
// einen eigenen Typ benennt.
function emptyShiftTypesState() {
  return emptyStateHTML({
    icon: 'calendar-clock',
    title: t('schedule.emptyShiftTypesTitle'),
    description: t('schedule.emptyShiftTypesDescription'),
    // DER FAB IST DER EINE ANLEGE-WEG (Critique 2026-10-16, D5): „+ Schichtart"
    // steht auf diesem Reiter immer da. Hier stand er ein zweites Mal als
    // vierte gleichrangige Pille neben den drei Vorlagen; die Vorlagen bleiben
    // als kleine Sekundaerknoepfe - ein Angebot neben dem Weg, kein zweiter.
    actions: readOnly() ? [] : quickstartButtons().map(([key, labelKey]) => ({
      label: t(labelKey), icon: 'sparkles', tone: 'secondary', className: 'btn--sm',
      attrs: { 'data-action': 'quick-start-shifts', 'data-template': key },
    })),
  });
}

/**
 * Der Einrichten-Reiter (Inhalt von `.schedule-content`): drei Abschnitte mit
 * ihren Titeln auf der Buehne - Schichtarten (Tageskarte, Schnellstart),
 * Rotationen, eigene Felder. Jede Liste liegt in EINEM `.row-carrier`; Kopf und
 * Traeger stehen zusammen im Abschnitt (ein Traeger mit `overflow: hidden`
 * allein im Raster des Ports kann auf Hoehe 0 schrumpfen).
 */
function shiftTypesPanel() {
  const locked = readOnly();
  const list = state.types.length ? shiftTypeListHtml() : emptyShiftTypesState();
  // R24 (Critique G1-Schichtplan-P3-2): der Schnellstart SAGT, was er tut -
  // „Typische Schichtarten anlegen:" vor den Vorlagen -, und die Vorlagen sind
  // kleine Sekundaerknoepfe wie die Vorlagen der Entsorgung. Er steht unter der
  // Liste, leise: erreichbar fuer die zweite Vorlage, ohne den Blick zu ziehen;
  // im Leerzustand sind die Vorlagen die Hauptaktion.
  const quickstart = !locked && state.types.length && quickstartButtons().length ? '<div class="schedule-quickstart-actions schedule-quickstart-actions--more" role="group" aria-labelledby="schedule-quickstart-label">'
    + '<span class="schedule-quickstart-actions__label u-meta" id="schedule-quickstart-label">' + esc(t('schedule.quickStartShiftTypes')) + '</span>'
    + quickstartButtons().map(([template, key]) => '<button type="button" class="btn btn--secondary btn--sm" data-action="quick-start-shifts" data-template="' + template + '"><i data-lucide="sparkles" aria-hidden="true"></i>' + esc(t(key)) + '</button>').join('')
    + '</div>' : '';
  return '<section class="schedule-library schedule-library--shifts" aria-label="' + esc(t('schedule.shiftTypes')) + '">'
    + list + quickstart + plansLineHtml('setup-plans') + '</section>'
    + customFieldsSection();
}

/** data-action-Handler dieses Reiters (Klick-Delegat in pages/schedule/index.ts). Ein Handler, der `{ reload: true, asked }` liefert, laesst die Huelle neu laden, zeichnen und melden. */
const actions = {
  // `button.disabled` statt eines `state.types.length`-Torwaechters: der
  // alte Wachposten blockierte JEDE weitere Vorlage, sobald irgendein Typ
  // existierte - richtig, solange es nur eine Vorlage gab, falsch, sobald
  // ein Haushalt z.B. "Arbeit" fuer ein Mitglied und spaeter "Schule" fuer
  // ein anderes braucht. Ein bereits vorhandener Kurzcode wird stattdessen
  // je Preset uebersprungen, nicht der ganze Lauf verweigert - ein zweiter
  // Klick auf dieselbe Vorlage legt so nichts doppelt an. `finally` statt
  // nur dem Erfolgspfad: schlaegt ein Preset mitten in der Schleife fehl
  // (Netzwerk, doppelter Kurzcode einer eigenen Anlage), sollen die bereits
  // angelegten trotzdem sichtbar werden.
  'quick-start-shifts': async (button: HTMLElement) => {
    (button as HTMLButtonElement).disabled = true;
    const template = PRESET_TEMPLATES[button.dataset.template as keyof typeof PRESET_TEMPLATES] ?? [];
    const existing = [...state.types];
    let createdCount = 0;
    try {
      for (const preset of template) {
        // Schon da: presetAlreadyThere() - Code, Name oder Symbol und Farbe.
        if (presetAlreadyThere(preset, existing)) continue;
        const code = presetShortWord(preset);
        await api.post('/schedule/shift-types', {
          name: shiftPresetLabel(preset.key),
          short_code: code,
          start_time: preset.startTime,
          end_time: preset.endTime,
          color: preset.color,
          icon: preset.icon,
        });
        createdCount += 1;
      }
    } finally {
      await reloadAfterSave(() => requestReload());
      renderSchedulePage();
    }
    // Zaehlend statt "Gespeichert." fuer beide Faelle (S-11): ein erneuter
    // Klick auf dieselbe Vorlage legt nichts mehr an (siehe Kommentar oben,
    // presetAlreadyThere() ueberspringt jede schon vorhandene Vorlage) - das war
    // vorher nicht vom Erfolgsfall zu unterscheiden.
    showToast(
      createdCount > 0 ? t('schedule.quickStartCreated', { count: createdCount }) : t('schedule.quickStartNothingNew'),
      'success'
    );
    return;
  },
  'edit-shift-type': async (button: HTMLElement) => {
    const type = state.types.find((item) => Number(item.id) === Number(button.dataset.id));
    if (type && canEditType(type)) openDialog('shift-type-edit', type);
    return;
  },
  // Ein Schichttyp verschwand frueher mit einem Klick, ohne Undo (S-01): jede Loeschung
  // im Modul fragt zurueck, mit demselben confirmModal-Aufbau wie 'setup-delete-pattern'.
  'delete-shift': async (button: HTMLElement) => {
    const type = state.types.find((item) => Number(item.id) === Number(button.dataset.id));
    const confirmed = await confirmModal(
      t('schedule.deleteShiftTypeTitle'),
      { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteShiftTypeDetail', { name: type?.name ?? '' }) },
    );
    if (!confirmed) return;
    await deleteUnlessGone(`/schedule/shift-types/${button.dataset.id}`, 'schedule_shift_type_not_found');
    return { reload: true, asked: true };
  },
  'setup-plans': async () => { await navigate(scheduleRouteForView('plans')); },
  'open-create-custom-field': async () => {
    openDialog('custom-field');
    return;
  },
  'edit-custom-field': async (button: HTMLElement) => {
    const field = state.customFields.find((item) => Number(item.id) === Number(button.dataset.id));
    if (field) openDialog('custom-field', field);
    return;
  },
  // Kaskadiert serverseitig ueber Zuordnung UND Werte (ON DELETE CASCADE,
  // Migration 189) - anders als ein Schichttyp (409, solange er noch
  // referenziert ist) ist das Loeschen eines Feldes eine bewusst
  // bestaetigte Aktion, deshalb die Rueckfrage hier statt eines
  // Server-Schutzes.
  'delete-custom-field': async (button: HTMLElement) => {
    const field = state.customFields.find((item) => Number(item.id) === Number(button.dataset.id));
    const affected = state.types.filter((type) => (type.fields ?? []).some((f: ShiftTypeField) => Number(f.id) === Number(button.dataset.id))).length;
    const confirmed = await confirmModal(
      t('schedule.deleteCustomFieldTitle', { name: field?.name ?? '' }),
      { danger: true, confirmLabel: t('schedule.delete'), detail: t('schedule.deleteCustomFieldDetail', { count: affected }) },
    );
    if (!confirmed) return;
    await deleteUnlessGone(`/schedule/custom-fields/${button.dataset.id}`, 'schedule_custom_field_not_found');
    return { reload: true, asked: true };
  },
};

const readSafeActions = ['setup-plans'];

/** Der Reiter-Deskriptor: die Huelle (pages/schedule/index.ts) schlaegt ihn nur nach. */
export const view: ScheduleView = {
  id: 'setup',
  render: shiftTypesPanel,
  fabIntent: () => 'setup',
  actions,
  readSafeActions,
  testApi: { shiftTypeGroups, shiftTypeListHtml, shiftTypesPanel, PRESET_TEMPLATES, presetShortCode, presetAlreadyThere, NUMERIC_PRESET_CODES, shiftTypeRow, shiftTypeMeta, emptyShiftTypesState, emptyCustomFieldsState, customFieldsSection, rulerSegments, typesCarryingField },
};
