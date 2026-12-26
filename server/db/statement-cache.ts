/**
 * Modul: Statement-Cache
 * Zweck: `prepare()` uebersetzt SQL bei jedem Aufruf neu, und die Request-Kette
 *        fragt dasselbe SQL dutzendfach. Je Verbindung wird das Ergebnis
 *        gehalten; ein neuer Handle (Restore, init) bekommt seinen eigenen.
 *        Schemaaenderungen braucht der Cache nicht zu kennen: SQLite uebersetzt
 *        eine veraltete Anweisung beim naechsten Ausfuehren selbst neu.
 * Abhängigkeiten: keine
 *
 * Eine geteilte Anweisung darf sich nie aendern. `pluck`, `raw`, `expand`,
 * `safeIntegers` und `bind` geben deshalb eine eigene, neu uebersetzte
 * Anweisung zurueck: ihr Ergebnis benutzen (`prepare(sql).pluck().all()`),
 * nicht die Anweisung davor.
 */

export const MAX_CACHED_STATEMENTS = 500;
// Lange IN-Listen: nicht halten, sonst zaehlt nur die Anzahl und nicht die Groesse.
const MAX_SQL_LENGTH = 16_000;

// Nur Lesen und Schreiben: manche PRAGMAs wirken schon beim Uebersetzen.
const CACHEABLE = /^\s*(?:select|insert|update|delete|replace|with)\b/i;
const MODES = ['pluck', 'raw', 'expand', 'safeIntegers', 'bind'] as const;

type Statement = Record<string, any> & { busy: boolean; source: string };
type Connection = { open: boolean; prepare(sql: string): any };

export function cacheStatements(database: Connection): void {
  const compile = database.prepare;
  const cache = new Map<string, Statement>();
  const privately = Object.fromEntries(MODES.map((mode) => [mode, function (this: Statement, ...args: unknown[]) {
    return compile.call(database, this.source)[mode](...args);
  }]));

  database.prepare = function prepare(sql: string) {
    const hit = cache.get(sql);
    // `busy`: ein Iterator laeuft noch auf ihr. Zu (close): der Treiber meldet es.
    if (hit && !hit.busy && database.open) return hit;
    const statement = compile.call(database, sql) as Statement;
    if (hit || !CACHEABLE.test(sql) || sql.length > MAX_SQL_LENGTH) return statement;
    if (cache.size >= MAX_CACHED_STATEMENTS) cache.delete(cache.keys().next().value as string);
    cache.set(sql, Object.assign(statement, privately));
    return statement;
  };
}
