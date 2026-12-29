/**
 * Golden master page: the overview (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`); it reads no rows of its own.
 *          A new page is a new file here plus its masters; see the head of
 *          test/test-page-golden.js.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 1;

/**
 * A weather answer (server/services/weather.js, Open-Meteo): the seed names no place, so
 * without it no state draws the weather line, the weather tile or the wall's weather.
 * Five days, one per temperature band and tone.
 */
const WEATHER = {
  data: {
    provider: 'open-meteo', units: 'metric', city: 'Hamburg',
    current: { temp: 9, feels_like: 7, humidity: 81, wind_speed: 14, icon: 'cloud-sun', desc: 'wmo.2' },
    today: { date: '2026-03-11', temp_max: 12, temp_min: 4 },
    forecast: [
      { date: '2026-03-12', icon: 'sun', desc: 'wmo.0', temp_max: 21, temp_min: 9 },
      { date: '2026-03-13', icon: 'cloud-rain', desc: 'wmo.63', temp_max: 14, temp_min: 7 },
      { date: '2026-03-14', icon: 'cloud-lightning', desc: 'wmo.95', temp_max: 29, temp_min: 13 },
      { date: '2026-03-15', icon: 'cloud-snow', desc: 'wmo.73', temp_max: -1, temp_min: -6 },
      { date: '2026-03-16', icon: 'cloud', desc: 'wmo.3', temp_max: 8, temp_min: 2 },
    ],
  },
};
/** @type {[string, string, unknown, number]} */
const WEATHER_STUB = ['GET', '/api/v1/weather', WEATHER, 200];
/** The weather tile is hidden from the start; the customise view shows it without saving. */
const WEATHER_TILE = ['#dashboard-customize-btn', '[data-widget-show="weather"]'];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/dashboard/index.js',
  style: '/styles/dashboard.css',
  states: {
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    'member': { role: 'member' },
    'child': { role: 'child' },
    'caregiver': { role: 'caregiver' },
    'member-none': { role: 'member_none' },
    'display': { role: 'display' },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/dashboard', { error: 'Internal server error.', code: 500 }, 500]],
      console: [/^\[Dashboard\] Ladefehler: ApiError: Internal server error\. Status: 500$/],
    },
    // The page's own dialogs (plan E3).
    'admin-availability': { role: 'admin', actions: ['[data-avail-set][role="button"]'] },
    'admin-customize': { role: 'admin', actions: ['#dashboard-customize-btn'] },
    'admin-mobile-customize': { role: 'admin', device: 'mobile', actions: ['#dashboard-customize-btn'] },
    'admin-options-tasks': { role: 'admin', actions: ['#dashboard-customize-btn', '[data-widget-options="tasks"]'] },
    'admin-options-calendar': { role: 'admin', actions: ['#dashboard-customize-btn', '[data-widget-options="calendar"]'] },
    'admin-options-notes': { role: 'admin', actions: ['#dashboard-customize-btn', '[data-widget-options="notes"]'] },
    'admin-customize-publish': { role: 'admin', actions: ['#dashboard-customize-btn', '#dashboard-customize-publish'] },
    // The weather in its three places: the line of the masthead, the tile, the wall.
    'admin-weather': { role: 'admin', stubs: [WEATHER_STUB], shows: '.dashboard-overview__weather' },
    'admin-weather-tile': { role: 'admin', stubs: [WEATHER_STUB], actions: WEATHER_TILE, shows: '.weather-forecast' },
    'admin-mobile-weather-tile': { role: 'admin', device: 'mobile', stubs: [WEATHER_STUB], actions: WEATHER_TILE, shows: '.weather-forecast' },
    // The wall mode (utils/wall-mode.ts): its own surface instead of the overview.
    // It stands only on the address of the overview (isWallRoute), hence `path`.
    'admin-wall': { role: 'admin', path: '/', stubs: [WEATHER_STUB], actions: ['#dashboard-wall-enter'], shows: '.wall .wall-weather__day' },
    'admin-tablet-wall': { role: 'admin', path: '/', device: 'tablet', stubs: [WEATHER_STUB], actions: ['#dashboard-wall-enter'], shows: '.wall .wall-weather__day' },
    'admin-wall-timer': { role: 'admin', path: '/', stubs: [WEATHER_STUB], actions: ['#dashboard-wall-enter', '[data-wall-timer-start]'], shows: '.wall .wall__timer[data-state="running"]' },
  },
};
