/**
 * Module: Split Expenses
 * Purpose: Native shared expense, settlement, recurring, and ledger API.
 *          validateRequest() checks every request against its OpenAPI
 *          operation first (#2810): types, the lists of
 *          services/split-expense-fields.js and the currencies as `enum`, the
 *          lengths as sent. The handlers keep what the schema cannot say
 *          (trimming, calendar days, membership, split sums, budget
 *          categories, ids of 0 and below). An unexpected error reaches the
 *          central error handler; a catch answers only Refusal and
 *          SplitInputError (sendWriteFailure) and the document-link cases.
 */
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';
import { registerGroupRoutes } from './groups.ts';
import { registerExpenseRoutes } from './expenses.ts';
import { registerBalanceRoutes } from './balances.ts';
import { registerActivityRoutes } from './activity.ts';
import { registerRecurringRoutes } from './recurring.ts';
import { registerSearchRoutes } from './search.ts';
import { registerExportRoutes } from './export.ts';

const router = express.Router();

registerGroupRoutes(router);
registerExpenseRoutes(router);
registerBalanceRoutes(router);
registerActivityRoutes(router);
registerRecurringRoutes(router);
registerSearchRoutes(router);
registerExportRoutes(router);

export default router;
