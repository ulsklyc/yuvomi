/**
 * Modul: MCP-Tools
 * Zweck: Tool-Set für den internen MCP-Endpoint in zwei bewusst getrennten Schichten:
 *   1. Kuratierte Kern-Tools, die die häufigsten Aktionen abdecken (Tasks,
 *      Shopping, Kalender lesen/anlegen). Die LESENDEN laufen in-process gegen
 *      SQLite - schnell und ohne laufenden Server testbar; sie teilen ihre
 *      Abfragen mit der REST-Seite (`visibleWhere`, der Kalender-Leser). Die
 *      SCHREIBENDEN gehen seit #2616 per Loopback durch ihre eigene Route:
 *      Standardpunkte, die eigenen Kategorien des Haushalts, der Listenstand
 *      und der Sofort-Sync entstehen dort, und eine zweite Fassung davon wich
 *      von der App ab, sobald eine von beiden sich bewegte.
 *      Die Werkzeuge fuer alltaegliche Aenderungen (#4173) stehen in
 *      everyday-tools.ts, auch ihre lesenden gehen durch die Route.
 *   2. EINE generische OpenAPI-Brücke (`list_api_operations`, `get_api_operation`,
 *      `read_api_operation`, `call_api_operation`), die jede dokumentierte
 *      REST-Operation erreichbar macht - ein Mechanismus statt hunderter
 *      handgepflegter Wrapper. `read_api_operation` ist davon der Teil, der nur
 *      liest: GET unter /api/v1, ohne die drei Klassen auf READ_DENIED_PATHS
 *      (Anmelde- und Verbindungswege, Antworten mit Zugangsdaten, die ganze
 *      Datenbank).
 *   Beide Schreibwege nutzen denselben authentifizierten Loopback
 *   (`internalApiRequest`: `fetch` → eigener HTTP-Server) und erben exakt die
 *   Rechte des aufrufenden Tokens; Rollen-, Scope- und CSRF-Prüfung greifen
 *   serverseitig auf `/api/v1/*` wie bei jedem anderen Client.
 * Abhängigkeiten: server/api/formats.ts, server/openapi.js,
 *                  server/scopes.js + server/authorize/ (Rechte-Durchsetzung)
 *
 * Architektur: Jedes Tool ist EIN Eintrag in der Registry (Definition + Handler
 *   zusammen) — daraus werden `tools/list` und der Dispatch abgeleitet, damit
 *   Name, Schema und Implementierung nicht auseinanderlaufen können.
 *
 * SCHREIBEN ÜBER MCP BRAUCHT EIN API-TOKEN ODER EIN MITGESCHICKTES CSRF-TOKEN:
 * `/mcp` liegt ausserhalb der /api/v1-Gates und kennt kein CSRF, die Route
 * dahinter schon (server/middleware/csrf.js nimmt nur `api_token` aus).
 */

import * as v from '../api/formats.ts';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { buildOpenApiSpec } from '../openapi.js';
import { authorize, visibleWhere } from '../authorize/index.ts';
import { AI_SCOPE_MODULES, isAiScopeModule, tokenAllows } from '../scopes.js';
import { todayKey } from '../utils/timezone.js';
import { taskScopeNeedsToday, taskScopeWhere } from '../services/task-scope.js';
import { getUpcomingEvents } from '../services/calendar-event-reader.js';
import { loadTagsFor, normalizeTags, tagKey } from '../utils/task-tags.js';
import { TASK_PRIORITIES } from '../services/task-fields.js';
import { readBindAddress, selfCallHost } from '../utils/bind-address.js';
import { createLogger } from '../logger.js';
import { createEverydayTools } from './everyday-tools.ts';

const log = createLogger('MCP');
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

// Dieselbe Liste wie die Route und das OpenAPI-Dokument (task-fields.js,
// #2810); die Kategorien stehen dagegen in der Datenbank und werden deshalb
// nicht hier aufgezählt (#2616).
const VALID_PRIORITIES = TASK_PRIORITIES;

/**
 * Fehler mit für den aufrufenden Client (LLM) sichtbarer Nachricht.
 *
 * Kommt er aus einer Routenantwort (`internalApiRequest`), tragen die vier
 * Felder deren Angaben - nur für Aufrufer im Prozess und Tests (#2616). Ein
 * MCP-Client sieht sie nie: `protocol.js` gibt nur `message` hinaus, `reason`
 * steht dort als `[reason: ...]` im Text, Pfad und Regel der `fields` als
 * `[fields: ...]` (#2810).
 */
class ToolError extends Error {
  /** @type {number|null} HTTP-Status der Routenantwort, sonst null. */
  status = null;
  /** @type {number|string|null} `code` der Routenantwort, sonst null. */
  code = null;
  /** @type {string|null} `reason` der Routenantwort, sonst null. */
  reason = null;
  /** @type {{ path: string, rule: string }[]|null} Pfad und Regel der abgewiesenen `fields`, sonst null. */
  fields = null;
}

/** So viele abgewiesene Felder nennt die Meldung, der Rest steht als "and N more". */
const MAX_NAMED_FIELDS = 10;

/**
 * Pfad und Regel je abgewiesenem Feld der Routenantwort (#2810), sonst null.
 * NUR diese zwei: kein `reason`, kein `value`, keine Ajv-`params` - nichts,
 * was Nutzdaten tragen kann, wandert in die Meldung.
 * @param {any} body
 * @returns {{ path: string, rule: string }[]|null}
 */
function refusedFields(body) {
  if (!body || !Array.isArray(body.fields)) return null;
  const fields = body.fields
    .filter((/** @type {any} */ f) => f && typeof f.path === 'string' && typeof f.rule === 'string')
    .map((/** @type {{ path: string, rule: string }} */ f) => ({ path: f.path, rule: f.rule }));
  return fields.length > 0 ? fields : null;
}

/**
 * ` [fields: <rule> at <path>, ...]` fuer die Meldung, hoechstens
 * MAX_NAMED_FIELDS Eintraege plus ", and N more"; ohne Felder ''.
 * @param {{ path: string, rule: string }[]|null} fields
 */
function fieldsNote(fields) {
  if (!fields) return '';
  const named = fields.slice(0, MAX_NAMED_FIELDS).map((f) => `${f.rule} at ${f.path}`);
  const more = fields.length - named.length;
  return ` [fields: ${named.join(', ')}${more > 0 ? `, and ${more} more` : ''}]`;
}

// --------------------------------------------------------
// Kern-Tools: lesend `(db, actorId, args)` in-process, schreibend
// `(ctx, args)` per Loopback durch die eigene Route (#2616).
// --------------------------------------------------------

function listTasks(db, actorId, args) {
  let sql = `
    SELECT t.id, t.title, t.status, t.priority, t.category, t.due_date, t.due_time,
      t.is_routine
    FROM tasks t
    WHERE ${taskScopeWhere('t', { includeFuture: !!args.include_future, bind: '@today' })}
      -- Sichtbarkeit (#474): kein Zugriff auf private/eingeschränkte Aufgaben
      -- anderer. Stand hier bisher nicht, obwohl die Termin-Abfrage sie führt -
      -- ein MCP-Token sah damit jede private Aufgabe des Haushalts, und mit den
      -- Tags (#586) käme deren Freitext gleich mit.
      AND ${visibleWhere('tasks', 't', '@me')}
  `;
  // Dieselbe Auswahl wie `GET /api/v1/tasks` und die Uebersicht (#825): eine
  // Automatisierung, die andere Aufgaben sieht als das UI, ist der Grund, aus
  // dem hier schon einmal die Sichtbarkeit nachgezogen werden musste.
  const params = { me: actorId };
  if (taskScopeNeedsToday({ includeFuture: !!args.include_future })) params.today = todayKey(db);
  // Das Archiv ist seit #688 eine eigene Achse (tasks.archived_at), kein
  // Statuswert mehr. `status: 'archived'` bleibt als Eingabe erlaubt und meint
  // unverändert „zeig mir die Ablage" - nur wird jetzt die Ablage gefragt und
  // nicht das Statusfeld, das es dort nie sauber ausdrücken konnte.
  if (args.status) {
    const s = v.oneOf(args.status, ['open', 'in_progress', 'done', 'archived'], 'status');
    if (s.error) throw new ToolError(s.error);
    if (args.status === 'archived') {
      sql += ' AND t.archived_at IS NOT NULL';
    } else {
      sql += ' AND t.status = @status AND t.archived_at IS NULL';
      params.status = args.status;
    }
  } else {
    // Ohne `status` heisst die Beschreibung "offen" (#3082): erledigte Aufgaben
    // werden nicht automatisch abgelegt, in einem Haushalt mit vielen erledigten
    // Aufgaben fuellten sie sonst das LIMIT, bevor eine offene mit spaeterem
    // Faelligkeitsdatum ueberhaupt gelesen wird. `status: 'done'` listet sie
    // weiterhin.
    sql += " AND t.status <> 'done' AND t.archived_at IS NULL";
  }
  // Tag-Filter, gleiche Semantik wie GET /api/v1/tasks: mehrere Tags engen
  // UND-verknüpft ein, die Schreibweise zählt nicht.
  //
  // Die Form wird ausdrücklich geprüft, statt sich auf das Schema zu verlassen:
  // callTool erzwingt es zur Laufzeit nicht, und normalizeTags macht aus einem
  // Unsinnswert stillschweigend eine leere Liste. Ein einschränkender Filter,
  // der bei Unsinn die VOLLE Liste liefert, ist die gefährliche Richtung - eine
  // Automatisierung handelte dann an fremden Aufgaben.
  if (args.tag !== undefined && args.tag !== null
      && !Array.isArray(args.tag) && typeof args.tag !== 'string') {
    throw new ToolError('tag must be an array of strings or a single string.');
  }
  const tags = normalizeTags(args.tag === undefined ? [] : [args.tag].flat());
  tags.forEach((tag, i) => {
    sql += ` AND EXISTS (SELECT 1 FROM task_tags tt WHERE tt.task_id = t.id AND tt.tag_key = @tag${i})`;
    params[`tag${i}`] = tagKey(tag);
  });
  sql += `
    ORDER BY CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END, t.due_date ASC, t.created_at DESC
    LIMIT 100
  `;
  const rows = db.prepare(sql).all(params);
  // Tags als Liste, nicht als group_concat-String: ein Tag darf selbst ein Komma
  // enthalten ("Haus, Hof"), eine verbundene Zeichenkette wäre nicht mehr
  // eindeutig trennbar.
  const tagMap = loadTagsFor(db, rows.map((r) => r.id));
  for (const row of rows) {
    row.tags = tagMap.get(row.id) ?? [];
    row.is_routine = row.is_routine === 1;
  }
  return rows;
}

// The slim field selection each write tool answers with, mapped out of the
// route's `data`. The route answers with the whole row - assignments, rotation,
// attachments, sync targets - and an LLM needs none of it; the selection lives
// here so it does not grow with the route's answer.
const TASK_FIELDS = ['id', 'title', 'status', 'priority', 'category', 'due_date', 'due_time', 'tags'];
const ITEM_FIELDS = ['id', 'name', 'quantity', 'category', 'is_checked'];
const EVENT_FIELDS = ['id', 'title', 'start_datetime', 'end_datetime', 'all_day', 'location'];

/**
 * Exactly the listed fields of `row`, in that order; a missing one is null.
 * @param {any} row
 * @param {readonly string[]} fields
 * @returns {Record<string, any>}
 */
function pickFields(row, fields) {
  /** @type {Record<string, any>} */
  const picked = {};
  for (const field of fields) picked[field] = row?.[field] ?? null;
  return picked;
}

/**
 * Only the fields the caller actually passed. A field left out stays out of the
 * request body, so the ROUTE's default applies - that is the whole point of
 * going through it (default points, fallback category, fallback visibility).
 *
 * `null` AND `''` COUNT AS NOT PASSED, exactly as they did before #2616: the
 * old tool read both through `v.str`/`v.oneOf`, which answer `null` for them. A
 * client that serializes an unset optional argument as `null` sends
 * `{ category: null }`, and the route reads that differently - `textShape`
 * WITHOUT `{ nullable: true }` makes it "category must be text.", a 400. `''`
 * passes the route's checks; until the task route read it itself
 * (`normalizeBlankTaskFields` in server/routes/tasks/crud.ts), its defaults
 * (`category = FALLBACK_CATEGORY`, `priority = 'none'`) applied to `undefined`
 * only: the row got the orphan key `''` (cleaned up by migration v114),
 * `priority: ''` ran into the CHECK as a 500, `description: ''` stored `''`
 * instead of NULL. Dropping `''` here keeps the tool independent of each
 * route's reading. No field of the three tool schemas is nullable, and none
 * gives `''` a meaning of its own.
 * @param {Record<string, any>} fields
 * @returns {Record<string, any>}
 */
function passedFields(fields) {
  /** @type {Record<string, any>} */
  const body = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value != null && value !== '') body[key] = value;
  }
  return body;
}

/**
 * A finite number in a TEXT field becomes its text, as the old tool's `v.str`
 * did with `String(val)`: `{ title: 42 }` created a task "42" before #2616, and
 * the route's `textShape` refuses a number. Only for the free-text fields -
 * a number as category or priority was refused before as well.
 * @param {any} value
 * @returns {any}
 */
function asText(value) {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
}

// The limit of the `Idempotency-Key` header, as server/middleware/idempotency.js
// draws it (MAX_KEY_LENGTH, printable ASCII). Named a second time instead of
// imported: that module pulls in server/db.js, and this layer stays testable
// without the database module; test:idempotency binds the two numbers. A value
// the route judges differently still gets the route's own 400 - this check only
// keeps `fetch` from throwing on a header value it cannot send.
const MAX_IDEMPOTENCY_KEY_LENGTH = 255;

/**
 * The extra request headers for a write tool: opt-in retry safety (#2616).
 * Without the argument no header goes out, so nothing changes for callers that
 * do not ask for it. NOT derived from the JSON-RPC id: a client counting its
 * ids up would get a promise it never ordered, and one reusing them would get a
 * 409 for a genuinely new task.
 * @param {any} args
 * @returns {{ 'Idempotency-Key': string }|undefined}
 */
function idempotencyHeader(args) {
  const raw = args.idempotency_key;
  // `''` like `null`: not given, as for every other optional field.
  if (raw === undefined || raw === null || raw === '') return undefined;
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key || key.length > MAX_IDEMPOTENCY_KEY_LENGTH || /[^\x20-\x7E]/.test(key)) {
    throw new ToolError(
      `idempotency_key must be printable ASCII, 1 to ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`,
    );
  }
  return { 'Idempotency-Key': key };
}

async function createTask(ctx, args) {
  // A missing or empty title is said here, in the route's own words (#2810):
  // the route checks the form of the body first, and there a missing title is
  // the schema's 400, whose message the tool answer carries without the
  // field. The sentence tells the model what to fix.
  if (args.title == null || args.title === '') throw new ToolError('title is required.');
  const data = await internalApiRequest(ctx, 'POST', '/api/v1/tasks', {
    // Validation, the category check and the fallbacks all belong to the route
    // (#2616): the fixed list here refused a household's own category and still
    // wrote a default key the household had deleted.
    payload: passedFields({
      title: asText(args.title),
      description: asText(args.description),
      category: args.category,
      priority: args.priority,
      due_date: args.due_date,
      due_time: args.due_time,
      // Tags travel along (#586). The route's setTags takes an array as well as
      // a comma-separated string - an LLM client sends one or the other.
      tags: args.tags,
    }),
    headers: idempotencyHeader(args),
  });
  return pickFields(data?.data, TASK_FIELDS);
}

function listShoppingItems(db, args) {
  let sql = `
    SELECT si.id, si.name, si.quantity, si.category, si.is_checked, sl.name AS list
    FROM shopping_items si
    JOIN shopping_lists sl ON sl.id = si.list_id
  `;
  if (args.include_checked !== true) sql += ' WHERE si.is_checked = 0';
  sql += ' ORDER BY si.created_at DESC LIMIT 200';
  return db.prepare(sql).all();
}

async function addShoppingItem(ctx, args) {
  // RESOLVING THE LIST BY NAME IS WHAT ONLY THIS TOOL CAN DO: the route knows
  // its id, not its name, and an LLM names lists the way a person does. Read
  // only, and the two messages stay word for word what they were.
  const list = args.list
    ? ctx.db.prepare('SELECT id, name FROM shopping_lists WHERE name = ? ORDER BY id LIMIT 1').get(String(args.list).trim())
    : ctx.db.prepare('SELECT id, name FROM shopping_lists ORDER BY id LIMIT 1').get();

  if (!list) {
    throw new ToolError(args.list
      ? `No shopping list named "${args.list}" found.`
      : 'No shopping list exists yet. Create one in the app first.');
  }

  const data = await internalApiRequest(ctx, 'POST', `/api/v1/shopping/${encodeURIComponent(list.id)}/items`, {
    // No category of our own any more (#2616): the route checks it against
    // `validCategoryNames()` and falls back on the household's own rule. The
    // fixed 'Sonstiges' here wrote a name a renamed household no longer had.
    // `name` always goes along, a missing one as `""` (#2810): the route
    // checks the form of the body first, and a missing field there is the
    // schema's 400 without a word about which field; `""` reaches the route's
    // own sentence `name is required.`, which tells the model what to fix.
    payload: { name: asText(args.name) ?? '', ...passedFields({ quantity: asText(args.quantity), category: args.category }) },
    headers: idempotencyHeader(args),
  });
  // `list` as a NAME: the route answers with the item row, which only carries
  // the list id. The name comes from the same row the id was resolved from.
  return { ...pickFields(data?.data, ITEM_FIELDS), list: list.name };
}

function listUpcomingEvents(db, actorId, args) {
  let limit = parseInt(args.limit, 10);
  if (!Number.isFinite(limit)) limit = 20;
  limit = Math.min(Math.max(limit, 1), 100);
  // Reuse the calendar/dashboard service so recurrence expansion, EXDATEs,
  // displayed moved children and visibility stay one contract across REST and
  // MCP. fromToday preserves this tool's existing calendar-day boundary.
  return getUpcomingEvents(db, {
    userId: actorId,
    limit,
    // The shared reader bounds eligible occurrences per series by limit.
    windowDays: null,
    fromToday: true,
  }).map((event) => ({
    id: event.id,
    title: event.title,
    start_datetime: event.start_datetime,
    end_datetime: event.end_datetime,
    all_day: event.all_day,
    location: event.location,
    // The marker of a series (#4173), with what the occurrence route needs. A
    // moved occurrence carries its own `series_id` and `recurrence_id` below.
    ...(event.is_occurrence_override || event.recurrence_rule ? {
      is_recurring: true,
      series_id: event.id,
      recurrence_id: event.recurrence_identity,
    } : {}),
    ...(event.is_occurrence_override ? {
      series_id: event.series_id,
      recurrence_id: event.recurrence_id,
      is_occurrence_override: true,
      assignment_owner_id: event.assignment_owner_id,
      attachment_owner_id: event.attachment_owner_id,
      reminder_owner_id: event.reminder_owner_id,
      reminder_anchor_start: event.reminder_anchor_start,
    } : {}),
  }));
}

async function createEvent(ctx, args) {
  // A missing or empty start is said here, in the route's own words (#2810):
  // the route checks the form of the body first, and there a missing or
  // empty `start_datetime` is the schema's 400, whose message the tool
  // answer carries without the field. The sentence tells the model what to fix.
  if (args.start_datetime == null || args.start_datetime === '') throw new ToolError('start_datetime is required.');
  const data = await internalApiRequest(ctx, 'POST', '/api/v1/calendar', {
    // The same path as any other client (#1364 included): a `Z` or an offset -
    // the obvious form for an LLM client - is converted into the household zone
    // instead of being cut off, and for an all-day event only the date counts.
    // The route does that itself, and since #2616 it is the ONLY place that
    // does; it also flushes a waiting sync target right away.
    payload: passedFields({
      title: asText(args.title),
      description: asText(args.description),
      start_datetime: args.start_datetime,
      end_datetime: args.end_datetime,
      // THE TOOL'S OWN COERCION STAYS. The route reads `!!req.body.all_day`,
      // so every truthy value counts - the string "false" would turn a 09:30
      // appointment into an all-day entry and drop its time. This tool has
      // always accepted only the boolean `true`, and its schema says `boolean`.
      all_day: args.all_day == null ? undefined : args.all_day === true,
      location: asText(args.location),
    }),
    headers: idempotencyHeader(args),
  });
  return pickFields(data?.data, EVENT_FIELDS);
}

// --------------------------------------------------------
// OpenAPI-Brücke: EIN generischer Zugang zur gesamten REST-API.
// Der Loopback re-authentifiziert über die weitergereichten Header des
// eingehenden MCP-Requests, daher erbt jeder Aufruf die Rechte des Tokens.
// --------------------------------------------------------

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);

// Die OpenAPI-Spec ist zur Laufzeit statisch (hängt nur an der Paketversion) —
// einmal ableiten und cachen statt bei jedem Tool-Aufruf neu zu bauen.
let cachedOperations = null;
/** @type {Set<string>|null} */
let cachedExcluded = null;

// OpenAPI-Operationen mit `x-mcp-exclude: true` gibt es fuer die Bruecke nicht:
// weder in list_api_operations noch ueber call_api_operation. Gedacht fuer
// Routen, die ein Token ohnehin abweisen (Modul installieren/loeschen: nur aus
// einer Browser-Sitzung) - ein Assistent soll keinen Schritt planen, den er nie
// ausfuehren kann. Die Route selbst bleibt die eigentliche Grenze.
const MCP_EXCLUDE = 'x-mcp-exclude';

function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function openApiSpec() {
  return buildOpenApiSpec(null, pkg.version);
}

function operationKey(method, path) {
  const parts = [];
  for (const segment of path.replace(/^\/+|\/+$/g, '').split('/')) {
    if (segment === 'api' || segment === 'v1') continue;
    if (segment.startsWith('{') && segment.endsWith('}')) {
      parts.push('by', segment.slice(1, -1));
    } else {
      parts.push(segment);
    }
  }
  return `${method.toLowerCase()}_${parts.join('_') || 'root'}`
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_')
    .toLowerCase();
}

function openApiOperations() {
  if (cachedOperations) return cachedOperations;
  const spec = openApiSpec();
  const operations = new Map();
  const excluded = new Set();
  const used = new Map();
  for (const [path, pathItem] of Object.entries(spec.paths || {})) {
    for (const [method, operation] of Object.entries(pathItem || {})) {
      if (!HTTP_METHODS.has(method.toLowerCase()) || !operation || typeof operation !== 'object') continue;
      let key = operationKey(method, path);
      const count = (used.get(key) || 0) + 1;
      used.set(key, count);
      if (count > 1) key = `${key}_${count}`;
      // Erst NACH der Zaehlung: so behalten die uebrigen Operationen dieselben
      // Schluessel, ob die ausgeschlossene nun mitzaehlt oder nicht.
      if (operation[MCP_EXCLUDE] === true) {
        excluded.add(key);
        excluded.add(`${method.toUpperCase()} ${path}`);
        continue;
      }
      const parameters = Array.isArray(operation.parameters) ? operation.parameters : [];
      const requestBody = operation.requestBody && typeof operation.requestBody === 'object' ? operation.requestBody : {};
      const content = requestBody.content && typeof requestBody.content === 'object' ? requestBody.content : {};
      operations.set(key, {
        operation_key: key,
        method: method.toUpperCase(),
        path,
        tag: (operation.tags || [''])[0],
        summary: operation.summary || '',
        description: operation.description || '',
        parameters,
        path_parameters: parameters.filter((p) => p.in === 'path').map((p) => p.name),
        query_parameters: parameters.filter((p) => p.in === 'query').map((p) => p.name),
        header_parameters: parameters.filter((p) => p.in === 'header' && p.name !== 'X-CSRF-Token').map((p) => p.name),
        request_body_required: Boolean(requestBody.required),
        request_content_types: Object.keys(content),
        authenticated: Boolean(operation.security),
      });
    }
  }
  cachedOperations = operations;
  cachedExcluded = excluded;
  return operations;
}

function excludedOperation(keyOrMethodPath) {
  openApiOperations();
  return cachedExcluded?.has(keyOrMethodPath) === true;
}

function publicOperationView(operation, includeParameters = false) {
  const view = {
    operation_key: operation.operation_key,
    method: operation.method,
    path: operation.path,
    tag: operation.tag,
    summary: operation.summary,
    path_parameters: operation.path_parameters,
    query_parameters: operation.query_parameters,
    request_body_required: operation.request_body_required,
    request_content_types: operation.request_content_types,
    authenticated: operation.authenticated,
  };
  if (includeParameters) {
    view.parameters = operation.parameters;
    view.description = operation.description;
    view.header_parameters = operation.header_parameters;
  }
  return view;
}

function resolveOpenApiOperation({ operation_key: key, method, path }) {
  const operations = openApiOperations();
  if (key) {
    const operation = operations.get(key);
    if (!operation && excludedOperation(key)) {
      throw new ToolError(`Operation ${key} is not available through MCP. Use the web interface.`);
    }
    if (!operation) throw new ToolError(`Unknown operation_key: ${key}`);
    return operation;
  }
  if (!method || !path) throw new ToolError('Pass operation_key, or pass both method and path.');
  const normalizedMethod = String(method).toUpperCase();
  const normalizedPath = String(path).startsWith('/') ? String(path) : `/${path}`;
  for (const operation of operations.values()) {
    if (operation.method === normalizedMethod && operation.path === normalizedPath) return operation;
  }
  if (excludedOperation(`${normalizedMethod} ${normalizedPath}`)) {
    throw new ToolError(`${normalizedMethod} ${normalizedPath} is not available through MCP. Use the web interface.`);
  }
  throw new ToolError(`OpenAPI operation not found for ${normalizedMethod} ${normalizedPath}`);
}

/**
 * "." or ".." as a segment of its own, plain or percent-encoded once: the call
 * may go through a reverse proxy (BASE_URL) that decodes it and resolves it.
 * @param {string} value
 */
function hasDotSegment(value) {
  return value.replace(/%2e/gi, '.').split(/[\\/]|%2f|%5c/i).some((segment) => segment === '.' || segment === '..');
}

/** @param {string} segment */
const isParameter = (segment) => segment.startsWith('{');

/**
 * Does the path belong to another operation of this method? Either the value hit
 * its fixed segment, `/calendar/feed` for `/calendar/{id}`, or it holds a slash
 * and reaches a route below, `/tasks/7/comments/3` for `/tasks/{id}` - once a
 * reverse proxy decodes it. Compared like Express: without case, and without
 * empty segments.
 * Where both templates have a fixed segment of their own, the first one counts:
 * a tag may be called "documents", but no task id is called "tags".
 * @param {{ method: string, path: string }} operation
 * @param {string} rendered
 */
function hitsNeighbour(operation, rendered) {
  const own = operation.path.split('/').filter(Boolean);
  const values = decodeURIComponent(rendered).toLowerCase().split('/').filter(Boolean);
  const routes = [...openApiOperations().values()].map(({ method, path }) => `${method} ${path}`);
  return [...routes, ...(cachedExcluded ?? [])].some((route) => {
    const [method, path] = route.split(' ');
    if (method !== operation.method || !path || path === operation.path) return false;
    const other = path.split('/').filter(Boolean);
    if (other.length !== values.length) return false;
    if (!other.every((segment, i) => isParameter(segment) || segment.toLowerCase() === values[i])) return false;
    const first = own.findIndex((segment, i) => isParameter(segment) !== isParameter(other[i] ?? '{'));
    return first === -1 || isParameter(own[first]);
  });
}

/**
 * Fills the template. The request must go to exactly this route: a client shows
 * and approves the operation by its template, so a value never picks another one.
 * @param {{ method: string, path: string }} operation
 * @param {any} [pathParams]
 * @returns {string}
 */
function renderPath(operation, pathParams = {}) {
  const { path } = operation;
  const rendered = path.replace(/\{([^}]+)\}/g, (_match, name) => {
    const value = String(pathParams[name] ?? '');
    if (!value) throw new ToolError(`Missing path parameter: ${name}`);
    if (!value.isWellFormed()) throw new ToolError(`Path parameter ${name} is not valid text.`);
    // Slashes alone are an empty segment to a proxy that decodes and merges them.
    if (hasDotSegment(value) || /^\/+$/.test(value)) throw new ToolError(`A path parameter of ${path} leads to a different route.`);
    return encodeURIComponent(value);
  });
  if (hitsNeighbour(operation, rendered)) {
    throw new ToolError(`A path parameter of ${path} leads to a different route.`);
  }
  return rendered;
}

/**
 * GET operations `read_api_operation` refuses. A named list, not "whatever has a
 * side effect": the meal plan, birthdays and the budget derive rows while
 * reading and are exactly what an assistant should read. Three classes are on
 * it, because a tool with `readOnlyHint` may run without asking:
 *   1. sign-in and connection flows, which belong into a browser (with the
 *      status route of the SSO link),
 *   2. answers that carry a credential (a masked or absent one does not count),
 *   3. the whole database.
 * An export of one module is none of them: module rights and scopes decide there.
 * test:mcp-annotations holds every entry against the live OpenAPI spec, so a
 * renamed route turns it red instead of silently opening.
 * @type {ReadonlySet<string>}
 */
const READ_DENIED_PATHS = new Set([
  // 1. Sign-in and connection flows.
  '/api/v1/auth/oidc/start',
  '/api/v1/auth/oidc/callback',
  '/api/v1/auth/oidc/link',
  '/api/v1/calendar/google/auth',
  '/api/v1/calendar/google/callback',
  '/api/v1/calendar/outlook/auth',
  '/api/v1/calendar/outlook/callback',
  '/api/v1/documents/storage/google-drive/auth',
  '/api/v1/documents/storage/google-drive/callback',
  // 2. Answers that carry a credential: the database key,
  '/api/v1/backup/database-key',
  // an ICS feed address: whoever has it reads the feed without signing in,
  '/api/v1/calendar/feed',
  '/api/v1/calendar/calendars',
  '/api/v1/health/cycle/feed',
  '/api/v1/birthdays/feed',
  '/api/v1/inventory/deadlines-feed',
  '/api/v1/meals/feed',
  '/api/v1/schedule/feed',
  '/api/v1/waste/feed',
  // the address of someone else's service, with its secret often in the path: a
  // subscribed calendar, a waste collection source, a Discord or Slack webhook.
  '/api/v1/calendar/subscriptions',
  '/api/v1/waste/sources',
  '/api/v1/waste/sources/{id}',
  '/api/v1/notifications/channels',
  // 3. The whole database.
  '/api/v1/backup/database',
]);

// The same list as patterns: a rendered path has a value where the entry has {id}.
const READ_DENIED = [...READ_DENIED_PATHS]
  .map((path) => new RegExp(`^${path.replace(/\{[^}]+\}/g, '[^/]+')}$`));

/**
 * Throws unless `read_api_operation` may read this path. Compared the way the
 * request can arrive: Express ignores case and a trailing slash, and a reverse
 * proxy behind MCP_INTERNAL_BASE_URL may decode the %2F of a parameter.
 * @param {string} path template or rendered path
 * @param {string} name operation as the message names it (never a parameter value)
 */
function assertReadablePath(path, name) {
  const seen = posix.normalize(decodeURIComponent(path)).replace(/\/+$/, '').toLowerCase();
  if (!seen.startsWith('/api/v1/')) {
    throw new ToolError(`read_api_operation only reads operations under /api/v1, not ${name}.`);
  }
  if (READ_DENIED.some((denied) => denied.test(seen))) {
    throw new ToolError(`${name} is not available through read_api_operation. Use the web interface.`);
  }
}

/**
 * The path `read_api_operation` requests; throws for everything it does not
 * read, so nothing refused here ever reaches the loopback.
 * @param {{ method: string, path: string }} operation
 * @param {any} pathParams
 * @returns {string}
 */
function readablePath(operation, pathParams) {
  const name = `${operation.method} ${operation.path}`;
  if (operation.method !== 'GET') {
    throw new ToolError(`read_api_operation only runs GET operations, not ${name}. Use call_api_operation for it.`);
  }
  assertReadablePath(operation.path, name);
  const path = renderPath(operation, pathParams);
  assertReadablePath(path, name);
  return path;
}

function contentBytes(contentData) {
  let raw = String(contentData || '').trim();
  if (raw.startsWith('data:')) {
    const match = raw.match(/^data:[^;,]+;base64,(.+)$/is);
    if (!match) throw new ToolError('content_data must be a valid base64 data URL.');
    raw = match[1];
  }
  raw = raw.replace(/\s+/g, '');
  if (!raw) throw new ToolError('content_data is required.');
  return Buffer.from(raw, 'base64');
}

// Serialisiert den JSON-Body. MCP-Clients, die Tool-Argumente typkoerzieren,
// schicken das Payload bereits als JSON-Text — der wird durchgereicht statt ein
// zweites Mal kodiert, sonst käme beim Server ein String-Primitive an, das
// `express.json({ strict: true })` ablehnt.
function jsonBody(payload) {
  if (typeof payload !== 'string') return JSON.stringify(payload ?? {});
  const trimmed = payload.trim();
  if (!trimmed) return '{}';
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new ToolError('payload must be a JSON object (or a string containing one).');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new ToolError('payload must be a JSON object (or a string containing one).');
  }
  return JSON.stringify(parsed);
}

// #2744: dieselbe Typkoerzierung wie bei `payload` (#599), hier für `path_params`
// und `query`. Ein Client, der jedes objektwertige Tool-Argument gleich behandelt,
// schickt sie als JSON-Text - `renderPath()` suchte dann `"itemId"` auf einem
// String statt einem Objekt und meldete "Missing path parameter", ohne dass
// `path_params` wirklich fehlte.
/**
 * @param {unknown} value
 * @param {string} label
 * @returns {any}
 */
function jsonObjectArg(value, label) {
  if (value === undefined || value === null) return {};
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return {};
    try {
      value = JSON.parse(trimmed);
    } catch {
      throw new ToolError(`${label} must be a JSON object (or a string containing one).`);
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ToolError(`${label} must be a JSON object (or a string containing one).`);
  }
  return value;
}

/**
 * How a connected AI app signs an internal call in: headers for exactly this
 * method and target (path and query), and `done` for when it is over.
 * @typedef {(method: string, target: string) => { headers: Record<string, string>, done: () => void }} InternalPass
 */

/** Is this a connected AI app (#4197)? @param {any} actor */
const isConnection = (actor) => actor?.connectionId != null;

/**
 * @param {{ direct?: boolean }} [options] `direct`: never by way of BASE_URL. For a
 *   connected AI app that is always the public address, and its one-time pass has
 *   no business in front of a proxy that may log it. An operator's own proxy for
 *   Node (NODE_USE_ENV_PROXY) still applies, `fetch` follows it: NO_PROXY has to
 *   name this address then.
 */
function internalBaseUrl({ direct = false } = {}) {
  return (
    process.env.MCP_INTERNAL_BASE_URL
    || (direct ? '' : process.env.BASE_URL)
    // Dieselbe Adresse, auf der server/index.js lauscht: bindet der Server nur
    // an eine LAN-Adresse, ginge ein Aufruf an 127.0.0.1 ins Leere.
    || `http://${selfCallHost(readBindAddress(process.env.BIND_ADDRESS))}:${process.env.PORT || 3000}`
  ).replace(/\/+$/, '');
}

// Reicht die Authentifizierung des eingehenden MCP-Requests an den Loopback
// weiter (Bearer-Token, API-Key, Session-Cookie samt CSRF-Token).
function forwardedAuthHeaders(ctx) {
  const headers = {};
  const source = ctx.requestHeaders || {};
  const auth = source.authorization || source.Authorization;
  const apiKey = source['x-api-key'] || source['X-API-Key'] || source['api-key'] || source['API-Key'];
  const cookie = source.cookie || source.Cookie;
  const csrf = source['x-csrf-token'] || source['X-CSRF-Token'];
  if (auth) headers.Authorization = auth;
  if (apiKey) headers['X-API-Key'] = apiKey;
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers['X-CSRF-Token'] = csrf;
  return headers;
}

// Obergrenze für inline durchgereichte Binärantworten. Die Brücke base64-kodiert
// den Body für die JSON-RPC-Antwort — ein LLM kann mit größeren Blobs ohnehin
// nichts anfangen, und ohne Deckel würde ein großes Backup/Dokument mehrere
// Vollkopien im Prozess allokieren (OOM-Risiko). Große Downloads laufen weiter
// über die dedizierte, streamende REST-Route.
const MAX_BINARY_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MiB

// Liest einen Binär-Response speicherbeschränkt: verwirft früh anhand von
// Content-Length und bricht sonst den Stream ab, sobald der Deckel überschritten
// wird — es wird also nie mehr als der Deckel gepuffert.
async function readCappedBinary(response, cap = MAX_BINARY_RESPONSE_BYTES) {
  const tooLarge = (size) => new ToolError(
    `Binary response too large for the MCP bridge (${size} bytes, max ${cap}). `
    + 'Use the dedicated download route directly instead.',
  );

  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > cap) throw tooLarge(declared);

  const reader = response.body && typeof response.body.getReader === 'function'
    ? response.body.getReader()
    : null;
  if (!reader) {
    // Kein Stream-Reader (z. B. im Test): puffern und danach prüfen.
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > cap) throw tooLarge(buffer.length);
    return buffer;
  }

  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw tooLarge(total);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

// Die Zusatzkoepfe, die ein Werkzeug mitgeben darf (klein geschrieben). Eine
// Erlaubnisliste statt einer Reihenfolge: nur so kann ein Zusatzkopf die
// weitergereichte Authentifizierung in KEINER Schreibweise beruehren.
const EXTRA_REQUEST_HEADERS = new Set(['idempotency-key']);

/**
 * The sign-in of one loopback call. A connected AI app gets its one-time pass and
 * nothing that came in with its request; without a pass it signs in as nobody.
 * @param {{ actor?: any, requestHeaders?: object, internalPass?: InternalPass }} ctx
 * @param {string} method @param {URL} url
 * @returns {{ headers: Record<string, string>, done: () => void }}
 */
function loopbackSignIn(ctx, method, url) {
  if (!isConnection(ctx.actor)) return { headers: forwardedAuthHeaders(ctx), done: () => {} };
  if (!ctx.internalPass) throw new Error('A connected AI app has no pass for an internal call.');
  return ctx.internalPass(method, `${url.pathname}${url.search}`);
}

/**
 * Ein authentifizierter Loopback-Aufruf auf die eigene REST-API.
 * @param {{ actor?: any, requestHeaders?: object, internalPass?: InternalPass }} ctx
 * @param {string} method
 * @param {string} path
 * @param {{ query?: object, payload?: any, contentData?: string, contentType?: string, headers?: object }} [options]
 * @returns {Promise<any>} der geparste Antwortrumpf
 * @throws {ToolError} bei `!response.ok`, mit `status`, `code`, `reason` und `fields`
 */
async function internalApiRequest(ctx, method, path, {
  query, payload, contentData, contentType, headers: extraHeaders,
} = {}) {
  const direct = isConnection(ctx.actor);
  const url = new URL(path, `${internalBaseUrl({ direct })}/`);
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) url.searchParams.append(key, String(item));
    } else {
      url.searchParams.set(key, String(value));
    }
  }

  // Nur gelistete Zusatzkoepfe, die Auth danach: die Reihenfolge allein reicht
  // nicht, `fetch` fasst `authorization` und `Authorization` zu EINEM Kopf mit
  // beiden Werten zusammen.
  /** @type {Record<string, string>} */
  const allowed = { Accept: 'application/json' };
  for (const [name, value] of Object.entries(extraHeaders || {})) {
    if (EXTRA_REQUEST_HEADERS.has(name.toLowerCase())) allowed[name] = value;
  }
  /** @type {Record<string, string>} */
  const headers = { ...allowed };
  /** @type {RequestInit} */
  const options = { method, headers, ...(direct ? { redirect: 'error' } : {}) };
  if (contentData !== undefined && contentData !== null) {
    options.body = contentBytes(contentData);
    headers['Content-Type'] = contentType || 'application/octet-stream';
  } else if (!['GET', 'HEAD'].includes(method.toUpperCase()) && payload !== undefined) {
    options.body = jsonBody(payload);
    headers['Content-Type'] = 'application/json';
  }

  // EIN TRANSPORTFEHLER IST EINE MELDUNG, KEIN INTERNER FEHLER. Der Loopback
  // folgt `MCP_INTERNAL_BASE_URL`, sonst `BASE_URL` - und das ist auf vielen
  // Installationen die oeffentliche Adresse hinter einem Reverse Proxy, die aus
  // dem Prozess selbst nicht erreichbar sein muss. Ohne diesen Fang wirft
  // `fetch` einen TypeError, und der Aufrufer liest "Internal error executing
  // tool." - ein Satz, aus dem niemand den Namen der Einstellung errät. Die
  // Meldung ist fest: weder der Text der Bibliothek (Regel ERROR-TEXT) noch die
  // interne Adresse geht hinaus. Der Originalfehler bleibt als `cause` am Fehler.
  //
  // Der Betreiber sieht ihn im Log: Ursache und Basisadresse, diese ohne
  // Zugangsdaten aus der URL, und keine Koepfe - die tragen das weitergereichte
  // Token oder den Session-Cookie. Pfad und Query der Anfrage bleiben draussen.
  let response;
  const signIn = loopbackSignIn(ctx, method, url);
  Object.assign(headers, signIn.headers);
  try {
    response = await fetch(url, options);
  } catch (cause) {
    const base = new URL(`${internalBaseUrl({ direct })}/`);
    base.username = '';
    base.password = '';
    base.search = '';
    base.hash = '';
    // Name and code only, never the cause's text: undici quotes an invalid
    // header value in its message, and the headers carry the forwarded token.
    log.warn('Loopback to the own API failed', {
      base: base.href.replace(/\/+$/, ''),
      cause: cause instanceof Error ? cause.name : typeof cause,
      code: cause?.cause?.code,
    });
    throw new ToolError(
      'Could not reach the Yuvomi API from the server itself. '
      + 'Set MCP_INTERNAL_BASE_URL to an address the app can reach locally '
      + '(for example http://127.0.0.1:3000).',
      { cause },
    );
  } finally {
    signIn.done();
  }
  if (direct && response.status === 401) {
    throw new ToolError('Yuvomi did not accept its own internal request. Either this connection has just ended, or '
      + 'the request did not arrive as it was sent: then set MCP_INTERNAL_BASE_URL to an address without a proxy in between.');
  }
  const responseContentType = response.headers.get('content-type') || '';
  let data;
  if (responseContentType.includes('application/json')) {
    data = await response.json().catch(() => null);
  } else if (responseContentType.startsWith('text/') || responseContentType.includes('text/calendar')) {
    data = { text: await response.text(), content_type: responseContentType };
  } else {
    const buffer = await readCappedBinary(response);
    data = buffer.length
      ? {
          content_base64: buffer.toString('base64'),
          content_type: responseContentType,
          content_length: buffer.length,
        }
      : null;
  }

  if (!response.ok) {
    const body = data && typeof data === 'object' ? /** @type {any} */ (data) : null;
    const message = body && body.error ? body.error : `HTTP ${response.status}`;
    // `reason` ist der maschinenlesbare Grund der Route (#1607): derselbe 403
    // heisst "kein Modulzugriff", "nur lesen" oder "CSRF fehlt", und der
    // englische Satz allein sagt dem Aufrufer nicht, was er aendern soll. Steht
    // einer in der Antwort, haengt er sichtbar an der Meldung; ohne ihn bleibt
    // der Text Zeichen fuer Zeichen der von vorher.
    const reason = body && typeof body.reason === 'string' ? body.reason : null;
    const fields = refusedFields(body);
    const error = new ToolError(`${reason ? `${message} [reason: ${reason}]` : `${message}`}${fieldsNote(fields)}`);
    error.status = response.status;
    error.code = body && body.code !== undefined ? body.code : null;
    error.reason = reason;
    error.fields = fields;
    throw error;
  }
  return data;
}

// --------------------------------------------------------
// Registry: Definition + Handler je Tool an EINER Stelle.
// `handler(ctx, args)` mit ctx = { db, actor, requestHeaders }; der Akteur kommt
// aus server/authorize/ (`actorFromRequest`), die Handler lesen `actor.userId`.
// --------------------------------------------------------

// One wording for every creating tool (#2616): the same promise, so a client
// that learned it on one tool can use it on the next.
const IDEMPOTENCY_KEY_SCHEMA = {
  type: 'string',
  description: 'Optional retry safety: repeating the call with the same key does not create a second row but returns the first answer. Printable ASCII, at most 255 characters. Leave it out and every call creates its own row; reusing a key for different content is an error.',
};

// Hints for the client (MCP ToolAnnotations): may this run without asking? They
// describe and never decide - scopes, module rights and roles do that. All four
// are always set, because the defaults of the spec are the alarming ones
// (destructive and open world). `openWorldHint` is true where a call can leave
// the instance: a new event or shopping item may sync to a connected account,
// and some GET routes ask an outside service (weather, geocoding).
const READS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
// Not idempotent: `idempotency_key` is optional, without it a repeat adds a row.
const ADDS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

const CORE_TOOLS = [
  {
    name: 'list_tasks',
    title: 'List tasks',
    annotations: READS,
    description: 'List the family\'s current top-level tasks (open by default). Optionally filter by status and tags. Each task carries its tags; tags are free-form labels mirrored from CalDAV task lists and are distinct from the single category a task has. A task with is_routine true is a routine: with a due date in the past it waits to be done and is not overdue.',
    scope: { module: 'tasks', access: 'read' },
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'in_progress', 'done', 'archived'], description: 'Filter by task status. "archived" is not a status but the separate archive: it lists the filed-away tasks with whatever status they carry.' },
        include_future: { type: 'boolean', description: 'Include tasks that only start at a later date. Left out by default, matching the app: a task with a start date next week is not up yet.' },
        tag: {
          type: 'array',
          items: { type: 'string' },
          description: 'Filter by tags. Several tags narrow the list (a task must carry all of them). Case-insensitive.',
        },
      },
    },
    handler: (ctx, args) => listTasks(ctx.db, ctx.actor.userId, args),
  },
  {
    name: 'create_task',
    title: 'Create task',
    annotations: ADDS,
    description: 'Create a new task on the family planner.',
    scope: { module: 'tasks', access: 'write' },
    inputSchema: {
      type: 'object',
      properties: {
        title:       { type: 'string', description: 'Short task title (required).' },
        description: { type: 'string', description: 'Optional longer description.' },
        // No enum: a household manages its own categories, and a fixed list
        // refused them while still accepting a default key the household had
        // deleted (#2616).
        category:    { type: 'string', description: 'Optional category key. The valid keys are the household\'s own task categories, as listed by list_tasks and by GET /api/v1/tasks/categories; left out, the task falls back on "misc".' },
        priority:    { type: 'string', enum: VALID_PRIORITIES, description: 'Optional priority (default none).' },
        due_date:    { type: 'string', description: 'Optional due date, format YYYY-MM-DD.' },
        due_time:    { type: 'string', description: 'Optional due time, format HH:MM.' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional free-form tags. Unlike the single category, a task can carry many. Mirrored to CATEGORIES on CalDAV task lists.',
        },
        idempotency_key: IDEMPOTENCY_KEY_SCHEMA,
      },
      required: ['title'],
    },
    handler: createTask,
  },
  {
    name: 'list_shopping_items',
    title: 'List shopping items',
    annotations: READS,
    description: 'List shopping items across all lists (unchecked by default).',
    scope: { module: 'shopping', access: 'read' },
    inputSchema: {
      type: 'object',
      properties: {
        include_checked: { type: 'boolean', description: 'Also include already-checked items.' },
      },
    },
    handler: (ctx, args) => listShoppingItems(ctx.db, args),
  },
  {
    name: 'add_shopping_item',
    title: 'Add shopping item',
    annotations: { ...ADDS, openWorldHint: true },
    description: 'Add an item to a shopping list. Uses the first list if none is named.',
    scope: { module: 'shopping', access: 'write' },
    inputSchema: {
      type: 'object',
      properties: {
        name:     { type: 'string', description: 'Item name (required).' },
        quantity: { type: 'string', description: 'Optional quantity, e.g. "2" or "500 g".' },
        category: { type: 'string', description: 'Optional category name. The valid names are the household\'s own shopping categories, as listed by list_shopping_items and by GET /api/v1/shopping/categories.' },
        list:     { type: 'string', description: 'Optional target list name.' },
        idempotency_key: IDEMPOTENCY_KEY_SCHEMA,
      },
      required: ['name'],
    },
    handler: addShoppingItem,
  },
  {
    name: 'list_upcoming_events',
    title: 'List upcoming events',
    annotations: READS,
    description: 'List upcoming calendar events from today onward. An event with is_recurring true is one occurrence of a series: every occurrence has its own recurrence_id, and series_id is shared by all of them. An event without is_recurring stands alone. Pass id and recurrence_id on to update_event to change just that occurrence. A synced series may refuse that: then tell the user, and never change the whole series instead.',
    scope: { module: 'calendar', access: 'read' },
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Max number of events (1-100, default 20).' },
      },
    },
    handler: (ctx, args) => listUpcomingEvents(ctx.db, ctx.actor.userId, args),
  },
  {
    name: 'create_event',
    title: 'Create calendar event',
    annotations: { ...ADDS, openWorldHint: true },
    description: 'Create a calendar event.',
    scope: { module: 'calendar', access: 'write' },
    inputSchema: {
      type: 'object',
      properties: {
        title:          { type: 'string', description: 'Event title (required).' },
        start_datetime: { type: 'string', description: 'Start, format YYYY-MM-DD or YYYY-MM-DDTHH:MM in household wall-clock time (required). A value with Z or a numeric offset is converted into the household time zone; for all-day events only its date counts.' },
        end_datetime:   { type: 'string', description: 'Optional end, same format as start.' },
        all_day:        { type: 'boolean', description: 'Whether the event lasts all day.' },
        location:       { type: 'string', description: 'Optional location.' },
        description:    { type: 'string', description: 'Optional description.' },
        idempotency_key: IDEMPOTENCY_KEY_SCHEMA,
      },
      required: ['title', 'start_datetime'],
    },
    handler: createEvent,
  },
];

// Generische Brücke — hält die Tool-Liste schlank und deckt trotzdem die
// gesamte dokumentierte API ab, ohne pro Route einen Wrapper zu pflegen.
const OPENAPI_TOOLS = [
  {
    name: 'list_api_operations',
    title: 'List API operations',
    annotations: READS,
    description: 'List the Yuvomi REST API operations. Run a GET operation with read_api_operation, any other with call_api_operation.',
    inputSchema: {
      type: 'object',
      properties: {
        tag: { type: 'string', description: 'Optional OpenAPI tag filter (e.g. Budget, Calendar).' },
        search: { type: 'string', description: 'Optional text search across key, path, tag and summary.' },
        include_parameters: { type: 'boolean', description: 'Include full OpenAPI parameter metadata.' },
      },
    },
    handler: (_ctx, args) => {
      const tagFilter = args.tag ? normalizeText(args.tag) : '';
      const searchFilter = args.search ? normalizeText(args.search) : '';
      const operations = [];
      for (const operation of openApiOperations().values()) {
        const haystack = normalizeText([
          operation.operation_key,
          operation.method,
          operation.path,
          operation.tag,
          operation.summary,
          operation.description,
        ].join(' '));
        if (tagFilter && normalizeText(operation.tag) !== tagFilter) continue;
        if (searchFilter && !haystack.includes(searchFilter)) continue;
        operations.push(publicOperationView(operation, args.include_parameters === true));
      }
      operations.sort((a, b) => `${a.tag} ${a.path} ${a.method}`.localeCompare(`${b.tag} ${b.path} ${b.method}`));
      return { count: operations.length, operations };
    },
  },
  {
    name: 'get_api_operation',
    title: 'Get API operation details',
    annotations: READS,
    description: 'Return OpenAPI metadata for one Yuvomi API operation key.',
    inputSchema: {
      type: 'object',
      properties: {
        operation_key: { type: 'string', description: 'Operation key returned by list_api_operations.' },
      },
      required: ['operation_key'],
    },
    handler: (_ctx, args) => publicOperationView(resolveOpenApiOperation(args), true),
  },
  {
    name: 'read_api_operation',
    title: 'Read from the API',
    annotations: { ...READS, openWorldHint: true },
    description: 'Read from the Yuvomi REST API: runs a GET operation under /api/v1 from the live OpenAPI spec and never sends a request body. Runs with the permissions of the authenticated MCP token. Sign-in and account connection redirects are not available here, nor are routes that answer with a secret: calendar feed and subscription addresses, waste sources, notification channels, the database download and its key.',
    inputSchema: {
      type: 'object',
      properties: {
        operation_key: { type: 'string', description: 'Operation key returned by list_api_operations.' },
        method: { type: 'string', description: 'Always GET, used with path when operation_key is omitted.' },
        path: { type: 'string', description: 'OpenAPI path, used with method when operation_key is omitted.' },
        path_params: { type: 'object', description: 'Values for path template parameters.' },
        query: { type: 'object', description: 'Query string parameters.' },
      },
    },
    handler: (/** @type {{ requestHeaders?: object }} */ ctx, /** @type {any} */ args) => {
      const path = readablePath(resolveOpenApiOperation(args), jsonObjectArg(args.path_params, 'path_params'));
      const query = jsonObjectArg(args.query, 'query');
      // The one switch that turns a GET into a write: `refresh` replaces the
      // stored calendar selection of an account with what its server answers,
      // and a calendar missing there for a moment loses its sync setting. The key is refused in
      // every spelling, whatever its value.
      if (Object.keys(query).some((key) => /^refresh(\[|$)/i.test(key))) {
        throw new ToolError('read_api_operation does not take "refresh": it stores what the other server answers. Leave it out to read the stored list, or use call_api_operation.');
      }
      return internalApiRequest(ctx, 'GET', path, { query });
    },
  },
  {
    name: 'call_api_operation',
    title: 'Call any API operation',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description: 'Call any Yuvomi REST API operation from the live OpenAPI spec. Runs with the permissions of the authenticated MCP token — admin-only routes require an admin token.',
    inputSchema: {
      type: 'object',
      properties: {
        operation_key: { type: 'string', description: 'Operation key returned by list_api_operations.' },
        method: { type: 'string', description: 'HTTP method, used with path when operation_key is omitted.' },
        path: { type: 'string', description: 'OpenAPI path, used with method when operation_key is omitted.' },
        path_params: { type: 'object', description: 'Values for path template parameters.' },
        query: { type: 'object', description: 'Query string parameters.' },
        payload: { type: 'object', description: 'JSON request body.' },
        content_data: { type: 'string', description: 'Base64 or base64 data URL for binary uploads.' },
      },
    },
    handler: (ctx, args) => {
      const operation = resolveOpenApiOperation(args);
      const path = renderPath(operation, jsonObjectArg(args.path_params, 'path_params'));
      const contentTypes = operation.request_content_types || [];
      const contentType = contentTypes.includes('application/octet-stream')
        ? 'application/octet-stream'
        : contentTypes[0];
      const sendsBody = !['GET', 'HEAD'].includes(operation.method);
      const hasContent = args.content_data !== undefined && args.content_data !== null;
      let payload = args.payload;
      // DER BODY GEHOERT IN `payload` (#2197). Ein Assistent, der die Felder
      // neben `operation_key` legte ({ operation_key, title }), schickte einen
      // POST ohne Body - die Felder fielen still weg, und die Route antwortete
      // mit 500. Fremde Schluessel auf oberster Ebene sind dann fast sicher der
      // gemeinte Body: lieber sagen, wohin er gehoert, als ohne ihn anfragen.
      if (sendsBody && payload === undefined && !hasContent) {
        const stray = Object.keys(args).filter((key) => !CALL_API_ARGUMENTS.has(key));
        if (stray.length) {
          throw new ToolError(
            `Unknown argument(s) ${stray.join(', ')}. Put the request body of ${operation.method} ${operation.path} into "payload", `
            + `for example { "operation_key": "${operation.operation_key}", "payload": { ... } }.`,
          );
        }
        // Ein Pflicht-Body ohne Felder geht als `{}` raus, so wie Express 4
        // ihn der Route gegeben haette: dann sagt deren Validierung, was fehlt.
        if (operation.request_body_required && contentType === 'application/json') payload = {};
      }
      return internalApiRequest(ctx, operation.method, path, {
        query: jsonObjectArg(args.query, 'query'),
        payload,
        contentData: args.content_data,
        contentType,
      });
    },
  },
];

// Die Argumente von `call_api_operation`, gelesen aus seinem eigenen
// inputSchema - alles andere auf oberster Ebene ist ein verirrter Body (#2197).
const CALL_API_ARGUMENTS = new Set(Object.keys(
  OPENAPI_TOOLS.find((tool) => tool.name === 'call_api_operation').inputSchema.properties,
));

// The tools for everyday changes (#4173) live in their own file and get what
// they share with this one handed in: an import back would be a cycle.
const EVERYDAY_TOOLS = createEverydayTools({
  internalApiRequest, ToolError, pickFields, passedFields, asText, idempotencyHeader,
  IDEMPOTENCY_KEY_SCHEMA, READS, ADDS, TASK_FIELDS, ITEM_FIELDS, EVENT_FIELDS,
  mayFind: (actor, module) => !isConnection(actor) || authorize(actor, 'read', { module }).allowed,
});

const ALL_TOOLS = [...CORE_TOOLS, ...EVERYDAY_TOOLS, ...OPENAPI_TOOLS];

/**
 * What a client sees of a registry entry - the one place that decides it.
 * `title` stands twice on purpose: on the tool since MCP 2025-06-18, in
 * `annotations` for a client that negotiated 2025-03-26.
 * @param {(typeof ALL_TOOLS)[number]} tool
 */
function toolDefinition({ name, title, description, inputSchema, annotations }) {
  return { name, title, description, inputSchema, annotations: { title, ...annotations } };
}

// Abgeleitet aus der Registry — keine getrennt zu pflegende Struktur.
const TOOL_DEFINITIONS = ALL_TOOLS.map(toolDefinition);
const TOOL_MAP = new Map(ALL_TOOLS.map((t) => [t.name, t]));

/**
 * Darf dieser Akteur das Tool nutzen? Zwei voneinander unabhängige Grenzen, und
 * BEIDE müssen zustimmen:
 *
 *   1. Token-Scopes — Least Privilege des Integrationstokens selbst.
 *      `scopes === null` = kein Scoping (Legacy-Token, voller Zugriff).
 *   2. Modulrechte des Nutzers (#467) — was das Mitglied hinter dem Token
 *      überhaupt darf. `moduleAccess === null` = Admin oder unbeschränkt.
 *
 * Punkt 2 fehlte hier (#823): die LESENDEN Kern-Tools laufen in-process gegen
 * SQLite und sehen die /api/v1-Middleware nie, ein Mitglied mit `tasks: none`
 * bekam über `list_tasks` trotzdem die Aufgaben. Ein Scope kann Rechte nur
 * einschränken, niemals erweitern - deshalb ist die Reihenfolge egal, aber die
 * Konjunktion nicht.
 *
 * DIESE PRÜFUNG BLEIBT AUCH FÜR DIE SCHREIBENDEN, obwohl sie seit #2616 per
 * Loopback über /api/v1 gehen und dort denselben Stapel noch einmal treffen:
 * ein Werkzeug, das erst schreibt und dann meckert, wäre die schlimmere
 * Variante, und `tools/list` soll kein Werkzeug nennen, das der nächste Aufruf
 * verweigert. Sie steht deshalb VOR dem Loopback.
 *
 * Tools ohne `scope` (Meta-/Brücken-Tools) bleiben erlaubt: die OpenAPI-Brücke
 * ruft per Loopback über /api/v1 auf und erbt dort Scopes, Modulrechte und
 * Guest-Guard vom echten Middleware-Stapel. Ausnahme sind Split-Guests, die
 * gar keinen Haushaltszugriff haben — für sie sind alle Kern-Tools zu.
 *
 * @param {{ kind?: string, userId?: number|null, role?: string|null, familyRole?: string|null, scopes?: readonly string[]|null, moduleAccess?: object|null, unresolved?: boolean }|null} actor
 * @param {{ scope?: { module: string, access: 'read'|'write' } }} tool
 * @returns {boolean}
 */
function toolAllowed(actor, tool) {
  // EIN WANDTABLETT ERREICHT GAR KEIN WERKZEUG, auch keines ohne `scope`
  // (#1208). `/mcp` liegt bewusst ausserhalb der /api/v1-Gates, und der
  // Display-Zweig in `requireAuth` setzt Scopes unabhaengig vom Pfad - ohne
  // diese Zeile laege hier eine Tuer offen, die die REST-Seite verschlossen
  // hat. Dieselbe Klasse wie GHSA-4jcg-7jvj-p4v9: eine Regel, die je Pfad statt
  // zentral steht.
  //
  // WARUM VOR der Abkuerzung darunter, der Gast-Riegel aber dahinter bleibt:
  // ohne `scope` sind `list_api_operations`, `get_api_operation`,
  // `read_api_operation` und `call_api_operation`. Die letzten zwei laufen ueber
  // `internalApiRequest` in die REST-Schicht zurueck und tragen damit deren
  // Gates - fuer einen Ausgaben-Gast IST das sein Weg zu /split-expenses ueber
  // MCP, und ihn zuzumachen naehme echten Zugang weg (test-mcp.js haelt genau
  // diese vier Namen fuer ihn fest). Ein Display hat dort nichts zu holen: seine vier
  // Lesemodule erreicht es ueber REST, und einen Integrationskanal braucht ein
  // Geraet an der Wand nicht.
  //
  // OFFEN UND NICHT HIER ENTSCHIEDEN: dass ein Gast ueber die ersten beiden
  // den vollstaendigen OpenAPI-Katalog liest, obwohl `/openapi.json` ueber REST
  // administratorgesperrt ist. Das ist ein eigener Befund, aelter als #1208.
  // `unresolved`: a lookup that decides the kind failed or contradicts the other
  // (server/authorize/) - closed like a display, as the old lookups said true then.
  if (actor && (actor.kind === 'display' || actor.unresolved)) return false;
  if (isConnection(actor)) return connectionMayUse(actor, tool);
  if (!tool.scope) return true;
  // Gast-Konten für geteilte Ausgaben erreichen unter /api/v1 nur
  // /split-expenses; kein Kern-Tool liegt dort, also alle gesperrt.
  if (actor && actor.kind === 'guest') return false;
  // No actor: neither scopes nor module rights narrow anything, and the tool is
  // allowed, as before B2 (`listToolDefinitions()` without an actor lists every
  // tool). authorize() answers `null` with 'no_actor', so it is caught here.
  if (!actor) return true;
  // Token scopes, then the module rights - the module verdict of server/authorize/.
  const verdict = authorize(/** @type {import('../authorize/index.ts').Actor} */ (actor), tool.scope.access, { module: tool.scope.module });
  return verdict.allowed;
}

/**
 * A connected AI app reaches the tools of the modules it can be given, each with
 * its scope and the right of the person, and `search` as soon as one of these
 * modules may be read. A tool without a scope is the bridge to the whole API: never.
 * @param {any} actor @param {any} tool
 */
function connectionMayUse(actor, tool) {
  if (actor.kind !== 'token' || !tool.scope) return false;
  const { module, access } = tool.scope;
  if (module === 'search') return AI_SCOPE_MODULES.some((key) => authorize(actor, 'read', { module: key }).allowed);
  return isAiScopeModule(module) && authorize(actor, access, { module }).allowed;
}

/**
 * The scope a connected AI app would have to ask for to use this tool. Null when
 * it has it, and when asking would not help: the person may not do it either, or
 * no app can be given it.
 * @param {any} actor @param {unknown} name
 * @returns {string|null}
 */
function missingToolScope(actor, name) {
  const tool = /** @type {any} */ (typeof name === 'string' ? TOOL_MAP.get(name) : undefined);
  const scope = tool?.scope;
  if (!scope || !isAiScopeModule(scope.module) || tokenAllows(actor.scopes, scope.module, scope.access)) return null;
  if (!authorize({ ...actor, scopes: null }, scope.access, { module: scope.module }).allowed) return null;
  return `${scope.module}:${scope.access}`;
}

/**
 * Tool-Definitionen für `tools/list`, gefiltert auf das, was der Akteur wirklich
 * aufrufen darf — ein LLM sieht kein Tool, das ihm der nächste Aufruf verweigert.
 * @param {{ kind?: string, userId?: number|null, role?: string|null, familyRole?: string|null, scopes?: readonly string[]|null, moduleAccess?: object|null, unresolved?: boolean }|null} actor
 * @returns {ReturnType<typeof toolDefinition>[]}
 */
function listToolDefinitions(actor = null) {
  return ALL_TOOLS
    .filter((tool) => toolAllowed(actor, tool))
    .map(toolDefinition);
}

/**
 * Führt ein Tool aus.
 * @param {{ db: object, actor: { kind?: string, userId: number|null, role?: string|null, familyRole?: string|null, scopes?: readonly string[]|null, moduleAccess?: object|null, unresolved?: boolean, connectionId?: number }, requestHeaders?: object, internalPass?: InternalPass }} ctx
 * @param {string} name  - Tool-Name
 * @param {object} args  - Tool-Argumente
 * @returns {Promise<any>} rohes Ergebnis (wird vom Protokoll-Layer serialisiert)
 * @throws {ToolError} bei unbekanntem Tool, fehlender Berechtigung oder Validierungsfehler
 */
async function callTool(ctx, name, args = {}) {
  const tool = TOOL_MAP.get(name);
  if (!tool) throw new ToolError(`Unknown tool: ${name}`);
  const actor = ctx.actor || null;
  if (!toolAllowed(actor, tool)) {
    // Eine Meldung für beide Gründe: welche der zwei Grenzen zugeschlagen hat,
    // geht den Aufrufer nichts an (und verriete, dass es das Modul gibt).
    throw new ToolError(`Tool "${name}" is not permitted for this account.`);
  }
  return tool.handler(ctx, args || {});
}

export { READ_DENIED_PATHS, TOOL_DEFINITIONS, listToolDefinitions, callTool, missingToolScope, ToolError, MAX_IDEMPOTENCY_KEY_LENGTH };
