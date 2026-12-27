/**
 * Golden master page: pairing a wall display (test/test-page-golden.js runs it)
 * Purpose: the states public/pages/pair-display/index.ts draws (R4 of the Phase 4 rest).
 *          The route needs no session (public/router.ts, /pair); the admin pairs from
 *          a signed-in device, so both draw.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 57;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/pair-display/index.js',
  style: '/styles/auth.css',
  navModule: null,
  states: {
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    'admin-tablet': { role: 'admin', device: 'tablet' },
    'anonymous': { role: 'anonymous' },
    // The code is the one required field: sending without it marks the field.
    'submit-empty': { role: 'admin', actions: ['#pair-form button[type="submit"]'] },
  },
};
