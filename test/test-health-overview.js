/**
 * Modul: Übersichts-/Export-Logik-Test
 * Zweck: Reine Funktionen des Übersicht-Tabs — upcomingDoses() (heute noch offene
 *        Zeitfenster) und computeAdherenceStreak() (Einnahme-Serie) — sowie die
 *        server-seitige CSV-Serialisierung (health-export.js: Escaping, Header,
 *        Analyt-Flattening). DOM-frei.
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-health-overview.js
 */
import assert from 'node:assert/strict';
import { markupOf } from './lit-markup.js';
import test from 'node:test';

const { upcomingDoses, computeAdherenceStreak } = await import('../public/utils/health-overview.ts');
const {
  csvCell, toCsv, vitalsToCsv, activitiesToCsv, labsToCsv, medLogsToCsv,
} = await import('../server/services/health-export.js');

// Tägliche Einnahmepläne (days_mask null = jeden Tag).
const dailyAt = (id, time) => ({ id, medication_id: 1, time_of_day: time, days_mask: null, active: 1, dose_qty: 1 });
const TODAY = '2026-07-01'; // Mittwoch

// --------------------------------------------------------
// upcomingDoses
// --------------------------------------------------------

test('upcomingDoses: nur Zeitfenster ab nowTime, chronologisch', () => {
  const schedules = [dailyAt(1, '08:00'), dailyAt(2, '20:00')];
  const up = upcomingDoses(schedules, [], { today: TODAY, nowTime: '12:00' });
  assert.equal(up.length, 1);
  assert.equal(up[0].time, '20:00');
});

test('upcomingDoses: bereits genommene/übersprungene Dosen fallen raus', () => {
  const schedules = [dailyAt(1, '08:00'), dailyAt(2, '20:00')];
  const logs = [{ schedule_id: 1, scheduled_at: `${TODAY}T08:00`, status: 'taken' }];
  const up = upcomingDoses(schedules, logs, { today: TODAY, nowTime: '07:00' });
  assert.deepEqual(up.map((d) => d.time), ['20:00']);
});

test('upcomingDoses: pending-Log bleibt offen; limit greift', () => {
  const schedules = [dailyAt(1, '08:00'), dailyAt(2, '12:00'), dailyAt(3, '20:00')];
  const logs = [{ schedule_id: 1, scheduled_at: `${TODAY}T08:00`, status: 'pending' }];
  const up = upcomingDoses(schedules, logs, { today: TODAY, nowTime: '00:00', limit: 2 });
  assert.equal(up.length, 2);
  assert.deepEqual(up.map((d) => d.time), ['08:00', '12:00']);
});

test('upcomingDoses: ohne today leer', () => {
  assert.deepEqual(upcomingDoses([dailyAt(1, '08:00')], [], {}), []);
});

// --------------------------------------------------------
// computeAdherenceStreak
// --------------------------------------------------------

const takenOn = (day) => ({ schedule_id: 1, scheduled_at: `${day}T08:00`, status: 'taken' });

test('computeAdherenceStreak: aufeinanderfolgende volle Tage zählen', () => {
  const schedules = [dailyAt(1, '08:00')];
  const logs = [takenOn('2026-07-01'), takenOn('2026-06-30'), takenOn('2026-06-29')];
  assert.equal(computeAdherenceStreak(schedules, logs, { today: TODAY }), 3);
});

test('computeAdherenceStreak: vergangener offener Tag beendet die Serie', () => {
  const schedules = [dailyAt(1, '08:00')];
  // 06-30 fehlt → Serie bricht dort ab, nur heute zählt.
  const logs = [takenOn('2026-07-01'), takenOn('2026-06-29')];
  assert.equal(computeAdherenceStreak(schedules, logs, { today: TODAY }), 1);
});

test('computeAdherenceStreak: heute noch offen bricht Serie nicht', () => {
  const schedules = [dailyAt(1, '08:00')];
  // heute keine Einnahme, aber gestern/vorgestern voll → Serie = 2.
  const logs = [takenOn('2026-06-30'), takenOn('2026-06-29')];
  assert.equal(computeAdherenceStreak(schedules, logs, { today: TODAY }), 2);
});

test('computeAdherenceStreak: keine Logs → 0', () => {
  assert.equal(computeAdherenceStreak([dailyAt(1, '08:00')], [], { today: TODAY }), 0);
});

// --------------------------------------------------------
// CSV-Serialisierung (health-export.js)
// --------------------------------------------------------

test('csvCell: quotet, verdoppelt Anführungszeichen, entschärft Formel-Injection', () => {
  assert.equal(csvCell('abc'), '"abc"');
  assert.equal(csvCell('a"b'), '"a""b"');
  assert.equal(csvCell('=SUM(A1)'), `"'=SUM(A1)"`);
  assert.equal(csvCell('+49'), `"'+49"`);
  assert.equal(csvCell(null), '""');
  assert.equal(csvCell(undefined), '""');
  assert.equal(csvCell(120), '"120"');
});

test('toCsv: Header + Zeilen, nur Header ohne Zeilen', () => {
  assert.equal(toCsv(['a', 'b'], []), '"a","b"');
  assert.equal(toCsv(['a', 'b'], [[1, 2]]), '"a","b"\n"1","2"');
});

test('vitalsToCsv: Header-Reihenfolge + Werte', () => {
  const csv = vitalsToCsv([{
    measured_at: '2026-06-01T08:00', type: 'bp', value_num: 120, value_num2: 80,
    value_num3: 60, unit: 'mmHg', note: 'ok', visibility: 'private',
  }]);
  const [head, row] = csv.split('\n');
  assert.equal(head, '"measured_at","type","value_num","value_num2","value_num3","unit","note","visibility"');
  assert.ok(row.startsWith('"2026-06-01T08:00","bp","120","80","60","mmHg","ok","private"'));
});

test('activitiesToCsv: Header + Zeile', () => {
  const csv = activitiesToCsv([{
    performed_at: '2026-07-01T07:00', type: 'running', duration_min: 30,
    distance_km: 5, intensity: 'hoch', calories: 300, note: '', visibility: 'family',
  }]);
  const [head, row] = csv.split('\n');
  assert.equal(head, '"performed_at","type","duration_min","distance_km","intensity","calories","note","visibility"');
  assert.ok(row.includes('"running"') && row.includes('"5"'));
});

test('labsToCsv: eine Zeile je Analyt; Befund ohne Analyten → eine Kopfzeile', () => {
  const csv = labsToCsv([
    {
      report_date: '2026-06-01', lab_name: 'Labor A', visibility: 'private', note: '',
      results: [
        { analyte: 'Hb', value_num: 14, unit: 'g/dL', ref_low: 13, ref_high: 17, flag: 'normal' },
        { analyte: 'Glc', value_num: 110, unit: 'mg/dL', ref_low: 70, ref_high: 100, flag: 'high' },
      ],
    },
    { report_date: '2026-05-01', lab_name: 'Labor B', visibility: 'family', note: 'leer', results: [] },
  ]);
  const lines = csv.split('\n');
  assert.equal(lines[0], '"report_date","lab_name","analyte","value_num","unit","ref_low","ref_high","flag","visibility","note"');
  assert.equal(lines.length, 4); // Header + 2 Analyten + 1 leerer Befund
  assert.ok(lines[1].includes('"Hb"') && lines[1].includes('"Labor A"'));
  assert.ok(lines[3].startsWith('"2026-05-01","Labor B","","","","","","","family","leer"'));
});

test('medLogsToCsv: Header + medication_name', () => {
  const csv = medLogsToCsv([{
    scheduled_at: '2026-07-01T08:00', medication_name: 'Aspirin', status: 'taken',
    taken_at: '2026-07-01T08:05', dose_qty: 1, note: '',
  }]);
  const [head, row] = csv.split('\n');
  assert.equal(head, '"scheduled_at","medication","status","taken_at","dose_qty","note"');
  assert.ok(row.includes('"Aspirin"') && row.includes('"taken"'));
});

// ---------------------------------------------------------------------------
// Critique R17: Abstand vor dem Vitalwerte-Band, und der Name in der Dosiszeile
// ---------------------------------------------------------------------------
test('R17: das Vitalwerte-Band bringt seinen Abstand selbst mit - welche Spalte auch die hoechste ist', async () => {
  // Der Abstand zwischen den Karten ist ihr margin-bottom; vor einem
  // Spaltenumbruch wird er abgeschnitten. War eine vordere Spalte die
  // hoechste, begann das Band 0px unter ihr („Einnahmetreue" endet y=433,
  // „Letzte Vitalwerte" beginnt y=433). Gemessen an der gezeichneten
  // Uebersicht: die Karte vor dem Band gibt ihren Abstand ab, das Band bringt
  // ihn selbst mit - die Summe bleibt der eine Kartenabstand.
  const { __test: h } = await import('../public/pages/health/index.ts');
  const { installMiniDom } = await import('./mini-dom.js');
  const { parseHtml, select } = await import('./fake-dom.js');
  const { sheet, token, px, hasState, DESKTOP } = await import('./css-cascade.js');
  const abraeumen = installMiniDom();
  h.setViewStateForTest('overview', { vitals: [{ id: 1, type: 'weight', value_num: 70, unit: 'kg', measured_at: '2026-10-05T07:00' }] });
  try {
    const karten = select(parseHtml(markupOf(h.overviewGridMarkup({ phone: false }))), '.health-overview__card');
    const band = karten.find((k) => k.classList.contains('health-overview__card--vitals'));
    assert.ok(band, 'Vorbedingung: das Band ist gezeichnet');
    const vor = karten[karten.indexOf(band) - 1];
    assert.ok(vor && vor.nextElementSibling === band, 'Vorbedingung: eine Karte steht direkt davor');
    const css = sheet('health.css');
    const q = { env: DESKTOP, state: hasState() };
    const abstand = px(token('--space-4'));
    assert.equal(css.value(band, 'column-span', q), 'all', 'das Band ueberspannt die Spalten');
    for (const k of karten.filter((k) => k !== vor && k !== band)) assert.equal(px(css.value(k, 'margin-bottom', q)), abstand, 'der Kartenabstand ist ein margin-bottom');
    assert.equal(px(css.value(vor, 'margin-bottom', q)), 0, 'die Karte vor dem Band gibt ihren (mal abgeschnittenen, mal gezaehlten) Abstand ab');
    assert.equal(px(css.value(band, 'margin-top', q)), abstand, 'das Band traegt den regulaeren Abschnittsabstand selbst');
  } finally {
    h.setViewStateForTest('overview', { vitals: [] });
    abraeumen();
  }
});

test('R17: schmal bekommt der Medikamentenname die Zeile, die Aktionen stehen darunter', async () => {
  // Seit R24 (E10) traegt die Zeile mit Abhak-Ring keinen Knopf mit Wort mehr
  // und bleibt eine Zeile; der Umbruch gilt nur noch der Zeile OHNE Ring (die
  // Bedarfszeile einer fremden Person).
  const { __test: h } = await import('../public/pages/health/index.ts');
  const { installMiniDom } = await import('./mini-dom.js');
  const { parseHtml, select } = await import('./fake-dom.js');
  const { sheet, DESKTOP } = await import('./css-cascade.js');
  const abraeumen = installMiniDom();
  h.setViewStateForTest('meds', { meId: 1, personId: 2 });
  try {
    const med = /** @type {Parameters<typeof h.prnRowMarkup>[0]} */ ({ id: 9, name: 'Ibuprofen', active: 1, prn: 1 });
    const zeile = /** @param {string} html */ (html) => select(parseHtml(html), 'li.health-dose')[0];
    const ohneRing = zeile(markupOf(h.prnRowMarkup(med, 'meds', false)));
    const mitRing = zeile(markupOf(h.dueRowMarkup(/** @type {Parameters<typeof h.dueRowMarkup>[0]} */ ({ medicationId: 9, scheduleId: 2, scheduledAt: '2026-06-15T08:00', time: '08:00', dose_qty: 1 }), med, null)));
    assert.ok(ohneRing && !ohneRing.classList.contains('health-dose--check'), 'Vorbedingung: eine Zeile ohne Ring');
    assert.ok(mitRing?.classList.contains('health-dose--check'), 'Vorbedingung: eine Zeile mit Ring');
    const css = sheet('health.css');
    const schmal = { env: { ...DESKTOP, containers: { 'list-rows': 400 } } };
    const breit = { env: { ...DESKTOP, containers: { 'list-rows': 600 } } };
    assert.equal(css.value(ohneRing, 'flex-wrap', schmal), 'wrap', 'nur diese Zeile, nur schmal, bricht um');
    const name = /** @type {import('./fake-dom.js').FakeElement} */ (ohneRing.querySelector('.health-dose__name'));
    assert.equal(css.value(name, 'flex', schmal), '1 0 100%', 'der Name nimmt die ganze erste Zeile (vorher 81px, Bruch mitten im Wort)');
    assert.equal(css.value(name, 'order', schmal), '-1', 'vor der Uhrzeit - Uhrzeit und Aktionen teilen die zweite Zeile');
    // Die Bedarfszeile fuehrt eine Statusangabe und bricht schon bis 32rem um (R22).
    const mittel = { env: { ...DESKTOP, containers: { 'list-rows': 480 } } };
    assert.equal(css.value(ohneRing, 'flex-wrap', mittel), 'wrap', 'bis 32rem bricht die Bedarfszeile um');
    assert.equal(css.value(name, 'order', mittel), '-1', 'und ihr Name steht vorn');
    // Die geteilte Zeile bleibt nowrap: breit und mit Ring bricht nichts um.
    assert.notEqual(css.value(ohneRing, 'flex-wrap', breit), 'wrap', 'breit (ueber jeder Stufe der Liste) bricht die Dosiszeile nicht um');
    assert.notEqual(css.value(mitRing, 'flex-wrap', schmal), 'wrap', 'die Zeile mit Ring bleibt eine Zeile');
    assert.notEqual(css.value(/** @type {import('./fake-dom.js').FakeElement} */ (mitRing.querySelector('.health-dose__name')), 'order', schmal), '-1');
  } finally {
    h.setViewStateForTest('meds', { meId: null, personId: null });
    abraeumen();
  }
});

// --------------------------------------------------------
// Ladewellen der Uebersicht (Critique R18)
//
// Gemessen am gedrosselten Telefon lud die Uebersicht in sechs Wellen:
// Mitglieder, dann Vitalwerte + Medikamente, dann Zyklus-Perioden + -Logs, dann
// Zyklus-Einstellungen, dann je Medikament Plaene + Logs. Was nicht voneinander
// abhaengt, steht jetzt in EINER Welle. Hier laeuft das echte Laden der
// Uebersicht (reloadOverview(), views/overview.ts) gegen eine `api`, die erst
// antwortet, wenn der Test es sagt - so ist sichtbar, welche Abrufe
// gleichzeitig offen sind.
// --------------------------------------------------------

const { __test: healthHelpers } = await import('../public/pages/health/index.ts');
const { maybeMountOverview, reloadOverview } = await import('../public/pages/health/views/overview.ts');
const { overview: overviewState } = await import('../public/pages/health/views/overview-model.ts');
const { healthState } = await import('../public/pages/health/state.ts');
const { deleteRowWithUndo } = await import('../public/pages/health/undo-delete.ts');
const { todayKey, addLocalDays } = await import('../public/shared/date.ts');
const { stage } = await import('./overview-harness/stage.js');

/** @typedef {{ path: string, resolve: (value: unknown) => void, reject: (reason: unknown) => void }} OpenReq */
/** @typedef {{ restore: () => unknown }} UndoHandle */
/** @typedef {{ __apiStub?: unknown, __undoStub?: (o: UndoHandle) => void }} StubGlobal */

/** Eine `api`, deren GETs offen bleiben, bis der Test antwortet. */
function offeneApi() {
  /** @type {OpenReq[]} */
  const open = [];
  const saved = /** @type {StubGlobal} */ (globalThis).__apiStub;
  /** @type {StubGlobal} */ (globalThis).__apiStub = { get: /** @param {string} path */ (path) => new Promise((resolve, reject) => { open.push({ path, resolve, reject }); }) };
  return { open, restore: () => { if (saved === undefined) delete /** @type {StubGlobal} */ (globalThis).__apiStub; else /** @type {StubGlobal} */ (globalThis).__apiStub = saved; } };
}

/** Eine Welle = alles, was offen ist, sobald der Code nicht mehr weiterkommt. */
const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

/**
 * @param {{ cycleEnabled: boolean, personId: number, meId: number, meds?: Array<Record<string, unknown>> }} opts
 */
async function loadOverviewHarness({ cycleEnabled, personId, meId, meds = [] }) {
  const api = offeneApi();
  healthHelpers.setViewStateForTest('overview', { root: null, personId, meId, vitals: null, meds: null, cyclePeriods: null, cycleLogs: null, cycleSettings: undefined, error: false });
  const cycleBefore = healthState.cycleEnabled;
  healthState.cycleEnabled = cycleEnabled;
  // reloadOverview() faengt einen Fehler in `overview.error` und meldet ihn.
  const errorBefore = console.error;
  /** @type {unknown[][]} */
  const gemeldet = [];
  console.error = (...args) => { gemeldet.push(args); };
  const done = reloadOverview().finally(() => { console.error = errorBefore; healthState.cycleEnabled = cycleBefore; api.restore(); });
  const answer = /** @param {(req: OpenReq) => void} [pick] */ (pick) => {
    for (const req of api.open.splice(0)) {
      if (req.path.includes('/medications?') || req.path === '/health/medications') req.resolve({ data: meds });
      else if (pick) pick(req);
      else req.resolve({ data: req.path === '/health/cycle/settings' ? {} : [] });
    }
  };
  // FRIST IM TEST SELBST: braucht der Code mehr Wellen, als der Fall
  // beantwortet (der Stand vor R18), bliebe `done` fuer immer offen und die
  // Suite hinge, statt rot zu werden.
  const finished = () => {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`die Uebersicht wartet noch auf: ${paths(api.open).join(', ')}`)), 500);
    });
    return Promise.race([done, late]).finally(() => clearTimeout(timer));
  };
  return { open: api.open, overview: overviewState, finished, settle, answer, gemeldet };
}

const paths = /** @param {OpenReq[]} open */ (open) => open.map((req) => req.path.replace(/\?.*$/, '')).sort();

test('overview: vitals, medications and all three cycle requests are one wave', async (t) => {
  // Kurz nach Mitternacht im Haushalt (Berlin), in UTC noch der Vortag: das
  // Fenster endet am Ende des HAUSHALTStags, nicht des UTC-Tags.
  const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
  setDisplayTimeZone('Europe/Berlin');
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-06T22:30:00Z') });
  t.after(() => setDisplayTimeZone(null));
  assert.equal(todayKey(), '2026-10-07', 'Vorbedingung: der Haushaltstag ist der 7.');
  const h = await loadOverviewHarness({ cycleEnabled: true, personId: 4, meId: 4, meds: [{ id: 9 }] });
  await h.settle();

  assert.deepEqual(paths(h.open), [
    '/health/cycle/logs', '/health/cycle/periods', '/health/cycle/settings',
    '/health/medications', '/health/vitals',
  ], 'fuenf Abrufe gleichzeitig offen, keiner wartet auf einen anderen');

  // KEINE ZWEITE WELLE JE MEDIKAMENT (R23 S11, N+1): die Liste bringt Plaene
  // und Eintraege mit (`include=schedules,logs`). Vorher folgten ihr je
  // Medikament zwei Anfragen - der Einstieg schickte 27.
  const medsReq = /** @type {OpenReq} */ (h.open.find((req) => req.path.startsWith('/health/medications')));
  assert.match(medsReq.path, /[?&]include=schedules,logs(&|$)/);
  assert.ok(medsReq.path.endsWith('&logs_to=2026-10-07T23:59'), `bis zum Ende des Haushaltstags: ${medsReq.path}`);
  assert.match(medsReq.path, /[?&]logs_from=\d{4}-\d{2}-\d{2}T00:00&/);
  h.answer();
  await h.settle();
  assert.deepEqual(paths(h.open), [], 'nach der einen Welle ist nichts mehr offen');
  await h.finished();
  assert.deepEqual(h.overview.cycleSettings, {});
  assert.equal(h.overview.error, false);
});

test('overview: each medication keeps its own log window from the bundled answer', async () => {
  const today = todayKey();
  const meds = [
    { id: 9, logs: [{ id: 1, scheduled_at: `${today}T08:00` }, { id: 2, scheduled_at: `${addLocalDays(today, -200)}T08:00` }], schedules: [{ id: 5 }] },
    { id: 10, prn: 1, min_interval_hours: 600, logs: [{ id: 3, taken_at: `${addLocalDays(today, -1)}T10:00` }] },
  ];
  const h = await loadOverviewHarness({ cycleEnabled: false, personId: 4, meId: 4, meds });
  await h.settle();
  h.answer();
  await h.finished();
  // Was vor dem Fenster des Medikaments liegt, faellt - der Rest bleibt je Medikament.
  assert.deepEqual(h.overview.logsByMed[9].map((row) => row.id), [1]);
  assert.deepEqual(h.overview.logsByMed[10].map((row) => row.id), [3]);
  assert.deepEqual(h.overview.schedulesByMed[9].map((row) => row.id), [5]);
  assert.deepEqual(h.overview.schedulesByMed[10], []);
  assert.equal('logs' in h.overview.meds[0], false, 'die Liste traegt die Zusaetze nicht weiter');
});

// R23 S11 (Rest aus S4): ein geloeschter Dosis-Eintrag stand fuer die Dauer
// der Loeschfrist weiter in der Uebersicht - reloadMedViews zeichnet sie neu,
// und der Server kennt den Eintrag noch. Die Frist beginnt hier wie beim
// Loeschen im Bereich (deleteRowWithUndo) und endet mit ihrem restore().
test('overview: a dose entry in its undo window is left out like in the meds area', async () => {
  const today = todayKey();
  const meds = [{ id: 9, logs: [{ id: 1, scheduled_at: `${today}T08:00` }, { id: 2, scheduled_at: `${today}T07:00` }], schedules: [] }];
  let frist = /** @type {UndoHandle | null} */ (null);
  /** @type {StubGlobal} */ (globalThis).__undoStub = (o) => { frist = o; };
  try {
    deleteRowWithUndo({ area: 'medLogs', id: 2, path: '/health/logs/2', message: 'm', reload: () => {}, errorKey: 'e' });
    assert.ok(frist, 'Vorbedingung: die Loeschfrist laeuft');
    const h = await loadOverviewHarness({ cycleEnabled: false, personId: 4, meId: 4, meds });
    await h.settle();
    h.answer();
    await h.finished();
    assert.deepEqual(h.overview.logsByMed[9].map((row) => row.id), [1], 'in der Frist fehlt der Eintrag');
    await frist.restore();
    const danach = await loadOverviewHarness({ cycleEnabled: false, personId: 4, meId: 4, meds });
    await danach.settle();
    danach.answer();
    await danach.finished();
    assert.deepEqual(danach.overview.logsByMed[9].map((row) => row.id).sort(), [1, 2], 'nach der Frist steht er wieder');
  } finally {
    delete /** @type {StubGlobal} */ (globalThis).__undoStub;
  }
});

test('overview: the cycle rule still decides what is requested at all', async () => {
  const off = await loadOverviewHarness({ cycleEnabled: false, personId: 4, meId: 4 });
  await off.settle();
  assert.deepEqual(paths(off.open), ['/health/medications', '/health/vitals'], 'Zyklus abgewaehlt: kein Zyklus-Abruf');
  off.answer();
  await off.finished();
  assert.deepEqual([off.overview.cyclePeriods, off.overview.cycleLogs, off.overview.cycleSettings], [[], [], null]);

  const other = await loadOverviewHarness({ cycleEnabled: true, personId: 5, meId: 4 });
  await other.settle();
  assert.deepEqual(paths(other.open), ['/health/cycle/logs', '/health/cycle/periods', '/health/medications', '/health/vitals'],
    'fremde Person: die privaten Einstellungen werden nicht angefragt');
  assert.ok(other.open.every((req) => /\?user_id=5(&|$)/.test(req.path)));
  other.answer();
  await other.finished();
  assert.equal(other.overview.cycleSettings, null);
});

test('overview: failing cycle settings stay harmless, any other failure aborts the load', async () => {
  const soft = await loadOverviewHarness({ cycleEnabled: true, personId: 4, meId: 4 });
  await soft.settle();
  soft.answer((req) => (req.path === '/health/cycle/settings' ? req.reject(new Error('500')) : req.resolve({ data: [] })));
  await soft.finished();
  assert.deepEqual(soft.overview.cycleSettings, {});
  assert.equal(soft.overview.error, false);

  const hard = await loadOverviewHarness({ cycleEnabled: true, personId: 4, meId: 4 });
  await hard.settle();
  hard.answer((req) => (req.path.startsWith('/health/cycle/periods') ? req.reject(new Error('403')) : req.resolve({ data: [] })));
  await hard.finished();
  assert.match(String(hard.overview.error?.message), /403/, 'das Laden bricht ab');
  assert.equal(hard.overview.cycleSettings, undefined, 'nichts aus der abgebrochenen Welle uebernommen');
  assert.equal(hard.gemeldet.length, 1, 'und meldet es');
});

// R23 (D4): die Person kommt aus der Sitzung (utils/health-person.ts). Steht
// dort eine fremde und ist die Liste noch nicht da, erst die Liste - sonst
// laufen beide nebeneinander wie bisher.
test('overview: members and data load side by side once the person is known', async () => {
  const einstieg = /** @param {{ gespeichert?: number | null, mitglieder?: Array<{ id: number, display_name: string }> }} [opts] */ async ({ gespeichert = null, mitglieder = [] } = {}) => {
    const s = stage({ session: gespeichert == null ? [] : [['yuvomi-health-person:4', String(gespeichert)]] });
    const api = offeneApi();
    try {
      s.doc.body.insertAdjacentHTML('beforeend', '<div id="h"><div data-overview-root></div></div>');
      healthState._container = s.doc.querySelector('#h');
      healthState.healthUser = { id: 4, display_name: 'Ada' };
      healthHelpers.setViewStateForTest('overview', { root: null, loaded: false, meId: 4, personId: 4, members: mitglieder });
      maybeMountOverview('/health');
      await settle();
      const erste = paths(api.open);
      const anfragen = [...api.open];
      for (const req of api.open.splice(0)) req.resolve({ data: req.path === '/family/members' ? [{ id: 4, display_name: 'Ada' }, { id: 9, display_name: 'Bo' }] : [] });
      await settle();
      const zweite = api.open.map((req) => req.path);
      for (const req of api.open.splice(0)) req.resolve({ data: [] });
      await settle();
      return { erste, zweite, anfragen: anfragen.map((r) => r.path) };
    } finally {
      api.restore();
      healthState._container = null;
      healthHelpers.setViewStateForTest('overview', { root: null, loaded: false, members: [] });
      s.restore();
    }
  };
  const ich = await einstieg();
  assert.ok(ich.erste.includes('/family/members') && ich.erste.includes('/health/summary'), `ohne Sitzungsperson in einer Welle: ${ich.erste}`);
  const fremd = await einstieg({ gespeichert: 9 });
  assert.deepEqual(fremd.erste, ['/family/members'], 'fremde Person in der Sitzung, Liste unbekannt: erst die Liste');
  assert.ok(fremd.zweite.some((p) => p.startsWith('/health/summary?user_id=9&')), `dann die Daten der geprueften Person: ${fremd.zweite}`);
  const bekannt = await einstieg({ gespeichert: 9, mitglieder: [{ id: 4, display_name: 'Ada' }, { id: 9, display_name: 'Bo' }] });
  assert.ok(bekannt.anfragen.some((p) => p.startsWith('/health/summary?user_id=9&')), `Liste bekannt: gleich die Daten der Person: ${bekannt.anfragen}`);
  assert.ok(!bekannt.anfragen.includes('/family/members'), 'und keine zweite Mitgliederliste');
});


// 2c-4: die Statuszeile der Bedarfsdosis traegt die Zweitangabe nur, wenn es
// eine gibt - nach einer Einnahme "zuletzt ...", vor der ersten keine.
test('2c: die Bedarfszeile zeigt die Zweitangabe nach einer Einnahme, vorher nicht', async () => {
  const { __test: h } = await import('../public/pages/health/index.ts');
  const { installMiniDom } = await import('./mini-dom.js');
  const abraeumen = installMiniDom();
  const med = /** @type {Parameters<typeof h.prnRowMarkup>[0]} */ ({ id: 9, name: 'Ibuprofen', active: 1, prn: 1 });
  try {
    h.setViewStateForTest('meds', { meId: 1, personId: 1, logsByMed: {} });
    const vorher = markupOf(h.prnRowMarkup(med, 'meds', true));
    assert.match(vorher, /class="health-prn__lead"/);
    assert.doesNotMatch(vorher, /health-prn__detail/, 'vor der ersten Einnahme keine Zweitangabe');
    h.setViewStateForTest('meds', { logsByMed: { 9: [{ id: 1, status: 'taken', taken_at: '2026-01-01T08:00' }] } });
    const nachher = markupOf(h.prnRowMarkup(med, 'meds', true));
    assert.match(nachher, /<span class="health-prn__detail">[^<]+<\/span>/, 'nach einer Einnahme steht die Zweitangabe');
  } finally {
    h.setViewStateForTest('meds', { logsByMed: {} });
    abraeumen();
  }
});

// #2360: entering asks GET /health/summary once; the area routes stay the fallback.
const ROW_ROUTES = ['/health/vitals', '/health/medications', '/health/labs', '/health/activities', '/health/prevention/due', '/health/nutrition/summary', '/health/cycle/periods'];

test('entering: one summary request about the own account fills the list and the overview', async () => {
  const { withHealth } = await import('./health-harness.js');
  const data = {
    vitals: [
      { id: 1, user_id: 1, type: 'weight', value_num: 70, unit: 'kg', measured_at: '2026-01-01T07:00' },
      { id: 2, user_id: 9, type: 'weight', value_num: 95, unit: 'kg', measured_at: '2026-02-01T07:00' },
    ],
    medications: [{ id: 3, user_id: 9, name: 'Foreignol', active: 1 }],
    cycle_periods: [], cycle_logs: [], cycle_settings: {}, fasting: { active: null },
    prevention_due: [], labs: [{ id: 4, user_id: 1, report_date: '2026-03-04', results: [] }], activities: [], nutrition: { totals: {} },
  };
  // As the server answers (test/test-health-summary.js): with the own id only the own rows.
  const summary = (/** @type {string} */ path) => ({ data: new URLSearchParams(path.split('?')[1]).get('user_id') === '1'
    ? { ...data, vitals: data.vitals.filter((row) => row.user_id === 1), medications: [] }
    : data });
  await withHealth({ answers: { '/health/summary': summary } }, ({ asked, container }) => {
    const paths = asked.map((a) => a.split('?')[0]);
    assert.equal(paths.filter((p) => p === '/health/summary').length, 1, `${asked}`);
    assert.deepEqual(paths.filter((p) => ROW_ROUTES.includes(p)), [], 'no area route on entry');
    assert.match(container.querySelector('[data-health-area-status="labs"]')?.textContent ?? '', /2026/, 'a status from the summary');
    const overviewText = container.querySelector('[data-overview-root]')?.textContent ?? '';
    assert.ok(overviewText.includes('70') && !overviewText.includes('95') && !overviewText.includes('Foreignol'), 'another member\'s rows are not drawn as the own overview');
  });
});

// #3759: the vitals no longer load as a whole. The summary carries the same window as the route.
test('entering: the summary asks for the month and the newest readings, and brings the unit counts', async () => {
  const { withHealth } = await import('./health-harness.js');
  const { overview } = await import('../public/pages/health/views/overview-model.ts');
  const { vitalSpan } = await import('../public/utils/health-vitals-window.ts');
  const answer = summaryOf(1, todayKey());
  /** @type {any} */ (answer.data).vital_unit_counts = [{ type: 'weight', unit: 'kg', count: 400 }];
  await withHealth({ answers: { '/health/summary': answer } }, ({ asked }) => {
    const query = new URLSearchParams(asked.find((path) => path.startsWith('/health/summary'))?.split('?')[1]);
    assert.deepEqual([query.get('vitals_latest'), query.get('vitals_from')], ['2', vitalSpan('month', todayKey()).from], `${asked}`);
    assert.deepEqual(overview.vitalUnits, [{ type: 'weight', unit: 'kg', count: 400 }]);
  });
  await withHealth({ answers: { '/health/summary': () => { throw Object.assign(new Error('nope'), { status: 500 }); } } }, ({ asked }) => {
    const paths = asked.filter((path) => path.startsWith('/health/vitals'));
    assert.ok(paths.length && paths.every((path) => /[?&]latest=\d/.test(path)), `the fallback asks for a window too: ${paths}`);
  });
});

test('entering: without a summary every area asks its own route', async () => {
  const { withHealth } = await import('./health-harness.js');
  const answers = {
    '/health/summary': () => { throw Object.assign(new Error('nope'), { status: 500 }); },
    '/health/labs': { data: [{ id: 4, user_id: 1, report_date: '2026-03-04', results: [] }] },
  };
  await withHealth({ answers }, ({ asked, container }) => {
    const paths = asked.map((a) => a.split('?')[0]);
    for (const route of ROW_ROUTES) assert.ok(paths.includes(route), `${route}: ${asked}`);
    assert.match(container.querySelector('[data-health-area-status="labs"]')?.textContent ?? '', /2026/);
  });
});

// #2360, review of #3468: the request under way, the account and the refusals.

/** An answer the case releases by hand. */
function held() {
  /** @type {(value: unknown) => void} */
  let release = () => {};
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

/** The summary of one account: its lab date and weight say whose it is. */
const summaryOf = (/** @type {number} */ person, /** @type {string} */ labDate, /** @type {number} */ weight = 70) => ({ data: {
  vitals: [{ id: person, user_id: person, type: 'weight', value_num: weight, unit: 'kg', measured_at: `${labDate}T07:00` }],
  medications: [], cycle_periods: [], cycle_logs: [], cycle_settings: {}, fasting: { active: null },
  prevention_due: [], labs: [{ id: person, user_id: person, report_date: labDate, results: [] }], activities: [], nutrition: { totals: {} },
} });

const ADA = { id: 1, role: 'admin', display_name: 'Ada' };
const BEN = { id: 2, role: 'member', display_name: 'Ben' };
const BOTH = { data: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Ben' }] };
const labLine = (/** @type {any} */ container) => container.querySelector('[data-health-area-status="labs"]')?.textContent ?? '';

test('account change: the next account never joins a summary request of the one before', async () => {
  const { withHealth, settle } = await import('./health-harness.js');
  const slow = held();
  const asked = /** @type {string[]} */ ([]);
  const desktop = { route: '/health/nutrition', width: 1280 };
  await withHealth({ ...desktop, user: ADA, answers: { '/health/summary': () => slow.promise } }, (page) => { asked.push(...page.asked); });
  await withHealth({ ...desktop, user: BEN, answers: { '/health/summary': summaryOf(2, '2026-03-04') } }, async ({ container, asked: second }) => {
    slow.release(summaryOf(1, '2019-05-06'));
    await settle(40);
    asked.push(...second);
    assert.match(labLine(container), /2026/, 'the second account reads its own lab date');
    const summaries = asked.filter((path) => path.startsWith('/health/summary'));
    assert.deepEqual(summaries.map((path) => new URLSearchParams(path.split('?')[1]).get('user_id')), ['1', '2'], 'one request per account, each with its own id');
  });
});

test('account change: a request about the next account, sent by the one before, is not joined either', async () => {
  const { withHealth, settle } = await import('./health-harness.js');
  const slow = held();
  const { __test: hooks } = await import('../public/pages/health/index.ts');
  // The member list is module state and may be left over from an earlier case.
  hooks.setViewStateForTest('overview', { members: [] });
  // Ada looks at Ben: the summary about Ben, as Ada may see it, is still under way.
  await withHealth({ user: ADA, session: [['yuvomi-health-person:1', '2']], answers: { '/family/members': BOTH, '/health/summary': () => slow.promise } },
    ({ asked }) => { assert.ok(asked.some((path) => path.startsWith('/health/summary?user_id=2&')), `${asked}`); });
  await withHealth({ route: '/health/nutrition', width: 1280, user: BEN, answers: { '/health/summary': summaryOf(2, '2026-03-04') } }, async ({ container, asked }) => {
    slow.release(summaryOf(2, '2019-05-06'));
    await settle(40);
    assert.equal(asked.filter((path) => path.startsWith('/health/summary')).length, 1, `its own request: ${asked}`);
    assert.match(labLine(container), /2026/);
  });
});

test('entering again: a finished summary request is not kept', async () => {
  const { withHealth } = await import('./health-harness.js');
  const desktop = { route: '/health/nutrition', width: 1280 };
  await withHealth({ ...desktop, answers: { '/health/summary': summaryOf(1, '2019-05-06') } }, ({ container }) => {
    assert.match(labLine(container), /2019/);
  });
  await withHealth({ ...desktop, answers: { '/health/summary': summaryOf(1, '2026-03-04') } }, ({ container, asked }) => {
    assert.equal(asked.filter((path) => path.startsWith('/health/summary')).length, 1, `asks anew: ${asked}`);
    assert.match(labLine(container), /2026/, 'and shows the new state');
  });
});

// #2069: the overview settles open dose attempts with what it loads, so it may
// not take a request that started before the dose.
test('overview: never takes a summary request that is already under way', async () => {
  const { withHealth, settle } = await import('./health-harness.js');
  const { update } = await import('../public/pages/health/index.ts');
  const { overview } = await import('../public/pages/health/views/overview-model.ts');
  const today = todayKey();
  const withLogs = (/** @type {Array<Record<string, unknown>>} */ logs) => {
    const answer = summaryOf(1, today);
    answer.data.medications = /** @type {any} */ ([{ id: 3, user_id: 1, name: 'Ownol', active: 1, schedules: [], logs }]);
    return answer;
  };
  const before = held();
  let calls = 0;
  const answers = { '/health/summary': () => (++calls === 1 ? before.promise : withLogs([{ id: 8, scheduled_at: `${today}T08:00`, status: 'taken' }])) };
  await withHealth({ route: '/health/nutrition', width: 1280, answers }, async () => {
    assert.equal(calls, 1, 'the area list asked and waits');
    // The dose is taken now; then the overview opens.
    await update({ path: '/health' });
    await settle(40);
    before.release(withLogs([]));
    await settle(40);
    assert.equal(calls, 2, 'a request of its own');
    assert.deepEqual((overview.logsByMed[3] ?? []).map((row) => row.id), [8], 'the dose is in the overview');
  });
});

/** Runs `fn` and returns what it wrote to console.warn and console.error about the summary. */
async function summaryLines(/** @type {() => Promise<void>} */ fn) {
  const { warn, error } = console;
  const lines = /** @type {string[]} */ ([]);
  console.warn = console.error = (...args) => { lines.push(args.map(String).join(' ')); };
  try {
    await fn();
  } finally {
    Object.assign(console, { warn, error });
  }
  return lines.filter((line) => line.includes('summary'));
}

test('a failed summary leaves one line in the console', async () => {
  const { withHealth } = await import('./health-harness.js');
  const lines = await summaryLines(() => withHealth({ answers: { '/health/summary': () => { throw Object.assign(new Error('nope'), { status: 500 }); } } }, () => {}));
  assert.equal(lines.length, 1, `${lines}`);
});

test('a summary refused with 403 or 429 is not repeated area by area', async () => {
  const { withHealth } = await import('./health-harness.js');
  for (const status of [403, 429]) {
    const answers = { '/health/summary': () => { throw Object.assign(new Error('no'), { status }); } };
    for (const route of ['/health', '/health/nutrition']) {
      await summaryLines(() => withHealth({ route, width: 1280, answers }, ({ asked }) => {
        const paths = asked.map((a) => a.split('?')[0]);
        // The nutrition view itself reads its own summary route; the list must not.
        const rows = ROW_ROUTES.filter((path) => route !== '/health/nutrition' || path !== '/health/nutrition/summary');
        assert.deepEqual(paths.filter((p) => rows.includes(p)), [], `${status} ${route}: ${asked}`);
      }));
    }
  }
});

test('entering: the fallback and the later refresh ask for the own account by id', async () => {
  const { withHealth, settle } = await import('./health-harness.js');
  const { refreshAreaStatus } = await import('../public/pages/health/area-status.ts');
  const answers = { '/health/summary': () => { throw Object.assign(new Error('nope'), { status: 500 }); } };
  const own = /^\/health\/(vitals|medications|labs|activities|cycle\/periods|cycle\/logs)(\?|$)/;
  await summaryLines(() => withHealth({ route: '/health/nutrition', width: 1280, user: BEN, answers }, async ({ asked }) => {
    const entry = asked.filter((path) => own.test(path));
    assert.equal(entry.length, 6, `${asked}`);
    await refreshAreaStatus('labs');
    await settle();
    assert.deepEqual(asked.filter((path) => own.test(path) && !/[?&]user_id=2(&|$)/.test(path)), []);
  }));
});

test('entering another person\'s overview requests only the areas shown', async () => {
  const { withHealth } = await import('./health-harness.js');
  const { __test: hooks } = await import('../public/pages/health/index.ts');

  for (const [cycleEnabled, expectedAreas] of /** @type {Array<[boolean, string]>} */ ([
    [false, 'vitals,medications'],
    [true, 'vitals,medications,cycle_periods,cycle_logs'],
  ])) {
    hooks.setViewStateForTest('overview', { members: [] });
    await withHealth({
      user: ADA,
      session: [['yuvomi-health-person:1', '2']],
      answers: {
        '/family/members': BOTH,
        '/preferences': { data: { health_cycle_effective: cycleEnabled } },
        '/health/summary': { data: { vitals: [], medications: [], cycle_periods: [], cycle_logs: [] } },
      },
    }, ({ asked }) => {
      const summary = asked.find((path) => path.startsWith('/health/summary'));
      assert.ok(summary, `summary asked: ${asked}`);
      const query = new URLSearchParams(summary.split('?')[1]);
      assert.equal(query.get('user_id'), '2');
      assert.equal(query.get('areas'), expectedAreas, `cycleEnabled=${cycleEnabled}: ${summary}`);
    });
  }

  hooks.setViewStateForTest('overview', { members: [] });
  await withHealth({
    user: ADA,
    answers: {
      '/family/members': BOTH,
      '/health/summary': summaryOf(1, todayKey()),
    },
  }, ({ asked }) => {
    const summary = asked.find((path) => path.startsWith('/health/summary'));
    assert.ok(summary, `summary asked: ${asked}`);
    assert.equal(new URLSearchParams(summary.split('?')[1]).get('areas'), null, 'own account omits areas so the area list shares it');
  });
});

test('partial summary failure only falls back for the failed area and keeps healthy areas', async () => {
  const { withHealth } = await import('./health-harness.js');
  const partial = summaryOf(1, '2026-03-04', 72);
  delete /** @type {any} */ (partial.data).labs;
  const answers = {
    '/health/summary': { data: partial.data, failed: ['labs'] },
    '/health/labs': { data: [{ id: 4, user_id: 1, report_date: '2026-05-06', results: [] }] },
  };
  const lines = await summaryLines(() => withHealth({ route: '/health/nutrition', width: 1280, answers }, ({ asked, container }) => {
    const paths = asked.map((a) => a.split('?')[0]);
    assert.ok(paths.includes('/health/labs'), `failed area falls back: ${asked}`);
    for (const healthy of ['/health/vitals', '/health/medications', '/health/activities', '/health/prevention/due', '/health/cycle/periods']) {
      assert.ok(!paths.includes(healthy), `healthy area ${healthy} must not re-fetch: ${asked}`);
    }
    assert.match(labLine(container), /2026/, 'fallback populates the failed area');
  }));
  assert.equal(lines.length, 1, `one warning line for failed areas: ${lines}`);
});

test('partial summary failure on another person\'s overview only re-fetches the failed area', async () => {
  const { withHealth } = await import('./health-harness.js');
  const { __test: hooks } = await import('../public/pages/health/index.ts');
  hooks.setViewStateForTest('overview', { members: [] });
  const today = todayKey();
  const answers = {
    '/family/members': BOTH,
    '/preferences': { data: { health_cycle_effective: false } },
    '/health/summary': {
      data: { vitals: [{ id: 2, user_id: 2, type: 'weight', value_num: 83, unit: 'kg', measured_at: `${today}T07:00` }] },
      failed: ['medications'],
    },
    '/health/medications': { data: [{ id: 7, user_id: 2, name: 'BenMed', active: 1, schedules: [], logs: [] }] },
  };
  const lines = await summaryLines(() => withHealth({
    user: ADA,
    session: [['yuvomi-health-person:1', '2']],
    answers,
  }, ({ asked, container }) => {
    const paths = asked.map((a) => a.split('?')[0]);
    assert.ok(paths.includes('/health/medications'), `failed medications falls back: ${asked}`);
    assert.ok(!paths.includes('/health/vitals'), `healthy vitals must not re-fetch: ${asked}`);
    const text = container.querySelector('[data-overview-root]')?.textContent ?? '';
    assert.ok(text.includes('83'), 'healthy vital stays rendered from summary');
  }));
  assert.equal(lines.length, 1, `${lines}`);
});
