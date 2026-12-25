#!/usr/bin/env node
/**
 * Module: oxlint pattern rules, one rule key per tag
 * Purpose: Writes the pattern rules of .oxlintrc.json: the `yv` plugin entry in `jsPlugins`, the
 *          `yv/*` keys of `rules` (the tags that hold in every linted file) and all `overrides`.
 *          Every tag (the prefix of a message before the colon, e.g. TX-DRIVER) is a rule of its
 *          own, `yv/<tag in lower case>`; scripts/oxlint-tags.mjs registers each name in RULES
 *          below as oxlint-plugin-eslint's no-restricted-syntax. A tag holds where its rule is
 *          on: in every file (`on: null`, top-level `rules`), under server/ (`on: SERVER`) or in
 *          the files of an area (SYNC-ONLY, DB-SINGLETON: `on: <patterns>`); an exception is an
 *          override that switches named rules `off` for its files. The baseline key stays
 *          `oxlint/no-restricted-syntax/<TAG>` (scripts/check-lint-baseline.ts, oxlintRule()).
 * Names:   plugin `yv` (no reserved oxlint plugin name); a rule is the tag in lower case, or the
 *          tag plus `-<part>` when one tag needs two scopes (PUSH-SEND: push-send-user for
 *          sendPushToUser, push-send-web for web-push). Every message of a rule starts with its tag.
 * New tag: selectors + message here, one RULES entry (rule, tag, on, selectors), its exceptions in
 *          exceptions(), a fixture under test/fixtures/lint/ with a test in test/test-lint-baseline.js,
 *          then run this script; a hard tag goes into HARD of check-lint-baseline.ts as well.
 * WHY: oxlint replaces the options of a rule whole per override, and the later override wins.
 *      With one rule for all patterns every override carried the whole selector list (2,154
 *      lines of .oxlintrc.json for 14 overrides); with one rule per tag an override names only
 *      the rules it switches. Loading oxlint-plugin-eslint once per alias does not work: oxlint
 *      1.93 loads a plugin file once and keeps only its first alias (measured 1 Dec 2026,
 *      "Plugin '<second alias>' not found"), hence the one local plugin with many rule names.
 *      The push senders are read from the dependency-cruiser rule `push-service-importers`,
 *      so a new sender is named in one place (.dependency-cruiser.mjs, with its reason) and
 *      this script carries it into the lint exceptions.
 * Run: node scripts/generate-oxlint-overrides.mjs           (rewrites .oxlintrc.json)
 *      node scripts/generate-oxlint-overrides.mjs --check   (exit 1 if the file would change)
 *      --root <dir> reads and writes in <dir> instead of the repository (tests).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PLUGIN = 'yv';
const PLUGIN_SPECIFIER = './scripts/oxlint-tags.mjs';
const SERVER = ['server/**'];
const PUSH_SERVICE = 'server/services/push.js';
const CHANNEL_DELIVERY = 'server/services/channel-delivery.js';

// The rules for every linted file (app, scripts, tests). Their selectors moved here from the
// hand-written base rule of .oxlintrc.json when every tag got a rule key of its own.
const HTML_STRING_WRITE = "HTML-STRING-WRITE: no innerHTML/outerHTML assignment; use insertAdjacentHTML or the DOM API, user data through esc().";
const UTC_DAY_KEY = "UTC-DAY-KEY: toISOString().slice(0, 10) is the UTC day, not the household's; use the helpers in server/utils/timezone.js.";
const LOG_PLUS_500 = "LOG-PLUS-500: a catch block answers 500 itself; pass the error on to the central error handler.";
const TX_ASYNC_FN = "TX-ASYNC-FN: db.transaction() and withTx() need a synchronous function; both throw on a returned promise and roll back, and code after the first await runs outside the transaction.";
const TX_AWAIT_INSIDE = "TX-AWAIT-INSIDE: an await inside a db.transaction() or withTx() body runs after the commit.";
const TX_MANUAL = "TX-MANUAL: manual BEGIN/COMMIT/ROLLBACK; use withTx() from server/db/tx.ts, which also runs on node:sqlite and nests as a savepoint.";
const ERROR_TEXT = "ERROR-TEXT: the text of an exception goes into a response; answer with a fixed English sentence plus `reason`; let an unexpected error reach the central error handler, or throw an HttpError for a 4xx the client may read.";
const ERROR_TEXT_2 = "ERROR-TEXT: inside a catch block the text of a caught value goes into a response; answer with a fixed English sentence plus `reason`; let an unexpected error reach the central error handler, or throw an HttpError for a 4xx the client may read.";
const ERROR_TEXT_3 = "ERROR-TEXT: the text of an exception is read into a variable where a response is sent; log the error itself, and answer with a fixed English sentence plus `reason`; let an unexpected error reach the central error handler, or throw an HttpError for a 4xx the client may read.";
const HTML_SELECTORS = [
  { selector: "AssignmentExpression[left.type='MemberExpression'][left.property.name=/^(innerHTML|outerHTML)$/]", message: HTML_STRING_WRITE },
  { selector: "AssignmentExpression[left.type='MemberExpression'][left.property.value=/^(innerHTML|outerHTML)$/]", message: HTML_STRING_WRITE },
  { selector: "AssignmentExpression[left.type='MemberExpression'][left.property.type='TemplateLiteral'][left.property.expressions.length=0][left.property.quasis.0.value.cooked=/^(innerHTML|outerHTML)$/]", message: HTML_STRING_WRITE },
];
const UTC_SELECTORS = [
  { selector: "CallExpression[callee.property.name=/^(slice|substring|substr)$/][callee.object.type='CallExpression'][callee.object.callee.property.name='toISOString'][arguments.0.value=0][arguments.1.value=10]", message: UTC_DAY_KEY },
];
const LOG_500_SELECTORS = [
  { selector: "CatchClause CallExpression[callee.property.name='status'][arguments.0.value=500]", message: LOG_PLUS_500 },
];
const TX_ASYNC_SELECTORS = [
  { selector: "CallExpression:matches([callee.property.name='transaction'], [callee.name='withTx'], [callee.property.name='withTx']) > :function[async=true]", message: TX_ASYNC_FN },
];
const TX_AWAIT_SELECTORS = [
  { selector: "CallExpression:matches([callee.property.name='transaction'], [callee.name='withTx'], [callee.property.name='withTx']) > :function:not([async=true]) AwaitExpression", message: TX_AWAIT_INSIDE },
];
const TX_MANUAL_SELECTORS = [
  { selector: "CallExpression[callee.property.name='exec'][arguments.0.value=/^\\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i]", message: TX_MANUAL },
  { selector: "CallExpression[callee.property.name='exec'][arguments.0.type='TemplateLiteral'][arguments.0.quasis.0.value.raw=/^\\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i]", message: TX_MANUAL },
  { selector: "CallExpression[callee.property.name='prepare']:matches([arguments.0.value=/^\\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i], [arguments.0.type='TemplateLiteral'][arguments.0.quasis.0.value.raw=/^\\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/i])", message: TX_MANUAL },
];
const ERROR_TEXT_SELECTORS = [
  { selector: ":matches(CallExpression, NewExpression):matches([callee.property.name=/^(json|send|end)$/], [arguments.0.name='res']) :matches(MemberExpression:matches([property.name=/^(message|stack)$/], [property.value=/^(message|stack)$/]):matches([object.name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/], [object.type='MemberExpression'][object.property.name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/]):not(BinaryExpression[operator=/^[!=]==?$/] > *):not(BinaryExpression[operator=/^[!=]==?$/] > ChainExpression > *), :matches(CallExpression, NewExpression):matches([callee.name='String'], [callee.property.name='String'])[arguments.0.name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/], CallExpression[callee.property.name='toString'][callee.object.name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/], TemplateLiteral > Identifier[name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/])", message: ERROR_TEXT },
  { selector: "CatchClause :matches(CallExpression, NewExpression):matches([callee.property.name=/^(json|send|end)$/], [arguments.0.name='res']) MemberExpression:matches([property.name=/^(message|stack)$/], [property.value=/^(message|stack)$/])[object.type='Identifier']:not([object.name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/]):not(BinaryExpression[operator=/^[!=]==?$/] > *):not(BinaryExpression[operator=/^[!=]==?$/] > ChainExpression > *)", message: ERROR_TEXT_2 },
  { selector: ":matches(:matches(:matches(VariableDeclarator, AssignmentExpression, AssignmentPattern), :matches(VariableDeclarator, AssignmentExpression, AssignmentPattern) > *, :matches(VariableDeclarator, AssignmentExpression, AssignmentPattern) > * > *, :matches(VariableDeclarator, AssignmentExpression, AssignmentPattern) > * > * > *, :matches(VariableDeclarator, AssignmentExpression, AssignmentPattern) > * > * > * > *, :matches(VariableDeclarator, AssignmentExpression, AssignmentPattern) > * > * > * > * > *, :matches(VariableDeclarator, AssignmentExpression, AssignmentPattern) > * > * > * > * > * > *, :matches(VariableDeclarator, AssignmentExpression, AssignmentPattern) > * > * > * > * > * > * > *, :matches(VariableDeclarator, AssignmentExpression, AssignmentPattern) > * > * > * > * > * > * > * > *, :matches(VariableDeclarator, AssignmentExpression, AssignmentPattern) > * > * > * > * > * > * > * > * > *, :matches(VariableDeclarator, AssignmentExpression, AssignmentPattern) > * > * > * > * > * > * > * > * > * > *, :matches(VariableDeclarator, AssignmentExpression, AssignmentPattern) > * > * > * > * > * > * > * > * > * > * > *) > :matches(MemberExpression:matches([property.name=/^(message|stack)$/], [property.value=/^(message|stack)$/]):matches([object.name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/], [object.type='MemberExpression'][object.property.name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/]):not(BinaryExpression[operator=/^[!=]==?$/] > *):not(BinaryExpression[operator=/^[!=]==?$/] > ChainExpression > *), :matches(CallExpression, NewExpression):matches([callee.name='String'], [callee.property.name='String'])[arguments.0.name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/], CallExpression[callee.property.name='toString'][callee.object.name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/], TemplateLiteral > Identifier[name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/]):not(:matches(CallExpression, NewExpression):matches([callee.property.name=/^(json|send|end)$/], [arguments.0.name='res']) *):not(CallExpression[callee.object.name=/^(log|logger|console)$/] *), VariableDeclarator[init.name=/^([\\w$]*[eE]rr(or)?|e|ex|exc|cause|failure)$/] > ObjectPattern > Property[key.name=/^(message|stack)$/]):matches(:function:has(:matches(CallExpression, NewExpression):matches([callee.property.name=/^(json|send|end)$/][arguments.length>0], [arguments.0.name='res'][arguments.length>1])) *, Program:has(:matches(CallExpression, NewExpression):matches([callee.property.name=/^(json|send|end)$/][arguments.length>0], [arguments.0.name='res'][arguments.length>1])) *:not(:function *))", message: ERROR_TEXT_3 },
];

const CHANNEL = 'CHANNEL-SEND: a channel provider is called only in server/services/channel-delivery.js; send through sendToChannel() from a file that dependency-cruiser lets import it.';
const PUSH = 'PUSH-SEND: a Web Push is sent only by the files .dependency-cruiser.mjs names in push-service-importers, each with its recipient check; add the new sender there with its reason.';
const WEBPUSH = 'PUSH-SEND: web-push is called only in server/services/push.js, which checks isActiveAccount first.';

// Phase 2, B5: the SQL visibility rules and the module verdict have one home,
// server/authorize/ (index.ts is its only door). These selectors find them spelled again
// elsewhere. RIGHTS-SQL is a list of exceptions (lint-baseline-reasons.json: a write,
// never a read); RIGHTS-MODULE is hard. Neither sees a computed key
// (`modules[name] === 'none'`), a module level read into a variable first, or SQL assembled
// from pieces that split `visibility` from its value; these are left to review and to
// test:visibility-matrix.
// Phase 2, B8c: RIGHTS-ROW finds a visibility level compared with a string literal in
// JavaScript (`row.visibility === 'all'`), the read rule B8b moved into server/authorize/.
// Like RIGHTS-SQL it is a list of exceptions: a write filter or data upkeep, never a read
// rule, stands in lint-baseline-reasons.json with its reason. Its operand is a member
// `.visibility` (dot, `['visibility']`, optional chain, behind a call) or a variable named
// `visibility`; seen: ===, !==, ==, != in both orders, a `case` literal of a switch on it,
// `[<literal>, ...].includes(it)`, and the level as one side of a `||`, `&&` or `??`
// (`(row.visibility ?? 'private') !== 'private'`). Blind: a level under another name (`level`, `vis`, a
// destructured alias), a template literal or a constant as the other side, a named list
// (`VISIBILITIES.includes`, `new Set([...]).has`), indexOf, some(), a regex, a level passed through a call first (`String(row.visibility)`,
// `row.visibility.toLowerCase()`), a list whose first element is no literal, a lookup table keyed by the
// level (`MAP[row.visibility]`), a comparison in SQL (that is RIGHTS-SQL's).
const RIGHTS_SQL = 'RIGHTS-SQL: a visibility or scope literal in SQL outside server/authorize/; ask visibleWhere()/filterVisible() or a named rule of server/authorize/index.ts. A write, never a read, stands in lint-baseline-reasons.json with its reason.';
const RIGHTS_MODULE = "RIGHTS-MODULE: a module level compared with 'none' outside server/authorize/; ask authorize(actor, 'read' | 'write' | 'receive', { module }).";
const RIGHTS_ROW = 'RIGHTS-ROW: a visibility level compared in JavaScript outside server/authorize/; ask rowVisible(), householdVisible() or a named rule of server/authorize/index.ts. A write filter or data upkeep, never a read rule, stands in lint-baseline-reasons.json with its reason.';
/**
 * The ways `<path>` holds a visibility level: row.visibility, row['visibility'],
 * row?.visibility, row?.['visibility'] (a ChainExpression around the member), `visibility`.
 * A computed key held in a variable (`row[visibility]`) is not one.
 * @param {string} path
 */
const levelForms = (path) => [
  `[${path}.type='MemberExpression'][${path}.computed=false][${path}.property.name='visibility']`,
  `[${path}.type='MemberExpression'][${path}.property.value='visibility']`,
  `[${path}.type='Identifier'][${path}.name='visibility']`,
  `[${path}.type='ChainExpression'][${path}.expression.computed=false][${path}.expression.property.name='visibility']`,
  `[${path}.type='ChainExpression'][${path}.expression.property.value='visibility']`,
];
// One level of ||, && or ?? around it counts as well: (row.visibility ?? 'private'),
// (visibility || existing.visibility).
/** @param {string} path */
const visibilityAt = (path) => `:matches(${[
  ...levelForms(path),
  ...['left', 'right'].flatMap((side) => levelForms(`${path}.${side}`)
    .map((form) => `[${path}.type='LogicalExpression']${form}`)),
].join(', ')})`;
// A string literal (the regex passes only strings: null, undefined, numbers stay silent).
/** @param {string} path */
const levelAt = (path) => `[${path}.type='Literal'][${path}.value=/./]`;
const looseOrStrict = '[operator=/^[!=]==?$/]';
// Case-insensitive (the `i` flag passes the esquery bridge, measured 13 Nov 2026).
// `\b` stands before `scope` only: it keeps `access_scope` out of reach, while a compound
// visibility column (`default_visibility`) stays in. Matches bare
// (`scope = 'household'`) and qualified (`nc.scope = 'household'`, `${alias}.scope`).
// SQLite also compares with `==`, `IS`, `IS NOT` and `IS [NOT] DISTINCT FROM` (#3480). The
// IS forms count only before a string literal, so `IS NULL`, `IS NOT NULL` and `IS ?` stay silent.
const sqlVisibility = "/(visibility|\\bscope)\\s*((==?|<>|!=|(NOT\\s+)?IN)\\s*('|\\()|IS(\\s+NOT)?(\\s+DISTINCT\\s+FROM)?\\s*')/i";
const RIGHTS_SELECTORS = [
  // `... t.visibility = 'all' ...`, `scope = 'household'`, `${alias}.visibility IN ('a', 'b')`, `not in (`, also over a line break
  { selector: `TemplateElement[value.raw=${sqlVisibility}]`, message: RIGHTS_SQL },
  // "... q.visibility <> 'private'", "... nc.scope <> 'personal'"
  { selector: `Literal[value=${sqlVisibility}]`, message: RIGHTS_SQL },
  // perms.modules.health === 'none', resolve(u).modules.tasks != 'none'
  { selector: "BinaryExpression[operator=/^[!=]==?$/][left.type='MemberExpression'][left.object.type='MemberExpression'][left.object.property.name='modules'][right.value='none']", message: RIGHTS_MODULE },
  // 'none' === perms.modules.notes
  { selector: "BinaryExpression[operator=/^[!=]==?$/][right.type='MemberExpression'][right.object.type='MemberExpression'][right.object.property.name='modules'][left.value='none']", message: RIGHTS_MODULE },
  // row.visibility === 'all', row?.visibility != 'family', visibility !== 'restricted'
  { selector: `BinaryExpression${looseOrStrict}${levelAt('right')}${visibilityAt('left')}`, message: RIGHTS_ROW },
  // 'all' === row.visibility
  { selector: `BinaryExpression${looseOrStrict}${levelAt('left')}${visibilityAt('right')}`, message: RIGHTS_ROW },
  // switch (row.visibility) { case 'all': ... } - one finding per literal case
  { selector: `SwitchStatement${visibilityAt('discriminant')} > SwitchCase${levelAt('test')}`, message: RIGHTS_ROW },
  // ['all', 'family'].includes(row.visibility)
  { selector: `CallExpression[callee.type='MemberExpression'][callee.property.name='includes'][callee.object.type='ArrayExpression']${levelAt('callee.object.elements.0')}${visibilityAt('arguments.0')}`, message: RIGHTS_ROW },
];
// Refs #2810 (follow-up 5a): SQL-IN-LIST finds a list built with one SQL placeholder per
// value: `ids.map(() => '?')`, `() => '(?, ?)'` for multi-row VALUES, `(_v, i) => `@f${i}``
// for named ones, either branch of a conditional, a `return '?'` in a function passed to
// map/flatMap/from, `.fill('?')`, `'?, '.repeat(n)` and `.join('?')`. SQLite takes at most
// 32766 host parameters per statement, so such a list breaks with "too many SQL variables"
// (a 500) at that length, and every length is a new statement text. A value list goes in as
// one parameter: sqlInList() from server/utils/sql-in-list.ts (json_each). A fixed column
// list (`VALUES (${COLUMNS.map(() => '?')})`) is no value list and stands in
// lint-baseline-reasons.json with its reason. Blind: a placeholder string held in a variable
// first (`const q = '?'; ids.map(() => q)`), a loop that pushes '?', a function declared
// elsewhere and passed by name, string concatenation in a reduce; left to review.
const SQL_LIST = 'SQL-IN-LIST: one SQL placeholder per value breaks at 32766 host parameters with a 500; pass the list as one parameter with sqlInList() (server/utils/sql-in-list.ts). A fixed column list stands in lint-baseline-reasons.json with its reason.';
// Only placeholders, commas, blanks and parentheses, at least one `?`: '?', '(?, ?)', '?,'.
const marks = '/^[\\s(]*\\?[\\s?,()]*$/';
// A named placeholder in front of the index: `@f${i}`, `:d${i}`, `$${i}`.
const named = '/^[\\s(]*[@:$][A-Za-z_]*$/';
const SQL_LIST_SELECTORS = [
  // ids.map(() => '?'), rows.map(() => '(?, ?, ?)')
  { selector: `ArrowFunctionExpression[body.type='Literal'][body.value=${marks}]`, message: SQL_LIST },
  // ids.map(() => `?`)
  { selector: `ArrowFunctionExpression[body.type='TemplateLiteral'][body.expressions.length=0][body.quasis.0.value.raw=${marks}]`, message: SQL_LIST },
  // ids.map((_v, i) => `@f${i}`)
  { selector: `ArrowFunctionExpression[body.type='TemplateLiteral'][body.expressions.length>0][body.quasis.0.value.raw=${named}]`, message: SQL_LIST },
  // ids.map((_, i) => (named ? `@${named}${i}` : '?'))
  { selector: `ArrowFunctionExpression[body.type='ConditionalExpression']:matches([body.consequent.value=${marks}], [body.alternate.value=${marks}], [body.consequent.quasis.0.value.raw=${named}], [body.alternate.quasis.0.value.raw=${named}])`, message: SQL_LIST },
  // ids.map(function () { return '?'; })
  { selector: `CallExpression[callee.property.name=/^(map|flatMap|from)$/] > FunctionExpression ReturnStatement[argument.value=${marks}]`, message: SQL_LIST },
  // Array(n).fill('?'), '?, '.repeat(n), Array(n + 1).join('?')
  { selector: `CallExpression[callee.property.name='fill'][arguments.0.value=${marks}]`, message: SQL_LIST },
  { selector: `CallExpression[callee.property.name='repeat'][callee.object.value=${marks}]`, message: SQL_LIST },
  { selector: `CallExpression[callee.property.name='join'][arguments.0.value=${marks}]`, message: SQL_LIST },
];
// Phase 2, F6d (hard): TX-DRIVER finds a call of a method named `transaction` in the server:
// the driver's `conn.transaction(fn)` (which builds the function and runs nothing without the
// second call), `.immediate()` and friends behind it, and the old facade `db.transaction(fn)`.
// A transaction is withTx(db, fn) from server/db/tx.ts, one way for both SQLite drivers.
// test/ is outside the rule (tests use the driver on purpose). Blind: a computed key
// (`conn['transaction']`), the method under another name (`const t = conn.transaction`
// is a member read, not a call, and its later call `t(fn)` names no `transaction`).
const TX_DRIVER = 'TX-DRIVER: a transaction is withTx(db, fn) from server/db/tx.ts, one way for both SQLite drivers, without the second call that conn.transaction(fn) needs and that runs nothing when it is forgotten.';
const TX_DRIVER_SELECTOR = { selector: "CallExpression[callee.type='MemberExpression'][callee.computed=false][callee.property.name='transaction']", message: TX_DRIVER };
// #2956 (hard): DOC-CONTENT keeps the content of a document row fixed once it is created.
// The calendar's attachment copies reuse a read buffer and staged files across planning
// rounds (runWithAttachmentClonePlan in server/routes/calendar/crud/core.ts); that holds because
// nothing in the server rewrites storage_key, storage_backend, storage_provider,
// content_data, mime_type or file_size of a family_documents row. The selectors read the SQL
// text of a string or of one template part (also multi-line) and find three forms:
//   - `UPDATE [OR x] [schema.]family_documents [[AS] alias] SET ... <column> =` before any
//     WHERE, the table, schema and column names bare, quoted or bracketed, also a column in a
//     row-value list (`SET (name, storage_key) = (...)`);
//   - an upsert `INSERT [OR x] INTO [schema.]family_documents ... DO UPDATE SET ... <column> =`
//     before any WHERE;
//   - `INSERT OR REPLACE INTO` / `REPLACE INTO` [schema.]family_documents, which replaces a
//     whole row with the same key.
// Silent: another table (also one whose name starts with family_documents), a content column
// in a WHERE clause or on the right of `=`. The migrations stay outside (SCHEMA_HOME).
// Blind, by design of a text rule: the table, schema or column name interpolated
// (`UPDATE ${table}`, `SET ${column} = ?`); SQL split over several strings or template parts
// joined with `+`, `.join()` or an interpolation before the SET clause; SQL built outside a
// string literal (a query builder, a variable holding the column list); a write through a
// view or a trigger; a row deleted and inserted again with its old id (AUTOINCREMENT does not
// hand out an old id by itself, an explicit id can); the file itself changed in storage
// without touching the row.
const DOC_CONTENT = 'DOC-CONTENT: the content of a document row (storage_key, storage_backend, storage_provider, content_data, mime_type, file_size) is fixed once it is created; a new file is a new document row. The calendar attachment copies rely on it (#2956).';
const DOC_Q = '["`\\[]?';
const DOC_QE = '["`\\]]?';
const DOC_TABLE = `(${DOC_Q}\\w+${DOC_QE}\\.)?${DOC_Q}family_documents${DOC_QE}`;
const DOC_COLUMNS = '(storage_key|storage_backend|storage_provider|content_data|mime_type|file_size)';
const DOC_SET_COLUMN = `SET((?!\\bWHERE\\b)[\\s\\S])*?\\b${DOC_COLUMNS}${DOC_QE}(\\s*=|[\\w\\s,"\`\\[\\]]*\\)\\s*=)`;
const DOC_CONTENT_RE = `/UPDATE\\s+(OR\\s+\\w+\\s+)?${DOC_TABLE}(\\s+(AS\\s+)?${DOC_Q}\\w+${DOC_QE})?\\s+${DOC_SET_COLUMN}`
  + `|INSERT\\s+(OR\\s+\\w+\\s+)?INTO\\s+${DOC_TABLE}\\b[\\s\\S]*?\\bDO\\s+UPDATE\\s+${DOC_SET_COLUMN}`
  + `|(INSERT\\s+OR\\s+REPLACE|REPLACE)\\s+INTO\\s+${DOC_TABLE}\\b/i`;
const DOC_CONTENT_SELECTORS = [
  { selector: `Literal[value=${DOC_CONTENT_RE}]`, message: DOC_CONTENT },
  { selector: `TemplateElement[value.raw=${DOC_CONTENT_RE}]`, message: DOC_CONTENT },
];
// F16: HOUSEHOLD-ZONE keeps "today" on the household's time zone. serverTimeZone() reads TZ
// and never sees the setting; householdTimeZone(null) / todayKey(null, ...) skip it on purpose
// and stand only as a default parameter (a pure export stays callable without a connection);
// a fixed IANA zone as a literal cannot be reached by any setting; new Date().toISOString()
// .slice(0, 7) is the UTC month (the day, slice(0, 10), is UTC-DAY-KEY's in every file). Tests
// compute UTC months on purpose, so the rule is the server's. server/utils/timezone.js is
// the home of all three and drops them with the UTC rule. Blind: the zone held in a variable
// first, a null passed through a variable, a zone built from pieces.
const ZONE = 'HOUSEHOLD-ZONE: the household zone is householdTimeZone(db) or todayKey(db) from server/utils/timezone.js; serverTimeZone() reads TZ only, a null skips the setting (a default parameter apart), a fixed zone literal no setting reaches, and new Date().toISOString().slice(0, 7) is the UTC month.';
const ZONE_SELECTORS = [
  { selector: "CallExpression:matches([callee.name='serverTimeZone'], [callee.property.name='serverTimeZone'])", message: ZONE },
  { selector: "CallExpression:matches([callee.name=/^(householdTimeZone|todayKey)$/], [callee.property.name=/^(householdTimeZone|todayKey)$/])[arguments.0.raw='null']:not(AssignmentPattern > CallExpression)", message: ZONE },
  { selector: "CallExpression[callee.property.name=/^(slice|substring|substr)$/][callee.object.type='CallExpression'][callee.object.callee.property.name='toISOString'][callee.object.callee.object.type='NewExpression'][callee.object.callee.object.arguments.length=0][arguments.0.value=0][arguments.1.value=7]", message: ZONE },
  { selector: 'Literal[value=/^(Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\\/[A-Z]/]', message: ZONE },
];
// F16: RRULE-LINE (from test-ics-export.js, #761) keeps the one-prefix rule of an RRULE line
// in server/services/recurrence.js: a template that puts `RRULE:` straight in front of an
// expression has gone through rruleValue()/rruleLine() inside the same template. Silent: rule
// text after the colon (`RRULE:FREQ=YEARLY;BYMONTH=${m}`). Blind: the prefix in a variable,
// string concatenation (`'RRULE:' + x`), a value normalised before and passed in a variable.
const RRULE = 'RRULE-LINE: an RRULE line is built by rruleValue()/rruleLine() from server/services/recurrence.js, which strips a second RRULE: prefix (#761).';
const RRULE_SELECTORS = [
  { selector: "TemplateLiteral:has(TemplateElement[tail=false][value.raw=/RRULE:$/]):not(:has(CallExpression:matches([callee.name=/^rrule(Value|Line)$/], [callee.property.name=/^rrule(Value|Line)$/])))", message: RRULE },
];
// F16: CASE-REASONS (from test-openapi-reasons.js) keeps withCaseReasons() in
// server/openapi/helpers.js: no path module defines its own or imports it from elsewhere.
// Blind: a copy under another name.
const CASE_REASONS = "CASE-REASONS: withCaseReasons() lives once, in server/openapi/helpers.js; import it from '../helpers.js'.";
const CASE_REASONS_SELECTORS = [
  { selector: "FunctionDeclaration[id.name='withCaseReasons']", message: CASE_REASONS },
  { selector: "VariableDeclarator[id.name='withCaseReasons']", message: CASE_REASONS },
  { selector: "ImportDeclaration:not([source.value='../helpers.js']) > ImportSpecifier[imported.name='withCaseReasons']", message: CASE_REASONS },
];
// F16: the server text guards of phase 2 as pattern rules, each named after what it keeps.
// CAL-COLOR-HOME (test-caldav-calendar-meta.js): normalizeCalColor() lives once, in
// server/utils/calendar-meta.js; two copies were why one bug stood in two places.
const CAL_COLOR = 'CAL-COLOR-HOME: normalizeCalColor() lives once, in server/utils/calendar-meta.js; import it.';
const CAL_COLOR_SELECTORS = [
  { selector: "FunctionDeclaration[id.name='normalizeCalColor']", message: CAL_COLOR },
  { selector: "VariableDeclarator[id.name='normalizeCalColor']", message: CAL_COLOR },
];
// CAL-NAME-TRIM (same suite): a calendar's display name is read through calendarDisplayName(),
// which trims; `x.displayName || fallback` keeps a name of blanks. Holds in the five services
// that read CalDAV/CardDAV collections (outlook-calendar.js reads a Graph profile, not one).
const CAL_NAME = 'CAL-NAME-TRIM: read a collection name through calendarDisplayName() from server/utils/calendar-meta.js; `displayName ||` keeps a name of blanks.';
const CAL_NAME_SELECTORS = [
  { selector: "LogicalExpression[operator='||']:matches([left.property.name='displayName'], [left.expression.property.name='displayName'])", message: CAL_NAME },
];
const CAL_NAME_FILES = ['server/services/caldav-sync.js', 'server/services/caldav-sync/**', 'server/services/apple-calendar.js', 'server/services/caldav-reminders-sync.js', 'server/services/caldav-outbound.js', 'server/services/cardav-sync.js'];
// CALDAV-CLIENT (test-caldav-object-urls.js): only server/utils/caldav-client.js builds a
// tsdav CalDAV client, and createCalDAVClient() hands it through withCalendarObjectUrlFilter();
// without the wrapper tsdav's `.ics` default drops objects with other URLs. Blind: the
// account type held in a variable, a client built by another tsdav entry point.
const CALDAV_CLIENT = "CALDAV-CLIENT: a CalDAV client comes from createCalDAVClient() in server/utils/caldav-client.js, which applies the object URL filter.";
const CALDAV_CLIENT_SELECTORS = [
  { selector: "Property:matches([key.name='defaultAccountType'], [key.value='defaultAccountType'])[value.value='caldav']", message: CALDAV_CLIENT },
];
const CALDAV_WRAP = 'CALDAV-WRAP: createCalDAVClient() hands its client through withCalendarObjectUrlFilter(); without it tsdav keeps only `.ics` object URLs.';
const CALDAV_WRAP_SELECTORS = [
  { selector: "FunctionDeclaration[id.name='createCalDAVClient']:not(:has(CallExpression[callee.name='withCalendarObjectUrlFilter']))", message: CALDAV_WRAP },
];
// STORAGE-REDOS (test-document-storage.js): a regex that strips a trailing run (`\/+$`,
// `-+$`) is CodeQL's js/polynomial-redos in server/services/document-storage.js;
// trimTrailingSlashes() and the single-dash edge of slug() replaced them.
const STORAGE_REDOS = 'STORAGE-REDOS: a regex that strips a trailing run (`\\/+$`, `-+$`) backtracks quadratically (CodeQL js/polynomial-redos); use trimTrailingSlashes() or collapse the run first.';
const STORAGE_REDOS_SELECTORS = [
  { selector: 'Literal[regex.pattern=/(\\\\\\/|-)\\+\\$/]', message: STORAGE_REDOS },
];
// UPLOAD-LIMIT (test-upload-limit.js): the upload limit comes from MAX_UPLOAD_MB
// (server/utils/upload-limit.js, public/utils/upload-limit.ts); a `5 * 1024 * 1024` of its own
// bypasses it, and a message with a fixed megabyte number tells another limit than the
// server takes. The numbers that limit something else stand as exceptions.
const UPLOAD_LIMIT = 'UPLOAD-LIMIT: the upload limit comes from MAX_UPLOAD_MB (utils/upload-limit.js); a 5 * 1024 * 1024 of its own or a fixed megabyte number in a message tells another limit than the server takes.';
const MB_TEXT = '/\\b(max|maximum|hoechstens|höchstens)\\b.{0,20}\\b\\d+\\s*MB/i';
const UPLOAD_LIMIT_SELECTORS = [
  { selector: "BinaryExpression[operator='*'][right.value=1024][left.type='BinaryExpression'][left.operator='*'][left.left.value=5][left.right.value=1024]", message: UPLOAD_LIMIT },
  { selector: `Literal[value=${MB_TEXT}]`, message: UPLOAD_LIMIT },
  { selector: `TemplateElement[value.raw=${MB_TEXT}]`, message: UPLOAD_LIMIT },
];
// NODE-VERSION (test-node-runtime.js): the runtime gate reads the supported Node versions
// from package.json `engines`; a version spelled out in the gate drifts from it.
const NODE_VERSION = 'NODE-VERSION: the runtime gate reads the supported versions from package.json engines; no Node version of its own.';
const NODE_VERSION_SELECTORS = [
  { selector: 'Literal[value=/\\b\\d+\\.\\d+\\.\\d+\\b/]', message: NODE_VERSION },
  { selector: 'TemplateElement[value.raw=/\\b\\d+\\.\\d+\\.\\d+\\b/]', message: NODE_VERSION },
];
const NODE_VERSION_FILES = ['server/utils/node-runtime.js', 'server/utils/sqlite-driver.js', 'server/utils/require-supported-runtime.js'];
// SESSION-USERID (test-auth-userid.js): a route reads the actor as req.authUserId, which an
// API token sets too; bare req.session.userId is empty under token auth. The fallback
// `req.authUserId || req.session.userId` is the one allowed form. Blind, like the text guard
// it replaces: an optional chain (`req.session?.userId`), `const { userId } = req.session`.
const SESSION_USERID = 'SESSION-USERID: a route reads the actor as req.authUserId (set by session and API token); bare req.session.userId is empty under token auth.';
const SESSION_USERID_SELECTORS = [
  { selector: "MemberExpression[optional=false][property.name='userId'][object.type='MemberExpression'][object.property.name='session'][object.object.name='req']:not(LogicalExpression[operator='||'][left.property.name='authUserId'] > MemberExpression.right)", message: SESSION_USERID },
];
// HEALTH-SCOPE (test-health-structure.js, #884): the health routes scope a child row through
// writableChild()/writableClause(); a hand-written `<alias>.user_id = ?` drops the care
// relation (#584) without a sound.
const HEALTH_SCOPE = 'HEALTH-SCOPE: scope a health row through writableChild()/writableClause() from server/routes/health/; a hand-written <alias>.user_id = ? drops the care relation (#584).';
const PARENT_SCOPE = '/\\b[a-z][a-z0-9_]*\\.user_id\\s*=\\s*\\?/';
const HEALTH_SCOPE_SELECTORS = [
  { selector: `Literal[value=${PARENT_SCOPE}]`, message: HEALTH_SCOPE },
  { selector: `TemplateElement[value.raw=${PARENT_SCOPE}]`, message: HEALTH_SCOPE },
];
// MEMBER-ORDER (test-member-order-guard.js, #1644): a list of people is ordered by the
// household's member order, memberOrderSql() from server/services/household-members.js; an
// ORDER BY that names display_name on its own reshuffles the family. The places that order
// something else than members stand in lint-baseline-reasons.json with their reason.
// Seen: ORDER BY and display_name in one string or one template part, also over a comma
// continued on the next line. Blind: display_name in a later template part than ORDER BY
// (`ORDER BY ${x}, u.display_name`), a column alias, SQL from pieces.
const MEMBER_ORDER = 'MEMBER-ORDER: a list of people is ordered by memberOrderSql() from server/services/household-members.js (#1644); a place that orders something else stands in lint-baseline-reasons.json with its reason.';
const NAME_ORDER = '/ORDER\\s+BY\\b[^\\n]*\\bdisplay_name\\b|ORDER\\s+BY\\b[^\\n]*,\\s*\\n[^\\n]*\\bdisplay_name\\b/i';
const MEMBER_ORDER_SELECTORS = [
  { selector: `Literal[value=${NAME_ORDER}]`, message: MEMBER_ORDER },
  { selector: `TemplateElement[value.raw=${NAME_ORDER}]`, message: MEMBER_ORDER },
];
// ACCOUNT-ACTIVE (test-user-traces-guard.js, #1381): "is this account active" is
// activeAccountSql() from server/services/account-state.js; the column deactivated_at is
// named only there, in user-removal.js and the migrations, and as the field of the user
// answer and its documentation (listed in lint-baseline-reasons.json with their counts).
const ACCOUNT_ACTIVE = 'ACCOUNT-ACTIVE: ask activeAccountSql() from server/services/account-state.js whether an account is active; deactivated_at is named only there and in user-removal.js (a field of an answer stands in lint-baseline-reasons.json).';
const ACCOUNT_ACTIVE_SELECTORS = [
  { selector: 'Literal[value=/deactivated_at/]', message: ACCOUNT_ACTIVE },
  { selector: 'TemplateElement[value.raw=/deactivated_at/]', message: ACCOUNT_ACTIVE },
  { selector: ':matches(Identifier, PrivateIdentifier)[name=/deactivated_at/]', message: ACCOUNT_ACTIVE },
];
// DRIVER-GATE (test-node-runtime.js): outside test/, only server/utils/sqlite-driver.js loads
// the database driver; it checks the Node-API before the native module is evaluated (a too old
// runtime crashes with a segfault and no line). Seen: import, export from, import(), require(),
// each with a subpath (`<driver>/darwin-arm64`). Blind: the name built from pieces, createRequire
// under another name. A type import in JSDoc is a comment and stays silent.
const DRIVER_GATE = 'DRIVER-GATE: only server/utils/sqlite-driver.js loads better-sqlite3-multiple-ciphers, after the Node-API check; import Database from there.';
const DRIVER_NAME = '/^better-sqlite3-multiple-ciphers(\\/|$)/';
const DRIVER_GATE_SELECTORS = [
  { selector: `:matches(ImportDeclaration, ExportNamedDeclaration, ExportAllDeclaration, ImportExpression)[source.value=${DRIVER_NAME}]`, message: DRIVER_GATE },
  { selector: `CallExpression[callee.name='require'][arguments.0.value=${DRIVER_NAME}]`, message: DRIVER_GATE },
];
// F16, SQL text of one template literal (the whole template, its parts and what it calls):
// BOOKED-ONLY (test-budget-structure.js): a sum over budget_entries leaves out the expected
// (pending) bookings through bookedOnly() from server/routes/budget/helpers.js, or says
// is_pending = 0 / = 1 (the pending figure itself) in its own text. Blind: SQL from pieces.
const BOOKED = 'BOOKED-ONLY: a sum over budget_entries leaves out pending bookings: add bookedOnly() from server/routes/budget/helpers.js (or is_pending = 0 in the same statement).';
const BOOKED_SELECTORS = [
  { selector: "TemplateLiteral:has(TemplateElement[value.raw=/\\bFROM\\s+budget_entries\\b/i]):has(TemplateElement[value.raw=/\\bSUM\\s*\\(/i]):not(:has(CallExpression:matches([callee.name='bookedOnly'], [callee.property.name='bookedOnly']))):not(:has(TemplateElement[value.raw=/is_pending\\s*=\\s*[01]/]))", message: BOOKED },
  { selector: 'Literal[value=/\\bFROM\\s+budget_entries\\b/i][value=/\\bSUM\\s*\\(/i]:not([value=/is_pending\\s*=\\s*[01]/])', message: BOOKED },
];
const BOOKED_FILES = ['server/routes/budget/entries.js', 'server/routes/budget/stats.js', 'server/routes/budget/plans.js', 'server/routes/budget/helpers.js', 'server/services/budget-slices.ts'];
// PENDING-LITERAL (same suite): the budget routes filter pending bookings through bookedOnly(),
// one source; a literal `AND is_pending = 0` there is a second one (a SET is a write, silent).
const PENDING = 'PENDING-LITERAL: the budget routes leave out pending bookings through bookedOnly() from server/routes/budget/helpers.js, not a literal is_pending = 0.';
const PENDING_RE = '/\\b(AND|WHERE)\\s+(\\w+\\.)?is_pending\\s*=\\s*0\\b/i';
const PENDING_SELECTORS = [
  { selector: `Literal[value=${PENDING_RE}]`, message: PENDING },
  { selector: `TemplateElement[value.raw=${PENDING_RE}]`, message: PENDING },
];
// CAL-COLOR-GATE (test-calendar-inherited-color.js, #899): an inbound sync keeps a colour the
// user picked through `CASE WHEN color_modified = 0 THEN ? ELSE color END`; user_modified is
// set by every edit, so a title edit froze the colour.
const COLOR_GATE = 'CAL-COLOR-GATE: the inbound colour gate hangs on color_modified (#899); user_modified is set by every edit and freezes the colour.';
const COLOR_GATE_RE = '/CASE\\s+WHEN\\s+(?!color_modified\\b)\\w+\\s*=\\s*0\\s+THEN\\s+\\?\\s+ELSE\\s+color\\s+END/i';
const COLOR_GATE_SELECTORS = [
  { selector: `Literal[value=${COLOR_GATE_RE}]`, message: COLOR_GATE },
  { selector: `TemplateElement[value.raw=${COLOR_GATE_RE}]`, message: COLOR_GATE },
];
// CAL-COLOR-OWN (same suite, #891): an import path does not write the inherited calendar or
// subscription colour into calendar_events.color: `x.color || <something>Color`. The colour a
// person chose for one import (`fallbackColor`, importToLocal) is the one exception. Holds in
// the four services that import events.
const COLOR_OWN = 'CAL-COLOR-OWN: the inherited calendar colour does not go into calendar_events.color (#891); leave it null and let cal_color carry it.';
const COLOR_OWN_SELECTORS = [
  { selector: "LogicalExpression[operator='||'][left.property.name='color']:matches([right.name=/([Cc]olor|COLOR)$/], [right.property.name=/([Cc]olor|COLOR)$/]):not([right.name='fallbackColor'])", message: COLOR_OWN },
];
const COLOR_OWN_FILES = ['server/services/caldav-sync.js', 'server/services/caldav-sync/**', 'server/services/apple-calendar.js', 'server/services/google-calendar.js', 'server/services/google-calendar/**', 'server/services/ics-subscription.js'];
// CAL-COLOR-READ (same suite): every cal_color a read path delivers reads both pots,
// COALESCE(ec.color, isub.color): ICS subscriptions have no external_calendars row.
const COLOR_READ = 'CAL-COLOR-READ: cal_color is COALESCE(ec.color, isub.color); subscription events have no external_calendars row and lose their colour otherwise.';
const COLOR_READ_RE = '/(?<!COALESCE\\(ec\\.color,\\s*isub\\.color\\)\\s*)\\bAS\\s+cal_color\\b/';
const COLOR_READ_SELECTORS = [
  { selector: `Literal[value=${COLOR_READ_RE}]`, message: COLOR_READ },
  { selector: `TemplateElement[value.raw=${COLOR_READ_RE}]`, message: COLOR_READ },
];
// SERIES-AUTHORED (test-own-series-origin.js): every INSERT INTO calendar_events says who wrote
// start and rule: series_authored, or it is an inbound copy that names its source as a literal
// ('google', 'caldav', 'apple', 'ics') and leaves the mark out. Blind: SQL from pieces, the
// source bound as a parameter (then series_authored is required).
const SERIES = 'SERIES-AUTHORED: an INSERT INTO calendar_events names series_authored, or is an inbound copy with its source literal and without it.';
const SERIES_INSERT = "TemplateElement[value.raw=/INSERT(\\s+OR\\s+\\w+)?\\s+INTO\\s+calendar_events\\b/i]";
const SERIES_MARK = "TemplateElement[value.raw=/\\bseries_authored\\b/]";
const SERIES_INBOUND = "TemplateElement[value.raw=/'(google|caldav|apple|ics)'/]";
const SERIES_SELECTORS = [
  { selector: `TemplateLiteral:has(${SERIES_INSERT}):not(:has(${SERIES_MARK})):not(:has(${SERIES_INBOUND}))`, message: SERIES },
  { selector: `TemplateLiteral:has(${SERIES_INSERT}):has(${SERIES_MARK}):has(${SERIES_INBOUND})`, message: SERIES },
];
// SYNC-WIRING (test-caldav-sync.js, #508): runSync() in server/index.js calls every sync
// service; caldav-sync.js was never wired, and its calendars synced only by hand while the log
// said "Auto-sync active". One selector per service, each reports runSync() when the call is
// missing. A new service is a new selector here.
const SYNC_WIRING = 'SYNC-WIRING: runSync() in server/index.js calls every sync service (#508); a service it does not call never syncs on its own.';
const SYNC_SERVICES = ['googleCalendar', 'appleCalendar', 'icsSubscription', 'caldavSync', 'caldavReminders', 'carddavSync', 'holidays'];
const SYNC_WIRING_SELECTORS = SYNC_SERVICES.map((name) => ({
  selector: `FunctionDeclaration[id.name='runSync']:not(:has(CallExpression[callee.object.name='${name}'][callee.property.name='sync']))`,
  message: `${SYNC_WIRING} Missing: ${name}.sync().`,
}));
// CAL-SELECTION (test-caldav-reminders.js, #617): every INSERT INTO caldav_calendar_selection
// sits in a loop over eventCalendars(); a task-only list offered as an event target otherwise.
const CAL_SELECTION = 'CAL-SELECTION: the calendar selection takes VEVENT collections only: write it in a loop over eventCalendars() (#617).';
const CAL_SELECTION_RE = '/INSERT\\s+(OR\\s+\\w+\\s+)?INTO\\s+caldav_calendar_selection\\b/i';
const CAL_SELECTION_SELECTORS = [
  { selector: `:matches(Literal[value=${CAL_SELECTION_RE}], TemplateElement[value.raw=${CAL_SELECTION_RE}]):not(ForOfStatement[right.type='CallExpression'][right.callee.name='eventCalendars'] *)`, message: CAL_SELECTION },
];
// NOTE-NAME-LIMIT (test-note-categories.js): the server checks a note category name against
// NOTE_CATEGORY_NAME_MAX_LENGTH from public/shared/note-category-name.ts, the one number the
// form uses as well; an 80 of its own in server/services/note-categories.js drifts from it.
const NOTE_NAME = 'NOTE-NAME-LIMIT: the name limit is NOTE_CATEGORY_NAME_MAX_LENGTH from public/shared/note-category-name.ts, shared with the form; no number of its own.';
const NOTE_NAME_SELECTORS = [
  { selector: 'Literal[value=80]', message: NOTE_NAME },
  { selector: ':matches(Literal[value=/\\b80\\b/], TemplateElement[value.raw=/\\b80\\b/])', message: NOTE_NAME },
];
// UPLOAD-CONTENT (test-file-signature.js): a route that takes a data URL (a `data:image/` or
// `;base64,` text or regex, an ALLOWED_MIME list) checks the bytes against the declared type:
// it calls contentMatchesMime(), dataUrlContentMatches() or readDataUrlFile(). Reported once per
// file, on its first line. Blind: a check in a helper of another name.
const UPLOAD_CONTENT = 'UPLOAD-CONTENT: a route that takes a data URL checks its bytes: call readDataUrlFile() or contentMatchesMime() from server/utils/file-signature.js.';
const UPLOAD_TEXT = '/data:image\\/|;base64,/';
const UPLOAD_CONTENT_SELECTORS = [
  { selector: `Program:has(:matches(Literal[value=${UPLOAD_TEXT}], Literal[regex.pattern=/data:image|data:\\(\\[\\^|;base64,/], TemplateElement[value.raw=${UPLOAD_TEXT}], Identifier[name=/ALLOWED_MIME/])):not(:has(CallExpression[arguments.length>0]:matches([callee.name=/^(contentMatchesMime|dataUrlContentMatches|readDataUrlFile)$/], [callee.property.name=/^(contentMatchesMime|dataUrlContentMatches|readDataUrlFile)$/])))`, message: UPLOAD_CONTENT },
];
// SSRF-BOUND (test-ssrf.js): the modules that fetch a stored or operator-set URL go through
// server/utils/ssrf.js (isBlockedAddress or createGuardedLookup). Reported on the first line of
// such a module without the import or without a call. Blind: a new module of that kind (add it).
const SSRF = 'SSRF-BOUND: a module that fetches a stored URL imports server/utils/ssrf.js and checks the address with isBlockedAddress() or createGuardedLookup().';
const SSRF_SELECTORS = [
  { selector: "Program:not(:has(ImportDeclaration[source.value=/(^|\\/)utils\\/ssrf\\.js$/]))", message: SSRF },
  { selector: "Program:not(:has(CallExpression:matches([callee.name=/^(isBlockedAddress|createGuardedLookup)$/], [callee.property.name=/^(isBlockedAddress|createGuardedLookup)$/])))", message: SSRF },
];
const SSRF_FILES = ['server/services/document-storage.js', 'server/services/ics-subscription.js', 'server/services/subscription-logo.js', 'server/services/recipe-providers/mealie.js', 'server/services/recipe-providers/tandoor.js', 'server/services/waste-url-source.js', 'server/services/gravatar.js'];
// The schema and its migrations write SQL that is frozen once applied.
const SCHEMA_HOME = ['server/db.js', 'server/migrations/**'];

// Where the rule is the rule itself: the permission module and the API documentation;
// the schema and its migrations (migrations and seeds write visibility values) are SCHEMA_HOME.
const RIGHTS_HOME = ['server/authorize/**', 'server/openapi/**'];

// Phase 2, F6c (plan E15 (a)): rules that hold only in some directories. They are areas: their
// rule is on under their patterns only (RULES, `on`), an exception switches it off again in a
// later override, the enclosing pattern first.
//
// SYNC-ONLY (hard): the database driver is synchronous, and every await is a yield point
// where another request runs between a read and the write that depends on it. The
// permission module, the migrations, the database core and the read slices of the overview
// stay without async, await and for await. server/db/backup.ts and server/db/restore.ts
// work on files and are asynchronous by nature; they get a later override that switches the
// rule off again (a second entry, not excludeFiles, so that one resolution rule covers all).
// Blind: a promise chain (`.then()`) or a callback that defers the write, a call into an async
// helper outside the areas.
const SYNC = 'SYNC-ONLY: the database driver is synchronous and every await is a yield point between a read and its write; server/authorize/, server/migrations/, server/db/ (backup.ts and restore.ts apart), server/db.js and the read slices server/services/*-slices.ts stay without async/await.';
const SYNC_SELECTORS = [
  { selector: ':function[async=true]', message: SYNC },
  { selector: 'AwaitExpression', message: SYNC },
  { selector: 'ForOfStatement[await=true]', message: SYNC },
];
const SYNC_HOME = ['server/authorize/**', 'server/migrations/**', 'server/db/**', 'server/db.js', 'server/services/*-slices.ts'];
const SYNC_EXEMPT = ['server/db/backup.ts', 'server/db/restore.ts'];

// DB-SINGLETON (a baseline that only sinks): the services and the permission module ask the
// module-wide connection with `db.get()`. New and rebuilt modules take the connection as
// their first parameter (resolvePermissions(db, ...), pantryExpiringSlice(db, ...),
// withTx(db, fn)); db.get() stays the facade of routes and entry points. Both names
// server/services/ imports server/db.js under (`db`, `dbModule`) are matched.
// Blind: another import name, `const { get } = db`, `db['get']()`, the connection reached
// through a detour (`getDb()`, a helper that calls db.get() for the caller).
const DB_HANDLE = 'DB-SINGLETON: a service reads the module-wide connection with db.get(); take the connection as the first parameter (resolvePermissions(db, ...), withTx(db, fn)) and leave db.get() to routes and entry points. The baseline only sinks.';
const DB_SELECTOR = { selector: "CallExpression[arguments.length=0][callee.type='MemberExpression'][callee.computed=false][callee.property.name='get'][callee.object.type='Identifier'][callee.object.name=/^(db|dbModule)$/]", message: DB_HANDLE };
const DB_HOME = ['server/services/**', 'server/authorize/**'];

// MODAL-TOKEN (Phase 3, plan E4; a baseline that only sinks, ends with Phase 4): the lifecycle
// of the shared dialog is one AbortSignal (components/modal.js): `onSave(panel, { signal })`
// for what hangs on an open dialog, `beginModalOpen()` for a dialog that opens after an
// answer. The token API it replaced, `captureOpenContext()` + `isModalContextCurrent()`, stays
// a thin view of the same signal for the files of the baseline until Phase 4 moves them page
// by page; a new call is red. components/modal/lifecycle.ts, where both are defined, is the exception.
// Blind: a call through an alias that is not one of the two names (`const current =
// isModalContextCurrent`), a computed member (`modal['captureOpenContext']`).
const MODAL_TOKEN = 'MODAL-TOKEN: a dialog that opens or closes after an answer takes the dialog handle of components/modal.js (openModal() returns { signal, close(), isOpen() }; onSave(panel, { signal }); beginModalOpen() before it opens), not the token captureOpenContext()/isModalContextCurrent(). The baseline only sinks: Phase 4 migrates pages to the dialog handle.';
const MODAL_TOKEN_NAMES = '/^(captureOpenContext|isModalContextCurrent)$/';
const MODAL_TOKEN_SELECTORS = [
  { selector: `CallExpression[callee.type='Identifier'][callee.name=${MODAL_TOKEN_NAMES}]`, message: MODAL_TOKEN },
  { selector: `CallExpression[callee.type='MemberExpression'][callee.computed=false][callee.property.name=${MODAL_TOKEN_NAMES}]`, message: MODAL_TOKEN },
];
const MODAL_HOME = 'public/components/modal/lifecycle.ts';

// SHELL-GLOBAL (phase 4, B2, decision E2; a baseline that only sinks, ends with Phase 4): a page
// imports the shell from public/shell/ instead of reading window.yuvomi (or its alias oikos). An
// import is an edge dependency-cruiser, knip and tsc see; the global is not. The router defines
// the global for third-party modules and is the one exception.
const SHELL_GLOBAL = 'SHELL-GLOBAL: import the shell (public/shell/navigation.ts, modules.ts, theme.ts; toasts from utils/toast-show.js) instead of window.yuvomi. The baseline only sinks: each page moves in its Phase 4 window.';
const SHELL_HOSTS = "/^(window|globalThis|self)$/";
const SHELL_NAMES = "/^(yuvomi|oikos)$/";
const SHELL_GLOBAL_SELECTORS = [
  { selector: `MemberExpression[object.type='Identifier'][object.name=${SHELL_HOSTS}][computed=false][property.name=${SHELL_NAMES}]`, message: SHELL_GLOBAL },
  { selector: `MemberExpression[object.type='Identifier'][object.name=${SHELL_HOSTS}][computed=true][property.value=${SHELL_NAMES}]`, message: SHELL_GLOBAL },
];
const SHELL_HOME = 'public/router.ts';

// Phase 4, R8 (from test/test-budget-ui.js): amounts have one formatter and one reader. A second
// `style: 'currency'` in the budget was a fourth sign convention; `replace(',', '.')` turns
// "1,000" under en-US into 1 and does not know eastern digits.
const MONEY_FORMAT = 'MONEY-FORMAT: an amount in the budget goes through formatMoney()/formatSignedAmount() (public/utils/money.ts), one sign convention.';
const DECIMAL_SWAP = 'DECIMAL-SWAP: read a typed number with toDecimalString()/parseAmountInput() (public/utils/money.ts); the separator belongs to the region.';
const SEPARATOR = "[arguments.1.value=/^[.,]$/]";
const DECIMAL_SWAP_SELECTORS = [
  { selector: `CallExpression[callee.property.name=/^replace(All)?$/][arguments.0.value=/^[.,]$/]${SEPARATOR}`, message: DECIMAL_SWAP },
  { selector: `CallExpression[callee.property.name=/^replace(All)?$/][arguments.0.regex.pattern=/^(\\\\?[.,]|\\[\\\\?[.,]\\])$/]${SEPARATOR}`, message: DECIMAL_SWAP },
];

const isSend = ":matches([callee.property.name='send'], [callee.property.value='send'])";
const CHANNEL_SELECTORS = [
  // provider.send(...), providers.send(...)
  { selector: `CallExpression${isSend}[callee.object.type='Identifier'][callee.object.name=/^providers?$/]`, message: CHANNEL },
  // providers[x].send(...), provider.x.send(...)
  { selector: `CallExpression${isSend}[callee.object.type='MemberExpression'][callee.object.object.type='Identifier'][callee.object.object.name=/^providers?$/]`, message: CHANNEL },
  // x.provider.send(...), this.providers.send(...), x['providers'].send(...)
  { selector: `CallExpression${isSend}[callee.object.type='MemberExpression']:matches([callee.object.property.name=/^providers?$/], [callee.object.property.value=/^providers?$/])`, message: CHANNEL },
  // this.providers[x].send(...), svc.providers[x].send(...), x['providers'][y].send(...)
  { selector: `CallExpression${isSend}[callee.object.type='MemberExpression'][callee.object.object.type='MemberExpression']:matches([callee.object.object.property.name=/^providers?$/], [callee.object.object.property.value=/^providers?$/])`, message: CHANNEL },
  // anything.send({ channel, ... }) - the shape, whatever the provider is called
  { selector: `CallExpression${isSend} > ObjectExpression:first-child > Property:matches([key.name='channel'], [key.value='channel'])`, message: CHANNEL },
];
const PUSH_SELECTOR = { selector: "CallExpression:matches([callee.property.name='sendPushToUser'], [callee.property.value='sendPushToUser'], [callee.name='sendPushToUser'])", message: PUSH };
const WEBPUSH_SELECTOR = { selector: "CallExpression:matches([callee.property.name='sendNotification'], [callee.property.value='sendNotification'], [callee.name='sendNotification'])", message: WEBPUSH };

/**
 * The push senders as `push-service-importers` names them, push.js itself apart.
 * Each pathNot entry must spell one file (`^server/x/y\.[jt]s$`); anything else is an error,
 * because a pattern cannot become a lint `files` entry without guessing.
 * @param {string} root
 * @returns {Promise<string[]>}
 */
export async function pushSenders(root) {
  const { default: config } = await import(pathToFileURL(resolve(root, '.dependency-cruiser.mjs')).href);
  const rule = config.forbidden.find((/** @type {{ name: string }} */ r) => r.name === 'push-service-importers');
  if (!rule) throw new Error('.dependency-cruiser.mjs has no rule push-service-importers');
  return [rule.from.pathNot].flat().map((/** @type {string} */ pattern) => {
    const match = /^\^(server\/[\w/-]+)\\\.\[jt\]s\$$/.exec(pattern);
    if (!match) throw new Error(`push-service-importers: ${pattern} does not name one file (^server/x/y\\.[jt]s$)`);
    // A sender written in TypeScript is linted as its .ts file; the .js name only fits
    // a file that is still JavaScript (or not written yet).
    return existsSync(resolve(root, `${match[1]}.ts`)) ? `${match[1]}.ts` : `${match[1]}.js`;
  }).filter((file) => file !== PUSH_SERVICE);
}

/**
 * @typedef {{ selector: string, message: string }} Selector
 * @typedef {{ rule: string, tag: string, on: string[] | null, selectors: Selector[], code?: boolean }} PatternRule
 */
/**
 * Every pattern rule: its name under the `yv` plugin, its tag, where it is on (null: in every
 * linted file) and its selectors. A rule with `code: true` has no selectors: it is written as an
 * ESLint rule of its own in scripts/oxlint-rules/ (index.mjs names it), because it needs more than
 * one node (F16, package 5); .oxlintrc.json switches it on with a bare `["error"]`. The order is
 * the order of the keys in .oxlintrc.json.
 * @type {PatternRule[]}
 */
export const RULES = [
  { rule: 'html-string-write', tag: 'HTML-STRING-WRITE', on: null, selectors: HTML_SELECTORS },
  { rule: 'utc-day-key', tag: 'UTC-DAY-KEY', on: null, selectors: UTC_SELECTORS },
  { rule: 'log-plus-500', tag: 'LOG-PLUS-500', on: null, selectors: LOG_500_SELECTORS },
  { rule: 'tx-async-fn', tag: 'TX-ASYNC-FN', on: null, selectors: TX_ASYNC_SELECTORS },
  { rule: 'tx-await-inside', tag: 'TX-AWAIT-INSIDE', on: null, selectors: TX_AWAIT_SELECTORS },
  { rule: 'tx-manual', tag: 'TX-MANUAL', on: null, selectors: TX_MANUAL_SELECTORS },
  { rule: 'error-text', tag: 'ERROR-TEXT', on: null, selectors: ERROR_TEXT_SELECTORS },
  { rule: 'driver-gate', tag: 'DRIVER-GATE', on: null, selectors: DRIVER_GATE_SELECTORS },
  { rule: 'channel-send', tag: 'CHANNEL-SEND', on: SERVER, selectors: CHANNEL_SELECTORS },
  { rule: 'push-send-user', tag: 'PUSH-SEND', on: SERVER, selectors: [PUSH_SELECTOR] },
  { rule: 'push-send-web', tag: 'PUSH-SEND', on: SERVER, selectors: [WEBPUSH_SELECTOR] },
  { rule: 'rights-sql', tag: 'RIGHTS-SQL', on: SERVER, selectors: RIGHTS_SELECTORS.filter((s) => s.message === RIGHTS_SQL) },
  { rule: 'rights-module', tag: 'RIGHTS-MODULE', on: SERVER, selectors: RIGHTS_SELECTORS.filter((s) => s.message === RIGHTS_MODULE) },
  { rule: 'rights-row', tag: 'RIGHTS-ROW', on: SERVER, selectors: RIGHTS_SELECTORS.filter((s) => s.message === RIGHTS_ROW) },
  { rule: 'sql-in-list', tag: 'SQL-IN-LIST', on: SERVER, selectors: SQL_LIST_SELECTORS },
  { rule: 'tx-driver', tag: 'TX-DRIVER', on: SERVER, selectors: [TX_DRIVER_SELECTOR] },
  { rule: 'doc-content', tag: 'DOC-CONTENT', on: SERVER, selectors: DOC_CONTENT_SELECTORS },
  { rule: 'household-zone', tag: 'HOUSEHOLD-ZONE', on: SERVER, selectors: ZONE_SELECTORS },
  { rule: 'rrule-line', tag: 'RRULE-LINE', on: SERVER, selectors: RRULE_SELECTORS },
  { rule: 'case-reasons', tag: 'CASE-REASONS', on: ['server/openapi/paths/**'], selectors: CASE_REASONS_SELECTORS },
  { rule: 'cal-color-home', tag: 'CAL-COLOR-HOME', on: SERVER, selectors: CAL_COLOR_SELECTORS },
  { rule: 'cal-name-trim', tag: 'CAL-NAME-TRIM', on: CAL_NAME_FILES, selectors: CAL_NAME_SELECTORS },
  { rule: 'caldav-client', tag: 'CALDAV-CLIENT', on: SERVER, selectors: CALDAV_CLIENT_SELECTORS },
  { rule: 'caldav-wrap', tag: 'CALDAV-WRAP', on: ['server/utils/caldav-client.js'], selectors: CALDAV_WRAP_SELECTORS },
  { rule: 'storage-redos', tag: 'STORAGE-REDOS', on: ['server/services/document-storage.js'], selectors: STORAGE_REDOS_SELECTORS },
  { rule: 'upload-limit', tag: 'UPLOAD-LIMIT', on: ['server/**', 'public/**'], selectors: UPLOAD_LIMIT_SELECTORS },
  { rule: 'node-version', tag: 'NODE-VERSION', on: NODE_VERSION_FILES, selectors: NODE_VERSION_SELECTORS },
  { rule: 'session-userid', tag: 'SESSION-USERID', on: ['server/routes/**'], selectors: SESSION_USERID_SELECTORS },
  { rule: 'health-scope', tag: 'HEALTH-SCOPE', on: ['server/routes/health/**'], selectors: HEALTH_SCOPE_SELECTORS },
  { rule: 'member-order', tag: 'MEMBER-ORDER', on: SERVER, selectors: MEMBER_ORDER_SELECTORS },
  { rule: 'booked-only', tag: 'BOOKED-ONLY', on: BOOKED_FILES, selectors: BOOKED_SELECTORS },
  { rule: 'pending-literal', tag: 'PENDING-LITERAL', on: ['server/routes/budget/entries.js', 'server/routes/budget/stats.js', 'server/routes/budget/plans.js'], selectors: PENDING_SELECTORS },
  { rule: 'cal-color-gate', tag: 'CAL-COLOR-GATE', on: SERVER, selectors: COLOR_GATE_SELECTORS },
  { rule: 'cal-color-own', tag: 'CAL-COLOR-OWN', on: COLOR_OWN_FILES, selectors: COLOR_OWN_SELECTORS },
  { rule: 'cal-color-read', tag: 'CAL-COLOR-READ', on: SERVER, selectors: COLOR_READ_SELECTORS },
  { rule: 'series-authored', tag: 'SERIES-AUTHORED', on: SERVER, selectors: SERIES_SELECTORS },
  { rule: 'sync-wiring', tag: 'SYNC-WIRING', on: ['server/index.js'], selectors: SYNC_WIRING_SELECTORS },
  { rule: 'cal-selection', tag: 'CAL-SELECTION', on: SERVER, selectors: CAL_SELECTION_SELECTORS },
  { rule: 'note-name-limit', tag: 'NOTE-NAME-LIMIT', on: ['server/services/note-categories.js'], selectors: NOTE_NAME_SELECTORS },
  { rule: 'upload-content', tag: 'UPLOAD-CONTENT', on: ['server/routes/**'], selectors: UPLOAD_CONTENT_SELECTORS },
  { rule: 'ssrf-bound', tag: 'SSRF-BOUND', on: SSRF_FILES, selectors: SSRF_SELECTORS },
  { rule: 'account-active', tag: 'ACCOUNT-ACTIVE', on: SERVER, selectors: ACCOUNT_ACTIVE_SELECTORS },
  { rule: 'sync-only', tag: 'SYNC-ONLY', on: SYNC_HOME, selectors: SYNC_SELECTORS },
  { rule: 'db-singleton', tag: 'DB-SINGLETON', on: DB_HOME, selectors: [DB_SELECTOR] },
  { rule: 'modal-token', tag: 'MODAL-TOKEN', on: ['public/**'], selectors: MODAL_TOKEN_SELECTORS },
  { rule: 'shell-global', tag: 'SHELL-GLOBAL', on: ['public/**'], selectors: SHELL_GLOBAL_SELECTORS },
  // F16, package 5: the server text guards that needed more than a selector, written as code in
  // scripts/oxlint-rules/ (each file's head says what it keeps and what it does not see).
  // FLOATING-JOB, GET-LATE-WRITE and GET-AWAIT read the call graph of the whole server/ tree
  // (#1532, #1551); PEOPLE-LIST and PEOPLE-LIST-ACTIVE every list of people from users (#1207,
  // #1381); all five stand only as listed exceptions with their reason. TASK-STATUS (#1836) and
  // CAL-UPLOAD-FLAG (#899) are hard; GERMAN-TEXT (#1695) is a debt that only sinks (two German
  // sentences the line reader before it did not see).
  { rule: 'floating-job', tag: 'FLOATING-JOB', on: SERVER, selectors: [], code: true },
  { rule: 'get-late-write', tag: 'GET-LATE-WRITE', on: SERVER, selectors: [], code: true },
  { rule: 'get-await', tag: 'GET-AWAIT', on: SERVER, selectors: [], code: true },
  { rule: 'people-list', tag: 'PEOPLE-LIST', on: SERVER, selectors: [], code: true },
  { rule: 'people-list-active', tag: 'PEOPLE-LIST-ACTIVE', on: SERVER, selectors: [], code: true },
  { rule: 'task-status', tag: 'TASK-STATUS', on: SERVER, selectors: [], code: true },
  { rule: 'german-text', tag: 'GERMAN-TEXT', on: ['server/routes/**', 'server/settings/**'], selectors: [], code: true },
  { rule: 'cal-upload-flag', tag: 'CAL-UPLOAD-FLAG', on: SERVER, selectors: [], code: true },
  // Phase 3, P3: the template conventions of docs/frontend-templates.md (lit-html), hard from the
  // start - the probe is their only user (scripts/oxlint-rules/lit-template.mjs).
  { rule: 'lit-unsafe', tag: 'LIT-UNSAFE', on: ['public/**'], selectors: [], code: true },
  { rule: 'lit-url', tag: 'LIT-URL', on: ['public/**'], selectors: [], code: true },
  { rule: 'lit-esc', tag: 'LIT-ESC', on: ['public/**'], selectors: [], code: true },
  { rule: 'lit-container', tag: 'LIT-CONTAINER', on: ['public/**'], selectors: [], code: true },
  // #3047: bindings where lit keeps no part (lit.dev, "Valid expression locations").
  { rule: 'lit-binding', tag: 'LIT-BINDING', on: ['public/**'], selectors: [], code: true },
  // Phase 4, B1 (decision E9): public/shared/ runs on the server too and reaches no DOM.
  { rule: 'shared-dom', tag: 'SHARED-DOM', on: ['public/shared/**'], selectors: [], code: true },
  // #3337: no createIcons right after a draw on the same container (scripts/oxlint-rules/draw-icons.mjs).
  { rule: 'draw-icons', tag: 'DRAW-ICONS', on: ['public/**'], selectors: [], code: true },
  // #829: one clock in the frontend, shared/timezone.ts (scripts/oxlint-rules/browser-clock.mjs).
  { rule: 'browser-clock', tag: 'BROWSER-CLOCK', on: ['public/**'], selectors: [], code: true },
  { rule: 'zone-formatter', tag: 'ZONE-FORMATTER', on: ['public/**'], selectors: [], code: true },
  { rule: 'enter-ime', tag: 'ENTER-IME', on: ['public/**'], selectors: [], code: true },
  { rule: 'stagger-host', tag: 'STAGGER-HOST', on: ['public/**'], selectors: [], code: true },
  { rule: 'money-number', tag: 'MONEY-NUMBER', on: ['public/**'], selectors: [], code: true },
  { rule: 'money-format', tag: 'MONEY-FORMAT', on: ['public/pages/budget/**', 'public/pages/subscriptions/**', 'public/pages/split-expenses/**'], selectors: [{ selector: "Property[key.name='style'][value.value='currency']", message: MONEY_FORMAT }] },
  { rule: 'decimal-swap', tag: 'DECIMAL-SWAP', on: ['public/**'], selectors: DECIMAL_SWAP_SELECTORS },
];

const RIGHTS_RULES = ['rights-sql', 'rights-module', 'rights-row'];

/**
 * The exceptions: files where named rules are off. The push senders come from
 * .dependency-cruiser.mjs.
 * @param {string[]} senders
 * @returns {{ files: string[], off: string[] }[]}
 */
export function exceptions(senders) {
  return [
    { files: ['server/utils/timezone.js'], off: ['utc-day-key', 'household-zone'] },
    { files: ['server/services/recurrence.js'], off: ['rrule-line'] },
    { files: ['server/utils/calendar-meta.js'], off: ['cal-color-home'] },
    // Tests load the driver on purpose; the gate is its one door.
    { files: ['test/**', 'server/utils/sqlite-driver.js'], off: ['driver-gate'] },
    { files: ['server/services/account-state.js', 'server/services/user-removal.js'], off: ['account-active'] },
    { files: ['server/utils/caldav-client.js'], off: ['caldav-client'] },
    // What limits something else than an upload, and the two homes of the limit.
    { files: ['server/mcp/tools.js', 'server/services/subscription-logo.js', 'server/utils/upload-limit.js', 'public/utils/upload-limit.ts', 'public/utils/avatar-crop.ts', 'server/routes/backup.js'], off: ['upload-limit'] },
    { files: [CHANNEL_DELIVERY], off: ['channel-send'] },
    { files: senders, off: ['push-send-user'] },
    { files: [PUSH_SERVICE], off: ['push-send-user', 'push-send-web'] },
    { files: RIGHTS_HOME, off: RIGHTS_RULES },
    { files: SCHEMA_HOME, off: [...RIGHTS_RULES, 'sql-in-list', 'doc-content', 'member-order', 'account-active', 'cal-color-gate', 'cal-color-read', 'series-authored', 'cal-selection'] },
    { files: SYNC_EXEMPT, off: ['sync-only'] },
    // The migrations are frozen and book no history (#1836).
    { files: ['server/migrations/**'], off: ['task-status'] },
    // Where the token is defined, as a view of the dialog signal (Phase 3, E4).
    { files: [MODAL_HOME], off: ['modal-token'] },
    // The router defines the global, as a view on public/shell/ (Phase 4, B2).
    { files: [SHELL_HOME], off: ['shell-global'] },
    // The frontend's one clock, and the script that runs before every module (#829, #2234).
    { files: ['public/shared/timezone.ts'], off: ['browser-clock', 'zone-formatter'] },
    { files: ['public/night-hours.js'], off: ['zone-formatter'] },
    // Its Enter opens a list row; nobody types there.
    { files: ['public/utils/master-detail.ts'], off: ['enter-ime'] },
    // The one place that turns a stored decimal into digits.
    { files: ['public/utils/money.ts'], off: ['decimal-swap'] },
  ];
}

/** @param {string} rule */
const key = (rule) => `${PLUGIN}/${rule}`;

/**
 * The names are one scheme and the messages carry their tag: a rule is its tag in lower case
 * or the tag plus `-<part>`, every selector message starts with `<TAG>:`, and no name twice.
 * @param {PatternRule[]} rules
 */
export function checkRules(rules) {
  const seen = new Set();
  for (const { rule, tag, selectors, code } of rules) {
    if (seen.has(rule)) throw new Error(`pattern rule ${rule} twice`);
    seen.add(rule);
    if (!/^[A-Z0-9][A-Z0-9-]*$/.test(tag)) throw new Error(`pattern rule ${rule}: tag ${tag} is not upper case`);
    const base = tag.toLowerCase();
    if (rule !== base && !rule.startsWith(`${base}-`)) throw new Error(`pattern rule ${rule} does not carry its tag ${tag}`);
    if (code) {
      if (selectors.length > 0) throw new Error(`pattern rule ${rule} is written as code and carries selectors`);
      continue;
    }
    if (selectors.length === 0) throw new Error(`pattern rule ${rule} has no selector`);
    const stray = selectors.filter((s) => !s.message.startsWith(`${tag}:`));
    if (stray.length > 0) throw new Error(`pattern rule ${rule}: a message without its tag ${tag}: ${stray[0]?.message}`);
  }
}

/**
 * Does pattern `a` take in everything pattern `b` names? Three forms only: `dir/**`, a file
 * glob with `*` inside one path segment (`dir/*-x.ts`, `*` never crosses a `/`, measured
 * against oxlint 1.93), and a plain file. Anything else is an error: the overlap check below
 * must not guess.
 * @param {string} a @param {string} b
 */
export function patternCovers(a, b) {
  if (a === b) return true;
  if (a.endsWith('/**')) return b.startsWith(a.slice(0, -2));
  if (a.includes('**')) throw new Error(`oxlint override pattern ${a}: ** only as the last segment`);
  if (!a.includes('*')) return false;
  if (b.includes('*')) return false;
  const re = new RegExp(`^${a.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`);
  return re.test(b);
}

/**
 * Can two patterns name a common file? Nested or equal counts; so do two file globs in one
 * directory that are not the same (their intersection is not worked out, the check errs red).
 * @param {string} a @param {string} b
 */
function patternsOverlap(a, b) {
  if (patternCovers(a, b) || patternCovers(b, a)) return true;
  if (a.endsWith('/**') || b.endsWith('/**')) return false;
  const dir = (/** @type {string} */ p) => p.slice(0, p.lastIndexOf('/'));
  return a.includes('*') && b.includes('*') && dir(a) === dir(b);
}

/**
 * The overrides as oxlint reads them: per rule key, the LAST override whose `files` match
 * wins, else the top-level rule (measured on a fixture, test:lint-baseline); an override
 * leaves the rules it does not name alone. Two overrides that set the same rule may name a
 * common file only when the later one sits inside the earlier one (its pattern is covered by
 * the earlier one's): then the inner, more special setting wins on purpose. The same pattern
 * twice or two crossing patterns are an error, the later one would win by position alone.
 * Every `yv/` key must be a rule of `known`, and an `off` must switch off a rule that is on
 * there (top level, or an earlier enclosing override); anything else is a dead exception.
 * @param {Record<string, unknown>} topRules - the top-level rules
 * @param {{ files: string[], rules: Record<string, unknown> }[]} overrides
 * @param {string[]} known - the rule names of the plugin
 */
export function checkOverrides(topRules, overrides, known) {
  const knownKeys = new Set(known.map(key));
  const yv = (/** @type {string} */ k) => k.startsWith(`${PLUGIN}/`);
  for (const k of [...Object.keys(topRules), ...overrides.flatMap((o) => Object.keys(o.rules))]) {
    if (yv(k) && !knownKeys.has(k)) throw new Error(`oxlint rule ${k} is no pattern rule of scripts/oxlint-tags.mjs`);
  }
  overrides.forEach((a, i) => overrides.slice(i + 1).forEach((b) => {
    const common = Object.keys(a.rules).filter((k) => k in b.rules);
    if (common.length === 0) return;
    for (const f of a.files) for (const g of b.files) {
      if (!patternsOverlap(f, g)) continue;
      if (f === g || !patternCovers(f, g)) throw new Error(`oxlint overrides overlap on ${common.join(', ')}: ${f} and ${g}`);
    }
  }));
  overrides.forEach((o, i) => {
    for (const [k, value] of Object.entries(o.rules)) {
      if (!yv(k) || value !== 'off') continue;
      for (const g of o.files) {
        const outer = overrides.slice(0, i).filter((p) => k in p.rules && p.files.some((f) => patternCovers(f, g)));
        const last = outer.at(-1);
        const on = last ? last.rules[k] !== 'off' : k in topRules;
        if (!on) throw new Error(`oxlint override ${g} switches off ${k}, which is not on there`);
      }
    }
  });
}

/**
 * @param {any} config - the parsed .oxlintrc.json
 * @param {string[]} senders - the push senders, push.js apart
 * @returns {any} the config with the pattern rules written
 */
export function buildConfig(config, senders) {
  checkRules(RULES);
  /** @type {Map<string, Map<string, unknown>>} pattern -> rule key -> setting, in the order named */
  const byPattern = new Map();
  /** @param {string} pattern @param {string} rule @param {unknown} setting */
  const set = (pattern, rule, setting) => {
    if (!RULES.some((r) => r.rule === rule)) throw new Error(`unknown pattern rule ${rule}`);
    const rules = byPattern.get(pattern) ?? new Map();
    if (rules.has(key(rule))) throw new Error(`pattern rule ${rule} set twice for ${pattern}`);
    rules.set(key(rule), setting);
    byPattern.set(pattern, rules);
  };
  for (const r of RULES) for (const p of r.on ?? []) set(p, r.rule, ['error', ...r.selectors]);
  for (const e of exceptions(senders)) for (const p of e.files) for (const rule of e.off) set(p, rule, 'off');
  // Rank = the number of other patterns around it: an enclosing pattern always comes first,
  // the more special one later (the later override wins).
  const patterns = [...byPattern.keys()];
  const rank = (/** @type {string} */ p) => patterns.filter((q) => q !== p && patternCovers(q, p)).length;
  const ordered = patterns.map((p, i) => ({ p, i, r: rank(p) })).sort((a, b) => a.r - b.r || a.i - b.i);
  // Patterns of one rank with the same settings share an entry.
  /** @type {{ files: string[], rules: Record<string, unknown>, rank: number }[]} */
  const entries = [];
  for (const { p, r } of ordered) {
    const rules = Object.fromEntries([...(byPattern.get(p) ?? [])].sort(([a], [b]) => order(a) - order(b)));
    const same = entries.find((e) => e.rank === r && JSON.stringify(e.rules) === JSON.stringify(rules));
    if (same) same.files.push(p);
    else entries.push({ files: [p], rules, rank: r });
  }
  const overrides = entries.map(({ files, rules }) => ({ files, rules }));
  const others = Object.entries(config.rules ?? {}).filter(([k]) => !k.startsWith(`${PLUGIN}/`));
  const top = Object.fromEntries([...others, ...RULES.filter((r) => r.on === null).map((r) => [key(r.rule), ['error', ...r.selectors]])]);
  checkOverrides(top, overrides, RULES.map((r) => r.rule));
  const plugins = (config.jsPlugins ?? []).filter((/** @type {{ name?: string }} */ p) => p?.name !== PLUGIN);
  return { ...config, jsPlugins: [...plugins, { name: PLUGIN, specifier: PLUGIN_SPECIFIER }], rules: top, overrides };
}

/** @param {string} k */
function order(k) {
  return RULES.findIndex((r) => key(r.rule) === k);
}

async function main() {
  const args = process.argv.slice(2);
  const rootAt = args.indexOf('--root');
  const root = rootAt >= 0 ? resolve(args[rootAt + 1]) : fileURLToPath(new URL('..', import.meta.url));
  const path = resolve(root, '.oxlintrc.json');
  const before = readFileSync(path, 'utf8');
  const config = buildConfig(JSON.parse(before), await pushSenders(root));
  const after = `${JSON.stringify(config, null, 2)}\n`;
  if (args.includes('--check')) {
    if (after !== before) {
      console.error('.oxlintrc.json pattern rules are out of date: run node scripts/generate-oxlint-overrides.mjs');
      process.exit(1);
    }
    console.log('.oxlintrc.json pattern rules are current.');
    return;
  }
  writeFileSync(path, after);
  console.log(after === before ? '.oxlintrc.json unchanged.' : '.oxlintrc.json pattern rules rewritten.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
