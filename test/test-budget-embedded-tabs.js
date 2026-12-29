/**
 * Tests: die zwei eingebetteten Reiter der Budget-Seite, Abos und Aufteilung, als Verhalten (Budget PR 3e-3, Phase 4).
 * Modul: public/pages/subscriptions/ und public/pages/split-expenses/ ueber test/budget-harness.js,
 *        die Regeln aus ihren Blaettern ueber test/css-cascade.js
 *
 * WARUM: Hier standen Text-Leser in test-budget-ui.js und test-budget-readonly-ui.js
 * (pageSource('subscriptions'), Ausschnitte aus drawMain, Regex auf das Blatt). Sie fragten, WIE
 * die Reiter geschrieben sind. Diese Faelle oeffnen den Reiter mit den Antworten des Servers,
 * tippen und lesen, was gezeichnet ist, was gefragt wurde und was die Kaskade ausrechnet.
 *
 * GRENZE: Layout gibt es nicht. Dass eine Zeile in 300px passt, misst die Sichtpruefung.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-budget-embedded-tabs.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBudget, deferred, settle, entryRow } from './budget-harness.js';
import { GRUPPE, FormularDaten, absenden, feld, mitAufteilung as imReiter, writes } from './budget-dialog-fixtures.js';
import { FakeElement } from './fake-dom.js';
import { stylesheet, token, at, DESKTOP, PHONE } from './css-cascade.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {Awaited<ReturnType<typeof import('./budget-harness.js').renderBudget>>} Page */
/** @typedef {import('./budget-harness.js').BudgetRenderOptions} Options */

const seiten = '../public/pages';
const q = (/** @type {{ querySelector: (sel: string) => any } | Page} */ root, /** @type {string} */ sel) => {
  const el = /** @type {any} */ ('container' in root ? root.container.querySelector(sel) : root.querySelector(sel));
  assert.ok(el, `${sel} fehlt`);
  return /** @type {any} */ (el);
};
const alle = (/** @type {Page} */ page, /** @type {string} */ sel) => [...page.container.querySelectorAll(sel)];
const text = (/** @type {any} */ el) => String(el.textContent).replace(/\s+/g, ' ').trim();
/** Steht `a` im Dokument vor `b`? */
const vor = (/** @type {Page} */ page, /** @type {string} */ a, /** @type {string} */ b) => {
  const folge = alle(page, '*');
  return folge.indexOf(q(page, a)) < folge.indexOf(q(page, b));
};
/**
 * Das Fenster mit einer Breite fuer JEDEN Container der beiden Reiter. Ohne `containers` gilt
 * keine einzige @container-Regel, und die Messung saehe ihren Bruch nicht.
 */
const inBreite = (/** @type {typeof DESKTOP} */ env, /** @type {number} */ breite) => ({ ...env, containers: Object.fromEntries(['budget-page', 'split-page', 'split-main', 'subscriptions-page', 'subscriptions-list'].map((c) => [c, breite])) });
const SPALTEN = inBreite(DESKTOP, 1100);
const SCHMAL = inBreite(PHONE, 390);
/** Die zwei Seiten der Grenze, an der die Aufteilung umbaut. */
const KNAPP_SCHMAL = inBreite(at(PHONE, { width: 639 }), 639);
const KNAPP_BREIT = inBreite(at(PHONE, { width: 640 }), 640);
const ereignis = (/** @type {string} */ type, /** @type {Record<string, unknown>} */ init = {}) => Object.assign(new (/** @type {any} */ (globalThis).Event)(type, { bubbles: true }), { preventDefault() {}, ...init });

// --------------------------------------------------------
// Abos
// --------------------------------------------------------

const abo = (/** @type {Record<string, unknown>} */ over = {}) => ({
  id: 4, name: 'Streaming', amount: 12, monthly_base: 12, currency: 'EUR', billing_cycle: 'monthly', cycle_interval: 1, next_payment_date: '2026-11-01',
  start_date: '2026-01-01', status: 'active', enabled: true, reminder_enabled: true, reminder_days: 3, category_id: 1, payment_method_id: 1, ...over,
});
const ABO_META = {
  categories: [{ id: 1, name: 'Musik', color: '#123456', usage_count: 1 }, { id: 2, name: 'Film', color: '#654321', usage_count: 0 }],
  payment_methods: [{ id: 1, name: 'Karte', usage_count: 1 }, { id: 2, name: 'Bank', usage_count: 0 }], billing_cycles: ['weekly', 'monthly', 'quarterly', 'yearly'], accounts: [],
};
const summe = (/** @type {Record<string, unknown>} */ over = {}) => ({
  active_count: 2, base_currency: 'EUR', monthly_total: 40, monthly_budget: 0, remaining_budget: null, by_category: [], by_payment_method: [], ...over,
});
const ZWEI = [abo(), abo({ id: 5, name: 'Zeitung', amount: 28, monthly_base: 28, next_payment_date: '2026-11-20' })];
/** Der Server: ohne Filter die Abos, mit `q` oder einem Filter nur, was passt. */
const aboServer = (/** @type {Record<string, unknown>[]} */ rows, /** @type {Record<string, unknown>} */ summary) => (/** @type {string} */ path) => {
  const p = new URL(path, 'http://x').searchParams;
  const hits = rows.filter((r) => String(r.name).toLowerCase().includes((p.get('q') ?? '').toLowerCase())
    && (!p.get('category_id') || String(r.category_id) === p.get('category_id')) && (!p.get('status') || r.status === p.get('status')));
  return { data: { subscriptions: structuredClone(hits), summary, rates: null } };
};

/**
 * Der Reiter Abos; Suche, Filter und Sortierung leben im Modul und werden danach zurueckgenommen.
 * @param {Options & { rows?: Record<string, unknown>[], summary?: Record<string, unknown> }} options
 * @param {(page: Page) => unknown} fn
 */
async function mitAbos({ rows = ZWEI, summary = summe(), answers = {}, ...options }, fn) {
  const { clearSubscriptionFilters } = await import(`${seiten}/subscriptions/filter-actions.ts`);
  const { state } = await import(`${seiten}/subscriptions/state.ts`);
  try {
    await withBudget({ tab: 'subscriptions', ...options, answers: { '/budget/subscriptions': aboServer(rows, summary), '/budget/subscriptions/meta': { data: ABO_META }, ...answers } }, fn);
  } finally {
    clearSubscriptionFilters();
    state.sort = 'due';
  }
}
const listenFrage = (/** @type {Page} */ page) => page.asked.filter((p) => p.startsWith('/budget/subscriptions?')).at(-1);
const namen = (/** @type {Page} */ page) => alle(page, '.subscription-card__name').map(text);

test('Abo-Filter: drei beschriftete Felder; trifft nichts, steht der Leerzustand der Suche mit Begriff und Filtern, und sein Knopf nimmt beides zurueck', async () => {
  await mitAbos({}, async (page) => {
    await page.tap('#subscriptions-filters');
    const panel = await page.dialog();
    for (const [id, label] of [['category', 'Category'], ['method', 'Method'], ['status', 'Status']]) {
      assert.equal(text(q(panel, `label[for="subscriptions-${id}-filter"]`)), `subscriptions.filterLabel${label}`);
      assert.ok(panel.querySelector(`select#subscriptions-${id}-filter`), `${id}: das Feld zum Label`);
    }
    assert.equal(text(q(page, '#subscriptions-tools-sort-label')), 'subscriptions.filterLabelSort', 'die Sortierung steht beschriftet im Menue');

    await page.tap('#subscriptions-tools-menu [data-sort="cost-desc"]'); // nicht der Vorgabewert: sonst fiele ein Zuruecksetzen der Sortierung nicht auf
    const { openFilterSheet } = await import(`${seiten}/subscriptions/dialogs/filter-sheet.ts`);
    openFilterSheet(); // verdrahtet das gezeichnete Blatt: im Browser steht es beim Oeffnen schon da
    const feld = q(panel, '#subscriptions-category-filter');
    feld.value = '2';
    feld.dispatchEvent(ereignis('change', { target: feld }));
    await page.quiet();
    assert.equal(listenFrage(page), '/budget/subscriptions?category_id=2');
    assert.deepEqual(namen(page), []);
    assert.equal(q(page, '#subscriptions-active-filters').hidden, false, 'der Filter steht als Chip ueber der Liste');

    const suche = q(page, '#subscriptions-search');
    suche.value = 'xyz';
    suche.dispatchEvent(ereignis('input', { target: suche }));
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    await page.quiet();
    assert.deepEqual([...q(page, '#subscriptions-list').querySelectorAll('.empty-state__term-text')].map(text), ['xyz', 'Film'], 'der Leerzustand nennt Begriff und Filter');
    assert.ok(!page.container.querySelector('#subscriptions-empty-add'), 'und bietet kein Anlegen an, als gaebe es keine Abos');

    await page.tap('#subscriptions-empty-reset');
    await page.quiet();
    assert.equal(listenFrage(page), '/budget/subscriptions?', 'gefragt wird ohne Begriff und Filter');
    assert.equal(suche.value, '', 'das Suchfeld ist leer');
    assert.equal(feld.value, '', 'das offene Blatt zeigt "Alle"');
    assert.deepEqual(namen(page), ['Zeitung', 'Streaming'], 'wieder alle, in der gewaehlten Sortierung');
  });
});

test('Ohne Abos und ohne Filter laedt der Leerzustand zum Anlegen ein, nicht zum Zuruecksetzen', async () => {
  await mitAbos({ rows: [] }, async (page) => {
    q(page, '#subscriptions-empty-add');
    assert.ok(!page.container.querySelector('#subscriptions-empty-reset'));
  });
});

test('Abo-Kennzahl: EINE statische Zeile mit Monatskosten, Budgetstand (nur mit Budget) und Jahr, keine Karten', async () => {
  /** @type {Array<[Record<string, unknown>, string[], boolean]>} */
  const faelle = [
    [{}, ['subscriptions.yearlyProjection'], false],
    [{ monthly_budget: 100, remaining_budget: 60 }, ['subscriptions.remainingBudget', 'subscriptions.yearlyProjection'], false],
    [{ monthly_budget: 30, remaining_budget: -10 }, ['subscriptions.overBudget', 'subscriptions.yearlyProjection'], true],
  ];
  for (const access of /** @type {const} */ (['write', 'read'])) for (const [over, flows, rot] of faelle) {
    await mitAbos({ access, summary: summe(over) }, async (page) => {
      const slot = q(page, '#subscriptions-summary');
      assert.equal(slot.querySelectorAll('.budget-glance').length, 1, 'eine Zeile');
      assert.equal(text(q(slot, '.budget-glance__label')), 'subscriptions.monthlyCost', 'die Monatskosten fuehren');
      assert.match(text(q(slot, '.budget-glance__value')), /40,00/);
      const werte = [...slot.querySelectorAll('.budget-glance__flow')];
      assert.deepEqual(werte.map((f) => text(f).split(' ')[0]), flows);
      assert.match(text(werte.at(-1)), /480,00/, 'das Jahr sind zwoelf Monate');
      assert.deepEqual(alle(page, '#subscriptions-summary [class*="--negative"]').map((el) => werte.indexOf(el)), rot ? [0] : [], 'EINMAL rot: nur die Ueberschreitung');
      for (const env of rot ? [PHONE, DESKTOP] : []) assert.equal(stylesheet('../public/styles/panel.css').value(q(werte[0], '.budget-glance__amount'), 'color', { env }), token('--color-danger'), 'im Ton der ueberzogenen Plan-Kategorie');
      assert.ok(!slot.querySelector('.metric-card, [role="progressbar"], button'), 'keine Karten, kein Balken, nichts aufzuklappen');
      const zeile = q(slot, '.budget-glance');
      for (const css of [stylesheet('../public/styles/panel.css'), stylesheet('../public/styles/budget.css')]) {
        for (const env of [PHONE, DESKTOP]) assert.notEqual(css.value(zeile, 'display', { env }), 'none', 'sichtbar in jeder Breite');
      }
    });
  }
});

test('Ueber dem Budget steht der Weg "Teuerste zuerst" vor den Zeilen der Liste; er sortiert und fuehrt zum Listenkopf', async () => {
  // Sortieren ist Lesen: der Weg steht bei jedem Recht.
  for (const access of /** @type {const} */ (['write', 'read'])) await mitAbos({ access, summary: summe({ monthly_budget: 30, remaining_budget: -10 }) }, async (page) => {
    const note = q(page, '#subscriptions-content .subscriptions-over-budget');
    assert.match(text(note), /^133\s?% ?subscriptions\.budgetUsed ?subscriptions\.overBudgetAction$/, 'die echte Auslastung');
    assert.ok(!page.container.querySelector('#subscriptions-summary .subscriptions-over-budget'), 'nicht in der Kennzahl-Zeile: die waechst sonst ueber ihr Skelett');
    assert.ok(vor(page, '.subscriptions-over-budget', '#subscriptions-list'), 'vor den Zeilen');
    assert.deepEqual(namen(page), ['Streaming', 'Zeitung'], 'vorher nach Faelligkeit');
    await page.tap('#subscriptions-over-budget-action');
    assert.deepEqual(namen(page), ['Zeitung', 'Streaming']);
    assert.ok(page.doc.activeElement === q(page, '#subscriptions-list-title'), 'der Fokus steht am Kopf der Liste');
  });
  await mitAbos({ summary: summe({ monthly_budget: 100, remaining_budget: 60 }) }, (page) => {
    assert.ok(!page.container.querySelector('.subscriptions-over-budget'), 'unter dem Budget keine Fussnote');
  });
});

test('Abos: Titel, Suche und Filter teilen den Listenkopf; die Suche hat keine eigene Breite', async () => {
  const css = stylesheet('../public/styles/subscriptions.css');
  await mitAbos({}, (page) => {
    const kopf = q(page, '.subscriptions-list-section > .section-toolbar');
    for (const sel of ['#subscriptions-list-title', '#subscriptions-search', '#subscriptions-filters', '.subscriptions-tools']) q(kopf, sel);
    assert.ok(vor(page, '#subscriptions-search', '#subscriptions-content'), 'ueber den Zeilen, die sie filtert');
    assert.equal(page.container.querySelectorAll('.section-toolbar').length, 1, 'keine zweite Werkzeugzeile');
    for (const env of [SCHMAL, KNAPP_SCHMAL, KNAPP_BREIT, SPALTEN]) {
      for (const prop of ['width', 'max-width', 'min-width', 'flex', 'flex-basis']) assert.equal(css.value(q(kopf, '.subscriptions-search'), prop, { env }), null, `${prop}: Modulbreite der Suche`);
    }
  });
});

test('Abo-Zeile: der Koerper oeffnet, Verlaengern ist die eine Handlung, Loeschen steht im Menue und im Bearbeiten-Blatt', async () => {
  await mitAbos({}, async (page) => {
    const zeile = q(page, '.subscription-card[data-id="4"]');
    const direkt = [...zeile.querySelectorAll('.row-actions > button[data-action]')].map((b) => b.getAttribute('data-action'));
    assert.deepEqual(direkt, ['renew'], 'sichtbar an der Zeile nur das Verlaengern, kein Papierkorb');
    assert.deepEqual([...page.menu('subscription-menu-4').querySelectorAll('[data-action]')].map((b) => b.getAttribute('data-action')), ['renew', 'delete']);
    await page.tap('.subscription-card[data-id="4"] .subscription-card__main');
    assert.equal(page.details.length, 1, 'der Zeilenkoerper oeffnet das Leseblatt');
    (await import(`${seiten}/subscriptions/dialogs/subscription.ts`)).openSubscriptionModal(abo());
    await page.dialog();
    await page.tap('#subscription-delete');
    assert.equal(page.undos.length + page.confirms.length, 1, 'Loeschen im Blatt fragt oder laesst sich zuruecknehmen');
  });
});

/** Wischt die Karte `id` um `dx`; sagt, ob die Zeile dem Finger folgte. */
async function wisch(/** @type {Page} */ page, /** @type {number} */ id, /** @type {number} */ dx) {
  const row = q(page, `.swipe-row[data-swipe-id="${id}"]`);
  const touch = (/** @type {string} */ type, /** @type {number} */ x) => row.dispatchEvent(ereignis(type, { target: row, touches: type === 'touchend' ? [] : [{ clientX: x, clientY: 0 }] }));
  touch('touchstart', 200); touch('touchmove', 200 + dx / 2); touch('touchmove', 200 + dx);
  const bewegt = row.classes.has('swipe-row--swiping');
  touch('touchend', 200 + dx);
  // Die Loeschseite laeuft erst aus (--duration-md, ohne Tokens 200ms) und ruft dann die Aktion.
  if (bewegt) await new Promise((resolve) => setTimeout(resolve, 260));
  await settle(20);
  return bewegt;
}

test('Abos mit `read`: Filter und Sortierung bleiben, Verwaltung faellt; ein alter Knopf und die Wischgeste bewirken nichts', async () => {
  for (const access of /** @type {const} */ (['write', 'read'])) {
    const schreibt = access === 'write';
    await mitAbos({ access }, async (page) => {
      for (const id of ['subscriptions-manage', 'subscriptions-settings']) assert.equal(Boolean(page.container.querySelector(`#${id}`)), schreibt, `${access}: #${id}`);
      await page.tap('#subscriptions-filters');
      assert.equal(page.opened.length, 1, `${access}: Filtern ist Lesen`);
      const gewaehlt = () => alle(page, '#subscriptions-tools-menu [role="menuitemradio"][aria-checked="true"]').map((el) => el.getAttribute('data-sort'));
      assert.deepEqual(gewaehlt(), ['due']);
      await page.tap('#subscriptions-tools-menu [data-sort="name"]');
      assert.deepEqual(gewaehlt(), ['name'], `${access}: das Menue meldet die neue Wahl`);
      await page.tap('#subscriptions-tools-menu [data-sort="cost-desc"]');
      assert.deepEqual(gewaehlt(), ['cost-desc']);
      assert.ok(alle(page, '#subscriptions-tools-menu [data-sort]').every((el) => el.getAttribute('role') === 'menuitemradio' && el.hasAttribute('aria-checked')), 'eine Einfachauswahl');
      assert.deepEqual(namen(page), ['Zeitung', 'Streaming'], `${access}: Sortieren ist Lesen`);

      const spur = () => page.asked.filter((p) => /^[A-Z]+ /.test(p)).length + page.confirms.length + page.undos.length + page.opened.length - 1;
      assert.equal(await wisch(page, 4, 120), schreibt, `${access}: die Zeile folgt dem Finger nur, wenn die Geste etwas tut`);
      assert.equal(spur() > 0, schreibt, `${access}: die Geste nach rechts`);
      const nachWisch = spur();
      await wisch(page, 5, -120);
      assert.equal(spur() > nachWisch, schreibt, `${access}: die Geste nach links`);

      // Ein Knopf aus einem aelteren Bild: jede Aktion ausser dem Ansehen bleibt bei `read` ohne Wirkung.
      for (const action of ['edit', 'renew', 'delete']) {
        const vorher = spur() + page.details.length;
        const main = alle(page, '.subscription-card__main')[0];
        if (!main) throw new Error(`${action}: keine Zeile mehr`);
        main.setAttribute('data-action', action);
        main.click();
        await page.quiet();
        assert.equal(spur() + page.details.length > vorher, schreibt, `${access}: ${action}`);
        alle(page, '.subscription-card__main').forEach((m) => m.setAttribute('data-action', 'view'));
      }
      if (!schreibt) {
        await page.tap('.subscription-card__main');
        assert.equal(page.details.length, 1, 'Ansehen geht bei `read`');
        assert.equal(page.details[0].actions.length, 0, 'das Blatt bietet kein Bearbeiten an');
      }
    });
  }
});

// --------------------------------------------------------
// Aufteilung
// --------------------------------------------------------

const gruppe = (/** @type {Record<string, unknown>} */ over = {}) => ({ id: 1, name: 'WG', type: 'household', description: '', member_count: 2, default_currency: 'EUR', ...over });
const ausgabe = (/** @type {Record<string, unknown>} */ over = {}) => ({
  id: 12, title: 'Pizza', amount: '20.00', currency: 'EUR', payer_id: 1, payer_name: 'Alex', split_method: 'equal', expense_date: '2026-10-02', budget_category: null, splits: [], can_edit: true, ...over,
});
const ZWEI_GRUPPEN = [gruppe(), gruppe({ id: 2, name: 'Urlaub', type: 'travel', member_count: 3 })];
/** Salden einer Gruppe: ich (id 1) und jemand anderes; `schuld` nennt die vereinfachten Schulden. */
const salden = (/** @type {number} */ netto, /** @type {Record<string, unknown>} */ over = {}) => ({ data: {
  balances: [{ user_id: 1, net: netto.toFixed(2), net_minor: netto * 100, currency: 'EUR' }, { user_id: 2, net: (-netto).toFixed(2), net_minor: -netto * 100, currency: 'EUR' }],
  simplified_debts: [], member_totals: [], budget_category_totals: [], ...over,
} });
const ZWEI_SCHULDEN = [
  { from_user_id: 1, to_user_id: 2, from_name: 'Ich', to_name: 'Alex', amount: '24.14', currency: 'EUR' },
  { from_user_id: 3, to_user_id: 2, from_name: 'Emma', to_name: 'Alex', amount: '5.00', currency: 'EUR' },
];
const EINE_EIGENE = ZWEI_SCHULDEN.slice(0, 1);
const BEIDE_WEGE = { data: { balances: [{ user_id: 1, net: '12.00', net_minor: 1200, currency: 'EUR' }, { user_id: 1, net: '-5.00', net_minor: -500, currency: 'USD' }], simplified_debts: [] } };

/**
 * Der Reiter Aufteilung; Gruppenwahl, Suche und Status leben im Modul und werden danach zurueckgenommen.
 * @param {Options & { groups?: Record<string, unknown>[], archiv?: Record<string, unknown>[], balances?: unknown, expenses?: Record<string, unknown>[], dashboard?: Record<string, unknown> }} options
 * @param {(page: Page) => unknown} fn
 */
async function mitAufteilung({ groups = ZWEI_GRUPPEN, archiv = [], balances = salden(-24.14, { simplified_debts: ZWEI_SCHULDEN }), expenses = [ausgabe()], dashboard = { total_owed: [], total_owing: [] }, answers = {}, ...options }, fn) {
  const { state, splitState } = await import(`${seiten}/split-expenses/state.ts`);
  const start = structuredClone(state);
  /** @type {Record<string, unknown>} */
  const jeGruppe = {};
  for (const { id } of [...groups, ...archiv]) {
    Object.assign(jeGruppe, {
      [`/split-expenses/groups/${id}/expenses`]: { data: expenses }, [`/split-expenses/groups/${id}/balances`]: balances,
      [`/split-expenses/groups/${id}/activity`]: { data: [] }, [`/split-expenses/groups/${id}/member-candidates`]: { data: [] }, [`/split-expenses/groups/${id}/recurring`]: { data: [] },
      [`/split-expenses/groups/${id}/members`]: { data: [{ user_id: 1, display_name: 'Ich', role: 'admin' }, { user_id: 2, display_name: 'Alex', role: 'member' }] },
    });
  }
  const liste = (/** @type {string} */ path) => {
    const p = new URL(path, 'http://x').searchParams;
    const rows = p.get('status') === 'archived' ? archiv : groups;
    return { data: structuredClone(rows.filter((g) => String(g.name).toLowerCase().includes((p.get('q') ?? '').toLowerCase()))) };
  };
  try {
    await withBudget({ tab: 'split-expenses', ...options, answers: { '/split-expenses/groups': liste, '/split-expenses/dashboard': { data: dashboard }, ...jeGruppe, ...answers } }, fn);
  } finally {
    for (const key of Object.keys(state)) delete state[key];
    Object.assign(state, start);
    splitState._groupPickerOpen = false;
    splitState._container = null;
  }
}
const split = () => stylesheet('../public/styles/split-expenses.css');
/** Geclippt, aber im Baum: kein Bild, doch vorgelesen. */
const geclippt = (/** @type {ReturnType<typeof stylesheet>} */ css, /** @type {any} */ el, /** @type {any} */ env) => css.value(el, 'clip-path', { env }) === 'inset(50%)' && css.value(el, 'display', { env }) !== 'none';

const VOLL = { groups: ZWEI_GRUPPEN, balances: salden(-24.14, { simplified_debts: ZWEI_SCHULDEN,
  member_totals: [{ user_id: 1, display_name: 'Ich', share: '10.00', paid: '0.00', currency: 'EUR' }], budget_category_totals: [{ budget_category: 'food', total: '20.00', currency: 'EUR' }] }) };
const ABSCHNITTE = ['splitExpenses.balances', 'splitExpenses.recentExpenses', 'splitExpenses.totalsByMember', 'splitExpenses.totalsByCategory', 'budget.recurringLabel', 'splitExpenses.activity'];
/** Die Ueberschriften der Seite als [Stufe, Text], ohne die Zahl hinter dem Titel. */
const gliederung = (/** @type {any} */ root) => [...root.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => [h.tag, text(h).replace(/ ?\d+$/, '')]);

test('Aufteilung: eingebettet eine sr-only-h2 und alles darunter eine Stufe tiefer, eigenstaendig h1 bis h3; jede Klasse sieht in beiden gleich aus', async () => {
  const blaetter = ['split-expenses.css', 'panel.css', 'layout.css', 'typography.css', 'budget.css'].map((f) => stylesheet(`../public/styles/${f}`));
  const aussehen = (/** @type {any} */ el) => blaetter.map((css) => ['font-size', 'font-weight', 'line-height', 'margin', 'margin-block-start', 'margin-block-end', 'color', 'flex', 'letter-spacing'].flatMap((prop) => [SPALTEN, SCHMAL].map((env) => css.value(el, prop, { env }))));
  await mitAufteilung(VOLL, async (page) => {
    const seite = q(page, '.split-page');
    assert.deepEqual(gliederung(seite), [['h2', 'splitExpenses.tabLabel'], ['h3', 'splitExpenses.groups'], ['h3', 'WG'], ...ABSCHNITTE.map((a) => ['h4', a])]);
    assert.ok(q(seite, 'h2').classes.has('sr-only'), 'der Reiter nennt seinen Namen schon, die h2 steht nur fuer die Gliederung');
    assert.doesNotMatch(text(seite), /splitExpenses\.(title|subtitle)\b/, 'kein zweiter Seitentitel, keine Beschreibung');
    assert.ok(!page.container.querySelector('#split-add-expense, #split-fab'), 'Anlegen steht im Budget-Kopf');
    const klassen = ['.split-panel-title', '.split-group-name', '.split-section-title'];
    const stile = (/** @type {any} */ root) => klassen.map((k) => [...root.querySelectorAll(k)].map(aussehen));
    const eingebettet = stile(seite);
    assert.deepEqual(eingebettet.map((e) => e.length), [1, 1, ABSCHNITTE.length], 'jeder Titel ist gemessen');

    const { render } = await import(`${seiten}/split-expenses/index.ts`);
    const panel = q(page, '#budget-split-expenses-panel');
    await render(panel, { user: { id: 1 }, embedded: false });
    const allein = q(page, '.split-page');
    assert.deepEqual(gliederung(allein), [['h1', 'splitExpenses.title'], ['h2', 'splitExpenses.groups'], ['h2', 'WG'], ...ABSCHNITTE.map((a) => ['h3', a])]);
    assert.deepEqual(stile(allein), eingebettet, 'die Stile haengen an der Klasse, nicht an der Stufe');
    q(allein, '#split-add-expense');
  });
  await mitAufteilung({ ...VOLL, access: 'read' }, async (page) => {
    const { render } = await import(`${seiten}/split-expenses/index.ts`);
    await render(q(page, '#budget-split-expenses-panel'), { user: { id: 1 }, embedded: false });
    assert.ok(!page.container.querySelector('#split-add-expense'), 'bei `read` faellt auch der eigene Knopf');
  });
});

test('Aufteilung: die Gruppenverwaltung steht im Menue - Loeschen zuletzt, hinter einem Trenner, im Gefahrenton - und jeder Eintrag tut seins', async () => {
  await mitAufteilung({}, async (page) => {
    const menue = q(page, '#split-group-tools-menu');
    const folge = [...menue.children].map((el) => (el.getAttribute('role') === 'separator' ? '---' : `${el.id} ${text(el)}${el.classes.has('popover-menu__item--danger') ? ' (Gefahr)' : ''}`));
    assert.deepEqual(folge, ['split-invite splitExpenses.addMember', 'split-edit-group splitExpenses.editGroup', 'split-archive-group splitExpenses.archiveGroup', '---', 'split-delete-group splitExpenses.deleteGroup (Gefahr)']);
    const kopf = q(page, '.split-header-actions');
    assert.equal([...kopf.children].filter((el) => el.tag === 'button').length, 1, 'im Kopf ein Ausloeser, keine Knopfreihe');
    await page.tap('#split-invite');
    await page.quiet();
    assert.equal(page.opened.at(-1)?.title, 'splitExpenses.addMember');
    await page.tap('#split-edit-group');
    assert.equal(page.opened.at(-1).title, 'splitExpenses.editGroup');
    await page.tap('#split-archive-group');
    await page.quiet();
    assert.deepEqual(page.confirms, ['splitExpenses.archiveGroupConfirm']);
    assert.ok(page.asked.includes('POST /split-expenses/groups/1/archive'));
    await page.tap('#split-delete-group');
    await page.quiet();
    assert.ok(page.asked.includes('DELETE /split-expenses/groups/1'));
  });
});

test('Aufteilung: "Ausgleichen" steht in der Salden-Zeile, auch wenn die eine eigene Schuld schon die Kennzahl ist; im Archiv und bei `read` faellt es', async () => {
  /** @type {Array<[string, Record<string, unknown>, boolean, boolean]>} Fall, Optionen, Titel "Salden", Knopf */
  const faelle = [
    ['zwei Schulden', {}, true, true],
    ['eine eigene Schuld', { balances: salden(-24.14, { simplified_debts: EINE_EIGENE }) }, false, true],
    ['nur lesen', { access: 'read' }, true, false],
    ['nur lesen, eine eigene Schuld', { access: 'read', balances: salden(-24.14, { simplified_debts: EINE_EIGENE }) }, false, false],
  ];
  for (const [fall, options, titel, knopf] of faelle) {
    await mitAufteilung(options, async (page) => {
      const abschnitt = page.container.querySelector('.split-section--balances');
      assert.equal(Boolean(abschnitt), titel || knopf, `${fall}: Abschnitt`);
      assert.equal(Boolean(abschnitt?.querySelector('.split-section-title')), titel, `${fall}: Titel`);
      assert.equal(Boolean(page.container.querySelector('#split-balances')), titel, `${fall}: die Schuld steht nicht zweimal`);
      assert.equal(Boolean(abschnitt?.querySelector('.split-section-head .split-section-actions #split-settle')), knopf, `${fall}: Ausgleichen`);
      assert.ok(!page.container.querySelector('.split-header-actions #split-settle'), `${fall}: nicht im Gruppenkopf`);
      if (!titel && abschnitt) assert.equal(abschnitt.getAttribute('aria-label'), 'splitExpenses.balances', `${fall}: ohne Titel traegt der Abschnitt den Namen`);
      if (knopf) {
        await page.tap('#split-settle');
        assert.equal(page.opened.at(-1).title, 'splitExpenses.registerPayment');
      }
    });
  }
  await mitAufteilung({ archiv: [gruppe({ id: 7, name: 'Alt' })] }, async (page) => {
    await page.tap('#split-status-filter [data-tab-id="archived"]');
    await page.quiet();
    assert.equal(text(q(page, '.split-group-name')), 'Alt');
    assert.ok(!page.container.querySelector('#split-settle, .split-section-actions, #split-group-tools-menu'), 'im Archiv kein Ausgleichen und keine Verwaltung');
    q(page, '#split-restore-group');
    assert.ok(!q(page, '.split-group-header').classes.has('split-group-header--tools-only'), 'der Kopf bleibt schmal sichtbar: er nennt das Archiv');
  });
});

test('Aufteilung: EIN Werkzeugmenue mit zwei Ausloesern, je Breite einer sichtbar; gemeldet wird "offen" am sichtbaren', async () => {
  const css = split();
  // onToggle fragt `instanceof HTMLElement`; die Harness setzt dort nur eine leere Klasse.
  await mitAufteilung({ globals: { HTMLElement: FakeElement } }, async (page) => {
    const ausloeser = alle(page, '[popovertarget="split-group-tools-menu"]');
    const [oben, unten] = ['.split-header-actions', '.split-section-actions'].map((ort) => q(page, `${ort} .split-group-tools`));
    assert.equal(ausloeser.length, 2);
    assert.equal(alle(page, '#split-group-tools-menu').length, 1, 'ein Menue');
    assert.deepEqual(ausloeser.map((a) => a.id), ['', ''], 'kein Ausloeser traegt eine id, es gibt ihn zweimal');
    const kopf = q(page, '.split-group-header');
    for (const env of [SPALTEN, KNAPP_BREIT]) {
      assert.equal(css.value(unten, 'display', { env }), 'none', 'breit steht er im Gruppenkopf');
      assert.notEqual(css.value(q(page, '.split-header-actions'), 'display', { env }), 'none');
      assert.equal(geclippt(css, kopf, env), false);
    }
    for (const env of [SCHMAL, KNAPP_SCHMAL]) {
      assert.equal(css.value(unten, 'display', { env }), 'inline-flex', 'schmal in der Salden-Zeile');
      assert.equal(css.value(q(page, '.split-header-actions'), 'display', { env }), 'none', 'der andere ist dann kein Tab-Stopp');
      assert.equal(geclippt(css, kopf, env), true, 'der Kopf tritt aus dem Bild und bleibt im Baum');
    }
    assert.equal(css.value(kopf, 'position', { env: SCHMAL }), 'absolute');

    const menue = q(page, '#split-group-tools-menu');
    for (const env of [SPALTEN, KNAPP_BREIT, SCHMAL, KNAPP_SCHMAL]) {
      for (let el = menue.parentNode; el?.classes; el = el.parentNode) {
        assert.notEqual(css.value(el, 'display', { env }), 'none', `ein verborgener Vorfahr naehme dem offenen Menue die Flaeche: .${[...el.classes].join('.')}`);
      }
    }
    for (const [sichtbar, verborgen] of [[unten, oben], [oben, unten]]) {
      verborgen.getClientRects = () => [];
      delete sichtbar.getClientRects;
      for (const zustand of ['open', 'closed']) {
        menue.dispatchEvent(ereignis('toggle', { target: menue, newState: zustand }));
        assert.equal(sichtbar.getAttribute('aria-expanded'), String(zustand === 'open'), `${zustand}: der sichtbare`);
        assert.equal(verborgen.getAttribute('aria-expanded'), 'false', `${zustand}: der verborgene`);
      }
    }
    // Die Breite wechselt bei offenem Menue: geschlossen meldet dann auch der nicht mehr sichtbare "zu".
    menue.dispatchEvent(ereignis('toggle', { target: menue, newState: 'open' }));
    assert.equal(oben.getAttribute('aria-expanded'), 'true');
    oben.getClientRects = () => [];
    delete unten.getClientRects;
    menue.dispatchEvent(ereignis('toggle', { target: menue, newState: 'closed' }));
    assert.deepEqual([oben, unten].map((a) => a.getAttribute('aria-expanded')), ['false', 'false'], 'nach dem Breitenwechsel');
  });
});

test('Aufteilung: im Werkzeugmenue geht ein Pfeil einen Eintrag weiter, eingebettet (die Budget-Wurzel verdrahtet) wie eigenstaendig', async () => {
  await mitAufteilung({ globals: { HTMLElement: FakeElement } }, async (page) => {
    const pfeil = (/** @type {any} */ wurzel, /** @type {string} */ fall) => {
      const menue = q(wurzel, '#split-group-tools-menu');
      const eintraege = [...menue.querySelectorAll('.popover-menu__item')];
      menue.dispatchEvent(ereignis('toggle', { target: menue, newState: 'open' }));
      assert.equal(eintraege.indexOf(page.doc.activeElement), 0, `${fall}: der Fokus geht ins Menue`);
      eintraege[0].dispatchEvent(ereignis('keydown', { target: eintraege[0], key: 'ArrowDown', preventDefault() {} }));
      assert.equal(eintraege.indexOf(page.doc.activeElement), 1, `${fall}: ein Eintrag weiter`);
    };
    pfeil(page.container, 'eingebettet');
    const { render } = await import(`${seiten}/split-expenses/index.ts`);
    const allein = /** @type {any} */ (page.doc.createElement('div'));
    page.doc.body.append(allein);
    await render(allein, { user: { id: 1 }, embedded: false });
    pfeil(allein, 'eigenstaendig');
  });
});

test('Aufteilung: der Zusatz "vereinfacht" bekommt die ganze Zeile unter Titel und Knopf', async () => {
  const css = split();
  await mitAufteilung({}, (page) => {
    const huelle = q(page, '.split-section--balances .split-section-head__lead');
    const zusatz = q(huelle, 'span');
    assert.equal(text(zusatz), 'splitExpenses.simplified');
    assert.equal(css.value(huelle, 'display', { env: SPALTEN }), 'contents', 'Titel, Zusatz und Knopf liegen im selben Umbruch');
    assert.equal(css.value(q(huelle, '.split-section-title'), 'flex-grow', { env: SPALTEN }), '1');
    assert.equal(css.value(q(huelle, '.split-section-title'), 'flex-basis', { env: SPALTEN }), '0', 'der Titel teilt die Zeile mit dem Knopf');
    assert.equal(css.value(zusatz, 'flex-basis', { env: SPALTEN }), '100%', 'kein Umbruch mitten im Ausdruck');
    assert.equal(css.value(zusatz, 'flex-shrink', { env: SPALTEN }), '0');
    assert.equal(css.value(zusatz, 'order', { env: SPALTEN }), '1', 'unter Titel UND Knopf');
    assert.equal(css.value(q(page, '.split-section-actions'), 'order', { env: SPALTEN }), null);
  });
});

test('Aufteilung: Gruppenwahl zuerst, dann Kurzzeile, Kennzahlen und Gruppe in einer Spalte; die Summe aller Gruppen steht ueber der Liste', async () => {
  await mitAufteilung({ dashboard: { total_owed: [], total_owing: [{ amount: '196.14', currency: 'EUR' }] }, archiv: [gruppe({ id: 7, name: 'Alt' })] }, async (page) => {
    assert.deepEqual([...q(page, '.split-layout').children].map((el) => el.className), ['split-groups-panel', 'split-main-column']);
    assert.deepEqual([...q(page, '.split-main-column').children].map((el) => el.id), ['split-glance', 'split-summary', 'split-main']);
    assert.equal(split().value(q(page, '#split-glance'), 'display', { env: SPALTEN }), 'contents', 'der Traeger der Kurzzeile setzt breit keinen Abstand vor die Karten');
    assert.deepEqual([...q(page, '#split-groups-body').children].map((el) => el.id || [...el.classes][0]),
      ['split-panel-head', 'split-status-filter', 'split-groups-total', 'split-groups'], 'Kopf mit Suche, Status, Summe, Liste stehen im aufklappbaren Teil');
    assert.ok(q(page, '.split-panel-head').classes.has('section-toolbar'));
    q(page, '.split-panel-head #split-group-search');
    q(page, '.split-panel-head .split-section-tools');
    assert.match(text(q(page, '#split-glance')), /24,14/, 'die Kurzzeile nennt den Saldo der Gruppe');
    assert.doesNotMatch(text(q(page, '.split-main-column')), /196,14/, 'nicht die Summe aller Gruppen');
    const summeAller = q(page, '#split-groups-total');
    assert.equal(summeAller.hidden, false);
    assert.match(text(summeAller), /^splitExpenses\.allGroups ?splitExpenses\.youOwe ?196,14/);
    await page.tap('#split-status-filter [data-tab-id="archived"]');
    await page.quiet();
    assert.equal(summeAller.hidden, true, 'im Archiv zaehlen die Summen des Servers nicht mit');
  });
});

test('Der eigene Saldo der Gruppe: je Waehrung, ohne Vorzeichen, null zaehlt nicht, ohne Nutzer ausgeglichen', async () => {
  const { ownGroupBalance } = await import(`${seiten}/split-expenses/views/summary.ts`);
  const rows = /** @type {any} */ ([
    { currency: 'EUR', user_id: 1, net_minor: 2414, net: '24.14' }, { currency: 'EUR', user_id: 2, net_minor: -2414, net: '-24.14' },
    { currency: 'USD', user_id: 2, net_minor: 500, net: '5.00' }, { currency: 'CHF', user_id: 2, net_minor: 0, net: '0.00' },
  ]);
  assert.deepEqual(ownGroupBalance(rows, 2), { owed: [{ amount: '5.00', currency: 'USD' }], owing: [{ amount: '24.14', currency: 'EUR' }] });
  assert.deepEqual(ownGroupBalance(rows, 1), { owed: [{ amount: '24.14', currency: 'EUR' }], owing: [] });
  assert.deepEqual(ownGroupBalance(rows, 9), { owed: [], owing: [] });
  assert.deepEqual(ownGroupBalance(rows, null), { owed: [], owing: [] });
});

test('Aufteilung: der Ton haengt am Betrag - nur ein Guthaben ist gruen, Schuld und null stehen in Textfarbe, rot ist nichts', async () => {
  // Je Fall die Karten als [Label, Betrag, gruen?]; die erste fuehrt auch die Kurzzeile, die zweite ist ihr Nebenwert.
  /** @type {Array<[string, unknown, Array<[string, string, boolean]>]>} */
  const faelle = [
    ['Schuld', salden(-24.14, { simplified_debts: ZWEI_SCHULDEN }), [['splitExpenses.youOwe', '24,14 €', false]]],
    ['Guthaben', salden(24.14), [['splitExpenses.youAreOwed', '24,14 €', true]]],
    ['null', salden(0), [['splitExpenses.balanced', '0,00 €', false]]],
    ['eine eigene Schuld', salden(-24.14, { simplified_debts: EINE_EIGENE }), [['splitExpenses.debtYouOwe', '24,14 €', false]]],
    ['beide Richtungen', BEIDE_WEGE, [['splitExpenses.youAreOwed', '12,00 €', true], ['splitExpenses.youOwe', '5,00 $', false]]],
  ];
  const css = stylesheet('../public/styles/panel.css');
  const ton = (/** @type {any} */ el) => [...el.classes].filter((/** @type {string} */ c) => /--(positive|negative)$/.test(c)).map((/** @type {string} */ c) => c.split('--')[1]);
  const textfarbe = token('--color-text-primary');
  for (const [fall, balances, erwartet] of faelle) {
    await mitAufteilung({ balances }, (page) => {
      const karten = alle(page, '#split-summary .metric-card');
      assert.equal(karten.length, erwartet.length, `${fall}: je Richtung EINE Aussage`);
      for (const [i, [label, betrag, gruen]] of erwartet.entries()) {
        const wert = q(karten[i], '.metric-card__value');
        assert.ok(text(q(karten[i], '.metric-card__label')).startsWith(label), `${fall}: Karte ${label}`);
        assert.equal(text(wert), betrag, `${fall}: Betrag der Karte`);
        assert.deepEqual(ton(karten[i]), gruen ? ['positive'] : [], `${fall}: Karte`);
        for (const env of [DESKTOP, PHONE]) assert.equal((css.value(wert, 'color', { env }) ?? textfarbe) === textfarbe, !gruen, `${fall}: nur ein Guthaben hebt sich ab`);
      }
      const [[label, betrag, gruen], nebenwert] = erwartet;
      const glance = q(page, '#split-glance');
      assert.ok(text(q(glance, '.budget-glance__label')).startsWith(label), `${fall}: Karte und Kurzzeile sagen dasselbe`);
      assert.equal(text(q(glance, '.budget-glance__value')), betrag, `${fall}: Betrag der Kurzzeile`);
      assert.deepEqual(ton(q(glance, '.budget-glance__value')), gruen ? ['positive'] : [], `${fall}: Kurzzeile`);
      const neben = [...glance.querySelectorAll('.budget-glance__flow')];
      assert.equal(neben.length, nebenwert ? 1 : 0, `${fall}: Nebenwert`);
      if (nebenwert) {
        assert.ok(text(neben[0]).startsWith(nebenwert[0]) && text(neben[0]).endsWith(nebenwert[1]), text(neben[0]));
        assert.deepEqual(ton(neben[0]), [], `${fall}: eine Schuld ist kein Alarm`);
      }
      assert.equal(Boolean(glance.querySelector('button')), Boolean(nebenwert), `${fall}: aufzuklappen gibt es nur zwei Karten`);
    });
  }
});

test('Aufteilung: steht man in beide Richtungen, klappt die Kurzzeile unter 640px die zwei Karten auf; breit stehen sie immer', async () => {
  await mitAufteilung({ balances: BEIDE_WEGE }, async (page) => {
    const knopf = q(page, '#split-glance-more');
    const bereich = q(page, '#split-summary');
    assert.equal(bereich.querySelectorAll('.metric-card').length, 2);
    assert.equal(knopf.getAttribute('aria-controls'), bereich.id);
    assert.equal(knopf.getAttribute('aria-expanded'), 'false');
    const anzeige = (/** @type {any} */ env) => stylesheet('../public/styles/panel.css').value(bereich, 'display', { env });
    for (const env of [PHONE, KNAPP_SCHMAL]) assert.equal(anzeige(env), 'none');
    for (const env of [KNAPP_BREIT, DESKTOP]) assert.notEqual(anzeige(env), 'none');
    await page.tap('#split-glance-more');
    assert.equal(knopf.getAttribute('aria-expanded'), 'true');
    assert.notEqual(anzeige(PHONE), 'none');
    assert.ok(vor(page, '#split-glance-more', '#split-summary'), 'der Knopf steht vor dem, was er aufklappt');
    (await import(`${seiten}/split-expenses/views/summary.ts`)).renderSummary();
    assert.equal(q(page, '#split-glance-more').getAttribute('aria-expanded'), 'true', 'nach dem Neuzeichnen noch offen');
    assert.notEqual(anzeige(PHONE), 'none');
  });
});

test('Aufteilung: schmal ist die Gruppenwahl eine Zeile, die die Liste aufklappt; ohne Gruppe steht sie offen', async () => {
  const anzeige = (/** @type {Page} */ page, /** @type {string} */ sel, /** @type {any} */ env) => split().value(q(page, sel), 'display', { env });
  await mitAufteilung({}, async (page) => {
    const knopf = q(page, '#split-group-switch');
    const steht = (/** @type {boolean} */ offen, /** @type {string} */ wann) => {
      assert.equal(knopf.getAttribute('aria-expanded'), String(offen), wann);
      for (const env of [SCHMAL, KNAPP_SCHMAL]) assert.equal(anzeige(page, '#split-groups-body', env) !== 'none', offen, wann);
      for (const env of [KNAPP_BREIT, SPALTEN]) assert.notEqual(anzeige(page, '#split-groups-body', env), 'none', `${wann}: breit steht die Liste immer`);
    };
    assert.equal(knopf.getAttribute('aria-controls'), 'split-groups-body');
    for (const env of [KNAPP_BREIT, SPALTEN]) assert.equal(anzeige(page, '#split-group-switch', env), 'none', 'breit gibt es die Zeile nicht');
    for (const env of [SCHMAL, KNAPP_SCHMAL]) assert.equal(anzeige(page, '#split-group-switch', env), 'flex');
    assert.match(text(knopf), /WG/, 'sie nennt die Gruppe');
    steht(false, 'mit Gruppe');
    await page.tap('#split-group-switch');
    steht(true, 'nach dem Tipp');
    await page.tap('#split-groups [data-group-id="2"]');
    await page.quiet();
    steht(false, 'nach der Wahl');
    assert.match(text(knopf), /Urlaub/);
  });
  await mitAufteilung({ groups: [] }, (page) => {
    assert.equal(q(page, '#split-group-switch').getAttribute('aria-expanded'), 'true', 'ohne Gruppe laegen Leerzustand und "+" hinter einem namenlosen Knopf');
    assert.notEqual(anzeige(page, '#split-groups-body', SCHMAL), 'none');
  });
  // Bei `read` steht der Gruppenkopf schmal im Bild, sein Name nicht: ihn nennt schon die Zeile darueber.
  await mitAufteilung({ access: 'read' }, (page) => {
    const css = split();
    assert.equal(geclippt(css, q(page, '.split-group-name'), SCHMAL), true);
    assert.equal(geclippt(css, q(page, '.split-group-name'), SPALTEN), false);
  });
});

test('Aufteilung: Hover ist nicht Auswahl - die gewaehlte Gruppe behaelt ihren Ton, die anderen zeigen die neutrale Flaeche, und nur am Zeiger', async () => {
  const css = split();
  await mitAufteilung({}, (page) => {
    const [gewaehlt, andere] = alle(page, '#split-groups .split-group');
    const ton = (/** @type {any} */ el, /** @type {any} */ env, hover = false) => css.value(el, 'background-color', { env, ...(hover ? { state: new Map([[el, new Set(['hover'])]]) } : {}) });
    assert.equal(ton(gewaehlt, DESKTOP, true), ton(gewaehlt, DESKTOP), 'gewaehlt bleibt gewaehlt');
    assert.equal(ton(andere, DESKTOP, true), token('--color-surface-hover'));
    assert.notEqual(ton(andere, DESKTOP), token('--color-surface-hover'));
    assert.equal(ton(andere, PHONE, true), ton(andere, PHONE), 'am Finger klebt kein Hover');
  });
});

test('Aufteilung: jede Ausgabe oeffnet das Leseblatt; Bearbeiten bietet es nur mit Schreibrecht und ausserhalb des Archivs', async () => {
  const oeffne = async (/** @type {Page} */ page, /** @type {boolean} */ bearbeitbar, /** @type {string} */ fall, alsAnsicht = !bearbeitbar) => {
    assert.equal(q(page, '#split-expense-list .split-expense').hasAttribute('data-expense-view'), alsAnsicht, `${fall}: die Zeile ist zum Ansehen gezeichnet`);
    await page.tap('#split-expense-list .split-expense');
    assert.equal(page.details.length, 1, `${fall}: das Leseblatt`);
    assert.equal(page.details[0].actions?.length > 0, bearbeitbar, `${fall}: Bearbeiten`);
    assert.equal(page.opened.length, 0, `${fall}: kein Formular`);
  };
  await mitAufteilung({}, (page) => oeffne(page, true, 'Schreibrecht'));
  await mitAufteilung({ access: 'read' }, (page) => oeffne(page, false, 'nur lesen'));
  await mitAufteilung({ archiv: [gruppe({ id: 7, name: 'Alt' })] }, async (page) => {
    await page.tap('#split-status-filter [data-tab-id="archived"]');
    await page.quiet();
    await oeffne(page, false, 'Archiv');
  });
  // Eine Zeile aus der Zeit mit Schreibrecht: nach dem Entzug bietet auch sie kein Bearbeiten an.
  await mitAufteilung({}, async (page) => {
    const { setPermissions } = await import('../public/permissions.ts');
    setPermissions({ admin: false, modules: { budget: 'read' }, widgets: {}, capabilities: {} });
    await oeffne(page, false, 'Recht entzogen', false);
  });
});

test('Aufteilung: eine Gruppe anlegen kann nur, wer schreibt und kein Gast ist; eine Ausgabe nicht im Archiv', async () => {
  const { canAddSplitExpense } = await import(`${seiten}/split-expenses/shell.ts`);
  const gast = { id: 1, role: 'member', access_scope: 'split_guest' };
  /** @type {Array<[string, Options, boolean, boolean]>} */
  const faelle = [['Schreibrecht', {}, true, true], ['nur lesen', { access: 'read' }, false, false], ['Gast', { user: gast }, false, true]];
  for (const [fall, options, anlegen, ausgabeGeht] of faelle) {
    await mitAufteilung({ ...options, archiv: [] }, async (page) => {
      assert.equal(Boolean(page.container.querySelector('#split-section-tools')), anlegen, fall);
      assert.equal(canAddSplitExpense(), ausgabeGeht, `${fall}: Ausgabe`);
      assert.equal(alle(page, '.split-group-tools, #split-group-tools-menu').length, anlegen ? 3 : 0, `${fall}: Gruppenmenue und seine zwei Ausloeser`);
      if (anlegen) {
        page.menu('split-section-tools').querySelector('[data-action="add-group"]')?.click();
        await settle(20);
        assert.equal(page.opened.at(-1)?.title, 'splitExpenses.addGroup');
      }
      await page.tap('#split-status-filter [data-tab-id="archived"]');
      await page.quiet();
      assert.equal(canAddSplitExpense(), false, `${fall}: im Archiv keine neue Ausgabe`);
    });
  }
});

// --------------------------------------------------------
// Beide: der Kennzahl-Slot ab dem ersten Bild
// --------------------------------------------------------

/** Die Bauteile eines Slots: je Element mit Klasse die Klassen, jedes gezaehlt, ohne das Skelett-Zeug, den Ton und den Betrag im Nebenwert (er steht im selben Text). */
const bauteile = (/** @type {any} */ slot) => [...slot.querySelectorAll('[class]')]
  .map((el) => [...el.classes].filter((/** @type {string} */ c) => !/^(skeleton|skeleton-text|icon-sm|budget-glance__amount)$/.test(c) && !/--(neutral|positive|negative)$/.test(c)).join(' ')).filter(Boolean).sort();

test('Abos und Aufteilung: solange geladen wird, steht im Kennzahl-Slot dieselbe Zeile als Skelett, stumm und unlesbar', async () => {
  const css = stylesheet('../public/styles/layout.css');
  const warten = deferred();
  const abos = { data: { subscriptions: ZWEI, summary: summe({ monthly_budget: 100, remaining_budget: 60 }), rates: null } };
  await mitAbos({ waitForRender: false, answers: { '/budget/subscriptions': () => warten.promise } }, async (page) => {
    await settle(20);
    const slot = q(page, '#subscriptions-summary');
    const skelett = q(slot, '.budget-glance');
    assert.equal(skelett.getAttribute('aria-hidden'), 'true');
    const vorher = bauteile(slot);
    const platzhalter = q(slot, '.skeleton-text');
    assert.equal(css.value(platzhalter, 'color', { env: DESKTOP }), 'transparent', 'der Platzhaltertext ist nicht lesbar');
    assert.equal(css.value(platzhalter, 'display', { env: DESKTOP }), null, 'und bleibt inline, sonst aendert er die Zeilenbox');
    warten.resolve(abos);
    await page.quiet();
    assert.match(text(slot), /subscriptions\.monthlyCost/);
    assert.deepEqual(vorher, bauteile(slot), 'Abos: die Bauteile der echten Zeile');
  });

  const gruppen = deferred();
  await mitAufteilung({ waitForRender: false, balances: BEIDE_WEGE, answers: { '/split-expenses/groups': () => gruppen.promise } }, async (page) => {
    await settle(20);
    const [kurz, karten] = [q(page, '#split-glance'), q(page, '#split-summary')];
    assert.equal(q(kurz, '.budget-glance').getAttribute('aria-hidden'), 'true');
    assert.equal(karten.querySelectorAll('.metric-card[aria-hidden="true"]').length, 1, 'EINE Karte: eine Saldo-Aussage');
    const [kurzVorher, kartenVorher] = [bauteile(kurz), bauteile(karten)];
    gruppen.resolve({ data: ZWEI_GRUPPEN });
    await page.quiet();
    assert.match(text(kurz), /splitExpenses\.youAreOwed/);
    assert.deepEqual(kurzVorher, bauteile(kurz), 'Aufteilung: die Bauteile der Kurzzeile');
    // Wer in beide Richtungen steht, bekommt zwei Karten: jede mit den Bauteilen der einen im Skelett.
    assert.deepEqual([...kartenVorher, ...kartenVorher].sort(), bauteile(karten), 'Aufteilung: die Bauteile der Karte');
  });
});

// --------------------------------------------------------
// Was die Blaetter der zwei Reiter ausrechnen (R8): Bahn, Flaechen, Umbrueche
// --------------------------------------------------------

const AUSWERTUNG = { by_category: [{ id: 1, name: 'Versorgungsdienste', color: '#123456', amount: 40 }], by_payment_method: [{ id: 1, name: 'Karte', amount: 40 }] };
const abosCss = () => stylesheet('../public/styles/budget.css', ['list-row.css', 'layout.css', 'panel.css', 'typography.css', 'budget.css'].map((f) => `@import url('/styles/${f}');`).join('\n'));

test('Eingebettet bringen Abos und Aufteilung kein eigenes Seiten-Chrome mit: Flaeche und Rand gehoeren dem Panel', async () => {
  const css = abosCss();
  const pruefe = (/** @type {Page} */ page, /** @type {string} */ sel) => {
    for (const env of [SPALTEN, SCHMAL]) {
      assert.equal(css.value(q(page, sel), 'background', { env }), 'none', `${sel}: ein eigener Verlauf liefe als Bahn durch die Seite`);
      assert.equal(css.value(q(page, sel), 'padding-block', { env }), '0', sel);
    }
  };
  await mitAbos({}, (page) => pruefe(page, '.subscriptions-page'));
  await mitAufteilung(VOLL, (page) => pruefe(page, '.split-page'));
});

// Die fuenf eigenen Reiter misst test:budget-cascade; hier dieselben Zusagen an den zwei eingebetteten.
test('Abos und Aufteilung stehen wie die eigenen Reiter: ein Scrollport, ein Polster, nicht zentriert, opak, kein Kontrast aus der Datenfarbe', async () => {
  const css = abosCss();
  const glas = ['--glass-bg-card', '--glass-bg-elevated', '--glass-shadow-sm', '--glass-shadow-md', '--glass-shadow-lg'].map((n) => String(token(n)));
  assert.ok(glas.every((g) => g !== 'null' && !g.startsWith('var(')), 'Vorbedingung: die Glas-Tokens gibt es');
  const pruefe = (/** @type {Page} */ page, /** @type {string} */ sel) => {
    const panel = q(page, '.budget-tab-panel');
    page.container.insertAdjacentHTML('beforeend', '<div class="budget-tab-panel"></div>');
    const muster = /** @type {any} */ ([...page.container.querySelectorAll('.budget-tab-panel')].at(-1));
    const el = alle(page, '#budget-body *').filter((e) => !e.closest('[popover]'));
    assert.ok(el.length > 20, `${sel}: der Reiter ist gezeichnet`);
    assert.equal(alle(page, '#budget-body .page-scrollport').length, 1, `${sel}: niemand sonst nennt sich Scrollport`);
    for (const env of [SPALTEN, SCHMAL]) {
      const v = (/** @type {any} */ e, /** @type {string} */ prop) => css.value(e, prop, { env });
      // Die Kaskade zerlegt `overflow` nicht: die Aufteilung setzt die Kurzform, die Abos erben die Langform.
      assert.equal(v(panel, 'overflow') ?? v(panel, 'overflow-y'), 'auto', `${sel}: ein clippendes Panel macht den Inhalt unerreichbar`);
      assert.ok(v(panel, 'padding-block-start') && v(panel, 'padding-block-start') !== '0');
      assert.equal(v(panel, 'padding-block-start'), v(muster, 'padding-block-start'), `${sel}: ein Polster fuer alle`);
      assert.equal(v(panel, 'max-width'), null, `${sel}: ein gekappter Scrollport liesse das Mausrad rechts davon ins Leere greifen`);
      for (const kind of [panel, ...panel.children]) for (const prop of ['margin-inline', 'margin-inline-start', 'margin-left', 'margin']) assert.doesNotMatch(String(v(kind, prop)), /\bauto\b/, `${kind.className} ist zentriert`);
      assert.deepEqual(el.filter((e) => ['background', 'background-color', 'background-image', 'box-shadow'].some((prop) => glas.some((g) => String(v(e, prop)).includes(g)))).map((e) => e.className), [], `${sel}: Glas gehoert den Overlays`);
    }
    let daten = 0;
    for (const traeger of alle(page, '#budget-body [style]')) {
      const eigene = [...String(traeger.getAttribute('style')).matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].filter(([, , wert]) => /#|rgb|var\(--chart/.test(wert)).map(([, prop]) => prop);
      for (const e of [traeger, ...traeger.querySelectorAll('*')]) for (const prop of eigene) {
        const farbe = String(css.value(e, prop, { env: SPALTEN }));
        daten += 1;
        const [schrift, ...flaeche] = ['color', 'background', 'background-color'].map((p) => String(css.value(e, p, { env: SPALTEN })).includes(farbe));
        assert.ok(!(schrift && flaeche.includes(true)), `${e.className} zieht ${prop} fuer Schrift und Flaeche`);
      }
    }
    assert.ok(daten > 0, `${sel}: keine Datenfarbe gesehen, der Fall misst nichts`);
  };
  await mitAbos({ summary: summe(AUSWERTUNG) }, (page) => pruefe(page, 'Abos'));
  await mitAufteilung({ ...VOLL, expenses: [ausgabe({ budget_category: 'food' })] }, (page) => pruefe(page, 'Aufteilung'));
});

test('R21 S7 / R24 E2: die Abos stehen in der Bahn - Kurzzeile und Liste links auf dem Lesemass, die Auswertung rechts; schmal eine Spalte', async () => {
  const css = abosCss();
  await mitAbos({}, (page) => {
    const v = (/** @type {string} */ sel, /** @type {string} */ prop, /** @type {any} */ env) => css.value(q(page, sel), prop, { env });
    const breit = inBreite(DESKTOP, 960);
    assert.equal(v('.subscriptions-page', 'display', breit), 'grid');
    assert.notEqual(v('.subscriptions-page', 'display', inBreite(DESKTOP, 959)), 'grid');
    const spalten = String(v('.subscriptions-page', 'grid-template-columns', breit));
    assert.ok(spalten.startsWith(`minmax(0, ${token('--layout-reading')})`), spalten);
    assert.ok(spalten.includes(String(v('.budget-page', '--budget-rail-max', breit))), spalten);
    const platz = (/** @type {string} */ sel) => [v(sel, 'grid-column', breit), v(sel, 'grid-row', breit)];
    assert.deepEqual([platz('.subscriptions-summary'), platz('.subscriptions-list-section')], [['1', '1'], ['1', '2']]);
    assert.equal(v('#subscriptions-analytics', 'grid-column', breit), '2');
  });
});

test('Abo-Zeile: Datum und Rueckstand brechen als zwei Einheiten um, nichts laeuft unter den Betrag', async () => {
  const css = abosCss();
  await mitAbos({ rows: [abo({ description: 'Familientarif', next_payment_date: '2026-10-01' })] }, (page) => {
    const v = (/** @type {any} */ el, /** @type {string} */ prop, /** @type {any} */ env) => css.value(el, prop, { env });
    const due = q(page, '.subscription-card__due--overdue');
    assert.deepEqual([...due.children].filter((/** @type {any} */ el) => el.tag === 'span').length, 2, 'das Datum und der Rueckstand, je eine Einheit');
    assert.match(text(due.children.at(-1)), /overdueDays/);
    assert.equal([...due.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim()).length, 0, 'kein loser Text dazwischen');
    for (const env of [SPALTEN, SCHMAL]) {
      for (const sel of ['.subscription-card__meta', '.subscription-card__due']) assert.equal(v(q(page, sel), 'flex-wrap', env), 'wrap', sel);
      for (const el of alle(page, '.subscription-card__meta, .subscription-card__meta *')) {
        if (el.closest('.subscription-card__meta-desc')) continue; // Freitext: eine Zeile mit Ellipse, unten
        assert.ok(!['nowrap', 'pre'].includes(String(v(el, 'white-space', env))), `${el.className}: ein unzerbrechliches Stueck laeuft unter den Betrag`);
        assert.ok(v(el, 'text-overflow', env) !== 'ellipsis' && v(el, 'overflow', env) !== 'hidden', `${el.className}: der Rueckstand ist eine Warnung und wird nicht abgeschnitten`);
      }
      assert.equal(v(q(page, '.subscription-card__body'), 'min-width', env), '0');
      assert.equal(v(q(page, '.subscription-card__main'), 'grid-template-columns', env), 'auto minmax(0, 1fr) auto', 'Marke fest, Text schrumpft, Betrag als eigene Spalte');
      assert.equal(v(q(page, '.subscription-card__cost'), 'white-space', env), 'nowrap', 'der Betrag schrumpft nicht');
    }
  });
});

test('R19: die Abo-Beschreibung steht genau einmal: breit in der Titelzeile, schmal als erste Zeile der Metaangaben', async () => {
  const css = abosCss();
  await mitAbos({ rows: [abo({ description: 'Familientarif' }), abo({ id: 6, name: 'Radio', description: '', category_name: 'Musik' })] }, (page) => {
    const [titel, meta] = [q(page, '.subscription-card[data-id="4"] .subscription-card__title-row > .subscription-card__desc'), q(page, '.subscription-card[data-id="4"] .subscription-card__meta > .subscription-card__meta-desc')];
    assert.equal(text(titel), 'Familientarif');
    assert.equal(text(meta), text(titel), 'beide Stellen zeigen denselben Text');
    const sichtbar = (/** @type {any} */ env) => [titel, meta].map((el) => css.value(el, 'display', { env }) !== 'none');
    assert.deepEqual(sichtbar(inBreite(DESKTOP, 560)), [true, false]);
    assert.deepEqual(sichtbar(inBreite(PHONE, 559)), [false, true]);
    assert.equal(css.value(meta, 'flex', { env: SCHMAL }), '1 0 100%', 'eine eigene Zeile');
    assert.equal(text(q(page, '.subscription-card[data-id="6"] .subscription-card__meta-desc')), 'Musik', 'ohne Beschreibung steht die Kategorie da');
  });
});

test('Abo-Auswertung: der Kategoriename nimmt seine Laenge, der Balken den Rest', async () => {
  const css = abosCss();
  await mitAbos({ summary: summe(AUSWERTUNG) }, (page) => {
    const reihen = q(page, '.subscriptions-chart-rows');
    for (const env of [SPALTEN, SCHMAL]) assert.equal(css.value(reihen, 'grid-template-columns', { env }), 'minmax(0, max-content) minmax(2.5rem, 1fr) auto auto');
  });
});

test('R22 D9: Abo und Gruppe beginnen mit derselben Lead-Kachel wie ein Konto; die Ausgabe traegt den Punkt ihrer Kategorie', async () => {
  const css = abosCss();
  const pruefe = (/** @type {Page} */ page, /** @type {string} */ sel) => {
    const kachel = q(page, sel);
    assert.ok(kachel.classList.contains('budget-tile'), sel);
    const ton = css.value(kachel, '--tile-color', { env: SPALTEN });
    page.container.insertAdjacentHTML('beforeend', `<span class="budget-tile" style="${kachel.getAttribute('style') ?? ''}${ton ? `; --tile-color: ${ton}` : ''}"></span>`);
    const muster = [...page.container.querySelectorAll('.budget-tile')].at(-1);
    for (const env of [SPALTEN, SCHMAL]) for (const prop of ['inline-size', 'block-size', 'width', 'height', 'border-radius', 'color', 'background', 'background-color', 'background-image', 'border', 'border-color', 'box-shadow']) assert.equal(css.value(kachel, prop, { env }), css.value(/** @type {any} */ (muster), prop, { env }), `${sel}: ${prop} gehoert der Lead-Kachel`);
    assert.equal(css.value(kachel, 'color', { env: SPALTEN }), token('--color-text-primary'), `${sel}: der Kontrast haengt nicht an der Datenlage`);
  };
  await mitAbos({}, (page) => pruefe(page, '.subscription-card__brand'));
  await mitAufteilung({ ...VOLL, expenses: [ausgabe({ budget_category: 'food' })] }, (page) => {
    pruefe(page, '.split-group__avatar');
    assert.ok(!page.container.querySelector('.split-expense .budget-tile, .split-expense__icon'), 'keine Kachel an der Ausgabe');
    assert.ok(page.container.querySelector('.split-expense .budget-category-dot, .split-expense [class*="dot"]'), 'sondern der Punkt ihrer Budget-Kategorie wie im Journal');
  });
});

test('Betraege der Abos und der Aufteilung stehen semibold und in gleich breiten Ziffern', async () => {
  const css = abosCss();
  const pruefe = (/** @type {Page} */ page, /** @type {string[]} */ mindestens, /** @type {string[]} */ bekannt = []) => {
    const ohne = new Set();
    const gesehen = new Set();
    for (const el of alle(page, '*')) {
      const eigen = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('');
      if (!/\d[\s\u00a0]?€|€[\s\u00a0]?\d/.test(eigen) || el.closest('svg, .sr-only')) continue;
      let wert = null;
      for (let n = /** @type {FakeEl | null} */ (el); n && n.tag !== '#root' && !wert; n = n.parentElement) wert = css.value(n, 'font-variant-numeric', { env: SPALTEN });
      const klasse = String(el.closest('[class]')?.className).split(' ')[0];
      gesehen.add(klasse);
      if (wert !== 'tabular-nums') ohne.add(klasse);
    }
    for (const klasse of mindestens) assert.ok(gesehen.has(klasse), `${klasse} nicht gesehen (${[...gesehen].join(', ')})`);
    assert.deepEqual([...ohne], bekannt, 'Betraege ohne tabular-nums');
  };
  await mitAbos({ summary: summe(AUSWERTUNG) }, (page) => pruefe(page, ['subscription-card__cost', 'subscriptions-chart-row']));
  await mitAufteilung(VOLL, (page) => {
    // Bekannte Luecke: der eigene Anteil im Satz unter dem Namen. Schliesst sie sich, wird der Eintrag rot.
    pruefe(page, ['split-expense__amount'], ['split-expense__body']);
    assert.equal(css.value(q(page, '.split-expense__amount'), 'font-weight', { env: SPALTEN }), token('--font-weight-semibold'));
  });
});

test('R22 D9: der Abo-Dialog ist flach gruppiert: vier betitelte Abschnitte ohne Zeichen und Flaeche, eine Haarlinie dazwischen', async () => {
  const css = abosCss();
  await mitAbos({}, async (page) => {
    (await import(`${seiten}/subscriptions/dialogs/subscription.ts`)).openSubscriptionModal(abo());
    const panel = await page.dialog();
    const abschnitte = /** @type {any[]} */ ([...panel.querySelectorAll('.subscription-form__section')]);
    const titel = /** @type {any[]} */ ([...panel.querySelectorAll('h3.subscription-form__title')]);
    assert.equal(titel.length, 4);
    for (const h of titel) assert.ok(!h.querySelector('i, svg'), `${text(h)}: kein Zeichen am Abschnittstitel`);
    assert.ok(abschnitte.length >= 2);
    for (const el of abschnitte) for (const prop of ['background', 'background-color']) assert.ok([null, 'none', 'transparent'].includes(css.value(el, prop, { env: SPALTEN })), 'kein Well');
    assert.equal(css.value(abschnitte[1], 'border-block-start', { env: SPALTEN }), `${token('--space-px')} solid ${token('--color-border-subtle')}`);
    assert.equal(css.value(abschnitte[0], 'border-block-start', { env: SPALTEN }), null);
  });
});

test('Split-Ausgaben: eine Einnahme aus einer Zahlung steht danach im Budget-Reiter, eine entfernte nicht mehr (#3997)', async () => {
  const einnahme = entryRow({ id: 77, title: 'Bob zahlt zurueck', amount: 20, category: 'Geschenke & Transfers', date: '2026-10-06', account_id: 1 });
  const zahlung = { id: 6, payer_id: 2, payer_name: 'Bob', payee_id: 1, payee_name: 'Admin', amount: '20.00', currency: 'EUR', reversed_at: null, can_reverse: true };
  for (const [weg, sofort] of /** @type {Array<[string, boolean]>} */ ([['anlegen', false], ['anlegen', true], ['entfernen', false]])) {
    let gebucht = weg === 'entfernen';
    let salden = 0;
    const summe = () => ({ income: gebucht ? 20 : 0, expenses: 0, balance: gebucht ? 20 : 0, byCategory: [] });
    const verlauf = () => [{ id: 1, type: 'payment_registered', entity_type: 'settlement', entity_id: 6, actor_name: 'Admin', created_at: '2026-10-06T08:00:00Z', payload: {},
      settlement: { ...zahlung, ...(gebucht ? { budget_income: { id: 77, title: einnahme.title, amount: 20, currency: 'EUR', date: einnahme.date, edited: false, can_remove: true } } : { can_add_income: true }) } }];
    await withBudget({
      tab: 'split-expenses',
      globals: { FormData: FormularDaten },
      answers: {
        ...GRUPPE,
        '/budget': () => ({ data: gebucht ? [einnahme] : [] }),
        '/budget/summary': (/** @type {string} */ path) => ({ data: { month: new URL(path, 'http://x').searchParams.get('month'), ...summe() } }),
        '/budget/accounts': () => { salden += 1; return { data: { accounts: [], net_worth: gebucht ? 20 : 0 } }; },
        '/split-expenses/groups/1/activity': () => ({ data: verlauf(), pagination: { limit: 12, has_more: false, next_cursor: null } }),
        '/split-expenses/groups/1/settlement-income-defaults': { data: { owner_id: 1, owner_name: 'Admin', account_id: null, account_source: 'none', category: 'Geschenke & Transfers', date: '2026-10-06', currency: 'EUR', accounts: [], categories: [{ key: 'Geschenke & Transfers', name: 'Geschenke' }] } },
      },
      write: (_method, path) => {
        gebucht = path.endsWith('/budget-income');
        return { data: gebucht ? {} : { budget_income_removed: true } };
      },
    }, async (page) => {
      await page.quiet();
      const vorher = salden;
      const offen = page.container.querySelector('#budget-split-expenses-panel');
      let fertig = Promise.resolve();
      if (weg === 'anlegen') {
        await (await import(`${seiten}/split-expenses/dialogs/settlement-income.ts`)).openSettlementIncomeModal(/** @type {any} */ (zahlung), { groupId: 1 });
      } else {
        fertig = (await import(`${seiten}/split-expenses/group-actions.ts`)).reverseSettlement(6);
        await settle(20);
      }
      const panel = await page.dialog();
      const form = /** @type {FakeEl} */ (panel.querySelector('form'));
      if (weg === 'entfernen') /** @type {any} */ (form.querySelector('[name="remove_budget_income"]')).checked = true;
      form.dispatchEvent(ereignis('submit', { target: form }));
      if (sofort) {
        // Schon im Budget-Reiter, bevor die neuen Zahlen da sind: er zieht nach.
        await page.door.changeTab('budget');
        await page.quiet();
      } else {
        await fertig;
        await page.quiet();
        assert.ok(offen && page.container.querySelector('#budget-split-expenses-panel') === offen, `${weg}: der offene Reiter bleibt stehen`);
        await page.door.changeTab('budget');
        await settle(20);
      }
      assert.ok(salden > vorher, `${weg}: die Kontosalden kommen neu`);
      assert.equal(page.container.textContent.includes('Bob zahlt zurueck'), weg === 'anlegen', `${weg}: die Liste im Budget-Reiter`);
      assert.equal(page.state.summary.income, weg === 'anlegen' ? 20 : 0, `${weg}: die Summen`);
    });
  }
});

test('Split-Ausgaben: ueberholt ein neuer Seitenaufbau das Nachladen, steht nie der alte Monat unter dem neuen (#3997)', async () => {
  const je = (/** @type {string} */ month) => ({ data: [entryRow({ id: 5, title: `Miete ${month}`, date: `${month}-05` })] });
  /** @type {Map<string, ReturnType<typeof deferred>> | null} */
  let halt = null;
  await withBudget({
    tab: 'budget',
    answers: {
      ...GRUPPE,
      '/budget': (/** @type {string} */ path) => {
        const month = String(new URL(path, 'http://x').searchParams.get('month'));
        if (!halt) return je(month);
        halt.set(month, deferred());
        return halt.get(month)?.promise;
      },
    },
  }, async (page) => {
    const jetzt = page.state.month;
    await page.tap('#budget-prev');
    await page.quiet();
    const alt = page.state.month;
    assert.notEqual(alt, jetzt);
    await page.door.changeTab('split-expenses');
    await page.quiet();
    await page.door.changeTab('budget');
    await page.quiet();
    halt = new Map();
    const { splitState } = await import(`${seiten}/split-expenses/state.ts`);
    splitState._onBudgetEntriesChange();
    await settle(20);
    const neu = page.reenter();
    await settle(20);
    assert.deepEqual([...halt.keys()], [alt, jetzt], 'beide Ladungen sind offen');
    halt.get(alt)?.resolve(je(alt));
    await settle(40);
    assert.ok(!text(q(page, '#budget-body')).includes(`Miete ${alt}`), 'die ueberholte Ladung zeichnet nicht');
    halt.get(jetzt)?.resolve(je(jetzt));
    await neu;
    assert.ok(text(q(page, '#budget-body')).includes(`Miete ${jetzt}`));
  });
});

/** Ein Esc am Element; sagt, ob es verbraucht ist (dann schliesst das Modal darunter nicht, test:modal-dialog). @param {any} el */
const esc = (el) => {
  let used = false;
  el.dispatchEvent(ereignis('keydown', { key: 'Escape', preventDefault() { used = true; } }));
  return used;
};

test('Abo-Dialog: Esc schliesst nur die offene Auswahlliste, eine geschlossene laesst es dem Dialog', async () => {
  await mitAbos({}, async (page) => {
    (await import(`${seiten}/subscriptions/dialogs/subscription.ts`)).openSubscriptionModal(abo());
    const panel = await page.dialog();
    const boxen = /** @type {any[]} */ ([...panel.querySelectorAll('.subscriptions-combobox')]);
    assert.ok(boxen.length >= 2, `Reichweite: ${boxen.length} Auswahllisten`);
    for (const box of boxen) {
      const liste = q(box, '.subscriptions-combobox__options');
      const suche = q(box, 'input:not([type="hidden"])');
      suche.dispatchEvent(ereignis('keydown', { key: 'ArrowDown' }));
      assert.equal(liste.hidden, false, 'Vorbedingung: offen');
      assert.equal(esc(suche), true);
      assert.equal(liste.hidden, true);
      assert.equal(esc(suche), false, 'zu: das Esc gehoert dem Dialog');
      suche.dispatchEvent(ereignis('keydown', { key: 'ArrowDown' }));
      assert.equal(esc(q(liste, 'button, [role="option"]')), true, 'auch von einer Zeile aus');
      assert.equal(liste.hidden, true);
    }
  });
});

test('Abo-Dialog: der Logo-Picker verbraucht sein Esc, sperrt das Formular und gibt den Fokus seinem Oeffner zurueck', async () => {
  await mitAbos({}, async (page) => {
    (await import(`${seiten}/subscriptions/dialogs/subscription.ts`)).openSubscriptionModal(abo());
    const panel = await page.dialog();
    const { openLogoPickerModal } = await import(`${seiten}/subscriptions/dialogs/logo-picker.ts`);
    const opener = q(panel, '#subscription-find-logo');
    /** @type {[string, (picker: any) => void][]} */
    const wege = [['Esc', (p) => { assert.equal(esc(q(p, '#subscription-logo-search-input')), true, 'sonst schliesst das Formular mit'); }], ['X', (p) => q(p, '#subscription-logo-picker-close').click()]];
    for (const [weg, zu] of wege) {
      opener.focus();
      openLogoPickerModal(panel, 'netflix', () => {});
      const picker = q(panel, '.subscriptions-logo-picker-modal');
      assert.equal(picker.getAttribute('aria-modal'), 'true');
      assert.ok([...panel.children].some((el) => el !== picker && /** @type {any} */ (el).inert), 'das Formular dahinter ist gesperrt');
      q(picker, '#subscription-logo-search-input').focus();
      zu(picker);
      assert.equal(panel.querySelector('.subscriptions-logo-picker-modal'), null, weg);
      assert.ok(![...panel.children].some((el) => /** @type {any} */ (el).inert), `${weg}: wieder frei`);
      assert.ok(page.doc.activeElement === opener, `${weg}: der Fokus steht auf dem Oeffner, nicht auf <body>`);
    }
  });
});

test('#4097: a payment and an expense that fail say what the app says for any failure, and nothing on an expired session', async () => {
  /** @type {Array<[number, string[]]>} */
  const answers = [[401, []], [500, ['common.errorServer']], [502, ['common.errorServer']], [403, ['common.errorNoPermission']]];
  for (const [name, form, open] of /** @type {const} */ ([
    ['Zahlung', '#split-settlement-form', async () => (await import('../public/pages/split-expenses/dialogs/settlement.ts')).openSettlementModal()],
    ['Ausgabe', '#split-expense-form', async () => (await import('../public/pages/split-expenses/dialogs/expense.ts')).openExpenseModal(null)],
  ])) {
    for (const [status, want] of answers) {
      await withBudget({ ...imReiter(), globals: { FormData: FormularDaten, navigator: { onLine: true, language: 'de' } }, write: () => { throw Object.assign(new Error('x'), { status, data: { error: 'Server sentence.' } }); } }, async (page) => {
        await open();
        await settle(20);
        const panel = await page.dialog();
        feld(panel, '[name="amount"]', '5');
        if (name === 'Zahlung') { feld(panel, '[name="payer_id"]', '1'); feld(panel, '[name="payee_id"]', '2'); } else feld(panel, '[name="title"]', 'Pizza');
        await absenden(form)(page, panel);
        await settle(40);
        assert.equal(writes(page).length, 1, `${name}: precondition, it was sent (${JSON.stringify(page.fieldErrors)})`);
        assert.deepEqual([page.fieldErrors, page.toasts.map((x) => String(x[0]))], [[], want], `${name} ${status}`);
        assert.equal(/** @type {any} */ (panel.querySelector(`${form} [type="submit"]`) ?? panel.querySelector('[type="submit"]')).disabled, false, `${name} ${status}: it can be sent again`);
      });
    }
  }
});
