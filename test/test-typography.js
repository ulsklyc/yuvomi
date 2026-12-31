/**
 * Modul: Typografie - gemessen am gezeichneten Text, nicht am Regeltext gelesen.
 * Zweck: DESIGN.md „Typography" sagt je ROLLE eine Groesse und ein Gewicht zu.
 *        Ob ein Text seine Rolle wirklich hat, entscheidet die Kaskade: eine
 *        Regel kann das Token nennen und trotzdem niemanden treffen, oder eine
 *        spaetere sie schlagen. Diese Suite nimmt das
 *        Markup jeder Seite aus den Abzuegen des Golden Masters (mit Daten, samt
 *        Dialogen, Einstellungsblaettern und Kalender) und rechnet Groesse,
 *        Gewicht, Laufweite und Umbruch an jedem Textknoten aus. Was kein Abzug
 *        zeigt, misst sie an einem kleinen Markup der Klasse.
 *
 * GRENZE: kein Layout; ob eine Zeile wirklich umbricht, misst der Browser.
 *
 * Ausfuehren: npm run test:typography
 */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';

import { DESKTOP, PHONE, at, elementOf, px, rootTokens } from './css-cascade.js';
import { COMPONENT_SHEETS, SHELL_SHEETS, appCss, fontSize, inherited, masters, nameOf, typeCss, within } from './drawn-app.js';
import { readFileSync } from './read-source.js';

/** @typedef {import('./fake-dom.js').FakeElement} El */
/** @typedef {{ page: string, css: any, env: any, width: number, el: any, size: number | null, weight: string }} Text */

const shellCss = typeCss();
const TABLET = at(PHONE, { width: 834 });
const tok = (/** @type {string} */ name) => px(shellCss.resolve(`var(${name})`));
const WEIGHT = Object.fromEntries(['regular', 'medium', 'semibold', 'bold'].map((w) => [w, shellCss.resolve(`var(--font-weight-${w})`)]));
const weightOf = (/** @type {any} */ css, /** @type {any} */ el, /** @type {any} */ env) => {
  const got = inherited(css, el, 'font-weight', env);
  return got?.value ?? WEIGHT.regular;
};

/** @type {Promise<Text[]> | null} */
let drawn = null;
/**
 * Jeder Textknoten jeder Seite aus den Abzuegen des Golden Masters, im Fenster seines Zustands. SVG-Text
 * rechnet in der viewBox und zaehlt nicht. Dieselbe Klassenkette steht je Seite und Breite einmal da.
 */
function texts() {
  drawn ??= (async () => {
    /** @type {Text[]} */
    const out = [];
    const seen = new Set();
    for (const { page, sheet, width, env: base, root } of await masters()) {
      const css = typeCss(sheet);
      const env = within(css, base);
      for (const el of root.descendants()) {
        if (['option', 'title', 'style', 'script', 'html', 'body', 'text', 'tspan'].includes(el.tag) || !el.childNodes.some((n) => n.nodeType === 3 && n.textContent.trim() !== '')) continue;
        let chain = `${page}|${width}`;
        for (let n = /** @type {any} */ (el); n && n.tag !== 'body' && n.tag !== '#root'; n = n.parentElement) chain += `>${n.tag}.${n.className}`;
        if (seen.has(chain)) continue;
        seen.add(chain);
        out.push({ page, css, env, width, el, size: fontSize(css, el, env), weight: weightOf(css, el, env) });
      }
    }
    return out;
  })();
  return drawn;
}

/** Jedes Blatt neben der Shell, auch die der Bausteine (Beleg-Feld, Datumswahl, Anmeldung): ein neues ist von selbst dabei. */
const SHEETS = readdirSync(new URL('../public/styles/', import.meta.url)).filter((f) => f.endsWith('.css') && !SHELL_SHEETS.includes(f));

const where = (/** @type {Text} */ t) => `${t.page} ${t.width}px ${nameOf(t.el)}`;
/** Die Fundstellen ohne Doppel. @param {Text[]} list @param {(t: Text) => string} [say] */
const report = (list, say = (t) => `${t.size}px/${t.weight}`) => [...new Set(list.map((t) => `${where(t)}: ${say(t)}`))];
const classes = (/** @type {any} */ el) => /** @type {string[]} */ (el.className.split(/\s+/).filter(Boolean));

/**
 * Groesse und Gewicht einer Klasse an einem Markup, das ihren Ort nachstellt.
 * @param {string} sheet Seitenblatt oder ''
 * @param {string} markup
 * @param {string} selector
 * @param {any} [env]
 */
function typeOf(sheet, markup, selector, env = DESKTOP) {
  const css = typeCss(sheet);
  const el = elementOf(markup, selector);
  const e = within(css, env);
  return { css, el, env: e, size: fontSize(css, el, e), weight: weightOf(css, el, e) };
}
/** Dasselbe fuer eine Klasse ohne besonderen Ort. @param {string} sheet @param {string} cls @param {any} [env] @param {string} [tag] */
const ofClass = (sheet, cls, env = DESKTOP, tag = 'span') => typeOf(sheet, `<div><${tag} class="${cls}">x</${tag}></div>`, `.${cls.split(' ')[0]}`, env);
const role = (/** @type {{ size: number | null, weight: string }} */ t) => [t.size, t.weight];

// ------------------------------------------------------------------ die Skala

test('die Skala: feste Rollenwerte in rem', () => {
  // Apple-Typo-Skala (DESIGN.md „Typography"). Der Gruss der Uebersicht ist derselbe Large Title wie jeder Seitentitel.
  const want = {
    '--type-hero-mobile': 34, '--type-hero-desktop': 34, '--type-page-title-mobile': 34, '--type-page-title-desktop': 34,
    '--type-toolbar-title': 22, '--type-section-title': 20, '--type-card-title': 17, '--type-body': 17, '--type-secondary': 15,
    '--type-caption': 13, '--type-micro': 11, '--text-sm': 14, '--text-base': 16,
  };
  assert.deepEqual(Object.fromEntries(Object.keys(want).map((name) => [name, tok(name)])), want);
  for (const name of Object.keys(want)) assert.match(shellCss.resolve(`var(${name})`), /^[\d.]+rem$/, `${name} folgt der Schriftgroesse des Browsers (WCAG 1.4.4) und nicht dem Fenster`);
});

/** Die Stufen der Skala in px. */
const SCALE = new Set([...rootTokens().keys()].filter((n) => /^--(?:text|type)-/.test(n))
  .map((n) => shellCss.resolve(`var(${n})`)).filter((v) => /^[\d.]+(?:rem|px)$/.test(v)).map((v) => px(v)));

test('jeder gezeichnete Text steht auf einer Stufe der Skala und waechst mit der Browser-Schrift', async () => {
  const all = await texts();
  assert.ok(all.length > 2000, `Reichweite: ${all.length} Texte`);
  assert.ok(new Set(all.map((t) => t.page)).size >= 50, 'jede Seite, jedes Einstellungsblatt und die Dialoge');
  const off = all.filter((t) => t.size != null && t.size !== 0 && !SCALE.has(Math.round(t.size * 1000) / 1000)
    // Teile einer Zahl, die sich an ihrer Zahl bemessen (`em`), sind keine eigene Stufe.
    && !/em$/.test(inherited(t.css, t.el, 'font-size', t.env)?.value ?? ''));
  assert.deepEqual(report(off), [], 'Groesse ausserhalb der Skala - ein --text-*- oder --type-*-Token nehmen');
  // Die Initialen im Avatar rechnen ihre Groesse aus dem Kreis (user-multi-select), der in px steht.
  const fixed = all.filter((t) => !t.el.classList.contains('avatar-stack__item') && /^[1-9][\d.]*px$/.test(inherited(t.css, t.el, 'font-size', t.env)?.value ?? ''));
  assert.deepEqual(report(fixed), [], 'eine Groesse in px folgt der Browser-Schriftgroesse nicht');
});

test('keine Regel der App setzt eine Groesse oder Laufweite ausserhalb der Tokens - auch nicht in Dialogen', () => {
  // Dieselbe Frage an die Regeln, die kein Harness zeichnet: gerechnet wird mit dem Wert, den sie ergeben.
  const tracking = new Set([...rootTokens().keys()].filter((n) => n.startsWith('--tracking-')).map((n) => shellCss.resolve(`var(${n})`)));
  assert.ok(tracking.size >= 3, 'Reichweite: die Laufweiten-Tokens');
  /** @type {string[]} */
  const off = [];
  let seen = 0;
  for (const sheet of SHEETS) {
    const css = typeCss(sheet);
    for (const rule of css.rules) {
      for (const d of rule.decls) {
        if (d.prop !== 'font-size' && d.prop !== 'letter-spacing') continue;
        if (rule.selector.includes('.note-md-box')) continue; // das Kaestchen traegt keinen Text, seine Groesse ist die des Kastens
        seen += 1;
        const value = css.resolve(d.value);
        if (/^(?:0|normal|inherit|unset|revert|revert-layer|100%)$/.test(value) || value.includes('var(')) continue;
        const ok = d.prop === 'letter-spacing' ? tracking.has(value)
          : /^[\d.]+rem$/.test(value) ? SCALE.has(px(value)) : /^(?:clamp|min|max|calc)\(/.test(value) || /^[\d.]+(?:em|%)$/.test(value) && d.value !== value;
        if (!ok) off.push(`${rule.selector} { ${d.prop}: ${d.value} }`);
      }
    }
  }
  assert.ok(seen > 500, `Reichweite: ${seen} Deklarationen`);
  assert.deepEqual([...new Set(off)], []);
});

test('kein max-width einer Media-Query sitzt auf einem Breakpoint - sonst gelten dort beide Seiten', () => {
  // Gemessen bei 640px: mobile Kompaktregeln UND 3-Spalten-Kanban zugleich (Audit 2026-08-31).
  const edges = ['--bp-mobile', '--bp-tablet', '--bp-desktop', '--bp-wide'].map((bp) => tok(bp));
  // Alle Regeln, nicht nur die der Schrift: die meisten Grenzen tragen nur Layout.
  const queries = new Set(['', ...SHEETS].flatMap((sheet) => appCss(sheet).rules.flatMap((r) => r.at)).filter((a) => a.startsWith('@media')));
  assert.ok(queries.size >= 10, 'Reichweite: die Media-Queries der Seiten');
  assert.deepEqual([...queries].filter((q) => [...q.matchAll(/max-width:\s*([\d.]+)px/g)].some((m) => edges.includes(Number(m[1])))), [],
    'die Grenze gehoert der grossen Seite: max-width eins darunter');
});

test('die Kaskade dieser Suite laedt die Blaetter der Shell wie index.html', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const linked = [...html.matchAll(/<link[^>]+href="\/?styles\/([\w-]+\.css)/g)].map((m) => m[1]);
  assert.deepEqual(linked.filter((f) => SHELL_SHEETS.includes(f)), SHELL_SHEETS, 'Reihenfolge und Bestand - sonst misst jede Suite ueber drawn-app.js eine andere App');
  const slot = html.match(/<meta name="component-styles" content="([^"]*)"/);
  assert.deepEqual(slot?.[1].split(' ').map((f) => `${f}.css`), COMPONENT_SHEETS, 'die nachgeladenen Blaetter der Bausteine');
  assert.ok(html.indexOf('user-multi-select.css') < Number(slot?.index) && Number(slot?.index) < html.indexOf('detail-view.css'), 'und ihr Platz in der Kaskade');
});

test('ein Baustein rechnet mit seinem nachgeladenen Blatt: der Monat der Datumswahl', async () => {
  const months = (await texts()).filter((t) => t.el.classList.contains('ydp-cal__label'));
  assert.ok(months.length >= 1, 'Reichweite: ein Abzug mit offener Datumswahl');
  assert.deepEqual(report(months.filter((t) => t.size !== 14 || t.weight !== WEIGHT.semibold)), []);
});

// ------------------------------------------------------------------ die Titelleiter

test('die Titel-Rollen: Seite 34, Kopf 22, Abschnitt 20, Karte 17 - und kein Eyebrow', () => {
  for (const env of [PHONE, DESKTOP]) {
    assert.deepEqual(role(ofClass('', 'u-page-title', env)), [34, WEIGHT.bold]);
    assert.deepEqual(role(ofClass('', 'u-section-title', env)), [20, WEIGHT.semibold]);
    assert.deepEqual(role(ofClass('', 'u-card-title', env)), [17, WEIGHT.semibold]);
    assert.deepEqual(role(ofClass('', 'card__title', env)), [17, WEIGHT.semibold], 'der generische Kartentitel');
  }
  // Zwei Klassen sind entfallen und haben keine Wirkung mehr: der dekorative Kicker (Echte-Information-Regel)
  // und die frei vergebbare Kopf-Titelrolle, die im Gesundheitsmodul drei Ebenen auf eine zog.
  for (const cls of ['u-eyebrow', 'u-toolbar-title']) {
    const t = ofClass('', cls);
    for (const prop of ['font-size', 'font-weight', 'letter-spacing']) assert.equal(t.css.value(t.el, prop, { env: t.env }), null, `.${cls} traegt wieder ${prop}`);
  }
});

test('kein gezeichneter Text greift eine entfallene Titelklasse auf', async () => {
  const back = (await texts()).filter((t) => classes(t.el).some((c) => ['u-eyebrow', 'u-toolbar-title'].includes(c)));
  assert.deepEqual(report(back), []);
});

test('der Kopftitel jeder Seite: 34 unter 1024px, 22 am Desktop und in kompakter Hoehe, nie kleiner', async () => {
  const titles = (await texts()).filter((t) => t.el.classList.contains('page-toolbar__title') && !t.el.closest('.page-toolbar--in-group'));
  assert.ok(new Set(titles.map((t) => t.page)).size >= 12, 'Reichweite: die Modulkoepfe');
  assert.deepEqual(report(titles.filter((t) => t.size !== (t.width < 1024 && t.env.viewportHeight >= 500 ? 34 : 22) || t.weight !== WEIGHT.bold)), []);
});

test('R24: die Titelleiter - jede Ueberschrift nimmt ihre Rolle', () => {
  const table = /** @type {[string, string, number, string][]} */ ([
    ['health.css', 'split-view__detail-title', 22, 'semibold'],
    ['documents.css', 'documents-folder-browser__title', 20, 'semibold'],
    ['budget.css', 'split-group-name', 20, 'semibold'],
    ['documents.css', 'document-card__title', 17, 'semibold'],
    ['documents.css', 'document-row__title', 17, 'semibold'],
    ['health.css', 'health-chart-section__title', 17, 'semibold'],
    ['health.css', 'health-recent__title', 17, 'semibold'],
    ['settings.css', 'settings-status-summary__title', 17, 'semibold'],
    // Blocktitel im Zeitraster: Termin und Schicht, Woche und Tag in EINER Stufe.
    ['calendar.css', 'week-event__title', 12, 'semibold'],
    ['calendar.css', 'day-event__title', 12, 'semibold'],
    ['calendar.css', 'schedule-time-block__title', 12, 'semibold'],
  ]);
  for (const [sheet, cls, size, weight] of table) {
    for (const env of [PHONE, DESKTOP]) assert.deepEqual(role(ofClass(sheet, cls, env, 'h3')), [size, WEIGHT[weight]], `.${cls} bei ${env.viewport}px`);
  }
});

// ------------------------------------------------------------------ Zeilen

/** Die Klassen, die an einer Listenzeile der NAME sind. */
const ROW_NAME = ['list-row__name', 'u-row-title', 'contact-item__name', 'subscription-card__name', 'rw-standing__name', 'rw-pending__title', 'settings-member__name', 'agenda-event__title'];
const SHEET_OF = { 'contact-item__name': 'contacts.css', 'subscription-card__name': 'budget.css', 'rw-standing__name': 'rewards.css', 'rw-pending__title': 'rewards.css', 'settings-member__name': 'settings.css', 'agenda-event__title': 'calendar.css' };

test('R16: der Zeilentitel ist eine Rolle, 16 medium - an jeder gezeichneten Zeile', async () => {
  // Der Name einer Listenzeile stand in vier Schnitten da (15/600, 16/400, 16/500, 17/600).
  const names = (await texts()).filter((t) => classes(t.el).some((c) => ROW_NAME.includes(c)));
  assert.ok(new Set(names.map((t) => t.page)).size >= 8, `Reichweite: ${[...new Set(names.map((t) => t.page))]}`);
  // Telefon: die Namensliste eines gemeinsamen Termins unter der Avatar-Reihe (R19) ist Absender in Footnote.
  // Die Termine einer Abfallart stehen als eingerueckte Unterzeilen unter ihrem Namen, eine Stufe leiser (waste.css).
  const off = names.filter((t) => (t.size !== 16 || t.weight !== WEIGHT.medium) && !(t.width < 1024 && t.el.closest('.family-member--shared')) && !t.el.closest('.waste-schedule-list'));
  assert.deepEqual(report(off), [], 'ein eigenes Gewicht oder eine eigene Groesse am Zeilentitel ist ein Dialekt');
  // Was kein Harness zeichnet - auch als Knopf: `font: inherit` nahm das Gewicht mit (Buchungszeile 16/400, Mitgliedsname 16/400).
  for (const [cls, sheet] of Object.entries(SHEET_OF)) for (const tag of ['span', 'button']) assert.deepEqual(role(ofClass(sheet, cls, DESKTOP, tag)), [16, WEIGHT.medium], `<${tag} class="${cls}">`);
  assert.deepEqual(role(typeOf('settings.css', '<button class="settings-member__name settings-member__open">Ada</button>', 'button')), [16, WEIGHT.medium], 'der Mitgliedsname als Knopf');
  assert.deepEqual(role(typeOf('budget.css', '<div class="list-row"><button class="list-row__name budget-entry__title">Miete</button></div>', 'button')), [16, WEIGHT.medium], 'die Buchungszeile als Knopf');
});

test('R19: ein Zeilentitel hat hoechstens zwei Zeilen, dann Ellipse - kein Modul weicht ab', async () => {
  const CLAMPED = ['list-row__name', 'task-card__title', 'contact-item__name', 'subscription-card__name', 'rw-standing__name'];
  const clamp = (/** @type {any} */ css, /** @type {any} */ el, /** @type {any} */ env) => ['display', '-webkit-line-clamp', 'line-clamp', 'overflow', 'white-space'].map((p) => css.value(el, p, { env }));
  const TWO = ['-webkit-box', '2', '2', 'hidden', 'normal'];
  const names = (await texts()).filter((t) => classes(t.el).some((c) => CLAMPED.includes(c)));
  assert.ok(new Set(names.map((t) => t.page)).size >= 8, 'Reichweite');
  // EINE Ausnahme (U1 b, DW-P1-3): die Zeilen der Listen-Kacheln der Uebersicht stehen ab 768px in EINER Zeile -
  // die Kachel ist so hoch wie ihre Zeilen, und das geht nur, wenn eine Zeile eine Hoehe HAT.
  const tile = (/** @type {Text} */ t) => t.page === 'dashboard' && t.width >= 768 && t.el.closest('.widget__rows') != null;
  const off = names.filter((t) => !tile(t) && JSON.stringify(clamp(t.css, t.el, t.env)) !== JSON.stringify(TWO));
  assert.deepEqual(report(off, (t) => String(clamp(t.css, t.el, t.env))), []);
  assert.ok(names.some(tile), 'Reichweite: die Ausnahme gibt es noch');
  for (const [cls, sheet] of /** @type {const} */ ([['subscription-card__name', 'budget.css'], ['rw-standing__name', 'rewards.css']])) {
    const t = ofClass(sheet, cls);
    assert.deepEqual(clamp(t.css, t.el, t.env), TWO, cls);
  }
  const agenda = typeOf('calendar.css', '<div class="agenda-event__title"><span>Termin</span></div>', 'span');
  assert.deepEqual(clamp(agenda.css, agenda.el, agenda.env), TWO, 'die Agendazeile');
});

/** Eine Klasse, die sich Metazeile nennt: `x__meta` oder `x-meta`. */
const META = /^[a-z][a-z0-9_-]*(?:__|-)meta$/;
/** Was so heisst und KEINE Metazeile ist - mit Grund. */
const NOT_META = {
  'u-meta': 'die Subheadline-Utility (15) fuer Sekundaertext; der Name ist aelter als die Rollen',
  'day-event__meta': 'Mikrotext im Zeitraster: die Zeile lebt in einem Block, dessen Hoehe die Dauer ist',
};

test('R21: die Metazeile ist eine Rolle, Footnote 13 - an jeder gezeichneten Zeile und an jeder Klasse, die so heisst', async () => {
  // Dieselbe Stelle stand in drei Groessen: Aufgaben 12, Budget/Inventar/Kontakte/Agenda 14, das Dashboard 13.
  const isMeta = (/** @type {any} */ el) => classes(el).some((c) => META.test(c) && !(c in NOT_META));
  const drawnMeta = (await texts()).filter((t) => isMeta(t.el));
  assert.ok(new Set(drawnMeta.map((t) => t.page)).size >= 8, 'Reichweite');
  assert.deepEqual(report(drawnMeta.filter((t) => t.size !== 13)), [], 'eine eigene Groesse an der Metazeile ist ein Dialekt');

  // Jede Klasse dieses Namens, die ein Blatt kennt, auch wenn sie nur in einem Dialog steht.
  let seen = 0;
  for (const sheet of SHEETS) {
    const known = new Set(typeCss(sheet).rules.flatMap((r) => r.selectors).flatMap((s) => [...s.matchAll(/\.([\w-]+)/g)].map((m) => m[1])).filter((c) => META.test(c) && !(c in NOT_META)));
    for (const cls of known) {
      seen += 1;
      for (const env of [PHONE, DESKTOP]) assert.equal(ofClass(sheet, cls, env).size, 13, `.${cls} (${sheet}) bei ${env.viewport}px`);
    }
  }
  assert.ok(seen >= 40, `Reichweite: ${seen} Klassen`);
  // Metazeilen mit anderem Namen: die Fussnote „+N weitere" jeder Listenkachel, Beschreibung und Nebenwerte unter einem Namen.
  for (const [sheet, cls] of [['dashboard.css', 'widget-list-more'], ['dashboard.css', 'countdown-more'], ['dashboard.css', 'waste-widget-more'], ['dashboard.css', 'pantry-widget-more'], ['dashboard.css', 'week-strip__more'],
    ['settings.css', 'settings-setting-row__description'], ['budget.css', 'budget-glance__flows'], ['tasks.css', 'due-date'], ['tasks.css', 'priority-badge']]) {
    assert.equal(ofClass(sheet, cls).size, 13, `.${cls} nimmt die Metazeile`);
  }
});

test('R21 S5 + DW-P1-4: jede Listenzeile der Uebersicht ist die geteilte Zeile', async () => {
  // In einem Raster standen neun Zeilen-Dialekte: Titel 15/600, 16/600, 17/600, 15/400; Endangaben als Pille, 15/700, 12/500.
  const rows = (await texts()).filter((t) => t.page === 'dashboard' && t.el.closest('.list-row') && !t.el.closest('.family-member--more, .family-member--shared'));
  assert.ok(rows.length >= 20, `Reichweite: ${rows.length} Texte in Zeilen`);
  // Wer sich Titel, Name oder Metazeile einer Zeile nennt, traegt die Rolle mit.
  const wants = (/** @type {string} */ c) => (/__(?:title|name)$/.test(c) ? 'list-row__name' : /__(?:meta|status|shift)$/.test(c) ? 'list-row__meta' : null);
  assert.deepEqual([...new Set(rows.flatMap((t) => classes(t.el).filter((c) => wants(c) && !classes(t.el).includes(String(wants(c)))).map((c) => `${c} ohne ${wants(c)}`)))], []);
  const ends = rows.filter((t) => t.el.classList.contains('list-row__end') && !t.el.className.includes('badge') && !/__count\b/.test(t.el.className));
  assert.ok(ends.length, 'Reichweite: Endangaben');
  const tabular = (/** @type {Text} */ t) => inherited(t.css, t.el, 'font-variant-numeric', t.env)?.value;
  assert.deepEqual(report(ends.filter((t) => t.size !== 13 || t.weight !== WEIGHT.semibold || tabular(t) !== 'tabular-nums'), (t) => `${t.size}/${t.weight}/${tabular(t)}`), [], 'die Endzone: Footnote halbfett, gleich breite Ziffern');
});

/** Was auf der Uebersicht 14 oder 12 tragen darf - Bedienelemente, Badges, Avatare, Mikro-Labels (D4), mit Grund. */
const SMALL_ON_DASHBOARD = {
  'widget__badge': 'Badge', 'event-time-badge': 'Badge', 'shopping-widget-list__count': 'Zaehler-Badge der Liste', 'family-member__count': 'Badge am Avatar',
  'health-widget__next-time': 'Uhrzeit als Pille', 'week-strip__weekday': 'Mikro-Label der Wochenleiste', 'week-strip__date': 'Ziffer im Tageskaestchen',
  'weather-forecast__label': 'Mikro-Label', 'weather-forecast__temps': 'Mikro-Label', 'dashboard-overview__date': 'Mikro-Label ueber dem Gruss',
  'quick-link-tile__name': 'Mikro-Label unter dem Symbol', 'fab-action__label': 'Bedienelement', 'widget-restore-chip': 'Bedienelement',
  'toast': 'Rueckmeldung der Shell, keine Lesezeile der Uebersicht',
  'dashboard-customize-scope': 'Anpassen (Bedienflaeche)', 'dashboard-customize-footnote': 'Anpassen (Bedienflaeche)', 'widget-restore__title': 'Anpassen-Ablage (Bedienflaeche)', 'modal-panel': 'Dialog',
  'today-timeline__title': 'Blocklabel der Zeitleiste, der ganze Termin steht in der Zeile darunter',
};

test('R21 S5: die Uebersicht traegt 14 und 12 nur an Bedienelementen, Badges, Avataren und Mikro-Labels', async () => {
  const small = (await texts()).filter((t) => t.page === 'dashboard' && (t.size === 14 || t.size === 12));
  assert.ok(small.length, 'Reichweite');
  const allowed = (/** @type {any} */ el) => {
    for (let n = el; n; n = n.parentElement) if (n.tag === 'button' || classes(n).some((c) => c in SMALL_ON_DASHBOARD || /avatar|badge|segmented|\bbtn\b/.test(c))) return true;
    return false;
  };
  assert.deepEqual(report(small.filter((t) => !allowed(t.el))), [], 'Lesetext der Uebersicht in 14 oder 12 - in die Rolle oder mit Grund eintragen');
});

// ------------------------------------------------------------------ Lesetext, Felder, Betraege

test('Lesetext steht mindestens in der Sekundaerrolle, Fliesstext in Body', () => {
  // Klassen, deren Zeile zusaetzlich `.list-row__name` traegt, misst der Fall zur Zeile.
  for (const cls of ['widget__link', 'meal-slot__title', 'shopping-widget-item', 'note-item__content', 'budget-widget__footer']) {
    for (const env of [PHONE, DESKTOP]) assert.equal(ofClass('dashboard.css', cls, env).size, 15, `.${cls} bei ${env.viewport}px`);
  }
  for (const [sheet, cls] of [['notes.css', 'note-card__content'], ['recipes.css', 'recipe-detail__notes'], ['recipes.css', 'recipe-detail__ingredient']]) {
    for (const env of [PHONE, DESKTOP]) assert.equal(ofClass(sheet, cls, env).size, 17, `.${cls} bei ${env.viewport}px`);
  }
});

test('R21: Sekundaertext ist Subheadline 15, im kompakten Leerzustand Footnote 13', async () => {
  for (const [sheet, cls] of [['', 'u-meta'], ['', 'empty-state__description'], ['documents.css', 'document-card__description'], ['settings.css', 'settings-card-description'], ['contacts.css', 'contact-card__sub'], ['tasks.css', 'task-comments__status']]) {
    for (const env of [PHONE, DESKTOP]) assert.deepEqual(role(ofClass(sheet, cls, env)), [15, WEIGHT.regular], `.${cls} bei ${env.viewport}px`);
  }
  assert.equal(typeOf('', '<div class="empty-state empty-state--compact"><p class="empty-state__description">x</p></div>', 'p').size, 13);
  const all = (await texts()).filter((t) => t.el.classList.contains('empty-state__description'));
  assert.ok(all.length, 'Reichweite: gezeichnete Leerzustaende');
  assert.deepEqual(report(all.filter((t) => t.size !== (t.el.closest('.empty-state--compact') ? 13 : 15))), []);
});

test('Segmente schreiben ueberall 14px, auch die Ansichtswahl des Kalenders', async () => {
  const items = (await texts()).filter((t) => t.el.closest('.segmented__item') && !t.el.className.includes('count'));
  assert.ok(new Set(items.map((t) => t.page)).size >= 3, 'Reichweite');
  assert.deepEqual(report(items.filter((t) => t.size !== 14)), []);
  assert.equal(typeOf('calendar.css', '<div class="segmented"><button class="segmented__item cal-toolbar__view-btn">Woche</button></div>', 'button').size, 14);
});

test('das Suchfeld bleibt bei 16px - darunter zoomt iOS beim Fokus', () => {
  for (const env of [PHONE, TABLET, DESKTOP]) assert.equal(typeOf('', '<div class="page-search"><input class="page-search__input"></div>', 'input', env).size, 16, `${env.viewport}px`);
});

/** Was auf `-hint` endet und nicht unter einem Feld steht - mit Grund. */
const NOT_A_FIELD = {
  'form-label__hint': 'Nebensatz IM Label', 'empty-state__hint': 'Leerzustand', 'day-view__empty-hint': 'Leerzustand im Zeitraster',
  'dashboard-grid-hint': 'Hinweisband beim Anpassen', 'document-dropzone__hint': 'Text IN einer Ablageflaeche', 'document-viewer__unsupported-hint': 'Leerzustand im Betrachter',
  'health-results-hint': 'Erklaerung ueber der Befundtabelle', 'health-overview__export-hint': 'Erklaerung neben dem Export', 'shopping-transfer__hint': 'Einleitung des Blatts',
  'recipe-sidebar__hint': 'Leerzustand der Seitenspalte', 'rw-own__hint': 'Fortschritt auf der eigenen Karte', 'rw-detail-hint': 'Zeile in der Leseansicht',
  'perm-matrix__hint': 'Einleitung der Rechte-Matrix', 'perm-row__hint': 'Stand einer Rechtezeile', 'bd-import__without-hint': 'Fussnote der Importliste',
};

test('R21 S9b: Label, Hinweis und Fehler am Feld sind Footnote 13', () => {
  // In 10 Dialogen und 8 Blaettern stand dieselbe Stelle in 14/500, 14, 12 und 14/600.
  let seen = 0;
  for (const sheet of SHEETS) {
    const css = typeCss(sheet);
    // Klassen, die eine Regel mit eigener Groesse als Subjekt nennt; ohne eine solche erbt der Text seinen Ort.
    const known = new Set(css.rules.filter((r) => r.decls.some((/** @type {any} */ d) => d.prop === 'font-size' && d.value !== 'inherit')).flatMap((r) => r.selectors)
      .flatMap((s) => [...(s.split(/[\s>+~]+/).pop() ?? '').matchAll(/\.(label|form-label|form-field__error|settings-fieldset__legend|[a-z][\w-]*(?:-|__)hint)(?![\w-])/g)].map((m) => m[1])).filter((c) => !(c in NOT_A_FIELD)));
    for (const cls of known) {
      seen += 1;
      for (const env of [PHONE, DESKTOP]) assert.equal(ofClass(sheet, cls, env).size, 13, `.${cls} (${sheet}) bei ${env.viewport}px`);
    }
  }
  assert.ok(seen >= 15, `Reichweite: ${seen} Klassen`);
});

test('Title 1 traegt semibold: keine Kennzahl steht in 700', async () => {
  // Die Leitzahl stand seit R23 auf semibold, Gesundheit, Inventar, Haushaltshilfe, Abos und Aufteilung weiter auf 700.
  const title1 = tok('--text-3xl');
  const isValue = (/** @type {Text} */ t) => t.el.closest('.metric-card__value') != null || (t.size === title1 && !t.el.closest('h1, h2, .note-md') && !t.el.classList.contains('weather-widget__temp')); // die Temperatur ist eine Anzeige mit eigener Groesse
  const values = (await texts()).filter(isValue);
  assert.ok(new Set(values.map((t) => t.page)).size >= 4, `Reichweite: ${[...new Set(values.map((t) => t.page))]}`);
  assert.deepEqual(report(values.filter((t) => Number(t.weight) > Number(WEIGHT.semibold) || t.weight === 'bold')), []);
  for (const [sheet, cls] of [['', 'metric-card__value'], ['health.css', 'fasting-hero__timer'], ['budget.css', 'metric-card__value']]) {
    assert.equal(ofClass(sheet, cls).weight, WEIGHT.semibold, `.${cls} (${sheet})`);
  }
});

test('R24: ein Betrag hat EINE Groesse in der Zeile und ueberall semibold', () => {
  const sizes = /** @type {[string, string, string, number | null][]} */ ([
    ['budget.css', '<span class="budget-account__balance">1</span>', 'span', 16],
    ['budget.css', '<div class="budget-plan-row__amounts"><strong>1</strong></div>', 'strong', 16],
    ['budget.css', '<div class="budget-loan-card__amounts"><strong>1</strong></div>', 'strong', null],
    ['budget.css', '<span class="budget-bar-row__amount">1</span>', 'span', 13],
    ['budget.css', '<div class="subscription-card__cost"><strong>1</strong></div>', 'strong', null],
    ['budget.css', '<div class="subscriptions-chart-row"><strong>1</strong></div>', 'strong', null],
    ['budget.css', '<div class="subscriptions-chart__figure"><strong>1</strong></div>', 'strong', null],
  ]);
  for (const [sheet, markup, sel, size] of sizes) {
    const t = typeOf(sheet, markup, sel);
    assert.equal(t.weight, WEIGHT.semibold, `${markup}: kein Browser-Fett`);
    if (size != null) assert.equal(t.size, size, markup);
  }
  assert.equal(ofClass('budget.css', 'budget-bar-row__label').size, 13, 'Footnote statt 12 (Persona Inge)');
});

test('R16 Budget: jedes Gewicht der drei Geld-Blaetter ist eines der Skala, keines erzwungen', () => {
  const known = new Set([...Object.values(WEIGHT), 'inherit']);
  for (const sheet of ['budget.css']) {
    const shell = new Set(shellCss.rules.map((r) => `${r.selector}{${r.body}}`));
    const own = typeCss(sheet).rules.filter((r) => !shell.has(`${r.selector}{${r.body}}`)).flatMap((r) => r.decls.filter((/** @type {any} */ d) => d.prop === 'font-weight').map((/** @type {any} */ d) => ({ d, sel: r.selector })));
    assert.ok(own.length, `Reichweite: ${sheet} setzt Gewichte`);
    assert.deepEqual(own.filter(({ d }) => d.important || !known.has(shellCss.resolve(d.value)) || /^\d/.test(d.value)).map(({ d, sel }) => `${sel} { font-weight: ${d.value} }`), [], sheet);
  }
});

// ------------------------------------------------------------------ Kalender und Gesundheit

test('R19: der Kalender setzt Ziffern ueberall gleich breit', () => {
  const css = typeCss('calendar.css');
  const page = elementOf('<div class="calendar-page"><div class="agenda-event__time"></div></div>', '.calendar-page');
  assert.equal(css.value(page, 'font-variant-numeric', { env: DESKTOP }), 'tabular-nums', 'die Wurzel traegt sie, alles darunter erbt');
  const shell = new Set(shellCss.rules.map((r) => `${r.selector}{${r.body}}`));
  const back = css.rules.filter((r) => !shell.has(`${r.selector}{${r.body}}`) && r.decls.some((/** @type {any} */ d) => d.prop === 'font-variant-numeric' && !/tabular-nums|inherit/.test(css.resolve(d.value))));
  assert.deepEqual(back.map((r) => r.selector), [], 'eine Regel darunter schaltet sie zurueck');
});

test('Kalender: Tageskopf der Agenda 15, die Aufgabe darin ein Zeilentitel (16), ein Monatstitel einzeilig', () => {
  for (const env of [PHONE, TABLET, DESKTOP]) {
    for (const cls of ['agenda-day__header', 'agenda-day__date', 'agenda-day__weekday']) assert.equal(ofClass('calendar.css', cls, env).size, 15, `.${cls} bei ${env.viewport}px`);
    assert.equal(ofClass('calendar.css', 'agenda-day__date', env).weight, WEIGHT.semibold, 'das Datum ist halbfett, nicht fett');
    assert.equal(typeOf('calendar.css', '<div class="list-row agenda-task"><div class="agenda-task__body"><div class="agenda-event__title"><span>x</span></div></div></div>', 'span', env).size, 16, 'eine Zeile, kein Etikett (#1466)');
  }
  // R23 (D14): am Tablet EINE Zeile mit Ellipse, der Zweizeilen-Block (R21 D4) ist entfallen.
  for (const env of [TABLET, DESKTOP]) {
    const t = typeOf('calendar.css', '<div class="month-day"><div class="month-day__event">x</div></div>', '.month-day__event', env);
    assert.deepEqual(['white-space', 'text-overflow'].map((p) => t.css.value(t.el, p, { env: t.env })), ['nowrap', 'ellipsis'], `${env.viewport}px`);
  }
});

test('R21 Inge: am Tablet ist das Tab-Label Caption 1 (12), am Telefon Caption 2 (11)', () => {
  const label = '<nav class="nav-bottom"><div class="nav-bottom__items"><a class="nav-item"><span class="nav-item__label">x</span></a></div></nav>';
  assert.deepEqual([PHONE, at(PHONE, { width: 639 }), at(PHONE, { width: 640 }), TABLET].map((env) => typeOf('', label, '.nav-item__label', env).size), [11, 11, 12, 12]);
});

test('larger text (#2886): the names in the tab bar keep their size, or "Übersicht" splits at 375px', () => {
  const label = (/** @type {string} */ attr) => `<html${attr}><body><nav class="nav-bottom"><div class="nav-bottom__items"><a class="nav-item"><span class="nav-item__label">x</span></a></div></nav><p class="form-hint">x</p></body></html>`;
  // px() counts a rem as 16px; under larger text it is the raised root, read from the rule that applies to <html>.
  const raised = typeOf('', label(' data-large-text'), 'html', PHONE);
  const root = Number.parseFloat(raised.css.resolve(raised.css.value(raised.el, 'font-size', { env: raised.env }) ?? '100%')) / 100;
  assert.equal(root, 1.25, 'the attribute raises the root');
  const size = (/** @type {string} */ attr, /** @type {string} */ selector, /** @type {any} */ env) => Math.round((typeOf('', label(attr), selector, env).size ?? 0) * (attr ? root : 1) * 100) / 100;
  for (const env of [PHONE, TABLET]) assert.equal(size(' data-large-text', '.nav-item__label', env), size('', '.nav-item__label', env), `${env.viewport}px`);
  assert.equal(size(' data-large-text', '.form-hint', PHONE), size('', '.form-hint', PHONE) * root, 'every other text grows');
});

test('R19 Gesundheit: keine Schrift unter Caption 2, eine Flag-Sprache, ein Diagrammton', async () => {
  const health = (await texts()).filter((t) => t.page.startsWith('health'));
  assert.ok(health.length > 200, 'Reichweite');
  assert.deepEqual(report(health.filter((t) => t.size != null && t.size !== 0 && t.size < tok('--type-micro'))), [], '70 Textknoten standen bei 10px');
  const css = typeCss('health.css');
  const env = within(css, DESKTOP);
  const warn = css.resolve('var(--color-warning-ink)');
  for (const markup of ['<span class="health-lab-flag health-lab-flag--low">x</span>', '<span class="health-lab-flag health-lab-flag--high">x</span>', '<span class="health-lab-badge health-lab-badge--warn">x</span>',
    '<div class="health-lab-rows__row health-lab-rows__row--low"><span class="health-lab-rows__value">x</span></div>', '<div class="health-lab-rows__row health-lab-rows__row--high"><span class="health-lab-rows__value">x</span></div>']) {
    assert.equal(css.value(elementOf(markup, 'span'), 'color', { env }), warn, `${markup} spricht nicht die Flag-Sprache der Befundkarte`);
  }
  // Die Fastenwoche zeichnet im Modulton wie jedes andere Gesundheitsdiagramm.
  const week = css.rules.filter((r) => /\.fasting-week__/.test(r.selector)).flatMap((r) => r.decls.filter((/** @type {any} */ d) => /^(?:color|background)/.test(d.prop)));
  assert.ok(week.length, 'Reichweite: die Fastenwoche hat Farben');
  const series = [...rootTokens().keys()].filter((n) => /chart-series/.test(n)).map((n) => shellCss.resolve(`var(${n})`));
  assert.ok(series.length, 'Reichweite: die Serienfarben');
  assert.deepEqual(week.filter((/** @type {any} */ d) => series.includes(css.resolve(d.value))).map((/** @type {any} */ d) => d.value), []);
});

// ------------------------------------------------------------------ ein Titel sagt nichts zweimal

test('kein sichtbarer Titel wiederholt den gewaehlten Eintrag oder einen Namen seiner eigenen Leiste', async () => {
  // Gemessener Anlass: „Budget" ueber einem Tab „Budget"; im Einkauf stand der Listenname als aktiver Chip und
  // noch einmal im Kopf darunter (64px, /shopping bei 53 % Inhaltsflaeche statt 62-63 %).
  // UNSICHTBAR wiederholen ist erlaubt: die Ueberschrift haelt die Gliederung zwischen h1 und h3.
  // `.day-rail`: die Spalte neben dem Kalender heisst wie die Ansicht, die sie im Kleinen zeigt - kein Kopf unter der Leiste.
  // `.recipe-sidebar`: die Rezeptspalte neben dem Wochenplan steht im Koerper und traegt den Namen ihres Inhalts.
  // `.filter-sheet__heading`: das Filterblatt liegt ueber der Seite; seine Gruppe „Personen" heisst wie die Ansicht (#1062).
  const TITLE = 'h1, h2, h3, .page-toolbar__title, .panel-head__title, .list-header__name';
  const BAR = '[role="tab"], .sub-tab, .list-tab';
  const label = (/** @type {any} */ el) => el.textContent.replace(/\s+/g, ' ').trim().toLowerCase();
  let bars = 0;
  /** @type {string[]} */
  const twice = [];
  // Der ganze Abzug, nicht `texts()`: dort steht dieselbe Klassenkette nur einmal, hier zaehlt jeder Name.
  for (const { page, state, sheet, env: base, root } of await masters()) {
    const names = new Set(root.querySelectorAll(BAR).map(label).filter(Boolean));
    if (!names.size) continue;
    bars += 1;
    const css = typeCss(sheet);
    const env = within(css, base);
    for (const title of root.querySelectorAll(TITLE)) {
      if (!names.has(label(title)) || title.closest(`${BAR}, .sr-only, [hidden], .day-rail, .recipe-sidebar, .filter-sheet__heading`) || css.value(title, 'display', { env }) === 'none') continue;
      twice.push(`${page}/${state}: „${label(title)}" steht in der Leiste und in ${nameOf(title)}`);
    }
  }
  assert.ok(bars >= 8, `Reichweite: ${bars} Ansichten mit Leiste`);
  assert.deepEqual([...new Set(twice)], []);
});

test('ein Einstellungsblatt wiederholt seinen eigenen Titel nicht als Unterüberschrift', async () => {
  // Fünf Blätter wiederholten ihren Titel direkt darunter als h2, eines mit demselben i18n-Key (2026-07-27).
  const label = (/** @type {any} */ el) => el.textContent.replace(/\s+/g, ' ').trim().toLowerCase();
  const sheets = (await masters()).filter((m) => m.page.startsWith('settings') && m.root.querySelector('.settings-leaf-header__title'));
  assert.ok(new Set(sheets.map((m) => m.page)).size >= 25, 'Reichweite: die gezeichneten Blaetter');
  /** @type {string[]} */
  const twice = [];
  for (const m of sheets) {
    const title = label(m.root.querySelector('.settings-leaf-header__title'));
    for (const h of m.root.querySelectorAll('h2, h3')) if (label(h) === title && !h.closest('.sr-only, .settings-shell__navigation')) twice.push(`${m.page} ${m.state}: ${nameOf(h)} „${title}"`);
  }
  assert.deepEqual([...new Set(twice)], []);
});

// ------------------------------------------------------------------ ein Wort bricht nur mit Strich

/**
 * Text ohne Silbentrennung, der trotzdem brechen darf. NO_SYLLABLES: Adresse, Link, Pfad, Zahl - ein
 * Trennstrich darin waere eine Falschauskunft. DELIBERATE: am Ort begruendet. LEGACY: bricht noch ohne
 * Trennung; wer die Datei anfasst, zieht `hyphens: auto; hyphenate-limit-chars: 6 4 4` nach und streicht den Eintrag.
 * @type {Record<string, 'NO_SYLLABLES' | 'DELIBERATE' | 'LEGACY'>}
 */
const BREAKS_WITHOUT_HYPHENS = {
  'contact-detail__link': 'NO_SYLLABLES', 'document-dropzone__file': 'NO_SYLLABLES', 'folder-upload-preview': 'NO_SYLLABLES', 'folder-upload-tree__name': 'NO_SYLLABLES',
  'fasting-widget__timer': 'NO_SYLLABLES', 'fasting-hero__timer': 'NO_SYLLABLES', 'inventory-detail-list__link': 'NO_SYLLABLES', 'caldav-calendar-source': 'NO_SYLLABLES',
  'settings-db-key__path': 'NO_SYLLABLES', 'item-details__link': 'NO_SYLLABLES', 'note-md-link': 'NO_SYLLABLES',
  'connect-who': 'NO_SYLLABLES', 'connect-fact__value': 'NO_SYLLABLES', // the host a person checks before agreeing (#4196)
  'ai-app': 'NO_SYLLABLES', // the same host in the lists of connected apps (#4201)
  'list-row__meta': 'DELIBERATE', // list-row.css: hyphens trennte dort auch, wo eine Leerstelle zum Umbrechen da ist
  'btn': 'LEGACY', 'calendar-all-day-label': 'LEGACY', 'contact-card__sub': 'LEGACY', 'detail-row__value': 'LEGACY', 'document-dropzone__hint': 'LEGACY',
  'documents-folder-browser__toggle-label': 'LEGACY', 'documents-folder-item__name': 'LEGACY', 'document-row__title': 'LEGACY', 'folder-upload-tree__status': 'LEGACY',
  'document-viewer__text': 'LEGACY', 'dms-preview__title': 'LEGACY', 'health-dose__name': 'LEGACY', 'health-nutrition-progress__label': 'LEGACY', 'health-nutrition-row__title': 'LEGACY',
  'split-view__detail-title': 'LEGACY', 'note-card__title': 'LEGACY', 'note-category-badge__name': 'LEGACY', 'note-card__content': 'LEGACY', 'note-read__body': 'LEGACY',
  'settings-shell__navigation-result-text': 'LEGACY', 'settings-document-storage-error': 'LEGACY', 'caldav-calendar-name': 'LEGACY', 'caldav-calendar-error': 'LEGACY',
  'backfill-moved__title': 'LEGACY', 'split-group-meta': 'LEGACY', 'task-comment__text': 'LEGACY',
};

/** Laesst der Text ein Wort brechen, und trennt er es? @param {any} css @param {any} el @param {any} env */
function wordBreak(css, el, env) {
  const get = (/** @type {string} */ prop) => inherited(css, el, prop, env)?.value ?? '';
  return {
    breaks: (/break-word|anywhere/.test(get('overflow-wrap')) || /break-word|break-all/.test(get('word-break'))) && !/nowrap/.test(get('white-space')),
    from: inherited(css, el, 'overflow-wrap', env)?.from ?? el,
    hyphens: get('hyphens'), limit: get('hyphenate-limit-chars'), before: get('-webkit-hyphenate-limit-before'), after: get('-webkit-hyphenate-limit-after'),
  };
}
const excused = (/** @type {any} */ el) => { for (let n = el; n; n = n.parentElement) if (classes(n).some((c) => c in BREAKS_WITHOUT_HYPHENS)) return true; return false; };

test('ein brechendes Wort wird silbengetrennt, nicht zerhackt (W1)', async () => {
  // Gemessen: „Tomatensupp / e" im Essensplan, „SAUERSTOFFSÄTTI / GUNG" in der Gesundheit.
  const breaking = (await texts()).map((t) => ({ ...t, w: wordBreak(t.css, t.el, t.env) })).filter((t) => t.w.breaks);
  assert.ok(new Set(breaking.map((t) => t.page)).size >= 10, 'Reichweite');
  // Gefragt ist die Klasse, die den Bruch erlaubt: ihr Element, nicht ein Kind, das ihn erbt. Code und Adressen haben keine Silben.
  const chopped = breaking.filter((t) => t.w.hyphens !== 'auto' && classes(t.w.from).length && t.el.tag !== 'code');
  assert.deepEqual(report(chopped.filter((t) => !excused(t.el)), () => 'bricht ohne Strich'), [], 'hyphens: auto; hyphenate-limit-chars: 6 4 4 ergaenzen');

  // Die Klassen, die ein Blatt brechen laesst, auch in Dialogen - und der Bestand sinkt nur.
  /** @type {Set<string>} */
  const missing = new Set(chopped.flatMap((t) => classes(t.w.from)));
  /** @type {Set<string>} */
  const known = new Set();
  let seen = 0;
  for (const sheet of SHEETS) {
    const css = typeCss(sheet);
    const here = new Set(css.rules.filter((r) => r.decls.some((/** @type {any} */ d) => /^(?:overflow-wrap|word-break)$/.test(d.prop) && /break|anywhere/.test(d.value)))
      .flatMap((r) => r.selectors).map((s) => (s.replace(/:[\w-]+\([^()]*\)/g, '').split(/[\s>+~]+/).pop()?.match(/\.[\w-]+/g) ?? []).pop()?.slice(1)).filter((c) => c != null));
    for (const cls of here) {
      known.add(cls);
      for (const env of [PHONE, DESKTOP]) {
        const t = ofClass(sheet, cls, env);
        const w = wordBreak(t.css, t.el, t.env);
        if (!w.breaks) continue;
        seen += 1;
        if (w.hyphens !== 'auto') missing.add(cls);
      }
    }
  }
  assert.ok(seen > 40, `Reichweite: ${seen} brechende Klassen`);
  assert.deepEqual([...missing].filter((c) => !(c in BREAKS_WITHOUT_HYPHENS) && known.has(c)), []);
  assert.deepEqual(Object.keys(BREAKS_WITHOUT_HYPHENS).filter((c) => !missing.has(c)), [], 'erfuellte Eintraege streichen');
});

test('die Messwoerter der Re-Critique trennen in jeder Breite (W1)', () => {
  for (const [sheet, cls] of [['meals.css', 'meal-card__title-text'], ['', 'metric-card__label'], ['meals.css', 'meal-slot__type-text']]) {
    for (const env of [PHONE, DESKTOP]) {
      const t = ofClass(sheet, cls, env);
      assert.equal(wordBreak(t.css, t.el, t.env).hyphens, 'auto', `.${cls} bei ${env.viewport}px`);
    }
  }
});

test('die Trenngrenze gilt auch in Safari, mit denselben Zahlen (#1774)', async () => {
  // Safari kennt `hyphenate-limit-chars` nicht und trennte ohne Untergrenze: „Wertpapierde-pot".
  const limited = (await texts()).map((t) => ({ ...t, w: wordBreak(t.css, t.el, t.env) })).filter((t) => t.w.limit !== '');
  assert.ok(limited.length > 100, 'Reichweite');
  const same = (/** @type {{ limit: string, before: string, after: string }} */ w) => {
    const [, before = 'auto', after = before] = w.limit.split(/\s+/); // <wort> [<vor> [<nach>]]
    return w.before === before && w.after === after;
  };
  assert.deepEqual(report(limited.filter((t) => !same(t.w)), (t) => { const w = wordBreak(t.css, t.el, t.env); return `${w.limit} / ${w.before} / ${w.after}`; }), []);
  // Und je Regel, auch wo nichts gezeichnet ist.
  const gaps = new Set();
  for (const sheet of SHEETS) {
    for (const r of typeCss(sheet).rules) {
      const get = (/** @type {string} */ prop) => r.decls.filter((/** @type {any} */ d) => d.prop === prop).at(-1)?.value ?? '';
      if (get('hyphenate-limit-chars') && !same({ limit: get('hyphenate-limit-chars'), before: get('-webkit-hyphenate-limit-before'), after: get('-webkit-hyphenate-limit-after') })) gaps.add(r.selector);
    }
  }
  assert.deepEqual([...gaps], []);
});

// ------------------------------------------------------------------ Kontrast

test('R21: prefers-contrast: more hebt Sekundaer- und Tertiaertext an - mindestens 7:1 auf Weiss', () => {
  const el = elementOf('<html><body><p>x</p></body></html>', 'p');
  const more = { ...DESKTOP, media: { ...DESKTOP.media, 'prefers-contrast': 'more' } };
  const channel = (/** @type {string} */ hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const lum = (/** @type {string} */ hex) => { const c = channel(hex); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  const onWhite = (/** @type {string} */ hex) => 1.05 / (lum(hex) + 0.05);
  for (const token of ['--color-text-secondary', '--color-text-tertiary']) {
    const [plain, raised] = [DESKTOP, more].map((env) => String(shellCss.value(el, token, { env })));
    assert.match(raised, /^#[0-9a-f]{6}$/i, `${token} ist eine Stufe der Rampe`);
    assert.ok(onWhite(raised) > onWhite(plain), `${token} bleibt unter prefers-contrast: more unveraendert`);
    assert.ok(onWhite(raised) >= 7, `${token}: ${onWhite(raised).toFixed(2)}:1`);
  }
});
