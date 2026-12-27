/**
 * Testhelfer: die echte Shell unter Node.
 *
 * `test-browser-loader.mjs` ersetzt fuer Seitensuiten viele Module durch
 * Attrappen. Eine Suite, die den Router oder die Shell selbst faehrt, will das
 * Gegenteil: jeder Wurzelpfad (`/i18n.js`, `/shell/...`) geht an die ECHTE Datei
 * unter `public/`. Ausgenommen bleiben die Pfade in `stubbed`.
 * `import.meta.glob` ist eine Zusage von Vite und liefert hier nichts, ein
 * Seitenmodul laedt der Router dann ueber seine Adresse.
 *
 * Vor dem ersten `import()` aus `public/` aufrufen; das npm-Skript der Suite
 * traegt `--loader ./test/test-browser-loader.mjs`.
 */
import { register } from 'node:module';

/** Der Dialog samt Fokus und Feldfehlern und der Service Worker: sie brauchen mehr Browser, als die Buehne hat. */
const STUBBED = [
  '/components/modal/index.ts', '/components/modal.js', '/components/dialog-focus.ts', '/components/form-feedback.ts',
  '/sw-register.js', '/sw-register.ts',
];

/** @param {string[]} [stubbed] Pfade, die bei der Attrappe bleiben */
export function useLivePublic(stubbed = STUBBED) {
  register(`data:text/javascript,${encodeURIComponent(`
    import { existsSync } from 'node:fs';
    const root = ${JSON.stringify(new URL('../public/', import.meta.url).href)};
    const stubbed = ${JSON.stringify(stubbed)};
    export async function resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('/') && !specifier.includes('?') && !stubbed.includes(specifier)) {
        const url = new URL('.' + specifier, root);
        if (existsSync(url)) return nextResolve(url.href, context);
      }
      return nextResolve(specifier, context);
    }
    export async function load(url, context, nextLoad) {
      const loaded = await nextLoad(url, context);
      if (!url.startsWith(root) || !loaded.source) return loaded;
      const source = String(loaded.source);
      return source.includes('import.meta.glob') ? { ...loaded, source: source.replaceAll('import.meta.glob', '(() => ({}))') } : loaded;
    }
  `)}`);
}
