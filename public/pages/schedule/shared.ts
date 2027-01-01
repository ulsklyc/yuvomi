import type { Tally } from './types.ts';
import type { SchedulePageState, ScheduleStatistics } from './types.ts';
import type { ScheduleHost } from './types.ts';
import type { ScheduleEntry, SchedulePerson, ShiftType, ShiftTypeField, UiEvent } from './types.ts';
import { api } from '/api.js';
import { t, getNumberFormat } from '/i18n.js';
import { clockText, dayNumberText, shiftTimeText, shiftTimeShortText } from '/utils/date-format.ts';
import { esc, REQUIRED_MARK } from '/utils/html.ts';
import { shiftTypeLabel, shortCodeAddsToName } from '/utils/shift-label.ts';
import { todayKey, parseLocalDateKey, addLocalDays } from '/shared/date.ts';
import { emptyStateHTML } from '/utils/empty-state.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { isNavModuleReadOnly } from '/permissions.ts';
import { USER_COLOR_DEFAULT, safeHexColor } from '/utils/color.ts';
import { colorPickerHtml } from '/utils/color-picker.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { timeGridDayHeadHtml } from '/utils/time-grid.ts';
import { errorSentence, isAlreadyDeleted } from '/utils/friendly-error.ts';
import { countsAsWork } from '/utils/schedule-plan.ts';
import { shiftMinutes, MINUTES_PER_DAY, clockMinutes, hasClockTimes, isFullDayShift, isNightShift, overlayLabel, continuesInto, compactSpanText, longSpanText, entryClockState, dayRows, personNow, rowTitle, rowMeta, rowSpokenName, isTimetableDay, personNowText } from '/utils/schedule-today.ts';
export {
  shiftMinutes, MINUTES_PER_DAY, clockMinutes, hasClockTimes, isFullDayShift, isNightShift, overlayLabel, continuesInto, compactSpanText, longSpanText, entryClockState, dayRows, personNow, rowTitle, rowMeta, rowSpokenName, isTimetableDay, personNowText,
};

// ---------------------------------------------------------------------------
// Seitenzustand, den die Huelle (pages/schedule/index.ts) und alle Reiter teilen.
// Ein ES-Modul-Binding ist fuer den Importeur schreibgeschuetzt, deshalb hat
// jedes `let` hier einen Setter; gelesen wird ueber die lebendige Bindung.
// ---------------------------------------------------------------------------
export let root: HTMLElement;
export const setRoot = (value: any) => { root = value; };
export let currentUserId: number | null = null;
export const setCurrentUserId = (value: any) => { currentUserId = value; };
export let canManageOthers = false;
export const setCanManageOthers = (value: any) => { canManageOthers = value; };
// Der Vorgabewert gilt nur, bevor jemals entschieden wurde (render() in
// pages/schedule/index.ts entscheidet beim ersten Laden und danach nie wieder).
export let activeView = 'day';
export const setActiveView = (value: any) => { activeView = value; };
export let state: SchedulePageState = { users: [], types: [], customFields: [], patterns: [], overrides: [], extras: [], entries: [], warnings: [], reminderOffsetMinutes: null, weeklyHours: null, overtimeEnabled: true, hiddenTemplates: [] };
export const setState = (value: any) => { state = value; };
export let statistics: ScheduleStatistics = { userId: null, range: 'current', monthFrom: '', monthTo: '', from: '', to: '', entries: [], previous: [], bounds: null, loading: false, error: false };
export const setStatistics = (value: any) => { statistics = value; };
// Generationszaehler gegen ein Wettrennen zweier ueberlappender Ladevorgaenge
// (schnelles Tab-Wechseln/Woche-Vor-Zurueck/erneutes Absenden des Filters):
// jeder Aufruf reserviert sich vor dem eigentlichen Fetch die naechste Nummer,
// und nur wer beim Zurueckkommen noch die AKTUELLE Nummer traegt, darf sein
// Ergebnis uebernehmen.
export let statisticsRequestId = 0;
export const bumpStatisticsRequestId = () => ++statisticsRequestId;
// The household members of GET /schedule/household-members, in household order.
export let members: SchedulePerson[] = [];
export const setMembers = (value: SchedulePerson[]) => { members = value; };

// Die Huelle haengt hier ihre Neuzeichnen-/Aktivieren-Funktionen ein, damit ein
// Reiter sie rufen kann, ohne die Huelle zu importieren (kein Importzyklus).
const host = {} as ScheduleHost;
export function registerScheduleHost(next: ScheduleHost) { Object.assign(host, next); }
export const renderSchedulePage = () => host.renderPage();
export const requestActivate = (view: string, options: Record<string, unknown>) => host.activateView(view, options);
// Neu laden nach einem Schreibvorgang (Seitendaten + das, was der offene Reiter nachzieht).
export const requestReload = () => host.reloadAfterWrite();
// The same after days were written: only what shows days is loaded again.
export const requestDaysReload = () => host.reloadDays();
// Die geteilten Dialoge wohnen in der Huelle: 'create', 'pattern-edit', 'override-edit',
// 'extra-edit', 'shift-type-edit', 'custom-field'.
export const openDialog = (name: string, ...args: any[]) => host.dialogs[name](...args);

/**
 * Loeschen, das schon erledigt ist (jemand anderes war schneller), ist kein
 * Fehler: `reason` nennt, was hier geloescht werden sollte.
 */
export async function deleteUnlessGone(path: string, reason: string) {
  try {
    await api.delete(path);
  } catch (error) {
    if (!isAlreadyDeleted(error, reason)) throw error;
  }
}



const SHIFT_COLOR_FALLBACK = USER_COLOR_DEFAULT;

export const option = (value: any, label: string, selected = false) => `<option value="${esc(String(value ?? ''))}"${selected ? ' selected' : ''}>${esc(label)}</option>`;

export const userName = (id: number) => state.users.find((user) => Number(user.id) === Number(id))?.display_name
  || state.users.find((user) => Number(user.id) === Number(id))?.username
  || String(id);

export const selectedOwner = () => currentUserId ?? state.users[0]?.id ?? '';

/**
 * Nur-lesen-Mitglied fuer das Schedule-Modul (Modulrecht 'read'): der Server
 * blockt jedes POST/PUT/DELETE unter /schedule ohnehin mit 403 (zentrales Gate,
 * server/index.js + moduleAccessVerdict()) - diese Abfrage ist die ehrliche
 * UI-Entsprechung dazu, nicht die eigentliche Sperre. Als Funktion statt einer
 * Konstante, weil ein Rechtewechsel ohne Reload ankommt und jedes Re-Render neu
 * fragen soll. Selbes Muster wie readOnly() in public/pages/waste/common.ts.
 */
export function readOnly() {
  return isNavModuleReadOnly('schedule');
}

// canWrite/canEditType tragen jetzt BEIDE Achsen: die Eigentuemer-Pruefung
// (wem gehoert die Zeile) UND das Modul-Nur-lesen-Recht (darf diese Person
// ueberhaupt etwas im Modul schreiben, egal wessen Zeile). Eine zentrale
// Stelle statt eines Extra-`&& !readOnly()` an jeder Aufrufstelle - patternCard(),
// shiftTypeCard(), customFieldRow(), overrideRows() und extraRows() lesen
// beide Funktionen ohnehin schon fuer ihre "gehoert es mir"-Frage.
export const canWrite = (userId: number) => !readOnly() && (canManageOthers || Number(userId) === Number(currentUserId));

// Ein Schichttyp gehoert dem Haushalt und nicht einer Person: jeder darf einen
// anlegen, aendern und loeschen nur der Ersteller oder ein Admin. Ein Typ, dessen
// Ersteller nicht mehr da ist, traegt `created_by = null` und liegt bei den Admins.
// Ohne diese Pruefung stuenden Formular und Loeschknopf bei jedem - und endeten
// verlaesslich in 403.
export const canEditType = (type: ShiftType | null | undefined) => !readOnly() && (canManageOthers
  || (type?.created_by != null && Number(type.created_by) === Number(currentUserId)));

// Die Spanne im Zeitformat des Nutzers (R23, D11): hier stand sie roh als
// "22:00-06:00", auch wer 12 Stunden eingestellt hat, und anders als dieselbe
// Schicht im Kalender. Jetzt fragen beide utils/date-format.ts.
export const clockLabel = (shiftType: ShiftType | null | undefined) => shiftTimeText(shiftType) || t('schedule.allDay');

// DER SATZ DER APP, NIE DER DES SERVERS (#1909). Bis dahin ordnete diese
// Seite drei Texte des Servers an ihrem WORTLAUT einem Satz zu (S-02) und
// zeigte jeden anderen unveraendert - englisch, in jeder Sprache. Jetzt nennt
// der Server den Fall (`reason`, server/routes/schedule.js), und
// utils/friendly-error.ts (CASE_MESSAGES) haelt den Satz dazu: "Von nach Bis"
// (#1777), Schichtart noch in Benutzung, Zyklus zu kurz, keine Schichtart
// gewaehlt, und was es inzwischen nicht mehr gibt. Alles andere bekommt den
// allgemeinen Satz.
export function scheduleErrorMessage(error: unknown) {
  return errorSentence(error);
}

export function monthKey(dateKey = todayKey()) { return dateKey.slice(0, 7); }

export function formatHours(minutes: number) {
  const hours = minutes / 60;
  // Locale-abhaengiges Dezimaltrennzeichen (Komma im Deutschen) statt eines
  // festen toFixed(1) - der geteilte Zahlenformatierer (i18n.js) traegt
  // dieselbe Rundung auf eine Nachkommastelle, faellt aber bei einer ganzen
  // Zahl von selbst auf keine Nachkommastelle zurueck (minimumFractionDigits
  // bleibt bei 0), genau das vorherige "9" statt "9.0".
  const value = getNumberFormat({ maximumFractionDigits: 1 }).format(hours);
  return t('schedule.hoursValue', { value });
}

/** Zeit und Dauer einer Schichtart in einer Zeile ("06:00 - 14:00 · 8 h"); ein 24-h-Dienst nennt seine Dauer selbst, ohne Zeiten steht "ganztaegig". */
export function shiftTimeLine(type: Partial<ShiftType> | null | undefined) {
  if (!hasClockTimes(type)) return t('schedule.allDay');
  return shiftTimeText(type) + (isFullDayShift(type) ? '' : ' · ' + formatHours(shiftMinutes(type)));
}

/**
 * SCHICHTARTEN NACH TAGESZEIT, GANZTAEGIGES FUER SICH (R20, Re-Critique
 * 2026-10-17 a3 P3). Die Liste kam lexikalisch vom Server: "24 · 24-Stunden",
 * "E · Fruehschicht", "S · Krank", "N · Nachtschicht", "LAB · Praktikum" -
 * Urlaub zwischen Vorlesung und Tagschicht. Jetzt zwei Gruppen: mit Uhrzeit,
 * nach Beginn sortiert (dann Name), und ganztaegig (Urlaub, Krank) nach Name.
 * Pure, damit test:schedule die Ordnung ohne DOM prueft.
 */
export function shiftTypeGroups(types = state.types) {
  const byName = (a: ShiftType, b: ShiftType) => String(a.name ?? '').localeCompare(String(b.name ?? ''));
  const timed = types.filter((type) => type.start_time && type.end_time)
    .sort((a, b) => a.start_time!.localeCompare(b.start_time!) || byName(a, b));
  const allDay = types.filter((type) => !(type.start_time && type.end_time)).sort(byName);
  return [
    { key: 'timed', label: t('schedule.typesWithTime'), types: timed },
    { key: 'allDay', label: t('schedule.allDay'), types: allDay },
  ].filter((group) => group.types.length);
}

/**
 * The lesson types an earlier timetable left behind: only switched-off rotations use them, and no day since 30 days
 * ago carries one. The pickers keep them behind "more".
 */
export function retiredTypeIds({ patterns = state.patterns, overrides = state.overrides, extras = state.extras, today = todayKey() } = {}): Set<number> {
  const off = new Set<number>();
  const used = new Set<number>();
  for (const pattern of patterns) {
    for (const day of pattern.days ?? []) if (day.shift_type_id != null) (pattern.is_active ? used : off).add(Number(day.shift_type_id));
  }
  const since = addLocalDays(today, -30);
  for (const row of [...overrides, ...extras]) if (row.shift_type_id != null && row.date_key >= since) used.add(Number(row.shift_type_id));
  return new Set([...off].filter((id) => !used.has(id)));
}

const openFolds = new Set<string>();
/** A tap on the head of a closed group: the page is drawn again as it was left. */
export function toggleFold(id: string) {
  if (!openFolds.delete(id)) openFolds.add(id);
}
export const resetFolds = () => openFolds.clear();

/** A group that is closed until asked for; `sub` says what is inside. */
export function foldHtml(id: string, title: string, sub: string, body: string) {
  return `<details class="sv-fold"${openFolds.has(id) ? ' open' : ''}><summary class="sv-fold__head" data-action="sv-fold" data-fold="${esc(id)}">`
    + `<span class="sv-fold__title">${esc(title)}<small>${esc(sub)}</small></span><i data-lucide="chevron-down" aria-hidden="true"></i></summary>`
    + `<div class="sv-fold__body">${body}</div></details>`;
}

export function typeOptions(selected: any, includeFree = true) {
  const free = includeFree ? option('', t('schedule.freeDay'), selected == null || selected === '') : '';
  return `${free}${state.types.map((type) => option(type.id, shiftTypeLabel(type), Number(selected) === Number(type.id))).join('')}`;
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
  const ids = new Set((members).map((person) => Number(person.id)));
  for (const row of [...state.patterns, ...state.overrides, ...state.extras]) ids.add(Number(row.user_id));
  return ids;
}

export function userOptions(selected: any) {
  const eligible = ownerIds();
  return state.users.filter((user) => eligible.has(Number(user.id)) && (canManageOthers || Number(user.id) === Number(currentUserId))).map((user) => option(user.id, user.display_name || user.username, Number(selected) === Number(user.id))).join('');
}

// Label und Feld gehoeren zusammen: ohne `for`/`id` hoerte ein Screenreader
// in beiden Schichtplan-Dialogen nur "Eingabefeld" (A2 P1-1). Das erste
// beschriftbare Feld des Controls (input ausser hidden, select, textarea)
// bekommt eine fortlaufende id, sofern es keine eigene traegt; die
// Datumsauswahl benennt ihr inneres Feld selbst ueber ihr `label`-Attribut,
// der Symbol-Knopf ueber seinen Text.
let formFieldSeq = 0;

const LABELABLE_CONTROL = /<(input|select|textarea)\b(?![^>]*\stype="hidden")([^>]*)>/;

// DER STERN FOLGT DER PFLICHT (R23, D8, Q1): traegt das Feld `required`, steht
// hinter seinem Label `REQUIRED_MARK` - die Dialoge mischen Pflicht- und
// Kannfelder. Filterzeilen (Statistik-Zeitraum) fragen nichts ab, was man
// vergessen koennte, und schalten ihn mit `{ star: false }` ab.
const REQUIRED_CONTROL = /^\s*<(?:input|select|textarea|yuvomi-datepicker)\b(?![^>]*type="color")[^>]*\srequired\b/;

export function formField(label: string, control: string, className = '', { star = true } = {}) {
  let html = control;
  let forAttr = '';
  const match = LABELABLE_CONTROL.exec(control);
  if (match) {
    const own = /\sid="([^"]+)"/.exec(match[2]);
    const id = own ? own[1] : 'schedule-field-' + (++formFieldSeq);
    if (!own) html = control.slice(0, match.index) + '<' + match[1] + ' id="' + id + '"' + control.slice(match.index + 1 + match[1].length);
    forAttr = ' for="' + id + '"';
  }
  const mark = star && REQUIRED_CONTROL.test(control) ? REQUIRED_MARK : '';
  return '<div class="form-field ' + className + '"><label class="form-label"' + forAttr + '>' + esc(label) + mark + '</label>' + html + '</div>';
}

// Die Farbe ist der geteilte Waehler (utils/color-picker.ts, Critique R24
// E6): eine radiogroup, also eine Gruppe mit sichtbarem Namen statt eines
// `<label for>` - formField() wuerde sonst das "Eigene"-Feld darin benennen.
export function colorField(value: any) {
  const labelId = 'schedule-color-label-' + (++formFieldSeq);
  return '<div class="form-field schedule-color-field"><span class="form-label" id="' + labelId + '">' + esc(t('schedule.color')) + '</span>'
    + colorPickerHtml({ name: 'color', value: value ?? SHIFT_COLOR_FALLBACK, labelledBy: labelId }) + '</div>';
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
export function editDeleteMenu({ key, name, edit, remove }: { key: string; name: string; edit: Record<string, unknown>; remove: Record<string, unknown> }) {
  return '<span class="row-actions schedule-row-actions">' + rowMenuHtml({
    id: `schedule-menu-${key}`,
    label: t('common.moreActionsNamed', { name }),
    items: [
      { ...edit, icon: 'pencil', label: t('common.edit') },
      { ...remove, icon: 'trash-2', label: t('schedule.delete'), danger: true },
    ],
  }) + '</span>';
}

/**
 * OHNE eine einzige Schichtart und ohne irgendetwas Geplantes (Re-Critique 2026-09-28, A2 P2-6) zeigt jeder Reiter ausser
 * Einrichten EINEN Leerzustand mit EINEM Weg (zu Einrichten), und der FAB legt dort die fehlende Schichtart an
 * (scheduleFabIntent()): mehrere Leerzustaende mit je einem Anlege-Knopf waeren vier Wege in dieselbe Sackgasse, nur der erste
 * nennte die Vorbedingung. Sobald es eine Schichtart gibt - oder schon etwas geplant ist, etwa ein freier Tag -, kommen die
 * Reiter mit ihrem Inhalt zurueck.
 */
export function planningNeedsShiftTypes() {
  return !state.types.length && !state.patterns.length && !state.overrides.length && !state.extras.length && !state.planCount;
}

export function emptyPlanningNeedsTypesState() {
  return emptyStateHTML({
    icon: 'calendar-clock',
    title: t('schedule.planningNeedsTypesTitle'),
    description: t('schedule.planningNeedsTypesDescription'),
    action: { label: t('schedule.goToSetup'), icon: 'arrow-right', tone: 'secondary', attrs: { 'data-action': 'go-to-shift-types' } },
  });
}

// S-07: ohne einen einzigen Schichttyp fuehrt "Schichtplan hinzufuegen" in
// dasselbe Anlege-Formular, dessen Muster-Modus dann nichts zum Waehlen hat
// (typeOptions() liefert nur "Freier Tag") - derselbe Hinweistext wie im
// Anlege-Formular (schedule.noShiftTypesHint, S-02/S-07), hier an die
// Beschreibung angehaengt statt eines zweiten, aehnlich klingenden Schluessels.
export function emptyPatternState() {
  const description = state.types.length
    ? t('schedule.emptyPatternsDescription')
    : `${t('schedule.emptyPatternsDescription')} ${t('schedule.noShiftTypesHint')}`;
  return emptyStateHTML({
    icon: 'calendar-clock',
    title: t('schedule.emptyPatternsTitle'),
    description,
    action: readOnly() ? null : { label: t('schedule.addPattern'), icon: 'plus', tone: 'secondary', attrs: { 'data-action': 'open-create', 'data-view': 'entry' } },
  });
}

/** The values of a form without file fields, so every one is a string. */
export function formData(form: HTMLFormElement) {
  return Object.fromEntries(new FormData(form)) as Record<string, string>;
}

export function formValue(form: HTMLFormElement, name: string, fallback = '') {
  return (form.elements?.namedItem(name) as HTMLInputElement | null)?.value || form.querySelector<HTMLInputElement>('[name="' + name + '"]')?.value || fallback;
}

// ---------------------------------------------------------------------------
// Bausteine des Schichtplans: die EINE Schichteinheit, Personen-
// scheibe, Tageskopf und die Zaehlung. Alle Reiter benutzen sie, keiner baut
// eine eigene Fassung. Markup + Regeln: schedule.css (`.schedule-shift`).
// ---------------------------------------------------------------------------

const SHIFT_VARIANTS = ['block', 'bar', 'pill', 'tile'];

// Wochentag nach Index (0 = Sonntag, wie Date#getDay). Die Woerterbuchschluessel stehen ausgeschrieben da:
// test:i18n findet nur vollstaendige Schluessel, keine zusammengesetzten.
export const weekdayShortByIndex = (index: number) => [
  t('calendar.dayShortSunday'), t('calendar.dayShortMonday'), t('calendar.dayShortTuesday'), t('calendar.dayShortWednesday'),
  t('calendar.dayShortThursday'), t('calendar.dayShortFriday'), t('calendar.dayShortSaturday'),
][((index % 7) + 7) % 7];
export const weekdayLongByIndex = (index: number) => [
  t('calendar.dayLongSunday'), t('calendar.dayLongMonday'), t('calendar.dayLongTuesday'), t('calendar.dayLongWednesday'),
  t('calendar.dayLongThursday'), t('calendar.dayLongFriday'), t('calendar.dayLongSaturday'),
][((index % 7) + 7) % 7];

/** Das Kuerzel einer Schichtart, ersatzweise der erste Buchstabe ihres Namens. */
export function shiftCode(type: Partial<ShiftType> | null | undefined) {
  const code = String(type?.short_code ?? '').trim();
  return code || String(type?.name ?? '').trim().slice(0, 1).toUpperCase() || '?';
}

/**
 * Die EINE Schichteinheit - der Ereignisblock des Kalenders (Vollton-Kante,
 * `--tint-surface`-Flaeche, Tinte aus der Nutzerfarbe). `variant`:
 *   'block' Kuerzel + dichte Zeit ("6-14", Raster/Kalenderzelle, hochkant)
 *   'bar'   Kuerzel + Name + Zeitspanne (Zeile, Hero)
 *   'pill'  Kuerzel + Name (Legende, Chip)
 *   'tile'  nur das Kuerzel (Wochenstreifen, Matrix)
 * `plan`: stammt aus dem Rhythmus, nicht fuer den Tag eingetragen - zurueck-
 * genommen (gestrichelte Kante, Waschung), nie per opacity. `free`: ein freier
 * Tag ohne Schichtart ("-"). Der Name der Schichtart wird maskiert.
 */

export function shiftUnitHtml(type: ShiftType | null | undefined, { variant = 'bar', plan = false, free = false, values = null, nameOnly = false }: { variant?: string; plan?: boolean; free?: boolean; values?: Record<string, string> | null; nameOnly?: boolean } = {}) {
  const kind = SHIFT_VARIANTS.includes(variant) ? variant : 'bar';
  const planClass = plan ? ' schedule-shift--plan' : '';
  if (free || !type) {
    const label = t('schedule.freeDay');
    return '<span class="schedule-shift schedule-shift--' + kind + ' schedule-shift--free' + planClass + '" title="' + esc(label) + '">'
      + '<span class="schedule-shift__code">\u2013</span>'
      + (kind === 'tile' || kind === 'block' ? '<span class="sr-only">' + esc(label) + '</span>' : '<span class="schedule-shift__name">' + esc(label) + '</span>')
      + '</span>';
  }
  const timed = hasClockTimes(type);
  const span = timed ? shiftTimeText(type) : t('schedule.allDay');
  const code = '<span class="schedule-shift__code">' + esc(shiftCode(type)) + '</span>';
  const name = '<span class="schedule-shift__name">' + esc(type.name ?? '') + '</span>';
  // Das Kuerzel steht nur, wo es etwas sagt, was der Name nicht schon sagt ("24" vor
  // "24-Stunden-Schicht" doppelt ihn, shift-label.ts) - Kachel und Block tragen es immer.
  // Ein Wert aus einem "im Kalender zeigen"-Feld (das Fach) ersetzt den Namen; das Kuerzel bleibt dann immer stehen.
  const label = overlayLabel(type, values ?? {});
  const lead = label || shortCodeAddsToName(shiftCode(type), type.name) ? code : '';
  const shown = label ? '<span class="schedule-shift__name schedule-shift__name--subject">' + esc(label) + '</span>' : name;
  let inner;
  if (kind === 'tile') inner = code + '<span class="sr-only">' + esc((type.name ?? '') + (label ? ', ' + label : '')) + '</span>';
  else if (kind === 'block') inner = code + (label ? '<span class="schedule-shift__label">' + esc(label) + '</span>' : '') + '<span class="schedule-shift__time">' + esc(shiftTimeShortText(type)) + '</span>';
  // `nameOnly`: a list that names its types says each once, without "Early Early shift" beside the colour.
  else if (kind === 'pill') inner = (nameOnly ? '' : lead) + shown;
  else inner = lead + '<span class="schedule-shift__text">' + shown + '<span class="schedule-shift__time">' + esc(span) + '</span></span>';
  return '<span class="schedule-shift schedule-shift--' + kind + planClass + (timed ? '' : ' schedule-shift--allday') + '"'
    + ' style="--shift-color:' + esc(safeHexColor(type.color, SHIFT_COLOR_FALLBACK)) + '" title="' + esc((type.name ?? '') + (label ? ' \u00b7 ' + label : '') + ' \u00b7 ' + span) + '">' + inner + '</span>';
}

/**
 * Die Scheibe einer Person: Foto oder Initialen auf ihrer Farbe - dieselbe wie
 * in den Personenfiltern (components/user-multi-select.ts). `person` traegt
 * `display_name`, `avatar_color`, `avatar_data` (Haushaltsmitglieder) oder
 * `color`.
 */
export function personDiscHtml(person: SchedulePerson, { size = 24 } = {}) {
  if (!person) return '';
  return renderAvatarStack([{ ...person, display_name: person.display_name || person.username || '', color: person.avatar_color ?? person.color }], { size, maxVisible: 1 });
}

/**
 * Der Kopf eines Tages: kurzer Wochentag und Ziffer, heute als Akzentkreis auf
 * der Ziffer (der Tageskopf des Kalenders, utils/time-grid.ts). `attrs` wie dort
 * (Rolle, data-action).
 */
export function dayHeadHtml(dateKey: string, { today = todayKey(), className = '', attrs = {} } = {}) {
  const date = parseLocalDateKey(dateKey);
  return timeGridDayHeadHtml({
    dayName: weekdayShortByIndex(date.getDay()),
    dayNum: dayNumberText(date.getDate()),
    isToday: dateKey === today,
    className,
    attrs,
  });
}

/**
 * Zaehlt Eintraege (`GET /schedule/entries`: `{ date_key, shift_type }`) in
 * einem Durchgang - Grundlage von Monatsbericht, Haushaltsvergleich und
 * Monats-Editor.
 *   minutes, hours  Summe der Dauer (24-h-Dienst = 1440 Minuten)
 *   shifts          Schichten MIT Uhrzeiten
 *   nights          Nachtschichten (ueber Mitternacht hinaus, isNightShift) - weder ein
 *                   24-h-Dienst noch eine Spaetschicht bis 00:00
 *   full24          24-h-Dienste (Beginn = Ende)
 *   weekends        Schichten mit Uhrzeiten an einem Samstag oder Sonntag (Starttag;
 *                   bewusst fest Sa/So, nicht der Wochenbeginn des Haushalts)
 *   otherDays       Tage mit einer Schichtart ohne Uhrzeiten (Urlaub, krank, ...)
 *   perType         je Schichtart `{ type, count, minutes, hours }`, haeufigste zuerst
 *   freeDays        Eintraege ohne Schichtart (freie Tage)
 */
export function tally(entries: readonly { date_key: string; shift_type?: ShiftType | null; source?: string; plan_id?: number; user_id?: number; counts_as_work?: boolean; cancelled?: boolean; absence?: boolean }[]) {
  const result: Tally = { minutes: 0, hours: 0, shifts: 0, nights: 0, full24: 0, weekends: 0, otherDays: 0, freeDays: 0, perType: [] };
  const byType = new Map();
  // A day of lessons is one shift (and one weekend day), however many lessons it has.
  const planDays = new Set<string>();
  for (const entry of entries ?? []) {
    const type = entry?.shift_type;
    if (!type) { result.freeDays += 1; continue; }
    // A lesson that is no working time (school, a club) and a cancelled one count nothing, and are no free day.
    if (entry.source === 'plan' && !countsAsWork(entry)) continue;
    // Lessons have no shift type: they group by their name.
    const id = type.id == null ? type.name : Number(type.id);
    const item = byType.get(id) ?? { type, count: 0, minutes: 0, hours: 0 };
    item.count += 1;
    byType.set(id, item);
    // An absence adds no time, also with own times (half a day of holiday).
    if (!hasClockTimes(type) || entry.absence) { result.otherDays += 1; continue; }
    const minutes = shiftMinutes(type);
    item.minutes += minutes;
    result.minutes += minutes;
    if (entry.source === 'plan') {
      const day = `${entry.user_id}:${entry.date_key}:${entry.plan_id}`;
      if (isNightShift(type)) result.nights += 1;
      if (planDays.has(day)) continue;
      planDays.add(day);
      result.shifts += 1;
      const weekdayOfPlan = parseLocalDateKey(entry.date_key).getDay();
      if (weekdayOfPlan === 0 || weekdayOfPlan === 6) result.weekends += 1;
      continue;
    }
    result.shifts += 1;
    if (isFullDayShift(type)) result.full24 += 1;
    else if (isNightShift(type)) result.nights += 1;
    const weekday = parseLocalDateKey(entry.date_key).getDay();
    if (weekday === 0 || weekday === 6) result.weekends += 1;
  }
  result.hours = result.minutes / 60;
  result.perType = [...byType.values()]
    .map((item) => ({ ...item, hours: item.minutes / 60 }))
    .sort((a, b) => b.count - a.count || String(a.type.name ?? '').localeCompare(String(b.type.name ?? '')));
  return result;
}

// Ein Absenden zur Zeit je Formular: der Modal-Knopf sperrt nur einen Frame, und Enter ruft ihn ueber `click()` an der
// Sperre vorbei - zwei Rotationen, Schichtarten oder Zusatzschichten waren die Folge. Gesperrt wird fuer die Dauer des Aufrufs
// (Eingabe und Doppelklick), der Absenden-Knopf steht in dieser Zeit still.
const submitting = new WeakSet();

/** Ruft `save(event)` hoechstens einmal gleichzeitig je Formular; `event.currentTarget` ist das Formular. */
export async function submitOnce(event: UiEvent, save: (event: UiEvent) => unknown) {
  const form = event.currentTarget;
  if (form && typeof form === 'object') {
    if (submitting.has(form)) { event.preventDefault?.(); return undefined; }
    submitting.add(form);
  }
  const buttons: HTMLButtonElement[] = [...(form?.querySelectorAll?.('[type="submit"]') ?? []), ...(form?.id ? document.querySelectorAll<HTMLInputElement>('[type="submit"][form="' + form.id + '"]') : [])];
  buttons.forEach((button) => { button.disabled = true; });
  try {
    return await save(event);
  } finally {
    if (form && typeof form === 'object') submitting.delete(form);
    buttons.forEach((button) => { button.disabled = false; });
  }
}

/**
 * Die Feldwerte, die zur Schichtart noch gehoeren: ein abgehaengtes Feld laesst seine Werte stehen, und der Server lehnt jeden
 * Schreibvorgang mit "field N is not attached" ab, der sie zurueckschickt (Undo, Rotation speichern).
 */
export function attachedFieldValues(typeId: number | null, values: Record<string, string> = {}, types = state.types) {
  const type = types.find((item) => Number(item.id) === Number(typeId));
  const allowed = new Set((type?.fields ?? []).map((field: ShiftTypeField) => String(field.id)));
  return Object.fromEntries(Object.entries(values ?? {}).filter(([fieldId]) => allowed.has(String(fieldId))));
}

/**
 * EINE Regel fuer "hat frei" (Haushalt: Zeile "Frei" im Raster, freie Leiste; Statistik: gemeinsam freie Tage): eine Person hat am
 * Tag D frei, wenn D keinen Eintrag mit Schichtart hat (gar keinen oder nur "freier Tag") UND keine Nacht- oder 24-h-Schicht von
 * D-1 in D hineinreicht. Ganztaegiges ohne Uhrzeit (Urlaub, krank) ist NICHT frei: es steht mit eigenem Kuerzel im Plan. Das ist
 * der Begriff von `tally().freeDays` plus die Fortsetzung.
 * `dayEntries` und `previousEntries` sind die Eintraege DIESER Person an D und an D-1.
 */
export function isOffDay(dayEntries: ScheduleEntry[] = [], previousEntries: ScheduleEntry[] = []) {
  if (dayEntries.some((entry) => entry.shift_type)) return false;
  return continuesInto(previousEntries).length === 0;
}



/** "bis 08:00": das Ende einer fortgesetzten Schicht, in der Zeiteinstellung des Nutzers. */
export const untilText = (entry: ScheduleEntry) => t('schedule.mine.until', { time: clockText(entry.shift_type!.end_time, { suffix: false }) });
