// GERMAN-TEXT fixture (F16): every line marked `german-N` must be reported once, every other line
// must stay silent. A sentence or field name that leaves for an API answer speaks English.
/** @param {string} message @returns {{ error: string, code: number }} */
const refusal = (message) => ({ error: message, code: 400 });
/** @param {string} message @returns {{ error: string, code: number }} */
const invalid = (message) => ({ error: message, code: 400 });
/** @param {string} field @param {string} message @returns {{ field: string, message: string }} */
const str = (field, message) => ({ field, message });
/** @param {any} body @returns {string[]} */
const collectErrors = (body) => (Array.isArray(body) ? body : []);

const log = console;

/** @param {any} req @param {any} res */
export function answer(req, res) {
  const errors = collectErrors(req.body);
  const titled = { error: 'Titel ist erforderlich.', code: 400 }; // german-1
  errors.push('Betrag muss groesser sein.'); // german-2
  const zone = refusal('Zeitzone ungültig.'); // german-3
  const meal = str('Mahlzeit', 'Value is required.'); // german-4
  const account = invalid(`Kontotyp ist unbekannt.`); // german-5
  // Silent: English sentences, the words of the allowed values, a log line, a plain array,
  // and German in a comment.
  const ok = invalid('Value is required.');
  const allowed = invalid('must be one of: Erwerbseinkommen, Gehalt.');
  /** @type {string[]} */
  const other = [];
  other.push('Titel');
  log.warn('Fehler beim Abrufen');
  // Der Fehler bleibt im Kommentar deutsch.
  res.json({ data: [titled, zone, meal, account, ok, allowed, other, errors] });
}
