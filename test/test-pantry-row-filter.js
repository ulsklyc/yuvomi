/**
 * Unit tests for plain word filtering of pantry candidate stock rows (#1630).
 * Run: node --test test/test-pantry-row-filter.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  wordsOf,
  isExactMatchRow,
  filterPantryCandidateRows,
  preselectExactMatchRow,
} from '../public/utils/pantry-row-filter.ts';

const rows = [
  { id: 1, name: 'Hafermilch', unit: 'l', quantity: 2, location_id: 1, location_name: 'Kühlschrank', expires_on: '2027-01-10' },
  { id: 2, name: 'Apfelsaft', unit: 'l', quantity: 1, location_id: 2, location_name: 'Keller', expires_on: null },
  { id: 3, name: 'Bio Vollmilch 3,5%', unit: 'l', quantity: 1, location_id: 1, location_name: 'Kühlschrank', expires_on: '2027-01-05' },
  { id: 4, name: 'Milch', unit: 'l', quantity: 0.5, location_id: 1, location_name: 'Kühlschrank', expires_on: '2027-01-03' },
  { id: 5, name: 'Olivenöl', unit: 'bottle', quantity: 1, location_id: 3, location_name: 'Vorratsschrank', expires_on: null },
  { id: 6, name: 'Milch', unit: 'pcs', quantity: 2, location_id: 3, location_name: 'Vorratsschrank', expires_on: null },
];

test('wordsOf extracts lowercase unique words and drops stray single letters when longer words exist', () => {
  assert.deepEqual(wordsOf('Bio Voll-Milch 3,5% l'), ['bio', 'voll', 'milch']);
  assert.deepEqual(wordsOf('Öl'), ['öl']);
  assert.deepEqual(wordsOf('   '), []);
});

test('filterPantryCandidateRows uses plain word substring matching with NO similarity score', () => {
  const result = filterPantryCandidateRows(rows, 'Milch');
  assert.deepEqual(result.map((r) => r.id), [4, 6, 1, 3], 'exact matches first, rest in original server order');

  // Typo must NOT match via fuzzy/similarity scoring.
  assert.deepEqual(filterPantryCandidateRows(rows, 'Mlich'), []);
  // Completely unrelated item returns empty.
  assert.deepEqual(filterPantryCandidateRows(rows, 'Tomaten'), []);
});

test('filterPantryCandidateRows searchQuery searches all pantry rows requiring every word', () => {
  assert.deepEqual(filterPantryCandidateRows(rows, 'Milch', 'oliven').map((r) => r.id), [5]);
  assert.deepEqual(filterPantryCandidateRows(rows, 'Milch', 'bio 3,5').map((r) => r.id), [3]);
  assert.deepEqual(filterPantryCandidateRows(rows, 'Milch', 'apfel').map((r) => r.id), [2]);
});

test('one word of the item name is enough to list a row, a search needs all its words', () => {
  assert.deepEqual(filterPantryCandidateRows(rows, 'Frische Milch').map((r) => r.id), [1, 3, 4, 6]);
  assert.deepEqual(filterPantryCandidateRows(rows, 'Milch', 'bio milch').map((r) => r.id), [3]);
});

test('isExactMatchRow trims, collapses whitespace and folds case (including umlauts)', () => {
  assert.equal(isExactMatchRow('  MILCH  ', 'milch'), true);
  assert.equal(isExactMatchRow('Öl', 'öl'), true);
  assert.equal(isExactMatchRow('Milch', 'Hafermilch'), false);
});

test('preselectExactMatchRow preselects only exact matches and respects explicit units', () => {
  const candidates = filterPantryCandidateRows(rows, 'Milch');
  // No explicit unit -> first exact match (id 4, unit 'l').
  assert.equal(preselectExactMatchRow(candidates, 'Milch', 'pcs', false)?.id, 6);
  // No exact match with matching unit when explicit unit differs -> null.
  assert.equal(preselectExactMatchRow(candidates, 'Milch', 'kg', true), null);
  // No explicit unit and no matching unit -> first exact match so form shows its unit.
  assert.equal(preselectExactMatchRow(candidates, 'Milch', 'kg', false)?.id, 4);
  // Only non-exact matches -> never preselected.
  assert.equal(preselectExactMatchRow(filterPantryCandidateRows(rows, 'Vollmilch'), 'Vollmilch', 'l', true), null);
});
