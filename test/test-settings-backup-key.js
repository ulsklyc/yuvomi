/**
 * Tests: Feld fuer den Schluessel eines fremden Backups im Restore-Dialog (#1267)
 * Zweck: Die Regel, wann das Feld erscheint, bleibt oder geleert wird, laeuft
 *        hier als Programm - ebenso das Markup, dessen `aria-describedby` die
 *        HTTP-Warnung erreichen muss (der Fokus springt direkt ins Feld), und
 *        die Kodierung, die der Server wieder zu denselben Bytes lesen muss.
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-settings-backup-key.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSupportedLocales } from '../public/i18n.js';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tempDir } from './tmp-dir.js';

const { backupKeyFieldHtml, keyFieldAfterError, keyFieldDescribedBy, encodeBackupKey } = await import('../public/settings/backup-key.ts');

function describedIds(html) {
  const input = html.match(/<input[^>]*id="backup-restore-key"[^>]*>/s)?.[0];
  assert.ok(input, 'Vorbedingung: das Eingabefeld ist im Markup');
  return input.match(/aria-describedby="([^"]+)"/)?.[1]?.split(/\s+/).sort() ?? [];
}

test('ueber HTTP verweist aria-describedby auf Hinweis UND Warnung, und beide IDs stehen im Markup', () => {
  const html = backupKeyFieldHtml('http:');
  const ids = describedIds(html);
  assert.deepEqual(ids, ['backup-restore-key-hint', 'backup-restore-key-http']);
  // Gegenprobe: ein Verweis auf eine ID, die es nicht gibt, beschreibt nichts.
  for (const id of ids) assert.match(html, new RegExp(`id="${id}"`), `${id} muss im Markup existieren`);
  assert.match(html, /id="backup-restore-key-http"[^>]*>settings\.backupRestoreKeyHttpWarning</, 'die Warnung traegt ihren Text');
  assert.equal(keyFieldDescribedBy('http:'), ids.join(' '), 'dieselbe Regel setzt das Blatt beim Einblenden');
});

test('ueber HTTPS verweist aria-describedby NICHT auf die (versteckte) Warnung', () => {
  // accname liest ein per aria-describedby verknuepftes Element auch dann vor,
  // wenn es hidden ist - die Warnung kaeme sonst auf jeder HTTPS-Seite.
  assert.deepEqual(describedIds(backupKeyFieldHtml('https:')), ['backup-restore-key-hint']);
  assert.equal(keyFieldDescribedBy('https:'), 'backup-restore-key-hint');
});

test('das Feld ist ein Passwortfeld ohne Autovervollstaendigung', () => {
  const input = backupKeyFieldHtml().match(/<input[^>]*>/s)[0];
  assert.match(input, /type="password"/);
  // new-password statt off: "off" ignorieren viele Browser an Passwortfeldern
  // und fuellen das gespeicherte Anmeldepasswort ein (MDN, Codex-Review zu #2055).
  assert.match(input, /autocomplete="new-password"/);
});

test('Gruende: Schluessel gefragt zeigt das Feld, bewiesener Schluessel behaelt es, der Rest leert es', () => {
  for (const reason of ['backup_key_required', 'backup_key_wrong', 'backup_key_invalid']) {
    assert.equal(keyFieldAfterError(reason), 'show', reason);
  }
  // Der Schluessel stimmte, die Datei war kaputt: nicht leeren (Review #1417).
  for (const reason of ['backup_damaged', 'backup_unreadable', 'backup_corrupt', 'restore_in_progress', 'restore_busy']) {
    assert.equal(keyFieldAfterError(reason), 'keep', reason);
  }
  for (const reason of ['own_key_missing', undefined, 'irgendwas']) {
    assert.equal(keyFieldAfterError(reason), 'reset', String(reason));
  }
});

// Gruende, die nur beim ERSTELLEN eines Backups fallen und den Restore-Dialog
// nie erreichen: `backup_verify_failed` wirft nur `backupToFile()` (#2520), und
// das ruft der Restore nicht auf.
// `backup_local_failed` answers only the WebDAV routes (#2622).
const NOT_RESTORE_REASONS = ['backup_verify_failed', 'backup_local_failed'];

/**
 * Der Text, in dem die Gruende des Servers stehen: server/db.js und die beiden
 * Module, in die Backup und Restore aus ihr gezogen sind (server/db/).
 */
function serverReasonSources() {
  return ['../server/db.js', '../server/db/backup.ts', '../server/db/restore.ts']
    .map((file) => readFileSync(new URL(file, import.meta.url), 'utf8'))
    .join('\n');
}

/**
 * Was ein Restore an Backups schreibt, in einem eigenen Prozess gemessen: die
 * echte server/db.js mit einer Temp-Datenbank, ein Backup davon, dann der
 * Restore dieses Backups. Gezaehlt werden die beiden Wege, auf denen
 * backupToFile() schreibt (`database.backup()` und `VACUUM INTO`).
 * @returns {string[]}
 */
function backupWritesDuringRestore() {
  const child = `
    import Database from 'better-sqlite3-multiple-ciphers';
    process.env.DB_PATH = process.env.PROBE_DIR + '/yuvomi.db';
    const db = await import(new URL('server/db.js', process.env.PROBE_BASE).href);
    db.init();
    const backup = await db.backupToFile(process.env.PROBE_DIR + '/vorher.db');
    const writes = [];
    const backupApi = Database.prototype.backup;
    Database.prototype.backup = function (...args) { writes.push('database.backup()'); return backupApi.apply(this, args); };
    const prepare = Database.prototype.prepare;
    Database.prototype.prepare = function (sql, ...rest) {
      if (/VACUUM\\s+INTO/i.test(String(sql))) writes.push('VACUUM INTO');
      return prepare.call(this, sql, ...rest);
    };
    await db.restoreFromFile(backup);
    process.stdout.write('\\nPROBE ' + JSON.stringify(writes) + '\\n');
    process.exit(0);
  `;
  /** @type {Record<string, string | undefined>} */
  const env = {
    ...process.env, PROBE_DIR: tempDir('yuvomi-restore-writes-'), PROBE_BASE: new URL('../', import.meta.url).href,
    DB_ENCRYPTION_AUTO_KEY: 'false', LOG_LEVEL: 'error',
  };
  delete env.DB_ENCRYPTION_KEY;
  delete env.NODE_OPTIONS;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', child], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8', env,
  });
  const line = String(run.stdout).split('\n').find((l) => l.startsWith('PROBE '));
  if (run.status !== 0 || !line) throw new Error(`Restore-Probe gescheitert (exit ${run.status}): ${run.stderr}`);
  return JSON.parse(line.slice('PROBE '.length));
}

test('jeder Grund, den der Server kennt, hat im Dialog eine Regel', () => {
  // Die Liste steht im Server; faellt dort ein neuer Grund dazu, muss er hier
  // bewusst eingeordnet werden, statt still auf „reset" zu fallen.
  const db = serverReasonSources();
  const route = readFileSync(new URL('../server/routes/backup.js', import.meta.url), 'utf8');
  const reasons = new Set([...`${db}\n${route}`.matchAll(/'((?:backup|own|restore)_[a-z_]+)'/g)].map((m) => m[1]));
  for (const reason of NOT_RESTORE_REASONS) reasons.delete(reason);
  // Die Ausnahme haelt nur, solange der Restore kein Backup schreibt: am
  // laufenden Programm, ein Restore ohne Aufruf der Backup-API oder VACUUM INTO.
  assert.deepEqual(backupWritesDuringRestore(), [],
    'restoreFromFile() schreibt ein Backup - backup_verify_failed erreicht dann den Dialog');
  const known = {
    backup_key_required: 'show', backup_key_wrong: 'show', backup_key_invalid: 'show',
    backup_damaged: 'keep', backup_unreadable: 'keep', backup_corrupt: 'keep', restore_in_progress: 'keep', restore_busy: 'keep', own_key_missing: 'reset',
    // #1909: die Datei ist das Problem, nicht der Schluessel - wie vorher ohne
    // Grund setzt das Feld zurueck.
    backup_file_empty: 'reset', backup_not_yuvomi: 'reset', backup_newer_version: 'reset',
    backup_file_too_large: 'reset',
  };
  assert.deepEqual([...reasons].sort(), Object.keys(known).sort(), 'Gruende im Server');
  for (const [reason, action] of Object.entries(known)) assert.equal(keyFieldAfterError(reason), action, reason);
});

test('die Kodierung liefert dem Server dieselben UTF-8-Bytes zurueck', () => {
  for (const key of ['abc', ' mit Leerzeichen am Rand ', 'schlüssel-€-ü', '鍵🔑']) {
    const encoded = encodeBackupKey(key);
    assert.match(encoded, /^[A-Za-z0-9+/]+={0,2}$/, 'nur Base64-Zeichen - so prueft die Route');
    assert.equal(Buffer.from(encoded, 'base64').toString('utf8'), key);
  }
});

// --------------------------------------------------------
// Das Formular als Programm (a11y-Audit zu #1417)
// --------------------------------------------------------
//
// `bindRestoreEvents()` laeuft hier gegen ein Formular aus Attrappen, die nur
// das koennen, was der Handler anfasst: Attribute, Listener, `hidden`,
// `disabled` und `focus()`. `focus()` folgt der Browserregel, die hier zaehlt:
// ein `disabled` Knopf und ein Feld in einer versteckten Gruppe nehmen den
// Fokus nicht an. Das Modal ist eine Attrappe mit der Reihenfolge von
// `_doClose()` in public/components/modal.js: waehrend der Rueckfrage liegt
// der Fokus im Dialog, erst nach `ms` gibt es ihn an den Ausloeser zurueck,
// und nimmt der ihn nicht an, faellt er auf `#main-content`. Mobil sind das
// bis zu 400 ms (Schliess-Animation).

const LONG_ENGLISH = "Backup file could not be decrypted with this instance's DB_ENCRYPTION_KEY. A backup carries the encryption of the instance that wrote it";

class FakeEl {
  constructor(doc, id, { parent = null } = {}) {
    this.doc = doc;
    this.id = id;
    this.parent = parent;
    this.attrs = new Map();
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.textContent = '';
    this.value = '';
  }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  removeAttribute(name) { this.attrs.delete(name); }
  hasAttribute(name) { return this.attrs.has(name); }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  async dispatch(type) {
    for (const fn of this.listeners[type] ?? []) await fn({ type, preventDefault() {} });
  }
  /** Nimmt den Fokus an oder nicht - wie der Browser, still. */
  focus() {
    const blocked = this.disabled || this.hidden || this.parent?.hidden;
    if (!blocked) this.doc.activeElement = this;
  }
}

function restoreForm({ protocol = 'https:' } = {}) {
  const doc = { activeElement: null };
  const main = new FakeEl(doc, 'main-content');
  const group = new FakeEl(doc, 'backup-restore-key-group');
  const els = {
    'backup-restore-form': new FakeEl(doc, 'backup-restore-form'),
    'backup-restore-file': new FakeEl(doc, 'backup-restore-file'),
    'backup-selected-file': new FakeEl(doc, 'backup-selected-file'),
    'backup-restore-btn': new FakeEl(doc, 'backup-restore-btn'),
    'backup-restore-error': new FakeEl(doc, 'backup-restore-error'),
    'backup-restore-key-group': group,
    'backup-restore-key': new FakeEl(doc, 'backup-restore-key', { parent: group }),
    'backup-restore-key-http': new FakeEl(doc, 'backup-restore-key-http'),
  };
  // Ausgangszustand wie im Markup von renderPage()/backupKeyFieldHtml().
  group.hidden = true;
  els['backup-restore-key-http'].hidden = true;
  els['backup-restore-error'].hidden = true;
  els['backup-restore-key'].setAttribute('aria-describedby', keyFieldDescribedBy(protocol));
  els['backup-restore-file'].files = [{ name: 'fremd.db', size: 4096 }];
  /** @type {any} */
  const container = {
    querySelector: (sel) => els[sel.replace(/^#/, '')] ?? null,
    contains: (node) => Object.values(els).includes(node),
  };
  globalThis.window = { location: { protocol, reload() {} }, yuvomi: { showToast() {} } };
  globalThis.document = doc;
  return {
    doc, main, container, els,
    form: els['backup-restore-form'],
    btn: els['backup-restore-btn'],
    key: els['backup-restore-key'],
    error: els['backup-restore-error'],
  };
}

/** Modal-Attrappe: bestaetigt sofort, schliesst nach `ms` und gibt dann den Fokus zurueck. */
function delayedModal(f, ms) {
  let closed;
  const done = new Promise((resolve) => { closed = resolve; });
  let calls = 0;
  globalThis.__confirmModal = async () => {
    calls += 1;
    const trigger = f.doc.activeElement;
    // Waehrend der Rueckfrage liegt der Fokus IM Dialog (auf „Bestaetigen").
    new FakeEl(f.doc, 'confirm-modal-ok').focus();
    setTimeout(() => {
      // Das Overlay geht aus dem DOM, sein Knopf mit ihm: der Fokus steht auf body.
      f.doc.activeElement = null;
      trigger?.focus();
      if (f.doc.activeElement !== trigger) f.main.focus();
      closed();
    }, ms);
    return true;
  };
  globalThis.__whenModalClosed = () => done;
  return { done, calls: () => calls };
}

function rejectAfter(ms, reason, message = LONG_ENGLISH) {
  let calls = 0;
  globalThis.__apiStub = {
    rawPost: () => {
      calls += 1;
      return new Promise((_, reject) => setTimeout(() => {
        const err = new Error(message);
        err.status = 400;
        err.data = reason ? { error: message, code: 400, reason } : { error: message, code: 400 };
        reject(err);
      }, ms));
    },
  };
  return { calls: () => calls };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

const { bindRestoreEvents } = await import('../public/settings/pages/admin-backup.ts');

/** Klick auf „Wiederherstellen": der Knopf hat den Fokus, dann submit. */
async function submitAndSettle(f, modal) {
  f.btn.focus();
  await Promise.all([f.form.dispatch('submit'), modal.done]);
  await tick();
}

test('Fehlertext: der Grund wird zum uebersetzten Text, nicht zur englischen Serverzeile', async () => {
  const f = restoreForm();
  bindRestoreEvents(f.container);
  const modal = delayedModal(f, 5);
  rejectAfter(1, 'backup_key_required');
  await submitAndSettle(f, modal);
  assert.equal(f.error.hidden, false, 'Vorbedingung: die Fehlerbox ist sichtbar');
  assert.equal(f.error.textContent, 'settings.backupRestoreErrorKeyRequired');
  assert.doesNotMatch(f.error.textContent, /DB_ENCRYPTION_KEY|decrypted/, 'kein englischer Rohtext');
});

test('Fehlertext: jeder bekannte Grund hat einen eigenen Key, ein unbekannter den allgemeinen', async () => {
  const { restoreErrorText } = await import('../public/settings/backup-key.ts');
  // Der Stub von t() liefert den Key; mehrteilige Texte kommen als Folge von Keys.
  const expected = {
    backup_key_required: ['settings.backupRestoreErrorKeyRequired'],
    backup_key_wrong: ['settings.backupRestoreErrorKeyWrong', 'settings.backupRestoreErrorKeyRightButNotDb', 'settings.backupRestoreErrorNothingChanged'],
    backup_key_invalid: ['settings.backupRestoreErrorKeyInvalid'],
    own_key_missing: ['settings.backupRestoreErrorOwnKeyMissing', 'settings.backupRestoreErrorNeverEncrypted', 'settings.backupRestoreErrorNothingChanged'],
    backup_damaged: ['settings.backupRestoreErrorDamaged'],
    backup_unreadable: ['settings.backupRestoreErrorUnreadable'],
    backup_corrupt: ['settings.backupRestoreErrorCorrupt'],
    restore_in_progress: ['settings.backupRestoreErrorInProgress'],
    restore_busy: ['settings.backupRestoreErrorBusy'],
    // #1909: bisher nur als englischer Text des Servers.
    backup_file_empty: ['settings.backupRestoreErrorFileEmpty'],
    backup_not_yuvomi: ['settings.backupRestoreErrorNotYuvomi'],
    backup_newer_version: ['settings.backupRestoreErrorNewerVersion'],
    // #2564 (Codex): 413 trug keinen Grund, errorSentence kennt 413 nicht -
    // ohne ihn stuende der allgemeine Satz da, und die Grenze nirgends.
    // Der Stub von t() haengt die Werte an: die Grenze kommt im Satz an.
    backup_file_too_large: ['settings.backupRestoreErrorTooLarge{"limit":"4mb"}'],
  };
  for (const [reason, keys] of Object.entries(expected)) {
    assert.equal(restoreErrorText({ message: LONG_ENGLISH, data: { reason, params: { limit: '4mb' } } }), keys.join(' '), reason);
  }
  // Die Grenze ist Text aus der Env, also nur eine Groessenangabe durchlassen;
  // fehlt sie oder ist sie etwas anderes, lieber der allgemeine Satz.
  for (const params of [undefined, {}, { limit: '<img src=x>' }, { limit: 42 }]) {
    assert.equal(restoreErrorText({ data: { reason: 'backup_file_too_large', params } }),
      'settings.backupRestoreErrorGeneric', JSON.stringify(params));
  }
  // Jeder Grund aus dem Server steht in der Tabelle - dieselbe Quelle wie oben.
  const db = serverReasonSources();
  const route = readFileSync(new URL('../server/routes/backup.js', import.meta.url), 'utf8');
  const reasons = new Set([...`${db}\n${route}`.matchAll(/'((?:backup|own|restore)_[a-z_]+)'/g)].map((m) => m[1]));
  for (const reason of NOT_RESTORE_REASONS) reasons.delete(reason);
  assert.deepEqual([...reasons].sort(), Object.keys(expected).sort());
  for (const reason of ['irgendwas_neues', 'toString', '__proto__']) {
    assert.equal(restoreErrorText({ message: LONG_ENGLISH, data: { reason } }), 'settings.backupRestoreErrorGeneric', reason);
  }
  // Ohne Grund nie der englische Text des Servers (#1909): jeder Fall, den die
  // Seite unterscheidet, hat einen Grund; der Rest steht im Server-Log.
  assert.equal(restoreErrorText({ message: 'Update Yuvomi first, then restore.', data: { error: 'Update Yuvomi first, then restore.' } }),
    'settings.backupRestoreErrorGeneric');
  assert.equal(restoreErrorText(undefined), 'settings.backupRestoreErrorGeneric');
  // Und jeden Key gibt es in jeder Sprache.
  const locales = new URL('../public/locales/', import.meta.url);
  for (const file of readdirSync(locales).filter((name) => name.endsWith('.json'))) {
    const settings = JSON.parse(readFileSync(new URL(file, locales), 'utf8')).settings;
    for (const key of [...Object.values(expected).flat(), 'settings.backupRestoreErrorGeneric']) {
      // Werte, die der Stub angehaengt hat, gehoeren nicht zum Key.
      assert.equal(typeof settings[key.replace('settings.', '').replace(/\{.*\}$/, '')], 'string', `${file}: ${key}`);
    }
    assert.match(settings.backupRestoreErrorTooLarge, /\{\{limit\}\}/, `${file}: die Grenze steht im Satz`);
  }
});

/**
 * DIE ZWEITE MOEGLICHKEIT GEHOERT IN DEN TEXT (Review zu #1427) - dieselbe
 * Symmetrie, die `nenntSchluesselUndAlternative()` in test-db-encryption.js fuer
 * die Servertexte haelt. Ohne Klartext-Kopf ist eine Datei verschluesselt ODER
 * gar keine Datenbank, und `SQLITE_NOTADB` sagt nicht, welches von beiden. Ein
 * Text, der nur den Schluessel nennt, schickt einen Admin ohne eigenen
 * Schluessel los, einen zu setzen, den er nicht braucht.
 *
 * Strukturell fuer ALLE Sprachen: die Alternative ist ein eigener Key, den
 * `restoreErrorText()` anhaengt - oben geprueft -, und hier steht fest, dass
 * jede Sprache ihn mit Inhalt fuellt und der Haupttext den Schlusssatz nicht
 * doppelt traegt. Fuer de und en dazu der Wortlaut.
 */
test('Fehlertext: own_key_missing und backup_key_wrong nennen auch „keine Yuvomi-Datenbank"', () => {
  const locales = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(locales).filter((name) => name.endsWith('.json'));
  assert.equal(files.length, getSupportedLocales().length, 'Vorbedingung: alle Sprachen gelesen');
  for (const file of files) {
    const s = JSON.parse(readFileSync(new URL(file, locales), 'utf8')).settings;
    for (const key of ['backupRestoreErrorNeverEncrypted', 'backupRestoreErrorKeyRightButNotDb', 'backupRestoreErrorNothingChanged']) {
      assert.ok(typeof s[key] === 'string' && s[key].includes('Yuvomi') !== (key === 'backupRestoreErrorNothingChanged'), `${file}: ${key}`);
    }
    for (const key of ['backupRestoreErrorOwnKeyMissing', 'backupRestoreErrorKeyWrong']) {
      assert.ok(!s[key].includes(s.backupRestoreErrorNothingChanged), `${file}: ${key} traegt den Schlusssatz selbst`);
    }
  }
  const de = JSON.parse(readFileSync(new URL('de.json', locales), 'utf8')).settings;
  assert.match(de.backupRestoreErrorNeverEncrypted, /nie verschlüsselt.*keine gültige Yuvomi-Datenbank/);
  assert.match(de.backupRestoreErrorKeyRightButNotDb, /Schlüssel richtig.*keine Yuvomi-Datenbank.*abgeschnitten/);
  const en = JSON.parse(readFileSync(new URL('en.json', locales), 'utf8')).settings;
  assert.match(en.backupRestoreErrorNeverEncrypted, /never encrypted.*not a valid Yuvomi database/);
  assert.match(en.backupRestoreErrorKeyRightButNotDb, /key is right.*not a Yuvomi database.*cut short/);
});

test('describedby: die Fehlerbox kommt dazu, Hinweis und HTTP-Warnung bleiben, und sie geht wieder', async () => {
  const f = restoreForm({ protocol: 'http:' });
  bindRestoreEvents(f.container);
  let modal = delayedModal(f, 5);
  rejectAfter(1, 'backup_key_required');
  await submitAndSettle(f, modal);
  assert.equal(f.els['backup-restore-key-group'].hidden, false, 'Vorbedingung: das Feld ist sichtbar');
  assert.deepEqual(
    f.key.getAttribute('aria-describedby').split(/\s+/).sort(),
    ['backup-restore-error', 'backup-restore-key-hint', 'backup-restore-key-http'],
  );
  // Neuer Versuch: die Box wird versteckt, der Verweis darf nicht auf ihren
  // alten Text zeigen (accname liest auch versteckte Ziele vor).
  modal = delayedModal(f, 5);
  let release;
  globalThis.__apiStub = { rawPost: () => new Promise((_, reject) => { release = reject; }) };
  f.btn.focus();
  const pending = f.form.dispatch('submit');
  await modal.done;
  await tick();
  assert.equal(f.error.hidden, true, 'Vorbedingung: die Box ist waehrend des Versuchs versteckt');
  assert.deepEqual(
    f.key.getAttribute('aria-describedby').split(/\s+/).sort(),
    ['backup-restore-key-hint', 'backup-restore-key-http'],
  );
  release(Object.assign(new Error('x'), { data: { reason: 'backup_key_required' } }));
  await pending;
});

test('aria-invalid: ein falscher Schluessel markiert das Feld, neue Eingabe nimmt es zurueck', async () => {
  const f = restoreForm();
  bindRestoreEvents(f.container);
  const modal = delayedModal(f, 5);
  rejectAfter(1, 'backup_key_wrong');
  await submitAndSettle(f, modal);
  assert.equal(f.key.getAttribute('aria-invalid'), 'true');
  f.key.value = 'neu';
  await f.key.dispatch('input');
  assert.equal(f.key.hasAttribute('aria-invalid'), false);
  // Ein Grund, der den Schluessel NICHT widerlegt, markiert ihn auch nicht.
  const g = restoreForm();
  bindRestoreEvents(g.container);
  const modal2 = delayedModal(g, 5);
  rejectAfter(1, 'backup_key_required');
  await submitAndSettle(g, modal2);
  assert.equal(g.els['backup-restore-key-group'].hidden, false, 'Vorbedingung: das Feld ist sichtbar');
  assert.equal(g.key.hasAttribute('aria-invalid'), false);
});

test('Fokus: schliesst das Modal NACH der Antwort (mobil), endet er trotzdem im Schluesselfeld', async () => {
  const f = restoreForm();
  bindRestoreEvents(f.container);
  const modal = delayedModal(f, 60);
  rejectAfter(5, 'backup_key_required');
  await submitAndSettle(f, modal);
  assert.equal(f.doc.activeElement?.id, 'backup-restore-key');
});

test('Fokus: schliesst das Modal VOR der Antwort, faellt er nicht auf main-content', async () => {
  // Ohne Feld (own_key_missing setzt zurueck) ist der Knopf das Ziel - und der
  // darf dazu waehrend des Requests nicht `disabled` sein.
  const f = restoreForm();
  bindRestoreEvents(f.container);
  const modal = delayedModal(f, 1);
  rejectAfter(30, 'own_key_missing');
  f.btn.focus();
  await Promise.all([f.form.dispatch('submit'), modal.done]);
  await tick();
  assert.equal(f.doc.activeElement?.id, 'backup-restore-btn');
});

test('Fokus: wer waehrend einer langen Anfrage weitergearbeitet hat, wird nicht zurueckgerissen', async () => {
  // Review zu #1427: der Fokus wurde bedingungslos gesetzt. Nur wo ihn das
  // Modal abgelegt hat (Knopf, #main-content, body) oder wo er ohnehin im Feld
  // steht, ist er noch „unser" - alles andere hat jemand selbst gewaehlt.
  const f = restoreForm();
  bindRestoreEvents(f.container);
  const modal = delayedModal(f, 1);
  rejectAfter(40, 'backup_key_required');
  f.btn.focus();
  const pending = f.form.dispatch('submit');
  await modal.done;
  await tick();
  const elsewhere = new FakeEl(f.doc, 'webdav-url');
  elsewhere.focus();
  await pending;
  await tick();
  assert.equal(f.els['backup-restore-key-group'].hidden, false, 'Vorbedingung: das Feld ist erschienen');
  assert.equal(f.doc.activeElement?.id, 'webdav-url');
});

test('Sperre: waehrend des Requests loest ein zweiter Klick keinen zweiten Restore aus', async () => {
  const f = restoreForm();
  bindRestoreEvents(f.container);
  const modal = delayedModal(f, 1);
  const api = rejectAfter(40, 'backup_key_required');
  f.btn.focus();
  const first = f.form.dispatch('submit');
  await modal.done;
  await tick();
  assert.equal(f.btn.getAttribute('aria-disabled'), 'true', 'die Sperre ist angesagt');
  assert.equal(f.btn.disabled, false, 'aber nicht disabled - sonst verliert der Knopf den Fokus');
  await f.form.dispatch('submit');
  await first;
  assert.equal(api.calls(), 1, 'ein Restore');
  assert.equal(modal.calls(), 1, 'keine zweite Rueckfrage');
  assert.equal(f.btn.hasAttribute('aria-disabled'), false, 'nach der Antwort wieder frei');
});

test('WebDAV: password_required wird uebersetzt, andere Fehler behalten den Servertext', async () => {
  // Neuer Server oder Benutzer ohne neues Passwort (server/routes/backup.js):
  // die englische Entwicklernotiz des Servers darf nicht im Formular landen,
  // und jeder andere Text des Servers auch nicht (#1909).
  const { webdavErrorMessage } = await import('../public/settings/pages/admin-backup.ts');
  assert.equal(
    webdavErrorMessage({ message: 'A new server or username needs the password again.', data: { errorCode: 'password_required' } }),
    'settings.backupWebdavPasswordRequired',
  );
  assert.equal(webdavErrorMessage({ message: 'Authentication failed (401).', data: { code: 400 } }), 'common.errorGeneric');
  assert.equal(webdavErrorMessage({ message: 'url must start with http:// or https://.', data: { errorCode: 'url_invalid' } }), 'settings.backupWebdavUrlInvalid');
});

// #2622: the connection test names its own cases in ONE field, `errorCode`,
// like saving does: a missing URL, username or password has its own sentence.
test('WebDAV test: own cases in errorCode get their sentence, the rest the frame or the case sentence (#2622)', async () => {
  const { webdavTestErrorMessage } = await import('../public/settings/pages/admin-backup.ts');
  assert.equal(
    webdavTestErrorMessage({ status: 400, data: { error: 'URL, username and password are required.', code: 400, errorCode: 'config_incomplete' } }),
    'settings.backupWebdavConfigIncomplete',
  );
  assert.equal(
    webdavTestErrorMessage({ status: 400, data: { error: 'A new server or username needs the password again.', code: 400, errorCode: 'password_required' } }),
    'settings.backupWebdavPasswordRequired',
  );
  const refused = webdavTestErrorMessage({ status: 502, data: { error: 'The WebDAV server refused the request or could not be reached.', code: 502, reason: 'remote_auth_failed', detail: 'HTTP 401' } });
  assert.match(refused, /^settings\.backupWebdavTestFailed/);
  assert.match(refused, /HTTP 401/);
  assert.equal(
    webdavTestErrorMessage({ status: 500, data: { error: 'Connection test failed.', code: 500, reason: 'backup_local_failed' } }),
    'settings.backupLocalFailed',
  );
});

// --------------------------------------------------------
// Karte "Datenbankschluessel" (renderDatabaseKeyCard)
// --------------------------------------------------------
//
// Der Wert steht nur nach dem Klick im DOM und nach "Ausblenden" nicht mehr;
// einen Knopf gibt es nur fuer den Schluessel, den Yuvomi selbst erzeugt hat.
// Attrappen wie oben, dazu genug Element-API fuer den Ausgabeblock.

class FakeNode extends FakeEl {
  constructor(doc, tag) {
    super(doc, null);
    this.tag = tag;
    this.children = [];
    this.dataset = {};
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  select() {}
}

function keyCard() {
  const doc = { activeElement: null };
  doc.createElement = (tag) => new FakeNode(doc, tag);
  doc.createDocumentFragment = () => new FakeNode(doc, '#fragment');
  doc.createTextNode = (text) => ({ textContent: text });
  const els = {};
  for (const id of ['backup-db-key-card', 'backup-db-key-hint', 'backup-db-key-actions', 'backup-db-key-output', 'backup-db-key-toggle']) {
    els[id] = new FakeNode(doc, 'div');
  }
  els['backup-db-key-card'].hidden = true;
  els['backup-db-key-actions'].hidden = true;
  els['backup-db-key-output'].hidden = true;
  els['backup-db-key-toggle'].setAttribute('aria-expanded', 'false');
  const query = (sel) => els[sel.replace(/^#/, '')] ?? null;
  els['backup-db-key-card'].querySelector = query;
  globalThis.window = { location: { protocol: 'https:' }, yuvomi: { showToast() {} } };
  globalThis.document = doc;
  return { els, container: /** @type {any} */ ({ querySelector: query }) };
}

/** Alle Texte und Werte unterhalb eines Knotens - wo der Schluessel stuende. */
function textsBelow(node) {
  if (!node) return [];
  return [node.textContent, node.value, ...(node.children ?? []).flatMap(textsBelow)].filter(Boolean);
}

const { renderDatabaseKeyCard } = await import('../public/settings/pages/admin-backup.ts');
const KEY = 'a'.repeat(64);

test('Datenbankschluessel: erzeugt - Knopf da, Wert erst nach dem Klick, nach Ausblenden aus dem DOM', async () => {
  const c = keyCard();
  let calls = 0;
  globalThis.__apiStub = { get: async (route) => { calls += 1; assert.equal(route, '/backup/database-key'); return { data: { origin: 'generated', encrypted: true, key: KEY, path: '/data/.secrets/DB_ENCRYPTION_KEY' } }; } };
  renderDatabaseKeyCard(c.container, { origin: 'generated', encrypted: true });
  assert.equal(c.els['backup-db-key-card'].hidden, false);
  assert.equal(c.els['backup-db-key-actions'].hidden, false);
  assert.equal(calls, 0, 'kein Abruf ohne Klick');
  assert.ok(!textsBelow(c.els['backup-db-key-output']).includes(KEY));

  await c.els['backup-db-key-toggle'].dispatch('click');
  assert.equal(calls, 1);
  assert.equal(c.els['backup-db-key-output'].hidden, false);
  assert.ok(textsBelow(c.els['backup-db-key-output']).includes(KEY), 'Wert sichtbar');
  assert.equal(c.els['backup-db-key-toggle'].getAttribute('aria-expanded'), 'true');

  await c.els['backup-db-key-toggle'].dispatch('click');
  assert.equal(calls, 1, 'Ausblenden fragt nicht nach');
  assert.deepEqual(c.els['backup-db-key-output'].children, [], 'der Wert ist aus dem DOM');
  assert.equal(c.els['backup-db-key-output'].hidden, true);
  globalThis.__apiStub = undefined;
});

for (const [label, status] of [
  ['aus der Konfiguration (env)', { origin: 'env', encrypted: true }],
  ['aus der Konfiguration (file)', { origin: 'file', encrypted: true }],
  ['Herkunft unbekannt', { origin: null, encrypted: true }],
  ['unverschluesselt', { origin: null, encrypted: false }],
]) {
  test(`Datenbankschluessel: ${label} - Hinweis, kein Knopf`, () => {
    const c = keyCard();
    renderDatabaseKeyCard(c.container, /** @type {any} */ (status));
    assert.equal(c.els['backup-db-key-card'].hidden, false);
    assert.equal(c.els['backup-db-key-actions'].hidden, true);
    assert.ok(c.els['backup-db-key-hint'].textContent.length > 0, 'ein Satz steht da');
    assert.equal(c.els['backup-db-key-toggle'].listeners.click, undefined, 'nichts zum Klicken gebunden');
  });
}

test('Datenbankschluessel: ohne Status bleibt die Karte versteckt', () => {
  const c = keyCard();
  renderDatabaseKeyCard(c.container, undefined);
  assert.equal(c.els['backup-db-key-card'].hidden, true);
});
