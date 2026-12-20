/**
 * Golden master page: the settings overview at /settings (test/test-page-golden.js runs it)
 * Purpose: the domains each role sees and the drill-down into one domain. The sheets
 *          behind it are page files of their own (settings-<leaf id>.js); this file is the
 *          page the router names `settings`, so it is the `navModule` of every sheet.
 *          How the sheets are drawn: test/settings-golden.js.
 */
import { settingsSheet, widths } from '../settings-golden.js';

/** Position in the Phase 4 plan: the suite draws and the seeds run in this order. */
export const order = 21;

/** @type {import('../page-golden-pages.js').PageSpec} */
export const spec = settingsSheet('/settings', {
  // No sheet stored for this tab: the overview, not the last sheet.
  ...widths(),
  // Each role sees the domains and sheets of its sections only.
  'member': { role: 'member' },
  'child': { role: 'child' },
  'caregiver': { role: 'caregiver' },
  // The drill-down into one domain (the phone's second level).
  'admin-domain-modules': { role: 'admin', path: '/settings?view=domain&domain=modules' },
});
