// The pieces Tag, Woche and Monat draw with: people, the words and times of an entry, the colour of a shift.
import type { ScheduleEntry, SchedulePerson, ShiftType } from './types.ts';
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { shiftTimeShortText, shortClockText, clockText, dateText, relativeDayText } from '/utils/date-format.ts';
import { safeHexColor, USER_COLOR_DEFAULT } from '/utils/color.ts';
import { addLocalDays, todayKey, parseLocalDateKey } from '/shared/date.ts';
import { overlayLabel, rowMeta, hasClockTimes } from '/utils/schedule-today.ts';
import { personDiscHtml, state, userName } from './shared.ts';
import type { PersonDay } from './model.ts';
import { dayUnits, unitTime } from './units.ts';
import { categoryShort, changeCounts, changeWords, isCancelled, isPlanEntry, lessonRoom } from '/utils/schedule-plan.ts';
import { people } from './view-state.ts';

const personOf = (userId: number): SchedulePerson =>
  people().find((person) => Number(person.id) === Number(userId))
  ?? state.users.find((person) => Number(person.id) === Number(userId))
  ?? { id: userId, display_name: userName(userId) };

export const personName = (userId: number) => personOf(userId).display_name || userName(userId);

export const disc = (userId: number, size = 32) => personDiscHtml(personOf(userId), { size });

const colorOf = (type: ShiftType | null | undefined) => safeHexColor(type?.color, USER_COLOR_DEFAULT);
export const colorStyle = (type: ShiftType | null | undefined) => ` style="--shift-color:${esc(colorOf(type))}"`;

/**
 * A word that must fit a narrow box: the name while it fits, else the short code (fitWords() measures, nothing is
 * cut by a character count). Text only, escaped here.
 */
export function wordHtml(long: string, short: string | null | undefined = '', className = '') {
  const code = String(short ?? '').trim();
  return `<span class="sv-word${className ? ` ${className}` : ''}"${code && code !== long ? ` data-long="${esc(long)}" data-short="${esc(code)}"` : ''}>${esc(long)}</span>`;
}

/** A place to break a compound the browser cannot hyphenate: "Früh|schicht", "Nacht|dienst", "Berufs|schule". */
export const breakable = (name: string) => name.replace(/(stun)(?=denplan)/giu, '$1\u00AD').replace(/(\p{L}{3})(schicht|dienst|schule|plan)(?!\p{L})/giu, '$1\u00AD$2');

// No lookbehind here: it arrives with Safari 16.4 and older versions would not load the module (test:old-browser-fallbacks).
const VOWEL = /[aeiouyäöü]/iu;
/** Pairs that stay together: "ch", "ck", "ph", "th", "sh", "sch", "rz", "sz", "qu". */
const PAIR = /^(?:c[hk]|[pt]h|sc?h|[rs]z|qu)/iu;

/** May a word break before letter `at`: before a consonant between two vowels, or between two consonants. */
function breaksAt(letters: string[], at: number) {
  const vowel = (index: number) => VOWEL.test(letters[index]);
  if (vowel(at) || !vowel(at + 1)) return false;
  return vowel(at - 1) || (vowel(at - 2) && !PAIR.test(letters.slice(at - 1, at + 2).join('')));
}

/**
 * Places where a long first name may break in a narrow column head, with a hyphen ("Maxi-milian"), three letters on
 * either side at least. Not every browser has a dictionary. For names only: on shift words it finds wrong places
 * ("Hau|sauf|gaben").
 */
export const syllables = (name: string) => name.replace(/\p{L}{7,}/gu, (word) => {
  const letters = [...word];
  return letters.map((letter, at) => (at >= 3 && at <= letters.length - 3 && breaksAt(letters, at) ? `\u00AD${letter}` : letter)).join('');
});

/**
 * Fits each name into its box: as it is, else in smaller type, else the short code. Each step writes all and then
 * measures all.
 */
export function fitWords(root: ParentNode | null | undefined) {
  const words = [...(root?.querySelectorAll?.<HTMLElement>('.sv-word[data-short], .sv-week--dense .sv-cell__word') ?? [])];
  for (const word of words) {
    word.classList?.remove('is-small');
    if (word.dataset.long && word.textContent !== word.dataset.long) word.textContent = word.dataset.long;
  }
  // A box that allows two lines is too small when the name needs a third one.
  const tooBig = (word: HTMLElement) => word.scrollWidth > word.clientWidth + 0.5 || word.scrollHeight > word.clientHeight + 1;
  const wide = words.filter(tooBig);
  for (const word of wide) word.classList?.add('is-small');
  // Without a short code the smaller type stays.
  const narrow = wide.filter(tooBig).filter((word) => word.dataset.short);
  for (const word of narrow) {
    word.classList?.remove('is-small');
    word.textContent = word.dataset.short ?? '';
  }
  // A short word can be too wide as well, in the closest columns.
  for (const word of narrow.filter(tooBig)) word.classList?.add('is-small');
}

/** A week that is wider than its box fades at the far edge while there is more to scroll to. */
export function markMore(root: ParentNode | null | undefined) {
  const wrap = root?.querySelector?.<HTMLElement>('.sv-weekwrap');
  if (!wrap?.addEventListener) return;
  const mark = () => { wrap.classList.toggle('has-more', wrap.scrollWidth - wrap.clientWidth - Math.abs(wrap.scrollLeft) > 1); };
  wrap.addEventListener('scroll', mark, { passive: true });
  // The observer answers once at the start, and again when the phone turns or the text grows.
  if (typeof ResizeObserver === 'undefined') mark();
  else new ResizeObserver(mark).observe(wrap);
}

/** What an entry is called: at a timetable day the subject (the first overlay value), else the shift type. */
export function entryWord(entry: ScheduleEntry, timetable = false) {
  return (timetable && overlayLabel(entry.shift_type, entry.field_values)) || (entry.shift_type?.name ?? '');
}

export const entryShort = (entry: ScheduleEntry, timetable = false) =>
  (timetable && overlayLabel(entry.shift_type, entry.field_values) ? '' : (entry.shift_type?.short_code ?? ''));

/**
 * The shorter word for a box too narrow for the name: what kind of plan it is ("Schule", "Uni", "Arbeit"), else the
 * short code, else the first word of the name (a timetable rotation is called like "Stundenplan 7b").
 */
export function shortWord(entry: ScheduleEntry, timetable = false) {
  if (isPlanEntry(entry)) return categoryShort(entry.plan?.category ?? 'other');
  return entryShort(entry, timetable) || String(entry.shift_type?.name ?? '').split(/\s+/)[0];
}

export const untilShort = (entry: ScheduleEntry) => t('schedule.mine.until', { time: clockText(entry.shift_type!.end_time, { suffix: false }) });

/** "06:00", "06 PM": a minute of the day in the person's time format. */
export const minuteText = (minutes: number, { suffix = true }: { suffix?: boolean } = {}) =>
  clockText(`${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`, { suffix });

export const timeText = (entry: ScheduleEntry) => (hasClockTimes(entry.shift_type) ? shiftTimeShortText(entry.shift_type) : t('schedule.allDay'));

/** The name of a timetable rotation's day: the rotation it comes from, else how many entries there are. */
const rotationName = (entry: ScheduleEntry, count: number) =>
  state.patterns.find((item) => Number(item.id) === Number(entry?.pattern_id))?.name || t('schedule.views.entries', { count });

export const unitsOf = (day: PersonDay) => dayUnits(day, (entry) => rotationName(entry, day.main.filter((item) => !isPlanEntry(item)).length));

/**
 * What a narrow box (a week cell, a month cell) says for a day: the word, the time below it, the further entries and
 * what reaches in from yesterday. `type` colours the box; null is a free day.
 */
export function daySummary(day: PersonDay) {
  const units = unitsOf(day);
  const unit = units[0];
  const first = unit?.entry ?? day.extras[0] ?? null;
  const extras = unit ? day.extras : day.extras.slice(1);
  const lines = unit?.lines ?? null;
  return {
    first,
    type: first?.shift_type ?? null,
    word: !first ? '' : entryWord(first),
    // A name that does not fit still reads as a word, never as a count or a letter.
    short: !first ? '' : lines || isPlanEntry(first) ? breakable(shortWord(first)) : entryShort(first),
    time: !first ? '' : unit ? (unit.lines || unit.cancelled ? unitTime(unit) : hasClockTimes(first.shift_type) ? timeText(first) : '') : hasClockTimes(first.shift_type) ? timeText(first) : '',
    lines,
    plan: first?.source === 'pattern' || first?.source === 'plan',
    meta: first && !lines ? rowMeta(first, false) : '',
    more: [...units.slice(1).map((item) => item.entry), ...extras],
    cont: day.cont,
    /** Nothing of the leading entry takes place. */
    cancelled: Boolean(unit?.cancelled),
    /** Of the leading entry; further entries stand on lines of their own. */
    changes: changeCounts(lines ?? (first ? [first] : [])),
  };
}

/** One sentence for the name of a box: every entry of the day. */
export function dayText(day: PersonDay) {
  const parts = day.rows.map((row) => {
    const entry = row.entry;
    const name = [entry.shift_type?.name, overlayLabel(entry.shift_type, entry.field_values)].filter(Boolean).join(', ');
    if (row.cont) return `${name} ${untilShort(entry)}`;
    const note = entry.source === 'extra' ? t('schedule.extraBadgeLabel')
      : [...changeWords(entry), isCancelled(entry) ? '' : lessonRoom(entry)].filter(Boolean).join(', ');
    // A lesson is heard with its note ("class test").
    return `${name} ${timeText(entry)}${note ? ` (${note})` : ''}${isPlanEntry(entry) && entry.note ? `, ${entry.note}` : ''}`;
  });
  return parts.length ? parts.join(', ') : t('schedule.views.free');
}

/** "Heute", "Morgen", "Gestern" or the weekday, as the title of a day. */
export function dayTitle(dateKey: string, today = todayKey()) {
  if (dateKey >= addLocalDays(today, -1) && dateKey <= addLocalDays(today, 1)) {
    const text = relativeDayText(dateKey, { today });
    return text.charAt(0).toLocaleUpperCase() + text.slice(1);
  }
  const names = [
    t('calendar.dayLongSunday'), t('calendar.dayLongMonday'), t('calendar.dayLongTuesday'), t('calendar.dayLongWednesday'),
    t('calendar.dayLongThursday'), t('calendar.dayLongFriday'), t('calendar.dayLongSaturday'),
  ];
  return names[parseLocalDateKey(dateKey).getDay()];
}

export const shortDate = (dateKey: string) => dateText(dateKey, { weekday: true });

export function holidaysOn(dateKey: string, holidays: any[]) {
  return holidays.filter((holiday) => holiday.start_date <= dateKey && holiday.end_date >= dateKey);
}

/** One holiday as a chip in its colour. */
export function holidayChip(holiday: any) {
  const { shown, full } = holidayName(holiday);
  return `<span class="sv-holiday" style="--holi-color:${esc(holidayColor(holiday))}" title="${esc(full)}"><span>${esc(shown)}</span></span>`;
}

export const holidayColor = (holiday: any) => safeHexColor(holiday.color, 'var(--color-text-tertiary)');

/** The name as it stands (one region in front) and in full (all regions). */
export function holidayName(holiday: any) {
  const regions: string[] = holiday.regions ?? [];
  const full = regions.length ? `${holiday.name} (${regions.join(', ')})` : String(holiday.name ?? '');
  return { full, shown: regions.length === 1 ? `${regions[0]} \u00b7 ${holiday.name}` : full };
}

/** The holiday chips of a day head, in the holiday's colour. */
export function holidayChips(dateKey: string, holidays: any[]) {
  const chips = holidaysOn(dateKey, holidays).map(holidayChip).join('');
  return chips ? `<span class="sv-holidays">${chips}</span>` : '';
}

/** A night or a 24 h shift reaching in from yesterday ends here: "ab 8 frei" says more than "bis 08:00". */
export const freeAfterText = (entry: ScheduleEntry) => t('schedule.views.freeAfter', { time: shortClockText(entry.shift_type!.end_time) });

/**
 * The people with nothing, in one line: avatar and name each, a tap opens that person's day `dateKey`.
 * `loose` stands on its own, else the line is the first of a card.
 */
export function freeLineHtml(ids: number[], dateKey: string, { label = t('schedule.views.freeLabel'), loose = false }: { label?: string; loose?: boolean } = {}) {
  if (!ids.length) return '';
  const day = dateText(dateKey, { weekday: true });
  return `<div class="sv-freeline${loose ? ' sv-freeline--loose' : ''}" role="group" aria-label="${esc(label)}"><span class="sv-freeline__label" aria-hidden="true">${esc(label)}</span>`
    + ids.map((id) => `<button type="button" class="sv-freeline__one" data-action="sv-open" data-user="${id}" data-date="${dateKey}" aria-label="${esc(`${personName(id)}: ${label}, ${day}`)}">${disc(id, 24)}<span class="sv-freeline__name">${esc(personName(id))}</span></button>`).join('')
    + '</div>';
}
