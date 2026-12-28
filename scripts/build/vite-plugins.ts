/**
 * Module: Vite plugins of the Yuvomi build (Phase 1a, section D)
 * Purpose: The four things Vite does not do on its own for this tree:
 *   - facades: /api.js, /i18n.js and /utils/html.js stay at their path,
 *     ungehashed and with every export (third-party module contract);
 *   - static copy: the files the app loads by URL, from COPY_LIST, with
 *     stylesheets minified one by one (the cascade order stays index.html's),
 *     and the files of npm packages from PACKAGE_COPIES - `npm run dev` serves
 *     those at the same addresses;
 *   - index.html: the router's modulepreload needs the hashed file of a page,
 *     and the start page is preloaded at low priority behind the shell;
 *   - module list: dist/.vite/modules.json names every source module in the
 *     bundle (the copy-list guard and the third-party notices read it).
 * Abhaengigkeiten: node:child_process (git ls-files), node:fs, ../build-third-party-notices.mjs, ./static-files.ts, ./file-versions.ts (CSS-Minify), vite (Typen)
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, relative, sep } from 'node:path';
import type { Plugin } from 'vite';
import { writeNotices } from '../build-third-party-notices.mjs';
import { assertPartsHaveSheet, isStylePart } from './css-parts.ts';
import { completeLocale } from './locale-files.ts';
import { renderStylesheet, versionHtml, versionedFiles, type VersionedFile } from './file-versions.ts';
import { FACADES, NOT_COPIED, PACKAGE_COPIES, copyEntryFor } from './static-files.ts';

const toPosix = (p: string): string => p.split(sep).join('/');

/** Files of PACKAGE_COPIES under /vendor/ are loaded at runtime, not bundled. */
export const isExternal = (id: string): boolean => id.startsWith('/vendor/');

/** Every file under `dir`, relative and with `/`, sorted. */
export function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(toPosix(relative(dir, full)));
    }
  };
  walk(dir);
  return out.sort();
}

/**
 * The source files under `dir`, sorted. In a git checkout: what git tracks plus
 * new files it does not ignore (`*.tsbuildinfo`, editor and sync leftovers stay
 * out, as they would in `git archive`). Without git (a tree unpacked from
 * `git archive`, the determinism check): every file.
 */
export function sourceFiles(dir: string): string[] {
  const git = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '.'], {
    cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26,
  });
  if (git.status !== 0 || git.error) return listFiles(dir);
  return [...new Set(git.stdout.split('\0').filter(Boolean))]
    .filter((rel) => existsSync(join(dir, rel)))
    .sort();
}

/** The files PACKAGE_COPIES ships: path in dist/ -> file in node_modules. Throws when a package or file is missing. */
export function packageFiles(repoRoot: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const { pkg, from, to } of PACKAGE_COPIES) {
    const source = join(repoRoot, 'node_modules', pkg, from);
    if (!existsSync(source)) throw new Error(`[yuvomi:static-copy] ${pkg}/${from} is missing - run npm ci`);
    if (from.endsWith('/')) for (const rel of listFiles(source)) files.set(to + rel, join(source, rel));
    else files.set(to, source);
  }
  return files;
}

/** The bytes of a package file as they go to dist/, by its path there. */
export function packageFileContent(rel: string, source: string): Buffer {
  const content = readFileSync(source);
  if (!PACKAGE_COPIES.some((copy) => copy.to === rel && copy.dropSourceMapLine)) return content;
  const at = content.lastIndexOf('//# sourceMappingURL=');
  if (at < 0) throw new Error(`[yuvomi:static-copy] ${rel} names no source map any more - drop dropSourceMapLine`);
  return content.subarray(0, at);
}

/**
 * Everything the build copies into dist/ - files of public/ and of npm packages -, sorted. The parts
 * of a cut stylesheet are not among them: they ship joined (css-parts.ts).
 */
export function copiedFiles(publicDir: string): string[] {
  const skip = new Set(NOT_COPIED.map((entry) => entry.path));
  const files = sourceFiles(publicDir);
  assertPartsHaveSheet(files);
  const own = files.filter((rel) => !skip.has(rel) && !isStylePart(rel) && copyEntryFor(rel) !== null);
  const foreign = [...packageFiles(join(publicDir, '..')).keys()];
  const twice = foreign.filter((rel) => own.includes(rel));
  if (twice.length) throw new Error(`[yuvomi:static-copy] in public/ and in PACKAGE_COPIES: ${twice.join(', ')}`);
  return [...own, ...foreign].sort();
}

/**
 * The facades as entries of their own, each with `preserveSignature: 'strict'`.
 * Not as `rolldownOptions.input` with a global `preserveEntrySignatures:
 * 'strict'`: measured with Vite 8.3.7, the global setting breaks the HTML entry
 * (no `index.html` in the manifest, 28 script tags instead of one).
 */
export function facadesPlugin(publicDir: string): Plugin {
  return {
    name: 'yuvomi:facades',
    apply: 'build',
    buildStart() {
      for (const file of FACADES) {
        this.emitFile({ type: 'chunk', id: join(publicDir, file), fileName: file, preserveSignature: 'strict' });
      }
    },
  };
}

/** The bytes the build writes for a copied file that is not a stylesheet: a language file is completed (locale-files.ts). */
function copiedContent(publicDir: string, rel: string, fromPackages: ReturnType<typeof packageFiles>): Buffer {
  const packageFile = fromPackages.get(rel);
  if (packageFile) return packageFileContent(rel, packageFile);
  const source = readFileSync(join(publicDir, rel));
  if (!/^locales\/[^/]+\.json$/.test(rel) || rel === 'locales/de.json') return source;
  return Buffer.from(completeLocale(JSON.parse(source.toString('utf8')), JSON.parse(readFileSync(join(publicDir, 'locales/de.json'), 'utf8'))));
}

/** The versioned files of public/ and the packages, as the build writes them (file-versions.ts). */
export function versionedBuildFiles(publicDir: string): Map<string, VersionedFile> {
  const fromPackages = packageFiles(join(publicDir, '..'));
  return versionedFiles(publicDir, copiedFiles(publicDir), (rel) => copiedContent(publicDir, rel, fromPackages));
}

/**
 * Copies COPY_LIST and PACKAGE_COPIES into the output directory; stylesheets are minified file by file, a cut one joined first.
 * `versioned`: the imports of a sheet name the versioned address (the default layout).
 */
export function staticCopyPlugin(publicDir: string, { versioned = false } = {}): Plugin {
  return {
    name: 'yuvomi:static-copy',
    apply: 'build',
    writeBundle(options) {
      const outDir = String(options.dir);
      const fromPackages = packageFiles(join(publicDir, '..'));
      const files = versioned ? versionedBuildFiles(publicDir) : new Map<string, VersionedFile>();
      for (const rel of copiedFiles(publicDir)) {
        const target = join(outDir, rel);
        mkdirSync(dirname(target), { recursive: true });
        const file = files.get(rel);
        if (rel.startsWith('styles/') && rel.endsWith('.css')) {
          const sheet = file ? { code: file.content, map: file.map } : renderStylesheet(publicDir, rel);
          writeFileSync(target, sheet.code);
          if (sheet.map) writeFileSync(`${target}.map`, sheet.map);
        } else {
          writeFileSync(target, file?.content ?? copiedContent(publicDir, rel, fromPackages));
        }
      }
    },
  };
}

const DEV_TYPES: Record<string, string> = { '.js': 'text/javascript', '.mjs': 'text/javascript' };

/**
 * `npm run dev`: the files of PACKAGE_COPIES at the addresses they have in
 * dist/. Vite serves public/, and they are not there. The import of such an
 * address stays as written, as in the build (`isExternal`).
 */
export function packageFilesDevPlugin(repoRoot: string): Plugin {
  return {
    name: 'yuvomi:package-files-dev',
    apply: 'serve',
    enforce: 'pre',
    resolveId: (id) => (isExternal(id) ? { id, external: true } : null),
    configureServer(server) {
      const files = packageFiles(repoRoot);
      server.middlewares.use((req, res, next) => {
        const rel = decodeURIComponent((req.url ?? '').split(/[?#]/)[0]!).slice(1);
        const file = files.get(rel);
        if (!file) return next();
        res.setHeader('Content-Type', DEV_TYPES[extname(file)] ?? 'application/octet-stream');
        res.end(packageFileContent(rel, file));
      });
    },
  };
}

/**
 * Marks every `<link href>` and classic `<script src>` of index.html with
 * `vite-ignore` before Vite reads the page, so Vite leaves them as they are:
 * the stylesheets stay separate files in their cascade order (the component
 * sheets slot in at `<meta name="component-styles">`), the icons keep their
 * names (manifest.json and the push handler use the same ones), and the
 * classic scripts are not modules. Their files come from COPY_LIST. Only
 * `<script type="module">` goes through the bundler. Done here and not in the
 * source, so index.html stays plain HTML for its many text readers.
 */
export function markNonModuleTags(html: string): string {
  return html.replace(/<(link|script)\b([^>]*)>/gi, (tag: string, name: string, attrs: string) => {
    if (/\bvite-ignore\b/i.test(attrs)) return tag;
    if (name.toLowerCase() === 'script' && (!/\bsrc=/i.test(attrs) || /\btype=["']?module\b/i.test(attrs))) return tag;
    if (name.toLowerCase() === 'link' && /\brel=["']?modulepreload\b/i.test(attrs)) return tag;
    const selfClosing = /\/\s*$/.test(attrs);
    const body = selfClosing ? attrs.replace(/\s*\/\s*$/, '') : attrs;
    return `<${name}${body} vite-ignore${selfClosing ? ' /' : ''}>`;
  });
}

export function nonModuleTagsPlugin(): Plugin {
  return {
    name: 'yuvomi:non-module-tags',
    apply: 'build',
    transformIndexHtml: { order: 'pre', handler: (html) => markNonModuleTags(html) },
  };
}

/** A `<script type="module" src="/...">` of index.html, up to and after its path. */
const MODULE_SCRIPT = /(<script type="module" src="\/)([^"]+)(")/g;

/**
 * The module scripts of index.html as entries of the modules layout: name in
 * the output (without the extension) -> path below public/. index.html names a
 * script by its source, a `.ts` as well as a `.js`.
 */
export function moduleScriptEntries(html: string): Record<string, string> {
  return Object.fromEntries([...html.matchAll(MODULE_SCRIPT)].map((m) => [m[2]!.replace(/\.(?:js|ts)$/, ''), m[2]!]));
}

/**
 * index.html of the modules layout: the page as it is, with the built name of a
 * `.ts` script. That layout writes every module as `[name].js`, so the source
 * path would be a 404 and the app would start without the script.
 */
export function modulesIndexHtmlPlugin(publicDir: string): Plugin {
  return {
    name: 'yuvomi:modules-index-html',
    apply: 'build',
    writeBundle(options) {
      const html = readFileSync(join(publicDir, 'index.html'), 'utf8');
      writeFileSync(join(String(options.dir), 'index.html'),
        html.replace(MODULE_SCRIPT, (_tag, before: string, path: string, end: string) => `${before}${path.replace(/\.ts$/, '.js')}${end}`));
    },
  };
}

/** Escapes JSON for a <script type="application/json"> block. */
function jsonForHtml(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/**
 * Whether a path below public/pages/ is the entry of a page: `<module>.js` or
 * `<module>/index.ts` (phase 4, decision E1), the two forms the router globs. A
 * part a folder page loads with `import()` is a chunk below pages/ too, but no
 * route names it.
 */
export function isPageEntry(pathBelowPages: string): boolean {
  return /^[^/]+\.js$/.test(pathBelowPages) || /^[^/]+\/index\.ts$/.test(pathBelowPages);
}

/**
 * For every page the chunks its chunk imports statically, directly or through
 * others, without those in `loaded` (the files index.html names). Files once,
 * pages as indexes into them: the pages share most of them.
 */
export function pageImports(
  pages: Readonly<Record<string, string>>,
  importsOf: (file: string) => readonly string[],
  loaded: ReadonlySet<string>,
): { files: string[]; pages: Record<string, number[]> } {
  const perPage = Object.entries(pages).map(([page, entry]) => {
    const seen = new Set([entry]);
    for (const file of seen) for (const dep of importsOf(file)) seen.add(dep);
    seen.delete(entry);
    return [page, [...seen].filter((file) => !loaded.has(file)).sort()] as const;
  });
  const files = [...new Set(perPage.flatMap(([, deps]) => deps))].sort();
  const at = new Map(files.map((file, index) => [file, index]));
  return {
    files: files.map((file) => `/${file}`),
    pages: Object.fromEntries(perPage.map(([page, deps]) => [page, deps.map((file) => at.get(file)!)])),
  };
}

/**
 * Versioned addresses for the stylesheets, classic scripts and locale files of
 * dist/index.html (file-versions.ts), and two additions read from the finished bundle:
 *   - `#yuvomi-page-urls`: the table "source path of a page -> built file". The
 *     router uses it only for `modulepreload`; loading a page goes through
 *     `import.meta.glob`. A JSON block is data, not a script: no CSP hash needed.
 *   - `#yuvomi-page-imports`: per page, the chunks it imports statically that the
 *     start does not load itself (`pageImports`), so warming a page also brings
 *     what it waits for when it is opened.
 *   - the start page (the overview) and its static imports as modulepreload with
 *     `fetchpriority="low"`, after the links Vite writes for the shell. That is
 *     the start chain index.html carried by hand before the build (Critique
 *     R19): without it the browser finds the overview a level later; at low
 *     priority so the first API requests do not queue behind it.
 */
export function indexHtmlPlugin(publicDir: string, startPage: string): Plugin {
  const pagesDir = `${toPosix(join(publicDir, 'pages'))}/`;
  const startId = toPosix(join(publicDir, startPage));
  return {
    name: 'yuvomi:index-html',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const bundle = ctx.bundle;
        if (!bundle) return html;
        const chunks = Object.values(bundle).filter((c) => c.type === 'chunk');
        const urls: Record<string, string> = {};
        for (const chunk of chunks) {
          if (!chunk.facadeModuleId) continue;
          const id = toPosix(chunk.facadeModuleId);
          const page = id.startsWith(pagesDir) ? id.slice(pagesDir.length) : null;
          if (page !== null && isPageEntry(page)) urls[`/pages/${page}`] = `/${chunk.fileName}`;
        }
        const sorted = Object.fromEntries(Object.entries(urls).sort(([a], [b]) => a.localeCompare(b)));

        const byFile = new Map(chunks.map((c) => [c.fileName, c]));
        const start = chunks.find((c) => c.facadeModuleId && toPosix(c.facadeModuleId) === startId);
        if (!start) throw new Error(`[yuvomi:index-html] start page ${startPage} is not in the bundle`);
        const already = new Set([...html.matchAll(/<(?:link|script)\b[^>]*\b(?:href|src)="\/([^"]+)"/g)].map((m) => m[1]));
        const order: string[] = [];
        const queue = [start.fileName];
        const seen = new Set(queue);
        while (queue.length) {
          const file = queue.shift() as string;
          if (!already.has(file)) order.push(file);
          for (const dep of byFile.get(file)?.imports ?? []) {
            if (!seen.has(dep)) { seen.add(dep); queue.push(dep); }
          }
        }
        const entries = Object.fromEntries(Object.entries(sorted).map(([page, url]) => [page, url.slice(1)]));
        const imports = pageImports(entries, (file) => byFile.get(file)?.imports ?? [], new Set([...already, ...order] as string[]));

        return {
          html: versionHtml(html, versionedBuildFiles(publicDir)),
          tags: [
            ...order.map((file) => ({
              tag: 'link',
              attrs: { rel: 'modulepreload', crossorigin: true, fetchpriority: 'low', href: `/${file}` },
              injectTo: 'head' as const,
            })),
            {
              tag: 'script',
              attrs: { type: 'application/json', id: 'yuvomi-page-urls' },
              children: jsonForHtml(sorted),
              injectTo: 'head' as const,
            },
            {
              tag: 'script',
              attrs: { type: 'application/json', id: 'yuvomi-page-imports' },
              children: jsonForHtml(imports),
              injectTo: 'head' as const,
            },
          ],
        };
      },
    },
  };
}

/**
 * Source module id as a repository path (`public/...`, `node_modules/...`), or
 * `virtual:<id>` for helpers the toolchain injects (`\0vite/preload-helper.js`,
 * `\0rolldown/runtime.js`, `\0@oxc-project+runtime@<v>/...`).
 */
function repoPath(repoRoot: string, id: string): string {
  if (id.startsWith('\0')) return `virtual:${id.slice(1)}`;
  const clean = id.split('?')[0] ?? id;
  return toPosix(relative(repoRoot, clean));
}

/**
 * dist/.vite/modules.json, sorted:
 *   - `graph`: every module the build resolved through `import`, also those whose
 *     code was inlined or shaken out (a constant like MAX_INTERVAL_COUNT leaves
 *     no module behind in a chunk) - the copy-list guard reads this;
 *   - `rendered`: the modules whose code is in a chunk - the third-party notices
 *     read this, it is what ships;
 *   - `external`: runtime imports left as they are (package files under /vendor/);
 *   - `chunks`: which modules each output chunk carries (guards that ask "is
 *     this source module in the precache" read it).
 */
export function moduleListPlugin(repoRoot: string): Plugin {
  return {
    name: 'yuvomi:module-list',
    apply: 'build',
    generateBundle(_options, bundle) {
      const rendered = new Set<string>();
      const chunks: Record<string, string[]> = {};
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        const ids = chunk.moduleIds.map((id) => repoPath(repoRoot, id)).sort();
        ids.forEach((id) => rendered.add(id));
        chunks[chunk.fileName] = ids;
      }
      const byFile = Object.fromEntries(Object.entries(chunks).sort(([x], [y]) => x.localeCompare(y)));
      const graph = new Set<string>();
      const external = new Set<string>();
      for (const id of this.getModuleIds()) {
        if (isExternal(id)) external.add(id);
        else graph.add(repoPath(repoRoot, id));
      }
      this.emitFile({
        type: 'asset',
        fileName: '.vite/modules.json',
        source: `${JSON.stringify({ layout: process.env.YUVOMI_BUILD_LAYOUT === 'modules' ? 'modules' : 'bundle', graph: [...graph].sort(), rendered: [...rendered].sort(), external: [...external].sort(), chunks: byFile }, null, 2)}\n`,
      });
    },
  };
}

/** dist/THIRD-PARTY-NOTICES.txt from the module list (scripts/build-third-party-notices.mjs). */
export function noticesPlugin(repoRoot: string): Plugin {
  return {
    name: 'yuvomi:third-party-notices',
    apply: 'build',
    writeBundle(options) {
      writeNotices(String(options.dir), repoRoot);
    },
  };
}
