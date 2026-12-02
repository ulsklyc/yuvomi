// Serves the .ts modules of public/ to a browser probe as JavaScript with their types stripped.
// Plain express.static sends .ts as video/mp2t, which a browser refuses as a module script;
// since modal.js imports components/*.ts (#3062), every probe that opens a dialog needs this.
// Mount it before express.static(root), which keeps serving everything else.
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, normalize, sep } from 'node:path';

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
