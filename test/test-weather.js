import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createErrorHandler } from '../server/middleware/error-handler.js';

const BASE_ENV_KEYS = ['OPENWEATHER_API_KEY', 'OPENWEATHER_CITY', 'OPENWEATHER_LANG', 'WEATHER_LAT', 'WEATHER_LON', 'WEATHER_CITY', 'WEATHER_UNITS'];

// Spin up the weather router with injected cfgGet (DB) + fetchFn (upstream).
// Returns { baseUrl, close }.
async function startApp({ env = {}, db = {}, fetchFn, userId, logger } = {}) {
  for (const k of BASE_ENV_KEYS) delete process.env[k];
  Object.assign(process.env, env);

  const { buildRouter } = await import('../server/routes/weather.js');
  const router = buildRouter({
    cfgGet: (key) => (key in db ? db[key] : null),
    fetchFn,
    ...(logger ? { logger } : {}),
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { if (userId) req.authUserId = userId; next(); });
  // At its real prefix, with the central error handler: validateRequest() finds
  // its operation by the mount and hands its 400 on (#2810).
  app.use('/api/v1/weather', router);
  app.use(createErrorHandler({ warn: () => {}, error: () => {} }));

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}/api/v1/weather`,
    close: () => new Promise((r) => server.close(r)),
  };
}

const OM_FETCH = async (url) => {
  if (new URL(String(url)).hostname !== 'api.open-meteo.com') throw new Error('unexpected URL: ' + url);
  return {
    ok: true,
    json: async () => ({
      current: { temperature_2m: 18.5, apparent_temperature: 16.0, relative_humidity_2m: 65,
        is_day: 1, weather_code: 2, wind_speed_10m: 14.4 },
      daily: {
        time: ['2026-06-05', '2026-06-06', '2026-06-07', '2026-06-08', '2026-06-09'],
        weather_code: [2, 61, 3, 0, 80],
        temperature_2m_max: [22, 18, 20, 25, 17],
        temperature_2m_min: [14, 12, 13, 16, 11],
      },
    }),
  };
};

const OM_FETCH_NIGHT = async () => ({
  ok: true,
  json: async () => ({
    current: { temperature_2m: 10, apparent_temperature: 8, relative_humidity_2m: 70,
      is_day: 0, weather_code: 0, wind_speed_10m: 5 },
    daily: { time: ['2026-06-05'], weather_code: [0], temperature_2m_max: [12], temperature_2m_min: [8] },
  }),
});

const OWM_FETCH = async (url) => {
  if (String(url).includes('/weather?')) {
    return { ok: true, json: async () => ({
      name: 'Hamburg', main: { temp: 15, feels_like: 13, humidity: 80 },
      weather: [{ icon: '04d', description: 'bedeckt' }], wind: { speed: 4 } }) };
  }
  if (String(url).includes('/forecast?')) {
    return { ok: true, json: async () => ({
      list: [{ dt_txt: '2026-06-06 12:00:00', main: { temp: 16 },
        weather: [{ icon: '10d', description: 'leichter Regen' }] }] }) };
  }
  throw new Error('unexpected URL: ' + url);
};

async function getJson(baseUrl) {
  const res = await fetch(`${baseUrl}/`);
  return { status: res.status, body: await res.json() };
}

test('no provider configured → { data: null, reason: not_configured }', async () => {
  const { baseUrl, close } = await startApp({});
  try {
    const { status, body } = await getJson(baseUrl);
    assert.equal(status, 200);
    assert.deepEqual(body, { data: null, reason: 'not_configured' });
  } finally { await close(); }
});

// --------------------------------------------------------
// Eingerichtet, aber gescheitert: ein eigener Grund und eine Log-Zeile
// --------------------------------------------------------
// Vorher war jede leere Antwort `{ data: null }` - der Client konnte "gibt es
// hier nicht" von "gerade kaputt" nicht unterscheiden und liess die Kachel in
// beiden Faellen verschwinden, samt ihrem Platz in der Anpassen-Ablage. Und
// wer als Betreiber nachsah, fand hoechstens eine Zeile ohne Anbieter.

function spyLogger() {
  const lines = [];
  const push = (level) => (msg) => lines.push({ level, msg: String(msg) });
  return { lines, debug: push('debug'), info: push('info'), warn: push('warn'), error: push('error') };
}

const OM_DB = { weather_provider: 'open-meteo', weather_lat: '51.51', weather_lon: '7.47' };

test('Open-Meteo antwortet mit HTTP 503 → upstream_error, Log nennt Anbieter und Status', async () => {
  const logger = spyLogger();
  const { baseUrl, close } = await startApp({
    db: OM_DB, logger,
    fetchFn: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  });
  try {
    const { status, body } = await getJson(baseUrl);
    assert.equal(status, 200);
    assert.deepEqual(body, { data: null, reason: 'upstream_error' });
    const warn = logger.lines.filter((l) => l.level === 'warn');
    assert.equal(warn.length, 1, 'genau eine Zeile');
    assert.match(warn[0].msg, /Open-Meteo/);
    assert.match(warn[0].msg, /503/);
    assert.ok(!/51\.51|7\.47/.test(warn[0].msg), 'keine Koordinaten im Log');
  } finally { await close(); }
});

test('Netzfehler (ENOTFOUND) → upstream_error, Log nennt den Fehlercode, nie die URL', async () => {
  const logger = spyLogger();
  const { baseUrl, close } = await startApp({
    env: { OPENWEATHER_API_KEY: 'geheim-123' },
    db: { weather_provider: 'openweathermap' },
    logger,
    fetchFn: async (url) => {
      const err = new TypeError(`fetch failed for ${url}`);
      err.cause = { code: 'ENOTFOUND' };
      throw err;
    },
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.deepEqual(body, { data: null, reason: 'upstream_error' });
    const warn = logger.lines.filter((l) => l.level === 'warn');
    assert.equal(warn.length, 1);
    assert.match(warn[0].msg, /openweathermap/);
    assert.match(warn[0].msg, /ENOTFOUND/);
    assert.ok(!warn[0].msg.includes('geheim-123'), 'der API-Key steht nicht im Log');
  } finally { await close(); }
});

test('ein ausgefallener Anbieter schreibt EINE Zeile je Cache-Periode, nicht eine je Aufruf', async () => {
  const logger = spyLogger();
  const { baseUrl, close } = await startApp({
    db: OM_DB, logger,
    fetchFn: async () => ({ ok: false, status: 500, json: async () => ({}) }),
  });
  try {
    for (let i = 0; i < 5; i += 1) {
      const { body } = await getJson(baseUrl);
      assert.equal(body.reason, 'upstream_error', `Aufruf ${i + 1}: der Grund bleibt`);
    }
    assert.equal(logger.lines.filter((l) => l.level === 'warn').length, 1);
  } finally { await close(); }
});

test('OpenWeatherMap gewaehlt, aber ohne API-Key → not_configured, und das Log sagt warum', async () => {
  const logger = spyLogger();
  const { baseUrl, close } = await startApp({ db: { weather_provider: 'openweathermap' }, logger });
  try {
    const { body } = await getJson(baseUrl);
    assert.deepEqual(body, { data: null, reason: 'not_configured' });
    const warn = logger.lines.filter((l) => l.level === 'warn');
    assert.equal(warn.length, 1);
    assert.match(warn[0].msg, /OPENWEATHER_API_KEY/);
  } finally { await close(); }
});

test('gar nichts eingerichtet: kein Log - das ist kein Befund', async () => {
  const logger = spyLogger();
  const { baseUrl, close } = await startApp({ logger });
  try {
    await getJson(baseUrl);
    assert.equal(logger.lines.length, 0);
  } finally { await close(); }
});

test('Open-Meteo via env: provider + city + cloud-sun icon + wmo desc + forecast shape', async () => {
  const { baseUrl, close } = await startApp({
    env: { WEATHER_LAT: '52.52', WEATHER_LON: '13.41', WEATHER_CITY: 'Berlin' },
    fetchFn: OM_FETCH,
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.provider, 'open-meteo');
    assert.equal(body.data.city, 'Berlin');
    assert.equal(body.data.current.icon, 'cloud-sun');
    assert.equal(body.data.current.desc, 'wmo.2');
    const fc = body.data.forecast;
    assert.ok(Array.isArray(fc) && fc.length > 0);
    for (const k of ['date', 'temp_min', 'temp_max', 'icon', 'desc']) assert.ok(k in fc[0]);
  } finally { await close(); }
});

// ulsklyc/yuvomi-home-assistant#4: ohne Ortsnamen stand im Feld `city` der
// Koordinaten-String in voller Genauigkeit (`lat, lon`) - die Wohnposition auf
// jeder Kachel, die jemand sieht. Ohne Namen ist `city` jetzt `null`.
test('Open-Meteo without a city name: city is null, never the coordinates', async () => {
  const { baseUrl, close } = await startApp({
    env: { WEATHER_LAT: '54.31665773950043', WEATHER_LON: '10.116079422296027' },
    fetchFn: OM_FETCH,
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.provider, 'open-meteo');
    assert.equal(body.data.city, null);
    assert.ok(!JSON.stringify(body).includes('54.3166'), 'the coordinates must not appear in the response');
  } finally { await close(); }
});

test('DB provider=open-meteo overrides env OPENWEATHER_API_KEY; night → moon', async () => {
  const { baseUrl, close } = await startApp({
    env: { OPENWEATHER_API_KEY: 'old-key' },
    db: { weather_provider: 'open-meteo', weather_lat: '48.14', weather_lon: '11.58', weather_city: 'München' },
    fetchFn: OM_FETCH_NIGHT,
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.provider, 'open-meteo');
    assert.equal(body.data.city, 'München');
    assert.equal(body.data.current.icon, 'moon');
  } finally { await close(); }
});

test('OWM legacy via env: provider + raw OWM icon code', async () => {
  const { baseUrl, close } = await startApp({
    env: { OPENWEATHER_API_KEY: 'key123', OPENWEATHER_CITY: 'Hamburg' },
    fetchFn: OWM_FETCH,
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.provider, 'openweathermap');
    assert.equal(body.data.city, 'Hamburg');
    assert.equal(body.data.current.icon, '04d');
  } finally { await close(); }
});

// #1523: `lang` ging unveraendert an OWM. Der Client schickt seine App-Locale,
// OWM hat eigene Codes - `pt-BR` heisst dort `pt_br`, `ko` `kr`, `cs` `cz`, und
// einen unbekannten Code beantwortet OWM auf Englisch statt mit einem Fehler.
// Gemessen wird die URL, die wirklich hinausgeht, in BEIDEN Abrufen.
async function owmLangSent({ query, env = {} }) {
  const sent = [];
  const fetchFn = (url) => {
    sent.push(new URL(String(url)).searchParams.getAll('lang'));
    return OWM_FETCH(url);
  };
  const { baseUrl, close } = await startApp({
    env: { OPENWEATHER_API_KEY: 'key123', OPENWEATHER_CITY: 'Hamburg', ...env },
    fetchFn,
  });
  try {
    const res = await fetch(`${baseUrl}/${query === undefined ? '' : `?lang=${encodeURIComponent(query)}`}`);
    assert.equal(res.status, 200);
  } finally { await close(); }
  assert.equal(sent.length, 2, 'aktuelles Wetter und Vorhersage');
  return sent;
}

test('OWM: die App-Locale geht als OWM-Code hinaus, nicht wie geschrieben (#1523)', async () => {
  for (const [appLocale, owmCode] of [['pt-BR', 'pt_br'], ['ko', 'kr'], ['cs', 'cz'], ['zh', 'zh_cn'], ['nb', 'no'], ['de', 'de']]) {
    assert.deepEqual(await owmLangSent({ query: appLocale }), [[owmCode], [owmCode]], `lang=${appLocale}`);
  }
});

test('OWM: was OWM nicht kennt, geht nicht in die URL - OPENWEATHER_LANG, sonst Englisch (#1523)', async () => {
  assert.deepEqual(await owmLangSent({ query: 'fil' }), [['en'], ['en']], 'Filipino kennt OWM nicht');
  assert.deepEqual(await owmLangSent({ query: 'fil', env: { OPENWEATHER_LANG: 'zh_tw' } }), [['zh_tw'], ['zh_tw']],
    'OPENWEATHER_LANG ist der Rueckfall des Betreibers und traegt einen OWM-Code');
  assert.deepEqual(await owmLangSent({ query: undefined, env: { OPENWEATHER_LANG: 'ua' } }), [['ua'], ['ua']]);
  // Vorher landete der Wert roh in der Query: ein `&` darin setzte eigene Parameter.
  assert.deepEqual(await owmLangSent({ query: 'de&units=imperial' }), [['en'], ['en']]);
});

// Die Einheit bestimmt, was Open-Meteo rechnet: die Zahlen der Antwort werden
// nur gerundet, nie umgerechnet. Gemessen wird die URL, die hinausgeht.
test('Open-Meteo: die Einheit geht als Temperatur- und Windeinheit hinaus', async () => {
  for (const { units, temp, wind } of [
    { units: 'metric', temp: 'celsius', wind: 'kmh' },
    { units: 'imperial', temp: 'fahrenheit', wind: 'mph' },
  ]) {
    /** @type {URLSearchParams[]} */
    const sent = [];
    // Als Variable statt Literal: startApp() ist untypisiert, und ein Literal
    // mit `fetchFn` zaehlte als Typfehler gegen die tsc-Baseline.
    const options = {
      db: { ...OM_DB, weather_units: units },
      fetchFn: (/** @type {string} */ url) => { sent.push(new URL(url).searchParams); return OM_FETCH(url); },
    };
    const { baseUrl, close } = await startApp(options);
    try {
      const { body } = await getJson(baseUrl);
      assert.equal(body.data.units, units);
    } finally { await close(); }
    assert.equal(sent.length, 1);
    assert.equal(sent[0].get('temperature_unit'), temp, units);
    assert.equal(sent[0].get('wind_speed_unit'), wind, units);
  }
});

// OWM liefert den Wind metrisch in m/s, imperial schon in mph. Ausgegeben wird
// km/h bzw. mph - umgerechnet wird also nur metrisch (4 m/s = 14,4 km/h).
test('OWM: Wind metrisch von m/s in km/h, imperial unveraendert in mph', async () => {
  for (const { units, wind } of [{ units: 'metric', wind: 14 }, { units: 'imperial', wind: 4 }]) {
    const options = {
      env: { OPENWEATHER_API_KEY: 'key123' },
      db: { weather_provider: 'openweathermap', weather_units: units },
      fetchFn: OWM_FETCH,
    };
    const { baseUrl, close } = await startApp(options);
    try {
      const { body } = await getJson(baseUrl);
      assert.equal(body.data.provider, 'openweathermap');
      assert.equal(body.data.units, units);
      assert.equal(body.data.current.wind_speed, wind, units);
    } finally { await close(); }
  }
});

test('per-user override beats household coords', async () => {
  const { baseUrl, close } = await startApp({
    db: {
      weather_provider: 'open-meteo',
      weather_lat: '48.14', weather_lon: '11.58', weather_city: 'München',
      'weather_lat:user:7': '52.52', 'weather_lon:user:7': '13.41', 'weather_city:user:7': 'Berlin',
    },
    fetchFn: OM_FETCH,
    userId: 7,
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.provider, 'open-meteo');
    assert.equal(body.data.city, 'Berlin');
  } finally { await close(); }
});

test('per-user Open-Meteo coords work without household provider', async () => {
  const { baseUrl, close } = await startApp({
    db: {
      'weather_lat:user:7': '52.52',
      'weather_lon:user:7': '13.41',
      'weather_city:user:7': 'Berlin',
      'weather_units:user:7': 'imperial',
    },
    fetchFn: OM_FETCH,
    userId: 7,
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.provider, 'open-meteo');
    assert.equal(body.data.city, 'Berlin');
    assert.equal(body.data.units, 'imperial');
  } finally { await close(); }
});

test('falls back to household coords when user has no override', async () => {
  const { baseUrl, close } = await startApp({
    db: { weather_provider: 'open-meteo', weather_lat: '48.14', weather_lon: '11.58', weather_city: 'München' },
    fetchFn: OM_FETCH,
    userId: 7,
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.city, 'München');
  } finally { await close(); }
});

// ── Der laufende Tag (#851) ─────────────────────────────────────────────────
// Die Vorhersage trennt heute heraus, damit die Anzeige ihn nicht doppelt zeigt.
// Genau diese Trennung war die Falle: die Anzeige beschriftete `forecast[0]`
// weiter als „Heute", obwohl dort schon morgen stand - die Reihe sah aus, als
// fehle ein Tag. Ab hier trägt der Payload den laufenden Tag als eigenes Feld,
// und daran benennt die Anzeige ihre Tage.
//
// Die Fixtures oben datieren bewusst auf 2026-06-05 und liefen damit an dieser
// Falle vorbei: der Filter griff nie, weil kein Mock-Tag je „heute" war.

test('Open-Meteo: der erste daily-Tag wird zu `today`, nicht zum ersten Vorhersagetag', async () => {
  const days = ['2026-06-05', '2026-06-06', '2026-06-07', '2026-06-08', '2026-06-09'];
  const { baseUrl, close } = await startApp({
    env: { WEATHER_LAT: '52.52', WEATHER_LON: '13.41', WEATHER_CITY: 'Berlin' },
    fetchFn: OM_FETCH,
  });
  try {
    const { body } = await getJson(baseUrl);
    const { today, forecast } = body.data;

    // `daily.time[0]` ist mit `timezone=auto` der laufende Tag AM ORT.
    assert.equal(today.date, days[0]);
    assert.equal(today.temp_max, 22);
    assert.equal(today.temp_min, 14);
    assert.equal(today.icon, 'cloud-sun');
    assert.equal(today.desc, 'wmo.2');

    // Und er steht kein zweites Mal in der Reihe darunter.
    assert.deepEqual(forecast.map((d) => d.date), days.slice(1));
  } finally { await close(); }
});

test('Open-Meteo: die Reihe überspringt keinen Tag zwischen heute und ihrem ersten Eintrag', async () => {
  const { baseUrl, close } = await startApp({
    env: { WEATHER_LAT: '52.52', WEATHER_LON: '13.41', WEATHER_CITY: 'Berlin' },
    fetchFn: OM_FETCH,
  });
  try {
    const { body } = await getJson(baseUrl);
    const { today, forecast } = body.data;
    const nextDay = new Date(`${today.date}T00:00:00Z`);
    nextDay.setUTCDate(nextDay.getUTCDate() + 1);
    assert.equal(forecast[0].date, nextDay.toISOString().slice(0, 10));
  } finally { await close(); }
});

test('Open-Meteo ohne daily-Block: kein `today`, keine Reihe - und kein Absturz', async () => {
  const { baseUrl, close } = await startApp({
    env: { WEATHER_LAT: '52.52', WEATHER_LON: '13.41' },
    fetchFn: async () => ({
      ok: true,
      json: async () => ({
        current: { temperature_2m: 18, apparent_temperature: 17, relative_humidity_2m: 60,
          is_day: 1, weather_code: 0, wind_speed_10m: 9 },
      }),
    }),
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.today, null);
    assert.deepEqual(body.data.forecast, []);
  } finally { await close(); }
});

// OWM ist der Legacy-Pfad und schlüsselt seine Drei-Stunden-Schritte in UTC.
// Der laufende Tag war deshalb der UTC-Tag - weit westlich davon wirft der
// abends den falschen Tag weg. Der Ortstag liegt im selben Schlüsselraum
// (derselbe Kalender, nur verschoben) und ist der Tag, den der Nutzer meint.
const OWM_TZ_FETCH = (timezone, dates) => async (url) => {
  if (String(url).includes('/weather?')) {
    return { ok: true, json: async () => ({
      name: 'Honolulu', timezone,
      main: { temp: 26, feels_like: 27, humidity: 70, temp_min: 22, temp_max: 29 },
      weather: [{ icon: '01d', description: 'klar' }], wind: { speed: 3 } }) };
  }
  if (String(url).includes('/forecast?')) {
    return { ok: true, json: async () => ({
      list: dates.map((d) => ({ dt_txt: `${d} 12:00:00`, main: { temp: 25 },
        weather: [{ icon: '02d', description: 'leicht bewoelkt' }] })) }) };
  }
  throw new Error('unexpected URL: ' + url);
};

test('OWM: `today` folgt dem Ortstag, nicht dem UTC-Tag', async () => {
  // UTC-10 (Pazifik/Honolulu): um 06:00 UTC ist dort noch der Vortag.
  const utcToday = new Date().toISOString().slice(0, 10);
  const localToday = new Date(Date.now() - 10 * 3600 * 1000).toISOString().slice(0, 10);
  const { baseUrl, close } = await startApp({
    env: { OPENWEATHER_API_KEY: 'key123', OPENWEATHER_CITY: 'Honolulu' },
    fetchFn: OWM_TZ_FETCH(-36000, [localToday, utcToday]),
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.today.date, localToday);
    // Der Ortstag ist heraus, alles danach bleibt - auch dann, wenn er in UTC
    // schon gestern heisst.
    assert.equal(body.data.forecast.some((d) => d.date === localToday), false);
    if (localToday !== utcToday) {
      assert.equal(body.data.forecast[0].date, utcToday);
    }
  } finally { await close(); }
});

test('OWM ohne timezone-Feld: der UTC-Tag bleibt die Bezugsgroesse', async () => {
  const utcToday = new Date().toISOString().slice(0, 10);
  const { baseUrl, close } = await startApp({
    env: { OPENWEATHER_API_KEY: 'key123', OPENWEATHER_CITY: 'Hamburg' },
    fetchFn: OWM_FETCH,
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.today.date, utcToday);
  } finally { await close(); }
});

test('OWM gibt NIE eine Tagesspanne aus - auch nicht, wenn heute in der Liste steht', async () => {
  // Zwei Quellen kaemen in Frage und beide taugen nicht. Die Drei-Stunden-Liste
  // beginnt beim naechsten Schritt: nachmittags fehlen ihrem heutigen Bucket die
  // Morgenwerte, sein Maximum kann sogar unter der Ist-Temperatur liegen.
  // `main.temp_min`/`temp_max` sind die momentane Streuung ueber das Stadtgebiet,
  // fuer die meisten Orte identisch mit `temp`. Der Bezugstag steht trotzdem -
  // an ihm benennt die Anzeige ihre Tage.
  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);

  for (const [label, dates] of [['ohne heutigen Bucket', [tomorrow]], ['mit heutigem Bucket', [today, tomorrow]]]) {
    const { baseUrl, close } = await startApp({
      env: { OPENWEATHER_API_KEY: 'key123', OPENWEATHER_CITY: `Honolulu-${label}` },
      fetchFn: OWM_TZ_FETCH(0, dates),
    });
    try {
      const { body } = await getJson(baseUrl);
      assert.equal(body.data.today.date, today, label);
      assert.equal(body.data.today.temp_max, null, `${label}: keine erfundene Hoechsttemperatur`);
      assert.equal(body.data.today.temp_min, null, `${label}: keine erfundene Tiefsttemperatur`);
      assert.equal(body.data.forecast[0].date, tomorrow, label);
    } finally { await close(); }
  }
});

test('Open-Meteo behaelt sein Hoch/Tief - dort sind es echte Tagesaggregate', async () => {
  const { baseUrl, close } = await startApp({
    env: { WEATHER_LAT: '52.52', WEATHER_LON: '13.41' },
    fetchFn: OM_FETCH,
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.today.temp_max, 22);
    assert.equal(body.data.today.temp_min, 14);
  } finally { await close(); }
});

test('der Cache haelt nicht ueber die Ortsmitternacht hinweg', async () => {
  // Eine kurz vor Mitternacht abgelegte Antwort haette sonst bis zu eine halbe
  // Stunde danach `today.date` auf gestern stehen - der erste Vorhersagetag ist
  // dann in Wahrheit heute, traegt aber nur seinen Wochentag.
  let served = 0;
  const daily = (start) => {
    const days = [0, 1, 2].map((i) =>
      new Date(new Date(`${start}T00:00:00Z`).getTime() + i * 86400000).toISOString().slice(0, 10));
    return { time: days, weather_code: [0, 1, 2], temperature_2m_max: [20, 21, 22], temperature_2m_min: [10, 11, 12] };
  };
  // Erst der 24., nach dem "Tageswechsel" der 25. - der Aufrufzaehler steht fuer
  // die verstrichene Zeit, denn Date.now() laesst sich hier nicht anhalten.
  const fetchFn = async () => ({
    ok: true,
    json: async () => ({
      utc_offset_seconds: 0,
      current: { temperature_2m: 18, apparent_temperature: 17, relative_humidity_2m: 60,
        is_day: 1, weather_code: 0, wind_speed_10m: 9 },
      daily: daily(served++ === 0 ? '2026-06-05' : '2026-06-06'),
    }),
  });

  const { baseUrl, close } = await startApp({
    env: { WEATHER_LAT: '1.11', WEATHER_LON: '2.22' },
    fetchFn,
  });
  try {
    const first = await getJson(baseUrl);
    assert.equal(first.body.data.today.date, '2026-06-05');

    // Zweiter Abruf: der Eintrag ist keine 30 Minuten alt, sein Tag aber ein
    // anderer als der laufende - beide Fixture-Tage liegen in der Vergangenheit,
    // also trifft `dayKey === heute` in keinem Fall zu und der Cache muss weichen.
    const second = await getJson(baseUrl);
    assert.equal(served, 2, 'der Cache haette eine Antwort von gestern weitergereicht');
    assert.equal(second.body.data.today.date, '2026-06-06');
  } finally { await close(); }
});

test('der Cache greift innerhalb desselben Ortstags', async () => {
  // Die Gegenprobe zum Test darueber: liegt der Tag der Antwort noch richtig,
  // darf kein zweiter Abruf hinausgehen.
  let served = 0;
  const today = new Date().toISOString().slice(0, 10);
  const next = (i) => new Date(Date.now() + i * 86400000).toISOString().slice(0, 10);
  const fetchFn = async () => {
    served += 1;
    return { ok: true, json: async () => ({
      utc_offset_seconds: 0,
      current: { temperature_2m: 18, apparent_temperature: 17, relative_humidity_2m: 60,
        is_day: 1, weather_code: 0, wind_speed_10m: 9 },
      daily: { time: [today, next(1), next(2)], weather_code: [0, 1, 2],
        temperature_2m_max: [20, 21, 22], temperature_2m_min: [10, 11, 12] },
    }) };
  };

  const { baseUrl, close } = await startApp({
    env: { WEATHER_LAT: '3.33', WEATHER_LON: '4.44' },
    fetchFn,
  });
  try {
    await getJson(baseUrl);
    await getJson(baseUrl);
    assert.equal(served, 1, 'derselbe Ortstag: der Cache muss halten');
  } finally { await close(); }
});

test('OWM: oestlich von UTC steht kein bereits vergangener Ortstag an der Spitze', async () => {
  // Kiritimati (UTC+14): der UTC-Tag deckt dort zwei Ortstage ab. Bis hierher
  // trennte der Filter nur den einen laufenden Tag heraus - ein davorliegender
  // blieb stehen und fuehrte die VORhersage an.
  const offsetSec = 14 * 3600;
  const localToday = new Date(Date.now() + offsetSec * 1000).toISOString().slice(0, 10);
  const dayBefore = new Date(Date.now() + offsetSec * 1000 - 86400000).toISOString().slice(0, 10);
  const dayAfter = new Date(Date.now() + offsetSec * 1000 + 86400000).toISOString().slice(0, 10);
  // In UTC ausgedrueckt, denn so kommen die Schritte von OWM herein.
  const asUtcStamp = (localDay, hour) =>
    new Date(new Date(`${localDay}T${String(hour).padStart(2, '0')}:00:00Z`).getTime() - offsetSec * 1000)
      .toISOString().replace('T', ' ').slice(0, 19);

  const { baseUrl, close } = await startApp({
    env: { OPENWEATHER_API_KEY: 'key123', OPENWEATHER_CITY: 'Kiritimati' },
    fetchFn: async (url) => {
      if (String(url).includes('/weather?')) {
        return { ok: true, json: async () => ({
          name: 'Kiritimati', timezone: offsetSec, main: { temp: 28, feels_like: 30, humidity: 75 },
          weather: [{ icon: '01d', description: 'klar' }], wind: { speed: 5 } }) };
      }
      return { ok: true, json: async () => ({ list: [
        { dt_txt: asUtcStamp(dayBefore, 21), main: { temp: 24 }, weather: [{ icon: '01n', description: 'klar' }] },
        { dt_txt: asUtcStamp(localToday, 12), main: { temp: 29 }, weather: [{ icon: '01d', description: 'klar' }] },
        { dt_txt: asUtcStamp(dayAfter, 12), main: { temp: 30 }, weather: [{ icon: '02d', description: 'leicht bewoelkt' }] },
      ] }) };
    },
  });
  try {
    const { body } = await getJson(baseUrl);
    assert.equal(body.data.today.date, localToday);
    assert.equal(body.data.forecast.some((d) => d.date <= localToday), false,
      'ein vergangener oder laufender Ortstag darf nicht in der Vorhersage stehen');
    assert.equal(body.data.forecast[0].date, dayAfter);
  } finally { await close(); }
});

test('OWM: die Tagesbuckets folgen dem Ortstag, nicht dem UTC-Tag', async () => {
  // Los Angeles (UTC-7): 00:00 UTC gehoert dort noch zum Vortag. Wird nach
  // UTC-Tagen gebuendelt, mischen sich Abend- und Folgetagswerte zu einem
  // Hoch/Tief, das es an keinem Ortstag gab.
  const offsetSec = -7 * 3600;
  const day = new Date(Date.now() + offsetSec * 1000 + 86400000).toISOString().slice(0, 10);
  const asUtcStamp = (localDay, hour) =>
    new Date(new Date(`${localDay}T${String(hour).padStart(2, '0')}:00:00Z`).getTime() - offsetSec * 1000)
      .toISOString().replace('T', ' ').slice(0, 19);

  const { baseUrl, close } = await startApp({
    env: { OPENWEATHER_API_KEY: 'key123', OPENWEATHER_CITY: 'Los Angeles' },
    fetchFn: async (url) => {
      if (String(url).includes('/weather?')) {
        return { ok: true, json: async () => ({
          name: 'Los Angeles', timezone: offsetSec, main: { temp: 21, feels_like: 20, humidity: 60 },
          weather: [{ icon: '01d', description: 'klar' }], wind: { speed: 4 } }) };
      }
      return { ok: true, json: async () => ({ list: [
        // Alle drei Schritte liegen am selben ORTSTAG, verteilen sich in UTC aber
        // ueber zwei Kalendertage.
        { dt_txt: asUtcStamp(day, 6),  main: { temp: 14 }, weather: [{ icon: '01d', description: 'klar' }] },
        { dt_txt: asUtcStamp(day, 12), main: { temp: 26 }, weather: [{ icon: '02d', description: 'sonnig' }] },
        { dt_txt: asUtcStamp(day, 21), main: { temp: 18 }, weather: [{ icon: '01n', description: 'klar' }] },
      ] }) };
    },
  });
  try {
    const { body } = await getJson(baseUrl);
    const entry = body.data.forecast.find((d) => d.date === day);
    assert.ok(entry, `${day} sollte als EIN Tag in der Vorhersage stehen`);
    assert.equal(body.data.forecast.length, 1, 'ein Ortstag, ein Eintrag');
    assert.equal(entry.temp_min, 14);
    assert.equal(entry.temp_max, 26);
    // Das Symbol kommt vom Schritt, der dem ORTSMITTAG am naechsten liegt.
    assert.equal(entry.desc, 'sonnig');
  } finally { await close(); }
});

test('GET /icon/:code: das Icon landet nicht im HTTP-Cache', async () => {
  // Hinter derselben Anmeldung wie jede andere Route; eine oeffentlich
  // cachebare Antwort nahm dort einen Set-Cookie-Kopf mit in fremde Caches
  // (services/display-accounts.js, DISPLAY_COOKIE_REFRESH_AFTER_MS).
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const { baseUrl, close } = await startApp({
    fetchFn: async (url) => {
      assert.equal(new URL(String(url)).hostname, 'openweathermap.org');
      return { ok: true, arrayBuffer: async () => PNG };
    },
  });
  try {
    const res = await fetch(`${baseUrl}/icon/01d`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  } finally { await close(); }
});

// ----------------------------------------------------------------
// Quellenermittlung (services/weather-source.js). Die Vorrangregel steht
// EINMAL dort; der Proxy holt damit seine Daten, die Admin-Seite zeigt damit
// an, woher das Wetter kommt. Vorher las die Seite nur die Datenbank und sagte
// "Nicht konfiguriert", waehrend das Widget Wetter aus der `.env` zeigte.
// ----------------------------------------------------------------
const { resolveWeatherSource } = await import('../server/services/weather-source.js');

const ENV_OM = { WEATHER_LAT: '52.52', WEATHER_LON: '13.41', WEATHER_CITY: 'Berlin', WEATHER_UNITS: 'imperial' };
const ENV_OWM = { OPENWEATHER_API_KEY: 'owm-secret-key-123', OPENWEATHER_CITY: 'Hamburg' };
const DB_OM = { weather_provider: 'open-meteo', weather_lat: '48.14', weather_lon: '11.58', weather_city: 'München' };

// Szenario -> erwartete Quelle/Anbieter. Die Datenbank gewinnt, ein gesetzter,
// aber unvollstaendiger DB-Anbieter sperrt die `.env` (dann gar kein Wetter).
const SOURCE_CASES = [
  { name: 'nichts konfiguriert', env: {}, db: {}, source: 'none', provider: null },
  { name: 'nur WEATHER_*', env: ENV_OM, db: {}, source: 'env', provider: 'open-meteo' },
  { name: 'nur OPENWEATHER_* (Legacy)', env: ENV_OWM, db: {}, source: 'env', provider: 'openweathermap' },
  { name: 'WEATHER_* vor OPENWEATHER_*', env: { ...ENV_OM, ...ENV_OWM }, db: {}, source: 'env', provider: 'open-meteo' },
  { name: 'DB gewinnt gegen WEATHER_*', env: ENV_OM, db: DB_OM, source: 'db', provider: 'open-meteo' },
  { name: 'DB gewinnt gegen OPENWEATHER_*', env: ENV_OWM, db: DB_OM, source: 'db', provider: 'open-meteo' },
  { name: 'DB-Koordinaten ohne Anbieter gewinnen', env: ENV_OM,
    db: { weather_lat: '48.14', weather_lon: '11.58' }, source: 'db', provider: 'open-meteo' },
  { name: 'DB-Anbieter OWM mit Key aus der .env', env: ENV_OWM,
    db: { weather_provider: 'openweathermap' }, source: 'db', provider: 'openweathermap' },
  { name: 'DB-Anbieter OWM ohne Key sperrt WEATHER_*', env: ENV_OM,
    db: { weather_provider: 'openweathermap' }, source: 'none', provider: null },
  { name: 'DB-Anbieter Open-Meteo ohne Koordinaten sperrt WEATHER_*', env: ENV_OM,
    db: { weather_provider: 'open-meteo' }, source: 'none', provider: null },
];

function storedFrom(db) {
  return {
    provider: db.weather_provider ?? null,
    lat: db.weather_lat ?? null,
    lon: db.weather_lon ?? null,
    city: db.weather_city ?? null,
    units: db.weather_units ?? null,
  };
}

test('resolveWeatherSource: DB vor .env, WEATHER_* vor OPENWEATHER_*', () => {
  for (const c of SOURCE_CASES) {
    const got = resolveWeatherSource(storedFrom(c.db), c.env);
    assert.equal(got.source, c.source, `${c.name}: Quelle`);
    assert.equal(got.provider, c.provider, `${c.name}: Anbieter`);
  }
});

test('resolveWeatherSource: env-Quelle traegt Stadt, Koordinaten und Einheit - nie den Key', () => {
  assert.deepEqual(resolveWeatherSource(storedFrom({}), { ...ENV_OM, ...ENV_OWM }), {
    source: 'env', provider: 'open-meteo', lat: '52.52', lon: '13.41', city: 'Berlin', units: 'imperial',
  });
  const owm = resolveWeatherSource(storedFrom({}), { ...ENV_OWM, OPENWEATHER_UNITS: 'imperial' });
  assert.deepEqual(owm, {
    source: 'env', provider: 'openweathermap', lat: null, lon: null, city: 'Hamburg', units: 'imperial',
  });
  for (const c of SOURCE_CASES) {
    const json = JSON.stringify(resolveWeatherSource(storedFrom(c.db), c.env));
    assert.ok(!json.includes(ENV_OWM.OPENWEATHER_API_KEY), `${c.name}: API-Key im Ergebnis`);
  }
});

test('der Proxy folgt derselben Quellenermittlung wie die Admin-Seite', async () => {
  // Der Proxy antwortet mit dem Anbieter, den resolveWeatherSource nennt -
  // sonst zeigte die Admin-Seite eine andere Quelle als das Dashboard.
  const ANY_FETCH = async (url) => (new URL(String(url)).hostname === 'api.open-meteo.com'
    ? OM_FETCH(url)
    : OWM_FETCH(url));
  for (const c of SOURCE_CASES) {
    const { baseUrl, close } = await startApp({ env: c.env, db: c.db, fetchFn: ANY_FETCH });
    try {
      const { body } = await getJson(baseUrl);
      assert.equal(body.data?.provider ?? null, c.provider, `${c.name}: Proxy`);
    } finally { await close(); }
  }
  for (const k of [...BASE_ENV_KEYS, 'OPENWEATHER_UNITS']) delete process.env[k];
});

// --------------------------------------------------------
// Ortssuche (R20, Ulas 2026-10-17): GET /geocode fragt Open-Meteo Geocoding.
// Hinaus gehen nur Ortsname und Sprache, der Ort steht nie im Log.
// --------------------------------------------------------
const GEO_RESULTS = {
  results: [
    { id: 2950159, name: 'Berlin', latitude: 52.52437, longitude: 13.41053, elevation: 74,
      country_code: 'DE', country: 'Deutschland', admin1: 'Land Berlin', timezone: 'Europe/Berlin',
      population: 3426354, postcodes: ['10115'] },
    { id: 1, name: 'Berlin', latitude: 44.4687, longitude: -71.1851, country_code: 'US',
      country: 'Vereinigte Staaten', admin1: 'New Hampshire', admin2: 'Coos County', timezone: 'America/New_York' },
    { id: 2, name: 'kaputt', latitude: null, longitude: 3 },
  ],
};

test('Ortssuche: nur Name, Sprache und Trefferzahl gehen an den Geocoding-Dienst', async () => {
  const seen = [];
  const fetchFn = async (url) => { seen.push(new URL(String(url))); return { ok: true, json: async () => GEO_RESULTS }; };
  const { baseUrl, close } = await startApp({ fetchFn });
  try {
    const res = await fetch(`${baseUrl}/geocode?name=${encodeURIComponent(' Berlin ')}&lang=de-AT`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(seen.length, 1);
    assert.equal(seen[0].hostname, 'geocoding-api.open-meteo.com');
    assert.equal(seen[0].pathname, '/v1/search');
    assert.deepEqual([...seen[0].searchParams.keys()].sort(), ['count', 'format', 'language', 'name']);
    assert.equal(seen[0].searchParams.get('name'), 'Berlin');
    assert.equal(seen[0].searchParams.get('language'), 'de');
    assert.deepEqual(body.data, [
      { name: 'Berlin', admin1: 'Land Berlin', admin2: null, country: 'Deutschland', country_code: 'DE',
        latitude: 52.52437, longitude: 13.41053, timezone: 'Europe/Berlin' },
      { name: 'Berlin', admin1: 'New Hampshire', admin2: 'Coos County', country: 'Vereinigte Staaten', country_code: 'US',
        latitude: 44.4687, longitude: -71.1851, timezone: 'America/New_York' },
    ], 'ein Treffer ohne Koordinaten faellt weg, Felder ausser den genannten gehen nicht hinaus');
  } finally { await close(); }
});

test('Ortssuche: ein Zeichen fragt den Anbieter gar nicht erst - 400 name_too_short', async () => {
  let calls = 0;
  const { baseUrl, close } = await startApp({ fetchFn: async () => { calls += 1; return { ok: true, json: async () => GEO_RESULTS }; } });
  try {
    for (const name of ['', 'B', '  b  ']) {
      const res = await fetch(`${baseUrl}/geocode?name=${encodeURIComponent(name)}`);
      assert.equal(res.status, 400, `"${name}"`);
      assert.equal((await res.json()).reason, 'name_too_short');
    }
    const long = await fetch(`${baseUrl}/geocode?name=${'x'.repeat(101)}`);
    assert.equal(long.status, 400);
    assert.equal((await long.json()).reason, 'name_too_long');
    assert.equal(calls, 0);
  } finally { await close(); }
});

test('Ortssuche: ohne Treffer fehlt `results` beim Anbieter - die Antwort ist eine leere Liste', async () => {
  const { baseUrl, close } = await startApp({ fetchFn: async () => ({ ok: true, json: async () => ({ generationtime_ms: 0.4 }) }) });
  try {
    const res = await fetch(`${baseUrl}/geocode?name=Xyzzyqq`);
    assert.deepEqual(await res.json(), { data: [] });
  } finally { await close(); }
});

test('Ortssuche: Anbieterfehler und Zeitueberschreitung -> upstream_error, der Ort steht nicht im Log', async () => {
  const lines = [];
  const logger = { warn: (msg) => lines.push(String(msg)) };
  for (const fetchFn of [
    async () => ({ ok: false, status: 503, json: async () => ({}) }),
    async () => { throw Object.assign(new Error('The operation was aborted due to timeout https://geocoding-api.open-meteo.com/v1/search?name=Musterdorf'), { name: 'TimeoutError' }); },
  ]) {
    const { baseUrl, close } = await startApp({ fetchFn, logger });
    try {
      const res = await fetch(`${baseUrl}/geocode?name=Musterdorf`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { data: null, reason: 'upstream_error' });
    } finally { await close(); }
  }
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.ok(lines.every((l) => !/Musterdorf/.test(l)), lines.join('\n'));
  assert.match(lines[0], /HTTP 503/);
  assert.match(lines[1], /TimeoutError/);
});

test('Ortssuche: dieselbe Frage in derselben Sprache kommt aus dem Cache', async () => {
  let calls = 0;
  const { baseUrl, close } = await startApp({ fetchFn: async () => { calls += 1; return { ok: true, json: async () => GEO_RESULTS }; } });
  try {
    await fetch(`${baseUrl}/geocode?name=Berlin&lang=de`);
    await fetch(`${baseUrl}/geocode?name=berlin&lang=de`);
    assert.equal(calls, 1);
    await fetch(`${baseUrl}/geocode?name=Berlin&lang=fr`);
    assert.equal(calls, 2, 'eine andere Sprache ist eine andere Frage');
  } finally { await close(); }
});

// #2353: Das Suchfeld versprach in allen Sprachen "Stadt oder Postleitzahl".
// Open-Meteo findet eine Postleitzahl aber nur, wo GeoNames sie einem Ort
// angeheftet hat (gemessen 2026-10-29): 01099 und 01067 (Dresden) liefern
// nichts, 10115 (Berlin) liefert New York City, 80331 zufaellig Muenchen.
// Der Platzhalter darf deshalb keine Postleitzahl mehr anbieten.
test('#2353: der Platzhalter der Ortssuche verspricht keine Postleitzahl', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../public/locales/', import.meta.url);
  const postcodeTerms = [
    'postleitzahl', 'postcode', 'postal', 'código postal', 'code postal', 'psč', 'ταχυδρομικ',
    'البريدي', 'پستی', 'पिन', 'irányítószám', 'kode pos', 'cap', '郵便番号', '우편번호',
    'postnummer', 'pocztowy', 'cep', 'почтов', 'поштов', 'posta kodu', 'bưu chính', '郵遞區號', '邮政编码',
  ];
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length > 20);
  for (const f of files) {
    const json = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
    const value = JSON.stringify(json).match(/"weatherPlacePlaceholder":"([^"]*)"/)?.[1];
    assert.ok(value, `${f}: weatherPlacePlaceholder fehlt`);
    const words = value.toLowerCase();
    for (const term of postcodeTerms) {
      const hit = term === 'cap' || term === 'cep' ? new RegExp(`\\b${term}\\b`).test(words) : words.includes(term);
      assert.ok(!hit, `${f}: "${value}" verspricht eine Postleitzahl ("${term}")`);
    }
  }
});
