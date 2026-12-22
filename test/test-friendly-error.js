/**
 * Tests: Fehler -> Satz (#1640)
 *
 * `unhandledErrorSentence` ist der Satz fuer einen Fehler, den keine Seite
 * selbst behandelt: Fehlerbildschirm und unbehandelte Rejection. Fuer eine
 * Absage (403) hatte sein Vorgaenger friendlyError einen eigenen Wortlaut -
 * "Zugriff verweigert. Bitte erneut anmelden." - neben dem aus api.js
 * (`common.errorNoPermission`, #1638). Zwei Saetze fuer denselben Fall, und der hier riet zur Anmeldung, wo
 * die Sitzung in Ordnung war. Jetzt gibt es einen.
 *
 * Die Zuordnung lebte in router.js und war dort nicht importierbar; sie steht
 * seitdem in public/utils/friendly-error.ts und laeuft hier als Programm.
 * friendlyError selbst ist nach #1909 ohne Aufrufer geblieben und entfernt.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-friendly-error.js
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { isPrecachedSource } from './dist-build.js';
import { routerSource } from './page-files.js';

const load = () => import('../public/utils/friendly-error.ts');

// Der Test-Loader liefert fuer t(key) den Schluessel selbst.
function setOnline(onLine) {
  Object.defineProperty(globalThis, 'navigator', { value: { onLine }, configurable: true, writable: true });
}
beforeEach(() => setOnline(true));

test('eine Absage (403) bekommt den einen Satz der App', async () => {
  const { unhandledErrorSentence } = await load();
  assert.equal(unhandledErrorSentence({ status: 403, message: 'Admin access required.' }), 'common.errorNoPermission');
  assert.equal(unhandledErrorSentence({ status: 403, data: { error: 'Not authorized.' } }), 'common.errorNoPermission');
  // Ein Fehler, der die Antwort selbst traegt statt des Status.
  assert.equal(unhandledErrorSentence({ response: { status: 403 } }), 'common.errorNoPermission');
});

// #1640: api.js setzt anhand von `reason` den genaueren Satz - friendlyError hatte
// ihn bis dahin mit dem allgemeinen ueberschrieben.
test('eine Absage mit bekanntem Grund behaelt ihren genaueren Satz', async () => {
  const { unhandledErrorSentence, REFUSAL_MESSAGES } = await load();
  for (const [reason, key] of [
    ['module_read_only', 'settings.permReadOnlyBanner'],
    ['module_access_denied', 'common.errorModuleNoAccess'],
    ['task_locked', 'tasks.errorLocked'],
    ['recipe_mirrored', 'recipes.errorMirrored'],
    ['csrf_invalid', 'common.errorFormExpired'],
    ['cross_module_access', 'common.errorCrossModuleAccess'],
  ]) {
    assert.equal(REFUSAL_MESSAGES.get(reason), key);
    // So kommt der Fehler aus api.js: message und data.error tragen schon den Satz.
    assert.equal(unhandledErrorSentence({ status: 403, message: key, data: { error: key, code: 403, reason } }), key, reason);
    // Und so von einem Aufrufer, der den Rumpf des Servers unveraendert weiterreicht.
    assert.equal(unhandledErrorSentence({ status: 403, message: 'Server sentence.', data: { error: 'Server sentence.', reason } }), key, reason);
  }
});

test('ein unbekannter Grund reicht nie den Satz des Servers durch', async () => {
  const { unhandledErrorSentence } = await load();
  for (const reason of ['some_future_reason', '__proto__', 'constructor', 'toString', '', 7, null]) {
    const text = 'A sentence this client has never seen.';
    assert.equal(
      unhandledErrorSentence({ status: 403, message: text, data: { error: text, code: 403, reason } }),
      'common.errorNoPermission', String(reason),
    );
  }
  // Der Grund zaehlt nur an einer Absage: derselbe an einem anderen Status aendert nichts.
  assert.equal(unhandledErrorSentence({ status: 404, data: { reason: 'task_locked' } }), 'common.errorNotFound');
  assert.equal(unhandledErrorSentence({ status: 500, data: { reason: 'module_read_only' } }), 'common.errorServer');
});

test('den zweiten Wortlaut gibt es in keiner Sprache mehr, den einen in jeder', () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 26, `zu wenige Sprachdateien gelesen (${files.length})`);
  for (const name of files) {
    const { common } = JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
    assert.equal(common.errorForbidden, undefined, `${name}: common.errorForbidden steht noch da`);
    assert.equal(typeof common.errorNoPermission, 'string', `${name}: common.errorNoPermission fehlt`);
    // Der alte Satz riet zur Anmeldung - der eine tut es nicht.
    if (name === 'de.json') assert.doesNotMatch(common.errorNoPermission, /anmelden/i);
    if (name === 'en.json') assert.doesNotMatch(common.errorNoPermission, /sign in/i);
  }
});

test('offline geht vor: ohne Netz ist auch eine 403 keine Absage', async () => {
  const { unhandledErrorSentence } = await load();
  setOnline(false);
  assert.equal(unhandledErrorSentence({ status: 403 }), 'common.errorOffline');
  assert.equal(unhandledErrorSentence({ status: 0 }), 'common.errorOfflineMutation');
});

test('der Router nimmt die Zuordnung aus dem Modul und hat keine eigene', () => {
  const router = routerSource();
  assert.match(router, /import \{ unhandledErrorSentence \} from '\/utils\/friendly-error\.(?:js|ts)';/);
  assert.doesNotMatch(router, /function (?:friendlyError|unhandledErrorSentence)\(/, 'router.ts hat wieder eine eigene Zuordnung');
  assert.ok(isPrecachedSource('/utils/friendly-error.ts'), 'das Modul fehlt in der Shell-Liste des Service Workers (dist/sw.js)');
});

// ---------------------------------------------------------------------------
// #1909: der Server benennt den Fall, die App besitzt den Satz - auch jenseits
// der 403. Bis dahin endete friendlyError bei `err.data.error`, und die Seiten
// zeigten `err.data?.error ?? t(...)`: "Unbekannte Liste." in jeder Sprache.
// ---------------------------------------------------------------------------

// Wie der Fehler aus api.js kommt: `message` und `data.error` tragen den Text des Servers.
const answer = (status, error, reason) => Object.assign(new Error(error), {
  name: 'ApiError', status, data: { error, code: status, ...(reason === undefined ? {} : { reason }) },
});
const SERVER_TEXT = 'Ein Satz des Servers, den kein Nutzer lesen soll.';

// Ein Fall mit Zahlen (CASE_PARAMS) bekommt sie in der Antwort mit; der
// Test-Loader haengt sie als JSON an den Schluessel. `withParams` baut die
// Antwort so, wie der Server sie schickt, `sentenceOf` den erwarteten Satz.
const SAMPLE = { limit_mb: 5, limit_kb: 100, limit: 5000, min: 60, max: 43200, status: 404 };
const paramsFor = (names) => Object.fromEntries(names.map((name) => [name, SAMPLE[name]]));
function withParams(err, CASE_PARAMS) {
  const names = CASE_PARAMS.get(err.data.reason);
  if (names) err.data.params = paramsFor(names);
  return err;
}
const sentenceOf = (reason, key, CASE_PARAMS) => (
  CASE_PARAMS.has(reason) ? `${key}${JSON.stringify(paramsFor(CASE_PARAMS.get(reason)))}` : key
);

test('errorSentence: ein bekannter Fall bekommt seinen Satz, an jedem Status', async () => {
  const { errorSentence, CASE_MESSAGES, CASE_PARAMS } = await load();
  assert.ok(CASE_MESSAGES.size >= 7, `nur ${CASE_MESSAGES.size} Faelle gelesen`);
  for (const [reason, key] of CASE_MESSAGES) {
    const sentence = sentenceOf(reason, key, CASE_PARAMS);
    for (const status of [400, 404, 409, 502]) {
      assert.equal(errorSentence(withParams(answer(status, SERVER_TEXT, reason), CASE_PARAMS)), sentence, `${reason} @${status}`);
      // Der Satz der Stelle gilt nur fuer das Unbekannte.
      assert.equal(errorSentence(withParams(answer(status, SERVER_TEXT, reason), CASE_PARAMS), 'shopping.duplicateError'), sentence, reason);
    }
  }
  // Der Fall aus dem Issue, ausgeschrieben.
  assert.equal(errorSentence(answer(400, 'Unknown list.', 'shopping_list_not_found')), 'shopping.errorListGone');
  // Gleichzeitiges Bearbeiten (#2956, #2947): ein Satz der App, nicht der allgemeine.
  assert.equal(errorSentence(answer(409, SERVER_TEXT, 'calendar_series_changed'), 'calendar.saveError'), 'calendar.errorSeriesChanged');
  assert.equal(errorSentence(answer(409, SERVER_TEXT, 'caldav_account_changed'), 'settings.connectionFailed'), 'settings.caldavErrorAccountChanged');
  assert.equal(errorSentence(answer(409, 'Category already exists.', 'category_exists')), 'category.errorExists');
});

test('errorSentence: unbekannter oder fehlender Grund ergibt den allgemeinen Satz, nie den des Servers', async () => {
  const { errorSentence } = await load();
  for (const status of [400, 404, 409, 422, 500, 502]) {
    for (const reason of [undefined, 'some_future_reason', '__proto__', 'constructor', 'toString', '', 7, null, {}]) {
      const err = answer(status, SERVER_TEXT, reason);
      assert.equal(errorSentence(err), 'common.errorGeneric', `${status} ${String(reason)}`);
      assert.equal(errorSentence(err, 'shopping.sendListError'), 'shopping.sendListError', `${status} ${String(reason)}`);
    }
  }
  // Auch ohne Rumpf, ohne Status und bei einem Wurf der App: nie dessen Text.
  assert.equal(errorSentence(new Error(SERVER_TEXT)), 'common.errorGeneric');
  assert.equal(errorSentence({ data: { error: SERVER_TEXT } }), 'common.errorGeneric');
  assert.equal(errorSentence(undefined), 'common.errorGeneric');
  assert.equal(errorSentence(null, 'common.unknownError'), 'common.unknownError');
});

test('errorSentence: Absage, Offline und Restore sagen ihren eigenen Satz', async () => {
  const { errorSentence, REFUSAL_MESSAGES } = await load();
  for (const [reason, key] of REFUSAL_MESSAGES) {
    assert.equal(errorSentence(answer(403, SERVER_TEXT, reason)), key, reason);
  }
  // Eine Absage ohne Satz zu ihrem Grund: der eine allgemeine Satz der Absage.
  assert.equal(errorSentence(answer(403, SERVER_TEXT, 'display_account'), 'shopping.duplicateError'), 'common.errorNoPermission');
  assert.equal(errorSentence(answer(403, SERVER_TEXT)), 'common.errorNoPermission');
  assert.equal(errorSentence({ status: 0 }), 'common.errorOfflineMutation');
  assert.equal(errorSentence(answer(503, SERVER_TEXT, 'restore_in_progress')), 'common.errorRestoreInProgress');
  // Der Grund einer Absage zaehlt nur an einer Absage, der eines Falls nicht an ihr.
  assert.equal(errorSentence(answer(404, SERVER_TEXT, 'task_locked')), 'common.errorGeneric');
  assert.equal(errorSentence(answer(403, SERVER_TEXT, 'shopping_list_not_found')), 'common.errorNoPermission');
});

// 429 HAT EINEN EIGENEN SATZ (Critique 2026-10-16, Schritt 6). Vorher reichte
// friendlyError den Text der Bremse durch - "Too many requests. Please wait a
// moment." mitten in der deutschen Oberflaeche -, und errorSentence sagte den
// allgemeinen Satz, der verschweigt, dass Warten hilft. Ein Grund mit eigenem
// Satz (etwa install_rate_limited) bleibt bei diesem.
test('429: errorSentence und unhandledErrorSentence sagen common.errorRateLimited, nie den Text des Servers', async () => {
  const { unhandledErrorSentence, errorSentence, CASE_MESSAGES } = await load();
  for (const reason of [undefined, 'some_future_reason', '__proto__', 'constructor', '', 7, null, {}]) {
    const err = answer(429, 'Too many requests. Please wait a moment.', reason);
    assert.equal(unhandledErrorSentence(err), 'common.errorRateLimited', String(reason));
    assert.equal(errorSentence(err), 'common.errorRateLimited', String(reason));
    assert.equal(errorSentence(err, 'shopping.sendListError'), 'common.errorRateLimited', String(reason));
  }
  for (const [reason, key] of CASE_MESSAGES) {
    if (reason !== 'install_rate_limited' && reason !== 'gravatar_rate_limited') continue;
    assert.equal(errorSentence(answer(429, SERVER_TEXT, reason)), key, reason);
  }
});

// 413 HAT EINEN EIGENEN SATZ (#2973). Ein Reverse Proxy vor der App (nginx
// laesst ohne client_max_body_size nur 1 MB durch) antwortet mit HTML, der
// Rumpf ist dann `null`, und die Dokumente sagten "Unbekannter Fehler" - ohne
// Hinweis, dass die Datei zu gross fuer eine Stelle unterwegs war. Ein Grund
// mit eigenem Satz (etwa gravatar_too_large) bleibt bei diesem.
test('413: errorSentence und unhandledErrorSentence sagen common.errorTooLarge, auch ohne Rumpf', async () => {
  const { unhandledErrorSentence, errorSentence, errorSentenceWithDetail, CASE_MESSAGES } = await load();
  const proxy = Object.assign(new Error('HTTP 413'), { status: 413, data: null });
  assert.equal(errorSentence(proxy, 'common.unknownError'), 'common.errorTooLarge');
  assert.equal(unhandledErrorSentence(proxy), 'common.errorTooLarge');
  for (const reason of [undefined, 'some_future_reason', '__proto__', '']) {
    const err = answer(413, 'Request body too large (max. 5 MB per file).', reason);
    assert.equal(errorSentence(err, 'common.unknownError'), 'common.errorTooLarge', String(reason));
    assert.equal(errorSentenceWithDetail(err, 'settings.frame'), 'common.errorTooLarge', String(reason));
  }
  const gravatar = CASE_MESSAGES.get('gravatar_too_large');
  if (gravatar) assert.equal(errorSentence(answer(413, SERVER_TEXT, 'gravatar_too_large')), gravatar);
});

test('unhandledErrorSentence und errorSentence: ein bekannter Fall bekommt ueber beide denselben Satz', async () => {
  const { unhandledErrorSentence, errorSentence, CASE_MESSAGES, CASE_PARAMS, REFUSAL_MESSAGES } = await load();
  for (const [reason, key] of CASE_MESSAGES) {
    const sentence = sentenceOf(reason, key, CASE_PARAMS);
    for (const status of [400, 404, 409]) {
      const err = withParams(answer(status, SERVER_TEXT, reason), CASE_PARAMS);
      assert.equal(unhandledErrorSentence(err), sentence, `unhandledErrorSentence ${reason} @${status}`);
      assert.equal(errorSentence(err), sentence, `errorSentence ${reason} @${status}`);
    }
  }
  for (const [reason, key] of REFUSAL_MESSAGES) {
    const err = answer(403, SERVER_TEXT, reason);
    assert.equal(unhandledErrorSentence(err), key, reason);
    assert.equal(errorSentence(err), key, reason);
  }
  // Die Zuordnungen am Status gehen dem Text des Servers vor.
  assert.equal(unhandledErrorSentence(answer(403, SERVER_TEXT)), 'common.errorNoPermission');
  assert.equal(unhandledErrorSentence(answer(403, SERVER_TEXT, 'some_future_reason')), 'common.errorNoPermission');
  assert.equal(unhandledErrorSentence(answer(404, SERVER_TEXT)), 'common.errorNotFound');
  assert.equal(unhandledErrorSentence(answer(500, SERVER_TEXT)), 'common.errorServer');
  assert.equal(unhandledErrorSentence(answer(503, SERVER_TEXT, 'restore_in_progress')), 'common.errorRestoreInProgress');
});

test('jeder Fall hat seinen Satz in jeder Sprache, und der Server nennt ihn', () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  // Wer den Fall nennt: die Einkaufs-Routen, und fuer die Abfuhr Routen und
  // Dienste (die getypten Fehler und die Pruefungen der Domaene tragen den Grund
  // dort als letztes Argument). Dass eine ECHTE Antwort ihn traegt, misst
  // test:waste-routes je Grund.
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const wasteServer = [
    ...readdirSync(new URL('../server/routes/waste/', import.meta.url)).map((name) => `../server/routes/waste/${name}`),
    ...readdirSync(new URL('../server/services/', import.meta.url)).filter((name) => name.startsWith('waste-')).map((name) => `../server/services/${name}`),
  ].map(read).join('\n');
  // Ein Grund steht dort als `reason: '...'` oder als Argument eines getypten
  // Fehlers (danach `)` oder die Zahlen des Falls). Die Importgrenzen nennen
  // ihn ueber ihren eigenen Code: der Store baut `waste_import_<code>` daraus.
  const importCodes = [...read('../server/services/waste-import.js').matchAll(/new WasteImportError\([^\n]*?,\s*'([a-z_]+)'\s*[,)]/g)]
    .map((m) => `reason: 'waste_import_${m[1]}'`).join('\n');
  // Die Gesundheit nennt ihre Faelle in den Routen selbst; dass eine ECHTE
  // Antwort sie traegt, misst test:health-errors.
  // Der Einkauf, seit S7 ein Ordner mit einem Router.
  const shoppingServer = readdirSync(new URL('../server/routes/shopping/', import.meta.url))
    .map((name) => read(`../server/routes/shopping/${name}`)).join('\n');
  const healthServer = readdirSync(new URL('../server/routes/health/', import.meta.url))
    .map((name) => read(`../server/routes/health/${name}`)).join('\n');
  // Die Dokumente ebenso, dazu Verknuepfen und Senden an ein DMS; dass eine
  // ECHTE Antwort sie traegt, misst test:documents-errors.
  const documentsServer = [
    ...readdirSync(new URL('../server/routes/documents/', import.meta.url)).map((name) => `../server/routes/documents/${name}`),
    '../server/routes/dms.js',
  ].map(read).join('\n');
  // Die Rezepte ebenso, dazu das Einplanen eines Rezepts in den Essensplan;
  // dass eine ECHTE Antwort sie traegt, misst test:recipes-errors.
  const recipesServer = ['../server/routes/recipes.js', '../server/routes/meals.js'].map(read).join('\n');
  // Die Abos ebenso; dass eine ECHTE Antwort sie traegt, misst
  // test:subscriptions-errors, bei den frueheren Zahlungen (#1056)
  // test:subscription-history.
  const subscriptionsServer = ['../server/routes/subscriptions.js', '../server/routes/subscription-helpers.ts', '../server/routes/subscription-history.ts']
    .map(read).join('\n');
  // Inventar, Notizen, Kontakte und Geburtstage ebenso (dazu die Dienste, die
  // den Grund an ihre Route zurueckgeben); dass eine ECHTE Antwort ihn traegt,
  // misst test:inventory-notes-errors.
  const restServer = [
    ...readdirSync(new URL('../server/routes/inventory/', import.meta.url)).map((name) => `../server/routes/inventory/${name}`),
    '../server/routes/notes.js', '../server/services/note-categories.js',
    '../server/routes/contacts.js', '../server/routes/birthdays.js',
    // Aufgaben (#1909); die echte Antwort misst test:tasks-errors, Teilaufgabe
    // und Kommentar test:task-detail-errors.
    ...readdirSync(new URL('../server/routes/tasks/', import.meta.url)).map((name) => `../server/routes/tasks/${name}`),
    // Dienstplan (#1909); die echte Antwort misst test:task-detail-errors.
    '../server/routes/schedule.js', '../server/routes/schedule-extras.js',
    // Haushaltshilfe und Belohnungen (#1909); die echte Antwort messen
    // test:housekeeping-routes und test:rewards-routes.
    ...readdirSync(new URL('../server/routes/housekeeping/', import.meta.url)).map((name) => `../server/routes/housekeeping/${name}`),
    '../server/routes/rewards.js',
    // Routines (#1713): the service holds the refusal; measured in
    // test:task-routines.
    '../server/services/routines.ts',
    // Schnellzugriffe (#1909); die echte Antwort misst test:quick-links.
    '../server/routes/quick-links.js',
    // Rezeptdienste in den Kuechen-Einstellungen (#1909); die echte Antwort
    // misst test:recipe-provider-routes.
    '../server/routes/recipe-providers.js',
    // Benachrichtigungskanaele: ein Ziel im privaten Netz beim Speichern und
    // beim Testversand (#2837); die echte Antwort misst test:notifications.
    '../server/routes/notifications.js',
    // Der Fall eines gescheiterten Abgleichs (#1909, Migration 255); gespeichert
    // und ausgeliefert misst ihn test:recipe-provider-routes, je Klasse
    // test:recipe-provider-adapter am echten Server.
    '../server/services/recipe-providers/failure.js',
    // Vorrat (#1448): ein Produkt, das wieder Chargen hat, bleibt; die echte
    // Antwort misst test:pantry-routes.
    '../server/routes/pantry.js',
    // Kalender-Verwaltung (#1909); die echte Antwort misst
    // test:calendar-local-calendars.
    '../server/routes/calendar/local-calendars.js', '../server/services/local-calendars.js',
    // Termine speichern, zuruecksetzen, loeschen (#1909); die echte Antwort
    // misst test:calendar-routes.
    ...readdirSync(new URL('../server/routes/calendar/crud/', import.meta.url)).map((name) => `../server/routes/calendar/crud/${name}`),
    // Immich-Bildschirmschoner in den Admin-Einstellungen (#1909); die echte
    // Antwort misst test:screensaver.
    '../server/routes/screensaver.js',
    // Personen einer Sync-Quelle oder eines Imports (#1897, #1221, #1940): die
    // eine Pruefung steht im Dienst, die Erinnerungsliste in ihrer Route; die
    // echte Antwort misst test:sync-default-assignees.
    '../server/services/default-assignees.js', '../server/routes/calendar/caldav.js',
    // Wie der letzte Lauf eines CalDAV-Kontos ausging (#3530), in der 200-Antwort;
    // die echte Antwort misst test:caldav.
    '../server/services/caldav-outcome.js',
    // Toasts der Einstellungen (#1909). Abo-Quelle und Stichwort misst
    // test:sync-default-assignees bzw. test:tasks-errors, Outlook
    // test:calendar-routes, Mitglied entfernen test:user-deactivation.
    '../server/routes/calendar/subscriptions.js', '../server/routes/calendar/outlook.js',
    // Seit Abschnitt G stehen die SSO-only-Absagen in server/auth/users-shared.ts.
    '../server/auth/users-shared.ts',
    // Die Absagen von Anmeldung, Einrichtung, Reset, Einladungen und OIDC
    // stehen seit G4 in den Routenmodulen, die von Passkeys, Zwei-Faktor,
    // Geraeten und API-Tokens seit G5.
    '../server/auth/routes/login.ts', '../server/auth/routes/reset.ts',
    '../server/auth/routes/invites.ts', '../server/auth/routes/oidc.ts',
    '../server/auth/routes/passkeys.ts', '../server/auth/routes/two-factor.ts',
    '../server/auth/routes/devices.ts', '../server/auth/routes/api-tokens.ts',
    // Kontenverwaltung und eigenes Konto seit G6.
    '../server/auth/routes/users.ts', '../server/auth/routes/profile.ts',
    // Seite Wandtablets (#1909); die echte Antwort misst test:display-account.
    '../server/routes/displays.js',
    // Kalender-Sync und Kalender-Abos (#1909); die echte Antwort misst
    // test:sync-form-errors.
    '../server/routes/calendar/apple.js',
    // Haushaltweite Einstellungen (#1909).
    '../server/routes/preferences.js',
    // Die Webhook-Adresse der Einkaufsliste (#2502, #2509-Review: eigene
    // Route ausserhalb von /preferences) wird dort abgewiesen und benennt
    // ihren Fall; die echte Antwort misst test:shopping-webhook.
    '../server/routes/shopping/catalog.ts',
    // Kategorien des Budgets im Kategorie-Verwalter (#1909); die echte Antwort
    // misst test:budget-categories-routes.
    '../server/routes/budget/categories.js',
    // Ein fremder Server hat abgelehnt oder war nicht erreichbar (Phase 0,
    // Abschnitt H): die Klasse bestimmt remoteFailure, je Klasse misst sie
    // test:http, die echte Antwort test:caldav-http-refusals.
    '../server/utils/http.js',
    // A WebDAV backup route failed on this server (#2622); the real answer
    // measures test:backup-routes.
    '../server/routes/backup.js',
    // A kitchen handover whose undo would not fit into one request (#2810,
    // follow-up 5b): the answer is built in the service; the real answers
    // measure test:shopping-routes, test:meals-routes and test:recipes-routes.
    '../server/services/kitchen-handover.js',
    // Generic schema.org JSON-LD recipe URL importer (#1890); the real answers
    // measure test/test-recipe-url-import.js.
    '../server/services/recipe-url-import.js',
    // A changed occurrence of a synced series (#3760): refused where the
    // deletion is queued; the real answer measures test:synced-series-object.
    '../server/services/calendar-outbound/queue.js',
  ].map(read).join('\n')
    .replace(/RecipeUrlImportError\([^)]*?,\s*\d+,\s*'([a-z_]+)'/g, "reason: '$1'")
    .replace(/NoteCategoryInputError\([^)]*?,\s*\d+,\s*'([a-z_]+)'\)/g, "reason: '$1'")
    // A reason the request schema names (`x-reason`, #2810): since group 2A
    // step (b) the address checks of the recipe providers stand only there.
    // The real answer, with `fields`, measures test:recipe-provider-routes.
    + `\n${read('../server/openapi/paths/recipeproviders.js').replace(/'x-reason': (?:\{ [a-zA-Z]+: )?'([a-z_]+)'/g, "reason: '$1'")}`
    // A CalendarOccurrenceError carries its reason as `code`, and
    // sendCalendarOccurrenceError sends it as `reason` (#2956); the real
    // answer measures test:calendar-routes.
    + `\n${read('../server/routes/calendar/crud/core.ts').replace(/code: '(calendar_series_changed)'/g, "reason: '$1'")}`
    // Since group 4 step (b) the bounds and the time of a waste reminder
    // setting are refused by the schema only; the real answer, with `fields`,
    // measures test:waste-schedule-answers.
    + `\n${read('../server/openapi/waste-inputs.js').replace(/'x-reason': (?:\{ [a-zA-Z]+: )?'([a-z_]+)'/g, "reason: '$1'")}`;
  const routes = `${shoppingServer}\n${healthServer}\n${documentsServer}\n${recipesServer}\n${subscriptionsServer}\n${restServer}\n${wasteServer.replace(/,\s*'([a-z_]+)'\s*[),]/g, ", reason: '$1')")}\n${importCodes}`;
  return load().then(({ CASE_MESSAGES, REFUSAL_MESSAGES }) => {
    for (const [reason, key] of CASE_MESSAGES) {
      assert.equal(REFUSAL_MESSAGES.has(reason), false, `${reason} steht in beiden Listen`);
      assert.ok(routes.includes(`reason: '${reason}'`), `${reason}: kein Server nennt diesen Fall`);
      const [section, leaf] = key.split('.');
      for (const name of files) {
        const text = JSON.parse(readFileSync(new URL(name, dir), 'utf8'))[section]?.[leaf];
        assert.equal(typeof text, 'string', `${name}: ${key} fehlt`);
        assert.doesNotMatch(text, /[\u2013\u2014]/, `${name}: ${key} traegt einen Gedankenstrich`);
      }
    }
  });
});

// #1909: die Gruende, bei denen die Seite selbst nachlaedt. Eine Allowlist -
// und sie haelt mit CASE_MESSAGES Schritt, in beide Richtungen.
test('isGone: nur die bekannten "gibt es nicht mehr"-Gruende, nie der blanke Status', async () => {
  const { isGone, GONE_REASONS, CASE_MESSAGES } = await load();
  assert.deepEqual([...GONE_REASONS].sort(), [
    'shopping_category_not_found', 'shopping_item_not_found', 'shopping_list_not_found', 'shopping_store_not_found',
    'waste_mapping_not_found', 'waste_occurrence_not_found', 'waste_override_not_found', 'waste_pickup_not_found',
    'waste_schedule_not_found', 'waste_selected_type_not_found', 'waste_source_not_found', 'waste_type_not_found',
    'health_vital_not_found', 'health_medication_not_found', 'health_schedule_not_found', 'health_dose_not_found',
    'health_lab_report_not_found', 'health_lab_result_not_found', 'health_activity_not_found',
    'health_prevention_type_not_found', 'health_prevention_selected_type_not_found', 'health_prevention_record_not_found',
    'health_nutrition_entry_not_found', 'health_cycle_period_not_found', 'health_cycle_log_not_found',
    'documents_folder_not_found', 'documents_selected_folder_not_found', 'documents_document_not_found',
    'dms_account_not_found', 'dms_document_not_found',
    'recipes_recipe_not_found', 'recipes_ingredient_not_found', 'recipes_selected_pantry_item_not_found',
    'pantry_target_not_found',
    'meals_selected_recipe_not_found',
    'subscriptions_subscription_not_found', 'subscriptions_category_not_found', 'subscriptions_payment_method_not_found',
    'subscriptions_selected_category_not_found', 'subscriptions_selected_payment_method_not_found',
    'subscriptions_account_not_found',
    'inventory_item_not_found', 'inventory_tracked_date_not_found', 'inventory_selected_location_not_found',
    'inventory_booking_not_found', 'notes_note_not_found', 'notes_selected_category_not_found',
    'contacts_contact_not_found', 'birthdays_birthday_not_found', 'birthdays_selected_contact_not_found',
    'contacts_selected_category_not_found', 'inventory_location_not_found', 'inventory_category_not_found',
    // Der Kategorie-Verwalter der uebrigen Module (#1909).
    'budget_category_not_found', 'budget_subcategory_not_found', 'tasks_category_not_found',
    'contacts_category_not_found', 'notes_category_not_found', 'pantry_location_not_found',
    'tasks_task_not_found', 'tasks_parent_not_found', 'tasks_comment_not_found', 'tasks_tag_not_found', 'task_template_not_found',
    'calendar_subscription_not_found', 'members_member_not_found',
    'schedule_shift_type_not_found', 'schedule_custom_field_not_found', 'schedule_pattern_not_found',
    'schedule_override_not_found', 'schedule_extra_shift_not_found',
    'schedule_selected_shift_type_not_found', 'schedule_selected_custom_field_not_found',
    'housekeeping_worker_not_found', 'housekeeping_visit_not_found', 'housekeeping_task_not_found',
    'housekeeping_open_session_not_found',
    'rewards_reward_not_found', 'rewards_redemption_not_found',
    'rewards_money_account_not_found', 'rewards_money_plan_not_found',
    'quick_links_link_not_found',
    'recipe_providers_account_not_found',
    'calendar_calendar_not_found', 'calendar_event_not_found', 'calendar_comment_not_found',
    'calendar_selected_calendar_not_found',
    'caldav_account_not_found', 'outlook_account_not_found',
    'displays_display_not_found', 'displays_device_not_found',
  ].sort());
  for (const reason of GONE_REASONS) {
    assert.ok(CASE_MESSAGES.has(reason), `${reason}: ohne Satz`);
    for (const status of [400, 404]) assert.equal(isGone(answer(status, SERVER_TEXT, reason)), true, `${reason} @${status}`);
    // Der Grund einer Absage zaehlt nur an einer Absage.
    assert.equal(isGone(answer(403, SERVER_TEXT, reason)), false, `${reason} @403`);
    assert.equal(isGone({ response: { status: 403 }, data: { reason } }), false);
  }
  // Jeder Fall, der "nicht gefunden" heisst, laedt nach - ein neuer, der hier
  // fehlt, liesse den Nutzer mit einem veralteten Stand und ohne Rat zurueck.
  for (const reason of CASE_MESSAGES.keys()) {
    assert.equal(GONE_REASONS.has(reason), reason.endsWith('_not_found'), reason);
  }
  for (const err of [
    answer(404, SERVER_TEXT), answer(404, SERVER_TEXT, 'some_future_not_found'), answer(404, SERVER_TEXT, '__proto__'),
    answer(409, SERVER_TEXT, 'shopping_store_exists'), answer(500, SERVER_TEXT), { status: 0 },
    new Error('shopping_item_not_found'), undefined, null,
  ]) {
    assert.equal(isGone(err), false);
  }
});

// #1909: loeschen, was schon geloescht ist, ist erledigt - aber nur mit dem
// Grund des Dings selbst.
test('isAlreadyDeleted: nur der genannte Grund, nie ein anderer, nie der blanke Status, nie eine Absage', async () => {
  const { isAlreadyDeleted, GONE_REASONS } = await load();
  for (const reason of GONE_REASONS) {
    assert.equal(isAlreadyDeleted(answer(404, SERVER_TEXT, reason), reason), true, reason);
    assert.equal(isAlreadyDeleted(answer(403, SERVER_TEXT, reason), reason), false, `${reason} @403`);
    for (const other of GONE_REASONS) {
      if (other !== reason) assert.equal(isAlreadyDeleted(answer(404, SERVER_TEXT, other), reason), false, `${other} ist nicht ${reason}`);
    }
  }
  // Ein Grund ausserhalb der Allowlist zaehlt auch dann nicht, wenn der Aufrufer ihn nennt.
  assert.equal(isAlreadyDeleted(answer(404, SERVER_TEXT, 'some_future_not_found'), 'some_future_not_found'), false);
  for (const err of [
    answer(404, SERVER_TEXT), answer(500, SERVER_TEXT), { status: 0 }, new Error('shopping_item_not_found'), undefined, null,
  ]) {
    assert.equal(isAlreadyDeleted(err, 'shopping_item_not_found'), false);
  }
  assert.equal(isAlreadyDeleted(answer(404, SERVER_TEXT), undefined), false, 'ohne Grund auf beiden Seiten');
});

// EIN RAT IN EINER FEHLERMELDUNG IST CODE (#1909): wo die Seite selbst
// nachlaedt, darf der Satz nicht mehr dazu raten. Gemessen wird die Regel,
// nicht eine Schreibweise von "neu laden" in 26 Sprachen: der Satz ist EINE
// Aussage - ein Satzende, und es steht am Schluss, kein angehaengter Teilsatz.
// Die alte Fassung war in jeder Sprache "Aussage. Rat." (zh: "Aussage, Rat.").
test('ein Fall, bei dem die Seite selbst nachlaedt, sagt in jeder Sprache nur, was passiert ist', async () => {
  const { GONE_REASONS, CASE_MESSAGES } = await load();
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 26);
  let checked = 0;
  for (const reason of GONE_REASONS) {
    const [section, leaf] = CASE_MESSAGES.get(reason).split('.');
    for (const name of files) {
      const text = JSON.parse(readFileSync(new URL(name, dir), 'utf8'))[section][leaf];
      const ends = text.match(/[.!?\u3002\u0964\u061F\uFF01\uFF1F]/g) ?? [];
      assert.equal(ends.length, 1, `${name}: ${section}.${leaf} ist mehr als ein Satz: ${text}`);
      assert.match(text, /[.\u3002\u0964]$/, `${name}: ${section}.${leaf} endet nicht mit seinem Satzende`);
      assert.doesNotMatch(text, /[,;:\u3001\uFF0C\uFF1B\uFF1A\u060C\u061B]/, `${name}: ${section}.${leaf} haengt einen Teilsatz an: ${text}`);
      checked += 1;
    }
  }
  assert.equal(checked, GONE_REASONS.size * files.length);
});

// #1909, Abfuhr: zwei Saetze nennen eine Grenze als Zahl, weil der Fehler sie
// nicht strukturiert mitgibt. Die Zahl im Satz ist damit eine zweite Fassung
// der Grenze am Server - sie steht hier gegen dessen Konstanten, in jeder
// Sprache und in westlichen Ziffern.
test('die Grenzen in den Abfuhr-Saetzen sind die des Servers', async () => {
  const { WEEKLY_INTERVAL_MAX, MONTHLY_INTERVAL_MAX } = await import('../server/services/waste-domain.js');
  // The bounds live in waste-fields.js since #2810 (read by the handler and the OpenAPI document).
  const reminders = readFileSync(new URL('../server/services/waste-fields.js', import.meta.url), 'utf8');
  const bound = (name) => Number(reminders.match(new RegExp(`export const ${name} = (\\d+);`))[1]);
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 26);
  const numbers = (text) => (text.match(/\d+/g) ?? []).map(Number);
  for (const name of files) {
    const waste = JSON.parse(readFileSync(new URL(name, dir), 'utf8')).waste;
    assert.deepEqual(numbers(waste.errorScheduleInterval), [1, WEEKLY_INTERVAL_MAX, 1, MONTHLY_INTERVAL_MAX], `${name}: errorScheduleInterval`);
    assert.deepEqual(numbers(waste.errorScheduleMonthDay), [1, 31], `${name}: errorScheduleMonthDay`);
    assert.deepEqual(numbers(waste.errorReminderOffset), [bound('MIN_OFFSET_DAYS'), bound('MAX_OFFSET_DAYS')], `${name}: errorReminderOffset`);
  }
});

// ---------------------------------------------------------------------------
// #1909, Zahlen im Satz: wo die Ursache eine Zahl traegt (Grenze in MB, Anzahl,
// Status der Gegenstelle), gibt der Server sie strukturiert mit (`params`), und
// der Satz setzt sie ein. Aus der Antwort kommt NUR, was CASE_PARAMS fuer den
// Fall freigibt, und nur als ganze Zahl.
// ---------------------------------------------------------------------------

const withData = (reason, params, extra = {}) => Object.assign(new Error(SERVER_TEXT), {
  name: 'ApiError', status: 400, data: { error: SERVER_TEXT, code: 400, reason, ...(params === undefined ? {} : { params }), ...extra },
});

test('errorSentence: die Zahl der Ursache kommt in den Satz, und nur die freigegebene', async () => {
  const { errorSentence, unhandledErrorSentence } = await load();
  assert.equal(errorSentence(withData('waste_import_file_too_large', { limit_mb: 12 })), 'waste.errorImportTooLarge{"limit_mb":12}');
  assert.equal(errorSentence(withData('waste_source_interval_invalid', { min: 60, max: 43200 })), 'waste.errorSourceInterval{"min":60,"max":43200}');
  assert.equal(errorSentence(withData('waste_source_fetch_http_status', { status: 404 })), 'waste.errorSourceFetchStatus{"status":404}');
  assert.equal(errorSentence(withData('waste_import_event_cap_exceeded', { limit: 0 })), 'waste.errorImportTooManyEvents{"limit":0}', 'die Null ist eine Zahl');

  // Was der Server sonst mitschickt, kommt nicht in den Satz: weder ein
  // weiteres Feld in `params` noch eines daneben, auch nicht unter dem Namen
  // eines Platzhalters.
  const noisy = withData('waste_import_file_too_large',
    { limit_mb: 5, limit: 99, name: '<img src=x>', error: SERVER_TEXT, __proto__: { status: 1 } }, { limit_mb: 77, status: 500 });
  assert.equal(errorSentence(noisy), 'waste.errorImportTooLarge{"limit_mb":5}');
  assert.equal(unhandledErrorSentence(noisy), 'waste.errorImportTooLarge{"limit_mb":5}', 'der Fehlerbildschirm sagt dasselbe');

  // Ein Fall OHNE Zahlen setzt nie etwas ein, auch wenn die Antwort welche traegt.
  assert.equal(errorSentence(withData('waste_source_fetch_blocked', { status: 404, limit_mb: 5 })), 'waste.errorSourceFetchBlocked');
  assert.equal(errorSentence(withData('shopping_list_not_found', { name: 'x' })), 'shopping.errorListGone');
});

test('errorSentence: fehlt die Zahl oder ist sie keine, gilt der allgemeine Satz der Stelle - nie ein Satz mit Luecke, nie der Text des Servers', async () => {
  const { errorSentence, unhandledErrorSentence } = await load();
  const inherited = Object.create({ limit_mb: 5 });
  for (const params of [
    undefined, null, {}, [], [5], 'limit_mb', 5, { limit: 5 }, inherited,
    { limit_mb: '5' }, { limit_mb: '<b>5</b>' }, { limit_mb: 5.5 }, { limit_mb: -1 }, { limit_mb: NaN }, { limit_mb: Infinity },
    { limit_mb: 1e12 }, { limit_mb: null }, { limit_mb: true }, { limit_mb: { valueOf: () => 5 } }, { limit_mb: [5] },
  ]) {
    const err = withData('waste_import_file_too_large', params);
    assert.equal(errorSentence(err), 'common.errorGeneric', JSON.stringify(params));
    assert.equal(errorSentence(err, 'common.unknownError'), 'common.unknownError', JSON.stringify(params));
  }
  // Von zwei Zahlen fehlt eine: kein halber Satz.
  assert.equal(errorSentence(withData('waste_source_interval_invalid', { min: 60 })), 'common.errorGeneric');
  assert.equal(errorSentence(withData('waste_source_interval_invalid', { min: 60, max: 'viel' })), 'common.errorGeneric');
  // Der Fehlerbildschirm faellt dann auf den unerwarteten Fehler, nie auf den Text des Servers.
  assert.equal(unhandledErrorSentence(withData('waste_import_file_too_large', {})), 'common.unexpectedError');
});

test('errorSentence: eine Absage und Offline setzen keine Zahlen ein, auch mit einem Grund aus CASE_PARAMS', async () => {
  const { errorSentence } = await load();
  const refused = withData('waste_import_file_too_large', { limit_mb: 5 });
  refused.status = 403;
  assert.equal(errorSentence(refused), 'common.errorNoPermission');
  const offline = withData('waste_import_file_too_large', { limit_mb: 5 });
  offline.status = 0;
  assert.equal(errorSentence(offline), 'common.errorOfflineMutation');
});

test('CASE_PARAMS: jeder Eintrag gehoert zu einem Fall, kein Name waehlt die Pluralform, und der Server schickt genau diese Namen', async () => {
  const { CASE_PARAMS, CASE_MESSAGES } = await load();
  assert.ok(CASE_PARAMS.size >= 7);
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const server = ['../server/services/waste-import.js', '../server/services/waste-url-source.js', '../server/routes/waste/sources.js',
    '../server/routes/health/cycle.js', ...readdirSync(new URL('../server/routes/documents/', import.meta.url)).map((name) => `../server/routes/documents/${name}`), '../server/routes/contacts.js',
    '../server/routes/screensaver.js'].map(read).join('\n');
  for (const [reason, names] of CASE_PARAMS) {
    assert.ok(CASE_MESSAGES.has(reason), `${reason}: Zahlen ohne Satz`);
    assert.ok(Array.isArray(names) && names.length > 0, reason);
    for (const name of names) {
      assert.match(name, /^[a-z_]+$/, `${reason}: ${name}`);
      assert.notEqual(name, 'count', `${reason}: \`count\` waehlt in t() die Pluralform`);
      // Der Name steht am Server als Feld eines `params`-Objekts (`{ limit_mb: ...`,
      // `{ status: ...`, `{ min: ..., max: ...`). Dass eine ECHTE Antwort ihn
      // traegt, misst test:waste-routes und test:health-errors je Grund.
      assert.match(server, new RegExp(`[{,]\\s*${name}:`), `${reason}: kein Server schickt ${name}`);
    }
  }
});

// Der Satz und die Liste muessen dieselben Namen tragen, in JEDER Sprache: ein
// Platzhalter, den CASE_PARAMS nicht freigibt, bliebe als `{{name}}` stehen;
// ein freigegebener, den der Satz nicht nennt, verschwiege die Zahl.
test('die Platzhalter jedes Satzes sind in jeder Sprache genau die freigegebenen Zahlen', async () => {
  const { CASE_PARAMS, CASE_MESSAGES } = await load();
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 26);
  let checked = 0;
  for (const name of files) {
    const locale = JSON.parse(readFileSync(new URL(name, dir), 'utf8'));
    for (const [reason, key] of CASE_MESSAGES) {
      const [section, leaf] = key.split('.');
      const text = locale[section][leaf];
      const used = [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
      assert.deepEqual(used, [...(CASE_PARAMS.get(reason) ?? [])].sort(), `${name}: ${key} (${reason})`);
      // Die Zahl kommt vom Server, nie ein zweites Mal als Ziffern im Satz -
      // ausser in den Saetzen aus Scheibe A, die test 'die Grenzen in den
      // Abfuhr-Saetzen' gegen die Konstanten haelt.
      if (CASE_PARAMS.has(reason)) assert.doesNotMatch(text.replace(/\{\{\w+\}\}/g, ''), /\d/, `${name}: ${key} nennt eine Zahl neben dem Platzhalter`);
      checked += 1;
    }
  }
  assert.equal(checked, files.length * CASE_MESSAGES.size);
});

// DER SATZ DER STELLE DARF SEIN OBJEKT NENNEN (Critique R21, D15): ein
// zurueckgerollter Haken sagt, welcher Artikel wieder offen steht. Ein
// bekannter Fall behaelt seinen eigenen Satz; ohne Werte bleibt alles wie bisher.
test('errorSentence: der Satz der Stelle bekommt seine Werte, ein bekannter Fall bleibt seiner (Critique R21)', async () => {
  const { errorSentence } = await load();
  const unbekannt = Object.assign(new Error('Server sentence.'), { status: 500, data: { error: 'Server sentence.' } });
  assert.equal(errorSentence(unbekannt, 'common.errorCheckRolledBack', { name: 'Milch' }), 'common.errorCheckRolledBack{"name":"Milch"}');
  assert.equal(errorSentence(unbekannt, 'common.errorCheckRolledBack'), 'common.errorCheckRolledBack', 'ohne Werte wie bisher');
  assert.equal(errorSentence(Object.assign(new Error('x'), { status: 0 }), 'common.errorCheckRolledBack', { name: 'Milch' }),
    'common.errorOfflineMutation', 'offline sagt seinen eigenen Satz');
});

// DIE AUSNAHME VON errorSentence (#1909): die Antwort eines fremden Dienstes
// bleibt fuer den Admin lesbar, aber nur im uebersetzten Rahmen. Der Test-Loader
// haengt die Werte an den Schluessel.
test('errorSentenceWithDetail: der Text des Servers nur im Rahmen, und nur als Antwort des Dienstes', async () => {
  const { errorSentenceWithDetail } = await load();
  const FRAME = 'settings.connectionFailedDetail';
  const rejected = answer(400, '401 Unauthorized');
  rejected.data.error = '401 Unauthorized';
  const sentence = errorSentenceWithDetail(rejected, FRAME);
  assert.match(sentence, /^settings\.connectionFailedDetail/);
  assert.match(sentence, /401 Unauthorized/);

  // A case with its own sentence keeps it when no class comes along, whatever
  // `error` says (#2622); with a class in `detail` the class is framed.
  const storage = answer(502, 'WebDAV 507', 'documents_storage_failed');
  storage.data.error = 'WebDAV 507';
  assert.equal(errorSentenceWithDetail(storage, FRAME), 'documents.errorStorageFailed');
  storage.data.detail = 'HTTP 507';
  assert.match(errorSentenceWithDetail(storage, FRAME), /HTTP 507/);
  delete storage.data.detail;
  storage.data.error = '';
  assert.equal(errorSentenceWithDetail(storage, FRAME), 'documents.errorStorageFailed');

  // Nichts Konkretes: der Satz der Stelle, nie ein leerer Rahmen.
  for (const data of [{ error: 'Internal server error.' }, { error: '   ' }, { error: 42 }, {}, undefined]) {
    const empty = Object.assign(new Error('raw'), { status: 500, data });
    assert.equal(errorSentenceWithDetail(empty, FRAME, 'settings.caldavSyncFailed'), 'settings.caldavSyncFailed');
    assert.equal(errorSentenceWithDetail(empty, FRAME), 'common.errorGeneric');
  }

  // Das sind keine Antworten des Dienstes.
  assert.equal(errorSentenceWithDetail(answer(403, 'Admin access required.'), FRAME), 'common.errorNoPermission');
  assert.equal(errorSentenceWithDetail(answer(429, 'Too many requests.'), FRAME), 'common.errorRateLimited');
  assert.equal(errorSentenceWithDetail(Object.assign(new Error('x'), { status: 0 }), FRAME), 'common.errorOfflineMutation');
  assert.equal(errorSentenceWithDetail({ status: 503, data: { error: 'offline' } }, FRAME), 'common.errorOffline');
});

// Phase 0, Abschnitt H: ein fremder Dienst kommt als Klasse (`detail`) und mit
// einem festen englischen Satz in `error`. Im Rahmen steht die Klasse, nie der
// englische Satz; ohne Klasse sagt der `remote_*`-Grund seinen eigenen Satz.
test('errorSentenceWithDetail: die Klasse eines fremden Dienstes im Rahmen, nie der englische Satz', async () => {
  const { errorSentenceWithDetail, errorSentence } = await load();
  const FRAME = 'settings.connectionFailedDetail';
  const ENGLISH = 'The CalDAV server refused the request or could not be reached.';
  const remote = (reason, detail, params) => Object.assign(answer(502, ENGLISH, reason), {}, {
    data: { error: ENGLISH, code: 502, reason, ...(detail === undefined ? {} : { detail }), ...(params ? { params } : {}) },
  });
  for (const [reason, detail] of [
    ['remote_auth_failed', 'HTTP 401'], ['remote_unreachable', 'ECONNREFUSED'], ['remote_unreachable', 'timeout'],
    ['remote_unreachable', 'blocked'], ['remote_http_status', 'HTTP 503'],
  ]) {
    const sentence = errorSentenceWithDetail(remote(reason, detail, reason === 'remote_http_status' ? { status: 503 } : undefined), FRAME);
    assert.match(sentence, /^settings\.connectionFailedDetail/, `${reason}: im Rahmen`);
    assert.ok(sentence.includes(detail), `${reason}: die Klasse steht drin`);
    assert.ok(!sentence.includes('CalDAV server'), `${reason}: nie der englische Satz`);
  }
  // Ein Server, der auf http fuehrt, HAT geantwortet: nie das nackte Wort, nie "nicht erreichbar".
  const refused = remote('remote_redirect_refused', 'redirect');
  assert.equal(errorSentence(refused), 'settings.remoteErrorRedirect');
  assert.match(errorSentenceWithDetail(refused, FRAME), /^settings\.connectionFailedDetail.*settings\.remoteErrorRedirect/);
  // Ohne Klasse: der Satz des Grundes, nie der englische Satz im Rahmen.
  assert.equal(errorSentenceWithDetail(remote('remote_failed'), FRAME), 'settings.remoteErrorFailed');
  assert.equal(errorSentenceWithDetail(remote('remote_auth_failed'), FRAME), 'settings.remoteErrorAuthFailed');
  // Freier Text in `detail` ist keine Klasse und kommt nicht in den Rahmen.
  const smuggled = remote('remote_unreachable', 'connect ECONNREFUSED 10.0.0.5:8443');
  assert.equal(errorSentenceWithDetail(smuggled, FRAME), 'settings.remoteErrorUnreachable');
  // Die Stellen ohne Angabe sagen den Satz des Grundes, der Status als Zahl.
  assert.match(errorSentence(remote('remote_http_status', 'HTTP 503', { status: 503 })), /^settings\.remoteErrorStatus/);
  assert.equal(errorSentence(remote('remote_unreachable', 'ECONNREFUSED')), 'settings.remoteErrorUnreachable');
});

// #2622: since section H the server sends fixed English sentences in `error`
// ("The document storage refused the request or could not be reached.",
// "WebDAV upload failed."). A case the app knows says its translated sentence;
// the English one never lands in the translated frame.
test('errorSentenceWithDetail: a known case without a class says its sentence, never the fixed English one (#2622)', async () => {
  const { errorSentenceWithDetail } = await load();
  const FRAME = 'settings.documentStorageTestFailed';
  const fixed = (status, error, reason) => answer(status, error, reason);
  assert.equal(
    errorSentenceWithDetail(fixed(502, 'The document storage refused the request or could not be reached.', 'documents_storage_failed'), FRAME),
    'documents.errorStorageFailed',
  );
  for (const sentence of ['Connection test failed.', 'WebDAV upload failed.', 'The local backup could not be created.', 'Failed to list remote files.']) {
    const result = errorSentenceWithDetail(fixed(500, sentence, 'backup_local_failed'), 'settings.connectionFailedDetail');
    assert.equal(result, 'settings.backupLocalFailed', sentence);
  }
  // A `remote_http_status` without its number has no sentence: the sentence of
  // the place, not the English text in the frame.
  assert.equal(
    errorSentenceWithDetail(fixed(502, 'The WebDAV server refused the request or could not be reached.', 'remote_http_status'), FRAME, 'settings.backupWebdavTestFailed'),
    'settings.backupWebdavTestFailed',
  );
  // An answer without a known case still frames the service's own sentence.
  assert.match(errorSentenceWithDetail(fixed(400, 'Bad gateway config', undefined), FRAME), /Bad gateway config/);
});

test('die Faelle der Einstellungen haben ihren Satz, und die Toasts sagen ihn (#1909)', async () => {
  const { errorSentence, errorSentenceWithDetail, isAlreadyDeleted, isGone } = await load();
  for (const [reason, key] of [
    ['own_account', 'settings.memberRemoveOwnAccount'],
    ['last_admin', 'settings.memberRemoveLastAdmin'],
    ['last_sso_admin', 'settings.memberRemoveLastSsoAdmin'],
    ['outlook_auto_sync_overrides', 'settings.outlookAutoSyncOverrides'],
    ['calendar_subscription_not_found', 'settings.icsSubscriptionGone'],
    ['tasks_tag_not_found', 'tasks.errorTagGone'],
    ['dms_account_not_found', 'documents.errorDmsAccountGone'],
    // Familienverwaltung (#1909); die echte Antwort messen test:admin-password-reset
    // und test:invites.
    ['members_username_invalid', 'settings.memberErrorUsernameInvalid'],
    ['members_username_taken', 'settings.memberErrorUsernameTaken'],
    ['members_member_not_found', 'settings.memberErrorGone'],
    ['account_already_active', 'settings.memberAlreadyActiveError'],
    ['members_sso_email_required', 'settings.memberErrorSsoEmailRequired'],
    ['members_sso_email_ambiguous', 'settings.memberErrorSsoEmailAmbiguous'],
    // SSO-Verknuepfung im Konto-Blatt (#1909); die echte Antwort misst
    // test:oidc-email-link.
    ['oidc_not_configured', 'settings.oidcLinkErrorNotConfigured'],
    ['oidc_already_linked', 'settings.oidcLinkError_already_linked'],
    ['oidc_not_linked', 'settings.oidcUnlinkNotLinked'],
    ['oidc_password_required', 'settings.oidcUnlinkNeedsPassword'],
    // Seite Wandtablets (#1909): ein zweiter Admin hat das Tablett oder sein
    // Geraet schon entfernt; die echte Antwort misst test:display-account.
    ['displays_display_not_found', 'settings.displayErrorGone'],
    ['displays_device_not_found', 'settings.displayDeviceErrorGone'],
    // Kalender-Sync und Kalender-Abos (#1909); die echte Antwort misst
    // test:sync-form-errors.
    ['caldav_account_exists', 'settings.cardavErrorDuplicate'],
    ['caldav_account_not_found', 'settings.caldavErrorAccountGone'],
    ['caldav_no_calendars', 'settings.caldavErrorNoCalendars'],
    ['outlook_account_not_found', 'settings.outlookErrorAccountGone'],
    ['apple_no_calendars', 'settings.caldavErrorNoCalendars'],
    ['apple_url_invalid', 'settings.icsErrorUrlScheme'],
    ['calendar_subscription_name_invalid', 'settings.icsErrorNameInvalid'],
    ['calendar_ics_url_invalid', 'settings.icsErrorUrlInvalid'],
    ['calendar_ics_url_scheme', 'settings.icsErrorUrlScheme'],
    ['calendar_ics_private_address', 'settings.icsErrorPrivateAddress'],
    // Seite API-Zugriff (#1909); die echte Antwort misst test:api-token-subject.
    ['api_tokens_name_required', 'quickLinks.nameRequired'],
    ['api_tokens_name_too_long', 'settings.apiTokenErrorNameTooLong'],
    ['api_tokens_expiry_past', 'settings.apiTokenErrorExpiryPast'],
    ['api_tokens_subject_unknown', 'settings.syncAssigneeUnknown'],
  ]) {
    assert.equal(errorSentence(answer(400, SERVER_TEXT, reason)), key, reason);
  }
  assert.equal(isAlreadyDeleted(answer(404, SERVER_TEXT, 'calendar_subscription_not_found'), 'calendar_subscription_not_found'), true);
  assert.equal(isAlreadyDeleted(answer(404, SERVER_TEXT, 'tasks_tag_not_found'), 'tasks_tag_not_found'), true);
  assert.equal(isGone(answer(404, SERVER_TEXT, 'members_member_not_found')), true);
  assert.equal(isAlreadyDeleted(answer(404, SERVER_TEXT, 'displays_display_not_found'), 'displays_display_not_found'), true);
  assert.equal(isGone(answer(404, SERVER_TEXT, 'displays_device_not_found')), true);
  assert.equal(isGone(answer(404, SERVER_TEXT, 'caldav_account_not_found')), true);
  assert.equal(isGone(answer(404, SERVER_TEXT, 'outlook_account_not_found')), true);
  assert.equal(errorSentenceWithDetail(answer(404, 'CalDAV account not found.', 'caldav_account_not_found'), 'settings.connectionFailedDetail'), 'settings.caldavErrorAccountGone');
  assert.equal(errorSentenceWithDetail(answer(404, 'Outlook account not found.', 'outlook_account_not_found'), 'settings.connectionFailedDetail'), 'settings.outlookErrorAccountGone');
  // Status und Groesse eines Feeds kommen als Zahl in den Satz, nie als Text.
  const feed = (reason, params) => Object.assign(new Error(SERVER_TEXT), { status: 400, data: { error: SERVER_TEXT, reason, params } });
  assert.equal(errorSentence(feed('calendar_ics_http_status', { status: 404 })), 'settings.icsErrorHttpStatus{"status":404}');
  assert.equal(errorSentence(feed('calendar_ics_too_large', { limit_mb: 10 })), 'settings.icsErrorTooLarge{"limit_mb":10}');
  assert.equal(errorSentence(feed('calendar_ics_too_many_events')), 'settings.icsErrorTooManyEvents');
  assert.equal(errorSentence(feed('calendar_ics_http_status', { status: 'x' }), 'settings.x'), 'settings.x');
});

// DER SATZ FUER DAS, WAS KEINE SEITE SELBST FAENGT (#1909): Fehlerbildschirm
// und unbehandelte Rejection im Router. Bis hierher fragten beide
// friendlyError, und das reichte an jeder unbekannten Antwort (400, 409) den
// Text des Servers durch, an einem Wurf im Code dessen englische Meldung
// ("foo is not defined") - beides als Satz der Oberflaeche. Jetzt: bekannter
// Fall, offline, 404, 5xx, Zeitueberschreitung und Netzfehler wie bisher,
// alles andere der unerwartete Fehler. Die rohe Meldung bleibt in den Details.
test('unhandledErrorSentence: die bekannten Faelle, nie der Text des Servers (#1909)', async () => {
  const { unhandledErrorSentence } = await load();
  const server = (status, extra = {}) => Object.assign(new Error('Server sentence.'), { status, data: { error: 'Server sentence.', ...extra } });
  assert.equal(unhandledErrorSentence(server(409)), 'common.unexpectedError');
  assert.equal(unhandledErrorSentence(server(400)), 'common.unexpectedError');
  assert.equal(unhandledErrorSentence(server(422, { reason: 'unknown_reason' })), 'common.unexpectedError');
  assert.equal(unhandledErrorSentence(new Error('Boom')), 'common.unexpectedError');
  assert.equal(unhandledErrorSentence(new ReferenceError('foo is not defined')), 'common.unexpectedError');
  assert.equal(unhandledErrorSentence(undefined), 'common.unexpectedError');
  // Was friendlyError schon sicher wusste, sagt er weiterhin.
  assert.equal(unhandledErrorSentence(server(403)), 'common.errorNoPermission');
  assert.equal(unhandledErrorSentence(server(404, { reason: 'tasks_task_not_found' })), 'tasks.errorTaskGone');
  assert.equal(unhandledErrorSentence(server(404)), 'common.errorNotFound');
  assert.equal(unhandledErrorSentence(server(500)), 'common.errorServer');
  assert.equal(unhandledErrorSentence(server(429)), 'common.errorRateLimited');
  assert.equal(unhandledErrorSentence(server(503, { reason: 'restore_in_progress' })), 'common.errorRestoreInProgress');
  assert.equal(unhandledErrorSentence({ status: 0 }), 'common.errorOfflineMutation');
  assert.equal(unhandledErrorSentence({ name: 'TimeoutError' }), 'common.errorTimeout');
  assert.equal(unhandledErrorSentence(new TypeError('x is not a function')), 'common.unexpectedError');
  assert.notEqual(unhandledErrorSentence(new TypeError('Failed to fetch')), 'Failed to fetch');
  setOnline(false);
  assert.equal(unhandledErrorSentence(server(409)), 'common.errorOffline');
  assert.equal(unhandledErrorSentence({ status: 0 }), 'common.errorOfflineMutation');
});

// #1448, Schritt 5: jede Absage beim Bearbeiten, Zusammenfuehren und Loeschen
// eines Produkts sagt ihren eigenen Satz, nicht den allgemeinen.
test('Vorrat: die Absagen an einem Produkt haben je ihren Satz (#1448, Schritt 5)', async () => {
  const { errorSentence, CASE_MESSAGES } = await load();
  /** @type {Array<[string, number, string]>} */
  const cases = [
    ['pantry_product_exists', 409, 'pantry.errorProductExists'],
    ['pantry_product_unit_mismatch', 409, 'pantry.errorProductUnitMismatch'],
    ['pantry_product_merge_same', 400, 'pantry.errorProductMergeSame'],
    ['pantry_product_batches_changed', 409, 'pantry.errorProductBatchesChanged'],
  ];
  for (const [reason, status, key] of cases) {
    assert.equal(CASE_MESSAGES.get(reason), key, `${reason} ist zugeordnet`);
    const err = Object.assign(new Error('Server sentence.'), { status, data: { error: 'Server sentence.', reason } });
    assert.equal(errorSentence(err), key, reason);
  }
});
