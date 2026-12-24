/**
 * English vocabulary table for deterministic offline quick-add parsing.
 */
import type { QuickAddLocaleVocab } from '../types.ts';

export const EN_QUICK_ADD: QuickAddLocaleVocab = {
  lang: 'en',
  relativeDays: {
    today: 0,
    tomorrow: 1,
    tmrw: 1,
    tmr: 1,
    yesterday: -1,
  },
  weekdays: {
    sunday: 0, sun: 0,
    monday: 1, mon: 1,
    tuesday: 2, tue: 2, tues: 2,
    wednesday: 3, wed: 3,
    thursday: 4, thu: 4, thur: 4, thurs: 4,
    friday: 5, fri: 5,
    saturday: 6, sat: 6,
  },
  // Ordinary words too ("sun cream"): a date only with a preposition, "next" or a dot.
  shortWeekdays: new Set(['sun', 'sat', 'wed']),
  months: {
    january: 1, jan: 1,
    february: 2, feb: 2,
    march: 3, mar: 3,
    april: 4, apr: 4,
    may: 5,
    june: 6, jun: 6,
    july: 7, jul: 7,
    august: 8, aug: 8,
    september: 9, sep: 9, sept: 9,
    october: 10, oct: 10,
    november: 11, nov: 11,
    december: 12, dec: 12,
  },
  datePrepositions: ['on', 'for', 'by'],
  timePrepositions: ['at'],
  weekdayModifiers: ['next', 'this'],
  recurrenceWords: ['every'],
  hourSuffixes: ["o'clock", 'oclock'],
  numberWords: {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
  },
  dayParts: {
    noon: '12:00',
    midday: '12:00',
    midnight: '00:00',
  },
  amMarkers: ['am', 'a.m.', 'a.m'],
  pmMarkers: ['pm', 'p.m.', 'p.m'],
  halfBeforeHour: false,
  numericDateOrder: 'mdy',
};
