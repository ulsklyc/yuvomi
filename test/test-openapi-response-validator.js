/**
 * Test: Der Antwort-Pruefer von test:openapi-client-responses (Refs #255)
 *
 * Zweck: Er prueft echte Antworten mit Ajv 2020 strict, wie der Server Anfragen
 *        prueft, und haelt dabei, was der Client-Vertrag braucht: ein Feld ohne
 *        Schema ist rot (auch durch `allOf` hindurch), date-time heisst Swifts
 *        `.iso8601`, zwei passende oneOf-Zweige sind rot, `ignore` nimmt Pfade aus.
 *        Dazu die Schluesselwoerter, die der fruehere Handpruefer uebersah
 *        (`minimum`, `maxLength`, `minItems`).
 *
 * Ausfuehren: npm run test:openapi-response-validator
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { responseValidator } from './openapi-response-validator.js';

const spec = {
  openapi: '3.1.0',
  paths: {},
  components: {
    schemas: {
      Item: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'integer', minimum: 1 },
          name: { type: 'string', maxLength: 5 },
          tags: { type: 'array', items: { type: 'string' }, minItems: 1 },
          note: { type: ['string', 'null'] },
          created_at: { type: 'string', format: 'date-time' },
          day: { type: 'string', format: 'date' },
        },
      },
      Detail: {
        allOf: [
          { $ref: '#/components/schemas/Item' },
          { type: 'object', properties: { extra: { type: 'boolean' } } },
        ],
      },
      Open: { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: true },
      Either: {
        oneOf: [
          { type: 'object', properties: { kind: { type: 'string' } } },
          { type: 'object', properties: { kind: { type: 'string' }, size: { type: 'integer' } } },
        ],
      },
    },
  },
};
const original = JSON.stringify(spec);
const validate = responseValidator(spec);
const ref = (/** @type {string} */ name) => ({ $ref: `#/components/schemas/${name}` });

test('eine passende Antwort ist gruen, und die Spec bleibt unveraendert', () => {
  assert.deepEqual(validate(ref('Item'), {
    id: 1, name: 'abc', tags: ['x'], note: null, created_at: '2026-11-30T08:00:00Z', day: '2026-02-28',
  }), []);
  assert.deepEqual(validate(ref('Detail'), { id: 2, extra: true }), []);
  assert.deepEqual(validate(ref('Open'), { a: 'x', b: 1 }), []);
  assert.equal(JSON.stringify(spec), original);
});

test('ein Feld, das das Schema nicht nennt, ist rot', () => {
  assert.deepEqual(validate(ref('Item'), { id: 1, color: 'red' }), ['$.color: nicht im Schema']);
});

test('allOf: Felder beider Teile zaehlen, ein drittes ist rot', () => {
  assert.deepEqual(validate(ref('Detail'), { id: 1, name: 'a', extra: false }), []);
  assert.deepEqual(validate(ref('Detail'), { id: 1, extra: false, stray: 1 }), ['$.stray: nicht im Schema']);
});

test('ein Feld tief in der Antwort ohne Schema ist rot', () => {
  const list = { type: 'array', items: ref('Item') };
  assert.deepEqual(validate(list, [{ id: 1 }, { id: 2, stray: 1 }]), ['$[1].stray: nicht im Schema']);
});

test('date-time mit Sekundenbruchteilen oder ohne Zone ist rot', () => {
  assert.notDeepEqual(validate(ref('Item'), { id: 1, created_at: '2026-11-30T08:00:00.123Z' }), []);
  assert.notDeepEqual(validate(ref('Item'), { id: 1, created_at: '2026-11-30T08:00:00' }), []);
  assert.deepEqual(validate(ref('Item'), { id: 1, created_at: '2026-11-30T08:00:00+01:00' }), []);
  assert.notDeepEqual(validate(ref('Item'), { id: 1, day: '2026-02-30' }), []);
});

test('zwei passende oneOf-Zweige sind rot, einer ist gruen', () => {
  assert.deepEqual(validate(ref('Either'), { kind: 'a', size: 1 }), []);
  assert.ok(validate(ref('Either'), { kind: 'a' }).some((line) => line.includes('2 oneOf-Zweige passen')));
});

test('ignore nimmt genau den genannten Pfad aus', () => {
  const value = { id: 1, color: 'red', name: 'zu lang hier' };
  assert.deepEqual(validate(ref('Item'), value, { ignore: ['$.color', '$.name'] }), []);
  assert.deepEqual(validate(ref('Item'), value, { ignore: ['$.color'] }).length, 1);
  assert.equal(value.color, 'red', 'die Antwort selbst bleibt unveraendert');
  const list = { type: 'array', items: ref('Item') };
  assert.deepEqual(validate(list, [{ id: 1, stray: 1 }], { ignore: ['$[0].stray'] }), []);
});

test('minimum, maxLength und minItems, die der Handpruefer uebersah, sind rot', () => {
  assert.notDeepEqual(validate(ref('Item'), { id: 0 }), [], 'minimum');
  assert.notDeepEqual(validate(ref('Item'), { id: 1, name: 'sechss' }), [], 'maxLength');
  assert.notDeepEqual(validate(ref('Item'), { id: 1, tags: [] }), [], 'minItems');
});
