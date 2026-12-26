/**
 * Types for the deterministic offline quick-add parser (calendar, tasks, shopping).
 * Pure data shapes; zero dependencies, zero DOM access.
 */

export interface QuickAddLocaleVocab {
  /** Base BCP-47 language code, e.g. 'de' or 'en'. */
  readonly lang: string;
  /** Relative day words -> offset in calendar days from today. */
  readonly relativeDays: Readonly<Record<string, number>>;
  /** Relative day words that mean "in the morning" right after a weekday ("Montag morgen"). */
  readonly weekdayMornings: readonly string[];
  /** Full weekday names / abbreviations -> JS getDay() index (0=Sun..6=Sat). */
  readonly weekdays: Readonly<Record<string, number>>;
  /** Short weekday abbreviations that require a trailing dot or leading preposition to avoid false positives. */
  readonly shortWeekdays: ReadonlySet<string>;
  /** Short weekdays that are ordinary words as well, so a following morning proves nothing. */
  readonly ambiguousWeekdays: ReadonlySet<string>;
  /** Month names / abbreviations -> 1..12. */
  readonly months: Readonly<Record<string, number>>;
  /** Prepositions consumed when immediately before a date expression. */
  readonly datePrepositions: readonly string[];
  /** Prepositions required/consumed when immediately before a bare time expression. */
  readonly timePrepositions: readonly string[];
  /** Modifier words like "next" / "this" consumed when before a weekday. */
  readonly weekdayModifiers: readonly string[];
  /** Recurrence cues that prevent parsing a following weekday as a single date. */
  readonly recurrenceWords: readonly string[];
  /** Words after a numeric or spelled-out hour (e.g. "Uhr", "o'clock"). */
  readonly hourSuffixes: readonly string[];
  /** Spelled-out hour words -> numeric hour. */
  readonly numberWords: Readonly<Record<string, number>>;
  /** Day-part keywords -> fixed HH:MM string. */
  readonly dayParts: Readonly<Record<string, string>>;
  /** Morning / AM markers. */
  readonly amMarkers: readonly string[];
  /** Words that put the hour or the day they stand at in the morning. */
  readonly amWords: readonly string[];
  /** The same for afternoon and evening, with the earliest hour each can mean. */
  readonly pmWords: Readonly<Record<string, number>>;
  /** Words that put a bare or clock hour from 1 to 7 in the evening. */
  readonly eveningMeals: readonly string[];
  /** Afternoon / evening / PM markers. */
  readonly pmMarkers: readonly string[];
  /** Hours with minutes or an hour word ("7:30", "7 Uhr") are read as written, not as an afternoon. */
  readonly clock24: boolean;
  /** German "halb vier" = 15:30 style half-hour before the named hour. */
  readonly halfBeforeHour: boolean;
  /** Word meaning "half" for halfBeforeHour. */
  readonly halfWord?: string;
  /** Numeric date ordering when slash/dot numeric dates appear. */
  readonly numericDateOrder: 'dmy' | 'mdy';
}

export interface QuickDateTimeResult {
  /** True when a vocabulary table exists for the requested locale. */
  supported: boolean;
  /** Remaining text not consumed by date/time tokens. */
  title: string;
  /** Household-zone calendar key (YYYY-MM-DD), or null if no date was parsed. */
  date: string | null;
  /** 24-hour clock string (HH:MM), or null if no time was parsed. */
  time: string | null;
  /** True when at least one date or time component was extracted. */
  changed: boolean;
}

export interface QuickShoppingResult {
  /** Remaining item name with quantity/unit removed. */
  name: string;
  /** Extracted quantity string (preserving matched unit spelling), or null if none. */
  quantity: string | null;
  /** True when a quantity/unit was extracted and a non-empty item name remains. */
  changed: boolean;
}
