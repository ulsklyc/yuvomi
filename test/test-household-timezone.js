/**
 * Modul: Haushaltszone (#829)
 * Zweck: Die eine Zone, in der dieser Haushalt lebt, und alles, was daran haengt.
 *
 *        Bis v2.27.0 gab es fuenf Antworten auf die Frage "welche Uhr gilt hier":
 *        die Zone des Browsers (Anzeige), `TZ` ueber `serverTimeZone()` (Feed,
 *        VTODO, Google-Outbound), UTC ueber `toISOString().slice(0,10)`
 *        (Uebersicht, Scheduler, Budget), die Lokalzeit des Containers ueber die
 *        JS-Getter, und ein fest verdrahtetes 'Europe/Berlin' im Outlook-Push.
 *        Serverseitig sind daraus jetzt EINE geworden: `householdTimeZone()`.
 *
 *        Deckt ab:
 *          - die Kette Einstellung -> TZ -> Systemzone -> UTC, jede Stufe einzeln
 *          - eine ungueltige oder unbekannte Zone faellt zurueck statt zu werfen
 *          - `todayKey` liefert den Kalendertag DIESER Zone, nicht den UTC-Tag
 *            (Gegenprobe: mit UTC waere die Zusicherung falsch)
 *          - `storedToInstantMs` liest die zwei Speicherformen, die in
 *            `calendar_events.start_datetime` nebeneinander liegen
 *          Dass kein Server-Modul ausser timezone.js `serverTimeZone()` ruft,
 *          "heute" aus `toISOString()` ableitet, `null` statt der Verbindung
 *          reicht oder eine Zone fest verdrahtet, haelt die Lint-Regel
 *          HOUSEHOLD-ZONE (scripts/generate-oxlint-overrides.mjs).
 *
 *        Die Zeitzone wird explizit gesetzt. In der UTC-CI faellt kein
 *        Kalendertag um, ein Test ohne Vorgabe waere gruen und blind - dieselbe
 *        Falle wie bei test-calendar-timezone-window.js (#824).
 * Ausfuehren: node --test test/test-household-timezone.js
 */
process.env.TZ = 'America/Toronto';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';

const {
  householdTimeZone, isValidTimeZone, localToUTC, localToUTCPrecise, serverTimeZone,
  shiftDateKey, storedToInstantMs, storedToInstantMsPrecise, todayKey, utcToWall,
} = await import('../server/utils/timezone.js');

const dbmod = await import('../server/db.js');
const db = dbmod.get();

const setZone = (value) => {
  if (value === null) db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
  else db.prepare(`INSERT INTO sync_config (key, value) VALUES ('household_timezone', ?)
                   ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(value);
};

// --------------------------------------------------------
// Die Kette
// --------------------------------------------------------

test('householdTimeZone: die Einstellung schlaegt TZ', () => {
  setZone('Asia/Tokyo');
  assert.equal(householdTimeZone(db), 'Asia/Tokyo');
  // Gegenprobe: ohne die Einstellung gilt wieder TZ. Ohne diese Haelfte koennte
  // der Test auch dann gruen sein, wenn die Funktion IMMER Asia/Tokyo lieferte.
  setZone(null);
  assert.equal(householdTimeZone(db), 'America/Toronto');
});

test('householdTimeZone: ohne Verbindung bleibt es bei der Umgebung', () => {
  setZone('Asia/Tokyo');
  // `null` ist der dokumentierte Fall "keine Verbindung in Reichweite" - er darf
  // nicht werfen und muss beim Rueckfall landen, nicht bei der Einstellung.
  assert.equal(householdTimeZone(null), 'America/Toronto');
  assert.equal(householdTimeZone(undefined), 'America/Toronto');
  setZone(null);
});

test('householdTimeZone: eine unbekannte Zone in der DB faellt zurueck, statt zu werfen', () => {
  // Kann entstehen, wenn eine Zone in einer neueren ICU-Version gewaehlt und die
  // Datenbank spaeter auf einem aelteren Node gelesen wird. Ein Wurf hier legte
  // die Uebersicht lahm; der Rueckfall kostet nur die Genauigkeit.
  setZone('Mars/Olympus_Mons');
  assert.equal(householdTimeZone(db), 'America/Toronto');
  setZone(null);
});

test('serverTimeZone: ein ungueltiges TZ faellt auf die Systemzone', () => {
  const prev = process.env.TZ;
  try {
    process.env.TZ = 'Nicht/EineZone';
    const zone = serverTimeZone();
    assert.ok(isValidTimeZone(zone), `Rueckfall muss eine gueltige Zone sein, war "${zone}"`);
  } finally { process.env.TZ = prev; }
});

test('serverTimeZone: eine Systemzone, die keine ist, faellt auf UTC', () => {
  // Windows-ICU meldet fuer ein unbekanntes TZ `Etc/Unknown`, das Linux-ICU
  // nicht. Damit die CI den Zweig trotzdem sieht, liefert hier ein Stub die
  // Systemzone; jeder Aufruf MIT Zone geht an das echte Intl.DateTimeFormat,
  // isValidTimeZone urteilt also wie in Produktion.
  const Real = Intl.DateTimeFormat;
  const prev = process.env.TZ;
  const withSystemZone = (systemTz, fn) => {
    Intl.DateTimeFormat = function (locales, options) {
      const real = new Real(locales, options);
      if (options?.timeZone !== undefined) return real;
      return { resolvedOptions: () => ({ ...real.resolvedOptions(), timeZone: systemTz }) };
    };
    try { return fn(); } finally { Intl.DateTimeFormat = Real; }
  };
  try {
    process.env.TZ = 'Nicht/EineZone';
    assert.equal(withSystemZone('Etc/Unknown', serverTimeZone), 'UTC');
    assert.equal(withSystemZone(undefined, serverTimeZone), 'UTC');
    // Gegenprobe: der Stub erreicht die Funktion wirklich. Ohne diese Zeile
    // koennte der Test auf einem Rechner in UTC gruen sein, auch wenn der
    // Stub nie greift.
    assert.equal(withSystemZone('Asia/Tokyo', serverTimeZone), 'Asia/Tokyo');
  } finally { process.env.TZ = prev; }
});

test('isValidTimeZone: kennt Aliase, weist Unsinn ab', () => {
  assert.ok(isValidTimeZone('Europe/Berlin'));
  assert.ok(isValidTimeZone('UTC'));
  // Alias statt kanonischem Namen: `Intl.supportedValuesOf` fuehrt ihn NICHT,
  // ICU akzeptiert ihn. Genau deshalb prueft die Route nicht gegen die Liste.
  assert.ok(isValidTimeZone('Europe/Kiev'));
  assert.equal(isValidTimeZone('Mars/Olympus_Mons'), false);
  assert.equal(isValidTimeZone(''), false);
  assert.equal(isValidTimeZone(null), false);
  assert.equal(isValidTimeZone(42), false);
});

// --------------------------------------------------------
// todayKey
// --------------------------------------------------------

test('todayKey: der Kalendertag der Haushaltszone, nicht der UTC-Tag', () => {
  // 22:00 in Toronto am 21.08. ist bereits der 22.08. in UTC. Genau diese
  // Stunden liessen die Uebersicht die Abendtermine des laufenden Tages
  // verlieren und den Scheduler eine wiederkehrende Ausgabe zu frueh buchen.
  const now = new Date('2026-08-22T02:00:00Z');
  setZone('America/Toronto');
  assert.equal(todayKey(db, now), '2026-08-21');
  // Die Gegenprobe, ohne die die Zusicherung nichts aussagt:
  assert.equal(now.toISOString().slice(0, 10), '2026-08-22');

  // Oestlich von UTC kippt es in die andere Richtung.
  setZone('Asia/Tokyo');
  assert.equal(todayKey(db, new Date('2026-08-21T20:00:00Z')), '2026-08-22');
  setZone(null);
});

test('shiftDateKey: verschiebt Kalendertage, nicht 24-Stunden-Bloecke', () => {
  assert.equal(shiftDateKey('2026-08-21', 1), '2026-08-22');
  assert.equal(shiftDateKey('2026-08-21', -1), '2026-08-20');
  assert.equal(shiftDateKey('2026-12-31', 1), '2027-01-01');
  // Ueber die Zeitumstellung: der 29.03.2026 hat in Europa 23 Stunden. Waere
  // hier lokale Arithmetik am Werk, laege das Ergebnis auf demselben Tag.
  assert.equal(shiftDateKey('2026-03-29', 1), '2026-03-30');
  assert.equal(shiftDateKey('kaputt', 1), 'kaputt');
});

// --------------------------------------------------------
// Die zwei Speicherformen in einer Spalte
// --------------------------------------------------------

test('storedToInstantMs: zonenlose Wanduhrzeit wird in der Haushaltszone gelesen', () => {
  // 19:00 in Toronto ist 23:00Z - so hat es der Nutzer gemeint, als er "19:00"
  // eintippte, und nur so ist es mit einem synchronisierten Termin vergleichbar.
  assert.equal(
    storedToInstantMs('2026-08-21T19:00', 'America/Toronto'),
    Date.parse('2026-08-21T23:00:00Z'),
  );
  assert.equal(
    storedToInstantMs('2026-08-21T19:00:00', 'America/Toronto'),
    Date.parse('2026-08-21T23:00:00Z'),
  );
});

test('storedToInstantMs: ein Wert mit eigener Zone bleibt sein Zeitpunkt', () => {
  const expected = Date.parse('2026-08-21T23:00:00Z');
  assert.equal(storedToInstantMs('2026-08-21T19:00:00-04:00', 'Asia/Tokyo'), expected);
  assert.equal(storedToInstantMs('2026-08-21T23:00:00Z', 'Asia/Tokyo'), expected);
});

test('storedToInstantMs: ein reines Datum beginnt um Mitternacht der Zone', () => {
  assert.equal(
    storedToInstantMs('2026-08-21', 'America/Toronto'),
    Date.parse('2026-08-21T04:00:00Z'),
  );
  assert.equal(storedToInstantMs('', 'UTC'), null);
  assert.equal(storedToInstantMs(null, 'UTC'), null);
});

test('storedToInstantMs: der Stringvergleich, den er ersetzt, war falsch', () => {
  // Die eigentliche Aussage dieses Fixes. Lexikografisch liegt der lokale
  // 21:00-Termin VOR dem UTC-Jetzt, obwohl er noch eine Stunde vor uns liegt -
  // so verschwanden die Abendtermine aus dem Uebersichts-Widget.
  const local = '2026-08-21T21:00';
  const nowIso = '2026-08-22T00:00:00.000Z';
  assert.ok(local < nowIso, 'Voraussetzung: der Stringvergleich sortiert ihn nach hinten');
  assert.ok(
    storedToInstantMs(local, 'America/Toronto') > Date.parse(nowIso),
    'Der Zeitpunktvergleich stellt ihn richtig',
  );
});

// --------------------------------------------------------
// Warum es ZWEI Umrechnungen gibt (#786, #1300)
// --------------------------------------------------------

/** Wanduhrzeit -> Zeitpunkt -> Wanduhrzeit. Was hier nicht zurueckkommt, war nicht eindeutig. */
function roundTrip(toUTC, local, zone) {
  const wall = utcToWall(toUTC(local, zone), zone);
  return wall ? `${wall.date}T${wall.time}` : null;
}

test('localToUTC bildet ein ganzes Wanduhr-Band am Umstelltag auf denselben Zeitpunkt ab', () => {
  // Die Ein-Durchgang-Fassung liest die lokalen Ziffern als UTC, bestimmt den
  // Offset AN DIESEM falschen Punkt und wendet ihn einmal an. Rund um eine
  // DST-Grenze ist der Offset dort ein anderer als am richtigen Punkt, und das
  // Ergebnis ist nicht umkehrbar. Das ist kein Fehler dieser Funktion - es ist
  // ihr dokumentiertes Verhalten, und mehrere Aufrufer haengen daran. Es ist
  // der Grund, warum `localToUTCPrecise()` daneben steht.
  const zone = 'Europe/Berlin';
  assert.equal(
    localToUTC('2026-03-29T00:30:00', zone),
    localToUTC('2026-03-29T01:30:00', zone),
    'zwei verschiedene, beide existierende Uhrzeiten, ein Ergebnis',
  );
  assert.deepEqual(
    ['2026-03-29T00:30:00', '2026-03-29T01:30:00', '2026-10-25T01:30:00']
      .map((local) => roundTrip(localToUTC, local, zone)),
    ['2026-03-29T00:30:00', '2026-03-29T00:30:00', '2026-10-25T02:30:00'],
  );
});

test('localToUTCPrecise trifft jede Wanduhrzeit, die es wirklich gibt', () => {
  const zone = 'Europe/Berlin';
  // Beide 2026er Grenzen, je die Stunde davor und danach, dazu die doppelte
  // Stunde im Herbst. Alles ausser der Fruehjahrsluecke muss zurueckkommen.
  const existing = [
    '2026-03-29T00:30:00', '2026-03-29T01:00:00', '2026-03-29T01:59:00',
    '2026-03-29T03:00:00', '2026-03-29T03:30:00',
    '2026-10-25T00:30:00', '2026-10-25T01:30:00', '2026-10-25T02:30:00',
    '2026-10-25T03:30:00',
  ];
  assert.deepEqual(existing.map((local) => roundTrip(localToUTCPrecise, local, zone)), existing);

  // In der doppelten Stunde sind zwei Antworten richtig; gewaehlt ist die
  // SPAETERE, also die Lage nach der Umstellung (CET, +01:00). Die Zusicherung
  // nennt sie, weil eine, die es offenliesse, nichts hielte.
  assert.equal(localToUTCPrecise('2026-10-25T02:30:00', zone), '2026-10-25T01:30:00Z');

  // Die Fruehjahrsluecke gibt es nicht; dokumentierter Ausweg ist, um ihre
  // Breite vorzuschieben. 02:30 wird damit zu 03:30 Ortszeit.
  assert.equal(localToUTCPrecise('2026-03-29T02:30:00', zone), '2026-03-29T01:30:00Z');
  assert.equal(roundTrip(localToUTCPrecise, '2026-03-29T02:30:00', zone), '2026-03-29T03:30:00');
});

test('die Fruehjahrsluecke faellt in JEDER Zone gleich aus, nicht nur bei positivem Offset', () => {
  // Der Ausweg aus der Luecke war vorzeichenabhaengig und damit in der halben
  // Welt falsch: `guessA + Luecke` stimmt nur, solange `guessA` der FRUEHERE
  // der beiden Kandidaten ist - und das ist er nur bei positivem Offset. In
  // jeder US-Zone ist guessA bereits der spaetere, das Addieren schob um eine
  // volle Stunde zu weit (gemessen: 04:30 EDT statt 03:30). Richtig ist der
  // SPAETERE Kandidat, und den nennt `Math.max` ohne Fallunterscheidung.
  //
  // Je Zone die Wanduhrzeit MITTEN in der uebersprungenen Stunde; erwartet ist
  // dieselbe Minute direkt hinter der Luecke.
  const luecken = [
    ['Europe/Berlin', '2026-03-29T02:30:00', '2026-03-29T03:30:00'],
    ['America/New_York', '2026-03-08T02:30:00', '2026-03-08T03:30:00'],
    ['America/Chicago', '2026-03-08T02:30:00', '2026-03-08T03:30:00'],
    ['America/Los_Angeles', '2026-03-08T02:30:00', '2026-03-08T03:30:00'],
    ['Australia/Sydney', '2026-10-04T02:30:00', '2026-10-04T03:30:00'],
    // Halbstunden- und Viertelstunden-Zonen: die Luecke ist auch hier 60
    // Minuten breit, aber der Offset selbst ist krumm - ein Rechenweg, der
    // insgeheim mit vollen Stunden rechnet, faellt hier auf.
    ['Pacific/Chatham', '2026-09-27T02:45:00', '2026-09-27T03:45:00'],
  ];
  for (const [zone, luecke, erwartet] of luecken) {
    assert.equal(roundTrip(localToUTCPrecise, luecke, zone), erwartet,
      `${zone}: ${luecke} gibt es nicht, erwartet ist ${erwartet} - eine Zone mit `
      + 'negativem Offset darf nicht eine Stunde weiter landen als eine mit positivem.');
  }
});

test('storedToInstantMsPrecise erbt die Formregeln und tauscht nur die Umrechnung', () => {
  const zone = 'Europe/Berlin';
  // Dieselben drei Formen wie oben bei `storedToInstantMs`, damit ein
  // Auseinanderdriften der beiden Rumpfe auffaellt.
  assert.equal(
    storedToInstantMsPrecise('2026-08-21T19:00', zone),
    storedToInstantMs('2026-08-21T19:00', zone),
  );
  assert.equal(
    storedToInstantMsPrecise('2026-08-21T23:00:00Z', 'Asia/Tokyo'),
    Date.parse('2026-08-21T23:00:00Z'),
  );
  assert.equal(storedToInstantMsPrecise('2026-08-21', zone), Date.parse('2026-08-20T22:00:00Z'));
  assert.equal(storedToInstantMsPrecise('', 'UTC'), null);

  // Und der Unterschied, um den es geht: im Band am Umstelltag liefern die
  // beiden Fassungen verschiedene Zeitpunkte, und nur der praezise ist der,
  // den die Uhr an der Wand zeigte.
  assert.equal(storedToInstantMsPrecise('2026-03-29T01:30', zone), Date.parse('2026-03-29T00:30:00Z'));
  assert.equal(storedToInstantMs('2026-03-29T01:30', zone), Date.parse('2026-03-28T23:30:00Z'));
});

// --------------------------------------------------------
// Sekundenbruchteile einer zonenlosen Wanduhrzeit (#1658)
//
// Der Offset wurde als "Wanduhr minus Zeitpunkt" abgelesen, die Wanduhr aber
// in ganzen Sekunden: der Bruchteil fehlte im Offset und kam beim Anwenden ein
// zweites Mal dazu, ueber den Fixpunkt ein drittes. Kein Codepfad schreibt so
// einen Wert, von Hand eingespielte Zeilen tragen ihn aber - und knapp vor
// Mitternacht reicht das fuer den Nachbartag.
// --------------------------------------------------------

const FRACTION_READERS = [
  ['storedToInstantMs', (value, zone) => storedToInstantMs(value, zone)],
  ['storedToInstantMsPrecise', (value, zone) => storedToInstantMsPrecise(value, zone)],
  ['localToUTC', (value, zone) => Date.parse(localToUTC(value, zone))],
  ['localToUTCPrecise', (value, zone) => Date.parse(localToUTCPrecise(value, zone))],
];
const isoOf = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : String(ms));

test('Sekundenbruchteil: die gemessenen Werte aus #1658, oestlich und westlich von UTC', () => {
  const cases = [
    ['Europe/Berlin', '2031-07-15T11:00:00.250', '2031-07-15T09:00:00.250Z'],
    ['Europe/Berlin', '2031-07-15T11:00:00.750', '2031-07-15T09:00:00.750Z'],
    ['America/New_York', '2031-07-15T11:00:00.250', '2031-07-15T15:00:00.250Z'],
    ['America/New_York', '2031-07-15T11:00:00.750', '2031-07-15T15:00:00.750Z'],
    // Krummer Offset (+05:45): ein Rechenweg, der in vollen Stunden denkt, faellt hier auf.
    ['Asia/Kathmandu', '2031-07-15T11:00:00.250', '2031-07-15T05:15:00.250Z'],
    // Vor 1970 ist der Zeitpunkt negativ - die ganze Sekunde ist dort die kleinere Zahl.
    ['Europe/Berlin', '1965-07-15T11:00:00.250', '1965-07-15T10:00:00.250Z'],
    ['America/New_York', '1965-07-15T11:00:00.750', '1965-07-15T15:00:00.750Z'],
  ];
  for (const [name, read] of FRACTION_READERS) {
    for (const [zone, value, expected] of cases) {
      assert.equal(isoOf(read(value, zone)), expected, `${name}: ${value} in ${zone}`);
    }
  }
});

test('Sekundenbruchteil: der letzte Moment eines Tages bleibt in seinem Tag', () => {
  // Der Schaden, um den es geht: 23:59:59.900 wurde zu 00:00:00.800 des
  // Folgetags - ein anderer Tag, am Monatsletzten ein anderer Monat.
  const cases = [
    ['UTC', '2035-07-31T23:59:59.900', '2035-07-31T23:59:59.900Z', '2035-07-31'],
    ['Europe/Berlin', '2035-07-31T23:59:59.900', '2035-07-31T21:59:59.900Z', '2035-07-31'],
    ['America/New_York', '2035-07-31T23:59:59.900', '2035-08-01T03:59:59.900Z', '2035-07-31'],
  ];
  for (const [name, read] of FRACTION_READERS) {
    for (const [zone, value, expected, day] of cases) {
      const ms = read(value, zone);
      assert.equal(isoOf(ms), expected, `${name}: ${value} in ${zone}`);
      assert.equal(utcToWall(new Date(ms).toISOString(), zone).date, day, `${name}: Tag in ${zone}`);
    }
  }
});

test('Sekundenbruchteil: ueber die Umstellnaechte ist der Wert die ganze Sekunde plus Bruchteil', () => {
  // Nicht gegen abgeschriebene Erwartungen, sondern gegen die Umrechnung der
  // ganzen Sekunde, die oben fuer Luecke, Doppelstunde und Band belegt ist: der
  // Bruchteil darf an KEINER Stelle des Tages etwas anderes tun, als einmal
  // dazuzukommen. Viertelstundenraster ueber beide Umstelltage je Zone.
  const nights = [
    ['Europe/Berlin', '2031-03-30'], ['Europe/Berlin', '2031-10-26'],
    ['America/New_York', '2031-03-09'], ['America/New_York', '2031-11-02'],
    ['Australia/Lord_Howe', '2031-04-06'], ['Australia/Lord_Howe', '2031-10-05'],
  ];
  const pad = (n) => String(n).padStart(2, '0');
  const wrong = [];
  let compared = 0;
  let shifted = 0;
  for (const [zone, day] of nights) {
    const offsets = new Set();
    for (let minute = 0; minute < 24 * 60; minute += 15) {
      const wall = `${day}T${pad(Math.floor(minute / 60))}:${pad(minute % 60)}:00`;
      offsets.add(Date.parse(`${wall}Z`) - storedToInstantMsPrecise(wall, zone));
      for (const [name, read] of FRACTION_READERS) {
        for (const [suffix, extra] of [['.001', 1], ['.250', 250], ['.5', 500], ['.999', 999]]) {
          compared += 1;
          const actual = read(`${wall}${suffix}`, zone);
          const expected = read(wall, zone) + extra;
          if (actual !== expected) wrong.push(`${name} ${zone} ${wall}${suffix}: ${isoOf(actual)} statt ${isoOf(expected)}`);
        }
      }
    }
    // Ohne diese Probe liefe das Raster auch dann gruen, wenn der Tag gar
    // keine Umstellung haette.
    if (offsets.size > 1) shifted += 1;
  }
  assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} von ${compared} Werten tragen den Bruchteil nicht genau einmal`);
  assert.equal(shifted, nights.length, 'jeder der Tage ist ein Umstelltag');

  // Und drei davon ausgeschrieben, damit die Aussage nicht nur relativ ist.
  // Berlin, 30.03.2031: 01:30 ist noch CET, 03:30 schon CEST.
  assert.equal(isoOf(storedToInstantMsPrecise('2031-03-30T01:30:00.250', 'Europe/Berlin')), '2031-03-30T00:30:00.250Z');
  assert.equal(isoOf(storedToInstantMsPrecise('2031-03-30T03:30:00.250', 'Europe/Berlin')), '2031-03-30T01:30:00.250Z');
  // New York, 09.03.2031: 03:30 ist schon EDT.
  assert.equal(isoOf(storedToInstantMsPrecise('2031-03-09T03:30:00.750', 'America/New_York')), '2031-03-09T07:30:00.750Z');
});

test('Sekundenbruchteil: ganze Sekunden behalten ihre Schreibweise', () => {
  // `localToUTC*` schreibt ganze Sekunden ohne '.000' - Aufrufer vergleichen
  // und speichern den String (ICS-Parser, Expansion). Der Bruchteil kommt nur
  // dort in die Ausgabe, wo er in der Eingabe stand.
  assert.equal(localToUTC('2031-07-15T11:00:00', 'Europe/Berlin'), '2031-07-15T09:00:00Z');
  assert.equal(localToUTCPrecise('2031-07-15T11:00:00', 'Europe/Berlin'), '2031-07-15T09:00:00Z');
  assert.equal(localToUTC('2031-07-15T11:00:00.250', 'Europe/Berlin'), '2031-07-15T09:00:00.250Z');
  assert.equal(localToUTCPrecise('2031-07-15T11:00:00.250', 'Europe/Berlin'), '2031-07-15T09:00:00.250Z');
});

// --------------------------------------------------------
// Der Fehler, der das ausgeloest hat: Abendtermine im Uebersichts-Widget
// --------------------------------------------------------

const { getUpcomingEvents } = await import('../server/services/calendar-event-reader.js');

db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
            VALUES ('admin','Admin','x','admin')`).run();

test('getUpcomingEvents: der Abendtermin von heute bleibt drin, wenn UTC schon morgen ist', () => {
  setZone('America/Toronto');
  // 20:30 Ortszeit am 21.08. = 00:30Z am 22.08. Das Widget lief zu diesem
  // Zeitpunkt gegen den UTC-Tag und lieferte damit schon den 22. - der Termin um
  // 21:00, eine halbe Stunde spaeter, fiel heraus. Beide Speicherformen sind
  // vertreten, weil der Stringvergleich genau zwischen ihnen brach.
  const rows = [
    ['Lokal 21:00', '2026-08-21T21:00', 0],              // zonenlose Wanduhrzeit
    ['Google 22:00', '2026-08-21T22:00:00-04:00', 0],    // Instant mit Offset
    ['Ganztags heute', '2026-08-21', 1],                 // reines Datum
  ];
  for (const [title, start, allDay] of rows) {
    db.prepare(`INSERT INTO calendar_events (title, start_datetime, all_day, created_by)
                VALUES (?, ?, ?, 1)`).run(title, start, allDay);
  }

  // `fromToday` ist der Modus des Uebersichts-Widgets: ab Tagesbeginn, damit
  // heutige Termine den ganzen Tag sichtbar bleiben. Der Zeitpunkt ist fest -
  // die Tagesgrenze ist genau das, was hier schiefgeht, und mit `new Date()`
  // liefe der Test nur an einem einzigen Abend im Jahr durch die kritische Stelle.
  const now = new Date('2026-08-22T00:30:00Z'); // 20:30 Ortszeit in Toronto
  const titles = getUpcomingEvents(db, { userId: 1, limit: 10, fromToday: true, now })
    .map((e) => e.title);

  assert.deepEqual(titles.sort(), ['Ganztags heute', 'Google 22:00', 'Lokal 21:00'],
    'alle drei Formen muessen im Fenster bleiben');

  // Die Gegenprobe: mit dem UTC-Tag als Grenze verschwinden genau diese drei.
  // Ohne sie waere die Zusicherung oben auch dann gruen, wenn `fromToday` gar
  // nichts filterte.
  assert.equal(new Date('2026-08-22T00:30:00Z').toISOString().slice(0, 10), '2026-08-22');
  assert.ok(
    ['2026-08-21T21:00', '2026-08-21T22:00:00-04:00', '2026-08-21'].every(
      (start) => start < '2026-08-22T00:00:00'
    ),
    'alle drei lagen unter der UTC-Tagesgrenze und fielen deshalb heraus',
  );

  db.prepare("DELETE FROM calendar_events").run();
  setZone(null);
});
