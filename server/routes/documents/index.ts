/**
 * Module: Family Documents
 * Purpose: REST API for locally stored family documents with per-member visibility.
 *          One router; the parts register their routes on it in this order
 *          (test:router-table pins the table).
 */
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { registerStorageRoutes } from './storage.ts';
import { registerFolderRoutes } from './folders.ts';
import { registerMetaRoutes, registerDocumentRoutes } from './items.ts';

const router = express.Router();

registerStorageRoutes(router);
registerMetaRoutes(router);
registerFolderRoutes(router);
registerDocumentRoutes(router);

export { _setDmsAdapterFactory, _setStageUploadForTest } from './core.ts';

export default router;
