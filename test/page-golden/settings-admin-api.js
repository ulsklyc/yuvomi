/**
 * Golden master page: the settings sheet /settings/admin/api (test/test-page-golden.js runs it)
 * Purpose: API access: the tokens of the seed, a new token, revoke and remove (admin only).
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing, answering } from '../settings-golden.js';
import { API_TOKENS } from '../settings-golden-stubs.js';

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
}, API_TOKENS);
