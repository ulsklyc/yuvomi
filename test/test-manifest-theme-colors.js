/**
 * Test: Manifest-Farbpaar fuer das aktive Theme (#3571, #3573)
 * Zweck: server/utils/manifest-theme-colors.js waehlt das Farbpaar, das
 *        /manifest.webmanifest (server/index.js) fuer den weissen Streifen unter der
 *        Geste-/Navigationsleiste (#3571) und den weissen Blitz hinter der Tastatur (#3573)
 *        ausliefert: der yuvomi-theme-Cookie (ausdrueckliche Wahl) vor dem
 *        Sec-CH-Prefers-Color-Scheme-Hint (Automatik) vor dem bisherigen hellen Paar.
 * Ausführen: node --test test/test-manifest-theme-colors.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manifestColorsFor, PREFERS_COLOR_SCHEME_HEADER, THEME_COOKIE_NAME } from '../server/utils/manifest-theme-colors.js';

const LIGHT = { theme_color: '#F5F3ED', background_color: '#F5F3ED' };
const DARK = { theme_color: '#191816', background_color: '#191816' };

/** @param {{ cookie?: string, hint?: string }} [opts] */
function reqWith({ cookie, hint } = {}) {
  /** @type {Record<string, string>} */
  const headers = {};
  if (cookie !== undefined) headers.cookie = cookie;
  if (hint !== undefined) headers[PREFERS_COLOR_SCHEME_HEADER] = hint;
  return { headers };
}

test('weder Cookie noch Hint: das bisherige helle Paar', () => {
  assert.deepEqual(manifestColorsFor(reqWith()), LIGHT);
  assert.deepEqual(manifestColorsFor({ headers: undefined }), LIGHT);
});

test(`Cookie ${THEME_COOKIE_NAME}=dark gewinnt`, () => {
  assert.deepEqual(manifestColorsFor(reqWith({ cookie: `${THEME_COOKIE_NAME}=dark` })), DARK);
});

test(`Cookie ${THEME_COOKIE_NAME}=light gewinnt`, () => {
  assert.deepEqual(manifestColorsFor(reqWith({ cookie: `${THEME_COOKIE_NAME}=light` })), LIGHT);
});

test('der Cookie steht nicht allein im Header', () => {
  assert.deepEqual(
    manifestColorsFor(reqWith({ cookie: `other=1; ${THEME_COOKIE_NAME}=dark; another=2` })),
    DARK,
  );
});

test('Sec-CH-Prefers-Color-Scheme: dark greift ohne Cookie', () => {
  assert.deepEqual(manifestColorsFor(reqWith({ hint: '"dark"' })), DARK);
});

test('Sec-CH-Prefers-Color-Scheme: light greift ohne Cookie', () => {
  assert.deepEqual(manifestColorsFor(reqWith({ hint: '"light"' })), LIGHT);
});

test('der Cookie gewinnt vor dem Hint (ausdrueckliche Wahl vor Automatik)', () => {
  assert.deepEqual(
    manifestColorsFor(reqWith({ cookie: `${THEME_COOKIE_NAME}=light`, hint: '"dark"' })),
    LIGHT,
  );
  assert.deepEqual(
    manifestColorsFor(reqWith({ cookie: `${THEME_COOKIE_NAME}=dark`, hint: '"light"' })),
    DARK,
  );
});

test('ein unbekannter Cookie-Wert faellt auf den Hint zurueck', () => {
  assert.deepEqual(
    manifestColorsFor(reqWith({ cookie: `${THEME_COOKIE_NAME}=system`, hint: '"dark"' })),
    DARK,
  );
});

test('der Hint kommt auch ohne Anfuehrungszeichen an', () => {
  assert.deepEqual(manifestColorsFor(reqWith({ hint: 'dark' })), DARK);
});
