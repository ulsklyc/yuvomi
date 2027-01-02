/**
 * Module: settings storage of third-party modules, API (#4279)
 * Purpose: /api/v1/extensions/<module-id>/storage - the values a module keeps for
 *          the account that asks. Nobody reads the values of another account here,
 *          an admin neither; an admin can only delete all values of a module.
 * Dependencies: express, server/services/module-storage.ts, server/authorize/
 */

// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { validateRequest } from '../api/validate-request.ts';
import { moduleAccessVerdict, requestAsOfNow } from '../authorize/index.ts';
import { get as getDb } from '../db.js';
import { createLogger } from '../logger.js';
import { sendModuleGateRefusal } from '../middleware/gate-now.js';
import { requireAdmin, sendNotAuthenticated, sendScopeRefused } from '../middleware/require-admin.js';
import { tokenAllows } from '../scopes.js';
import { extensionPermissionKey } from '../services/module-capabilities.js';
import {
  clearModuleStorage,
  deleteValue,
  hasModuleStorage,
  readAllValues,
  readValue,
  writeValue,
} from '../services/module-storage.ts';
import { HttpError } from '../utils/http-error.js';

const router = express.Router();
const log = createLogger('ModuleStorage');

/**
 * The module has a storage and the account may use it at this level.
 *
 * The right is asked HERE although the gates in server/index.js ask it by the
 * path: they compare the path as it was sent, and `/extensions/my%2Dmodule/...`
 * names no module for them while Express hands `my-module` to this route. They
 * also ran on the catalog of `ext:<id>` rights from before hasModuleStorage()
 * read the folder. So this asks with the id of the route, after the await, for
 * the account as it is now. What follows runs without waiting.
 */
function storageGate(access: 'read' | 'write') {
  return async function moduleStorageGate(req: any, res: any, next: () => void) {
    const database = getDb();
    if (!(await hasModuleStorage(database, req.params.id))) {
      return res.status(404).json({
        error: 'This module has no storage, or it is disabled or not installed.',
        code: 404,
        reason: 'module_storage_unavailable',
      });
    }
    const now = requestAsOfNow(database, req);
    if (!now) return sendNotAuthenticated(res);
    const key = extensionPermissionKey(req.params.id);
    if (!tokenAllows(now.authScopes, key, access)) return sendScopeRefused(res);
    if (sendModuleGateRefusal(res, moduleAccessVerdict(now.sessionModuleAccess, key, access))) return;
    return next();
  };
}

router.get('/:id/storage', storageGate('read'), validateRequest(), (req: any, res: any) => {
  res.json({ data: readAllValues(getDb(), req.params.id, req.authUserId) });
});

router.delete('/:id/storage', requireAdmin, storageGate('write'), validateRequest(), (req: any, res: any) => {
  const deleted = clearModuleStorage(getDb(), req.params.id);
  log.info(`Module storage cleared: id=${req.params.id}, ${deleted} value(s), by user ${req.authUserId}`);
  res.json({ data: { deleted } });
});

router.get('/:id/storage/:key', storageGate('read'), validateRequest(), (req: any, res: any) => {
  const entry = readValue(getDb(), req.params.id, req.authUserId, req.params.key);
  if (!entry) throw new HttpError(404, 'Nothing is stored under this key.', { reason: 'module_storage_key_not_found' });
  res.json({ data: entry });
});

router.put('/:id/storage/:key', storageGate('write'), validateRequest(), (req: any, res: any) => {
  res.json({ data: writeValue(getDb(), req.params.id, req.authUserId, req.params.key, req.body.value) });
});

router.delete('/:id/storage/:key', storageGate('write'), validateRequest(), (req: any, res: any) => {
  res.json({ data: { deleted: deleteValue(getDb(), req.params.id, req.authUserId, req.params.key) } });
});

export default router;
