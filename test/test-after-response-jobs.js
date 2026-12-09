/**
 * Test-Suite: Arbeit, die nach der Antwort weiterlaeuft, laeuft als Job (#1532, #1551).
 *
 * Der Restore wartet auf zugelassene schreibende Anfragen bis zu ihrem
 * `res.end()` und auf Jobs in `runExternalJob()` (server/utils/restore-state.js).
 * Ein Promise, das eine Route nach der Antwort weiterlaufen laesst (Push nach
 * einer Erwaehnung, Reset-Mail, Kalender-Sofortversuch), sieht er nicht: es
 * kann nach einem `await` in die gesperrte, geschlossene oder schon
 * eingespielte Datenbank schreiben. Dasselbe gilt fuer einen Timer, der eine
 * async-Funktion anstoesst, und fuer eine GET-Route, die nach einem `await`
 * schreibt (GET zaehlt nicht als schreibende Anfrage).
 *
 * Den Baum ueber server/ halten seit Phase 2 (F16) die Lint-Regeln
 * FLOATING-JOB, GET-LATE-WRITE und GET-AWAIT
 * (scripts/oxlint-rules/after-response.mjs, `npm run lint`); die bewussten
 * Ausnahmen stehen je Datei mit Zahl und Grund in lint-baseline-reasons.json,
 * die Regeln an einem Baum im Fixture test/fixtures/lint/after-response/
 * (test:lint-baseline). Diese Suite prueft die beiden Scanner selbst an
 * Quelltext-Strings: welche Formen sie sehen und welche nicht. Das Verhalten
 * der gewickelten Stellen pruefen die Tests in test:restore-server.
 *
 * GRENZE: ein Promise, das als Argument an eine Funktion geht, die es
 * verwirft (`foo(x().catch(...))`), gilt als verbraucht.
 *
 * Lauf: npm run test:after-response-jobs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withoutCommentsKeepingLines } from './source-text.js';
import { floatingPromises, lateWrites, scanFiles } from '../scripts/oxlint-rules/after-response.mjs';

// ---------------------------------------------------------------------------
// Der Scanner erkennt die Formen aus dem Audit (Selbstprobe)
// ---------------------------------------------------------------------------

function probe(src, extra = '') {
  const sources = new Map([
    ['probe.js', withoutCommentsKeepingLines(src, { blankLiterals: true })],
    ['defs.js', withoutCommentsKeepingLines(`
      import { runExternalJob } from './restore-state.js';
      export async function sendPush() {}
      export async function tick() {}
      export function wrapped() { return runExternalJob(() => sendPush()); }
      export function wrappedDb() { return runDbJob((db) => sendPush(db)); }
      export function wrappedSerialDb() { return runSerializedDb('k', 'sync', (db) => sendPush(db)); }
      ${extra}
    `, { blankLiterals: true })],
  ]);
  return floatingPromises(sources).filter((f) => f.file === 'probe.js');
}

test('Selbstprobe: der Scanner erkennt schwimmende Promises in allen Formen des Audits', () => {
  const faelle = [
    ['Kette als Anweisung nach res.json', 'res.json({}); sendPush(1).catch(() => {});', 1],
    ['Kette ueber mehrere Zeilen', 'if (x) {\n  sendPush()\n    .catch(() => {});\n}', 1],
    ['Methode an einem Objekt', 'res.json({}); service.sendPush(id, {\n a: 1 }).catch(log);', 1],
    ['Pfeilrumpf an setImmediate/defer', 'defer(() => sendPush(1).catch(log));', 1],
    ['async-Aufruf ohne await', 'setTimeout(() => {\n  tick();\n}, 10);', 1],
    ['async-Funktion als Timer-Callback', 'setInterval(tick, 1000);', 1],
    ['async-Pfeil als Timer-Callback', 'setInterval(async () => { await x(); }, 1000);', 1],
    ['then als Anweisung', 'res.end(); p.then(() => write());', 1],
    ['else-Zweig', 'if (a) b(); else sendPush().catch(log);', 1],
    ['Express-Antwort daneben zaehlt nicht mit', 'res.status(201).send(x); sendPush(1);', 1],
  ];
  for (const [name, src, n] of faelle) {
    const hits = probe(src).filter((f) => !f.ok);
    assert.equal(hits.length, n, `${name}: ${JSON.stringify(hits)}`);
  }
});

test('Selbstprobe: verbraucht, gewickelt, tot oder im Text zaehlt nicht', () => {
  const faelle = [
    ['await', 'await sendPush();'],
    ['return', 'return sendPush().catch(log);'],
    ['Zuweisung', 'const p = sendPush().catch(log);'],
    ['Argument', 'await Promise.all([sendPush().catch(() => [])]);'],
    ['runExternalJob als Kopf', 'res.json({}); runExternalJob(() => sendPush(1)).catch(log);'],
    ['runExternalJob im Pfeilrumpf', 'defer(() => runExternalJob(() => sendPush()).catch(log));'],
    ['nachgewiesene Huelle', 'res.json({}); wrapped().catch(log);'],
    ['Timer mit gewickeltem Tick', 'setInterval(() => runExternalJob(tick).catch(log), 1000);'],
    ['runDbJob als Kopf', 'res.json({}); runDbJob((db) => sendPush(db)).catch(log);'],
    ['nachgewiesene Huelle ueber runDbJob', 'res.json({}); wrappedDb().catch(log);'],
    ['Timer mit Tick in runDbJob', 'setInterval(() => runDbJob(tick).catch(log), 1000);'],
    ['nachgewiesene Huelle ueber runSerializedDb', 'res.json({}); wrappedSerialDb().catch(log);'],
    ['Pfeilhuelle ueber runSerializedDb', 'const viaPfeil = () => runSerializedDb(\'k\', \'sync\', tick); viaPfeil().catch(log);'],
    ['Definition', 'async function sendPush() {}\nclass A { async tick() { return 1; } }'],
    ['Kommentar', '// sendPush().catch(log);\n/* tick(); */'],
    ['String', "log.info('sendPush().catch(log)');"],
  ];
  for (const [name, src] of faelle) {
    const hits = probe(src).filter((f) => !f.ok);
    assert.deepEqual(hits, [], name);
  }
});

test('Selbstprobe: ein toter Wrapper macht den ungewickelten Aufruf daneben nicht gruen', () => {
  const src = 'res.json({});\nif (false) runExternalJob(() => sendPush());\nsendPush(1).catch(log);';
  const hits = probe(src).filter((f) => !f.ok);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].callee, 'sendPush');
});

test('Selbstprobe: eine gleichnamige Definition ohne Huelle hebt die Huelle auf', () => {
  const hits = probe('res.json({}); wrapped().catch(log);', 'export async function wrapped() { await x(); }')
    .filter((f) => !f.ok);
  assert.equal(hits.length, 1, 'zwei Definitionen von `wrapped`, eine davon ohne Job - der Aufruf ist nicht belegt');
});

// ===========================================================================
// #1551: GET-Anfragen, die nach einem await schreiben
// ===========================================================================
//
// Selbstproben des Aufrufgraphen (lateWrites): SPAET schreibt eine Funktion,
// wenn nach dem ersten `await` (hinter dessen Operand) ein Schreiber folgt, ein
// Rueckruf an `.on`/`.once`/`.then`/`.catch`/`.finally` oder an einen Timer
// schreibt (der `tokens`-Listener) oder sie eine spaet schreibende Funktion ruft.
// Was in `runExternalJob(...)`/`runSerialized(...)`/`runDbJob(...)` steht, zaehlt nicht.

const PROBE_DIENST = `
  import * as db from '../db.js';
  function cfgSet(k, v) { db.get().prepare('INSERT INTO t VALUES (?, ?)').run(k, v); }
  function loadClient() {
    const client = createClient();
    client.on('tokens', (tokens) => { cfgSet('token', tokens.access_token); });
    return client;
  }
  export async function listRemote() { return (await loadClient().list()).items; }
  export async function refreshList() { const items = await fetchItems(); cfgSet('items', items); return items; }
  export async function readOnly() { const items = await fetchItems(); return items.map((i) => i.id); }
  export async function writeFirst() { cfgSet('seen', 1); return fetchItems(); }
  export async function awaitWriter() { await cfgSet('x', 1); return 1; }
  export function asJob() { return runExternalJob(() => refreshList()); }
  export function asDbJob() { return runDbJob((conn) => refreshList(conn)); }
`;

function probeRoutes(route, dienst = PROBE_DIENST) {
  const files = scanFiles({
    'server/services/dienst.js': dienst,
    'server/routes/probe.js': `
      import * as dienst from '../services/dienst.js';
      import { refreshList as neu } from '../services/dienst.js';
      import { refuseWhileRestoring } from '../middleware/restore-gate.js';
      ${route}
    `,
  });
  return lateWrites(files).routes.filter((r) => r.file === 'server/routes/probe.js');
}

test('#1551 Selbstprobe: GET-Routen, die nach einem await schreiben, werden gesehen', () => {
  const faelle = [
    ['tokens-Listener ueber einen Namensraum-Import', "router.get('/a', async (req, res) => { res.json(await dienst.listRemote()); });"],
    ['Schreiben nach dem Abruf ueber einen umbenannten Import', "router.get('/b', async (req, res) => { res.json(await neu()); });"],
    ['Handler als Name', "async function handler(req, res) { res.json(await dienst.refreshList()); }\nrouter.get('/c', handler);"],
    ['ohne await, mit then', "router.get('/d', (req, res) => { dienst.refreshList().then((x) => res.json(x)); });"],
    ['ueber mehrere Zeilen', "router.get(\n  '/e',\n  requireAdmin,\n  async (req, res) => {\n    const x = await dienst.refreshList();\n    res.json(x);\n  },\n);"],
  ];
  for (const [name, src] of faelle) {
    const [route] = probeRoutes(src);
    assert.ok(route?.why, `${name}: ${JSON.stringify(route)}`);
    assert.equal(route.guarded, false, name);
  }
});

test('#1551 Selbstprobe: Lesen, Schreiben vor dem Warten, Jobs und Riegel zaehlen nicht als offen', () => {
  const ohneBefund = [
    ['nur lesen nach dem Warten', "router.get('/a', async (req, res) => { res.json(await dienst.readOnly()); });"],
    ['schreibt vor dem ersten await', "router.get('/b', async (req, res) => { res.json(await dienst.writeFirst()); });"],
    ['await auf einen synchronen Schreiber', "router.get('/c', async (req, res) => { res.json(await dienst.awaitWriter()); });"],
    ['als Job', "router.get('/d', async (req, res) => { res.json(await dienst.asJob()); });"],
    ['als Job mit Verbindung', "router.get('/d2', async (req, res) => { res.json(await dienst.asDbJob()); });"],
    ['im Kommentar', "router.get('/e', async (req, res) => {\n  // await dienst.refreshList();\n  res.json(await dienst.readOnly());\n});"],
    ['im String', "router.get('/f', async (req, res) => { log.info('await dienst.refreshList()'); res.json(await dienst.readOnly()); });"],
  ];
  for (const [name, src] of ohneBefund) {
    const [route] = probeRoutes(src);
    assert.ok(route, `${name}: Route nicht gefunden`);
    assert.equal(route.why, null, `${name}: ${route.why}`);
  }
  const [mitRiegel] = probeRoutes("router.get('/g', requireAdmin, refuseWhileRestoring, async (req, res) => { res.json(await dienst.listRemote()); });");
  assert.ok(mitRiegel.why, 'Vorbedingung: die Route schreibt spaet');
  assert.equal(mitRiegel.guarded, true, 'refuseWhileRestoring wird erkannt');
  const [totgelegt] = probeRoutes("router.get('/h', /* refuseWhileRestoring, */ async (req, res) => { res.json(await dienst.listRemote()); });");
  assert.equal(totgelegt.guarded, false, 'ein auskommentierter Riegel zaehlt nicht');
});

test('#1551 Selbstprobe: ein Listener, der nicht schreibt, macht nichts spaet', () => {
  const dienst = PROBE_DIENST.replace("client.on('tokens', (tokens) => { cfgSet('token', tokens.access_token); });",
    "client.on('tokens', (tokens) => { log.info(tokens.expiry_date); });");
  const [route] = probeRoutes("router.get('/a', async (req, res) => { res.json(await dienst.listRemote()); });", dienst);
  assert.equal(route.why, null);
});
