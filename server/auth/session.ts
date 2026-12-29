/**
 * Modul: Auth - Sitzung
 * Zweck: Session-Store auf der App-Datenbank, Cookie-Namen und -Attribute, die
 *        Pruefung von SESSION_SECRET und die Fabriken fuer Store, express-session
 *        und die Session-Middleware mit der oikos.sid-Uebernahme.
 *
 * ZUSTAND NUR IN DER FASSADE: dieses Modul legt beim Laden nichts an. Store,
 * express-session und die Middleware entstehen erst, wenn server/auth.js die
 * Fabriken ruft; die Pruefung von SESSION_SECRET laeuft dort als Aufruf
 * `assertSessionSecret(process.env)` bei JEDEM Laden der Fassade
 * (test/test-session-secret-guard.js laedt sie mehrfach, ein Kindmodul wird
 * nur einmal ausgewertet).
 * Abhängigkeiten: express-session, server/db.js, server/utils/session-lifetime.js
 */

import session from 'express-session';
import * as db from '../db.js';
import { restoreInProgressError } from '../utils/restore-messages.js';
import { SESSION_MAX_AGE_MS } from '../utils/session-lifetime.js';
import { createLogger } from '../logger.js';

const log = createLogger('Auth');

/** What the store reads from a session: the cookie lifetime, and whether somebody is signed in. */
type StoredSession = { cookie?: Partial<Record<'maxAge', number | null>>, userId?: number | null };
type StoreCallback = (err?: unknown, session?: unknown) => void;
type Middleware = (req: any, res: any, next: (err?: unknown) => void) => unknown;

/**
 * How long a session nobody is signed in to stays: the state of a sign-in on its
 * way (SSO, passkey, second factor). An hour of standing still, not the ninety
 * days of a signed-in one - the row is made for anybody who asks.
 */
const ANONYMOUS_SESSION_MAX_AGE_MS = 60 * 60_000;

/**
 * How far a signed-in session's stored expiry may lag before `touch` writes it
 * again. `touch` runs on every request, the static files included, and each
 * write is a commit on the SD card.
 */
const TOUCH_GRANULARITY_MS = 60_000;

function expiryOf(sess: StoredSession) {
  const ttl = sess.cookie?.maxAge ?? SESSION_MAX_AGE_MS;
  return Date.now() + (sess.userId ? ttl : Math.min(ttl, ANONYMOUS_SESSION_MAX_AGE_MS));
}

// --------------------------------------------------------
// Session-Store (better-sqlite3, gleiche DB-Instanz wie App)
// Eigene Implementierung - kein connect-sqlite3 (nutzt sqlite3-Bindings,
// die separat kompiliert werden müssten und die Fehlerquelle waren).
// --------------------------------------------------------
export class BetterSQLiteStore extends session.Store {
  /** The session objects that have a row: read from it, or saved by this request. */
  #stored = new WeakSet<object>();

  constructor() {
    super();
    // Tabelle anlegen falls nicht vorhanden
    db.get().exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        sid        TEXT PRIMARY KEY,
        sess       TEXT NOT NULL,
        expired_at INTEGER NOT NULL
      )
    `);
    // Abgelaufene Sessions regelmäßig aufräumen (alle 15 Minuten)
    setInterval(() => {
      // Waehrend eines Restores ist die Verbindung gesperrt oder zu (#1431) -
      // ein Wurf hier waere eine ungefangene Ausnahme im Timer.
      if (db.isRestoreRunning()) return;
      try {
        db.get().prepare('DELETE FROM sessions WHERE expired_at <= ?').run(Date.now());
      } catch (err: any) {
        log.warn(`Session cleanup failed: ${err?.message ?? err}`);
      }
    }, 15 * 60_000).unref();
  }

  get(sid: string, callback: StoreCallback) {
    // Waehrend eines Restores ist die Verbindung zeitweise zu (#1431). API-
    // Anfragen beantwortet `restoreWriteGate` dann schon mit 503; hier kommen
    // nur noch statische Dateien an, die keine Sitzung brauchen.
    if (db.isRestoreRunning() && !db.isDatabaseOpen()) return callback(null, null);
    try {
      const row = db.get()
        .prepare('SELECT sess FROM sessions WHERE sid = ? AND expired_at > ?')
        .get(sid, Date.now());
      callback(null, row ? JSON.parse(row.sess) : null);
    } catch (err) {
      callback(err);
    }
  }

  /** express-session turns a row it read into the session of the request here. */
  createSession(req: any, sess: any) {
    const loaded = super.createSession(req, sess);
    this.#stored.add(loaded);
    return loaded;
  }

  /**
   * A NEW session is inserted, a session that has a row is only updated. If that
   * row is gone, the session was ended while the request ran (signed out
   * elsewhere, new password, account removed), and saving it must not bring it
   * back: the write goes nowhere, and the next request is not signed in. That is
   * no error for the request itself, it was admitted while the session counted.
   */
  set(sid: string, sess: StoredSession, callback: StoreCallback) {
    // Waehrend eines Restores nimmt die Datenbank keine Schreibzugriffe an
    // (#1431). Nicht still verwerfen: eine Sitzung, die als gespeichert gilt,
    // aber fehlt, verliert etwa den OAuth-`state` (Codex-Befund in #1431). Ein
    // gewoehnlicher Seitenaufruf ruft `set()` gar nicht - er aendert die
    // Sitzung nicht, und die Cookie-Verlaengerung setzt waehrend eines Restores
    // aus. Der Fehler wird im globalen Fehlerbehandler zu 503.
    if (db.isRestoreRunning()) return callback(restoreInProgressError());
    try {
      const known = this.#stored.has(sess);
      const { changes } = db.get()
        .prepare(known
          ? 'UPDATE sessions SET sess = ?, expired_at = ? WHERE sid = ?'
          : 'INSERT INTO sessions (sess, expired_at, sid) VALUES (?, ?, ?)')
        .run(JSON.stringify(sess), expiryOf(sess), sid);
      if (known && changes === 0) log.debug('A session that ended meanwhile was not saved');
      this.#stored.add(sess);
      callback(null);
    } catch (err) {
      callback(err);
    }
  }

  destroy(sid: string, callback: StoreCallback) {
    if (db.isRestoreRunning()) return callback(restoreInProgressError());
    try {
      db.get().prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
      callback(null);
    } catch (err) {
      callback(err);
    }
  }

  /**
   * Die Auffrischung des Cookies (#1356) im Store nachtragen: neuer Ablauf in
   * `sess.cookie` (daraus liest `refreshSessionCookieIfDue` die Frist) und in
   * `expired_at`. NUR `UPDATE`: eine Zeile, die inzwischen widerrufen wurde,
   * bleibt weg, wie bei `set()`.
   */
  extendCookie(sid: string, expiresAt: number) {
    db.get()
      .prepare(`UPDATE sessions
                   SET sess = json_set(sess, '$.cookie.expires', ?, '$.cookie.originalMaxAge', ?),
                       expired_at = ?
                 WHERE sid = ?`)
      .run(new Date(expiresAt).toISOString(), SESSION_MAX_AGE_MS, expiresAt, sid);
  }

  // Laeuft bei JEDEM Request mit Sitzung, auch bei statischen Dateien: der
  // Eintrag gleitet also, auf eine Minute genau, mindestens so weit wie das
  // Cookie, das `requireAuth` nur alle zwoelf Stunden nachdatiert (#1356). Der
  // Store endet hoechstens eine Drosselfrist nach dem Cookie und hoechstens eine
  // Minute davor: dann, wenn ein Cookie neu ausgestellt wird, ohne dass die
  // Zeile mitschreibt (Uebernahme von oikos.sid, Laufzeit des Handlers).
  touch(sid: string, sess: StoredSession, callback: StoreCallback) {
    // Waehrend eines Restores: die Sitzung bleibt einfach so lange gueltig,
    // wie sie war (#1431) - statt jeden Seitenaufruf mit 500 zu beenden.
    if (db.isRestoreRunning()) return callback(null);
    try {
      const expiresAt = expiryOf(sess);
      db.get()
        .prepare('UPDATE sessions SET expired_at = ? WHERE sid = ? AND abs(expired_at - ?) >= ?')
        .run(expiresAt, sid, expiresAt, sess.userId ? TOUCH_GRANULARITY_MS : 0);
      callback(null);
    } catch (err) {
      callback(err);
    }
  }
}

// Session-Cookie-Name. Legacy „Oikos"-Installationen nutzten `oikos.sid`; der
// Name ist nun `yuvomi.sid`. Der Wechsel ist NAHTLOS (kein Zwangs-Logout): der
// signierte Session-Wert ist nur über den Wert (die sid) signiert, nicht über den
// Cookie-Namen — daher kann ein vorhandenes `oikos.sid` transparent als
// `yuvomi.sid` weitergereicht werden (siehe sessionMiddleware unten).
export const SESSION_COOKIE = 'yuvomi.sid';
export const LEGACY_SESSION_COOKIE = 'oikos.sid';

/**
 * Die Attribute des Session-Cookies - EINE Quelle fuer express-session, die
 * oikos.sid-Uebernahme und die Auffrischung. Weichen sie ab, legt der Browser
 * ein zweites Cookie gleichen Namens an (Pfad und Domain gehoeren zur
 * Identitaet). `secure` wird bei jedem Aufruf frisch gelesen.
 */
export function sessionCookieOptions() {
  return {
    httpOnly: true,
    // secure=false by default; set SESSION_SECURE=true when behind an HTTPS reverse proxy
    secure: process.env.SESSION_SECURE === 'true',
    // lax (not strict): Safari ITP blocks strict cookies on certain navigations
    // (e.g. reverse proxy, direct URL entry), causing 401 on login. Lax is safe
    // because CSRF is protected by the double-submit token and HTTPS secure flag.
    sameSite: 'lax',
    // Gleitend: `requireAuth` datiert das Cookie gedrosselt nach (#1356).
    maxAge: SESSION_MAX_AGE_MS,
    path: '/',
  };
}

/**
 * Session-Middleware konfigurieren.
 * Wird in server/index.js eingebunden.
 *
 * Ein Platzhalter aus `.env.example` ist kein Geheimnis.
 *
 * `.env.example` liefert `SESSION_SECRET=REPLACE_WITH_A_LONG_RANDOM_STRING`.
 * Wer die Quick-Start-Zeilen am Stueck kopiert und das Bearbeiten von `.env`
 * ueberspringt, signiert seine Session-Cookies gegen eine Konstante, die in
 * diesem Repository steht - also gegen nichts. Wer die Instanz erreicht, kann
 * sich damit ein Admin-Cookie ausstellen; das wiegt schwerer als ein
 * mitgelesener Datenbankschluessel, der nur die Datei im Ruhezustand betrifft.
 *
 * ANDERS ALS BEIM DATENBANKSCHLUESSEL (server/db.js) bricht dieser Guard auch
 * bei einer BESTEHENDEN Installation ab, statt nur zu warnen. Dort waere der
 * Abbruch teurer als der Fehler: ein Schluesselwechsel macht die Datenbank
 * unlesbar, eine laufende Instanz haette also ihre Daten verloren. Hier kostet
 * die Reparatur eine neue Zeile in `.env` und einen erneuten Login - alle
 * Sessions werden ungueltig, sonst nichts. Weiterlaufen zu lassen hiesse, ein
 * offenes Tor offen zu halten, solange niemand die Warnung liest.
 *
 * Gerufen von server/auth.js beim Laden, an derselben Stelle wie vorher die
 * beiden Abfragen auf Modulebene: nach dem Store, vor express-session.
 */
export function assertSessionSecret(env: NodeJS.ProcessEnv) {
  if (!env.SESSION_SECRET) {
    throw new Error('[Auth] SESSION_SECRET must be set in .env. Run: node setup.js');
  }

  if (env.SESSION_SECRET.startsWith('REPLACE_WITH_')) {
    throw new Error(
      '[Auth] SESSION_SECRET is still the placeholder from .env.example ' +
      `(${env.SESSION_SECRET}). That value is published in this ` +
      'repository, so anyone who can reach this instance could forge a session ' +
      'cookie and sign in as any user. Generate a real one with ' +
      '`openssl rand -base64 48` and put it in .env. Everyone will have to sign ' +
      'in again once - nothing else is lost.'
    );
  }
}

/** Der Store der Fassade; jede Ladung von server/auth.js legt ihren eigenen an. */
/**
 * Is this browser still signed in as this person? For a write behind an `await`:
 * the request was admitted while the session counted, and it can end meanwhile
 * (signed out elsewhere, new password). Ask it in the transaction of the write.
 */
export function isSignedIn(sid: string, userId: number): boolean {
  const row = db.get().prepare('SELECT sess FROM sessions WHERE sid = ? AND expired_at > ?').get(sid, Date.now());
  return Boolean(row) && JSON.parse(row.sess).userId === userId;
}

export function createSessionStore() {
  return new BetterSQLiteStore();
}

/** express-session ueber dem Store der Fassade. */
export function createExpressSession(sessionStore: BetterSQLiteStore): Middleware {
  return session({
    store: sessionStore,
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    name: SESSION_COOKIE,
    cookie: sessionCookieOptions(),
  });
}

/** Die Session-Middleware der Fassade, gebunden an deren express-session. */
export function createSessionMiddleware(expressSession: Middleware) {
  /**
   * Session-Middleware mit nahtloser Legacy-Cookie-Migration.
   * Trägt ein vorhandenes `oikos.sid`-Cookie einmalig als `yuvomi.sid` nach, sodass
   * bestehende Anmeldungen über das Rename hinweg gültig bleiben (gleiche signierte
   * sid, gleiches SESSION_SECRET). Das alte Cookie wird dabei verworfen.
   */
  function sessionMiddleware(req: any, res: any, next: (err?: unknown) => void) {
    const header = req.headers.cookie;
    if (header && header.includes(`${LEGACY_SESSION_COOKIE}=`) && !header.includes(`${SESSION_COOKIE}=`)) {
      const match = header.match(/(?:^|;\s*)oikos\.sid=([^;]+)/);
      if (match) {
        const legacyValue = match[1];
        // 1. Legacy-Wert zusätzlich unter dem neuen Namen exponieren, damit
        //    express-session die Session in DIESEM Request findet.
        req.headers.cookie = `${header}; ${SESSION_COOKIE}=${legacyValue}`;
        // 2. Den neuen Cookie EXPLIZIT setzen — mit demselben (bereits signierten,
        //    bereits URL-kodierten) Wert und denselben Attributen wie expressSession.
        //    Sonst sendet express-session bei read-only-Requests (/auth/me, /version),
        //    die die Session nicht verändern, KEIN Set-Cookie — und der Browser bliebe
        //    nach dem Verwerfen von oikos.sid komplett ohne Session-Cookie zurück.
        res.cookie(SESSION_COOKIE, legacyValue, {
          ...sessionCookieOptions(),
          encode: (v: string) => v, // Wert ist bereits kodiert → kein Doppel-Encoding
        });
        // 3. Erst jetzt das Legacy-Cookie verwerfen (der neue Cookie ist gesetzt).
        res.clearCookie(LEGACY_SESSION_COOKIE, { path: '/' });
      }
    }
    return expressSession(req, res, next);
  }
  return sessionMiddleware;
}
