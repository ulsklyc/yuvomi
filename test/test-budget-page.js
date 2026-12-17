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
import { readFileSync } from 'node:fs';
import { withBudget, renderBudget, entryRow, accountRow, deferred, settle, pristineBudgetMod, typeSearch } from './budget-harness.js';
import { stylesheet, token, elementOf, px, PHONE, DESKTOP, at } from './css-cascade.js';
import { PlainEvent } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */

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

/**
 * Die Leisten, die eine Seite gezeichnet hat: jede Wahl (Sicht oder Wert) und jede
 * Sammelgruppe.
 * @param {FakeEl} root
 */
const barsOf = (root) => [...root.querySelectorAll('[role="tablist"], [role="radiogroup"]')];

/**
 * Pfeil nach rechts auf dem gewaehlten Eintrag einer Leiste; liefert, welcher Eintrag
 * danach gewaehlt ist (aria-selected bei einer Sicht, aria-checked bei einem Wert).
 * @param {FakeEl} bar
 */
async function arrowRight(bar) {
  const items = [...bar.querySelectorAll('[role="tab"], [role="radio"]')];
  const attr = bar.getAttribute('role') === 'tablist' ? 'aria-selected' : 'aria-checked';
  const chosen = () => items.findIndex((i) => i.getAttribute(attr) === 'true');
  const before = chosen();
  const from = items[before] ?? items[0];
  bar.dispatchEvent(new PlainEvent('keydown', { key: 'ArrowRight', target: from, bubbles: true, preventDefault() {} }));
  await settle(20);
  return { before, after: chosen(), count: items.length };
}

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
    assert.ok(seen.length >= 3, `zu wenige Leisten gesehen: ${seen}`);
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
 * gibt jeden Text aus t() als seinen Key zurueck; was sonst sichtbar steht,
 * muss eine Zahl, ein Betrag, ein Datum, ein Monatsname aus Intl oder eine
 * Angabe der Fixture sein. Ein hartkodiertes Wort faellt in JEDEM Reiter auf. */
const LITERAL_LOAN = {
  id: 1, title: 'Autokredit', borrower: 'Sparkasse', total_amount: 1200, installment_count: 12, start_month: '2026-01', status: 'active',
  currency: 'EUR', direction: 'borrowed', paid_count: 1, paid_amount: 100, remaining_amount: 1100, remaining_installments: 11,
  payments: [{ id: 5, installment_number: 1, paid_date: '2026-10-01', amount: 100 }],
};
const LITERAL_PLANS = { plans: [{ category: 'housing', planned: 1000, actual: 950, ratio: 0.95, over: false, remaining: 50 }], savings: { goal: 500, actual: 1450, ratio: 2.9 }, isCurrentMonth: true };
const LITERAL_STATS = {
  range: 'month', from: '2026-10-01', to: '2026-10-31',
  totals: { income: 2400, expenses: -950 },
  series: Array.from({ length: 31 }, (_, i) => ({ period: `2026-10-${String(i + 1).padStart(2, '0')}`, income: i === 0 ? 2400 : 0, expenses: i === 4 ? -950 : 0 })),
  byCategory: [{ category: 'housing', income: 0, expenses: -950 }, { category: 'Erwerbseinkommen', income: 2400, expenses: 0 }],
};
/** Was die Fixture selbst mitbringt: Titel, Namen, Partner. */
const FIXTURE_WORDS = new Set(['Miete', 'Gehalt', 'Tanken', 'Clara', 'Girokonto', 'Autokredit', 'Sparkasse']);
/** Monatsnamen kommen aus Intl (formatDate), nicht aus dem Quelltext. */
const INTL_MONTHS = new Set(['long', 'short'].flatMap((month) => Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat('de-DE', { month: /** @type {'long' | 'short'} */ (month) }).format(new Date(2026, i, 15)).replace(/\.$/, ''))));

/** @param {any} node @param {string[]} [out] */
const visibleTexts = (node, out = []) => {
  for (const child of node.childNodes ?? []) {
    if (child.nodeType === 3) { const text = String(child.textContent).trim(); if (text) out.push(text); } else if (child.nodeType === 1) visibleTexts(child, out);
  }
  return out;
};

/** Der Rest eines Textes, wenn Keys, Zahlen, Betraege, Daten, Intl-Monate und Fixture-Angaben fort sind. */
const literalRest = (/** @type {string} */ text) => text
  .replace(/\b[a-z][A-Za-z]*(?:\.[A-Za-z_][\w]*)+(?:\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})?/g, ' ')
  .replace(/\d{4}-\d{2}-\d{2}/g, ' ')
  .replace(/[+\-−]?\d[\d.,]*\s?(?:€|%)?/g, ' ')
  .split(/[\s·:;,.()<>/+\-−€%|]+/)
  .filter((word) => word && !FIXTURE_WORDS.has(word) && !INTL_MONTHS.has(word))
  .join(' ');

test('keine Literale: jeder Reiter zeigt nur, was t(), Intl oder die Daten liefern (Hard Constraints)', async () => {
  const entries = [MIETE, GEHALT, TANKEN];
  const answers = {
    '/budget/loans': { data: { loans: [LITERAL_LOAN], summary: { active_count: 1, remaining_principal: 1100, remaining_installments: 11, paid_amount: 100 } } },
    '/budget/plans': { data: LITERAL_PLANS },
    '/budget/stats': { data: LITERAL_STATS },
  };
  /** @type {Record<string, string[]>} */
  const found = {};
  for (const tab of TABS) {
    await withBudget({ tab, entries, accounts: [accountRow({ id: 4, name: 'Girokonto' })], answers }, async (page) => {
      const texts = visibleTexts(page.doc.body);
      assert.ok(texts.length > 10, `${tab}: Vorbedingung - der Reiter steht`);
      const rest = texts.map(literalRest).filter(Boolean);
      if (rest.length) found[tab] = rest;
    });
  }
  assert.deepEqual(found, {}, 'sichtbarer Text ohne t(): ein Wort im Quelltext statt eines Locale-Keys');
});

test('keine Literale: der Vergleich mit dem Vormonat spricht ueber den Key, nicht ueber ein " vs. " im Template', async () => {
  await withBudget({ entries: [MIETE, GEHALT, MIETE_SEP_LITERAL] }, async (page) => {
    const trends = visibleTexts(page.container).filter((text) => text.startsWith('budget.trendDelta'));
    assert.ok(trends.length >= 1, 'die Trendzeile steht');
    for (const text of trends) assert.match(text, /^budget\.trendDelta\{"amount":"[^"]+","month":"[^"]+"\}$/, 'Betrag und Monat sind Parameter des Keys');
  });
});
const MIETE_SEP_LITERAL = entryRow({ id: 5, title: 'Miete', amount: -900, category: 'housing', date: '2026-09-05' });
