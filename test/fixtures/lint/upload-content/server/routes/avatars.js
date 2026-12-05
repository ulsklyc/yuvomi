// A route that takes a data URL and checks its bytes: silent.
import { contentMatchesMime } from '../utils/file-signature.js';
/** @param {string} body */
export function upload(body) {
  return body.startsWith('data:image/') && contentMatchesMime(Buffer.from(body), 'image/png');
}
