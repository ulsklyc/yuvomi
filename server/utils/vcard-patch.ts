/**
 * Modul: vCard patch (CardDAV write-back, #1760)
 * Zweck: Apply what a person changed in Yuvomi to the vCard text the server holds.
 *        Lines that are not changed are returned byte for byte: unknown
 *        properties, parameters, groups, folding and line ends stay.
 * Abhängigkeiten: public/shared/contact-name.ts. The reader is the sync's own
 *                 parseVCard, handed in, so a line means here what it meant on import.
 *
 * Three states per field: the contact before the edit (`before`), after it
 * (`after`) and the server's line. A field is written only when the server still
 * holds what Yuvomi held before; otherwise it is a conflict and stays as it is
 * on the server.
 */

import { composeDisplayName, type ContactNameParts } from '../../public/shared/contact-name.ts';

/** N components in the order of the property: Family;Given;Additional;Prefix;Suffix. */
const PARTS = ['lastName', 'firstName', 'middleName', 'namePrefix', 'nameSuffix'];
export type Entry = { label?: string | null; value: string };
type Birthday = { date: string; yearUnknown: boolean } | null;
/** The written fields of a contact at one moment. */
export type Snapshot = {
  name: string;
  parts: Record<string, string | null>;
  phones: Entry[];
  emails: Entry[];
  notes: string | null;
  birthday: Birthday;
};
/** What the sync's parseVCard returns, as far as it is read here. */
type ParsedVCard = Record<string, any>;
export type Parse = (text: string) => ParsedVCard;
type Line = {
  raw: string; text: string; colon: number; group: string; name: string; params: string[]; value: string;
};

const TYPES = new Set(['home', 'work', 'cell', 'fax', 'other']);

export const clean = (v: unknown): string => String(v ?? '').replace(/\r\n?/g, '\n').trim();

const escapeText = (v: string): string => v
  .replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');

/** Logical lines: `raw` is the text as it stands (folds and line ends), `text` the unfolded line. */
function logicalLines(card: string): Line[] {
  const lines: { raw: string; text: string }[] = [];
  for (const raw of card.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const bare = raw.replace(/\r?\n$/, '');
    const last = lines[lines.length - 1];
    if (last && /^[ \t]/.test(bare)) {
      last.raw += raw;
      last.text += bare.slice(1);
    } else {
      lines.push({ raw, text: bare });
    }
  }
  return lines.map(describe);
}

function describe(line: { raw: string; text: string }): Line {
  // The colon that ends the name and parameters; one inside quotes does not.
  let quoted = false;
  let colon = -1;
  for (let i = 0; i < line.text.length && colon < 0; i++) {
    if (line.text[i] === '"') quoted = !quoted;
    else if (line.text[i] === ':' && !quoted) colon = i;
  }
  // A quote that never closes: the first colon, as the reader takes it.
  if (colon < 0) colon = line.text.indexOf(':');
  const head = colon < 0 ? line.text : line.text.slice(0, colon);
  const [first, ...params] = head.split(';');
  const dot = first.indexOf('.');
  return {
    ...line,
    colon,
    group: dot < 0 ? '' : first.slice(0, dot).toLowerCase(),
    name: first.slice(dot + 1).toUpperCase(),
    params,
    value: colon < 0 ? '' : line.text.slice(colon + 1),
  };
}

/** Folded at 75 octets without cutting a character (RFC 6350 3.2). */
function fold(text: string, eol: string): string {
  let out = '';
  let size = 0;
  for (const ch of text) {
    const bytes = Buffer.byteLength(ch);
    if (size + bytes > 75) {
      out += `${eol} `;
      size = 1;
    }
    out += ch;
    size += bytes;
  }
  return out + eol;
}

/** Split at unescaped `;`, escapes kept. */
function rawComponents(value: string): string[] {
  const parts = [''];
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\\' && i + 1 < value.length) parts[parts.length - 1] += value[i] + value[++i];
    else if (value[i] === ';') parts.push('');
    else parts[parts.length - 1] += value[i];
  }
  return parts;
}

function sameBirthday(a: Birthday | undefined, b: Birthday | undefined): boolean {
  if (!a?.date || !b?.date) return !a?.date && !b?.date;
  if (Boolean(a.yearUnknown) !== Boolean(b.yearUnknown)) return false;
  return a.yearUnknown ? a.date.slice(4) === b.date.slice(4) : a.date === b.date;
}

/**
 * The `phones`/`emails` of a snapshot as a change: values that went and came.
 * A value that went and one that came under the same label are one change.
 */
function listChange(before: Entry[], after: Entry[]) {
  const values = (list: Entry[]) => new Set(list.map((e) => clean(e.value)));
  const had = values(before);
  const has = values(after);
  const unique = (list: Entry[]) => [...new Map(list.map((e) => [clean(e.value), { value: clean(e.value), label: e.label }])).values()];
  const gone = unique(before).filter((e) => !has.has(e.value));
  const came = unique(after).filter((e) => !had.has(e.value));
  const changed: [string, Entry][] = [];
  for (const old of [...gone]) {
    const i = came.findIndex((e) => e.label === old.label);
    if (i < 0) continue;
    changed.push([old.value, came.splice(i, 1)[0]]);
    gone.splice(gone.indexOf(old), 1);
  }
  return { changed, gone: gone.map((e) => e.value), came };
}

/** Which parts of the name the person changed, and whether the shown name did. */
function nameChange(before: Snapshot, after: Snapshot) {
  const had = PARTS.some((k) => clean(before.parts[k]));
  const renamed = clean(before.name) !== clean(after.name);
  // Without stored parts the form guesses them from the name: a guess sent back
  // unchanged is no edit.
  const parts = (had || renamed)
    ? PARTS.filter((k) => clean(before.parts[k]) !== clean(after.parts[k]))
    : [];
  // A name recomputed from parts that did not change is no edit either.
  const nameEdited = renamed && (parts.length > 0 || clean(after.name) !== composeDisplayName(before.parts as ContactNameParts));
  return { parts, nameEdited };
}

/** Did the person change anything that is written back? */
export function hasWritableChange(before: Snapshot, after: Snapshot): boolean {
  const name = nameChange(before, after);
  const list = (a: Entry[], b: Entry[]) => { const c = listChange(a, b); return c.changed.length + c.gone.length + c.came.length > 0; };
  return name.parts.length > 0 || name.nameEdited
    || list(before.phones, after.phones) || list(before.emails, after.emails)
    || clean(before.notes) !== clean(after.notes)
    || !sameBirthday(before.birthday, after.birthday);
}

/**
 * @param card    the vCard as the server holds it
 * @param before  snapshot before the first unwritten edit
 * @param after   snapshot now
 * @param parse   the sync's parseVCard
 * @returns null: a card this function does not dare to change (vCard 2.1,
 *          quoted-printable, several cards in one)
 */
export function patchVCard(card: string, before: Snapshot, after: Snapshot, parse: Parse): { text: string; conflicts: string[] } | null {
  const lines = logicalLines(card);
  const count = (name: string, value?: string) => lines.filter((l) => l.name === name && (!value || clean(l.value).toUpperCase() === value)).length;
  if (count('BEGIN') !== 1 || count('END', 'VCARD') !== 1 || count('VERSION', '2.1')) return null;
  // Quoted-printable continues a line in a way of its own (vCard 2.1).
  if (lines.some((l) => l.params.some((p) => /QUOTED-PRINTABLE/i.test(p)))) return null;

  const eol = card.includes('\r\n') ? '\r\n' : '\n';
  const version = clean(lines.find((l) => l.name === 'VERSION')?.value);
  const read = (line: Line): ParsedVCard => parse(`BEGIN:VCARD\n${line.text}\nEND:VCARD`);
  const conflicts: string[] = [];
  const added: string[] = [];
  let touched = false;

  const set = (line: Line, value: string, params: string[] = line.params) => {
    const first = line.text.slice(0, line.colon).split(';')[0];
    line.text = `${[first, ...params].join(';')}:${value}`;
    line.params = params;
    line.value = value;
    line.raw = fold(line.text, eol);
    touched = true;
  };
  const add = (text: string) => { added.push(fold(text, eol)); touched = true; };
  const drop = (line: Line) => {
    line.raw = '';
    touched = true;
    // Apple's label of a value (`item1.X-ABLabel`) goes with its value, unless
    // the group still holds another one.
    if (line.group) {
      const group = lines.filter((other) => other.raw && other.group === line.group);
      if (group.every((other) => other.name.startsWith('X-AB'))) for (const other of group) other.raw = '';
    }
  };

  // Name
  const name = nameChange(before, after);
  if (name.parts.length || name.nameEdited) {
    const n = lines.find((l) => l.name === 'N' && rawComponents(l.value).some((p) => p.trim()))
      ?? lines.find((l) => l.name === 'N');
    const fn = lines.find((l) => l.name === 'FN');
    const server = n ? read(n) : {};
    const serverName = fn ? clean(read(fn).formattedName) : '';
    const composed = composeDisplayName(server as ContactNameParts) ?? '';
    const hadParts = PARTS.some((k) => clean(before.parts[k]));
    const nameIsOurs = [clean(before.name), clean(after.name)].some((v) => v === serverName || v === composed);
    // An empty `N:;;;;` holds nothing to disagree with, and is filled whole.
    const emptyN = !PARTS.some((k) => clean(server[k]));
    const partsAreOurs = !n || !hadParts || emptyN
      || name.parts.every((k) => [clean(before.parts[k]), clean(after.parts[k])].includes(clean(server[k])));
    if (!partsAreOurs || (!nameIsOurs && (name.nameEdited || !hadParts || emptyN))) {
      conflicts.push('name');
    } else {
      if (n && name.parts.length) {
        const components = rawComponents(n.value);
        while (components.length < PARTS.length) components.push('');
        let differs = false;
        for (const key of emptyN ? PARTS : name.parts) {
          if (clean(server[key]) === clean(after.parts[key])) continue;
          components[PARTS.indexOf(key)] = escapeText(clean(after.parts[key]));
          differs = true;
        }
        if (differs) set(n, components.join(';'));
      }
      if (name.nameEdited && serverName !== clean(after.name)) {
        if (fn) set(fn, escapeText(clean(after.name)));
        else add(`FN:${escapeText(clean(after.name))}`);
      }
    }
  }

  // Phone numbers and e-mail addresses
  for (const [field, property] of [['phones', 'TEL'], ['emails', 'EMAIL']] as const) {
    const change = listChange(before[field], after[field]);
    const holding = (value: string) => lines.filter((l) => l.raw && l.name === property
      && clean(read(l)[field][0]?.value) === value);
    const append = ({ value, label }: Entry) => {
      if (holding(value).length) return;
      const type = TYPES.has(String(label).toLowerCase()) && label !== 'other'
        ? `;TYPE=${version === '4.0' ? String(label).toLowerCase() : String(label).toUpperCase()}` : '';
      add(`${property}${type}:${escapeText(value)}`);
    };
    for (const [old, next] of change.changed) {
      const matches = holding(old);
      if (holding(next.value).length) matches.forEach(drop);
      else if (!matches.length) conflicts.push(field);
      else {
        for (const line of matches) {
          // `VALUE=uri` promises a `tel:` address; a plain number is none.
          const params = /^tel:/i.test(next.value) ? line.params : line.params.filter((p) => !/^VALUE=uri$/i.test(p));
          // A `tel:` address is no TEXT value: its `;` stays.
          const uri = /^tel:/i.test(next.value) && params.some((p) => /^VALUE=uri$/i.test(p));
          set(line, uri ? next.value.replace(/\n/g, '') : escapeText(next.value), params);
        }
      }
    }
    for (const value of change.gone) holding(value).forEach(drop);
    change.came.forEach(append);
  }

  // Notes
  if (clean(before.notes) !== clean(after.notes)) {
    const note = lines.filter((l) => l.name === 'NOTE').pop();
    const server = note ? clean(read(note).notes) : '';
    const next = clean(after.notes);
    if (server !== next) {
      if (server !== clean(before.notes)) conflicts.push('notes');
      else if (!next) drop(note!);
      else if (note) set(note, escapeText(next));
      else add(`NOTE:${escapeText(next)}`);
    }
  }

  // Birthday
  if (!sameBirthday(before.birthday, after.birthday)) {
    const bday = lines.filter((l) => l.name === 'BDAY').pop();
    const parsed = bday ? read(bday) : null;
    const server = parsed?.birthday ? { date: parsed.birthday, yearUnknown: parsed.birthdayYearUnknown } : null;
    const next = after.birthday?.date ? after.birthday : null;
    if (!sameBirthday(server, next)) {
      // A BDAY nobody can read (`VALUE=text`) is not "no birthday".
      if ((bday && !server) || !sameBirthday(server, before.birthday)) conflicts.push('birthday');
      else if (!next) drop(bday!);
      else {
        const params = (bday?.params ?? []).filter((p) => !/^(X-APPLE-OMIT-YEAR|VALUE)=/i.test(p));
        const compact = bday ? /^\d{8}|^--\d{4}/.test(clean(bday.value)) : version === '4.0';
        const [year, month, day] = next.date.split('-');
        let value = compact ? `${year}${month}${day}` : next.date;
        if (next.yearUnknown) {
          if (version === '4.0') value = compact ? `--${month}${day}` : `--${month}-${day}`;
          else {
            params.push('X-APPLE-OMIT-YEAR=1604');
            value = compact ? `1604${month}${day}` : `1604-${month}-${day}`;
          }
        }
        if (bday) set(bday, value, params);
        else add(`BDAY${params.map((p) => `;${p}`).join('')}:${value}`);
      }
    }
  }

  if (!touched) return { text: card, conflicts };

  const rev = lines.find((l) => l.name === 'REV' && l.raw);
  if (rev) {
    const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    set(rev, /^\d{8}T/.test(clean(rev.value)) ? now.replace(/[-:]/g, '') : now);
  }

  const end = lines.findIndex((l) => l.name === 'END' && clean(l.value).toUpperCase() === 'VCARD');
  return {
    text: lines.slice(0, end).map((l) => l.raw).join('') + added.join('') + lines.slice(end).map((l) => l.raw).join(''),
    conflicts,
  };
}
