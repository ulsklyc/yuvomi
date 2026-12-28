/**
 * Modul: Selbstprobe der kleinen Kaskade (test/css-cascade.js)
 * Zweck: Fast jede CSS-Aussage der Node-Suiten ruht auf dem, was `stylesheet().value()`
 *        ausrechnet. Hier steht, dass sie die Schichten ordnet wie der Browser: erst die
 *        Schicht (Reihenfolge aus tokens.css), dann Spezifitaet, dann Reihenfolge.
 * Ausfuehren: npm run test:css-cascade
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { DESKTOP, elementOf, px, stylesheet } from './css-cascade.js';

const el = () => elementOf('<div id="i" class="t u"></div>', '.t');
/** @param {string} css @param {string} [prop] */
const value = (css, prop = 'width') => stylesheet('probe.css', css).value(el(), prop);

test('Schicht vor Spezifitaet: die spaetere Schicht aus tokens.css gewinnt gegen den staerkeren Selektor', () => {
  assert.equal(value('@layer components { #i.t.u { width: 1px } } @layer pages { .t { width: 2px } }'), '2px');
  // Die Reihenfolge steht in tokens.css, nicht im Blatt: dieselben Bloecke, umgekehrt geschrieben.
  assert.equal(value('@layer pages { .t { width: 2px } } @layer components { #i.t.u { width: 1px } }'), '2px');
  assert.equal(value('@layer utilities { .t { width: 3px } } @layer components { #i.t { width: 1px } } @layer pages { .t.u { width: 2px } }'), '3px');
});

test('in EINER Schicht zaehlen Spezifitaet und Reihenfolge wie ohne Schichten', () => {
  assert.equal(value('@layer pages { .t.u { width: 1px } .t { width: 2px } }'), '1px');
  assert.equal(value('@layer pages { .t { width: 1px } } @layer pages { .t { width: 2px } }'), '2px');
});

test('ohne Schicht schlaegt jede Schicht, der Inline-Stil schlaegt beide', () => {
  const css = '.t { width: 1px } @layer extensions { #i.t.u { width: 2px } }';
  assert.equal(value(css), '1px');
  const inline = elementOf('<div class="t" style="width: 9px"></div>', '.t');
  assert.equal(stylesheet('probe.css', css).value(inline, 'width'), '9px');
});

test('!important dreht die Schichten um: die frueheste gewinnt, ohne Schicht verliert', () => {
  assert.equal(value('@layer components { .t { width: 1px !important } } @layer pages { #i.t { width: 2px !important } }'), '1px');
  assert.equal(value('@layer components { .t { width: 1px !important } } #i.t { width: 2px !important }'), '1px');
  assert.equal(value('@layer components { .t { width: 1px !important } } @layer pages { #i.t { width: 2px } }'), '1px');
  const inline = elementOf('<div class="t" style="width: 9px !important"></div>', '.t');
  assert.equal(stylesheet('probe.css', '@layer components { .t { width: 1px !important } }').value(inline, 'width'), '9px');
});

test('eine Schicht, die tokens.css nicht nennt, kommt danach; eine Unterschicht verliert gegen ihre Schicht', () => {
  assert.equal(value('@layer spaeter { .t { width: 1px } } @layer extensions { #i.t { width: 2px } }'), '1px');
  assert.equal(value('@layer pages { .t { width: 1px } @layer innen { #i.t { width: 2px } } }'), '1px');
  assert.equal(value('@layer pages { @layer innen { .t { width: 2px } } } @layer components { #i.t { width: 1px } }'), '2px');
});

test('revert-layer gibt den Wert der Schicht darunter zurueck, auch aus einer Kurzform', () => {
  const css = `@layer components { .t { width: 1px; background: red; margin-top: 3px } }
    @layer pages { .t { width: 2px; background: blue; margin-top: 4px } .t.u { width: revert-layer; background: revert-layer; margin-top: revert-layer } }`;
  assert.equal(value(css), '1px');
  assert.equal(value(css, 'background-color'), 'red');
  assert.equal(value(css, 'margin-top'), '3px');
  assert.equal(value('@layer pages { .t { width: revert-layer } }'), null, 'darunter steht nichts');
});

test('Custom Properties folgen denselben Schichten', () => {
  assert.equal(value('@layer components { #i.t { --w: 1px } } @layer pages { .t { --w: 2px; width: var(--w) } }'), '2px');
});

test('eine Custom Property mit offenem var() ist ungueltig: dann gilt der Rueckfall des Lesers', () => {
  const css = '.t { --a: var(--nirgends) 2px; width: var(--a, 1px) }';
  assert.equal(value(css), '1px');
  assert.equal(value('.t { --leer: ; --a: var(--leer) 2px; width: var(--a, 1px) }')?.trim(), '2px', 'leer ist gueltig, das ist nicht dasselbe wie nicht gesetzt');
});

test('eine supports-Funktion beantwortet jede Bedingung einzeln, not/and/or rechnen damit', () => {
  const css = stylesheet('probe.css', `@layer pages { .t { width: 1px }
    @supports (height: 1dvh) { .t { width: 2px } }
    @supports not (translate: 0) { .t { height: 3px } }
    @supports (height: 1dvh) and (translate: 0) { .t { color: red } }
    @supports (height: 1dvh) or (translate: 0) { .t { color: blue } } }`);
  const ask = (/** @type {string[]} */ ...known) => {
    const env = { ...DESKTOP, supports: (/** @type {string} */ c) => known.some((k) => c.includes(k)) };
    return ['width', 'height', 'color'].map((prop) => css.value(el(), prop, { env }));
  };
  assert.deepEqual(ask(), ['1px', '3px', null]);
  assert.deepEqual(ask('dvh'), ['2px', '3px', 'blue']);
  assert.deepEqual(ask('dvh', 'translate'), ['2px', null, 'blue']);
});

test('print: im Druck gilt @media print und @media screen nicht, am Schirm umgekehrt', () => {
  const css = stylesheet('probe.css', '@media print { .t { width: 1px } } @media screen { .t { height: 2px } } @media all { .t { color: red } }');
  const ask = (/** @type {object} */ more) => ['width', 'height', 'color'].map((prop) => css.value(el(), prop, { env: { ...DESKTOP, ...more } }));
  assert.deepEqual(ask({}), [null, '2px', 'red']);
  assert.deepEqual(ask({ print: true }), ['1px', null, 'red']);
});

test('px() rechnet round(down), cqi und vw, und wirft ohne ihre Basis', () => {
  assert.equal(px('round(down, (100cqi - 64px) / 112px, 1)', { cqi: 804 }), 6);
  assert.equal(px('round(down, 100px, 30px)'), 90);
  assert.equal(px('calc(100vw - 2 * 16px)', { vw: 390 }), 358);
  assert.throws(() => px('round(down, 5)'), /genau zwei/);
  assert.throws(() => px('100cqi'), /cqi ohne Basis/);
  assert.throws(() => px('10vw', { cqi: 100 }), /vw ohne Basis/);
});

test('Custom Properties am Pseudo-Element: seine eigene geht vor, auch in einem `var()` darin; Geerbtes rechnet am Wirt', () => {
  const css = stylesheet('probe.css', '.t { --b: 1px; --erbt: var(--b) } .t::before { --b: 2px; --a: var(--b); width: var(--b); height: var(--a); margin: var(--erbt) } .t { height: var(--b) }');
  const ask = (/** @type {string} */ prop, /** @type {string | undefined} */ pseudo = 'before') => css.value(el(), prop, { pseudo });
  assert.deepEqual([ask('width'), ask('height'), ask('margin'), ask('--a')], ['2px', '2px', '1px', '2px']);
  assert.equal(css.value(el(), 'height'), '1px', 'der Wirt sieht die des Pseudo-Elements nicht');
});
