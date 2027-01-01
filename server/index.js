/**
 * Modul: Server Entry Point
 * Zweck: Express-App initialisieren, Middleware einbinden, Routen registrieren
 * Abhängigkeiten: express, helmet, server/db.js, server/auth.js, server/routes/*
 */

import './utils/load-file-secrets.js';
// Vor Sperre und Datenbank: ohne gebaute App (dist/) startet nichts
// (utils/frontend-dir.js). Der Handschlag oben bleibt der erste Import.
import { FRONTEND } from './utils/require-frontend.js';
import './utils/claim-instance-lock.js';
import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import path from 'path';
import { readFileSync } from 'node:fs';
import { createLogger } from './logger.js';
import { readBindAddress } from './utils/bind-address.js';
import * as db from './db.js';
import { router as authRouter, sessionMiddleware, requireAuth, requireAdmin, isPasswordLoginEnabled } from './auth.js';
import { csrfMiddleware } from './middleware/csrf.js';
import idempotencyMiddleware from './middleware/idempotency.js';
import { defaultEmptyBody } from './middleware/empty-body.js';
import { createRestoreWriteGate, trackAdmittedWrite } from './middleware/restore-gate.js';
import { waitUntilIdle } from './utils/restore-state.js';
import { runDbJob } from './utils/db-job.ts';
import { readinessHandler } from './services/readiness.js';
import { createErrorHandler } from './middleware/error-handler.js';
import { buildOpenApiSpec } from './openapi.js';
import { validateRequest } from './api/validate-request.ts';
import * as googleCalendar from './services/google-calendar.js';
import * as appleCalendar from './services/apple-calendar.js';
import * as icsSubscription from './services/ics-subscription.js';
import * as caldavReminders from './services/caldav-reminders-sync.js';
import * as caldavSync from './services/caldav-sync.js';
import { announceReauthNeeded } from './services/calendar-reauth-notice.js';
import * as outlookCalendar from './services/outlook-calendar.js';
import * as carddavSync from './services/cardav-sync.js';
import * as holidays from './services/holidays.js';
import { startScheduler as startBackupScheduler, stopScheduler as stopBackupScheduler } from './services/backup-scheduler.js';
import { startScheduler as startSplitExpenseScheduler } from './services/split-expenses-scheduler.js';
import { startRewardMoneyScheduler } from './services/reward-money-scheduler.js';
import { startSubscriptionRenewalScheduler } from './services/subscription-renewal-scheduler.js';
import { startScheduler as startPushScheduler } from './services/push-scheduler.js';
import { startScheduler as startMedicationScheduler } from './services/medication-scheduler.js';
import { startScheduler as startRecipeProviderScheduler } from './services/recipe-provider-sync.js';
import { startWasteSourceScheduler } from './services/waste-source-scheduler.js';
import { startOAuthCleanup } from './oauth/cleanup.ts';
import { oauthHandler } from './oauth/http.ts';
import { hasGoodInternalPass } from './oauth/internal-pass.ts';
import { createMcpAccess } from './oauth/mcp-access.ts';
import { emailService } from './services/email.js';
import { passwordLoginWarning, OIDC_PASSWORD_SENTINEL } from './services/oidc.js';
import { ssoProviderNotice } from './auth/sso-provider.ts';
import dashboardRouter from './routes/dashboard.js';
import tasksRouter from './routes/tasks/index.ts';
import { routineGate } from './services/routines.ts';
import shoppingRouter from './routes/shopping/index.ts';
import mealsRouter from './routes/meals.js';
import mealsFeedRouter from './routes/meals-feed.js';
import recipesRouter from './routes/recipes.js';
import pantryRouter from './routes/pantry.js';
import inventoryRouter from './routes/inventory/index.js';
import kitchenRouter from './routes/kitchen.js';
import calendarRouter from './routes/calendar.js';
import notesRouter from './routes/notes.js';
import quickLinksRouter from './routes/quick-links.js';
import contactsRouter from './routes/contacts.js';
import cardavRouter from './routes/cardav.js';
import birthdaysRouter from './routes/birthdays.js';
import budgetRouter from './routes/budget.js';
import subscriptionsRouter from './routes/subscriptions.js';
import { bookDueSubscriptions } from './routes/subscriptions.js';
import subscriptionHistoryRouter from './routes/subscription-history.ts';
import documentsRouter from './routes/documents/index.ts';
import googleDriveStorageRouter from './routes/document-storage-google-drive.js';
import { checkLocalStorageMount } from './services/document-storage.js';
import dmsRouter from './routes/dms.js';
import recipeProvidersRouter from './routes/recipe-providers.js';
import splitExpensesRouter from './routes/split-expenses/index.ts';
import weatherRouter from './routes/weather.js';
import preferencesRouter from './routes/preferences.js';
import screensaverRouter from './routes/screensaver.js';
import remindersRouter from './routes/reminders.js';
import searchRouter from './routes/search.js';
import familyRouter from './routes/family.js';
import availabilityRouter from './routes/availability.js';
import personAvatarsRouter from './routes/people.js';
import { isPersonAvatarRead, inlineAvatarUrls } from './services/person-avatar.js';
// ZWEI IMPORTZEILEN FUER EINE DATEI, ABSICHTLICH. `test:openapi-coverage`
// findet die Routen eines Routers, indem es hier Namen auf Dateien abbildet -
// und seine Muster kennen den reinen Default-Import und den reinen
// Named-Import, nicht die Mischform `a, { b }`. Als eine Zeile geschrieben fand
// der Guard fuer /displays keine einzige Route und meldete die Spec als
// Beschreibung von etwas, das es nicht gibt. Zwei Zeilen kosten nichts und
// halten den Guard sehend.
import displaysRouter from './routes/displays.js';
import { pairingRouter } from './routes/displays.js';
import { peopleRouter } from './routes/displays.js';
import { displayMayAct } from './display-scopes.js';
import { liveReceipt } from './middleware/live-receipt.ts';
import { splitGuestMayReach } from './split-guest-scope.js';
import { actorFromRequest } from './authorize/index.ts';
import { DISPLAY_PASSWORD_SENTINEL } from './services/display-accounts.js';
import backupRouter from './routes/backup.js';
import housekeepingRouter from './routes/housekeeping/index.ts';
import wasteRouter from './routes/waste/index.js';
import modulesRouter from './routes/modules.js';
import { listModules } from './services/modules.js';
import { recoverInterruptedInstalls } from './services/module-install.js';
import pushRouter from './routes/push.js';
import emailRouter from './routes/email.js';
import notificationsRouter from './routes/notifications.js';
import healthRouter from './routes/health.js';
import rewardsRouter from './routes/rewards.js';
import permissionsRouter from './routes/permissions.js';
import oauthRouter from './routes/oauth.ts';
import changelogRouter from './routes/changelog.js';
import systemRouter from './routes/system.js';
import mcpRouter from './mcp/server.js';
import icsFeedsRouter from './routes/ics-feeds.js';
import scheduleRouter from './routes/schedule.js';
import scheduleFeedRouter from './routes/schedule-feed.js';
import schedulePreferencesRouter from './routes/schedule-preferences.js';
import scheduleExtrasRouter from './routes/schedule-extras.js';
import { sessionModuleAccessRequirement, tokenAccessRequirement, tokenAllows } from './scopes.js';
import { moduleAccessVerdict } from './authorize/index.ts';
import { sendModuleGateRefusal } from './middleware/gate-now.js';
import { BODY_LIMIT, MAX_UPLOAD_BYTES, MAX_UPLOAD_MB } from './utils/upload-limit.js';
import { createServiceWorkerResponseLoader } from './utils/service-worker.js';
import { createStaticAssets } from './utils/static-assets.js';
import { manifestColorsFor } from './utils/manifest-theme-colors.js';

// Der Hint-Name, wie ihn `Accept-CH` ankuendigt (#3571, #3573) - server/utils/manifest-theme-colors.js
// liest denselben Hint unter seinem Header-Namen in Kleinschreibung (`req.headers` von Express).
const PREFERS_COLOR_SCHEME_CLIENT_HINT = 'Sec-CH-Prefers-Color-Scheme';

const log     = createLogger('Server');
const logSync = createLogger('Sync');
const logYuvomi = createLogger('Yuvomi');

const { version: APP_VERSION } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf-8')
);
// Der gebaute Worker (dist/sw.js) traegt Version und Revision schon; der
// Loader ersetzt nur noch, wo das Token steht (utils/service-worker.js).
const SERVICE_WORKER_OPTIONS = {
  appVersion: APP_VERSION,
  buildRevision: process.env.APP_BUILD_REVISION,
};
const getServiceWorkerResponse = FRONTEND.serviceWorker
  ? createServiceWorkerResponseLoader(FRONTEND.serviceWorker, SERVICE_WORKER_OPTIONS)
  : null;

// Das prüft die Build-Revision schon beim Start und liefert nach einem neuen
// Build dennoch die neue Datei ohne manuellen Neustart.
getServiceWorkerResponse?.();
const DEFAULT_APP_NAME = 'Yuvomi';

// Der Vertrag fuer native Clients, als eine Zahl, die jeder vor der Anmeldung
// lesen darf. Sie steigt nur, wenn ein Client ohne die Aenderung nicht mehr
// arbeiten kann - nicht mit jedem Release. Ein Client vergleicht sie, statt die
// genaue Version zu kennen: die bleibt hinter der Anmeldung, und ein zu alter
// Server faellt auf, bevor jemand ein Passwort eintippt.
// 0 heisst: noch kein Vertrag. 1 umfasst die angemeldeten Geraete samt
// Kopplung (`/auth/devices`), `GET /reminders/upcoming` mit `fires_at` und die
// 39 Operationen, die test:openapi-client-contract festhaelt.
const CLIENT_API_VERSION = 1;

const app  = express();
const PORT = process.env.PORT || 3000;
// Leer = alle Interfaces, wie vor der Variable. Ein Container braucht genau das,
// sonst erreicht ihn das veroeffentlichte Port-Mapping nicht.
const BIND_ADDRESS = readBindAddress(process.env.BIND_ADDRESS);

// --------------------------------------------------------
// Security-Middleware
// --------------------------------------------------------
const isSecure = process.env.SESSION_SECURE === 'true';
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameSrc: ["'self'"],
      // upgrade-insecure-requests nur mit HTTPS aktivieren
      upgradeInsecureRequests: isSecure ? [] : null,
    },
  },
  // HSTS nur mit HTTPS aktivieren
  hsts: isSecure ? {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true,
  } : false,
}));

// Trust Proxy: Default 1 = trust one proxy hop (correct for Caddy/nginx/Traefik in Docker).
// Env vars are always strings, so numeric values like "1" must be parsed as integers —
// Express treats a numeric hop count differently from an IP/subnet string.
// TRUST_PROXY=1            → trust 1 hop (default; reads X-Forwarded-For correctly)
// TRUST_PROXY=172.16.0.0/12 → trust only requests from that subnet
// TRUST_PROXY=loopback     → trust loopback only (direct, no proxy)
const _rawTrustProxy = process.env.TRUST_PROXY;
const _trustProxy = _rawTrustProxy === undefined
  ? 1
  : /^\d+$/.test(_rawTrustProxy) ? parseInt(_rawTrustProxy, 10) : _rawTrustProxy;
app.set('trust proxy', _trustProxy);

// --------------------------------------------------------
// Kompression (gzip/deflate)
// --------------------------------------------------------
app.use(compression());

// --------------------------------------------------------
// Request-Parsing
// --------------------------------------------------------
// Schreibsperre waehrend eines Restores (#1431). Vor den Body-Parsern: ein
// zweiter Restore wird abgewiesen, bevor sein Upload gelesen wird. Vor den
// Sessions: auch deren Schreiben (Login, Logout) gehoert dazu. Vor /mcp und
// allen Routern, damit kein Schreibzugriff durchrutscht.
app.use(createRestoreWriteGate(db.isRestoreRunning, db.isDatabaseOpen));
app.use(express.json({ limit: BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: BODY_LIMIT }));
// Ohne Rumpf `{}` statt undefined (#2209): Express 5 setzt nichts, und jede
// Route, die `req.body` destrukturiert, antwortete dann 500 statt 400. Wer
// "kein Rumpf" erkennen muss (MCP, Idempotenz), fragt hadNoBody().
app.use(defaultEmptyBody);

// JSON-Parse-Fehler abfangen (gibt sonst HTML zurück). Benannt, weil
// test/test-restore-gate-routes.js globale Middleware am Namen erkennt (#1531).
app.use(function bodyParseErrorHandler(err, req, res, next) {
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON in request body.', code: 400 });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: `Request body too large (max. ${MAX_UPLOAD_MB} MB per file).`, code: 413 });
  }
  next(err);
});

// --------------------------------------------------------
// Readiness (Phase 1b, E11): can this instance serve right now?
// --------------------------------------------------------
// Next to /health, not instead of it: /health stays 200 during a restore so
// Docker does not restart the container in the middle of one, /readyz says 503
// then. Unauthenticated, so the answer is the status and one of four reasons -
// no version, no path, no timestamp. /readyz is no client route: a browser gets
// the JSON as well.
// Before the sessions: the session store reads the database for a signed
// cookie and throws without a connection, which would turn the very answer
// this path exists for (database_closed) into a 500 for anyone with a cookie.
app.get('/readyz', readinessHandler);

// --------------------------------------------------------
// Sessions
// --------------------------------------------------------
app.use(sessionMiddleware);

// --------------------------------------------------------
// API-Antworten: kein Browser-Caching (Sicherheit + Aktualität)
// --------------------------------------------------------
app.use('/api/', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// --------------------------------------------------------
// Globaler API-Rate-Limiter (Schritt 29)
// Verhindert Brute-Force und DoS auf allen API-Endpunkten.
// Login hat einen eigenen, strengeren Limiter (auth.js).
// Früh definiert, damit auch die nicht unter /api/ liegenden Admin-Routen
// (/docs, /openapi.json) ihn als Route-Middleware nutzen können.
// --------------------------------------------------------
// BILDER ZAEHLEN NICHT INS ALLGEMEINE BUDGET (#2048). Eine Rezeptliste mit 500
// gespiegelten Rezepten war ein Bildabruf je Zeile; schon das Durchscrollen
// verbrauchte die 300 Anfragen, und danach antwortete JEDE Route 429 - die App
// stand, obwohl nur Vorschaubilder geladen wurden. Die Bildrouten (seit #2128
// auch das Kontaktfoto, ein Abruf je Listenzeile) lesen nur, schreiben nichts
// und liegen hinter derselben Anmeldung wie der Rest;
// sie bekommen deshalb einen eigenen, groesseren Topf (`imageLimiter`). Ein
// 429 dort kostet ein Vorschaubild (der Platzhalter springt ein), nie die
// Navigation. Die Anmelde-Limiter in server/auth.js bleiben, wie sie sind.
const IMAGE_READ_PATH = /^\/v1\/(?:recipes\/\d+\/(?:image|provider-thumbnail)|people\/\d+\/avatar|contacts\/\d+\/photo|documents\/\d+\/thumbnail)\/?$/i;
function isImageRead(req) {
  return (req.method === 'GET' || req.method === 'HEAD') && IMAGE_READ_PATH.test(req.path);
}

const apiLimiter = rateLimit({
  windowMs: 60_000,         // 1 Minute
  max: 300,                 // 300 Requests/Minute pro IP (großzügig für Familien-App)
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment.', code: 429 },
  // Health-Check ausgenommen; Bildabrufe zaehlt der imageLimiter. The internal
  // call of a connected AI app was counted at /mcp for its connection (#4197);
  // the header alone is not enough, a guess counts.
  skip: (req) => req.path === '/health' || isImageRead(req) || hasGoodInternalPass(req),
});

// 1200 je Minute und Adresse: ein kalter Durchlauf durch eine Liste mit 500
// Bildern bleibt darunter, auch wenn ein zweites Geraet hinter demselben
// Router dasselbe tut. Nach oben begrenzt bleibt es trotzdem, weil jeder
// ungecachte Abruf von provider-thumbnail einen Abruf beim Provider ausloest
// (routes/recipes.js) - ohne Deckel liesse sich Mealie ueber Yuvomi fluten.
const imageLimiter = rateLimit({
  windowMs: 60_000,
  max: 1200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment.', code: 429 },
  skip: (req) => !isImageRead(req),
});

if (process.env.NODE_ENV === 'production' && process.env.ENABLE_API_DOCS !== 'true') {
  app.get(['/docs', '/docs/'], (_req, res) => {
    res.status(404).json({ error: 'Not found.', code: 404 });
  });
} else {
  app.get(['/docs', '/docs/'], apiLimiter, requireAuth, requireAdmin, (_req, res) => {
    res.type('text/plain').send('OpenAPI JSON is available to admins at /api/v1/openapi.json');
  });
}

// --------------------------------------------------------
// Statische Dateien (Frontend) - differenzierte Caching-Strategie
//
// HTML + JS + CSS: no-cache (Browser revalidiert via ETag/304, kein stale Content
//   nach Deployment). Bei unverändertem File → 304 Not Modified ohne Übertragung.
// Blaetter, Skripte und Sprachdateien unter `?v=<Hash ihres Inhalts>`: ein Jahr
//   immutable, jede andere Version wie ohne (utils/static-assets.js, Punkt 5).
// Bilder + Icons + Fonts: 30 Tage immutable (ändern sich praktisch nie).
// manifest.json: no-cache (PWA-Updates sollen sofort greifen).
// /sw.js wird direkt darunter als no-store-Antwort gerendert.
// --------------------------------------------------------
app.get('/sw.js', (_req, res) => {
  // Unter `npm run dev` gibt es keinen Worker (sw-register.js registriert ihn
  // dort nicht); die Quelle ohne Precache-Liste soll auch Vite nicht ausliefern.
  if (!getServiceWorkerResponse) return res.status(404).type('text/plain').send('No service worker under npm run dev.');
  const response = getServiceWorkerResponse();
  res.type(response.contentType);
  res.setHeader('Cache-Control', response.cacheControl);
  res.setHeader('CDN-Cache-Control', response.cdnCacheControl);
  res.setHeader('Cloudflare-CDN-Cache-Control', response.cloudflareCdnCacheControl);
  res.send(response.body);
});

// Die gebaute App (Phase 1a, Abschnitt D). public/ bleibt Quelle - und Code,
// den der Server selbst importiert (public/shared/, public/locales/).
// Unter `npm run dev` gibt es kein dist/ (oder ein altes): Vite liefert dann
// das Frontend, und hier fragt jeder Abruf eine Datei, die es nicht gibt, ab -
// beide Wege unten reichen ihn weiter, die Shell-Route antwortet mit dem Hinweis.
const STATIC_DIR = FRONTEND.dir ?? path.join(import.meta.dirname, '..', 'dist', '.vite-dev-unused');
const HASHED_DIR = path.join(STATIC_DIR, 'assets') + path.sep;

/**
 * Header jeder Datei aus dist/ - EINE Funktion fuer beide Wege, auf denen sie
 * das Haus verlaesst: express.static und die Brotli-Fassung aus dem Speicher
 * (utils/static-assets.js). Sonst traegt dieselbe Adresse je nach Weg ein
 * anderes Cache-Control.
 */
function setStaticHeaders(res, filePath, stat) {
  const ext = path.extname(filePath).toLowerCase();
  const isPwaIcon = /\/icons\/(icon-|apple-touch-icon|favicon)/.test(filePath);
  // ETag aus dem Inhalt statt aus Groesse und Aenderungszeit (Begruendung in
  // utils/static-assets.js): der Service Worker revalidiert beim Precache und
  // verlaesst sich darauf, dass ein gleicher ETag gleichen Inhalt heisst.
  // Scheitert das Lesen, setzt express.static seinen eigenen wie bisher.
  let etag = null;
  try {
    etag = staticAssets.etagFor(filePath, stat);
    res.setHeader('ETag', etag);
  } catch { /* siehe oben */ }
  const versioned = etag !== null
    && ['.js', '.mjs', '.css', '.json'].includes(ext)
    && path.basename(filePath) !== 'sw.js'
    && staticAssets.isCurrentVersion(res.req.query.v, etag);
  if (filePath.startsWith(HASHED_DIR)) {
    // Gehashte Chunks (und ihre Sourcemaps): der Name wechselt mit dem Inhalt,
    // ein Jahr unveraenderlich. Fassaden (/api.js, /i18n.js, /utils/html.js),
    // HTML, sw.js und die kopierten Dateien bleiben unten bei no-cache.
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (isPwaIcon) {
    // PWA-Icons müssen bei Deployments sofort aktualisiert werden
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  } else if (['.png', '.jpg', '.jpeg', '.ico', '.svg', '.webp', '.woff2', '.woff'].includes(ext)) {
    res.setHeader('Cache-Control', 'public, max-age=2592000, immutable'); // 30 Tage
  } else if (versioned) {
    // `private`: ein CDN, das die Abfrage nicht in seinen Schluessel nimmt,
    // gaebe sonst diesen Inhalt auch unter der naechsten Version aus.
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  } else {
    // HTML, JS, CSS, JSON und manifest immer revalidieren.
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  }
  // manifest.json: korrekter MIME-Type für PWA-Erkennung durch Chrome/Android
  if (filePath.endsWith('manifest.json')) {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  }
  // Accept-CH auf jeder HTML-Antwort (#3571, #3573): erst DANACH schickt der Browser den
  // Sec-CH-Prefers-Color-Scheme-Hint auch auf /manifest.webmanifest mit - ohne diesen Header
  // auf irgendeiner HTML-Antwort kommt der Hint dort nie an (utils/manifest-theme-colors.js).
  if (ext === '.html') {
    res.setHeader('Accept-CH', PREFERS_COLOR_SCHEME_CLIENT_HINT);
  }
  // .mjs (z. B. gevendorte pdf.js-Module + Worker) müssen als JS-Modul ausgeliefert
  // werden; nicht jede `send`-Version mappt die Endung, sonst schlägt der Modul-Import fehl.
  if (ext === '.mjs') {
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  }
}

// STATIC_BROTLI=off schaltet nur die vorkomprimierte Auslieferung ab; die
// compression()-Middleware oben uebernimmt dann jede Anfrage wie vor R18.
const staticAssets = createStaticAssets(STATIC_DIR, {
  brotli: String(process.env.STATIC_BROTLI || '').trim().toLowerCase() !== 'off',
  setHeaders: setStaticHeaders,
});
// Die Bremse vor dem Speicher (Begruendung in utils/static-assets.js, Punkt 3).
// Grosszuegig: ein kalter Start holt rund 125 Dateien, der Precache eines neuen
// Workers rund 310, und hinter einem Router teilen sich alle Geraete eines
// Haushalts EINE Adresse - fuenf Telefone, die nach einem Release gleichzeitig
// aktualisieren, bleiben darunter. Wer darueber liegt, verliert nur die
// vorkomprimierte Fassung, nie die Datei.
const staticStoreLimiter = rateLimit({
  windowMs: 60_000,
  max: 3000,
  standardHeaders: false,
  legacyHeaders: false,
  handler: staticAssets.overLimit,
});
// Benannt: der Guard ueber die globalen Middlewares (test:restore-gate-routes)
// fuehrt jede mit Namen und Begruendung, und rateLimit() liefert eine namenlose.
Object.defineProperty(staticStoreLimiter, 'name', { value: 'staticStoreLimiter' });
app.use(staticStoreLimiter, staticAssets.middleware);

app.use(express.static(STATIC_DIR, {
  etag: true,
  lastModified: true,
  // Kein automatischer Trailing-Slash-Redirect für Verzeichnisse (z. B. /settings →
  // /settings/), sonst kollidiert ein settings/-Verzeichnis mit der SPA-Route
  // /settings und der Client-Router landet beim Hard-Load auf dem Dashboard.
  redirect: false,
  setHeaders: setStaticHeaders,
}));

// Globaler API-Rate-Limiter auf alle /api/-Endpunkte (Definition siehe oben),
// daneben der eigene Topf fuer Bildabrufe; jede Anfrage zaehlt in genau einem.
app.use('/api/', apiLimiter);
app.use('/api/', imageLimiter);

// --------------------------------------------------------
// API-Routen
// --------------------------------------------------------
// Anmeldung, Passwort-Reset und Einladungen schreiben ebenfalls - /auth/login
// liest den Nutzer, wartet auf den Passwort-Hash und schreibt dann die Sitzung. Ein
// Restore in dieser Luecke wartet sie ab, statt dass die Sitzung nach dem Tausch
// in der eingespielten Datenbank landet (#1441). Der Koerper ist hier schon
// gelesen (express.json oben), eine langsame Anfrage haelt also nichts auf.
app.use('/api/v1/auth', trackAdmittedWrite, authRouter);

function buildVersionPayload(includeVersion = false) {
  let appName = DEFAULT_APP_NAME;
  let setupRequired = false;
  try {
    const row = db.get().prepare('SELECT value FROM sync_config WHERE key = ?').get('app_name');
    if (row?.value) appName = row.value;
  } catch {
    // fall back to default
  }
  try {
    const { count } = db.get().prepare('SELECT COUNT(*) AS count FROM users').get();
    setupRequired = count === 0;
  } catch {
    // Fail-safe: bei DB-Fehler kein Setup erzwingen
    setupRequired = false;
  }
  // Password reset can only deliver when SMTP is configured AND an explicit
  // BASE_URL origin is set (the request Host is deliberately not trusted, to
  // prevent reset poisoning). Expose the capability so the login page can gate
  // the "forgot password" affordance instead of offering a dead end.
  // Mit abgeschalteter eingebauter Anmeldung fuehrt der Reset ins Leere: es gibt
  // kein Passwort mehr, das er zuruecksetzen koennte (#847). Der Link darf dann
  // gar nicht erst erscheinen - die Routen weisen ihn ohnehin ab.
  let passwordResetEnabled = false;
  try {
    // Drei Bedingungen, und die dritte ist neu: sind ALLE Konten auf SSO
    // umgestellt, gibt es kein Passwort mehr, das ein Reset zuruecksetzen
    // koennte - der Link waere eine Sackgasse, obwohl SMTP steht. Die Abfrage
    // haelt bei der ersten Zeile an.
    // BEIDE PLATZHALTER, nicht nur der von SSO (#1208). Ein Wandtablett traegt
    // `$display$` statt eines Hashes, und das ist ebenso wenig ein Passwort, das
    // sich zuruecksetzen liesse. In einem Haushalt, in dem alle Menschen per SSO
    // anmelden, liess ein einziges Display den Reset-Link wieder erscheinen -
    // eine Sackgasse, genau die, die diese Abfrage verhindern soll.
    const hasResettable = !!db.get()
      .prepare('SELECT 1 FROM users WHERE password_hash NOT IN (?, ?) LIMIT 1')
      .get(OIDC_PASSWORD_SENTINEL, DISPLAY_PASSWORD_SENTINEL);
    passwordResetEnabled = isPasswordLoginEnabled()
      && hasResettable
      && emailService.isConfigured(db.get())
      && Boolean(String(process.env.BASE_URL || '').trim());
  } catch {
    passwordResetEnabled = false;
  }
  return {
    ...(includeVersion ? { version: APP_VERSION } : {}),
    // Fest, anders als `app_name`, den ein Haushalt umbenennen kann.
    product: 'yuvomi',
    client_api: CLIENT_API_VERSION,
    app_name: appName,
    setup_required: setupRequired,
    password_reset_enabled: passwordResetEnabled,
    // Nur für Angemeldete: die Oberfläche muss dieselbe Obergrenze nennen und
    // prüfen, die der Server annimmt (#806). Vor der Anmeldung gibt es nichts
    // hochzuladen, also auch keinen Grund, die Konfiguration zu verraten.
    ...(includeVersion ? { max_upload_bytes: MAX_UPLOAD_BYTES } : {}),
  };
}

// Public bootstrap metadata for login/setup. The exact app version is returned only
// when a valid session or API token is present.
app.get('/api/v1/version', (req, res) => {
  const hasAuthCredential = Boolean(
    req.session?.userId
      || req.headers.authorization
      || req.headers['x-api-key']
  );
  if (!hasAuthCredential) {
    return res.json(buildVersionPayload(false));
  }
  return requireAuth(req, res, () => res.json(buildVersionPayload(true)));
});

app.get('/manifest.webmanifest', apiLimiter, (req, res) => {
  let appName = DEFAULT_APP_NAME;
  try {
    const row = db.get().prepare('SELECT value FROM sync_config WHERE key = ?').get('app_name');
    if (row?.value) appName = row.value;
  } catch {
    // fall back to default
  }

  const colors = manifestColorsFor(req);

  res.type('application/manifest+json');
  res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  // Das Farbpaar haengt am Cookie UND am Client-Hint (#3571, #3573,
  // utils/manifest-theme-colors.js) - ein zwischengespeichertes Manifest aus dem jeweils
  // anderen Zustand liesse den weissen Streifen bzw. den weissen Blitz zurueckkommen.
  res.setHeader('Vary', 'Sec-CH-Prefers-Color-Scheme, Cookie');
  res.json({
    name: `${appName} Familienplaner`,
    short_name: appName,
    description: 'Selbstgehostet: dein Zuhause an einem Ort - allein, zu zweit oder als Familie',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    display_override: ['standalone', 'minimal-ui'],
    // Kein `orientation`: der Schluessel ist eine Sperre, keine Bevorzugung.
    // Auf einem Tablet zwang `portrait-primary` die installierte App in den
    // schmalen Hochkant-Streifen, obwohl das Layout bis 1024px+ reicht (#890).
    // Ohne den Schluessel folgt die App der Geraeteorientierung - und der
    // Systemsperre, die der Nutzer gesetzt hat. Ein ausdrueckliches 'any' waere
    // wieder eine Ansage und nicht dasselbe.
    // theme_color/background_color muessen mit public/manifest.json und den
    // theme-color-Metas in index.html zusammenbleiben: der App-Grund
    // (#F5F3ED = --neutral-100, warmes Papier) - das helle Paar ist auch
    // `colors`' eigener Rueckfall ohne Cookie und ohne Client-Hint.
    theme_color: colors.theme_color,
    background_color: colors.background_color,
    // Fuer Browser, die das lesen (Refs #3291): der W3C-Entwurf definiert
    // color_scheme_dark auf oberster Ebene des Manifests, nicht unter
    // user_preferences (das ist ein frueherer Entwurf, kein geltender). Android
    // selbst folgt dem heute, so weit bekannt, noch nicht - der Streifen aus
    // #3291 bleibt also vorerst. Derselbe #191816-Wert wie die dunkle
    // theme-color-Meta in index.html und --_neutral-100 im Dark-Block von
    // tokens.css.
    color_scheme_dark: {
      theme_color: '#191816',
      background_color: '#191816',
    },
    lang: 'de-DE',
    categories: ['productivity', 'lifestyle'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    screenshots: [],
  });
});

function sendOpenApi(req, res) {
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', 'attachment; filename="openapi.json"');
  }
  res.json(buildOpenApiSpec(req, APP_VERSION));
}

// validateRequest() after the admin check: anonymous 401 and a member's 403
// come before a 400 about `download` (#2810, group 13).
app.get('/api/v1/openapi.json', requireAuth, requireAdmin, validateRequest(), sendOpenApi);
// /openapi.json liegt außerhalb von /api/, daher Rate-Limiter explizit als Route-Middleware.
app.get('/openapi.json', apiLimiter, requireAuth, requireAdmin, validateRequest(), sendOpenApi);

// --------------------------------------------------------
// Öffentlicher read-only ICS-Feed (Discussion #387)
// Außerhalb /api/v1: keine Session/CSRF - Token in URL ist das Geheimnis. Die
// sieben Feeds, ihr gemeinsamer Limiter und validateRequest() stehen in
// server/routes/ics-feeds.js (#2810, Gruppe 13).
// --------------------------------------------------------
app.use('/feed', icsFeedsRouter);

// MCP-Endpoint (Streamable HTTP, stateless): Auth über bestehende Bearer-API-Tokens.
// Eigener Namespace außerhalb von /api/v1 → kein CSRF, kein Guest-Guard.
app.use('/mcp', apiLimiter, createMcpAccess(requireAuth), trackAdmittedWrite, mcpRouter);

// OAuth server for AI app connections (#4175): exact addresses only, with its own
// limiter, switch and restore gate (server/oauth/http.ts). Before the 404 rule for
// /.well-known below.
app.use('/oauth', oauthHandler);
app.use('/.well-known', oauthHandler);

// Alle weiteren API-Routen erfordern Authentifizierung + CSRF-Schutz
// Kopplung eines Wandtabletts (#1208): VOR requireAuth, wie /auth/login. Ein
// frisch aufgehaengtes Geraet hat noch nichts, womit es sich ausweisen koennte -
// es hat einen Code, den ein Mensch ihm eingetippt hat. Der Router traegt genau
// eine Route; alles andere unter /displays faellt durch und landet weiter unten
// im Administrator-Router hinter requireAuth.
app.use('/api/v1/displays', pairingRouter);
app.use('/api/v1', requireAuth);
// Ab hier steht die Identitaet fest: schreibende Anfragen wartet ein Restore ab (#1431).
app.use('/api/v1', trackAdmittedWrite);
// Routines whose turn has passed move on before anything reads or writes a task
// (#1713). One indexed query when there is nothing to do.
app.use('/api/v1', routineGate(() => db.get(), db.isRestoreRunning));
// System-Metadaten: authentifiziert, aber bewusst vor Guest-/Token-Scope-Gates
// wie /version behandelt. Keine Haushaltsdaten, nur upstream Release Notes.
app.use('/api/v1/changelog', changelogRouter);
app.use('/api/v1', function splitGuestGate(req, res, next) {
  try {
    // Die Art des Akteurs entscheidet (server/authorize/, Phase 2 B1): `guest`
    // heisst Gast-Abfrage ja oder fehlgeschlagen, gleich was die Display-Seite
    // sagt, auch beim Display-Cookie; ein Konto ohne id ist kein Gast - wie
    // zuvor hier mit isSplitGuestAccount.
    if (actorFromRequest(req).kind !== 'guest') return next();
    // Die Liste steht in server/split-guest-scope.js, weil der Auth-Router sie
    // ebenso fragt (GHSA-q7gc-2cc9-w8fj): er haengt vor diesem Gate, eine
    // `/auth`-Anfrage kommt hier nie an. Die frueheren Eintraege fuer
    // `/auth/me`, `/auth/logout` und `/version` waren aus demselben Grund tot.
    if (splitGuestMayReach(req.method, req.path)) return next();
    return res.status(403).json({ error: 'This account can only access Shared expenses.', code: 403, reason: 'split_guest_scope' });
  } catch {
    return res.status(403).json({ error: 'This account can only access Shared expenses.', code: 403, reason: 'split_guest_scope' });
  }
});
// Scopes: Ein gescoptes Zugangsmittel (scopes !== null) darf ein Modul nur in
// der gewährten Zugriffsart (read/write) erreichen; jeder nicht abgedeckte
// /api/v1-Pfad wird verweigert (Least Privilege). Deckt damit zugleich die
// MCP-OpenAPI-Brücke ab, da diese per Loopback mit demselben Token hier
// durchläuft.
//
// DIE BEDINGUNG FRAGT NACH DEN SCOPES, NICHT NACH DER ANMELDEART (#1208). Sie
// las bis dahin `req.authMethod !== 'api_token' || req.authScopes == null` -
// beides zusammen, obwohl nur das zweite die Regel ist. Solange es Scopes nur
// am Token-Pfad gab, war der Unterschied unsichtbar; mit dem gekoppelten
// Display gibt es einen zweiten Träger, und die Methode zu prüfen hieße, ihn
// hier durchzulassen. Für Sessions ändert sich nichts: sie tragen
// `authScopes === null` und steigen in derselben Zeile aus wie vorher.
app.use('/api/v1', function tokenScopeGate(req, res, next) {
  if (req.authScopes == null) return next();
  // DAS PROFILBILD EINER PERSON IST KEIN MODUL (routes/people.js). Ein Display
  // bekommt seine Adresse in den Zeilen, die es lesen darf (Aufgaben, Termine,
  // Uebersicht); haengte das Bild an einem Modul, stuende an der Wand neben
  // jedem Termin ein kaputtes Bild. NUR FUER DAS DISPLAY: ein Token bekommt die
  // Bilder als Data-URL in den Zeilen selbst (`inlineAvatarUrls` unten) und
  // braucht die Route nicht - fuer jedes Token offen, holte eines mit
  // `weather:read` per Durchzaehlen der ids jedes Profilbild (Codex-Review zu
  // #2056). Nur GET, nur dieser Pfad. Ein Ausgaben-Gast ist am Gate davor
  // schon abgewiesen.
  if (req.authMethod === 'display' && isPersonAvatarRead(req.method, req.path)) return next();
  // Ein gekoppeltes Display darf zusaetzlich zu seinen Modulen eine Handvoll
  // Geruestpfade LESEN (display-scopes.js, `DISPLAY_READ_PATHS`): die eigene
  // Zeile, die Darstellungseinstellungen, die Modulliste, die Personen fuer
  // seine Aktionen - und, nur wenn ein Administrator es fuer dieses Display
  // eingeschaltet hat, die Fotos des Bildschirmschoners (`DISPLAY_READ_ROUTES`,
  // #1766). Keiner davon ist ein scopebares Modul, also verwuerfe dieses Gate
  // sie samt und sonders - und die App auf dem Tablett kaeme nie ueber ihren
  // Start hinaus. Die Ausnahme gilt NUR fuer `authMethod === 'display'`; fuer
  // ein gescoptes Token aendert sich nichts.
  if (req.authMethod === 'display'
    && displayMayAct(req.method, req.path, { screensaver: req.displayShowsScreensaver === true })) return next();
  // `tokenAccessRequirement()` statt `moduleForPath()` + `requiredAccess()`:
  // dieselbe Regel, plus die EINE Ausnahme, die fuer beide Achsen gilt
  // (Rezept -> Einkauf liest `meals`, #1290 - Begruendung in server/scopes.js).
  const { moduleKey, access } = tokenAccessRequirement(req.path, req.method);
  if (tokenAllows(req.authScopes, moduleKey, access)) return next();
  return res.status(403).json({ error: 'Token scope does not permit this operation.', code: 403 });
});
// Rollen-/Mitglied-Rechte: Für eingeschränkte Mitglieds-Sessions (#467). Anders
// als Token-Scopes ist dies eine DENY-Liste — nur konfigurierte Module werden
// gesperrt, jeder unbekannte Pfad (/auth, /preferences, /settings-Daten …) bleibt
// erreichbar, damit die App bedienbar bleibt. Admins haben sessionModuleAccess
// === null (Bypass), ebenso unbeschränkte Mitglieder (Fast-Path).
app.use('/api/v1', function moduleAccessGate(req, res, next) {
  // Die Regel selbst steht in server/authorize/modules.ts — dieselbe Funktion prüft den
  // MCP-Endpoint (#823), damit beide Oberflächen nicht auseinanderlaufen.
  //
  // AUSNAHME /schedule/preferences (S-12, UX-Audit): der Vorlauf/die
  // Wochenstunden hängen an der EIGENEN users-Zeile (siehe
  // routes/schedule-preferences.js' eigener Kommentar, "keine Admin-Gate") -
  // ein Mitglied mit `schedule: read` darf nur FREMDE Schichtplan-Daten nicht
  // schreiben, seine eigene Erinnerungsvorlaufzeit ist keine davon.
  // `sessionModuleAccessRequirement()` senkt dafür nur das benötigte Niveau
  // auf `read` (exakt für diesen Pfad, kein `startsWith`) - der Modul-
  // Schlüssel bleibt `schedule`, damit `none` weiterhin verweigert wird; die
  // API-Token-Scope-Prüfung oben bleibt unveraendert an `schedule:write`
  // gebunden.
  //
  // AUSNAHME POST /recipes/:id/to-shopping-list (#1290, 22.09.2026): die Route
  // liest das Rezept und schreibt nur in den Einkauf, also reicht `meals: read`;
  // `shopping: write` verlangt die Route selbst. Anders als oben gilt diese
  // Ausnahme auch im Token-Gate darueber (server/scopes.js).
  // DIESELBE DISPLAY-AUSNAHME WIE IM GATE DARUEBER (#1209), und sie muss hier
  // ein zweites Mal stehen. Ein Display traegt `modules.tasks === 'read'` -
  // absichtlich, denn seine Oberflaeche soll kein Anlegen und kein Bearbeiten
  // zeigen -, und dieser Riegel liest genau das: ein PATCH auf eine Aufgabe
  // verlangt `write` und faellt in MODULE_ACCESS_READ_ONLY. Das erste Gate
  // durchzulassen und hier zu scheitern hiesse, die Ausnahme gaebe es gar nicht;
  // im Browser sah das aus wie „das Tablett hakt nicht ab", mit 403 und ohne
  // jeden Hinweis worauf.
  //
  // DIE MODULSTUFE AUF `write` ZU HEBEN WAERE DER FALSCHE WEG GEWESEN. Sie
  // steuert auch, was die App ZEICHNET (server/authorize/catalog.ts, „Navigation, Kacheln und
  // der Anlege-Knopf" folgen derselben Quelle) - ein Display bekaeme dann
  // Anlegen-, Bearbeiten- und Loeschen-Knoepfe, die der Server hinterher
  // abweist. Die Erlaubnis ist keine Modulstufe, sondern genau zwei Routen, und
  // beide Gates fragen dieselbe Liste.
  // Die Bildschirmschoner-Wahl geht auch hier mit, damit beide Gates dieselbe
  // Frage stellen - entscheidend ist sie an dieser Stelle nicht, und kein Test
  // misst sie hier: das Scope-Gate davor hat ein ausgeschaltetes Display
  // schon abgewiesen, und `/screensaver` ist kein Modul, das dieses Gate
  // sperren koennte (#1766). Die Regel steht im Scope-Gate.
  if (req.authMethod === 'display'
    && displayMayAct(req.method, req.path, { screensaver: req.displayShowsScreensaver === true })) return next();
  const { moduleKey: scopedModuleKey, access: scopedAccess } =
    sessionModuleAccessRequirement(req.path, req.method);
  const verdict = moduleAccessVerdict(
    req.sessionModuleAccess,
    scopedModuleKey,
    scopedAccess,
  );
  // `reason` ist der maschinenlesbare Grund (#1607): der Satz in `error` ist
  // englisch und stand so in jeder Oberflaechensprache im Toast. Die App
  // uebersetzt ueber den Grund (public/api.js), API-Nutzer behalten den Satz.
  // Die Absage selbst steht in server/middleware/gate-now.js: dieselbe gibt
  // eine Route, die nach einem await vor dem Schreiben noch einmal fragt (#2947).
  if (sendModuleGateRefusal(res, verdict)) return;
  return next();
});
app.use('/api/v1', csrfMiddleware);
// Retry-Sicherheit für schreibende Aufrufer (#822): greift nur, wenn ein
// `Idempotency-Key` mitkommt, und liegt hinter Auth, Scopes und CSRF - ein
// abgewiesener Aufruf darf keinen Schlüssel verbrauchen.
app.use('/api/v1', idempotencyMiddleware);
// Ein API-Token bekommt Profilbilder weiter als Data-URL statt als Adresse
// (services/person-avatar.js, `inlineAvatarUrls`): sein Client schickt beim
// Bildabruf kein Bearer-Token mit. Nur die App selbst bekommt die Adresse.
// HINTER der Idempotenz: so speichert sie die Antwort, die das Token bekam,
// und eine Wiederholung gibt genau diese zurueck - davor setzte sie beim
// Wiederholen das Bild von jetzt ein (Codex-Review zu #2056).
app.use('/api/v1', function inlineAvatarsForTokens(req, res, next) {
  if (req.authMethod !== 'api_token') return next();
  const json = res.json.bind(res);
  const lookup = (id) => db.get().prepare('SELECT avatar_data FROM users WHERE id = ?').get(id)?.avatar_data ?? null;
  res.json = (body) => json(inlineAvatarUrls(body, lookup));
  return next();
});
// Behind everything that can refuse or replay a write, and right before the
// routers: the receipt needs the handler to run in the same tick (#2994).
app.use('/api/v1', liveReceipt);
app.use('/api/v1/dashboard', dashboardRouter);
app.use('/api/v1/tasks', tasksRouter);
app.use('/api/v1/shopping', shoppingRouter);
// In front of mealsRouter: its `/:id` routes would take `feed` for a meal.
app.use('/api/v1/meals/feed', mealsFeedRouter);
app.use('/api/v1/meals', mealsRouter);
app.use('/api/v1/recipes', recipesRouter);
app.use('/api/v1/recipe-providers', recipeProvidersRouter);
app.use('/api/v1/pantry', pantryRouter);
app.use('/api/v1/inventory', inventoryRouter);
// Kreislauf-Zustand der vier Küchen-Tabs in einer Abfrage (utils/kitchen-tabs.ts).
app.use('/api/v1/kitchen', kitchenRouter);
app.use('/api/v1/calendar', calendarRouter);
app.use('/api/v1/notes', notesRouter);
app.use('/api/v1/quick-links', quickLinksRouter);
app.use('/api/v1/contacts/cardav', cardavRouter);
app.use('/api/v1/contacts', contactsRouter);
app.use('/api/v1/birthdays', birthdaysRouter);
app.use('/api/v1/budget/subscriptions', subscriptionsRouter);
app.use('/api/v1/budget/subscriptions', subscriptionHistoryRouter);
app.use('/api/v1/budget', budgetRouter);
app.use('/api/v1/documents/storage/google-drive', googleDriveStorageRouter);
app.use('/api/v1/documents/dms', dmsRouter);
app.use('/api/v1/documents', documentsRouter);
app.use('/api/v1/split-expenses', splitExpensesRouter);
app.use('/api/v1/weather', weatherRouter);
app.use('/api/v1/preferences', preferencesRouter);
app.use('/api/v1/screensaver', screensaverRouter);
app.use('/api/v1/reminders', remindersRouter);
app.use('/api/v1/search', searchRouter);
app.use('/api/v1/family', familyRouter);
app.use('/api/v1/availability', availabilityRouter);
app.use('/api/v1/people', personAvatarsRouter);
// Die Personenliste fuer den Picker eines Tabletts (#1209) haengt VOR dem
// Administrator-Router: der traegt `requireAdmin` auf dem ganzen Router, und ein
// Display ist ein Mitglied ohne Adminrecht. Express nimmt den ersten Router, der
// die Route kennt - `/people` gibt es nur hier, alles andere unter `/displays`
// faellt durch in den Administrator-Router dahinter.
app.use('/api/v1/displays', peopleRouter);
app.use('/api/v1/displays', displaysRouter);
app.use('/api/v1/backup', backupRouter);
app.use('/api/v1/system', systemRouter);
app.use('/api/v1/housekeeping', housekeepingRouter);
app.use('/api/v1/waste', wasteRouter);
app.use('/api/v1/modules', modulesRouter);
app.use('/api/v1/push', pushRouter);
app.use('/api/v1/email', emailRouter);
app.use('/api/v1/notifications', notificationsRouter);
app.use('/api/v1/health', healthRouter);
app.use('/api/v1/rewards', rewardsRouter);
// The specific /schedule/* prefixes must mount before the general /schedule
// router: schedule.js has no first-segment param route today, so a request
// like /schedule/feed still falls through to the right router either way -
// but that only holds by accident, and breaks silently (no error, just a 404)
// the day someone adds a router.get('/:id') to schedule.js.
app.use('/api/v1/schedule/feed', scheduleFeedRouter);
app.use('/api/v1/schedule/preferences', schedulePreferencesRouter);
app.use('/api/v1/schedule/extras', scheduleExtrasRouter);
app.use('/api/v1/schedule', scheduleRouter);
app.use('/api/v1/permissions', permissionsRouter);
app.use('/api/v1/oauth', oauthRouter);

// --------------------------------------------------------
// Health-Check (für Docker)
// --------------------------------------------------------
app.get('/health', (req, res, next) => {
  // Browser-Navigation (Deep-Link/Reload/Bookmark auf den Gesundheit-Übersicht-Tab,
  // Client-Route ebenfalls /health) erwartet die SPA, nicht den JSON-Healthcheck.
  // Docker/Monitoring senden Accept: */* (ohne text/html) und bekommen weiter JSON,
  // damit der Container-Healthcheck nicht mit der SPA-Wurzelroute kollidiert.
  if (req.headers.accept && req.headers.accept.includes('text/html')) return next();
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// --------------------------------------------------------
// /.well-known ohne eigenen Handler: 404 statt App-Shell (#4165). Ein Client,
// der dort Metadaten sucht, läse aus der Shell mit 200 eine kaputte Antwort.
// Handler für einzelne Adressen gehören DAVOR.
// --------------------------------------------------------
app.use('/.well-known', (/** @type {unknown} */ _req, /** @type {any} */ res) => {
  res.status(404).json({ error: 'Not found.', code: 404 });
});

// --------------------------------------------------------
// Rate-Limiter für SPA-Fallback (verhindert Dateisystem-Hammering)
// --------------------------------------------------------
const spaLimiter = rateLimit({
  windowMs: 60_000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please wait a moment.', code: 429 },
});

// --------------------------------------------------------
// SPA Fallback: Alle nicht-API-Routen → index.html
// --------------------------------------------------------
app.get('/{*path}', spaLimiter, (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found.', code: 404 });
  }
  // root-Option statt absolutem Pfad: sendFile ohne root laesst `send` JEDES
  // Segment des absoluten Pfads auf Dotfiles pruefen - liegt der Checkout unter
  // einem Dot-Verzeichnis (z. B. ~/.claude/...), liefert jede Deep-URL 500.
  // Mit root prueft `send` nur den relativen Teil ('index.html').
  if (FRONTEND.mode === 'vite-dev') {
    return res.status(404).type('text/plain').send('npm run dev: the app is served by Vite on http://localhost:5173');
  }
  // Die Shell nur fuer Routen der App: ohne Dateiendung und nicht unter
  // /assets/. Eine fehlende Datei ist ein 404 - nach einem Release sind die
  // Chunk-Adressen offener Tabs weg, und ein 200 mit index.html legte der
  // Service Worker ueber die gute Precache-Kopie (Review auf #2631). Dieselbe
  // Grenze zieht isAppRouteNavigation() in sw.js.
  const lastSegment = req.path.slice(req.path.lastIndexOf('/') + 1);
  if (req.path.startsWith('/assets/') || /\.[a-z0-9]+$/i.test(lastSegment)) {
    return res.status(404).type('text/plain').send('Not found.');
  }
  // sendFile geht nicht ueber express.static und damit nicht ueber setStaticHeaders
  // (#3571, #3573) - ohne diese Zeile saehe nur die Shell unter "/" selbst den Hint an.
  res.setHeader('Accept-CH', PREFERS_COLOR_SCHEME_CLIENT_HINT);
  res.sendFile('index.html', { root: STATIC_DIR });
});

// --------------------------------------------------------
// Globaler Error-Handler
// --------------------------------------------------------
app.use(createErrorHandler(log));

// --------------------------------------------------------
// Auto-Sync Scheduler (Google + Apple Calendar)
// --------------------------------------------------------

const SYNC_INTERVAL_MS = (parseInt(process.env.SYNC_INTERVAL_MINUTES, 10) || 15) * 60_000;

/** @param {ReturnType<typeof db.get>} conn */
async function runSync(conn) {
  // Tells the admins about a refused Google or Outlook sign-in that has not been said yet
  // (#3663): broken before this version, or nobody reachable until now.
  announceReauthNeeded(conn);

  // Ein abgelehntes Token (#2019) steht auf der Karte; jeder Takt schriebe
  // sonst denselben Fehler ins Log, ohne dass ein Lauf etwas ändern könnte.
  const { connected: googleConnected, needsReauth: googleNeedsReauth } = googleCalendar.getStatus(conn);
  if (googleConnected && !googleNeedsReauth) {
    googleCalendar.sync().catch((e) => logSync.error('Google error:', e.message));
  }

  const { configured: appleConfigured } = appleCalendar.getStatus(conn);
  if (appleConfigured) {
    appleCalendar.sync().catch((e) => logSync.error('Apple error:', e.message));
  }

  // ICS: kein Guard nötig — sync() fragt die DB ab und kehrt sofort zurück wenn keine Abonnements existieren
  icsSubscription.sync().catch((e) => logSync.error('ICS error:', e.message));

  // CalDAV Kalender (VEVENT): kein Guard nötig — sync() kehrt sofort zurück, wenn
  // keine Accounts konfiguriert sind.
  caldavSync.sync().catch((e) => logSync.error('CalDAV error:', e.message));

  // CalDAV Reminders (VTODO → Tasks/Shopping): kein Guard nötig — sync() kehrt sofort
  // zurück, wenn keine aktivierten Reminder-Listen konfiguriert sind.
  caldavReminders.sync().catch((e) => logSync.error('CalDAV reminders error:', e.message));

  // Outlook-Push (Microsoft Graph, one-way): kein Guard nötig — sync() kehrt sofort
  // zurück, wenn keine Konten verbunden sind.
  outlookCalendar.sync().catch((e) => logSync.error('Outlook error:', e.message));

  // CardDAV Kontakte: kein Guard nötig — sync() kehrt sofort zurück, wenn keine
  // Accounts konfiguriert sind.
  carddavSync.sync().catch((e) => logSync.error('CardDAV error:', e.message));

  // Holidays: kein Guard nötig — sync() kehrt sofort zurück, wenn kein Land konfiguriert ist.
  holidays.sync().catch((e) => logSync.error('Holidays error:', e.message));
}

// --------------------------------------------------------
// Server starten
// --------------------------------------------------------
// Scan the extension catalog before the socket accepts requests. resolvePermissions
// drops unknown ext:* rows, and moduleAccessVerdict is a deny-list — a missing
// key means allow. Starting the scan inside the listen callback left that window
// open until the first GET /api/v1/modules (or /permissions/catalog).
// Davor: ein Ersetzen, das ein Neustart zwischen seinen zwei Umbenennungen
// abgeschnitten hat, holt die alte Fassung aus `.backup-<id>-*` zurueck, damit
// schon die erste Liste das Modul wieder kennt. Wirft nie.
await recoverInterruptedInstalls();
try {
  await listModules(db.get(), { admin: true });
} catch (err) {
  log.warn('Initial module registry scan failed:', err.message);
}

const server = app.listen(PORT, BIND_ADDRESS, () => {
  // Der gebundene Port statt der Wunschangabe: mit PORT=0 vergibt der Kernel
  // einen freien Port, und genau der gehoert ins Log. Fuer den Regelfall
  // (PORT=3000, kein BIND_ADDRESS) steht dort weiterhin wortgleich dieselbe Zeile.
  const boundTo = BIND_ADDRESS ? ` (bound to ${BIND_ADDRESS})` : '';
  logYuvomi.info(`Server running on port ${server.address()?.port ?? PORT}${boundTo} | Version ${APP_VERSION}`);
  logYuvomi.info(`Environment: ${process.env.NODE_ENV || 'development'}`);

  // Ein Sicherheitsschalter, der still nicht greift, ist schlimmer als keiner:
  // der Betreiber glaubt, das Anmeldeformular sei zu (#847). Beide Fail-open-
  // Zustaende melden sich, auch der erwartete einer frischen Installation.
  let linkedSso = true;
  try {
    linkedSso = !!db.get()
      .prepare("SELECT 1 FROM users WHERE oidc_sub IS NOT NULL AND role = 'admin' LIMIT 1").get();
  } catch { /* ohne Antwort lieber keine falsche Entwarnung */ }
  const loginWarning = passwordLoginWarning({ hasLinkedSsoAccount: linkedSso });
  if (loginWarning) logYuvomi.warn(loginWarning);
  // Accounts linked to another provider address, before a later release refuses them.
  try {
    for (const line of ssoProviderNotice(db.get())) logYuvomi.warn(line);
  } catch (err) {
    logYuvomi.warn('The SSO provider of the accounts could not be checked at the start:', err);
  }

  // Erster Sync nach 10 Sekunden (warten bis DB vollständig initialisiert)
  //
  // `unref()` wie bei den uebrigen Schedulern (push, medication,
  // recipe-provider, split-expenses): den Prozess am Leben haelt der
  // Server-Socket, nicht der Sync-Takt. Ohne das blieben nach `server.close()`
  // zwei Timer offen - und Suiten, die server/index.js als Programm
  // importieren, muessten den Prozess mit `process.exit(0)` erschlagen, was
  // den Exit-Code von node:test ueberschreibt (siehe test/server-ready.js).
  //
  // Der Takt selbst als Job (#1532): `runSync` liest vor dem ersten Lauf
  // synchron die DB (`getStatus()`). Faellt der Takt in einen Restore bei
  // geschlossener Verbindung, wirft `db.get()`, und aus der async-Funktion
  // wird eine Rejection ohne Handler - Node beendet den Prozess mitten im
  // Tausch. Waehrend eines Restores faellt der Takt deshalb aus; die
  // einzelnen Laeufe sind ohnehin Jobs. `runDbJob` prueft erst die Sperre und
  // liest dann die Verbindung einmal fuer den Takt (4S).
  const syncTick = () => {
    runDbJob(runSync).catch((e) => logSync.error('Sync tick failed:', e.message));
  };
  setTimeout(() => {
    syncTick();
    setInterval(syncTick, SYNC_INTERVAL_MS).unref();
    logSync.info(`Auto-sync active every ${SYNC_INTERVAL_MS / 60_000} minutes.`);
  }, 10_000).unref();

  // Ein fehlender Mount fuer die lokale Dokumentablage faellt sonst erst auf,
  // wenn die Dateien nach einem Update verschwunden sind (#751).
  checkLocalStorageMount(createLogger('DocumentStorage'))
    .catch((err) => log.error('Document storage check failed:', err.message));

  // Backup-Scheduler starten
  startBackupScheduler();
  startSplitExpenseScheduler();
  startRewardMoneyScheduler();
  startSubscriptionRenewalScheduler(bookDueSubscriptions);
  startPushScheduler();
  startMedicationScheduler();
  startRecipeProviderScheduler();
  startWasteSourceScheduler();
  startOAuthCleanup();
});

// --------------------------------------------------------
// Sauber beenden (SIGTERM, SIGINT)
// --------------------------------------------------------
// Im Container laeuft dieser Prozess als PID 1, und fuer PID 1 ignoriert Linux
// jedes Signal ohne Handler: `docker stop` und `podman stop` warteten ihre zehn
// Sekunden ab und schickten dann SIGKILL - mitten in Anfragen, Syncs und
// Backups, und das Journal blieb liegen. Ausserhalb eines Containers endete der
// Prozess sofort, ebenso ohne die Datenbank zu schliessen.
//
// Erst hier registriert, nach dem Oeffnen der Datenbank: solange der Server auf
// die Instanzsperre wartet (#1530), haengt `init()` synchron, und ein Handler
// kaeme nie dran. Dort soll ein Signal weiter beenden wie bisher.
//
// Die Frist bleibt unter den zehn Sekunden von Docker und Podman, damit das
// Schliessen der Datenbank auch dann noch drankommt, wenn ein Sync haengt.
const SHUTDOWN_TIMEOUT_MS = 8_000;
let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) {
    logYuvomi.warn(`${signal} received again - exiting without waiting.`);
    process.exit(1);
  }
  shuttingDown = true;
  logYuvomi.info(`${signal} received - shutting down.`);
  const deadline = Date.now() + SHUTDOWN_TIMEOUT_MS;

  stopBackupScheduler();

  // Keine neuen Verbindungen; laufende Anfragen kommen zu Ende. Eine
  // Keep-alive-Verbindung (jeder Browser haelt eine) hielte `close()` sonst
  // bis zu ihrem Timeout offen, auch nach ihrer letzten Antwort (gemessen:
  // fuenf Sekunden) - deshalb wird sie zugemacht, sobald sie ruht.
  let httpOpen = true;
  const httpClosed = new Promise((resolve) => server.close(() => { httpOpen = false; resolve(); }));
  server.closeIdleConnections();
  const idleSweep = setInterval(() => server.closeIdleConnections(), 250);
  const requestsDone = await waitUntilIdle(() => (httpOpen ? [httpClosed] : []), deadline);
  clearInterval(idleSweep);
  if (!requestsDone) server.closeAllConnections();

  let clean = false;
  try {
    clean = (await db.closeForShutdown(deadline)) && requestsDone;
  } catch (err) {
    log.error('Closing the database failed:', err.message);
  }
  if (clean) logYuvomi.info('Shutdown complete.');
  else logYuvomi.warn('Shut down before everything had finished - work still running was cut off.');
  process.exit(0);
}

process.on('SIGTERM', () => { shutdown('SIGTERM'); });
process.on('SIGINT', () => { shutdown('SIGINT'); });

export default app;

// Der laufende HTTP-Server. Tests, die diese Datei als Programm importieren,
// brauchen ein Handle zum Schliessen - sonst haelt der Socket den Prozess
// offen und node:test kommt nie zu seinem Exit-Code.
export { server };
