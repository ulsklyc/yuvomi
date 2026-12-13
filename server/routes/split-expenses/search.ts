/**
 * Module: Split Expenses - search
 * Purpose: Suche, registered by registerSearchRoutes on the one router in index.ts.
 */

import * as db from '../../db.js';
import { documentViewer } from '../../services/document-links.js';
import { activeAccountSql, memberOrderSql } from '../../services/household-members.js';
import { validateRequest } from '../../api/validate-request.ts';
import { groupSelectWhere, serializeExpenseList, splitGuestScope, userId } from './core.ts';

export function registerSearchRoutes(router: any) {
  router.get('/search', validateRequest(), (req: any, res: any) => {
    const q = String(req.query.q || '').trim();
    const uid = userId(req);
    const guest = splitGuestScope(req);
    const restrictedGroupId = guest?.groupId ?? null;
    // Der Filter hängt am Gast-Status, nicht an der group_id: ein Gast ohne
    // Gruppe darf keine Treffer bekommen, nicht alle.
    const isGuest = guest ? 1 : 0;
    const groups = db.get().prepare(`
    ${groupSelectWhere(`visible.user_id = @userId AND g.status = 'active' AND (@q = '' OR g.name LIKE '%' || @q || '%')${guest ? ' AND g.id = @restrictedGroupId' : ''}`)}
    ORDER BY g.updated_at DESC LIMIT 10
  `).all({ userId: uid, q, restrictedGroupId });
    const expenses = db.get().prepare(`
    SELECT e.*, g.name AS group_name, u.display_name AS payer_name
    FROM expenses e
    JOIN expense_groups g ON g.id = e.group_id
    JOIN expense_group_members gm ON gm.group_id = g.id AND gm.user_id = @uid
    LEFT JOIN users u ON u.id = e.payer_id
    WHERE e.status = 'active' AND (@q = '' OR e.title LIKE '%' || @q || '%' OR e.description LIKE '%' || @q || '%')
      AND (@isGuest = 0 OR g.id = @restrictedGroupId)
    ORDER BY e.expense_date DESC LIMIT 10
  `).all({ uid, q, restrictedGroupId, isGuest });
    const expensesSerialized = serializeExpenseList(expenses, documentViewer(req));
    const people = db.get().prepare(`
    SELECT DISTINCT u.id, u.display_name, u.username, u.avatar_color
    FROM users u
    JOIN expense_group_members gm ON gm.user_id = u.id
    JOIN expense_group_members mine ON mine.group_id = gm.group_id AND mine.user_id = @uid
    WHERE (@q = '' OR u.display_name LIKE '%' || @q || '%' OR u.username LIKE '%' || @q || '%')
      AND (@isGuest = 0 OR gm.group_id = @restrictedGroupId)
      -- Ehemalige bleiben in Buchungen und Salden stehen, die Suche bietet sie nicht an (#1381).
      AND ${activeAccountSql('u')}
    ORDER BY ${memberOrderSql('u')} LIMIT 10
  `).all({ uid, q, restrictedGroupId, isGuest });
    res.json({ data: { groups, expenses: expensesSerialized, people } });
  });
}
