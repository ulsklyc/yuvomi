/**
 * Test: Zustand und Speichern des Monats-Editors (public/pages/schedule/month-editor-state.ts).
 * Zweck: das DOM-freie Herz des Editors - Eintragen mit "gleich dem Gespeicherten = nichts",
 *        Striche und Rueckgaengig, Tag-fuer-Tag-Weiterrucken, die Anfragen je Person
 *        (frei ist ein Override, Leeren loescht) und die Zaehlung eines 24-h-Dienstes.
 * Ausfuehren: npm run test:schedule-month-editor
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./test-browser-loader.mjs', import.meta.url);

const S = await import('../public/pages/schedule/month-editor-state.ts');
const { tally } = await import('../public/pages/schedule/shared.ts');

const EARLY = { id: 1, name: 'Early', start_time: '06:00', end_time: '14:00' };
const NIGHT = { id: 2, name: 'Night', start_time: '22:00', end_time: '06:00' };
const FULL = { id: 3, name: '24h', start_time: '08:00', end_time: '08:00' };
const TYPES = [EARLY, NIGHT, FULL];
const BY_ID = new Map(TYPES.map((type) => [type.id, type]));
const MONTH = '2026-12';

/** Ein Editor mit geladenem Dezember fuer Person 7: der 2. ist ein Override (Frueh), der 3. kommt aus dem Rhythmus (Nacht). */
function editor() {
  const st = S.createEditorState();
  const days = S.gridDays(MONTH, 1);
  S.setBaseline(st, 7, S.buildBaseline([
    { date_key: '2026-12-02', source: 'override', shift_type_id: 1, note: 'Tausch mit Kim', field_values: {} },
    { date_key: '2026-12-03', source: 'pattern', shift_type_id: 2 },
    { date_key: '2026-12-04', source: 'override', shift_type_id: null },
    { date_key: '2026-12-04', source: 'extra', shift_type_id: 1 },
    { date_key: '2026-11-30', source: 'pattern', shift_type_id: 1 },
    { date_key: '2026-11-30', source: 'pattern', shift_type_id: 2 },
  ], days));
  return st;
}
const paint = (/** @type {any} */ st, /** @type {any} */ userId, /** @type {any} */ dateKey, /** @type {any} */ value) => { S.beginStroke(st); const changed = S.applyValue(st, userId, dateKey, value); S.endStroke(st); return changed; };

test('Raster: volle Wochen ab dem Wochenstart des Haushalts', () => {
  const monday = S.gridDays(MONTH, 1);
  assert.equal(monday[0], '2026-11-30');
  assert.equal(monday.at(-1), '2027-01-03');
  assert.equal(monday.length % 7, 0);
  assert.equal(S.gridDays(MONTH, 0)[0], '2026-11-29');
  assert.equal(S.gridDays(MONTH, 6)[0], '2026-11-28');
});

test('Monatsrechnung: Ende, Schritt ueber das Jahr, Folgetag nur im Monat', () => {
  assert.equal(S.monthEnd('2028-02'), '2028-02-29');
  assert.equal(S.shiftMonth('2026-12', 1), '2027-01');
  assert.equal(S.shiftMonth('2026-01', -1), '2025-12');
  assert.equal(S.nextDayInMonth('2026-12-30', MONTH), '2026-12-31');
  assert.equal(S.nextDayInMonth('2026-12-31', MONTH), null);
});

test('Grundstand: erste Zeile steht fuer den Tag, alle Zeilen und Zusatzschichten zaehlen mit', () => {
  const st = editor();
  const base = (/** @type {any} */ day) => S.baseOf(st, 7, day);
  assert.deepEqual([base('2026-12-02').value, base('2026-12-02').source, base('2026-12-02').hasNote, base('2026-12-02').hasFields], ['type:1', 'override', true, false]);
  assert.deepEqual([base('2026-12-03').value, base('2026-12-03').source, base('2026-12-03').hasNote], ['type:2', 'pattern', false]);
  assert.deepEqual([base('2026-12-04').value, base('2026-12-04').extras, base('2026-12-04').extraValues], ['free', 1, ['type:1']]);
  assert.deepEqual([base('2026-12-05').value, base('2026-12-05').source, base('2026-12-05').rows], [null, null, 0]);
  assert.equal(base('2026-11-30').value, 'type:1', 'Stundenplan-Tag mit zwei Zeilen: die erste gilt');
  assert.deepEqual(base('2026-11-30').rowValues, ['type:1', 'type:2']);
  assert.equal(base('2026-11-30').rows, 2);
});

test('Eintragen: ein neuer Wert ist ungespeichert und zeigt sich in der Zelle', () => {
  const st = editor();
  assert.equal(paint(st, 7, '2026-12-05', 'type:1'), true);
  const view = S.viewOf(st, 7, '2026-12-05');
  assert.deepEqual([view.value, view.source, view.pending, view.rowValues], ['type:1', 'override', true, ['type:1']]);
  assert.equal(S.pendingCount(st), 1);
});

test('Eintragen: was schon gespeichert oder im Rhythmus geplant ist, aendert nichts', () => {
  const st = editor();
  assert.equal(paint(st, 7, '2026-12-02', 'type:1'), false, 'gleich dem Override');
  assert.equal(paint(st, 7, '2026-12-03', 'type:2'), false, 'gleich dem Rhythmus');
  assert.equal(paint(st, 7, '2026-12-04', 'free'), false, 'frei ist schon gespeichert');
  assert.equal(S.pendingCount(st), 0);
  assert.equal(st.history.length, 0, 'kein Strich fuer eine Nicht-Aenderung');
});

test('Eintragen: auf den Grundwert zurueckmalen nimmt die Aenderung wieder heraus', () => {
  const st = editor();
  paint(st, 7, '2026-12-02', 'type:2');
  assert.equal(S.pendingCount(st), 1);
  assert.equal(paint(st, 7, '2026-12-02', 'type:1'), true);
  assert.equal(S.pendingCount(st), 0);
});

test('Stundenplan-Tag mit zwei Zeilen: die Schichtart der ersten Zeile ist KEIN No-op, ein einzelner Eintrag schon', () => {
  const st = editor();
  assert.equal(paint(st, 7, '2026-11-30', 'type:1'), true, 'zwei Zeilen werden auf eine reduziert');
  assert.equal(S.viewOf(st, 7, '2026-11-30').pending, true);
  assert.equal(paint(st, 7, '2026-12-03', 'type:2'), false, 'ein einzelner Rhythmus-Eintrag');
});

test('Notiz und Feldwerte: Leeren kostet beide, eine andere Schichtart nur die Feldwerte', () => {
  const st = editor();
  S.setBaseline(st, 8, S.buildBaseline([
    { date_key: '2026-12-02', source: 'override', shift_type_id: 1, note: null, field_values: { 5: 'Station 3' } },
    { date_key: '2026-12-03', source: 'override', shift_type_id: 1, note: 'Tausch', field_values: {} },
    { date_key: '2026-12-04', source: 'pattern', shift_type_id: 1, note: null, field_values: {} },
  ], S.gridDays(MONTH, 1)));
  paint(st, 8, '2026-12-02', 'type:2'); // andere Art, Feldwerte weg
  paint(st, 8, '2026-12-03', 'type:2'); // andere Art, nur die Notiz: bleibt
  paint(st, 8, '2026-12-04', S.CLEAR); // kein Override: nichts zu verlieren
  paint(st, 7, '2026-12-02', S.CLEAR); // Notiz weg
  const lost = S.detailLoss(st).map(({ userId, dateKey }) => `${userId}:${dateKey}`).sort();
  assert.deepEqual(lost, ['7:2026-12-02', '8:2026-12-02']);
});

test('Leeren: nur ein gespeicherter Override hat etwas zu leeren', () => {
  const st = editor();
  assert.equal(paint(st, 7, '2026-12-03', S.CLEAR), false, 'Rhythmus-Tag');
  assert.equal(paint(st, 7, '2026-12-05', S.CLEAR), false, 'leerer Tag');
  assert.equal(paint(st, 7, '2026-12-02', S.CLEAR), true, 'Override');
  const view = S.viewOf(st, 7, '2026-12-02');
  assert.deepEqual([view.value, view.source, view.pending], [null, 'cleared', true]);
});

test('Leeren auf einem Rhythmus-Tag mit Ungespeichertem nimmt nur das Ungespeicherte zurueck', () => {
  const st = editor();
  paint(st, 7, '2026-12-03', 'free');
  assert.equal(S.pendingCount(st), 1);
  paint(st, 7, '2026-12-03', S.CLEAR);
  assert.equal(S.pendingCount(st), 0, 'der Rhythmus-Tag hat keinen Override: das Leeren nimmt nur das Ungespeicherte zurueck');
});

test('Strich: ein Zug ueber mehrere Tage ist EIN Rueckgaengig', () => {
  const st = editor();
  S.beginStroke(st);
  for (const day of ['2026-12-08', '2026-12-09', '2026-12-10']) S.applyValue(st, 7, day, 'type:1');
  S.endStroke(st);
  assert.equal(S.pendingCount(st), 3);
  assert.equal(st.history.length, 1);
  const touched = S.undoStroke(st);
  assert.equal(/** @type {any} */ (touched).length, 3);
  assert.equal(S.pendingCount(st), 0);
  assert.equal(S.undoStroke(st), null, 'nichts mehr zurueckzunehmen');
});

test('Rueckgaengig stellt den vorigen Ungespeichert-Wert her, nicht den Grundwert', () => {
  const st = editor();
  paint(st, 7, '2026-12-08', 'type:1');
  paint(st, 7, '2026-12-08', 'type:2');
  S.undoStroke(st);
  assert.equal(S.viewOf(st, 7, '2026-12-08').value, 'type:1');
  S.undoStroke(st);
  assert.equal(S.viewOf(st, 7, '2026-12-08').value, null);
});

test('Rueckgaengig reicht ueber Personen: der Strich merkt sich seine Person', () => {
  const st = editor();
  S.setBaseline(st, 8, S.buildBaseline([], S.gridDays(MONTH, 1)));
  paint(st, 7, '2026-12-08', 'type:1');
  paint(st, 8, '2026-12-08', 'type:2');
  assert.deepEqual(S.pendingByUser(st), [{ userId: 7, count: 1 }, { userId: 8, count: 1 }]);
  const touched = S.undoStroke(st);
  assert.deepEqual(touched, [{ userId: 8, dateKey: '2026-12-08' }]);
  assert.deepEqual(S.pendingByUser(st), [{ userId: 7, count: 1 }]);
});

test('Ungespeichertes ueberlebt Personen- und Monatswechsel (der Zustand haengt an Person und Tag)', () => {
  const st = editor();
  paint(st, 7, '2026-12-08', 'type:1');
  S.setBaseline(st, 8, S.buildBaseline([], S.gridDays(MONTH, 1)));
  assert.equal(S.viewOf(st, 8, '2026-12-08').pending, false);
  assert.equal(S.viewOf(st, 7, '2026-12-08').pending, true);
  S.setBaseline(st, 7, S.buildBaseline([], S.gridDays('2027-01', 1)));
  assert.equal(S.viewOf(st, 7, '2026-12-08').pending, true);
  assert.equal(S.pendingCount(st), 1);
});

test('Tag fuer Tag: der Cursor rueckt weiter und bleibt am Monatsende stehen', () => {
  let cursor = '2026-12-29';
  const seen = [];
  for (let i = 0; i < 4; i += 1) {
    seen.push(cursor);
    const next = S.nextDayInMonth(cursor, MONTH);
    if (!next) break;
    cursor = next;
  }
  assert.deepEqual(seen, ['2026-12-29', '2026-12-30', '2026-12-31']);
});

test('Tasten: 1-9 die N-te Schichtart, 0 frei, Rueck/Entf leeren, sonst nichts', () => {
  assert.equal(S.valueForKey('1', TYPES), 'type:1');
  assert.equal(S.valueForKey('3', TYPES), 'type:3');
  assert.equal(S.valueForKey('4', TYPES), null, 'es gibt keine vierte Schichtart');
  assert.equal(S.valueForKey('0', TYPES), 'free');
  assert.equal(S.valueForKey('Backspace', TYPES), 'clear');
  assert.equal(S.valueForKey('Delete', TYPES), 'clear');
  assert.equal(S.valueForKey('a', TYPES), null);
});

test('Anfragen: eine je Person, frei ist ein Override (null), Leeren geht in clear', () => {
  const st = editor();
  S.setBaseline(st, 8, S.buildBaseline([{ date_key: '2026-12-10', source: 'override', shift_type_id: 1 }], S.gridDays(MONTH, 1)));
  paint(st, 7, '2026-12-09', 'type:2');
  paint(st, 7, '2026-12-08', 'free');
  paint(st, 7, '2026-12-02', S.CLEAR);
  paint(st, 8, '2026-12-10', S.CLEAR);
  assert.deepEqual(S.buildPayloads(st), [
    { user_id: 7, days: [{ date_key: '2026-12-08', shift_type_id: null }, { date_key: '2026-12-09', shift_type_id: 2 }], clear: ['2026-12-02'] },
    { user_id: 8, days: [], clear: ['2026-12-10'] },
  ]);
});

test('Anfragen: eine Person ohne Aenderung bekommt keine, mehr als 366 Tage werden geteilt', () => {
  const st = editor();
  assert.deepEqual(S.buildPayloads(st), []);
  S.setBaseline(st, 9, new Map());
  S.beginStroke(st);
  let day = '2026-01-01';
  for (let i = 0; i < 400; i += 1) { S.applyValue(st, 9, day, 'type:1'); day = S.nextDayInMonth(day, day.slice(0, 7)) ?? `${S.shiftMonth(day.slice(0, 7), 1)}-01`; }
  S.endStroke(st);
  const payloads = S.buildPayloads(st);
  assert.deepEqual(payloads.map((payload) => payload.days.length), [366, 34]);
  assert.ok(payloads.every((payload) => payload.user_id === 9));
});

test('Speichern: ein PUT je Person auf /schedule/overrides/bulk, danach ist nichts mehr ungespeichert', async () => {
  const st = editor();
  S.setBaseline(st, 8, S.buildBaseline([], S.gridDays(MONTH, 1)));
  paint(st, 7, '2026-12-09', 'type:2');
  paint(st, 7, '2026-12-02', S.CLEAR);
  paint(st, 8, '2026-12-11', 'type:1');
  const /** @type {any[]} */ calls = [];
  const total = await S.savePending(st, async (path, body) => {
    calls.push([path, body]);
    return { data: { written: /** @type {any} */ (body).days.length, cleared: /** @type {any} */ (body).clear.length } };
  });
  assert.equal(total, 3);
  assert.deepEqual(calls.map(([path, body]) => [path, body.user_id]), [['/schedule/overrides/bulk', 7], ['/schedule/overrides/bulk', 8]]);
  assert.equal(S.pendingCount(st), 0);
  assert.equal(st.history.length, 0);
});

test('Speichern: scheitert die zweite Person, bleibt nur ihr Rest ungespeichert - nichts wird doppelt geschickt', async () => {
  const st = editor();
  S.setBaseline(st, 8, S.buildBaseline([], S.gridDays(MONTH, 1)));
  paint(st, 7, '2026-12-09', 'type:2');
  paint(st, 8, '2026-12-11', 'type:1');
  const boom = new Error('nope');
  await assert.rejects(S.savePending(st, async (_path, body) => { if (/** @type {any} */ (body).user_id === 8) throw boom; return { data: {} }; }), (error) => {
    assert.equal(error, boom);
    assert.deepEqual(/** @type {any} */ (error).savedUserIds, [7]);
    assert.equal(/** @type {any} */ (error).savedCount, 1);
    return true;
  });
  assert.deepEqual(S.pendingByUser(st), [{ userId: 8, count: 1 }]);
  const /** @type {any[]} */ retry = [];
  await S.savePending(st, async (_path, body) => { retry.push(/** @type {any} */ (body).user_id); return { data: {} }; });
  assert.deepEqual(retry, [8]);
});

test('Speichern: nach einem Teilfehler hat Undo keine Striche der schon gespeicherten Person mehr', async () => {
  const st = editor();
  S.setBaseline(st, 8, S.buildBaseline([], S.gridDays(MONTH, 1)));
  paint(st, 7, '2026-12-09', 'type:2');
  paint(st, 8, '2026-12-11', 'type:1');
  paint(st, 7, '2026-12-12', 'type:1');
  await assert.rejects(S.savePending(st, async (_path, body) => { if (/** @type {any} */ (body).user_id === 8) throw new Error('x'); return { data: {} }; }));
  assert.equal(st.history.length, 1, 'nur der Strich der Person 8 bleibt');
  assert.deepEqual(S.undoStroke(st), [{ userId: 8, dateKey: '2026-12-11' }]);
  assert.equal(S.undoStroke(st), null);
});

test('Speichern: scheitert schon die erste Anfrage, bleibt alles ungespeichert', async () => {
  const st = editor();
  paint(st, 7, '2026-12-09', 'type:2');
  await assert.rejects(S.savePending(st, async () => { throw new Error('offline'); }));
  assert.equal(S.pendingCount(st), 1);
});

test('Zaehlung: ein 24-h-Dienst zaehlt 24 Stunden und keine Nachtschicht, frei zaehlt nicht als Schicht', () => {
  const st = editor();
  paint(st, 7, '2026-12-05', 'type:3');
  paint(st, 7, '2026-12-06', 'type:2');
  paint(st, 7, '2026-12-07', 'free');
  const totals = tally(S.monthEntries(st, 7, MONTH, BY_ID));
  // Frueh (2.) 8 h + Nacht (3., Rhythmus) 8 h + Nacht (6.) 8 h + 24-h-Dienst (5.) 24 h + Zusatz-Frueh (4.) 8 h; der 4. ist frei, der 7. auch.
  assert.equal(totals.minutes, (8 + 8 + 8 + 24 + 8) * 60);
  assert.equal(totals.shifts, 5);
  assert.equal(totals.full24, 1);
  assert.equal(totals.nights, 2);
  assert.equal(totals.freeDays, 2);
});

test('Summen zaehlen wie Statistik: alle Zeilen eines Stundenplan-Tages und Zusatzschichten', () => {
  const st = editor();
  const totals = tally(S.monthEntries(st, 7, MONTH, BY_ID));
  // 2. Frueh 8 h, 3. Nacht 8 h, 4. frei + Zusatz-Frueh 8 h. Die zwei Zeilen vom 30.11. liegen ausserhalb des Monats.
  assert.equal(totals.minutes, 24 * 60);
  assert.equal(totals.shifts, 3);
  paint(st, 7, '2026-12-04', 'type:3');
  assert.equal(tally(S.monthEntries(st, 7, MONTH, BY_ID)).minutes, (8 + 8 + 24 + 8) * 60, 'Zusatzschicht bleibt neben dem Override');
});

test('Zaehlung je Schichtart folgt dem, was die Zellen zeigen (Ungespeichertes und Leeren eingerechnet)', () => {
  const st = editor();
  paint(st, 7, '2026-12-05', 'type:1');
  paint(st, 7, '2026-12-02', S.CLEAR);
  const counts = S.valueCounts(st, 7, MONTH);
  assert.equal(counts.get('type:1'), 2, 'der 5. neu und die Zusatzschicht am 4.; der 2. ist geleert');
  assert.equal(counts.get('type:2'), 1);
  assert.equal(counts.get('free'), 1);
});

// Ein Tag, der auf "Zurueck zum Plan" gesetzt ist, verschwand aus den Summen, statt seine Rotationsschicht zu zaehlen
// (Sam blieb bei 19 Schichten, nach dem Speichern waren es 21).
test('ein auf den Plan zurueckgesetzter Tag zaehlt die Schichten seiner Rotation, in Summen und Pinselzahlen', () => {
  const st = S.createEditorState({ rotationOf: (userId, dateKey) => (Number(userId) === 7 && dateKey === '2026-12-02' ? [2] : []) });
  S.setBaseline(st, 7, S.buildBaseline([{ date_key: '2026-12-02', source: 'override', shift_type_id: 1, note: null, field_values: {} }], S.gridDays(MONTH, 1)));
  const before = S.valueCounts(st, 7, MONTH);
  assert.equal(before.get('type:1'), 1);
  paint(st, 7, '2026-12-02', S.CLEAR);
  const counts = S.valueCounts(st, 7, MONTH);
  assert.equal(counts.get('type:1') ?? 0, 0, 'der Override ist weg');
  assert.equal(counts.get('type:2'), 1, 'die Rotation zaehlt wieder (Nacht)');
  const totals = tally(S.monthEntries(st, 7, MONTH, BY_ID));
  assert.equal(totals.shifts, 1);
  assert.equal(totals.nights, 1, 'und in den Summen');
});

test('Dirty-Signatur: leer (wie das Feld im Markup) ohne Aenderung, wieder leer nach Rueckgaengig', () => {
  const st = editor();
  assert.equal(S.pendingSignature(st), '');
  paint(st, 7, '2026-12-05', 'type:1');
  assert.notEqual(S.pendingSignature(st), '');
  S.undoStroke(st);
  assert.equal(S.pendingSignature(st), '');
});

// Die Obergrenze des Clients und die des Servers sind zwei Zahlen; weicht eine ab, scheitert ein grosser Monat erst am 400.
test('the client bulk chunk size equals the server cap', async () => {
  const { MAX_BULK_OVERRIDE_DAYS } = await import('../server/services/schedule-fields.js');
  assert.equal(S.MAX_BULK_DAYS, MAX_BULK_OVERRIDE_DAYS);
});
