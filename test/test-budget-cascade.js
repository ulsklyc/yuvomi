/**
 * Tests: was das Stylesheet am gezeichneten Budget ausrechnet - Bahn, Scrollport, Flaechen, Ziffern, Rot (R8, Phase 4).
 * Modul: public/styles/budget.css und panel.css an den Reitern aus public/pages/budget/
 *        ueber test/budget-harness.js, ausgerechnet von test/css-cascade.js
 *
 * WARUM: Diese Zusagen standen als Regex auf den Regeltext in test-budget-ui.js. Dort galt eine Regel
 * als eingehalten, wenn sie im Blatt STAND - ob sie das gezeichnete Element trifft und gewinnt, blieb offen.
 *
 * GRENZE: Layout gibt es nicht. Dass die Bahn 1124px misst, zeigt die Sichtpruefung (test:document-guards).
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-budget-cascade.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBudget, entryRow, accountRow, settle } from './budget-harness.js';
import { stylesheet, token, DESKTOP, PHONE } from './css-cascade.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {Awaited<ReturnType<typeof import('./budget-harness.js').renderBudget>>} Page */
/** @typedef {import('./budget-harness.js').BudgetRenderOptions} Options */

/** Die Blaetter der Seite in Ladereihenfolge (public/index.html, dann das Seitenblatt). */
const css = stylesheet('../public/styles/budget.css', ['list-row.css', 'layout.css', 'panel.css', 'typography.css', 'budget.css'].map((f) => `@import url('/styles/${f}');`).join('\n'));

const breite = (/** @type {typeof PHONE} */ env, /** @type {number} */ w) => ({ ...env, containers: { 'budget-page': w, 'modal-body': w } });
const HANDY = breite(PHONE, 390);
/** Knapp unter und genau auf der Grenze zur Zweispalte. */
const EINSPALTIG = breite(DESKTOP, 959);
const ZWEISPALTIG = breite(DESKTOP, 960);
const JEDE = /** @type {const} */ ([['Telefon', HANDY], ['schmal', EINSPALTIG], ['breit', ZWEISPALTIG], ['niedrig', { ...ZWEISPALTIG, viewportHeight: 480 }]]);

const EINTRAEGE = [
  entryRow({ id: 1, title: 'Miete', amount: -950, category: 'housing', date: '2026-10-05', account_id: 1 }),
  entryRow({ id: 2, title: 'Gehalt', amount: 2400, category: 'Erwerbseinkommen', date: '2026-10-01', account_id: 1 }),
  entryRow({ id: 3, title: 'Einkauf', amount: -40, category: 'food', date: '2026-10-03' }),
  entryRow({ id: 4, title: 'Strom', amount: -60, category: 'housing', date: '2026-10-28' }),
  entryRow({ id: 5, title: 'Miete', amount: -900, category: 'housing', date: '2026-09-05' }),
];
const KONTEN = [accountRow({ id: 1, name: 'Giro', current_balance: 1200, starting_balance: 100, color: '#123456' }), accountRow({ id: 2, name: 'Dispo', current_balance: -500, color: '#654321' })];
const DARLEHEN = {
  id: 1, title: 'Autokredit', borrower: 'Sparkasse', total_amount: 1200, installment_count: 12, start_month: '2026-01', status: 'active',
  currency: 'EUR', direction: 'borrowed', paid_count: 1, paid_amount: 100, remaining_amount: 1100, remaining_installments: 11,
  payments: [{ id: 5, installment_number: 1, paid_date: '2026-10-01', amount: 100 }],
};
const PLAENE = { plans: [{ category: 'food', planned: 30, actual: 40, ratio: 40 / 30, remaining: -10, over: true }, { category: 'housing', planned: 1200, actual: 950, ratio: 950 / 1200, remaining: 250, over: false }],
  savings: { planned: 200, actual: 120, ratio: 0.6, met: false }, isCurrentMonth: true };
const STATS = { data: { range: 'month', from: '2026-10-01', to: '2026-10-31', plans: null, totals: { income: 2400, expenses: -1050 },
  series: Array.from({ length: 31 }, (_, i) => ({ period: `2026-10-${String(i + 1).padStart(2, '0')}`, income: i ? 0 : 2400, expenses: i === 4 ? -1050 : 0 })),
  byCategory: [{ category: 'housing', income: 0, expenses: -950 }, { category: 'food', income: 0, expenses: -100 }, { category: 'Erwerbseinkommen', income: 2400, expenses: 0 }],
  comparison: { income: 2000, expenses: -800 } } };
/** Jeder eigene Reiter des Budgets mit Daten. @param {string} tab @param {(page: Page) => unknown} fn @param {Options} [mehr] */
const reiter = (tab, fn, mehr = {}) => withBudget({
  tab, entries: EINTRAEGE, accounts: KONTEN, ...mehr,
  answers: { '/budget/loans': { data: { loans: [DARLEHEN], summary: { active_count: 1, remaining_principal: 1100, remaining_installments: 11, paid_amount: 100 } } }, '/budget/plans': { data: PLAENE }, '/budget/stats': STATS, ...mehr.answers },
}, (page) => {
  assert.ok(!page.container.querySelector('.load-error, [data-load-error]'), `${tab}: der Reiter zeigt einen Ladefehler, die Messung saehe nur ihn`);
  return fn(page);
});
/** Die eigenen Reiter. Abos und Aufteilung misst test:budget-embedded-tabs. */
const REITER = ['budget', 'plan', 'loans', 'accounts', 'reports'];
const q = (/** @type {Page} */ page, /** @type {string} */ sel) => {
  const el = /** @type {FakeEl | null} */ (page.container.querySelector(sel));
  assert.ok(el, `${sel} fehlt`);
  return el;
};
const alle = (/** @type {Page} */ page, /** @type {string} */ sel = '*') => /** @type {FakeEl[]} */ ([...page.container.querySelectorAll(sel)]);
const name = (/** @type {FakeEl} */ el) => `<${el.tag} class="${el.className}">`;
/** Der Wert, den ein Element erbt, wenn es selbst keinen hat. */
const geerbt = (/** @type {FakeEl} */ el, /** @type {string} */ prop, /** @type {any} */ env) => {
  for (let n = /** @type {any} */ (el); n && n.tag !== '#root'; n = n.parentElement) {
    const wert = css.value(n, prop, { env });
    if (wert && wert !== 'inherit') return wert;
  }
  return null;
};
/** Die Bahn: Lesemass, Abstand, Seitenspalte - ausgerechnet an der Seite. */
const bahn = (/** @type {Page} */ page, /** @type {any} */ env) => css.value(q(page, '.budget-page'), '--budget-lane', { env });

test('Kopf und jeder eigene Reiter enden an derselben Bahn und beginnen an derselben Kante', async () => {
  for (const tab of REITER) {
    await reiter(tab, (page) => {
      const lane = bahn(page, ZWEISPALTIG);
      assert.match(String(lane), /^calc\(/, 'die Bahn steht an der Seite, damit auch der Kopf sie liest');
      assert.equal(css.value(q(page, '.page-toolbar'), '--page-measure', { env: ZWEISPALTIG }), lane, `${tab}: der Kopf endet an der Bahn`);
      const panel = q(page, '.budget-tab-panel');
      assert.equal(css.value(panel, 'max-width', { env: ZWEISPALTIG }), null, `${tab}: ein gekappter Scrollport liesse das Mausrad rechts davon ins Leere greifen`);
      const kinder = /** @type {FakeEl[]} */ ([...panel.children]);
      assert.ok(kinder.length > 0, `${tab}: das Panel ist gezeichnet`);
      for (const el of kinder) assert.equal(css.value(el, 'max-width', { env: ZWEISPALTIG }), lane, `${tab}: ${name(el)} endet an der Bahn`);
      for (const el of [panel, ...kinder]) {
        for (const [wo, env] of JEDE) {
          for (const prop of ['margin-inline', 'margin-inline-start', 'margin-left', 'margin']) assert.doesNotMatch(String(css.value(el, prop, { env })), /\bauto\b/, `${tab}, ${wo}: ${name(el)} ist zentriert`);
        }
      }
    });
  }
});

test('Uebersicht und Plan: ab 960px Container stehen Liste und Seitenspalte nebeneinander, darunter untereinander', async () => {
  for (const [tab, raster, links, rechts] of [['budget', '.budget-overview', '.budget-list-section', '.budget-overview__aside'], ['plan', '#budget-plan-body', '.budget-plan__section', '.budget-plan-savings']]) {
    await reiter(tab, (page) => {
      const el = q(page, raster);
      assert.equal(css.value(el, 'display', { env: ZWEISPALTIG }), 'grid', tab);
      for (const env of [HANDY, EINSPALTIG]) assert.notEqual(css.value(el, 'display', { env }), 'grid', `${tab}: schmal eine Spalte`);
      const lesemass = css.resolve('var(--page-measure, var(--layout-reading))', el, { env: ZWEISPALTIG });
      const spalten = String(css.value(el, 'grid-template-columns', { env: ZWEISPALTIG }));
      assert.ok(spalten.startsWith(`minmax(0, ${lesemass})`), `${tab}: links das Lesemass (${spalten})`);
      assert.ok(spalten.endsWith(`${css.value(q(page, '.budget-page'), '--budget-rail-max', { env: ZWEISPALTIG })} )`), `${tab}: rechts die Seitenspalte bis zu ihrem Hoechstmass (${spalten})`);
      const spalte = (/** @type {string} */ sel) => css.value(q(page, sel), 'grid-column', { env: ZWEISPALTIG });
      assert.deepEqual([spalte(links), spalte(rechts)], ['1', '2'], tab);
    });
  }
  await reiter('budget', (page) => {
    const folge = alle(page);
    assert.ok(folge.indexOf(q(page, '.budget-overview__aside')) < folge.indexOf(q(page, '.budget-list-section')),
      'einspaltig bleibt die Lese- und Tab-Reihenfolge Bilanz, Kategorien, Buchungen');
  });
});

test('Die Seitenspalte haftet nur, solange sie in den Scrollport passt', async () => {
  /** @type {Array<{ cb: () => void, aus: boolean, ziele: unknown[] }>} */
  const beobachter = [];
  const ResizeObserver = class {
    constructor(/** @type {() => void} */ cb) { this.eintrag = { cb, aus: false, ziele: /** @type {unknown[]} */ ([]) }; beobachter.push(this.eintrag); }
    observe(/** @type {unknown} */ el) { this.eintrag.ziele.push(el); }
    unobserve() {}
    disconnect() { this.eintrag.aus = true; }
  };
  await reiter('budget', async (page) => {
    const aside = /** @type {any} */ (q(page, '.budget-overview__aside'));
    const panel = /** @type {any} */ (q(page, '.budget-tab-panel--budget'));
    const meiner = beobachter.find((b) => b.ziele.includes(aside));
    assert.ok(meiner, 'niemand misst die Seitenspalte');
    // Mit `state`: sonst merkt sich die Kaskade den ersten Wert je Element und saehe den Klassenwechsel nicht.
    const haftet = () => css.value(aside, 'position', { env: ZWEISPALTIG, state: new Map() }) === 'sticky';
    for (const [hoch, passt] of /** @type {const} */ ([[600, true], [601, false], [599, true]])) {
      Object.defineProperty(aside, 'offsetHeight', { configurable: true, value: hoch });
      Object.defineProperty(panel, 'clientHeight', { configurable: true, value: 600 });
      meiner.cb();
      assert.equal(haftet(), passt, `Spalte ${hoch}px in 600px: eine hoehere haftende Spalte zeigte ihr Ende erst am Listenende`);
    }
    await page.tap('#budget-expenses-only');
    await settle(10);
    assert.equal(meiner.aus, true, 'das Neuzeichnen trennt den alten Beobachter');
    assert.equal(beobachter.filter((b) => !b.aus && b.ziele.some((el) => String(/** @type {any} */ (el).className).includes('budget-overview__aside'))).length, 1, 'und haengt genau einen neuen');
  }, { globals: { ResizeObserver } });
});

// #904 und Critique 2026-09-25: erst clippte das Panel (die Liste war auf kurzen Fenstern
// unerreichbar), dann scrollte die Liste in einem 220px-Guckloch neben dem scrollenden Panel.
test('Jeder eigene Reiter hat EINEN Scrollport, sein Panel; die Buchungsliste waechst mit ihrem Inhalt', async () => {
  for (const tab of REITER) {
    await reiter(tab, (page) => {
      const panel = q(page, '.budget-tab-panel');
      const polster = css.value(panel, 'padding-block-start', { env: HANDY });
      assert.ok(polster && polster !== '0', 'das Panel traegt das Polster');
      for (const [wo, env] of JEDE) {
        // `overflow` zerlegt die Kaskade nicht in seine Langformen: die Kurzform darf gar nicht erst dastehen.
        assert.deepEqual([css.value(panel, 'overflow-y', { env }), css.value(panel, 'overflow', { env })], ['auto', null], `${tab}, ${wo}: ein clippendes Panel macht die Liste unerreichbar`);
        assert.equal(css.value(panel, 'padding-block-start', { env }), polster, `${tab}, ${wo}: ein Polster fuer alle`);
      }
      assert.ok(panel.classList.contains('page-scrollport'));
      assert.equal(alle(page, '#budget-body .page-scrollport').length, 1, `${tab}: niemand sonst nennt sich Scrollport`);
    });
  }
  await reiter('budget', (page) => {
    for (const sel of ['.budget-list', '.budget-list-section']) {
      for (const [wo, env] of JEDE) {
        const el = q(page, sel);
        for (const prop of ['overflow', 'overflow-y', 'overflow-block']) assert.doesNotMatch(String(css.value(el, prop, { env })), /auto|scroll/, `${sel}, ${wo}: ein zweiter Scroller neben dem Panel`);
        for (const prop of ['height', 'min-height', 'max-height', 'block-size', 'min-block-size', 'max-block-size', 'flex-grow']) assert.ok([null, 'auto', 'none', '0'].includes(css.value(el, prop, { env })), `${sel}, ${wo}: ${prop}`);
      }
    }
  });
});

test('Darlehen und Konten: eine Spalte auf dem Lesemass; die Konten sind Zeilen EINES Traegers, getrennt durch eine Linie', async () => {
  for (const [tab, sel] of [['loans', '.budget-loans'], ['accounts', '.budget-accounts']]) {
    await reiter(tab, (page) => {
      const el = q(page, sel);
      for (const [wo, env] of JEDE) {
        assert.equal(css.value(el, 'max-inline-size', { env }), css.resolve('var(--page-measure, var(--layout-reading))', el, { env }), `${sel}, ${wo}`);
        assert.equal(css.value(el, 'grid-template-columns', { env }), null, `${sel}, ${wo}: keine Seitenspalte`);
      }
    });
  }
  await reiter('accounts', (page) => {
    const liste = q(page, '.budget-accounts__list');
    const [erste, zweite] = alle(page, '.budget-accounts__list > *');
    for (const [wo, env] of JEDE) {
      const v = (/** @type {FakeEl} */ el, /** @type {string} */ prop) => css.value(el, prop, { env });
      assert.deepEqual([v(liste, 'flex-direction'), v(liste, 'overflow'), v(liste, 'gap'), v(liste, 'grid-template-columns')], ['column', 'hidden', null, null], `${wo}: keine Kartenspalten - sie brachen die Namen mitten im Wort`);
      assert.equal(v(liste, 'background-color'), token('--color-surface'), wo);
      assert.equal(v(zweite, 'border-top'), `1px solid ${token('--color-border-subtle')}`, `${wo}: die Linie trennt`);
      assert.equal(v(erste, 'border-top'), null, `${wo}: ueber der ersten Zeile keine`);
      for (const zeile of [erste, zweite]) for (const prop of ['background-color', 'box-shadow', 'border-radius']) assert.ok([null, 'none', '0', 'transparent'].includes(v(zeile, prop)), `${wo}: die Zeile ist flaechenlos (${prop})`);
    }
  });
});

test('Arbeitsflaechen sind opak: kein gezeichnetes Element eines Reiters traegt Glas', async () => {
  const glas = ['--glass-bg-card', '--glass-bg-elevated', '--glass-shadow-sm', '--glass-shadow-md', '--glass-shadow-lg'].map(token);
  assert.ok(glas.every((g) => g && !g.startsWith('var(')), 'Vorbedingung: die Glas-Tokens gibt es');
  for (const tab of REITER) {
    await reiter(tab, (page) => {
      const el = alle(page, '#budget-body *').filter((e) => !e.closest('[popover]'));
      assert.ok(el.length > 20, `${tab}: der Reiter ist gezeichnet`);
      const mit = el.filter((e) => ['background', 'background-color', 'background-image', 'box-shadow'].some((prop) => glas.some((g) => String(css.value(e, prop, { env: ZWEISPALTIG })).includes(g))));
      assert.deepEqual([...new Set(mit.map(name))], [], `${tab}: Glas gehoert den Overlays`);
    });
  }
});

// Das Abo-Monogramm zog Schrift UND Flaeche aus derselben Markenfarbe: gemessen bis hinunter auf
// 1,83:1, und kein Nutzer konnte das umgehen. Eine der beiden Seiten kommt aus einem Token.
test('Kein Kontrast haengt an der Datenlage: eine Datenfarbe steht nie zugleich in Schrift und Flaeche', async () => {
  let gemessen = 0;
  for (const tab of REITER) {
    await reiter(tab, (page) => {
      for (const traeger of alle(page, '[style]')) {
        const eigene = [...String(traeger.getAttribute('style')).matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].filter(([, , wert]) => /#|rgb|var\(--chart/.test(wert)).map(([, prop]) => prop);
        for (const el of [traeger, .../** @type {FakeEl[]} */ ([...traeger.querySelectorAll('*')])]) {
          for (const prop of eigene) {
            const farbe = String(css.value(el, prop, { env: ZWEISPALTIG }));
            gemessen += 1;
            const beide = ['color', 'background', 'background-color'].map((p) => String(css.value(el, p, { env: ZWEISPALTIG })).includes(farbe));
            assert.ok(!(beide[0] && (beide[1] || beide[2])), `${tab}: ${name(el)} zieht ${prop} fuer Schrift und Flaeche`);
          }
        }
      }
    });
  }
  assert.ok(gemessen > 10, `nur ${gemessen} Datenfarben gesehen - der Fall misst nichts`);
});

// `font-variant-numeric` erbt: es zaehlt, was am Betrag ankommt. Gefunden werden die Betraege am
// Text (Waehrungszeichen), nicht an einer Liste von Klassen.
test('Jeder gezeichnete Betrag steht in gleich breiten Ziffern', async () => {
  // Bekannte Luecken: der Kopf des Kontoauszugs samt seinem Zaehlsatz (Budget PR 2c) und der Satz unter dem Sparziel.
  // Schliesst sich eine, wird ihr Eintrag rot und faellt hier heraus.
  const bekannt = ['budget-list-header__filter', 'budget-list-search__status', 'budget-plan-savings__status'];
  /** @type {Set<string>} */
  const ohne = new Set();
  let gesehen = 0;
  const lesen = (/** @type {Page} */ page) => {
    for (const el of alle(page)) {
      const eigen = [...el.childNodes].filter((n) => /** @type {any} */ (n).nodeType === 3).map((n) => n.textContent).join('');
      if (!/\d[\s\u00a0]?€|€[\s\u00a0]?\d/.test(eigen) || el.closest('svg, .sr-only')) continue;
      gesehen += 1;
      if (geerbt(el, 'font-variant-numeric', ZWEISPALTIG) !== 'tabular-nums') ohne.add(String(el.closest('[class]')?.className).split(' ')[0]);
    }
  };
  for (const tab of REITER) await reiter(tab, lesen);
  await reiter('accounts', async (page) => {
    await page.tap('.budget-account__main[data-drill="1"]');
    page.details[0].actions.find((/** @type {any} */ a) => a.id === 'budget-account-read-statement').onClick();
    await settle(20);
    lesen(page);
  });
  assert.ok(gesehen > 25, `nur ${gesehen} Betraege gesehen`);
  assert.deepEqual([...ohne].sort(), bekannt, 'Betraege ohne tabular-nums');
});

test('Rot steht nur an einer Warnung, nie an der Ausgabe selbst', async () => {
  const rot = token('--color-danger');
  /** @type {Set<string>} */
  const rote = new Set();
  for (const tab of REITER) {
    await reiter(tab, (page) => {
      for (const el of alle(page, '#budget-body *')) {
        const hier = ['color', 'background-color', 'stroke', 'fill', 'border-color'].some((prop) => css.value(el, prop, { env: ZWEISPALTIG }) === rot) || [el.getAttribute('stroke'), el.getAttribute('fill')].includes('var(--color-danger)');
        if (hier && !el.closest('[popover]')) {
          // Den Zustand nennt das Element oder ein Traeger ueber ihm (die Fusszeile im ueberschrittenen Plan).
          let kette = '';
          for (let n = /** @type {any} */ (el); n && n.id !== 'budget-body'; n = n.parentElement) kette += `${n.className} `;
          rote.add(kette);
        }
      }
    });
  }
  assert.ok(rote.size >= 2, `Vorbedingung: der ueberschrittene Plan und das Minus auf dem Konto stehen rot (${[...rote].join(', ')})`);
  for (const klasse of rote) {
    assert.doesNotMatch(klasse, /amount--expenses|bar-row[^ ]*--expenses/, `${klasse}: eine Ausgabe ist keine Warnung`);
    assert.match(klasse, /-(?:negative|over|overdue|danger)\b/, `${klasse}: rot ohne Warnzustand`);
  }
});

test('Kategoriebalken: der Fokusring liegt innen, und die Hover-Flaeche weicht dem gedrueckten Zustand und dem Finger', async () => {
  await reiter('budget', (page) => {
    const [balken, gewaehlt] = alle(page, 'button.budget-bar-row');
    gewaehlt.classList.add('is-category-selected');
    // Die Zeilen liegen in einer Karte, die abschneidet: ein Ring nach aussen waere an allen vier Seiten weg (#1728).
    assert.equal(css.value(/** @type {FakeEl} */ (balken.closest('.budget-chart-block__rows')), 'overflow', { env: DESKTOP }), 'hidden');
    const in_ = (/** @type {FakeEl} */ el, /** @type {string[]} */ zustand) => new Map([[el, new Set(zustand)]]);
    assert.equal(css.value(balken, 'outline-offset', { env: ZWEISPALTIG, state: in_(balken, ['focus-visible']) }), token('--focus-ring-offset-inset'));
    const flaeche = (/** @type {FakeEl} */ el, /** @type {any} */ env, /** @type {string[]} */ zustand) => css.value(el, 'background-color', { env, state: in_(el, zustand) });
    assert.equal(flaeche(balken, ZWEISPALTIG, ['hover']), token('--color-surface-hover'), 'am Zeiger laedt der Balken ein');
    assert.equal(flaeche(balken, HANDY, ['hover']), flaeche(balken, HANDY, []), 'am Finger klebt :hover nach dem Tipp - es saehe aus wie "noch gedrueckt"');
    assert.equal(flaeche(gewaehlt, ZWEISPALTIG, ['hover']), flaeche(gewaehlt, ZWEISPALTIG, []), 'der Zeiger loescht den gedrueckten Zustand nicht');
    assert.notEqual(flaeche(gewaehlt, ZWEISPALTIG, []), flaeche(balken, ZWEISPALTIG, []));
  });
});

test('Kennzahlen am Telefon: der Saldo steht als flache Zeile vor seiner Herleitung; der Vormonat bleibt auf jeder Breite sichtbar', async () => {
  await reiter('budget', (page) => {
    const saldo = q(page, '.budget-overview .metric-grid > .budget-balance-card');
    const raster = /** @type {FakeEl} */ (saldo.parentElement);
    const v = (/** @type {FakeEl} */ el, /** @type {string} */ prop, /** @type {any} */ env) => css.value(el, prop, { env });
    assert.equal(v(saldo, 'order', HANDY), '-1');
    assert.equal(v(saldo, 'grid-template-areas', HANDY), '"label value" "trend value"');
    assert.equal(v(raster, 'grid-auto-rows', HANDY), 'auto', '1fr zoege die flache Zeile auf Kartenhoehe auf');
    assert.notEqual(v(saldo, 'order', breite({ ...DESKTOP, viewport: 700 }, 700)), '-1', 'am Tablet steht der Saldo an seinem Platz');
    const trends = alle(page, '.metric-card__trend');
    assert.ok(trends.length >= 2, 'Vorbedingung: der Vormonat ist geladen');
    for (const [wo, env] of JEDE) for (const el of trends) assert.notEqual(v(el, 'display', env), 'none', wo);
  });
});

test('Jeder Betrag hat EIN Gewicht: Buchung, Konto und Plan stehen semibold', async () => {
  for (const [tab, sel] of [['budget', '.budget-entry__amount'], ['accounts', '.budget-account__balance'], ['plan', '.budget-plan-row__amounts strong']]) {
    await reiter(tab, (page) => {
      for (const [wo, env] of JEDE) assert.equal(css.value(q(page, sel), 'font-weight', { env }), token('--font-weight-semibold'), `${sel}, ${wo}`);
    });
  }
});

// R19 (Critique 2026-10-16): "Dark-Fortschrittsspur #0F0E0D wirkt wie ein Loch".
test('Fortschrittsbahnen sind Mulden, keine Loecher', async () => {
  for (const [tab, sel] of [['loans', '.budget-loan-card__progress'], ['plan', '.budget-plan-row__track']]) {
    await reiter(tab, (page) => {
      for (const [wo, env] of JEDE) assert.equal(css.value(q(page, sel), 'background-color', { env }), token('--color-fill-well'), `${sel}, ${wo}`);
    });
  }
  // Dieselbe Bahn in der geteilten Kennzahlkarte (panel.css); gezeichnet wird sie in der Gesundheit.
  await reiter('budget', (page) => {
    page.container.insertAdjacentHTML('beforeend', '<div class="metric-card__progress"></div>');
    for (const [wo, env] of JEDE) assert.equal(css.value(q(page, '.metric-card__progress'), 'background-color', { env }), token('--color-fill-well'), `Kennzahlkarte, ${wo}`);
  });
});

// Bei 390px kappte die einzeilige Metazeile fuenf Kategorien ("Freizeit und Unterhal...").
test('Hauptbuch: die Metazeile bricht einmal um, bevor sie kappt; der Plan kappt keinen Kategorienamen', async () => {
  await reiter('budget', (page) => {
    const meta = q(page, '.budget-entry:not(.budget-entry--loan) .budget-entry__meta');
    assert.equal(css.value(meta, '-webkit-line-clamp', { env: HANDY }), '2');
    assert.equal(css.value(meta, 'white-space', { env: HANDY }), 'normal');
  });
  await reiter('plan', (page) => {
    const label = q(page, '.budget-plan-row__label');
    for (const [wo, env] of JEDE) {
      assert.ok([null, 'normal'].includes(css.value(label, 'white-space', { env })), wo);
      assert.notEqual(css.value(label, 'text-overflow', { env }), 'ellipsis', wo);
      assert.equal(css.value(label, 'overflow-wrap', { env }), 'anywhere', wo);
    }
  });
});

// #2084: ein fester Winkel wird in der um 1/Skala verbreiterten Kachel vom scaleX in die Senkrechte
// gestaucht; das Eckwort folgt der Diagonale der Kachel, und die ist nach dem Stauchen 45 Grad.
test('#2084: die Balkenschraffur folgt der Kacheldiagonale, nicht einem festen Winkel', async () => {
  await reiter('budget', (page) => {
    const fuellung = q(page, '.budget-bar-row__fill');
    fuellung.setAttribute('data-texture', 'hatch');
    const bild = String(css.value(fuellung, 'background-image', { env: DESKTOP, state: new Map() }));
    assert.match(bild, /^linear-gradient\(\s*to bottom right,/);
  });
});

test('Leitzahl: je Ort EINE feste Stufe - Kurzzeile Title 1, Seitenspalte Large Title; kleiner nur nach einer Messung (data-fit)', async () => {
  await reiter('budget', (page) => {
    const v = (/** @type {FakeEl} */ el, /** @type {string} */ prop, /** @type {any} */ env) => css.value(el, prop, { env, state: new Map() });
    const kurz = q(page, '.budget-glance--lead .budget-glance__value');
    const karte = q(page, '.metric-card--lead > .metric-card__value');
    const neben = alle(page, '.metric-grid--led > .metric-card:not(.metric-card--lead) > .metric-card__value');
    assert.ok(neben.length >= 2, 'die Reihe hat Nebenzahlen');
    const semibold = token('--font-weight-semibold');
    for (const [wo, env] of JEDE) {
      assert.deepEqual([v(kurz, 'font-size', env), v(kurz, 'font-weight', env), v(kurz, 'white-space', env)], [token('--text-3xl'), semibold, 'nowrap'], `${wo}: die Kurzzeile`);
      assert.deepEqual([v(karte, 'font-size', env), v(karte, 'font-weight', env)], [token(env === HANDY || env === EINSPALTIG ? '--text-3xl' : '--text-4xl'), semibold], `${wo}: die Karte`);
      for (const el of neben) assert.deepEqual([v(el, 'font-size', env), v(el, 'font-weight', env)], [token('--type-card-title'), semibold], `${wo}: EINE Stufe fuer jede Nebenzahl`);
    }
    for (const el of [kurz, karte]) {
      for (const [stufe, groesse] of [['1', '--text-2xl'], ['2', '--text-xl']]) {
        el.setAttribute('data-fit', stufe);
        assert.equal(v(el, 'font-size', HANDY), token(groesse), `${name(el)} data-fit=${stufe}`);
      }
    }
    assert.equal(css.value(q(page, '.budget-glance--lead .budget-glance__flows'), 'flex', { env: HANDY }), '1 0 100%', 'die Nebenwerte bekommen ihre eigene Zeile');
  });
});

// F4.4: gleich breite Spalten (minmax(0, 1fr)) gaben "Umbuchung" 78,5px fuer 80,5px Text.
test('F4.4: der Buchungstyp ist nie schmaler als sein Wort; im schmalen Dialog gibt das Polster nach, nicht die Schrift', async () => {
  await reiter('budget', async (page) => {
    page.door.openBudgetModal({ mode: 'create' });
    const panel = await page.dialog();
    const leiste = /** @type {FakeEl} */ (panel.querySelector('.budget-type-toggle'));
    const [wort] = /** @type {FakeEl[]} */ ([...leiste.querySelectorAll('.segmented__item')]);
    const enge = breite(PHONE, 480);
    const weit = breite(PHONE, 481);
    assert.equal(css.value(leiste, 'grid-auto-columns', { env: weit }), 'minmax(max-content, 1fr)');
    assert.equal(css.value(leiste, 'gap', { env: enge }), token('--space-0h'));
    assert.equal(css.value(wort, 'padding-inline', { env: enge }), token('--space-1h'));
    assert.notEqual(css.value(wort, 'padding-inline', { env: weit }), token('--space-1h'));
    assert.equal(css.value(wort, 'font-size', { env: enge }), css.value(wort, 'font-size', { env: weit }), 'die Schrift bleibt (D8)');
  });
});

// Konten, Abos und Aufteilung trugen je eine eigene Kachel; jetzt EINE Bauform, die Seiten setzen nur die Farbe
// (Abo und Gruppe: test:budget-embedded-tabs).
test('R22 D9: ein Konto beginnt mit der Lead-Kachel: Masse und Toenung aus Tokens, das Zeichen in Textfarbe', async () => {
  await reiter('accounts', (page) => {
    const kachel = q(page, '.budget-account__icon');
    assert.ok(kachel.classList.contains('budget-tile'));
    page.container.insertAdjacentHTML('beforeend', '<span class="budget-tile" style="--tile-color: #123456"></span>');
    const muster = /** @type {FakeEl} */ ([...page.container.querySelectorAll('.budget-tile')].at(-1));
    for (const [wo, env] of JEDE) {
      const v = (/** @type {FakeEl} */ el, /** @type {string} */ prop) => css.value(el, prop, { env });
      assert.deepEqual([v(kachel, 'inline-size'), v(kachel, 'block-size')], [token('--target-md'), token('--target-md')], wo);
      assert.equal(v(kachel, 'color'), token('--color-text-primary'), `${wo}: der Kontrast haengt nicht an der Datenlage`);
      assert.ok(String(v(kachel, 'background')).includes(`#123456 ${token('--tint-surface')}`), `${wo}: die Flaeche ist eine Toenungsstufe der Kontofarbe`);
      for (const prop of ['width', 'height', 'border', 'border-radius', 'background', 'overflow']) assert.equal(v(kachel, prop), v(muster, prop), `${wo}: ${prop} gehoert der Lead-Kachel`);
    }
  });
});

// `Math.max(6, pct)` gab jeder Kategorie unter 6 % denselben Balken: 234,98 und 25,00 Euro sahen gleich aus.
test('ein Kategoriebalken bleibt proportional: kein Boden im Anteil, der Zwerg bleibt als Laenge sichtbar, die Null fehlt', async () => {
  const entries = [1000, 20, 2, 0].map((amount, i) => entryRow({ id: 900 + i, amount: -amount, category: `K${i}`, title: `B${i}` }));
  await withBudget({ tab: 'budget', entries }, (page) => {
    const rows = alle(page, '.budget-chart-block .budget-bar-row');
    const at = (/** @type {number} */ i) => {
      const row = rows.find((r) => String(r.textContent).includes(`K${i}`));
      const fill = /** @type {FakeEl} */ (row?.querySelector('.budget-bar-row__fill'));
      const track = /** @type {FakeEl} */ (fill?.parentElement);
      return fill && { scale: Number(/--bar-scale:([\d.]+)/.exec(String(fill.getAttribute('style')))?.[1]), least: css.value(track, 'min-inline-size', { env: DESKTOP, state: new Map(), pseudo: 'after' }) };
    };
    assert.deepEqual([0, 1, 2].map((i) => at(i)?.scale), [1, 0.02, 0.002]);
    assert.match(String(at(2)?.least), /^calc\(1 \* /, 'sichtbar als Laenge');
    assert.equal(at(3), undefined, 'eine Null bekommt keinen Balken');
  });
});
