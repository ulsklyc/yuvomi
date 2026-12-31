/**
 * Golden master page: the settings sheet /settings/personal/ai (test/test-page-golden.js runs it)
 * Purpose: AI apps: the address to enter, one's own connections and those of the household.
 *          One file per sheet of SETTINGS_LEAVES; how the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths, failing, answering, renderFailed } from '../settings-golden.js';
import { AI_CONNECTIONS } from '../settings-golden-stubs.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 67;

/** @param {Record<string, unknown>} change */
const connections = (change) => answering('/oauth/connections', { data: { ...AI_CONNECTIONS, ...change } });
/** What a member gets of the others: a name, and no id to end it by. */
const OTHERS = [{ person: { id: 1, name: 'Admin' }, app: { name: 'Claude', host: 'assistant.example.net' } }];

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings/personal/ai', {
  ...widths(),
  'member': { role: 'member', stubs: connections({ own: [AI_CONNECTIONS.own[1]], others: OTHERS }) },
  'member-not-allowed': { role: 'member', stubs: connections({ own: [], others: OTHERS, may_connect: false }) },
  'member-paused': { role: 'member', stubs: connections({ own: [AI_CONNECTIONS.own[0]], others: [], paused: true, mcp_url: null }) },
  'admin-empty': { role: 'admin', stubs: connections({ own: [], others: [] }) },
  'admin-disconnect': { role: 'admin', actions: ['[data-ai-disconnect="1"]'] },
  'admin-error': { role: 'admin', console: renderFailed('personal-ai'), stubs: failing('/oauth/connections') },
}, answering('/oauth/connections', { data: AI_CONNECTIONS }));
