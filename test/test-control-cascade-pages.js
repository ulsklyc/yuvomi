/**
 * Tests: Seiten und Koepfe an der Kaskade des gezeichneten Markups (R8, Phase 4), zweiter Teil von test-control-cascade.js.
 * Modul: public/styles/ an den Abzuegen des Seiten-Golden-Masters (test/drawn-masters.js)
 *
 * WARUM: Zielhoehen, Kopfzeilen, Suchfelder, Balken und die Fluchtlinie von Kopf und Spalte standen als Regex auf
 * Regeltext in test-frontend-audit.js. Hier zaehlt der Wert am gezeichneten Element, in jeder Seite, die es traegt.
 *
 * GRENZE: kein Browser. Hoehen, die aus dem Umbruch folgen, sieht nur test:document-guards.
 *
 * Ausfuehren: npm run test:control-cascade
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appCss, candidates, fontSize, live, nameOf, one, snapshot, withShell } from './drawn-app.js';
import { MASTERS, WIDE, drawing, first, len, master, pagesOf, token, val } from './drawn-masters.js';
import { readFileSync } from './read-source.js';
import { markupOf } from './lit-markup.js';
import { DESKTOP, PHONE, at, elementOf, parseHtml } from './css-cascade.js';
import { matchesComplex } from './fake-dom.js';
import { CHART } from '../public/utils/chart.ts';
import { contrastRatio } from '../public/utils/contrast.ts';

/** @typedef {import('./drawn-masters.js').Master} Master */
/** @typedef {typeof PHONE} Env */
/** @typedef {import('./fake-dom.js').FakeElement} El */

// ------------------------------------------------------------------
// Abschnitt "Shared components, module pages": Ziele, Hoehen, Balken, Suche
// ------------------------------------------------------------------

/** Zwei Treffer mit derselben Kette aus Klassen, id und Stil sieht die Kaskade gleich. @param {El} el @returns {string} */
const chain = (el) => [el, ...ancestors(el)].map((x) => `${x.tag}#${x.id}.${x.className}[${x.getAttribute('style') ?? ''}]`).join('<');
/** @param {El} el @returns {El[]} */
function ancestors(el) { const up = []; for (let p = el.parentElement; p; p = p.parentElement) up.push(/** @type {El} */ (p)); return up; }
/** @typedef {(el: El, prop: string, env: Env, pseudo?: string) => string | null} Read */
/** Was `wrong` je Treffer sagt, einmal je Seite und Klasse. @param {string} selector @param {number} least @param {(el: El, read: Read, m: Master) => string | false | null | undefined} wrong @param {{ each?: boolean }} [how] `each` fragt jeden Treffer: fuer Attribute, die die Kaskade nicht sieht */
function offenders(selector, least, wrong, { each = false } = {}) {
  const hits = drawing(selector);
  const count = hits.flatMap(({ els }) => els).length;
  assert.ok(count >= least, `Reichweite: ${selector} (${count})`);
  const asked = new Set();
  const found = new Set();
  for (const { m, css, els } of hits) {
    const state = snapshot();
    /** @type {Read} */
    const read = (el, prop, env, pseudo) => val(css, el, prop, env, { state, pseudo });
    for (const el of els) {
      const key = `${m.page} ${chain(el)}`;
      if (!each && asked.has(key)) continue;
      asked.add(key);
      const what = wrong(el, read, m);
      if (what) found.add(`${m.page}: ${nameOf(el)} ${what}`);
    }
  }
  return [...found].sort();
}
/** Eine Laenge in px; ohne feste Angabe zaehlt die Untergrenze. @param {Read} read @param {El} el @param {'width' | 'height'} side @param {Env} env */
function side(read, el, side, env) {
  const fixed = read(el, side, env);
  const least = read(el, `min-${side}`, env);
  return Math.max(...[fixed, least].map((v) => (v == null || !/^(?:calc|max|min|clamp|[\d.])/.test(v) || /%/.test(v) ? 0 : len(v))));
}

test('am Finger misst jedes geteilte Bedienelement die volle Zielhoehe, in jedem Modul', () => {
  // Ein Modul-Stylesheet unterbot die geteilte Klasse: 30px am Chip der Kontakte, 17px-Zeichen in der Haushaltshilfe.
  for (const [selector, least, wide] of /** @type {[string, number, boolean][]} */ ([
    ['.row-action', 3000, false], ['.sub-tab', 400, false], ['.filter-chip', 1400, false], ['.segmented__item', 400, false],
    ['.cal-toolbar__today, .budget-nav__today, .week-nav__today', 40, false], ['.meal-card__action-btn', 60, true],
  ])) {
    assert.deepEqual(offenders(selector, least, (el, read) => {
      const [height, width] = [side(read, el, 'height', PHONE), side(read, el, 'width', PHONE)];
      // Drei Ausnahmen mit Grund im Blatt: gestreckt neben dem Nachbarn, drei Knoepfe als Reihe, Trefferflaeche im ::before.
      if (selector === '.row-action' && height >= 40 && (el.matches('.row-action--slim, .task-card__inline-action') || el.closest('.document-card__actions'))) return null;
      if (el.classList.contains('kanban-col__action')) return height - 2 * len(read(el, 'inset', PHONE, 'before')) < 48 && 'Trefferflaeche';
      // Mobil liegt "Aktuell" im Budget durchsichtig ueber dem ganzen Monatswert, zwischen zwei vollen Zielen.
      if (el.matches('.budget-nav__today')) return read(el, 'display', PHONE) !== 'none' && (read(el, 'position', PHONE) !== 'absolute' || read(el, 'inset-block', PHONE) !== '0') && 'deckt den Wert nicht';
      // Das Segment misst 44px, sein Kasten legt den Rest der 48 darum.
      const full = el.classList.contains('segmented__item') ? 44 : 48;
      return (height < full || (wide && width < full)) && `${width} x ${height}`;
    }), [], selector);
  }
});

test('Einstellungen: der Weg zurueck steht am Telefon im Kopf, die Brotkrumen erst daneben ab 768px', () => {
  // Der alte Fall verlangte 48px unter 768px von einem Element, das dort gar nicht gezeichnet wird.
  assert.deepEqual(offenders('.settings-breadcrumb', 100, (el, read) => read(el, 'display', PHONE) !== 'none' && 'am Telefon da'), []);
  assert.deepEqual(offenders('.settings-breadcrumb__link', 300, (el, read) => side(read, el, 'height', at(PHONE, { width: 800 })) < 48 && 'unter 48px'), []);
  assert.deepEqual(offenders('.settings-breadcrumb__link', 300, (el, read) => side(read, el, 'height', DESKTOP) !== 40 && 'am Zeiger nicht 40px'), []);
});

test('Essensplan: am Finger stehen die Aktionen der Karte da, in lesbarer Tinte', () => {
  assert.deepEqual(offenders('.meal-card__actions', 80, (el, read) => ![null, '1'].includes(read(el, 'opacity', PHONE)) && 'unsichtbar'), []);
  assert.deepEqual(offenders('.meal-card__action-btn', 60, (el, read) => read(el, 'color', PHONE) !== token('--color-text-secondary') && 'Tinte'), []);
});

test('D8: eine Hoehe je Kopfzeile am Zeiger - 40px fuer Reiter, Listen-Kapseln, Icon-Knoepfe und Suche, am Tablet mit Finger nicht', () => {
  const TABLET = at(PHONE, { width: 1180 });
  for (const [selector, least] of /** @type {[string, number][]} */ ([
    ['.sub-tab', 400], ['.list-tab', 200], ['.list-tab__new', 10], ['.section-toolbar .btn--icon', 30], ['.section-toolbar .page-search__input', 30],
    ['.page-toolbar .btn--icon', 300], ['.dashboard-icon-btn', 20],
  ])) {
    // Der Abzug der Shell zeigt die Uebersicht ohne deren Blatt.
    assert.deepEqual(offenders(selector, least, (el, read, m) => {
      if (m.page === 'shell' && el.classList.contains('dashboard-icon-btn')) return null;
      const [mouse, finger] = [side(read, el, 'height', DESKTOP), side(read, el, 'height', TABLET)];
      return (mouse !== 40 || finger < 44) && `Zeiger ${mouse}, Finger ${finger}`;
    }), [], selector);
  }
  // Das Segment bleibt mit seinem Kasten (je 2px) auf der Hoehe seiner Zeile: im Kopf und neben den Filterchips der Dokumente.
  assert.deepEqual(offenders('.page-toolbar .segmented__item, .documents-status .segmented__item', 100, (el, read) => side(read, el, 'height', DESKTOP) !== 36 && `${side(read, el, 'height', DESKTOP)}`), []);
});

test('D8: die Glyphe im Knopf hat eine Grundgroesse - 16px, in der Zeile 18px, am angedockten Plus 16px', () => {
  const css = appCss('documents.css');
  /** @param {string} markup */
  const size = (markup) => { const el = elementOf(markup, 'svg'); return ['width', 'height'].map((p) => len(val(css, el, p, DESKTOP) ?? '24px')); };
  assert.deepEqual(size('<button class="btn"><svg></svg></button>'), [16, 16], 'ohne Klasse zeichnet Lucide 24px');
  assert.deepEqual(size('<button class="page-fab page-fab--docked"><svg></svg></button>'), [16, 16]);
  assert.deepEqual(size('<button class="row-action"><svg></svg></button>'), [18, 18]);
  assert.deepEqual(size('<div class="documents-folder-item"><div class="documents-folder-item__menu"><button><svg></svg></button></div></div>'), [18, 18], 'der Ordner wie jede Zeile');
  assert.deepEqual(size('<button class="filter-chip"><svg></svg></button>'), [16, 16]);
});

test('die Icon-Skala hat vier Stufen, jede mit eigener Groesse, und kein Zeichen traegt eine im Markup', () => {
  const css = appCss();
  const names = [...new Set(css.rules.filter((r) => r.decls.some((d) => d.prop === 'width' && /--icon-/.test(d.value))).flatMap((r) => r.selectors).flatMap((s) => /^\.(icon-[a-z0-9]+)$/.exec(s)?.[1] ?? []))].sort();
  assert.deepEqual(names, ['icon-lg', 'icon-md', 'icon-sm', 'icon-xl']);
  const sizes = names.map((name) => len(val(css, elementOf(`<i class="${name}"></i>`, 'i'), 'width', DESKTOP)));
  assert.equal(new Set(sizes).size, 4, `${sizes}`);
  assert.deepEqual(offenders('i[data-lucide], svg[data-lucide]', 20000, (el) => (/(?:^|[;\s])(?:width|height)\s*:/.test(el.getAttribute('style') ?? '') || (el.tag === 'i' && el.hasAttribute('width'))) && 'Groesse im Markup', { each: true }), []);
});

test('Balken wachsen per transform aus ihrem Anteil, nie ueber die Breite', async () => {
  // Eine Breite im Markup oder in der Transition rechnet bei jedem Bild das Layout neu.
  const bars = '.budget-bar-row__fill, .budget-loan-card__progress span';
  assert.deepEqual(offenders(bars, 150, (el, read) => {
    const share = /--bar-scale:\s*([\d.]+)/.exec(el.getAttribute('style') ?? '')?.[1];
    if (share == null || Number(share) > 1) return `Anteil ${share}`;
    if (!/^scaleX\(/.test(read(el, 'transform', DESKTOP) ?? '')) return 'ohne scaleX';
    return (/(?:^|;)\s*width/.test(el.getAttribute('style') ?? '') || /width/.test(read(el, 'transition', DESKTOP) ?? '')) && 'Breite';
  }), []);
  const css = appCss('dashboard.css');
  const { renderShoppingLists } = await import('../public/pages/dashboard/tiles/shopping.ts');
  const list = /** @type {any} */ ({ id: 1, name: 'Woche', total_count: 4, open_count: 2, items: [] });
  const bar = elementOf(markupOf(renderShoppingLists([list])), '.shopping-widget-list__bar');
  assert.equal(val(css, bar, 'transform', DESKTOP), 'scaleX(0.5)');
  assert.doesNotMatch(val(css, bar, 'transition', DESKTOP) ?? '', /width/);
});

test('jedes Suchfeld ist der geteilte Baustein mit sichtbarem Zeichen und eigenem Label', () => {
  // Vorrat und Rezepte bauten je ein eigenes nach: ohne Lupe, ohne Leeren-Knopf, nur mit Platzhalter beschriftet.
  // Die Suche der Shell ist ein eigener Dialog (test:control-dialect, search-field).
  const pages = pagesOf(drawing('.page-search input[type="search"]'));
  assert.ok(pages.length >= 14, `Reichweite: ${pages}`);
  assert.deepEqual(offenders('input[type="search"]', 300, (el, _read, m) => {
    if (el.id === 'search-input') return null;
    const box = el.closest('.page-search');
    if (!box) return 'ohne .page-search';
    return !(box.tag === 'label' || m.root.querySelector(`label[for="${el.id}"]`)) && 'ohne Label';
  }, { each: true }), []);
});

test('die Primaeraktion nennt ihr Nomen, und kein Kopf baut einen eigenen Neu-Knopf (D3)', () => {
  /** @type {Record<string, string>} */
  const nouns = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8')).newLabel;
  // Das Menue der Uebersicht dockt nicht an; beim Fasten ist die Handlung selbst das Wort.
  assert.deepEqual(offenders('.page-fab', 200, (el) => el.id !== 'fab-main' && !Object.values(nouns).includes(el.getAttribute('data-dock-label') ?? '') && `"${el.getAttribute('data-dock-label')}"`, { each: true }), [
    'components-health: <button id="health-fab" class="page-fab"> "Fasten starten"', 'health: <button id="health-fab" class="page-fab"> "Fasten starten"',
  ]);
  assert.ok(pagesOf(drawing('.page-fab')).length >= 18, 'Reichweite');
  assert.deepEqual(drawing('.toolbar-new-btn').map(({ m }) => m.page), []);
});

test('Einkauf: der FAB weicht am Zeiger der offenen Schnellzeile und nimmt seinen Nachlauf mit, am Finger steht er', () => {
  const css = appCss('shopping.css');
  const body = parseHtml('<body><div class="app-content"></div><div id="fab-layer"><button class="page-fab" id="fab-new-item"></button></div></body>');
  const [root, fab] = [one(body, 'body'), one(body, '#fab-new-item')].map((el) => /** @type {El} */ (el));
  const add = first('shopping', '.quick-add').el;
  assert.equal(val(css, fab, 'display', DESKTOP), 'none');
  assert.notEqual(val(css, add, 'display', DESKTOP), 'none');
  assert.notEqual(val(css, fab, 'display', PHONE), 'none');
  assert.equal(len(val(css, root, '--fab-safe-zone', DESKTOP) ?? '96px'), 0, 'sonst haelt die Liste 96px fuer einen Knopf ohne Flaeche frei');
  assert.ok(drawing('#fab-new-item').length > 0, 'versteckt, nicht entfernt: der Kurzbefehl n klickt ihn');
});

test('Aufteilung: Panel und Kartenraster stapeln nach ihrer eigenen Breite, nicht nach dem Fenster', () => {
  // Bei 1024px mit Seitenleiste blieben 680px: die Salden-Karte schrumpfte auf 120px.
  const { css, el: layout } = first('split-expenses', '.split-layout');
  const grid = first('split-expenses', '.split-content-grid').el;
  const columns = (/** @type {El} */ el, /** @type {number} */ page, /** @type {number} */ main) => val(css, el, 'grid-template-columns', WIDE, { containers: { 'split-page': page, 'split-main': main } }) ?? '';
  for (const [name, el] of /** @type {[string, El][]} */ ([['split-page', first('split-expenses', '.split-page').el], ['split-main', first('split-expenses', '.split-main').el]])) {
    assert.deepEqual([val(css, el, 'container-name', WIDE), val(css, el, 'container-type', WIDE)], [name, 'inline-size']);
  }
  const ONE = /^minmax\(0,\s*1fr\)$/;
  assert.match(columns(layout, 700, 700), ONE);
  assert.doesNotMatch(columns(layout, 1100, 760), ONE);
  assert.match(columns(grid, 1100, 639), ONE);
  assert.doesNotMatch(columns(grid, 1100, 640), ONE);
  // Nebeneinander erst, wenn dem Hauptbereich seine zwei Spalten bleiben: Panel 320 + Luecke 16 + 640.
  const switchAt = Array.from({ length: 700 }, (_, i) => 600 + i).find((w) => !ONE.test(columns(layout, w, w)));
  assert.ok(Number(switchAt) >= 320 + 16 + 640, `nebeneinander ab ${switchAt}px`);
  assert.equal(val(css, first('split-expenses', '.split-groups-panel').el, 'min-width', WIDE), '0');
  assert.equal(val(css, first('split-expenses', '.split-section-head').el, 'flex-wrap', WIDE), 'wrap');
});

test('Filterzeile der Dokumente: nur die Chip-Spur scrollt, das Status-Segment bleibt stehen', () => {
  const [{ css, els: [row] }] = drawing('.documents-filters');
  assert.equal(val(css, row, 'overflow-x', PHONE) ?? val(css, row, 'overflow', PHONE), 'hidden');
  const chips = /** @type {El} */ (one(row, '.documents-filters__chips'));
  assert.equal(val(css, chips, 'overflow-x', PHONE), 'auto');
  assert.ok(row.querySelector('.documents-status') && !chips.querySelector('.documents-status'));
});

test('Ueberschriften beginnen mit einer h1 und steigen Stufe um Stufe ab', () => {
  /** @type {Set<string>} */
  const jumps = new Set();
  let seen = 0;
  for (const m of MASTERS) {
    let last = 0;
    for (const el of m.root.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
      const level = Number(el.tag[1]);
      seen += 1;
      if (last && level > last + 1) jumps.add(`${m.page}: h${last} -> h${level} ${nameOf(el)}`);
      last = level;
    }
  }
  assert.ok(seen >= 1000, `Reichweite: ${seen}`);
  // Aufteilung und Abos stehen im Budget, das seine h1 selbst traegt; die drei Fehlerbilder zeichnen keinen Kopf.
  const headless = MASTERS.filter((m) => m.root.querySelector('h2, h3') && m.root.querySelectorAll('h1').length !== 1);
  assert.deepEqual(headless.filter((m) => !['split-expenses', 'subscriptions'].includes(m.page)).map((m) => `${m.page}/${m.state}`).sort(),
    ['housekeeping/admin-error', 'shell/admin-page-crash', 'shell/admin-session-unreachable']);
  assert.deepEqual([...jumps].sort(), []);
});

// ------------------------------------------------------------------
// Kopf und Spalte: eine Fluchtlinie (#577, #882)
// ------------------------------------------------------------------

/** Jeder Kopf und jede Reiterleiste der App. */
const RAILS = '.page-toolbar, .sub-tabs-bar';
/** Ein Token an der Wurzel, im Fenster `env` (die Raender wachsen ab 1024px). @param {string} name @param {Env} env */
const atRoot = (name, env) => { const root = elementOf('<html></html>', 'html'); return /** @type {string} */ (appCss().resolve(`var(${name})`, root, { env })); };
const WIDTHS = [PHONE, at(PHONE, { width: 700 }), DESKTOP, WIDE];

test('#577: Kopf und Reiterleiste ruecken in jeder Breite um denselben Rand ein, und kein Modul deckelt seine Wurzel', () => {
  // Jeder Modul-Root trug sein eigenes max-width: der Kopf endete 210px vor der Shell-Kante, vier Module auf vier Breiten.
  const pages = pagesOf(drawing('.page-toolbar'));
  assert.ok(pages.length >= 18, `Reichweite: ${pages}`);
  assert.deepEqual(offenders(RAILS, 300, (el, read) => {
    for (const env of WIDTHS) {
      const pad = atRoot('--page-inline-pad', env);
      const [start, end] = ['padding-inline-start', 'padding-inline-end'].map((p) => read(el, p, env) ?? '0');
      // Ein gedeckelter Kopf mit Reiterzeile endet auf dem Mass seines Koerpers statt am Rand.
      const capped = el.matches('.page-toolbar--narrow') && el.querySelector('.page-toolbar__bar') && end.startsWith(`max( ${pad}`);
      if (![pad, '0', '0px'].includes(start) || !(capped || [pad, '0', '0px'].includes(end))) return `${env.viewport}px: ${start} | ${end}`;
    }
    return null;
  }), []);
  assert.deepEqual(offenders('.app-page, .meals-page, .shopping-page', 200, (el, read) => {
    // Die Uebersicht hat keinen Modulkopf und behaelt ihren mittigen Block; Plan und Berichte im Budget sind Koerper unter dem Kopf.
    if (el.matches('.dashboard, .budget-plan, .budget-stats')) return null;
    const caps = ['max-width', 'max-inline-size', 'width', 'inline-size'].map((p) => read(el, p, WIDE)).filter((v) => v != null && !['100%', 'none', 'auto'].includes(v));
    return caps.length > 0 && `gedeckelt: ${caps}`;
  }), []);
  assert.deepEqual([PHONE, DESKTOP].map((env) => len(atRoot('--page-gutter', env))), [16, 32], 'eine Quelle fuer Kopf und Koerper');
});

test('#577: jede Seite mit Kopf hat eine Inhaltsspalte, jeder Traeger steht in jeder Breite auf demselben Rand und keiner in einem zweiten', () => {
  // Eine mobile Sonderregel in health.css zog die Spalte aus der Flucht. Kalender und Gesundheit geben den Rand je Breite ab.
  const handsOver = '.cal-frame, #cal-body, .health-panel';
  const pads = WIDTHS.map((env) => atRoot('--page-inline-pad', env));
  const sides = ['padding-inline-start', 'margin-inline-start'];
  /** @type {string[]} */
  const without = [];
  /** @type {Set<string>} */
  const wrong = new Set();
  const pages = drawing('.page-toolbar, #list-content', (m) => m.state === 'admin' && !m.page.startsWith('components-'));
  assert.ok(pagesOf(pages).includes('shopping'), 'Reichweite: der Einkauf hat keinen Modulkopf, aber die Spalte');
  for (const { m, css } of pages) {
    const state = snapshot();
    let columns = 0;
    for (const side of sides) for (const el of /** @type {El[]} */ (candidates(css, /** @type {any} */ (m.root), side, /--page-inline-pad/))) {
      if (el.closest(RAILS)) continue;
      columns += 1;
      const values = WIDTHS.map((env) => val(css, el, side, env, { state }));
      if (values.some((v, i) => v !== pads[i] && !(v === '0' && el.matches(handsOver)))) wrong.add(`${m.page}: ${nameOf(el)} ${values.join(' | ')}`);
      WIDTHS.forEach((env, i) => {
        if (values[i] === pads[i] && ancestors(el).some((up) => sides.some((s) => val(css, up, s, env, { state }) === pads[i]))) wrong.add(`${m.page}: ${nameOf(el)} doppelt bei ${env.viewport}px`);
      });
    }
    if (!columns) without.push(m.page);
  }
  assert.deepEqual(without, []);
  assert.deepEqual([...wrong], []);
});

test('#882: ein Kopf auf dem Lesemass endet ueber einen schrumpfenden Slot, nie ueber eine Marge; ein Kuechenkopf endet an seiner Leiste', () => {
  // Die Marge gab nicht nach und zaehlte in die Zeile: 560 von 1280px weg, die Suche brach um.
  assert.deepEqual(offenders('.page-toolbar--narrow', 80, (el, read) => {
    if (!/^0 0 max\(\s*0px,\s*calc\(100% - .+\)\)$/.test(read(el, 'flex', WIDE, 'after') ?? '')) return `Slot: ${read(el, 'flex', WIDE, 'after')}`;
    // Der Zeitraum des Budgets steht mittig, nicht am Ende der Zeile: er holt seinen Bezugsrahmen als Marge (page-composition.css).
    const margins = [el, ...el.children].filter((x) => !x.classList.contains('budget-nav__month')).map((x) => read(/** @type {El} */ (x), 'margin-inline-end', WIDE)).filter((v) => v != null && /max\(/.test(v));
    return margins.length > 0 && `Marge: ${margins}`;
  }), []);
  assert.deepEqual(offenders('.page-toolbar--in-group', 30, (el) => el.classList.contains('page-toolbar--narrow') && 'gedeckelt'), []);
  // Wer seinen Koerper in der Listenbahn haelt, deckelt den Kopf mit - oder steht in einer Gruppe.
  const loose = drawing('.list-scroller').filter(({ m }) => [...m.root.querySelectorAll('.page-toolbar')].some((head) => !head.matches('.page-toolbar--narrow, .page-toolbar--in-group')));
  assert.deepEqual(pagesOf(loose), []);
  assert.ok(pagesOf(drawing('.list-scroller')).length >= 3, 'Reichweite');
});

test('Kopfregel mobil: die Suche ist selbst der Slot, die Chips beginnen im Port, Werkzeuge stehen im einen Menue', () => {
  // Inventar: im Wrapper blieb die Suche mobil ein 248px-Feld, der Kopf wurde 170 statt 114px hoch.
  const head = one(master('inventory').root, '.page-toolbar');
  assert.ok(one(head, '.page-search').classList.contains('page-toolbar__center'));
  for (const [page, actions] of /** @type {[string, string[]][]} */ ([['inventory', ['manage-locations', 'manage-categories']], ['contacts', ['select-mode', 'import-vcard', 'manage-categories']]])) {
    const bar = one(master(page).root, '.page-toolbar');
    for (const action of actions) {
      const hits = [...bar.querySelectorAll(`[data-action="${action}"]`)];
      assert.ok(hits.length === 1 && hits[0].closest('.popover-menu'), `${page}: ${action} steht einmal, im Menue`);
    }
  }
  const { css, el: chips } = first('contacts', '.contacts-filters');
  assert.equal(/** @type {El} */ (chips.parentElement).id, 'contacts-list');
  assert.equal(chips.parentElement?.children[0], chips, 'das erste Kind des Ports');
  assert.ok([null, '0', '0px', 'none'].includes(val(css, chips, 'border-block-end-width', PHONE) ?? val(css, chips, 'border-bottom-width', PHONE)), 'kein Trennstrich');
});

test('der FAB dockt nur mit seinem Nomen an, und ein Nomen des vorigen Reiters bleibt nicht stehen', async () => {
  const { adoptPageFab } = await import('../public/shell/router/fab-dock.ts');
  const { pageFabHtml, createPageFab, setPageFabAction } = await import('../public/utils/fab.ts');
  const page = '<div class="page-transition"><div class="app-page"><header class="page-toolbar"><div class="page-toolbar__actions"></div></header></div></div>';
  await withShell({ width: 1280, page }, ({ $, doc }) => {
    const label = 'Ausgabe hinzufuegen';
    const body = $('.app-page');
    body.insertAdjacentHTML('beforeend', pageFabHtml({ id: 'stumm', label }));
    adoptPageFab();
    const mute = /** @type {any} */ (doc.getElementById('stumm'));
    assert.ok(!mute.closest('.page-toolbar'), 'ohne Nomen schwebt er weiter - der lange Satz ist kein Ersatz');
    mute.remove();
    body.append(/** @type {any} */ (createPageFab({ id: 'laut', label, dockLabel: 'Ausgabe' })));
    adoptPageFab();
    const fab = /** @type {any} */ (doc.getElementById('laut'));
    assert.ok(fab.closest('.page-toolbar__actions'));
    assert.equal(fab.textContent.trim(), 'Ausgabe');
    setPageFabAction(fab, { label: 'Abo hinzufuegen', dockLabel: 'Abo' });
    assert.equal(fab.textContent.trim(), 'Abo');
    setPageFabAction(fab, { label: 'Abo hinzufuegen' });
    assert.equal(fab.hasAttribute('data-dock-label'), false);
  });
});

test('Haushaltshilfe: Name und Status der Person stehen mit Abstand', () => {
  const { css, el } = first('housekeeping', '.housekeeping-worker-strip__identity');
  assert.ok(len(val(css, el, 'gap', PHONE)) >= 4);
});

test('Budget: die Abos stehen zwischen Budget und Darlehen', () => {
  const ids = [...one(master('budget').root, '.page-toolbar__bar').querySelectorAll('[data-tab-id]')].map((el) => el.getAttribute('data-tab-id'));
  const [budget, subscriptions, loans] = ['budget', 'subscriptions', 'loans'].map((id) => ids.indexOf(id));
  assert.ok(budget >= 0 && budget < subscriptions && subscriptions < loans, `${ids}`);
});

// ------------------------------------------------------------------
// Seitenkoepfe, Kalenderflaechen, Zeilen (bis 2026-12-28 Regex in test-frontend-audit.js)
// ------------------------------------------------------------------

test('jedes Ziel einer Aufgabe, einer Notiz und des Schnellmenues ist ein Knopf, und Umschalter sagen ihren Stand', () => {
  // Titel, Fortschritt und Filterchips waren <div> und <span>: ohne Tastatur nicht zu erreichen.
  const targets = '.task-card__title, .kanban-card__title, .subtask-toggle, .note-card__open, .fab-action, .filter-chip';
  assert.deepEqual(offenders(targets, 300, (el) => (el.tag !== 'button' || (el.matches('.fab-action') && el.hasAttribute('role'))) && 'kein Knopf', { each: true }), []);
  assert.deepEqual(['tasks', 'notes', 'dashboard'].filter((page) => !pagesOf(drawing(targets)).includes(page)), [], 'Reichweite');
  assert.deepEqual(offenders('.subtask-toggle', 5, (el) => !el.hasAttribute('aria-expanded') && 'ohne aria-expanded', { each: true }), []);
  assert.deepEqual(offenders('[data-view="list"], [data-view="kanban"]', 4, (el) => !el.hasAttribute('aria-pressed') && !el.hasAttribute('aria-checked') && 'ohne Stand', { each: true }), []);
  assert.deepEqual(offenders('[role="radiogroup"] [role="radio"]', 20, (el) => !el.hasAttribute('aria-checked') && 'ohne aria-checked', { each: true }), []);
});

test('Notizraster: eine bis vier Spalten nach der eigenen Breite, jede Gruppe beginnt eine Zeile, das Laden steht als Block', () => {
  const { css, el: grid } = first('notes', '.notes-grid');
  /** @param {number} page @param {boolean} [supports] */
  const grids = (page, supports = false) => css.value(grid, 'grid-template-columns', { env: { ...WIDE, containers: { 'notes-page': page }, supports } });
  const columns = (/** @type {number} */ n) => (n === 1 ? 'minmax(0, 1fr)' : `repeat(${n}, minmax(0, 1fr))`);
  // #1765: nie fuenf, und die vierte Spalte erst ab 1200px.
  for (const [width, n] of [[519, 1], [520, 2], [719, 2], [720, 3], [1199, 3], [1200, 4], [2400, 4]]) assert.equal(grids(width), columns(n), `${width}px`);
  const display = (/** @type {boolean} */ supports) => css.value(grid, 'display', { env: { ...WIDE, containers: { 'notes-page': 900 }, supports } });
  assert.deepEqual([display(false), display(true)], ['grid', 'grid-lanes'], 'grid-lanes nur, wo der Browser es kann');
  assert.equal(val(css, first('notes', '.notes-group__title').el, 'grid-column', WIDE), '1 / -1');
  const busy = elementOf('<div class="notes-grid" aria-busy="true"></div>', '.notes-grid');
  assert.equal(val(css, busy, 'display', WIDE), 'block');
  assert.deepEqual(['admin', 'admin-tablet'].map((state) => [...master('notes', state).root.querySelectorAll('.notes-group__title')].length), [2, 2], 'angepinnt und weitere');
});

test('Kuechenleiste: kein Reiter gibt nach, die Leiste scrollt, und kein Label wird gekuerzt', () => {
  // Gleich breite Reiter kuerzten "Mahlzeiten", sobald eine Zahl daneben stand.
  assert.deepEqual(offenders('.kitchen-tabs-bar .sub-tab', 150, (el, read) => read(el, 'flex', PHONE) !== '0 0 auto' && `${read(el, 'flex', PHONE)}`), []);
  // Der Schichtplan wechselt seine Ansichten ueber eine Segmentleiste (`.sv-views`) statt ueber Reiter: drei gleich
  // breite Segmente stehen immer alle im Bild, sie rollt nicht - dafuer darf keines gekuerzt werden.
  assert.deepEqual(offenders('.sub-tabs-bar, .sv-views', 60, (el, read) => {
    if (!el.matches('.sv-views')) return read(el, 'overflow-x', PHONE) !== 'auto' && 'scrollt nicht';
    return [...el.querySelectorAll('.segmented__item')].some((item) => read(/** @type {El} */ (item), 'text-overflow', PHONE) === 'ellipsis') && 'gekuerzt';
  }), []);
  assert.deepEqual(offenders('.kitchen-tabs-bar .sub-tab__label', 150, (el, read) => read(el, 'text-overflow', PHONE) === 'ellipsis' && 'gekuerzt'), []);
});

test('jede Listenseite zeichnet die geteilte Zeile im geteilten Traeger, und am Telefon steht die Ansichtswahl der Aufgaben im Menue', () => {
  // Agenda, Kontakte und Aufgaben standen mit einem eigenen Nachbau der Zeile darin.
  const shared = pagesOf(drawing('.row-carrier .list-row'));
  assert.deepEqual(['birthdays', 'budget', 'calendar', 'contacts', 'documents', 'housekeeping', 'inventory', 'pantry', 'recipes', 'rewards', 'schedule', 'shopping', 'tasks', 'waste'].filter((page) => !shared.includes(page)), []);
  // Eine 76px-Gasse fuer den FAB in jeder Zeile liess bei 320px rund vier Zeichen Namen uebrig; Platz macht der Nachlauf.
  assert.deepEqual(offenders('.row-carrier .list-row', 300, (el, read) => len(read(el, 'padding-inline-end', PHONE) ?? '0px') > 32 && 'haelt eine Gasse frei'), []);
  assert.deepEqual(offenders('.tasks-view-toggle', 1, (el, read) => (read(el, 'display', PHONE) !== 'none' || read(el, 'display', WIDE) === 'none') && 'steht auf der falschen Breite'), []);
});

test('Uebersicht der Einstellungen: ein Traeger je Bereich, einspaltig in jeder Breite, die Beschreibung nur neben Platz', () => {
  assert.deepEqual(offenders('.settings-overview__list', 5, (el, read) => {
    for (const env of WIDTHS) if (read(el, 'grid-template-columns', env)) return `${env.viewport}px: Spalten`;
    return (read(el, 'background', PHONE) !== token('--color-surface-work') || read(el, 'overflow', PHONE) !== 'hidden') && 'kein Traeger';
  }), []);
  assert.deepEqual(offenders('.settings-overview__row-description', 5, (el, read) => {
    const shown = [PHONE, DESKTOP].map((env) => read(el, 'display', env) !== 'none');
    return (shown[0] || !shown[1]) && `${shown}`;
  }), []);
});

test('Geburtstage: Metazeile und Notiz brechen nie um, die Notiz erscheint nach der Breite der Liste', () => {
  // Der Umbruch machte die Zeile 121px hoch.
  const { css, el: notes } = first('birthdays', '.birthday-item__notes');
  const list = /** @type {El} */ (notes.closest('.birthdays-list'));
  assert.ok(list.classList.contains('row-carrier'), 'der geteilte Traeger');
  assert.deepEqual([val(css, list, 'container-name', PHONE), val(css, list, 'container-type', PHONE)], ['birthdays-list list-rows', 'inline-size']);
  const shown = (/** @type {number} */ width) => val(css, notes, 'display', WIDE, { containers: { 'birthdays-list': width } }) !== 'none';
  assert.deepEqual([shown(400), shown(1100)], [false, true], 'die Liste entscheidet, nicht das Fenster');
  assert.deepEqual(offenders('.birthday-item__meta, .birthday-item__notes', 20, (el, read) => {
    if (read(el, 'overflow', PHONE) !== 'hidden' || read(el, 'overflow-wrap', PHONE) === 'anywhere') return 'dehnt die Zeile';
    // Mit Namenstag traegt die Metazeile zwei Angaben und darf umbrechen.
    return read(el, 'flex-wrap', PHONE) === 'wrap' && !el.matches('.birthday-item__meta--with-name-day') && 'bricht um';
  }), []);
  assert.deepEqual(offenders('.birthday-item__name, .birthday-item__meta, .birthday-item__notes', 30, (el, read) => read(el, 'unicode-bidi', PHONE) !== 'plaintext' && 'ohne eigene Leserichtung'), []);
});

test('ein Zettel in anderer Schriftrichtung liest sich in seiner eigenen, Titel und Text', () => {
  assert.deepEqual(offenders('.note-card__title, .note-card__content', 40, (el, read) => read(el, 'unicode-bidi', PHONE) !== 'plaintext' && 'ohne eigene Leserichtung'), []);
});

test('der Fehlerbildschirm nimmt den Fokus ohne Rahmen um die halbe Seite, sein Knopf behaelt den Ring', () => {
  const { css, el } = first('shell', '.page-crash');
  const outline = (/** @type {El} */ at) => val(css, at, 'outline', DESKTOP, { state: live(new Map([[at, new Set(['focus', 'focus-visible'])]])) });
  assert.equal(outline(el), 'none');
  assert.ok(![null, 'none'].includes(outline(one(el, 'button'))), 'der Knopf darin');
});

test('Lupe und Nadel sitzen am Zeilenanfang und am Zeilenende, nicht links und rechts', () => {
  for (const [selector, least, side] of /** @type {const} */ ([['.page-search__icon', 300, 'inset-inline-start'], ['.note-card__pin', 20, 'inset-inline-end']])) {
    assert.deepEqual(offenders(selector, least, (el, read) => (read(el, side, PHONE) == null || ['left', 'right'].some((p) => read(el, p, PHONE) != null)) && 'physisch'), [], selector);
  }
});

test('Kalender: die Stundenachse ist lesbar, das Monatsraster zeigt seine Zellen auf der Arbeitsflaeche', () => {
  assert.deepEqual(offenders('.week-view__time-label', 5, (el, read) => read(el, 'color', DESKTOP) !== token('--color-text-tertiary') && `${read(el, 'color', DESKTOP)}`), []);
  assert.deepEqual(offenders('.month-grid', 5, (el, read) => (read(el, 'background-color', DESKTOP) !== token('--color-border-subtle') || read(el, 'gap', DESKTOP) !== token('--space-px')) && 'ohne Zellgrenze'), []);
  // Ein Tag des Nachbarmonats wird ueber Ziffer und Balken leiser: eine Deckung risse auch seinen Text unter 4,5:1.
  assert.deepEqual(offenders('.month-day', 30, (el, read) => {
    const ground = read(el, 'background-color', DESKTOP) ?? read(el, 'background', DESKTOP);
    if (!ground) return 'ohne Flaeche';
    return ![null, '1'].includes(read(el, 'opacity', DESKTOP)) && 'gedimmt';
  }), []);
  assert.deepEqual(offenders('.cal-task-chip', 5, (el, read) => {
    if (!el.querySelector('.priority-dot')) return 'ohne Rangmarke';
    if (![null, 'none', '0'].includes(read(el, 'border-top-style', DESKTOP) ?? read(el, 'border', DESKTOP))) return 'Kante';
    return (read(el, 'background', DESKTOP) !== token('--color-fill-well') || ![null, 'none'].includes(read(el, 'box-shadow', DESKTOP))) && 'getoent';
  }), []);
});

test('Produktive Listen stehen auf opaker Flaeche, nie auf Glas, auch unter dem Zeiger', () => {
  const glassy = (/** @type {string[]} */ grounds) => grounds.some((v) => /rgba\(|transparent(?! \d)/.test(v));
  assert.deepEqual(offenders('.tasks-page .task-card, .shopping-page .shopping-item, .contacts-page .contact-item', 60, (el, read) => {
    const grounds = ['background', 'background-color'].map((p) => read(el, p, DESKTOP) ?? '');
    if (glassy(grounds)) return `Glas: ${grounds}`;
    if (el.matches('.task-card:not(.is-selected)') && grounds[1] !== token('--color-surface-work')) return `ohne Arbeitsflaeche: ${grounds}`;
    if (![null, 'none'].includes(read(el, 'backdrop-filter', DESKTOP))) return 'Unschaerfe';
    return ![null, '1'].includes(read(el, 'opacity', DESKTOP)) && 'durchsichtig';
  }), []);
  for (const [page, selector] of [['tasks', '.tasks-page .task-card:not(.task-card--done):not(.task-card--archived):not(.is-selected)'], ['shopping', '.shopping-page .shopping-item'], ['contacts', '.contacts-page .contact-item:not(.contact-item--selected)']]) {
    const { css, el } = first(page, selector);
    const over = val(css, el, 'background-color', { ...DESKTOP, supports: () => true }, { state: live(new Map([[el, new Set(['hover'])]])) }) ?? '';
    const opaque = over === token('--color-surface-hover') || (/^color-mix\(/.test(over) && over.includes(token('--color-surface-raised')));
    assert.ok(opaque && !glassy([over]), `${selector}:hover ${over}`);
  }
});

// ------------------------------------------------------------------
// Bausteine und Flaechen (Critique R16-R18, bis 2026-12-28 Regex in test-frontend-audit.js)
// ------------------------------------------------------------------

test('die Achsenschrift eines Diagramms bleibt gleich gross, egal wie breit es steht', () => {
  // 12 Einheiten Schrift im viewBox 600x200 waren bei 390px 6,5px und bei 1440px 22px.
  const { W, H, PAD_L } = CHART;
  const box = (/** @type {El} */ el) => (el.getAttribute('viewBox') ?? '').split(/\s+/).map(Number);
  // Gestreckte Sparklines tragen keine Achse.
  const plots = drawing('svg').map(({ m, css, els }) => ({ m, css, els: els.filter((el) => box(el)[2] === W && box(el)[3] === H && el.getAttribute('preserveAspectRatio') !== 'none') })).filter(({ els }) => els.length > 0);
  assert.ok(pagesOf(plots).length >= 2, `Reichweite: ${pagesOf(plots)}`);
  assert.deepEqual(plots.flatMap(({ m, els }) => els.filter((el) => !el.classList.contains('chart')).map((el) => `${m.page}: ${nameOf(el)}`)), []);
  const { css, els: [chart] } = plots[0];
  const read = (/** @type {string} */ prop) => val(css, chart, prop, DESKTOP);
  assert.deepEqual([read('container-type'), read('aspect-ratio'), read('--chart-scale'), read('box-sizing')], ['inline-size', `${W} / ${H}`, `tan(atan2(100cqi, ${W}px))`, 'content-box']);
  assert.equal(val(css, one(chart, '.chart__axis'), 'font-size', DESKTOP), `calc(${token('--text-xs')} / ${read('--chart-scale')})`);
  // Ein SVG schneidet an seiner Content-Box; die Werte ragen ins Polster. Und das liegt physisch links, wo die Achse steht.
  assert.equal(read('overflow'), 'visible');
  const inset = read('padding-left') ?? '';
  assert.match(inset, new RegExp(`^max\\(\\s*0px,\\s*calc\\(\\(64px \\* ${W} - 100% \\* ${PAD_L}\\) / ${W - PAD_L}\\)`));
  assert.equal(read('width'), `calc(100% - ${inset})`);
  const point = first('budget', '.budget-stats__point');
  assert.match(val(point.css, point.el, 'left', DESKTOP) ?? '', /^calc\(\s*max\(\s*0px/, 'die Punkte beginnen hinter demselben Polster');
});

test('Praemienkarte: jede Glyphe hat eine eigene Groesse und schrumpft nicht', () => {
  // Lucide ersetzt <i> durch <svg>: eine Regel auf `i` griff ins Leere, das Geschenk im Knopf war ein Punkt.
  const { css } = first('rewards', '.rw-reward-card');
  const cards = drawing('.rw-reward-card').flatMap(({ els }) => els);
  const glyphs = cards.flatMap((card) => /** @type {El[]} */ ([...card.querySelectorAll('[data-lucide]')]));
  assert.ok(glyphs.length >= 3, `Reichweite: ${glyphs.length}`);
  const bad = new Set();
  for (const glyph of glyphs) {
    const parent = /** @type {El} */ (glyph.parentElement);
    const shared = parent.textContent.trim() !== ''; // allein im Knopf drueckt sie niemand
    parent.insertAdjacentHTML('beforeend', `<svg class="lucide ${glyph.className}"></svg>`);
    const svg = /** @type {El} */ (parent.children.at(-1));
    if (len(val(css, svg, 'width', PHONE) ?? '0px') < 12 || (shared && val(css, svg, 'flex-shrink', PHONE) !== '0')) bad.add(`${nameOf(parent)} ${glyph.getAttribute('data-lucide')}`);
    svg.remove();
  }
  assert.deepEqual([...bad], []);
});

test('R16: der Abhakkreis ist ueberall derselbe - 20px, klein 16px, in Ruhe neutral, als Zeichen ohne Einladung', () => {
  assert.deepEqual(offenders('.check-ring', 40, (el, read) => {
    const want = el.classList.contains('check-ring--sm') ? '16px' : '20px';
    const size = ['width', 'height'].map((p) => read(el, p, PHONE, 'after'));
    return size.some((v) => v !== want) && `${size}`;
  }), []);
  assert.ok(['tasks', 'housekeeping'].every((page) => pagesOf(drawing('.check-ring')).includes(page)), 'Reichweite');
  const css = appCss('tasks.css');
  const rim = (/** @type {string} */ cls, /** @type {string[]} */ states) => {
    const el = elementOf(`<div class="tasks-page"><button class="${cls}"></button></div>`, 'button');
    const state = live(new Map([[el, new Set(states)]]));
    return val(css, el, 'border-color', DESKTOP, { pseudo: 'after', state }) ?? val(css, el, 'border', DESKTOP, { pseudo: 'after', state });
  };
  assert.match(rim('check-ring', []) ?? '', new RegExp(`${token('--color-text-tertiary')}$`));
  assert.notEqual(rim('check-ring', ['hover']), rim('check-ring', []), 'der Modulton laedt ein');
  assert.equal(rim('check-ring check-ring--static', ['hover']), rim('check-ring check-ring--static', []), 'ein Zeichen nicht');
});

test('R16: die Buchungszeile der Belohnungen ist eine Listenzeile im Traeger, und kein Abschnittstitel traegt ein Zeichen', () => {
  assert.deepEqual(offenders('.rw-ledger-row', 5, (el, read) => {
    if (!el.classList.contains('list-row') || !el.closest('.row-carrier')) return 'kein Baustein';
    if (!one(el, '.list-row__main').querySelector('.list-row__name')) return 'ohne Name';
    return ['background', 'background-color', 'box-shadow', 'border-radius'].some((p) => ![null, 'none', '0', 'transparent'].includes(read(el, p, PHONE))) && 'eigene Flaeche';
  }, { each: true }), []);
  // Der Winkel eines Titels, der irgendwohin fuehrt, gehoert zum Baustein .section-title-link.
  assert.deepEqual(offenders('.rw-section__title', 5, (el) => [...el.querySelectorAll('[data-lucide], svg')].some((icon) => !(/** @type {El} */ (icon).closest('.section-title-link'))) && 'Zeichen', { each: true }), []);
});

test('R16: der Koerper eines Dialogs traegt den Ton des offenen Moduls', () => {
  // Er haengt ausserhalb der Modulwurzel; der aktive Chip im Filterblatt stand sonst in der Stimme der App.
  const { css } = first('contacts', '.modal-panel__body');
  const el = elementOf('<html style="--active-module-accent: #123456"><div class="modal-panel__body"></div></html>', '.modal-panel__body');
  assert.equal(val(css, el, '--module-accent', PHONE), '#123456');
});

test('R16: ein Abschnittstitel steht auf der Buehne, seine Flaeche beginnt darunter', () => {
  const sections = '.subscriptions-list-section, .subscriptions-chart, .split-section, .split-section-head, .housekeeping-section, .housekeeping-section-heading';
  assert.deepEqual(offenders(sections, 60, (el, read) => {
    const surface = ['background', 'background-color', 'box-shadow'].filter((p) => ![null, 'none', 'transparent'].includes(read(el, p, WIDE)));
    if (surface.length > 0) return `Flaeche: ${surface}`;
    return !['0', '0px', null].includes(read(el, 'padding', WIDE)) && 'Polster';
  }), []);
  assert.deepEqual(['subscriptions', 'split-expenses', 'housekeeping'].filter((page) => !pagesOf(drawing(sections)).includes(page)), [], 'Reichweite');
  // Kein Titel steht in der Karte oder im Zeilentraeger, dessen Kopf er ist.
  assert.deepEqual(offenders('.subscriptions-page .u-section-title, .split-page .u-section-title, .housekeeping-page .u-section-title', 30,
    (el) => el.closest('.subscriptions-chart__card, .housekeeping-card, .row-carrier') && 'in der Flaeche', { each: true }), []);
  assert.deepEqual(offenders('.subscriptions-list', 5, (el) => !el.classList.contains('row-carrier') && 'ohne Traeger', { each: true }), []);
  // Zweispaltig gibt auch das Gruppen-Panel der Aufteilung seine Flaeche an die Liste ab.
  const { css, el: panel } = first('split-expenses', '.split-groups-panel');
  const ground = (/** @type {number} */ page) => val(css, panel, 'background-color', WIDE, { containers: { 'split-page': page } });
  assert.equal(ground(1100), 'transparent');
});

test('R16: ein einzeiliger Kopf ist am Desktop in jedem Modul 69px hoch', () => {
  assert.deepEqual(offenders('.page-toolbar', 300, (el, read) => {
    const own = ['min-height', 'height', 'block-size'].map((p) => read(el, p, DESKTOP)).filter((v) => ![null, 'auto', '0'].includes(v));
    const least = len(read(el, 'min-block-size', DESKTOP) ?? '0px');
    return (least !== 69 || own.length > 0) && `${least} ${own}`;
  }), []);
});

test('R16: Werte im Kontakt-Leseblatt stehen in Textfarbe, ihr Zeilenzeichen im Modulton', () => {
  assert.deepEqual(offenders('.contact-detail__link', 5, (el, read) => {
    if (read(el, 'color', PHONE) !== token('--color-text-primary')) return 'zweiter Rotton neben "Loeschen"';
    const icon = el.closest('.detail-row')?.querySelector('.detail-row__icon');
    return icon && read(/** @type {El} */ (icon), 'color', PHONE) !== token('--module-contacts') && 'Zeichen ohne Ton';
  }), []);
});

test('R16: das Textfeld der Notiz fuellt den Editor, die Labels bleiben Namen', () => {
  // Sechs Zeilen waren 160px, unter der Tastaturlinie.
  const { css, el: text } = first('notes', '#note-content');
  const least = (/** @type {Env} */ env) => Number(/max\(\s*([\d.]+)rem/.exec(val(css, text, 'min-height', env) ?? '')?.[1] ?? 0) * 16;
  assert.ok(least(PHONE) >= 300, `Telefon ${least(PHONE)}`);
  assert.ok(least(WIDE) >= 400, `Desktop ${least(WIDE)}`);
  assert.deepEqual(offenders('label[for="note-content"], label[for="note-title"]', 4, (el) => !el.classList.contains('sr-only') && 'eigene Zeile'), []);
});

test('R16: der Turnus eines Abos steht genau einmal - schmal unter dem Betrag, breit in der Metazeile', () => {
  const { css, el: row } = first('subscriptions', '.subscription-card__cost-cycle');
  const meta = one(/** @type {El} */ (row.closest('.subscriptions-list')), '.subscription-card__meta-cycle');
  const shown = (/** @type {number} */ list) => [row, meta].map((el) => val(css, el, 'display', WIDE, { containers: { 'subscriptions-list': list } }) !== 'none');
  assert.deepEqual([shown(559), shown(560)], [[true, false], [false, true]]);
});

test('R17 E6: Zwei-Felder-Zeilen sind ein Baustein, und ein verstecktes Feld darin bleibt versteckt', () => {
  assert.deepEqual(offenders('.form-pair', 12, (el, read) => !/^repeat\(auto-fit, ?minmax\(/.test(read(el, 'grid-template-columns', PHONE) ?? '') && 'eigenes Raster'), []);
  assert.deepEqual(['shopping', 'pantry', 'inventory'].filter((page) => !pagesOf(drawing('.form-pair')).includes(page)), [], 'Reichweite');
  // `display: grid` schlug das Attribut: der Kilometerstand stand im Inventar bei jedem Gegenstand.
  assert.equal(val(appCss(), elementOf('<div class="form-pair" hidden></div>', 'div'), 'display', PHONE), 'none');
  assert.deepEqual(drawing('.pantry-form-row, .inventory-form-row').map(({ m }) => m.page), []);
});

test('R17 E6: die Dialoge der Aufteilung beschriften, markieren und fuehren den Betrag wie der Budget-Eintrag', () => {
  assert.deepEqual(offenders('label.form-field', 25, (el, _read, m) => {
    if (m.page !== 'split-expenses') return null;
    const name = el.querySelector('.form-label');
    const field = el.querySelector('input, select, textarea, yuvomi-datepicker');
    if (!name || !field) return 'ohne .form-label';
    return Boolean(name.querySelector('.required-marker')) !== field.hasAttribute('required') && `${field.getAttribute('name')}: Stern und Pflicht`;
  }, { each: true }), []);
  assert.deepEqual(offenders('input[name="amount"]', 3, (el, read) => (!el.classList.contains('budget-amount-input') || read(el, 'font-size', PHONE) !== token('--text-xl')) && 'eigene Form'), []);
});

test('R17 E8: in den Einstellungen steht der Primaerknopf zuletzt in einer Aktionszeile, die rechts abschliesst', () => {
  // Drei Plaetze fuer dieselbe Handlung: links, vollbreit, rechts klebend.
  assert.deepEqual(offenders('.settings-form-actions', 60, (el, read) => {
    const buttons = /** @type {El[]} */ ([...el.querySelectorAll('button, a.btn')]);
    const at_ = buttons.findIndex((b) => b.classList.contains('btn--primary'));
    if (at_ < 0) return null;
    if (at_ !== buttons.length - 1) return 'nicht zuletzt';
    return read(el, 'justify-content', PHONE) !== 'flex-end' && 'nicht rechts';
  }, { each: true }), []);
  assert.deepEqual(offenders('.settings-form button[type="submit"]', 25, (el) => !el.closest('.settings-form-actions, .modal-panel__footer') && 'nackt in der Formularspalte', { each: true }), []);
});

test('R18: der Name der Einkaufszeile schrumpft nicht, die Menge faellt in die zweite Zeile', () => {
  assert.deepEqual(offenders('.shopping-item .list-row__main', 20, (el, read) => {
    const flow = ['display', 'flex-wrap', 'align-items'].map((p) => read(el, p, PHONE)).join(' ');
    return flow !== 'flex wrap baseline' && flow;
  }), []);
});

test('R18: die Leseansicht einer Notiz ist der Dialogkoerper in Zettelfarbe, ohne Kasten', () => {
  const { css, el: view } = first('notes', '.note-read-view');
  // Die rote Kante ueber dem roten "Loeschen" las sich als Fehlermeldung.
  for (const prop of ['border', 'border-color', 'border-radius']) assert.ok([null, 'none', '0'].includes(val(css, view, prop, PHONE)), prop);
  const pad = val(css, elementOf('<div class="modal-panel__body"></div>', 'div'), 'padding', PHONE);
  assert.equal(val(css, view, 'margin', PHONE), `calc(-1 * ${pad})`, 'sie gleicht genau die Polsterung des Koerpers aus');
  assert.match(val(css, view, 'background', PHONE) ?? '', /^color-mix\(in srgb, #[\dA-F]{6} 16%, transparent\)$/i);
});

test('R18: ein voller Leerzustand je Seite, Nebenabschnitte tragen die kompakte Form ohne Titel und Zeichen', () => {
  const states = drawing('.empty-state');
  assert.ok(states.flatMap(({ els }) => els).length >= 60, 'Reichweite');
  assert.deepEqual(offenders('.empty-state--compact', 15, (el) => el.querySelector('.empty-state__title, .empty-state__icon') && 'mit Titel', { each: true }), []);
  // Der Platzhalter der zweiten Spalte (.split-view__empty-state) ist kein Leerzustand der Seite.
  const hidden = (/** @type {El} */ el) => el.classList.contains('split-view__empty-state') || [el, ...ancestors(el)].some((x) => x.hasAttribute('hidden'));
  const loud = states.filter(({ els }) => els.filter((el) => !el.classList.contains('empty-state--compact') && !hidden(el)).length > 1);
  assert.deepEqual([...new Set(loud.map(({ m }) => `${m.page}/${m.state}`))], []);
});

test('R18: die Brettspalte ist in beiden Themes eine Mulde unter ihren Karten', () => {
  const css = appCss('tasks.css');
  for (const theme of ['light', 'dark']) {
    const color = (/** @type {string} */ cls, /** @type {string} */ prop) => val(css, elementOf(`<html data-theme="${theme}"><div class="${cls}"></div></html>`, `.${cls}`), prop, DESKTOP) ?? '';
    const [well, card] = [color('kanban-col', 'background-color'), color('kanban-card', 'background-color')];
    // Heller ist die Karte, wenn sie gegen Schwarz weiter weg steht.
    assert.ok(Number(contrastRatio(card, '#000000')) > Number(contrastRatio(well, '#000000')), `${theme}: ${card} auf ${well}`);
    assert.ok(Number(contrastRatio(card, well)) >= 1.15, `${theme}: Karte gegen Spalte ${contrastRatio(card, well)}`);
    assert.ok(Number(contrastRatio(color('kanban-col__empty', 'color'), well)) >= 4.5, `${theme}: der Hinweis der leeren Spalte`);
  }
});

test('R18: die Formularzeile haelt in RTL den Platz des Datumsknopfs und die Reihenfolge des Messwerts', () => {
  // Der Datepicker ist physisch gebaut: ein logisches Polster nimmt ihm in RTL den Platz des Knopfs.
  const css = appCss('health.css');
  const field = elementOf('<html dir="rtl"><div class="form-row__control"><yuvomi-datepicker><div class="ydp"><input class="form-input ydp__input"><button class="ydp__trigger"></button></div></yuvomi-datepicker></div></html>', '.ydp__input');
  const button = one(/** @type {El} */ (field.parentElement), '.ydp__trigger');
  assert.notEqual(val(css, button, 'right', PHONE), null, 'Reichweite: der Knopf sitzt physisch rechts');
  assert.deepEqual(offenders('.ydp__input', 60, (el, read) => {
    const [left, right] = ['padding-left', 'padding-right'].map((p) => len(read(el, p, PHONE) ?? '0px'));
    return right < 32 && `rechts ${right}, links ${left}`;
  }), []);
  const rules = css.rules.filter((rule) => rule.selectors.some((s) => /\.ydp__input(?![\w-])/.test(s)) && rule.decls.some((d) => /^padding-inline/.test(d.short ?? d.prop)));
  assert.deepEqual(rules.flatMap((rule) => rule.selectors), []);
  // "120 / 80 mmHg" ist eine Zahlenfolge, kein Satz.
  const composite = elementOf('<html dir="rtl"><span class="form-composite"><select class="form-input"></select></span></html>', '.form-composite');
  assert.equal(val(css, composite, 'direction', PHONE), 'ltr');
  assert.match(val(css, one(composite, 'select'), 'background-position', PHONE) ?? '', /^right /, 'das Zeichen der Einheit bleibt rechts, wo ihr Polster liegt');
});

test('jeder Strich eines Zeichens ist gleich breit: die Eigenschaft steht an den Linien, denn sie erbt nicht', () => {
  const css = appCss();
  for (const hand of ['lucide', 'module-glyph', 'nav-item__icon', 'more-item__icon', 'event-icon--custom']) {
    const line = elementOf(`<svg class="${hand}"><path></path></svg>`, 'path');
    assert.equal(val(css, /** @type {El} */ (line.parentElement), 'stroke-width', PHONE), token('--icon-stroke'), hand);
    assert.equal(val(css, line, 'vector-effect', PHONE), 'non-scaling-stroke', hand);
  }
  // In der Mitte dessen, was Lucide (2 auf 24) zwischen --icon-md und --icon-lg zeichnet.
  const middle = (len(token('--icon-md')) + len(token('--icon-lg'))) / 24;
  assert.ok(Math.abs(Number(token('--icon-stroke')) - middle) <= 0.05, `${token('--icon-stroke')} gegen ${middle}`);
});

test('#483: die Option der Personenauswahl haelt ihr verstecktes Kaestchen fest', () => {
  // Ohne Bezugsrahmen rollte ein Tipp das ganze Blatt statt des Koerpers weg.
  assert.deepEqual(offenders('.user-ms__option', 20, (el, read) => {
    const box = el.querySelector('.user-ms__checkbox');
    if (!box || read(/** @type {El} */ (box), 'position', PHONE) !== 'absolute') return 'Reichweite: das Kaestchen ist versteckt';
    return read(el, 'position', PHONE) !== 'relative' && 'ohne Bezugsrahmen';
  }), []);
});

test('Sidebar-Pille: Rand und Toenung kommen aus dem Akzent, der Schatten legt keinen hellen Ring dazu', () => {
  const { css, el: pill } = first('shell', '.nav-sidebar__indicator');
  assert.match(val(css, pill, 'border', DESKTOP) ?? '', new RegExp(`^1px solid color-mix\\(in srgb, ${token('--color-accent')} `));
  assert.match(val(css, pill, 'background', DESKTOP) ?? '', new RegExp(`^color-mix\\(in srgb, ${token('--color-accent')} 24%`));
  for (const theme of ['light', 'dark']) {
    const own = elementOf(`<html data-theme="${theme}"><span class="nav-sidebar__indicator"></span></html>`, 'span');
const shadow = val(css, own, 'box-shadow', DESKTOP) ?? '';
    // Weiss ist nur die Lichtkante des Materials am oberen Rand, keine Schicht des Schattens.
    assert.equal(shadow.split('255, 255, 255').length - 1, 1, `${theme}: ${shadow}`);
    assert.match(shadow, /, 0 [1-9]\d*px [1-9]\d*px rgba\(0, 0, 0, [\d.]+\)$/, `${theme}: Versatz und Weichzeichnung, ${shadow}`);
  }
});

// ------------------------------------------------------------------
// Felder, Kennzahlen, Kacheln (bis 2026-12-28 Regex in test-frontend-audit.js)
// ------------------------------------------------------------------

/** Die Gruende, auf denen ein Feld stehen kann. */
const GROUNDS = ['--color-surface', '--color-surface-work', '--color-surface-raised', '--color-surface-2', '--color-bg', '--color-surface-3',
  '--color-fill-well', '--color-surface-hover', '--color-surface-elevated', '--color-surface-elevated-hover'];

/** `:disabled` steht hier im Markup, der Rest in `more`. @param {Map<El, Set<string>>} [more] */
function withDisabled(more) {
  const state = live(more);
  return (/** @type {El} */ el, /** @type {string} */ name, /** @type {string | undefined} */ arg) => (name === 'disabled' ? el.hasAttribute('disabled') : state(el, name, arg));
}

/** Ein Feld im Theme: seine Werte, seine Tokens und der knappste Kontrast einer Farbe gegen Gruende. @param {'light' | 'dark'} theme @param {string} markup @param {string} selector */
function inTheme(theme, markup, selector) {
  const css = appCss();
  const el = elementOf(`<html data-theme="${theme}">${markup}</html>`, selector);
  const state = withDisabled();
  /** @param {string} prop @param {Env} [env] @param {string} [pseudo] */
  const read = (prop, env = PHONE, pseudo) => val(css, el, prop, env, { pseudo, state });
  const tok = (/** @type {string} */ name) => String(css.resolve(`var(${name})`, el, { env: PHONE }));
  const worst = (/** @type {string} */ color, grounds = GROUNDS) => Math.min(...grounds.map((g) => Number(contrastRatio(color, g.startsWith('--') ? tok(g) : g))));
  return { read, tok, worst };
}

/** Ein Textfeld je Blatt, Klasse und Umgebung: die Kaskade unterscheidet nicht mehr. */
function fieldForms(selector = 'input.form-input, select.form-input, textarea.form-input') {
  const seen = new Set();
  return drawing(selector).flatMap(({ m, css, els }) => els.filter((el) => {
    if (/^(?:checkbox|radio|color|range|hidden|file)$/.test(el.getAttribute('type') ?? '')) return false;
    const key = [m.sheet, el.tag, el.className, ...ancestors(el).slice(0, 1).map((x) => x.className)].join('|');
    return !seen.has(key) && Boolean(seen.add(key));
  }).map((el) => ({ m, css, el })));
}

const FIELD = '<input class="form-input">';
const LOCKED = '<input class="form-input" disabled>';

test('ein gesperrtes Feld sieht gesperrt aus, sein Wert bleibt lesbar, und kein Modul malt es anders', () => {
  for (const theme of /** @type {const} */ (['light', 'dark'])) {
    const [free, off] = [FIELD, LOCKED].map((markup) => inTheme(theme, markup, 'input'));
    for (const prop of ['color', 'background-color', 'border-color', 'cursor']) assert.notEqual(off.read(prop) ?? '', free.read(prop) ?? '', `${theme}: ${prop}`);
    assert.match(off.read('cursor') ?? '', /^(?:not-allowed|default)$/);
    // Chrome legt 0.7 Deckung auf `select:disabled`, WebKit eine eigene Fuellfarbe: beides aufgehoben, sonst gilt die Rechnung nicht.
    assert.deepEqual([off.read('opacity'), off.read('-webkit-text-fill-color')], ['1', 'currentColor']);
    assert.ok(off.worst(off.read('color') ?? '') >= 4.5, `${theme}: der Wert ${off.worst(off.read('color') ?? '')}`);
    // Ein graues "30" las sich wie ein Wert: der Platzhalter ist im gesperrten Feld unsichtbar.
    assert.equal(off.read('color', PHONE, 'placeholder'), 'transparent');
    const more = { ...PHONE, media: { ...PHONE.media, 'prefers-contrast': 'more' } };
    assert.ok(off.worst(off.read('border-color', more) ?? '') >= 3, `${theme}: die Kante im Kontrastmodus`);
  }
  // Jede gezeichnete Feldform, gesperrt: dieselbe Tinte, keine eigene Deckung.
  const forms = fieldForms();
  assert.ok(forms.length >= 40, `Reichweite: ${forms.length}`);
  /** @type {Set<string>} */
  const bad = new Set();
  for (const { m, css, el } of forms) {
    const had = el.hasAttribute('disabled');
    el.setAttribute('disabled', '');
    const read = (/** @type {string} */ prop) => val(css, el, prop, PHONE, { state: withDisabled() });
    // Die randlose Auswahl der Formularzeile steht in Ruhe schon sekundaer und nimmt eine Stufe weniger.
    const quiet = el.closest('.form-row__control, .form-composite') ? token('--color-text-tertiary') : null;
    if (![token('--color-text-secondary'), quiet].includes(read('color'))) bad.add(`${m.page} ${nameOf(el)}: Tinte ${read('color')}`);
    if (![null, '1'].includes(read('opacity'))) bad.add(`${m.page} ${nameOf(el)}: gedimmt`);
    if (el.tag === 'select' && !el.hasAttribute('multiple') && !el.hasAttribute('size') && read('background-image') !== 'none') bad.add(`${m.page} ${nameOf(el)}: behaelt den Pfeil`);
    if (!had) el.removeAttribute('disabled');
  }
  assert.deepEqual([...bad], []);
  // Eine Deckung am Fieldset daempfte den Wert ein zweites Mal.
  const inert = drawing('fieldset');
  assert.ok(inert.length > 0, 'Reichweite: fieldset');
  for (const { m, css, els } of inert) {
    for (const el of els) {
      const shut = (/** @type {El} */ e, /** @type {string} */ name) => name === 'disabled' && e === el;
      assert.ok([null, '1'].includes(val(css, el, 'opacity', PHONE, { state: shut })), `${m.page} ${nameOf(el)}: gedimmt`);
    }
  }
  // Im gesperrten Fieldset traegt der Datepicker kein eigenes Attribut; der Knopf dimmt trotzdem.
  const dimmed = elementOf('<fieldset disabled><yuvomi-datepicker><button class="ydp__trigger" disabled></button></yuvomi-datepicker></fieldset>', 'button');
  assert.equal(val(appCss(), dimmed, 'color', PHONE, { state: withDisabled() }), token('--color-text-disabled'));
});

test('die randlose Auswahl einer Formularzeile hat gesperrt ihre eigene Stufe und keinen Finger', () => {
  for (const wrap of ['form-row__control', 'form-composite']) {
    for (const theme of /** @type {const} */ (['light', 'dark'])) {
      const [free, off] = ['', ' disabled'].map((a) => inTheme(theme, `<span class="${wrap}"><select class="form-input"${a}></select></span>`, 'select'));
      assert.notEqual(off.read('color'), free.read('color'), `${wrap} ${theme}`);
      assert.match(off.read('cursor') ?? '', /^(?:not-allowed|default)$/);
      // Der Hover der erhoehten Flaeche kommt in einer Formularzeile nicht vor.
      assert.ok(off.worst(off.read('color') ?? '', GROUNDS.filter((g) => g !== '--color-surface-elevated-hover')) >= 4.5, `${wrap} ${theme}`);
    }
  }
});

test('R18: eine Feldhaut - 1px am 3:1-Minimum, eine Fuellung, eine enge Zeile, der Fokus in der Stimme', () => {
  for (const theme of /** @type {const} */ (['light', 'dark'])) {
    const { read, tok, worst } = inTheme(theme, FIELD, 'input');
    assert.equal(read('border'), `1px solid ${tok('--color-border-control')}`);
    assert.equal(read('background-color'), tok('--color-field-bg'));
    assert.ok(Number(contrastRatio(tok('--color-text-placeholder'), tok('--color-field-bg'))) >= 4.5, `${theme}: Platzhalter`);
    const edge = worst(tok('--color-border-control'), ['--color-surface', '--color-surface-work', '--color-surface-raised', '--color-bg']);
    assert.ok(edge >= 3 && edge <= 3.3, `${theme}: die Kante haelt ${edge.toFixed(2)}:1`);
    // Dunkel ist das Feld eine Mulde ueber der Karte, kein Loch.
    if (theme === 'dark') assert.ok(Number(contrastRatio(tok('--color-field-bg'), '#000000')) > Number(contrastRatio(tok('--color-surface'), '#000000')));
  }
  // Die enge Zeile haelt den Inhalt unter der Mindesthoehe: sonst ist ein input hoeher als ein select.
  assert.deepEqual(offenders('input.form-input, select.form-input', 400, (el, read) => {
    if (/^(?:checkbox|radio|color|range|hidden|file)$/.test(el.getAttribute('type') ?? '')) return null;
    if (read(el, 'line-height', PHONE) !== token('--line-height-snug')) return 'lockere Zeile';
    const [border, width, ground] = ['border', 'border-width', 'background-color'].map((p) => read(el, p, PHONE));
    if (/(?:1\.5|2)px/.test(`${border} ${width}`)) return `Kante ${border}`;
    return ![token('--color-field-bg'), 'transparent', null].includes(ground) && !el.hasAttribute('disabled') && `zweite Fuellung ${ground}`;
  }), []);
  const focused = new Set(['focus', 'focus-visible']);
  const voices = [token('--color-accent'), token('--color-danger'), 'transparent', null];
  const tones = fieldForms('.form-input, .quick-add__input, .quick-add__qty, .quick-add__cat, .page-search__input')
    .map(({ m, css, el }) => ({ at: `${m.page} ${nameOf(el)}`, color: val(css, el, 'border-color', PHONE, { state: live(new Map([[el, focused]])) }) }));
  assert.ok(tones.filter(({ color }) => color === token('--color-accent')).length >= 40, 'Reichweite');
  assert.deepEqual(tones.filter(({ color }) => !voices.includes(color)), []);
});

test('R18: eine Auswahl zeichnet ihr eigenes Zeichen am Zeilenende, ein Zahlfeld keine Pfeile', () => {
  const css = appCss();
  const select = (/** @type {string} */ dir, attrs = '') => elementOf(`<html dir="${dir}"><select class="form-input"${attrs}></select></html>`, 'select');
  const ltr = select('ltr');
  assert.deepEqual(['appearance', 'background-image', 'padding-inline-end'].map((p) => val(css, ltr, p, PHONE)), ['none', token('--field-chevron'), token('--space-8')]);
  assert.match(val(css, ltr, 'background-position', PHONE) ?? '', /^right/);
  assert.match(val(css, select('rtl'), 'background-position', PHONE) ?? '', /^left/);
  assert.equal(val(css, select('ltr', ' multiple'), 'appearance', PHONE), null, 'eine Liste behaelt ihr natives Bild');
  const chevron = (/** @type {string} */ html, env = PHONE) => css.resolve('var(--field-chevron)', elementOf(html, 'html'), { env });
  const night = { ...PHONE, media: { ...PHONE.media, 'prefers-color-scheme': 'dark' } };
  assert.notEqual(chevron('<html data-theme="dark"></html>'), chevron('<html data-theme="light"></html>'));
  assert.equal(chevron('<html></html>', night), chevron('<html data-theme="dark"></html>'), 'beide Wege ins Dunkle');
  const number = elementOf('<input type="number" class="form-input">', 'input');
  assert.equal(val(css, number, '-moz-appearance', PHONE), 'textfield');
  assert.equal(val(css, number, '-webkit-appearance', PHONE, { pseudo: '-webkit-inner-spin-button' }), 'none');
});

test('Wetterkachel: sie richtet sich nach ihrer Groesse, nicht nach dem Fenster', () => {
  const css = appCss('dashboard.css');
  /** @param {string} size @param {string} part @param {string} prop @param {number} width @param {Env} [env] */
  const read = (size, part, prop, width, env = DESKTOP) => {
    const el = elementOf(`<div class="dashboard"><div class="widget-wrapper widget-size--${size}"><div class="weather-widget widget"><div class="weather-widget__inner"><div class="weather-widget__meta"></div><div class="weather-forecast"></div></div></div></div></div>`, part);
    return val(css, el, prop, env, { containers: { 'dashboard-widget': width } });
  };
  const wrapper = first('dashboard', '.widget-wrapper');
  assert.match(val(wrapper.css, wrapper.el, 'container', DESKTOP) ?? '', /^dashboard-widget\s*\/\s*inline-size$/);
  for (const env of [PHONE, DESKTOP]) {
    assert.notEqual(read('2x2', '.weather-widget__inner', 'flex-direction', 479, env), 'row', `schmal, Fenster ${env.viewport}`);
    assert.equal(read('2x2', '.weather-widget__inner', 'flex-direction', 480, env), 'row', `breit, Fenster ${env.viewport}`);
  }
  for (const part of ['.weather-widget__meta', '.weather-forecast']) assert.equal(read('1x1', part, 'display', 300), 'none', `1x1: ${part}`);
  for (const size of ['2x1', '3x1', '4x1']) assert.equal(read(size, '.weather-widget__meta', 'display', 700), 'none', size);
  assert.notEqual(read('2x2', '.weather-widget__meta', 'display', 700), 'none', 'Gegenprobe');
});

test('Notizkachel: eine, zwei oder drei Spalten nach ihrer eigenen Breite', () => {
  const css = appCss('dashboard.css');
  const grid = elementOf('<div class="notes-grid-widget"></div>', 'div');
  const columns = [419, 420, 619, 620].map((width) => val(css, grid, 'grid-template-columns', PHONE, { containers: { 'dashboard-widget': width } }));
  assert.deepEqual(columns, ['1fr', 'repeat(2, minmax(0, 1fr))', 'repeat(2, minmax(0, 1fr))', 'repeat(3, minmax(0, 1fr))']);
});

test('Uebersicht: eine Kachel traegt keine Akzentkappe, ihr Kopfknopf misst 44px am Finger und 40px am Zeiger', () => {
  assert.deepEqual(offenders('.dashboard-overview, .today-cockpit, .widget, .housekeeping-card', 60, (el, read) => {
    const cap = ['border-top', 'border-block-start'].map((p) => read(el, p, DESKTOP)).find((v) => v && !/^(?:0|none|1px)/.test(v));
    if (cap) return `Kappe ${cap}`;
    const before = read(el, 'height', DESKTOP, 'before');
    return before != null && el.classList.contains('widget') && 'Glanzkante';
  }), []);
  const css = appCss('dashboard.css');
  const btn = elementOf('<div class="dashboard"><button class="btn btn--secondary btn--icon dashboard-icon-btn"></button></div>', 'button');
  for (const [env, size] of /** @type {const} */ ([[PHONE, 44], [DESKTOP, 40]])) {
    for (const axis of /** @type {const} */ (['width', 'height'])) assert.equal(side((el, prop, e) => val(css, el, prop, e), btn, axis, env), size, `${env.viewport}px ${axis}`);
  }
});

test('#1372: die Felder der Einkaufs-Schnellzeile dehnen sich mit ihr, die Kategorie bekommt mehr als die Menge', () => {
  const { css, el: form } = first('shopping', '.quick-add__form');
  for (const env of [PHONE, DESKTOP, WIDE]) {
    const tracks = (val(css, form, 'grid-template-columns', env) ?? '').match(/minmax\([^)]*\)|\S+/g) ?? [];
    assert.equal(tracks.at(-1), 'auto', `${env.viewport}px: der Knopf ist so breit wie sein Wort`);
    // Ein uebersetzter Platzhalter kennt keine feste Breite.
    const shares = tracks.slice(0, -1).map((t) => Number(/^minmax\((?:0|[\d.]+rem), ?([\d.]+)fr\)$/.exec(t)?.[1] ?? NaN));
    assert.ok(shares.length >= 2 && shares.every((n) => n > 0), `${env.viewport}px: ${tracks}`);
    const [qty, cat] = shares.slice(-2);
    assert.ok(cat > qty, `${env.viewport}px: Kategorie ${cat}fr, Menge ${qty}fr`);
  }
  assert.equal(val(css, one(form, '.quick-add__input-wrap'), 'grid-column', PHONE), '1 / -1', 'am Telefon steht der Name allein');
  for (const name of ['input', 'qty', 'cat']) {
    const field = one(form, `.quick-add__${name}`);
    for (const env of [PHONE, DESKTOP]) assert.equal(val(css, field, 'height', env), null, `${name}: keine feste Hoehe`);
    assert.ok(len(val(css, field, 'min-height', PHONE)) >= 44, name);
    if (name !== 'input') assert.equal(val(css, field, 'text-overflow', PHONE), 'ellipsis', `${name}: was nicht passt, endet mit Punkten`);
  }
});

test('Zeilensteuerungen messen am Finger ein volles Ziel', () => {
  for (const [selector, least] of /** @type {const} */ ([['.task-status-btn', 10], ['.item-check', 10], ['.note-card__pin', 20], ['.note-card__more', 20]])) {
    assert.deepEqual(offenders(selector, least, (el, read) => {
      // Der Ring liegt schmal in der Zeile; getippt wird sein ::before.
      const size = /** @type {const} */ (['width', 'height']).map((axis) => Math.max(side(read, el, axis, PHONE), side((x, p, e) => read(x, p, e, 'before'), el, axis, PHONE)));
      return size.some((v) => v < 44) && `${size}`;
    }), [], selector);
  }
});

test('R16: der Wert einer Kennzahlkarte steht in der Seitenspalte auf Title 1, sonst nach der Breite der Reihe', () => {
  const css = appCss('budget.css');
  const size = (/** @type {string} */ wrap, /** @type {string} */ cls, /** @type {number} */ grid) => val(css, elementOf(
    `<div class="${wrap}"><div class="metric-grid${cls}"><div class="metric-card"><p class="metric-card__value"></p></div></div></div>`, '.metric-card__value'), 'font-size', WIDE, { containers: { 'metric-grid': grid } });
  assert.deepEqual([900, 600, 400].map((w) => size('x', '', w)), ['--text-3xl', '--text-2xl', '--text-xl'].map(token), 'die Leiter');
  // Eine 300px-Zeile klemmte den Wert der Seitenspalte auf Title 3.
  for (const [wrap, cls] of [['page-columns__rail', ''], ['x', ' metric-grid--rail'], ['budget-overview__aside', '']]) assert.equal(size(wrap, cls, 300), token('--text-3xl'), `${wrap}${cls}`);
  // Kein Modul setzt daneben einen eigenen Grad; 17px traegt nur die Reihe unter einer Leitzahl.
  const steps = ['--text-3xl', '--text-2xl', '--text-xl'].map(token);
  assert.deepEqual(offenders('.metric-card__value', 20, (el, read) => {
    if (el.closest('.metric-card--lead')) return null; // die Leitzahl hat ihre eigene Rolle (panel.css)
    const led = el.closest('.metric-grid--led');
    const got = read(el, 'font-size', DESKTOP);
    return !(led ? [token('--type-card-title')] : steps).includes(String(got)) && `${got}`;
  }), []);
});

test('R16: Konten, Darlehen und Abos fuehren EINE Kurzzeile, keine Kennzahlkarte daneben', () => {
  for (const [page, states] of /** @type {const} */ ([['budget', ['admin-accounts', 'admin-loans']], ['subscriptions', ['admin']]])) {
    for (const state of states) {
      const { root } = master(page, state);
      const lines = root.querySelectorAll('.budget-glance__row');
      assert.equal(lines.length, 1, `${page}/${state}: eine Kurzzeile`);
      // Ohne Aufklapp-Ziel ist die Zeile ein Zeichen, kein Knopf.
      assert.ok(lines[0].classList.contains('budget-glance__row--static') && lines[0].tag !== 'button', `${page}/${state}`);
      assert.equal(root.querySelectorAll('.metric-grid, .metric-card').length, 0, `${page}/${state}: kein Kennzahlturm`);
    }
  }
});

test('R18: der Hover einer waehlbaren Kennzahlkarte hebt den Schatten, der Ring gehoert der Auswahl', () => {
  const css = appCss('budget.css');
  const shadow = (/** @type {string} */ cls, /** @type {string[]} */ states, env = DESKTOP) => {
    const el = elementOf(`<button class="metric-card metric-card--select${cls}"></button>`, 'button');
    return val(css, el, 'box-shadow', env, { state: live(new Map([[el, new Set(states)]])) }) ?? '';
  };
  const ring = (/** @type {string} */ value) => /inset 0 0 0 2px/.test(value);
  assert.ok(shadow('', ['hover']).includes(token('--shadow-md') ?? '-') && !ring(shadow('', ['hover'])), shadow('', ['hover']));
  assert.equal(shadow('', ['hover'], PHONE), shadow('', [], PHONE), 'am Finger bleibt kein Hover haengen');
  assert.ok(ring(shadow(' is-active', [])) && shadow(' is-active', []).includes(token('--shadow-sm') ?? '-'), 'der Ring liegt ueber dem Schatten der Karte');
  assert.ok(ring(shadow(' is-active', ['hover'])) && shadow(' is-active', ['hover']).includes(token('--shadow-md') ?? '-'));
});

test('R16/R24: das Einstellungsblatt hat eine Stufenleiter - Abschnitt, Karte, Gruppenlabel', () => {
  const roles = /** @type {const} */ ([
    ['.settings-section__title', '--type-section-title'], ['.settings-card__title', '--type-card-title'],
    ['.settings-scope__title, .settings-shell__navigation-heading, .settings-overview__heading, .settings-navigation-group__title', '--text-xs'],
  ]);
  for (const [selector, size] of roles) {
    assert.deepEqual(offenders(selector, 3, (el, read) => read(el, 'font-size', DESKTOP) !== token(size) && `${read(el, 'font-size', DESKTOP)}`), [], selector);
  }
  const css = appCss('settings.css');
  // Keine Rolle haengt an der Reichweite: in ihr steht alles auf derselben Stufe.
  for (const cls of ['settings-section__title', 'settings-card__title']) {
    const [bare, scoped] = [`<h2 class="${cls}"></h2>`, `<section class="settings-scope"><h2 class="${cls}"></h2></section>`].map((html) => val(css, elementOf(html, 'h2'), 'font-size', DESKTOP));
    assert.equal(scoped, bare, cls);
  }
});

test('R18: die leere Brettspalte zeichnet ihr Ablageziel erst, wenn eine Karte gezogen wird', () => {
  const css = appCss('tasks.css');
  const board = (/** @type {string} */ card) => elementOf(`<div class="kanban-board"><div class="kanban-col"><p class="kanban-col__empty"></p></div><div class="kanban-col"><div class="kanban-card${card}"></div></div></div>`, '.kanban-col__empty');
  assert.equal(val(css, board(''), 'border-color', DESKTOP) ?? 'transparent', 'transparent');
  assert.match(val(css, board(''), 'border', DESKTOP) ?? '', /dashed transparent$/);
  assert.equal(val(css, board(' sortable-chosen'), 'border-color', DESKTOP), token('--color-accent'));
});

// ------------------------------------------------------------------
// Knoepfe, Koepfe, Kalenderzeilen (bis 2026-12-28 Regex in test-frontend-audit.js)
// ------------------------------------------------------------------

test('R17 E6: im Dialogfuss misst ein Icon-Knopf am Zeiger so hoch wie seine Nachbarn', () => {
  const css = appCss();
  for (const foot of ['modal-panel__footer', 'detail-view__footer']) {
    const icon = elementOf(`<div class="${foot}"><button class="btn btn--icon btn--secondary"></button><button class="btn btn--primary">x</button></div>`, '.btn--icon');
    const text = /** @type {El} */ (icon.parentElement?.children[1]);
    const height = (/** @type {El} */ el, /** @type {Env} */ env) => Math.max(...['height', 'min-height'].map((prop) => val(css, el, prop, env)).filter(Boolean).map(len));
    assert.equal(height(icon, DESKTOP), len(token('--target-md')), `${foot} am Zeiger`);
    assert.equal(height(icon, DESKTOP), height(text, DESKTOP), `${foot}: wie der Textknopf daneben`);
    assert.ok(height(icon, PHONE) >= 44, `${foot} am Finger`);
  }
});

test('R16: ein Abschnittstitel als Weg ist ein Baustein und ein volles Ziel hoch', () => {
  const looks = ['min-height', 'color', 'display', 'font-size', 'text-decoration', 'padding-inline'];
  const plain = elementOf('<html><body><button class="section-title-link">x</button></body></html>', 'button');
  const wanted = looks.map((prop) => val(appCss(), plain, prop, PHONE));
  assert.ok(len(wanted[0]) >= 44, `ein volles Ziel: ${wanted[0]}`);
  const same = offenders('.section-title-link', 2, (el, read) => looks.filter((prop, i) => read(el, prop, PHONE) !== wanted[i]).join() || null);
  assert.deepEqual(same, []);
  assert.deepEqual(pagesOf(drawing('.section-title-link')).filter((page) => ['rewards', 'calendar'].includes(page)).sort(), ['calendar', 'rewards']);
});

test('R16: die Aufgabenzeile der Haushaltshilfe hat EIN Ziel; erledigen und loeschen liegen im Wisch und im Dialog', () => {
  const rows = drawing('.housekeeping-task', (m) => m.page === 'housekeeping').flatMap(({ els }) => els);
  assert.ok(rows.length >= 1, 'Reichweite: der Abzug zeichnet eine Arbeit');
  for (const row of rows) {
    assert.equal(row.querySelectorAll('[data-edit-task]').length, 1);
    assert.equal(row.querySelectorAll('.row-action, .list-row__actions').length, 0, 'Stift und Papierkorb stehen nicht in der Zeile');
  }
});

test('die Uebersicht hat eine Hauptueberschrift, ihre Karten sprechen eine Stufe leiser, und kein Wort bricht mitten durch', () => {
  const titled = drawing('.dashboard-overview__title');
  for (const { m } of titled) assert.equal(m.root.querySelectorAll('h1').length, 1, `${m.page}/${m.state}: eine Hauptueberschrift`);
  const { css, el: title, m } = first('dashboard', '.dashboard-overview__title');
  assert.equal(title.tag, 'h2');
  const value = one(m.root, '.today-cockpit-card__value');
  assert.ok(Number(fontSize(css, value, PHONE)) < Number(fontSize(css, one(m.root, '.today-cockpit__header h2'), PHONE)), 'der Wert steht unter seinem Abschnittstitel');
  for (const el of [title, value]) assert.deepEqual([val(css, el, 'overflow-wrap', PHONE), val(css, el, 'word-break', PHONE)], ['normal', 'normal'], nameOf(el));
});

test('R19: die Pfeile eines Zeitraum-Steppers stehen auf jeder Seite neutral', () => {
  const ARROW = '.period-stepper__prev, .period-stepper__next';
  const pages = pagesOf(drawing(ARROW));
  for (const page of ['meals', 'calendar', 'budget']) assert.ok(pages.includes(page), `${page} zeichnet den geteilten Stepper`);
  const neutral = val(appCss(), elementOf('<html><body><button class="btn btn--icon"></button></body></html>', 'button'), 'color', PHONE);
  assert.deepEqual(offenders(ARROW, 6, (el, read) => read(el, 'color', PHONE) !== neutral && String(read(el, 'color', PHONE))), []);
});

test('ein klebender Abschnittskopf liegt ueber den Karten, die unter ihm durchlaufen', () => {
  for (const [page, selector] of [['meals', '.day-header'], ['calendar', '.agenda-day__header'], ['contacts', '.contact-group__header']]) {
    const { css, el } = first(page, selector);
    const sticky = [PHONE, DESKTOP].filter((env) => val(css, el, 'position', env) === 'sticky');
    assert.ok(sticky.length > 0, `${page}: ${selector} klebt`);
    for (const env of sticky) assert.equal(val(css, el, 'z-index', env), token('--z-sticky'), `${page}: ${selector}`);
  }
});

test('ein verstecktes Element bleibt versteckt, auch wenn seine Klasse eine Anzeige setzt', () => {
  const css = appCss('calendar.css');
  for (const cls of ['btn btn--icon', 'btn btn--danger', 'form-pair', 'row-action']) {
    assert.equal(val(css, elementOf(`<button class="${cls}" hidden></button>`, 'button'), 'display', PHONE), 'none', cls);
  }
});

test('der Grund der Seite ist deckend, und die Farbe einer Notiz faerbt ihre Karte nur an', () => {
  const { css, el } = first('shell', '.app-content');
  assert.equal(val(css, el, 'background-color', PHONE), token('--color-bg'));
  const { css: notes, el: card } = first('notes', '.note-card[data-id]');
  // Ein Browser, der color-mix() kann: der Rueckfall aus reset.css gilt nicht.
  const modern = { ...PHONE, supports: () => true };
  assert.match(String(val(notes, card, 'background', modern)), /^color-mix\(in srgb, #FFEB3B 16%, #FFFFFF\)$/i);
  assert.equal(val(notes, card, 'color', PHONE), token('--color-text-primary'), 'die Schrift rechnet nicht mit der Zettelfarbe');
  assert.match(card.getAttribute('style') ?? '', /--note-color:/, 'sie reist als Variable');
});

// ------------------------------------------------------------------
// Leseansichten (components/detail-view/): Popover, Zeilen, Fuss
// ------------------------------------------------------------------

test('R18, R24: der Titel eines Lese-Popovers traegt die Rolle des Blatts, und die Karte nimmt den Fokus ohne Ring', () => {
  for (const page of ['calendar', 'meals']) {
    const { css, el: title } = first(page, '.detail-popover__title');
    assert.equal(val(css, title, 'font-size', DESKTOP), token('--type-section-title'), page);
    const card = first(page, '.detail-popover').el;
    const focused = live(new Map([[card, new Set(['focus', 'focus-visible'])]]));
    assert.equal(val(css, card, 'outline', DESKTOP, { state: focused }), 'none', `${page}: ein Ring um eine Karte verspraeche eine Bedienung`);
  }
});

test('Loeschen steht am Anfang des Fusses, der Rest am Ende', () => {
  // Dass die Seite logisch geschrieben ist (RTL): test-detail-view.js.
  assert.deepEqual(offenders('.detail-view__footer .detail-view__action--start', 6, (el, read) => {
    const end = read(el, 'margin-inline-end', DESKTOP);
    return end !== 'auto' && String(end);
  }), []);
});

test('R19: schmal stehen Label und Wert einer Textzeile des Inventars in einer Zeile, der Wert am Ende', () => {
  const { css, el: row } = first('inventory', '.detail-view--inline-rows .detail-row--text:not(.detail-row--multiline)');
  const read = (/** @type {string} */ sel, /** @type {string} */ prop, /** @type {Env} */ env) => val(css, /** @type {El} */ (row.querySelector(sel)), prop, env);
  assert.equal(read('.detail-row__text', 'flex-flow', PHONE), 'row wrap', 'ein langer Wert bricht unter das Label');
  assert.equal(read('.detail-row__value', 'text-align', PHONE), 'end');
  assert.notEqual(read('.detail-row__text', 'flex-flow', DESKTOP), 'row wrap');
});

test('Aufgabe am Telefon: Bearbeiten ist im Fuss ein Stift ohne Wort, Erledigen behaelt seins', () => {
  const css = appCss();
  const foot = (/** @type {string} */ id) => elementOf(`<div class="modal-panel"><div class="detail-view__footer"><button class="btn task-detail__more"></button>
    <button class="btn btn--secondary" id="detail-view-edit"><i></i><span class="btn__label">A</span></button>
    <button class="btn btn--primary" id="task-detail-finish"><i></i><span class="btn__label">B</span></button></div></div>`, `#${id} .btn__label`);
  assert.equal(val(css, foot('detail-view-edit'), 'position', PHONE), 'absolute');
  assert.notEqual(val(css, foot('task-detail-finish'), 'position', PHONE), 'absolute');
  assert.notEqual(val(css, foot('detail-view-edit'), 'position', DESKTOP), 'absolute');
});

test('#3947: several actions of a row stay one group at its end, beside the value or below it', () => {
  const css = appCss();
  const row = (/** @type {string} */ sel, /** @type {string} */ actions) => elementOf(`<div class="detail-view"><div class="detail-row"><i class="detail-row__icon"></i><div class="detail-row__text"></div>${actions}</div></div>`, sel);
  const BUTTON = '<button class="btn btn--sm detail-row__action"></button>';
  const GROUP = `<div class="detail-row__actions">${BUTTON}${BUTTON}</div>`;
  const read = (/** @type {El} */ el, /** @type {string[]} */ props) => Object.fromEntries(props.map((prop) => [prop, val(css, el, prop, PHONE)]));
  assert.deepEqual(read(row('.detail-row__actions', GROUP), ['display', 'flex-wrap', 'justify-content', 'margin-inline-start', 'max-width', 'min-width', 'flex-shrink']),
    { display: 'flex', 'flex-wrap': 'wrap', 'justify-content': 'flex-end', 'margin-inline-start': 'auto', 'max-width': '100%', 'min-width': '0', 'flex-shrink': '0' });
  assert.ok(len(val(css, row('.detail-row__actions', GROUP), 'gap', PHONE)) > 0);
  assert.equal(val(css, row('.detail-row__action', BUTTON), 'margin-inline-start', PHONE), 'auto', 'one action alone finds the end itself');
  for (const nth of ['first', 'last']) {
    assert.deepEqual(read(row(`.detail-row__action:${nth}-child`, GROUP), ['margin-inline-start', 'margin-block-start']), { 'margin-inline-start': '0', 'margin-block-start': '0' }, `the ${nth} of the group`);
  }
  for (const actions of [BUTTON, GROUP]) {
    assert.equal(val(css, row('.detail-row', actions), 'flex-wrap', PHONE), 'wrap');
    assert.equal(val(css, row('.detail-row__text', actions), 'flex', PHONE), '1 1 8rem');
  }
});

test('ohne Bewegung oeffnet und schliesst eine Leseansicht ohne Uebergang, sonst mit', () => {
  const css = appCss();
  const still = { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-reduced-motion': 'reduce' } };
  for (const [cls, prop] of [['modal-panel modal-panel--resizing', 'transition'], ['detail-popover', 'animation'], ['detail-pane--enter', 'animation'], ['detail-popover detail-popover--closing', 'animation']]) {
    const el = elementOf(`<div class="${cls}"></div>`, 'div');
    assert.equal(val(css, el, prop, still), 'none', cls);
    assert.notEqual(val(css, el, prop, DESKTOP) ?? 'none', 'none', cls);
  }
});

// ------------------------------------------------------------------
// Was verborgen ist, haelt seinen Platz oder nimmt keinen Zeiger
// ------------------------------------------------------------------

/** Ein Element unter dem Zeiger (oder mit dem Fokus darin), sein Weg nach oben mit. @param {El} el @param {string} name */
const reached = (el, name) => {
  const more = new Map();
  for (let at = /** @type {any} */ (el); at; at = at.parentElement) more.set(at, new Set([name]));
  return live(more);
};

test('was erst unter dem Zeiger oder mit dem Fokus erscheint, nimmt vorher keinen Klick', async () => {
  /** @type {Set<string>} */
  const wrong = new Set();
  const done = new Set();
  /** @type {Set<string>} */
  const revealed = new Set();
  /** @param {string} where @param {any} css @param {any} root @param {Env} env */
  const ask = (where, css, root, env) => {
    const rest = live();
    for (const el of candidates(css, root, 'opacity', /^0$/)) {
      const key = `${where} ${el.parentElement?.className} > ${el.className}`;
      if (done.has(key)) continue;
      done.add(key);
      if (val(css, el, 'opacity', env, { state: rest }) !== '0') continue;
      const shows = ['hover', 'focus-within'].some((name) => val(css, el, 'opacity', env, { state: reached(el, name) }) === '1');
      if (!shows) continue;
      // Ein Wort der eingeklappten Seitenleiste ist Text, kein Ziel.
      if (el.classList.contains('nav-item__label') || el.classList.contains('nav-section-label')) continue;
      revealed.add(el.className);
      if (val(css, el, 'pointer-events', env, { state: rest }) !== 'none' && val(css, el, 'visibility', env, { state: rest }) !== 'hidden') wrong.add(`${where}: ${nameOf(el)}`);
    }
  };
  for (const m of MASTERS) ask(`${m.sheet} ${m.width}`, appCss(m.sheet), m.root, m.env);
  assert.ok(done.size >= 40, `Reichweite: ${done.size} im Ruhezustand unsichtbare Elemente gefragt`);
  // Die eingeklappte Seitenleiste zeichnet kein Abzug.
  await withShell({ width: 1280 }, ({ doc, app }) => {
    /** @type {any} */ (doc.documentElement).classList.add('sidebar-collapsed');
    ask('eingeklappte Seitenleiste', appCss(), app, DESKTOP);
  });
  assert.ok(revealed.has('nav-sidebar__account-chevron'), `Reichweite: eingeblendet wird ${[...revealed]}`);
  assert.deepEqual([...wrong], []);
});

test('der Griff der Einzelzeile bleibt unsichtbar stehen: die Bedienzone springt nicht (Re-Critique 2026-10-17, A2)', () => {
  // `display: none` rueckte Menge, Avatare und Mehr-Knopf der Einzelzeile um die Griffbreite nach rechts (Einkauf 390: 276 -> 314).
  const seen = new Set();
  for (const { m, css, els } of drawing('.row-carrier > .swipe-row .list-row__drag', ({ page }) => /shopping|tasks/.test(page))) {
    // Am Telefon steht der Griff erst beim Sortieren.
    for (const page of m.root.querySelectorAll('.tasks-page, .shopping-page')) page.classList.add('is-sorting');
    const state = live();
    const shown = (/** @type {El} */ el) => val(css, el, 'display', m.env, { state }) !== 'none';
    const alone = els.filter((el) => el.closest('.row-carrier')?.children.length === 1);
    if (!els.some((el) => !alone.includes(el) && shown(el))) continue;
    for (const el of alone) {
      seen.add(`${m.page} ${m.width}`);
      assert.deepEqual([shown(el), val(css, el, 'visibility', m.env, { state })], [true, 'hidden'], `${m.page}/${m.state}`);
      const main = /** @type {El | null} */ (el.closest('.task-card__main'));
      const columns = main && val(css, main, 'grid-template-columns', m.env, { state });
      if (columns && m.width < 640) assert.match(columns, /1fr\) auto auto/, `${m.page}/${m.state}: die Spalte des Griffs fehlt`);
    }
  }
  for (const where of ['shopping 1280', 'tasks 1280', 'tasks 375']) assert.ok(seen.has(where), `Reichweite: ${where} in ${[...seen]}`);
});

test('der Ruecksprung auf heute ist im laufenden Zeitraum unsichtbar und haelt seinen Platz (PR #1200)', () => {
  const hits = drawing('.btn.is-current');
  assert.ok(new Set(hits.map(({ m }) => m.page)).size >= 5, `Reichweite: ${pagesOf(hits)}`);
  let measured = 0;
  for (const { m, css, els } of hits) for (const el of els) {
    assert.equal(val(css, el, 'visibility', m.env), 'hidden', m.page);
    const display = val(css, el, 'display', m.env);
    el.classList.remove('is-current');
    const [elsewhere, position] = [val(css, el, 'display', m.env), val(css, el, 'position', m.env)];
    el.classList.add('is-current');
    // Am Telefon liegt er auf dem Wert selbst und nimmt keinen Platz ein.
    if (position === 'absolute') continue;
    measured += 1;
    // Aus dem Fluss genommen liefe der Pfeil daneben mit jedem Wechsel unter dem Finger weg.
    assert.equal(display, elsewhere, `${m.page} ${m.width}: im laufenden Zeitraum eine andere Box`);
  }
  assert.ok(measured >= 20, `Reichweite: ${measured} Knoepfe im Fluss`);
});

test('der Wochenkopf der Mahlzeiten kuerzt sein Datum und haelt „Heute" am Telefon auf Pfeilbreite, in einer Zeile (PR #1200)', () => {
  const phone = at(PHONE, { width: 320 });
  const label = first('meals', '.week-nav__label');
  assert.deepEqual(['overflow', 'text-overflow', 'white-space'].map((p) => val(label.css, label.el, p, phone)), ['hidden', 'ellipsis', 'nowrap'], 'sonst malt der Text unter den Pfeil');
  const today = first('meals', '.week-nav__today');
  assert.equal(len(val(today.css, today.el, 'min-width', phone)), len(val(today.css, today.el, 'min-height', phone)), 'schmal ein Icon-Knopf, kein Wort in der Breite der Sprache');
  assert.notEqual(val(today.css, today.el, 'flex-basis', phone), '100%');
  const nav = first('meals', '.week-nav');
  for (const env of [phone, WIDE]) assert.notEqual(val(nav.css, nav.el, 'flex-wrap', env), 'wrap', 'keine eigene Zeile fuer „Heute"');
});

test('die Symbolauswahl gibt ihre Hoehe an das Raster weiter: der Fuss bleibt im Bild', () => {
  // Die Regel stand an einer Klasse, die kein Markup trug: das Raster wuchs, und Entfernen/Abbrechen lagen unter der Kante.
  const { css, el: results } = first('components-waste', '.icon-picker__results');
  const phone = { ...PHONE, viewportHeight: 568 };
  const dialog = /** @type {El} */ (results.closest('dialog'));
  assert.notEqual(val(css, dialog, 'max-height', phone) ?? 'none', 'none', 'Vorbedingung: der Dialog ist gedeckelt');
  assert.notEqual(results.parentElement, dialog, 'Reichweite: zwischen Dialog und Raster steht der Wrapper');
  for (let el = results.parentElement; el && el !== dialog; el = el.parentElement) {
    assert.deepEqual(['display', 'flex-direction', 'min-height'].map((p) => val(css, el, p, phone)), ['flex', 'column', '0'], nameOf(el));
    assert.notEqual(val(css, el, 'max-height', phone) ?? 'none', 'none', nameOf(el));
  }
  assert.equal(val(css, results, 'overflow-y', phone), 'auto');
});

test('Sync-Konten: eine lange Adresse sprengt am Telefon die Spalte nicht, und genau EIN Rahmen umschliesst das Konto', () => {
  const lists = drawing('.settings-sync-accounts');
  assert.ok(pagesOf(lists).length >= 5, `Reichweite: ${pagesOf(lists)}`);
  for (const { m, css, els } of lists) for (const el of els) assert.equal(val(css, el, 'grid-template-columns', PHONE), 'minmax(0, 1fr)', m.page);
  for (const { m, css, els } of drawing('.settings-status-summary__details li')) for (const el of els) assert.equal(val(css, el, 'overflow-wrap', PHONE), 'anywhere', m.page);
  const accounts = drawing('.caldav-account-item');
  assert.ok(accounts.length >= 3, `Reichweite: ${pagesOf(accounts)}`);
  let inner = 0;
  for (const { m, css, els } of accounts) for (const el of els) {
    assert.equal(val(css, el, 'border-top-style', PHONE), 'solid', m.page);
    // Aus der Tinte gemischt: --color-border ist im dunklen Theme dunkler als die Karte (1,06:1), ein Glas-Token auf Weiss unsichtbar.
    assert.ok(String(val(css, el, 'border-top-color', PHONE)).includes(String(token('--color-text-primary'))), m.page);
    for (const part of el.querySelectorAll('.settings-status-summary, .settings-disclosure')) {
      inner += 1;
      assert.ok(['0', '0px', 'none'].some((none) => [val(css, part, 'border-left-width', PHONE), val(css, part, 'border-left-style', PHONE)].includes(none)), `${m.page}: ${nameOf(part)} rahmt ein zweites Mal`);
    }
  }
  assert.ok(inner >= 3, 'Reichweite: Statuszeile und Kalenderliste im Konto');
});

// ------------------------------------------------------------------
// Fokusring, FAB, Zielgroesse (bis 2026-12-29 Regex in test-frontend-audit.js)
// ------------------------------------------------------------------

test('jeder Fokusring hat die eine Breite, die Ringfarbe seiner Umgebung und einen der beiden Abstaende', () => {
  // Sechs Spezifikationen standen nebeneinander; beim Durchtabben sprangen Farbe und Abstand.
  // Wer eine andere Farbe braucht, setzt `--focus-ring-color` um (Gefahr, FAB, Konto), nicht den Ring.
  // `prefers-contrast` hebt die Breite: ein woertlich geschriebener Ring gleicht dem Token nur ohne diese Vorgabe.
  const CONTRAST = { ...WIDE, media: { ...WIDE.media, 'prefers-contrast': 'more' } };
  const more = (/** @type {string} */ name) => String(appCss().resolve(`var(--focus-ring-${name})`, elementOf('<html><body></body></html>', 'body'), { env: CONTRAST }));
  const [width, ...offsetsMore] = [more('width'), len(more('offset')), len(more('offset-inset'))];
  assert.notEqual(width, token('--focus-ring-width'), 'Reichweite: hoher Kontrast hebt die Breite');
  const plain = `${token('--focus-ring-width')} solid ${token('--focus-ring-color')}`;
  const offsets = [token('--focus-ring-offset'), token('--focus-ring-offset-inset')].map((v) => len(v));
  const recolor = appCss().rules.filter((r) => r.decls.some((/** @type {any} */ d) => d.prop === '--focus-ring-color')).flatMap((r) => r.selectors).filter((s) => !/^(?::root|html)$/.test(s));
  const recolors = (/** @type {El} */ el, /** @type {any} */ state) => recolor.some((s) => matchesComplex(s, el, state));
  let [rings, after] = [0, 0];
  const wrong = new Set();
  /** @type {Map<string, string[]>} */
  const rulesOf = new Map();
  const asked = new Set();
  for (const { m, css, els } of drawing('button, a[href], input, select, textarea, summary, [tabindex="0"]')) {
    const selectors = rulesOf.get(m.sheet) ?? css.rules.filter((r) => r.decls.some((/** @type {any} */ d) => /^(?:outline|--focus-ring-color)/.test(d.prop))).flatMap((r) => r.selectors).filter((s) => !/::(?!after)/.test(s));
    rulesOf.set(m.sheet, selectors);
    for (const el of els) {
      const state = live(new Map([[el, new Set(['focus', 'focus-visible'])]]));
      // Wen dieselben Ringregeln treffen, der hat denselben Ring: die Kaskade antwortet einmal je Satz.
      const key = [m.sheet, ...selectors.flatMap((s, i) => (matchesComplex(s.replace('::after', ''), el, /** @type {any} */ (state)) ? [i] : []))].join();
      if (asked.has(key)) continue;
      asked.add(key);
      // Tag im Monatsraster, Haken an der Wand und Mitgliedszeile zeichnen ihren Ring am `::after`.
      for (const pseudo of [undefined, 'after']) {
        const read = (/** @type {string} */ prop, env = WIDE) => val(css, el, prop, env, { state, pseudo });
        const outline = read('outline');
        if (outline == null || /^(?:none|0)\b/.test(outline)) continue;
        if (pseudo) after += 1; else rings += 1;
        // Nur wo eine Regel die Ringfarbe umsetzt oder der Ring abweicht, fragt der Fall das Element selbst (teuer).
        const asks = outline === plain && !recolors(el, state) ? plain : `${token('--focus-ring-width')} solid ${css.resolve('var(--focus-ring-color)', el, { env: WIDE, state })}`;
        if (outline !== asks) wrong.add(`${m.page}: ${nameOf(el)} ${outline} statt ${asks}`);
        const strong = read('outline', CONTRAST) ?? '';
        if (!strong.startsWith(`${width} solid`)) wrong.add(`${m.page}: ${nameOf(el)} bleibt bei hohem Kontrast ${strong}`);
        for (const [env, allowed] of /** @type {[Env, number[]][]} */ ([[WIDE, offsets], [CONTRAST, offsetsMore]])) {
          const offset = read('outline-offset', env);
          if (offset != null && !allowed.includes(len(offset))) wrong.add(`${m.page}: ${nameOf(el)} Abstand ${offset}${env === CONTRAST ? ' bei hohem Kontrast' : ''}`);
        }
      }
    }
  }
  assert.ok(rings >= 40 && after >= 2, `Reichweite: ${rings} Ringe, ${after} am ::after`);
  assert.deepEqual([...wrong].sort(), []);
});

test('#634: der FAB jeder Seite bleibt sichtbar und tippbar, und kein Blatt erreicht ihn nur ueber seine Seite', () => {
  const pages = drawing('.page-fab').filter(({ els }) => !els[0].closest('.page-toolbar'));
  assert.ok(pagesOf(pages).length >= 10, `Reichweite: ${pagesOf(pages)}`);
  const wrong = new Set();
  let moved = 0;
  for (const { m, css, els: [fab] } of pages) {
    const look = () => css.rules.flatMap((r) => r.selectors).filter((s) => /\.page-fab|#[\w-]*fab/.test(s) && matchesComplex(s, fab, /** @type {any} */ (live())));
    for (const env of [PHONE, WIDE]) {
      if (val(css, fab, 'opacity', env) === '0') wrong.add(`${m.page}: unsichtbar`);
      if (val(css, fab, 'pointer-events', env) === 'none') wrong.add(`${m.page}: nimmt keinen Tipp`);
    }
    // adoptPageFab() hebt ihn (das Schnellmenue samt Gruppe) in die Shell: was nur in der Seite traf, trifft danach nicht mehr.
    const unit = /** @type {El} */ (fab.closest('.page-fab-group') ?? fab);
    if (unit.closest('.fab-layer')) continue;
    moved += 1;
    const home = /** @type {El} */ (unit.parentElement);
    const next = home.children[home.children.indexOf(unit) + 1] ?? null;
    const here = look();
    const shell = /** @type {El} */ (one(m.root, '.app-shell'));
    shell.insertAdjacentHTML('beforeend', '<div class="fab-layer" id="fab-layer"></div>');
    const layer = /** @type {El} */ (shell.children.at(-1));
    layer.append(unit);
    const there = look();
    if (val(css, fab, 'display', WIDE) === 'none' && len(val(css, shell, '--fab-tail', WIDE) ?? '0px') !== 0) wrong.add(`${m.page}: ausgeblendet, sein Nachlauf bleibt`);
    home.insertBefore(unit, next);
    layer.remove();
    for (const s of here.filter((x) => !there.includes(x))) wrong.add(`${m.page}: "${s}" trifft ihn nur in der Seite`);
  }
  assert.ok(moved >= 10, `Reichweite: ${moved} FABs in die Shell gehoben`);
  assert.deepEqual([...wrong], []);
});

test('der Nachlauf der Shell haengt am innersten Scrollport der Seite, genau einmal, und nie an der Box um ihn herum', () => {
  // An .app-content verkuerzte er den Port der Seite (76px totes Band), an einem eigenen dritten Padding-Wert verschwand er.
  const ZONES = ['--fab-safe-zone', '--bulk-pill-safe-zone', '--install-prompt-tail'];
  const wrong = new Set();
  const asked = new Set();
  const clipping = new Set();
  let own = 0;
  for (const m of MASTERS) {
    const main = /** @type {El | null} */ (m.root.querySelector('.app-content'));
    if (!main) continue;
    const css = appCss(m.sheet);
    const ports = /** @type {El[]} */ ([...main.querySelectorAll('.page-scrollport')]);
    const inner = ports.filter((p) => !p.querySelector('.page-scrollport'));
    const roots = /** @type {El[]} */ ([...main.querySelectorAll('.app-page, .meals-page, .shopping-page')]);
    const key = `${m.page} ${[main, ...ports, ...roots].map(chain).join('|')}`;
    if (asked.has(key)) continue;
    asked.add(key);
    own += inner.length;
    // Die Kaskade zerlegt `overflow` nicht in seine Achsen.
    const flow = (/** @type {El} */ el, /** @type {Env} */ env) => String(val(css, el, 'overflow-y', env) ?? val(css, el, 'overflow', env) ?? 'visible').split(' ').at(-1) ?? '';
    const say = (/** @type {El} */ el, /** @type {string} */ what) => wrong.add(`${m.page}: ${nameOf(el)} ${what}`);
    for (const env of [PHONE, WIDE]) {
      const tail = (/** @type {El} */ el, /** @type {string} */ prop) => {
        const kept = el.getAttribute('style');
        const [none, some] = ['0px', '500px'].map((v) => { el.setAttribute('style', `${kept ?? ''};--shell-tail:${v};${ZONES.map((z) => `${z}:${v}`).join(';')}`); return len(val(css, el, prop, env) ?? '0px'); });
        if (kept == null) el.removeAttribute('style'); else el.setAttribute('style', kept);
        return some - none;
      };
      if (tail(main, 'padding-bottom') !== (inner.length ? 0 : 500)) say(main, inner.length ? 'polstert, obwohl ihr Kind scrollt' : 'haelt den Nachlauf nicht frei');
      if (tail(main, 'margin-bottom') !== 0) say(main, 'verkuerzt sich um den Nachlauf');
      for (const p of inner) if (tail(p, 'padding-bottom') !== 500) say(p, `legt seinen Boden selbst fest bei ${env.viewport}px`);
      // Ein clippender Modul-Root scrollt nicht: ohne markierten Port darin stuende der Nachlauf im Leeren.
      for (const root of roots) {
        // Der Fehlerbildschirm von Kalender und Schichtplan steht ohne Liste da.
        if (flow(root, env) !== 'hidden' || root.querySelector('.empty-state[role="alert"]')) continue;
        clipping.add(m.page);
        if (!root.matches('.page-scrollport') && !root.querySelector('.page-scrollport')) say(root, 'clippt ohne markierten Scrollport');
      }
    }
    // Ohne Position entkommen `.sr-only`-Kinder dem Clipping: 21 Namen machten #main-content zum zweiten Scroller.
    for (const p of ports) {
      if ((val(css, p, 'position', PHONE) ?? 'static') === 'static') say(p, 'ist kein Containing Block');
      if (![PHONE, WIDE].some((env) => /auto|scroll/.test(flow(p, env)))) say(p, 'scrollt nirgends');
    }
  }
  assert.ok(own >= 20 && clipping.size >= 8 && clipping.has('meals') && clipping.has('shopping'), `Reichweite: ${own} Scrollports, clippende Seiten: ${[...clipping]}`);
  assert.deepEqual([...wrong].sort(), []);
});

test('Zielgroesse: am Zeiger und am Finger gilt die Zahl aus DESIGN.md, und der Zeiger entscheidet, nicht die Breite', () => {
  const bullet = /- \*\*Touch-Targets:\*\*[\s\S]*?(?=\n- )/.exec(readFileSync(new URL('../DESIGN.md', import.meta.url), 'utf8'))?.[0].replace(/\s+/g, ' ') ?? '';
  const stated = /`--target-base` (\d+)px auf Zeigerger(?:ä|ae?)ten.*?`@media \(hover: none\)` auf (\d+)px/.exec(bullet);
  assert.ok(stated, `DESIGN.md nennt beide Zahlen mit ihrem Kriterium: ${bullet}`);
  const [pointer, finger] = [Number(stated[1]), Number(stated[2])];
  const root = elementOf('<html><body></body></html>', 'body');
  const size = (/** @type {string} */ name, /** @type {Env} */ env) => len(appCss().resolve(`var(${name})`, root, { env }));
  for (const width of [390, 1180, 1440]) {
    assert.equal(size('--target-base', at(DESKTOP, { width })), pointer, `Maus bei ${width}px`);
    assert.equal(size('--target-base', at(PHONE, { width })), finger, `Finger bei ${width}px`);
  }
  assert.ok(pointer >= size('--target-md', DESKTOP), 'nicht unter der Untergrenze --target-md');
});

test('ein gewaehlter Wochentag und die Initialen auf hellem Grund bleiben lesbar, auch unter dem Zeiger', () => {
  // `.rrule-day:hover` wog schwerer als `--active` (Akzent auf Akzent, 1,24:1), `--ink` stand vor seiner Grundregel (3,2:1).
  const cases = /** @type {const} */ ([['.rrule-day--active', 4], ['.perm-chip__avatar--ink', 1]]);
  // Die Avatarfarbe steht als `rgb(r, g, b)` im Abzug.
  const hex = (/** @type {string | null} */ value) => String(value).replace(/^rgb\((\d+), (\d+), (\d+)\)$/, (_, ...c) => `#${c.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`);
  for (const [selector, least] of cases) {
    const hits = drawing(selector);
    assert.ok(hits.flatMap(({ els }) => els).length >= least, `Reichweite: ${selector}`);
    for (const { m, css, els } of hits) for (const theme of ['light', 'dark']) {
      const env = { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-color-scheme': theme } };
      const html = /** @type {El} */ (/** @type {any} */ (m.root).querySelector('html'));
      html.setAttribute('data-theme', theme);
      for (const el of els) for (const gesture of [[], ['hover'], ['hover', 'active'], ['focus', 'focus-visible']]) {
        const state = live(new Map([[el, new Set(gesture)]]));
        const [ink, ground] = ['color', 'background-color'].map((prop) => val(css, el, prop, env, { state }));
        const ratio = contrastRatio(hex(ink), hex(ground));
        assert.ok(ratio != null && ratio >= 4.5, `${theme} ${m.page} ${nameOf(el)} :${gesture.join(':')} ${ink} auf ${ground}: ${ratio?.toFixed(2)}`);
      }
      html.removeAttribute('data-theme');
    }
  }
});
