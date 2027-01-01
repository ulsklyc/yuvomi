import { unfoldLines, unescapeICSText, parseICS, parseVTODO, expandRRULE, tzLocalToUTC } from '../server/services/ics-parser.js';
import { resolveIcalColor } from '../server/utils/ical-color.js';
import { countSteps } from './regex-steps.js';
import { countOccurrences } from './occurrence-count.js';
import * as icsParser from '../server/services/ics-parser.js';

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); console.log(`  ✓ ${name}`); passed++; }
  catch (err) { console.error(`  ✗ ${name}: ${err.message}`); failed++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'Assertion failed'); }

console.log('\n[ICS-Parser-Test]\n');

test('unfoldLines entfaltet Zeilenfortsetzungen', () => {
  const result = unfoldLines('SUMMARY:Hallo\r\n Welt');
  assert(result === 'SUMMARY:HalloWelt', `got: ${result}`);
});

test('parseICS: einfaches Ganztags-Event', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:test-1@x\r\nSUMMARY:Geburtstag\r\nDTSTART;VALUE=DATE:20260501\r\nDTEND;VALUE=DATE:20260502\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const events = parseICS(ics);
  assert(events.length === 1, `expected 1, got ${events.length}`);
  assert(events[0].uid === 'test-1@x', 'uid');
  assert(events[0].dtstart === '2026-05-01', `dtstart: ${events[0].dtstart}`);
  assert(events[0].dtend   === '2026-05-01', `dtend: ${events[0].dtend}`);
  assert(events[0].allDay  === true, 'allDay');
});

test('parseICS: Event ohne UID wird übersprungen', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nSUMMARY:Ohne UID\r\nDTSTART:20260601T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR';
  assert(parseICS(ics).length === 0, 'should skip event without UID');
});

test('parseICS: UTC datetime', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:utc@x\r\nSUMMARY:Meeting\r\nDTSTART:20260615T140000Z\r\nDTEND:20260615T150000Z\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  assert(ev.dtstart === '2026-06-15T14:00:00Z', `dtstart: ${ev.dtstart}`);
  assert(ev.allDay  === false, 'allDay');
});

test('expandRRULE: WEEKLY 3-Wochen-Fenster', () => {
  const vevent = {
    uid: 'weekly@x', summary: 'Wöchentlich', description: null, location: null,
    dtstart: '2026-04-13', dtend: '2026-04-13', rrule: 'RRULE:FREQ=WEEKLY;BYDAY=MO', allDay: true,
  };
  const occ = expandRRULE(vevent, '2026-04-13', '2026-05-04');
  assert(occ.length >= 3, `expected >=3, got ${occ.length}`);
  assert(occ[0].uid === 'weekly@x__2026-04-13', `uid: ${occ[0].uid}`);
  assert(occ[0].rrule === null, 'expanded events have null rrule');
});

test('parseICS: EXDATE wird als Instanz-Datum geparst (TZID, #513)', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:ex@x\r\nSUMMARY:Turnen\r\nDTSTART;TZID=Europe/Vienna:20240930T170000\r\nRRULE:FREQ=WEEKLY;COUNT=10\r\nEXDATE;TZID=Europe/Vienna:20241125T170000\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  assert(JSON.stringify(ev.exdates) === JSON.stringify(['2024-11-25']), `exdates: ${JSON.stringify(ev.exdates)}`);
});

test('parseICS: mehrere/komma-separierte EXDATE-Werte (#513)', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:ex2@x\r\nSUMMARY:Multi\r\nDTSTART:20260101T090000Z\r\nRRULE:FREQ=DAILY;COUNT=5\r\nEXDATE:20260102T090000Z,20260103T090000Z\r\nEXDATE:20260104T090000Z\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  assert(JSON.stringify(ev.exdates) === JSON.stringify(['2026-01-02', '2026-01-03', '2026-01-04']), `exdates: ${JSON.stringify(ev.exdates)}`);
});

test('expandRRULE: COUNT zählt EXDATE-Vorkommen mit (#513)', () => {
  const vevent = {
    uid: 'exc@x', summary: 'X', description: null, location: null,
    dtstart: '2026-01-01', dtend: '2026-01-01', rrule: 'RRULE:FREQ=DAILY;COUNT=3',
    allDay: true, exdates: ['2026-01-02'],
  };
  const occ = expandRRULE(vevent, '2026-01-01', '2026-12-31');
  // COUNT=3 → 3 Instanzen (01,02,03), 02 ausgenommen → 2 sichtbar, NICHT bis 04.
  assert(JSON.stringify(occ.map((e) => e.dtstart)) === JSON.stringify(['2026-01-01', '2026-01-03']), `got: ${JSON.stringify(occ.map((e) => e.dtstart))}`);
});

test('unescapeICSText: unescapes special sequences', () => {
  assert(unescapeICSText('Main Street\\, London') === 'Main Street, London', 'comma');
  assert(unescapeICSText('Notes\\;Details') === 'Notes;Details', 'semicolon');
  assert(unescapeICSText('Line1\\nLine2') === 'Line1\nLine2', 'newline');
  assert(unescapeICSText('C:\\\\path') === 'C:\\path', 'backslash');
  assert(unescapeICSText(null) === null, 'null passthrough');
});

test('parseICS: unescape text fields', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:esc@x\r\nSUMMARY:Dinner\\, Party\r\nLOCATION:Main St\\, City\r\nDTSTART:20260615T180000Z\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  assert(ev.summary === 'Dinner, Party', `summary: ${ev.summary}`);
  assert(ev.location === 'Main St, City', `location: ${ev.location}`);
});

test('parseICS: DESCRIPTION mit ALTREP (quoted param with colon) (#2189)', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:altrep@x\r\nSUMMARY:Spritzen\r\nDESCRIPTION;ALTREP="data:text/html,Spritzen":Spritzen\r\nDTSTART:20260615T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  assert(ev.description === 'Spritzen', `description: ${ev.description}`);
  assert(ev.summary === 'Spritzen', `summary: ${ev.summary}`);
});

test('parseICS: SUMMARY mit quoted param (#2189)', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:altrep2@x\r\nSUMMARY;ALTREP="data:text/html,Title":Title\r\nDTSTART:20260615T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  assert(ev.summary === 'Title', `summary: ${ev.summary}`);
});

test('parseICS: DESCRIPTION-X wird nicht als DESCRIPTION gelesen', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:descx@x\r\nSUMMARY:Titel\r\nDESCRIPTION-X:irrelevant\r\nDTSTART:20260615T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  assert(ev.description === null, `description: ${ev.description}`);
});

test('expandRRULE: null rrule → leeres Array', () => {
  const v = { uid: 'x', summary: 'x', description: null, location: null,
              dtstart: '2026-04-20', dtend: null, rrule: null, allDay: true };
  assert(expandRRULE(v, '2026-01-01', '2026-12-31').length === 0);
});

// --------------------------------------------------------
// parseVTODO (Apple Reminders / CalDAV VTODO components)
// --------------------------------------------------------

test('parseVTODO: einfacher offener Reminder', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:todo-1@x\r\nSUMMARY:Milch kaufen\r\nEND:VTODO\r\nEND:VCALENDAR';
  const todos = parseVTODO(ics);
  assert(todos.length === 1, `expected 1, got ${todos.length}`);
  assert(todos[0].uid === 'todo-1@x', 'uid');
  assert(todos[0].summary === 'Milch kaufen', `summary: ${todos[0].summary}`);
  assert(todos[0].completed === false, 'completed should default false');
  assert(todos[0].due === null, 'due should be null');
  assert(todos[0].priority === null, 'priority should be null');
});

test('parseVTODO: STATUS:COMPLETED markiert als erledigt', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:todo-2@x\r\nSUMMARY:Erledigt\r\nSTATUS:COMPLETED\r\nCOMPLETED:20260601T120000Z\r\nEND:VTODO\r\nEND:VCALENDAR';
  const [t] = parseVTODO(ics);
  assert(t.completed === true, 'completed should be true');
  assert(t.status === 'completed', `status: ${t.status}`);
});

test('parseVTODO: COMPLETED-Zeitstempel ohne STATUS gilt als erledigt', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:todo-3@x\r\nSUMMARY:Fertig\r\nCOMPLETED:20260601T120000Z\r\nEND:VTODO\r\nEND:VCALENDAR';
  const [t] = parseVTODO(ics);
  assert(t.completed === true, 'completed should be true');
});

test('parseVTODO: DUE als reines Datum', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:todo-4@x\r\nSUMMARY:Termin\r\nDUE;VALUE=DATE:20260701\r\nEND:VTODO\r\nEND:VCALENDAR';
  const [t] = parseVTODO(ics);
  assert(t.due === '2026-07-01', `due: ${t.due}`);
});

test('parseVTODO: DUE mit UTC-Zeit', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:todo-5@x\r\nSUMMARY:Anruf\r\nDUE:20260701T143000Z\r\nEND:VTODO\r\nEND:VCALENDAR';
  const [t] = parseVTODO(ics);
  assert(t.due === '2026-07-01T14:30:00Z', `due: ${t.due}`);
});

test('parseVTODO: PRIORITY wird als Zahl gelesen, 0 → null', () => {
  const ics1 = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:p1@x\r\nSUMMARY:Wichtig\r\nPRIORITY:1\r\nEND:VTODO\r\nEND:VCALENDAR';
  assert(parseVTODO(ics1)[0].priority === 1, 'priority 1');
  const ics0 = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:p0@x\r\nSUMMARY:Egal\r\nPRIORITY:0\r\nEND:VTODO\r\nEND:VCALENDAR';
  assert(parseVTODO(ics0)[0].priority === null, 'priority 0 → null');
});

test('parseVTODO: VTODO ohne UID wird übersprungen', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nSUMMARY:Ohne UID\r\nEND:VTODO\r\nEND:VCALENDAR';
  assert(parseVTODO(ics).length === 0, 'should skip VTODO without UID');
});

test('parseVTODO: unescape von Summary und Description', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:esc@x\r\nSUMMARY:Eier\\, Mehl\r\nDESCRIPTION:Zeile1\\nZeile2\r\nEND:VTODO\r\nEND:VCALENDAR';
  const [t] = parseVTODO(ics);
  assert(t.summary === 'Eier, Mehl', `summary: ${t.summary}`);
  assert(t.description === 'Zeile1\nZeile2', `description: ${t.description}`);
});

test('parseVTODO: mehrere VTODOs in einer Collection', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:a@x\r\nSUMMARY:A\r\nEND:VTODO\r\nBEGIN:VTODO\r\nUID:b@x\r\nSUMMARY:B\r\nEND:VTODO\r\nEND:VCALENDAR';
  const todos = parseVTODO(ics);
  assert(todos.length === 2, `expected 2, got ${todos.length}`);
});

test('parseVTODO: ignoriert VEVENT-Komponenten', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:ev@x\r\nSUMMARY:Event\r\nDTSTART:20260615T140000Z\r\nEND:VEVENT\r\nEND:VCALENDAR';
  assert(parseVTODO(ics).length === 0, 'should not parse VEVENT as VTODO');
});

// --- ReDoS-Härtung der Parameter-Parsing-Regexes (CodeQL js/redos, Alert #10) ---
// Bösartige DUE/DTSTART-Zeile: viele ';' ohne abschließendes ':' lösen beim
// anfälligen Muster /((?:;[^:]*)*)/ katastrophales Backtracking aus.
function elapsed(fn) {
  const t = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - t) / 1e6; // ms
}

test('parseVTODO: bösartige DUE-Parameter verursachen kein ReDoS', () => {
  const evil = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:redos@x\r\nSUMMARY:X\r\nDUE'
    + ';'.repeat(28) + '\r\nEND:VTODO\r\nEND:VCALENDAR';
  const ms = elapsed(() => parseVTODO(evil));
  assert(ms < 200, `DUE-Parsing dauerte ${ms.toFixed(1)} ms (ReDoS-Verdacht)`);
});

test('parseICS: bösartige DTSTART-Parameter verursachen kein ReDoS', () => {
  const evil = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:redos@x\r\nSUMMARY:X\r\nDTSTART'
    + ';'.repeat(28) + '\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const ms = elapsed(() => parseICS(evil));
  assert(ms < 200, `DTSTART-Parsing dauerte ${ms.toFixed(1)} ms (ReDoS-Verdacht)`);
});

test('parseVTODO: gültige DUE mit mehreren Parametern wird weiter korrekt geparst', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:due-params@x\r\nSUMMARY:X\r\n'
    + 'DUE;X-FOO=bar;TZID=Europe/Berlin:20260615T140000\r\nEND:VTODO\r\nEND:VCALENDAR';
  const [t] = parseVTODO(ics);
  assert(t.due === '2026-06-15T12:00:00Z', `due: ${t.due}`);  // 14:00 Berlin = 12:00 UTC
});

// --- VALUE=DATE-TIME darf nicht als reines DATE behandelt werden ---
// Bug: /;VALUE=DATE\b/ matchte wegen der Wortgrenze auch "VALUE=DATE-TIME"
// und verwarf so die Uhrzeit.
test('parseVTODO: DUE mit VALUE=DATE-TIME behält die Uhrzeit', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:dt@x\r\nSUMMARY:X\r\n'
    + 'DUE;TZID=Europe/Berlin;VALUE=DATE-TIME:20260615T140000\r\nEND:VTODO\r\nEND:VCALENDAR';
  const [t] = parseVTODO(ics);
  assert(t.due === '2026-06-15T12:00:00Z', `due: ${t.due}`);  // 14:00 Berlin = 12:00 UTC
});

test('parseVTODO: DUE mit VALUE=DATE bleibt reines Datum', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VTODO\r\nUID:do@x\r\nSUMMARY:X\r\n'
    + 'DUE;VALUE=DATE:20260615\r\nEND:VTODO\r\nEND:VCALENDAR';
  const [t] = parseVTODO(ics);
  assert(t.due === '2026-06-15', `due: ${t.due}`);
});

// --------------------------------------------------------
// resolveIcalColor + COLOR-Property (RFC 7986)
// --------------------------------------------------------
test('resolveIcalColor: CSS3-Name → Hex', () => {
  assert(resolveIcalColor('cornflowerblue') === '#6495ED', resolveIcalColor('cornflowerblue'));
});

test('resolveIcalColor: Groß-/Kleinschreibung und Whitespace egal', () => {
  assert(resolveIcalColor('  Tomato  ') === '#FF6347', resolveIcalColor('  Tomato  '));
});

test('resolveIcalColor: grey/gray-Synonym', () => {
  assert(resolveIcalColor('grey') === '#808080', 'grey');
});

test('resolveIcalColor: Hex direkt wird durchgereicht (uppercase)', () => {
  assert(resolveIcalColor('#a4bdfc') === '#A4BDFC', resolveIcalColor('#a4bdfc'));
});

test('resolveIcalColor: #RGB-Kurzform wird expandiert', () => {
  assert(resolveIcalColor('#0f0') === '#00FF00', resolveIcalColor('#0f0'));
});

test('resolveIcalColor: optionaler Parameter hinter dem Namen wird abgeschnitten', () => {
  assert(resolveIcalColor('red;X-FOO=bar') === '#FF0000', resolveIcalColor('red;X-FOO=bar'));
});

test('resolveIcalColor: unbekannter Name → null', () => {
  assert(resolveIcalColor('notacolor') === null, 'unknown');
});

test('resolveIcalColor: leer/kein String → null', () => {
  assert(resolveIcalColor('') === null && resolveIcalColor(null) === null
    && resolveIcalColor(undefined) === null, 'empty');
});

test('parseICS: COLOR-Property wird zur Event-Eigenfarbe', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:col@x\r\nSUMMARY:Bunt\r\n'
    + 'DTSTART:20260615T140000Z\r\nDTEND:20260615T150000Z\r\nCOLOR:cornflowerblue\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  assert(ev.color === '#6495ED', `color: ${ev.color}`);
});

test('parseICS: fehlende COLOR-Property → color null', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:nocol@x\r\nSUMMARY:Neutral\r\n'
    + 'DTSTART:20260615T140000Z\r\nDTEND:20260615T150000Z\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  assert(ev.color === null, `color: ${ev.color}`);
});

test('expandRRULE: Event-Eigenfarbe wird auf alle Instanzen übertragen', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:colrec@x\r\nSUMMARY:Serie\r\n'
    + 'DTSTART:20260601T090000Z\r\nDTEND:20260601T100000Z\r\nCOLOR:tomato\r\n'
    + 'RRULE:FREQ=DAILY;COUNT=3\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [vevent] = parseICS(ics);
  const occ = expandRRULE(vevent, '2026-06-01', '2026-06-10');
  assert(occ.length === 3, `count: ${occ.length}`);
  assert(occ.every((o) => o.color === '#FF6347'), 'all instances keep the color');
});

// #549-Folge: Die '24' -> 0 Sonderregel im TZID-Konverter galt für JEDES Feld,
// nicht nur die Stunde. Dadurch wurde der Tages-Wert 24 zu 0 -> Date.UTC(...,0)
// rutschte in den Vormonat -> ein Termin am 24. landete auf einem falschen Datum
// (Leons Mittwochs-Serie am 24. erschien am Samstag).
test('tzLocalToUTC: Tag 24 bleibt der 24. (nicht in den Vormonat)', () => {
  const r = tzLocalToUTC('2025-09-24T07:25:00', 'Europe/Berlin');
  assert(r === '2025-09-24T05:25:00Z', `24.09. 07:25 CEST -> ${r}`);
});

test('tzLocalToUTC: Minute 24 bleibt erhalten (Sonderregel nur für Stunde)', () => {
  const r = tzLocalToUTC('2025-09-10T08:24:00', 'Europe/Berlin');
  assert(r === '2025-09-10T06:24:00Z', `08:24 CEST -> ${r}`);
});

test('parseICS: TZID-Serie mit DTSTART am 24. behält Datum + Wochentag', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:wed24@x\r\nSUMMARY:Schule\r\n'
    + 'DTSTART;TZID=Europe/Berlin:20250924T072500\r\n'
    + 'DTEND;TZID=Europe/Berlin:20250924T161000\r\n'
    + 'RRULE:FREQ=WEEKLY\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  assert(ev.dtstart.slice(0, 10) === '2025-09-24', `dtstart-Datum: ${ev.dtstart}`);
  // 24.09.2025 ist ein Mittwoch (UTC-Tag des gespeicherten 05:25Z-Instants).
  assert(new Date(ev.dtstart).getUTCDay() === 3, `Wochentag sollte Mi(3) sein: ${ev.dtstart}`);
});

test('expandRRULE: TZID-Serie hält Ortszeit über die DST-Grenze (kein Winter-Drift)', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:tzr@x\r\nSUMMARY:Schule\r\n'
    + 'DTSTART;TZID=Europe/Berlin:20250924T072500\r\nDTEND;TZID=Europe/Berlin:20250924T081000\r\n'
    + 'RRULE:FREQ=WEEKLY\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  const hm = (iso) => new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  const winter = expandRRULE(ev, '2025-12-10', '2025-12-10'); // CET
  const summer = expandRRULE(ev, '2026-04-01', '2026-04-01'); // CEST
  assert(winter.length === 1 && hm(winter[0].dtstart) === '07:25', `Winter 07:25 (nicht 06:25): ${winter[0] && hm(winter[0].dtstart)}`);
  assert(summer.length === 1 && hm(summer[0].dtstart) === '07:25', `Sommer 07:25: ${summer[0] && hm(summer[0].dtstart)}`);
});

// #3083: Ein Windows-Zonenname (Outlook/Exchange) ist keine IANA-Zone, der
// Vorkommen-Start bleibt deshalb zonenlose Wanduhrzeit. Das Ende rechnete
// `new Date(occStart) + duration` - ohne Zone liest das die Prozesszone statt
// die Ziffern fortzuschreiben, und `toISOString()` haengt immer ein `Z` an.
// Start und Ende muessen in derselben Form bleiben, unabhaengig von der
// Prozesszone.
test('expandRRULE: Windows-TZID ohne IANA-Aufloesung haelt Start UND Ende als Wanduhrzeit (#3083)', () => {
  const tz = 'W. Europe Standard Time';
  const ics = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:daily@x\r\nSUMMARY:Daily\r\n`
    + `DTSTART;TZID=${tz}:20261116T081500\r\nDTEND;TZID=${tz}:20261116T083000\r\n`
    + `RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR\r\nEND:VEVENT\r\nEND:VCALENDAR`;
  const [ev] = parseICS(ics);
  const [occ] = expandRRULE(ev, '2026-12-02', '2026-12-02');
  assert(occ.dtstart === '2026-12-02T08:15:00', `dtstart: ${occ.dtstart}`);
  assert(occ.dtend === '2026-12-02T08:30:00', `dtend sollte dieselbe Form haben, kein Z: ${occ.dtend}`);
});

// #3083 Folgefehler: Die Dauer eines Windows-Zonentermins (zonenlose Wanduhr)
// wurde bisher per `new Date(dtstart)` / `new Date(dtend)` gebildet - ohne Zone
// liest das die Ziffern in der Prozesszone, und wenn DTSTART/DTEND eine
// DST-Grenze DIESER Zone einrahmen, gewinnt oder verliert die Dauer selbst
// eine Stunde. Hier rahmt der Master den Berliner Fruehjahrssprung
// (29.03.2026, 02:00 -> 03:00) ein: 01:30-04:30 Wanduhr ist 3h, nicht 2h.
test('expandRRULE: Dauer eines Windows-Zonentermins bleibt ueber die DST-Grenze zonenlose Wanduhrzeit (#3083)', () => {
  const tz = 'W. Europe Standard Time';
  const ics = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:dst-dur@x\r\nSUMMARY:Spring\r\n`
    + `DTSTART;TZID=${tz}:20260329T013000\r\nDTEND;TZID=${tz}:20260329T043000\r\n`
    + `RRULE:FREQ=WEEKLY\r\nEND:VEVENT\r\nEND:VCALENDAR`;
  const [ev] = parseICS(ics);
  const [occ] = expandRRULE(ev, '2026-03-29', '2026-03-29');
  assert(occ.dtstart === '2026-03-29T01:30:00', `dtstart: ${occ.dtstart}`);
  assert(occ.dtend === '2026-03-29T04:30:00', `dtend sollte die volle 3h-Wanduhrdauer behalten: ${occ.dtend}`);
});

// #3083, Codex-Review zu #3142: Ohne DTEND rechnet `applyDuration()` das Ende
// aus DURATION. Fuer einen zonenlosen Start las es die Ziffern in der
// Prozesszone und gab einen UTC-Zeitpunkt mit `Z` zurueck - die Expansion
// bildete die Dauer dann zwischen Wanduhr-Start und UTC-Ende, und mit
// TZ=Europe/Berlin endete ein 08:15-Termin um 07:30. Die Prozesszone wird hier
// fest auf Berlin gestellt, sonst misst der Test auf einem UTC-Runner nichts.
test('expandRRULE: DURATION-Ende eines Windows-Zonentermins bleibt Wanduhrzeit, auch ausserhalb von UTC (#3083)', () => {
  const prevTZ = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  try {
    assert(new Date('2026-12-02T08:15:00').getTimezoneOffset() === -60, 'Reichweite: die Prozesszone ist Berlin');
    const tz = 'W. Europe Standard Time';
    const ics = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:dur@x\r\nSUMMARY:Standup\r\n`
      + `DTSTART;TZID=${tz}:20261202T081500\r\nDURATION:PT15M\r\n`
      + `RRULE:FREQ=WEEKLY\r\nEND:VEVENT\r\nEND:VCALENDAR`;
    const [ev] = parseICS(ics);
    assert(ev.dtend === '2026-12-02T08:30:00', `Master-Ende in der Form des Starts: ${ev.dtend}`);
    const [occ] = expandRRULE(ev, '2026-12-09', '2026-12-09');
    assert(occ.dtstart === '2026-12-09T08:15:00', `dtstart: ${occ.dtstart}`);
    assert(occ.dtend === '2026-12-09T08:30:00', `dtend sollte 15 Minuten nach dem Start liegen: ${occ.dtend}`);
  } finally {
    if (prevTZ === undefined) delete process.env.TZ; else process.env.TZ = prevTZ;
  }
});

// #1269: Beim Schnitt "dieser und alle folgenden" endet die alte Serie EINE
// SEKUNDE VOR ihrem Start am Schnitttag (Open-Xchange), nicht am Vortag. Nur
// den Datumsteil zu lesen laesst den Schnitttag eingeschlossen - und die neue
// Serie beginnt an ihm. Dieselben zwei Zeilen fahren die ICS-Abonnements
// (ics-subscription.js: normalizeRecurrenceOverrides -> expandRRULE), sie lesen
// dieselben fremden Kalender wie der CalDAV-Sync.
test('expandRRULE: UNTIL mit Uhrzeit schneidet den Schnitttag ab (#1269)', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:ox-split@x\r\nSUMMARY:My Appointment\r\n'
    + 'DTSTART;TZID=Europe/Berlin:20260814T170000\r\nDTEND;TZID=Europe/Berlin:20260814T183000\r\n'
    + 'RRULE:FREQ=WEEKLY;WKST=MO;UNTIL=20260918T145959Z;BYDAY=FR\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  // 17:00 Europe/Berlin = 15:00Z, das UNTIL also 14:59:59Z am 18.09. selbst.
  const occ = expandRRULE(ev, '2026-09-01', '2026-09-30').map((o) => o.dtstart);
  assert(!occ.includes('2026-09-18T15:00:00Z'), `18.09. liegt hinter UNTIL: ${occ.join()}`);
  assert(occ.join() === '2026-09-04T15:00:00Z,2026-09-11T15:00:00Z',
    `nur die beiden Freitage davor: ${occ.join()}`);
});

test('expandRRULE: UNTIL als reines Datum schliesst den ganzen Tag ein (#1269)', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:ox-until-date@x\r\nSUMMARY:Ferien\r\n'
    + 'DTSTART;VALUE=DATE:20260901\r\nDTEND;VALUE=DATE:20260902\r\n'
    + 'RRULE:FREQ=DAILY;UNTIL=20260903\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  const occ = expandRRULE(ev, '2026-09-01', '2026-09-30').map((o) => o.dtstart);
  assert(occ.join() === '2026-09-01,2026-09-02,2026-09-03',
    `der UNTIL-Tag zaehlt noch dazu: ${occ.join()}`);
});

// #3145: Google schreibt eine Serie als `DTSTART;TZID=...` mit `BYDAY`. Die
// Expansion lief auf UTC-Tagen, sobald DTSTART in UTC auf einem anderen Tag
// lag - abends westlich von UTC stand die Serie einen Tag zu frueh, frueh
// morgens oestlich einen Tag zu spaet. Gemessen wird in der Zone des Feeds:
// Wochentag, Datum und Uhrzeit, ueber die Umstellung hinweg.
/** @param {string} tzid @param {string} start @param {string} rrule @param {string[]} [extra] */
function googleSeries(tzid, start, rrule, extra = []) {
  const [ev] = parseICS([
    'BEGIN:VCALENDAR', 'PRODID:-//Google Inc//Google Calendar 70.9054//EN', 'VERSION:2.0',
    `X-WR-TIMEZONE:${tzid}`, 'BEGIN:VTIMEZONE', `TZID:${tzid}`, 'END:VTIMEZONE',
    'BEGIN:VEVENT', 'UID:g@google.com', `DTSTART;TZID=${tzid}:${start}`,
    `RRULE:${rrule}`, ...extra, 'SUMMARY:Practice', 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n'));
  return ev;
}
/** @param {string} zone @param {string} iso */
function wallIn(zone, iso) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}
/** @param {string} zone @param {{dtstart: string}[]} occurrences */
function walls(zone, occurrences) {
  return occurrences.map((o) => wallIn(zone, o.dtstart)).join(' | ');
}
const keys = (/** @type {{uid: string}[]} */ occurrences) => occurrences.map((o) => o.uid.split('__')[1]).join();

test('expandRRULE: abends westlich von UTC bleibt die Serie an ihrem Wochentag (#3145)', () => {
  const ev = googleSeries('America/Chicago', '20261019T190000', 'FREQ=WEEKLY;WKST=SU;BYDAY=MO;COUNT=3');
  const occ = expandRRULE(ev, '2026-10-01', '2026-12-31');
  assert(walls('America/Chicago', occ) === 'Mon 2026-10-19 19:00 | Mon 2026-10-26 19:00 | Mon 2026-11-02 19:00',
    walls('America/Chicago', occ));
  // Der Ortstag ist der Schluessel, unter dem die falsch datierte Zeile schon steht.
  assert(keys(occ) === '2026-10-19,2026-10-26,2026-11-02', keys(occ));
});

test('expandRRULE: frueh morgens oestlich von UTC ebenso, auch das letzte vor UNTIL (#3145)', () => {
  // UNTIL ist der Zeitpunkt des dritten Vorkommens, sein UTC-Tag der Sonntag.
  const ev = googleSeries('Europe/Berlin', '20261019T003000', 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20261101T233000Z');
  const occ = expandRRULE(ev, '2026-10-01', '2026-12-31');
  assert(walls('Europe/Berlin', occ) === 'Mon 2026-10-19 00:30 | Mon 2026-10-26 00:30 | Mon 2026-11-02 00:30',
    walls('Europe/Berlin', occ));
});

test('expandRRULE: UNTIL einer Serie, deren UTC-Tag erst nach der Umstellung abweicht (#3145)', () => {
  const ev = googleSeries('Europe/Berlin', '20260323T013000', 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20260405T233000Z');
  const occ = expandRRULE(ev, '2026-03-01', '2026-04-30');
  assert(walls('Europe/Berlin', occ) === 'Mon 2026-03-23 01:30 | Mon 2026-03-30 01:30 | Mon 2026-04-06 01:30',
    walls('Europe/Berlin', occ));
});

test('expandRRULE: mehrere Wochentage und ordinales BYDAY abends (#3145)', () => {
  const two = expandRRULE(googleSeries('America/Chicago', '20261005T190000',
    'FREQ=WEEKLY;BYDAY=MO,TU;UNTIL=20261014T000000Z'), '2026-10-01', '2026-12-31');
  assert(walls('America/Chicago', two) === 'Mon 2026-10-05 19:00 | Tue 2026-10-06 19:00 | Mon 2026-10-12 19:00 | Tue 2026-10-13 19:00',
    walls('America/Chicago', two));
  const monthly = expandRRULE(googleSeries('America/Chicago', '20261012T190000',
    'FREQ=MONTHLY;BYDAY=2MO;COUNT=2'), '2026-10-01', '2026-12-31');
  assert(walls('America/Chicago', monthly) === 'Mon 2026-10-12 19:00 | Mon 2026-11-09 19:00',
    walls('America/Chicago', monthly));
});

test('expandRRULE: EXDATE einer Abendserie trifft ihren Ortstag, auch als reines Datum (#3145)', () => {
  for (const exdate of ['EXDATE;TZID=America/Chicago:20261012T190000', 'EXDATE;VALUE=DATE:20261012']) {
    const occ = expandRRULE(googleSeries('America/Chicago', '20261005T190000',
      'FREQ=WEEKLY;BYDAY=MO;COUNT=3', [exdate]), '2026-10-01', '2026-12-31');
    assert(walls('America/Chicago', occ) === 'Mon 2026-10-05 19:00 | Mon 2026-10-19 19:00',
      `${exdate}: ${walls('America/Chicago', occ)}`);
  }
});

test('expandRRULE: eine Ausnahme nur als alter Tag zaehlt den UTC-Tag des Vorkommens (#3145)', () => {
  // So traegt `normalizeRecurrenceOverrides` eine Ausnahme ohne Rohwert.
  const ev = { ...googleSeries('America/Chicago', '20261005T190000', 'FREQ=WEEKLY;BYDAY=MO;COUNT=3'),
    exdates: ['2026-10-13'], exdateRaws: [{ value: null, legacy: '2026-10-13' }] };
  const occ = expandRRULE(ev, '2026-10-01', '2026-12-31');
  assert(walls('America/Chicago', occ) === 'Mon 2026-10-05 19:00 | Mon 2026-10-19 19:00',
    walls('America/Chicago', occ));
});

test('expandRRULE: eine Ausnahme neben der Uhrzeit der Serie trifft das Vorkommen, das sie meint (#4076)', () => {
  const daily = 'FREQ=DAILY;COUNT=4';
  for (const [name, zone, start, rule, exdate, expected] of [
    // Die Uhrzeit gibt es am Starttag nicht, die Vorkommen stehen eine Stunde daneben.
    ['Start in der Luecke', 'Europe/Berlin', '20270328T023000', daily, ';TZID=Europe/Berlin:20270329T023000', '28,30,31'],
    ['Start in der Luecke, UTC', 'Europe/Berlin', '20270328T023000', daily, ':20270329T003000Z', '28,30,31'],
    ['Start in der Luecke', 'America/Chicago', '20270314T023000', daily, ';TZID=America/Chicago:20270315T023000', '14,16,17'],
    // Bis #4086 rutschte der Start hier auf 23:30 des Vortags.
    ['Luecke um Mitternacht', 'Asia/Beirut', '20270328T003000', daily, ';TZID=Asia/Beirut:20270330T003000', '28,29,31'],
    // Anbieter mit festem UTC-Abstand ueber die Umstellung hinweg.
    ['fester Abstand', 'Europe/Berlin', '20271030T003000', daily, ':20271031T223000Z', '30,31,02'],
    ['fester Abstand, Wochentage', 'America/New_York', '20270301T233000', 'FREQ=WEEKLY;BYDAY=MO,TU;COUNT=6', ':20270316T043000Z', '01,02,08,09,16'],
    // Mitternacht UTC als Tagesangabe.
    ['nur der Tag, in UTC', 'America/Chicago', '20270111T090000', daily, ':20270113T000000Z', '11,12,14'],
    ['nur der Tag, in UTC, Serie kurz daneben', 'America/Chicago', '20270111T170000', daily, ':20270113T000000Z', '11,12,14'],
    ['Mitternacht UTC ist die Uhrzeit der Serie', 'America/Chicago', '20270111T180000', daily, ':20270113T000000Z', '11,13,14'],
  ]) {
    const occ = expandRRULE(googleSeries(zone, start, rule, [`EXDATE${exdate}`]), '2027-01-01', '2027-12-31');
    const days = occ.map((/** @type {any} */ o) => wallIn(zone, o.dtstart).slice(12, 14)).join();
    assert(days === expected, `${name}, ${zone}: ${days}`);
  }
});

test('expandRRULE: ohne BYDAY bleiben Tag und Schluessel, die Uhrzeit haelt ueber die Umstellung (#3145)', () => {
  const ev = googleSeries('America/Chicago', '20261026T190000', 'FREQ=WEEKLY;COUNT=2');
  const occ = expandRRULE(ev, '2026-10-01', '2026-12-31');
  assert(walls('America/Chicago', occ) === 'Mon 2026-10-26 19:00 | Mon 2026-11-02 19:00',
    walls('America/Chicago', occ));
  // Der UTC-Tag am DTSTART, wie die Zeilen heute heissen.
  assert(keys(occ) === '2026-10-27,2026-11-03', keys(occ));
  // Taeglich um 19:00 liegt mal der Folgetag, mal derselbe Tag in UTC: jeder
  // Schluessel bleibt trotzdem einmalig.
  const daily = expandRRULE(googleSeries('America/Chicago', '20260306T190000', 'FREQ=DAILY;COUNT=5'),
    '2026-03-01', '2026-03-31');
  assert(keys(daily) === '2026-03-07,2026-03-08,2026-03-09,2026-03-10,2026-03-11', keys(daily));
});

// `UNTIL=99991231T235959Z` heisst "ohne Ende". Zwei Tage Luft darauf lagen im
// Jahr 10000, und dessen Tagesschluessel las sich als Vergangenheit.
test('expandRRULE: ein UNTIL im Jahr 9999 beendet die Serie nicht (#3145)', () => {
  const occ = expandRRULE(googleSeries('America/Chicago', '20261019T100000',
    'FREQ=WEEKLY;BYDAY=MO;UNTIL=99991231T235959Z'), '2026-10-01', '2027-12-31');
  assert(occ.length === 63, `63 Vorkommen erwartet, waren ${occ.length}`);
});

test('expandRRULE: ein BYDAY, das der Parser nicht anwendet, laesst die Schluessel wie zuvor (#3145)', () => {
  // So nannte sie die Rechnung auf UTC-Tagen: gezaehlt ab dem UTC-Tag des
  // DTSTART, im kurzen Monat auf dessen letzten Tag geklemmt.
  for (const [rule, start, expected] of [
    ['FREQ=MONTHLY;BYDAY=1MO,3MO;COUNT=3', '20261005T190000', '2026-10-06,2026-11-06,2026-12-06'],
    ['FREQ=MONTHLY;BYDAY=5FR;COUNT=2', '20261030T190000', '2026-10-31,2026-11-30'],
    ['FREQ=MONTHLY;COUNT=5', '20261030T190000', '2026-10-31,2026-11-30,2026-12-31,2027-01-31,2027-02-28'],
    ['FREQ=MONTHLY;INTERVAL=4;COUNT=3', '20261030T190000', '2026-10-31,2027-02-28,2027-06-30'],
    ['FREQ=YEARLY;BYMONTH=5;BYDAY=2SU;COUNT=2', '20260510T190000', '2026-05-11,2027-05-11'],
  ]) {
    const occ = expandRRULE(googleSeries('America/Chicago', start, rule), '2026-01-01', '2027-12-31');
    assert(keys(occ) === expected, `${rule}: ${keys(occ)}`);
  }
});

test('expandRRULE: ein UNTIL als reines Datum gibt dem letzten Abend keinen fremden Schluessel (#3145)', () => {
  // Der UTC-Tag des letzten Vorkommens liegt hinter dem UNTIL.
  for (const [rule, expected] of [
    ['FREQ=DAILY;UNTIL=20261103', '2026-10-31,2026-11-01,2026-11-02,2026-11-03,2026-11-04'],
    ['FREQ=WEEKLY;UNTIL=20261113', '2026-10-31,2026-11-07,2026-11-14'],
  ]) {
    const occ = expandRRULE(googleSeries('America/Chicago', '20261030T190000', rule), '2026-01-01', '2027-12-31');
    assert(keys(occ) === expected, `${rule}: ${keys(occ)}`);
  }
});

test('expandRRULE: eine Monatsletzten-Serie behaelt den gezaehlten UTC-Tag als Schluessel (#3145)', () => {
  const occ = expandRRULE(googleSeries('America/Chicago', '20261031T190000',
    'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3'), '2026-10-01', '2027-12-31');
  assert(keys(occ) === '2026-11-01,2026-12-01,2027-01-01', keys(occ));
  const tokyo = expandRRULE(googleSeries('Asia/Tokyo', '20260630T080000', 'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3'),
    '2026-01-01', '2027-12-31');
  assert(keys(tokyo) === '2026-06-29,2026-07-29,2026-08-29', keys(tokyo));
  assert(walls('Asia/Tokyo', tokyo) === 'Tue 2026-06-30 08:00 | Fri 2026-07-31 08:00 | Mon 2026-08-31 08:00', walls('Asia/Tokyo', tokyo));
});

test('expandRRULE: liegt DTSTART vor dem Monatsletzten, nennt der Schluessel den Monat des Vorkommens (#3145)', () => {
  // DTSTART am 1. Juli, in UTC noch der 30. Juni: das erste Vorkommen ist der 31. Juli.
  const occ = expandRRULE(googleSeries('Asia/Tokyo', '20250701T003000', 'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3'),
    '2025-01-01', '2026-12-31');
  assert(walls('Asia/Tokyo', occ) === 'Thu 2025-07-31 00:30 | Sun 2025-08-31 00:30 | Tue 2025-09-30 00:30', walls('Asia/Tokyo', occ));
  assert(keys(occ) === '2025-07-30,2025-08-30,2025-09-30', keys(occ));
});

test('expandRRULE: ein reines Datum mit TZID bleibt ein reines Datum (#3145)', () => {
  for (const zone of ['America/Chicago', 'Europe/Berlin']) {
    for (const [rule, day, expected] of [
      ['FREQ=WEEKLY;BYDAY=MO;COUNT=2', '20261005', '2026-10-05,2026-10-12'],
      ['FREQ=WEEKLY;COUNT=2', '20261005', '2026-10-05,2026-10-12'],
      ...(zone === 'Europe/Berlin' ? [['FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=2', '20260930', '2026-09-30,2026-10-31']] : []),
    ]) {
      const [event] = parseICS(['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:day@test', `DTSTART;TZID=${zone};VALUE=DATE:${day}`,
        `RRULE:${rule}`, 'SUMMARY:Day', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n'));
      const occ = expandRRULE(event, '2026-01-01', '2027-12-31');
      assert(occ.map((/** @type {any} */ o) => o.dtstart).join() === expected, `${zone} ${rule}: ${JSON.stringify(occ)}`);
      assert(keys(occ) === expected, keys(occ));
    }
  }
});

test('expandRRULE: monatlich ohne BYDAY bleibt abends am Tag des DTSTART (#3145)', () => {
  const occ = expandRRULE(googleSeries('America/Chicago', '20261015T190000', 'FREQ=MONTHLY;COUNT=3'),
    '2026-10-01', '2027-12-31');
  assert(walls('America/Chicago', occ) === 'Thu 2026-10-15 19:00 | Sun 2026-11-15 19:00 | Tue 2026-12-15 19:00',
    walls('America/Chicago', occ));
});

// The parser reads text from outside (a feed, an import), so its work has to grow
// with the length of the text and not with its square. Counted steps, no clock:
// twice the text costs about twice the steps (4x when the work is quadratic).
{
  /** @type {Array<[string, (ics: string) => unknown, (n: number) => string]>} */
  const growing = [
    ['VEVENT blocks that never end', parseICS, (n) => 'BEGIN:VEVENT\n'.repeat(n)],
    ['VTODO blocks that never end', parseVTODO, (n) => 'BEGIN:VTODO\n'.repeat(n)],
  ];
  // `^` also matches after a lone carriage return, so both line ends count.
  for (const [lineEnd, end] of [['LF', '\n'], ['CR', '\r']]) {
    for (const prop of ['DTSTART', 'DTEND', 'RECURRENCE-ID', 'EXDATE', 'STATUS', 'RDATE', 'DURATION']) {
      growing.push([`${prop} lines without a value in a VEVENT (${lineEnd})`, parseICS,
        (n) => `BEGIN:VEVENT\nUID:a\nDTSTART:20260501T100000Z\n${`${prop};X${end}`.repeat(n)}END:VEVENT`]);
    }
    for (const prop of ['DUE', 'DTSTART', 'RELATED-TO', 'CATEGORIES']) {
      growing.push([`${prop} lines without a value in a VTODO (${lineEnd})`, parseVTODO,
        (n) => `BEGIN:VTODO\nUID:a\n${`${prop};X${end}`.repeat(n)}END:VTODO`]);
    }
  }
  for (const [name, parser, text] of growing) {
    test(`linear: ${name}`, () => {
      const once = countSteps(() => parser(text(100)));
      const twice = countSteps(() => parser(text(200)));
      assert(once > 100, `the counter saw the search: ${once}`);
      assert(twice < once * 2.5, `200 lines cost ${(twice / once).toFixed(2)} times the steps of 100 (${once} -> ${twice})`);
    });
  }
}

test('blocks: text between BEGIN and the next END, and an unfinished block at the end is none', () => {
  const event = (/** @type {string} */ uid) => `BEGIN:VEVENT\nUID:${uid}\nDTSTART:20260501T100000Z\nEND:VEVENT\n`;
  const uids = (/** @type {string} */ ics) => parseICS(ics).map((/** @type {any} */ e) => e.uid).join();
  assert(uids(`${event('a')}noise\n${event('b')}BEGIN:VEVENT\nUID:c\nDTSTART:20260501T100000Z\n`) === 'a,b', uids(event('a')));
  assert(uids(`END:VEVENT\n${event('a')}`) === 'a', 'an END before the first BEGIN');
  assert(uids(`BEGIN:VEVENT\nUID:open\n${event('a')}${event('b')}`) === 'open,b', 'a block without END runs to the next END');
});

test('a parameter list ends with its line', () => {
  const [ev] = parseICS('BEGIN:VEVENT\nUID:a\nDTSTART;TZID=Europe/Berlin:20260501T100000\nDTEND;BROKEN\nSUMMARY:x\nSTATUS;BROKEN\nLOCATION:CANCELLED\nEND:VEVENT');
  assert(ev.dtstart === '2026-05-01T08:00:00Z', ev.dtstart);
  assert(ev.dtend === null && ev.status === null, JSON.stringify([ev.dtend, ev.status]));
});

test('many RELATED-TO children keep their order, each once', () => {
  const [todo] = parseVTODO('BEGIN:VTODO\nUID:p\nRELATED-TO;RELTYPE=CHILD:a\nRELATED-TO;RELTYPE=CHILD:b\nRELATED-TO;RELTYPE=CHILD:a\nEND:VTODO');
  assert(todo.childUids.join() === 'a,b', todo.childUids.join());
});

// --- What one run over a foreign calendar may take ------------------------
{
  const series = (/** @type {Record<string, any>} */ extra = {}) => ({ uid: 'a', summary: 's', description: null, location: null, allDay: true, dtstart: '2026-01-01', dtend: null, rrule: 'RRULE:FREQ=DAILY', exdates: [], ...extra });
  const limit = (/** @type {() => unknown} */ fn) => { try { fn(); return 'accepted'; } catch (err) { const e = /** @type {any} */ (err); return `${e.what} ${e.limit}`; } };

  test('limit: all series of a run share one allowance, and it ends the run while it expands', () => {
    const budget = icsParser.createExpansionBudget?.();
    const run = countOccurrences(() => { for (let i = 0; i < 100; i++) expandRRULE(series(), '2026-01-01', '2027-06-30', budget); });
    assert(run.built === 50_000, `${run.built} occurrences built`);
    assert(run.error?.what === 'occurrences' && run.error.limit === 50_000, String(run.error));
  });

  test('limit: dates looked at count too, when a series yields nothing in the window', () => {
    const budget = icsParser.createExpansionBudget?.();
    const old = series({ dtstart: '2000-01-01' });
    const run = countOccurrences(() => { for (let i = 0; i < 334; i++) expandRRULE(old, '2026-01-01', '2027-06-30', budget); });
    assert(run.built === 0, `${run.built}`);
    assert(run.error?.what === 'steps' && run.error.limit === 500_000, String(run.error));
  });

  test('limit: the text of all occurrences together', () => {
    const budget = icsParser.createExpansionBudget?.();
    const run = countOccurrences(() => expandRRULE(series({ description: 'x'.repeat(100_000) }), '2026-01-01', '2027-06-30', budget));
    assert(run.error?.what === 'text', String(run.error));
    assert(run.built <= 336, `${run.built} occurrences built`);
  });

  test('limit: entries and EXDATE values, each up to the number', () => {
    const event = (/** @type {string} */ body) => `BEGIN:VEVENT\nUID:a\nDTSTART;VALUE=DATE:20260101\n${body}END:VEVENT\n`;
    const read = (/** @type {string} */ ics, /** @type {number | undefined} */ maxEntries) => limit(() => parseICS(ics, { maxEntries }));
    assert(read(event('').repeat(3), 3) === 'accepted', '3 of 3');
    assert(read(event('').repeat(4), 3) === 'entries 3', '4 of 3');
    assert(read(event('EXDATE;VALUE=DATE:20260102,20260103\n').repeat(2), 3) === 'entries 3', 'EXDATE values over two events');
    assert(read(event('').repeat(4), undefined) === 'accepted', 'without a number there is no limit');
  });
}

// ── Wanduhrzeiten in den Stunden um eine Umstellung (#4086) ─────────────────────

const SHIFTED_WALLS = [
  ['Australia/Sydney', '20270403T190000', '2027-04-03T08:00:00Z'],
  ['America/New_York', '20270314T040000', '2027-03-14T08:00:00Z'],
  ['Europe/Berlin', '20270328T013000', '2027-03-28T00:30:00Z'],
  ['Pacific/Auckland', '20270926T003000', '2027-09-25T12:30:00Z'],
];
const nearShift = (/** @type {string[]} */ ...lines) => [
  'BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:shift@x', 'SUMMARY:S', ...lines, 'END:VEVENT', 'END:VCALENDAR',
].join('\r\n');

for (const [zone, wall, instant] of SHIFTED_WALLS) {
  test(`parseICS: ${zone} ${wall} is read at its own instant, start, end and due (#4086)`, () => {
    const [start] = parseICS(nearShift(`DTSTART;TZID=${zone}:${wall}`, 'DURATION:PT1H'));
    assert(start.dtstart === instant, `dtstart ${start.dtstart}`);
    assert(Date.parse(String(start.dtend)) - Date.parse(instant) === 3600000, `dtend by duration ${start.dtend}`);
    const [end] = parseICS(nearShift('DTSTART:20270101T000000Z', `DTEND;TZID=${zone}:${wall}`));
    assert(end.dtend === instant, `dtend ${end.dtend}`);
    const [todo] = parseVTODO(`BEGIN:VTODO\r\nUID:t\r\nSUMMARY:T\r\nDUE;TZID=${zone}:${wall}\r\nEND:VTODO`);
    assert(todo.due === instant, `due ${todo.due}`);
  });
}

test('expandRRULE: a series that starts next to a clock change keeps its wall clock, its keys stay (#4086)', () => {
  const days = (/** @type {any} */ ev) => expandRRULE(ev, '2027-03-20', '2027-04-04');
  const [weekly] = parseICS(nearShift('DTSTART;TZID=Europe/Berlin:20270328T013000', 'RRULE:FREQ=WEEKLY;COUNT=2'));
  assert(JSON.stringify(days(weekly).map((o) => [o.uid, o.dtstart])) === JSON.stringify([
    // The key names the day the old clock gave the start: people and reminders hang on it.
    ['shift@x__2027-03-27', '2027-03-28T00:30:00Z'], ['shift@x__2027-04-03', '2027-04-03T23:30:00Z'],
  ]), JSON.stringify(days(weekly)));
});

test('expandRRULE: a rule with its own day of the month keeps the keys of that day (#4086)', () => {
  // The old clock gave this start 23:30 of the 29th, its occurrences stood on the days the rule names.
  const [last] = parseICS(nearShift('DTSTART;TZID=Pacific/Auckland:20350930T003000', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3'));
  assert(keys(expandRRULE(last, '2035-09-01', '2036-02-01')) === '2035-09-30,2035-10-31,2035-11-30',
    keys(expandRRULE(last, '2035-09-01', '2036-02-01')));
});

for (const [zone, start, rule, expected] of [
  ['Pacific/Auckland', '20350930T003000', 'FREQ=MONTHLY;BYMONTHDAY=30;COUNT=3', '2035-09-29,2035-10-29,2035-11-29'],
  ['Australia/Sydney', '20351007T003000', 'FREQ=MONTHLY;BYMONTHDAY=7;COUNT=3', '2035-10-06,2035-11-06,2035-12-06'],
  ['Asia/Beirut', '20270328T003000', 'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=28', '2027-03-27'],
]) {
  test(`expandRRULE: ${zone}, ${rule}: a day of the month nobody applies leaves the keys as they were (#4086)`, () => {
    const [event] = parseICS(nearShift(`DTSTART;TZID=${zone}:${start}`, `RRULE:${rule}`));
    const got = keys(expandRRULE(event, `${start.slice(0, 4)}-01-01`, `${Number(start.slice(0, 4)) + 1}-02-01`));
    assert(got === expected, got);
  });
}

test('parseICS: the keys of exceptions and moved occurrences stay as they were stored (#4086)', () => {
  const [master, moved] = /** @type {any[]} */ (icsParser.normalizeRecurrenceOverrides(parseICS([
    nearShift('DTSTART;TZID=Europe/Berlin:20270321T013000', 'RRULE:FREQ=DAILY', 'EXDATE;TZID=Europe/Berlin:20270328T013000'),
    nearShift('DTSTART;TZID=Europe/Berlin:20270328T090000', 'RECURRENCE-ID;TZID=Europe/Berlin:20270328T013000'),
  ].join('\r\n'))));
  assert(master.exdates[0] === '2027-03-27', String(master.exdates));
  assert(moved.uid === 'shift@x::2027-03-27', moved.uid);
});

test('parseICS: X-APPLE-TRAVEL-DURATION parses valid ISO 8601 durations into minutes (#2536)', () => {
  const cases = [
    ['X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT30M', 30],
    ['X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT1H15M', 75],
    ['X-APPLE-TRAVEL-DURATION;VALUE=DURATION:+PT45M', 45],
    ['X-APPLE-TRAVEL-DURATION;VALUE=DURATION:P0DT0H30M0S', 30],
    ['X-APPLE-TRAVEL-DURATION:PT20M', 20],
    ['X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT1800S', 30],
    ['X-APPLE-TRAVEL-DURATION;VALUE=DURATION:P1D', 1440],
    ['X-APPLE-TRAVEL-DURATION;VALUE=DURATION:pt15m', 15],
  ];
  for (const [line, expected] of cases) {
    const ics = `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:tr@x\r\nSUMMARY:Dentist\r\nDTSTART:20260615T100000Z\r\nDTEND:20260615T110000Z\r\n${line}\r\nEND:VEVENT\r\nEND:VCALENDAR`;
    const [ev] = parseICS(ics);
    assert(ev.travelMinutes === expected, `${line}: expected ${expected}, got ${ev.travelMinutes}`);
    assert(ev.dtstart === '2026-06-15T10:00:00Z', `${line}: must not alter dtstart`);
    assert(ev.dtend === '2026-06-15T11:00:00Z', `${line}: must not alter dtend`);
  }
});

test('parseICS: X-APPLE-TRAVEL-DURATION ignores absent, zero, negative, invalid and absurd values (#2536)', () => {
  const ignored = [
    null,
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT0M',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:-PT30M',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT99999999999999999999M',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT0S',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:P0D',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:P',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:-PT',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:invalid',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:P2D',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT25H',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:P9999D',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT10S',
    'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:P1DT1M',
  ];
  for (const line of ignored) {
    const lines = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:tr@x', 'SUMMARY:Dentist', 'DTSTART:20260615T100000Z'];
    if (line) lines.push(line);
    lines.push('END:VEVENT', 'END:VCALENDAR');
    const [ev] = parseICS(lines.join('\r\n'));
    assert(ev.travelMinutes === null, `${line ?? '(absent)'}: expected null, got ${ev.travelMinutes}`);
  }
});

test('expandRRULE: preserves travelMinutes on expanded occurrences (#2536)', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:tr-rec@x\r\nSUMMARY:Checkup\r\nDTSTART:20260615T100000Z\r\nDTEND:20260615T110000Z\r\nRRULE:FREQ=WEEKLY;COUNT=2\r\nX-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT45M\r\nEND:VEVENT\r\nEND:VCALENDAR';
  const [ev] = parseICS(ics);
  const occ = expandRRULE(ev, '2026-06-01', '2026-06-30');
  assert(occ.length === 2, `expected 2, got ${occ.length}`);
  assert(occ[0].travelMinutes === 45, `occ[0]: ${occ[0].travelMinutes}`);
  assert(occ[1].travelMinutes === 45, `occ[1]: ${occ[1].travelMinutes}`);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
