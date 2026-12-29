/**
 * Module: connected account fields (server/services/connected-account-fields.ts)
 * Purpose: the row shapes the routes do not return today. The routes themselves
 *          are asked over HTTP in answer-row-cases.js.
 * Run: node --test test/test-connected-account-fields.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { connectedAccountFields } from '../server/services/connected-account-fields.ts';

/** What a caller with read rights gets for this body. @param {unknown} body */
function readerGets(body) {
  /** @type {unknown} */
  let sent;
  const res = { json: (/** @type {unknown} */ out) => { sent = out; } };
  const req = /** @type {any} */ ({ authMethod: 'api_token', authRole: 'admin', authUserId: 1, authScopes: ['tasks:read', 'calendar:read', 'shopping:read'] });
  connectedAccountFields(req, res, () => {});
  res.json(body);
  return sent;
}

test('a row without a prototype is filtered like any other', () => {
  const row = Object.assign(Object.create(null), { title: 'T', target_caldav_list_url: 'https://dav.example.test/', external_object_url: 'https://dav.example.test/1' });
  assert.deepEqual({ .../** @type {any} */ (readerGets({ data: [row] })).data[0] }, { title: 'T', target_caldav_list_url: null, external_object_url: null });
});

test('values that are no rows stay as they are', () => {
  const date = new Date(0);
  assert.deepEqual(readerGets({ at: date, none: null, list: [1, 'a', null] }), { at: date, none: null, list: [1, 'a', null] });
});
