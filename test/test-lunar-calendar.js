/**
 * Test: Chinese lunar calendar conversion (public/shared/lunar-calendar.ts, #2759)
 * Zweck: gregorianToLunar/lunarToGregorian gegen gut dokumentierte Referenzdaten
 *        (Chinesisches Neujahr, ein bekannter Schaltmonat), den Rueckfall ohne
 *        Schaltmonat, und die 1900-2100-Grenze.
 * Ausführen: node --test test/test-lunar-calendar.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gregorianToLunar,
  lunarToGregorian,
  lunarDateLabel,
  MIN_LUNAR_YEAR,
  MAX_LUNAR_YEAR,
} from '../public/shared/lunar-calendar.ts';

// Published Chinese New Year (正月初一) dates - a reliable, independently
// verifiable anchor for the whole conversion.
const CHINESE_NEW_YEAR = {
  1912: '1912-02-18',
  2020: '2020-01-25',
  2023: '2023-01-22',
  2024: '2024-02-10',
  2025: '2025-01-29',
  2033: '2033-01-31',
  2100: '2100-02-09',
};

test('gregorianToLunar identifies every reference Chinese New Year as month 1 day 1', () => {
  for (const date of Object.values(CHINESE_NEW_YEAR)) {
    assert.deepEqual(gregorianToLunar(date), { month: 1, day: 1, leap: false });
  }
});

test('lunarToGregorian reconstructs each reference Chinese New Year', () => {
  for (const [year, date] of Object.entries(CHINESE_NEW_YEAR)) {
    assert.equal(lunarToGregorian(Number(year), { month: 1, day: 1, leap: false }), date);
  }
});

test('gregorianToLunar/lunarToGregorian round-trip for an ordinary date', () => {
  const lunar = gregorianToLunar('1965-08-15');
  assert.deepEqual(lunar, { month: 7, day: 19, leap: false });
  assert.equal(lunarToGregorian(1965, lunar), '1965-08-15');
});

// 2023 has a documented leap second month (闰二月), running 2023-03-22 to
// 2023-04-19 inclusive (the day before the regular third month starts).
test('gregorianToLunar finds the 2023 leap second month (闰二月)', () => {
  assert.deepEqual(gregorianToLunar('2023-03-22'), { month: 2, day: 1, leap: true });
  assert.deepEqual(gregorianToLunar('2023-04-19'), { month: 2, day: 29, leap: true });
  assert.deepEqual(gregorianToLunar('2023-04-20'), { month: 3, day: 1, leap: false });
});

test('lunarToGregorian resolves a leap-month birthday in a year that has it', () => {
  assert.equal(lunarToGregorian(2023, { month: 2, day: 1, leap: true }), '2023-03-22');
  assert.equal(lunarToGregorian(2023, { month: 2, day: 15, leap: true }), '2023-04-05');
});

test('lunarToGregorian falls back to the preceding regular month when a year has no such leap month (#2759)', () => {
  // 2024 has no leap second month; a birthday of 闰二月十五 should land on the
  // regular 二月十五 instead, per the design settled in the issue thread.
  const fallback = lunarToGregorian(2024, { month: 2, day: 15, leap: true });
  const regular = lunarToGregorian(2024, { month: 2, day: 15, leap: false });
  assert.equal(fallback, regular);
  assert.equal(fallback, '2024-03-24');
});

test('lunarToGregorian falls back to the month\'s last day when it is shorter than 30 days that year', () => {
  // Lunar month 1 of 2024 (正月, regular) has only 29 days that year.
  const onlyTwentyNine = lunarToGregorian(2024, { month: 1, day: 30, leap: false });
  assert.equal(onlyTwentyNine, lunarToGregorian(2024, { month: 1, day: 29, leap: false }));
  assert.equal(onlyTwentyNine, '2024-03-09');
});

test('lunar calendar conversion rejects years outside 1900-2100 with a clear error', () => {
  assert.equal(MIN_LUNAR_YEAR, 1900);
  assert.equal(MAX_LUNAR_YEAR, 2100);
  assert.throws(() => gregorianToLunar('1899-12-31'), /1900-2100/);
  assert.throws(() => gregorianToLunar('2101-01-01'), /1900-2100/);
  assert.throws(() => lunarToGregorian(1899, { month: 1, day: 1, leap: false }), /1900-2100/);
  assert.throws(() => lunarToGregorian(2101, { month: 1, day: 1, leap: false }), /1900-2100/);
});

test('lunarToGregorian rejects an out-of-range lunar month or day', () => {
  assert.throws(() => lunarToGregorian(2024, { month: 0, day: 1, leap: false }));
  assert.throws(() => lunarToGregorian(2024, { month: 13, day: 1, leap: false }));
  assert.throws(() => lunarToGregorian(2024, { month: 1, day: 0, leap: false }));
  assert.throws(() => lunarToGregorian(2024, { month: 1, day: 31, leap: false }));
});

test('lunarDateLabel formats month/day (and leap) in the traditional style', () => {
  assert.equal(lunarDateLabel({ month: 7, day: 9, leap: false }), '农历七月初九');
  assert.equal(lunarDateLabel({ month: 1, day: 1, leap: false }), '农历正月初一');
  assert.equal(lunarDateLabel({ month: 12, day: 30, leap: false }), '农历腊月三十');
  assert.equal(lunarDateLabel({ month: 4, day: 15, leap: true }), '农历闰四月十五');
});
