// Serves public/ to a browser probe the way the dev build sees it: a .ts module goes out as
// JavaScript with its types stripped, everything else through express.static.
// Plain express.static sends .ts as video/mp2t, which a browser refuses as a module script;
// since modal.js imports components/*.ts (#3062), every probe that opens a dialog needs this.
import express from 'express';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, normalize, sep } from 'node:path';

export function servePublic(root) {
  const router = express.Router();
  const base = normalize(root + sep);
  router.get(/\.ts$/, async (req, res, next) => {
    const file = normalize(join(root, decodeURIComponent(req.path)));
    if (!file.startsWith(base)) return next();
    let code;
    try {
      code = await readFile(file, 'utf8');
    } catch {
      return next();
    }
    res.type('text/javascript').send(stripTypeScriptTypes(code, { mode: 'strip' }));
  });
  router.use(express.static(root));
  return router;
}
