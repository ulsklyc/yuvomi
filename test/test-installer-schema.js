import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { resolveDbPath } from '../server/utils/db-path.js';
import { __test as uploadLimits } from '../server/utils/upload-limit.js';
import { ENV_SCHEMA, RERUN_PREFILL_KEYS } from '../tools/installer/env-schema.js';

const ORIGINAL_KEYS = [
  'SESSION_SECRET', 'DB_ENCRYPTION_KEY', 'WEATHER_LAT',
  'WEATHER_LON', 'WEATHER_CITY', 'WEATHER_UNITS',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI',
  'APPLE_USERNAME', 'APPLE_APP_SPECIFIC_PASSWORD', 'SYNC_INTERVAL_MINUTES',
];

const GOOGLE_DRIVE_KEYS = [
  'GOOGLE_DRIVE_CLIENT_ID',
  'GOOGLE_DRIVE_CLIENT_SECRET',
  'GOOGLE_DRIVE_REDIRECT_URI',
];

// Outlook-Push via Microsoft Graph: gleiche OAuth-Trias wie Google Calendar.
const OUTLOOK_KEYS = [
  'MS_CLIENT_ID',
  'MS_CLIENT_SECRET',
  'MS_REDIRECT_URI',
];

// Phase 5 ergänzt Reverse-Proxy-, OIDC- und Backup-Settings sowie APPLE_CALDAV_URL.
const P5_KEYS = [
  'APPLE_CALDAV_URL', 'SESSION_SECURE', 'TRUST_PROXY',
  'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_REDIRECT_URI',
  'BACKUP_ENABLED', 'BACKUP_SCHEDULE', 'BACKUP_KEEP',
];

const DOCUMENT_STORAGE_KEYS = [
  'DOCUMENT_STORAGE_WEBDAV_ENABLED',
  'DOCUMENT_STORAGE_WEBDAV_URL',
  'DOCUMENT_STORAGE_WEBDAV_USERNAME',
  'DOCUMENT_STORAGE_WEBDAV_PASSWORD',
  'DOCUMENT_STORAGE_WEBDAV_PATH',
];

const DOCUMENT_STORAGE_LOCAL_KEYS = [
  'DOCUMENT_STORAGE_LOCAL_ENABLED',
  'DOCUMENT_STORAGE_LOCAL_PATH',
];

const SUBSCRIPTION_KEYS = ['FIXER_API_KEY'];

// Laien-Wizard-Ausbau: BASE_URL (abgeleitet), SMTP für „Passwort vergessen",
// externe WebDAV-Backups und die Push-Kontaktadresse.
const EMAIL_KEYS = [
  'EMAIL_SMTP_HOST', 'EMAIL_SMTP_PORT', 'EMAIL_SMTP_SECURE',
  'EMAIL_SMTP_USER', 'EMAIL_SMTP_PASS', 'EMAIL_FROM_ADDRESS', 'EMAIL_FROM_NAME',
];

const WEBDAV_BACKUP_KEYS = [
  'WEBDAV_BACKUP_ENABLED', 'WEBDAV_BACKUP_URL', 'WEBDAV_BACKUP_USERNAME',
  'WEBDAV_BACKUP_PASSWORD', 'WEBDAV_BACKUP_PATH', 'WEBDAV_BACKUP_KEEP',
];

const WIZARD_EXTRA_KEYS = ['BASE_URL', 'VAPID_SUBJECT'];

// Die Lücken, die der Critique vom 2026-08-02 aufgedeckt hat: alles Altbestand
// aus März bis Juli, den nie jemand entschieden hat. Zwei Host-Mounts (ohne die
// Uploads bzw. die Datenbank am falschen Ort landen), zwei SSRF-Opt-ins (ohne
// die der häufigste Self-Hoster-Fall stumm scheitert) und ein OIDC-Schalter.
const COMPLETENESS_KEYS = [
  'DATA_DIR',
  'DOCUMENT_STORAGE_LOCAL_DIR',
  'DOCUMENT_STORAGE_WEBDAV_ALLOW_PRIVATE_NETWORK',
  'ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK',
  'RECIPE_PROVIDER_ALLOW_PRIVATE_NETWORK',
  'WASTE_SOURCE_ALLOW_PRIVATE_NETWORK',
  'OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM',
];

// Die Obergrenze fuer Uploads (#806). Eigene Liste statt Anhaengen an die
// Storage-Keys: sie gehoert zu keinem Speicher-Backend, sondern gilt fuer jeden
// Upload - Dokumente, Termin-Anhaenge, Belege der Haushaltshilfe.
const UPLOAD_KEYS = ['MAX_UPLOAD_MB'];

// Der Schalter gegen automatische Kontoerstellung per SSO (#654). Eigene Liste
// statt Anhaengen an P5_KEYS: das ist eine AUSBAUSTUFE und keine Sachgruppe -
// wer sie nachtraeglich fuellt, macht aus einer Datumsangabe eine Sammelkiste.
const OIDC_SIGNUP_KEYS = ['OIDC_ALLOW_SIGNUP'];

// Der Schalter, der SSO zum einzigen Weg hinein macht (#847). Wieder eine
// eigene Liste, aus demselben Grund wie eine Zeile darueber - und weil dieser
// Key als einziger im oidc-Bereich gar nicht mit OIDC_ anfaengt: er beschreibt,
// was die EINGEBAUTE Anmeldung darf, nicht was der Anbieter darf.
const PASSWORD_LOGIN_KEYS = ['AUTH_ALLOW_PASSWORD_LOGIN'];

// Der Schalter, der Module aus den Einstellungen installieren laesst (#1671,
// DECISIONS.md 12). Eigene Liste wie die zwei darueber: ein Opt-in des
// Betreibers, kein Mitglied einer Sachgruppe - und anders als MODULES_DIR
// (bewusst nicht im Wizard, siehe INTENTIONALLY_NOT_IN_INSTALLER) eine echte
// App-Variable, die im Container dasselbe bedeutet wie auf dem Host.
const MODULE_WEB_INSTALL_KEYS = ['MODULES_ALLOW_WEB_INSTALL'];

// Anmeldung mit Home Assistant (#2428): die Alternative zu den vier OIDC-Werten.
// Stand bis 29.11.2026 als bewusste Ausnahme in INTENTIONALLY_NOT_IN_INSTALLER;
// seitdem fragt der Web-Installer beide Werte in der SSO-Karte ab.
const HOMEASSISTANT_KEYS = ['HOMEASSISTANT_URL', 'HOMEASSISTANT_INTERNAL_URL'];

const TOTAL_KEYS = ORIGINAL_KEYS.length + GOOGLE_DRIVE_KEYS.length + OUTLOOK_KEYS.length + 2 + P5_KEYS.length
  + DOCUMENT_STORAGE_KEYS.length + DOCUMENT_STORAGE_LOCAL_KEYS.length
  + SUBSCRIPTION_KEYS.length + EMAIL_KEYS.length + WEBDAV_BACKUP_KEYS.length
  + WIZARD_EXTRA_KEYS.length + COMPLETENESS_KEYS.length + UPLOAD_KEYS.length
  + OIDC_SIGNUP_KEYS.length + PASSWORD_LOGIN_KEYS.length
  + MODULE_WEB_INSTALL_KEYS.length + HOMEASSISTANT_KEYS.length; // + TZ + OIKOS_HTTP_PORT

// ── Regel-Guard: .env.example ⇄ ENV_SCHEMA ⇄ gesendetes env-Objekt ───────────
//
// Diese Prüfrichtung fehlte vollständig. Nichts im Repo fragte, ob eine neu
// dokumentierte Variable im Installer überhaupt ankommt, und so drifteten 21
// Keys über Monate unbemerkt. `TOTAL_KEYS` konnte das nie fangen: die Zahl
// wächst mit dem Schema mit und wird nie gegen die Aussenwelt geprüft. Ein
// Guard über eine Liste deckt eine Liste ab, kein Guard über eine Regel.
//
// Die Regel: jede in .env.example dokumentierte Variable steht entweder im
// ENV_SCHEMA oder mit Begründung in der Karte unten. Eine neue Variable
// erzwingt damit eine Entscheidung, statt still zu driften.

const INTENTIONALLY_NOT_IN_INSTALLER = {
  PASSKEYS_ENABLED: 'Optional runtime policy for an existing HTTPS installation; no additional installer step is needed to enable passkeys. Administrators can disable them in .env.',
  // Setzt jeder Container-Descriptor selbst; im Installer wäre der Wert eine
  // zweite Wahrheit, die der Descriptor überschreibt.
  NODE_ENV: 'Vom Image gesetzt (production).',
  PORT: 'Container-interner Port, überall fest 3000. Der Host-Port ist OIKOS_HTTP_PORT.',
  DB_PATH: 'Vom Descriptor auf /data/yuvomi.db gesetzt.',
  BACKUP_DIR:
    'Die App liest diesen Namen selbst (backup-scheduler.js) und meint damit das Ziel IM '
    + 'Container; ungepinnt landete ein Host-Pfad aus der .env dort ausserhalb des Mounts - '
    + 'das war #579. Seither pinnt jeder Descriptor ihn unter environment auf /backups (Guard '
    + 'unten). Bei Compose verschiebt ein .env-Wert damit nur die Mount-Quelle '
    + '(docker-compose.yml: ${BACKUP_DIR:-./backups}:/backups), wie bei MODULES_DIR. Der Wizard '
    + 'fragt ihn trotzdem nicht ab: dieselbe Zeile hiesse im Container etwas anderes als auf dem '
    + 'Host, und das Quadlet interpoliert nicht.',
  MODULES_DIR:
    'Dieselbe Regel wie bei BACKUP_DIR: die App liest den Namen selbst (services/modules.js) '
    + 'und meint das Verzeichnis IM Container. Docker, Podman und Quadlet laden die .env in den '
    + 'Container und pinnen die Variable deshalb unter environment auf /app/modules (Guard '
    + 'unten). Bei Compose verschiebt der .env-Wert damit nur die Mount-Quelle; das Quadlet '
    + 'interpoliert nicht und haelt den Host-Ordner in der Unit.',
  OIKOS_HTTP_BIND: 'Bindungsadresse für rootless Podman hinter Proxy. Ein falscher Wert macht die App unerreichbar, und der Default ist für jede vom Wizard erzeugte Installation richtig.',
  DMS_ALLOW_PRIVATE_NETWORK:
    'Default true, anders als die SSRF-Opt-ins (#809): ein DMS ist per '
    + 'Definition selbst gehostet und steht meist im selben LAN oder Docker-Netz, ein Opt-in '
    + 'haette jede Bestandsanbindung beim Update gekappt. Damit ist der Default bereits der '
    + 'Wert, den der Wizard setzen wuerde. Wer ihn umdreht, HAERTET bewusst und fasst die .env '
    + 'ohnehin von Hand an. Eine Checkbox waere hier ausserdem invertiert beschriftet ("private '
    + 'Ziele SPERREN") und damit die einzige im Wizard, die man rueckwaerts liest.',
  WEBDAV_BACKUP_ALLOW_PRIVATE_NETWORK:
    'Default true wie DMS_ALLOW_PRIVATE_NETWORK, aus denselben Gruenden. Eine im Wizard '
    + 'eingetragene WEBDAV_BACKUP_URL steht ausserdem in der .env und faellt nie unter die Sperre.',
  IMMICH_ALLOW_PRIVATE_NETWORK:
    'Default true wie DMS_ALLOW_PRIVATE_NETWORK, aus denselben Gruenden; Immich selbst wird in '
    + 'der App verbunden.',

  // Der Wizard erzeugt die Schluessel selbst und schreibt sie in die .env. Die
  // _FILE-Varianten sind fuer Betreiber, die Secrets ausserhalb der .env halten.
  SESSION_SECRET_FILE:
    'Fuer Docker/Podman-Secrets: der Wizard schreibt SESSION_SECRET in die .env, und beides '
    + 'zugleich bricht den Start ab. Wer das Secret aus einer Datei liest, pflegt es von Hand.',
  DB_ENCRYPTION_KEY_FILE:
    'Wie SESSION_SECRET_FILE. Ein vom Wizard erzeugter Schluessel in der .env und eine Datei '
    + 'daneben waeren zwei Quellen fuer denselben Schluessel; die App bricht dann ab, statt zu raten.',

  // Werden zur Laufzeit erzeugt und in der Datenbank abgelegt.
  VAPID_PUBLIC_KEY: 'Wird bei Erstnutzung automatisch erzeugt; nur VAPID_SUBJECT ist konfigurierbar.',
  VAPID_PRIVATE_KEY: 'Wird bei Erstnutzung automatisch erzeugt.',

  // Legacy: der Wetter-Default ist seit 2026-06-07 Open-Meteo ohne Schlüssel,
  // und der Provider ist in der App-UI nicht mehr wählbar.
  OPENWEATHER_API_KEY: 'Legacy-Wetterprovider; Default ist Open-Meteo ohne Schlüssel.',
  OPENWEATHER_CITY: 'Legacy-Wetterprovider.',
  OPENWEATHER_UNITS: 'Legacy-Wetterprovider.',
  OPENWEATHER_LANG: 'Legacy-Wetterprovider.',

  // In der App einzurichten, nicht bei der Installation: der Bildschirmschoner
  // (#693) wird unter Einstellungen → Haushalt → Integrationen → Immich
  // verbunden, samt Verbindungstest und Vorschau. Ein API-Schlüssel im Wizard
  // hieße, ihn vor der ersten Anmeldung zu erfragen - und Immich läuft bei den
  // meisten noch gar nicht, wenn Yuvomi installiert wird. Die Env-Variablen
  // bleiben als zweiter Weg für Setups, die alles deklarativ halten.
  IMMICH_URL: 'In der App unter Haushalt → Integrationen → Immich einzurichten; Env ist der deklarative Zweitweg.',
  // Benachrichtigungskanaele entstehen in der App, lange nach der Installation.
  // Anders als bei ICS-Abos und Rezept-Spiegeln scheitert der LAN-Fall hier
  // nicht stumm: das Kanalformular lehnt eine private Adresse ab und nennt den
  // Schalter in der Meldung (GHSA-f4w5-ggcc-7m5c). Im Wizard waere er eine Frage
  // zu einem Kanal, den es noch nicht gibt.
  NOTIFICATION_ALLOW_PRIVATE_NETWORK:
    'SSRF-Opt-in fuer Benachrichtigungskanaele; der Kanal wird in der App angelegt und das '
    + 'Formular nennt den Schalter, wenn es eine private Adresse ablehnt.',
  IMMICH_API_KEY: 'Geheimnis, das in der App gesetzt und dort auch getestet wird.',
  IMMICH_SCREENSAVER_ALBUM_ID: 'Optionale Album-Einschränkung, in der App wählbar.',
  // Ab Werk AUS (leer = nichts geht hinaus, kein Knopf): fuer jede vom Wizard
  // erzeugte Installation ist "nicht gesetzt" der richtige Wert. Einschalten
  // ist eine bewusste Entscheidung des Betreibers, einen fremden Dienst mit dem
  // Hash der Adressen seiner Mitglieder zu befragen (docs/SCOPE.md) - die gehoert
  // nicht als weitere Frage vor die erste Anmeldung.
  GRAVATAR_BASE_URL:
    'Optionaler Gravatar-Import, ab Werk aus (leer); wer ihn will, setzt die Basis-URL '
    + '(gravatar.com oder ein Libravatar-Spiegel) bewusst in der .env - keine Frage fuer den Wizard.',

  // Betriebs-Feinjustage, keine Installationsentscheidung.
  LOG_LEVEL: 'Betriebs-Feinjustage.',
  STATIC_BROTLI: 'Betriebs-Feinjustage.',
  ENABLE_API_DOCS: 'Betriebs-Feinjustage.',
  MCP_INTERNAL_BASE_URL: 'Betriebs-Feinjustage.',
  RATE_LIMIT_WINDOW_MS: 'Betriebs-Feinjustage.',
  RATE_LIMIT_MAX_ATTEMPTS: 'Betriebs-Feinjustage.',
  BIND_ADDRESS:
    'Nur fuer den Betrieb ohne Container: im Container muss die App auf allen Interfaces '
    + 'lauschen, sonst erreicht das veroeffentlichte Port-Mapping sie nicht. Der Wizard erzeugt '
    + 'ausschliesslich Container-Installationen, dort waere jeder gesetzte Wert ein Ausfall.',
  BACKUP_UPLOAD_LIMIT:
    'Betriebs-Feinjustage: Body-Limit fuer den Restore-Upload im Admin-UI, nur beim '
    + 'Zurueckspielen einer ueberdimensionierten Datenbank relevant.',
  OIDC_TOKEN_AUTH_METHOD:
    'Interop-Ausweg fuer einen Anbieter, der die automatische Wahl der Client-Authentifizierung '
    + 'mit invalid_client beantwortet (#2144). Leer ist fuer jede neue Installation richtig, und '
    + 'der Wizard kennt den Anbieter nicht: ein Feld waere eine Frage, die niemand vor der ersten '
    + 'Anmeldung beantworten kann. Ein Schema-Eintrag ohne Feld verbietet der Guard weiter unten.',
  OIDC_PREVIOUS_ISSUER:
    'Nur fuer den Umzug eines schon eingerichteten Anbieters auf eine neue Adresse: nennt die alte, '
    + 'bis alle Konten umgebunden sind, und kommt dann wieder weg. Eine neue Installation hat keine '
    + 'alte Adresse. Ein Schema-Eintrag ohne Feld verbietet der Guard weiter unten.',
  DB_ENCRYPTION_AUTO_KEY:
    'Schaltet nur das Erzeugen eines Schluessels beim ersten Start ab (server/utils/auto-secrets.js). '
    + 'Der Wizard schreibt DB_ENCRYPTION_KEY immer selbst in die .env, dort erzeugt die App also nie '
    + 'einen - der Schalter haette in jeder Wizard-Installation keine Wirkung, und ein Feld dafuer '
    + 'waere eine Frage ohne Folge. Er ist fuer Installationen ohne Wizard (Kataloge, Compose von Hand).',
  DB_ALLOW_NEWER_SCHEMA:
    'Notfallschalter, keine Installationsentscheidung: laesst eine aeltere App auf einer '
    + 'neueren Datenbank starten, obwohl das dabei Geschriebene beim naechsten Update verloren '
    + 'gehen kann. Im Wizard waere er eine Einladung, ihn vorsorglich zu setzen.',
};

/** Alle in .env.example dokumentierten Variablennamen, auch die auskommentierten. */
function documentedKeys() {
  const src = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  // Mindestens zwei Zeichen, damit auch TZ mitgezählt wird.
  return [...new Set([...src.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=/gm)].map(m => m[1]))].sort();
}

/** Die Keys, die install.html tatsächlich an /api/save-env sendet. */
function sentKeys() {
  const src = readFileSync(new URL('../tools/installer/install.html', import.meta.url), 'utf8');
  const fn = src.match(/function buildEnv\(\)\s*\{\s*return\s*\{([\s\S]*?)\n\s*\};/);
  assert.ok(fn, 'buildEnv() in install.html nicht gefunden');
  return new Set([...fn[1].matchAll(/(?:^|[\s,{])([A-Z][A-Z0-9_]*)\s*:/g)].map(m => m[1]));
}

test('jede in .env.example dokumentierte Variable ist im Installer oder bewusst ausgenommen', () => {
  const schema = new Set(ENV_SCHEMA.map(e => e.key));
  const undecided = documentedKeys().filter(
    key => !schema.has(key) && !(key in INTENTIONALLY_NOT_IN_INSTALLER)
  );
  assert.deepEqual(undecided, [],
    'Diese Variablen stehen in .env.example, aber weder im ENV_SCHEMA noch in '
    + 'INTENTIONALLY_NOT_IN_INSTALLER. Entscheide bewusst: ins Schema aufnehmen '
    + `oder mit Begründung ausnehmen. Offen: ${undecided.join(', ')}`);
});

test('die Ausnahmekarte enthält keine Karteileichen und jede Ausnahme trägt eine Begründung', () => {
  // Eine Ausnahme für eine Variable, die es nicht mehr gibt, ist ein Loch: sie
  // deckt später stillschweigend einen wiederverwendeten Namen.
  const documented = new Set(documentedKeys());
  const schema = new Set(ENV_SCHEMA.map(e => e.key));
  for (const [key, reason] of Object.entries(INTENTIONALLY_NOT_IN_INSTALLER)) {
    assert.ok(documented.has(key), `${key} ist ausgenommen, steht aber nicht (mehr) in .env.example`);
    assert.ok(!schema.has(key), `${key} ist ausgenommen und steht trotzdem im ENV_SCHEMA`);
    assert.ok(typeof reason === 'string' && reason.length > 15, `${key} braucht eine echte Begründung`);
  }
});

// ── Regel-Guard: ENV_SCHEMA ⇄ Portainer-Compose ─────────────────────────────
//
// Dieselbe Klasse Drift wie oben, nur ein Ziel weiter. Portainer zählt jede
// Variable von Hand auf und hat kein `env_file`: was hier nicht steht, kann ein
// Portainer-Nutzer überhaupt nicht setzen. So fehlten 28 von 55 Schema-Keys -
// darunter OIDC_* komplett, alle WEBDAV_BACKUP_* und BASE_URL, ohne das keine
// einzige Passwort-Reset-Mail rausgeht.
//
// Die bestehenden Portainer-Tests prüfen je eine Feature-Gruppe (Google Drive,
// Dokument-WebDAV, lokaler Speicher). Eine Gruppe, an die niemand denkt, prüft
// auch niemand. Dieser Guard dreht das um: er geht vom Schema aus, nicht von
// einer Liste, und zwingt bei jedem neuen Key eine Entscheidung.

const NOT_IN_PORTAINER = {
  DATA_DIR:
    'Host-Pfad für einen Bind-Mount. Portainer nutzt das benannte Volume oikos_data '
    + '(Legacy-Slug, damit bestehende Stacks an Ort und Stelle aktualisieren statt ihre '
    + 'Daten zu verwaisen). Als Env durchgereicht wäre der Wert wirkungslos und irreführend.',
  OIKOS_HTTP_PORT:
    'Host-Port, keine App-Variable: die App im Container hört immer auf 3000. '
    + 'Steht deshalb im ports-Mapping (${OIKOS_HTTP_PORT:-3000}:3000), nicht unter environment.',
  DOCUMENT_STORAGE_LOCAL_DIR:
    'Host-Ordner des optionalen Dokument-Mounts. Steht im volumes-Block als Bind-Quelle '
    + '(dort auskommentiert), nicht unter environment - die App liest den Container-Pfad '
    + 'DOCUMENT_STORAGE_LOCAL_PATH.',
};

function portainerSource() {
  return readFileSync(new URL('../docs/docker-compose.portainer.yml', import.meta.url), 'utf8');
}

test('jeder Schema-Key erreicht die Portainer-Compose oder ist begründet ausgenommen', () => {
  const src = portainerSource();
  const missing = ENV_SCHEMA
    .map(e => e.key)
    .filter(key => !new RegExp(`^\\s+- "?${key}=`, 'm').test(src) && !(key in NOT_IN_PORTAINER));
  assert.deepEqual(missing, [],
    'Diese Schema-Keys kommen bei einem Portainer-Deployment nie an. Entweder unter '
    + `environment aufnehmen oder mit Begründung in NOT_IN_PORTAINER: ${missing.join(', ')}`);
});

test('die Portainer-Ausnahmekarte trägt keine Karteileichen', () => {
  const schema = new Set(ENV_SCHEMA.map(e => e.key));
  const src = portainerSource();
  for (const [key, reason] of Object.entries(NOT_IN_PORTAINER)) {
    assert.ok(schema.has(key), `${key} ist ausgenommen, steht aber nicht (mehr) im ENV_SCHEMA`);
    assert.ok(typeof reason === 'string' && reason.length > 40, `${key} braucht eine echte Begründung`);
    assert.doesNotMatch(src, new RegExp(`^\\s+- "?${key}=`, 'm'),
      `${key} ist als Ausnahme geführt und steht trotzdem unter environment`);
  }
  // Die beiden Ausnahmen, die an anderer Stelle der Datei landen, müssen dort
  // auch wirklich stehen - sonst deckt die Begründung ein echtes Loch.
  assert.match(src, /\$\{OIKOS_HTTP_PORT:-3000\}:3000/,
    'OIKOS_HTTP_PORT ist als "steht im ports-Mapping" ausgenommen, fehlt dort aber');
  assert.match(src, /\$\{DOCUMENT_STORAGE_LOCAL_DIR:-/,
    'DOCUMENT_STORAGE_LOCAL_DIR ist als "steht im volumes-Block" ausgenommen, fehlt dort aber');
});

test('BASE_URL steht in jedem Deploy-Ziel, das Variablen von Hand aufzählt', () => {
  // Ohne BASE_URL versendet der Server keine Passwort-Reset-Links (der
  // Request-Host-Header wird bewusst nicht vertraut, gegen Reset-Poisoning).
  // Das Ergebnis ist eine Funktion, die stumm nichts tut.
  assert.match(portainerSource(), /^\s+- BASE_URL=\$\{BASE_URL:-\}/m,
    'Portainer-Compose reicht BASE_URL nicht durch');
  const unraid = readFileSync(new URL('../templates/yuvomi.xml', import.meta.url), 'utf8');
  assert.match(unraid, /Target="BASE_URL"/, 'Unraid deklariert BASE_URL nicht');
});

test('jeder Schema-Key ist in .env.example dokumentiert', () => {
  // Die Gegenrichtung: was der Installer schreibt, muss auffindbar sein. Sonst
  // steht der Wert in der .env und niemand weiss, wofür.
  const documented = new Set(documentedKeys());
  const undocumented = ENV_SCHEMA.map(e => e.key).filter(key => !documented.has(key));
  assert.deepEqual(undocumented, [], `Nicht in .env.example dokumentiert: ${undocumented.join(', ')}`);
});

test('jeder Schema-Key landet auch im gesendeten env-Objekt', () => {
  // Genau hier fiel WEBDAV_BACKUP_KEEP durch: seit Monaten im Schema, mit
  // Default '7', null Vorkommen in install.html - der Default war Fiktion.
  const sent = sentKeys();
  const missing = ENV_SCHEMA.filter(e => e.writeToEnv).map(e => e.key).filter(key => !sent.has(key));
  assert.deepEqual(missing, [],
    `Im ENV_SCHEMA, aber von install.html nie gesendet: ${missing.join(', ')}`);
});

test('das gesendete env-Objekt erfindet keine Keys ausserhalb des Schemas', () => {
  const schema = new Set(ENV_SCHEMA.map(e => e.key));
  const extra = [...sentKeys()].filter(key => !schema.has(key));
  assert.deepEqual(extra, [],
    `install.html sendet Keys ohne Schema-Eintrag (sanitizeEnv wirft sie weg): ${extra.join(', ')}`);
});

/* Jeder Schluessel, den buildEnv() schreibt, hat ein Eingabefeld.
 *
 * MAX_UPLOAD_MB stand im Schema, in S und in buildEnv - die beiden Guards
 * darueber waren gruen. Nur schrieb keine Zeile im Wizard je etwas in
 * S.MAX_UPLOAD_MB: der Wert ging immer leer hinaus, und wer groessere Dateien
 * wollte, musste die .env von Hand anfassen. "Wird gesendet" heisst nicht
 * "laesst sich einstellen".
 *
 * Der Guard geht deshalb vom gesendeten Wert zurueck zu seiner Quelle: fuer
 * jedes `KEY: S.prop` in buildEnv() sammelt er die Zuweisungen an S.prop
 * (auch als Objekt-Eigenschaft, etwa oidcCore), folgt lokalen Variablen und
 * aufgerufenen Funktionen bis zur Tiefe 3 und verlangt am Ende ein $('id'),
 * dessen id im Markup ein <input>, <select> oder <textarea> ist. Was
 * absichtlich aus einer ENTSCHEIDUNG statt aus einem Feld abgeleitet wird,
 * steht mit Begruendung und dem steuernden Feld in der Ausnahmekarte. */
const DERIVED_NOT_TYPED = {
  SESSION_SECURE: {
    control: 'adv-proxy',
    reason: 'Folgt aus der Proxy-Wahl im Grundkonfigurations-Schritt (Literal je Zweig): '
      + 'ein eigenes Feld liesse sichere Cookies und Proxy-Wahl auseinanderlaufen.',
  },
  TRUST_PROXY: {
    control: 'adv-proxy',
    reason: 'Folgt aus derselben Proxy-Wahl wie SESSION_SECURE; die beiden Werte gibt es '
      + 'nur als Paar, ein Feld je Wert erlaubte unsinnige Kombinationen.',
  },
};

function fieldSources() {
  const html = readFileSync(new URL('../tools/installer/install.html', import.meta.url), 'utf8');
  const script = html.slice(html.indexOf('<script type="module">'));
  const body = script.match(/function buildEnv\(\)\s*\{\s*return\s*\{([\s\S]*?)\n\s*\};/);
  assert.ok(body, 'buildEnv() in install.html nicht gefunden');
  const pairs = [...body[1].matchAll(/\b([A-Z][A-Z0-9_]*)\s*:\s*S\.(\w+)/g)].map(m => [m[1], m[2]]);
  // Steuernde Felder: Eingabeelemente und Radiogruppen (das Segment fuer den
  // Zugriff, #adv-proxy, ist seit 2026-10-29 eine Gruppe nativer Radios).
  const controls = new Set([
    ...[...html.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m => m[1]),
    ...[...html.matchAll(/<div\b[^>]*\bid="([^"]+)"[^>]*\brole="radiogroup"/g)].map(m => m[1]),
  ]);
  const esc = str => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const all = re => [...script.matchAll(re)].map(m => m[1]);
  const expand = (expr, depth, seen) => {
    let text = expr;
    if (depth === 0) return text;
    for (const [, name, call] of expr.matchAll(/\b([a-z]\w*)\b(\s*\()?/g)) {
      if (seen.has(name)) continue;
      seen.add(name);
      const parts = call
        ? all(new RegExp(`\\nfunction ${esc(name)}\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\n\\}`, 'g'))
        : all(new RegExp(`\\b(?:const|let)\\s+(?:[^;]*?[\\s,])?${esc(name)}\\s*=(?!=)([^;]*);`, 'g'));
      for (const part of parts) text += ' ' + expand(part, depth - 1, seen);
    }
    return text;
  };
  const fields = new Map();
  for (const [key, prop] of pairs) {
    const ids = new Set();
    const sources = [
      ...all(new RegExp(`\\bS\\.${esc(prop)}\\s*=(?!=)([\\s\\S]*?);`, 'g')),
      ...all(new RegExp(`(?:^|[\\s{,])${esc(prop)}\\s*:\\s*([^,\\n}]+)`, 'g')),
    ];
    for (const src of sources) {
      for (const [, id] of expand(src, 3, new Set()).matchAll(/\$\('([\w-]+)'\)/g)) {
        if (controls.has(id)) ids.add(id);
      }
    }
    fields.set(key, ids);
  }
  return { fields, controls, script };
}

test('jeder von buildEnv geschriebene Schluessel hat ein Eingabefeld oder eine begruendete Ausnahme', () => {
  const { fields } = fieldSources();
  // Ein Scanner, der nichts findet, darf nicht urteilen.
  assert.ok(fields.size >= 50, `nur ${fields.size} Schluessel in buildEnv() erkannt - der Leser greift nicht`);
  const withField = [...fields.values()].filter(ids => ids.size > 0).length;
  assert.ok(withField >= 50, `nur ${withField} Schluessel mit Feld erkannt - die Aufloesung greift nicht`);

  const orphans = [...fields].filter(([key, ids]) => ids.size === 0 && !(key in DERIVED_NOT_TYPED)).map(([key]) => key);
  assert.deepEqual(orphans, [],
    `buildEnv() schreibt diese Schluessel, aber kein Feld im Wizard setzt sie: ${orphans.join(', ')}. `
    + 'Feld anlegen (und im Klick-Handler in S schreiben) oder mit Begruendung in DERIVED_NOT_TYPED.');
});

test('die Ausnahmekarte der feldlosen Schluessel traegt keine Karteileichen', () => {
  const { fields, controls, script } = fieldSources();
  for (const [key, { control, reason }] of Object.entries(DERIVED_NOT_TYPED)) {
    assert.ok(fields.has(key), `${key} ist ausgenommen, wird von buildEnv() aber gar nicht geschrieben`);
    assert.equal(fields.get(key).size, 0, `${key} hat inzwischen ein Feld - die Ausnahme deckt nichts mehr`);
    assert.ok(controls.has(control), `${key}: das steuernde Feld #${control} gibt es nicht`);
    assert.ok(script.includes(`$('${control}')`), `${key}: #${control} wird im Skript nie gelesen`);
    assert.ok(reason.length > 30, `${key} braucht eine echte Begruendung`);
  }
});

test('das Upload-Limit prueft dieselben Grenzen wie der Server und meldet am Feld', () => {
  // Der Server rundet ab und klemmt still auf MIN_MB..MAX_MB
  // (server/utils/upload-limit.js). Nimmt der Wizard mehr an, steht in der .env
  // ein Wert, den die App nie benutzt - geprueft wird deshalb gegen die
  // Konstanten dort, nicht gegen eine abgeschriebene Zahl.
  const { MIN_MB: min, MAX_MB: max } = uploadLimits;
  const def = String(uploadLimits.DEFAULT_MB);
  assert.ok(min && max && def, 'Grenzen in upload-limit.js nicht gefunden');
  assert.equal(ENV_SCHEMA.find(e => e.key === 'MAX_UPLOAD_MB').default, def, 'Schema-Default weicht vom Server ab');

  const html = readFileSync(new URL('../tools/installer/install.html', import.meta.url), 'utf8');
  const handler = html.slice(html.indexOf("$('storage-next').addEventListener"));
  const block = handler.slice(0, handler.indexOf('\n});'));
  const cond = block.match(/if \((maxUpload && [^\n]+)\) \{\s*\n\s*fail\('storage-err', t\('storage\.errMaxUpload'\), 'adv-max-upload'\);/);
  assert.ok(cond, 'storage-next prueft adv-max-upload nicht mit Meldung am Feld');
  assert.match(block, /S\.MAX_UPLOAD_MB = maxUpload;/, 'der gepruefte Wert wird nicht in S geschrieben');
  // Die Bedingung AUSFUEHREN, nicht nachlesen.
  // untouched() ist ohne Rerun immer false (Erstinstallation: alles wird geprueft).
  const rejects = maxUpload => new Function('maxUpload', 'untouched', `return Boolean(${cond[1]});`)(maxUpload, () => false);
  for (const ok of ['', String(min), String(def), String(max)]) assert.equal(rejects(ok), false, `${JSON.stringify(ok)} muss durchgehen`);
  for (const bad of [String(min - 1), String(max + 1), '7.5', '1e2', '-5', 'abc', '05']) {
    assert.ok(rejects(bad), `${JSON.stringify(bad)} muss abgelehnt werden - der Server naehme etwas anderes`);
  }
  const placeholder = html.match(/<input[^>]*id="adv-max-upload"[^>]*>/)?.[0].match(/placeholder="(\d+)"/)?.[1];
  assert.equal(placeholder, def, 'der Platzhalter muss den Server-Default zeigen');
});

test('ENV_SCHEMA enthält alle Original-Keys, TZ, OIKOS_HTTP_PORT, P5, Subscriptions und Dokument-WebDAV', () => {
  assert.equal(ENV_SCHEMA.length, TOTAL_KEYS);
  const keys = ENV_SCHEMA.map(e => e.key);
  for (const k of ORIGINAL_KEYS) {
    assert.ok(keys.includes(k), `Key fehlt: ${k}`);
  }
  for (const k of UPLOAD_KEYS) {
    assert.ok(keys.includes(k), `Key fehlt: ${k}`);
  }
  for (const k of GOOGLE_DRIVE_KEYS) {
    assert.ok(keys.includes(k), `Google-Drive-Key fehlt: ${k}`);
  }
  for (const k of OUTLOOK_KEYS) {
    assert.ok(keys.includes(k), `Outlook-Key fehlt: ${k}`);
  }
  assert.ok(keys.includes('TZ'), 'Key fehlt: TZ');
  assert.ok(keys.includes('OIKOS_HTTP_PORT'), 'Key fehlt: OIKOS_HTTP_PORT');
  for (const k of P5_KEYS) {
    assert.ok(keys.includes(k), `P5-Key fehlt: ${k}`);
  }
  for (const k of SUBSCRIPTION_KEYS) {
    assert.ok(keys.includes(k), `Subscription-Key fehlt: ${k}`);
  }
  for (const k of DOCUMENT_STORAGE_KEYS) {
    assert.ok(keys.includes(k), `Dokument-WebDAV-Key fehlt: ${k}`);
  }
  for (const k of DOCUMENT_STORAGE_LOCAL_KEYS) {
    assert.ok(keys.includes(k), `Dokument-Local-Key fehlt: ${k}`);
  }
  for (const k of [...EMAIL_KEYS, ...WEBDAV_BACKUP_KEYS, ...WIZARD_EXTRA_KEYS]) {
    assert.ok(keys.includes(k), `Wizard-Ausbau-Key fehlt: ${k}`);
  }
});

test('die Home-Assistant-Werte stehen optional am Ende der oidc-Gruppe und werden vorbelegt', () => {
  const keys = ENV_SCHEMA.map(e => e.key);
  for (const key of HOMEASSISTANT_KEYS) {
    const e = ENV_SCHEMA.find(x => x.key === key);
    assert.ok(e, `${key} fehlt im ENV_SCHEMA`);
    assert.equal(e.type, 'user', `${key}: type`);
    assert.equal(e.group, 'oidc', `${key}: group`);
    assert.equal(e.required, false, `${key}: required`);
    assert.equal(e.writeToEnv, true, `${key}: writeToEnv`);
    assert.ok(!e.secret, `${key} ist eine Adresse, kein Secret`);
    assert.ok(RERUN_PREFILL_KEYS.includes(key), `${key} fehlt in RERUN_PREFILL_KEYS - ein Rerun verlöre den Wert`);
  }
  // Direkt nach den OIDC-Eintraegen, als Ende der oidc-Gruppe - dieselbe
  // Reihenfolge wie in .env.example.
  const oidc = ENV_SCHEMA.filter(e => e.group === 'oidc').map(e => e.key);
  assert.deepEqual(oidc.slice(-2), HOMEASSISTANT_KEYS);
  const first = keys.indexOf(oidc[0]);
  assert.deepEqual(keys.slice(first, first + oidc.length), oidc, 'die oidc-Gruppe steht nicht am Stueck');
});

test('E-Mail/SMTP-Keys sind optional, das Passwort ist ein Secret', () => {
  for (const key of EMAIL_KEYS) {
    const entry = ENV_SCHEMA.find(e => e.key === key);
    assert.ok(entry, `${key} nicht in ENV_SCHEMA`);
    assert.equal(entry.writeToEnv, true, `${key}.writeToEnv ist nicht true`);
    assert.equal(entry.group, 'email', `${key} muss group 'email' haben`);
  }
  const pass = ENV_SCHEMA.find(e => e.key === 'EMAIL_SMTP_PASS');
  assert.equal(pass.secret, true, 'EMAIL_SMTP_PASS muss als Secret markiert sein');
  const secure = ENV_SCHEMA.find(e => e.key === 'EMAIL_SMTP_SECURE');
  assert.equal(secure.default, 'starttls', 'EMAIL_SMTP_SECURE-Default muss starttls sein');
});

test('WebDAV-Backup-Keys sind optional, standardmäßig deaktiviert, Passwort maskiert', () => {
  for (const key of WEBDAV_BACKUP_KEYS) {
    const entry = ENV_SCHEMA.find(e => e.key === key);
    assert.ok(entry, `${key} nicht in ENV_SCHEMA`);
    assert.equal(entry.writeToEnv, true, `${key}.writeToEnv ist nicht true`);
    assert.equal(entry.group, 'backup', `${key} muss group 'backup' haben`);
  }
  const enabled = ENV_SCHEMA.find(e => e.key === 'WEBDAV_BACKUP_ENABLED');
  assert.equal(enabled.default, 'false');
  const pass = ENV_SCHEMA.find(e => e.key === 'WEBDAV_BACKUP_PASSWORD');
  assert.equal(pass.secret, true, 'WEBDAV_BACKUP_PASSWORD muss als Secret markiert sein');
});

test('BASE_URL und VAPID_SUBJECT sind schreibbar mit leerem Default', () => {
  for (const key of WIZARD_EXTRA_KEYS) {
    const entry = ENV_SCHEMA.find(e => e.key === key);
    assert.ok(entry, `${key} nicht in ENV_SCHEMA`);
    assert.equal(entry.writeToEnv, true, `${key}.writeToEnv ist nicht true`);
    assert.equal(entry.default, '', `${key}-Default muss leer sein`);
  }
});

test('Lokaler Dokumentspeicher ist optional, standardmäßig deaktiviert und hat den Pfad-Default /documents', () => {
  for (const key of DOCUMENT_STORAGE_LOCAL_KEYS) {
    const entry = ENV_SCHEMA.find(e => e.key === key);
    assert.ok(entry, `${key} nicht in ENV_SCHEMA`);
    assert.equal(entry.required, false, `${key} muss optional sein`);
    assert.equal(entry.type, 'default', `${key} muss type 'default' haben`);
    assert.equal(entry.writeToEnv, true, `${key}.writeToEnv ist nicht true`);
  }
  const enabled = ENV_SCHEMA.find(e => e.key === 'DOCUMENT_STORAGE_LOCAL_ENABLED');
  assert.equal(enabled.default, 'false');
  const path = ENV_SCHEMA.find(e => e.key === 'DOCUMENT_STORAGE_LOCAL_PATH');
  assert.equal(path.default, '/documents');
});

test('Web-Installer zeigt, sammelt und sendet die lokalen Dokumentspeicher-Werte', () => {
  const src = readFileSync(new URL('../tools/installer/install.html', import.meta.url), 'utf8');
  for (const id of ['adv-document-local-enable', 'adv-document-local-path']) {
    assert.match(src, new RegExp(`id="${id}"`), `Web-Installer-Feld fehlt: ${id}`);
  }
  for (const key of DOCUMENT_STORAGE_LOCAL_KEYS) {
    assert.match(src, new RegExp(`${key}:\\s*S\\.${key}`), `Web-Installer sendet ${key} nicht`);
    assert.match(src, new RegExp(`${key}:\\s*''`), `Web-Installer-State fehlt ${key}`);
  }
});

test('CLI-Installer sammelt und schreibt die lokalen Dokumentspeicher-Werte', () => {
  const src = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
  for (const key of DOCUMENT_STORAGE_LOCAL_KEYS) {
    assert.match(src, new RegExp(`^${key}=`, 'm'), `CLI-Installer schreibt ${key} nicht in .env`);
  }
});

test('.env.example dokumentiert die lokalen Dokumentspeicher-Werte', () => {
  const src = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  for (const key of DOCUMENT_STORAGE_LOCAL_KEYS) {
    assert.match(src, new RegExp(`^#?\\s*${key}=`, 'm'), `.env.example fehlt ${key}`);
  }
});

test('Unraid deklariert die lokalen Dokumentspeicher-Werte advanced und optional', () => {
  const src = readFileSync(new URL('../templates/yuvomi.xml', import.meta.url), 'utf8');
  for (const key of DOCUMENT_STORAGE_LOCAL_KEYS) {
    const config = src.match(new RegExp(`<Config[^>]+Target="${key}"[^>]*>`));
    assert.ok(config, `Unraid fehlt ${key}`);
    assert.match(config[0], /Display="advanced"/, `${key} muss advanced sein`);
    assert.match(config[0], /Required="false"/, `${key} muss optional sein`);
  }
});

test('Portainer Compose reicht die lokalen Dokumentspeicher-Werte durch', () => {
  const src = readFileSync(new URL('../docs/docker-compose.portainer.yml', import.meta.url), 'utf8');
  for (const key of DOCUMENT_STORAGE_LOCAL_KEYS) {
    assert.match(
      src,
      new RegExp(`- ${key}=\\$\\{${key}:-`),
      `Portainer Compose fehlt ${key}`
    );
  }
});

test('Lokale Dokumentspeicher-Werte erzeugen keine TrueNAS- oder Umbrel-Fragen', () => {
  for (const path of [
    '../deploy/truenas/questions.yaml',
    '../deploy/truenas/templates/docker-compose.yaml',
    '../deploy/umbrel/docker-compose.yml',
    '../deploy/umbrel/umbrel-app.yml',
  ]) {
    const src = readFileSync(new URL(path, import.meta.url), 'utf8');
    for (const key of DOCUMENT_STORAGE_LOCAL_KEYS) {
      assert.doesNotMatch(src, new RegExp(key), `${path} darf ${key} nicht explizit deklarieren`);
    }
  }
});

test('Jedes Container-Deployment schreibt Backups nach /backups (issue #579)', () => {
  // Ohne BACKUP_DIR fällt die App auf ihren Bare-Metal-Default './backups' zurück,
  // also /app/backups im Container - ausserhalb des gemounteten Volumes und für den
  // node-User nicht anlegbar. Das Image setzt den Default deshalb selbst, und jeder
  // Descriptor mit einem /backups-Mount muss die Variable passend belegen.
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.match(
    dockerfile,
    /^ENV BACKUP_DIR=\/backups$/m,
    'Dockerfile muss BACKUP_DIR=/backups als Image-Default setzen'
  );

  for (const path of [
    '../docker-compose.yml',
    '../podman-compose.yml',
    '../docs/docker-compose.portainer.yml',
    '../deploy/umbrel/docker-compose.yml',
  ]) {
    const src = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.match(src, /:\/backups(:Z)?$/m, `${path} mountet kein /backups`);
    assert.match(src, /- BACKUP_DIR=\/backups$/m, `${path} setzt BACKUP_DIR nicht auf /backups`);
  }

  const truenas = readFileSync(
    new URL('../deploy/truenas/templates/docker-compose.yaml', import.meta.url),
    'utf8'
  );
  assert.match(truenas, /add_env\("BACKUP_DIR", "\/backups"\)/, 'TrueNAS setzt BACKUP_DIR nicht');

  const quadlet = readFileSync(new URL('../tools/quadlet/oikos.container', import.meta.url), 'utf8');
  assert.match(quadlet, /^Environment=BACKUP_DIR=\/backups$/m, 'Quadlet setzt BACKUP_DIR nicht');

  const unraid = readFileSync(new URL('../templates/yuvomi.xml', import.meta.url), 'utf8');
  const backupVar = unraid.match(/<Config[^>]+Target="BACKUP_DIR"[^>]*>[^<]*/);
  assert.ok(backupVar, 'Unraid deklariert BACKUP_DIR nicht');
  assert.match(backupVar[0], /Default="\/backups"/, 'Unraid BACKUP_DIR muss /backups defaulten');
  assert.match(unraid, /Target="\/backups"[^>]+Type="Path"/, 'Unraid mountet kein /backups');
});

test('Das Image legt die Datenbank ohne DB_PATH auf das /data-Volume', () => {
  // Ohne DB_PATH fiele die App auf ihren Bare-Metal-Default zurueck: yuvomi.db im
  // Projektverzeichnis, also /app im Container. Dort darf der node-User nichts
  // anlegen; die automatisch erzeugten Secrets (.secrets neben der Datenbank)
  // scheitern mit EACCES und der Container beendet sich. Ein schlichtes
  // `docker run -v daten:/data` muss trotzdem starten und auf dem Volume schreiben.
  const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  assert.match(
    dockerfile,
    /^ENV DB_PATH=\/data\/yuvomi\.db$/m,
    'Dockerfile muss DB_PATH=/data/yuvomi.db als Image-Default setzen'
  );
  const imageDefault = dockerfile.match(/^ENV DB_PATH=(.+)$/m)[1];
  const { dbPath } = resolveDbPath({ DB_PATH: imageDefault });
  assert.equal(path.dirname(dbPath), '/data', 'Image-Default muss auf dem /data-Volume landen');
  assert.match(dockerfile, /mkdir -p \/data /, 'Dockerfile legt /data nicht an');
});

test('Wer die .env in den Container laedt, pinnt MODULES_DIR auf /app/modules', () => {
  // Dieselbe Klasse wie #579: die App liest MODULES_DIR selbst (services/modules.js)
  // und meint das Verzeichnis IM Container. Docker, Podman und Quadlet reichen die
  // .env an den Container weiter; ohne Pin zeigte ein Host-Pfad aus der .env die
  // App auf einen Ordner, den niemand gemountet hat, und abgelegte Module blieben
  // unsichtbar. Portainer, Umbrel, TrueNAS und Unraid laden keine .env in den
  // Container und sind deshalb nicht Teil dieser Pruefung.
  for (const path of ['../docker-compose.yml', '../podman-compose.yml']) {
    const src = readFileSync(new URL(path, import.meta.url), 'utf8');
    assert.match(src, /:\/app\/modules(:Z)?$/m, `${path} mountet kein /app/modules`);
    assert.match(src, /^\s*- MODULES_DIR=\/app\/modules$/m, `${path} pinnt MODULES_DIR nicht auf /app/modules`);
  }
  const quadlet = readFileSync(new URL('../tools/quadlet/oikos.container', import.meta.url), 'utf8');
  assert.match(quadlet, /:\/app\/modules(:Z)?$/m, 'Quadlet mountet kein /app/modules');
  assert.match(quadlet, /^Environment=MODULES_DIR=\/app\/modules$/m, 'Quadlet pinnt MODULES_DIR nicht auf /app/modules');
});

test('TZ und OIKOS_HTTP_PORT haben writeToEnv: true', () => {
  for (const key of ['TZ', 'OIKOS_HTTP_PORT']) {
    const entry = ENV_SCHEMA.find(e => e.key === key);
    assert.ok(entry, `${key} nicht in ENV_SCHEMA`);
    assert.equal(entry.writeToEnv, true, `${key}.writeToEnv ist nicht true`);
  }
});

test('Dokument-WebDAV ist optional, standardmäßig deaktiviert und maskiert das Passwort', () => {
  for (const key of DOCUMENT_STORAGE_KEYS) {
    const entry = ENV_SCHEMA.find(e => e.key === key);
    assert.ok(entry, `${key} nicht in ENV_SCHEMA`);
    assert.equal(entry.required, false, `${key} muss optional sein`);
    assert.equal(entry.writeToEnv, true, `${key}.writeToEnv ist nicht true`);
  }

  const enabled = ENV_SCHEMA.find(e => e.key === 'DOCUMENT_STORAGE_WEBDAV_ENABLED');
  assert.equal(enabled.type, 'default');
  assert.equal(enabled.default, 'false');

  const password = ENV_SCHEMA.find(e => e.key === 'DOCUMENT_STORAGE_WEBDAV_PASSWORD');
  assert.equal(password.secret, true, 'WebDAV-Passwort muss als Secret markiert sein');
});

test('Google Drive OAuth installer wiring is optional, masked, validated and deployed consistently', () => {
  for (const key of GOOGLE_DRIVE_KEYS) {
    const entry = ENV_SCHEMA.find((item) => item.key === key);
    assert.ok(entry, `${key} missing from ENV_SCHEMA`);
    assert.equal(entry.required, false);
    assert.equal(entry.writeToEnv, true);
    assert.equal(entry.group, 'googleDrive');
  }
  assert.equal(
    ENV_SCHEMA.find((item) => item.key === 'GOOGLE_DRIVE_CLIENT_SECRET').secret,
    true
  );

  const web = readFileSync(new URL('../tools/installer/install.html', import.meta.url), 'utf8');
  for (const id of [
    'adv-document-google-drive-enable',
    'adv-document-google-drive-client-id',
    'adv-document-google-drive-client-secret',
    'document-google-drive-redirect-hint',
    'rv-document-google-drive',
  ]) assert.match(web, new RegExp(`id="${id}"`), `web installer missing ${id}`);
  for (const key of GOOGLE_DRIVE_KEYS) {
    assert.match(web, new RegExp(`${key}:\\s*S\\.${key}`));
    assert.match(web, new RegExp(`${key}:\\s*''`));
  }
  assert.match(web, /errDocumentGoogleDrivePair/);
  assert.match(web, /errDocumentGoogleDriveCredentials/);
  assert.match(web, /\/api\/v1\/documents\/storage\/google-drive\/callback/);

  const cli = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
  for (const key of GOOGLE_DRIVE_KEYS) assert.match(cli, new RegExp(`^${key}=`, 'm'));
  assert.match(cli, /read -rs GOOGLE_DRIVE_CLIENT_SECRET/);
  assert.match(cli, /document_google_drive\.err_pair/);

  const envExample = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  const portainer = readFileSync(new URL('../docs/docker-compose.portainer.yml', import.meta.url), 'utf8');
  const unraid = readFileSync(new URL('../templates/yuvomi.xml', import.meta.url), 'utf8');
  for (const key of GOOGLE_DRIVE_KEYS) {
    assert.match(envExample, new RegExp(`^${key}=`, 'm'));
    assert.match(portainer, new RegExp(`- ${key}=\\$\\{${key}:-`));
    assert.match(unraid, new RegExp(`Target="${key}"`));
  }
  assert.match(
    unraid.match(/<Config[^>]+Target="GOOGLE_DRIVE_CLIENT_SECRET"[^>]*>/)[0],
    /Mask="true"/
  );
  for (const deployment of [
    '../deploy/truenas/questions.yaml',
    '../deploy/truenas/templates/docker-compose.yaml',
    '../deploy/umbrel/docker-compose.yml',
    '../deploy/umbrel/umbrel-app.yml',
  ]) {
    const source = readFileSync(new URL(deployment, import.meta.url), 'utf8');
    for (const key of GOOGLE_DRIVE_KEYS) assert.doesNotMatch(source, new RegExp(key));
  }
});

test('Outlook-Push (Microsoft Graph) installer wiring is optional, masked and deployed consistently', () => {
  for (const key of OUTLOOK_KEYS) {
    const entry = ENV_SCHEMA.find((item) => item.key === key);
    assert.ok(entry, `${key} missing from ENV_SCHEMA`);
    assert.equal(entry.type, 'user');
    assert.equal(entry.required, false);
    assert.equal(entry.writeToEnv, true);
    assert.equal(entry.group, 'outlook');
  }
  assert.equal(
    ENV_SCHEMA.find((item) => item.key === 'MS_CLIENT_SECRET').secret,
    true
  );

  const web = readFileSync(new URL('../tools/installer/install.html', import.meta.url), 'utf8');
  for (const id of [
    'outlook-id',
    'outlook-secret',
    'outlook-redirect-hint',
    'rv-outlook',
  ]) assert.match(web, new RegExp(`id="${id}"`), `web installer missing ${id}`);
  assert.match(
    web,
    /id="outlook-secret"[^>]*type="password"|type="password"[^>]*id="outlook-secret"/,
    'the client secret field must be masked'
  );
  for (const key of OUTLOOK_KEYS) {
    assert.match(web, new RegExp(`${key}:\\s*S\\.${key}`));
    assert.match(web, new RegExp(`${key}:\\s*''`));
  }
  assert.match(web, /\/api\/v1\/calendar\/outlook\/callback/);

  const cli = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
  for (const key of OUTLOOK_KEYS) assert.match(cli, new RegExp(`^${key}=`, 'm'));
  assert.match(cli, /read -rs MS_CLIENT_SECRET/);

  const envExample = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  const portainer = readFileSync(new URL('../docs/docker-compose.portainer.yml', import.meta.url), 'utf8');
  const unraid = readFileSync(new URL('../templates/yuvomi.xml', import.meta.url), 'utf8');
  for (const key of OUTLOOK_KEYS) {
    assert.match(envExample, new RegExp(`^${key}=`, 'm'));
    assert.match(portainer, new RegExp(`- ${key}=\\$\\{${key}:-`));
    assert.match(unraid, new RegExp(`Target="${key}"`));
  }
  assert.match(
    unraid.match(/<Config[^>]+Target="MS_CLIENT_SECRET"[^>]*>/)[0],
    /Mask="true"/
  );
  for (const deployment of [
    '../deploy/truenas/questions.yaml',
    '../deploy/truenas/templates/docker-compose.yaml',
    '../deploy/umbrel/docker-compose.yml',
    '../deploy/umbrel/umbrel-app.yml',
  ]) {
    const source = readFileSync(new URL(deployment, import.meta.url), 'utf8');
    for (const key of OUTLOOK_KEYS) assert.doesNotMatch(source, new RegExp(key));
  }
});

test('Unraid deklariert alle Web-Push-Variablen advanced und maskiert den privaten Schluessel', () => {
  // Unraid zaehlt jede Variable von Hand auf und hat keinen Fallback: fehlt ein
  // Eintrag, koennen Unraid-Nutzer die Variable ueberhaupt nicht setzen. Genau
  // daran scheiterte Push auf iOS - das Subject war nirgends erreichbar (#580).
  const unraid = readFileSync(new URL('../templates/yuvomi.xml', import.meta.url), 'utf8');
  const envExample = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');

  for (const key of ['VAPID_SUBJECT', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY']) {
    const entry = unraid.match(new RegExp(`<Config[^>]+Target="${key}"[^>]*>`));
    assert.ok(entry, `${key} fehlt in templates/yuvomi.xml`);
    assert.match(entry[0], /Display="advanced"/, `${key} sollte advanced sein`);
    assert.match(entry[0], /Required="false"/, `${key} ist optional`);
    assert.match(envExample, new RegExp(`^# ?${key}=`, 'm'), `${key} fehlt in .env.example`);
  }

  assert.match(
    unraid.match(/<Config[^>]+Target="VAPID_PRIVATE_KEY"[^>]*>/)[0],
    /Mask="true"/,
    'der private VAPID-Schluessel muss maskiert sein'
  );
  assert.match(
    unraid.match(/<Config[^>]+Target="VAPID_SUBJECT"[^>]*>/)[0],
    /BadJwtToken/,
    'die Apple-Falle gehoert in die Beschreibung, sonst setzt sie niemand'
  );
});

test('FIXER_API_KEY ist optional und als Secret markiert', () => {
  const fixer = ENV_SCHEMA.find(e => e.key === 'FIXER_API_KEY');
  assert.ok(fixer, 'FIXER_API_KEY nicht in ENV_SCHEMA');
  assert.equal(fixer.required, false);
  assert.equal(fixer.writeToEnv, true);
  assert.equal(fixer.secret, true);
});

test('Alle Schema-Einträge haben die Pflichtfelder key, type, label, group, writeToEnv', () => {
  for (const entry of ENV_SCHEMA) {
    assert.ok(typeof entry.key === 'string' && entry.key, `key fehlt oder leer`);
    assert.ok(typeof entry.type === 'string' && entry.type, `type fehlt für ${entry.key}`);
    assert.ok(typeof entry.label === 'string' && entry.label, `label fehlt für ${entry.key}`);
    assert.ok(typeof entry.group === 'string' && entry.group, `group fehlt für ${entry.key}`);
    assert.equal(entry.writeToEnv, true, `writeToEnv !== true für ${entry.key}`);
  }
});

test('Schema-Datei enthält genau so viele key-Felder wie Schema-Einträge (grep-Parität)', () => {
  const src = readFileSync(new URL('../tools/installer/env-schema.js', import.meta.url), 'utf8');
  const matches = src.match(/\bkey:/g);
  assert.equal(matches?.length ?? 0, TOTAL_KEYS, `Anzahl "key:"-Vorkommen in env-schema.js stimmt nicht mit ${TOTAL_KEYS} überein`);
});

test('/api/defaults-Route in install-server.js liefert ENV_SCHEMA (Snapshot)', () => {
  const src = readFileSync(new URL('../tools/installer/install-server.js', import.meta.url), 'utf8');
  assert.ok(src.includes("import { ENV_SCHEMA }"), 'install-server.js importiert ENV_SCHEMA nicht');
  assert.ok(src.includes('catalog: ENV_SCHEMA'), '/api/defaults gibt ENV_SCHEMA nicht unter dem Schlüssel "catalog" zurück');
});

// ── Phase 1: Zeitzone und Port wirken ───────────────────────────────────────

test('install.html nimmt TZ und OIKOS_HTTP_PORT ins gesendete env-Objekt auf', () => {
  const src = readFileSync(new URL('../tools/installer/install.html', import.meta.url), 'utf8');
  assert.match(src, /TZ:\s*S\.tz/, 'install.html sendet TZ nicht im env-Objekt');
  assert.match(src, /OIKOS_HTTP_PORT:\s*S\.port/, 'install.html sendet OIKOS_HTTP_PORT nicht im env-Objekt');
});

test('Web-Installer zeigt, sammelt und sendet alle Dokument-WebDAV-Werte', () => {
  const src = readFileSync(new URL('../tools/installer/install.html', import.meta.url), 'utf8');
  for (const id of [
    'adv-document-webdav-enable',
    'adv-document-webdav-url',
    'adv-document-webdav-username',
    'adv-document-webdav-password',
    'adv-document-webdav-path',
  ]) {
    assert.match(src, new RegExp(`id="${id}"`), `Web-Installer-Feld fehlt: ${id}`);
  }
  assert.match(
    src,
    /id="adv-document-webdav-password"[^>]*type="password"|type="password"[^>]*id="adv-document-webdav-password"/,
    'WebDAV-Passwortfeld muss maskiert sein'
  );
  for (const key of DOCUMENT_STORAGE_KEYS) {
    assert.match(src, new RegExp(`${key}:\\s*S\\.${key}`), `Web-Installer sendet ${key} nicht`);
    assert.match(src, new RegExp(`${key}:\\s*''`), `Web-Installer-State fehlt ${key}`);
  }
});

test('CLI-Installer sammelt und schreibt alle Dokument-WebDAV-Werte', () => {
  const src = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
  assert.match(src, /configure_document_storage\b/, 'CLI-Installer konfiguriert Dokument-WebDAV nicht');
  for (const key of DOCUMENT_STORAGE_KEYS) {
    assert.match(src, new RegExp(`^${key}=`, 'm'), `CLI-Installer schreibt ${key} nicht in .env`);
  }
  assert.match(
    src,
    /read -rs DOCUMENT_STORAGE_WEBDAV_PASSWORD/,
    'CLI-Installer muss das WebDAV-Passwort verdeckt einlesen'
  );
});

test('docker-compose.yml mappt den Host-Port über OIKOS_HTTP_PORT mit Default 3000', () => {
  const src = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8');
  assert.match(
    src,
    /\$\{OIKOS_HTTP_PORT:-3000\}:3000/,
    'Port-Mapping nutzt OIKOS_HTTP_PORT nicht mit Default :-3000 (Container-Port muss 3000 bleiben)'
  );
  assert.doesNotMatch(
    src,
    /^\s*-\s*"0\.0\.0\.0:3000:3000"/m,
    'Hartkodiertes Port-Mapping 3000:3000 darf nicht mehr vorhanden sein'
  );
});

test('install.sh schreibt TZ und OIKOS_HTTP_PORT in die generierte .env', () => {
  const src = readFileSync(new URL('../install.sh', import.meta.url), 'utf8');
  assert.match(src, /^TZ=\$\{YUVOMI_TZ\}/m, 'install.sh schreibt TZ=${YUVOMI_TZ} nicht in den .env-Block');
  assert.match(src, /^OIKOS_HTTP_PORT=\$\{YUVOMI_PORT\}/m, 'install.sh schreibt OIKOS_HTTP_PORT=${YUVOMI_PORT} nicht in den .env-Block');
});

test('.env.example dokumentiert OIKOS_HTTP_PORT', () => {
  const src = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  assert.match(src, /OIKOS_HTTP_PORT/, '.env.example dokumentiert OIKOS_HTTP_PORT nicht');
});

test('.env.example dokumentiert alle optionalen Dokument-WebDAV-Werte', () => {
  const src = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
  for (const key of DOCUMENT_STORAGE_KEYS) {
    assert.match(src, new RegExp(`^#?\\s*${key}=`, 'm'), `.env.example fehlt ${key}`);
  }
});

test('Unraid deklariert alle Dokument-WebDAV-Werte advanced und maskiert das Passwort', () => {
  const src = readFileSync(new URL('../templates/yuvomi.xml', import.meta.url), 'utf8');
  for (const key of DOCUMENT_STORAGE_KEYS) {
    const config = src.match(new RegExp(`<Config[^>]+Target="${key}"[^>]*>`));
    assert.ok(config, `Unraid fehlt ${key}`);
    assert.match(config[0], /Display="advanced"/, `${key} muss advanced sein`);
    assert.match(config[0], /Required="false"/, `${key} muss optional sein`);
  }
  const password = src.match(/<Config[^>]+Target="DOCUMENT_STORAGE_WEBDAV_PASSWORD"[^>]*>/);
  assert.match(password[0], /Mask="true"/, 'Unraid muss WebDAV-Passwort maskieren');
});

test('Portainer Compose reicht alle explizit aufgezählten Dokument-WebDAV-Werte durch', () => {
  const src = readFileSync(new URL('../docs/docker-compose.portainer.yml', import.meta.url), 'utf8');
  for (const key of DOCUMENT_STORAGE_KEYS) {
    assert.match(
      src,
      new RegExp(`- ${key}=\\$\\{${key}:-`),
      `Portainer Compose fehlt ${key}`
    );
  }
});

test('Optionale Dokument-WebDAV-Werte erzeugen keine TrueNAS- oder Umbrel-Fragen', () => {
  for (const path of [
    '../deploy/truenas/questions.yaml',
    '../deploy/truenas/templates/docker-compose.yaml',
    '../deploy/umbrel/docker-compose.yml',
    '../deploy/umbrel/umbrel-app.yml',
  ]) {
    const src = readFileSync(new URL(path, import.meta.url), 'utf8');
    for (const key of DOCUMENT_STORAGE_KEYS) {
      assert.doesNotMatch(src, new RegExp(key), `${path} darf ${key} nicht explizit deklarieren`);
    }
  }
});

// ── Regel-Guard: kein Deploy-Default sperrt ein UI-Feld ──────────────────────
//
// Die SMTP-Felder sind seit dem Critique env-gesteuert: steht die Variable in
// der Umgebung, gewinnt sie, wird NICHT in die Datenbank geschrieben und ist in
// Einstellungen → Haushalt → E-Mail (SMTP) gesperrt. Die Sperre gilt pro Feld.
//
// Damit wird ein harmlos aussehender Compose-Default zur Falle: ein
// `EMAIL_SMTP_PORT=${EMAIL_SMTP_PORT:-587}` setzt die Variable für JEDEN
// Portainer-Nutzer auf einen nicht-leeren Wert - auch für den, der SMTP nie
// angefasst hat. Port und Verschlüsselung sind dann dauerhaft gesperrt, und wer
// einen Anbieter auf 465/SSL nutzt, kann ihn über die UI gar nicht einstellen.
// Genau das war beim Ergänzen der fehlenden Portainer-Keys passiert.
//
// Die Regel: eine env-Variable, die ein UI-Feld sperrt, darf im Descriptor nur
// mit LEEREM Default stehen. Der Server bringt seine eigenen Defaults mit.

/* ────────────────────────────────────────────────────────────────────────────
 * Die sperrenden Schlüssel kommen aus DEN SERVICES, nicht aus dieser Datei
 *
 * Die Vorfassung las die sieben SMTP-Felder aus `email.js` (richtig) und hängte
 * `WEBDAV_BACKUP_URL` von Hand an (die Allowlist-Signatur). Die Regel ist aber
 * breiter als diese beiden: sie gilt für JEDEN Service, der env über die
 * Datenbank stellt. Nachgezählt waren es DREI - `document-storage.js` trägt
 * dieselbe Bauart und hatte nie einen Guard, also lagen fünf sperrende
 * Schlüssel (die WebDAV-Ablage der Dokumente) ungeprüft da. Aus 8 geprüften
 * Schlüsseln werden damit 18.
 *
 * DAS MERKMAL IST `envControlled`. So heißt in allen drei Services die Zusage
 * „dieses Feld kommt aus der Umgebung, die UI ist dafür gesperrt" - der Name
 * steht im Code, nicht in einer Liste hier.
 *
 * DIE DREI SCHREIBWEISEN SIND DIE REGEL, NICHT DREI AUSNAHMEN: ein Service
 * benennt seine env-Felder als Map (`CONFIG_KEYS`, `ENV_FIELDS`) oder als
 * `const ENV_*`-Bindung. Ein blosses `process.env.X` zählt bewusst NICHT -
 * `backup-webdav.js` liest so `DB_ENCRYPTION_KEY` in einer Wächterklausel, und
 * das ist kein UI-Feld. Damit eine VIERTE Schreibweise nicht still nichts
 * beiträgt, verlangt der Guard unten von jedem `envControlled`-Service
 * mindestens einen Schlüssel.
 *
 * UND DIE DESCRIPTOREN WERDEN NICHT MEHR AUFGEZÄHLT: gesucht wird die
 * Interpolationsform im ganzen Repo. Ein neuer Descriptor ist damit ab dem Tag
 * abgedeckt, an dem er entsteht - die alte Liste nannte vier, und es gibt mehr
 * Dateien, die env führen. (`tools/quadlet/oikos.container` kann den Fehler
 * bauartbedingt nicht haben und sagt das selbst: Quadlet interpoliert keine
 * `${VAR:-default}`.)
 * ──────────────────────────────────────────────────────────────────────────── */

/** Jede .js unter server/services/, auch in Unterordnern. */
function serviceFiles(dir = '../server/services/') {
  const out = [];
  for (const entry of readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...serviceFiles(`${dir}${entry.name}/`));
    // .ts too: phase 2 puts server code in TypeScript (server/authorize/, server/table-owners.ts).
    else if (/\.(js|ts)$/.test(entry.name)) out.push(`${dir}${entry.name}`);
  }
  return out;
}

/**
 * Die env-Namen, an denen eine UI-Sperre hängt: jeder Service, der `envControlled`
 * zusagt, exportiert sie als UI_LOCKING_ENV_KEYS (importiert, nicht aus dem Text
 * geschnitten). Welche Services das sind, sagt das Muster ueber alle Service-Dateien.
 */
const LOCKING_SERVICES = serviceFiles()
  .filter((/** @type {string} */ file) => /envControlled/.test(readFileSync(new URL(file, import.meta.url), 'utf8')));
const LOCKING_MODULES = await Promise.all(LOCKING_SERVICES.map(async (/** @type {string} */ file) => [file, await import(file)]));

function uiLockingEnvKeys() {
  const keys = new Set();
  for (const [file, mod] of LOCKING_MODULES) {
    // Ein Service, der die Sperre zusagt und seine Schluessel nicht nennt, faellt
    // hier auf, statt still weniger zu pruefen.
    assert.ok(Array.isArray(mod.UI_LOCKING_ENV_KEYS) && mod.UI_LOCKING_ENV_KEYS.length > 0,
      `${file.replace(/^\.\.\//, '')} sagt eine UI-Sperre zu (envControlled), exportiert aber keine `
      + 'UI_LOCKING_ENV_KEYS.');
    for (const key of mod.UI_LOCKING_ENV_KEYS) keys.add(key);
  }
  assert.ok(LOCKING_MODULES.length >= 3,
    `Nur ${LOCKING_MODULES.length} Services mit envControlled gefunden (gemessen: email, backup-webdav, `
    + 'document-storage).');
  assert.ok(keys.size >= 15,
    `Nur ${keys.size} sperrende Schluessel (gemessen: 18).`);
  return [...keys];
}

/** Jede Datei, in der eine `${VAR:-default}`-Interpolation ueberhaupt wirken kann. */
function envDescriptors(dir = '../') {
  const out = [];
  for (const entry of readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })) {
    // Punktordner bleiben aussen vor (.git, .github, agentenlokale Ordner) - mit
    // EINER benannten Ausnahme: `.env.example` ist die kommentierte Referenz und
    // versioniert. Der frueher hier stehende `^\.env`-Zweig im Dateimuster war
    // unerreichbar, weil dieser Sprung vor ihm lief: das Muster sagte eine
    // Abdeckung zu, die der Suchlauf nie hatte. Bewusst NUR `.env.example` und
    // nicht `.env*`: eine echte `.env` ist entwicklerlokal, und ein Guard, der
    // sie liest, urteilt bei jedem anders.
    const versionedDotFile = entry.isFile() && entry.name === '.env.example';
    if (!versionedDotFile && (entry.name.startsWith('.') || entry.name === 'node_modules')) continue;
    const next = `${dir}${entry.name}`;
    if (entry.isDirectory()) out.push(...envDescriptors(`${next}/`));
    else if (/\.(ya?ml|container)$/.test(entry.name) || versionedDotFile) out.push(next);
  }
  return out;
}

test('kein Deploy-Descriptor gibt einem UI-sperrenden Schlüssel einen nicht-leeren Default', () => {
  const keys = uiLockingEnvKeys();
  const files = envDescriptors();
  const offenders = [];

  // Eine Pruefung, die nichts gelesen hat, darf nicht urteilen.
  assert.ok(files.length >= 5,
    `Nur ${files.length} Descriptor-Dateien gefunden - der Suchlauf greift nicht mehr.`);

  for (const file of files) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const key of keys) {
      // ${KEY:-<default>} - alles ausser sofort schliessender Klammer ist ein Wert.
      for (const m of src.matchAll(new RegExp(`\\$\\{${key}:-([^}]*)\\}`, 'g'))) {
        // ROH, nicht getrimmt: die Regel ist ein LEERER Default. Die Services trimmen
        // heute alle, bevor sie sperren - backup-webdav.js erst seit #1199, davor sperrte
        // dort schon ein Leerzeichen. Ein Guard, der sich auf dieses Trimmen verlaesst,
        // wird still wirkungslos, sobald ein Service es vergisst; gewollt ist Leerraum hier nie.
        if (m[1] === '') continue;
        offenders.push(`${file.replace(/^\.\.\//, '')}: ${key} defaultet auf ${JSON.stringify(m[1])}`);
      }
    }
  }

  assert.deepEqual(offenders.sort(), [],
    'Diese Defaults setzen eine env-Variable, die ein UI-Feld sperrt - der Nutzer kann das '
    + `Feld danach in den Einstellungen nicht mehr ändern:\n${offenders.join('\n')}`);
});

// Dieselbe Regel, eine Bauart weiter: die Unraid-Vorlage interpoliert nichts.
// `templates/yuvomi.xml` zaehlt jede Variable als `<Config>` auf, und was dort im
// `Default`-Attribut oder als Elementtext steht, fuellt Unraid beim Anlegen des
// Containers vor - es landet also genauso in der Umgebung wie ein Compose-Default.
// Die Suche nach `${KEY:-...}` oben sieht die Datei gar nicht (sie ist weder YAML
// noch Quadlet), und genau dort standen bis fba63f6a sieben solche Werte, darunter
// EMAIL_SMTP_PORT=587 und DOCUMENT_STORAGE_WEBDAV_ENABLED=false, das den Schalter in
// der Oberflaeche sperrte. Gegen die Vorlage von vor fba63f6a meldet dieser Test
// genau diese sieben Schluessel, je mit Default und mit Wert.
test('die Unraid-Vorlage gibt keinem UI-sperrenden Schlüssel einen Wert vor', () => {
  const keys = uiLockingEnvKeys();
  // Auskommentierte Eintraege gibt es fuer Unraid nicht - sie duerfen weder als
  // deklariert zaehlen noch in die Paritaetspruefung unten eingehen. Bewusst per
  // indexOf statt per replace-Regex: CodeQL bewertet ein Kommentar-replace als
  // unvollstaendige Bereinigung (ein unterminiertes "<!--" bliebe stehen), und hier
  // gilt ein nicht geschlossener Kommentar ohnehin bis zum Dateiende.
  const withoutComments = (src) => {
    let out = '';
    let pos = 0;
    for (;;) {
      const start = src.indexOf('<!--', pos);
      if (start === -1) return out + src.slice(pos);
      out += src.slice(pos, start);
      const end = src.indexOf('-->', start + 4);
      if (end === -1) return out;
      pos = end + 3;
    }
  };
  const xml = withoutComments(readFileSync(new URL('../templates/yuvomi.xml', import.meta.url), 'utf8'));

  // Tag-Grenzen per Zeichenlauf statt per Regex: ein ">" in einem Attributwert
  // (Description="Port > 0") ist gueltiges XML und darf den Tag nicht beenden.
  const configEntries = (src) => {
    const out = [];
    let pos = 0;
    for (;;) {
      const start = src.indexOf('<Config', pos);
      if (start === -1) return out;
      pos = start + '<Config'.length;
      if (pos < src.length && !/[\s/>]/.test(src[pos])) continue; // anderer Tagname, etwa <Configs
      let i = pos;
      let quote = '';
      while (i < src.length && (quote || src[i] !== '>')) {
        if (quote) { if (src[i] === quote) quote = ''; }
        else if (src[i] === '"' || src[i] === "'") quote = src[i];
        i += 1;
      }
      if (i >= src.length) return [...out, { attrs: src.slice(pos), text: '', broken: true }];
      const selfClosing = src[i - 1] === '/';
      const attrs = src.slice(pos, selfClosing ? i - 1 : i);
      if (selfClosing) { out.push({ attrs, text: '' }); pos = i + 1; continue; }
      // XML erlaubt Leerraum vor dem ">" des End-Tags (`</Config >`, auch ueber einen
      // Zeilenumbruch); ein literales '</Config>' uebersaehe das und liefe in den naechsten Eintrag.
      const closeTag = /<\/Config\s*>/g;
      closeTag.lastIndex = i + 1;
      const close = closeTag.exec(src);
      if (close === null) return [...out, { attrs, text: '', broken: true }];
      out.push({ attrs, text: src.slice(i + 1, close.index) });
      pos = close.index + close[0].length;
    }
  };

  // Attribute der Reihe nach lesen, damit ein "Target=" IN einem Beschreibungstext nicht
  // zaehlt. Gueltiges XML erlaubt Leerraum um "=" und beide Anfuehrungszeichen. Was das
  // Muster nicht lesen kann (etwa ein ungequotetes Default=587), bleibt als Rest stehen
  // und wird gemeldet, statt als "kein Default" durchzugehen. Ein gescheitertes exec
  // setzt lastIndex auf 0 zurueck, deshalb zaehlt das Ende des letzten Treffers.
  const parseAttrs = (s) => {
    const map = {};
    const re = /\s*([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
    let end = 0;
    let m;
    while ((m = re.exec(s)) !== null) {
      map[m[1]] = m[2] ?? m[3];
      end = re.lastIndex;
    }
    return { map, rest: s.slice(end).trim() };
  };

  const entries = configEntries(xml);
  // Liest der Scanner nicht jeden Eintrag vollstaendig, fehlt ein Teil der Pruefung still.
  assert.equal(entries.length, (xml.match(/<Config[\s/>]/g) || []).length,
    'Nicht jeder <Config>-Eintrag der Unraid-Vorlage wurde gelesen - die Pruefung laese nur einen Teil.');
  const unreadable = entries
    .map((e) => ({ e, parsed: parseAttrs(e.attrs) }))
    .filter(({ e, parsed }) => e.broken || parsed.rest !== '')
    .map(({ e, parsed }) => `${parsed.map.Target ?? '?'}: ${e.broken ? 'nicht geschlossen' : `unlesbar "${parsed.rest}"`}`);
  assert.deepEqual(unreadable, [],
    `Diese <Config>-Eintraege kann die Pruefung nicht sicher lesen:\n${unreadable.join('\n')}`);

  const declared = new Set();
  const offenders = [];
  for (const { attrs, text } of entries) {
    const { map } = parseAttrs(attrs);
    const target = map.Target;
    if (!keys.includes(target)) continue;
    // Nur ein Variable-Eintrag wird zur Umgebungsvariable; derselbe Target als
    // Path oder Port ist fuer Unraid-Nutzer nicht setzbar und gilt als fehlend.
    if (map.Type !== 'Variable') continue;
    declared.add(target);
    // ROH vergleichen, nicht getrimmt - dieselbe Regel wie im Compose-Test oben: leer heisst
    // leer. Dass die Services Leerraum heute beim Sperren ignorieren (backup-webdav.js erst
    // seit #1199), ist kein Grund, ihn in der Vorlage zu dulden.
    const def = map.Default ?? '';
    if (def !== '') offenders.push(`${target}: Default=${JSON.stringify(def)}`);
    if (text !== '') offenders.push(`${target}: Wert ${JSON.stringify(text)}`);
  }

  // Unraid hat keinen Fallback: ein fehlender Eintrag ist fuer Unraid-Nutzer nicht setzbar.
  assert.deepEqual(keys.filter((k) => !declared.has(k)).sort(), [],
    'Diese UI-sperrenden Schluessel fehlen in der Unraid-Vorlage.');

  assert.deepEqual(offenders.sort(), [],
    'Die Unraid-Vorlage fuellt diese UI-sperrenden Schluessel vor - jeder neue Container sperrt damit '
    + `das Feld in den Einstellungen:\n${offenders.join('\n')}`);
});

// Dieselbe Regel fuer die dritte Bauart: das Portainer-App-Template, das
// Lissy93/portainer-templates jede Nacht von `main` zieht. Portainer fuellt sein Formular
// aus `env[].default` vor, und was dort steht, landet als Stack-Variable in der Umgebung -
// die Suche nach `${KEY:-...}` sieht die JSON-Datei aber nicht. Das Template traegt kein
// eigenes Compose, es zeigt auf den Portainer-Descriptor: ein Name, den der Stack nicht
// interpoliert, waere ein Formularfeld ohne Wirkung, ein fehlendes Pflichtfeld ein Deploy,
// der an `${VAR:?...}` scheitert.
test('das Portainer-App-Template fragt genau ab, was der verlinkte Stack braucht', () => {
  const template = JSON.parse(readFileSync(
    new URL('../deploy/portainer/portainer-template.json', import.meta.url), 'utf8'));
  assert.equal(template.type, 3, 'Das Template muss auf den Stack zeigen (type 3), kein eigener Container');
  assert.equal(template.repository?.url, 'https://github.com/ulsklyc/yuvomi');
  const stack = readFileSync(new URL(`../${template.repository.stackfile}`, import.meta.url), 'utf8');
  const env = template.env ?? [];

  const unknown = env.map((e) => e.name)
    .filter((name) => !new RegExp(`\\$\\{${name}[:}]`).test(stack));
  assert.deepEqual(unknown, [],
    `Diese Formularfelder interpoliert ${template.repository.stackfile} nicht.`);

  // Seit v2.85.0 (#2507) erzeugt der Server beide Secrets beim ersten Start,
  // wenn sie leer bleiben. Der Stack darf sie deshalb NICHT mehr per
  // `${VAR:?...}` erzwingen: ein Deploy ohne sie ist der Normalfall, kein
  // Fehler. Das Formular bietet sie weiter an - wer eigene Werte halten will,
  // trägt sie ein -, und ein Default bleibt verboten, weil er für jede
  // Installation derselbe wäre.
  const erzwungen = [...stack.matchAll(/\$\{([A-Z0-9_]+):\?/g)].map((m) => m[1]);
  assert.deepEqual(erzwungen, [],
    `Diese Variablen brechen den Deploy ab, obwohl der Start sie selbst erzeugt: ${erzwungen.join(', ')}`);

  for (const name of ['SESSION_SECRET', 'DB_ENCRYPTION_KEY']) {
    assert.match(stack, new RegExp(`\\$\\{${name}:-\\}`),
      `${name} muss im Stack mit leerem Default stehen (\${${name}:-})`);
    const field = env.find((e) => e.name === name);
    assert.ok(field, `${name} fehlt im Formular - niemand koennte einen eigenen Wert setzen`);
    assert.equal(field.default ?? '', '',
      `${name} darf keinen Default tragen - er waere fuer jede Installation derselbe`);
  }

  const locking = new Set(uiLockingEnvKeys());
  const offenders = env.filter((e) => locking.has(e.name) && (e.default ?? '') !== '')
    .map((e) => `${e.name}: default ${JSON.stringify(e.default)}`);
  assert.deepEqual(offenders, [],
    `Diese Defaults sperren ein Feld in den Einstellungen:\n${offenders.join('\n')}`);
});

test('der Dokument-Mount zielt auf DOCUMENT_STORAGE_LOCAL_PATH, nie auf einen festen Pfad', () => {
  // DOCUMENT_STORAGE_LOCAL_DIR wurde eingeführt, damit Host-Ordner und
  // Container-Pfad nicht auseinanderlaufen. Die Compose-Dateien mounteten aber
  // weiter auf das LITERALE /documents, während die App nach
  // DOCUMENT_STORAGE_LOCAL_PATH schreibt. Wer diesen Pfad ändert, schreibt
  // seine Uploads damit ins Container-Overlay - beim nächsten
  // `pull && up -d` weg, die Verweise in der Datenbank bleiben. Also genau der
  // Schaden, den die Variable laut ihrem eigenen Kommentar verhindert.
  const offenders = [];
  for (const path of ['docker-compose.yml', 'podman-compose.yml', 'docs/docker-compose.portainer.yml']) {
    const src = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    for (const [line] of src.matchAll(/^.*\$\{DOCUMENT_STORAGE_LOCAL_DIR[^\n]*$/gm)) {
      if (!/:\$\{DOCUMENT_STORAGE_LOCAL_PATH:-\/documents\}/.test(line)) {
        offenders.push(`${path}: ${line.trim()}`);
      }
    }
  }
  assert.deepEqual(offenders, [],
    'Der Host-Ordner wird auf ein festes Ziel gemountet, während die App den konfigurierten '
    + `Pfad benutzt:\n${offenders.join('\n')}`);
});

// ── Regel-Guard: gelesene Env-Variable ⇄ .env.example ───────────────────────
//
// Die dritte Prüfrichtung, und die einzige, die von aussen nach innen liest.
// Die beiden Guards oben vergleichen `.env.example` und `ENV_SCHEMA`
// gegeneinander: eine Variable, die in BEIDEN fehlt, ist für sie unsichtbar.
// Genau das war PR #994 - `APP_BUILD_REVISION` wurde in `server/index.js`
// gelesen, stand in keiner der beiden Quellen und in keinem der sieben
// Deploy-Descriptoren, und die CI blieb grün. Wer die Variable nicht kennt,
// baut ein Image ohne sie und bekommt einen Cache-Namen mit dem literalen
// Platzhalter darin.
//
// Die Regel: jede Variable, die der Server oder der Installer zur Laufzeit
// liest, ist in `.env.example` dokumentiert oder steht mit Begründung in der
// Karte unten.
//
// GRENZE DIESES GUARDS, damit sie niemand für mehr hält, als sie ist: erfasst
// werden nur LITERALE Zugriffe (`process.env.NAME`, `process.env['NAME']`).
// Indirekte Zugriffe über eine Konstante (`process.env[ENV_FIELDS[field]]` in
// document-storage.js, `process.env[envName]` in ssrf.js) kann ein Textscanner
// nicht auflösen; die decken die `envControlled`-Guards weiter oben ab, die
// ihre Schlüssel aus den Services selbst holen.

const INTENTIONALLY_UNDOCUMENTED = {
  APP_BUILD_REVISION:
    'Internal build revision injected by deployment infrastructure; not an installer or household setting.',
  OIKOS_INSTALLER_ROOT:
    'Interner Pfad des Installer-Prozesses (tools/installer/install-server.js), kein '
    + 'Deployment-Wert. Er beschreibt, wo der Installer selbst liegt, waehrend .env.example '
    + 'die Variablen der fertigen Installation dokumentiert - dort waere er eine Zeile, die '
    + 'niemand setzen darf.',
};

/** Alle literal gelesenen Env-Namen aus Laufzeitcode, als Map Name → erste Fundstelle. */
function literalEnvReads() {
  const roots = ['server', 'tools'];
  const found = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { walk(rel); continue; }
      // .ts too: phase 2 puts server code in TypeScript (server/authorize/, server/table-owners.ts).
      if (!/\.(js|ts)$/.test(entry.name)) continue;
      const src = readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
      const hits = [
        ...src.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g),
        ...src.matchAll(/process\.env\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\]/g),
      ];
      for (const m of hits) if (!found.has(m[1])) found.set(m[1], rel);
    }
  };
  for (const root of roots) walk(root);
  return found;
}

test('jede zur Laufzeit gelesene Env-Variable ist in .env.example dokumentiert', () => {
  const documented = new Set(documentedKeys());
  const undocumented = [...literalEnvReads()]
    .filter(([key]) => !documented.has(key) && !(key in INTENTIONALLY_UNDOCUMENTED))
    .map(([key, file]) => `${key} (${file})`)
    .sort();
  assert.deepEqual(undocumented, [],
    'Diese Variablen werden gelesen, stehen aber nicht in .env.example. Damit sind sie auch '
    + 'fuer die beiden Guards darueber unsichtbar. Dokumentiere sie in .env.example (und '
    + 'entscheide dort, ob sie zusaetzlich ins ENV_SCHEMA gehoeren) oder nimm sie mit '
    + `Begruendung in INTENTIONALLY_UNDOCUMENTED auf. Offen:\n${undocumented.join('\n')}`);
});

test('die Karte der undokumentierten Variablen enthaelt keine Karteileichen', () => {
  // Dieselbe Falle wie bei INTENTIONALLY_NOT_IN_INSTALLER: eine Ausnahme fuer
  // etwas, das niemand mehr liest, deckt spaeter still einen neuen Namen.
  const read = literalEnvReads();
  const documented = new Set(documentedKeys());
  for (const [key, reason] of Object.entries(INTENTIONALLY_UNDOCUMENTED)) {
    assert.ok(read.has(key), `${key} ist ausgenommen, wird aber nirgends (mehr) gelesen`);
    assert.ok(!documented.has(key),
      `${key} ist als undokumentiert ausgenommen, steht aber in .env.example`);
    assert.ok(typeof reason === 'string' && reason.length > 15, `${key} braucht eine echte Begruendung`);
  }
});

test('der Scanner findet ueberhaupt etwas', () => {
  // Ein Scanner, der nichts findet, ist gruen und blind. Die Untergrenze ist
  // bewusst grob: sie soll einen kaputten Walk fangen, nicht eine Zahl pflegen.
  const read = literalEnvReads();
  assert.ok(read.size > 40,
    `Nur ${read.size} Env-Lesestellen gefunden - der Verzeichnis-Walk ist vermutlich kaputt`);
  assert.ok(read.has('SESSION_SECRET'), 'SESSION_SECRET muss unter den Fundstellen sein');
});
