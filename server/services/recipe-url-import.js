/**
 * Module: Generic schema.org JSON-LD recipe URL importer (#1890)
 * Purpose: Fetches a single web page safely (SSRF-guarded, strict limits on
 *          size, timeout, redirects, and content type), extracts the first
 *          schema.org `Recipe` JSON-LD node (including inside `@graph`), maps
 *          it to a Yuvomi recipe draft, and optionally fetches the recipe image
 *          through the same SSRF guard and upload limits.
 *
 *          Never writes to the database and never scrapes visible HTML or
 *          per-site layouts. Ingredient lines stay whole in `name` with
 *          `quantity: null` (docs/DECISIONS.md Entry 8).
 *
 * Dependencies: node:http, node:https, node:net, server/utils/ssrf.js, server/utils/http.js,
 *               server/utils/file-signature.js, server/api/formats.ts,
 *               server/services/recipe-providers/markup-text.js,
 *               server/services/recipe-providers/categorize.js,
 *               server/services/recipe-url-portions.js
 *               (pure: NEVER imports server/db.js).
 */

import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import {
  BlockedAddressError,
  createGuardedLookup,
  isBlockedAddress,
  isBlockedHostname,
  normalizeHostname,
} from '../utils/ssrf.js';
import { safeRequest } from '../utils/http.js';
import { contentMatchesMime } from '../utils/file-signature.js';
import { MAX_UPLOAD_BYTES } from '../utils/upload-limit.js';
import { MAX_PREPARATION, MAX_TEXT, MAX_TITLE, MAX_URL } from '../api/formats.ts';
import { MAX_INGREDIENTS } from '../openapi/array-limits.js';
import { markupToText, numberedSteps } from './recipe-providers/markup-text.js';
import { categorizeIngredient } from './recipe-providers/categorize.js';
import { readNutrition, readServings } from './recipe-url-portions.js';

const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB HTML cap
const MAX_IMAGE_DATA_URL_LENGTH = 6_990_507; // matches MAX_RECIPE_IMAGE_LENGTH in routes/recipes.js
// Bound raw fetched image bytes by both the server upload limit and the recipe image column cap.
const MAX_IMAGE_BYTES = Math.min(MAX_UPLOAD_BYTES, Math.floor((MAX_IMAGE_DATA_URL_LENGTH - 64) * 3 / 4));
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 10_000;
const IMAGE_TIMEOUT_MS = 8_000;

// Agents that keep no connection open, see the calls of safeRequest() below.
const FRESH_CONNECTIONS = { http: new http.Agent({ keepAlive: false }), https: new https.Agent({ keepAlive: false }) };

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_HTML_MIMES = new Set(['text/html', 'application/xhtml+xml']);
const ALLOWED_IMAGE_MIMES = new Map([
  ['image/jpeg', 'image/jpeg'],
  ['image/jpg', 'image/jpeg'],
  ['image/png', 'image/png'],
  ['image/webp', 'image/webp'],
  ['image/gif', 'image/gif'],
]);

const MAX_WALK_DEPTH = 20;
const MAX_IMAGE_URL_CHARS = 4000; // longer than the address of any real picture
const MAX_ID_NODES = 10_000; // nodes searched for the target of an `@id`

// Everything below is page-controlled and goes through `markupToText()`, whose
// patterns cost quadratic time on unclosed markup. So each string is clipped
// BEFORE it is read, and so is the number of strings.
const MAX_LINE_CHARS = 1000; // title, step name, section heading, ingredient
const MAX_STEP_CHARS = 4000;
const MAX_STEPS = 200;
const MAX_INSTRUCTION_CHARS = MAX_PREPARATION * 2; // all steps together, markup included

/**
 * The first `max` characters of a string, `''` for anything else.
 * @param {unknown} value
 * @param {number} max
 */
const clip = (value, max) => (typeof value === 'string' ? value.slice(0, max).trim() : '');

export class RecipeUrlImportError extends Error {
  /**
   * @param {string} message
   * @param {number} status
   * @param {string} reason
   * @param {Record<string, number> | null} [params]
   */
  constructor(message, status, reason, params = null) {
    super(message);
    this.name = 'RecipeUrlImportError';
    this.status = status;
    this.reason = reason;
    this.params = params;
  }
}

/**
 * Validate a candidate import URL: non-empty string, <= MAX_URL, valid URL,
 * `http:` or `https:` scheme, and (unless `allowPrivate`) not a blocked host
 * or private/reserved IP literal.
 * @param {unknown} rawUrl
 * @param {{ allowPrivate?: boolean }} [opts]
 * @returns {string} normalized URL string
 */
export function validateImportUrl(rawUrl, { allowPrivate = false } = {}) {
  if (typeof rawUrl !== 'string') {
    throw new RecipeUrlImportError('Enter a valid http:// or https:// URL.', 400, 'recipes_import_url_invalid');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_URL) {
    throw new RecipeUrlImportError('Enter a valid http:// or https:// URL.', 400, 'recipes_import_url_invalid');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new RecipeUrlImportError('Enter a valid http:// or https:// URL.', 400, 'recipes_import_url_invalid');
  }
  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new RecipeUrlImportError('Only http:// and https:// URLs are supported.', 400, 'recipes_import_url_invalid');
  }
  // No login for a site (#1890): node would send the credentials, and the
  // recipe's source link would keep them.
  if (parsed.username || parsed.password) {
    throw new RecipeUrlImportError('Enter a valid http:// or https:// URL.', 400, 'recipes_import_url_invalid');
  }
  // Encoding can make it longer than the recipe's link field takes.
  if (parsed.href.length > MAX_URL) {
    throw new RecipeUrlImportError('Enter a valid http:// or https:// URL.', 400, 'recipes_import_url_invalid');
  }
  if (!allowPrivate) {
    const host = normalizeHostname(parsed.hostname);
    if (isBlockedHostname(host) || (isIP(host) !== 0 && isBlockedAddress(host))) {
      throw new RecipeUrlImportError('This address cannot be fetched.', 400, 'recipes_import_blocked');
    }
  }
  return parsed.href;
}

/**
 * Normalize a source URL for duplicate matching: strips `#fragment`, trims
 * whitespace, lowercases scheme/host (via `URL`), and drops trailing slashes
 * on non-root paths so `https://example.com/r` and `https://example.com/r/`
 * match.
 * @param {unknown} rawUrl
 * @returns {string}
 */
export function canonicalSourceUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    u.hash = '';
    const trimmedPath = u.pathname.replace(/\/+$/, '');
    u.pathname = trimmedPath || '/';
    return u.href;
  } catch {
    return s.replace(/#.*$/, '').replace(/\/+$/, '');
  }
}

/**
 * @typedef {(
 *   hostname: string,
 *   options: import('node:dns').LookupAllOptions,
 *   callback: (error: NodeJS.ErrnoException | null, addresses: import('node:dns').LookupAddress[]) => void,
 * ) => void} DnsLookupFn
 */

/**
 * Lookup wrapper that enforces both hostname and resolved IP blocking on
 * every connection hop (initial request and every redirect). The check runs on
 * the address the socket connects to, so DNS rebinding has no second answer.
 * `connectLookup` replaces it in tests that serve from a local fixture.
 * @param {{ allowPrivate?: boolean, lookup?: DnsLookupFn }} [opts]
 */
export function createImportLookup({ allowPrivate = false, lookup } = {}) {
  const inner = createGuardedLookup({ allowPrivate, lookup });
  if (allowPrivate) return inner;
  /**
   * @param {string} hostname
   * @param {any} options
   * @param {(err: Error | null, address?: any, family?: number) => void} callback
   */
  return (hostname, options, callback) => {
    if (typeof options === 'function') {
      callback = options;
      options = {};
    }
    if (isBlockedHostname(hostname)) {
      return callback(new BlockedAddressError(hostname));
    }
    return inner(hostname, options, callback);
  };
}

/**
 * Extract the MIME type token (lowercased, without parameters) from a
 * `Content-Type` header.
 * @param {string | null | undefined} value
 * @returns {string}
 */
function headerMime(value) {
  return String(value || '').split(';')[0].trim().toLowerCase();
}

/**
 * Extract a declared charset from a `Content-Type` header, if present.
 * @param {string | null | undefined} value
 * @returns {string | null}
 */
function headerCharset(value) {
  const match = /;\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(String(value || ''));
  return (match?.[1] || match?.[2] || match?.[3] || '').trim() || null;
}

/**
 * Decode an HTML byte buffer using the declared charset when supported,
 * falling back cleanly to UTF-8.
 * @param {Buffer} buffer
 * @param {string | null} charset
 * @returns {string}
 */
function decodeHtmlBuffer(buffer, charset) {
  if (charset) {
    try {
      return new TextDecoder(charset).decode(buffer);
    } catch {
      // Unsupported charset label - fall back to UTF-8.
    }
  }
  return buffer.toString('utf8');
}

/**
 * Read a response body stream up to `maxBytes`, aborting early if exceeded.
 * @param {any} stream
 * @param {number} maxBytes
 * @param {() => Error} onTooLarge
 * @returns {Promise<Buffer>}
 */
async function drainBodyWithLimit(stream, maxBytes, onTooLarge) {
  const chunks = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > maxBytes) {
      if (typeof stream.destroy === 'function') stream.destroy();
      throw onTooLarge();
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, total);
}

/**
 * Return true when an error (or its cause chain) is a timeout error.
 * @param {unknown} err
 * @returns {boolean}
 */
function isTimeoutError(err) {
  let current = err;
  for (let i = 0; i < 4 && current && typeof current === 'object'; i += 1) {
    const e = /** @type {{ name?: string, cause?: unknown }} */ (current);
    if (e.name === 'TimeoutError') return true;
    if (e.name === 'AbortError' && /** @type {{ name?: string } | undefined} */ (e.cause)?.name === 'TimeoutError') {
      return true;
    }
    current = e.cause;
  }
  return false;
}

/**
 * Return true when a script tag's attribute string declares
 * `type="application/ld+json"` (with optional charset or quotes).
 * @param {string} attrs
 * @returns {boolean}
 */
function isJsonLdScriptAttrs(attrs) {
  const typeMatch = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attrs);
  if (!typeMatch) return false;
  const rawType = typeMatch[1] ?? typeMatch[2] ?? typeMatch[3] ?? '';
  return headerMime(rawType) === 'application/ld+json';
}

/**
 * Parse every `<script type="application/ld+json">` block from an HTML string.
 * Malformed JSON blocks are skipped so one broken block does not hide a valid
 * `Recipe` block elsewhere on the page.
 * @param {string} html
 * @returns {unknown[]}
 */
export function extractJsonLdBlocks(html) {
  const source = String(html || '');
  const blocks = [];
  // Two forward-only searches instead of one `<script>...</script>` pattern:
  // that one rescans the rest of the page from every unclosed `<script`.
  const open = /<script(?=[\s/>])/gi;
  const close = /<\/script(?=[\s/>])/gi;
  while (open.exec(source) !== null) {
    const tagEnd = source.indexOf('>', open.lastIndex);
    if (tagEnd < 0) break;
    close.lastIndex = tagEnd + 1;
    const end = close.exec(source);
    if (!end) break;
    const attrs = source.slice(open.lastIndex, tagEnd);
    open.lastIndex = close.lastIndex;
    if (!isJsonLdScriptAttrs(attrs)) continue;
    let body = source.slice(tagEnd + 1, end.index).trim();
    // Optional comment and CDATA wrappers some CMS templates emit.
    for (const [head, tail] of [['<!--', '-->'], ['<![CDATA[', ']]>']]) {
      if (body.startsWith(head)) body = body.slice(head.length);
      if (body.endsWith(tail)) body = body.slice(0, -tail.length);
      body = body.trim();
    }
    if (!body) continue;
    try {
      blocks.push(JSON.parse(body));
    } catch {
      // A broken block does not hide a valid one elsewhere on the page.
    }
  }
  return blocks;
}

/**
 * Return true if a schema.org `@type` string represents `Recipe`.
 * Accepts `"Recipe"`, `"schema:Recipe"`, `"http://schema.org/Recipe"`, and
 * `"https://schema.org/Recipe"`.
 * @param {unknown} value
 * @returns {boolean}
 */
function isRecipeTypeValue(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed === 'Recipe'
    || trimmed === 'schema:Recipe'
    || /^https?:\/\/schema\.org\/Recipe$/i.test(trimmed);
}

/**
 * Return true if a JSON-LD node has `@type` matching `Recipe` (string or array).
 * @param {unknown} node
 * @returns {boolean}
 */
function isRecipeNode(node) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return false;
  const type = /** @type {Record<string, unknown>} */ (node)['@type'];
  if (Array.isArray(type)) return type.some(isRecipeTypeValue);
  return isRecipeTypeValue(type);
}

/** The name of a `Recipe` node as the title of a draft, '' without one. @param {Record<string, any>} node */
const recipeTitle = (node) => markupToText(clip(node.name, MAX_LINE_CHARS)).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);

/**
 * Every schema.org `Recipe` node inside parsed JSON-LD blocks, in the order of
 * the document, walking arrays, `@graph` and `mainEntity`.
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {Generator<Record<string, any>>}
 */
function* recipeNodes(value, depth = 0) {
  if (depth > MAX_WALK_DEPTH || !value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) yield* recipeNodes(item, depth + 1);
    return;
  }
  const obj = /** @type {Record<string, any>} */ (value);
  if (isRecipeNode(obj)) {
    yield obj;
    return;
  }
  for (const key of ['@graph', 'mainEntity']) yield* recipeNodes(obj[key], depth + 1);
}

/**
 * The first `Recipe` node with a name. A node before it that only refers to
 * another one (`{ "@type": "Recipe", "@id": "..." }`) decides which: the one
 * with that `@id`, if the document holds it.
 * @param {unknown} value
 * @returns {Record<string, any> | null}
 */
export function findRecipeNode(value) {
  let first = null;
  let wanted = null;
  for (const node of recipeNodes(value)) {
    const id = typeof node['@id'] === 'string' ? node['@id'] : null;
    if (first && id !== wanted) continue;
    if (recipeTitle(node)) {
      if (wanted === null || id === wanted) return node;
      first = node;
    } else if (!first) {
      wanted ??= id;
    }
  }
  return first;
}

/**
 * Map a single instruction entry (string or `HowToStep`) into the shape
 * expected by `numberedSteps()`.
 * @param {unknown} entry
 * @param {string | undefined} sectionTitle
 * @returns {{ title?: string, summary?: string, text: string } | null}
 */
function toStepEntry(entry, sectionTitle) {
  const obj = /** @type {Record<string, unknown>} */ (
    typeof entry === 'string' ? { text: entry } : (entry || {}));
  const text = clip(obj.text, MAX_STEP_CHARS);
  const name = clip(obj.name, MAX_LINE_CHARS);
  if (!text && !name) return null;
  const step = /** @type {{ title?: string, summary?: string, text: string }} */ ({
    text: text || name,
  });
  // Many sites fill `name` with the start of `text`: that is not a heading.
  const stem = name.replace(/(?:\.{3}|…)$/, '');
  if (name && text && !text.startsWith(stem)) step.summary = name;
  if (sectionTitle) step.title = sectionTitle;
  return step;
}

/** Whether `clip()` with this limit loses something. @param {unknown} value @param {number} max */
const clips = (value, max) => typeof value === 'string' && value.trim().length > max;

/**
 * Turn `recipeInstructions` (string, `HowToStep`, `HowToSection`, `ItemList`, or
 * lists of them) into plain text. One string stays the text it is; a list gets
 * numbered steps from the shared `numberedSteps()` helper. `cut`: a limit left
 * something out, be it the one of the recipe field (`MAX_PREPARATION`) or one
 * of this reader (steps, length of a step, markup).
 * @param {unknown} raw
 * @returns {{ text: string | null, cut: boolean }}
 */
function readInstructions(raw) {
  if (typeof raw === 'string') {
    // Clipped before the markup goes: markupToText() is quadratic on hostile markup.
    const text = markupToText(clip(raw, MAX_PREPARATION));
    return { text: text.slice(0, MAX_PREPARATION) || null, cut: clips(raw, MAX_PREPARATION) || text.length > MAX_PREPARATION };
  }
  /** @type {Array<{ title?: string, summary?: string, text: string }>} */
  const steps = [];
  let chars = 0;
  let cut = false;
  const isFull = () => steps.length >= MAX_STEPS || chars >= MAX_INSTRUCTION_CHARS;
  /**
   * @param {unknown} node
   * @param {string | undefined} sectionTitle
   * @param {number} depth
   */
  const collect = (node, sectionTitle, depth) => {
    if (depth > MAX_WALK_DEPTH || !node || (cut && isFull())) return;
    if (Array.isArray(node)) {
      for (const item of node) collect(item, sectionTitle, depth + 1);
      return;
    }
    const obj = /** @type {Record<string, any>} */ (node);
    if (typeof node === 'object') {
      if (obj.itemListElement !== undefined) {
        collect(obj.itemListElement, clip(obj.name, MAX_LINE_CHARS) || sectionTitle, depth + 1);
        return;
      }
      if (obj.item !== undefined) { // ListItem
        collect(obj.item, sectionTitle, depth + 1);
        return;
      }
    }
    const entry = toStepEntry(node, sectionTitle);
    if (!entry) return;
    if (isFull()) {
      cut = true;
      return;
    }
    if (clips(typeof node === 'string' ? node : obj.text, MAX_STEP_CHARS) || clips(obj.name, MAX_LINE_CHARS)) cut = true;
    chars += entry.text.length + (entry.summary?.length ?? 0) + (entry.title?.length ?? 0);
    steps.push(entry);
  };
  collect(raw, undefined, 0);
  const text = numberedSteps(steps);
  return { text: text?.slice(0, MAX_PREPARATION) ?? null, cut: cut || (text?.length ?? 0) > MAX_PREPARATION };
}

/** The text of `readInstructions()`. @param {unknown} raw */
export const extractInstructions = (raw) => readInstructions(raw).text;

/**
 * Map `recipeIngredient` lines to Yuvomi ingredient drafts.
 * Per docs/DECISIONS.md Entry 8, every ingredient line is kept whole in `name`
 * with `quantity: null` — never guess-split into number and unit. `cut`: there
 * were more lines, or a longer one, than a recipe may hold.
 * @param {unknown} raw
 * @returns {{ list: Array<{ name: string, quantity: null, category: string }>, cut: boolean }}
 */
function readIngredients(raw) {
  const lines = (Array.isArray(raw) ? raw : [raw]).filter((line) => typeof line === 'string' && line.trim());
  const list = [];
  let cut = false;
  // As many as a recipe may hold, or the saved form would be refused.
  let read = 0;
  for (const line of lines) {
    if (list.length >= MAX_INGREDIENTS || read >= MAX_INGREDIENTS * 2) {
      cut = true;
      break;
    }
    read += 1;
    const cleaned = markupToText(clip(line, MAX_LINE_CHARS)).replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    if (clips(line, MAX_LINE_CHARS) || cleaned.length > MAX_TITLE) cut = true;
    list.push({
      name: cleaned.slice(0, MAX_TITLE),
      quantity: null,
      category: categorizeIngredient({ foodName: cleaned }),
    });
  }
  return { list, cut };
}

/** The lines of `readIngredients()`. @param {unknown} raw */
export const extractIngredients = (raw) => readIngredients(raw).list;

/**
 * The nodes of the document that carry an address, by their `@id`: many sites
 * name the picture of a recipe only as a reference into the `@graph`
 * (`"image": { "@id": "...#primaryimage" }`). One step, never from node to
 * node, and only among the first `MAX_ID_NODES` nodes.
 * @param {unknown} blocks
 * @returns {Map<string, Record<string, unknown>>}
 */
function addressedNodes(blocks) {
  const found = new Map();
  let left = MAX_ID_NODES;
  /** @param {unknown} value @param {number} depth */
  const walk = (value, depth) => {
    if (!value || typeof value !== 'object' || depth > MAX_WALK_DEPTH || left <= 0) return;
    left -= 1;
    const node = /** @type {Record<string, unknown>} */ (value);
    const id = node['@id'];
    if (typeof id === 'string' && (node.url || node.contentUrl) && !found.has(id)) found.set(id, node);
    for (const child of Object.values(node)) walk(child, depth + 1);
  };
  walk(blocks, 0);
  return found;
}

/**
 * Resolve a single candidate image URL against `baseUrl` and keep only
 * `http:` / `https:` URLs.
 * @param {unknown} candidate
 * @param {string} baseUrl
 * @returns {string | null}
 */
function resolveHttpImageUrl(candidate, baseUrl) {
  if (typeof candidate !== 'string' || candidate.length > MAX_IMAGE_URL_CHARS) return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    const resolved = new URL(trimmed, baseUrl);
    return ALLOWED_PROTOCOLS.has(resolved.protocol) ? resolved.href : null;
  } catch {
    return null;
  }
}

/**
 * Extract the first usable `http:`/`https:` image URL from schema.org `image`
 * (string, `ImageObject`, a reference to one by `@id`, or array of these).
 * @param {unknown} raw
 * @param {string} baseUrl
 * @param {Map<string, Record<string, unknown>>} [byId] see `addressedNodes()`
 * @param {number} [depth]
 * @returns {string | null}
 */
export function extractImageUrl(raw, baseUrl, byId = new Map(), depth = 0) {
  if (!raw || depth > MAX_WALK_DEPTH) return null;
  if (typeof raw === 'string') return resolveHttpImageUrl(raw, baseUrl);
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const url = extractImageUrl(item, baseUrl, byId, depth + 1);
      if (url) return url;
    }
    return null;
  }
  if (typeof raw === 'object') {
    const given = /** @type {Record<string, unknown>} */ (raw);
    const id = String(given['@id']);
    const obj = given.url || given.contentUrl ? given : byId.get(id) ?? given;
    // One try per node: a page may name one unusable picture thousands of times.
    if (obj !== given) byId.delete(id);
    return resolveHttpImageUrl(obj.url, baseUrl) || resolveHttpImageUrl(obj.contentUrl, baseUrl);
  }
  return null;
}

/**
 * Parse a schema.org `Recipe` JSON-LD object out of HTML into a Yuvomi recipe
 * draft (without fetching the image). Returns `null` when no `Recipe` node with
 * a non-empty `name` is present.
 * @param {string} html
 * @param {string} sourceUrl
 * @param {string} [pageUrl] where the redirects ended; relative picture addresses count from here
 * @returns {{ title: string, preparation: string | null, notes: null, recipe_url: string, ingredients: Array<{ name: string, quantity: null, category: string }>, servings: number | null, nutrition: Record<string, number | null>, image_url: string | null, truncated: Array<'preparation' | 'ingredients'> } | null}
 */
export function parseRecipeFromHtml(html, sourceUrl, pageUrl = sourceUrl) {
  const blocks = extractJsonLdBlocks(html);
  const node = findRecipeNode(blocks);
  if (!node) return null;

  const preparation = readInstructions(node.recipeInstructions);
  const ingredients = readIngredients(node.recipeIngredient);
  const cleanUrl = String(sourceUrl || '').trim().slice(0, MAX_TEXT);
  return {
    title: recipeTitle(node),
    preparation: preparation.text,
    notes: null,
    recipe_url: cleanUrl,
    ingredients: ingredients.list,
    servings: readServings(node.recipeYield),
    nutrition: readNutrition(node.nutrition),
    image_url: extractImageUrl(node.image, pageUrl, addressedNodes(blocks)),
    truncated: [
      ...(preparation.cut ? /** @type {const} */ (['preparation']) : []),
      ...(ingredients.cut ? /** @type {const} */ (['ingredients']) : []),
    ],
  };
}

/**
 * Fetch an HTML page safely through the SSRF guard with strict size, timeout,
 * redirect, and content-type limits.
 * @param {string} url
 * @param {{ allowPrivate?: boolean, lookup?: DnsLookupFn, connectLookup?: Function, timeoutMs?: number, maxBytes?: number, maxRedirects?: number, onPageUrl?: (url: string) => void }} [opts]
 * @returns {Promise<string>}
 */
export async function fetchHtmlPage(url, {
  allowPrivate = false,
  lookup,
  connectLookup,
  timeoutMs = FETCH_TIMEOUT_MS,
  maxBytes = MAX_HTML_BYTES,
  maxRedirects = MAX_REDIRECTS,
  onPageUrl,
} = {}) {
  const guardedLookup = connectLookup ?? createImportLookup({ allowPrivate, lookup });
  // Asked besides the error: a body cut off by the limit may only say ECONNRESET.
  const signal = AbortSignal.timeout(timeoutMs);
  let res;
  try {
    res = await safeRequest(url, {
      headers: {
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        'Accept-Language': 'en,de;q=0.8,*/*;q=0.5',
      },
      lookup: guardedLookup,
      // A fresh connection per hop: a pooled socket would skip the lookup.
      agents: FRESH_CONNECTIONS,
      signal,
      maxRedirects,
    });
  } catch (err) {
    if (err instanceof BlockedAddressError) {
      throw new RecipeUrlImportError('This address cannot be fetched.', 400, 'recipes_import_blocked');
    }
    if (isTimeoutError(err) || signal.aborted) {
      throw new RecipeUrlImportError('The website took too long to respond.', 504, 'recipes_import_timeout');
    }
    throw new RecipeUrlImportError('The website could not be reached.', 502, 'recipes_import_unreachable');
  }

  if (!res.ok) {
    res.body?.destroy?.();
    throw new RecipeUrlImportError(
      `The website answered with HTTP ${res.status}.`,
      502,
      'recipes_import_http_status',
      { status: res.status },
    );
  }

  onPageUrl?.(res.url);

  const contentType = res.headers.get('content-type');
  const mime = headerMime(contentType);
  if (!ALLOWED_HTML_MIMES.has(mime)) {
    res.body?.destroy?.();
    throw new RecipeUrlImportError('This page is not an HTML document.', 422, 'recipes_import_not_html');
  }

  const declaredLength = parseInt(res.headers.get('content-length') || '0', 10);
  if (declaredLength > maxBytes) {
    res.body?.destroy?.();
    throw new RecipeUrlImportError('This page is too large to import.', 422, 'recipes_import_too_large');
  }

  try {
    const buf = await drainBodyWithLimit(
      res.body,
      maxBytes,
      () => new RecipeUrlImportError('This page is too large to import.', 422, 'recipes_import_too_large'),
    );
    return decodeHtmlBuffer(buf, headerCharset(contentType));
  } catch (err) {
    if (err instanceof RecipeUrlImportError) throw err;
    if (isTimeoutError(err) || signal.aborted) {
      throw new RecipeUrlImportError('The website took too long to respond.', 504, 'recipes_import_timeout');
    }
    throw new RecipeUrlImportError('The website could not be reached.', 502, 'recipes_import_unreachable');
  }
}

/**
 * Best-effort safe fetch of a recipe image through the same SSRF guard and
 * upload limits. Returns a validated base64 data URL, or `null` whenever the
 * image is blocked, invalid, oversized, wrong MIME/signature, or unreachable.
 * @param {string | null} rawImageUrl
 * @param {{ allowPrivate?: boolean, lookup?: DnsLookupFn, connectLookup?: Function, timeoutMs?: number, maxBytes?: number, maxRedirects?: number }} [opts]
 * @returns {Promise<string | null>}
 */
export async function fetchRecipeImage(rawImageUrl, {
  allowPrivate = false,
  lookup,
  connectLookup,
  timeoutMs = IMAGE_TIMEOUT_MS,
  maxBytes = MAX_IMAGE_BYTES,
  maxRedirects = MAX_REDIRECTS,
} = {}) {
  if (!rawImageUrl) return null;
  let imageUrl;
  try {
    imageUrl = validateImportUrl(rawImageUrl, { allowPrivate });
  } catch {
    return null;
  }

  const guardedLookup = connectLookup ?? createImportLookup({ allowPrivate, lookup });
  let res;
  try {
    res = await safeRequest(imageUrl, {
      headers: { Accept: 'image/webp,image/png,image/jpeg,image/gif;q=0.8' },
      lookup: guardedLookup,
      // A fresh connection per hop: a pooled socket would skip the lookup.
      agents: FRESH_CONNECTIONS,
      signal: AbortSignal.timeout(timeoutMs),
      maxRedirects,
    });
  } catch {
    return null;
  }

  if (!res.ok) {
    res.body?.destroy?.();
    return null;
  }

  const mime = ALLOWED_IMAGE_MIMES.get(headerMime(res.headers.get('content-type')));
  if (!mime) {
    res.body?.destroy?.();
    return null;
  }

  const declaredLength = parseInt(res.headers.get('content-length') || '0', 10);
  if (declaredLength > maxBytes) {
    res.body?.destroy?.();
    return null;
  }

  let buffer;
  try {
    buffer = await drainBodyWithLimit(res.body, maxBytes, () => new Error('Image too large'));
  } catch {
    return null;
  }

  if (!buffer.length || !contentMatchesMime(buffer, mime)) return null;
  const dataUrl = `data:${mime};base64,${buffer.toString('base64')}`;
  return dataUrl.length <= MAX_IMAGE_DATA_URL_LENGTH ? dataUrl : null;
}

/**
 * Full URL import pipeline: validate -> SSRF-guarded HTML fetch -> JSON-LD
 * `Recipe` extraction -> best-effort SSRF-guarded image fetch.
 * Never writes to the database.
 * @param {unknown} rawUrl
 * @param {{ allowPrivate?: boolean, lookup?: DnsLookupFn, connectLookup?: Function, fetchImage?: boolean, timeoutMs?: number, maxBytes?: number, maxRedirects?: number }} [opts]
 * @returns {Promise<{ title: string, preparation: string | null, notes: null, recipe_url: string, ingredients: Array<{ name: string, quantity: null, category: string }>, servings: number | null, nutrition: Record<string, number | null>, image_data: string | null, truncated: Array<'preparation' | 'ingredients'> }>}
 */
export async function importRecipeFromUrl(rawUrl, opts = {}) {
  const {
    allowPrivate = false,
    lookup,
    connectLookup,
    fetchImage = true,
    timeoutMs = FETCH_TIMEOUT_MS,
    maxBytes = MAX_HTML_BYTES,
    maxRedirects = MAX_REDIRECTS,
  } = opts;
  const url = validateImportUrl(rawUrl, { allowPrivate });
  let pageUrl = url;
  const html = await fetchHtmlPage(url, {
    allowPrivate, lookup, connectLookup, timeoutMs, maxBytes, maxRedirects, onPageUrl: (u) => { pageUrl = u; },
  });
  const parsed = parseRecipeFromHtml(html, url, pageUrl);
  if (!parsed) {
    throw new RecipeUrlImportError('No recipe found on this page.', 422, 'recipes_import_no_recipe');
  }
  const imageData = fetchImage
    ? await fetchRecipeImage(parsed.image_url, { allowPrivate, lookup, connectLookup, maxRedirects })
    : null;
  return {
    title: parsed.title,
    preparation: parsed.preparation,
    notes: parsed.notes,
    recipe_url: parsed.recipe_url,
    ingredients: parsed.ingredients,
    servings: parsed.servings,
    nutrition: parsed.nutrition,
    image_data: imageData,
    truncated: parsed.truncated,
  };
}
