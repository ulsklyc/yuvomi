/**
 * Module: Waste - "needs mapping" admin notice (#4039)
 * Purpose: tell the household's admins once a scheduled refresh moves a URL
 *          source into needs_mapping - nothing else does, and the Sources
 *          list is a page nobody opens while things seem to work. Follows
 *          calendar-reauth-notice.js's own shape: one push per transition,
 *          remembered via a persisted flag, re-armed once the source leaves
 *          needs_mapping again.
 *
 * A MANUAL refresh (the person's own "Check now"/create) never notifies: they
 * already see the outcome right there in the response. Only the scheduler
 * passes `scheduled: true`, so only an unattended tick can trigger a push -
 * the gate lives at the one call site that knows which kind of refresh this
 * is (waste-url-source.js#refreshUrlSourceUnclaimed), not here.
 *
 * Dependencies: server/services/admin-notices.js, sync_config
 */

import { notifyAdmins } from './admin-notices.js';
import { runExternalJob } from '../utils/restore-state.js';
import { createLogger } from '../logger.js';

const log = createLogger('Waste');

/** @param {number} sourceId */
const notifiedKey = (sourceId) => `waste_mapping_notified:${sourceId}`;

/**
 * @param {import('../authorize/index.ts').Database} d
 * @param {{ id: number, name: string }} source
 */
async function announce(d, source) {
  const key = notifiedKey(source.id);
  const already = d.prepare('SELECT 1 FROM sync_config WHERE key = ?').get(key);
  if (already) return;
  const reached = await notifyAdmins(d, {
    titleKey: 'waste.sourceNeedsMappingPushTitle',
    bodyKey: 'waste.sourceNeedsMappingPushBody',
    params: (/** @type {(key: string) => string} */ _t) => ({ name: source.name }),
    pathKeys: ['nav.waste', 'waste.sourcesSectionTitle'],
    url: '/waste',
    // One per source, not one per scheduler tick: a second source stuck the
    // same way still gets its own notice.
    tag: `waste-needs-mapping-${source.id}`,
  });
  // Nobody reached is nobody told: the next transition (or, since the source
  // never left needs_mapping, nothing further here) tries again.
  if (!reached) return;
  d.prepare(`
    INSERT INTO sync_config (key, value) VALUES (?, '1')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key);
}

/**
 * Best effort, never throws: a refresh must not fail over its own notice.
 * @param {import('../authorize/index.ts').Database} d
 * @param {{ id: number, name: string }} source
 */
function notifyNeedsMapping(d, source) {
  return runExternalJob(async () => {
    try {
      await announce(d, source);
    } catch (err) {
      log.error(`Waste source ${source.id}: could not notify the administrators about needs_mapping -`, err);
    }
  });
}

/**
 * Clears the "already notified" mark once a source leaves needs_mapping, so
 * the next time it gets stuck there sends a fresh notice.
 * @param {import('../authorize/index.ts').Database} d
 * @param {number} sourceId
 */
function clearNeedsMappingNotified(d, sourceId) {
  d.prepare('DELETE FROM sync_config WHERE key = ?').run(notifiedKey(sourceId));
}

/**
 * Reacts to a URL source's needs_mapping value possibly having changed in this
 * refresh. Fire-and-forget on the notifying path (the caller does not await
 * the push); the re-arm on recovery is a plain synchronous delete.
 *
 * @param {import('../authorize/index.ts').Database} d
 * @param {Object} opts
 * @param {boolean} opts.scheduled - only a background/scheduler refresh notifies
 * @param {boolean} opts.wasNeedsMapping - the source's needs_mapping before this refresh
 * @param {boolean} opts.isNeedsMapping - the source's needs_mapping after this refresh
 * @param {{ id: number, name: string }} opts.source
 */
export function handleMappingTransition(d, { scheduled, wasNeedsMapping, isNeedsMapping, source }) {
  if (isNeedsMapping) {
    // Newly entered, from a scheduled run: tell the admins. Already in
    // needs_mapping (a manual refresh that still can't auto-map) says nothing
    // new, and a manual refresh never notifies regardless.
    if (scheduled && !wasNeedsMapping) notifyNeedsMapping(d, source);
    return;
  }
  if (wasNeedsMapping) clearNeedsMappingNotified(d, source.id);
}

export const __test = { notifiedKey };
