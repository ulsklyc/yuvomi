/**
 * Module: connected account fields (server/services/connected-account-fields.ts)
 * Purpose: the row shapes the routes do not return today. The routes themselves
 *          are asked over HTTP in answer-row-cases.js.
 * Run: node --test test/test-connected-account-fields.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { connectedAccountFields } from '../server/services/connected-account-fields.ts';

/** What this caller gets for this body. @param {any} req @param {unknown} body */
function answerFor(req, body) {
  /** @type {unknown} */
  let sent;
  const res = { json: (/** @type {unknown} */ out) => { sent = out; } };
  connectedAccountFields(req, res, () => {});
  res.json(body);
  return sent;
}

/** The same for a caller with read rights. @param {unknown} body */
const readerGets = (body) => answerFor({ authMethod: 'api_token', authRole: 'admin', authUserId: 1, authScopes: ['tasks:read', 'calendar:read', 'shopping:read'] }, body);

test('a row without a prototype is filtered like any other', () => {
  const row = Object.assign(Object.create(null), { title: 'T', target_caldav_list_url: 'https://dav.example.test/', external_object_url: 'https://dav.example.test/1' });
  assert.deepEqual({ .../** @type {any} */ (readerGets({ data: [row] })).data[0] }, { title: 'T', target_caldav_list_url: null, external_object_url: null });
});

test('a connected app needs both rights: its scope and the one of its person', () => {
  const contact = { name: 'C', carddav_addressbook_url: 'https://dav.example.test/' };
  const app = { authMethod: 'connection', authRole: 'member', authUserId: 2, authScopes: ['contacts:write'] };
  assert.deepEqual(answerFor({ ...app, sessionModuleAccess: { contacts: 'read' } }, contact), { name: 'C', carddav_addressbook_url: null });
  assert.deepEqual(answerFor({ ...app, sessionModuleAccess: null }, contact), contact);
});

test('values that are no rows stay as they are', () => {
  const date = new Date(0);
  assert.deepEqual(readerGets({ at: date, none: null, list: [1, 'a', null] }), { at: date, none: null, list: [1, 'a', null] });
});
