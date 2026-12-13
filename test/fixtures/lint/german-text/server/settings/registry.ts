// GERMAN-TEXT fixture (F16): the 400 sentence of the settings registry speaks English too, and
// invalid() is one of the helpers the rule reads.
/** @param {string} message @returns {{ error: string, code: number }} */
export const invalid = (message: string) => ({ error: message, code: 400 });

export const entries = [
  invalid('Kategorie fehlt.'), // german-6
  invalid('Value is required.'),
];
