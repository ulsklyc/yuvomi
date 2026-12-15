/**
 * Module: OpenAPI document against real validators (Phase 2, section E, #2810)
 * Purpose: the document from buildOpenApiSpec() is valid OpenAPI 3.1 according
 *          to @seriousme/openapi-schema-validator, and every schema in it
 *          compiles with Ajv (draft 2020-12, strict mode, ajv-formats): each
 *          one under components.schemas and each inline schema of a path -
 *          request bodies, parameters and responses of every status.
 *          No schema carries the OpenAPI 3.0 keywords `nullable` or `example`:
 *          null belongs in the type list, samples in `examples`.
 *          No `pattern` backtracks super-linearly on long adversarial input.
 *          Every `x-reason` annotation (the route's own reason for a schema
 *          refusal, server/api/validate-request.ts) is a reason or an object
 *          of keyword -> reason, each `^[a-z][a-z0-9_]*$`, never beside a
 *          `$ref`; the Ajv here knows the keyword with the runtime's check.
 *          Every `x-accepts` (a query parameter's lenient check beside its
 *          documented `schema`, #3035) sits on a query parameter, compiles,
 *          stands beside a `schema` that documents more than it, and takes
 *          each value that `schema` documents (enum, const, default).
 *          server/openapi.js itself never imports Ajv: it must stay loadable
 *          without node_modules.
 * Run: node --test test/test-openapi-ajv.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';
import { Validator } from '@seriousme/openapi-schema-validator';
import { buildOpenApiSpec } from '../server/openapi.js';
import { X_REASON_KEYWORD, newAjv } from '../server/api/validate-request.ts';

// ajv-formats is CommonJS: the default import is module.exports, whose
// `.default` is the plugin both at runtime and for the type checker.
const addFormats = ajvFormats.default;

const spec = buildOpenApiSpec({}, '0.0.0');

/**
 * A deep copy of an inline schema whose local `$ref`s point into the
 * document registered under the id `spec`.
 * @param {unknown} schema
 * @returns {object}
 */
function rebase(schema) {
  return JSON.parse(JSON.stringify(schema), (key, value) => (
    key === '$ref' && typeof value === 'string' && value.startsWith('#/') ? `spec${value}` : value
  ));
}

/** @typedef {'component' | 'body' | 'parameter' | 'accepts' | 'response'} SchemaKind */

/**
 * Every schema of the document, labelled by where it sits.
 * @returns {{ kind: SchemaKind, label: string, schema: object }[]}
 */
function collectSchemas() {
  /** @type {{ kind: SchemaKind, label: string, schema: object }[]} */
  const out = [];
  for (const name of Object.keys(spec.components.schemas)) {
    out.push({ kind: 'component', label: `components.schemas.${name}`, schema: { $ref: `spec#/components/schemas/${name}` } });
  }
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (!operation || typeof operation !== 'object' || Array.isArray(operation)) continue;
      const where = `${method.toUpperCase()} ${path}`;
      for (const param of [...(item.parameters ?? []), ...(operation.parameters ?? [])]) {
        if (param.schema) out.push({ kind: 'parameter', label: `${where} parameter ${param.in}:${param.name}`, schema: rebase(param.schema) });
        if (param['x-accepts']) out.push({ kind: 'accepts', label: `${where} parameter ${param.in}:${param.name} x-accepts`, schema: rebase(param['x-accepts']) });
      }
      for (const [type, media] of Object.entries(operation.requestBody?.content ?? {})) {
        if (media.schema) out.push({ kind: 'body', label: `${where} requestBody ${type}`, schema: rebase(media.schema) });
      }
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        for (const [type, media] of Object.entries(response.content ?? {})) {
          if (media.schema) out.push({ kind: 'response', label: `${where} response ${status} ${type}`, schema: rebase(media.schema) });
        }
      }
    }
  }
  return out;
}

test('the document is valid OpenAPI 3.1', async () => {
  const validator = new Validator();
  const result = await validator.validate(structuredClone(spec));
  assert.equal(validator.version, '3.1');
  assert.equal(result.valid, true, JSON.stringify(result.errors, null, 2));
});

test('every schema of the document compiles with Ajv 2020 in strict mode', () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats(ajv);
  // The components wrapper only makes local $refs resolvable inside one document.
  ajv.addKeyword('components');
  // The annotation x-reason, with the same shape check as at runtime.
  ajv.addKeyword(X_REASON_KEYWORD);
  ajv.addSchema({ $id: 'spec', components: spec.components }, 'spec');

  const schemas = collectSchemas();
  /** @param {string} kind */
  const count = (kind) => schemas.filter((entry) => entry.kind === kind).length;
  assert.ok(count('component') >= 200, `only ${count('component')} component schemas read`);
  assert.ok(count('body') >= 250, `only ${count('body')} request body schemas read`);
  assert.ok(count('parameter') >= 900, `only ${count('parameter')} parameter schemas read`);
  assert.ok(count('accepts') >= 31, `only ${count('accepts')} x-accepts schemas read`);
  assert.ok(count('response') >= 400, `only ${count('response')} response schemas read`);

  /** @type {string[]} */
  const failures = [];
  for (const { label, schema } of schemas) {
    try {
      ajv.compile(schema);
    } catch (err) {
      failures.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  assert.deepEqual(failures, [], 'these schemas fail Ajv strict mode');
});

/**
 * Visits every key of the document - components, request bodies, parameters
 * and responses alike - with its value and the JSON pointer of its parent.
 * @param {(key: string, child: unknown, where: string) => void} visit
 * @param {unknown} [root] another document, for a synthetic case
 */
function walkSpec(visit, root = spec) {
  /**
   * @param {unknown} node
   * @param {string} where
   */
  const walk = (node, where) => {
    if (Array.isArray(node)) {
      node.forEach((child, index) => walk(child, `${where}/${index}`));
      return;
    }
    if (!node || typeof node !== 'object') return;
    for (const [key, child] of Object.entries(node)) {
      visit(key, child, where);
      walk(child, `${where}/${key}`);
    }
  };
  walk(root, '#');
}

const REASON = /^[a-z][a-z0-9_]*$/;
const KEYWORD_NAME = /^[a-zA-Z$][a-zA-Z0-9]*$/;

/**
 * Every `x-reason` annotation of a document that has no allowed shape: a
 * reason string, or a non-empty object of keyword -> reason (key `default`
 * included), each reason matching `^[a-z][a-z0-9_]*$`; never beside a `$ref`.
 * A property named `x-reason` (key under `properties`) is no annotation.
 * @param {unknown} root
 * @returns {{ seen: number, wrong: string[] }}
 */
function xReasonFindings(root) {
  let seen = 0;
  /** @type {string[]} */
  const wrong = [];
  walkSpec((key, child, where) => {
    if (key !== 'x-reason' || where.endsWith('/properties')) return;
    seen += 1;
    const at = `${where}/x-reason`;
    if (typeof child === 'string') {
      if (!REASON.test(child)) wrong.push(`${at}: ${JSON.stringify(child)} is no reason`);
      return;
    }
    if (!child || typeof child !== 'object' || Array.isArray(child) || Object.keys(child).length === 0) {
      wrong.push(`${at}: neither a reason nor a non-empty object of keyword -> reason`);
      return;
    }
    for (const [keyword, reason] of Object.entries(child)) {
      if (!KEYWORD_NAME.test(keyword)) wrong.push(`${at}/${keyword}: no keyword name`);
      if (typeof reason !== 'string' || !REASON.test(reason)) wrong.push(`${at}/${keyword}: ${JSON.stringify(reason)} is no reason`);
    }
  }, root);
  walkSpec((key, child, where) => {
    // The `properties` map itself holds property names, not keywords.
    if (key === 'properties' || !child || typeof child !== 'object') return;
    if (Object.hasOwn(child, 'x-reason') && Object.hasOwn(child, '$ref')) {
      wrong.push(`${where}/${key}: x-reason beside a $ref is never read`);
    }
  }, root);
  return { seen, wrong };
}

test('every x-reason of the document has the allowed shape and reasons', () => {
  // The walker on a synthetic document first: the document itself carries no
  // annotation yet (#2810 builds the mechanism only), and a check that reads
  // nothing would pass for that reason alone.
  const synthetic = {
    components: {
      schemas: {
        Good: {
          type: 'object',
          'x-reason': { required: 'good_missing', default: 'good_invalid' },
          properties: { name: { type: 'string', 'x-reason': 'name_too_short' }, 'x-reason': { type: 'string' } },
        },
        Upper: { type: 'string', 'x-reason': 'Name_Invalid' },
        Spaced: { type: 'string', 'x-reason': { minLength: 'too short' } },
        Number: { type: 'string', 'x-reason': 7 },
        Empty: { type: 'string', 'x-reason': {} },
        Ref: { $ref: '#/components/schemas/Good', 'x-reason': 'ref_reason' },
      },
    },
  };
  const probe = xReasonFindings(synthetic);
  assert.equal(probe.seen, 7, 'the walker sees each annotation, and a property named x-reason is none');
  assert.deepEqual(probe.wrong, [
    '#/components/schemas/Upper/x-reason: "Name_Invalid" is no reason',
    '#/components/schemas/Spaced/x-reason/minLength: "too short" is no reason',
    '#/components/schemas/Number/x-reason: neither a reason nor a non-empty object of keyword -> reason',
    '#/components/schemas/Empty/x-reason: neither a reason nor a non-empty object of keyword -> reason',
    '#/components/schemas/Ref: x-reason beside a $ref is never read',
  ]);

  const real = xReasonFindings(spec);
  assert.deepEqual(real.wrong, [], 'these x-reason annotations have no allowed shape');
  // Today the document carries none; the count is printed so a reader of the
  // run sees that the case is the synthetic one above until a schema has one.
  if (real.seen === 0) console.log('# x-reason: the document carries no annotation yet, the shape check ran on the synthetic document only');
});

// The keywords by which a documented schema says more than its type.
const CONSTRAINTS = ['enum', 'const', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
  'pattern', 'format', 'minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems'];

/**
 * Whether a schema - or its `items`, or a branch of `anyOf`/`oneOf` - carries
 * a constraint keyword.
 * @param {unknown} schema
 * @returns {boolean}
 */
function constrains(schema) {
  if (!schema || typeof schema !== 'object') return false;
  const node = /** @type {Record<string, unknown>} */ (schema);
  return CONSTRAINTS.some((k) => Object.hasOwn(node, k)) || constrains(node.items)
    || [...(Array.isArray(node.anyOf) ? node.anyOf : []), ...(Array.isArray(node.oneOf) ? node.oneOf : [])].some(constrains);
}

/**
 * The values a documented schema names (enum, const, default, and the bounds
 * minimum/maximum, minLength/maxLength, minItems/maxItems; of its items for
 * an array), each as a query string carries it: text, a list of texts for an
 * array.
 * @param {Record<string, any>} schema
 * @returns {unknown[]}
 */
function documentedValues(schema) {
  /** @param {Record<string, any> | undefined} node */
  const named = (node) => [...(node?.enum ?? []), ...(node && Object.hasOwn(node, 'const') ? [node.const] : [])];
  if (schema.type === 'array') {
    const items = schema.items ?? {};
    // A value the items schema itself documents (enum, const, a bound) comes
    // first, so an integer-items or pattern-constrained array is filled with
    // something that can actually satisfy items, not always the string 'a'
    // (#3039 follow-up) - 'a' only when items documents nothing at all.
    const item = () => documentedValues(items)[0] ?? 'a';
    const counts = [
      ...(Object.hasOwn(schema, 'minItems') ? [schema.minItems] : []),
      ...(Object.hasOwn(schema, 'maxItems') ? [schema.maxItems] : []),
    ];
    return [...named(items).map((v) => [String(v)]), ...counts.map((n) => Array.from({ length: n }, item))];
  }
  const bounds = [
    ...(Object.hasOwn(schema, 'minimum') ? [schema.minimum] : []),
    ...(Object.hasOwn(schema, 'maximum') ? [schema.maximum] : []),
    ...(Object.hasOwn(schema, 'minLength') ? ['a'.repeat(schema.minLength)] : []),
    ...(Object.hasOwn(schema, 'maxLength') ? ['a'.repeat(schema.maxLength)] : []),
  ];
  return [...named(schema), ...(Object.hasOwn(schema, 'default') ? [schema.default] : []), ...bounds].map((v) => String(v));
}

/**
 * The local `$ref` target of a schema inside `root` ('#/...' paths only,
 * the only ones #3035's x-accepts uses) - or `schema` itself, unresolved,
 * for anything else (no `$ref`, an external one, or a target not found).
 * @param {any} root
 * @param {unknown} schema
 * @returns {unknown}
 */
function resolveRef(root, schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const node = /** @type {Record<string, unknown>} */ (schema);
  if (typeof node.$ref !== 'string' || !node.$ref.startsWith('#/')) return schema;
  const target = node.$ref.slice(2).split('/').reduce((acc, key) => (acc && typeof acc === 'object' ? acc[key] : undefined), root);
  return target === undefined ? schema : resolveRef(root, target);
}

/**
 * Whether a schema can validate an array: `type: array`, an array type
 * inside an `anyOf`/`oneOf` branch - the same two shapes `constrains()`
 * descends into - a local `$ref` to either, or a schema with no `type`
 * keyword at all (unconstrained, so it admits an array like anything else;
 * #3039 - a bare inline type is not proof that the effective schema, once
 * resolved, refuses one).
 * @param {any} root
 * @param {unknown} schema
 * @returns {boolean}
 */
function isArraySchema(root, schema) {
  const node = /** @type {Record<string, unknown> | unknown} */ (resolveRef(root, schema));
  if (!node || typeof node !== 'object') return false;
  const rec = /** @type {Record<string, unknown>} */ (node);
  if (rec.type === 'array' || (Array.isArray(rec.type) && rec.type.includes('array'))) return true;
  if (Array.isArray(rec.anyOf) || Array.isArray(rec.oneOf)) {
    return [...(Array.isArray(rec.anyOf) ? rec.anyOf : []), ...(Array.isArray(rec.oneOf) ? rec.oneOf : [])]
      .some((branch) => isArraySchema(root, branch));
  }
  return !Object.hasOwn(rec, 'type');
}

/**
 * Every `x-accepts` of a document that breaks its contract: only on a query
 * parameter, a schema object that compiles as the runtime compiles it, beside
 * a `schema` that documents more than it, admitting an array whenever
 * `schema` is one (`commaListsOf()` splits by `schema`, the check runs
 * against `x-accepts` - an `x-accepts` narrower here would fail its own
 * documented array values), and taking each documented value - its bounds
 * included. The reverse - `x-accepts` admitting an array `schema` does not -
 * is the lenient-query-parameter pattern (#3038) and is not flagged.
 * @param {any} root
 * @returns {{ seen: number, wrong: string[] }}
 */
function xAcceptsFindings(root) {
  const ajv = newAjv({ coerceTypes: 'array' }, root);
  let seen = 0;
  /** @type {string[]} */
  const wrong = [];
  for (const [path, item] of Object.entries(root.paths ?? {})) {
    for (const [method, operation] of Object.entries(/** @type {Record<string, any>} */ (item))) {
      if (!operation || typeof operation !== 'object') continue;
      const params = method === 'parameters' ? operation : operation.parameters ?? [];
      if (!Array.isArray(params)) continue;
      for (const param of params) {
        if (!Object.hasOwn(param, 'x-accepts')) continue;
        seen += 1;
        const at = `${method.toUpperCase()} ${path} ${param.in}:${param.name}`;
        const accepts = param['x-accepts'];
        if (param.in !== 'query') wrong.push(`${at}: x-accepts outside a query parameter`);
        if (!accepts || typeof accepts !== 'object' || Array.isArray(accepts)) {
          wrong.push(`${at}: x-accepts is no schema object`);
          continue;
        }
        if (!constrains(param.schema) || JSON.stringify(param.schema) === JSON.stringify(accepts)) {
          wrong.push(`${at}: the schema beside x-accepts documents nothing more than it`);
          continue;
        }
        /** @type {import('ajv').ValidateFunction} */
        let check;
        try {
          check = ajv.compile(rebase(accepts));
        } catch (err) {
          wrong.push(`${at}: x-accepts does not compile: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        if (isArraySchema(root, param.schema) && !isArraySchema(root, accepts)) {
          wrong.push(`${at}: schema is an array, x-accepts is not - the comma split commaListsOf() reads from schema would fail it`);
          continue;
        }
        // A boundary probe built from one relaxed keyword (the minLength/
        // maxLength filler, the array-items filler) only proves a real
        // contract break when the probe itself still satisfies every other
        // keyword `schema` carries - e.g. a `pattern` beside `minLength`
        // the filler ignores (#3039). schemaCheck rules those probes out
        // before `check` gets a chance to reject them for the wrong reason.
        const schemaCheck = ajv.compile(rebase(param.schema));
        for (const value of documentedValues(param.schema)) {
          if (!schemaCheck(structuredClone(value))) continue;
          if (!check(structuredClone(value))) wrong.push(`${at}: x-accepts refuses the documented ${JSON.stringify(value)}`);
        }
      }
    }
  }
  return { seen, wrong };
}

test('every x-accepts sits on a query parameter, documents less than its schema and takes every documented value', () => {
  // The check on a synthetic document first: one case per broken contract.
  const synthetic = {
    components: { schemas: { Texts: { type: 'array', items: { type: 'string' } } } },
    paths: {
      '/s/{id}': {
        parameters: [{ in: 'path', name: 'id', schema: { type: 'integer', minimum: 1 }, 'x-accepts': { type: 'string' } }],
        get: {
          parameters: [
            { in: 'query', name: 'good', schema: { type: 'integer', enum: [5, 8], default: 5 }, 'x-accepts': { type: 'string' } },
            { in: 'query', name: 'list', schema: { type: 'array', items: { type: 'string', enum: ['a'] } }, 'x-accepts': { type: 'array', items: { type: 'string' } } },
            { in: 'query', name: 'bare', schema: { type: 'string' }, 'x-accepts': { type: 'string' } },
            { in: 'query', name: 'same', schema: { type: 'string', maxLength: 3 }, 'x-accepts': { type: 'string', maxLength: 3 } },
            { in: 'query', name: 'text', schema: { type: 'string', enum: ['a'] }, 'x-accepts': 'string' },
            { in: 'query', name: 'broken', schema: { type: 'string', enum: ['a'] }, 'x-accepts': { type: 'strnig' } },
            { in: 'query', name: 'narrow', schema: { type: 'string', enum: ['all', 'household'] }, 'x-accepts': { type: 'string', maxLength: 3 } },
            { in: 'query', name: 'items', schema: { type: 'array', items: { type: 'string', enum: ['open', 'x'] } }, 'x-accepts': { type: 'array', items: { type: 'string', minLength: 2 } } },
            { in: 'query', name: 'bound', schema: { type: 'integer', minimum: 1, maximum: 100 }, 'x-accepts': { type: 'integer', minimum: 10 } },
            { in: 'query', name: 'arrayMismatch', schema: { type: 'array', items: { type: 'string', enum: ['a'] } }, 'x-accepts': { type: 'string' } },
            { in: 'query', name: 'lenient', schema: { type: 'string', enum: ['a'] }, 'x-accepts': { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] } },
            // #3039: a relaxation that drops only minLength still leaves the
            // pattern in place - the length filler ('aa') never satisfies
            // it, so it is not a real documented value and must not be probed
            // (schemaCheck below rules it out before check() ever runs). The
            // x-accepts here keeps the same pattern (only minLength is
            // dropped) so the case actually depends on schemaCheck: without
            // it, 'aa' would reach check() and be refused by x-accepts'
            // own pattern too, flagging a finding that isn't real.
            { in: 'query', name: 'patterned', schema: { type: 'string', minLength: 2, pattern: '^[A-Z]+$' }, 'x-accepts': { type: 'string', pattern: '^[A-Z]+$' } },
            // #3039 follow-up: the array-items filler now reads the items
            // schema's own documented bound first - an integer items schema
            // fills with its minimum ('1'), not the string 'a', so a
            // narrower x-accepts on the items themselves is still caught.
            {
              in: 'query',
              name: 'arrayIntMismatch',
              schema: { type: 'array', items: { type: 'integer', minimum: 1 }, maxItems: 2 },
              'x-accepts': { type: 'array', items: { type: 'integer', minimum: 5 }, maxItems: 2 },
            },
            // #3039: x-accepts naming the array via a local $ref (resolved
            // to an array schema) must count as accepting arrays, same as
            // naming `type: array` inline.
            { in: 'query', name: 'refArray', schema: { type: 'array', items: { type: 'string', enum: ['a'] } }, 'x-accepts': { $ref: '#/components/schemas/Texts' } },
            // #3039: an unconstrained x-accepts ({} - no type keyword at
            // all) admits anything, arrays included, same as above.
            { in: 'query', name: 'openAccepts', schema: { type: 'array', items: { type: 'string', enum: ['a'] } }, 'x-accepts': {} },
          ],
        },
      },
    },
  };
  const probe = xAcceptsFindings(synthetic);
  assert.equal(probe.seen, 16);
  assert.deepEqual(probe.wrong.map((line) => line.replace(/does not compile: .*/, 'does not compile')), [
    'PARAMETERS /s/{id} path:id: x-accepts outside a query parameter',
    'GET /s/{id} query:bare: the schema beside x-accepts documents nothing more than it',
    'GET /s/{id} query:same: the schema beside x-accepts documents nothing more than it',
    'GET /s/{id} query:text: x-accepts is no schema object',
    'GET /s/{id} query:broken: x-accepts does not compile',
    'GET /s/{id} query:narrow: x-accepts refuses the documented "household"',
    'GET /s/{id} query:items: x-accepts refuses the documented ["x"]',
    'GET /s/{id} query:bound: x-accepts refuses the documented "1"',
    "GET /s/{id} query:arrayMismatch: schema is an array, x-accepts is not - the comma split commaListsOf() reads from schema would fail it",
    'GET /s/{id} query:arrayIntMismatch: x-accepts refuses the documented ["1","1"]',
  ]);

  const real = xAcceptsFindings(spec);
  assert.ok(real.seen >= 31, `only ${real.seen} x-accepts read`);
  assert.deepEqual(real.wrong, [], 'these x-accepts break their contract');
});

test('no schema carries the OpenAPI 3.0 keywords nullable or example', () => {
  /** @type {string[]} */
  const found = [];
  walkSpec((key, _child, where) => {
    // `example` beside `schema` on a media type or parameter is valid OpenAPI;
    // only the schema keyword is meant, so only keys inside a schema count,
    // and a property that happens to be named so is no keyword.
    if ((key === 'nullable' || key === 'example') && /\/(schema|schemas\/[^/]+)(\/|$)/.test(where)
      && !where.endsWith('/properties')) {
      found.push(`${where}/${key}`);
    }
  });
  assert.deepEqual(found, [], 'use a type list with "null" instead of nullable, and examples: [...] instead of example');
});

// Request bodies may be 7 MB, and Ajv runs every `pattern` on the raw string
// before any handler sees it. A pattern that backtracks super-linearly (two
// `\s*` around an optional group, nested quantifiers) blocks the single
// event loop for seconds on one request (#2810: 40,000 spaces + "x" took
// 2.5 s). Each probe is 50,000 characters: a linear pattern answers in well
// under 10 ms even on a slow runner, a quadratic one needs seconds. The
// 250 ms budget sits between the two with a margin of more than 25x on both
// sides, so CI noise cannot flip it.
const REDOS_BUDGET_MS = 250;
const REDOS_LENGTH = 50_000;
const REDOS_PROBES = [[' ', 'x'], ['\t', 'x'], ['0', 'x'], ['a', '!'], ['-', 'x'], ['#', 'x'], ['0-', 'x'], ['01-02 ', 'x']]
  .flatMap(([unit, odd]) => {
    const run = unit.repeat(Math.ceil(REDOS_LENGTH / unit.length)).slice(0, REDOS_LENGTH);
    return [run + odd, odd + run];
  });

test('no pattern of the document backtracks super-linearly on long input', () => {
  /** @type {{ pattern: string, where: string }[]} */
  const patterns = [];
  walkSpec((key, child, where) => {
    // A property named `pattern` is an object; the keyword is a string.
    if (key === 'pattern' && typeof child === 'string' && !where.endsWith('/properties')) {
      patterns.push({ pattern: child, where: `${where}/pattern` });
    }
  });
  assert.ok(patterns.length >= 30, `only ${patterns.length} patterns read`);

  /** @type {string[]} */
  const slow = [];
  for (const { pattern, where } of patterns) {
    // Ajv compiles `pattern` with the `u` flag (option unicodeRegExp, on by default).
    const re = new RegExp(pattern, 'u');
    for (const probe of REDOS_PROBES) {
      const start = process.hrtime.bigint();
      re.test(probe);
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      if (ms > REDOS_BUDGET_MS) {
        slow.push(`${where} ${JSON.stringify(pattern)}: ${ms.toFixed(0)} ms on ${JSON.stringify(probe.slice(0, 8))}... (${probe.length} chars)`);
        break;
      }
    }
  }
  assert.deepEqual(slow, [], `these patterns take longer than ${REDOS_BUDGET_MS} ms on a ${REDOS_LENGTH}-character probe`);
});
