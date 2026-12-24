import { idParam, op, jsonBody, langParam, stringPathParam, withCaseReasons, withValidationRefusal } from '../helpers.js';

const UNAUTHORIZED = { $ref: '#/components/responses/Unauthorized' };
const FORBIDDEN = { $ref: '#/components/responses/Forbidden' };
const SERVER_ERROR = { $ref: '#/components/responses/InternalServerError' };

/**
 * The answers of an operation (#2810, group 11b): its success and the refusals
 * of the route itself. The 400 of validateRequest() is added to every
 * operation with input at the end of preferencesPaths().
 * @param {string} description @param {Record<string, unknown>} [refusals]
 * @returns {Record<string, unknown>}
 */
const answers = (description, refusals = {}) => ({
  200: { description },
  401: UNAUTHORIZED,
  ...refusals,
  500: SERVER_ERROR,
});

/** @param {string} what */
const holidayServiceDown = (what) => ({ description: `OpenHolidays could not be reached; the answer is a fixed sentence that ${what} could not be loaded.` });

// The patterns the routes held by hand (COUNTRY_ISO_RE, SUBDIVISION_RE in
// server/settings/values.ts); test:validate-preferences holds them equal.
const COUNTRY_CODE = stringPathParam('countryCode', 'ISO-3166 alpha-2 country code in capitals, e.g. `DE`.', '^[A-Z]{2}$');
const SUBDIVISION_CODE = stringPathParam('subdivisionCode', 'Subdivision code of the country, e.g. `DE-BY`.', '^[A-Z]{2}-[A-Z0-9-]{1,10}$');

/** The operations with input: path, query or body. */
const WITH_INPUT = [
  ['/api/v1/preferences', 'put'],
  ['/api/v1/preferences/holidays/subdivisions/{countryCode}', 'get'],
  ['/api/v1/preferences/holidays/groups/{countryCode}', 'get'],
  ['/api/v1/preferences/holidays/groups/{countryCode}/{subdivisionCode}', 'get'],
  ['/api/v1/preferences/users/{id}/reset-layout', 'post'],
];

export function preferencesPaths() {
  /** @type {Record<string, Record<string, any>>} */
  const paths = {
    '/api/v1/preferences': {
      get: op({ summary: 'Get user preferences', tag: 'Preferences', description: 'Household preferences. Language fields: `language` (explicitly chosen data language, or `null` for automatic), plus two read-only values — `language_effective` (what actually applies: `language`, else the language part of `region`, else `en`) and `language_auto` (what automatic mode alone would yield, ignoring `language`). The data language decides in which language the server *stores* content it generates itself - birthday event titles, loan instalments, and the public/school holiday names pulled from OpenHolidays (#946) - so that the API, the ICS feed and calendar sync all agree. Changing it re-syncs the holiday cache on the next run, because that cache holds translated names rather than keys. Weather fields: `weather_provider` (`open-meteo` | `openweathermap` | `null` = auto-detect from env), `weather_lat`, `weather_lon`, `weather_city`, `weather_units` (`metric` | `imperial`). `weather_source` (read-only) says which household weather configuration applies: `{ source, provider, lat, lon, city, units }` where `source` is `db` (stored here), `env` (`WEATHER_*` or legacy `OPENWEATHER_*` server environment) or `none`. A stored configuration always wins over the environment; the per-member location is not part of it. It never contains an API key. Holiday fields: `holiday_country` (ISO-3166 alpha-2 or `null`), `holiday_subdivision` (e.g. `DE-BY` or `null`), `holiday_group` (school-holiday group for multilingual cantons, e.g. `CH-BE-VS`, or `null`), `holiday_show_public`, `holiday_show_school` (booleans), `holiday_public_color`, `holiday_school_color` (hex), `holiday_last_sync`. Overview fields: `dashboard_widgets` (the tile arrangement that applies to the calling user) and `dashboard_today_glance` (header band on/off), plus `dashboard_widgets_default` / `dashboard_today_glance_default` (what the household published as its default, `dashboard_widgets_default` is `null` when nothing was published) and `dashboard_follows_default` (`true` when the caller has no arrangement of their own and therefore follows the household). Module colour overrides: `module_colors` returns the caller\'s per-module accent colour overrides as a plain object; each present key maps to `{light: \'#RRGGBB\', dark: \'#RRGGBB\'}`; absent modules are not included; an empty object means no overrides.' }),
      put: op({ summary: 'Update user preferences', tag: 'Preferences', description: '`language` is admin-only: an ISO-639-1 code with a locale file, or `null`/`""` to fall back to automatic derivation from `region`. Changing it (or `region`, or `date_format`) re-titles the stored birthday events so every channel stays consistent. `timezone` is admin-only too: an IANA zone (validated against ICU, so aliases like `Europe/Kiev` are accepted), or `null`/`""` to fall back to the `TZ` env var, then the host zone, then UTC. It is the household zone used wherever a time carries none of its own - the calendar day server-side jobs call "today", the zone of the exported ICS feed, and the clock time events arrive with in Google and Outlook. The GET response carries both views: `timezone` (what is chosen, `null` for automatic) and `timezone_effective` (what applies, never `null`). `timezone_hint_dismissed` (admin-only boolean, household-wide) records that an admin has answered the question whether the household should adopt the browser zone; every accepted `timezone` write sets it to `true` as well. Weather fields (`weather_provider`, `weather_lat`, `weather_lon`, `weather_city`, `weather_units`) and holiday fields (`holiday_country`, `holiday_subdivision`, `holiday_group`, `holiday_show_public`, `holiday_show_school`, `holiday_public_color`, `holiday_school_color`) are admin-only. `weather_lat`/`weather_lon` are validated to ±90 / ±180, and `null` deletes them; colors must be 6-digit hex. Module feature toggles `health_cycle_enabled` (show the health cycle tab household-wide) and `rewards_require_approval` (redemptions need admin approval) are admin-only booleans, both default `true`. `tasks_late_decay_enabled` (admin-only boolean, default `false`) is the late-completion decay: a task completed after its `due_date` earns one point less per full overdue day (calendar days in the household zone), never below one point; the ledger rows of a reduced earning carry `decay_days` and `base_points`, other earn rows keep both `null`. `health_cycle_enabled_user` is the per-user opt-out for the same tab and is writable by anyone for themselves; it can only narrow the household setting, never widen it. The GET response exposes all three views: `health_cycle_enabled` (household), `health_cycle_enabled_user` (mine) and the read-only `health_cycle_effective` (both combined, which is what the UI renders). Overview fields: `dashboard_widgets` (array of `{id, visible, order, size, options?}`; `options` is stored but not interpreted - the server validates only its shape: a flat object, at most 8 keys, values boolean, finite number, short string or list of short strings) and `dashboard_today_glance` are personal and writable by anyone for themselves; sending `null` for either deletes the personal value, so the caller follows the household default again - including every later change to it. `dashboard_widgets_default` and `dashboard_today_glance_default` are the household default and admin-only; they never overwrite a member who has an arrangement of their own, and `null` removes the default. `module_colors` is per-user (any member may write their own). Each entry is `{light?: \'#RRGGBB\', dark?: \'#RRGGBB\'}` with at least one of the two; a theme left out or `null` follows the built-in token colour, and a `null` entry removes that module\'s override. Keys must be a built-in module id, `kitchen` (the four kitchen modules as one, as in navigation) or `third-party-<id>`; other keys are dropped without an error. PATCH semantics: unmentioned keys are left intact; `{}` is a no-op. A patch after which more than 30 entries would stand is refused with `400`, and nothing of it is written. The household fields `currency`, `app_name`, `housekeeping_payment_tasks` and `calendar_default_duration` are admin-only as well; a member who sends one of them gets `403` with `reason: \'admin_required\'`, also for an invalid value, and nothing of the patch is written. The body is required and must be an object; every field in it is checked by the settings registry, not by the document, and an unknown or read-only key is ignored.', stateChanging: true, requestBody: jsonBody('#/components/schemas/PreferencesUpdateInput'), responses: answers('The preferences after the patch (the GET view without `weather_source` and `screensaver_enabled`)', { 403: FORBIDDEN }) }),
    },
    '/api/v1/preferences/holidays/countries': { get: op({ summary: 'List countries supported for holidays', tag: 'Preferences', description: 'Proxies the OpenHolidays API (36 countries) and appends five further countries whose public holidays Yuvomi computes locally (US, CA, GB, AU, NZ - #965), when OpenHolidays does not already list them. Returns `{ data: [{ isoCode, name, schoolHolidays? }] }` for the country dropdown; `schoolHolidays: false` marks a locally computed country, none of which has school-holiday data available. When OpenHolidays is unreachable the response degrades to the locally computed countries instead of failing, so they stay selectable offline.', responses: answers('The countries', { 502: holidayServiceDown('the country list') }) }) },
    '/api/v1/preferences/holidays/subdivisions/{countryCode}': { get: op({ summary: 'List subdivisions for a country', tag: 'Preferences', params: [COUNTRY_CODE, langParam()], description: 'Proxies the OpenHolidays API, except for `GB` (not an OpenHolidays country - #965), which is answered locally with its three nations (`GB-ENG`, `GB-SCT`, `GB-NIR`), each with its own complete holiday list rather than a shared baseline. Returns `{ data: [{ isoCode, name }] }` for the state/region dropdown. `lang` picks the language of `name` and of the sort order; a name OpenHolidays does not carry in that language, an unsupported `lang` and the three `GB` nations come back in English. `lang` is read once: given twice it answers 400.', responses: answers('The subdivisions', { 502: holidayServiceDown('the region list') }) }) },
    '/api/v1/preferences/holidays/groups/{countryCode}': { get: op({ summary: 'List school-holiday groups for a country without subdivisions', tag: 'Preferences', params: [COUNTRY_CODE], description: 'Proxies the OpenHolidays API. Returns `{ data: [{ code, name }] }` of school-holiday groups that belong to the country itself, for a country OpenHolidays lists without subdivisions (Belgium: `BE-DE` / `BE-FR` / `BE-NL`). Empty for every country that has subdivisions - their groups come from the subdivision route.', responses: answers('The school-holiday groups of the country', { 502: holidayServiceDown('the school-holiday groups') }) }) },
    '/api/v1/preferences/holidays/groups/{countryCode}/{subdivisionCode}': { get: op({ summary: 'List school-holiday groups for a subdivision', tag: 'Preferences', params: [COUNTRY_CODE, SUBDIVISION_CODE], description: 'Proxies the OpenHolidays API. Returns `{ data: [{ code, name }] }` of school-holiday groups (multilingual cantons such as `CH-BE` split into e.g. `CH-BE-VS` / `CH-BE-EO`). Empty when the subdivision has a single school-holiday regime. Used to disambiguate overlapping same-named holidays (#434).', responses: answers('The school-holiday groups of the subdivision', { 502: holidayServiceDown('the school-holiday groups') }) }) },
    '/api/v1/preferences/holidays/sync': { post: op({ summary: 'Sync holidays for the configured country', tag: 'Preferences', admin: true, stateChanging: true, description: 'Fetches public/school holidays from OpenHolidays for the configured country/subdivision and caches them. Returns `{ data: { last_sync, incomplete } }`: `incomplete` is true when some or all of the dates could not be fetched, and `last_sync` keeps its old time when none could. Takes no body; one that is sent is ignored.', responses: answers('The time of the sync', { 502: { description: 'OpenHolidays could not be reached or answered with an error (`Holiday sync failed.`, with the class of the failure).' } }) }) },
    '/api/v1/preferences/users/{id}/reset-layout': {
      post: op({
        summary: 'Reset a member overview and menu layout (admin)',
        tag: 'Preferences',
        admin: true,
        stateChanging: true,
        params: [idParam('id', 'User ID')],
        description: 'Removes the member\'s personal overview arrangement (desktop, header band, phone) so they follow the household default again, including later changes to it. Resets `module_order`, `mobile_nav_order`, and `hidden_modules` to the standard order without falling back to a legacy pre-16.08 household `module_order` row. Never changes module permissions.',
        responses: answers('The reset layout state for the member', { 404: { description: 'User not found or display account (`reason: "members_member_not_found"`).' } }),
      }),
    },
  };
  for (const [path, method] of WITH_INPUT) withValidationRefusal(paths[path][method]);
  return withCaseReasons('preferences', {
    '/api/v1/preferences/users/{id}/reset-layout': {
      post: '404 `members_member_not_found` (unknown user ID or display account)',
    },
  }, paths);
}
