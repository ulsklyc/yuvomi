/**
 * Module: oxlint rule GERMAN-TEXT - the sentences of the API speak English (#1694, #1695)
 * Purpose: `error` is part of the promised `/api/v1` surface. The app no longer shows it (it
 *          reads `reason` and has sentences of its own), an API client does - and got German
 *          sentences ("timezone_hint_dismissed muss true oder false sein.", "Interner Fehler") and
 *          mixed ones ("Titel is required.", a German field name handed to an English validator).
 *          In server/routes/ and server/settings/ every string or template text that leaves for
 *          an answer is read with one rule, GERMAN below:
 *          - any text inside an object literal that carries an `error` property,
 *          - any text inside the arguments of `refusal()`, `invalid()` (the 400 sentence of the
 *            settings registry), the registry entry helpers `householdFlag()`, `personalFlag()`,
 *            `householdChoice()`, and the validators of server/api/formats.ts under their names
 *            and the local aliases `validateId()`, `validateDate()`, `validateMonth()`,
 *            `validateColor()`, `idParam()` (their field name ends up in the sentence),
 *            called bare or as a method;
 *          - any text pushed onto the list `collectErrors()` returned (`errors.push('...')`,
 *            resolved through the scope), which is joined into the answer.
 *          Comments stay German and do not count.
 *          GERMAN: umlauts and ß, plus the words the old sentences and field names were made of
 *          and their obvious neighbours, at word boundaries ("Type" does not hit "Typ"). "Name",
 *          "Bank" and "Region" are the same word in both languages and are missing on purpose.
 *          EXCEPTION, deliberate: "must be one of: <keys>" lists the allowed values, and the keys
 *          of the bundled income categories are German words ("Erwerbseinkommen") - stored data,
 *          not wording; the list is blanked before the check.
 *          The routes as a program are the second leg: test:budget-error-language and
 *          test:api-error-language run every guided refusal and read its `error` with germanIn().
 * Blind:   a sentence built in a helper outside the two directories, held in a variable or
 *          constant first, or assembled from pieces; a German word outside the list.
 * WHY: replaces the line reader of test/error-language.js (phase 2, F16), which read every literal
 *      of a line that named `error:` or one of the calls; the syntax tree knows where a text goes.
 */

export const GERMAN = new RegExp(
  '[äöüÄÖÜß]|\\b(?:'
  + 'muss|müssen|darf|dürfen|sein|liegen|haben|zwischen|und|oder|nicht|ist|sind|kein|keine|als|'
  + 'ungültig|ungueltig|gültig|gueltig|gefunden|erforderlich|fehlt|groesser|kleiner|höchstens|mindestens|'
  + 'Zeichen|Betrag|Titel|Datum|Monat|Kategorie|Unterkategorie|Intervall|Anzahl|Wiederholung|'
  + 'Konto|Kontotyp|Startsaldo|Kreditlimit|Farbe|Waehrung|Typ|Darlehen|Buchung|Eintrag|Serie|'
  + 'Interner|Fehler|Erlaubt|erwartet|Mahlzeit|Zeitzone|Sprache|Wochenstart|Anbieter|Einheit|'
  + 'Authentifizierung|Abrufen|Notiz|Kontakt|Inhalt|Termin|Kalender|Abonnement|Kilometerstand|'
  + 'Ländercode|Regionscode|Gruppencode|Erinnerungen|maximal|enthält|beim|bei|der|das|'
  + 'Unbekannte|Unbekannter|Nutzer|Aufgaben|zu|nur|'
  + 'Vorname|Nachname|Zweitname|Namenszusatz|Namenssuffix|Telefon|Adresse|Notizen|Geburtstag|Pflichtfeld|Menge'
  + ')\\b',
  'i',
);

/** The list of allowed values is stored data, not wording (see the head). @param {string} sentence */
const withoutKeyList = (sentence) => sentence.replace(/must be one of: [^.]*\./g, 'must be one of: <keys>.');

/** The first German word of the sentence, or null. @param {unknown} sentence */
export function germanIn(sentence) {
  const m = withoutKeyList(String(sentence)).match(GERMAN);
  return m ? m[0] : null;
}

const OUTBOUND_CALLS = new Set([
  'refusal', 'invalid', 'householdFlag', 'personalFlag', 'householdChoice',
  // server/api/formats.ts: every validator takes the field name its sentence names.
  'str', 'secret', 'oneOf', 'date', 'datetime', 'month', 'num', 'color', 'url', 'rrule', 'id', 'textShape',
  'collectErrors', 'validateDate', 'validateMonth', 'validateColor', 'validateId', 'idParam',
]);

/**
 * `errors.push('...')` on the list collectErrors() returned: the pushed sentence is joined into
 * the answer. Resolved through the scope, not by the name of the list.
 * @param {any} context @param {any} call
 */
function pushOntoErrors(context, call) {
  const callee = call.callee;
  if (callee.type !== 'MemberExpression' || callee.computed || callee.property.name !== 'push' || callee.object.type !== 'Identifier') return false;
  for (let scope = context.sourceCode.getScope(call); scope; scope = scope.upper) {
    const variable = scope.variables.find((/** @type {any} */ v) => v.name === callee.object.name);
    if (!variable) continue;
    return variable.defs.some((/** @type {any} */ d) => d.node?.type === 'VariableDeclarator'
      && d.node.init?.type === 'CallExpression' && calleeName(d.node.init.callee) === 'collectErrors');
  }
  return false;
}

/** @param {any} callee */
const calleeName = (callee) => (callee.type === 'Identifier' ? callee.name
  : callee.type === 'MemberExpression' && !callee.computed ? callee.property.name : null);

/** @param {any} key */
const isErrorKey = (key) => (key.type === 'Identifier' && key.name === 'error') || (key.type === 'Literal' && key.value === 'error');

/** Does `node` sit where its text leaves for an answer? @param {any} context @param {any} node */
function outbound(context, node) {
  const ancestors = context.sourceCode.getAncestors(node);
  return ancestors.some((/** @type {any} */ a, /** @type {number} */ i) => {
    if (a.type === 'ObjectExpression') {
      return a.properties.some((/** @type {any} */ p) => p.type === 'Property' && !p.computed && isErrorKey(p.key));
    }
    if (a.type === 'CallExpression' || a.type === 'NewExpression') {
      // Only inside the arguments: the callee chain (`refusal.call`) is no sentence.
      const child = ancestors[i + 1] ?? node;
      return (OUTBOUND_CALLS.has(calleeName(a.callee)) || pushOntoErrors(context, a)) && a.arguments.includes(child);
    }
    return false;
  });
}

export const germanText = {
  create(/** @type {any} */ context) {
    /** @param {any} node @param {string} text */
    const check = (node, text) => {
      const word = germanIn(text);
      if (!word || !outbound(context, node)) return;
      context.report({ node, message: `GERMAN-TEXT: "${word}" - a sentence or field name that goes into an API answer is German; \`error\` is part of the /api/v1 surface and speaks English (#1695).` });
    };
    return {
      Literal(/** @type {any} */ node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(/** @type {any} */ node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
};
