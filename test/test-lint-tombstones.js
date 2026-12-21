/**
 * Module: test infrastructure - CSS tombstones under the lint baseline (phase 4, K11)
 * Purpose: scripts/check-lint-baseline.ts counts the comment blocks under public/styles/ that
 *          record a removal, one `css/tombstone` key per file, under the ratchet that only sinks:
 *          each word of the counting marks a block once, outside public/styles/ nothing counts,
 *          a word inside another word or in a selector is none, a fixed one sinks with --update,
 *          and one in a file without a key is a new key. Split from test/test-lint-baseline.js,
 *          which stands at its line limit.
 * Run:     npm run test:lint-baseline
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baselineOf, project, run } from './lint-harness.js';

const NONE = 'export function f(db) { return db; }\n';

test('a CSS comment that records a removal is a tombstone, counted per file under the same ratchet (phase 4, K11)', () => {
  const dir = project(NONE);
  const css = join(dir, 'public', 'styles', 'a.css');
  const KEY = 'public/styles/a.css\tcss/tombstone';
  try {
    mkdirSync(join(dir, 'public', 'styles'), { recursive: true });
    writeFileSync(css, '/* The chevron is gone: removed with the new row. */\n.a { color: red; }\n/* Plain note. */\n');
    // Outside public/styles/ nothing counts, the same words included.
    writeFileSync(join(dir, 'public', 'b.css'), '/* Hier stand ein Rand. */\n');
    assert.equal(run(dir, '--init').code, 0);
    assert.deepEqual(baselineOf(dir), { [KEY]: 1 });
    // One block counts once, however many words it carries; each word of the counting marks one.
    for (const word of ['entfallen', 'entfällt', 'entfernt', 'gestrichen', 'Hier stand', 'hier stand', 'stand hier',
      'früher', 'frueher', 'ehemals', 'removed', 'used to']) {
      writeFileSync(css, `/* removed, ${word} */\n.a { color: red; }\n/* A\n * ${word} B */\n`);
      const r = run(dir);
      assert.equal(r.code, 1, `${word}: ${r.out}`);
      assert.match(r.out, /public\/styles\/a\.css\s+css\/tombstone\s+1 -> 2/, word);
    }
    // A word inside another word, or in a declaration, is no tombstone.
    writeFileSync(css, '/* Unentfernt bleibt die Kante. */\n.removed-row { color: red; }\n');
    const gone = run(dir, '--update');
    assert.equal(gone.code, 0, gone.out);
    assert.deepEqual(baselineOf(dir), {});
    writeFileSync(css, '/* Hier stand ein Rand. */\n');
    assert.equal(run(dir).code, 1, 'a tombstone in a file without a key is a new key');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
