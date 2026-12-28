/**
 * Test: Fehlersatz der beiden Wetter-Blaetter (#1723, Punkt 5)
 * Zweck: Fehlten die Koordinaten oder waren sie ungueltig, stand im
 *        Fehlerfeld `Breitengrad / Laengengrad` - die zwei Feldbeschriftungen
 *        mit einem Schraegstrich dazwischen, kein Satz. Ein `role="alert"`
 *        las damit zwei Substantive vor und sagte nicht, was zu tun ist.
 *
 *        Hier stehen der Satz in jeder Sprache und die reinen Regeln (Zeile eines
 *        Treffers, Satz zur Standortabfrage). Beide Blaetter selbst faehrt
 *        test:settings-modules-browser.
 * Ausfuehren: npm run test:weather-settings-ui
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

test('der Fehlersatz ist in jeder Sprache ein Satz und nicht aus den Feldnamen gebaut', () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 20, 'zu wenige Locale-Dateien gelesen');
  for (const file of files) {
    const { settings } = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    const sentence = settings.weatherCoordsInvalid;
    assert.equal(typeof sentence, 'string', `${file}: settings.weatherCoordsInvalid fehlt`);
    // Satzschluss je Schrift: Punkt, CJK-Punkt, Danda.
    assert.match(sentence, /[.。।]$/u, `${file}: kein Satzschluss (${sentence})`);
    assert.doesNotMatch(sentence, /\s\/\s/, `${file}: zwei Begriffe mit Schraegstrich sind kein Satz`);
    for (const label of [settings.weatherLatLabel, settings.weatherLonLabel]) {
      assert.notEqual(sentence, label, `${file}: der Fehlersatz ist eine Feldbeschriftung`);
    }
  }
  const de = JSON.parse(readFileSync(new URL('de.json', dir), 'utf8'));
  const en = JSON.parse(readFileSync(new URL('en.json', dir), 'utf8'));
  assert.equal(de.settings.weatherCoordsInvalid, 'Bitte gültige Koordinaten eingeben.');
  assert.equal(en.settings.weatherCoordsInvalid, 'Enter valid coordinates.');
});

// --------------------------------------------------------
// Ortssuche (R20, Ulas 2026-10-17): der Ort wird gesucht, Breite und Laenge
// stehen nur noch als Rueckfall unter "Koordinaten von Hand".
// --------------------------------------------------------
const weatherLocation = await import('../public/settings/weather-location.ts');

test('gleichnamige Orte derselben Region tragen ihren Kreis, alle anderen nicht', () => {
  const a = { name: 'Halle', admin1: 'Flandern', admin2: 'Flämisch-Brabant', country: 'Belgien' };
  const b = { name: 'Halle', admin1: 'Flandern', admin2: 'Antwerpen', country: 'Belgien' };
  const c = { name: 'Halle', admin1: 'Niedersachsen', admin2: 'Holzminden', country: 'Deutschland' };
  const list = [a, b, c];
  assert.equal(weatherLocation.weatherPlaceMeta(a, list), 'Flämisch-Brabant, Flandern, Belgien');
  assert.equal(weatherLocation.weatherPlaceMeta(b, list), 'Antwerpen, Flandern, Belgien');
  assert.equal(weatherLocation.weatherPlaceMeta(c, list), 'Niedersachsen, Deutschland');
  assert.equal(weatherLocation.weatherPlaceMeta({ name: 'Berlin', admin1: 'Berlin', country: 'Deutschland' }), 'Deutschland');
  // Ohne unterscheidenden Kreis bleiben nur die Koordinaten.
  const d = { name: 'Halle', admin1: 'Niedersachsen', country: 'Deutschland', latitude: 51.987, longitude: 9.4 };
  const e = { name: 'Halle', admin1: 'Niedersachsen', country: 'Deutschland', latitude: 52.36, longitude: 7.62 };
  assert.equal(weatherLocation.weatherPlaceMeta(d, [d, e]), 'Niedersachsen, Deutschland, 51.99, 9.40');
});

// Ein erfolgreicher neuer Versuch raeumt den alten Feldfehler: test-settings-components-browser.js.

test('Standortabfrage: der Satz der App, nie der des Browsers (#1909)', () => {
  // GeolocationPositionError: 1 abgelehnt, 2 nicht verfuegbar, 3 Zeitueberschreitung.
  assert.equal(weatherLocation.geolocationErrorKey({ code: 1, message: 'User denied Geolocation' }), 'settings.weatherLocateDenied');
  for (const code of [2, 3, undefined]) {
    assert.equal(weatherLocation.geolocationErrorKey({ code, message: 'raw' }), 'settings.weatherLocateFailed');
  }
});

test('Ortssuche: eine Absage ohne eigenen Fall heisst "nicht erreichbar", nie der Text des Servers', () => {
  assert.equal(weatherLocation.geocodeErrorKey({ data: { reason: 'name_too_short' } }), 'settings.weatherPlaceTooShort');
  assert.equal(weatherLocation.geocodeErrorKey(new Error('offline')), 'settings.weatherPlaceUnavailable');
});
