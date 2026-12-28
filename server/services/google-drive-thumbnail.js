/**
 * Module: Download of a Google Drive thumbnail (#2061)
 * Purpose: `thumbnailLink` comes from an answer of the Drive API and is treated
 *          as untrusted. Only https to a Google thumbnail host is requested,
 *          every redirect is checked the same way before it is followed, the
 *          access token therefore never reaches another host, and only a small
 *          raster image whose bytes match its type is passed on. The link is a
 *          capability URL: it appears in no error and no log.
 * Dependencies: utils/ssrf.js (anti-rebinding lookup), utils/file-signature.js
 */
import { createGuardedLookup } from '../utils/ssrf.js';
import { contentMatchesMime } from '../utils/file-signature.js';

// Named hosts, not `*.googleusercontent.com`: that domain also carries the
// reverse DNS names of rented virtual machines (`*.bc.googleusercontent.com`).
const THUMBNAIL_HOST = /^(?:lh\d+\.(?:googleusercontent|google)\.com|(?:docs|drive)\.google\.com)$/;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;
// The link asks for 220 px; a grid card is up to 360 px wide on a 2x display.
const SIZE_SUFFIX = /=s\d+$/;
const WANTED_SIZE = '=s640';

/**
 * @param {string} raw
 * @param {URL} [base] the URL a relative redirect is relative to
 */
function allowedUrl(raw, base) {
  let url;
  try {
    url = new URL(raw, base);
  } catch {
    return null;
  }
  const plain = url.protocol === 'https:' && !url.port && !url.username && !url.password;
  return plain && THUMBNAIL_HOST.test(url.hostname) ? url : null;
}

/**
 * An error that carries the status only - never the link or the token.
 * @param {number} status
 */
function downloadError(status) {
  return Object.assign(new Error('Google Drive thumbnail download failed.'), { status });
}

/** @param {import('node:http').IncomingMessage} body */
async function readLimited(body) {
  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.length;
    if (total > MAX_BYTES) {
      body.destroy();
      return null;
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, total);
}

/**
 * @param {string} link  `thumbnailLink` as Drive answered it
 * @param {string} token access token of the connected account
 * @param {{ request: typeof import('../utils/http.js').safeRequest, signal: AbortSignal }} options `signal` ends the download with the call it belongs to
 * @returns {Promise<{ buffer: Buffer, mime: string } | null>} null when the
 *   link or its answer is not one that may be passed on
 * @throws {Error} when Google could not be reached or refused (quota, expired)
 */
export async function downloadDriveThumbnail(link, token, { request, signal }) {
  const lookup = createGuardedLookup();
  let url = allowedUrl(link.replace(SIZE_SUFFIX, WANTED_SIZE));
  for (let hop = 0; url && hop <= MAX_REDIRECTS; hop += 1) {
    const res = await request(url.href, {
      headers: { Authorization: `Bearer ${token}`, Accept: [...IMAGE_TYPES].join(',') },
      redirect: 'manual',
      lookup,
      signal,
    });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (location) {
      res.body.destroy();
      url = allowedUrl(location, url);
      continue;
    }
    if (!res.ok) {
      res.body.destroy();
      throw downloadError(res.status);
    }
    const mime = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!IMAGE_TYPES.has(mime)) {
      res.body.destroy();
      return null;
    }
    const buffer = await readLimited(res.body);
    return buffer?.length && contentMatchesMime(buffer, mime) ? { buffer, mime } : null;
  }
  return null;
}
