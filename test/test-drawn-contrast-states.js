/**
 * Modul: Kontrast in Zustaenden und an nicht gezeichneten Regeln (Rechner: drawn-contrast.js)
 * Zweck: jede Farbregel unter Zeiger, Druck und Fokus, jede Regel, die kein Abzug zeichnet, und jeder
 *        zurueckgenommene Zustand. Eigene Datei neben test-drawn-contrast.js, damit beide parallel laufen.
 * Ausfuehren: npm run test:drawn-contrast
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { OPEN, assertOnly, recededStates, weakGestures, weakUndrawn } from './drawn-contrast.js';

for (const theme of /** @type {const} */ (['light', 'dark'])) {
  test(`unter Zeiger, Druck und Fokus haelt jeder Text sein Paar (${theme === 'light' ? 'hell' : 'dunkel'})`, () => {
    const { met, weak } = weakGestures(theme);
    assert.ok(met >= 150, `Reichweite: ${met} Regeln`);
    assertOnly(weak, OPEN[theme].gesture);
  });
}

for (const theme of /** @type {const} */ (['light', 'dark'])) {
  test(`was kein Abzug zeichnet, haelt sein Paar an einem gebauten Element (${theme === 'light' ? 'hell' : 'dunkel'})`, () => {
    const { measured, weak, unbuilt } = weakUndrawn(theme);
    assert.ok(measured >= 120, `Reichweite: ${measured} Regeln`);
    assert.deepEqual([...unbuilt], [], 'nicht baubar');
    assertOnly(weak, OPEN[theme].undrawn);
  });
}

for (const theme of /** @type {const} */ (['light', 'dark'])) {
  test(`ein zurueckgenommener Zustand dimmt nicht ueber opacity und bleibt lesbar (${theme === 'light' ? 'hell' : 'dunkel'})`, () => {
    const { seen, inks, dimmed, weak } = recededStates(theme);
    assert.ok(seen >= 40 && inks >= 10, `Reichweite: ${seen} Selektoren, ${inks} Schriften`);
    assert.deepEqual([...dimmed], []);
    assert.deepEqual([...weak], []);
  });
}
