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
import { readFileSync, writeFileSync } from 'node:fs';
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
const RIGHTS_SQL = 'RIGHTS-SQL: a visibility literal in SQL outside server/authorize/; ask visibleWhere()/filterVisible() or a named rule of server/authorize/index.ts. A write, never a read, stands in lint-baseline-reasons.json with its reason.';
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
const sqlVisibility = "/visibility\\s*(=|<>|!=|(NOT\\s+)?IN)\\s*('|\\()/i";
const RIGHTS_SELECTORS = [
  // `... t.visibility = 'all' ...`, `${alias}.visibility IN ('a', 'b')`, `not in (`, also over a line break
  { selector: `TemplateElement[value.raw=${sqlVisibility}]`, message: RIGHTS_SQL },
  // "... q.visibility <> 'private'"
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
// rounds (runWithAttachmentClonePlan in server/routes/calendar/crud.js); that holds because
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
    return `${match[1]}.js`;
  }).filter((file) => file !== PUSH_SERVICE);
}

/**
 * @typedef {{ selector: string, message: string }} Selector
 * @typedef {{ rule: string, tag: string, on: string[] | null, selectors: Selector[] }} PatternRule
 */
/**
 * Every pattern rule: its name under the `yv` plugin, its tag, where it is on (null: in every
 * linted file) and its selectors. The order is the order of the keys in .oxlintrc.json.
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
  { rule: 'sync-only', tag: 'SYNC-ONLY', on: SYNC_HOME, selectors: SYNC_SELECTORS },
  { rule: 'db-singleton', tag: 'DB-SINGLETON', on: DB_HOME, selectors: [DB_SELECTOR] },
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
    { files: [CHANNEL_DELIVERY], off: ['channel-send'] },
    { files: senders, off: ['push-send-user'] },
    { files: [PUSH_SERVICE], off: ['push-send-user', 'push-send-web'] },
    { files: RIGHTS_HOME, off: RIGHTS_RULES },
    { files: SCHEMA_HOME, off: [...RIGHTS_RULES, 'sql-in-list', 'doc-content'] },
    { files: SYNC_EXEMPT, off: ['sync-only'] },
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
  for (const { rule, tag, selectors } of rules) {
    if (seen.has(rule)) throw new Error(`pattern rule ${rule} twice`);
    seen.add(rule);
    if (!/^[A-Z0-9][A-Z0-9-]*$/.test(tag)) throw new Error(`pattern rule ${rule}: tag ${tag} is not upper case`);
    const base = tag.toLowerCase();
    if (rule !== base && !rule.startsWith(`${base}-`)) throw new Error(`pattern rule ${rule} does not carry its tag ${tag}`);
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
