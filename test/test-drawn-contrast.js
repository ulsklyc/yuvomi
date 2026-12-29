/**
 * Modul: Kontrast an den gezeichneten Seiten
 * Zweck: jeder Text der aufgezeichneten Seiten haelt WCAG AA auf dem Grund, auf dem er wirklich steht, hell und dunkel,
 *        in Ruhe und unter Zeiger, Druck und Fokus. Loest die Paar-Regeln am Quelltext ab (bis 2026-12-29 in
 *        test-frontend-audit.js): die sahen nur Regeln, die Farbe UND Untergrund selbst setzen.
 *        Regeln, die kein Abzug zeichnet, misst ein aus ihrem Selektor gebautes Element.
 * GRENZE: die Kette der Vorfahren, kein Layout - ein absolut gesetzter Text ueber einem Bild misst sich gegen seinen Kasten.
 * Ausfuehren: npm run test:drawn-contrast
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { OPEN, assertOnly, weakTexts } from './drawn-contrast.js';

for (const theme of /** @type {const} */ (['light', 'dark'])) {
  test(`${theme === 'light' ? 'hell' : 'dunkel'}: jeder gezeichnete Text haelt 4,5:1 auf seinem Grund, grosse Schrift 3:1`, () => {
    const { texts, weak } = weakTexts(theme);
    assert.ok(texts >= 4000, `Reichweite: ${texts} Texte`);
    assertOnly(weak, OPEN[theme].rest);
  });
}
