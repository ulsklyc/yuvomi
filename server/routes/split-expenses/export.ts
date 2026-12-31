/**
 * Module: Split Expenses - export
 * Purpose: a group as CSV or JSON download (#2591), registered by registerExportRoutes on the one router in index.ts.
 */

import * as db from '../../db.js';
import { memberOrderSql } from '../../services/household-members.js';
import { groupExportCsv, groupExportData, groupExportFilename } from '../../services/split-export.js';
import { validateRequest } from '../../api/validate-request.ts';
import { canManageGroup, isSplitGuest, mayChangeGroupRecord, pathId, requireGroupAccess } from './core.ts';
import { storedSplitInput } from './recurring.ts';

export function registerExportRoutes(router: any) {
  router.get('/groups/:id/export', validateRequest(), (req: any, res: any) => {
    // The same check as reading the group: a guest is confined to the own one.
    const group = requireGroupAccess(pathId(req), req);
    if (!group) return res.status(404).json({ error: 'Group not found.', code: 404 });
    const format = req.query.format ?? 'csv';
    const manages = canManageGroup(group.id, req);
    const data = groupExportData(db.get(), group, {
      memberOrder: memberOrderSql('u'),
      guestViewer: isSplitGuest(req),
      mayReadNote: (settlement: any) => mayChangeGroupRecord(settlement, req, manages),
      recurringSplit: storedSplitInput,
    });
    res.setHeader('Content-Disposition', `attachment; filename="${groupExportFilename(group, format)}"`);
    if (format === 'json') {
      const { group: info, participants, settlements, recurring } = data;
      // `counted` steers the CSV only; JSON.stringify drops an undefined field.
      const expenses = data.expenses.map((expense: any) => ({ ...expense, counted: undefined }));
      return res.json({ data: { group: info, participants, expenses, settlements, recurring } });
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.send(`\uFEFF${groupExportCsv(data)}`); // BOM for Excel, like the other CSV exports
  });
}
