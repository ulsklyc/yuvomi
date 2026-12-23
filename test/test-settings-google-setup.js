/**
 * Tests: die Google-Karte fuehrt durch die Einrichtung, solange die
 *        OAuth-Zugangsdaten fehlen (#2221)
 * Modul: /public/settings/pages/sync-calendar.ts  (googleAcceptsRedirect,
 *        copyFieldValue)
 *
 * DIE LAGE: Ohne GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET und GOOGLE_REDIRECT_URI
 * stand auf der Karte nur "Nicht konfiguriert (fehlende .env-Variablen)" - in
 * der Statuszeile und darunter ein zweites Mal. Ein Leser unter Caschys Artikel
 * (24.10.2026) blieb genau dort stehen. Jetzt nennt die Karte dem Admin die
 * fehlenden Namen, die Rueckrufadresse fuer Google zum Kopieren, die Schritte
 * und die Wege ganz ohne Google-Einrichtung.
 *
 * Die gezeichnete Karte haelt test-settings-sync-calendar-browser.js; hier stehen die zwei Regeln
 * darunter, fuer die es keinen Browser braucht.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installMiniDom } from './mini-dom.js';

installMiniDom();
globalThis.window.yuvomi = { showToast() {} };
globalThis.window.location = { origin: 'https://family.example.org' };
const { __test } = await import('../public/settings/pages/sync-calendar.ts');

test('#2221: welche Rueckrufadresse Google annimmt', () => {
  const ok = __test.googleAcceptsRedirect;
  assert.equal(ok('https://family.example.org/api/v1/calendar/google/callback'), true);
  assert.equal(ok('http://localhost:3000/api/v1/calendar/google/callback'), true, 'localhost ist ausgenommen');
  assert.equal(ok('http://family.example.org/api/v1/calendar/google/callback'), false, 'kein HTTPS');
  assert.equal(ok('https://192.168.1.20/api/v1/calendar/google/callback'), false, 'IPv4');
  assert.equal(ok('https://[fd00::1]/api/v1/calendar/google/callback'), false, 'IPv6');
  assert.equal(ok('kein url'), false);
});

test('#2221: Kopieren meldet nur Erfolg, wenn wirklich kopiert wurde (http ohne Zwischenablage)', async () => {
  const copy = __test.copyFieldValue;
  /** @returns {any} */
  const field = () => ({ value: 'http://192.168.1.20:3000/api/v1/calendar/google/callback', focus() {}, select() { this.selected = true; } });
  const setNavigator = (value) => Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true });
  const savedNavigator = globalThis.navigator;
  const savedExec = globalThis.document.execCommand;
  try {
    // http im Heimnetz: keine Clipboard-API, und auch der Auswahl-Weg scheitert.
    setNavigator({});
    globalThis.document.execCommand = () => false;
    const f1 = field();
    assert.equal(await copy(f1), false, 'kein "kopiert", wenn nichts kopiert wurde');
    assert.equal(f1.selected, true, 'das Feld steht markiert, damit man von Hand kopieren kann');

    // Ohne Clipboard-API, aber der Auswahl-Weg klappt.
    globalThis.document.execCommand = (cmd) => cmd === 'copy';
    assert.equal(await copy(field()), true);

    // Mit Clipboard-API.
    let written = null;
    setNavigator({ clipboard: { writeText: async (v) => { written = v; } } });
    globalThis.document.execCommand = () => { throw new Error('nicht gebraucht'); };
    assert.equal(await copy(field()), true);
    assert.match(written, /google\/callback$/);
  } finally {
    setNavigator(savedNavigator);
    globalThis.document.execCommand = savedExec;
  }
});
