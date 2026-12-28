import test from 'node:test';
import { markupOf, litDocument } from './lit-markup.js';

/**
 * Der Kopf zeichnet sein Bild mit lit-html (draw): dafuer gilt dessen Dokument, nicht test/mini-dom.js.
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
function withLitDocument(fn) {
  const own = globalThis.document;
  globalThis.document = /** @type {Document} */ (/** @type {unknown} */ (litDocument));
  try { return fn(); } finally { globalThis.document = own; }
}
import assert from 'node:assert/strict';
import { getSupportedLocales } from '../public/i18n.js';
import { readdirSync } from 'node:fs';
import { globalHiddenRule } from './css-rules.js';
import { birthdayEditor } from './birthdays-harness.js';
import { select } from './fake-dom.js';
import { settle, withStage } from './overview-harness/stage.js';
import { BIRTHDAY_BADGE_DAYS } from '../public/utils/nav-badges.ts';
import { readFileSync } from './read-source.js';

const { draw } = await import('../public/utils/lit-draw.ts');
const birthdays = await import('../public/pages/birthdays/index.ts');
const { __test: calendar } = await import('../public/pages/calendar/index.ts');
const { localizeBirthdayEvent } = await import('../public/utils/birthday-event.ts');

test('person detail preselects the stored name-day month and day', () => {
  assert.equal(typeof birthdays.renderNameDayField, 'function');
  const html = markupOf(birthdays.renderNameDayField({ name_day: '05-24' }));
  assert.match(html, /id="bd-name-day-month"/);
  assert.match(html, /id="bd-name-day-day"/);
  assert.match(html, /value="05" selected/);
  assert.match(html, /value="24" selected/);
  assert.match(html, /id="bd-name-day-clear"/);
});

test('name-day selection produces canonical MM-DD or an empty value', () => {
  assert.equal(typeof birthdays.normalizeNameDaySelection, 'function');
  assert.deepEqual(
    birthdays.normalizeNameDaySelection('5', '3'),
    { value: '05-03', complete: true },
  );
  assert.deepEqual(
    birthdays.normalizeNameDaySelection('', ''),
    { value: null, complete: true },
  );
  assert.deepEqual(
    birthdays.normalizeNameDaySelection('05', ''),
    { value: null, complete: false },
  );
});

test('February offers 29 days, April 30 and January 31', () => {
  assert.equal(typeof birthdays.daysInNameDayMonth, 'function');
  assert.equal(birthdays.daysInNameDayMonth('02'), 29);
  assert.equal(birthdays.daysInNameDayMonth('04'), 30);
  assert.equal(birthdays.daysInNameDayMonth('01'), 31);
});

test('badge counts nearby birthdays and name days as separate occurrences', () => {
  assert.equal(typeof birthdays.countBirthdaysSoon, 'function');
  assert.equal(birthdays.countBirthdaysSoon([
    { days_until: 2, name_day_days_until: 1 },
    { days_until: 10, name_day_days_until: 3 },
    { days_until: 20, name_day_days_until: null },
  ]), 3);
});

test('loading the page sets the nav badge from the loaded birthdays', async () => {
  // updateBirthdayBadge (data.ts) feeds the sidebar count; a minimal nav records what it paints.
  /** @type {string[]} */
  const painted = [];
  const wrap = { appendChild: (/** @type {{ textContent: string }} */ badge) => painted.push(badge.textContent) };
  const navItem = {
    querySelector: (/** @type {string} */ sel) => (sel === '.nav-item__icon-wrap' ? wrap : null),
    querySelectorAll: () => [],
    setAttribute() {},
  };
  const scope = { querySelectorAll: (/** @type {string} */ sel) => (sel === '[data-route="/birthdays"]' ? [navItem] : []) };
  const ownDocument = globalThis.document;
  const g = /** @type {any} */ (globalThis);
  const ownApi = g.__apiStub;
  globalThis.document = /** @type {any} */ ({
    querySelectorAll: () => [scope],
    createElement: () => ({ setAttribute() {}, className: '', textContent: '' }),
  });
  g.__apiStub = { get: async () => ({ data: [
    { id: 1, name: 'A', days_until: 0, name_day_days_until: 2 },
    { id: 2, name: 'B', days_until: 30, name_day_days_until: null },
  ] }) };
  try {
    const { loadData } = await import('../public/pages/birthdays/data.ts');
    await loadData();
  } finally {
    globalThis.document = ownDocument;
    g.__apiStub = ownApi;
  }
  assert.deepEqual(painted, ['2'], 'birthday today and name day in two days: two occurrences');
});

test('badge cutoff: a birthday exactly BIRTHDAY_BADGE_DAYS away still counts, one day later not', () => {
  // The nav badge (data.ts, updateBirthdayBadge) and the /dashboard start count share this rule.
  assert.equal(birthdays.countBirthdaysSoon([{ days_until: BIRTHDAY_BADGE_DAYS, name_day_days_until: null }]), 1);
  assert.equal(birthdays.countBirthdaysSoon([{ days_until: null, name_day_days_until: BIRTHDAY_BADGE_DAYS }]), 1);
  assert.equal(birthdays.countBirthdaysSoon([
    { days_until: BIRTHDAY_BADGE_DAYS + 1, name_day_days_until: BIRTHDAY_BADGE_DAYS + 1 },
  ]), 0);
});

test('person list renders the name-day countdown, date and label after the birthday', () => {
  assert.equal(typeof birthdays.birthdayItemHtml, 'function');
  const html = markupOf(birthdays.birthdayItemHtml({
    id: 7,
    name: 'Jiří Pech',
    birth_date: '1989-12-18',
    next_birthday: '2026-12-18',
    next_age: 37,
    days_until: 108,
    name_day: '04-24',
    next_name_day: '2027-04-24',
    name_day_days_until: 235,
  }));

  assert.match(html, /birthday-item__meta--with-name-day/);
  // Seit R23 (D11) der Abstand aus utils/date-format.ts: Intl.RelativeTimeFormat
  // kennt die Pluralformen jeder Sprache, und jenseits eines Monats zaehlt es
  // grob wie die Uebersicht (235 Tage = "in 8 Monaten").
  assert.match(html, /in 8 Monaten/);
  assert.match(html, /2027-04-24/);
  assert.match(html, /birthdays\.celebratesNameDay/);
});

test('name-day list label exists in every supported locale', () => {
  const localeDir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(localeDir).filter((file) => file.endsWith('.json'));
  assert.equal(files.length, getSupportedLocales().length);
  for (const file of files) {
    const locale = JSON.parse(readFileSync(new URL(file, localeDir), 'utf8'));
    assert.equal(typeof locale.birthdays.celebratesNameDay, 'string', file);
    assert.ok(locale.birthdays.celebratesNameDay.trim(), file);
  }
});

test('calendar localizes name days differently from birthdays', () => {
  const localized = localizeBirthdayEvent({
    id: 17,
    birthday_name: 'Jiří',
    birthday_event_kind: 'name_day',
    title: 'stored title',
    description: 'stored description',
  });

  assert.match(localized.title, /^birthdays\.nameDayCalendarEventTitle/);
  assert.match(localized.description, /^birthdays\.nameDayCalendarEventDescription/);
  assert.doesNotMatch(localized.title, /^birthdays\.calendarEventTitle/);
});

test('calendar renders the generated name-day icon as a balloon', () => {
  assert.equal(calendar.eventIconName('balloon'), 'balloon');
  const html = calendar.eventIconHtml('balloon');
  assert.match(html, /event-icon--custom/);
  assert.match(html, /M18 8c0 4-3\.5 8-6 8s-6-4-6-8/);
  assert.doesNotMatch(html, /data-lucide/);
});

// Critique 2026-09-26: der Namenstag las "in 0 Tagen" und "in 1 Tagen" - die
// Heute/Morgen-Weiche stand nur im Geburtstags-Chip.
const nameDayRow = (days) => markupOf(birthdays.birthdayItemHtml({
  id: 8, name: 'Jana Nováková', birth_date: '1990-01-10', next_birthday: '2027-01-10', next_age: 37,
  days_until: 106, name_day: '09-26', next_name_day: '2026-09-26', name_day_days_until: days,
}));
const nameDayText = (html) => html.match(/<span class="birthday-item__name-day">([^<]*)</)?.[1] ?? '';

test('name-day countdown says today and tomorrow instead of "in 0/1 days"', () => {
  assert.match(nameDayText(nameDayRow(0)), /^common\.today · /);
  assert.match(nameDayText(nameDayRow(1)), /^common\.tomorrow · /);
  assert.match(nameDayText(nameDayRow(2)), /^in 2 Tagen · /);
});

test('R23/D11: der Abstand spricht wie die Uebersicht ("in 10 Tagen"), kein eigener Schluessel mehr', () => {
  const html = markupOf(birthdays.birthdayItemHtml({
    id: 9, name: 'Tom', birth_date: '1990-10-06', next_birthday: '2026-10-06', next_age: 36, days_until: 10,
  }));
  assert.match(html, /in 10 Tagen/);
  assert.doesNotMatch(html + nameDayRow(5), /birthdays\.inDays/);
  const localeDir = new URL('../public/locales/', import.meta.url);
  for (const file of readdirSync(localeDir).filter((f) => f.endsWith('.json'))) {
    const block = JSON.parse(readFileSync(new URL(file, localeDir), 'utf8')).birthdays;
    assert.equal(block.inDays, undefined, `${file}: birthdays.inDays ist ersetzt`);
  }
});

// Critique 2026-09-26 (P2-2): ein neuer Eintrag ohne Bild zeigte einen roten
// "Bild entfernen"-Knopf fuer ein Bild, das es nicht gibt, und ein "?" als
// Platzhalter, das wie eine Hilfe aussah.
test('photo preview without a name shows the camera glyph, not a question mark', () => {
  const draws = birthdays.__test.birthdayPreviewHtml;
  assert.equal(typeof draws, 'function');
  /** @param {string} name @param {string | null} photo */
  const preview = (name, photo) => markupOf(draws(name, photo));
  const empty = preview('', null);
  assert.match(empty, /data-lucide="camera"/);
  assert.doesNotMatch(empty, />\?</);
  assert.match(preview('Anna Berg', null), />AB</, 'a named entry keeps its initials');
  assert.match(preview('Anna Berg', 'data:image/png;base64,AAAA'), /<img /);
});

test('the remove-photo button exists only while there is a photo', async () => {
  /** @param {Record<string, unknown> | null} birthday */
  const removeButton = async (birthday) => {
    const editor = await birthdayEditor(birthday ? { mode: 'edit', birthday } : { mode: 'create' });
    assert.ok(editor, 'the editor opens');
    const [button] = select(editor.root, '#bd-remove-photo');
    assert.ok(button, 'the remove button is drawn');
    return button;
  };
  assert.ok((await removeButton(null)).hasAttribute('hidden'), 'rendered hidden without photo');
  const bd = { id: 9, name: 'Oma Erna', birth_date: '1950-04-03', photo_data: null };
  assert.ok((await removeButton(bd)).hasAttribute('hidden'), 'an entry without photo: hidden too');
  assert.ok(!(await removeButton({ ...bd, photo_data: 'data:image/png;base64,AAAA' })).hasAttribute('hidden'), 'with a photo it stands');
  // That it follows the photo state after removal and while typing, and where focus goes
  // after removing, is behaviour of the wired editor: test-module-readonly-ui.js,
  // 'Bild entfernen: der Fokus geht an "Bild waehlen", nicht an BODY' and
  // 'Bild entfernen: der Knopf folgt dem Bild, auch beim Tippen des Namens'.
  // display: inline-flex would beat the UA [hidden] - since R21 S9a the one
  // global rule in reset.css (D13) holds it, not one rule per class.
  assert.ok(globalHiddenRule(), 'display: inline-flex would beat the UA [hidden]');
});

// ── R10 L5: Geburtstage als Liste + Detail ────────────────────────────────

const BD = {
  id: 4, name: 'Onkel Mike', birth_date: '1985-11-02', next_birthday: '2026-11-02', next_age: 41,
  days_until: 36, notes: 'Bruder in Hamburg', name_day: null, reminder_offset: null,
};

test('Liste + Detail: jede Zeile ist fuer den Baustein waehlbar, der Hauptknopf ist ihr Fokusziel', () => {
  const html = markupOf(birthdays.birthdayItemHtml(BD));
  const article = html.match(/<article [^>]*>/)?.[0] ?? '';
  assert.match(article, /\bclass="list-row birthday-item [^"]*"/);
  assert.match(article, /\bdata-id="4"/);
  assert.match(article, /\bdata-md-id="4"/);
  const main = html.match(/<button [^>]*class="list-row__main list-row__main--interactive"[^>]*>/)?.[0] ?? '';
  assert.match(main, /\btype="button"/);
  assert.match(main, /\bdata-open="4"/);
  assert.match(main, /\bdata-md-focus\b/);
});

test('Liste + Detail: die Spalte nennt wann und wie alt, Datum, Notiz - und fuehrt Bild und Kennzahlen im Kopf (R18)', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  const restore = installMiniDom();
  try {
    const rows = birthdays.__test.birthdayPaneSections(BD);
    const byLabel = Object.fromEntries(rows.map((r) => [r.label, r]));
    // Seit R18 steht das Bild im KOPF der Ansicht (birthdayDetailHead), nicht
    // mehr als Zeile "Profilbild". Die Zeile gab es ohne Bild nicht, weil eine
    // Initialen-Scheibe kein Profilbild ist; der Kopf behauptet das nicht - er
    // zeigt die Person, als Bild oder als Monogramm wie die Kontaktkarte.
    assert.equal(byLabel['birthdays.photoLabel'], undefined, 'keine Zeile „Profilbild" mehr');
    // R19 (Critique 2026-10-16, "das Detail sagt dasselbe dreimal"): keine
    // Zeile "Wird in 36 Tagen 41 Jahre alt." mehr - Alter und Abstand stehen
    // im Kopf, das Datum als seine Unterzeile.
    assert.ok(!rows.some((r) => /birthdays\.ageNote/.test(String(r.value)) || r.icon === 'party-popper'), 'keine dritte Fassung von Alter und Abstand');
    const head = withLitDocument(() => birthdays.__test.birthdayDetailHead(BD));
    assert.ok(head.subtitle, 'das Datum des naechsten Geburtstags steht als Unterzeile im Kopf');
    assert.ok(head.media, 'der Kopf fuehrt immer ein Bild oder Monogramm');
    assert.deepEqual(head.facts, ['birthdays.turnsAge{"age":41}', 'in 5 Wochen'], 'dieselben Worte wie die Kachel der Uebersicht: wie alt, wann');
    assert.deepEqual(withLitDocument(() => birthdays.__test.birthdayDetailHead({ ...BD, next_age: null, days_until: 0 })).facts, ['', 'common.today'],
      'ohne Geburtsjahr kein Alter; heute heisst heute');
    assert.ok(byLabel['birthdays.birthDateLabel'].value, 'Geburtsdatum');
    assert.equal(byLabel['birthdays.notesLabel'].value, 'Bruder in Hamburg');
    // Dass Spalte und Blatt denselben Kopf fuehren und keinen Farbstreifen:
    // test-birthdays-page.js ('Spalte und Blatt fuehren denselben Kopf').
  } finally { restore(); }
  assert.equal(birthdays.__test.renderBirthdayPane('999', null), false, 'unbekannte ID: Leerzustand (Rueckgabe-Vertrag)');
});

// Seite, Markup und Klickweg misst die gezeichnete Seite: test-birthdays-page.js.
test('Liste + Detail: die klebende Spalte', () => {
  const css = readFileSync(new URL('../public/styles/birthdays.css', import.meta.url), 'utf8');
  const block = css.slice(css.indexOf('@container module-surface (min-width: 65rem)'));
  assert.ok(block.length > 0, 'die Spalte gilt ab der Schwelle aus tokens.css');
  assert.match(block, /position: sticky;/);
  // R21 S7 (D9): HOECHSTENS bis zur Luft ueber dem Fensterrand, nicht immer -
  // die Spalte endet unter ihrem Inhalt (1920: 528px leer ueber dem Fuss).
  assert.match(block, /max-height: calc\(var\(--viewport-height\) - var\(--birthdays-detail-top/,
    'die Obergrenze rechnet ab der gemessenen Oberkante - sonst ragt sie in Ruhe unter den Falz');
  assert.doesNotMatch(block, /(?:^|[;\s])height: calc\(var\(--viewport-height\)/, 'keine feste Hoehe: die Spalte folgt dem Inhalt');
});

// R19 (Critique 2026-10-16): Monatsgruppen in der Liste, und der naechste
// Geburtstag fuehrt im Modulton. R21 S9b (Critique a3, "7 Monatskoepfe fuer 8
// Eintraege"): die Koepfe stehen erst, wenn im Mittel zwei auf einen Monat kommen.
test('R19: die Liste gruppiert nach Monat und hebt den naechsten hervor', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  const restore = installMiniDom();
  try {
    const row = (id, next) => ({ id, name: `P${id}`, next_birthday: next, days_until: id * 10, next_age: 30, birth_date: '1990-01-01' });
    const heads = (h) => [...h.matchAll(/<h2 class="list-group__title birthdays-month">([^<]*)<\/h2>/g)].map((m) => m[1]);
    const duenn = markupOf(birthdays.__test.birthdayListHtml([row(1, '2026-11-02'), row(2, '2026-11-20'), row(3, '2027-02-08')]));
    assert.deepEqual(heads(duenn), [], 'drei Geburtstage in zwei Monaten: kein Register - jeder Kopf wiederholte nur ein Datum');
    const html = markupOf(birthdays.__test.birthdayListHtml([row(1, '2026-11-02'), row(2, '2026-11-20'), row(3, '2027-02-08'), row(4, '2027-02-19')]));
    assert.equal(heads(html).length, 2, `ein Kopf je Monat: ${heads(html).join(', ')}`);
    assert.ok(html.indexOf(heads(html)[1]) > html.indexOf('data-id="2"'), 'der zweite Kopf steht vor dem Februar, nach beiden Novembern');
    assert.equal((html.match(/birthday-item--next/g) ?? []).length, 1, 'genau einer ist der naechste');
    assert.ok(html.indexOf('birthday-item--next') < html.indexOf('data-id="2"'), 'und zwar der erste');
  } finally { restore(); }
  const css = readFileSync(new URL('../public/styles/birthdays.css', import.meta.url), 'utf8');
  assert.match(css, /\.birthday-item--next \.birthday-chip \{[^}]*--module-accent/, 'der Countdown des naechsten im Modulton');
});

// --------------------------------------------------------------------------
// Geburtstag ohne Jahr (#2095): nie ein Jahr, nie ein Alter.
// --------------------------------------------------------------------------
const { birthDateText, birthDateShort, birthDateFieldHtml } = await import('../public/utils/birth-date.ts');

test('ohne Jahr nennt die Zeile nur den Tag, kein Alter', () => {
  // Seit R23 (D11) mit kurzem Wochentag vorn (utils/date-format.ts dateText) -
  // seit S12 nur in den naechsten zwei Wochen: weiter weg kappte er bei 390 px
  // das Alter ("Mo, 08.02.2027 · wird" ohne Zahl).
  const wd = new Intl.DateTimeFormat('de', { weekday: 'short', timeZone: 'UTC' }).format(new Date('2027-03-15T12:00:00Z'));
  assert.equal(birthdays.ageMeta({ next_birthday: '2027-03-15', next_age: null, days_until: 9 }), `${wd}, 2027-03-15`);
  assert.equal(birthdays.ageMeta({ next_birthday: '2027-03-15', next_age: null, days_until: 146 }), '2027-03-15', 'weit weg: kein Wochentag');
  assert.equal(birthdays.ageMeta({ next_birthday: '2027-03-15', next_age: null }), '2027-03-15');
  assert.match(birthdays.ageMeta({ next_birthday: '2027-03-15', next_age: 41 }), /turnsAge/);
  const html = markupOf(birthdays.birthdayItemHtml({
    id: 77, name: 'Ohne Jahr', birth_date: '2000-03-15', year_unknown: 1,
    next_birthday: '2027-03-15', next_age: null, days_until: 146,
  }));
  assert.doesNotMatch(html, /turnsAge|null/);
});

test('das Geburtsdatum ohne Jahr steht ausgeschrieben da, nie mit dem Platzhalter', () => {
  globalThis.__locale = 'de';
  try {
    assert.equal(birthDateText('2000-03-15', 1), '15. März');
    assert.equal(birthDateText('2000-02-29', true), '29. Februar');
    assert.equal(birthDateText('1990-03-15', 0), '1990-03-15', 'mit Jahr wie bisher (formatDate)');
    assert.equal(birthDateText(null, 1), '');
    globalThis.__formatDayMonth = (d) => `TM(${d})`;
    assert.equal(birthDateShort('2000-03-15', 1), 'TM(2000-03-15)', 'die knappe Form laesst das Jahr weg');
    assert.equal(birthDateShort('1990-03-15', 0), '1990-03-15');
  } finally {
    delete globalThis.__locale;
    delete globalThis.__formatDayMonth;
  }
});

test('der Editor zeigt ohne Jahr Monat und Tag statt des Datumswaehlers', () => {
  const yearless = birthDateFieldHtml({ id: 'bd-birth-date', label: 'L', value: '2000-02-29', yearUnknown: 1, max: '2026-10-20' });
  assert.match(yearless, /<yuvomi-datepicker id="bd-birth-date"[^>]* value=""[^>]* hidden>/, 'der Datumswaehler weicht, ohne Platzhalterjahr');
  assert.match(yearless, /class="birth-date-field__yearless" id="bd-birth-date-yearless" role="group"[^>]*>/);
  assert.doesNotMatch(yearless, /class="birth-date-field__yearless"[^>]* hidden/);
  assert.match(yearless, /value="02" selected/);
  assert.match(yearless, /value="29" selected/, 'der 29.02. ist waehlbar');
  assert.match(yearless, /id="bd-birth-date-year-unknown" checked/);
  // R22 D20: "Jahr unbekannt" ist ein Schalter (an/aus), kein Haken in einer Auswahl.
  assert.match(yearless, /<label class="toggle birth-date-field__toggle">\s*<input type="checkbox" role="switch" id="bd-birth-date-year-unknown" checked>\s*<span class="toggle__track" aria-hidden="true"><\/span>/);
  assert.doesNotMatch(yearless, /form-check/, 'die native Checkbox ist weg');

  const known = birthDateFieldHtml({ id: 'bd-birth-date', label: 'L', value: '1990-03-15' });
  assert.match(known, /value="1990-03-15"/);
  assert.match(known, /class="birth-date-field__yearless"[^>]* hidden/);
  assert.doesNotMatch(known, /year-unknown" checked/);
});

test('der Kalendertermin eines Geburtstags ohne Jahr bekommt die Beschreibung ohne Datum', () => {
  const ev = localizeBirthdayEvent({ birthday_name: 'Ohne Jahr', birthday_date: null, title: 'x' });
  assert.match(ev.description, /calendarEventDescriptionNoDate/);
});

// Codex-Befund auf #2111: ein Mitglied, dessen Geburtstag nur Tag und Monat
// kennt (etwa ein Split-Gast aus einem jahrlosen Kontakt), zeigt in der
// Mitgliederliste kein Platzhalterjahr, und Profil und Mitglieds-Editor bieten
// dieselbe Wahl wie der Geburtstags-Editor.
test('Mitglied ohne Geburtsjahr: Liste ohne 2000, Editoren mit "Jahr unbekannt"', async () => {
  const { memberRow } = await import('../public/settings/pages/admin-family/members.ts');
  globalThis.__locale = 'de';
  try {
    const row = markupOf(memberRow({ id: 5, username: 'gast', display_name: 'Gast', role: 'member', family_role: 'other',
      birth_date: '2000-03-15', birth_year_unknown: true }, 1));
    // Seit R22 (D13) steht der Geburtstag gar nicht mehr in der Mitgliederzeile -
    // erst recht kein Platzhalterjahr; Tag und Monat zeigt der Editor.
    assert.doesNotMatch(row, /2000|15\. März/);
  } finally {
    delete globalThis.__locale;
  }
  const { birthDateControlHtml } = await import('../public/utils/birth-date.ts');
  const control = birthDateControlHtml({ id: 'profile-birth-date', value: '2000-03-15', yearUnknown: true, describedBy: 'profile-error' });
  assert.match(control, /id="profile-birth-date-year-unknown" checked/);
  assert.match(control, /aria-describedby="profile-error"/);
  // Das Hausprofil: test:housekeeping-page. Der Bearbeiten-Dialog eines Mitglieds: test:settings-admin-family-browser.
});

test('eigenes Konto ohne Geburtsjahr: das Formular waehlt "Jahr unbekannt" vor und schickt es mit', async () => {
  const { profileCard, bindProfile } = await import('../public/settings/pages/personal-account/profile.ts');
  // Die Attrappe des Loaders; der Wurzelpfad steht nur dort.
  const { auth } = await import(/** @type {string} */ ('/api.js'));
  const own = auth.updateProfile;
  /** @type {any[]} */
  const sent = [];
  auth.updateProfile = async (/** @type {any} */ body) => { sent.push(body); return { user: null }; };
  try {
    for (const unknown of [true, false]) {
      await withStage({}, async ({ doc }) => {
        const container = doc.createElement('div');
        doc.body.append(container);
        const user = /** @type {any} */ ({ id: 1, username: 'kim', display_name: 'Kim', avatar_color: '#123456', birth_date: '2000-03-15', birth_year_unknown: unknown });
        draw(/** @type {any} */ (container), profileCard(user, false));
        bindProfile(/** @type {any} */ (container), user);
        assert.equal(/** @type {any} */ (container.querySelector('#profile-birth-date-year-unknown')).checked, unknown);
        /** @type {any} */ (container.querySelector('#profile-form')).requestSubmit();
        await settle();
      });
    }
  } finally { auth.updateProfile = own; }
  assert.deepEqual(sent.map((b) => [b.birth_date, b.birth_year_unknown]), [['2000-03-15', true], ['2000-03-15', false]]);
});

/* D7 (Critique R21): DER GEBURTSTAG FUEHRT ZU SEINEM KONTAKT. Ein importierter
 * Eintrag traegt `contact_id` (Migration 90) - die Leseansicht bietet an der
 * Datumszeile "Kontakt anzeigen" an, wie Apples Kalender am Geburtstag. Ohne
 * Verknuepfung bleibt die Zeile reiner Text. */
test('R21 D7: ein importierter Geburtstag fuehrt zu seinem Kontakt', () => {
  const rows = birthdays.__test.birthdayPaneSections({ id: 1, name: 'Tante', birth_date: '1970-05-04', year_unknown: 0, contact_id: 9 });
  const row = rows.find((r) => r.icon === 'cake');
  assert.ok(row?.action, 'die Datumszeile traegt eine Folgeaktion');
  assert.equal(row.action.label, 'birthdays.showContact');
  assert.equal(birthdays.__test.contactHref(9), '/contacts?open=9');
  const own = birthdays.__test.birthdayPaneSections({ id: 2, name: 'Lose', birth_date: '1970-05-04', year_unknown: 0, contact_id: null });
  assert.equal(own.find((r) => r.icon === 'cake')?.action ?? null, null);
});
