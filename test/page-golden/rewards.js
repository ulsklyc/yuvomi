/**
 * Golden master page: the rewards page (test/test-page-golden.js runs it)
 * Purpose: the states this page draws (`spec`). It seeds no rows of its own: the
 *          overview seed already fills what it reads (test/overview-golden-seed.js,
 *          seedConditions and the rewards block): member, child and the split guest
 *          collect, one active reward, the child's bonuses and credits, a pending
 *          reward request and two pending money requests. A row added here would
 *          move the overview's rewards card.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 12;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/rewards.js',
  style: '/styles/rewards.css',
  states: {
    // Points: the pending requests to decide, the money accounts, every standing and
    // the latest bookings; the bonus is the page button.
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // A parent who collects: their own card instead of the tools.
    'member': { role: 'member' },
    // Collects, asks instead of redeeming, sees only their own money.
    'child': { role: 'child' },
    // Reads only and collects nothing. The caregiver (writes, collects nothing) draws
    // this page byte for byte, markup and styles (measured), and has no state.
    'member-read': { role: 'member_read' },
    // No rewards right: every read answers 403.
    'member-none': { role: 'member_none' },
    // The wall tablet: redeems for the people the server names, no money.
    'display': { role: 'display' },
    'admin-error': {
      role: 'admin',
      stubs: [['GET', '/api/v1/rewards/overview', { error: 'Internal server error.', code: 500 }, 500]],
    },
    // The history is an address of its own (/rewards/history, public/router.js): a
    // reload there opens it, the link from "Points" goes through the router.
    'admin-history': { role: 'admin', path: '/rewards/history' },
    'admin-catalog': { role: 'admin', actions: ['.rw-tab[data-tab-id="catalog"]'] },
    // What the child can redeem and what it still lacks.
    'child-catalog': { role: 'child', actions: ['.rw-tab[data-tab-id="catalog"]'] },
    // The page's own dialogs (plan E3).
    'admin-bonus': { role: 'admin', actions: ['#rewards-fab'] },
    'admin-participants': { role: 'admin', actions: ['[data-action="manage-participants"]'] },
    'child-redeem': { role: 'child', actions: ['.rw-redeem-open'] },
    'admin-reward-new': { role: 'admin', actions: ['.rw-tab[data-tab-id="catalog"]', '#rewards-fab'] },
  },
};
