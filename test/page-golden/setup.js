/**
 * Golden master page: the first-run setup (test/test-page-golden.js runs it)
 * Purpose: the states public/pages/setup/index.ts draws, signed out (role `anonymous`,
 *          R4 of the Phase 4 rest).
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 53;

/** `/version` with a fixed number (the real one is package.json's), setup still open. */
/** @type {[string, string, unknown, number]} */
const VERSION = ['GET', '/api/v1/version', { version: '1.0.0', app_name: 'Yuvomi', setup_required: true, password_reset_enabled: false }, 200];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/setup/index.ts',
  style: '/styles/auth.css',
  navModule: null,
  states: {
    'anonymous': { role: 'anonymous', stubs: [VERSION] },
    'anonymous-mobile': { role: 'anonymous', device: 'mobile', stubs: [VERSION] },
    'anonymous-tablet': { role: 'anonymous', device: 'tablet', stubs: [VERSION] },
    'submit-empty': { role: 'anonymous', stubs: [VERSION], actions: ['button[type="submit"]'] },
  },
};
