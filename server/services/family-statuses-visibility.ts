/**
 * Module: availability note visibility (#3071, follow-up to #1591/#2405)
 * Purpose: the one rule for the free-text `note` on a household member's
 *          availability status: a viewer who may not READ the `family`
 *          module sees every OTHER member's state and expiry, never their
 *          note. A row's own author always sees their own note - it is their
 *          own text, not family-module data.
 *
 *          Today only a scoped API token can lack it (no `family:read` or
 *          `family:write`). `family` is a scope module, not a member
 *          permission module: PUT /api/v1/permissions refuses it as an
 *          unknown module, so a session always reads it. Asking
 *          `mayReadModule()` keeps the rule correct if that changes.
 *
 *          Until this fix the two surfaces disagreed: GET /api/v1/availability
 *          is unmapped in server/scopes.js, so a scoped token is refused the
 *          route outright (least privilege, scopes.js' tokenAllows()), while
 *          the overview's family card asked nothing and always included the
 *          note.
 *
 * Dependencies: authorize/index.ts.
 */

import { mayReadModule } from '../authorize/index.ts';
import type { PermissionRequest } from '../authorize/index.ts';

type AvailabilityRow = { user_id: number; note?: string | null } & Record<string, unknown>;

/**
 * `rows` with `note` removed from every entry that is not the viewer's own,
 * unless the viewer may read the `family` module. Rows without a `note` key
 * (already stripped for the display wall by wallFamilyStatuses()) pass
 * unchanged - this never adds the key back.
 */
export function redactOthersAvailabilityNotes<Row extends AvailabilityRow>(
  rows: readonly Row[],
  req: PermissionRequest & { authUserId?: number | null },
): Row[] {
  if (mayReadModule(req, 'family')) return [...rows];
  return rows.map((row) => {
    if (!('note' in row) || row.user_id === req.authUserId) return row;
    return { ...row, note: null };
  });
}
