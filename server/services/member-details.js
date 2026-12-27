/**
 * Module: personal details in the member lists
 * Purpose: every list of members (`GET /family/members`, `GET /auth/users`) names
 *          the people of the household to everybody who assigns something. Phone and
 *          email come from the contacts and the birth date from the birthdays, so
 *          they follow the read right to contacts and calendar. Left out means
 *          `null`. The own details are always there, and an administrator edits
 *          them in the family settings.
 * Dependencies: server/authorize
 */

import { mayReadModule } from '../authorize/index.ts';
import { isAdminRequest } from '../middleware/require-admin.js';

/**
 * @param {any} req
 * @returns {(row: any) => any} the row as this request may read it
 */
export function memberDetailsFor(req) {
  const me = Number(req.authUserId || req.session?.userId);
  // A token keeps to its scopes, also that of an administrator.
  const all = isAdminRequest(req) && req.authScopes == null;
  const contacts = all || mayReadModule(req, 'contacts');
  const birthdays = all || mayReadModule(req, 'calendar');
  return (row) => (Number(row.id) === me && req.authScopes == null ? row : {
    ...row,
    ...(contacts ? {} : { phone: null, email: null }),
    ...(birthdays ? {} : { birth_date: null, birth_year_unknown: false }),
  });
}
