import { date as validateDate } from '../api/formats.ts';
import { withTx } from '../db/tx.ts';
import { createLogger } from '../logger.js';
import { formatDateKey, resolveHouseholdFormats, translate, translateCount } from '../utils/i18n.js';
import { householdTimeZone, localToUTC, todayKey, utcToWall } from '../utils/timezone.js';
import { OUTBOUND_SOURCES } from './calendar-outbound/policy.js';
import { markInlineOutbound, queueEventDeletion } from './calendar-outbound/queue.js';
import { CONTACT_NAME_COLUMNS, contactNamer } from './contact-names.ts';
import { householdDisabledModules } from './household-modules.js';
import { sqlInList } from '../utils/sql-in-list.ts';
import { dropInheritedEventReminders } from './event-reminder-fanout.js';
import {
  isBirthdayKind,
  normalizeYearlyDayKind,
  yearlyDayIcon,
} from '../../public/shared/yearly-day-kinds.ts';
import { lunarToGregorian } from '../../public/shared/lunar-calendar.ts';

const log = createLogger('Birthdays');

const BIRTHDAY_COLOR = '#E11D48';
const BIRTHDAY_RRULE = 'FREQ=YEARLY;INTERVAL=1';

// Felder, die der Geburtstag selbst hervorbringt: Titel und Beschreibung aus dem
// Namen, Startdatum aus dem Geburtsdatum. Nur ihre Änderung darf einen Push zum
// Provider auslösen.
//
// Bewusst NICHT dabei: Farbe, Ende, Ganztags-Flag und Ort sind Beiwerk, das der
// Provider auf dem Rückweg normalisiert (der ICS-Export schreibt für ganztägige
// Termine immer ein DTEND, eine Farbe überträgt er gar nicht) - sie mitzuzählen
// erzeugte eine Endlosschleife aus Rückschreiben und Pushen, ausgelöst schon von
// einem GET /birthdays. Die Serienregel fehlt aus einem anderen Grund: sie ist
// bei einem Geburtstag konstant jährlich, und dasselbe Ergebnis existiert in
// zwei Schreibweisen - lokal ohne, aus ICS mit `RRULE:`-Präfix (beide gültig,
// server/services/recurrence.js:18 nimmt sie entgegen). Als Vergleichswert wäre
// sie also nur eine weitere Quelle für Scheinänderungen.
const AUTHORED_FIELDS = ['title', 'description', 'start_datetime'];
// Was der Abgleich an einem NICHT gespiegelten Termin schreibt. Die Farbe fehlt
// mit Absicht (sie gehoert nach dem Anlegen dem Kalender), siehe unten.
const LOCAL_FIELDS = [
  'title', 'description', 'start_datetime', 'end_datetime', 'all_day',
  'location', 'icon', 'assigned_to', 'recurrence_rule', 'created_by',
];

/**
 * Weicht die Zeile in einem der Felder vom Soll ab?
 *
 * Der Abgleich laeuft an jedem GET /birthdays, an jeder Erinnerungsabfrage und
 * im Benachrichtigungslauf alle 60 Sekunden je aktivem Konto. Ein UPDATE ohne
 * Aenderung ist dort nicht umsonst: der Trigger setzt `updated_at` neu, der
 * Suchindex loescht die Zeile und traegt sie wieder ein, und das fuer jeden
 * Geburtstag, jede Minute. Geschrieben wird deshalb nur, was sich aendert.
 *
 * @param {Record<string, unknown>} existing
 * @param {Record<string, unknown>} payload
 * @param {string[]} fields
 */
function differsIn(existing, payload, fields) {
  return fields.some((f) => (existing[f] ?? null) !== (payload[f] ?? null));
}

/**
 * DAS JAHR EINES GEBURTSTAGS OHNE JAHR (#2095). `birth_date` bleibt ein volles
 * Datum, damit Sortierung, naechster Geburtstag und Erinnerung dieselbe Spalte
 * lesen; `year_unknown` sagt, dass dieses Jahr nur Platzhalter ist. 2000 ist ein
 * Schaltjahr, der 29.02. bleibt gueltig - wie beim Namenstag (`2000-MM-DD`).
 * Spiegel im Browser: YEAR_UNKNOWN_PLACEHOLDER in public/utils/vcard.ts.
 */
const YEAR_UNKNOWN_PLACEHOLDER = 2000;

/** `YYYY-MM-DD` mit Platzhalterjahr; das Jahr des Eingangs zaehlt nicht. */
function placeholderBirthDate(date) {
  return `${YEAR_UNKNOWN_PLACEHOLDER}${String(date).slice(4, 10)}`;
}

/**
 * "Jahr unbekannt" als Eingang (#2095): true/false und 0/1. Die Antworten
 * liefern die Spalte als 0/1, und ein GET, ein Feld aendern, PUT soll nicht an
 * ihr scheitern. null zaehlt als false.
 */
function validateYearUnknown(val, field) {
  if (val === undefined) return { value: undefined, error: null };
  if (val === true || val === 1) return { value: true, error: null };
  if (val === false || val === 0 || val === null) return { value: false, error: null };
  return { value: null, error: `${field} must be a boolean.` };
}

/**
 * Ohne Jahr zaehlen nur Tag und Monat: das Jahr des Eingangs weicht dem
 * Platzhalter, BEVOR geprueft wird - so ist ein 29.02. gueltig, auch wenn der
 * Client ein Jahr ohne ihn mitschickt.
 */
function birthDateInput(raw, yearUnknown) {
  if (yearUnknown && typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw)) return placeholderBirthDate(raw);
  return raw;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * EINE LUNARE GEBURTSTAGS-FELDGRUPPE (#2759). `is_lunar` lebt neben `birth_date`
 * statt es zu ersetzen: eine wiederkehrende Mondmonats-/Mondtags-Angabe ist
 * kein einzelnes Gregorianisches Datum, sondern ein Muster, aus dem jedes Jahr
 * sein eigenes Gregorianisches Datum folgt (lunarOccurrenceDate unten). Ein
 * lunarer Geburtstag kennt kein Geburtsjahr (die Eingabe bietet nur Monat und
 * Tag des Mondkalenders) - `year_unknown` steht deshalb serverseitig immer auf
 * 1, sobald `is_lunar` gesetzt ist, und `birth_date` traegt nur einen
 * Platzhalter (lunarToGregorian im Jahr 2000, wie YEAR_UNKNOWN_PLACEHOLDER).
 * @param {{is_lunar?: unknown, lunar_month?: unknown, lunar_day?: unknown, lunar_leap?: unknown}} row
 */
function lunarFieldsOf(row) {
  return {
    month: parseInt(String(row.lunar_month), 10),
    day: parseInt(String(row.lunar_day), 10),
    leap: row.lunar_leap === 1 || row.lunar_leap === true,
  };
}

/** Das Platzhalter-Geburtsdatum eines lunaren Geburtstags: Monat/Tag im Jahr 2000. */
function lunarPlaceholderBirthDate(lunar) {
  return lunarToGregorian(YEAR_UNKNOWN_PLACEHOLDER, lunar);
}

/**
 * Das Gregorianische Datum der naechsten Wiederkehr eines lunaren Geburtstags
 * (#2759): erst das Datum im laufenden Jahr, sonst das im naechsten - derselbe
 * "dieses Jahr, sonst naechstes" Ablauf wie `nextBirthdayDate` fuer einen
 * Gregorianischen Geburtstag, nur ueber `lunarToGregorian` statt
 * `normalizedMonthDay`. Der Leap-Monat-Rueckfall (#2759) steckt in
 * `lunarToGregorian` selbst.
 */
function nextLunarOccurrence(lunar, today = todayKey(null)) {
  const year = parseInt(String(today).slice(0, 4), 10);
  const thisYear = lunarToGregorian(year, lunar);
  return thisYear >= today ? thisYear : lunarToGregorian(year + 1, lunar);
}

/**
 * Die naechste Wiederkehr eines Geburtstags, lunar oder Gregorianisch (#2759).
 * Der EINE Einstiegspunkt fuer Kalendertermin, Erinnerung und Hydration, damit
 * keiner von ihnen das lunare Feld einzeln vergisst.
 * @param {{is_lunar?: unknown, birth_date?: string, lunar_month?: unknown, lunar_day?: unknown, lunar_leap?: unknown}} birthday
 */
function occurrenceDate(birthday, today = todayKey(null)) {
  if (birthday.is_lunar !== 1 && birthday.is_lunar !== true) return nextBirthdayDate(birthday.birth_date, today);
  return nextLunarOccurrence(lunarFieldsOf(birthday), today);
}

function leapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function normalizedMonthDay(birthDate, year) {
  const [, monthStr, dayStr] = String(birthDate).split('-');
  const month = parseInt(monthStr, 10);
  let day = parseInt(dayStr, 10);
  if (month === 2 && day === 29 && !leapYear(year)) day = 28;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function normalizedNameDay(nameDay, year) {
  const [monthStr, dayStr] = String(nameDay).split('-');
  const month = parseInt(monthStr, 10);
  let day = parseInt(dayStr, 10);
  if (month === 2 && day === 29 && !leapYear(year)) day = 28;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Ein Geburtstag ist ein Kalendertag, kein Zeitpunkt - deshalb rechnen diese
 * Helfer auf Datums-Keys statt auf `Date`. Vorher mischte `nextBirthdayDate`
 * zwei Uhren in DREI Zeilen: das Jahr kam aus `getFullYear()` (Zone des
 * Containers), der Vergleichstag aus `toISOString()` (UTC). Am 31.12. um 22:00
 * in Toronto lieferte das Jahr 2026 und den Tag 2027-01-01 - ein Geburtstag am
 * 31.12. galt damit als vorbei und rutschte um ein volles Jahr nach vorn.
 * `todayKey` ist jetzt die einzige Uhr, und sie ist die des Haushalts (#829).
 */
function nextBirthdayDate(birthDate, today = todayKey(null)) {
  const year = parseInt(String(today).slice(0, 4), 10);
  const thisYear = normalizedMonthDay(birthDate, year);
  return thisYear >= today ? thisYear : normalizedMonthDay(birthDate, year + 1);
}

/**
 * Das Alter am naechsten Geburtstag - oder null, wenn das Jahr unbekannt ist:
 * das Platzhalterjahr ist kein Geburtsjahr, und ein Alter daraus waere erfunden
 * (#2095; aus Apples 1604 wurde "wird 422").
 */
function nextBirthdayAge(birthDate, today = todayKey(null), yearUnknown = false) {
  if (yearUnknown) return null;
  const next = nextBirthdayDate(birthDate, today);
  return parseInt(next.slice(0, 4), 10) - parseInt(String(birthDate).slice(0, 4), 10);
}

/** Ganze Kalendertage zwischen zwei `YYYY-MM-DD`-Schluesseln (spaeter minus frueher). */
function daysBetweenDateKeys(laterKey, earlierKey) {
  const keyUtc = (key) => Date.UTC(
    parseInt(key.slice(0, 4), 10),
    parseInt(key.slice(5, 7), 10) - 1,
    parseInt(key.slice(8, 10), 10),
  );
  return Math.round((keyUtc(laterKey) - keyUtc(String(earlierKey).slice(0, 10))) / 86400000);
}

function daysUntilBirthday(birthDate, today = todayKey(null)) {
  return daysBetweenDateKeys(nextBirthdayDate(birthDate, today), today);
}

function nextNameDayDate(nameDay, today = todayKey(null)) {
  if (!nameDay) return null;
  const year = parseInt(String(today).slice(0, 4), 10);
  const thisYear = normalizedNameDay(nameDay, year);
  return thisYear >= today ? thisYear : normalizedNameDay(nameDay, year + 1);
}

function daysUntilNameDay(nameDay, today = todayKey(null)) {
  const next = nextNameDayDate(nameDay, today);
  return next ? daysBetweenDateKeys(next, today) : null;
}

function getOffsetMinutes(birthday) {
  if (birthday.reminder_offset === 'custom') {
    const amount = parseInt(birthday.reminder_custom_amount, 10) || 1;
    const unit = birthday.reminder_custom_unit || 'days';
    if (unit === 'weeks') return amount * 10080;
    if (unit === 'days') return amount * 1440;
    if (unit === 'hours') return amount * 60;
    return amount;
  }
  return parseInt(birthday.reminder_offset, 10) || 0;
}

// Erinnert wird mittags - und zwar mittags dort, wo der Haushalt lebt. Vorher
// stand hier 12:00 UTC, was in Auckland der Abend und in Los Angeles der frühe
// Morgen ist; "mittags" ist eine Wanduhrzeit und trägt keine eigene Zone (#829).
//
// Nimmt die schon aufgeloeste Wiederkehr entgegen (occurrenceDate/nextNameDayDate),
// statt sie selbst aus einem rohen Datum herzuleiten (#2759): ein lunarer
// Geburtstag hat kein festes Monat/Tag-Muster, aus dem sich "naechstes Jahr"
// wiederholen liesse - das weiss nur der Aufrufer, der schon unterscheidet.
function birthdayReminderAt(occurrence, offsetMin = 0, tz = householdTimeZone(null)) {
  const baseTime = new Date(localToUTC(`${occurrence}T12:00:00`, tz)).getTime();
  return new Date(baseTime - (offsetMin || 0) * 60000).toISOString();
}

// Titel/Beschreibung werden in der Datensprache des Haushalts gespeichert
// (resolveHouseholdLocale, siehe server/utils/i18n.js). Grund: die Zeile in
// calendar_events ist das, was REST-API, ICS-Feed, CalDAV-/Google-Outbound und
// der FTS-Suchindex zu sehen bekommen - keiner dieser Kanäle durchläuft die
// clientseitige Übersetzung (#631, #632). Vorher stand hier ein fest englischer
// Titel, den nur die Web-UI über birthday_name übersetzt hat (#524).
//
// Die clientseitige Übersetzung in public/utils/birthday-event.ts bleibt: sie ist
// jetzt der Override für Nutzer, deren Anzeigesprache von der Datensprache des
// Haushalts abweicht.
/**
 * `years` is for a text about ONE day, such as a reminder. The stored event repeats every year and
 * is what other calendars and the feeds get, so its title never carries a count (#3789).
 * @param {any} name
 * @param {any} locale
 * @param {string} [kind]
 * @param {number | null} [years]
 */
function eventTitle(name, locale, kind = 'birthday', years = null) {
  const normalized = normalizeYearlyDayKind(kind);
  if (normalized === 'anniversary') {
    if (years != null && years > 0) {
      return translateCount(locale, 'birthdays.anniversaryCalendarEventTitleYears', { name, count: years });
    }
    return translate(locale, 'birthdays.anniversaryCalendarEventTitle', { name });
  }
  if (normalized === 'memorial') {
    if (years != null && years > 0) {
      return translateCount(locale, 'birthdays.memorialCalendarEventTitleYears', { name, count: years });
    }
    return translate(locale, 'birthdays.memorialCalendarEventTitle', { name });
  }
  if (normalized === 'other') {
    if (years != null && years > 0) {
      return translateCount(locale, 'birthdays.otherCalendarEventTitleYears', { name, count: years });
    }
    return translate(locale, 'birthdays.otherCalendarEventTitle', { name });
  }
  return translate(locale, 'birthdays.calendarEventTitle', { name });
}

// Ohne Jahr steht kein Datum in der Beschreibung: das gespeicherte traegt das
// Platzhalterjahr (#2095), und Tag und Monat nennt der Termin selbst.
/**
 * @param {any} name
 * @param {any} birthDate
 * @param {any} locale
 * @param {any} dateFormat
 * @param {boolean} [yearUnknown]
 * @param {string} [kind]
 */
function eventDescription(name, birthDate, locale, dateFormat, yearUnknown = false, kind = 'birthday') {
  const normalized = normalizeYearlyDayKind(kind);
  const withDate = Boolean(birthDate && !yearUnknown);
  const date = withDate ? formatDateKey(birthDate, dateFormat) : '';
  if (normalized === 'anniversary') {
    return withDate
      ? translate(locale, 'birthdays.anniversaryCalendarEventDescription', { name, date })
      : translate(locale, 'birthdays.anniversaryCalendarEventDescriptionNoDate', { name });
  }
  if (normalized === 'memorial') {
    return withDate
      ? translate(locale, 'birthdays.memorialCalendarEventDescription', { name, date })
      : translate(locale, 'birthdays.memorialCalendarEventDescriptionNoDate', { name });
  }
  if (normalized === 'other') {
    return withDate
      ? translate(locale, 'birthdays.otherCalendarEventDescription', { name, date })
      : translate(locale, 'birthdays.otherCalendarEventDescriptionNoDate', { name });
  }
  return withDate
    ? translate(locale, 'birthdays.calendarEventDescription', { name, date })
    : translate(locale, 'birthdays.calendarEventDescriptionNoDate', { name });
}

function nameDayEventTitle(name, locale) {
  return translate(locale, 'birthdays.nameDayCalendarEventTitle', { name });
}

function nameDayEventDescription(name, locale) {
  return translate(locale, 'birthdays.nameDayCalendarEventDescription', { name });
}

/**
 * A birthday row without the follow marker (#2124), for answers other than the
 * Birthdays list and dialog.
 * @param {any} row
 */
function withoutFollowMarker(row) {
  const copy = { ...row };
  delete copy.date_follows_contact;
  return copy;
}

/**
 * The date a contact hands to a birthday, or null when it has none or none that
 * is a real day: CardDAV stores `1990-00-00` and `1980-02-31` as they come, and
 * a reminder cannot be computed for them. A leftover 1604 is Apple's "no year",
 * not a year.
 * @param {{birthday?: unknown, birthday_year_unknown?: unknown}} contact
 */
function birthdayFromContact(contact) {
  const date = String(contact?.birthday ?? '').trim();
  if (!date) return null;
  const yearUnknown = contact.birthday_year_unknown === 1 || date.startsWith('1604-');
  const birthDate = yearUnknown ? placeholderBirthDate(date) : date;
  return validateDate(birthDate, 'Birthday').error ? null : { birthDate, yearUnknown: yearUnknown ? 1 : 0 };
}

/**
 * The CardDAV sync is about to adopt a local contact and replace its date
 * (#2124). The match is a phone number or an address, and a shared landline
 * matches another person: a date that contradicts the birthday ends the
 * following, before it is written, so no later run carries it over either. The
 * same day with a year that was unknown contradicts nothing. Measured by the
 * birthday, not by the contact: the contact's own date may be gone or no real day.
 * @param {any} database
 * @param {number} contactId
 * @param {{birthday?: unknown, birthdayYearUnknown?: unknown}} vcard
 */
function endFollowOnContradictingDate(database, contactId, vcard) {
  const had = database.prepare("SELECT birth_date, year_unknown FROM birthdays WHERE contact_id = ? AND kind = 'birthday' AND date_follows_contact = 1").get(contactId);
  const gets = birthdayFromContact({ birthday: vcard.birthday, birthday_year_unknown: vcard.birthdayYearUnknown ? 1 : 0 });
  if (!had || !gets) return;
  const sameDay = had.birth_date.slice(5) === gets.birthDate.slice(5);
  if (sameDay && (had.year_unknown === 1 || (gets.yearUnknown === 0 && had.birth_date === gets.birthDate))) return;
  database.prepare("UPDATE birthdays SET date_follows_contact = 0 WHERE contact_id = ? AND kind = 'birthday'").run(contactId);
}

/**
 * AN IMPORTED BIRTHDAY FOLLOWS ITS CONTACT'S DATE (#2124). Every writer of
 * `contacts.birthday` on an existing contact calls this (PUT /contacts/:id and
 * the CardDAV sync); one direction only, contact to birthday.
 *
 * `birthdays.date_follows_contact` says whether the date still comes from the
 * contact: the import sets it, a changed date or link in Birthdays clears it.
 * A contact without a date leaves the birthday as it is.
 *
 * Compares state rather than reacting to a change, so calling it again writes
 * nothing, and a run cut off after the contact write is caught up by the next.
 * Visibility and ownership of the birthday are not touched.
 *
 * @param {any} database
 * @param {number} contactId
 * @param {Date} [from]
 */
function followContactBirthday(database, contactId, from = new Date()) {
  const row = database.prepare(`
    SELECT b.id, b.birth_date, b.year_unknown, c.birthday, c.birthday_year_unknown
      FROM birthdays b
      JOIN contacts c ON c.id = b.contact_id
     WHERE b.contact_id = ? AND b.kind = 'birthday' AND b.date_follows_contact = 1 AND b.family_user_id IS NULL
  `).get(contactId);
  const next = row && birthdayFromContact(row);
  if (!next || (next.birthDate === row.birth_date && next.yearUnknown === row.year_unknown)) return;

  withTx(database, () => {
    database.prepare('UPDATE birthdays SET birth_date = ?, year_unknown = ? WHERE id = ?')
      .run(next.birthDate, next.yearUnknown, row.id);
    syncBirthdayArtifacts(database, database.prepare('SELECT * FROM birthdays WHERE id = ?').get(row.id), from);
  });
}

/**
 * Löscht einen Geburtstags-Termin und merkt die beim Provider liegende Kopie zur
 * Löschung vor. Die Vormerkung muss davor passieren: danach fehlt der Weg zum
 * entfernten Objekt (Kalender-ID und Objekt-URL stehen in der Zeile), und der
 * nächste Inbound-Lauf spielte den Termin sonst wieder ein.
 *
 * Die Connection wird durchgereicht: `syncBirthdayArtifacts` läuft auch mit einer
 * eigenen (processDueNotifications gibt seine weiter, test-dashboard.js nutzt
 * das). Die Vormerkung geht über dieselbe Connection wie der Termin, auf den sie
 * sich bezieht.
 */
function deleteCalendarEvent(database, eventId) {
  const event = database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(eventId);
  if (event) queueEventDeletion(database, event);
  database.prepare('DELETE FROM calendar_events WHERE id = ?').run(eventId);
}

/**
 * The household settings one sync run reads: each once per run instead of once
 * per birthday, and only when something asks. Holds for a synchronous run only,
 * which writes no setting itself; never keep it across requests.
 *
 * @param {any} database
 * @param {Date} from
 */
function syncRun(database, from) {
  let formats;
  let today;
  let timeZone;
  const events = new Map();
  const reminders = new Map();
  /** @type {Map<number, number[]>} */
  const people = new Map();
  /** @type {Map<number, number[]>} */
  const assignees = new Map();
  /** A preloaded value is handed out once; after that the caller reads afresh. */
  const take = (/** @type {Map<number, any>} */ map, /** @type {number} */ id) => {
    const value = map.get(id);
    map.delete(id);
    return value;
  };
  return {
    formats: () => (formats ??= resolveHouseholdFormats(database)),
    today: () => (today ??= todayKey(database, from)),
    timeZone: () => (timeZone ??= householdTimeZone(database)),
    /** The events, reminders, named people and assignees of all these birthdays in one query each instead of one per birthday. */
    preload(/** @type {any[]} */ birthdays, /** @type {number} */ userId) {
      const ids = birthdays.flatMap((b) => [b.calendar_event_id, b.name_day_calendar_event_id]).filter(Boolean);
      if (!ids.length) return;
      const list = sqlInList(ids);
      /** @param {Map<number, number[]>} into @param {number[]} keys @param {string} sql @param {any} param */
      const fill = (into, keys, sql, param) => {
        for (const key of keys) into.set(key, []);
        for (const row of /** @type {{key: number, user_id: number}[]} */ (database.prepare(sql).all(param))) into.get(row.key)?.push(row.user_id);
      };
      const own = sqlInList(birthdays.map((b) => b.id));
      fill(people, birthdays.map((b) => b.id), `SELECT birthday_id AS key, user_id FROM birthday_people WHERE birthday_id IN (${own.sql}) ORDER BY user_id`, own.param);
      fill(assignees, ids, `SELECT event_id AS key, user_id FROM event_assignments WHERE event_id IN (${list.sql}) ORDER BY user_id`, list.param);
      for (const event of /** @type {{id: number}[]} */ (database.prepare(`SELECT * FROM calendar_events WHERE id IN (${list.sql})`).all(list.param))) {
        events.set(event.id, event);
      }
      for (const id of ids) reminders.set(id, []);
      for (const row of /** @type {{entity_id: number}[]} */ (database.prepare(`
        SELECT * FROM reminders
        WHERE entity_type = 'event' AND entity_id IN (${list.sql}) AND created_by = ?
        ORDER BY created_at DESC
      `).all(list.param, userId))) {
        reminders.get(row.entity_id)?.push(row);
      }
    },
    event: (/** @type {number} */ id) => take(events, id),
    reminders: (/** @type {number} */ id) => take(reminders, id),
    /** Read by both events of a birthday, and no sync writes it. */
    people: (/** @type {number} */ id) => people.get(id),
    assignees: (/** @type {number} */ id) => take(assignees, id),
  };
}

/**
 * Mirrors `birthday_people` onto the synced calendar event's `event_assignments`
 * so the calendar's person filter narrows birthdays naturally (#2233).
 *
 * Does NOT call `setEventAssignments()`: that also fans out event reminders to
 * assignees, and birthday reminder ownership stays with the creator.
 *
 * A birthday that names nobody leaves the event alone: this runs on every
 * GET /birthdays, and assignees set in the calendar must survive it. Clearing
 * the named people is the route's job.
 *
 * @param {any} database
 * @param {any} birthdayId
 * @param {any} eventId
 */
function syncBirthdayEventAssignments(database, birthdayId, eventId, /** @type {ReturnType<typeof syncRun>} */ run) {
  if (!eventId) return;
  const wanted = run.people(birthdayId) ?? userIds(database, 'SELECT user_id FROM birthday_people WHERE birthday_id = ? ORDER BY user_id', birthdayId);
  if (!wanted.length) return;
  const have = run.assignees(eventId) ?? userIds(database, 'SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id', eventId);
  if (wanted.length === have.length && wanted.every((/** @type {number} */ id, /** @type {number} */ i) => id === have[i])) return;
  assignBirthdayEvent(database, eventId, wanted);
}

/**
 * Replaces who is assigned to a birthday's event. `assigned_to` goes with it: a PUT in the calendar
 * copies the first assignee there, and it would keep the right to the event for somebody taken off.
 * @param {any} database @param {any} eventId @param {number[]} wanted
 */
export function assignBirthdayEvent(database, eventId, wanted) {
  const have = userIds(database, 'DELETE FROM event_assignments WHERE event_id = ? RETURNING user_id', eventId);
  database.prepare('UPDATE calendar_events SET assigned_to = NULL WHERE id = ? AND assigned_to IS NOT NULL').run(eventId);
  const ins = database.prepare('INSERT OR IGNORE INTO event_assignments (event_id, user_id) VALUES (?, ?)');
  for (const userId of wanted) ins.run(eventId, userId);
  dropInheritedEventReminders(database, eventId, have.filter((/** @type {number} */ id) => !wanted.includes(id)));
}

/** @param {any} database @param {string} sql @param {any} id @returns {number[]} */
const userIds = (database, sql, id) => database.prepare(sql).all(id).map((/** @type {{ user_id: number }} */ row) => row.user_id);

function syncBirthdayCalendarEvent(database, birthday, /** @type {ReturnType<typeof syncRun>} */ run, kind = 'birthday') {
  const isNameDay = kind === 'name_day';
  const entryKind = normalizeYearlyDayKind(birthday.kind);
  const eventIdField = isNameDay ? 'name_day_calendar_event_id' : 'calendar_event_id';
  const linkedEventId = birthday[eventIdField];
  const isLunar = !isNameDay && (birthday.is_lunar === 1 || birthday.is_lunar === true);
  const sourceDate = isNameDay
    ? (isBirthdayKind(entryKind) && birthday.name_day ? `2000-${birthday.name_day}` : null)
    : (isLunar ? occurrenceDate(birthday, run.today()) : birthday.birth_date);

  // "Keine Benachrichtigung" → Geburtstag soll weder im Dashboard noch im
  // Kalender als Termin erscheinen. Vorhandenes Event löschen und null zurückgeben.
  if (!sourceDate || birthday.reminder_offset === '') {
    if (linkedEventId) {
      database.prepare(`
        DELETE FROM reminders
        WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?
      `).run(linkedEventId, birthday.created_by);
      deleteCalendarEvent(database, linkedEventId);
      database.prepare(`UPDATE birthdays SET ${eventIdField} = NULL WHERE id = ?`).run(birthday.id);
    }
    return null;
  }

  const { locale, dateFormat } = run.formats();
  const payload = {
    title: isNameDay ? nameDayEventTitle(birthday.name, locale) : eventTitle(birthday.name, locale, entryKind),
    description: isNameDay
      ? nameDayEventDescription(birthday.name, locale)
      : eventDescription(birthday.name, birthday.birth_date, locale, dateFormat, birthday.year_unknown === 1, entryKind),
    start_datetime: sourceDate,
    end_datetime: null,
    all_day: 1,
    location: null,
    color: BIRTHDAY_COLOR,
    icon: isNameDay ? 'balloon' : yearlyDayIcon(entryKind),
    assigned_to: null,
    // Eine feste jaehrliche Wiederkehr passt nur zu einem Gregorianischen
    // Muster: das lunare Datum verschiebt sich jedes Jahr, also traegt sein
    // Termin KEINE Regel - er ist immer nur die naechste Wiederkehr, und der
    // naechste Lauf (GET /birthdays, jede Erinnerungsabfrage, der
    // minuetliche Benachrichtigungslauf) rueckt start_datetime weiter, sobald
    // sie vorbei ist (#2759).
    recurrence_rule: isLunar ? null : BIRTHDAY_RRULE,
    created_by: birthday.created_by,
  };

  if (linkedEventId) {
    const existing = run.event(linkedEventId)
      ?? database.prepare('SELECT * FROM calendar_events WHERE id = ?').get(linkedEventId);
    if (existing) {
      // `external_source` wird bewusst NICHT auf 'local' zurückgesetzt. Das tat
      // diese Anweisung seit dem ersten Geburtstags-Commit, lange bevor es einen
      // Outbound-Sync gab - und seither entkoppelte jede Bearbeitung den Termin
      // von seiner Kopie beim Provider: `pendingUpdates` sucht nach
      // external_source='apple', der Neu-Upload nach external_calendar_id IS NULL,
      // und mit 'local' + gesetzter Kalender-ID traf keiner von beiden zu. Ein
      // einmal gespiegelter Geburtstag fror dort für immer ein.
      //
      // Folge, die dazugehört: die Zeile bleibt damit auch im Blick von
      // pruneDeletedEvents (calendar-prune.js). Wer den Termin beim Provider
      // löscht, den Geburtstag in Yuvomi aber behält, bekommt ihn beim nächsten
      // Sync neu angelegt und hochgeladen. Das ist die konsequente Fortsetzung
      // davon, dass der Geburtstag die Quelle ist und der Kalendereintrag sein
      // Abbild - wer ihn loswerden will, stellt die Erinnerung auf "keine" oder
      // löscht den Geburtstag.
      const mirrored = OUTBOUND_SOURCES.includes(existing.external_source) && !!existing.external_calendar_id;

      if (mirrored) {
        // Bei einer gespiegelten Zeile nur schreiben, was der Geburtstag selbst
        // hervorbringt. Der Weg über den Provider ist nicht wertneutral: der
        // ICS-Export schreibt für einen ganztägigen Termin immer ein DTEND, und
        // der Inbound macht daraus ein `end_datetime`, wo vorher NULL stand;
        // eine Farbe überträgt er gar nicht, also kommt die des Kalenders
        // zurück. Würde dieser Sync das stumpf zurückschreiben, sähe der
        // Feldvergleich bei JEDEM Lauf eine Änderung - und weil
        // syncAllBirthdayReminders schon an einem GET /birthdays hängt, wäre das
        // ein Push pro Geburtstag pro Abruf, endlos. Diese Felder gehören
        // deshalb dem Provider, sobald er die Zeile einmal angefasst hat.
        // `end_datetime` folgt dem Start, statt zu bleiben: der Inbound legt bei
        // einem ganztägigen Termin ein Ende gleich dem Startdatum ab. Bliebe es
        // beim Verschieben des Geburtsdatums stehen, läge das Ende vor dem
        // Beginn - die Outbound-Serializer machen daraus ein DTEND vor DTSTART
        // bzw. einen mehrtägigen Geburtstag. NULL bleibt NULL, damit ein noch
        // nicht normalisierter Termin keine Scheinänderung bekommt.
        const authoredChanged = differsIn(existing, payload, AUTHORED_FIELDS);
        const endDrifted = existing.end_datetime !== null && existing.end_datetime !== payload.start_datetime;
        if (authoredChanged || endDrifted) {
          database.prepare(`
            UPDATE calendar_events
            SET title = ?, description = ?, start_datetime = ?,
                end_datetime = CASE WHEN end_datetime IS NULL THEN NULL ELSE ? END
            WHERE id = ?
          `).run(
            payload.title,
            payload.description,
            payload.start_datetime,
            payload.start_datetime,
            linkedEventId,
          );
        }

        // Das Symbol folgt der Art (#3789) und bleibt hier: kein Provider traegt es, also kein Push.
        if (existing.icon !== payload.icon) {
          database.prepare('UPDATE calendar_events SET icon = ? WHERE id = ?').run(payload.icon, linkedEventId);
        }

        // Vorgemerkt wird über markInlineOutbound (ein Leser mit housekeeping.js,
        // #1860): es schreibt über die übergebene Verbindung, lehnt keinen
        // schreibgeschützten Provider ab und lässt einen CalDAV-Termin ohne
        // Konto in Ruhe. Verglichen wird genau das, was oben geschrieben wurde -
        // alles andere ist Provider-Normalisierung und darf keinen Push auslösen.
        if (authoredChanged) markInlineOutbound(database, existing);
      } else if (differsIn(existing, payload, LOCAL_FIELDS)) {
        // Die Farbe faellt nur beim Anlegen auf BIRTHDAY_COLOR, danach gehoert
        // sie dem Kalender. Dieser Abgleich laeuft an jedem GET /birthdays und
        // jeder Erinnerungsabfrage; schrieb er die Farbe mit, hielt nur der
        // zuletzt umgefaerbte Geburtstag seine Wahl bis zum naechsten Lauf.
        database.prepare(`
          UPDATE calendar_events
          SET title = ?, description = ?, start_datetime = ?, end_datetime = ?, all_day = ?,
              location = ?, icon = ?, assigned_to = ?, recurrence_rule = ?, created_by = ?
          WHERE id = ?
        `).run(
          payload.title,
          payload.description,
          payload.start_datetime,
          payload.end_datetime,
          payload.all_day,
          payload.location,
          payload.icon,
          payload.assigned_to,
          payload.recurrence_rule,
          payload.created_by,
          linkedEventId,
        );
      }
      syncBirthdayEventAssignments(database, birthday.id, linkedEventId, run);
      return linkedEventId;
    }
  }

  const result = database.prepare(`
    INSERT INTO calendar_events
      (title, description, start_datetime, end_datetime, all_day, location, color,
       icon, assigned_to, created_by, recurrence_rule, external_source, series_authored)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'local', 1)
  `).run(
    payload.title,
    payload.description,
    payload.start_datetime,
    payload.end_datetime,
    payload.all_day,
    payload.location,
    payload.color,
    payload.icon,
    payload.assigned_to,
    payload.created_by,
    payload.recurrence_rule,
  );

  database.prepare(`UPDATE birthdays SET ${eventIdField} = ? WHERE id = ?`)
    .run(result.lastInsertRowid, birthday.id);
  syncBirthdayEventAssignments(database, birthday.id, result.lastInsertRowid, run);
  return result.lastInsertRowid;
}

function syncBirthdayReminder(database, birthday, /** @type {ReturnType<typeof syncRun>} */ run, kind = 'birthday') {
  const isNameDay = kind === 'name_day';
  const eventId = isNameDay ? birthday.name_day_calendar_event_id : birthday.calendar_event_id;
  if (!eventId || (isNameDay && !birthday.name_day)) return null;
  if (birthday.reminder_offset === '') {
    database.prepare(`
      DELETE FROM reminders
      WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?
    `).run(eventId, birthday.created_by);
    return null;
  }

  // Die Wiederkehr selbst (#2759): fuer den Namenstag wie bisher ueber das
  // Platzhalterjahr, fuer einen Geburtstag ueber `occurrenceDate` - die kennt
  // den lunaren Fall.
  const occurrence = isNameDay ? nextNameDayDate(birthday.name_day, run.today()) : occurrenceDate(birthday, run.today());
  const offsetMin = getOffsetMinutes(birthday);
  const desired = birthdayReminderAt(occurrence, offsetMin, run.timeZone());
  const existing = run.reminders(eventId) ?? database.prepare(`
    SELECT * FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?
    ORDER BY created_at DESC
  `).all(eventId, birthday.created_by);

  // EINE ZEILE JE TERMIN, verworfen oder nicht. Hier stand
  // `existing.find((row) => row.dismissed === 0)`: nach dem Verwerfen fand die
  // Suche nichts, loeschte alles und legte dieselbe Erinnerung unverworfen neu
  // an. `GET /reminders/pending` gleicht bei jedem Poll ab, also stand sie eine
  // Minute spaeter wieder da, mit leerem `pushed_at` auch fuer den Push-Scheduler.
  // Ersetzt wird nur, wenn sich der Termin selbst aendert: anderer Vorlauf,
  // anderes Datum, oder der Geburtstag ist vorbei und das naechste Jahr dran.
  const current = existing.find((row) => row.remind_at === desired && row.dismissed === 0)
    ?? existing.find((row) => row.remind_at === desired);
  if (current) return current.id;

  database.prepare(`
    DELETE FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?
  `).run(eventId, birthday.created_by);

  const result = database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, ?, ?)
  `).run(eventId, desired, birthday.created_by);

  return result.lastInsertRowid;
}

function syncBirthdayArtifacts(database, birthday, from = new Date(), run = syncRun(database, from)) {
  const calendarEventId = syncBirthdayCalendarEvent(database, birthday, run);
  let refreshed = { ...birthday, calendar_event_id: calendarEventId };
  syncBirthdayReminder(database, refreshed, run);
  const nameDayCalendarEventId = syncBirthdayCalendarEvent(database, refreshed, run, 'name_day');
  refreshed = { ...refreshed, name_day_calendar_event_id: nameDayCalendarEventId };
  syncBirthdayReminder(database, refreshed, run, 'name_day');
  return refreshed;
}

function deleteBirthdayArtifacts(database, birthday) {
  for (const eventId of [birthday.calendar_event_id, birthday.name_day_calendar_event_id]) {
    if (!eventId) continue;
    database.prepare(`
      DELETE FROM reminders
      WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?
    `).run(eventId, birthday.created_by);
    deleteCalendarEvent(database, eventId);
  }
}

/**
 * Betitelt alle vorhandenen Geburtstags-Termine in der aktuellen Datensprache des
 * Haushalts neu.
 *
 * Nötig beim Wechsel der Sprache: die Titel stehen als Text in calendar_events,
 * ein Umschalten allein ändert die Bestandszeilen nicht. Ohne diesen Lauf würde
 * der Haushalt bis zum nächsten Geburtstags-Sync eine Mischung aus alter und
 * neuer Sprache sehen - und in externen Kalendern noch länger.
 *
 * Ein umbenannter Termin, der bereits beim Provider liegt, wird für den Push
 * vorgemerkt. Ohne das bliebe genau der Kanal englisch, um den es hier geht:
 * `title` und `description` stehen in MIRRORED_FIELDS, aber der Sync holt sich
 * seine Arbeit ausschließlich über `outbound_dirty` (pendingUpdates in
 * server/services/calendar-outbound/queue.js). Geburtstags-Termine landen dort, weil
 * der Apple-Sync jedes lokale Event ohne Kalenderzuordnung hochlädt und die
 * Zeile danach auf `external_source = 'apple'` stellt.
 *
 * Der Marker geht über markInlineOutbound mit der übergebenen Connection.
 *
 * @param {object} database
 * @returns {number} Zahl der tatsächlich geänderten Termine
 */
function retitleBirthdayEvents(database) {
  const { locale, dateFormat } = resolveHouseholdFormats(database);
  const rows = database.prepare(`
    SELECT b.name, b.birth_date, b.year_unknown, b.kind AS entry_kind, 'birthday' AS event_kind,
           e.id, e.title, e.description, e.external_source, e.external_calendar_id, e.caldav_account_id
    FROM birthdays b
    JOIN calendar_events e ON e.id = b.calendar_event_id
    UNION ALL
    SELECT b.name, NULL AS birth_date, 0 AS year_unknown, b.kind AS entry_kind, 'name_day' AS event_kind,
           e.id, e.title, e.description, e.external_source, e.external_calendar_id, e.caldav_account_id
    FROM birthdays b
    JOIN calendar_events e ON e.id = b.name_day_calendar_event_id
  `).all();

  const update = database.prepare(
    'UPDATE calendar_events SET title = ?, description = ? WHERE id = ?'
  );

  let changed = 0;
  for (const row of rows) {
    const entryKind = normalizeYearlyDayKind(row.entry_kind);
    const title = row.event_kind === 'name_day'
      ? nameDayEventTitle(row.name, locale)
      : eventTitle(row.name, locale, entryKind);
    const description = row.event_kind === 'name_day'
      ? nameDayEventDescription(row.name, locale)
      : eventDescription(row.name, row.birth_date, locale, dateFormat, row.year_unknown === 1, entryKind);
    if (title === row.title && description === (row.description ?? null)) continue;

    update.run(title, description, row.id);
    changed++;

    // Vormerken über den geteilten Marker (#1860): er lässt einen CalDAV-Termin
    // ohne Konto in Ruhe, der sonst nie gesendet würde. Kein Reset auf 0 - ein
    // anderer Grund für einen ausstehenden Push bleibt bestehen.
    markInlineOutbound(database, row);
  }
  return changed;
}

/**
 * `database` ist hier NICHT Beiwerk: `next_birthday` und `days_until` sind
 * Kalendertage, und welcher Tag heute ist, weiss nur die Haushaltszone - die
 * steht in sync_config (#829). Ohne Verbindung bliebe es beim Rueckfall auf die
 * Umgebung, und die Uebersicht zaehlte westlich von UTC abends einen Tag zu wenig.
 */
// A list passes `today` in, so the household time zone is read once for all rows.
function hydrateBirthday(database, row, from = new Date(), today = todayKey(database, from)) {
  const next_birthday = occurrenceDate(row, today);
  return {
    ...row,
    next_birthday,
    // A lunar birthday carries no birth year (year_unknown is forced to 1
    // server-side, #2759), so `next_age` is null the same way it already is
    // for any other yearless birthday.
    next_age: row.year_unknown === 1 ? null : parseInt(next_birthday.slice(0, 4), 10) - parseInt(String(row.birth_date).slice(0, 4), 10),
    days_until: daysBetweenDateKeys(next_birthday, today),
    next_name_day: row.name_day ? nextNameDayDate(row.name_day, today) : null,
    name_day_days_until: row.name_day ? daysUntilNameDay(row.name_day, today) : null,
  };
}

function hydrateBirthdayOccurrences(database, row, from = new Date()) {
  const birthday = hydrateBirthday(database, row, from);
  const kind = normalizeYearlyDayKind(row.kind);
  const occurrences = [{
    ...birthday,
    kind,
    next_date: birthday.next_birthday,
  }];
  if (isBirthdayKind(kind) && birthday.name_day && birthday.next_name_day) {
    occurrences.push({
      ...birthday,
      kind: 'name_day',
      next_date: birthday.next_name_day,
      days_until: birthday.name_day_days_until,
      next_age: null,
    });
  }
  return occurrences;
}

/**
 * Die AUSSTEHENDEN Erinnerungen an die Geburtstags-Termine dieses Nutzers
 * abraeumen (#1279). Nur ausstehende: eine zugestellte oder weggewischte Zeile
 * bleibt stehen, damit der naechste Lauf nach dem Wiedereinschalten sie als
 * "schon erledigt" wiederfindet (syncBirthdayReminder sucht nach demselben
 * remind_at) statt dieselbe Meldung ein zweites Mal anzulegen.
 */
function clearPendingBirthdayReminders(database, userId) {
  database.prepare(`
    DELETE FROM reminders
    WHERE entity_type = 'event' AND created_by = ? AND dismissed = 0 AND pushed_at IS NULL
      AND entity_id IN (
        SELECT calendar_event_id FROM birthdays
        WHERE created_by = ? AND calendar_event_id IS NOT NULL
        UNION
        SELECT name_day_calendar_event_id FROM birthdays
        WHERE created_by = ? AND name_day_calendar_event_id IS NOT NULL
      )
  `).run(userId, userId, userId);
}

function syncAllBirthdayReminders(database, userId, from = new Date()) {
  // HAUSHALTSWEIT ABGESCHALTET HEISST: DIESES MODUL GIBT ES HIER NICHT (#1279).
  // Gleiche Bauart wie Vorrat, Schichtplan und Muell: der Lauf ueberspringt und
  // raeumt seine ausstehenden Zeilen ab, der erste Lauf nach dem
  // Wiedereinschalten legt sie neu an. Geburtstags-Erinnerungen laufen als
  // `event`, die Karte in reminder-origins.js saehe darin den Kalender - der
  // Schalter `birthdays` erreicht sie nur hier und in der Ausnahme dort.
  // Die Kalendertermine selbst bleiben unangetastet: jaehrlich wiederkehrend,
  // zieht an ihnen nichts nach, solange niemand den Geburtstag bearbeitet.
  if (householdDisabledModules(database).has('birthdays')) {
    clearPendingBirthdayReminders(database, userId);
    return;
  }
  const birthdays = database.prepare(`
    SELECT * FROM birthdays WHERE created_by = ? ORDER BY birth_date ASC
  `).all(userId);
  const run = syncRun(database, from);
  run.preload(birthdays, userId);
  birthdays.forEach((birthday) => syncBirthdayArtifacts(database, birthday, from, run));
}

/**
 * WANN EIN KONTAKT SCHON EINEN GEBURTSTAG HAT (#2214). Zwei Wege fuehren
 * dorthin: der Import oder der Geburtstag-Dialog verknuepfen ueber
 * `birthdays.contact_id` (Migration 90), und der Kontakt eines
 * Haushaltsmitglieds teilt sich mit dessen Profil-Geburtstag das Konto
 * (`family_user_id`, beide von `syncFamilyMemberArtifacts` angelegt). Der
 * zweite Weg fehlte bis hierher: der Kontakt des Mitglieds bot "Zu
 * Geburtstagen hinzufuegen" an, der Import nannte ihn neu und legte einen
 * zweiten Geburtstag fuer denselben Menschen an.
 *
 * EIN Ausdruck fuer alle Leser (Kontaktansicht, Kandidaten, Import,
 * Verknuepfen), damit keiner von ihnen den zweiten Weg wieder vergisst.
 * `b` ist die Geburtstagszeile, `alias` die Kontaktzeile.
 * @param {string} alias  Tabellenalias des Kontakts in der umgebenden Abfrage
 * @returns {string} SQL-Bedingung
 */
function contactBirthdayMatch(alias) {
  return `(b.kind = 'birthday' AND (b.contact_id = ${alias}.id OR (${alias}.family_user_id IS NOT NULL AND b.family_user_id = ${alias}.family_user_id)))`;
}

/**
 * Liefert Kontakte als Import-Kandidaten für Geburtstage. Kontakte, die ein
 * Haushaltsmitglied im Housekeeping repräsentieren, werden ausgeschlossen (wie
 * GET /contacts). Kandidaten werden nach "mit Geburtstag" (importierbar) und
 * "ohne Geburtstag" (nur zur Information, manuell zu ergänzen) getrennt.
 *
 * `already_imported` markiert Kontakte, die schon einen Geburtstag haben
 * (haushaltsweit, nicht pro Nutzer): über birthdays.contact_id oder, beim
 * Kontakt eines Haushaltsmitglieds, dessen Profil-Geburtstag
 * (`contactBirthdayMatch`, #2214).
 *
 * @param {object} database
 * @returns {{ withBirthday: Array<{id:number,name:string,birthday:string,birthday_year_unknown:boolean,already_imported:boolean}>, withoutBirthday: Array<{id:number,name:string,already_imported:boolean}> }}
 */
function linkSuggestionFields(database, contact) {
  const hit = birthdayLinkSuggestion(database, contact);
  if (!hit) return {};
  const name = hit.name ?? database.prepare('SELECT name FROM birthdays WHERE id = ?').get(hit.id)?.name ?? null;
  return { suggested_birthday_id: hit.id, suggested_birthday_name: name };
}

function listBirthdayImportCandidates(database) {
  const rows = database.prepare(`
    SELECT c.id, ${CONTACT_NAME_COLUMNS}, c.birthday, c.birthday_year_unknown,
           EXISTS(SELECT 1 FROM birthdays b WHERE ${contactBirthdayMatch('c')}) AS already_imported
    FROM contacts c
    WHERE NOT EXISTS (
      SELECT 1 FROM housekeeping_workers hw WHERE hw.user_id = c.family_user_id
    )
    ORDER BY c.name COLLATE NOCASE ASC
  `).all();

  // Only the shown name follows the household's order (#3791); the suggestion
  // below compares the stored one.
  const names = contactNamer(database);
  const withBirthday = [];
  const withoutBirthday = [];
  for (const r of rows) {
    if (birthdayFromContact(r)) {
      withBirthday.push({
        id: r.id,
        name: names.shown(r),
        birthday: r.birthday,
        // Der Kontakt kennt nur Tag und Monat (#2095): die Liste zeigt das Jahr
        // nicht, der Import uebernimmt die Marke.
        birthday_year_unknown: r.birthday_year_unknown === 1,
        already_imported: r.already_imported === 1,
        // Gibt es den Menschen schon als Geburtstag (gleicher Name oder Tag),
        // fragt die Zeile "Mit X verknuepfen?" statt still eine zweite
        // anzulegen (R23, G5-P2).
        ...(r.already_imported === 1 ? {} : linkSuggestionFields(database, r)),
      });
    } else {
      // Auch ohne Datum verknuepfbar (R22, D7: der Geburtstag-Dialog bietet
      // jeden Kontakt an, der noch keinen Eintrag traegt).
      withoutBirthday.push({ id: r.id, name: names.shown(r), already_imported: r.already_imported === 1 });
    }
  }
  return { withBirthday: names.sorted(withBirthday, 'name'), withoutBirthday: names.sorted(withoutBirthday, 'name') };
}

/**
 * Importiert ausgewählte Kontakte als Geburtstage und erzeugt die zugehörigen
 * Kalender-/Reminder-Artefakte über den bestehenden Sync-Pfad.
 *
 * Idempotent: Kontakte ohne verwertbares Geburtsdatum, unbekannte IDs und
 * bereits gekoppelte Kontakte werden übersprungen. Der partielle Unique-Index
 * auf birthdays.contact_id ist die DB-seitige Absicherung.
 *
 * Das Kontaktfoto wird bewusst NICHT übernommen: contacts.photo ist rohes
 * vCard-Base64, birthdays.photo_data erwartet dagegen eine Data-URL.
 *
 * @param {object} database
 * @param {Array<number|string>} contactIds
 * @param {number} userId  created_by der neuen Geburtstage
 * @param {Date}   from
 * @returns {{ imported: number, skipped: number }}
 */
function importBirthdaysFromContacts(database, contactIds, userId, from = new Date()) {
  let imported = 0;
  let skipped = 0;

  const getContact = database.prepare('SELECT id, name, birthday, birthday_year_unknown FROM contacts WHERE id = ?');
  // Auch der Profil-Geburtstag eines Mitglieds zaehlt (#2214): sonst entstuende
  // fuer dieselbe Person eine zweite Zeile samt Kalendereintrag.
  const alreadyLinked = database.prepare(`
    SELECT 1 FROM contacts c JOIN birthdays b ON ${contactBirthdayMatch('c')} WHERE c.id = ?
  `);
  const insert = database.prepare(`
    INSERT INTO birthdays (name, birth_date, year_unknown, created_by, contact_id, reminder_offset, date_follows_contact)
    VALUES (?, ?, ?, ?, ?, NULL, 1)
  `);
  const load = database.prepare('SELECT * FROM birthdays WHERE id = ?');

  for (const rawId of contactIds) {
    const id = parseInt(rawId, 10);
    if (!Number.isInteger(id)) { skipped++; continue; }

    const contact = getContact.get(id);
    const date = contact && birthdayFromContact(contact);
    if (!date) { skipped++; continue; }
    if (alreadyLinked.get(id)) { skipped++; continue; }

    // "Jahr unbekannt" geht mit (#2095).
    const newId = insert.run(contact.name, date.birthDate, date.yearUnknown, userId, id).lastInsertRowid;
    syncBirthdayArtifacts(database, load.get(newId), from);
    imported++;
  }

  return { imported, skipped };
}

/**
 * DER GLEICHE NAME (Critique R22, D7). Ein Geburtstag und ein Kontakt, die
 * gleich heissen und nicht verknuepft sind, bekommen auf BEIDEN Seiten den
 * ruhigen Hinweis "heisst genauso" mit "Verknuepfen". Damit beide Seiten
 * dasselbe Paar sehen, vergleichen sie mit EINEM Schluessel - hier, in JS.
 *
 * Bis hierher rechnete der Geburtstag den Kontaktnamen in SQL (`lower(trim())`)
 * und seinen eigenen in JS (`trim().toLowerCase()`). SQLite senkt nur ASCII:
 * "Özlem" blieb "Özlem", JS machte "özlem" daraus, und der Hinweis fehlte
 * genau bei Namen mit Umlaut oder Akzent am Anfang. NFC dazu, damit ein
 * zerlegt gespeichertes "é" (CardDAV) dem getippten gleicht.
 * @param {unknown} name
 * @returns {string}
 */
function sameNameKey(name) {
  return String(name ?? '').normalize('NFC').trim().toLowerCase();
}

/**
 * Der eine unverknuepfte Geburtstag, der so heisst wie ein Kontakt - die
 * Gegenrichtung zu `suggested_contact_id` (routes/birthdays.js). Gezaehlt
 * werden wie dort nur Eintraege ohne Verknuepfung und keine
 * Mitglieder-Geburtstage (die haengen am Konto, nicht an einem Kontakt). Zwei
 * gleichnamige Geburtstage sind eine Frage, kein Vorschlag: dann `null`.
 * @param {import('better-sqlite3').Database} database
 * @param {unknown} name  der Name des Kontakts
 * @returns {number|null}
 */
function sameNameBirthdayId(database, name) {
  const key = sameNameKey(name);
  if (!key) return null;
  const rows = database.prepare("SELECT id, name FROM birthdays WHERE kind = 'birthday' AND contact_id IS NULL AND family_user_id IS NULL").all();
  const hits = rows.filter((row) => sameNameKey(row.name) === key);
  return hits.length === 1 ? hits[0].id : null;
}

/**
 * DER GLEICHE TAG (Critique R23, G5-P2; Ulas 25.10.). Heisst der Kontakt
 * anders als der Geburtstag ("Tante Ingrid" gegen "Ingrid Mueller"), fand der
 * Namensschluessel nichts, und "Hinzufuegen" oder der Import legten still eine
 * zweite Zeile fuer denselben Menschen an. Jetzt fragt die Seite "Mit X
 * verknuepfen?", wenn GENAU EIN unverknuepfter Geburtstag (kein
 * Mitglieder-Geburtstag) auf denselben Tag faellt. Ein Vorschlag, kein
 * Riegel: Zwillinge teilen das Datum, der Import bleibt moeglich.
 *
 * Gleich heisst: Monat und Tag gleich, und das Jahr gleich, sobald beide eins
 * kennen. Ein Platzhalterjahr (2000 im Geburtstag, 1604 aus alten vCards) ist
 * kein Jahr.
 * @param {import('better-sqlite3').Database} database
 * @param {{birthday?: unknown, birthday_year_unknown?: unknown}} contact
 * @returns {{id: number, name: string}|null}
 */
function sameDateBirthday(database, contact) {
  const mine = birthDayParts(contact?.birthday, contact?.birthday_year_unknown === 1 || contact?.birthday_year_unknown === true);
  if (!mine) return null;
  const rows = database.prepare("SELECT id, name, birth_date, year_unknown FROM birthdays WHERE kind = 'birthday' AND contact_id IS NULL AND family_user_id IS NULL").all();
  const hits = rows.filter((row) => {
    const theirs = birthDayParts(row.birth_date, row.year_unknown === 1);
    return theirs && theirs.monthDay === mine.monthDay
      && (theirs.year === null || mine.year === null || theirs.year === mine.year);
  });
  return hits.length === 1 ? { id: hits[0].id, name: hits[0].name } : null;
}

/** `YYYY-MM-DD` in Monat-Tag und Jahr (null = unbekannt); Unlesbares ist null. */
function birthDayParts(date, yearUnknown) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date ?? '').trim());
  if (!m) return null;
  const year = yearUnknown || m[1] === '1604' ? null : m[1];
  return { monthDay: `${m[2]}-${m[3]}`, year };
}

/**
 * Puts the count of years into the titles of reminders of anniversaries, memorial days and other
 * yearly days: the count of the day each reminder is for (#3789). Changes the rows in place.
 * A failure is logged and leaves the titles as stored: it must not hold back a reminder.
 * @param {any} database
 * @param {any[]} rows
 * @returns {any[]}
 */
function withYearlyDayCounts(database, rows) {
  try {
    addYearlyDayCounts(database, rows);
  } catch (err) {
    log.error('Counting the years of yearly days failed:', err instanceof Error ? err.message : err);
  }
  return rows;
}

/**
 * The yearly day that is exactly the lead time of the entry after the reminder, or null. With a lead
 * of a year or more it is not the next one (#4107). Only for the reminder of the entry itself, which
 * belongs to whoever created it: another member's reminder has a lead of its own.
 * @param {any} day
 * @param {any} row
 * @param {string} zone
 */
function dayOfOwnReminder(day, row, zone) {
  if ((row.assigned_from ?? row.created_by) !== day.created_by) return null;
  const due = new Date(row.remind_at).getTime() + getOffsetMinutes(day) * 60000;
  const date = Number.isNaN(due) ? null : utcToWall(new Date(due).toISOString(), zone)?.date;
  return date && nextBirthdayDate(day.birth_date, date) === date ? date : null;
}

/** @param {any} database @param {any[]} rows */
function addYearlyDayCounts(database, rows) {
  const ids = rows.filter((row) => row.entity_type === 'event').map((row) => row.entity_id);
  if (ids.length === 0) return;
  const list = sqlInList(ids);
  const days = new Map(database.prepare(`
    SELECT calendar_event_id, created_by, name, birth_date, kind, reminder_offset, reminder_custom_amount, reminder_custom_unit FROM birthdays
     WHERE kind != 'birthday' AND year_unknown = 0 AND calendar_event_id IN (${list.sql})
  `).all(list.param).map((/** @type {any} */ day) => [day.calendar_event_id, day]));
  if (days.size === 0) return;
  const { locale } = resolveHouseholdFormats(database);
  const zone = householdTimeZone(database);
  for (const row of rows) {
    const day = row.entity_type === 'event' ? days.get(row.entity_id) : null;
    const from = day && (dayOfOwnReminder(day, row, zone) ?? utcToWall(row.remind_at, zone)?.date);
    if (from) row.entity_title = eventTitle(day.name, locale, day.kind, nextBirthdayAge(day.birth_date, from));
  }
}

/**
 * Der eine Verknuepfungs-Vorschlag fuer einen Kontakt: zuerst der Name (R22),
 * sonst der Tag (R23). `by` sagt der Seite, welcher Satz passt.
 * @returns {{id: number, name: string|null, by: 'name'|'date'}|null}
 */
function birthdayLinkSuggestion(database, contact) {
  const byName = sameNameBirthdayId(database, contact?.name);
  if (byName) return { id: byName, name: null, by: 'name' };
  const byDate = sameDateBirthday(database, contact);
  return byDate ? { ...byDate, by: 'date' } : null;
}

export {
  BIRTHDAY_COLOR,
  BIRTHDAY_RRULE,
  YEAR_UNKNOWN_PLACEHOLDER,
  birthDateInput,
  birthdayReminderAt,
  daysUntilBirthday,
  daysUntilNameDay,
  deleteBirthdayArtifacts,
  eventDescription,
  eventTitle,
  hydrateBirthday,
  hydrateBirthdayOccurrences,
  importBirthdaysFromContacts,
  followContactBirthday,
  endFollowOnContradictingDate,
  withoutFollowMarker,
  listBirthdayImportCandidates,
  lunarPlaceholderBirthDate,
  occurrenceDate,
  nextBirthdayAge,
  nextBirthdayDate,
  nameDayEventTitle,
  nextNameDayDate,
  placeholderBirthDate,
  retitleBirthdayEvents,
  birthdayLinkSuggestion,
  contactBirthdayMatch,
  sameDateBirthday,
  sameNameBirthdayId,
  sameNameKey,
  syncAllBirthdayReminders,
  syncBirthdayArtifacts,
  validateYearUnknown,
  withYearlyDayCounts,
};
