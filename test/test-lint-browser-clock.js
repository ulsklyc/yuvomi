/**
 * Module: test infrastructure - BROWSER-CLOCK and ZONE-FORMATTER on their fixtures (#829)
 * Purpose: The frontend has one clock, public/shared/timezone.ts. The two hard lint rules of
 *          scripts/oxlint-rules/browser-clock.mjs hold that; here each reports exactly the marked
 *          lines of its fixture. Split from test/test-lint-baseline.js, which stands at its line
 *          limit.
 * Run:     npm run test:lint-baseline
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KNOWN } from '../scripts/oxlint-rules/browser-clock.mjs';
import { OXLINT, REPO, markedFixture, portableConfig } from './lint-harness.js';
import { tempDir } from './tmp-dir.js';

test('the BROWSER-CLOCK fixture gives exactly its eighteen marked lines, nothing in shared/timezone.ts or on the server (#829)', () => {
  const { marked, found } = markedFixture('browser-clock', 'clock', 'BROWSER-CLOCK');
  assert.equal(marked.length, 18, 'the fixture marks "now" (direct, bound, set, in a closure), an instant (name, member, template, string), toDateString and a day key as a Date (direct twice, bound, from three parts), night-hours.js, which only the other rule spares, and a parameter default (also under a known name elsewhere and beside the known place)');
  assert.deepEqual([...new Set(found)], marked);
});

test('the ZONE-FORMATTER fixture gives exactly its four marked options, nothing in the two homes (#829, #2234)', () => {
  const { marked, found } = markedFixture('zone-formatter', 'zone', 'ZONE-FORMATTER');
  assert.equal(marked.length, 4, 'the fixture marks a variable, a fixed zone, a shorthand and a quoted key');
  assert.deepEqual(found, marked);
});

test('every known place of BROWSER-CLOCK names its issue and still reads the browser\'s clock', () => {
  const dir = tempDir('yuvomi-browser-clock-known-');
  try {
    writeFileSync(join(dir, '.oxlintrc.json'), JSON.stringify(portableConfig()));
    mkdirSync(join(dir, 'public'));
    for (const [place, issue] of Object.entries(KNOWN)) {
      assert.match(issue, /^#\d+$/, place);
      // Under another path the exception does not apply: the finding must come back.
      cpSync(join(REPO, place.split('#')[0]), join(dir, 'public', 'probe.ts'));
      const { diagnostics } = JSON.parse(spawnSync(process.execPath, [OXLINT, '--format', 'json', '.'], { cwd: dir, encoding: 'utf8' }).stdout);
      assert.ok(diagnostics.some((/** @type {{ message: string }} */ d) => d.message.startsWith('BROWSER-CLOCK')), `${place} is clean: drop the entry`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
