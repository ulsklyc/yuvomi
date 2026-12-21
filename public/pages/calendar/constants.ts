/**
 * Constants of the calendar page: views, palette, storage keys, media queries,
 * and the write permission checks.
 * Part of the calendar page; the entry and the order of the parts: calendar/index.ts.
 */

import { t } from '/i18n.js';
import { canChangeRecord, isNavModuleReadOnly } from '/permissions.js';
import { state } from './state.ts';
import type { CalendarEvent, CalendarView } from './state.ts';

// --------------------------------------------------------
// Konstanten
// --------------------------------------------------------

export const VIEWS: CalendarView[] = ['month', 'week', 'day', 'agenda'];

/** So viele Folgetage zeigt die Seitenspalte der Tagesansicht (und laedt sie mit). */
export const DAY_RAIL_DAYS = 7;

export const VIEW_LABELS = () => ({
  month: t('calendar.viewMonth'),
  week:  t('calendar.viewWeek'),
  day:   t('calendar.viewDay'),
  agenda: t('calendar.viewAgenda'),
});

export const DAY_NAMES_SHORT = () => [
  t('calendar.dayShortSunday'), t('calendar.dayShortMonday'), t('calendar.dayShortTuesday'),
  t('calendar.dayShortWednesday'), t('calendar.dayShortThursday'), t('calendar.dayShortFriday'),
  t('calendar.dayShortSaturday'),
];

export const DAY_NAMES_LONG  = () => [
  t('calendar.dayLongSunday'), t('calendar.dayLongMonday'), t('calendar.dayLongTuesday'),
  t('calendar.dayLongWednesday'), t('calendar.dayLongThursday'), t('calendar.dayLongFriday'),
  t('calendar.dayLongSaturday'),
];

export const MONTH_NAMES     = () => [
  t('calendar.monthJanuary'), t('calendar.monthFebruary'), t('calendar.monthMarch'),
  t('calendar.monthApril'), t('calendar.monthMay'), t('calendar.monthJune'),
  t('calendar.monthJuly'), t('calendar.monthAugust'), t('calendar.monthSeptember'),
  t('calendar.monthOctober'), t('calendar.monthNovember'), t('calendar.monthDecember'),
];

// Kuratierte OKLCH-Palette (gedämpfte Jewel-Töne, verankert auf dem Violett der
// App-Identität statt der geliehenen iOS-System-Farben). Gleichmäßiger Chroma-/
// Hue-Abstand; jede Farbe ergibt sowohl eine ruhige getönte Fläche als auch eine
// WCAG-AA-lesbare dunkle Tinte (siehe eventSurfaceStyle + calendar.css). Konkreter
// Hex, weil Events die Farbe als Hex in der DB speichern und color.js Luminanz rechnet.
export const EVENT_COLORS = [
  '#587DCE', '#3CA368', '#E0843E', '#CE5053',
  '#8156C0', '#DB684C', '#3E9DCA', '#D8B349',
  '#85868B', '#279EA4',
];

export const EVENT_COLOR_NAMES = (): Record<string, string> => ({
  '#587DCE': t('calendar.colorBlue'),
  '#3CA368': t('calendar.colorGreen'),
  '#E0843E': t('calendar.colorOrange'),
  '#CE5053': t('calendar.colorRed'),
  '#8156C0': t('calendar.colorPurple'),
  '#DB684C': t('calendar.colorCoral'),
  '#3E9DCA': t('calendar.colorSkyBlue'),
  '#D8B349': t('calendar.colorYellow'),
  '#85868B': t('calendar.colorGray'),
  '#279EA4': t('calendar.colorCyan'),
});

/**
 * Hex-Vergleich ohne Ruecksicht auf Gross-/Kleinschreibung. Die Palette steht
 * hier in Grossbuchstaben, ein CalDAV-Server schickt `#34c759` genauso gern -
 * derselbe Farbwert, und ein `===` haelt die beiden fuer verschieden.
 */
export const sameColor = (a: string | null | undefined, b: string | null | undefined): boolean =>
  typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

/**
 * Die Farben, die der Picker eines Termins zeigt.
 *
 * Ein Termin traegt nicht zwangslaeufig eine Farbe AUS DIESER PALETTE. Sie kann
 * als RFC-7986-`COLOR` von einem CalDAV-Server kommen, sie kann die Avatar-Farbe
 * einer Person sein (deren Palette teilt mit dieser hier keinen einzigen Wert)
 * oder schlicht das alte `#007AFF` aus der Zeit vor der OKLCH-Palette.
 *
 * Ohne einen eigenen Swatch dafuer stand der Picker leer da, obwohl der Termin
 * eine Farbe trug - und weil der Speicherpfad auf die erste Palettenfarbe
 * zurueckfiel, schrieb der naechste Klick auf "Speichern" sie darueber. Die
 * Farbe wechselte also genau beim Bearbeiten, ohne dass jemand sie angefasst
 * hatte (#856).
 */
// Spiegelt COLOR_RE aus server/api/formats.ts. Die Route prueft das
// bereits, aber die Sync-Dienste schreiben ihre Farben direkt in die Tabelle -
// was von dort kommt, hat diese Pruefung nie gesehen. Und der Wert landet gleich
// in einem style-Attribut, wo esc() zwar das Ausbrechen verhindert, nicht aber
// eine zweite CSS-Deklaration dahinter.
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

export function pickerColors(event: Pick<CalendarEvent, 'color'> | null | undefined): string[] {
  const own = event?.color;
  if (!own || !HEX_COLOR_RE.test(own)) return EVENT_COLORS;
  if (EVENT_COLORS.some((c) => sameColor(c, own))) return EVENT_COLORS;
  return [own, ...EVENT_COLORS];
}

/**
 * Der Wert des Erben-Swatch: "dieser Termin hat keine eigene Farbe".
 *
 * Der Leerstring, nicht `null`, weil er aus `dataset.color` kommt - ein
 * data-Attribut kennt keinen Nullwert, und ein fehlendes Attribut waere
 * `undefined` und damit nicht mehr von "gar kein Swatch aktiv" zu
 * unterscheiden. Genau diese Unterscheidung traegt die Regel unten.
 */
export const COLOR_INHERIT = '';

/**
 * Welche Farbe ein Speichern schreibt.
 *
 * Zwei Regeln, und die Reihenfolge ist der ganze Punkt:
 *
 * 1. Steht der Erben-Swatch auf aktiv, schreibt das Speichern `null` - der
 *    Termin bekommt KEINE eigene Farbe und leiht sich die der zugewiesenen
 *    Person (#891). Das ist eine ausdrueckliche Wahl und deshalb ein Wert, den
 *    das Backend annehmen muss; `crud.js` unterscheidet sie am mitgeschickten
 *    Feld von "nicht angefasst".
 * 2. Steht gar kein Swatch auf aktiv, darf ein Speichern die Farbe nicht
 *    veraendern - es gilt, was der Termin schon traegt. Fehlt auch die, bleibt
 *    es bei `null`: ein neuer Termin faengt ohne eigene Farbe an. Bis v2.48.0
 *    stand hier `EVENT_COLORS[0]`, und weil dieser Palettenerste ununterscheidbar
 *    von einer bewussten Wahl war, hat er die Personenfarbe verdraengt, ohne dass
 *    sie je jemand abgewaehlt haette.
 */
export function colorToSave(activeSwatchColor: string | null | undefined, event: Pick<CalendarEvent, 'color'> | null | undefined): string | null {
  if (activeSwatchColor === COLOR_INHERIT) return null;
  if (activeSwatchColor) return activeSwatchColor;
  return event?.color ?? null;
}

export const ATTACHMENT_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export const CALENDAR_VIEW_STORAGE_KEY = 'yuvomi:calendar:view';

export const LEGACY_CALENDAR_VIEW_STORAGE_KEY = 'yuvomi-calendar-view';

export const LAYER_HOLIDAYS_KEY = 'yuvomi:calendar:layer:holidays';

export const LAYER_SCHOOL_KEY    = 'yuvomi:calendar:layer:school';

export const LAYER_BIRTHDAYS_KEY = 'yuvomi:calendar:layer:birthdays';

export const LAYER_SCHEDULE_KEY = 'yuvomi:calendar:layer:schedule';

export const LAYER_WASTE_KEY = 'yuvomi:calendar:layer:waste';

// Per-Typ-Sichtbarkeit unter der EINEN Waste-Ebene (#1063 Phase 10) - eigener
// Schluessel, eigenes Set, gleiche "leeres Set = alle" Lesart wie state.people.
// Client-only wie jede andere Ebene hier: kein Modul in dieser Datei hat
// serverseitig gespeicherten Filterzustand.
export const WASTE_VISIBLE_TYPES_KEY = 'yuvomi:calendar:waste:visibleTypes';

export const SCHEDULE_DISPLAY_KEY = 'yuvomi:calendar:schedule-display';

// Monatszelle am Telefon: Titelzeilen statt Punkte. GERAETEWEIT, nicht pro
// Haushalt - die Frage, die der Schalter beantwortet ("passt ein Titel auf
// diesen Schirm?"), ist eine des Geraets, und dieselbe Person liest denselben
// Kalender abends am 27-Zoll-Monitor. Damit steht er neben scheduleDisplay in
// localStorage und nicht in den Haushaltseinstellungen.
export const MONTH_TITLES_KEY = 'yuvomi:calendar:month-titles';

// Woche am Telefon: alle sieben Tage statt des 3-Tage-Fensters ab dem Cursor.
// Geraeteweit aus demselben Grund wie MONTH_TITLES_KEY - die Frage ist eine
// des Schirms, nicht des Haushalts.
export const MOBILE_FULL_WEEK_KEY = 'yuvomi:calendar:mobile-full-week';

/** Die Stunden, die die volle Telefonwoche ohne Scrollen zeigt: 07 bis 22 Uhr. */
export const FULL_WEEK_FIRST_HOUR = 7;
export const FULL_WEEK_VISIBLE_HOURS = 16;
/** Darunter wird eine Stunde unlesbar; dann scrollt das Raster eben weiter. */
export const FULL_WEEK_MIN_HOUR_HEIGHT = 24;

export const ASSIGNED_TO_ME_KEY  = 'yuvomi:calendar:assignedToMe';

export const PEOPLE_FILTER_KEY   = 'yuvomi:calendar:people';

// Ausgeblendete Kalender und Abos (#1064), auf dem Geraet und je Nutzer. Mit Name
// und Farbe gemerkt: eine ausgeblendete Quelle muss im Blatt auch dann wieder
// einzuschalten sein, wenn im geladenen Zeitraum kein Termin von ihr liegt. Genau
// deshalb nicht geraeteweit wie die Ebenen: ein privates Abo sieht nur, wer es
// angelegt hat, und ein geteilter Browser zeigte seinen Namen sonst dem naechsten
// Konto (Codex-Review zu #1124). Schluessel siehe hiddenSourcesKey().
export const HIDDEN_SOURCES_KEY  = 'yuvomi:calendar:sources-hidden';

// Der Eintrag „Nicht zugewiesen" auf der Personenachse (#1064). Ein String,
// damit er mit keiner Nutzer-ID zusammenfallen kann.
export const UNASSIGNED = 'none';

/* DIE FEIERTAGSFARBEN, WENN DER HAUSHALT KEINE GEWAEHLT HAT.
 *
 * Sie standen zweimal als nacktes Hex im Markup dieser Datei und viermal im
 * Server (routes/preferences.js, services/holidays.js). Hier stehen sie
 * einmal - der Client erfindet keinen eigenen Wert, er nennt denselben wie
 * die Quelle.
 *
 * DIE WERTE SELBST SIND EIN OFFENER PUNKT, kein Versehen: `#FF3B30` und
 * `#34C759` sind iOS System Red und System Green, also genau die
 * Apple-Rohpalette, die der Direction Contract am 2026-08-10 ausdruecklich
 * verlassen hat. Sie zu aendern faerbt jeden Haushalt um, der nie eine Farbe
 * gewaehlt hat - das ist eine Entscheidung des Betreibers, keine Reparatur,
 * und sie muesste den Server mitnehmen. Bis dahin steht der Wert wenigstens
 * an einer Stelle statt an dreien. */
/* DIE MOBIL-GRENZE STEHT EINMAL, UND SIE FOLGT DEM CSS.
 *
 * Sie stand viermal als `(max-width: 639px)` im JS, waehrend calendar.css an
 * drei Stellen bei `max-width: 640px` schaltete. Bei GENAU 640px war die App
 * deshalb in zwei Zustaenden zugleich: das CSS hatte die Termin-Chips schon
 * auf Punkte reduziert, das JS hielt noch die Desktop-Klicklogik - ein Tap
 * musste einen 10px-Punkt treffen, statt die ganze Zelle als Ziel zu haben.
 * Verifiziert bei 640px: `cssMobile: true`, `jsMobile: false`.
 *
 * Der Wert ist seither ZWEIMAL gewandert, und beide Male wanderte nur eine
 * Seite: erst zog das JS auf die CSS-Zahl 640, dann zog der Breakpoint-Sweep
 * das CSS auf die Paarung 639 - und liess das JS wieder allein bei 640 stehen,
 * mit demselben Zwei-Zustaende-Bild bei genau 640px, nur seitenverkehrt. Ein
 * Guard, der Zahlen ohne ihre Richtung vergleicht, sah beide Male nichts:
 * `min-width: 640px` in layout.css deckte die JS-640 scheinbar ab.
 *
 * Der Guard vergleicht deshalb nicht mehr Zahlen, sondern SCHWELLEN (`test:
 * frontend-audit`): `max-width: 639px` und `min-width: 640px` sind dieselbe
 * Schwelle 640, `max-width: 640px` ist die Schwelle 641 - und die kennt kein
 * Stylesheet. Zwei Zahlen fuer dieselbe Schwelle sind genau die Bauart, an der
 * dieser Fehler zweimal entstanden ist. */
export const MOBILE_MEDIA_QUERY = '(max-width: 639px)';

// Ansichten, zwischen deren Zeitraeumen gewischt wird (wirePeriodSwipe).
export const PERIOD_SWIPE_VIEWS = new Set(['month', 'week', 'day']);

export const HOLIDAY_PUBLIC_FALLBACK = '#FF3B30';

export const HOLIDAY_SCHOOL_FALLBACK = '#34C759';

export const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/* DIE STUNDENHOEHE STEHT IN tokens.css UND NUR DORT - `hourOffset()` und die
 * Scroll-Regel zur laufenden Stunde kommen aus dem geteilten Zeitraster
 * (utils/time-grid.js), das auch der Schichtplan nutzt. Die Tagesansicht ist
 * dichter (40px statt 56px), aber sie sagt das in ihrem eigenen CSS -
 * `.day-view` ueberschreibt --cal-hour-height mit --cal-hour-height-day, und
 * alles darin folgt automatisch. JS kennt die Dichte gar nicht. */

/**
 * Darf dieser Nutzer in den Kalender schreiben? (#467)
 *
 * Der Kalender kennt keinen Bedienpunkt, der ZUSTAND anzeigt und dabei
 * schreibt - anders als der Erledigt-Haken einer Aufgabe. Jeder Schreibweg hier
 * ist eine reine Handlung (anlegen, bearbeiten, loeschen, zuruecksetzen), und
 * alle verschwinden deshalb, statt gesperrt dazustehen. Was bleibt, ist die
 * ganze Leseseite: blaettern, filtern, suchen, Termin oeffnen.
 *
 * `reminders` und `birthdays` laufen serverseitig auf dasselbe Modul
 * (server/scopes.js) - ein Erinnerungs-Schreibvorgang aus dem Terminformular
 * faellt damit unter dieselbe Sperre.
 *
 * Selbes Muster wie readOnly() in public/pages/waste.js und schedule.js.
 */
export function readOnly() {
  return isNavModuleReadOnly('calendar');
}

/**
 * Gehoert mir dieser Termin (R23, D5)? Angelegt oder zugewiesen - dieselbe
 * Regel wie `ownsEvent()` in server/routes/calendar/crud/core.ts.
 */
function ownsEvent(ev: CalendarEvent | null | undefined): boolean {
  const me = state.currentUserId;
  if (me == null || !ev) return false;
  if (Number(ev.created_by) === Number(me) || Number(ev.assigned_to) === Number(me)) return true;
  return (ev.assigned_users ?? []).some((u) => Number(u.id) === Number(me));
}

/**
 * Darf ich DIESEN Termin aendern? Ohne `calendar_edit_others` nur eigene und
 * zugewiesene - ein fremder oeffnet als Leseansicht, ohne Bearbeiten und
 * Loeschen, mit dem Satz, wer ihn angelegt hat.
 */
export function mayChangeEvent(ev: CalendarEvent | null | undefined): boolean {
  if (readOnly() || !ev) return false;
  return canChangeRecord('calendar', ownsEvent(ev));
}

/** Gemessene Stundenhoehe einer 24-Stunden-Spalte (Klick- und Scroll-Mathematik). */
export function measuredHourHeight(colEl: Element | null | undefined): number {
  return (colEl?.getBoundingClientRect?.().height || 0) / 24;
}
