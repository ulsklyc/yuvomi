// NOTE-NAME-LIMIT fixture (F16): every line marked `limit-N` must be reported once, every other
// line must stay silent. The limit is NOTE_CATEGORY_NAME_MAX_LENGTH from the shared module.
const NOTE_CATEGORY_NAME_MAX_LENGTH = 80; // limit-1

/** @param {string} name */
export function wrong(name) {
  if (name.length > 80) return null; // limit-2
  const message = 'Category name must contain 1 to 80 characters'; // limit-3
  return `${message}, at most 80 characters`; // limit-4
}

/** @param {string} name */
export function right(name) {
  if (name.length > NOTE_CATEGORY_NAME_MAX_LENGTH) {
    throw new Error(`Category name must contain 1 to ${NOTE_CATEGORY_NAME_MAX_LENGTH} characters`);
  }
  return [name, 8, 800, 180, '1800'];
}
