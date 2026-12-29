/**
 * Tests: Bewegung, ausgerechnet - Kurven, Ausgaenge, reduzierte Bewegung, Druck, Glas (R8, Phase 4).
 * Modul: public/styles/ an der Shell (test/drawn-app.js), an den Abzuegen des Seiten-Golden-Masters und, fuer
 *        Klassen, die beide nicht zeigen, am Element, das ein Selektor meint (`builtFrom`, test/css-motion.js).
 *
 * WARUM: Diese Zusagen standen als Regex auf Regeltext in test-motion.js. Eine Regel, die im Blatt steht,
 * muss nicht gewinnen, und eine Bewegung steht nie in einer Regel allein: Dauer aus tokens.css, Sperre aus
 * reset.css, Stuetzpunkte aus `@keyframes`. Hier zaehlt, was am Element ankommt.
 *
 * GRENZE: kein Browser. Ob die Bewegung laeuft, sieht nur test:document-guards. Die Verbote, die den ganzen
 * Quellbaum meinen (Literal-Dauer, Keyword-Kurve), stehen in test-motion.js.
 *
 * Ausfuehren: npm run test:motion-computed
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMPONENT_SHEETS, SHELL_SHEETS, appCss, candidates, dependsOn, live, masters, nameOf, one, snapshot, within, withShell } from './drawn-app.js';
import { DESKTOP, PHONE, at as windowAt, declarations, px, rootTokens, splitTop } from './css-cascade.js';
import { SHEETS, allFrames, builtFrom, frames, inMs, motionCss, moved, runOf } from './css-motion.js';

/** @typedef {typeof PHONE} Env */
/** @typedef {ReturnType<typeof motionCss>} Css */
/** @param {Env} env @returns {Env} */
const reduced = (env) => ({ ...env, media: { ...env.media, 'prefers-reduced-motion': 'reduce' } });
/** @param {string} name */
const token = (name) => appCss().resolve(`var(${name})`);
/** @param {string} name */
const ms = (name) => inMs(token(name));

const MASTERS = await masters();
// Dialoge haengen in der App an <body>; der Rahmen der Abzuege stellt sie in `.app-content`, wo reset.css das Glas abschaltet.
for (const m of MASTERS) for (const dialog of m.root.querySelectorAll('dialog, .modal-overlay')) one(m.root, 'body').append(dialog);
/** @type {Map<string, Css>} */
const sheets = new Map();
/** `motionCss()`, je Seitenblatt einmal. @param {string} [own] */
function motion(own = '') {
  const css = sheets.get(own) ?? motionCss(own);
  sheets.set(own, css);
  return css;
}

/** Die Blaetter, die nur eine Seite laedt. */
const PAGE_SHEETS = SHEETS.filter((f) => !SHELL_SHEETS.includes(f) && !COMPONENT_SHEETS.includes(f));
/**
 * Jeder Selektor der App, dessen Regel `prop` setzt: Blatt, Kaskade, gebautes Element.
 * @param {string} prop @param {(decl: any, rule: any) => boolean} [wanted]
 */
function* rulesSetting(prop, wanted = () => true) {
  const shell = motion().rules.length;
  for (const own of ['', ...PAGE_SHEETS]) {
    const css = motion(own);
    for (const rule of own ? css.rules.slice(shell) : css.rules) {
      if (!rule.decls.some((/** @type {any} */ d) => d.prop === prop && wanted(d, rule))) continue;
      for (const selector of rule.selectors) {
        if (/::view-transition/.test(selector)) continue;
        yield { own: own || 'Shell', css, rule, selector, ...builtFrom(selector) };
      }
    }
  }
}
/** Der Zustand eines gebauten Elements. @param {{ pseudo?: string, states: Map<any, Set<string>> }} built @param {Css} css @param {Env} env */
const query = (built, css, env) => ({ env: within(css, env), state: Object.assign(live(built.states), { snapshot: true }), pseudo: built.pseudo });

// ------------------------------------------------------------------
// Kurven und Tokens
// ------------------------------------------------------------------

const WITH_LINEAR = PHONE;
/** Ein Browser, der alles kann ausser `linear()`. */
const WITHOUT_LINEAR = { ...PHONE, supports: (/** @type {string} */ condition) => !/\blinear\(/.test(condition) };
/** Ein Token am Wurzelelement, mit oder ohne `linear()`. @param {string} name @param {any} env @returns {string} */
const rootToken = (name, env) => appCss().value(builtFrom(':root').el, name, { env, state: live() }) ?? '';

/** Der hoechste Punkt einer Kurve. @param {string} curve */
function peak(curve) {
  const bezier = /^cubic-bezier\((.+)\)$/.exec(curve);
  if (!bezier) return Math.max(...stopsOf(curve).map((s) => s.v));
  const [, y1, , y2] = bezier[1].split(',').map(Number);
  return Math.max(...Array.from({ length: 1001 }, (_, i) => i / 1000).map((t) => 3 * (1 - t) ** 2 * t * y1 + 3 * (1 - t) * t ** 2 * y2 + t ** 3));
}
/** Die Stuetzpunkte einer `linear()`-Kurve: Wert und Stelle in Prozent. @param {string} curve */
function stopsOf(curve) {
  const inner = /^linear\((.+)\)$/.exec(curve)?.[1];
  assert.ok(inner, `keine linear()-Kurve: ${curve}`);
  const stops = splitTop(inner).map((s) => s.split(/\s+/));
  return stops.map(([v, at], i) => ({ v: Number.parseFloat(v), at: at ? Number.parseFloat(at) : i === 0 ? 0 : 100 }));
}

test('eine Kurvenfamilie: die Shorthands fuehren eine Dauer aus der Skala und --ease-out, das Blatt seine Feder und einen Ausgang ohne', () => {
  const scale = new Set([...rootTokens().keys()].filter((name) => /^--duration-/.test(name)).map((name) => token(name)));
  assert.ok(scale.size >= 6, 'Reichweite: die Dauerskala');
  /** @type {[string, string][]} */
  const pairs = [['--transition-fast', '--ease-out'], ['--transition-base', '--ease-out'], ['--transition-slow', '--ease-out'], ['--transition-glass', '--ease-glass'], ['--sheet-in', '--ease-sheet'], ['--sheet-out', '--ease-out']];
  for (const [name, curve] of pairs) {
    for (const env of [WITH_LINEAR, WITHOUT_LINEAR]) {
      const [duration, ...rest] = splitTop(rootToken(name, env), ' ');
      assert.ok(scale.has(duration), `${name}: ${duration} steht nicht in der Skala`);
      assert.equal(rest.join(' '), rootToken(curve, env), `${name}: nicht auf ${curve}`);
    }
  }
  const [enter, exit] = ['--sheet-in', '--sheet-out'].map((name) => inMs(splitTop(token(name), ' ')[0]));
  assert.ok(exit < enter && enter <= 300, `Blatt: Austritt ${exit}, Eintritt ${enter}`);
  assert.ok(peak(token('--ease-out')) <= 1, 'der Austritt schwingt ueber');
});

test('die Federn: linear() nur, wo der Browser es kennt; gleicher Gipfel wie ihre Bezier, und nach 60 % in Ruhe', () => {
  // Gemessen (R21): die Bezier hing 117ms sichtbar ueber der Ruhelage, die Feder kommt frueher zur Ruhe.
  for (const [name, rest, high] of /** @type {[string, number, number][]} */ ([['--ease-glass', 60, 1.098], ['--ease-sidebar-glide', 60, 1.02]])) {
    const [spring, bezier] = [rootToken(name, WITH_LINEAR), rootToken(name, WITHOUT_LINEAR)];
    assert.match(bezier, /^cubic-bezier\(/, `${name}: der Rueckfall ist keine Bezier`);
    assert.ok(Math.abs(peak(bezier) - high) <= 0.002, `${name}: der Rueckfall schwingt auf ${peak(bezier)} statt ${high}`);
    const stops = stopsOf(spring);
    assert.deepEqual([stops[0].v, stops.at(-1)?.v], [0, 1], name);
    assert.ok(Math.abs(peak(spring) - peak(bezier)) <= 0.01, `${name}: Gipfel ${peak(spring)} statt ${peak(bezier)}`);
    const late = stops.filter((s) => s.at >= rest);
    assert.ok(late.length > 1 && late.every((s) => Math.abs(s.v - 1) <= 0.01), `${name}: haengt nach ${rest} %`);
  }
  // Ohne linear() darf keine Kurve eine sein: im alten Browser waere jede Transition damit ungueltig.
  const curves = [...rootTokens().keys()].filter((name) => /^--(?:ease|transition|sheet)-/.test(name));
  assert.ok(curves.length >= 10, `Reichweite: ${curves.length} Kurven`);
  for (const name of curves) assert.doesNotMatch(rootToken(name, WITHOUT_LINEAR), /\blinear\(/, `${name}: linear() ohne @supports`);
});

test('#1802: die Blattfeder ist kritisch gedaempft - monoton, nie ueber 1, ab 75 % am Ziel; ohne linear() gilt die Glasfeder', () => {
  assert.equal(rootToken('--ease-sheet', WITHOUT_LINEAR), rootToken('--ease-glass', WITHOUT_LINEAR));
  const stops = stopsOf(rootToken('--ease-sheet', WITH_LINEAR));
  assert.deepEqual([stops[0].v, stops.at(-1)?.v], [0, 1]);
  assert.ok(stops.every((s, i) => s.v <= 1 && (i === 0 || s.v >= stops[i - 1].v)), 'ueber die volle Hoehe waere ein Ueberschwinger sichtbar');
  const late = stops.filter((s) => s.at >= 75);
  assert.ok(late.length > 1 && late.every((s) => s.v >= 0.99), 'die Feder haengt am Ende');
});

test('Lade-Schimmer, Wisch-Hinweis und Spinner nehmen ihr Tempo aus ihrem Token', () => {
  // Der Schimmer malt sonst in jedem Frame, auf jeder Linie, genau waehrend des Starts (R19).
  assert.deepEqual(moved('skeleton-shimmer'), ['transform']);
  /** @type {[string, string][]} */
  const clocks = [['skeleton-shimmer', '--shimmer-period'], ['swipe-nudge', '--hint-nudge'], ['swipe-nudge', '--hint-delay'], ['status-spin', '--spin-period']];
  for (const [name, clock] of clocks) {
    assert.ok(ms(clock) > 0, `${clock}: keine Zeit`);
    const follows = dependsOn(appCss(), clock);
    const uses = [...rulesSetting('animation', (d) => new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(d.value))];
    assert.ok(uses.length > 0, `Reichweite: jemand spielt ${name}`);
    for (const use of uses) {
      const [decl] = use.rule.decls.filter((/** @type {any} */ d) => d.prop === 'animation');
      assert.match(decl.value, follows, `${use.own}: ${use.selector} haengt nicht an ${clock}`);
      const run = runOf(use.css, use.el, query(use, use.css, PHONE));
      assert.ok(run && [run.ms, run.delay].includes(ms(clock)), `${use.selector}: ${run?.ms}ms nach ${run?.delay}ms`);
    }
  }
});

// ------------------------------------------------------------------
// Ausgaenge und Keyframes
// ------------------------------------------------------------------

test('jeder Ausgang schlaegt seine Einfahrt, auf jeder Breite', () => {
  // Die Tafel stand beim Schliessen 400ms still: Einfahrt und Ausgang wogen gleich, und das spaetere Blatt gewann.
  /** @type {Set<string>} */
  const seen = new Set();
  for (const built of rulesSetting('animation', (d) => d.value !== 'none')) {
    const { css, el, selector } = built;
    const chain = [el, ...parents(el)];
    const exits = chain.flatMap((node) => [...node.classList].filter((c) => /--(?:closing|out)$/.test(c)).map((cls) => ({ node, cls })));
    if (!exits.length) continue;
    for (const { node, cls } of exits) node.classList.add(cls.replace(/--(?:closing|out)$/, ''));
    for (const width of [390, 767, 768, 1024, 1440]) {
      const env = windowAt(width < 1024 ? PHONE : DESKTOP, { width });
      const out = runOf(css, el, query(built, css, env));
      for (const { node, cls } of exits) node.classList.remove(cls);
      const enter = runOf(css, el, query(built, css, env));
      for (const { node, cls } of exits) node.classList.add(cls);
      if (enter) assert.notEqual(out?.name, enter.name, `${selector} @${width}: spielt die Einfahrt`);
      assert.ok(out, `${selector} @${width}: kein Ausgang`);
      seen.add(exits[0].cls);
      // Der Ausgang geht wirklich: er endet unsichtbar und bleibt es, bis der Knoten faellt.
      const end = frames(out.name).get(100);
      assert.equal(end?.get('opacity'), '0', `${selector} @${width}: ${out.name} endet sichtbar`);
      assert.match(out.fill, /^(?:both|forwards)$/, `${selector} @${width}: springt am Ende zurueck`);
    }
  }
  for (const cls of ['modal-panel--closing', 'modal-overlay--closing']) assert.ok(seen.has(cls), `Reichweite: ${cls} (gesehen: ${[...seen]})`);
});

/** @param {any} el @returns {any[]} */
function parents(el) {
  const out = [];
  for (let node = el.parentElement; node && node.tag !== '#root'; node = node.parentElement) out.push(node);
  return out;
}

test('Tafel und Overlay haben auf jeder Breite einen Ausgang, und der ist kuerzer als die Einfahrt', () => {
  const css = motion();
  for (const width of [390, 767, 768, 1024, 1440]) {
    const env = windowAt(width < 1024 ? PHONE : DESKTOP, { width });
    for (const base of ['modal-panel', 'modal-overlay']) {
      const enter = builtFrom(`.${base}`);
      const exit = builtFrom(`.${base}.${base}--closing`);
      const [came, went] = [enter, exit].map((b) => runOf(css, b.el, query(b, css, env)));
      assert.ok(came && went, `${base} @${width}: ${came?.name ?? 'keine Einfahrt'} / ${went?.name ?? 'kein Ausgang'}`);
      assert.ok(went.ms > 0 && went.ms <= came.ms, `${base} @${width}: Ausgang ${went.ms}, Einfahrt ${came.ms}`);
    }
  }
});

/** Der senkrechte Weg eines Stuetzpunkts in px, an einem Blatt von 740 px. @param {string} name @param {number} at */
const lift = (name, at) => px((/translateY\((.+)\)$/.exec(appCss().resolve(frames(name).get(at)?.get('transform') ?? ''))?.[1] ?? 'fehlt').replace(/env\([^()]*\)/g, '0px'), { percent: 740 });

test('der Hub des Blatts: auf der Glasfeder hoechstens 24 px, ueber die volle Hoehe nur ohne Blende, der Ausgang wieder kurz', () => {
  const springy = [...allFrames().keys()].filter((name) => /sheet-in$/.test(name));
  assert.ok(springy.includes('glass-sheet-in'), 'Reichweite: die Einfahrt auf der Glasfeder');
  for (const name of springy) assert.ok(lift(name, 0) > 0 && lift(name, 0) <= 24, `${name}: ${lift(name, 0)}px - die Feder wirft die Tafel ueber ihre Ruhelage`);
  assert.ok(lift('sheet-rise', 0) > 740, 'das Blatt beginnt nicht unter dem Rand');
  assert.deepEqual(moved('sheet-rise'), ['transform'], 'das Blatt blendet, statt zu steigen');
  assert.ok(lift('sheet-out', 100) > 0 && lift('sheet-out', 100) <= 24, `sheet-out: ${lift('sheet-out', 100)}px`);
});

test('das Detail-Popover nimmt im Ausgang 4 % zurueck und skaliert in der Einfahrt nicht: dort wird es vermessen', () => {
  const page = MASTERS.find((m) => m.root.querySelector('.detail-popover'));
  assert.ok(page, 'Reichweite: ein Abzug mit Detail-Popover');
  const css = motion(page.sheet);
  const el = /** @type {any} */ (one(page.root, '.detail-popover'));
  const play = () => { const run = runOf(css, el, { env: within(css, DESKTOP) }); assert.ok(run, 'das Popover bewegt sich nicht'); return run.name; };
  const enter = play();
  el.classList.add('detail-popover--closing');
  const exit = play();
  el.classList.remove('detail-popover--closing');
  assert.doesNotMatch([...frames(enter).values()].map((d) => `${d.get('transform')} ${d.get('scale')}`).join(' '), /scale|\d/, `${enter}: verfaelscht positionPopover()`);
  assert.deepEqual([frames(exit).get(100)?.get('transform'), frames(exit).get(100)?.get('opacity')], ['scale(0.96)', '0'], exit);
});

test('jede @keyframes hat einen Nutzer', () => {
  /** @type {Set<string>} */
  const played = new Set();
  for (const own of ['', ...PAGE_SHEETS]) {
    for (const rule of motion(own).rules) {
      for (const d of rule.decls) if (/^animation(?:-name)?$/.test(d.prop)) for (const word of d.value.split(/[\s,]+/)) played.add(word);
    }
  }
  const names = [...allFrames().keys()];
  assert.ok(names.length > 30, `Reichweite: ${names.length} Keyframes`);
  assert.deepEqual(names.filter((name) => !played.has(name)), [], 'Keyframes ohne Nutzer - loeschen statt mit einem Kommentar am Leben halten');
});

// ------------------------------------------------------------------
// Reduzierte Bewegung
// ------------------------------------------------------------------

/** Die Eigenschaften einer `transition`-Liste. @param {string | null} value */
const listed = (value) => (!value || value === 'none' ? [] : splitTop(value).map((item) => item.trim().split(/\s+/)[0]));
/** Was nur blendet: Deckkraft, samt den diskreten Schaltern, die die Flaeche bis zum Ende halten. @param {string[]} props */
const onlyFades = (props) => props.includes('opacity') && props.every((p) => ['opacity', 'visibility', 'overlay', 'display'].includes(p));
/** Eine Drehung auf der Stelle: der Spinner. @param {string} name */
const spins = (name) => { const stops = frames(name); return stops.size === 1 && /^rotate\((?:360deg|1turn)\)$/.test(stops.get(100)?.get('transform') ?? '') && moved(name).length === 1; };

/** Die eine Statusdrehung der App. */
const spinner = () => { const css = motion(); const b = builtFrom('.btn--loading::after'); const run = runOf(css, b.el, query(b, css, PHONE)); assert.ok(run && spins(run.name), 'Reichweite: der Spinner am Knopf'); return run.name; };

test('reduzierte Bewegung: kein Element der App bewegt sich - es blendet hoechstens, oder es dreht als Spinner', () => {
  let still = 0;
  const kept = new Set();
  for (const built of [...rulesSetting('transition'), ...rulesSetting('transition-duration'), ...rulesSetting('transition-property')]) {
    const { css, el, selector } = built;
    for (const env of [PHONE, DESKTOP]) {
      const q = query(built, css, reduced(env));
      const props = listed(css.value(el, 'transition-property', q));
      const took = css.value(el, 'transition-duration', q) ?? '';
      if (splitTop(took).every((t) => inMs(t) <= 0) || !props.length) { still += 1; continue; }
      assert.ok(onlyFades(props), `${built.own}: ${selector} laeuft ${took} und bewegt ${props.join(', ')}`);
      kept.add(selector);
    }
  }
  assert.ok(still > 200 && kept.size >= 5, `Reichweite: ${still} stehen, ${kept.size} blenden`);
  let runs = 0;
  const status = spinner();
  for (const built of rulesSetting('animation')) {
    const { css, el, selector } = built;
    for (const env of [PHONE, DESKTOP]) {
      const run = runOf(css, el, query(built, css, reduced(env)));
      if (!run || run.ms === 0) continue;
      runs += 1;
      assert.ok(run.name === status || moved(run.name).every((p) => p === 'opacity'), `${built.own}: ${selector} spielt ${run.name} (${moved(run.name)})`);
    }
  }
  assert.ok(runs >= 6, `Reichweite: nur ${runs} laufende Animationen`);
});

test('reduzierte Bewegung: jede Ersatz-Blende laeuft wirklich - die Sperre schneidet sie nicht ab', () => {
  let fades = 0;
  const lost = [];
  /** Blenden, die auf keiner Breite ankommen. @type {Map<string, boolean>} */
  const arrives = new Map();
  for (const built of rulesSetting('transition', (_, rule) => rule.at.some((/** @type {string} */ a) => /prefers-reduced-motion:\s*reduce/.test(a)))) {
    const { css, el, selector } = built;
    for (const env of [PHONE, DESKTOP]) {
      const q = query(built, css, reduced(env));
      // Gemeint ist eine Blende; was am Element ankommt, muss eine sein und laufen.
      if (!onlyFades(listed(built.rule.decls.find((/** @type {any} */ d) => d.prop === 'transition-property')?.value ?? null))) continue;
      const key = `${built.own}: ${selector}`;
      const here = onlyFades(listed(css.value(el, 'transition-property', q)));
      arrives.set(key, arrives.get(key) || here);
      if (!here) continue;
      fades += 1;
      if (!(inMs(css.value(el, 'transition-duration', q) ?? '0s') > 0)) lost.push(key);
    }
  }
  assert.ok(fades >= 4, `Reichweite: ${fades} Ersatz-Blenden`);
  assert.deepEqual([...new Set(lost)], [], 'Ersatz-Blende ohne --motion-fade');
  assert.deepEqual([...arrives].filter(([, yes]) => !yes).map(([key]) => key), [], 'Ersatz-Blende, die in der Kaskade verliert');
  // Der neue Zeitraum blendet statt zu ziehen; sonst kommt er von der Seite.
  const css = motion();
  const swipe = builtFrom('.period-swipe-in--fade');
  const blend = runOf(css, swipe.el, query(swipe, css, reduced(PHONE)));
  assert.ok(blend && blend.ms === ms('--duration-sm') && moved(blend.name).join() === 'opacity', `Zeitraum-Wisch: ${blend?.name} ${blend?.ms}ms`);
  for (const dir of ['next', 'prev']) {
    const pull = builtFrom(`.period-swipe-in--${dir}`);
    assert.ok(moved(runOf(css, pull.el, query(pull, css, PHONE))?.name ?? '').includes('transform'), `${dir}: gleitet nicht herein`);
    assert.equal(runOf(css, pull.el, query(pull, css, reduced(PHONE)))?.ms ?? 0, 0, `${dir}: gleitet unter reduzierter Bewegung`);
  }
});

test('die Abmeldung von der Sperre gibt es nur unter reduzierter Bewegung', () => {
  let seen = 0;
  for (const prop of ['--motion-fade', '--motion-blend']) {
    for (const built of rulesSetting(prop)) {
      seen += 1;
      const { css, el, selector } = built;
      for (const env of [PHONE, DESKTOP]) assert.equal(css.value(el, prop, query(built, css, env)), null, `${built.own}: ${selector} setzt ${prop} immer`);
    }
  }
  assert.ok(seen >= 8, `Reichweite: ${seen} Abmeldungen`);
});

test('Spinner D12: jede Statusdrehung hat ein Tempo und eine Form - und dreht unter reduzierter Bewegung weiter', () => {
  // Gemessen (R21): drei Spinner in drei Tempi (550, 700, 800 ms); unter reduzierter Bewegung standen sie wie ein haengender Vorgang.
  /** @type {Set<string>} */
  const names = new Set();
  const found = new Set();
  for (const built of rulesSetting('animation', (d) => /\binfinite\b/.test(d.value))) {
    const { css, el, selector } = built;
    const run = runOf(css, el, query(built, css, DESKTOP));
    if (!run || !spins(run.name)) continue;
    // Die Strahlen der Sonne sind Dekor, kein Vorgang: sie stehen unter reduzierter Bewegung.
    if (parents(el).concat(el).some((node) => /weather/.test(node.className))) {
      assert.equal(runOf(css, el, query(built, css, reduced(DESKTOP)))?.ms ?? 0, 0, `${selector}: Dekor dreht unter reduzierter Bewegung`);
      continue;
    }
    found.add(selector);
    names.add(run.name);
    assert.deepEqual([run.ms, run.count], [ms('--spin-period'), 'infinite'], selector);
    const calm = runOf(css, el, query(built, css, reduced(DESKTOP)));
    assert.deepEqual([calm?.name, calm?.ms, calm?.count], [run.name, run.ms, 'infinite'], `${selector}: friert unter reduzierter Bewegung ein`);
  }
  assert.ok(found.size >= 3, `Reichweite: ${[...found]}`);
  assert.equal(names.size, 1, `mehr als eine Statusdrehung: ${[...names]}`);
});

// ------------------------------------------------------------------
// Kopf, Inhalt, FAB
// ------------------------------------------------------------------

test('der Seiteninhalt steht: keine Feder, kein Versatz, auch nicht waehrend des Wechsels', async () => { await withShell({}, ({ doc, app }) => {
  const css = motion();
  const page = /** @type {any} */ (one(app, '.page-transition'));
  const html = /** @type {any} */ (doc.documentElement);
  for (const classes of [[], ['navigating'], ['navigating', 'page-swapping'], ['navigating', 'page-swapping', 'page-cut']]) {
    html.classList.add(...classes);
    for (const env of [PHONE, DESKTOP]) {
      const at = (/** @type {string} */ prop) => css.value(page, prop, { env, state: live() }) ?? 'none';
      assert.deepEqual([runOf(css, page, { env }), at('transition'), at('transform'), at('translate')], [null, 'none', 'none', 'none'], classes.join(' ') || 'in Ruhe');
    }
    html.classList.remove(...classes);
  }
  // Und keine Spielart des Huellelements bewegt ihn: hoechstens blendet sie.
  for (const built of ['animation', 'transition', 'transform', 'translate'].flatMap((prop) => [...rulesSetting(prop)])) {
    if (![...built.el.classList].some((c) => c.startsWith('page-transition'))) continue;
    for (const env of [PHONE, DESKTOP]) {
      const q = query(built, built.css, env);
      const props = listed(built.css.value(built.el, 'transition', q));
      const run = runOf(built.css, built.el, q);
      assert.ok((!props.length || onlyFades(props)) && (!run || moved(run.name).join() === 'opacity'), `${built.own}: ${built.selector} bewegt den Inhalt`);
      for (const prop of ['transform', 'translate']) assert.equal(built.css.value(built.el, prop, q) ?? 'none', 'none', built.selector);
    }
  }
}); });

test('Large Title: der Titel blendet beim Ein- und Ausklappen in seinen neuen Schnitt, nie beim Aufbau und nie per Layout', () => {
  const page = MASTERS.find((m) => m.env.viewport < 768 && m.root.querySelector('.page-toolbar > .page-toolbar__title'));
  assert.ok(page, 'Reichweite: ein Kopf mit Titel am Telefon');
  const css = motion(page.sheet);
  const title = /** @type {any} */ (one(page.root, '.page-toolbar > .page-toolbar__title'));
  const bar = title.parentElement;
  const before = bar.className;
  const at = (/** @type {string} */ classes, /** @type {Env} */ env = PHONE) => {
    bar.className = `page-toolbar ${classes}`;
    return runOf(css, title, { env: within(css, env) });
  };
  try {
    assert.equal(at('page-toolbar--stacked page-toolbar--capped'), null, 'jeder Seitenaufbau blendete seinen Titel ein');
    const folded = at('page-toolbar--stacked page-toolbar--capped was-collapsed is-collapsed is-docked');
    const opened = at('page-toolbar--stacked page-toolbar--capped was-collapsed');
    assert.ok(folded && opened, 'der Titel schlaegt hart um');
    assert.notEqual(folded.name, opened.name, 'ohne Namenswechsel startet die Blende auf dem Rueckweg nicht neu');
    for (const run of [folded, opened]) {
      assert.deepEqual([run.ms, run.curve], [ms('--duration-xs'), token('--ease-out')], run.name);
      assert.deepEqual(moved(run.name), ['opacity'], `${run.name} animiert Layout im klebenden Kopf`);
      assert.equal(frames(run.name).get(0)?.get('opacity'), '0', run.name);
    }
    for (const state of ['page-toolbar--capped is-collapsed', 'page-toolbar--capped was-collapsed', '']) {
      at(state);
      for (const env of [PHONE, DESKTOP]) assert.doesNotMatch(css.value(title, 'transition', { env: within(css, env), state: live() }) ?? '', /\b(?:font-size|font|all)\b/, `${state}: Schriftgroesse im Uebergang`);
    }
  } finally { bar.className = before; }
});

test('der angedockte Titel blendet ein und aus und nimmt seinen Platz diskret', () => {
  const css = motion();
  const { el } = builtFrom('.page-toolbar.page-toolbar--stacked > .page-toolbar__dock-title');
  const at = (/** @type {string} */ prop) => css.value(el, prop, { env: within(css, PHONE), state: live() }) ?? '';
  assert.equal(at('opacity'), '0');
  const parts = splitTop(at('transition'));
  assert.deepEqual(parts, [`opacity ${token('--duration-xs')} ${token('--ease-out')}`, `display ${token('--duration-xs')} allow-discrete`]);
  el.parentElement.classList.add('is-docked');
  assert.deepEqual([at('opacity'), at('display')], ['1', 'block']);
  // Der Startwert gilt dem angedockten Titel, sonst erscheint er hart.
  const starts = css.rules.filter((r) => r.selector === '@starting-style').map((r) => /^\s*([^{]+?)\s*\{([^}]*)\}/.exec(r.body)).filter((m) => m && el.matches(m[1]));
  assert.deepEqual(starts.map((m) => declarations(m?.[2] ?? '').map((d) => `${d.prop}: ${d.value}`)), [['opacity: 0']]);
});

const FAB = '<button type="button" class="page-fab"><svg></svg><span class="page-fab__label">Neu</span></button>';

test('R18: fab-in ist die Ankunft eines FAB, nicht jeder Seite; und seine Reserve in der Kapsel steht immer', async () => { await withShell({}, ({ doc, app }) => {
  const css = motion();
  const html = /** @type {any} */ (doc.documentElement);
  const items = one(app, '.nav-bottom__items');
  const reserve = () => css.value(/** @type {any} */ (items), 'padding-inline-end', { env: PHONE, state: live() });
  const empty = reserve();
  assert.equal(empty, css.resolve('calc(var(--fab-size) + var(--nav-fab-inset))', /** @type {any} */ (items), { env: PHONE, state: live() }), 'ohne FAB fehlt die Reserve - die Tabs springen, wenn er kommt');
  one(app, '#fab-layer').insertAdjacentHTML('beforeend', FAB);
  const fab = /** @type {any} */ (one(app, '#fab-layer .page-fab'));
  const cold = runOf(css, fab, { env: PHONE });
  assert.ok(cold && cold.ms === ms('--duration-xl') && cold.curve === token('--ease-out') && cold.fill === 'backwards', `Kaltstart: ${cold?.name} ${cold?.ms}ms ${cold?.fill}`);
  html.classList.add('fab-steady', 'page-swapping');
  assert.equal(runOf(css, fab, { env: PHONE }), null, 'der FAB poppt bei jedem Tab-Wechsel neu herein');
  assert.equal(reserve(), empty, 'die Reserve haengt am Aufbau');
}); });

test('R18: es dreht das Icon, nie ein Knoten mit Text - auch nicht die Kapsel "+ Neu"; und die ergraut nicht mit dem Speed-Dial', async () => {
  let turned = 0;
  for (const m of MASTERS) {
    const open = m.root.querySelectorAll('[aria-expanded="false"]');
    for (const el of open) /** @type {any} */ (el).setAttribute('aria-expanded', 'true');
    const css = appCss(m.sheet);
    const env = within(css, m.env);
    for (const el of new Set(['transform', 'rotate'].flatMap((prop) => candidates(css, m.root, prop, prop === 'rotate' ? /\d/ : /rotate/)))) {
      const at = (/** @type {string} */ prop) => css.value(/** @type {any} */ (el), prop, { env, state: live() }) ?? 'none';
      if (!/rotate/.test(at('transform')) && at('rotate') === 'none') continue;
      turned += 1;
      assert.equal(el.textContent.trim(), '', `${m.page}/${m.state}: ${nameOf(el)} kippt seine Beschriftung mit`);
    }
    for (const el of open) /** @type {any} */ (el).setAttribute('aria-expanded', 'false');
  }
  assert.ok(turned > 50, `Reichweite: ${turned} gedrehte Zeichen`);
  // Knoepfe, die ein Etikett tragen KOENNEN: keine Regel dreht sie, auch keine, die kein Abzug zeigt.
  const bearers = ['page-fab', 'btn', 'popover-menu__trigger', 'toolbar-new-btn'];
  let rules = 0;
  for (const prop of ['transform', 'rotate']) {
    for (const { el, pseudo, own, selector } of rulesSetting(prop, (d) => /rotate[XYZ]?\(|\d(?:deg|turn|rad)/.test(d.value))) {
      rules += 1;
      if (!pseudo) assert.ok(!bearers.some((c) => el.classList.contains(c)), `${own}: ${selector} dreht einen Knopf`);
    }
  }
  assert.ok(rules > 10, `Reichweite: ${rules} Regeln drehen`);
  await withShell({ width: 1280 }, ({ app }) => {
    const css = appCss('dashboard.css');
    one(app, '#fab-layer').insertAdjacentHTML('beforeend', FAB + FAB.replace('page-fab"', 'page-fab page-fab--docked"'));
    const [floating, docked] = /** @type {any[]} */ (app.querySelectorAll('#fab-layer .page-fab'));
    const at = (/** @type {any} */ el, /** @type {string} */ prop) => css.value(el, prop, { env: DESKTOP, state: live() });
    const [grey, violet] = [at(floating, 'background-color'), at(docked, 'background-color')];
    for (const fab of [floating, docked]) {
      fab.setAttribute('aria-expanded', 'true');
      assert.equal(at(fab.querySelector('svg'), 'transform'), 'rotate(45deg)', 'aus dem Plus wird kein X');
      assert.doesNotMatch(at(fab, 'transform') ?? '', /rotate/);
    }
    assert.notEqual(at(floating, 'background-color'), grey, 'Gegenprobe: der offene Speed-Dial faerbt sich um');
    assert.equal(at(docked, 'background-color'), violet, 'die violette Kapsel ergraut');
  });
});

// ------------------------------------------------------------------
// Zeiger und Druck
// ------------------------------------------------------------------

/** Was man einer Flaeche ansieht. */
const LOOK = ['background-color', 'background', 'color', 'border-color', 'border-top-color', 'box-shadow', 'transform', 'translate', 'scale', 'opacity', 'filter', 'text-decoration'];
const PRESSABLE = ['a.list-row', '.task-card', '.shopping-item:not(.shopping-item--static)', '.today-cockpit-card[data-route]', '.today-cockpit-card--group', '.today-cockpit__more--link',
  '.quick-link-tile', '.widget__link', '.settings-shell__navigation-link', '.settings-overview__row', '.metric-card--tile', '.card--interactive', '.more-item'];
/** Ein gezeichnetes Element, sonst das, was der Selektor meint. @param {string} sel */
function sample(sel) {
  const hit = MASTERS.find((m) => m.root.querySelector(sel));
  return hit ? { el: /** @type {any} */ (one(hit.root, sel)), css: appCss(hit.sheet), drawn: true }
    : { el: builtFrom(sel).el, css: appCss('dashboard.css'), drawn: false };
}

test('R18: geteilte Zeilen und Karten antworten dem Zeiger nur am Zeiger, dem Finger mit Druck', () => {
  let drawn = 0;
  for (const sel of PRESSABLE) {
    const { el, css, drawn: seen } = sample(sel);
    drawn += seen ? 1 : 0;
    const look = (/** @type {Env} */ env, /** @type {string[]} */ ...states) => LOOK.map((prop) => css.value(el, prop, { env: within(css, env), state: live(new Map([[el, new Set(states)]])) }));
    assert.deepEqual(look(PHONE, 'hover'), look(PHONE), `${sel}: auf Touch klebt :hover nach dem Tipp`);
    assert.notDeepEqual(look(DESKTOP, 'hover'), look(DESKTOP), `${sel}: der Zeiger bekommt keine Antwort`);
    assert.notDeepEqual(look(PHONE, 'active', 'hover'), look(PHONE), `${sel}: der Druck bleibt ohne Quittung`);
  }
  assert.ok(drawn >= 9, `Reichweite: nur ${drawn} gezeichnete Bausteine`);
});

test('R18: der Druck einer Zeile - die vorhandene Zustandsflaeche, hinein schnell, heraus langsamer, nie unter dem Wisch und nie fuer ein inneres Ziel', () => {
  const css = appCss();
  const row = (/** @type {string} */ cls = '', /** @type {string} */ outer = '') => {
    const { root } = builtFrom('body');
    root.querySelector('body').insertAdjacentHTML('beforeend', `<div class="${outer}"><a class="list-row ${cls}" href="#"><button class="list-row__edit">x</button><button class="u-row-title">y</button></a></div>`);
    return root.querySelector('a.list-row');
  };
  const at = (/** @type {any} */ el, /** @type {string} */ prop, /** @type {any[]} */ ...active) => css.value(el, prop, { env: PHONE, state: live(new Map(active.map((e) => [e, new Set(['active'])]))) });
  const el = row();
  const pressed = css.resolve('var(--color-surface-hover)', el);
  assert.equal(at(el, 'background-color', el), pressed);
  assert.notEqual(at(el, 'background-color'), pressed);
  assert.equal(at(el, 'transition-duration', el), token('--duration-2xs'), 'hinein');
  const [restProp, restMs] = splitTop(splitTop(at(el, 'transition') ?? '')[0], ' ');
  assert.ok(restProp === 'background-color' && ms('--duration-2xs') < inMs(restMs), `heraus: ${restProp} ${restMs}`);
  assert.deepEqual(['transform', 'scale', 'translate'].map((p) => at(el, p, el)), ['transform', 'scale', 'translate'].map((p) => at(el, p)), 'der Druck bewegt die Zeile');
  // Ein Knopf IN der Zeile drueckt sie nicht mit - ausser ihr Titel.
  assert.notEqual(at(el, 'background-color', el, el.querySelector('.list-row__edit')), pressed, 'inneres Ziel');
  assert.equal(at(el, 'background-color', el, el.querySelector('.u-row-title')), pressed, 'Titel');
  const swiped = row('', 'swipe-row swipe-row--swiping');
  assert.notEqual(at(swiped, 'background-color', swiped), pressed, 'eine gezogene Zeile sieht gedrueckt aus');
  // Zurueckgenommene Zeilen behalten ihre Flaeche (#1230).
  for (const word of ['done', 'checked', 'archived', 'paused', 'inactive', 'completed']) {
    const calm = row(`list-row--${word}`);
    assert.notEqual(at(calm, 'background-color', calm), pressed, `--${word}`);
  }
});

test('DW-P3-10: kein Balken der Uebersicht traegt eine Transition, die nie laeuft', () => {
  // Der Endwert steht im Markup, die Flaeche wird neu gezeichnet: eine Transition kommt nie dran.
  const bars = ['shopping-widget-list__bar', 'budget-widget__share-saved', 'budget-widget__goal-fill', 'rewards-goal__fill', 'health-widget__bar-fill', 'cycle-widget__ring-arc', 'nutrition-widget__fill'];
  // Der Ring des Zyklus zeichnet seinen Bogen per SVG-Attribut und hat keine Regel: kommt eine, zaehlt sie hier mit.
  const css = motion('dashboard.css');
  const seen = new Set();
  for (const built of ['width', 'inline-size', 'background', 'background-color', 'height', 'stroke', 'transition', 'transition-property', 'transition-duration', 'transform'].flatMap((prop) => [...rulesSetting(prop)])) {
    const bar = bars.find((cls) => built.el.classList.contains(cls));
    if (!bar || built.pseudo) continue;
    seen.add(bar);
    for (const env of [PHONE, DESKTOP]) {
      const q = query(built, css, env);
      assert.deepEqual([listed(css.value(built.el, 'transition-property', q)), inMs(css.value(built.el, 'transition-duration', q) ?? '0s')], [[], 0], built.selector);
    }
  }
  assert.deepEqual(bars.filter((bar) => !seen.has(bar)), ['cycle-widget__ring-arc'], 'Reichweite: ein Balken ohne Regel');
});

// ------------------------------------------------------------------
// Glas und Grund
// ------------------------------------------------------------------

/** Was ein Element zur Backdrop Root macht. @param {(prop: string) => string | null} at */
function backdropRoot(at) {
  for (const prop of ['view-transition-name', 'filter', 'mask', '-webkit-mask', 'mask-image', '-webkit-mask-image']) {
    const value = at(prop);
    if (value && value !== 'none') return `${prop}: ${value}`;
  }
  const opacity = Number.parseFloat(at('opacity') ?? '1') / (/%$/.test(at('opacity') ?? '') ? 100 : 1);
  // `opacity: 0` ist ein versteckter Zustand.
  return opacity > 0 && opacity < 1 ? `opacity: ${opacity}` : null;
}

test('Glas sieht die Seite: kein Vorfahre eines Glas-Elements ist dauerhaft eine Backdrop Root', async () => {
  // Gemessen (Re-Critique 28.09.): der Name an `.nav-bottom` nahm der Kapsel den Hintergrund, Schrift lief scharf durch sie.
  /** @type {Set<string>} */
  const glass = new Set();
  const offenders = new Set();
  /** @param {any} root @param {string} sheet @param {Env} base @param {string} where */
  const measure = (root, sheet, base, where) => {
    const css = appCss(sheet);
    const env = within(css, base);
    const state = snapshot();
    const plain = candidates(css, root, 'backdrop-filter', /blur|var/).map((el) => ({ el, from: /** @type {any} */ (el).parentElement, pseudo: undefined }));
    // Ein Pseudo-Element hat seinen Wirt als Vorfahren.
    const behind = css.rules.filter((r) => r.decls.some((/** @type {any} */ d) => d.prop === 'backdrop-filter' && d.value !== 'none'))
      .flatMap((r) => r.selectors).flatMap((s) => { const m = /^(.*)::(before|after)$/.exec(s); return m ? [m] : []; });
    const hosts = behind.flatMap(([, host, pseudo]) => root.querySelectorAll(host.replace(/:(?:hover|active|focus[\w-]*)\b/g, '')).map((/** @type {any} */ el) => ({ el, from: el, pseudo })));
    for (const { el, from, pseudo } of [...plain, ...hosts]) {
      if ((css.value(/** @type {any} */ (el), 'backdrop-filter', { env, state, pseudo }) ?? 'none') === 'none') continue;
      for (const cls of el.classList) glass.add(cls);
      for (let node = from; node && node.tag !== '#root'; node = node.parentElement) {
        const cause = backdropRoot((prop) => css.value(node, prop, { env, state }));
        if (cause) offenders.add(`${where}: ${nameOf(node)} { ${cause} } nimmt ${nameOf(el)}${pseudo ? `::${pseudo}` : ''} den Hintergrund`);
      }
    }
  };
  for (const m of MASTERS) measure(m.root, m.sheet, m.env, `${m.page}/${m.state}`);
  for (const width of [390, 1280]) {
    await withShell({ width }, ({ doc, app }) => {
      one(app, '#fab-layer').insertAdjacentHTML('beforeend', `<div class="page-fab-group">${FAB}<div class="fab-actions"><button class="fab-action"><span class="fab-action__label">x</span><span class="fab-action__btn"></span></button></div><div class="fab-backdrop fab-backdrop--visible"></div></div>`);
      // Die Symbolauswahl des Kalenders ist kein <dialog>: ihr Overlay traegt das Glas selbst.
      doc.body.insertAdjacentHTML('beforeend', '<div class="onboarding-overlay"></div><div class="modal-overlay event-icon-dialog"></div>');
      one(app, '.app-content').insertAdjacentHTML('beforeend', '<div class="toast-container"><div class="toast">x</div></div>');
      one(app, '.bulk-pill-layer').insertAdjacentHTML('beforeend', '<div class="list-bulkbar">x</div>');
      measure(doc.documentElement, 'dashboard.css', width < 1024 ? PHONE : DESKTOP, `Shell ${width}`);
      doc.body.insertAdjacentHTML('beforeend', '<dialog class="modal-overlay" open><div class="modal-panel"><div class="document-viewer"><div class="document-viewer__pdf-pages"><div class="document-viewer__pdf-indicator"></div></div></div></div></dialog><div class="auth-page"></div>');
      for (const sheet of ['documents.css', 'auth.css']) measure(doc.documentElement, sheet, width < 1024 ? PHONE : DESKTOP, `${sheet} ${width}`);
    });
  }
  assert.deepEqual([...offenders], []);
  // Jede Flaeche, der ein Blatt Glas gibt, ist gezeichnet und gemessen.
  const meant = [...rulesSetting('backdrop-filter', (d) => d.value !== 'none')].map((b) => ({ selector: b.selector, classes: /** @type {string[]} */ ([...b.el.classList]) }));
  assert.ok(meant.length >= 15, `Reichweite: ${meant.length} Glas-Selektoren`);
  // Ohne Vorfahren, der stoeren koennte: `::backdrop` liegt in der obersten Ebene.
  const NOWHERE = ['dialog.dialog-surface::backdrop'];
  assert.deepEqual([...new Set(meant.filter((m) => !NOWHERE.includes(m.selector) && !m.classes.some((c) => glass.has(c))).map((m) => m.selector))], [], 'Glas, das hier niemand zeichnet: ergaenzen');
});

test('#1801: der Grund des Dialogs liegt unter der Tafel, folgt dem Zug und blendet von dort aus; der Dialog selbst blendet nie', () => {
  let seen = 0;
  let covering = 0;
  // Der Dialog kommt aus EINEM Baustein: je Seite und Bauart (angedockt oder darueber) genuegt einer.
  const done = new Set();
  for (const m of MASTERS) {
    const scrim = /** @type {any} */ (m.root.querySelector('dialog.modal-overlay > .modal-overlay__scrim'));
    if (!scrim) continue;
    const kind = `${m.page} ${scrim.parentElement.className} ${m.env.viewport}`;
    if (done.has(kind)) continue;
    done.add(kind);
    seen += 1;
    const css = motion(m.sheet);
    const env = within(css, m.env);
    const dialog = scrim.parentElement;
    const at = (/** @type {any} */ el, /** @type {string} */ prop, /** @type {string} */ pseudo = '') => css.value(el, prop, { env, state: live(), ...(pseudo && { pseudo }) }) ?? '';
    const where = `${m.page}/${m.state}`;
    assert.deepEqual([dialog.children[0] === scrim, dialog.children[1]?.classList.contains('modal-panel')], [true, true], `${where}: der Grund steht nicht als eigener Knoten vor der Tafel`);
    assert.equal(at(scrim, 'pointer-events'), 'none', `${where}: ein Tipp daneben trifft den Dialog nicht`);
    assert.equal(at(dialog, 'background-color', 'backdrop'), 'transparent', `${where}: die Abdunklung liegt doppelt`);
    if (!dialog.classList.contains('modal-overlay--docked')) {
      covering += 1;
      assert.match(at(scrim, 'backdrop-filter'), /blur\(/, `${where}: der Grund traegt den Blur nicht`);
      assert.equal(px(at(scrim, 'opacity')), 1, `${where}: in Ruhe voll`);
    }
    scrim.setAttribute('style', '--sheet-pull: 0.25');
    assert.equal(px(at(scrim, 'opacity')), 0.75, `${where}: die Deckkraft folgt dem Zug nicht`);
    scrim.removeAttribute('style');
    const enter = runOf(css, scrim, { env });
    assert.ok(enter && enter.fill === 'none' && moved(enter.name).join() === 'opacity', `${where}: eine gehaltene Einblendung schluege die Deckkraft aus dem Zug (${enter?.name} ${enter?.fill})`);
    assert.equal(runOf(css, dialog, { env }), null, `${where}: der Dialog blendet und wird Backdrop Root`);
    dialog.classList.add('modal-overlay--closing');
    const exit = runOf(css, scrim, { env });
    assert.ok(exit && !frames(exit.name).has(0) && frames(exit.name).get(100)?.get('opacity') === '0', `${where}: der Grund springt beim Loslassen auf voll`);
    assert.equal(runOf(css, dialog, { env }), null, `${where}: der schliessende Dialog blendet`);
    dialog.classList.remove('modal-overlay--closing');
  }
  assert.ok(seen >= 20 && covering >= 5, `Reichweite: ${seen} Dialoge, ${covering} ueber der Seite`);
});
