/**
 * Module: yuvomi-datepicker, the logic as a program (phase 4, R3)
 * Purpose: what the grid and the time columns offer, without a browser: the month grid of
 *          components/datepicker/dates.ts (week start #2533, tab stop, bounds), its Intl labels
 *          west of UTC (#515), the time columns of time-columns.ts, and the element without
 *          the Popover API (#2107). Plus the conventions that are not code of the picker: the
 *          stylesheet (through eachRule), the locale namespace and the week_start readers.
 *          What the element does with pointer, keys and focus runs in the browser:
 *          test/test-datepicker-browser.js.
 * Run: npm run test:datepicker
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { register } from 'node:module';
import { appSources } from './app-sources.js';
import { eachRule } from './css-rules.js';
import { readFileSync } from './read-source.js';

register('./test-browser-loader.mjs', import.meta.url);

const { monthDays, weekdayLabels, monthLabel } = await import('../public/components/datepicker/dates.ts');
const { timeColumns, pickTime } = await import('../public/components/datepicker/time-columns.ts');

// ── Month grid and week start (#2533) ───────────────────────────────────
// Head and grid start on the household's week start, not fixed on Monday. November 2026
// begins on a Sunday, so each of the three starts puts another day in the first cell.
// 2024-01-07 was a Sunday: short(7 + getDay() index) is the short name of that day.
const short = (/** @type {number} */ utcDay) => new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'UTC' })
  .format(new Date(Date.UTC(2024, 0, utcDay)));
const WEEK_STARTS = {
  monday: { index: 1, first: '2026-10-26', labels: [1, 2, 3, 4, 5, 6, 0] },
  sunday: { index: 0, first: '2026-11-01', labels: [0, 1, 2, 3, 4, 5, 6] },
  saturday: { index: 6, first: '2026-10-31', labels: [6, 0, 1, 2, 3, 4, 5] },
};
for (const [name, want] of Object.entries(WEEK_STARTS)) {
  test(`week start ${name}: head and grid begin on the same day (#2533)`, () => {
    const days = monthDays({ year: 2026, month: 10, weekStart: want.index, selected: '2026-11-15', today: '' });
    assert.equal(days.length, 42);
    assert.equal(days[0].iso, want.first);
    const isos = days.map((day) => day.iso);
    assert.ok(isos.includes('2026-11-01') && isos.includes('2026-11-30'), 'the whole month stands in the grid');
    assert.deepEqual(weekdayLabels('en', want.index), want.labels.map((d) => short(7 + d)));
  });
}

test('the grid marks outside days, today and the selected day, which carries the tab stop', () => {
  const days = monthDays({ year: 2026, month: 2, weekStart: 1, selected: '2026-03-18', today: '2026-03-11' });
  const by = Object.fromEntries(days.map((day) => [day.iso, day]));
  assert.equal(by['2026-02-23'].outside, true);
  assert.equal(by['2026-03-01'].outside, false);
  assert.equal(by['2026-03-11'].today, true);
  assert.equal(by['2026-03-18'].selected, true);
  assert.deepEqual(days.filter((day) => day.tabStop).map((day) => day.iso), ['2026-03-18']);
  assert.equal(by['2026-03-18'].day, 18);
});

test('without a selected day in the month the first focusable day of the month takes the tab stop', () => {
  const free = monthDays({ year: 2026, month: 2, weekStart: 1, selected: '2026-05-01', today: '' });
  assert.deepEqual(free.filter((day) => day.tabStop).map((day) => day.iso), ['2026-03-01']);
  const bounded = monthDays({ year: 2026, month: 2, weekStart: 1, selected: '', today: '', min: '2026-03-05', max: '2026-03-20' });
  assert.deepEqual(bounded.filter((day) => day.tabStop).map((day) => day.iso), ['2026-03-05'], 'a day below min is not focusable');
  const by = Object.fromEntries(bounded.map((day) => [day.iso, day]));
  assert.equal(by['2026-03-04'].disabled, true);
  assert.equal(by['2026-03-05'].disabled, false);
  assert.equal(by['2026-03-20'].disabled, false);
  assert.equal(by['2026-03-21'].disabled, true);
});

// ── Labels west of UTC (#515) ───────────────────────────────────────────
// The labels build their dates with Date.UTC(); without timeZone 'UTC' in the formatter Intl
// slips back to the previous day/month west of UTC ("July" read "June").
test('month and weekday labels stay on their day west of UTC (#515)', () => {
  const saved = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  try {
    assert.equal(new Date(Date.UTC(2026, 6, 1)).getDate(), 30, 'the probe runs west of UTC');
    assert.equal(monthLabel('en', 2026, 6), 'July 2026');
    assert.equal(weekdayLabels('en', 0)[0], short(7));
  } finally {
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});

// ── Time columns ────────────────────────────────────────────────────────
test('timeColumns: 24h offers 0-23 and minutes in steps of 5, marks 18:07 with its 07', () => {
  const c = timeColumns('18:07');
  assert.deepEqual(c.parts, ['hour', 'minute']);
  assert.equal(c.values.hour.length, 24);
  assert.equal(c.values.hour[0], 0);
  assert.deepEqual(c.values.minute, [0, 5, 7, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  assert.deepEqual(c.selected, { hour: 18, minute: 7 });
  assert.deepEqual(timeColumns('').selected, { hour: null, minute: null });
  assert.deepEqual(timeColumns('', { step: 15 }).values.minute, [0, 15, 30, 45]);
});
test('timeColumns: 12h offers 12, 1-11 and AM/PM', () => {
  const c = timeColumns('18:30', { use12h: true });
  assert.deepEqual(c.parts, ['hour', 'minute', 'period']);
  assert.deepEqual(c.values.hour, [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(c.selected, { hour: 6, minute: 30, period: 1 });
  assert.deepEqual(timeColumns('00:05', { use12h: true }).selected, { hour: 12, minute: 5, period: 0 });
});
test('timeColumns: without a value the keyboard focus stands on the running hour', () => {
  assert.deepEqual(timeColumns('', { nowHour: 9 }).focus, { hour: 9, minute: 0 });
  assert.deepEqual(timeColumns('', { use12h: true, nowHour: 15 }).focus, { hour: 3, minute: 0, period: 1 });
  assert.deepEqual(timeColumns('18:07', { nowHour: 9 }).focus, { hour: 18, minute: 7 });
  assert.deepEqual(timeColumns('', { nowHour: 9 }).selected, { hour: null, minute: null });
});
test('pickTime: hour and minute set their part, without a value the running hour holds', () => {
  assert.equal(pickTime('', 'hour', 18, { nowHour: 9 }), '18:00');
  assert.equal(pickTime('18:00', 'minute', 45), '18:45');
  assert.equal(pickTime('', 'minute', 15, { nowHour: 9 }), '09:15');
  assert.equal(pickTime('18:07', 'hour', 7), '07:07');
});
test('pickTime: 12h keeps AM/PM on an hour change and switches it', () => {
  const o = { use12h: true };
  assert.equal(pickTime('18:00', 'hour', 7, o), '19:00');
  assert.equal(pickTime('06:30', 'period', 1, o), '18:30');
  assert.equal(pickTime('18:30', 'period', 0, o), '06:30');
  assert.equal(pickTime('13:00', 'hour', 12, o), '12:00');
  assert.equal(pickTime('00:10', 'hour', 12, o), '00:10');
});

// ── Without the Popover API (#2107) ─────────────────────────────────────
// Chrome < 114, Firefox < 125, Safari < 17: reset.css hides every `[popover]`, the calendar
// sheet is not available there. `_openPopover()` then neither builds a panel nor reports
// `aria-expanded="true"` - else a screen reader hears an open dialog nobody sees.
test('without the Popover API _openPopover() builds no panel and reports nothing as open (#2107)', async () => {
  /** @type {Record<string, PropertyDescriptor | undefined>} */
  const saved = {};
  for (const k of ['HTMLElement', 'customElements', 'document', 'window']) {
    saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
  }
  const fakeEl = () => {
    /** @type {Record<string, string>} */
    const attrs = {};
    return {
      style: {}, dataset: {}, children: [], attrs,
      /** @param {string} k @param {unknown} v */
      setAttribute(k, v) { attrs[k] = String(v); },
      /** @param {string} k */
      getAttribute(k) { return attrs[k] ?? null; },
      addEventListener() {}, appendChild(/** @type {unknown} */ c) { return c; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; }, contains() { return false; },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    };
  };
  // The fakes carry only what _openPopover() touches before it gives up; the cast says so.
  const asButton = (/** @type {ReturnType<typeof fakeEl>} */ el) => /** @type {HTMLButtonElement} */ (/** @type {unknown} */ (el));
  const asInput = (/** @type {ReturnType<typeof fakeEl>} */ el) => /** @type {HTMLInputElement} */ (/** @type {unknown} */ (el));
  Object.assign(globalThis, {
    HTMLElement: class {},
    customElements: { get: () => undefined, define() {} },
    document: Object.assign(fakeEl(), { body: fakeEl(), documentElement: fakeEl(), createElement: fakeEl, addEventListener() {}, removeEventListener() {} }),
    window: { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false }), innerWidth: 1024, innerHeight: 768 },
  });
  try {
    const { YuvomiDatepicker } = await import('../public/components/datepicker/index.ts');
    const picker = new YuvomiDatepicker();
    Object.assign(picker, {
      getAttribute: () => null, hasAttribute: () => false, closest: () => null, isConnected: true,
      _openCalendar() {}, _position() {}, _resolveLabel: () => 'Datum',
    });
    const trigger = fakeEl();
    picker._openPopover({
      kind: 'date', trigger: asButton(trigger), wrap: asButton(fakeEl()), input: asInput(fakeEl()), native: asInput(fakeEl()), iso: '',
    });
    assert.equal(picker._popover, null, 'without the Popover API no calendar sheet may be built');
    assert.equal(trigger.attrs['aria-expanded'] ?? null, null, 'aria-expanded reports a dialog nobody sees');
  } finally {
    for (const [k, d] of Object.entries(saved)) {
      if (d) Object.defineProperty(globalThis, k, d); else delete /** @type {any} */ (globalThis)[k];
    }
  }
});

// ── Whoever reads week_start fresh from the server hands it to i18n.js ──
test('whoever reads week_start fresh from the server passes it to i18n.js', () => {
  const root = new URL('../public/', import.meta.url);
  const files = appSources().filter((f) => f !== 'i18n.ts');
  const readers = [];
  const silent = [];
  for (const file of files) {
    const src = readFileSync(new URL(file, root), 'utf8');
    if (!/\.week_start\b/.test(src)) continue;
    readers.push(file);
    if (!/\bsetWeekStart\s*\(/.test(src)) silent.push(file);
  }
  assert.ok(readers.length >= 4, `only ${readers.length} readers found - the scan no longer reaches`);
  assert.deepEqual(silent, [], 'reads week_start without calling setWeekStart()');
});

// ── Stylesheet ──────────────────────────────────────────────────────────
const rules = [...eachRule(readFileSync(new URL('../public/styles/datepicker.css', import.meta.url), 'utf8'))];
/** Declarations of every rule whose selector list names `selector`. @param {string} selector */
const bodiesOf = (selector) => rules
  .filter((rule) => rule.selector.split(',').map((s) => s.trim()).includes(selector))
  .map((rule) => rule.body);

test('CSS: "type in" is the only way to the keyboard on a finger and has the target size', () => {
  assert.ok(bodiesOf('.ydp-textbtn--type').some((body) => /min-block-size:\s*var\(--target-base\)/.test(body)));
});
test('CSS: the columns snap and measure their rows themselves', () => {
  const list = bodiesOf('.ydp-time__list').join(';');
  assert.match(list, /position:\s*relative/);
  assert.match(list, /scroll-snap-type:\s*y proximity/);
  assert.match(bodiesOf('.ydp-time__opt').join(';'), /scroll-snap-align:\s*center/);
});
test('CSS speaks with the app\'s voice, not the module tone', () => {
  const all = rules.map((rule) => rule.body).join(';');
  assert.match(all, /var\(--color-accent\)/);
  assert.doesNotMatch(all, /--active-module-accent|--module-accent/);
});
test('CSS respects prefers-reduced-motion', () => {
  assert.ok(rules.some((rule) => rule.at.some((/** @type {string} */ at) => /prefers-reduced-motion:\s*reduce/.test(at))));
});
test('CSS has no hex colours (tokens only)', () => {
  assert.deepEqual(rules.flatMap((rule) => rule.body.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []), []);
});

// ── i18n: the datepicker namespace in every locale ──────────────────────
const localesDir = new URL('../public/locales/', import.meta.url);
const localeFiles = readdirSync(localesDir).filter((f) => f.endsWith('.json'));
const REQUIRED_KEYS = ['openCalendar', 'openTimePicker', 'previousMonth', 'nextMonth', 'today', 'clear', 'typeIn'];

test('every supported locale has the datepicker namespace, and nothing more', async () => {
  const { getSupportedLocales } = await import('../public/i18n.js');
  assert.deepEqual(localeFiles.map((f) => f.replace(/\.json$/, '')).sort(), [...getSupportedLocales()].sort());
  for (const file of localeFiles) {
    const json = JSON.parse(readFileSync(new URL(file, localesDir), 'utf8'));
    assert.ok(json.datepicker, `${file}: datepicker namespace missing`);
    for (const key of REQUIRED_KEYS) {
      assert.ok(typeof json.datepicker[key] === 'string' && json.datepicker[key].trim(), `${file}: datepicker.${key} missing or empty`);
    }
    assert.deepEqual(Object.keys(json.datepicker).filter((k) => !REQUIRED_KEYS.includes(k)), [], `${file}: unexpected keys`);
  }
});
