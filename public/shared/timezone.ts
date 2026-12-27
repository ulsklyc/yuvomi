/**
 * Modul: Anzeigezone (Frontend) - #829 Teil 3
 * Zweck: Die eine Antwort auf „auf welcher Uhr liest dieser Haushalt seine
 *        Zeiten ab". Gegenstück zu server/utils/timezone.js: dort wurden fünf
 *        serverseitige Uhren auf `householdTimeZone(database)` zusammengeführt,
 *        hier folgt die Anzeige derselben Zone statt der des Browsers.
 * Abhängigkeiten: keine (Intl.DateTimeFormat, localStorage defensiv)
 *
 * WARUM ES DIESE DATEI BRAUCHT. In `calendar_events.start_datetime` liegen zwei
 * Speicherformen in EINER Spalte (siehe `hasExplicitZone` in
 * server/utils/timezone.js): lokal angelegte Termine sind zonenlose Wanduhrzeit
 * (`2026-08-21T19:00`), extern synchronisierte sind Instants (`…Z` oder mit
 * Offset). Der Browser liest die erste Form in SEINER Zone - also unverändert,
 * 19:00 bleibt 19:00 - und rechnet die zweite in SEINE Zone um. Solange Browser
 * und Haushalt dieselbe Zone haben, fällt das nie auf. Auf Reisen, im Ausland
 * oder mit einem falsch gestellten Gerät zeigt derselbe Termin zwei Uhrzeiten,
 * je nachdem, woher er kam. Das ist die letzte der fünf Uhren.
 *
 * DIE REGEL, DIE DIE UMRECHNUNG STEUERT: umgerechnet wird nur, was seine Zone
 * SELBST TRÄGT. Eine zonenlose Wanduhrzeit ist bereits die Antwort - wer
 * „19:00" eingetippt hat, meinte 19:00, und eine Umrechnung würde daraus eine
 * andere Zahl machen. Ein reines Datum hat gar keine Uhrzeit. Beide werden
 * deshalb gelesen, nicht gerechnet.
 *
 * OHNE EINSTELLUNG ÄNDERT SICH NICHTS. `displayTimeZone()` liefert `null`,
 * solange niemand `household_timezone` gesetzt hat, und jeder Helfer hier fällt
 * dann auf exakt das bisherige Browser-Verhalten zurück. Gespiegelt wird
 * bewusst `timezone` (die getroffene Wahl), nicht `timezone_effective` (die
 * Rückfallkette, die nie leer ist): `TZ` ist ein Compose-Schalter des Servers
 * und sagt nichts darüber aus, wo dieser Haushalt lebt. Erst wer die Zone
 * bewusst setzt, sagt „so tickt es hier" - und nur dann darf sich die Anzeige
 * eines Bestandshaushalts ändern.
 */

/** Wall-clock fields of a value in one zone. */
export interface ZonedFields {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** One possible instant for a wall time, with its offset from UTC. */
export interface WallTimeCandidate {
  instant: string;
  offsetMinutes: number;
}

const STORAGE_KEY = 'yuvomi-timezone';

/** Gecachte Formatter je Zone - `new Intl.DateTimeFormat` pro Wert wäre teuer. */
const _formatterCache = new Map<string, Intl.DateTimeFormat>();

let _cachedZone: string | null | undefined;   // undefined = noch nicht gelesen, null = keine Einstellung

/**
 * Ist `zone` eine von dieser Browser-/ICU-Version gekannte IANA-Zone?
 * Spiegel von `isValidTimeZone` in server/utils/timezone.js.
 * @param zone
 */
export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch { return false; }
}

// Ein Browser, der seine Zone verschweigt (Firefox mit resistFingerprinting,
// Headless), meldet UTC. Das ist keine Auskunft über den Haushalt: als
// Haushaltszone gespeichert wäre es eine ausdrückliche Wahl und überstimmte ein
// gesetztes `TZ` des Containers.
const UNTELLING_ZONES = new Set(['UTC', 'Etc/UTC', 'Etc/GMT', 'GMT', 'Etc/Unknown']);

/**
 * Die Zone, in der dieser Browser steht - oder `null`, wenn er keine brauchbare
 * nennt. Die eine Stelle für diese Frage: die Ersteinrichtung schickt die Zone
 * mit (pages/setup/index.ts), der Zonen-Hinweis vergleicht sie mit der des Haushalts
 * (household-zone-hint.js).
 * @returns IANA-Zone
 */
export function browserTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(zone) && !UNTELLING_ZONES.has(zone) ? zone : null;
  } catch {
    return null;
  }
}

/**
 * Die Zone, in der diese Oberfläche Zeiten anzeigt - oder `null` für „die des
 * Browsers", was dem Verhalten vor #829 entspricht.
 * @returns IANA-Zone oder null
 */
export function displayTimeZone(): string | null {
  if (_cachedZone !== undefined) return _cachedZone;
  let stored: string | null = null;
  try { stored = localStorage.getItem(STORAGE_KEY); } catch { stored = null; }
  _cachedZone = isValidTimeZone(stored) ? stored : null;
  return _cachedZone;
}

/**
 * Übernimmt die Haushaltszone aus einer Preferences-Antwort.
 *
 * `null`/leer entfernt sie wieder - das ist die Automatik-Stellung des
 * Auswahlfelds und muss die Anzeige zurück auf den Browser stellen, sonst bliebe
 * eine abgewählte Zone bis zum nächsten Neuladen aktiv.
 * @param zone
 */
export function setDisplayTimeZone(zone: string | null | undefined): void {
  const next = isValidTimeZone(zone) ? zone : null;
  _cachedZone = next;
  try {
    if (next) localStorage.setItem(STORAGE_KEY, next);
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* privater Modus o.ä.: der Prozess-Cache oben trägt die Sitzung */ }
}

/** Nur für Tests: den gelesenen Wert vergessen, damit der nächste Aufruf neu liest. */
export function _resetDisplayTimeZoneCache(): void {
  _cachedZone = undefined;
}

/**
 * Trägt dieser Zeitwert seine Zone selbst?
 * Spiegel von `hasExplicitZone` in server/utils/timezone.js - dieselbe Frage,
 * dieselbe Antwort, damit Server und Anzeige denselben Wert gleich einordnen.
 * @param value
 */
export function hasExplicitZone(value: unknown): boolean {
  return /(?:Z|[+-]\d{2}:?\d{2})$/.test(String(value ?? ''));
}

/** Ein reines Datum ohne Uhrzeit ('YYYY-MM-DD'). */
export function isDateOnly(value: unknown): boolean {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
}

/**
 * Muss dieser Wert in die Anzeigezone umgerechnet werden?
 *
 * Genau dann, wenn er einen ZEITPUNKT bezeichnet: ein `Date`-Objekt oder ein
 * String mit eigener Zone. Zonenlose Strings und reine Daten sind bereits
 * Wanduhrzeit und werden nur gelesen.
 * @param value
 */
export function isInstant(value: unknown): boolean {
  if (value instanceof Date) return true;
  if (typeof value === 'number') return true;
  return typeof value === 'string' && hasExplicitZone(value);
}

function formatterFor(zone: string): Intl.DateTimeFormat {
  let fmt = _formatterCache.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
    _formatterCache.set(zone, fmt);
  }
  return fmt;
}

/**
 * Die Wanduhr-Bestandteile eines Zeitwerts in der Anzeigezone.
 *
 * Das ist die EINE Umrechnung, auf der alles andere hier aufsetzt. Sie liefert
 * Zahlen, keine formatierten Texte - die Schreibweise (Datumsformat,
 * 12h/24h, Locale) gehört nach public/i18n.js und hat mit der Zone nichts zu
 * tun.
 *
 * @param value
 * @returns
 *          `null`, wenn der Wert nicht lesbar ist
 */
export function zonedFields(value: Date, timeZone?: string | null): ZonedFields;
export function zonedFields(value: Date | string | number | null | undefined, timeZone?: string | null): ZonedFields | null;
export function zonedFields(value: Date | string | number | null | undefined, timeZone = displayTimeZone()): ZonedFields | null {
  if (value === null || value === undefined || value === '') return null;

  // Wanduhrzeit: direkt lesen. Ein Umweg über `new Date()` wäre hier nicht nur
  // unnötig, sondern falsch - er würde die Zeichen in einen Zeitpunkt der
  // Browser-Zone verwandeln und ihn anschließend in eine andere umrechnen.
  if (typeof value === 'string' && !hasExplicitZone(value)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(value.trim());
    if (m) {
      return {
        year: Number(m[1]), month: Number(m[2]), day: Number(m[3]),
        hour: Number(m[4] ?? 0), minute: Number(m[5] ?? 0), second: Number(m[6] ?? 0),
      };
    }
    // Kein erkanntes Muster (z. B. 'March 3, 2026'): unten als Instant versuchen.
  }

  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;

  const zone = timeZone;
  if (!zone) {
    return {
      year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(),
      hour: d.getHours(), minute: d.getMinutes(), second: d.getSeconds(),
    };
  }

  const parts = formatterFor(zone).formatToParts(d);
  const g = (type: string): number => {
    const p = parts.find((x) => x.type === type);
    return p ? Number(p.value) : 0;
  };
  // Mitternacht kommt in manchen ICU-Locales als '24' statt '00'. Die Korrektur
  // gilt NUR für die Stunde - auf den Tag angewandt würde sie den 24. eines
  // Monats auf 0 setzen (dieselbe Falle wie in server/utils/timezone.js).
  const hour = g('hour');
  return {
    year: g('year'), month: g('month'), day: g('day'),
    hour: hour === 24 ? 0 : hour, minute: g('minute'), second: g('second'),
  };
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Editable wall time in an explicit recorded zone, never the browser zone. */
export function wallTimeValue(value: Date | string | number | null | undefined, zone: string): string {
  const f = zonedFields(value, zone);
  return f ? `${String(f.year).padStart(4, '0')}-${pad2(f.month)}-${pad2(f.day)}T${pad2(f.hour)}:${pad2(f.minute)}:${pad2(f.second)}` : '';
}

/** The instant of a wall time (`YYYY-MM-DDTHH:MM`); `null` is the browser's zone. A time a clock change skips moves on by an hour. */
function instantOfWall(wall: string, zone: string | null): Date {
  if (!zone) return new Date(wall);
  const later = new Date(wallEpoch(`${wall}:00`) + 3600000).toISOString().slice(0, 16);
  const candidate = wallTimeCandidates(wall, zone)[0] ?? wallTimeCandidates(later, zone)[0];
  return new Date(candidate?.instant ?? wall);
}

/**
 * A stored or typed start on the clock of a series (`tzid`), which can stand on another day than the
 * one on screen. A value without a zone is wall time in the display zone. Without a usable zone the
 * clock is that of the display.
 */
export function wallInZone(value: string, zone: string | null | undefined): string {
  const shown = displayTimeZone();
  const fields = zonedFields(value, shown);
  if (!fields) return '';
  const wall = `${String(fields.year).padStart(4, '0')}-${pad2(fields.month)}-${pad2(fields.day)}T${pad2(fields.hour)}:${pad2(fields.minute)}`;
  if (!isValidTimeZone(zone) || isDateOnly(value)) return wall;
  return wallTimeValue(hasExplicitZone(value) ? value : instantOfWall(wall, shown), zone).slice(0, 16);
}

/** The way back: a wall time of `zone` as the display shows it. */
export function wallFromZone(wall: string, zone: string | null | undefined): string {
  return isValidTimeZone(zone) ? wallInZone(instantOfWall(wall, zone).toISOString(), null) : wall;
}

function wallEpoch(value: string): number {
  const date = new Date(`${value}Z`);
  return date.getTime();
}

/** Enumerate valid offsets; round-trip rejects DST gaps and malformed dates. */
export function wallTimeCandidates(value: string, zone: string): WallTimeCandidate[] {
  if (!isValidTimeZone(zone) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value)) return [];
  const wall = /T\d{2}:\d{2}$/.test(value) ? `${value}:00` : value;
  const epoch = wallEpoch(wall);
  if (!Number.isFinite(epoch)) return [];
  const offsets = new Set<number>();
  for (let hours = -36; hours <= 36; hours += 6) {
    const sample = epoch + hours * 3600000;
    offsets.add(wallEpoch(wallTimeValue(sample, zone)) - sample);
  }
  return [...offsets].map((offset) => ({ instant: new Date(epoch - offset).toISOString(), offsetMinutes: offset / 60000 }))
    .filter((candidate) => wallTimeValue(candidate.instant, zone) === wall)
    .sort((a, b) => a.instant.localeCompare(b.instant));
}

/** Retain an existing fold's offset, including exact unchanged milliseconds. */
export function wallTimeInstant(value: string, zone: string, original: string | null = null, offsetMinutes: number | null = null): string {
  const wall = /T\d{2}:\d{2}$/.test(value) ? `${value}:00` : value;
  if (original && wallTimeValue(original, zone) === wall && offsetMinutes === null) return original;
  const candidates = wallTimeCandidates(wall, zone);
  if (!candidates.length) throw new Error('Invalid wall time');
  const preferred = offsetMinutes ?? (original ? (wallEpoch(wallTimeValue(original, zone)) - Math.floor(Date.parse(original) / 1000) * 1000) / 60000 : null);
  return (candidates.find((candidate) => candidate.offsetMinutes === preferred) || candidates[0]).instant;
}

/**
 * Zonen-Offset (ms, Wanduhr minus UTC) an einem Zeitpunkt.
 *
 * Gelesen an der ganzen Sekunde: `wallTimeValue` liefert keine Millisekunden,
 * und gegen einen Zeitpunkt mit Bruchteil abgezogen laege der Offset um diesen
 * Bruchteil daneben - der Aufrufer rechnete ihn dann ein zweites Mal dazu
 * (#1658, dieselbe Regel wie `wholeSecondMs` in server/utils/timezone.js).
 */
function offsetMsAt(ms: number, zone: string): number {
  const whole = Math.floor(ms / 1000) * 1000;
  return wallEpoch(wallTimeValue(whole, zone)) - whole;
}

/**
 * Eine Wanduhrzeit der Haushaltszone als Zeitpunkt (ms seit Epoch) - #1522.
 *
 * Fuer alles, was von einem gespeicherten Beginn oder einer Faelligkeit auf
 * einen ZEITPUNKT rechnet: der Erinnerungsvorlauf in Kalender und Aufgaben.
 * `new Date('2026-09-18T09:00')` liest die Ziffern in der Zone des GERAETS;
 * gemeint sind sie in der des Haushalts, und `remind_at` ist ein Zeitpunkt.
 * Auf einem Geraet ausserhalb der Haushaltszone lag jede Erinnerung um den
 * Zonenabstand daneben.
 *
 * Spiegel von `storedToInstantMsPrecise` in server/utils/timezone.js, und an
 * den Raendern bewusst mit DERSELBEN Antwort, weil der Server Erinnerungen beim
 * Verschieben eines Termins mit ihr nachfuehrt (#1300): eine Ortszeit, die es
 * wegen der Umstellung nicht gibt, wird um die Luecke vorgeschoben, von einer
 * doppelten gilt die, auf die der Fixpunkt fuehrt (siehe `localToUTCPrecise`
 * dort). `wallTimeInstant` oben ist eine andere Frage: dort waehlt der Mensch
 * die Seite der Doppelstunde, und eine fehlende Stunde ist ein Eingabefehler.
 *
 * Formen wie auf dem Server: ein Wert mit eigener Zone ist schon ein Zeitpunkt,
 * ein reines Datum beginnt um Mitternacht, fehlende Sekunden sind 0.
 * Ohne gesetzte Haushaltszone bleibt es beim Browser - dieselbe Regel wie
 * ueberall in dieser Datei.
 *
 * @param value  'YYYY-MM-DD', 'YYYY-MM-DDTHH:MM[:SS]' oder mit Zone
 * @param [timeZone] IANA-Zone; Vorgabe ist die Anzeigezone
 * @returns ms seit Epoch, oder null bei unlesbarem Wert
 */
export function wallTimeToInstantMs(value: string | null | undefined, timeZone = displayTimeZone()): number | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (hasExplicitZone(raw)) {
    const ms = Date.parse(raw);
    return Number.isNaN(ms) ? null : ms;
  }
  const local = raw.length <= 10 ? `${raw}T00:00:00` : (raw.length === 16 ? `${raw}:00` : raw);
  if (!isValidTimeZone(timeZone)) {
    const ms = new Date(local).getTime();
    return Number.isNaN(ms) ? null : ms;
  }
  const naive = wallEpoch(local);
  if (Number.isNaN(naive)) return null;

  // Zwei-Pass-Fixpunkt wie `localToUTCPrecise`: Offset an der naiven Stelle,
  // damit korrigieren, den Offset an der korrigierten Stelle erneut ablesen.
  const o1 = offsetMsAt(naive, timeZone);
  const guessA = naive - o1;
  const o2 = offsetMsAt(guessA, timeZone);
  if (o2 === o1) return guessA;
  const guessB = naive - o2;
  if (offsetMsAt(guessB, timeZone) === o2) return guessB;
  // Kein Fixpunkt: die Ortszeit liegt in der Luecke der Umstellung. Der
  // spaetere Kandidat ist sie um die Luecke vorgeschoben - unabhaengig vom
  // Vorzeichen des Offsets (Berlin und New York liegen hier verschieden).
  return Math.max(guessA, guessB);
}

/**
 * Der Kalendertag eines Zeitwerts in der Anzeigezone (YYYY-MM-DD).
 * @param value
 * @returns '' bei unlesbarem Wert
 */
export function zonedDateKey(value: Date | string | number | null | undefined): string {
  const f = zonedFields(value);
  return f ? `${f.year}-${pad2(f.month)}-${pad2(f.day)}` : '';
}

/**
 * Die Uhrzeit eines Zeitwerts in der Anzeigezone (HH:MM).
 * @param value
 * @returns '' bei unlesbarem Wert
 */
export function zonedTimeKey(value: Date | string | number | null | undefined): string {
  const f = zonedFields(value);
  return f ? `${pad2(f.hour)}:${pad2(f.minute)}` : '';
}

/**
 * Der Kalendertag, der für diesen Haushalt gerade „heute" ist.
 *
 * Das Gegenstück zu `todayKey(database)` auf dem Server. `toLocalDateKey()` aus
 * public/shared/date.ts bleibt daneben bestehen und ist etwas anderes: ein
 * KONVERTER von einem `Date` der Browser-Wanduhr auf einen Key. Die beiden dürfen
 * nicht verschmelzen - `parseLocalDateKey`/`toLocalDateKey` bilden ein Paar, das
 * seinen Schlüssel unverändert zurückgeben muss, und das tut es nur, wenn beide
 * Seiten dieselbe Zone lesen. Die Zone des Haushalts braucht genau eine Frage:
 * welcher Tag ist jetzt.
 *
 * @param [now] Ersetzbar für Tests
 * @returns YYYY-MM-DD
 */
export function todayKey(now: Date = new Date()): string {
  return zonedDateKey(now);
}

/**
 * Wie spät ist es gerade IM HAUSHALT.
 *
 * Für alles, was die Uhr fragt statt einen gespeicherten Wert zu lesen: die
 * Tageszeit-Begrüßung, das Nachtfenster des Wandmodus, die Position der
 * Jetzt-Linie im Wochenkalender, die vorgeschlagene Uhrzeit für einen neuen
 * Termin. Das ist dieselbe Frage wie `todayKey()`, nur feiner aufgelöst - und
 * sie hat dieselbe Antwort, sonst begrüßt ein Gerät in einer anderen Zone mit
 * „Guten Morgen", während im Haushalt Abend ist.
 *
 * @param [now] Ersetzbar für Tests
 */
export function nowFields(now: Date = new Date()): ZonedFields {
  return zonedFields(now);
}

/**
 * "Jetzt" als Wert eines `datetime-local`-Felds (YYYY-MM-DDTHH:MM) in der
 * Anzeigezone. Für Vorbelegungen, die der Server als Wanduhr des Haushalts
 * liest - aus `toLocalDateKey()` plus `getHours()` gebaut, stünde dort die Uhr
 * des Geräts.
 * @param [now] Ersetzbar für Tests
 */
export function nowDateTimeValue(now: Date = new Date()): string {
  const f = nowFields(now);
  if (!f) return '';
  return `${String(f.year).padStart(4, '0')}-${pad2(f.month)}-${pad2(f.day)}T${pad2(f.hour)}:${pad2(f.minute)}`;
}

/**
 * Ein `Date`, dessen UTC-Felder die Wanduhr-Felder der Anzeigezone sind.
 *
 * Für den einen Fall, in dem die Zahlen nicht reichen: eine locale-abhängige
 * Schreibweise, die nur `Intl.DateTimeFormat` kennt (ein Wochentagsname etwa).
 * Der Formatter bekommt dieses Date zusammen mit `timeZone: 'UTC'` - dann
 * rechnet er nicht ein zweites Mal um und ist nicht die nächste eigene Uhr,
 * liefert aber weiter Namen und Ziffernsystem der Locale.
 *
 * NUR ZUM FORMATIEREN. Als Zeitpunkt gelesen ist dieses Date um den Offset der
 * Zone falsch - das ist der Preis dafür, dass Intl keine Felder entgegennimmt.
 * @param value
 */
export function zonedUTCProxy(value: Date | string | number | null | undefined): Date | null {
  const f = zonedFields(value);
  if (!f) return null;
  return new Date(Date.UTC(f.year, f.month - 1, f.day, f.hour, f.minute, f.second));
}

/**
 * Der Wochentag eines Zeitwerts in der Anzeigezone als getDay()-Index (0=So).
 *
 * Bewusst aus den Kalenderfeldern gerechnet statt über `Intl`-Wochentagsnamen:
 * `Date.UTC` auf Jahr/Monat/Tag ist zonenfrei, ein Name müsste erst wieder
 * zurückübersetzt werden.
 * @param value
 * @returns 0-6, oder null bei unlesbarem Wert
 */
export function zonedWeekday(value: Date | string | number | null | undefined): number | null {
  const f = zonedFields(value);
  if (!f) return null;
  return new Date(Date.UTC(f.year, f.month - 1, f.day)).getUTCDay();
}
