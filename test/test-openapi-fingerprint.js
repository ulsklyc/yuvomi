/**
 * Test: the OpenAPI document stays as it is (strand 4S, S0)
 * Purpose: strand 4S cuts server/openapi/schemas.js into one file per module
 *          under server/openapi/schemas/ and the long path builders under
 *          server/openapi/paths/ into named parts. Such a cut is a pure move:
 *          the document that buildOpenApiSpec() returns must stay byte for
 *          byte - the same schemas, the same paths, in the same order (the
 *          served document, the iOS client and Ajv all read it). This guard
 *          holds a fingerprint of that document in
 *          test/fixtures/openapi-fingerprint.json: one sha256 per path item,
 *          one per component schema and one for the rest of the document,
 *          listed in document order. An equal list means an equal document; a
 *          differing entry names the path or schema that changed, which a
 *          single hash could not.
 *          It also holds the iOS contract (.claude/rules/deploy-targets.md):
 *          server/openapi.js loads from a copy of server/ + public/ +
 *          package.json alone, without node_modules, and builds the same
 *          document there. A schema file that imports a package breaks the
 *          spec update of the iOS app without a test of its own going red.
 *          A deliberate change of the document rewrites the fixture in its PR:
 *            UPDATE_OPENAPI_FINGERPRINT=1 npm run test:openapi-fingerprint
 * Run: npm run test:openapi-fingerprint
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildOpenApiSpec } from '../server/openapi.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/openapi-fingerprint.json', import.meta.url));
const UPDATE = process.env.UPDATE_OPENAPI_FINGERPRINT === '1';

// The version is the only input of the document; fixed, so a release bump does
// not touch the fixture.
const VERSION = '0.0.0';

/** @param {unknown} value */
const sha = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * The fingerprint of a document: `[key, sha256]` in document order.
 * @param {any} spec
 * @returns {string[][]}
 */
function fingerprint(spec) {
  const { paths, components, ...head } = spec;
  const { schemas, ...otherComponents } = components;
  return [
    ['document', sha({ ...head, components: otherComponents })],
    ...Object.entries(paths).map(([path, item]) => [`paths ${path}`, sha(item)]),
    ...Object.entries(schemas).map(([name, schema]) => [`schemas ${name}`, sha(schema)]),
  ];
}

const actual = fingerprint(buildOpenApiSpec({}, VERSION));

if (UPDATE) {
  // One entry per line, so a changed path or schema is a one-line diff.
  writeFileSync(FIXTURE, `[\n${actual.map((entry) => JSON.stringify(entry)).join(',\n')}\n]\n`);
  console.log(`openapi-fingerprint: wrote ${actual.length} entries to test/fixtures/openapi-fingerprint.json`);
}

test('the fingerprint covers the paths and schemas of the document', () => {
  // Anchors independent of the fixture: a fingerprint that went blind (no
  // paths, no schemas) would equal a fixture written by the same blind code.
  const keys = actual.map(([key]) => key);
  assert.ok(keys.filter((k) => k.startsWith('paths ')).length > 300, 'the document has its paths');
  assert.ok(keys.filter((k) => k.startsWith('schemas ')).length > 200, 'the document has its component schemas');
  assert.ok(keys.includes('paths /api/v1/tasks/{id}'), 'a known path is in the fingerprint');
  assert.ok(keys.includes('schemas ApiError'), 'a known schema is in the fingerprint');
});

test('the OpenAPI document equals test/fixtures/openapi-fingerprint.json', { skip: UPDATE }, () => {
  /** @type {string[][]} */
  const expected = JSON.parse(readFileSync(FIXTURE, 'utf8'));
  if (JSON.stringify(actual) === JSON.stringify(expected)) return;
  const was = new Map(expected.map(([key, hash], i) => [key, { hash, i }]));
  const now = new Map(actual.map(([key, hash], i) => [key, { hash, i }]));
  const lines = [];
  for (const [key, { hash }] of now) {
    const before = was.get(key);
    if (!before) lines.push(`+ ${key} (new)`);
    else if (before.hash !== hash) lines.push(`~ ${key} (changed)`);
  }
  for (const key of was.keys()) if (!now.has(key)) lines.push(`- ${key} (gone)`);
  if (lines.length === 0) lines.push('same entries, different order (the first moved one is the first index that differs)');
  assert.fail(`the OpenAPI document differs from the fixture (UPDATE_OPENAPI_FINGERPRINT=1 rewrites it after a deliberate change):\n${lines.slice(0, 30).join('\n')}`);
});

test('server/openapi.js builds the same document from server/ + public/ without node_modules (iOS contract)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yuvomi-openapi-standalone-'));
  try {
    // What the iOS spec update extracts from the tag: server/, public/ and
    // package.json (for "type": "module"). No node_modules anywhere above a
    // directory under the system temp dir.
    cpSync(join(ROOT, 'server'), join(dir, 'server'), { recursive: true });
    cpSync(join(ROOT, 'public'), join(dir, 'public'), { recursive: true });
    cpSync(join(ROOT, 'package.json'), join(dir, 'package.json'));
    // A fixed script; the version goes in as an argument, not as code.
    const script = "import('./server/openapi.js').then((m) => process.stdout.write(JSON.stringify(m.buildOpenApiSpec({}, process.argv[1]))))";
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script, VERSION], {
      cwd: dir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { PATH: process.env.PATH ?? '' },
    });
    assert.deepEqual(fingerprint(JSON.parse(out)), actual, 'the standalone document equals the one built inside the repository');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
