/**
 * Test: Wiederholungsfelder der Oberfläche (public/rrule-ui.ts, #756)
 *
 * Der Anlassfall: Ein per CalDAV eingelesener Serientermin verlor seine
 * Wiederholung, sobald man in Yuvomi irgendein anderes Feld änderte - und der
 * Verlust wanderte über den Sync zurück in den Fremdkalender. Zwei Ursachen,
 * beide hier abgedeckt:
 *
 *  1. Eingelesene Regeln stehen mit „RRULE:"-Präfix in der Datenbank
 *     (ics-parser.js). parseRRule kannte das Präfix nicht, las FREQ nicht und
 *     lieferte „keine Wiederholung" - das Formular zeigte ein leeres Feld und
 *     schrieb diese Leere beim Speichern fest.
 *  2. Dieses Formular kennt nur einen Ausschnitt von RFC 5545. Alles darüber
 *     hinaus (WKST, BYMONTHDAY, BYSETPOS) ginge beim Neubau aus den Feldern
 *     verloren, obwohl der Nutzer die Wiederholung gar nicht angefasst hat.
 *
 * Die Prüfungen laufen gegen den echten Regelaufbau, nicht gegen Schreibweisen:
 * gerendertes Formular -> DOM-Stub -> getRRuleValues, also derselbe Weg, den
 * ein Klick auf „Speichern" nimmt.
 *
 * Ausführen: node --loader ./test/test-browser-loader.mjs test/test-rrule-ui.js
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSupportedLocales } from '../public/i18n.js';

const {
  parseRRule, buildRRule, describeRRule, renderRRuleFields, getRRuleValues,
  bindRRuleEvents, monthEndHintText, recurrenceRow,
} =
  await import('../public/rrule-ui.ts');

// --------------------------------------------------------
// Ein DOM-Ersatz, klein genug zum Lesen: getRRuleValues fragt ausschließlich per
// querySelector nach `#id` und `#id .klasse` und liest `value` bzw. `checked`.
// Die Werte kommen aus dem gerenderten Formular-HTML, damit Render- und
// Lesepfad zusammen geprüft werden und nicht zwei getrennte Annahmen.
// --------------------------------------------------------
function formRoot(html) {
  const attr = (tag, name) => {
    const m = new RegExp(`${name}="([^"]*)"`).exec(tag);
    return m ? m[1] : null;
  };
  const decode = (s) => String(s).replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));

  // Feldwerte einmal aus dem Markup ziehen: id -> value.
  const values = new Map();
  for (const tag of html.match(/<(input|select|yuvomi-datepicker)\b[^>]*>/g) ?? []) {
    const id = attr(tag, 'id');
    if (id) values.set(`#${id}`, decode(attr(tag, 'value') ?? ''));
  }
  // <select> trägt seinen Wert an der markierten <option>, nicht am Element.
  for (const [, id, body] of html.matchAll(/<select[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    const selected = /<option value="([^"]*)"[^>]*\bselected\b/.exec(body);
    values.set(`#${id}`, selected ? selected[1] : (/<option value="([^"]*)"/.exec(body)?.[1] ?? ''));
  }

  // Aktive Wochentagsknöpfe, die einzige Sammelabfrage.
  const activeDays = [...html.matchAll(/<button[^>]*class="rrule-day rrule-day--active"[^>]*data-day="([A-Z]{2})"/g)]
    .map((m) => ({ dataset: { day: m[1] } }));

  return {
    querySelector(selector) {
      if (!values.has(selector)) return null;
      const tag = new RegExp(`<input\\b[^>]*id="${selector.slice(1)}"[^>]*>`).exec(html)?.[0] ?? '';
      return { value: values.get(selector), checked: /\schecked\b/.test(tag) };
    },
    querySelectorAll(selector) {
      return selector.includes('rrule-day--active') ? activeDays : [];
    },
    _set(selector, value) { values.set(selector, value); },
  };
}

/** Das Formular so lesen, wie „Speichern" es liest. */
function roundTrip(rule, mutate) {
  const root = formRoot(renderRRuleFields('event', rule, { expandsFromStart: false, allowCount: true }));
  mutate?.(root);
  return getRRuleValues(root, 'event');
}

// --------------------------------------------------------
// 1. Das Präfix
// --------------------------------------------------------

test('parseRRule liest eine Regel mit RRULE:-Präfix (#756)', () => {
  const parsed = parseRRule('RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=WE');
  assert.equal(parsed.freq, 'WEEKLY', 'ohne FREQ hält das Formular die Serie für keine Serie');
  assert.deepEqual(parsed.byday, ['WE']);
  assert.equal(parsed.interval, 1);
});

test('parseRRule bleibt bei der präfixlosen Schreibweise gleich', () => {
  assert.deepEqual(
    parseRRule('RRULE:FREQ=WEEKLY;BYDAY=WE'),
    parseRRule('FREQ=WEEKLY;BYDAY=WE'),
    'beide Schreibweisen stehen nebeneinander in der Datenbank'
  );
});

test('describeRRule beschreibt auch die eingelesene Schreibweise', () => {
  // Die Detailansicht zeigte hier eine leere Zeile - das erste sichtbare
  // Symptom, noch vor dem Datenverlust.
  assert.notEqual(describeRRule('RRULE:FREQ=WEEKLY;BYDAY=WE'), '');
});

test('die Zeile der Leseansicht nennt Takt, Wochentage und Ende; ohne Regel hat sie keinen Wert', () => {
  assert.deepEqual(recurrenceRow('FREQ=WEEKLY;BYDAY=WE'), { icon: 'repeat', label: 'rrule.labelRepeat', value: 'rrule.freqWeekly (rrule.dayWe)' });
  for (const none of [null, undefined, '']) assert.equal(recurrenceRow(none).value, '');
  assert.equal(describeRRule('FREQ=MONTHLY;BYDAY=WE'), 'rrule.freqMonthly', 'Wochentage nur bei WEEKLY');
  assert.equal(describeRRule('FREQ=DAILY;COUNT=5'), 'rrule.freqDaily · rrule.summaryCount{"count":5}');
  assert.match(describeRRule('FREQ=DAILY;UNTIL=20261010'), /^rrule\.freqDaily · rrule\.summaryUntil\{"date":"[^"]*10[^"]*"\}$/);
});

test('das Formular zeigt eine eingelesene Serie als Wiederholung an', () => {
  const html = renderRRuleFields('event', 'RRULE:FREQ=WEEKLY;BYDAY=WE', { expandsFromStart: false, allowCount: true });
  assert.match(html, /<option value="WEEKLY" selected>/, 'die Frequenz muss vorausgewählt sein');
  assert.doesNotMatch(html, /id="event-rrule-details"[^>]*hidden/, 'die Detailfelder dürfen nicht verborgen sein');
});

// --------------------------------------------------------
// 1b. Der Takt ist einstellbar, und das Formular sagt es (#862)
//
// Die vier Frequenzen lasen sich wie feste Werte: das Intervallfeld liegt im
// Detailbereich, und der traegt "hidden", solange nichts gewaehlt ist. Ein
// Melder hat deshalb einen Thread fuer eine Funktion aufgemacht, die es gibt -
// gefunden hat er sie erst, nachdem er auf gut Glueck "woechentlich" waehlte.
// --------------------------------------------------------

/** Mini-DOM fuer bindRRuleEvents: nur hidden, value und addEventListener. */
function eventRoot(html) {
  const nodes = new Map();
  const decode = (s) => String(s)
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');
  for (const [, tag, id] of html.matchAll(/<(\w[\w-]*)[^>]*\bid="([^"]+)"/g)) {
    const chunk = new RegExp(`<${tag}[^>]*id="${id}"[^>]*>`).exec(html)?.[0] ?? '';
    const attrs = new Map();
    for (const [, name, val] of chunk.matchAll(/([a-z-]+)="([^"]*)"/g)) attrs.set(name, val);
    nodes.set(`#${id}`, {
      tagName: tag, id, hidden: /\shidden(?=[\s>])/.test(chunk),
      checked: /\schecked(?=[\s>])/.test(chunk), value: decode(attrs.get('value') ?? ''),
      listeners: {},
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
      fire(type) { for (const fn of this.listeners[type] ?? []) fn(); },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      setAttribute(name, val) { attrs.set(name, String(val)); },
      removeAttribute(name) { attrs.delete(name); },
    });
  }
  for (const [, id, body] of html.matchAll(/<select[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)) {
    const selected = /<option value="([^"]*)"[^>]*\bselected\b/.exec(body);
    const fallback = /<option value="([^"]*)"/.exec(body);
    const node = nodes.get(`#${id}`);
    if (node) node.value = decode(selected?.[1] ?? fallback?.[1] ?? '');
  }
  return {
    querySelector: (sel) => nodes.get(sel) ?? null,
    querySelectorAll: () => [],
    get: (sel) => nodes.get(sel),
  };
}

test('ohne gewaehlte Wiederholung sagt das Formular, dass der Takt einstellbar ist', () => {
  const html = renderRRuleFields('event', null, { expandsFromStart: false, allowCount: true });
  assert.match(html, /id="event-rrule-hint"/, 'der Hinweis fehlt ganz');
  assert.doesNotMatch(html, /id="event-rrule-hint"[^>]*hidden/,
    'genau hier ist der Irrtum moeglich - der Hinweis muss sichtbar sein');
  assert.match(html, /rrule\.intervalHint/, 'der Text kommt aus der Uebersetzung, nicht aus dem Markup');
});

test('Hinweis und Detailbereich sind komplementaer, nie beide da und nie beide weg', () => {
  // Das ist die Regel, nicht die Beobachtung: der Hinweis beantwortet die Frage
  // "sind das die einzigen vier Takte?", und sobald der Takt sichtbar
  // danebensteht, hat sie sich erledigt. Zwei Zustaende, nie ein dritter.
  for (const [label, rule] of [['ohne Regel', null], ['mit Regel', 'RRULE:FREQ=WEEKLY;INTERVAL=2']]) {
    const html = renderRRuleFields('event', rule, { expandsFromStart: false, allowCount: true });
    const hintHidden    = /id="event-rrule-hint"[^>]*hidden/.test(html);
    const detailsHidden = /id="event-rrule-details"[^>]*hidden/.test(html);
    assert.notEqual(hintHidden, detailsHidden, `${label}: beide ${hintHidden ? 'verborgen' : 'sichtbar'}`);
  }
});

test('die Beschreibung des Auswahlfelds folgt dem Hinweis, nicht nur sein hidden', () => {
  // Ein per aria-describedby DIREKT referenzierter Knoten zaehlt zur Beschreibung,
  // auch wenn er verborgen ist (accname 1.2 §4.3.1 nimmt genau die direkt
  // Referenzierten von der Verborgen-Regel aus). Bliebe die Referenz stehen,
  // hoerte ein Screenreader-Nutzer den Hinweis weiter, den Sehende nicht mehr
  // sehen - beide Modalitaeten muessen denselben Zustand zeigen.
  // GEPRUEFT WIRD DAS AUSWAHLFELD, NICHT DIE GANZE AUSGABE. Die erste Fassung
  // suchte `aria-describedby` im gesamten Markup und wurde rot, als der
  // Monatsletzten-Schalter seinen EIGENEN, dauerhaft gueltigen Hinweis bekam
  // (#960) - ein anderer Knoten mit einer anderen Aussage. Die Regel gilt dem
  // Frequenz-Feld: seine Erklaerung ist beantwortet, sobald eine Wiederholung
  // gewaehlt ist.
  const freqTag = (html) => html.slice(html.indexOf('id="task-rrule-freq"') - 200,
    html.indexOf('id="task-rrule-freq"') + 200);
  assert.match(freqTag(renderRRuleFields('task', null, { expandsFromStart: false })), /aria-describedby="task-rrule-hint"/,
    'ohne Wiederholung: ohne die Zuordnung liest ein Screenreader die Auswahl ohne ihre Erklaerung vor');
  assert.doesNotMatch(freqTag(renderRRuleFields('task', 'FREQ=WEEKLY', { expandsFromStart: false })), /aria-describedby/,
    'mit Wiederholung: der Hinweis ist beantwortet und darf auch nicht mehr vorgelesen werden');
});

test('die Referenz wird beim Umschalten mitgefuehrt, nicht nur beim Rendern', () => {
  const root = eventRoot(renderRRuleFields('event', null, { expandsFromStart: false, allowCount: true }));
  const freq = root.get('#event-rrule-freq');

  bindRRuleEvents(root, 'event');
  assert.equal(freq.getAttribute('aria-describedby'), 'event-rrule-hint', 'Ausgangslage');

  freq.value = 'MONTHLY'; freq.fire('change');
  assert.equal(freq.getAttribute('aria-describedby'), null, 'gewaehlt: Beschreibung weg');

  freq.value = ''; freq.fire('change');
  assert.equal(freq.getAttribute('aria-describedby'), 'event-rrule-hint', 'abgewaehlt: wieder da');
});

test('die Auswahl einer Frequenz nimmt den Hinweis weg und holt den Takt hervor', () => {
  const html = renderRRuleFields('event', null, { expandsFromStart: false, allowCount: true });
  const root = eventRoot(html);
  const freq = root.get('#event-rrule-freq');
  const hint = root.get('#event-rrule-hint');
  const details = root.get('#event-rrule-details');

  assert.equal(hint.hidden, false, 'Ausgangslage');
  assert.equal(details.hidden, true, 'Ausgangslage');

  bindRRuleEvents(root, 'event');
  freq.value = 'MONTHLY';
  freq.fire('change');

  assert.equal(hint.hidden, true, 'beantwortet, also weg');
  assert.equal(details.hidden, false, 'und der Takt steht jetzt da');

  // Und zurueck: wer die Wiederholung wieder abwaehlt, bekommt den Hinweis wieder.
  freq.value = '';
  freq.fire('change');
  assert.equal(hint.hidden, false);
  assert.equal(details.hidden, true);
});

// --------------------------------------------------------
// 2. Wer nichts ändert, ändert nichts
// --------------------------------------------------------

test('eine unangetastete Serie geht im Wortlaut zurück (#756)', () => {
  const rule = 'RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=WE';
  const values = roundTrip(rule);
  assert.equal(values.recurrence_rule, rule, 'sonst schreibt jedes Speichern eine andere Regel als die gelesene');
  assert.equal(values.is_recurring, true);
});

test('Regelteile außerhalb des Formular-Vokabulars überleben eine Änderung am Termin', () => {
  // BYSETPOS/BYMONTHDAY kennt dieses Formular nicht. Aus den Feldern neu gebaut
  // würde aus „jeder dritte Donnerstag" ein schlichtes „jeden Monat" - eine
  // stille Verschiebung der ganzen Serie.
  const rule = 'RRULE:FREQ=MONTHLY;BYSETPOS=3;BYDAY=TH';
  assert.equal(roundTrip(rule).recurrence_rule, rule);
});

test('eine echte Änderung an der Wiederholung schlägt durch', () => {
  const values = roundTrip('RRULE:FREQ=WEEKLY;BYDAY=WE', (root) => {
    root._set('#event-rrule-freq', 'DAILY');
  });
  assert.equal(values.recurrence_rule, 'FREQ=DAILY', 'die Ausgangsregel darf die Eingabe nicht überstimmen');
});

test('eine bewusst entfernte Wiederholung bleibt entfernt', () => {
  // Die Gegenrichtung: Der Unverändert-Rückgriff darf das Leeren nicht
  // rückgängig machen, sonst ließe sich keine Serie mehr auflösen.
  const values = roundTrip('RRULE:FREQ=WEEKLY;BYDAY=WE', (root) => {
    root._set('#event-rrule-freq', '');
  });
  assert.equal(values.recurrence_rule, null);
  assert.equal(values.is_recurring, false);
});

test('ohne Ausgangsregel entsteht die Regel wie bisher aus den Feldern', () => {
  const values = roundTrip(null, (root) => {
    root._set('#event-rrule-freq', 'WEEKLY');
  });
  assert.equal(values.recurrence_rule, 'FREQ=WEEKLY');
});

// --------------------------------------------------------
// 3. Was der Server annehmen muss
// --------------------------------------------------------

test('eine neu gebaute Regel besteht weiterhin den Server-Validator', async () => {
  // DER ECHTE AUSDRUCK, NICHT SEINE KOPIE. Hier stand bis #960 ein
  // handabgeschriebenes Duplikat von `server/api/formats.ts` - und als
  // der Validator um BYMONTHDAY erweitert wurde, prüfte der Test weiter gegen
  // die alte Fassung, ohne rot zu werden. Ein Guard, der eine Kopie der Regel
  // hält, prüft ab dem ersten Auseinanderlaufen sich selbst.
  const { RRULE_RE } = await import('../server/api/formats.ts');
  const gebaut = [
    buildRRule({ freq: 'WEEKLY', interval: 2, byday: ['MO', 'TH'], until: '', count: 5 }),
    buildRRule({ freq: 'MONTHLY', interval: 1, byday: [], until: '', lastDay: true }),
    buildRRule({ freq: 'MONTHLY', interval: 3, byday: [], until: '2027-01-31', lastDay: true }),
  ];
  assert.equal(gebaut.filter(Boolean).length, 3, 'Reichweite: drei Regeln gebaut');
  for (const rule of gebaut) assert.match(rule, RRULE_RE, `Server lehnt ab: ${rule}`);
});

// --------------------------------------------------------
// "Am letzten Tag des Monats" (#960)
// --------------------------------------------------------

test('die Wahl wird als BYMONTHDAY=-1 geschrieben, und nur bei MONTHLY', () => {
  assert.equal(buildRRule({ freq: 'MONTHLY', interval: 1, byday: [], until: '', lastDay: true }),
    'FREQ=MONTHLY;BYMONTHDAY=-1');
  // Bei YEARLY waere "letzter Tag" jeder 31. Dezember - ein fester Tag, den das
  // Startdatum schon traegt.
  assert.equal(buildRRule({ freq: 'YEARLY', interval: 1, byday: [], until: '', lastDay: true }),
    'FREQ=YEARLY');
  assert.equal(buildRRule({ freq: 'MONTHLY', interval: 1, byday: [], until: '' }),
    'FREQ=MONTHLY', 'ohne die Wahl bleibt die Regel wie bisher');
});

test('gelesen wird nur -1; jeder andere BYMONTHDAY bleibt eine fremde Angabe', () => {
  assert.equal(parseRRule('FREQ=MONTHLY;BYMONTHDAY=-1').lastDay, true);
  assert.equal(parseRRule('FREQ=MONTHLY;BYMONTHDAY=15').lastDay, false,
    '"am 15." ist kein Haken in diesem Formular');
  assert.equal(parseRRule('FREQ=MONTHLY').lastDay, false);
});

test('eine fremde BYMONTHDAY-Regel kommt im Wortlaut zurueck, statt zu verschwinden', () => {
  // Die Wortlaut-Regel aus #756: was dieses Formular nicht liest, baut es auch
  // nicht neu - sonst wuerde aus "am 15." beim Aendern des Titels stillschweigend
  // "jeden Monat". Genau deshalb wird `15` nicht gelesen.
  const fremd = 'FREQ=MONTHLY;BYMONTHDAY=15';
  assert.notEqual(buildRRule(parseRRule(fremd)), fremd,
    'die Uebersetzung trifft die fremde Regel NICHT - damit greift der Wortlaut-Rueckgriff');

  // Die eigene dagegen uebersetzt sich stabil, sonst schluege der Vergleich bei
  // jedem Speichern an und die Regel gaelte faelschlich als veraendert.
  const eigen = 'FREQ=MONTHLY;BYMONTHDAY=-1';
  assert.equal(buildRRule(parseRRule(eigen)), eigen);
});

// --------------------------------------------------------
// Was der Review zu #960 gefunden hat
// --------------------------------------------------------

test('der Schalter traegt die Spur der geteilten Toggle-Komponente', () => {
  // `.toggle` blendet das native Kaestchen aus und zeigt Zustand UND Fokus
  // ausschliesslich ueber `.toggle__track`. Ohne die Spur stand da nur Text:
  // kein sichtbares An/Aus, kein Fokusring. Der Nachbar-Schalter in derselben
  // Datei hat sie, meiner nicht - eine Komponente halb zu benutzen ist
  // schlimmer, als sie gar nicht zu benutzen.
  const html = renderRRuleFields('probe', 'FREQ=MONTHLY', { expandsFromStart: false });
  const block = html.slice(html.indexOf('probe-rrule-monthday'));
  const label = block.slice(0, block.indexOf('</label>'));
  assert.match(label, /class="toggle__track"/,
    'ohne Spur ist der Schalter zustands- und fokuslos');
  assert.match(label, /id="probe-rrule-last-day"/, 'Reichweite: es ist der richtige Schalter');
});

test('die Zusammenfassung nennt den letzten Tag', () => {
  // Sonst liest sich eine am 15. begonnene Serie wie "monatlich" und sieht aus
  // wie eine, die auch am 15. wiederkommt - waehrend ihr naechstes Vorkommen
  // der 28. Februar ist.
  const mit  = describeRRule('FREQ=MONTHLY;BYMONTHDAY=-1');
  const ohne = describeRRule('FREQ=MONTHLY');
  assert.notEqual(mit, ohne, 'die beiden Serien duerfen sich nicht gleich lesen');
  assert.match(mit, /\(/, 'die Angabe steht in der Klammer, wie die Wochentage bei WEEKLY');
  // Und nur dort, wo sie etwas bedeutet.
  assert.equal(describeRRule('FREQ=YEARLY;BYMONTHDAY=-1'), describeRRule('FREQ=YEARLY'));
});

test('der Server nimmt nur BYMONTHDAY=-1 an, nichts Weiteres (#960)', async () => {
  // WAS DIE ENGINE NICHT BEDIENT, DARF DER VALIDATOR NICHT ANNEHMEN. Die erste
  // Fassung liess den vollen RFC-Bereich durch: `FREQ=WEEKLY;BYMONTHDAY=15`
  // liess sich speichern und lief danach woechentlich, ohne den angenommenen
  // Monatstag je anzuwenden - eine Regel, die etwas anderes tut, als sie sagt.
  const { RRULE_RE } = await import('../server/api/formats.ts');
  assert.ok(RRULE_RE.test('FREQ=MONTHLY;BYMONTHDAY=-1'), 'die eine unterstuetzte Form');
  assert.ok(RRULE_RE.test('FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=-1;COUNT=5'));
  for (const wert of ['15', '31', '-2', '-31', '0', '1,15']) {
    assert.ok(!RRULE_RE.test(`FREQ=MONTHLY;BYMONTHDAY=${wert}`),
      `BYMONTHDAY=${wert} darf nicht angenommen werden - die Engine bedient es nicht`);
  }

  // UND NUR UNTER MONTHLY. Die erste Fassung dieses Tests prueste nur
  // MONTHLY-Regeln und war damit blind fuer den eigentlichen Fehler: die
  // optionale Gruppe stand NEBEN der Frequenz-Alternation, also nahm der
  // Ausdruck auch `FREQ=WEEKLY;BYMONTHDAY=-1` an - eine Regel, die parseRRule
  // danach ignoriert. Genau das "angenommen, aber nie beachtet", gegen das die
  // Verengung gebaut ist, nur eine Ebene hoeher.
  for (const freq of ['DAILY', 'WEEKLY', 'YEARLY']) {
    assert.ok(!RRULE_RE.test(`FREQ=${freq};BYMONTHDAY=-1`),
      `${freq} kennt die Angabe nicht und darf sie nicht annehmen`);
    // Gegenprobe, dass die Frequenz selbst weiterhin gilt.
    assert.ok(RRULE_RE.test(`FREQ=${freq}`), `${freq} bleibt gueltig`);
  }
  assert.ok(RRULE_RE.test('FREQ=MONTHLY;BYDAY=MO;BYMONTHDAY=-1'),
    'unter MONTHLY bleibt sie erlaubt, auch neben BYDAY');
});

test('der Hinweis nennt in jeder Sprache dieselbe Richtung (#960)', async () => {
  // Die hindi-Fassung sagte "vor dem Startdatum" und beschrieb damit das
  // Gegenteil dessen, was passiert - unmittelbar bevor jemand ein Datum
  // aendernd speichert. Eine Uebersetzung, die in die falsche Richtung zeigt,
  // ist schlechter als gar keine.
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('../public/locales/', import.meta.url);
  const sprachen = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(sprachen.length >= 20, `Reichweite: ${sprachen.length} Sprachen gelesen`);

  // Geprueft wird die Sache, nicht der Wortlaut: die deutsche Referenz und die
  // englische Fassung nennen beide "ab"/"on or after". Ein Marker fuer die
  // Gegenrichtung darf in keiner Fassung stehen.
  //
  // BEIDE HINWEISE, nicht nur der erste: sie stehen an derselben Stelle im
  // Formular und unterscheiden sich nur nach Modul. Ein Guard, der einen von
  // ihnen nicht kennt, deckt die Haelfte der Nutzer nicht ab.
  const gegenrichtung = /\bbefore\b|\bvor dem\b|से पहले|antes de|avant la/i;
  for (const datei of sprachen) {
    const rrule = JSON.parse(readFileSync(new URL(datei, dir), 'utf8')).rrule;
    for (const key of ['lastDayOfMonthHint', 'lastDayOfMonthHintNext']) {
      const wert = rrule?.[key];
      assert.ok(wert, `${datei}: ${key} fehlt`);
      assert.ok(!gegenrichtung.test(wert), `${datei}/${key} zeigt in die falsche Richtung: ${wert}`);
    }
  }
});

test('Vorschau und Serienmarke sind in allen unterstützten Sprachen vollständig (#975)', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('../public/locales/', import.meta.url);
  const sprachen = readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.equal(sprachen.length, getSupportedLocales().length, 'der Test muss die vollständige unterstützte Sprachliste sehen');

  for (const datei of sprachen) {
    const locale = JSON.parse(readFileSync(new URL(datei, dir), 'utf8'));
    assert.ok(locale.calendar?.recurringEvent, `${datei}: calendar.recurringEvent fehlt`);
    assert.ok(locale.rrule?.lastDayOfMonthHintOverride, `${datei}: Override-Vorschau fehlt`);
    assert.ok(locale.rrule?.lastDayOfMonthHintSame, `${datei}: Bestätigung fehlt`);
    assert.deepEqual(
      [...locale.rrule.lastDayOfMonthHintOverride.matchAll(/{{(\w+)}}/g)].map((m) => m[1]).sort(),
      ['firstDate', 'startDate'],
      `${datei}: die Datums-Platzhalter der Override-Vorschau stimmen nicht`
    );
    assert.deepEqual(
      [...locale.rrule.lastDayOfMonthHintSame.matchAll(/{{(\w+)}}/g)].map((m) => m[1]),
      ['date'],
      `${datei}: der Datums-Platzhalter der Bestätigung stimmt nicht`
    );
  }
});

test('der Monatsletzten-Hinweis sagt in jedem Modul, was dort passiert (#960)', () => {
  // Die beiden Module verarbeiten die Regel VERSCHIEDEN: der Kalender rechnet
  // sie vom Startdatum aus aus, die Aufgabe schreibt ein einzelnes Datum fort.
  // Ein gemeinsamer Hinweis verspricht deshalb der einen Haelfte der Nutzer das
  // Gegenteil dessen, was sie danach sehen - die Aufgabe bleibt am eingetragenen
  // Tag faellig, Liste und Countdown lesen `due_date` direkt.
  //
  // GEPRUEFT UEBER DIE AUFRUFER-SIGNATUR, nicht ueber den Prefix: dass die
  // Funktion zwei Texte KENNT, sagt nichts darueber, ob der Kalender die Option
  // auch setzt.
  const kalender = renderRRuleFields('event', 'FREQ=MONTHLY', { allowCount: true, expandsFromStart: true });
  const aufgabe  = renderRRuleFields('task', 'FREQ=MONTHLY', { expandsFromStart: false, allowFromCompletion: true });

  // MIT DEN SPITZEN KLAMMERN, sonst prueft der Test sich selbst weg: unter dem
  // Loader liefert `t()` den Schluessel, und `rrule.lastDayOfMonthHint` ist ein
  // Praefix von `rrule.lastDayOfMonthHintNext` - ein blosses includes() waere
  // fuer beide wahr und der Test immer gruen.
  const KAL  = '>rrule.lastDayOfMonthHint<';
  const AUFG = '>rrule.lastDayOfMonthHintNext<';

  assert.ok(kalender.includes(KAL), 'der Kalender rechnet vom Startdatum aus und sagt das auch');
  assert.ok(!kalender.includes(AUFG), 'und nicht beides');
  assert.ok(aufgabe.includes(AUFG), 'die Aufgabe verspricht keinen Termin, den sie nicht liefert');
  assert.ok(!aufgabe.includes(KAL), 'und nicht beides');
});

test('der Kalender nennt den eingegebenen Tag und den ersten echten Monatsletzten (#975)', () => {
  assert.equal(
    monthEndHintText('2026-09-15', { expandsFromStart: true }),
    'rrule.lastDayOfMonthHintOverride{"startDate":"2026-09-15","firstDate":"2026-09-30"}',
    'der Hinweis muss seine Daten vom expliziten Kalenderwert ableiten'
  );

  const html = renderRRuleFields('event', 'FREQ=MONTHLY;BYMONTHDAY=-1', {
    allowCount: true,
    expandsFromStart: true,
    startDate: '2026-09-15',
  });
  assert.match(html, /rrule\.lastDayOfMonthHintOverride/, 'die Vorschau muss schon beim Öffnen stimmen');
  assert.match(html, /2026-09-15/, 'das eingegebene Datum fehlt');
  assert.match(html, /2026-09-30/, 'der erste tatsächliche Termin fehlt');
});

test('ein bereits passender Monatsletzter wird neutral bestätigt (#975)', () => {
  assert.equal(
    monthEndHintText('2028-02-29', { expandsFromStart: true }),
    'rrule.lastDayOfMonthHintSame{"date":"2028-02-29"}',
    'Schaltjahre müssen über echte Kalendermathematik laufen'
  );
  assert.equal(
    monthEndHintText('2026-02-28', { expandsFromStart: true }),
    'rrule.lastDayOfMonthHintSame{"date":"2026-02-28"}'
  );
});

test('ohne gültiges Kalenderdatum bleibt der ehrliche generische Hinweis stehen (#975)', () => {
  assert.equal(monthEndHintText('', { expandsFromStart: true }), 'rrule.lastDayOfMonthHint');
  assert.equal(monthEndHintText('2026-02-31', { expandsFromStart: true }), 'rrule.lastDayOfMonthHint');
  assert.equal(
    monthEndHintText('2026-09-15', { expandsFromStart: false }),
    'rrule.lastDayOfMonthHintNext',
    'Aufgaben behalten ihre abschlussgetriebene Semantik'
  );
});

test('eine komplexere importierte Monatsregel bekommt keine erfundene konkrete Vorschau (#975)', async () => {
  const { seriesStartFor, hasAnyOccurrence } = await import('../server/services/recurrence.js');
  const filteredRule = 'FREQ=MONTHLY;BYDAY=MO;BYMONTHDAY=-1';

  assert.equal(seriesStartFor('2026-09-15', filteredRule), '2026-11-30',
    'die Referenzrechnung muss belegen, dass der 30. September kein Vorkommen ist');
  assert.equal(
    monthEndHintText('2026-09-15', { expandsFromStart: true, rule: filteredRule }),
    'rrule.lastDayOfMonthHint',
    'bei zusätzlichen Filtern ist der generische Hinweis ehrlicher als ein falsches Datum'
  );

  const endedRule = 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260920T235959Z';
  assert.equal(hasAnyOccurrence('2026-09-15', endedRule), false,
    'die Referenzrechnung muss die vor dem ersten Monatsletzten beendete Serie als leer erkennen');
  assert.equal(
    monthEndHintText('2026-09-15', { expandsFromStart: true, rule: endedRule }),
    'rrule.lastDayOfMonthHint',
    'eine beendete Regel darf keinen nicht existierenden ersten Termin versprechen'
  );
});

test('der Kalender kann die Monatsletzten-Vorschau nach einer Datumsänderung aktualisieren (#975)', () => {
  const root = eventRoot(renderRRuleFields('event', 'FREQ=MONTHLY;BYMONTHDAY=-1', {
    expandsFromStart: true,
    startDate: '2026-09-15',
  }));
  let startDate = '2026-09-15';
  const binding = bindRRuleEvents(root, 'event', {
    expandsFromStart: true,
    getStartDate: () => startDate,
  });

  const hint = root.get('#event-rrule-monthday-hint');
  binding.refreshMonthdayHint();
  assert.match(hint.textContent, /2026-09-30/);

  startDate = '2026-10-31';
  binding.refreshMonthdayHint();
  assert.equal(hint.textContent, 'rrule.lastDayOfMonthHintSame{"date":"2026-10-31"}');
});

test('die Live-Vorschau erfindet auch nach Datumsänderung keinen Termin für eine komplexe Regel (#975)', () => {
  const rule = 'FREQ=MONTHLY;BYDAY=MO;BYMONTHDAY=-1';
  const root = eventRoot(renderRRuleFields('event', rule, {
    expandsFromStart: true,
    startDate: '2026-09-15',
  }));
  let startDate = '2026-09-15';
  const binding = bindRRuleEvents(root, 'event', {
    expandsFromStart: true,
    getStartDate: () => startDate,
  });

  startDate = '2026-10-20';
  binding.refreshMonthdayHint();
  assert.equal(root.get('#event-rrule-monthday-hint').textContent, 'rrule.lastDayOfMonthHint');
});

test('ein live gesetztes Serienende vor dem ersten Monatsletzten nimmt das Versprechen zurück (#975)', () => {
  const root = eventRoot(renderRRuleFields('event', null, {
    allowCount: true,
    expandsFromStart: true,
    startDate: '2026-09-15',
  }));
  root.get('#event-rrule-freq').value = 'MONTHLY';
  root.get('#event-rrule-last-day').checked = true;

  bindRRuleEvents(root, 'event', {
    expandsFromStart: true,
    getStartDate: () => '2026-09-15',
  });
  assert.match(root.get('#event-rrule-monthday-hint').textContent, /2026-09-30/,
    'ohne Ende ist der konkrete erste Termin belegbar');

  root.get('#event-rrule-end').value = 'until';
  root.get('#event-rrule-until').value = '2026-09-20';
  root.get('#event-rrule-end').fire('change');
  assert.equal(root.get('#event-rrule-monthday-hint').textContent, 'rrule.lastDayOfMonthHint',
    'die Änderung des Endes muss den nun unmöglichen Termin sofort zurücknehmen');
});

test('die konkrete Vorschau wird erst mit der Monatsletzten-Wahl sichtbar und vorgelesen (#975)', () => {
  const unchecked = renderRRuleFields('event', 'FREQ=MONTHLY', {
    expandsFromStart: true,
    startDate: '2026-09-15',
  });
  assert.match(unchecked, /id="event-rrule-monthday-hint"[^>]*hidden/,
    'ohne gesetzte Wahl darf die Vorschau keine noch nicht getroffene Entscheidung behaupten');
  assert.doesNotMatch(unchecked, /id="event-rrule-last-day"[^>]*aria-describedby/,
    'eine verborgene direkt referenzierte Beschreibung würde trotzdem vorgelesen');

  const root = eventRoot(unchecked);
  const checkbox = root.get('#event-rrule-last-day');
  const hint = root.get('#event-rrule-monthday-hint');
  bindRRuleEvents(root, 'event', {
    expandsFromStart: true,
    getStartDate: () => '2026-09-15',
  });

  checkbox.checked = true;
  checkbox.fire('change');
  assert.equal(hint.hidden, false);
  assert.equal(checkbox.getAttribute('aria-describedby'), 'event-rrule-monthday-hint');

  checkbox.checked = false;
  checkbox.fire('change');
  assert.equal(hint.hidden, true);
  assert.equal(checkbox.getAttribute('aria-describedby'), null);
});

test('das geteilte Widget kennt keine Feld-IDs eines Moduls (#960)', () => {
  // Jeder Aufrufer beantwortet die Expansionsfrage im Typ (RRuleFieldOptions,
  // `expandsFromStart` ist Pflicht - `npm run typecheck` haelt das); was der
  // Kalender dem Widget uebergibt, misst test:calendar-occurrence-scope am
  // echten Formular. Hier bleibt die Gegenseite, zur Laufzeit gemessen: das
  // Widget fragt beim Binden und Auffrischen keine Feld-ID eines Moduls ab,
  // weder im eigenen Root noch im Dokument - das Startdatum kommt nur aus
  // `getStartDate`.
  const root = eventRoot(renderRRuleFields('event', 'FREQ=MONTHLY;BYMONTHDAY=-1', {
    expandsFromStart: true, startDate: '2026-09-15',
  }));
  /** @type {string[]} */
  const asked = [];
  const recording = (/** @type {(sel: string) => unknown} */ lookup) => (/** @type {string} */ sel) => {
    asked.push(sel);
    return lookup(sel);
  };
  const decoy = { value: '2026-02-10', addEventListener() {} };
  const host = /** @type {{ document?: unknown }} */ (/** @type {unknown} */ (globalThis));
  const hadDocument = 'document' in host;
  const before = host.document;
  host.document = {
    querySelector: recording((sel) => (/modal-/.test(sel) ? decoy : null)),
    getElementById: recording((id) => (/modal-/.test(id) ? decoy : null)),
    querySelectorAll: () => [],
  };
  try {
    const watched = /** @type {HTMLElement} */ (/** @type {unknown} */ (
      { ...root, querySelector: recording(root.querySelector) }));
    bindRRuleEvents(watched, 'event', { expandsFromStart: true, getStartDate: () => '2026-09-15' });
    for (const id of ['#event-rrule-freq', '#event-rrule-last-day', '#event-rrule-end']) {
      root.get(id)?.fire('change');
    }
  } finally {
    if (hadDocument) host.document = before;
    else delete host.document;
  }
  assert.ok(asked.length > 0, 'die Messung hat keine Abfrage gesehen');
  assert.deepEqual(asked.filter((sel) => /modal-/.test(sel)), [],
    'das geteilte Widget darf keine privaten Feld-IDs des Kalenders erraten');
});

// --------------------------------------------------------
// #1607 (5b): eine Wochenserie ohne BYDAY wiederholt sich am Wochentag ihres
// Starts - die Knoepfe zeigten aber alle "aus", weil aria-pressed nur aus
// parsed.byday kam. Die Anzeige folgt jetzt dem Startdatum, die REGEL bleibt,
// wie sie ist: der vorgewaehlte Tag ist eine Aussage ueber die Serie, keine
// Eingabe, solange niemand einen Knopf beruehrt hat.
// --------------------------------------------------------

/** eventRoot plus die Wochentagsknoepfe, abgeschrieben aus dem echten Markup. */
function weekdayRoot(html) {
  const base = eventRoot(html);
  const buttons = [...html.matchAll(/<button[^>]*class="rrule-day[^"]*"[^>]*>/g)].map(([tag]) => {
    const attrs = new Map();
    for (const [, name, val] of tag.matchAll(/([a-z-]+)="([^"]*)"/g)) attrs.set(name, val);
    const classes = new Set(attrs.get('class').split(/\s+/).filter(Boolean));
    const listeners = [];
    return {
      dataset: { day: attrs.get('data-day') },
      classList: {
        contains: (c) => classes.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : !!force;
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
      },
      getAttribute: (n) => (attrs.has(n) ? attrs.get(n) : null),
      hasAttribute: (n) => attrs.has(n),
      setAttribute: (n, v) => { attrs.set(n, String(v)); },
      removeAttribute: (n) => { attrs.delete(n); },
      addEventListener: (type, fn) => { if (type === 'click') listeners.push(fn); },
      click: () => { for (const fn of listeners) fn(); },
    };
  });
  assert.equal(buttons.length, 7, 'Reichweite: sieben Wochentagsknoepfe im Markup');
  const isActive = (b) => b.classList.contains('rrule-day--active');
  return {
    ...base,
    querySelectorAll(selector) {
      if (!selector.includes('.rrule-day')) return [];
      if (selector.includes(':not([data-implied])')) {
        return buttons.filter((b) => isActive(b) && !b.hasAttribute('data-implied'));
      }
      if (selector.includes('rrule-day--active')) return buttons.filter(isActive);
      return buttons;
    },
    pressed: () => buttons.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.day),
    day: (code) => buttons.find((b) => b.dataset.day === code),
  };
}

// 2026-10-01 ist ein Donnerstag, 2026-10-03 ein Samstag (feste Kalendertage,
// der Baustein rechnet den Wochentag aus dem Key und liest keine Uhr).
const DONNERSTAG = '2026-10-01';
const SAMSTAG = '2026-10-03';

test('eine Wochenserie ohne BYDAY zeigt den Wochentag ihres Starts als aktiv (#1607)', () => {
  const root = weekdayRoot(renderRRuleFields('event', 'FREQ=WEEKLY', {
    allowCount: true, expandsFromStart: true, startDate: DONNERSTAG,
  }));
  bindRRuleEvents(root, 'event', { expandsFromStart: true, getStartDate: () => DONNERSTAG });
  assert.deepEqual(root.pressed(), ['TH'],
    'die Serie wiederholt sich donnerstags, also muss der Donnerstag gedrueckt aussehen');
  assert.equal(root.day('TH').classList.contains('rrule-day--active'), true);
});

test('die Vorauswahl schreibt die gespeicherte Regel einer Bestandsserie nicht um (#1607)', () => {
  for (const rule of ['FREQ=WEEKLY', 'RRULE:FREQ=WEEKLY;WKST=SU', 'FREQ=WEEKLY;INTERVAL=2']) {
    const root = weekdayRoot(renderRRuleFields('event', rule, {
      allowCount: true, expandsFromStart: true, startDate: DONNERSTAG,
    }));
    bindRRuleEvents(root, 'event', { expandsFromStart: true, getStartDate: () => DONNERSTAG });
    assert.deepEqual(root.pressed(), ['TH']);
    assert.equal(getRRuleValues(root, 'event').recurrence_rule, rule,
      'der gezeigte Tag ist abgeleitet, nicht gewaehlt - er darf kein BYDAY erzeugen');
  }
});

test('beim Wechsel auf woechentlich ist der Starttag vorgewaehlt und folgt dem Startdatum (#1607)', () => {
  const root = weekdayRoot(renderRRuleFields('event', null, {
    allowCount: true, expandsFromStart: true, startDate: DONNERSTAG,
  }));
  let startDate = DONNERSTAG;
  const binding = bindRRuleEvents(root, 'event', { expandsFromStart: true, getStartDate: () => startDate });
  root.get('#event-rrule-freq').value = 'WEEKLY';
  root.get('#event-rrule-freq').fire('change');
  assert.deepEqual(root.pressed(), ['TH'], 'nach dem Wechsel auf woechentlich wirkten alle Knoepfe aus');

  startDate = SAMSTAG;
  binding.refreshStartDate();
  assert.deepEqual(root.pressed(), ['SA'], 'der vorgewaehlte Tag muss dem neuen Start folgen');
  assert.equal(getRRuleValues(root, 'event').recurrence_rule, 'FREQ=WEEKLY');
});

test('nach der ersten Beruehrung gehoeren die Knoepfe dem Nutzer (#1607)', () => {
  const root = weekdayRoot(renderRRuleFields('event', null, {
    allowCount: true, expandsFromStart: true, startDate: DONNERSTAG,
  }));
  let startDate = DONNERSTAG;
  const binding = bindRRuleEvents(root, 'event', { expandsFromStart: true, getStartDate: () => startDate });
  root.get('#event-rrule-freq').value = 'WEEKLY';
  root.get('#event-rrule-freq').fire('change');

  root.day('MO').click();
  assert.deepEqual(root.pressed(), ['MO', 'TH'],
    'ein zweiter Tag kommt ZUM gezeigten Starttag dazu, er ersetzt ihn nicht');
  assert.equal(getRRuleValues(root, 'event').recurrence_rule, 'FREQ=WEEKLY;BYDAY=MO,TH');

  startDate = SAMSTAG;
  binding.refreshStartDate();
  assert.deepEqual(root.pressed(), ['MO', 'TH'], 'eine getroffene Wahl zieht nicht mehr mit dem Start um');

  // Ohne einen einzigen Tag wiederholt sich die Serie wieder am Starttag -
  // die Anzeige faellt deshalb auf ihn zurueck, statt "alle aus" zu behaupten.
  root.day('MO').click();
  root.day('TH').click();
  assert.deepEqual(root.pressed(), ['SA']);
  assert.equal(getRRuleValues(root, 'event').recurrence_rule, 'FREQ=WEEKLY');
});

test('ein gespeichertes BYDAY bleibt die Anzeige, auch wenn der Start woanders liegt (#1607)', () => {
  const rule = 'FREQ=WEEKLY;BYDAY=MO,WE';
  const root = weekdayRoot(renderRRuleFields('event', rule, {
    allowCount: true, expandsFromStart: true, startDate: DONNERSTAG,
  }));
  const binding = bindRRuleEvents(root, 'event', { expandsFromStart: true, getStartDate: () => SAMSTAG });
  binding.refreshStartDate();
  assert.deepEqual(root.pressed(), ['MO', 'WE']);
  assert.equal(getRRuleValues(root, 'event').recurrence_rule, rule);
});

test('ohne Startdatum wird kein Tag erfunden (#1607)', () => {
  const root = weekdayRoot(renderRRuleFields('task', 'FREQ=WEEKLY', { expandsFromStart: false }));
  bindRRuleEvents(root, 'task');
  assert.deepEqual(root.pressed(), []);
  assert.equal(getRRuleValues(root, 'task').recurrence_rule, 'FREQ=WEEKLY');
});

// Dass der Kalender jede Startaenderung an die Vorauswahl meldet, misst
// test:calendar-occurrence-scope am echten Formular.

// --------------------------------------------------------
// #1607 (9): ein Serienende vor dem Start. Der Dialog pruefte am Ende-Feld nur,
// ob das Datum gueltig ist; "taeglich, bis 30.09." an einem 2. Oktober ging
// durch und wurde gespeichert. Die Regel ist dieselbe wie auf dem Server
// (`endsBeforeStart` in server/services/recurrence.js): verglichen werden
// Kalendertage, ein Ende am Starttag ist gueltig.
// --------------------------------------------------------

test('seriesEndsBeforeStart erkennt ein Ende vor dem Starttag, nicht am Starttag (#1607)', async () => {
  const { seriesEndsBeforeStart } = await import('../public/utils/recurrence-scope.ts');
  assert.equal(typeof seriesEndsBeforeStart, 'function', 'die Pruefung fehlt');
  const { endsBeforeStart } = await import('../server/services/recurrence.js');
  const faelle = [
    ['FREQ=DAILY;UNTIL=20260930T235959Z', '2026-10-02T09:00', true],
    ['FREQ=DAILY;UNTIL=20260930T235959Z', '2026-10-02', true],
    ['RRULE:FREQ=WEEKLY;UNTIL=20260930', '2026-10-01', true],
    ['FREQ=DAILY;UNTIL=20261002T235959Z', '2026-10-02T23:30', false],
    ['FREQ=DAILY;UNTIL=20261003T235959Z', '2026-10-02T09:00', false],
    ['FREQ=DAILY;COUNT=3', '2026-10-02T09:00', false],
    ['FREQ=DAILY', '2026-10-02T09:00', false],
    [null, '2026-10-02T09:00', false],
    ['FREQ=DAILY;UNTIL=20260930T235959Z', '', false],
  ];
  for (const [rule, start, erwartet] of faelle) {
    assert.equal(seriesEndsBeforeStart(rule, start), erwartet, `Oberflaeche: ${rule} ab ${start}`);
    // EINE Regel an beiden Enden: sonst zeigt der Dialog keinen Fehler und der
    // Server antwortet mit 400, oder umgekehrt.
    assert.equal(endsBeforeStart(start, rule), erwartet, `Server: ${rule} ab ${start}`);
  }
});

test('jede Sprache hat den Satz fuer ein Serienende vor dem Start (#1607)', async () => {
  // Dass das Speichern ihn am Ende-Feld meldet, misst
  // test:calendar-occurrence-scope am echten Formular.
  const { readFileSync, readdirSync } = await import('node:fs');
  const dir = new URL('../public/locales/', import.meta.url);
  for (const datei of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const text = JSON.parse(readFileSync(new URL(datei, dir), 'utf8')).calendar?.recurrenceEndBeforeStart;
    assert.ok(typeof text === 'string' && text.length > 5, `${datei} hat keinen Text fuer das Serienende vor dem Start`);
  }
});

// --------------------------------------------------------
// #2876: monatlich am n-ten Wochentag
//
// Der 18.01.2026 ist der dritte Sonntag, der 10.02.2026 der zweite Dienstag, der
// 29.03.2026 der fuenfte Sonntag, der 22.02.2026 der vierte und zugleich letzte.
// --------------------------------------------------------

const EVENT_OPTS = { expandsFromStart: true, allowCount: true, allowNthWeekday: true };

const nthSelects = (/** @type {string} */ html) => {
  const pick = (/** @type {string} */ id) => new RegExp(`<select[^>]*id="event-rrule-${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html)?.[1] ?? '';
  const selected = (/** @type {string} */ body) => /<option value="([^"]*)"[^>]*\bselected\b/.exec(body)?.[1];
  return [selected(pick('nth-ordinal')), selected(pick('nth-weekday'))];
};
const nthOn = (/** @type {string} */ html) => /id="event-rrule-nth"[^>]*\schecked/.test(html);
const kept = (/** @type {string} */ rule, /** @type {any} */ opts) => getRRuleValues(/** @type {any} */ (formRoot(renderRRuleFields('event', rule, opts))), 'event').recurrence_rule;

/** Das gebundene Formular mit einem Startdatum, das der Test verschieben kann. */
function nthForm(/** @type {string|null} */ rule, /** @type {string} */ startDate) {
  const state = { start: startDate };
  const root = /** @type {any} */ (eventRoot(renderRRuleFields('event', rule, { ...EVENT_OPTS, startDate })));
  const binding = bindRRuleEvents(root, 'event', { expandsFromStart: true, getStartDate: () => state.start });
  return {
    root,
    move(/** @type {string} */ date) { state.start = date; binding.refreshStartDate(); },
    toggle(/** @type {string} */ id, /** @type {boolean} */ on) { const el = /** @type {any} */ (root).get(`#event-rrule-${id}`); el.checked = on; el.fire('change'); },
    pick(/** @type {string} */ id, /** @type {string} */ value) { const el = /** @type {any} */ (root).get(`#event-rrule-${id}`); el.value = value; el.fire('change'); },
    rule: () => getRRuleValues(root, 'event').recurrence_rule,
  };
}

test('#2876: der Schalter schreibt den Wochentag des Starts als ordinales BYDAY', () => {
  const form = nthForm('FREQ=MONTHLY', '2026-01-18');
  form.toggle('nth', true);
  assert.equal(form.rule(), 'FREQ=MONTHLY;BYDAY=3SU');
});

test('#2876: ein Start in der fuenften Woche schlaegt "letzter" vor', () => {
  const form = nthForm('FREQ=MONTHLY', '2026-03-29');
  form.toggle('nth', true);
  assert.equal(form.rule(), 'FREQ=MONTHLY;BYDAY=-1SU');
});

test('#2876: eine gespeicherte Regel steht beim Oeffnen wieder da, beide Schreibweisen', () => {
  for (const rule of ['FREQ=MONTHLY;BYDAY=3SU', 'RRULE:FREQ=MONTHLY;BYDAY=+3SU', 'FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;WKST=SU']) {
    const html = renderRRuleFields('event', rule, { ...EVENT_OPTS, startDate: '2026-02-10' });
    assert.ok(nthOn(html), rule);
    assert.deepEqual(nthSelects(html), ['3', 'SU'], rule);
    assert.equal(kept(rule, EVENT_OPTS), rule, `${rule} geht im Wortlaut zurueck`);
  }
});

test('#2876: Intervall, Anzahl und Ende bleiben neben dem Wochentag stehen', () => {
  for (const rule of ['FREQ=MONTHLY;INTERVAL=3;BYDAY=-1FR;COUNT=4', 'FREQ=MONTHLY;INTERVAL=2;BYDAY=1MO;UNTIL=20270131']) {
    const form = nthForm(rule, '2026-01-05');
    /** @type {any} */ (form.root).get('#event-rrule-interval').value = '5';
    assert.equal(form.rule(), rule.replace(/INTERVAL=\d/, 'INTERVAL=5'));
  }
});

test('#2876: eine fremde Form wird beim Aendern des Intervalls nicht zum Monatstag', () => {
  const form = nthForm('FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3', '2026-01-18');
  /** @type {any} */ (form.root).get('#event-rrule-interval').value = '2';
  assert.equal(form.rule(), 'FREQ=MONTHLY;INTERVAL=2;BYDAY=3SU');
});

test('#2876: eine Regel, die die Auswahl nicht kennt, bleibt unveraendert', () => {
  for (const rule of ['FREQ=MONTHLY;BYDAY=5SU', 'FREQ=MONTHLY;BYDAY=2MO,4MO', 'FREQ=YEARLY;BYMONTH=3;BYDAY=3SU']) {
    assert.ok(!nthOn(renderRRuleFields('event', rule, EVENT_OPTS)), rule);
    assert.equal(kept(rule, EVENT_OPTS), rule);
  }
});

test('#2876: der Vorschlag folgt dem Startdatum, eine eigene Wahl bleibt', () => {
  const follow = nthForm('FREQ=MONTHLY;BYDAY=3SU', '2026-01-18');
  follow.move('2026-02-10');
  assert.equal(follow.rule(), 'FREQ=MONTHLY;BYDAY=2TU');

  const own = nthForm('FREQ=MONTHLY;BYDAY=1MO', '2026-01-18');
  own.move('2026-02-10');
  assert.equal(own.rule(), 'FREQ=MONTHLY;BYDAY=1MO');

  const last = nthForm('FREQ=MONTHLY;BYDAY=-1SU', '2026-03-29');
  last.move('2026-02-22');
  assert.equal(last.rule(), 'FREQ=MONTHLY;BYDAY=-1SU', 'der 22.02. ist auch der letzte');

  const fresh = nthForm(null, '2026-01-18');
  fresh.move('2026-02-10');
  fresh.pick('freq', 'MONTHLY');
  fresh.toggle('nth', true);
  assert.equal(fresh.rule(), 'FREQ=MONTHLY;BYDAY=2TU');
});

test('#2876: "letzter Tag" und "am Wochentag" schliessen sich aus', () => {
  const form = nthForm('FREQ=MONTHLY;BYMONTHDAY=-1', '2026-01-18');
  form.toggle('nth', true);
  assert.equal(form.rule(), 'FREQ=MONTHLY;BYDAY=3SU');
  form.toggle('last-day', true);
  assert.equal(form.rule(), 'FREQ=MONTHLY;BYMONTHDAY=-1');
  assert.equal(/** @type {any} */ (form.root).get('#event-rrule-nth').checked, false);
});

test('#2876: passt der Start nicht zur Wahl, nennt der Hinweis den ersten Termin', () => {
  const form = nthForm('FREQ=MONTHLY;INTERVAL=2', '2026-01-19');
  const hint = () => /** @type {any} */ (form.root).get('#event-rrule-nth-hint');
  form.toggle('nth', true);
  assert.equal(hint().hidden, true, 'der Vorschlag passt zum Start');
  form.pick('nth-weekday', 'SU');
  assert.equal(hint().hidden, false);
  assert.match(hint().textContent, /2026-03-15/, 'Januar ist vorbei, mit Intervall 2 folgt der Maerz');
});

test('#2876: a series with its own zone counts the weekday there, the hint speaks in the dates of the form', () => {
  // 2026-02-16T04:30Z: third Sunday 23:30 in New York, Monday the 16th in the form in Berlin.
  const state = { start: '2026-02-16', rule: '2026-02-15' };
  const root = /** @type {any} */ (eventRoot(renderRRuleFields('event', 'FREQ=MONTHLY', { ...EVENT_OPTS, startDate: state.start, ruleDate: state.rule })));
  const binding = bindRRuleEvents(root, 'event', { expandsFromStart: true, getStartDate: () => state.start, getRuleDate: () => state.rule });
  const rule = () => getRRuleValues(root, 'event').recurrence_rule;
  const hint = root.get('#event-rrule-nth-hint');
  root.get('#event-rrule-nth').checked = true;
  root.get('#event-rrule-nth').fire('change');
  assert.equal(rule(), 'FREQ=MONTHLY;BYDAY=3SU');
  assert.equal(hint.hidden, true);
  Object.assign(state, { start: '2026-02-23', rule: '2026-02-22' });
  binding.refreshStartDate();
  assert.equal(rule(), 'FREQ=MONTHLY;BYDAY=4SU', 'the choice follows in that zone');
  const ordinal = root.get('#event-rrule-nth-ordinal');
  ordinal.value = '1';
  ordinal.fire('change');
  assert.match(hint.textContent, /"startDate":"2026-02-23","firstDate":"2026-03-02"/, 'Sunday 1 March there, Monday the 2nd in the form');
});

test('#2876: die Zusammenfassung nennt den Wochentag', () => {
  assert.equal(describeRRule('FREQ=MONTHLY;BYDAY=3SU'), 'rrule.freqMonthly (rrule.nthSU3)');
  assert.equal(describeRRule('FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1'), 'rrule.freqMonthly (rrule.nthFRlast)');
});

test('#2876: ohne das Angebot (Aufgaben) bleibt eine ordinale Regel unberuehrt', () => {
  const opts = { expandsFromStart: false };
  const rule = 'FREQ=MONTHLY;BYDAY=3SU';
  assert.doesNotMatch(renderRRuleFields('event', rule, opts), /rrule-nth/);
  assert.equal(kept(rule, opts), rule);
});

test('#2876: a form that does not offer the choice (tasks) keeps it when interval or end change', () => {
  const opts = { expandsFromStart: false };
  /** @param {string} rule @param {(form: any) => void} change */
  const after = (rule, change) => {
    const root = /** @type {any} */ (eventRoot(renderRRuleFields('event', rule, opts)));
    change(root);
    return getRRuleValues(root, 'event').recurrence_rule;
  };
  const interval = (/** @type {any} */ root) => { root.get('#event-rrule-interval').value = '2'; };
  assert.equal(after('FREQ=MONTHLY;BYDAY=3SU', interval), 'FREQ=MONTHLY;INTERVAL=2;BYDAY=3SU');
  assert.equal(after('FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3', interval), 'FREQ=MONTHLY;INTERVAL=2;BYDAY=3SU');
  // Another answer to the same question replaces it.
  assert.equal(after('FREQ=MONTHLY;BYDAY=3SU', (root) => { root.get('#event-rrule-freq').value = 'YEARLY'; }), 'FREQ=YEARLY');
  assert.equal(after('FREQ=MONTHLY;BYDAY=3SU', (root) => { root.get('#event-rrule-last-day').checked = true; }), 'FREQ=MONTHLY;BYMONTHDAY=-1');
});

test('das Ende der Serie traegt den geteilten Datumswaehler, kein natives Feld (#442)', () => {
  const html = renderRRuleFields('event', 'FREQ=WEEKLY;UNTIL=20260930', { expandsFromStart: false, allowCount: true });
  assert.match(html, /<yuvomi-datepicker [^>]*id="event-rrule-until"/);
  assert.equal(/<yuvomi-datepicker [^>]*id="event-rrule-until"[^>]*>/.exec(html)?.[0].includes('type="date"'), true);
  assert.equal(html.includes('<input type="date"'), false);
});
