/**
 * Module: a content address for the files the app loads by URL
 * Purpose: Stylesheets, classic scripts and locale files keep their names, so
 *          the server answered them `no-cache` and every start asked for each
 *          one again. The build gives each an address that changes with its
 *          bytes, `/styles/tasks.css?v=<hash>`; the server answers `immutable`
 *          only when the hash is the one of the file it holds
 *          (server/utils/static-assets.js, `contentVersion` - the same hash,
 *          test:static-assets holds the two together). The `@import` of a sheet
 *          carries the address too, so the importing sheet changes with the
 *          imported one. The facades (/api.js, /i18n.js, /utils/html.js) are the
 *          third-party contract and keep their address.
 * Dependencies: node:crypto, node:fs, node:path, esbuild, ./css-parts.ts, ./static-files.ts
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { transformSync } from 'esbuild';
import { readStylesheet } from './css-parts.ts';
import { CLASSIC_SCRIPTS } from './static-files.ts';

/** The id of the JSON block in dist/index.html: path -> version, read by utils/asset-url.ts and lang-init.js. */
export const VERSION_BLOCK_ID = 'yuvomi-file-versions';

export const contentVersion = (bytes: Buffer | string): string => createHash('sha1').update(bytes).digest('base64url').slice(0, 12);

const isSheet = (rel: string): boolean => rel.startsWith('styles/') && rel.endsWith('.css');
const isLocale = (rel: string): boolean => /^locales\/[^/]+\.json$/.test(rel);

/** Does `rel` (relative to public/) get a versioned address? */
export const isVersioned = (rel: string): boolean => isSheet(rel) || isLocale(rel) || rel === 'lucide.min.js' || CLASSIC_SCRIPTS.includes(rel);

const IMPORT_URL = /(@import\s+url\(\s*['"]?)\/(styles\/[\w.-]+\.css)(?=['"]?\s*\))/g;

/**
 * A stylesheet as it goes to dist/: parts joined, minified, source map beside it.
 * `addressOf` rewrites the address of each imported sheet; without it the
 * imports stay as written.
 */
export function renderStylesheet(publicDir: string, rel: string, addressOf?: (imported: string) => string): { code: string; map: string } {
  const name = rel.slice(rel.lastIndexOf('/') + 1);
  let source = readStylesheet(join(publicDir, rel));
  if (addressOf) source = source.replace(IMPORT_URL, (_all, before: string, imported: string) => `${before}${addressOf(imported)}`);
  // esbuild, not lightningcss (Vite's CSS minifier): lightningcss folds a
  // hand-written pair `-webkit-backdrop-filter` + `backdrop-filter` into one
  // line and shortens the @supports condition that names both, and merges and
  // rewrites declarations elsewhere - 157 losses over the sheets, no glass in
  // Chrome and Firefox (document-guards probe 12 on #2631). Safari 15.4, the
  // floor, needs the prefix, the source keeps both lines by hand, and the
  // minifier must touch neither. esbuild without a target and with whitespace
  // minification only (its syntax minifier would still merge adjacent rules with
  // equal bodies) drops comments and whitespace and nothing else; test:dist-css
  // holds every declaration and @supports condition against the source.
  const result = transformSync(source, {
    loader: 'css', minifyWhitespace: true, minifySyntax: false, charset: 'utf8', sourcemap: 'external', sourcefile: name,
  });
  return { code: `${result.code.trimEnd()}\n/*# sourceMappingURL=${name}.map */\n`, map: result.map };
}

export interface VersionedFile {
  /** `/<rel>?v=<hash>`. */
  url: string;
  /** The bytes of dist/<rel>. */
  content: Buffer;
  map?: string;
}

/**
 * Every file of `copied` that gets a versioned address, with the bytes the build
 * writes. A sheet is rendered after the sheets it imports: its own hash covers
 * their addresses. `contentOf` gives the bytes of a file that is not a sheet.
 */
export function versionedFiles(publicDir: string, copied: readonly string[], contentOf: (rel: string) => Buffer = (rel) => readFileSync(join(publicDir, rel))): Map<string, VersionedFile> {
  const known = new Set(copied.filter(isVersioned));
  const out = new Map<string, VersionedFile>();
  const open = new Set<string>();
  const render = (rel: string): VersionedFile => {
    const done = out.get(rel);
    if (done) return done;
    if (!known.has(rel)) throw new Error(`[yuvomi:file-versions] ${rel} is imported and not copied`);
    if (open.has(rel)) throw new Error(`[yuvomi:file-versions] ${rel} imports itself`);
    open.add(rel);
    let content: Buffer;
    let map: string | undefined;
    if (isSheet(rel)) {
      const sheet = renderStylesheet(publicDir, rel, (imported) => render(imported).url);
      content = Buffer.from(sheet.code);
      map = sheet.map;
    } else {
      content = contentOf(rel);
    }
    const file = { url: `/${rel}?v=${contentVersion(content)}`, content, map };
    out.set(rel, file);
    return file;
  };
  for (const rel of [...known].sort()) render(rel);
  return out;
}

/**
 * index.html with the versioned addresses: every `href`/`src` of a `<link>` or
 * `<script>` that names such a file, and before lang-init.js the JSON block
 * (data, not a script: no CSP hash) with the addresses the app asks for at
 * run time - stylesheets and locale files.
 */
export function versionHtml(html: string, files: ReadonlyMap<string, VersionedFile>): string {
  const rewritten = html.replace(/(<(?:link|script)\b[^>]*?\s(?:href|src)=")\/([^"?#]+)(")/g,
    (all, before: string, rel: string, end: string) => (files.has(rel) ? `${before}${files.get(rel)!.url}${end}` : all));
  const versions = Object.fromEntries([...files]
    .filter(([rel]) => isSheet(rel) || isLocale(rel))
    .map(([rel, file]) => [`/${rel}`, file.url.slice(file.url.indexOf('?v=') + 3)])
    .sort(([a], [b]) => a!.localeCompare(b!)));
  const anchor = /<script\b[^>]*\ssrc="\/lang-init\.js[^"]*"/;
  if (!anchor.test(rewritten)) throw new Error('[yuvomi:file-versions] index.html names no /lang-init.js to put the version block before');
  return rewritten.replace(anchor, (tag) => `<script type="application/json" id="${VERSION_BLOCK_ID}">${JSON.stringify(versions)}</script>\n  ${tag}`);
}
