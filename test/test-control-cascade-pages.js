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
import { appCss, candidates, nameOf, one, snapshot, withShell } from './drawn-app.js';
import { MASTERS, WIDE, drawing, first, len, master, pagesOf, token, val } from './drawn-masters.js';
import { readFileSync } from './read-source.js';
import { markupOf } from './lit-markup.js';
import { DESKTOP, PHONE, at, elementOf, parseHtml } from './css-cascade.js';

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
  assert.deepEqual(offenders('.settings-breadcrumb__link', 300, (el, read) => side(read, el, 'height', at(PHONE, { width: 800 })) < 40 && 'unter 40px'), []);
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
  // Bestand, den der alte Fall nicht sah (er las Geburtstage und Navigation): faellt ein Eintrag weg, geht er hier heraus.
  assert.deepEqual([...jumps].sort(), [
    'components-budget: h2 -> h4 <h4 class="cat-group__title">', 'notes: h2 -> h4 <h4 class="cat-group__title">',
    'settings-admin-displays: h1 -> h3 <h3 class="settings-card__title">', 'settings-module-calendar-sync: h2 -> h4 <h4 class="settings-provider__name">',
    'settings-module-contacts: h1 -> h3 <h3 class="settings-status-summary__title">',
  ]);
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
