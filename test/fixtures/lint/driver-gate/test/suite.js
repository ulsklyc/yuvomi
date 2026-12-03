// Tests load the driver on purpose: silent.
// @ts-nocheck - the driver has no type declarations; the fixture is about the import, not its types.
import Database from 'better-sqlite3-multiple-ciphers';
export const db = Database;
