/**
 * Modul: Auth - Rate Limiting
 * Zweck: die Limiter der Auth-Routen als Fabrik. Jede Ladung von
 *        server/auth.js ruft `createAuthLimiters()` einmal und haelt eigene
 *        Zaehler; dieses Modul legt beim Laden keinen Limiter an.
 *        Zwei Arten: je Adresse (die meisten) und je Konto (`AccountLimits`).
 * Abhängigkeiten: express-rate-limit, server/logger.js
 */

import rateLimit from 'express-rate-limit';
import { createLogger } from '../logger.js';
import { emailMatchKey } from '../utils/email-match.js';

const log = createLogger('Auth');

type Limiter = (req: any, res: any, next: (err?: unknown) => void) => unknown;

/**
 * The counters per account, next to the ones per address. A route puts the
 * middleware behind `validateRequest()`: it reads the name from the body, and
 * what the address limiter or the schema refuses must not count against the
 * account.
 */
export type AccountLimits = {
  /** `POST /login`, by the submitted name. */
  signInPassword: Limiter;
  /** The own password asked again while signed in, by account. */
  ownPassword: Limiter;
  /** Second factor, by account: TOTP and recovery codes alike, sign-in and settings. */
  code: Limiter;
  /** `POST /forgot-password`, by the submitted name or address: each one is a mail. */
  resetRequest: Limiter;
  clearSignInPassword: (username: string) => void;
  clearOwnPassword: (userId: number) => void;
  clearCode: (userId: number) => void;
};

/** Die Limiter einer Ladung der Fassade, je Route-Familie einer. */
export type AuthLimiters = {
  login: Limiter;
  passkeyOptions: Limiter;
  passwordReset: Limiter;
  twoFactor: Limiter;
  devicePairing: Limiter;
  sessionRevoke: Limiter;
  gravatar: Limiter;
  account: AccountLimits;
};

const LOGIN_REFUSED = { error: 'Zu viele Login-Versuche. Bitte warte kurz.', code: 429 };
const RESET_REFUSED = { error: 'Zu viele Anfragen. Bitte warte kurz.', code: 429 };
const CODE_REFUSED = { error: 'Zu viele Versuche. Bitte warte kurz.', code: 429 };

const ACCOUNT_WINDOW_MS = 15 * 60_000;

/**
 * Attempts per account, whatever address they come from. The address is what a
 * client controls most easily (many addresses, or a proxy header the server is
 * told to trust); the account under attack stays the same.
 *
 * The numbers: far above what a person mistypes and above one address limit, so
 * nobody meets this one first, and far below what guessing needs. A counter per
 * account lets a stranger use it up for someone else, so it is short, ends by
 * itself (a blocked request does not prolong the window) and is cleared by a
 * right password, by a right code for codes, and by a newly set password.
 * Passkey, SSO and existing sessions never pass it. In memory: a restart
 * forgets it, as it does the counters per address.
 *
 * No `standardHeaders`: the RateLimit headers of the answer stay those of the
 * address. The state of an account is nobody else's business.
 */
function createAccountLimits(): AccountLimits {
  const perAddress = parseInt(process.env.RATE_LIMIT_MAX_ATTEMPTS as string) || 5;
  const accountLimiter = ({ max, message, what, key, skip }: {
    max: number, message: object, what: string, key: (req: any) => string, skip: (req: any) => boolean,
  }) => rateLimit({
    windowMs: ACCOUNT_WINDOW_MS,
    max,
    keyGenerator: key,
    skip,
    standardHeaders: false,
    legacyHeaders: false,
    requestPropertyName: 'accountRateLimit',
    handler: (req: any, res: any) => {
      // Once per window, on the first refused request.
      if (req.accountRateLimit.used === max + 1) log.warn('Sign-in account limit reached', { ip: req.ip, account: key(req), reason: what });
      res.status(429).json(message);
    },
  });
  const byUser = (id: unknown) => `user:${id}`;
  // Before the second step of a sign-in only the waiting session names the account.
  const codeAccount = (req: any) => req.authUserId ?? req.session?.pendingTwoFactor?.userId;

  const password = { max: Math.max(25, perAddress * 5), message: LOGIN_REFUSED };
  const signInPassword = accountLimiter({
    ...password, what: 'password',
    // The name exactly as the lookup in the route reads it, known or not.
    key: (req) => req.body.username,
    skip: (req) => !req.body?.username || !req.body?.password,
  });
  const ownPassword = accountLimiter({
    ...password, what: 'own_password',
    key: (req) => byUser(req.authUserId),
    // `current_password` is the field of the password change and always counts.
    // The passkey reauthentication reads `password`, unless a passkey is the proof.
    skip: (req) => !req.body?.current_password && (req.body?.method === 'passkey' || !req.body?.password),
  });
  const code = accountLimiter({
    max: Math.max(10, perAddress * 2), message: CODE_REFUSED, what: 'second_factor',
    key: (req) => byUser(codeAccount(req)),
    skip: (req) => !req.body?.code || codeAccount(req) === undefined,
  });

  const resetRequest = accountLimiter({
    max: Math.max(10, perAddress * 2), message: RESET_REFUSED, what: 'reset_request',
    // Known or not, as for the sign-in: the answer must not tell the two apart.
    key: (req) => emailMatchKey(req.body.identifier),
    skip: (req) => !req.body?.identifier,
  });

  return {
    resetRequest,
    signInPassword,
    ownPassword,
    code,
    clearSignInPassword: (username) => { void signInPassword.resetKey(username); },
    clearOwnPassword: (userId) => { void ownPassword.resetKey(byUser(userId)); },
    clearCode: (userId) => { void code.resetKey(byUser(userId)); },
  };
}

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
    message: LOGIN_REFUSED,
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
    message: RESET_REFUSED,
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
    message: CODE_REFUSED,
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
    account: createAccountLimits(),
  };
}

// Wie lange ein bestandenes Passwort auf den zweiten Faktor warten darf.
export const TWO_FACTOR_WINDOW_MS = 5 * 60 * 1000;
