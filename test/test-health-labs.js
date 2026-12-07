/**
 * Modul: Laborwerte-Logik-Test
 * Zweck: Reine Funktionen deriveFlag() (Referenz-Flag-Ableitung, spiegelt den
 *        Server), summarizeReport() (Analyten-Anzahl + Auffälligkeiten),
 *        analyteNames() (distinkte Analyt-Namen) und analyteTrend()
 *        (chronologischer Werteverlauf fürs Chart); dazu der gezeichnete Befund
 *        (test/health-harness.js): Zeilen mobil, Fokus nach der Wahl.
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-health-labs.js
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { withHealth } from './health-harness.js';
import { parseHtml, select } from './fake-dom.js';
import { sheet, PHONE, DESKTOP } from './css-cascade.js';

const {
  deriveFlag,
  summarizeReport,
  analyteNames,
  analyteTrend,
  defaultTrendAnalyte,
  LAB_FLAGS,
} = await import('../public/utils/health-labs.js');

// --------------------------------------------------------
// deriveFlag — spiegelt die Server-Ableitung
// --------------------------------------------------------

test('LAB_FLAGS listet low/normal/high', () => {
  assert.deepEqual(LAB_FLAGS, ['low', 'normal', 'high']);
});

test('deriveFlag: Wert unter ref_low → low', () => {
  assert.equal(deriveFlag(3, 3.5, 5.5), 'low');
});

test('deriveFlag: Wert über ref_high → high', () => {
  assert.equal(deriveFlag(6, 3.5, 5.5), 'high');
});

test('deriveFlag: Wert innerhalb der Grenzen → normal', () => {
  assert.equal(deriveFlag(4.5, 3.5, 5.5), 'normal');
});

test('deriveFlag: Grenzwerte selbst gelten als normal (inklusive Grenzen)', () => {
  assert.equal(deriveFlag(3.5, 3.5, 5.5), 'normal');
  assert.equal(deriveFlag(5.5, 3.5, 5.5), 'normal');
});

test('deriveFlag: nur eine Grenze gesetzt', () => {
  assert.equal(deriveFlag(10, 5, null), 'normal'); // über Untergrenze, keine Obergrenze
  assert.equal(deriveFlag(2, 5, null), 'low');
  assert.equal(deriveFlag(10, null, 8), 'high');
  assert.equal(deriveFlag(6, null, 8), 'normal');
});

test('deriveFlag: keine Grenze gesetzt → null (kein Flag)', () => {
  assert.equal(deriveFlag(42, null, null), null);
  assert.equal(deriveFlag(42, undefined, undefined), null);
  assert.equal(deriveFlag(42, '', ''), null);
});

test('deriveFlag: fehlender/ungültiger Wert → null', () => {
  assert.equal(deriveFlag(null, 1, 5), null);
  assert.equal(deriveFlag(undefined, 1, 5), null);
  assert.equal(deriveFlag('', 1, 5), null);
  assert.equal(deriveFlag('abc', 1, 5), null);
});

test('deriveFlag: String-Zahlen aus Formularfeldern werden geparst', () => {
  assert.equal(deriveFlag('2', '3.5', '5.5'), 'low');
  assert.equal(deriveFlag('4.5', '3.5', '5.5'), 'normal');
  assert.equal(deriveFlag('9', '3.5', '5.5'), 'high');
});

// --------------------------------------------------------
// summarizeReport
// --------------------------------------------------------

test('summarizeReport: zählt Analyten und Auffälligkeiten', () => {
  const report = {
    results: [
      { analyte: 'Hb', flag: 'normal' },
      { analyte: 'Ferritin', flag: 'low' },
      { analyte: 'CRP', flag: 'high' },
    ],
  };
  const s = summarizeReport(report);
  assert.equal(s.total, 3);
  assert.equal(s.abnormal, 2);
  assert.equal(s.hasAbnormal, true);
});

test('summarizeReport: nur normale Werte → keine Auffälligkeit', () => {
  const s = summarizeReport({ results: [{ flag: 'normal' }, { flag: 'normal' }] });
  assert.equal(s.total, 2);
  assert.equal(s.abnormal, 0);
  assert.equal(s.hasAbnormal, false);
});

test('summarizeReport: null-Flag (kein Referenzbereich) gilt nicht als auffällig', () => {
  const s = summarizeReport({ results: [{ flag: null }, { flag: 'high' }] });
  assert.equal(s.total, 2);
  assert.equal(s.abnormal, 1);
});

test('summarizeReport: fehlende/leere results → 0/0', () => {
  assert.deepEqual(summarizeReport({}), { total: 0, abnormal: 0, hasAbnormal: false });
  assert.deepEqual(summarizeReport(null), { total: 0, abnormal: 0, hasAbnormal: false });
  assert.deepEqual(summarizeReport({ results: [] }), { total: 0, abnormal: 0, hasAbnormal: false });
});

// --------------------------------------------------------
// analyteNames
// --------------------------------------------------------

test('analyteNames: distinkte Namen in Erst-Auftreten-Reihenfolge', () => {
  const reports = [
    { results: [{ analyte: 'Hb' }, { analyte: 'Ferritin' }] },
    { results: [{ analyte: 'Ferritin' }, { analyte: 'CRP' }] },
  ];
  assert.deepEqual(analyteNames(reports), ['Hb', 'Ferritin', 'CRP']);
});

test('analyteNames: case-insensitiv dedupliziert, erste Schreibweise gewinnt', () => {
  const reports = [
    { results: [{ analyte: 'Ferritin' }] },
    { results: [{ analyte: 'ferritin' }, { analyte: '  FERRITIN  ' }] },
  ];
  assert.deepEqual(analyteNames(reports), ['Ferritin']);
});

test('analyteNames: leere Namen und fehlende results werden ignoriert', () => {
  const reports = [
    { results: [{ analyte: '' }, { analyte: '  ' }, { analyte: 'Hb' }] },
    { },
    null,
  ];
  assert.deepEqual(analyteNames(reports), ['Hb']);
});

// --------------------------------------------------------
// analyteTrend
// --------------------------------------------------------

test('analyteTrend: chronologisch aufsteigend nach report_date', () => {
  const reports = [
    { id: 2, report_date: '2026-05-01', results: [{ analyte: 'Hb', value_num: 14, unit: 'g/dL', flag: 'normal', ref_low: 13, ref_high: 17 }] },
    { id: 1, report_date: '2026-03-01', results: [{ analyte: 'Hb', value_num: 12, unit: 'g/dL', flag: 'low', ref_low: 13, ref_high: 17 }] },
    { id: 3, report_date: '2026-07-01', results: [{ analyte: 'Hb', value_num: 15, unit: 'g/dL', flag: 'normal', ref_low: 13, ref_high: 17 }] },
  ];
  const trend = analyteTrend(reports, 'Hb');
  assert.deepEqual(trend.map((p) => p.value), [12, 14, 15]);
  assert.deepEqual(trend.map((p) => p.date), ['2026-03-01', '2026-05-01', '2026-07-01']);
  assert.equal(trend[0].flag, 'low');
  assert.equal(trend[0].unit, 'g/dL');
  assert.equal(trend[0].refLow, 13);
  assert.equal(trend[0].refHigh, 17);
});

test('analyteTrend: case-insensitiver Namensvergleich', () => {
  const reports = [
    { id: 1, report_date: '2026-01-01', results: [{ analyte: 'Glukose', value_num: 90 }] },
    { id: 2, report_date: '2026-02-01', results: [{ analyte: 'glukose', value_num: 95 }] },
  ];
  assert.deepEqual(analyteTrend(reports, 'GLUKOSE').map((p) => p.value), [90, 95]);
});

test('analyteTrend: Befunde ohne den Analyten oder ohne Wert entfallen', () => {
  const reports = [
    { id: 1, report_date: '2026-01-01', results: [{ analyte: 'Hb', value_num: 14 }] },
    { id: 2, report_date: '2026-02-01', results: [{ analyte: 'CRP', value_num: 3 }] }, // anderer Analyt
    { id: 3, report_date: '2026-03-01', results: [{ analyte: 'Hb', value_num: null }] }, // kein Wert
    { id: 4, report_date: '2026-04-01', results: [{ analyte: 'Hb', value_num: 'x' }] }, // ungültig
  ];
  const trend = analyteTrend(reports, 'Hb');
  assert.equal(trend.length, 1);
  assert.equal(trend[0].value, 14);
});

test('analyteTrend: Gleichstand beim Datum → Sortierung nach id', () => {
  const reports = [
    { id: 5, report_date: '2026-01-01', results: [{ analyte: 'Hb', value_num: 15 }] },
    { id: 2, report_date: '2026-01-01', results: [{ analyte: 'Hb', value_num: 13 }] },
  ];
  assert.deepEqual(analyteTrend(reports, 'Hb').map((p) => p.value), [13, 15]);
});

test('analyteTrend: leerer Name oder leere Eingabe → []', () => {
  assert.deepEqual(analyteTrend([{ id: 1, report_date: '2026-01-01', results: [{ analyte: 'Hb', value_num: 14 }] }], ''), []);
  assert.deepEqual(analyteTrend(null, 'Hb'), []);
  assert.deepEqual(analyteTrend(undefined, 'Hb'), []);
});

// Critique 2026-10-16: Laborwerte mobil waren eine seitlich scrollende Tabelle,
// die Bewertung („Niedrig") lag rechts ausserhalb des Bilds. Unter 640px steht
// jeder Analyt jetzt als Zeile (Name links, Wert rechts, Referenz und
// Bewertung darunter), auffaellige zuerst.
const BEFUNDE = [
  { id: 7, report_date: '2026-10-03', lab_name: 'Praxis', results: [
    { id: 1, analyte: 'Ferritin', value_num: 24, unit: 'ng/ml', flag: 'normal', ref_low: 15, ref_high: 150 },
    { id: 2, analyte: 'Vitamin D', value_num: 22, unit: 'ng/ml', flag: 'low', ref_low: 30, ref_high: 100 },
    { id: 3, analyte: 'Kalium', value_num: 4.2, flag: null, ref_low: null, ref_high: null },
    { id: 4, analyte: 'TSH', value_num: 5, unit: 'mU/l', flag: 'high', ref_low: 0.4, ref_high: 4 },
  ] },
  { id: 6, report_date: '2026-08-01', lab_name: 'Praxis', results: [
    { id: 5, analyte: 'Ferritin', value_num: 30, unit: 'ng/ml', flag: 'normal', ref_low: 15, ref_high: 150 },
  ] },
];
const labsSeite = { route: '/health/labs', answers: { '/health/labs': { data: BEFUNDE } } };

test('Laborwerte mobil: Zeilen statt seitlich scrollender Tabelle, auffaellige zuerst (Critique 2026-10-16)', async () => {
  await withHealth(labsSeite, ({ container }) => {
    assert.ok(container.querySelector('.health-lab-rows'), 'der Befund ist gezeichnet');
    const zeilen = container.querySelectorAll('.health-lab-rows__row');
    const name = (z) => z.querySelector('.health-lab-rows__analyte').textContent.trim();
    assert.deepEqual(zeilen.map(name), ['Vitamin D', 'TSH', 'Ferritin', 'Kalium'], 'auffaellige Werte vorn, sonst die Reihenfolge des Befunds');
    const vitD = zeilen[0];
    assert.match(vitD.querySelector('.health-lab-rows__ref')?.textContent ?? '', /health\.labs\.col\.reference/, 'die Referenz ist beschriftet');
    const zeilenFlagge = vitD.querySelector('.health-lab-rows__meta .health-lab-flag');
    const tabellenFlagge = container.querySelector('.health-lab-table-wrap .health-lab-flag--low');
    assert.ok(zeilenFlagge && tabellenFlagge, 'die Bewertung steht in Zeile und Tabelle');
    assert.equal(zeilenFlagge.outerHTML, tabellenFlagge.outerHTML, 'als Pfeil plus Wort, wie in der Tabelle');
    assert.ok(!zeilen[3].querySelector('.health-lab-rows__meta'), 'ohne Referenz und Bewertung keine leere Zeile darunter');
    // Je Breite eine Fassung, wie die Kaskade sie zeigt.
    const css = sheet('health.css');
    const tabelle = container.querySelector('.health-lab-table-wrap');
    const liste = container.querySelector('.health-lab-rows');
    assert.ok(tabelle && liste, 'beide Fassungen stehen im Markup');
    assert.equal(css.value(tabelle, 'display', { env: PHONE }), 'none', 'mobil keine Tabelle');
    assert.equal(css.value(liste, 'display', { env: PHONE }), 'block', 'mobil die Zeilen');
    assert.equal(css.value(liste, 'display', { env: DESKTOP }), 'none', 'ab 640px keine Zeilen');
    assert.notEqual(css.value(tabelle, 'display', { env: DESKTOP }), 'none', 'ab 640px die Tabelle');
  });
});

// Re-Critique 2026-10-17 (Persona Sam): wer per Tastatur einen anderen Befund
// waehlte, verlor den Fokus an BODY - der Neuaufbau tauschte die Liste aus.
// Gemessen im Browser (Playwright, 1440 und 390): vorher BODY, nachher die
// gewaehlte Karte. Hier an der gezeichneten Seite: nach dem Tipp steht der
// Fokus auf der Karte DESSELBEN Befunds im neuen Baum.
test('Laborwerte: die Wahl eines Befunds behaelt den Fokus auf seiner Karte', async () => {
  await withHealth(labsSeite, ({ container, doc }) => {
    const karte = (id) => container.querySelector(`.health-lab-card[data-report-id="${id}"]`);
    const alt = karte(6);
    assert.ok(alt, 'die Karte des aelteren Befunds steht in der Liste');
    alt.click();
    const neu = karte(6);
    // Elemente nie an assert.equal: die Fehlermeldung formatierte den ganzen Baum.
    assert.ok(neu && neu !== alt, 'die Liste wurde neu aufgebaut');
    assert.ok(doc.activeElement === neu, `der Fokus steht auf der gewaehlten Karte, nicht auf ${doc.activeElement?.tagName}`);
  });
});

// --------------------------------------------------------
// defaultTrendAnalyte (R20, Re-Critique 2026-10-17 a5 P2-6)
// --------------------------------------------------------

test('defaultTrendAnalyte: der auffaellige Wert des neuesten Befunds fuehrt, nicht der erste Name', () => {
  const reports = [
    { id: 1, report_date: '2026-03-01', results: [
      { analyte: 'Ferritin', value_num: 40, flag: 'normal' },
      { analyte: 'Vitamin D', value_num: 24, flag: 'low' },
    ] },
    { id: 2, report_date: '2026-09-01', results: [
      { analyte: 'Ferritin', value_num: 45, flag: 'normal' },
      { analyte: 'vitamin d', value_num: 18, flag: 'low' },
      { analyte: 'TSH', value_num: 5, flag: 'high' },
    ] },
  ];
  assert.equal(analyteNames(reports)[0], 'Ferritin', 'Vorbedingung: der erste Name ist unauffaellig');
  assert.equal(defaultTrendAnalyte(reports), 'Vitamin D', 'auffaellig im neuesten Befund UND mit Verlauf; die Schreibweise der Liste');
  // Die Listenreihenfolge entscheidet nicht, welcher Befund der neueste ist.
  assert.equal(defaultTrendAnalyte([...reports].reverse()).toLowerCase(), 'vitamin d');
  // Ohne Verlauf: der auffaellige Wert trotzdem.
  assert.equal(defaultTrendAnalyte([reports[1]]), 'vitamin d');
  // Nichts auffaellig: der erste mit Verlauf, sonst der erste Name.
  const calm = reports.map((r) => ({ ...r, results: r.results.map((x) => ({ ...x, flag: 'normal' })) }));
  assert.equal(defaultTrendAnalyte(calm), 'Ferritin');
  assert.equal(defaultTrendAnalyte([]), null);
});
