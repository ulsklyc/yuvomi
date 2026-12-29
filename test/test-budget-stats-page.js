/**
 * Tests: die Statistik der Budget-Seite und ihre Diagramme als Verhalten (Budget PR 3d-1, Phase 4).
 * Modul: public/pages/budget/ (Reiter "Berichte" ueber test/budget-harness.js), die Regeln aus
 *        budget.css und panel.css ueber test/css-cascade.js
 *
 * WARUM: Hier standen Text-Leser in test-budget-ui.js (budgetPartSource('stats.ts'),
 * Ausschnitte aus renderTrendChart und wireTrendPoints, Regex auf budget.css). Sie
 * fragten, WIE der Verlauf geschrieben ist - ein Funktionsaufruf, ein Attribut im
 * Template. Diese Faelle oeffnen den Reiter, lassen den Server eine Auswertung
 * liefern und lesen, was gezeichnet ist, was ein Tastendruck aendert und was die
 * Kaskade an den gezeichneten Elementen ausrechnet.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-budget-stats-page.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBudget, entryRow, settle } from './budget-harness.js';
import { stylesheet, token, sheet, elementOf, hasState, DESKTOP, PHONE } from './css-cascade.js';
import { mediaQueries } from './overview-harness/stage.js';
import { CATEGORY_SERIES_COLORS, CATEGORY_OTHER_COLOR, TEXTURED_SERIES } from '../public/utils/budget-category-colors.ts';
import { sharePercent } from '../public/utils/money.ts';
import { contrastRatio } from '../public/utils/contrast.ts';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {Awaited<ReturnType<typeof import('./budget-harness.js').renderBudget>>} Page */

/** Das Ereignis der Buehne (die Harness setzt es fuer die Dauer eines Falls). */
const event = (/** @type {string} */ type, /** @type {Record<string, unknown>} */ init = {}) => Object.assign(new (/** @type {any} */ (globalThis).Event)(type, { bubbles: true }), init);

/** Die Tage eines Monats als Reihe: `values` ordnet Tag -> [Einnahme, Ausgabe]. */
function month(/** @type {string} */ ym, /** @type {Record<number, [number, number]>} */ values) {
  const days = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
  return Array.from({ length: days }, (_, i) => {
    const [income, expenses] = values[i + 1] ?? [0, 0];
    return { period: `${ym}-${String(i + 1).padStart(2, '0')}`, income, expenses };
  });
}

/** Eine Auswertung, wie der Server sie liefert: Summen aus Reihe und Kategorien. */
function statsOf(/** @type {{ range?: string, from: string, to: string, series: any[], byCategory: any[], comparison?: any, plans?: any }} */ d) {
  const totals = {
    income: d.series.reduce((sum, p) => sum + p.income, 0),
    expenses: d.series.reduce((sum, p) => sum + p.expenses, 0),
  };
  return { range: 'month', comparison: null, plans: null, ...d, totals };
}

/** Oktober 2026 (heute ist der 14.): Gehalt am 1., Miete am 3., Einkauf am 10., geplant am 20. */
const OKTOBER = statsOf({
  from: '2026-10-01', to: '2026-10-31',
  series: month('2026-10', { 1: [2400, 0], 3: [0, -900], 10: [0, -100], 20: [0, -50] }),
  byCategory: [
    { category: 'housing', income: 0, expenses: -900 },
    { category: 'food', income: 0, expenses: -150 },
    { category: 'Erwerbseinkommen', income: 2400, expenses: 0 },
  ],
  comparison: { income: 2000, expenses: -800 },
});
const SEPTEMBER = statsOf({
  from: '2026-09-01', to: '2026-09-30',
  series: month('2026-09', { 1: [2000, 0], 3: [0, -700], 12: [0, -100] }),
  byCategory: [
    { category: 'housing', income: 0, expenses: -700 },
    { category: 'food', income: 0, expenses: -100 },
    { category: 'Erwerbseinkommen', income: 2000, expenses: 0 },
  ],
});

/** Der Server: je Anker die Auswertung des Monats, sonst ein leerer Zeitraum. */
function statsServer(/** @type {Record<string, any>} */ byMonth) {
  return (/** @type {string} */ path) => {
    const anchor = new URL(path, 'http://x').searchParams.get('anchor') ?? '';
    const hit = byMonth[anchor.slice(0, 7)];
    if (hit) return { data: structuredClone(hit) };
    return { data: statsOf({ from: `${anchor.slice(0, 7)}-01`, to: `${anchor.slice(0, 7)}-28`, series: [], byCategory: [] }) };
  };
}
const MONATE = { '2026-10': OKTOBER, '2026-09': SEPTEMBER };

/**
 * Oeffnet den Reiter "Berichte" mit diesen Auswertungen. `options` geht an withBudget
 * (Breite, Zugriff, weitere Antworten); der Reiter steht fest und ist keine Option.
 */
function withStats(/** @type {Record<string, any>} */ byMonth, /** @type {(page: Page) => Promise<void>} */ fn, /** @type {Record<string, any>} */ options = {}) {
  return withBudget({ ...options, tab: 'reports', answers: { '/budget/stats': statsServer(byMonth), ...options.answers } }, fn);
}

/** Text wie gelesen: das geschuetzte Leerzeichen vor dem Waehrungszeichen als Leerzeichen. */
const text = (/** @type {FakeEl | null | undefined} */ el) => String(el?.textContent ?? '').replace(/\u00a0/g, ' ');
/** Ein Wert als woertliches Suchmuster. */
const escape = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Ein erwarteter Text in derselben Schreibweise. */
const plain = (/** @type {string} */ s) => s.replace(/\u00a0/g, ' ');
const attr = (/** @type {FakeEl} */ el, /** @type {string} */ name) => String(el.getAttribute(name) ?? '').replace(/\u00a0/g, ' ');
const $ = (/** @type {Page} */ page, /** @type {string} */ sel) => /** @type {FakeEl} */ (page.container.querySelector(sel));
const $$ = (/** @type {Page} */ page, /** @type {string} */ sel) => /** @type {FakeEl[]} */ ([...page.container.querySelectorAll(sel)]);
/** Die y-Werte einer Polylinie. */
const ys = (/** @type {FakeEl} */ line) => String(line.getAttribute('points')).trim().split(/\s+/).map((p) => Number(p.split(',')[1]));
const xs = (/** @type {FakeEl} */ line) => String(line.getAttribute('points')).trim().split(/\s+/).map((p) => Number(p.split(',')[0]));
/** Die Gitterlinien: Wert der Beschriftung -> y. */
function grid(/** @type {Page} */ page) {
  const labels = $$(page, '#budget-stats-trend text.chart__axis--y');
  return labels.map((el) => ({ value: Number(String(el.textContent).replace(/[^\d]/g, '')), y: Number(el.getAttribute('y')) }));
}

test('Am Telefon stehen alle drei Abschnitte der Statistik: das Einklappen gehoert der Uebersicht', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withStats({ '2026-10': OKTOBER, '2026-09': SEPTEMBER }, async (page) => {
    const sections = $$(page, '.budget-chart-section');
    assert.equal(sections.length, 3);
    for (const section of sections) assert.notEqual(css.value(section, 'display', { env: PHONE }), 'none', text(section.querySelector('h2')));
  });
});

test('Nur Betraege ohne Kurs (#3785): die Statistik nennt sie, statt den Zeitraum leer zu nennen', async () => {
  const conversion = { approx: false, rates_at: null, unconverted: [{ currency: 'JPY', income: 0, expenses: -20000, transfers: 0 }] };
  const leer = statsOf({ from: '2026-10-01', to: '2026-10-31', series: month('2026-10', {}), byCategory: [] });
  await withStats({ '2026-10': { ...leer, conversion }, '2026-09': SEPTEMBER }, async (page) => {
    assert.match(text($$(page, '.budget-conversion-note')[0]), /^budget\.missingRateNote/);
  });
});

// --------------------------------------------------------
// Verlauf: Textalternative, Achse im Bild, Ablesen ohne Zeigegeraet
// --------------------------------------------------------

test('Verlauf und Ring haben eine Textalternative mit Werten; die Bilder selbst schweigen', async () => {
  await withStats(MONATE, async (page) => {
    const trend = $(page, '#budget-stats-trend p.sr-only');
    assert.equal(text(trend), 'budget.statsTrendSummary{"periods":31,"income":"2.400,00 €","expenses":"1.050,00 €","peak":"2.400,00 €"}');
    assert.equal($(page, 'svg.budget-stats__trend').getAttribute('aria-hidden'), 'true', 'das SVG wird nicht doppelt angesagt');
    const donut = $(page, '#budget-stats-donut p.sr-only');
    assert.match(text(donut), /^budget\.statsDonutSummary\{"count":2,"top":"budget\.categoryHousing",/);
    assert.equal($(page, 'svg.budget-stats__donut').getAttribute('aria-hidden'), 'true');
    const said = $(page, '#budget-stats-donut p.sr-only');
    let next = /** @type {any} */ (said).nextSibling;
    while (next && next.nodeType !== 1) next = next.nextSibling;
    assert.ok(next?.classList.contains('budget-stats__donut-wrap'), 'der Satz steht unmittelbar vor dem Ring, nicht als Fliesstext daneben');
  });
  // Die Uebersicht macht es vor: ihre Kategoriebalken tragen eine Zusammenfassung fuer Screenreader.
  await withBudget({ entries: [entryRow({ id: 1, amount: -900, subcategory: 'rent_mortgage' })] }, async (page) => {
    const summaries = [...page.container.querySelectorAll('.budget-chart-section .sr-only')].map((el) => text(/** @type {FakeEl} */ (el)));
    assert.ok(summaries.some((s) => s.includes('budget.chartSummary{"count":1,"top":"budget.categoryHousing","pct":100}')), `die Zusammenfassung nennt Werte: ${summaries.join(' | ')}`);
  });
});

test('#3342: der Ring nennt den groessten Anteil kaufmaennisch gerundet', async () => {
  // 905 von 1000: 90,5 % - gerundet 91, abgeschnitten 90.
  const RUND = statsOf({
    from: '2026-10-01', to: '2026-10-31',
    series: month('2026-10', { 2: [0, -905], 4: [0, -95] }),
    byCategory: [{ category: 'housing', income: 0, expenses: -905 }, { category: 'food', income: 0, expenses: -95 }],
  });
  await withStats({ '2026-10': RUND }, async (page) => {
    assert.match(String($(page, '#budget-stats-donut p.sr-only').textContent), /"pct":91,/, '90,5 % rundet auf');
  });
  // 904 von 1000: 90,4 % - gerundet 90, aufgerundet 91.
  const AB = statsOf({
    from: '2026-10-01', to: '2026-10-31',
    series: month('2026-10', { 2: [0, -904], 4: [0, -96] }),
    byCategory: [{ category: 'housing', income: 0, expenses: -904 }, { category: 'food', income: 0, expenses: -96 }],
  });
  await withStats({ '2026-10': AB }, async (page) => {
    assert.match(String($(page, '#budget-stats-donut p.sr-only').textContent), /"pct":90,/, '90,4 % rundet ab');
  });
});

test('die Achse steht im Bild: Gitter und Kurve teilen dieselbe ruhige Obergrenze, nichts wird gestreckt', async () => {
  await withStats(MONATE, async (page) => {
    const svgEl = $(page, 'svg.budget-stats__trend');
    assert.equal(svgEl.getAttribute('preserveAspectRatio'), null, 'eine Kurve mit Achse darf nicht gestreckt werden');
    assert.equal(Boolean(page.container.querySelector('[class*="budget-stats__axis-"]')), false, 'keine Achse als HTML neben dem Bild');
    const lines = grid(page);
    assert.deepEqual(lines.map((l) => l.value), [3000, 1500, 0], 'drei Linien auf runder Skala');
    assert.ok(svgEl.querySelectorAll('line.chart__grid').length === 3);
    // Die Kurve misst gegen dieselbe Obergrenze: 2.400 liegt bei 80 % zwischen 0 und 3.000.
    const [top, , base] = lines;
    const expect = base.y + (top.y - base.y) * (2400 / 3000);
    const income = $(page, '.budget-stats__line--income:not(.budget-stats__future)');
    assert.equal(ys(income).at(-1), Number(expect.toFixed(1)), 'die Einnahmen stehen an ihrer Achse');
    const ticks = $$(page, '#budget-stats-trend svg text.chart__axis:not(.chart__axis--y):not(.budget-stats__mark-value):not(.budget-stats__today-label)');
    assert.ok(ticks.length >= 2, 'die Zeitachse steht im Bild');
  });
});

test('die Kurve ist aufsummiert, solange die Punkte Tage sind; das Jahr bleibt je Monat', async () => {
  await withStats(MONATE, async (page) => {
    assert.equal(String($(page, '#budget-stats-trend h2').textContent), 'budget.statsTrendTitleCumulative');
    const expense = $(page, '.budget-stats__line--expense:not(.budget-stats__future)');
    const y = ys(expense);
    assert.ok(y.every((v, i) => i === 0 || v <= y[i - 1]), 'aufsummiert faellt die Ausgabenkurve nie zurueck');
    assert.ok(y[2] < y[1], 'die Miete am 3. hebt die Kurve');
  });
  const JAHR = statsOf({
    range: 'year', from: '2026-01-01', to: '2026-12-31',
    series: Array.from({ length: 12 }, (_, i) => ({ period: `2026-${String(i + 1).padStart(2, '0')}`, income: 2000, expenses: i === 5 ? -3000 : -1000 })),
    byCategory: [{ category: 'housing', income: 0, expenses: -14000 }, { category: 'Erwerbseinkommen', income: 24000, expenses: 0 }],
  });
  await withStats({ '2026-10': JAHR, '2025-12': SEPTEMBER }, async (page) => {
    assert.equal(String($(page, '#budget-stats-trend h2').textContent), 'budget.statsTrendTitle', 'zwoelf Monatswerte vergleicht man nebeneinander');
    const y = ys($(page, '.budget-stats__line--expense'));
    assert.ok(y[5] < y[4] && y[6] > y[5], 'der teure Juni steht als Spitze, nicht als Stufe');
    assert.equal(page.container.querySelectorAll('.budget-stats__future, .budget-stats__today-label').length, 0,
      'das Jahr vergleicht Monate: keine Teilung am heutigen Tag');
  }, { preferences: { budget_stats_range: 'year' } });
});

test('die Kurve macht Einzelwerte ohne Zeigegeraet ablesbar: ein Tabstopp, Pfeiltasten, Pos1 und Ende', async () => {
  await withStats(MONATE, async (page) => {
    const group = $(page, '.budget-stats__points');
    assert.equal(group.getAttribute('role'), 'group');
    assert.equal(group.getAttribute('aria-label'), 'budget.statsPointsLabel');
    const points = $$(page, '.budget-stats__point');
    assert.equal(points.length, 31);
    assert.match(attr(points[2], 'aria-label'), /"income":"2\.400,00 €","expenses":"900,00 €"/, 'der Wert steht im Namen des Punkts');
    const stops = () => points.map((p, i) => (String(p.getAttribute('tabindex')) === '0' || /** @type {any} */ (p).tabIndex === 0 ? i : -1)).filter((i) => i >= 0);
    assert.equal(stops().length, 1, 'ein Tabstopp fuer die ganze Kurve');
    const key = (/** @type {string} */ k) => points[stops()[0]].dispatchEvent(event('keydown', { key: k, target: points[stops()[0]], preventDefault() {} }));
    key('Home');
    assert.deepEqual(stops(), [0]);
    assert.equal(page.doc.activeElement, points[0], 'der Fokus wandert mit');
    key('ArrowRight');
    assert.deepEqual(stops(), [1]);
    key('End');
    assert.deepEqual(stops(), [30]);
    key('ArrowLeft');
    assert.deepEqual(stops(), [29]);
    assert.match(text($(page, '#budget-stats-readout')), /"expenses":"1\.050,00 €"/, 'die Ableselinie nennt den gewaehlten Tag');
    // Zeigen und Fokus fuehren zur selben Anzeige.
    points[2].dispatchEvent(event('pointerover', { target: points[2] }));
    assert.match(text($(page, '#budget-stats-readout')), /"period":"[^"]*","income":"2\.400,00 €","expenses":"900,00 €"/);
    assert.ok(points[2].classList.contains('is-active'));
    points[9].dispatchEvent(event('focusin', { target: points[9] }));
    assert.match(text($(page, '#budget-stats-readout')), /"expenses":"1\.000,00 €"/);
  });
});

test('R16: die Marke erscheint erst auf Zeigen; die Ableselinie startet am beschrifteten Punkt (heute)', async () => {
  await withStats(MONATE, async (page) => {
    assert.equal($$(page, '.budget-stats__point.is-active').length, 0, 'ungefragt keine senkrechte Marke');
    assert.match(text($(page, '#budget-stats-readout')), /"income":"2\.400,00 €","expenses":"1\.000,00 €"/, 'der Stand am 14., nicht der geplante 20.');
  });
});

test('die ganze Flaeche waehlt den naechsten Tag, nicht nur der schmale Punkt', async () => {
  await withStats(MONATE, async (page) => {
    const group = $(page, '.budget-stats__points');
    /** @type {any} */ (group).getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 200, right: 1000, bottom: 200 });
    const points = $$(page, '.budget-stats__point');
    // Der Browser liest den Inline-Stil des Attributs; die Buehne haelt ihn nur als Attribut.
    for (const p of points) for (const [k, v] of String(p.getAttribute('style')).split(';').map((d) => d.split(':'))) /** @type {any} */ (p).style.setProperty(k.trim(), v.trim());
    const xOf = (/** @type {FakeEl} */ p) => Number(/** @type {any} */ (p).style.getPropertyValue('--point-x'));
    group.dispatchEvent(event('pointermove', { clientX: xOf(points[2]) * 1000 + 3, target: group }));
    assert.ok(points[2].classList.contains('is-active'), 'drei Pixel neben dem Punkt waehlen ihn');
  });
});

// --------------------------------------------------------
// Kategorien: Vergleich statt zweiter Uebersicht, Farbe, Anteil, Ring
// --------------------------------------------------------

test('die Statistik wiederholt die Uebersicht nicht: Vergleich je Kategorie gegen den Vormonat vom selben Endpunkt', async () => {
  await withStats(MONATE, async (page) => {
    assert.equal(Boolean(page.container.querySelector('#budget-stats-body .metric-grid, #budget-stats-body .metric-card--income, #budget-stats-body .metric-card--expenses')), false,
      'die drei Kennzahl-Karten der Uebersicht stehen hier nicht noch einmal');
    assert.ok(page.asked.includes('/budget/stats?range=month&anchor=2026-09-30'), `der Vorzeitraum kommt vom selben Endpunkt, verankert am Tag davor: ${page.asked.filter((p) => p.startsWith('/budget/stats')).join(', ')}`);
    const housing = $$(page, '.budget-chart-block--expenses .budget-bar-row').find((row) => /categoryHousing/.test(text(row)));
    assert.ok(housing, 'Vorbedingung: die Miete steht im Ausgabenblock');
    const trend = /** @type {FakeEl} */ (housing.querySelector('.metric-card__trend'));
    assert.ok(trend, 'die Veraenderung spricht die Trend-Sprache der Karten');
    assert.match(text(trend), /\+200,00 €/);
    assert.match(text($(page, '.budget-stats__compare-note')), /budget\.statsCompareNote\{"period":"September 2026"\}/);
  });
});

test('Fremdwaehrung (#3785): fehlt im Vorzeitraum ein Betrag, steht er mit dessen Namen da', async () => {
  const missing = { approx: false, rates_at: null, unconverted: [{ currency: 'JPY', income: 0, expenses: -20000, transfers: 0 }] };
  await withStats({ '2026-10': OKTOBER, '2026-09': { ...SEPTEMBER, conversion: missing } }, async (page) => {
    const notes = $$(page, '.budget-conversion-note').map(text);
    assert.equal(notes.length, 1);
    assert.match(notes[0], /^September 2026: budget\.missingRateNote/);
  });
});

test('#2063: off the calendar month the comparison note names the previous period with its days', async () => {
  const answers = { '/preferences': { data: { currency: 'EUR', budget_month_start: 27 } } };
  const months = { '2026-10': { ...OKTOBER, from: '2026-09-27', to: '2026-10-26' }, '2026-09': { ...SEPTEMBER, from: '2026-08-27', to: '2026-09-26' } };
  await withStats(months, async (page) => {
    assert.match(text($(page, '.budget-stats__compare-note')), /September 2026 \([^)]*27[^)]*-[^)]*26[^)]*\)/);
  }, { answers });
});

test('#2063: the budget year stands with its days, in the head and in the comparison; the stats answer decides them', async () => {
  const yearOf = (/** @type {string} */ from, /** @type {string} */ to) => ({ ...OKTOBER, range: 'year', from, to });
  const answers = {
    // The page still believes in the calendar month: the start day changed after it was opened.
    '/preferences': { data: { currency: 'EUR', budget_month_start: 1 } },
    '/budget/stats': (/** @type {string} */ path) => {
      const q = new URL(path, 'http://x').searchParams;
      if (q.get('range') !== 'year') return { data: { ...structuredClone(OKTOBER), from: '2026-09-27', to: '2026-10-26' } };
      return { data: (q.get('anchor') ?? '') < '2025-12-27' ? yearOf('2024-12-27', '2025-12-26') : yearOf('2025-12-27', '2026-12-26') };
    },
  };
  await withStats(MONATE, async (page) => {
    const head = () => text($(page, '#budget-label'));
    assert.match(head(), /^Oktober 2026\s.*27.*26/, head());
    await page.tap('[data-stats-range="year"]');
    await page.quiet();
    assert.match(head(), /^2026\s.*2025-12-27.*2026-12-26/, head());
    assert.match(text($(page, '.budget-stats__compare-note')), /2025 \([^)]*2024[^)]*2025[^)]*\)/);
    // On the phone the label is 96px between the arrows and the days of a year take 140px on one line.
    const css = stylesheet('../public/styles/budget.css');
    assert.equal(css.value($(page, '.budget-nav__days'), 'white-space', { env: PHONE }), 'normal');
    assert.equal(css.value($(page, '.budget-nav__days'), 'white-space', { env: DESKTOP }), 'nowrap');
  }, { answers });
});

test('jeder Block misst nach seinem eigenen Maximum; Betraege stehen ohne Vorzeichen', async () => {
  await withStats(MONATE, async (page) => {
    for (const kind of ['expenses', 'income']) {
      const scales = $$(page, `.budget-chart-block--${kind} .budget-bar-row__fill`).map((fill) => Number(/--bar-scale:([\d.]+)/.exec(String(fill.getAttribute('style')))?.[1]));
      assert.equal(Math.max(...scales), 1, `${kind}: der groesste Betrag fuellt seine Bahn`);
    }
    assert.equal(text($(page, '.budget-chart-block--expenses .budget-chart-block__total')), '1.050,00 €', 'die Summe des Blocks ohne Minus');
  });
});

test('Ausgabenbalken tragen die Farbe ihres Ringsegments und ihren Anteil - keine zweite Legende (R14 P8)', async () => {
  await withStats(MONATE, async (page) => {
    const rows = $$(page, '.budget-chart-block--expenses .budget-bar-row');
    const strokes = $$(page, '.budget-stats__donut-arcs circle:not(.budget-stats__donut-texture)').map((c) => c.getAttribute('stroke'));
    const fills = rows.map((row) => /--bar-fill:([^;]+)/.exec(String(row.querySelector('.budget-bar-row__track')?.getAttribute('style')))?.[1]);
    assert.deepEqual(fills, strokes, 'Balken und Segment einer Kategorie teilen die Farbe, in derselben Reihenfolge');
    assert.deepEqual(rows.map((row) => text(row.querySelector('.budget-bar-row__share'))), [sharePercent(900, 1050), sharePercent(150, 1050)].map(plain));
    assert.equal($$(page, '.budget-chart-block--income .budget-bar-row__share').length, 0, 'bei Einnahmen kein Anteil');
    assert.equal(Boolean(page.container.querySelector('.budget-stats__legend--wrap')), false, 'die Ringlegende zaehlt nicht alles ein zweites Mal auf');
    const css = stylesheet('../public/styles/budget.css');
    const fill = /** @type {FakeEl} */ (rows[0].querySelector('.budget-bar-row__fill'));
    assert.equal(css.value(fill, 'display', { env: DESKTOP }), 'block');
    assert.equal(css.value(fill, 'background-color', { env: DESKTOP }), token(String(strokes[0]).slice(4, -1)), 'die Fuellung malt in der Farbe ihrer Kategorie');
  });
});

test('R19: ein Segment traegt die Farbe seiner Katalogstelle, nicht seines Rangs', async () => {
  // Lebensmittel steht im Katalog hinter Wohnen (Farbe 2), traegt hier aber den
  // groessten Betrag: nach Rang bekaeme es Farbe 1 und tauschte sie mit Wohnen.
  const KATALOG = statsOf({
    from: '2026-10-01', to: '2026-10-31',
    series: month('2026-10', { 2: [0, -100], 4: [0, -900] }),
    byCategory: [{ category: 'food', income: 0, expenses: -900 }, { category: 'housing', income: 0, expenses: -100 }],
  });
  await withStats({ '2026-10': KATALOG }, async (page) => {
    const arcs = $$(page, '.budget-stats__donut-arcs circle:not(.budget-stats__donut-texture)');
    assert.equal(arcs.length, 2, 'Vorbedingung: zwei Segmente, das groesste zuerst');
    assert.deepEqual(arcs.map((c) => String(c.getAttribute('stroke'))), [CATEGORY_SERIES_COLORS[1], CATEGORY_SERIES_COLORS[0]],
      'Lebensmittel in Farbe 2, Wohnen in Farbe 1 - wie in jedem anderen Zeitraum');
  });
});

test('der Anteil rechnet ueber dieselbe Stelle wie die Uebersicht: unter einem halben Prozent steht "<1 %"', async () => {
  const KLEIN = statsOf({
    from: '2026-10-01', to: '2026-10-31',
    series: month('2026-10', { 2: [0, -999], 4: [0, -1] }),
    byCategory: [{ category: 'housing', income: 0, expenses: -999 }, { category: 'food', income: 0, expenses: -1 }],
  });
  await withStats({ '2026-10': KLEIN }, async (page) => {
    const shares = $$(page, '.budget-chart-block--expenses .budget-bar-row__share').map(text);
    assert.deepEqual(shares, [sharePercent(999, 1000), sharePercent(1, 1000)].map(plain));
    assert.match(shares[1], /^<1\s?%$/, 'eine eigene Rundung zeigte "0 %"');
  });
});

/** Neun Ausgabenkategorien: mehr als die Palette Farben hat. */
const VIELE = statsOf({
  from: '2026-10-01', to: '2026-10-31',
  series: month('2026-10', { 2: [0, -1000] }),
  byCategory: ['housing', 'food', 'transport', 'personal_health', 'leisure', 'shopping_clothing', 'education', 'financial_other', 'subscriptions']
    .map((category, i) => ({ category, income: 0, expenses: -(200 - i * 10) })),
});

test('der Ring wiederholt keine Farbe, borgt keinen Modulton und buendelt jenseits der Palette in eine neutrale Scheibe', async () => {
  await withStats({ '2026-10': VIELE }, async (page) => {
    const arcs = $$(page, '.budget-stats__donut-arcs circle:not(.budget-stats__donut-texture)');
    const strokes = arcs.map((c) => String(c.getAttribute('stroke')));
    assert.equal(arcs.length, CATEGORY_SERIES_COLORS.length, 'so viele Segmente wie Farben');
    assert.equal(new Set(strokes).size, strokes.length, 'keine Farbe doppelt');
    assert.ok(!strokes.some((s) => /--module-/.test(s)), 'Modultoene tragen eine andere Bedeutung');
    assert.equal(strokes.at(-1), CATEGORY_OTHER_COLOR, 'die Sammelscheibe ist neutral');
    // Vorbedingung, kein Beleg: in VIELE fallen die Betraege in Katalogreihenfolge,
    // Rang und Katalogstelle sind hier dasselbe. Den Unterschied misst der R19-Fall.
    assert.deepEqual(strokes.slice(0, -1), CATEGORY_SERIES_COLORS.slice(0, 6), 'Vorbedingung: die ersten sechs Katalogfarben');
    assert.match(text($(page, '#budget-stats-donut p.sr-only')), /"count":7,/);
    // 2 Einheiten Fuge zwischen den Segmenten: der Bogen ist um 2 kuerzer als sein Anteil.
    const C = 2 * Math.PI * 60;
    const total = VIELE.byCategory.reduce((sum, c) => sum - c.expenses, 0);
    const first = Number(String(arcs[0].getAttribute('stroke-dasharray')).split(' ')[0]);
    assert.equal(first, Number((200 / total * C - 2).toFixed(2)), 'Fugen zwischen den Segmenten');
  });
});

test('R20: die Schraffur folgt der Kategorie in Ring, Statistik-Balken, Uebersicht und Plan', async () => {
  const hatched = 'shopping_clothing';
  assert.ok(TEXTURED_SERIES.includes(5), 'Vorbedingung: Katalogstelle 6 traegt die Schraffur');
  await withStats({ '2026-10': VIELE }, async (page) => {
    const fill = $$(page, '.budget-chart-block--expenses .budget-bar-row__fill').find((f) => String(f.getAttribute('data-bar-key')) === `expenses:${hatched}`);
    assert.equal(fill?.getAttribute('data-texture'), 'hatch', 'Statistik: Kategoriebalken');
    assert.equal($$(page, '.budget-chart-block--expenses .budget-bar-row__fill[data-texture]').length, TEXTURED_SERIES.length, 'nur die Serien mit Schraffur');
    const textured = $$(page, '.budget-stats__donut-texture');
    assert.equal(textured.length, 1, 'Katalogstelle 7 liegt in der Sammelscheibe - ein schraffiertes Segment');
    assert.equal(textured[0].getAttribute('stroke'), 'url(#budget-donut-hatch)', 'das Segment malt das Muster');
    assert.ok(page.container.querySelector('pattern#budget-donut-hatch rect.budget-stats__hatch-line'), 'das Muster steht im Ring');
    const css = stylesheet('../public/styles/budget.css');
    assert.match(String(css.value(/** @type {FakeEl} */ (fill), 'background-image', { env: DESKTOP })), new RegExp(escape(token('--chart-texture-ink'))), 'Balken: Schraffur aus --chart-texture-ink');
    const scale = /--bar-scale:([\d.]+)/.exec(String(fill?.getAttribute('style')))?.[1];
    const tile = token('--chart-texture-tile');
    assert.equal(css.value(/** @type {FakeEl} */ (fill), 'background-size', { env: DESKTOP }), `calc(${tile} / ${scale}) ${tile}`, 'Kachel gegen scaleX ausgeglichen');
    assert.equal(css.value(/** @type {FakeEl} */ (page.container.querySelector('.budget-stats__hatch-line')), 'fill', { env: DESKTOP }), token('--chart-texture-ink'), 'das Ringmuster aus derselben Tinte');
  });
  const entries = VIELE.byCategory.map((c, i) => entryRow({ id: i + 1, category: c.category, amount: c.expenses, date: '2026-10-05' }));
  await withBudget({ entries }, async (page) => {
    const fill = /** @type {FakeEl} */ (page.container.querySelector(`.budget-bar-row__fill[data-bar-key="expenses:${hatched}"], .budget-bar-row[data-category="${hatched}"] .budget-bar-row__fill`));
    assert.equal(fill?.getAttribute('data-texture'), 'hatch', 'Uebersicht: Kategoriebalken');
  });
  // Die Unterkategorien tragen Farbe und Schraffur ihrer Kategorie.
  const split = [
    ...entries.filter((e) => e.category !== hatched),
    entryRow({ id: 50, category: hatched, subcategory: 'shoes', amount: -100, date: '2026-10-06' }),
    entryRow({ id: 51, category: hatched, subcategory: 'coats', amount: -60, date: '2026-10-07' }),
  ];
  await withBudget({ entries: split }, async (page) => {
    await page.tap(`button[data-category-filter="${hatched}"]`);
    const subs = $$(page, `[data-subcategory-category="${hatched}"] .budget-bar-row__fill`);
    assert.equal(subs.length, 2, 'Vorbedingung: zwei Unterkategorien');
    assert.deepEqual(subs.map((f) => f.getAttribute('data-texture')), ['hatch', 'hatch'], 'Uebersicht: Unterkategorien');
  });
  const plans = { plans: [{ category: hatched, planned: 400, actual: 170, ratio: 0.425, over: false, remaining: 230 }], savings: null, isCurrentMonth: true };
  await withBudget({ entries, tab: 'plan', answers: { '/budget/plans': { data: plans } } }, async (page) => {
    const row = /** @type {FakeEl} */ (page.container.querySelector(`.budget-plan-row[data-category="${hatched}"]`));
    assert.equal(row?.getAttribute('data-texture'), 'hatch', 'Planbalken');
    const css = stylesheet('../public/styles/budget.css');
    assert.match(String(css.value(/** @type {FakeEl} */ (row.querySelector('.budget-plan-row__fill')), 'background-image', { env: DESKTOP })), new RegExp(escape(token('--chart-texture-ink'))), 'Planbalken in derselben Regel');
  });
});

// --------------------------------------------------------
// Bahn: die Statistik teilt die Zweispalte der Uebersicht (A5 P2-5, R16, R17)
// --------------------------------------------------------

/** Die Modulflaeche ab 960px (Container `budget-page`). */
const WIDE = { ...DESKTOP, containers: { 'budget-page': 1000 } };
const NARROW = { ...DESKTOP, containers: { 'budget-page': 700 } };

test('ab 960px Modulflaeche steht die Statistik auf der Budget-Bahn: Verlauf links, Ring rechts daneben, Balken darunter ueber die ganze Bahn', async () => {
  await withStats(MONATE, async (page) => {
    const cells = $$(page, '.budget-stats__grid > [id]').map((el) => el.getAttribute('id'));
    assert.deepEqual(cells, ['budget-stats-trend', 'budget-stats-donut', 'budget-stats-cat'], 'Verlauf, Ring, Balken - der Ring ist der Kopf der Kategorieliste');
    const css = stylesheet('../public/styles/budget.css');
    const grid = $(page, '.budget-stats__grid');
    const [trend, donut, cat] = ['#budget-stats-trend', '#budget-stats-donut', '#budget-stats-cat'].map((sel) => $(page, sel));
    assert.equal(css.value(grid, 'display', { env: WIDE }), 'grid');
    assert.notEqual(css.value(grid, 'display', { env: NARROW }), 'grid', 'darunter bleibt alles untereinander');
    // Dieselben Spalten wie die Uebersicht, sonst endet die Bahn je Reiter woanders.
    // Neben das Raster gesetzt, im selben Seitentraeger: dort gelten dieselben Masse.
    grid.insertAdjacentHTML('afterend', '<div class="budget-overview"></div>');
    const overview = /** @type {FakeEl} */ (grid.parentNode?.querySelector(':scope > .budget-overview'));
    const fresh = stylesheet('../public/styles/budget.css');
    assert.ok(fresh.value(grid, 'grid-template-columns', { env: WIDE }), 'das Raster nennt Spalten');
    assert.equal(fresh.value(grid, 'grid-template-columns', { env: WIDE }), fresh.value(overview, 'grid-template-columns', { env: WIDE }));
    assert.equal(css.value(trend, 'grid-column', { env: WIDE }), '1');
    assert.deepEqual([css.value(donut, 'grid-column', { env: WIDE }), css.value(donut, 'grid-row', { env: WIDE })], ['2', '1'], 'der Ring endet mit der ersten Zeile');
    assert.ok(!['sticky'].includes(String(css.value(donut, 'position', { env: WIDE }))), 'kein Anheften');
    assert.equal(css.value(cat, 'grid-column', { env: WIDE }), '1 / -1', 'die Balken nehmen die ganze Bahn');
    assert.equal(css.value(/** @type {FakeEl} */ (cat.querySelector('.budget-chart-section')), 'max-width', { env: WIDE }), 'none', 'bis zur Bahn, nicht bis zum Lesemass');
  });
});

test('R17: in der Statistik stehen Ausgaben und Einnahmen nebeneinander, der Name in der Zeilentypo; die Uebersicht bleibt kompakt', async () => {
  await withStats(MONATE, async (page) => {
    const css = stylesheet('../public/styles/budget.css');
    const chart = $(page, '#budget-stats-cat .budget-chart');
    assert.equal(css.value(chart, 'display', { env: WIDE }), 'grid');
    assert.equal(css.value(chart, 'grid-template-columns', { env: WIDE }), 'repeat(2, minmax(0, 1fr))', 'zwei Bloecke statt einer 830px langen Bahn');
    const label = $(page, '#budget-stats-cat .budget-bar-row__label');
    const amount = $(page, '#budget-stats-cat .budget-bar-row__amount');
    const at480 = { ...DESKTOP, containers: { 'budget-page': 600 } };
    assert.equal(css.value(label, 'font-size', { env: at480 }), token('--type-secondary'), 'Lesetext statt Caption');
    assert.equal(css.value(label, 'color', { env: at480 }), token('--color-text-primary'));
    assert.equal(css.value(amount, 'font-size', { env: at480 }), token('--type-secondary'));
    // Dieselbe Zeile ausserhalb der Statistik: die kompakte Form.
    page.container.insertAdjacentHTML('beforeend', '<div class="budget-bar-row"><div class="budget-bar-row__label">x</div><div class="budget-bar-row__amount">1</div></div>');
    const plainRow = /** @type {FakeEl} */ ([...page.container.querySelectorAll('.budget-bar-row')].at(-1));
    const fresh = stylesheet('../public/styles/budget.css');
    assert.equal(fresh.value(/** @type {FakeEl} */ (plainRow.querySelector('.budget-bar-row__label')), 'font-size', { env: at480 }), token('--type-caption'));
    assert.equal(fresh.value(/** @type {FakeEl} */ (plainRow.querySelector('.budget-bar-row__amount')), 'font-size', { env: at480 }), token('--type-caption'));
  });
});

test('Statistik: alle Bahnen eines Blocks sind gleich lang - die Zeilen teilen per subgrid die Spalten ihres Blocks (Re-Critique 2026-10-17)', async () => {
  await withStats(MONATE, async (page) => {
    const css = stylesheet('../public/styles/budget.css');
    const rows = $(page, '#budget-stats-cat .budget-chart-block__rows');
    const row = /** @type {FakeEl} */ (rows.querySelector('.budget-bar-row'));
    const at = { ...DESKTOP, containers: { 'budget-page': 600 } };
    assert.equal(css.value(rows, 'display', { env: at }), 'grid');
    assert.equal(css.value(rows, 'grid-template-columns', { env: at }), '168px minmax(0, 1fr) auto');
    assert.equal(css.value(row, 'grid-template-columns', { env: at }), 'subgrid');
    assert.equal(css.value(row, 'grid-column', { env: at }), '1 / -1');
    assert.notEqual(css.value(row, 'grid-template-columns', { env: { ...at, supports: false } }), 'subgrid', 'ohne subgrid bleibt das Zeilenraster');
    assert.notEqual(css.value(row, 'grid-template-columns', { env: { ...DESKTOP, containers: { 'budget-page': 400 } } }), 'subgrid', 'erst ab der Dreispalten-Stufe');
  });
});

// --------------------------------------------------------
// R17: heute teilt die Kurve, mobil eine hoehere Flaeche, Leerzustand mit Handlung
// --------------------------------------------------------

test('R17: die Kurve teilt sich am heutigen Tag - was war, durchgezogen, was kommt, punktiert', async () => {
  await withStats(MONATE, async (page) => {
    const group = $(page, 'g.budget-stats__lines');
    const future = /** @type {FakeEl[]} */ ([...group.querySelectorAll('.budget-stats__future')]);
    assert.deepEqual(future.map((l) => l.classList.contains('budget-stats__line--income') ? 'income' : 'expense'), ['income', 'expense'], 'beide Serien laufen ab heute punktiert weiter, in der Gruppe, die sich einzeichnet');
    const past = $(page, '.budget-stats__line--expense:not(.budget-stats__future)');
    assert.equal(xs(past).length, 14, 'die gebuchte Kurve endet heute (14.)');
    assert.equal(xs(future[1])[0], xs(past).at(-1), 'die Zukunft beginnt am selben Punkt - keine Luecke');
    assert.equal(Number(ys(future[1]).at(-1)) < Number(ys(past).at(-1)), true, 'der geplante 20. hebt die Zukunft');
    const today = $(page, 'line.budget-stats__today');
    assert.equal(Number(today.getAttribute('x1')), xs(past).at(-1), 'die Marke steht am heutigen Punkt');
    assert.equal(text($(page, '.budget-stats__today-label')), 'common.today', 'die Marke nennt den Tag');
    const css = stylesheet('../public/styles/budget.css');
    const dash = css.value(future[0], 'stroke-dasharray', { env: DESKTOP });
    assert.ok(dash && dash !== 'none', `die Zukunft ist gestrichelt (${dash})`);
    assert.equal(css.value(past, 'stroke-dasharray', { env: DESKTOP }) ?? 'none', 'none', 'das Gebuchte nicht');
  });
  // Ein vergangener Monat bleibt eine durchgezogene Kurve.
  await withStats(MONATE, async (page) => {
    await page.tap('#budget-prev');
    await settle(20);
    assert.match(text($(page, '#budget-stats-readout')), /2026-09/, 'Vorbedingung: der September steht');
    assert.equal($$(page, '.budget-stats__future').length, 0);
    assert.equal(Boolean(page.container.querySelector('.budget-stats__today')), false);
  });
});

test('Verlauf: die Legende nennt den Wert des Heute-Punkts, der Rest steht als geplant daneben (Re-Critique 2026-10-17)', async () => {
  await withStats(MONATE, async (page) => {
    const items = $$(page, '.budget-stats__legend-item');
    assert.match(text(items[1]), /^budget\.statsExpenses · 1\.000,00 €/, 'dieselbe Zahl wie der beschriftete Punkt');
    assert.equal(text(items[1].querySelector('.budget-stats__legend-planned')), 'budget.statsPlannedRest{"amount":"50,00 €"}', 'was danach eingetragen ist, steht getrennt');
    assert.match(text(items[1].querySelector('.metric-card__trend')), /\+250,00 €/, 'der Vergleich rechnet mit dem ganzen Zeitraum (1.050 gegen 800)');
    const marks = $$(page, 'text.budget-stats__mark-value').map(text);
    assert.ok(marks.includes('1.000 €'), `der Punkt traegt denselben Wert: ${marks.join(', ')}`);
  });
  await withStats(MONATE, async (page) => {
    await page.tap('#budget-prev');
    await settle(20);
    assert.equal(Boolean(page.container.querySelector('.budget-stats__legend-planned')), false, 'ein abgeschlossener Zeitraum nennt seine Summe');
    assert.match(text($$(page, '.budget-stats__legend-item')[1]), /^budget\.statsExpenses · 800,00 €/);
  });
});

test('R17: mobil rechnet der Verlauf auf einer hoeheren Flaeche und sagt ihr Seitenverhaeltnis an; Kurve und Punkte teilen sie', async () => {
  await withStats(MONATE, async (page) => {
    const svgEl = $(page, 'svg.budget-stats__trend');
    assert.equal(svgEl.getAttribute('viewBox') ?? svgEl.getAttribute('viewbox'), '0 0 600 300');
    assert.equal(svgEl.getAttribute('style'), 'aspect-ratio: 600 / 300', '`.chart` traegt 600/200 - die hoehere Flaeche sagt ihres selbst an');
    const [top, , base] = grid(page);
    assert.ok(base.y > 200, `die Grundlinie liegt in der hoeheren Flaeche (${base.y})`);
    // Die Kurve misst auf derselben hoeheren Flaeche: 2.400 liegt bei 80 % zwischen 0 und 3.000.
    const income = $(page, '.budget-stats__line--income:not(.budget-stats__future)');
    assert.equal(ys(income).at(-1), Number((base.y + (top.y - base.y) * (2400 / 3000)).toFixed(1)), 'die Einnahmen stehen an der mobilen Achse');
    const area = String($(page, '.budget-stats__area').getAttribute('points')).trim().split(' ');
    assert.equal(Number(area[0].split(',')[1]), base.y, 'die Flaeche schliesst auf der mobilen Grundlinie');
    assert.equal(Number($(page, '.budget-stats__mark--income').getAttribute('y1')), ys(income).at(-1), 'der beschriftete Punkt sitzt auf der Kurve');
    assert.equal(Number($(page, 'line.budget-stats__today').getAttribute('y2')), base.y, 'die Heute-Marke reicht bis zur mobilen Grundlinie');
    const ticks = $$(page, '#budget-stats-trend svg text.chart__axis:not(.chart__axis--y):not(.budget-stats__mark-value):not(.budget-stats__today-label)');
    assert.ok(ticks.length >= 2 && ticks.every((el) => Number(el.getAttribute('y')) > 200), `die Zeitachse steht unter der hoeheren Flaeche: ${ticks.map((el) => el.getAttribute('y')).join(', ')}`);
    const points = $$(page, '.budget-stats__point');
    const lastX = Number(/--point-x:([\d.]+)/.exec(String(points.at(-1)?.getAttribute('style')))?.[1]);
    assert.equal(lastX, Number((Number(xs($(page, '.budget-stats__future.budget-stats__line--expense')).at(-1)) / 600).toFixed(4)), 'die Ablesepunkte rechnen mit derselben Geometrie');
  }, { width: 390 });
  await withStats(MONATE, async (page) => {
    const svgEl = $(page, 'svg.budget-stats__trend');
    assert.equal(svgEl.getAttribute('viewBox') ?? svgEl.getAttribute('viewbox'), '0 0 600 200');
    assert.equal(svgEl.getAttribute('style'), null, 'am Desktop traegt `.chart` das Verhaeltnis');
  });
});

test('R17: der Verlauf zeichnet neu, wenn das Fenster die Schwelle kreuzt - mit einem Lauscher, der geht, wenn das Panel geht', async () => {
  await withStats(MONATE, async (page) => {
    const viewBox = () => { const el = $(page, 'svg.budget-stats__trend'); return el.getAttribute('viewBox') ?? el.getAttribute('viewbox'); };
    assert.equal(viewBox(), '0 0 600 200');
    // Ein Zwischenschritt ueber der Schwelle: lauschte der Verlauf auf eine andere
    // Breite als die, nach der er rechnet, kippte er hier und nicht bei 639.
    page.stage.resize(700);
    await settle(10);
    assert.equal(viewBox(), '0 0 600 200', '700px: noch die flache Flaeche');
    page.stage.resize(390);
    await settle(10);
    assert.equal(viewBox(), '0 0 600 300', 'unter der Schwelle: die hoehere Flaeche');
    assert.ok($(page, 'g.budget-stats__lines polyline'), 'die Kurve steht wieder');
    page.stage.resize(1280);
    await settle(10);
    assert.equal(viewBox(), '0 0 600 200');
    // Ein zweiter Aufbau (Zeitraumwechsel) haengt keinen zweiten Lauscher an.
    const listening = () => /** @type {any} */ (page.stage.window).matchMedia.listening('(max-width: 639px)');
    assert.equal(listening(), 1, 'Vorbedingung: der Verlauf lauscht');
    await page.tap('#budget-prev');
    await settle(20);
    await page.tap('#budget-next');
    await settle(20);
    assert.equal(listening(), 1, 'ein Lauscher, nicht einer je Aufbau');
    // Geht das Panel, meldet der naechste Wechsel den Lauscher ab.
    page.container.replaceChildren();
    page.stage.resize(390);
    await settle(10);
    assert.equal(listening(), 0, 'ohne Panel kein Lauscher mehr');
  });
});

test('R17: der Leerzustand der Statistik traegt eine Handlung - nur fuer den, der schreiben darf; der Eintrag landet im gezeigten Zeitraum (#1775)', async () => {
  await withStats({}, async (page) => {
    const add = $(page, '#budget-stats-empty-add');
    assert.ok(add, 'wer schreiben darf, legt von hier den Eintrag an');
    await page.tap('#budget-prev');
    await settle(20);
    await page.tap('#budget-stats-empty-add');
    await settle(20);
    const panel = await page.dialog();
    assert.equal(/** @type {any} */ (panel.querySelector('#bm-date')).value, '2026-09-01', 'ein vergangener Monat: sein Erster, nicht der Monat der Liste');
  });
  await withStats({}, async (page) => {
    await page.tap('#budget-stats-empty-add');
    await settle(20);
    const panel = await page.dialog();
    assert.equal(/** @type {any} */ (panel.querySelector('#bm-date')).value, '2026-10-14', 'enthaelt der Zeitraum heute, bleibt es heute');
  });
  await withStats({}, async (page) => {
    assert.ok(page.container.querySelector('#budget-stats-body .empty-state'), 'Vorbedingung: der Leerzustand steht');
    assert.equal(Boolean(page.container.querySelector('#budget-stats-empty-add')), false, 'bei `read` bleibt die Auskunft');
  }, { access: 'read' });
});

test('die Buehne beantwortet keine Abfrage still falsch: unbekannte Syntax, Einheit und Merkmale werfen, rem rechnet mit 16px', () => {
  // Der Verlauf kippt an `(max-width: 639px)`. Verstuende die Buehne eine Abfrage
  // nicht und antwortete `false`, maesse jeder Fall dahinter blind die flache Seite.
  const at = mediaQueries(1000, { pointer: 'fine' }, 700);
  assert.equal(at('(max-width: 639px)').matches, false);
  assert.equal(at('(min-width: 62.5rem)').matches, true, '62,5rem sind 1000px');
  assert.equal(at('(min-width: 63rem)').matches, false, '63rem sind 1008px, nicht 63px');
  assert.equal(at('screen and (min-width: 900px)').matches, true);
  assert.throws(() => at('(width < 640px)'), /versteht die Buehne nicht/, 'Range-Syntax');
  assert.throws(() => at('(max-width: 40em)'), /versteht die Buehne nicht/, 'eine Einheit ausser px und rem');
  assert.equal(at('(max-height: 700px)').matches, true, 'die Hoehe zaehlt mit');
  assert.equal(at('(max-height: 699px)').matches, false);
  assert.equal(at('(min-height: 701px)').matches, false);
  assert.equal(at('(min-height: 700px)').matches, true);
  assert.equal(at('(pointer: fine)').matches, true);
  assert.equal(at('(pointer: coarse)').matches, false, 'ein vorgegebenes Merkmal mit anderem Wert ist nicht erfuellt');
  assert.throws(() => at('(orientation: portrait)'), /versteht die Buehne nicht/, 'ein Merkmal ohne Vorgabe');
  assert.throws(() => at('(min-width: 900px), (orientation: portrait)'), /versteht die Buehne nicht/, 'auch hinter einem Treffer');
});

test('Verlauf: "Heute" steht ueber der obersten Linie, Flaeche und Punktwerte sind lesbar, gestrichelt ist nur die Zukunft', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withStats(MONATE, async (page) => {
    const value = (/** @type {string} */ sel, /** @type {string} */ prop) => css.value($(page, sel), prop, { env: DESKTOP });
    const label = $(page, '.budget-stats__today-label');
    const top = Math.min(...[...page.container.querySelectorAll('#budget-stats-trend svg line')].map((l) => Number(l.getAttribute('y1'))));
    assert.ok(Number(label.getAttribute('y')) <= top && /^-/.test(String(label.getAttribute('dy'))), `${label.getAttribute('y')} gegen ${top}`);
    assert.notEqual(label.getAttribute('dominant-baseline'), 'hanging');
    assert.ok($(page, '.budget-stats__card .budget-stats__trend-wrap'), 'das Diagramm steht auf einem Traeger');
    assert.deepEqual([value('.budget-stats__card', 'background-color'), value('.budget-stats__card', 'border-radius')], [token('--color-surface'), token('--radius-lg')]);
    assert.equal($(page, '.budget-stats__area').getAttribute('fill'), `url(#${$(page, 'linearGradient').id})`);
    assert.equal(value('.budget-stats__area-to', 'stop-opacity'), '0', 'die Flaeche laeuft auf 0 aus');
    // Punkt mit Wert: in der Gruppe, die sich einzeichnet, in Textfarbe mit Hof.
    assert.ok($(page, 'g.budget-stats__lines text.budget-stats__mark-value'));
    assert.equal(value('.budget-stats__mark-value', 'fill'), token('--color-text-primary'));
    assert.equal(value('.budget-stats__mark-value', 'paint-order'), 'stroke');
    for (const [kind, tone] of /** @type {const} */ ([['income', '--color-success'], ['expense', '--color-text-secondary']])) {
      const stroke = String(value(`.budget-stats__line--${kind}`, 'stroke'));
      assert.equal(stroke, token(tone), kind);
      assert.ok(Number(contrastRatio(stroke, token('--color-surface'))) >= 3, `${kind}: Grafikkontrast 3:1`);
      const dark = elementOf('<html data-theme="dark"></html>', 'html');
      const inDark = (/** @type {string} */ name) => sheet('tokens.css').resolve(`var(${name})`, dark);
      assert.notEqual(inDark('--color-surface'), token('--color-surface'), 'Vorbedingung: die Werte des dunklen Themes');
      assert.ok(Number(contrastRatio(inDark(tone), inDark('--color-surface'))) >= 3, `${kind}: 3:1 auch im dunklen Theme`);
      assert.deepEqual([value(`.budget-stats__line--${kind}`, 'stroke-linejoin'), value(`.budget-stats__line--${kind}`, 'stroke-linecap')], ['round', 'round']);
    }
    for (const el of $$(page, '#budget-stats-trend *')) {
      assert.equal(el.getAttribute('stroke-dasharray'), null, `${el.className}: das Strichmuster steht im Stylesheet`);
      if (!el.classList.contains('budget-stats__future')) assert.equal(css.value(el, 'stroke-dasharray', { env: DESKTOP }) ?? 'none', 'none', String(el.className));
      assert.doesNotMatch(String(css.value(el, 'border-top-style', { env: DESKTOP }) ?? ''), /dashed/, 'auch die Legende strichelt nicht');
    }
  });
});

test('Der Ring nennt seine Summe in der Mitte und was er teilt, mittig auf seinem Traeger', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withStats(MONATE, async (page) => {
    assert.deepEqual([text($(page, '.budget-stats__donut-total')), text($(page, '.budget-stats__donut-label'))], ['1.050 €', 'budget.statsExpenses']);
    assert.equal($(page, '.budget-stats__donut-total').getAttribute('text-anchor'), 'middle');
    const value = (/** @type {string} */ sel, /** @type {string} */ prop) => css.value($(page, sel), prop, { env: DESKTOP });
    assert.deepEqual([value('.budget-stats__donut-total', 'font-variant-numeric'), value('.budget-stats__donut-total', 'fill')], ['tabular-nums', token('--color-text-primary')]);
    assert.equal(value('.budget-stats__donut-wrap', 'justify-content'), 'center');
    assert.deepEqual($$(page, '#budget-stats-donut p').map((p) => p.className), ['sr-only'], 'kein sichtbarer Fliesstext daneben');
  });
});

test('Die Zielmarke (#1689) wird von ihrer Bahn nicht beschnitten und steht in RTL auf der Seite des Balkens', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withStats({ ...MONATE, '2026-10': { ...OKTOBER, plans: { housing: 800 } } }, async (page) => {
    const marker = $(page, '.budget-bar-row__target');
    const track = /** @type {FakeEl} */ (marker.closest('.budget-bar-row__track'));
    assert.equal(css.value(marker, 'top', { env: DESKTOP }), '-3px', 'sie ragt ueber die Bahn');
    assert.equal(css.value(track, 'overflow', { env: DESKTOP, state: hasState() }), 'visible');
    assert.ok(!css.value(marker, 'left', { env: DESKTOP }), 'logische Kante statt links');
    const other = $$(page, '.budget-bar-row__track').find((el) => !el.querySelector('.budget-bar-row__target'));
    assert.equal(css.value(/** @type {FakeEl} */ (other), 'overflow', { env: DESKTOP, state: hasState() }), 'hidden', 'ohne Marke bleibt die Bahn beschnitten');
  });
});

test('D8: eine Veraenderung traegt keine Warnfarbe, rot ist erst der ueberschrittene Plan', async () => {
  const css = stylesheet('../public/styles/budget.css');
  await withStats({ ...MONATE, '2026-10': { ...OKTOBER, plans: { housing: 800, food: 150 } } }, async (page) => {
    const trends = $$(page, '.metric-card__trend');
    assert.ok(trends.length >= 2);
    for (const el of trends) assert.doesNotMatch(String(el.className), /--(good|bad|positive|negative)\b/, String(el.className));
    const of = (/** @type {string} */ key) => /** @type {FakeEl} */ ($(page, `[data-bar-key="expenses:${key}"]`).closest('.budget-bar-row')?.querySelector('.budget-bar-row__of'));
    assert.equal(css.value(of('housing'), 'color', { env: DESKTOP }), token('--color-danger'), '900 von 800');
    assert.notEqual(css.value(of('food'), 'color', { env: DESKTOP }), token('--color-danger'), 'genau am Plan ist nicht darueber');
  });
});

test('Der Planbalken traegt die Farbe seiner Kategorie wie die Uebersicht, der Zustand spricht mit Zeichen und Text', async () => {
  const entries = [entryRow({ id: 1, category: 'housing', amount: -900, date: '2026-10-05' }), entryRow({ id: 2, category: 'food', amount: -100, date: '2026-10-06' })];
  const css = stylesheet('../public/styles/budget.css');
  /** @type {Record<string, unknown>} */
  const want = {};
  await withBudget({ entries }, async (page) => {
    for (const key of ['housing', 'food']) want[key] = css.value($(page, `[data-bar-key="expenses:${key}"]`), 'background-color', { env: DESKTOP });
  });
  assert.notEqual(want.housing, want.food);
  // Die Statistik teilt Farbe und Bahn, kuerzt aber nie: auch einspaltig stehen alle Zeilen.
  await withStats(MONATE, async (page) => {
    for (const key of ['housing', 'food']) {
      const fill = $(page, `[data-bar-key="expenses:${key}"]`);
      assert.equal(css.value(fill, 'background-color', { env: DESKTOP }), want[key], `Statistik: ${key}`);
      assert.equal(css.value(/** @type {FakeEl} */ (fill.parentElement), 'background-color', { env: DESKTOP, pseudo: 'after' }), want[key], 'der Stummel am Bahnanfang');
    }
    for (const row of $$(page, '.budget-bar-row')) for (let n = row; n && n !== page.container; n = /** @type {FakeEl} */ (n.parentElement)) assert.notEqual(css.value(n, 'display', { env: NARROW }), 'none', String(n.className));
  });
  const plans = { plans: [{ category: 'housing', planned: 800, actual: 900, ratio: 1.125, over: true, remaining: -100 }, { category: 'food', planned: 400, actual: 100, ratio: 0.25, over: false, remaining: 300 }], savings: null, isCurrentMonth: true };
  await withBudget({ entries, tab: 'plan', answers: { '/budget/plans': { data: plans } } }, async (page) => {
    for (const key of ['housing', 'food']) {
      const row = $(page, `.budget-plan-row[data-category="${key}"]`);
      assert.equal(css.value(/** @type {FakeEl} */ (row.querySelector('.budget-plan-row__fill')), 'background-color', { env: DESKTOP }), want[key], key);
    }
    const icons = (/** @type {string} */ key) => $$(page, `.budget-plan-row[data-category="${key}"] .budget-plan-row__foot [data-lucide]`).map((el) => el.getAttribute('data-lucide'));
    assert.deepEqual([icons('housing'), icons('food')], [['circle-alert'], []], 'der ueberschrittene Plan traegt ein Zeichen');
    assert.match(text($(page, '.budget-plan-row[data-category="housing"] .budget-plan-row__foot')), /budget\.planOverBy/);
  });
});
