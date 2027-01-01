/**
 * Modul: ICS-Parser
 * Zweck: Gemeinsamer ICS/iCalendar-Parser für Apple Calendar und ICS-Abonnements.
 *        Enthält RFC-5545-konformes Parsing, Zeitzonenkonvertierung und RRULE-Expansion.
 * Abhängigkeiten: server/services/recurrence.js
 */

import {
  nextOccurrence, matchesRRuleByday, rruleLine, parseRRule, untilInstantMs,
} from './recurrence.js';
import { resolveIcalColor } from '../utils/ical-color.js';
import { hasExplicitZone, isReadableStamp, localToUTC, localToUTCOccurrence, shiftDateKey, utcToWall } from '../utils/timezone.js';
import { instantKey, rawOccurrenceKey } from './imported-occurrence-key.js';

// So weit stellt eine Zone hoechstens um: Troll zwei Stunden, Lord Howe eine halbe.
const DST_SHIFT_MS = 2 * 3600000;

function unfoldLines(ics) {
  return ics.replace(/\r?\n[ \t]/g, '');
}

function unescapeICSText(str) {
  if (!str) return str;
  return str
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

/**
 * A calendar from outside asks for more than one run may hold. The whole run is
 * refused, never cut short: the missing events would look deleted.
 */
class IcsLimitError extends Error {
  /** @param {'entries' | 'occurrences' | 'steps' | 'text'} what @param {number} limit */
  constructor(what, limit) {
    super({
      entries: `The calendar holds more than ${limit} entries.`,
      occurrences: `The calendar expands to more than ${limit} occurrences.`,
      steps: `The calendar needs more than ${limit} steps to expand its series.`,
      text: `The calendar expands to more than ${limit} characters of text.`,
    }[what]);
    this.name = 'IcsLimitError';
    this.what = what;
    this.limit = limit;
  }
}

// What one run over a foreign calendar may take, sized for a server with 1 GB
// of memory. A few bytes of RRULE stand for hundreds of occurrences, so the size
// of the text says nothing about the size of the result.
//   entries      VEVENTs, and EXDATE values on top, each up to this number. A
//                busy household writes about 1000 events a year.
//   occurrences  what the series of the calendar become within the window, all
//                together. 50000 are 640 weekly series over the 18 months of a
//                subscription, or 91 daily ones.
//   steps        dates looked at on the way there: a series that started long
//                ago walks from its first day. 260 weekly series, ten years old
//                each, take about 150000.
//   text         characters over all occurrences: each one is stored with title,
//                description and place of its own.
const MAX_ICS_ENTRIES     = 25_000;
const MAX_ICS_OCCURRENCES = 50_000;
const MAX_ICS_STEPS       = 500_000;
const MAX_ICS_TEXT        = 32 * 1024 * 1024;

/**
 * The allowance all series of one run share. `expandRRULE` draws from it before
 * it builds an occurrence and throws IcsLimitError once it is used up.
 */
function createExpansionBudget() {
  let steps = 0;
  let occurrences = 0;
  let text = 0;
  return {
    step() {
      if (++steps > MAX_ICS_STEPS) throw new IcsLimitError('steps', MAX_ICS_STEPS);
    },
    /** @param {{ uid?: string|null, summary?: string|null, description?: string|null, location?: string|null }} vevent */
    occurrence(vevent) {
      if (++occurrences > MAX_ICS_OCCURRENCES) throw new IcsLimitError('occurrences', MAX_ICS_OCCURRENCES);
      for (const part of [vevent.uid, vevent.summary, vevent.description, vevent.location]) text += part?.length ?? 0;
      if (text > MAX_ICS_TEXT) throw new IcsLimitError('text', MAX_ICS_TEXT);
    },
  };
}

/**
 * The text of every `BEGIN:<name>` ... `END:<name>` component, from a BEGIN to
 * the next END. An unfinished block at the end is none. One pass: without a
 * further END the search stops, instead of looking for one from every BEGIN.
 * @param {string} text  unfolded
 * @param {'VEVENT'|'VTODO'} name
 * @param {number} [max]  more components than this throw IcsLimitError
 * @returns {string[]}
 */
function componentBlocks(text, name, max = Infinity) {
  const begin = `BEGIN:${name}`;
  const end = `END:${name}`;
  const blocks = [];
  let at = text.indexOf(begin);
  while (at !== -1) {
    const from = at + begin.length;
    const to = text.indexOf(end, from);
    if (to === -1) break;
    if (blocks.length >= max) throw new IcsLimitError('entries', max);
    blocks.push(text.slice(from, to));
    at = text.indexOf(begin, to + end.length);
  }
  return blocks;
}

// A character of a parameter: anything up to the colon, and never beyond the
// line. The set holds every character after which `^` matches, so that a line
// without a colon ends its search where the next line starts.
const PARAM_CHAR = '[^:\\r\\n\\u2028\\u2029]';
const PARAM_PART = '[^:;\\r\\n\\u2028\\u2029]';

/**
 * `<prop>[;params]:<value>` at the start of a line; group 1 the parameters,
 * group 2 the value.
 * @param {string} prop
 * @param {string} [flags]
 */
function propertyLine(prop, flags = 'im') {
  return new RegExp(`^${prop}((?:;${PARAM_PART}*)*):(.*)$`, flags);
}

// Maximal übernommene Tags je Aufgabe und Zeichen je Tag. Die Werte kommen von
// fremden Servern; ohne Deckel wandert ein absurd getaggtes VTODO ungebremst in
// die Datenbank und in jede Filterleiste. Beide Grenzen gelten identisch in der
// Route (server/routes/tasks/).
const MAX_CATEGORIES = 32;
const MAX_CATEGORY_LEN = 64;

/**
 * CATEGORIES eines Komponenten-Blocks als Liste (#586).
 *
 * Zwei Eigenheiten, die ein naives `get('CATEGORIES')` verfehlt:
 *
 * 1. Die Property darf mehrfach vorkommen. RFC 5545 erlaubt sowohl
 *    `CATEGORIES:a,b` als auch zwei getrennte CATEGORIES-Zeilen, und Clients
 *    nutzen beides. Deshalb alle Vorkommen einsammeln statt nur des ersten.
 * 2. `\,` ist ein escaptes Komma **im Wert**, kein Trenner. Erst am unescapten
 *    Komma splitten, dann jedes Element einzeln unescapen - andersherum zerfiele
 *    ein Tag wie „Haus\, Garten" in zwei.
 */
/**
 * Eine CATEGORIES-Zeile am Trenner-Komma zerlegen.
 *
 * Ein Lookbehind auf ein einzelnes Zeichen reicht dafür nicht: `\\` ist ein
 * escapter Backslash **im Wert**, und `foo\\,bar` meint die Tags `foo\` und
 * `bar`. Der Blick auf nur ein vorangehendes Zeichen sähe dort einen Escape und
 * verweigerte die Trennung. Also Zeichen für Zeichen: eine Escape-Sequenz wird
 * am Stück übernommen, danach ist das nächste Komma wieder ein Trenner.
 */
function splitCategoryList(value) {
  const out = [];
  let current = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length) {
      current += ch + value[i + 1];
      i++;
      continue;
    }
    if (ch === ',') { out.push(current); current = ''; continue; }
    current += ch;
  }
  out.push(current);
  return out;
}

function parseCategories(block) {
  const re  = new RegExp(`^CATEGORIES(?:;${PARAM_CHAR}*)?:(.*)$`, 'gim');
  const out = [];
  const seen = new Set();
  let m;
  while ((m = re.exec(block)) !== null) {
    for (const raw of splitCategoryList(m[1])) {
      const tag = unescapeICSText(raw.trim())?.trim().slice(0, MAX_CATEGORY_LEN);
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;   // Groß-/Kleinschreibung eint, erste Schreibweise gewinnt
      seen.add(key);
      out.push(tag);
      if (out.length >= MAX_CATEGORIES) return out;
    }
  }
  return out;
}

// RELATED-TO (RFC 5545 §3.8.4.5) trägt die Unteraufgaben-Beziehung: Apple
// Reminders, Nextcloud Tasks und Tasks.org hängen sie ans KIND und schreiben
// die UID des Elternteils hinein. Der Parameter RELTYPE ist optional und hat
// laut §3.2.15 den Default PARENT - ein RELATED-TO ohne RELTYPE ist also
// bereits die Elternangabe und darf nicht übersehen werden.
//
// Die Gegenrichtung (RELTYPE=CHILD am Elternteil) kommt seltener vor, kostet
// hier aber nur eine Zeile; wer sie schreibt, verlöre seine Hierarchie sonst
// genauso still. SIBLING ist keine Hierarchie und wird verworfen.
function parseRelations(block) {
  const re = propertyLine('RELATED-TO', 'gim');
  const childUids = new Set();
  let parentUid = null;
  let m;
  while ((m = re.exec(block)) !== null) {
    const relType = (/;RELTYPE=([^;:]+)/i.exec(m[1])?.[1] || 'PARENT').trim().toUpperCase();
    const value = unescapeICSText(m[2].trim())?.trim();
    if (!value) continue;
    if (relType === 'PARENT') { if (!parentUid) parentUid = value; }
    else if (relType === 'CHILD') childUids.add(value);
  }
  return { parentUid, childUids: [...childUids] };
}

// Wert einer Property im Block. Der Doppelpunkt vor dem Wert ist der erste
// ausserhalb eines gequoteten Parameters: ALTREP="data:text/html,..." enthaelt
// selbst Doppelpunkte und darf den Wert nicht abschneiden (#2189).
function propertyValue(block, prop) {
  const lines  = block.split(/\r?\n/);
  const needle = prop.toUpperCase();
  for (const line of lines) {
    if (!line.toUpperCase().startsWith(needle)) continue;
    const after = line[needle.length];
    if (after !== ':' && after !== ';') continue;
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') inQuotes = !inQuotes;
      if (ch === ':' && !inQuotes) return line.slice(i + 1).trim();
    }
  }
  return null;
}

/**
 * @param {string} ics
 * @param {{onSkip?: (info: {uid: string|null, reason: string, summary: string|null}) => void, allowMissingUid?: boolean, maxEntries?: number}} [opts]
 *   `onSkip` meldet jeden VEVENT, den der Parser verwirft. Ohne den Haken war ein
 *   übersprungener Termin von einem nie gelieferten nicht zu unterscheiden: er
 *   fehlte einfach, und der Sync meldete Erfolg (#883).
 *   `allowMissingUid` (Default false, strikt für alle bestehenden Aufrufer):
 *   manche Anbieter-Feeds - insbesondere die kommunaler Entsorgungskalender,
 *   die Waste importiert (#1063) - liefern VEVENTs ganz ohne UID. Mit dieser
 *   Option wird ein fehlendes UID allein NICHT mehr verworfen (DTSTART bleibt
 *   Pflicht); der Aufrufer erhält `uid: null` und ist dafür verantwortlich,
 *   eine eigene deterministische Ersatz-Identität zu bilden - dieser Parser
 *   tut das bewusst nicht, weil eine sinnvolle Ersatz-Identität vom Label
 *   abhängt, das erst der jeweilige Aufrufer kennt.
 *   `maxEntries` begrenzt die VEVENTs und ebenso die EXDATE-Werte: darueber
 *   wirft er IcsLimitError, bevor er den ersten VEVENT liest bzw. den naechsten
 *   Wert ablegt.
 */
function parseICS(ics, { onSkip, allowMissingUid = false, maxEntries = Infinity } = {}) {
  let exceptionValues = 0;
  const unfolded = unfoldLines(ics);
  const events   = [];
  for (const block of componentBlocks(unfolded, 'VEVENT', maxEntries)) {
    const get = (prop) => propertyValue(block, prop);
    const uid         = get('UID');
    const summary     = unescapeICSText(get('SUMMARY') || '(kein Titel)');
    const description = unescapeICSText(get('DESCRIPTION')) || null;
    const location    = unescapeICSText(get('LOCATION'))    || null;
    const rrule       = get('RRULE')       ? rruleLine(get('RRULE')) : null;
    // RFC 7986: COLOR trägt einen CSS3-Namen (oder Hex) für die Event-Eigenfarbe.
    const color       = resolveIcalColor(get('COLOR'));
    const parseDTLine = (prop) => {
      const m = block.match(propertyLine(prop));
      if (!m) return { value: null, tzid: null };
      const params  = m[1];
      const value   = m[2].trim();
      const tzMatch = params.match(/;TZID=([^;:]+)/i);
      return { value, tzid: tzMatch ? tzMatch[1].trim() : null };
    };
    const dtStartLine = parseDTLine('DTSTART');
    const dtEndLine   = parseDTLine('DTEND');
    const dtStartRaw  = dtStartLine.value;
    const dtEndRaw    = dtEndLine.value;
    const allDay  = /^DTSTART;VALUE=DATE:/im.test(block);
    const dtstart = dtStartRaw ? formatICSDate(dtStartRaw, allDay, dtStartLine.tzid) : null;
    let   dtend   = dtEndRaw   ? formatICSDate(dtEndRaw,   allDay, dtEndLine.tzid)   : null;
    if (allDay && dtend) {
      const d = new Date(dtend + 'T00:00:00');
      d.setDate(d.getDate() - 1);
      dtend = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    // Ein Ende, das kein Datum ist (`20269999T999999Z`), ist kein Ende: gespeichert
    // liesse es jede Rechnung ueber die Dauer der Serie scheitern.
    if (dtend && !isReadableStamp(dtend)) dtend = null;
    if (!dtend && dtstart) {
      const durMatch = propertyLine('DURATION').exec(block);
      if (durMatch) dtend = applyDuration(dtstart, durMatch[2].trim(), allDay);
    }
    // Start und Ende, wie Yuvomi sie bis #4086 las, wo sie anders lauten: die
    // Schluessel gespeicherter Zeilen und Schnappschuesse stammen aus dieser Lesart.
    let formerTimes = null;
    if (dtstart && !allDay && (dtStartLine.tzid || dtEndLine.tzid)) {
      const start = formerStamp(String(dtStartRaw), allDay, dtStartLine.tzid);
      const duration = dtEndRaw ? null : propertyLine('DURATION').exec(block);
      const end = dtend && dtEndRaw ? formerStamp(dtEndRaw, allDay, dtEndLine.tzid)
        : duration ? applyDuration(start, duration[2].trim(), allDay) : dtend;
      if (start !== dtstart || end !== dtend) formerTimes = { dtstart: start, dtend: end };
    }
    // EXDATE: ausgenommene Einzel-Vorkommen einer Serie (RFC 5545). Mehrere
    // EXDATE-Zeilen und komma-separierte Werte sind erlaubt; TZID/VALUE=DATE
    // werden wie DTSTART aufgelöst und auf das Instanz-Datum (YYYY-MM-DD)
    // reduziert – so matcht die date-basierte Recurrence-Engine (#513/#489).
    //
    // Seit #2034 Schritt 5 kommt der ROHWERT mit (`exdateRaws`): der UTC-Tag
    // in `exdates` sagt nicht, welches Vorkommen gemeint ist, sobald Ortstag
    // und UTC-Tag auseinandergehen (#2000). Den Schluessel daraus macht
    // services/imported-occurrence-key.js; `exdates` bleibt die alte Form, an
    // der das Heilen die Zeile von frueher erkennt.
    const exdates = [];
    const exdateRaws = [];
    const exRe = propertyLine('EXDATE', 'gim');
    let exMatch;
    while ((exMatch = exRe.exec(block)) !== null) {
      const params  = exMatch[1];
      const tzMatch = params.match(/;TZID=([^;:]+)/i);
      const exTz    = tzMatch ? tzMatch[1].trim() : null;
      const isDate  = /;VALUE=DATE(?=[;:]|$)/i.test(params);
      for (const rawVal of exMatch[2].split(',')) {
        const v = rawVal.trim();
        if (!v) continue;
        if (++exceptionValues > maxEntries) throw new IcsLimitError('entries', maxEntries);
        const conv = formerStamp(v, isDate, exTz);
        if (conv) {
          exdates.push(conv.slice(0, 10));
          exdateRaws.push({ value: v, tzid: exTz, isDate, legacy: conv.slice(0, 10) });
        }
      }
    }
    // RECURRENCE-ID (RFC 5545 §3.8.4.4): markiert diesen VEVENT als geändertes
    // Einzel-Vorkommen der Serie mit gleicher UID (nicht als eigene Serie). Auf
    // das Instanz-Datum (YYYY-MM-DD) reduziert – wie EXDATE, damit die
    // date-basierte Recurrence-Engine matcht (#549).
    const recIdLine = parseDTLine('RECURRENCE-ID');
    let recurrenceId = null;
    let recurrenceIdRaw = null;
    if (recIdLine.value) {
      const recIsDate = /^\d{8}$/.test(recIdLine.value);
      const conv = formerStamp(recIdLine.value, recIsDate, recIdLine.tzid);
      recurrenceId = conv ? conv.slice(0, 10) : null;
      // Der Rohwert fuer den Schluessel der Ausnahme am Master (#2034 Schritt
      // 5). Die UID des Einzelvorkommens (`${uid}::${recurrenceId}`) bleibt
      // in der alten Form: an ihr haengen gespiegelte Zeilen und Auftraege.
      if (recurrenceId) {
        recurrenceIdRaw = { value: recIdLine.value, tzid: recIdLine.tzid, isDate: recIsDate, legacy: recurrenceId };
      }
    }
    if ((!uid && !allowMissingUid) || !dtstart) {
      onSkip?.({ uid, summary: uid ? summary : null, reason: !uid ? 'missing UID' : 'missing or unparsable DTSTART' });
      continue;
    }
    // TZID des Serien-Starts merken (nur zeitgebunden): erlaubt DST-korrekte
    // Expansion, die die lokale Uhrzeit über die Sommer-/Winterzeit hält (#549).
    const tzid = (!allDay && dtStartLine.tzid) ? dtStartLine.tzid : null;
    // CATEGORIES (#1063 Waste): dient Waste als primäres Label für die
    // Import-Zuordnung, wenn der Feed sie führt; sonst fällt der Aufrufer auf
    // SUMMARY zurück. Bestehende Aufrufer ignorieren dieses Feld einfach.
    const categories = parseCategories(block);
    // STATUS:CANCELLED (RFC 5545 §3.8.1.11): ein abgesagtes Vorkommen. Ohne
    // diese Markierung würde Waste eine Absage wie ein normales Vorkommen
    // importieren; der Aufrufer entscheidet, ob/wie er sie ausschließt.
    const status = (propertyLine('STATUS').exec(block)?.[2] || '').trim().toUpperCase() || null;
    // RDATE (RFC 5545 §3.8.5.2) wird von diesem Parser nicht expandiert - nur
    // erkannt. Ein Feed, der zusätzliche Einzeltermine über RDATE statt über
    // eigene VEVENTs einträgt, würde sonst still unvollständig importiert;
    // der Aufrufer entscheidet, ob das den Import blockiert.
    const hasRDate = propertyLine('RDATE').test(block);
    // Ob der VEVENT eine COLOR-Zeile TRAEGT, unabhaengig davon, ob ihr Wert
    // lesbar ist: `color` ist null fuer "keine Zeile" wie fuer "Wert
    // unbekannt" (etwa #RRGGBBAA). Die Farb-Heilung des CalDAV-Syncs (#1270)
    // braucht den Unterschied - eine vorhandene Zeile heisst, der Server
    // spricht ueber DIESEN Termin.
    const hasColor = get('COLOR') !== null;
    // Read-only Apple travel time (#2536): never alters dtstart/dtend.
    const travelMinutes = parseTravelDurationMinutes(get('X-APPLE-TRAVEL-DURATION'));
    events.push({ uid, summary, description, location, dtstart, dtend, rrule, allDay, color, hasColor, exdates, exdateRaws, recurrenceId, recurrenceIdRaw, tzid, formerTimes, categories, status, hasRDate, travelMinutes });
  }
  return events;
}

/**
 * Normalisiert die VEVENTs eines Kalenderobjekts/Feeds nach RFC 5545 §3.8.4.4.
 * Ein VEVENT mit RECURRENCE-ID ist ein geändertes Einzel-Vorkommen der Serie mit
 * gleicher UID – KEINE eigene Serie. Ohne Sonderbehandlung upserten alle VEVENTs
 * derselben UID auf dieselbe DB-Zeile: das (RRULE-lose) Override überschreibt die
 * Serie und macht aus der Wochentags-Wiederholung einen Einzeltermin (#549).
 *
 * Ergebnis:
 *  - Master (VEVENT ohne RECURRENCE-ID) behält seine RRULE; sein `exdates`-Set
 *    wird um die RECURRENCE-IDs seiner Overrides ergänzt, damit das ersetzte
 *    Original-Vorkommen unterdrückt wird (sonst Doppel: Original + verschobenes).
 *  - Jedes Override wird zu einem eigenständigen Termin mit eindeutiger
 *    external-UID (`${uid}::${recurrenceId}`) und ohne RRULE – so kollidiert der
 *    UID-basierte Upsert nicht mehr und die verschobene Instanz bleibt sichtbar.
 *
 * Overrides ohne Master (z. B. losgelöste Einzel-Instanz) bleiben als
 * eigenständige Termine erhalten.
 * @param {object[]} events  Ergebnis von parseICS()
 * @returns {object[]}
 */
function normalizeRecurrenceOverrides(events) {
  const groups = new Map();
  const order  = [];
  for (const ev of events) {
    if (!groups.has(ev.uid)) { groups.set(ev.uid, { master: null, overrides: [] }); order.push(ev.uid); }
    const g = groups.get(ev.uid);
    if (ev.recurrenceId) g.overrides.push(ev);
    else if (!g.master)  g.master = ev;
    else                 g.overrides.push(ev); // zweiter Nicht-Override (unüblich) → wie Override behandeln
  }
  const out = [];
  for (const uid of order) {
    const { master, overrides } = groups.get(uid);
    if (master) {
      const exSet = new Set(master.exdates || []);
      // Dieselben Ausnahmen mit Rohwert (#2034 Schritt 5): ein ersetztes
      // Vorkommen traegt seine RECURRENCE-ID; ein zweiter VEVENT ohne sie
      // nur den alten Tag, und der wirkt wie bisher.
      const exRaws = [...(master.exdateRaws
        ?? (master.exdates || []).map((legacy) => ({ value: null, legacy })))];
      for (const ov of overrides) {
        const key = ov.recurrenceId || (ov.dtstart ? startKeyDay(ov) : null);
        if (key) {
          exSet.add(key);
          exRaws.push(ov.recurrenceIdRaw ?? { value: null, legacy: key });
        }
      }
      out.push({ ...master, exdates: [...exSet], exdateRaws: exRaws });
    }
    for (const ov of overrides) {
      const key = ov.recurrenceId || (ov.dtstart ? startKeyDay(ov) : null);
      // `seriesUid`: der Sync findet darüber die Serie, deren Zuweisung eine
      // neu angelegte Ausnahme erbt (#2202). Nur gesetzt, wenn das Objekt die
      // Serie selbst mitliefert - eine losgelöste Instanz hat keine.
      out.push({ ...ov, uid: `${uid}::${key}`, rrule: null, exdates: [], exdateRaws: [], seriesUid: master ? uid : null });
    }
  }
  return out;
}

/**
 * COMPLETED eines VTODO als ISO-Zeitpunkt (`YYYY-MM-DDTHH:MM:SSZ`), oder null.
 *
 * RFC 5545 schreibt für COMPLETED UTC vor (3.8.2.1). Nur diese Form wird
 * übernommen: eine Wanduhrzeit ohne Zone wäre ein geratener Zeitpunkt, und für
 * den Verlauf ist "beim Sync bemerkt" (null, der Aufrufer nimmt jetzt) die
 * ehrlichere Antwort als ein um den Zonenversatz verschobener Haken (#1836).
 */
function completedInstant(raw) {
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i.exec(String(raw || '').trim());
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
  // Rundreise statt Date.parse allein: der 30. Februar oder Stunde 24 werden
  // dort still zu einem anderen Tag, gespeichert waere aber der Rohtext - und
  // den vergleicht SQL als Text (Verlauf, "heute erledigt").
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  return new Date(at).toISOString().replace(/\.\d{3}Z$/, 'Z') === iso ? iso : null;
}

/**
 * Die Zone einer Datumszeile (#2506, Review auf #2543): ihre TZID, `UTC` fuer
 * einen Wert mit Z, null fuer ein reines Datum oder eine schwebende Zeit.
 */
function dateLineZone(block, prop) {
  const m = propertyLine(prop).exec(block);
  if (!m) return null;
  const value = m[2].trim();
  if (/;VALUE=DATE(?![-\w])/i.test(m[1]) || /^\d{8}$/.test(value)) return null;
  const tz = /;TZID=([^;:]+)/i.exec(m[1]);
  if (tz) return tz[1].trim();
  return /Z$/i.test(value) ? 'UTC' : null;
}

/**
 * Weicht DTSTART von DUE ab - in Datum, Uhrzeit oder Schreibweise (Zone, Datum
 * gegen Zeit)? Dann rechnet die Serie von DTSTART aus, und DUE allein
 * beschreibt sie nicht; ein Alarm relativ zum Start fiele nach dem Vorruecken
 * auf eine andere Zeit (Review auf #2543). Ohne DTSTART: false.
 */
function startDiffersFromDue(block) {
  const line = (prop) => propertyLine(prop).exec(block);
  const start = line('DTSTART');
  if (!start) return false;
  const due = line('DUE');
  if (!due) return true;
  const startValue = start[2].trim();
  const dueValue = due[2].trim();
  const dateOnly = (m, v) => /;VALUE=DATE(?![-\w])/i.test(m[1]) || /^\d{8}$/.test(v);
  return startValue.toUpperCase() !== dueValue.toUpperCase()
    || dateOnly(start, startValue) !== dateOnly(due, dueValue)
    || dateLineZone(block, 'DTSTART') !== dateLineZone(block, 'DUE');
}

function parseVTODO(ics) {
  const unfolded = unfoldLines(ics);
  const todos    = [];
  for (const block of componentBlocks(unfolded, 'VTODO')) {
    const get = (prop) => propertyValue(block, prop);
    const uid = get('UID');
    if (!uid) continue;
    const summary     = unescapeICSText(get('SUMMARY') || '(kein Titel)');
    const description = unescapeICSText(get('DESCRIPTION')) || null;
    const statusRaw   = (get('STATUS') || '').toUpperCase();
    const completedAt = get('COMPLETED');
    const completed   = statusRaw === 'COMPLETED' || completedAt !== null;
    const status      = statusRaw ? statusRaw.toLowerCase() : (completed ? 'completed' : 'needs-action');
    // DUE date / datetime (reuse VEVENT date-line parsing semantics)
    const dueM    = block.match(propertyLine('DUE'));
    let   due     = null;
    if (dueM) {
      const params  = dueM[1];
      const value   = dueM[2].trim();
      const tzMatch = params.match(/;TZID=([^;:]+)/i);
      // (?![-\w]) verhindert, dass "VALUE=DATE-TIME" fälschlich als reines DATE gilt.
      const dateOnly = /;VALUE=DATE(?![-\w])/i.test(params) || /^\d{8}$/.test(value);
      due = formatICSDate(value, dateOnly, tzMatch ? tzMatch[1].trim() : null);
    }
    const prioRaw = get('PRIORITY');
    let priority  = prioRaw !== null ? parseInt(prioRaw, 10) : null;
    if (priority === 0 || Number.isNaN(priority)) priority = null;
    const tags = parseCategories(block);
    const { parentUid, childUids } = parseRelations(block);
    todos.push({
      uid, summary, description, completed, completedAt: completedInstant(completedAt),
      status, due, priority, tags, parentUid, childUids,
      override: get('RECURRENCE-ID') !== null,
      exceptions: get('EXDATE') !== null || get('RDATE') !== null,
      dueZone: dateLineZone(block, 'DUE'),
      startShifted: startDiffersFromDue(block),
      rrule: get('RRULE'),
      yuvomiRrule: get('X-YUVOMI-RRULE'),
    });
  }
  // DIE REGEL GEHOERT DEM MASTER (#2506). Eine Ausnahme mit RECURRENCE-ID
  // (Thunderbird) steht als eigener Block mit derselben UID und ohne RRULE da;
  // landet sie als letzte auf der Zeile, naehme sie der Serie sonst ihre Regel.
  // Jeder Block einer UID traegt deshalb die Regel und Marke ihres Masters.
  //
  // EINZELNE TAGE DER SERIE (Review auf #2543): EXDATE nimmt Vorkommen heraus,
  // RDATE fuegt welche hinzu, ein Block mit RECURRENCE-ID aendert eins. Die RRULE
  // allein beschreibt die Serie dann nicht mehr; `seriesExceptions` sagt das
  // dem Inbound, der so eine Serie nicht weiterfuehrt (#2506).
  const masters = new Map(todos.filter((todo) => !todo.override).map((todo) => [todo.uid, todo]));
  const overridden = new Set(todos.filter((todo) => todo.override).map((todo) => todo.uid));
  for (const todo of todos) {
    const master = masters.get(todo.uid);
    todo.rrule = master?.rrule ?? null;
    todo.yuvomiRrule = master?.yuvomiRrule ?? null;
    todo.seriesExceptions = Boolean(master?.exceptions) || overridden.has(todo.uid);
    delete todo.exceptions;
  }
  return todos;
}

/**
 * Der UTC-Tag, unter dem ein Start in Schluesseln steht (`uid__Tag`,
 * `uid::Tag`): der Tag der Lesart bis #4086, auch wenn der Zeitpunkt heute auf
 * den Nachbartag faellt. Sonst verloere die Zeile Personen und Erinnerungen.
 * @param {{ dtstart: string, formerTimes?: { dtstart: string } | null }} ev
 */
function startKeyDay(ev) {
  return (ev.formerTimes?.dtstart ?? ev.dtstart).slice(0, 10);
}

/**
 * Wanduhr einer TZID als Zeitpunkt, mit derselben Uhr wie die Vorkommen einer Serie.
 * @param {string} localStr @param {string} tzid
 */
function tzLocalToUTC(localStr, tzid) {
  return localToUTCOccurrence(localStr, tzid);
}

/**
 * Die Lesart bis #4086, in den Stunden um eine Umstellung eine Stunde daneben.
 * NUR FUER SCHLUESSEL UND VERGLEICHE mit dem, was unter ihr gespeichert wurde.
 * @param {string} val @param {boolean} allDay @param {string|null} tzid
 */
function formerStamp(val, allDay, tzid) {
  return formatICSDate(val, allDay, tzid, localToUTC);
}

function formatICSDate(val, allDay, tzid, toUTC = tzLocalToUTC) {
  if (allDay || /^\d{8}$/.test(val)) {
    return `${val.slice(0, 4)}-${val.slice(4, 6)}-${val.slice(6, 8)}`;
  }
  const y = val.slice(0, 4), mo = val.slice(4, 6), d = val.slice(6, 8);
  const h = val.slice(9, 11), mi = val.slice(11, 13), s = val.slice(13, 15) || '00';
  if (val.endsWith('Z')) return `${y}-${mo}-${d}T${h}:${mi}:${s}Z`;
  if (tzid) return toUTC(`${y}-${mo}-${d}T${h}:${mi}:${s}`, tzid);
  return `${y}-${mo}-${d}T${h}:${mi}:${s}`;
}

function applyDuration(dtstart, dur, allDay) {
  const m = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(dur);
  if (!m) return null;
  const weeks = parseInt(m[1] || '0', 10), days  = parseInt(m[2] || '0', 10);
  const hours = parseInt(m[3] || '0', 10), mins  = parseInt(m[4] || '0', 10);
  const secs  = parseInt(m[5] || '0', 10);
  if (!allDay && dtstart.includes('T') && !hasExplicitZone(dtstart)) {
    // Zonenloser Start (schwebend oder nicht aufloesbare TZID, #3083): das Ende
    // bleibt in derselben Form, so wie ein DTEND es waere. Auf den Ziffern
    // selbst rechnen ('Z' nur zum Parsen): `new Date(dtstart)` laese sie in der
    // Prozesszone, und `toISOString()` haengte ein `Z` an, das der Start nie
    // hatte - die Expansion rechnete die Dauer dann zwischen Wanduhr und UTC
    // (Codex-Review zu #3142).
    const wall = new Date(Date.parse(`${dtstart}Z`));
    if (Number.isNaN(wall.getTime())) return null;
    wall.setUTCDate(wall.getUTCDate() + weeks * 7 + days);
    wall.setUTCHours(wall.getUTCHours() + hours, wall.getUTCMinutes() + mins, wall.getUTCSeconds() + secs);
    if (Number.isNaN(wall.getTime())) return null;
    return wall.toISOString().slice(0, 19);
  }
  const base = new Date(dtstart.includes('T') ? dtstart : dtstart + 'T00:00:00');
  base.setDate(base.getDate() + weeks * 7 + days);
  base.setHours(base.getHours() + hours, base.getMinutes() + mins, base.getSeconds() + secs);
  // Eine Dauer ueber das Ende des Kalenders hinaus ist keine.
  if (Number.isNaN(base.getTime())) return null;
  if (allDay) {
    base.setDate(base.getDate() - 1);
    return `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`;
  }
  return base.toISOString().replace('.000Z', 'Z');
}

/**
 * Bestimmt die Regel, wie der Parser sie liest, den Wochentag selbst?
 * @param {string} rrule
 */
function rulePicksWeekday(rrule) {
  const rule = parseRRule(rrule);
  return !!rule && (rule.byday.length > 0 || !!rule.bydayOrdinal);
}

/**
 * @param {any} vevent @param {string} windowStart @param {string} windowEnd
 * @param {ReturnType<typeof createExpansionBudget>} [budget]  one for ALL series of a run
 */
function expandRRULE(vevent, windowStart, windowEnd, budget = createExpansionBudget()) {
  if (!vevent.rrule) return [];
  const results    = [];
  const startDate  = vevent.dtstart.slice(0, 10);
  const timeSuffix = vevent.allDay ? '' : (vevent.dtstart.slice(10) || '');
  let durationMs = null;
  if (vevent.dtend) {
    // Fuer eine schwebende oder nicht unterstuetzte TZID (kein explizites Zonensuffix)
    // die Dauer auf den zonenlosen Wanduhr-Ziffern selbst rechnen ('Z' nur zum
    // Parsen anhaengen), sonst liest new Date(...) die Ziffern in der Prozesszone
    // und die Dauer gewinnt oder verliert eine Stunde, wenn dtstart/dtend eine
    // DST-Grenze der Containerzone einrahmen (#3083 Folgefehler bei der Expansion).
    const s = new Date(vevent.allDay || !hasExplicitZone(vevent.dtstart)
      ? Date.parse(`${vevent.dtstart}${vevent.allDay ? 'T00:00:00Z' : 'Z'}`) : vevent.dtstart);
    const e = new Date(vevent.allDay || !hasExplicitZone(vevent.dtend)
      ? Date.parse(`${vevent.dtend}${vevent.allDay ? 'T00:00:00Z' : 'Z'}`) : vevent.dtend);
    if (!isNaN(s) && !isNaN(e)) durationMs = e - s;
  }
  const countMatch = /;COUNT=(\d+)/i.exec(vevent.rrule);
  const maxCount   = countMatch ? parseInt(countMatch[1], 10) : null;
  // IN DER ZONE DER SERIE RECHNEN (#549, #3145): RRULE meint Ortstage, und mit
  // bekannter TZID laeuft die Schleife deshalb auf ihnen; jedes Vorkommen wird
  // mit der Wanduhr des Masters nach UTC zurueckgerechnet. Liegt DTSTART in UTC
  // auf einem anderen Tag (abends westlich, frueh morgens oestlich), lief sie
  // bis #3145 auf UTC-Tagen: `BYDAY=MO` traf den UTC-Montag, in Chicago den
  // Sonntagabend. Dieselbe Regel wie `lokalRechnen` in calendar-events.js.
  // Ein reines Datum ist schon der Ortstag, auch wenn der Feed eine TZID danebenschreibt.
  const local = vevent.tzid ? utcToWall(vevent.dtstart, vevent.tzid) : null;
  const wall = vevent.dtstart.includes('T') ? local : null;
  const seriesDay = wall ? wall.date : startDate;
  const keyStart = startKeyDay(vevent);
  const zonenUnsicher = !!vevent.tzid && !wall && local?.date !== startDate;
  const parsedRule = parseRRule(vevent.rrule);
  // DER SCHLUESSEL EINES VORKOMMENS BLEIBT, WIE ER WAR: an `uid__Tag` haengen
  // Zuweisungen und Erinnerungen der gespiegelten Zeile. Die alte Rechnung
  // zaehlte vom UTC-Tag des DTSTART aus, und genau so zaehlt `keyDay` mit. Ein
  // fester Abstand zum Ortstag reicht nicht: der kurze Monat klemmt den 31. und
  // den 1. verschieden. Wo die Regel einen Wochentag bestimmt (auch als
  // Ordinal), nannte sie den gemeinten Ortstag. Gefragt wird die GELESENE Regel:
  // ein `BYDAY=1MO,3MO` oder `5FR` wendet der Parser nicht an.
  // Ebenso der Monatsletzte, wo die alte Rechnung ihn anwandte; jedes andere
  // BYMONTHDAY uebergeht der Parser, die Tage zaehlen dort ab dem Start.
  const formerDay = vevent.formerTimes ? utcToWall(vevent.formerTimes.dtstart, vevent.tzid)?.date : seriesDay;
  const ruleNamesDay = rulePicksWeekday(vevent.rrule) || (formerDay === keyStart && parsedRule?.bymonthday === -1);
  let keyDay = seriesDay !== keyStart && !ruleNamesDay ? keyStart : null;
  // EXDATE zählt für COUNT mit (RFC 5545: COUNT vor Exclusion), erzeugt aber
  // keine Instanz – daher innerhalb der Schleife filtern, nicht die Zählung (#513).
  //
  // WELCHES VORKOMMEN EINE ABSAGE MEINT (#2000, #2034 Schritt 5). Die Schleife
  // laeuft mit bekannter Zone auf ORTSTAGEN, der alte Schluessel einer Absage ist
  // ihr UTC-Tag: New York 19:30 im Winter liegt auf dem UTC-Folgetag, Berlin
  // 01:30 nach der Umstellung auf dem UTC-Vortag - die Absage traf nichts oder
  // den Nachbarn. Dort zaehlt deshalb der Originalstart (`exactKeys`). Sonst
  // laeuft die Schleife auf denselben Tagen, die der alte Schluessel nennt
  // (UTC-Tag, Wanduhr ohne Zone, ganztaegig), und es bleibt beim Tag.
  const exactKeys = new Set();
  const exdateSet = new Set();
  // Ein EXDATE als reines Datum nennt den Ortstag, nicht den UTC-Tag.
  const exDays = new Set();
  const exRaws = Array.isArray(vevent.exdateRaws)
    ? vevent.exdateRaws
    : (vevent.exdates || []).map((legacy) => ({ value: null, legacy }));
  // Ein Originalstart meint das Vorkommen, das am naechsten liegt, hoechstens eine
  // Zeitumstellung entfernt (#4076): eine Absage in UTC, die der Anbieter ueber
  // die Umstellung hinweg mit der Uhrzeit des Starts fortschreibt, steht eine
  // Stunde neben dem Vorkommen. Liegt keines so nah, bleibt es beim alten Tag.
  const meantStart = (key) => {
    const day = utcToWall(key, vevent.tzid)?.date;
    if (!day) return null;
    const starts = [0, -1, 1].map((n) => localToUTCOccurrence(`${shiftDateKey(day, n)}T${wall.time}`, vevent.tzid));
    return starts.find((start) => Math.abs(Date.parse(start) - Date.parse(key)) <= DST_SHIFT_MS) ?? null;
  };
  for (const raw of exRaws) {
    const key = (wall && !vevent.allDay && raw.value) ? rawOccurrenceKey(raw, vevent.tzid) : null;
    const meant = key && key.length > 10 ? meantStart(key) : null;
    // Mitternacht UTC neben der Uhrzeit der Serie nennt nur den Tag.
    const dayOnly = /T000000Z$/i.test(raw.value ?? '') && instantKey(meant) !== key;
    if (meant && !dayOnly) exactKeys.add(instantKey(meant));
    else if (wall && raw.isDate) exDays.add(raw.legacy);
    else if (raw.legacy) exdateSet.add(raw.legacy);
  }
  // UNTIL ALS ZEITPUNKT, WO ES EINER IST (#1269) - dieselbe Unterscheidung wie
  // in services/calendar-events.js und aus demselben Grund: ein Serienende
  // mitten am Schnitttag darf dessen Vorkommen nicht mehr durchlassen. Der
  // Abonnement-Pfad liest dieselben fremden Kalender wie der CalDAV-Sync.
  const untilMs = untilInstantMs(parsedRule, { tzid: vevent.tzid, toUTC: localToUTCOccurrence });
  // `nextOccurrence` vergleicht UNTIL als Tag, und oestlich von UTC liegt der
  // Ortstag des letzten Vorkommens hinter dem UTC-Tag des UNTIL. Mit Zeitpunkt
  // entscheidet allein der Vergleich in der Schleife.
  const stepRule = wall && untilMs !== null ? vevent.rrule.replace(/;?UNTIL=[^;]*/i, '') : vevent.rrule;
  // Wo die Serie endet, entscheidet die Schleife auf Ortstagen, nie `keyDay`.
  // Und BYMONTHDAY wandte die alte Rechnung bei abweichendem UTC-Tag nicht an.
  const keyRule = vevent.rrule.replace(/;?(?:UNTIL|BYMONTHDAY)=[^;]*/gi, '');
  let current = seriesDay, iterations = 0;
  const MAX_ITER = 1500;
  let occurrence = 0;
  while (current <= windowEnd && iterations < MAX_ITER) {
    iterations++;
    budget.step();

    // BYDAY-FILTER VOR DEM ZAEHLEN, EXDATE DANACH (RFC 5545, #513). Ein Tag
    // ausserhalb des Musters ist gar kein Vorkommen der Serie und darf nicht
    // gegen COUNT zaehlen; ein ausgenommenes ist eines und zaehlt mit. Hier
    // zaehlte bis dahin die SCHLEIFE selbst (`iterations > maxCount`), also
    // jeder Kandidat - `FREQ=MONTHLY;BYDAY=MO;COUNT=2` lieferte einen Termin
    // statt zwei. (Dieselbe Aufteilung wie in services/calendar-events.js.)
    if (!matchesRRuleByday(current, vevent.rrule, { utcDiffersFromLocal: zonenUnsicher })) {
      const skip = nextOccurrence(current, stepRule, { anchor: seriesDay, utcDiffersFromLocal: zonenUnsicher });
      if (!skip || skip <= current) break;
      current = skip;
      // Der Sprung kann im selben Monat bleiben: `keyDay` folgt nur in einen neuen.
      if (keyDay && keyDay.slice(0, 7) < current.slice(0, 7)) keyDay = nextOccurrence(keyDay, keyRule, { anchor: keyStart });
      continue;
    }

    // Vorkommen hinter UNTIL sind keine und zaehlen auch nicht gegen COUNT -
    // deshalb vor dem Zaehler. Nur mit eigener Zone ist ein Zeitpunkt zu
    // vergleichen; ganztaegig oder zonenlos bleibt es beim Tag (#1269).
    const occStartAt = untilMs === null
      ? null
      : (wall ? localToUTCOccurrence(`${current}T${wall.time}`, vevent.tzid) : current + timeSuffix);
    if (occStartAt !== null && hasExplicitZone(occStartAt) && Date.parse(occStartAt) > untilMs) break;

    if (maxCount !== null && occurrence >= maxCount) break;
    occurrence++;

    const occStart = current >= windowStart && !exDays.has(current)
      ? (occStartAt ?? (wall ? localToUTCOccurrence(`${current}T${wall.time}`, vevent.tzid) : current + timeSuffix))
      : null;
    // Die alte Form einer Ausnahme ist der UTC-Tag des Vorkommens.
    if (occStart !== null && !exdateSet.has(wall ? occStart.slice(0, 10) : current)
        && !(exactKeys.size && exactKeys.has(instantKey(occStart)))) {
      budget.occurrence(vevent);
      let occEnd = null;
      if (durationMs !== null) {
        if (vevent.allDay) {
          const d = new Date(current + 'T00:00:00Z');
          d.setUTCMilliseconds(d.getUTCMilliseconds() + durationMs);
          occEnd = d.toISOString().slice(0, 10);
        } else if (hasExplicitZone(occStart)) {
          occEnd = new Date(new Date(occStart).getTime() + durationMs)
            .toISOString().replace('.000Z', 'Z');
        } else {
          // Kein Zoneninstant (#3083): `new Date(occStart)` las die Wanduhr-Ziffern
          // in der Prozesszone statt sie einfach fortzuschreiben, und `toISOString()`
          // haengt dann immer ein UTC-`Z` an - occEnd driftete je nach TZ des
          // Containers und bekam eine Zone, die occStart nie hatte. Stattdessen auf
          // den Ziffern selbst rechnen: `+ 'Z'` nur zum Parsen, dann wieder abstreifen.
          occEnd = new Date(Date.parse(`${occStart}Z`) + durationMs).toISOString().slice(0, 19);
        }
      }
      results.push({
        uid: `${vevent.uid}__${keyDay ?? current}`, summary: vevent.summary,
        description: vevent.description, location: vevent.location,
        dtstart: occStart, dtend: occEnd, rrule: null, allDay: vevent.allDay,
        color: vevent.color, status: vevent.status ?? null,
        travelMinutes: vevent.travelMinutes ?? null,
      });
    }
    // seriesDay ist DTSTART und damit der Anker: ohne ihn schreibt eine
    // Klemmung in einem kurzen Monat den Tag der Serie um (#978).
    const next = nextOccurrence(current, stepRule, { anchor: seriesDay, utcDiffersFromLocal: zonenUnsicher });
    if (!next || next <= current) break;
    current = next;
    if (keyDay) keyDay = nextOccurrence(keyDay, keyRule, { anchor: keyStart });
  }
  return results;
}

const MAX_TRAVEL_MINUTES = 24 * 60;

/**
 * Parses Apple's `X-APPLE-TRAVEL-DURATION` ISO 8601 duration value into whole
 * minutes (1..1440). Returns null for absent, empty, malformed, negative, zero
 * or out-of-range values (#2536).
 * @param {string | null | undefined} raw
 * @returns {number | null}
 */
function parseTravelDurationMinutes(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text || /T$/i.test(text)) return null;
  const m = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(text);
  if (!m) return null;
  if (m[1] === undefined && m[2] === undefined && m[3] === undefined && m[4] === undefined && m[5] === undefined) {
    return null;
  }
  const weeks = parseInt(m[1] || '0', 10);
  const days = parseInt(m[2] || '0', 10);
  const hours = parseInt(m[3] || '0', 10);
  const mins = parseInt(m[4] || '0', 10);
  const secs = parseInt(m[5] || '0', 10);
  const totalSeconds = weeks * 604800 + days * 86400 + hours * 3600 + mins * 60 + secs;
  if (!Number.isSafeInteger(totalSeconds) || totalSeconds <= 0) return null;
  const minutes = Math.round(totalSeconds / 60);
  if (minutes <= 0 || minutes > MAX_TRAVEL_MINUTES) return null;
  return minutes;
}

/**
 * Der Termin-Status des Anbieters (RFC 5545 §3.8.1.11) in der Form, die
 * calendar_events.provider_status speichert (#2499): TENTATIVE, CONFIRMED oder
 * CANCELLED, sonst null. Ein fremder Wert (etwa ein VTODO-Status in einem
 * fehlerhaften Feed) zaehlt wie kein STATUS - er sagt nichts ab.
 * @param {{ status?: string|null }} ev  Ergebnis von parseICS()
 * @returns {'TENTATIVE'|'CONFIRMED'|'CANCELLED'|null}
 */
function providerStatusOf(ev) {
  const s = ev?.status;
  return s === 'TENTATIVE' || s === 'CONFIRMED' || s === 'CANCELLED' ? s : null;
}

export { DST_SHIFT_MS, IcsLimitError, MAX_ICS_ENTRIES, createExpansionBudget, providerStatusOf, unfoldLines, unescapeICSText, parseICS, parseVTODO, parseCategories, MAX_CATEGORIES, MAX_CATEGORY_LEN, formatICSDate, tzLocalToUTC, applyDuration, expandRRULE, rulePicksWeekday, normalizeRecurrenceOverrides, startKeyDay };
