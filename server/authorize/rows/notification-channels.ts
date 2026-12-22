/**
 * Module: row visibility of notification channels (#2988, follow-up to #2601)
 * Purpose: which notification channels belong to a viewer: every household channel
 *          and the viewer's own personal (`scope = 'user'`) channels.
 *
 * Dependencies: none. Erasable TS syntax only (runs through type stripping, no build).
 */

/**
 * WHERE fragment (without a leading AND) for "the notification channels that can
 * reach this user": every household channel, plus the user's own personal ones.
 * `alias` is the table alias ('' for none); `bind` is the placeholder for `user_id`
 * ('?' for a positional bind, or a named bind such as '@userId').
 *
 * Checks `scope = 'user'` explicitly (like `categoryVisibleWhere()` in rows/notes.ts):
 * `notification_channels.scope` carries no CHECK constraint, so an off-domain scope
 * value with a `user_id` does not silently qualify as a personal channel.
 */
export function notificationChannelVisibleWhere(alias: string, bind: string = '?'): string {
  const col = (name: string) => (alias ? `${alias}.${name}` : name);
  return `(${col('scope')} = 'household' OR (${col('scope')} = 'user' AND ${col('user_id')} = ${bind}))`;
}
