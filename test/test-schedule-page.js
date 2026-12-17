/**
 * Modul: Der Schichtplan als Programm (Phase 4, Schichtplan PR 3).
 * Zweck: Die echte `render()` aus public/pages/schedule/index.ts zeichnet in den
 *        Baum aus test/fake-dom.js (test/schedule-harness.js). Gemessen wird,
 *        was die Seite tut, nicht wie ihr Quelltext aussieht.
 * Ausfuehren: npm run test:schedule-page
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withSchedule, shiftTypeRow, deferred, settle } from './schedule-harness.js';

/**
 * Das erste Element unter `root`, das `selector` trifft - Pflicht.
 * @param {any} root
 * @param {string} selector
 * @returns {any}
 */
const at = (root, selector) => {
  const el = root.querySelector(selector);
  assert.ok(Boolean(el), `${selector} steht`);
  return el;
};

// Der FAB haengt vor dem Laden des Reiters an der Seite (createPageFab baut
// sein Plus als Platzhalter). Haelt die Uebersicht ihre Ladung fest, darf er
// in der Zwischenzeit kein leerer Knopf sein - Schichtplan PR 2c, Befund der
// Koordination an #3374.
test('der FAB traegt sein Plus schon, waehrend der Reiter noch laedt', async () => {
  const holidays = deferred();
  await withSchedule({
    types: [shiftTypeRow()],
    path: '/schedule/overview',
    answers: { '/calendar/holidays': () => holidays.promise },
    waitForRender: false,
  }, async (page) => {
    try {
      await settle(20);
      assert.ok(page.asked.some((p) => p.startsWith('/calendar/holidays')), 'die Uebersicht laedt gerade');
      const fab = at(page.container, '#schedule-fab');
      assert.equal(Boolean(fab.querySelector('i[data-lucide]')), false, `kein unverwandelter Platzhalter im FAB: ${fab.outerHTML}`);
      assert.ok(Boolean(fab.querySelector('svg.lucide-plus')), 'das Plus steht im FAB');
    } finally {
      // Die Ladung freigeben, auch wenn ein Assert fiel: sonst haengt render().
      holidays.resolve({ data: [] });
      await page.rendered;
    }
    await settle(20);
    assert.ok(Boolean(at(page.container, '#schedule-fab').querySelector('svg.lucide-plus')), 'und nach dem Laden ebenso');
  });
});
