/**
 * Modul: Authentifizierung (Auth)
 * Zweck: Fassade der Auth-Schicht. Haelt den Zustand je Laden (Session-Store,
 *        express-session, Limiter, `requireAuth`, Router), ruft die Builder
 *        unter server/auth/routes/ in der Reihenfolge der Routen auf und
 *        behaelt die Exportnamen fuer die Importeure.
 * Abhängigkeiten: express, server/auth/
 */

import express from 'express';
import * as db from './db.js';
import { passwordResetService as defaultResetService } from './services/password-reset.js';
import { inviteService as defaultInviteService } from './services/invites.js';
import { requireAdmin } from './middleware/require-admin.js';
import {
  assertSessionSecret, createExpressSession, createSessionMiddleware, createSessionStore,
  LEGACY_SESSION_COOKIE, SESSION_COOKIE,
} from './auth/session.ts';
import { createAuthLimiters } from './auth/limits.ts';
import {
  assertSsoOnlyAllowed, CURRENT_ONBOARDING_VERSION, hasSplitExpenseGuests, isPasswordLoginEnabled,
  normalizeAvatarData, syncFamilyMemberArtifacts,
} from './auth/users-shared.ts';
import { findOrCreateOidcUser, linkOidcAccount, unlinkOidcAccount } from './auth/oidc-accounts.ts';
import { createRequireAuth, deviceRouteGate } from './auth/require-auth.ts';
import { buildLoginRoute, buildLogoutRoutes, buildSetupRoute } from './auth/routes/login.ts';
import { createResetRoutes } from './auth/routes/reset.ts';
import { createInviteRoutes } from './auth/routes/invites.ts';
import { buildOidcRoutes } from './auth/routes/oidc.ts';
import { buildPasskeyRoutes } from './auth/routes/passkeys.ts';
import { buildTwoFactorRoutes } from './auth/routes/two-factor.ts';
import { buildDeviceRoutes } from './auth/routes/devices.ts';
import { buildApiTokenRoutes } from './auth/routes/api-tokens.ts';
import { buildMeRoutes, buildPasswordRoute, buildProfileRoute, createGravatarRoute } from './auth/routes/profile.ts';
import {
  buildUserCreateRoute, buildUserListRoute, buildUserReactivationRoute, buildUserRemovalRoute, buildUserUpdateRoute,
} from './auth/routes/users.ts';

const router = express.Router();

// --------------------------------------------------------
// Zustand der Fassade (Abschnitt G, Leitentscheidung 1)
// Store, express-session und die Limiter entstehen bei JEDEM Laden dieser
// Datei; die Module unter server/auth/ liefern nur Fabriken. Die Pruefung von
// SESSION_SECRET steht an derselben Stelle der Ladereihenfolge wie vorher:
// nach dem Store, vor express-session.
// --------------------------------------------------------
const sessionStore = createSessionStore();
assertSessionSecret(process.env);
const expressSession = createExpressSession(sessionStore);
const sessionMiddleware = createSessionMiddleware(expressSession);

const {
  login: loginLimiter,
  passkeyOptions: passkeyOptionsLimiter,
  passwordReset: passwordResetLimiter,
  twoFactor: twoFactorLimiter,
  devicePairing: devicePairingLimiter,
  sessionRevoke: sessionRevokeLimiter,
  gravatar: gravatarLimiter,
  account: accountLimits,
} = createAuthLimiters();

// Der Auth-Guard datiert Session-Cookies im Store dieser Ladung nach.
const { requireAuth } = createRequireAuth({ sessionStore });

// Reset und Einladungen nehmen den Reset-Limiter dieser Ladung als
// Voreinstellung, die Einladungen dazu ihren `requireAuth`; Tests ueberschreiben
// den Limiter wie bisher per Option.
const { buildResetRoutes } = createResetRoutes({ passwordResetLimiter, accountLimits });
const { buildInviteRoutes } = createInviteRoutes({ requireAuth, passwordResetLimiter });
// Der Gravatar-Import nimmt `requireAuth` und den Gravatar-Limiter dieser
// Ladung als Voreinstellung; Tests reichen Abruf und Limiter per Option.
const { buildGravatarRoute } = createGravatarRoute({ requireAuth, gravatarLimiter });

// Das Geraete-Gate (server/auth/require-auth.ts) ist die erste Schicht dieses
// Routers und muss VOR allen Routen registriert sein.
router.use(deviceRouteGate);

// --------------------------------------------------------
// Routen
// --------------------------------------------------------

// --------------------------------------------------------
// Pruefung gegen das OpenAPI-Dokument (#2810, Gruppen 12a und 12b)
// -----------------------------------------------------------------
//
// Jede Route dieser Datei (Anmeldung, Sitzung, eigenes Konto und die
// Verwaltung) prueft die Anfrage vor dem Handler gegen ihre Operation
// (`validateRequest()`), HINTER jedem Limiter, `requireAuth`, `requireAdmin`
// und `csrfMiddleware`: ein 400 zaehlt am Limiter
// wie jeder andere Fehlversuch, und wer nicht angemeldet ist, erfaehrt nichts
// ueber die Form. Was keinen Bezug auf eine Zeile des Rumpfs hat, steht als
// Middleware DAVOR, damit seine Absage nicht vom Rumpf abhaengt:
// die abgeschlossene Einrichtung und die Anmeldeart. Saetze und `reason`
// bleiben dieselben wie vorher im Handler.

buildPasskeyRoutes(router, { requireAuth, loginLimiter, passkeyOptionsLimiter, accountLimits });

buildLoginRoute(router, { loginLimiter, accountLimits });

buildResetRoutes(router);

buildInviteRoutes(router);

buildLogoutRoutes(router, { requireAuth, sessionRevokeLimiter });

buildOidcRoutes(router, { requireAuth });

buildSetupRoute(router, { loginLimiter });

buildMeRoutes(router, { requireAuth });

buildTwoFactorRoutes(router, { requireAuth, twoFactorLimiter, accountLimits });

buildDeviceRoutes(router, { requireAuth, devicePairingLimiter, sessionRevokeLimiter });

buildUserListRoute(router, { requireAuth });

buildApiTokenRoutes(router, { requireAuth });

buildUserCreateRoute(router, { requireAuth });

buildUserUpdateRoute(router, { requireAuth, accountLimits });

buildProfileRoute(router, { requireAuth });

buildGravatarRoute(router);

buildPasswordRoute(router, { requireAuth, accountLimits });

buildUserRemovalRoute(router, { requireAuth });

buildUserReactivationRoute(router, { requireAuth });

setInterval(() => {
  try { defaultResetService.cleanupExpired(db.get()); } catch { /* best effort */ }
  // Abgelaufene, nie eingelöste Einladungen gehören in denselben Lauf.
  // Eingelöste bleiben liegen, sie sind die Spur "wer hat wen eingeladen".
  try { defaultInviteService.cleanupExpired(db.get()); } catch { /* best effort */ }
}, 60 * 60_000).unref();

export { router, sessionMiddleware, requireAuth, requireAdmin, syncFamilyMemberArtifacts, normalizeAvatarData };
// Die Kopplungsroute raeumt beide beim Uebergang zum Display (routes/displays.js).
export { SESSION_COOKIE, LEGACY_SESSION_COOKIE };
// Seit Abschnitt G in server/auth/ zu Hause; die Fassade behaelt die Namen.
export {
  CURRENT_ONBOARDING_VERSION, findOrCreateOidcUser, linkOidcAccount, unlinkOidcAccount, isPasswordLoginEnabled,
  hasSplitExpenseGuests, assertSsoOnlyAllowed, buildResetRoutes, buildInviteRoutes, buildGravatarRoute,
};
