/**
 * Module: Housekeeping
 * Purpose: REST API for the housekeeping helper: workers, visits, decay tasks,
 *          supplies and the maintenance log. One router; the four parts register
 *          their routes on it in this order (test:router-table pins the table).
 */
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { registerWorkerRoutes } from './workers.ts';
import { registerVisitRoutes } from './visits.ts';
import { registerDecayTaskRoutes } from './decay-tasks.ts';
import { registerSupplyRoutes } from './supplies.ts';

const router = express.Router();

registerWorkerRoutes(router);
registerVisitRoutes(router);
registerDecayTaskRoutes(router);
registerSupplyRoutes(router);

export default router;
