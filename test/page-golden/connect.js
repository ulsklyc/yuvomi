/**
 * Golden master page: the consent page for an AI app (test/test-page-golden.js runs it)
 * Purpose: the states public/pages/connect/ draws (#4196). The requests are stubs: a real
 *          one needs the switch, an https address and an app outside.
 */

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 66;

const ID = 'golden-request-0001';
const path = `/connect?request=${ID}`;
const API = `/api/v1/oauth/requests/${ID}`;

/** The app describes itself, and calls itself like somebody else. The admin is account 1 of the seed. */
const REQUEST = {
  id: ID,
  app: { name: 'Claude', host: 'assistant.example.net' },
  redirect_host: 'assistant.example.net',
  loopback: false,
  requested: { tasks: 'write', shopping: 'read', calendar: 'write', meals: 'read' },
  grantable: { tasks: 'write', shopping: 'read', calendar: 'write', meals: 'read' },
  person: { id: 1, name: 'Admin' },
};
/** @param {Record<string, unknown>} [change] @returns {[string, string, unknown, number]} */
const asks = (change = {}) => ['GET', API, { data: { ...REQUEST, ...change } }, 200];
const CHOOSE = ['tasks', 'shopping', 'calendar', 'meals'].map((key) => ({ select: `#connect-module-${key}`, value: 'none' }));

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = {
  module: '/pages/connect/index.js',
  style: '/styles/connect.css',
  navModule: null,
  states: {
    'admin': { role: 'admin', path, stubs: [asks()] },
    'admin-mobile': { role: 'admin', device: 'mobile', path, stubs: [asks()] },
    'admin-tablet': { role: 'admin', device: 'tablet', path, stubs: [asks()] },
    // Registered by an administrator, answers to a program on this device, and two of the
    // three modules it asks for are beyond the rights of the person.
    'admin-registered-loopback': {
      role: 'admin',
      path,
      stubs: [asks({
        app: { name: 'Kitchen helper', host: null },
        // Not an address of this computer: test:page-golden-pages refuses those in a master.
        redirect_host: 'loopback.test',
        loopback: true,
        requested: { tasks: 'write', calendar: 'read', meals: 'read' },
        grantable: { tasks: 'read' },
      })],
    },
    // The answer goes to another host than the description comes from.
    'admin-other-target': { role: 'admin', path, stubs: [asks({ redirect_host: 'back.example.org' })] },
    'admin-nothing-chosen': { role: 'admin', path, stubs: [asks()], actions: CHOOSE },
    'admin-nothing-grantable': { role: 'admin', path, stubs: [asks({ grantable: {} })] },
    'admin-app-unreachable': {
      role: 'admin',
      path,
      stubs: [asks(), ['POST', `${API}/decision`, { error: 'The app cannot be reached at the moment.', code: 409, reason: 'ai_connect_app_unreachable' }, 409]],
      actions: ['#connect-approve'],
    },
    'admin-not-allowed': {
      role: 'admin',
      path,
      stubs: [['GET', API, { error: 'This account may not connect AI apps.', code: 403, reason: 'ai_connect_not_allowed' }, 403]],
    },
    'admin-load-error': { role: 'admin', path, stubs: [['GET', API, { error: 'Internal server error.', code: 500 }, 500]] },
    // Without a request in the address, and what the OAuth server sends a browser here with.
    'admin-gone': { role: 'admin', path: '/connect' },
    'admin-error-page': { role: 'admin', path: '/connect?request=error-bad-request' },
  },
};
