/**
 * Module: Waste collection routes - import sources
 * Purpose: source lifecycle (list/create/rename/delete) and mapping
 *          management after commit, the two re-import endpoints (#1063 Phase
 *          3), and the URL-source creation/manual-refresh endpoints (#1063
 *          Phase 7). The two fresh-FILE-import endpoints live in ./import.js;
 *          all of these share server/services/waste-store.js's
 *          previewImport/commitImport and, for URL sources,
 *          server/services/waste-url-source.js's fetch/refresh logic.
 *          A catch answers only the typed waste errors (and, on re-import, a
 *          URL source without entries); anything else reaches the central
 *          error handler (#2810).
 */

import express from 'express';
import { validateRequest } from '../../api/validate-request.ts';
import { createLogger } from '../../logger.js';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import * as store from '../../services/waste-store.js';
import { id as validateId } from '../../api/formats.ts';
import { wasteErrorResponse, currentUserId, redactSourceForReader } from './helpers.js';
import { MAX_ICS_BYTES, MAX_ICS_MB } from '../../services/waste-import.js';
import { createUrlSource, refreshUrlSource, fetchIcsText, minutesFromNow, classifyFetchFailure, emptyFeedAsFetchFailure } from '../../services/waste-url-source.js';
import { handleMappingTransition } from '../../services/waste-mapping-notice.js';

const log = createLogger('Waste');
const router = express.Router();

router.get('/', validateRequest(), (req, res) => {
  const sources = store.listSources(db.get()).map((s) => redactSourceForReader(s, req));
  res.json({ data: sources });
});

router.get('/:id', validateRequest(), (req, res) => {
  const vId = validateId(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const source = store.getSource(db.get(), vId.value);
  if (!source) return res.status(404).json({ error: 'Waste import source not found.', code: 404, reason: 'waste_source_not_found' });
  res.json({ data: { ...redactSourceForReader(source, req), mappings: store.listMappings(db.get(), vId.value) } });
});

// Creates a URL subscription source. Fresh FILE sources are still created via
// POST /waste/import/commit (./import.js) - a file upload has content to
// commit immediately, a URL source has only a URL until the first fetch this
// call performs synchronously.
router.post('/', validateRequest(), async (req, res) => {
  const body = req.body ?? {};
  // The schema requires `name` as text; empty after trimming is the route's.
  if (typeof body.name !== 'string' || !body.name.trim()) {
    return res.status(400).json({ error: 'name is required.', code: 400 });
  }
  try {
    const result = await createUrlSource(db.get(), {
      name: body.name,
      url: body.url,
      refreshIntervalMinutes: body.refresh_interval_minutes,
      userId: currentUserId(req),
    });
    res.status(201).json({ data: { ...result, source: redactSourceForReader(result.source, req) } });
  } catch (err) {
    if (wasteErrorResponse(res, err)) return;
    throw err;
  }
});

router.put('/:id', validateRequest(), (req, res) => {
  const vId = validateId(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  try {
    const source = store.renameSource(db.get(), vId.value, req.body?.name);
    res.json({ data: redactSourceForReader(source, req) });
  } catch (err) {
    if (wasteErrorResponse(res, err)) return;
    throw err;
  }
});

router.delete('/:id', validateRequest(), (req, res) => {
  const vId = validateId(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  try {
    store.deleteSource(db.get(), vId.value);
    res.status(204).end();
  } catch (err) {
    if (wasteErrorResponse(res, err)) return;
    throw err;
  }
});

// Manual, on-demand refresh of a URL source (outside its own schedule). Runs
// the exact same fetch/auto-commit/needs-mapping logic the scheduler uses;
// the response's `outcome` tells the client whether to show a mapping wizard
// (see .../reimport/preview|commit below, which a URL source also drives).
router.post('/:id/refresh', validateRequest(), async (req, res) => {
  const vId = validateId(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const source = store.getSource(db.get(), vId.value);
  if (!source) return res.status(404).json({ error: 'Waste import source not found.', code: 404, reason: 'waste_source_not_found' });
  if (source.kind !== 'url') {
    return res.status(400).json({ error: 'Manual refresh only applies to URL sources; use re-import for file sources.', code: 400, reason: 'waste_source_not_url' });
  }
  try {
    const result = await refreshUrlSource(db.get(), vId.value);
    res.json({ data: { ...result, source: redactSourceForReader(result.source, req) } });
  } catch (err) {
    if (wasteErrorResponse(res, err)) return;
    throw err;
  }
});

// GET /api/v1/waste/sources/:id/mapping-profile/export -> portable {pattern, type_name} snapshot (#1063 Phase 10)
router.get('/:id/mapping-profile/export', validateRequest(), (req, res) => {
  const vId = validateId(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  try {
    res.json({ data: store.exportMappingProfile(db.get(), vId.value) });
  } catch (err) {
    if (wasteErrorResponse(res, err)) return;
    throw err;
  }
});

router.post('/:id/mapping-profile/import/preview', validateRequest(), (req, res) => {
  const vId = validateId(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  try {
    const preview = store.previewMappingProfileImport(db.get(), vId.value, req.body?.profile);
    res.json({ data: preview });
  } catch (err) {
    if (wasteErrorResponse(res, err)) return;
    throw err;
  }
});

router.post('/:id/mapping-profile/import/commit', validateRequest(), (req, res) => {
  const vId = validateId(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const body = req.body ?? {};
  try {
    const result = store.commitMappingProfileImport(db.get(), vId.value, body.profile, body.profile_digest ?? null);
    res.json({ data: result });
  } catch (err) {
    if (wasteErrorResponse(res, err)) return;
    throw err;
  }
});

router.put('/:id/mappings/:mappingId', validateRequest(), (req, res) => {
  const vId = validateId(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const vMappingId = validateId(req.params.mappingId, 'mappingId');
  if (vMappingId.error) return res.status(400).json({ error: vMappingId.error, code: 400 });
  try {
    const mapping = store.updateMapping(db.get(), vId.value, vMappingId.value, req.body ?? {});
    res.json({ data: mapping });
  } catch (err) {
    if (wasteErrorResponse(res, err)) return;
    throw err;
  }
});

function icsFromBody(req, res) {
  const ics = req.body?.ics;
  if (typeof ics !== 'string' || !ics.trim()) {
    res.status(400).json({ error: 'An ICS file is required.', code: 400, reason: 'waste_import_empty_file' });
    return null;
  }
  if (Buffer.byteLength(ics, 'utf8') > MAX_ICS_BYTES) {
    res.status(400).json({
      error: `The file exceeds the ${MAX_ICS_MB} MB upload limit.`, code: 400,
      reason: 'waste_import_file_too_large', params: { limit_mb: MAX_ICS_MB },
    });
    return null;
  }
  return ics;
}

/**
 * Resolves the ICS text a re-import preview/commit reparses. A FILE source
 * takes it from the request body (existing Phase 3 behavior, unchanged); a
 * URL source always re-fetches server-side from its own stored URL and
 * ignores any client-supplied `ics` - invariant #9 ("never trusts a
 * client-supplied candidate list") extends naturally to "never trusts a
 * client-supplied file body for a source whose whole point is that the
 * server is the fetcher." Conditional GET against the source's last
 * COMMITTED etag/last_modified: if the pending content already reverted to
 * exactly what's committed, there's honestly nothing left to review.
 */
async function icsTextForReimport(source, req, res) {
  if (source.kind === 'url') {
    try {
      const fetched = await fetchIcsText(source.url, { etag: source.etag, lastModified: source.last_modified });
      if (fetched.notModified) {
        res.json({ data: { source_id: source.id, unchanged: true } });
        return null;
      }
      return fetched;
    } catch (err) {
      // The class of the failure as `reason` (and its number as `params`, #1909)
      // next to the sentence for API consumers. That sentence keeps the cause
      // only where the source wrote it (a status, too large, a blocked
      // address); an unreachable address is Node's text with host and port and
      // stays in the log (Phase 0 section H).
      const failure = classifyFetchFailure(err);
      if (failure.reason === 'waste_source_fetch_unreachable') {
        log.warn('Fetching the waste source URL failed:', err);
        res.status(502).json({ error: 'Fetching the source URL failed.', code: 502, ...failure });
      } else {
        res.status(502).json({ error: `Fetching the source URL failed: ${err.message}`, code: 502, ...failure });
      }
      return null;
    }
  }
  const ics = icsFromBody(req, res);
  return ics === null ? null : { text: ics, etag: null, lastModified: null };
}

/**
 * A URL source whose fetched answer holds no calendar entry (#1938): the
 * reviewed path says it the way it says every other failed fetch - 502 with
 * the class as `reason` - instead of the file sentence the importer threw. A
 * file source, and every other error, is not answered here.
 * @returns {boolean} true if a response was sent
 */
function emptyFeedResponse(res, source, err) {
  const failure = source?.kind === 'url' ? emptyFeedAsFetchFailure(err) : null;
  if (!failure) return false;
  res.status(502).json({ error: `Fetching the source URL failed: ${failure.message}`, code: 502, ...classifyFetchFailure(failure) });
  return true;
}

router.post('/:id/reimport/preview', validateRequest(), async (req, res) => {
  const vId = validateId(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const source = store.getSource(db.get(), vId.value);
  if (!source) return res.status(404).json({ error: 'Waste import source not found.', code: 404, reason: 'waste_source_not_found' });
  const fetched = await icsTextForReimport(source, req, res);
  if (fetched === null) return;
  try {
    const preview = store.previewImport(db.get(), { sourceId: vId.value, icsText: fetched.text });
    res.json({ data: preview });
  } catch (err) {
    if (emptyFeedResponse(res, source, err)) return;
    if (wasteErrorResponse(res, err)) return;
    throw err;
  }
});

router.post('/:id/reimport/commit', validateRequest(), async (req, res) => {
  const vId = validateId(req.params.id, 'id');
  if (vId.error) return res.status(400).json({ error: vId.error, code: 400 });
  const source = store.getSource(db.get(), vId.value);
  if (!source) return res.status(404).json({ error: 'Waste import source not found.', code: 404, reason: 'waste_source_not_found' });
  const fetched = await icsTextForReimport(source, req, res);
  if (fetched === null) return;
  const body = req.body ?? {};
  try {
    // One transaction for the commit AND the URL source's own attempt record
    // (nests via SAVEPOINT under commitImport's own transaction): these were
    // two separate writes before, so a failure recording the attempt after a
    // successful commit left the source pointing at a stale etag/last_modified
    // even though its data had already changed - harmless in the sense that
    // the next fetch just redoes work, but not the atomic "one commit, one
    // outcome" the rest of this file assumes.
    const result = withTx(db.get(), () => {
      const committed = store.commitImport(db.get(), {
        sourceId: vId.value,
        name: body.name,
        icsText: fetched.text,
        mappingDecisions: Array.isArray(body.mappings) ? body.mappings : [],
        skipEventKeys: Array.isArray(body.skip_event_keys) ? body.skip_event_keys : [],
        expectedVersion: body.expected_version ?? null,
        previewDigest: body.preview_digest ?? null,
        userId: currentUserId(req),
      });
      // A reviewed, human-completed commit resolves "needs mapping" the same
      // way an auto-commit does, and refreshes the URL source's own
      // etag/last_modified/schedule (from the SAME fetch used to reparse above -
      // no second network round-trip) so the next automatic attempt doesn't
      // immediately re-fetch content that was just reviewed.
      if (source.kind === 'url') {
        const updated = store.recordUrlSourceAttempt(db.get(), vId.value, {
          etag: fetched.etag,
          lastModified: fetched.lastModified,
          needsMapping: false,
          errorMessage: null,
          consecutiveFailures: 0,
          nextAttemptAt: minutesFromNow(source.refresh_interval_minutes),
        });
        // Re-arms the admin notice (#4039): a reviewed commit is the one path
        // that resolves needs_mapping for a URL source, so the mark that
        // guards against repeat pushes belongs here, not only in the
        // scheduler's own refresh path.
        handleMappingTransition(db.get(), {
          scheduled: false, wasNeedsMapping: source.needs_mapping === 1, isNeedsMapping: false, source: updated,
        });
      }
      return committed;
    });
    res.json({ data: result });
  } catch (err) {
    if (emptyFeedResponse(res, source, err)) return;
    if (wasteErrorResponse(res, err)) return;
    throw err;
  }
});

export default router;
export { icsFromBody };
