/**
 * Modul: Medikamenten-Logik-Test
 * Zweck: Reine Funktionen computeDueDoses (days_mask/Zeitfenster/Zeitraum-Bucketing),
 *        computeAdherence und refillState plus Wochentags-Masken-Helfer. DOM-frei.
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-health-meds.js
 */
import assert from 'node:assert/strict';
import { litDocument, markupOf, mountedMarkup, nodesMarkup } from './lit-markup.js';
import test from 'node:test';
import { FakeElement, parseHtml, select } from './fake-dom.js';
import { sheet, px, PHONE, DESKTOP } from './css-cascade.js';

const {
  WEEKDAY_COUNT,
  weekdayIndex,
  daysMaskMatches,
  daysMaskToIndices,
  indicesToDaysMask,
  computeDueDoses,
  computeAdherence,
  refillState,
  parseLogInstant,
  toLocalStamp,
  prnDoseState,
  splitRemaining,
  scheduledLogs,
  createDoseAttempts,
  doseOutcomeUnknown,
  randomIdempotencyKey,
} = await import('../public/utils/health-meds.ts');

const { __test: healthHelpers } = await import('../public/pages/health/index.ts');

// --------------------------------------------------------
// Wochentags-Masken
// --------------------------------------------------------

test('weekdayIndex: Montag = 0 … Sonntag = 6', () => {
  assert.equal(WEEKDAY_COUNT, 7);
  assert.equal(weekdayIndex('2026-06-15'), 0); // Montag
  assert.equal(weekdayIndex('2026-06-20'), 5); // Samstag
  assert.equal(weekdayIndex('2026-06-21'), 6); // Sonntag
});

test('daysMaskMatches: NULL/leer = täglich, sonst Bitmaske', () => {
  assert.equal(daysMaskMatches(null, 0), true);
  assert.equal(daysMaskMatches(undefined, 3), true);
  assert.equal(daysMaskMatches('', 6), true);
  // Nur Montag (Bit 0) + Mittwoch (Bit 2) = 0b0000101 = 5
  assert.equal(daysMaskMatches(5, 0), true);
  assert.equal(daysMaskMatches(5, 1), false);
  assert.equal(daysMaskMatches(5, 2), true);
});

test('daysMaskToIndices / indicesToDaysMask sind konsistent', () => {
  assert.deepEqual(daysMaskToIndices(null), [0, 1, 2, 3, 4, 5, 6]); // täglich
  assert.deepEqual(daysMaskToIndices(5), [0, 2]);
  // Round-Trip einer echten Teilmenge
  assert.equal(indicesToDaysMask([0, 2]), 5);
  // Alle oder keine Tage → null (= täglich)
  assert.equal(indicesToDaysMask([0, 1, 2, 3, 4, 5, 6]), null);
  assert.equal(indicesToDaysMask([]), null);
});

// --------------------------------------------------------
// computeDueDoses
// --------------------------------------------------------

test('computeDueDoses: tägliches Zeitfenster über eine Woche', () => {
  const schedules = [
    { id: 1, medication_id: 10, time_of_day: '08:00', days_mask: null, dose_qty: 1, active: 1 },
  ];
  const doses = computeDueDoses(schedules, { from: '2026-06-15', to: '2026-06-21' });
  assert.equal(doses.length, 7);
  assert.equal(doses[0].scheduledAt, '2026-06-15T08:00');
  assert.equal(doses[0].scheduleId, 1);
  assert.equal(doses[0].medicationId, 10);
  assert.equal(doses[0].dose_qty, 1);
});

test('computeDueDoses: days_mask filtert Wochentage', () => {
  // Nur Mo (0) + Mi (2) = 5
  const schedules = [
    { id: 2, medication_id: 11, time_of_day: '20:00', days_mask: 5, dose_qty: 2, active: 1 },
  ];
  const doses = computeDueDoses(schedules, { from: '2026-06-15', to: '2026-06-21' });
  // Mo 15., Mi 17. → 2 Dosen
  assert.equal(doses.length, 2);
  assert.deepEqual(doses.map((d) => d.date), ['2026-06-15', '2026-06-17']);
});

test('computeDueDoses: mehrere Zeitfenster pro Tag, chronologisch sortiert', () => {
  const schedules = [
    { id: 1, medication_id: 10, time_of_day: '20:00', days_mask: null, dose_qty: 1, active: 1 },
    { id: 2, medication_id: 10, time_of_day: '08:00', days_mask: null, dose_qty: 1, active: 1 },
  ];
  const doses = computeDueDoses(schedules, { from: '2026-06-15', to: '2026-06-15' });
  assert.equal(doses.length, 2);
  assert.equal(doses[0].scheduledAt, '2026-06-15T08:00');
  assert.equal(doses[1].scheduledAt, '2026-06-15T20:00');
});

test('computeDueDoses: inaktive Pläne und Start/End-Grenzen', () => {
  const schedules = [
    { id: 1, medication_id: 10, time_of_day: '08:00', days_mask: null, active: 0 },
    { id: 2, medication_id: 11, time_of_day: '09:00', days_mask: null, active: 1, start_date: '2026-06-18' },
    { id: 3, medication_id: 12, time_of_day: '10:00', days_mask: null, active: 1, end_date: '2026-06-16' },
  ];
  const doses = computeDueDoses(schedules, { from: '2026-06-15', to: '2026-06-19' });
  // Plan 1 inaktiv → nie; Plan 2 ab 18.; Plan 3 bis 16.
  assert.equal(doses.filter((d) => d.scheduleId === 1).length, 0);
  assert.deepEqual(doses.filter((d) => d.scheduleId === 2).map((d) => d.date), ['2026-06-18', '2026-06-19']);
  assert.deepEqual(doses.filter((d) => d.scheduleId === 3).map((d) => d.date), ['2026-06-15', '2026-06-16']);
});

test('computeDueDoses: leerer / ungültiger Zeitraum → []', () => {
  assert.deepEqual(computeDueDoses([], { from: '2026-06-15', to: '2026-06-21' }), []);
  assert.deepEqual(computeDueDoses([{ id: 1, time_of_day: '08:00' }], {}), []);
  assert.deepEqual(computeDueDoses([{ id: 1, time_of_day: '08:00' }], { from: '2026-06-21', to: '2026-06-15' }), []);
});

// --------------------------------------------------------
// computeAdherence
// --------------------------------------------------------

test('computeAdherence: genommen / geplant', () => {
  const logs = [
    { status: 'taken' }, { status: 'taken' }, { status: 'skipped' }, { status: 'pending' },
  ];
  const a = computeAdherence(logs, 5);
  assert.equal(a.taken, 2);
  assert.equal(a.skipped, 1);
  assert.equal(a.pending, 1);
  assert.equal(a.planned, 5);
  assert.equal(a.rate, 2 / 5);
});

test('computeAdherence: ohne planned → Basis aus getroffenen Entscheidungen', () => {
  const logs = [{ status: 'taken' }, { status: 'taken' }, { status: 'skipped' }];
  const a = computeAdherence(logs);
  assert.equal(a.planned, 3); // taken + skipped
  assert.equal(a.rate, 2 / 3);
});

test('computeAdherence: nie über 100 % bei Ad-hoc-Logs', () => {
  const logs = [{ status: 'taken' }, { status: 'taken' }, { status: 'taken' }];
  const a = computeAdherence(logs, 1); // mehr genommen als geplant
  assert.equal(a.rate, 1); // gedeckelt auf 3/3
});

test('computeAdherence: keine Basis → rate null', () => {
  const a = computeAdherence([], 0);
  assert.equal(a.rate, null);
  assert.equal(a.taken, 0);
});

// --------------------------------------------------------
// refillState
// --------------------------------------------------------

test('refillState: kein Bestand erfasst → none', () => {
  const s = refillState({ stock_qty: null, refill_threshold: 5 });
  assert.equal(s.level, 'none');
  assert.equal(s.stock, null);
  assert.equal(s.below, false);
});

test('refillState: leer → out', () => {
  const s = refillState({ stock_qty: 0, refill_threshold: 5 });
  assert.equal(s.level, 'out');
  assert.equal(s.below, true);
});

test('refillState: unter/gleich Schwelle → low', () => {
  assert.equal(refillState({ stock_qty: 5, refill_threshold: 5 }).level, 'low');
  assert.equal(refillState({ stock_qty: 3, refill_threshold: 5 }).level, 'low');
  assert.equal(refillState({ stock_qty: 3, refill_threshold: 5 }).below, true);
});

test('refillState: über Schwelle oder ohne Schwelle → ok', () => {
  assert.equal(refillState({ stock_qty: 10, refill_threshold: 5 }).level, 'ok');
  assert.equal(refillState({ stock_qty: 10, refill_threshold: null }).level, 'ok');
  assert.equal(refillState({ stock_qty: 10, refill_threshold: null }).below, false);
});

// --------------------------------------------------------
// Bedarfsmedikation (#700)
// --------------------------------------------------------

test('parseLogInstant: Wanduhrzeit bleibt Wanduhrzeit, Z bleibt Instant', () => {
  const wall = parseLogInstant('2026-08-16T18:40');
  assert.equal(wall.getHours(), 18);
  assert.equal(wall.getMinutes(), 40);
  assert.equal(wall.getFullYear(), 2026);

  // Mit Sekunden, weiterhin ohne Zone.
  assert.equal(parseLogInstant('2026-08-16T18:40:30').getHours(), 18);

  // Mit Zone: derselbe Moment wie Date.parse, also NICHT als Wanduhrzeit gelesen.
  assert.equal(parseLogInstant('2026-08-16T18:40:00Z').getTime(),
    Date.parse('2026-08-16T18:40:00Z'));

  assert.equal(parseLogInstant(''), null);
  assert.equal(parseLogInstant(null), null);
  assert.equal(parseLogInstant('kein Datum'), null);
});

test('toLocalStamp: Minutenstempel ohne Zone, Gegenstueck zu parseLogInstant', () => {
  const at = new Date(2026, 7, 16, 9, 5);
  assert.equal(toLocalStamp(at), '2026-08-16T09:05');
  // Hin und zurueck ergibt denselben Moment - das ist der Punkt der beiden.
  assert.equal(parseLogInstant(toLocalStamp(at)).getTime(), at.getTime());
});

test('prnDoseState: ohne Mindestabstand gibt es keinen Countdown', () => {
  const med = { id: 1, min_interval_hours: null };
  const logs = [{ status: 'taken', taken_at: '2026-08-16T12:40' }];
  const s = prnDoseState(med, logs, new Date(2026, 7, 16, 13, 0));
  assert.equal(s.allowed, true);
  assert.equal(s.nextAllowedAt, null);
  assert.equal(s.remainingMs, 0);
  assert.equal(s.lastTakenAt.getHours(), 12);
});

test('prnDoseState: naechste Dosis faellt aus letzter Einnahme plus Abstand', () => {
  const med = { id: 1, min_interval_hours: 6 };
  const logs = [{ status: 'taken', taken_at: '2026-08-16T12:40' }];
  const s = prnDoseState(med, logs, new Date(2026, 7, 16, 13, 20));

  assert.equal(s.allowed, false);
  assert.equal(s.nextAllowedAt.getHours(), 18);
  assert.equal(s.nextAllowedAt.getMinutes(), 40);
  assert.equal(s.remainingMs, 5 * 3600_000 + 20 * 60_000);
});

test('prnDoseState: der Countdown haengt an der Uhr, nicht am Seitenaufbau', () => {
  const med = { id: 1, min_interval_hours: 6 };
  const logs = [{ status: 'taken', taken_at: '2026-08-16T12:40' }];
  // Derselbe Eintrag, zwei Zeitpunkte: nur die Restdauer wandert, der erlaubte
  // Zeitpunkt bleibt stehen. Genau das muss einen Reload ueberleben.
  const early = prnDoseState(med, logs, new Date(2026, 7, 16, 13, 40));
  const later = prnDoseState(med, logs, new Date(2026, 7, 16, 17, 40));
  assert.equal(early.nextAllowedAt.getTime(), later.nextAllowedAt.getTime());
  assert.equal(early.remainingMs, 5 * 3600_000);
  assert.equal(later.remainingMs, 1 * 3600_000);

  const after = prnDoseState(med, logs, new Date(2026, 7, 16, 18, 41));
  assert.equal(after.allowed, true);
  assert.equal(after.remainingMs, 0);
});

test('prnDoseState: nur genommene Dosen zaehlen', () => {
  const med = { id: 1, min_interval_hours: 6 };
  const logs = [
    { status: 'taken',   taken_at: '2026-08-16T08:00' },
    { status: 'skipped', taken_at: null, scheduled_at: '2026-08-16T14:00' },
    { status: 'pending', taken_at: null, scheduled_at: '2026-08-16T16:00' },
  ];
  const s = prnDoseState(med, logs, new Date(2026, 7, 16, 15, 0));
  // Uebersprungen und ausstehend sagen nichts darueber, wann der Koerper
  // zuletzt etwas bekommen hat - sonst schoebe eine ignorierte Zeile den
  // Countdown nach hinten.
  assert.equal(s.lastTakenAt.getHours(), 8);
  assert.equal(s.nextAllowedAt.getHours(), 14);
  assert.equal(s.allowed, true);
});

test('prnDoseState: die spaeteste genommene Dosis gewinnt, egal wie sortiert', () => {
  const med = { id: 1, min_interval_hours: 4 };
  const logs = [
    { status: 'taken', taken_at: '2026-08-16T09:00' },
    { status: 'taken', taken_at: '2026-08-16T15:00' },
    { status: 'taken', taken_at: '2026-08-16T12:00' },
  ];
  const s = prnDoseState(med, logs, new Date(2026, 7, 16, 16, 0));
  assert.equal(s.lastTakenAt.getHours(), 15);
  assert.equal(s.nextAllowedAt.getHours(), 19);
});

test('prnDoseState: eine alte Z-Zeile wird nicht um den UTC-Abstand verschoben', () => {
  const med = { id: 1, min_interval_hours: 6 };
  const instant = Date.parse('2026-08-16T10:40:00Z');
  const logs = [{ status: 'taken', taken_at: '2026-08-16T10:40:00Z' }];
  const s = prnDoseState(med, logs, new Date(instant));
  assert.equal(s.lastTakenAt.getTime(), instant);
  assert.equal(s.nextAllowedAt.getTime(), instant + 6 * 3600_000);
});

test('prnDoseState: ohne Einnahme steht die Dosis offen', () => {
  const s = prnDoseState({ id: 1, min_interval_hours: 6 }, [], new Date());
  assert.equal(s.lastTakenAt, null);
  assert.equal(s.nextAllowedAt, null);
  assert.equal(s.allowed, true);
});

test('prnDoseState: ein Abstand von 0 oder darunter ist keiner', () => {
  const logs = [{ status: 'taken', taken_at: '2026-08-16T12:00' }];
  const now = new Date(2026, 7, 16, 12, 1);
  assert.equal(prnDoseState({ min_interval_hours: 0 }, logs, now).nextAllowedAt, null);
  assert.equal(prnDoseState({ min_interval_hours: -3 }, logs, now).nextAllowedAt, null);
});

test('splitRemaining: auf die volle Minute AUFgerundet', () => {
  assert.deepEqual(splitRemaining(5 * 3600_000 + 20 * 60_000), { hours: 5, minutes: 20 });
  assert.deepEqual(splitRemaining(90 * 60_000), { hours: 1, minutes: 30 });
  // Die letzten Sekunden duerfen nicht als „0 Min." dastehen - das gaebe eine
  // Dosis frei, die noch nicht erlaubt ist.
  assert.deepEqual(splitRemaining(30_000), { hours: 0, minutes: 1 });
  assert.deepEqual(splitRemaining(0), { hours: 0, minutes: 0 });
  assert.deepEqual(splitRemaining(-5000), { hours: 0, minutes: 0 });
});

test('scheduledLogs: eine Bedarfsdosis zaehlt nicht als eingehaltener Plan', () => {
  const logs = [
    { id: 1, status: 'taken', schedule_id: 7, scheduled_at: '2026-08-16T08:00' },
    { id: 2, status: 'taken', schedule_id: null, taken_at: '2026-08-16T12:40' }, // bei Bedarf
    { id: 3, status: 'skipped', schedule_id: 7, scheduled_at: '2026-08-16T20:00' },
    // Der Plan dahinter wurde geloescht: `schedule_id` ist per ON DELETE SET NULL
    // weg, der geplante Zeitpunkt steht noch. Die Dosis WAR geplant und muss in
    // der Rechnung bleiben - sonst faellt die Adhaerenz vergangener Wochen in
    // sich zusammen, weil jemand einen alten Einnahmeplan aufgeraeumt hat.
    { id: 4, status: 'taken', schedule_id: null, scheduled_at: '2026-08-15T08:00' },
  ];
  assert.deepEqual(scheduledLogs(logs).map((l) => l.id), [1, 3, 4]);

  // Der Fall aus dem Review: drei von sieben geplanten genommen, dazu acht
  // Bedarfsdosen. Ungefiltert stünde da „100 %, 11 von 11".
  const viele = [
    ...Array.from({ length: 3 }, (_, i) => ({ status: 'taken', schedule_id: i + 1, scheduled_at: `2026-08-1${i}T08:00` })),
    ...Array.from({ length: 8 }, () => ({ status: 'taken', schedule_id: null, scheduled_at: null })),
  ];
  assert.equal(computeAdherence(viele, 7).rate, 1);
  assert.equal(computeAdherence(scheduledLogs(viele), 7).rate, 3 / 7);

  assert.deepEqual(scheduledLogs(null), []);
});

// --------------------------------------------------------
// Betreuungsrechte im Einnahmeprotokoll (#999)
// --------------------------------------------------------

test('Einnahmeprotokoll: Korrektur folgt dem gemeinsamen Betreuungsrecht', async () => {
  // Der Korrekturknopf steht, wo der Server die Korrektur annimmt: bei den
  // eigenen Daten UND bei einer ausdruecklich betreuten Person (#999) - nicht
  // nur beim Eigentuemer, und nicht bei einem unbeteiligten Mitglied.
  const { installMiniDom } = await import('./mini-dom.js');
  const abraeumen = installMiniDom();
  const knoepfe = (personId, betreut) => {
    healthHelpers.setCareForForTest(betreut);
    healthHelpers.setViewStateForTest('meds', {
      meId: 1, personId, list: [{ id: 3, name: 'Ibuprofen' }],
      logsByMed: { 3: [{ id: 4, status: 'taken', taken_at: '2026-01-05T08:00' }, { id: 5, status: 'skipped', scheduled_at: '2026-01-04T08:00' }] },
    });
    const baum = parseHtml(markupOf(healthHelpers.medLogHistoryMarkup()));
    assert.equal(select(baum, '.health-medlog__row').length, 2, 'beide Eintraege stehen im Protokoll');
    return select(baum, 'button[data-medlog-edit]').map((b) => b.getAttribute('data-medlog-edit'));
  };
  try {
    assert.deepEqual(knoepfe(1, []), ['4', '5'], 'die eigenen Einnahmen sind korrigierbar');
    assert.deepEqual(knoepfe(2, [2]), ['4', '5'], 'auch eine ausdruecklich betreute Person braucht den Korrekturknopf');
    assert.deepEqual(knoepfe(3, [2]), [], 'ein unbeteiligtes Mitglied: das Protokoll nur lesen');
  } finally {
    healthHelpers.setCareForForTest([]);
    healthHelpers.setViewStateForTest('meds', { meId: null, personId: null, list: [], logsByMed: {} });
    abraeumen();
  }
});

test('canEditFor: eigene Daten, betreute Person und unbeteiligtes Mitglied (#1031, Option 2)', () => {
  // Der Test oben misst das Protokoll; dieser die drei Faelle von canEditFor() selbst.
  const selfId = 1;
  const caredForId = 2;
  const unrelatedId = 3;
  try {
    healthHelpers.setCareForForTest([caredForId]);
    assert.equal(healthHelpers.canEditFor(selfId, selfId), true,
      'eigene Daten muessen bearbeitbar bleiben');
    assert.equal(healthHelpers.canEditFor(caredForId, selfId), true,
      'eine betreute Person muss bearbeitbar sein');
    assert.equal(healthHelpers.canEditFor(unrelatedId, selfId), false,
      'ein unbeteiligtes Mitglied darf nicht bearbeitbar sein');
  } finally {
    healthHelpers.setCareForForTest([]);
  }
});

// --------------------------------------------------------
// Dosis-Knoepfe nennen das Medikament (Re-Critique 2026-09-28, A6 P2-3)
// --------------------------------------------------------

test('R24 E10: Einnehmen ist der Abhak-Ring vor der Zeile, mit Namen, in beiden Renderern gleich', async () => {
  // Bis R24 stand "Einnehmen" als gefuellter Primaerknopf in jeder faelligen
  // Zeile - zwei bis drei Primaere je Ansicht neben dem FAB (Critique
  // G5-Gesundheit-P2-1). Einnehmen ist ein Abhaken mit feststehendem Ergebnis,
  // dafuer gibt es EIN Zeichen (R23 D7): `.check-ring`. Ueberspringen bleibt
  // Eintrag im Mehr-Knopf (R21, D10); der Name nennt das Medikament.
  const dosis = /** @param {number} medicationId */ (medicationId) => /** @type {Parameters<typeof healthHelpers.dueRowMarkup>[0]} */ ({ medicationId, scheduleId: 2, scheduledAt: '2026-06-15T08:00', time: '08:00', dose_qty: 1 });
  const med = /** @param {number} id @param {string} name */ (id, name) => /** @type {Parameters<typeof healthHelpers.dueRowMarkup>[1]} */ ({ id, name, active: 1, prn: 0 });
  const knoepfe = /** @param {string} html */ (html) => ({
    take: html.match(/<button[^>]*data-(?:ov-)?dose-take[^>]*>[\s\S]*?<\/button>/)?.[0],
    skip: html.match(/<button[^>]*data-(?:ov-)?dose-skip[^>]*>[\s\S]*?<\/button>/)?.[0],
    more: html.match(/<button[^>]*row-action--more[^>]*>/)?.[0],
  });
  const label = /** @param {string} tag */ (tag) => tag.match(/aria-label="([^"]*)"/)?.[1] ?? '';
  healthHelpers.setViewStateForTest('meds', { meId: 1, personId: 1 });
  try {
    const renderers = [
      ['Medikamente', (d, m, l = null) => markupOf(healthHelpers.dueRowMarkup(d, m, l))],
      ['Uebersicht', (d, m, l = null) => markupOf(healthHelpers.overviewDueRowMarkup(d, m, l, true))],
    ];
    for (const [wo, render] of renderers) {
      const html = render(dosis(1), med(1, 'Vitamin D3'));
      const a = knoepfe(html);
      const b = knoepfe(render(dosis(2), med(2, 'Eisen')));
      assert.ok(a.take && a.skip && a.more, `${wo}: Ring, Mehr-Knopf und sein Eintrag Ueberspringen gerendert`);
      assert.match(a.take, /class="health-dose__check check-ring"/, `${wo}: Einnehmen ist der Ring`);
      assert.doesNotMatch(html, /btn--primary|health-dose__take/, `${wo}: kein gefuellter Knopf in der Zeile`);
      assert.ok(html.indexOf('health-dose__check') < html.indexOf('health-dose__name'), `${wo}: der Ring steht VOR dem Namen`);
      assert.match(label(a.take), /Vitamin D3/, `${wo}: Einnehmen nennt das Medikament`);
      assert.match(label(a.more), /Vitamin D3/, `${wo}: der Mehr-Knopf mit Ueberspringen nennt das Medikament`);
      assert.match(a.skip, /data-med-id="1"[\s\S]*data-scheduled-at="2026-06-15T08:00"/, `${wo}: der Eintrag traegt die Daten der Dosis`);
      assert.match(a.take, /data-med-id="1"[\s\S]*data-scheduled-at="2026-06-15T08:00"/, `${wo}: der Ring traegt die Daten der Dosis`);
      assert.notEqual(label(a.take), label(a.more), `${wo}: zwei Knoepfe, zwei Namen`);
      assert.notEqual(label(a.take), label(/** @type {string} */ (b.take)), `${wo}: zwei Medikamente, zwei Namen`);
      // Eingenommen: der volle Ring als Zeichen, kein Knopf, kein Wort am Ende.
      const taken = render(dosis(1), med(1, 'Vitamin D3'), { id: 5, status: 'taken' });
      assert.match(taken, /<span class="health-dose__check check-ring check-ring--static check-ring--done" role="img"/, `${wo}: eingenommen = voller Ring`);
      assert.doesNotMatch(taken, /<button[^>]*dose-take/, `${wo}: eingenommen ist nichts mehr zu tippen`);
    }
  } finally {
    healthHelpers.setViewStateForTest('meds', { meId: null, personId: null });
  }
  // Der Ring ist eine Zeilenregel der Gesundheit: Trefferflaeche --target-base, in beiden Renderern.
  healthHelpers.setViewStateForTest('meds', { meId: 1, personId: 1 });
  try {
    const css = sheet('health.css');
    for (const [wo, html] of [
      ['Medikamente', markupOf(healthHelpers.dueRowMarkup(dosis(1), med(1, 'Vitamin D3'), null))],
      ['Uebersicht', markupOf(healthHelpers.overviewDueRowMarkup(dosis(1), med(1, 'Vitamin D3'), null, true))],
    ]) {
      const ring = select(parseHtml(html), '.health-dose__check')[0];
      for (const env of [PHONE, DESKTOP]) {
        const ziel = px(css.resolve('var(--target-base)', ring, { env }));
        assert.ok(ziel >= 24, `--target-base ist eine Trefferflaeche: ${ziel}`);
        assert.equal(px(css.value(ring, 'width', { env })), ziel, `${wo}: Ring so breit wie --target-base`);
        assert.equal(px(css.value(ring, 'height', { env })), ziel, `${wo}: Ring so hoch wie --target-base`);
      }
    }
  } finally {
    healthHelpers.setViewStateForTest('meds', { meId: null, personId: null });
  }
});

const tzModule = await import('/shared/timezone.ts');

test('#1503: eine verpasste Dosis steht als ueberfaellig da, in beiden Listen; kommende und gebuchte nicht', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T18:00:00Z') });
  const at = /** @param {string} time */ (time) => /** @type {Parameters<typeof healthHelpers.dueRowMarkup>[0]} */ ({ date: '2026-06-15', medicationId: 1, scheduleId: 2, scheduledAt: `2026-06-15T${time}`, time, dose_qty: 1 });
  const med = /** @type {Parameters<typeof healthHelpers.dueRowMarkup>[1]} */ ({ id: 1, name: 'Eisen', active: 1, prn: 0 });
  /** @param {string | null} status */
  const log = (status) => /** @type {any} */ (status ? { id: 5, status } : null);
  healthHelpers.setViewStateForTest('meds', { meId: 1, personId: 1 });
  tzModule.setDisplayTimeZone('Europe/Berlin');
  try {
    for (const [wo, render] of /** @type {[string, (time: string, status?: string | null) => string][]} */ ([
      ['Medikamente', (time, status = null) => markupOf(healthHelpers.dueRowMarkup(at(time), med, log(status)))],
      ['Uebersicht', (time, status = null) => markupOf(healthHelpers.overviewDueRowMarkup(at(time), med, log(status), true))],
    ])) {
      // 18:00 UTC ist 20:00 im Haushalt: 19:30 ist dort vorbei, auf der UTC-Uhr noch nicht.
      assert.match(render('19:30'), /health-dose__time--overdue">19:30\s*<span class="health-dose__overdue">health\.meds\.overdue</, `${wo}: Uhrzeit und Wort`);
      assert.match(render('19:30', 'pending'), /health\.meds\.overdue/, `${wo}: ein offener Eintrag ist nicht gebucht`);
      assert.doesNotMatch(render('20:30'), /overdue/, `${wo}: kommende Dosis`);
      for (const done of ['taken', 'skipped']) assert.doesNotMatch(render('19:30', done), /overdue/, `${wo}: ${done}`);
    }
  } finally {
    tzModule.setDisplayTimeZone(null);
    healthHelpers.setViewStateForTest('meds', { meId: null, personId: null });
  }
});

// --------------------------------------------------------
// Einnahmeprotokoll: die Uhrzeit ist die des Haushalts (#1539)
// --------------------------------------------------------
// `taken_at`/`scheduled_at` sind Wanduhrzeit des Haushalts. Das Protokoll
// reichte `new Date(taken_at)` an `formatTime` - ein Zeitpunkt der GERAETE-
// Zone, den `formatTime` danach in die Haushaltszone umrechnet. Der Prozess
// laeuft deshalb in New York, der Haushalt in Berlin. Der Stub von
// `formatTime` gibt sein Argument als Text zurueck; gelesen wird es ueber
// `zonedTimeKey`, dieselbe Umrechnung wie im echten `formatTime`.

function medLogTimes(logs) {
  healthHelpers.setViewStateForTest('meds', {
    list: [{ id: 1, name: 'Ibuprofen', active: 1 }], logsByMed: { 1: logs }, personId: 5, meId: 5,
  });
  const html = markupOf(healthHelpers.medLogHistoryMarkup());
  return [...html.matchAll(/health-medlog__time">([^<]*)</g)].map(([, label]) => {
    const [day, time] = label.split(' · ');
    return [tzModule.zonedDateKey(day), tzModule.zonedTimeKey(time)];
  });
}

async function withZones(processZone, householdZone, fn) {
  const prevTz = process.env.TZ;
  process.env.TZ = processZone;
  tzModule.setDisplayTimeZone(householdZone);
  try {
    await fn();
  } finally {
    tzModule.setDisplayTimeZone(null);
    healthHelpers.setViewStateForTest('meds', { list: [], logsByMed: {} });
    if (prevTz === undefined) delete process.env.TZ;
    else process.env.TZ = prevTz;
  }
}

const LOGS = [
  { id: 1, status: 'taken', schedule_id: 3, scheduled_at: '2026-06-15T08:00', taken_at: '2026-06-15T08:10' },
  { id: 2, status: 'pending', schedule_id: 3, scheduled_at: '2026-06-14T20:00', taken_at: null },
  // Ohne beide Zeiten steht created_at da - ein UTC-Instant (…Z): 23:30Z ist in Berlin 01:30 am Folgetag.
  { id: 3, status: 'skipped', schedule_id: null, scheduled_at: null, taken_at: null, created_at: '2026-06-12T23:30:00Z' },
];

test('#1539: Einnahmeprotokoll zeigt die Uhrzeit des Haushalts, nicht die des Geraets', () => withZones('America/New_York', 'Europe/Berlin', () => {
  assert.equal(new Date('2026-06-15T12:00').getTimezoneOffset(), 240, 'Prozess muss in New York laufen');
  assert.deepEqual(medLogTimes(LOGS), [
    ['2026-06-15', '08:10'], ['2026-06-14', '20:00'], ['2026-06-13', '01:30'],
  ]);
}));

test('#1539: Einnahmeprotokoll mit Geraet in der Haushaltszone - Wanduhrzeit unveraendert, created_at am Tag des Haushalts', () => withZones('Europe/Berlin', 'Europe/Berlin', () => {
  assert.deepEqual(medLogTimes(LOGS), [
    ['2026-06-15', '08:10'], ['2026-06-14', '20:00'], ['2026-06-13', '01:30'],
  ]);
}));

test('#3705: toLocalStamp/parseLogInstant lesen die Haushaltszone, nicht die des Geraets', () => withZones('America/New_York', 'Europe/Berlin', () => {
  // 2026-08-16T12:00:00Z ist in New York 08:00, in Berlin 14:00.
  const at = new Date('2026-08-16T12:00:00Z');
  assert.equal(toLocalStamp(at), '2026-08-16T14:00', 'die Haushaltszone, nicht die Geraetezone');
  // Hin und zurueck bleibt derselbe Moment, egal welche Zone das Geraet hat.
  const back = parseLogInstant(toLocalStamp(at));
  assert.ok(back);
  assert.equal(back.getTime(), at.getTime());
}));

test('#3705: in the repeated hour of the autumn change a dose counts from its first occurrence', async () => {
  for (const device of ['Europe/Berlin', 'America/New_York']) {
    await withZones(device, 'Europe/Berlin', () => {
      const read = (/** @type {string} */ value) => parseLogInstant(value)?.toISOString();
      assert.equal(read('2026-10-25T02:30'), '2026-10-25T00:30:00.000Z', `${device}: the first 02:30`);
      assert.equal(read('2026-10-25 02:30:15'), '2026-10-25T00:30:15.000Z', `${device}: with a space and seconds`);
      assert.equal(read('2026-10-25T03:00'), '2026-10-25T02:00:00.000Z', `${device}: the hour after is not moved`);
      assert.equal(read('2026-03-29T02:30'), '2026-03-29T01:30:00.000Z', `${device}: a time the spring change skips moves on`);
    });
  }
});

// --------------------------------------------------------
// Einnahmetreue: EIN Zeitraum auf beiden Flaechen (Critique 2026-10-05, R16)
// --------------------------------------------------------
//
// Die Uebersicht rechnete ueber 30 Tage, die Medikamenten-Seite ueber 7 -
// dieselbe Kennzahl mit demselben Namen zeigte 21 % hier und 86 % dort. Beide
// rechnen jetzt ueber dasselbe Fenster und nennen es im Label.

test('R16: Uebersicht und Medikamenten-Seite zeigen dieselbe Einnahmetreue ueber denselben Zeitraum', async () => {
  const { mock } = await import('node:test');
  const prevTz = process.env.TZ;
  process.env.TZ = 'Europe/Berlin';
  tzModule.setDisplayTimeZone('Europe/Berlin');
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-05T10:00:00Z') });
  // Taeglich 08:00; genommen an den sechs Tagen VOR heute, davor nichts.
  const schedule = { id: 3, medication_id: 1, time_of_day: '08:00', days_mask: null, active: 1, dose_qty: 1 };
  const logs = ['09-29', '09-30', '10-01', '10-02', '10-03', '10-04'].map((day, i) => (
    { id: i + 1, status: 'taken', schedule_id: 3, scheduled_at: `2026-${day}T08:00`, taken_at: `2026-${day}T08:05` }));
  const shared = { schedulesByMed: { 1: [schedule] }, logsByMed: { 1: logs } };
  healthHelpers.setViewStateForTest('meds', { list: [{ id: 1, name: 'Ramipril', active: 1 }], personId: 5, meId: 5, ...shared });
  healthHelpers.setViewStateForTest('overview', { meds: [{ id: 1, name: 'Ramipril', active: 1 }], ...shared });
  try {
    const page = markupOf(healthHelpers.adherenceMarkup());
    const overview = markupOf(healthHelpers.overviewAdherenceMarkup());
    const pagePct = page.match(/metric-card__value">(\d+)%/)?.[1];
    const overviewPct = overview.match(/health-overview__stat-value">(\d+)%/)?.[1];
    assert.equal(pagePct, '86', 'sechs von sieben');
    assert.equal(overviewPct, pagePct, 'dieselbe Kennzahl, dieselbe Zahl');
    // Der t()-Stub haengt die Werte als JSON an; esc() macht daraus &quot;.
    const days = (html, key) => html.replaceAll('&quot;', '"')
      .match(new RegExp(`${key.replaceAll('.', '\\.')}\\{"days":(\\d+)\\}`))?.[1];
    assert.equal(days(page, 'health.meds.adherence.period'), '7');
    assert.equal(days(overview, 'health.overview.adherence.period'), '7', 'das Label nennt den Zeitraum, der gilt');
  } finally {
    mock.timers.reset();
    tzModule.setDisplayTimeZone(null);
    healthHelpers.setViewStateForTest('meds', { list: [], logsByMed: {}, schedulesByMed: {} });
    healthHelpers.setViewStateForTest('overview', { meds: [], logsByMed: {}, schedulesByMed: {} });
    if (prevTz === undefined) delete process.env.TZ; else process.env.TZ = prevTz;
  }
});

// --------------------------------------------------------
// Uebersicht mobil: Kernwerte statt Wand (Critique 2026-10-05, R16)
// --------------------------------------------------------
//
// Bei 390x844 war die Gesundheit-Startseite 2711px lang: unter "Heute faellig"
// und der Bereichsliste hing die ganze Uebersicht, samt neun Vitalkacheln
// (575px) und dem CSV-Export (374px). Der Export steht jetzt im Kopf (ein
// Knopf, der den Dialog oeffnet - auch am Desktop), und mobil zeigt die
// Vitalkarte die drei juengsten Kennzahlen; ihr Titel fuehrt zu allen.

test('R16: der CSV-Export steht im Kopf, nicht mehr als Karte in der Uebersicht', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  const abraeumen = installMiniDom();
  healthHelpers.setViewStateForTest('overview', { meds: [], vitals: [], members: [], personId: 5, meId: 5, exportRange: { from: '2026-07-08', to: '2026-10-05' } });
  try {
    const grid = markupOf(healthHelpers.overviewGridMarkup());
    assert.doesNotMatch(grid, /health-overview__export|health\.export\.title/, 'keine Export-Karte im Raster');
    const tools = healthHelpers.healthToolsHtml();
    assert.match(tools, /data-action="health-export"/);
    assert.match(tools, /aria-label="health\.export\.title"/, 'der Knopf nennt, was er tut');
    // Der Dialog traegt, was die Karte trug: Zeitraum und je Bereich ein Download.
    const dialog = markupOf(healthHelpers.overviewExportMarkup());
    assert.match(dialog, /id="ov-export-from"[\s\S]*id="ov-export-to"/);
    assert.match(dialog, /href="\/api\/v1\/health\/export\/vitals\?user_id=5&amp;from=2026-07-08&amp;to=2026-10-05"/);
  } finally {
    healthHelpers.setViewStateForTest('overview', { meds: [], vitals: [], exportRange: { from: null, to: null } });
    abraeumen();
  }
});

test('R16: mobil bleiben zwei Vitalkennzahlen, der Titel fuehrt zu allen', async () => {
  const at = (type, value, day) => ({ id: day, type, value_num: value, value_num2: type === 'bp' ? 80 : null, value_num3: type === 'bp' ? 60 : null, unit: '', measured_at: `2026-10-0${day}T07:00` });
  const { installMiniDom } = await import('./mini-dom.js');
  const abraeumen = installMiniDom();
  healthHelpers.setViewStateForTest('overview', {
    vitals: [at('bp', 120, 1), at('weight', 70, 2), at('glucose', 95, 3), at('spo2', 98, 4), at('temp', 36.6, 5)],
  });
  try {
    const html = markupOf(healthHelpers.overviewVitalsMarkup());
    const cards = [...html.matchAll(/<button type="button" class="([^"]*)" data-vital-nav="([^"]+)"/g)].map((m) => ({ cls: m[1], type: m[2] }));
    const core = cards.filter((c) => !/health-overview__vital--extra/.test(c.cls));
    assert.equal(core.length, 2, 'zwei Kernwerte: eine Reihe im zweispaltigen Raster');
    // Die zwei JUENGSTEN Messungen, nicht die ersten zwei der Metrikliste.
    assert.deepEqual(core.map((c) => c.type).sort(), ['spo2', 'temp']);
    assert.ok(cards.length > 2, 'die uebrigen stehen weiter im Baum - breit sind sie sichtbar');

    const grid = markupOf(healthHelpers.overviewGridMarkup());
    assert.match(grid, /<h3 class="health-overview__card-title u-section-title"><button type="button" class="section-title-link" data-action="ov-go-vitals">/,
      'der Titel der Karte ist der Weg zu allen Werten');
  } finally {
    healthHelpers.setViewStateForTest('overview', { vitals: [] });
    abraeumen();
  }
  // Telefon: Vitalwerte, dann EINE Zeile, dahinter der Rest - im Baum in der Reihenfolge des Bilds.
  {
    const { installMiniDom } = await import('./mini-dom.js');
    const raeumen = installMiniDom();
    try {
      const phone = markupOf(healthHelpers.overviewGridMarkup({ phone: true }));
      const at = (needle) => { const i = phone.indexOf(needle); assert.ok(i > 0, `${needle} fehlt`); return i; };
      // R24 (G5 P2-7): am Telefon heisst die Karte „Zuletzt gemessen" - sie zeigt zwei Werte.
      assert.ok(at('health.overview.vitals.recentTitle') < at('health-overview__more-toggle'), 'die Vitalwerte stehen vor der Zeile');
      assert.ok(at('health-overview__more-toggle') < at('health.overview.adherence.title</h3>'), 'die Einnahmetreue liegt dahinter');
      // Die Reihenfolge der Attribute ist frei (lit-html setzt gebundene nach den festen).
      assert.match(phone, /health-overview__more-toggle"[^>]*\baria-expanded="false"/);
      assert.match(phone, /health-overview__more-toggle"[^>]*\baria-controls="health-overview-more"/);
      assert.match(phone, /id="health-overview-more" hidden>/, 'eingeklappt beim ersten Blick');
      assert.match(phone, /health-vitals__more-names">health\.overview\.adherence\.title, health\.overview\.reminders\.title</,
        'die Zeile nennt, was hinter ihr liegt');
      const wide = markupOf(healthHelpers.overviewGridMarkup({ phone: false }));
      assert.doesNotMatch(wide, /health-overview__more/, 'breit gibt es keine Zeile - dort stehen alle Karten');
      assert.ok(wide.indexOf('health.overview.adherence.title') < wide.indexOf('health.overview.vitals.title'), 'und in der bisherigen Reihenfolge');
    } finally { raeumen(); }
  }
  // Die Extras verbirgt die Kaskade unter der Telefon-Grenze; die Kernwerte bleiben.
  const raeumen = installMiniDom();
  healthHelpers.setViewStateForTest('overview', {
    vitals: [at('bp', 120, 1), at('weight', 70, 2), at('glucose', 95, 3), at('spo2', 98, 4), at('temp', 36.6, 5)],
  });
  try {
    const css = sheet('health.css');
    const karten = select(parseHtml(markupOf(healthHelpers.overviewVitalsMarkup())), '[data-vital-nav]');
    const extras = karten.filter((k) => k.classList.contains('health-overview__vital--extra'));
    const kern = karten.filter((k) => !extras.includes(k));
    assert.ok(extras.length && kern.length, 'beide Sorten gezeichnet');
    for (const k of extras) {
      assert.equal(css.value(k, 'display', { env: PHONE }), 'none', 'mobil verborgen');
      assert.notEqual(css.value(k, 'display', { env: DESKTOP }), 'none', 'breit sichtbar');
      assert.notEqual(css.value(k, 'display', { env: { ...PHONE, viewport: 640 } }), 'none', 'ab 640px sichtbar');
    }
    for (const k of kern) assert.notEqual(css.value(k, 'display', { env: PHONE }), 'none', 'die zwei Kernwerte bleiben mobil');
  } finally {
    healthHelpers.setViewStateForTest('overview', { vitals: [] });
    raeumen();
  }
});

// R20 (Re-Critique 2026-10-17 a5 P2-8): ein neues Medikament bekam seinen
// Einnahmeplan erst nach dem Speichern ("Speichere das Medikament, dann ..."),
// und die drei Bestandsfelder standen immer offen (Dialog mobil 1082px).
test('R20: ein neues Medikament nimmt seinen Einnahmeplan im selben Dialog mit, der Bestand steht hinter "Weitere Einstellungen"', async () => {
  const keep = { open: globalThis.__openModal, api: globalThis.__apiStub, win: globalThis.window };
  const opened = [];
  globalThis.__openModal = (opts) => { opened.push(opts); };
  // Der Aufklapper ist seit 2c die Vorlage advancedSectionTemplate (ui-parts.ts): sein
  // Zustand steht im gezeichneten Rumpf, nicht mehr in einem Stub von modal.js.
  const aufklapper = (/** @type {string} */ rumpf) => rumpf.match(/<details\b[^>]*>/)?.[0] ?? '';
  const posts = [];
  globalThis.__apiStub = {
    post: async (path, body) => { posts.push({ path, body }); return { data: path === '/health/medications' ? { id: 41 } : { id: posts.length } }; },
    get: async () => ({ data: [] }),
  };
  globalThis.window = globalThis.window ?? {};
  // Ein Panel aus Attrappen: genau die Knoten, die Dialog und Editor fragen.
  const listeners = {};
  const field = (value = '') => ({ value, checked: false, style: {}, dataset: {}, disabled: false, addEventListener(type, fn) { listeners[type] = fn; } });
  let editorHtml = '';
  const addButton = { disabled: false, addEventListener(type, fn) { listeners.schedAdd = fn; } };
  // Der Editor zeichnet per draw() (lit-html): die Attrappe nimmt den Baum und liest sein Markup.
  const host = {
    ownerDocument: litDocument,
    dataset: {},
    addEventListener() {},
    replaceChildren(/** @type {any[]} */ ...nodes) { editorHtml = nodesMarkup(nodes); },
    querySelector(sel) {
      if (sel === '#sched-time') return { value: '08:00' };
      if (sel === '#sched-dose') return { value: '1' };
      if (sel === '[data-action="sched-add"]') return addButton;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.health-weekday.is-active') return [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dataset: { day: String(d) } }));
      return [];
    },
  };
  const form = { addEventListener(type, fn) { listeners.submit = fn; } };
  const fields = { '#med-name': field('Ibuprofen'), '#med-prn': field(), '#med-prn-fields': field(), '#med-active': { ...field(), checked: true } };
  const panel = {
    querySelector(sel) {
      if (sel === '#med-sched-editor') return host;
      if (sel === '#med-form') return form;
      if (sel === '[type="submit"]') return { disabled: false };
      return fields[sel] ?? field();
    },
    querySelectorAll: () => [],
  };
  try {
    healthHelpers.openMedModal(null);
    const opts = opened.at(-1);
    const rumpf = mountedMarkup(opts);
    assert.match(aufklapper(rumpf), /class="form-advanced"/, 'Reichweite: der geteilte Aufklapper');
    assert.doesNotMatch(aufklapper(rumpf), /\bopen\b/, 'ein neues Medikament ohne Bestand: der Aufklapper ist zu');
    assert.match(rumpf, /<details\b[^>]*>[\s\S]*id="med-stock"[\s\S]*id="med-note"[\s\S]*<\/details>/, 'Bestand und Notiz stehen im Aufklapper');
    assert.ok(rumpf.indexOf('id="med-sched-editor"') < rumpf.indexOf('<details'), 'der Einnahmeplan steht davor');
    opts.onSave(panel);
    assert.doesNotMatch(editorHtml, /newHint/, 'kein "erst speichern" mehr');
    assert.match(editorHtml, /data-action="sched-add"/, 'das Hinzufuegen steht schon vor dem Speichern bereit');
    await listeners.schedAdd({ currentTarget: addButton });
    assert.equal(posts.length, 0, 'ein Entwurf geht noch nicht an den Server');
    assert.match(editorHtml, /health-sched-row" data-schedule-id="draft-0"/, 'das Zeitfenster steht als Zeile im Entwurf');
    await listeners.submit({ preventDefault() {} });
    assert.deepEqual(posts.map((p) => p.path), ['/health/medications'],
      'Medikament und Zeitfenster in einem Request (#2054)');
    assert.deepEqual(posts[0].body.schedules, [{ time_of_day: '08:00', days_mask: posts[0].body.schedules[0].days_mask, dose_qty: 1 }]);

    healthHelpers.openMedModal({ id: 7, name: 'Vitamin D', stock_qty: 30 });
    assert.match(aufklapper(mountedMarkup(opened.at(-1))), /\bopen\b/, 'mit Bestand steht der Aufklapper offen');
  } finally {
    for (const [k, v] of [['__openModal', keep.open], ['__apiStub', keep.api], ['window', keep.win]]) {
      if (v === undefined) delete globalThis[k]; else globalThis[k] = v;
    }
  }
});

// #2054 (Folge aus dem Review von #2053): das Speichern legte das Medikament
// an und schickte danach jedes Zeitfenster einzeln. Scheiterte eines, stand
// das Medikament schon; Abbrechen, Schliessen oder Verwerfen liess es ohne
// Plan zurueck, und die Liste lud nicht nach. Jetzt geht alles in EINEM
// Request, den der Server als Transaktion schreibt: scheitert er, steht nichts.
test('#2054: ein neues Medikament und sein Plan gehen in einem Request, ein Fehlschlag hinterlaesst nichts', async () => {
  const keep = { open: globalThis.__openModal, api: globalThis.__apiStub, win: globalThis.window, err: console.error };
  const opened = [];
  globalThis.__openModal = (opts) => { opened.push(opts); };
  const calls = [];
  let failNext = true;
  globalThis.__apiStub = {
    post: async (path, body) => {
      calls.push({ method: 'POST', path, body: structuredClone(body) });
      if (failNext) { failNext = false; throw Object.assign(new Error('boom'), { status: 500 }); }
      return { data: { id: 41 } };
    },
    patch: async (path, body) => { calls.push({ method: 'PATCH', path, body }); return { data: {} }; },
    delete: async (path) => { calls.push({ method: 'DELETE', path }); return { data: {} }; },
    get: async () => ({ data: [] }),
  };
  globalThis.window = globalThis.window ?? {};
  console.error = () => {};
  const listeners = {};
  let deleteButtons = [];
  const field = (value = '') => ({ value, checked: false, style: {}, dataset: {}, disabled: false, addEventListener(type, fn) { listeners[type] = fn; } });
  const addButton = { disabled: false, addEventListener(type, fn) { listeners.schedAdd = fn; } };
  let time = '08:00';
  let draftRows = 0;
  let scheduleMarkup = '';
  const host = {
    ownerDocument: litDocument,
    dataset: {},
    addEventListener() {},
    replaceChildren(/** @type {any[]} */ ...nodes) {
      scheduleMarkup = nodesMarkup(nodes);
      draftRows = (scheduleMarkup.match(/data-sched-del="draft-/g) || []).length;
    },
    querySelector(sel) {
      if (sel === '#sched-time') return { value: time };
      if (sel === '#sched-dose') return { value: '1' };
      if (sel === '[data-action="sched-add"]') return addButton;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === '.health-weekday.is-active') return [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dataset: { day: String(d) } }));
      if (sel === '[data-sched-del]') {
        deleteButtons = Array.from({ length: draftRows }, (_, i) => {
          const b = { disabled: false, dataset: { schedDel: `draft-${i}` }, addEventListener(type, fn) { b.click = fn; } };
          return b;
        });
        return deleteButtons;
      }
      return [];
    },
  };
  const form = { addEventListener(type, fn) { listeners.submit = fn; } };
  const fields = { '#med-name': field('Ibuprofen'), '#med-prn': field(), '#med-prn-fields': field(), '#med-active': { ...field(), checked: true } };
  const panel = {
    querySelector(sel) {
      if (sel === '#med-sched-editor') return host;
      if (sel === '#med-form') return form;
      if (sel === '[type="submit"]') return { disabled: false };
      return fields[sel] ?? field();
    },
    querySelectorAll: () => [],
  };
  try {
    healthHelpers.openMedModal(null);
    opened.at(-1).onSave(panel);
    await listeners.schedAdd({ currentTarget: addButton });
    time = '20:00';
    await listeners.schedAdd({ currentTarget: addButton });
    await listeners.submit({ preventDefault() {} });
    assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /health/medications'],
      'ein einziger Request; scheitert er, gibt es kein Medikament, das ein Abbrechen zuruecklassen koennte');
    assert.deepEqual(calls[0].body.schedules.map((s) => s.time_of_day), ['08:00', '20:00'], 'der Plan reist mit');

    // Nach dem Fehlschlag ein Zeitfenster aus dem Entwurf nehmen: das ist rein
    // lokal, am Server steht davon nichts.
    calls.length = 0;
    assert.equal(deleteButtons.length, 2, 'Reichweite: beide Entwurfszeilen haben einen Loeschknopf');
    // #1800: Loeschen steht je Zeile im Mehr-Knopf, mit dem Zeitfenster im Namen.
    assert.doesNotMatch(scheduleMarkup, /row-action--danger/, 'kein dauerhaft sichtbarer Papierkorb');
    assert.equal((scheduleMarkup.match(/row-action--more/g) || []).length, 2, 'ein Mehr-Knopf je Zeitfenster');
    assert.match(scheduleMarkup, /aria-label="common\.moreActionsNamed\{&quot;name&quot;:&quot;08:00, health\.meds\.schedule\.daily&quot;\}"/);
    assert.match(scheduleMarkup, /popover-menu__item--danger"\s+data-action="sched-del" data-sched-del="draft-0"/);
    await deleteButtons[0].click();
    assert.deepEqual(calls, [], 'kein Request beim Loeschen einer Entwurfszeile');

    // Der naechste Versuch legt wieder an (kein PATCH auf ein halbes Medikament)
    // und schickt den Plan, wie er jetzt im Dialog steht.
    await listeners.submit({ preventDefault() {} });
    assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /health/medications']);
    assert.deepEqual(calls[0].body.schedules, [{ time_of_day: '20:00', days_mask: calls[0].body.schedules[0].days_mask, dose_qty: 1 }]);
    assert.equal(calls[0].body.name, 'Ibuprofen');
  } finally {
    console.error = keep.err;
    for (const [k, v] of [['__openModal', keep.open], ['__apiStub', keep.api], ['window', keep.win]]) {
      if (v === undefined) delete globalThis[k]; else globalThis[k] = v;
    }
  }
});

// --------------------------------------------------------
// Wiederholbare Dosis-Buchung (#2069)
// --------------------------------------------------------

test('createDoseAttempts: ein Wiederholversuch nach offenem Ausgang behaelt Schluessel und Rumpf', () => {
  let n = 0;
  const attempts = createDoseAttempts({ newKey: () => `k${++n}` });
  let built = 0;
  const body = () => ({ taken_at: `T${++built}` });
  const first = attempts.attempt('prn:1', body);
  attempts.settle('prn:1', { status: 0 }); // Netzfehler: die Dosis kann gebucht sein
  const retry = attempts.attempt('prn:1', body);
  assert.equal(retry.key, first.key, 'derselbe Schluessel');
  assert.deepEqual(retry.body, first.body, 'derselbe Rumpf - ein neues taken_at waere fuer die Middleware ein Konflikt');
  assert.equal(built, 1);
  attempts.settle('prn:1', { status: 503 });
  assert.equal(attempts.attempt('prn:1', body).key, 'k1', 'auch nach einem Serverfehler');
  // Erfolg beendet den Vorgang: der naechste Tipp ist eine neue Dosis.
  attempts.settle('prn:1');
  assert.equal(attempts.has('prn:1'), false);
  assert.equal(attempts.attempt('prn:1', body).key, 'k2');
  // Eine eindeutige Absage ebenso.
  attempts.settle('prn:1', { status: 400 });
  assert.equal(attempts.attempt('prn:1', body).key, 'k3');
  // Verschiedene Aktionen teilen sich keinen Schluessel.
  assert.notEqual(attempts.attempt('dose:1:2:2026-06-04T08:00:take', body).key, 'k3');
});

test('createDoseAttempts: eine spaetere Bedarfsdosis bekommt einen frischen Schluessel (#2069, Codex)', () => {
  // Der offene Versuch gilt nur fuer den unmittelbaren Wiederholversuch.
  // Bliebe er liegen, schickte eine gewollte zweite Dosis den alten Schluessel,
  // der Server spielte die alte Antwort zurueck, und die neue Dosis fehlte still.
  let n = 0;
  let clock = 1_000_000;
  const attempts = createDoseAttempts({ newKey: () => `k${++n}`, now: () => clock, retryWindowMs: 120_000 });
  const body = () => ({ taken_at: `T${clock}` });

  // 1. Nach dem Wiederholfenster ist ein Tipp eine neue Dosis.
  attempts.attempt('prn:7', body, 7);
  attempts.settle('prn:7', { status: 0 });
  clock += 60_000;
  assert.equal(attempts.attempt('prn:7', body, 7).key, 'k1', 'innerhalb des Fensters: Wiederholung');
  attempts.settle('prn:7', { status: 0 });
  clock += 120_001;
  assert.equal(attempts.has('prn:7'), false);
  assert.equal(attempts.attempt('prn:7', body, 7).key, 'k2', 'nach dem Fenster: neue Dosis');
  attempts.settle('prn:7');

  // 2. Ein Laden, das NACH dem Fehlschlag begann, klaert den Versuch.
  attempts.attempt('prn:7', body, 7);
  const loadBefore = clock - 1;      // lief schon vor dem Fehlschlag
  clock += 1000;
  attempts.settle('prn:7', { status: 503 });
  attempts.confirmedBy(loadBefore, [7]);
  assert.equal(attempts.has('prn:7'), true, 'ein Laden von vorher kann den Stand vor der Buchung zeigen');
  attempts.confirmedBy(clock, [8]);
  assert.equal(attempts.has('prn:7'), true, 'die Ansicht eines anderen Medikaments klaert nichts');
  clock += 1000;
  attempts.confirmedBy(clock, [7, 8]);
  assert.equal(attempts.has('prn:7'), false, 'der Stand ist da: der naechste Tipp ist eine neue Dosis');
  assert.equal(attempts.attempt('prn:7', body, 7).key, 'k4');

  // 3. Eine laufende Anfrage klaert kein Laden weg.
  attempts.confirmedBy(clock + 5000, [7]);
  assert.equal(attempts.has('prn:7'), true);
});

test('doseOutcomeUnknown: nur Netz, Zeitueberschreitung, Bremse und Serverfehler lassen den Ausgang offen', () => {
  for (const status of [0, 408, 429, 500, 502, 503]) assert.equal(doseOutcomeUnknown({ status }), true, String(status));
  for (const status of [400, 403, 404, 409, 422]) assert.equal(doseOutcomeUnknown({ status }), false, String(status));
  assert.equal(doseOutcomeUnknown(new Error('x')), false);
  // Eine 409 "noch in Arbeit" heisst: die erste Anfrage laeuft noch, ihr Ausgang
  // ist offen. Der Versuch muss bleiben, sonst bucht der naechste Tipp mit
  // neuem Schluessel ein zweites Mal.
  assert.equal(doseOutcomeUnknown({ status: 409, data: { reason: 'idempotency_in_progress' } }), true);
  assert.equal(doseOutcomeUnknown({ status: 409, data: { reason: 'idempotency_key_reused' } }), false);
});

test('randomIdempotencyKey: 32 Hex-Zeichen, ohne randomUUID (plain HTTP im Heimnetz)', () => {
  const a = randomIdempotencyKey();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notEqual(a, randomIdempotencyKey());
});

// --------------------------------------------------------
// Einnahmeprotokoll zurueckblaettern (#2879)
// --------------------------------------------------------

test('#2879: aufgeklappt laedt das Protokoll Seite fuer Seite und nennt verpasste Dosen', async () => {
  const { loadOlder, carryHistory, rereadHistory } = await import('../public/pages/health/views/meds-history.ts');
  const refreshHistory = () => { carryHistory(); return rereadHistory(() => {}); };
  const { emptyHistory, findMedLog, meds } = await import('../public/pages/health/views/meds-model.ts');
  const row = (/** @type {number} */ id, /** @type {string} */ day, extra = {}) => ({
    id, medication_id: 3, schedule_id: 1, scheduled_at: `${day}T08:00`, status: 'pending', taken_at: null, missed: true, ...extra,
  });
  /** @type {Record<string, string>[]} */
  const asked = [];
  const pages = {
    first: { data: [row(9, '2026-01-09', { missed: false }), row(8, '2026-01-08')], next_cursor: '2026-01-08T08:00_8' },
    older: { data: [row(2, '2025-11-02')], next_cursor: null },
  };
  const stubs = /** @type {any} */ (globalThis);
  stubs.__apiStub = {
    get: async (/** @type {string} */ path) => {
      const query = new URL(path, 'http://x').searchParams;
      asked.push(Object.fromEntries(query));
      return query.get('before') ? pages.older : pages.first;
    },
  };
  healthHelpers.setViewStateForTest('meds', {
    meId: 1, personId: 1, list: [{ id: 3, name: 'Ibuprofen', active: 1 }], logsByMed: { 3: [] }, history: emptyHistory(1),
  });
  const tree = () => parseHtml(markupOf(healthHelpers.medLogHistoryMarkup()));
  try {
    // Auch ohne Eintrag im geladenen Fenster steht der Aufklapper da: aeltere sind sonst unerreichbar.
    assert.equal(select(tree(), 'details.health-medlog').length, 1);

    meds.history.open = true;
    await loadOlder(() => {});
    assert.equal(select(tree(), '[data-medlog-older]').length, 1);
    assert.equal(select(tree(), '.health-medlog__row.is-missed').length, 1, 'die Zeile von heute ist nicht verpasst');
    assert.match(markupOf(healthHelpers.medLogHistoryMarkup()), /health\.meds\.status\.missed/);

    await loadOlder(() => {});
    assert.equal(asked[1].before, '2026-01-08T08:00_8');
    assert.equal(asked[1].user_id, '1');
    assert.deepEqual(select(tree(), 'button[data-medlog-edit]').map((b) => b.getAttribute('data-medlog-edit')), ['9', '8', '2']);
    assert.equal(select(tree(), '[data-medlog-older]').length, 0, 'am Ende kein Knopf mehr');
    assert.equal(findMedLog(2)?.medName, 'Ibuprofen', 'auch ein alter Eintrag laesst sich korrigieren');

    // Nach einer Korrektur bleibt die Tiefe stehen.
    await refreshHistory();
    assert.equal(meds.history.rows.length, 3);
    // Scheitert das Nachlesen, faellt der alte Stand weg (Rechte koennen entzogen sein).
    stubs.__apiStub.get = async () => { throw new Error('offline'); };
    await refreshHistory();
    assert.deepEqual([meds.history.rows.length, meds.history.loaded, meds.history.error], [0, false, true]);

    // Eine andere Person faengt vorn an.
    healthHelpers.setViewStateForTest('meds', { personId: 2 });
    await refreshHistory();
    assert.deepEqual([meds.history.personId, meds.history.rows.length, meds.history.error], [2, 0, false]);
  } finally {
    delete stubs.__apiStub;
    healthHelpers.setViewStateForTest('meds', { meId: null, personId: null, list: [], logsByMed: {}, history: emptyHistory(null) });
  }
});

test('#2879: ein zweites Nachladen waehrend des ersten und ein verschobener Eintrag lassen das Protokoll ganz', async () => {
  const { loadOlder, carryHistory, rereadHistory } = await import('../public/pages/health/views/meds-history.ts');
  const refreshHistory = () => { carryHistory(); return rereadHistory(() => {}); };
  const { emptyHistory, meds } = await import('../public/pages/health/views/meds-model.ts');
  const rows = Array.from({ length: 50 }, (_, i) => ({ id: 50 - i, medication_id: 3 }));
  const stubs = /** @type {any} */ (globalThis);
  stubs.__apiStub = {
    get: async (/** @type {string} */ path) => {
      const query = new URL(path, 'http://x').searchParams;
      const from = Number(query.get('before') ?? 0);
      const to = from + Number(query.get('limit'));
      return { data: rows.slice(from, to), next_cursor: to < rows.length ? String(to) : null };
    },
  };
  healthHelpers.setViewStateForTest('meds', { meId: 1, personId: 1, list: [], logsByMed: {}, history: emptyHistory(1) });
  try {
    meds.history.open = true;
    await loadOlder(() => {});
    await loadOlder(() => {});
    assert.equal(meds.history.rows.length, 40);

    // Zwei Dosen kurz hintereinander: beide Nachlader ueberlappen.
    await Promise.all([refreshHistory(), refreshHistory()]);
    assert.deepEqual([meds.history.rows.length, meds.history.loaded], [40, true], 'so weit zurueck wie vorher');

    // Ein anderswo nach hinten korrigierter Eintrag kommt auf der naechsten Seite noch einmal.
    stubs.__apiStub.get = async () => ({ data: [{ id: 50, medication_id: 3 }, { id: 2, medication_id: 3 }], next_cursor: null });
    await loadOlder(() => {});
    assert.equal(meds.history.rows.filter((l) => l.id === 50).length, 1, 'jeder Eintrag steht nur einmal da');
    assert.equal(meds.history.rows.length, 41);
  } finally {
    delete stubs.__apiStub;
    healthHelpers.setViewStateForTest('meds', { meId: null, personId: null, list: [], logsByMed: {}, history: emptyHistory(null) });
  }
});

/**
 * The medication area with 45 log entries on the server, drawn by the real page.
 * @param {'write' | 'read'} access
 * @param {(x: { page: any, asked: () => string[], hold: { on: boolean, open: (() => void)[] }, details: () => any, toggle: (open: boolean) => Promise<void>, older: () => Promise<void>, rows: any[] }) => Promise<void>} fn
 */
async function withLogPage(access, fn) {
  const { withHealth, settle } = await import('./health-harness.js');
  const rows = Array.from({ length: 45 }, (_, i) => ({
    id: 100 - i, medication_id: 3, schedule_id: 1, status: 'pending', taken_at: null, missed: true,
    scheduled_at: `2025-${String(12 - Math.floor(i / 28)).padStart(2, '0')}-${String(28 - (i % 28)).padStart(2, '0')}T08:00`,
  }));
  const hold = { on: false, open: /** @type {(() => void)[]} */ ([]) };
  const { installGlobals } = await import('./overview-harness/stage.js');
  // popover-menu.ts asks every toggle event whether its target is an HTMLElement.
  const restore = installGlobals({ HTMLElement: FakeElement });
  await withHealth({
    route: '/health/meds', access,
    answers: {
      '/health/medications': { data: [{ id: 3, user_id: 1, name: 'Ibuprofen', active: 1, schedules: [], logs: [] }] },
      '/health/logs': async (/** @type {string} */ path) => {
        if (hold.on) await new Promise((resolve) => { hold.open.push(() => resolve(undefined)); });
        const query = new URL(path, 'http://x').searchParams;
        const from = Number(query.get('before') ?? 0);
        const to = from + Number(query.get('limit'));
        return { data: rows.slice(from, to), next_cursor: to < rows.length ? String(to) : null };
      },
    },
  }, async (page) => {
    await settle(40);
    const details = () => /** @type {any} */ (page.container.querySelector('details.health-medlog'));
    await fn({
      page, hold, details, rows,
      asked: () => page.asked.filter((/** @type {string} */ p) => p.startsWith('/health/logs')),
      toggle: async (open) => { const d = details(); d.open = open; d.dispatchEvent({ type: 'toggle' }); await settle(40); },
      older: async () => { const b = details().querySelector('[data-medlog-older]'); b.focus(); b.click(); await settle(40); },
    });
  }).finally(restore);
}

test('#2879: a closed intake log asks nothing, neither on entry nor after a dose', async () => {
  const { reloadMeds } = await import('../public/pages/health/views/meds.ts');
  await withLogPage('write', async ({ asked, toggle, older, details }) => {
    assert.equal(asked().length, 0, 'the entry is one request for all medications');
    await toggle(true);
    await older();
    assert.equal(details().querySelectorAll('.health-medlog__row').length, 40);
    await toggle(false);
    const before = asked().length;
    await reloadMeds();
    assert.equal(asked().length, before, 'closed: read again when it is opened, not after every dose');
    await toggle(true);
    assert.equal(asked().length, before + 1);
    assert.equal(details().querySelectorAll('.health-medlog__row').length, 20);
  });
  await withLogPage('write', async ({ asked, details }) => {
    assert.equal(asked().length, 0, 'coming back to the page starts with a closed log');
    assert.ok(!details().open);
  });
});

test('#2879: an open intake log is re-read behind the page, not before it', async () => {
  const { settle } = await import('./health-harness.js');
  const { reloadMeds } = await import('../public/pages/health/views/meds.ts');
  await withLogPage('write', async ({ toggle, older, details, hold, rows }) => {
    await toggle(true);
    await older();
    rows[0].status = 'taken';
    rows[0].missed = false;
    hold.on = true;
    let drawn = false;
    const reload = reloadMeds().then(() => { drawn = true; });
    await settle(40);
    assert.equal(drawn, true, 'the dose is on the page before the log has answered');
    assert.equal(details().querySelectorAll('.health-medlog__row').length, 40, 'the entries stay in place meanwhile');
    hold.on = false;
    details().querySelectorAll('[data-medlog-edit]')[5].focus();
    hold.open.splice(0).forEach((open) => open());
    await reload;
    await settle(40);
    assert.equal(details().querySelectorAll('.health-medlog__row').length, 40);
    assert.equal(details().querySelectorAll('.is-missed').length, 39, 'the new state of the first entry');
    assert.equal(details().ownerDocument.activeElement?.getAttribute('data-medlog-edit'), '95', 'the focus stays on its entry');
  });
});

test('#2879: the focus on "Show older entries" stays there while the log catches up', async () => {
  const { settle } = await import('./health-harness.js');
  const { reloadMeds } = await import('../public/pages/health/views/meds.ts');
  await withLogPage('write', async ({ page, toggle, details, hold, asked }) => {
    await toggle(true);
    hold.on = true;
    await reloadMeds();
    const before = asked().length;
    // The browser fires `toggle` for the fresh open disclosure as well.
    details().dispatchEvent({ type: 'toggle' });
    details().querySelector('[data-medlog-older]').focus();
    hold.on = false;
    hold.open.splice(0).forEach((open) => open());
    await settle(40);
    assert.equal(asked().length, before, 'no second request');
    const active = page.doc.activeElement;
    assert.ok(active?.hasAttribute('data-medlog-older'), 'not up to the heading');
    assert.equal(active.getAttribute('aria-disabled'), null);
  });
});

test('#2879: the focus on the heading stays there while the log catches up, open or closed meanwhile', async () => {
  const { settle } = await import('./health-harness.js');
  const { reloadMeds } = await import('../public/pages/health/views/meds.ts');
  for (const close of [false, true]) {
    await withLogPage('write', async ({ page, toggle, details, hold }) => {
      await toggle(true);
      hold.on = true;
      await reloadMeds();
      details().querySelector('summary').focus();
      if (close) await toggle(false);
      hold.on = false;
      hold.open.splice(0).forEach((open) => open());
      await settle(40);
      assert.ok(page.doc.activeElement === details().querySelector('summary'), close ? 'closed' : 'open');
    });
  }
});

test('#2879: paging keeps the focus at the end of the list, then on the first new entry', async () => {
  const { settle } = await import('./health-harness.js');
  for (const access of /** @type {const} */ (['write', 'read'])) {
    await withLogPage(access, async ({ page, toggle, details, hold }) => {
      await toggle(true);
      hold.on = true;
      const button = details().querySelector('[data-medlog-older]');
      button.focus();
      button.click();
      await settle(40);
      const waiting = page.doc.activeElement;
      assert.ok(waiting?.hasAttribute('data-medlog-older'), `${access}: not up to the heading and back down`);
      assert.equal(waiting.getAttribute('aria-disabled'), 'true');
      hold.on = false;
      hold.open.splice(0).forEach((open) => open());
      await settle(40);
      const first = details().querySelectorAll('.health-medlog__row')[20];
      assert.ok(first === page.doc.activeElement || first.contains(page.doc.activeElement), `${access}: the first new entry`);
    });
  }
});

// #3698: ein gespeichertes Zeitfenster verschwand mit einem Klick. Der Entwurf
// eines noch nicht gespeicherten Medikaments bleibt lokal (siehe #2054).
test('#3698: deleting a saved dose time offers undo and waits to delete on the server', async () => {
  const morning = { id: 11, medication_id: 7, time_of_day: '08:00', days_mask: null, dose_qty: 1, start_date: null, end_date: null, active: /** @type {1} */ (1) };
  const evening = { id: 12, medication_id: 7, time_of_day: '20:00', days_mask: null, dose_qty: 1, start_date: null, end_date: null, active: /** @type {1} */ (1) };
  const med = { id: 7, name: 'Vitamin D', active: 1 };
  healthHelpers.setViewStateForTest('meds', { schedulesByMed: { 7: [morning, evening] } });
  healthHelpers.setViewStateForTest('overview', { schedulesByMed: { 7: [morning, evening] } });

  /** @type {string[]} */
  const calls = [];
  const g = /** @type {any} */ (globalThis);
  const keep = { open: g.__openModal, api: g.__apiStub, undo: g.__undoStub, window: g.window };
  /** @type {any[]} */
  const opened = [];
  /** @type {{ commit: (ctx?: { keepalive?: boolean }) => unknown, restore: (err?: unknown) => void } | null} */
  let undo = null;
  g.__openModal = (/** @type {any} */ opts) => { opened.push(opts); };
  g.__apiStub = {
    get: async () => ({ data: [{ ...med, schedules: [morning, evening], logs: [] }] }),
    delete: async (/** @type {string} */ path) => { calls.push(path); return { data: {} }; },
  };
  g.__undoStub = (/** @type {typeof undo} */ opts) => { undo = opts; };
  g.window = g.window ?? {};

  let markup = '';
  /** @type {{ click: () => void }[]} */
  let deleteButtons = [];
  const host = {
    ownerDocument: litDocument,
    dataset: {},
    addEventListener() {},
    replaceChildren(/** @type {any[]} */ ...nodes) {
      markup = nodesMarkup(nodes);
      deleteButtons = [...markup.matchAll(/data-sched-del="(\d+)"/g)].map((m) => {
        const btn = {
          disabled: false,
          dataset: { schedDel: m[1] },
          /** @type {() => void} */
          click: () => {},
          addEventListener(/** @type {string} */ type, /** @type {() => void} */ fn) { if (type === 'click') btn.click = fn; },
        };
        return btn;
      });
    },
    querySelector(/** @type {string} */ sel) {
      if (sel === '#sched-time') return { value: '08:00' };
      if (sel === '#sched-dose') return { value: '' };
      return null;
    },
    querySelectorAll(/** @type {string} */ sel) { return sel === '[data-sched-del]' ? deleteButtons : []; },
  };
  const panel = /** @type {any} */ ({
    querySelector(/** @type {string} */ sel) {
      if (sel === '#med-sched-editor') return host;
      if (sel === '#med-form') return { addEventListener() {} };
      if (sel === '[type="submit"]') return { disabled: false };
      return { value: '', checked: false, style: {}, dataset: {}, disabled: false, addEventListener() {} };
    },
    querySelectorAll: () => [],
  });

  try {
    healthHelpers.openMedModal(/** @type {any} */ (med));
    opened.at(-1).onSave(panel);
    assert.equal(deleteButtons.length, 2, 'both saved dose times have a delete button');
    deleteButtons[0].click();
    assert.deepEqual(calls, [], 'the server delete waits for the undo window');
    assert.ok(undo, 'an undo is offered');
    const { meds } = await import('../public/pages/health/views/meds-model.ts');
    const { reloadMeds } = await import('../public/pages/health/views/meds.ts');
    assert.deepEqual(meds.schedulesByMed[7].map((s) => s.id), [12], 'the dose time leaves the open form at once');

    // A reload during the window must not bring the dose time back from the server.
    // Close the intake log first: an open one re-reads after the reload and would outlive the stub.
    meds.history.open = false;
    meds.history.loaded = false;
    meds.history.depth = undefined;
    await reloadMeds();
    assert.deepEqual(meds.schedulesByMed[7].map((s) => s.id), [12], 'a reload keeps the pending dose time hidden');

    /** @type {any} */ (undo).restore();
    assert.deepEqual(meds.schedulesByMed[7].map((s) => s.id), [11, 12], 'undo puts the dose time back');

    undo = null;
    opened.at(-1).onSave(panel);
    deleteButtons[0].click();
    assert.ok(undo, 'deleting again offers undo');
    // Closed form: the editor host is gone, undo still restores the schedule.
    panel.querySelector = (/** @type {string} */ sel) => (sel === '#med-sched-editor' ? null : { addEventListener() {} });
    /** @type {any} */ (undo).restore();
    assert.deepEqual(meds.schedulesByMed[7].map((s) => s.id), [11, 12], 'undo works after the form is closed');

    undo = null;
    panel.querySelector = (/** @type {string} */ sel) => {
      if (sel === '#med-sched-editor') return host;
      if (sel === '#med-form') return { addEventListener() {} };
      if (sel === '[type="submit"]') return { disabled: false };
      return { value: '', checked: false, style: {}, dataset: {}, disabled: false, addEventListener() {} };
    };
    opened.at(-1).onSave(panel);
    deleteButtons[0].click();
    assert.ok(undo, 'the third delete offers undo');
    await /** @type {any} */ (undo).commit({ keepalive: false });
    assert.deepEqual(calls, ['/health/schedules/11'], 'the dose time is deleted only after the undo window');
  } finally {
    healthHelpers.setViewStateForTest('meds', { schedulesByMed: {} });
    healthHelpers.setViewStateForTest('overview', { schedulesByMed: {} });
    for (const [k, v] of [['__openModal', keep.open], ['__apiStub', keep.api], ['__undoStub', keep.undo], ['window', keep.window]]) {
      if (v === undefined) delete g[k]; else g[k] = v;
    }
  }
});

// #4230: a dose without an amount takes nothing off the stock, and nothing on the
// page said so.
test('#4230: the card says so when a dose of a stocked medication has no amount', () => {
  const card = (/** @type {any} */ med, /** @type {any[]} */ schedules = []) => {
    healthHelpers.setViewStateForTest('meds', { meId: 1, personId: 1, schedulesByMed: { [med.id]: schedules } });
    return markupOf(healthHelpers.medCardMarkup(med));
  };
  const med = { id: 3, name: 'Ibuprofen', active: 1, prn: 0, stock_qty: 30 };
  const slot = (/** @type {Record<string, unknown>} */ patch) => ({ id: 1, medication_id: 3, time_of_day: '08:00', days_mask: null, active: 1, dose_qty: null, ...patch });
  try {
    assert.match(card(med, [slot({})]), /health\.meds\.stock\.noDose/, 'a time slot without a dose');
    assert.match(card(med, [slot({ dose_qty: 1 }), slot({ id: 2, dose_qty: 0 })]), /stock\.noDose/, 'one of two slots');
    assert.match(card({ ...med, prn: 1, prn_dose_qty: null }), /stock\.noDose/, 'as needed without an amount');
    for (const [why, markup] of [
      ['every dose has an amount', card(med, [slot({ dose_qty: 0.5 })])],
      ['as needed with an amount', card({ ...med, prn: 1, prn_dose_qty: 2 })],
      ['no stock recorded', card({ ...med, stock_qty: null }, [slot({})])],
      ['no plan, not as needed', card(med)],
      ['switched off', card({ ...med, active: 0 }, [slot({})])],
      ['course ended', card({ ...med, end_date: '2000-01-01' }, [slot({})])],
      ['slot switched off', card(med, [slot({ active: 0 })])],
      ['slot ended', card(med, [slot({ end_date: '2000-01-01' })])],
    ]) assert.doesNotMatch(markup, /stock\.noDose/, why);
  } finally {
    healthHelpers.setViewStateForTest('meds', { meId: null, personId: null, schedulesByMed: {} });
  }
});

test('#4230: saving an edited medication sends the stock only when the field was changed', async () => {
  const g = /** @type {any} */ (globalThis);
  const keep = { open: g.__openModal, api: g.__apiStub, win: g.window };
  /** @type {any[]} */
  const opened = [];
  g.__openModal = (/** @type {any} */ opts) => { opened.push(opts); };
  /** @type {any[]} */
  const patches = [];
  g.__apiStub = { patch: async (/** @type {string} */ _path, /** @type {any} */ body) => { patches.push(body); return { data: {} }; }, get: async () => ({ data: [] }) };
  g.window = g.window ?? {};
  const save = async (/** @type {any} */ med, /** @type {string} */ stockInput) => {
    /** @type {any} */
    let submit;
    const field = (value = '') => ({ value, checked: false, style: {}, dataset: {}, disabled: false, addEventListener() {} });
    /** @type {Record<string, any>} */
    const fields = { '#med-name': field(med.name), '#med-stock': field(stockInput), '#med-form': { addEventListener(/** @type {string} */ _t, /** @type {any} */ fn) { submit = fn; } } };
    healthHelpers.openMedModal(med);
    opened.at(-1).onSave({
      querySelector: (/** @type {string} */ sel) => (sel === '#med-sched-editor' ? null : sel === '[type="submit"]' ? { disabled: false } : fields[sel] ?? field()),
      querySelectorAll: () => [],
    });
    await submit({ preventDefault() {} });
    return patches.at(-1);
  };
  try {
    const med = { id: 7, name: 'Vitamin D', active: 1, stock_qty: 30 };
    // Another device may have taken a dose since this page loaded the 30.
    assert.equal('stock_qty' in await save(med, '30'), false, 'untouched: a counted-down stock stays');
    assert.equal((await save(med, '100')).stock_qty, 100, 'refilled');
    assert.equal((await save(med, '')).stock_qty, null, 'cleared');
    assert.equal((await save({ ...med, stock_qty: null }, '12')).stock_qty, 12, 'first entry');
  } finally {
    for (const [k, v] of [['__openModal', keep.open], ['__apiStub', keep.api], ['window', keep.win]]) {
      if (v === undefined) delete g[k]; else g[k] = v;
    }
  }
});
