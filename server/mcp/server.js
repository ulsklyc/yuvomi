/**
 * Modul: MCP-Server (HTTP-Transport)
 * Zweck: Streamable-HTTP-Endpoint (stateless) für MCP-Clients. Authentifizierung
 *        erfolgt über die bestehenden Bearer-API-Tokens (siehe server/auth.js);
 *        der Router wird in index.js hinter `requireAuth` gemountet, daher greift
 *        der CSRF-Bypass für `api_token` automatisch.
 *
 *        Hier bekommt die Tool-Schicht ihren Akteur. Das ist keine Formsache:
 *        die Kern-Tools laufen in-process gegen SQLite und sehen die
 *        /api/v1-Middleware NIE. Was diese Middleware an Rechten prüft, muss
 *        deshalb im Akteur mitreisen - Token-Scopes, Modulrechte des Nutzers
 *        (#467/#823), der Split-Guest-Status (#823) und das Wandtablett (#1208).
 *        Gebaut wird er seit Phase 2 (B1) an EINER Stelle,
 *        `actorFromRequest()` in server/authorize/: `kind` ist dort `guest` oder
 *        `display`, und ein Lesefehler zählt als die engere Art.
 *        Vor jeder Methode stehen zwei Transportregeln aus MCP 2025-11-25 (#4165):
 *        `Origin` (403) und `MCP-Protocol-Version` (400). Beide fassen Clients
 *        ohne diese Köpfe nicht an.
 *        A connected AI app (#4197, server/oauth/mcp-access.ts) differs in two
 *        things here: a tool whose scope it was not given is an HTTP 403 with
 *        `insufficient_scope`, as the authorization part of MCP 2025-11-25 asks,
 *        and its internal calls carry a one-time pass, never a header of the app.
 * Abhängigkeiten: express, server/db.js, server/logger.js, server/mcp/protocol.js,
 *        server/mcp/tools.js, server/authorize/, server/oauth/
 */

import express from 'express';
import * as db from '../db.js';
import { createLogger } from '../logger.js';
import { handleMcpRequest, PARSE_ERROR, SUPPORTED_PROTOCOL_VERSIONS } from './protocol.js';
import { actorFromRequest } from '../authorize/index.ts';
import { bearerChallenge } from '../oauth/access.ts';
import { dropInternalPass, INTERNAL_PASS_HEADER, issueInternalPass, TooManyPassesError } from '../oauth/internal-pass.ts';
import { missingToolScope, ToolError } from './tools.js';
import { hadNoBody } from '../middleware/empty-body.js';

const log = createLogger('MCP');
const router = express.Router();

/** Fehler des Transports: der von JSON-RPC freigegebene Serverbereich, wie im Referenz-SDK. */
const TRANSPORT_ERROR = -32000;
/** So viel eines abgelehnten Versionskopfs steht höchstens in der Antwort. */
const VERSION_ECHO_LENGTH = 64;
/** Ein einzelner Web-Origin: Schema und Host, sonst nichts (kein Pfad, keine Anmeldung, keine Liste). */
const WEB_ORIGIN = /^https?:\/\/[^\s/?#@,\\]+$/i;

/** @param {string} value @returns {URL | null} */
function parseUrl(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * Darf eine Seite dieses Origins den Endpunkt ansprechen? Ja, wenn er der von
 * `BASE_URL` ist oder sein Host der, den die Anfrage nennt - so bleibt die
 * LAN-Adresse neben der öffentlichen benutzbar. Beim Host zählt das Schema
 * nicht: hinter einem TLS-Proxy sieht die App http. Es liefert nur den
 * Standardport, damit `https://h` zu `Host: h:443` passt.
 * `X-Forwarded-Host` wird bewusst nicht gelesen.
 *
 * GRENZE: der Hostvergleich schützt nicht vor DNS-Rebinding, denn dabei nennen
 * Origin und Host denselben fremden Namen (auch mit gesetzter `BASE_URL`). Dort
 * hält die Anmeldung davor: weder Token noch Sitzungscookie gehören dem Namen.
 * @param {string} origin
 * @param {string | undefined} host
 */
function isAllowedOrigin(origin, host) {
  const source = WEB_ORIGIN.test(origin) ? parseUrl(origin) : null;
  if (!source) return false;
  if (source.origin === parseUrl(process.env.BASE_URL ?? '')?.origin) return true;
  const own = `${source.protocol}//${host ?? ''}`;
  return WEB_ORIGIN.test(own) && parseUrl(own)?.host === source.host;
}

router.use((
  /** @type {import('node:http').IncomingMessage} */ req,
  /** @type {any} */ res,
  /** @type {() => void} */ next,
) => {
  const { origin, host } = req.headers;
  if (origin === undefined || isAllowedOrigin(origin, host)) return next();
  return res.status(403).json({
    jsonrpc: '2.0', id: null,
    error: { code: TRANSPORT_ERROR, message: 'Forbidden: this Origin is not allowed.' },
  });
});

// Ein fehlender Kopf bleibt erlaubt (ältere Clients). `initialize` handelt die
// Version im Rumpf aus, dort zählt der Kopf nicht. Ein wiederholter Kopf kommt
// mit Komma verbunden an und ist damit keine unterstützte Version.
router.use((
  /** @type {import('node:http').IncomingMessage & { body?: any }} */ req,
  /** @type {any} */ res,
  /** @type {() => void} */ next,
) => {
  const header = req.headers['mcp-protocol-version'];
  if (header === undefined || req.body?.method === 'initialize') return next();
  const version = String(header);
  if (SUPPORTED_PROTOCOL_VERSIONS.includes(version)) return next();
  const id = req.body?.id;
  const echo = version.length > VERSION_ECHO_LENGTH ? `${version.slice(0, VERSION_ECHO_LENGTH)}...` : version;
  return res.status(400).json({
    jsonrpc: '2.0',
    id: typeof id === 'string' || typeof id === 'number' ? id : null,
    error: {
      code: TRANSPORT_ERROR,
      message: `Bad Request: Unsupported protocol version: ${echo} (supported versions: ${SUPPORTED_PROTOCOL_VERSIONS.join(', ')})`,
    },
  });
});

/**
 * The scope a tool call of a connected AI app lacks, or null: also for every
 * message that is no such call, the protocol answers those.
 * @param {any} actor @param {any} body
 */
function scopeMissingFor(actor, body) {
  if (body.jsonrpc !== '2.0' || body.method !== 'tools/call' || body.id === undefined) return null;
  return missingToolScope(actor, body.params?.name);
}

/**
 * The sign-in of an internal call for this connection.
 * @param {{ tokenHash: string, connectionId: number }} connection
 * @returns {import('./tools.js').InternalPass}
 */
function passFor(connection) {
  return (method, target) => {
    let secret = '';
    try {
      secret = issueInternalPass(connection, method, target);
    } catch (error) {
      if (!(error instanceof TooManyPassesError)) throw error;
      throw new ToolError('Too many calls of this app are running at the same time. Wait for their answers, then try again.');
    }
    return { headers: { [INTERNAL_PASS_HEADER]: secret }, done: () => dropInternalPass(secret) };
  };
}

// POST: einzelne JSON-RPC-Nachricht → einzelne JSON-Antwort (oder 202 bei Notification).
router.post('/', async (/** @type {any} */ req, /** @type {any} */ res) => {
  // hadNoBody: server/index.js setzt ohne Rumpf `{}` (#2209); das bleibt hier
  // ein Parse-Error und wird keine Anfrage ohne Methode.
  if (hadNoBody(req) || req.body === undefined || req.body === null || typeof req.body !== 'object') {
    return res.status(400).json({
      jsonrpc: '2.0', id: null,
      error: { code: PARSE_ERROR, message: 'Parse error: expected a JSON-RPC 2.0 body.' },
    });
  }
  // Wandtablett (#1208) und Ausgaben-Gast (#823) stecken in `actor.kind`:
  // `/mcp` liegt bewusst ausserhalb der /api/v1-Gates, ohne sie erreichte
  // ein Tablett hier Werkzeuge, die ihm die REST-Seite verweigert.
  const actor = actorFromRequest(req);
  const connection = req.authConnection ?? null;
  const missing = connection && scopeMissingFor(actor, req.body);
  if (missing) {
    // What is granted already is named too, so that asking again loses nothing.
    const scope = [...new Set([...(actor.scopes ?? []), missing])].join(' ');
    res.setHeader('WWW-Authenticate', bearerChallenge({ error: 'insufficient_scope', scope }));
    return res.status(403).json({
      jsonrpc: '2.0', id: req.body.id,
      error: { code: TRANSPORT_ERROR, message: `Forbidden: this tool needs the scope ${missing}.` },
    });
  }
  const response = await handleMcpRequest(
    db.get(),
    actor,
    req.body,
    (err) => {
      log.error('MCP tool error:', err);
    },
    connection ? { internalPass: passFor(connection) } : { requestHeaders: req.headers },
  );
  if (response === null) return res.status(202).end();
  return res.json(response);
});

// Der stateless Endpoint bietet keinen server-initiierten SSE-Stream an (GET)
// und kennt keine Sitzung, die ein Client beenden könnte (DELETE).
/** @param {unknown} _req @param {any} res */
function methodNotAllowed(_req, res) {
  res.status(405).set('Allow', 'POST').json({
    jsonrpc: '2.0', id: null,
    error: { code: TRANSPORT_ERROR, message: 'Method Not Allowed: use POST for MCP requests.' },
  });
}
router.get('/', methodNotAllowed);
router.delete('/', methodNotAllowed);

/**
 * Die Fehlerantwort dieses Endpunkts: JSON-RPC 2.0 statt der REST-Form des
 * zentralen Fehlerhandlers, denn ein MCP-Client liest nur `error.code` und
 * `error.message` des Protokolls. Ein unerwarteter Fehler ist `-32603`
 * (Internal error), der Text samt Stack geht nur ins Log. Was die Werkzeuge
 * selbst melden, beantwortet handleMcpRequest im Protokoll; hier kommt nur an,
 * was davor oder daneben bricht.
 */
router.use(/** @type {(err: unknown, req: unknown, res: any, next: (err?: unknown) => void) => unknown} */ ((err, _req, res, next) => {
  log.error('MCP request error:', err);
  if (res.headersSent) return next(err);
  return res.status(500).json({
    jsonrpc: '2.0', id: null,
    error: { code: -32603, message: 'Internal error.' },
  });
}));

export default router;
