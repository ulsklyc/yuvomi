/**
 * Modul: die vier Luecken der Kontrastmessung (Rechner: drawn-contrast.js)
 * Zweck: jede Luecke gilt als geschlossen, wenn ein absichtlich schlechtes Paar die Suite rot faerbt (#4168).
 *        Gemessen wird an einer frisch gelesenen Kaskade, die nur dieser Fall aendert.
 * Ausfuehren: npm run test:drawn-contrast
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { appCss, freshCss } from './drawn-app.js';
import { OPEN, assertOnly, weakGestures, weakTexts, weakUndrawn } from './drawn-contrast.js';

/** Ein absichtlich unlesbares Paar: gelb auf weiss. */
const WEAK = '#ffff00';

/**
 * Die Deklaration `prop` der Regel, die `selector` genau so fuehrt, auf `value` gesetzt.
 * @param {ReturnType<typeof freshCss>} css @param {string} selector @param {string} prop @param {string} value
 */
function plant(css, selector, prop, value) {
  const rule = css.rules.find((r) => r.selectors.includes(selector) && r.decls.some((/** @type {any} */ d) => d.prop === prop));
  assert.ok(rule, `keine Regel ${selector} mit ${prop}`);
  const decl = rule.decls.find((/** @type {any} */ d) => d.prop === prop);
  assert.ok(decl, `keine Deklaration ${prop} in ${selector}`);
  const before = decl.value;
  decl.value = value;
  return () => { decl.value = before; };
}

test('ein Blatt, das erst zur Laufzeit geladen wird, wird gemessen: ein schlechtes Paar faerbt die Suite rot', () => {
  const css = freshCss('reminders.css');
  const restore = [plant(css, '.reminder-bell-badge', 'color', WEAK), plant(css, '.reminder-bell-badge', 'background-color', '#ffffff')];
  try {
    const { weak } = weakUndrawn('light', (sheet) => (sheet === 'reminders.css' ? css : appCss(sheet)));
    assert.equal(weak.get('.reminder-bell-badge'), 'reminders.css: 1.07');
    assert.throws(() => assertOnly(weak, OPEN.light.undrawn));
  } finally {
    restore.forEach((back) => back());
  }
});

test('zwei Orte, die sich nur in einem Attribut unterscheiden, zaehlen beide: das schlechte Paar faerbt die Suite rot', () => {
  const css = freshCss('health.css');
  const restore = plant(css, '.cycle-ring[data-phase="fertile"] .cycle-ring__phase', 'color', WEAK);
  try {
    const { weak } = weakTexts('light', (sheet) => (sheet === 'health.css' ? css : appCss(sheet)));
    assert.equal(weak.get('.cycle-ring__phase'), 'health: 1.03');
    assert.throws(() => assertOnly(weak, OPEN.light.rest));
  } finally {
    restore();
  }
});

test('eine offene Stelle haelt ihr gemessenes Verhaeltnis: faellt es, wird die Suite rot', () => {
  const css = freshCss('tasks.css');
  const restore = plant(css, '.doc-attach-picker__item-meta', 'color', '#8a8a8a');
  try {
    const { weak } = weakTexts('light', (sheet) => (sheet === 'tasks.css' ? css : appCss(sheet)));
    assert.equal(weak.get('.doc-attach-picker__item-meta'), 'components-tasks: 2.63');
    assert.throws(() => assertOnly(weak, OPEN.light.rest));
  } finally {
    restore();
  }
});

test('eine Zeigerregel ohne Klasse wird gemessen: ein schlechtes Paar faerbt die Suite rot', () => {
  const css = freshCss('health.css');
  const restore = plant(css, '.health-medlog summary:hover', 'color', WEAK);
  try {
    const { weak } = weakGestures('light', (sheet) => (sheet === 'health.css' ? css : appCss(sheet)));
    assert.equal(weak.get('.health-medlog summary:hover -> .health-medlog span'), 'health: 1.07');
    assert.throws(() => assertOnly(weak, OPEN.light.gesture));
  } finally {
    restore();
  }
});
