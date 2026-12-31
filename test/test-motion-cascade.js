/**
 * Tests: Bewegung der Shell, gemessen an der Kaskade des gezeichneten Markups (R8, Phase 4).
 * Modul: public/styles/ (layout.css, glass.css, dashboard.css, detail-view.css, reset.css, tokens.css) an der
 *        Shell aus test/drawn-app.js und an den Abzuegen des Seiten-Golden-Masters
 *
 * WARUM: Diese Zusagen standen als Regex auf Regeltext in test-motion.js. Eine Regel galt dort als
 * eingehalten, wenn sie im Blatt STAND; ob sie das gezeichnete Element trifft und gewinnt, blieb offen.
 * Hier zaehlt, welche Dauer, Kurve und Eigenschaft am Element gelten.
 *
 * GRENZE: kein Browser. Ob eine Transition LAEUFT, sieht nur test:document-guards. Die Klassen, die ein
 * Skript setzt (`--visible`, `--closing`), setzt hier der Fall.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-motion-cascade.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appCss, candidates, freshCss, live, masters, one, within, withShell } from './drawn-app.js';
import { DESKTOP, PHONE, at as windowAt, declarations, parseHtml, px, splitTop } from './css-cascade.js';
import { eachRule } from './css-rules.js';
import { matchesComplex } from './fake-dom.js';
import { withOverview } from './overview-harness/index.js';

/** @typedef {Awaited<ReturnType<typeof masters>>[number]} Master */
/** @typedef {typeof PHONE} Env */
/** @typedef {{ ms: number, delay: number, curve: string, discrete: boolean }} Timing */

/** Dieselbe Umgebung unter `prefers-reduced-motion: reduce`. @param {Env} env @returns {Env} */
const reduced = (env) => ({ ...env, media: { ...env.media, 'prefers-reduced-motion': 'reduce' } });

/** @param {string} time */
const inMs = (time) => (time.endsWith('ms') ? Number.parseFloat(time) : Number.parseFloat(time) * 1000);

/**
 * Eine ausgerechnete `transition`-Liste als Karte Eigenschaft -> Dauer, Verzoegerung, Kurve.
 * @param {string | null} value @returns {Map<string, Timing>}
 */
function timings(value) {
  /** @type {Map<string, Timing>} */
  const out = new Map();
  if (!value || value === 'none') return out;
  for (const item of splitTop(value)) {
    const [prop, ...rest] = item.trim().split(/\s+(?![^(]*\))/);
    const times = rest.filter((part) => /^[\d.]+m?s$/.test(part)).map(inMs);
    out.set(prop, {
      ms: times[0] ?? 0, delay: times[1] ?? 0, discrete: rest.includes('allow-discrete'),
      curve: rest.find((part) => !/^[\d.]+m?s$/.test(part) && part !== 'allow-discrete') ?? 'ease',
    });
  }
  return out;
}

/** Die Bewegung einer Eigenschaft - Pflicht. @param {Map<string, Timing>} map @param {string} prop @param {string} what */
function timing(map, prop, what) {
  const got = map.get(prop);
  assert.ok(got, `${what}: ${prop} wechselt ohne Uebergang (${[...map.keys()].join(', ') || 'keiner'})`);
  return got;
}

/**
 * Der Startwert aus `@starting-style`: der letzte, den eine zutreffende Regel nennt.
 * @param {ReturnType<typeof appCss>} css @param {any} el @param {string} prop
 */
function startingValue(css, el, prop) {
  // eachRule() reicht den @starting-style-Block als Ganzes durch: seine Regeln stehen im Rumpf.
  const inner = css.rules.filter((r) => r.selector === '@starting-style' && !r.at.length).flatMap((r) => [...eachRule(r.body)]);
  const hits = inner.filter((r) => splitTop(r.selector).some((s) => matchesComplex(s, el, live())));
  return hits.flatMap((r) => declarations(r.body)).filter((d) => d.prop === prop).at(-1)?.value ?? null;
}

/** `el` traegt `cls`, solange `fn` laeuft. @template T @param {any} el @param {string} cls @param {() => T} fn @returns {T} */
function wearing(el, cls, fn) {
  assert.ok(!el.classList.contains(cls), `Vorbedingung: ${cls} fehlt in Ruhe`);
  el.classList.add(cls);
  try { return fn(); } finally { el.classList.remove(cls); }
}

const MASTERS = await masters((/** @type {string} */ state) => state.startsWith('admin'));
/** @param {string} page @param {string} state @returns {Master} */
function master(page, state) {
  const found = MASTERS.find((m) => m.page === page && m.state === state);
  assert.ok(found, `kein Abzug ${page}/${state}`);
  return found;
}
/** @param {string} name */
const token = (name) => appCss().resolve(`var(${name})`);

// ------------------------------------------------------------------
// Blaetter von unten: Mehr-Blatt und Suche
// ------------------------------------------------------------------

test('Mehr-Blatt und Suche ruhen einen kurzen Hub tiefer und gehen im selben Takt', async () => { await withShell({}, ({ doc }) => {
  const css = appCss();
  for (const sel of ['.more-sheet', '.search-overlay']) {
    const el = one(doc.body, sel);
    /** @param {string} prop */
    const at = (prop) => css.value(el, prop, { env: PHONE, state: live() });
    const lift = /^translateY\((.+)\)$/.exec(at('transform') ?? '')?.[1];
    assert.ok(lift && px(lift) > 0 && px(lift) <= 24, `${sel}: ruht bei ${at('transform')} statt hoechstens 24px tiefer`);
    assert.equal(at('opacity'), '0', sel);
    const exit = timings(at('transition'));
    for (const prop of ['transform', 'opacity']) {
      const { ms, curve } = timing(exit, prop, sel);
      assert.equal(`${ms}ms ${curve}`, token('--sheet-out'), `${sel}: ${prop} geht nicht im Takt des Blatts`);
    }
  }
}); });

test('der Backdrop des Mehr-Blatts blendet mit dem Blatt aus, statt im ersten Frame zu verschwinden', async () => { await withShell({}, ({ doc }) => {
  const css = appCss();
  const el = one(doc.body, '.more-backdrop');
  const sheetEl = one(doc.body, '.more-sheet');
  for (const [name, env] of /** @type {[string, Env][]} */ ([['normal', PHONE], ['reduziert', reduced(PHONE)]])) {
    /** @param {string} prop */
    const at = (prop) => css.value(el, prop, { env, state: live() });
    assert.notEqual(at('display'), 'none', `${name}: display schneidet die Blende ab`);
    assert.deepEqual([at('opacity'), at('visibility'), at('pointer-events')], ['0', 'hidden', 'none'], `${name}: geschlossen unsichtbar und ohne Zeiger`);
    const exit = timings(at('transition'));
    const sheetExit = timing(timings(css.value(sheetEl, 'transition', { env, state: live() })), 'opacity', 'Mehr-Blatt');
    assert.ok(sheetExit.ms > 0, name);
    for (const prop of ['opacity', 'visibility']) assert.equal(timing(exit, prop, `${name}, Ausgang`).ms, sheetExit.ms, `${name}: ${prop} endet nicht mit dem Blatt`);
    wearing(el, 'more-backdrop--visible', () => {
      assert.deepEqual([at('visibility'), at('pointer-events')], ['visible', 'auto'], `${name}: offen sichtbar und mit Zeiger`);
      const enter = timings(at('transition'));
      assert.equal(timing(enter, 'visibility', `${name}, Eingang`).ms, 0, `${name}: beim Oeffnen sofort sichtbar`);
      assert.ok(timing(enter, 'opacity', `${name}, Eingang`).ms > 0, `${name}: er blendet ein`);
    });
  }
}); });

test('waehrend des Zugs folgt der Backdrop dem Finger: Deckkraft aus --sheet-pull, ohne Uebergang', async () => { await withShell({}, ({ doc }) => {
  const css = appCss();
  const el = one(doc.body, '.more-backdrop');
  const sheetEl = one(doc.body, '.more-sheet');
  /** @param {string} prop */
  const at = (prop) => css.value(el, prop, { env: PHONE, state: live() });
  wearing(el, 'more-backdrop--visible', () => {
    assert.equal(px(/** @type {string} */ (at('opacity'))), 1, 'ohne Zug volle Abdunklung');
    el.setAttribute('style', '--sheet-pull: 0.25');
    assert.equal(px(/** @type {string} */ (at('opacity'))), 0.75);
    assert.notEqual(at('transition'), 'none', 'Gegenprobe: ohne Zug gilt der Uebergang');
    sheetEl.setAttribute('data-sheet-drag', 'drag');
    assert.equal(at('transition'), 'none');
    sheetEl.removeAttribute('data-sheet-drag');
    el.removeAttribute('style');
  });
}); });

test('der Tab-Indikator der Kapsel gleitet auf --duration-lg mit --ease-out', async () => { await withShell({}, ({ app }) => {
  const map = timings(appCss().value(one(app, '.nav-bottom__indicator'), 'transition', { env: PHONE, state: live() }));
  const glide = timing(map, 'transform', 'Indikator');
  assert.equal(`${glide.ms}ms ${glide.curve}`, `${token('--duration-lg')} ${token('--ease-out')}`);
  assert.ok(timing(map, 'opacity', 'Indikator').ms > 0);
}); });

// ------------------------------------------------------------------
// Uebersicht: Speed-Dial
// ------------------------------------------------------------------

test('#166: das Backdrop des Speed-Dials liegt in Ruhe nicht im Baum und blendet trotzdem ein und aus', () => {
  const page = master('dashboard', 'admin-mobile');
  const css = appCss(page.sheet);
  const el = one(page.root, '.fab-backdrop');
  /** @param {string} prop */
  const at = (prop) => css.value(el, prop, { env: within(css, page.env), state: live() });
  assert.deepEqual([at('display'), at('opacity')], ['none', '0']);
  const exit = timings(at('transition'));
  assert.ok(timing(exit, 'opacity', 'Ausgang').ms > 0);
  assert.equal(timing(exit, 'display', 'Ausgang').discrete, true, 'ohne allow-discrete faellt es sofort aus dem Baum');
  assert.equal(timing(exit, 'display', 'Ausgang').ms, timing(exit, 'opacity', 'Ausgang').ms, 'der Ausgang haelt es fuer seine Dauer im Baum');
  wearing(el, 'fab-backdrop--visible', () => {
    assert.deepEqual([at('display'), at('opacity')], ['block', '1']);
    assert.equal(startingValue(css, el, 'opacity'), '0', 'ohne Startwert erscheint es hart');
    assert.ok(timing(timings(at('transition')), 'opacity', 'Eingang').ms > timing(exit, 'opacity', 'Ausgang').ms, 'die Einfahrt ist laenger als der Ausgang');
  });
  // Ein Browser ohne allow-discrete verwirft die ganze Deklaration: dahinter muss ein Rueckfall stehen.
  const old = freshCss(page.sheet);
  for (const rule of old.rules) rule.decls = rule.decls.filter((/** @type {any} */ d) => !d.value.includes('allow-discrete'));
  const plain = timings(old.value(el, 'transition', { env: within(old, page.env), state: live() }));
  assert.ok(timing(plain, 'opacity', 'ohne allow-discrete').ms > 0);
});

// Der Speed-Dial schloss so langsam, wie er aufging (250 ms beide Wege, gemessen) - DESIGN.md
// Motion: "Austritt ist kuerzer".
test('DW-P3-11: der Speed-Dial der Uebersicht schliesst schneller, als er aufgeht', () => {
  const page = master('dashboard', 'admin-mobile');
  const css = appCss(page.sheet);
  const el = one(page.root, '.fab-actions');
  const longest = () => {
    const all = [...timings(css.value(el, 'transition', { env: within(css, page.env), state: live() })).values()];
    assert.ok(all.length, 'der Speed-Dial wechselt ohne Uebergang');
    return { ms: Math.max(...all.map((t) => t.ms + t.delay)), curves: new Set(all.map((t) => t.curve)) };
  };
  const exit = longest();
  const enter = wearing(el, 'fab-actions--visible', longest);
  assert.ok(exit.ms > 0 && exit.ms <= 150, `der Austritt dauert ${exit.ms}ms (Ziel <= 150)`);
  assert.ok(exit.ms < enter.ms, `Austritt ${exit.ms}ms ist nicht kuerzer als Eintritt ${enter.ms}ms`);
  assert.deepEqual([...exit.curves], [token('--ease-out')], 'ohne Ueberschwinger');
});

// ------------------------------------------------------------------
// Menue und Detail-Popover
// ------------------------------------------------------------------

test('R20: unter reduzierter Bewegung blendet das Popover-Menue auch im Ausgang', () => {
  const page = master('settings-modules-navigation', 'admin');
  const css = appCss(page.sheet);
  const el = one(page.root, '.popover-menu');
  const map = timings(css.value(el, 'transition', { env: reduced(page.env), state: live() }));
  const fade = timing(map, 'opacity', 'Menue');
  assert.ok(fade.ms > 0);
  for (const prop of ['display', 'overlay']) {
    const held = timing(map, prop, 'Menue');
    assert.deepEqual([held.ms, held.discrete], [fade.ms, true], `${prop}: das Menue schliesst hart`);
  }
  assert.ok(!map.has('transform') && !map.has('scale'), 'die Skalierung bleibt aus');
});

test('R20: unter reduzierter Bewegung blendet der Inhalt der Faltzeile, statt zu springen', () => {
  const page = MASTERS.find((m) => m.env.viewport < 768 && m.root.querySelector('.page-toolbar > *'));
  assert.ok(page, 'Reichweite: ein Kopf am Telefon');
  const css = appCss(page.sheet);
  const el = one(page.root, '.page-toolbar > *');
  wearing(el.parentElement, 'page-toolbar--fold-row', () => {
    const map = timings(css.value(el, 'transition', { env: reduced(within(css, page.env)), state: live() }));
    assert.deepEqual([...map.keys()], ['opacity']);
    assert.ok(timing(map, 'opacity', 'Faltzeile').ms > 0);
  });
});

test('R18: das Detail-Popover geht schneller, als es kommt, und nimmt dabei keinen Zeiger mehr', () => {
  const page = master('calendar', 'admin-event-detail');
  const css = appCss(page.sheet);
  const el = one(page.root, '.detail-popover');
  const env = within(css, DESKTOP);
  /** @param {string} prop */
  const at = (prop) => css.value(el, prop, { env, state: live() }) ?? '';
  const [enterName, enterMs] = at('animation').split(/\s+/);
  assert.notEqual(at('pointer-events'), 'none', 'Gegenprobe: offen nimmt es den Zeiger');
  wearing(el, 'detail-popover--closing', () => {
    const [exitName, exitMs] = at('animation').split(/\s+/);
    assert.notEqual(exitName, enterName, 'die Einfahrt schlaegt den Ausgang');
    assert.equal(run(at('animation')).split(/\s+/).slice(1).join(' '), token('--ease-out'), 'der Ausgang federt');
    assert.match(at('animation'), /\bforwards\b/, 'ohne Fuellung steht es im letzten Frame wieder da');
    assert.ok(inMs(exitMs) > 0 && inMs(exitMs) < inMs(enterMs), `Ausgang ${exitMs}, Einfahrt ${enterMs}`);
    assert.equal(at('pointer-events'), 'none');
  });
});

// ------------------------------------------------------------------
// Die Einfahrt der Blaetter (#1802)
// ------------------------------------------------------------------

/** Kurve und Dauer eines `animation`-Werts ohne den Namen. @param {string} value */
const run = (value) => value.replace(/^\S+\s+/, '').replace(/\s+(?:forwards|both|backwards)$/, '');

test('#1802: ein Blatt steigt nur mit linear() ueber die volle Hoehe und blendet dabei nicht; sonst federt der kurze Hub', async () => { await withShell({}, ({ doc }) => {
  const dialog = MASTERS.find((m) => m.env.viewport < 768 && m.root.querySelector('.modal-panel:not(.modal-panel--closing)'));
  assert.ok(dialog, 'Reichweite: ein Abzug mit Dialog am Telefon');
  const native = MASTERS.find((m) => m.root.querySelector('dialog.dialog-surface'));
  assert.ok(native, 'Reichweite: ein Abzug mit nativem Dialog');
  const more = one(doc.body, '.more-sheet');
  const search = one(doc.body, '.search-overlay');
  more.setAttribute('aria-hidden', 'false');
  search.classList.add('search-overlay--visible');
  const [inMsText] = token('--sheet-in').split(' ');
  const [outMsText] = token('--sheet-out').split(' ');
  assert.ok(inMs(outMsText) < inMs(inMsText) && inMs(inMsText) <= 300, `Eintritt ${inMsText}, Austritt ${outMsText}`);
  for (const [name, el, css] of /** @type {[string, any, ReturnType<typeof appCss>][]} */ ([
    ['Dialog', one(dialog.root, '.modal-panel'), appCss(dialog.sheet)], ['nativer Dialog', one(native.root, 'dialog.dialog-surface'), appCss(native.sheet)], ['Mehr-Blatt', more, appCss()], ['Suche', search, appCss()]])) {
    /** @param {string} prop @param {Env} env */
    const at = (prop, env) => css.value(el, prop, { env: within(css, env), state: live() });
    const spring = at('animation', PHONE) ?? '';
    assert.match(spring, /^sheet-rise /, `${name}: steigt nicht ueber die volle Hoehe`);
    assert.match(run(spring), new RegExp(`^${inMsText} linear\\(`), `${name}: Dauer oder Feder`);
    assert.ok(!timings(at('transition', PHONE)).has('opacity'), `${name}: die Einfahrt blendet`);
    // Ein Browser ohne linear(): der Vollhub schoesse auf der Back-Out-Bezier ueber.
    const old = { ...PHONE, supports: false };
    const fallback = at('animation', old);
    assert.doesNotMatch(fallback ?? '', /sheet-rise/, `${name}: Vollhub ohne linear()`);
    if (/Dialog/.test(name)) assert.equal(run(fallback ?? ''), token('--sheet-in'), name);
    else {
      const enter = timings(at('transition', old));
      const lift = timing(enter, 'transform', name);
      assert.equal(`${lift.ms}ms ${lift.curve}`, token('--sheet-in'), `${name}: der Hub federt`);
      const fade = timing(enter, 'opacity', name);
      assert.equal(`${fade.ms}ms ${fade.curve}`, `${inMsText} ${token('--ease-out')}`, `${name}: die Deckkraft federt nicht`);
    }
    // Unter reduzierter Bewegung kein Weg: keine Einfahrt, oder die Sperre aus reset.css nimmt ihr die Dauer.
    const still = at('animation', reduced(PHONE)) ?? '';
    assert.doesNotMatch(still, /sheet-rise/, `${name}: Vollhub unter reduzierter Bewegung`);
    if (/glass-sheet-in/.test(still)) assert.equal(at('animation-duration', reduced(PHONE)), '0s', `${name}: Weg unter reduzierter Bewegung`);
    // Nur das Blatt am Telefon: die Grenze liegt zwischen 767 und 768.
    assert.match(at('animation', windowAt(PHONE, { width: 767 })) ?? '', /^sheet-rise /, `${name}: bei 767 kein Vollhub`);
    for (const env of [windowAt(PHONE, { width: 768 }), DESKTOP]) assert.doesNotMatch(at('animation', env) ?? '', /sheet-rise/, `${name}: Vollhub bei ${env.viewport}`);
  }
  for (const [name, el] of /** @type {[string, any][]} */ ([['Mehr-Blatt', more], ['Suche', search]])) {
    const map = timings(appCss().value(el, 'transition', { env: reduced(PHONE), state: live() }));
    assert.deepEqual([...map.keys()], ['opacity'], `${name}: unter reduzierter Bewegung blendet es, sonst nichts`);
    assert.equal(map.get('opacity')?.curve, token('--ease-out'), `${name}: die Ersatz-Blende federt`);
  }
  const panel = one(dialog.root, '.modal-panel');
  wearing(panel, 'modal-panel--closing', () => {
    const css = appCss(dialog.sheet);
    assert.equal(run(css.value(panel, 'animation', { env: within(css, PHONE), state: live() }) ?? ''), token('--sheet-out'), 'Dialog: der Ausgang laeuft nicht im Paar');
  });
}); });

test('#1802: kein gezeichnetes Element steigt ueber die volle Hoehe ohne linear(), ab 768 oder unter reduzierter Bewegung', () => {
  let seen = 0;
  for (const m of MASTERS) {
    const css = appCss(m.sheet);
    for (const el of candidates(css, m.root, 'animation', /sheet-rise/)) {
      seen += 1;
      for (const [why, env] of /** @type {[string, Env][]} */ ([
        ['ohne linear()', { ...PHONE, supports: false }], ['bei 768', windowAt(PHONE, { width: 768 })], ['am Desktop', DESKTOP], ['unter reduzierter Bewegung', reduced(PHONE)]])) {
        assert.doesNotMatch(css.value(el, 'animation', { env: within(css, env), state: live() }) ?? '', /sheet-rise/, `${m.page}/${m.state} .${el.className}: Vollhub ${why}`);
      }
    }
  }
  assert.ok(seen > 0, 'Reichweite: ein Abzug mit steigendem Blatt');
});

// ------------------------------------------------------------------
// Druck, Skelett, Zeiger
// ------------------------------------------------------------------

test('R22: Chips, Segmente, Menueeintraege, Knoepfe und Karten geben beim Druck auf ihrer Stufe nach', () => {
  assert.deepEqual([token('--press-scale-sm'), token('--press-scale-lg')], ['0.95', '0.98']);
  /** @type {[string, 'sm' | 'lg'][]} */
  const pressable = [
    ['.filter-chip', 'sm'], ['.segmented__item', 'sm'], ['.sub-tab', 'sm'], ['.popover-menu__item', 'sm'], ['.btn--icon', 'sm'],
    ['.row-action', 'sm'], ['.page-fab', 'sm'], ['.btn--primary', 'lg'], ['.metric-card--tile', 'lg'],
    ['.note-card', 'lg'], ['.meal-card', 'lg'],
  ];
  const missing = [];
  for (const [sel, step] of pressable) {
    const hit = MASTERS.find((m) => m.root.querySelector(`${sel}:not([disabled])`));
    if (!hit) { missing.push(sel); continue; }
    const el = one(hit.root, `${sel}:not([disabled])`);
    const css = appCss(hit.sheet);
    const env = within(css, hit.env);
    const pressed = css.value(el, 'transform', { env, state: live(new Map([[el, new Set(['active', 'hover'])]])) }) ?? '';
    const scale = /scale\(([\d.]+)\)/.exec(pressed)?.[1];
    assert.equal(scale, token(`--press-scale-${step}`), `${sel} (${hit.page}/${hit.state}): gibt nicht die Stufe ${step} nach (${pressed || 'nichts'})`);
    assert.doesNotMatch(css.value(el, 'transform', { env, state: live() }) ?? '', /scale\(0/, `${sel}: in Ruhe schon gedrueckt`);
  }
  assert.deepEqual(missing, [], 'Reichweite: kein Abzug zeigt den Baustein');
});

test('R19: das Skelett wartet --duration-sm, bevor es einblendet, und schimmert ohne neu zu malen', async () => {
  const hits = MASTERS.flatMap((m) => m.root.querySelectorAll('.skeleton').slice(0, 1).map((/** @type {any} */ el) => ({ m, el })));
  const doc = hits[0] ?? null;
  const el = doc?.el ?? null;
  assert.ok(el, 'Reichweite: ein Abzug mit Skelett');
  const css = appCss(doc.m.sheet);
  const env = within(css, doc.m.env);
  const parts = (css.value(el, 'animation', { env, state: live() }) ?? '').split(/\s+(?![^(]*\))/);
  const times = parts.filter((part) => /^[\d.]+m?s$/.test(part)).map(inMs);
  assert.ok(times[0] > 0, 'es steht ab dem ersten Frame');
  assert.equal(times[1], inMs(token('--duration-sm')), 'ein Aufblitzen fuer 80ms ist Flackern, kein Status');
  assert.ok(parts.includes('backwards') || parts.includes('both'), 'waehrend der Wartezeit bleibt es unsichtbar');
  const sheen = css.value(el, 'animation', { env, state: live(), pseudo: 'after' }) ?? '';
  assert.match(sheen, /\binfinite\b/, 'das Band schimmert');
  assert.equal(css.value(el, 'animation', { env: reduced(env), state: live(), pseudo: 'after' }), 'none', 'unter reduzierter Bewegung schimmert es weiter');
  // Kein Blatt bringt den alten Verlauf zurueck: jedes Skelett der Abzuege und das der ladenden
  // Uebersicht. GRENZE: ein Skelett, das weder dort noch hier gezeichnet wird, sieht der Fall nicht.
  /** @param {any} root @param {string} sheet @param {string} where */
  const calm = (root, sheet, where) => {
    const own = appCss(sheet);
    const old = ['background-size', 'background-position'].flatMap((prop) => candidates(own, root, prop, /./)).filter((e) => e.classList.contains('skeleton'));
    assert.deepEqual(old.map((e) => e.className), [], `${where}: der alte Schimmer malt in jedem Frame`);
  };
  for (const m of MASTERS) calm(m.root, m.sheet, `${m.page}/${m.state}`);
  await withOverview({ user: { id: 1, role: 'admin', display_name: 'Ada' }, hold: true }, ({ container }) => {
    assert.ok(container.querySelector('.widget-skeleton .skeleton'), 'Reichweite: die Uebersicht laedt noch');
    calm(container, 'dashboard.css', 'Uebersicht beim Laden');
  });
});

// Gemessen am 1280er Journal beim Mausrad-Scrollen mit dem Zeiger ueber der Liste: mit der
// 150-ms-Blende der Zeile 11-22 von 300 Frames ueber 33 ms, ohne sie 0.
test('R22: die Buchungszeile traegt am Zeiger keine Hover-Blende - unter jeder blendete sie beim Scrollen', () => {
  const page = MASTERS.find((m) => m.page === 'budget' && m.env.media.hover === 'hover' && m.root.querySelector('.budget-entry.list-row'));
  assert.ok(page, 'Reichweite: ein Desktop-Abzug mit Buchungen');
  const css = appCss(page.sheet);
  const el = one(page.root, '.budget-entry.list-row');
  assert.equal(css.value(el, 'transition', { env: within(css, page.env), state: live() }), 'none');
  assert.ok(timings(css.value(el, 'transition', { env: within(css, PHONE), state: live() })).size > 0, 'Gegenprobe: am Finger blendet der Druck');
});

// ------------------------------------------------------------------
// Leerzustand und Uebersicht
// ------------------------------------------------------------------

test('R18: der Leerzustand steht nach hoechstens 300 ms, samt Verzoegerung, auch sein Knopf und seine Suchbegriffe', async () => {
  let moving = 0;
  /** @type {Set<string>} */
  const parts = new Set();
  /** @param {any} root @param {string} sheet @param {Env} env @param {string} where */
  const measure = (root, sheet, env, where) => {
    const css = appCss(sheet);
    for (const box of root.querySelectorAll('.empty-state')) for (const el of [box, ...box.querySelectorAll('*')]) {
      for (const name of el.classList) parts.add(name);
      const value = css.value(el, 'animation', { env: within(css, env), state: live() });
      if (!value || value === 'none') continue;
      const times = value.split(/\s+(?![^(]*\))/).filter((part) => /^[\d.]+m?s$/.test(part)).map(inMs);
      assert.ok(times.length > 0 && times.reduce((x, y) => x + y, 0) <= 300, `${where} ${el.className}: ${value}`);
      moving += 1;
    }
  };
  for (const m of MASTERS) measure(m.root, m.sheet, m.env, `${m.page}/${m.state}`);
  // Die leere Suche mit ihren Begriffen zeigt kein Abzug: der Baustein zeichnet sie.
  await withShell({}, async ({ doc }) => {
    const { emptyStateHTML } = await import('../public/utils/empty-state.ts');
    const host = doc.createElement('div');
    host.insertAdjacentHTML('beforeend', emptyStateHTML({ title: 'x', description: 'y', hint: 'z', terms: [{ text: 'Milch', icon: 'search' }], action: { label: 'Neu', attrs: { id: 'cta' } } }));
    measure(host, '', PHONE, 'Baustein');
  });
  assert.ok(moving > 0, 'Gegenprobe: der Leerzustand blendet ein');
  for (const name of ['empty-state__cta', 'empty-state__terms', 'empty-state__hint']) assert.ok(parts.has(name), `Reichweite: ${name} wurde gemessen`);
});

test('DW-P3-12: Ablage, Chips und Kachelleisten blenden aus dem Nichts in --duration-md ein', () => {
  for (const sel of ['.widget-restore', '.widget-restore-chip-group', '.widget-restore__chips > .widget-restore-chip', '.widget-edit-controls']) {
    // Den Chip des Heute-Blocks (direktes Kind der Leiste) zeigt kein Abzug: er steht allein in seiner Leiste.
    const lone = { root: parseHtml('<div class="widget-restore__chips"><button class="widget-restore-chip"></button></div>'), sheet: 'dashboard.css', env: DESKTOP };
    const hit = sel.includes('>') ? lone : MASTERS.find((m) => m.page === 'dashboard' && m.root.querySelector(sel));
    assert.ok(hit, `Reichweite: kein Abzug zeigt ${sel}`);
    const css = appCss(hit.sheet);
    const el = one(hit.root, sel);
    assert.equal(startingValue(css, el, 'opacity'), '0', `${sel}: ohne Startwert erscheint es hart`);
    const fade = timing(timings(css.value(el, 'transition', { env: within(css, hit.env), state: live() })), 'opacity', sel);
    assert.equal(`${fade.ms}ms ${fade.curve}`, `${token('--duration-md')} ${token('--ease-out')}`, sel);
  }
});
