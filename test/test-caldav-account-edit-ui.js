/**
 * Modul: CalDAV-Konto bearbeiten (UI) - #3531
 * Zweck: `PUT /api/v1/calendar/caldav/accounts/{id}` kannte schon Name, Adresse,
 *        Benutzername und (optional, leer = behalten) Passwort - server-seitig
 *        gedeckt von test/test-caldav-account-password.js und
 *        test/test-validate-calendar-providers.js. Nur rief `public/settings/
 *        pages/sync-calendar.ts` es nirgends: die Kontokarte bot ausser
 *        "Sync now", der Kalenderliste und Entfernen keine Aktion.
 *        Diese Suite haelt die Verkabelung der Seite fest - reiner Quelltext-
 *        Abgleich wie test/test-carddav-account-lifecycle.js fuer das
 *        gleich gebaute CardDAV-Formular, keine echte DOM-Ausfuehrung.
 * Ausfuehren: node --test test/test-caldav-account-edit-ui.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pageSrc = readFileSync(path.join(here, '..', 'public/settings/pages/sync-calendar.ts'), 'utf8');

test('ein gemeinsames Formular bedient Anlegen und Bearbeiten', () => {
  assert.match(pageSrc, /function openCalDAVAccountModal\(container: HTMLElement, user: SettingsUser \| null \| undefined, account: CalDAVAccount \| null\)/);
  assert.match(pageSrc, /const isEdit = Boolean\(account\);/);
});

test('nach dem Speichern baut derselbe Neuaufbau wie beim Anlegen neu (kein toter refocusAfterRender)', () => {
  assert.match(pageSrc, /await reloadAfterSave\(\(\) => loadCalDAVAccounts\(container, user\)\);/);
});

test('Bearbeiten ruft das PUT mit der Konto-ID', () => {
  assert.match(pageSrc,
    /api\.put\(`\/calendar\/caldav\/accounts\/\$\{account!\.id\}`, \{ name, caldavUrl, username, password \}\)/);
});

test('Anlegen bleibt beim POST', () => {
  assert.match(pageSrc,
    /api\.post\('\/calendar\/caldav\/accounts', \{ name, caldavUrl, username, password \}\)/);
});

test('das Passwortfeld ist nur beim Anlegen Pflicht', () => {
  assert.match(pageSrc, /\$\{isEdit \? '' : 'required'\}/);
  assert.match(pageSrc, /!isEdit && !password/);
});

test('der Keep-Hinweis haengt per aria-describedby am Feld und steht nur beim Bearbeiten', () => {
  assert.match(pageSrc,
    /aria-describedby="\$\{isEdit \? 'caldav-password-keep ' : ''\}caldav-password-hint"/);
  assert.match(pageSrc, /id="caldav-password-keep"/);
  assert.match(pageSrc, /caldavPasswordKeepHint/);
});

test('der Edit-Knopf ist admin-gated, wie der Loeschen-Knopf daneben', () => {
  const adminBlock = pageSrc.match(/if \(user\?\.role === 'admin'\) \{[\s\S]*?\n {2}\}\n/);
  assert.ok(adminBlock, 'admin-Block in renderCalDAVAccount nicht gefunden');
  assert.match(adminBlock[0], /openCalDAVAccountModal\(pageContainer, user, account\)/);
  assert.match(adminBlock[0], /editBtn\.className = 'btn btn--ghost btn--sm'/);
});

test('ein gespeichertes Konto bringt seine Felder vorausgefuellt mit', () => {
  assert.match(pageSrc, /value="\$\{esc\(account\?\.name \?\? ''\)\}"/);
  assert.match(pageSrc, /value="\$\{esc\(account\?\.caldavUrl \?\? ''\)\}"/);
  assert.match(pageSrc, /value="\$\{esc\(account\?\.username \?\? ''\)\}"/);
});

test('password_required aus dem PUT bekommt seinen eigenen Satz, nicht den allgemeinen Verbindungsfehler', () => {
  assert.match(pageSrc, /function caldavAccountErrorSentence\(err: unknown\)/);
  assert.match(pageSrc, /\(err as ApiError\)\?\.data\?\.errorCode === 'password_required'/);
  assert.match(pageSrc, /t\('settings\.caldavErrorPasswordRequired'\)/);
  // Das Formular muss auch wirklich den neuen Uebersetzer rufen, nicht mehr
  // nur connectErrorSentence (das kennt errorCode gar nicht, nur reason).
  assert.match(pageSrc, /errorEl\.textContent = caldavAccountErrorSentence\(err\);/);
});

test('der Titel unterscheidet Anlegen und Bearbeiten', () => {
  assert.match(pageSrc,
    /isEdit \? t\('settings\.caldavEditAccount'\) : t\('settings\.caldavAddAccount'\)/);
});

test('jede neue Uebersetzung existiert in der Referenz-Locale', () => {
  const de = JSON.parse(readFileSync(path.join(here, '..', 'public/locales/de.json'), 'utf8'));
  for (const key of ['caldavEditAccount', 'caldavAccountUpdated', 'caldavPasswordKeepHint', 'caldavErrorPasswordRequired']) {
    assert.ok(typeof de.settings[key] === 'string' && de.settings[key].trim(), `settings.${key} fehlt in de.json`);
  }
});
