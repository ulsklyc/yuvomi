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

/**
 * The child's answer to GET /api/v1/auth/me (measured on the golden server), with
 * rewards read only and without the session's own values (CSRF token, expiry). Only
 * what api.js auth.me() and the page read: the user, the permissions, the household
 * size, who else reads what and the initials roster.
 */
const CHILD_READ_ME = {
  user: {
    id: 3, username: 'child', display_name: 'child', avatar_color: '#D97706', avatar_data: null, role: 'member',
    family_role: 'child', access_scope: 'family', phone: null, email: null, birth_date: null,
    birth_year_unknown: false, created_at: '2026-03-09T09:30:03Z', deactivated_at: null, sort_order: null,
    is_household_member: true, onboarding_pending: true, changelog_seen: { version: null, latest: null }, sso_only: false,
  },
  permissions: {
    admin: false,
    modules: {
      calendar: 'write', tasks: 'write', notes: 'write', contacts: 'write', meals: 'write', shopping: 'write',
      pantry: 'write', inventory: 'write', budget: 'none', documents: 'write', housekeeping: 'read', waste: 'read',
      rewards: 'read', health: 'write', schedule: 'write',
    },
    widgets: {},
    capabilities: {},
  },
  householdSize: 6,
  initialsRoster: ['Admin', 'member', 'child', 'caregiver', 'member_none', 'member_read', 'split_guest', 'helper'],
  othersCanRead: ['calendar', 'documents', 'tasks'],
};

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/rewards/index.js',
  style: '/styles/rewards.css',
  states: {
    // Points: the pending requests to decide, the money accounts, every standing and
    // the latest bookings; the bonus is the page button.
    'admin': { role: 'admin' },
    'admin-mobile': { role: 'admin', device: 'mobile' },
    // Between phone and desktop (#3274): the width steps of the page sheets.
    'admin-tablet': { role: 'admin', device: 'tablet' },
    // A parent who collects: their own card instead of the tools.
    'member': { role: 'member' },
    // Collects, asks instead of redeeming, sees only their own money.
    'child': { role: 'child' },
    // Collects but reads only (readOnly(), #467): the own card and the own requests
    // without the buttons that act. No seeded account is a collector with
    // `rewards: read`, and a permission row for one would move the overview's rewards
    // card; the child's sign-in answer stands in with that one module changed. A parent
    // with `rewards: read` does not exist: the server resolves the admin role to write
    // everywhere (server/authorize/catalog.ts).
    'child-read': { role: 'child', stubs: [['GET', '/api/v1/auth/me', CHILD_READ_ME, 200]] },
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
    // The history is an address of its own (/rewards/history, public/router.ts): a
    // reload there opens it, the link from "Points" goes through the router.
    'admin-history': { role: 'admin', path: '/rewards/history' },
    // What the child can redeem and what it still lacks.
    'child-catalog': { role: 'child', actions: ['.rw-tab[data-tab-id="catalog"]'] },
    // The page's own dialogs (plan E3).
    'admin-bonus': { role: 'admin', actions: ['#rewards-fab'] },
    'admin-participants': { role: 'admin', actions: ['[data-action="manage-participants"]'] },
    'child-redeem': { role: 'child', actions: ['.rw-redeem-open'] },
    'admin-reward-new': { role: 'admin', actions: ['.rw-tab[data-tab-id="catalog"]', '#rewards-fab'] },
  },
};
