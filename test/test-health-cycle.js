/**
 * Modul: Zyklus-Logik-Test
 * Zweck: Reine Funktionen aus public/shared/health-cycle/ — Presets, Kennzahlen
 *        (cycleStats), Vorhersage (predictCycle: Zyklustag/Phase/nächste Periode/
 *        Eisprung/fruchtbares Fenster), Monatskalender (buildCycleCalendar) und
 *        Ring-Segmente (cycleRing). DOM-frei.
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-health-cycle.js
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync } from 'node:fs';
import { markupOf, mountedMarkup } from './lit-markup.js';
import { readFileSync } from './read-source.js';

const { FLOW_LEVELS, FLOW_VALUES, flowLevel, SYMPTOM_TYPES, SYMPTOM_VALUES, symptomType, INTENSITY_LEVELS, symptomIntensityLabelKey, normalizeSymptomEntries, MOOD_TYPES, MOOD_VALUES, moodType, PHASE, TYPICAL_CYCLE_RANGE, CERVIX_MUCUS_TYPES, CERVIX_MUCUS_VALUES, TEST_RESULT_VALUES, INTIMACY_TYPES, INTIMACY_VALUES, CONTRACEPTION_TYPES, CONTRACEPTION_VALUES, HORMONAL_CONTRACEPTION_VALUES } = await import('../public/shared/health-cycle/vocabulary.ts');
const { daysBetween, sortPeriodsAsc, cycleGaps, periodLengths, cycleStats, pregnancyInfo, cycleLengthTrend, isTypicalCycleLength } = await import('../public/shared/health-cycle/stats.ts');
const { predictCycle, projectFutureCycles } = await import('../public/shared/health-cycle/prediction.ts');
const { buildCycleCalendar, cycleRing, pmsWindow } = await import('../public/shared/health-cycle/calendar.ts');
const { detectTemperatureShift, bbtSeries } = await import('../public/shared/health-cycle/temperature.ts');
const { symptomFrequencyByPhase, feelingFrequencyByPhase, normalizeFeelingEntries, symptomIntensityTrend, symptomCyclePattern, cycleReader, predictSymptomLikelihood } = await import('../public/shared/health-cycle/symptoms.ts');
const { periodFlowSummary, periodFlowLoad, periodFlowStats, heavyBleedingSignal, PAIN_SYMPTOM_VALUES, painSummary, peakPainDay } = await import('../public/shared/health-cycle/bleeding-pain.ts');

const { todayKey: heuteKey, addLocalDays } = await import('../public/shared/date.ts');
const { referenceSymptomPattern, referenceSymptomFrequency, referenceFeelingFrequency, referencePainSummary, referencePeakPainDay } = await import('./helpers/cycle-history-reference.ts');

const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
const translate = (key) => key.split('.').reduce((value, segment) => value?.[segment], de);

// Baut eine Historie aus Startdaten mit fester Periodenlänge (Tage).
function periods(starts, periodLen = 5) {
  return starts.map((start, i) => {
    const d = new Date(`${start}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + periodLen - 1);
    return { id: i + 1, start_date: start, end_date: d.toISOString().slice(0, 10) };
  });
}

// Baut Tages-Logs mit Basaltemperatur aus [datum, wert, einheit?]-Tripeln
// (einheit default 'c'). Nur die fuer detectTemperatureShift() relevanten
// Felder.
function tempLogs(entries) {
  return entries.map(([log_date, basal_temp, basal_temp_unit = 'c']) => ({ log_date, basal_temp, basal_temp_unit }));
}

// --------------------------------------------------------
// Presets
// --------------------------------------------------------

test('FLOW_LEVELS: value + labelKey + aufsteigender rank', () => {
  assert.equal(FLOW_LEVELS.length, 4);
  FLOW_LEVELS.forEach((f, i) => {
    assert.equal(typeof f.value, 'string');
    assert.ok(f.labelKey.startsWith('health.cycle.flow.'));
    assert.equal(f.rank, i + 1);
  });
  assert.deepEqual(FLOW_VALUES, ['spotting', 'light', 'medium', 'heavy']);
  assert.equal(flowLevel('heavy').rank, 4);
  assert.equal(flowLevel('nope'), null);
});

test('SYMPTOM_TYPES / MOOD_TYPES: vollständige labelKeys + icons', () => {
  assert.ok(SYMPTOM_TYPES.length >= 6);
  for (const s of SYMPTOM_TYPES) {
    assert.ok(s.labelKey.startsWith('health.cycle.symptom.'));
    assert.equal(typeof s.icon, 'string');
    assert.equal(s.hasIntensity, true);
  }
  assert.ok(SYMPTOM_VALUES.includes('cramps'));
  assert.equal(symptomType('cramps').value, 'cramps');
  assert.equal(symptomType('unknown'), null);
  // Jeder Wert kommt genau einmal vor - eine versehentliche Dopplung beim
  // Erweitern der Liste würde SYMPTOM_VALUES sonst still verkürzt lassen.
  assert.equal(new Set(SYMPTOM_VALUES).size, SYMPTOM_VALUES.length);
  for (const m of MOOD_TYPES) {
    assert.ok(m.labelKey.startsWith('health.cycle.mood.'));
    assert.equal(typeof m.icon, 'string');
  }
  assert.equal(moodType('great').value, 'great');
  assert.equal(moodType('unknown'), null);
});

// CERVIX_MUCUS_TYPES/TEST_RESULT_VALUES/INTIMACY_TYPES/CONTRACEPTION_TYPES
// haben EIN Zuhause hier statt mehrerer Kopien (server/routes/health/cycle.js
// + public/pages/health.js importieren sie).
test('CERVIX_MUCUS_TYPES/INTIMACY_TYPES: vollständige labelKeys, Werte einmalig', () => {
  for (const m of CERVIX_MUCUS_TYPES) assert.ok(m.labelKey.startsWith('health.cycle.mucus.'));
  assert.deepEqual(CERVIX_MUCUS_VALUES, CERVIX_MUCUS_TYPES.map((m) => m.value));
  assert.equal(new Set(CERVIX_MUCUS_VALUES).size, CERVIX_MUCUS_VALUES.length);

  for (const i of INTIMACY_TYPES) assert.ok(i.labelKey.startsWith('health.cycle.intimacy.'));
  assert.deepEqual(INTIMACY_VALUES, INTIMACY_TYPES.map((i) => i.value));
  assert.equal(new Set(INTIMACY_VALUES).size, INTIMACY_VALUES.length);
});

test('TEST_RESULT_VALUES: genau negative/positive', () => {
  assert.deepEqual(TEST_RESULT_VALUES, ['negative', 'positive']);
});

test('CONTRACEPTION_TYPES: HORMONAL_CONTRACEPTION_VALUES ist eine Teilmenge von CONTRACEPTION_VALUES, hormonal-Flag konsistent', () => {
  assert.deepEqual(CONTRACEPTION_VALUES, CONTRACEPTION_TYPES.map((c) => c.value));
  assert.equal(new Set(CONTRACEPTION_VALUES).size, CONTRACEPTION_VALUES.length);
  for (const c of CONTRACEPTION_TYPES) assert.ok(c.labelKey.startsWith('health.cycle.settings.contraceptionOptions.'));

  // Teilmenge ⊆ Gesamtmenge.
  for (const v of HORMONAL_CONTRACEPTION_VALUES) assert.ok(CONTRACEPTION_VALUES.includes(v));
  // Die abgeleitete Teilmenge muss exakt den als hormonal:true markierten Einträgen entsprechen.
  assert.deepEqual(
    [...HORMONAL_CONTRACEPTION_VALUES].sort(),
    CONTRACEPTION_TYPES.filter((c) => c.hormonal).map((c) => c.value).sort(),
  );
  assert.deepEqual([...HORMONAL_CONTRACEPTION_VALUES].sort(), ['hormonal_iud', 'implant', 'injection', 'patch', 'pill', 'ring'].sort());
});

test('INTENSITY_LEVELS: drei Stufen, symptomIntensityLabelKey löst sie auf', () => {
  assert.deepEqual(INTENSITY_LEVELS.map((l) => l.value), [1, 2, 3]);
  for (const l of INTENSITY_LEVELS) assert.ok(l.labelKey.startsWith('health.cycle.intensity.'));
  assert.equal(symptomIntensityLabelKey(1), 'health.cycle.intensity.mild');
  assert.equal(symptomIntensityLabelKey(2), 'health.cycle.intensity.moderate');
  assert.equal(symptomIntensityLabelKey(3), 'health.cycle.intensity.severe');
  assert.equal(symptomIntensityLabelKey(0), null);
  assert.equal(symptomIntensityLabelKey(4), null);
  assert.equal(symptomIntensityLabelKey(undefined), null);
});

test('normalizeSymptomEntries: aktuelles Array-Format mit Intensität', () => {
  const entries = normalizeSymptomEntries([{ key: 'Cramps', intensity: 2 }, { key: 'headache', intensity: '3' }]);
  assert.deepEqual(entries, [{ key: 'cramps', intensity: 2 }, { key: 'headache', intensity: 3 }]);
});

test('normalizeSymptomEntries: dedupliziert nach key, letzter Eintrag gewinnt', () => {
  const entries = normalizeSymptomEntries([{ key: 'cramps', intensity: 1 }, { key: 'cramps', intensity: 3 }]);
  assert.deepEqual(entries, [{ key: 'cramps', intensity: 3 }]);
});

test('normalizeSymptomEntries: ungültige Intensität wird zu null, nicht verworfen', () => {
  assert.deepEqual(normalizeSymptomEntries([{ key: 'cramps', intensity: 9 }]), [{ key: 'cramps', intensity: null }]);
  assert.deepEqual(normalizeSymptomEntries([{ key: 'cramps', intensity: 0 }]), [{ key: 'cramps', intensity: null }]);
  assert.deepEqual(normalizeSymptomEntries([{ key: 'cramps' }]), [{ key: 'cramps', intensity: null }]);
  assert.deepEqual(normalizeSymptomEntries([{ key: 'cramps', intensity: 'nope' }]), [{ key: 'cramps', intensity: null }]);
});

test('normalizeSymptomEntries: unlesbare/ungültige Schlüssel fallen still raus', () => {
  assert.deepEqual(normalizeSymptomEntries([{ key: 'bad key!' }, { key: '' }, { key: 'a'.repeat(33) }]), []);
});

// Abwärtskompatibilität: vor Phase 2 gespeicherte Werte kamen als Komma-String
// oder reines String-Array, beide ohne Intensität.
test('normalizeSymptomEntries: Komma-String und String-Array (Vor-Phase-2-Format)', () => {
  assert.deepEqual(normalizeSymptomEntries('cramps,headache,cramps'),
    [{ key: 'cramps', intensity: null }, { key: 'headache', intensity: null }]);
  assert.deepEqual(normalizeSymptomEntries(['cramps', 'headache']),
    [{ key: 'cramps', intensity: null }, { key: 'headache', intensity: null }]);
});

test('normalizeSymptomEntries: leer/null/undefined ergibt ein leeres Array', () => {
  assert.deepEqual(normalizeSymptomEntries(undefined), []);
  assert.deepEqual(normalizeSymptomEntries(null), []);
  assert.deepEqual(normalizeSymptomEntries(''), []);
  assert.deepEqual(normalizeSymptomEntries([]), []);
});

// MOOD_VALUES ist die Auswahl-Reihenfolge der Stimmungs-Chips, nicht nur eine
// Menge: von "great" nach "anxious". Wie bei FLOW_VALUES/SYMPTOM_VALUES hält der
// Guard die abgeleitete Liste an ihre Presets gebunden.
test('MOOD_VALUES: aus MOOD_TYPES abgeleitet, feste Reihenfolge', () => {
  assert.deepEqual(MOOD_VALUES, MOOD_TYPES.map((m) => m.value));
  assert.deepEqual(MOOD_VALUES, ['great', 'good', 'neutral', 'sensitive', 'sad', 'irritable', 'anxious']);
  assert.equal(new Set(MOOD_VALUES).size, MOOD_VALUES.length);
  assert.ok(Object.isFrozen(MOOD_VALUES));
});

// Die startsWith-Prüfungen oben belegen nur das Präfix. Ein Preset ohne
// Übersetzung würde dort durchrutschen und erst in der UI als roher Key auffallen.
test('jeder Zyklus-Preset-labelKey ist in de.json übersetzt', () => {
  const presets = [...FLOW_LEVELS, ...SYMPTOM_TYPES, ...MOOD_TYPES];
  for (const p of presets) {
    assert.equal(typeof translate(p.labelKey), 'string', `${p.labelKey} fehlt in de.json`);
  }
});

// --------------------------------------------------------
// Datums-/Historie-Helfer
// --------------------------------------------------------

test('daysBetween: ganzzahlige Differenz, NaN bei Müll', () => {
  assert.equal(daysBetween('2026-01-01', '2026-01-08'), 7);
  assert.equal(daysBetween('2026-01-08', '2026-01-01'), -7);
  assert.equal(daysBetween('2026-02-28', '2026-03-01'), 1); // 2026 kein Schaltjahr
  assert.ok(Number.isNaN(daysBetween('', '2026-01-01')));
});

test('sortPeriodsAsc: aufsteigend, filtert kaputte Zeilen', () => {
  const asc = sortPeriodsAsc([
    { start_date: '2026-03-01' }, { start_date: null }, { start_date: '2026-01-01' },
  ]);
  assert.deepEqual(asc.map((p) => p.start_date), ['2026-01-01', '2026-03-01']);
});

test('cycleGaps / periodLengths', () => {
  const hist = periods(['2026-01-01', '2026-01-29', '2026-02-26'], 5); // Abstände 28/28
  assert.deepEqual(cycleGaps(hist), [28, 28]);
  assert.deepEqual(periodLengths(hist), [5, 5, 5]);
});

// --------------------------------------------------------
// cycleStats
// --------------------------------------------------------

test('cycleStats: Mittelwerte aus Historie + Regelmäßigkeit', () => {
  // 4 Perioden -> 3 Lücken, erreicht MIN_HISTORY_GAPS.
  const s = cycleStats(periods(['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26'], 5));
  assert.equal(s.count, 4);
  assert.equal(s.avgCycle, 28);
  assert.equal(s.avgPeriod, 5);
  assert.equal(s.regular, true);
  assert.equal(s.source, 'history');
});

test('cycleStats: unter MIN_HISTORY_GAPS bleibt es beim Default, aber mit source "insufficient_history"', () => {
  const noHistory = cycleStats([]);
  assert.equal(noHistory.avgCycle, 28);
  assert.equal(noHistory.source, 'default');

  const oneGap = cycleStats(periods(['2026-01-01', '2026-01-29'], 5)); // 1 Lücke
  assert.equal(oneGap.avgCycle, 28); // Default-Fallback, NICHT der (zufällig gleiche) Ein-Punkt-Mittelwert
  assert.equal(oneGap.source, 'insufficient_history');

  const twoGaps = cycleStats(periods(['2026-01-01', '2026-01-31', '2026-03-01'], 5)); // 30/29, noch unter der Schwelle
  assert.equal(twoGaps.avgCycle, 28); // weiterhin Default, nicht der abgeleitete ~29.5-Mittelwert
  assert.equal(twoGaps.source, 'insufficient_history');

  const threeGaps = cycleStats(periods(['2026-01-01', '2026-01-31', '2026-03-01', '2026-04-01'], 5)); // 30/29/31
  assert.equal(threeGaps.avgCycle, 30); // jetzt greift der abgeleitete Mittelwert
  assert.equal(threeGaps.source, 'history');
});

test('cycleStats: manuelle Einstellung gewinnt unabhängig von der Lücken-Anzahl', () => {
  const s = cycleStats(periods(['2026-01-01', '2026-01-29'], 5), { cycle_length_avg: 35 }); // nur 1 Lücke
  assert.equal(s.avgCycle, 35);
  assert.equal(s.source, 'settings');
});

test('cycleStats: unregelmäßig, wenn Schwankung > 7 Tage', () => {
  const s = cycleStats(periods(['2026-01-01', '2026-01-25', '2026-03-05'], 4)); // 24 / 39
  assert.equal(s.regular, false);
  assert.equal(s.variation, 15);
});

test('cycleStats: Einstellungen überschreiben Historie, Defaults ohne Daten', () => {
  const s = cycleStats(periods(['2026-01-01', '2026-01-29']), { cycle_length_avg: 30, period_length_avg: 6, luteal_length: 13 });
  assert.equal(s.avgCycle, 30);
  assert.equal(s.avgPeriod, 6);
  assert.equal(s.lutealLength, 13);
  assert.equal(s.source, 'settings');

  const empty = cycleStats([]);
  assert.equal(empty.avgCycle, 28);
  assert.equal(empty.avgPeriod, 5);
  assert.equal(empty.source, 'default');
});

test('cycleStats: explizite NULL-Einstellungen fallen auf Historie zurück (Number(null)≠0-Falle)', () => {
  // GET /cycle/settings liefert cycle_length_avg=null etc. — darf NICHT auf die
  // Clamp-Untergrenze (15/1) fallen, sondern die abgeleiteten Werte nutzen.
  const s = cycleStats(periods(['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26'], 5),
    { cycle_length_avg: null, period_length_avg: null, luteal_length: null, track_fertility: 1 });
  assert.equal(s.avgCycle, 28);
  assert.equal(s.avgPeriod, 5);
  assert.equal(s.lutealLength, 14);
  assert.equal(s.source, 'history');
});

// A-3: eine implausible Lücke (Ueberlappung/Doppel-Erfassung ODER ein Start
// in der Zukunft) darf den Mittelwert/die Schwankung nicht verzerren.
// Historie (Starts): 01-01, 01-29 (Lücke 28, plausibel), 02-01 (Lücke zu
// 01-29: 3 Tage - unplausibel, < 10), 03-01 (Lücke zu 02-01: 28, plausibel),
// 03-29 (Lücke zu 03-01: 28, plausibel), 04-20 (Lücke zu 03-29: 22 Tage -
// an sich plausibel, ABER 04-20 liegt NACH "heute" 04-01, zählt also nicht
// als abgeschlossene Lücke). Bleiben 3 plausible Lücken: 28/28/28.
test('cycleGaps/cycleStats: unplausible Lücken (Ueberlappung < 10 Tage, Start in der Zukunft) werden ausgeschlossen', () => {
  const hist = periods([
    '2026-01-01', '2026-01-29', '2026-02-01', '2026-03-01', '2026-03-29', '2026-04-20',
  ], 3);
  const today = '2026-04-01';

  assert.deepEqual(cycleGaps(hist, today), [28, 28, 28]);

  const s = cycleStats(hist, {}, today);
  assert.equal(s.excludedGaps, 2);       // die 3-Tage- und die Zukunfts-Lücke
  assert.equal(s.plausibleGapCount, 3);
  assert.equal(s.avgCycle, 28);          // Mittel aus [28,28,28] - NICHT durch die 3-Tage-Lücke verzerrt
  assert.equal(s.minCycle, 28);
  assert.equal(s.maxCycle, 28);
  assert.equal(s.variation, 0);
  assert.equal(s.regular, true);
  assert.equal(s.source, 'history');
});

test('cycleGaps: ohne todayKey-Argument Default "heute" - unplausible Lücken bleiben in beiden Fällen aussen vor', () => {
  // Alle Test-Daten liegen (Stand des Depots) klar in der Vergangenheit -
  // dieselbe 3-Tage-Lücke wird unabhängig vom Referenzdatum ausgeschlossen.
  const hist = periods(['2026-01-01', '2026-01-29', '2026-02-01', '2026-03-01'], 3);
  assert.deepEqual(cycleGaps(hist, '2026-06-01'), [28, 28]);
});

// Eine harte 90-Tage-Obergrenze schnitt bislang JEDE
// Lücke einer Person mit konsistent langen (~95-100 Tage, PCOS-/oligomeno-
// rrhoe-typischen) Zyklen weg - der Mittelwert fiel trotz konsistenter
// Historie auf den 28-Tage-Default zurück. Reichen PLAUSIBEL (10-90 Tage)
// allein die MIN_HISTORY_GAPS-Schwelle nicht, aber PLAUSIBEL+LANG (90-365
// Tage) zusammen, werden auch die langen Lücken für den Mittelwert gerettet.
test('cycleStats: konsistente 97-Tage-Zyklen werden gerettet (avgCycle 60 - Clamp-Obergrenze, source "history")', () => {
  const hist = periods(['2020-01-01', '2020-04-07', '2020-07-13', '2020-10-18'], 5); // 3× 97 Tage
  const today = '2020-10-28';
  const s = cycleStats(hist, {}, today);
  assert.equal(s.avgCycle, 60); // clampInt(97, 15, 60) - reproduziert denselben Wert wie vor der 90-Tage-Grenze
  assert.equal(s.source, 'history');
  assert.equal(s.excludedGaps, 0); // alle drei langen Lücken wurden gerettet, keine bleibt ausgeschlossen
  assert.equal(s.plausibleGapCount, 3);
});

test('cycleStats: eine einzelne lange Lücke bleibt ausgeschlossen, wenn die plausiblen Lücken die Schwelle allein schon erreichen', () => {
  // Drei 28-Tage-Lücken erreichen MIN_HISTORY_GAPS (3) bereits allein - die
  // vierte, 200-Tage-Lücke ist dann weiterhin ein Ausreisser, kein Signal für
  // einen generell langen Zyklus, und bleibt ausgeschlossen.
  const hist = periods(['2020-01-01', '2020-01-29', '2020-02-26', '2020-03-25', '2020-10-11'], 5);
  const today = '2020-10-21';
  const s = cycleStats(hist, {}, today);
  assert.equal(s.avgCycle, 28);
  assert.equal(s.excludedGaps, 1); // die 200-Tage-Lücke - NICHT gerettet
  assert.equal(s.plausibleGapCount, 3);
});

test('cycleStats: eine zu kurze (< 10 Tage) Lücke bleibt IMMER ausgeschlossen, auch wenn die Rettung für lange Lücken greift', () => {
  // Lückenfolge 97/3/97/97: die drei langen Lücken reichen zusammen für die
  // Rettung (MIN_HISTORY_GAPS=3) - die 3-Tage-Lücke dazwischen ist trotzdem
  // NIE rettbar (Ueberlappung/Doppel-Erfassung, nicht "langer Zyklus").
  const hist = periods(['2020-01-01', '2020-04-07', '2020-04-10', '2020-07-16', '2020-10-21'], 5);
  const today = '2020-10-31';
  const s = cycleStats(hist, {}, today);
  assert.equal(s.avgCycle, 60); // Mittel aus den drei geretteten 97-Tage-Lücken, clamped
  assert.equal(s.excludedGaps, 1); // nur die 3-Tage-Lücke - die drei langen wurden gerettet
  assert.equal(s.plausibleGapCount, 3);
});

// --------------------------------------------------------
// predictCycle
// --------------------------------------------------------

test('predictCycle: ohne Historie → hasData=false', () => {
  const p = predictCycle([], {}, '2026-06-01');
  assert.equal(p.hasData, false);
});

test('predictCycle: Zyklustag, nächste Periode, Eisprung, fruchtbares Fenster', () => {
  // Letzter Start 2026-06-01, Ø-Zyklus 28, Lutealphase 14 → Eisprung 2026-06-15.
  const hist = periods(['2026-04-06', '2026-05-04', '2026-06-01'], 5);
  const p = predictCycle(hist, {}, '2026-06-10');
  assert.equal(p.hasData, true);
  assert.equal(p.lastStart, '2026-06-01');
  assert.equal(p.cycleDay, 10);         // 9 Tage nach Start + 1
  assert.equal(p.avgCycle, 28);
  assert.equal(p.nextStart, '2026-06-29');
  assert.equal(p.daysUntilNext, 19);
  assert.equal(p.ovulationDate, '2026-06-15');
  assert.equal(p.fertileStart, '2026-06-10'); // Eisprung − 5
  assert.equal(p.fertileEnd, '2026-06-15');
  assert.equal(p.phase, PHASE.FERTILE);       // 2026-06-10 liegt im Fenster
});

test('predictCycle: Phase Menstruation an Tag 2', () => {
  const p = predictCycle(periods(['2026-06-01'], 5), {}, '2026-06-02');
  assert.equal(p.phase, PHASE.MENSTRUATION);
  assert.equal(p.cycleDay, 2);
});

test('predictCycle: Eisprungtag + Lutealphase', () => {
  const hist = periods(['2026-06-01'], 5);
  const ov = predictCycle(hist, {}, '2026-06-15');
  assert.equal(ov.phase, PHASE.OVULATION);
  assert.equal(ov.daysUntilOvulation, 0);
  const lut = predictCycle(hist, {}, '2026-06-20');
  assert.equal(lut.phase, PHASE.LUTEAL);
});

test('predictCycle: track_fertility=0 blendet Fruchtbarkeit aus', () => {
  const p = predictCycle(periods(['2026-06-01'], 5), { track_fertility: 0 }, '2026-06-12');
  assert.equal(p.ovulationDate, null);
  assert.equal(p.fertileStart, null);
  assert.notEqual(p.phase, PHASE.FERTILE);
});

test('predictCycle: überfällig, wenn heute nach vorhergesagtem Start', () => {
  const p = predictCycle(periods(['2026-06-01'], 5), {}, '2026-07-05'); // nextStart 06-29
  assert.equal(p.isPredictedOverdue, true);
  assert.ok(p.daysUntilNext < 0);
});

// Hormonelle Verhütung (Untermenge, siehe server/routes/health/cycle.js
// CONTRACEPTION_VALUES) schaltet Eisprung/fruchtbares Fenster ab wie
// track_fertility=0, dokumentiert aber zusätzlich WARUM.
test('predictCycle: hormonelle Verhütung unterdrückt die Fruchtbarkeits-Vorhersage, mit Grund-Flag', () => {
  const hist = periods(['2026-06-01'], 5); // Ø-Zyklus 28 (Default), Luteal 14 -> kalendarisch Eisprung 2026-06-15
  const pill = predictCycle(hist, { contraception: 'pill' }, '2026-06-10');
  assert.equal(pill.trackFertility, false);
  assert.equal(pill.ovulationDate, null);
  assert.equal(pill.fertileStart, null);
  assert.equal(pill.fertileEnd, null);
  assert.equal(pill.fertilitySuppressed, 'contraception');
  assert.notEqual(pill.phase, PHASE.FERTILE);
});

test('predictCycle: nicht-hormonelle/unbekannte Verhütung ändert nichts', () => {
  const hist = periods(['2026-06-01'], 5);
  const copper = predictCycle(hist, { contraception: 'copper_iud' }, '2026-06-10');
  assert.equal(copper.trackFertility, true);
  assert.equal(copper.fertilitySuppressed, null);
  assert.equal(copper.ovulationDate, '2026-06-15');

  const none = predictCycle(hist, { contraception: null }, '2026-06-10');
  assert.equal(none.trackFertility, true);
  assert.equal(none.fertilitySuppressed, null);

  const unset = predictCycle(hist, {}, '2026-06-10');
  assert.equal(unset.fertilitySuppressed, null);
});

test('cycleRing: hormonelle Verhütung - keine Eisprung-/Fruchtbarkeits-Segmente (dieselbe Route wie track_fertility)', () => {
  const p = predictCycle(periods(['2026-06-01'], 5), { contraception: 'hormonal_iud' }, '2026-06-08');
  const ring = cycleRing(p);
  assert.ok(ring.segments.every((s) => s.phase === PHASE.MENSTRUATION));
  assert.equal(ring.ovulationFrac, null);
});

// Perimenopause-Modus: eine Spanne aus dem TATSAECHLICHEN Min/Max der
// juengsten plausiblen Lücken, zusätzlich zum unveränderten Mittelwert-
// `nextStart`. Historie: Lücken 24 (01-01 -> 01-25), 32 (01-25 -> 02-26), 28
// (02-26 -> 03-26) - Ø (24+32+28)/3 = 28, Variation 32-24=8 (> 7, wäre ohne
// den Modus "unregelmäßig").
test('predictCycle: Perimenopause-Modus liefert eine Min/Max-Spanne, regular wird unterdrückt', () => {
  const hist = periods(['2026-01-01', '2026-01-25', '2026-02-26', '2026-03-26'], 5);
  const p = predictCycle(hist, { perimenopause_mode: 1 }, '2026-04-01');
  assert.equal(p.perimenopause, true);
  assert.equal(p.stats.regular, null);
  assert.equal(p.stats.minCycle, 24);
  assert.equal(p.stats.maxCycle, 32);
  assert.equal(p.nextStart, '2026-04-23');           // unverändert: Mittelwert-basiert (28 Tage)
  assert.deepEqual(p.nextStartRange, { min: '2026-04-19', max: '2026-04-27' }); // lastStart 03-26 + 24 / + 32
});

test('predictCycle: Perimenopause-Modus ohne genug plausible Lücken - perimenopause=true, aber keine Spanne', () => {
  const hist = periods(['2026-01-01', '2026-01-29'], 5); // nur 1 Lücke, < MIN_HISTORY_GAPS
  const p = predictCycle(hist, { perimenopause_mode: 1 }, '2026-02-01');
  assert.equal(p.perimenopause, true);
  assert.equal(p.nextStartRange, null);
});

test('predictCycle: ohne Perimenopause-Modus bleibt regular normal berechnet', () => {
  const hist = periods(['2026-01-01', '2026-01-25', '2026-02-26', '2026-03-26'], 5);
  const p = predictCycle(hist, {}, '2026-04-01');
  assert.equal(p.perimenopause, false);
  assert.equal(p.nextStartRange, null);
  assert.equal(p.stats.regular, false); // Variation 8 > 7
});

// --------------------------------------------------------
// detectTemperatureShift (BBT, Phase 3)
// --------------------------------------------------------

test('detectTemperatureShift: klarer Anstieg nach 6 niedrigen Werten wird erkannt', () => {
  const logs = tempLogs([
    ['2026-06-01', 36.30], ['2026-06-02', 36.30], ['2026-06-03', 36.30],
    ['2026-06-04', 36.30], ['2026-06-05', 36.30], ['2026-06-06', 36.30],
    ['2026-06-07', 36.55], ['2026-06-08', 36.60], ['2026-06-09', 36.58],
  ]);
  assert.equal(detectTemperatureShift(logs, '2026-06-01'), '2026-06-07');
});

test('detectTemperatureShift: zu wenig Messwerte (< 6 Basislinie + 3 Anstieg) → null', () => {
  const logs = tempLogs([
    ['2026-06-01', 36.30], ['2026-06-02', 36.30], ['2026-06-03', 36.30],
    ['2026-06-04', 36.30], ['2026-06-05', 36.30], ['2026-06-06', 36.30],
    ['2026-06-07', 36.55], ['2026-06-08', 36.60],
  ]);
  assert.equal(detectTemperatureShift(logs, '2026-06-01'), null);
});

test('detectTemperatureShift: kein Anstieg (flache Reihe) → null', () => {
  const logs = tempLogs(Array.from({ length: 9 }, (_, i) => [`2026-06-${String(i + 1).padStart(2, '0')}`, 36.30]));
  assert.equal(detectTemperatureShift(logs, '2026-06-01'), null);
});

// Ein einzelner Ausreisser-Tag unter der Schwelle laesst BEIDE benachbarten
// Kandidaten-Fenster scheitern - bewusst keine Ausnahme-Regel (siehe
// Modulkommentar bei detectTemperatureShift).
test('detectTemperatureShift: ein Ausreisser-Tag verhindert die Erkennung (keine Rauschtoleranz)', () => {
  const logs = tempLogs([
    ['2026-06-01', 36.30], ['2026-06-02', 36.30], ['2026-06-03', 36.30],
    ['2026-06-04', 36.30], ['2026-06-05', 36.30], ['2026-06-06', 36.30],
    ['2026-06-07', 36.55], ['2026-06-08', 36.15], ['2026-06-09', 36.60], ['2026-06-10', 36.65],
  ]);
  assert.equal(detectTemperatureShift(logs, '2026-06-01'), null);
});

test('detectTemperatureShift: rechnet Fahrenheit korrekt in Celsius um, auch gemischt mit Celsius-Werten', () => {
  // 97.5°F ≈ 36.39°C (Basislinie), 98.0°F ≈ 36.67°C (Anstieg, Δ ≈ 0.28°C ≥ 0,2).
  const allFahrenheit = tempLogs([
    ['2026-06-01', 97.5, 'f'], ['2026-06-02', 97.5, 'f'], ['2026-06-03', 97.5, 'f'],
    ['2026-06-04', 97.5, 'f'], ['2026-06-05', 97.5, 'f'], ['2026-06-06', 97.5, 'f'],
    ['2026-06-07', 98.0, 'f'], ['2026-06-08', 98.0, 'f'], ['2026-06-09', 98.0, 'f'],
  ]);
  assert.equal(detectTemperatureShift(allFahrenheit, '2026-06-01'), '2026-06-07');

  // Basislinie in Celsius, Anstieg in Fahrenheit (97.9°F ≈ 36.61°C, Δ ≈ 0.31°C).
  const mixedUnits = tempLogs([
    ['2026-06-01', 36.30], ['2026-06-02', 36.30], ['2026-06-03', 36.30],
    ['2026-06-04', 36.30], ['2026-06-05', 36.30], ['2026-06-06', 36.30],
    ['2026-06-07', 97.9, 'f'], ['2026-06-08', 97.9, 'f'], ['2026-06-09', 97.9, 'f'],
  ]);
  assert.equal(detectTemperatureShift(mixedUnits, '2026-06-01'), '2026-06-07');
});

test('detectTemperatureShift: Messwerte vor cycleStart zählen nicht zur Basislinie', () => {
  const logs = tempLogs([
    ['2026-05-20', 40.00], // extremer Wert vor Zyklusbeginn - darf die Basislinie nicht verzerren
    ['2026-06-01', 36.30], ['2026-06-02', 36.30], ['2026-06-03', 36.30],
    ['2026-06-04', 36.30], ['2026-06-05', 36.30], ['2026-06-06', 36.30],
    ['2026-06-07', 36.55], ['2026-06-08', 36.60], ['2026-06-09', 36.58],
  ]);
  assert.equal(detectTemperatureShift(logs, '2026-06-01'), '2026-06-07');
});

test('detectTemperatureShift: Tage ohne basal_temp werden übersprungen, kein Absturz', () => {
  const logs = [
    ...tempLogs([['2026-05-30', 36.30], ['2026-05-31', 36.30], ['2026-06-01', 36.30], ['2026-06-02', 36.30]]),
    { log_date: '2026-06-03', basal_temp: null, basal_temp_unit: null },
    { log_date: '2026-06-04', flow: 'light' }, // basal_temp fehlt ganz
    ...tempLogs([['2026-06-05', 36.30], ['2026-06-06', 36.30],
      ['2026-06-07', 36.55], ['2026-06-08', 36.60], ['2026-06-09', 36.58]]),
  ];
  // 6 gültige Basislinien-Werte (05-30, 05-31, 06-01, 06-02, 06-05, 06-06),
  // die beiden Lücken (null, fehlendes Feld) übersprungen, dann der Anstieg.
  assert.equal(detectTemperatureShift(logs, '2026-05-30'), '2026-06-07');
});

test('detectTemperatureShift: leere/fehlende Eingabe → null, kein Absturz', () => {
  assert.equal(detectTemperatureShift([], '2026-06-01'), null);
  assert.equal(detectTemperatureShift(null, '2026-06-01'), null);
  assert.equal(detectTemperatureShift(undefined, '2026-06-01'), null);
});

test('predictCycle: bestätigter Temperaturanstieg ersetzt das kalendarische Eisprungdatum', () => {
  const hist = periods(['2026-04-06', '2026-05-04', '2026-06-01'], 5); // Ø-Zyklus 28, Lutealphase 14 → kalendarisch 06-15
  const logs = tempLogs([
    ['2026-06-01', 36.30], ['2026-06-02', 36.30], ['2026-06-03', 36.30],
    ['2026-06-04', 36.30], ['2026-06-05', 36.30], ['2026-06-06', 36.30],
    ['2026-06-07', 36.55], ['2026-06-08', 36.60], ['2026-06-09', 36.58],
  ]);
  const withoutTemps = predictCycle(hist, {}, '2026-06-10');
  assert.equal(withoutTemps.ovulationDate, '2026-06-15');
  assert.equal(withoutTemps.ovulationConfirmed, false);

  const withTemps = predictCycle(hist, {}, '2026-06-10', logs);
  assert.equal(withTemps.ovulationDate, '2026-06-07');
  assert.equal(withTemps.ovulationConfirmed, true);
  // Fruchtbares Fenster folgt dem BESTÄTIGTEN Datum, nicht mehr dem kalendarischen.
  assert.equal(withTemps.fertileEnd, '2026-06-07');
});

test('predictCycle: track_fertility=0 ruft erst gar keine Temperatur-Erkennung auf', () => {
  const hist = periods(['2026-04-06', '2026-05-04', '2026-06-01'], 5);
  const logs = tempLogs([
    ['2026-06-01', 36.30], ['2026-06-02', 36.30], ['2026-06-03', 36.30],
    ['2026-06-04', 36.30], ['2026-06-05', 36.30], ['2026-06-06', 36.30],
    ['2026-06-07', 36.55], ['2026-06-08', 36.60], ['2026-06-09', 36.58],
  ]);
  const p = predictCycle(hist, { track_fertility: 0 }, '2026-06-10', logs);
  assert.equal(p.ovulationDate, null);
  assert.equal(p.ovulationConfirmed, false);
});

test('cycleRing: bestätigter Eisprung positioniert den Marker am tatsächlichen Zyklustag, nicht am kalendarischen', () => {
  const hist = periods(['2026-04-06', '2026-05-04', '2026-06-01'], 5);
  const logs = tempLogs([
    ['2026-06-01', 36.30], ['2026-06-02', 36.30], ['2026-06-03', 36.30],
    ['2026-06-04', 36.30], ['2026-06-05', 36.30], ['2026-06-06', 36.30],
    ['2026-06-07', 36.55], ['2026-06-08', 36.60], ['2026-06-09', 36.58],
  ]);
  const prediction = predictCycle(hist, {}, '2026-06-10', logs);
  const ring = cycleRing(prediction);
  assert.equal(ring.ovulationConfirmed, true);
  // Zyklustag 7 (06-07 ist der 7. Tag ab 06-01) von 28 Tagen Gesamtlaenge.
  assert.equal(ring.ovulationFrac, (7 - 0.5) / 28);
});

// --------------------------------------------------------
// Trend-Aggregationen (Phase 4)
// --------------------------------------------------------

test('cycleLengthTrend: eine Lücke je Folgeperiode, mit deren Datum, über die GESAMTE Historie', () => {
  const hist = periods(['2026-01-01', '2026-01-29', '2026-03-05', '2026-04-02'], 5); // 28/35/28
  assert.deepEqual(cycleLengthTrend(hist), [
    { date: '2026-01-29', days: 28 },
    { date: '2026-03-05', days: 35 },
    { date: '2026-04-02', days: 28 },
  ]);
});

test('cycleLengthTrend: unter 2 Perioden gibt es keine Lücke', () => {
  assert.deepEqual(cycleLengthTrend([]), []);
  assert.deepEqual(cycleLengthTrend(periods(['2026-01-01'])), []);
});

// --------------------------------------------------------
// isTypicalCycleLength (Phase 4d)
// --------------------------------------------------------

test('isTypicalCycleLength: Grenzfälle bei 24 und 38 Tagen (jeweils inklusive)', () => {
  assert.equal(TYPICAL_CYCLE_RANGE.min, 24);
  assert.equal(TYPICAL_CYCLE_RANGE.max, 38);
  assert.equal(isTypicalCycleLength(23), false);
  assert.equal(isTypicalCycleLength(24), true);
  assert.equal(isTypicalCycleLength(38), true);
  assert.equal(isTypicalCycleLength(39), false);
});

test('isTypicalCycleLength: nicht-endliche Werte sind nie typisch', () => {
  assert.equal(isTypicalCycleLength(NaN), false);
  assert.equal(isTypicalCycleLength(undefined), false);
  assert.equal(isTypicalCycleLength(null), false);
});

test('bbtSeries: alle Messungen chronologisch, unabhängig vom Zyklus (anders als detectTemperatureShift)', () => {
  const logs = tempLogs([['2026-06-02', 36.40], ['2026-06-01', 36.30], ['2026-05-15', 37.00, 'f']]);
  // 37.00°F ≈ 2.78°C
  assert.deepEqual(bbtSeries(logs), [
    { date: '2026-05-15', celsius: (37.00 - 32) * 5 / 9 },
    { date: '2026-06-01', celsius: 36.30 },
    { date: '2026-06-02', celsius: 36.40 },
  ]);
});

test('bbtSeries: leer ohne Messungen, überspringt Logs ohne basal_temp', () => {
  assert.deepEqual(bbtSeries([]), []);
  assert.deepEqual(bbtSeries([{ log_date: '2026-06-01', flow: 'light' }]), []);
});

test('symptomFrequencyByPhase: klassifiziert Menstruation/Luteal/Sonstige je nach TATSÄCHLICHEM Zyklus, sortiert nach Gesamthäufigkeit', () => {
  // Zyklus 1: 2026-05-01..05-05 Periode, nächste Periode 2026-05-29 → Luteal
  // (Lutealphase 14, Standard) ab 2026-05-15.
  const hist = periods(['2026-05-01', '2026-05-29'], 5);
  const logs = [
    { log_date: '2026-05-02', symptoms: [{ key: 'cramps', intensity: 2 }] }, // Menstruation
    { log_date: '2026-05-20', symptoms: [{ key: 'headache' }] }, // Luteal
    { log_date: '2026-05-10', symptoms: [{ key: 'cramps' }, { key: 'fatigue' }] }, // Sonstige (follikulär)
    { log_date: '2026-04-15', symptoms: [{ key: 'nausea' }] }, // vor der ersten Periode -> kein bekannter Zyklus, übersprungen
  ];
  const freq = symptomFrequencyByPhase(logs, hist, {});
  assert.deepEqual(freq, [
    { key: 'cramps', menstruation: 1, luteal: 0, other: 1, total: 2, avgIntensity: 2 },
    { key: 'headache', menstruation: 0, luteal: 1, other: 0, total: 1, avgIntensity: null },
    { key: 'fatigue', menstruation: 0, luteal: 0, other: 1, total: 1, avgIntensity: null },
  ]);
});

test('symptomFrequencyByPhase: der letzte (offene) Zyklus fällt auf die Ø-Zykluslänge zurück', () => {
  // Nur EINE Periode - keine "nächste", also nextStart = start + avgCycle (Default 28,
  // da keine Historie für einen abgeleiteten Wert reicht).
  const hist = periods(['2026-06-01'], 5);
  const logs = [{ log_date: '2026-06-20', symptoms: [{ key: 'fatigue' }] }]; // Luteal: ab 06-01+28-14=06-15
  assert.deepEqual(symptomFrequencyByPhase(logs, hist, {}), [
    { key: 'fatigue', menstruation: 0, luteal: 1, other: 0, total: 1, avgIntensity: null },
  ]);
});

test('symptomFrequencyByPhase: ohne jede Periode gibt es keine Klassifikation', () => {
  assert.deepEqual(symptomFrequencyByPhase([{ log_date: '2026-06-01', symptoms: [{ key: 'cramps' }] }], [], {}), []);
});

test('symptomFrequencyByPhase: avgIntensity mittelt nur gradierte Vorkommen, ignoriert ungradierte', () => {
  const hist = periods(['2026-05-01', '2026-05-29'], 5);
  const logs = [
    { log_date: '2026-05-02', symptoms: [{ key: 'cramps', intensity: 1 }] },
    { log_date: '2026-05-10', symptoms: [{ key: 'cramps' }] }, // ungradiert - zählt nicht ins Mittel
    { log_date: '2026-05-20', symptoms: [{ key: 'cramps', intensity: 3 }] },
  ];
  const freq = symptomFrequencyByPhase(logs, hist, {});
  assert.equal(freq[0].key, 'cramps');
  assert.equal(freq[0].total, 3);
  assert.equal(freq[0].avgIntensity, 2); // Mittel aus [1, 3], die ungradierte Auswahl bleibt aussen vor.
});

test('symptomFrequencyByPhase: avgIntensity ist null, wenn KEINE Auswahl gradiert wurde', () => {
  const hist = periods(['2026-05-01'], 5);
  const logs = [{ log_date: '2026-05-02', symptoms: [{ key: 'bloating' }] }];
  const freq = symptomFrequencyByPhase(logs, hist, {});
  assert.equal(freq[0].avgIntensity, null);
});

// --------------------------------------------------------
// symptomIntensityTrend (Phase 4b)
// --------------------------------------------------------

test('symptomIntensityTrend: nur gradierte Vorkommen DIESES Symptoms, chronologisch', () => {
  const logs = [
    { log_date: '2026-05-10', symptoms: [{ key: 'cramps', intensity: 3 }] },
    { log_date: '2026-05-02', symptoms: [{ key: 'cramps', intensity: 1 }] },
    { log_date: '2026-05-05', symptoms: [{ key: 'cramps' }] },              // ungradiert -> ausgeschlossen
    { log_date: '2026-05-06', symptoms: [{ key: 'headache', intensity: 2 }] }, // anderes Symptom -> ausgeschlossen
  ];
  assert.deepEqual(symptomIntensityTrend(logs, 'cramps'), [
    { date: '2026-05-02', intensity: 1 },
    { date: '2026-05-10', intensity: 3 },
  ]);
});

test('symptomIntensityTrend: leer ohne Logs oder ohne Treffer für das Symptom', () => {
  assert.deepEqual(symptomIntensityTrend([], 'cramps'), []);
  assert.deepEqual(symptomIntensityTrend([{ log_date: '2026-05-01', symptoms: [{ key: 'headache', intensity: 2 }] }], 'cramps'), []);
});

// --------------------------------------------------------
// symptomCyclePattern (Phase 4c)
// --------------------------------------------------------

test('symptomCyclePattern: Zyklustag-Nummerierung, juengster Zyklus zuerst, mostCommonPhase', () => {
  const hist = periods(['2026-05-01', '2026-05-29', '2026-06-26'], 5);
  const logs = [
    { log_date: '2026-05-02', symptoms: [{ key: 'cramps' }] }, // Zyklus 1, Tag 2, Menstruation
    { log_date: '2026-05-31', symptoms: [{ key: 'cramps' }] }, // Zyklus 2, Tag 3, Menstruation
  ];
  const pattern = symptomCyclePattern(logs, hist, {}, 'cramps');
  assert.equal(pattern.totalCount, 3);
  assert.equal(pattern.occurredCount, 2);
  assert.equal(pattern.mostCommonPhase, PHASE.MENSTRUATION);
  // Juengster Zyklus (2026-06-26, keine Periode danach geloggt) zuerst.
  assert.deepEqual(pattern.cycles.map((c) => c.cycleStart), ['2026-06-26', '2026-05-29', '2026-05-01']);
  assert.deepEqual(pattern.cycles[0].occurredOnDays, []);
  assert.deepEqual(pattern.cycles[1].occurredOnDays, [3]);
  assert.deepEqual(pattern.cycles[2].occurredOnDays, [2]);
});

test('symptomCyclePattern: mehrere Vorkommen im selben Zyklus zaehlen den Zyklus trotzdem nur einmal', () => {
  const hist = periods(['2026-05-01', '2026-05-29'], 5);
  const logs = [
    { log_date: '2026-05-04', symptoms: [{ key: 'cramps' }] },
    { log_date: '2026-05-02', symptoms: [{ key: 'cramps' }] },
  ];
  const pattern = symptomCyclePattern(logs, hist, {}, 'cramps');
  assert.equal(pattern.occurredCount, 1);
  assert.equal(pattern.totalCount, 2);
  assert.deepEqual(pattern.cycles[1].occurredOnDays, [2, 4]); // sortiert, nicht Log-Reihenfolge
});

test('symptomCyclePattern: Gleichstand zwischen Phasen loest sich per fester Prioritaet Menstruation > Luteal > Sonstige', () => {
  const hist = periods(['2026-05-01', '2026-05-29'], 5);
  const logs = [
    { log_date: '2026-05-02', symptoms: [{ key: 'cramps' }] }, // Menstruation
    { log_date: '2026-05-20', symptoms: [{ key: 'cramps' }] }, // Luteal (ab 2026-05-15)
  ];
  const pattern = symptomCyclePattern(logs, hist, {}, 'cramps');
  assert.equal(pattern.mostCommonPhase, PHASE.MENSTRUATION);
});

test('symptomCyclePattern: maxCycles deckelt die Anzahl zurueckgegebener Zyklen', () => {
  const hist = periods(['2026-03-01', '2026-03-29', '2026-04-26', '2026-05-24'], 5);
  const pattern = symptomCyclePattern([], hist, {}, 'cramps', 2);
  assert.equal(pattern.cycles.length, 2);
  assert.equal(pattern.totalCount, 2);
  assert.deepEqual(pattern.cycles.map((c) => c.cycleStart), ['2026-05-24', '2026-04-26']);
});

test('symptomCyclePattern: nie geloggtes Symptom - occurredCount 0, Zyklen bleiben konsistent geformt (kein undefined)', () => {
  const hist = periods(['2026-05-01', '2026-05-29'], 5);
  const pattern = symptomCyclePattern([{ log_date: '2026-05-02', symptoms: [{ key: 'headache' }] }], hist, {}, 'cramps');
  assert.equal(pattern.occurredCount, 0);
  assert.equal(pattern.mostCommonPhase, null);
  pattern.cycles.forEach((c) => assert.deepEqual(c.occurredOnDays, []));
});

test('symptomCyclePattern: phaseByDay klassifiziert jeden Zyklustag - Menstruation, Luteal, Sonstige', () => {
  // Zyklus 2026-05-01..05-05 Periode (Tag 1-5 Menstruation), naechste Periode
  // 2026-05-29 -> Luteal (14 Tage Standard) ab Tag 15 (2026-05-15).
  const hist = periods(['2026-05-01', '2026-05-29'], 5);
  const pattern = symptomCyclePattern([], hist, {}, 'cramps');
  const cyc = pattern.cycles.find((c) => c.cycleStart === '2026-05-01');
  assert.equal(cyc.cycleLength, 28);
  assert.equal(cyc.phaseByDay.length, 28);
  assert.deepEqual(cyc.phaseByDay.slice(0, 5), Array(5).fill(PHASE.MENSTRUATION));
  assert.equal(cyc.phaseByDay[5], 'other');  // Tag 6, follikulär
  assert.equal(cyc.phaseByDay[13], 'other'); // Tag 14, letzter Tag vor Luteal
  assert.equal(cyc.phaseByDay[14], PHASE.LUTEAL); // Tag 15
  assert.equal(cyc.phaseByDay[27], PHASE.LUTEAL); // Tag 28, letzter Tag des Zyklus
});

test('symptomCyclePattern: typicalDaysBeforePeriod - haeufigster Wert unter den lutealen Vorkommen, ab zwei Zyklen', () => {
  const hist = periods(['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26'], 5);
  const logs = [
    { log_date: '2026-01-26', symptoms: [{ key: 'bloating' }] }, // Zyklus 1, Tag 26, Luteal -> 3 Tage vorher
    { log_date: '2026-02-23', symptoms: [{ key: 'bloating' }] }, // Zyklus 2, Tag 26, Luteal -> 3 Tage vorher
  ];
  const pattern = symptomCyclePattern(logs, hist, {}, 'bloating');
  assert.equal(pattern.typicalDaysBeforePeriod, 3);
});

test('symptomCyclePattern: typicalDaysBeforePeriod bleibt null bei nur einem lutealen Treffer (kein Zufall als Muster)', () => {
  const hist = periods(['2026-01-01', '2026-01-29'], 5);
  const logs = [{ log_date: '2026-01-26', symptoms: [{ key: 'bloating' }] }]; // Tag 26, Luteal, nur 1x
  const pattern = symptomCyclePattern(logs, hist, {}, 'bloating');
  assert.equal(pattern.typicalDaysBeforePeriod, null);
});

test('symptomCyclePattern: typicalDaysBeforePeriod ignoriert Vorkommen ausserhalb der Lutealphase', () => {
  const hist = periods(['2026-01-01', '2026-01-29', '2026-02-26'], 5);
  const logs = [
    { log_date: '2026-01-02', symptoms: [{ key: 'cramps' }] }, // Tag 2, Menstruation
    { log_date: '2026-01-30', symptoms: [{ key: 'cramps' }] }, // Tag 2, Menstruation
  ];
  const pattern = symptomCyclePattern(logs, hist, {}, 'cramps');
  assert.equal(pattern.mostCommonPhase, PHASE.MENSTRUATION);
  assert.equal(pattern.typicalDaysBeforePeriod, null);
});

test('symptomCyclePattern: typicalDaysBeforePeriod - bei Gleichstand gewinnt der Wert aus dem juengeren Zyklus', () => {
  const hist = periods(['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26'], 5);
  const logs = [
    { log_date: '2026-01-26', symptoms: [{ key: 'x' }] }, // Zyklus 1 (aeltester), Tag 26 -> 3 Tage vorher
    { log_date: '2026-02-23', symptoms: [{ key: 'x' }] }, // Zyklus 2, Tag 26 -> 3 Tage vorher (2. Treffer fuer 3)
    { log_date: '2026-03-22', symptoms: [{ key: 'x' }] }, // Zyklus 3, Tag 25 -> 4 Tage vorher
    { log_date: '2026-04-19', symptoms: [{ key: 'x' }] }, // Zyklus 4 (juengster), Tag 25 -> 4 Tage vorher (2. Treffer fuer 4)
  ];
  const pattern = symptomCyclePattern(logs, hist, {}, 'x');
  assert.equal(pattern.typicalDaysBeforePeriod, 4); // beide Werte 2x, aber 4 stammt aus dem juengeren Zyklus
});

test('symptomCyclePattern: zwei Perioden mit identischem Startdatum teilen sich NICHT dieselbe occurredOnDays-Liste (Regression)', () => {
  // Entartete, aber vom Schema nicht ausgeschlossene Eingabe: zwei Perioden
  // mit demselben start_date wuerden bei einem String-Schluessel (cycleStart)
  // dieselbe Map-Zelle treffen und ihre Vorkommen teilen.
  const hist = [
    { id: 1, start_date: '2026-05-27', end_date: '2026-06-01' },
    { id: 2, start_date: '2026-08-13', end_date: '2026-08-18' },
    { id: 3, start_date: '2026-08-13', end_date: '2026-08-18' }, // identisches Startdatum wie id 2
  ];
  const logs = [{ log_date: '2026-08-30', symptoms: [{ key: 'headache' }] }]; // faellt in den Zyklus von id 3 (der letzte, echte Folgezyklus)
  const pattern = symptomCyclePattern(logs, hist, {}, 'headache');
  assert.equal(pattern.occurredCount, 1);
  const [mostRecent, degenerate] = pattern.cycles;
  assert.equal(mostRecent.cycleStart, '2026-08-13');
  assert.equal(degenerate.cycleStart, '2026-08-13');
  assert.deepEqual(mostRecent.occurredOnDays, [18]);
  assert.deepEqual(degenerate.occurredOnDays, []); // die entartete (0 Tage lange) Periode bleibt unberuehrt
});

test('symptomCyclePattern: ohne jede Periode gibt es nichts zu rekonstruieren', () => {
  assert.deepEqual(symptomCyclePattern([], [], {}, 'cramps'), { cycles: [], occurredCount: 0, totalCount: 0, mostCommonPhase: null, typicalDaysBeforePeriod: null });
});

test('symptomCyclePattern/symptomFrequencyByPhase: reconstructCycles()-Refactor liefert unveraendertes Ergebnis (Regression)', () => {
  const hist = periods(['2026-05-01', '2026-05-29'], 5);
  const logs = [{ log_date: '2026-05-02', symptoms: [{ key: 'cramps', intensity: 2 }] }];
  assert.deepEqual(symptomFrequencyByPhase(logs, hist, {}), [
    { key: 'cramps', menstruation: 1, luteal: 0, other: 0, total: 1, avgIntensity: 2 },
  ]);
});

// --------------------------------------------------------
// cycleReader: eine Rechnung fuer alle Auswertungen eines Zeichnens (#2361)
// --------------------------------------------------------

/** @typedef {(n: number) => number} Wuerfel */
/** @typedef {{ id: number, start_date: string, end_date: string | null }} Periode */
/** @typedef {{ log_date: string, symptoms: any, feelings?: string[], mood?: string }} SymptomLog */

/**
 * Wiederholbarer Zufall: jeder Lauf prueft denselben Bestand.
 * @param {number} seed
 * @returns {Wuerfel}
 */
function zufall(seed) {
  let x = seed;
  return (n) => { x = (x * 48271) % 2147483647; return x % n; };
}

/**
 * Perioden ab `start` mit den genannten Abstaenden; die letzte laeuft noch.
 * @param {string} start
 * @param {number[]} abstaende
 * @returns {Periode[]}
 */
function periodenMit(start, abstaende) {
  const starts = [start];
  for (const n of abstaende) starts.push(addLocalDays(starts[starts.length - 1], n));
  return starts.map((s, i) => ({ id: i + 1, start_date: s, end_date: i === starts.length - 1 ? null : addLocalDays(s, 3 + (i % 4)) }));
}

/**
 * Tages-Logs ueber `tage` Tage, `jeder` n-te, mit bis zu vier Symptomen.
 * @param {string} start
 * @param {number} tage
 * @param {number} jeder
 * @param {Wuerfel} wuerfel
 * @returns {SymptomLog[]}
 */
function symptomLogs(start, tage, jeder, wuerfel) {
  const out = [];
  for (let i = 0; i < tage; i += jeder) {
    const symptoms = Array.from({ length: wuerfel(5) }, () => ({ key: SYMPTOM_VALUES[wuerfel(SYMPTOM_VALUES.length)], intensity: wuerfel(4) }));
    const feelings = Array.from({ length: wuerfel(3) }, () => MOOD_VALUES[wuerfel(MOOD_VALUES.length)]);
    out.push({ log_date: addLocalDays(start, i), symptoms, feelings });
  }
  return out;
}

/**
 * Date.parse liest den 30. Februar als 2. Maerz: der Zyklus davor reicht dann
 * ueber den Start des naechsten hinaus, der 1. Maerz liegt in zweien. Welcher
 * gewinnt, sieht die Schmerzkachel nur am laufenden Zyklus, der staerkste
 * Schmerztag nur an einem abgeschlossenen - deshalb zwei Bestaende.
 * @param {Wuerfel} w
 * @param {string[]} danach
 * @returns {[Periode[], SymptomLog[]]}
 */
const ueberschneidend = (w, danach) => [
  ['2026-01-05', '2026-02-02', '2026-02-30', '2026-03-01', ...danach].map((start_date, i) => ({ id: i, start_date, end_date: null })),
  [...symptomLogs('2026-01-05', 110, 1, w), { log_date: '2026-03-01', symptoms: SYMPTOM_VALUES.map((key) => ({ key, intensity: 3 })), feelings: ['sad'] }],
];

/** @type {Record<string, (w: Wuerfel) => [Periode[], SymptomLog[]]>} */
const BESTAENDE = {
  leer: () => [[], []],
  'nur Logs, keine Periode': (w) => [[], symptomLogs('2026-01-01', 60, 1, w)],
  'ein Zyklus': (w) => [periodenMit('2026-05-01', []), symptomLogs('2026-05-01', 40, 1, w)],
  'unregelmaessige Zyklen': (w) => [periodenMit('2025-06-03', [21, 47, 28, 35, 24, 61, 30]), symptomLogs('2025-06-03', 280, 2, w)],
  'Logs vor dem ersten Zyklus': (w) => [periodenMit('2026-03-10', [28, 29, 27]), symptomLogs('2026-01-01', 160, 1, w)],
  'mehrere Symptome und zwei Logs am selben Tag': () => [periodenMit('2026-01-05', [28, 28, 28]), [
    ...[0, 28, 56].flatMap((n) => [25, 1].map((tag) => ({ log_date: addLocalDays('2026-01-05', n + tag), symptoms: SYMPTOM_VALUES.map((key) => ({ key })) }))),
    { log_date: '2026-01-30', symptoms: 'cramps,headache,cramps' },
  ]],
  'zwei Perioden mit demselben Start': (w) => [[...periodenMit('2026-01-05', [28, 28]), { id: 9, start_date: '2026-02-02', end_date: '2026-02-05' }], symptomLogs('2026-01-05', 80, 1, w)],
  'ungueltige Daten': (w) => [[...periodenMit('2026-01-05', [28, 28]), { id: 8, start_date: 'kaputt', end_date: null }, { id: 9, start_date: '2026-04-10', end_date: '2026-04-01' }],
    [...symptomLogs('2026-01-05', 80, 1, w), { log_date: /** @type {any} */ (null), symptoms: [{ key: 'cramps' }] }, { log_date: '2026-02-30', symptoms: [{ key: 'cramps' }] }, { log_date: '2026-01-07', symptoms: 7 }, /** @type {any} */ (null)]],
  'ueberschneidende Zyklen, der juengere laeuft noch': (w) => ueberschneidend(w, []),
  'ueberschneidende Zyklen': (w) => ueberschneidend(w, ['2026-03-29']),
  'drei Jahre taeglich': (w) => [periodenMit('2023-05-02', Array.from({ length: 38 }, () => 25 + w(8))), symptomLogs('2023-05-02', 1096, 1, w)],
};

for (const [name, bestand] of Object.entries(BESTAENDE)) {
  test(`cycleReader: gleiche Antwort wie die Einzelrechnung je Symptom - ${name}`, () => {
    const [hist, logs] = bestand(zufall(20261229));
    let treffer = 0;
    for (const settings of [{}, { luteal_length: 11, cycle_length_avg: 33, period_length_avg: 6 }]) {
      for (const maxCycles of [2, 6]) {
        const { pattern: lies } = cycleReader(logs, hist, settings, maxCycles);
        for (const key of [...SYMPTOM_VALUES, 'unbekannt']) {
          const soll = referenceSymptomPattern(logs, hist, settings, key, maxCycles);
          assert.deepEqual(lies(key), soll, key);
          assert.deepEqual(symptomCyclePattern(logs, hist, settings, key, maxCycles), soll, `${key} einzeln`);
          treffer += soll.occurredCount;
        }
      }
    }
    if (hist.length) assert.ok(treffer > 0, 'Reichweite: der Bestand hat Vorkommen');
  });
}

/** Die vier Auswertungen, die fuer jeden Log seinen Zyklus suchen: [Name, heutige Antwort, Referenz]. */
const AUSWERTUNGEN = /** @type {[string, (l: any, p: any, s: any, h: string, r?: any) => unknown, (l: any, p: any, s: any, h: string) => unknown][]} */ ([
  ['Symptome je Phase', (l, p, s, _h, r) => symptomFrequencyByPhase(l, p, s, r), referenceSymptomFrequency],
  ['Gefuehle je Phase', (l, p, s, _h, r) => feelingFrequencyByPhase(l, p, s, r), referenceFeelingFrequency],
  ['staerkster Schmerztag', (l, p, s, _h, r) => peakPainDay(l, p, s, r), referencePeakPainDay],
  ['Schmerzkachel', (l, p, s, h, r) => painSummary(l, p, s, h, r), referencePainSummary],
]);

for (const [name, bestand] of Object.entries(BESTAENDE)) {
  test(`cycleReader: Haeufigkeiten und Schmerzwerte wie bisher - ${name}`, () => {
    const [hist, logs] = bestand(zufall(20261229));
    const heute = '2026-04-20';
    for (const settings of [{}, { luteal_length: 11, cycle_length_avg: 33, period_length_avg: 6 }]) {
      const leser = cycleReader(logs, hist, settings);
      // Die Muster zuerst: sie sehen nur sechs Zyklen, die anderen weiter alle.
      leser.pattern('cramps');
      for (const [was, frage, referenz] of AUSWERTUNGEN) {
        const soll = referenz(logs, hist, settings, heute);
        assert.deepEqual(frage(logs, hist, settings, heute), soll, `${was} einzeln`);
        assert.deepEqual(frage(logs, hist, settings, heute, leser), soll, `${was} mit Leser`);
      }
    }
  });
}

test('cycleReader: Reichweite der Vergleiche - jede Auswertung antwortet, auch ueber sechs Zyklen hinaus und bei zwei Treffern', () => {
  const [hist, logs] = BESTAENDE['drei Jahre taeglich'](zufall(20261229));
  const juengste = hist.slice(-6);
  for (const [was, , referenz] of AUSWERTUNGEN) {
    const soll = referenz(logs, hist, {}, '2026-04-20');
    assert.ok(Array.isArray(soll) ? soll.length : soll, was);
    assert.notDeepEqual(soll, referenz(logs, juengste, {}, '2026-04-20'), `${was}: mehr als sechs Zyklen aendern die Antwort`);
  }
  const [doppelt, eintraege] = BESTAENDE['ueberschneidende Zyklen'](zufall(20261229));
  const zeile = cycleReader(eintraege, doppelt, {}).history().rows.find((r) => r.dateKey === '2026-03-01');
  assert.ok(zeile?.oldest && zeile.newest && zeile.oldest.index < zeile.newest.index, 'der 1. Maerz liegt in zwei Zyklen');
});

test('cycleReader: Vorhersage und PMS-Fenster antworten mit Leser wie ohne', () => {
  const [hist, logs] = BESTAENDE['drei Jahre taeglich'](zufall(7));
  const heute = addLocalDays(hist[hist.length - 1].start_date, 9);
  const leser = cycleReader(logs, hist, {});
  for (const key of SYMPTOM_VALUES) assert.deepEqual(predictSymptomLikelihood(logs, hist, {}, key, heute, leser), predictSymptomLikelihood(logs, hist, {}, key, heute), key);
  const fenster = pmsWindow(logs, hist, {}, heute);
  assert.ok(fenster, 'Reichweite: der Bestand hat ein Fenster');
  assert.deepEqual(pmsWindow(logs, hist, {}, heute, leser), fenster);
});

test('cycleReader: die gemeinsame Rechnung laeuft einmal, egal wie viel gefragt wird', () => {
  let gelesen = 0;
  const logs = [{ log_date: '2026-01-06', get symptoms() { gelesen += 1; return [{ key: 'cramps' }]; } }];
  const hist = periods(['2026-01-05', '2026-02-02', '2026-03-02']);
  const leser = cycleReader(logs, hist, {});
  assert.equal(gelesen, 0, 'ohne Frage keine Rechnung');
  for (const key of [...SYMPTOM_VALUES, ...SYMPTOM_VALUES]) leser.pattern(key);
  for (const [, frage] of AUSWERTUNGEN) frage(logs, hist, {}, '2026-03-10', leser);
  assert.equal(leser.pattern('cramps').occurredCount, 1);
  assert.equal(gelesen, 1);
});

// --------------------------------------------------------
// predictSymptomLikelihood (Phase 4e)
// --------------------------------------------------------

test('predictSymptomLikelihood: projiziert einen stabilen Zyklustag korrekt auf den aktuellen Zyklus, isLikelyToday', () => {
  const hist = periods(['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26'], 5); // 28/28/28
  const logs = [
    { log_date: '2026-01-02', symptoms: [{ key: 'cramps' }] }, // Tag 2
    { log_date: '2026-01-30', symptoms: [{ key: 'cramps' }] }, // Tag 2
    { log_date: '2026-02-27', symptoms: [{ key: 'cramps' }] }, // Tag 2
    { log_date: '2026-03-27', symptoms: [{ key: 'cramps' }] }, // Tag 2
  ];
  // C-2: Tag 2 wird zusaetzlich auf den naechsten projizierten Zyklus gemappt.
  // Naechster Start (Kalendermethode): letzter Start 2026-03-26 + Ø-Zyklus 28
  // (nur 3 Luecken, avgCycle bleibt beim Default 28) = 2026-04-23; Tag 2 davon
  // ist 2026-04-24.
  const onDay = predictSymptomLikelihood(logs, hist, {}, 'cramps', '2026-03-27');
  assert.deepEqual(onDay.likelyDates, ['2026-03-27', '2026-04-24']);
  assert.equal(onDay.todayCycleDay, 2);
  assert.equal(onDay.isLikelyToday, true);
  // "heute" (2026-03-27) selbst zaehlt nicht als "danach" - der naechste
  // wirklich zukuenftige Treffer ist der auf den Folgezyklus projizierte.
  assert.equal(onDay.nextLikelyDate, '2026-04-24');

  const offDay = predictSymptomLikelihood(logs, hist, {}, 'cramps', '2026-04-01');
  assert.equal(offDay.todayCycleDay, 7);
  assert.equal(offDay.isLikelyToday, false);
  // dieselbe Vorhersage, unabhaengig vom Blickpunkt "heute" - jetzt mit BEIDEN
  // Zyklen (vorher waere um diesen Zeitpunkt jeder Marker schon Vergangenheit).
  assert.deepEqual(offDay.likelyDates, ['2026-03-27', '2026-04-24']);
  assert.equal(offDay.nextLikelyDate, '2026-04-24');
});

test('predictSymptomLikelihood: unter MIN_HISTORY_GAPS betrachteten Zyklen keine Vorhersage, todayCycleDay bleibt berechnet', () => {
  const hist = periods(['2026-01-01', '2026-01-29'], 5); // nur 1 Zyklus betrachtbar
  const logs = [{ log_date: '2026-01-02', symptoms: [{ key: 'cramps' }] }];
  const result = predictSymptomLikelihood(logs, hist, {}, 'cramps', '2026-01-30');
  assert.deepEqual(result.likelyDates, []);
  assert.equal(result.isLikelyToday, false);
  assert.equal(result.todayCycleDay, 2); // 2026-01-30 ist Tag 2 des (einzigen echten) Zyklus seit 2026-01-29
});

test('predictSymptomLikelihood: ohne stabilen Zyklustag keine falsche "wahrscheinlich"-Aussage', () => {
  const hist = periods(['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26'], 5);
  // Jeweils ein anderer Zyklustag je Zyklus - kein Tag erreicht die 50%-Schwelle.
  const logs = [
    { log_date: '2026-01-03', symptoms: [{ key: 'cramps' }] },  // Tag 3
    { log_date: '2026-02-01', symptoms: [{ key: 'cramps' }] },  // Tag 4 (relativ zu 01-29)
    { log_date: '2026-03-02', symptoms: [{ key: 'cramps' }] },  // Tag 5 (relativ zu 02-26)
    { log_date: '2026-04-01', symptoms: [{ key: 'cramps' }] },  // Tag 7 (relativ zu 03-26)
  ];
  const result = predictSymptomLikelihood(logs, hist, {}, 'cramps', '2026-03-27');
  assert.deepEqual(result.likelyDates, []);
  assert.equal(result.isLikelyToday, false);
});

test('predictSymptomLikelihood: ein einzelner eligibler Zyklus ist kein Muster, auch bei 100% Treffer an diesem Tag', () => {
  // Zyklus 3 (02-26, 44 Tage lang) ist der einzige, der Tag 35 ueberhaupt erreicht -
  // der letzte, offene Zyklus faellt auf einen kuerzeren Ø-Wert (33 Tage) zurueck.
  const hist = periods(['2026-01-01', '2026-01-29', '2026-02-26', '2026-04-11'], 5);
  const logs = [{ log_date: '2026-04-01', symptoms: [{ key: 'cramps' }] }]; // Tag 35 des dritten Zyklus
  const result = predictSymptomLikelihood(logs, hist, {}, 'cramps', '2026-04-11');
  assert.deepEqual(result.likelyDates, []); // nur 1 eligibler Zyklus fuer Tag 35 (< MIN_ELIGIBLE_CYCLES_FOR_DAY)
});

test('predictSymptomLikelihood: ohne jede Periode gibt es nichts vorherzusagen', () => {
  assert.deepEqual(predictSymptomLikelihood([], [], {}, 'cramps', '2026-01-01'),
    { likelyDates: [], todayCycleDay: 0, isLikelyToday: false, nextLikelyDate: null });
});

// C-2: die alte Implementierung projizierte NUR auf den laufenden Zyklus -
// ein Symptom, das frueh im Zyklus auftritt, waere ab Zyklusmitte bereits
// vollstaendig in der Vergangenheit und liefert (vor dem Fix) KEIN einziges
// zukuenftiges Datum. Regressionstest fuer genau dieses Szenario.
test('predictSymptomLikelihood: Vorwaertsprojektion - ein frueher Zyklustag bleibt auch spaet im Zyklus als kommendes Datum sichtbar', () => {
  const hist = periods(['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26'], 5); // 28/28/28
  const logs = [
    { log_date: '2026-01-02', symptoms: [{ key: 'cramps' }] }, // Tag 2
    { log_date: '2026-01-30', symptoms: [{ key: 'cramps' }] }, // Tag 2
    { log_date: '2026-02-27', symptoms: [{ key: 'cramps' }] }, // Tag 2
    { log_date: '2026-03-27', symptoms: [{ key: 'cramps' }] }, // Tag 2
  ];
  // "Heute" liegt kurz vor dem Ende des laufenden Zyklus (Tag 26 von 28) -
  // Tag 2 des LAUFENDEN Zyklus (2026-03-27) liegt damit klar in der
  // Vergangenheit; nur die Projektion auf den naechsten Zyklus liefert ein
  // Datum in der Zukunft.
  const result = predictSymptomLikelihood(logs, hist, {}, 'cramps', '2026-04-20');
  assert.equal(result.todayCycleDay, 26);
  assert.ok(result.likelyDates.some((d) => daysBetween('2026-04-20', d) > 0),
    'ohne Vorwaertsprojektion gäbe es hier kein einziges zukünftiges Datum');
  assert.equal(result.nextLikelyDate, '2026-04-24'); // Tag 2 des Folgezyklus (Start 2026-04-23)
});

// --------------------------------------------------------
// projectFutureCycles (aus buildCycleCalendar() herausgezogen, Phase 5 -
// derselbe Horizont, den der neue ICS-Feed braucht)
// --------------------------------------------------------

test('projectFutureCycles: drei Folgezyklen ab dem letzten Periodenstart', () => {
  const hist = periods(['2026-01-01', '2026-01-29', '2026-02-26'], 5); // 28/28 -> avgCycle 28
  const projected = projectFutureCycles(hist, {});
  assert.equal(projected.length, 3);
  assert.equal(projected[0].start, '2026-03-26');
  assert.equal(projected[1].start, '2026-04-23');
  assert.equal(projected[2].start, '2026-05-21');
  assert.equal(projected[0].end, '2026-03-30'); // avgPeriod (Default 5) - 1 Tag
  // Eisprung = Start - Lutealphase (Default 14).
  assert.equal(projected[0].ovulation, '2026-03-12');
});

test('projectFutureCycles: leer ohne jede Periode', () => {
  assert.deepEqual(projectFutureCycles([], {}), []);
});

test('projectFutureCycles: leer im Schwangerschafts-Modus (keine Prognose ohne Basis)', () => {
  const hist = periods(['2026-01-01', '2026-01-29'], 5);
  const settings = { pregnancy_mode: 1, pregnancy_due_date: '2026-09-01' };
  assert.deepEqual(projectFutureCycles(hist, settings, '2026-03-01'), []);
});

// projectFutureCycles() ankerte bisher IMMER auf den
// allerletzten Periodenstart, auch wenn der in der Zukunft lag (eine bereits
// im Voraus geloggte Periode) - predictCycle() ankert dagegen seit jeher auf
// den jüngsten NICHT-zukünftigen Start. Mit zwei verschiedenen Ankern zeigte
// buildCycleCalendar() (dessen `projected.slice(1)` genau EIN reales Fenster
// verwerfen soll, weil predictCycle() dessen Nachfolger ersetzt) ein Fenster
// mit dem FALSCHEN Anker direkt neben der geloggten künftigen Periode. Mit
// derselben Anker-Regel (latestNonFutureStart(), health-cycle/) liefert
// projectFutureCycles()[0].start jetzt exakt denselben Wert wie
// predictCycle().nextStart.
test('projectFutureCycles/predictCycle: derselbe (nicht-zukünftige) Anker bei einer bereits geloggten künftigen Periode', () => {
  // 3 plausible 28-Tage-Lücken (erreicht MIN_HISTORY_GAPS) + eine bereits
  // geloggte künftige Periode (2026-05-01, nach "heute" 2026-04-01).
  const hist = periods(['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26', '2026-05-01'], 5);
  const today = '2026-04-01';

  const prediction = predictCycle(hist, {}, today, []);
  assert.equal(prediction.lastStart, '2026-03-26'); // NICHT der künftige Start 2026-05-01
  assert.equal(prediction.nextStart, '2026-04-23');

  const projected = projectFutureCycles(hist, {}, today);
  assert.equal(projected[0].start, prediction.nextStart, 'projectFutureCycles()[0] muss denselben Anker wie predictCycle() nutzen');

  // Kalenderfenster leiten sich vollstaendig vom (nicht-zukuenftigen) Anker ab:
  // die vorhergesagte Periode UND das fruchtbare Fenster des ersten
  // projizierten Zyklus sind sichtbar, exakt an den aus lastStart=2026-03-26
  // abgeleiteten Daten.
  const cal = buildCycleCalendar('2026-04-15', { periods: hist, logs: [], settings: {}, todayKey: today, weekStartsOn: 1 });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(at('2026-04-23').phase, PHASE.MENSTRUATION);
  assert.equal(at('2026-04-23').predicted, true);
  // Fruchtbares Fenster (Eisprung = 04-23 - 14 = 04-09, Fenster 04-04..04-09).
  assert.equal(at('2026-04-06').phase, PHASE.FERTILE);
  assert.equal(at('2026-04-09').phase, PHASE.OVULATION);

  // Die bereits geloggte künftige Periode selbst rendert weiterhin als
  // GELOGGTE (nicht vorhergesagte) Menstruation, über loggedPeriodPhase() -
  // unveraendert von diesem Fix.
  const calMay = buildCycleCalendar('2026-05-15', { periods: hist, logs: [], settings: {}, todayKey: today, weekStartsOn: 1 });
  const atMay = (k) => calMay.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(atMay('2026-05-01').phase, PHASE.MENSTRUATION);
  assert.equal(atMay('2026-05-01').predicted, false);
});

// --------------------------------------------------------
// buildCycleCalendar
// --------------------------------------------------------

test('buildCycleCalendar: 6×7-Raster mit korrektem Monat', () => {
  const cal = buildCycleCalendar('2026-06-15', { periods: periods(['2026-06-01'], 5), weekStartsOn: 1 });
  assert.equal(cal.month, '2026-06');
  assert.equal(cal.weeks.length, 6);
  cal.weeks.forEach((w) => assert.equal(w.length, 7));
  // 1. Juni 2026 ist ein Montag → erste Zelle bei weekStartsOn=1.
  assert.equal(cal.weeks[0][0].dateKey, '2026-06-01');
  assert.equal(cal.weeks[0][0].inMonth, true);
});

test('buildCycleCalendar: geloggte + vorhergesagte Periode, Eisprung, Flow, heute', () => {
  const cal = buildCycleCalendar('2026-06-15', {
    periods: periods(['2026-06-01'], 5),
    logs: [{ log_date: '2026-06-02', flow: 'heavy' }],
    todayKey: '2026-06-15',
    weekStartsOn: 1,
  });
  const flat = cal.weeks.flat();
  const at = (k) => flat.find((c) => c.dateKey === k);

  assert.equal(at('2026-06-01').phase, PHASE.MENSTRUATION);
  assert.equal(at('2026-06-01').predicted, false);
  assert.equal(at('2026-06-02').flow, 'heavy');
  assert.equal(at('2026-06-02').hasLog, true);
  assert.equal(at('2026-06-15').isToday, true);
  // Eisprung des Folgezyklus: nextStart 06-29 − 14 = 06-15.
  assert.equal(at('2026-06-15').phase, PHASE.OVULATION);
  assert.equal(at('2026-06-15').predicted, true);
  // Vorhergesagte Periode ab 06-29.
  assert.equal(at('2026-06-29').phase, PHASE.MENSTRUATION);
  assert.equal(at('2026-06-29').predicted, true);
  // Fruchtbares Fenster (06-10..06-15) enthält 06-11.
  assert.equal(at('2026-06-11').phase, PHASE.FERTILE);
});

// symptoms ist seit Phase 2 ein Array ({key, intensity}[]) statt eines
// Komma-Strings - ein LEERES Array ist in JS wahr, ein reines `!!log.symptoms`
// würde einen Tag ohne jeden Eintrag fälschlich als geloggt zählen.
test('buildCycleCalendar: hasLog zählt ein leeres symptoms-Array nicht als Log', () => {
  const cal = buildCycleCalendar('2026-06-15', {
    periods: periods(['2026-06-01'], 5),
    logs: [
      { log_date: '2026-06-05', symptoms: [] },
      { log_date: '2026-06-06', symptoms: [{ key: 'cramps', intensity: 2 }] },
    ],
    todayKey: '2026-06-15',
    weekStartsOn: 1,
  });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(at('2026-06-05').hasLog, false);
  assert.equal(at('2026-06-06').hasLog, true);
});

// R4-1: ein Tag, der nur Feelings, Zervixschleim, LH-Test oder BBT enthält
// (kein flow/symptoms/mood/note), muss trotzdem als geloggt gelten - sonst
// verschwindet der Kalenderpunkt für genau die Felder, die seit Phase 2 neu
// dazugekommen sind bzw. für einen bereits umgestellten Tag (mood wird beim
// erneuten Speichern gelöscht, ohne dass hasLog das noch bemerkt).
test('buildCycleCalendar: hasLog erkennt reine Feelings-Einträge ohne flow/symptoms/mood/note', () => {
  const cal = buildCycleCalendar('2026-06-15', {
    periods: periods(['2026-06-01'], 5),
    logs: [
      { log_date: '2026-06-07', feelings: ['good'] },
    ],
    todayKey: '2026-06-15',
    weekStartsOn: 1,
  });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(at('2026-06-07').hasLog, true);
});

test('buildCycleCalendar: hasLog erkennt einen reinen cervix_mucus-Eintrag', () => {
  const cal = buildCycleCalendar('2026-06-15', {
    periods: periods(['2026-06-01'], 5),
    logs: [
      { log_date: '2026-06-08', cervix_mucus: 'eggwhite' },
    ],
    todayKey: '2026-06-15',
    weekStartsOn: 1,
  });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(at('2026-06-08').hasLog, true);
});

// R5-1a: GET /cycle/logs liefert `feelings` auf JEDER Zeile als Array, auch
// wenn keine Gefühle gespeichert sind - ein leeres Array ist in JS wahr, ein
// reines `!!log.feelings` (statt `log.feelings?.length`) würde deshalb JEDEN
// Tag fälschlich als geloggt zählen.
test('buildCycleCalendar: hasLog zählt ein leeres feelings-Array (ohne sonstige Felder) nicht als Log', () => {
  const cal = buildCycleCalendar('2026-06-15', {
    periods: periods(['2026-06-01'], 5),
    logs: [
      { log_date: '2026-06-09', feelings: [] },
    ],
    todayKey: '2026-06-15',
    weekStartsOn: 1,
  });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(at('2026-06-09').hasLog, false);
});

// R5-1b: mood, lh_test, pregnancy_test und basal_temp isoliert - je ein Tag
// mit GENAU einem dieser Felder und sonst nichts, damit ein versehentliches
// Entfernen eines einzelnen Feldes aus der hasLog-Bedingung genau einen
// dieser Tests (und nur diesen) rot werden lässt.
test('buildCycleCalendar: hasLog erkennt einen reinen mood-Eintrag', () => {
  const cal = buildCycleCalendar('2026-06-15', {
    periods: periods(['2026-06-01'], 5),
    logs: [
      { log_date: '2026-06-10', mood: 'sad' },
    ],
    todayKey: '2026-06-15',
    weekStartsOn: 1,
  });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(at('2026-06-10').hasLog, true);
});

test('buildCycleCalendar: hasLog erkennt einen reinen lh_test-Eintrag', () => {
  const cal = buildCycleCalendar('2026-06-15', {
    periods: periods(['2026-06-01'], 5),
    logs: [
      { log_date: '2026-06-12', lh_test: 'positive' },
    ],
    todayKey: '2026-06-15',
    weekStartsOn: 1,
  });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(at('2026-06-12').hasLog, true);
});

test('buildCycleCalendar: hasLog erkennt einen reinen pregnancy_test-Eintrag', () => {
  const cal = buildCycleCalendar('2026-06-15', {
    periods: periods(['2026-06-01'], 5),
    logs: [
      { log_date: '2026-06-13', pregnancy_test: 'negative' },
    ],
    todayKey: '2026-06-15',
    weekStartsOn: 1,
  });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(at('2026-06-13').hasLog, true);
});

test('buildCycleCalendar: hasLog erkennt einen reinen basal_temp-Eintrag', () => {
  const cal = buildCycleCalendar('2026-06-15', {
    periods: periods(['2026-06-01'], 5),
    logs: [
      { log_date: '2026-06-14', basal_temp: 36.5 },
    ],
    todayKey: '2026-06-15',
    weekStartsOn: 1,
  });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(at('2026-06-14').hasLog, true);
});

// A-1: buildCycleCalendar() muss dieselbe BBT-Bestätigung wie predictCycle()
// zeigen - sonst widersprechen sich Hero/Ring und Kalender (live beobachtet:
// Hero "bestätigt 06-07", Kalender zeigte weiter das rein kalendarische
// Fenster 06-10..06-15). Historie: 3 Perioden (2 Lücken, unter
// MIN_HISTORY_GAPS) -> Ø-Zyklus bleibt Default 28, Luteal Default 14 ->
// kalendarisch wäre der Eisprung 2026-06-01 + 28 - 14 = 2026-06-15.
test('buildCycleCalendar: bestätigter Temperaturanstieg verschiebt Eisprung/fruchtbares Fenster des AKTUELLEN Zyklus', () => {
  const hist = periods(['2026-04-06', '2026-05-04', '2026-06-01'], 5);
  const logs = tempLogs([
    ['2026-06-01', 36.30], ['2026-06-02', 36.30], ['2026-06-03', 36.30],
    ['2026-06-04', 36.30], ['2026-06-05', 36.30], ['2026-06-06', 36.30],
    ['2026-06-07', 36.55], ['2026-06-08', 36.60], ['2026-06-09', 36.58],
  ]); // bestätigter Anstieg ab 2026-06-07 (siehe detectTemperatureShift()-Tests weiter oben)

  const cal = buildCycleCalendar('2026-06-15', { periods: hist, logs, todayKey: '2026-06-10', weekStartsOn: 1 });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);

  // Fruchtbares Fenster folgt jetzt 06-02..06-07 (bestätigt) statt 06-10..06-15
  // (kalendarisch) - die ersten Tage davon (06-02..06-05) liegen aber noch in
  // der geloggten Periode (2026-06-01..06-05) und bleiben deshalb Menstruation
  // (höhere Priorität als jede Vorhersage/Bestätigung).
  assert.equal(at('2026-06-05').phase, PHASE.MENSTRUATION);
  assert.equal(at('2026-06-06').phase, PHASE.FERTILE);
  assert.equal(at('2026-06-06').confirmed, true);
  assert.equal(at('2026-06-06').predicted, false);
  assert.equal(at('2026-06-07').phase, PHASE.OVULATION);
  assert.equal(at('2026-06-07').confirmed, true);
  assert.equal(at('2026-06-07').predicted, false);

  // Das rein kalendarische Datum (06-15) erscheint NICHT mehr - genau der
  // Widerspruch, den A-1 behebt.
  assert.equal(at('2026-06-15').phase, null);
  assert.equal(at('2026-06-15').confirmed, false);
  assert.equal(at('2026-06-15').predicted, false);
});

test('buildCycleCalendar: Folgezyklen (k>=2) bleiben unverändert reine Kalendermethode, unberührt von der BBT-Bestätigung', () => {
  const hist = periods(['2026-04-06', '2026-05-04', '2026-06-01'], 5);
  const logs = tempLogs([
    ['2026-06-01', 36.30], ['2026-06-02', 36.30], ['2026-06-03', 36.30],
    ['2026-06-04', 36.30], ['2026-06-05', 36.30], ['2026-06-06', 36.30],
    ['2026-06-07', 36.55], ['2026-06-08', 36.60], ['2026-06-09', 36.58],
  ]);
  // Zweiter Folgezyklus (k=2): Start 2026-06-01 + 2*28 = 2026-07-27, Eisprung
  // 2026-07-27 - 14 = 2026-07-13 - reine Kalendermethode.
  const cal = buildCycleCalendar('2026-07-15', { periods: hist, logs, todayKey: '2026-06-10', weekStartsOn: 1 });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(at('2026-07-13').phase, PHASE.OVULATION);
  assert.equal(at('2026-07-13').predicted, true);
  assert.equal(at('2026-07-13').confirmed, false);
});

test('buildCycleCalendar: ohne BBT-Bestätigung bleibt das aktuelle Fenster wie zuvor "predicted", nie "confirmed"', () => {
  const cal = buildCycleCalendar('2026-06-15', {
    periods: periods(['2026-06-01'], 5),
    todayKey: '2026-06-15',
    weekStartsOn: 1,
  });
  const at = (k) => cal.weeks.flat().find((c) => c.dateKey === k);
  assert.equal(at('2026-06-15').phase, PHASE.OVULATION);
  assert.equal(at('2026-06-15').predicted, true);
  assert.equal(at('2026-06-15').confirmed, false);
});

// Hormonelle Verhütung muss auch im Kalender konsistent mit dem Ring
// sein (siehe cycleRing()-Test) - sonst zeigt der Kalender ein Fenster, das
// Hero/Ring bereits als unterdrückt behandeln.
test('buildCycleCalendar: hormonelle Verhütung zeigt keine Eisprung-/Fruchtbarkeits-Zellen', () => {
  const cal = buildCycleCalendar('2026-06-15', {
    periods: periods(['2026-06-01'], 5),
    settings: { contraception: 'pill' },
    todayKey: '2026-06-15',
    weekStartsOn: 1,
  });
  const any = cal.weeks.flat().some((c) => c.phase === PHASE.FERTILE || c.phase === PHASE.OVULATION);
  assert.equal(any, false);
});

// --------------------------------------------------------
// cycleRing
// --------------------------------------------------------

test('cycleRing: Segmente als Brüche 0..1 + Marker', () => {
  const p = predictCycle(periods(['2026-06-01'], 5), {}, '2026-06-08'); // avgCycle 28, avgPeriod 5, luteal 14
  const ring = cycleRing(p);
  assert.equal(ring.total, 28);

  const mens = ring.segments.find((s) => s.phase === PHASE.MENSTRUATION);
  assert.equal(mens.start, 0);
  assert.ok(Math.abs(mens.end - 5 / 28) < 1e-9);

  // Eisprung an Zyklustag 14 (28 − 14).
  const ov = ring.segments.find((s) => s.phase === PHASE.OVULATION);
  assert.ok(Math.abs(ov.start - 13 / 28) < 1e-9);
  assert.ok(Math.abs(ring.ovulationFrac - 13.5 / 28) < 1e-9);

  // Aktueller Tag 8 → Marker bei (8-0.5)/28.
  assert.ok(Math.abs(ring.currentFrac - 7.5 / 28) < 1e-9);
});

test('cycleRing: ohne Fruchtbarkeit nur Menstruations-Segment', () => {
  const p = predictCycle(periods(['2026-06-01'], 5), { track_fertility: 0 }, '2026-06-08');
  const ring = cycleRing(p);
  assert.ok(ring.segments.every((s) => s.phase === PHASE.MENSTRUATION));
  assert.equal(ring.ovulationFrac, null);
});

test('cycleRing: null bei fehlender Vorhersage', () => {
  assert.equal(cycleRing(predictCycle([], {}, '2026-06-01')), null);
  assert.equal(cycleRing(null), null);
});

// --------------------------------------------------------
// Schwangerschafts-Modus (#450): Vorhersagen pausiert
// --------------------------------------------------------

test('pregnancyInfo: aus → active=false, keine Ableitungen', () => {
  const info = pregnancyInfo({ pregnancy_mode: 0, pregnancy_due_date: '2026-12-01' }, '2026-06-01');
  assert.equal(info.active, false);
});

test('pregnancyInfo: aktiv ohne Termin → active=true, hasDue=false', () => {
  const info = pregnancyInfo({ pregnancy_mode: 1, pregnancy_due_date: null }, '2026-06-01');
  assert.equal(info.active, true);
  assert.equal(info.hasDue, false);
  assert.equal(info.dueDate, null);
});

test('pregnancyInfo: SSW/Trimester/Countdown aus Termin (Naegele, 280 Tage)', () => {
  // ET 2026-12-01; „heute" 2026-06-01 → 183 Tage bis Termin, 97 Tage schwanger.
  const info = pregnancyInfo({ pregnancy_mode: 1, pregnancy_due_date: '2026-12-01' }, '2026-06-01');
  assert.equal(info.active, true);
  assert.equal(info.hasDue, true);
  assert.equal(info.daysUntilDue, 183);
  assert.equal(info.gestationalDays, 97);   // 280 − 183
  assert.equal(info.gestWeeks, 13);         // floor(97/7)
  assert.equal(info.gestDays, 6);           // 97 % 7
  assert.equal(info.trimester, 1);          // < 14 Wochen
  assert.equal(info.overdue, false);
  assert.ok(Math.abs(info.progress - 97 / 280) < 1e-9);
});

test('pregnancyInfo: Trimester-Grenzen (2. ab SSW 14, 3. ab SSW 28)', () => {
  const at = (weeks) => pregnancyInfo(
    { pregnancy_mode: 1, pregnancy_due_date: '2026-12-01' },
    // heute = ET − (280 − weeks*7) Tage
    new Date(Date.parse('2026-12-01T00:00:00Z') - (280 - weeks * 7) * 86400000).toISOString().slice(0, 10),
  );
  assert.equal(at(13).trimester, 1);
  assert.equal(at(14).trimester, 2);
  assert.equal(at(27).trimester, 2);
  assert.equal(at(28).trimester, 3);
});

test('pregnancyInfo: über Termin → overdue, gestationalDays gekappt bei 280', () => {
  const info = pregnancyInfo({ pregnancy_mode: 1, pregnancy_due_date: '2026-06-01' }, '2026-06-10');
  assert.equal(info.overdue, true);
  assert.equal(info.daysUntilDue, -9);
  assert.equal(info.gestationalDays, 280);  // geklemmt
  assert.equal(info.progress, 1);
});

test('predictCycle: Schwangerschaft pausiert Vorhersagen (isPregnant, keine Prognose)', () => {
  const hist = periods(['2026-05-01'], 5);
  const p = predictCycle(hist, { pregnancy_mode: 1, pregnancy_due_date: '2027-01-01' }, '2026-06-01');
  assert.equal(p.isPregnant, true);
  assert.equal(p.trackFertility, false);
  assert.equal(p.hasData, true);            // Historie bleibt erhalten
  assert.equal(p.nextStart, undefined);     // keine Vorhersage-Felder
  assert.equal(p.ovulationDate, undefined);
  assert.ok(p.pregnancy.active);
});

test('predictCycle: Schwangerschaft aktiv auch ohne Historie', () => {
  const p = predictCycle([], { pregnancy_mode: 1, pregnancy_due_date: '2027-01-01' }, '2026-06-01');
  assert.equal(p.isPregnant, true);
  assert.equal(p.hasData, false);
  assert.ok(p.pregnancy.active);
});

test('buildCycleCalendar: keine Projektion im Schwangerschafts-Modus', () => {
  const hist = periods(['2026-05-01'], 5);
  const settings = { pregnancy_mode: 1, pregnancy_due_date: '2027-01-01' };
  const cal = buildCycleCalendar('2026-07-15', { periods: hist, settings, todayKey: '2026-06-01' });
  // Juli liegt nach der geloggten Periode → ohne Projektion darf keine Zelle
  // eine (vorhergesagte) Phase tragen.
  const anyPredicted = cal.weeks.flat().some((c) => c.predicted);
  assert.equal(anyPredicted, false);
});

test('cycleRing: null im Schwangerschafts-Modus', () => {
  const p = predictCycle(periods(['2026-05-01'], 5), { pregnancy_mode: 1, pregnancy_due_date: '2027-01-01' }, '2026-06-01');
  assert.equal(cycleRing(p), null);
});

// Der Kalenderkopf steht in `grid-template-columns: repeat(7, 1fr)`
// (.cycle-cal__weekdays in styles/health.css): sieben feste Spalten, die nicht
// mitwachsen. Ein langer Tagesname laeuft dort in die Nachbarspalte, statt den
// Kopf breiter zu machen - auf schmalen Telefonen wird die Zeile unlesbar.
//
// Deshalb hier eine Obergrenze statt einer Sichtpruefung: Arabisch stand nach
// der Uebersetzungsrunde auf den vollen Namen (الثلاثاء, acht Zeichen), weil
// die Werte aus health.meds.weekday uebernommen wurden. Deren Schalter ist ein
// flex-wrap-Element mit Innenabstand und darf lang sein - derselbe Text an zwei
// Orten heisst eben nicht, dass beide Orte gleich viel Platz haben.
test('die Wochentage im Zyklus-Kalender passen in sieben feste Spalten', () => {
  const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
  const graphemes = (value) => [...segmenter.segment(value)].length;
  const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const LIMIT = 4;

  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 20, 'Locale-Dateien nicht gefunden');

  for (const file of files) {
    const locale = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    const weekday = locale.health?.cycle?.weekday;
    assert.ok(weekday, `${file}: health.cycle.weekday fehlt`);
    for (const day of DAYS) {
      const label = weekday[day];
      assert.ok(
        graphemes(label) <= LIMIT,
        `${file}: "${label}" (${day}) ist ${graphemes(label)} Zeichen lang, erlaubt sind ${LIMIT} - der Kalenderkopf hat feste Spalten`,
      );
    }
  }
});

// --------------------------------------------------------
// pmsWindow
// --------------------------------------------------------

// Historie: 4 Perioden, Lücken 28/28/28 (Ø-Zyklus 28) -> letzter Start
// 2026-03-26, nächster Start (Kalendermethode) 2026-03-26 + 28 = 2026-04-23.
const PMS_HIST = periods(['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26'], 5);

test('pmsWindow: Fenster aus mehreren Symptom-Mustern mit unterschiedlicher Vorlaufzeit', () => {
  const logs = [
    // bloating: Zyklus 1 (Start 01-01) Tag 26, Zyklus 2 (Start 01-29) Tag 26 ->
    // je 28-26+1 = 3 Tage vor der nächsten Periode.
    { log_date: '2026-01-26', symptoms: [{ key: 'bloating' }] },
    { log_date: '2026-02-23', symptoms: [{ key: 'bloating' }] },
    // headache: Zyklus 1 Tag 24, Zyklus 2 Tag 24 -> je 28-24+1 = 5 Tage vorher.
    { log_date: '2026-01-24', symptoms: [{ key: 'headache' }] },
    { log_date: '2026-02-21', symptoms: [{ key: 'headache' }] },
  ];
  const win = pmsWindow(logs, PMS_HIST, {}, '2026-04-01');
  // Spanne über BEIDE Muster: 5 Tage vorher (weitester Wert) bis 3 Tage vorher
  // (nächster Wert) -> 2026-04-23 - 5 = 2026-04-18 bis 2026-04-23 - 3 = 2026-04-20.
  // symptomKeys in SYMPTOM_TYPES-Reihenfolge (headache steht vor bloating).
  assert.deepEqual(win, { start: '2026-04-18', end: '2026-04-20', symptomKeys: ['headache', 'bloating'] });
});

test('pmsWindow: kein Symptom mit einem echten Muster -> null', () => {
  assert.equal(pmsWindow([], PMS_HIST, {}, '2026-04-01'), null);
  // Ein einzelner Treffer ist kein Muster (dieselbe Regel wie
  // symptomCyclePattern().typicalDaysBeforePeriod).
  const singleHit = [{ log_date: '2026-03-22', symptoms: [{ key: 'nausea' }] }];
  assert.equal(pmsWindow(singleHit, PMS_HIST, {}, '2026-04-01'), null);
});

test('pmsWindow: settings.show_pms === 0 unterdrückt das Fenster', () => {
  const logs = [
    { log_date: '2026-01-26', symptoms: [{ key: 'bloating' }] },
    { log_date: '2026-02-23', symptoms: [{ key: 'bloating' }] },
  ];
  assert.equal(pmsWindow(logs, PMS_HIST, { show_pms: 0 }, '2026-04-01'), null);
  // show_pms fehlend/1 blendet dagegen nicht aus.
  assert.notEqual(pmsWindow(logs, PMS_HIST, {}, '2026-04-01'), null);
  assert.notEqual(pmsWindow(logs, PMS_HIST, { show_pms: 1 }, '2026-04-01'), null);
});

test('pmsWindow: Schwangerschafts-Modus unterdrückt das Fenster', () => {
  const logs = [
    { log_date: '2026-01-26', symptoms: [{ key: 'bloating' }] },
    { log_date: '2026-02-23', symptoms: [{ key: 'bloating' }] },
  ];
  const settings = { pregnancy_mode: 1, pregnancy_due_date: '2026-12-01' };
  assert.equal(pmsWindow(logs, PMS_HIST, settings, '2026-04-01'), null);
});

test('pmsWindow: ohne jede Periode gibt es kein Fenster', () => {
  assert.equal(pmsWindow([], [], {}, '2026-04-01'), null);
});

test('pmsWindow: die dem nächsten Start nähere Grenze wird auf mindestens 2 Tage geklemmt', () => {
  // fatigue: Zyklus 1 (Start 01-01) Tag 28, Zyklus 2 (Start 01-29) Tag 28 ->
  // je 28-28+1 = 1 Tag vor der nächsten Periode (roh - wird auf 2 geklemmt).
  const logs = [
    { log_date: '2026-01-28', symptoms: [{ key: 'fatigue' }] },
    { log_date: '2026-02-25', symptoms: [{ key: 'fatigue' }] },
  ];
  const win = pmsWindow(logs, PMS_HIST, {}, '2026-04-01');
  assert.deepEqual(win, { start: '2026-04-21', end: '2026-04-21', symptomKeys: ['fatigue'] });
});

// --------------------------------------------------------
// periodFlowStats - EIN Durchlauf statt zweier fast
// identischer Schleifen (periodFlowSummary()/periodFlowLoad() bleiben als
// dünne Wrapper bestehen, s. u.)
// --------------------------------------------------------

test('periodFlowStats: liefert heaviest, load UND loggedDays in einem Durchlauf', () => {
  const period = { id: 1, start_date: '2026-01-01', end_date: '2026-01-05' };
  const logs = [
    { log_date: '2026-01-01', flow: 'spotting' },
    { log_date: '2026-01-02', flow: 'medium' },
    { log_date: '2026-01-03', flow: 'heavy' },
    { log_date: '2026-01-04', flow: 'light' },
  ];
  assert.deepEqual(periodFlowStats(period, logs), { heaviest: 'heavy', load: 1 + 3 + 4 + 2, loggedDays: 4 });
});

test('periodFlowStats: null ohne einen einzigen Flow-Log im Zeitraum', () => {
  const period = { id: 1, start_date: '2026-01-01', end_date: '2026-01-05' };
  assert.equal(periodFlowStats(period, []), null);
});

test('periodFlowSummary/periodFlowLoad: dünne Wrapper um periodFlowStats() - konsistent zueinander', () => {
  const period = { id: 1, start_date: '2026-01-01', end_date: '2026-01-05' };
  const logs = [
    { log_date: '2026-01-01', flow: 'heavy' },
    { log_date: '2026-01-02', flow: 'light' },
  ];
  const stats = periodFlowStats(period, logs);
  assert.deepEqual(periodFlowSummary(period, logs), { heaviest: stats.heaviest, loggedDays: stats.loggedDays });
  assert.deepEqual(periodFlowLoad(period, logs), { load: stats.load, loggedDays: stats.loggedDays });
});

// --------------------------------------------------------
// periodFlowSummary (v2, B-2) - Blutungsstärke-Zusammenfassung je Periode
// --------------------------------------------------------

test('periodFlowSummary: stärkster Flow-Wert + Anzahl geloggter Tage einer abgeschlossenen Periode', () => {
  const period = { id: 1, start_date: '2026-01-01', end_date: '2026-01-05' };
  const logs = [
    { log_date: '2026-01-01', flow: 'spotting' },
    { log_date: '2026-01-02', flow: 'medium' },
    { log_date: '2026-01-03', flow: 'heavy' },
    { log_date: '2026-01-04', flow: 'light' },
    // kein Log am 01-05.
  ];
  assert.deepEqual(periodFlowSummary(period, logs), { heaviest: 'heavy', loggedDays: 4 });
});

test('periodFlowSummary: kein Flow-Log im Zeitraum -> null', () => {
  const period = { id: 1, start_date: '2026-01-01', end_date: '2026-01-05' };
  assert.equal(periodFlowSummary(period, []), null);
  // Logs existieren, aber ohne flow-Wert (nur Symptome/Notiz) -> zählen nicht.
  const logsWithoutFlow = [{ log_date: '2026-01-02', symptoms: [{ key: 'cramps' }] }];
  assert.equal(periodFlowSummary(period, logsWithoutFlow), null);
});

test('periodFlowSummary: Logs außerhalb der Periodenspanne zählen nicht mit', () => {
  const period = { id: 1, start_date: '2026-01-01', end_date: '2026-01-05' };
  const logs = [
    { log_date: '2025-12-31', flow: 'heavy' }, // ein Tag zu früh
    { log_date: '2026-01-06', flow: 'heavy' }, // ein Tag zu spät
    { log_date: '2026-01-03', flow: 'light' }, // einzig gültiger Tag
  ];
  assert.deepEqual(periodFlowSummary(period, logs), { heaviest: 'light', loggedDays: 1 });
});

test('periodFlowSummary: offene (laufende) Periode nutzt avgPeriod für die Spanne, wie loggedPeriodPhase()', () => {
  const period = { id: 1, start_date: '2026-01-01' }; // kein end_date.
  // avgPeriod=3 -> Spanne 01-01..01-03; ein Log am 01-04 liegt außerhalb.
  const logs = [
    { log_date: '2026-01-02', flow: 'heavy' },
    { log_date: '2026-01-04', flow: 'heavy' },
  ];
  assert.deepEqual(periodFlowSummary(period, logs, 3), { heaviest: 'heavy', loggedDays: 1 });
  // Ohne avgPeriod-Argument greift der DEFAULT_PERIOD-Fallback (5 Tage) - der
  // 01-04-Log liegt dann innerhalb der Spanne.
  assert.deepEqual(periodFlowSummary(period, logs), { heaviest: 'heavy', loggedDays: 2 });
});

test('periodFlowSummary: ein unbekannter flow-Wert zählt den Tag mit, bestimmt aber keinen Rang', () => {
  const period = { id: 1, start_date: '2026-01-01', end_date: '2026-01-03' };
  const logs = [{ log_date: '2026-01-02', flow: 'not-a-real-level' }];
  assert.deepEqual(periodFlowSummary(period, logs), { heaviest: null, loggedDays: 1 });
});

// --------------------------------------------------------
// feelingFrequencyByPhase
// --------------------------------------------------------

test('feelingFrequencyByPhase: klassifiziert Menstruation/Luteal/Sonstige wie symptomFrequencyByPhase, aber über `feelings`', () => {
  const hist = periods(['2026-05-01', '2026-05-29'], 5);
  const logs = [
    { log_date: '2026-05-02', feelings: ['irritable'] }, // Menstruation
    { log_date: '2026-05-20', feelings: ['sad'] }, // Luteal
    { log_date: '2026-05-10', feelings: ['sad', 'anxious'] }, // Sonstige (follikulär)
  ];
  const freq = feelingFrequencyByPhase(logs, hist, {});
  assert.deepEqual(freq, [
    { key: 'sad', menstruation: 0, luteal: 1, other: 1, total: 2, avgIntensity: null },
    { key: 'irritable', menstruation: 1, luteal: 0, other: 0, total: 1, avgIntensity: null },
    { key: 'anxious', menstruation: 0, luteal: 0, other: 1, total: 1, avgIntensity: null },
  ]);
});

// Ein bewusst GELEERTES `feelings: []` ist "keine Gefühle
// mehr" und darf NICHT auf das eingefrorene `mood` zurückfallen - nur wenn
// `feelings` als Schlüssel ganz fehlt (kein Array ist), greift der Fallback.
// Vorher machte `.length` das leere Array ununterscheidbar von "fehlt".
test('feelingFrequencyByPhase: fällt auf das alte Einzelfeld `mood` NUR zurück, wenn `feelings` fehlt (nicht wenn es leer ist)', () => {
  const hist = periods(['2026-05-01'], 5);
  const logs = [
    { log_date: '2026-05-02', mood: 'sad' }, // kein feelings-Schlüssel -> Fallback auf mood
    { log_date: '2026-05-03', feelings: [], mood: 'irritable' }, // explizit geleert -> KEIN Fallback
    { log_date: '2026-05-04', feelings: ['great'], mood: 'sad' }, // feelings hat Vorrang vor mood
  ];
  const byKey = Object.fromEntries(feelingFrequencyByPhase(logs, hist, {}).map((f) => [f.key, f.total]));
  assert.deepEqual(byKey, { sad: 1, great: 1 }); // 'irritable' erscheint NICHT - 05-03 hat keine Gefühle
});

test('normalizeFeelingEntries: leeres `feelings`-Array ist geleert (kein Fallback); fehlendes `feelings` fällt auf `mood` zurück', () => {
  assert.deepEqual(normalizeFeelingEntries({ feelings: [], mood: 'sad' }), []);
  assert.deepEqual(normalizeFeelingEntries({ mood: 'sad' }), [{ key: 'sad', intensity: null }]);
  // Sanity: ein normales, nicht-leeres feelings-Array bleibt unverändert Vorrang.
  assert.deepEqual(normalizeFeelingEntries({ feelings: ['good'], mood: 'sad' }), [{ key: 'good', intensity: null }]);
});

test('feelingFrequencyByPhase: unbekannte Gefühlswerte werden verworfen', () => {
  const hist = periods(['2026-05-01'], 5);
  const logs = [{ log_date: '2026-05-02', feelings: ['not-a-real-feeling', 'good'] }];
  assert.deepEqual(feelingFrequencyByPhase(logs, hist, {}), [
    { key: 'good', menstruation: 1, luteal: 0, other: 0, total: 1, avgIntensity: null },
  ]);
});

test('feelingFrequencyByPhase: ohne jede Periode gibt es keine Klassifikation', () => {
  assert.deepEqual(feelingFrequencyByPhase([{ log_date: '2026-06-01', feelings: ['good'] }], [], {}), []);
});

// --------------------------------------------------------
// periodFlowLoad (v2, B-3)
// --------------------------------------------------------

test('periodFlowLoad: Summe der Flow-Ränge + Anzahl geloggter Tage einer abgeschlossenen Periode', () => {
  const period = { id: 1, start_date: '2026-01-01', end_date: '2026-01-05' };
  const logs = [
    { log_date: '2026-01-01', flow: 'spotting' }, // rank 1
    { log_date: '2026-01-02', flow: 'medium' },   // rank 3
    { log_date: '2026-01-03', flow: 'heavy' },    // rank 4
    { log_date: '2026-01-04', flow: 'light' },    // rank 2
  ];
  assert.deepEqual(periodFlowLoad(period, logs), { load: 10, loggedDays: 4 });
});

test('periodFlowLoad: kein Flow-Log im Zeitraum -> null', () => {
  const period = { id: 1, start_date: '2026-01-01', end_date: '2026-01-05' };
  assert.equal(periodFlowLoad(period, []), null);
});

test('periodFlowLoad: ein unbekannter flow-Wert zählt den Tag mit, trägt aber 0 zur Last bei', () => {
  const period = { id: 1, start_date: '2026-01-01', end_date: '2026-01-03' };
  const logs = [
    { log_date: '2026-01-01', flow: 'not-a-real-level' },
    { log_date: '2026-01-02', flow: 'heavy' },
  ];
  assert.deepEqual(periodFlowLoad(period, logs), { load: 4, loggedDays: 2 });
});

test('periodFlowLoad: offene (laufende) Periode nutzt avgPeriod für die Spanne, wie periodFlowSummary()', () => {
  const period = { id: 1, start_date: '2026-01-01' }; // kein end_date.
  const logs = [
    { log_date: '2026-01-02', flow: 'heavy' },
    { log_date: '2026-01-04', flow: 'heavy' },
  ];
  assert.deepEqual(periodFlowLoad(period, logs, 3), { load: 4, loggedDays: 1 });
  assert.deepEqual(periodFlowLoad(period, logs), { load: 8, loggedDays: 2 });
});

// --------------------------------------------------------
// heavyBleedingSignal (v2, B-4)
// --------------------------------------------------------

test('heavyBleedingSignal: mindestens 3 von 5 abgeschlossenen Episoden "heavy" -> \'heavy\'', () => {
  const hist = periods(['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01'], 5);
  const logs = [
    { log_date: '2026-01-02', flow: 'heavy' },
    { log_date: '2026-02-02', flow: 'heavy' },
    { log_date: '2026-03-02', flow: 'heavy' },
    { log_date: '2026-04-02', flow: 'light' },
    { log_date: '2026-05-02', flow: 'light' },
  ];
  assert.equal(heavyBleedingSignal(hist, logs), 'heavy');
});

test('heavyBleedingSignal: eine abgeschlossene Episode über 7 Tage -> \'long\'', () => {
  const hist = [{ id: 1, start_date: '2026-01-01', end_date: '2026-01-09' }]; // 9 Tage
  assert.equal(heavyBleedingSignal(hist, []), 'long');
});

test('heavyBleedingSignal: weder Muster noch lang -> false', () => {
  const hist = periods(['2026-01-01', '2026-02-01'], 5);
  const logs = [{ log_date: '2026-01-02', flow: 'light' }];
  assert.equal(heavyBleedingSignal(hist, logs), false);
});

test('heavyBleedingSignal: eine laufende (nicht abgeschlossene) Episode zählt nicht mit', () => {
  const hist = [{ id: 1, start_date: '2026-01-01' }]; // kein end_date
  assert.equal(heavyBleedingSignal(hist, []), false);
});

test('heavyBleedingSignal: betrachtet nur die letzten 5 abgeschlossenen Episoden', () => {
  // Drei "heavy"-Episoden liegen VOR den letzten 5 (werden also ausgeschlossen);
  // die letzten 5 sind alle "light".
  const oldHeavy = periods(['2025-01-01', '2025-02-01', '2025-03-01'], 5);
  const recentLight = periods(['2025-04-01', '2025-05-01', '2025-06-01', '2025-07-01', '2025-08-01'], 5);
  const hist = [...oldHeavy, ...recentLight];
  const logs = [
    { log_date: '2025-01-02', flow: 'heavy' },
    { log_date: '2025-02-02', flow: 'heavy' },
    { log_date: '2025-03-02', flow: 'heavy' },
  ];
  assert.equal(heavyBleedingSignal(hist, logs), false);
});

// --------------------------------------------------------
// painSummary
// --------------------------------------------------------

test('painSummary: die vier schmerzbezogenen Symptom-Presets', () => {
  assert.deepEqual(PAIN_SYMPTOM_VALUES, ['cramps', 'headache', 'backache', 'joint_pain']);
});

test('painSummary: null ohne jemals ein Schmerz-Symptom geloggt zu haben', () => {
  assert.equal(painSummary([{ log_date: '2026-01-01', symptoms: [{ key: 'fatigue' }] }], [], {}), null);
});

test('painSummary: Schmerztage zählen TAGE (nicht Einzel-Einträge); Ø nur über abgeschlossene Zyklen', () => {
  // Zyklus 1 (abgeschlossen): 2026-01-01..01-29, 2 Schmerztage darin.
  // Zyklus 2 (laufend, kein zweiter Start): ab 2026-01-29.
  const hist = periods(['2026-01-01', '2026-01-29'], 5);
  const logs = [
    { log_date: '2026-01-02', symptoms: [{ key: 'cramps', intensity: 1 }] },
    // EIN Tag mit ZWEI Schmerz-Symptomen zählt trotzdem nur einmal als Schmerztag.
    { log_date: '2026-01-03', symptoms: [{ key: 'cramps', intensity: 2 }, { key: 'headache', intensity: 3 }] },
    { log_date: '2026-01-30', symptoms: [{ key: 'backache' }] }, // laufender Zyklus, ungradiert
  ];
  const summary = painSummary(logs, hist, {}, '2026-02-05');
  assert.equal(summary.currentCyclePainDays, 1);
  assert.equal(summary.avgPainDaysPerCycle, 2); // nur der eine abgeschlossene Zyklus zählt
  assert.equal(summary.avgIntensity, 2); // Mittel aus [1, 2, 3] - die ungradierte Auswahl bleibt außen vor.
});

test('painSummary: der laufende Zyklus zählt Schmerztage nur bis `todayKey`', () => {
  const hist = periods(['2026-01-01'], 5); // eine Periode -> ein laufender Zyklus
  const logs = [
    { log_date: '2026-01-05', symptoms: [{ key: 'cramps' }] }, // vor "heute"
    { log_date: '2026-01-20', symptoms: [{ key: 'cramps' }] }, // nach "heute" - darf nicht zählen
  ];
  const summary = painSummary(logs, hist, {}, '2026-01-10');
  assert.equal(summary.currentCyclePainDays, 1);
  assert.equal(summary.avgPainDaysPerCycle, null); // kein abgeschlossener Zyklus vorhanden
});

// --------------------------------------------------------
// peakPainDay (v2, Nutzer-Feedback)
// --------------------------------------------------------
// Drei Perioden -> zwei ABGESCHLOSSENE Zyklen (2026-01-01..01-29, 01-29..02-26)
// + ein laufender (ab 02-26), der wie bei painSummary()s avgPainDaysPerCycle
// nie mitzählt. Zyklustag 2 ist damit 2026-01-02 im ersten, 2026-01-30 im
// zweiten abgeschlossenen Zyklus.
const peakPainHist = periods(['2026-01-01', '2026-01-29', '2026-02-26'], 5);

test('peakPainDay: Muster gefunden - 2 Zyklen, Tag 2, Ø 2,5', () => {
  const logs = [
    { log_date: '2026-01-02', symptoms: [{ key: 'cramps', intensity: 2 }] },
    { log_date: '2026-01-30', symptoms: [{ key: 'cramps', intensity: 3 }] },
  ];
  const result = peakPainDay(logs, peakPainHist, {});
  assert.deepEqual(result, { cycleDay: 2, symptomKey: 'cramps', avgIntensity: 2.5, cycles: 2 });
});

test('peakPainDay: null unter der Mindest-Intensität (Ø 1,5 < 2)', () => {
  const logs = [
    { log_date: '2026-01-02', symptoms: [{ key: 'cramps', intensity: 1 }] },
    { log_date: '2026-01-30', symptoms: [{ key: 'cramps', intensity: 2 }] },
  ];
  assert.equal(peakPainDay(logs, peakPainHist, {}), null);
});

test('peakPainDay: null mit nur einem abgeschlossenen Zyklus', () => {
  // Nur zwei Perioden -> ein einziger abgeschlossener Zyklus, der laufende
  // zählt nie mit - selbst eine hohe, wiederholte Intensität reicht nicht.
  const hist = periods(['2026-01-01', '2026-01-29'], 5);
  const logs = [
    { log_date: '2026-01-02', symptoms: [{ key: 'cramps', intensity: 3 }] },
  ];
  assert.equal(peakPainDay(logs, hist, {}), null);
});

test('peakPainDay: bei Gleichstand gewinnt der frühere Zyklustag', () => {
  const logs = [
    // Tag 2: Ø (2+3)/2 = 2,5
    { log_date: '2026-01-02', symptoms: [{ key: 'cramps', intensity: 2 }] },
    { log_date: '2026-01-30', symptoms: [{ key: 'cramps', intensity: 3 }] },
    // Tag 5: derselbe Ø 2,5, aber später - darf Tag 2 nicht verdrängen.
    { log_date: '2026-01-05', symptoms: [{ key: 'cramps', intensity: 2 }] },
    { log_date: '2026-02-02', symptoms: [{ key: 'cramps', intensity: 3 }] },
  ];
  const result = peakPainDay(logs, peakPainHist, {});
  assert.equal(result.cycleDay, 2);
  assert.equal(result.avgIntensity, 2.5);
});

test('peakPainDay: null, wenn Schmerz-Symptome nie gradiert wurden', () => {
  const logs = [
    { log_date: '2026-01-02', symptoms: [{ key: 'cramps' }] },
    { log_date: '2026-01-30', symptoms: [{ key: 'cramps' }] },
  ];
  assert.equal(peakPainDay(logs, peakPainHist, {}), null);
});

// --------------------------------------------------------
// R10 G2 (Re-Critique 2026-09-27, A6 P2-4): jede Aussage einmal
// --------------------------------------------------------
// „Fruchtbares Fenster" stand im ersten Bild viermal (Blase Zeile 1 + 2,
// Ringmitte, Kachel), der Hinweis zweimal. Die Renderer werden hier als
// Programm gefahren, nicht als Text gelesen; Mini-DOM und Rechte baut jeder
// Test selbst und raeumt sie ab.
const { installMiniDom } = await import('./mini-dom.js');
const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
const { __test: healthPage } = await import('../public/pages/health/index.ts');

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** Was die Tests von einem openModal()-Aufruf lesen. @typedef {{ title: string, content?: string, mount?: (body: any, lifecycle: { signal: AbortSignal }) => unknown }} CycleModal */
/** Was der Aufklapper des Tagesdialogs zeigt (advancedSectionTemplate): Beschriftung, Zustand, Hinweis. @typedef {{ label: string, open: boolean, hint: string }} MehrOptions */
/** Die Haken, die die Tests an globalThis setzen. @typedef {{ __openModal?: (opts: CycleModal) => void, __advancedSection?: (inner: string, options: MehrOptions) => string }} HookGlobals */

/**
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
function imZyklus(fn) {
  const abraeumen = installMiniDom();
  setPermissions({ admin: false, modules: { health: 'write' }, widgets: {}, capabilities: {} });
  healthPage.setViewStateForTest('cycle', { meId: 1, personId: 1, periods: [], logs: [], settings: {} });
  try { return fn(); } finally {
    healthPage.setViewStateForTest('cycle', { periods: [], logs: [], settings: {} });
    clearPermissions();
    abraeumen();
  }
}

// Heute mitten im fruchtbaren Fenster, sonst nichts zu sagen (Prioritaet 6).
const FRUCHTBAR = Object.freeze({
  isPregnant: false, hasData: true, phase: 'fertile', cycleDay: 11, daysUntilNext: 18,
  trackFertility: true, ovulationConfirmed: false,
  fertileStart: '2000-01-01', fertileEnd: '2999-12-31', ovulationDate: '2999-12-30',
});

test('G2: neben dem Ring sagt die Blase nichts, was der Ring schon sagt', () => {
  imZyklus(() => {
    // Ohne Ring (Schwangerschaft, Aufrufer ohne Ring): Zeile 1 und das Fenster wie bisher.
    const allein = markupOf(healthPage.cycleBubbleMarkup(/** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ (FRUCHTBAR)), null, true));
    assert.match(allein, /cycle-bubble__line1/);
    assert.match(allein, /health\.cycle\.bubble\.fertile\b/);
    // Mit Ring: Zyklustag/Phase stehen im Ring, das Fenster in der Kachel - keine Blase.
    assert.equal(markupOf(healthPage.cycleBubbleMarkup(/** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ (FRUCHTBAR)), null, true, { withRing: true })), '');
    // Hat sie etwas Eigenes zu sagen, sagt sie NUR das.
    const faellig = { ...FRUCHTBAR, phase: 'luteal', daysUntilNext: 0 };
    const mitRing = markupOf(healthPage.cycleBubbleMarkup(/** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ (faellig)), null, true, { withRing: true }));
    assert.match(mitRing, /health\.cycle\.bubble\.periodToday/);
    assert.match(mitRing, /data-action="cycle-bubble-start-period"/);
    assert.doesNotMatch(mitRing, /cycle-bubble__line1/);
  });
});

test('G2: der Fuss traegt genau EINEN Hinweis - den zur Fruchtbarkeit, wenn sie gezeigt wird', () => {
  imZyklus(() => {
    const count = (/** @type {string} */ html) => (html.match(/class="health-disclaimer/g) || []).length;
    const mitFenster = markupOf(healthPage.cycleFooterMarkup(true, /** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ (FRUCHTBAR))));
    assert.equal(count(mitFenster), 1);
    assert.match(mitFenster, /health\.cycle\.fertilityDisclaimer/);
    assert.doesNotMatch(mitFenster, />health\.disclaimer</);
    const bestaetigt = markupOf(healthPage.cycleFooterMarkup(true, /** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ ({ ...FRUCHTBAR, ovulationConfirmed: true }))));
    assert.match(bestaetigt, /health\.cycle\.fertilityDisclaimerConfirmed/);
    // Ohne Fruchtbarkeit (Verhuetung, Schwangerschaft, keine Daten): der allgemeine.
    for (const ohne of [{ ...FRUCHTBAR, trackFertility: false }, { ...FRUCHTBAR, isPregnant: true }, null]) {
      const fuss = markupOf(healthPage.cycleFooterMarkup(true, /** @type {import('../public/pages/health/views/cycle-model.ts').CyclePrediction} */ (/** @type {unknown} */ (ohne))));
      assert.equal(count(fuss), 1);
      assert.match(fuss, />health\.disclaimer</);
    }
  });
});

// ---------------------------------------------------------------------------
// Critique R17: der Zyklus-Kalender sagt dem Screenreader, was die Zelle zeigt
// ---------------------------------------------------------------------------
//
// Das Label jeder Tageszelle war das Datum und sonst nichts. Periode,
// Vorhersage, fruchtbares Fenster, Eisprung, Eintrag und "heute" standen nur
// als Klassen an der Zelle - als Farbe. Gemessen wird am ECHTEN Markup: jede
// Zelle, deren Klasse einen Zustand traegt, nennt ihn im Label mit dem Text der
// Legende, und keine Zelle nennt einen Zustand, den sie nicht zeigt.

/** Jede Tageszelle des gerenderten Kalenders: Klassen, Label, Marker. */
/** @param {string} html */
function zyklusZellen(html) {
  // Die Reihenfolge der Attribute ist frei (lit-html setzt gebundene nach den
  // festen, der Golden Master sortiert sie): die Klasse irgendwo im Start-Tag.
  return [...html.matchAll(/<(button|div)\b([^>]*?\bclass="(cycle-cal__day[^"]*)"[^>]*)>([\s\S]*?)<\/\1>/g)].map(([, tag, attrs, klassen, innen]) => ({
    tag,
    klassen: klassen.split(/\s+/),
    label: /aria-label="([^"]*)"/.exec(attrs)?.[1] ?? null,
    flow: /data-flow="([^"]*)"/.exec(attrs)?.[1] ?? null,
    herz: /cycle-cal__intimacy-icon/.test(innen),
    versteckt: /aria-hidden="true"/.test(attrs),
  }));
}

// Klasse an der Zelle -> der Legendentext, den das Label dafuer nennt.
/** @type {Array<[string, RegExp]>} */
const ZUSTAND_ZU_TEXT = [
  ['is-today', /health\.cycle\.legend\.today/],
  ['is-menstruation', /health\.cycle\.legend\.period/],
  ['is-fertile', /health\.cycle\.legend\.fertile/],
  ['is-ovulation', /health\.cycle\.(legend\.ovulation|status\.ovulationConfirmed)/],
  ['is-predicted', /health\.cycle\.legend\.predicted/],
  ['has-log', /health\.cycle\.legend\.logged/],
  ['is-pms', /health\.cycle\.legend\.pms/],
  ['is-symptom-tracked', /health\.cycle\.trends\.symptomTracked/],
  ['is-symptom-predicted', /health\.cycle\.trends\.symptomPredicted/],
];

test('R17: jede Zelle des Zyklus-Kalenders nennt im Label, was sie zeigt - als Knopf und als Bild', () => {
  const abraeumen = installMiniDom();
  setPermissions({ admin: false, modules: { health: 'write' }, widgets: {}, capabilities: {} });
  healthPage.setViewStateForTest('cycle', {
    meId: 1, personId: 1, anchor: '2026-06-15', likelihoodSymptom: null, settings: {},
    periods: [{ id: 55, start_date: '2026-06-01', end_date: '2026-06-05' }],
    logs: [
      { id: 2, log_date: '2026-06-03', flow: 'medium', intimacy: 'protected', symptoms: null },
      { id: 3, log_date: '2026-06-20', flow: null, intimacy: null, symptoms: null, note: 'x' },
    ],
  });
  try {
    for (const [name, canEdit] of /** @type {Array<[string, boolean]>} */ ([['Knopf (Schreibrecht)', true], ['Bild (eigene Ansicht, nur lesen)', false]])) {
      const zellen = zyklusZellen(markupOf(healthPage.cycleCalendarMarkup(true, null, canEdit)));
      assert.ok(zellen.length >= 28, `${name}: Zellen gefunden (${zellen.length})`);
      for (const z of zellen) {
        assert.equal(z.tag, canEdit ? 'button' : 'div', name);
        assert.ok(z.label, `${name}: jede Zelle hat ein Label`);
        // Seit R20 (WCAG 2.5.3 Label in Name) zuerst die sichtbare Ziffer, dann das Datum.
        assert.match(z.label, /^\d{1,2}, 2026-\d\d-\d\d(, |$)/, `${name}: das Label beginnt mit der Ziffer der Zelle und dem Datum (${z.label})`);
        for (const [klasse, text] of ZUSTAND_ZU_TEXT) {
          assert.equal(text.test(z.label), z.klassen.includes(klasse),
            `${name}: ${z.label} - Klasse ${klasse} ${z.klassen.includes(klasse) ? 'steht an der Zelle, fehlt im Label' : 'steht nicht an der Zelle, aber im Label'}`);
        }
        assert.equal(/health\.cycle\.flow\.label: /.test(z.label), Boolean(z.flow), `${name}: Blutungsstaerke (${z.label})`);
        assert.equal(/health\.cycle\.intimacy\.label/.test(z.label), z.herz, `${name}: Intimitaets-Marker (${z.label})`);
      }
      // Die Gegenprobe gegen einen Test, der nichts misst: die Zustaende der
      // Saat kommen wirklich vor.
      const mit = (/** @type {string} */ klasse) => zellen.filter((z) => z.klassen.includes(klasse));
      assert.equal(mit('is-menstruation').filter((z) => !z.klassen.includes('is-predicted')).length, 5, `${name}: fuenf erfasste Periodentage`);
      assert.equal(mit('has-log').length, 2, `${name}: zwei Tage mit Eintrag`);
      const dritter = zellen.find((z) => /** @type {string} */ (z.label).startsWith('3, 2026-06-03'));
      assert.equal(dritter.label,
        '3, 2026-06-03, health.cycle.legend.period, health.cycle.flow.label: health.cycle.flow.medium, health.cycle.legend.logged, health.cycle.intimacy.label',
        `${name}: der 3. Juni nennt Periode, Staerke, Eintrag und Intimitaet - in dieser Reihenfolge`);
      const blank = zellen.find((z) => z.klassen.length === 1 && z.klassen[0] === 'cycle-cal__day');
      assert.ok(blank, `${name}: es gibt einen Tag ohne Zustand`);
      assert.match(/** @type {string} */ (blank.label), /^\d{1,2}, 2026-\d\d-\d\d$/, `${name}: ein Tag ohne Zustand nennt nur sein Datum`);
    }
    // Die fremde Ansicht bleibt stumm: dort ist der Kalender Umriss, und ein
    // Label truege Zustaende hinaus, die der beobachtenden Person nicht zustehen.
    const fremd = zyklusZellen(markupOf(healthPage.cycleCalendarMarkup(false, null, false)));
    assert.ok(fremd.length >= 28);
    for (const z of fremd) {
      assert.equal(z.label, null, 'fremde Ansicht: kein Label');
      assert.ok(z.versteckt, 'fremde Ansicht: aria-hidden');
    }
  } finally {
    healthPage.setViewStateForTest('cycle', { periods: [], logs: [], settings: {}, likelihoodSymptom: null });
    clearPermissions();
    abraeumen();
  }
});

// Die Zustaende, die an der Uhr haengen (heute, Vorhersage, bestaetigter
// Eisprung) und die Zusatzmarker: am Label-Baustein selbst, mit festen Zellen.
test('R17: cycleDayLabel() nennt heute, Vorhersage, Eisprung, Symptom-Overlay und PMS mit den Texten der Legende', () => {
  const zelle = (/** @type {Record<string, unknown>} */ over = {}) => ({ dateKey: '2026-07-10', isToday: false, phase: null, predicted: false, confirmed: false, flow: null, hasLog: false, ...over });
  /** @type {(over: Record<string, unknown>, marks?: Parameters<typeof healthPage.cycleDayLabel>[1]) => string} */
  const label = (over, marks) => healthPage.cycleDayLabel(/** @type {import('../public/pages/health/views/cycle-model.ts').CycleCalendarCell} */ (/** @type {unknown} */ (zelle(over))), marks);
  // R20: die sichtbare Ziffer („10") fuehrt, damit der Name das Etikett enthaelt.
  assert.equal(label({}), '10, 2026-07-10');
  assert.equal(label({ isToday: true }), '10, 2026-07-10, health.cycle.legend.today');
  assert.equal(label({ phase: 'menstruation', predicted: true }), '10, 2026-07-10, health.cycle.legend.period, health.cycle.legend.predicted');
  assert.equal(label({ phase: 'fertile', predicted: true }), '10, 2026-07-10, health.cycle.legend.fertile, health.cycle.legend.predicted');
  assert.equal(label({ phase: 'ovulation', predicted: true }), '10, 2026-07-10, health.cycle.legend.ovulation, health.cycle.legend.predicted');
  // Bestaetigt ist ein Messwert und keine Vorhersage mehr - dieselbe
  // Unterscheidung, die die Legende mit einem eigenen Eintrag trifft.
  assert.equal(label({ phase: 'ovulation', confirmed: true }), '10, 2026-07-10, health.cycle.status.ovulationConfirmed');
  assert.equal(label({ phase: 'fertile', confirmed: true }), '10, 2026-07-10, health.cycle.legend.fertile');
  assert.equal(label({ isToday: true, phase: 'menstruation', flow: 'heavy', hasLog: true }),
    '10, 2026-07-10, health.cycle.legend.today, health.cycle.legend.period, health.cycle.flow.label: health.cycle.flow.heavy, health.cycle.legend.logged');
  assert.equal(label({}, { pms: true }), '10, 2026-07-10, health.cycle.legend.pms');
  assert.equal(label({ flow: 'kein-wert' }), '10, 2026-07-10', 'eine unbekannte Staerke nennt nichts statt eines rohen Werts');
  // Das Overlay nennt sein Symptom mit: die Legende steht neben dem gewaehlten
  // Chip, das Label steht allein.
  healthPage.setViewStateForTest('cycle', { likelihoodSymptom: 'cramps' });
  try {
    assert.match(label({}, { symptom: 'tracked' }), /^10, 2026-07-10, health\.cycle\.[\w.]+: health\.cycle\.trends\.symptomTracked$/);
    assert.match(label({}, { symptom: 'predicted' }), /^10, 2026-07-10, health\.cycle\.[\w.]+: health\.cycle\.trends\.symptomPredicted$/);
  } finally {
    healthPage.setViewStateForTest('cycle', { likelihoodSymptom: null });
  }
});

// --------------------------------------------------------
// R17 E10 (Critique 2026-10-07, A6 P1): "Tag protokollieren" gestuft
// --------------------------------------------------------
// 51 Schalter ohne Stufung, mobil 2215px Koerper in 591px. Blutung, Symptome
// und Gefuehle bleiben oben; Basaltemperatur, Zervixschleim, Tests und
// Intimitaet stehen hinter "Weitere Angaben".
/**
 * Der Tagesdialog, wie openDayLogModal() ihn zeichnet (mount, lit-html). `oben`
 * ist der Rumpf, in dem der Aufklapper als `<!--mehr-->` steht; `mehr` ist der
 * Aufklapper selbst: sein Inhalt und was er zeigt.
 * @param {Record<string, unknown> | null} log
 */
function tagesDialog(log) {
  const abraeumen = installMiniDom();
  setPermissions({ admin: false, modules: { health: 'write' }, widgets: {}, capabilities: {} });
  healthPage.setViewStateForTest('cycle', { meId: 1, personId: 1, periods: [], settings: {}, logs: log ? [log] : [] });
  let dialog = /** @type {CycleModal | null} */ (null);
  let rumpf = '';
  const vorModal = /** @type {HookGlobals} */ (globalThis).__openModal;
  /** @type {HookGlobals} */ (globalThis).__openModal = (opts) => { dialog = opts; };
  try {
    healthPage.openDayLogModal('2026-06-03');
    if (dialog) rumpf = mountedMarkup(dialog);
  } finally {
    if (vorModal === undefined) delete /** @type {HookGlobals} */ (globalThis).__openModal; else /** @type {HookGlobals} */ (globalThis).__openModal = vorModal;
    healthPage.setViewStateForTest('cycle', { periods: [], logs: [], settings: {} });
    clearPermissions();
    abraeumen();
  }
  const aufklapper = rumpf.match(/<details\b[\s\S]*<\/details>/)?.[0] ?? '';
  const details = aufklapper ? parseHtml(aufklapper).querySelector('details.form-advanced') : null;
  const mehr = details ? {
    inner: details.querySelector('.form-advanced__body')?.innerHTML ?? '',
    options: /** @type {MehrOptions} */ ({
      label: details.querySelector('.form-advanced__label')?.querySelector('span')?.textContent ?? '',
      open: details.hasAttribute('open'),
      hint: details.querySelector('.form-advanced__hint')?.textContent ?? '',
    }),
  } : null;
  const oben = aufklapper ? rumpf.replace(aufklapper, '<!--mehr-->') : rumpf;
  return { dialog, mehr, oben };
}

test('R17 E10: Blutung, Symptome und Gefuehle stehen oben, vier Angaben hinter "Weitere Angaben"', () => {
  const { dialog, mehr, oben } = tagesDialog(null);
  assert.ok(dialog, 'Reichweite: der Dialog oeffnet');
  assert.ok(mehr, 'der Dialog nutzt den geteilten Aufklapper (advancedSectionTemplate)');
  for (const gruppe of ['flow', 'symptoms', 'feelings']) {
    assert.match(oben, new RegExp(`data-group="${gruppe}"`), `${gruppe} bleibt im sichtbaren Teil`);
    assert.doesNotMatch(mehr.inner, new RegExp(`data-group="${gruppe}"`), `${gruppe} steht nicht hinter dem Aufklapper`);
  }
  for (const feld of ['id="cycle-bbt"', 'id="cycle-bbt-unit"', 'data-group="mucus"', 'data-group="lh-test"', 'data-group="pregnancy-test"', 'data-group="intimacy"']) {
    assert.ok(mehr.inner.includes(feld), `${feld} steht hinter "Weitere Angaben"`);
    assert.ok(!oben.includes(feld), `${feld} steht nicht mehr im sichtbaren Teil`);
  }
  for (const feld of ['id="cycle-log-visibility"', 'id="cycle-log-note"']) {
    assert.ok(oben.includes(feld), `${feld} bleibt sichtbar`);
  }
  assert.ok(oben.indexOf('<!--mehr-->') > oben.indexOf('id="cycle-log-note"'), 'der Aufklapper steht als Letztes vor dem Fuss');
  assert.ok(oben.indexOf('<!--mehr-->') < oben.indexOf('modal-panel__footer'));
  // EIN Wort fuer den Baustein (Critique R21, D15): der Dialog nimmt die
  // Beschriftung des Aufklappers selbst ("Weitere Angaben"), keine eigene.
  assert.equal(mehr.options.label, 'modal.moreDetails');
  assert.equal(mehr.options.open, false, 'ohne Werte startet er geschlossen');
  for (const key of ['health.cycle.bbt.label', 'health.cycle.mucus.label', 'health.cycle.test.label', 'health.cycle.intimacy.label']) {
    assert.ok(mehr.options.hint.includes(key), `der Aufklapper nennt, was er birgt (${key})`);
  }
});

test('R17 E10: "Weitere Angaben" startet offen, sobald dort ein Wert steht - und nur dann', () => {
  const basis = { id: 2, log_date: '2026-06-03', flow: 'medium', symptoms: null, feelings: ['calm'], note: 'x' };
  assert.equal(tagesDialog(basis).mehr.options.open, false, 'Blutung, Gefuehl und Notiz oeffnen ihn nicht');
  for (const wert of [{ basal_temp: 36.6, basal_temp_unit: 'c' }, { basal_temp: 0 }, { cervix_mucus: 'creamy' }, { lh_test: 'positive' }, { pregnancy_test: 'negative' }, { intimacy: 'protected' }]) {
    assert.equal(tagesDialog({ ...basis, ...wert }).mehr.options.open, true,
      `${JSON.stringify(wert)}: ein gesetzter Wert hinter einem geschlossenen Riegel waere unsichtbar`);
  }
});

// ── R21 (Critique a5, clarify + D7) ───────────────────────────────────────────

/* "WER SIEHT DAS?" AN DER PERSONENWAHL (D7, a5 P2). Freigaben standen drei
 * Tipps tief in den Einstellungen, ohne Weg aus der Gesundheit. Das Menue der
 * Personenwahl fuehrt in der eigenen Ansicht zur Standard-Sichtbarkeit. */
test('R21 D7: das Menue der Personenwahl fuehrt zur Frage "Wer sieht das?"', async () => {
  const { personSwitcherMarkup } = await import('../public/utils/health-person-switcher.ts');
  const members = [{ id: 1, display_name: 'Linda' }, { id: 2, display_name: 'Alex' }];
  const own = personSwitcherMarkup(members, 1, 1, { menuId: 'm', label: 'Person' });
  assert.match(own, /<a role="menuitem" class="popover-menu__item health-person-switcher__who" href="\/settings\/modules\/health\?option=settings\.healthVisibilityTitle" data-health-who>/);
  assert.match(own, /health\.whoSees/);
  const foreign = personSwitcherMarkup(members, 2, 1, { menuId: 'm', label: 'Person' });
  assert.doesNotMatch(foreign, /data-health-who/, 'in einer fremden Ansicht nicht - die Frage gilt den eigenen Eintraegen');
});

// --------------------------------------------------------
// Der Zykluskopf der Browser-Sonde ist der der Seite
// --------------------------------------------------------

// test-metric-tile-fit-browser.js misst am Telefon, ob die Kennzahlreihe im
// Zykluskopf die Spaltenbreite nimmt (R24, Critique G5 P0-1). Ihr Kopf kommt aus
// test/metric-tile-fixture.js; hier: jeder Pfad seines Klassengeruests steht auch
// im gezeichneten Kopf am Telefon (die Seite darf mehr zeichnen, nicht anders).
test('der Zykluskopf der Browser-Sonde hat die Bauart der gezeichneten Seite', async () => {
  const { HEALTH_HOSTS, CYCLE_CLASSES, skeleton } = await import('./metric-tile-fixture.js');
  const { parseHtml } = await import('./fake-dom.js');
  const { withHealth } = await import('./health-harness.js');
  const sonde = skeleton(/** @type {FakeElement} */ (parseHtml(HEALTH_HOSTS).querySelector('#host-cycle')), CYCLE_CLASSES);
  assert.ok(sonde.includes('div.cycle-hero > div.cycle-hero__side > div.cycle-stats > div.cycle-stat.metric-card'), 'Vorbedingung: die Sonde hat Kennzahlen im Kopf');
  const answers = {
    '/health/cycle/periods': { data: [
      { id: 55, user_id: 1, start_date: '2026-11-20', end_date: '2026-11-24' },
      { id: 54, user_id: 1, start_date: '2026-10-22', end_date: '2026-10-26' },
      { id: 53, user_id: 1, start_date: '2026-09-23', end_date: '2026-09-27' },
    ] },
    '/health/cycle/logs': { data: [] },
    '/health/cycle/settings': { data: { enabled: 1 } },
  };
  await withHealth({ route: '/health/cycle', answers, width: 390 }, ({ container }) => {
    const kopf = container.querySelector('.cycle-hero');
    assert.ok(kopf, 'der Zykluskopf ist gezeichnet');
    const seite = skeleton(/** @type {FakeElement} */ (kopf.parentElement), CYCLE_CLASSES);
    assert.deepEqual(sonde.filter((pfad) => !seite.includes(pfad)), [], 'die Sonde baut nichts, was die Seite nicht zeichnet');
  });
});

// ==========================================================================
// Die gezeichnete Zyklusseite (Phase 4, Gesundheit PR 3): was vorher am
// Quelltext von health/ und health.css gelesen wurde, misst die Suite hier an
// der Seite, die das Harness zeichnet, an den Dialogen, die sie oeffnet, und
// an der Kaskade (test/css-cascade.js), die health.css darauf anwendet.
// ==========================================================================

const { withHealth } = await import('./health-harness.js');
const { parseHtml } = await import('./fake-dom.js');
const { sheet, token, px, PHONE, DESKTOP, at } = await import('./css-cascade.js');
const healthCss = sheet('health.css');

/**
 * Antworten fuer eine Zyklusseite mit Ring, Kennzahlen, Paar und drei
 * Trenddiagrammen (Zykluslaenge, Blutungslast, Basaltemperatur): fuenf
 * Perioden im 28-Tage-Takt bis vor zehn Tagen, Blutung in jeder, zwoelf Tage
 * Temperatur ohne Anstieg (kein bestaetigter Eisprung). `settings`
 * ueberschreibt die Einstellungen.
 */
function zyklusAntworten(settings = {}) {
  const heute = heuteKey();
  const perioden = [0, 1, 2, 3, 4].map((i) => ({ id: 50 + i, user_id: 1, start_date: addLocalDays(heute, -10 - 28 * i), end_date: addLocalDays(heute, -6 - 28 * i) }));
  const blutung = perioden.flatMap((p, i) => [0, 1].map((d) => ({ id: 800 + i * 2 + d, user_id: 1, log_date: addLocalDays(p.start_date, d), flow: d ? 'medium' : 'light' })));
  const temperatur = Array.from({ length: 12 }, (_, i) => ({ id: 900 + i, user_id: 1, log_date: addLocalDays(heute, -8 + i - 4), basal_temp: 36.4 + (i % 3) * 0.05, basal_temp_unit: 'c' }));
  return {
    '/health/cycle/periods': { data: perioden },
    '/health/cycle/logs': { data: [...blutung, ...temperatur] },
    '/health/cycle/settings': { data: { enabled: 1, track_fertility: 1, ...settings } },
  };
}
const SCHWANGER = () => ({ pregnancy_mode: 1, pregnancy_due_date: addLocalDays(heuteKey(), 150) });
const LEER = { '/health/cycle/periods': { data: [] }, '/health/cycle/logs': { data: [] }, '/health/cycle/settings': { data: { enabled: 1 } } };

/** Klassen eines Knotens als Liste (leer ohne Klasse). */
const klassen = (/** @type {FakeElement | null | undefined} */ el) => (el?.getAttribute?.('class') ?? '').split(/\s+/).filter(Boolean);
/** Die erste Klasse jedes Kindes. */
const kinder = (/** @type {FakeElement} */ el) => el.children.map((c) => klassen(c)[0]);
/** Was openModal() zuletzt bekam, oder null. */
const zuletzt = (opened) => opened[opened.length - 1] ?? null;

/** Der Einstellungsdialog des Zyklus, wie openCycleSettingsModal() ihn an openModal() gibt. */
function einstellungsDialog(settings = {}) {
  const abraeumen = installMiniDom();
  setPermissions({ admin: false, modules: { health: 'write' }, widgets: {}, capabilities: {} });
  healthPage.setViewStateForTest('cycle', { meId: 1, personId: 1, periods: [], logs: [], settings });
  let dialog = /** @type {CycleModal | null} */ (null);
  const vorModal = /** @type {HookGlobals} */ (globalThis).__openModal;
  /** @type {HookGlobals} */ (globalThis).__openModal = (opts) => { dialog = opts; };
  try {
    healthPage.openCycleSettingsModal();
  } finally {
    if (vorModal === undefined) delete /** @type {HookGlobals} */ (globalThis).__openModal; else /** @type {HookGlobals} */ (globalThis).__openModal = vorModal;
    healthPage.setViewStateForTest('cycle', { periods: [], logs: [], settings: {} });
    clearPermissions();
    abraeumen();
  }
  assert.ok(dialog, 'Reichweite: der Einstellungsdialog oeffnet');
  return parseHtml(mountedMarkup(dialog));
}

// Ein Zuhause fuer die geschlossenen Wertelisten: die Dialoge bieten genau die
// Werte von health-cycle/ an, der Server prueft sie am Schema des gebauten
// OpenAPI-Dokuments (#2810) - dieselben *_VALUES, keine Abschrift. Gemessen an
// den Knoepfen und Optionen, die die Dialoge zeichnen.
test('Fix 6 Guard: die Dialoge bieten genau die *_VALUES aus health-cycle/ an, das Schema der Zyklus-Routen nimmt dieselben', async () => {
  const { mehr } = tagesDialog(null);
  const tag = parseHtml(/** @type {{ inner: string }} */ (mehr).inner);
  // Der erste Knopf jeder Reihe ist "keine Angabe" (Wert leer), der Rest die Liste.
  const werte = (/** @type {string} */ attr) => {
    const alle = tag.querySelectorAll(`[data-${attr}]`).map((b) => b.getAttribute(`data-${attr}`));
    assert.equal(alle[0], '', `${attr}: die Reihe beginnt mit "keine Angabe"`);
    return alle.slice(1);
  };
  assert.deepEqual(werte('mucus'), [...CERVIX_MUCUS_VALUES], 'Zervixschleim im Tagesdialog');
  assert.deepEqual(werte('lh-test'), [...TEST_RESULT_VALUES], 'LH-Test im Tagesdialog');
  assert.deepEqual(werte('pregnancy-test'), [...TEST_RESULT_VALUES], 'Schwangerschaftstest im Tagesdialog');
  assert.deepEqual(werte('intimacy'), [...INTIMACY_VALUES], 'Intimitaet im Tagesdialog');
  const optionen = einstellungsDialog().querySelectorAll('#cs-contraception option').map((o) => o.getAttribute('value'));
  assert.equal(optionen[0], '', 'Verhuetung: erst "nicht angegeben"');
  assert.deepEqual(optionen.slice(1), [...CONTRACEPTION_VALUES], 'Verhuetung im Einstellungsdialog');

  const { buildOpenApiSpec } = await import('../server/openapi.js');
  const spec = /** @type {any} */ (buildOpenApiSpec(null, '0.0.0-test'));
  const bodyOf = (/** @type {string} */ path, /** @type {string} */ method) => spec.paths[`/api/v1/health${path}`][method].requestBody.content['application/json'].schema.properties;
  // "" und null heissen "nicht angegeben"; der Rest ist genau die Liste.
  const listOf = (/** @type {{ enum: unknown[] }} */ field) => field.enum.filter((value) => value !== '' && value !== null);
  const day = bodyOf('/cycle/logs', 'post');
  assert.deepEqual(listOf(day.cervix_mucus), [...CERVIX_MUCUS_VALUES], 'cervix_mucus');
  assert.deepEqual(listOf(day.lh_test), [...TEST_RESULT_VALUES], 'lh_test');
  assert.deepEqual(listOf(day.pregnancy_test), [...TEST_RESULT_VALUES], 'pregnancy_test');
  assert.deepEqual(listOf(day.intimacy), [...INTIMACY_VALUES], 'intimacy');
  assert.deepEqual(listOf(bodyOf('/cycle/settings', 'put').contraception), [...CONTRACEPTION_VALUES], 'contraception');
});

// G2 an der ganzen Seite: der Hinweis steht einmal, im Fuss - die Kennzahlen
// daneben nennen ihn nicht noch einmal. Normalzweig mit Fruchtbarkeit: der
// Fruchtbarkeits-Hinweis; Schwangerschaft: der allgemeine.
test('G2: die gezeichnete Zyklusseite traegt genau einen Hinweis, im Fuss', async () => {
  for (const [fall, settings, text] of /** @type {Array<[string, Record<string, unknown>, string]>} */ ([['normal', {}, 'health.cycle.fertilityDisclaimer'], ['schwanger', SCHWANGER(), 'health.disclaimer']])) {
    await withHealth({ route: '/health/cycle', width: 1280, answers: zyklusAntworten(settings) }, ({ container }) => {
      const hinweise = container.querySelectorAll('.health-disclaimer');
      assert.equal(hinweise.length, 1, `${fall}: genau ein Hinweis`);
      assert.equal(hinweise[0].textContent.trim(), text, `${fall}: der passende Hinweis`);
      const nennungen = container.textContent.split(text).length - 1;
      assert.equal(nennungen, 1, `${fall}: der Hinweistext steht nirgends sonst (auch nicht an den Kennzahlen)`);
    });
  }
});

// --------------------------------------------------------
// Kein Seitenstreifen an einem Traeger (Re-Critique 2026-09-27, C3)
// --------------------------------------------------------
//
// `.cycle-bubble` trug eine 3px-Kante in Modulfarbe an einem abgerundeten
// Kasten - das Muster, das DESIGN.md fuer Traeger ohne freie Nutzerfarbe
// ausschliesst und das `impeccable detect` als side-tab meldet. Die Blase
// zeigt ihren Ton jetzt mit dem Zeichen links und der Waschung. Gemessen an
// jedem gezeichneten Element aller Gesundheitsbereiche (Telefon und Desktop)
// und an der Blase: eine einseitige Kante breiter als die Haarlinie (1px-Trenner
// zwischen Werten bleiben erlaubt) ist ein Streifen.
/** Breite einer Rahmenseite in px; ohne Linienstil 0. */
function kante(el, seite, env) {
  const stil = healthCss.value(el, `border-${seite}-style`, { env });
  if (!stil || stil === 'none' || stil === 'hidden') return 0;
  const breite = healthCss.value(el, `border-${seite}-width`, { env }) ?? 'medium';
  return ({ thin: 1, medium: 3, thick: 5 })[breite] ?? px(breite);
}
test('health.css: keine farbige Seitenkante als Zeichen an einem Traeger', async () => {
  const ROUTEN = ['/health', '/health/vitals', '/health/meds', '/health/labs', '/health/activity', '/health/prevention', '/health/nutrition', '/health/cycle'];
  let haarlinien = 0;
  const pruefe = (/** @type {any} */ wurzel, /** @type {any} */ env, /** @type {string} */ wo) => {
    for (const el of [wurzel, ...wurzel.descendants()]) {
      if (!el.getAttribute) continue;
      const links = kante(el, 'left', env);
      const rechts = kante(el, 'right', env);
      if (links === rechts) continue;
      assert.ok(Math.max(links, rechts) <= 1, `${wo}: .${klassen(el).join('.')} traegt eine einseitige Kante von ${Math.max(links, rechts)}px - ein Seitenstreifen`);
      haarlinien += 1;
    }
  };
  for (const route of ROUTEN) {
    for (const env of [PHONE, DESKTOP]) {
      await withHealth({ route, width: env.viewport, answers: zyklusAntworten() }, ({ container }) => pruefe(container, env, `${route} @${env.viewport}`));
    }
  }
  // Die Blase steht neben dem Ring nur mit eigener Aussage; ohne Ring immer.
  const blase = imZyklus(() => markupOf(healthPage.cycleBubbleMarkup(/** @type {any} */ (FRUCHTBAR), null, true)));
  assert.match(blase, /cycle-bubble/, 'Reichweite: die Blase ist gezeichnet');
  for (const env of [PHONE, DESKTOP]) pruefe(parseHtml(blase), env, `Blase @${env.viewport}`);
  assert.ok(haarlinien > 0, 'der Scanner sieht keine einzige einseitige Kante mehr - der Trenner zwischen .cycle-stat__pair-item fehlt, der Test waere blind');
});

// --------------------------------------------------------
// Kalender und Trends nebeneinander, wo es passt (Re-Critique 2026-09-27, C7)
// --------------------------------------------------------
test('Zyklus: Kalender und Trends stehen als Paar, das seine eigene Breite fragt', async () => {
  // `nothing` von lit-html (Symbol.for): so meldet cycleTrendsMarkup() zu wenige Zyklen.
  assert.equal(markupOf(healthPage.cyclePairMarkup('<section class="cycle-cal"></section>', Symbol.for('lit-nothing'))), '<section class="cycle-cal"></section>',
    'ohne Trends kein Paar - eine leere Spalte waere Platz ohne Aussage');
  const geo = healthPage.CYCLE_TREND_CHART;
  for (const [fall, settings] of [['normal', {}], ['schwanger', SCHWANGER()]]) {
    await withHealth({ route: '/health/cycle', width: 1280, answers: zyklusAntworten(settings) }, ({ container }) => {
      const paar = container.querySelector('.cycle-pair');
      assert.ok(paar, `${fall}: das Paar ist gezeichnet`);
      const cols = /** @type {FakeElement} */ (paar.querySelector('.cycle-pair__cols'));
      assert.deepEqual(kinder(cols), ['cycle-cal', 'cycle-trends'], `${fall}: Kalender, dann Trends in den Spalten des Paars`);
      assert.equal(container.querySelectorAll('.cycle-cal').length, 1, `${fall}: kein Kalender ausserhalb des Paars`);

      // Die Trends zeichnen alle in der Trend-Flaeche und nennen ihr
      // Seitenverhaeltnis - panel.css haelt sonst 3:1, im Paar zu flach.
      const svgs = cols.querySelectorAll('.cycle-trends svg');
      assert.ok(svgs.length >= 3, `${fall}: Reichweite - Zykluslaenge, Blutungslast und Temperatur sind gezeichnet (${svgs.length})`);
      for (const svg of svgs) {
        assert.equal(svg.getAttribute('viewBox'), `0 0 ${geo.W} ${geo.H}`, `${fall}: das Diagramm zeichnet in der Trend-Flaeche`);
        assert.match(svg.getAttribute('style') ?? '', new RegExp(`aspect-ratio:\\s*${geo.W}\\s*/\\s*${geo.H}`), `${fall}: das SVG nennt sein Seitenverhaeltnis`);
      }

      // Der Traeger fragt seine eigene Breite, nicht die der Seite.
      assert.equal(healthCss.value(paar, 'container-name', { env: DESKTOP }), 'cycle-pair');
      assert.equal(healthCss.value(paar, 'container-type', { env: DESKTOP }), 'inline-size');
      const spalten = (/** @type {number} */ breite, viewport = 1280) => healthCss.value(cols, 'grid-template-columns', { env: { ...at(DESKTOP, { width: viewport }), containers: { 'cycle-pair': breite } } });
      // Die Schwelle, gemessen: die kleinste Paarbreite mit zwei Spalten.
      const zweispaltig = (/** @type {string | null} */ v) => /minmax\(0,\s*1fr\)$/.test(v ?? '');
      let schwelle = null;
      for (let breite = 300; breite <= 1400; breite += 1) if (zweispaltig(spalten(breite))) { schwelle = breite; break; }
      assert.ok(schwelle, 'die Zweispalte steht in einer Container-Regel des Paars');
      assert.ok(zweispaltig(spalten(schwelle, 390)), 'sie fragt das Paar, nicht die Seite: auch bei 390px Viewport');
      assert.ok(!zweispaltig(spalten(schwelle - 1)), 'darunter bleibt es beim Stapel');
      assert.equal(spalten(schwelle), `${healthCss.value(cols, '--cycle-pair-cal', { env: DESKTOP })} minmax(0, 1fr)`, 'der Kalender behaelt seine Breite, die Trends nehmen den Rest');
      // Mindestmasse: Gitter 472px + Abstand 24px + eine Trendspalte, in der ein
      // Diagramm mindestens 160px hoch steht (Karte und SVG nehmen 72px Innenrand,
      // gemessen). Die erste Fassung (51rem, 3:1) stellte es bei 1440px 92px hoch.
      const chartHeight = (schwelle - 472 - 24 - 72) * (geo.H / geo.W);
      assert.ok(chartHeight >= 160, `Schwelle ${schwelle}px: ein Trenddiagramm stuende im Paar ${chartHeight.toFixed(0)}px hoch`);
      // Die Detailspalte ist hoechstens 968px breit (gemessen bei 1920 und 2560px) -
      // eine hoehere Schwelle bekaeme nie ein Paar.
      assert.ok(schwelle <= 968, `Schwelle ${schwelle}px - die Detailspalte (hoechstens 968px) bekaeme nie ein Paar`);
    });
  }
});

// Die Heute-Karte lag mobil bei y 667 (161px hoch) unter der Navigation (ab
// y 768). Unter 640px steht sie im Markup zwischen Ring und Kennzahlen; seit
// R21 S7 steht schmal die Legende zwischen Ring und Heute-Karte (sie erklaert
// den Ring), breit bleiben beide unter dem Kopfbereich. Gemessen an der
// gezeichneten Reihenfolge (Tab-Folge = Bild) beiderseits der Schwelle, die
// auch die Spaltenform des Kopfbereichs in health.css traegt.
test('R17: die Heute-Karte steht schmal vor den Kennzahlen, breit bleibt sie unter der Legende', async () => {
  for (const breite of [390, 639]) {
    await withHealth({ route: '/health/cycle', width: breite, answers: zyklusAntworten() }, ({ container }) => {
      const hero = /** @type {FakeElement} */ (container.querySelector('.cycle-hero'));
      assert.deepEqual(kinder(hero), ['cycle-ring', 'cycle-legend', 'cycle-today', 'cycle-hero__side'], `${breite}px: Ring, Legende, Heute-Karte, Kennzahlen`);
      assert.equal(container.querySelectorAll('.cycle-ring__legend').length, 1, `${breite}px: die Legende steht nur am Ring, nicht noch einmal darunter`);
      assert.equal(container.querySelectorAll('.cycle-today').length, 1, `${breite}px: die Heute-Karte steht einmal`);
      const env = at(PHONE, { width: breite });
      assert.equal(healthCss.value(hero, 'flex-direction', { env }), 'column', `${breite}px: der Kopfbereich steht als Spalte`);
      assert.equal(healthCss.value(hero.querySelector(':scope > .cycle-today') ?? hero.children[2], 'align-self', { env }), 'stretch', `${breite}px: in der Spalte nimmt die Karte die volle Breite`);
    });
  }
  for (const breite of [640, 1280]) {
    await withHealth({ route: '/health/cycle', width: breite, answers: zyklusAntworten() }, ({ container }) => {
      const hero = /** @type {FakeElement} */ (container.querySelector('.cycle-hero'));
      assert.deepEqual(kinder(hero), ['cycle-ring', 'cycle-hero__side'], `${breite}px: im Kopfbereich nur Ring und Kennzahlen`);
      assert.deepEqual([hero.nextElementSibling, hero.nextElementSibling?.nextElementSibling].map((e) => klassen(e)[0]), ['cycle-legend', 'cycle-today'],
        `${breite}px: darunter die Legende, dann die Heute-Karte`);
      assert.equal(container.querySelectorAll('.cycle-ring__legend').length, 1, `${breite}px: die Legende steht einmal`);
      const env = at(DESKTOP, { width: breite });
      assert.notEqual(healthCss.value(hero, 'flex-direction', { env }), 'column', `${breite}px: der Kopfbereich steht als Zeile`);
      // R21 S7: "Tag 7" lag ab 640px 5px auf der Kennzahlkarte - neben den
      // Kennzahlen hat der Ring Rand fuer die Tagesmarke.
      const ring = hero.children[0];
      for (const seite of ['left', 'right']) {
        assert.equal(healthCss.value(ring, `margin-${seite}`, { env }), token('--space-4'), `${breite}px: margin-${seite} des Rings`);
      }
    });
  }
});

// R21 S7 / R24 (G5 P2-2): der Kopf des Bereichs war ein weisser eckiger
// Balken; er steht ohne eigene Flaeche in der Buehne (test:health-nav "R24 G5 P2-2").
test('R21 S7: der Bereichskopf des Zyklus hat keine eigene Flaeche', async () => {
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklusAntworten() }, ({ doc }) => {
    const kopf = doc.querySelector('.health-split > .split-view__detail .split-view__detail-head');
    assert.ok(kopf, 'Reichweite: der Bereichskopf ist gezeichnet');
    // Die Regel gilt, sobald die Modulflaeche zweispaltig steht (@container module-surface).
    assert.equal(healthCss.value(kopf, 'background-color', { env: { ...DESKTOP, containers: { 'module-surface': 1280 } } }), 'transparent');
  });
});

/* ZWEI KNOEPFE, ZWEI AUFGABEN (Critique R21, a5). "+ Periode" und "Periode
 * gestartet" lasen sich wie dieselbe Handlung. "Periode gestartet" neben
 * "Heute" erfasst heute mit einem Tipp; der Dialog hinter dem FAB ist fuer
 * Daten - also heisst er "Periode nachtragen", als Aktion und als Titel. */
test('Zyklus: "Periode nachtragen" steht am Verlauf und im Leerzustand, die Heute-Aktion bleibt der eine Tipp (Critique R21, R22 D12)', async () => {
  const deCycle = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8')).health.cycle;
  assert.equal(deCycle.add, 'Periode nachtragen');
  assert.equal(deCycle.period.add, deCycle.add, 'Knopf und Dialogtitel sagen dasselbe');
  assert.notEqual(deCycle.add, deCycle.today.startPeriod, 'und etwas anderes als die Heute-Aktion');
  for (const [fall, answers, wo, ton] of /** @type {Array<[string, Record<string, unknown>, string, string]>} */ ([['Verlauf', zyklusAntworten(), '.cycle-history', 'btn--ghost'], ['Leerzustand', LEER, '.empty-state', 'btn--secondary']])) {
    await withHealth({ route: '/health/cycle', width: 1280, answers }, async ({ container, doc, opened }) => {
      // R22 D12: kein „+ Periode" im Kopf - es stand neben "Periode gestartet".
      // Seit R24 (E9) traegt der FAB den Tag („+ Tag"), nie das Nachtragen.
      const fab = doc.querySelector('#health-fab');
      assert.equal(fab?.getAttribute('data-dock-label'), 'newLabel.healthCycle', `${fall}: der FAB heisst "+ Tag"`);
      fab.click();
      await new Promise((r) => setTimeout(r, 0));
      assert.ok(zuletzt(opened)?.title.startsWith('health.cycle.dayLog.title'), `${fall}: der FAB oeffnet den Tag, nicht das Nachtragen (${zuletzt(opened)?.title})`);

      const knoepfe = container.querySelectorAll('[data-action="cycle-add-period"]');
      assert.equal(knoepfe.length, 1, `${fall}: das Nachtragen steht genau einmal`);
      const knopf = knoepfe[0];
      assert.ok(knopf.closest(wo), `${fall}: es steht in ${wo}`);
      assert.ok(klassen(knopf).includes(ton), `${fall}: als ${ton} - nie zwei Primaere in einer Ansicht`);
      assert.equal(knopf.textContent.trim(), 'health.cycle.add');
      assert.ok(knopf.querySelector('[data-lucide="plus"]'), `${fall}: mit dem Plus`);
      knopf.click();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(zuletzt(opened)?.title, 'health.cycle.period.add', `${fall}: der Knopf oeffnet das Nachtragen`);
    });
  }
  await withHealth({ route: '/health/cycle', width: 1280, access: 'read', answers: LEER }, ({ container }) => {
    assert.equal(container.querySelectorAll('[data-action="cycle-add-period"]').length, 0, 'ohne Schreibrecht kein Nachtragen im Leerzustand');
  });
});

/* DER ZYKLUS-DIALOG SPRICHT DIE SPRACHE DER APP. Native Checkboxen zwischen
 * Zahlenfeldern ohne Einheit, und der Hinweis "Leer lassen = automatisch"
 * stand unter "Fruchtbares Fenster anzeigen" statt unter den Feldern, die er
 * meint. Jetzt: Zahlenfeld mit "Tage" dahinter (form-composite wie der
 * Messwert), der Hinweis direkt unter Zyklus- und Periodenlaenge, An/Aus als
 * Schalterzeilen (formSwitchRowHtml) wie im Mitglieder-Dialog. */
test('R21: der Zyklus-Dialog traegt Schalter, die Einheit Tage und den Hinweis an seinen Feldern', async () => {
  const { formSwitchRowHtml } = await import('../public/components/toggle-row.ts');
  // Die Bauart der Schalterzeile, aus ihrem Bauer gelesen statt abgeschrieben.
  const schalter = parseHtml(formSwitchRowHtml({ label: 'L', attrs: { id: 'probe' } })).querySelector('#probe');
  const bauart = (/** @type {any} */ el) => { const pfad = []; for (let n = el; n && n.getAttribute; n = n.parentElement) pfad.push(`${n.tagName}.${klassen(n).join('.')}|${n.getAttribute('type') ?? ''}|${n.getAttribute('role') ?? ''}`); return pfad; };
  const muster = bauart(schalter).slice(0, -1);
  const dialog = einstellungsDialog();
  assert.equal(dialog.querySelectorAll('.cycle-toggle').length, 0, 'keine nativen Haken-Zeilen mehr');
  for (const id of ['cs-fertility', 'cs-perimenopause', 'cs-show-pms', 'cs-remind-log', 'cs-pregnancy']) {
    const feld = dialog.querySelector(`#${id}`);
    assert.ok(feld, `${id} ist gezeichnet`);
    assert.deepEqual(bauart(feld).slice(0, muster.length), muster, `${id} ist eine Schalterzeile`);
  }
  for (const id of ['cs-cycle', 'cs-period', 'cs-luteal']) {
    const feld = dialog.querySelector(`#${id}`);
    assert.equal(feld?.getAttribute('type'), 'number', `${id} ist ein Zahlenfeld`);
    const einheit = feld.parentElement?.querySelector('.form-composite__unit');
    assert.ok(klassen(feld.parentElement).includes('form-composite'), `${id} steht in der Feldgruppe mit Einheit`);
    assert.equal(einheit?.textContent.trim(), 'health.cycle.settings.daysUnit', `${id} traegt die Einheit Tage`);
    assert.ok((feld.getAttribute('aria-describedby') ?? '').split(/\s+/).includes(/** @type {string} */ (einheit.getAttribute('id'))), `${id}: die Einheit beschreibt das Feld`);
  }
  const folge = [dialog, ...dialog.descendants()];
  const stelle = (/** @type {string} */ id) => folge.findIndex((n) => n.getAttribute?.('id') === id);
  assert.ok(stelle('cs-auto-hint') > 0, 'Reichweite: der Hinweis ist gezeichnet');
  assert.ok(stelle('cs-period') < stelle('cs-auto-hint') && stelle('cs-auto-hint') < stelle('cs-luteal'),
    'der Hinweis steht zwischen Perioden- und Lutealphasenlaenge - unter den Feldern, die er meint');
});

/* DER ZYKLUS-TIPP IST EIN LINK (R21). Er stand als Satz mit zwei Links aus
 * einem Locale-String mit rohem HTML, und der erste fuehrte in ein
 * aufgeloestes Blatt (Kalender > Feed-Abos); der Zyklus-Feed steht seit R14 im
 * Gesundheitsblatt. Jetzt ein Link mit eigenem Text dorthin. */
test('R21: der Zyklus-Tipp ist ein Link in den Zyklus-Feed, kein HTML aus dem Locale', async () => {
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklusAntworten() }, ({ container }) => {
    const links = container.querySelectorAll('a[data-cycle-feed-link]');
    assert.equal(links.length, 1, 'der Tipp ist genau ein Link');
    assert.equal(links[0].getAttribute('href'), '/settings/modules/health?section=feed-cycle');
    assert.ok(klassen(links[0]).includes('cycle-discovery-hint__link'));
    assert.equal(links[0].textContent.trim(), 'health.cycle.feedLink', 'mit eigenem Text');
    assert.ok(!container.textContent.includes('health.cycle.discoveryHint'), 'kein Locale-HTML mehr');
  });
  const deLocale = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  assert.equal(deLocale.health.cycle.discoveryHint, undefined);
  assert.ok(deLocale.health.cycle.feedLink && !/</.test(deLocale.health.cycle.feedLink));
});

// R21 D7: `?open=settings` oeffnet die Einstellungen - der Weg aus dem
// Gesundheitsblatt der Einstellungen. Der Parameter verlaesst die Adresse vor
// dem Dialog, ohne eigenen Eintrag; nur in der eigenen, beschreibbaren Ansicht.
test('R21 D7: /health/cycle?open=settings oeffnet die Zyklus-Einstellungen', async () => {
  const einstellungen = (/** @type {any[]} */ opened) => opened.filter((o) => o.title === 'health.cycle.settings.title').length;
  for (const [route, pfad] of [['/health/cycle?open=settings', '/health/cycle'], ['/health/cycle?x=1&open=settings', '/health/cycle?x=1']]) {
    await withHealth({ route, width: 1280, answers: zyklusAntworten() }, ({ opened, stage }) => {
      assert.equal(einstellungen(opened), 1, `${route}: der Dialog ist offen`);
      assert.equal(stage.window.history.state?.path, pfad, `${route}: der Parameter hat die Adresse verlassen`);
    });
  }
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklusAntworten() }, ({ opened }) => {
    assert.equal(einstellungen(opened), 0, 'ohne Parameter kein Dialog');
  });
  await withHealth({ route: '/health/cycle?open=settings', width: 1280, access: 'read', answers: zyklusAntworten() }, ({ opened, stage }) => {
    assert.equal(einstellungen(opened), 0, 'ohne Schreibrecht kein Dialog');
    assert.equal(stage.window.history.state?.path, '/health/cycle', 'der Parameter geht trotzdem');
  });
});

// --------------------------------------------------------
// Der Aufklapper der Trends als Template (Phase 4, Schritt 2c)
// --------------------------------------------------------
// cycle-trends.ts zeichnet seine Details mit advancedSectionTemplate()
// (ui-parts.ts), dem Zwilling von advancedSection() aus components/modal/.
// Der Golden Master sieht die Trends-Details nicht (kein Zustand mit genug
// Zyklen); diese Probe haelt die beiden Schreibweisen gleich - jede Variante
// gegen das echte Original, nicht gegen den Stub des Testladers.
test('2c: advancedSectionTemplate zeichnet dasselbe wie advancedSection (components/modal/advanced-section.ts)', async () => {
  const { advancedSection } = await import('../public/components/modal/advanced-section.ts');
  const { advancedSectionTemplate } = await import('../public/pages/health/ui-parts.ts');
  const { parseHtml } = await import('./fake-dom.js');
  // Leerraum am Rand eines Textes zeigt der Browser nicht (Block-Elemente); er faellt hier weg.
  const norm = (/** @type {string} */ markup) => parseHtml(`<div>${markup}</div>`).children[0].innerHTML.replace(/>\s+/g, '>').replace(/\s+</g, '<');
  const faelle = /** @type {Array<[string, { label?: string, open?: boolean, hint?: string }]>} */ ([
    ['ohne Optionen', {}],
    ['mit Label', { label: 'Details & <mehr>' }],
    ['offen', { label: 'Details', open: true }],
    ['mit Hinweis', { label: 'Details', hint: 'Muster "und" Verlauf' }],
    ['offen mit Hinweis', { open: true, hint: 'Hinweis' }],
  ]);
  for (const [fall, optionen] of faelle) {
    const original = norm(advancedSection('Inhalt', optionen));
    assert.match(original, /form-advanced/, `${fall}: das Original ist gezeichnet`);
    assert.equal(norm(markupOf(advancedSectionTemplate('Inhalt', optionen))), original, fall);
  }
});
