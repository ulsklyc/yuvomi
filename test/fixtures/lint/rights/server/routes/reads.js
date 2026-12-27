// Rights fixture (phase 2, B5): a visibility rule spelled in SQL, or a module level
// compared with 'none', outside server/authorize/. test:lint-baseline lints this tree
// with the real .oxlintrc.json and expects exactly the lines marked `rights-N: TAG`
// (a line comment, or a block comment before a template that runs over lines);
// every other line must stay silent.
/**
 * @param {any} db @param {string} alias @param {any} perms @param {any} resolve
 * @param {any} u @param {any} row
 */
export function reads(db, alias, perms, resolve, u, row) {
  const a = db.prepare(`SELECT * FROM t WHERE t.visibility = 'all' AND x = ?`).all(1); // rights-1: RIGHTS-SQL (template)
  const b = db.prepare("SELECT * FROM q WHERE q.visibility <> 'private'").all();      // rights-2: RIGHTS-SQL (string)
  const c = `x ${alias}.visibility IN ('a','b') y`;                                    // rights-3: RIGHTS-SQL (after an interpolation)
  const d = /* rights-4: RIGHTS-SQL (IN over a line break) */ db.prepare(`
    SELECT * FROM n WHERE n.visibility IN
      ('all', 'assignees')
  `).all();
  db.prepare(`UPDATE t SET visibility = 'private' WHERE id = ?`).run(1);                // rights-5: RIGHTS-SQL (a write filter: an exception with a reason)
  const g = db.prepare(`SELECT * FROM t WHERE t.visibility NOT IN ('private')`).all();  // rights-6: RIGHTS-SQL (NOT IN)
  const h = db.prepare("select * from t where t.visibility in ('all')").all();           // rights-7: RIGHTS-SQL (lower case)
  const k = db.prepare(`SELECT * FROM t WHERE t.visibility != 'private'`).all();        // rights-8: RIGHTS-SQL (!=)
  const s1 = db.prepare(`SELECT * FROM notification_channels WHERE enabled = 1 AND (scope = 'household' OR user_id = ?)`).all(1); // rights-9: RIGHTS-SQL (scope =)
  const s2 = db.prepare("SELECT * FROM note_categories WHERE nc.scope <> 'personal'").all(); // rights-10: RIGHTS-SQL (scope <>)
  const s3 = `x ${alias}.scope IN ('household', 'user') y`;                              // rights-11: RIGHTS-SQL (scope IN)
  const s4 = db.prepare(`SELECT * FROM note_categories WHERE scope NOT IN ('personal')`).all(); // rights-12: RIGHTS-SQL (scope NOT IN)
  const s5 = db.prepare(`SELECT * FROM notification_channels WHERE scope != 'household'`).all(); // rights-13: RIGHTS-SQL (scope !=)
  const s6 = db.prepare(`SELECT * FROM caldav_accounts WHERE default_visibility = 'all'`).all(); // rights-14: RIGHTS-SQL (compound visibility column)
  const i1 = db.prepare(`SELECT * FROM t WHERE t.visibility == 'all'`).all();           // rights-15: RIGHTS-SQL (==)
  const i2 = db.prepare("SELECT * FROM notification_channels WHERE scope IS 'household'").all(); // rights-16: RIGHTS-SQL (scope IS)
  const i3 = `x ${alias}.visibility is not 'private' y`;                                // rights-17: RIGHTS-SQL (IS NOT, lower case)
  const i4 = /* rights-18: RIGHTS-SQL (IS NOT over a line break) */ db.prepare(`
    SELECT * FROM note_categories WHERE scope IS
      NOT 'personal'
  `).all();
  const i5 = db.prepare(`SELECT * FROM t WHERE t.visibility IS NOT DISTINCT FROM 'all'`).all(); // rights-19: RIGHTS-SQL (IS DISTINCT FROM)
  if (perms.modules.health === 'none') return null;                                     // rights-20: RIGHTS-MODULE
  if (resolve(u).modules.tasks !== 'none') return null;                                 // rights-21: RIGHTS-MODULE (behind a call)
  if ('none' === perms.modules.notes) return null;                                      // rights-22: RIGHTS-MODULE (reversed)
  if (perms.modules.budget != 'none') return null;                                      // rights-23: RIGHTS-MODULE (loose comparison)
  // Silent: a bind parameter, a test for NULL, another level, a comment, a CASE WHEN sort,
  // a compound column name (access_scope), and JS comparisons (RIGHTS-ROW's, server/routes/rows.js).
  // SELECT * FROM t WHERE t.visibility = 'all'
  // SELECT * FROM notification_channels WHERE scope = 'household'
  const ok = row.status === 'all';
  const e = db.prepare(`SELECT 1 FROM t WHERE visibility = ?`).get('all');
  const scParam = db.prepare(`SELECT 1 FROM note_categories WHERE scope = ?`).get('household');
  const isParam = db.prepare(`SELECT 1 FROM t WHERE visibility IS ? OR scope == ?`).get('all', 'household');
  const isNull = db.prepare(`SELECT 1 FROM t WHERE visibility IS NULL AND kind = 'x'`).all();
  const isNotNull = db.prepare("SELECT 1 FROM t WHERE scope IS NOT NULL AND kind = 'x'").all();
  const scSort = db.prepare(`SELECT 1 FROM note_categories ORDER BY CASE scope WHEN 'household' THEN 0 ELSE 1 END`).all();
  const scOther = db.prepare(`SELECT 1 FROM t WHERE access_scope = 'display'`).all();
  const f = perms.modules.health === 'read';
  return [a, b, c, d, g, h, k, s1, s2, s3, s4, s5, s6, i1, i2, i3, i4, i5, ok, e, scParam, isParam, isNull, isNotNull, scSort, scOther, f];
}
