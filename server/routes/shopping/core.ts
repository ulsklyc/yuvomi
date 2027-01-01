/**
 * Module: Shopping lists (core)
 * Purpose: helpers that two or more parts use: path ids, the CalDAV mirror push,
 *          categories, list items and the list version.
 */

import { createLogger } from '../../logger.js';
import * as db from '../../db.js';
import { loadItemTagsFor } from '../../utils/task-tags.js';
import { flushOutbound } from '../../services/caldav-todo-outbound.js';

export const log = createLogger('Shopping');

// --------------------------------------------------------
// Hilfsfunktionen
// --------------------------------------------------------

/** Haushaltweite Einstellung aus `sync_config` - wie in routes/preferences.js. */
export function cfgGet(key: string): string | null {
  const row = db.get().prepare('SELECT value FROM sync_config WHERE key = ?').get(key);
  return row ? row.value : null;
}

/**
 * Wie cfgGet, nur schreibend - dasselbe INSERT/UPDATE wie storeValue() im Register.
 */
export function cfgSet(key: string, value: string): void {
  db.get().prepare(`
    INSERT INTO sync_config (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value,
                                   updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(key, value);
}

/**
 * A path id as the number the schema checked: plain decimal digits with an
 * optional minus, at most MAX_PATH_ID (validateRequest(), #2810). The routes
 * read `listId`, `itemId` and `catId` as the text Express gave them until
 * then, and the shops through `parseInt`; with nothing but digits let through,
 * `Number` finds the same row. `0`, `-0` and `-1` find none (the shops keep
 * their 400 for `0` and `-0`), a leading zero reaches the row.
 * @param {any} req
 * @param {string} [name]
 * @returns {number}
 */
export function pathId(req: any, name: string = 'id'): number {
  return Number(req.params[name]);
}

/**
 * Aus einer CalDAV-Liste gespiegelte Artikel einer Auswahl - vor dem Löschen zu
 * ermitteln, danach sind UID und Objekt-URL weg (#617).
 */
export function mirroredItems(where: string, ...params: any[]) {
  return db.get().prepare(
    `SELECT * FROM shopping_items WHERE ${where} AND external_source = 'caldav'`
  ).all(...params);
}

/**
 * Ausgehende Arbeit an einem CalDAV-Spiegel anstoßen (#617). Bewusst nach der
 * Antwort und ohne await: der Server-Aufruf darf die Antwort weder verzögern
 * noch scheitern lassen. Schlägt er fehl, bleibt die Vormerkung liegen und der
 * nächste Sync-Lauf holt sie nach.
 */
export function pushToCalDAV(what: string) {
  flushOutbound().catch((err) => log.warn(`${what} vorgemerkt, Sofortversuch fehlgeschlagen:`, err.message));
}

/**
 * Eine Id aus dem Anfragekoerper: eine positive Ganzzahl, als Zahl oder als
 * reine Ziffernfolge - sonst null.
 *
 * `Number()` allein ist dafuer zu grosszuegig: es liest auch " 4 ", "0x4",
 * "4.0" und "4e0" als 4. Bei einem Umzug (#1700) hiesse das, ein Artikel
 * wandert auf Liste 4, obwohl niemand "4" geschickt hat. Der Typ wird zuerst
 * gefragt: `true`, ein Array oder ein Objekt sind keine Ids, auch wenn
 * `Number()` aus manchen eine Zahl macht.
 */
export function bodyId(raw: any) {
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  if (typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

/** Alle Kategorien aus DB laden (nach sort_order sortiert). */
export function loadCategories() {
  return db.get().prepare('SELECT * FROM shopping_categories ORDER BY sort_order ASC').all();
}

/** Kategorie-Namen-Array für Validierung. */
export function validCategoryNames() {
  return loadCategories().map((c: any) => c.name);
}

/**
 * Schaetzung fuer den Preis eines Artikels (#1003): der zuletzt gezahlte Preis
 * eines gleichnamigen Artikels aus der Kaufhistorie.
 */
export const ESTIMATED_PRICE_SQL = `(
  SELECT p.price_cents FROM shopping_purchases p
  WHERE p.item_name = shopping_items.name COLLATE NOCASE
  ORDER BY p.purchased_at DESC, p.id DESC LIMIT 1
) AS estimated_price_cents`;

/**
 * Artikel einer Liste in Anzeigereihenfolge: Kategorie in Gang-Reihenfolge,
 * abgehaktes ans Ende, davor die Handsortierung (#678), zuletzt die
 * Eingabereihenfolge als Gleichstand-Entscheider.
 *
 * Eine Funktion für Lesen UND Umsortieren: die Sortierung ist die Aussage
 * dieses Moduls über "Reihenfolge" und darf nicht in zwei Schreibweisen
 * auseinanderlaufen - die Antwort auf ein Umsortieren muss genau das zeigen,
 * was das nächste Laden liefert.
 */
export function loadListItems(listId: number, categories: any[]) {
  // Die Namen werden gebunden, nie in den SQL-Text gesetzt: ein NUL-Zeichen
  // beendet ihn, und dann antwortete keine Liste mehr.
  const categoryOrder = categories.map((_c, i) => `WHEN ? THEN ${i}`).join(' ');
  const items = db.get().prepare(`
    SELECT *, ${ESTIMATED_PRICE_SQL} FROM shopping_items
    WHERE list_id = ?
    ORDER BY
      CASE category ${categoryOrder} ELSE ${categories.length} END,
      is_checked ASC,
      sort_order ASC,
      created_at ASC
  `).all(listId, ...categories.map((c) => c.name));

  // Gespiegelte CATEGORIES der Quellliste (#586). Eine Abfrage für die ganze
  // Liste, nicht eine pro Zeile.
  const tagMap = loadItemTagsFor(db.get(), items.map((i: any) => i.id));
  for (const item of items) item.tags = tagMap.get(item.id) ?? [];
  return items;
}

// Nimmt die Liste neue Artikel an (#2283)? Nein, wenn eine eingeschaltete
// Zuordnung sie aus einer Erinnerungsliste spiegelt, die für das Konto nur
// lesbar ist (`writable` = 0, #1840): deren Server wiese den Upload eines
// hierher verschobenen Artikels ab. NULL heisst, der Server sagt es nicht, und
// zählt als beschreibbar - wie bei den Zielen für Termine und Aufgaben (#2280).
// `sl` ist die Liste der umgebenden Abfrage.
export const ACCEPTS_NEW_ITEMS_SQL = `CASE WHEN EXISTS (
          SELECT 1 FROM caldav_reminder_selection s
           WHERE s.target_list_id = sl.id AND s.target_module = 'shopping'
             AND s.enabled = 1 AND s.writable = 0
        ) THEN 0 ELSE 1 END`;
