/**
 * Modul: Recipe-Provider-Sync
 * Zweck: Rezepte eines selbst gehosteten Recipe-Providers (Mealie, Tandoor, ...)
 *        read-only in die lokale recipes/recipe_ingredients-Tabelle spiegeln. Der
 *        Provider bleibt Quelle der Wahrheit für Rezeptinhalte; hier passiert nur
 *        Import, nie Schreibzugriff zurück zum Provider. Providerspezifische
 *        Details stecken ausschließlich im jeweiligen Adapter
 *        (./recipe-providers/{mealie,tandoor}.js) - dieses Modul kennt nur das
 *        gemeinsame Adapter-Interface aus ./recipe-providers/index.js.
 *
 *        Löschungen werden nur übernommen, wenn der Abruf dieses Laufs tatsächlich
 *        erfolgreich war und Rezepte zurückgeliefert hat - ein Netzwerkfehler, ein
 *        abgelaufener Token oder eine leere Antwort dürfen den lokalen Spiegel nie
 *        leeren (gleicher Leer-Guard wie calendar-prune.js für CalDAV/Apple).
 *
 * Dependencies: server/utils/db-job.ts, ./recipe-providers/index.js, ./household-modules.js
 */
import { SKIPPED_FOR_RESTORE } from '../utils/restore-state.js';
import { runDbJob } from '../utils/db-job.ts';
import { runSerialized } from '../utils/sync-lock.js';
import { createLogger } from '../logger.js';

/**
 * Die Verbindung, die `db.get()` am Einstieg eines Laufs ausgibt (S-E3): derselbe
 * Typ wie vor dem Durchreichen, die Zeilen bleiben so getypt wie bisher.
 * @typedef {ReturnType<typeof import('../db.js').get>} Connection
 */
import { withTx } from '../db/tx.ts';
import { getAdapter } from './recipe-providers/index.js';
import { NUTRIENT_KEYS } from './health-fields.js';
import { householdCategories } from './recipe-providers/household-categories.js';
import { householdDisabledModules } from './household-modules.js';
import { isPrivateNetworkRefusal, withPrivateNetworkHint } from './recipe-providers/private-network.js';
import { ProviderResponseError, classifyProviderFailure } from './recipe-providers/failure.js';

const log = createLogger('RecipeProviderSync');

// Rezepte ändern sich weit seltener als Kalendertermine - eine stündliche
// Auto-Sync reicht, "Sync now" in den Einstellungen deckt den ungeduldigen Fall ab.
const SYNC_INTERVAL_MS = 60 * 60_000;

/** @param {Connection} db */
function getEnabledAccounts(db) {
  return db.prepare('SELECT * FROM recipe_provider_accounts WHERE enabled = 1').all();
}

/**
 * @param {Connection} db
 * @param {number} id
 */
function getAccountById(db, id) {
  return db.prepare('SELECT * FROM recipe_provider_accounts WHERE id = ?').get(id);
}

/**
 * Was ein Lauf meldet, dessen Konto nicht mehr da ist (#2945): geloescht, waehrend
 * er am Riegel wartete oder waehrend der Detailabrufe, oder fuer den Lauf aller
 * Konten inzwischen abgeschaltet. Er hat nichts geschrieben.
 */
const ACCOUNT_GONE = Object.freeze({ gone: true });

/** Der Fehler von syncOne(), wenn das Konto fehlt; die Route antwortet darauf 404. */
export class RecipeProviderAccountGoneError extends Error {
  constructor() {
    super('Recipe provider account not found.');
    this.name = 'RecipeProviderAccountGoneError';
  }
}

/**
 * Ein Account-Durchlauf: Rezeptliste abrufen, geänderte Rezepte im Detail
 * nachladen, upserten, dann lokale Mirror-Rezepte löschen, die der Provider nicht
 * mehr liefert. Wirft nie - ein Fehler wird als { failed: true } gemeldet,
 * damit ein kaputter Account den Sync-Lauf anderer Accounts nicht abbricht.
 */
/**
 * Der gespeicherte Sync-Stand eines Spiegel-Rezepts (#2363): Providers updatedAt,
 * bei einem Adapter mit `mirrorFormat` mit angehaengter Formatnummer. Spiegelt
 * ein Adapter nach einem Update mehr Felder (Mealie: Schritte in preparation), passt
 * der alte Stand nicht mehr, und jedes Bestandsrezept wird genau einmal neu
 * geholt - ohne Migration. Der Wert ist auch die Bildversion (?v=, ETag in
 * routes/recipes.js); dort ist er nur ein undurchsichtiger Schluessel, der
 * Wechsel kostet einmal einen frischen Bildabruf.
 *
 * Gleicht ein Adapter Labels ab (`matchesLabels`), haengt auch der Stand der
 * Einkaufskategorien daran (#3790): nach einer neuen oder umbenannten Kategorie
 * holt der naechste Lauf jedes Rezept einmal neu.
 *
 * @param {any} adapter
 * @param {string|null|undefined} updatedAt
 * @param {{ fingerprint: string }} categories
 */
function syncStamp(adapter, updatedAt, categories) {
  if (!adapter.mirrorFormat || updatedAt == null) return updatedAt;
  const stamp = `${updatedAt}#f${adapter.mirrorFormat}`;
  return adapter.matchesLabels ? `${stamp}#c${categories.fingerprint}` : stamp;
}

/**
 * Hat der Provider das Rezept seit dem gespeicherten Stand nicht angefasst?
 * @param {{ provider_updated_at: unknown }} current
 * @param {unknown} updatedAt
 */
function unchangedAtSource(current, updatedAt) {
  return updatedAt != null && String(current.provider_updated_at).split('#')[0] === String(updatedAt);
}

/**
 * @param {Connection} conn
 * @param {any} account
 */
async function syncAccount(conn, account) {
  const adapter = getAdapter(account);

  let summaries;
  let linkContext = null;
  try {
    const test = await adapter.testConnection();
    linkContext = test.linkContext || null;
    summaries = await adapter.listRecipeSummaries();
  } catch (err) {
    log.error(`Account ${account.id} ("${account.name}"): fetch failed, skipping this pass:`, err.message);
    // Der Fall des Wurfs (#1909) geht mit: die Konto-Karte sagt ihn als Satz
    // der App. The raw text stays in the log above: `error` is stored as
    // `last_error` and sent with the account list (Phase 0 section H).
    const failure = classifyProviderFailure(err);
    return {
      imported: 0, updated: 0, deleted: 0, failed: true,
      error: storedSyncError(err),
      reason: failure?.reason ?? null, ...(failure?.params && { params: failure.params }),
    };
  }

  // Vor den Detailabrufen gelesen: aendert sich derweil eine Kategorie, traegt
  // das Rezept den alten Stand und wird beim naechsten Lauf noch einmal geholt.
  const stampCategories = householdCategories(conn);
  const existing = conn.prepare(
    'SELECT id, provider_recipe_id, provider_updated_at, provider_slug, recipe_url FROM recipes WHERE provider_account_id = ?'
  ).all(account.id);
  const existingByProviderId = new Map(existing.map((r) => [r.provider_recipe_id, r]));

  // Fetch-Phase zuerst (sequentielle awaits, kein DB-Schreibzugriff), danach EIN
  // gebündelter Schreib-Durchlauf in einer einzigen Transaktion (Konvention:
  // ics-subscription.js) statt einer eigenen Transaktion pro Rezept.
  const seenIds = new Set();
  const toUpsert = [];
  const urlRefresh = [];

  for (const summary of summaries) {
    // Providers stabiler Schlüssel (summary.id), NICHT summary.ref: der Ref
    // (Mealies Slug, Tandoors Id-als-String) kann sich bei manchen Providern mit
    // einer Umbenennung ändern. Mit dem Ref als Schlüssel würde ein Umbenennen als
    // Löschen+Neuanlegen erscheinen und jede Essensplan-Verknüpfung zu diesem
    // Rezept stumm verlieren (meals.recipe_id ON DELETE SET NULL). Der Ref wird
    // weiterhin für den Detail-Abruf gebraucht (adapter.getRecipe(ref)).
    seenIds.add(summary.id);
    const current = existingByProviderId.get(summary.id);
    if (current && current.provider_updated_at === syncStamp(adapter, summary.updatedAt, stampCategories)) {
      // Unverändert beim Provider - den vollen Detail-Abruf sparen, aber
      // recipe_url trotzdem aus den gespeicherten Feldern neu bauen: ein Sync ist
      // der einzige Moment, in dem eine nachträgliche external_url/base_url-
      // Änderung am Account auf schon gespiegelte Rezepte durchschlägt. Ohne das
      // bliebe der alte (evtl. Docker-interne, im Browser blackholed) Link
      // stehen, bis sich das Rezept beim Provider selbst wieder ändert - und
      // genau das war der Grund, external_url überhaupt einzuführen.
      //
      // Truthy-Guard auf freshUrl statt eines Vorab-Checks, welche Felder
      // existieren: adapter.recipeUrl() liefert null, wenn ihm ein Provider (z.B.
      // Mealie ohne linkContext) den Link nicht bauen kann - dann lieber den
      // alten Link stehen lassen, statt ihn mit null zu überschreiben. Diese eine
      // Prüfung deckt jeden Adapter ab, unabhängig davon, ob er slug, id oder
      // beides für seinen Link braucht.
      const freshUrl = adapter.recipeUrl(linkContext, { id: current.provider_recipe_id, slug: current.provider_slug });
      if (freshUrl && freshUrl !== current.recipe_url) urlRefresh.push({ id: current.id, recipeUrl: freshUrl });
      continue;
    }

    let detail;
    try {
      detail = await adapter.getRecipe(summary.ref);
    } catch (err) {
      log.error(`Account ${account.id}: failed to fetch recipe "${summary.ref}":`, err.message);
      continue; // nur dieses eine Rezept überspringen, Rest des Laufs weitermachen
    }

    const recipeUrl = adapter.recipeUrl(linkContext, { id: detail.id, slug: detail.slug });
    toUpsert.push({ current, detail, recipeUrl });
  }

  // Leer-Guard: existieren lokal Mirror-Rezepte, aber der Provider liefert
  // diesmal gar keine Summaries, ist das eher ein stiller Server-/Auth-Fehler
  // als eine tatsächlich geleerte Sammlung - nicht löschen (vgl. calendar-prune.js).
  let stale = [];
  if (summaries.length > 0 || existing.length === 0) {
    stale = existing.filter((r) => !seenIds.has(r.provider_recipe_id));
  } else if (existing.length > 0) {
    log.warn(`Account ${account.id} ("${account.name}"): provider returned no recipes, but ${existing.length} exist locally. Skipping deletion.`);
  }

  const insRecipe = conn.prepare(`
    INSERT INTO recipes (title, notes, preparation, recipe_url, created_by, provider_account_id, provider_recipe_id, provider_updated_at, provider_slug, provider_has_image, servings)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updRecipe = conn.prepare(`
    UPDATE recipes SET title = ?, notes = ?, preparation = ?, recipe_url = ?, provider_updated_at = ?, provider_slug = ?, provider_has_image = ?, servings = ? WHERE id = ?
  `);
  // Eigene Anweisung, weil nicht jede Quelle Naehrwerte kennt (#1329): sagt sie nichts
  // darueber, bleibt der letzte bekannte Stand; ein einzelner leerer Wert leert seine Spalte.
  const setNutrition = conn.prepare(`UPDATE recipes SET ${NUTRIENT_KEYS.map((key) => `nutrition_${key} = @${key}`).join(', ')} WHERE id = @id`);
  const updUrl = conn.prepare('UPDATE recipes SET recipe_url = ? WHERE id = ?');
  const delIngredients = conn.prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?');
  const insIngredient = conn.prepare(`
    INSERT INTO recipe_ingredients (recipe_id, name, quantity, category, group_title) VALUES (?, ?, ?, ?, ?)
  `);
  const oldIngredients = conn.prepare('SELECT name, category FROM recipe_ingredients WHERE recipe_id = ?');
  const delRecipe = conn.prepare('DELETE FROM recipes WHERE id = ?');

  // DIE BESTAETIGTEN VORRATS-ZUORDNUNGEN FASST DIESER WEG NICHT AN (#1314,
  // #1448 Teil 4). Bis Teil 4 hing eine Zuordnung an (Rezept, Zutat), und ein
  // Spiegel-Lauf, der eine Zutat umbenannte, raeumte sie hier ab. Jetzt sagt sie
  // "diese Schreibweise meint dieses Produkt" fuer den ganzen Haushalt
  // (pantry_product_matches) und gehoert keinem Rezept: ein Lauf loescht sie
  // nicht, und er schreibt auch nie eine, nicht einmal bei gleichem Namen -
  // test/test-recipe-ingredient-pantry-match.js haelt beides fest.

  let imported = 0;
  let updated = 0;

  // Das Konto kann waehrend der Detailabrufe geloescht worden sein (#2945): dann
  // nimmt die Kaskade seine Rezepte mit, und ein Insert wuerde am Fremdschluessel
  // werfen und den Lauf aller Konten abbrechen. Geprueft im selben synchronen
  // Abschnitt wie das Schreiben.
  const accountExists = conn.prepare('SELECT 1 FROM recipe_provider_accounts WHERE id = ?');
  const written = withTx(conn, () => {
    if (!accountExists.get(account.id)) return false;
    // Im selben Abschnitt wie das Schreiben gelesen: eine waehrend der Abrufe
    // geloeschte Kategorie kommt nicht zurueck.
    const categories = householdCategories(conn);
    for (const { current, detail, recipeUrl } of toUpsert) {
      const hasImage = detail.hasImage ? 1 : 0;
      // Portionen der Quelle (#2558, #2355); der Adapter liefert nur 1-99 oder null.
      const servings = detail.servings ?? null;
      const stamp = syncStamp(adapter, detail.updatedAt, stampCategories);
      // Holt der Lauf ein beim Provider unveraendertes Rezept nur der Kategorien
      // wegen, setzt allein ein passendes Label eine Kategorie. Der Rest behaelt
      // die gespeicherte, die Umbenennen und Loeschen nachgezogen haben
      // (routes/shopping/categories.ts).
      const kept = adapter.matchesLabels && current && unchangedAtSource(current, detail.updatedAt)
        ? new Map(oldIngredients.all(current.id).map((row) => [row.name, row.category]))
        : null;
      let id;
      if (current) {
        updRecipe.run(detail.title, detail.notes || null, detail.preparation || null, recipeUrl, stamp, detail.slug, hasImage, servings, current.id);
        id = current.id;
        updated++;
      } else {
        const result = insRecipe.run(
          detail.title, detail.notes || null, detail.preparation || null, recipeUrl,
          account.created_by, account.id, detail.id, stamp, detail.slug, hasImage, servings,
        );
        id = Number(result.lastInsertRowid);
        imported++;
      }
      if (detail.nutrition) setNutrition.run({ ...detail.nutrition, id });
      delIngredients.run(id);
      for (const ing of detail.ingredients) {
        const category = categories.match(ing.label) ?? kept?.get(ing.name) ?? ing.category;
        insIngredient.run(id, ing.name, ing.quantity, category, ing.groupTitle ?? null);
      }
    }
    for (const r of urlRefresh) updUrl.run(r.recipeUrl, r.id);
    for (const r of stale) delRecipe.run(r.id);
    return true;
  });
  if (!written) return ACCOUNT_GONE;

  return { imported, updated, deleted: stale.length, failed: false };
}

/**
 * Ein Lauf je Konto, nie zwei gleichzeitig (#2945). syncAccount entscheidet
 * ueber Anlegen und Loeschen auf der Liste und den Zeilen, die es VOR den
 * Detailabrufen gelesen hat. Laeuft dazwischen ein zweiter Lauf fuer dasselbe
 * Konto (Stundenlauf und "Jetzt synchronisieren"), loescht der erste ein
 * Rezept, das der zweite gerade importiert hat, oder legt es ein zweites Mal
 * an und scheitert am eindeutigen Index. Ein Aufruf waehrend eines Laufs
 * wartet auf genau einen Nachlauf (server/utils/sync-lock.js).
 *
 * Der Schluessel ist das Konto: der Stundenlauf haelt ihn nur fuer das eine
 * Konto, das er gerade abarbeitet, nie zwei auf einmal.
 *
 * Das Konto wird erst gelesen, wenn der Lauf dran ist: was ein Admin in der
 * Wartezeit aendert (URL, Token, abschalten, loeschen), gilt. Der Lauf aller
 * Konten nimmt nur ein noch eingeschaltetes, "Jetzt synchronisieren" jedes
 * vorhandene; fehlt es, liefert der Lauf ACCOUNT_GONE. Getrennte Arten, damit
 * der eine Aufrufer nie den Nachlauf des anderen mit dessen Regel bekommt.
 *
 * Beginnt ein Restore, waehrend der Lauf wartet, liefert er SKIPPED_FOR_RESTORE
 * statt eines Ergebnisses; die Aufrufer schreiben dann nichts auf das Konto.
 *
 * @param {Connection} db
 * @param {number} accountId
 * @param {{ enabledOnly: boolean }} options
 */
function syncAccountSerialized(db, accountId, { enabledOnly }) {
  return runSerialized(`recipe-provider:${accountId}`, enabledOnly ? 'sync-enabled' : 'sync-one', () => {
    const account = getAccountById(db, accountId);
    if (!account || (enabledOnly && !account.enabled)) return ACCOUNT_GONE;
    return syncAccount(db, account);
  });
}

/**
 * The text a failed sync stores as `last_error` and sends with the account list
 * (Phase 0 section H): the adapter's own sentences - a refused status ("Mealie
 * request failed (502)"), an unreadable answer - and the lookup hook's refusal
 * keep their words; the network stack's text (host, port) and anything
 * unexpected become a fixed sentence. The raw text is in the log.
 */
function storedSyncError(err) {
  if (isPrivateNetworkRefusal(err?.message)) return err.message;
  if (Number.isInteger(err?.status) || err instanceof ProviderResponseError) return err.message;
  return 'Fetching the recipes failed.';
}
/**
 * Schreibt den letzten Fehlschlag auf ein Konto: Text, Fall und Zahlen gehen
 * immer ZUSAMMEN (#1909, Migration 255). Ein neuer Text ohne Fall raeumt den
 * alten Fall mit ab, sonst sagte die Karte den Satz eines frueheren
 * Fehlschlags. Auch der Verbindungstest (routes/recipe-providers.js) schreibt
 * hierueber.
 *
 * @param {Connection} db
 * @param {number} accountId
 * @param {{ error: string, reason?: string|null, params?: object|null }} failure
 */
export function recordAccountFailure(db, accountId, { error, reason = null, params = null }) {
  // Eine Lookup-Ablehnung ("URL resolves to a private IP address") nennt im
  // Text den Schalter mit (#1053) - fuer Log und API; die Karte sagt den Satz
  // zum Fall `recipe_providers_private_network`, der ihn ebenso nennt.
  db.prepare(`
    UPDATE recipe_provider_accounts SET last_error = ?, last_error_reason = ?, last_error_params = ? WHERE id = ?
  `).run(
    withPrivateNetworkHint(error) || 'Sync failed.',
    typeof reason === 'string' ? reason : null,
    typeof reason === 'string' && params ? JSON.stringify(params) : null,
    accountId,
  );
}

/** Schreibt last_sync/last_error auf den Account nach einem Durchlauf. Gibt zurück, ob er erfolgreich war. */
/**
 * @param {Connection} db
 * @param {{ id: number }} account
 * @param {any} result
 */
function recordAccountResult(db, account, result) {
  if (result.failed) {
    recordAccountFailure(db, account.id, result);
    return false;
  }
  // Ein Erfolg leert den Fehlschlag ganz: Text, Fall und Zahlen.
  db.prepare(`
    UPDATE recipe_provider_accounts
    SET last_sync = ?, last_error = NULL, last_error_reason = NULL, last_error_params = NULL WHERE id = ?
  `).run(new Date().toISOString(), account.id);
  return true;
}

/**
 * Die Zahlen des letzten Fehlschlags als Objekt, nicht als der JSON-Text, in
 * dem die Spalte sie haelt (#1909). Ein unlesbarer Wert wird null: die App
 * sagt dann den allgemeinen Satz statt eines mit Luecke.
 */
function parseErrorParams(value) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Sync-Durchlauf über alle aktivierten Accounts, egal welchen Providers. */
/**
 * Als Job, der liest, auf einen Anbieter wartet und dann schreibt: waehrend
 * eines Restores beginnt er nicht, ein laufender wird abgewartet - sonst
 * schriebe er sein Ergebnis in die gerade eingespielte Datenbank (Codex-Befund
 * in #1431, siehe server/utils/restore-state.js).
 */
export function sync() {
  return runDbJob(syncUntracked);
}

/**
 * Der Stundenlauf - `sync()` mit der einen Frage davor, die nur er stellt.
 *
 * REZEPTE HAUSHALTSWEIT ABGESCHALTET: DER STUNDENLAUF HOLT NICHTS (#1660).
 * Gleiche Regel wie die URL-Quellen der Entsorgung (waste-source-scheduler.js):
 * ein Haushalt, der das Modul nicht nutzt, soll nicht im Hintergrund bei Mealie
 * oder Tandoor abfragen und Rezepte anlegen, aendern und loeschen. Der Spiegel
 * bleibt stehen, der erste Lauf nach dem Wiedereinschalten zieht ihn nach.
 *
 * EIGENE FUNKTION UND NICHT EINE ZEILE IN `sync()`: `sync()` ruft auch
 * `POST /recipe-providers/sync` (alle Konten, von Hand), und das ist wie
 * `syncOne()` die Handlung einer Person - sie bleibt offen wie die Modul-Routen.
 * Die Pruefung in `sync()` haette diesen Aufruf still mit null Treffern
 * beantwortet (Codex-Befund in #1662).
 *
 * Die Frage steht IM Job: sie liest die Datenbank, und waehrend eines Restores
 * ist die Verbindung zu.
 */
export function scheduledSync() {
  return runDbJob((database) => {
    if (householdDisabledModules(database).has('recipes')) {
      log.debug('Recipes are switched off for the household - scheduled provider sync skipped.');
      return { success: true, syncedAccounts: 0, imported: 0, updated: 0, deleted: 0 };
    }
    return syncUntracked(database);
  });
}

/** @param {Connection} db */
async function syncUntracked(db) {
  const accounts = getEnabledAccounts(db);
  if (accounts.length === 0) {
    log.debug('No enabled recipe provider accounts configured.');
    return { success: true, syncedAccounts: 0, imported: 0, updated: 0, deleted: 0 };
  }

  let totalImported = 0;
  let totalUpdated = 0;
  let totalDeleted = 0;
  let successfulAccounts = 0;

  for (const account of accounts) {
    const result = await syncAccountSerialized(db, account.id, { enabledOnly: true });
    if (result === SKIPPED_FOR_RESTORE || result === ACCOUNT_GONE) continue;
    if (recordAccountResult(db, account, result)) successfulAccounts++;
    totalImported += result.imported;
    totalUpdated += result.updated;
    totalDeleted += result.deleted;
  }

  const summary = `Recipe provider sync complete: ${successfulAccounts}/${accounts.length} accounts, `
    + `${totalImported} imported, ${totalUpdated} updated, ${totalDeleted} deleted.`;
  if (totalImported || totalUpdated || totalDeleted) log.info(summary);
  else log.debug(summary);

  return { success: true, syncedAccounts: successfulAccounts, imported: totalImported, updated: totalUpdated, deleted: totalDeleted };
}

/** Manueller Sync eines einzelnen Accounts (Settings-Seite "Sync now"). */
export function syncOne(accountId) {
  return runDbJob((database) => syncOneUntracked(database, accountId));
}

/**
 * @param {Connection} db
 * @param {number} accountId
 */
async function syncOneUntracked(db, accountId) {
  const result = await syncAccountSerialized(db, accountId, { enabledOnly: false });
  if (result === SKIPPED_FOR_RESTORE) return result;
  if (result === ACCOUNT_GONE) throw new RecipeProviderAccountGoneError();
  recordAccountResult(db, { id: accountId }, result);
  return result;
}

/** @param {Connection} db */
export function getStatus(db) {
  const accounts = db.prepare('SELECT * FROM recipe_provider_accounts ORDER BY name COLLATE NOCASE').all();
  const counts = db.prepare(`
    SELECT provider_account_id, COUNT(*) AS c FROM recipes
    WHERE provider_account_id IS NOT NULL GROUP BY provider_account_id
  `).all();
  const countByAccount = new Map(counts.map((row) => [row.provider_account_id, row.c]));
  return accounts.map((acc) => ({
    id: acc.id,
    provider: acc.provider,
    name: acc.name,
    baseUrl: acc.base_url,
    externalUrl: acc.external_url,
    enabled: !!acc.enabled,
    lastSync: acc.last_sync,
    lastError: acc.last_error,
    // Der Fall dazu (#1909): den Satz baut die App, `lastError` bleibt der
    // rohe Text fuer Log und API. Ohne Text gibt es keinen Fall.
    lastErrorReason: acc.last_error ? (acc.last_error_reason ?? null) : null,
    lastErrorParams: acc.last_error ? parseErrorParams(acc.last_error_params) : null,
    recipeCount: countByAccount.get(acc.id) ?? 0,
  }));
}

export function startScheduler() {
  const run = () => {
    scheduledSync().catch((err) => log.error('Recipe provider sync scheduler run failed:', err?.message || err));
  };
  setTimeout(run, 10_000).unref();
  setInterval(run, SYNC_INTERVAL_MS).unref();
  log.info('Recipe provider sync scheduler active (every 60 min).');
}
