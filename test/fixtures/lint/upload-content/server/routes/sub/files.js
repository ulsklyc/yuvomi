// A route one level down with an ALLOWED_MIME list and no check of the bytes. // content-1
const ALLOWED_MIME = new Set(['application/pdf']);
/** @param {string} mime */
export const accepts = (mime) => ALLOWED_MIME.has(mime);
