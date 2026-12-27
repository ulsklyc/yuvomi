/**
 * Golden master page: the sign-in page (test/test-page-golden.js runs it)
 * Purpose: the states public/pages/login/index.ts draws before the session, signed out
 *          (role `anonymous`, R4 of the Phase 4 rest: the page moves to TypeScript and
 *          lit-html, every state here stays byte for byte).
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 52;

/**
 * `/version` with a fixed number: the real one is package.json's and would move the
 * masters on every release. Password reset off, as on a server without mail.
 */
const VERSION = { version: '1.0.0', app_name: 'Yuvomi', setup_required: false, password_reset_enabled: false };
/** @returns {[string, string, unknown, number]} */
const version = (/** @type {Record<string, unknown>} */ extra = {}) => ['GET', '/api/v1/version', { ...VERSION, ...extra }, 200];
/** @returns {[string, string, unknown, number]} */
const oidc = (/** @type {Record<string, unknown>} */ body) => ['GET', '/api/v1/auth/oidc/config', body, 200];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/login/index.js',
  // The router loads the one sheet of the routes before the sign-in (AUTH_STYLE).
  style: '/styles/auth.css',
  // No module of its own: the router marks nothing read-only on /login.
  navModule: null,
  states: {
    // The server of the seed has no SSO: the password form alone.
    'anonymous': { role: 'anonymous', stubs: [version()] },
    'anonymous-mobile': { role: 'anonymous', device: 'mobile', stubs: [version()] },
    'anonymous-tablet': { role: 'anonymous', device: 'tablet', stubs: [version()] },
    // "Passwort vergessen?" only where the server can send the mail.
    'reset-offered': { role: 'anonymous', stubs: [version({ password_reset_enabled: true })] },
    // SSO beside the password form, and with Home Assistant behind it.
    'sso': { role: 'anonymous', stubs: [version(), oidc({ enabled: true, provider: 'generic', password_login_enabled: true })] },
    'sso-homeassistant': { role: 'anonymous', stubs: [version(), oidc({ enabled: true, provider: 'homeassistant', password_login_enabled: true })] },
    // SSO as the only way in (#847), and with the guests of split expenses (#962).
    'sso-only': { role: 'anonymous', stubs: [version(), oidc({ enabled: true, provider: 'generic', password_login_enabled: false })] },
    'sso-only-guest': {
      role: 'anonymous',
      stubs: [version(), oidc({ enabled: true, provider: 'generic', password_login_enabled: false, guest_password_login_enabled: true })],
    },
    'sso-only-guest-form': {
      role: 'anonymous',
      stubs: [version(), oidc({ enabled: true, provider: 'generic', password_login_enabled: false, guest_password_login_enabled: true })],
      actions: ['#show-password-form'],
    },
    // A failed SSO callback lands here with its reason (#654).
    'sso-error': { role: 'anonymous', path: '/login?error=oidc_signup_disabled', stubs: [version()] },
    // The SSO way with a second factor pending (#672).
    'two-factor': { role: 'anonymous', path: '/login?two_factor=1', stubs: [version()] },
    // The passkey sign-in, switched on by the server.
    'passkeys': {
      role: 'anonymous',
      stubs: [version(), ['GET', '/api/v1/auth/passkeys/config', { data: { enabled: true, login_enabled: true } }, 200]],
    },
    // Sending the empty form: the fields say what is missing.
    'submit-empty': { role: 'anonymous', stubs: [version()], actions: ['#auth-btn'] },
  },
};
