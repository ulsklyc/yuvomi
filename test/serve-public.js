// Serves the .ts modules of public/ to a browser probe as JavaScript with their types stripped.
// Plain express.static sends .ts as video/mp2t, and a probe that answers intercepted requests
// by extension sends it as octet-stream; a browser refuses both as a module script. Since
// modal.js imports components/*.ts (#3062), every probe that loads a page module needs this.
// serveTs() mounts before express.static(root); publicFileResponse() answers an intercepted request.
// A page that draws with lit-html imports the bare specifier 'lit-html', which only the build
// resolves; a probe of the raw public/ tree puts LIT_IMPORT_MAP into its <head>, and serveTs()
// answers the mapped /node_modules/lit-html/ paths with the package's browser build.
// A stylesheet cut into parts goes out joined, as the build ships it: a probe must not measure
// between the load of the list and the load of its last part.
import { readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { extname, join, relative, sep } from 'node:path';
import { readFileSync } from './read-source.js';

const LIT_HTML = fileURLToPath(new URL('../node_modules/lit-html', import.meta.url));
const LIT_PREFIX = '/node_modules/lit-html/';

/** The import map a raw-tree probe page puts before its first module script. */
export const LIT_IMPORT_MAP = `<script type="importmap">${JSON.stringify({
  imports: { 'lit-html': `${LIT_PREFIX}lit-html.js`, 'lit-html/': LIT_PREFIX },
})}</script>`;

/** The browser build of lit-html, keyed by its served path: the package root and directives/. */
function litModules() {
  /** @type {Map<string, string>} */
  const modules = new Map();
  for (const dir of ['', 'directives/']) {
    for (const name of readdirSync(join(LIT_HTML, dir))) {
      if (name.endsWith('.js')) modules.set(LIT_PREFIX + dir + name, readFileSync(join(LIT_HTML, dir, name), 'utf8'));
    }
  }
  return modules;
}

/** @param {string} file */
const strippedModule = (file) => stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'strip' });

/**
 * Strips every .ts module under root once, when the probe server is built, so a request only
 * looks the result up: no file access per request, and a module that does not strip fails the
 * probe at startup instead of leaving a request hanging.
 * @param {string} root
 * @returns {(req: { method: string, path: string }, res: { type(t: string): { send(body: string): void } }, next: () => void) => void}
 */
export function serveTs(root) {
  /** @type {Map<string, string>} */
  const modules = litModules();
  /** @type {Map<string, string>} */
  const sheets = new Map();
  for (const name of readdirSync(join(root, 'styles'))) {
    if (name.endsWith('.css')) sheets.set(`/styles/${name}`, /** @type {string} */ (readFileSync(join(root, 'styles', name), 'utf8')));
  }
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
    const file = join(entry.parentPath, entry.name);
    modules.set('/' + relative(root, file).split(sep).join('/'), strippedModule(file));
  }
  return (req, res, next) => {
    const sheet = req.method === 'GET' ? sheets.get(req.path) : undefined;
    if (sheet !== undefined) { res.type('text/css').send(sheet); return; }
    const code = req.method === 'GET' ? modules.get(req.path) : undefined;
    if (code === undefined) return next();
    res.type('text/javascript').send(code);
  };
}

/**
 * The answer to an intercepted probe request for a file of public/: a .ts module as JavaScript
 * with its types stripped, any other file as it is, typed by its extension.
 * @param {string} file
 * @param {Record<string, string>} mime
 * @returns {{ contentType: string, body: string | Buffer }}
 */
export function publicFileResponse(file, mime) {
  if (file.endsWith('.ts')) return { contentType: 'text/javascript', body: strippedModule(file) };
  return { contentType: mime[extname(file)] ?? 'application/octet-stream', body: readFileSync(file) };
}
