/**
 * Golden master page: setting a new password from the mail link (test/test-page-golden.js runs it)
 * Purpose: the states public/pages/reset-password/index.ts draws, signed out (role
 *          `anonymous`, R4 of the Phase 4 rest).
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 55;

const PATH = '/reset-password?token=golden-reset';
/** @returns {[string, string, unknown, number]} */
const check = (/** @type {boolean} */ valid) => ['POST', '/api/v1/auth/reset-password/check', { data: { valid } }, 200];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/reset-password/index.js',
  style: '/styles/auth.css',
  navModule: null,
  states: {
    // Without a token the link is dead.
    'anonymous': { role: 'anonymous' },
    'token': { role: 'anonymous', path: PATH, stubs: [check(true)] },
    'token-mobile': { role: 'anonymous', device: 'mobile', path: PATH, stubs: [check(true)] },
    'anonymous-tablet': { role: 'anonymous', device: 'tablet', path: PATH, stubs: [check(true)] },
    'token-expired': { role: 'anonymous', path: PATH, stubs: [check(false)] },
    // SSO as the only way in: there is no password to reset (#847).
    'sso-only': {
      role: 'anonymous',
      path: PATH,
      stubs: [check(true), ['GET', '/api/v1/auth/oidc/config', { enabled: true, provider: 'generic', password_login_enabled: false }, 200]],
    },
    'submit-empty': { role: 'anonymous', path: PATH, stubs: [check(true)], actions: ['button[type="submit"]'] },
  },
};
