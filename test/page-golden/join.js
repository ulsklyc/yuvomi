/**
 * Golden master page: joining a household by invitation (test/test-page-golden.js runs it)
 * Purpose: the states public/pages/join/index.ts draws, signed out (role `anonymous`,
 *          R4 of the Phase 4 rest): without a token, with a valid, a fixed and a dead
 *          invitation, and when the preview fails.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 54;

const PATH = '/join?token=golden-invite';
/** @returns {[string, string, unknown, number]} */
const preview = (/** @type {unknown} */ body, status = 200) => ['GET', '/api/v1/auth/invites/preview', body, status];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/join/index.js',
  style: '/styles/auth.css',
  navModule: null,
  states: {
    // No token in the address: the invitation is dead before any read.
    'anonymous': { role: 'anonymous' },
    'valid': { role: 'anonymous', path: PATH, stubs: [preview({ data: { valid: true, invited_by: 'golden.admin' } })] },
    'valid-mobile': { role: 'anonymous', device: 'mobile', path: PATH, stubs: [preview({ data: { valid: true, invited_by: 'golden.admin' } })] },
    'anonymous-tablet': { role: 'anonymous', device: 'tablet', path: PATH, stubs: [preview({ data: { valid: true, invited_by: 'golden.admin' } })] },
    // The admin fixed name and login; an SSO household needs no password.
    'fixed': {
      role: 'anonymous',
      path: PATH,
      stubs: [preview({ data: { valid: true, invited_by: 'golden.admin', username: 'golden.kid', display_name: 'Golden Kid', password_required: false } })],
    },
    'dead': { role: 'anonymous', path: PATH, stubs: [preview({ data: { valid: false } })] },
    // A failed preview is not a dead link: the form stays shut with its own sentence.
    'preview-failed': {
      role: 'anonymous',
      path: PATH,
      stubs: [preview({ error: 'Internal server error.', code: 500 }, 500)],
    },
    'submit-empty': {
      role: 'anonymous',
      path: PATH,
      stubs: [preview({ data: { valid: true, invited_by: 'golden.admin' } })],
      actions: ['#join-btn'],
    },
  },
};
