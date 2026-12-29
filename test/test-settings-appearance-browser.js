/**
 * Module: behaviour tests of the settings sheets "Darstellung" and "Dieses Gerät"
 *         (Phase 4, R2 T1)
 * Purpose: what public/settings/pages/personal-appearance.ts (both sheets) and
 *          personal-device.ts show, store on this device and send to the server. Written
 *          against the sheets before their redraw with lit-html, so that the redraw changes
 *          no expectation. The Web Push section of the device sheet belongs to the module
 *          sheets' suite (test/test-settings-modules-browser.js).
 *
 * Run: npm run test:settings-appearance-browser (builds the browser-test layout first)
 * Dependencies: test/settings-sheet-harness.js, test/document-guards-harness.js
 */

import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { startHarness } from './document-guards-harness.js';
import { openSheetPage, refusal, PREFERENCES } from './settings-sheet-harness.js';
import { selectBudget, selectUnits } from './select-budget.js';
import { CURRENCY_CODES } from '../public/shared/currency-codes.ts';
import { REGION_PRESETS } from '../public/utils/region-presets.ts';

// The page-side `import(path)` calls are browser URLs, but test:db-isolation
// cannot tell them from a Node import that might reach server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let harness;
/** @type {Awaited<ReturnType<typeof openSheetPage>>} */
let sheet;
/** The zone of the browser: with another one for the household the sheet shows a hint. */
let browserZone = '';
/** What this device has stored before the first case. @type {Record<string, string>} */
let stored = {};

/** `--test-timeout` ends a case, not a hook: a page that hangs must not hold the job. */
const HOOK = { timeout: 60_000 };

before(async () => {
  harness = await startHarness();
  sheet = await openSheetPage(harness);
  browserZone = await sheet.page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  stored = await sheet.page.evaluate(() => ({ ...localStorage }));
}, { timeout: 120_000 });

afterEach(async () => {
  await sheet.page.evaluate(async (/** @type {Record<string, string>} */ start, dir) => {
    localStorage.clear();
    for (const [key, value] of Object.entries(start)) localStorage.setItem(key, value);
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-large-text');
    document.documentElement.removeAttribute('data-screensaver-idle');
    window.dispatchEvent(new Event('appinstalled')); // drops a deferred install prompt
    await (await import(`${dir}i18n.js`)).setLocale('de');
  }, stored, '/');
  assert.deepEqual(await sheet.finish(), [], 'the page reported errors');
}, HOOK);

// The page goes with its browser: closing one that hangs would wait without an end.
after(async () => { await harness?.close(); }, HOOK);

const APPEARANCE = '/settings/personal/appearance';
const DEVICE = '/settings/personal/device';

/** Opens the sheet "Darstellung" with these preferences. @param {object} [preferences] @param {string} [role] */
async function openAppearance(preferences = {}, role = 'admin') {
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, timezone_effective: browserZone, ...preferences } });
  await sheet.open(APPEARANCE, { role });
}

/** What this device has stored under `key`. @param {string} key */
const kept = (key) => sheet.page.evaluate((k) => localStorage.getItem(k), key);

/** The name the browser has for a code in German. @param {Intl.DisplayNamesType} type @param {string} code @param {string} [locale] */
const nameOf = (type, code, locale = 'de') => sheet.page.evaluate((t, c, l) => new Intl.DisplayNames([l], { type: t }).of(c) ?? c, type, code, locale);

/** The hint line that puts the value in force before the hint. @param {string} value @param {string} key */
const withCurrent = async (value, key) => sheet.t('settings.hintWithCurrent', { value, hint: await sheet.t(key) });

/** Answers the next PUT /preferences with `data`. @param {object} [data] */
const savesAs = (data = {}) => sheet.answer('PUT /preferences', { data });

// ------------------------------------------------------------------ theme and language

test('the theme is one choice of three with its icon, kept on this device', async () => {
  await openAppearance();
  const look = () => sheet.page.evaluate(() => {
    const group = document.querySelector('#theme-toggle');
    return {
      role: group?.getAttribute('role'), name: group?.getAttribute('aria-label'),
      items: [...group?.querySelectorAll('[role="radio"]') ?? []].map((el) => [
        el.textContent?.trim(), el.getAttribute('aria-checked'), /** @type {HTMLElement} */ (el).tabIndex,
      ]),
      icons: [...group?.querySelectorAll('[role="radio"] [data-lucide], [role="radio"] svg') ?? []].length,
    };
  });
  const names = [await sheet.t('settings.themeSystem'), await sheet.t('settings.themeLight'), await sheet.t('settings.themeDark')];
  assert.deepEqual(await look(), {
    role: 'radiogroup', name: await sheet.t('settings.sectionDesign'), icons: 3,
    items: [[names[0], 'true', 0], [names[1], 'false', -1], [names[2], 'false', -1]],
  });
  await sheet.page.focus('#theme-toggle [aria-checked="true"]');
  await sheet.page.keyboard.press('ArrowLeft');
  assert.deepEqual((await look()).items.map(([, on]) => on), ['false', 'false', 'true'], 'the arrow keys choose');
  assert.equal(await kept('yuvomi-theme'), 'dark');
  assert.equal(await sheet.page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  await openAppearance();
  assert.equal((await look()).items[2][1], 'true', 'and the sheet opens on it');
  await sheet.click('#theme-toggle [role="radio"]');
  assert.equal(await sheet.page.evaluate(() => document.documentElement.getAttribute('data-theme')), null, 'System leaves it to the device');
  assert.deepEqual(sheet.takeWrites(), []);
});

test('larger text keeps its pending choice across leaving and returning, and reverts on rejection (#4013)', async () => {
  /** Holds only PUT /preferences so switching sheets keeps reading the cached GET. */
  const holdPut = () => sheet.page.evaluate(() => {
    const real = window.fetch;
    /** @type {any} */ (window).__releasePut = () => {};
    /** @type {any} */ (window).__restoreFetch = () => { window.fetch = real; };
    const gate = new Promise((resolve) => { /** @type {any} */ (window).__releasePut = resolve; });
    window.fetch = (input, init) => (String(input).includes('/preferences') && init?.method === 'PUT'
      ? gate.then(() => real(input, init))
      : real(input, init));
  });
  const releaseAndRestorePut = () => sheet.page.evaluate(() => {
    /** @type {any} */ (window).__releasePut?.();
    /** @type {any} */ (window).__restoreFetch?.();
  });
  const switchState = () => sheet.page.evaluate(() => {
    const el = /** @type {HTMLInputElement} */ (document.querySelector('#large-text-toggle'));
    return [el.checked, el.disabled];
  });

  await openAppearance({ large_text: false });
  savesAs({ large_text: true });
  await holdPut();
  try {
    await sheet.click('#large-text-toggle');
    assert.deepEqual(await switchState(), [true, true]);

    // Leave and return inside the same settings visit: preferences cache still holds false.
    await sheet.update(DEVICE);
    await sheet.until('device sheet stands', () => document.querySelector('#wall-mode-toggle'));
    await sheet.update(APPEARANCE);
    await sheet.until('appearance sheet stands again', () => document.querySelector('#large-text-toggle'));
    assert.deepEqual(await switchState(), [true, true], 'returning during save shows the pending choice, not the stale cached answer');

    await releaseAndRestorePut();
    await sheet.until('toggle unlocks after save', () => {
      const el = /** @type {HTMLInputElement | null} */ (document.querySelector('#large-text-toggle'));
      return el !== null && !el.disabled;
    });
    assert.equal((await sheet.see('#large-text-toggle')).checked, true);
    assert.equal(await sheet.page.evaluate(() => document.documentElement.hasAttribute('data-large-text')), true);
    assert.deepEqual(await sheet.takeToasts(), [], 'larger text shows no success toast');
  } finally {
    await releaseAndRestorePut();
  }

  // Same leave-and-return flow when the save fails: the returned switch reverts to off.
  await sheet.page.evaluate(() => document.documentElement.removeAttribute('data-large-text'));
  await openAppearance({ large_text: false });
  sheet.answer('PUT /preferences', refusal('not_authorized', 403), 403);
  await holdPut();
  try {
    await sheet.click('#large-text-toggle');
    await sheet.update(DEVICE);
    await sheet.until('device sheet stands', () => document.querySelector('#wall-mode-toggle'));
    await sheet.update(APPEARANCE);
    await sheet.until('appearance sheet stands again', () => document.querySelector('#large-text-toggle'));
    assert.deepEqual(await switchState(), [true, true]);

    await releaseAndRestorePut();
    await sheet.until('toggle reverts and unlocks after refusal', () => {
      const el = /** @type {HTMLInputElement | null} */ (document.querySelector('#large-text-toggle'));
      return el !== null && !el.checked && !el.disabled;
    });
    assert.equal(await sheet.page.evaluate(() => document.documentElement.hasAttribute('data-large-text')), false);
    assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('common.errorNoPermission')]);
  } finally {
    await releaseAndRestorePut();
  }
});

test('larger text shows the full error sentence for refused and offline saves (#4013)', async () => {
  await openAppearance({ large_text: false });
  sheet.answer('PUT /preferences', refusal('not_authorized', 403), 403);
  await sheet.click('#large-text-toggle');
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('common.errorNoPermission')]);
  assert.equal((await sheet.see('#large-text-toggle')).checked, false);

  sheet.answer('PUT /preferences', refusal(undefined, 500), 500);
  await sheet.click('#large-text-toggle');
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.preferenceSaveFailed')]);
  assert.equal((await sheet.see('#large-text-toggle')).checked, false);

  await sheet.page.evaluate(() => {
    const real = window.fetch;
    /** @type {any} */ (window).__restoreFetch = () => { window.fetch = real; };
    window.fetch = (input, init) => (String(input).includes('/preferences') && init?.method === 'PUT'
      ? Promise.reject(new TypeError('Failed to fetch'))
      : real(input, init));
  });
  try {
    await sheet.click('#large-text-toggle');
    assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('common.errorOfflineMutation')]);
    assert.equal((await sheet.see('#large-text-toggle')).checked, false);
  } finally {
    await sheet.page.evaluate(() => /** @type {any} */ (window).__restoreFetch());
  }
});

test('another display language redraws the sheet in it; one that does not load puts the choice back and says why', async () => {
  await openAppearance();
  assert.deepEqual((await sheet.see('#locale-select')).attrs['aria-describedby'], 'locale-error');
  const before = (await sheet.see('#locale-select')).value;
  await sheet.page.evaluate(() => {
    const real = window.fetch;
    /** @type {any} */ (window).__restoreFetch = () => { window.fetch = real; };
    window.fetch = (input, init) => (String(input).includes('/locales/') ? Promise.reject(new TypeError('RAW')) : real(input, init));
  });
  await sheet.choose('#locale-select', 'sv');
  await sheet.says('#locale-error', await sheet.t('common.errorOffline'));
  assert.equal((await sheet.see('#locale-error')).attrs.role, 'alert');
  const back = await sheet.see('#locale-select');
  assert.deepEqual([back.value, back.disabled], [before, false]);
  await sheet.page.evaluate(() => /** @type {any} */ (window).__restoreFetch());

  // The daily summary is written on the server and follows the language (#3798).
  sheet.answer('PUT /push/daily-summary', { data: { enabled: true, time: '07:00', locale: 'fr' } });
  sheet.takeWrites();
  await sheet.choose('#locale-select', 'fr');
  await sheet.until('the sheet speaks French', () => document.documentElement.lang === 'fr'
    && /** @type {HTMLSelectElement} */ (document.querySelector('#locale-select'))?.value === 'fr');
  await sheet.says('label[for="locale-select"]', await sheet.t('settings.localeLabel'));
  assert.equal(await kept('yuvomi-locale'), 'fr');
  assert.deepEqual(sheet.takeWrites().filter(({ path }) => path === '/push/daily-summary').map(({ body }) => body), [{ locale: 'fr' }]);
});

test('storage that refuses does not keep the sheet from standing', async () => {
  await sheet.page.evaluate(() => {
    const { getItem, setItem, removeItem } = Storage.prototype;
    /** @type {any} */ (window).__restoreStorage = () => { Object.assign(Storage.prototype, { getItem, setItem, removeItem }); };
    // Only what stays on the device refuses: the session's store belongs to the frame.
    /** @param {(...args: any[]) => any} real */
    const refuse = (real) => /** @this {Storage} */ function refused(/** @type {any[]} */ ...args) {
      if (this === localStorage) throw new DOMException('no', 'SecurityError');
      return real.apply(this, args);
    };
    Object.assign(Storage.prototype, { getItem: refuse(getItem), setItem: refuse(setItem), removeItem: refuse(removeItem) });
  });
  try {
    await openAppearance();
    assert.equal((await sheet.see('#theme-toggle [aria-checked="true"]')).text, await sheet.t('settings.themeSystem'));
    assert.equal(await sheet.see('#appearance-retry'), null);
  } finally {
    await sheet.page.evaluate(() => /** @type {any} */ (window).__restoreStorage());
  }
});

test('when the preferences do not load, the sheet says so and a retry draws it', async () => {
  sheet.answer('GET /preferences', refusal(undefined, 500), 500);
  await sheet.open(APPEARANCE, { role: 'admin' });
  const alert = await sheet.page.evaluate(() => document.querySelector('#appearance-retry')?.closest('.settings-card')?.querySelector('[role="alert"]')?.textContent?.trim());
  assert.equal(alert, await sheet.t('settings.loadError'));
  sheet.answer('GET /preferences', { data: PREFERENCES });
  await sheet.click('#appearance-retry');
  await sheet.until('the sheet stands', () => document.querySelector('#theme-toggle'));
  assert.equal(await sheet.see('#appearance-retry'), null);
});

// ------------------------------------------------------------------ short values, long hints

test('a select shows the short value, the line below names what is in force (R21 S9c, #2151, #2166)', async () => {
  await openAppearance({ language_auto: 'en' });
  const option = async (/** @type {string} */ id) => (await sheet.see(id)).option;
  const text = async (/** @type {string} */ id) => (await sheet.see(id)).text;
  assert.equal(await option('#data-language-select'), await sheet.t('settings.dataLanguageAuto'));
  assert.equal(await option('#timezone-select'), await sheet.t('settings.timezoneAuto'));
  assert.equal(await option('#region-select'), await nameOf('region', 'DE'));
  assert.equal(await text('#data-language-hint'), await withCurrent(await nameOf('language', 'en'), 'settings.dataLanguageHint'));
  assert.equal(await text('#timezone-hint'), await withCurrent(browserZone, 'settings.timezoneHint'));
  assert.equal(await text('#region-hint'), await sheet.t('settings.regionHint'), 'a name that fits is not said twice');

  await openAppearance({ language: 'en', timezone: 'Europe/Paris', timezone_effective: 'Europe/Paris' });
  assert.deepEqual([await option('#data-language-select'), await option('#timezone-select')], [await nameOf('language', 'en'), 'Paris']);
  assert.deepEqual([await text('#data-language-hint'), await text('#timezone-hint')], [await sheet.t('settings.dataLanguageHint'), await sheet.t('settings.timezoneHint')]);

  await openAppearance({ currency: 'AED', date_format: 'dmy_slash', time_format: '12h', region: 'ar-AE', language: 'pt-BR' });
  assert.equal(await option('#region-select'), await sheet.t('settings.regionShort.AE'));
  assert.equal(await text('#region-hint'), await withCurrent(await nameOf('region', 'AE'), 'settings.regionHint'));
  assert.equal(await option('#data-language-select'), await sheet.t('settings.languageShort.ptBR'));
  assert.equal(await text('#data-language-hint'), await withCurrent(await nameOf('language', 'pt-BR'), 'settings.dataLanguageHint'));
  assert.equal(await option('#currency-select'), 'AED', 'a code without a symbol stands alone');
  assert.equal(await text('#currency-hint'), await withCurrent(await nameOf('currency', 'AED'), 'settings.currencyHint'));

  await openAppearance({ currency: 'CAD', date_format: 'ymd', region: 'fr-CA', timezone: 'America/North_Dakota/New_Salem' });
  const canada = await nameOf('region', 'CA');
  assert.equal(await option('#region-select'), await sheet.t('settings.regionWithLanguage', { region: canada, language: 'FR' }));
  assert.equal(await text('#region-hint'), await withCurrent(await sheet.t('settings.regionWithLanguage', { region: canada, language: await nameOf('language', 'fr') }), 'settings.regionHint'));
  assert.equal(await option('#timezone-select'), 'New Salem');
  assert.equal(await text('#timezone-hint'), await withCurrent('America/North Dakota/New Salem', 'settings.timezoneHint'));

  await openAppearance({ currency: 'GBP', region: 'en-GB' });
  assert.equal(await option('#currency-select'), 'GBP £');
  for (const [field, hint] of [['region', 'region-hint'], ['currency', 'currency-hint'], ['timezone', 'timezone-hint'], ['data-language', 'data-language-hint']]) {
    assert.equal((await sheet.see(`#${field}-select`)).attrs['aria-describedby'], `${hint} ${field}-error`);
  }
});

test('currencies and zones fit into the closed select in every language, and no two read alike (#2166)', async () => {
  const locales = readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length));
  assert.ok(locales.length >= 20);
  /** @type {string[]} */
  const offenders = [];
  for (const locale of locales) {
    await sheet.page.evaluate(async (l, path) => { await (await import(path)).setLocale(l); }, locale, '/i18n.js');
    await openAppearance({ currency: 'AED', region: 'ar-AE' });
    // The zones follow the first picture (#2359).
    await sheet.until('every zone', () => document.querySelectorAll('#timezone-select optgroup > option').length > 300);
    const seen = await sheet.page.evaluate(() => {
      const texts = (/** @type {Element} */ el) => [...el.querySelectorAll(':scope > option')].map((o) => o.textContent ?? '');
      const zones = /** @type {Element} */ (document.querySelector('#timezone-select'));
      return {
        currencies: texts(/** @type {Element} */ (document.querySelector('#currency-select'))),
        zones: [...zones.querySelectorAll('optgroup')].map(texts),
      };
    });
    if (seen.currencies.length !== CURRENCY_CODES.length) offenders.push(`${locale}: ${seen.currencies.length} currencies`);
    if (seen.zones.flat().length < 300) offenders.push(`${locale}: ${seen.zones.flat().length} zones`);
    for (const label of [...seen.currencies, ...seen.zones.flat()]) {
      if (selectUnits(label) > selectBudget(label)) offenders.push(`${locale}: "${label}" is ${selectUnits(label)} long, room for ${selectBudget(label)}`);
    }
    for (const group of [seen.currencies, ...seen.zones]) {
      if (new Set(group).size !== group.length) offenders.push(`${locale}: two alike among ${group.filter((x, i) => group.indexOf(x) !== i)}`);
    }
  }
  assert.deepEqual([...new Set(offenders)], []);
});

test('every date format a region brings can be chosen by hand', async () => {
  await openAppearance();
  const offered = await sheet.page.$$eval('#date-format-select option', (options) => options.map((o) => /** @type {HTMLOptionElement} */ (o).value));
  for (const [code, preset] of Object.entries(REGION_PRESETS)) assert.ok(offered.includes(preset.date_format), `${code}: ${preset.date_format}`);
});

// ------------------------------------------------------------------ what applies to the household

test('a member reads currency and zone as values; only an admin gets the selects (C4)', async () => {
  const values = () => sheet.page.evaluate(() => [...document.querySelectorAll('.settings-group .settings-setting-row__value')].map((el) => {
    const row = el.closest('.settings-setting-row');
    return [row?.querySelector('.settings-setting-row__label')?.textContent?.trim(), el.textContent?.trim(), row?.querySelector('.settings-setting-row__description')?.textContent?.trim()];
  }));
  await openAppearance({ currency: 'CHF' }, 'member');
  assert.deepEqual(await values(), [
    [await sheet.t('settings.currencyLabel'), 'CHF', await nameOf('currency', 'CHF')],
    [await sheet.t('settings.timezoneTitle'), await sheet.t('settings.timezoneAuto'), await withCurrent(browserZone, 'settings.timezoneAdminOnly')],
  ]);
  for (const id of ['#currency-select', '#region-select', '#timezone-select', '#data-language-select']) assert.equal(await sheet.see(id), null, id);
  const page = await sheet.page.$eval('.settings-leaf', (el) => el.textContent ?? '');
  for (const key of ['settings.regionAdminOnly', 'settings.dataLanguageAdminOnly']) assert.ok(page.includes(await sheet.t(key)), key);
  assert.equal((await sheet.see('#date-format-select')).shown, true, 'the formats are open to everyone');

  await openAppearance({ timezone: 'America/New_York', timezone_effective: 'America/New_York' }, 'member');
  assert.deepEqual((await values())[1].slice(1), ['America/New York', await sheet.t('settings.timezoneAdminOnly')], 'a chosen zone is not called automatic');

  await openAppearance({ currency: 'CHF' });
  assert.deepEqual(await values(), []);
  assert.equal((await sheet.see('#currency-select')).option, 'CHF');
});

test('a browser in another zone is said to everyone; taking it over is up to an admin', async () => {
  const other = { timezone_effective: browserZone === 'Asia/Tokyo' ? 'Europe/Berlin' : 'Asia/Tokyo' };
  await openAppearance();
  assert.equal(await sheet.see('#timezone-card .zone-hint'), null);
  await openAppearance(other, 'member');
  assert.equal(await sheet.see('#timezone-card .zone-hint button'), null);
  assert.ok((await sheet.see('#timezone-card .zone-hint')).text.includes(browserZone));

  // "Leave it" elsewhere does not take the offer away here, and here is no way to wave it off.
  await openAppearance({ ...other, timezone_hint_dismissed: true });
  assert.equal(await sheet.page.$$eval('#timezone-card .zone-hint button', (all) => all.length), 1);
  sheet.answer('PUT /preferences', refusal(undefined, 500), 500);
  await sheet.click('#timezone-card .zone-hint button');
  await sheet.until('the row says why', () => document.querySelector('#timezone-error')?.checkVisibility());
  assert.ok(!(await sheet.see('#timezone-error')).text.includes('SERVER TEXT'));
  sheet.takeWrites();
  savesAs({ timezone: browserZone });
  await sheet.click('#timezone-card .zone-hint button');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.timezoneSaved')]);
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body.timezone), [browserZone]);
  assert.equal((await sheet.see('#timezone-select')).value, browserZone, 'the select follows');
  assert.equal((await sheet.see('#timezone-error')).shown, false);
});

test('a region sets currency and formats with it; the format card shows only for a mixture', async () => {
  await openAppearance();
  assert.equal((await sheet.see('#custom-formats')).shown, false);
  assert.equal((await sheet.see('#formats-household-hint')).shown, false);
  assert.equal((await sheet.see('#currency-select')).shown, true, 'the currency is no format: it stands outside (#934)');
  await sheet.record('date-format-changed');
  await sheet.record('time-format-changed');
  savesAs();
  await sheet.hold('/preferences');
  await sheet.choose('#region-select', 'en-US');
  assert.deepEqual([(await sheet.see('#region-select')).disabled, (await sheet.see('#currency-select')).disabled], [true, true], 'one write at a time');
  await sheet.release();
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.regionSaved')]);
  const us = REGION_PRESETS['en-US'];
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ currency: us.currency, date_format: us.date_format, time_format: us.time_format, region: 'en-US' }]);
  assert.deepEqual([(await sheet.see('#currency-select')).value, (await sheet.see('#date-format-select')).value, (await sheet.see('#time-format-select')).value],
    [us.currency, us.date_format, us.time_format]);
  assert.equal((await sheet.see('#currency-hint')).text, await withCurrent(await nameOf('currency', us.currency), 'settings.currencyHint'));
  assert.deepEqual([await sheet.heard('date-format-changed'), await sheet.heard('time-format-changed')], [[{ dateFormat: us.date_format }], [{ timeFormat: us.time_format }]]);
  assert.deepEqual([await kept('yuvomi-date-format'), await kept('yuvomi-time-format')], [us.date_format, us.time_format]);
  await sheet.until('both are free again', () => ['region', 'currency'].every((id) => !/** @type {HTMLSelectElement} */ (document.querySelector(`#${id}-select`)).disabled));

  // The long name follows the choice at once, before the server has answered.
  await sheet.hold('/preferences');
  await sheet.choose('#region-select', 'ar-AE');
  assert.equal((await sheet.see('#region-hint')).text, await withCurrent(await nameOf('region', 'AE'), 'settings.regionHint'));
  await sheet.release();
  await sheet.toast();

  sheet.takeWrites();
  await sheet.choose('#region-select', await sheet.page.$eval('#region-select', (el) => /** @type {HTMLSelectElement} */ (el).options[/** @type {HTMLSelectElement} */ (el).options.length - 1].value));
  assert.equal((await sheet.see('#custom-formats')).shown, true);
  assert.equal((await sheet.see('#formats-household-hint')).shown, true);
  assert.deepEqual(sheet.takeWrites(), [], 'a mixture is not a value of its own');
});

test('another currency does not move the household to another region, and opens the format card (#934)', async () => {
  await openAppearance();
  const custom = await sheet.t('settings.regionCustom');
  sheet.answer('PUT /preferences', refusal(undefined, 500), 500);
  await sheet.choose('#currency-select', 'CHF');
  await sheet.until('the row says why', () => document.querySelector('#currency-error')?.checkVisibility());
  assert.deepEqual([(await sheet.see('#currency-select')).value, (await sheet.see('#currency-hint')).text],
    ['EUR', await withCurrent(await nameOf('currency', 'EUR'), 'settings.currencyHint')], 'the value and its name go back');
  assert.ok(!(await sheet.see('#currency-error')).text.includes('SERVER TEXT'));
  sheet.takeWrites();

  savesAs();
  await sheet.choose('#currency-select', 'CHF'); // with German formats, which Switzerland shares
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.currencySaved')]);
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ currency: 'CHF' }]);
  assert.equal((await sheet.see('#region-select')).option, custom);
  assert.equal((await sheet.see('#custom-formats')).shown, true, 'the sheet shows what the select says');
  assert.equal((await sheet.see('#currency-hint')).text, await withCurrent(await nameOf('currency', 'CHF'), 'settings.currencyHint'));
});

test('while the formats are put together their card stays, also when a step meets a region', async () => {
  await openAppearance({ date_format: 'mdy', region: null });
  assert.equal((await sheet.see('#custom-formats')).shown, true);
  await sheet.record('date-format-changed');
  savesAs();
  await sheet.choose('#date-format-select', 'dmy'); // EUR/dmy/24h is Germany
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.dateFormatSavedToast')]);
  assert.notEqual((await sheet.see('#region-select')).option, await sheet.t('settings.regionCustom'), 'the case is real: a region fits');
  assert.equal((await sheet.see('#custom-formats')).shown, true);
  await sheet.choose('#time-format-select', '12h');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.timeFormatSavedToast')]);
  await sheet.choose('#time-format-select', '24h');
  await sheet.toast();
  assert.equal((await sheet.see('#custom-formats')).shown, true);
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ date_format: 'dmy' }, { time_format: '12h' }, { time_format: '24h' }]);
  assert.deepEqual([await kept('yuvomi-date-format'), await kept('yuvomi-time-format')], ['dmy', '24h']);
  assert.deepEqual(await sheet.heard('date-format-changed'), [{ dateFormat: 'dmy' }]);

  sheet.answer('PUT /preferences', refusal(undefined, 500), 500);
  for (const id of ['date-format', 'time-format']) {
    const field = await sheet.see(`#${id}-select`);
    assert.equal(field.attrs['aria-describedby'], `formats-household-hint ${id}-error`);
    await sheet.choose(`#${id}-select`, id === 'date-format' ? 'ymd' : '12h');
    await sheet.until('the row says why', (sel) => document.querySelector(sel)?.checkVisibility(), `#${id}-error`);
    assert.equal((await sheet.see(`#${id}-error`)).attrs.role, 'alert');
  }
  assert.equal((await sheet.see('#formats-household-hint')).text, await sheet.t('settings.formatsHouseholdHint'));
});

test('data language and zone save on choosing, and the line below follows what is in force', async () => {
  await openAppearance({ language_auto: 'en' });
  savesAs({ timezone: 'Europe/Paris', timezone_effective: 'Europe/Paris' });
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, language: 'en' } });
  await sheet.choose('#data-language-select', 'en');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.dataLanguageSaved')]);
  assert.equal((await sheet.see('#data-language-hint')).text, await sheet.t('settings.dataLanguageHint'));
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, language_auto: 'de' } });
  await sheet.choose('#data-language-select', '');
  await sheet.toast();
  assert.equal((await sheet.see('#data-language-hint')).text, await withCurrent(await nameOf('language', 'de'), 'settings.dataLanguageHint'));
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ language: 'en' }, { language: null }]);

  await sheet.record('timezone-changed');
  await sheet.choose('#timezone-select', 'Europe/Paris');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.timezoneSaved')]);
  assert.equal((await sheet.see('#timezone-hint')).text, await sheet.t('settings.timezoneHint'));
  savesAs({ timezone: null, timezone_effective: 'Asia/Tokyo' });
  await sheet.choose('#timezone-select', '');
  await sheet.toast();
  assert.equal((await sheet.see('#timezone-hint')).text, await withCurrent('Asia/Tokyo', 'settings.timezoneHint'));
  assert.equal((await sheet.see('#timezone-select')).option, await sheet.t('settings.timezoneAuto'));
  assert.deepEqual(await sheet.heard('timezone-changed'), [{ timezone: 'Europe/Paris' }, { timezone: null }]);
  assert.deepEqual(sheet.takeWrites().map(({ body }) => body), [{ timezone: 'Europe/Paris' }, { timezone: null }]);

  sheet.answer('PUT /preferences', refusal(undefined, 500), 500);
  await sheet.choose('#data-language-select', 'fr');
  await sheet.until('the row says why', () => document.querySelector('#data-language-error')?.checkVisibility());
  assert.equal((await sheet.see('#data-language-select')).value, '');
});

// ------------------------------------------------------------------ module colours

test('one folded row for each module that is on, with its two tones and one way back (#2406)', async () => {
  const rows = () => sheet.page.evaluate(() => [...document.querySelectorAll('#module-colors-group > .settings-setting-row')].map((row) => {
    const toggle = /** @type {HTMLElement} */ (row.querySelector('button[aria-expanded]'));
    const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    return { id: toggle.id.slice('module-color-'.length, -'-toggle'.length), open: toggle.getAttribute('aria-expanded'), shown: panel?.checkVisibility() };
  }));
  await openAppearance({ module_colors: { tasks: { light: '#B91C1C' } } });
  const all = await rows();
  assert.equal(all.length, 15, 'one per built-in module, the kitchen as one');
  assert.ok(all.every(({ open, shown }) => open === 'false' && shown === false));
  const dot = async (/** @type {string} */ side) => sheet.page.$eval(`#module-color-tasks-toggle [data-side="${side}"]`, (el) => /** @type {HTMLElement} */ (el).style.getPropertyValue('--swatch').toUpperCase());
  assert.equal(await dot('light'), '#B91C1C');
  assert.ok(await dot('dark') && await dot('dark') !== '#B91C1C', 'the dark tone keeps its own colour');
  await sheet.click('#module-color-tasks-toggle');
  assert.deepEqual((await rows()).filter(({ shown }) => shown).map(({ id, open }) => [id, open]), [['tasks', 'true']]);
  assert.deepEqual(await sheet.page.$$eval('#module-color-tasks-panel button', (buttons) => buttons.filter((b) => b.getAttribute('role') !== 'radio').length), 0, 'the standard colour is the way back, no second button');

  const ids = async () => (await rows()).map(({ id }) => id);
  await openAppearance({ disabled_modules: ['waste', 'meals', 'recipes'] });
  assert.ok(!(await ids()).includes('waste') && (await ids()).includes('kitchen') && (await ids()).includes('tasks'));
  await openAppearance({ disabled_modules: ['meals', 'recipes', 'shopping', 'pantry'] });
  assert.ok(!(await ids()).includes('kitchen'), 'the kitchen is off with its last module');
});

test('a module colour saves at once, one after the other, and warns where it is hard to read (#2406)', async () => {
  await openAppearance({ module_colors: { tasks: { light: '#B91C1C' } } });
  await sheet.click('#module-color-tasks-toggle');
  assert.equal((await sheet.see('#module-color-tasks-warn')).shown, false);
  savesAs({ module_colors: { tasks: { light: '#FFFF99', dark: '#111111' } } });
  await sheet.hold('/preferences');
  await sheet.fill('#module-color-tasks-light', '#FFFF99');
  assert.equal((await sheet.see('#module-color-tasks-warn')).text, await sheet.t('settings.moduleColorsLowContrastLight'), 'said before it is saved');
  await sheet.fill('#module-color-tasks-dark', '#111111');
  assert.equal(await sheet.heldCount(), 1, 'the second waits for the first');
  await sheet.release();
  const writes = await sheet.writes(2);
  assert.deepEqual(writes.map(({ body }) => body), [
    { module_colors: { tasks: { light: '#FFFF99', dark: null } } }, { module_colors: { tasks: { light: '#FFFF99', dark: '#111111' } } },
  ], 'the standard colour is no colour of one\'s own');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.moduleColorsSaved')]);
  assert.equal(await sheet.page.$eval('#module-color-tasks-toggle [data-side="light"]', (el) => /** @type {HTMLElement} */ (el).style.getPropertyValue('--swatch').toUpperCase()), '#FFFF99');

  // The first swatch of each side is the standard colour: chosen on both, nothing of one's own is left.
  await sheet.page.evaluate(() => document.querySelectorAll('#module-color-tasks-panel [role="radiogroup"]')
    .forEach((g) => /** @type {HTMLElement} */ (g.querySelector('[role="radio"]')).click()));
  assert.deepEqual((await sheet.writes(2)).at(-1)?.body, { module_colors: { tasks: null } });
  sheet.answer('PUT /preferences', refusal(undefined, 500), 500);
  await sheet.until('the reads settle', () => /** @type {any} */ (window).__toasts.length > 0);
  await sheet.takeToasts();
  await sheet.fill('#module-color-tasks-light', '#B91C1C');
  assert.deepEqual(await sheet.toast(), ['danger', await sheet.t('settings.preferenceSaveFailed')]);
});

// ------------------------------------------------------------------ this device

/** Opens the sheet "Dieses Gerät". @param {object} [preferences] @param {string} [role] */
async function openDevice(preferences = {}, role = 'admin') {
  sheet.answer('GET /preferences', { data: { ...PREFERENCES, timezone_effective: browserZone, ...preferences } });
  await sheet.open(DEVICE, { role });
}

test('what holds only for this device stands in its sheet, not under Darstellung (R19)', async () => {
  await openDevice();
  const ids = ['#wall-mode-toggle', '#night-hours-from', '#night-hours-until', '#screensaver-idle-select', '#screensaver-night-only-toggle', '#screensaver-clock-toggle', '#screensaver-cover-toggle'];
  for (const id of ids) assert.equal((await sheet.see(id))?.shown, true, id);
  assert.equal((await sheet.see('#wall-displays-link')).attrs.href, '/settings/admin/displays');
  await openAppearance();
  for (const id of ids) assert.equal(await sheet.see(id), null, id);
  await openDevice({}, 'member');
  assert.equal(await sheet.see('#wall-displays-link'), null, 'the wall displays are up to the admins');
});

test('without Immich one row says what the screensaver lacks; admins get the way there (R20)', async () => {
  for (const role of ['member', 'admin']) {
    await openDevice({ screensaver_enabled: false }, role);
    for (const id of ['#screensaver-idle-select', '#screensaver-night-only-toggle', '#screensaver-clock-toggle', '#screensaver-cover-toggle']) assert.equal(await sheet.see(id), null, id);
    assert.ok((await sheet.see('#screensaver-off-row')).text.includes(await sheet.t('settings.screensaverNeedsImmich')));
    assert.equal(Boolean(await sheet.see('#screensaver-connect')), role === 'admin');
    for (const id of ['#wall-mode-toggle', '#night-hours-from', '#night-hours-until']) assert.equal((await sheet.see(id))?.shown, true, `${id} holds for the wall too (#2234)`);
  }
  assert.equal((await sheet.see('#screensaver-connect')).attrs.href, '/settings/admin/integrations');
  await sheet.click('#screensaver-connect');
  assert.deepEqual((await sheet.navigated()).map(([path]) => path), ['/settings/admin/integrations'], 'within the app');
  await openDevice();
  assert.equal(await sheet.see('#screensaver-off-row'), null);
  // An unknown state offers the options: a photo frame must not lose them to a hiccup.
  sheet.answer('GET /preferences', refusal(undefined, 500), 500);
  await sheet.open(DEVICE, { role: 'admin' });
  assert.ok(await sheet.see('#screensaver-idle-select'));
});

test('wall mode and the screensaver keep their choice on this device and confirm it', async () => {
  await openDevice();
  await sheet.click('#wall-mode-toggle');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.wallModeOn', { page: await sheet.t('nav.dashboard') })]);
  const idle = await sheet.see('#screensaver-idle-select');
  assert.equal(idle.value, '300', 'five minutes unless chosen otherwise');
  assert.equal((await sheet.see('#screensaver-idle-select')).attrs['aria-describedby'], 'screensaver-idle-hint');
  await sheet.choose('#screensaver-idle-select', '60');
  const delay = (await sheet.see('#screensaver-idle-select')).option;
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.screensaverIdleSaved', { delay })]);
  assert.equal(await sheet.page.evaluate(() => document.documentElement.getAttribute('data-screensaver-idle')), '60', 'the running screensaver follows');
  await sheet.click('#screensaver-clock-toggle');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.screensaverDeviceSaved')]);
  await sheet.click('#screensaver-cover-toggle');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.screensaverDeviceSaved')]);
  await sheet.click('#screensaver-night-only-toggle');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.screensaverDeviceSaved')]);
  assert.deepEqual([await kept('yuvomi-screensaver-idle'), await kept('yuvomi-screensaver-clock'), await kept('yuvomi-screensaver-cover'), await kept('yuvomi-screensaver-night-only')], ['60', '0', '1', '1']);

  await openDevice();
  const checked = async () => Promise.all(['#wall-mode-toggle', '#screensaver-clock-toggle', '#screensaver-cover-toggle'].map(async (id) => (await sheet.see(id)).checked));
  assert.deepEqual([await checked(), (await sheet.see('#screensaver-idle-select')).value], [[true, false, true], '60'], 'the sheet opens on them');
  await sheet.click('#wall-mode-toggle');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.wallModeOff')]);
  assert.deepEqual(sheet.takeWrites(), []);
});

test('the night hours lock each other\'s hour, are kept and confirmed (#2234)', async () => {
  await openDevice();
  const locked = (/** @type {string} */ id) => sheet.page.$$eval(`${id} option`, (options) => options.filter((o) => /** @type {HTMLOptionElement} */ (o).disabled).map((o) => /** @type {HTMLOptionElement} */ (o).value));
  assert.deepEqual([(await sheet.see('#night-hours-from')).value, (await sheet.see('#night-hours-until')).value], ['22', '6']);
  assert.equal(await sheet.page.$$eval('#night-hours-from option', (all) => all.length), 24);
  assert.deepEqual([await locked('#night-hours-from'), await locked('#night-hours-until')], [['6'], ['22']], 'no empty window');
  await sheet.choose('#night-hours-from', '23');
  const [type, text] = await sheet.toast();
  assert.equal(type, 'success');
  assert.ok(text.includes('23:00') && text.includes('06:00'), text);
  assert.equal(await kept('yuvomi-night-hours'), '23-6');
  assert.deepEqual([await locked('#night-hours-from'), await locked('#night-hours-until')], [['6'], ['23']]);
  await openDevice();
  assert.equal((await sheet.see('#night-hours-from')).value, '23');
  await sheet.choose('#night-hours-from', '22');
  await sheet.toast();
  assert.equal(await kept('yuvomi-night-hours'), null, 'back to the default leaves no key');
});

// ------------------------------------------------------------------ installing the app

/** The browser offers to install. @param {'accepted' | 'dismissed' | 'throws'} outcome */
const offerInstall = (outcome) => sheet.page.evaluate((result) => {
  window.dispatchEvent(Object.assign(new Event('beforeinstallprompt'), {
    prompt: () => { if (result === 'throws') throw new Error('RAW'); },
    userChoice: Promise.resolve({ outcome: result, platform: 'web' }),
  }));
}, outcome);

test('installing: a button only where it leads somewhere, the line above says the rest (R20)', async () => {
  await openDevice();
  // Shown and locked would be a dead button: it is there to press, or not at all.
  const button = async () => { const b = await sheet.see('#pwa-install-btn'); return b.shown ? (b.disabled ? 'dead' : 'ready') : 'none'; };
  assert.equal((await sheet.see('#pwa-install-btn')).attrs['aria-describedby'], 'pwa-install-status pwa-install-error');
  assert.ok((await sheet.see('#pwa-install-status')).attrs['aria-live']);
  await sheet.says('#pwa-install-status', await sheet.t('settings.pwaInstallUnavailable'));
  assert.equal(await button(), 'none');

  await offerInstall('throws');
  await sheet.says('#pwa-install-status', await sheet.t('settings.pwaInstallReady'));
  assert.equal(await button(), 'ready');
  await sheet.click('#pwa-install-btn');
  await sheet.says('#pwa-install-error', await sheet.t('settings.pwaInstallUnavailableToast'));
  assert.equal((await sheet.see('#pwa-install-error')).attrs.role, 'alert');

  await offerInstall('accepted');
  await sheet.click('#pwa-install-btn');
  assert.deepEqual(await sheet.toast(), ['success', await sheet.t('settings.pwaInstallAcceptedToast')]);
  assert.equal((await sheet.see('#pwa-install-error')).shown, false, 'a new try clears the old error');
  assert.equal(await button(), 'none');
});

test('installing: on an iPad the button explains the way, installed there is none left', async () => {
  await sheet.page.evaluate(() => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
  });
  try {
    await openDevice();
    await sheet.says('#pwa-install-status', await sheet.t('settings.pwaInstallIosHint'));
    assert.equal((await sheet.see('#pwa-install-btn')).text, await sheet.t('settings.pwaInstallInstructionsButton'));
    await sheet.click('#pwa-install-btn');
    assert.deepEqual(await sheet.toast(), ['default', await sheet.t('settings.pwaInstallIosToast')]);
    await sheet.page.evaluate(() => {
      Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
      window.dispatchEvent(new Event('appinstalled'));
    });
    await sheet.says('#pwa-install-status', await sheet.t('settings.pwaInstallInstalled'));
    assert.equal((await sheet.see('#pwa-install-btn')).shown, false);
  } finally {
    await sheet.page.evaluate(() => {
      for (const key of ['platform', 'maxTouchPoints', 'standalone']) delete /** @type {any} */ (navigator)[key];
    });
  }
});

test('a device sheet that was left hears no more of the installation', async () => {
  await openDevice();
  await sheet.page.evaluate(() => { /** @type {any} */ (window).__left = document.querySelector('#pwa-install-status'); });
  await openAppearance();
  const before = await sheet.page.evaluate(() => /** @type {any} */ (window).__left.textContent);
  await offerInstall('accepted');
  assert.deepEqual(await sheet.page.evaluate(() => [/** @type {any} */ (window).__left.isConnected, /** @type {any} */ (window).__left.textContent]), [false, before]);
});
