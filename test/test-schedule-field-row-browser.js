/**
 * Modul: Die Feldzeile im Schichtart-Dialog laesst dem Namen Platz (#3130) - Browser-Sonde
 * Zweck: Im Bearbeiten-Dialog einer Schichtart steht je eigenem Feld eine Zeile
 *        aus Griff, Name, Schalter samt Label und drei Knoepfen
 *        (`shiftTypeFieldRow()`, public/pages/schedule.js). Wird es eng, kippt
 *        sie per Container-Query in ein Raster mit dem Namen in eigener Zeile
 *        (public/styles/schedule.css). Knapp ueber der Schwelle bleibt dem Namen
 *        der Rest der Reihe; ein langes Einzelwort lief dort ohne Umbruch in den
 *        Schalter (pr-reviewer an #3314: 18px Grundschrift, Desktop-Dialog,
 *        Touch).
 * Ausfuehren: npm run test:schedule-field-row-browser (haengt an test:document-guards)
 *
 * WARUM IM BROWSER. Ob ein Wort in seinen Kasten passt und wo die Reihe kippt,
 * weiss nur der Browser; `test/css-cascade.js` kennt die Regeln, nicht die
 * Breiten. Die Sonde braucht weder Server noch Anmeldung: eine statische Seite
 * mit den ECHTEN Stylesheets und dem Markup, das `shiftTypeFieldsEditor()`
 * baut - aufgerufen wie in test-schedule.js, nicht abgeschrieben. Nur das
 * Label des Schalters (im Test ein i18n-Schluessel) setzt die Sonde je Sprache,
 * und die Lucide-Platzhalter werden zu dem 24px-SVG, das Lucide einsetzt.
 *
 * JEDE SONDE PRUEFT ZUERST, DASS SIE ETWAS MISST: ein Name, dem die Sonde den
 * Umbruch nimmt, faellt auf.
 */

import { test, before, after } from 'node:test';
import { register } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { tempDir } from './tmp-dir.js';
import { markupOf } from './lit-markup.js';

register('./test-browser-loader.mjs', import.meta.url);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHEETS = ['tokens', 'reset', 'pwa', 'layout', 'glass', 'list-row', 'panel', 'typography', 'schedule'];
const ICON = '<svg class="lucide" xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"></svg>';

/* Kurz, ein typisches langes Wort, und eines ohne jede Bruchstelle. */
const NAMES = ['Station', 'Ansprechpartner', 'Bereitschaftsdiensttelefonnummer'];
/* Deutsch und das breiteste Label (fr, "Afficher dans le calendrier"). */
const LOCALES = ['de', 'fr'];
const label = (/** @type {string} */ loc) => JSON.parse(readFileSync(join(ROOT, 'public/locales', `${loc}.json`), 'utf8')).schedule.showInOverlay;

/** Der Feld-Editor einer Schichtart, wie schedule.js ihn baut, mit den drei Namen. */
async function editorMarkup() {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const state = /** @type {{ customFields: Array<{ id: number, name: string }> }} */ (/** @type {unknown} */ (__test.scheduleState()));
  const saved = state.customFields;
  state.customFields = NAMES.map((name, i) => ({ id: i + 1, name }));
  try {
    // Der Editor ist seit Schichtplan PR 2c ein lit-Template: die Sonde
    // schreibt eine statische Seite, darum erst serialisiert.
    const html = markupOf(__test.shiftTypeFieldsEditor({ id: 5, fields: NAMES.map((name, i) => ({ id: i + 1, name, show_in_overlay: 1 })) }));
    const icons = html.match(/<i data-lucide="[\w-]+" aria-hidden="true"><\/i>/g) ?? [];
    // Griff und drei Knoepfe je Zeile: ein Platzhalter, der nicht zum SVG
    // wird, hielte die Knoepfe leer und schmal - die Messung luege still.
    assert.equal(icons.length, NAMES.length * 4, 'jeder Symbol-Platzhalter einer Feldzeile wird zum 24px-SVG');
    return html.replace(/<i data-lucide="[\w-]+" aria-hidden="true"><\/i>/g, ICON);
  } finally {
    state.customFields = saved;
  }
}

/** @param {string} loc @param {string} editor */
const page = (loc, editor) => `<!doctype html><html lang="${loc}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${SHEETS.map((name) => `<link rel="stylesheet" href="${pathToFileURL(join(ROOT, 'public/styles', `${name}.css`)).href}">`).join('\n')}
</head><body>
${editor.replaceAll('schedule.showInOverlay', label(loc))}
</body></html>`;

/** @type {import('puppeteer').Browser} */
let browser;
/** @type {Record<string, string>} */
const urls = {};

before(async () => {
  // tempDir() raeumt beim Prozessende weg (test/tmp-dir.js, test:tmp-clean).
  const dir = tempDir('yuvomi-schedule-field-row-');
  const editor = await editorMarkup();
  for (const loc of LOCALES) {
    const file = join(dir, `rows-${loc}.html`);
    writeFileSync(file, page(loc, editor));
    urls[loc] = pathToFileURL(file).href;
  }
  browser = await launchBrowser(puppeteer, { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--allow-file-access-from-files'] });
});

after(async () => {
  await browser?.close();
});

/**
 * Misst jede Zeile bei jeder Grundschrift und jeder Listenbreite.
 * @param {{ touch: boolean, roots: number[], widths: number[], nowrap?: boolean }} opts
 * @returns {Promise<Row[]>}
 */
async function sweep({ touch, roots, widths, nowrap = false }) {
  /** @type {Row[]} */
  const out = [];
  for (const loc of LOCALES) {
    const tab = await browser.newPage();
    try {
      await tab.setViewport({ width: 1280, height: 900, hasTouch: touch, isMobile: touch });
      await tab.goto(urls[loc]);
      await tab.evaluate(() => document.fonts.ready);
      out.push(...await tab.evaluate((/** @type {number[]} */ roots, /** @type {number[]} */ widths, /** @type {boolean} */ touch, /** @type {boolean} */ nowrap, /** @type {string} */ loc) => {
        if (matchMedia('(hover: none)').matches !== touch) throw new Error(`die Sonde emuliert ${touch ? 'Touch' : 'Maus'} nicht`);
        const list = /** @type {HTMLElement} */ (document.querySelector('.schedule-type-fields-rows'));
        // Nur fuer die Gegenprobe am Messgeraet: der Name ohne Umbruch, wie bis #3314.
        if (nowrap) for (const n of list.querySelectorAll('.schedule-type-field-row__name')) /** @type {HTMLElement} */ (n).style.cssText = 'overflow-wrap: normal; hyphens: manual';
        const res = [];
        for (const root of roots) {
          document.documentElement.style.fontSize = `${root}px`;
          for (const w of widths) {
            list.style.width = `${w}px`;
            for (const r of list.querySelectorAll('.schedule-type-field-row')) {
              const name = /** @type {HTMLElement} */ (r.querySelector('.schedule-type-field-row__name'));
              const toggle = /** @type {HTMLElement} */ (r.querySelector('.schedule-type-field-row__overlay'));
              const box = r.getBoundingClientRect();
              const nb = name.getBoundingClientRect();
              const tb = toggle.getBoundingClientRect();
              const range = document.createRange();
              range.selectNodeContents(name);
              const ink = [...range.getClientRects()];
              // Wo der Text des Namens steht: ueber seinen Kasten hinaus, oder in den Schalter.
              const past = Math.max(0, ...ink.map((t) => t.right - nb.right));
              const into = ink.some((t) => t.right > tb.left + 0.5 && t.left < tb.right && t.bottom > tb.top + 0.5 && t.top < tb.bottom - 0.5);
              const kids = [...r.children].map((k) => k.getBoundingClientRect());
              res.push({
                loc, root, w,
                name: name.textContent,
                grid: getComputedStyle(r).display === 'grid',
                box: Math.round(nb.width),
                lines: new Set(ink.map((t) => Math.round(t.top))).size,
                past: Math.round(past),
                into,
                overflow: Math.round(Math.max(...kids.map((k) => k.right)) - box.right),
              });
            }
          }
        }
        return res;
      }, roots, widths, touch, nowrap, loc));
    } finally {
      await tab.close();
    }
  }
  return out;
}

/** @param {number} from @param {number} to @param {number} step */
const range = (from, to, step) => {
  const out = [];
  for (let w = from; w <= to; w += step) out.push(w);
  return out;
};
/* Telefon (302px Liste) bis Desktop-Dialog (486px, mit Scrollbar 469px). */
const WIDTHS = [...new Set([...range(300, 486, 6), 469, 486])];
const ROOTS = [16, 17, 18, 20, 24];

/** @typedef {{ loc: string, root: number, w: number, name: string, grid: boolean, box: number, lines: number, past: number, into: boolean, overflow: number }} Row */

/**
 * Kein Name laeuft ueber seinen Kasten oder in den Schalter, nichts ueber die Zeile.
 * @param {Row[]} rows @param {string} where
 */
function assertFits(rows, where) {
  assert.ok(rows.length > 0, `${where}: die Sonde hat keine Zeile gemessen`);
  const bad = rows.filter((r) => r.past > 0 || r.into || r.overflow > 0);
  const sample = bad.slice(0, 6).map((r) => `"${r.name}" (${r.loc}) bei ${r.root}px/${r.w}px: Kasten ${r.box}px, ${r.past}px darueber${r.into ? ', im Schalter' : ''}${r.overflow > 0 ? `, Zeile ${r.overflow}px zu breit` : ''}`);
  assert.equal(bad.length, 0, `${where}: ${bad.length} von ${rows.length} Messungen mit Ueberlauf\n  ${sample.join('\n  ')}`);
}

test('die Sonde misst den Feld-Editor mit drei Zeilen und dem Label der Sprache', async () => {
  const tab = await browser.newPage();
  try {
    for (const loc of LOCALES) {
      await tab.goto(urls[loc]);
      const seen = await tab.evaluate(() => ({
        rows: [...document.querySelectorAll('.schedule-type-fields-rows > .schedule-type-field-row')].map((r) => r.querySelector('.schedule-type-field-row__name')?.textContent),
        label: document.querySelector('.schedule-type-field-row__overlay')?.textContent,
        icons: document.querySelectorAll('.schedule-type-field-row svg.lucide').length,
        button: Math.round(document.querySelector('.schedule-type-field-row .btn--icon')?.getBoundingClientRect().width ?? 0),
      }));
      assert.deepEqual(seen.rows, NAMES, `${loc}: der Editor zeigt andere Zeilen`);
      assert.equal(seen.label, label(loc), `${loc}: der Schalter traegt nicht das Label der Sprache`);
      assert.equal(seen.icons, NAMES.length * 4, `${loc}: Griff, zwei Pfeile und x tragen kein Icon`);
      assert.ok(seen.button >= 44, `${loc}: ein Pfeilknopf ist ${seen.button}px breit - die Stylesheets fehlen`);
    }
  } finally {
    await tab.close();
  }
});

test('die Sonde erkennt einen Namen ohne Umbruch: ein langes Wort laeuft in den Schalter', async () => {
  const rows = await sweep({ touch: false, roots: [16], widths: [469, 486], nowrap: true });
  assert.ok(rows.some((r) => !r.grid && (r.past > 0 || r.into)), `ohne Umbruch passt jedes Wort in seinen Kasten - die Sonde misst nichts (${JSON.stringify(rows.filter((r) => r.name !== 'Station'))})`);
});

test('#3130: bei 18px Grundschrift, Desktop-Dialog und Touch bleibt ein langes Wort aus dem Schalter', async () => {
  assertFits(await sweep({ touch: true, roots: [18], widths: [486] }), '18px, 486px, Touch');
});

test('#3130: Maus, jede Grundschrift, Telefon bis Desktop: kein Name laeuft ueber', async () => {
  assertFits(await sweep({ touch: false, roots: ROOTS, widths: WIDTHS }), 'Maus');
});

test('#3130: Touch, jede Grundschrift, Telefon bis Desktop: kein Name laeuft ueber', async () => {
  assertFits(await sweep({ touch: true, roots: ROOTS, widths: WIDTHS }), 'Touch');
});

test('#3130: im Desktop-Dialog bleibt dem Namen genug Platz, ab 18px Grundschrift steht er in eigener Zeile', async () => {
  // Die echten Breiten der Desktop-Liste: 486px, mit 17px-Scrollbar 469px; Touch ohne Scrollbar.
  const rows = [
    ...await sweep({ touch: false, roots: ROOTS, widths: [469, 486] }),
    ...await sweep({ touch: true, roots: ROOTS, widths: [486] }),
  ];
  assertFits(rows, 'Desktop-Dialog');
  const oneLine = rows.filter((r) => !r.grid);
  assert.ok(oneLine.some((r) => r.root === 16), 'bei 16px Grundschrift kippt schon der Desktop-Dialog in zwei Zeilen');
  // Nur auf der deutschen Seite: `hyphens: auto` trennt nach der Sprache der
  // Seite, ein deutsches Wort unter lang="fr" bricht der Browser irgendwo.
  const cramped = oneLine.filter((r) => r.loc === 'de' && r.name === 'Ansprechpartner' && r.lines > 2);
  assert.equal(cramped.length, 0, `einzeilig bricht "Ansprechpartner" in mehr als zwei Zeilen\n  ${cramped.map((r) => `${r.loc} ${r.root}px/${r.w}px: Kasten ${r.box}px, ${r.lines} Zeilen`).join('\n  ')}`);
  const big = rows.filter((r) => r.root >= 18 && !r.grid);
  assert.equal(big.length, 0, `ab 18px Grundschrift steht der Name im Desktop-Dialog noch neben dem Schalter\n  ${big.slice(0, 4).map((r) => `${r.loc} ${r.root}px/${r.w}px: Kasten ${r.box}px`).join('\n  ')}`);
});
