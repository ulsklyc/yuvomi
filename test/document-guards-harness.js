/**
 * Modul: Test-Infrastruktur - Harness der Dokument-Guards (Guard-Ebene 4)
 *
 * Zweck: einen echten Browser gegen eine echte Instanz fahren, damit Guards
 *        messen koennen, was im gerenderten Dokument steht - nicht was im
 *        Stylesheet geschrieben ist.
 *
 * WARUM EINE EIGENE EBENE (Redesign-Handoff §2, „vier Guard-Ebenen"):
 * drei Befundklassen des Architektur-Audits 2026-08-07 sind im Quelltext
 * unsichtbar und im Dokument offensichtlich.
 *   - Ein Kontrastverstoss aus der KOMPOSITION zweier Regeln (ein
 *     Nachfahren-Selektor greift in einen Knopf hinein) stand seit Runde 1
 *     live bei 1.13:1. Der bestehende Token-Guard prueft Token-PAARE und kann
 *     ihn prinzipiell nicht sehen.
 *   - Ein Kopf-Ueberlauf von 79px war nur durch `overflow-x: hidden` verdeckt.
 *   - Zielgroessen misst keine Textsuche.
 * Alle drei fand ein Reviewer. Beim naechsten Mal ist kein Reviewer da.
 *
 * ABGRENZUNG ZU `npm test`: diese Suite haengt bewusst NICHT in der
 * netzfreien Kette. Sie braucht einen eigenen Serverprozess und einen Browser;
 * die uebrige Testinfrastruktur laeuft in EINEM Prozess gegen echtes SQLite -
 * wo sie Routen ueber HTTP prueft, lauscht der Server im Testprozess selbst auf
 * einem lokalen Port - und soll das bleiben. Der Suite-Registry-Guard
 * (test-suite-chain.js) kennt diese Zweiteilung als REGEL: eine Suite, deren
 * Datei `puppeteer` importiert, haengt in `test:document-guards` statt in
 * `test`. Keine Namensausnahme.
 *
 * KEIN NETZZUGRIFF: der Server laeuft auf localhost gegen eine temporaere
 * SQLite-Datei, der Service Worker wird im Testkontext abgeschaltet (sonst
 * misst man den Shell-Cache statt der Aenderung).
 *
 * Aufruf ueber test/test-document-guards.js. Waehrend der Entwicklung kann
 * `DOCUMENT_GUARDS_BASE_URL` auf einen bereits laufenden Preview-Server
 * zeigen; dann entfaellt das Hochfahren samt Seed - und mit ihm die Isolation
 * der Sonden (#1104), weil es keinen Server gibt, den `reset()` neu starten
 * koennte. Ein solcher Lauf taugt deshalb nicht als Beleg.
 */

import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3-multiple-ciphers';
import puppeteer from 'puppeteer';
import { launchBrowser } from '../scripts/lib/chrome-executable.js';
import { SETTINGS_LEAVES } from '../public/settings/registry.ts';
import { tempDir } from './tmp-dir.js';
import { layoutOf } from '../server/utils/frontend-dir.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Verwirft jede Erinnerung des Ausgangsstands (#1160).
 *
 * Der Seed traegt Geburtstage mit festem Datum und Vorlauf, und der Harness
 * seedet am Lauftag. An solchen Tagen ist eine Erinnerung faellig, ihr Toast
 * liegt ueber dem Fuss eines offenen Dialogs und nimmt den Klick auf
 * "Speichern": am 12.09.2026 wurden dadurch drei Kalender-Sonden rot, einen Tag
 * spaeter waeren sie zufaellig wieder gruen gewesen. Keine Sonde prueft
 * Erinnerungen, also soll auch keine davon abhaengen, an welchem Tag der
 * Handlauf faehrt. Der Fehler in der Oberflaeche selbst ist #1160; seine Sonde
 * (test-toast-dialog-browser.js) legt ihre faellige Erinnerung selbst an.
 *
 * VERWORFEN, NICHT GELOESCHT, und die Geburtstage bleiben unangetastet. Ihre
 * Kalendertermine und Erinnerungen entstehen erst beim ersten Abgleich
 * (`syncAllBirthdayReminders`, ausgeloest von `GET /reminders/pending`); deshalb
 * gleicht `startHarness` einmal als die angemeldete Person ab, BEVOR diese
 * Funktion laeuft. Der erste Versuch leerte stattdessen `reminder_offset` - der
 * Wert bedeutet in `syncBirthdayCalendarEvent` aber auch "kein Termin", und der
 * Kalender haette fuer den ganzen Lauf keinen einzigen Geburtstag mehr gezeigt
 * (Review an #1161). Dass eine Verwerfung den naechsten Abgleich ueberlebt, gilt
 * erst, seit `syncBirthdayReminder` die Zeile desselben Termins behaelt.
 */
function dismissAllReminders(dbPath) {
  const db = new Database(dbPath);
  try {
    return db.prepare('UPDATE reminders SET dismissed = 1 WHERE dismissed = 0').run().changes;
  } finally {
    db.close();
  }
}

/**
 * SortableJS in der Testanordnung: dieselbe Modulinstanz, die utils/sortable.ts laedt.
 * `Sortable.get(el)` sagt dort, ob an einem Element gerade gezogen werden kann.
 */
export const SORTABLE_MODULE = '/node_modules/sortablejs/modular/sortable.esm.js';

/** Die 16 Hauptrouten - dieselbe Liste, die capture.mjs und head-audit belegen. */
export const ROUTES = {
  dashboard: '/',
  tasks: '/tasks',
  calendar: '/calendar',
  shopping: '/shopping',
  meals: '/meals',
  recipes: '/recipes',
  pantry: '/pantry',
  notes: '/notes',
  contacts: '/contacts',
  birthdays: '/birthdays',
  budget: '/budget',
  documents: '/documents',
  health: '/health',
  rewards: '/rewards',
  housekeeping: '/housekeeping',
  settings: '/settings',
};

/**
 * Die Settings-Blaetter - ABGELEITET, nicht aufgezaehlt.
 *
 * `ROUTES` oben faehrt `/settings` und landet damit auf der Domaenen-Uebersicht.
 * Dahinter liegen 23 Blaetter mit eigener Route, und keines davon hatte je eine
 * Sonde gesehen: die Rechtevergabe, die Familienverwaltung, die API-Token, die
 * Backup-Wiederherstellung und jedes Sync-Konto. Elf Sonden massen 16 Module und
 * ein Uebersichtsraster.
 *
 * DIE QUELLE IST DIE REGISTRY, WEIL SIE DIE ROUTEN AUCH ERZEUGT: `shell/router/routes.ts`
 * baut die Routentabelle aus genau diesem Array. Eine Handliste hier wuerde beim
 * naechsten IA-Umbau still veralten - und zwar in die falsche Richtung: ein neu
 * dazugekommenes Blatt fiele lautlos aus jeder Messung, so wie es diese 23 zwoelf
 * Sessions lang getan haben. Der Preis dafuer ist ein Import aus `public/` in den
 * Testbaum, und den zahlt `test-settings-navigation.js` fuer dieselbe Quelle
 * bereits.
 *
 * ES SIND ALLE 23, NICHT DIE OEFFENTLICHEN SIEBEN: der Harness meldet sich als
 * `linda` an, und die ist im Seed `admin` (scripts/seed-demo.js:279). Ein
 * nicht-administrativer Aufruf wuerde von `findSettingsLeaf` auf
 * `/settings/personal/account` umgeleitet, und die Sonde maesse sechzehnmal
 * dasselbe Konto-Formular, ohne es zu merken.
 */
export const SETTINGS_ROUTES = Object.freeze(Object.fromEntries(
  SETTINGS_LEAVES.map((leaf) => [`settings/${leaf.id}`, leaf.path]),
));

/**
 * Die Seiten VOR der Anmeldung.
 *
 * WARUM SIE EIGENS STEHEN: `ROUTES` oben sind angemeldete Zustaende, und
 * `openPage` reicht dafuer ein Sitzungs-Cookie durch. Alle vier Guard-Ebenen
 * und alle Sonden massen deshalb ausschliesslich die App hinter dem Login -
 * der Erstkontakt und der Weg jedes neuen Familienmitglieds hatte nie eine
 * Sonde gesehen (Audit 2026-08-08, P2-5).
 *
 * `offline.html` gehoert dazu: sie ist die Service-Worker-Huelle, laedt kein
 * App-Stylesheet und faellt damit aus jeder anderen Pruefung heraus.
 *
 * Die Tokens sind Attrappen - beide Seiten rendern ihr Formular auch mit einem
 * ungueltigen Token; geprueft wird die Struktur, nicht der Einloeseweg.
 */
export const ANON_ROUTES = {
  login: '/login',
  'forgot-password': '/forgot-password',
  'reset-password': '/reset-password?token=demo-token-for-audit',
  join: '/join?token=demo-token-for-audit',
  setup: '/setup',
  offline: '/offline.html',
};

export const DEVICES = {
  desktop: { width: 1280, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  mobile: { width: 375, height: 812, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  /* DIE KOMPAKTE HOEHENKLASSE (tokens.css §11c, DESIGN.md „Die Chrome-Regel").
   *
   * 640x400 ist kein erfundener Wert: es ist ein 1280x800-Laptop bei 200 %
   * Browserzoom, also genau der Zustand, den WCAG 1.4.4 verlangt. Dieselben
   * Masse hat ein Splitscreen-Tablet und ungefaehr jedes Telefon im Querformat.
   *
   * Bewusst KEIN Touch: wer auf 200 % zoomt, sitzt in aller Regel an einem
   * Zeigergeraet, und `--target-base` schaltet ueber `(hover: none)`. Eine
   * dritte Welt mit Touch waere ein vierter Zustand fuer jede Sonde, die sie
   * faehrt - dieselbe Rechnung, die LEAVES_SKIPPED oben fuehrt. */
  short: { width: 640, height: 400, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  /* DAS TABLET IM HOCHFORMAT (820x1180, iPad Air / iPad 10. Generation), mit
   * Touch wie das Geraet. Zwischen Telefon (375) und Desktop (1280) liegen die
   * Breitenstufen der meisten Seitenblaetter (640, 768, 1024 und die
   * Container-Stufen), und test:page-golden zeichnete keine davon (#3274):
   * jede Seite zeichnet hier `admin-tablet`. */
  tablet: { width: 820, height: 1180, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

function run(cmd, args, env) {
  return new Promise((res, rej) => {
    const child = spawn(cmd, args, { cwd: REPO, env: { ...process.env, ...env }, stdio: 'ignore' });
    child.on('error', rej);
    child.on('exit', (code) => (code === 0 ? res() : rej(new Error(`${args[0]} exit ${code}`))));
  });
}

async function waitForHttp(baseUrl, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${baseUrl}/login`, { redirect: 'manual' });
      if (r.status < 500) return;
    } catch {
      /* noch nicht oben */
    }
    await wait(200);
  }
  throw new Error(`Server auf ${baseUrl} kam nicht hoch`);
}

function startServer(dbPath, port) {
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: REPO,
    env: {
      ...process.env,
      NODE_ENV: 'development',
      DB_PATH: dbPath,
      PORT: String(port),
      BIND_ADDRESS: '127.0.0.1',
      BASE_URL: `http://127.0.0.1:${port}`,
      SESSION_SECRET: 'document-guards-secret-0123456789abcdef',
      // Kein beim Start erzeugter Schluessel fuer die Harness-DB
      // (server/utils/auto-secrets.js): die Suite misst Oberflaeche.
      DB_ENCRYPTION_AUTO_KEY: 'false',
      // Der Login-Limiter laesst fuenf Versuche pro Minute zu. Das ist fuer die
      // App richtig und fuer eine Suite, die mehrfach hintereinander laeuft,
      // eine Fehlerquelle, die wie ein fehlender Seed aussieht.
      RATE_LIMIT_MAX_ATTEMPTS: '1000',
      // Hintergrundarbeit aus dem Messfenster halten.
      DISABLE_BACKUP_SCHEDULER: '1',
      // Die Browser-Suiten laufen gegen die Testanordnung (npm run
      // build:browser-tests); der Server liefert sie nur auf ausdruecklichen
      // Wunsch (server/utils/frontend-dir.js). Die Smoke-Suite des
      // ausgelieferten Builds (test:built-app-browser) laeuft gegen das Buendel.
      YUVOMI_BUILD_LAYOUT: layoutOf(join(REPO, 'dist')) === 'modules' ? 'modules' : '',
    },
    stdio: 'ignore',
  });
  return child;
}

async function stopServer(child) {
  // `signalCode` zaehlt mit: ein per Signal beendeter Prozess hat keinen
  // `exitCode`, und auf sein `exit` zu warten hiesse ewig warten.
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  // ERST NACH DEM EXIT ZURUECK, auch nach SIGKILL. Seit `reset()` folgt auf
  // jedes Stoppen ein Kopieren der Datenbank und ein Neustart auf demselben
  // Port - ein Server, der noch stirbt, schreibt dann in die Kopie oder haelt
  // den Port.
  const exited = new Promise((res) => child.once('exit', res));
  child.kill('SIGTERM');
  const hard = setTimeout(() => child.kill('SIGKILL'), 5000);
  await exited;
  clearTimeout(hard);
}

/**
 * Kopiert eine SQLite-Datenbank samt `-wal` und `-shm` - nur bei gestopptem
 * Server. Die drei gehoeren zusammen: eine Hauptdatei ohne ihre WAL ist ein
 * aelterer Stand, und eine liegengebliebene WAL neben einer fremden
 * Hauptdatei spielt SQLite beim naechsten Oeffnen auf die falsche Datei.
 * Deshalb wird am Ziel zuerst alles entfernt.
 */
function copyDatabase(from, to) {
  for (const suffix of ['-wal', '-shm', '']) rmSync(`${to}${suffix}`, { force: true });
  for (const suffix of ['', '-wal', '-shm']) {
    if (existsSync(`${from}${suffix}`)) copyFileSync(`${from}${suffix}`, `${to}${suffix}`);
  }
}

/** Meldet sich einmal an und liefert die Session-Cookies als puppeteer-Objekte. */
async function loginCookies(baseUrl) {
  let res;
  // Ein 429 ist hier kein Fehler der Suite, sondern der Nachhall eines
  // vorherigen Laufs im selben Minutenfenster (fuenf Versuche pro IP). Beim
  // eigenen Server ist der Limiter per Env hochgesetzt; gegen einen externen
  // Preview-Server hilft nur kurz warten.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'linda', password: 'demo1234' }),
    });
    if (res.status !== 429) break;
    await wait(8000);
  }
  if (!res.ok) {
    throw new Error(
      `Login als linda/demo1234 fehlgeschlagen (${res.status}) - ` +
        `${res.status === 429 ? 'Login-Limiter, eine Minute warten' : 'Seed vorhanden?'}`,
    );
  }
  const { hostname } = new URL(baseUrl);
  return res.headers.getSetCookie().map((raw) => {
    const [pair] = raw.split(';');
    const idx = pair.indexOf('=');
    return {
      name: pair.slice(0, idx).trim(),
      value: pair.slice(idx + 1).trim(),
      domain: hostname,
      path: '/',
    };
  });
}

/**
 * Faehrt Server (falls noetig) und Browser hoch.
 *
 * `reset()` stellt vor jeder Sonde den Ausgangsstand wieder her (#1104): der
 * Server startet neu auf dem Stand nach Seed und Anmeldung, und die Sonde
 * bekommt einen frischen Browser-Kontext. Gegen `DOCUMENT_GUARDS_BASE_URL`
 * gibt es keinen Server zum Neustarten - dort erneuert `reset()` nur den
 * Kontext, und Limit wie Daten laufen weiter von Sonde zu Sonde.
 *
 * @returns {Promise<{baseUrl: string, browser: import('puppeteer').Browser, context: import('puppeteer').BrowserContext, reset: () => Promise<void>, close: () => Promise<void>}>}
 */
export async function startHarness() {
  const external = process.env.DOCUMENT_GUARDS_BASE_URL;
  let server = null;
  let tmpDir = null;
  let dbPath = null;
  let port = null;
  let baseUrl = external;

  let migrator = null;
  let browser = null;

  // SCHEITERT EIN SCHRITT NACH DEM ERSTEN SERVERSTART, RAEUMT ER AUF (#1446).
  // Warf der Browserstart - damals etwa, weil der gepinnte Chrome lokal fehlte -,
  // stoppte niemand den eben gestarteten Server: der Kindprozess hielt den
  // Testprozess am Leben, die Suite hing statt rot zu werden, und wer sie
  // abbrach, liess den Server laufen. Dasselbe galt fuer eine gescheiterte
  // Anmeldung, den Erinnerungs-Abgleich und einen Server, der nicht hochkam.
  // Deshalb laeuft alles bis zur Rueckgabe in EINEM try, und der Fehler geht
  // unveraendert weiter - er ist die Meldung, die der Lauf braucht.
  try {
    if (!external) {
      tmpDir = tempDir('yuvomi-document-guards-');
      dbPath = join(tmpDir, 'guards.db');
      port = await freePort();
      baseUrl = `http://127.0.0.1:${port}`;

      // Erster Start migriert das leere Schema. Der Seed laeuft danach als
      // eigener Prozess auf derselben Datei - deshalb muss der Server dafuer
      // aus dem Weg sein, statt parallel auf die WAL zu schreiben.
      migrator = startServer(dbPath, port);
      await waitForHttp(baseUrl);
      await stopServer(migrator);

      // Der Seed liest `.env` (#2114), dieser Server nicht: derselbe Schluessel
      // wie beim Server, sonst verschluesselte ein Schluessel aus einer lokalen
      // `.env` die Datei, die der Server danach nicht mehr oeffnet.
      await run(process.execPath, ['scripts/seed-demo.js', '--db', dbPath, '--locale', 'de'], {
        DB_ENCRYPTION_KEY: process.env.DB_ENCRYPTION_KEY ?? '',
      });

      server = startServer(dbPath, port);
      await waitForHttp(baseUrl);
    }

    browser = await launchBrowser(puppeteer, {
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    // EINMAL anmelden, Cookie an alle Seiten weiterreichen.
    //
    // WARUM NICHT PRO SEITE: `/api/v1/auth/login` haengt hinter einem Limiter mit
    // fuenf Versuchen pro Minute. Eine Suite, die pro Sprache und pro
    // Geraet-Theme-Paar neu anmeldet, faellt beim zweiten Lauf hintereinander in
    // ihn hinein - und der Fehler sieht dann aus wie ein fehlender Seed.
    const cookies = await loginCookies(baseUrl);

    // DER STAND NACH SEED UND ANMELDUNG IST DER AUSGANGSPUNKT JEDER SONDE (#1104).
    // Die Anmeldung gehoert in den Snapshot, weil die Sitzung in der Datenbank
    // liegt (`sessions`): nach dem Zuruecksetzen ist das Cookie oben wieder gueltig,
    // und der Login-Limiter sieht keinen zweiten Versuch.
    let snapshotPath = null;
    if (!external) {
      // Ein Abgleich als die angemeldete Person legt die Geburtstagstermine und
      // ihre Erinnerungen an; danach verwirft `dismissAllReminders` sie (#1160).
      const pending = await fetch(`${baseUrl}/api/v1/reminders/pending`, {
        headers: { Cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') },
      });
      if (!pending.ok) throw new Error(`Abgleich der Erinnerungen fehlgeschlagen (${pending.status})`);
      await stopServer(server);
      dismissAllReminders(dbPath);
      mkdirSync(join(tmpDir, 'snapshot'));
      snapshotPath = join(tmpDir, 'snapshot', 'guards.db');
      copyDatabase(dbPath, snapshotPath);
      server = startServer(dbPath, port);
      await waitForHttp(baseUrl);
    }

    const harness = {
      baseUrl,
      browser,
      cookies,
      context: await browser.createBrowserContext(),
      // Hat seit dem letzten Zuruecksetzen eine Seite den Server erreicht? Eine
      // Sonde ohne Browser (etwa der Abgleich zweier Listen) laesst ihn
      // unberuehrt, und dafuer den Server neu zu starten kostet nur Zeit.
      touched: false,

      /**
       * Stellt den Ausgangsstand wieder her: zuerst ein frischer Browser-Kontext,
       * damit keine Seite der vorigen Sonde weiter anfragt (Cookies, localStorage
       * und Cache gehen mit), dann ein Neustart auf dem Snapshot. Der Neustart
       * leert das Limit, weil es im Speicher des Prozesses liegt, und die Kopie
       * nimmt jede Zeile zurueck, die eine Sonde angelegt und nicht wieder
       * geloescht hat.
       */
      async reset() {
        await harness.context.close();
        harness.context = await browser.createBrowserContext();
        if (external || !harness.touched) return;
        await stopServer(server);
        copyDatabase(snapshotPath, dbPath);
        server = startServer(dbPath, port);
        await waitForHttp(baseUrl);
        harness.touched = false;
      },

      /**
       * AUCH NACH EINEM HAENGENDEN BROWSER (22.12.2026): antwortete er nicht mehr,
       * wartete `browser.close()` ohne Ende, der Server lief weiter, und beide
       * hielten den Testprozess offen - 16 Minuten statt eines roten Laufs. Nach
       * der Frist wird der Browser beendet, und der Server geht in jedem Fall.
       */
      async close() {
        const lid = setTimeout(() => {
          console.error('[document-guards-harness] Der Browser schloss nicht binnen 20 s und wurde beendet.');
          harness.browser.process()?.kill('SIGKILL');
        }, 20_000);
        try {
          await browser.close();
        } finally {
          clearTimeout(lid);
          await stopServer(server);
          if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
        }
      },
    };
    return harness;
  } catch (err) {
    await browser?.close().catch(() => {});
    await stopServer(migrator);
    await stopServer(server);
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Schaltet den Service Worker einer Seite ab, bevor eines ihrer Skripte laeuft.
 *
 * Der Service Worker cacht die Shell. Ohne diese Abschaltung misst der Guard
 * den Stand des letzten Laufs statt den der Arbeitskopie (Handoff §6).
 *
 * DER ABBRUCH VON `/sw.js` HAT IHN NIE ERREICHT (gemessen fuer #1104). Den
 * Skriptabruf von `navigator.serviceWorker.register()` sieht die
 * Request-Interception der Seite nicht: der Abbruch griff kein einziges Mal,
 * und nach dem ersten Laden war `navigator.serviceWorker.controller` gesetzt.
 * Solange alle Sonden einen Browser-Kontext teilten, installierte er sich
 * einmal pro Lauf. Mit einem frischen Kontext je Sonde installiert er sich je
 * Sonde, `sw-register.js` laedt beim `controllerchange` die Seite nach 200 ms
 * neu, und in Sonde 10 zerstoerte das den Ausfuehrungskontext mitten in der
 * Messung.
 *
 * ABGELEHNT, NICHT WEGDEFINIERT: ein `navigator.serviceWorker`, das
 * `undefined` liefert, laesst die App beim Aufbau abstuerzen (sie haengt
 * Listener daran) - die Seite blieb dann leer und die Sonden massen ein
 * Dokument ohne Modul. Hier bleibt der Container, nur `register()` lehnt ab,
 * und `sw-register.js` faengt das selbst.
 *
 * `ready` LEHNT EBENFALLS AB, SONST HAENGT ES. Laut Spezifikation erfuellt
 * sich `ready` erst mit einer aktiven Registrierung - lehnt `register()` ab,
 * bliebe es fuer immer offen, und kein `try/catch` hilft gegen ein Promise,
 * das sich nie entscheidet. `pushStatus()` in push.js wartet darauf, das
 * Benachrichtigungs-Blatt blieb dann auf "wird geprueft" mit gesperrten
 * Knoepfen stehen, und die Sonden massen diesen Zwischenstand. Als der Worker
 * noch wirklich installierte, erreichte das Blatt "nicht abonniert"; ein
 * abgelehntes `ready` landet in genau diesem catch. Die uebrigen Leser in
 * push.js laufen nur nach einem Klick oder mit erteilter Berechtigung.
 */
async function disableServiceWorker(page) {
  await page.evaluateOnNewDocument(() => {
    if (typeof ServiceWorkerContainer === 'undefined') return;
    const abgeschaltet = () => Promise.reject(new Error('document-guards: Service Worker abgeschaltet'));
    ServiceWorkerContainer.prototype.register = abgeschaltet;
    Object.defineProperty(ServiceWorkerContainer.prototype, 'ready', { configurable: true, get: abgeschaltet });
  });
}

/**
 * Zaehlt mit, ob ein `history.back()` der App noch unterwegs ist: es wirkt erst nach dem
 * Aufruf, und ausser am `popstate` sieht man ihm von aussen nicht an, dass es kommt.
 * `closingDialogDone()` liest den Zaehler.
 * @param {import('puppeteer').Page} page
 */
async function countOwnStepsBack(page) {
  await page.evaluateOnNewDocument(() => {
    const own = /** @type {{ __yuvomiStepsBack?: number }} */ (window);
    own.__yuvomiStepsBack = 0;
    const back = history.back.bind(history);
    history.back = () => { own.__yuvomiStepsBack = (own.__yuvomiStepsBack ?? 0) + 1; back(); };
    window.addEventListener('popstate', () => { own.__yuvomiStepsBack = 0; }, { capture: true });
  });
}

/**
 * Oeffnet eine angemeldete Seite in der gewuenschten Groessenklasse, Sprache
 * und Farbwelt.
 */
export async function openPage(harness, { device = 'mobile', theme = 'light', locale = 'de', requestInterceptor = /** @type {((request: import("puppeteer").HTTPRequest) => boolean) | null} */ (null) } = {}) {
  harness.touched = true;
  const page = await harness.context.newPage();
  // Install optional request isolation before the first app navigation.
  page.__yuvomiRequestInterceptor = requestInterceptor;
  await page.setViewport(DEVICES[device]);
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
  await disableServiceWorker(page);
  await countOwnStepsBack(page);

  // Die Interception bleibt eingeschaltet, obwohl sie den Service Worker nicht
  // abschaltet: eine Sonde kann darueber einzelne Anfragen anhalten.
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (page.__yuvomiRequestInterceptor?.(req)) return;
    req.continue();
  });

  await page.setCookie(...harness.cookies);
  // Nicht ueber `/login`: die angemeldete App leitet von dort sofort weiter, und
  // die Weiterleitung zerreisst den Ausfuehrungskontext des naechsten
  // `evaluate` („Execution context was destroyed"). Der Einstieg ist deshalb
  // eine Route, die stehen bleibt.
  await page.goto(`${harness.baseUrl}/`, { waitUntil: 'domcontentloaded' });
  await page.evaluate(
    ({ t, l }) => {
      localStorage.setItem('yuvomi-locale', l);
      localStorage.setItem('yuvomi-onboarded', '1');
      localStorage.setItem('yuvomi-install-dismissed', String(Date.now()));
      localStorage.setItem('yuvomi-theme', t);
    },
    { t: theme, l: locale },
  );

  page.__yuvomiBase = harness.baseUrl;
  page.__yuvomiTheme = theme;
  await gotoRoute(page, '/');
  return page;
}

/** Wartet, bis die Route wirklich aufgebaut ist - nicht nur, bis der Pfad passt. */
export async function settle(page) {
  try {
    await page.waitForFunction(
      () => {
        const loading = document.getElementById('app-loading');
        const gone = !loading || loading.hidden || getComputedStyle(loading).display === 'none';
        const main = document.getElementById('main-content');
        return gone && main && main.children.length > 0;
      },
      { timeout: 15000 },
    );
  } catch {
    /* Die Sonden melden ohnehin, wenn nichts zu messen war. */
  }
  // `main.children.length > 0` ist erfuellt, sobald der Modulkopf steht - die
  // LISTEN holt das Modul danach per API nach. Wer nur darauf wartet, misst
  // ein halbes Dokument: in einem Volllauf fehlten so die Einkaufszeilen, die
  // Kalendertage und die Notizkarten, waehrend Kopf und Navigation da waren.
  // Das ist kein Stale-Problem einer Ausnahmeliste, sondern eine Sonde, die
  // einen Verstoss uebersehen kann (Session 11).
  // Das Zeitbudget ist knapp bemessen, und zwar gemessen: mit 8000ms lief die
  // Suite von 15s auf 153s je Locale, weil mindestens ein Modul dauerhaft
  // pollt und die Ruhe nie eintritt - der Timeout wurde zur Regel statt zur
  // Ausnahme. 2000ms kosten den Polling-Fall zwei Sekunden und geben allen
  // anderen ihre Liste.
  try {
    await page.waitForNetworkIdle({ idleTime: 400, timeout: 2000 });
  } catch {
    /* Ein Modul mit dauerndem Polling erreicht nie Ruhe - dann zaehlt wait(). */
  }
  await wait(700);
  // Der Aufruf faellt gelegentlich in eine Weiterleitung, die die App selbst
  // ausloest („Execution context was destroyed"). Das ist kein Messfehler,
  // sondern ein Rennen - der naechste Aufruf misst dieselbe Seite.
  try {
    await page.evaluate(() => document.querySelector('yuvomi-install-prompt')?.remove());
  } catch {
    await wait(500);
  }
}

/** Was gerade schliesst und danach seinen Verlaufseintrag zurueckgibt (utils/overlay-history.ts). */
const CLOSING = '.modal-overlay--closing, .detail-popover--closing';

/**
 * Wartet auf einen Dialog, der GERADE SCHLIESST, samt dem `history.back()`, mit dem er
 * seinen Verlaufseintrag zurueckgibt. Ein harter Wechsel, der dazwischen startet, verliert:
 * das Zurueck bricht ihn ab (`net::ERR_ABORTED`), oder die Seite steht danach wieder auf
 * der alten Route, und die Sonde wartet 30 s auf ein Element der neuen (#3624, 34 von 40
 * Versuchen, wenn das Zurueck 1-15 ms nach dem Start des Wechsels kommt).
 *
 * Ein OFFENER Dialog haelt nicht auf: er gibt nichts zurueck, der Wechsel nimmt ihn mit.
 * @param {import('puppeteer').Page} page
 * @param {{ timeout?: number }} [options]
 */
export async function closingDialogDone(page, { timeout = 5000 } = {}) {
  const left = await page.evaluate(async (closing, ms) => {
    const own = /** @type {{ __yuvomiStepsBack?: number }} */ (window);
    const state = () => (document.querySelector(closing) ? 'a dialog is still closing'
      : own.__yuvomiStepsBack ? 'its history.back() has not arrived' : '');
    const end = performance.now() + ms;
    while (state() && performance.now() < end) await new Promise((resolve) => { setTimeout(resolve, 10); });
    return state();
  }, CLOSING, timeout).catch((err) => {
    // The page is already leaving on its own: its dialog goes with it.
    if (/context was destroyed|Cannot find context|detached/i.test(String(err?.message))) return '';
    throw err;
  });
  if (left) throw new Error(`${left} after ${timeout} ms on ${page.url()}`);
}

/**
 * Navigiert auf eine Route und wartet den Aufbau ab.
 *
 * HART statt per pushState: die App legt keinen Navigations-Einstieg auf
 * `window`, und ein blosses `popstate` baute die Zielseite messbar NICHT auf -
 * der Pfad stimmte, die `.page-toolbar` blieb aus. Ein Guard, der auf der
 * falschen Seite misst, ist schlimmer als keiner; der SPA-Fallback des Servers
 * macht den harten Weg verlaesslich.
 */
export async function gotoRoute(page, path) {
  await closingDialogDone(page);
  await page.goto(`${page.__yuvomiBase}${path}`, { waitUntil: 'domcontentloaded' });
  // Ein harter Ladevorgang setzt das Attribut zurueck, das der Theme-Umschalter
  // sonst aus localStorage schreibt - hier wird es explizit nachgezogen.
  try {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), page.__yuvomiTheme);
  } catch {
    /* Weiterleitung mitten im Aufruf; settle() wartet den Aufbau ohnehin ab. */
  }
  await settle(page);
  await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), page.__yuvomiTheme);
}

/**
 * Oeffnet eine Seite OHNE Sitzung - fuer die Zustaende vor der Anmeldung.
 *
 * Kein Cookie, kein Einstieg ueber `/`: beides wuerde die App genau von den
 * Seiten wegleiten, um die es hier geht. `settle()` entfaellt aus demselben
 * Grund - es wartet auf `#main-content` mit Kindern, und `offline.html` ist
 * kein SPA-Dokument. Stattdessen wird auf den ersten stabilen Aufbau gewartet.
 */
export async function openAnonPage(harness, { device = 'mobile', theme = 'light', locale = 'de' } = {}) {
  harness.touched = true;
  const page = await harness.context.newPage();
  await page.setViewport(DEVICES[device]);
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
  await disableServiceWorker(page);
  // DIE SPRACHE STEHT FEST, BEVOR EIN SKRIPT DER SEITE LAEUFT. Ohne
  // `yuvomi-locale` greifen lang-init.js und i18n.js auf `navigator.languages`
  // zurueck, und die uebernimmt headless Chrome vom Rechner: auf einem deutschen
  // macOS `de-DE`, auf einem englischen System Englisch. Solange alle Sonden einen
  // Kontext teilten, hatte ein frueheres `openPage()` den Schluessel schon
  // gesetzt; mit einem frischen Kontext je Sonde ist er weg, und Sonde 10 mass
  // die Seiten vor der Anmeldung in der Sprache des Rechners statt in `locale` -
  // bei Ueberlauf und Zielgroessen, die an der Textlaenge haengen.
  await page.evaluateOnNewDocument((l) => {
    try { localStorage.setItem('yuvomi-locale', l); } catch { /* undurchsichtiger Ursprung */ }
  }, locale);
  await page.setRequestInterception(true);
  page.on('request', (req) => req.continue());
  page.__yuvomiBase = harness.baseUrl;
  page.__yuvomiTheme = theme;
  return page;
}

/** Navigiert eine anonyme Seite an und wartet, bis sie steht. */
export async function gotoAnonRoute(page, path) {
  await page.goto(`${page.__yuvomiBase}${path}`, { waitUntil: 'domcontentloaded' });
  try {
    await page.waitForFunction(
      () => document.querySelector('h1, [role="heading"]') !== null,
      { timeout: 15000 },
    );
  } catch {
    /* Die Sonde meldet selbst, wenn nichts zu messen war. */
  }
  await wait(400);
}

// Die Farbrechnung (Parser, Komposition, Kontrast) wohnt browserfrei in
// text-contrast.js, damit `npm test` sie pruefen kann; hier nur weitergereicht.
export { parseColor, luminance, contrastRatio, composite, toHex } from './text-contrast.js';

// --------------------------------------------------------
// Totzeit frisch geoeffneter Dialoge (#1284)
// --------------------------------------------------------

/**
 * Wie lange `armPointerDeadTime` (public/components/modal.js) einen frisch
 * geoeffneten Dialog taub stellt - gelesen aus der Quelle, damit ein dort
 * geaenderter Wert hier nicht stillschweigend danebenliegt.
 *
 * Gelesen wird der Text, nicht das Modul: modal.js importiert ueber absolute
 * Browser-Pfade (`/i18n.js`) und laesst sich in Node nicht laden. Trifft das
 * Muster nicht mehr, faellt das hier laut aus - ein Vorgabewert waere still
 * falsch, und still falsch heisst hier: drei Minuten Timeout ohne Hinweis.
 */
const POINTER_DEAD_TIME_MS = (() => {
  const quelle = readFileSync(join(REPO, 'public/components/modal.js'), 'utf8');
  const treffer = /^const POINTER_DEAD_TIME_MS = (\d+);$/m.exec(quelle);
  if (!treffer) {
    throw new Error(
      'POINTER_DEAD_TIME_MS ist in public/components/modal.js nicht mehr zu finden. '
      + 'Ohne die Dauer klicken die Sonden in die Totzeit und laufen ins Timeout.',
    );
  }
  return Number(treffer[1]);
})();

/**
 * Klickt erst, nachdem die Totzeit des frisch geoeffneten Dialogs abgelaufen ist.
 *
 * `armPointerDeadTime` schluckt jede Zeiger-Betaetigung in den ersten
 * Millisekunden nach dem Oeffnen, damit der Dialog nicht in die Hand faehrt, die
 * gerade getippt hat. Ein Finger wartet das ab, Puppeteer nicht:
 * `waitForSelector` kehrt zurueck, sobald der Knopf im DOM steht, und der Klick
 * faellt mitten in die Totzeit. Der Dialog bleibt offen, sein Promise loest nie
 * auf, der Test laeuft ins Timeout - gemessen 189 s statt 8,7 s, und der
 * sterbende Browser riss die restlichen 47 Faelle in unter 1 ms mit.
 *
 * Gewartet wird ab dem Moment, in dem der Knopf steht. Die Totzeit lief da schon
 * an, die volle Dauer deckt den Rest also immer ab - ohne einen Zuschlag zu raten.
 */
export async function clickPastDeadTime(page, selector, options = {}) {
  await page.waitForSelector(selector, options);
  await new Promise((resolve) => { setTimeout(resolve, POINTER_DEAD_TIME_MS); });
  await page.click(selector);
}

/**
 * Den Wand-Modus der Uebersicht so einschalten, wie es auf DIESER Breite geht.
 *
 * Seit R19 (Entscheidung Ulas 2026-10-16) stehen Anpassen und Wand-Modus unter
 * 768px als Eintraege EINES Menues (`.dashboard-tools-btn`); `#dashboard-wall-enter`
 * bleibt im Baum, ist dort aber `display: none` - und `page.click()` wirft auf
 * einem Knoten ohne Box. Ab 768px steht der Knopf wie bisher. Der Helfer geht
 * den Weg, den ein Finger geht, und laesst den Handler dahinter unveraendert
 * (der Menueeintrag klickt den Knopf, dashboard.js).
 */
export async function enterDashboardWall(page) {
  await page.waitForSelector('#dashboard-wall-enter');
  const viaMenu = await page.$eval('#dashboard-wall-enter', (el) => el.getClientRects().length === 0);
  if (!viaMenu) {
    await page.click('#dashboard-wall-enter');
    return;
  }
  await page.click('.dashboard-tools-btn');
  const item = '#dashboard-tools-menu [data-action="dashboard-wall"]';
  await page.waitForSelector(item, { visible: true });
  await page.click(item);
}
