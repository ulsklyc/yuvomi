/**
 * Modul: Auth - Rate Limiting
 * Zweck: die Limiter der Auth-Routen als Fabrik. Jede Ladung von
 *        server/auth.js ruft `createAuthLimiters()` einmal und haelt eigene
 *        Zaehler; dieses Modul legt beim Laden keinen Limiter an.
 * Abhängigkeiten: express-rate-limit
 */

import rateLimit from 'express-rate-limit';

type Limiter = (req: any, res: any, next: (err?: unknown) => void) => unknown;

/** Die Limiter einer Ladung der Fassade, je Route-Familie einer. */
export type AuthLimiters = {
  login: Limiter;
  passkeyOptions: Limiter;
  passwordReset: Limiter;
  twoFactor: Limiter;
  devicePairing: Limiter;
  sessionRevoke: Limiter;
  gravatar: Limiter;
};

// --------------------------------------------------------
// Rate Limiting für Login
// --------------------------------------------------------
export function createAuthLimiters(): AuthLimiters {
  const loginLimiter = rateLimit({
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS as string) || 60_000,
    max: parseInt(process.env.RATE_LIMIT_MAX_ATTEMPTS as string) || 5,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Zu viele Login-Versuche. Bitte warte kurz.', code: 429 },
  });

  // Count every options response, including 200. Even a configured high login
  // allowance cannot let one client fill a five-minute challenge window.
  const passkeyOptionsLimiter = rateLimit({
    windowMs: 60_000,
    max: Math.min(parseInt(process.env.RATE_LIMIT_MAX_ATTEMPTS as string) || 5, 20),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many passkey requests. Please wait.', code: 429 },
  });

  // Eigener Limiter für Passwort-Reset: zählt ALLE Antworten (kein
  // skipSuccessfulRequests). /forgot-password antwortet aus Anti-Enumeration-
  // Gründen immer mit 200 — würden erfolgreiche Antworten übersprungen, könnte
  // ein bekannter Account unbegrenzt Reset-Mails/Token erzeugen.
  const passwordResetLimiter = rateLimit({
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS as string) || 60_000,
    max: parseInt(process.env.RATE_LIMIT_MAX_ATTEMPTS as string) || 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Zu viele Anfragen. Bitte warte kurz.', code: 429 },
  });

  // Eigener Limiter für den zweiten Faktor (#672). Zählt wie der Reset-Limiter
  // ALLE Antworten: ein TOTP-Code hat sechs Stellen, also eine Million
  // Möglichkeiten, von denen das Toleranzfenster jederzeit drei gültig hält.
  // Würden erfolgreiche Versuche übersprungen, könnte ein Angreifer mit einem
  // erbeuteten Passwort beliebig oft raten - der Login selbst war ja korrekt.
  const twoFactorLimiter = rateLimit({
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS as string) || 60_000,
    max: parseInt(process.env.RATE_LIMIT_MAX_ATTEMPTS as string) || 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Zu viele Versuche. Bitte warte kurz.', code: 429 },
  });

  // Eigener Limiter fuer das Einloesen eines Kopplungscodes, wie `pairingLimiter`
  // beim Display: Der Code ist kurz genug zum Abtippen, also kurz genug zum Raten,
  // und jeder Versuch zaehlt. Die Route ist oeffentlich, gezaehlt wird je Adresse.
  const devicePairingLimiter = rateLimit({
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS as string) || 60_000,
    max: parseInt(process.env.RATE_LIMIT_MAX_ATTEMPTS as string) || 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many pairing attempts. Please wait a moment.', code: 429 },
  });

  // Eigener Limiter fuer "Auf anderen Geraeten abmelden" (#1354). Zaehlt alle
  // Antworten wie der Reset-Limiter: jeder Aufruf liest die ganze Sitzungstabelle.
  // Gezaehlt wird JE MITGLIED, nicht je Adresse: hinter einem Proxy ohne
  // `trust proxy` kommt der ganze Haushalt von einer IP, und ein Mitglied saehe
  // sich sonst von den Klicks eines anderen gesperrt. Der Limiter sitzt hinter
  // `requireAuth`, `req.authUserId` steht also immer.
  const sessionRevokeLimiter = rateLimit({
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS as string) || 60_000,
    max: parseInt(process.env.RATE_LIMIT_MAX_ATTEMPTS as string) || 5,
    keyGenerator: (req: { authUserId?: number }) => `user:${req.authUserId}`,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Zu viele Anfragen. Bitte warte kurz.', code: 429 },
  });

  // Eigener Limiter fuer den Gravatar-Import. Jeder Aufruf ist ein Abruf bei
  // einem fremden Dienst mit dem Hash der eigenen Adresse; zehn in zehn Minuten
  // reichen fuer jeden ehrlichen Klick und halten einen Schleifenlauf vom
  // Spiegel fern. Je Mitglied gezaehlt, aus demselben Grund wie eine Zeile
  // darueber: hinter einem Proxy ohne `trust proxy` teilt der Haushalt eine IP.
  // Mit `reason`, damit die Oberflaeche den Fall benennen kann statt den Text
  // durchzureichen.
  const gravatarLimiter = rateLimit({
    windowMs: 10 * 60_000,
    max: 10,
    keyGenerator: (req: { authUserId?: number }) => `user:${req.authUserId}`,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many Gravatar requests. Please wait a few minutes.', code: 429, reason: 'gravatar_rate_limited' },
  });

  return {
    login: loginLimiter,
    passkeyOptions: passkeyOptionsLimiter,
    passwordReset: passwordResetLimiter,
    twoFactor: twoFactorLimiter,
    devicePairing: devicePairingLimiter,
    sessionRevoke: sessionRevokeLimiter,
    gravatar: gravatarLimiter,
  };
}

// Wie lange ein bestandenes Passwort auf den zweiten Faktor warten darf.
export const TWO_FACTOR_WINDOW_MS = 5 * 60 * 1000;
