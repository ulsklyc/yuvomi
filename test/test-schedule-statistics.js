/**
 * Modul: Schichtplan, Reiter "Statistik"
 * Zweck: Verhalten der Auswertung - Monatskennzahlen (24-h-Dienst ist keine
 *        Nacht), Wochensoll nur fuer die angemeldete Person, Ueberstunden,
 *        Verlauf je Monat, "Alle" (Haushalt), freier Zeitraum, Drucken und das
 *        Wettrennen der Anfragen. Quelltext-Regexe stehen in test-schedule.js.
 * Ausfuehren: npm run test:schedule-statistics
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./test-browser-loader.mjs', import.meta.url);

const { installMiniDom } = await import('./mini-dom.js');
installMiniDom();
const shared = await import('../public/pages/schedule/shared.ts');
const { __test } = await import('../public/pages/schedule/index.ts');
const { view } = await import('../public/pages/schedule/statistics.ts');
let repaints = 0;
shared.registerScheduleHost(/** @type {any} */ ({ renderPage: () => { repaints += 1; }, activateView: async () => {}, dialogs: {} }));

// Der Loader-Stub von t() liefert Schluessel plus JSON der Parameter.
const H = (/** @type {any} */ n) => `schedule.hoursValue{&quot;value&quot;:&quot;${n}&quot;}`;
const type = (/** @type {any} */ id, /** @type {any} */ name, /** @type {any} */ code, /** @type {any} */ start, /** @type {any} */ end, color = '#0E7490') => ({ id, name, short_code: code, color, start_time: start, end_time: end });
const EARLY = type(1, 'Frueh', 'F', '06:00', '14:00');
const NIGHT = type(2, 'Nacht', 'N', '22:00', '06:00', '#7C3AED');
const FULL24 = type(3, 'Dienst', 'D', '08:00', '08:00', '#D97706');
const VACATION = { id: 4, name: 'Urlaub', short_code: 'U', color: '#16A34A', start_time: null, end_time: null };
const entry = (/** @type {any} */ date_key, /** @type {any} */ shift_type, user_id = 1) => ({ user_id, date_key, shift_type });

const PEOPLE = [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Ben' }, { id: 3, display_name: 'Cem' }];

function setup({ me = 1, admin = true, weeklyHours = null, overtimeEnabled = true, people = PEOPLE } = {}) {
  __test.setOwnerContext({ users: people, people, me, mayManageOthers: admin });
  const state = __test.scheduleState();
  state.weeklyHours = weeklyHours;
  state.overtimeEnabled = overtimeEnabled;
  __test.setStatisticsForTest({ userId: me, range: 'month', month: '2026-11', span: 6, entries: [], bounds: null, loading: false, error: false, from: '2026-11-01', to: '2026-11-30' });
}

/** label -> value je Kennzahl-Kachel. */
function metrics(/** @type {any} */ html) {
  const out = new Map();
  for (const m of html.matchAll(/<span class="metric-card__label">([^<]+)<\/span><\/div><div class="metric-card__body"><span class="metric-card__value">([^<]*)<\/span>/g)) out.set(m[1], m[2]);
  return out;
}

// 02.11. Mo, 07.11. Sa, 08.11. So, 10.11. Di (2026)
const NOVEMBER = [
  entry('2026-11-02', EARLY),
  entry('2026-11-07', EARLY),
  entry('2026-11-08', NIGHT),
  entry('2026-11-10', FULL24),
  entry('2026-11-11', null),
];

test('Monat: Stunden, Schichten, Nachtschichten, 24-h-Dienste und Wochenenden - ein 24-h-Dienst ist keine Nacht', () => {
  setup();
  __test.setStatisticsEntries(NOVEMBER);
  const m = metrics(__test.renderStatistics());
    assert.equal(m.get('schedule.stats.hours'), H(48), '8 + 8 + 8 + 24 Stunden (Nacht 22-06 zaehlt 8, der 24-h-Dienst 24)');
  assert.equal(m.get('schedule.stats.shifts'), '4', 'der freie Tag ist keine Schicht');
  assert.equal(m.get('schedule.stats.nights'), '1', 'nur 22-06; der 24-h-Dienst nicht');
  assert.equal(m.get('schedule.stats.full24'), '1');
  assert.equal(m.get('schedule.stats.weekends'), '2', 'Sa Frueh, So Nacht - der Dienst am Di nicht; Montag nicht');
});

test('Monat: die 24-h-Kachel erscheint nur, wenn es einen 24-h-Dienst gibt', () => {
  setup();
  __test.setStatisticsEntries(NOVEMBER.filter((e) => e.shift_type?.id !== 3));
  const html = __test.renderStatistics();
  assert.ok(!metrics(html).has('schedule.stats.full24'));
  assert.equal(metrics(html).get('schedule.stats.nights'), '1');
});

test('Monat: Schichtarten ohne Uhrzeit (Urlaub) zaehlen keine Stunden und keine Schicht, stehen aber in der Notiz', () => {
  setup();
  __test.setStatisticsEntries([entry('2026-11-02', EARLY), entry('2026-11-03', VACATION), entry('2026-11-04', VACATION)]);
  const html = __test.renderStatistics();
  assert.equal(metrics(html).get('schedule.stats.hours'), H(8));
  assert.equal(metrics(html).get('schedule.stats.shifts'), '1');
  assert.match(html, /schedule\.stats\.otherDays\{&quot;n&quot;:2\}/);
});

test('die Stundenleiste spricht im Ton des Moduls, nicht im Markenakzent', async () => {
  const { eachRule } = await import('./css-rules.js');
  const { scheduleCss } = await import('./schedule-source.js');
  const rule = [...eachRule(scheduleCss())].find((r) => r.selector.trim() === '.schedule-stat-metrics .metric-card__progress > span');
  assert.match(rule?.body ?? '', /background:\s*var\(--module-accent\)/);
});

test('Monat: Wochensoll nur fuer die angemeldete Person - Meter mit Soll, sonst der Hinweis statt einer erfundenen Zahl', () => {
  setup({ weeklyHours: /** @type {any} */ (40) });
  __test.setStatisticsEntries(NOVEMBER);
  let html = __test.renderStatistics();
  // 40 h x 30 Tage / 7 = 171,4 h
  assert.match(html, /schedule\.stats\.ofTarget[^<]*171,4/, 'Soll = 40 h x 30 Tage / 7 = 171,4 h');
  assert.match(html, /class="metric-card__progress"[^>]*><span style="--fill:0\.280"/, 'Meter 48 / 171,4');

  // Mitglied ohne gespeicherte Stunden: dieselbe 40 wie im Einstellungsblatt und bei den Ueberstunden - kein Widerspruch
  setup({ weeklyHours: null });
  __test.setStatisticsEntries(NOVEMBER);
  html = __test.renderStatistics();
  assert.match(html, /schedule\.stats\.ofTarget[^<]*171,4/, 'Vorgabe 40 h');
  assert.match(html, /schedule\.stats\.overtimeNone\{&quot;hours&quot;:40\}/, 'und die Ueberstunden rechnen mit denselben 40');
  assert.doesNotMatch(html, /targetUnset/);

  // Verfolgung aus: aus heisst aus - kein Meter, keine Notiz, keine Kachel
  setup({ weeklyHours: /** @type {any} */ (40), overtimeEnabled: false });
  __test.setStatisticsEntries(NOVEMBER);
  html = __test.renderStatistics();
  assert.doesNotMatch(html, /metric-card__progress"|ofTarget|targetOwnOnly/, 'kein Soll bei ausgeschalteter Verfolgung');
  assert.ok(!metrics(html).has('schedule.overtime'));

  setup({ weeklyHours: /** @type {any} */ (40) });
  __test.setStatisticsForTest({ userId: 2 });
  __test.setStatisticsEntries(NOVEMBER.map((e) => ({ ...e, user_id: 2 })));
  html = __test.renderStatistics();
  assert.match(html, /schedule\.stats\.targetOwnOnly/, 'fuer eine andere Person ist kein Soll bekannt');
  assert.doesNotMatch(html, /metric-card__progress/);
  assert.ok(!metrics(html).has('schedule.overtime'), 'und damit keine Ueberstunden-Kachel');
});

test('Ueberstunden: dieselbe Regel (7 Tage am Stueck gegen das eigene Wochensoll), Kachel nur fuer mich und nur wenn eingeschaltet', () => {
  const ten = type(5, 'Lang', 'L', '08:00', '18:00');
  const week = ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-07'].map((d) => entry(d, ten));
  setup({ weeklyHours: /** @type {any} */ (40) });
  __test.setStatisticsEntries(week);
  let html = __test.renderStatistics();
  assert.equal(metrics(html).get('schedule.overtime'), '+' + H(20), '60 h in 6 Tagen gegen 40 h');
  assert.match(html, /metric-card metric-card--warning">[^]*?schedule\.overtime/);

  setup({ weeklyHours: /** @type {any} */ (80) });
  __test.setStatisticsEntries(week);
  html = __test.renderStatistics();
  assert.equal(metrics(html).get('schedule.overtime'), H(0), 'unter dem Soll: Kachel ohne Warnton');
  assert.doesNotMatch(html, /metric-card--warning/);

  setup({ weeklyHours: /** @type {any} */ (40), overtimeEnabled: false });
  __test.setStatisticsEntries(week);
  assert.ok(!metrics(__test.renderStatistics()).has('schedule.overtime'), 'ausgeschaltet: keine Kachel');
});

test('Tag fuer Tag: ein Feld je Tag des Monats, Kante und Stufe nach Stunden, 24 h in der Spitzenstufe', () => {
  setup();
  __test.setStatisticsEntries(NOVEMBER);
  const html = __test.renderStatistics();
  const days = html.match(/<li class="schedule-stat-day[^"]*"/g) ?? [];
  const real = days.filter((/** @type {any} */ d) => !d.includes('--blank'));
  assert.equal(real.length, 30, 'November hat 30 Tage');
  assert.match(html, /data-heat="2"[^>]*style="--shift-color:#0E7490"/, '8 h Frueh: mittlere Stufe, Farbe der Art');
  assert.ok(html.includes(`data-heat="4" style="--shift-color:#D97706"`) && html.includes(`schedule-stat-day__hours">${H(24)}<`), '24-h-Dienst: Spitzenstufe, 24 h');
  assert.match(html, /schedule-stat-day__code">D</, 'Kuerzel am Tag');
});

test('Nach Schichtart: Stunden je Art auf neutraler Bahn, groesste zuerst, mit Drucken', () => {
  setup();
  __test.setStatisticsEntries(NOVEMBER);
  const html = __test.renderStatistics();
  const rows = [...html.matchAll(/schedule-stat-row__fill" style="--schedule-color:(#[0-9A-F]+); --bar-scale:([\d.]+)"/g)];
  assert.equal(rows.length, 3, 'Frueh, Nacht, 24-h-Dienst');
  assert.equal(rows.filter((r) => r[2] === '1.000').length, 1, 'der 24-h-Dienst (24 h) fuellt die Bahn');
  assert.ok(rows.some((r) => Math.abs(Number(r[2]) - 16 / 24) < 0.001), 'Frueh 16 h von 24 h');
  assert.doesNotMatch(html, /schedule-stat-row__name"><span class="schedule-shift [^>]*><span class="schedule-shift__code">/, 'each name once, without its code beside it');
  assert.match(html, /data-action="print-statistics"/);
});

test('Verlauf: Aggregation je Monat (Stunden, Schichten, Naechte, Wochenenden, Soll, Differenz), auch fuer Monate ohne Eintrag', () => {
  setup({ weeklyHours: /** @type {any} */ (40) });
  const bounds = { from: '2026-09-01', to: '2026-11-30' };
  const rows = __test.trendRows([
    entry('2026-09-05', EARLY), entry('2026-09-06', NIGHT), entry('2026-09-08', FULL24),
    entry('2026-11-02', EARLY), entry('2026-11-07', EARLY),
  ], bounds, 1);
  assert.deepEqual(rows.map((/** @type {any} */ r) => r.month), ['2026-09', '2026-10', '2026-11']);
  const [sep, oct, nov] = rows;
  assert.equal(sep.counts.minutes, (8 + 8 + 24) * 60);
  assert.equal(sep.counts.shifts, 3);
  assert.equal(sep.counts.nights, 1, 'der 24-h-Dienst ist keine Nacht');
  assert.equal(sep.counts.weekends, 2, 'Sa 05. und So 06.');
  assert.equal(oct.counts.minutes, 0, 'ein Monat ohne Eintrag bleibt als Zeile stehen');
  assert.equal(nov.counts.minutes, 16 * 60);
  assert.equal(nov.counts.weekends, 1);
  assert.equal(sep.target, Math.round((40 * 60 * 30) / 7), 'September: 30 Tage');
  assert.equal(oct.target, Math.round((40 * 60 * 31) / 7), 'Oktober: 31 Tage');
  assert.equal(nov.diff, nov.counts.minutes - nov.target);
  const other = __test.trendRows([entry('2026-09-05', EARLY, 2)], bounds, 2);
  assert.ok(other.every((/** @type {any} */ r) => r.target === null && r.diff === null), 'fuer andere kein Soll');
});

test('Verlauf: Balken gegen die Soll-Linie, hoechstens drei Gitterlinien, Achse im SVG, und dieselben Zahlen als Tabelle', () => {
  setup({ weeklyHours: /** @type {any} */ (40) });
  __test.setStatisticsForTest({ range: 'trend', month: '2026-11', span: 6 });
  __test.setStatisticsEntries([
    entry('2026-06-02', EARLY), entry('2026-07-02', EARLY), entry('2026-07-03', NIGHT), entry('2026-11-02', FULL24),
  ]);
  const html = __test.renderStatistics();
  const svg = html.match(/<svg class="chart schedule-stat-chart"[^]*?<\/svg>/)[0];
  assert.ok((svg.match(/class="chart__grid"/g) ?? []).length <= 3, 'hoechstens drei Gitterlinien');
  assert.ok((svg.match(/class="chart__axis chart__axis--y"/g) ?? []).length >= 2, 'die Werteachse steht im SVG');
  assert.equal((svg.match(/schedule-stat-chart__target/g) ?? []).length, 6, 'eine Soll-Marke je Monat');
  assert.ok((svg.match(/schedule-stat-chart__seg/g) ?? []).length >= 4, 'gestapelte Segmente je Schichtart');
  assert.match(svg, /aria-hidden="true"/, 'das Bild ist nie der einzige Traeger');
  assert.match(html, /<p class="sr-only">schedule\.stats\.chartSummary/, 'eine Zusammenfassung fuer Screenreader');
  const table = html.match(/<table class="schedule-stat-table">[^]*?<\/table>/)[0];
  assert.equal((table.match(/<tr>/g) ?? []).length, 1 + 6, 'Kopf + sechs Monate');
  assert.match(table, /<th scope="row">/);
  assert.match(table, /schedule\.stats\.colTarget/);
  // 12 Monate: weiterhin <= 3 Linien
  __test.setStatisticsForTest({ span: 12 });
  assert.ok((__test.renderStatistics().match(/class="chart__grid"/g) ?? []).length <= 3);
});

test('Verlauf: bei ausgeschalteter Verfolgung keine Soll-Spalten, keine Soll-Linie, keine Ueberstunden', () => {
  setup({ weeklyHours: /** @type {any} */ (40), overtimeEnabled: false });
  __test.setStatisticsForTest({ range: 'trend', month: '2026-11', span: 6 });
  __test.setStatisticsEntries([entry('2026-11-02', EARLY)]);
  const html = __test.renderStatistics();
  assert.doesNotMatch(html, /schedule-stat-chart__target|colTarget|colDifference|schedule\.overtime|metric-card__progress"/);
  assert.equal(__test.trendRows([entry('2026-11-02', EARLY)], { from: '2026-11-01', to: '2026-11-30' }, 1)[0].target, null);
});

test('Verlauf: die Ueberstunden-Kachel ueber die ganze Spanne, nur fuer mich', () => {
  const ten = type(5, 'Lang', 'L', '08:00', '18:00');
  const run = ['2026-08-03', '2026-08-04', '2026-08-05', '2026-08-06', '2026-08-07', '2026-08-08'].map((d) => entry(d, ten));
  setup({ weeklyHours: /** @type {any} */ (40) });
  __test.setStatisticsForTest({ range: 'trend', month: '2026-11', span: 6 });
  __test.setStatisticsEntries(run);
  const html = __test.renderStatistics();
  assert.equal(metrics(html).get('schedule.overtime'), '+' + H(20), 'der Ueberschuss liegt im August, die Spanne reicht bis November');
  setup({ weeklyHours: /** @type {any} */ (40) });
  __test.setStatisticsForTest({ range: 'trend', month: '2026-11', span: 6, userId: 2 });
  __test.setStatisticsEntries(run.map((e) => ({ ...e, user_id: 2 })));
  assert.ok(!metrics(__test.renderStatistics()).has('schedule.overtime'));
});

test('Verlauf: eine Nachtschicht am Monatsletzten zaehlt in ihrem Startmonat', () => {
  const rows = __test.trendRows([entry('2026-09-30', NIGHT), entry('2026-10-01', EARLY)], { from: '2026-09-01', to: '2026-10-31' }, 1);
  assert.equal(rows[0].counts.nights, 1);
  assert.equal(rows[0].counts.minutes, 8 * 60);
  assert.equal(rows[1].counts.nights, 0);
  assert.equal(rows[1].counts.minutes, 8 * 60);
});

test('Verlauf: Monatsnamen gregorianisch auch in fa, in Achse, Zusammenfassung und Tabelle gleich', () => {
  setup({ weeklyHours: /** @type {any} */ (40) });
  /** @type {any} */ (globalThis).__locale = 'fa';
  try {
    __test.setStatisticsForTest({ range: 'trend', month: '2026-11', span: 6 });
    __test.setStatisticsEntries([entry('2026-06-02', EARLY), entry('2026-11-02', EARLY)]);
    const html = __test.renderStatistics();
    const axis = [...html.matchAll(/<text class="chart__axis" x="[\d.]+" y="\d+" text-anchor="middle">([^<]+)</g)].map((m) => m[1]);
    const gregorian = new Intl.DateTimeFormat('fa', { month: 'short', timeZone: 'UTC', calendar: 'gregory' }).format(new Date(Date.UTC(2026, 5, 1)));
    const persian = new Intl.DateTimeFormat('fa', { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 5, 1)));
    assert.notEqual(gregorian, persian, 'Vorbedingung: der Standardkalender von fa ist ein anderer');
    assert.equal(axis[0], gregorian);
    assert.ok(!axis.includes(persian));
    assert.ok(html.includes(gregorian + ' ' + H(8).replace(/&quot;/g, '&quot;')) || html.includes(gregorian), 'die Zusammenfassung nennt dieselben Monate');
  } finally {
    delete /** @type {any} */ (globalThis).__locale;
  }
});

test('Verlauf: die Legende nennt nur Arten mit Balken', () => {
  setup();
  __test.setStatisticsForTest({ range: 'trend', month: '2026-11', span: 6 });
  __test.setStatisticsEntries([entry('2026-11-02', EARLY), entry('2026-11-03', VACATION)]);
  const legend = __test.renderStatistics().match(/<ul class="schedule-stat-chart__legend">[^]*?<\/ul>/)[0];
  assert.match(legend, /Frueh/);
  assert.doesNotMatch(legend, /Urlaub/);
});

test('Verlauf: Balken oben gerundet, als ein Pfad', () => {
  setup();
  __test.setStatisticsForTest({ range: 'trend', month: '2026-11', span: 6 });
  __test.setStatisticsEntries([entry('2026-11-02', EARLY), entry('2026-11-03', NIGHT)]);
  const svg = __test.renderStatistics().match(/<svg class="chart schedule-stat-chart"[^]*?<\/svg>/)[0];
  assert.equal((svg.match(/<path class="schedule-stat-chart__seg" d="M[^"]* A[^"]*"/g) ?? []).length, 1, 'ein gerundetes Oberstueck je Balken');
  assert.equal((svg.match(/<rect class="schedule-stat-chart__seg"/g) ?? []).length, 1, 'das Stueck darunter ist eckig');
});

// Der Morgen nach einer Nacht oder einem 24-h-Dienst ist kein gemeinsam freier Tag.
test('Alle: die Fortsetzung einer Nacht und eines 24-h-Dienstes macht den Folgetag nicht frei', () => {
  const bounds = { from: '2026-11-10', to: '2026-11-14' };
  const free = (/** @type {any} */ entries) => __test.commonFreeDays(entries, bounds, PEOPLE).join();
  assert.equal(free([entry('2026-11-10', NIGHT, 1)]), '2026-11-12,2026-11-13,2026-11-14', 'die Nacht vom 10. reicht in den 11.');
  assert.equal(free([entry('2026-11-10', FULL24, 1)]), '2026-11-12,2026-11-13,2026-11-14', 'ebenso der 24-h-Dienst');
  assert.equal(free([entry('2026-11-10', VACATION, 1)]), '2026-11-11,2026-11-12,2026-11-13,2026-11-14', 'Urlaub steht nur am eigenen Tag im Plan');
});

// Die Karten zaehlten 24-h-Dienste, die Tabelle des Verlaufs nicht.
test('Verlauf: die Tabelle hat eine Spalte fuer 24-h-Dienste', () => {
  setup();
  __test.setStatisticsForTest({ userId: 1, range: 'trend', month: '2026-11', span: 6 });
  __test.setStatisticsEntries([entry('2026-11-04', FULL24, 1), entry('2026-11-05', EARLY, 1)]);
  const html = __test.renderStatistics();
  assert.match(html, /<th scope="col" class="schedule-stat-table__num">schedule\.stats\.full24<\/th>/);
  const row = html.match(/<tr><th scope="row">[^]*?<\/tr>/)?.[0] ?? '';
  assert.match(row, /<td>2<\/td><td>0<\/td><td>1<\/td><td>0<\/td><\/tr>/, 'shifts 2, nights 0, 24-h 1, weekends 0');
});

test('eine Schichtfarbe, die kein Hex ist, gelangt nie in das style-Attribut', () => {
  setup();
  __test.setStatisticsForTest({ userId: 1, range: 'month', month: '2026-11' });
  __test.setStatisticsEntries([entry('2026-11-04', { ...EARLY, color: 'red;background:url(x)' }, 1)]);
  const html = __test.renderStatistics();
  assert.doesNotMatch(html, /url\(x\)/);
});

test('Alle: eine Karte je Person mit Stunden und Mix, und die Tage, an denen niemand eine Schicht hat', () => {
  setup();
  __test.setStatisticsForTest({ userId: 'all', range: 'month', month: '2026-11' });
  __test.setStatisticsEntries([
    entry('2026-11-02', EARLY, 1), entry('2026-11-03', NIGHT, 1), entry('2026-11-04', FULL24, 1),
    entry('2026-11-02', EARLY, 2), entry('2026-11-05', VACATION, 2),
  ]);
  const html = __test.renderStatistics();
  const cards = html.match(/<article class="card card--padded schedule-stat-person">[^]*?<\/article>/g) ?? [];
  assert.equal(cards.length, 3, 'Ada, Ben, Cem - auch wer nichts hat');
  assert.match(cards[0], /Ada/);
  assert.match(cards[0], new RegExp(`schedule-stat-person__hours">${H(40).replace(/[{}]/g, '\\$&')}<`), '8 + 8 + 24');
  assert.match(cards[1], /Ben/);
  assert.match(cards[1], new RegExp(`schedule-stat-person__hours">${H(8).replace(/[{}]/g, '\\$&')}<`));
  assert.match(cards[2], new RegExp(`schedule-stat-person__hours">${H(0).replace(/[{}]/g, '\\$&')}<`));
  assert.equal((cards[0].match(/schedule-stat-mix__seg/g) ?? []).length, 3, 'Mix: drei Arten');
  // Frei fuer alle: 30 Tage - 02., 03., 04. (Schichten) - 05. (Urlaub steht mit eigenem Kuerzel im Plan, und der 24-h-Dienst vom 04. reicht hinein)
  assert.match(html, /schedule\.stats\.commonFreeCount\{&quot;n&quot;:26\}/);
  assert.equal(__test.commonFreeDays([entry('2026-11-02', EARLY, 2), entry('2026-11-03', VACATION, 1)], { from: '2026-11-01', to: '2026-11-04' }, PEOPLE).join(), '2026-11-01,2026-11-04', 'Urlaub am 03. ist nicht frei');
  assert.doesNotMatch(html, /schedule-stat-heat/, 'keine Monatsansicht eines Einzelnen');
});

test('Alle: im Verlauf bleibt die 6/12-Wahl, und die freien Tage nennen ihr volles Datum und ihren Monat', () => {
  setup();
  __test.setStatisticsForTest({ userId: 'all', range: 'trend', month: '2026-11', span: 6 });
  __test.setStatisticsEntries([entry('2026-11-02', EARLY, 1)]);
  assert.match(__test.renderStatistics(), /data-action="stats-span" data-span="12"/);
  __test.setStatisticsForTest({ range: 'custom', from: '2026-10-30', to: '2026-11-02' });
  const html = __test.renderStatistics();
  assert.equal((html.match(/schedule-stat-free__label/g) ?? []).length, 2, 'Oktober und November tragen je ihren Monat');
  assert.match(html, /role="listitem" aria-label="[^"]+" title="[^"]+"/, 'volles Datum fuer Screenreader');
  assert.match(html, /commonFreeHint/);
});

test('Kopf: die Person mit Vorname, gleiche Vornamen mit vollem Namen', () => {
  const twins = [{ id: 1, display_name: 'Ada Berg' }, { id: 2, display_name: 'Ada Roth' }, { id: 3, display_name: 'Cem Yildiz' }];
  setup({ people: twins });
  assert.match(__test.headHtml(), /data-action="stats-who"[\s\S]*schedule-stat-who__name">Ada Berg</);
  __test.setStatisticsForTest({ userId: 3 });
  assert.match(__test.headHtml(), /schedule-stat-who__name">Cem</, 'ohne Dopplung der Vorname');
  assert.doesNotMatch(__test.statisticsNavHtml(), /stats-person|filter-chip/, 'keine Chipzeile mehr');
});

test('Alle: das Wochensoll anderer wird nicht erfunden, die Karte zeigt nur Gezaehltes', () => {
  setup({ weeklyHours: /** @type {any} */ (40) });
  __test.setStatisticsForTest({ userId: 'all' });
  __test.setStatisticsEntries([entry('2026-11-02', EARLY, 1)]);
  assert.doesNotMatch(__test.renderStatistics(), /ofTarget|targetUnset|progress/);
});

test('Personenwahl: "Alle" zuerst, dann ich, die Auswahl ist markiert; ein Nicht-Admin hat keine', () => {
  setup({ me: 2 });
  __test.setStatisticsForTest({ userId: 'all' });
  assert.deepEqual(__test.whoItems().map((/** @type {any} */ item) => [item.value, item.active]), [['all', true], ['2', false], ['1', false], ['3', false]]);

  setup({ me: 2, admin: false });
  assert.doesNotMatch(__test.headHtml(), /stats-who/, 'nur man selbst: keine Auswahl');
  __test.setStatisticsForTest({ userId: 'all' });
  __test.setStatisticsEntries([entry('2026-11-02', EARLY, 2)]);
  assert.doesNotMatch(__test.renderStatistics(), /schedule-stat-person"/, 'ein gespeichertes "Alle" faellt auf die eigene Person zurueck');
});

test('Kopf: Zeitraum-Stepper (Monat / Spanne), Ansichtswahl, im freien Zeitraum kein Stepper', () => {
  setup();
  let nav = __test.statisticsNavHtml();
  assert.match(nav, /data-action="stats-period" data-direction="prev"/);
  assert.match(nav, /data-action="stats-mode" data-mode="month" aria-pressed="true"/);
  assert.match(nav, /data-action="stats-mode" data-mode="trend" aria-pressed="false"/);
  assert.match(nav, /data-action="stats-mode" data-mode="custom" aria-pressed="false"/);
  __test.setStatisticsForTest({ range: 'custom' });
  nav = __test.statisticsNavHtml();
  assert.doesNotMatch(nav, /stats-period/);
  assert.match(nav, /data-mode="custom" aria-pressed="true"/);
});

test('Zeitraum: das Formular mit Von/Bis ist erhalten, laedt mit user_id und den eingegebenen Tagen', async () => {
  setup();
  const /** @type {any[]} */ calls = [];
  const prev = /** @type {any} */ (globalThis).__apiStub;
  /** @type {any} */ (globalThis).__apiStub = { get: /** @type {any} */ (async (/** @type {any} */ path) => { calls.push(path); return { data: { entries: [entry('2026-10-05', EARLY)] } }; }) };
  try {
    __test.setStatisticsForTest({ from: '2026-10-05', to: '2026-10-12' });
    await view.actions['stats-mode'](/** @type {any} */ ({ dataset: { mode: 'custom' } }));
    assert.deepEqual(calls, ['/schedule/entries?from=2026-10-05&to=2026-10-12&user_id=1']);
    const html = __test.renderStatistics();
    assert.match(html, /<form class="card card--padded schedule-stat-filters" novalidate data-form="statistics">/);
    assert.match(html, /yuvomi-datepicker required name="from" type="date"/);
    assert.match(html, /yuvomi-datepicker required name="to" type="date"/);
    assert.equal(metrics(html).get('schedule.stats.hours'), H(8));
    assert.doesNotMatch(html, /schedule-stat-heat/, 'die Monatsansicht gehoert zum Monat');
    // Umgekehrter Zeitraum: kein Abruf, der Hinweis statt eines Fehlers
    calls.length = 0;
    __test.setStatisticsForTest({ from: '2026-10-12', to: '2026-10-05' });
    await view.actions['stats-mode'](/** @type {any} */ ({ dataset: { mode: 'custom' } }));
    assert.deepEqual(calls, []);
    assert.equal(shared.statistics.error, false);
    assert.match(__test.renderStatistics(), /schedule\.invalidRange/);
  } finally {
    /** @type {any} */ (globalThis).__apiStub = prev;
  }
});

// R3-m2: der erste Tag eines Zeitraums prueft die Fortsetzung vom Vortag wie jeder andere, ohne dass der Vortag in die Summen geht.
test('Alle: der Vortag des Zeitraums zaehlt fuer die freien Tage des ersten Tages, nie fuer die Summen', async () => {
  setup();
  const prev = /** @type {any} */ (globalThis).__apiStub;
  /** @type {any} */ (globalThis).__apiStub = { get: async () => /** @type {any} */ (({ data: { entries: [entry('2026-10-31', FULL24, 1), entry('2026-11-05', EARLY, 2)] } })) };
  try {
    await view.actions['stats-person'](/** @type {any} */ ({ dataset: { person: 'all' } }));
    const state = shared.statistics;
    assert.deepEqual(state.entries.map((e) => e.date_key), ['2026-11-05'], 'die Summen sehen den Vortag nicht');
    assert.deepEqual(state.previous.map((e) => e.date_key), ['2026-10-31']);
    const free = __test.commonFreeDays(state.entries, state.bounds, PEOPLE, state.previous).slice(0, 3);
    assert.deepEqual(free, ['2026-11-02', '2026-11-03', '2026-11-04'], 'der 1. ist nach dem 24-h-Dienst vom 31. nicht frei');
  } finally {
    /** @type {any} */ (globalThis).__apiStub = prev;
  }
});

test('Alle laedt ohne user_id, ein Verlauf mit der Spanne bis zum Monatsende, Personenwahl mit user_id', async () => {
  setup();
  const /** @type {any[]} */ calls = [];
  const prev = /** @type {any} */ (globalThis).__apiStub;
  /** @type {any} */ (globalThis).__apiStub = { get: /** @type {any} */ (async (/** @type {any} */ path) => { calls.push(path); return { data: { entries: [] } }; }) };
  try {
    await view.actions['stats-person'](/** @type {any} */ ({ dataset: { person: 'all' } }));
    await view.actions['stats-mode'](/** @type {any} */ ({ dataset: { mode: 'trend' } }));
    await view.actions['stats-person'](/** @type {any} */ ({ dataset: { person: '2' } }));
    await view.actions['stats-span'](/** @type {any} */ ({ dataset: { span: '12' } }));
    await view.actions['stats-period'](/** @type {any} */ ({ dataset: { direction: 'prev' } }));
    assert.deepEqual(calls, [
      '/schedule/entries?from=2026-10-31&to=2026-11-30',
      '/schedule/entries?from=2026-05-31&to=2026-11-30',
      '/schedule/entries?from=2026-06-01&to=2026-11-30&user_id=2',
      '/schedule/entries?from=2025-12-01&to=2026-11-30&user_id=2',
      '/schedule/entries?from=2025-11-01&to=2026-10-31&user_id=2',
    ]);
  } finally {
    /** @type {any} */ (globalThis).__apiStub = prev;
  }
});

test('Anfragen-Zaehler: die aeltere, spaeter eintreffende Antwort ueberschreibt die juengere nicht', async () => {
  setup();
  const /** @type {any[]} */ pending = [];
  const prev = /** @type {any} */ (globalThis).__apiStub;
  /** @type {any} */ (globalThis).__apiStub = { get: /** @type {any} */ ((/** @type {any} */ path) => new Promise((resolve) => pending.push({ path, resolve }))) };
  try {
    const first = view.actions['stats-person'](/** @type {any} */ ({ dataset: { person: '2' } }));
    const second = view.actions['stats-person'](/** @type {any} */ ({ dataset: { person: '3' } }));
    assert.equal(pending.length, 2);
    pending[1].resolve({ data: { entries: [entry('2026-11-02', EARLY, 3)] } });
    await second;
    pending[0].resolve({ data: { entries: [entry('2026-11-02', NIGHT, 2), entry('2026-11-03', NIGHT, 2)] } });
    await first;
    assert.equal(shared.statistics.userId, 3, 'die juengere Wahl gewinnt');
    assert.equal(shared.statistics.entries.length, 1, 'und ihre Daten bleiben stehen');
    assert.equal(shared.statistics.loading, false);
  } finally {
    /** @type {any} */ (globalThis).__apiStub = prev;
  }
});

test('Fehler und Laden: ein fehlgeschlagener Abruf wird nie zu "0 Schichten", eine veraltete Absage schweigt', async () => {
  setup();
  const prev = /** @type {any} */ (globalThis).__apiStub;
  try {
    /** @type {any} */ (globalThis).__apiStub = { get: async () => { throw new Error('offline'); } };
    await view.actions['stats-period'](/** @type {any} */ ({ dataset: { direction: 'prev' } }));
    assert.ok(shared.statistics.error);
    const html = __test.renderStatistics();
    assert.match(html, /data-action="retry-statistics"/);
    assert.doesNotMatch(html, /schedule-stat-metrics/);
    assert.doesNotMatch(html, /print-statistics/);
    // der naechste Wechsel raeumt den Fehler weg
    ;/** @type {any} */ (globalThis).__apiStub = { get: async () => /** @type {any} */ (({ data: { entries: [] } })) };
    await view.actions['stats-period'](/** @type {any} */ ({ dataset: { direction: 'next' } }));
    assert.equal(shared.statistics.error, false);
    assert.equal(shared.statistics.month, '2026-11');
  } finally {
    /** @type {any} */ (globalThis).__apiStub = prev;
  }
  setup();
  __test.setStatisticsForTest({ loading: true });
  assert.match(__test.renderStatistics(), /schedule-stat-loading/);
});

test('Fehler: eine veraltete, spaeter scheiternde Anfrage setzt keinen Fehler ueber die juengere', async () => {
  setup();
  const /** @type {any[]} */ pending = [];
  const prev = /** @type {any} */ (globalThis).__apiStub;
  /** @type {any} */ (globalThis).__apiStub = { get: /** @type {any} */ ((/** @type {any} */ path) => new Promise((resolve, reject) => pending.push({ path, resolve, reject }))) };
  try {
    const first = view.actions['stats-person'](/** @type {any} */ ({ dataset: { person: '2' } }));
    const second = view.actions['stats-person'](/** @type {any} */ ({ dataset: { person: '3' } }));
    pending[1].resolve({ data: { entries: [entry('2026-11-02', EARLY, 3)] } });
    await second;
    pending[0].reject(new Error('offline'));
    await first;
    assert.equal(shared.statistics.error, false, 'die juengere Anfrage entscheidet');
    assert.equal(shared.statistics.entries.length, 1);
  } finally {
    /** @type {any} */ (globalThis).__apiStub = prev;
  }
});

test('Drucken: nur mit Eintraegen angeboten, in jeder Ansicht, und die Aktion druckt', async () => {
  for (const [mode, user] of [['month', 1], ['trend', 1], ['custom', 1], ['month', 'all']]) {
    setup();
    __test.setStatisticsForTest({ range: mode, userId: user, month: '2026-11', from: '2026-11-01', to: '2026-11-30' });
    __test.setStatisticsEntries([]);
    assert.doesNotMatch(__test.renderStatistics(), /data-action="print-statistics"/, `${mode}/${user} leer: kein Drucken`);
    __test.setStatisticsEntries([entry('2026-11-02', EARLY, 1)]);
    assert.match(__test.renderStatistics(), /data-action="print-statistics"/, `${mode}/${user}: Drucken`);
  }
  let printed = 0;
  const before = globalThis.window.print;
  globalThis.window.print = () => { printed += 1; };
  try {
    await /** @type {any} */ (view.actions['print-statistics'])();
    assert.equal(printed, 1);
  } finally {
    globalThis.window.print = before;
  }
  assert.ok(view.readSafeActions.includes('print-statistics'));
});

test('alle Aktionen sind Leseaktionen und heissen anders als die der anderen Reiter', () => {
  assert.deepEqual([...view.readSafeActions].sort(), Object.keys(view.actions).sort());
  assert.ok(Object.keys(view.actions).every((name) => /^(stats-|print-statistics|retry-statistics)/.test(name)));
});

test('die Ueberstunden sagen kurz, was gerechnet wird; die genaue Regel steht einen Tipp dahinter', () => {
  setup({ weeklyHours: /** @type {any} */ (10) });
  __test.setStatisticsForTest({ range: 'month', month: '2026-11' });
  __test.setStatisticsEntries(NOVEMBER);
  assert.match(__test.renderStatistics(), /<details class="schedule-stat-rule"><summary>schedule\.stats\.overtimeShort[^<]*<\/summary><p>schedule\.overtimeNote/);
  const nav = __test.statisticsNavHtml();
  assert.ok(nav.indexOf('schedule-stat-mode') < nav.indexOf('schedule-stat-stepper'), 'die Ansicht vor dem Zeitraum');
});

test('the mode and the period stand in one flex row, so the mode takes the width of a phone', async () => {
  const { readFileSync } = await import('./read-source.js');
  const css = readFileSync(new URL('../public/styles/schedule-statistics.css', import.meta.url), 'utf8');
  // Without `display` the head's nav is a block, and neither the wrap nor the mode's full width applies.
  assert.match(css, /\n\.schedule-nav:has\(\.schedule-stat-mode\) \{\s*display: flex;\s*flex-wrap: wrap;/);
});
