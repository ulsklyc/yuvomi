// UPLOAD-CONTENT fixture (F16): every line marked `content-N` must be reported once, every other line must stay silent. A route that takes a data URL calls readDataUrlFile() or contentMatchesMime(). // content-1
import { readDataUrlFile } from '../utils/data-url-file.js';

/** @param {string} body */
export function upload(body) {
  // The import alone does not count: the call is missing here.
  return /^data:image\/(png|jpeg);base64,/.test(body) ? readDataUrlFile : null;
}
