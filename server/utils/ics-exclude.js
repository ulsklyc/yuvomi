/**
 * Module: taking occurrences out of an iCalendar series (#1711)
 * Purpose: adds EXDATE values, sets UNTIL on the RRULE and removes replaced
 *          occurrences (RECURRENCE-ID) from a calendar object. It edits the text
 *          the server delivered: a line it does not change keeps its bytes,
 *          folding and line ending included.
 */

/**
 * One content line with its folded continuations, exactly as it stands.
 * @typedef {{ raw: string, text: string, name: string, params: string, value: string }} Line
 * @typedef {{ start: number, end: number, props: Line[] }} Component a VEVENT: line indexes and its own properties
 */

/** @returns {Line[]} */
function contentLines(/** @type {string} */ ics) {
  const raws = /** @type {string[]} */ ([]);
  for (const physical of String(ics).split(/(?<=\n)/)) {
    if (raws.length && /^[ \t]/.test(physical)) raws[raws.length - 1] += physical;
    else raws.push(physical);
  }
  return raws.map((raw) => {
    const text = raw.replace(/\r?\n[ \t]/g, '').replace(/\r?\n$/, '');
    // A quoted parameter value may hold ':' and ';'.
    const m = /^([^;:]*)((?:;(?:"[^"]*"|[^":;])*)*):([\s\S]*)$/.exec(text);
    return { raw, text, name: (m?.[1] ?? text).trim().toUpperCase(), params: m?.[2] ?? '', value: m?.[3] ?? '' };
  });
}

/** @returns {Component[]} */
function eventsOf(/** @type {Line[]} */ lines, /** @type {string} */ uid) {
  const events = /** @type {Component[]} */ ([]);
  /** @type {Component|null} */
  let current = null;
  let depth = 0; // inside VALARM and friends
  lines.forEach((line, i) => {
    const boundary = line.name === 'BEGIN' || line.name === 'END' ? line.value.trim().toUpperCase() : null;
    if (!current) {
      if (line.name === 'BEGIN' && boundary === 'VEVENT') current = { start: i, end: -1, props: [] };
      return;
    }
    if (line.name === 'BEGIN') depth++;
    else if (line.name === 'END' && depth > 0) depth--;
    else if (line.name === 'END' && boundary === 'VEVENT') {
      current.end = i;
      events.push(current);
      current = null;
    } else if (depth === 0) current.props.push(line);
  });
  return events.filter((event) => event.props.some((p) => p.name === 'UID' && p.value.trim() === uid));
}

const prop = (/** @type {Component} */ event, /** @type {string} */ name) => event.props.find((p) => p.name === name);

/**
 * What the object says about the series with this UID, or null without a master.
 * @returns {{
 *   dtstart: Line, rrule: string, hasRDate: boolean,
 *   exdates: { params: string, value: string }[],
 *   overrides: { params: string, value: string }[],
 * }|null}
 */
export function readSeriesObject(/** @type {string} */ ics, /** @type {string} */ uid) {
  const events = eventsOf(contentLines(ics), uid);
  const master = events.find((event) => !prop(event, 'RECURRENCE-ID'));
  const dtstart = master && prop(master, 'DTSTART');
  const rrule = master && prop(master, 'RRULE');
  if (!master || !dtstart || !rrule) return null;
  return {
    dtstart,
    rrule: rrule.value,
    hasRDate: master.props.some((p) => p.name === 'RDATE'),
    exdates: master.props.filter((p) => p.name === 'EXDATE')
      .flatMap((p) => p.value.split(',').map((value) => ({ params: p.params, value: value.trim() }))),
    overrides: events.map((event) => prop(event, 'RECURRENCE-ID')).filter((p) => !!p)
      .map((p) => ({ params: p.params, value: p.value.trim() })),
  };
}

/**
 * @param {string} ics
 * @param {string} uid
 * @param {object} change
 * @param {string[]} [change.addExdates]  whole EXDATE lines, without line ending
 * @param {string|null} [change.rrule]    the new RRULE value of the master
 * @param {(recurrenceId: { params: string, value: string }) => boolean} [change.dropOverride]
 * @returns {string} the object; the same string when nothing changes
 */
export function editSeriesObject(ics, uid, { addExdates = [], rrule = null, dropOverride = () => false }) {
  const lines = contentLines(ics);
  const events = eventsOf(lines, uid);
  const master = events.find((event) => !prop(event, 'RECURRENCE-ID'));
  if (!master) return ics;

  const eol = /\r\n/.test(ics) ? '\r\n' : '\n';
  const dropped = events.filter((event) => {
    const id = prop(event, 'RECURRENCE-ID');
    return !!id && dropOverride({ params: id.params, value: id.value.trim() });
  });
  const ruleLine = prop(master, 'RRULE');
  const newRule = ruleLine && rrule !== null && rrule !== ruleLine.value ? rrule : null;
  if (!addExdates.length && newRule === null && !dropped.length) return ics;

  const out = lines.map((line) => line.raw);
  if (newRule !== null) out[lines.indexOf(/** @type {Line} */ (ruleLine))] = `RRULE${ruleLine?.params}:${newRule}${eol}`;

  // Clients read SEQUENCE and DTSTAMP to tell that their copy is stale.
  const sequence = prop(master, 'SEQUENCE');
  if (sequence) out[lines.indexOf(sequence)] = `SEQUENCE:${(Number.parseInt(sequence.value, 10) || 0) + 1}${eol}`;
  const stamp = prop(master, 'DTSTAMP');
  if (stamp) out[lines.indexOf(stamp)] = `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}${eol}`;

  // New properties go before the first subcomponent (VALARM).
  let insertAt = master.end;
  for (let i = master.start + 1; i < master.end; i++) {
    if (lines[i].name === 'BEGIN') { insertAt = i; break; }
  }
  const additions = [...addExdates, ...(sequence ? [] : ['SEQUENCE:1'])].map((line) => `${line}${eol}`);
  out[insertAt] = additions.join('') + out[insertAt];

  for (const event of dropped) {
    for (let i = event.start; i <= event.end; i++) out[i] = '';
  }
  return out.join('');
}
