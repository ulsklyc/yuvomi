/**
 * Modul: googleapis wird erst bei Bedarf geladen
 * Zweck: Das Paket kostet beim Start einen grossen Teil der Startzeit, auch in
 *        Haushalten ohne Google-Konto. Die Importstellen holen es ueber
 *        server/utils/google-api.js beim ersten Zugriff. Diese Suite haelt, dass
 *        das Laden der Dienste das Paket nicht mitzieht, dass der erste Zugriff
 *        dieselbe Instanz liefert wie `import 'googleapis'` und dass es weiter
 *        eine Laufzeit-Abhaengigkeit ist.
 * Ausfuehren: node --test test/test-google-lazy-load.js
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const loaded = () => Object.keys(require.cache).some((file) => /node_modules[\\/]googleapis[\\/]/.test(file));

process.env.DB_PATH = ':memory:';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

test('loading the Google services does not load googleapis', async () => {
  await import('../server/services/google-calendar.js');
  await import('../server/services/google-drive-storage.js');
  assert.equal(loaded(), false);
});

test('the first use gives the same object as importing the package', async () => {
  const { googleApi } = await import('../server/utils/google-api.js');
  const first = googleApi();
  assert.equal(loaded(), true);
  const { google } = await import('googleapis');
  assert.equal(first, google);
});

test('the Google Calendar sign-in builds its OAuth client through the accessor', async () => {
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REDIRECT_URI: 'http://127.0.0.1/cb' });
  const { getAuthUrl } = await import('../server/services/google-calendar.js');
  assert.match(getAuthUrl({}), /^https:\/\/accounts\.google\.com\//);
});

test('googleapis stays a runtime dependency', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.dependencies.googleapis);
});
