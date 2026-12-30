/**
 * Modul: Wetter-Proxy (Weather)
 * Zweck: Serverseitiger Proxy für Open-Meteo (Default, kein API-Key) und
 *        OpenWeatherMap (Legacy, via .env). Provider-Auflösung: DB-Präferenzen
 *        zuerst, dann Env-Vars (services/weather-source.js).
 * Abhängigkeiten: express, db (sync_config), services/weather-source,
 *                 natives global fetch (Node >=22)
 */

import { createLogger } from '../logger.js';
import express from 'express';
import * as db from '../db.js';
import { validateRequest } from '../api/validate-request.ts';
import { utcDateKey } from '../utils/timezone.js';
import { resolveWeatherSource } from '../services/weather-source.js';
import { supportedLocaleFor } from '../utils/i18n.js';
import { GEOCODE_MAX_CHARS, GEOCODE_MIN_CHARS } from '../services/weather-fields.js';

const log = createLogger('Weather');

// Cache: keyed by provider + coords/city + units — TTL 30 min, max 50 entries.
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX_ENTRIES = 50;

// Ortssuche (GET /geocode): Zahl der Treffer; die Grenzen des Suchworts
// stehen in services/weather-fields.js, die Operation liest sie auch.
const GEOCODE_COUNT = 8;

// ----------------------------------------------------------------
// WMO Weather Interpretation Code → Lucide icon name
// ----------------------------------------------------------------
function wmoIcon(code, isDay = true) {
  if (code === 0)               return isDay ? 'sun' : 'moon';
  if (code <= 2)                return isDay ? 'cloud-sun' : 'cloud-moon';
  if (code === 3)               return 'cloud';
  if (code <= 48)               return 'cloud';        // fog variants
  if (code <= 55)               return 'cloud-drizzle';
  if (code <= 65)               return 'cloud-rain';
  if (code <= 77)               return 'cloud-snow';
  if (code <= 82)               return 'cloud-rain';   // showers
  if (code <= 86)               return 'cloud-snow';   // snow showers
  return 'cloud-lightning';                            // 95–99 thunderstorm
}

// ----------------------------------------------------------------
// Read a sync_config key from DB (safe — returns null on any error)
// ----------------------------------------------------------------
function cfgGet(key) {
  try {
    const row = db.get().prepare('SELECT value FROM sync_config WHERE key = ?').get(key);
    return row ? row.value : null;
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------
// OWM city param: "q=Berlin" or "id=12345"
// (Ortsnamen mit Ländercode disambiguieren, z.B. "Wellington,NZ".)
// ----------------------------------------------------------------
function cityParam(city) {
  const c = String(city).trim();
  return /^\d+$/.test(c) ? `id=${encodeURIComponent(c)}` : `q=${encodeURIComponent(c)}`;
}

// ----------------------------------------------------------------
// OpenWeatherMap-Sprachcodes (#1523)
//
// OWM hat eigene Codes, nicht BCP-47: Koreanisch heisst `kr`, Tschechisch `cz`,
// Brasilianisch `pt_br`. Vorher ging `lang` unveraendert hinaus, und eine
// App-Sprache, die OWM anders schreibt, bekam Englisch oder eine falsche
// Variante.
//
// Die Liste ist die der Anbieter-Doku, abgeschrieben am 2026-10-01 von
// https://openweathermap.org/current#multi (die 5-Tage-Vorhersage unter
// /forecast5 fuehrt dieselbe). `la` ist dort Lettisch, nicht Latein, und `sp`
// steht neben `es` - deshalb gilt ein App-Code NIE schon darum, weil er in
// dieser Liste vorkommt, sondern nur ueber die Zuordnung darunter.
// ----------------------------------------------------------------
export const OWM_LANGUAGES = new Set([
  'sq', 'af', 'ar', 'az', 'eu', 'be', 'bg', 'ca', 'zh_cn', 'zh_tw', 'hr', 'cz',
  'da', 'nl', 'en', 'fi', 'fr', 'gl', 'de', 'el', 'he', 'hi', 'hu', 'is', 'id',
  'it', 'ja', 'kr', 'ku', 'la', 'lt', 'mk', 'no', 'fa', 'pl', 'pt', 'pt_br',
  'ro', 'ru', 'sr', 'sk', 'sl', 'sp', 'es', 'sv', 'se', 'th', 'tr', 'ua', 'uk',
  'vi', 'zu',
]);

// Jede App-Sprache steht hier, auch die gleich geschriebenen: eine neue
// Locale-Datei ohne Zeile macht test:language-lists rot, statt still auf
// Englisch zu fallen. `null` heisst: OWM uebersetzt diese Sprache nicht, bewusst
// Englisch (bzw. OPENWEATHER_LANG).
export const OWM_LANG_BY_LOCALE = Object.freeze({
  ar: 'ar',
  ca: 'ca',
  cs: 'cz',
  de: 'de',
  el: 'el',
  en: 'en',
  'en-GB': 'en',
  es: 'es',
  fa: 'fa',
  fil: null,
  fr: 'fr',
  hi: 'hi',
  hu: 'hu',
  id: 'id',
  it: 'it',
  ja: 'ja',
  ko: 'kr',
  nb: 'no',
  nl: 'nl',
  pl: 'pl',
  pt: 'pt',
  'pt-BR': 'pt_br',
  ru: 'ru',
  sv: 'sv',
  tr: 'tr',
  uk: 'uk',
  vi: 'vi',
  zh: 'zh_cn',
  'zh-Hant': 'zh_tw',
});

/**
 * Der OWM-Code fuer einen eingehenden Sprachwert, oder null. Der Client schickt
 * seine App-Locale; OPENWEATHER_LANG ist laut Doku ein OWM-Code (`zh_tw` muss
 * dort weiter gehen). Darum: erst die App-Locale, dann ein OWM-Code wie
 * geschrieben, zuletzt ein Tag mit Region (`de-AT` -> `de`). Was nichts davon
 * ist, geht nicht in die URL.
 */
export function owmLanguage(raw) {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (Object.hasOwn(OWM_LANG_BY_LOCALE, value)) return OWM_LANG_BY_LOCALE[value];
  if (OWM_LANGUAGES.has(value.toLowerCase())) return value.toLowerCase();
  const locale = supportedLocaleFor(value);
  return locale && Object.hasOwn(OWM_LANG_BY_LOCALE, locale) ? OWM_LANG_BY_LOCALE[locale] : null;
}

// ----------------------------------------------------------------
// Warum eine Antwort ohne Wetter kommt - maschinenlesbar, damit der Client
// "nicht eingerichtet" (Kachel gibt es nicht) von "eingerichtet, aber gerade
// gescheitert" (Kachel bleibt stehen und sagt es) unterscheiden kann. Vorher
// sahen beide gleich aus, `{ data: null }`, und die Kachel verschwand bei einem
// Anbieterfehler aus dem Raster UND aus der Anpassen-Ablage.
// ----------------------------------------------------------------
const WEATHER_REASON = Object.freeze({
  NOT_CONFIGURED: 'not_configured',
  UPSTREAM_ERROR: 'upstream_error',
});

// ----------------------------------------------------------------
// Benannte Schritte von GET / und GET /geocode. Alle synchron: jedes `await`
// (Anbieterabruf, Lesen der Antwort) bleibt im Handler, damit Reihenfolge und
// Zahl der Yield-Punkte dieselben bleiben. Die Antworten selbst (`res.json`)
// schreibt ebenfalls nur der Handler.
// ----------------------------------------------------------------

/**
 * Ein Tag in `today` oder `forecast`.
 * @typedef {{ date: string, temp_min: number | null, temp_max: number | null, icon: string | undefined, desc: string | undefined }} WeatherDay
 */

/**
 * Der Cache-Eintrag, wenn er noch gilt - sonst null.
 *
 * Die halbe Stunde ist die eine Grenze, der ORTSTAG die andere. Eine kurz
 * vor Mitternacht abgelegte Antwort wuerde sonst noch eine halbe Stunde
 * danach ausgeliefert - mit `today.date` auf gestern: der erste
 * Vorhersagetag ist dann in Wahrheit heute, traegt aber nur seinen
 * Wochentag, und im Hauptblock steht das Hoch/Tief von gestern. Deshalb
 * liegt der Ortsoffset mit im Eintrag - nur damit laesst sich fragen, ob
 * der Tag, den die Antwort meint, ueberhaupt noch laeuft.
 *
 * @param {Map<string, any>} cache
 * @param {string} cacheKey
 */
function freshCachedWeather(cache, cacheKey) {
  const cached = cache.get(cacheKey);
  if (cached
    && Date.now() - cached.ts < CACHE_TTL_MS
    && cached.dayKey === utcDateKey(new Date(Date.now() + cached.offsetMs))) {
    return cached;
  }
  return null;
}

/**
 * Die Open-Meteo-Abfrage: aktuelles Wetter und sechs Tage, in Ortszeit.
 * @param {string | null} lat
 * @param {string | null} lon
 * @param {string | null} units
 */
function openMeteoForecastUrl(lat, lon, units) {
  const tempUnit  = units === 'imperial' ? 'fahrenheit' : 'celsius';
  const windUnit  = units === 'imperial' ? 'mph' : 'kmh';
  return [
    'https://api.open-meteo.com/v1/forecast',
    `?latitude=${encodeURIComponent(lat)}`,
    `&longitude=${encodeURIComponent(lon)}`,
    '&current=temperature_2m,apparent_temperature,relative_humidity_2m,is_day,weather_code,wind_speed_10m',
    '&daily=weather_code,temperature_2m_max,temperature_2m_min',
    '&timezone=auto',
    '&forecast_days=6',
    `&temperature_unit=${tempUnit}`,
    `&wind_speed_unit=${windUnit}`,
  ].join('');
}

/**
 * Die Open-Meteo-Antwort als `data` der Route, samt dem Offset des Ortes
 * fuer die Tagesgrenze des Caches.
 *
 * @param {any} om - die gelesene Antwort des Anbieters
 * @param {string | null | undefined} city
 * @param {string | null} units
 */
function openMeteoWeather(om, city, units) {
  const cur = om.current;
  const isDay = cur.is_day === 1;

  // Open-Meteo wird mit `timezone=auto` abgefragt, `daily.time` traegt also
  // die Kalendertage DES ORTES - der erste davon ist heute. Der Rueckfall
  // greift nur, wenn `daily` ganz fehlt; dann sind `today` und `forecast`
  // ohnehin leer.
  const days = (om.daily?.time ?? []).map((date, i) => ({
    date,
    temp_min: Math.round(om.daily.temperature_2m_min[i]),
    temp_max: Math.round(om.daily.temperature_2m_max[i]),
    icon: wmoIcon(om.daily.weather_code[i], true),
    desc: `wmo.${om.daily.weather_code[i]}`,
  }));
  const omToday = days[0]?.date ?? utcDateKey();
  // Open-Meteo gibt den Offset des Ortes mit heraus - Folge von
  // `timezone=auto`, die Antwort ist ohnehin in Ortszeit geschluesselt.
  const locationOffsetMs = (Number(om.utc_offset_seconds) || 0) * 1000;

  const data = {
    provider: 'open-meteo',
    // Ohne Ortsnamen kein Ersatz aus den Koordinaten: das waere die
    // Wohnposition auf jeder Kachel (ulsklyc/yuvomi-home-assistant#4).
    city: city || null,
    units,
    current: {
      temp:       Math.round(cur.temperature_2m),
      feels_like: Math.round(cur.apparent_temperature),
      humidity:   cur.relative_humidity_2m,
      icon:       wmoIcon(cur.weather_code, isDay),
      desc:       `wmo.${cur.weather_code}`,
      wind_speed: Math.round(cur.wind_speed_10m),
    },
    today: days.find((d) => d.date === omToday) ?? null,
    forecast: days.filter((d) => d.date > omToday).slice(0, 5),
  };
  return { data, locationOffsetMs };
}

/**
 * Die Drei-Stunden-Schritte der OWM-Vorhersage, zu ORTSTAGEN gebuendelt.
 *
 * Die Schritte tragen UTC-Zeitstempel (`dt_txt`), geschluesselt wird hier
 * aber nach Ortstag (siehe den Aufrufer zu `owmOffsetMs`).
 *
 * @param {any[]} list - `list` der Vorhersage-Antwort
 * @param {number} owmOffsetMs
 * @returns {WeatherDay[]}
 */
function owmLocalDays(list, owmOffsetMs) {
  const owmLocal = (dtTxt) => new Date(new Date(`${String(dtTxt).replace(' ', 'T')}Z`).getTime() + owmOffsetMs);
  const dayMap = new Map();
  for (const item of list) {
    const local = owmLocal(item.dt_txt);
    if (Number.isNaN(local.getTime())) continue;
    const dateStr = utcDateKey(local);
    if (!dayMap.has(dateStr)) dayMap.set(dateStr, { temps: [], items: [] });
    const day = dayMap.get(dateStr);
    day.temps.push(item.main.temp);
    day.items.push({ item, hour: local.getUTCHours() });
  }
  // Erst alle Tage bauen, dann heute heraustrennen - nicht waehrend des
  // Laufs deckeln: sonst haengt es an der Schluesselreihenfolge, ob der
  // laufende Tag ueberhaupt noch gesehen wird.
  const days = [];
  for (const [dateStr, { temps, items }] of dayMap) {
    // Der Schritt, der dem ORTSMITTAG am naechsten liegt. Ein fester
    // Griff nach '12:00:00' waere der UTC-Mittag, und bei einem Offset
    // wie +05:30 gaebe es ihn im Ortstag ueberhaupt nicht.
    const noon = items.reduce((best, cur) =>
      Math.abs(cur.hour - 12) < Math.abs(best.hour - 12) ? cur : best, items[0]).item;
    days.push({
      date:     dateStr,
      temp_min: Math.round(Math.min(...temps)),
      temp_max: Math.round(Math.max(...temps)),
      icon:     noon.weather[0]?.icon,
      desc:     noon.weather[0]?.description,
    });
  }
  return days;
}

/**
 * Die OWM-Antworten (aktuell und Vorhersage-Tage) als `data` der Route.
 * Ohne lesbare Vorhersage sind `days` leer.
 *
 * @param {any} currentJson - die gelesene Antwort fuer das aktuelle Wetter
 * @param {string | null} units
 * @param {string} owmToday - der Ortstag als YYYY-MM-DD
 * @param {WeatherDay[]} days
 */
function owmWeather(currentJson, units, owmToday, days) {
  let todayDay = days.find((d) => d.date === owmToday) ?? null;
  // `>` und nicht `!==`: die Liste kann mit einem bereits vergangenen
  // Ortstag beginnen, und der gehoert nicht an die Spitze einer
  // VORhersage.
  const forecastDays = days.filter((d) => d.date > owmToday).slice(0, 5);

  // DIESER PROVIDER KENNT KEINE TAGESSPANNE, also gibt er auch keine aus.
  //
  // Die Drei-Stunden-Liste beginnt beim naechsten Schritt, nicht bei
  // Mitternacht: nachmittags fehlen dem heutigen Bucket die Morgenwerte,
  // sein Maximum ist dann nicht das Tagesmaximum und kann sogar unter der
  // Ist-Temperatur daneben liegen. `main.temp_min`/`temp_max` taugen als
  // Ersatz ebenso wenig - das ist die momentane Streuung ueber das
  // Stadtgebiet, fuer die meisten Orte identisch mit `temp`, also zwei
  // gleiche Zahlen mit dem Anschein einer Auskunft.
  //
  // Open-Meteo liefert dagegen echte Tagesaggregate und behaelt sein
  // Hoch/Tief. `date` steht auch hier: es ist die Bezugsgroesse, an der die
  // Anzeige ihre Tage benennt, und die stimmt unabhaengig davon.
  todayDay = {
    date:     owmToday,
    temp_min: null,
    temp_max: null,
    icon:     todayDay?.icon ?? currentJson.weather[0]?.icon,
    desc:     todayDay?.desc ?? currentJson.weather[0]?.description,
  };

  return {
    provider: 'openweathermap',
    city: currentJson.name,
    units,
    current: {
      temp:       Math.round(currentJson.main.temp),
      feels_like: Math.round(currentJson.main.feels_like),
      humidity:   currentJson.main.humidity,
      icon:       currentJson.weather[0]?.icon,
      desc:       currentJson.weather[0]?.description,
      // metric/standard: m/s → km/h; imperial: already mph
      wind_speed: units === 'imperial'
        ? Math.round(currentJson.wind?.speed ?? 0)
        : Math.round((currentJson.wind?.speed ?? 0) * 3.6),
    },
    today: todayDay,
    forecast: forecastDays,
  };
}

/**
 * Legt die Antwort ab; ist der Cache voll, weichen die aeltesten Eintraege.
 * @param {Map<string, any>} cache
 * @param {string} cacheKey
 * @param {any} data
 * @param {number} locationOffsetMs
 */
function storeWeather(cache, cacheKey, data, locationOffsetMs) {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    for (const k of cache.keys()) {
      if (cache.size < CACHE_MAX_ENTRIES) break;
      cache.delete(k);
    }
  }
  cache.set(cacheKey, {
    data,
    ts: Date.now(),
    offsetMs: locationOffsetMs,
    dayKey: data.today?.date ?? utcDateKey(new Date(Date.now() + locationOffsetMs)),
  });
}

/**
 * Die Treffer der Ortssuche: nur Orte mit Namen und Koordinaten, Felder bereinigt.
 * @param {any} body - die gelesene Antwort des Anbieters
 */
function geocodePlaces(body) {
  return (Array.isArray(body?.results) ? body.results : [])
    .filter((r) => Number.isFinite(r?.latitude) && Number.isFinite(r?.longitude) && typeof r?.name === 'string')
    .map((r) => ({
      name: r.name,
      admin1: typeof r.admin1 === 'string' && r.admin1 ? r.admin1 : null,
      // Der Kreis trennt gleichnamige Orte derselben Region ("Halle" zweimal
      // in Flandern) - ohne ihn standen zwei identische Zeilen da.
      admin2: typeof r.admin2 === 'string' && r.admin2 ? r.admin2 : null,
      country: typeof r.country === 'string' && r.country ? r.country : null,
      country_code: typeof r.country_code === 'string' && r.country_code ? r.country_code : null,
      latitude: r.latitude,
      longitude: r.longitude,
      timezone: typeof r.timezone === 'string' && r.timezone ? r.timezone : null,
    }));
}

// ----------------------------------------------------------------
// Factory used by tests to inject a custom fetch function, cfgGet and logger.
// The router exported as default uses real global fetch + real DB.
// ----------------------------------------------------------------
export function buildRouter({ cfgGet: cfgGetFn = cfgGet, fetchFn = null, logger = log } = {}) {
  const router = express.Router();
  // Der Cache haengt am Router, nicht am Modul. Im Betrieb ist das derselbe eine
  // Cache wie zuvor (es gibt genau einen Router), in Tests aber der Unterschied
  // zwischen isoliert und nicht: ein modulweiter Cache reichte die Antwort des
  // einen Falls an den naechsten mit gleichen Koordinaten weiter, und der pruefte
  // dann stillschweigend das Ergebnis seines Vorgaengers.
  const cache = new Map();

  // Per-User-Wert vor Haushalt: liest '{key}:user:{id}' über denselben cfgGet.
  function effective(key, userId) {
    if (userId) {
      const u = cfgGetFn(`${key}:user:${userId}`);
      if (u !== null && u !== undefined) return u;
    }
    return cfgGetFn(key);
  }

  // EINE LOG-ZEILE JE GRUND UND CACHE-PERIODE. Fehlschlaege werden nicht
  // gecacht, jeder Aufruf der Uebersicht fragt den Anbieter also neu - ohne
  // Drossel schriebe ein ausgefallener Anbieter eine Zeile pro Seitenaufruf und
  // Mitglied. Der Schluessel ist der Grund selbst (Anbieter + Status/Fehlercode),
  // kein Ort: Koordinaten gehoeren nicht ins Log.
  const lastLogged = new Map();
  function logOnce(key, msg) {
    const now = Date.now();
    const prev = lastLogged.get(key);
    if (prev !== undefined && now - prev < CACHE_TTL_MS) return;
    if (lastLogged.size >= CACHE_MAX_ENTRIES) lastLogged.clear();
    lastLogged.set(key, now);
    logger.warn(msg);
  }

  // Die Quelle ergibt `none`, obwohl ein Anbieter gewaehlt ist: die Einrichtung
  // ist unvollstaendig. Fuer den Client ist das "nicht eingerichtet", fuer den
  // Betreiber aber ein Befund - sonst sucht er, warum das Wetter fehlt.
  function logIncompleteSetup(provider, lat, lon) {
    if (provider === 'openweathermap' && !process.env.OPENWEATHER_API_KEY) {
      logOnce('owm:no-key', 'OpenWeatherMap selected, but OPENWEATHER_API_KEY is not set - no weather');
    } else if (provider === 'open-meteo' && !(lat && lon)) {
      logOnce('om:no-coords', 'Open-Meteo selected, but no coordinates are stored - no weather');
    }
  }

  async function doFetch(url, opts) {
    // Node 22+ ships a global fetch — no node-fetch import needed.
    if (fetchFn) return fetchFn(url, opts);
    return fetch(url, opts);
  }

  // ---------------------------------------------------------------
  // GET /api/v1/weather
  // Response: { data: { provider, city, units, current, today, forecast } }
  //         | { data: null, reason: 'not_configured' | 'upstream_error' }
  // `today` traegt den Kalendertag AM WETTERORT samt Hoch/Tief; `forecast` sind
  // die Folgetage. Die Anzeige benennt ihre Tage an `today.date`, nicht am Index.
  // ---------------------------------------------------------------
  router.get('/', validateRequest(), async (req, res) => {
    // Ausserhalb des try, damit der catch unten den Anbieter nennen kann.
    let provider = null;
    try {
      // ── 1. Resolve provider ──────────────────────────────────
      // Die Vorrangregel (Datenbank vor `.env`) steht EINMAL in
      // services/weather-source.js - die Admin-Seite zeigt ihre Quelle aus
      // derselben Funktion an.
      const userId = req.authUserId;
      const resolved = resolveWeatherSource({
        provider: cfgGetFn('weather_provider'),
        lat:      effective('weather_lat', userId),
        lon:      effective('weather_lon', userId),
        city:     effective('weather_city', userId),
        units:    effective('weather_units', userId),
      });
      if (resolved.source === 'none') {
        logIncompleteSetup(cfgGetFn('weather_provider'), effective('weather_lat', userId), effective('weather_lon', userId));
        return res.json({ data: null, reason: WEATHER_REASON.NOT_CONFIGURED });
      }

      const { lat, lon, city, units } = resolved;
      provider = resolved.provider;
      const owmKey   = process.env.OPENWEATHER_API_KEY;
      const owmCity  = String(req.query.city || resolved.city);
      const owmLang  = owmLanguage(req.query.lang) ?? owmLanguage(process.env.OPENWEATHER_LANG) ?? 'en';

      // ── 2. Cache check ───────────────────────────────────────
      const cacheKey = provider === 'open-meteo'
        ? `om:${lat}|${lon}|${units}`
        : `owm:${owmCity}|${units}|${owmLang}`;
      const cached = freshCachedWeather(cache, cacheKey);
      if (cached) return res.json({ data: cached.data });

      // ── 3. Fetch ─────────────────────────────────────────────
      let data;
      // Der Offset des Wetterorts, gesetzt vom jeweiligen Zweig. Gebraucht wird er
      // nur fuer die Tagesgrenze des Caches oben.
      let locationOffsetMs = 0;

      if (provider === 'open-meteo') {
        const url = openMeteoForecastUrl(lat, lon, units);
        const omRes = await doFetch(url, { signal: AbortSignal.timeout(8000) });
        if (!omRes.ok) {
          logOnce(`open-meteo:http:${omRes.status}`, `Open-Meteo request failed: HTTP ${omRes.status}`);
          return res.json({ data: null, reason: WEATHER_REASON.UPSTREAM_ERROR });
        }
        const om = await omRes.json();
        ({ data, locationOffsetMs } = openMeteoWeather(om, city, units));
      } else {
        // OWM legacy path
        const currentUrl = `https://api.openweathermap.org/data/2.5/weather?${cityParam(owmCity)}&appid=${owmKey}&units=${units}&lang=${owmLang}`;
        const currentRes = await doFetch(currentUrl, { signal: AbortSignal.timeout(8000) });
        if (!currentRes.ok) {
          // 401 heisst hier fast immer: der API-Key ist falsch oder abgelaufen.
          logOnce(`openweathermap:http:${currentRes.status}`, `OpenWeatherMap request failed: HTTP ${currentRes.status}`);
          return res.json({ data: null, reason: WEATHER_REASON.UPSTREAM_ERROR });
        }
        const currentJson = await currentRes.json();

        const forecastUrl = `https://api.openweathermap.org/data/2.5/forecast?${cityParam(owmCity)}&appid=${owmKey}&units=${units}&lang=${owmLang}&cnt=40`;
        const forecastRes = await doFetch(forecastUrl, { signal: AbortSignal.timeout(8000) });

        // Die Drei-Stunden-Schritte tragen UTC-Zeitstempel (`dt_txt`), geschluesselt
        // wird hier aber nach ORTSTAG. Bisher war der Schluessel der UTC-Tag, und
        // das ging nur nahe des Nullmeridians gut: weit westlich davon warf der
        // Filter abends den falschen Tag weg und die Vorhersage begann bei
        // uebermorgen (#851), weit oestlich davon fiel ein UTC-Tag quer durch zwei
        // Ortstage und mischte deren Werte zu einem Hoch/Tief zusammen, das es
        // nirgends gab. `timezone` ist der Ortsoffset in Sekunden; fehlt er, ist
        // der Offset 0 und alles bleibt beim bisherigen UTC-Tag.
        const owmOffsetMs = (Number(currentJson.timezone) || 0) * 1000;
        const owmToday = utcDateKey(new Date(Date.now() + owmOffsetMs));
        locationOffsetMs = owmOffsetMs;
        let days = [];

        if (forecastRes.ok) {
          const forecastJson = await forecastRes.json();
          days = owmLocalDays(forecastJson.list ?? [], owmOffsetMs);
        }

        data = owmWeather(currentJson, units, owmToday, days);
      }

      // ── 4. Cache store ───────────────────────────────────────
      storeWeather(cache, cacheKey, data, locationOffsetMs);
      res.json({ data });
    } catch (err) {
      // Zeitueberschreitung, DNS, unlesbare Antwort. Der Code (`ENOTFOUND`,
      // `ECONNREFUSED`) steckt bei fetch in `cause`, der Name sagt Timeout.
      // Die Meldung ohne URL: die des Legacy-Anbieters traegt den API-Key.
      const code = err?.cause?.code || err?.code || err?.name || 'Error';
      const detail = String(err?.message ?? err).replace(/https?:\/\/\S+/g, '<url>');
      logOnce(`${provider ?? 'unknown'}:error:${code}`, `${provider ?? 'Weather'} request failed: ${code} (${detail})`);
      // Kein Error-Screen: die Kachel sagt "gerade nicht verfuegbar".
      res.json({ data: null, reason: WEATHER_REASON.UPSTREAM_ERROR });
    }
  });

  // ---------------------------------------------------------------
  // GET /api/v1/weather/geocode?name=Berlin&lang=de
  // Response: { data: [{ name, admin1, admin2, country, country_code, latitude,
  //                       longitude, timezone }] }
  //         | { data: null, reason: 'upstream_error' }
  //         | 400 { error, code: 400, reason: 'name_too_short' | 'name_too_long' }
  //
  // ORTSSUCHE FUER DAS STANDORTFORMULAR (R20, Ulas 2026-10-17). Vorher kannte
  // das Formular nur Breiten- und Laengengrad, und der Hinweis schickte zu
  // openstreetmap.org. Gefragt wird derselbe Anbieter wie beim Wetter
  // (Open-Meteo Geocoding, ohne Schluessel), serverseitig wie der Wetterabruf:
  // der Browser spricht nie mit dem Anbieter, und hinaus gehen nur der
  // Ortsname und die Sprache der Treffer. Der Ort steht nie im Log.
  //
  // Doku (gelesen 2026-10-17, open-meteo.com/en/docs/geocoding-api): `name`
  // ist Pflicht; leer und ein Zeichen liefern nichts, zwei Zeichen treffen
  // nur exakt, ab drei per Praefix. Ohne Treffer fehlt `results` in der
  // Antwort ganz. `language` klein geschrieben.
  // ---------------------------------------------------------------
  const geocodeCache = new Map();
  router.get('/geocode', validateRequest(), async (req, res) => {
    const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
    if (name.length < GEOCODE_MIN_CHARS) {
      return res.status(400).json({ error: 'Name too short.', code: 400, reason: 'name_too_short' });
    }
    if (name.length > GEOCODE_MAX_CHARS) {
      return res.status(400).json({ error: 'Name too long.', code: 400, reason: 'name_too_long' });
    }
    const locale = supportedLocaleFor(typeof req.query.lang === 'string' ? req.query.lang : '');
    const language = (locale ?? 'en').split('-')[0].toLowerCase();
    const cacheKey = `${language}|${name.toLowerCase()}`;
    const cached = geocodeCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return res.json({ data: cached.data });

    try {
      const url = [
        'https://geocoding-api.open-meteo.com/v1/search',
        `?name=${encodeURIComponent(name)}`,
        `&count=${GEOCODE_COUNT}`,
        `&language=${encodeURIComponent(language)}`,
        '&format=json',
      ].join('');
      const upstream = await doFetch(url, { signal: AbortSignal.timeout(8000) });
      if (!upstream.ok) {
        logOnce(`geocode:http:${upstream.status}`, `Open-Meteo geocoding failed: HTTP ${upstream.status}`);
        return res.json({ data: null, reason: WEATHER_REASON.UPSTREAM_ERROR });
      }
      const body = await upstream.json();
      const data = geocodePlaces(body);
      if (geocodeCache.size >= CACHE_MAX_ENTRIES) geocodeCache.delete(geocodeCache.keys().next().value);
      geocodeCache.set(cacheKey, { data, ts: Date.now() });
      res.json({ data });
    } catch (err) {
      // Wie beim Wetter: Code und Meldung ohne URL - die URL traegt den Ort.
      const code = err?.cause?.code || err?.code || err?.name || 'Error';
      logOnce(`geocode:error:${code}`, `Open-Meteo geocoding failed: ${code}`);
      res.json({ data: null, reason: WEATHER_REASON.UPSTREAM_ERROR });
    }
  });

  // ---------------------------------------------------------------
  // GET /api/v1/weather/icon/:code  (OWM icon proxy — kept for legacy)
  // Proxy für OpenWeatherMap-Icons - vermeidet externe Bild-Requests
  // im PWA-Standalone-Modus (CORS/CSP-Probleme auf Android Chrome).
  // ---------------------------------------------------------------
  router.get('/icon/:code', validateRequest(), async (req, res) => {
    // 2 to 4 letters or digits: the pattern of the schema of the operation
    // (#2810), checked before this handler runs.
    const { code } = req.params;
    try {
      const url = `https://openweathermap.org/img/wn/${code}@2x.png`;
      const upstream = await doFetch(url, { signal: AbortSignal.timeout(5000) });
      if (!upstream.ok) {
        return res.status(502).json({ error: 'Icon not available.', code: 502 });
      }
      res.setHeader('Content-Type', 'image/png');
      // no-store wie jede Medienroute: die Antwort liegt hinter der Anmeldung,
      // und eine oeffentlich cachebare Fassung nahm dort einen Set-Cookie-Kopf mit
      // in fremde Caches (services/display-accounts.js).
      res.setHeader('Cache-Control', 'no-store');
      // Natives fetch liefert einen Web-Stream; einmalig puffern und senden (Icons
      // sind wenige KB). Kein body.pipe wie bei node-fetch (dessen Node-Stream fehlt).
      res.end(Buffer.from(await upstream.arrayBuffer()));
    } catch (err) {
      log.warn('Icon proxy error:', err.message);
      res.status(502).json({ error: 'Icon proxy failed.', code: 502 });
    }
  });

  return router;
}

export default buildRouter();
