import { moduleAccess, canSeeWidget, canUseFasting } from '/permissions.ts';
import type { PermissionPayload } from '/permissions.ts';
import { t } from '/i18n.js';
import { isSoloHousehold } from '/utils/household.ts';
import { getExtensionWidgetMeta, isExtensionWidget } from '/utils/extension-widgets.ts';
import { widgetDisplayLabel } from '/utils/extension-i18n.ts';
import { MODULE_ICON } from '/nav-icons.ts';
import { isModuleDisabled } from '/shell/modules.ts';

// Shared shapes of the dashboard. Other parts of the overview import them with
// `import type`, so they cost nothing at runtime.

/** Die Optionen einer Kachel; fehlt ein Feld, gilt die Vorgabe des Renderers. */
export interface WidgetOptions {
  scope?: string;
  birthdays?: string;
  limit?: number;
  calendars?: string[];
  types?: number[];
  lists?: number[];
  categories?: unknown[];
}

/** Eine Zeile der Kachelanordnung (`cfg`), gespeichert oder als Standard. */
export interface WidgetConfig {
  id: string;
  size: string;
  visible: boolean;
  order?: number;
  options?: WidgetOptions;
}

/** Der angemeldete Mensch, wie die Uebersicht ihn braucht. */
export interface DashboardUser {
  id: number;
  display_name: string;
  access_scope?: string | null;
}

/** Ein Countdown-Eintrag aus `data.countdowns`; `source` nennt seine Herkunft. */
export interface CountdownItem {
  source: string;
}

/** Antwort des Wetter-Proxys: Daten oder der Grund, warum es keine gibt. */
export interface WeatherResponse {
  data?: unknown;
  reason?: string | null;
}

/** Die Praeferenzen, aus denen die Wetter-Verfuegbarkeit ablesbar ist. */
export interface WeatherPrefs {
  weather_source?: { source?: string | null } | null;
  weather_user?: { lat?: number | null; lon?: number | null } | null;
}

/** Der stille Abgleich der Uebersicht (refreshDashboardData). */
export type DashboardRefresh = () => void | Promise<void>;

// --------------------------------------------------------
// Widget-Definitionen (Reihenfolge = Standard-Layout)
// --------------------------------------------------------

// Der Standard-Satz und die reine Logik darauf liegen in
// `/utils/dashboard-widgets.ts` - sie tragen eine Zusicherung über die
// Reihenfolge und mussten dafür ohne Shell testbar sein. Was hier bleibt,
// hängt an Haushaltskontext und Modul-Schaltern.

// Widget → Modul-Slug für die „Modul deaktiviert?"-Prüfung. Widgets ohne Eintrag
// haengen an keinem Modul; eigene Verfuegbarkeitsregeln (family, countdown,
// weather) stehen in `isWidgetModuleEnabled`. Modulweit, damit Grid-Filter und
// Wieder-Einblenden-Leiste dieselbe Sichtbarkeitsregel teilen.
// `split-expenses` ist kein Widget, sondern eine Kachel der Kennzahlreihe -
// steht aber hier, weil `isWidgetModuleEnabled()` auch die Kacheln filtert, und
// die geteilten Ausgaben haengen am Budget-Modul (server/scopes.js).
export const MODULE_FOR_WIDGET: Record<string, string> = { tasks: 'tasks', calendar: 'calendar', shopping: 'shopping', meals: 'meals', notes: 'notes', birthdays: 'birthdays', budget: 'budget', 'split-expenses': 'budget', rewards: 'rewards', health: 'health', cycle: 'health', fasting: 'health', nutrition: 'health', housekeeping: 'housekeeping', schedule: 'schedule', waste: 'waste', pantry: 'pantry' };

const WIDGETS_WITH_OPTIONS = new Set(['calendar', 'tasks', 'notes', 'waste', 'shopping', 'health']);

export function widgetHasOptions(id: string) {
  if (WIDGETS_WITH_OPTIONS.has(id)) return true;
  const meta = getExtensionWidgetMeta(id);
  return Boolean(meta?.optionsSchema && Object.keys(meta.optionsSchema).length);
}

/* DER COUNTDOWN IST EIN WIDGET, DAS ES ERST GIBT, WENN JEMAND ETWAS MARKIERT
 * HAT (#647). Er hat keine eigene Seite und keinen eigenen Bestand: seine
 * Kachel zeigt Termine und Aufgaben, die jemand ausdrücklich dafür markiert
 * hat, und Dokumente kurz vor ihrem Ablauf (#1705). In einem Haushalt ohne beides
 * gibt es nichts zu zeigen und nichts einzurichten.
 *
 * ER RENDERT DESHALB NICHT LEER, SONDERN IST DANN NICHT VERFUEGBAR - das ist
 * genau der Unterschied, den das Familien-Widget unten schon einmal gekostet
 * hat: ein Renderer, der '' zurückgibt, verschwindet aus dem Raster, bleibt
 * aber `visible: true` und taucht damit auch in der Ablage der versteckten
 * Widgets nicht auf. Hier fällt er aus beiden Listen, so wie ein abgeschaltetes
 * Modul auch, und kommt mit dem ersten Countdown an seiner gespeicherten
 * Position zurück.
 *
 * Der Zähler ist modulweit und nicht Teil von `data`, weil ihn zwei Aufrufer
 * brauchen, von denen einer (die Ablage der versteckten Widgets) die Daten
 * nicht sieht. Er wird bei jedem render() zurückgesetzt und nach dem Laden
 * gesetzt - ein Stand von vorhin darf keine Kachel versprechen. */
let countdownAvailable = false;

export function setCountdownAvailability(items: CountdownItem[] | null | undefined) {
  countdownAvailable = Array.isArray(items) && visibleCountdowns(items).length > 0;
}

/* DAS WETTER IST VERFUEGBAR, SOBALD ES EINGERICHTET IST - NICHT ERST, WENN DER
 * ANBIETER ANTWORTET. Bis v2.70.0 hing die Kachel an der Antwort selbst: ein
 * Fehlschlag beim Anbieter lieferte `{ data: null }`, der Renderer gab '' zurueck,
 * und die Kachel verschwand genau so, wie es die Notiz am Countdown beschreibt -
 * aus dem Raster, aus der Anpassen-Ablage (sie blieb `visible: true`) und mit
 * ihr aus der Kopfzeile, die ihr Wetter der Kachel ueberlaesst.
 *
 * Jetzt zwei Faelle:
 *   - nicht eingerichtet: die Kachel ist NICHT VERFUEGBAR wie ein abgeschaltetes
 *     Modul (dieselbe Regel wie Countdown und Familie). Ein Einrichtungshinweis
 *     waere eine Kachel, die allen Mitgliedern eine Aufgabe zeigt, die nur der
 *     Admin erledigen kann, und ab Werk im Raster jedes Haushalts ohne Wetter
 *     stuende. Der Weg dorthin sind die Einstellungen;
 *   - eingerichtet, aber gescheitert: die Kachel bleibt stehen und sagt ruhig,
 *     dass es gerade kein Wetter gibt (`renderWeatherUnavailable`).
 *
 * Woher „eingerichtet": der Grund, den der Wetter-Proxy selbst nennt
 * (`reason`). Er kennt die ganze Regel, samt Standort je Mitglied und
 * unvollstaendiger Einrichtung - `weather_source` aus /preferences beschreibt
 * nur den Haushalt. Die Praeferenzen sind der Rueckfall fuer den Fall, dass die
 * Anfrage selbst scheiterte und der Server gar nichts sagen konnte. */
export let weatherAvailable = false;

export function weatherAvailableFrom(res: WeatherResponse | null | undefined, prefs: WeatherPrefs | null | undefined) {
  if (res?.data) return true;
  if (res?.reason === 'not_configured') return false;
  // `upstream_error` und jeder kuenftige Grund: eingerichtet. Im Zweifel bleibt
  // die Kachel erreichbar - das Gegenteil war der Fehler.
  if (res?.reason) return true;
  const household = prefs?.weather_source?.source;
  const user = prefs?.weather_user;
  return Boolean((household && household !== 'none') || (user?.lat && user?.lon));
}

export function setWeatherAvailability(res: WeatherResponse | null | undefined, prefs: WeatherPrefs | null | undefined) {
  weatherAvailable = weatherAvailableFrom(res, prefs);
}

// Das Gegenstück zu `COUNTDOWN_SOURCES` in services/countdowns.js: die Herkunft
// einer Zeile und das Modul, dem sie gehört. Daran hängen der Filter hier und
// der Modulton der Zeile.
export const COUNTDOWN_MODULE: Record<string, string> = { event: 'calendar', task: 'tasks', document: 'documents' };

// Aus welchem Modul ein Countdown stammt, entscheidet über ihn: wer den
// Kalender abgeschaltet hat, soll dessen Einträge auch hier nicht sehen. Die
// Kachel als Ganzes gehört keinem Modul (siehe PERMISSION_WIDGETS), ihre
// einzelnen Zeilen schon - dieselbe Aufteilung wie bei der Kennzahlreihe.
//
// SEIT DEM REVIEW ZU PR #793 IST DAS DIE ZWEITE INSTANZ, NICHT DIE ERSTE:
// aussortiert wird schon in services/countdowns.js, vor Schnitt und Gesamtzahl.
// Hier zu filtern allein war der Fehler - der Server schickte fünf Termine
// eines abgeschalteten Kalenders, diese Zeile warf alle fünf weg, und die
// Kachel verschwand mitsamt der Aufgabe, die dahinter gestanden hätte.
// Stehen bleibt der Filter für den Fall, dass ein Modul umgeschaltet wird,
// ohne dass das Dashboard neu lädt.
export function visibleCountdowns<T extends CountdownItem>(items: T[] | null | undefined) {
  return (Array.isArray(items) ? items : []).filter((c) => !isModuleDisabled(COUNTDOWN_MODULE[c.source]));
}

function targetModuleAccess(moduleKey: string, perms: PermissionPayload | null | undefined) {
  if (!perms) return moduleAccess(moduleKey);
  if (perms.admin === true) return 'write';
  return perms.modules?.[moduleKey] ?? 'write';
}

function targetCanSeeWidget(widgetId: string, perms: PermissionPayload | null | undefined) {
  if (!perms) return canSeeWidget(widgetId);
  if (perms.admin === true) return true;
  return (perms.widgets?.[widgetId] ?? 'allow') !== 'none';
}

function targetCanUseFasting(perms: PermissionPayload | null | undefined) {
  if (!perms) return canUseFasting();
  if (perms.admin === true) return true;
  return perms.capabilities?.health_use_fasting === 'allow';
}

export function isWidgetModuleEnabled(id: string, targetPermissions: PermissionPayload | null = null) {
  if (isExtensionWidget(id)) {
    const meta = getExtensionWidgetMeta(id);
    if (!meta) return false;
    if (meta.permissionModuleKey && targetModuleAccess(meta.permissionModuleKey, targetPermissions) === 'none') return false;
    if (!targetCanSeeWidget(id, targetPermissions)) return false;
    return true;
  }
  const mod = MODULE_FOR_WIDGET[id];
  if (mod && isModuleDisabled(mod)) return false;
  // Rollen-/Mitglied-Rechte (#467): serverseitig gesperrtes Widget (bzw. Widget
  // eines Moduls ohne Zugriff — die Modulsperre wird bereits serverseitig auf die
  // Widget-Map durchgereicht) hier nicht anbieten.
  if (!targetCanSeeWidget(id, targetPermissions)) return false;
  // Im Solo-Haushalt ist das Familien-Widget kein VERFUEGBARES Widget, kein
  // leer gerendertes. Der Unterschied ist die „Anpassen"-Ablage: ein Renderer,
  // der '' zurueckgibt, verschwindet aus dem Raster, bleibt aber `visible: true`
  // und taucht damit auch in der Ablage der versteckten Widgets nicht auf - es
  // waere aus der Oberflaeche heraus nicht mehr erreichbar. Hier faellt es aus
  // beiden Listen, so wie ein abgeschaltetes Modul auch.
  if (id === 'family' && isSoloHousehold()) return false;
  if (id === 'fasting' && !targetCanUseFasting(targetPermissions)) return false;
  if (id === 'countdown' && !countdownAvailable) return false;
  if (id === 'weather' && !weatherAvailable) return false;
  return true;
}

export function widgetLabel(id: string) {
  const ext = getExtensionWidgetMeta(id);
  if (ext) return widgetDisplayLabel(ext);
  const map: Record<string, () => string> = {
    tasks:    () => t('nav.tasks'),
    calendar: () => t('nav.calendar'),
    shopping: () => t('nav.shopping'),
    meals:    () => t('nav.meals'),
    notes:    () => t('nav.notes'),
    weather:  () => t('dashboard.weather'),
    birthdays: () => t('nav.birthdays'),
    budget:   () => t('nav.budget'),
    rewards:  () => t('nav.rewards'),
    health:   () => t('nav.health'),
    cycle:    () => t('health.cycle.title'),
    fasting:  () => t('health.fasting.title'),
    nutrition: () => t('health.nutrition.title'),
    housekeeping: () => t('nav.housekeeping'),
    schedule: () => t('nav.schedule'),
    waste:    () => t('nav.waste'),
    pantry:   () => t('dashboard.pantryExpiringTitle'),
    family:   () => t('dashboard.familyTitle'),
    clock:    () => t('dashboard.clock'),
    metrics:  () => t('dashboard.metrics'),
    countdown: () => t('dashboard.countdownTitle'),
    quicklinks: () => t('dashboard.quickLinksTitle'),
  };
  return (map[id] ?? (() => id))();
}

/* HIER STAND DIE ZWEITE TABELLE MODUL -> ZEICHEN, und sie war von der ersten
 * abgewichen: Notizen fuehrte hier `pin`, in der Navigation `sticky-note`. Wer
 * das Widget und die Leiste nebeneinander sah, sah zwei Zeichen fuer ein Modul.
 * Die Zuordnung steht jetzt einmal in MODULE_ICON (nav-icons.js) - inklusive
 * der vier Dashboard-eigenen Karten (Wetter, Uhr, Kennzahlen, Countdown), die
 * keine Module sind, aber dieselbe Absender-Rolle im Kopf tragen. */
export function widgetIcon(id: string) {
  const ext = getExtensionWidgetMeta(id);
  if (ext?.icon) return ext.icon;
  // MODULE_ICON is an object literal without an index signature; the lookup by a
  // runtime id needs the widening cast.
  return (MODULE_ICON as Record<string, string>)[id] ?? MODULE_ICON.dashboard;
}
