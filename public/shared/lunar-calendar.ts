/**
 * Chinese lunar calendar (农历) conversion for optional lunar birthdays (#2759).
 *
 * Uses the platform's own `Intl` Chinese calendar (`zh-u-ca-chinese`) instead of a new
 * dependency, per docs/SCOPE.md section 3 (the #642 case). `Intl` only formats a Gregorian
 * `Date` into its lunar representation; it has no reverse direction. `lunarToGregorian`
 * below supplies that by scanning the Gregorian days of the requested year for the one
 * whose lunar month/day/leap-flag matches, which is cheap enough for a once-per-birthday,
 * once-per-year computation.
 *
 * Reliable range: 1900-2100 (CLDR's computed Chinese calendar data; the reporter in #2759
 * confirmed this comfortably covers real birthdays). Outside it we throw rather than return
 * a silently wrong date - a wrong lunar birthday is a wrong reminder for a real family.
 */

const MIN_LUNAR_YEAR = 1900;
const MAX_LUNAR_YEAR = 2100;

export interface LunarDate {
  /** 1-12 */
  month: number;
  /** 1-30 */
  day: number;
  /** True for a leap month (闰月). */
  leap: boolean;
}

const lunarFormatter = new Intl.DateTimeFormat('en-u-ca-chinese', {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

function assertInRange(year: number): void {
  if (!Number.isInteger(year) || year < MIN_LUNAR_YEAR || year > MAX_LUNAR_YEAR) {
    throw new RangeError(`Lunar calendar conversion is only reliable for years ${MIN_LUNAR_YEAR}-${MAX_LUNAR_YEAR} (got ${year}).`);
  }
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** `YYYY-MM-DD` (UTC) for a day offset from a Gregorian year's January 1st. */
function dateKeyAt(year: number, dayOfYear: number): { date: Date; key: string } {
  const date = new Date(Date.UTC(year, 0, 1) + dayOfYear * 86400000);
  const key = `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
  return { date, key };
}

/**
 * The lunar month/day/leap-flag of a Gregorian date, via `Intl`'s formatToParts.
 * `month` parts look like `"3"` for a regular month or `"3bis"` for its leap month.
 */
export function gregorianToLunar(gregorianDateKey: string): LunarDate {
  const date = new Date(`${gregorianDateKey}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) throw new RangeError(`Invalid Gregorian date: ${gregorianDateKey}`);
  assertInRange(date.getUTCFullYear());
  const parts = lunarFormatter.formatToParts(date);
  const monthPart = parts.find((p) => p.type === 'month')?.value ?? '';
  const dayPart = parts.find((p) => p.type === 'day')?.value ?? '';
  const leap = monthPart.endsWith('bis');
  const month = Number.parseInt(monthPart, 10);
  const day = Number.parseInt(dayPart, 10);
  return { month, day, leap };
}

/**
 * The Gregorian date (`YYYY-MM-DD`) of a lunar month/day within Gregorian calendar year
 * `gregorianYear` - "this year's occurrence" of a recurring lunar birthday.
 *
 * Leap-month fallback (settled in #2759): if `lunar.leap` is true but `gregorianYear` has no
 * such leap month, the preceding regular month of the same number is used instead (e.g. born
 * 闰四月十五 → 四月十五 in a year without 闰四月). If the target day does not exist in that
 * year's occurrence of the month (some lunar months have 29 days, not 30), falls back to the
 * month's last day.
 */
/** `${year}-${month}${leap ? 'bis' : ''}` → lunar day → Gregorian `YYYY-MM-DD`, filled lazily per Gregorian year. */
const monthDayCache = new Map<string, Map<number, string>>();

export function lunarToGregorian(gregorianYear: number, lunar: LunarDate): string {
  assertInRange(gregorianYear);
  const { month, day, leap } = lunar;
  if (!Number.isInteger(month) || month < 1 || month > 12) throw new RangeError(`Invalid lunar month: ${month}`);
  if (!Number.isInteger(day) || day < 1 || day > 30) throw new RangeError(`Invalid lunar day: ${day}`);

  const daysInGregorianYear = (Date.UTC(gregorianYear + 1, 0, 1) - Date.UTC(gregorianYear, 0, 1)) / 86400000;
  /** All Gregorian dates in `gregorianYear` whose lunar month matches, keyed by lunar day. */
  const matchesForLeap = (wantLeap: boolean): Map<number, string> => {
    const cacheKey = `${gregorianYear}-${month}${wantLeap ? 'bis' : ''}`;
    const cached = monthDayCache.get(cacheKey);
    if (cached) return cached;
    const byDay = new Map<number, string>();
    for (let offset = 0; offset < daysInGregorianYear; offset++) {
      const { key } = dateKeyAt(gregorianYear, offset);
      const parts = gregorianToLunar(key);
      if (parts.month === month && parts.leap === wantLeap) byDay.set(parts.day, key);
    }
    monthDayCache.set(cacheKey, byDay);
    return byDay;
  };

  let byDay = matchesForLeap(leap);
  if (leap && byDay.size === 0) byDay = matchesForLeap(false); // no such leap month this year (#2759)
  if (byDay.size === 0) {
    throw new RangeError(`Lunar month ${month}${leap ? ' (leap)' : ''} does not occur in ${gregorianYear}.`);
  }

  if (byDay.has(day)) return byDay.get(day)!;
  // The month has fewer days than requested this occurrence: use its last day.
  const lastDay = Math.max(...byDay.keys());
  return byDay.get(lastDay)!;
}

/** `农历MM月DD日`-style label for display, e.g. lunar month 7 day 9 → "农历七月初九". */
const LUNAR_MONTH_NAMES = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '腊'];
const LUNAR_DAY_NAMES = [
  '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
];

/** The label shown next to or instead of a lunar birthday's Gregorian date. */
export function lunarDateLabel(lunar: LunarDate): string {
  const month = LUNAR_MONTH_NAMES[lunar.month - 1] ?? String(lunar.month);
  const day = LUNAR_DAY_NAMES[lunar.day - 1] ?? String(lunar.day);
  return `农历${lunar.leap ? '闰' : ''}${month}月${day}`;
}

export { MIN_LUNAR_YEAR, MAX_LUNAR_YEAR };
