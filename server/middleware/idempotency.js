/**
 * Modul: Idempotenz für schreibende Anfragen der öffentlichen API (#822)
 * Zweck: Ein wiederholter POST mit demselben `Idempotency-Key` legt kein
 *        zweites Mal an, sondern gibt die Antwort des ersten Versuchs zurück.
 * Abhängigkeiten: node:crypto, server/db.js (Tabelle `idempotency_keys`, v153)
 *
 * WARUM DAS NICHT DER CLIENT LÖSEN KANN: schickt er POST und die Antwort geht
 * unterwegs verloren, weiß er hinterher nicht, ob angelegt wurde. Wiederholt
 * er, riskiert er eine Dublette; wiederholt er nicht, riskiert er den Verlust.
 * Auflösen lässt sich das nur an der Stelle, die die Mutation ausführt.
 *
 * OPT-IN ÜBER DEN HEADER, und das ist der Grund, warum die Middleware für den
 * ganzen `/api/v1`-Namensraum gilt statt nur für den Endpoint, an dem #822
 * gemeldet wurde: ohne Header ändert sich für keinen bestehenden Aufrufer
 * irgendetwas. Eine Zusage, die nur an einem von zwanzig Endpoints gilt, wäre
 * dagegen selbst eine Falle - der nächste Aufrufer probiert sie beim zweiten
 * und bekommt stillschweigend seine Dublette.
 *
 * NUR POST. PUT und DELETE sind per HTTP-Definition schon idempotent (Ausnahme:
 * addsRowsByPut()), GET ist folgenlos. PATCH bleibt bewusst draußen: dort ist die Wiederholung fachlich
 * mehrdeutig (ein „setze auf X" ist idempotent, ein „erhöhe um 1" nicht), und
 * eine halbe Zusage ist schlechter als keine.
 *
 * Antwortverhalten:
 *   - Erster Versuch          → Route läuft, Antwort wird festgehalten
 *   - Wiederholung, gleich    → gespeicherte Antwort, `Idempotent-Replayed: true`
 *   - Wiederholung, anders    → 409 (Schlüssel für zwei verschiedene Anfragen)
 *   - Wiederholung, parallel  → 409 (der erste Versuch läuft noch)
 */

import crypto from 'node:crypto';
import * as db from '../db.js';
import { hadNoBody } from './empty-body.js';

const HEADER = 'idempotency-key';
const MAX_KEY_LENGTH = 255;

/** Lebensdauer eines Schlüssels. Danach ist er wieder frei - dieselbe Frist,
 *  die auch Stripe seinen Aufrufern zusagt. */
const TTL_HOURS = 24;

/** Nach dieser Frist gilt ein Vorgang ohne Antwort als abgebrochen (Prozess
 *  während der Ausführung gestorben). Ohne sie bliebe der Schlüssel bis zum
 *  Ablauf der TTL blockiert und der Aufrufer käme nie wieder durch. */
const IN_FLIGHT_TIMEOUT_SECONDS = 60;

/**
 * PUT /schedule/days/:dateKey adds extra shifts, so unlike other PUTs a repeat
 * of it is not harmless.
 * @param {any} req
 */
function addsRowsByPut(req) {
  // Express takes any case and a trailing slash, so this does too.
  return req.method === 'PUT' && /^\/schedule\/days\/[^/]+\/?$/i.test(req.path);
}

/**
 * Kanonische Serialisierung für den Fingerabdruck.
 *
 * `JSON.stringify` allein reicht nicht: es schreibt die Schlüssel in
 * Einfügereihenfolge, und `{a:1,b:2}` und `{b:2,a:1}` sind derselbe Rumpf mit
 * zwei verschiedenen Zeichenketten. Der Aufrufer, der sein Objekt beim Retry
 * neu zusammensetzt, bekäme sonst einen Konflikt für eine Anfrage, die er
 * unverändert wiederholt hat.
 *
 * @param {any} value
 * @returns {string}
 */
function canonicalize(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalize(value[k])}`).join(',')}}`;
}

/**
 * Fingerabdruck einer Anfrage: Methode, Pfad und Rumpf.
 * @param {import('express').Request} req
 * @returns {string} sha256-Hex
 */
function fingerprint(req) {
  // Ohne Rumpf `null` wie vor #2209, obwohl server/index.js jetzt `{}` setzt:
  // ein davor gespeicherter Schluessel behaelt seinen Hash, und ein
  // ausdruecklich gesendetes `{}` bleibt davon unterschieden.
  const body = req.body === undefined || hadNoBody(req) ? null : req.body;
  return fingerprintOf(req.method, req.path, body);
}

/**
 * Der Fingerabdruck aus seinen drei Teilen, ohne Express: so rechnet ein zweiter
 * Eingang (der direkte MCP-Weg, Strang 4S S3b) denselben Hash wie die Middleware.
 * @param {string} method
 * @param {string} path  der Pfad unter dem Mount (`req.path`)
 * @param {any} body     `null`, wenn kein Rumpf kam
 * @returns {string} sha256-Hex
 */
function fingerprintOf(method, path, body) {
  return crypto.createHash('sha256')
    .update(`${method}\n${path}\n${canonicalize(body)}`)
    .digest('hex');
}

/**
 * Räumt abgelaufene Schlüssel weg. Läuft nur auf Anfragen, die überhaupt einen
 * Schlüssel tragen - das ist selten genug, dass es keinen Cron braucht, und
 * häufig genug, dass die Tabelle nicht wächst.
 * @param {import('../authorize/index.ts').Database} conn
 */
function purgeExpired(conn) {
  conn.prepare(
    `DELETE FROM idempotency_keys WHERE created_at < datetime('now', ?)`,
  ).run(`-${TTL_HOURS} hours`);
}

/**
 * Der Schlüssel aus dem Header, beschnitten, oder `null`, wenn er keiner sein
 * kann: leer, zu lang oder nicht druckbares ASCII.
 * @param {string} raw
 * @returns {string|null}
 */
function normalizeIdempotencyKey(raw) {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_KEY_LENGTH || /[^\x20-\x7E]/.test(trimmed)) return null;
  return trimmed;
}

/**
 * The key as it is stored. For a connected AI app (#4197) it belongs to the
 * connection, not to the person: two apps of one person both start at "1". The
 * hash keeps the length, the line break makes it a key that nobody can send in a
 * header. For everybody else it stays as it was sent.
 * @param {any} req
 * @param {string} key as normalizeIdempotencyKey() returns it
 */
function storedKey(req, key) {
  if (!req.authConnection) return key;
  return `connection\n${req.authConnection.connectionId}\n${crypto.createHash('sha256').update(key).digest('hex')}`;
}

/** Die Absage für einen Schlüssel, den normalizeIdempotencyKey() verwirft. */
const INVALID_KEY_BODY = Object.freeze({
  error: `Idempotency-Key must be printable ASCII, 1 to ${MAX_KEY_LENGTH} characters.`,
  code: 400,
});

/**
 * Eine Zeile von `idempotency_keys`, soweit sie hier gelesen wird.
 * @typedef {{ id: number, request_hash: string, status: number|null, response_body: string }} IdempotencyRow
 */

/**
 * @typedef {{ kind: 'proceed', recordId: number|bigint }
 *   | { kind: 'fresh' }
 *   | { kind: 'refuse', status: 409, body: { error: string, code: 409, reason: string } }
 *   | { kind: 'replay', status: number, responseBody: string }} IdempotencyClaim
 *   proceed: der Platzhalter gehört dieser Anfrage, ihre Antwort wird festgehalten;
 *   fresh: die Zeile verschwand zwischen Konflikt und Lesen, die Anfrage läuft
 *   ohne Gedächtnis; refuse: 409; replay: die gespeicherte Antwort, als JSON-Text
 *   (der Aufrufer parst sie selbst, siehe idempotencyMiddleware).
 */

/**
 * Beansprucht `key` für eine Anfrage, bevor die Route läuft. Ohne Express, damit
 * die Middleware und ein zweiter Eingang (der direkte MCP-Weg, Strang 4S S3b)
 * dieselbe Buchführung teilen. Wirft bei einem Fehler der Datenbank; der
 * Aufrufer behandelt das als „ohne Idempotenz weiter".
 * @param {import('../authorize/index.ts').Database} conn
 * @param {{ userId: number, key: string, method: string, path: string, hash: string }} request
 * @returns {IdempotencyClaim}
 */
function claimIdempotencyKey(conn, { userId, key, method, path, hash }) {
  purgeExpired(conn);

  // Der Platzhalter entsteht VOR der Route: ein gleichzeitiger zweiter
  // Versuch stößt sich damit am eindeutigen Index, statt neben dem ersten
  // herzulaufen. Genau dieser Fall - Client bricht ab und wiederholt sofort -
  // ist der, für den der Header überhaupt geschickt wird.
  const insert = /** @type {{ changes: number|bigint, lastInsertRowid: number|bigint }} */ (conn.prepare(`
    INSERT INTO idempotency_keys (user_id, key, method, path, request_hash)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id, key) DO NOTHING
  `).run(userId, key, method, path, hash));

  if (insert.changes !== 0) return { kind: 'proceed', recordId: insert.lastInsertRowid };

  const existing = /** @type {IdempotencyRow|undefined} */ (conn.prepare(
    'SELECT * FROM idempotency_keys WHERE user_id = ? AND key = ?',
  ).get(userId, key));

  // Zwischen Konflikt und Lesen kann die Zeile abgelaufen und geräumt
  // worden sein. Dann ist es schlicht ein neuer Vorgang.
  if (!existing) return { kind: 'fresh' };

  if (existing.request_hash !== hash) {
    return {
      kind: 'refuse',
      status: 409,
      body: {
        error: 'This Idempotency-Key was already used for a different request.',
        code: 409,
        // Fester Grund fuer Clients: der Text darf sich aendern, der Grund nicht.
        reason: 'idempotency_key_reused',
      },
    };
  }

  if (existing.status === null) {
    const stale = /** @type {{ stale: number }|undefined} */ (conn.prepare(
      `SELECT created_at < datetime('now', ?) AS stale FROM idempotency_keys WHERE id = ?`,
    ).get(`-${IN_FLIGHT_TIMEOUT_SECONDS} seconds`, existing.id));

    if (!stale?.stale) {
      return {
        kind: 'refuse',
        status: 409,
        body: {
          error: 'A request with this Idempotency-Key is still in progress.',
          code: 409,
          // Der Ausgang der ersten Anfrage ist offen - ein Client behaelt
          // Schluessel und Rumpf fuer den naechsten Versuch.
          reason: 'idempotency_in_progress',
        },
      };
    }
    // Abgebrochener Vorgang: der Platzhalter wird übernommen und die
    // Anfrage läuft erneut. Das Restrisiko ist bewusst - fiel der Prozess
    // zwischen Mutation und Festhalten der Antwort, kann die Wiederholung
    // ein zweites Mal anlegen. Die Alternative wäre ein Schlüssel, der bis
    // zum TTL-Ablauf tot ist, und das trifft jeden Abbruch statt nur den
    // seltenen Fall, in dem beide Hälften auseinanderfielen.
    conn.prepare(`UPDATE idempotency_keys SET created_at = datetime('now') WHERE id = ?`)
      .run(existing.id);
    return { kind: 'proceed', recordId: existing.id };
  }

  return { kind: 'replay', status: existing.status, responseBody: existing.response_body };
}

/**
 * Hält die Antwort eines beanspruchten Schlüssels fest: eine 2xx-Antwort zum
 * Wiedergeben, jede andere gibt den Schlüssel frei.
 * @param {import('../authorize/index.ts').Database} conn
 * @param {number|bigint} recordId
 * @param {number} status
 * @param {any} body
 */
function recordIdempotentResponse(conn, recordId, status, body) {
  if (status >= 200 && status < 300) {
    conn.prepare(`
      UPDATE idempotency_keys
         SET status = ?, response_body = ?, completed_at = datetime('now')
       WHERE id = ?
    `).run(status, JSON.stringify(body ?? null), recordId);
  } else {
    // Fehlschläge werden nicht zementiert: ein 400 nach korrigierter
    // Eingabe oder ein 500 nach behobener Ursache muss mit demselben
    // Schlüssel erneut versucht werden können.
    conn.prepare('DELETE FROM idempotency_keys WHERE id = ?').run(recordId);
  }
}

/**
 * Gibt einen Platzhalter frei, zu dem keine Antwort festgehalten wurde.
 * @param {import('../authorize/index.ts').Database} conn
 * @param {number|bigint} recordId
 */
function releaseIdempotencyKey(conn, recordId) {
  conn.prepare('DELETE FROM idempotency_keys WHERE id = ? AND status IS NULL').run(recordId);
}

/**
 * Idempotenz-Middleware. Muss NACH requireAuth laufen (`req.authUserId`).
 */
function idempotencyMiddleware(req, res, next) {
  const key = req.get(HEADER);
  // `undefined` heisst „kein Header" - ein LEERER Header dagegen ist ein
  // Aufrufer, der Retry-Sicherheit zu haben glaubt und keine bekaeme. Der wird
  // abgewiesen statt still durchgewunken.
  if (key === undefined || !(req.method === 'POST' || addsRowsByPut(req))) return next();

  const trimmed = normalizeIdempotencyKey(key);
  if (trimmed === null) return res.status(400).json({ ...INVALID_KEY_BODY });

  const userId = req.authUserId;
  if (!userId) return next(); // ohne Akteur kein Gedächtnis - nicht unsere Ebene

  const conn = db.get();
  const hash = fingerprint(req);
  let recordId = null;

  try {
    const claim = claimIdempotencyKey(conn, { userId, key: storedKey(req, trimmed), method: req.method, path: req.path, hash });
    if (claim.kind === 'fresh') return next();
    if (claim.kind === 'refuse') return res.status(claim.status).json(claim.body);
    if (claim.kind === 'replay') {
      // Der Kopf steht vor dem Parsen, wie seit #822: ein unlesbarer Rumpf
      // faellt ins catch darunter und die Route laeuft, mit diesem Kopf.
      res.setHeader('Idempotent-Replayed', 'true');
      return res.status(claim.status).json(JSON.parse(claim.responseBody));
    }
    recordId = claim.recordId;
  } catch {
    // Ein Gedächtnisproblem darf die eigentliche Anfrage nicht abweisen: ohne
    // Idempotenz ist sie das, was sie vor #822 war, mit Fehler ist sie weg.
    return next();
  }

  const originalJson = res.json.bind(res);
  let captured = false;

  // FESTGEHALTEN WIRD VOR DEM SENDEN, nicht im `finish`-Ereignis. Der Aufrufer
  // bekommt seine Antwort damit erst, wenn sie auch wiederholbar ist - sonst
  // läge zwischen „Antwort ist raus" und „Antwort ist gespeichert" genau die
  // Lücke, gegen die der Header antritt.
  res.json = (body) => {
    if (!captured) {
      captured = true;
      try {
        recordIdempotentResponse(db.get(), recordId, res.statusCode, body);
      } catch { /* siehe oben: Antwort geht vor */ }
    }
    return originalJson(body);
  };

  // Antworten ohne JSON-Rumpf (Downloads, `sendStatus`, abgebrochene
  // Verbindungen) lassen sich nicht wiedergeben - ihr Platzhalter darf den
  // Schlüssel nicht dauerhaft belegen.
  res.on('finish', () => {
    if (captured) return;
    try {
      releaseIdempotencyKey(db.get(), recordId);
    } catch { /* best effort */ }
  });

  return next();
}

export default idempotencyMiddleware;
export { canonicalize, fingerprint, TTL_HOURS, IN_FLIGHT_TIMEOUT_SECONDS, MAX_KEY_LENGTH };
