// The gate: it loads the driver after the Node-API check and stays silent.
// @ts-nocheck - the driver has no type declarations; the fixture is about the import, not its types.
import Database from 'better-sqlite3-multiple-ciphers';
export function open() { return Database; }
