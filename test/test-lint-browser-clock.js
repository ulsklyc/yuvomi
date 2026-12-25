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
import { markedFixture } from './lint-harness.js';

test('the BROWSER-CLOCK fixture gives exactly its thirteen marked lines, nothing in shared/timezone.ts or on the server (#829)', () => {
  const { marked, found } = markedFixture('browser-clock', 'clock', 'BROWSER-CLOCK');
  assert.equal(marked.length, 13, 'the fixture marks "now" (direct, bound, set, in a closure), an instant (name, member, template, string), toDateString and a day key as a Date (direct twice, bound), and night-hours.js, which only the other rule spares');
  assert.deepEqual([...new Set(found)], marked);
});

test('the ZONE-FORMATTER fixture gives exactly its four marked options, nothing in the two homes (#829, #2234)', () => {
  const { marked, found } = markedFixture('zone-formatter', 'zone', 'ZONE-FORMATTER');
  assert.equal(marked.length, 4, 'the fixture marks a variable, a fixed zone, a shorthand and a quoted key');
  assert.deepEqual(found, marked);
});
