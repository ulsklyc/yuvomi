/**
 * Modul: Push-Service
 * Zweck: VAPID-Schlüssel auflösen/persistieren und Web-Push-Nachrichten senden.
 * Abhängigkeiten: web-push, server/utils/ssrf.js, server/services/household-members.js
 */
import { createHash } from 'node:crypto';
import https from 'node:https';
import { isIP } from 'node:net';
import { parse as legacyParseUrl } from 'node:url';
import webpushDefault from 'web-push';
import { createLogger } from '../logger.js';
import {
  createGuardedLookup, isBlockedAddress, isBlockedHostname, normalizeHostname,
} from '../utils/ssrf.js';
import { isActiveAccount } from './household-members.js';

const log = createLogger('Push');

/**
 * Letzte Ausweich-Adresse für das VAPID-Subject. `example.com` ist per RFC 2606
 * reserviert und im DNS auflösbar - anders als das frühere `admin@localhost`,
 * das Apple ablehnt (siehe normalizeSubject).
 */
const FALLBACK_SUBJECT = 'mailto:admin@example.com';

const LOCAL_HOSTS = new Set(['localhost', 'localhost.localdomain', '127.0.0.1', '[::1]', '::1']);
const LOCAL_SUFFIXES = ['.local', '.localdomain', '.internal', '.lan', '.home', '.invalid'];

/**
 * Obergrenze fuer einen einzelnen Versand. Ein Push-Dienst antwortet in
 * Millisekunden; ein Ziel, das die Verbindung annimmt und dann schweigt, darf
 * weder die Erinnerungsrunde noch den Restore aufhalten, der auf laufende
 * Versandjobs wartet. Dient als Leerlauf-Timeout des Sockets UND als harte
 * Frist fuer den ganzen Versand (ein tropfender Server unterliefe das erste).
 */
export const PUSH_SEND_TIMEOUT_MS = 10_000;

/**
 * Darf an diesen Endpoint gesendet werden? Echte Push-Dienste (FCM, Mozilla,
 * Apple, Microsoft) sind oeffentliche https-Hosts. Abgewiesen werden alles
 * ausser https, `localhost` und reservierte interne Suffixe sowie IP-Literale
 * aus privaten, lokalen oder reservierten Netzen.
 *
 * Ein IP-Literal muss hier fallen: Node fragt den `lookup` des Agents nur fuer
 * Hostnamen, eine Literal-Adresse wird ohne ihn verbunden. Hostnamen prueft
 * der Guard-Lookup beim Verbindungsaufbau (gegen DNS-Rebinding) - deshalb hier
 * keine eigene Aufloesung.
 *
 * `href` ist die WHATWG-normalisierte Form (z. B. `https://2130706433/` wird
 * `https://127.0.0.1/`); gesendet wird an sie, damit Pruefung und Versand
 * dieselbe Adresse sehen.
 *
 * DERSELBE HOST AUCH FUER web-push: Es liest den Endpoint mit dem alten
 * `url.parse`, und das schneidet einen Hostnamen am ersten Zeichen ab, das es
 * dort nicht erwartet. Aus `127.0.0.1{.evil.com` (fuer WHATWG ein Domainname,
 * also erst beim Lookup geprueft) wurde so das Literal 127.0.0.1, verbunden
 * ohne Lookup. Deshalb nur Hostnamen aus Buchstaben, Ziffern, `-` und `.` - so
 * sieht jeder Push-Dienst aus - und zur Sicherheit derselbe Host in beiden
 * Parsern.
 *
 * @returns {{ ok: true, href: string, host: string } | { ok: false, reason: string }}
 */
export function checkPushEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 2048) {
    return { ok: false, reason: 'invalid' };
  }
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'scheme' };
  if (url.username || url.password) return { ok: false, reason: 'invalid' };
  const hostname = normalizeHostname(url.hostname).replace(/\.$/, '');
  if (!hostname) return { ok: false, reason: 'invalid' };
  if (!isIP(hostname) && !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(hostname)) {
    return { ok: false, reason: 'invalid' };
  }
  if (normalizeHostname(legacyParseUrl(url.href).hostname ?? '').replace(/\.$/, '') !== hostname) {
    return { ok: false, reason: 'invalid' };
  }
  if (isBlockedHostname(hostname)) return { ok: false, reason: 'private' };
  if (isIP(hostname) && isBlockedAddress(hostname)) return { ok: false, reason: 'private' };
  return { ok: true, href: url.href, host: url.host };
}

/** Nur der Host des Endpoints - der volle Endpoint enthält ein Geräte-Token. */
function pushHost(endpoint) {
  try {
    return new URL(endpoint).host;
  } catch {
    return 'unknown';
  }
}

/**
 * Ein Host, den ein Push-Dienst als erreichbar durchgehen lässt: benannte Domain
 * mit TLD, kein Loopback und keine reine LAN-Endung.
 */
function isRoutableHost(host) {
  if (!host) return false;
  const h = String(host).toLowerCase().replace(/\.$/, '');
  if (LOCAL_HOSTS.has(h)) return false;
  if (LOCAL_SUFFIXES.some((suffix) => h.endsWith(suffix))) return false;
  const dot = h.lastIndexOf('.');
  return dot > 0 && dot < h.length - 1;
}

/**
 * Prüft einen Subject-Kandidaten und gibt ihn normalisiert zurück, sonst null.
 *
 * Hintergrund: Apple (web.push.apple.com) validiert die `sub`-Claim des
 * VAPID-JWT strenger als FCM und Mozilla. Ein nicht routbarer Wert - allen voran
 * der frühere Default `mailto:admin@localhost` - wird mit `403 BadJwtToken`
 * abgewiesen, wodurch Push auf iOS/iPadOS komplett ausfällt, während dieselbe
 * Installation an Android problemlos ausliefert (Discussion #580).
 */
function normalizeSubject(raw) {
  if (!raw) return null;
  const value = String(raw).trim();
  if (!value) return null;

  if (value.toLowerCase().startsWith('mailto:')) {
    const address = value.slice('mailto:'.length).trim();
    const at = address.lastIndexOf('@');
    if (at <= 0) return null;
    return isRoutableHost(address.slice(at + 1)) ? `mailto:${address}` : null;
  }

  // Bloße Mailadresse ohne Schema akzeptieren - ein häufiger Konfigurationsfehler.
  if (!value.includes('://') && value.includes('@')) {
    return normalizeSubject(`mailto:${value}`);
  }

  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return isRoutableHost(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}

/** Eine Pause laeuft nach dieser Zeit ab und heilt sich ohne Erneuerung (#1904). */
const WALL_PAUSE_MAX_AGE_HOURS = 12;

/**
 * Baut den Push-Service. Die Verbindung kommt bei jedem Aufruf mit - der
 * Service haelt keine, weil ein Restore sie austauscht.
 * @param {{ webpush?: any, dnsLookup?: any, timeoutMs?: number }} [options]
 */
export function createPushService({
  webpush = webpushDefault,
  // Fuer Tests injizierbar: der DNS-Lookup UNTER dem Guard, die Frist.
  dnsLookup,
  timeoutMs = PUSH_SEND_TIMEOUT_MS,
} = {}) {
  // ensureVapid() läuft bei jedem Versand - der Hinweis auf den Platzhalter soll
  // die Logs nicht fluten, aber nach einer Konfigurationsänderung wieder greifen.
  let lastWarnedSubject = null;

  /**
   * @param {import('../authorize/index.ts').Database} db
   * @param {string} key
   */
  function cfgGet(db, key) {
    const row = db.prepare('SELECT value FROM sync_config WHERE key = ?').get(key);
    return row?.value ?? null;
  }
  /**
   * @param {import('../authorize/index.ts').Database} db
   * @param {string} key
   * @param {string} value
   */
  function cfgSet(db, key, value) {
    db.prepare(`
      INSERT INTO sync_config (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value);
  }

  /**
   * @param {import('../authorize/index.ts').Database} db
   */
  function ensureVapid(db) {
    let pub  = process.env.VAPID_PUBLIC_KEY  || cfgGet(db, 'push_vapid_public');
    let priv = process.env.VAPID_PRIVATE_KEY || cfgGet(db, 'push_vapid_private');
    if (!pub || !priv) {
      const keys = webpush.generateVAPIDKeys();
      pub = keys.publicKey;
      priv = keys.privateKey;
      cfgSet(db, 'push_vapid_public', pub);
      cfgSet(db, 'push_vapid_private', priv);
    }
    const subject = resolveSubject(db);
    webpush.setVapidDetails(subject, pub, priv);
    return { publicKey: pub, privateKey: priv, subject };
  }

  /**
   * Erster routbarer Kandidat gewinnt: explizites Env, dann die Absenderadresse
   * aus den Mail-Einstellungen, dann die öffentliche Origin der Installation.
   * Greift keiner, bleibt nur der Platzhalter - mit Hinweis im Log, weil Apple
   * einen unbrauchbaren Wert stumm mit 403 quittiert.
   * @param {import('../authorize/index.ts').Database} db
   */
  function resolveSubject(db) {
    const candidates = [
      ['VAPID_SUBJECT', process.env.VAPID_SUBJECT],
      ['email_from_address', cfgGet(db, 'email_from_address')],
      ['BASE_URL', process.env.BASE_URL],
    ];

    for (const [source, raw] of candidates) {
      const subject = normalizeSubject(raw);
      if (subject) return subject;
      if (raw && String(raw).trim()) {
        log.warn(`Ignoring unusable VAPID subject from ${source} (not routable): ${String(raw).trim()}`);
      }
    }

    if (lastWarnedSubject !== FALLBACK_SUBJECT) {
      lastWarnedSubject = FALLBACK_SUBJECT;
      log.warn(
        `No routable VAPID subject configured, falling back to ${FALLBACK_SUBJECT}. `
        + 'Set VAPID_SUBJECT (mailto: address or https: origin) or BASE_URL - '
        + 'Apple rejects pushes signed with a non-routable subject.',
      );
    }
    return FALLBACK_SUBJECT;
  }

  /**
   * @param {import('../authorize/index.ts').Database} db
   * @returns {string}
   */
  function getPublicKey(db) {
    return ensureVapid(db).publicKey;
  }

  /**
   * Ein Versand mit eigenem Agent: dessen `lookup` prueft jede aufgeloeste
   * Adresse beim Verbindungsaufbau, `timeout` begrenzt den Leerlauf des
   * Sockets, die Frist den ganzen Versand. web-push folgt keinen Redirects,
   * es gibt also genau einen Hop. Der Agent lebt nur fuer diesen Versand und
   * wird danach zerstoert - bei Fristablauf samt haengendem Socket.
   */
  async function sendGuarded(subscription, body) {
    const agent = new https.Agent({
      keepAlive: false,
      lookup: createGuardedLookup(dnsLookup ? { lookup: dnsLookup } : {}),
    });
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Push send timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    try {
      return await Promise.race([
        webpush.sendNotification(subscription, body, { agent, timeout: timeoutMs }),
        deadline,
      ]);
    } finally {
      clearTimeout(timer);
      agent.destroy();
    }
  }

  /**
   * @param {import('../authorize/index.ts').Database} db
   * @param {number} userId
   * @param {Record<string, unknown>} payload
   * @param {{excludeFingerprint?: string}} [options]
   * @returns {Promise<number>}
   */
  async function sendPushToUser(db, userId, payload, { excludeFingerprint } = {}) {
    // DER EINE ENGPASS FUER WEB PUSH: Erinnerungen, die Zuweisung einer Aufgabe
    // und die Medikamenten-Meldung enden alle hier. Ein ehemaliges Konto
    // bekommt nichts mehr (#1381) - auch nicht ueber ein Abo, das nach dem
    // Deaktivieren noch dasteht. Synchron vor dem ersten `await`.
    if (!isActiveAccount(db, userId)) return 0;
    const { subject } = ensureVapid(db);
    const subscriptionScope = `user_id = ? AND
      (wall_paused_at IS NULL OR wall_paused_at < datetime('now', '-${WALL_PAUSE_MAX_AGE_HOURS} hours'))`;
    const ids = /** @type {{ id: number }[]} */ (
      db.prepare(`SELECT id FROM push_subscriptions WHERE ${subscriptionScope}`).all(userId)
    );
    const findSubscription = db.prepare(`SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE ${subscriptionScope} AND id = ?`);
    const sameSubscription = 'id = ? AND user_id = ? AND endpoint = ? AND p256dh = ? AND auth = ?';
    const remove = db.prepare(`DELETE FROM push_subscriptions WHERE ${sameSubscription}`);
    const markUsed = db.prepare(`UPDATE push_subscriptions SET last_used_at = ? WHERE ${sameSubscription}`);
    let sent = 0;
    for (const { id } of ids) {
      // Earlier sends can yield while this browser is unsubscribed or re-assigned.
      if (!isActiveAccount(db, userId)) break;
      const sub = /** @type {{ endpoint: string, p256dh: string, auth: string } | undefined} */ (
        findSubscription.get(userId, id)
      );
      if (!sub) continue;
      if (excludeFingerprint && createHash('sha256').update(sub.endpoint).digest('hex') === excludeFingerprint) continue;
      const identity = [id, userId, sub.endpoint, sub.p256dh, sub.auth];
      // Auch Bestandszeilen von vor der Pruefung beim Speichern: ein Endpoint
      // ins eigene Netz wird nie angefasst und wie ein erloschenes Abo (404/410)
      // entfernt - zustellbar wird er nie. Geloggt nur der Host - der volle
      // Endpoint traegt ein Geraete-Token.
      const target = checkPushEndpoint(sub.endpoint);
      if (!target.ok) {
        remove.run(...identity);
        log.warn(`Removed push subscription ${id} with a non-public endpoint (host=${pushHost(sub.endpoint)}, reason=${target.reason})`);
        continue;
      }
      const subscription = { endpoint: target.href, keys: { p256dh: sub.p256dh, auth: sub.auth } };
      try {
        await sendGuarded(subscription, JSON.stringify(payload));
        markUsed.run(new Date().toISOString(), ...identity);
        sent += 1;
      } catch (err) {
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          remove.run(...identity);
          log.info(`Removed gone push subscription ${id} (${pushHost(sub.endpoint)})`);
        } else {
          // Statuscode und Body des Push-Dienstes mitloggen - ohne sie ist ein
          // abgelehnter Push (z. B. Apple 403 BadJwtToken) nicht diagnostizierbar.
          // Bei einem abgewiesenen JWT ist fast immer das Subject die Ursache -
          // ohne den benutzten Wert im Log bleibt es beim ratlosen 403.
          const jwtRejected = err?.statusCode === 401 || err?.statusCode === 403;
          const parts = [
            `host=${pushHost(sub.endpoint)}`,
            err?.statusCode ? `status=${err.statusCode}` : null,
            err?.body ? `body=${String(err.body).slice(0, 300)}` : null,
            jwtRejected ? `sub=${subject}` : null,
          ].filter(Boolean);
          log.error(`Push send failed (${parts.join(' ')}):`, err?.message || err);
          if (jwtRejected) {
            log.error(
              'The push service rejected the VAPID token. Check that the subject above is a '
              + 'routable mailto: address or https: origin (set VAPID_SUBJECT or BASE_URL).',
            );
          }
        }
      }
    }
    return sent;
  }

  return { getPublicKey, sendPushToUser, ensureVapid };
}

export const pushService = createPushService();
