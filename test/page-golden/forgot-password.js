/**
 * Golden master page: asking for the password mail (test/test-page-golden.js runs it)
 * Purpose: the states public/pages/forgot-password/index.ts draws, signed out (role
 *          `anonymous`, R4 of the Phase 4 rest).
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 56;

/** @returns {[string, string, unknown, number]} */
const version = (/** @type {boolean} */ reset) => ['GET', '/api/v1/version',
  { version: '1.0.0', app_name: 'Yuvomi', setup_required: false, password_reset_enabled: reset }, 200];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/forgot-password/index.ts',
  style: '/styles/auth.css',
  navModule: null,
  states: {
    'anonymous': { role: 'anonymous', stubs: [version(true)] },
    'anonymous-mobile': { role: 'anonymous', device: 'mobile', stubs: [version(true)] },
    'anonymous-tablet': { role: 'anonymous', device: 'tablet', stubs: [version(true)] },
    // A server without mail: the page says so instead of offering a dead end.
    'unavailable': { role: 'anonymous', stubs: [version(false)] },
    'submit-empty': { role: 'anonymous', stubs: [version(true)], actions: ['button[type="submit"]'] },
  },
};
