/**
 * Modul: OpenAPI - der Vertrag, gegen den ein nativer Client gebaut wird (Refs #255)
 * Zweck: Die Spec waechst um rund 14 Operationen pro Woche, ein einmaliges
 * Aufraeumen hielte also nicht. Dieser Guard nennt die Operationen, aus denen ein
 * Client seine Modelle erzeugt, und verlangt von jeder drei Dinge: eine
 * `operationId`, eine 2xx-Antwort mit Schema und, wenn sie einen Body nimmt, ein
 * Schema fuer ihn.
 *
 * WARUM NICHT test:openapi-coverage. Der prueft, DASS eine Route dokumentiert ist,
 * nicht ob ein Generator daraus etwas bauen kann. `{ type: 'object' }` ist fuer
 * ihn eine Dokumentation, fuer einen Client ein leeres Modell.
 *
 * "OPAK" HEISST: ein Objekt ohne `properties` und ohne Schema in
 * `additionalProperties`, oder ein Array ohne `items`. Die Pruefung geht durch
 * `$ref`, `allOf`, `oneOf` und `anyOf` bis in jedes Feld und jede 2xx-Antwort.
 * Dazu zaehlen ein kaputter `$ref`, ein unbekannter `type`, `nullable` (in OpenAPI
 * 3.1 entfallen) und `required` auf ein Feld, das es nicht gibt. Felder, die der
 * Client bewusst nicht liest, stehen in CLIENT_OPAQUE_FIELDS mit Begruendung.
 *
 * NULL GEHOERT IN DEN `type`, NICHT IN EINEN ZWEIG. Der Swift OpenAPI Generator
 * 1.14.3 kennt `{ type: 'null' }` nicht als Zweig von `oneOf` oder `anyOf` und
 * laesst dann die GANZE Eigenschaft weg. Es gibt nur eine Warnung, der Code
 * kompiliert, und die Antwort dekodiert, weil das Feld nie gelesen wird: so fehlte
 * das Ende jedes Termins. Dasselbe gilt fuer `{ type: 'null' }` an jeder anderen
 * Stelle und fuer `not`. Eine `$ref` traegt null ueber ihr Ziel, die Generator-Doku
 * nennt das so. Eine Typ-Liste darf neben `null` nur einen Typ nennen: aus
 * `['integer', 'array']` wird `Int`, die Liste geht verloren. Gesehen wird alles,
 * was der Generator liest: Parameter, Bodies und Antworten jedes Status.
 *
 * DER VERTRAG WAECHST NUR (DECISIONS 18). `openapi-client-contract.json` haelt fest,
 * was eine installierte App liest: die Operationen, die Pflichtfelder und die
 * Enum-Werte jeder 2xx-Antwort, durch `$ref`, `allOf`, `oneOf` und `anyOf` hindurch.
 * `client_api` schuetzt nur eine neue App vor einem alten Server. Verschwindet etwas,
 * haengt eine alte App daran: entfernt wird erst, wenn das aktuelle App-Release es
 * nicht mehr nutzt, und der PR nennt die App-Version. Kommt etwas dazu, zeigt die App
 * einen neuen Enum-Wert als unbekannten Wert; die Liste wird im selben PR nachgezogen
 * (`node test/openapi-client-contract-snapshot.js --write`).
 *
 * EIN NEUES ANTWORTFELD IST OPTIONAL. `client_api` bleibt bei einer Erweiterung
 * gleich, also spricht eine neue App auch mit einem Server, der das Feld noch nicht
 * kennt. Ein neues Pflichtfeld laesst ihren Decoder dort scheitern (yuvomi-ios#59:
 * `familyStatuses` kam mit v2.98.0 als Pflicht, die Fixture von v2.84.0 dekodierte
 * nicht mehr). Rot ist deshalb ein neues Pflichtfeld an der Wurzel einer Antwort oder
 * unter einem Feld, das die Liste schon kennt, und ein optionales Feld, das Pflicht
 * wird. Erlaubt bleibt ein Pflichtfeld INNERHALB eines neuen optionalen Feldes: ein
 * alter Server sendet das ganze Feld nicht. Damit die Einordnung stimmt, haelt die
 * Liste auch die optionalen Felder, und ein neues optionales Feld zieht sie nach.
 *
 * GEGENPROBE: `operationId` an einer Operation entfernen oder ein Schema durch
 * `{ type: 'object' }` ersetzen macht den ersten Test rot und nennt die Operation.
 * Einen Wert aus einem Antwort-Enum (etwa `TaskStatus`) streichen macht "nichts
 * verschwindet" rot, einen hinzufuegen macht "nichts kommt still dazu" rot; ebenso
 * ein Pflichtfeld streichen oder hinzufuegen. Beide Vergleiche laufen zusaetzlich
 * gegen eine veraenderte Kopie der Liste, damit sie nicht still blind werden.
 *
 * Ausfuehren: npm run test:openapi-client-contract
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOpenApiSpec } from '../server/openapi.js';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compareVersions } from '../public/utils/version.js';
import { CLIENT_OPERATIONS } from './openapi-client-operations.js';
import { buildClientContract, SNAPSHOT_FILE } from './openapi-client-contract-snapshot.js';

// Der Client liest diese Felder bewusst nicht, ein Schema waere reine Pflege.
// Schluessel: `<METHOD> <Pfad>#<Feldpfad>`.
const CLIENT_OPAQUE_FIELDS = new Map([]);

// Bodies, die dieser Guard auslaesst: der Client schreibt sie von Hand
// (`typeOverrides`), der Generator liest sie nie. Er schreibt mehr von Hand, hier
// stehen nur die, an denen der Guard sonst anschluege.
const CLIENT_HAND_WRITTEN_BODIES = new Set([
  'TaskCreateInput',
  'TaskUpdateInput',
  'CalendarEventCreateInput',
  'CalendarEventUpdateInput',
]);

const spec = buildOpenApiSpec({ protocol: 'http', get: () => 'localhost' }, '0.0.0');

function resolve(schema) {
  let current = schema;
  const seen = new Set();
  while (current?.$ref && !seen.has(current.$ref)) {
    seen.add(current.$ref);
    current = current.$ref.replace(/^#\//, '').split('/').reduce((node, key) => node?.[key], spec);
  }
  return current;
}

const SCHEMA_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'object', 'array', 'null']);

/** Sammelt die Pfade der Stellen, an denen ein Generator nur "irgendetwas" sieht. */
function opaquePaths(schema, path, out, seen = new Set()) {
  if (schema?.$ref) {
    if (seen.has(schema.$ref)) return out;
    seen.add(schema.$ref);
  }
  const node = resolve(schema);
  if (!node) {
    out.push(`${path} (Ziel fehlt)`);
    return out;
  }
  // `nullable` gibt es in OpenAPI 3.1 nicht mehr, ein Generator liest es nicht.
  if ('nullable' in node) out.push(`${path} (nullable statt null im type)`);
  const unknown = [node.type].flat().filter((type) => type !== undefined && !SCHEMA_TYPES.has(type));
  if (unknown.length) out.push(`${path} (unbekannter type ${unknown.join(', ')})`);

  const missing = (node.required ?? []).filter((name) => !(name in (node.properties ?? {})));
  if (node.properties && missing.length) out.push(`${path} (required ohne Feld: ${missing.join(', ')})`);

  for (const key of ['allOf', 'oneOf', 'anyOf']) {
    if (!node[key]) continue;
    if (node[key].length === 0) out.push(`${path}.${key} (leer)`);
    node[key].forEach((part, i) => opaquePaths(part, `${path}.${key}[${i}]`, out, new Set(seen)));
    // Felder neben `allOf` gehoeren zum selben Objekt und zaehlen mit.
    if (key === 'allOf' && node.properties) {
      for (const [name, property] of Object.entries(node.properties)) {
        opaquePaths(property, `${path}.${name}`, out, new Set(seen));
      }
    }
    return out;
  }
  const types = [node.type].flat();
  if (types.includes('array')) {
    if (!node.items) out.push(`${path}[]`);
    else opaquePaths(node.items, `${path}[]`, out, new Set(seen));
    return out;
  }
  if (types.includes('object') || node.properties) {
    const extra = node.additionalProperties;
    const named = Object.keys(node.properties ?? {}).length > 0;
    if (!named && !(extra && typeof extra === 'object')) {
      out.push(path);
      return out;
    }
    for (const [name, property] of Object.entries(node.properties ?? {})) {
      opaquePaths(property, `${path}.${name}`, out, new Set(seen));
    }
    if (extra && typeof extra === 'object') opaquePaths(extra, `${path}.*`, out, new Set(seen));
    return out;
  }
  if (!node.type && !node.enum && !('const' in node)) out.push(path);
  return out;
}

/** Sammelt die Stellen, die ein Generator verliert, siehe Kopf der Datei. */
function lostByGenerator(schema, path, out, seen = new Set()) {
  if (schema?.$ref) {
    if (seen.has(schema.$ref)) return out;
    seen.add(schema.$ref);
  }
  const node = resolve(schema);
  if (!node || typeof node !== 'object') return out;
  const types = [node.type].flat().filter((type) => type !== undefined && type !== 'null');
  if (node.type !== undefined && types.length === 0) out.push(`${path} (null als eigener Typ)`);
  if (types.length > 1) out.push(`${path} (mehrere Typen: ${types.join(', ')})`);
  if ('not' in node) out.push(`${path} (not)`);
  for (const key of ['allOf', 'oneOf', 'anyOf']) {
    (node[key] ?? []).forEach((part, i) => lostByGenerator(part, `${path}.${key}[${i}]`, out, new Set(seen)));
  }
  for (const [name, property] of Object.entries(node.properties ?? {})) {
    lostByGenerator(property, `${path}.${name}`, out, new Set(seen));
  }
  if (node.items) lostByGenerator(node.items, `${path}[]`, out, new Set(seen));
  if (node.additionalProperties && typeof node.additionalProperties === 'object') {
    lostByGenerator(node.additionalProperties, `${path}.*`, out, new Set(seen));
  }
  return out;
}

function jsonSchema(holder) {
  return resolve(holder)?.content?.['application/json']?.schema ?? null;
}

function problemsOf(method, path) {
  const label = `${method.toUpperCase()} ${path}`;
  const operation = spec.paths[path]?.[method];
  if (!operation) return [`${label}: fehlt in der Spec`];
  const problems = [];
  if (!operation.operationId) problems.push(`${label}: keine operationId`);
  else if (!/^[a-z][A-Za-z0-9]+$/.test(operation.operationId)) problems.push(`${label}: operationId nicht camelCase`);

  const declared = new Set((operation.parameters ?? []).map((param) => resolve(param)).filter((param) => param?.in === 'path')
    .map((param) => param.name));
  for (const [, name] of path.matchAll(/\{(\w+)\}/g)) {
    if (!declared.has(name)) problems.push(`${label}: Pfadparameter ${name} nicht deklariert`);
  }

  const successes = Object.entries(operation.responses ?? {}).filter(([code]) => /^2/.test(code));
  if (!successes.length) problems.push(`${label}: keine 2xx-Antwort`);
  for (const [status, success] of successes) {
    const schema = jsonSchema(success);
    if (status === '204') {
      if (resolve(success)?.content) problems.push(`${label}: 204 mit Inhalt`);
    } else if (!schema) {
      problems.push(`${label}: ${status} ohne JSON-Schema`);
    } else {
      opaquePaths(schema, 'response', []).forEach((p) => problems.push(`${label}: opak ${p}`));
    }
  }

  if (operation.requestBody) {
    const schema = jsonSchema(operation.requestBody);
    if (!schema) problems.push(`${label}: Body ohne JSON-Schema`);
    else opaquePaths(schema, 'body', []).forEach((p) => problems.push(`${label}: opak ${p}`));
  }
  return problems;
}

test('die Liste nennt jede Operation einmal', () => {
  const keys = CLIENT_OPERATIONS.map(([method, path]) => `${method} ${path}`);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(keys.length, 39);
});

test('jede Client-Operation hat operationId, typisierte Antwort und typisierten Body', () => {
  const problems = CLIENT_OPERATIONS.flatMap(([method, path]) => problemsOf(method, path))
    .filter((problem) => {
      const [label, rest] = problem.split(': opak ');
      return !rest || !CLIENT_OPAQUE_FIELDS.has(`${label}#${rest}`);
    });
  assert.deepEqual(problems, [], `\n${problems.join('\n')}\n`);
});

test('kein Feld einer Client-Operation geht im Generator verloren', () => {
  const problems = CLIENT_OPERATIONS.flatMap(([method, path]) => {
    const label = `${method.toUpperCase()} ${path}`;
    const operation = spec.paths[path][method];
    const responses = Object.entries(operation.responses ?? {})
      .flatMap(([status, response]) => lostByGenerator(jsonSchema(response) ?? {}, `response ${status}`, []));
    const parameters = (operation.parameters ?? []).map((parameter) => resolve(parameter))
      .flatMap((parameter) => lostByGenerator(parameter.schema ?? {}, `parameter ${parameter.name}`, []));
    const body = jsonSchema(operation.requestBody);
    const handWritten = CLIENT_HAND_WRITTEN_BODIES.has(body?.$ref?.split('/').pop());
    const bodies = body && !handWritten ? lostByGenerator(body, 'body', []) : [];
    return [...responses, ...parameters, ...bodies].map((problem) => `${label}: ${problem}`);
  });
  assert.deepEqual(problems, [], `\n${problems.join('\n')}\n`);
});

test('CLIENT_HAND_WRITTEN_BODIES nennt nur Bodies, die es noetig haben', () => {
  const bodies = new Set(CLIENT_OPERATIONS.map(([method, path]) => jsonSchema(spec.paths[path][method].requestBody)?.$ref?.split('/').pop()));
  const stale = [...CLIENT_HAND_WRITTEN_BODIES].filter((name) => !bodies.has(name)
    || lostByGenerator({ $ref: `#/components/schemas/${name}` }, name, []).length === 0);
  assert.deepEqual(stale, []);
});

test('die operationId ist in der ganzen Spec eindeutig', () => {
  const ids = Object.values(spec.paths).flatMap((item) => Object.values(item))
    .map((operation) => operation?.operationId).filter(Boolean);
  assert.equal(new Set(ids).size, ids.length);
});

test('jede Ausnahme in CLIENT_OPAQUE_FIELDS gehoert zu einer Client-Operation', () => {
  const labels = new Set(CLIENT_OPERATIONS.map(([method, path]) => `${method.toUpperCase()} ${path}`));
  const stale = [...CLIENT_OPAQUE_FIELDS.keys()].filter((key) => !labels.has(key.split('#')[0]));
  assert.deepEqual(stale, []);
});

// Der Client-Vertrag waechst nur, siehe Kopf der Datei.
const RECORDED_CONTRACT = JSON.parse(readFileSync(SNAPSHOT_FILE, 'utf8'));

/** @type {Record<string, string>} */
const KIND_LABEL = { required: 'Pflichtfeld', optional: 'optionales Feld', enums: 'Enum-Wert' };

/**
 * Was in `from` steht und in `to` fehlt, je Operation, Feld und Enum-Wert. Ein
 * verschwundenes optionales Feld bricht keine App, deshalb zaehlt es nur in der
 * Richtung "kommt dazu" (`kinds` mit `optional`).
 * @param {Record<string, { required: string[], optional?: string[], enums: string[] }>} from
 * @param {Record<string, { required: string[], optional?: string[], enums: string[] }>} to
 * @param {string[]} [kinds]
 */
function contractGaps(from, to, kinds = ['required', 'enums']) {
  const gaps = [];
  for (const [operation, entry] of Object.entries(from)) {
    const other = to[operation];
    if (!other) {
      gaps.push(`Operation ${operation}`);
      continue;
    }
    for (const kind of kinds) {
      const present = new Set(/** @type {Record<string, string[] | undefined>} */ (other)[kind] ?? []);
      for (const item of /** @type {Record<string, string[] | undefined>} */ (entry)[kind] ?? []) if (!present.has(item)) gaps.push(`${operation}: ${KIND_LABEL[kind]} ${item}`);
    }
  }
  return gaps;
}

/**
 * Das Feld, in dem ein Feldpfad liegt: `response 200.a[].b` liegt in `response 200.a`,
 * `response 200.oneOf[0].c` an der Wurzel `response 200`. Array-Element (`[]`), freier
 * Schluessel (`.*`) und Zweig (`.oneOf[i]`, `.anyOf[i]`) sind keine Felder.
 * @param {string} path
 */
function parentField(path) {
  let parent = path.slice(0, path.lastIndexOf('.'));
  for (;;) {
    if (parent.endsWith('[]') || parent.endsWith('.*')) parent = parent.slice(0, -2);
    else if (/\.(oneOf|anyOf)\[\d+\]$/.test(parent)) parent = parent.replace(/\.(oneOf|anyOf)\[\d+\]$/, '');
    else return parent;
  }
}

/**
 * Pflichtfelder, die eine neue App gegen einen aelteren Server scheitern lassen:
 * neu in `current` und entweder vorher optional oder in einem Feld (oder an der
 * Wurzel), das `recorded` schon kennt. Eine ganz neue Operation kennt ein alter
 * Server nicht, die App fragt sie dort nicht ab.
 * @param {Record<string, { required: string[], optional?: string[], enums: string[] }>} recorded
 * @param {Record<string, { required: string[], optional?: string[], enums: string[] }>} current
 */
function requiredBreakingOlderServers(recorded, current) {
  const breaks = [];
  for (const [operation, entry] of Object.entries(current)) {
    const before = recorded[operation];
    if (!before) continue;
    const required = new Set(before.required);
    const optional = new Set(before.optional ?? []);
    for (const field of entry.required) {
      if (required.has(field)) continue;
      const parent = parentField(field);
      if (optional.has(field)) breaks.push(`${operation}: ${field} war optional und wird Pflicht`);
      else if (/^response [1-5](?:\d\d|XX)$/.test(parent) || required.has(parent) || optional.has(parent)) {
        breaks.push(`${operation}: ${field} ist neu und Pflicht`);
      }
    }
  }
  return breaks;
}

const REMOVED_MESSAGE = 'Aus dem Client-Vertrag verschwindet etwas, an dem eine installierte App haengt. '
  + 'Entfernt wird erst, wenn das aktuelle App-Release (TestFlight oder App Store) es nicht mehr nutzt, '
  + 'und der PR nennt diese App-Version (DECISIONS 18). Danach die Liste nachziehen: '
  + 'node test/openapi-client-contract-snapshot.js --write';
const ADDED_MESSAGE = 'Der Client-Vertrag waechst. Einen neuen Enum-Wert zeigt eine installierte App als unbekannten Wert; '
  + 'ist das gewollt, die Liste im selben PR nachziehen: node test/openapi-client-contract-snapshot.js --write';
const REQUIRED_MESSAGE = 'Ein neues Pflichtfeld in einer Client-Antwort laesst eine neue App gegen einen aelteren '
  + 'Server scheitern, denn client_api bleibt bei einer Erweiterung gleich (DECISIONS 18). Das Feld optional lassen '
  + '(nicht in `required`); der Server darf es trotzdem immer senden.';

test('nichts verschwindet aus dem Client-Vertrag', () => {
  const gaps = contractGaps(RECORDED_CONTRACT, buildClientContract(spec));
  assert.deepEqual(gaps, [], `\n${REMOVED_MESSAGE}\n${gaps.join('\n')}\n`);
});

test('nichts kommt still in den Client-Vertrag dazu', () => {
  const gaps = contractGaps(buildClientContract(spec), RECORDED_CONTRACT, ['required', 'optional', 'enums']);
  assert.deepEqual(gaps, [], `\n${ADDED_MESSAGE}\n${gaps.join('\n')}\n`);
});

test('kein neues Pflichtfeld bricht eine neue App gegen einen aelteren Server', () => {
  const breaks = requiredBreakingOlderServers(RECORDED_CONTRACT, buildClientContract(spec));
  assert.deepEqual(breaks, [], `\n${REQUIRED_MESSAGE}\n${breaks.join('\n')}\n`);
});

// #3272: die Probe oben vergleicht gegen RECORDED_CONTRACT - die Arbeitskopie von
// openapi-client-contract.json. Ein PR, der ein neues Pflichtfeld UND die Liste in
// derselben Aenderung schreibt (`--write`), bestand sie also immer: #2517 (created_by_name
// u.a. an jeder Aufgabenantwort, Pflicht) tat das, die Probe blieb gruen, der Fund kam erst
// im v2.100.0-Preflight (#3271). Hier wird stattdessen gegen den Stand des letzten
// Release-Tags verglichen - den kennt eine aeltere App wirklich, die Arbeitskopie nicht.
test('kein neues Pflichtfeld bricht eine neue App gegen den letzten veroeffentlichten Server', (t) => {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  let tags;
  try {
    tags = execFileSync('git', ['tag', '--list', 'v*'], { cwd: repoRoot, encoding: 'utf8' })
      .split('\n')
      .filter((l) => /^v\d+\.\d+\.\d+$/.test(l))
      .map((l) => l.slice(1));
  } catch {
    return t.skip('git nicht verfügbar');
  }
  if (tags.length === 0) {
    return t.skip('kein Release-Tag im Checkout (flacher Klon) - ci.yml holt den Tag des '
      + 'CHANGELOG-Abschnitts fuer test:changelog nach, der hier mitgilt');
  }
  // compareVersions gibt bei den hier schon auf v\d+\.\d+\.\d+ gefilterten Tags nie
  // null zurueck - der Fallback ist nur fuer den Comparator-Vertrag von sort() da.
  const referenceVersion = tags.sort((a, b) => compareVersions(a, b) ?? 0).at(-1);

  let releasedText;
  try {
    releasedText = execFileSync('git', ['show', `refs/tags/v${referenceVersion}:test/openapi-client-contract.json`], {
      cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    // Die Datei gibt es erst seit #255 - ein aelterer Tag kennt sie nicht, und ohne sie
    // gibt es nichts, wogegen eine aeltere App geprueft werden koennte.
    return t.skip(`v${referenceVersion} kennt test/openapi-client-contract.json noch nicht`);
  }
  const releasedContract = JSON.parse(releasedText);

  const breaks = requiredBreakingOlderServers(releasedContract, buildClientContract(spec));
  assert.deepEqual(breaks, [], `\nGegen v${referenceVersion} verglichen, nicht gegen die Arbeitskopie `
    + `(#3272 - eine Umschreibung der Liste im selben PR darf das hier nicht verdecken):\n`
    + `${REQUIRED_MESSAGE}\n${breaks.join('\n')}\n`);
});

test('die Pflichtfeld-Pruefung trennt bekannte von neuen Feldern', () => {
  /** @type {Record<string, { required: string[], optional: string[], enums: string[] }>} */
  const recorded = {
    'GET /x': {
      required: ['response 200.a', 'response 200.a[].id', 'response 200.oneOf[0].b'],
      optional: ['response 200.o', 'response 200.m'],
      enums: [],
    },
  };
  const grown = structuredClone(recorded);
  grown['GET /x'].required.push(
    'response 200.top', // neu an der Wurzel
    'response 200.a[].state', // neu in einem bekannten Pflichtfeld
    'response 200.m.*.v', // neu in einem bekannten optionalen Feld
    'response 200.oneOf[0].c', // neu an der Wurzel eines Zweigs
    'response 200.o', // war optional
    'response 200.fresh[].k', // in einem neuen optionalen Feld: erlaubt
    'response 2XX.w', // neu an der Wurzel einer Bereichsantwort
  );
  grown['GET /x'].optional = ['response 200.m', 'response 200.fresh'];
  grown['GET /neu'] = { required: ['response 200.z'], optional: [], enums: [] };
  assert.deepEqual(requiredBreakingOlderServers(recorded, grown), [
    'GET /x: response 200.top ist neu und Pflicht',
    'GET /x: response 200.a[].state ist neu und Pflicht',
    'GET /x: response 200.m.*.v ist neu und Pflicht',
    'GET /x: response 200.oneOf[0].c ist neu und Pflicht',
    'GET /x: response 200.o war optional und wird Pflicht',
    'GET /x: response 2XX.w ist neu und Pflicht',
  ]);
  assert.deepEqual(requiredBreakingOlderServers(recorded, recorded), []);
});

test('der Vertragsvergleich sieht Entfernen und Hinzufuegen', () => {
  const current = buildClientContract(spec);
  const [operation, entry] = Object.entries(current).find(([key, value]) => key !== 'GET /api/v1/version' && value.enums.length && value.required.length);
  const withExtra = structuredClone(current);
  withExtra[operation].enums.push(`${entry.enums[0]}-neu`);
  withExtra[operation].required.push('response 200.neues_feld');
  const withMissing = structuredClone(current);
  withMissing[operation].enums.shift();
  withMissing[operation].required.shift();
  delete withMissing['GET /api/v1/version'];

  assert.equal(contractGaps(withExtra, current).length, 2, 'ein neuer Wert und ein neues Pflichtfeld');
  assert.equal(contractGaps(current, withMissing).length, 3, 'ein Wert, ein Pflichtfeld und eine Operation fehlen');
  assert.deepEqual(contractGaps(current, current), []);
});
