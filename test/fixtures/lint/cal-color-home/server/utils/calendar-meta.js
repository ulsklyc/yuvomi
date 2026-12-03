// The home of the rule: normalizeCalColor() is defined here and stays silent.
/** @param {any} color */
export function normalizeCalColor(color) {
  if (typeof color !== 'string') return null;
  return color.trim() || null;
}
