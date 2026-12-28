/**
 * Modul: Bildaufnahme für zugeschnittene Bilder (#901)
 * Zweck: Der Zuschnitt-Dialog war exportiert, der Weg dorthin nicht - also
 *        baute sich jeder Aufrufer seinen eigenen. Fünf Fassungen von
 *        „Datei lesen, prüfen, zuschneiden, Ergebnis prüfen" liefen
 *        auseinander: eine schnitt gar nicht zu (die Meldung), eine prüfte
 *        keine Größe, eine schluckte jeden Fehler stumm. Diese Suite hält
 *        den einen Weg offen und die vier Umgehungen zu. Seit dem Nachzügler
 *        (Inventarfoto zugeschnitten, Abo-Logo bewusst roh) misst sie auch
 *        rohe Bildfelder: wer nicht zuschneidet, prüft selbst.
 * Ausführen: npm run test:image-picker
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appSources } from './app-sources.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const CROP_MODULE = path.join(PUBLIC_DIR, 'utils/avatar-crop.ts');

const crop = await import('../public/utils/avatar-crop.ts');

const FILES = appSources().map((file) => path.join(PUBLIC_DIR, file));
const rel = (f) => path.relative(ROOT, f);
/**
 * A file, or the whole folder page it is a part of (public/pages/<module>/, phase 4 E1): the field
 * and its type check can stand in two parts of the page. Each folder page once, under its folder.
 */
const UNITS = (() => {
  const units = new Map();
  for (const file of FILES) {
    const folder = /^(.*\/public\/pages\/[^/]+)\//.exec(file.split(path.sep).join('/'))?.[1];
    const key = folder ? `${folder}/` : file;
    if (!units.has(key)) units.set(key, []);
    units.get(key).push(file);
  }
  return [...units].map(([unit, files]) => ({ unit, source: files.map((/** @type {any} */ f) => readFileSync(f, 'utf8')).join('\n') }));
})();

// ---------------------------------------------------------------------------
// 1. Der Dialog bleibt privat
// ---------------------------------------------------------------------------

test('der Zuschnitt hat EINE Tuer: pickCroppedImage() ist der einzige Weg hinein', () => {
  // Jeder weitere Export waere ein zweiter Weg: unter eigenem Namen, als `default` oder unter Alias.
  // Was hier nicht steht, kann auch kein Modul importieren - der Build bricht vorher.
  assert.deepEqual(Object.keys(crop).sort(), ['ImageProblem', '_setCropDialogForTest', 'pickCroppedImage'],
    'der Zuschnitt-Dialog bleibt modul-privat - sonst baut sich der naechste Aufrufer wieder seinen eigenen Weg dorthin');
  assert.equal(crop.pickCroppedImage.name, 'pickCroppedImage');
});

// ---------------------------------------------------------------------------
// 2. Der Dateidialog filtert, was die Aufnahme danach prüft
// ---------------------------------------------------------------------------

/** Bildtypen, die ein Dateidialog anbieten koennte, und keiner. */
const OFFERED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml', 'image/avif', 'image/heic', 'image/heif', 'image/bmp', 'image/tiff', 'image/x-icon', ''];

/** Ein FileReader, der jede Datei sofort liest. @param {() => unknown} fn */
async function withFileReader(fn) {
  const own = Object.getOwnPropertyDescriptor(globalThis, 'FileReader');
  Object.defineProperty(globalThis, 'FileReader', { configurable: true, value: class {
    result = 'data:,';
    onload = () => {};
    readAsDataURL() { this.onload(); }
  } });
  try { return await fn(); } finally {
    if (own) Object.defineProperty(globalThis, 'FileReader', own); else Reflect.deleteProperty(globalThis, 'FileReader');
  }
}

/** Die Typen aus OFFERED, die `take` nimmt; jede Absage muss ihren eigenen Satz tragen. @param {(file: File) => Promise<unknown>} take */
const typesTaken = (take) => withFileReader(async () => {
  const taken = [];
  for (const type of OFFERED) {
    try {
      await take(/** @type {File} */ ({ type, size: 10 }));
      taken.push(type);
    } catch (err) { assert.ok(/** @type {any} */ (err)?.sentence, `${type}: ${err}`); }
  }
  assert.ok(taken.length > 0 && taken.length < OFFERED.length, `Reichweite: ${taken.length} von ${OFFERED.length} Typen genommen`);
  return taken.sort();
});

/** Ob eine Datei den Zuschnitt VERWENDET (Import), nicht nur erwähnt: ein
 *  `includes('pickCroppedImage')` machte den Guard schon scharf, wenn ein
 *  Kommentar den Namen nannte - und ein Modul ohne Zuschnitt
 *  (subscriptions.js) fiele dann fälschlich unter die accept-Regel.
 *  Beide Bezugsformen: statisches `import { … } from` und das in den
 *  Handlern übliche `const { … } = await import(…)`. */
function usesPicker(source) {
  return /import\s*\{[^}]*\bpickCroppedImage\b[^}]*\}\s*from/.test(source)
    || /\{[^}]*\bpickCroppedImage\b[^}]*\}\s*=\s*await\s+import\(/.test(source);
}

/** Alle accept-Listen einer Datei, die ausschließlich Bildtypen anbieten.
 *  BEIDE Anführungsarten, und keine stillschweigend übergangene: ein
 *  `accept='image/gif'` ist gültiges HTML und fiel durch ein Muster, das
 *  nur doppelte Anführungszeichen kannte - die Zähler der Tests blieben
 *  dabei über der Schwelle, weil die anderen Felder sie allein tragen. Ein
 *  `accept=`, das zu keiner der beiden Formen passt, wirft deshalb. */
function imageOnlyAcceptLists(source, file) {
  const lists = [];
  for (const m of source.matchAll(/accept=(?:"([^"]*)"|'([^']*)'|(\S+))/g)) {
    assert.ok(
      m[3] === undefined,
      `${rel(file)}: unverstandene Schreibweise des accept-Attributs: ${m[0]}`
    );
    const list = m[1] ?? m[2];
    // Felder, die auch Nicht-Bilder annehmen (Belege, Anhaenge), gehören
    // nicht zu den Bildaufnahmen und werden hier nicht gemessen.
    if (!list.split(',').every((type) => type.startsWith('image/'))) continue;
    lists.push(list);
  }
  return lists;
}

test('jedes reine Bildfeld neben einem Zuschnitt filtert dieselben Typen', async () => {
  crop._setCropDialogForTest(async () => 'data:image/jpeg;base64,AAAA');
  const expected = await typesTaken((file) => crop.pickCroppedImage(file)).finally(() => crop._setCropDialogForTest(null));
  let checked = 0;

  for (const file of FILES) {
    const source = readFileSync(file, 'utf8');
    if (!usesPicker(source)) continue;

    for (const list of imageOnlyAcceptLists(source, file)) {
      checked += 1;
      assert.deepEqual(
        list.split(',').sort(),
        expected,
        `${rel(file)}: accept="${list}" weicht von den Typen des Zuschnitts ab - der Dateidialog `
        + 'bietet dann etwas an, das pickCroppedImage() danach ablehnt'
      );
    }
  }

  assert.ok(checked >= 6, `nur ${checked} Bildfelder geprüft - erwartet mindestens 6`);
});

// Wer nicht durch pickCroppedImage() geht, übernimmt dessen Pflichten selbst: eine Typprüfung, die
// EXAKT dem Dateidialog entspricht, und eine Größenprüfung. Genau diese Lücke hatten inventory.js
// (gar keine Prüfung, englische Meldung) und subscriptions.js (keine Typprüfung) vor #901.
/** Die Aufnahme je rohem Bildfeld (dass das Speichern sie ruft: test:subscriptions-errors). VON HAND: ein neues rohes Feld macht den Fall unten rot und gehört mit seiner Aufnahme hierher. */
/** @type {Record<string, () => Promise<(file: File) => Promise<unknown>>>} */
const RAW_FIELDS = {
  // SVG und Transparenz vertragen keinen 256-px-JPEG-Zuschnitt.
  'public/pages/subscriptions': async () => (await import('../public/pages/subscriptions/dialogs/subscription-save.ts')).fileToDataUrl,
};

test('ein reines Bildfeld ohne Zuschnitt prüft Typ und Größe selbst', async () => {
  const raw = UNITS.filter(({ unit, source }) => unit !== CROP_MODULE && !usesPicker(source))
    .flatMap(({ unit, source }) => imageOnlyAcceptLists(source, unit).map((list) => ({ unit: rel(unit), list })));
  assert.deepEqual([...new Set(raw.map(({ unit }) => unit))], Object.keys(RAW_FIELDS), 'die rohen Bildfelder der App');

  for (const { unit, list } of raw) {
    const take = await RAW_FIELDS[unit]();
    assert.deepEqual(await typesTaken(take), list.split(',').sort(), `${unit}: die Aufnahme nimmt genau, was der Dateidialog anbietet`);
    await assert.rejects(take(/** @type {File} */ ({ type: 'image/png', size: 50_000_000 })), (/** @type {any} */ err) => Boolean(err.sentence), `${unit}: prüft die Größe`);
  }
});

// ---------------------------------------------------------------------------
// 3. Die Meldungsschlüssel sind für keinen t()-Scanner mehr sichtbar
// ---------------------------------------------------------------------------

test('alle Meldungsschlüssel der Aufnahme existieren in der Referenz-Locale', () => {
  const de = JSON.parse(readFileSync(path.join(PUBLIC_DIR, 'locales/de.json'), 'utf8'));
  const lookup = (key) => key.split('.').reduce((acc, part) => acc?.[part], de);

  // Die Schlüssel stehen seit #901 als Werte in Objekten, nicht mehr als
  // t('...')-Aufruf. Wer nach t( sucht, findet sie nicht - ein Tippfehler
  // fällt deshalb erst dem Nutzer auf, und ein Aufräumer hält sie für tot.
  const keys = new Set();
  const collect = (source) => {
    const block = source.match(/(DEFAULT_MESSAGE_KEYS|messageKeys)\s*[:=]\s*\{([^}]*)\}/gs) || [];
    for (const b of block) {
      // Punktschlüssel JEDER Tiefe: die erste Fassung kannte genau zwei
      // Segmente ([a-zA-Z]+\.[a-zA-Z]+). de.json hat aber auch drei- und
      // viersegmentige Schlüssel - ein Tippfehler in einem davon wurde nie
      // eingesammelt, also nie gegen de.json gehalten, und die Mindestzahl
      // unten fing das nicht auf, weil ein nicht gezählter Schlüssel ihr
      // nicht fehlt. Genau der Blindflug, gegen den es diese Suite gibt.
      for (const m of b.matchAll(/'([a-zA-Z][a-zA-Z0-9]*(?:\.[a-zA-Z][a-zA-Z0-9]*)+)'/g)) keys.add(m[1]);
    }
  };
  for (const file of FILES) collect(readFileSync(file, 'utf8'));

  assert.ok(keys.size >= 7, `nur ${keys.size} Schlüssel gefunden - erwartet mindestens 7`);
  for (const key of keys) {
    assert.strictEqual(typeof lookup(key), 'string', `de.json kennt "${key}" nicht`);
  }
});
