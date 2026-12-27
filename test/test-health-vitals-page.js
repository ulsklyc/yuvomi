/**
 * Modul: Vitalwerte-Seite, gezeichnet (Phase 4, Gesundheit PR 3)
 * Zweck: Die Vitalwerte-Seite, wie test/health-harness.js sie zeichnet - Blatt,
 *        Kennzahlkarte, Dialog, Blaettern - und die Kaskade darauf. Aus
 *        test-health-vitals.js ausgezogen, damit beide Dateien unter max-lines
 *        bleiben.
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-health-vitals-page.js
 */

import assert from 'node:assert/strict';
import { markupOf, mountedMarkup } from './lit-markup.js';
import test from 'node:test';

const {
  computeVitalSeries,
  vitalMetric,
} = await import('../public/utils/health-vitals.ts');

const { installMiniDom } = await import('./mini-dom.js');
const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
const vitalsModule = await import('../public/utils/health-vitals.ts');
const { __test: health } = await import('../public/pages/health/index.ts');

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** Was die Tests von einem openModal()-Aufruf lesen. @typedef {{ title: string, content: string, mount?: (body: FakeElement, lifecycle: { signal: AbortSignal }) => void, onSave: (panel: FakeElement) => void, onClose: () => void, headerAction: { label: string, onClick: () => void } }} OpenedModal */
/** Die Haken, die die Tests an globalThis setzen. @typedef {{ __openModal?: (opts: OpenedModal) => void, __reportFieldError?: (el: FakeElement | null, text: string) => void }} HookGlobals */

// ==========================================================================
// Die gezeichnete Vitalwerte-Seite (Phase 4, Gesundheit PR 3): was vorher am
// Quelltext von health/ und an health.css/panel.css/typography.css/tokens.css/
// layout.css gelesen wurde, misst die Suite hier an der Seite, die das Harness
// zeichnet, an den Dialogen, die sie oeffnet, und an der Kaskade
// (test/css-cascade.js), die die Blaetter darauf anwendet.
// ==========================================================================

/** Rechte, Mini-DOM und der openModal-Haken fuer EINEN Test; alles geht zurueck -
 *  bei einem async `fn` erst, wenn es fertig ist.
 * @param {(geoeffnet: OpenedModal[]) => unknown} fn
 * @param {{ access?: string, view?: Record<string, unknown> }} [options] */
async function imBlatt(fn, { access = 'write', view = {} } = {}) {
  const abraeumen = installMiniDom();
  const vorherModal = /** @type {HookGlobals} */ (globalThis).__openModal;
  /** @type {OpenedModal[]} */
  const geoeffnet = [];
  /** @type {HookGlobals} */ (globalThis).__openModal = (opts) => { geoeffnet.push(opts); };
  setPermissions({ admin: false, modules: { health: access }, widgets: {}, capabilities: {} });
  health.setViewStateForTest('vitals', {
    meId: 1, personId: 1, range: 'month', anchor: '2026-09-27', sheetType: null, moreExpanded: false,
    rows: [
      { id: 9, type: 'weight', value_num: 65.2, unit: 'kg', measured_at: '2026-09-22T07:00' },
      { id: 8, type: 'weight', value_num: 65.4, unit: 'kg', measured_at: '2026-09-10T07:00' },
    ],
    ...view,
  });
  try {
    return await fn(geoeffnet);
  } finally {
    health.setViewStateForTest('vitals', { rows: [], sheetType: null, moreExpanded: false, root: null, selectedType: 'bp' });
    clearPermissions();
    if (vorherModal === undefined) delete /** @type {HookGlobals} */ (globalThis).__openModal; else /** @type {HookGlobals} */ (globalThis).__openModal = vorherModal;
    abraeumen();
  }
}

const R21_ROWS = [
  { id: 1, type: 'weight', value_num: 65.2, unit: 'kg', measured_at: '2026-10-13T07:00' },
  { id: 2, type: 'weight', value_num: 65.0, unit: 'kg', measured_at: '2026-10-20T07:00' },
  { id: 3, type: 'bp', value_num: 120, value_num2: 76, value_num3: 70, unit: 'mmHg', measured_at: '2026-10-14T08:00' },
  { id: 4, type: 'bp', value_num: 116, value_num2: 74, value_num3: 68, unit: 'mmHg', measured_at: '2026-10-18T08:00' },
  { id: 5, type: 'height', value_num: 168, unit: 'cm', measured_at: '2026-09-11T08:00' },
];

/**
 * Die Uebersicht mit Messungen, Mini-DOM und Rechten fuer EINEN Test.
 * @param {() => unknown} fn
 * @param {Array<Record<string, unknown>>} rows
 * @param {{ access?: string }} [options]
 */
async function inUebersicht(fn, rows, { access = 'write' } = {}) {
  const abraeumen = installMiniDom();
  setPermissions({ admin: false, modules: { health: access }, widgets: {}, capabilities: {} });
  health.setViewStateForTest('overview', { meId: 1, personId: 1, vitals: rows });
  try {
    return await fn();
  } finally {
    health.setViewStateForTest('overview', { vitals: [], personId: null, meId: null });
    clearPermissions();
    abraeumen();
  }
}

const { withHealth } = await import('./health-harness.js');
const { parseHtml } = await import('./fake-dom.js');
const { sheet, token, PHONE, DESKTOP, elementOf } = await import('./css-cascade.js');
const healthCss = sheet('health.css');
const panelCss = sheet('panel.css');

/** Ein gezeichnetes Element, dessen abgefragte Teile die Tests als da voraussetzen (die Reichweite prueft es eigens). @typedef {Omit<FakeElement, 'querySelector'> & { querySelector(selector: string): Drawn }} Drawn */
/** @typedef {Awaited<ReturnType<typeof import('./health-harness.js').renderHealth>>} HealthPage */
/** Die gezeichnete Seite, wie die Tests sie lesen. @typedef {Omit<HealthPage, 'container' | 'opened'> & { container: Drawn, opened: { at(index: number): OpenedModal } & OpenedModal[] }} VitalPage */

// Die Uhr steht fest: Montag, 7. Dezember 2026, 11 Uhr in Berlin.
const SEITE_JETZT = Date.parse('2026-12-07T10:00:00Z');
const MESSUNGEN = [
  { id: 21, user_id: 1, type: 'weight', value_num: 65.2, unit: 'kg', measured_at: '2026-12-01T07:00' },
  { id: 22, user_id: 1, type: 'weight', value_num: 66, unit: 'kg', measured_at: '2026-12-05T07:00' },
  { id: 23, user_id: 1, type: 'bp', value_num: 124, value_num2: 82, value_num3: 66, unit: 'mmHg', measured_at: '2026-12-02T07:00' },
  { id: 24, user_id: 1, type: 'bp', value_num: 120, value_num2: 80, value_num3: 64, unit: 'mmHg', measured_at: '2026-12-05T07:00' },
];
/** Die Vitalwerte-Seite mit fester Uhr; `rows` statt der Messungen oben. */
const UHR_AN = new WeakSet();
/** Friert die Uhr des Tests ein, einmal je Test. */
/** @param {import('node:test').TestContext} t */
function uhr(t) {
  if (UHR_AN.has(t)) return;
  t.mock.timers.enable({ apis: ['Date'], now: SEITE_JETZT });
  UHR_AN.add(t);
}
/**
 * @param {import('node:test').TestContext} t
 * @param {{ rows?: Array<Record<string, unknown>> } & import('./health-harness.js').HealthRenderOptions} options
 * @param {(page: VitalPage) => unknown} fn
 */
function vitalSeite(t, { rows = MESSUNGEN, ...opts }, fn) {
  uhr(t);
  // Der Vitals-Zustand ist ein Modul-Singleton: Zeitraum und Anker der Tests
  // oben duerfen hier nicht nachwirken.
  health.setViewStateForTest('vitals', { range: 'month', anchor: '2026-12-07', selectedType: 'bp', sheetType: null, moreExpanded: false });
  return withHealth({ route: '/health/vitals', width: 1280, answers: { '/health/vitals': { data: rows } }, ...opts }, /** @type {(page: HealthPage) => unknown} */ (fn));
}
const klassenVon = (/** @type {FakeElement | null | undefined} */ el) => (el?.getAttribute?.('class') ?? '').split(/\s+/).filter(Boolean);
const zug = () => new Promise((r) => setTimeout(r, 0));

/**
 * Der Messwert-Dialog, gefahren wie im Browser: das Markup aus openModal() als
 * Panel, `onSave(panel)` verdrahtet es, Werte und Ereignisse kommen von aussen.
 * `__reportFieldError` setzt `aria-invalid` am Feld wie das Original
 * (components/modal.js) und merkt sich, was gemeldet wurde.
 */
/**
 * @typedef {{
 *   panel: FakeElement, opts: OpenedModal, gemeldet: Array<[string | null | undefined, string]>, writesAsked: () => string[], hint: Drawn,
 *   setze: (werte: Record<string, string>) => void, feuere: (id: string, type: string) => unknown, typ: (type: string) => void, absenden: () => Promise<void>,
 * }} MessDialog
 */
/**
 * @param {import('node:test').TestContext} t
 * @param {import('../public/pages/health/types.ts').VitalRow | null} row
 * @param {(d: MessDialog) => unknown} fn
 */
async function messDialog(t, row, fn) {
  return vitalSeite(t, { writes: { patch: async () => ({ data: {} }), post: async () => ({ data: { id: 99 } }) } }, async ({ opened, writesAsked }) => {
    health.openVitalModal(row ? { row } : {});
    const opts = opened.at(-1);
    // 2c: der Dialog zeichnet per mount() in den leeren Rumpf.
    const panel = parseHtml(`<div>${opts.mount ? '' : opts.content}</div>`).children[0];
    opts.mount?.(panel, { signal: new AbortController().signal });
    /** @type {MessDialog['gemeldet']} */
    const gemeldet = [];
    const vorher = /** @type {HookGlobals} */ (globalThis).__reportFieldError;
    /** @type {HookGlobals} */ (globalThis).__reportFieldError = (el, text) => { gemeldet.push([el?.getAttribute?.('id'), text]); el?.setAttribute?.('aria-invalid', 'true'); };
    try {
      opts.onSave(panel);
      const feld = (/** @type {string} */ id) => /** @type {FakeElement} */ (panel.querySelector(`#${id}`));
      const d = {
        panel, opts, gemeldet, writesAsked,
        hint: /** @type {Drawn} */ (panel.querySelector('#vital-plausibility')),
        setze: (/** @type {Record<string, string>} */ werte) => { for (const [id, v] of Object.entries(werte)) feld(id).value = v; },
        feuere: (/** @type {string} */ id, /** @type {string} */ type) => feld(id).dispatchEvent({ type, bubbles: true }),
        typ: (/** @type {string} */ type) => { feld('vital-type').value = type; feld('vital-type').dispatchEvent({ type: 'change', bubbles: true }); },
        absenden: async () => { /** @type {FakeElement} */ (panel.querySelector('#vital-form')).dispatchEvent({ type: 'submit', bubbles: true, preventDefault() {} }); await zug(); },
      };
      return await fn(d);
    } finally {
      if (vorher === undefined) delete /** @type {HookGlobals} */ (globalThis).__reportFieldError; else /** @type {HookGlobals} */ (globalThis).__reportFieldError = vorher;
    }
  });
}

test('M3: Erfassen und Bearbeiten aus dem gezeichneten Blatt fuehren zurueck ins Blatt', async (t) => {
  await vitalSeite(t, { width: 390 }, async ({ container, opened }) => {
    container.querySelector('.metric-card[data-type="weight"]').click();
    await zug();
    const blatt = opened.at(-1);
    assert.equal(blatt.title, 'health.vitals.metric.weight', 'die Kachel oeffnet am Telefon das Blatt');
    // Erfassen im Kopf des Blatts.
    blatt.headerAction.onClick();
    const neu = opened.at(-1);
    assert.equal(neu.title, 'health.vitals.add', 'Erfassen oeffnet den Messwert-Dialog');
    const vorher = opened.length;
    neu.onClose();
    await Promise.resolve();
    assert.equal(opened.length, vorher + 1, 'nach dem Schliessen kommt das Blatt zurueck');
    assert.equal(opened.at(-1).title, 'health.vitals.metric.weight');
    // Bearbeiten an einer Zeile der Messliste.
    const wieder = opened.at(-1);
    const panel = parseHtml(`<div>${wieder.content}</div>`).children[0];
    wieder.onSave(panel);
    const zeile = panel.querySelector('[data-vital-edit="22"]');
    assert.ok(zeile, 'Reichweite: die Messung steht mit Bearbeiten-Weg im Blatt');
    zeile.click();
    const bearbeiten = opened.at(-1);
    assert.equal(bearbeiten.title, 'health.vitals.edit');
    const davor = opened.length;
    bearbeiten.onClose();
    await Promise.resolve();
    assert.equal(opened.length, davor + 1, 'auch nach dem Bearbeiten kommt das Blatt zurueck');
    assert.equal(opened.at(-1).title, 'health.vitals.metric.weight');
  });
});

test('M3 + R21: unter 640px entfallen Zeitraum und Detail; leere Messarten stehen auf jeder Breite in der Zeile', async (t) => {
  for (const env of [PHONE, DESKTOP]) {
    await vitalSeite(t, { width: env.viewport }, ({ container }) => {
      const teil = (/** @type {string} */ sel) => container.querySelector(`.health-vitals > ${sel}`);
      const mobil = env === PHONE;
      for (const sel of ['.health-vitals__toolbar', '.health-vitals__detail']) {
        assert.ok(teil(sel), `Reichweite: ${sel} ist gezeichnet`);
        assert.equal(healthCss.value(teil(sel), 'display', { env }) === 'none', mobil, `${sel} @${env.viewport}: mobil weg, sonst da`);
      }
      // R21 (D6): keine leere Kachel mehr - die Zeile "Weitere Messwerte" steht auf jeder Breite.
      assert.notEqual(healthCss.value(teil('.health-vitals__more'), 'display', { env }), 'none', `"Weitere Messwerte" @${env.viewport}`);
    });
  }
  // Ohne jede Messung: kein Zeitraum, kein Detail - auf jeder Breite.
  for (const env of [PHONE, DESKTOP]) {
    await vitalSeite(t, { width: env.viewport, rows: [] }, ({ container }) => {
      const wurzel = container.querySelector('.health-vitals');
      assert.ok(klassenVon(wurzel).includes('health-vitals--empty'), 'die Wurzel meldet die leere Seite');
      for (const sel of ['.health-vitals__toolbar', '.health-vitals__detail']) {
        assert.equal(healthCss.value(wurzel.querySelector(`:scope > ${sel}`) ?? container.querySelector(sel), 'display', { env }), 'none', `leer ${sel} @${env.viewport}`);
      }
    });
  }
});

test('R21 D6: die Vitalwerte-Seite zeigt keine leere Kachel mehr - auf keiner Breite', async (t) => {
  for (const width of [390, 1280]) {
    await vitalSeite(t, { width }, ({ container }) => {
      const kacheln = container.querySelectorAll('#health-vitals-cards .metric-card');
      assert.deepEqual(kacheln.map((k) => k.getAttribute('data-type')).sort(), ['bp', 'weight'], `${width}px: nur die gemessenen Messarten werden zur Kachel`);
      assert.equal(container.querySelectorAll('.metric-card__value--empty').length, 0, `${width}px: kein leerer Wert`);
      assert.equal(container.querySelectorAll('.health-vitals__empty').length, 0, `${width}px: mit Messung keine Leerzeile`);
    });
    await vitalSeite(t, { width, rows: [] }, async ({ container, opened }) => {
      assert.equal(container.querySelectorAll('.metric-card').length, 0, `${width}px: ohne Messung keine Kachel`);
      const leer = container.querySelectorAll('#health-vitals-cards .health-vitals__empty');
      assert.equal(leer.length, 1, `${width}px: ohne jede Messung die eine ruhige Zeile`);
      /** @type {FakeElement} */ (leer[0].querySelector('[data-action="vitals-add-first"]')).click();
      await zug();
      assert.equal(opened.at(-1)?.title, 'health.vitals.add', 'ihre Aktion erfasst den ersten Wert');
    });
  }
});

test('R16: die Seite blaettert ueber die Bausteine, nicht ueber eigene Kalenderrechnung', async (t) => {
  const { vitalPeriodText } = await import('../public/pages/health/views/vital-sheet.ts');
  const { dateRangeText } = await import('../public/utils/date-format.ts');
  const { weekSummary, stepActivityAnchor } = await import('../public/utils/health-activity.ts');
  const heute = '2026-12-07';
  for (const range of /** @type {const} */ (['day', 'week', 'month', 'year'])) {
    await vitalSeite(t, {}, async ({ container }) => {
      const leiste = () => container.querySelector('.health-vitals__toolbar');
      leiste().querySelector(`[data-range="${range}"]`).click();
      const erwartet = (/** @type {string} */ anchor) => vitalPeriodText(computeVitalSeries(MESSUNGEN, { type: 'bp', range, anchor }));
      let anker = heute;
      for (const dir of [-1, -1, 1]) {
        leiste().querySelector(`[data-step="${dir}"]`).click();
        // Ein Zeitraum ausserhalb der geladenen Tage wird erst geholt.
        await zug();
        anker = vitalsModule.stepVitalAnchor(range, anker, dir);
        assert.equal(leiste().querySelector('.health-vitals__period').textContent.trim(), erwartet(anker), `${range}, Schritt ${dir}: derselbe Zeitraum wie stepVitalAnchor()`);
      }
    });
  }
  uhr(t);
  // Der Aktivitaets-Anker ist Modulzustand und wird beim Laden des Moduls mit
  // dem echten Datum belegt; ohne diesen Patch blaettert die Seite ab dem
  // Testtag statt ab der eingefrorenen Uhr.
  health.setViewStateForTest('activity', { anchor: heute });
  // Eine alte Einheit, damit der Bereich nicht der Leerzustand ist (der hat keinen Stepper).
  const einheit = { id: 31, user_id: 1, type: 'run', performed_at: '2026-11-02T08:00', duration_min: 30 };
  await withHealth({ route: '/health/activity', width: 1280, answers: { '/health/activities': { data: [einheit] } } }, ({ container }) => {
    let anker = heute;
    for (const dir of [-1, -1, 1]) {
      /** @type {FakeElement} */ (container.querySelector(`.health-activity__stepper [data-step="${dir}"]`)).click();
      anker = stepActivityAnchor(anker, dir);
      const woche = weekSummary([einheit], { anchor: anker, weekStartsOn: 1 });
      assert.equal(/** @type {FakeElement} */ (container.querySelector('.health-activity__period')).textContent.trim(), dateRangeText(woche.from, woche.to), `Aktivitaet, Schritt ${dir}: dieselbe Woche wie stepActivityAnchor()`);
    }
  });
});

/* KENNZAHLKARTEN MIT FESTER ANATOMIE (Critique R18) an der gezeichneten Seite:
 * jeder Teil hat seine Zeile - eine fehlende Trendlinie zieht die Meta-Zeile
 * nicht hoch -, Subgrid nur als Aufsatz, das Label in Satzschreibung, Wert und
 * Einheit auf einer Grundlinie, die Trendlinie in Modulton mit Rueckfall. */
test('R18: die gezeichnete Kennzahlkarte in der Kaskade', async (t) => {
  await vitalSeite(t, {}, ({ container }) => {
    const raster = container.querySelector('#health-vitals-cards');
    assert.ok(klassenVon(raster).includes('metric-rows'), 'das Raster der Seite traegt die Anatomie');
    const karte = raster.querySelector('.metric-card[data-type="weight"]');
    const ohne = { env: { ...DESKTOP, supports: false } };
    const mit = { env: { ...DESKTOP, supports: true } };
    assert.equal(panelCss.value(karte, 'grid-template-rows', ohne), 'auto auto minmax(0px, auto) auto', 'Rueckfall: vier feste Zeilen');
    for (const [teil, zeile] of [['head', '1'], ['body', '2'], ['spark', '3'], ['meta', '4']]) {
      const el = karte.querySelector(`:scope > .metric-card__${teil}`);
      assert.ok(el, `Reichweite: .metric-card__${teil} ist gezeichnet`);
      assert.equal(panelCss.value(el, 'grid-row-start', ohne), zeile, `.metric-card__${teil} steht in Zeile ${zeile}`);
    }
    // Subgrid: die Karten EINER Rasterzeile teilen sich die vier Zeilenhoehen.
    assert.equal(panelCss.value(karte, 'grid-template-rows', mit), 'subgrid');
    assert.equal(panelCss.value(karte, 'grid-row-start', mit), 'span 4');
    // Beide Vitalraster melden sich als Reihe (Kompaktstufe des Werts).
    assert.equal(healthCss.value(raster, 'container-name', { env: DESKTOP }), 'metric-grid', 'ohne die Reihe stuende "116/74 mmHg" auf dem Telefon in 28px und braeche um');
    assert.equal(healthCss.value(raster, 'container-type', { env: DESKTOP }), 'inline-size');
    // Das Label: Satzschreibung, nicht im Versal-Block.
    const label = karte.querySelector('.metric-card__label');
    assert.equal(panelCss.value(label, 'letter-spacing', { env: DESKTOP }), token('--tracking-normal'));
    for (const blatt of [panelCss, sheet('typography.css')]) assert.ok(!/uppercase/.test(blatt.value(label, 'text-transform', { env: DESKTOP }) ?? ''), 'das Kennzahl-Label steht nicht im Versal-Block');
    assert.equal(panelCss.value(karte.querySelector('.metric-card__body'), 'align-items', { env: DESKTOP }), 'baseline', 'Wert und Einheit: eine Grundlinie');
    // Die Trendlinie: Modulton, ohne ihn der Rueckfall; die Wurzel fuellt nicht
    // (R24 S15: ohne Angabe ist `fill` schwarz - #000 auf #37332E im Dark).
    const spark = karte.querySelector('.metric-card__spark');
    assert.equal(panelCss.value(spark, 'color', { env: DESKTOP }), token('--color-text-secondary'), 'ohne Modulton der Rueckfall');
    const getoent = elementOf(`<div style="--module-accent: #123456">${karte.outerHTML}</div>`, '.metric-card__spark');
    assert.equal(panelCss.value(getoent, 'color', { env: DESKTOP }), '#123456', 'die Linie nimmt den Modulton');
    assert.equal(panelCss.value(spark, 'fill', { env: DESKTOP }), 'none', 'das SVG traegt fill: none, die Tinte ist currentColor');
    assert.equal(panelCss.value(spark.querySelector('.metric-card__spark-to'), 'stop-opacity', { env: DESKTOP }), '0');
    assert.equal(panelCss.value(spark.querySelector('.metric-card__spark-end'), 'stroke', { env: DESKTOP }), token('--color-text-primary'));
    // Zeiten, Daten und Betraege unter dem Wert stehen tabellarisch.
    for (const teil of ['meta', 'trend', 'unit']) {
      const el = karte.querySelector(`.metric-card__${teil}`);
      assert.ok(el, `Reichweite: .metric-card__${teil}`);
      assert.equal(panelCss.value(el, 'font-variant-numeric', { env: DESKTOP }), 'tabular-nums', `.metric-card__${teil}`);
    }
  });
  // Die Notiz steht nur an einer Karte ohne Wert im Zeitraum.
  await imBlatt(() => {
    const leer = computeVitalSeries([], { type: 'weight', range: 'month', anchor: '2026-09-27' });
    const notiz = elementOf(`<div class="metric-rows">${markupOf(health.cardMarkup(/** @type {any} */ (vitalMetric('weight')), /** @type {any} */ (leer)))}</div>`, '.metric-card__note');
    assert.equal(panelCss.value(notiz, 'font-variant-numeric', { env: DESKTOP }), 'tabular-nums', '.metric-card__note');
    assert.equal(panelCss.value(notiz, 'grid-row-start', { env: { ...DESKTOP, supports: false } }), '4', 'die Notiz nimmt die Meta-Zeile');
  });
  // Das Raster der Uebersicht ebenso.
  await inUebersicht(() => {
    const raster = elementOf(markupOf(health.overviewVitalsMarkup()), '.health-overview__vitals-grid');
    assert.ok(klassenVon(raster).includes('metric-rows'));
    assert.equal(healthCss.value(raster, 'container-name', { env: DESKTOP }), 'metric-grid');
    assert.equal(healthCss.value(raster, 'container-type', { env: DESKTOP }), 'inline-size');
  }, R21_ROWS);
  // Grafikkontrast 3:1 der Linie gegen Karte und Well, beide Themes - mit dem
  // Gesundheitston, den tokens.css wirklich ausliefert.
  const { contrastRatio } = await import('../public/utils/contrast.ts');
  const tokensCss = sheet('tokens.css');
  const wurzel = elementOf('<html><body></body></html>', 'html');
  const ton = (/** @type {string} */ schema) => tokensCss.value(wurzel, '--_family-health', { env: { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-color-scheme': schema } } });
  for (const [name, schema, surface] of [['hell/Karte', 'light', '#FFFFFF'], ['hell/Well', 'light', '#EDEAE3'], ['dunkel/Karte', 'dark', '#2B2825'], ['dunkel/Well', 'dark', '#37332E']]) {
    const ink = ton(schema);
    assert.match(ink ?? '', /^#[0-9A-Fa-f]{6}$/, `${name}: der Ton ist gesetzt`);
    assert.ok(/** @type {number} */ (contrastRatio(ink, surface)) >= 3, `${name}: ${ink} auf ${surface} = ${contrastRatio(ink, surface)}`);
  }
  assert.notEqual(ton('light'), ton('dark'), 'das Dunkel hat seinen eigenen Ton');
});

// Critique 2026-10-16: (1) „Gemessen am" stand im Messwert-Dialog als nackter
// Text in der Zeile - Datum und Uhrzeit sehen wie ein Feld aus. (3) Naehrwerte
// ohne Tagesziel: ein zentrierter Leerhinweis ueber einer linksbuendigen
// Erklaerung - jetzt beide Saetze in einer Flucht.
test('Critique 2026-10-16: Datumsfeld und Naehrwerte ohne Tagesziel', async (t) => {
  await messDialog(t, null, ({ panel }) => {
    const picker = panel.querySelector('yuvomi-datepicker#vital-measured-at');
    assert.ok(picker?.parentElement && klassenVon(picker.parentElement).includes('form-row__control'), 'das Datumsfeld steht in der Formularzeile');
    // Das Eingabefeld legt der Baustein beim Verbinden an (components/datepicker): hier von Hand.
    picker.insertAdjacentHTML('beforeend', '<input class="ydp__input">');
    const feld = /** @type {FakeElement} */ (picker.querySelector('.ydp__input'));
    const layout = sheet('layout.css');
    for (const prop of ['border-top-color', 'background-color']) {
      assert.notEqual(layout.value(feld, prop, { env: DESKTOP }), 'transparent', `das Datumsfeld behaelt ${prop}`);
    }
  });
  uhr(t);
  await withHealth({ route: '/health/nutrition', width: 1280, answers: { '/health/nutrition/entries': { data: [{ id: 1, user_id: 1, eaten_at: '2026-12-07T08:00', name: 'Apfel', kcal: 52 }] } } }, ({ container }) => {
    const ohne = container.querySelectorAll('.health-nutrition-today__none');
    assert.equal(ohne.length, 1, 'ohne Tagesziel der eine Block in der Flucht');
    assert.deepEqual(ohne[0].children.map((c) => klassenVon(c)[0]), ['health-nutrition-today__none-title', 'form-hint'], 'Titel und Erklaerung untereinander');
    assert.equal(ohne[0].children[0].textContent.trim(), 'health.nutrition.targetNone');
    assert.ok(!container.querySelectorAll('.empty-hint').some((h) => h.textContent.includes('health.nutrition.targetNone')), 'kein zentrierter Leerhinweis mehr');
  });
});

// #2375 am Dialog: eine Altzeile ausserhalb der Grenzen nimmt weiter eine Notiz
// an, wie am Server - gehalten wird nur, wenn sich die Messung aendert.
test('#2375 am Dialog: eine Altzeile haelt nur an, wenn sich die Messung aendert', async (t) => {
  const alt = /** @type {import('../public/pages/health/types.ts').VitalRow} */ ({ id: 5, user_id: 1, type: 'weight', value_num: 9000000, unit: 'g', measured_at: '2026-12-01T07:00', note: null, visibility: 'private' });
  await messDialog(t, alt, async (d) => {
    d.setze({ 'vital-note': 'Bestand' });
    await d.absenden();
    assert.deepEqual(d.gemeldet, [], 'eine Notiz an der Altzeile meldet nichts');
    assert.deepEqual(d.writesAsked().map((w) => w.split(' ')[0]), ['PATCH'], 'und speichert');
  });
  await messDialog(t, alt, async (d) => {
    d.setze({ 'vital-value': '9000001' });
    await d.absenden();
    assert.deepEqual(d.gemeldet, [['vital-value', 'health.errorVitalImpossible']], 'eine geaenderte Messung wird geprueft');
    assert.deepEqual(d.writesAsked(), [], 'und nicht gesendet');
  });
});

// Critique R19 + Re-Kritik 2026-10-17 + R19 Nachlese: Unmoegliches haelt das
// Formular an (am Feld), Ungewoehnliches steht als Hinweis darunter. Der
// Hinweis kommt beim Abschluss des Feldes (change), beim Tippen (input) geht er
// nur; steht ein harter Fehler am Feld, schweigt er dazu.
test('der Vitalwerte-Dialog haelt Unmoegliches an und zeigt Ungewoehnliches als Hinweis', async (t) => {
  await messDialog(t, null, async (d) => {
    assert.ok(d.hint, 'Reichweite: der Hinweis ist gezeichnet');
    assert.equal(d.hint.getAttribute('role'), 'status', 'eine Status-Region');
    assert.ok(klassenVon(d.hint).includes('form-hint--warning'));
    assert.equal(parseHtml(mountedMarkup(d.opts)).querySelector('#vital-plausibility')?.hidden, true, 'er steht verborgen im Markup, bevor der Dialog verdrahtet ist');
    assert.equal(d.hint.hidden, true, 'und bleibt es nach dem Verdrahten');
    d.typ('weight');
    d.setze({ 'vital-value': '650' });
    d.feuere('vital-value', 'input');
    assert.equal(d.hint.hidden, true, 'beim Tippen kommt kein Hinweis');
    d.feuere('vital-value', 'change');
    assert.equal(d.hint.hidden, false, 'beim Abschluss des Feldes kommt er');
    assert.equal(d.hint.textContent, 'health.vitals.unusualHigh', '650 kg fragt nach');
    d.setze({ 'vital-value': '65' });
    d.feuere('vital-value', 'input');
    assert.equal(d.hint.hidden, true, 'stimmt der Wert, geht er schon beim Tippen');
    d.setze({ 'vital-value': '6500' });
    d.feuere('vital-value', 'change');
    await d.absenden();
    assert.deepEqual(d.gemeldet, [['vital-value', 'health.errorVitalImpossible']], 'Unmoegliches haelt am Feld an');
    assert.deepEqual(d.writesAsked(), [], 'und geht nicht zum Server');
    assert.equal(d.hint.hidden, true, 'traegt das Feld den Fehler, schweigt der Hinweis zu Hartem');
  });
  await messDialog(t, null, async (d) => {
    d.typ('bp');
    d.setze({ 'vital-sys': '80', 'vital-dia': '120' });
    d.feuere('vital-dia', 'change');
    assert.equal(d.hint.hidden, false, 'ohne Feldfehler sagt der Hinweis auch Hartes');
    assert.equal(d.hint.textContent, 'health.errorVitalBpOrder');
    await d.absenden();
    assert.deepEqual(d.gemeldet, [['vital-dia', 'health.errorVitalBpOrder']]);
    assert.equal(d.hint.hidden, true, 'nach dem Melden am Feld zieht der Hinweis nach und schweigt');
    // Ungewoehnliches sagt er weiter, auch neben einem markierten Feld.
    d.setze({ 'vital-sys': '250', 'vital-dia': '80' });
    d.feuere('vital-dia', 'change');
    assert.equal(d.hint.hidden, false, 'ein ungewoehnlicher Wert bleibt sichtbar');
    assert.equal(d.hint.textContent, 'health.vitals.unusualHigh');
  });
});

test('R21 D6: der Satz steht ueber den Karten', async (t) => {
  uhr(t);
  await withHealth({ route: '/health', width: 1280, answers: { '/health/vitals': { data: MESSUNGEN } } }, ({ container }) => {
    const folge = [container, ...container.descendants()];
    const satz = folge.findIndex((n) => klassenVon(n).includes('health-brief'));
    const karten = folge.findIndex((n) => klassenVon(n).includes('health-overview__vitals-grid'));
    assert.ok(satz > 0 && karten > 0, `Reichweite: Satz (${satz}) und Karten (${karten}) sind gezeichnet`);
    assert.ok(satz < karten, 'der Satz steht ueber den Karten');
  });
});

/* IN TEILEN GELADEN: die Seite holt nur den gezeigten Zeitraum. Waehrend einer
 * fehlt, bleibt das Bild; eine alte Antwort landet in keiner neuen Ansicht. */
const MITGLIEDER = { data: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Ben' }, { id: 3, display_name: 'Cy' }] };

/** `/health/vitals` mit Antworten von Hand: `offen` sammelt die Anfragen. */
function vonHand() {
  /** @type {{ path: string, gib: (rows: unknown[]) => void, scheitere: (err: Error) => void }[]} */
  const offen = [];
  // Die Statuszeile der Bereichsliste (latest=1) wartet nicht.
  const antwort = (/** @type {string} */ path) => (/latest=1$/.test(path) ? { data: [] } : new Promise((gib, scheitere) => {
    offen.push({ path, gib: (rows) => gib({ data: structuredClone(rows), unit_counts: [] }), scheitere });
  }));
  return { offen, answers: { '/family/members': MITGLIEDER, '/health/vitals': antwort } };
}

/** Die gezeichnete Seite, deren erste Antwort `rows` ist.
 * @param {import('node:test').TestContext} t @param {unknown[]} rows @param {(seite: any) => Promise<void>} fn */
async function seiteVonHand(t, rows, fn) {
  uhr(t);
  health.setViewStateForTest('vitals', { range: 'month', anchor: '2026-12-07', selectedType: 'weight', sheetType: null, moreExpanded: false, members: [] });
  const netz = vonHand();
  await withHealth({ route: '/health/vitals', width: 1280, answers: netz.answers }, async (page) => {
    for (let i = 0; i < 20 && !netz.offen.length; i++) await zug();
    netz.offen.shift()?.gib(rows);
    await zug();
    const container = /** @type {any} */ (page.container);
    await fn({
      offen: netz.offen,
      container,
      zeitraum: () => container.querySelector('.health-vitals__period')?.textContent.trim(),
      vor: () => container.querySelector('.health-vitals__toolbar [data-step="1"]').click(),
      zurueck: () => container.querySelector('.health-vitals__toolbar [data-step="-1"]').click(),
      wechsle: (/** @type {number} */ id) => container.querySelector(`.health-person-switcher [data-person-id="${id}"]`).click(),
      karte: () => container.querySelector('.metric-card[data-type="weight"] .metric-card__value')?.textContent.trim(),
    });
    health.setViewStateForTest('vitals', { rows: [], spans: null, unitCounts: null, members: [], personId: null, error: false, periodError: null });
  });
}

const GEWICHT = (/** @type {number} */ id, /** @type {number} */ wert) => [{ id, user_id: 1, type: 'weight', value_num: wert, unit: 'kg', measured_at: '2026-12-05T07:00' }];

test('Teile: beim Blaettern bleibt das Bild, bis der Zeitraum da ist', async (t) => {
  await seiteVonHand(t, GEWICHT(21, 66), async (/** @type {any} */ { offen, container, zeitraum, zurueck, karte }) => {
    const vorher = zeitraum();
    zurueck();
    assert.equal(offen.length, 1, 'der November wird geholt');
    assert.match(offen[0].path, /from=2026-11-01&to=2026-11-30~$/);
    const november = zeitraum();
    assert.notEqual(november, vorher, 'der Stepper nennt den neuen Zeitraum sofort (#3838)');
    assert.equal(container.querySelector('#health-vitals-detail').getAttribute('aria-busy'), 'true', 'das alte Diagramm sagt, dass es laedt');
    assert.equal(karte(), '66', 'ohne leere Kachel dazwischen');
    offen.shift().gib([]);
    await zug();
    assert.equal(zeitraum(), november, 'die Antwort aendert am Zeitraum nichts mehr');
    assert.equal(container.querySelector('#health-vitals-detail').getAttribute('aria-busy'), null);
    assert.equal(karte(), '66', 'der letzte Wert bleibt der letzte');
  });
});

test('Teile: ein gescheiterter Zeitraum zeigt den Ladefehler, keinen leeren Verlauf', async (t) => {
  await seiteVonHand(t, GEWICHT(21, 66), async (/** @type {any} */ { offen, container, zurueck, karte }) => {
    zurueck();
    offen.shift().scheitere(Object.assign(new Error('weg'), { status: 500 }));
    await zug();
    assert.equal(karte(), undefined);
    assert.match(container.textContent, /health\.vitals\.loadError/);
  });
});

test('#3838: nach einem gescheiterten Zeitraum fuehrt der Stepper zurueck, und Wiederholen holt denselben', async (t) => {
  await seiteVonHand(t, GEWICHT(21, 66), async (/** @type {any} */ { offen, container, zeitraum, zurueck, vor, karte }) => {
    const dezember = zeitraum();
    const fehler = () => /health\.vitals\.loadError/.test(container.textContent);
    const scheitern = async () => { offen.shift().scheitere(Object.assign(new Error('weg'), { status: 500 })); await zug(); };
    zurueck();
    await scheitern();
    assert.ok(fehler());
    assert.notEqual(zeitraum(), dezember, 'der Kopf nennt den Zeitraum, der fehlt');
    vor();
    assert.equal(zeitraum(), dezember);
    assert.equal(karte(), '66', 'der gehaltene Zeitraum steht ohne Anfrage wieder da');
    assert.equal(fehler(), false);
    assert.equal(offen.length, 0);
    zurueck();
    await scheitern();
    container.querySelector('#health-vitals-detail button').click();
    assert.match(offen[0]?.path ?? '', /from=2026-11-01&to=2026-11-30~$/, 'Wiederholen holt den November');
    offen.shift().gib([]);
    await zug();
    assert.equal(fehler(), false);
    assert.equal(karte(), '66');
  });
});

test('#3838: ein Wechsel der Spanne zeigt sich sofort, auch solange das Jahr noch kommt', async (t) => {
  await seiteVonHand(t, GEWICHT(21, 66), async (/** @type {any} */ { offen, container }) => {
    const gewaehlt = () => container.querySelectorAll('.health-vitals__toolbar .health-vitals__range')
      .filter((/** @type {any} */ b) => b.getAttribute('aria-selected') === 'true' && klassenVon(b).includes('is-active') && b.getAttribute('tabindex') === '0')
      .map((/** @type {any} */ b) => b.dataset.range);
    assert.deepEqual(gewaehlt(), ['month']);
    container.querySelector('.health-vitals__toolbar [data-range="year"]').click();
    assert.equal(offen.length, 1);
    assert.deepEqual(gewaehlt(), ['year']);
    offen.shift().gib([]);
    await zug();
    assert.deepEqual(gewaehlt(), ['year']);
  });
});

test('#3838: auch im Detailblatt steht der neue Zeitraum sofort, und nach einem Fehler bleibt der Stepper', async (t) => {
  await seiteVonHand(t, GEWICHT(21, 66), async (/** @type {any} */ { offen, container }) => {
    const doc = container.ownerDocument;
    doc.body.insertAdjacentHTML('beforeend', '<div id="health-vital-sheet"></div>');
    const blatt = doc.querySelector('#health-vital-sheet');
    health.setViewStateForTest('vitals', { sheetType: 'weight' });
    // Zeichnet das Blatt zum ersten Mal: dieselbe Spanne noch einmal gewaehlt.
    container.querySelector('.health-vitals__toolbar [data-range="month"]').click();
    const zeitraum = () => blatt.querySelector('.health-vitals__period').textContent.trim();
    const dezember = zeitraum();
    blatt.querySelector('[data-sheet-step="-1"]').click();
    assert.notEqual(zeitraum(), dezember);
    assert.equal(blatt.querySelector('.health-vital-sheet__chart').getAttribute('aria-busy'), 'true');
    offen.shift().scheitere(Object.assign(new Error('weg'), { status: 500 }));
    await zug();
    assert.match(blatt.querySelector('.health-vital-sheet__chart').textContent, /health\.vitals\.loadError/);
    blatt.querySelector('[data-sheet-step="1"]').click();
    assert.equal(zeitraum(), dezember, 'zurueck zum gehaltenen Zeitraum');
    assert.doesNotMatch(blatt.textContent, /health\.vitals\.loadError/);
    health.setViewStateForTest('vitals', { sheetType: null });
  });
});

test('#3838: eine vor dem Loeschen angefragte Antwort bringt die Zeile nicht zurueck, auch nach einer spaeteren', async (t) => {
  await seiteVonHand(t, GEWICHT(21, 66), async (/** @type {any} */ { offen, zurueck, vor, karte }) => {
    /** @type {{ commit: () => Promise<void> }[]} */
    const fristen = [];
    const haken = /** @type {any} */ (globalThis);
    const vorher = haken.__undoStub;
    haken.__undoStub = (/** @type {any} */ opts) => { fristen.push(opts); };
    try {
      zurueck();
      const alt = offen.shift();
      health.deleteVitalWithUndo(21);
      offen.splice(0);
      await fristen[0].commit();
      zurueck();
      offen.shift().gib([]);
      await zug();
      alt.gib(GEWICHT(21, 66));
      await zug();
      vor();
      vor();
      assert.equal(karte(), undefined, 'die geloeschte Messung bleibt weg');
    } finally {
      if (vorher === undefined) delete haken.__undoStub; else haken.__undoStub = vorher;
    }
  });
});

test('Teile: die Antwort eines alten Zeitraums landet nicht bei der naechsten Person', async (t) => {
  await seiteVonHand(t, GEWICHT(21, 66), async (/** @type {any} */ { offen, zurueck, wechsle, karte }) => {
    zurueck();
    wechsle(2);
    const [alt, neu] = offen.splice(0);
    neu.gib(GEWICHT(31, 90));
    await zug();
    alt.gib([{ id: 22, user_id: 1, type: 'weight', value_num: 12, unit: 'kg', measured_at: '2026-12-06T07:00' }]);
    await zug();
    assert.equal(karte(), '90');
  });
});

test('Teile: nach zwei Personenwechseln gilt die Antwort der zweiten, auch wenn sie zuerst kommt', async (t) => {
  await seiteVonHand(t, GEWICHT(21, 66), async (/** @type {any} */ { offen, wechsle, zurueck, karte }) => {
    wechsle(2);
    wechsle(3);
    const [b, c] = offen.splice(0);
    c.gib(GEWICHT(41, 55));
    await zug();
    b.gib(GEWICHT(31, 90));
    await zug();
    assert.equal(karte(), '55');
    zurueck();
    assert.match(offen[0]?.path ?? '', /user_id=3&/, 'und die Seite blaettert weiter bei dieser Person');
  });
});

test('Teile: scheitert ein Zeitraum, der nicht mehr gezeigt wird, steht kein Ladefehler da', async (t) => {
  await seiteVonHand(t, GEWICHT(21, 66), async (/** @type {any} */ { offen, container, zurueck, karte }) => {
    zurueck();
    zurueck();
    const [november, oktober] = offen.splice(0);
    november.scheitere(Object.assign(new Error('weg'), { status: 500 }));
    await zug();
    assert.doesNotMatch(container.textContent, /health\.vitals\.loadError/, 'gefragt ist der Oktober, und der kommt noch');
    oktober.gib([]);
    await zug();
    assert.doesNotMatch(container.textContent, /health\.vitals\.loadError/);
    assert.equal(karte(), '66');
  });
});

test('Rueckgaengig nach einem Personenwechsel legt die Messung nicht bei der naechsten Person ab', async (t) => {
  await seiteVonHand(t, GEWICHT(21, 66), async (/** @type {any} */ { offen, wechsle, karte }) => {
    /** @type {{ restore: (err?: unknown) => void }[]} */
    const undos = [];
    const haken = /** @type {{ __undoStub?: (opts: any) => void }} */ (globalThis);
    const vorher = haken.__undoStub;
    haken.__undoStub = (opts) => { undos.push(opts); };
    try {
      health.deleteVitalWithUndo(21);
      wechsle(2);
      offen.shift().gib([]);
      await zug();
      undos[0].restore();
      await zug();
      assert.equal(karte(), undefined, 'Ben hat keine Messung');
      wechsle(1);
      offen.shift().gib(GEWICHT(21, 66));
      await zug();
      assert.equal(karte(), '66', 'bei Ada steht sie wieder');
    } finally {
      if (vorher === undefined) delete haken.__undoStub; else haken.__undoStub = vorher;
    }
  });
});
