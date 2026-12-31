/**
 * Golden master page: the settings sheet /settings/admin/api (test/test-page-golden.js runs it)
 * Purpose: API access: the tokens of the seed, a new token, revoke and remove, and the AI apps:
 *          the switch, ending all, the apps registered by hand (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing, answering, renderFailed } from '../settings-golden.js';
import { AI_CLIENTS, AI_STATUS, API_TOKENS } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 33;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/admin/api', {
  ...widths(),
  'member': { role: 'member' },
  'admin-error': { role: 'admin', stubs: failing('/auth/api-tokens') },
  'admin-empty': { role: 'admin', stubs: answering('/auth/api-tokens', { data: [] }) },
  'admin-revoke': { role: 'admin', actions: ['[data-revoke-api-token]'] },
  // Limit the scopes: the module grid unfolds.
  'admin-scope-limit': { role: 'admin', actions: ['#api-token-scope-limit'] },
  // AI apps: switched off with connections waiting, no address for them, and a failed read of its own.
  'admin-ai-off': { role: 'admin', stubs: answering('/oauth/status', { data: { ...AI_STATUS, enabled: false } }) },
  'admin-ai-blocked': {
    role: 'admin',
    stubs: answering('/oauth/status', { data: { enabled: true, blocked_reason: 'base_url_missing', active_connections: 0 } }),
  },
  'admin-ai-end-all': { role: 'admin', actions: ['#ai-apps-end-all'] },
  'admin-ai-error': { role: 'admin', console: renderFailed('admin-ai-apps'), stubs: failing('/oauth/status') },
}, [...API_TOKENS, ...answering('/oauth/status', { data: AI_STATUS }), ...answering('/oauth/clients', { data: AI_CLIENTS })]);
