// Serves the .ts modules of public/ to a browser probe as JavaScript with their types stripped.
// Plain express.static sends .ts as video/mp2t, and a probe that answers intercepted requests
// by extension sends it as octet-stream; a browser refuses both as a module script. Since
// modal.js imports components/*.ts (#3062), every probe that loads a page module needs this.
// serveTs() mounts before express.static(root); publicFileResponse() answers an intercepted request.
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { extname, join, normalize, sep } from 'node:path';

/**
 * @param {string} root
 * @returns {(req: { method: string, path: string }, res: { type(t: string): { send(body: string): void } }, next: () => void) => Promise<void>}
 */
export function serveTs(root) {
  const base = normalize(root + sep);
  return async (req, res, next) => {
    if (req.method !== 'GET' || !req.path.endsWith('.ts')) return next();
    const file = normalize(join(root, req.path));
    if (!file.startsWith(base)) return next();
    let code;
    try {
      code = await readFile(file, 'utf8');
    } catch {
      return next();
    }
    res.type('text/javascript').send(stripTypeScriptTypes(code, { mode: 'strip' }));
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
  if (file.endsWith('.ts')) {
    return { contentType: 'text/javascript', body: stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'strip' }) };
  }
  return { contentType: mime[extname(file)] ?? 'application/octet-stream', body: readFileSync(file) };
}
