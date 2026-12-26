/**
 * Modul: Zugang zu googleapis
 * Zweck: `googleapis` laedt Hunderte API-Module und bremste jeden Start, auch
 *        ohne Google-Konto. Es wird deshalb beim ersten Zugriff geladen
 *        (synchron, dieselbe Instanz wie ein `import`). Ein fehlendes Paket
 *        bleibt ein Startfehler: aufgeloest wird es sofort.
 * Abhängigkeiten: googleapis
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
require.resolve('googleapis');

/** @returns {typeof import('googleapis').google} */
export function googleApi() {
  return require('googleapis').google;
}
