/**
 * Modul: Einzelne Bausteine an den gezeichneten Seiten - Heute-Liste und Speed-Dial der Uebersicht, Zeitraster
 *        des Kalenders, Verlaufsmasken in RTL, Zeilenaktionen am Finger
 * Ausfuehren: npm run test:control-cascade
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DESKTOP, PHONE, at } from './css-cascade.js';
import { nameOf, snapshot } from './drawn-app.js';
import { MASTERS, WIDE, drawing, first, len, token, val } from './drawn-masters.js';

/** @typedef {import('./fake-dom.js').FakeElement} El */
const none = (/** @type {string | null} */ v) => v == null || /^(?:none|transparent|0|0px)$/.test(v);

test('"Heute wichtig" ist eine Gruppe: eine Flaeche, eine Rundung, Zeilen mit Haarlinie statt Karten', () => {
  const { css, el: grid } = first('dashboard', '.today-cockpit__grid');
  const cards = /** @type {El[]} */ ([.../** @type {any} */ (grid).querySelectorAll('.today-cockpit-card')]);
  assert.ok(cards.length >= 2, `Reichweite: ${cards.length} Zeilen`);
  for (const env of [PHONE, WIDE]) {
    const group = (/** @type {string} */ prop) => val(css, grid, prop, env);
    assert.match(group('grid-template-columns') ?? '', /^(?:1fr|minmax\(0, ?1fr\))$/, 'eine Spalte');
    assert.equal(group('background-color'), token('--color-surface'));
    assert.ok(len(group('border-radius')) > 0, 'die Gruppe rundet');
    assert.equal(group('overflow'), 'hidden');
    for (const card of cards) {
      const row = (/** @type {string} */ prop) => val(css, card, prop, env);
      assert.ok(none(row('background-color')), `${nameOf(card)} traegt eine eigene Flaeche`);
      assert.ok(none(row('border-radius')), `${nameOf(card)} rundet`);
      assert.ok(none(row('border-bottom-width')) || row('border-bottom-style') === 'none', `${nameOf(card)} ist gerahmt`);
      assert.ok(len(row('min-height')) >= len(css.resolve('var(--target-base)', /** @type {any} */ (card), { env })), 'Zeilenhoehe');
    }
    const divided = cards.filter((card) => /** @type {any} */ (card.previousElementSibling)?.classes.has('today-cockpit-card'));
    for (const card of divided) {
      // Uebereinander liegt sie oben, nebeneinander ("Als Naechstes") an der fuehrenden Seite.
      const line = ['border-top', 'border-left'].filter((side) => len(val(css, card, `${side}-width`, env) ?? '0') === 1 && val(css, card, `${side}-style`, env) === 'solid');
      assert.equal(line.length, 1, `Haarlinie zwischen zwei Zeilen: ${nameOf(card)}`);
    }
    assert.ok(divided.length >= 1, 'Reichweite: zwei Zeilen hintereinander');
  }
});

test('das Siegel ist die volle Modulfarbe mit der Tinte fuer vivide Flaechen', () => {
  let seals = 0;
  for (const { m, css, els } of drawing('.module-seal')) {
    const state = snapshot();
    for (const el of els) {
      seals += 1;
      const read = (/** @type {string} */ prop) => val(css, el, prop, DESKTOP, { state });
      const tone = css.resolve('var(--seal-accent)', /** @type {any} */ (el), { env: DESKTOP, state });
      assert.match(tone, /^#[0-9a-f]{6}$/i, `${m.page} ${nameOf(el)}: der Ton ist gesetzt`);
      assert.equal(read('background-color'), tone, `${m.page} ${nameOf(el)}: Vollton statt Toenung`);
      assert.equal(read('color'), css.resolve('var(--color-ink-on-vivid)', /** @type {any} */ (el), { env: DESKTOP, state }), `${m.page} ${nameOf(el)}`);
    }
  }
  assert.ok(seals >= 20, `Reichweite: ${seals} Siegel`);
});

test('der Speed-Dial der Uebersicht ist der FAB der App, und die Reserve darunter stapelt sich nicht', () => {
  // Am Desktop ist er ein Knopf im Seitenkopf; schweben tut er nur am Telefon.
  const size = (/** @type {string} */ page) => { const { css, el } = first(page, '.page-fab'); return ['width', 'height'].map((side) => len(val(css, el, side, PHONE))); };
  const reserve = size('tasks');
  assert.deepEqual(size('dashboard'), reserve);
  const { css, el } = first('dashboard', '.dashboard');
  for (const env of [PHONE, WIDE]) assert.ok(len(val(css, el, 'padding-bottom', env)) < reserve[1], 'ein Seitenrand, keine zweite Reserve (die kommt aus --fab-safe-zone)');
});

test('das Zeitraster: Kuerzel und Ziffer stehen nebeneinander, die Ziffer im kompakten Ziel', () => {
  for (const env of [PHONE, WIDE]) {
    // Der Schichtplan hat keine Tagesspalten mehr; die Spaltenkoepfe seines Zeitrasters sind Personen (Scheibe und Name).
    // Der Tageskopf seiner Woche ist eine Spalte einer Tabelle und stapelt Name ueber Zahl.
    for (const [name, selector] of [['calendar', '.week-view__day-header'], ['schedule', '.sv-timeline .sv-col__head']]) {
      const head = first(name, selector);
      assert.deepEqual(['display', 'align-items', 'justify-content'].map((prop) => val(head.css, head.el, prop, env)), ['flex', 'center', 'center'], name);
      assert.notEqual(val(head.css, head.el, 'flex-direction', env), 'column', name);
    }
    const num = first('calendar', '.week-view__day-num');
    for (const side of ['width', 'height']) assert.equal(len(val(num.css, num.el, side, env)), len(num.css.resolve('var(--target-sm)', /** @type {any} */ (num.el), { env })), `calendar ${side}`);
  }
});

test('eine waagerechte Verlaufsmaske spiegelt sich in RTL', () => {
  /** @type {Set<string>} */
  const wrong = new Set();
  /** @type {Set<string>} */
  const seen = new Set();
  for (const m of MASTERS) {
    const css = drawing('html', (x) => x === m)[0].css;
    const html = /** @type {El} */ (/** @type {any} */ (m.root).querySelector('html'));
    const holders = new Set(css.rules.filter((r) => r.decls.some((/** @type {any} */ d) => d.prop === 'mask-image'))
      .flatMap((r) => r.selectors).flatMap((s) => (s.split(/[\s>+~]+/).at(-1) ?? '').match(/\.[\w-]+/g) ?? []).filter((c) => !c.startsWith('.has-fade')));
    if (!holders.size) continue;
    for (const el of /** @type {El[]} */ ([.../** @type {any} */ (m.root).querySelectorAll([...holders].join(','))])) {
      const key = `${m.page} ${el.className.replace(/\bhas-fade-\w+\s?/g, '')}`;
      if (seen.has(key)) continue;
      const was = el.className;
      const dir = html.getAttribute('dir');
      for (const fades of [[], ['has-fade-start'], ['has-fade-end'], ['has-fade-start', 'has-fade-end']]) for (const env of [PHONE, WIDE]) {
        el.className = [was.replace(/\bhas-fade-\w+\s?/g, '').trim(), ...fades].join(' ');
        const [ltr, rtl] = ['ltr', 'rtl'].map((d) => { html.setAttribute('dir', d); return val(css, el, 'mask-image', env) ?? 'none'; });
        if (!/to (?:right|left)/.test(ltr)) continue;
        seen.add(key);
        if (rtl !== ltr.replace(/to right/g, 'to L').replace(/to left/g, 'to right').replace(/to L/g, 'to left')) wrong.add(`${key} ${fades.join('+')}: ${rtl.slice(0, 60)}`);
      }
      el.className = was;
      if (dir == null) html.removeAttribute('dir'); else html.setAttribute('dir', dir);
    }
  }
  assert.ok(seen.size >= 8, `Reichweite: ${[...seen]}`);
  assert.deepEqual([...wrong].sort(), []);
});

/** Am Finger ersetzt, nicht versteckt: der Griff steht im Sortiermodus, das Menue der Kachel weicht dem direkten Optionen-Knopf und den Pfeilen (customize.css, U10). */
const SWAPPED = ['list-row__drag', 'widget-edit-controls__options'];

test('Zeilenaktionen, die sich am Finger zurueckziehen, bleiben fuer Fokus und Screenreader da', () => {
  /** @type {Set<string>} */
  const wrong = new Set();
  let asked = 0;
  for (const { m, css, els } of drawing('[class*="row-actions"] button, [class*="__actions"] button, [class*="__actions"] a')) {
    const state = snapshot();
    /** @type {Map<string, Map<El, boolean>>} */
    const known = new Map();
    /** @type {(el: El, env: typeof PHONE) => boolean} */
    const shown = (el, env) => {
      if (el.tag === 'body') return true;
      const place = `${env.viewport} ${env.media.hover}`;
      const memo = known.get(place) ?? new Map();
      known.set(place, memo);
      let answer = memo.get(el);
      if (answer === undefined) {
        answer = shown(/** @type {El} */ (el.parentElement), env) && val(css, el, 'display', env, { state }) !== 'none' && val(css, el, 'visibility', env, { state }) !== 'hidden';
        memo.set(el, answer);
      }
      return answer;
    };
    for (const el of els) if (!SWAPPED.some((c) => el.classes.has(c))) for (const width of [390, 1180]) {
      const mouse = at(DESKTOP, { width });
      if (!shown(el, mouse)) continue;
      asked += 1;
      if (!shown(el, at(DESKTOP, { width, pointer: 'coarse', hover: 'none' }))) wrong.add(`${m.page} ${nameOf(el)} bei ${width}px`);
    }
  }
  assert.ok(asked >= 100, `Reichweite: ${asked}`);
  assert.deepEqual([...wrong].sort(), []);
});
