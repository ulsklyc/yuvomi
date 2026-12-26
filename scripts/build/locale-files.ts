/**
 * Module: complete language files in the build
 * Purpose: German is the fallback of t(). The app had to load it next to the
 *          language of the device at every start. Here every shipped language
 *          file gets the German text for each key it lacks and is marked
 *          complete; public/i18n.ts then leaves German unread. public/locales
 *          stays as it is (the server and `npm run dev` read it unchanged).
 * Abhaengigkeiten: node:fs, ./vite-plugins.ts, vite (Typen)
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import { copiedFiles } from './vite-plugins.ts';

type Tree = Record<string, unknown>;
const isTree = (value: unknown): value is Tree => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `own` with every text it lacks (missing or null, as `??` in t() sees it) taken from `fallback`. */
export function fillFrom(own: Tree, fallback: Tree): Tree {
  const filled: Tree = { ...own };
  for (const [key, value] of Object.entries(fallback)) {
    const mine = filled[key];
    if (mine === undefined || mine === null) filled[key] = value;
    else if (isTree(mine) && isTree(value)) filled[key] = fillFrom(mine, value);
  }
  return filled;
}

/** The text of a shipped language file: filled from German and marked. */
export function completeLocale(own: Tree, fallback: Tree): string {
  return `${JSON.stringify({ ...fillFrom(own, fallback), _complete: true }, null, 2)}\n`;
}

export function localeFilesPlugin(publicDir: string): Plugin {
  return {
    name: 'yuvomi:locale-files',
    apply: 'build',
    // After the plain copy of staticCopyPlugin, which writes the same files.
    writeBundle: {
      order: 'post',
      sequential: true,
      handler(options) {
        const read = (rel: string) => JSON.parse(readFileSync(join(publicDir, rel), 'utf8')) as Tree;
        const german = read('locales/de.json');
        for (const rel of copiedFiles(publicDir)) {
          if (!/^locales\/[^/]+\.json$/.test(rel) || rel === 'locales/de.json') continue;
          writeFileSync(join(String(options.dir), rel), completeLocale(read(rel), german));
        }
      },
    },
  };
}
