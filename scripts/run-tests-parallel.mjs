#!/usr/bin/env node
/**
 * Modul: Paralleler Lauf der npm-test-Kette
 * Zweck: Faehrt jeden Schritt der `test`-Kette aus package.json als eigenen
 *        Prozess, mit begrenzter Parallelitaet, und laeuft bei Rot weiter
 * Abhaengigkeiten: /bin/sh, node:child_process
 *
 * Die `test`-Kette ist eine `&&`-Kette aus rund 320 Schritten und die EINE
 * Registry der Suiten (`test:suite-chain` haelt das). Seriell hat sie zwei
 * Kosten: sie dauert, und der erste rote Schritt verdeckt jeden folgenden. Wer
 * drei Suiten gebrochen hat, erfaehrt es in drei Laeufen.
 *
 * KEINE ZWEITE LISTE. Die Schritte kommen aus `scripts.test`, so wie `sh` sie
 * liest: getrennt wird nur an einem `&&` ausserhalb von Anfuehrungszeichen. Ein
 * anderer Operator (`||`, `;`, `|`, `&`, Klammern, Backticks) bricht mit einer
 * Meldung ab, statt still in einen Nachbarschritt zu rutschen. Dass der Parser
 * dieselben Schritte findet wie die Shell, belegt `test:parallel-runner` gegen
 * `sh` selbst.
 *
 * GRENZEN. Der Parser ist kein Shell-Nachbau und wird keiner. Er versteht
 * einfache Kommandos mit Env-Praefixen und Anfuehrungszeichen, getrennt durch
 * `&&`. Alles andere lehnt er mit Exit 2 ab, statt es zu interpretieren:
 *   - andere Operatoren: `||`, `;`, `|`, `&`, Klammern, Zeilenumbruch
 *   - Ersetzungen irgendwo in der Kette, auch in Quotes: `$(`, Backticks, `${`
 *   - Kommentare: `#` am Wortanfang ausserhalb von Quotes
 *   - Schritte, die den Shell-Zustand aendern: `cd`, `export`, `unset`,
 *     `source`, `.`, `set`, `alias`, `ulimit`, `umask`, `pushd`, `popd` oder
 *     nur Zuweisungen - jeder Schritt bekommt seine eigene Shell
 * Die echte Kette braucht nichts davon. Weitere Randfaelle werden abgelehnt oder
 * mit einer Messung beantwortet, nicht nachgebaut (Entscheidung auf #1229).
 *
 * KEINE SUITE, DESHALB KEIN `test:`-NAME. `test:suite-chain` verlangt, dass
 * jedes `test:*`-Script in einer Kette haengt; den Einstieg der Browser-Kette
 * nennt es einmal beim Namen, weil eine Kette nicht in sich selbst haengen
 * kann, und will diese Stelle nicht zur Liste wachsen lassen. Dieser Runner ist
 * ein zweiter Einstieg in DIESELBE Kette - er heisst deshalb wie `coverage`,
 * das die Kette ebenfalls nur faehrt: ausserhalb von `test:` (`test-parallel`).
 *
 * Exit-Code je Schritt kommt aus dem Kindprozess selbst. Ausgabe geht per
 * Datei-Deskriptor ins Log, nicht durch eine Pipe: `cmd | tee` meldet den Code
 * von `tee`.
 *
 * Aufruf:  node scripts/run-tests-parallel.mjs [--jobs N] [--logs DIR]
 *          [--timeout SEKUNDEN] [--grace SEKUNDEN] [--shard I/N] [--list]
 *          [--package DATEI]
 * `--shard 1/2` faehrt den ersten von zwei Teilen. Die Teile entstehen reihum
 * aus der Kette (Schritt 1 in Teil 1, Schritt 2 in Teil 2, Schritt 3 wieder in
 * Teil 1), also ohne zweite Liste; `test:parallel-runner` haelt, dass die
 * Matrix in ci.yml zusammen die ganze Kette faehrt.
 * Logs ohne `--logs`: `<tmpdir>/yuvomi-test-parallel-*`, je Lauf per `mkdtemp`
 * neu (0700); eigene Laufordner ueber 24 h raeumt der naechste Lauf weg.
 * Nur POSIX: `/bin/sh`, Prozessgruppen - wie die `test`-Kette selbst.
 * `--timeout` gilt je Schritt, Default 900 s. `--grace`: so lange wartet ein
 * Abbruch nach SIGTERM, bevor er SIGKILL schickt, Default 5 s.
 * `--heartbeat SEKUNDEN` ist eine Pruefnaht: so oft frischt der Lauf die mtime
 * seines Ordners auf (Default 600), damit der Test nicht zehn Minuten wartet.
 * Exit 0 = alle Schritte gruen, 1 = mindestens einer rot, 2 = Aufruf- oder
 * Parserfehler.
 */

import { spawn } from 'node:child_process';
import {
  closeSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

import { runningGroupMembers } from './process-state.mjs';

const REPO_PACKAGE = fileURLToPath(new URL('../package.json', import.meta.url));

/**
 * Schritte, die nicht neben anderen laufen duerfen - Schritt -> Grund.
 *
 * Eine ALLOWLIST mit Grund je Eintrag, keine Heuristik. Eine Kollision wird an
 * der Quelle behoben (Port 0, `freshTestDbPath()`, `mkdtemp`); hierher gehoert
 * nur, was sich dort nicht beheben laesst. Laufen die Eintraege, dann nach dem
 * parallelen Teil, einzeln. Ein Eintrag, der in der Kette nicht (mehr) steht,
 * bricht den Lauf ab - sonst veraltet die Liste lautlos.
 */
export const SERIAL = new Map([]);

const UNSUPPORTED = new Map([
  ['|', 'Pipe'],
  [';', 'Semikolon'],
  ['\n', 'Zeilenumbruch'],
  ['(', 'Klammer'],
  [')', 'Klammer'],
]);

/*
 * `$(`, Backticks und `${` - UEBERALL in der Kette, auch in Anfuehrungszeichen.
 * In `"$(printf "%s && %s" a b)"` beginnt das innere `"` in der Shell ein neues
 * Quote-Paar; der Parser kennt nur eine Ebene und zerlegte die Kette in drei
 * Teile (Review auf #1229). Nachgebaut wird das nicht - die echte Kette enthaelt
 * nichts davon, und verschachtelte Ersetzungen richtig zu lesen hiesse, die
 * Shell nachzubauen. Auch in einfachen Quotes, wo sie harmlos waeren: eine
 * Regel ohne Ausnahme bleibt pruefbar.
 */
const SUBSTITUTION = /\$\(|\$\{|`/;

/**
 * Zerlegt eine `&&`-Kette in ihre Schritte, so wie `sh` sie trennt.
 *
 * Getrennt wird nur an `&&` ausserhalb von Anfuehrungszeichen; einfache Quotes
 * kennen kein Escape, doppelte und ungequotete den Backslash. Jeder Schritt
 * bleibt woertlich stehen und geht unveraendert an `sh -c`.
 *
 * @param {string} script
 * @returns {string[]}
 */
export function parseChain(script) {
  const substitution = script.match(SUBSTITUTION);
  if (substitution) {
    throw new Error(`Nicht unterstuetzte Ersetzung '${substitution[0]}' bei Zeichen ${substitution.index}: `
      + '$(...), Backticks und ${...} lehnt der Runner ueberall in der Kette ab, auch in Anfuehrungszeichen');
  }
  const steps = [];
  let current = '';
  let quote = null;
  const push = (at) => {
    const step = current.trim();
    if (!step) throw new Error(`Leerer Schritt in der Kette bei Zeichen ${at}`);
    steps.push(step);
    current = '';
  };

  for (let i = 0; i < script.length; i += 1) {
    const c = script[i];
    if (quote === '\'') {
      current += c;
      if (c === '\'') quote = null;
    } else if (quote === '"') {
      current += c;
      if (c === '\\' && i + 1 < script.length) current += script[++i];
      else if (c === '"') quote = null;
    } else if (c === '\\') {
      current += c;
      if (i + 1 < script.length) current += script[++i];
    } else if (c === '\'' || c === '"') {
      current += c;
      quote = c;
    } else if (c === '&') {
      if (script[i + 1] === '&') {
        push(i);
        i += 1;
      } else if (/[<>]$/.test(current)) {
        current += c; // Umleitung wie `2>&1`
      } else {
        throw new Error(`Nicht unterstuetzter Operator '&' bei Zeichen ${i}`);
      }
    } else if (c === '#' && (current === '' || /\s$/.test(current))) {
      // Am Wortanfang beginnt `#` fuer sh einen Kommentar bis zum Zeilenende - ein
      // `&&` dahinter trennt dann nichts mehr. Mitten im Wort ist es ein Zeichen.
      throw new Error(`Nicht unterstuetzter Kommentar (#) bei Zeichen ${i}: sh ignoriert den Rest, der Runner wuerde daran trennen`);
    } else if (UNSUPPORTED.has(c)) {
      throw new Error(`Nicht unterstuetzter Operator (${UNSUPPORTED.get(c)}) bei Zeichen ${i}`);
    } else {
      current += c;
    }
  }
  if (quote) throw new Error(`Offenes Anfuehrungszeichen ${quote} in der Kette`);
  push(script.length);
  for (const step of steps) rejectStateChange(step);
  return steps;
}

/** Die Woerter eines Schritts, an Leerraum ausserhalb von Quotes getrennt; Quotes bleiben stehen. */
function shellWords(step) {
  const words = [];
  let word = '';
  let quote = null;
  for (let i = 0; i < step.length; i += 1) {
    const c = step[i];
    if (quote) {
      word += c;
      if (c === '\\' && quote === '"' && i + 1 < step.length) word += step[++i];
      else if (c === quote) quote = null;
    } else if (c === '\\') {
      word += c;
      if (i + 1 < step.length) word += step[++i];
    } else if (c === '\'' || c === '"') {
      word += c;
      quote = c;
    } else if (/\s/.test(c)) {
      if (word) words.push(word);
      word = '';
    } else {
      word += c;
    }
  }
  if (word) words.push(word);
  return words;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const STATE_CHANGING = new Set(['cd', 'export', 'unset', 'source', '.', 'set', 'alias', 'ulimit', 'umask', 'pushd', 'popd']);

/**
 * Seriell in EINER Shell wirkt `cd x && npm run y` auf den naechsten Schritt,
 * im Runner bekommt jeder Schritt eine frische Shell - dasselbe gilt fuer
 * `export`, `MARK=ok` ohne Kommando und die uebrigen Eintraege. Env-Praefixe
 * vor einem Kommando (`DB_PATH=:memory: node ...`) gelten nur fuer dieses und
 * bleiben erlaubt.
 */
function rejectStateChange(step) {
  const command = shellWords(step).find((word) => !ASSIGNMENT.test(word));
  if (command === undefined) {
    throw new Error(`Schritt '${step}' besteht nur aus Zuweisungen und veraendert den Shell-Zustand, den der Runner je Schritt neu anlegt`);
  }
  const name = command.replace(/["'\\]/g, '');
  if (STATE_CHANGING.has(name)) {
    throw new Error(`Schritt '${step}' veraendert den Shell-Zustand (${name}), den der Runner je Schritt neu anlegt`);
  }
}

/** Die Schritte der `test`-Kette einer package.json, samt Arbeitsverzeichnis. */
export function loadSteps(packagePath = REPO_PACKAGE) {
  const pkg = JSON.parse(readFileSync(packagePath, 'utf8'));
  if (typeof pkg.scripts?.test !== 'string') throw new Error(`${packagePath} hat kein scripts.test`);
  return { steps: parseChain(pkg.scripts.test), cwd: path.dirname(path.resolve(packagePath)) };
}

/**
 * Liest `i/n`. Alles andere ist ein Aufruffehler: ein verschriebener Teil darf
 * nicht als ganze Kette oder als leerer gruener Lauf enden.
 *
 * @param {string} raw
 * @returns {{ index: number, count: number }}
 */
function parseShard(raw) {
  const m = /^(\d+)\/(\d+)$/.exec(raw);
  const index = Number(m?.[1]);
  const count = Number(m?.[2]);
  if (!m || index < 1 || index > count) throw new Error(`--shard erwartet I/N mit 1 <= I <= N, nicht '${raw}'`);
  return { index, count };
}

/**
 * Die Schritte eines Teils, reihum aus der Kette: lange Nachbarn verteilen sich.
 *
 * @param {string[]} steps
 * @param {{ index: number, count: number } | null} shard
 */
function stepsOfShard(steps, shard) {
  if (!shard) return steps;
  const part = steps.filter((_, i) => i % shard.count === shard.index - 1);
  if (!part.length) throw new Error(`--shard ${shard.index}/${shard.count} enthaelt keinen der ${steps.length} Schritte`);
  return part;
}

/** Groesster Sekundenwert, den ein Node-Timer noch haelt: floor((2^31-1) / 1000). */
const MAX_TIMER_SECONDS = Math.floor(2147483647 / 1000);

function parseArgs(argv) {
  const opts = {
    jobs: Math.max(1, os.availableParallelism() - 1),
    logs: null,
    timeout: 900,
    grace: 5,
    heartbeat: HEARTBEAT_SECONDS,
    shard: /** @type {{ index: number, count: number } | null} */ (null),
    list: false,
    packagePath: REPO_PACKAGE,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${arg} braucht einen Wert`);
      return argv[++i];
    };
    const count = (raw, min, max = Infinity) => {
      if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
        const range = max === Infinity ? `>= ${min}` : `von ${min} bis ${max}`;
        throw new Error(`${arg} erwartet eine ganze Zahl ${range}, nicht '${raw}'`);
      }
      return Number(raw);
    };
    // `setTimeout` kennt hoechstens 2^31-1 ms; darueber setzt Node den Timer mit
    // einer Warnung auf 1 ms, und jeder Schritt fiele sofort ueber den Timeout.
    // `--grace` bekommt dieselbe Grenze, damit beide Sekundenwerte gleich gelten.
    const seconds = (raw) => count(raw, 0, MAX_TIMER_SECONDS);
    if (arg === '--jobs' || arg === '-j') opts.jobs = count(value(), 1);
    else if (arg === '--logs') opts.logs = path.resolve(value());
    else if (arg === '--timeout') opts.timeout = seconds(value()); // 0 = ohne Limit
    else if (arg === '--grace') opts.grace = seconds(value());
    else if (arg === '--heartbeat') opts.heartbeat = count(value(), 1, MAX_TIMER_SECONDS); // Pruefnaht fuer den Test
    else if (arg === '--package') opts.packagePath = path.resolve(value());
    else if (arg === '--shard') opts.shard = parseShard(value());
    else if (arg === '--list') opts.list = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`Unbekanntes Argument: ${arg}`);
  }
  return opts;
}

/**
 * Dauer fuer die Ausgabe. Gerundet wird VOR der Zerlegung in Minuten und
 * Sekunden - sonst wird aus 119,6 s "1m60s" und aus 59,96 s "60.0s" (Review
 * auf #1229).
 */
export const fmt = (ms) => {
  const tenths = Math.round(ms / 100);
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;
};

const slug = (step) => step.replace(/^npm run /, '').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);

/** Laufende Prozessgruppen, damit ein Abbruch sie mitnimmt. */
const running = new Set();

/** Nach einem Abbruch startet kein Schritt mehr. */
let interrupted = false;

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/*
 * DER LOGORDNER EINES LAUFS OHNE `--logs`: `mkdtemp` DIREKT UNTER TMPDIR.
 *
 * Keine feste Wurzel. Die Fassungen davor schrieben unter
 * `<tmpdir>/yuvomi-test-parallel`, und jeder Befund auf #1229 kam von diesem
 * einen vorhersagbaren Namen: zwei Laeufe teilten einen Ordner, er entstand mit
 * 0755, ein zweiter Nutzer bekam EACCES - und unter einem `/tmp`, das alle
 * beschreiben duerfen, lenkte ein vorab gelegter Symlink den Runner in ein
 * fremdes Verzeichnis: `mkdirSync(recursive)` wirft dort nicht, `statSync` und
 * `chmodSync` folgen dem Link, der Runner setzte das Ziel auf 0700, schrieb
 * hinein und raeumte darin auf. Eine UID im Namen aendert daran nichts, der
 * Name bliebe vorhersagbar. `mkdtemp` legt atomar an, mit 0700 und einem Namen,
 * den niemand vorher kennt - kein `chmod` auf einen vorgefundenen Pfad.
 */
const RUN_PREFIX = 'yuvomi-test-parallel-';
const RUN_DIR_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** So oft frischt ein laufender Runner die mtime seines Laufordners auf - weit unter RUN_DIR_MAX_AGE_MS. */
const HEARTBEAT_SECONDS = 10 * 60;

/**
 * Haelt die mtime von `dir` frisch, solange der Lauf lebt: sofort, alle
 * `intervalMs` und bei jedem Aufruf von `touch()`.
 *
 * Ein neues Log allein reicht nicht. Ein Schritt schreibt ueber seinen offenen
 * Deskriptor, und das aendert die mtime des ORDNERS nicht; mit `--timeout 0`
 * und einem Schritt, der lange keine neue Datei anlegt, sah ein aktiver Lauf
 * nach 24 h alt aus, ein zweiter Lauf loeschte ihn, und `summary.json`
 * scheiterte mit ENOENT (Review auf #1229). Der Timer ist `unref()`t: er haelt
 * den Prozess nicht am Leben.
 */
export function startHeartbeat(dir, intervalMs = HEARTBEAT_SECONDS * 1000) {
  const touch = () => {
    const now = new Date();
    try { utimesSync(dir, now, now); } catch { /* Ordner weg - summary.json meldet das laut */ }
  };
  touch();
  const timer = setInterval(touch, intervalMs);
  timer.unref();
  return { touch, stop: () => clearInterval(timer) };
}

/**
 * Raeumt alte Laufordner weg - nur, wenn es sicher geht. Lieber etwas liegen
 * lassen als Fremdes loeschen: ein Eintrag `yuvomi-test-parallel-*` direkt in
 * tmpdir, per `lstat` gelesen (kein Symlink, ein echtes Verzeichnis), mit der
 * eigenen UID (wo es UIDs gibt; unter Windows zaehlen nur Art und Alter) und
 * aelter als 24 h. Ein laufender Lauf ist frisch, weil sein Herzschlag
 * (`startHeartbeat`) die mtime seines Ordners alle 10 min neu setzt.
 *
 * Wurzel, Uhr und UID lassen sich unterschieben, damit der Test jeden Zweig
 * ohne zweiten Nutzer und ohne Warten sieht.
 *
 * @returns {string[]} die Namen der geloeschten Ordner
 */
export function cleanupOldRuns({
  tmpdir = os.tmpdir(), now = Date.now(), uid = process.getuid?.(), maxAgeMs = RUN_DIR_MAX_AGE_MS,
} = {}) {
  const removed = [];
  let names;
  try { names = readdirSync(tmpdir); } catch { return removed; }
  for (const name of names.sort()) {
    if (!name.startsWith(RUN_PREFIX)) continue;
    const dir = path.join(tmpdir, name);
    try {
      const stat = lstatSync(dir);
      if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
      if (typeof uid === 'number' && stat.uid !== uid) continue;
      if (now - stat.mtimeMs <= maxAgeMs) continue;
      rmSync(dir, { recursive: true, force: true });
      removed.push(name);
    } catch { /* inzwischen weg oder nicht lesbar - liegen lassen */ }
  }
  return removed;
}

function defaultLogDir() {
  cleanupOldRuns();
  return mkdtempSync(path.join(os.tmpdir(), RUN_PREFIX));
}

function runStep({ step, index }, { cwd, logDir, timeoutMs }) {
  const logPath = path.join(logDir, `${String(index + 1).padStart(3, '0')}-${slug(step)}.log`);
  const fd = openSync(logPath, 'w');
  const started = performance.now();
  return new Promise((resolve) => {
    let timedOut = false;
    let timer = null;
    // Eigene Prozessgruppe: ein Timeout oder Abbruch trifft auch npm -> sh -> node.
    const child = spawn('/bin/sh', ['-c', step], { cwd, stdio: ['ignore', fd, fd], detached: true });
    closeSync(fd);
    running.add(child);
    const finish = (code, signal, error) => {
      if (timer) clearTimeout(timer);
      running.delete(child);
      resolve({
        step, index, logPath, code, signal, error, timedOut,
        ok: !error && !timedOut && code === 0,
        ms: performance.now() - started,
      });
    };
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* schon weg */ }
      }, timeoutMs);
    }
    child.once('error', (err) => finish(null, null, err.message));
    child.once('exit', (code, signal) => finish(code, signal, null));
  });
}

function verdict(r) {
  if (r.error) return `Startfehler: ${r.error}`;
  if (r.timedOut) return 'Timeout';
  if (r.signal) return `Signal ${r.signal}`;
  return `exit ${r.code}`;
}

/**
 * Faehrt die Schritte: der parallele Teil mit `jobs` Plaetzen, danach die
 * SERIAL-Eintraege einzeln. Liefert die Ergebnisse in Kettenreihenfolge.
 * `chain` ist die ganze Kette, wenn `steps` nur ein Teil ist: ein SERIAL-Eintrag
 * aus einem anderen Teil ist nicht veraltet.
 */
export async function runSteps(steps, { cwd, logDir, jobs, timeoutMs, serial = SERIAL, chain = steps, onResult = () => {} }) {
  const stale = [...serial.keys()].filter((s) => !chain.includes(s));
  if (stale.length) throw new Error(`SERIAL nennt Schritte, die nicht in der Kette stehen: ${stale.join(', ')}`);

  const items = steps.map((step, index) => ({ step, index }));
  const parallel = items.filter((item) => !serial.has(item.step));
  const alone = items.filter((item) => serial.has(item.step));
  const results = [];
  let next = 0;
  const worker = async () => {
    while (!interrupted && next < parallel.length) {
      const result = await runStep(parallel[next++], { cwd, logDir, timeoutMs });
      results.push(result);
      onResult(result, results.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, parallel.length) }, worker));
  for (const item of alone) {
    if (interrupted) break;
    const result = await runStep(item, { cwd, logDir, timeoutMs });
    results.push(result);
    onResult(result, results.length);
  }
  return results.sort((a, b) => a.index - b.index);
}

async function main(argv) {
  let opts;
  let loaded;
  let steps;
  try {
    opts = parseArgs(argv);
    if (opts.help) {
      console.log('node scripts/run-tests-parallel.mjs [--jobs N] [--logs DIR] [--timeout SEKUNDEN] [--grace SEKUNDEN] [--shard I/N] [--list] [--package DATEI]');
      return 0;
    }
    loaded = loadSteps(opts.packagePath);
    steps = stepsOfShard(loaded.steps, opts.shard);
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  const { steps: chain, cwd } = loaded;
  const shard = opts.shard && `${opts.shard.index}/${opts.shard.count}`;
  const part = shard ? `Teil ${shard}: ` : '';
  if (opts.list) {
    for (const step of steps) console.log(step);
    return 0;
  }

  const logDir = opts.logs ?? defaultLogDir();
  if (opts.logs) mkdirSync(logDir, { recursive: true });
  const heartbeat = startHeartbeat(logDir, opts.heartbeat * 1000);

  /*
   * EIN ABBRUCH RAEUMT AUF, BEVOR ER ENDET. Die Fassung davor schickte einmal
   * SIGTERM und beendete sich sofort: ein Schritt mit eigenem SIGTERM-Handler
   * lief als Waise weiter (Review auf #1229). Jetzt: kein neuer Schritt,
   * SIGTERM an die Gruppen, warten, nach `--grace` SIGKILL an alles, was noch
   * laeuft, erst dann Exit 130 (SIGINT) bzw. 143 (SIGTERM). Ob etwas laeuft,
   * entscheidet der Prozesszustand, nicht `kill(pid, 0)` - ein Zombie laeuft
   * nicht (scripts/process-state.mjs).
   *
   * EIN ZWEITES SIGNAL ESKALIERT NUR MIT ABSTAND. Ctrl+C unter `npm run
   * test-parallel` kommt zweimal an: vom Terminal an die ganze
   * Vordergrund-Prozessgruppe und noch einmal von npm weitergereicht. Die
   * Fassung davor nahm schon das zweite als "nicht mehr warten": Exit 130 nach
   * 53 ms, der Schritt ohne Karenz getoetet (Review auf #1229). Wer wirklich
   * nicht warten will, drueckt spaeter noch einmal - erst ein Signal mehr als
   * SECOND_SIGNAL_GAP_MS (monoton) nach dem ersten oder ein drittes Signal
   * schickt sofort SIGKILL. Das dritte Signal greift auch dann, wenn die
   * Event-Loop blockiert war und alle Signale direkt nacheinander zugestellt
   * wurden (#3380).
   */
  const SECOND_SIGNAL_GAP_MS = 1000;
  const exitCodes = { SIGINT: 130, SIGTERM: 143 };
  let groups = [];
  let stopping = null;
  let firstSignalAt = 0;
  let signalCount = 0;
  const signalGroups = (sig) => {
    for (const pgid of groups) {
      try { process.kill(-pgid, sig); } catch { /* Gruppe schon leer */ }
    }
  };
  const waitForGroups = async (ms, step) => {
    for (const deadline = performance.now() + ms; runningGroupMembers(groups).length && performance.now() < deadline;) await pause(step);
    return runningGroupMembers(groups).length;
  };
  const stop = (signal) => {
    signalCount += 1;
    if (stopping) {
      if (signalCount < 3 && performance.now() - firstSignalAt <= SECOND_SIGNAL_GAP_MS) return; // dasselbe Ctrl+C, von npm weitergereicht
      console.error('Zweites Signal - SIGKILL an die Gruppen, ohne Karenz');
      signalGroups('SIGKILL');
      process.exit(exitCodes[signal] ?? 130);
    }
    firstSignalAt = performance.now();
    interrupted = true;
    groups = [...running].map((child) => child.pid);
    stopping = (async () => {
      console.error(`\nAbbruch (${signal}) - SIGTERM an ${groups.length} Prozessgruppe(n), Logs in ${logDir}`);
      signalGroups('SIGTERM');
      if (await waitForGroups(opts.grace * 1000, 100)) {
        console.error(`Nach ${opts.grace} s laeuft noch etwas - SIGKILL an die Gruppen`);
        signalGroups('SIGKILL');
        await waitForGroups(2000, 50);
      }
      process.exit(exitCodes[signal] ?? 130);
    })();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);

  console.log(`${part}${steps.length} ${shard ? `von ${chain.length} Schritten` : 'Schritte'}, ${opts.jobs} Jobs, Logs in ${logDir}`);
  const width = String(steps.length).length;
  const started = performance.now();
  let results;
  try {
    results = await runSteps(steps, {
      chain,
      cwd,
      logDir,
      jobs: opts.jobs,
      timeoutMs: opts.timeout * 1000,
      onResult: (r, done) => {
        heartbeat.touch();
        const mark = r.ok ? 'ok  ' : 'ROT ';
        console.log(`[${String(done).padStart(width)}/${steps.length}] ${mark} ${fmt(r.ms).padStart(7)}  ${r.step}${r.ok ? '' : `  (${verdict(r)})`}`);
      },
    });
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  // Nach einem Abbruch endet der Prozess in `stop`, nicht mit einer Zusammenfassung ueber halbe Ergebnisse.
  if (stopping) await stopping;
  const wall = performance.now() - started;

  const red = results.filter((r) => !r.ok);
  const sum = results.reduce((acc, r) => acc + r.ms, 0);
  const slowest = [...results].sort((a, b) => b.ms - a.ms).slice(0, 10);
  writeFileSync(path.join(logDir, 'summary.json'), `${JSON.stringify({
    jobs: opts.jobs,
    shard,
    wallMs: Math.round(wall),
    sumMs: Math.round(sum),
    steps: results.map((r) => ({ step: r.step, ok: r.ok, code: r.code, signal: r.signal, timedOut: r.timedOut, ms: Math.round(r.ms), log: r.logPath })),
  }, null, 2)}\n`);

  console.log('');
  console.log(`Langsamste ${slowest.length}:`);
  for (const r of slowest) console.log(`  ${fmt(r.ms).padStart(7)}  ${r.step}`);
  if (red.length) {
    console.log('');
    console.log(`Rot (${red.length}):`);
    for (const r of red) console.log(`  ${r.step}  (${verdict(r)})\n    ${r.logPath}`);
  }
  console.log('');
  console.log(`${part}${results.length} Schritte, ${results.length - red.length} gruen, ${red.length} rot - ${opts.jobs} Jobs, Dauer ${fmt(wall)} (Summe der Schritte ${fmt(sum)})`);
  console.log(`Logs: ${logDir}`);
  heartbeat.stop();
  return red.length ? 1 : 0;
}

/**
 * Als Programm gestartet oder nur importiert (von test:parallel-runner)?
 *
 * Beide Seiten ueber `realpathSync`. Der Loader loest `import.meta.url` ueber
 * Symlinks auf, `process.argv[1]` bleibt, wie getippt. Die erste Fassung
 * verglich nur `path.resolve(argv[1])`: ueber einen Symlink gestartet - unter
 * macOS reicht `/tmp` statt `/private/tmp` - endete der Runner mit Exit 0 und
 * ohne Ausgabe, auch bei roter Kette (Review auf #1229).
 */
function startedAsProgram() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsProgram()) {
  process.exitCode = await main(process.argv.slice(2));
}
