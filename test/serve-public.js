// Serves the .ts modules of public/ to a browser probe as JavaScript with their types stripped.
// Plain express.static sends .ts as video/mp2t, and a probe that answers intercepted requests
// by extension sends it as octet-stream; a browser refuses both as a module script. Since
// modal.js imports components/*.ts (#3062), every probe that loads a page module needs this.
// serveTs() mounts before express.static(root); publicFileResponse() answers an intercepted request.
import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { extname, join, relative, sep } from 'node:path';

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
  const modules = new Map();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
    const file = join(entry.parentPath, entry.name);
    modules.set('/' + relative(root, file).split(sep).join('/'), strippedModule(file));
  }
  return (req, res, next) => {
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
