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
// GET /albums/:id used to return every participant's assets, the way
// Immich's own UI renders the album, but Immich v3.0.0 dropped `assets` from
// that response (only `assetCount` is left; confirmed on v4.0.1). The
// timeline - GET /timeline/buckets then GET /timeline/bucket, both with
// albumId and no userId - still checks album access instead of filtering by
// owner, on an API key that only has the asset.read scope it already needs
// for /photos/:id. Its bucket answers are parallel arrays, one entry per
// asset at the same index in each; only `id` and `isImage` are read here, so
// an album photo carries no date or place the way a library one does.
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
 * GET /timeline/buckets?albumId=..., the response as immichFetch() gives it.
 * @param {ReturnType<typeof config>} cfg
 */
function fetchTimelineBuckets(cfg) {
  return immichFetch(immichUrl(cfg.baseUrl, `/timeline/buckets?albumId=${cfg.albumId}`), { headers: { 'x-api-key': cfg.apiKey } });
}

/**
 * GET /timeline/bucket for one bucket GET /timeline/buckets named, as immichFetch() gives it.
 * @param {ReturnType<typeof config>} cfg
 * @param {string} timeBucket
 */
function fetchTimelineBucket(cfg, timeBucket) {
  return immichFetch(
    immichUrl(cfg.baseUrl, `/timeline/bucket?albumId=${cfg.albumId}&timeBucket=${encodeURIComponent(timeBucket)}`),
    { headers: { 'x-api-key': cfg.apiKey } },
  );
}

/**
 * The IMAGE asset ids of an already-fetched, ok bucket response.
 * @param {Awaited<ReturnType<typeof immichFetch>>} response
 * @returns {string[]}
 */
function bucketImageIds(response) {
  const page = response.json();
  const ids = Array.isArray(page?.id) ? page.id : [];
  const isImage = Array.isArray(page?.isImage) ? page.isImage : [];
  return ids.filter((/** @type {unknown} */ _id, /** @type {number} */ i) => isImage[i] === true);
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

/**
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string, string>, body?: string }} [options]
 */
async function immichFetch(url, options = {}) {
  const response = await safeRequest(url, {
    ...options,
    // IMMICH_URL wins over the setting (config()), so where it is set it is the target.
    lookup: homeTargetLookup(ENV_ALLOW_PRIVATE_NETWORK, { fromEnv: Boolean(process.env.IMMICH_URL) }),
    mayFollow: staysOnServer,
    idleTimeout: 12_000,
  });
  // Read at once: an unread answer keeps the socket open.
  const bytes = await readBuffer(response.body);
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
      const bucketsResponse = await fetchTimelineBuckets(cfg);
      if (bucketsResponse.status === 401 || bucketsResponse.status === 403) {
        return res.status(502).json({ error: 'Immich refused the API key.', code: 502, reason: 'immich_api_key_rejected' });
      }
      if (!bucketsResponse.ok) {
        return res.status(502).json({
          error: `Immich returned ${bucketsResponse.status}.`,
          code: 502,
          reason: 'immich_http_status',
          params: { status: bucketsResponse.status },
        });
      }
      const buckets = bucketsResponse.json();
      const first = Array.isArray(buckets) ? buckets[0] : undefined;
      // One bucket answers whether Immich can read the album at all, the way
      // the library path's own size:1 only checks for one photo, not a count
      // of the whole library.
      const photoCount = first ? bucketImageIds(await fetchTimelineBucket(cfg, first.timeBucket)).length : 0;
      return res.json({ data: { ok: true, photoCount } });
    }
    const response = await immichFetch(immichUrl(cfg.baseUrl, '/search/random'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey },
      body: JSON.stringify({ size: 1, type: 'IMAGE' }),
    });
    if (response.status === 401 || response.status === 403) {
      return res.status(502).json({ error: 'Immich refused the API key.', code: 502, reason: 'immich_api_key_rejected' });
    }
    if (!response.ok) {
      return res.status(502).json({
        error: `Immich returned ${response.status}.`,
        code: 502,
        reason: 'immich_http_status',
        params: { status: response.status },
      });
    }
    const assets = response.json();
    res.json({ data: { ok: true, photoCount: Array.isArray(assets) ? assets.length : 0 } });
  } catch (error) {
    log.warn('Immich connection test failed:', error.message);
    res.status(502).json({ error: 'Could not connect to Immich.', code: 502, reason: 'immich_unreachable' });
  }
});

router.get('/photos', validateRequest(), async (_req, res) => {
  const cfg = config();
  if (!cfg.enabled) return res.json({ data: { enabled: false, photos: [] } });

  try {
    if (cfg.albumId) {
      const bucketsResponse = await fetchTimelineBuckets(cfg);
      if (!bucketsResponse.ok) throw new Error(`Immich returned ${bucketsResponse.status}`);
      const buckets = bucketsResponse.json();
      const ids = /** @type {string[]} */ ([]);
      // Stop once there is enough to shuffle a full screen from - an album can
      // span years of buckets, and the person waiting for a screensaver should
      // not wait for all of them.
      for (const bucket of Array.isArray(buckets) ? buckets : []) {
        if (ids.length >= 60) break;
        const bucketResponse = await fetchTimelineBucket(cfg, bucket.timeBucket);
        if (!bucketResponse.ok) throw new Error(`Immich returned ${bucketResponse.status}`);
        ids.push(...bucketImageIds(bucketResponse));
      }
      // The timeline's bucket answers carry no date or place (comment above
      // fetchTimelineBuckets) - an album photo shows without them.
      const photos = shuffled(ids).slice(0, 30)
        .filter((id) => UUID_RE.test(id))
        .map((id) => ({ id, takenAt: null, city: null, country: null }));
      return res.json({ data: { enabled: true, photos } });
    }
    const response = await immichFetch(immichUrl(cfg.baseUrl, '/search/random'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': cfg.apiKey },
      body: JSON.stringify({ size: 30, type: 'IMAGE' }),
    });
    if (!response.ok) throw new Error(`Immich returned ${response.status}`);
    const assets = response.json();
    const photos = (Array.isArray(assets) ? assets : [])
      .filter((asset) => UUID_RE.test(asset?.id))
      .map((asset) => ({
        id: asset.id,
        takenAt: asset.localDateTime || asset.fileCreatedAt || null,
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
