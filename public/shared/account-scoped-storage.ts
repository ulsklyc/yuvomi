/**
 * Modul: localStorage keys scoped to the signed-in account
 * Zweck: eine persoenliche Wahl (ein Filter, "mir zugewiesen") gehoert auf einem
 *   geteilten Geraet dem Konto, nicht dem Browser - sonst startet das naechste
 *   Mitglied, das sich dort anmeldet, mit der Wahl des vorigen (#3588). Diesem
 *   Muster folgt bereits calendar/filters-sheet.ts' hiddenSourcesKey(); hier nur
 *   fuer weitere Module nachgezogen.
 * Abhaengigkeiten: keine Importe.
 */

/** The per-account storage key; without a signed-in user, nothing is namespaced. */
export function accountScopedKey(base: string, userId: number | string | null | undefined): string | null {
  return userId == null ? null : `${base}:${userId}`;
}

/**
 * A value under the old, un-namespaced key is not lost for whoever is signed in
 * when an un-namespaced key moves to this scheme: migrate it once to their own
 * key, then drop the old one so it cannot also apply to the next person on the
 * same device.
 */
export function migrateLegacyAccountKey(legacyKey: string, ownKey: string | null): void {
  if (!ownKey) return;
  try {
    if (localStorage.getItem(ownKey) !== null) { localStorage.removeItem(legacyKey); return; }
    const legacy = localStorage.getItem(legacyKey);
    if (legacy !== null) { localStorage.setItem(ownKey, legacy); localStorage.removeItem(legacyKey); }
  } catch { /* ohne Speicher gibt es nichts zu migrieren */ }
}
