/**
 * Deterministic offline quick-add parser for calendar events, tasks and shopping items.
 * Zero external dependencies; dates always go through household date keys (todayKey()).
 */
import { todayKey } from '../../shared/date.ts';
import { DE_QUICK_ADD } from './locales/de.ts';
import { EN_QUICK_ADD } from './locales/en.ts';
import type { QuickAddLocaleVocab, QuickDateTimeResult, QuickShoppingResult } from './types.ts';

const VOCABS: Readonly<Record<string, QuickAddLocaleVocab>> = {
  de: DE_QUICK_ADD,
  en: EN_QUICK_ADD,
};

interface Span {
  start: number;
  end: number;
}

const KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function baseLang(locale: string | null | undefined): string {
  return String(locale ?? '').trim().toLowerCase().split(/[-_]/)[0];
}

function quickAddVocab(locale: string | null | undefined): QuickAddLocaleVocab | null {
  return VOCABS[baseLang(locale)] ?? null;
}

export function isQuickAddSupported(locale: string | null | undefined): boolean {
  return quickAddVocab(locale) !== null;
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function altRe(words: readonly string[]): string {
  return [...words].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseKeyParts(key: string): [number, number, number] | null {
  const m = KEY_RE.exec(key);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function isValidCalendarDate(y: number, m: number, d: number): boolean {
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function formatKey(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
}

function addDaysToKey(key: string, days: number): string {
  const parts = parseKeyParts(key);
  if (!parts) return key;
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return formatKey(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function weekdayOfKey(key: string): number {
  const parts = parseKeyParts(key);
  if (!parts) return 0;
  return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])).getUTCDay();
}

function nextFutureWeekday(today: string, targetDow: number): string {
  let diff = (targetDow - weekdayOfKey(today) + 7) % 7;
  // Ambiguity default: weekday matching today resolves to next week's occurrence.
  if (diff === 0) diff = 7;
  return addDaysToKey(today, diff);
}

function resolveMonthDay(today: string, month: number, day: number, explicitYear?: number): string | null {
  if (explicitYear !== undefined) {
    return isValidCalendarDate(explicitYear, month, day) ? formatKey(explicitYear, month, day) : null;
  }
  const parts = parseKeyParts(today);
  if (!parts) return null;
  const year = parts[0];
  if (!isValidCalendarDate(year, month, day)) return null;
  const candidate = formatKey(year, month, day);
  if (candidate < today) {
    return isValidCalendarDate(year + 1, month, day) ? formatKey(year + 1, month, day) : null;
  }
  return candidate;
}

function overlaps(spans: readonly Span[], start: number, end: number): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

function isWordChar(ch: string | undefined): boolean {
  return Boolean(ch && /[\p{L}\p{N}_]/u.test(ch));
}

function hasWordBounds(text: string, start: number, end: number): boolean {
  return !isWordChar(text[start - 1]) && !isWordChar(text[end]);
}

/**
 * matchAll with a left word boundary: a match that starts inside a word ("Te-am Montag",
 * "Muse-um 16 Uhr") is tried again further right, so the optional preposition cannot
 * swallow the day or the hour behind it. No lookbehind: old browsers cannot parse it.
 */
function* wordMatches(text: string, re: RegExp): Generator<RegExpExecArray> {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (isWordChar(text[m.index - 1])) re.lastIndex = m.index + 1;
    else yield m;
  }
}

function hasRecurrenceBefore(text: string, start: number, vocab: QuickAddLocaleVocab): boolean {
  const before = text.slice(0, start).trimEnd().toLocaleLowerCase();
  if (!before) return false;
  const tokens = before.split(/\s+/);
  const last = tokens[tokens.length - 1];
  const prev = tokens[tokens.length - 2];
  return vocab.recurrenceWords.includes(last) || (prev !== undefined && vocab.recurrenceWords.includes(prev));
}

function stripSpans(text: string, spans: readonly Span[]): string {
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let out = '';
  let cursor = 0;
  for (const s of sorted) {
    out += text.slice(cursor, s.start);
    if (cursor < s.start && s.end < text.length) out += ' ';
    cursor = s.end;
  }
  out += text.slice(cursor);
  return out
    .replace(/\s+/g, ' ')
    .replace(/^[\s,;\-\u2013\u2014]+|[\s,;\-\u2013\u2014]+$/g, '')
    .trim();
}

function expandPrepBefore(text: string, start: number, preps: readonly string[]): number {
  if (!preps.length) return start;
  const prefix = text.slice(0, start);
  const re = new RegExp(`(^|\\s)(?:${altRe(preps)})\\s+$`, 'iu');
  const m = re.exec(prefix);
  return m ? start - (m[0].length - m[1].length) : start;
}

/** `from`: the earliest hour the word can mean ("abends" is not one o'clock). */
interface NamedHalf { half: 'am' | 'pm' | 'rather-pm'; from?: number }

/**
 * How the hour is written: 'zero' ("07:30") is always the clock, 'clock' ("7:30",
 * "7 Uhr") unless a time of day is named, 'bare' ("um 7") leaves the afternoon guess.
 */
type Written = 'zero' | 'clock' | 'bare';

const written = (raw: string, clock: boolean): Written => (/^0\d/.test(raw) ? 'zero' : clock ? 'clock' : 'bare');

function resolveHour(
  rawHour: string | number,
  marker: string | null,
  how: Written,
  named: NamedHalf | null,
  vocab: QuickAddLocaleVocab,
): number | null {
  const hour = typeof rawHour === 'number' ? rawHour : Number(rawHour);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  const m = marker ? marker.toLocaleLowerCase() : '';
  const isAm = m ? vocab.amMarkers.includes(m) : false;
  const isPm = m ? vocab.pmMarkers.includes(m) : false;

  if (isAm) {
    if (hour > 12) return null;
    return hour === 12 ? 0 : hour;
  }
  if (isPm) {
    if (hour > 12) return null;
    return hour === 12 ? 12 : hour + 12;
  }
  if (how === 'zero') return hour;
  const half = named?.half;
  if (half === 'pm' && hour >= (named?.from ?? 1) && hour <= 11) return hour + 12;
  // Ambiguity default: bare hour 1..7 without am/pm or leading zero -> afternoon (13:00..19:00).
  if ((how === 'bare' || half === 'rather-pm') && half !== 'am' && hour >= 1 && hour <= 7) {
    return hour + 12;
  }
  return hour;
}

interface WeekdayHit {
  span: Span;
  dow: number;
  /** "Montag morgen": the word after the weekday means its morning, not tomorrow. */
  morning: boolean;
  /** "jeden Montag": no single date. */
  recurring: boolean;
}

function weekdayHits(text: string, vocab: QuickAddLocaleVocab): WeekdayHit[] {
  const dayAlt = altRe(Object.keys(vocab.weekdays));
  const modPart = vocab.weekdayModifiers.length ? `(?:(?:${altRe(vocab.weekdayModifiers)})\\s+)?` : '';
  const prepPart = vocab.datePrepositions.length ? `(?:(?:${altRe(vocab.datePrepositions)})\\s+)?` : '';
  const dayRe = new RegExp(`(${prepPart}${modPart})(${dayAlt})(\\.)?`, 'giu');
  const morningRe = vocab.weekdayMornings.length ? new RegExp(`^\\s+(?:${altRe(vocab.weekdayMornings)})(?![\\p{L}\\p{N}_])`, 'iu') : null;
  const hits: WeekdayHit[] = [];
  for (const m of wordMatches(text, dayRe)) {
    const word = m[2].toLocaleLowerCase();
    const start = m.index!;
    const end = start + m[0].length;
    if (!hasWordBounds(text, start, end)) continue;
    const short = vocab.shortWeekdays.has(word);
    const named = m[1].trim() !== '';
    const recurring = hasRecurrenceBefore(text, start, vocab);
    // "so" and "do" are words of their own, and the dot of a full name ends a sentence.
    const readable = short ? named || recurring || !vocab.ambiguousWeekdays.has(word) : !m[3];
    const morning = readable ? morningRe?.exec(text.slice(end))?.[0] ?? '' : '';
    if (short && !m[3] && !named && !morning) continue;
    hits.push({ span: { start, end: end + morning.length }, dow: vocab.weekdays[word], morning: morning !== '', recurring });
  }
  return hits;
}

const lastWord = (text: string) => /(\p{L}+)[\s,]*$/u.exec(text)?.[1] ?? '';
const firstWord = (text: string) => /^[\s,]+(\p{L}+)/u.exec(text)?.[1] ?? '';

/**
 * The half of the day named for this hour. The word has to belong to the hour
 * ("abends um 7", "7 Uhr am Abend") or to the day ("heute Abend Kino 7 Uhr"):
 * an evening elsewhere in the text says nothing about "Flug 6:15, Hotel am Abend".
 */
function dayHalf(text: string, vocab: QuickAddLocaleVocab, hour: Span, date: { span: Span; morning?: boolean } | null): NamedHalf | null {
  const named = (word: string): NamedHalf | null => {
    const key = word.toLocaleLowerCase();
    if (vocab.amWords.includes(key)) return { half: 'am' };
    return Object.hasOwn(vocab.pmWords, key) ? { half: 'pm', from: vocab.pmWords[key] } : null;
  };
  const before = lastWord(text.slice(0, hour.start)).toLocaleLowerCase();
  const after = /^\s+am\s+(\p{L}+)/iu.exec(text.slice(hour.end))?.[1] ?? '';
  const atHour = named(before) ?? named(after);
  if (atHour) return atHour;
  if (date?.morning) return { half: 'am' };
  const atDay = date && named(firstWord(text.slice(date.span.end)));
  if (atDay) return atDay;

  const words = text.toLocaleLowerCase().match(/\p{L}+/gu) ?? [];
  const pmEnding = (word: string) => Object.keys(vocab.pmWords).find((part) => word.endsWith(part));
  for (const word of words) {
    const part = pmEnding(word);
    // "Montagabend"
    if (part && Object.hasOwn(vocab.weekdays, word.slice(0, -part.length))) return { half: 'pm', from: vocab.pmWords[part] };
  }
  // "Elternabend 7 Uhr", "Abendessen 7 Uhr": no time of day, but it speaks for the afternoon guess.
  const eveningTitle = pmEnding(before) !== undefined && !Object.hasOwn(vocab.weekdays, before.replace(/s$/, ''));
  return eveningTitle || words.some((word) => vocab.eveningMeals.includes(word)) ? { half: 'rather-pm' } : null;
}

function matchDate(
  text: string,
  vocab: QuickAddLocaleVocab,
  today: string,
  dayFirst: boolean,
): { date: string; span: Span; morning?: boolean } | null {
  // 1. ISO date YYYY-MM-DD
  const isoRe = /(\d{4})-(\d{2})-(\d{2})/g;
  for (const m of text.matchAll(isoRe)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (!hasWordBounds(text, start, end)) continue;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (isValidCalendarDate(y, mo, d)) {
      return {
        date: formatKey(y, mo, d),
        span: { start: expandPrepBefore(text, start, vocab.datePrepositions), end },
      };
    }
  }

  // 2. Month name dates: "15. Mai [2027]" / "15 May [2027]" / "May 15[, 2027]"
  const monthsAlt = altRe(Object.keys(vocab.months));
  const dayMonthRe = new RegExp(`(\\d{1,2})\\.?\\s+(${monthsAlt})(?:\\s+(\\d{4}))?`, 'giu');
  for (const m of text.matchAll(dayMonthRe)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (!hasWordBounds(text, start, end)) continue;
    const day = Number(m[1]);
    const month = vocab.months[m[2].toLocaleLowerCase()];
    const year = m[3] ? Number(m[3]) : undefined;
    const date = resolveMonthDay(today, month, day, year);
    if (date) {
      return { date, span: { start: expandPrepBefore(text, start, vocab.datePrepositions), end } };
    }
  }
  const monthDayRe = new RegExp(`(${monthsAlt})\\s+(\\d{1,2})(?:,?\\s+(\\d{4}))?`, 'giu');
  for (const m of text.matchAll(monthDayRe)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (!hasWordBounds(text, start, end)) continue;
    const month = vocab.months[m[1].toLocaleLowerCase()];
    const day = Number(m[2]);
    const year = m[3] ? Number(m[3]) : undefined;
    const date = resolveMonthDay(today, month, day, year);
    if (date) {
      return { date, span: { start: expandPrepBefore(text, start, vocab.datePrepositions), end } };
    }
  }

  // 3. Numeric dates: DMY ("15.05." / "15.05.2027") or MDY ("5/15" / "05/15/2027")
  const numRe = vocab.numericDateOrder === 'dmy'
    ? /(\d{1,2})\.(\d{1,2})\.(?:(\d{4}))?/g
    : /(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?/g;
  for (const m of text.matchAll(numRe)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (isWordChar(text[start - 1]) || isWordChar(text[end])) continue;
    const a = Number(m[1]);
    const b = Number(m[2]);
    // Dotted dates are day-first; slash dates follow the household's date format.
    const isDayFirst = vocab.numericDateOrder === 'dmy' || dayFirst;
    const day = isDayFirst ? a : b;
    const month = isDayFirst ? b : a;
    const year = m[3] ? Number(m[3]) : undefined;
    const date = resolveMonthDay(today, month, day, year);
    if (date) {
      return { date, span: { start: expandPrepBefore(text, start, vocab.datePrepositions), end } };
    }
  }

  // 4. Relative day words (today, tomorrow, ...)
  const weekdays = weekdayHits(text, vocab);
  const relAlt = altRe(Object.keys(vocab.relativeDays));
  const relRe = new RegExp(`(${relAlt})`, 'giu');
  for (const m of text.matchAll(relRe)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (!hasWordBounds(text, start, end)) continue;
    const word = m[1].toLocaleLowerCase();
    if (weekdays.some((hit) => hit.morning && start < hit.span.end && end > hit.span.start)) continue;
    const offset = vocab.relativeDays[word];
    return {
      date: addDaysToKey(today, offset),
      span: { start: expandPrepBefore(text, start, vocab.datePrepositions), end },
    };
  }

  // 5. Weekdays (with optional modifier/preposition, guarded against recurrence cues)
  const day = weekdays.find((hit) => !hit.recurring);
  return day ? { date: nextFutureWeekday(today, day.dow), span: day.span, morning: day.morning } : null;
}

function matchTime(
  text: string,
  vocab: QuickAddLocaleVocab,
  used: readonly Span[],
  halfAt: (hour: Span) => NamedHalf | null,
): { time: string; span: Span } | null {
  const prepAlt = altRe(vocab.timePrepositions);
  const markerWords = [...vocab.amMarkers, ...vocab.pmMarkers];
  const markerAlt = altRe(markerWords);
  const suffixAlt = altRe(vocab.hourSuffixes);
  const numWordAlt = altRe(Object.keys(vocab.numberWords));

  // 1. German-style "halb vier" / "halb 4" -> 15:30
  if (vocab.halfBeforeHour && vocab.halfWord) {
    const halfRe = new RegExp(
      `(?:(${prepAlt})\\s+)?${escapeRe(vocab.halfWord)}\\s+(\\d{1,2}|${numWordAlt})(?:\\s+(${markerAlt}))?`,
      'giu',
    );
    for (const m of wordMatches(text, halfRe)) {
      const start = m.index!;
      const end = start + m[0].length;
      if (!hasWordBounds(text, start, end) || overlaps(used, start, end)) continue;
      const raw = m[2].toLocaleLowerCase();
      const isDigits = /^\d+$/.test(raw);
      const rawVal = isDigits ? Number(raw) : vocab.numberWords[raw];
      const hour = resolveHour(rawVal, m[3] ?? null, written(raw, false), halfAt({ start, end }), vocab);
      if (hour === null) continue;
      const prevHour = (hour + 23) % 24;
      return { time: `${pad2(prevHour)}:30`, span: { start, end } };
    }
  }

  // 2. Colon time: "16:00", "9:30", "3:15 pm", "14:30 Uhr", "04:00"
  const colonRe = new RegExp(
    `(?:(${prepAlt})\\s+)?(\\d{1,2}):(\\d{2})(?:\\s*(?:(${suffixAlt})(?:\\s+(${markerAlt}))?|(${markerAlt})))?`,
    'giu',
  );
  for (const m of wordMatches(text, colonRe)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (!hasWordBounds(text, start, end) || overlaps(used, start, end)) continue;
    const hourStr = m[2];
    const minute = Number(m[3]);
    if (minute < 0 || minute > 59) continue;
    const marker = m[5] ?? m[6] ?? null;
    const hour = resolveHour(hourStr, marker, written(hourStr, vocab.clock24), halfAt({ start, end }), vocab);
    if (hour === null) continue;
    return { time: `${pad2(hour)}:${pad2(minute)}`, span: { start, end } };
  }

  // 3. Hour + explicit suffix or marker: "15 Uhr", "4 Uhr morgens", "3pm", "8 pm", "four pm"
  const markedRe = new RegExp(
    `(?:(${prepAlt})\\s+)?(\\d{1,2}|${numWordAlt})\\s*(?:(${suffixAlt})(?:\\s+(${markerAlt}))?|(${markerAlt}))`,
    'giu',
  );
  for (const m of wordMatches(text, markedRe)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (!hasWordBounds(text, start, end) || overlaps(used, start, end)) continue;
    const raw = m[2].toLocaleLowerCase();
    const isDigits = /^\d+$/.test(raw);
    const val = isDigits ? Number(raw) : vocab.numberWords[raw];
    const marker = m[4] ?? m[5] ?? null;
    const hour = resolveHour(val, marker, written(raw, vocab.clock24), halfAt({ start, end }), vocab);
    if (hour === null) continue;
    return { time: `${pad2(hour)}:00`, span: { start, end } };
  }

  // 4. Bare hour with required preposition: "at four", "at 4", "um vier", "um 16"
  if (vocab.timePrepositions.length) {
    const prepRe = new RegExp(`(${prepAlt})\\s+(\\d{1,2}|${numWordAlt})`, 'giu');
    for (const m of text.matchAll(prepRe)) {
      const start = m.index!;
      const end = start + m[0].length;
      if (!hasWordBounds(text, start, end) || overlaps(used, start, end)) continue;
      const raw = m[2].toLocaleLowerCase();
      const isDigits = /^\d+$/.test(raw);
      const val = isDigits ? Number(raw) : vocab.numberWords[raw];
      const hour = resolveHour(val, null, written(raw, false), halfAt({ start, end }), vocab);
      if (hour === null) continue;
      return { time: `${pad2(hour)}:00`, span: { start, end } };
    }
  }

  // 5. Day-part keywords: "noon", "midnight", "mittag", "mitternacht"
  const partAlt = altRe(Object.keys(vocab.dayParts));
  const partRe = new RegExp(`(?:(${prepAlt})\\s+)?(${partAlt})`, 'giu');
  for (const m of wordMatches(text, partRe)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (!hasWordBounds(text, start, end) || overlaps(used, start, end)) continue;
    return { time: vocab.dayParts[m[2].toLocaleLowerCase()], span: { start, end } };
  }

  return null;
}

/**
 * Parse a free-text calendar event or task entry into { title, date, time }.
 * Dates and times are resolved deterministically against `today` (household zone).
 */
export function parseQuickDateTime(
  raw: string | null | undefined,
  { locale = 'de', today = todayKey(), dayFirst = false }: { locale?: string; today?: string; dayFirst?: boolean } = {},
): QuickDateTimeResult {
  const input = String(raw ?? '').trim();
  const vocab = quickAddVocab(locale);
  if (!vocab || !input) {
    return { supported: vocab !== null, title: input, date: null, time: null, changed: false };
  }

  const spans: Span[] = [];
  const dateHit = matchDate(input, vocab, today, dayFirst);
  if (dateHit) spans.push(dateHit.span);
  const timeHit = matchTime(input, vocab, spans, (hour) => dayHalf(input, vocab, hour, dateHit));
  if (timeHit) spans.push(timeHit.span);

  if (!dateHit && !timeHit) {
    return { supported: true, title: input, date: null, time: null, changed: false };
  }

  return {
    supported: true,
    title: stripSpans(input, spans),
    date: dateHit?.date ?? null,
    time: timeHit?.time ?? null,
    changed: true,
  };
}

/**
 * Parse a free-text shopping entry into { name, quantity } using the caller's
 * existing pantry unit vocabulary (`pantryUnitWords(PANTRY_UNITS)`).
 */
export function parseQuickShopping(
  raw: string | null | undefined,
  { unitWords = new Map<string, string>() }: { unitWords?: ReadonlyMap<string, string> } = {},
): QuickShoppingResult {
  const input = String(raw ?? '').trim();
  const unchanged: QuickShoppingResult = { name: input, quantity: null, changed: false };
  if (!input) return unchanged;

  const isUnit = (word: string): boolean => {
    const key = word.toLocaleLowerCase().replace(/\.$/, '');
    return Boolean(key && unitWords.has(key));
  };

  // The patterns below only let digits and one separator through, so any digit
  // but 0 means more than nothing. The separator itself is never read here.
  const isPositive = (amount: string): boolean => /[1-9]/.test(amount);

  // 1. Leading "<number>[ ]<known-unit> <item>"
  const leadUnit = input.match(/^(\d+(?:[.,]\d+)?)\s*([\p{L}]+\.?)\s+(.+)$/u);
  if (leadUnit && isUnit(leadUnit[2])) {
    const name = leadUnit[3].trim();
    if (name && isPositive(leadUnit[1])) {
      return { name, quantity: `${leadUnit[1]} ${leadUnit[2]}`, changed: true };
    }
  }

  // 2. Leading "<number>[ ]x <item>" (multiplier shorthand)
  const leadTimes = input.match(/^(\d+(?:[.,]\d+)?)\s*[x×]\s+(.+)$/iu);
  if (leadTimes) {
    const name = leadTimes[2].trim();
    if (name && isPositive(leadTimes[1])) {
      return { name, quantity: leadTimes[1], changed: true };
    }
  }

  // 3. Leading bare positive number + whitespace + item starting with a letter
  const leadCount = input.match(/^(\d+(?:[.,]\d+)?)\s+([\p{L}].*)$/u);
  if (leadCount) {
    const name = leadCount[2].trim();
    // Do not treat a lone unit ("2 kg") as an item named "kg".
    if (name && !isUnit(name) && isPositive(leadCount[1])) {
      return { name, quantity: leadCount[1], changed: true };
    }
  }

  // 4. Trailing "<item> <number>[ ]<known-unit>" (requires known unit to avoid "iPhone 15")
  const trailUnit = input.match(/^(.+?)\s+(\d+(?:[.,]\d+)?)\s*([\p{L}]+\.?)$/u);
  if (trailUnit && isUnit(trailUnit[3])) {
    const name = trailUnit[1].trim();
    if (name && isPositive(trailUnit[2])) {
      return { name, quantity: `${trailUnit[2]} ${trailUnit[3]}`, changed: true };
    }
  }

  return unchanged;
}
