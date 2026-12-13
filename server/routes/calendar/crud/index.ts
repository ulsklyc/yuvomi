/**
 * Module: Calendar - event CRUD (local events)
 * Purpose: GET /:id, POST /, PUT /:id, the occurrence routes, POST /:id/reset,
 *          POST /:id/exceptions and DELETE /:id. One router; the three parts
 *          register their routes on it in this order (test:router-table pins the table).
 */
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { registerEventRoutes } from './events.ts';
import { registerOccurrenceRoutes } from './occurrences.ts';
import { registerSeriesRoutes } from './series.ts';

const router = express.Router();

registerEventRoutes(router);
registerOccurrenceRoutes(router);
registerSeriesRoutes(router);

export default router;
