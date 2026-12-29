/** Immich-backed photo screensaver. Credentials never leave the server. */
import { buffer as readBuffer } from 'node:stream/consumers';
import express from 'express';
import { createLogger } from '../logger.js';
import * as db from '../db.js';
import { requireAdmin } from '../middleware/require-admin.js';
import { SCREENSAVER_PHOTO_ID } from '../display-scopes.js';
import { validateRequest } from '../api/validate-request.ts';
import { safeRequest } from '../utils/http.js';
import { homeTargetLookup } from '../utils/ssrf.js';

const router = express.Router();
const log = createLogger('Screensaver');
// One pattern for the route and for the display gate in front of it
// (display-scopes.js), so the two cannot drift apart.
const UUID_RE = SCREENSAVER_PHOTO_ID;

function config() {
  const cfgGet = (key) => db.get().prepare('SELECT value FROM sync_config WHERE key = ?').get(key)?.value || '';
  const baseUrl = String(process.env.IMMICH_URL || cfgGet('immich_url')).trim().replace(/\/+$/, '');
  const apiKey = String(process.env.IMMICH_API_KEY || cfgGet('immich_api_key')).trim();
  const albumId = String(process.env.IMMICH_SCREENSAVER_ALBUM_ID || cfgGet('immich_screensaver_album_id')).trim();
  return {
    baseUrl,
    apiKey,
    albumId: UUID_RE.test(albumId) ? albumId : '',
    enabled: Boolean(baseUrl && apiKey && /^https?:\/\//i.test(baseUrl)),
  };
}

function cfgSet(key, value) {
  db.get().prepare(`INSERT INTO sync_config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value,
    updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`).run(key, value);
}

function immichUrl(baseUrl, path) {
  // Accept both the server root and the commonly copied URL ending in /api.
  return `${baseUrl.replace(/\/api$/i, '')}/api${path}`;
}

// #2968: /search/random only ever returns assets OWNED by the API key's own
// user, even with albumIds set (immich-app/immich#30585) - a shared family
// album where everyone adds their own photos then only shows the owner's.
// GET /albums/:id lost its `assets` in Immich v3.0.0. The timeline - GET
// /timeline/buckets, one entry per month with its number of assets, then GET
// /timeline/bucket for one month - checks access to the album instead of the
// owner, and asks the key for nothing beyond the asset.read it already needs.

/** Photos handed out per start of the screensaver. */
const PHOTOS_PER_START = 30;
/** Months read per start: an album of many years would otherwise cost one request for each. */
const MAX_ALBUM_BUCKETS = 10;
/** More are read only while there are fewer photos than one start shows, and never more than this. */
const MAX_EXTRA_BUCKETS = 20;
/** One month's answer: about 260 bytes per photo, so some 60,000 photos in a single month. */
const MAX_BUCKET_BYTES = 16 * 1024 * 1024;

/**
 * `takenOn` is the day of the local time Immich gives, null where it gives none. `takenAt` looks the
 * same with a local time and with UTC, so the day cannot be read from it (#4117). For a picture
 * without a date of its own Immich gives the file time in UTC as local, and nothing tells them apart.
 * @typedef {{ id: string, takenAt: string | null, takenOn: string | null, city: string | null, country: string | null }} Photo
 */

/** Immich answered, but not with what was asked for. */
class ImmichStatusError extends Error {
  /** @param {number} status */
  constructor(status) {
    super(`Immich returned ${status}`);
    this.status = status;
  }
}

/** @template T @param {T[]} array @returns {T[]} */
function shuffled(array) {
  const copy = array.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * @param {ReturnType<typeof config>} cfg
 * @param {string} path
 */
async function albumJson(cfg, path) {
  const response = await immichFetch(immichUrl(cfg.baseUrl, path), {
    headers: { 'x-api-key': cfg.apiKey }, maxBytes: MAX_BUCKET_BYTES,
  });
  if (!response.ok) throw new ImmichStatusError(response.status);
  return response.json();
}

/**
 * The months of the album that hold anything, newest first.
 * @param {ReturnType<typeof config>} cfg
 * @returns {Promise<{ timeBucket: string, count: number }[]>}
 */
async function albumBuckets(cfg) {
  const buckets = await albumJson(cfg, `/timeline/buckets?albumId=${cfg.albumId}`);
  return (Array.isArray(buckets) ? buckets : [])
    .filter((bucket) => typeof bucket?.timeBucket === 'string' && Number(bucket.count) > 0)
    .map((bucket) => ({ timeBucket: bucket.timeBucket, count: Number(bucket.count) }));
}

/**
 * The clock time where the photo was taken, written like the `localDateTime`
 * /search/random answers with: the timeline gives UTC and the offset in hours.
 * @param {unknown} utc
 * @param {unknown} offsetHours
 */
function localTakenAt(utc, offsetHours) {
  if (typeof utc !== 'string') return null;
  const time = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(utc) ? utc : `${utc.replace(' ', 'T')}Z`);
  const local = new Date(time + (Number(offsetHours) || 0) * 3_600_000);
  return Number.isNaN(local.getTime()) ? null : local.toISOString();
}

/** The day of a local clock time, as a key. @param {unknown} local */
const dayOf = (local) => (typeof local === 'string' && /^\d{4}-\d{2}-\d{2}(?=T|$)/.exec(local)?.[0]) || null;

/**
 * The photos of one month, without videos. The answer is parallel arrays, one
 * place per asset. Immich leaves `city` and `country` out where metadata is hidden.
 * @param {ReturnType<typeof config>} cfg
 * @param {string} timeBucket
 * @returns {Promise<Photo[]>}
 */
async function bucketPhotos(cfg, timeBucket) {
  const page = await albumJson(cfg, `/timeline/bucket?albumId=${cfg.albumId}&timeBucket=${encodeURIComponent(timeBucket)}`);
  const photos = /** @type {Photo[]} */ ([]);
  (Array.isArray(page?.id) ? page.id : []).forEach((/** @type {unknown} */ id, /** @type {number} */ i) => {
    if (page.isImage?.[i] !== true || typeof id !== 'string' || !UUID_RE.test(id)) return;
    const takenAt = localTakenAt(page.fileCreatedAt?.[i], page.localOffsetHours?.[i]);
    photos.push({
      id,
      takenAt,
      takenOn: Number.isFinite(page.localOffsetHours?.[i]) ? dayOf(takenAt) : null,
      city: page.city?.[i] || null,
      country: page.country?.[i] || null,
    });
  });
  return photos;
}

/**
 * A random selection from the whole album, old photos included. Up to
 * MAX_ALBUM_BUCKETS months are all read and every photo has the same chance.
 * With more months that many are drawn, a month with more photos more often,
 * and each gives the same share, so no photo is out of reach. Immich counts
 * videos too, so months may turn out empty: then further ones are read.
 * @param {ReturnType<typeof config>} cfg
 * @returns {Promise<Photo[]>}
 */
async function albumPhotos(cfg) {
  const buckets = await albumBuckets(cfg);
  const ranked = buckets
    .map((bucket) => ({ ...bucket, rank: -Math.log(1 - Math.random()) / bucket.count }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MAX_ALBUM_BUCKETS + MAX_EXTRA_BUCKETS);
  const wholeAlbum = buckets.length <= MAX_ALBUM_BUCKETS;
  const share = Math.ceil(PHOTOS_PER_START / MAX_ALBUM_BUCKETS);
  let seen = 0;
  let picked = /** @type {Photo[]} */ ([]);
  // What a month has beyond its share, for the months that hold fewer photos or only videos.
  let spare = /** @type {Photo[]} */ ([]);
  let failure = null;
  // One after the other: at most one month is in memory as text.
  for (const [i, { timeBucket }] of ranked.entries()) {
    if (i >= MAX_ALBUM_BUCKETS && picked.length + spare.length >= PHOTOS_PER_START) break;
    try {
      const photos = await bucketPhotos(cfg, timeBucket);
      if (wholeAlbum) {
        // Reservoir sampling: the n-th photo gets in with a chance of 30 in n and takes a random
        // place. That gives every photo the same chance without keeping them all.
        for (const photo of photos) {
          seen += 1;
          const place = picked.length < PHOTOS_PER_START ? picked.length : Math.floor(Math.random() * seen);
          if (place < PHOTOS_PER_START) picked[place] = photo;
        }
        continue;
      }
      const drawn = shuffled(photos);
      picked = picked.concat(drawn.slice(0, share));
      spare = spare.concat(drawn.slice(share, PHOTOS_PER_START));
    } catch (error) {
      if (!(error instanceof AnswerTooLargeError)) throw error;
      failure = error;
    }
  }
  if (failure && !picked.length) throw failure;
  return [...shuffled(picked), ...shuffled(spare)].slice(0, PHOTOS_PER_START);
}

// Immich usually runs next to Yuvomi, so the home network is open by default.
const ENV_ALLOW_PRIVATE_NETWORK = 'IMMICH_ALLOW_PRIVATE_NETWORK';

/**
 * Whether a redirect stays on the configured server. The step from http to https
 * on the default ports counts: a reverse proxy sends it for every address typed
 * without the "s". Anything else would hand the API key to someone else, because
 * `x-api-key` is not a header a client drops on its own.
 * @param {URL} from
 * @param {URL} to
 */
function staysOnServer(from, to) {
  if (from.origin === to.origin) return true;
  return from.hostname === to.hostname
    && from.protocol === 'http:' && to.protocol === 'https:' && !from.port && !to.port;
}

/** An answer longer than its caller reads. */
class AnswerTooLargeError extends Error {}

/**
 * @param {import('node:stream').Readable} body
 * @param {number} maxBytes
 */
async function readAtMost(body, maxBytes) {
  const chunks = [];
  let size = 0;
  // Leaving the loop by the throw destroys the stream, and the connection with it.
  for await (const chunk of body) {
    size += chunk.length;
    if (size > maxBytes) throw new AnswerTooLargeError(`Immich answered with more than ${maxBytes} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/**
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string, string>, body?: string, maxBytes?: number }} [options]
 *   `maxBytes`: ends the request with an AnswerTooLargeError once the answer is longer
 */
async function immichFetch(url, { maxBytes, ...options } = {}) {
  const response = await safeRequest(url, {
    ...options,
    // IMMICH_URL wins over the setting (config()), so where it is set it is the target.
    lookup: homeTargetLookup(ENV_ALLOW_PRIVATE_NETWORK, { fromEnv: Boolean(process.env.IMMICH_URL) }),
    mayFollow: staysOnServer,
    idleTimeout: 12_000,
  });
  // Read at once: an unread answer keeps the socket open.
  const bytes = maxBytes ? await readAtMost(response.body, maxBytes) : await readBuffer(response.body);
  return {
    ok: response.ok,
    status: response.status,
    headers: response.headers,
    bytes,
    json: () => JSON.parse(bytes.toString('utf8')),
  };
}

// #1909: jeder Fall, den ein Admin beim Speichern oder Testen erreicht, traegt
// einen `reason`; die Einstellungsseite sagt dazu ihren Satz
// (utils/friendly-error.ts, settings/pages/admin-immich.ts). `error` bleibt
// englisch fuer API-Clients und Logs.
//
// validateRequest() (#2810) steht hinter requireAdmin: ein Mitglied bekommt 403,
// nie ein 400, das Felder nennt. Was das Schema der Konfiguration abweist
// (kein Rumpf, ein Nicht-Text in url/albumId/apiKey, ein zu langer Schluessel),
// traegt denselben `reason` wie die Pruefung hier, wo sie dieselbe Regel ist.
router.get('/config', requireAdmin, validateRequest(), (_req, res) => {
  const cfg = config();
  res.json({ data: {
    url: cfg.baseUrl,
    albumId: cfg.albumId,
    apiKeySet: Boolean(cfg.apiKey),
    enabled: cfg.enabled,
    envControlled: {
      url: Boolean(process.env.IMMICH_URL),
      apiKey: Boolean(process.env.IMMICH_API_KEY),
      albumId: Boolean(process.env.IMMICH_SCREENSAVER_ALBUM_ID),
    },
  } });
});

router.put('/config', requireAdmin, validateRequest(), (req, res) => {
  const body = req.body || {};
  if (body.url !== undefined && !process.env.IMMICH_URL) {
    // Schluss-Slashes ohne Regex trimmen: /\/+$/ ist auf einer Nutzereingabe
    // polynomiell (viele Slashes vor einem Nicht-Slash erzwingen Backtracking).
    const raw = String(body.url).trim();
    let end = raw.length;
    while (end > 0 && raw[end - 1] === '/') end--;
    const url = raw.slice(0, end);
    if (url && (!/^https?:\/\//i.test(url) || url.length > 2048)) {
      return res.status(400).json({ error: 'Invalid Immich URL.', code: 400, reason: 'immich_url_invalid' });
    }
    cfgSet('immich_url', url);
  }
  if (body.albumId !== undefined && !process.env.IMMICH_SCREENSAVER_ALBUM_ID) {
    const albumId = String(body.albumId).trim();
    if (albumId && !UUID_RE.test(albumId)) {
      return res.status(400).json({ error: 'Invalid album ID.', code: 400, reason: 'immich_album_id_invalid' });
    }
    cfgSet('immich_screensaver_album_id', albumId);
  }
  if (typeof body.apiKey === 'string' && body.apiKey && !process.env.IMMICH_API_KEY) {
    if (body.apiKey.length > 1000) {
      return res.status(400).json({ error: 'Invalid API key.', code: 400, reason: 'immich_api_key_invalid' });
    }
    cfgSet('immich_api_key', body.apiKey);
    if (!process.env.DB_ENCRYPTION_KEY) {
      log.warn('DB_ENCRYPTION_KEY is not set - the Immich API key is stored in an unencrypted database.');
    }
  } else if (body.clearApiKey === true && !process.env.IMMICH_API_KEY) {
    cfgSet('immich_api_key', '');
  }
  const cfg = config();
  res.json({ data: { enabled: cfg.enabled, apiKeySet: Boolean(cfg.apiKey) } });
});

router.post('/test', requireAdmin, validateRequest(), async (_req, res) => {
  const cfg = config();
  if (!cfg.enabled) {
    return res.status(400).json({ error: 'Immich is not configured.', code: 400, reason: 'immich_not_configured' });
  }
  try {
    if (cfg.albumId) {
      // One month answers whether the album can be read at all, as `size: 1` does below.
      const [first] = await albumBuckets(cfg);
      const photoCount = first ? (await bucketPhotos(cfg, first.timeBucket)).length : 0;
      return res.json({ data: { ok: true, photoCount } });
    }
    const response = await immichFetch(immichUrl(cfg.baseUrl, '/search/random'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey },
      body: JSON.stringify({ size: 1, type: 'IMAGE' }),
    });
    if (!response.ok) throw new ImmichStatusError(response.status);
    const assets = response.json();
    res.json({ data: { ok: true, photoCount: Array.isArray(assets) ? assets.length : 0 } });
  } catch (error) {
    if (error instanceof ImmichStatusError) {
      if (error.status === 401 || error.status === 403) {
        return res.status(502).json({ error: 'Immich refused the API key.', code: 502, reason: 'immich_api_key_rejected' });
      }
      return res.status(502).json({
        error: `Immich returned ${error.status}.`,
        code: 502,
        reason: 'immich_http_status',
        params: { status: error.status },
      });
    }
    log.warn('Immich connection test failed:', error.message);
    res.status(502).json({ error: 'Could not connect to Immich.', code: 502, reason: 'immich_unreachable' });
  }
});

router.get('/photos', validateRequest(), async (_req, res) => {
  const cfg = config();
  if (!cfg.enabled) return res.json({ data: { enabled: false, photos: [] } });

  try {
    if (cfg.albumId) return res.json({ data: { enabled: true, photos: await albumPhotos(cfg) } });
    const response = await immichFetch(immichUrl(cfg.baseUrl, '/search/random'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey },
      body: JSON.stringify({ size: PHOTOS_PER_START, type: 'IMAGE' }),
    });
    if (!response.ok) throw new Error(`Immich returned ${response.status}`);
    const assets = response.json();
    const photos = (Array.isArray(assets) ? assets : [])
      .filter((asset) => UUID_RE.test(asset?.id))
      .map((asset) => ({
        id: asset.id,
        takenAt: asset.localDateTime || asset.fileCreatedAt || null,
        takenOn: dayOf(asset.localDateTime),
        city: asset.exifInfo?.city || null,
        country: asset.exifInfo?.country || null,
      }));
    res.json({ data: { enabled: true, photos } });
  } catch (error) {
    log.warn('Could not load Immich screensaver photos:', error.message);
    res.status(502).json({ error: 'Immich is unavailable.', code: 502 });
  }
});

// Die Kennung ist eine UUID (#2810): eine andere Form ist ein 400 vor dem 404
// "nicht eingerichtet" (validateRequest(), dasselbe Muster wie UUID_RE, aus
// SCREENSAVER_PHOTO_ID_PATTERN). Das Schema ist der einzige Riegel, bevor die
// Kennung in den Immich-Pfad geht; ein eigener Pruefer hier waere unerreichbar.
router.get('/photos/:id', validateRequest(), async (req, res) => {
  const cfg = config();
  if (!cfg.enabled) return res.status(404).end();

  try {
    // Preview avoids Immich's fullsize redirect, which would additionally require
    // asset.download permission and is unnecessarily large for a tablet display.
    const response = await immichFetch(immichUrl(cfg.baseUrl, `/assets/${req.params.id}/thumbnail?size=preview`), {
      headers: { 'x-api-key': cfg.apiKey },
    });
    if (!response.ok) throw new Error(`Immich returned ${response.status}`);
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) throw new Error('Immich returned a non-image response');
    res.set('Content-Type', contentType);
    // Familienfotos bleiben nicht als Kopie im Browser-Cache des Geraets
    // liegen; der Schoner holt jedes Foto bei Bedarf neu.
    res.set('Cache-Control', 'no-store');
    res.send(response.bytes);
  } catch (error) {
    log.warn('Could not proxy Immich thumbnail:', error.message);
    res.status(502).end();
  }
});

/** True when Immich is configured well enough to serve photos. */
export function isScreensaverEnabled() {
  return config().enabled;
}

export const __test = { config, immichUrl, staysOnServer };
export default router;
