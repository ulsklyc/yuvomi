import { op, jsonBody, idParam, withCaseReasons } from '../helpers.js';
import { accepting, TEXT_OR_TEXTS } from '../lenient-query.js';
import { PASSWORD_MAX } from '../../services/auth-fields.js';

const TOO_MANY = { description: 'Too many attempts' };
/** Counted per address and, across addresses, per account (server/auth/limits.ts). */
const TOO_MANY_ACCOUNT = { description: 'Too many attempts from this address, or for this account from any address. The limit of an account ends after 15 minutes at the latest.' };
const SCHEMA_REFUSAL = 'or the request does not match the documented schema (`reason: "validation"` with the fields)';

/**
 * The host helper accepts OpenAPI objects at runtime; its inferred defaults are null.
 * @typedef {{summary:string,tag:string,auth:boolean,stateChanging:boolean,description:string,requestBody?:object,params?:object[],responses:Record<string,object>}} PasskeyOperation
 */
const passkeyOp = /** @type {(options:PasskeyOperation)=>ReturnType<typeof op>} */ (/** @type {unknown} */ (op));

/** `/api/v1/auth/passkeys/config` to `/api/v1/auth/passkeys/login/verify`. */
function authPasskeyPaths() {
  return {
    '/api/v1/auth/passkeys/config': {
      get: passkeyOp({ summary: "Read passkey availability", tag: 'Auth', auth: false, stateChanging: false,
        description: "Returns enabled and login_enabled; no sign-in or configured origin is required to read availability.",
        responses: { 200: { description: "Availability in data" }, 403: { description: "Device or token restriction" }, 500: { description: "Configuration lookup failed" } },
      }),
    },
    '/api/v1/auth/passkeys': {
      get: passkeyOp({ summary: "List your own passkeys", tag: 'Auth', auth: true, stateChanging: false,
        description: "Requires a browser session. Returns enabled, enrollment_allowed, second_factor_required and named credentials. browser_session_required (403).",
        responses: { 200: { description: "Own passkeys in data" }, 401: { description: "Not signed in" }, 403: { description: "Browser, device, guest or token restriction" }, 500: { description: "Credential lookup failed" } },
      }),
    },
    '/api/v1/auth/passkeys/reauth/options': {
      post: passkeyOp({ summary: "Begin passkey confirmation for the signed-in account", tag: 'Auth', auth: true, stateChanging: true,
        description: "Requires CSRF and a browser session. Five-minute user-bound challenge; cannot complete anonymous sign-in. Origin or credential restriction; browser_session_required, passkey_reauth_required or passkey_policy (403), passkey_unavailable (409), passkey_failed (400 or 403).",
        requestBody: jsonBody('#/components/schemas/PasskeyOptionsRequest'),
        responses: { 200: { description: "Authentication options in data" }, 400: { description: "No usable credential" }, 401: { description: "Not signed in" }, 403: { description: "Origin, browser, account or policy refusal" }, 409: { description: "Passkeys unavailable" }, 429: { description: "Too many attempts" }, 500: { description: "Unexpected authentication failure" } },
      }),
    },
    '/api/v1/auth/passkeys/reauth/verify': {
      post: passkeyOp({ summary: "Confirm identity without leaving account settings", tag: 'Auth', auth: true, stateChanging: true,
        description: "Refreshes authenticatedAt and, after MFA, mfaVerifiedAt while preserving identity, session ID and CSRF. Accepts a password or passkey proof. Enter a TOTP or recovery code as well when two-factor authentication is enabled. Origin or credential restriction; browser_session_required, passkey_reauth_required or passkey_policy (403), passkey_unavailable (409), passkey_failed (400 or 403).",
        requestBody: jsonBody('#/components/schemas/PasskeyReauthenticationRequest'),
        responses: { 200: { description: "Confirmation accepted" }, 400: { description: "Invalid proof or second factor" }, 401: { description: "Not signed in" }, 403: { description: "Origin, browser, account or policy refusal" }, 409: { description: "Passkeys unavailable" }, 429: TOO_MANY_ACCOUNT, 500: { description: "Unexpected authentication failure" } },
      }),
    },
    '/api/v1/auth/passkeys/register/options': {
      post: passkeyOp({ summary: "Begin passkey registration", tag: 'Auth', auth: true, stateChanging: true,
        description: "Requires CSRF and recent browser proof. Origin or credential restriction; browser_session_required, passkey_reauth_required or passkey_policy (403), passkey_unavailable (409), passkey_failed (400 or 403).",
        requestBody: jsonBody('#/components/schemas/PasskeyOptionsRequest'),
        responses: { 200: { description: "Registration options in data" }, 400: { description: "Cannot begin registration" }, 401: { description: "Not signed in" }, 403: { description: "Origin, recent proof, account or policy refusal" }, 409: { description: "Passkeys unavailable" }, 500: { description: "Unexpected authentication failure" } },
      }),
    },
    '/api/v1/auth/passkeys/register/verify': {
      post: passkeyOp({ summary: "Register a passkey for the signed-in account", tag: 'Auth', auth: true, stateChanging: true,
        description: "Requires CSRF and recent browser proof. Eligibility and recovery handle are checked again after verification. Origin or credential restriction; browser_session_required, passkey_reauth_required or passkey_policy (403), passkey_unavailable (409), passkey_failed (400 or 403).",
        requestBody: jsonBody('#/components/schemas/PasskeyRegistrationRequest'),
        responses: { 200: { description: "Passkey registered" }, 400: { description: "Invalid credential or name" }, 401: { description: "Not signed in" }, 403: { description: "Origin, recent proof, account or policy refusal" }, 409: { description: "Passkeys unavailable" }, 500: { description: "Unexpected authentication failure" } },
      }),
    },
    '/api/v1/auth/passkeys/{id}': {
      delete: passkeyOp({ summary: "Remove your own passkey", tag: 'Auth', auth: true, stateChanging: true,
        params: [idParam()],
        description: "Requires CSRF and recent browser proof. Ends other browser sessions and native device credentials; keeps remaining passkeys. browser_session_required and passkey_reauth_required (403); passkey_unavailable (409).",
        responses: { 200: { description: "data.ok and data.ended (other sessions/devices ended)" }, 400: { description: "Path ID does not match the request schema" }, 401: { description: "Not signed in" }, 403: { description: "Origin, browser or recent proof refusal" }, 404: { description: "Passkey not found" }, 409: { description: "Passkeys unavailable" }, 500: { description: "Removal failed" } },
      }),
    },
    '/api/v1/auth/passkeys/login/options': {
      post: passkeyOp({ summary: "Begin username-less passkey sign-in", tag: 'Auth', auth: false, stateChanging: false,
        description: "Requires the configured BASE_URL Origin. Counts every response against a dedicated per-IP limit (at most 20/minute). Anonymous sessions and challenges expire after five minutes; clients can only evict their own anonymous challenges. passkey_unavailable (409), passkey_failed (400 or 403), passkey_policy (403).",
        requestBody: jsonBody('#/components/schemas/PasskeyOptionsRequest'),
        responses: { 200: { description: "Discoverable authentication options in data" }, 400: { description: "Cannot begin authentication" }, 403: { description: "Origin, device, token or native sign-in policy refusal" }, 409: { description: "Passkeys unavailable" }, 429: { description: "Too many requests, including successful options requests" }, 500: { description: "Unexpected authentication failure" } },
      }),
    },
    '/api/v1/auth/passkeys/login/verify': {
      post: passkeyOp({ summary: "Verify passkey sign-in", tag: 'Auth', auth: false, stateChanging: false,
        description: "Requires the configured BASE_URL Origin and single-use session-bound credential proof. Returns LoginResponse, also when two-factor authentication is enabled, if the passkey was added while it was enabled and the verified result confirms user verification: it then replaces the code. A passkey added before two-factor authentication was enabled returns TwoFactorChallengeResponse. passkey_failed (400 or 403), passkey_unavailable (409), passkey_policy and account_cannot_sign_in (403).",
        requestBody: jsonBody('#/components/schemas/PasskeyLoginRequest'),
        responses: { 200: { description: "Sign-in accepted or second factor required", content: {
          'application/json': { schema: { oneOf: [
            { $ref: '#/components/schemas/LoginResponse' },
            { $ref: '#/components/schemas/TwoFactorChallengeResponse' },
          ] } },
        } }, 400: { description: "Invalid or expired credential proof" }, 403: { description: "Origin, account or policy refusal" }, 409: { description: "Passkeys unavailable" }, 429: { description: "Too many attempts" }, 500: { description: "Unexpected authentication failure" } },
      }),
    },
  };
}

/** `/api/v1/auth/login` to `/api/v1/auth/logout-others`. */
function authSignInPaths() {
  return {
    '/api/v1/auth/login': {
      post: op({
        summary: 'Login with username and password',
        operationId: 'signInWithPassword',
        tag: 'Auth',
        auth: false,
        description: 'With two-factor authentication turned on, a right password opens no session yet: the response is `{ twoFactorRequired, recoveryAvailable }`, and POST /auth/2fa/verify completes the sign-in.',
        requestBody: jsonBody('#/components/schemas/LoginRequest'),
        responses: {
          200: {
            description: 'Authenticated user and CSRF token, or the request for a second factor',
            content: {
              'application/json': {
                schema: {
                  oneOf: [
                    { $ref: '#/components/schemas/LoginResponse' },
                    { $ref: '#/components/schemas/TwoFactorChallengeResponse' },
                  ],
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          429: TOO_MANY_ACCOUNT,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/2fa/verify': {
      post: op({
        summary: 'Complete sign-in with a second factor',
        operationId: 'verifySecondFactor',
        tag: 'Auth',
        auth: false,
        description: 'Second step after POST /auth/login answered with `twoFactorRequired`. '
          + 'Accepts either the six-digit TOTP code or one of the recovery codes; '
          + 'the response says which one was used. The pending sign-in expires after five minutes.',
        requestBody: jsonBody('#/components/schemas/TwoFactorVerifyRequest'),
        responses: {
          200: {
            description: 'Authenticated user and CSRF token',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/TwoFactorVerifyResponse' } } },
          },
          400: { description: 'The body does not match the documented schema, for example a code that is not text or longer than 64 characters (`reason: "validation"`)' },
          401: { description: 'Invalid code, or no pending sign-in' },
          403: { description: 'The account may no longer sign in, for example because it was deactivated in the meantime (`reason: "account_cannot_sign_in"`). No recovery code is spent.' },
          429: TOO_MANY_ACCOUNT,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/2fa': {
      get: op({
        summary: 'Two-factor state of the current user',
        tag: 'Auth',
        description: 'Returns `{ enabled, pending, recovery_remaining, required }`.',
      }),
    },
    '/api/v1/auth/2fa/setup': {
      post: op({
        summary: 'Begin two-factor setup',
        tag: 'Auth',
        stateChanging: true,
        description: 'Creates a TOTP secret and returns it as an otpauth URI plus an SVG QR code (data URL). '
          + 'Not active until confirmed via /auth/2fa/enable. Fails with 409 if two-factor is already enabled.',
        responses: {
          200: { description: 'Secret, otpauth URI and QR code' },
          403: { $ref: '#/components/responses/Forbidden' },
          409: { description: 'Two-factor authentication is already enabled' },
        },
      }),
    },
    '/api/v1/auth/2fa/enable': {
      post: op({
        summary: 'Confirm and activate two-factor authentication',
        tag: 'Auth',
        stateChanging: true,
        description: 'Confirms the pending setup with a code from the authenticator app and returns the '
          + 'recovery codes in plain text - the only time they are readable. All other sessions of this user are ended.',
        requestBody: jsonBody('#/components/schemas/TwoFactorCodeRequest'),
        responses: {
          200: { description: 'Recovery codes' },
          400: { description: `Invalid code, ${SCHEMA_REFUSAL}` },
          403: { $ref: '#/components/responses/Forbidden' },
          409: { description: 'No pending setup, or already enabled' },
          429: TOO_MANY,
        },
      }),
    },
    '/api/v1/auth/2fa/disable': {
      post: op({
        summary: 'Turn off two-factor authentication',
        tag: 'Auth',
        stateChanging: true,
        description: 'Requires a valid second factor (TOTP or recovery code), not the password: '
          + 'OIDC accounts have none, and against a hijacked session only the factor itself helps. '
          + 'Blocked with 403 while the household requires two-factor authentication. '
          + 'A body that does not match the documented schema is refused with 400 before that state is looked at.',
        requestBody: jsonBody('#/components/schemas/TwoFactorCodeRequest'),
        responses: {
          200: { description: 'New two-factor state' },
          400: { description: `Invalid code, ${SCHEMA_REFUSAL}` },
          429: TOO_MANY_ACCOUNT,
          403: { description: 'The household requires two-factor authentication' },
          409: { description: 'Two-factor authentication is not enabled' },
        },
      }),
    },
    '/api/v1/auth/2fa/recovery-codes': {
      post: op({
        summary: 'Replace the recovery codes',
        tag: 'Auth',
        stateChanging: true,
        description: 'Discards every existing recovery code, used or not, and returns a fresh set. '
          + 'Requires a valid second factor.',
        requestBody: jsonBody('#/components/schemas/TwoFactorCodeRequest'),
        responses: {
          200: { description: 'New recovery codes' },
          400: { description: `Invalid code, ${SCHEMA_REFUSAL}` },
          429: TOO_MANY_ACCOUNT,
          409: { description: 'Two-factor authentication is not enabled' },
        },
      }),
    },
    '/api/v1/auth/2fa/require': {
      put: op({
        summary: 'Require two-factor authentication household-wide (admin)',
        tag: 'Auth',
        admin: true,
        stateChanging: true,
        description: 'Blocks turning two-factor authentication off and shows a notice on every account '
          + 'page without one. Deliberately does not reject existing sessions: in a household where '
          + 'nobody has set it up yet, that would lock everyone out, including the admin. '
          + 'A separate route rather than a field on PUT /preferences, so the admin gate is middleware '
          + 'rather than a branch inside the handler. `required` is required and a boolean: '
          + 'true requires two-factor authentication household-wide, false lifts the requirement.',
        requestBody: { ...jsonBody('#/components/schemas/TwoFactorRequirementRequest'), required: true },
        responses: {
          200: { description: 'The requirement as it now stands' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/2fa/overview': {
      get: op({
        summary: 'Who in the household has two-factor authentication (admin)',
        tag: 'Auth',
        admin: true,
        description: 'Per member the plain yes/no state, plus whether the household requires it. '
          + 'Deliberately a separate endpoint from /auth/users, which every member may read.',
      }),
    },
    '/api/v1/auth/logout': {
      post: op({ summary: 'Logout current session', tag: 'Auth', stateChanging: true }),
    },
    '/api/v1/auth/logout-others': {
      post: op({
        summary: 'Sign out all other sessions',
        tag: 'Auth',
        stateChanging: true,
        description: 'Ends every browser session of the signed-in user except the calling one (#1354) and '
          + 'answers `{ ok: true, ended }` with the number of sessions ended. Only a browser session may call '
          + 'it: an API token or a wall display has no current session to keep and gets 403. API tokens and '
          + 'paired wall displays are not sessions and stay valid; revoke them under API tokens and Displays.',
        responses: {
          200: { description: 'Other sessions ended; `ended` is their number' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          429: { description: 'Too many requests' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}

/** `/api/v1/auth/oidc/config` to `/api/v1/auth/oidc/link/start`. */
function authOidcPaths() {
  return {
    '/api/v1/auth/oidc/config': {
      get: op({
        summary: 'Get sign-in availability',
        operationId: 'getSignInOptions',
        tag: 'Auth',
        auth: false,
        description: 'Public login-page bootstrap endpoint. Returns which ways in this server offers: '
          + 'whether OIDC is configured and enabled, and whether password login is allowed '
          + '(AUTH_ALLOW_PASSWORD_LOGIN, ignored unless OIDC is fully configured). The login page waits '
          + 'for this single answer before painting, so it never shows a form that then disappears. '
          + 'guest_password_login_enabled is true only where password login is off AND the household '
          + 'actually has split-expense guests, who are exempt from the switch (#847) because they are '
          + 'external people with no account in the household identity provider. It is one bit and says '
          + 'nothing about who or how many; where password login is open the question is moot and the '
          + 'field is false.',
        responses: {
          200: {
            description: 'The ways in this server offers',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OidcConfigResponse' } } },
          },
        },
      }),
    },
    '/api/v1/auth/oidc/start': {
      get: op({
        summary: 'Start OIDC login',
        tag: 'Auth',
        auth: false,
        description: 'Redirects the browser to the configured OIDC provider. State, nonce, and PKCE verifier are stored in the session.',
        params: [accepting({
          name: 'connect',
          in: 'query',
          description: 'Id of a connection request. The sign-in then ends at `/connect?request=<id>` instead of the start page, and the sign-in page keeps it as `connect` where the callback returns there. Anything else, or the parameter given twice, is ignored: the sign-in starts without it.',
          schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{16,64}$' },
        }, TEXT_OR_TEXTS)],
        responses: {
          302: { description: 'Redirect to OIDC provider' },
          404: { description: 'OIDC is not configured' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/oidc/callback': {
      get: op({
        summary: 'Handle OIDC callback',
        tag: 'Auth',
        auth: false,
        description: 'Consumes the OIDC callback, validates state/nonce/PKCE, creates or finds the linked user, establishes a session, and redirects back to the app. '
          + 'A sign-in started with `connect=<id>` redirects to /connect?request=<id>, and every /login address below carries `connect=<id>` as well. '
          + 'An identity without a linked account is matched by its verified email address against accounts not yet linked (split-expense guests excluded). '
          + 'It links only an account whose address nobody but an admin can have set: an account without a password (SSO-only) or an admin account. '
          + 'Two or more matching accounts redirect to /login?error=oidc_email_ambiguous; a single matching member account that has a password redirects to /login?error=oidc_link_required, and that member links SSO while signed in (POST /api/v1/auth/oidc/link/start). '
          + 'Neither case creates or links an account, whatever OIDC_ALLOW_SIGNUP says. '
          + 'With OIDC_ALLOW_SIGNUP=false an identity that matches no existing account is redirected to /login?error=oidc_signup_disabled instead of being provisioned. '
          + 'Before setup (no account exists yet) no account is provisioned either, and the callback redirects to /setup, so the first account stays the administrator created there. '
          + 'A link run started while signed in (POST /api/v1/auth/oidc/link/start) redirects to /settings/personal/account?oidc_linked=1, or on refusal to /settings/personal/account?oidc_link_error=<reason>: `user_gone` (the account no longer exists or can no longer sign in), `already_linked` (the account is linked to another identity), `sub_taken` (the identity is linked to another account).',
        responses: {
          302: { description: 'Redirect to app or login error page' },
        },
      }),
    },
    '/api/v1/auth/oidc/link': {
      get: op({
        summary: 'Get OIDC link status of the current account',
        tag: 'Auth',
        description: 'Whether OIDC is configured, whether this account is linked, which provider it is linked to, and whether the link may be removed. Removal is refused while the link is the only way into the account (an account created through SSO carries no password).',
      }),
      delete: op({
        summary: 'Remove the OIDC link of the current account',
        description: 'Also ends the other browser sessions and the signed-in devices of the account. The current session stays.',
        tag: 'Auth',
        stateChanging: true,
        responses: {
          200: { description: 'The link is removed' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'The account no longer exists' },
          409: { description: 'Not linked, or the account has no password and would lose its only way in' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/oidc/link/start': {
      post: op({
        summary: 'Start linking an OIDC account to the current account',
        tag: 'Auth',
        stateChanging: true,
        description: 'Returns the provider authorization URL for the browser to follow. Deliberately a POST with CSRF protection: as a plain link, a forged request could attach an attacker-owned identity to the signed-in session. Only a browser session can start it, not an API token.',
        responses: {
          200: { description: 'Authorization URL to follow' },
          404: { description: 'OIDC is not configured' },
          409: { description: 'Account is already linked' },
        },
      }),
    },
  };
}

/** `/api/v1/auth/setup` to `/api/v1/auth/reset-password/check`. */
function authSetupAndResetPaths() {
  return {
    '/api/v1/auth/setup': {
      post: op({
        summary: 'Initial setup: create first admin',
        tag: 'Auth',
        auth: false,
        requestBody: jsonBody('#/components/schemas/SetupRequest'),
        description: 'Unknown body fields are ignored. `language` and `timezone` are optional; servers before they were added ignore them as well. '
          + 'A rejected `timezone` answers 400 with `reason: "invalid_timezone"`, so a client can retry without the field; other validation errors carry no `reason`. '
          + 'Every failed request counts against the login rate limit. '
          + 'Once an account exists the route answers 403 (`reason: "setup_completed"`), or 404 when NODE_ENV is production, whatever the body - also before the body is checked.',
        responses: {
          201: { description: 'Admin user created' },
          400: { $ref: '#/components/responses/BadRequest' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'Setup has already been completed (NODE_ENV production)' },
          409: { description: 'Username already taken' },
          429: TOO_MANY,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/forgot-password': {
      post: op({
        summary: 'Request a password-reset link',
        description: 'Always responds 200 with a generic body to prevent account enumeration. '
          + 'A reset email is sent only when the account exists, has a linked email, SMTP is configured, and BASE_URL is set. '
          + 'The response is sent before the account is looked up; the lookup and the email run afterwards in the background, so the response time does not reveal whether the account exists. '
          + 'An email address matches regardless of surrounding whitespace and capitalisation; if it belongs to more than one account, no email is sent (guests of shared expenses do not count towards that), so such accounts reset by username.',
        tag: 'Auth',
        auth: false,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['identifier'],
                properties: { identifier: { type: 'string', description: 'Username or email address.' } },
              },
            },
          },
        },
        responses: {
          200: { description: 'Generic acknowledgement (sent regardless of whether the account exists).' },
          400: { description: 'The body does not match the documented schema (`reason: "validation"`): `identifier` missing or not text. The answer depends on the shape of the request only, never on an account.' },
          429: TOO_MANY,
        },
      }),
    },
    '/api/v1/auth/reset-password': {
      post: op({
        summary: 'Set a new password using a reset token',
        tag: 'Auth',
        auth: false,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token', 'password'],
                properties: {
                  token: { type: 'string' },
                  password: { type: 'string', maxLength: PASSWORD_MAX, description: 'At least 8 characters after Unicode normalization (NFC).' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Password updated.' },
          400: { $ref: '#/components/responses/BadRequest' },
          429: TOO_MANY,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/reset-password/check': {
      post: op({
        summary: 'Check a password-reset token without using it',
        tag: 'Auth',
        auth: false,
        description: 'Public bootstrap endpoint for the /reset-password page. Shares the rate limit of POST /reset-password and never consumes the token. Unknown, expired and already used tokens, and tokens of an account that can no longer reset its password, all return valid: false, so the endpoint reveals nothing beyond whether the token can still be used. The token travels in the body, not the URL, so it stays out of access logs.',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token'],
                properties: { token: { type: 'string' } },
              },
            },
          },
        },
        responses: {
          200: {
            description: 'Whether the token can still set a new password.',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    data: {
                      type: 'object',
                      properties: { valid: { type: 'boolean' } },
                    },
                  },
                },
              },
            },
          },
          400: { description: 'The body does not match the documented schema (`reason: "validation"`): `token` missing or not text. The answer depends on the shape of the request only, never on a token or an account.' },
          429: TOO_MANY,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}

/** `/api/v1/auth/invites` to `/api/v1/auth/invites/accept`. */
function authInvitePaths() {
  return {
    '/api/v1/auth/invites': {
      get: op({
        summary: 'List pending invitations',
        tag: 'Auth',
        admin: true,
        description: 'Returns invitations that are still open: neither accepted, nor revoked, nor expired. Token hashes are never included.',
        responses: {
          200: {
            description: 'Pending invitations',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/InvitesResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      post: op({
        summary: 'Create an invitation',
        tag: 'Auth',
        admin: true,
        stateChanging: true,
        description: 'Creates an invite link so a new member can set their own password. Role and family role are fixed here and are taken from the invitation when it is accepted.',
        requestBody: { ...jsonBody('#/components/schemas/InviteCreateRequest'), required: false },
        responses: {
          201: {
            description: 'Invitation created. The plaintext token is returned only once.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/InviteCreateResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          409: { description: 'Username already taken' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/invites/{id}': {
      delete: op({
        summary: 'Revoke an invitation',
        tag: 'Auth',
        admin: true,
        stateChanging: true,
        description: 'Revokes a pending invitation. The row is kept as a record of who invited whom; only invitations that are still open can be revoked.',
        params: [idParam('id', 'Invite ID')],
        responses: {
          200: { description: 'Invitation revoked.' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'No pending invitation with this ID' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/invites/preview': {
      get: op({
        summary: 'Preview an invitation',
        tag: 'Auth',
        auth: false,
        description: 'Public bootstrap endpoint for the /join page. Rate-limited. Unknown, expired, accepted, and revoked tokens all return valid: false rather than an error, so the endpoint reveals nothing beyond whether the token can still be used.',
        params: [{
          name: 'token',
          in: 'query',
          required: true,
          description: 'Plaintext invite token from the invitation link.',
          schema: { type: 'string' },
        }],
        responses: {
          200: {
            description: 'Invitation state plus the names it pre-assigns.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/InvitePreviewResponse' } } },
          },
          400: { description: '`token` is missing, given twice or not text (`reason: "validation"`). The answer depends on the shape of the request only, never on an invitation.' },
          429: TOO_MANY,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/invites/accept': {
      post: op({
        summary: 'Accept an invitation and create the account',
        tag: 'Auth',
        auth: false,
        description: 'Public endpoint, rate-limited, no CSRF: the token is the secret. Role and family role come from the invitation and cannot be raised through the request body. A new account with `family_role: child` that is not an administrator starts with the child defaults as member overrides: `budget` none, `housekeeping` and `waste` read, the capabilities `health_use_fasting`, `housekeeping_view_amounts`, `calendar_edit_others`, `notes_edit_others`, `inventory_edit_others`, `inventory_view_prices` and `tasks_reorder_family` none - only where the role profile is not already stricter - and `ai_connect` none in every case. Existing accounts and a later change of the family role keep their rights. No session is established; the client redirects to the login page.',
        requestBody: jsonBody('#/components/schemas/InviteAcceptRequest'),
        responses: {
          201: { description: 'Account created.' },
          400: { $ref: '#/components/responses/BadRequest' },
          409: { description: 'Username already taken' },
          429: TOO_MANY,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}

/** `/api/v1/auth/me` to `/api/v1/auth/me/avatar/gravatar`. */
function authOwnAccountPaths() {
  return {
    '/api/v1/auth/me': {
      get: op({
        summary: 'Get current authenticated user',
        operationId: 'getCurrentUser',
        tag: 'Auth',
        responses: {
          200: {
            description: 'Current user',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/MeResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/me/sign-in-changes': {
      get: {
        ...passkeyOp({
          summary: 'Read your recent sign-in method changes', tag: 'Auth', auth: true, stateChanging: false,
          description: 'The last 50 changes of the signed-in account, newest first. Requires a browser session.',
          responses: {
            200: { description: 'Recent changes', content: {
              'application/json': { schema: { $ref: '#/components/schemas/SignInChangesResponse' } },
            } },
            401: { $ref: '#/components/responses/Unauthorized' },
            403: { $ref: '#/components/responses/Forbidden' },
          },
        }),
        security: [{ cookieAuth: [] }],
      },
    },
    '/api/v1/auth/onboarding-seen': {
      post: op({
        summary: 'Mark the onboarding walkthrough as seen',
        tag: 'Auth',
        stateChanging: true,
        description: 'Records the current onboarding version on the calling account, so the '
          + 'walkthrough does not reappear on another device or in a private window. Affects only '
          + 'the calling account and takes no body.',
      }),
    },
    '/api/v1/auth/changelog-seen': {
      post: op({
        summary: 'Mark the changelog as seen by the calling account',
        tag: 'Auth',
        stateChanging: true,
        requestBody: { ...jsonBody('#/components/schemas/ChangelogSeenRequest'), required: false },
        description: 'Records two marks on the calling account: the INSTALLED version, taken from '
          + 'the server rather than the body because a client could claim the wrong one, and the '
          + 'last known PUBLISHED version from the optional `{ latest }` body. They answer different '
          + 'questions - what changed in this installation since the last look, and whether '
          + 'something newer exists at all. An absent `latest` leaves the stored value alone rather '
          + 'than clearing it. Affects only the calling account.',
      }),
    },
    '/api/v1/auth/me/password': {
      patch: op({
        summary: 'Change current user password',
        tag: 'Auth',
        description: 'A wrong `current_password` is answered with 400 and `reason: wrong_password`, not 401: the session stays valid, and a 401 from this API always means that it is not.',
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/PasswordChangeRequest'),
        responses: {
          200: { description: 'Password changed; the other sessions and signed-in devices of the account are ended, the calling one stays.' },
          400: { description: `A wrong \`current_password\` (\`reason: "wrong_password"\`), a new password shorter than 8 characters, ${SCHEMA_REFUSAL}` },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          429: { description: 'Too many attempts with a wrong `current_password` for this account; free again after 15 minutes at the latest' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/me/profile': {
      patch: op({
        summary: 'Update current user profile',
        tag: 'Auth',
        description: 'An address that already belongs to another account (primary or additional address, compared without surrounding whitespace and ASCII letter case; guests of shared expenses do not count) is refused with 409 and `reason: "email_in_use"` when the caller is not an admin. Only newly introduced addresses are checked, so saving an unchanged address stays possible.',
        stateChanging: true,
        requestBody: { ...jsonBody('#/components/schemas/ProfileUpdateRequest'), required: false },
        responses: {
          200: { description: 'Successful response' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          409: { description: 'The email address already belongs to another account (`reason: "email_in_use"`)' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/me/avatar/gravatar': {
      post: op({
        summary: 'Fetch the Gravatar for the calling account once and store it as the profile picture',
        tag: 'Auth',
        stateChanging: true,
        requestBody: {
          required: false,
          description: 'Optional. The settings page sends the address its hint showed.',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  email: {
                    type: 'string',
                    description: 'The address the page showed; a mismatch answers 409 gravatar_stale',
                  },
                },
              },
            },
          },
        },
        description: 'A one-shot import, not a live provider: the server hashes the account\'s stored email address '
          + '(SHA-256 of the trimmed, ASCII-lowercased address), fetches the picture from the configured Gravatar base '
          + 'URL once (HTTPS only, at most five redirects, private network targets refused, 8 s timeout, at most 512 KiB '
          + 'of PNG, JPEG or WebP whose bytes match the declared type) and stores it exactly like an upload through '
          + '`PATCH /api/v1/auth/me/profile`: into `avatar_data`, mirrored to the account\'s birthday photo. Nothing is '
          + 'fetched again later; a later upload overwrites the import and a later import overwrites the upload. Off '
          + 'unless the operator sets `GRAVATAR_BASE_URL` (nothing is sent while it is unset; `GET /api/v1/auth/me` '
          + 'reports `gravatarAvailable`). Self only and household members only; a paired wall display is refused like '
          + 'every other account write. If the picture, the address or the account changes while the fetch runs, nothing '
          + 'is stored (409). Only the hash, the server\'s IP and its User-Agent reach the service, never the address. '
          + 'Limited to 10 calls per account per 10 minutes.',
        responses: {
          200: {
            description: 'The picture was stored; the updated account',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { data: { $ref: '#/components/schemas/User' } },
                },
              },
            },
          },
          400: { description: `The account has no single stored email address (\`reason: "no_email"\`), ${SCHEMA_REFUSAL}: an \`email\` that is not text is refused before the import is looked at` },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { description: 'The account is not a household member, e.g. a split-expense guest (`reason: "not_a_household_member"`); nothing is fetched. A paired wall display gets `reason: "display_account"`' },
          404: { description: 'The feature is not configured: `GRAVATAR_BASE_URL` is unset or empty (`reason: "gravatar_disabled"`), or the service has no picture for the address (`reason: "gravatar_not_found"`)' },
          409: { description: 'The `email` sent does not match the stored address (refused before anything is fetched), or the picture, the stored address or the account changed while the picture was being fetched; nothing was stored (`reason: "gravatar_stale"`)' },
          413: { description: 'The picture exceeds 512 KiB (`reason: "gravatar_too_large"`)' },
          415: { description: 'The response is not a PNG, JPEG or WebP image, by type or by content (`reason: "gravatar_not_image"`)' },
          429: { description: 'More than 10 calls in 10 minutes for this account (`reason: "gravatar_rate_limited"`)' },
          500: { $ref: '#/components/responses/InternalServerError' },
          502: { description: 'The service could not be reached: timeout, DNS, a target refused by the SSRF guard, or a non-2xx answer other than 404 (`reason: "gravatar_unreachable"`)' },
        },
      }),
    },
  };
}

/** `/api/v1/auth/users` to `/api/v1/auth/users/{id}`. */
function authUserPaths() {
  return {
    '/api/v1/auth/users': {
      get: op({
        summary: 'List family users',
        tag: 'Auth',
        description: 'Lists every account except wall displays: user administration, and the way clients name a person a record already stores. '
          + 'It is not a picker source: pickers read `GET /api/v1/family/members`. '
          + '`phone`, `email` and `birth_date` follow the read rights to contacts and calendar, as there. '
          + 'A deactivated account (see `DELETE /api/v1/auth/users/{id}`) stays in this list, sorted after the active ones, '
          + 'with `deactivated_at` set to the moment it was deactivated; the field is `null` for an active account. '
          + 'Within the active and within the deactivated accounts the list follows the household member order (see `GET /api/v1/family/members`): '
          + '`sort_order` is the position of a household member, `null` for an unplaced member and for every account that is no household member; `is_household_member` tells the two apart. '
          + 'Administrators additionally get sso_only per member; how someone else signs in is not a detail every '
          + 'member needs, for the same reason the 2FA overview is a separate admin endpoint.',
      }),
      post: op({
        summary: 'Create user',
        tag: 'Auth',
        description: 'A new account with `family_role: child` that is not an administrator starts with the child defaults as member overrides: `budget` none, `housekeeping` and `waste` read, the capabilities `health_use_fasting`, `housekeeping_view_amounts`, `calendar_edit_others`, `notes_edit_others`, `inventory_edit_others`, `inventory_view_prices` and `tasks_reorder_family` none - only where the role profile is not already stricter - and `ai_connect` none in every case. Existing accounts and a later change of the family role keep their rights.',
        admin: true,
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/UserCreateRequest'),
        responses: {
          201: { description: 'User created' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          409: { description: 'Username already taken' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/users/{id}': {
      patch: op({
        summary: 'Update user',
        tag: 'Auth',
        admin: true,
        stateChanging: true,
        params: [idParam('id', 'User ID')],
        requestBody: { ...jsonBody('#/components/schemas/UserUpdateRequest'), required: false },
        responses: {
          200: { description: 'User updated' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'No member with this ID (`reason: "members_member_not_found"`)' },
          409: { description: 'Username already taken' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      delete: op({
        summary: 'Remove user (deactivate or delete)',
        description: 'Removes an account. What that means depends on what the account leaves behind. '
          + 'An account with traces in shared data is DEACTIVATED: the row stays, so records keep their author, assignee and balances, '
          + 'and the answer carries `outcome: "deactivated"`. A trace is any row that references the account outside its own private data, '
          + 'for example a task, event, note or document it created, an assignment, a shared expense it paid, took part in or recorded, a quick link, or reward points. '
          + 'An account without traces is deleted as before (`outcome: "deleted"`), together with its private data. '
          + 'Deactivating ends every way in at once and in one transaction: sessions are ended, API tokens acting as the account or issued by it are revoked, open invitations and display pairing codes it created stop working, '
          + 'calendar feed addresses stop working, password and SSO sign-in are refused, pending password reset links are dropped, '
          + 'and push subscriptions, personal notification channels and pending reminders are removed. The role falls back to member. '
          + 'Private data of the account (health, cycle, private notes, shift plans, its contact card and birthday) is kept. '
          + 'A deactivated account is no household member any more: it is missing from `GET /api/v1/family/members` and cannot be newly chosen as assignee, attendee or group member, '
          + 'while references already stored stay valid. `traces` lists the referencing columns with their row counts. '
          + 'Refused with 400 and a `reason`: `own_account` (the caller\'s own account), `last_admin`, `last_sso_admin`. '
          + 'Wall displays are managed under `/api/v1/displays` and answer 404 here.',
        tag: 'Auth',
        admin: true,
        stateChanging: true,
        params: [idParam('id', 'User ID')],
        responses: {
          200: {
            description: 'Account deactivated or deleted',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['ok', 'outcome', 'traces'],
                  properties: {
                    ok: { type: 'boolean', enum: [true] },
                    outcome: { type: 'string', enum: ['deactivated', 'deleted'] },
                    open_tasks: {
                      type: 'array',
                      description: 'Only after deactivating: the open tasks still assigned to the account that the caller can see, so they can be handed over - not just how many.',
                      items: {
                        type: 'object',
                        required: ['id', 'title'],
                        properties: {
                          id: { type: 'integer' },
                          title: { type: 'string' },
                        },
                      },
                    },
                    traces: {
                      type: 'array',
                      description: 'Columns that reference the account from shared data. Empty when the account was deleted.',
                      items: {
                        type: 'object',
                        required: ['table', 'column', 'rows'],
                        properties: {
                          table: { type: 'string' },
                          column: { type: 'string' },
                          rows: { type: 'integer', minimum: 1 },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'User not found' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/users/{id}/reactivate': {
      post: op({
        summary: 'Reactivate a deactivated user',
        operationId: 'reactivateUser',
        description: 'Brings a deactivated account back as a member and keeps `role: "member"` (even if the account was formerly an administrator). '
          + 'Nothing that deactivation ended is restored automatically: sessions, API tokens, feed addresses, recovery codes, '
          + 'push subscriptions, personal notification channels, unsent reminders, open invitations, pairing codes, personal DMS tokens, '
          + 'outgoing health care grants, and paused pocket-money plans stay as they are, and cancelled money requests stay cancelled. '
          + 'Incoming care grants where others care for this person remain in place. Existing sign-in credentials (password hash, '
          + 'passkeys, authenticator secret, and SSO binding) were kept on deactivation and work again right away; an administrator can reset the password '
          + 'afterwards via `PATCH /api/v1/auth/users/{id}`. Wall displays are managed under `/api/v1/displays` and answer 404 here.',
        tag: 'Auth',
        admin: true,
        stateChanging: true,
        params: [idParam('id', 'User ID')],
        responses: {
          200: {
            description: 'Account reactivated',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    user: { $ref: '#/components/schemas/User' },
                  },
                },
              },
            },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'No member with this ID (`reason: "members_member_not_found"`)' },
          409: { description: 'The account is already active (`reason: "account_already_active"`)' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}

/** `/api/v1/auth/devices` to `/api/v1/auth/users/{id}/devices/sign-out`. */
function authDevicePaths() {
  return {
    '/api/v1/auth/devices': {
      get: op({
        summary: 'List your signed-in devices',
        operationId: 'listSignedInDevices',
        description: 'The caller\'s own devices that still count. No administrator can read another member\'s list. The device credential is never returned here.',
        tag: 'Auth',
        responses: {
          200: {
            description: 'The caller\'s signed-in devices',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SignedInDeviceList' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      post: op({
        summary: 'Add a signed-in device',
        operationId: 'addSignedInDevice',
        description: 'Exchanges a sign-in for a device credential, the bearer a native client uses from then on. A device acts as the person, with less reach than a browser session: an administrator is an ordinary member on it, and of `/api/v1/auth` it reaches only `GET /me`, `GET /users`, `GET /oidc/config`, `POST /logout`, `GET /devices` and `DELETE /devices/{id}`; anything else answers 403 with `reason: device_credential`. It ends after 90 days without use, and with everything that ends a session. The same `device_id` replaces the earlier credential. Only from a sign-in: an API token gets 403 (`reason: session_required`) whatever the body.',
        tag: 'Auth',
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/SignedInDeviceCreateRequest'),
        responses: {
          201: {
            description: 'Device added. The plaintext credential is returned only once.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SignedInDeviceCreateResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          403: { $ref: '#/components/responses/Forbidden' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/devices/pair': {
      post: op({
        summary: 'Create a pairing code',
        description: 'Creates a short code that signs a device in as the caller, for a household without passwords or a person who prefers not to type one. The code holds for five minutes and once, and a new code ends the previous one. The same code comes back three ways: plain to type, as a `yuvomi://pair` link for this device and as a QR code of that link for a second device. Only from a browser session: an API token gets 403 (`reason: session_required`) whatever the body.',
        tag: 'Auth',
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/DevicePairingRequest'),
        responses: {
          201: {
            description: 'Code created. It is returned only once.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DevicePairingResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/devices/pair/redeem': {
      post: op({
        summary: 'Redeem a pairing code',
        operationId: 'redeemPairingCode',
        description: 'Exchanges a pairing code for a device credential. Public, the code is the proof. Send no `Authorization` header: a valid device credential is refused here. Unknown, expired and used codes answer alike, and so does the code of an account that can no longer have a device. Attempts are limited.',
        tag: 'Auth',
        auth: false,
        requestBody: jsonBody('#/components/schemas/DevicePairingRedeemRequest'),
        responses: {
          201: {
            description: 'Device added. The plaintext credential is returned only once.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SignedInDeviceCreateResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          403: { $ref: '#/components/responses/Forbidden' },
          429: { description: 'Too many attempts' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/devices/current': {
      delete: op({
        summary: 'Sign this device out',
        operationId: 'signOutCurrentDevice',
        description: 'Ends the device credential that made the request.',
        tag: 'Auth',
        stateChanging: true,
        responses: {
          200: {
            description: 'The credential no longer works',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OkResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/devices/{id}': {
      delete: op({
        summary: 'Sign out one of your devices',
        operationId: 'signOutDevice',
        description: 'Answers 404 for a device that does not exist and for one that belongs to somebody else.',
        tag: 'Auth',
        params: [idParam()],
        stateChanging: true,
        responses: {
          200: {
            description: 'The device no longer works',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/OkResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'No such device of the caller' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/users/{id}/devices/sign-out': {
      post: op({
        summary: 'Sign a member out of all devices',
        description: 'Ends the member\'s signed-in devices and browser sessions, for example after a lost phone in a household without passwords. The answer says nothing about what ended: how many devices somebody has stays their own. Integration tokens stay. Calendar feeds that are on get a new address, so subscriptions have to be set up again. An administrator signing out themselves keeps the current session.',
        tag: 'Auth',
        admin: true,
        params: [idParam('id', 'User ID')],
        stateChanging: true,
        responses: {
          200: { description: 'The member is signed out everywhere' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          404: { description: 'No account with this ID' },
          429: TOO_MANY,
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}

/** `/api/v1/auth/api-tokens` to `/api/v1/auth/api-tokens/{id}/remove`. */
function authApiTokenPaths() {
  return {
    '/api/v1/auth/api-tokens': {
      get: op({ summary: 'List API tokens', tag: 'Auth', admin: true }),
      post: op({
        summary: 'Create API token',
        description: 'Needs a signed-in browser session, not a token. Creates a credential whose creator remains the audit owner. An administrator may select a non-guest family member as its subject; token requests then use that member identity and permissions.',
        tag: 'Auth',
        admin: true,
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/ApiTokenCreateRequest'),
        responses: {
          201: {
            description: 'API token created. The plaintext token is returned only once.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiTokenCreateResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/api-tokens/{id}': {
      delete: op({
        summary: 'Revoke API token',
        tag: 'Auth',
        admin: true,
        stateChanging: true,
        description: 'Sets `revoked_at` and keeps the row, so the revocation stays on record. To drop the row of a token that no longer works, use `POST /api/v1/auth/api-tokens/{id}/remove`.',
        params: [idParam('id', 'API token ID')],
        responses: {
          200: { description: 'The token is revoked (also when it was revoked before)' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          404: { description: 'No API token with this ID' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/auth/api-tokens/{id}/remove': {
      post: op({
        summary: 'Remove a revoked or expired API token',
        tag: 'Auth',
        admin: true,
        stateChanging: true,
        description: 'Deletes the row of a token that is revoked or past its expiry. This cannot be undone. A token that still works is refused with 409 and `reason: "api_token_active"`: revoke it first (`DELETE /api/v1/auth/api-tokens/{id}`), which ends the access and keeps the moment on record.',
        params: [idParam('id', 'API token ID')],
        responses: {
          200: { description: 'The token row was removed' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          404: { description: 'No API token with this ID' },
          409: { description: 'The token is still active. The response body reason is `api_token_active`.' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}

export function authPaths() {
  return withCaseReasons('auth', CASE_REASONS, {
    ...authPasskeyPaths(),
    ...authSignInPaths(),
    ...authOidcPaths(),
    ...authSetupAndResetPaths(),
    ...authInvitePaths(),
    ...authOwnAccountPaths(),
    ...authUserPaths(),
    ...authDevicePaths(),
    ...authApiTokenPaths(),
  });
}

// #2267: die Gruende, die die Anmelde- und Kontorouten neben `error` senden.
const INVALID_CODE = '`invalid_code` (400, the code is wrong or expired)';
const NOT_ENABLED = '`not_enabled` (409, two-factor authentication is not turned on)';
const HA_REASONS = '`members_ha_user_id_invalid` (400, a Home Assistant user ID is 32 hexadecimal characters), '
  + '`members_ha_user_id_taken` (409, this Home Assistant user is already bound to another member)';
const DEACTIVATED_SUBJECT = '`account_deactivated` (400, the chosen account is deactivated)';
const USERNAME_INVALID = '`members_username_invalid` (400, 3-64 letters, numbers, dots, hyphens or underscores)';
const USERNAME_TAKEN = '`members_username_taken` (409, another account has this username)';
const SSO_ONLY_REASONS = '`members_sso_email_required` (400, an account without a password needs an email address), '
  + '`members_sso_email_ambiguous` (400, that email address already belongs to another member)';
/** @param {string} when */
const APPOINTS = (when) => `\`browser_session_required\` (403, ${when} needs a signed-in browser session, an API token is refused; a field sent back unchanged is no change)`;
const ADMIN_SIGN_IN = 'changing the password, SSO only, the Home Assistant binding or the email address of an administrator';
const CASE_REASONS = {
  '/api/v1/auth/me/password': { patch: '`browser_session_required` (403, an administrator changes the own password only in a signed-in browser session, an API token is refused)' },
  '/api/v1/auth/me/profile': { patch: APPOINTS('changing the email address of an administrator') },
  '/api/v1/auth/me/sign-in-changes': { get: '`browser_session_required` (403, only a signed-in browser session can read sign-in changes)' },
  '/api/v1/auth/login': {
    post: '`account_cannot_sign_in` (403, the account is deactivated or may not sign in), `password_login_disabled` (403, password login is turned off for this instance), `json_required` (403, a browser sent a form; it signs in with JSON)',
  },
  '/api/v1/auth/2fa/enable': { post: `${INVALID_CODE}, `
    + '`browser_session_required` (403, only a signed-in browser session can set up two-factor authentication, not an API token), '
    + '`no_pending_setup` (409, no setup was started), `already_enabled` (409, two-factor authentication is already turned on)' },
  // #1909: was die Anmeldeseite und das Konto-Blatt unterscheiden.
  '/api/v1/auth/2fa/verify': { post: '`two_factor_no_pending_sign_in` (401, no sign-in is waiting for a code, or it has expired), `account_cannot_sign_in` (403, the account is deactivated or may not sign in)' },
  '/api/v1/auth/2fa/setup': { post: '`browser_session_required` (403, only a signed-in browser session can set up two-factor authentication, not an API token), `already_enabled` (409, two-factor authentication is already turned on)' },
  '/api/v1/auth/oidc/link/start': { post: '`browser_session_required` (403, only a signed-in browser session can link), `oidc_not_configured` (404, SSO is not set up on this instance), `oidc_already_linked` (409, the account is already linked)' },
  '/api/v1/auth/oidc/link': { delete: '`browser_session_required` (403, an administrator removes the own link only in a signed-in browser session, an API token is refused), `oidc_not_linked` (409, the account is not linked), `oidc_password_required` (409, the account has no password, so the link is its only way in), `last_sso_admin` (409, the last administrator linked to SSO cannot unlink while password login is off)' },
  '/api/v1/auth/2fa/disable': { post: `${INVALID_CODE}, ${NOT_ENABLED}` },
  '/api/v1/auth/2fa/recovery-codes': { post: `${INVALID_CODE}, ${NOT_ENABLED}` },
  '/api/v1/auth/logout-others': { post: '`browser_session_required` (403, only a signed-in browser session can sign out the other sessions, not an API token)' },
  '/api/v1/auth/setup': { post: '`setup_completed` (403, setup has already been completed)' },
  // #1909: was ein Admin beim Anlegen, Bearbeiten und Einladen eines Mitglieds erreicht.
  '/api/v1/auth/invites': { post: `${USERNAME_INVALID}, ${USERNAME_TAKEN}, ${APPOINTS('inviting an administrator')}` },
  '/api/v1/auth/users': { post: `${USERNAME_INVALID}, ${USERNAME_TAKEN}, ${SSO_ONLY_REASONS}, ${HA_REASONS}, ${APPOINTS('creating an administrator')}` },
  '/api/v1/auth/users/{id}': {
    patch: `${APPOINTS(`making a member an administrator, or ${ADMIN_SIGN_IN},`)}, `
      + '`account_deactivated` (400, a deactivated account cannot become an administrator), '
      + '`members_member_not_found` (404, the member no longer exists), '
      + `${USERNAME_INVALID}, ${USERNAME_TAKEN}, ${SSO_ONLY_REASONS}, ${HA_REASONS}, `
      + '`members_ha_unlink_no_password` (400, removing the Home Assistant binding would leave an account without a '
      + 'password with no way in), '
      + '`last_admin` (400, at least one system admin must remain), '
      + '`last_sso_admin` (400, the last administrator linked to SSO cannot be demoted, or lose its Home Assistant '
      + 'binding, while password login is off)',
  },
  // #1909: dazu, was das Formular der Seite API-Zugriff erreicht.
  '/api/v1/auth/api-tokens': {
    post: `${DEACTIVATED_SUBJECT}, `
      + '`api_tokens_name_required` (400, the name is empty), '
      + '`api_tokens_name_too_long` (400, the name is longer than 100 characters), '
      + '`api_tokens_expiry_past` (400, `expires_at` is not in the future), '
      + '`api_tokens_subject_unknown` (400, there is no account with `subject_user_id`, for example because it was deleted meanwhile)',
  },
  '/api/v1/auth/devices': {
    get: '`session_required` (403, an API token cannot read a person\'s devices)',
    post: '`device_credential` (403, a device cannot add another device), `session_required` (403, an API token cannot add a device), `not_a_household_member` (403, the account is no household member)',
  },
  '/api/v1/auth/devices/pair': {
    post: '`device_credential` (403, a device cannot create a pairing code), `session_required` (403, an API token cannot create one), `not_a_household_member` (403, the account is no household member)',
  },
  '/api/v1/auth/devices/pair/redeem': {
    post: '`invalid_pairing_code` (400, the code is unknown, expired, used, or its account can no longer have a device), `device_credential` (403, the request carried a valid device credential)',
  },
  '/api/v1/auth/devices/{id}': { delete: '`session_required` (403, an API token cannot manage a person\'s devices)' },
  '/api/v1/auth/devices/current': { delete: '`device_credential_required` (403, only a signed-in device can sign itself out here)' },
  '/api/v1/auth/users/{id}/reactivate': {
    post: '`members_member_not_found` (404, the member no longer exists), '
      + '`account_already_active` (409, the account is already active)',
  },
  '/api/v1/auth/users/{id}/devices/sign-out': { post: '`browser_session_required` (403, only a signed-in browser session can do this)' },
};
