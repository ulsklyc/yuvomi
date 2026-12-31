/**
 * Modul: RRULE UI-Helfer
 * Zweck: Wiederholungs-Formular (HTML + Logik) für Aufgaben- und Kalender-Modals
 * Abhängigkeiten: /i18n.js
 */

import { t, getLocale, formatDateInput, parseDateInput, isDateInputValid } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { shiftEndDateKey } from '/shared/date.ts';
import { hasExplicitZone, isValidTimeZone, wallTimeValue } from '/shared/timezone.ts';
import { formSwitchRowHtml } from '/components/toggle-row.ts';
import {
  NTH_ORDINALS, WEEKDAY_CODES, firstNthWeekdayFrom, followNthWeekday, nthWeekdayOf, parseNthWeekday,
  type NthWeekday,
} from '/utils/nth-weekday.ts';

const FREQ_OPTIONS = () => [
  { value: '',        label: t('rrule.freqNone') },
  { value: 'DAILY',   label: t('rrule.freqDaily') },
  { value: 'WEEKLY',  label: t('rrule.freqWeekly') },
  { value: 'MONTHLY', label: t('rrule.freqMonthly') },
  { value: 'YEARLY',  label: t('rrule.freqYearly') },
];

const WEEKDAYS = () => [
  { value: 'MO', label: t('rrule.dayMo') },
  { value: 'TU', label: t('rrule.dayTu') },
  { value: 'WE', label: t('rrule.dayWe') },
  { value: 'TH', label: t('rrule.dayTh') },
  { value: 'FR', label: t('rrule.dayFr') },
  { value: 'SA', label: t('rrule.daySa') },
  { value: 'SU', label: t('rrule.daySu') },
];

/** Zone (`tzid`) und gespeicherter Start der Serie, fuer ein UNTIL mit Uhrzeit (`untilDayOf`). */
interface RRuleSeries {
  seriesZone?: string | null;
  seriesStart?: string | null;
}

/** Eine Regel, so weit dieses Formular sie kennt. */
interface RRuleParts {
  freq: string;
  interval: number;
  byday: string[];
  until: string;
  count?: number | null;
  lastDay?: boolean;
  nth?: NthWeekday | null;
}

/** "Am dritten Sonntag": ein ganzer Satz je Paar, weil die Ordnungszahl sich in vielen Sprachen nach dem Wochentag richtet. */
const nthLabel = ({ ordinal, weekday }: NthWeekday) => t(`rrule.nth${weekday}${ordinal === -1 ? 'last' : ordinal}`);

/** Voller Name des Wochentags in der Sprache der Oberflaeche. 2023-01-01 war ein Sonntag. */
const weekdayName = (code: string) => new Intl.DateTimeFormat(getLocale(), { weekday: 'long', timeZone: 'UTC' })
  .format(new Date(Date.UTC(2023, 0, 1 + WEEKDAY_CODES.indexOf(code))));

/**
 * Wochentag eines Kalendertags als RRULE-Kuerzel, '' ohne gueltiges Datum.
 *
 * Gerechnet wird am KEY, ueber UTC-Felder: ein Date aus einem Key waere
 * Mitternacht der Browser-Zone und koennte je nach Anzeigezone auf dem
 * Nachbartag landen. Die Bestandteile werden zurueckgelesen, damit ein
 * 31. Februar keinen Wochentag bekommt.
 */
function weekdayCodeOf(startDate: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(parseDateInput(startDate) || '');
  if (!match) return '';
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  return WEEKDAY_CODES[date.getUTCDay()]!;
}

/**
 * Der Kalendertag, an dem eine Serie mit diesem UNTIL zuletzt stattfindet - so,
 * wie der Server ihn liest (#1974).
 *
 * Ein reines Datum ist dieser Tag. Ein Wert mit Uhrzeit ist ein Zeitpunkt
 * (`Z`) oder eine Ortszeit ohne Zone, und der Server vergleicht ihn nur dann
 * mit den Vorkommen, wenn deren Start selbst einen Zeitpunkt traegt
 * (`untilInstantMs`, `services/calendar-events.js`); sonst zieht auch er nur
 * den Tag. Genau so hier:
 *
 *   - bei einem zonenlosen Start (Wanduhrzeit) der Datumsteil - so liest auch
 *     der Server die Bestandsregeln aus diesem Formular (`T235959Z`);
 *   - bei einem Zeitpunkt-Start ohne Serienzone wird ein `Z`-Wert in UTC
 *     gelesen (der Server expandiert eine solche Serie in UTC-Tagen); eine
 *     Ortszeit ohne Zone hat dort keinen Zeitpunkt und bleibt beim Tag;
 *   - mit Serienzone der Ortstag des Zeitpunkts in dieser Zone. Ein Anbieter,
 *     der das Ende eines Tages in Los Angeles zurueckliefert, schreibt
 *     `20351011T065959Z` fuer den 10. Oktober; der Datumsteil zeigte den 11.,
 *     und wer dann die Wiederholung anfasste, verlaengerte die Serie um einen
 *     Tag. Liegt der Zeitpunkt vor der Startzeit der Serie an diesem Tag, ist
 *     das letzte Vorkommen das am Vortag - so schneidet Open-Xchange eine Serie
 *     (eine Sekunde vor dem Start am Schnitttag, #1269).
 *
 * @param value  UNTIL-Wert
 * @returns YYYY-MM-DD
 */
function untilDayOf(value: string, { seriesZone = null, seriesStart = null }: RRuleSeries = {}): string {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/i.exec(String(value).trim());
  if (!m) {
    const c = String(value).replace(/[TZ]/g, '');
    return `${c.slice(0, 4)}-${c.slice(4, 6)}-${c.slice(6, 8)}`;
  }
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  if (m[4] === undefined) return day;
  if (!hasExplicitZone(seriesStart)) return day;
  const ownZone = isValidTimeZone(seriesZone) ? seriesZone : null;
  if (!ownZone && !m[7]) return day;
  const zone = ownZone ?? 'UTC';
  const time = `${m[4]}:${m[5]}:${m[6]}`;
  const untilWall = m[7] ? wallTimeValue(`${day}T${time}Z`, zone) : `${day}T${time}`;
  const startWall = wallTimeValue(seriesStart, zone);
  if (!untilWall || !startWall) return day;
  const untilDay = untilWall.slice(0, 10);
  if (untilWall.slice(11) >= startWall.slice(11)) return untilDay;
  const [y, mo, d] = untilDay.split('-').map(Number);
  const prev = new Date(Date.UTC(y, mo - 1, d - 1));
  return [prev.getUTCFullYear(), String(prev.getUTCMonth() + 1).padStart(2, '0'), String(prev.getUTCDate()).padStart(2, '0')].join('-');
}

/**
 * Parsed einen RRULE-String in ein Objekt für die UI.
 *
 * Nimmt die Regel mit und ohne „RRULE:"-Präfix. Beide Schreibweisen stehen
 * nebeneinander in der Datenbank: lokal angelegte Serien speichern den nackten
 * Regelkörper, aus CalDAV/ICS eingelesene die vollständige ICS-Zeile
 * (`ics-parser.js`). Ohne das Abstreifen hieß das erste Segment `RRULE:FREQ`,
 * kein einziger Schlüssel traf, und eine synchronisierte Serie kam als
 * „keine Wiederholung" ins Formular - Speichern schrieb diese Leere fest und
 * der Sync trug den Verlust zurück in den Fremdkalender (#756). Der Server
 * macht dasselbe seit jeher (`server/services/recurrence.js`).
 *
 * @param rule   z.B. "FREQ=WEEKLY;BYDAY=MO,TH;INTERVAL=2;COUNT=10"
 * @param series Zone und Start der Serie, fuer ein UNTIL mit Uhrzeit (`untilDayOf`).
 */
export function parseRRule(rule: string | null | undefined, series: RRuleSeries = {}): Required<RRuleParts> {
  const result: Required<RRuleParts> = { freq: '', interval: 1, byday: [], until: '', count: null, lastDay: false, nth: null };
  if (!rule) return result;

  for (const segment of String(rule).replace(/^RRULE:/i, '').split(';')) {
    const eq = segment.indexOf('=');
    if (eq === -1) continue;
    const key = segment.slice(0, eq).toUpperCase();
    const val = segment.slice(eq + 1);

    if (key === 'FREQ')     result.freq     = val;
    if (key === 'INTERVAL') result.interval  = parseInt(val, 10) || 1;
    if (key === 'BYDAY')    result.byday     = val.split(',').map(d => d.trim());
    if (key === 'UNTIL') result.until = untilDayOf(val, series);
    if (key === 'COUNT') {
      const n = parseInt(val, 10);
      if (Number.isInteger(n) && n > 0) result.count = n;
    }
    // NUR `-1`. Jeder andere BYMONTHDAY bleibt fuer dieses Formular eine fremde
    // Angabe: er wird nicht gelesen, also auch nicht neu gebaut, und faellt damit
    // unter die Wortlaut-Regel unten - "am 15." kommt aus einem Fremdkalender
    // unveraendert zurueck, statt hier zu einem Haken zu werden, den niemand
    // gesetzt hat.
    if (key === 'BYMONTHDAY' && val.trim() === '-1') result.lastDay = true;
  }
  // "3SU" ist kein Wochentag der Wochenknoepfe, sondern die Monatswahl (#2876).
  result.nth = parseNthWeekday(rule);
  if (result.nth) result.byday = [];
  return result;
}

/**
 * Baut einen RRULE-String aus den UI-Werten. UNTIL und COUNT schließen sich
 * gegenseitig aus (RFC 5545); COUNT hat Vorrang, falls beide gesetzt sind (#513).
 *
 * UNTIL IST EIN REINES DATUM (#1974). Bis hierher stand `T235959Z` dahinter,
 * das Ende des UTC-Tags: eine Serie mit eigener Zone endete damit schon in
 * Yuvomi am falschen Vorkommen, und jeder Anbieter las den Zeitpunkt statt des
 * Tags - oestlich von UTC ein Vorkommen mehr, westlich eines weniger. Das Datum
 * ist der Tag, den hier jemand eingetragen hat; in den Zeitpunkt, den ein
 * Empfaenger neben einem getimten DTSTART verlangt, rechnet es der Server erst
 * beim Hinausgehen um, in der Zone, in der dieser Empfaenger die Vorkommen
 * rechnet (`server/utils/rrule-until.js`).
 * @returns RRULE-String oder null (keine Wiederholung)
 */
export function buildRRule({ freq, interval, byday, until, count = null, lastDay = false, nth = null }: RRuleParts): string | null {
  if (!freq) return null;

  const parts = [`FREQ=${freq}`];
  if (interval > 1) parts.push(`INTERVAL=${interval}`);
  if (freq === 'WEEKLY' && byday.length > 0) {
    parts.push(`BYDAY=${byday.join(',')}`);
  }
  // Nur monatlich: "am letzten Tag des Jahres" waere jeder 31. Dezember und
  // damit ein fester Tag - die Angabe traegt dort nichts bei (#960).
  if (freq === 'MONTHLY' && lastDay) parts.push('BYMONTHDAY=-1');
  else if (freq === 'MONTHLY' && nth) parts.push(`BYDAY=${nth.ordinal}${nth.weekday}`);
  if (count && count > 0) {
    parts.push(`COUNT=${count}`);
  } else if (until) {
    parts.push(`UNTIL=${until.replace(/-/g, '')}`);
  }
  return parts.join(';');
}

/**
 * Rendert das HTML für die Wiederholungs-Felder.
 * @param {string} prefix - ID-Prefix (z.B. "task" oder "event")
 * @param {string|null} existingRule - bestehende RRULE oder null
 * @param {{ allowCount?: boolean, allowFromCompletion?: boolean, fromCompletion?: boolean,
 *           expandsFromStart?: boolean, startDate?: string }} [opts]
 *        allowCount aktiviert die "Nach N Terminen"-Endebedingung (COUNT). Nur
 *        für Kontexte mit startverankerter Expansion (Kalender). Aufgaben sind
 *        abschluss-getrieben und kennen keine COUNT-Semantik (#513).
 *        allowFromCompletion aktiviert den Ankerschalter "ab Erledigung" (#658) -
 *        umgekehrt nur dort, wo es ein Erledigen gibt: ein Termin wird nicht
 *        abgehakt, für ihn gäbe es keinen zweiten Anker.
 *        expandsFromStart sagt, ob das Modul die Regel vom Startdatum aus
 *        ausrechnet (Kalender) oder ein einzelnes Datum fortschreibt (Aufgaben).
 *        Nur davon haengt ab, welcher Monatsletzten-Hinweis stimmt.
 *        startDate ist ein explizit vom aufrufenden Modul gelieferter
 *        kanonischer Datums-Key für die konkrete Kalender-Vorschau.
 *        seriesZone/seriesStart sind Zone (`tzid`) und gespeicherter Start der
 *        bestehenden Serie; ohne sie zeigt ein UNTIL mit Uhrzeit seinen
 *        Datumsteil (`untilDayOf`).
 * @returns {string} HTML-String
 */
function canShowConcreteMonthEnd(rule: string | null, firstDate: string): boolean {
  if (!rule) return true;

  // Eingelesene Regeln koennen mehr ausdruecken als dieses Formular. Ein
  // BYDAY-Filter macht aus "Monatsletzter" z.B. "Monatsletzter, falls Montag";
  // dann waere das rechnerische Monatsende nicht zwingend ein Vorkommen. Statt
  // im Browser eine zweite RRULE-Engine anzufangen, bleibt die Vorschau fuer
  // alles ausser dem vom Formular selbst schreibbaren Subset bewusst allgemein.
  const allowed = new Set(['FREQ', 'INTERVAL', 'BYMONTHDAY', 'UNTIL', 'COUNT']);
  let until = null;
  for (const segment of String(rule).replace(/^RRULE:/i, '').split(';')) {
    const eq = segment.indexOf('=');
    if (eq === -1) return false;
    const key = segment.slice(0, eq).toUpperCase();
    const value = segment.slice(eq + 1);
    if (!allowed.has(key)) return false;
    if (key === 'UNTIL') {
      const match = /^(\d{4})(\d{2})(\d{2})(?:T\d{6}Z?)?$/.exec(value);
      if (!match) return false;
      until = `${match[1]}-${match[2]}-${match[3]}`;
    }
  }
  return !until || until >= firstDate;
}

export function monthEndHintText(
  startDate: string | null | undefined,
  { expandsFromStart = false, rule = null }: { expandsFromStart?: boolean; rule?: string | null } = {},
): string {
  if (!expandsFromStart) return t('rrule.lastDayOfMonthHintNext');

  // Der Aufrufer liefert einen kanonischen Datums-Key. parseDateInput erlaubt
  // zusätzlich die aktuelle Anzeigeform, aber die Kalendermathematik validiert
  // die Bestandteile noch einmal selbst: ein Date würde den 31. Februar sonst
  // still in den März normalisieren und eine überzeugende falsche Vorschau
  // anzeigen.
  const dateKey = parseDateInput(startDate);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return t('rrule.lastDayOfMonthHint');

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  if (candidate.getUTCFullYear() !== year
      || candidate.getUTCMonth() !== month - 1
      || candidate.getUTCDate() !== day) {
    return t('rrule.lastDayOfMonthHint');
  }

  const monthEnd = new Date(Date.UTC(year, month, 0));
  const firstDate = [
    monthEnd.getUTCFullYear(),
    String(monthEnd.getUTCMonth() + 1).padStart(2, '0'),
    String(monthEnd.getUTCDate()).padStart(2, '0'),
  ].join('-');

  if (!canShowConcreteMonthEnd(rule, firstDate)) {
    return t('rrule.lastDayOfMonthHint');
  }

  if (dateKey === firstDate) {
    return t('rrule.lastDayOfMonthHintSame', { date: dateText(dateKey, { year: true }) });
  }
  return t('rrule.lastDayOfMonthHintOverride', {
    startDate: dateText(dateKey, { year: true }),
    firstDate: dateText(firstDate, { year: true }),
  });
}

export interface RRuleFieldOptions extends RRuleSeries {
  /**
   * Pflicht, nie weggelassen (#960): rechnet das Modul die Regel vom Startdatum
   * aus (Kalender, true) oder schreibt es ein einzelnes Datum fort (Aufgaben,
   * false)? Davon haengt der Hinweis zum Monatsletzten ab, und ein neues Modul
   * soll die Frage beantworten, statt den falschen Hinweis still zu erben. Der
   * Typ haelt das: ein Aufrufer ohne Antwort ist ein Fehler in `npm run typecheck`.
   */
  expandsFromStart: boolean;
  /** "endet nach N Malen" anbieten */
  allowCount?: boolean;
  /** "monatlich am n-ten Wochentag" anbieten (#2876); nur der Kalender */
  allowNthWeekday?: boolean;
  /** "ab Erledigung" anbieten */
  allowFromCompletion?: boolean;
  /** "ab Erledigung" ist gewaehlt */
  fromCompletion?: boolean;
  /** Tagesschluessel des Starts, vom Aufrufer geliefert; das Widget kennt keine Feld-IDs des Moduls */
  startDate?: string | null;
  /** The day of the start in the zone the series is counted in, where it differs (#2876) */
  ruleDate?: string | null;
}

export function renderRRuleFields(prefix: string, existingRule: string | null | undefined, opts: RRuleFieldOptions): string {
  const allowCount = !!opts.allowCount;
  // NICHT AN `allowCount` GEHAENGT, obwohl beide heute denselben Wert haben.
  // Sie beantworten verschiedene Fragen: `allowCount` fragt, ob "endet nach N
  // Malen" angeboten wird, diese hier, ob das Modul die Regel ueberhaupt vom
  // Startdatum aus ausrechnet. Der Kalender tut es, die Aufgabe nicht - sie ist
  // eine Zeile mit einem Faelligkeitsdatum, das die Liste direkt liest. Wer die
  // beiden koppelt, bekommt beim naechsten Modul den falschen Hinweis.
  const expandsFromStart = !!opts.expandsFromStart;
  const allowFromCompletion = !!opts.allowFromCompletion;
  const fromCompletion = !!opts.fromCompletion;
  const series = { seriesZone: opts.seriesZone ?? null, seriesStart: opts.seriesStart ?? null };
  const parsed = parseRRule(existingRule, series);

  // aria-describedby haengt am SELBEN Zustand wie der Hinweis, nicht nur dessen
  // hidden-Attribut: ein direkt referenzierter Knoten zaehlt zur Beschreibung,
  // AUCH wenn er verborgen ist (accname 1.2 §4.3.1, Schritt 2A nimmt genau die
  // direkt Referenzierten von der Verborgen-Regel aus). Bliebe die Referenz
  // stehen, hoerte ein Screenreader-Nutzer den Hinweis weiter, den Sehende
  // schon nicht mehr sehen - und zwar ausgerechnet den, der die Frage
  // beantwortet, die er mit seiner Auswahl gerade beantwortet hat.
  const hintRef = parsed.freq ? '' : ` aria-describedby="${prefix}-rrule-hint"`;

  const freqOpts = FREQ_OPTIONS().map(o =>
    `<option value="${o.value}" ${parsed.freq === o.value ? 'selected' : ''}>${o.label}</option>`
  ).join('');

  // OHNE BYDAY WIEDERHOLT SICH EINE WOCHENSERIE AM WOCHENTAG IHRES STARTS
  // (#1607). Das ist keine Leere, sondern eine Angabe - nur stand sie nirgends:
  // alle sieben Knoepfe wirkten "aus", waehrend die Serie donnerstags lief.
  // Der Starttag wird deshalb als aktiv GEZEIGT und traegt `data-implied`:
  // abgeleitet, nicht gewaehlt. getRRuleValues liest ihn nicht mit, die Regel
  // einer Bestandsserie bleibt also im Wortlaut, und die Serie zieht weiter mit
  // ihrem Start um, wenn jemand den Termin verschiebt.
  const impliedDay = parsed.byday.length ? '' : weekdayCodeOf(opts.startDate);
  const dayBtns = WEEKDAYS().map(d => {
    const implied = d.value === impliedDay;
    const active = implied || parsed.byday.includes(d.value);
    return `<button type="button" class="rrule-day ${active ? 'rrule-day--active' : ''}"
             data-day="${d.value}" aria-label="${d.label}" aria-pressed="${active}"${implied ? ' data-implied="true"' : ''}>${d.label}</button>`;
  }).join('');

  // Endebedingung: Nie / Am Datum (UNTIL) / Nach N Terminen (COUNT). COUNT und
  // UNTIL schließen sich aus (RFC 5545) – der Selektor blendet je Wahl ein Feld ein.
  // COUNT nur wenn allowCount (Kalender); sonst wird ein bestehendes COUNT wie
  // "kein Ende" behandelt (Aufgaben-Engine kennt COUNT ohnehin nicht).
  const endType = (allowCount && parsed.count) ? 'count' : (parsed.until ? 'until' : 'never');
  const endOpts = [
    { value: 'never', label: t('rrule.endNever') },
    { value: 'until', label: t('rrule.endOnDate') },
    ...(allowCount ? [{ value: 'count', label: t('rrule.endAfter') }] : []),
  ].map(o => `<option value="${o.value}" ${endType === o.value ? 'selected' : ''}>${o.label}</option>`).join('');

  // Die Ausgangsregel im Wortlaut, für den Unverändert-Fall in getRRuleValues.
  // `esc` ist hier nicht nötig und wäre falsch: der Wert durchläuft den
  // Validator des Servers, und ein RRULE-Zeichenvorrat kennt keine Anführungs-
  // zeichen. Trotzdem attributsicher quoten - der Wert kommt aus einem
  // Fremdkalender, nicht aus dieser Oberfläche.
  // Daneben das Ende, wie es das Formular zeigt: getRRuleValues vergleicht
  // gegen dieselbe Lesart, ohne Zone und Start der Serie noch einmal zu kennen.
  const sourceRule = existingRule
    ? `<input type="hidden" id="${prefix}-rrule-source" value="${String(existingRule).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)}">`
      + `<input type="hidden" id="${prefix}-rrule-source-until" value="${parsed.until.replace(/[^0-9-]/g, '')}">`
    : '';

  // Ohne gespeicherte Wahl steht der Vorschlag zum Start bereit, noch verborgen.
  const nth = parsed.nth ?? nthWeekdayOf(parseDateInput(opts.ruleDate ?? opts.startDate)) ?? { ordinal: 1, weekday: 'MO' };
  const nthHtml = opts.allowNthWeekday ? `
          ${formSwitchRowHtml({ label: t('rrule.nthWeekday'), checked: Boolean(parsed.nth), attrs: { id: `${prefix}-rrule-nth` } })}
          <div class="rrule-row" id="${prefix}-rrule-nth-fields"${parsed.nth ? '' : ' hidden'}>
            <div class="form-group">
              <label class="label form-label" for="${prefix}-rrule-nth-ordinal">${t('waste.ordinalPositionLabel')}</label>
              <select class="input form-input" id="${prefix}-rrule-nth-ordinal">${NTH_ORDINALS.map((ordinal) =>
                `<option value="${ordinal}" ${nth.ordinal === ordinal ? 'selected' : ''}>${nthLabel({ ordinal, weekday: nth.weekday })}</option>`).join('')}</select>
            </div>
            <div class="form-group">
              <label class="label form-label" for="${prefix}-rrule-nth-weekday">${t('waste.ordinalWeekdayLabel')}</label>
              <select class="input form-input" id="${prefix}-rrule-nth-weekday">${WEEKDAYS().map(({ value }) =>
                `<option value="${value}" ${nth.weekday === value ? 'selected' : ''}>${weekdayName(value)}</option>`).join('')}</select>
            </div>
          </div>
          <p class="rrule-anchor__hint" id="${prefix}-rrule-nth-hint" hidden></p>` : '';

  return `
    <div class="rrule-fields" id="${prefix}-rrule-fields">
      ${sourceRule}
      <div class="form-group">
        <label class="label form-label" for="${prefix}-rrule-freq">${t('rrule.labelRepeat')}</label>
        <select class="input form-input" id="${prefix}-rrule-freq"${hintRef}>
          ${freqOpts}
        </select>
        <p class="rrule-hint" id="${prefix}-rrule-hint" ${parsed.freq ? 'hidden' : ''}>${t('rrule.intervalHint')}</p>
      </div>

      <div class="rrule-details" id="${prefix}-rrule-details" ${parsed.freq ? '' : 'hidden'}>
        <div class="rrule-row">
          <div class="form-group">
            <label class="label form-label" for="${prefix}-rrule-interval">${t('rrule.labelEvery')}</label>
            <div class="rrule-interval-wrap">
              <input class="input form-input" type="number" id="${prefix}-rrule-interval"
                     min="1" max="99" value="${parsed.interval}" inputmode="numeric" style="width:64px;text-align:center">
              <span class="rrule-interval-unit" id="${prefix}-rrule-unit">${intervalUnitLabel(parsed.freq, parsed.interval)}</span>
            </div>
          </div>
          <div class="form-group">
            <label class="label form-label" for="${prefix}-rrule-end">${t('rrule.labelEnds')}</label>
            <select class="input form-input" id="${prefix}-rrule-end">
              ${endOpts}
            </select>
          </div>
        </div>

        <div class="rrule-row rrule-end-inputs">
          <div class="form-group rrule-until-field" id="${prefix}-rrule-until-wrap" ${endType === 'until' ? '' : 'hidden'}>
            <label class="label form-label" for="${prefix}-rrule-until">${t('rrule.labelUntil')}</label>
            <yuvomi-datepicker type="date" id="${prefix}-rrule-until"
                   value="${formatDateInput(parsed.until)}"></yuvomi-datepicker>
          </div>
          ${allowCount ? `<div class="form-group rrule-count-field" id="${prefix}-rrule-count-wrap" ${endType === 'count' ? '' : 'hidden'}>
            <label class="label form-label" for="${prefix}-rrule-count">${t('rrule.labelCount')}</label>
            <div class="rrule-interval-wrap">
              <input class="input form-input" type="number" id="${prefix}-rrule-count"
                     min="1" max="999" value="${parsed.count || 10}" inputmode="numeric" style="width:64px;text-align:center">
              <span class="rrule-interval-unit">${t('rrule.unitOccurrences')}</span>
            </div>
          </div>` : ''}
        </div>

        <div class="rrule-weekdays" id="${prefix}-rrule-weekdays" ${parsed.freq === 'WEEKLY' ? '' : 'hidden'}>
          <label class="label form-label">${t('rrule.labelOnDays')}</label>
          <div class="rrule-day-grid">${dayBtns}</div>
        </div>

        <!-- DIE EINE ANGABE, DIE SICH NICHT ALS DATUM SCHREIBEN LAESST (#960).
             "Am 15." braucht kein Feld - dafuer legt man die Serie am 15. an.
             "Am letzten Tag" dagegen meint in jedem Monat einen anderen und ist
             aus einem Startdatum allein nicht ableitbar: eine am 31. Januar
             begonnene Serie sah aus wie "letzter Tag" und verlor das im ersten
             kurzen Monat. Nur bei MONTHLY sichtbar, aus demselben Grund, aus
             dem buildRRule sie nur dort schreibt. -->
        <div class="rrule-monthday" id="${prefix}-rrule-monthday" ${parsed.freq === 'MONTHLY' ? '' : 'hidden'}>
          ${formSwitchRowHtml({ label: t('rrule.lastDayOfMonth'), checked: Boolean(parsed.lastDay), attrs: {
            id: `${prefix}-rrule-last-day`,
            'aria-describedby': parsed.lastDay ? `${prefix}-rrule-monthday-hint` : null,
          } })}
          <!-- DAS EINGETRAGENE DATUM BLEIBT STEHEN (#960) - was daraus folgt,
               ist aber in den beiden Modulen VERSCHIEDEN, und ein Hinweis, der
               das Gegenteil verspricht, ist schlimmer als keiner.
               Der Kalender rechnet die Regel vom Startdatum aus aus: wer den
               15. eintraegt und ankreuzt, sieht als ersten Termin den 31.
               Die Aufgabe tut das nicht. Sie ist eine Zeile mit einem
               Faelligkeitsdatum, das Liste, Ueberfaelligkeit und Countdown
               direkt lesen - sie bleibt am 15. faellig, und erst der Durchlauf
               NACH dem Abhaken faellt auf den Monatsletzten.
               Der Kalender liefert sein aktives Startdatum deshalb über die
               Komponenten-Schnittstelle. Der Baustein greift nie selbst nach
               einem Startdatum-Feld: Kalender und Aufgaben benennen es anders,
               und im Kalender wechselt es zusätzlich mit „ganztägig". -->
          <p class="rrule-anchor__hint" id="${prefix}-rrule-monthday-hint"${parsed.lastDay ? '' : ' hidden'}>${
            monthEndHintText(opts.startDate, { expandsFromStart, rule: existingRule })
          }</p>
          ${nthHtml}
        </div>

        ${allowFromCompletion ? `
        <div class="rrule-anchor">
          ${formSwitchRowHtml({ label: t('rrule.fromCompletionLabel'), checked: Boolean(fromCompletion), attrs: { id: `${prefix}-rrule-from-completion` } })}
          <p class="rrule-anchor__hint">${t('rrule.fromCompletionHint')}</p>
        </div>` : ''}

      </div>
    </div>
  `;
}

/**
 * Das Wort hinter „Alle N": Einheit in Ein- oder Mehrzahl.
 *
 * Versteht beide Schreibweisen - die RRULE-Frequenz (`WEEKLY`) und die
 * Budget-Einheit (`weekly`, #636). Die Zuordnung Einheit → Wort lag sonst ein
 * zweites Mal im Budget-Modal, sobald auch dort „alle N Monate" wählbar wurde.
 *
 * @param unit   DAILY|WEEKLY|MONTHLY|YEARLY oder weekly|monthly|yearly
 * @param count  Anzahl, entscheidet über Ein-/Mehrzahl
 */
export function intervalUnitLabel(unit: string | null | undefined, count = 1): string {
  const n = count > 1;
  switch (String(unit || '').toUpperCase()) {
    case 'DAILY':   return n ? t('rrule.unitDays')   : t('rrule.unitDay');
    case 'WEEKLY':  return n ? t('rrule.unitWeeks')  : t('rrule.unitWeek');
    case 'MONTHLY': return n ? t('rrule.unitMonths') : t('rrule.unitMonth');
    case 'YEARLY':  return n ? t('rrule.unitYears')  : t('rrule.unitYear');
    default:        return '';
  }
}


/**
 * Beschreibt eine RRULE in einem Satz: „Alle 2 Wochen (Mo, Do) bis 31.12.2026".
 *
 * Für die Detailansicht: Ob ein Termin wöchentlich wiederkehrt, war bisher nur
 * im Bearbeitungsformular zu sehen - man musste den Termin öffnen, um eine
 * Leseinformation zu bekommen.
 *
 * @param opts Der Anker steht nicht in der
 *        RRULE (RFC 5545 kennt ihn nicht) und muss deshalb hier hereingereicht
 *        werden. Ohne ihn läse sich „Jede Woche" für zwei verschiedene Serien
 *        gleich, obwohl sie an verschiedenen Tagen wiederkommen (#658).
 *        seriesZone/seriesStart wie bei renderRRuleFields.
 * @returns leerer String, wenn keine Wiederholung
 */
export function describeRRule(rule: string | null | undefined, opts: RRuleSeries & { fromCompletion?: boolean } = {}): string {
  const p = parseRRule(rule, opts);
  if (!p.freq) return '';

  // Die Beschriftungen kommen aus denselben Listen, die auch das Formular füllt.
  // Eine zweite Wert-zu-Label-Zuordnung daneben hiesse, jede künftige Frequenz
  // an zwei Stellen zu pflegen.
  const parts = [
    p.interval > 1
      ? `${t('rrule.labelEvery')} ${p.interval} ${intervalUnitLabel(p.freq, p.interval)}`
      : (FREQ_OPTIONS().find((o) => o.value === p.freq)?.label ?? t('rrule.freqDaily')),
  ];

  // Wochentage nur bei WEEKLY: bei jeder anderen Frequenz trägt BYDAY in dieser
  // Oberfläche keine Bedeutung (buildRRule schreibt es dort auch nicht).
  if (p.freq === 'WEEKLY' && p.byday.length) {
    const weekdays = WEEKDAYS();
    const days = p.byday.map((d) => weekdays.find((w) => w.value === d)?.label).filter(Boolean);
    if (days.length) parts.push(`(${days.join(', ')})`);
  }

  // Der letzte Tag gehört in die Zusammenfassung, sonst liest sich eine am 15.
  // begonnene Serie wie „monatlich" und sieht damit aus wie eine, die auch am
  // 15. wiederkommt - während ihr nächstes Vorkommen der 28. Februar ist. Die
  // Angabe steht in der Klammer, wo bei WEEKLY die Wochentage stehen: beide
  // beantworten dieselbe Frage.
  if (p.freq === 'MONTHLY' && p.lastDay) parts.push(`(${t('rrule.lastDayOfMonth')})`);
  if (p.nth) parts.push(`(${nthLabel(p.nth)})`);

  // Die Endebedingung ist eine eigene Aussage und bekommt einen Trenner:
  // „Alle 2 Monate 5 Termine" las sich wie ein verunglückter Satz.
  let rhythm = parts.join(' ');
  if (opts.fromCompletion) rhythm += ` · ${t('rrule.summaryFromCompletion')}`;
  if (p.count) return `${rhythm} · ${t('rrule.summaryCount', { count: p.count })}`;
  if (p.until) return `${rhythm} · ${t('rrule.summaryUntil', { date: dateText(p.until) })}`;
  return rhythm;
}

/**
 * Die Wiederholung als fertige Zeile für die Detailansicht.
 *
 * Wohnt hier statt in detail-view.ts, weil dieses Modul das Konzept
 * „Wiederholungsregel" besitzt - Kalender und Aufgaben bauten die Zeile sonst
 * beide selbst, wortgleich bis auf die Entität.
 *
 * @param opts siehe describeRRule
 */
export function recurrenceRow(rule: string | null | undefined, opts: Parameters<typeof describeRRule>[1] = {}) {
  return { icon: 'repeat', label: t('rrule.labelRepeat'), value: describeRRule(rule, opts) };
}

/**
 * Bindet Events an die RRULE-Felder (Freq-Change, Day-Toggle, etc.)
 * @param root   Container-Element
 * @param prefix ID-Prefix
 * @param opts   Das aufrufende Modul liefert bei Bedarf sein aktuelles Startdatum;
 *        der RRULE-Baustein kennt keine fremden Feldselektoren. `getRuleDate`: see `ruleDate`.
 * @returns `refreshStartDate` ruft der Aufrufer bei JEDER Aenderung seines
 *          Startdatums: Monatsletzten-Vorschau und Wochentags-Vorauswahl
 *          haengen beide daran.
 */
export function bindRRuleEvents(
  root: ParentNode,
  prefix: string,
  opts: {
    expandsFromStart?: boolean;
    getStartDate?: () => string | null | undefined;
    getRuleDate?: () => string | null | undefined;
  } = {},
) {
  const freqSelect  = root.querySelector<HTMLSelectElement>(`#${prefix}-rrule-freq`);
  const details     = root.querySelector<HTMLElement>(`#${prefix}-rrule-details`);
  const weekdays    = root.querySelector<HTMLElement>(`#${prefix}-rrule-weekdays`);
  const monthday    = root.querySelector<HTMLElement>(`#${prefix}-rrule-monthday`);
  const unitEl      = root.querySelector<HTMLElement>(`#${prefix}-rrule-unit`);
  const intervalEl  = root.querySelector<HTMLInputElement>(`#${prefix}-rrule-interval`);
  const endSelect   = root.querySelector<HTMLSelectElement>(`#${prefix}-rrule-end`);
  const untilWrap   = root.querySelector<HTMLElement>(`#${prefix}-rrule-until-wrap`);
  const countWrap   = root.querySelector<HTMLElement>(`#${prefix}-rrule-count-wrap`);
  const untilInput  = root.querySelector<HTMLInputElement>(`#${prefix}-rrule-until`);
  const countInput  = root.querySelector<HTMLInputElement>(`#${prefix}-rrule-count`);
  const hint        = root.querySelector<HTMLElement>(`#${prefix}-rrule-hint`);
  const monthdayHint = root.querySelector<HTMLElement>(`#${prefix}-rrule-monthday-hint`);
  const lastDayInput = root.querySelector<HTMLInputElement>(`#${prefix}-rrule-last-day`);
  const nthInput     = root.querySelector<HTMLInputElement>(`#${prefix}-rrule-nth`);
  const nthFields    = root.querySelector<HTMLElement>(`#${prefix}-rrule-nth-fields`);
  const nthOrdinal   = root.querySelector<HTMLSelectElement>(`#${prefix}-rrule-nth-ordinal`);
  const nthWeekday   = root.querySelector<HTMLSelectElement>(`#${prefix}-rrule-nth-weekday`);
  const nthHint      = root.querySelector<HTMLElement>(`#${prefix}-rrule-nth-hint`);

  // Der zuletzt gueltige Start: an ihm haengt, ob die Wahl mitwandert.
  const startKey = () => parseDateInput((opts.getRuleDate ?? opts.getStartDate)?.());
  let nthStart = nthWeekdayOf(startKey()) ? startKey() : '';

  /** Anzeige zur Wahl: Felder, Ordnungswoerter im Geschlecht des Tages, erster Termin. */
  const syncNth = () => {
    if (!nthInput || !nthOrdinal || !nthWeekday) return;
    const weekday = nthWeekday.value;
    for (const option of Array.from(nthOrdinal.options ?? [])) {
      option.textContent = nthLabel({ ordinal: Number(option.value), weekday });
    }
    if (nthFields) nthFields.hidden = !nthInput.checked;
    if (!nthHint) return;
    const interval = parseInt(intervalEl?.value as string, 10) || 1;
    const start = startKey();
    const first = nthInput.checked
      ? firstNthWeekdayFrom(start, { ordinal: Number(nthOrdinal.value), weekday }, interval) : null;
    nthHint.hidden = !first || first === start;
    if (nthHint.hidden) nthInput.removeAttribute('aria-describedby');
    else {
      nthInput.setAttribute('aria-describedby', nthHint.id);
      // The form shows the start on the clock of the display, so the first one is named there too.
      const shown = parseDateInput(opts.getStartDate?.()) || start;
      nthHint.textContent = t('rrule.lastDayOfMonthHintOverride', {
        startDate: dateText(shown, { year: true }),
        firstDate: dateText(shiftEndDateKey(start, shown, first!), { year: true }),
      });
    }
  };

  const refreshNth = () => {
    const start = startKey();
    const suggested = nthWeekdayOf(start);
    if (nthInput && nthOrdinal && nthWeekday && suggested) {
      const next = nthInput.checked && nthStart
        ? followNthWeekday({ ordinal: Number(nthOrdinal.value), weekday: nthWeekday.value }, nthStart, start)
        : nthInput.checked ? null : suggested;
      if (next) {
        nthOrdinal.value = String(next.ordinal);
        nthWeekday.value = next.weekday;
      }
      nthStart = start;
    }
    syncNth();
  };

  const refreshMonthdayHint = () => {
    if (!monthdayHint || typeof opts.getStartDate !== 'function') return;
    const current = getRRuleValues(root, prefix);
    monthdayHint.textContent = monthEndHintText(opts.getStartDate(), {
      expandsFromStart: !!opts.expandsFromStart,
      // Die eigenen Felder sind die Wahrheit fuer die Live-Vorschau. Bei einer
      // ungueltigen UNTIL-Eingabe ist kein konkreter Termin belegbar; der
      // Platzhalter erzwingt deshalb denselben sicheren generischen Rueckfall
      // wie ein nicht unterstuetztes importiertes Regelteil.
      rule: current.valid_until ? current.recurrence_rule : 'INVALID',
    });
  };

  const syncMonthdayHintVisibility = () => {
    if (!monthdayHint || !lastDayInput) return;
    monthdayHint.hidden = !lastDayInput.checked;
    if (lastDayInput.checked) {
      lastDayInput.setAttribute('aria-describedby', monthdayHint.id || `${prefix}-rrule-monthday-hint`);
    } else {
      lastDayInput.removeAttribute('aria-describedby');
    }
  };

  // Die Wochentags-Vorauswahl (#1607). `impliedDays` heisst: kein Knopf traegt
  // eine Wahl des Nutzers oder der gespeicherten Regel - dann zeigt genau der
  // Wochentag des Starts "aktiv", und er zieht mit dem Startdatum um.
  const dayButtons = [...root.querySelectorAll<HTMLElement>(`#${prefix}-rrule-weekdays .rrule-day`)];
  const chosenDays = () => dayButtons.filter(
    (btn) => btn.classList.contains('rrule-day--active') && !btn.hasAttribute('data-implied'),
  );
  let impliedDays = chosenDays().length === 0;

  const setDay = (btn: HTMLElement, active: boolean, implied: boolean) => {
    btn.classList.toggle('rrule-day--active', active);
    btn.setAttribute('aria-pressed', String(active));
    if (implied) btn.setAttribute('data-implied', 'true');
    else         btn.removeAttribute('data-implied');
  };

  const refreshImpliedDay = () => {
    if (!impliedDays) return;
    const code = typeof opts.getStartDate === 'function' ? weekdayCodeOf(opts.getStartDate()) : '';
    for (const btn of dayButtons) setDay(btn, btn.dataset.day === code, btn.dataset.day === code);
  };

  const refreshStartDate = () => {
    refreshMonthdayHint();
    refreshImpliedDay();
    refreshNth();
  };

  if (!freqSelect) return { refreshMonthdayHint, refreshStartDate };

  freqSelect.addEventListener('change', () => {
    const freq = freqSelect.value;
    if (details)  details.hidden  = !freq;
    if (weekdays) weekdays.hidden = freq !== 'WEEKLY';
    if (monthday) monthday.hidden = freq !== 'MONTHLY';
    // Beim Wechsel weg von "monatlich" verliert die Wahl ihre Bedeutung. Der
    // Haken bleibt gesetzt, damit ein versehentlicher Wechsel und zurueck ihn
    // nicht verschluckt - buildRRule schreibt ihn ohnehin nur bei MONTHLY.
    // Der Hinweis ist die Umkehrung des Detailbereichs: er beantwortet die Frage
    // "sind das die einzigen vier Takte?", und sobald der Takt sichtbar danebensteht,
    // hat sie sich erledigt (#862). Die Beschreibung des Auswahlfelds geht mit -
    // ein verborgener, aber referenzierter Knoten wird trotzdem vorgelesen.
    if (hint) {
      hint.hidden = !!freq;
      if (freq) freqSelect.removeAttribute('aria-describedby');
      else      freqSelect.setAttribute('aria-describedby', hint.id || `${prefix}-rrule-hint`);
    }
    refreshStartDate();
    updateUnit();
  });

  endSelect?.addEventListener('change', () => {
    const mode = endSelect.value;
    if (untilWrap) untilWrap.hidden = mode !== 'until';
    if (countWrap) countWrap.hidden = mode !== 'count';
    refreshMonthdayHint();
  });

  intervalEl?.addEventListener('input', updateUnit);
  intervalEl?.addEventListener('input', syncNth);
  nthOrdinal?.addEventListener('change', syncNth);
  nthWeekday?.addEventListener('change', syncNth);
  untilInput?.addEventListener('change', refreshMonthdayHint);
  countInput?.addEventListener('input', refreshMonthdayHint);
  // "Letzter Tag" und "am n-ten Wochentag" beantworten dieselbe Frage.
  nthInput?.addEventListener('change', () => {
    if (nthInput.checked && lastDayInput) {
      lastDayInput.checked = false;
      syncMonthdayHintVisibility();
    }
    syncNth();
  });
  lastDayInput?.addEventListener('change', () => {
    if (lastDayInput.checked && nthInput) {
      nthInput.checked = false;
      syncNth();
    }
    refreshMonthdayHint();
    syncMonthdayHintVisibility();
  });

  // Day-Toggle
  dayButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      // Die erste Beruehrung macht aus dem gezeigten Starttag eine Wahl: wer
      // "Montag" dazunimmt, will Montag UND den Tag, der schon aktiv aussah.
      if (impliedDays) {
        impliedDays = false;
        for (const other of dayButtons) other.removeAttribute('data-implied');
      }
      setDay(btn, !btn.classList.contains('rrule-day--active'), false);
      // Kein Tag gewaehlt heisst wieder "am Wochentag des Starts" - die Anzeige
      // faellt auf ihn zurueck, statt sieben Knoepfe "aus" zu zeigen, waehrend
      // die Serie trotzdem laeuft.
      if (chosenDays().length === 0) {
        impliedDays = true;
        refreshImpliedDay();
      }
    });
  });

  function updateUnit() {
    if (!unitEl) return;
    const interval = parseInt(intervalEl?.value as string, 10) || 1;
    unitEl.textContent = intervalUnitLabel(freqSelect!.value, interval);
  }

  refreshStartDate();
  syncMonthdayHintVisibility();
  return { refreshMonthdayHint, refreshStartDate };
}

/**
 * Liest die aktuellen RRULE-Werte aus dem Formular.
 * @param root   Container-Element
 * @param prefix ID-Prefix
 */
export function getRRuleValues(root: ParentNode, prefix: string) {
  const freq     = root.querySelector<HTMLSelectElement>(`#${prefix}-rrule-freq`)?.value || '';
  const interval = parseInt(root.querySelector<HTMLInputElement>(`#${prefix}-rrule-interval`)?.value as string, 10) || 1;
  const endMode  = root.querySelector<HTMLSelectElement>(`#${prefix}-rrule-end`)?.value || 'never';
  const untilInput = root.querySelector<HTMLInputElement>(`#${prefix}-rrule-until`);
  const untilRaw = endMode === 'until' ? (untilInput?.value || '') : '';
  const until = parseDateInput(untilRaw);
  const count = endMode === 'count'
    ? (parseInt(root.querySelector<HTMLInputElement>(`#${prefix}-rrule-count`)?.value as string, 10) || null)
    : null;

  const byday: string[] = [];
  // Der nur GEZEIGTE Starttag (`data-implied`, #1607) ist keine Wahl und
  // erzeugt kein BYDAY: sonst schriebe jedes Speichern eine Bestandsserie um.
  root.querySelectorAll<HTMLElement>(`#${prefix}-rrule-weekdays .rrule-day--active:not([data-implied])`).forEach(btn => {
    byday.push(btn.dataset.day!);
  });

  const lastDay = !!root.querySelector<HTMLInputElement>(`#${prefix}-rrule-last-day`)?.checked;

  const nthInput = root.querySelector<HTMLInputElement>(`#${prefix}-rrule-nth`);
  const source = root.querySelector<HTMLInputElement>(`#${prefix}-rrule-source`)?.value || '';
  const sourceParsed = parseRRule(source);
  const chosenNth = nthInput?.checked ? {
    ordinal: Number(root.querySelector<HTMLSelectElement>(`#${prefix}-rrule-nth-ordinal`)?.value),
    weekday: root.querySelector<HTMLSelectElement>(`#${prefix}-rrule-nth-weekday`)?.value || '',
  } : null;
  // Where the choice is not offered (tasks), a stored one stays: the form cannot show it, so
  // changing the interval or the end must not turn it into a day of the month.
  const nth = nthInput ? chosenNth : sourceParsed.nth;

  const built = buildRRule({ freq, interval, byday, until, count, lastDay, nth });

  // WER NICHTS ÄNDERT, ÄNDERT NICHTS: Dieses Formular kennt nur einen Ausschnitt
  // von RFC 5545 (FREQ, INTERVAL, BYDAY, UNTIL, COUNT). Eine aus einem
  // Fremdkalender eingelesene Serie trägt oft mehr - WKST, BYMONTHDAY, BYSETPOS.
  // Aus den Feldern neu gebaut ginge dieser Rest beim Speichern verloren, obwohl
  // der Nutzer nur die Zuweisung geändert hat: aus „jeder dritte Donnerstag"
  // würde stillschweigend „jeden Monat" (#756). Deshalb der Vergleich gegen die
  // Ausgangsregel durch dieselbe Übersetzung: Stimmt der Formularstand mit dem
  // überein, was das Original in diese Oberfläche übersetzt, hat niemand an der
  // Wiederholung gedreht - dann geht die Regel im Wortlaut zurück.
  // Eine bewusst geleerte Wiederholung (built === null) fällt nicht darunter.
  const shownUntil = root.querySelector<HTMLInputElement>(`#${prefix}-rrule-source-until`)?.value;
  if (shownUntil) sourceParsed.until = shownUntil;
  const rule = (built && source && buildRRule(sourceParsed) === built) ? source : built;

  // Ohne Regel ist der Anker bedeutungslos: sonst bliebe der Schalter an einer
  // Aufgabe hängen, die gar nicht mehr wiederkehrt, und käme beim nächsten
  // Einschalten der Wiederholung ungefragt zurück.
  const fromCompletion = !!rule
    && !!root.querySelector<HTMLInputElement>(`#${prefix}-rrule-from-completion`)?.checked;
  return {
    is_recurring:    !!rule,
    recurrence_rule: rule,
    recurrence_from_completion: fromCompletion,
    // UNTIL nur validieren, wenn "Am Datum" gewählt ist (sonst irrelevant).
    valid_until:     endMode !== 'until' || isDateInputValid(untilRaw),
  };
}
