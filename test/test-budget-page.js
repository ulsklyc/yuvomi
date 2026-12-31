/**
 * Tests: die Budget-Seite als Verhalten (Budget PR 3, Phase 4).
 * Modul: public/pages/budget/ (die echte render() ueber test/budget-harness.js)
 *
 * WARUM: Hier standen Text-Leser auf den Budget-Quelltext (pageSource('budget')
 * in test-budget-ui.js). Sie fragten, WIE eine Stelle geschrieben ist - die
 * Tabelle TAB_CAPS, die Reihenfolge zweier Aufrufe in render(), ein Selektor
 * in einem wireTablist-Aufruf; diese Faelle fragen die gezeichnete Seite, was
 * ein Reiterwechsel, ein Tipp oder eine Taste tut.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-budget-page.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBudget, META, renderBudget, entryRow, accountRow, deferred, settle, pristineBudgetMod, typeSearch, barsOf, arrowRight, summaryOf } from './budget-harness.js';
import { budgetPeriodDays } from '../public/shared/budget-period.ts';
import { stylesheet, token, elementOf, px, PHONE, DESKTOP, at, hasState } from './css-cascade.js';
import { PlainEvent } from './overview-harness/stage.js';
import { event, set, writes, mitAufteilung, gruppeTat } from './budget-dialog-fixtures.js';
import { readFileSync } from './read-source.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {Awaited<ReturnType<typeof import('./budget-harness.js').renderBudget>>} Page */

const DE = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
/** @param {string} key */
const deText = (key) => key.split('.').reduce((/** @type {any} */ v, part) => v?.[part], DE);

const MIETE = entryRow({ id: 1, title: 'Miete', amount: -950, category: 'housing', date: '2026-10-05' });
const GEHALT = entryRow({ id: 2, title: 'Gehalt', amount: 2400, category: 'Erwerbseinkommen', date: '2026-10-01' });
const TANKEN = entryRow({ id: 3, title: 'Tanken', amount: -60, category: 'transport', date: '2026-10-08', responsible_users: [{ id: 3, display_name: 'Clara' }] });

const TABS = ['budget', 'accounts', 'plan', 'subscriptions', 'loans', 'reports', 'split-expenses'];

/** @param {FakeEl} c @param {string} sel */
const hiddenOf = (c, sel) => /** @type {FakeEl} */ (c.querySelector(sel)).hidden;

/**
 * Was der Kopf je Reiter zeigt (Critique 2026-07-30 P1, Kanon D3, A8 P2-1, R24
 * G4-Budget-P2-5, #1775). `month`: der Zeitraum bestimmt den Inhalt, dann steht
 * der Stepper; sonst ein ruhiger Kontexttext - ausser auf der Aufteilung, deren
 * Kennzahlen der gewaehlten Gruppe gehoeren. `add`: die Neu-Aktion des FAB,
 * mit Nomen; die Berichte haben keine. `range`: nur die Berichte waehlen die
 * Aufloesung.
 */
const HEAD = {
  budget: { month: true, add: 'budget.newEntryFabLabel', noun: 'newLabel.budget' },
  accounts: { month: false, note: 'budget.periodNoteAccounts', add: 'budget.addAccount', noun: 'newLabel.budgetAccount' },
  plan: { month: true, add: 'budget.planAddBudget', noun: 'newLabel.budgetPlan' },
  subscriptions: { month: false, note: 'budget.periodNoteSubscriptions', add: 'subscriptions.add', noun: 'newLabel.subscriptions' },
  loans: { month: false, note: 'budget.periodNoteLoans', add: 'budget.newLoan', noun: 'newLabel.budgetLoan' },
  reports: { month: true, range: true, add: null },
  'split-expenses': { month: false, add: 'splitExpenses.addExpense', noun: 'newLabel.splitExpenses' },
};

test('Kopf je Reiter: Stepper als Block oder Kontexttext, die Bereichswahl nur auf den Berichten, der FAB mit Aktion und Nomen', async () => {
  await withBudget({ entries: [MIETE] }, async (page) => {
    const c = page.container;
    const fab = /** @type {FakeEl} */ (page.doc.querySelector('#fab-new-budget'));
    for (const id of TABS) {
      await page.tap(`#budget-tab-${id}`);
      await page.quiet();
      const want = /** @type {Record<string, any>} */ (HEAD)[id];
      assert.equal(page.state.activeTab, id);
      assert.equal(globalThis.location.search, `?tab=${id}`, `${id}: die Adresse nennt den Reiter`);
      // Der Monat ist EIN Block: Pfeile, Wert und "Aktuell" gehen zusammen (frueher
      // blieben Label und "Aktuell" ohne Pfeile stehen).
      for (const sel of ['#budget-prev', '#budget-label', '#budget-next', '#budget-today']) {
        assert.equal(hiddenOf(c, sel), !want.month, `${id}: ${sel} ${want.month ? 'steht' : 'faellt'} mit dem Block`);
      }
      const note = /** @type {FakeEl} */ (c.querySelector('#budget-period-note'));
      assert.equal(note.hidden, !want.note, `${id}: der Kopf-Slot ${want.note ? 'traegt den Kontexttext' : 'zeigt keine Notiz'}`);
      if (want.note) assert.equal(note.textContent, want.note);
      assert.equal(hiddenOf(c, '#budget-range-slot'), !want.range, `${id}: die Bereichswahl ${want.range ? 'steht' : 'fehlt'}`);
      assert.equal(fab.hidden, !want.add, `${id}: der FAB ${want.add ? 'steht' : 'fehlt'}`);
      if (want.add) {
        assert.equal(fab.getAttribute('aria-label'), want.add, `${id}: der FAB sagt seine Aktion`);
        assert.equal(fab.getAttribute('data-dock-label'), want.noun, `${id}: angedockt traegt er ein Nomen, kein nacktes "+"`);
        const noun = deText(want.noun);
        assert.equal(typeof noun, 'string', `${want.noun} fehlt in de.json`);
        assert.ok(noun.split(/\s+/).length <= 2, `${id}: "${noun}" ist ein Satz, kein Nomen`);
      }
    }
    // Kein Reiter ohne Eintrag: jeder Reiter der Leiste ist oben durchgegangen.
    assert.deepEqual([...c.querySelectorAll('.budget-tabs [data-tab-id]')].map((b) => b.getAttribute('data-tab-id')), TABS);
    // Es gibt keinen eigenen Kopfknopf neben dem FAB (Kanon D3).
    assert.ok(!c.querySelector('#budget-add'), 'kein eigener Kopfknopf');
  });
});

test('Die Aufteilung traegt keine Kopfnotiz, und der tote Satz steht in keiner Sprache mehr (#1775)', async () => {
  await withBudget({ tab: 'split-expenses' }, async (page) => {
    assert.equal(hiddenOf(page.container, '#budget-period-note'), true);
  });
  const { readdirSync } = await import('node:fs');
  for (const file of readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'))) {
    const data = JSON.parse(readFileSync(new URL(`../public/locales/${file}`, import.meta.url), 'utf8'));
    assert.equal(data.budget?.periodNoteSplit, undefined, `${file} traegt den toten Schluessel noch`);
  }
});

test('"Aktuell" steht vor dem ersten Laden schon verborgen da, nicht erst danach (Befund 5)', async () => {
  const gate = deferred();
  const page = await renderBudget({ waitForRender: false, answers: { '/budget/loans': () => gate.promise.then(() => ({ data: { loans: [], summary: { active_count: 0, remaining_amount: 0, remaining_installments: 0 } } })) } });
  try {
    await settle(20);
    assert.ok(page.asked.includes('/budget/loans'), 'Vorbedingung: der Monat laedt noch');
    const today = /** @type {any} */ (page.container.querySelector('#budget-today'));
    assert.ok(today, 'der Kopf steht vor dem ersten Laden');
    assert.equal(today.classList.contains('is-current'), true, 'im laufenden Monat ist "Aktuell" vor dem Laden verborgen');
    assert.equal(today.inert, true);
    gate.resolve();
    await page.rendered;
    await page.quiet();
  } finally {
    page.restore();
  }
});

test('EINE Zeitachse: der Monat wird zum Anker der Berichte und umgekehrt, das Panel hat keinen eigenen Stepper', async () => {
  await withBudget({ entries: [MIETE] }, async (page) => {
    const c = page.container;
    await page.tap('#budget-prev');
    await page.tap('#budget-prev');
    await page.quiet();
    assert.equal(page.state.month, '2026-08');
    await page.tap('#budget-tab-reports');
    await page.quiet();
    assert.ok(page.asked.some((p) => /^\/budget\/stats\?range=month&anchor=2026-08-01/.test(p)), `die Berichte stehen auf August: ${page.asked.filter((p) => p.startsWith('/budget/stats'))}`);
    // Das Panel baut keinen zweiten Zeitraumwaehler und kein Segment Woche/Monat/Jahr.
    const body = /** @type {FakeEl} */ (c.querySelector('#budget-body'));
    assert.ok(!body.querySelector('[data-step]'), 'kein zweiter Stepper im Panel');
    assert.ok(!body.querySelector('.budget-stats__period'));
    assert.ok(!body.querySelector('.budget-stats__ranges, [role="tablist"]'), 'kein Segment im Panel');
    // Zurueck im Panel blaettern - und der Rueckweg nimmt den Anker mit.
    await page.tap('#budget-prev');
    await page.quiet();
    await page.tap('#budget-tab-budget');
    await page.quiet();
    assert.equal(page.state.month, '2026-07');
    assert.ok(page.asked.includes('/budget?month=2026-07'), 'der Rueckweg laedt den Monat des Ankers');
  });
});

test('Die Bereichswahl ist ein Menue mit Haken am Zeitraum; ein Haken laedt den Bereich (R24 G4-Budget-P2-5)', async () => {
  await withBudget({ tab: 'reports' }, async (page) => {
    const c = page.container;
    const nav = /** @type {FakeEl} */ (c.querySelector('.budget-nav__month'));
    const order = [...nav.querySelectorAll('[id]')].map((el) => el.id);
    assert.ok(order.indexOf('budget-range-trigger') > order.indexOf('budget-label'), 'die Wahl steht hinter dem Wert des Steppers');
    const trigger = /** @type {FakeEl} */ (c.querySelector('#budget-range-trigger'));
    assert.equal(trigger.getAttribute('popovertarget'), 'budget-range-menu');
    assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
    const items = [...c.querySelectorAll('#budget-range-menu [role="menuitemradio"]')];
    assert.deepEqual(items.map((i) => i.getAttribute('data-stats-range')), ['week', 'month', 'year']);
    assert.deepEqual(items.map((i) => i.getAttribute('aria-checked')), ['false', 'true', 'false'], 'der Bereich des Moduls ist angehakt');
    await page.tap('#budget-range-menu [data-stats-range="year"]');
    await page.quiet();
    assert.equal(page.state.range, 'year');
    assert.ok(page.asked.some((p) => p.startsWith('/budget/stats?range=year&')), 'der Haken laedt das Jahr');
    assert.deepEqual(items.map((i) => i.getAttribute('aria-checked')), ['false', 'false', 'true']);
    assert.equal(c.querySelector('#budget-range-value')?.textContent, 'budget.statsRangeYear');
  });
});

test('Jede Leiste des Moduls benennt ihre Wahl und laesst sich mit den Pfeiltasten bedienen (geteilte Verhaltensschicht)', async () => {
  // Abgeleitet aus dem, was gezeichnet ist: eine neue Leiste ist automatisch erfasst.
  // Darlehensstatus und Gruppenstatus standen einmal als role="group" ohne Pfeiltasten da.
  const loans = { data: { loans: [{ id: 4, title: 'Auto', direction: 'borrowed', status: 'active', principal: 12000, remaining_amount: 8000, interest_rate: 0, start_date: '2025-01-01', installment_amount: 300, installments_total: 40, installments_paid: 13, payments: [] }], summary: { active_count: 1, remaining_amount: 8000, remaining_installments: 27 } } };
  /** @type {string[]} */
  const seen = [];
  await withBudget({ preferences: { budget_mode: 'personal' }, answers: { '/budget/loans': loans } }, async (page) => {
    for (const id of TABS) {
      await page.tap(`#budget-tab-${id}`);
      await page.quiet();
      // Eine Gruppe in einem Menue (Sortierung, Konto) ordnet Eintraege, die selbst
      // menuitemradio sind - gemeint ist die Leiste im Panel.
      for (const group of page.container.querySelectorAll('[role="group"]').filter((g) => !g.closest('[role="menu"]'))) {
        const stated = group.querySelector('[aria-selected], [aria-pressed], [aria-checked]');
        assert.ok(!stated, `${stated?.outerHTML?.slice(0, 160)}: ` +
          `${id}: eine Sammelgruppe meldet einen Auswahlzustand - role="tablist" (Sicht) oder role="radiogroup" (Wert) benennt das richtig`);
      }
      for (const bar of barsOf(page.container)) {
        const name = String(bar.className);
        if (seen.includes(name)) continue;
        seen.push(name);
        // Die Haupt-Tabs und der Scope sitzen in der Toolbar (sub-tabs.css), jede
        // andere Leiste greift den EINEN Baustein .segmented.
        if (!/budget-tabs|budget-scope/.test(name)) assert.match(name, /\bsegmented\b/, `${id}: Leiste "${name}" baut eine eigene Optik`);
        for (const dead of ['budget-loans__filter', 'budget-stats__range']) assert.doesNotMatch(name, new RegExp(`\\b${dead}\\b`));
        if (/budget-tabs/.test(name)) continue; // ihr Pfeil wechselt den Reiter - gefahren unten
        const { before, after, count } = await arrowRight(bar);
        assert.ok(count >= 2, `${id}: Leiste "${name}" ohne Eintraege`);
        assert.equal(after, (before + 1) % count, `${id}: Leiste "${name}" folgt der Pfeiltaste nicht (wireTablist fehlt)`);
      }
    }
    // Der Scope und der Darlehensstatus sind dabei gewesen.
    assert.ok(seen.some((n) => /budget-scope/.test(n)), `der Scope-Umschalter fehlt (${seen})`);
    for (const want of ['budget-tabs', 'budget-loans__filters', 'split-status-filter']) assert.ok(seen.some((n) => n.includes(want)), `${want} fehlt (${seen})`);
    // Und die Haupt-Tabs wechseln mit dem Pfeil den Reiter.
    await page.tap('#budget-tab-budget');
    await page.quiet();
    const tabs = /** @type {FakeEl} */ (page.container.querySelector('.budget-tabs'));
    await arrowRight(tabs);
    await page.quiet();
    assert.equal(page.state.activeTab, 'accounts');
  });
});

test('Das Touch-Mass der Umschalter kommt aus dem Token, nicht aus der Leiste', () => {
  const panel = stylesheet('../public/styles/panel.css');
  const item = elementOf('<div class="segmented"><button class="segmented__item">x</button></div>', '.segmented__item');
  for (const env of [PHONE, DESKTOP]) assert.equal(panel.value(item, 'min-height', { env }), token('--target-base'));
});

test('hidden greift an geteilten Bedienelementen trotz ihrer display-Klasse (D13, Critique R21)', () => {
  // `.page-fab { display:flex }` schlug das UA-[hidden] - der FAB blieb auf den Berichten stehen.
  const sheets = stylesheet('../public/styles/layout.css', ['reset.css', 'layout.css']
    .map((f) => readFileSync(new URL(`../public/styles/${f}`, import.meta.url), 'utf8')).join('\n'));
  for (const markup of ['<button class="page-fab" hidden>+</button>', '<button class="btn" hidden>x</button>', '<div class="form-group" hidden></div>']) {
    const el = elementOf(markup, '[hidden]');
    for (const env of [PHONE, DESKTOP]) assert.equal(sheets.value(el, 'display', { env }), 'none', markup);
  }
  const found = elementOf('<div class="form-group" hidden="until-found"></div>', '[hidden]');
  assert.notEqual(sheets.value(found, 'display', { env: DESKTOP }), 'none', 'until-found bleibt durchsuchbar');
});

test('Die Filter einer Sitzung ueberleben das Betreten der Seite nicht (#1593)', async () => {
  await withBudget({ entries: [MIETE, TANKEN] }, async (page) => {
    assert.equal(page.container.querySelectorAll('.budget-entry').length, 2);
    Object.assign(page.state, {
      accountFilterId: 7, accountFilterFrom: 'accounts', responsibleFilterId: 3, responsibleFilterCachedName: 'Clara',
      loanFilterId: 9, loanStatusFilter: 'paid', accountsShowArchived: true, categoryFilter: 'transport',
      subcategoryFilter: { category: 'housing', key: 'rent_mortgage' }, activeTab: 'budget', groupByResponsible: true,
    });
    await page.reenter();
    await page.quiet();
    assert.ok(page.asked.filter((p) => p === '/budget?month=2026-10').length >= 2, 'Vorbedingung: die Seite ist neu betreten');
    for (const key of Object.keys(page.state).filter((k) => /Filter/.test(k))) {
      assert.ok([null, 'active', ''].includes(page.state[key]), `${key} ueberlebt das Betreten der Seite (${JSON.stringify(page.state[key])})`);
    }
    assert.equal(page.state.accountsShowArchived, false);
    assert.equal(page.state.responsibleFilterCachedName, '');
    assert.equal(page.state.groupByResponsible, false, 'die Gruppierung liest die gespeicherte Einstellung, nicht den alten Zustand');
    assert.ok(!page.asked.some((p) => /account_id=7/.test(p)), 'das Laden kennt den alten Kontofilter nicht mehr');
    assert.equal(page.container.querySelectorAll('.budget-entry').length, 2, 'die Liste ist wieder ganz');
  });
});

test('Aus dem Kontoauszug zurueck zu den Konten: der Fokus landet auf dem Panel, nicht auf <body>', async () => {
  const GIRO = accountRow({ id: 1, name: 'Girokonto', entry_count: 1 });
  await withBudget({ entries: [{ ...MIETE, account_id: 1 }], accounts: [GIRO] }, async (page) => {
    Object.assign(page.state, { accountFilterId: 1, accountFilterFrom: 'accounts' });
    page.door.renderBodyForTest(page.container);
    await page.quiet();
    await page.tap('#budget-clear-account-filter');
    await page.quiet();
    assert.equal(page.state.activeTab, 'accounts');
    assert.equal(/** @type {any} */ (page.doc).activeElement?.id, 'budget-body');
  });
});

test('Die Filter-Delegation haengt einmal an der Seite: nach Reiterwechseln schaltet ein Tipp genau einmal', async () => {
  await withBudget({ entries: [MIETE, GEHALT] }, async (page) => {
    // `#budget-body` ueberlebt jeden Neuaufbau; was dort beim Zeichnen haengt, haengt mehrfach.
    const body = /** @type {any} */ (page.container.querySelector('#budget-body'));
    const clickListeners = () => (body.listeners.get('click') ?? []).length;
    const atStart = clickListeners();
    assert.ok(atStart >= 1, 'Vorbedingung: die Delegation haengt am Panel');
    for (const id of ['accounts', 'budget', 'plan', 'budget']) {
      await page.tap(`#budget-tab-${id}`);
      await page.quiet();
    }
    assert.equal(clickListeners(), atStart, 'jeder Neuaufbau haengt einen Lauscher dazu');
    const bar = page.container.querySelector('#budget-body button[data-category-filter="housing"]');
    assert.ok(bar, 'Vorbedingung: der Balken der Wohnkosten steht');
    await page.tap('#budget-body button[data-category-filter="housing"]');
    await page.quiet();
    assert.equal(page.state.categoryFilter, 'housing', 'ein doppelter Lauscher schaltete den Filter gleich wieder ab');
  });
});

test('Plan und Berichte zeigen beim Laden ein Skelett: die Berichte in Diagrammform, der Plan als Liste', async () => {
  const plans = deferred();
  const stats = deferred();
  await withBudget({
    answers: {
      '/budget/plans': () => plans.promise.then(() => ({ data: { plans: [], savings: null, isCurrentMonth: true } })),
      '/budget/stats': () => stats.promise.then(() => ({ data: { from: '2026-10-01', to: '2026-10-31', series: [], totals: { income: 0, expenses: 0 }, categories: [] } })),
    },
  }, async (page) => {
    const c = page.container;
    page.tap('#budget-tab-plan');
    await settle(30);
    const planCards = [...c.querySelectorAll('#budget-body .skeleton-list .skeleton-card')];
    assert.ok(planCards.length > 0, 'der Plan laedt mit einem Listen-Skelett');
    assert.ok(planCards.every((card) => !card.querySelector('.skeleton-chart')), 'der Plan laedt Zeilen, keine Diagramme');
    plans.resolve();
    await page.quiet();
    page.tap('#budget-tab-reports');
    await settle(30);
    const body = /** @type {FakeEl} */ (c.querySelector('#budget-stats-body'));
    const statCards = [...(body?.querySelectorAll('.skeleton-card') ?? [])];
    assert.ok(statCards.length > 0, 'die Berichte laden mit einem Skelett');
    assert.ok(statCards.every((card) => card.querySelector('.skeleton-chart')), 'die Berichte laden in Diagrammform, kein Listen-Skelett vor Diagrammen');
    stats.resolve();
  });
});

test('Der Budgetkopf klappt wie der Kalender ganz ein: der Titel verlaesst unter Desktop-Breite das Bild', async () => {
  const layout = stylesheet('../public/styles/layout.css');
  await withBudget({}, async (page) => {
    const head = /** @type {any} */ (page.container.querySelector('.budget-nav'));
    assert.ok(head.classList.contains('page-toolbar--period'), 'der Budgetkopf fuehrt den Zeitraum im Center-Slot');
    head.classList.add('page-toolbar--capped', 'is-collapsed');
    const title = /** @type {FakeEl} */ (head.querySelector('.page-toolbar__title'));
    for (const env of [PHONE, at(DESKTOP, { width: 1000 })]) {
      assert.equal(layout.value(title, 'position', { env }), 'absolute', `${env.viewport}px`);
      assert.equal(layout.value(title, 'clip-path', { env }), 'inset(50%)');
    }
    assert.notEqual(layout.value(title, 'clip-path', { env: DESKTOP }), 'inset(50%)', 'am Desktop bleibt der Titel');
  });
});

test('Die Kopfnotiz haelt die Breite des Steppers und beginnt am Desktop am Slot-Anfang (R22)', async () => {
  const css = stylesheet('../public/styles/budget.css', ['layout.css', 'budget.css']
    .map((f) => readFileSync(new URL(`../public/styles/${f}`, import.meta.url), 'utf8')).join('\n'));
  await withBudget({ tab: 'loans' }, async (page) => {
    const slot = /** @type {FakeEl} */ (page.container.querySelector('.budget-nav__month'));
    const note = /** @type {FakeEl} */ (slot.querySelector('.budget-nav__note'));
    assert.equal(note.hidden, false, 'Vorbedingung: die Notiz steht');
    /** @type {(el: any, name: string, arg?: string) => boolean} */
    const has = (el, name, arg) => name === 'has' && el === slot && /budget-nav__note/.test(arg ?? '');
    const tablet = at(DESKTOP, { width: 900 });
    assert.equal(css.value(slot, 'flex-grow', { env: tablet, state: has }), '0', 'der Slot waechst nicht in die freie Zeile');
    const target = px(token('--target-base'));
    const gap = px(token('--space-12'));
    assert.equal(px(String(css.value(slot, 'inline-size', { env: tablet, state: has }))), target * 2 + gap * 3, 'so breit wie Pfeil + 144px-Label + Pfeil');
    assert.equal(px(String(css.value(slot, 'inline-size', { env: PHONE, state: has }))), target * 2 + gap * 2, 'mobil so breit wie das 96px-Label');
    assert.equal(css.value(note, 'text-align', { env: DESKTOP }), 'start', 'am Desktop beginnt die Notiz, wo der Monat beginnt');
  });
});

test('Einspaltig endet jeder Reiter an der Kante des Kopfs, auch Plan und Statistik', async () => {
  const css = stylesheet('../public/styles/budget.css');
  for (const tab of ['budget', 'plan', 'reports']) {
    await withBudget({ tab }, async (page) => {
      const panel = /** @type {FakeEl} */ (page.container.querySelector('.budget-tab-panel'));
      const inner = panel.querySelector('.app-page') ?? panel;
      // Container und Fenster liegen absichtlich auf verschiedenen Seiten von
      // 960px (#3369 Review): gilt die Regel, dann wegen des Containers.
      for (const el of [panel, inner]) {
        assert.equal(css.value(el, '--page-measure', { env: { ...DESKTOP, containers: { 'budget-page': 600 } } }), '100%', `${tab}: ${el.className}, schmaler Container im Desktop-Fenster`);
        assert.notEqual(css.value(el, '--page-measure', { env: { ...PHONE, containers: { 'budget-page': 1200 } } }), '100%', `${tab}: ${el.className}, breiter Container im Telefon-Fenster`);
      }
    });
  }
});

test('Zeitraum-Stepper: Links/Rechts blaettern am Budget-Kopf, die Pfeile sagen ihre Taste an', async () => {
  await withBudget({ entries: [MIETE] }, async (page) => {
    const c = page.container;
    const prev = /** @type {FakeEl} */ (c.querySelector('#budget-prev'));
    assert.match(prev.getAttribute('aria-keyshortcuts') ?? prev.getAttribute('title') ?? '', /ArrowLeft/, 'der Pfeil nennt seine Taste');
    const group = /** @type {FakeEl} */ (prev.parentElement);
    const label = /** @type {FakeEl} */ (c.querySelector('#budget-label'));
    group.dispatchEvent(new PlainEvent('keydown', { key: 'ArrowLeft', target: label, bubbles: true, preventDefault() {} }));
    await page.quiet();
    assert.equal(page.state.month, '2026-09', 'Links blaettert zurueck');
    group.dispatchEvent(new PlainEvent('keydown', { key: 'ArrowRight', target: label, bubbles: true, preventDefault() {} }));
    await page.quiet();
    assert.equal(page.state.month, '2026-10');
  });
});

test('#3342: von zwei Suchen im Hauptbuch setzt nur die juengste die Liste, auch wenn die aeltere zuletzt antwortet', async () => {
  /** @type {Map<string, ReturnType<typeof deferred>>} */
  const held = new Map();
  const budgetAnswer = (/** @type {string} */ path) => {
    const q = new URL(path, 'http://x').searchParams.get('q');
    if (q == null) return { data: [MIETE, TANKEN].filter((e) => e.date.startsWith(new URL(path, 'http://x').searchParams.get('month') ?? '')) };
    const gate = deferred();
    held.set(q, gate);
    return gate.promise.then(() => ({ data: [MIETE, TANKEN].filter((e) => e.title.toLowerCase().includes(q.toLowerCase())), meta: { truncated: false } }));
  };
  await withBudget({ entries: [MIETE, TANKEN], answers: { '/budget': budgetAnswer } }, async (page) => {
    const input = /** @type {FakeEl} */ (page.container.querySelector('#budget-ledger-search'));
    assert.ok(input, 'Vorbedingung: das Suchfeld steht');
    await typeSearch(input, 'e');
    await typeSearch(input, 'miete');
    assert.deepEqual([...held.keys()], ['e', 'miete'], 'beide Suchen laufen');
    held.get('miete')?.resolve();
    await settle(20);
    held.get('e')?.resolve();
    await settle(20);
    const titles = [...page.container.querySelectorAll('#budget-list .budget-entry')].map((row) => row.getAttribute('data-id'));
    assert.deepEqual(titles, ['1'], 'die aeltere, spaetere Antwort ("e": Miete und Tanken) ueberschreibt die Treffer der juengeren nicht');
    assert.equal(page.state.ledgerQuery, 'miete');
  });
});

test('#1781: ein Neuladen waehrend eines Schritts laedt den angefragten Monat, nicht den noch gezeigten', async () => {
  /** @type {ReturnType<typeof deferred> | null} */
  let gate = null;
  const budgetAnswer = (/** @type {string} */ path) => {
    const month = new URL(path, 'http://x').searchParams.get('month');
    const rows = { data: [MIETE].filter((e) => e.date.startsWith(month ?? '')) };
    if (month === '2026-11' && !gate) {
      gate = deferred();
      return gate.promise.then(() => rows);
    }
    return rows;
  };
  await withBudget({ entries: [MIETE], preferences: { budget_mode: 'personal' }, answers: { '/budget': budgetAnswer } }, async (page) => {
    page.tap('#budget-next');
    await settle(20);
    assert.ok(gate, 'Vorbedingung: der Schritt nach November laedt noch');
    // Mein/Haushalt laedt neu (reloadMonth) - waehrend der Schritt unterwegs ist.
    await page.tap('.budget-scope [data-tab-id="household"]');
    /** @type {any} */ (gate).resolve();
    await page.quiet();
    const reloads = page.asked.filter((p) => /^\/budget\?month=/.test(p) && /scope=household/.test(p));
    assert.deepEqual(reloads, ['/budget?month=2026-11&scope=household'], 'das Neuladen nimmt den Schritt nicht zurueck');
    assert.equal(page.state.month, '2026-11');
    assert.equal(page.container.querySelector('#budget-label')?.textContent, 'November 2026');
  });
});

// --------------------------------------------------------
// The budget month names the days the server summed (#2063)
// --------------------------------------------------------

/** GET /budget/summary for a household whose month starts on `startDay()`; it answers with the days it covers. */
const summaryFrom = (/** @type {() => number} */ startDay) => (/** @type {string} */ path) => {
  const month = new URL(path, 'http://x').searchParams.get('month') ?? '2026-10';
  return { data: { ...summaryOf(month, [MIETE, GEHALT]), period: budgetPeriodDays(month, startDay()) } };
};
const labelOf = (/** @type {FakeEl} */ c) => String(c.querySelector('#budget-label')?.textContent ?? '');
const daysOf = (/** @type {FakeEl} */ c) => String(c.querySelector('#budget-label .budget-nav__days')?.textContent ?? '');
/** Two days as the range prints them, whatever the date format of the stage. */
const bothDays = (/** @type {string} */ from, /** @type {string} */ to) => (/** @type {string} */ text) => {
  const digits = text.replace(/\D+/g, ' ');
  const day = (/** @type {string} */ key) => key.slice(8);
  return digits.includes(day(from)) && digits.includes(day(to));
};

test('#2063: a page left open across a change of the start day names the days of the figures it shows', async () => {
  let startDay = 1;
  await withBudget({ entries: [MIETE, GEHALT], preferences: { budget_month_start: 1 }, answers: { '/budget/summary': summaryFrom(() => startDay) } }, async (page) => {
    assert.equal(labelOf(page.container), 'Oktober 2026', 'precondition: the calendar month needs no days');
    startDay = 27;
    page.tap('#budget-next');
    await page.quiet();
    assert.match(labelOf(page.container), /^November 2026\s/, 'a space keeps name and days apart for a screen reader');
    assert.ok(bothDays('2026-10-27', '2026-11-26')(daysOf(page.container)), daysOf(page.container));
    startDay = 1;
    page.tap('#budget-prev');
    await page.quiet();
    assert.equal(labelOf(page.container), 'Oktober 2026', 'and back');
  });
});

test('#2063: when the preferences cannot be read, the head still names the days of the figures', async () => {
  const answers = { '/budget/summary': summaryFrom(() => 27), '/preferences': () => { throw new Error('offline'); } };
  await withBudget({ entries: [MIETE, GEHALT], answers }, async (page) => {
    assert.ok(bothDays('2026-09-27', '2026-10-26')(daysOf(page.container)), `days: ${daysOf(page.container)}`);
  });
});

test('#2063: the comparison on the cards names the month before with its days', async () => {
  const answers = (/** @type {number} */ day) => ({ '/budget/summary': summaryFrom(() => day) });
  await withBudget({ entries: [MIETE, GEHALT], preferences: { budget_month_start: 27 }, answers: answers(27) }, async (page) => {
    const trend = String(page.container.querySelector('.metric-card__trend')?.textContent ?? '');
    assert.match(trend, /Sep \(/, trend);
    assert.ok(bothDays('2026-08-27', '2026-09-26')(trend), trend);
  });
  await withBudget({ entries: [MIETE, GEHALT], answers: answers(1) }, async (page) => {
    const trend = String(page.container.querySelector('.metric-card__trend')?.textContent ?? '');
    assert.match(trend, /Sep"/, `the calendar month stays a bare name: ${trend}`);
  });
});

test('#2063: the plan answers for other days than the page reckons with - head and overview follow', async () => {
  let startDay = 1;
  const plan = () => ({ data: { month: '2026-10', period: budgetPeriodDays('2026-10', startDay), isCurrentMonth: true, plans: [], savings: null, totalPlanned: 0, totalActual: 0 } });
  await withBudget({ entries: [MIETE, GEHALT], answers: { '/budget/summary': summaryFrom(() => startDay), '/budget/plans': plan } }, async (page) => {
    assert.equal(daysOf(page.container), '', 'precondition: the calendar month');
    startDay = 6;
    await page.tap('[data-tab-id="plan"]');
    await page.quiet();
    assert.ok(bothDays('2026-10-06', '2026-11-05')(daysOf(page.container)), `days: ${daysOf(page.container)}`);
    assert.deepEqual(page.state.summary.period, { from: '2026-10-06', to: '2026-11-05' }, 'the figures behind the overview are read again');
  });
});

test('#2063: the plan reveals another start day while the step to the next month is still loading - the step is drawn', async () => {
  let startDay = 1;
  /** @type {ReturnType<typeof deferred>[]} */
  const plans = [];
  /** @type {ReturnType<typeof deferred> | null} */
  let step = null;
  const answers = {
    '/budget/summary': summaryFrom(() => startDay),
    '/budget': (/** @type {string} */ path) => {
      const rows = { data: [MIETE] };
      if (new URL(path, 'http://x').searchParams.get('month') === '2026-11' && !step) {
        step = deferred();
        return step.promise.then(() => rows);
      }
      return rows;
    },
    '/budget/plans': (/** @type {string} */ path) => {
      const month = new URL(path, 'http://x').searchParams.get('month') ?? '';
      const answer = { data: { month, period: budgetPeriodDays(month, startDay), isCurrentMonth: true, plans: [], savings: null, totalPlanned: 0, totalActual: 0 } };
      const gate = deferred();
      plans.push(gate);
      return plans.length === 1 ? gate.promise.then(() => answer) : answer;
    },
  };
  await withBudget({ entries: [MIETE, GEHALT], answers }, async (page) => {
    startDay = 6;
    page.tap('[data-tab-id="plan"]');
    await settle(20);
    page.tap('#budget-next');
    await settle(20);
    assert.ok(step, 'precondition: November is loading');
    plans[0].resolve();
    await settle(20);
    /** @type {any} */ (step).resolve();
    await page.quiet();
    assert.equal(page.state.month, '2026-11');
    assert.match(labelOf(page.container), /^November 2026/, 'the head names the month the page has loaded');
    assert.ok(bothDays('2026-11-06', '2026-12-05')(daysOf(page.container)), daysOf(page.container));
    assert.match(String(page.asked.filter((p) => p.startsWith('/budget/plans')).at(-1)), /month=2026-11/, 'and the plan under it is the one of that month');
  });
});

test('#2063: beside the ledger the long comparison stands under the figure and leaves the label its line', async () => {
  const css = stylesheet('../public/styles/budget.css');
  const areas = async (/** @type {number} */ day) => {
    let value = '';
    await withBudget({ entries: [MIETE, GEHALT], preferences: { budget_month_start: day }, answers: { '/budget/summary': summaryFrom(() => day) } }, async (page) => {
      const card = /** @type {FakeEl} */ (page.container.querySelector('.budget-overview__aside .metric-card--income'));
      value = String(css.value(card, 'grid-template-areas', { env: { ...DESKTOP, containers: { 'budget-page': 1000 } }, state: hasState() })).replace(/\s+/g, ' ');
    });
    return value;
  };
  assert.equal(await areas(1), '"label trend" "value value"', 'the calendar month keeps its line');
  assert.equal(await areas(27), '"label" "value" "trend"');
});

test('Abraeumen: jeder Modulzaehler aus budget/state.ts steht nach einem Fall wieder am Anfang', async () => {
  // Der Harness setzt budgetMod aus einer frischen Instanz von state.ts zurueck,
  // nicht aus einer Liste: ein neuer Zaehler, den das Abraeumen nicht kennt,
  // liefe sonst still in den naechsten Fall (#3369 Review). Verglichen wird
  // ueber die Schluessel BEIDER Seiten gegen die nie gezeichnete Instanz.
  const budgetMod = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ ((await import('../public/pages/budget/state.ts')).budgetMod));
  const pristine = await pristineBudgetMod();
  const budgetAnswer = (/** @type {string} */ path) => {
    const q = new URL(path, 'http://x').searchParams.get('q');
    return q == null ? { data: [MIETE] } : { data: [MIETE], meta: { truncated: false } };
  };
  await withBudget({ entries: [MIETE], answers: { '/budget': budgetAnswer } }, async (page) => {
    await typeSearch(/** @type {FakeEl} */ (page.container.querySelector('#budget-ledger-search')), 'miete');
    assert.ok(Number(budgetMod._ledgerSeq) > 0 && budgetMod._container != null,
      'Vorbedingung: der Fall veraendert die Zaehler (Suche, Container)');
  });
  const keys = [...new Set([...Object.keys(pristine), ...Object.keys(budgetMod)])].sort();
  const changed = keys.filter((key) => !Object.is(budgetMod[key], pristine[key]));
  assert.deepEqual(changed, [], `nach dem Abraeumen anders als beim Laden: ${changed.join(', ')}`);
});

// --------------------------------------------------------
// Hard Constraints: keine Literale - als Regel ueber jeden gezeichneten Reiter
// --------------------------------------------------------

/* WARUM EIN REGEL-SCAN: Hier stand ein Negativ-Leser auf dem Quelltext
 * ("kein `Loan repayment:`, kein `'Geschenke & Transfers'`, kein ` vs. `").
 * Er kannte drei Saetze, die einmal falsch waren, und keinen vierten. Der Loader
 * gibt jeden Text aus t() als seinen Key zurueck (samt Parametern); was sonst
 * steht - im Text, in einem vorgelesenen Attribut oder IN einem Parameter -, muss
 * eine Zahl, ein Betrag, ein Datum, ein Monatsname aus Intl oder eine Angabe der
 * Fixture sein. Gemessen an allen sieben Reitern und zwei Dialogen, je mit Daten. */
const LITERAL_LOAN = {
  id: 1, title: 'Autokredit', borrower: 'Sparkasse', total_amount: 1200, installment_count: 12, start_month: '2026-01', status: 'active',
  currency: 'EUR', direction: 'borrowed', paid_count: 1, paid_amount: 100, remaining_amount: 1100, remaining_installments: 11,
  payments: [{ id: 5, installment_number: 1, paid_date: '2026-10-01', amount: 100, budget_entry_id: 50, entry_category: 'housing' }],
};
const LITERAL_LOANS = { data: { loans: [LITERAL_LOAN, { ...LITERAL_LOAN, id: 2, title: 'Umzug', borrower: 'Clara', direction: 'lent', payments: [] }],
  summary: { active_count: 2, remaining_principal: 1100, remaining_amount: 1100, remaining_installments: 11, paid_amount: 100 } } };
/** Jeder Stand einer Planzeile: knapp, ueberzogen, uebrig, ohne Urteil (vergangener Monat). */
const LITERAL_PLAN_ROWS = [
  { category: 'housing', planned: 1000, actual: 950, ratio: 0.95, over: false, remaining: 50 },
  { category: 'food', planned: 300, actual: 340, ratio: 1.13, over: true, remaining: -40 },
  { category: 'transport', planned: 200, actual: 60, ratio: 0.3, over: false, remaining: 140 },
  { category: 'leisure', planned: 80, actual: 20, ratio: 0.25, over: null, remaining: 60 },
];
/** @param {Record<string, unknown>} savings */
const literalPlans = (savings) => ({ '/budget/plans': { data: { plans: LITERAL_PLAN_ROWS, savings: { planned: 500, ...savings }, isCurrentMonth: true } } });
const LITERAL_STATS = {
  range: 'month', from: '2026-10-01', to: '2026-10-31',
  totals: { income: 2400, expenses: -950 },
  series: Array.from({ length: 31 }, (_, i) => ({ period: `2026-10-${String(i + 1).padStart(2, '0')}`, income: i === 0 ? 2400 : 0, expenses: i === 4 ? -950 : 0 })),
  byCategory: [{ category: 'housing', income: 0, expenses: -950 }, { category: 'Erwerbseinkommen', income: 2400, expenses: 0 }],
};
const LITERAL_SUB = {
  id: 1, name: 'Netflix', description: 'Filme', amount: 12.99, currency: 'EUR', billing_cycle: 'yearly', cycle_interval: 1, next_payment_date: '2026-10-20', status: 'active',
  end_type: 'never', monthly_base: 1.08, reminder_enabled: true, reminder_days: 7, category_id: 1, category_name: 'Medien', payment_method_id: 1, payment_method_name: 'Lastschrift',
};
const LITERAL_SUBSCRIPTIONS = {
  '/budget/subscriptions': { data: {
    subscriptions: [LITERAL_SUB, { ...LITERAL_SUB, id: 2, name: 'Zeitung', status: 'paused', next_payment_date: '2026-10-01', billing_cycle: 'monthly', monthly_base: 12.99 }],
    summary: { active_count: 1, disabled_count: 1, completed_count: 0, base_currency: 'EUR', monthly_total: 1.08, monthly_budget: 50, remaining_budget: 48.92,
      by_category: [{ id: 1, name: 'Medien', label_key: null, amount: 1.08 }], by_payment_method: [{ id: 1, name: 'Lastschrift', label_key: null, amount: 1.08 }] },
    rates: null,
  } },
  '/budget/subscriptions/meta': { data: { categories: [{ id: 1, name: 'Medien' }], payment_methods: [{ id: 1, name: 'Lastschrift' }], billing_cycles: ['monthly', 'yearly'], accounts: [] } },
  '/budget/subscriptions/settings': { data: { monthly_budget: 50, base_currency: 'EUR' } },
};
const LITERAL_SPLIT = {
  '/split-expenses/dashboard': { data: { total_owed: [{ amount: '20.00', currency: 'EUR' }], total_owing: [] } },
  '/split-expenses/groups': { data: [{ id: 1, name: 'Hausgruppe', type: 'household', default_currency: 'EUR', member_count: 2 }] },
  '/split-expenses/groups/1/expenses': { data: [{ id: 1, title: 'Pizza', amount: '40.00', currency: 'EUR', expense_date: '2026-10-05', created_at: '2026-10-05T10:00:00Z', payer_id: 1, payer_name: 'Admin', budget_category: 'food', split_method: 'equal', splits: [], attachments: [{ id: 1 }] }] },
  '/split-expenses/groups/1/balances': { data: {
    balances: [{ user_id: 1, net: '20.00', net_minor: 2000, currency: 'EUR' }, { user_id: 3, net: '-20.00', net_minor: -2000, currency: 'EUR' }],
    simplified_debts: [{ from_user_id: 3, to_user_id: 1, from_name: 'Clara', to_name: 'Admin', amount: '20.00', currency: 'EUR' }],
    member_totals: [{ display_name: 'Clara', paid: '0.00', share: '20.00', currency: 'EUR' }], budget_category_totals: [{ budget_category: 'food', total: '40.00', currency: 'EUR' }],
  } },
  '/split-expenses/groups/1/activity': { data: [] },
  '/split-expenses/groups/1/members': { data: [{ user_id: 1, display_name: 'Admin', role: 'owner' }, { user_id: 3, display_name: 'Clara', role: 'member' }] },
  '/split-expenses/groups/1/recurring': { data: [{ id: 1, title: 'Putzhilfe', amount: '30.00', currency: 'EUR', frequency: 'monthly', next_run_date: '2026-11-01', payer_id: 1, payer_name: 'Admin', can_edit: true, splits: [], participants: [1, 3] }] },
};
/** Was die Fixture selbst mitbringt: Titel, Namen, Partner. */
const FIXTURE_WORDS = new Set(['Miete', 'Gehalt', 'Tanken', 'Clara', 'Admin', 'Girokonto', 'Autokredit', 'Umzug', 'Sparkasse',
  'Netflix', 'Filme', 'Zeitung', 'Medien', 'Lastschrift', 'Hausgruppe', 'Pizza', 'Putzhilfe',
  'NE', 'ZE']); // Kachel eines Abos ohne Logo: die ersten zwei Buchstaben seines Namens
/** Monatsnamen kommen aus Intl (formatDate), nicht aus dem Quelltext. */
const INTL_MONTHS = new Set(['long', 'short'].flatMap((month) => Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat('de-DE', { month: /** @type {'long' | 'short'} */ (month) }).format(new Date(2026, i, 15)).replace(/\.$/, ''))));

/** "EUR - Euro" der Waehrungsauswahl: der Name kommt aus Intl und muss genau der sein. */
const CURRENCY_NAMES = new Intl.DisplayNames(['de'], { type: 'currency' });
const isCurrencyOption = (/** @type {string} */ text) => {
  const m = /^([A-Z]{3}) - (.+)$/.exec(text);
  return Boolean(m) && CURRENCY_NAMES.of(/** @type {RegExpExecArray} */ (m)[1]) === /** @type {RegExpExecArray} */ (m)[2];
};

/** Attribute, die jemand zu lesen oder zu hoeren bekommt. */
const SPOKEN_ATTRIBUTES = ['aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'title', 'placeholder', 'alt', 'label'];
/** Alles Lesbare unter `node`: Textknoten und SPOKEN_ATTRIBUTES, auch in einem noch nicht eingehaengten <template>. @param {any} node @param {string[]} [out] */
const readableTexts = (node, out = []) => {
  for (const child of (node.content ?? node).childNodes ?? []) {
    if (child.nodeType === 3) { const text = String(child.textContent).trim(); if (text) out.push(text); }
    if (child.nodeType !== 1) continue;
    for (const name of SPOKEN_ATTRIBUTES) { const value = child.getAttribute(name)?.trim(); if (value) out.push(value); }
    readableTexts(child, out);
  }
  return out;
};

/** Ein Key zaehlt nur, wenn es ihn gibt (auch als Pluralform): "vs.Sep" sieht aus wie einer. @param {string} key */
const isLocaleKey = (key) => [key, `${key}_one`, `${key}_other`].some((k) => typeof deText(k) === 'string');
/** Das Ende des JSON-Objekts, das bei `start` beginnt (Klammern in Strings zaehlen nicht). @param {string} text @param {number} start */
const jsonEnd = (text, start) => {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i += 1) {
    if (quoted) { if (text[i] === '\\') i += 1; else if (text[i] === '"') quoted = false; } else if (text[i] === '"') quoted = true;
    else if (text[i] === '{') depth += 1;
    else if (text[i] === '}') { depth -= 1; if (!depth) return i + 1; }
  }
  return text.length;
};
/** Der Rest eines Textes, wenn Keys, Zahlen, Betraege, Daten, Intl-Monate und Fixture-Angaben fort sind. Die WERTE eines Key-Parameters zaehlen wie Text. @param {string} text @returns {string} */
const literalRest = (text) => {
  if (isCurrencyOption(text)) return '';
  let plain = '';
  let last = 0;
  for (const m of text.matchAll(/(?<![\w.])[a-z][A-Za-z0-9]*(?:\.\w+)+/g)) {
    if (m.index < last || !isLocaleKey(m[0])) continue;
    plain += `${text.slice(last, m.index)} `;
    last = m.index + m[0].length;
    if (text[last] !== '{') continue;
    const end = jsonEnd(text, last);
    plain += `${Object.values(JSON.parse(text.slice(last, end))).map((v) => literalRest(String(v))).join(' ')} `;
    last = end;
  }
  return (plain + text.slice(last))
    .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
    .replace(/[+\-−]?\d[\d.,]*\s?(?:€|%)?/g, ' ')
    .split(/[\s·:;,.()<>/+\-−€%|*]+/)
    .filter((word) => word && !FIXTURE_WORDS.has(word) && !INTL_MONTHS.has(word))
    .join(' ');
};
/** Die Texte unter `node`, von denen etwas uebrig bleibt. @param {any} node */
const literalsIn = (node) => [...new Set(readableTexts(node).filter((text) => literalRest(text)))];

const LITERAL_ENTRIES = [MIETE, GEHALT, TANKEN, entryRow({ id: 5, title: 'Miete', amount: -900, category: 'housing', date: '2026-09-05' })];
/** Was ein Reiter zeigt und woran man sieht, dass seine DATEN stehen (gemessen in #budget-body). @type {Array<{ tab: string, data: string[], answers?: Record<string, unknown> }>} */
const LITERAL_CASES = [
  { tab: 'budget', data: ['Miete', 'Gehalt', 'budget.trendDelta'] },
  { tab: 'accounts', data: ['Girokonto'] },
  { tab: 'plan', data: ['budget.planOverBy', 'budget.planLeft', 'budget.planSavingsShort'], answers: literalPlans({ actual: 200, remaining: 300, ratio: 0.4, met: false }) },
  { tab: 'plan', data: ['budget.planSavingsMet'], answers: literalPlans({ actual: 1450, remaining: -950, ratio: 2.9, met: true }) },
  { tab: 'plan', data: ['budget.planSavingsNegative'], answers: literalPlans({ actual: -100, remaining: 600, ratio: -0.2, met: false }) },
  { tab: 'plan', data: ['budget.planOverBy'], answers: literalPlans({ actual: 100, remaining: 400, ratio: 0.2, met: null }) },
  { tab: 'subscriptions', data: ['Netflix', 'Zeitung'], answers: LITERAL_SUBSCRIPTIONS },
  { tab: 'loans', data: ['Sparkasse', 'Umzug'], answers: { '/budget/loans': LITERAL_LOANS } },
  { tab: 'reports', data: ['2.400,00'], answers: { '/budget/stats': { data: LITERAL_STATS } } },
  { tab: 'split-expenses', data: ['Pizza', 'Putzhilfe', 'Clara'], answers: LITERAL_SPLIT },
];

test('Harness: ein Pfad ohne Antwort faellt auf, auch wenn die Seite den Fehler schluckt', async () => {
  await assert.rejects(withBudget({}, async () => {
    await /** @type {any} */ (globalThis).__apiStub.get('/gibt/es/nicht?x=1').catch(() => {});
  }), /keine Antwort fuer GET \/gibt\/es\/nicht\?x=1/);
});

test('keine Literale: jeder Reiter zeigt und sagt nur, was t(), Intl oder die Daten liefern (Hard Constraints)', async () => {
  assert.deepEqual([...new Set(LITERAL_CASES.map((c) => c.tab))], TABS, 'jeder Reiter hat einen Fall');
  /** @type {Record<string, string[]>} */
  const found = {};
  for (const { tab, data, answers } of LITERAL_CASES) {
    await withBudget({ tab, entries: LITERAL_ENTRIES, accounts: [accountRow({ id: 4, name: 'Girokonto' })], answers }, async (page) => {
      await page.quiet();
      const body = readableTexts(page.container.querySelector('#budget-body'));
      for (const value of data) assert.ok(body.some((text) => text.includes(value)), `${tab}: Vorbedingung - "${value}" steht im Reiter`);
      const rest = literalsIn(page.doc.body);
      if (rest.length) found[tab] = [...(found[tab] ?? []), ...rest];
    });
  }
  assert.deepEqual(found, {}, 'sichtbarer Text ohne t(): ein Wort im Quelltext statt eines Locale-Keys');
});

test('keine Literale: auch die Dialoge von Buchung und Darlehensbericht sprechen nur ueber Keys', async () => {
  /** @type {Record<string, string[]>} */
  const found = {};
  const scan = async (/** @type {any} */ page, /** @type {string} */ name, /** @type {string} */ value) => {
    const panel = await page.dialog();
    assert.ok(readableTexts(panel).some((text) => text.includes(value)), `${name}: Vorbedingung - "${value}" steht im Dialog`);
    const rest = [...literalsIn(panel), ...[String(page.opened.at(-1).title)].filter((text) => literalRest(text))];
    if (rest.length) found[name] = rest;
  };
  await withBudget({ entries: LITERAL_ENTRIES, accounts: [accountRow({ id: 4, name: 'Girokonto' })] }, async (page) => {
    const fab = /** @type {any} */ (page.doc.querySelector('#fab-new-budget'));
    fab.dispatchEvent(new PlainEvent('click', { target: fab, bubbles: true }));
    await settle(20);
    await scan(page, 'Buchung', 'Girokonto');
  });
  await withBudget({ tab: 'loans', answers: { '/budget/loans': LITERAL_LOANS } }, async (page) => {
    await page.tap('.budget-loan-card__open[data-loan-id="1"]');
    await scan(page, 'Darlehensbericht', 'Autokredit');
  });
  assert.deepEqual(found, {}, 'Text im Dialog ohne t()');
});

test('keine Literale: der Vergleich mit dem Vormonat spricht ueber den Key, nicht ueber ein " vs. " im Template', async () => {
  await withBudget({ entries: LITERAL_ENTRIES }, async (page) => {
    const trends = readableTexts(page.container).filter((text) => text.startsWith('budget.trendDelta'));
    assert.ok(trends.length >= 1, 'die Trendzeile steht');
    for (const text of trends) {
      const params = JSON.parse(text.slice('budget.trendDelta'.length));
      assert.deepEqual(Object.keys(params), ['amount', 'month'], 'Betrag und Monat sind Parameter des Keys');
      assert.equal(params.month, 'Sep', 'der Monat allein, ohne Wort davor');
      assert.equal(literalRest(params.amount), '', `der Betrag allein: ${params.amount}`);
    }
  });
});

test('Ratenzeile: der Betrag steht in der Waehrung des Darlehens, geliehen als Abfluss, verliehen als Zufluss', async () => {
  const loans = [['borrowed', 1, 'Sparkasse'], ['lent', 2, 'Clara']].map(([direction, id, borrower]) => ({
    ...LITERAL_LOAN, id, borrower, direction, currency: 'USD', payments: [{ id: Number(id) * 10, installment_number: 1, paid_date: '2026-10-01', amount: 100 }],
  }));
  await withBudget({ tab: 'loans', preferences: { currency: 'EUR' }, answers: { '/budget/loans': { data: { ...LITERAL_LOANS.data, loans } } } }, async (page) => {
    const row = (/** @type {number} */ id) => String(page.container.querySelector(`[data-loan-payment-id="${id}"] .budget-entry__amount`)?.textContent).replace(/\s+/g, ' ').trim();
    assert.equal(row(10), '-100,00 $', 'geliehen: die Rate fliesst ab, in Dollar');
    assert.equal(row(20), '+100,00 $', 'verliehen: die Rate kommt zurueck, in Dollar');
  });
});

test('Uebersicht mobil (#1508): was die Kurzzeile aufklappt, blendet ein statt zu springen; am Desktop bewegt sich das Diagramm nicht', async () => {
  await withBudget({ entries: [MIETE, GEHALT] }, async (page) => {
    /** @type {string[]} */
    const moved = [];
    const names = new Map(['#budget-balance-details', '.budget-chart-section'].map((sel) => [page.container.querySelector(sel), sel]));
    const stub = /** @type {any} */ (globalThis);
    stub.__expandIn = (/** @type {any} */ el) => { moved.push(names.get(el) ?? 'etwas anderes'); };
    const real = globalThis.getComputedStyle;
    let folded = 'none';
    globalThis.getComputedStyle = /** @type {any} */ (() => ({ opacity: '1', display: folded, getPropertyValue: () => '' }));
    try {
      await page.tap('#budget-balance-more');
      assert.deepEqual(moved, ['#budget-balance-details']);
      await page.tap('#budget-categories-more');
      assert.deepEqual(moved, ['#budget-balance-details', '.budget-chart-section']);
      await page.tap('#budget-balance-more');
      await page.tap('#budget-categories-more');
      folded = 'block';
      await page.tap('#budget-categories-more');
      assert.equal(moved.length, 2, 'Zuklappen und der schon sichtbare Abschnitt bewegen nichts');
    } finally { globalThis.getComputedStyle = real; delete stub.__expandIn; }
  });
});

// --------------------------------------------------------
// Bankdatei einlesen (#1000)
// --------------------------------------------------------

/** Eine Datei, deren Lesen der Test in der Hand hat. @param {string} title */
function csvFile(title) {
  /** @type {() => void} */
  let read = () => {};
  const bytes = new Promise((resolve) => {
    read = () => resolve(new TextEncoder().encode(`Date;Text;Amount\n2026-10-13;${title};-9,00\n2026-10-14;${title};-8,00\n`).buffer);
  });
  return { file: { size: 100, arrayBuffer: () => bytes }, read: () => read() };
}
/** Waehlt eine Datei im Import-Dialog. */
const choose = (/** @type {FakeEl} */ panel, /** @type {unknown} */ file) => {
  const input = /** @type {any} */ (panel.querySelector('#bi-file'));
  input.files = [file];
  input.dispatchEvent(event('change', input));
};
/** Oeffnet den Import, liest eine Datei und ordnet zu, was die Seite nie raet. */
async function importDialog(/** @type {Page} */ page) {
  page.menu('budget-list-tools-menu');
  await page.tap('#budget-import-csv');
  return page.dialog();
}
function mapColumns(/** @type {FakeEl} */ panel) {
  for (const [id, value] of [['bi-date', '0'], ['bi-dateFormat', 'iso'], ['bi-title', '1'], ['bi-amount', '2'], ['bi-decimal', ',']]) set(panel, id, value);
}
const MAPPINGS = { '/budget/import/mappings': { data: [] } };

test('#1000: gelesen gilt die zuletzt gewaehlte Datei, auch wenn die erste spaeter fertig wird', async () => {
  await withBudget({ entries: [], answers: MAPPINGS, write: () => ({ data: { imported: 2, skipped: [], failed: [] } }) }, async (page) => {
    const panel = await importDialog(page);
    const a = csvFile('Alt');
    const b = csvFile('Neu');
    choose(panel, a.file);
    choose(panel, b.file);
    b.read();
    await settle(20);
    a.read();
    await settle(20);
    mapColumns(panel);
    await page.tap('#bi-submit');
    const [, path, body] = writes(page)[0];
    assert.equal(path, '/budget/import');
    assert.deepEqual(body.rows.map((/** @type {any} */ r) => r.title), ['Neu', 'Neu']);
  });
});

test('#1000: der Schluessel einer Kategorie gilt vor dem Namen, den eine andere traegt', async () => {
  const meta = /** @type {any} */ (structuredClone(META));
  // Umbenannt ist erlaubt: "housing" heisst jetzt wie der Schluessel von "food" und steht davor.
  const housing = meta.expenseCategories.find((/** @type {any} */ c) => c.key === 'housing');
  const food = meta.expenseCategories.find((/** @type {any} */ c) => c.key === 'food');
  housing.name = 'food';
  food.name = 'Groceries';
  meta.expenseCategories = [housing, food];
  await withBudget({ entries: [], answers: { ...MAPPINGS, '/budget/meta': { data: meta } }, write: () => ({ data: { imported: 1, skipped: [], failed: [] } }) }, async (page) => {
    const panel = await importDialog(page);
    const text = 'Date;Text;Amount;Category\n2026-10-13;Brot;-9,00;food\n2026-10-14;Kaese;-8,00;groceries\n';
    choose(panel, { size: 100, arrayBuffer: async () => new TextEncoder().encode(text).buffer });
    await settle(20);
    mapColumns(panel);
    set(panel, 'bi-category', '3');
    await page.tap('#bi-submit');
    assert.deepEqual(writes(page)[0][2].rows.map((/** @type {any} */ r) => r.category), ['food', 'food']);
  });
});

test('#1000: eine Antwort nach dem Schliessen laesst den Dialog in Ruhe, der inzwischen offen ist, und sagt das Ergebnis', async () => {
  const g = /** @type {any} */ (globalThis);
  let snapshots = 0;
  let back = 0;
  g.__refreshDirtySnapshot = () => { snapshots += 1; };
  g.__refocusAfterRender = () => { back += 1; };
  try {
    for (const [name, other, fails] of /** @type {const} */ ([['offen', false, false], ['ersetzt', true, false], ['ersetzt, gescheitert', true, true]])) {
      snapshots = 0;
      back = 0;
      await withBudget({
        entries: [], answers: MAPPINGS,
        write: () => {
          if (other) g.__modalContextId = () => 'neue-buchung';
          if (fails) throw Object.assign(new Error('Server'), { status: 500 });
          return { data: { imported: 2, skipped: [], failed: [] } };
        },
      }, async (page) => {
        const panel = await importDialog(page);
        const { file, read } = csvFile('Brot');
        choose(panel, file);
        read();
        await settle(20);
        mapColumns(panel);
        await page.tap('#bi-submit');
        await settle(40);
        // The way back is always asked for: it does nothing itself while a dialog is open.
        assert.deepEqual([snapshots, back], [other ? 0 : 1, fails ? 0 : 1], name);
        assert.equal(page.toasts.length, other ? 1 : 0, name);
        if (other && !fails) assert.match(String(page.toasts[0][0]), /^budget\.importResult/, name);
      });
      delete g.__modalContextId;
    }
  } finally {
    delete g.__refreshDirtySnapshot;
    delete g.__refocusAfterRender;
    delete g.__modalContextId;
  }
});

/** Der Import-Dialog mit einer Datei darin. @param {Page} page @param {string} text */
async function importFile(page, text) {
  const panel = await importDialog(page);
  choose(panel, { size: text.length, arrayBuffer: async () => new TextEncoder().encode(text).buffer });
  await settle(20);
  return panel;
}
const IMPORTED = () => ({ data: { imported: 1, skipped: [], failed: [] } });
const reasonOf = (/** @type {FakeEl} */ panel) => String(panel.querySelector('.budget-import__reason')?.textContent);

test('#3990: heissen eine Einnahme- und eine Ausgabenkategorie gleich, entscheidet das Vorzeichen', async () => {
  const meta = /** @type {any} */ (structuredClone(META));
  meta.expenseCategories = [{ ...meta.expenseCategories[0], key: 'gift_out', name: 'Geschenke' }, { ...meta.expenseCategories[0], key: 'only_out', name: 'Bar' }];
  meta.incomeCategories = [{ ...meta.expenseCategories[0], key: 'gift_in', name: 'Geschenke' }];
  await withBudget({ entries: [], answers: { ...MAPPINGS, '/budget/meta': { data: meta } }, write: IMPORTED }, async (page) => {
    const panel = await importFile(page, 'Date;Text;Amount;Category\n2026-10-13;a;-9,00;Geschenke\n2026-10-14;b;8,00;geschenke\n2026-10-15;Erstattung;2,00;Bar\n');
    mapColumns(panel);
    set(panel, 'bi-category', '3');
    await page.tap('#bi-submit');
    assert.deepEqual(writes(page)[0][2].rows.map((/** @type {any} */ r) => r.category), ['gift_out', 'gift_in', 'only_out']);
  });
});

test('#3990: der eigene Export sagt, dass er keine Sicherung ist; eine Bankdatei sagt es nicht', async () => {
  await withBudget({ entries: [], answers: MAPPINGS }, async (page) => {
    const own = await importFile(page, 'Date,Title,Amount,Category,Subcategory,Recurring,Status,Created by,Currency\n2026-10-13,a,-9.00,,,No,Booked,Kim,EUR\n');
    assert.match(String(own.querySelector('.budget-import__body')?.textContent), /importOwnExport/);
    const bank = await importFile(page, 'Date;Text;Amount\n2026-10-13;a;-9,00\n');
    assert.doesNotMatch(String(bank.querySelector('.budget-import__body')?.textContent), /importOwnExport/);
  });
});

test('#3990: sind nur die Texte zu lang, nennt die Meldung nicht Zeilen und Dateigroesse', async () => {
  await withBudget({ entries: [], answers: MAPPINGS, write: IMPORTED }, async (page) => {
    // Titel und Duplikatschluessel tragen den Text doppelt: 1 MB Datei, zwei in der Anfrage.
    const text = `Date;Text;Amount\n${Array.from({ length: 2900 }, (_, i) => `2026-10-13;${i} ${'"'.repeat(150)}${'x'.repeat(140)};-9,00`).join('\n')}\n`;
    assert.ok(text.length < 1024 * 1024, 'reach: the file itself is within the limit');
    const panel = await importFile(page, text);
    mapColumns(panel);
    await page.tap('#bi-submit');
    assert.equal(writes(page).length, 0);
    assert.match(reasonOf(panel), /importRequestTooLarge/);
  });
});

test('#3989: ist das uebliche Vorzeichen offen, fragt der Dialog danach und speichert die Antwort', async () => {
  await withBudget({ entries: [], answers: MAPPINGS, write: IMPORTED }, async (page) => {
    const panel = await importFile(page, 'Date;Text;Out\n2026-10-13;Kauf;3,50\n2026-10-14;zurueck;-5,00\n2026-10-15;zurueck;-6,00\n');
    assert.equal(panel.querySelector('#bi-debitSign'), null, 'ohne Spalte keine Frage');
    set(panel, 'bi-debit', '2');
    await page.tap('#bi-submit');
    assert.equal(writes(page).length, 0);
    assert.match(reasonOf(panel), /importSign/);
    assert.match(String(panel.querySelector('.budget-import__body')?.textContent), /importSignHint/, 'das Feld sagt, was das andere Vorzeichen heisst');
    set(panel, 'bi-debitSign', '1');
    await page.tap('#bi-submit');
    const [, , body] = writes(page)[0];
    assert.deepEqual(body.rows.map((/** @type {any} */ r) => r.amount), [-3.5, 5, 6]);
    assert.deepEqual([body.mapping.debitSign, body.mapping.assumed], [1, []]);
  });
});

/** Two hits for "miete" in two months, one entry that is none. */
const SEARCHED = [MIETE, GEHALT, entryRow({ id: 5, title: 'Miete', amount: -900, category: 'housing', date: '2026-09-05' })];
/** More of October than fits, none of it a hit. */
const LONG_MONTH = [11, 12, 13].map((id) => entryRow({ id, title: 'Brot', amount: -3, category: 'food', date: '2026-10-07' }));

test('#1505: a search that failed leaves the month where it is, and a new visit starts without the old search', async () => {
  let fail = true;
  const budget = (/** @type {string} */ path) => {
    const url = new URL(path, 'http://x');
    if (url.searchParams.get('q') == null) return { data: structuredClone(SEARCHED.filter((e) => String(e.date).startsWith(url.searchParams.get('month') ?? ''))) };
    if (fail) throw Object.assign(new Error('offline'), { status: 500 });
    return { data: structuredClone(SEARCHED.filter((e) => e.title === 'Miete')), meta: { truncated: false } };
  };
  await withBudget({ entries: SEARCHED, answers: { '/budget': budget } }, async (page) => {
    const monthStands = () => !hiddenOf(page.container, '#budget-prev') && !hiddenOf(page.container, '.budget-overview__aside');
    const search = () => /** @type {any} */ (page.container.querySelector('#budget-ledger-search'));
    await typeSearch(search(), 'miete');
    assert.ok(page.state.ledgerError, 'precondition: the search failed');
    assert.equal(monthStands(), true, 'the month is loaded and right');
    fail = false;
    await typeSearch(search(), 'mietE');
    assert.equal(monthStands(), false, 'precondition: now there are hits');
    await page.reenter();
    await page.quiet();
    assert.equal(monthStands(), true);
    assert.equal(page.state.ledgerQuery, '');
    assert.equal(page.container.querySelectorAll('.budget-entry').length, 2, 'the month, not the hits');
  });
});

test('#1505: the hits of all months stand without the stepper and the figures of one month', async () => {
  await withBudget({ entries: SEARCHED }, async (page) => {
    const el = (/** @type {string} */ sel) => /** @type {any} */ (page.container.querySelector(sel));
    const scope = () => ({
      stepper: ['#budget-prev', '#budget-next', '#budget-label'].map((sel) => !el(sel).hidden),
      note: el('#budget-period-note').hidden ? '' : el('#budget-period-note').textContent,
      figures: el('.budget-overview__aside')?.hidden === false,
    });
    const month = { stepper: [true, true, true], note: '', figures: true };
    const all = { stepper: [false, false, false], note: 'budget.periodNoteSearch', figures: false };
    assert.deepEqual(scope(), month);
    const input = el('#budget-ledger-search');
    await typeSearch(input, 'miete');
    assert.deepEqual(scope(), all);
    assert.equal(el('#budget-ledger-search'), input, 'the field is not rebuilt under the cursor');
    page.door.renderBodyForTest(page.container);
    assert.deepEqual(scope(), all, 'a redraw keeps it');
    await page.tap('[data-tab-id="plan"]');
    assert.deepEqual(scope().stepper, month.stepper, 'the plan has its month');
    await page.tap('[data-tab-id="budget"]');
    assert.deepEqual(scope(), all);
    await typeSearch(el('#budget-ledger-search'), '');
    assert.deepEqual(scope(), month);
  });
});

test('#1505: the search field stays where it is when the figures above it go and come back', async () => {
  await withBudget({ entries: [...SEARCHED, ...LONG_MONTH] }, async (page) => {
    const el = (/** @type {string} */ sel) => /** @type {any} */ (page.container.querySelector(sel));
    const panel = el('.budget-tab-panel--budget');
    const input = el('#budget-ledger-search');
    // The figures are 320 high; the panel scrolls as far as its content is long, a browser clamps the rest.
    const above = () => (el('.budget-overview__aside').hidden ? 100 : 420);
    let scrolled = 320;
    Object.defineProperty(panel, 'scrollTop', {
      configurable: true,
      get: () => scrolled,
      set: (/** @type {number} */ to) => { scrolled = Math.max(0, Math.min(to, above() + panel.querySelectorAll('.budget-entry').length * 100 - 600)); },
    });
    input.getBoundingClientRect = () => ({ top: above() - scrolled });
    const before = input.getBoundingClientRect().top;
    await typeSearch(input, 'miete');
    assert.equal(input.getBoundingClientRect().top, before);
    await typeSearch(input, '');
    assert.equal(input.getBoundingClientRect().top, before);
  });
});

test('#4233: a group with history says why it cannot be deleted and what to do instead', async () => {
  const refuse = () => { throw Object.assign(new Error('kept'), { status: 409, data: { reason: 'split_group_has_history' } }); };
  await withBudget({ entries: [], ...mitAufteilung(), write: refuse }, async (page) => {
    await page.quiet();
    const before = page.asked.length;
    await (await gruppeTat()).deleteGroup(1);
    await settle(20);
    // Someone else's expense is why the group stays: the page reads it again.
    assert.ok(page.asked.slice(before).some((a) => /^\/split-expenses\/groups(\?|$)/.test(a)), 'the groups are read again');
    const [sentence, type, duration] = /** @type {[string, string, number]} */ (page.toasts.at(-1));
    assert.deepEqual([page.toasts.length, sentence, type], [1, 'splitExpenses.deleteGroupHasHistory', 'warning']);
    assert.ok(duration >= 8000, 'two sentences need longer than the usual three seconds');
  });
});
