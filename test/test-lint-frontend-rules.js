/**
 * Module: test infrastructure - the frontend rules on their fixtures (phase 4, R8)
 * Purpose: Rules about every text field, list and amount of the frontend that a text guard held
 *          before (ENTER-IME, STAGGER-HOST, MONEY-NUMBER, MONEY-FORMAT, DECIMAL-SWAP). Each reports exactly the marked lines of its fixture.
 * Run:     npm run test:lint-baseline
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { markedFixture } from './lint-harness.js';

test('the ENTER-IME fixture gives exactly its five marked lines, nothing in the list row', () => {
  const { marked, found } = markedFixture('enter-ime', 'enter', 'ENTER-IME');
  assert.equal(marked.length, 5, 'the fixture marks a plain handler, an early return, a flipped comparison, a check in the outer function and Space in another condition');
  assert.deepEqual(found, marked);
});

test('the STAGGER-HOST fixture gives exactly its three marked calls', () => {
  const { marked, found } = markedFixture('stagger-host', 'stagger', 'STAGGER-HOST');
  assert.equal(marked.length, 3, 'the fixture marks no options, options without host and a host of an inner call');
  assert.deepEqual(found, marked);
});

test('the money fixture: an amount as a number field, a second currency formatter in the budget, a separator swapped by hand', () => {
  for (const [mark, tag, count] of /** @type {const} */ ([['number', 'MONEY-NUMBER', 5], ['format', 'MONEY-FORMAT', 2], ['swap', 'DECIMAL-SWAP', 5]])) {
    const { marked, found } = markedFixture('money', mark, tag);
    assert.equal(marked.length, count, tag);
    // One fixture, three rules: each reports its own lines and nothing else of its kind.
    assert.deepEqual(found.filter((/** @type {string} */ f) => f.endsWith(` ${tag}`)), marked, tag);
  }
});
