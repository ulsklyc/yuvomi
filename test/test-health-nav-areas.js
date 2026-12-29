/**
 * Tests: Gesundheits-Modul - die Bereiche, gezeichnet (Phase 4, Gesundheit PR 3)
 * Laeuft mit: node --loader ./test/test-browser-loader.mjs test/test-health-nav-areas.js
 *
 * Deckt ab: Leerzustaende je Ebene, das Fasten am FAB und am Ring, die
 * Bedarfsdosis, die Telefon-Uebersicht, Formulare (Pflichtfeld zuerst,
 * Seltenes gefaltet), die Vitalwerte-Kachel und -Diagramme, Zyklus-Statistik
 * und Laborverlauf - gemessen an der Seite, die test/health-harness.js
 * zeichnet, und an der Kaskade (test/css-cascade.js). Aus test-health-nav.js
 * ausgezogen, damit beide Dateien unter max-lines bleiben.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { markupOf } from './lit-markup.js';
import { readFileSync } from './read-source.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {{ title: string, content?: string | (() => string), mount?: (body: FakeEl, lifecycle: { signal: AbortSignal }) => void, onSave?: (panel: FakeEl) => void, initialFocus?: string }} ModalOpts */
/** @typedef {typeof globalThis & { __closeModal?: (opts?: Record<string, unknown>) => Promise<unknown>, __motionStub?: (name: string, host: FakeEl, opts?: { direction?: number }) => void, __advancedSection?: (inner: string, options?: { hint?: string }) => string }} TestGlobals */
const read = (/** @type {string} */ rel) => readFileSync(join(ROOT, rel), 'utf8');

// Die gezeichnete Gesundheitsseite: Dialoge, Kalender, Blase
// --------------------------------------------------------
// Gemessen an der laufenden Seite (test/health-harness.js): was openModal()
// bekommt, was ein Tipp sendet oder wohin er fuehrt, was der Kalender und die
// Blase zeichnen. Kein Quelltext.
const { withHealth, settle } = await import('./health-harness.js');
const { parseHtml } = await import('./fake-dom.js');
const { __test: health } = await import('../public/pages/health/index.ts');
const { todayKey: heuteKey, addLocalDays } = await import('../public/shared/date.ts');

/** Ein paar Takte, bis Antworten und Folge-Renders durch sind. */
const zug = () => settle(20);

/** Zyklus mit fuenf abgeschlossenen Perioden im 28-Tage-Takt bis vor zehn Tagen. */
function zyklus({ offen = false, blutung = false, settings = {} } = {}) {
  const heute = heuteKey();
  const perioden = /** @type {{ id: number, user_id: number, start_date: string, end_date: string | null }[]} */ ([0, 1, 2, 3, 4].map((i) => ({ id: 50 + i, user_id: 1, start_date: addLocalDays(heute, -10 - 28 * i), end_date: addLocalDays(heute, -6 - 28 * i) })));
  // Offen: die juengste Periode lief vor 30 Tagen an und wurde nie beendet -
  // die Vorhersage ist faellig, eine zweite Periode darf die Blase nicht anbieten.
  if (offen) perioden[0] = { id: 50, user_id: 1, start_date: addLocalDays(heute, -30), end_date: null };
  return {
    '/health/cycle/periods': { data: perioden },
    // Blutung: zwei Tage je Periode - die Blutungslast traegt ein Diagramm.
    '/health/cycle/logs': { data: blutung ? perioden.flatMap((p, i) => [0, 1].map((d) => ({ id: 800 + i * 2 + d, user_id: 1, log_date: addLocalDays(p.start_date, d), flow: d ? 'medium' : 'light' }))) : [] },
    '/health/cycle/settings': { data: { enabled: 1, ...settings } },
  };
}

/**
 * Das zuletzt geoeffnete Formular als Baum, mit seinem onSave() verdrahtet.
 * @param {unknown[]} opened
 */
function formular(opened) {
  const opts = /** @type {ModalOpts | undefined} */ (opened.at(-1));
  assert.ok(opts, 'Reichweite: ein Dialog ist offen');
  // Ein Dialog mit `mount` (lit-html, docs/frontend-templates.md) zeichnet selbst in den leeren Rumpf.
  const panel = parseHtml(`<div>${opts.mount ? '' : typeof opts.content === 'function' ? opts.content() : opts.content}</div>`).children[0];
  opts.mount?.(panel, { signal: new AbortController().signal });
  opts.onSave?.(panel);
  return { opts, panel };
}

// Der Rahmen der gezeichneten Seite: Kopf, FAB, Heute-Region, Bereichsliste
// --------------------------------------------------------
const { healthState } = await import('../public/pages/health/state.ts');
const { sheet, splitTop, PHONE, DESKTOP, at } = await import('./css-cascade.js');
/**
 * Die Klassen eines Knotens als Liste.
 * @param {FakeEl | null | undefined} el
 */
const klassenVon = (el) => (el?.getAttribute?.('class') ?? '').split(/\s+/).filter(Boolean);
const healthCss = sheet('health.css');
const layoutCss = sheet('layout.css');

/**
 * getComputedStyle der Buehne fuer eine Fensterbreite: die Detailspalte steht
 * oder faellt, wie layout.css es an der Container-Breite entscheidet (die
 * Flaeche des Moduls ist hier so breit wie das Fenster).
 * @type {(breite: number) => (el: unknown) => Record<string, unknown>}
 */
const spalten = (breite) => (el) => (/** @type {FakeEl} */ (el).matches?.('.split-view__detail')
  ? { display: layoutCss.value(/** @type {FakeEl} */ (el), 'display', { env: { ...at(breite < 640 ? PHONE : DESKTOP, { width: breite }), containers: { 'module-surface': breite } } }) }
  : {});

// Eine Uebersicht, die etwas zu sagen hat: eine Dosis heute, eine Bedarfsdosis.
const UEBERSICHT = {
  '/health/medications': () => ({ data: [
    { id: 8, user_id: 1, name: 'Ibuprofen', active: 1, prn: 0, schedules: [{ id: 2, medication_id: 8, time_of_day: '23:59', days_mask: null, dose_qty: 1, active: 1 }], logs: [] },
    { id: 9, user_id: 1, name: 'Novalgin', active: 1, prn: 1, prn_dose_qty: 1, prn_min_interval_hours: 6, schedules: [], logs: [] },
  ] }),
};

/**
 * Pseudoklassen am gezeichneten Baum: `:has()` mit beliebigem relativem
 * Selektor (auch mehrstufig) und `:empty`, wie der Browser sie beantwortet.
 * @type {(el: FakeEl, name: string, arg?: string) => boolean}
 */
const baum = (el, name, arg) => {
  if (name === 'has') {
    // Wie `:scope <arg>`: das Element markiert, gefragt ab seinem Elternteil
    // (dort liegen auch die Geschwister fuer `+`/`~`).
    el.setAttribute('data-baum-scope', '');
    try {
      return splitTop(String(arg)).some((rel) => (el.parentElement ?? el).querySelectorAll(`[data-baum-scope] ${rel.trim()}`).length > 0);
    } finally { el.removeAttribute('data-baum-scope'); }
  }
  if (name === 'empty') return el.children.length === 0 && el.textContent === '';
  return false;
};

const DIALOG_ANTWORTEN = {
  ...zyklus(),
  '/health/medications': () => ({ data: [{ id: 8, user_id: 1, name: 'Ibuprofen', active: 1, prn: 0, schedules: [], logs: [{ id: 5, medication_id: 8, taken_at: `${heuteKey()}T08:00`, status: 'taken', dose_qty: 1 }] }] }),
};

/**
 * Die Stellung eines Elements im Dokument (Index in Dokumentreihenfolge).
 * @param {FakeEl} root
 * @param {FakeEl} el
 */
const stelle = (root, el) => [...root.descendants()].indexOf(el);

// --------------------------------------------------------
// Paket C: die Bereiche, gezeichnet (vorher Quelltext-Ausschnitte)
// --------------------------------------------------------

/**
 * Das Panel eines Bereichs auf der gezeichneten Seite.
 * @param {FakeEl} container
 * @param {string} route
 */
const panelVon = (container, route) => /** @type {FakeEl} */ (container.querySelector(`[data-health-panel="${route}"]`));
/**
 * Der Titel des zuletzt geoeffneten Dialogs.
 * @param {unknown[]} opened
 */
const zuletzt = (opened) => /** @type {ModalOpts | undefined} */ (opened.at(-1))?.title;

const LEERE_BEREICHE = [
  ['/health/vitals', 'vitals-add-first'],
  ['/health/meds', 'meds-add-first'],
  ['/health/labs', 'labs-add-first'],
  ['/health/activity', 'activity-add'],
  ['/health/prevention', 'prevention-add-first'],
  ['/health/nutrition', 'nutrition-add-first'],
];

test('R22 D12: ein Leerzustand je Ebene - der leere Bereich mit Aktion, die leere Karte als ruhige Zeile', async () => {
  // BEREICH: Glyphe, Titel, Satz, Aktion - eine Bauform fuer alle leeren Bereiche.
  for (const [route, aktion] of LEERE_BEREICHE) {
    healthState._activeArea = null;
    await withHealth({ route, width: 1280 }, async ({ container, opened }) => {
      const panel = panelVon(container, route);
      const leer = panel.querySelectorAll('.health-area-empty');
      assert.equal(leer.length, 1, `${route}: genau ein Leerzustand`);
      assert.ok(leer[0].querySelector('.empty-state__title')?.textContent.trim(), `${route}: mit Titel`);
      assert.ok(leer[0].querySelector('.empty-state__description')?.textContent.trim(), `${route}: mit Satz`);
      const knopf = leer[0].querySelector(`[data-action="${aktion}"]`);
      assert.ok(knopf, `${route}: mit der Anlege-Aktion`);
      assert.ok(klassenVon(knopf).includes('btn--secondary') && !klassenVon(knopf).includes('btn--primary'), `${route}: neben dem FAB ruhig, kein zweiter violetter Knopf (D5)`);
      // Kein zweiter Leerzustand darunter: kein "Waehle einen Befund", kein "Heute ist nichts faellig".
      assert.equal(panel.querySelectorAll('.card-empty-row, .empty-state--compact').length, 0, `${route}: nur der eine Leerzustand`);
      // Die Aktion legt an wie der FAB.
      healthState._fab.click();
      await zug();
      const perFab = zuletzt(opened);
      const vorher = opened.length;
      knopf.click();
      await zug();
      assert.ok(perFab, `Reichweite: ${route} hat einen FAB mit Dialog`);
      assert.equal(opened.length, vorher + 1, `${route}: die Aktion oeffnet einen Dialog`);
      assert.equal(zuletzt(opened), perFab, `${route}: den Dialog des FAB`);
    });
    await withHealth({ route, width: 1280, access: 'read' }, ({ container }) => {
      const leer = panelVon(container, route).querySelectorAll('.health-area-empty');
      assert.equal(leer.length, 1, `${route} nur lesend: der Leerzustand steht`);
      assert.equal(leer[0].querySelectorAll('button').length, 0, `${route} nur lesend: ohne Anlege-Aktion`);
    });
  }
  // KARTE: die ruhige Zeile, nie ein nackter grauer Satz.
  healthState._activeArea = null;
  await withHealth({ route: '/health', width: 1280 }, ({ container }) => {
    const panel = panelVon(container, '/health');
    for (const karte of [/** @type {FakeEl} */ (panel.querySelector('.health-overview__card--due')), ...panel.querySelectorAll('.health-overview__card:not([class*="--"])')]) {
      if (!karte.querySelector('.health-overview__card-title')?.textContent.includes('reminders') && !karte.classList.contains('health-overview__card--due')) continue;
      assert.equal(karte.querySelectorAll('.card-empty-row').length, 1, `${karte.getAttribute('class')}: die ruhige Zeile`);
      assert.equal(karte.querySelectorAll('.empty-state, .reminders-empty').length, 0, `${karte.getAttribute('class')}: kein nackter Satz`);
    }
  });
  // Medikamente, nichts faellig: die Karte "Heute faellig" sagt es als ruhige Zeile.
  const ohneFaelliges = { '/health/medications': () => ({ data: [{ id: 8, user_id: 1, name: 'Ibuprofen', active: 1, prn: 0, schedules: [], logs: [] }] }) };
  await withHealth({ route: '/health/meds', width: 1280, answers: ohneFaelliges }, ({ container }) => {
    const panel = panelVon(container, '/health/meds');
    assert.equal(panel.querySelectorAll('.health-area-empty').length, 0, 'mit Medikament kein Bereichs-Leerzustand');
    assert.equal(panel.querySelectorAll('.card-empty-row').length, 1, 'nichts faellig: die ruhige Zeile');
    assert.equal(panel.querySelectorAll('.empty-state--compact').length, 0);
  });
  // Leere Woche: die Zeile mit Erfassen (eine alte Einheit, damit der Bereich nicht leer ist).
  const alteEinheit = { '/health/activities': { data: [{ id: 31, user_id: 1, type: 'run', performed_at: `${addLocalDays(heuteKey(), -60)}T08:00`, duration_min: 30 }] } };
  await withHealth({ route: '/health/activity', width: 1280, answers: alteEinheit }, async ({ container, opened }) => {
    const zeile = panelVon(container, '/health/activity').querySelectorAll('.card-empty-row');
    assert.equal(zeile.length, 1, 'leere Woche: eine ruhige Zeile');
    /** @type {FakeEl} */ (zeile[0].querySelector('.card-empty-row__action')).click();
    await zug();
    healthState._fab.click();
    await zug();
    assert.equal(opened.length, 2, 'Reichweite: beide Wege oeffnen');
    assert.equal(/** @type {ModalOpts} */ (opened[0]).title, /** @type {ModalOpts} */ (opened[1]).title, 'die Zeile erfasst wie der FAB');
  });
  await withHealth({ route: '/health/activity', width: 1280, answers: alteEinheit, access: 'read' }, ({ container }) => {
    assert.equal(panelVon(container, '/health/activity').querySelectorAll('.card-empty-row__action').length, 0, 'nur lesend: die Zeile ohne Erfassen');
  });
  // EIN VERB JE AKTION: der Zyklus-FAB protokolliert den Tag, die Heute-Karte fuehrt ihn nicht ein zweites Mal.
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklus() }, async ({ container, opened }) => {
    const panel = panelVon(container, '/health/cycle');
    assert.equal(panel.querySelectorAll('[data-action="cycle-log-today"]').length, 0, 'kein zweiter Tag-Knopf');
    assert.equal(panel.querySelectorAll('.btn--primary').length, 0, 'kein zweiter Primaerknopf neben dem FAB');
    assert.equal(healthState._fab.hidden, false);
    healthState._fab.click();
    await zug();
    const perFab = zuletzt(opened);
    health.openDayLogModal(heuteKey());
    await zug();
    assert.equal(perFab, zuletzt(opened), 'der FAB protokolliert den heutigen Tag');
  });
  await withHealth({ route: '/health/cycle', width: 1280, answers: zyklus(), access: 'read' }, () => {
    assert.equal(healthState._fab.hidden, true, 'ohne Recht am Zyklus kein FAB');
  });
});

/** Die Fastenseite, wie die Gesundheit sie zeichnet: ein beendetes Fasten im Verlauf - oder keins. */
const FASTEN = { id: 11, revision: 1, start_at: '2026-06-10T18:00:00Z', end_at: '2026-06-11T10:00:00Z', start_tzid: 'Europe/Berlin', goal_minutes: 960, rating: 4 };
const LAUFEND = { id: 12, revision: 1, start_at: '2026-06-11T18:00:00Z', start_tzid: 'Europe/Berlin', goal_minutes: 960 };
/** @param {{ active?: typeof LAUFEND | null, history?: (typeof FASTEN)[], canWrite?: boolean }} [stand] */
const fastenSeite = ({ active = null, history = [FASTEN], canWrite = true } = {}) => ({
  route: '/health/fasting', width: 1280, capabilities: { health_use_fasting: 'allow' },
  answers: {
    '/family/members': { data: [{ id: 1, display_name: 'Ada' }] },
    '/health/fasting/state': { data: { active, history, canWrite, settings: {} } },
    '/health/fasting/stats': { data: { allTime: { count: history.length }, year: {}, last30Days: {}, weekly: [] } },
  },
  writes: { post: async () => ({ data: { active: { ...LAUFEND } } }), put: async () => ({ data: {} }), patch: async () => ({ data: {} }) },
});
/** Das "..." des Rings; jede Verlaufszeile hat ihr eigenes (#1800). */
const menuePunkte = (/** @type {FakeEl} */ panel) => panel.querySelectorAll('#fasting-more-menu .popover-menu__item[data-action]').map((b) => b.getAttribute('data-action'));

test('#1506: a list without rows speaks one form in every area - the quiet row of the card', async () => {
  const report = (/** @type {number} */ id, /** @type {number} */ age, /** @type {unknown[]} */ results) => ({ id, user_id: 1, report_date: addLocalDays(heuteKey(), -age), results });
  const one = { id: 5, analyte: 'Ferritin', value: 41, unit: 'ng/ml' };
  /** @param {FakeEl} panel @param {string} text @param {string} where */
  const quietRow = (panel, text, where) => {
    const rows = panel.querySelectorAll('.card-empty-row').filter((el) => el.textContent.trim() === text);
    assert.equal(rows.length, 1, `${where}: the quiet row says it`);
    assert.equal(panel.querySelectorAll('.empty-state--compact, .empty-hint').length, 0, `${where}: no second form`);
  };
  await withHealth({ route: '/health/labs', width: 1280, answers: { '/health/labs': { data: [report(1, 3, [])] } } }, ({ container }) => {
    quietRow(panelVon(container, '/health/labs'), 'health.labs.noAnalytes', 'a report without results');
  });
  await withHealth({ route: '/health/labs', width: 1280, answers: { '/health/labs': { data: [report(1, 3, [one])] } } }, ({ container }) => {
    quietRow(panelVon(container, '/health/labs'), 'health.labs.trend.tooFew', 'a trend of one report');
  });
  // The filter of the history leaves no row: the history itself is there.
  const seite = fastenSeite();
  await withHealth(seite, async ({ container }) => {
    await zug();
    const panel = panelVon(container, '/health/fasting');
    assert.equal(panel.querySelectorAll('.fasting-history__row').length, 1, 'reach: a history to filter');
    seite.answers['/health/fasting/state'].data.history = [];
    const from = /** @type {FakeEl} */ (panel.querySelector('[data-fasting-from]'));
    from.value = '2026-07-01';
    /** @type {FakeEl} */ (panel.querySelector('[data-fasting-filters]')).dispatchEvent({ type: 'change', bubbles: true });
    await zug();
    quietRow(panel, 'health.fasting.noHistory', 'a filter without a hit');
  });
});

test('R23 D14 + R24 E9: Fasten - der FAB startet, der Ring traegt keinen Startknopf, Nachtragen steht an EINER Stelle', async () => {
  // Leer: der Nachtrag ist die Aktion des Leerzustands, nicht ein Menuepunkt.
  await withHealth(fastenSeite({ history: [] }), async ({ container }) => {
    await zug();
    const panel = panelVon(container, '/health/fasting');
    const nachtrag = panel.querySelectorAll('[data-fasting-backfill]');
    assert.equal(nachtrag.length, 1, 'leer: EIN Weg zum Nachtragen');
    assert.ok(nachtrag[0].closest('.empty-state'), 'leer: im Leerzustand');
    assert.ok(klassenVon(nachtrag[0]).includes('btn--secondary') && !klassenVon(nachtrag[0]).includes('btn--ghost'), 'ruhig, kein Geisterknopf');
    assert.deepEqual(menuePunkte(panel), ['fasting-settings'], 'leer: im "..." nur die Einstellungen');
  });
  // Mit Verlauf: Nachtragen und Einstellungen im "..." des Rings, nicht als Knoepfe.
  await withHealth(fastenSeite(), async ({ container, writesAsked, opened }) => {
    await zug();
    const panel = panelVon(container, '/health/fasting');
    assert.deepEqual(menuePunkte(panel), ['fasting-backfill', 'fasting-settings'], 'mit Verlauf: Nachtragen und Einstellungen im "..."');
    assert.equal(panel.querySelectorAll('[data-fasting-backfill]:not(.popover-menu__item)').length, 0, 'kein Nachtrag-Knopf am Verlauf');
    assert.equal(panel.querySelectorAll('[data-fasting-action]').length, 0, 'ohne laufendes Fasten kein Startknopf im Ring');
    const fab = healthState._fab;
    assert.equal(fab.hidden, false, 'der FAB startet');
    assert.equal(fab.getAttribute('aria-label'), 'health.fasting.start', 'und heisst "Fasten starten"');
    const vorher = opened.length;
    fab.click();
    await zug();
    assert.equal(opened.length, vorher, 'der FAB traegt keinen Nachtrag');
    assert.ok(writesAsked().some((w) => /^POST \/health\/fasting/.test(w)), `der FAB startet ein Fasten (${writesAsked().join(', ')})`);
  });
  // Laufend: kein Start mehr ueber den FAB, im Ring nur "Beenden".
  await withHealth(fastenSeite({ active: LAUFEND }), async ({ container }) => {
    await zug();
    assert.equal(healthState._fab.hidden, true, 'ein laufendes Fasten startet nicht noch einmal');
    const ring = panelVon(container, '/health/fasting').querySelectorAll('[data-fasting-action]');
    assert.deepEqual(ring.map((b) => b.textContent.trim()), ['health.fasting.finish'], 'im Ring nur Beenden');
  });
  await withHealth(fastenSeite({ canWrite: false }), async () => {
    await zug();
    assert.equal(healthState._fab.hidden, true, 'ohne Recht kein Start');
  });
});

test('R24 G5 P2-5: das Fastenziel steht vor dem Start, dieselbe Leiste wie im Blatt, sie speichert sofort', async () => {
  const { fastingPreferencesHtml } = await import('../public/components/fasting-controls.ts');
  const presets = (/** @type {FakeEl} */ root) => root.querySelectorAll('[data-fasting-preset]').map((b) => b.getAttribute('data-fasting-preset'));
  await withHealth(fastenSeite(), async ({ container, writesAsked }) => {
    await zug();
    const ziel = panelVon(container, '/health/fasting').querySelectorAll('[data-fasting-goal-host]');
    assert.equal(ziel.length, 1, 'ohne laufendes Fasten traegt die Karte die Ziel-Leiste');
    assert.ok(ziel[0].closest('.fasting-hero'), 'in der Bereit-Karte');
    const blatt = parseHtml(`<div>${markupOf(fastingPreferencesHtml({}))}</div>`).children[0];
    assert.ok(presets(blatt).length >= 3, 'Reichweite: das Blatt traegt eine Leiste');
    assert.deepEqual(presets(ziel[0]), presets(blatt), 'dieselbe Leiste wie im Blatt');
    /** @type {FakeEl} */ (ziel[0].querySelector('[data-fasting-preset="16"]')).click();
    await zug();
    assert.ok(writesAsked().some((w) => /\/health\/fasting\/settings/.test(w)), `die Wahl speichert sofort (${writesAsked().join(', ')})`);
  });
  for (const [fall, stand] of /** @type {[string, Parameters<typeof fastenSeite>[0]][]} */ ([['laufend', { active: LAUFEND }], ['nur lesend', { canWrite: false }]])) {
    await withHealth(fastenSeite(stand), async ({ container }) => {
      await zug();
      assert.equal(panelVon(container, '/health/fasting').querySelectorAll('[data-fasting-goal-host]').length, 0, `${fall}: keine Ziel-Leiste`);
    });
  }
});

test('R24 E10: auch die Bedarfsdosis nimmt man am Ring, mit dem Namen des Medikaments', async () => {
  healthState._activeArea = null;
  await withHealth({ route: '/health', width: 1280, answers: UEBERSICHT }, ({ container }) => {
    const zeile = container.querySelector('.health-overview__card--prn .health-prn');
    assert.ok(zeile, 'Reichweite: die Bedarfszeile ist gezeichnet');
    const ring = zeile.querySelectorAll('button.health-dose__check.check-ring[data-prn-take]');
    assert.equal(ring.length, 1, 'derselbe Ring wie bei der geplanten Dosis');
    assert.equal(ring[0].getAttribute('aria-label'), 'health.meds.takeNamed{"name":"Novalgin"}', 'der Name nennt das Medikament');
    assert.equal(zeile.querySelectorAll('.btn--primary, .btn--ghost, .health-prn__take').length, 0, 'kein Kapselknopf mehr');
    assert.ok(stelle(zeile, ring[0]) < stelle(zeile, /** @type {FakeEl} */ (zeile.querySelector('.health-dose__name'))), 'der Ring steht vor dem Namen');
    // Bei 1920 brach "Ibuprofen · 400 / mg" neben "Noch nicht geno...": bis 32rem steht der Name allein.
    const name = /** @type {FakeEl} */ (zeile.querySelector('.health-dose__name'));
    const schmal = { env: { ...DESKTOP, containers: { 'list-rows': 400 } } };
    const breiter = { env: { ...DESKTOP, containers: { 'list-rows': 700 } } };
    assert.equal(healthCss.value(name, 'flex', schmal), '1 0 100%', 'schmal steht der Name allein');
    assert.notEqual(healthCss.value(name, 'flex', breiter), '1 0 100%', 'breiter nicht');
  });
  assert.equal(read('public/locales/de.json').includes('"takeFor"'), false, 'der zweite Wortlaut ist weg');
});

test('R24 G5 P2-7: Telefon-Uebersicht - Bei Bedarf neben Heute faellig, die Vitalkarte nennt, was sie zeigt', async () => {
  for (const [breite, titel] of /** @type {[number, string][]} */ ([[390, 'health.overview.vitals.recentTitle'], [1280, 'health.overview.vitals.title']])) {
    healthState._activeArea = null;
    await withHealth({ route: '/health', width: breite, computed: spalten(breite), answers: UEBERSICHT }, ({ container }) => {
      const karte = (/** @type {string} */ teil) => container.querySelector(`.health-overview__card--${teil}`);
      const vital = /** @type {FakeEl} */ (karte('vitals'));
      assert.equal(/** @type {FakeEl} */ (vital.querySelector('.health-overview__card-title')).textContent.trim(), titel, `${breite}: der Titel nennt, was die Karte zeigt`);
      // E9: kein zweiter Erfassen-Weg in der leeren Karte - der FAB traegt den Messwert.
      const koerper = /** @type {FakeEl} */ (vital.querySelector('.health-overview__card-body'));
      assert.equal(koerper.querySelectorAll('.card-empty-row').length, 1, 'Reichweite: die Karte ist leer');
      assert.equal(koerper.querySelectorAll('button').length, 0, `${breite}: die leere Karte ohne Aktion`);
      if (breite !== 390) return;
      const [due, prn, liste] = [karte('due'), karte('prn'), container.querySelector('nav.health-areas')];
      assert.ok(due && prn && liste, 'Reichweite: Heute faellig, Bei Bedarf, die Liste');
      assert.ok(stelle(container, due) < stelle(container, prn), 'Heute faellig, dann Bei Bedarf');
      assert.ok(stelle(container, prn) < stelle(container, liste), 'Bei Bedarf vor der Bereichsliste');
      assert.ok(stelle(container, liste) < stelle(container, vital), 'dann die Werte');
      assert.equal(prn.closest('.health-overview__more'), null, 'Bei Bedarf steht nicht in der Falte');
      assert.doesNotMatch(/** @type {FakeEl} */ (container.querySelector('.health-vitals__more-names')).textContent, /health\.meds\.prn\.title/, 'die Zeile nennt Bei Bedarf nicht');
    });
  }
});

test('R24 G5 P2-4/P3-6: Pflichtfeld zuerst, Seltenes gefaltet und benannt, ein Leerzustand', async () => {
  {
    // Vorsorge: der Name traegt den Stern und ist Pflicht, solange keine Art gewaehlt ist.
    const arten = { '/health/prevention/types': { data: [{ id: 3, name: 'Zahnarzt', interval_months: 6 }] } };
    await withHealth({ route: '/health/prevention', width: 1280, answers: arten }, async ({ opened }) => {
      health.openPreventionModal(null);
      await zug();
      const { panel } = formular(opened);
      assert.ok(panel.querySelector('label[for="prevention-name"] .required-marker'), 'der Name traegt den Stern');
      const art = /** @type {FakeEl} */ (panel.querySelector('#prevention-type'));
      const name = /** @type {FakeEl & { required: boolean }} */ (panel.querySelector('#prevention-name'));
      assert.equal(name.required, true, 'ohne Art ist der Name Pflicht');
      art.value = '3';
      art.dispatchEvent({ type: 'change', bubbles: true });
      assert.equal(name.required, false, 'mit Art nicht mehr');
      art.value = '';
      art.dispatchEvent({ type: 'change', bubbles: true });
      assert.equal(name.required, true, 'und wieder, wenn die Art geht');
      // Seit 2c die Vorlage advancedSectionTemplate: der Hinweis steht im gezeichneten Aufklapper.
      assert.match(panel.querySelector('.form-advanced__hint')?.textContent ?? '', /health\.prevention\.field\.intervalMonths/, 'Weitere Angaben nennt, was dahinter liegt');
    });
    await withHealth({ route: '/health/meds', width: 1280, answers: DIALOG_ANTWORTEN }, async ({ opened }) => {
      let panel;
      // Medikament: auch es nennt, was dahinter liegt (seit 2c die Vorlage
      // advancedSectionTemplate - der Hinweis steht im gezeichneten Aufklapper).
      health.openMedModal(null);
      await zug();
      ({ panel } = formular(opened));
      assert.match(panel.querySelector('.form-advanced__hint')?.textContent ?? '', /health\.meds\.field\.stockQty/, 'das Medikament nennt den Bestand');
      // Naehrwerte: sichtbar nur die Energie, die Makros hinter Weitere Angaben.
      health.openNutritionModal(null);
      await zug();
      ({ panel } = formular(opened));
      const zahlen = panel.querySelectorAll('input[type="number"]');
      const offen = zahlen.filter((i) => !i.closest('details'));
      assert.equal(offen.length, 1, `sichtbar nur ein Zahlfeld (${offen.map((i) => i.id).join(', ')})`);
      assert.match(offen[0].id, /energy|kcal/i, 'die Energie');
      assert.ok(zahlen.length > 3, 'die Makros stehen gefaltet dahinter');
      // Erstfokus: Anlegen das erste Pflichtfeld, Bearbeiten am Finger der Titel.
      const faelle = {
        vitals: [() => health.openVitalModal({}), () => health.openVitalModal({ row: /** @type {NonNullable<Parameters<typeof health.openVitalModal>[0]>['row']} */ ({ id: 3, user_id: 1, type: 'weight', value_num: 70, unit: 'kg', measured_at: `${heuteKey()}T07:00` }) })],
        meds: [() => health.openMedModal(null), () => health.openMedModal(/** @type {Parameters<typeof health.openMedModal>[0]} */ (/** @type {unknown} */ ({ id: 8, user_id: 1, name: 'Ibuprofen', active: 1, prn: 0, schedules: [] })))],
        labs: [() => health.openLabModal(null), () => health.openLabModal(/** @type {Parameters<typeof health.openLabModal>[0]} */ (/** @type {unknown} */ ({ id: 7, user_id: 1, report_date: heuteKey(), results: [] })))],
        prevention: [() => health.openPreventionModal(null), () => health.openPreventionModal(/** @type {Parameters<typeof health.openPreventionModal>[0]} */ (/** @type {unknown} */ ({ id: 4, user_id: 1, name: 'Zahnarzt', performed_on: heuteKey() })))],
        nutrition: [() => health.openNutritionModal(null), () => health.openNutritionModal(/** @type {Parameters<typeof health.openNutritionModal>[0]} */ ({ id: 6, user_id: 1, consumed_at: `${heuteKey()}T12:00`, energy_kcal: 500 }))],
      };
      for (const [bereich, [neu, bearbeiten]] of Object.entries(faelle)) {
        neu();
        await zug();
        assert.equal(/** @type {ModalOpts} */ (opened.at(-1)).initialFocus, 'first-field', `${bereich}: Anlegen fokussiert das erste Pflichtfeld`);
        bearbeiten();
        await zug();
        assert.equal(/** @type {ModalOpts} */ (opened.at(-1)).initialFocus, 'edit', `${bereich}: Bearbeiten am Finger der Titel`);
      }
      // Die Art der Aktivitaet ist eine Pflicht-AUSWAHL: der Dialog nennt sie, die Regel suchte Tippfelder.
      health.openActivityModal(null);
      await zug();
      assert.equal(/** @type {ModalOpts} */ (opened.at(-1)).initialFocus, '#activity-type');
      assert.equal(formular(opened).panel.querySelector('#activity-type')?.tagName, 'SELECT', 'Reichweite: das genannte Feld steht im Dialog');
      health.openActivityModal(/** @type {Parameters<typeof health.openActivityModal>[0]} */ (/** @type {unknown} */ ({ id: 5, user_id: 1, type: 'walk', performed_at: `${heuteKey()}T08:00` })));
      await zug();
      assert.equal(/** @type {ModalOpts} */ (opened.at(-1)).initialFocus, 'edit', 'Aktivitaet bearbeiten: am Finger der Titel');
    });
  }
  // Naehrwerte ohne Eintrag und ohne Ziel: nur der Leerzustand des Bereichs.
  for (const [fall, ziel, abschnitt] of [['ohne Ziel', null, 0], ['mit Ziel', { energy_kcal: 2000 }, 1]]) {
    await withHealth({ route: '/health/nutrition', width: 1280, answers: { '/health/nutrition/summary': { data: { totals: {}, target: ziel } } } }, ({ container }) => {
      const panel = panelVon(container, '/health/nutrition');
      assert.equal(panel.querySelectorAll('.health-area-empty').length, 1, `${fall}: der Leerzustand des Bereichs`);
      assert.equal(panel.querySelectorAll('.health-nutrition-progress, .health-nutrition-today__none').length, abschnitt, `${fall}: der Ziel-Abschnitt ${abschnitt ? 'steht' : 'faellt weg'}`);
    });
  }
});

test('ein neuer Eintrag beginnt mit "jetzt" in der Haushaltszone, nicht in der des Geraets (#829)', async (t) => {
  // Der Server liest den Wert als Wanduhr des Haushalts: aus der Geraeteuhr gebaut
  // stuende der Eintrag auf Reisen um die Zonendifferenz daneben, oft am falschen Tag.
  const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-06-15T10:30:00Z') });
  const oeffner = { vital: () => health.openVitalModal({}), activity: () => health.openActivityModal(null), nutrition: () => health.openNutritionModal(null) };
  for (const [zone, jetzt] of [['Pacific/Kiritimati', '2026-06-16T00:30'], ['Pacific/Pago_Pago', '2026-06-14T23:30']]) {
    setDisplayTimeZone(zone);
    try {
      await withHealth({ route: '/health/meds', width: 1280, answers: {} }, async ({ opened }) => {
        for (const [name, oeffne] of Object.entries(oeffner)) {
          const vorher = opened.length;
          oeffne();
          await zug();
          assert.equal(opened.length, vorher + 1, `Reichweite: ${name} oeffnet`);
          assert.equal(formular(opened).panel.querySelector('yuvomi-datepicker[type="datetime"]')?.getAttribute('value'), jetzt, `${name} in ${zone}`);
        }
      });
    } finally { setDisplayTimeZone(null); }
  }
});

/** Vitalwerte der letzten Tage: Gewicht und Blutdruck mit Puls. */
const VITALWERTE = () => [
  { id: 21, user_id: 1, type: 'weight', value_num: 65.2, unit: 'kg', measured_at: `${addLocalDays(heuteKey(), -3)}T07:00` },
  { id: 22, user_id: 1, type: 'weight', value_num: 66, unit: 'kg', measured_at: `${addLocalDays(heuteKey(), -1)}T07:00` },
  { id: 23, user_id: 1, type: 'bp', value_num: 124, value_num2: 82, value_num3: 66, unit: 'mmHg', measured_at: `${addLocalDays(heuteKey(), -2)}T07:00` },
  { id: 24, user_id: 1, type: 'bp', value_num: 120, value_num2: 80, value_num3: 64, unit: 'mmHg', measured_at: `${addLocalDays(heuteKey(), -1)}T07:00` },
];

test('R24 G5 P2-6/P3-2/P3-3: eine Zeitraum-Zeile, eine Kachel, Diagramm mit fester Hoehe, kein Loch', async () => {
  const { CHART } = await import('../public/utils/chart.ts');
  const { CHANNEL_COLORS } = await import('../public/pages/health/charts.ts');
  health.setViewStateForTest('vitals', { range: 'month', anchor: heuteKey(), selectedType: 'bp', sheetType: null, moreExpanded: false });
  await withHealth({ route: '/health/vitals', width: 1280, answers: { '/health/vitals': { data: VITALWERTE() } } }, ({ container, doc }) => {
    const panel = panelVon(container, '/health/vitals');
    const zeile = panel.querySelectorAll('.health-vitals__toolbar.health-period-row');
    assert.equal(zeile.length, 1, 'eine Zeitraum-Zeile');
    assert.ok(zeile[0].children[0].matches('.segmented.health-vitals__ranges'), 'das Kanon-Segment fuehrt die Zeile');
    assert.equal(zeile[0].querySelectorAll('[data-step]').length, 2, 'der Stepper in derselben Zeile');
    assert.equal(panel.querySelectorAll('[data-step]').length, 2, 'kein zweiter Stepper im Diagrammkopf');
    const aktiv = zeile[0].querySelector('.segmented__item.is-active, [aria-checked="true"], [aria-pressed="true"]');
    assert.ok(aktiv, 'Reichweite: ein Zeitraum ist gewaehlt');
    assert.equal(healthCss.value(aktiv, 'background-color', { env: DESKTOP }), null, 'keine eigene Segment-Pille der Gesundheit');
    // Geometrie: ab der Grundbreite bleibt die Hoehe in Pixeln (CHART.H), die Breite in Einheiten.
    const hoehe = () => {
      // Hin und zurueck: derselbe Zeitraum zeichnet nicht neu.
      for (const range of ['week', 'month']) /** @type {FakeEl} */ (panel.querySelector(`.health-vitals__toolbar [data-range="${range}"]`)).click();
      const wirt = /** @type {FakeEl} */ (panel.querySelector('#health-vitals-detail'));
      const svg = wirt.querySelector('svg.health-chart');
      assert.ok(svg, 'Reichweite: das Diagramm ist gezeichnet');
      const [, , w, h] = /** @type {string} */ (svg.getAttribute('viewBox')).split(' ').map(Number);
      return { w, h, gemerkt: Number(wirt.getAttribute('data-chart-h')) };
    };
    for (const [breite, soll] of [[500, CHART.H], [842, Math.round((CHART.W * CHART.H) / 810)]]) {
      doc.rectOf = (el) => (el.id === 'health-vitals-detail' ? { left: 0, top: 0, width: breite, height: 300 } : null);
      const { w, h, gemerkt } = hoehe();
      assert.equal(w, CHART.W, `${breite}: die Breite in Einheiten bleibt - an ihr haengt der Schriftmassstab`);
      assert.equal(h, soll, `${breite}: die Hoehe in Einheiten`);
      assert.equal(gemerkt, soll, `${breite}: der Wirt merkt die gezeichnete Hoehe`);
    }
    assert.equal(Math.round((810 * Math.round((CHART.W * CHART.H) / 810)) / CHART.W), CHART.H, '810px breit, CHART.H hoch');
    // Der Puls auf eigener Achse traegt den Modulton, nicht Amber.
    // Die Tinte je Achse: Linien, Punkte und Spannen tragen die Farbe ihres Kanals.
    const striche = (/** @type {FakeEl} */ svg) => [...new Set([...svg.descendants()].flatMap((e) => [e.getAttribute('stroke'), e.getAttribute('fill')]).filter((c) => c && CHANNEL_COLORS.includes(c)))];
    const wirt = /** @type {FakeEl} */ (panel.querySelector('#health-vitals-detail'));
    const primaer = wirt.querySelector('svg.health-chart:not(.health-chart--secondary)');
    const puls = wirt.querySelector('svg.health-chart--secondary');
    assert.ok(primaer && puls, 'Reichweite: Blutdruck und Puls je mit eigener Achse');
    assert.deepEqual(striche(primaer), [CHANNEL_COLORS[0]], 'der Blutdruck als Spanne im Modulton');
    assert.deepEqual(striche(puls), [CHANNEL_COLORS[0]], 'der Puls allein im Modulton');
    // Kein Loch: fuenf Kacheln in vier Spalten - die letzte nimmt die Zeile.
    const raster = parseHtml(`<div class="health-vitals__cards metric-rows">${'<button class="metric-card"></button>'.repeat(5)}</div>`).children[0];
    // Die Stellung unter Geschwistern beantwortet die Attrappe nicht - hier wie im Browser gezaehlt.
    /** @type {(el: FakeEl, name: string, arg?: string) => boolean} */
    const reihe = (el, name, arg) => {
      const kinder = el.parentElement?.children ?? [el];
      const nr = kinder.indexOf(el) + 1;
      if (name === 'last-child') return nr === kinder.length;
      if (name === 'nth-child') {
        const m = /^(\d*)n\+(\d+)$/.exec(String(arg).replace(/\s/g, ''));
        return m ? nr >= Number(m[2]) && (nr - Number(m[2])) % Number(m[1] || 1) === 0 : nr === Number(arg);
      }
      return baum(el, name, arg);
    };
    const spalte = (/** @type {FakeEl} */ el, /** @type {number} */ breite) => healthCss.value(el, 'grid-column', { env: { ...DESKTOP, containers: { 'metric-grid': breite } }, state: reihe });
    assert.equal(spalte(raster.children[4], 700), 'span 4', 'vier Spalten, eine Kachel allein: sie nimmt die Zeile');
    assert.equal(spalte(raster.children[3], 700), null, 'die anderen bleiben in ihrer Spur');
    assert.equal(spalte(raster.children[4], 900), null, 'fuenf Spalten: die Zeile ist voll');
  });
  // Eine Kachel: auch die Uebersicht traegt die Trendlinie.
  healthState._activeArea = null;
  await withHealth({ route: '/health', width: 1280, answers: { '/health/vitals': { data: VITALWERTE() } } }, ({ container }) => {
    const kacheln = container.querySelectorAll('.health-overview__card--vitals .metric-card');
    assert.ok(kacheln.length > 0, 'Reichweite: die Uebersicht zeigt Werte');
    for (const k of kacheln) assert.equal(k.querySelectorAll('.metric-card__spark').length, 1, `${k.getAttribute('data-vital-nav')}: mit Trendlinie`);
  });
  // Die Aktivitaet traegt dieselbe Zeile; vier Kennzahlen fuellen sie.
  const einheit = { id: 31, user_id: 1, type: 'run', performed_at: `${heuteKey()}T08:00`, duration_min: 30 };
  await withHealth({ route: '/health/activity', width: 1280, answers: { '/health/activities': { data: [einheit] } } }, ({ container }) => {
    const panel = panelVon(container, '/health/activity');
    const zeile = panel.querySelectorAll('.health-activity__toolbar.health-period-row');
    assert.equal(zeile.length, 1, 'die Aktivitaet traegt dieselbe Zeile');
    assert.equal(zeile[0].querySelectorAll('.health-activity__stepper [data-step]').length, 2, 'mit dem einen Stepper');
    const kennzahlen = panel.querySelector('.health-activity__summary');
    assert.ok(kennzahlen, 'Reichweite: die Kennzahlen stehen');
    assert.match(healthCss.value(kennzahlen, 'grid-template-columns', { env: DESKTOP }) ?? '', /^repeat\(auto-fit,/, 'vier Kennzahlen fuellen die Zeile');
  });
});

test('R24 G5 P3-4/P3-5: ein Wert fuer die naechste Periode, der Analyt waehlt seinen Verlauf', async () => {
  const { cycleStatsMarkup } = await import('../public/pages/health/views/cycle-bubble.ts');
  const { predictCycle } = await import('../public/shared/health-cycle/prediction.ts');
  const perioden = ['2026-01-01', '2026-01-25', '2026-02-26', '2026-03-26'].map((s, i) => ({ id: i + 1, start_date: s, end_date: addLocalDays(s, 4) }));
  const naechste = (/** @type {unknown} */ vorhersage) => parseHtml(`<div>${markupOf(cycleStatsMarkup(/** @type {Parameters<typeof cycleStatsMarkup>[0]} */ (vorhersage)))}</div>`).children[0]
    .querySelectorAll('.cycle-stat__head').filter((k) => k.textContent.includes('health.cycle.status.nextPeriod'));
  const peri = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (predictCycle(perioden, { perimenopause_mode: 1 }, '2026-04-01')));
  assert.ok(peri.nextStartRange, 'Reichweite: die Perimenopause liefert eine Spanne');
  const kachel = naechste(peri);
  assert.equal(kachel.length, 1, 'die Kachel steht fuer die Spanne');
  assert.equal(/** @type {FakeEl} */ (kachel[0].querySelector('[data-lucide]')).getAttribute('data-lucide'), 'calendar-heart');
  assert.equal(naechste(predictCycle(perioden, {}, '2026-04-01')).length, 0, 'ohne Spanne sagt es der Ring allein');
  // Labor: die Bewertung am Wert, der Analyt ist Zeilenkopf und Knopf.
  const befund = { id: 7, user_id: 1, report_date: heuteKey(), lab_name: 'Praxis', results: [
    { id: 1, analyte: 'Ferritin', value_num: 24, unit: 'ng/ml', flag: 'normal', ref_low: 15, ref_high: 150 },
    { id: 2, analyte: 'Vitamin D', value_num: 22, unit: 'ng/ml', flag: 'low', ref_low: 30, ref_high: 100 },
  ] };
  const frueher = { id: 6, user_id: 1, report_date: addLocalDays(heuteKey(), -60), results: [{ id: 3, analyte: 'Ferritin', value_num: 30, unit: 'ng/ml', flag: 'normal' }] };
  for (const [access, bearbeiten] of /** @type {[('write' | 'read'), number][]} */ ([['write', 1], ['read', 0]])) {
    await withHealth({ route: '/health/labs', width: 1280, access, answers: { '/health/labs': { data: [befund, frueher] } } }, ({ container }) => {
      const panel = panelVon(container, '/health/labs');
      const tabelle = panel.querySelector('.health-lab-table');
      assert.ok(tabelle, 'Reichweite: der Befund ist gezeichnet');
      assert.equal(tabelle.querySelectorAll('thead th').length, 3, 'keine Spalte Bewertung mehr');
      const vitD = /** @type {FakeEl} */ (tabelle.querySelectorAll('tbody tr').find((tr) => tr.textContent.includes('Vitamin D')));
      assert.ok(vitD.querySelector('td.health-lab-table__value .health-lab-flag--low'), 'die Bewertung steht am Wert');
      const kopf = vitD.querySelector('th[scope="row"].health-lab-table__analyte');
      assert.ok(kopf?.querySelector('button[data-lab-trend]'), 'der Analyt ist Zeilenkopf und Knopf');
      assert.ok(panel.querySelector('.health-lab-rows__analyte button[data-lab-trend]'), 'auch in den Zeilen am Telefon');
      const edit = panel.querySelectorAll('[data-action="lab-edit"]');
      assert.equal(edit.length, bearbeiten, `${access}: Bearbeiten als Abschnittsaktion`);
      if (edit.length) assert.ok(klassenVon(edit[0]).includes('btn--secondary') && klassenVon(edit[0]).includes('btn--sm'), 'kein Geisterknopf');
      assert.equal(panel.querySelectorAll('select').length, 0, 'kein natives Auswahlfeld mehr');
      // Der Tipp auf den Analyten waehlt seinen Verlauf (vorgewaehlt ist der auffaellige).
      const gewaehlt = () => [...new Set(panelVon(container, '/health/labs').querySelectorAll('button[data-lab-trend][aria-pressed="true"]').map((b) => b.getAttribute('data-lab-trend')))];
      const vorher = gewaehlt();
      assert.equal(vorher.length, 1, 'Reichweite: ein Verlauf ist vorgewaehlt');
      const anderer = vorher[0] === 'Ferritin' ? 'Vitamin D' : 'Ferritin';
      /** @type {FakeEl} */ (/** @type {FakeEl} */ (tabelle.querySelectorAll('tbody tr').find((tr) => tr.textContent.includes(anderer))).querySelector('th button[data-lab-trend]')).click();
      assert.deepEqual(gewaehlt(), [anderer], 'der Analyt waehlt seinen Verlauf');
      // Auch im neu gezeichneten Befund (wireLabsDetail): zurueck zum ersten.
      /** @type {FakeEl} */ (/** @type {FakeEl} */ (panelVon(container, '/health/labs').querySelectorAll('.health-lab-table tbody tr').find((tr) => tr.textContent.includes(/** @type {string} */ (vorher[0])))).querySelector('th button[data-lab-trend]')).click();
      assert.deepEqual(gewaehlt(), vorher, 'auch nach dem Neuaufbau waehlt der Tipp');
    });
  }
});

// --------------------------------------------------------
// Der Export-Dialog zeichnet seinen Rumpf selbst (Phase 4, Schritt 2c)
// --------------------------------------------------------
// openHealthExport() gibt dem Dialog `mount` statt eines Strings: der Rumpf
// ist ein lit-html-Template. Gemessen am geoeffneten Dialog: mount zeichnet
// Zeitraum und je Bereich einen Download, und eine neue Zeitraum-Wahl
// zeichnet die Downloads mit dem neuen Zeitraum neu (rerenderExportButtons).
test('2c: der Export-Dialog zeichnet Zeitraum und Downloads per mount, eine neue Wahl zeichnet sie neu', async () => {
  await withHealth({ route: '/health', width: 1280 }, async ({ opened, doc }) => {
    const { openHealthExport } = await import('../public/pages/health/views/overview-tiles.ts');
    openHealthExport();
    const dialog = /** @type {{ content?: string, mount?: (body: FakeEl) => void, onSave?: (panel: FakeEl) => void }} */ (opened.at(-1));
    assert.equal(dialog.content, undefined, 'kein String-Rumpf mehr');
    assert.equal(typeof dialog.mount, 'function');
    const body = /** @type {FakeEl} */ (/** @type {unknown} */ (doc.createElement('div')));
    dialog.mount?.(body);
    assert.ok(body.querySelector('#ov-export-from') && body.querySelector('#ov-export-to'), 'der Zeitraum steht im Rumpf');
    const links = () => body.querySelectorAll('[data-export-area]').map((a) => /** @type {string} */ (a.getAttribute('href')));
    assert.ok(links().length >= 1, 'je Bereich ein Download');
    dialog.onSave?.(body);
    const from = /** @type {FakeEl} */ (body.querySelector('#ov-export-from'));
    from.value = '2026-01-01';
    from.dispatchEvent({ type: 'change', bubbles: true });
    assert.ok(links().every((href) => href.includes('from=2026-01-01')), `neu gezeichnet: ${links().join(' ')}`);
  });
});

/** Eine Einnahme, an der der Dosis-Dialog oeffnet; dazu der Zyklus, den die Seite laedt. */
const MED_ANTWORTEN = {
  ...zyklus(),
  '/health/medications': () => ({ data: [{ id: 8, user_id: 1, name: 'Ibuprofen', active: 1, prn: 0, schedules: [], logs: [{ id: 5, medication_id: 8, taken_at: `${heuteKey()}T08:00`, status: 'taken', dose_qty: 1 }] }] }),
};

// 2c-5: die Dialoge zeichnen per mount() mit lit-html. Gemessen am Bestand,
// den ein geoeffneter Eintrag traegt: Feldwerte (`.value`), gewaehlte Optionen,
// gedrueckte Chips - der leere Erfassen-Dialog saehe keinen davon.

/** @param {FakeEl} panel @param {string} sel */
const feldWert = (panel, sel) => /** @type {{ value?: string } | null} */ (panel.querySelector(sel))?.value;
/** @param {FakeEl} panel @param {string} sel */
const gewaehlt = (panel, sel) => panel.querySelectorAll(`${sel} option`).filter((o) => o.hasAttribute('selected')).map((o) => o.getAttribute('value'));
/** @param {FakeEl} panel @param {string} gruppe */
const gedrueckt = (panel, gruppe) => panel.querySelectorAll(`[data-group="${gruppe}"] [aria-pressed="true"]`).map((b) => b.textContent.trim());

test('2c-5: der Tagesdialog traegt den Bestand eines Tages - Chips, Temperatur, Sichtbarkeit, Notiz, Symptomstufe', async () => {
  const tag = { id: 900, user_id: 1, log_date: heuteKey(), flow: 'medium', symptoms: [{ key: 'cramps', intensity: 2 }], feelings: ['good'],
    cervix_mucus: 'creamy', lh_test: 'positive', pregnancy_test: 'negative', intimacy: 'protected', basal_temp: 36.55, basal_temp_unit: 'f',
    note: 'muede', visibility: 'family' };
  await withHealth({ route: '/health/cycle', width: 1280, answers: { ...zyklus(), '/health/cycle/logs': { data: [tag] } } }, async ({ opened }) => {
    health.openDayLogModal(heuteKey());
    await zug();
    const { panel } = formular(opened);
    assert.deepEqual(gedrueckt(panel, 'flow'), ['health.cycle.flow.medium']);
    assert.deepEqual(gedrueckt(panel, 'mucus'), ['health.cycle.mucus.creamy']);
    assert.deepEqual(gedrueckt(panel, 'lh-test').length, 1);
    assert.equal(panel.querySelector('[data-group="pregnancy-test"] [data-pregnancy-test="negative"]')?.getAttribute('aria-pressed'), 'true');
    assert.equal(panel.querySelector('[data-group="intimacy"] [data-intimacy="protected"]')?.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(gedrueckt(panel, 'feelings'), ['health.cycle.mood.good']);
    assert.equal(feldWert(panel, '#cycle-bbt'), '36.55', 'die Basaltemperatur steht im Feld');
    assert.deepEqual(gewaehlt(panel, '#cycle-bbt-unit'), ['f'], 'die gespeicherte Einheit ist gewaehlt');
    assert.deepEqual(gewaehlt(panel, '#cycle-log-visibility'), ['family']);
    assert.equal(feldWert(panel, '#cycle-log-note'), 'muede');

    const krampf = /** @type {FakeEl} */ (panel.querySelector('[data-symptom="cramps"]'));
    const gefuellt = () => krampf.querySelectorAll('.health-choice__dot--filled').length;
    assert.equal(krampf.querySelectorAll('.health-choice__dots').length, 1, 'die Stufe steht als Punkte am Chip');
    assert.equal(gefuellt(), 2);
    krampf.click();
    assert.equal(krampf.querySelectorAll('.health-choice__dots').length, 1, 'ein Tipp zeichnet die Punkte neu, nicht dazu');
    assert.equal(gefuellt(), 3, 'die naechste Stufe ist gezeichnet');
  });
});

test('2c-5: der Medikamentendialog traegt den Bestand und zeichnet die Wochentage des neuen Zeitplans', async () => {
  await withHealth({ route: '/health/meds', width: 1280, answers: MED_ANTWORTEN }, async ({ opened }) => {
    health.openMedModal(/** @type {Parameters<typeof health.openMedModal>[0]} */ (/** @type {unknown} */ ({
      id: 8, user_id: 1, name: 'Ibuprofen', active: 1, prn: 0, stock_qty: 30, note: 'nach dem Essen', visibility: 'family', schedules: [],
    })));
    await zug();
    const { panel } = formular(opened);
    assert.equal(feldWert(panel, '#med-name'), 'Ibuprofen');
    assert.equal(feldWert(panel, '#med-stock'), '30');
    assert.equal(feldWert(panel, '#med-note'), 'nach dem Essen');
    assert.deepEqual(gewaehlt(panel, '#med-visibility'), ['family']);
    assert.equal(panel.querySelector('.form-advanced__hint')?.textContent.trim(),
      'health.meds.field.stockQty, health.meds.field.refillThreshold, health.meds.field.note', 'der Aufklapper nennt, was er birgt');
    assert.deepEqual(panel.querySelectorAll('.health-weekday').map((b) => b.getAttribute('data-day')), ['0', '1', '2', '3', '4', '5', '6'],
      'jeder Wochentag traegt seinen Index');
  });
});

test('2c-5: der Dosis-Eintrag waehlt seinen Status; loeschen laesst sich nur, was nicht aus einem Zeitplan stammt', async () => {
  const antworten = {
    ...MED_ANTWORTEN,
    '/health/medications': () => ({ data: [{ id: 8, user_id: 1, name: 'Ibuprofen', active: 1, prn: 0, schedules: [], logs: [
      { id: 5, medication_id: 8, taken_at: `${heuteKey()}T08:00`, status: 'skipped', dose_qty: 1 },
      { id: 6, medication_id: 8, schedule_id: 2, scheduled_at: `${heuteKey()}T20:00`, taken_at: `${heuteKey()}T20:05`, status: 'taken', dose_qty: 1 },
    ] }] }),
  };
  await withHealth({ route: '/health/meds', width: 1280, answers: antworten }, async ({ opened }) => {
    health.openMedLogModal(5);
    await zug();
    const frei = formular(opened).panel;
    assert.deepEqual(gewaehlt(frei, '#medlog-status'), ['skipped']);
    assert.ok(frei.querySelector('[data-action="medlog-delete"]'), 'ein freier Eintrag laesst sich loeschen');
    health.openMedLogModal(6);
    await zug();
    const geplant = formular(opened).panel;
    assert.deepEqual(gewaehlt(geplant, '#medlog-status'), ['taken']);
    assert.equal(geplant.querySelector('[data-action="medlog-delete"]'), null, 'ein geplanter Eintrag wird zurueckgenommen, nicht geloescht');
  });
});

test('2c-5: der Befunddialog traegt den Bestand; Bearbeiten markiert die Zeile, die Vorschau zeigt die Markierung', async () => {
  await withHealth({ route: '/health/labs', width: 1280, answers: MED_ANTWORTEN }, async ({ opened }) => {
    health.openLabModal(/** @type {Parameters<typeof health.openLabModal>[0]} */ (/** @type {unknown} */ ({
      id: 7, user_id: 1, report_date: heuteKey(), lab_name: 'Labor Nord', note: 'nuechtern', visibility: 'family',
      results: [{ id: 3, analyte: 'Ferritin', value_num: 88, unit: 'ng/ml', ref_low: 30, ref_high: 300, flag: 'normal' }],
    })));
    await zug();
    const { panel } = formular(opened);
    assert.equal(feldWert(panel, '#lab-name'), 'Labor Nord');
    assert.equal(feldWert(panel, '#lab-note'), 'nuechtern');
    assert.deepEqual(gewaehlt(panel, '#lab-visibility'), ['family']);
    /** @type {FakeEl} */ (panel.querySelector('[data-result-edit="3"]')).click();
    assert.equal(panel.querySelector('[data-result-id="3"]')?.getAttribute('aria-current'), 'true', 'die bearbeitete Zeile ist markiert');
    assert.equal(panel.querySelector('.health-results-add')?.getAttribute('data-editing'), '3');
    const wert = /** @type {FakeEl & { value: string }} */ (panel.querySelector('#res-value'));
    wert.value = '500';
    wert.dispatchEvent({ type: 'input' });
    assert.ok(panel.querySelector('#res-flag-preview .health-lab-flag--high'), 'die Vorschau zeigt die abgeleitete Markierung');
  });
});

// 2c-6: die Formularzeilen der Gesundheitsdialoge sind Vorlagen
// (pages/health/form-rows.ts), Zwillinge von utils/form-row.ts, das andere
// Seiten weiter als String nutzen. Diese Probe haelt beide gleich - jede
// Variante gegen das echte Original. Die Attributreihenfolge zaehlt nicht
// (lit-html setzt gebundene Attribute nach den festen; der Browser und der
// Golden Master lesen sie ungeordnet), Leerraum zwischen Elementen auch nicht.
test('2c-6: formRowsTemplate/formRowTemplate/formCompositeTemplate zeichnen dasselbe wie utils/form-row.ts', async () => {
  const { formRowsHtml, formRowHtml, formCompositeHtml } = await import('../public/utils/form-row.ts');
  const { formRowsTemplate, formRowTemplate, formCompositeTemplate } = await import('../public/pages/health/form-rows.ts');
  const { foreign } = await import('../public/utils/lit-draw.ts');
  const { REQUIRED_MARK } = await import('../public/utils/html.ts');
  const { markupOf } = await import('./lit-markup.js');
  /** @param {any} node @returns {string} */
  const kanon = (node) => {
    if (node.nodeType === 3) return String(node.textContent).replace(/\s+/g, ' ').trim();
    if (node.nodeType !== 1) return '';
    // Ein leerer Feldwert ist derselbe, ob als Attribut `value=""` (Original) oder gar nicht gesetzt (Vorlage: `.value` mit live()).
    const attrs = [...node.attrs].filter(([k, v]) => !(k === 'value' && v === '')).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => ` ${k}="${v}"`).join('');
    return `<${node.tag}${attrs}>${[...node.childNodes].map(kanon).join('')}</${node.tag}>`;
  };
  const norm = (/** @type {string} */ markup) => kanon(parseHtml(`<div>${markup}</div>`).children[0]);
  const steuer = '<input class="form-input" id="x-feld">';
  /** @type {Array<[string, Record<string, unknown>]>} */
  const zeilen = [
    ['Etikett mit for, Stern, Feld, verborgen', { label: 'Art & <Name>', labelFor: 'x-feld', field: true, attrs: { id: 'x-row', hidden: true } }],
    ['Etikett mit id, gestapelt', { label: 'Stimmung', labelId: 'x-label', stacked: true, field: true }],
    ['Beschreibung mit id, breit', { label: 'Zeitpunkt', labelFor: 'x-feld', wide: true, description: 'Hinweis "zur" Zeile', descriptionId: 'x-hint' }],
    ['schlicht', { label: 'Sichtbarkeit' }],
  ];
  for (const [fall, o] of zeilen) {
    const mitStern = fall.includes('Stern');
    const original = norm(formRowHtml(/** @type {any} */ ({ ...o, labelExtra: mitStern ? REQUIRED_MARK : '', control: steuer })));
    assert.match(original, /form-row/, `${fall}: das Original ist gezeichnet`);
    const zwilling = norm(markupOf(formRowTemplate(/** @type {any} */ ({ ...o, ...(mitStern ? { labelExtra: foreign(REQUIRED_MARK) } : {}), control: foreign(steuer) }))));
    assert.equal(zwilling, original, fall);
  }
  /** @type {Array<[string, Record<string, unknown>]>} */
  const paare = [
    ['Paar mit Trenner und Einheit', { labelledBy: 'x-label', unit: 'mmHg', parts: [
      { id: 'x-sys', label: 'oben', value: 128, attrs: { type: 'number', inputmode: 'numeric', step: '1', min: '0', required: true } },
      { separator: '/' },
      { id: 'x-dia', label: 'unten', value: null, attrs: { type: 'number', inputmode: 'numeric', step: '1', min: '0', required: true } },
    ] }],
    ['Suffix als Etikett', { parts: [
      { id: 'x-h', label: 'Stunden', suffix: 'Std.', suffixIsLabel: true, value: 7, attrs: { type: 'number', min: '0', max: '24' } },
      { id: 'x-m', label: 'Minuten', suffix: 'Min.', suffixIsLabel: true, value: 0, attrs: { type: 'number', min: '0', max: '59' } },
    ] }],
    ['Suffix beschreibt, Platzhalter, Naehrstoff, describedby', { unit: 'Tage', parts: [
      { id: 'x-n', suffix: 'g', placeholder: 28, value: '', attrs: { type: 'number', inputmode: 'decimal', step: 'any', 'data-nutrient': 'fat_g', 'aria-describedby': 'x-auto' } },
    ] }],
    ['ohne Typ', { parts: [{ id: 'x-t', value: 'Text & "Zeichen"' }] }],
  ];
  for (const [fall, o] of paare) {
    const original = norm(formCompositeHtml(/** @type {any} */ (o)));
    assert.match(original, /form-composite/, `${fall}: das Original ist gezeichnet`);
    assert.equal(norm(markupOf(formCompositeTemplate(/** @type {any} */ (o)))), original, fall);
  }
  const zeile = { label: 'A', labelFor: 'x-feld', control: steuer };
  assert.equal(norm(markupOf(formRowsTemplate([formRowTemplate({ ...zeile, control: foreign(steuer) })], { className: 'x-traeger' }))),
    norm(formRowsHtml([formRowHtml(zeile)], { className: 'x-traeger' })), 'der Traeger');
});

test('R19: Aktivitaet und Naehrwerte stehen in Formularzeilen, hoechstens die Notiz als Feld; das Medikament schaltet mit Schaltern', async () => {
  await withHealth({ route: '/health/meds', width: 1280 }, async ({ opened }) => {
    const gezeichnet = async (/** @type {() => unknown} */ oeffne) => {
      const vorher = opened.length;
      oeffne();
      await zug();
      assert.equal(opened.length, vorher + 1, 'Reichweite: der Dialog oeffnet');
      return formular([{ .../** @type {ModalOpts} */ (opened.at(-1)), onSave: undefined }]).panel;
    };
    for (const [name, oeffne] of /** @type {[string, () => unknown][]} */ ([
      ['activity', () => health.openActivityModal(null)], ['nutrition', () => health.openNutritionModal(null)], ['nutrition-target', () => health.openNutritionTargetModal()],
    ])) {
      const panel = await gezeichnet(oeffne);
      assert.ok(panel.querySelectorAll('.form-rows > .form-row').length >= 2, `${name}: Zeilen im Traeger`);
      assert.equal(panel.querySelectorAll('.modal-grid').length, 0, `${name}: kein Raster gestapelter Felder`);
      const felder = panel.querySelectorAll('.form-field').filter((el) => !el.closest('.form-rows'));
      assert.ok(felder.length <= 1, `${name}: ${felder.length} Felder unter ihrem Etikett`);
    }
    const med = await gezeichnet(() => health.openMedModal(null));
    assert.deepEqual(med.querySelectorAll('input[type="checkbox"]').map((el) => `${el.id} ${el.getAttribute('role')}`).sort(), ['med-active switch', 'med-prn switch']);
  });
});

// #3501: the status lines of the area list are about the signed-in account
// --------------------------------------------------------
/**
 * A household of two as the area routes answer it (#3501): with `user_id` the rows of
 * that person, without it the own rows and what the other member shares - and the
 * shared rows are the newer ones in every area.
 * @param {{ shares?: boolean }} [options]
 */
function twoMembers({ shares = true } = {}) {
  const today = heuteKey();
  /** @param {number} id @param {number} age @param {Record<string, unknown>} fields */
  const row = (id, age, fields) => {
    const day = addLocalDays(today, -age);
    return { id, user_id: id, measured_at: `${day}T07:00`, performed_at: `${day}T07:00`, report_date: day, start_date: day, end_date: day, ...fields };
  };
  /** @param {object} own @param {object} shared */
  const route = (own, shared) => (/** @type {string} */ path) => {
    const person = new URLSearchParams(path.split('?')[1] ?? '').get('user_id');
    const rows = person === '1' ? [own] : person === '2' ? [shared] : shares ? [own, shared] : [own];
    return { data: structuredClone(rows) };
  };
  return {
    '/family/members': { data: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Ben' }] },
    '/health/vitals': route(row(1, 40, { type: 'weight', value_num: 70, unit: 'kg' }), row(2, 2, { type: 'weight', value_num: 95, unit: 'kg' })),
    '/health/medications': route(row(1, 40, { name: 'Ownol', active: 1, end_date: null, schedules: [], logs: [] }), row(2, 2, { name: 'Foreignol', active: 1, end_date: null, schedules: [], logs: [] })),
    '/health/cycle/periods': route(row(1, 20, {}), row(2, 2, {})),
    '/health/cycle/logs': route(row(1, 20, { flow: 'medium' }), row(2, 2, { flow: 'medium' })),
    '/health/cycle/settings': { data: {} },
    '/health/labs': route(row(1, 40, { results: [] }), row(2, 2, { results: [] })),
    '/health/activities': route(row(1, 40, { type: 'running' }), row(2, 2, { type: 'cycling' })),
  };
}

const OWN_AREAS = ['vitals', 'cycle', 'meds', 'labs', 'activity'];
/** The list routes behind those five lines; the cycle settings are own by themselves. */
const OWN_LISTS = /^\/health\/(vitals|cycle\/periods|cycle\/logs|medications|labs|activities)(\?|$)/;
const KEINE_ZEILEN = Object.fromEntries(OWN_AREAS.map((area) => [area, '']));
/** @param {FakeEl} container */
const statusLines = (container) => Object.fromEntries(OWN_AREAS.map((area) => [area,
  /** @type {FakeEl} */ (container.querySelector(`[data-health-area-status="${area}"]`)).textContent]));

/** The five lines while the other member shares nothing: what they have to say. */
async function ownStatusLines() {
  healthState._activeArea = null;
  const lines = await withHealth({ route: '/health/nutrition', width: 1280, answers: twoMembers({ shares: false }) },
    ({ container }) => statusLines(container));
  assert.ok(Object.values(lines).every(Boolean), `every line says something: ${JSON.stringify(lines)}`);
  return lines;
}

test('#3501: the area list shows the own entry, not the newer one another member shares', async () => {
  const own = await ownStatusLines();
  // /health/nutrition: the list asks for all five itself. /health: three come from the overview.
  for (const route of ['/health/nutrition', '/health']) {
    healthState._activeArea = null;
    await withHealth({ route, width: 1280, answers: twoMembers() }, ({ container, asked }) => {
      assert.deepEqual(statusLines(container), own, route);
      // The text does not turn on every read (cycle logs), so the requests are held too.
      const lists = asked.filter((path) => OWN_LISTS.test(path));
      assert.equal(new Set(lists.map((path) => path.split('?')[0])).size, 6, `${route}: all six lists asked`);
      assert.deepEqual(lists.filter((path) => !/[?&]user_id=1(&|$)/.test(path)), [], `${route}: each with the own id`);
    });
  }
});

test('#3501: another person in the switcher empties the lines, back to myself they are my own again', async () => {
  const own = await ownStatusLines();
  const { writeHealthPerson, HEALTH_PERSON_EVENT } = await import('../public/utils/health-person.ts');
  healthState._activeArea = null;
  await withHealth({ route: '/health/nutrition', width: 1280, answers: twoMembers() }, async ({ container }) => {
    // In a browser window is globalThis; on this stage the event has to be handed to it.
    const choose = async (/** @type {number} */ person) => {
      writeHealthPerson(1, person);
      window.dispatchEvent(/** @type {any} */ ({ type: HEALTH_PERSON_EVENT }));
      await zug();
    };
    await choose(2);
    assert.deepEqual(statusLines(container), KEINE_ZEILEN);
    await choose(1);
    assert.deepEqual(statusLines(container), own);
  });
});

test('#3501: without the own id the five lines stay empty instead of asking for everyone', async () => {
  const user = /** @type {any} */ ({ display_name: 'Ada' });
  for (const route of ['/health/nutrition', '/health']) {
    healthState._activeArea = null;
    await withHealth({ route, width: 1280, user, answers: twoMembers() }, ({ container, asked }) => {
      assert.deepEqual(statusLines(container), KEINE_ZEILEN, route);
      if (route !== '/health') {
        assert.deepEqual(asked.filter((path) => OWN_LISTS.test(path)), [], 'no list request');
      }
    });
  }
});

test('Zyklus: jedes Zeichnen ordnet die Tages-Logs genau einmal ihren Zyklen zu, und das naechste neu (#2361)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-04-05T10:00:00Z') });
  const { renderCycleShell } = await import('../public/pages/health/views/cycle.ts');
  const perioden = ['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26'].map((start, i) => ({ id: i + 1, user_id: 1, start_date: start, end_date: addLocalDays(start, 4) }));
  // Gezaehlt wird, nicht gestoppt: jede Rechnung liest die Symptome dieses Logs
  // einmal, und der Aufrufstapel sagt, dass es die Zuordnung war.
  let rechnungen = 0;
  const logs = perioden.map((p, i) => ({
    id: 90 + i, user_id: 1, log_date: addLocalDays(p.start_date, 1),
    get symptoms() {
      if (i === 0 && String(new Error().stack).includes('cycleHistory')) rechnungen += 1;
      return [{ key: 'cramps', intensity: 2 }, { key: 'headache' }];
    },
  }));
  await withHealth({ route: '/health/cycle', width: 1280, answers: { '/health/cycle/periods': { data: perioden }, '/health/cycle/logs': { data: [] }, '/health/cycle/settings': { data: { enabled: 1 } } } }, async ({ container }) => {
    const zeichnen = async (/** @type {Record<string, unknown>} */ stand) => { health.setViewStateForTest('cycle', stand); rechnungen = 0; renderCycleShell(); await settle(); };
    await zeichnen({ logs });
    assert.ok(container.querySelector('[data-likelihood-symptom]'), 'Reichweite: die Auswahl unter dem Kalender steht');
    assert.ok(container.querySelector('.cycle-pattern'), 'Reichweite: die Trends zeigen ein Muster');
    assert.equal(rechnungen, 1, 'PMS-Fenster, Blase, Auswahl, Trends und Schmerzkachel lesen aus derselben Rechnung');
    await zeichnen({ likelihoodSymptom: 'cramps' });
    assert.ok(container.querySelector('.cycle-likelihood__sentence'), 'Reichweite: ein Symptom ist gewaehlt');
    assert.equal(rechnungen, 1, 'auch mit gewaehltem Symptom, und wieder frisch gerechnet');
    assert.ok(container.querySelector('[data-action="cycle-settings"]'), 'Reichweite: eigene Ansicht, PMS-Fenster und Blase rechnen mit');
    await zeichnen({ settings: { enabled: 1, pregnancy_mode: 1, pregnancy_due_date: '2026-10-01' } });
    assert.ok(container.querySelector('.cycle-preg__week'), 'Reichweite: die Schwangerschaft zeichnet ihren eigenen Zweig');
    assert.equal(rechnungen, 1, 'der Zweig der Schwangerschaft reicht dieselbe Rechnung weiter');
    await zeichnen({ settings: { enabled: 1 }, personId: 2 });
    assert.ok(container.querySelector('.cycle-pattern'), 'Reichweite: die fremde Ansicht zeigt Muster');
    assert.equal(rechnungen, 1, 'fremde Ansicht');
    await zeichnen({ logs: [], likelihoodSymptom: null, personId: 1 });
    assert.equal(container.querySelector('[data-likelihood-symptom]'), null, 'kein Rest vom vorigen Stand');
  });
});
