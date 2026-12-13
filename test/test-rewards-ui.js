/**
 * Modul: Belohnungen - Oberflaeche (Re-Kritik 2026-10-17, R19)
 * Zweck: Der erste Reiter der Belohnungen heisst "Punkte" - in keiner Sprache
 *        wie die Uebersicht der Kapsel. Gemessen an den Locales; dass der
 *        Reiter `rewards.tabPoints` liest, misst test-rewards-page.js an der
 *        gezeichneten Leiste. Das Innenpolster des Anfrage-Panels (Re-Kritik
 *        2026-09-28, P1) und die Mobil-Karte (R16) rechnet seit Praemien PR 3
 *        ebenfalls test-rewards-page.js ueber die Kaskade am gezeichneten
 *        Element aus.
 *
 * Ausfuehren: npm run test:rewards-ui
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// Re-Kritik 2026-10-17 (R19): unter 768px sind die Reiter der Titel der Seite
// (`.page-toolbar--tabs-title`, das h1 tritt zurueck). Der erste Reiter hiess
// "Uebersicht" wie der Kapsel-Tab der Startseite - zweimal "Uebersicht" im Bild
// und nirgends "Belohnungen". Er heisst "Punkte": das Wort des Moduls steht im
// Bild, und kein Reiter heisst wie ein Ziel der Kapsel.
test('Re-Kritik: der erste Belohnungen-Reiter heisst "Punkte", in keiner Sprache wie die Uebersicht der Kapsel', () => {
  const localeDir = new URL('../public/locales/', import.meta.url);
  for (const file of readdirSync(localeDir).filter((f) => f.endsWith('.json'))) {
    const loc = JSON.parse(readFileSync(new URL(file, localeDir), 'utf8'));
    assert.ok(loc.rewards.tabPoints, `${file}: rewards.tabPoints fehlt`);
    assert.notEqual(loc.rewards.tabPoints, loc.nav.dashboard, `${file}: Reiter und Kapsel-Tab heissen gleich`);
    for (const key of ['tabCatalog', 'tabLedger']) {
      assert.notEqual(loc.rewards[key], loc.nav.dashboard, `${file}: rewards.${key} heisst wie die Uebersicht`);
    }
  }
  const de = JSON.parse(readFileSync(new URL('de.json', localeDir), 'utf8'));
  assert.equal(de.rewards.tabPoints, 'Punkte');
});
