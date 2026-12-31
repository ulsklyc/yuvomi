/**
 * Tests: Regeln ueber den ganzen Baum (JavaScript und TypeScript).
 *
 * Hier steht nur, was keine einzelne Datei zeigt: die Aussage entsteht erst aus
 * allen Dateien zusammen oder aus einer Datei und einer Tabelle anderswo. Was
 * eine Datei allein verraet, ist eine Lint-Regel (scripts/oxlint-rules/); was
 * sich fahren laesst, ein Verhaltenstest.
 *
 * Jede Regel nennt eine Mindestzahl gepruefter Stellen, damit ein Muster, das
 * nicht mehr greift, rot wird, und wurde mit einem Mutanten rot gesehen
 * (docs/test-suites.md, "Text-Leser-Inventar", `stays:tree-rule`).
 *
 * Ausfuehren: npm run test:tree-rules-js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parse } from 'acorn';
import { appSourceAsJs, appSources } from './app-sources.js';
import { useLivePublic } from './live-public-loader.js';
import { withStage } from './overview-harness/stage.js';
import { readFileSync } from './read-source.js';

useLivePublic();

// Seit #1607 fuehrt eine unbekannte Adresse auf ihren naechsten Vorfahren, mit
// Hinweis. Ein totes Ziel im eigenen Code faellt damit auf - vorher landete es
// still auf der Uebersicht (`/health/medications` war so eines, die Route heisst
// `/health/meds`).
test('jedes woertliche navigate()-Ziel in public/ ist eine Route', async () => {
  const routes = new Set(await withStage({}, async () => (await import('../public/shell/router/routes.ts')).allRoutes().map((r) => r.path)));
  const targets = appSources().flatMap((file) => [...readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8')
    .matchAll(/navigate\(\s*['"`](\/[^'"`?#$]*)/g)].map((m) => ({ file, path: m[1] })));
  assert.ok(targets.length > 30, `zu wenige Ziele gelesen (${targets.length}) - das Muster greift nicht mehr`);
  assert.deepEqual(targets.filter(({ path }) => !routes.has(path)), [], 'navigate() auf eine Adresse, die es nicht gibt');
});

// A push message carries its address to a device that may not even have the page open. An address
// without a route lands on the nearest ancestor, and the message is about something else.
test('every address a push message names is a route', async () => {
  const routes = new Set(await withStage({}, async () => (await import('../public/shell/router/routes.ts')).allRoutes().map((r) => r.path)));
  const root = fileURLToPath(new URL('../server/services/', import.meta.url));
  const targets = appSources({ root }).flatMap((file) => [...readFileSync(join(root, file), 'utf8')
    .matchAll(/\burl:\s*['"`](\/[^'"`?#$]*)/g)].map((m) => ({ file, path: m[1] })));
  assert.ok(targets.length >= 21, `only ${targets.length} addresses read - the pattern no longer finds them`);
  assert.deepEqual(targets.filter(({ path }) => !routes.has(path)), [], 'an address no route answers');
});

// D1 (#3391): every amount field of the shared block is validated at the field and read through the
// shared parser. The dialog and its save path are often two files, so no file shows this alone.
// Number fields and hand-written separator swaps are MONEY-NUMBER and DECIMAL-SWAP (lint).
// `amountInput` is the lit twin the subscription settings keep (subscriptions/dialogs/settings.ts).
const AMOUNT_BUILDERS = /^(?:amountAttrs|amountFieldHtml|amountInputAttrs|amountInput)$/;
const AMOUNT_PARSERS = /^(?:parseAmountInput|toAmountDecimalString|decimalString|amountInputToCents)$/;
const AMOUNT_VALIDATORS = /^(?:amountFieldError|rejectAmount|rejectSplitAmounts?|amountInputProblem)$/;

/** @param {any} node @param {(node: any) => void} visit */
function walk(node, visit) {
  if (typeof node?.type === 'string') visit(node);
  for (const child of Object.values(node)) if (child && typeof child === 'object') walk(child, visit);
}

/** What a source file says about amounts, read from its syntax tree (comments and strings are no calls). @param {string} file */
function amountFacts(file) {
  const code = appSourceAsJs(file);
  const facts = { file, builds: false, parses: false, validates: false, fields: /** @type {string[]} */ ([]), reads: /** @type {string[]} */ ([]) };
  walk(parse(code, { ecmaVersion: 'latest', sourceType: 'module' }), (/** @type {any} */ node) => {
    if (node.type === 'TemplateLiteral') {
      node.expressions.forEach((/** @type {any} */ e, /** @type {number} */ i) => {
        if (!AMOUNT_BUILDERS.test(e.callee?.name)) return;
        const field = node.quasis[i].value.raw.match(/\b(id|name)="([^"]+)"[^<>]*$/);
        if (field) facts.fields.push(field[1] === 'id' ? `#${field[2]}` : `.${field[2]}.value`);
      });
    }
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') return;
    const { name } = node.callee;
    if (AMOUNT_BUILDERS.test(name)) facts.builds = true;
    if (AMOUNT_PARSERS.test(name)) facts.parses = true;
    if (AMOUNT_VALIDATORS.test(name)) facts.validates = true;
    if (name === 'amountFieldHtml') {
      const id = node.arguments[0]?.properties?.find((/** @type {any} */ p) => p.key?.name === 'id')?.value.value;
      if (id) facts.fields.push(`#${id}`);
    }
    if (/^(?:Number|parseFloat|parseInt)$/.test(name)) facts.reads.push(code.slice(node.start, node.end));
  });
  return facts;
}

test('every amount field of public/ is validated and read through the shared amount parser', () => {
  const files = appSources().filter((f) => !/^utils\/amount-(?:field|attrs)\./.test(f)).map(amountFacts);
  const builders = files.filter((f) => f.builds);
  assert.ok(builders.length >= 10, `only ${builders.length} files with an amount field found - the builders were renamed or the scan lost them`);
  const missing = builders.flatMap((builder) => {
    // The file itself and its save path: `item-form.ts` or `subscription.ts` next to `*-save.ts`.
    const save = builder.file.replace(/(?:-form)?\.(?:js|ts)$/, '-save.');
    const group = files.filter((f) => f === builder || f.file.startsWith(save));
    return [
      !group.some((f) => f.parses) && `${builder.file}: no parseAmountInput()/toAmountDecimalString()/amountInputToCents()`,
      !group.some((f) => f.validates) && `${builder.file}: no amountFieldError()/amountInputProblem()`,
      ...group.flatMap((f) => f.reads.filter((read) => builder.fields.some((field) => read.includes(field)))
        .map((read) => `${f.file}: amount field read as a number: ${read}`)),
    ].filter(Boolean);
  });
  assert.deepEqual(missing, [], 'an amount field without the D1 save path (public/utils/amount-field.ts)');
});
