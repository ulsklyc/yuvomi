/**
 * test-vcard-parser.js - Parser fuer vCard-Import (public/utils/vcard.ts)
 * Zweck: Split in Einzelkarten + Feldextraktion (inkl. Geburtstag), insb.
 *        Multi-Kontakt-Dateien.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  splitVCards, parseVCard, parseVCards, parseBirthdayValue,
} from '../public/utils/vcard.ts';

const CARD = (fn, tel) =>
  `BEGIN:VCARD\r\nVERSION:3.0\r\nFN:${fn}\r\nTEL:${tel}\r\nEND:VCARD`;

test('splitVCards trennt mehrere Karten', () => {
  const text = `${CARD('Ada Lovelace', '111')}\r\n${CARD('Alan Turing', '222')}`;
  const parts = splitVCards(text);
  assert.equal(parts.length, 2);
  assert.match(parts[0], /Ada Lovelace/);
  assert.match(parts[1], /Alan Turing/);
});

test('splitVCards ohne BEGIN/END behandelt Gesamttext als eine Karte', () => {
  assert.deepEqual(splitVCards('FN:Solo'), ['FN:Solo']);
  assert.deepEqual(splitVCards('   '), []);
});

test('parseVCards liefert einen Kontakt pro Karte mit distinkten Feldern', () => {
  const text = `${CARD('Ada Lovelace', '111')}\r\n${CARD('Alan Turing', '222')}`;
  const list = parseVCards(text);
  assert.equal(list.length, 2);
  assert.equal(list[0].name, 'Ada Lovelace');
  assert.equal(list[0].phone, '111');
  assert.equal(list[1].name, 'Alan Turing');
  assert.equal(list[1].phone, '222');
});

test('parseVCard extrahiert FN, TEL, EMAIL, ADR, NOTE', () => {
  const text = [
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Grace Hopper',
    'TEL;TYPE=CELL:555-9', 'EMAIL:grace@navy.mil',
    'ADR;TYPE=HOME:;;123 Cobol St;Arlington;VA;22201;USA',
    'NOTE:Erfinderin', 'END:VCARD',
  ].join('\r\n');
  const c = parseVCard(text);
  assert.equal(c.name, 'Grace Hopper');
  assert.equal(c.phone, '555-9');
  assert.equal(c.email, 'grace@navy.mil');
  assert.equal(c.address, '123 Cobol St, Arlington, VA, 22201, USA');
  assert.equal(c.notes, 'Erfinderin');
});

test('parseVCard leitet den Namen aus N ab, faellt sonst auf FN zurueck (#535)', () => {
  const withN = parseVCard('BEGIN:VCARD\r\nFN:Doe, Jane\r\nN:Doe;Jane;;;\r\nEND:VCARD');
  assert.equal(withN.firstName, 'Jane');
  assert.equal(withN.lastName, 'Doe');
  // N schlaegt FN: einheitlich "Vorname Nachname" statt der Quell-Formatierung.
  assert.equal(withN.name, 'Jane Doe');

  const onlyFn = parseVCard('BEGIN:VCARD\r\nFN:Jane Doe\r\nEND:VCARD');
  assert.equal(onlyFn.name, 'Jane Doe');
  assert.equal(onlyFn.lastName, null);

  const noName = 'BEGIN:VCARD\r\nTEL:1\r\nEND:VCARD';
  assert.equal(parseVCard(noName).name, null);
});

test('parseVCard traegt Titel/Zweitname/Suffix aus N, ohne sie anzuzeigen (#535)', () => {
  const c = parseVCard('BEGIN:VCARD\r\nN:Müller;Hans;Peter;Dr.;jr.\r\nEND:VCARD');
  assert.equal(c.namePrefix, 'Dr.');
  assert.equal(c.middleName, 'Peter');
  assert.equal(c.nameSuffix, 'jr.');
  assert.equal(c.name, 'Hans Peter Müller');
});

test('parseVCard entfaltet gefaltete Zeilen (RFC 6350)', () => {
  const folded = 'BEGIN:VCARD\r\nNOTE:Zeile eins\r\n  und zwei\r\nEND:VCARD';
  assert.equal(parseVCard(folded).notes, 'Zeile eins und zwei');
});

test('parseVCard nutzt resolveCategory, sonst fallbackCategory', () => {
  const text = 'BEGIN:VCARD\r\nFN:X\r\nCATEGORIES:Friends\r\nEND:VCARD';
  const resolved = parseVCard(text, {
    resolveCategory: (raw) => (raw.toLowerCase().includes('friends') ? 'friends' : null),
    fallbackCategory: 'misc',
  });
  assert.equal(resolved.category, 'friends');
  const fallback = parseVCard('BEGIN:VCARD\r\nFN:Y\r\nEND:VCARD', { fallbackCategory: 'misc' });
  assert.equal(fallback.category, 'misc');
});

test('parseBirthdayValue normalisiert diverse Formate auf ISO', () => {
  const known = (date) => ({ date, yearUnknown: false });
  assert.deepEqual(parseBirthdayValue('1990-07-18'), known('1990-07-18'));
  assert.deepEqual(parseBirthdayValue('19900718'), known('1990-07-18'));
  assert.deepEqual(parseBirthdayValue('1990'), known('1990-01-01'));
  assert.equal(parseBirthdayValue(''), null);
  assert.equal(parseBirthdayValue(null), null);
});

// Mit Uhrzeit war das hier `null`: die Bereinigung haengte die Ziffern der
// Uhrzeit an das Datum. Beide Standards erlauben sie (RFC 2426 3.1.5,
// RFC 6350 6.2.5); der Kontakt landete trotzdem unter "ohne Geburtstag".
test('parseBirthdayValue liest das Datum eines BDAY mit Uhrzeit', () => {
  const known = (date) => ({ date, yearUnknown: false });
  assert.deepEqual(parseBirthdayValue('1953-10-15T23:10:00Z'), known('1953-10-15'), 'Beispiel aus RFC 2426');
  assert.deepEqual(parseBirthdayValue('19531015T231000Z'), known('1953-10-15'), 'Beispiel aus RFC 6350');
  assert.deepEqual(parseBirthdayValue('1990-07-18T00:00:00'), known('1990-07-18'), 'ohne Zone');
  // Keine Umrechnung: in UTC waere das der 17. bzw. der 19.
  assert.deepEqual(parseBirthdayValue('1990-07-18T00:00:00+02:00'), known('1990-07-18'));
  assert.deepEqual(parseBirthdayValue('1987-09-27T23:30:00-06:00', 'VALUE=date-time'), known('1987-09-27'));
  assert.deepEqual(parseBirthdayValue('--0718T1200'), { date: '2000-07-18', yearUnknown: true }, 'ohne Jahr, mit Uhrzeit');
  assert.deepEqual(parseBirthdayValue('1604-07-18T00:00:00Z', 'X-APPLE-OMIT-YEAR=1604'), { date: '2000-07-18', yearUnknown: true });
  assert.equal(parseBirthdayValue('T102200Z'), null, 'nur eine Uhrzeit ist kein Geburtstag');
});

// #2095: jahrlos war hier bis v2.78 "bewusst nicht unterstuetzt" (`--0718` ->
// null), und Apples 1604 lief ungesehen als echtes Jahr durch. Beides ergibt
// jetzt Tag und Monat mit dem Platzhalterjahr 2000 und der Marke.
test('parseBirthdayValue erkennt einen Geburtstag ohne Jahr (#2095)', () => {
  const yearless = (date) => ({ date, yearUnknown: true });
  assert.deepEqual(parseBirthdayValue('--0718'), yearless('2000-07-18'));
  assert.deepEqual(parseBirthdayValue('--07-18'), yearless('2000-07-18'));
  assert.deepEqual(parseBirthdayValue('1604-07-18', 'X-APPLE-OMIT-YEAR=1604'), yearless('2000-07-18'));
  assert.deepEqual(parseBirthdayValue('1604-02-29', 'VALUE=date;X-APPLE-OMIT-YEAR=1604'), yearless('2000-02-29'));
  assert.deepEqual(parseBirthdayValue('1604-07-18'), yearless('2000-07-18'), '1604 ohne Marke');
  assert.deepEqual(parseBirthdayValue('1990-07-18', 'X-APPLE-OMIT-YEAR=1604'), { date: '1990-07-18', yearUnknown: false });
  assert.equal(parseBirthdayValue('--0230'), null);
});

test('parseVCard traegt die Marke "Jahr unbekannt" aus BDAY-Parametern (#2095)', () => {
  const apple = parseVCard('BEGIN:VCARD\r\nFN:A\r\nBDAY;X-APPLE-OMIT-YEAR=1604:1604-03-15\r\nEND:VCARD');
  assert.equal(apple.birthday, '2000-03-15');
  assert.equal(apple.birthdayYearUnknown, true);
  const v4 = parseVCard('BEGIN:VCARD\r\nVERSION:4.0\r\nFN:B\r\nBDAY:--0315\r\nEND:VCARD');
  assert.equal(v4.birthday, '2000-03-15');
  assert.equal(v4.birthdayYearUnknown, true);
  const known = parseVCard('BEGIN:VCARD\r\nFN:C\r\nBDAY:1985-03-09\r\nEND:VCARD');
  assert.equal(known.birthdayYearUnknown, false);
});

test('parseVCard extrahiert BDAY nach birthday (ISO)', () => {
  const iso = parseVCard('BEGIN:VCARD\r\nFN:B\r\nBDAY:1985-03-09\r\nEND:VCARD');
  assert.equal(iso.birthday, '1985-03-09');
  const compact = parseVCard('BEGIN:VCARD\r\nFN:B\r\nBDAY;VALUE=DATE:19850309\r\nEND:VCARD');
  assert.equal(compact.birthday, '1985-03-09');
  const none = parseVCard('BEGIN:VCARD\r\nFN:B\r\nEND:VCARD');
  assert.equal(none.birthday, null);
});

test('parseVCards traegt Geburtstag pro Karte separat', () => {
  const text = [
    'BEGIN:VCARD\r\nFN:Erste\r\nBDAY:2000-01-02\r\nEND:VCARD',
    'BEGIN:VCARD\r\nFN:Zweite\r\nEND:VCARD',
  ].join('\r\n');
  const list = parseVCards(text);
  assert.equal(list[0].birthday, '2000-01-02');
  assert.equal(list[1].birthday, null);
});

test('parseVCard dekodiert Quoted-Printable-Namen (vCard 2.1, tuerkische Zeichen)', () => {
  // "ı" = U+0131 = UTF-8 C4 B1 ; "ş" = U+015F = UTF-8 C5 9F. Ohne QP-Dekodierung
  // landete der ganze Name buchstaeblich als "Kalayc=C4=B1" im Kontakt.
  const text = [
    'BEGIN:VCARD', 'VERSION:2.1',
    'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Kalayc=C4=B1;Ula=C5=9F;;;',
    'FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:Ula=C5=9F Kalayc=C4=B1',
    'END:VCARD',
  ].join('\r\n');
  const c = parseVCard(text);
  assert.equal(c.lastName, 'Kalaycı');
  assert.equal(c.firstName, 'Ulaş');
  assert.equal(c.name, 'Ulaş Kalaycı');
});

test('parseVCard zieht Quoted-Printable-Soft-Line-Breaks zusammen', () => {
  // Der QP-Wert laeuft ueber zwei physische Zeilen; die erste endet mit '='.
  const text = [
    'BEGIN:VCARD', 'VERSION:2.1',
    'N;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:Kalayc=C4=B1;Ula=C5=',
    '=9F;;;',
    'END:VCARD',
  ].join('\r\n');
  const c = parseVCard(text);
  assert.equal(c.lastName, 'Kalaycı');
  assert.equal(c.firstName, 'Ulaş');
});

test('parseVCard laesst literale "=" ohne QP-Deklaration unangetastet', () => {
  // Regression: nur bei ENCODING=QUOTED-PRINTABLE dekodieren, sonst wuerden
  // gewoehnliche Werte mit "=" (URLs, Notizen) zerstoert.
  const text = [
    'BEGIN:VCARD', 'VERSION:3.0', 'FN:Formula',
    'NOTE:a=C4=B1 bleibt roh', 'END:VCARD',
  ].join('\r\n');
  const c = parseVCard(text);
  assert.equal(c.notes, 'a=C4=B1 bleibt roh');
});

const cardOf = (/** @type {string[]} */ ...lines) =>
  ['BEGIN:VCARD', 'VERSION:3.0', ...lines, 'END:VCARD'].join('\r\n');

test('parseVCard liest Properties mit Gruppe (RFC 6350 3.3: item1.EMAIL)', () => {
  const c = parseVCard(cardOf(
    'FN:Ada Lovelace',
    'item1.TEL;TYPE=CELL:111',
    'item1.X-ABLabel:Handy',
    'item2.EMAIL;TYPE=INTERNET:ada@example.com',
    'item3.ADR:;;Hauptstr. 1;Berlin;;10115;Germany',
    'my-group.NOTE:Notiz',
    'item4.BDAY:1990-05-23',
  ));
  assert.equal(c.phone, '111');
  assert.equal(c.email, 'ada@example.com');
  assert.match(c.address ?? '', /Hauptstr\. 1/);
  assert.equal(c.notes, 'Notiz');
  assert.equal(c.birthday, '1990-05-23');
});

test('parseVCard haelt einen Punkt im Wert oder in einem fremden Namen nicht fuer eine Gruppe', () => {
  const c = parseVCard(cardOf('FN:Ada', 'NOTE:item1.TEL:999', 'X-FOO.BAR.TEL:888'));
  assert.equal(c.phone, null);
  assert.equal(c.notes, 'item1.TEL:999');
});

test('parseVCard liefert alle Nummern und Adressen, die erste als Einzelwert', () => {
  const c = parseVCard(cardOf(
    'FN:Ada',
    'TEL;TYPE=CELL:+49 170 111',
    'item1.TEL;TYPE=WORK,VOICE:+49 30 222',
    'TEL:333',
    'EMAIL;TYPE=INTERNET;TYPE=HOME:ada@example.com',
    'item2.EMAIL;TYPE=INTERNET:ada@work.example',
  ));
  assert.equal(c.phone, '+49 170 111');
  assert.equal(c.email, 'ada@example.com');
  assert.deepEqual(c.phones, [
    { label: 'cell', value: '+49 170 111', isPrimary: true },
    { label: 'work', value: '+49 30 222', isPrimary: false },
    { label: 'other', value: '333', isPrimary: false },
  ]);
  assert.deepEqual(c.emails, [
    { label: 'home', value: 'ada@example.com', isPrimary: true },
    { label: 'other', value: 'ada@work.example', isPrimary: false },
  ]);
});

test('parseVCard nimmt einen doppelten Wert einmal und einen leeren gar nicht', () => {
  const c = parseVCard(cardOf(
    'FN:Ada', 'TEL;TYPE=home:', 'TEL;TYPE=CELL:+49 170 111', 'TEL;TYPE=WORK:+49170111',
    'EMAIL:Ada@example.com', 'EMAIL:ada@example.com',
  ));
  assert.equal(c.phone, '+49 170 111');
  assert.deepEqual(c.phones.map((p) => p.value), ['+49 170 111']);
  assert.deepEqual(c.emails.map((e) => e.value), ['Ada@example.com']);
});

test('parseVCard bleibt unter den Grenzen, an denen der Server den ganzen Kontakt abweist', () => {
  const tels = Array.from({ length: 25 }, (_, i) => `TEL:${1000 + i}`);
  const c = parseVCard(cardOf('FN:Ada', ...tels, `TEL:${'9'.repeat(101)}`));
  assert.equal(c.phones.length, 20);
  const long = parseVCard(cardOf('FN:Ada', `TEL;TYPE=${'x'.repeat(80)}:1`, `TEL:${'9'.repeat(101)}`));
  assert.deepEqual(long.phones, [{ label: 'x'.repeat(50), value: '1', isPrimary: true }]);
});

test('parseVCard nennt eine Karte ohne FN und N nach Firma, sonst E-Mail', () => {
  assert.equal(parseVCard(cardOf('ORG:City Grill;Kueche', 'TEL:1')).name, 'City Grill');
  assert.equal(parseVCard(cardOf('ORG:A\\; B\\, C', 'TEL:1')).name, 'A; B, C');
  assert.equal(parseVCard(cardOf('item1.EMAIL:info@example.com', 'TEL:1')).name, 'info@example.com');
  assert.equal(parseVCard(cardOf('TEL:0221 1')).name, null, 'eine Nummer ist kein Name');
  assert.equal(parseVCard(cardOf('N:;;;;', 'FN:', 'ORG:Firma')).name, 'Firma');
  assert.equal(parseVCard(cardOf('FN:Ada', 'ORG:Firma')).name, 'Ada', 'FN geht vor');
  assert.equal(parseVCard(cardOf('NOTE:nur eine Notiz')).name, null, 'leer bleibt ohne Namen');
});

test('parseVCard: Einzelwert und Liste nennen denselben ersten Wert, ein ungueltiger davor zaehlt nicht', () => {
  const c = parseVCard(cardOf('FN:Ada', 'EMAIL:kein-at', 'EMAIL:ada@example.com', `TEL:${'9'.repeat(101)}`, 'TEL:111'));
  assert.equal(c.email, 'ada@example.com');
  assert.deepEqual(c.emails.map((e) => e.value), ['ada@example.com']);
  assert.equal(c.phone, '111');
  assert.deepEqual(c.phones.map((p) => p.value), ['111']);
  const only = parseVCard(cardOf('FN:Ada', 'EMAIL:kein-at'));
  assert.equal(only.email, 'kein-at', 'ohne gueltigen Wert bleibt der rohe erste, wie vorher');
  assert.deepEqual(only.emails, []);
});

test('parseVCard gibt dem Einzelfeld und dem Ersatznamen nichts, woran der Server den Kontakt abweist', () => {
  const long = `${'e'.repeat(208)}@x.de`;
  const c = parseVCard(cardOf('FN:Ada', `EMAIL:${long}`, 'EMAIL:ada@example.com'));
  assert.equal(c.email, 'ada@example.com', 'das Einzelfeld traegt 200 Zeichen, die Liste 255');
  assert.deepEqual(c.emails.map((e) => e.value), [long, 'ada@example.com']);
  assert.equal(parseVCard(cardOf(`ORG:${'F'.repeat(300)}`)).name?.length, 200);
});

test('parseVCard: Hauptadresse ist die, die auch das Einzelfeld fasst; ein zu langer Rohwert kommt nicht hinein', () => {
  const long = `${'e'.repeat(208)}@x.de`;
  const c = parseVCard(cardOf('FN:Ada', `EMAIL:${long}`, 'EMAIL:ada@example.com'));
  assert.deepEqual(c.emails.filter((e) => e.isPrimary).map((e) => e.value), ['ada@example.com']);
  const only = parseVCard(cardOf('FN:Ada', `EMAIL:${long}`, `TEL:${'9'.repeat(101)}`));
  assert.deepEqual([only.email, only.phone, only.phones], [null, null, []]);
  assert.deepEqual(only.emails.map((e) => [e.value, e.isPrimary]), [[long, true]], 'die Liste behaelt sie');
  assert.equal(parseVCard(cardOf('FN:Ada', `EMAIL:${'e'.repeat(300)}`, 'EMAIL:kein-at')).email, 'kein-at');
});

test('parseVCard halbiert im Ersatznamen kein Zeichen', () => {
  assert.equal(parseVCard(cardOf(`ORG:${'F'.repeat(199)}\u{1F600}x`)).name, 'F'.repeat(199));
});

test('parseVCard liest eine Zeile ohne Doppelpunkt nicht mit der naechsten zusammen', () => {
  const c = parseVCard(cardOf('FN:Ada', 'TEL;TYPE=HOME', 'EMAIL:ada@example.com'));
  assert.deepEqual([c.phone, c.phones, c.email], [null, [], 'ada@example.com']);
});

test('parseVCard haelt Nummern auseinander, die sich nur in Buchstaben unterscheiden', () => {
  const c = parseVCard(cardOf('FN:Ada', 'TEL:1-800-FLOWERS', 'TEL:1-800-TAXI', 'TEL:030 12 ext 3', 'TEL:030 123', 'TEL:(030) 12/3', 'TEL:030.123'));
  assert.deepEqual(c.phones.map((p) => p.value), ['1-800-FLOWERS', '1-800-TAXI', '030 12 ext 3', '030 123']);
});

test('parseVCard liest eine grosse Gruppe und einen Typ ohne TYPE= (vCard 2.1), und ORG geht vor EMAIL', () => {
  const c = parseVCard(cardOf('ITEM1.EMAIL;INTERNET;HOME:info@example.com', 'TEL;CELL;ENCODING=8BIT:111', 'ORG:City Grill'));
  assert.deepEqual([c.name, c.emails[0].label, c.phones[0].label], ['City Grill', 'home', 'cell']);
});
