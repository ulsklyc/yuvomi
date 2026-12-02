/**
 * Test: redactOthersAvailabilityNotes (#3071, review of #2405)
 * Purpose: the one rule for the free-text `note` on an availability status -
 *          a viewer who may not read the `family` module (a scoped token
 *          without `family:read`/`write`, or a session with `family: none`)
 *          sees every member's state and expiry, never another member's
 *          note. The row's own author always sees their own note.
 * Run: node --test test/test-family-statuses-visibility.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { redactOthersAvailabilityNotes } from '../server/services/family-statuses-visibility.ts';

const ROWS = Object.freeze([
  { user_id: 1, state: 'away', note: 'On holiday', expires_at: '2099-01-01T00:00:00Z' },
  { user_id: 2, state: 'busy', note: 'In a meeting', expires_at: '2099-01-01T00:00:00Z' },
]);

test('an unrestricted session (sessionModuleAccess null) sees every note', () => {
  const req = { authUserId: 1, authScopes: null, sessionModuleAccess: null };
  assert.deepEqual(redactOthersAvailabilityNotes(ROWS, req), ROWS);
});

test('a session with family: none sees state and expiry, but not another member\'s note', () => {
  const req = { authUserId: 1, authScopes: null, sessionModuleAccess: { family: 'none' } };
  const out = redactOthersAvailabilityNotes(ROWS, req);
  assert.equal(out.find((r) => r.user_id === 1).note, 'On holiday', 'own row keeps its note');
  assert.equal(out.find((r) => r.user_id === 2).note, null, 'another member\'s note is redacted');
  assert.equal(out.find((r) => r.user_id === 2).state, 'busy', 'state is not redacted');
});

test('a session with family: read sees every note (read is enough, only none redacts)', () => {
  const req = { authUserId: 1, authScopes: null, sessionModuleAccess: { family: 'read' } };
  assert.deepEqual(redactOthersAvailabilityNotes(ROWS, req), ROWS);
});

test('a scoped token without family:read/write sees state, not another member\'s note', () => {
  const req = { authUserId: 1, authScopes: ['dashboard:read'], sessionModuleAccess: null };
  const out = redactOthersAvailabilityNotes(ROWS, req);
  assert.equal(out.find((r) => r.user_id === 2).note, null);
});

test('a scoped token with family:read sees every note', () => {
  const req = { authUserId: 1, authScopes: ['family:read'], sessionModuleAccess: null };
  assert.deepEqual(redactOthersAvailabilityNotes(ROWS, req), ROWS);
});

test('a row already stripped of note (the display wall) is left alone, never re-adds the key', () => {
  const stripped = [{ user_id: 2, state: 'busy', expires_at: '2099-01-01T00:00:00Z' }];
  const req = { authUserId: 1, authScopes: null, sessionModuleAccess: { family: 'none' } };
  const out = redactOthersAvailabilityNotes(stripped, req);
  assert.equal('note' in out[0], false);
});
