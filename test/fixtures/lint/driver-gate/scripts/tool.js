// @ts-nocheck - the driver has no type declarations; the fixture is about the import, not its types.
// DRIVER-GATE fixture (F16): every line marked `driver-N` must be reported once, every other line
// must stay silent. Outside test/, only server/utils/sqlite-driver.js loads the driver.
import Database from 'better-sqlite3-multiple-ciphers'; // driver-1
export { default as Again } from 'better-sqlite3-multiple-ciphers/darwin-arm64'; // driver-2
const later = () => import('better-sqlite3-multiple-ciphers'); // driver-3
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const viaRequire = require('better-sqlite3-multiple-ciphers'); // driver-4
import { open } from '../server/utils/sqlite-driver.js';
/** @param {import('better-sqlite3-multiple-ciphers').Database} db - a type in JSDoc stays silent */
export function use(db) { return [Database, later, viaRequire, open, db, 'better-sqlite3-multiple-ciphers', require('better-sqlite3')]; }
