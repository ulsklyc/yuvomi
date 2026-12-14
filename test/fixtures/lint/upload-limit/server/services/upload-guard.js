// UPLOAD-LIMIT fixture (F16): every line marked `upload-N` must be reported once, every other
// line must stay silent. The upload limit comes from MAX_UPLOAD_MB.
export const MAX_UPLOAD_MB = 25;

/** @param {any} file */
export function guard(file) {
  const limit = 5 * 1024 * 1024; // upload-1
  if (file.size > limit) throw new Error('File too large (max. 7 MB)'); // upload-2
  return [limit, MAX_UPLOAD_MB * 1024 * 1024, 10 * 1024 * 1024];
}

/** @param {number} x */
export function label(x) {
  return [
    `max 7 MB for ${x} files`, // upload-3
    'höchstens 10 MB', // upload-4
    `max. ${MAX_UPLOAD_MB} MB`,
    // max 5 MB in a comment stays silent.
  ];
}
