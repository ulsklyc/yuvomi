/**
 * Regel-Guard: kein per-Nutzer-Endpunkt hinter einem adminOnly-Blatt.
 *
 * Der Fehler, den dieses Repo fuenfmal gemacht hat: eine Einstellung schreibt
 * pro Nutzer, ihre Route traegt bewusst keinen Admin-Check - und das einzige
 * Blatt, das sie bedient, steht auf `adminOnly: true`. Fuer Nicht-Admins
 * loest `findSettingsLeaf` dann null auf, die Seite existiert schlicht nicht,
 * und es gibt nicht einmal eine Fehlermeldung. In einem fuenfkoepfigen
 * Haushalt duerfen vier Leute etwas, an das sie nicht herankommen.
 *
 * Die Faelle: calendar-defaults und task-defaults (#695), die
 * Navigationsreihenfolge (Critique 2026-07-27), die Feed-Abos (#770) und die
 * Kalender-Abos (#772). Vier fielen beim Lesen auf, der fuenfte nur, weil die
 * Regel gegen den Server GEMESSEN wurde - genau das tut dieser Guard.
 *
 * Er prueft die Regel, nicht die bekannten Faelle: fuer jedes adminOnly-Blatt
 * werden seine schreibenden API-Aufrufe auf die echten Handler abgebildet, und
 * ein Handler, der ohne `requireAdmin` mit der Nutzer-Id arbeitet, ist ein
 * Verstoss - egal ob wir ihn kennen.
 *
 * WAS DEN GUARD BLIND MACHEN WUERDE, und wogegen er sich wehrt:
 *   - Eine unvollstaendige Mount-Kette. `router.use(x)` OHNE Pfad traegt der
 *     Kalender; sie zu uebersehen kostete in der Bauphase die Haelfte der
 *     Handler, ohne dass irgendetwas rot geworden waere.
 *   - Ein Laengenlimit auf den Handler-Koerper. Die erste Fassung schnitt bei
 *     2500 Zeichen und verlor damit 63 Handler still, darunter
 *     `POST /backup/trigger`. Geschnitten wird deshalb an den Handler-GRENZEN.
 *   - Ein Client-Pfad, der auf keinen Handler passt. Der ist kein Freibrief,
 *     sondern ein Loch in der Messung, und macht den Guard deshalb rot.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutCommentsKeepingLines } from './source-text.js';
import { settingsCatalog } from '../server/settings/registry.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

/** Beide Seiten auf dieselbe Form bringen: `${accountId}` und `:id` sind
 *  dasselbe Loch, und ein Query-String gehoert nicht zum Pfad. */
function normalizePath(path) {
  return path
    .replace(/\?[\s\S]*$/, '')
    .replace(/\$\{[^}]*\}?/g, ':p')
    .replace(/:[A-Za-z_]\w*/g, ':p')
    .replace(/\/$/, '');
}

/** Jeder importierte Name auf seine Datei, inklusive Umbenennung
 *  (`{ router as authRouter }`) und Sammelimport. */
function importMap(source) {
  const map = new Map();
  // .ts seit S7: die Routenordner haben eine index.ts als Einstieg.
  for (const m of source.matchAll(/import\s+([^;]+?)\s+from\s+'(\.[^']+\.[jt]s)'/g)) {
    const [, spec, file] = m;
    const named = spec.match(/\{([^}]*)\}/);
    if (named) {
      for (const part of named[1].split(',')) {
        const alias = part.trim().split(/\s+as\s+/).pop().trim();
        if (alias) map.set(alias, file);
      }
    }
    const def = spec.replace(/\{[^}]*\}/, '').replace(/,/g, '').trim();
    if (def) map.set(def, file);
  }
  return map;
}

/** Mounts aus server/index.js, danach eine Ebene verschachtelter Router. */
function collectMounts() {
  const index = read('server/index.js');
  const imports = importMap(index);
  const top = [];
  // Middleware vor dem Router (etwa `trackAdmittedWrite` vor dem auth-Router,
  // #1441) darf dazwischenstehen: gezaehlt wird der letzte Name.
  for (const m of index.matchAll(/app\.use\('(\/api\/v1\/[^']+)',\s*(?:\w+\s*,\s*)*(\w+)\)/g)) {
    const file = imports.get(m[2]);
    if (file) top.push({ prefix: m[1].replace('/api/v1', ''), file: file.replace(/^\.\//, 'server/') });
  }

  const expanded = [];
  for (const mount of top) {
    let src;
    try { src = read(mount.file); } catch { continue; }
    // Die Routenmodule der Auth-Fassade (server/auth/routes/, #2810 Abschnitt G)
    // legen ihre Routen ueber Builder auf den Router von server/auth.js: sie
    // teilen dessen Praefix. Ohne diesen Zweig liessen sich die bewegten
    // Admin-Routen (2FA-Pflicht, API-Tokens) keinem Handler mehr zuordnen.
    for (const m of src.matchAll(/import\s+\{[^}]+\}\s+from\s+'(\.[^']+\.ts)'/g)) {
      const file = posix.resolve('/' + posix.dirname(mount.file), m[1]).slice(1);
      if (file.startsWith('server/auth/routes/')) expanded.push({ prefix: mount.prefix, file });
    }
    const local = importMap(src);
    // BEIDE Formen: mit Pfad und ohne. Die praefixlose traegt der Kalender.
    const nested = [
      ...[...src.matchAll(/router\.use\('([^']+)',\s*(\w+)\)/g)].map((m) => [m[1], m[2]]),
      ...[...src.matchAll(/router\.use\((\w+Router)\)/g)].map((m) => ['', m[1]]),
    ];
    if (!nested.length) { expanded.push(mount); continue; }
    for (const [sub, name] of nested) {
      const rel = local.get(name);
      if (!rel) continue;
      expanded.push({ prefix: mount.prefix + sub, file: posix.resolve('/' + posix.dirname(mount.file), rel).slice(1) });
    }
    // Ein Sammelrouter kann neben den Untermodulen eigene Routen halten.
    expanded.push(mount);
  }
  // Ein Routenordner seit S7 (tasks/, shopping/, calendar/crud/ ...): seine
  // index.ts ruft registerXRoutes(router) aus den Dateien daneben auf, die
  // Routen liegen also dort, auf demselben Router und unter demselben Praefix.
  for (const mount of [...expanded]) {
    if (posix.basename(mount.file) !== 'index.ts') continue;
    let src;
    try { src = read(mount.file); } catch { continue; }
    for (const m of src.matchAll(/import\s+\{[^}]*\bregister\w+[^}]*\}\s+from\s+'(\.\/[^'/]+\.ts)'/g)) {
      expanded.push({ prefix: mount.prefix, file: posix.resolve('/' + posix.dirname(mount.file), m[1]).slice(1) });
    }
  }
  return expanded;
}

/** Schreibt das Einstellungs-Register (server/settings/registry.ts) irgendein
 *  Feld pro Nutzer? Ein Handler, der ueber `writeSettings(` schreibt, arbeitet
 *  dann pro Nutzer - wie frueher einer mit `cfgUserSet(` im Text (Phase 2, C3). */
const REGISTRY_WRITES_PER_USER = settingsCatalog().some((e) => e.write !== 'none' && e.scope === 'personal');

/** Alle Handler mit vollem Pfad, Admin-Gate und Nutzerbezug. Geschnitten wird
 *  an den Handler-Grenzen, nie auf eine feste Laenge. */
function collectHandlers() {
  const handlers = [];
  const seen = new Set();
  for (const mount of collectMounts()) {
    let src;
    try { src = read(mount.file); } catch { continue; }
    // `targetRouter.`: die Builder der Auth-Routenmodule (siehe collectMounts).
    const starts = [...src.matchAll(/(?:targetR|r)outer\.(get|post|put|patch|delete)\(\s*'([^']*)'/g)];
    starts.forEach((h, i) => {
      const block = src.slice(h.index, i + 1 < starts.length ? starts[i + 1].index : src.length);
      const path = normalizePath((mount.prefix + h[2]) || mount.prefix);
      const key = `${h[1]} ${path} ${mount.file}`;
      if (seen.has(key)) return;
      seen.add(key);
      handlers.push({
        method: h[1].toUpperCase(),
        path,
        // `requireAdmin` steht in der Argumentliste, nicht irgendwo im Koerper.
        gated: /requireAdmin/.test(block.slice(0, 200)),
        perUser: /getUserId\(req\)|cfgUserSet\(/.test(block)
          || (REGISTRY_WRITES_PER_USER && /\bwriteSettings\(/.test(block)),
        file: mount.file,
      });
    });
  }
  return handlers;
}

function collectLeaves() {
  const registry = read('public/settings/registry.js');
  return [...registry.matchAll(
    /\{[^{}]*?id:\s*'([^']+)'[\s\S]*?adminOnly:\s*(true|false),\s*loader:\s*\(\)\s*=>\s*import\('([^']+)'\)/g,
  )].map((m) => ({ id: m[1], adminOnly: m[2] === 'true', file: 'public' + m[3] }));
}

// ── Reichweite: der Guard urteilt nicht ueber eine leere Menge ────────────────

test('die Messung erreicht Server und Registry ueberhaupt', () => {
  const handlers = collectHandlers();
  const leaves = collectLeaves();
  assert.ok(handlers.length >= 300, `nur ${handlers.length} Handler gefunden - die Mount-Kette greift nicht mehr`);
  assert.ok(handlers.filter((h) => h.method !== 'GET').length >= 200,
    'zu wenige schreibende Handler - das Muster greift nicht mehr');
  assert.ok(handlers.some((h) => h.perUser && !h.gated),
    'kein einziger ungegateter per-Nutzer-Handler gefunden - die Signatur trifft nicht mehr');
  assert.ok(leaves.length >= 20, `nur ${leaves.length} Settings-Blaetter gefunden`);
  assert.ok(leaves.filter((l) => l.adminOnly).length >= 10, 'zu wenige adminOnly-Blaetter gefunden');
});

// ── Die Regel ────────────────────────────────────────────────────────────────

test('kein adminOnly-Blatt bedient einen ungegateten per-Nutzer-Endpunkt', () => {
  const handlers = collectHandlers();
  const byPath = new Map();
  for (const h of handlers) byPath.set(`${h.method} ${h.path}`, h);

  const violations = [];
  const unresolved = [];
  let calls = 0;

  for (const leaf of collectLeaves().filter((l) => l.adminOnly)) {
    let src;
    try { src = read(leaf.file); } catch { continue; }
    for (const c of src.matchAll(/api\.(post|put|patch|delete)\(\s*[`']([^`']+)[`']/g)) {
      calls++;
      const key = `${c[1].toUpperCase()} ${normalizePath(c[2])}`;
      const handler = byPath.get(key);
      if (!handler) { unresolved.push(`${leaf.id}: ${key}`); continue; }
      if (!handler.gated && handler.perUser) {
        violations.push(`${leaf.id} ruft ${key} (${handler.file}) - ohne requireAdmin, arbeitet pro Nutzer`);
      }
    }
  }

  assert.ok(calls >= 20, `nur ${calls} schreibende Aufrufe in adminOnly-Blaettern - das Muster greift nicht mehr`);

  // Ein Pfad ohne Handler ist ein Loch in der MESSUNG, kein Freibrief.
  assert.deepEqual(unresolved, [],
    'Diese Aufrufe liessen sich keinem Handler zuordnen - der Guard kann ueber sie nichts sagen:\n  '
    + unresolved.join('\n  '));

  assert.deepEqual(violations, [],
    'Diese Endpunkte schreiben pro Nutzer und tragen kein Admin-Gate, ihr Blatt ist aber adminOnly - '
    + 'Mitglieder duerfen es und kommen nicht heran:\n  ' + violations.join('\n  '));
});

// ── Zweite Sonde: der Sammelendpunkt ─────────────────────────────────────────
//
// Die erste Sonde sieht nur Blaetter mit EIGENEN Endpunkten. Drei der fuenf
// historischen Faelle (calendar-defaults, task-defaults #695, navigation)
// liefen aber ueber `PUT /preferences` - und dort entscheidet der SCHLUESSEL,
// ob etwas persoenlich ist, nicht die Route: derselbe Aufruf traegt
// haushaltweite und per-Nutzer-Werte nebeneinander. Ein Guard auf Routenebene
// muesste ihn entweder ganz durchwinken oder jedes Blatt melden, das ihn
// benutzt; beides waere wertlos.
//
// Gemessen wird deshalb die Reichweite (`scope`) jedes Feldes im Katalog des
// Einstellungs-Registers (server/settings/registry.ts, Phase 2, C3) - das IST
// die Definition von "wirkt pro Nutzer" - gegen die Felder, die ein
// adminOnly-Blatt schickt. Bis C3 las der Guard dafuer `cfgUserSet('<key>')`
// aus dem Text der Route; seitdem schreibt die Route nichts mehr selbst, und
// der Katalog sagt es als Daten. Die Blaetter rufen ueber `savePreferences()`
// aus dem preferences-cache, nicht direkt ueber `api.put`; wer nur nach
// `api.put` sucht, ist fuer sie blind, ohne es zu merken.

/** Die FELDER, die das Register pro Nutzer schreibt (`scope: 'personal'`).
 *
 *  Wetter und der Zyklus-Schalter kennen in der ABLAGE beide Wege: derselbe
 *  Schluessel liegt fuer den Haushalt (`weather_lat`) und je Konto
 *  (`weather_lat:user:<id>`). Solange der Guard Ablageschluessel aus dem
 *  Routentext las, sagte der Name allein dort nichts - ein Guard, der sie
 *  mitzaehlte, meldete das Haushalts-Wetterblatt als Verstoss (der erste Lauf
 *  dieser Sonde), also blieben sie als KATEGORIE aussen vor. Der Katalog
 *  fuehrt FELDER: `weather_lat` ist Haushalt, `weather_user` ist persoenlich,
 *  `health_cycle_enabled` Haushalt, `health_cycle_enabled_user` persoenlich -
 *  eindeutig, und damit zaehlen sie jetzt mit. `ambiguous` misst weiter die
 *  Ablageschluessel, die beide Wege kennen, damit ihr Wachsen sichtbar bleibt. */
function personalPreferenceKeys() {
  const writable = settingsCatalog().filter((e) => e.write !== 'none');
  const ownKey = /:user:<id>$/;
  const perUser = new Set(writable.filter((e) => e.scope === 'personal')
    .flatMap((e) => e.storage.filter((k) => ownKey.test(k)).map((k) => k.replace(ownKey, ''))));
  const household = new Set(writable.filter((e) => e.scope !== 'personal')
    .flatMap((e) => e.storage.filter((k) => !k.includes(':user:'))));
  const ambiguous = [...perUser].filter((k) => household.has(k));
  return { keys: new Set(writable.filter((e) => e.scope === 'personal').map((e) => e.field)), ambiguous };
}

test('kein adminOnly-Blatt schreibt eine per-Nutzer-Preference', () => {
  const { keys: personal, ambiguous } = personalPreferenceKeys();
  assert.ok(personal.size >= 4,
    `nur ${personal.size} persoenliche Felder im Katalog gefunden - der Katalog traegt keine Reichweite mehr`);
  // Waechst diese Menge, verliert der Guard still an Reichweite: jeder
  // kontextabhaengige Schluessel ist einer, ueber den er nichts sagen kann.
  assert.ok(ambiguous.length <= 6,
    `${ambiguous.length} Schluessel kennen beide Wege (${ambiguous.join(', ')}) - `
    + 'der Guard verliert damit Reichweite; entweder trennen oder die Grenze hier bewusst anheben');

  const violations = [];
  let scanned = 0;

  for (const leaf of collectLeaves().filter((l) => l.adminOnly)) {
    let src;
    try { src = read(leaf.file); } catch { continue; }
    // Ein Blatt, das den Cache-Helfer oder den rohen PUT benutzt, schreibt
    // Preferences. WELCHE, steht nicht immer im Aufruf: `modules-navigation`
    // baut sein `payload` als Variable und uebergibt es erst danach - wer nur
    // das Objektliteral im Aufruf liest, ist fuer genau diesen Fall blind, und
    // das war einer der fuenf. Gesucht wird deshalb die ZUWEISUNG des
    // Schluessels irgendwo in der Datei.
    if (!/savePreferences|api\.put\(\s*'\/preferences'/.test(src)) continue;
    scanned++;
    for (const key of src.matchAll(/(?:^|[{,\s])([a-z_]{3,})\s*:/gm)) {
      if (personal.has(key[1])) {
        violations.push(`${leaf.id} schreibt '${key[1]}' - das Register legt den Wert pro Nutzer ab (scope: personal)`);
      }
    }
  }

  assert.ok(scanned >= 3,
    `nur ${scanned} adminOnly-Blaetter schreiben ueberhaupt Preferences - das Muster greift nicht mehr`);
  assert.deepEqual(violations, [],
    'Diese Einstellungen wirken pro Nutzer, ihr Blatt ist aber adminOnly - jeder darf sie setzen, '
    + 'nur erreicht sie niemand ausser dem Admin:\n  ' + violations.join('\n  '));
});

// ── Dritte Sonde: eine Schreibweise fuer das Admin-Praedikat ─────────────────
//
// Ob eine Anfrage als Admin gilt, fragt der Server ueber `isAdminRequest()` aus
// server/middleware/require-admin.js. Dieser Test haelt nur die SCHREIBWEISE:
// ein neues `req.authRole === 'admin'` oder ein Session-Fallback neben dem
// Helfer wird rot. Die Regel selbst (Mitglied bekommt 403, Admin kommt durch)
// halten die Verhaltenstests der Routen, etwa test-email.js,
// test-rewards-routes.js, test-screensaver.js und test-notifications.js.
//
// Gelesen wird der ganze Quelltext ohne Kommentare, nicht Zeile fuer Zeile:
// zeilenweise sah der Guard `req.authRole` und `=== 'admin'` auf zwei Zeilen
// nicht. Zwischen den Tokens darf deshalb Leerraum samt Umbruch stehen, und
// `req?.authRole`, `req['authRole']` und `'admin' === req.authRole` meinen
// dasselbe. Die Zeile fuer die Meldung wird aus dem Offset zurueckgerechnet.
//
// Die Karte fuehrt je Datei die erlaubten VORKOMMEN, nicht ihre Anzahl: eine
// Zahl bleibt gleich, wenn eine gelistete Stelle geht und eine neue kommt, und
// der Tausch waere gruen. Ein Vorkommen ist `<Ausdruck> @ <Anweisung>` - der
// Treffer und die Anweisung um ihn herum, begrenzt durch `;`, `{` oder `}`,
// beide ohne Leerraum ausser zwischen zwei Wortzeichen. Die Anweisung statt der
// Zeile, weil sie Einruecken, Umbrechen und Kommentare aushaelt; der Ausdruck
// dazu, weil eine Anweisung mehrere Treffer tragen kann. Zwei Stellen, die das
// Praedikat in verschiedene Bedingungen setzen, sind so verschiedene Schluessel.
// Zeilennummern stehen bewusst nicht darin, sie wandern bei jedem Edit.
// Verglichen wird auf Gleichheit der Multimengen: faellt eine Stelle weg, muss
// ihr Eintrag mitfallen, sonst waechst hier still ein Freibrief.
//
// GRENZE: wer eine gelistete Anweisung woertlich an eine andere Stelle
// derselben Datei verschiebt, bleibt gruen. Umgekehrt meldet jede Aenderung an
// einer gelisteten Anweisung sie als neu und den alten Eintrag als verschwunden.
// Der Guard liest Text, keinen Syntaxbaum (Entscheidung vom 15.09.2026, kein
// Parser als Abhaengigkeit): ein geklammerter Operand wie
// `(req.authRole) === 'admin'` bleibt gruen, ebenso Code hinter einem
// Regex-Literal an einer Divisionsstelle (Grenze des Scanners, siehe
// `withoutCommentsKeepingLines`). Umgekehrt wird die Schreibweise in einem
// String oder im Text eines Template-Literals rot, obwohl dort nichts prueft.
// Durchrutschen kann also nur absichtlich verschleierter Code; dagegen stehen
// die Verhaltenstests oben, nicht dieser Guard.

/** `.name`, `?.name`, `['name']` und `?.['name']`, mit Leerraum dazwischen. */
const zugriff = (name) => String.raw`\s*(?:\??\.\s*${name}\b|(?:\?\.)?\s*\[\s*['"\x60]${name}['"\x60]\s*\])`;
const EQ = String.raw`\s*[!=]==?\s*`;
const ADMIN = String.raw`['"\x60]admin['"\x60]`;
const AUTH_ROLE = String.raw`(?:\[\s*['"\x60]authRole['"\x60]\s*\]|\bauthRole\b)`;
const OBJEKT = String.raw`(?:[\w$]+\s*(?:\?\.)?\s*\.?\s*)?`;
const SESSION_ROLE = String.raw`\bsession${zugriff('role')}`;

const ADMIN_PREDICATE = new RegExp([
  AUTH_ROLE + EQ + ADMIN,
  ADMIN + EQ + OBJEKT + AUTH_ROLE,
  SESSION_ROLE + EQ + ADMIN,
  ADMIN + EQ + OBJEKT + SESSION_ROLE,
  String.raw`\bsession${zugriff('isAdmin')}`,
].join('|'), 'g');

/** Leerraum weg, ausser zwischen zwei Wortzeichen (`return req` bleibt lesbar). */
const kompakt = (s) => s.replace(/\s+/g, ' ').trim().replace(/ (?![\w$])|(?<![\w$]) /g, '');

/** Jedes Admin-Praedikat einer Quelle mit Zeile, Ausdruck und Kartenschluessel. */
function adminPredicates(source) {
  const src = withoutCommentsKeepingLines(source);
  return [...src.matchAll(ADMIN_PREDICATE)].map((m) => {
    let von = m.index;
    while (von > 0 && !';{}'.includes(src[von - 1])) von--;
    let bis = m.index + m[0].length;
    while (bis < src.length && !';{}'.includes(src[bis])) bis++;
    const expr = kompakt(m[0]);
    return {
      line: src.slice(0, m.index).split('\n').length,
      expr,
      key: `${expr} @ ${kompakt(src.slice(von, bis))}`,
    };
  });
}

/** Datei -> erlaubte Vorkommen als `<Ausdruck> @ <Anweisung>`, mit Grund. */
// Seit Phase 2 C1 vergleicht keine Stelle mehr `authRole` mit 'admin': die Regel
// steht in managesHousehold() (server/authorize/manage.ts) und vergleicht eine
// Rolle, kein Request-Feld; isAdminRequest() fragt authorize(). Die Karte ist
// leer und bleibt als Ort fuer eine begruendete Ausnahme stehen.
const ADMIN_PREDICATE_EXCEPTIONS = new Map([]);

// `.ts` as well: phase 2 moves server code into TypeScript (server/authorize/),
// and a walk over `.js` alone would not see a predicate that moved there.
function serverJsFiles(dir = join(ROOT, 'server')) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...serverJsFiles(full));
    else if (/\.[jt]s$/.test(entry.name)) files.push(full);
  }
  return files;
}

test('das Admin-Praedikat steht nur in isAdminRequest() und den gezaehlten Ausnahmen', () => {
  const files = serverJsFiles();
  assert.ok(files.length >= 200, `nur ${files.length} Dateien unter server/ gefunden - der Walk greift nicht mehr`);

  // Die Schreibweisen, fuer die der zeilenweise Guard blind war.
  const gefunden = (src) => adminPredicates(src).map((p) => p.line);
  assert.deepEqual(gefunden("a();\nconst x = req.authRole\n  === 'admin';"), [2], 'umbrochener Vergleich');
  assert.deepEqual(gefunden("const x = 'admin' ===\n  req\n  ?.authRole;"), [1], 'umgekehrt und umbrochen');
  assert.deepEqual(gefunden("const x = req['authRole'] !== 'admin';"), [1], 'Klammerzugriff');
  assert.deepEqual(gefunden("const x = req.session\n  ?.role == 'admin';"), [1], 'Session-Rolle umbrochen');
  assert.deepEqual(gefunden("req.authRole = 'admin'; // req.authRole === 'admin'"), [], 'Zuweisung und Kommentar');

  const found = new Map();
  for (const file of files) {
    const rel = relative(ROOT, file).split('\\').join('/');
    const predicates = adminPredicates(readFileSync(file, 'utf8'));
    if (predicates.length) found.set(rel, predicates);
  }

  const problems = [];
  for (const rel of new Set([...found.keys(), ...ADMIN_PREDICATE_EXCEPTIONS.keys()])) {
    const offen = [...(ADMIN_PREDICATE_EXCEPTIONS.get(rel) ?? [])];
    for (const p of found.get(rel) ?? []) {
      const k = offen.indexOf(p.key);
      if (k !== -1) { offen.splice(k, 1); continue; }
      problems.push(`neues Vorkommen ${rel}:${p.line} ${p.expr} - isAdminRequest() benutzen\n    Kartenschluessel: ${JSON.stringify(p.key)}`);
    }
    for (const key of offen) {
      problems.push(`gelistetes Vorkommen nicht mehr gefunden - Karte streichen\n    ${rel}: ${JSON.stringify(key)}`);
    }
  }

  assert.deepEqual(problems, [],
    'Das Admin-Praedikat gehoert in isAdminRequest(req) aus server/middleware/require-admin.js; '
    + 'die Ausnahmekarte listet jedes Vorkommen und muss beim Einsammeln mitfallen:\n  ' + problems.join('\n  '));
});
