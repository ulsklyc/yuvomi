import express from 'express';
import birthdayFeedRouter from './birthday-feed.js';
import * as db from '../db.js';
import { withTx } from '../db/tx.ts';
import { CONTACT_NAME_COLUMNS, contactNamer } from '../services/contact-names.ts';
import { validateRequest } from '../api/validate-request.ts';
import { collectErrors, date as validateDate, oneOf, str, MAX_TEXT, MAX_TITLE } from '../api/formats.ts';
import { dataUrlContentMatches } from '../utils/file-signature.js';
import { todayKey } from '../utils/timezone.js';
import { mayChangeRecord, mayReadModule, sendNotOwner } from '../authorize/index.ts';
import { memberOrderSql, newNonMembers, nonMemberMessage } from '../services/household-members.js';
import { personAvatarUrlSql } from '../services/person-avatar.js';
import {
  deleteBirthdayArtifacts,
  hydrateBirthday,
  syncBirthdayArtifacts,
  syncAllBirthdayReminders,
  listBirthdayImportCandidates,
  importBirthdaysFromContacts,
  placeholderBirthDate,
  birthDateInput,
  validateYearUnknown,
  sameNameKey,
  contactBirthdayMatch,
  withoutFollowMarker,
  assignBirthdayEvent,
  lunarPlaceholderBirthDate,
} from '../services/birthdays.js';
import { isBirthdayKind, normalizeYearlyDayKind } from '../../public/shared/yearly-day-kinds.ts';

const router = express.Router();
router.use('/feed', birthdayFeedRouter);
const MAX_PHOTO_LENGTH = 6_990_507; // ~5 MB raw image in base64
const PHOTO_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

function validatePhotoData(val) {
  if (val === undefined) return { value: undefined, error: null };
  if (val === null || val === '') return { value: null, error: null };
  const s = String(val).trim();
  if (s.length > MAX_PHOTO_LENGTH) return { value: null, error: 'Profile picture is too large.' };
  if (!PHOTO_RE.test(s)) return { value: null, error: 'Profile picture must be a valid image data URL.' };
  // Der Regex prueft die Deklaration, diese Zeile den Inhalt (#937).
  if (!dataUrlContentMatches(s)) return { value: null, error: 'Profile picture content does not match its image type.' };
  return { value: s, error: null };
}

function validateNameDay(val) {
  if (val === undefined) return { value: undefined, error: null };
  if (val === null || val === '') return { value: null, error: null };
  const value = String(val).trim();
  const match = /^(\d{2})-(\d{2})$/.exec(value);
  if (!match) return { value: null, error: 'Name day must use MM-DD.' };
  const month = Number(match[1]);
  const day = Number(match[2]);
  const candidate = new Date(Date.UTC(2000, month - 1, day));
  if (candidate.getUTCMonth() !== month - 1 || candidate.getUTCDate() !== day) {
    return { value: null, error: 'Name day must be a valid month and day.' };
  }
  return { value, error: null };
}

/**
 * DAS LUNARE DATUM (农历, #2759). `is_lunar` schaltet einen Geburtstag auf den
 * Mondkalender um: Monat (1-12), Tag (1-30) und ein Schaltmonats-Haken statt
 * eines Gregorianischen Datums. Nur fuer `kind = 'birthday'` - wie der
 * Namenstag, den dieselbe Regel schon kennt.
 *
 * `undefined` laesst den Bestand stehen (PUT ohne das Feld); `false`/`0`
 * schaltet zurueck auf Gregorianisch, ohne Monat/Tag zu verlangen - der
 * Aufrufer raeumt `lunar_month`/`lunar_day`/`lunar_leap` dann selbst ab.
 * @param {unknown} rawIsLunar
 * @param {unknown} rawMonth
 * @param {unknown} rawDay
 * @param {unknown} rawLeap
 * @param {string} kind
 */
function validateLunarFields(rawIsLunar, rawMonth, rawDay, rawLeap, kind) {
  if (rawIsLunar === undefined) return { value: undefined, error: null };
  if (rawIsLunar !== true && rawIsLunar !== false && rawIsLunar !== 1 && rawIsLunar !== 0) {
    return { value: null, error: 'is_lunar must be a boolean.' };
  }
  const isLunar = rawIsLunar === true || rawIsLunar === 1;
  if (!isLunar) return { value: { isLunar: false }, error: null };
  if (!isBirthdayKind(kind)) return { value: null, error: 'Lunar date is only supported for birthdays.' };
  const month = wholeNumber(rawMonth);
  const day = wholeNumber(rawDay);
  if (month === null || month < 1 || month > 12) return { value: null, error: 'Lunar month must be a whole number from 1 to 12.' };
  if (day === null || day < 1 || day > 30) return { value: null, error: 'Lunar day must be a whole number from 1 to 30.' };
  const leap = rawLeap === true || rawLeap === 1;
  return { value: { isLunar: true, month, day, leap }, error: null };
}

/**
 * DIE ERINNERUNG EINES GEBURTSTAGS: drei Felder, die der Server bis hierher
 * ungeprueft schrieb - negative Zahlen, Kommazahlen, Freitext.
 *
 * `reminder_offset` ist Text und traegt eine von vier Formen, so wie
 * `getOffsetMinutes()` und `syncBirthdayCalendarEvent()` in
 * server/services/birthdays.js sie lesen: `''` = keine Erinnerung und kein
 * Termin, `null` = am Tag selbst, `'custom'` = Anzahl und Einheit, sonst ganze
 * Minuten vor 12:00. Neue Minutenwerte muessen ganz und ab 0 sein: ein
 * negativer Wert erinnert NACH dem Mittag, und das bietet kein Editor an.
 * Obergrenze ist die groesste Angabe, die die eigene Angabe ausdruecken kann
 * (999 Wochen) - eine Vorgabe soll nicht weiter reichen als der Weg daneben.
 *
 * `reminder_custom_amount` ist 1-999 wie das Zahlenfeld im Editor
 * (`min="1" max="999"`), `reminder_custom_unit` eine der vier Einheiten, die
 * `getOffsetMinutes()` kennt. Leer oder null heisst bei beiden „nicht gesetzt";
 * der Server rechnet dann mit 1 und Tagen, wie bisher.
 *
 * BESTANDSWERTE BLEIBEN SCHREIBBAR. Bis v1.6.5 bot der Editor '15', '60' und
 * '20160' an, und die API nahm jeden Wert. Ein Wert, der GENAU dem
 * gespeicherten entspricht, geht deshalb unveraendert durch: `PUT` mit einem
 * zurueckgeschickten Datensatz (GET, ein Feld aendern, PUT) scheitert nicht an
 * einem Feld, das niemand angefasst hat. Der Editor schickt die Erinnerung nur,
 * wenn sie sich geaendert hat (#1363) - dann aber alle drei Felder, auch die
 * verborgene Anzahl, die seit dem Oeffnen den gespeicherten Wert zeigt.
 */
const REMINDER_UNITS = ['minutes', 'hours', 'days', 'weeks'];
const MAX_REMINDER_AMOUNT = 999;
const MAX_REMINDER_MINUTES = MAX_REMINDER_AMOUNT * 10080;

function isStoredValue(val, stored) {
  return stored !== undefined && stored !== null && String(val) === String(stored);
}

/** Eine ganze Zahl ohne Vorzeichen, als Zahl oder als Ziffernfolge. */
function wholeNumber(val) {
  if (typeof val === 'number') return Number.isSafeInteger(val) && val >= 0 ? val : null;
  if (typeof val === 'string' && /^\d{1,9}$/.test(val)) return Number(val);
  return null;
}

function validateReminderOffset(val, stored) {
  if (val === undefined) return { value: undefined, error: null };
  if (val === null || val === '' || val === 'custom') return { value: val, error: null };
  if (isStoredValue(val, stored)) return { value: stored, error: null };
  const minutes = wholeNumber(val);
  if (minutes === null || minutes > MAX_REMINDER_MINUTES) {
    return {
      value: null,
      error: `Reminder must be empty, "custom" or whole minutes from 0 to ${MAX_REMINDER_MINUTES}.`,
    };
  }
  return { value: String(minutes), error: null };
}

function validateReminderAmount(val, stored) {
  if (val === undefined) return { value: undefined, error: null };
  if (val === null || val === '') return { value: null, error: null };
  if (isStoredValue(val, stored)) return { value: stored, error: null };
  const amount = wholeNumber(val);
  if (amount === null || amount < 1 || amount > MAX_REMINDER_AMOUNT) {
    return { value: null, error: `Custom reminder amount must be a whole number from 1 to ${MAX_REMINDER_AMOUNT}.` };
  }
  return { value: amount, error: null };
}

function validateReminderUnit(val, stored) {
  if (val === undefined) return { value: undefined, error: null };
  if (val === null || val === '') return { value: null, error: null };
  if (isStoredValue(val, stored)) return { value: stored, error: null };
  return oneOf(val, REMINDER_UNITS, 'Custom reminder unit');
}

function validateReminder(body, existing = {}) {
  return {
    offset: validateReminderOffset(body.reminder_offset, existing.reminder_offset),
    amount: validateReminderAmount(body.reminder_custom_amount, existing.reminder_custom_amount),
    unit: validateReminderUnit(body.reminder_custom_unit, existing.reminder_custom_unit),
  };
}

/**
 * EIN GEBURTSTAG BRINGT DIE IDENTITAET SEINES MITGLIEDS MIT.
 *
 * `SELECT *` liefert `family_user_id`, aber nicht die Farbe dahinter - und
 * damit stand jedes Haushaltsmitglied in der Geburtstagsliste auf derselben
 * neutralen Scheibe, waehrend dieselbe Person auf der Uebersicht, im Kalender,
 * in den Aufgaben und (seit v2.22.0) in den Kontakten ihre eigene Farbe traegt.
 * Die Uebersichtskachel hatte den Join laengst (dashboard.js), die Modulseite
 * nie - dieselbe Reichweiten-Luecke wie bei der Vollton-Kante im Kalender.
 *
 * EIN Select fuer alle drei Lesewege (Liste, Naechste, Einzelabruf), damit die
 * Luecke nicht an einem davon zurueckkommt.
 */
// `date_follows_contact` once more after `*`, and the later column wins: a deleted
// contact clears `contact_id` alone (SET NULL), and without a contact nothing is
// followed (#2124).
const BIRTHDAY_SELECT = `
  SELECT birthdays.*,
         (birthdays.contact_id IS NOT NULL AND birthdays.date_follows_contact = 1) AS date_follows_contact,
         u.display_name AS family_display_name,
         u.avatar_color AS family_avatar_color,
         u.avatar_data  AS family_avatar_data,
         (
           SELECT json_group_array(json_object(
             'id', p.id, 'display_name', p.display_name, 'color', p.avatar_color,
             'avatar_data', p.avatar_url
           ))
           FROM (
             SELECT u2.id, u2.display_name, u2.avatar_color,
                    ${personAvatarUrlSql('u2')} AS avatar_url
               FROM birthday_people bp
               JOIN users u2 ON u2.id = bp.user_id
              WHERE bp.birthday_id = birthdays.id
              ORDER BY ${memberOrderSql('u2')}
           ) p
         ) AS people_json
    FROM birthdays
    LEFT JOIN users u ON u.id = birthdays.family_user_id`;

/** @param {any} row */
function withBirthdayPeople(row) {
  if (!row) return row;
  const { people_json, ...rest } = row;
  let people = [];
  try { people = people_json ? JSON.parse(people_json) : []; } catch { people = []; }
  return { ...rest, people, person_ids: people.map((/** @type {{ id: number }} */ p) => p.id) };
}

/** @param {any} database @param {any} birthdayId */
function storedPersonIds(database, birthdayId) {
  return database.prepare('SELECT user_id FROM birthday_people WHERE birthday_id = ?')
    .all(birthdayId).map((/** @type {{ user_id: number }} */ r) => Number(r.user_id));
}

/**
 * `{ value }`, or `{ refusal }`: the body of the 400. The reasons stay literals,
 * so the reason registry (test-api.js) reads them where they are written.
 * @param {any} database @param {number[] | null | undefined} raw the schema checked its shape @param {number[]} [stored]
 */
function checkPersonIds(database, raw, stored = []) {
  if (raw === undefined) return { value: undefined };
  if (raw === null) return { value: [] };
  const ids = [...new Set(raw)];
  const exists = database.prepare('SELECT 1 FROM users WHERE id = ?');
  const unknown = ids.filter((id) => !exists.get(id));
  if (unknown.length) {
    return { refusal: { error: `Unknown user id: ${unknown.join(', ')}.`, code: 400, reason: 'birthday_person_not_found' } };
  }
  const strangers = newNonMembers(database, ids, { stored });
  if (strangers.length) {
    return { refusal: { error: nonMemberMessage(strangers), code: 400, reason: 'birthday_person_not_member' } };
  }
  return { value: ids };
}

/** @param {any} database @param {any} birthdayId @param {number[] | undefined} ids */
function replaceBirthdayPeople(database, birthdayId, ids) {
  if (ids === undefined) return;
  const removed = database.prepare('DELETE FROM birthday_people WHERE birthday_id = ?').run(birthdayId).changes;
  // The sync mirrors named people only, so taking the last one away empties the events here.
  if (removed && !ids.length) {
    const events = database.prepare('SELECT calendar_event_id, name_day_calendar_event_id FROM birthdays WHERE id = ?').get(birthdayId);
    for (const eventId of Object.values(events ?? {}).filter(Boolean)) assignBirthdayEvent(database, eventId, []);
  }
  const ins = database.prepare('INSERT OR IGNORE INTO birthday_people (birthday_id, user_id) VALUES (?, ?)');
  for (const userId of ids) ins.run(birthdayId, userId);
}

/**
 * The birthday of somebody else is changed and deleted like an event of theirs:
 * with `calendar_edit_others`. Own is what the account created, and the birthday
 * of the account itself.
 * @param {any} req @param {any} res @param {any} birthday
 */
function refuseForeignBirthday(req, res, birthday) {
  const me = Number(req.authUserId || req.session?.userId);
  const own = Number(birthday.created_by) === me || Number(birthday.family_user_id) === me;
  if (mayChangeRecord(db.get(), req, 'calendar_edit_others', own)) return false;
  sendNotOwner(res);
  return true;
}

function loadBirthday(id) {
  return db.get().prepare(`${BIRTHDAY_SELECT} WHERE birthdays.id = ?`).get(id);
}


function sortHydrated(rows) {
  const from = new Date();
  const today = todayKey(db.get(), from);
  return rows
    .map((row) => withBirthdayPeople(hydrateBirthday(db.get(), row, from, today)))
    .sort((a, b) => a.days_until - b.days_until || a.name.localeCompare(b.name));
}

/**
 * DER GEBURTSTAG UND SEIN KONTAKT (Critique R22, D7). Bis hierher entstand die
 * Verknuepfung (`birthdays.contact_id`, Migration 90) nur ueber den Import -
 * ein von Hand angelegter Geburtstag blieb fuer immer allein, auch wenn es
 * denselben Menschen im Adressbuch gab (Seed: "Onkel Mike Johnson" zweimal,
 * ohne Weg zueinander). POST und PUT nehmen `contact_id` jetzt an.
 *
 * Geprueft wird in dieser Reihenfolge:
 *   - `undefined` = Feld fehlt, nichts aendert sich; `null`/`''` loest die
 *     Verknuepfung (verraet nichts, braucht also kein Kontakte-Recht);
 *   - derselbe Wert, der schon gespeichert ist, geht durch (GET, ein Feld
 *     aendern, PUT - wie bei der Erinnerung);
 *   - ein MITGLIEDS-Geburtstag (`family_user_id`) haengt am Konto, nicht an
 *     einem Kontakt: 400;
 *   - wer Kontakte nicht lesen darf, erfuehre ueber das Ergebnis, welche ids
 *     es gibt: 403 wie beim Import (`contactsHidden`, Mischstelle);
 *   - der Kontakt muss sichtbar sein wie in GET /contacts (kein Kontakt einer
 *     Haushaltshilfe): sonst 400 `birthdays_selected_contact_not_found`;
 *   - traegt er schon einen anderen Geburtstag (auch den Profil-Geburtstag
 *     eines Mitglieds, #2214): 409 `birthdays_contact_linked`.
 *     Der eindeutige Index aus Migration 90 haelt dasselbe in der DB.
 *
 * KEIN await zwischen dieser Pruefung und dem Schreiben (CLAUDE.md): der
 * Treiber ist synchron, also kommt kein anderer Request dazwischen. Faengt der
 * Index trotzdem einen Doppelgriff (zweiter Prozess), wird daraus dieselbe 409
 * (`isContactLinkConflict`).
 *
 * Linking by hand never copies or follows a date: only the import sets
 * `date_follows_contact` (#2124).
 */
/**
 * @param {any} req
 * @param {any} raw
 * @param {any} [existing]
 * @param {any} [kind]
 */
function checkContactLink(req, raw, existing = null, kind = existing?.kind ?? 'birthday') {
  if (raw === undefined) return { value: undefined };
  if (raw === null || raw === '') return { value: null };
  const id = wholeNumber(raw);
  if (id === null || id < 1) return { refused: 'invalid' };
  if (existing && Number(existing.contact_id) === id) {
    if (!isBirthdayKind(kind) || isBirthdayKind(existing.kind)) return { value: id };
    const taken = db.get().prepare(`
      SELECT b.id FROM contacts c JOIN birthdays b ON ${contactBirthdayMatch('c')}
       WHERE c.id = ? AND b.id IS NOT ?
    `).get(id, existing.id);
    return taken ? { refused: 'taken' } : { value: id };
  }
  if (existing?.family_user_id) return { refused: 'member' };
  if (contactsHidden(req)) return { refused: 'hidden' };
  const contact = db.get().prepare(`
    SELECT c.id FROM contacts c
     WHERE c.id = ?
       AND NOT EXISTS (SELECT 1 FROM housekeeping_workers hw WHERE hw.user_id = c.family_user_id)
  `).get(id);
  if (!contact) return { refused: 'unknown' };
  // Only birthdays are unique per contact; other yearly days may share a contact (#3789).
  if (isBirthdayKind(kind)) {
    // Auch der Profil-Geburtstag eines Mitglieds belegt dessen Kontakt (#2214).
    const taken = db.get().prepare(`
      SELECT b.id FROM contacts c JOIN birthdays b ON ${contactBirthdayMatch('c')}
       WHERE c.id = ? AND b.id IS NOT ?
    `).get(id, existing?.id ?? null);
    if (taken) return { refused: 'taken' };
  }
  return { value: id };
}

/** Jede Absage mit ihrem eigenen, literalen Grund (test:api liest sie). */
function refuseContactLink(res, refused) {
  switch (refused) {
    case 'member':
      return res.status(400).json({ error: 'The birthday of a household member cannot be linked to a contact.', code: 400, reason: 'birthdays_member_not_linkable' });
    case 'hidden':
      return res.status(403).json({ error: 'Contact access is required to link a birthday to a contact.', code: 403, reason: 'cross_module_access' });
    case 'unknown':
      return res.status(400).json({ error: 'Contact not found.', code: 400, reason: 'birthdays_selected_contact_not_found' });
    case 'taken':
      return res.status(409).json({ error: 'This contact is already linked to another birthday.', code: 409, reason: 'birthdays_contact_linked' });
    default:
      return res.status(400).json({ error: 'contact_id must be a contact id or null.', code: 400 });
  }
}

/** Der eindeutige Index aus Migration 90 hat einen Doppelgriff gefangen. */
function isContactLinkConflict(err) {
  return err?.code === 'SQLITE_CONSTRAINT_UNIQUE' && /birthdays\.contact_id/.test(String(err.message));
}

/**
 * DER RUHIGE HINWEIS (D7): ein unverknuepfter Geburtstag, dessen Name genau
 * EINEM unverknuepften Kontakt gleicht, traegt `suggested_contact_id` - die
 * Seite bietet dort "Verknuepfen" an. Ein verknuepfter traegt `contact_name`,
 * damit der Dialog die Auswahl beschriften kann, bevor die Kandidaten geladen
 * sind. Ein Mitgliedskontakt mit Profil-Geburtstag gilt als verknuepft
 * (#2214) und wird keinem anderen vorgeschlagen. Beides nur fuer wer
 * Kontakte lesen darf (sonst verriete es das Adressbuch), nie fuer Mitglieder-Geburtstage, und der Vorschlag nur bei
 * eindeutigem Namen: zwei gleichnamige Kontakte sind eine Frage, die der
 * Dialog beantwortet, kein Vorschlag.
 */
function withContactLinks(req, birthdays) {
  if (contactsHidden(req)) return birthdays;
  const rows = db.get().prepare(`
    SELECT c.id, ${CONTACT_NAME_COLUMNS},
           EXISTS (SELECT 1 FROM birthdays b WHERE ${contactBirthdayMatch('c')}) AS linked
      FROM contacts c
     WHERE NOT EXISTS (SELECT 1 FROM housekeeping_workers hw WHERE hw.user_id = c.family_user_id)
  `).all();
  const namer = contactNamer(db.get());
  const names = new Map(rows.map((row) => [row.id, namer.shown(row)]));
  const byName = new Map();
  for (const row of rows) {
    if (row.linked) continue;
    // Ein Schluessel fuer beide Seiten (sameNameKey, services/birthdays.js).
    const key = sameNameKey(row.name);
    byName.set(key, byName.has(key) ? null : row.id);
  }
  return birthdays.map((b) => {
    if (b.contact_id) return names.has(b.contact_id) ? { ...b, contact_name: names.get(b.contact_id) } : b;
    if (b.family_user_id || !isBirthdayKind(b.kind)) return b;
    const id = byName.get(sameNameKey(b.name));
    return id ? { ...b, suggested_contact_id: id } : b;
  });
}

// Ein unerwarteter Fehler geht an den zentralen Fehlerhandler (#2810): 500 mit
// festem Satz. Ein `catch` steht nur, wo ein erwarteter Fehler seine eigene
// Antwort hat.
router.get('/', validateRequest(), (req, res) => {
  const userId = req.authUserId || req.session.userId;
  syncAllBirthdayReminders(db.get(), userId);

  // Spalten qualifiziert: seit dem Join auf `users` waere `name` mehrdeutig.
  let sql = `${BIRTHDAY_SELECT} WHERE 1=1`;
  const params = [];

  if (req.query.q) {
    sql += ' AND birthdays.name LIKE ?';
    params.push(`%${String(req.query.q).trim()}%`);
  }

  sql += ' ORDER BY birthdays.name COLLATE NOCASE ASC';

  const rows = db.get().prepare(sql).all(...params);
  res.json({ data: withContactLinks(req, sortHydrated(rows)) });
});

router.get('/upcoming', validateRequest(), (req, res) => {
  const userId = req.authUserId || req.session.userId;
  syncAllBirthdayReminders(db.get(), userId);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 5, 1), 50);
  const rows = db.get().prepare(`${BIRTHDAY_SELECT} ORDER BY birthdays.name COLLATE NOCASE ASC`).all();
  // The follow marker (#2124) is for the edit dialog, which reads the full list.
  res.json({ data: sortHydrated(rows).slice(0, limit).map(withoutFollowMarker) });
});

router.post('/', validateRequest(), (req, res) => {
  try {
    const vName = str(req.body.name, 'Name', { max: MAX_TITLE });
    const kind = normalizeYearlyDayKind(req.body.kind);
    const vLunar = validateLunarFields(req.body.is_lunar, req.body.lunar_month, req.body.lunar_day, req.body.lunar_leap, kind);
    const isLunar = vLunar.value?.isLunar === true;
    // A lunar birthday carries no birth year (#2759): day/month repeat every
    // year by themselves, there is nothing here for the client to send.
    // `year_unknown` is forced on and `birth_date` a placeholder, the same way
    // YEAR_UNKNOWN_PLACEHOLDER already works for a yearless Gregorian one.
    const vYearUnknown = isLunar ? { value: true, error: null } : validateYearUnknown(req.body.year_unknown, 'year_unknown');
    const vBirthDate = isLunar
      ? { value: lunarPlaceholderBirthDate(vLunar.value), error: null }
      : validateDate(birthDateInput(req.body.birth_date, vYearUnknown.value === true), 'Birth date', true);
    const vNotes = str(req.body.notes, 'Notes', { max: MAX_TEXT, required: false });
    const vPhoto = validatePhotoData(req.body.photo_data);
    const vNameDay = validateNameDay(req.body.name_day);
    const vReminder = validateReminder(req.body);
    const nameDayKindCheck = !isBirthdayKind(kind) && vNameDay.value
      ? { value: null, error: 'Name day is only supported for birthdays.' }
      : { value: null, error: null };
    const errors = collectErrors([vName, vLunar, vYearUnknown, vBirthDate, vNotes, vPhoto, vNameDay, nameDayKindCheck, ...Object.values(vReminder)]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
    const link = checkContactLink(req, req.body.contact_id, null, kind);
    if (link.refused) return refuseContactLink(res, link.refused);
    const people = checkPersonIds(db.get(), req.body.person_ids);
    if (people.refusal) return res.status(400).json(people.refusal);

    const synced = withTx(db.get(), () => {
      const result = db.get().prepare(`
        INSERT INTO birthdays (name, kind, birth_date, year_unknown, name_day, notes, photo_data, created_by, reminder_offset, reminder_custom_amount, reminder_custom_unit, contact_id, is_lunar, lunar_month, lunar_day, lunar_leap)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        vName.value,
        kind,
        vBirthDate.value,
        vYearUnknown.value ? 1 : 0,
        isBirthdayKind(kind) ? (vNameDay.value ?? null) : null,
        vNotes.value,
        vPhoto.value ?? null,
        req.authUserId || req.session.userId,
        vReminder.offset.value ?? null,
        vReminder.amount.value ?? null,
        vReminder.unit.value ?? null,
        link.value ?? null,
        isLunar ? 1 : 0,
        vLunar.value?.isLunar ? vLunar.value.month : null,
        vLunar.value?.isLunar ? vLunar.value.day : null,
        vLunar.value?.isLunar && vLunar.value.leap ? 1 : 0,
      );
      replaceBirthdayPeople(db.get(), result.lastInsertRowid, people.value ?? []);
      const birthday = loadBirthday(result.lastInsertRowid);
      return syncBirthdayArtifacts(db.get(), birthday);
    });
    res.status(201).json({ data: withBirthdayPeople(hydrateBirthday(db.get(), loadBirthday(synced.id))) });
  } catch (err) {
    if (isContactLinkConflict(err)) return refuseContactLink(res, 'taken');
    throw err;
  }
});


/**
 * Die beiden Import-Routen lesen aus KONTAKTEN, nicht aus Geburtstagen.
 *
 * DER PFAD SAGT `birthdays`, DER INHALT KOMMT AUS `contacts` - und der
 * Scope-Guard in server/index.js urteilt nur nach dem ersten Pfadsegment:
 * `moduleForPath('/birthdays')` ergibt `calendar`. Jedes Credential mit
 * `calendar:read` kam damit an die Kandidatenliste, und die zaehlt JEDEN
 * Kontakt des Haushalts mit Namen und Geburtsdatum auf, ohne
 * Sichtbarkeitsfilter. Gemeldet fuer das Wandtablett aus #1208 (Scopes:
 * dashboard, calendar, tasks, rewards, wetter - `contacts` ist NICHT dabei,
 * seine aufgeloesten Rechte melden `contacts: none`), aber die Luecke ist
 * aelter und trifft jedes gescopte API-Token genauso.
 *
 * `mayReadModule()` prueft beide Achsen in einem Aufruf - Token-Scopes UND
 * die Modulrechte der Rolle. Dieselbe Klasse Befund wie die Abo-URLs in
 * #1241 Runde 1 und wie #823: eine Mischstelle braucht ihre eigene Pruefung,
 * weil die Middleware am Pfad haengt.
 */
function contactsHidden(req) {
  return !mayReadModule(req, 'contacts');
}

router.get('/import/candidates', validateRequest(), (req, res) => {
  if (contactsHidden(req)) {
    return res.status(403).json({ error: 'Contact access is required to import birthdays.', code: 403, reason: 'cross_module_access' });
  }
  const data = listBirthdayImportCandidates(db.get());
  res.json({ data });
});

router.post('/import', validateRequest(), (req, res) => {
  // Schreibt Geburtstage, LIEST aber Kontakte: ohne diesen Riegel waere der
  // Umweg offen, sich die abgewiesene Liste ueber die angelegten
  // Geburtstagseintraege doch noch zusammenzusetzen.
  if (contactsHidden(req)) {
    return res.status(403).json({ error: 'Contact access is required to import birthdays.', code: 403, reason: 'cross_module_access' });
  }
  const userId = req.authUserId || req.session.userId;
  // 1 bis 500 ganze Zahlen: das Schema (BirthdayImportInput) prueft sie.
  const ids = req.body.contact_ids;
  const result = withTx(db.get(), () => importBirthdaysFromContacts(db.get(), ids, userId));
  res.status(201).json({ data: result });
});

router.put('/:id', validateRequest(), (req, res) => {
  try {
    const userId = req.authUserId || req.session.userId;
    const id = parseInt(req.params.id, 10);
    const existing = loadBirthday(id);
    if (!existing) return res.status(404).json({ error: 'Birthday not found.', code: 404, reason: 'birthdays_birthday_not_found' });
    if (refuseForeignBirthday(req, res, existing)) return;

    const nextKind = normalizeYearlyDayKind(req.body.kind ?? existing.kind);
    // The lunar fields go together (#2759), like the reminder triple: `is_lunar`
    // is what the client sends when any of them changes, never `lunar_month`/
    // `lunar_day`/`lunar_leap` alone. Left out, the stored lunar state stays -
    // unless the kind just left `birthday`, which turns it off the same way it
    // already clears `name_day` below.
    const vLunar = req.body.is_lunar !== undefined
      ? validateLunarFields(req.body.is_lunar, req.body.lunar_month, req.body.lunar_day, req.body.lunar_leap, nextKind)
      : { value: undefined, error: null };
    const isLunar = isBirthdayKind(nextKind) && (vLunar.value !== undefined ? vLunar.value?.isLunar === true : existing.is_lunar === 1);
    const lunarJustSet = isLunar && vLunar.value?.isLunar === true;
    // Fehlt `year_unknown`, bleibt die gespeicherte Marke. Wer sie abnimmt, muss
    // das Jahr mitschicken: sonst wuerde das Platzhalterjahr 2000 still zum
    // echten Geburtsjahr. Ein lunarer Geburtstag kennt kein Geburtsjahr
    // (#2759): er erzwingt "Jahr unbekannt" und ein Platzhalterdatum, so wie
    // das Anlegen es auch tut.
    const vYearUnknown = isLunar ? { value: true, error: null } : validateYearUnknown(req.body.year_unknown, 'year_unknown');
    const yearUnknown = isLunar ? true : (vYearUnknown.value ?? existing.year_unknown === 1);
    // null and '' name no date: they count as left out, the stored one stays.
    const sentDate = req.body.birth_date || undefined;
    const birthDate = isLunar
      ? (lunarJustSet && vLunar.value?.isLunar ? lunarPlaceholderBirthDate(vLunar.value) : undefined)
      : (sentDate !== undefined
        ? birthDateInput(sentDate, yearUnknown)
        : (yearUnknown && existing.year_unknown !== 1 ? placeholderBirthDate(existing.birth_date) : undefined));
    const checks = [];
    checks.push(vYearUnknown, vLunar);
    if (existing.family_user_id && !isBirthdayKind(nextKind)) {
      checks.push({ value: null, error: 'The birthday of a household member cannot change kind.' });
    }
    if (!isLunar && vYearUnknown.value === false && existing.year_unknown === 1 && sentDate === undefined) {
      checks.push({ value: null, error: 'Birth date with its year is required when year_unknown is turned off.' });
    }
    if (req.body.name !== undefined) checks.push(str(req.body.name, 'Name', { max: MAX_TITLE, required: false }));
    if (birthDate !== undefined) checks.push(validateDate(birthDate, 'Birth date'));
    if (req.body.notes !== undefined) checks.push(str(req.body.notes, 'Notes', { max: MAX_TEXT, required: false }));
    if (req.body.photo_data !== undefined) checks.push(validatePhotoData(req.body.photo_data));
    const vNameDay = req.body.name_day !== undefined ? validateNameDay(req.body.name_day) : { value: undefined, error: null };
    if (req.body.name_day !== undefined) checks.push(vNameDay);
    if (!isBirthdayKind(nextKind) && vNameDay.value) {
      checks.push({ value: null, error: 'Name day is only supported for birthdays.' });
    }
    const vReminder = validateReminder(req.body, existing);
    checks.push(...Object.values(vReminder));
    const errors = collectErrors(checks);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });
    const linkTarget = req.body.contact_id !== undefined
      ? req.body.contact_id
      : (nextKind !== normalizeYearlyDayKind(existing.kind) ? existing.contact_id : undefined);
    const link = checkContactLink(req, linkTarget, existing, nextKind);
    if (link.refused) return refuseContactLink(res, link.refused);
    const people = checkPersonIds(db.get(), req.body.person_ids, storedPersonIds(db.get(), id));
    if (people.refusal) return res.status(400).json(people.refusal);

    const vPhoto = req.body.photo_data !== undefined ? validatePhotoData(req.body.photo_data) : { value: undefined };

    // The date stops following the contact once it, the link, or the kind is
    // changed away from birthday here (#2124, #3789).
    const dateChanged = (birthDate !== undefined && birthDate !== existing.birth_date)
      || yearUnknown !== (existing.year_unknown === 1)
      || isLunar !== (existing.is_lunar === 1);
    const linkChanged = link.value !== undefined && link.value !== existing.contact_id;
    const follows = dateChanged || linkChanged || !isBirthdayKind(nextKind) ? 0 : existing.date_follows_contact;
    const nextNameDay = !isBirthdayKind(nextKind)
      ? null
      : (req.body.name_day !== undefined ? vNameDay.value : existing.name_day);

    withTx(db.get(), () => {
      db.get().prepare(`
        UPDATE birthdays
        SET name = COALESCE(?, name),
            kind = ?,
            birth_date = COALESCE(?, birth_date),
            year_unknown = ?,
            name_day = ?,
            notes = ?,
            photo_data = ?,
            reminder_offset = ?,
            reminder_custom_amount = ?,
            reminder_custom_unit = ?,
            contact_id = ?,
            date_follows_contact = ?,
            is_lunar = ?,
            lunar_month = ?,
            lunar_day = ?,
            lunar_leap = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
        WHERE id = ?
      `).run(
        req.body.name?.trim() ?? null,
        nextKind,
        birthDate ?? null,
        yearUnknown ? 1 : 0,
        nextNameDay,
        req.body.notes !== undefined ? (req.body.notes?.trim() || null) : existing.notes,
        req.body.photo_data !== undefined ? (vPhoto.value ?? null) : existing.photo_data,
        vReminder.offset.value !== undefined ? vReminder.offset.value : existing.reminder_offset,
        vReminder.amount.value !== undefined ? vReminder.amount.value : existing.reminder_custom_amount,
        vReminder.unit.value !== undefined ? vReminder.unit.value : existing.reminder_custom_unit,
        link.value !== undefined ? link.value : existing.contact_id,
        follows,
        isLunar ? 1 : 0,
        isLunar ? (lunarJustSet && vLunar.value?.isLunar ? vLunar.value.month : existing.lunar_month) : null,
        isLunar ? (lunarJustSet && vLunar.value?.isLunar ? vLunar.value.day : existing.lunar_day) : null,
        isLunar ? (lunarJustSet && vLunar.value?.isLunar ? (vLunar.value.leap ? 1 : 0) : existing.lunar_leap) : 0,
        id,
      );
      replaceBirthdayPeople(db.get(), id, people.value);
      const updated = loadBirthday(id);
      syncBirthdayArtifacts(db.get(), updated);
    });
    res.json({ data: withBirthdayPeople(hydrateBirthday(db.get(), loadBirthday(id))) });
  } catch (err) {
    if (isContactLinkConflict(err)) return refuseContactLink(res, 'taken');
    throw err;
  }
});

router.delete('/:id', validateRequest(), (req, res) => {
  const userId = req.authUserId || req.session.userId;
  const id = parseInt(req.params.id, 10);
  const existing = loadBirthday(id);
  if (!existing) return res.status(404).json({ error: 'Birthday not found.', code: 404, reason: 'birthdays_birthday_not_found' });
  if (refuseForeignBirthday(req, res, existing)) return;

  withTx(db.get(), () => {
    deleteBirthdayArtifacts(db.get(), existing);
    db.get().prepare('DELETE FROM birthdays WHERE id = ?').run(id);
  });

  res.status(204).end();
});

router.get('/meta/options', validateRequest(), (_req, res) => {
  res.json({ data: { photoMaxBytes: MAX_PHOTO_LENGTH, acceptedImageTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] } });
});

export default router;
