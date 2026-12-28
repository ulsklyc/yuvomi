/**
 * Module: the name of a category's icon (#1991)
 * Purpose: the shape check of quick links and shift types, for the four
 *          category tables with an icon column: lowercase letters, digits and
 *          hyphens, at most 48 characters. Whether Lucide has the name is the
 *          browser's question (utils/lucide-icons.ts).
 */

const ICON_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ICON_NAME_LENGTH = 48;

/**
 * Left out, `null` and blank are no choice (`value: null`): create takes the
 * module's default, update keeps the stored icon. The type is the schema's check.
 * An update may send back the name the row already has: some routes took any text before.
 * @param {string | null | undefined} raw
 * @param {string | null} [stored]
 * @returns {{ value: string | null, error: string | null }}
 */
export function categoryIconName(raw, stored = null) {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return { value: null, error: null };
  if (trimmed === stored) return { value: trimmed, error: null };
  if (trimmed.length > MAX_ICON_NAME_LENGTH) return { value: null, error: 'Icon name is too long.' };
  if (!ICON_NAME_RE.test(trimmed)) return { value: null, error: 'Icon name must contain only lowercase letters, digits, and hyphens.' };
  return { value: trimmed, error: null };
}
