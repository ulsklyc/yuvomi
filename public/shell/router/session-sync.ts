import { onWallActiveChange, isWallActive } from '/utils/wall-mode.ts';
import { reportWallPauseState, initPush } from '/push.ts';
import { routerState, startHandoff, shellState } from './state.ts';
import { api } from '/api.js';
import { setAppVersion, setAppName, updateBranding } from './branding.ts';
import { setMaxUploadBytes } from '/utils/upload-limit.ts';
import { setWeekStart } from '/i18n.js';
import { setDisplayTimeZone } from '/shared/timezone.ts';
import { rememberZonePrefs } from '/utils/household-zone-hint.ts';
import { numberLocaleFor } from '/utils/region-presets.ts';
import { applyModuleColorOverrides } from '/utils/module-color-overrides.ts';
import { applyStoredLargeText, largeTextMark } from '/utils/large-text.ts';
import { selectThirdPartyModuleList, setExtensionModules } from '/utils/extension-widgets.ts';
import { setExtensionSettingsModules } from '/settings/registry.ts';
import { setAiAppsVisible } from '/settings/ai-apps-visibility.ts';
import { setExtensionNavMap } from '/permissions.ts';
import { reloadExtensionLocales } from '/utils/extension-i18n.ts';
import { createDisplaySettingsSync } from '/utils/display-settings-sync.ts';
import { rebuildNavigation } from './ports.ts';

let _moduleRefreshTimer: ReturnType<typeof setInterval> | null = null;

/** What the start reads from `/preferences`. */
interface StartPreferences {
  /** Set on the service worker's offline copy of the answer (sw.js). */
  offlineSnapshot?: boolean;
  data?: {
    large_text?: boolean;
    ai_apps_visible?: boolean;
    date_format?: string;
    time_format?: string;
    week_start?: string;
    timezone?: string | null;
    region?: string;
    currency?: string;
    app_name?: string;
    display_device_settings?: Record<string, unknown> | null;
    disabled_modules?: string[];
    hidden_modules?: string[];
    module_order?: string[];
    mobile_nav_order?: string[];
    module_colors?: Record<string, { light?: string; dark?: string }> | null;
  } | null;
}

// Wenn der Wandmodus beginnt oder endet, haelt der Server das Abo dieses
// Geraets an oder gibt es frei - persoenliche Pushes ueber der Wand (#1904).
onWallActiveChange(reportWallPauseState);

// Boot-Zeit und Lebensdauer-Erneuerung (#1904):
// Der Uebergangs-Hook oben greift nicht, wenn theme-init.js `data-wall-mode`
// schon gesetzt hat, bevor hier eine Navigation stattfand (Kaltstart auf `/`).
// Und ein Geraet, das mit aktiver Wand gekilled wurde, bleibt bei Rueckkehr
// pausiert, bis syncWallMode einen Wechsel sieht.
// Drei Stellen schliessen die Luecke:
// - initPushAndReport: einmal pro Sitzung direkt nach initPush()
// - visibilitychange: bei jedem Aufwachen, z. B. nach Telefon-Sperrbildschirm
// - stundliches Interval: eine lang laufende Wand erneuert die Pause automatisch
export async function initPushAndReport() {
  await initPush();
  reportWallPauseState(isWallActive());
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) reportWallPauseState(isWallActive());
});
setInterval(() => { if (isWallActive()) reportWallPauseState(true); }, 60 * 60 * 1000);

/**
 * Laedt, was jede Sitzung vor ihrer ersten Seite braucht: Praeferenzen,
 * Versionsangaben, Erweiterungsmodule.
 *
 * DIE DREI LAUFEN GLEICHZEITIG (Critique R18). Sie hingen nie voneinander ab,
 * liefen aber nacheinander: am gedrosselten Telefon (CPU 4x, Fast 4G) drei
 * Rundreisen von je rund 175 ms, bevor die Uebersicht ihre Daten ueberhaupt
 * anfragte. Was BLEIBT, ist die Reihenfolge nach aussen: navigate() wartet auf
 * alle drei, bevor es die Route aufloest - die Erweiterungsrouten aus
 * `/modules` und die abgeschalteten Module aus `/preferences` muessen dann
 * stehen (takeDetour, Modul-Guard).
 */
export async function syncPreferencesOnce() {
  if (routerState._preferencesLoaded) return;
  routerState._preferencesLoaded = true;
  // Wessen Sitzung ist das? Eine Antwort, die nach einem Sitzungsende eintrifft
  // (401 auf einem der Nachbarn -> auth:expired -> forgetSessionState), darf
  // nichts mehr setzen: sonst erbte das naechste Mitglied am selben Geraet die
  // ausgeblendeten Module. Nacheinander konnte das nicht passieren, gleichzeitig
  // schon.
  const session = routerState.currentUser;
  const sameSession = () => routerState.currentUser === session;

  // Larger text is the member's own (#2886); a choice made after this read wins over it.
  const largeTextRead = largeTextMark();
  const preferences = api.get('/preferences');
  // Die Uebersicht braucht dieselbe Antwort fuer ihre Kacheln und holte sie ein
  // zweites Mal (gemessen: zweimal `/preferences` je Kaltstart).
  startHandoff.holdPreferences(preferences);
  const preferencesApplied = preferences
    .then((res: StartPreferences | null) => { if (sameSession()) applyStartPreferences(res); return res; })
    .then((res: StartPreferences | null) => { if (sameSession()) applyStoredLargeText(res, largeTextRead); })
    // Non-critical. The settings page can refresh this later.
    .catch(() => {});

  // Die Versionsangaben NACH den Praeferenzen anwenden, wie bisher: beide
  // tragen `app_name`, und die Reihenfolge soll nicht vom Netz abhaengen.
  const versionApplied = Promise.all([startHandoff.takeVersion() ?? api.get('/version'), preferencesApplied])
    .then(([res]) => {
      if (res?.version) setAppVersion(res.version);
      if (res?.app_name) setAppName(res.app_name);
      // Die Upload-Grenze kommt vom Server, damit Hinweis und Pruefung im Browser
      // dieselbe Zahl nennen wie er (#806).
      setMaxUploadBytes(res?.max_upload_bytes);
      updateBranding();
    })
    // Non-critical. The login page and settings page can refresh branding later.
    .catch(() => {});

  await Promise.all([preferencesApplied, versionApplied, syncThirdPartyModules()]);
}

function applyStartPreferences(res: StartPreferences | null) {
  const dateFormat = res?.data?.date_format;
  if (dateFormat) {
    localStorage.setItem('yuvomi-date-format', dateFormat);
  }
  const timeFormat = res?.data?.time_format;
  if (timeFormat) {
    localStorage.setItem('yuvomi-time-format', timeFormat);
  }
  // Der Wochenstart fuer Komponenten ohne eigene Abfrage, allen voran den
  // Datepicker (#2533). Fehlt er in der Antwort, bleibt der letzte Stand.
  if (res?.data?.week_start) setWeekStart(res.data.week_start);
  // Die Haushaltszone in die Anzeige spiegeln (#829 Teil 3). Bewusst
  // `timezone` und nicht `timezone_effective`: letzteres ist nie leer und
  // traegt ohne Einstellung die `TZ` des Containers - ein Compose-Schalter,
  // der nichts darueber aussagt, wo dieser Haushalt lebt. Ohne getroffene
  // Wahl bleibt die Anzeige also beim Browser, so wie bisher.
  setDisplayTimeZone(res?.data?.timezone ?? null);
  displaySettingsSync.apply(routerState.currentUser?.access_scope === 'display' ? res?.data?.display_device_settings ?? null : null);

  // Der Zonen-Hinweis der Uebersicht (#1607) liest genau diese Antwort: sie
  // ist da, bevor die erste Seite zeichnet, also steht er schon neben dem
  // Skelett und schiebt nichts nach.
  rememberZonePrefs(res?.data);
  // Whether the settings list the sheet "AI apps" for this person (#4201).
  setAiAppsVisible(res?.data?.ai_apps_visible);
  // Region als Formatier-Locale für Zahlen/Währung spiegeln (z. B. de-CH →
  // 123'456.78). getFormatLocale() in i18n.js liest diesen Wert.
  const numberLocale = numberLocaleFor({
    region: res?.data?.region,
    currency: res?.data?.currency,
    date_format: res?.data?.date_format,
    time_format: res?.data?.time_format,
  });
  if (numberLocale) {
    localStorage.setItem('yuvomi-number-locale', numberLocale);
  } else {
    localStorage.removeItem('yuvomi-number-locale');
  }
  if (res?.data?.app_name) {
    setAppName(res.data.app_name);
    updateBranding();
  }
  if (Array.isArray(res?.data?.disabled_modules)) {
    routerState._disabledModules = new Set(res.data.disabled_modules);
  }
  if (Array.isArray(res?.data?.hidden_modules)) {
    shellState._hiddenModules = new Set(res.data.hidden_modules);
  }
  if (Array.isArray(res?.data?.module_order)) {
    shellState._moduleOrder = res.data.module_order;
  }
  if (Array.isArray(res?.data?.mobile_nav_order)) {
    shellState._mobileNavOrder = res.data.mobile_nav_order;
  }
  // Per-user module colour overrides (#1115): inject a <style> block into
  // <head> so --module-X tokens on :root reflect the chosen colour.
  applyModuleColorOverrides(res?.data?.module_colors);
}

export async function syncThirdPartyModules({ forceLocales = false }: { forceLocales?: boolean } = {}): Promise<void> {
  try {
    const res = await api.get('/modules');
    shellState._thirdPartyModules = selectThirdPartyModuleList(shellState._thirdPartyModules, { ok: true, data: res?.data });
  } catch {
    shellState._thirdPartyModules = selectThirdPartyModuleList(shellState._thirdPartyModules, { ok: false });
  }
  setExtensionModules(shellState._thirdPartyModules);
  setExtensionSettingsModules(shellState._thirdPartyModules);
  setExtensionNavMap(shellState._thirdPartyModules);
  await reloadExtensionLocales(shellState._thirdPartyModules, { force: forceLocales });
}

function moduleSnapshot() {
  return JSON.stringify(shellState._thirdPartyModules.map((module) => ({
    id: module.id,
    enabled: module.enabled,
    status: module.status,
    path: module.route?.path,
    label: module.menu?.label,
  })));
}

export const displaySettingsSync = createDisplaySettingsSync();

export function startSessionPolling() {
  if (routerState.currentUser?.access_scope === 'display') displaySettingsSync.start();
  else startThirdPartyModulePolling();
}

function startThirdPartyModulePolling() {
  if (_moduleRefreshTimer || ['split_guest', 'display'].includes(routerState.currentUser?.access_scope ?? '')) return;
  _moduleRefreshTimer = setInterval(async () => {
    // Ein verborgener Tab fragt nicht ab: niemand sieht die Navigation, und
    // der naechste Takt nach der Rueckkehr holt den Stand nach.
    if (document.hidden) return;
    const before = moduleSnapshot();
    await syncThirdPartyModules();
    if (before !== moduleSnapshot()) rebuildNavigation();
  }, 30_000);
}

export function stopThirdPartyModulePolling() {
  if (!_moduleRefreshTimer) return;
  clearInterval(_moduleRefreshTimer);
  _moduleRefreshTimer = null;
}
