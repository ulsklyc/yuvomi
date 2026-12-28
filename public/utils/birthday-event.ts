/**
 * Geburtstags-Termin-Lokalisierung (Issue #524)
 *
 * Geburtstags-Termine aus dem Geburtstags-Modul werden serverseitig mit einem
 * sprachneutralen Titel („Birthday: <Name>") in calendar_events gespeichert, weil
 * die Anzeigesprache nur clientseitig bekannt ist. Der Kalender-Read liefert bei
 * solchen Terminen birthday_name (+ birthday_date) mit; hier werden Titel und
 * Beschreibung in die aktive Sprache übersetzt.
 *
 * Geteilt von Kalender- und Dashboard-Seite, damit das Format nur an einer Stelle
 * gepflegt wird.
 *
 * Bewusste Grenze (Suche): Der FTS-Index (server/db.js, trg_search_events_*)
 * indexiert den gespeicherten, sprachneutralen Titel. Geburtstags-Termine sind
 * daher über den Personennamen auffindbar (z. B. „Emma"), aber nicht über das
 * übersetzte Wort „Geburtstag" - nur über „Birthday". Das ist akzeptiert: Namen
 * sind der übliche Suchbegriff. Eine sprachunabhängige Indizierung wäre für den
 * Nutzen unverhältnismäßig.
 */
import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { isBirthdayKind, normalizeYearlyDayKind, yearlyDayYearsForDate } from '/shared/yearly-day-kinds.ts';

/**
 * Übersetzt Titel/Beschreibung eines Geburtstags-Termins in die aktive Sprache.
 * Nicht-Geburtstags-Termine (kein birthday_name) werden unverändert zurückgegeben.
 * @param ev  Serialisierter Termin (ggf. mit birthday_name/birthday_date)
 * @returns   Derselbe Termin bzw. eine Kopie mit lokalisiertem Titel/Text
 */
export function localizeBirthdayEvent<T extends object>(ev: T): T {
  if (!ev || !(ev as { birthday_name?: string | null }).birthday_name) return ev;
  const entry = ev as {
    birthday_name?: string | null;
    birthday_date?: string | null;
    birthday_event_kind?: string | null;
    start_datetime?: string | null;
  };
  const name = entry.birthday_name!;
  if (entry.birthday_event_kind === 'name_day') {
    return {
      ...ev,
      title: t('birthdays.nameDayCalendarEventTitle', { name }),
      description: t('birthdays.nameDayCalendarEventDescription', { name }),
    };
  }
  const kind = normalizeYearlyDayKind(entry.birthday_event_kind);
  if (!isBirthdayKind(kind)) {
    const targetYear = Number.parseInt(String(entry.start_datetime ?? '').slice(0, 4), 10);
    const years = yearlyDayYearsForDate(entry.birthday_date, targetYear, !entry.birthday_date);
    const plainTitle = t(`birthdays.${kind}CalendarEventTitle`, { name });
    const title = years != null && years > 0
      ? t(`birthdays.${kind}CalendarEventTitleYears`, { name, count: years })
      : plainTitle;
    const description = entry.birthday_date
      ? t(`birthdays.${kind}CalendarEventDescription`, { name, date: dateText(entry.birthday_date, { year: true }) })
      : t(`birthdays.${kind}CalendarEventDescriptionNoDate`, { name });
    // The count belongs to this one day. What a form sends back is stored for every year.
    return { ...ev, title, plain_title: plainTitle, description };
  }
  return {
    ...ev,
    title: t('birthdays.calendarEventTitle', { name }),
    description: entry.birthday_date
      ? t('birthdays.calendarEventDescription', { name, date: dateText(entry.birthday_date, { year: true }) })
      : t('birthdays.calendarEventDescriptionNoDate', { name }),
  };
}
