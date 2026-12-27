/**
 * Modul: Material (Critique R18, "Das Material ist am Desktop nicht zu sehen") - gemessen, nicht gelesen.
 * Zweck: was das Glas ehrlich haelt, ausgerechnet an der gezeichneten Shell und an den gezeichneten
 *        Zugangsseiten (test/drawn-app.js, test/css-color.js): in der App bricht es nur Inhalt,
 *        schwebende Flaechen teilen eine Radiusstufe, das helle Glas traegt den Ton seiner Buehne, das
 *        Lichtfeld lebt nur vor der App, und jeder Text haelt seinen Kontrast auf dem Grund, auf dem er
 *        steht. Vorher standen diese Zusagen als Regex auf dem Regeltext.
 *
 * GRENZE: kein Blur und kein Layout. Gerechnet wird deckend gemischt, das ist die untere Grenze; die
 * Dokument-Sonden (test:document-guards, Sonde 9 und 16) bleiben der Nachweis am gerenderten Bild.
 *
 * Ausfuehren: npm run test:material
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DESKTOP, PHONE, at, elementOf, parseHtml, px, splitTop } from './css-cascade.js';
import { MODERN, color, cores, eachTheme as themed, groundOf } from './css-color.js';
import { appCss, candidates, dependsOn, live, masters, nameOf, one, snapshot, withShell } from './drawn-app.js';
import { readFileSync } from './read-source.js';
import { composite, contrastRatio } from './text-contrast.js';

const shellCss = appCss();
const authCss = appCss('auth.css');
/** Der Zustand des Baums; nach einer Aenderung am Markup `moved()`. */
let has = snapshot();
const moved = () => { has = snapshot(); };
/** `eachTheme` mit frischem Zustand je Theme. @type {typeof themed} */
const eachTheme = (html, base, fn) => { themed(html, base, (env, theme) => { moved(); fn(env, theme); }); moved(); };
/** Ein Browser ohne `backdrop-filter`, sonst wie `MODERN`. */
const FLAT = { ...MODERN, supports: (/** @type {string} */ c) => !/backdrop-filter/.test(c) };
const PHONE_NOW = { ...PHONE, supports: MODERN.supports };

/** @param {any} css @param {any} el @param {string} prop @param {any} [env] @param {any} [state] @param {string} [pseudo] */
const val = (css, el, prop, env = MODERN, state = has, pseudo = undefined) => css.value(el, prop, { env, state, pseudo });
/** @param {any} css @param {any} el @param {string} prop @param {any} [env] */
const len = (css, el, prop, env = MODERN) => px(val(css, el, prop, env)?.replace(/env\([^()]*\)/g, '0px'));
/** Die Farbe eines Textes: die eigene oder die des naechsten Vorfahren. @param {any} css @param {any} el @param {any} env */
function ink(css, el, env) {
  for (let node = el; node && node.tag !== '#root'; node = node.parentElement) {
    const value = val(css, node, 'color', env);
    if (value && !/^(?:inherit|unset|currentcolor)$/i.test(value)) return color(value);
  }
  throw new Error(`${nameOf(el)} hat keine Schriftfarbe`);
}
/** Kontrast eines Textes auf dem Grund, auf dem er gezeichnet ist. @param {any} css @param {any} el @param {any} env */
const onGround = (css, el, env) => { const ground = groundOf(css, el, env, has); return contrastRatio(composite(ink(css, el, env), ground), ground); };
/** Ein Element, das einen eigenen Text zeigt. @param {any} el */
const hasText = (el) => el.childNodes.some((/** @type {any} */ n) => !n.tag && String(n.data ?? n.textContent ?? '').trim());

/** Die Zugangsseite, wie der Router sie vor der App zeichnet: in der Shell, in ihrer Uebergangshuelle. */
const AUTH_PAGES = ['login', 'setup', 'join', 'forgot-password', 'reset-password', 'pair-display'];
async function authPages() {
  const drawn = (await masters(() => true)).filter((m) => AUTH_PAGES.includes(m.page));
  return drawn.flatMap(({ page, state, root }) => {
    const panel = /** @type {any} */ (root).querySelector('.auth-page');
    assert.ok(panel, `${page}/${state}: ohne .auth-page`);
    const doc = /** @type {any} */ (parseHtml('<html><body><div class="app-shell"><div class="page-transition"></div></div></body></html>'));
    // Alles, was die Seite zeichnet, nicht nur ihre Tafel: Text daneben faellt sonst nicht auf.
    doc.querySelector('.page-transition').append(...one(/** @type {any} */ (root), '#component-root').children);
    return [{ name: `${page}/${state}`, html: doc.querySelector('html'), shell: doc.querySelector('.app-shell'), panel }];
  });
}
/** Der Abzug eines Zustands der App selbst. @param {string} state */
async function appState(state) {
  const found = (await masters((s) => s === state)).find((m) => m.page === 'shell');
  assert.ok(found, `Reichweite: der Abzug shell/${state} besteht`);
  return /** @type {any} */ (found.root);
}

// --------------------------------------------------- 1. kein Backdrop hinter opakem Inhalt

test('R18: hinter dem opaken Inhalt der App liegt kein Verlauf, kein Bild und nichts, was driftet', async () => {
  // Vier Blobs drifteten endlos unter `.app-content`, und die Shell trug einen Verlauf, den dieselbe Flaeche verdeckte.
  for (const width of [390, 834, 1280]) {
    const env = { ...at(width < 1024 ? PHONE : DESKTOP, { width }), supports: MODERN.supports };
    await withShell({ width }, ({ app, $ }) => {
      const main = $('#main-content');
      assert.equal(val(shellCss, app, 'background-image', env) ?? 'none', 'none', `${width}px: die Shell malt, was der Inhalt verdeckt`);
      // Was in der Shell VOR dem Inhalt steht, laege unter ihm: dort nur Bedienung und Ansagen, keine Zierde.
      const before = app.children.slice(0, app.children.indexOf(main));
      for (const el of before.flatMap((c) => [c, ...c.descendants()])) {
        assert.ok(!/infinite/.test(String(val(shellCss, el, 'animation', env))), `${width}px: ${nameOf(el)} bewegt sich endlos hinter dem Inhalt`);
      }
      assert.deepEqual(before.filter((c) => c.getAttribute('aria-hidden') === 'true').map(nameOf), [], `${width}px: eine Zierflaeche hinter dem Inhalt`);
    });
  }
});

test('R18: der Scrollport bleibt in jedem Zustand opak', async () => {
  // Unter prefers-reduced-transparency wurde er durchsichtig; jeder Textkontrast darauf hing dann an der Shell.
  await withShell({}, ({ doc, $ }) => {
    const main = $('#main-content');
    const plain = [{}, { 'prefers-reduced-transparency': 'reduce' }, { 'prefers-contrast': 'more' }, { 'forced-colors': 'active' }];
    for (const base of [MODERN, FLAT, PHONE_NOW]) for (const more of plain) {
      eachTheme(doc.documentElement, { ...base, media: { ...base.media, ...more } }, (env, theme) => {
        const where = `${theme}, ${env.viewport}px, ${JSON.stringify(more)}`;
        const own = val(shellCss, main, 'background-color', env);
        assert.equal(color(own)[3], 1, `${where}: ${own}`);
        assert.equal(own, shellCss.resolve('var(--color-bg)', main, { env, state: has }), `${where}: der Grund der App`);
      });
    }
  });
});

// --------------------------------------------------- 2. eine Radiusstufe

/** Die drei schwebenden Flaechen und die Menues, am gezeichneten Markup. */
async function surfaces() {
  const [dialog, search, more] = await Promise.all(['admin-shortcuts', 'admin-search-results', 'admin-more'].map(appState));
  return { dialog: one(dialog, '.modal-panel'), search: one(search, '.search-overlay__panel'), more: one(more, '.more-sheet'), menu: one(more, '.popover-menu') };
}
/** Die gesetzten Ecken einer Flaeche. @param {string | null} radius */
const corners = (radius) => [...new Set(splitTop(radius ?? '', ' ').filter((r) => r && !/^0(?:px)?$/.test(r)))];

test('R18: Dialog, Mehr-Blatt und Such-Palette tragen die Stufe der schwebenden Flaechen, Menues die kleine', async () => {
  const { dialog, search, more, menu } = await surfaces();
  const big = shellCss.resolve('var(--radius-xl)');
  const small = shellCss.resolve('var(--radius-glass-inner)');
  assert.ok(px(big) > px(small), 'Vorbedingung: zwei Stufen');
  for (const env of [PHONE_NOW, MODERN]) {
    for (const el of [dialog, more, search]) {
      const set = corners(val(shellCss, el, 'border-radius', env));
      // Am Telefon fuellt die Palette das Fenster: dort hat sie keine Ecke.
      if (el === search && env === PHONE_NOW && !set.length) continue;
      assert.deepEqual(set, [big], `${env.viewport}px: ${nameOf(el)}`);
    }
    for (const cls of ['popover-menu', 'popover-menu filter-popover']) {
      const el = elementOf(`<div class="${cls}" popover></div>`, '.popover-menu');
      assert.deepEqual(corners(val(shellCss, el, 'border-radius', env)), [small], `${env.viewport}px: ${nameOf(el)}`);
    }
    assert.deepEqual(corners(val(shellCss, menu, 'border-radius', env)), [small], `${env.viewport}px: ${nameOf(menu)}`);
    assert.deepEqual(corners(val(appCss('documents.css'), elementOf('<div class="documents-context-menu" popover></div>', 'div'), 'border-radius', env)), [small], 'das Kontextmenue der Dokumente');
  }
});

test('R18: die Innenradien der schwebenden Flaechen sind konzentrisch', async () => {
  // DESIGN.md, "Shapes": innen = aussen minus Abstand. Gemessen am gezeichneten Polster, nicht an einer Schreibweise.
  const { dialog, search, more, menu } = await surfaces();
  const r = (/** @type {any} */ el, /** @type {any} */ env) => px(corners(val(shellCss, el, 'border-radius', env))[0]);
  const radius = (/** @type {string} */ name) => px(shellCss.resolve(`var(${name})`));
  /** Der seitliche Abstand eines Nachfahren zur Kante der Flaeche. @param {any} el @param {any} outer @param {any} env */
  const inset = (el, outer, env) => {
    let sum = 0;
    for (let node = el.parentElement; node; node = node.parentElement) {
      sum += px(String(val(shellCss, node, 'padding-inline-start', env) ?? '0').replace(/env\([^()]*\)/g, '0px'));
      if (node === outer) return sum;
    }
    throw new Error(`${nameOf(el)} steht nicht in ${nameOf(outer)}`);
  };
  const list = one(more, '.more-sheet__list');
  assert.equal(r(list, PHONE_NOW), r(more, PHONE_NOW) - inset(list, more, PHONE_NOW), 'Zeilenliste im Mehr-Blatt');
  const action = one(more, '.more-action');
  // Die Systemzeile sitzt unten: ihr Abstand ist das untere Polster des Blatts, ohne Home-Indikator.
  assert.equal(r(action, PHONE_NOW), r(more, PHONE_NOW) - radius('--space-4'), 'Systemzeile im Mehr-Blatt');
  const rows = one(search, '.search-section__rows');
  assert.equal(r(rows, MODERN), r(search, MODERN) - inset(rows, search, MODERN), 'Treffertraeger der Palette');
  const item = one(menu, '.popover-menu__item');
  assert.equal(r(item, MODERN), r(menu, MODERN) - inset(item, menu, MODERN), 'Menuezeile');
  // Das Feld: im Dialog und auf der Zugangstafel dieselbe Stufe, 16px vor der Kante.
  const [{ panel }] = await authPages();
  const field = one(panel, '.input');
  const gap = len(authCss, panel, 'padding-inline-start');
  assert.equal(px(val(authCss, field, 'border-radius')), px(val(authCss, panel, 'border-radius')) - gap, 'Feld auf der Zugangstafel');
  assert.equal(px(val(shellCss, elementOf(`<div class="modal-panel"><div class="modal-panel__body"><input class="input"></div></div>`, 'input'), 'border-radius')), r(dialog, MODERN) - gap, 'Feld im Dialog');
});

test('R18: die Tafel faengt oben Licht, ihr Kopf ist keine Fremdflaeche, und sie traegt keinen Blur', async () => {
  const { dialog, search, more } = await surfaces();
  for (const env of [PHONE_NOW, MODERN]) {
    // Am Telefon fuellt die Palette das Fenster: dort hat sie keine Kante.
    for (const el of env === MODERN ? [dialog, more, search] : [dialog, more]) {
      const edge = (/** @type {string} */ prop) => val(shellCss, el, prop, env, has, 'after');
      assert.equal(edge('box-shadow'), shellCss.resolve('var(--glass-inset-elevated)', el, { env, state: has }), `${nameOf(el)}: die Lichtkante, mit dem a11y-Schalter des Tokens`);
      assert.match(String(edge('box-shadow')), /inset/);
      assert.notEqual(edge('content') ?? 'none', 'none', `${nameOf(el)}: die Kante wird gezeichnet`);
      assert.equal(edge('pointer-events'), 'none', `${nameOf(el)}: sie nimmt keinen Zeiger`);
      assert.equal(edge('position'), 'absolute', `${nameOf(el)}: sie nimmt kein Layout`);
      assert.equal(edge('backdrop-filter') ?? 'none', 'none', `${nameOf(el)}: Kante ohne Blur`);
    }
    const head = one(dialog, '.modal-panel__header');
    assert.equal(color(val(shellCss, head, 'background-color', env) ?? 'transparent')[3], 0, 'der Dialogkopf traegt keine eigene Flaeche');
    // Ihr Rumpf scrollt: ein backdrop-filter an der Tafel bricht dort das asynchrone Scrollen. Der Blur lebt am Overlay.
    assert.equal(val(shellCss, dialog, 'backdrop-filter', env) ?? 'none', 'none', 'die Dialogtafel traegt keinen backdrop-filter');
  }
});

// --------------------------------------------------- 3. der Ton des Glases

/** Eine Flaeche mit genau diesem Token als Grund. @param {any} el @param {string} name @param {any} env */
const tone = (el, name, env) => color(shellCss.resolve(`var(${name})`, el, { env, state: has }));

test('R18: das helle Glas ist warm wie die Buehne, nicht kuehl', async () => {
  // `rgba(250, 250, 252, ...)` stand auf der warmen Buehne. Warm heisst messbar: Rot >= Gruen > Blau.
  await withShell({ width: 1280 }, ({ $, app }) => {
    const warm = (/** @type {number[]} */ [r, g, b]) => r >= g && g > b;
    assert.ok(warm(tone(app, '--color-bg', MODERN)), 'die Buehne selbst ist warm - sonst misst der Fall nichts');
    const lightest = tone(app, '--neutral-50', MODERN).slice(0, 3);
    const seen = [];
    for (const [where, el, env] of /** @type {[string, any, any][]} */ ([['Seitenleiste', $('.nav-sidebar'), MODERN], ['Kapsel', $('.nav-bottom__items'), PHONE_NOW], ['Mehr-Blatt', $('.more-sheet'), PHONE_NOW]])) {
      const rgb = color(val(shellCss, el, 'background-color', env)).slice(0, 3);
      assert.ok(warm(rgb), `${where}: rgb(${rgb.join(', ')})`);
      // Das Mehr-Blatt steht seit R22 S10 auf dem gruppierten Grund, also auf dem Ton der Buehne selbst.
      if (where !== 'Mehr-Blatt') seen.push([where, rgb]);
    }
    for (const name of ['--glass-bg-card-hover', '--glass-bg-card', '--color-surface-raised']) seen.push([name, tone(app, name, MODERN).slice(0, 3)]);
    for (const [where, rgb] of seen) assert.deepEqual(rgb, lightest, `${where} traegt den Ton der hellsten Stufe`);
  });
});

test('R18: jeder Text der Seitenleiste und der Kapsel haelt AA auf dem Glas, ueber Buehne und Karte', async () => {
  let measured = 0;
  /** @type {any[]} */
  const failing = [];
  for (const [width, sel, base] of /** @type {[number, string, any][]} */ ([[1280, '.nav-sidebar', MODERN], [390, '.nav-bottom', PHONE_NOW]])) {
    await withShell({ width, path: '/tasks' }, ({ doc, app, $, updateNav }) => {
      updateNav('/tasks');
      const texts = $(sel).querySelectorAll('.nav-item__label, .nav-section-label, .nav-sidebar__account-name, .nav-sidebar__brand-name').filter((el) => el.textContent.trim());
      assert.ok(texts.some((el) => el.closest('[aria-current="page"]')), `${sel}: die aktive Zeile ist dabei`);
      eachTheme(doc.documentElement, base, (env, theme) => {
        for (const under of ['--color-bg', '--color-surface', ...(sel === '.nav-bottom' && theme === 'hell' ? ['--color-text-primary'] : [])]) {
          app.setAttribute('style', `background-color: var(${under})`);
          moved();
          for (const el of texts) {
            // Die aktive Pille ist ein eigenes Element HINTER der Zeile: als Grund zaehlt sie dort mit.
            const pill = el.closest('[aria-current="page"]') && $(sel).querySelector('.nav-sidebar__indicator, .nav-bottom__indicator');
            let ground = groundOf(shellCss, el, env, has);
            if (pill) {
              const own = val(shellCss, pill, 'background-color', env, has, 'before') ?? val(shellCss, pill, 'background-color', env);
              ground = composite(color(own), ground);
            }
            // Ueber einer Tintenzeile zaehlt nur das Label in Tinte, nicht die Toenung der Pille.
            if (under === '--color-text-primary' && pill) continue;
            const ratio = contrastRatio(composite(ink(shellCss, el, env), ground), ground);
            measured += 1;
            if (ratio < 4.5) failing.push(`${theme}, ${under}: ${nameOf(el)} "${el.textContent.trim()}" ${ratio.toFixed(2)}:1`);
          }
        }
      });
    });
  }
  assert.deepEqual([...new Set(failing)], [], 'Text auf Glas unter AA');
  assert.ok(measured >= 60, `Reichweite: ${measured} Texte gerechnet`);
});

test('R18: die Icon-Mulde der Seitenleiste ist in jedem Theme eine Mulde, und jedes Modulzeichen haelt 3:1', async () => {
  // Gemessen: hell stand rgb(251,250,247) auf Glas rgb(250,249,246) - 1,007:1, also keine Mulde.
  await withShell({ width: 1280 }, ({ doc, $ }) => {
    // Den Modulton setzt die Shell per `style.setProperty`; die Kaskade liest das Attribut.
    for (const item of $('.nav-sidebar').querySelectorAll('.nav-item')) item.setAttribute('style', [.../** @type {any} */ (item).style.props].map(([k, v]) => `${k}: ${v}`).join('; '));
    const wells = $('.nav-sidebar').querySelectorAll('.nav-item:not([aria-current="page"]) .nav-item__icon-well');
    assert.ok(wells.length >= 9, `Reichweite: ${wells.length} Zeilen`);
    eachTheme(doc.documentElement, MODERN, (env, theme) => {
      const tones = new Set();
      for (const well of wells) {
        const glass = groundOf(shellCss, well.parentElement, env, has);
        const inWell = groundOf(shellCss, well, env, has);
        const step = contrastRatio(inWell, glass);
        assert.ok(step >= 1.12, `${theme}: Mulde gegen Glas ${step.toFixed(3)}:1 - unter 1,12 ist sie keine Stufe`);
        const icon = one(well, '.nav-item__icon, svg, i');
        const ratio = contrastRatio(composite(ink(shellCss, icon, env), inWell), inWell);
        tones.add(ink(shellCss, icon, env).join());
        assert.ok(ratio >= 3, `${theme}: ${nameOf(well.parentElement)} auf der Mulde ${ratio.toFixed(2)}:1`);
      }
      assert.ok(tones.size >= 9, `Reichweite: ${theme} nur ${tones.size} Toene - die Zeichen tragen ihren Modulton nicht`);
    });
  });
});

// --------------------------------------------------- 4. die schwebende Seitenleiste

test('R18: die Seitenleiste ist am Desktop eine schwebende Glastafel, auch als Flyout', async () => {
  await withShell({ width: 1280 }, ({ doc, $ }) => {
    const bar = $('.nav-sidebar');
    assert.equal(val(shellCss, bar, 'position'), 'fixed');
    const gaps = ['top', 'left', 'bottom'].map((side) => len(shellCss, bar, side));
    assert.equal(new Set(gaps).size, 1, `rundum derselbe Abstand zur Fensterkante: ${gaps}`);
    assert.ok(gaps[0] >= 6 && gaps[0] <= 12, `${gaps[0]}px - Groessenordnung der Luft um die mobile Kapsel (8px)`);
    assert.equal(val(shellCss, bar, 'border-radius'), shellCss.resolve('var(--radius-glass-card)'), 'der Radius des Glas-Chromes');
    assert.equal(val(shellCss, bar, 'width'), shellCss.resolve('var(--sidebar-width)', bar, { env: MODERN, state: has }), 'die Breite bleibt die der Spalte');
    assert.equal(val(shellCss, bar, 'border-right-width'), val(shellCss, bar, 'border-left-width'), 'eine Tafel hat rundum eine Kante, keine rechte');
    const [light, shadow] = ['--glass-inset-elevated', '--glass-shadow-md'].map((n) => shellCss.resolve(`var(${n})`, bar, { env: MODERN, state: has }));
    const rest = String(val(shellCss, bar, 'box-shadow'));
    assert.ok(rest.includes(light) && rest.includes(shadow), `Lichtkante und Schatten der schwebenden Stufe: ${rest}`);
    // Der Flyout der eingeklappten Schiene liegt UEBER Inhalt: er ersetzt den Schatten und behaelt die Lichtkante.
    doc.documentElement.classList.add('sidebar-collapsed');
    const open = live(new Map([[bar, new Set(['focus-within', 'hover'])]]));
    assert.equal(px(val(shellCss, bar, 'width', MODERN, open)), px(shellCss.resolve('var(--sidebar-width-expanded)')), 'Vorbedingung: der Flyout ist offen');
    const flyout = String(val(shellCss, bar, 'box-shadow', MODERN, open));
    assert.notEqual(flyout, rest, 'er hebt sich staerker ab als die Tafel in Ruhe');
    assert.ok(flyout.includes(light), 'der Flyout behaelt die Lichtkante');
  });
});

test('R18: die schwebende Tafel nimmt dem Inhalt keine Breite', async () => {
  // Jede Schwelle der App ist gegen "Fenster minus Seitenleiste" gerechnet (1280 - 220 = 1060px).
  await withShell({ width: 1280, page: '<div class="page-transition"><div class="app-page"><header class="page-toolbar"></header></div></div>' }, ({ $ }) => {
    const main = $('#main-content');
    assert.equal(len(shellCss, main, 'margin-left'), 220, 'der Rand ist die Spaltenbreite, ohne Zuschlag');
    // Die Tafel ragt um ihren Abstand in den Seitenrand des Inhalts; der muss groesser sein, sonst laege sie auf Inhalt.
    const air = len(shellCss, main, '--page-gutter') - len(shellCss, $('.nav-sidebar'), 'left');
    assert.ok(air >= 16, `${air}px Luft neben der Tafel`);
  });
});

test('R18: Einstellungen und Kontozeile tragen den Einzug der gleitenden Pille', async () => {
  // In der runden Tafel schneidet die untere Ecke eine randbuendige Flaeche an.
  await withShell({ width: 1280 }, ({ $ }) => {
    const pill = len(shellCss, $('.nav-sidebar__indicator:not(.nav-sidebar__indicator--pinned)'), 'left');
    assert.ok(pill > 0, 'Vorbedingung: die Pille ist eingezogen');
    for (const sel of ['.nav-sidebar > .nav-item--pinned-end', '.nav-sidebar__account-trigger']) {
      for (const side of ['margin-inline-start', 'margin-inline-end']) assert.equal(len(shellCss, $(sel), side), pill, `${sel}: ${side}`);
    }
  });
});

// --------------------------------------------------- 5. Zugangsseiten: Lichtfeld und Glastafel

/** Das Ladebild aus public/index.html, wie der Browser es vor der App zeichnet. */
const boot = () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  return /** @type {any} */ (parseHtml(html));
};

test('R18: das Lichtfeld steht still, ohne Filter, faellt unter den a11y-Praeferenzen weg und lebt nur vor der App', async () => {
  // Lehre aus #443 und #716: ein animierter blur(90px) kostete 40 fps im Leerlauf.
  const unreachable = await appState('admin-session-unreachable');
  const loading = boot();
  const carriers = [...(await authPages()).map((p) => ({ name: p.name, el: p.shell })), { name: 'Ladebild', el: one(loading, '#app-loading') }, { name: 'Sitzung nicht pruefbar', el: one(unreachable, '.app-shell') }];
  assert.ok(carriers.length >= 12, `Reichweite: ${carriers.length} Traeger`);
  for (const { name, el } of carriers) {
    const html = el.closest('html');
    eachTheme(html, MODERN, (env, theme) => {
      const field = String(val(authCss, el, 'background-image', env));
      const lit = cores(field);
      assert.equal(lit.length, 3, `${name}, ${theme}: drei Kreise, wie die Bildmarke`);
      assert.ok(lit.every((c) => c[3] > 0 && c[3] <= 0.3), `${name}, ${theme}: Licht, keine Flaeche`);
      const marks = ['--brand-mark-from', '--brand-mark-to'].map((n) => tone(el, n, env).slice(0, 3).join());
      for (const core of lit) assert.ok(marks.includes(core.slice(0, 3).map(Math.round).join()), `${name}: die Farben der Bildmarke`);
      assert.doesNotMatch(field, /url\(/, 'kein Bild');
      for (const prop of ['filter', 'animation', 'transform']) assert.equal(val(authCss, el, prop, env) ?? 'none', 'none', `${name}: ${prop}`);
      for (const pref of [{ 'prefers-reduced-transparency': 'reduce' }, { 'prefers-contrast': 'more' }]) {
        const off = String(val(authCss, el, 'background-image', { ...env, media: { ...env.media, ...pref } }));
        // JEDER farbige Stopp haengt an der Staerke, nicht nur der Kern.
        const left = off === 'none' ? [] : splitTop(off).flatMap((g) => splitTop(/^radial-gradient\((.*)\)$/s.exec(g.trim())?.[1] ?? '').slice(1))
          .map((stop) => { const words = splitTop(stop, ' '); return color((words.length > 1 ? words.slice(0, -1) : words).join(' '))[3]; });
        assert.ok(left.length >= 9 || off === 'none', `${name}: ${left.length} Stopps gelesen`);
        assert.ok(left.every((alpha) => alpha === 0), `${name}, ${JSON.stringify(pref)}: das Feld faellt nicht ganz weg`);
      }
    });
  }
  const dark = ['dark', 'light'].map((scheme) => {
    const root = elementOf(`<html${scheme === 'light' ? ' data-theme="dark"' : ''}><body></body></html>`, 'body');
    return shellCss.resolve('var(--brand-field-opacity)', root, { env: { ...MODERN, media: { ...MODERN.media, 'prefers-color-scheme': scheme } }, state: has });
  });
  assert.equal(dark[0], dark[1], 'dunkel per Vorliebe und per Wahl sind gleich stark');
  assert.notEqual(dark[0], shellCss.resolve('var(--brand-field-opacity)'), 'das Feld hat einen Dunkelwert');
  // In der App: weder die Shell noch irgendein gezeichnetes Element traegt es.
  for (const m of (await masters((state) => state === 'admin')).filter((d) => !AUTH_PAGES.includes(d.page))) {
    const css = appCss(m.sheet);
    const field = css.rules.filter((r) => r.decls.some((/** @type {any} */ d) => /--brand-field\)/.test(d.value))).flatMap((r) => r.selectors);
    const lit = candidates(css, /** @type {any} */ (m.root), 'background-image', dependsOn(css, '--brand-field')).filter((el) => /radial-gradient/.test(String(val(css, el, 'background-image'))));
    assert.deepEqual(lit.map(nameOf), [], `${m.page}: das Feld steht hinter der App`);
    assert.ok(field.length >= 2, 'Reichweite: die Kaskade kennt das Feld');
  }
});

test('R18: jede Zugangstafel ist Glas mit opakem Rueckfall, ohne Karte in der Karte', async () => {
  for (const { name, html, panel } of await authPages()) {
    eachTheme(html, MODERN, (env, theme) => {
      const solid = { ...env, supports: FLAT.supports };
      assert.equal(color(val(authCss, panel, 'background-color', solid))[3], 1, `${name}, ${theme}: ohne backdrop-filter opak`);
      assert.equal(val(authCss, panel, 'backdrop-filter', solid) ?? 'none', 'none', 'der Blur steht nur, wo er gilt');
      assert.ok(color(val(authCss, panel, 'background-color', env))[3] < 1, `${name}, ${theme}: mit ihm Glas`);
      for (const prop of ['backdrop-filter', '-webkit-backdrop-filter']) {
        assert.ok(String(val(authCss, panel, prop, env)).startsWith(authCss.resolve('var(--blur-lg)', panel, { env, state: has })), `${name}: ${prop} aus dem Token (a11y-Schalter)`);
      }
    });
    assert.equal(val(authCss, panel, 'border-radius'), shellCss.resolve('var(--radius-xl)'), `${name}: die Stufe der schwebenden Flaechen`);
    assert.ok(String(val(authCss, panel, 'box-shadow')).includes(shellCss.resolve('var(--glass-inset-elevated)')), `${name}: Lichtkante`);
    for (const card of panel.querySelectorAll('.auth-card')) {
      assert.match(String(val(authCss, card, 'background-color')), /^(?:none|transparent)$/, `${name}: eine Karte IN der Tafel waere Flaeche auf Flaeche`);
      assert.equal(val(authCss, card, 'box-shadow'), 'none', name);
    }
  }
});

test('R18: auf jeder Zugangsseite steht jeder Text auf der Tafel und haelt AA, direkt auf dem Feld stuende er darunter', async () => {
  // Der schlechteste denkbare Grund: alle drei Kreise mit vollem Kern uebereinander, ohne den Blur der Tafel.
  let measured = 0;
  /** @type {any[]} */
  const failing = [];
  for (const { name, html, shell, panel } of await authPages()) {
    const texts = [...shell.descendants()].filter(hasText).filter((el) => !el.closest('svg, script, style, [hidden]'));
    assert.deepEqual(texts.filter((el) => !panel.contains(el)).map(nameOf), [], `${name}: Text neben der Tafel`);
    for (const base of [MODERN, FLAT]) eachTheme(html, base, (env, theme) => {
      for (const el of texts) {
        measured += 1;
        const ratio = onGround(authCss, el, env);
        if (ratio < 4.5) failing.push(`${name}, ${theme}: ${nameOf(el)} ${ratio.toFixed(2)}:1`);
      }
      for (const el of panel.querySelectorAll('input.input')) {
        const ground = groundOf(authCss, el.parentElement, env, has);
        const edge = contrastRatio(composite(color(val(authCss, el, 'border-top-color', env)), ground), ground);
        if (edge < 3) failing.push(`${name}, ${theme}: Kante ${nameOf(el)} ${edge.toFixed(2)}:1`);
      }
    });
  }
  assert.deepEqual([...new Set(failing)], []);
  assert.ok(measured >= 300, `Reichweite: ${measured}`);
  // Und die Regel hat ihren Anlass: auf dem nackten Feld faellt Sekundaertext hell unter AA.
  const [{ shell }] = await authPages();
  const bare = groundOf(authCss, shell, MODERN, has);
  assert.ok(contrastRatio(tone(shell, '--color-text-secondary', MODERN), bare) < 4.5);
});

test('R18/R20: das Ladebild steht still, heisst wie die Marke und skizziert Shell und Uebersicht', () => {
  const doc = boot();
  const loading = one(doc, '#app-loading');
  assert.equal(loading.getAttribute('role'), 'progressbar');
  assert.equal(loading.getAttribute('aria-label'), 'Yuvomi', 'die Marke, fest in jeder Sprache');
  const logo = one(loading, '.app-loading__logo');
  eachTheme(doc.querySelector('html'), MODERN, (env, theme) => assert.ok(onGround(shellCss, logo, env) >= 4.5, `${theme}: der Schriftzug steht direkt auf dem Feld, also in Tinte`));
  for (const el of [loading, ...loading.descendants()]) assert.equal(val(shellCss, el, 'animation') ?? 'none', 'none', `${nameOf(el)} pulsiert wieder`);
  const shown = (/** @type {string} */ sel, /** @type {any} */ env) => val(shellCss, one(loading, sel), 'display', env) !== 'none';
  one(loading, '.app-loading__seal');
  assert.deepEqual([shown('.app-loading__capsule', PHONE_NOW), shown('.app-loading__rail', PHONE_NOW)], [true, false], 'am Telefon die Kapsel');
  assert.deepEqual([shown('.app-loading__capsule', MODERN), shown('.app-loading__rail', MODERN)], [false, true], 'am Desktop die Seitenleiste');
  // R21 S9b: seit D5 beginnt die Uebersicht mit Gruss und EINER hohen Programmkarte.
  const page = one(loading, '.app-loading__page').children.map((el) => el.className.split('--').pop()?.split('__').pop());
  assert.deepEqual(page, ['head', 'title', 'weather', 'section', 'program', 'row'], 'in der Reihenfolge der Uebersicht');
});

test('R19: "Sitzung nicht pruefbar" stellt jeden Text auf dieselbe Tafel wie die Zugangsseiten', async () => {
  // Bis v2.91.0 standen Titel, Satz und "Technische Details" ohne Tafel auf dem Feld (4,36:1 und 4,01:1).
  const root = await appState('admin-session-unreachable');
  const panel = one(root, '.session-unreachable');
  const texts = [...panel.descendants()].filter(hasText);
  assert.ok(texts.length >= 5, `Reichweite: ${texts.length} Texte`);
  const [{ panel: auth }] = await authPages();
  for (const base of [MODERN, FLAT]) {
    eachTheme(root.querySelector('html'), base, (env, theme) => {
      for (const el of texts) { const ratio = onGround(shellCss, el, env); assert.ok(ratio >= 4.5, `${theme}: ${nameOf(el)} ${ratio.toFixed(2)}:1`); }
    });
    for (const prop of ['background-color', 'backdrop-filter', '-webkit-backdrop-filter', 'border', 'border-radius', 'box-shadow']) {
      assert.equal(val(shellCss, panel, prop, base), val(authCss, auth, prop, base), `${prop} wie die Zugangstafel`);
    }
  }
});

test('Warntext haelt auf seinem Grund in beiden Themes 4,5:1', () => {
  // `--color-warning` traegt Flaeche, Kante und Zeichen; als Schrift faellt sie auf der Buehne auf 4,47, auf der eigenen Toenung auf 4,00.
  const row = (/** @type {string} */ inner) => `<html><body><div class="app-shell"><div class="app-content">${inner}</div></div></body></html>`;
  const places = [
    ['layout.css', row('<div class="page-toolbar"><div class="page-toolbar__status"><button class="btn page-toolbar__status-btn">x</button></div></div>'), '.page-toolbar__status-btn'],
    ['subscriptions.css', row('<p class="subscriptions-rate-status subscriptions-rate-status--warning">x</p>'), '.subscriptions-rate-status--warning'],
    ['dashboard.css', row('<section class="widget card"><span class="health-widget__refill">x</span></section>'), '.health-widget__refill'],
    ['auth.css', '<html><body><div class="app-shell"><div class="page-transition"><main class="auth-page"><p class="auth-capslock">x</p></main></div></div></body></html>', '.auth-capslock'],
    ['settings.css', row('<article class="caldav-account-item"><div class="settings-status-summary settings-status-summary--warning"><p class="settings-status-summary__status">x</p></div></article>'), '.settings-status-summary__status'],
  ];
  /** @type {any[]} */
  const failing = [];
  for (const [sheet, markup, sel] of places) {
    const css = appCss(sheet === 'layout.css' ? '' : sheet);
    const el = elementOf(markup, sel);
    eachTheme(el.closest('html'), MODERN, (env, theme) => {
      const warm = ink(css, el, env);
      assert.notDeepEqual(warm, ink(css, el.parentElement, env), `${sel}: Warntext hat eine eigene Tinte`);
      const ratio = onGround(css, el, env);
      if (ratio < 4.5) failing.push(`${theme}: ${sel} ${ratio.toFixed(2)}:1`);
    });
  }
  assert.deepEqual(failing, []);
});
