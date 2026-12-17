/**
 * Module: Shopping lists
 * Purpose: one router for lists, items, categories, stores, suggestions and
 *          the handovers. The parts register their routes on it in the old
 *          order: static paths (/suggestions, /categories, /items/:id) before
 *          the dynamic /:listId ones, so Express matches them first
 *          (test:router-table pins the table).
 */
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { registerVersionRoute, registerListRoutes } from './lists.ts';
import { registerCategoryRoutes } from './categories.ts';
import { registerSendRecipientsRoute, registerHandoverRoutes } from './handover.ts';
import { registerCatalogRoutes } from './catalog.ts';
import { registerItemRoutes, registerListItemRoutes, registerCheckedItemsRoute } from './items.ts';

const router = express.Router();

registerVersionRoute(router);
registerCategoryRoutes(router);
registerSendRecipientsRoute(router);
registerCatalogRoutes(router);
registerItemRoutes(router);
registerListRoutes(router);
registerListItemRoutes(router);
registerHandoverRoutes(router);
registerCheckedItemsRoute(router);

// The send limiter, so a test suite can reset it between cases.
export { __test, __setWebhookTimeoutForTests } from './handover.ts';

export default router;
