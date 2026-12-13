/**
 * Prueft eine echte Antwort gegen ihr Schema der OpenAPI-Spec, mit derselben
 * Ajv-Instanz wie die Anfragen (`newAjv()` aus server/api/validate-request.ts:
 * Ajv 2020 strict, ajv-formats, `x-reason`, Komponenten als
 * `{ $id: 'spec', components }`). Eine Schemaquelle, eine Auslegung.
 *
 * Drei Abweichungen vom Server, alle nur in einer KOPIE des Specs, nie im Server:
 *
 * STRENG IN EINER RICHTUNG. Ein Objektschema mit `properties` (oder `allOf`) und
 * ohne `additionalProperties` bekommt `unevaluatedProperties: false`: ein Feld in
 * der Antwort, das es nicht nennt, fehlt sonst im erzeugten Swift-Modell, und
 * niemand merkt es. 2020-12 rechnet die Felder aus `allOf`/`oneOf`/`anyOf` mit;
 * deren Zweige unter einem solchen Objekt bleiben darum selbst offen (ein
 * `$ref`-Zweig wird dafuer offen eingebettet), sonst wiese jeder Zweig die Felder
 * seiner Geschwister ab. Ein reines `oneOf` ohne eigene Felder schliesst nicht,
 * seine Zweige schliessen selbst.
 *
 * `format: date-time` HEISST HIER, WAS SWIFT LIEST: Sekunden und eine Zone, keine
 * Sekundenbruchteile. Der Standard-Decoder (`.iso8601`) scheitert an allem anderen,
 * und mit ihm die ganze Antwort. Ein Wert mit Millisekunden oder ohne Zone gehoert
 * also in ein Feld ohne `format`. `date` bleibt wie in ajv-formats.
 *
 * `ignore`: Pfade wie `$.budget` oder `$.items[0].x`, die ein Client bewusst nicht
 * liest. Sie werden vor der Pruefung aus einer Kopie der Antwort entfernt.
 */
import { newAjv } from '../server/api/validate-request.ts';

export const SWIFT_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/;

const APPLICATORS = ['allOf', 'oneOf', 'anyOf'];

/** @typedef {Record<string, unknown>} SchemaNode */
/** @typedef {import('ajv/dist/2020.js').ErrorObject} ErrorObject */

/**
 * @param {unknown} value
 * @returns {value is SchemaNode}
 */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * @param {SchemaNode} spec
 * @param {string} ref
 * @returns {unknown}
 */
function resolveRef(spec, ref) {
  return ref.replace(/^#\//, '').split('/').reduce(
    (/** @type {unknown} */ at, key) => (isObject(at) ? at[key] : undefined), spec,
  );
}

/**
 * Ein Knoten, der Objektfelder beschreibt: er schliesst, wenn nichts anderes es sagt.
 * @param {SchemaNode} node
 */
function hasShape(node) {
  return isObject(node.properties) || Array.isArray(node.allOf);
}

/**
 * Die strenge Kopie eines Schemaknotens. `open` heisst: Zweig unter einem
 * schliessenden Objekt, schliesst also selbst nicht.
 * @param {SchemaNode} spec
 * @param {unknown} node
 * @param {boolean} open
 * @param {Set<string>} [seen] die offen eingebetteten `$ref` auf dem Weg hierher
 * @returns {unknown}
 */
function tighten(spec, node, open, seen = new Set()) {
  if (Array.isArray(node)) return node.map((/** @type {unknown} */ item) => tighten(spec, item, false, seen));
  if (!isObject(node)) return node;
  if (typeof node.$ref === 'string') {
    if (!open) return { ...node };
    // Offen eingebettet: nur die oberste Ebene ist offen, die Felder darunter
    // zeigen wieder auf die strengen Komponenten.
    if (seen.has(node.$ref)) throw new Error(`${node.$ref}: offener Zweig verweist auf sich selbst`);
    const target = resolveRef(spec, node.$ref);
    if (!target) throw new Error(`${node.$ref}: Schema-Ziel fehlt`);
    return tighten(spec, target, true, new Set([...seen, node.$ref]));
  }
  /** @type {SchemaNode} */
  const out = {};
  const childrenOpen = open || hasShape(node);
  for (const [key, value] of Object.entries(node)) {
    if (APPLICATORS.includes(key) && Array.isArray(value)) {
      out[key] = value.map((/** @type {unknown} */ part) => tighten(spec, part, childrenOpen, seen));
    } else if ((key === 'properties' || key === 'patternProperties' || key === '$defs') && isObject(value)) {
      out[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, tighten(spec, child, false)]));
    } else if (key === 'x-reason' || key === 'enum' || key === 'const' || key === 'examples' || key === 'required') {
      out[key] = value;
    } else if (isObject(value) || Array.isArray(value)) {
      out[key] = tighten(spec, value, false);
    } else {
      out[key] = value;
    }
  }
  if (!open && hasShape(node) && node.additionalProperties === undefined && node.unevaluatedProperties === undefined) {
    if (node.type === undefined) out.type = 'object';
    out.unevaluatedProperties = false;
  }
  return out;
}

/**
 * @param {unknown} schema
 * @returns {SchemaNode}
 */
function rebase(schema) {
  return JSON.parse(JSON.stringify(schema), (key, value) => (
    key === '$ref' && typeof value === 'string' && value.startsWith('#/') ? `spec${value}` : value
  ));
}

/**
 * `$.a.b[0].c` -> ['a', 'b', 0, 'c']
 * @param {string} path
 */
function parsePath(path) {
  if (!path.startsWith('$')) throw new Error(`ignore-Pfad ohne $: ${path}`);
  /** @type {(string | number)[]} */
  const parts = [];
  const pattern = /\.([^.[\]]+)|\[(\d+)\]/g;
  let match;
  let consumed = 1;
  while ((match = pattern.exec(path)) !== null) {
    if (match.index !== consumed) break;
    parts.push(match[1] ?? Number(match[2]));
    consumed = pattern.lastIndex;
  }
  if (consumed !== path.length) throw new Error(`ignore-Pfad nicht lesbar: ${path}`);
  return parts;
}

/**
 * @param {unknown} value
 * @param {string[]} ignore
 */
function withoutIgnored(value, ignore) {
  if (!ignore.length) return value;
  const copy = structuredClone(value);
  for (const path of ignore) {
    const parts = parsePath(path);
    if (!parts.length) return null;
    const last = /** @type {string | number} */ (parts.pop());
    const parent = parts.reduce(
      (/** @type {unknown} */ at, key) => (at !== null && typeof at === 'object' ? /** @type {Record<string | number, unknown>} */ (at)[key] : undefined),
      copy,
    );
    if (Array.isArray(parent) && typeof last === 'number') parent.splice(last, 1);
    else if (isObject(parent)) delete parent[last];
  }
  return copy;
}

/** @param {string} instancePath */
function jsonPath(instancePath) {
  return `$${instancePath.split('/').slice(1).map((part) => {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    return /^\d+$/.test(key) ? `[${key}]` : `.${key}`;
  }).join('')}`;
}

/** @param {ErrorObject} error */
function describe(error) {
  const at = jsonPath(error.instancePath);
  if (error.keyword === 'unevaluatedProperties') {
    return `${at}.${error.params.unevaluatedProperty}: nicht im Schema`;
  }
  if (error.keyword === 'required') return `${at}.${error.params.missingProperty}: Pflichtfeld fehlt`;
  if (error.keyword === 'oneOf' && error.params.passingSchemas) {
    return `${at}: ${error.params.passingSchemas.length} oneOf-Zweige passen, ein Generator nimmt blind den ersten`;
  }
  const shown = error.data === undefined ? '' : ` ${JSON.stringify(error.data)?.slice(0, 60)}`;
  return `${at}: ${error.keyword} ${error.message}${shown}`;
}

/**
 * Ein Pruefer fuer eine Spec. Er kompiliert jedes Schema einmal.
 * @param {SchemaNode} spec die Spec von buildOpenApiSpec(); bleibt unveraendert
 * @returns {(schema: unknown, value: unknown, options?: { ignore?: string[] }) => string[]}
 */
export function responseValidator(spec) {
  const components = /** @type {SchemaNode} */ (structuredClone(spec.components ?? {}));
  /** @type {Record<string, unknown>} */
  const schemas = {};
  const strict = { ...components, schemas };
  for (const [name, schema] of Object.entries(/** @type {SchemaNode} */ (components.schemas ?? {}))) {
    schemas[name] = tighten(spec, schema, false);
  }
  // Dieselbe Instanz wie fuer Anfragen, nur auf der strengen Kopie; Formate
  // loest Ajv erst beim Kompilieren auf, das Ueberschreiben wirkt also.
  const ajv = newAjv({}, { ...spec, components: rebase(strict) });
  ajv.addFormat('date-time', SWIFT_DATE_TIME);

  const compiled = new Map();
  return (schema, value, { ignore = [] } = {}) => {
    let check = compiled.get(schema);
    if (!check) {
      check = ajv.compile(rebase(tighten(spec, schema, false)));
      compiled.set(schema, check);
    }
    if (check(withoutIgnored(value, ignore))) return [];
    return [...new Set((check.errors ?? []).map(describe))];
  };
}
