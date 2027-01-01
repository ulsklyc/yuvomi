/**
 * Module: Tasks
 * Purpose: one router for tasks, subtasks, categories, tags, comments and
 *          linked documents. The parts register their routes on it in the
 *          old order: static paths (/categories, /tags, /reorder) before the
 *          dynamic /:id ones, so Express matches them first
 *          (test:router-table pins the table).
 */
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { registerCategoryListRoute, registerCategoryCreateRoutes, registerCategoryEditRoutes } from './categories.ts';
import { registerFeedRoutes, registerStatsRoute, registerTaskCompletionsRoute, registerMetaRoutes } from './meta.ts';
import { registerTagRoutes, registerTagEditRoutes } from './tags.ts';
import { registerBulkArchiveRoute, registerStatusRoute, registerArchiveCheckRoutes } from './status.ts';
import { registerReorderRoutes } from './reorder.ts';
import { registerTaskReadRoutes, registerTaskCreateRoute, registerTaskUpdateRoute, registerTaskDeleteRoute } from './crud.ts';
import { registerDocumentRoutes } from './documents.ts';
import { registerCommentRoutes } from './comments.ts';
import { registerTemplateRoutes } from './templates.ts';
import { registerRoutineAreaRoutes } from './routine-areas.ts';

const router = express.Router();

registerCategoryListRoute(router);
registerFeedRoutes(router);
registerStatsRoute(router);
registerTagRoutes(router);
registerBulkArchiveRoute(router);
registerTagEditRoutes(router);
registerCategoryCreateRoutes(router);
registerReorderRoutes(router);
registerCategoryEditRoutes(router);
// Static /templates and /routine-areas paths, so ahead of GET /:id.
registerTemplateRoutes(router);
registerRoutineAreaRoutes(router);
registerTaskReadRoutes(router);
registerTaskCreateRoute(router);
registerTaskUpdateRoute(router);
registerStatusRoute(router);
registerArchiveCheckRoutes(router);
registerTaskDeleteRoute(router);
registerTaskCompletionsRoute(router);
registerDocumentRoutes(router);
registerCommentRoutes(router);
registerMetaRoutes(router);

export default router;
