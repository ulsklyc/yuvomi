/**
 * Modul: CSRF-Schutz (Double Submit Cookie Pattern)
 * Zweck: Schützt state-ändernde API-Endpunkte vor Cross-Site Request Forgery
 * Abhängigkeiten: node:crypto
 *
 * Funktionsweise:
 *   1. Beim ersten authentifizierten Request wird ein 32-Byte-Hex-Token in der Session gespeichert.
 *   2. Das Token wird als nicht-httpOnly-Cookie gesetzt (lesbar durch JavaScript).
 *   3. Das Frontend liest das Cookie und sendet es als X-CSRF-Token-Header.
 *   4. Der Server vergleicht Header und Session-Token per timingSafeEqual.
 *   5. GET/HEAD/OPTIONS sind ausgenommen (safe methods).
 */

import crypto from 'node:crypto';
import { SESSION_MAX_AGE_MS } from '../utils/session-lifetime.js';

const TOKEN_LENGTH = 32; // Bytes → 64 Hex-Zeichen

/**
 * Generiert einen kryptographisch sicheren CSRF-Token.
 * @returns {string} 64-stelliger Hex-String
 */
function generateToken() {
  return crypto.randomBytes(TOKEN_LENGTH).toString('hex');
}

/**
 * Ob der mitgeschickte Token zum Token der Sitzung passt: beide 64 Zeichen, der
 * mitgeschickte nur Hex, verglichen per timingSafeEqual (ein fehlender oder
 * kaputter Sitzungs-Token wirft dort und ergibt false). Ohne Express, damit ein zweiter Eingang (der
 * direkte MCP-Weg, Strang 4S S3b) dieselbe Prüfung ruft statt sie nachzubauen.
 * @param {string} headerToken  der Wert des X-CSRF-Token-Kopfs ('' wenn keiner kam)
 * @param {string} sessionToken der Token der Sitzung
 * @returns {boolean}
 */
function csrfTokenValid(headerToken, sessionToken) {
  const expectedLen = TOKEN_LENGTH * 2; // 64 Hex-Zeichen
  try {
    return (
      headerToken.length === expectedLen &&
      sessionToken.length === expectedLen &&
      // Nur valides Hex vergleichen (iOS kann Cookies korrumpieren)
      /^[0-9a-f]+$/i.test(headerToken) &&
      crypto.timingSafeEqual(
        Buffer.from(headerToken,  'hex'),
        Buffer.from(sessionToken, 'hex')
      )
    );
  } catch {
    // Buffer-Fehler bei korruptem Token: ungültig
    return false;
  }
}

/**
 * CSRF-Middleware für authentifizierte API-Routen.
 * Muss NACH requireAuth eingebunden werden.
 */
function csrfMiddleware(req, res, next) {
  if (req.authMethod === 'api_token') return next();

  // Token generieren falls noch nicht vorhanden (erste Request nach Login)
  if (!req.session.csrfToken) {
    req.session.csrfToken = generateToken();
  }

  // Cookie bei jedem Request erneuern (SameSite=Lax, nicht httpOnly → JS-lesbar)
  res.cookie('csrf-token', req.session.csrfToken, {
    httpOnly: false,
    sameSite: 'lax',
    secure: process.env.SESSION_SECURE === 'true',
    maxAge: SESSION_MAX_AGE_MS, // gleich wie die Sitzung (#1356)
  });

  // Token auch als Response-Header senden (zuverlaessiger als Cookie auf iOS-PWA,
  // und bei jedem Request aktuell - nicht nur bei /auth/me und /auth/login)
  res.setHeader('X-CSRF-Token', req.session.csrfToken);

  // Safe Methods benötigen keine Validierung
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }

  // CSRF-Token aus Header prüfen
  const tokenValid = csrfTokenValid(req.headers['x-csrf-token'] ?? '', req.session.csrfToken);

  if (!tokenValid) {
    return res.status(403).json({ error: 'Invalid CSRF token.', code: 403, reason: 'csrf_invalid' });
  }

  next();
}

export { csrfMiddleware, generateToken };
