/**
 * Modul: Fassade /api.js (Drittmodul-Vertrag, docs/SPEC.md)
 * Zweck: Der Code liegt in api.ts. Diese Datei bleibt, weil Drittmodule `/api.js`
 *        beim Namen laden (scripts/build/static-files.ts, FACADES). Der Zustand
 *        (CSRF-Token) lebt nur in api.ts: wer hier laedt, bekommt dieselbe Instanz.
 */
export { api, auth, email, notifications, recipeProviders, ApiError, isAbortError } from './api.ts';
