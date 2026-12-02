/**
 * Module: oxlint rule CAL-UPLOAD-FLAG - the upload remembers that the colour it sent is ours (#899)
 * Purpose: Both colour mappings of the providers lose detail (a CSS3 name, one of eleven Google
 *          colorIds). Without `color_modified` the next inbound run takes the rounded value back
 *          and replaces the colour the user chose. The moment a LOCAL event becomes a mirror is the
 *          moment its colour first goes out, and it is an UPDATE of calendar_events whose SET list
 *          gives `external_source` a provider (`?` bound, as in markEventUploaded() of
 *          server/services/calendar-outbound/upload.js, or a literal other than 'local'). Every such SET
 *          list sets `color_modified` as well. Read from string literals and template literals
 *          (the `${...}` parts as `?`), under server/.
 *          The shared helper and its caller bookEventUpload() are held by behaviour in
 *          test:calendar-inherited-color (the row a CalDAV or Apple upload books is a mirror with
 *          the flag); Google books its own UPDATE with the literal source, which this rule reads.
 * Blind:   SQL assembled from pieces or held in a variable built elsewhere; a release back to
 *          'local' (no colour goes out); an upload path that makes a mirror without writing
 *          external_source.
 * WHY: replaces the text block of test/test-calendar-inherited-color.js (phase 2, F16) that cut
 *      markEventUploaded() and bookEventUpload() out of the source by name.
 */

/** @param {string} sql the SET list of an UPDATE calendar_events that makes a mirror without the flag */
export function mirrorWithoutFlag(sql) {
  for (const m of sql.matchAll(/\bUPDATE\s+calendar_events\s+SET\b([\s\S]*?)(?:\bWHERE\b|$)/gi)) {
    const set = m[1] ?? '';
    const source = /\bexternal_source\s*=\s*(\?|'([a-z]+)')/i.exec(set);
    if (!source || source[2] === 'local') continue;
    if (!/\bcolor_modified\b/i.test(set)) return true;
  }
  return false;
}

export const calUploadFlag = {
  create(/** @type {any} */ context) {
    /** @param {any} node @param {string} sql */
    const check = (node, sql) => {
      if (mirrorWithoutFlag(sql)) {
        context.report({ node, message: 'CAL-UPLOAD-FLAG: this UPDATE makes an event a mirror without setting color_modified; the next inbound run would replace the colour the user chose with the provider\'s rounded one (#899).' });
      }
    };
    return {
      Literal(/** @type {any} */ node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateLiteral(/** @type {any} */ node) {
        check(node, node.quasis.map((/** @type {any} */ q) => q.value.cooked ?? q.value.raw).join('?'));
      },
    };
  },
};
