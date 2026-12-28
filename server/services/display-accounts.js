/**
 * Modul: Display-Konten (#1208, entschieden in #913)
 * Zweck: Ein Wandtablett bekommt ein Konto, das nur ein gekoppeltes GERAET
 *        benutzen kann - kein Passwort, kein SSO, keine Sitzung, kein zweiter
 *        Faktor. Diese Datei haelt die drei Geheimnisse und die eine
 *        Scope-Liste, die daran haengt.
 * Abhaengigkeiten: node:crypto, server/db.js (synchroner Treiber - kein `await`
 *        vor DB-Calls).
 *
 * WARUM KEIN NORMALES KONTO. Ein normales Konto meldet sich mit Passwort an,
 * also tippte jemand ein Passwort auf ein Geraet, das an der Wand haengt - und
 * dieses Passwort ist das wertvollste, was auf dem Tablett liegt. Damals endete
 * eine Sitzung nach sieben Tagen; seit #1356 gleitet sie ueber 90 Tage ohne
 * Benutzung (server/utils/session-lifetime.js), am Passwort aendert das nichts. In einem
 * Haushalt, der nur per SSO anmeldet, koennte so ein Konto gar nicht erst
 * existieren. Und ein zweiter Faktor auf einem Geraet, von dem sich nie jemand
 * abmeldet, schuetzt nichts.
 *
 * WARUM KEINE express-SESSION, SONDERN EIN EIGENES COOKIE. Eine Sitzung ist der
 * Zustand eines angemeldeten Menschen: sie traegt `userId`, sie geht durch
 * `setupAuthSession()`, sie kennt einen Wartezustand fuer den zweiten Faktor,
 * und sie laeuft ab. Nichts davon passt auf ein Geraet. Ein eigenes Cookie
 * laesst die gesamte Anmelde-Maschinerie unberuehrt - `canSignIn`, 2FA, der
 * Sitzungs-Store sehen ein Display nie - und der Preis dafuer ist genau ein
 * zusaetzlicher Zweig in `requireAuth()`.
 *
 * WARUM DREI GEHEIMNISSE UND ZWEI TABELLEN. Der Kopplungscode ist kurz, gilt
 * kurz und genau einmal; das Credential ist lang und gilt, bis es jemand
 * widerruft. Beide werden GEHASHT gespeichert: wer die Datenbank liest, soll
 * sich kein Tablett bauen koennen. Der Klartext existiert jeweils genau einmal,
 * in der Antwort, die ihn erzeugt hat.
 */

import { parseDisplayDeviceSettings } from '../../public/shared/display-device-settings.ts';
import crypto from 'node:crypto';
import * as dbModule from '../db.js';
import { withTx } from '../db/tx.ts';

// Die reinen Listen liegen in server/display-scopes.js - OHNE Abhaengigkeiten,
// damit server/authorize/catalog.ts sie lesen kann, ohne ueber diese Datei
// server/db.js mitzuziehen (genau daran hing test:db-isolation: vier Suiten
// legten eine echte yuvomi.db im Repo an, weil sie nur Rechte aufloesten).
// Hier durchgereicht, damit die Aufrufer eine Anlaufstelle behalten.
export {
  DISPLAY_SCOPES, DISPLAY_SCOPE_MODULES, DISPLAY_READ_PATHS, displayMayRead,
} from '../display-scopes.js';

/**
 * Cookie-Name des Geraete-Credentials.
 *
 * `oikos` steht hier bewusst NICHT: das Praefix bleibt nur, wo
 * Bestandsinstallationen daran haengen (Image, Volume, Quadlet, der alte
 * Sitzungs-Cookie-Name). Dieses Cookie ist neu, es gibt keinen Bestand, und ein
 * Alt-Name waere eine Schuld, die nie jemand eingegangen ist.
 */
export const DISPLAY_COOKIE = 'yuvomi.display';

/**
 * Wie lange das Cookie gilt - und warum es bei jedem Zugriff neu gesetzt wird.
 *
 * DER ERSTE ANLAUF SCHRIEB ZEHN JAHRE UND HIELT DAS FUER "endet nur mit dem
 * Widerruf". Das stimmt fuer das Credential in der Datenbank, aber nicht fuer
 * seinen Traeger: Chromium kappt die Lebensdauer eines persistenten Cookies auf
 * 400 Tage, Safari geht bei per Skript gesetzten sogar auf sieben. Ein Tablett,
 * das nie jemand anfasst, waere also nach gut einem Jahr von selbst leer
 * gewesen - genau der unbeaufsichtigte Ausfall, den dieses Konto vermeiden
 * soll, nur eben mit Ansage im Kalender statt im Code.
 *
 * Deshalb steht hier ein Jahr, sicher unter jeder Kappungsgrenze, und
 * `requireAuth` setzt das Cookie bei JEDEM erfolgreich authentifizierten
 * Request neu. Ein Geraet, das laeuft, verlaengert sich damit fortwaehrend
 * selbst; erst eines, das laenger als ein Jahr kein einziges Mal online war,
 * braucht einen neuen Kopplungscode.
 */
export const DISPLAY_COOKIE_MAX_AGE = 365 * 24 * 60 * 60 * 1000;

/**
 * Wie selten das Cookie neu datiert wird - und warum ueberhaupt selten.
 *
 * DAS CREDENTIAL STEHT IM KLARTEXT IM `Set-Cookie`-KOPF. Bei jedem Request neu
 * zu setzen hiess, es an JEDE Antwort zu heften, und damit in jedes Proxy-Log,
 * das Antwortkoepfe mitschreibt. Bis 2026-09-25 kam ein Cache dazu:
 * `GET /weather/icon/:code` antwortete hinter `requireAuth` mit
 * `Cache-Control: public, max-age=86400`, und ein Proxy mit
 * `proxy_ignore_headers Set-Cookie` haette das Credential fuer den naechsten
 * Abholer aufbewahrt. Die Route sendet seitdem `no-store`; die Drossel bleibt
 * wegen der Logs und als Schutz, falls je wieder eine cachebare Antwort hinter
 * dem Guard entsteht.
 *
 * Zwoelf Stunden halten beides zusammen: die Ein-Jahres-Zusage bleibt (ein
 * Tablett an der Wand meldet sich vielfach oefter), und das Cookie steht nur
 * noch in rund zwei Antworten am Tag statt in jeder.
 */
export const DISPLAY_COOKIE_REFRESH_AFTER_MS = 12 * 60 * 60 * 1000;

/**
 * Wie lange ein Display ohne Serverkontakt seine Listen offline zeigt.
 *
 * Der Service Worker haelt Listen nur neben einem gueltigen Ablauf (#2293,
 * public/sw.js, fail-closed). Eine Anmeldesitzung bringt ihn mit, ein Display
 * hat keine: sein `req.session` ist eine leere Huelle. Ohne eigene Grenze sah
 * ein Tablett an der Wand offline gar nichts mehr. Deshalb nennt der Server ihm
 * jetzt + 72 Stunden, und die Frist GLEITET: jede Antwort an das Display traegt
 * sie neu (`OFFLINE_EXPIRES_HEADER`), `/auth/me` als `sessionExpiresAt`. Drei
 * Tage tragen ein Wochenende mit gestoertem WLAN; ein widerrufenes Token zeigt
 * spaetestens so lange nach seinem letzten Kontakt noch den alten Stand, online
 * raeumt die 401 sofort.
 */
export const DISPLAY_OFFLINE_GRACE_MS = 72 * 60 * 60 * 1000;

/** Kopfzeile, mit der jede Antwort an ein Display die vorgerueckte Frist nennt. */
export const OFFLINE_EXPIRES_HEADER = 'X-Offline-Expires-At';

/** Bis wann ein Display, das jetzt Kontakt hat, offline lesen darf (ms seit Epoche). */
export function displayOfflineExpiresAt(now = Date.now()) {
  return now + DISPLAY_OFFLINE_GRACE_MS;
}

/**
 * Ist seit der letzten Auffrischung genug Zeit vergangen? `null` heisst "noch
 * nie" und ist sofort faellig - richtig fuer jedes Geraet, das vor Migration
 * 216 gekoppelt wurde.
 */
function cookieRefreshDue(lastRefreshedAt, nowIsoString) {
  if (!lastRefreshedAt) return true;
  const last = Date.parse(lastRefreshedAt);
  const now = Date.parse(nowIsoString);
  // Ein unlesbarer Zeitstempel frischt auf: lieber ein Cookie zu viel als ein
  // Geraet, das irgendwann still ausfaellt.
  if (!Number.isFinite(last) || !Number.isFinite(now)) return true;
  return now - last >= DISPLAY_COOKIE_REFRESH_AFTER_MS;
}

/**
 * Die Cookie-Optionen - EINE Quelle fuer beide Setzer.
 *
 * Kopplung und Auffrischung muessen bis auf den letzten Schalter gleich
 * schreiben: weichen sie ab, legt der Browser ein ZWEITES Cookie desselben
 * Namens an (Pfad und Domain gehoeren zur Identitaet, nicht zum Wert), und
 * welches davon mitgeschickt wird, entscheidet dann die Reihenfolge im Header.
 * `secure` wird bei jedem Aufruf frisch gelesen, weil Tests die Umgebung
 * zwischen zwei Faellen umstellen.
 */
/**
 * Nur die IDENTITAET des Cookies, ohne Laufzeit - fuer `clearCookie`.
 *
 * Express loescht ein Cookie, indem es dasselbe noch einmal setzt, und "dasselbe"
 * heisst: gleicher Name, gleicher Pfad, gleiche Domain, gleiche Flags. Weicht
 * eine davon ab, entsteht ein ZWEITES Cookie statt eines geloeschten. Deshalb
 * fallen hier nur `maxAge` weg und alles andere bleibt an einer Stelle.
 */
export function displayCookieIdentity() {
  const { maxAge, ...identity } = displayCookieOptions();
  return identity;
}

export function displayCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.SESSION_SECURE === 'true',
    sameSite: 'lax',
    maxAge: DISPLAY_COOKIE_MAX_AGE,
    path: '/',
  };
}

/** Praefix des Klartext-Credentials - macht einen Fund in einem Log erkennbar. */
const DEVICE_TOKEN_PREFIX = 'yuvomi_display_';

/**
 * Der Platzhalter im Passwortfeld. `users.password_hash` ist NOT NULL, und ein
 * Konto ohne Passwort ist in diesem Schema schon einmal beantwortet worden:
 * SSO-Konten tragen `$oidc$` (services/oidc.js). Ein Display traegt sein eigenes
 * Zeichen aus demselben Grund und mit derselben Wirkung - kein Passwort-Hash
 * dieser Welt vergleicht sich erfolgreich dagegen.
 */
export const DISPLAY_PASSWORD_SENTINEL = '$display$';

/**
 * Das Alphabet des Kopplungscodes: Grossbuchstaben und Ziffern OHNE die Paare,
 * die auf einem Bildschirm gleich aussehen (0/O, 1/I/L, 8/B, 5/S, 2/Z). Wer den
 * Code von einem Laptop abliest und auf einer Bildschirmtastatur eintippt, soll
 * nicht an der Schriftart scheitern.
 */
const CODE_ALPHABET = 'ACDEFGHJKMNPQRTUVWXY34679';
const CODE_LENGTH = 10;

/** Wie lange ein Kopplungscode gilt. Kurz, weil er fuer seine Lebensdauer einem
 *  Credential gleichkommt: wer ihn liest, koppelt sein eigenes Geraet. */
export const PAIRING_CODE_TTL_MS = 15 * 60 * 1000;

/** sha256, wie bei den API-Tokens - dasselbe Verfahren fuer dieselbe Art Geheimnis. */
function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function nowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Beendet alle offenen Kopplungscodes, die dieses Konto ausgestellt hat (nur ein
 * Administrator darf das): beim Entfernen des Kontos und bei der Herabstufung.
 *
 * @param {any} db
 * @param {number} createdBy
 */
export function endPairingCodesIssuedBy(db, createdBy) {
  db.prepare(`
    UPDATE display_pairing_codes SET used_at = ? WHERE created_by = ? AND used_at IS NULL
  `).run(nowIso(), createdBy);
}

/**
 * Ein Kopplungscode in Klartext.
 *
 * `randomInt` statt `randomBytes() % alphabet.length`: der Modulo-Weg bevorzugt
 * die vorderen Zeichen des Alphabets, weil 256 kein Vielfaches von 25 ist. Bei
 * zehn Stellen ist der Unterschied klein, aber er ist umsonst zu vermeiden.
 */
export function generatePairingCode() {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return out;
}

/**
 * Die Schreibweise, in der ein Code verglichen wird.
 *
 * Ein Mensch tippt ihn ab, also fallen Leerzeichen und Bindestriche weg (die
 * Anzeige gruppiert ihn zur Lesbarkeit) und Kleinbuchstaben werden gross. Ohne
 * das scheitert die Kopplung an einer Autokorrektur, und der Fehler saehe aus
 * wie ein falscher Code.
 */
export function normalizePairingCode(input) {
  return String(input || '').replace(/[\s-]/g, '').toUpperCase();
}

/**
 * Das Geraete-Credential aus dem Cookie-Header eines Requests.
 *
 * VON HAND GEPARST, WEIL DAS PROJEKT KEINEN cookie-parser HAT und ein
 * Fremdpaket fuer eine Zeile Zeichenkettenarbeit die falsche Rechnung waere
 * (Frameworkfreiheit als Dauerentscheidung, CONTRIBUTING.md). express-session
 * parst sein eigenes Cookie selbst, die CSRF-Pruefung vergleicht gegen die
 * Sitzung - es gibt im Haus schlicht keinen fertigen Leser, den man teilen
 * koennte.
 *
 * Die Aufteilung ist bewusst streng: nur das erste `=` trennt Name und Wert,
 * denn base64url endet auf keinem `=`, aber ein fremdes Cookie darf eines
 * enthalten, ohne diesen Leser durcheinanderzubringen.
 */
export function displayTokenFromRequest(req) {
  const header = req?.headers?.cookie;
  if (typeof header !== 'string' || !header) return null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    if (part.slice(0, at).trim() !== DISPLAY_COOKIE) continue;
    const value = part.slice(at + 1).trim();
    if (!value) return null;
    // `decodeURIComponent` WIRFT bei einer kaputten Prozentfolge (`%`, `%zz`,
    // eine abgeschnittene Mehrbyte-Folge). Dieser Leser haengt an zwei Stellen
    // OHNE Authentifizierung: in `requireAuth` und am Eingang des Auth-Routers.
    // Ein Browser mit `Cookie: yuvomi.display=%` bekaeme damit auf JEDEN Request
    // ein 500 - auch auf `POST /auth/login`, also ohne jeden Weg zurueck.
    // Ein unlesbares Cookie ist kein Credential: null ist die richtige Antwort.
    try {
      return decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  return null;
}

/** Ist diese users-Zeile ein Display? */
export function isDisplayAccount(db, userId) {
  return Boolean(db.prepare('SELECT 1 FROM display_accounts WHERE user_id = ?').get(userId));
}

/**
 * Einen Kopplungscode fuer ein Display ausstellen.
 *
 * DER VORHERIGE CODE VERFAELLT DABEI. Zwei offene Codes fuer dasselbe Display
 * waeren zwei Schluessel fuer dieselbe Tuer, und der aeltere haenge unbemerkt in
 * der Welt - ein Administrator, der auf „neuen Code" tippt, weil der alte
 * verlorenging, erwartet genau das Gegenteil.
 *
 * @param {ReturnType<typeof import('../db.js').get>} db
 * @returns {{ code: string, expiresAt: string }} der Klartext, genau einmal
 */
export function issuePairingCode(db, userId, createdBy) {
  const code = generatePairingCode();
  const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
  withTx(db, () => {
    db.prepare(`
      UPDATE display_pairing_codes SET used_at = ?
       WHERE user_id = ? AND used_at IS NULL
    `).run(nowIso(), userId);
    db.prepare(`
      INSERT INTO display_pairing_codes (user_id, code_hash, expires_at, created_by)
      VALUES (?, ?, ?, ?)
    `).run(userId, hash(code), expiresAt, createdBy || null);
  });
  return { code, expiresAt };
}

/**
 * Does this code pair a display right now? Asks without using it up; whether it
 * still counts is decided by `redeemPairingCode`.
 * @param {ReturnType<typeof import('../db.js').get>} db
 * @param {string} rawCode
 */
export function pairingCodeIsOpen(db, rawCode) {
  const code = normalizePairingCode(rawCode);
  return code.length === CODE_LENGTH && !!db.prepare(`
    SELECT 1 FROM display_pairing_codes WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?
  `).get(hash(code), nowIso());
}

/**
 * Einen Kopplungscode gegen ein Geraete-Credential tauschen.
 *
 * DIE PRUEFUNG UND DAS ENTWERTEN SIND EINE EINHEIT. Beide stehen in derselben
 * Transaktion, und was den Doppeleinsatz tatsaechlich verhindert, ist der
 * synchrone Treiber: zwischen Lesen und Schreiben liegt kein Yield-Punkt, an
 * dem ein zweiter Request dazwischenkaeme (CLAUDE.md, kein `await` vor
 * DB-Calls).
 *
 * `spent.changes !== 1` ist deshalb KEIN Riegel, sondern eine Behauptung ueber
 * die Zeile darueber - und sie ist als solche gekennzeichnet, weil keine
 * Messung sie rot bekommt (per Mutation geprueft). Sie bleibt trotzdem stehen:
 * sie kostet nichts und faellt laut aus, sollte das SELECT je aus dieser
 * Transaktion wandern. Was die Einmaligkeit BELEGT, ist der Test, der denselben
 * Code zweimal einloest.
 *
 * @param {ReturnType<typeof import('../db.js').get>} db
 * @param {string} rawCode
 * @param {{ label?: string|null }} [options]
 * @returns {{ token: string, deviceId: number, userId: number }|null} null, wenn
 *          der Code unbekannt, abgelaufen oder schon benutzt ist - EIN Ergebnis
 *          fuer alle drei, damit die Antwort nicht verraet, welcher Fall vorlag.
 */
export function redeemPairingCode(db, rawCode, { label = null } = {}) {
  const code = normalizePairingCode(rawCode);
  if (code.length !== CODE_LENGTH) return null;

  const token = DEVICE_TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
  let result = null;

  withTx(db, () => {
    const now = nowIso();
    const row = db.prepare(`
      SELECT id, user_id FROM display_pairing_codes
       WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?
    `).get(hash(code), now);
    if (!row) return;

    const spent = db.prepare(
      'UPDATE display_pairing_codes SET used_at = ? WHERE id = ? AND used_at IS NULL',
    ).run(now, row.id);
    if (spent.changes !== 1) return;

    // EIN DISPLAY, EIN GERAET. Ein neuer Kopplungsvorgang widerruft das alte
    // Credential, statt ein zweites danebenzustellen: sonst bliebe das Tablett,
    // das jemand gerade ersetzt hat, still gueltig - und „zuletzt gesehen"
    // zeigte zwei Zeilen fuer ein Geraet, von dem nur eines an der Wand haengt.
    db.prepare(
      'UPDATE display_devices SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL',
    ).run(now, row.user_id);

    const ins = db.prepare(
      'INSERT INTO display_devices (user_id, token_hash, label) VALUES (?, ?, ?)',
    ).run(row.user_id, hash(token), label || null);
    result = { token, deviceId: Number(ins.lastInsertRowid), userId: row.user_id };
  });

  return result;
}

/**
 * Das Credential eines Requests aufloesen.
 *
 * `last_seen_at` WIRD HIER GESCHRIEBEN, und zwar bei jedem Request. Es ist die
 * einzige Auskunft, auf die ein Widerruf sich stuetzen kann: „welches Tablett
 * ist das eigentlich" beantwortet niemand aus einem Namen, den ein Mensch vor
 * Monaten vergeben hat. Die Schreiblast ist eine UPDATE-Zeile auf einem
 * eindeutigen Index, dieselbe, die `api_tokens.last_used_at` schon traegt.
 *
 * @param {ReturnType<typeof import('../db.js').get>} db
 * @param {string} token
 * @returns {{ userId: number, deviceId: number }|null}
 */
export function authenticateDisplayDevice(db, token) {
  if (!token || typeof token !== 'string') return null;
  const row = db.prepare(`
    SELECT d.id, d.user_id, d.cookie_refreshed_at, da.show_screensaver, da.device_settings
      FROM display_devices d
      JOIN display_accounts da ON da.user_id = d.user_id
     WHERE d.token_hash = ? AND d.revoked_at IS NULL
  `).get(hash(token));
  if (!row) return null;
  const seen = nowIso();
  // ZWEI UHREN, UND DIE FRISTFRAGE HAENGT AN DER ZWEITEN. `last_seen_at` wird
  // bei jedem Request neu gesetzt; haengte die Frist daran, waere sie nach dem
  // ersten Zugriff nie wieder um - das Cookie wuerde genau EINMAL nachdatiert
  // und liefe danach doch ab. `cookie_refreshed_at` bewegt sich nur, wenn
  // wirklich ein Set-Cookie hinausgeht (Migration 216).
  //
  // DIESE FUNKTION STELLT NUR FEST, SIE VERBRAUCHT NICHT. Das Nachdatieren
  // schreibt `markDisplayCookieRefreshed()`, und das ruft genau die Stelle, die
  // das Cookie auch setzt. Der Grund steht dort: diese Funktion laeuft je
  // Request bis zu ZWEIMAL - der Riegel des Auth-Routers prueft mit ihr und
  // wirft das Ergebnis weg, erst `requireAuth` danach setzt Cookies. Wuerde
  // schon das Feststellen die Frist verbrauchen, bekaeme ausgerechnet
  // `/auth/me` - die Route, die ein Tablett beim Start fragt - nie eine
  // Auffrischung zu sehen.
  // Waehrend eines Restores nimmt die Datenbank keine Schreibzugriffe an
  // (#1431): kein `last_seen_at` und keine Auffrischung, deren Frist sich
  // nicht festhalten liesse. Das Tablett bleibt angemeldet wie zuvor.
  // `showScreensaver` ist die Wahl des Administrators fuer dieses Display
  // (#1766, Migration 244); die Gates in server/index.js lassen die Fotos des
  // Bildschirmschoners nur damit durch.
  const showScreensaver = row.show_screensaver === 1;
  const deviceSettings = parseDisplayDeviceSettings(row.device_settings);
  if (dbModule.isRestoreRunning()) return { userId: row.user_id, deviceId: row.id, refreshCookie: false, showScreensaver, deviceSettings };
  const refreshCookie = cookieRefreshDue(row.cookie_refreshed_at, seen);
  db.prepare('UPDATE display_devices SET last_seen_at = ? WHERE id = ?').run(seen, row.id);
  return { userId: row.user_id, deviceId: row.id, refreshCookie, showScreensaver, deviceSettings };
}

/**
 * Festhalten, dass das Cookie dieses Geraets gerade neu gesetzt wurde.
 *
 * Getrennt vom Feststellen, damit die Frist nur verbraucht wird, wenn wirklich
 * ein `Set-Cookie` hinausgeht - siehe die Begruendung in
 * `authenticateDisplayDevice()`.
 *
 * @param {ReturnType<typeof import('../db.js').get>} db
 * @param {number} deviceId
 */
export function markDisplayCookieRefreshed(db, deviceId) {
  db.prepare('UPDATE display_devices SET cookie_refreshed_at = ? WHERE id = ?')
    .run(nowIso(), deviceId);
}

/**
 * Ein Geraet widerrufen. Setzt `revoked_at`, es loescht nichts - dieselbe Regel
 * wie beim API-Token, damit ein Widerruf nachweisbar bleibt. Idempotent ueber
 * `COALESCE`: zweimal widerrufen verschiebt den Zeitpunkt nicht.
 *
 * @param {ReturnType<typeof import('../db.js').get>} db
 * @param {number} deviceId
 */
export function revokeDisplayDevice(db, deviceId) {
  return db.prepare(
    'UPDATE display_devices SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?',
  ).run(nowIso(), deviceId).changes > 0;
}

/**
 * Die Zeile eines WIDERRUFENEN Geraets entfernen (D#1672).
 *
 * Jede neue Kopplung widerruft das Geraet davor, und die Zeile blieb fuer
 * immer in der Liste - nach dem dritten Tablettwechsel standen drei tote
 * Eintraege ueber dem einen, das an der Wand haengt. Entfernt wird nur, was
 * widerrufen ist: ein gekoppeltes Geraet verliert seinen Zugang ueber den
 * Widerruf, der den Zeitpunkt hinterlaesst, nicht ueber eine Luecke. Pruefen
 * und Loeschen sind eine Anweisung.
 * @param {ReturnType<typeof import('../db.js').get>} db
 * @param {number} deviceId
 * @returns {boolean} ob eine Zeile ging
 */
export function removeRevokedDisplayDevice(db, deviceId) {
  return db.prepare(
    'DELETE FROM display_devices WHERE id = ? AND revoked_at IS NOT NULL',
  ).run(deviceId).changes > 0;
}

/**
 * Die Geraete eines Displays, neueste zuerst - ohne jedes Geheimnis.
 * @param {ReturnType<typeof import('../db.js').get>} db
 * @param {number} userId
 * @returns {Array<{ id: number, label: string|null, last_seen_at: string|null, revoked_at: string|null, created_at: string }>}
 */
export function listDisplayDevices(db, userId) {
  return db.prepare(`
    SELECT id, label, last_seen_at, revoked_at, created_at
      FROM display_devices WHERE user_id = ?
     ORDER BY id DESC
  `).all(userId);
}
