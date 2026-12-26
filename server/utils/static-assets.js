/**
 * Modul: Statische Dateien - Inhalts-ETag und Brotli aus dem Speicher
 * Zweck: Zwei Transportfragen der gebauten Dateien unter dist/ (Phase 1a,
 *        Abschnitt D). Kommentare schneidet seit dem Build der Minifier, nicht
 *        mehr dieser Weg (Punkt 4).
 * Abhaengigkeiten: node:crypto, node:fs, node:zlib - keine Pakete
 *
 * 1. ETAG AUS DEM INHALT. express.static bildet ihn aus Groesse und
 *    Aenderungszeit. Die Aenderungszeit ist aber eine Eigenschaft der
 *    Installation, nicht der Datei: ein neues Image traegt fuer JEDE Datei eine
 *    neue, auch fuer die 300, die sich nicht geaendert haben - und eine Datei,
 *    die sich bei gleicher Groesse und gleicher Zeit aendert, behielte ihren.
 *    Der Service Worker revalidiert beim Precache (`no-cache`) und verlaesst
 *    sich darauf, dass ein gleicher ETag gleichen Inhalt heisst. Deshalb ein
 *    Hash: er aendert sich genau dann, wenn sich die Datei aendert.
 *
 * 2. BROTLI AUF HOHER STUFE, EINMAL JE DATEI. Die compression()-Middleware
 *    komprimiert bei jeder Anfrage neu und deshalb auf niedriger Stufe (4).
 *    Hier liegt die Fassung der Stufe 11 im Speicher. Gemessen ueber die 325
 *    Textdateien unter public/ (21,05 MB): 4,89 MB statt 5,88 MB - aber 25 s
 *    Rechenzeit, die laengste Datei 1,9 s. Deshalb NICHT beim Start und nicht
 *    im Weg einer Anfrage: die erste Anfrage nach einer Datei geht wie bisher
 *    durch compression(), stoesst die Kompression im Hintergrund an (zlib
 *    rechnet im Threadpool, eine Datei nach der anderen), und jede weitere
 *    bekommt die fertige Fassung.
 *
 * 4. KOMMENTARE: SEIT DEM BUILD NICHT MEHR HIER. Von R19 bis Phase 1a schnitt
 *    dieser Weg Kommentare aus eigenem JS und CSS beim ersten Abruf
 *    (strip-comments.js, docs/DECISIONS.md #13). Seit `npm run build` minifiziert
 *    Vite das JS (Oxc) und das Kopier-Plugin die Blaetter (esbuild, nicht
 *    lightningcss: scripts/build/vite-plugins.ts nennt den Grund); die
 *    Zeilentreue, fuer die der Schnitt die Zeilen stehen liess, geben die
 *    ausgelieferten Sourcemaps. Gemessen ueber dist/: eigenes JS nach Brotli
 *    0,82 MB (geschnitten aus public/ 0,9), CSS 0,14 MB (0,129). Der ETag ist
 *    wieder einer fuer beide Wege: der Hash der Datei.
 *
 * 5. VERSIONIERTE ADRESSEN. Der Build gibt Blaettern, klassischen Skripten und
 *    Sprachdateien `?v=<Anfang des Inhalts-Hashes>`. server/index.js nennt so
 *    eine Antwort `immutable`, aber nur, wenn die Version die der Datei ist, die
 *    jetzt hier liegt (`isCurrentVersion`): sonst bliebe neuer Inhalt ein Jahr
 *    unter einer alten Adresse (oder umgekehrt) im Browser liegen.
 *
 * Alles haengt an (Aenderungszeit, Groesse) der Datei: aendert sie sich im
 * laufenden Betrieb, werden Hash, Schnitt und Fassung neu gebildet.
 *
 * 3. DER SPEICHER HAT EINE GRENZE, UND SEIN SCHLUESSEL IST DIE DATEI. Diese
 *    Dateien sind ohne Anmeldung abrufbar; was hier je Anfrage waechst, waechst
 *    fuer jeden im Netz. Zuerst war der Schluessel der Pfad aus der Adresse und
 *    die Obergrenze nur ein Satz im Kommentar ("hoechstens die 4,89 MB"). Ein
 *    Pfad ist aber keine Datei: auf einem Dateisystem ohne Gross-/Klein-
 *    schreibung sind /app.js, /App.js und /APP.JS dieselbe, und jeder Symlink
 *    ist ein zweiter Name. Jede Schreibweise bekam einen eigenen Eintrag, einen
 *    eigenen Hash-Lauf, einen Platz in der Schlange (bis 1,9 s Rechenzeit) und
 *    eine eigene Kopie im Speicher - unbegrenzt. Deshalb:
 *      - Schluessel ist der AUFGELOESTE Pfad (realpath). Der muss unter dem
 *        aufgeloesten Wurzelverzeichnis liegen; ein Link nach draussen wird
 *        hier weder gemerkt noch komprimiert.
 *      - Zwei harte Grenzen, die nicht von einer Annahme ueber public/ leben:
 *        MAX_STORED_BYTES fuer die Summe der Brotli-Fassungen (darueber liefert
 *        compression() wie bisher) und MAX_ENTRIES fuer die gemerkten Dateien
 *        (der aelteste Eintrag geht zuerst).
 *      - Eine Bremse je Absender VOR dem Speicher (server/index.js): der Weg
 *        liest je Anfrage das Dateisystem (stat, realpath, beim ersten Mal die
 *        ganze Datei fuer den Hash). Ueber der Grenze wird NICHT abgewiesen -
 *        ein 429 auf ein Stylesheet zerlegte die App -, sondern nur am
 *        Speicher vorbeigefuehrt (`overLimit`): die Datei kommt dann wie vor
 *        R18 durch express.static und compression().
 *    Guard: test:static-assets, Abschnitt 2b - gegen die Fassung davor rot.
 */

import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { brotliCompress, constants as zlib } from 'node:zlib';

/** Was sich zu komprimieren lohnt. Bilder und Schriften sind es schon. */
export const COMPRESSIBLE_EXTENSIONS = new Set([
  '.js', '.mjs', '.css', '.json', '.html', '.svg', '.txt', '.xml', '.webmanifest',
]);

/** Darunter spart die Kodierung nichts - dieselbe Schwelle wie compression(). */
const MIN_BYTES = 1024;

const BROTLI_QUALITY = 11;

/**
 * Obergrenzen des Speichers (siehe Kopf, Punkt 3). Die Textdateien unter
 * public/ wiegen in Stufe 11 rund 4,9 MB und sind rund 330; beide Grenzen
 * liegen eine Groessenordnung darueber und sind trotzdem klein gegen den
 * Prozess. Sie sollen im Normalbetrieb nie greifen.
 */
const MAX_STORED_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 4096;

/**
 * Die Version einer Datei in ihrer Adresse (`?v=`). Dieselbe Rechnung wie
 * `contentVersion` in scripts/build/file-versions.ts, das sie schreibt
 * (test:static-assets haelt beide aneinander) - ein Anfang des Hashes im ETag.
 */
const VERSION_LENGTH = 12;

/** Merker an der Anfrage: die Bremse hat sie am Speicher vorbeigeschickt. */
const BYPASS = Symbol('static-assets.bypass');

/**
 * @param {string} root - Verzeichnis, aus dem express.static ausliefert
 * @param {object} [options]
 * @param {boolean} [options.brotli=true] - `false` laesst nur den Inhalts-ETag
 * @param {(res: import('express').Response, filePath: string) => void} [options.setHeaders]
 *   dieselbe Funktion, die express.static bekommt - Cache-Control und
 *   Content-Type sollen fuer beide Wege aus EINER Stelle kommen
 * @param {(buffer: Buffer, options: object, cb: Function) => void} [options.compress]
 *   fuer Tests austauschbar
 * @param {number} [options.maxBytes] - Summe der Brotli-Fassungen im Speicher
 * @param {number} [options.maxEntries] - Zahl der gemerkten Dateien
 */
export function createStaticAssets(root, {
  brotli = true,
  setHeaders = () => {},
  compress = brotliCompress,
  maxBytes = MAX_STORED_BYTES,
  maxEntries = MAX_ENTRIES,
} = {}) {
  const rootDir = path.resolve(root);
  // Auch die Wurzel aufloesen: unter macOS ist /tmp selbst ein Link, und der
  // Vergleich unten muss zwei aufgeloeste Pfade nebeneinanderhalten.
  const rootReal = realPath(rootDir) ?? rootDir;
  /**
   * Schluessel: der aufgeloeste Pfad der Datei, nie der aus der Adresse.
   * `etag` ist der Hash der Datei - beide Wege senden dieselben Bytes.
   * @type {Map<string, { mtimeMs: number, size: number, etag: string, br: Buffer|null, queued: boolean, declined: boolean }>}
   */
  const entries = new Map();
  const queue = [];
  let working = false;
  let storedBytes = 0;

  function realPath(filePath) {
    try {
      return realpathSync.native(filePath);
    } catch {
      return null;
    }
  }

  /** Der eine Name der Datei - oder null, wenn sie nicht unter der Wurzel liegt. */
  function canonical(filePath) {
    const real = realPath(filePath);
    if (!real) return null;
    if (real !== rootReal && !real.startsWith(rootReal + path.sep)) return null;
    return real;
  }

  // Schwach (W/): derselbe ETag steht an der unkomprimierten und an jeder
  // komprimierten Fassung, und die sind nicht bytegleich.
  const hashBytes = (bytes) => `W/"${createHash('sha1').update(bytes).digest('base64url')}"`;
  const hashOf = (filePath) => hashBytes(readFileSync(filePath));

  function forget(key) {
    const entry = entries.get(key);
    if (!entry) return;
    if (entry.br) storedBytes -= entry.br.length;
    entries.delete(key);
  }

  /**
   * Der Eintrag zur Datei in ihrem JETZIGEN Stand; liest sie beim ersten Mal.
   * `key` ist ein Ergebnis von canonical().
   */
  function entryFor(key, stat) {
    const known = entries.get(key);
    if (known && known.mtimeMs === stat.mtimeMs && known.size === stat.size) return known;
    // Die Datei hat sich geaendert: die alte Fassung zaehlt nicht weiter.
    forget(key);
    const entry = {
      mtimeMs: stat.mtimeMs, size: stat.size, etag: hashOf(key),
      br: null, queued: false, declined: false,
    };
    entries.set(key, entry);
    // Eine Map haelt die Einfuegereihenfolge: der erste Schluessel ist der
    // aelteste. Steht er noch in der Schlange, verwirft compressNext() sein
    // Ergebnis, weil der Eintrag nicht mehr der gemerkte ist.
    while (entries.size > maxEntries) forget(entries.keys().next().value);
    return entry;
  }

  function compressNext() {
    if (working) return;
    const job = queue.shift();
    if (!job) return;
    working = true;
    const { filePath, entry } = job;
    let source;
    try {
      source = readFileSync(filePath);
    } catch {
      working = false;
      entry.queued = false;
      compressNext();
      return;
    }
    compress(source, {
      params: {
        [zlib.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY,
        [zlib.BROTLI_PARAM_MODE]: zlib.BROTLI_MODE_TEXT,
        [zlib.BROTLI_PARAM_SIZE_HINT]: source.length,
      },
    }, (err, result) => {
      working = false;
      entry.queued = false;
      // Nur uebernehmen, wenn es noch der Stand ist, der gelesen wurde, und
      // wenn es sich lohnt. Ein Fehler laesst die Datei bei compression().
      if (!err && entries.get(filePath) === entry && source.length === entry.size && result.length < source.length) {
        if (storedBytes + result.length <= maxBytes) {
          entry.br = result;
          storedBytes += result.length;
        } else {
          // Voll. Die Datei bleibt bei compression() und wird nicht bei jeder
          // Anfrage wieder gerechnet - sonst waere die Grenze nur eine fuer
          // den Speicher und keine fuer die Rechenzeit.
          entry.declined = true;
        }
      }
      compressNext();
    });
  }

  function schedule(filePath, entry) {
    if (entry.queued || entry.br || entry.declined) return;
    entry.queued = true;
    queue.push({ filePath, entry });
    compressNext();
  }

  /** URL-Pfad -> Datei unter root, oder null (kein Ausbruch, keine Dotfiles). */
  function resolveFile(urlPath) {
    let decoded;
    try {
      decoded = decodeURIComponent(urlPath);
    } catch {
      return null;
    }
    if (decoded.includes('\0') || decoded.split(/[\\/]/).some((segment) => segment.startsWith('.'))) return null;
    // Erst normalisieren, dann pruefen, dann benutzen - in dieser Reihenfolge
    // und als eigene Zeile, damit die Pruefung die ist, die jeder Leser (und
    // jeder Pfad-Analysator) als solche erkennt.
    const filePath = path.resolve(rootDir, `.${path.sep}${decoded}`);
    if (!filePath.startsWith(rootDir + path.sep)) return null;
    return filePath;
  }

  return {
    /**
     * Der Inhalts-ETag einer Datei, fuer `setHeaders` von express.static.
     * Synchron: `send` fragt die Header in einem Ereignis ab und prueft gleich
     * danach, ob die Anfrage damit frisch ist (304).
     */
    etagFor(filePath, stat) {
      const key = canonical(filePath);
      // Ein Link nach draussen (express.static folgt ihm) bekommt seinen
      // Inhalts-ETag, wird aber nicht gemerkt: der Speicher gehoert dist/.
      if (!key) return hashOf(filePath);
      return entryFor(key, stat ?? statSync(key)).etag;
    },

    /**
     * Ist `version` (aus der Adresse) die der Datei, wie sie jetzt ist?
     * @param {unknown} version
     * @param {string} etag - das Ergebnis von etagFor
     */
    isCurrentVersion(version, etag) {
      // W/"<hash>": der Hash beginnt nach den drei Zeichen davor.
      return typeof version === 'string' && version.length === VERSION_LENGTH && etag.startsWith(version, 3);
    },

    /**
     * Liefert die Brotli-Fassung aus dem Speicher, wenn es sie gibt; sonst
     * `next()` - express.static und compression() uebernehmen wie bisher.
     */
    // Benannt: der Guard ueber die globalen Middlewares (test:restore-gate-routes)
    // fuehrt jede mit Namen und Begruendung.
    middleware: function serveCompressedStatic(req, res, next) {
      if (req[BYPASS]) return next();
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      const filePath = resolveFile(req.path);
      if (!filePath || !COMPRESSIBLE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return next();

      let stat;
      try {
        stat = statSync(filePath);
      } catch {
        return next();
      }
      if (!stat.isFile()) return next();

      const key = canonical(filePath);
      if (!key) return next();
      const entry = entryFor(key, stat);
      // Teilabrufe rechnen in Bytes der unkomprimierten Datei - Brotli gibt es
      // dafuer nicht.
      const wantsBr = brotli && !req.headers.range && stat.size >= MIN_BYTES && req.acceptsEncodings('br');
      if (wantsBr && !entry.br) schedule(key, entry);
      if (!(wantsBr && entry.br)) return next();

      res.type(path.extname(filePath));
      setHeaders(res, filePath, stat);
      res.setHeader('ETag', entry.etag);
      res.setHeader('Last-Modified', stat.mtime.toUTCString());
      res.vary('Accept-Encoding');
      if (req.fresh) return res.status(304).end();
      res.setHeader('Content-Encoding', 'br');
      res.setHeader('Content-Length', entry.br.length);
      if (req.method === 'HEAD') return res.end();
      return res.end(entry.br);
    },

    /**
     * `handler` der Bremse vor dem Speicher: ueber der Grenze kein 429, die
     * Anfrage geht nur am Speicher vorbei (siehe Kopf, Punkt 3).
     */
    overLimit(req, _res, next) {
      req[BYPASS] = true;
      next();
    },

    /** Fuer Tests und die Messung: was liegt im Speicher? */
    stats() {
      let files = 0;
      let bytes = 0;
      for (const entry of entries.values()) {
        if (entry.br) {
          files += 1;
          bytes += entry.br.length;
        }
      }
      return { files, bytes, pending: queue.length + (working ? 1 : 0) };
    },
  };
}
