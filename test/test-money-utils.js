/**
 * Modul: Verhalten von public/utils/money.ts
 * Zweck: Die Umschrift eingetippter Zahlen (`toDecimalString`) und die
 *        Cent-Umrechnung, gemessen unter WECHSELNDER Format-Locale.
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-money-utils.js
 *
 * WARUM EINE EIGENE SUITE: money.js haengt an `/i18n.js`, laeuft in Node also nur
 * unter dem Browser-Loader - test-budget-ui.js kann die Datei deshalb nur als TEXT
 * pruefen. Solange die Zusicherungen dieser Datei nur ueber ihre Aufrufer gemessen
 * wurden, war das Ergebnis nicht eindeutig: der Einkauf hat gegen abgeschnittene
 * Zahlen eine ZWEITE Sperre, und die faengt denselben Fall. Gemessen (09.09.2026):
 * mit der Gruppierungspruefung an der falschen Stelle blieben alle Aufrufer-Suiten
 * gruen. Ein Test, der nicht sagen kann, WELCHE Zusicherung ihn gruen haelt, misst
 * die eine von beiden nicht.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatMoney, formatSignedAmount, formatMoneyAxis, currencySymbol, setFallbackCurrency } from '../public/utils/money.ts';
import { toDecimalString, toAmountDecimalString, amountInputToCents, centsToAmountInput, amountToInput, breaksOffAtSeparator, toStoredNumber, amountInputProblem, amountExample, amountPlaceholder, currencyFractionDigits, parseAmountInput, smallestUnitLabel } from '../public/utils/money.ts';
import { parseQuantity } from '../server/services/shopping-import.js';

/**
 * Fuehrt `fn` unter einer anderen Format-Locale aus. Die Locale ist im Browser
 * eine Haushalts-Einstellung; der Browser-Loader liest sie aus
 * `globalThis.__formatLocale` (Standard 'de').
 */
function withFormatLocale(locale, fn) {
  const vorher = globalThis.__formatLocale;
  globalThis.__formatLocale = locale;
  try { fn(); } finally { globalThis.__formatLocale = vorher; }
}

/** Kurzform: eine Eingabe unter einer Locale gegen ihr erwartetes Ergebnis. */
function um(locale, eingabe, erwartet) {
  withFormatLocale(locale, () => {
    assert.equal(toDecimalString(eingabe), erwartet, `${locale}: "${eingabe}"`);
  });
}

test('decimal-keyboard amounts accept comma and point across device/household locales (#2170)', () => {
  for (const locale of ['en-US', 'de', 'nl-BE', 'de-CH', 'ar-EG', 'fa']) {
    withFormatLocale(locale, () => {
      for (const input of ['12,50', '12.50', ' 12,50 ', '12', '0,01', ',50', '.50']) {
        assert.equal(parseAmountInput(input), Number(input.trim().replace(',', '.')), `${locale}: ${input}`);
        assert.equal(amountInputProblem(input, 'EUR', { decimalComma: true }), null, `${locale}: validate ${input}`);
      }
      for (const input of ['12,50 EUR', '12.50oops', '12,50.00', '1,2,3', '1e3', 'Infinity', '1 234,50']) {
        assert.ok(Number.isNaN(parseAmountInput(input)), `${locale}: reject ${input}`);
      }
      assert.equal(parseAmountInput(''), null);
      assert.equal(parseAmountInput(' '), null);
      for (const currency of ['EUR', 'JPY', 'KWD']) {
        for (const amount of [12.5, 1.234, 0.001, 12.5555]) {
          assert.equal(parseAmountInput(amountToInput(amount, currency)), amount, `${locale}/${currency}: edit ${amount}`);
        }
      }
    });
  }
  withFormatLocale('en-US', () => assert.ok(Number.isNaN(parseAmountInput('1,234'))));
  withFormatLocale('de', () => assert.ok(Number.isNaN(parseAmountInput('1.234'))));
});

test('toDecimalString: Ziffern und Trenner kommen aus der eingestellten Region', () => {
  um('de', '12,50', '12.50');
  um('en-US', '12.50', '12.50');
  um('de-CH', '12.50', '12.50');
  // Oestliche Ziffernsysteme: `\d` ist ASCII, eine Tabelle gaebe es hier nicht -
  // die Zuordnung wird aus Intl abgeleitet.
  um('fa', '۱۲٫۵۰', '12.50');
  um('ar-EG', '١٢٫٥٠', '12.50');
  // Ziffern eines ANDEREN Systems werden ebenfalls gelesen - seit v2.66 stehen
  // gespeicherte Mengen in den Ziffern IHRER Region, und wer die Region wechselt,
  // muss seine eigenen Altdaten weiter lesen koennen. Die Zuordnung dafuer kommt
  // aus shared/digits.ts, derselben Datei, die der Server benutzt.
  um('fa', '١٢٫٥٠', '12.50');
  um('de', '١٢٫٥٠', '12.50');
  um('en-US', '۴٫۵', '4.5');
  // Unbekannte Zeichen bleiben stehen, statt still zu verschwinden - ein
  // Tippfehler soll als Tippfehler auffallen.
  um('de', '12,50 EUR', '12.50 EUR');
  um('de', '', '');
});

test('toDecimalString: das ASCII-Komma gilt nur, wo die Region es als Trenner fuehrt', () => {
  // Unter en-US gruppiert das Komma Tausender. Wuerde es pauschal zum Punkt,
  // machte "1,000" die Zahl 1 - um den Faktor tausend daneben, ohne Fehler.
  um('en-US', '1,5', '1,5');
  um('fa', '1,5', '1,5');
  um('de', '1,5', '1.5');
});

test('toDecimalString: eine gruppierte Zahl wird abgewiesen, auch in oestlichen Ziffern', () => {
  // Erkannt wird das MUSTER (drei Ziffern hinter dem Trenner), nicht das blosse
  // Zeichen: "12.50" hat zwei und bleibt eine Dezimalangabe.
  um('de', '1.000', '');
  um('en-US', '1,000', '');
  um('de-CH', "1'000", '');
  um('de', '12.50', '12.50');
  // Der Kern des am 09.09.2026 gemeldeten Befundes: die Pruefung lief auf dem
  // ROHTEXT, und `\d` sieht ٠٠٠ nicht. ar-EG "٢٬٠٠٠" kam unerkannt durch und
  // wurde zu "2٬000" - fuer einen Betrag folgenlos (die Vollpruefung des
  // Aufrufers scheitert am stehen gebliebenen Trenner), aber eine Mengenangabe
  // liest nur den ANFANG und machte daraus die 2.
  um('ar-EG', '٢٬٠٠٠', '');
  um('fa', '۲٬۰۰۰', '');
  // Gegenprobe: dieselben Ziffern OHNE Gruppierung gehen durch.
  um('ar-EG', '٢٠٠٠', '2000');
  um('fa', '۲۰۰۰', '2000');
});

test('toDecimalString: bei Freitext zaehlt nur der fuehrende Zahlenbereich', () => {
  // Ein Betragsfeld enthaelt NUR eine Zahl - dort ist es richtig, den ganzen Wert
  // abzuweisen. Ein Freitext enthaelt eine Zahl und dann noch etwas, und der
  // Aufrufer liest nur den Anfang. Ohne `freeText` wies eine Gruppierung
  // IRGENDWO die ganze Zeile ab: „6 × 1.000 ml" fiel auf die Menge 1 zurueck,
  // obwohl die 6 eindeutig ist und die 1.000 unveraendert stehen bleibt.
  withFormatLocale('de', () => {
    assert.equal(toDecimalString('6 × 1.000 ml'), '', 'ohne freeText weist die Gruppierung im Rest ab');
    assert.equal(toDecimalString('6 × 1.000 ml', { freeText: true }), '6 × 1.000 ml');
  });
  withFormatLocale('en-US', () => {
    assert.equal(toDecimalString('6 × 1,000 ml', { freeText: true }), '6 × 1,000 ml');
    assert.equal(toDecimalString('2 cans à 1,000 ml', { freeText: true }), '2 cans à 1,000 ml');
  });
  // Im FUEHRENDEN Token wird weiter abgewiesen - sonst waere die Option ein
  // Freibrief statt einer Eingrenzung.
  um('de', '1.000 g', '');
  withFormatLocale('de', () => {
    assert.equal(toDecimalString('1.000 g', { freeText: true }), '', 'der fuehrende Token zaehlt weiter');
  });
  withFormatLocale('en-US', () => {
    assert.equal(toDecimalString('1,000 g', { freeText: true }), '');
  });
  withFormatLocale('ar-EG', () => {
    assert.equal(toDecimalString('٢٬٠٠٠ g', { freeText: true }), '', 'auch in oestlichen Ziffern');
    // Der Trenner im REST wird ebenfalls umgeschrieben - die Zuordnung gilt je
    // Zeichen und regionsunabhaengig. Fuer die Aufrufer ist das folgenlos: sie
    // schneiden den Rest aus dem Original (siehe Positionstreue).
    assert.equal(toDecimalString('٦ × ١٬٠٠٠ ml', { freeText: true }), '6 × 1,000 ml');
  });
  // Der Dezimaltrenner im fuehrenden Token bleibt eine Dezimalangabe.
  withFormatLocale('de', () => {
    assert.equal(toDecimalString('1,5 kg', { freeText: true }), '1.5 kg');
  });
});

test('toDecimalString: der Dezimaltrenner wird erst NACH der Gruppierungspruefung ersetzt', () => {
  // Die andere Kante derselben Reihenfolge. Liefe die Pruefung nach dem
  // Ersetzen, waere "1,000" in de laengst ein "1.000" - und in de-DE IST der
  // Punkt das Gruppierungszeichen. Ein gueltiger Betrag von einem Euro floege
  // dann als vermeintlich gruppiert raus.
  um('de', '1,000', '1.000');
  um('en-US', '1.000', '1.000');
  um('fa', '۱٫۰۰۰', '1.000');
});

test('toDecimalString: positionstreu in CODEPOINTS, nicht in UTF-16-Einheiten', () => {
  // ZUGESICHERTE Eigenschaft, kein Zufall: pages/meals.js skaliert nur die
  // fuehrende Zahl eines Freitextes und schneidet den Rest per Offset aus dem
  // ORIGINAL, damit "۲ x ۵۰۰ g" nicht zu "۴ x 500 g" wird. Faellt die
  // Zusicherung, verrutscht dort still der Schnitt.
  //
  // In Codepoints, und ausdruecklich NICHT in `.length`: seit die Umschrift auf
  // fremde Systeme zurueckfaellt, kommen astrale Ziffern vor (40 der 77 Systeme),
  // die zwei UTF-16-Einheiten belegen, waehrend ihr ASCII-Ergebnis eine belegt.
  // Der Test hat hier vorher `.length` verglichen und die Luecke nicht gesehen.
  const proben = [
    '۲ x ۵۰۰ g', '٢٬٥٠ g', '1,5 kg', 'eine Prise', '🍎 2 kg', '1 1/2 Tassen',
    '12,50 EUR', '𞥒 x 500 g', '𑜲𑜵𑜰 g',
  ];
  for (const locale of ['de', 'en-US', 'fa', 'ar-EG', 'de-CH']) {
    withFormatLocale(locale, () => {
      for (const probe of proben) {
        const ergebnis = toDecimalString(probe);
        // Leer heisst abgewiesen - dann gibt es keinen Offset zu halten.
        if (ergebnis === '') continue;
        assert.equal([...ergebnis].length, [...probe.trim()].length,
          `${locale}: "${probe}" -> "${ergebnis}"`);
      }
    });
  }
  // Die Gegenprobe zur Formulierung: in UTF-16 stimmt es bei einer astralen
  // Ziffer eben NICHT, und das ist der Grund fuer die Codepoint-Zaehlung.
  withFormatLocale('de', () => {
    assert.notEqual(toDecimalString('𞥒 kg').length, '𞥒 kg'.length);
  });
});

test('shopping prices accepted with a keyboard comma retain their cents (#2170)', () => {
  withFormatLocale('en-US', () => {
    for (const [text, cents] of [['1,99', 199], ['1.99', 199], [',99', 99], ['0,00', 0]]) {
      assert.equal(amountInputProblem(text, 'EUR', { decimalComma: true, sign: 'nonNegative' }), null);
      assert.equal(amountInputToCents(text, 'EUR'), cents, `${text}: an accepted price must not become null`);
    }
    for (const text of ['1,000', '1,99oops', '1,99.00', '']) assert.equal(amountInputToCents(text, 'EUR'), null);
  });
});

test('comma-aware decimal strings preserve exact digits and precision (#2170)', () => {
  withFormatLocale('en-US', () => {
    assert.equal(toAmountDecimalString('12,50'), '12.50');
    assert.equal(toAmountDecimalString('90071992547409,91'), '90071992547409.91');
    assert.equal(toAmountDecimalString('12,5000'), '12.5000');
    assert.equal(amountInputProblem('12,5000', 'EUR', { decimalComma: true }), 'precision');
    assert.equal(toAmountDecimalString('1,000'), '', 'grouping remains rejected');
  });
});

test('amountInputToCents: Rundreise durch die Region, gruppierte Eingabe abgelehnt', () => {
  withFormatLocale('de', () => {
    assert.equal(amountInputToCents('2,50', 'EUR'), 250);
    assert.equal(amountInputToCents('1,000', 'EUR'), 100, '"1,000" ist in de EIN Euro');
    assert.equal(amountInputToCents('1.000', 'EUR'), null, '"1.000" ist in de gruppiert');
    assert.equal(amountInputToCents('1300', 'JPY'), 1300, 'JPY hat keine Nachkommastellen');
    assert.equal(centsToAmountInput(250, 'EUR'), '2,50');
  });
  withFormatLocale('en-US', () => {
    assert.equal(amountInputToCents('2.50', 'EUR'), 250);
    assert.equal(amountInputToCents('1,000', 'EUR'), null, '"1,000" ist in en-US gruppiert');
    assert.equal(amountInputToCents('1.000', 'EUR'), 100);
    assert.equal(centsToAmountInput(250, 'EUR'), '2.50');
  });
  withFormatLocale('ar-EG', () => {
    assert.equal(amountInputToCents('١٢٫٥٠', 'EUR'), 1250, 'oestliche Ziffern muessen ankommen');
    assert.equal(amountInputToCents('٢٬٠٠٠', 'EUR'), null, 'gruppiert, auch in oestlichen Ziffern');
  });
});

test('centsToAmountInput: der ausgegebene Wert kommt wieder herein', () => {
  // Ohne useGrouping:false schriebe das Feld "1.234,56" - und genau das weist
  // toDecimalString beim naechsten Speichern ab.
  for (const locale of ['de', 'en-US', 'fa', 'ar-EG', 'de-CH']) {
    withFormatLocale(locale, () => {
      for (const cents of [0, 1, 250, 123456, 100000]) {
        const feld = centsToAmountInput(cents, 'EUR');
        assert.equal(amountInputToCents(feld, 'EUR'), cents,
          `${locale}: ${cents} -> "${feld}" -> ${amountInputToCents(feld, 'EUR')}`);
      }
    });
  }
});

test('breaksOffAtSeparator: nur echte Trennzeichen zaehlen, kein Multiplikator', () => {
  // Die Regel war erst „irgendein Zeichen zwischen zwei Ziffern, das kein
  // Leerraum ist". Das traf auch „2x500 g" - und ein `x` ist kein Trenner: nach
  // ihm ist die 2 vollstaendig gelesen. Beide Freitext-Aufrufer fielen dadurch auf
  // ihren Standard zurueck, statt die Multiplikator-Schreibweise zu lesen.
  //
  // Die Zeichenmenge kommt aus REGION_CODES, ist also gemessen und nicht geraten:
  // sie waechst mit, wenn eine Region dazukommt.
  for (const rest of [',5 kg', '.5 kg', "'000 g", '٫٥ kg', '٬٠٠٠ g']) {
    assert.equal(breaksOffAtSeparator(rest), true, `"${rest}" bricht im Trenner ab`);
  }
  for (const rest of ['x500 g', '×500 ml', '*500 g', ' x 500 g', 'er-Pack', ' kg', '', 'x', ',', ' 5 g', '× 1 l']) {
    assert.equal(breaksOffAtSeparator(rest), false, `"${rest}" ist kein Abbruch im Trenner`);
  }
  // Ein Whitespace-Gruppierungstrenner (fr nutzt U+202F) zaehlt bewusst NICHT:
  // ein Leerzeichen trennt im Freitext zwei Angaben. Die echte Gruppierung dahinter
  // faengt die Musterpruefung in toDecimalString.
  assert.equal(breaksOffAtSeparator('\u202F000 g'), false);
});

test('toStoredNumber: Ziffern UND Trenner der Region, von beiden Seiten lesbar', () => {
  // Der geschriebene Wert wird gespeichert und spaeter von zwei Stellen wieder
  // gelesen: hier und von `parseQuantity` auf dem Server. Bis v2.65 stand er
  // deshalb in ASCII-Ziffern - der Server konnte nichts anderes. Seit der Server
  // dieselbe Umschrift benutzt (shared/digits.ts), gibt es den Grund nicht mehr,
  // und eine skalierte Zutat mischt unter fa nicht laenger zwei Schriften.
  //
  // Gemessen wird gegen den ECHTEN parseQuantity, nicht gegen einen Nachbau
  // seiner Regex: der Nachbau, der hier stand, haette diese Aenderung fuer
  // unlesbar erklaert, obwohl der Server sie laengst liest.
  for (const locale of ['de', 'en-US', 'fa', 'ar-EG', 'fr', 'de-CH', 'bn']) {
    withFormatLocale(locale, () => {
      for (const wert of [2000, 4.5, 0.25, 1]) {
        const text = toStoredNumber(wert);
        assert.equal(parseQuantity(`${text} kg`)?.amount, wert,
          `${locale}: "${text}" ist fuer den Server unlesbar`);
        assert.equal(Number(toDecimalString(text)), wert, `${locale}: Rundreise im Client fuer ${wert}`);
      }
    });
  }

  // Und ueber einen REGIONSWECHSEL hinweg: ein unter fa gespeicherter Wert muss
  // unter de weiter lesbar sein, sonst haette diese Aenderung Altdaten erzeugt,
  // die die eigene Oberflaeche nicht mehr versteht.
  let unterFa;
  withFormatLocale('fa', () => { unterFa = toStoredNumber(4.5); });
  for (const locale of ['de', 'en-US', 'ar-EG']) {
    withFormatLocale(locale, () => {
      assert.equal(Number(toDecimalString(unterFa)), 4.5, `${locale} liest den fa-Wert "${unterFa}" nicht`);
    });
  }
  // Trenner UND Ziffern folgen jetzt der Region - die frueher noetige Ausnahme
  // fuer fa/ar-EG/ar-SA (dort stand `0.5` statt `0٫5`, weil ihr `٫` fuer den
  // Server unlesbar war) ist mit der geteilten Umschrift entfallen.
  withFormatLocale('de', () => { assert.equal(toStoredNumber(4.5), '4,5'); });
  withFormatLocale('fr', () => { assert.equal(toStoredNumber(4.5), '4,5'); });
  withFormatLocale('en-US', () => { assert.equal(toStoredNumber(4.5), '4.5'); });
  withFormatLocale('fa', () => { assert.equal(toStoredNumber(0.5), '۰٫۵'); });
  withFormatLocale('ar-EG', () => { assert.equal(toStoredNumber(0.5), '٠٫٥'); });
  withFormatLocale('fa', () => { assert.equal(toStoredNumber(2000), '۲۰۰۰'); });
  // Ohne Gruppierung, sonst laese toDecimalString den Wert nicht wieder ein.
  withFormatLocale('de', () => { assert.equal(toStoredNumber(2000), '2000'); });
});

test('amountInputProblem: der Grund, warum ein Betrag nicht speicherbar ist (#1607)', () => {
  const grund = (locale, eingabe, currency, optionen) => {
    let ergebnis;
    withFormatLocale(locale, () => { ergebnis = amountInputProblem(eingabe, currency, optionen); });
    return ergebnis;
  };
  // Gueltig - und ein leeres Feld hat keinen Grund, das ist Sache des Pflichtfelds.
  assert.equal(grund('de', '12,50', 'EUR'), null);
  assert.equal(grund('ko-KR', '10000', 'KRW'), null);
  assert.equal(grund('ar-EG', '١٢٫٥٠', 'EUR'), null);
  assert.equal(grund('de', '', 'EUR'), null);
  assert.equal(grund('de', '   ', 'EUR'), null);
  // ... ausser der Speicherweg verlangt einen Betrag: `required` des Browsers
  // nimmt ein Feld aus Leerzeichen an, der Server bekaeme einen leeren Text.
  assert.equal(grund('de', '   ', 'EUR', { required: true }), 'notPositive');
  assert.equal(grund('de', '', 'EUR', { required: true }), 'notPositive');
  assert.equal(grund('de', '12,50', 'EUR', { required: true }), null);

  // Gruppierung: die uebliche Schreibweise fuer zehntausend, je Region.
  assert.equal(grund('ko-KR', '10,000', 'KRW'), 'grouped');
  assert.equal(grund('en-US', '10,000', 'USD'), 'grouped');
  assert.equal(grund('de-DE', '10.000', 'EUR'), 'grouped');
  assert.equal(grund('de-DE', '1.000,50', 'EUR'), 'grouped');
  assert.equal(grund('fr-FR', '10 000', 'EUR'), 'grouped');

  assert.equal(grund('de', 'abc', 'EUR'), 'invalid');
  assert.equal(grund('de', '12,', 'EUR'), 'invalid');
  assert.equal(grund('de', '1e3', 'EUR'), 'invalid');
  assert.equal(grund('de', '0', 'EUR'), 'notPositive');
  assert.equal(grund('de', '0,00', 'EUR'), 'notPositive');
  assert.equal(grund('de', '-5', 'EUR'), 'notPositive');

  // Die Stellen zaehlen am TEXT: "10.000" ist unter ko-KR die Zahl 10 und passt
  // als Zahl ins Raster von KRW - der Server liest aber den Text.
  assert.equal(grund('ko-KR', '10.000', 'KRW'), 'precision');
  assert.equal(grund('de-DE', '10,000', 'KRW'), 'precision');
  assert.equal(grund('de-DE', '12,500', 'EUR'), 'precision');
  assert.equal(grund('de-DE', '12,5', 'JPY'), 'precision');
  assert.equal(grund('de-DE', '12,345', 'KWD'), null);

  // Bestandsschutz wie amountIsSavable: unangetastet bleibt speicherbar, aber
  // nicht mit MEHR Stellen als vorher.
  assert.equal(grund('en-US', '12.50', 'JPY', { original: '12.50' }), null);
  assert.equal(grund('en-US', '12.5', 'JPY', { original: '12.50' }), null);
  assert.equal(grund('en-US', '12.51', 'JPY', { original: '12.50' }), 'precision');
  assert.equal(grund('en-US', '10000.0', 'KRW', { original: '10000' }), 'precision');
  // ... und nicht ueber einen Waehrungswechsel hinweg: wer von EUR auf JPY
  // umstellt, hat das Raster gewechselt (wie bei amountIsSavable).
  assert.equal(grund('en-US', '12.50', 'JPY', { original: '12.50', originalCurrency: 'JPY' }), null);
  assert.equal(grund('en-US', '12.50', 'JPY', { original: '12.50', originalCurrency: 'EUR' }), 'precision');

  // `digits`: die Stellen, die der Server fuehrt, ersetzen die der Waehrung
  // (exakte Anteile einer Umrechnung nach HUF, #2810). Ohne Option bleibt HUF
  // beim CLDR (0 Stellen).
  assert.equal(grund('de', '1790,74', 'HUF'), 'precision');
  assert.equal(grund('de', '1790,74', 'HUF', { digits: 2 }), null);
  assert.equal(grund('de', '1790,745', 'HUF', { digits: 2 }), 'precision');
  assert.equal(grund('de', '12,50', 'EUR', { digits: 0 }), 'precision');
  assert.equal(grund('de', '1790,74', 'HUF', { digits: null }), 'precision');
});

test('amountPlaceholder: `digits` ersetzt die Stellen der Waehrung', () => {
  withFormatLocale('de', () => {
    assert.equal(amountPlaceholder('HUF'), '0');
    assert.equal(amountPlaceholder('HUF', { digits: 2 }), '0,00');
    assert.equal(amountPlaceholder('EUR', { digits: null }), '0,00');
  });
});

test('formatMoney: `digits` ersetzt die Stellen der Waehrung, ohne Option bleibt der CLDR', () => {
  withFormatLocale('de', () => {
    const plain = (/** @type {string} */ text) => text.replace(/\s/g, ' ');
    assert.equal(plain(formatMoney(3581.47, 'HUF')), '3.581 HUF');
    assert.equal(plain(formatMoney(3581.47, 'HUF', { digits: 2 })), '3.581,47 HUF');
    assert.equal(plain(formatMoney(3581.47, 'HUF', { digits: null })), '3.581 HUF');
    assert.equal(plain(formatMoney(12.5, 'EUR')), '12,50 €');
    assert.equal(plain(formatMoney(12.5, 'EUR', { digits: 2 })), '12,50 €');
  });
});

// "Jeder Speicherweg der Aufteilung verlangt einen Betrag" misst seit Phase 4
// (Geteilte Ausgaben PR 3) test-split-amount-input.js am Speichern selbst.

test('amountInputProblem ist nie nachsichtiger als der Server', async () => {
  // Der Server zaehlt mit seiner ISO-Tabelle, das Frontend mit Intl (CLDR). Wo
  // beide auseinandergehen, muss das Frontend das STRENGERE sein - sonst kaeme
  // die englische Serverantwort zurueck, die diese Pruefung ersetzen soll.
  const { parseMoneyToMinor } = await import('../server/services/split-expenses.js');
  const { CURRENCY_CODES } = await import('../public/shared/currency-codes.ts');
  assert.ok(CURRENCY_CODES.length > 20);
  for (const code of CURRENCY_CODES) {
    const stellen = currencyFractionDigits(code);
    const betrag = stellen ? `1.${'1'.repeat(stellen)}` : '1';
    withFormatLocale('en-US', () => assert.equal(amountInputProblem(betrag, code), null, code));
    assert.doesNotThrow(() => parseMoneyToMinor(betrag, code), `${code}: ${betrag}`);
  }
});

test('amountExample: Schreibweise der Region, Stellen der Waehrung, keine Gruppierung', () => {
  const beispiel = (locale, currency) => {
    let text;
    withFormatLocale(locale, () => { text = amountExample(currency); });
    return text;
  };
  assert.equal(beispiel('de-DE', 'EUR'), '1250,00');
  assert.equal(beispiel('en-US', 'USD'), '1250.00');
  assert.equal(beispiel('ko-KR', 'KRW'), '1250');
  // Was als Beispiel dasteht, muss die Pruefung auch annehmen.
  for (const [locale, currency] of [['de-DE', 'EUR'], ['ko-KR', 'KRW'], ['fa', 'EUR'], ['ar-EG', 'KWD'], ['fr-FR', 'EUR']]) {
    withFormatLocale(locale, () => assert.equal(amountInputProblem(amountExample(currency), currency), null, `${locale}/${currency}`));
  }
});

test('amountToInput: ein Dezimalbetrag des Servers steht im Feld in der Schreibweise der Region', () => {
  // Der Server liefert Geld als Punkt-Dezimaltext ("12.50"). Im Feld muss er so
  // stehen, wie der Platzhalter daneben es vormacht - und so, dass
  // toDecimalString ihn wieder liest.
  withFormatLocale('de', () => {
    assert.equal(amountToInput('12.50', 'EUR'), '12,50');
    assert.equal(amountToInput(12.5, 'EUR'), '12,50', 'eine Zahl wird auf die Stellen der Waehrung aufgefuellt');
    assert.equal(amountToInput('1234.50', 'EUR'), '1234,50', 'ohne Gruppierung');
    assert.equal(amountToInput('1300', 'JPY'), '1300');
    assert.equal(amountToInput('12.500', 'KWD'), '12,500');
  });
  withFormatLocale('en-US', () => assert.equal(amountToInput('12.50', 'EUR'), '12.50'));
  withFormatLocale('de-CH', () => assert.equal(amountToInput('12.50', 'CHF'), '12.50'));
  withFormatLocale('fa', () => assert.equal(amountToInput('12.50', 'EUR'), '۱۲٫۵۰'));
});

test('amountToInput: leer bleibt leer, Unsinn bleibt stehen, nichts wird gerundet', () => {
  withFormatLocale('de', () => {
    assert.equal(amountToInput('', 'EUR'), '');
    assert.equal(amountToInput(null, 'EUR'), '');
    assert.equal(amountToInput(undefined, 'EUR'), '');
    assert.equal(amountToInput('abc', 'EUR'), 'abc', 'ein Feld zeigt nie NaN');
    // Bestandswert neben dem Raster: er erscheint, wie er gespeichert ist.
    assert.equal(amountToInput('12.5', 'JPY'), '12,5');
    assert.equal(amountToInput(12.345, 'EUR'), '12,345');
    assert.equal(amountToInput('131072.02', 'EUR'), '131072,02');
  });
});

test('amountToInput: der ausgegebene Wert kommt wieder herein, in jeder Region', () => {
  // Der Hin- und Rueckweg ist der ganze Zweck. KWD unter de ist der Fall, in dem
  // der unformatierte Serverwert NICHT zurueckkam: "12.500" liest de als
  // Tausendergruppierung, toDecimalString weist ihn ab.
  for (const locale of ['de', 'de-CH', 'en-US', 'fr', 'sv', 'fa', 'ar-EG', 'ko-KR', 'hi']) {
    withFormatLocale(locale, () => {
      for (const [betrag, currency] of [['12.50', 'EUR'], ['0.05', 'EUR'], ['1234567.89', 'EUR'], ['1300', 'JPY'], ['12.500', 'KWD'], ['1.000', 'KWD']]) {
        const feld = amountToInput(betrag, currency);
        assert.equal(toDecimalString(feld), betrag, `${locale}: ${betrag} ${currency} -> "${feld}"`);
        assert.equal(amountInputProblem(feld, currency), null, `${locale}: "${feld}" ist speicherbar`);
      }
    });
  }
  withFormatLocale('de', () => {
    assert.equal(toDecimalString('12.500'), '', 'Gegenprobe: der rohe Serverwert kaeme unter de nicht zurueck');
  });
});

test('amountToInput: der Dezimaltext des Servers geht nicht durch ein Gleitkomma', () => {
  // Der Server rechnet in ganzen Einheiten bis Number.MAX_SAFE_INTEGER und gibt
  // sie als Dezimaltext zurueck. Als Zahl passt so ein Betrag nicht mehr:
  // Number('90071992547409.91') ist 90071992547409.9, im Feld stand ",90", und
  // unveraendert speichern zog einen Cent ab.
  withFormatLocale('de', () => {
    assert.equal(amountToInput('90071992547409.91', 'EUR'), '90071992547409,91');
    assert.equal(amountToInput('90071992547409.93', 'EUR'), '90071992547409,93');
    assert.equal(amountToInput('9007199254740.991', 'KWD'), '9007199254740,991');
    assert.equal(amountToInput('9007199254740991', 'JPY'), '9007199254740991');
    assert.equal(amountToInput('12.5', 'EUR'), '12,50', 'aufgefuellt wird weiter');
    assert.equal(amountToInput('12.500', 'EUR'), '12,500', 'und nichts abgeschnitten');
    assert.equal(amountToInput('-3.50', 'EUR'), '-3,50');
    assert.equal(amountToInput(1e21, 'EUR'), '1000000000000000000000,00', 'Exponentenschreibweise laeuft ueber Intl');
  });
  for (const locale of ['de', 'en-US', 'fr', 'fa', 'ar-EG', 'hi']) {
    withFormatLocale(locale, () => {
      for (const [betrag, currency] of [['90071992547409.91', 'EUR'], ['9007199254740.991', 'KWD'], ['9007199254740991', 'JPY']]) {
        assert.equal(toDecimalString(amountToInput(betrag, currency)), betrag, `${locale}: ${betrag} ${currency}`);
      }
    });
  }
  withFormatLocale('fa', () => assert.equal(amountToInput('90071992547409.91', 'EUR'), '۹۰۰۷۱۹۹۲۵۴۷۴۰۹٫۹۱'));
});

// Critique R19: Vergleiche auf Geld erst nach dem Runden auf die Waehrung.
test('roundToCurrency: Float-Rest wird 0, -0 wird 0, die Nachkommastellen folgen der Waehrung', async () => {
  const { roundToCurrency } = await import('../public/utils/money.ts');
  assert.equal(roundToCurrency(300.30 - 300.20 - 0.10, 'EUR'), 0);
  assert.ok(Object.is(roundToCurrency(-0.0000001, 'EUR'), 0), '-0 bleibt als Vorzeichen stehen');
  assert.equal(roundToCurrency(1700.10 - 1700.00, 'EUR'), 0.1);
  assert.equal(roundToCurrency(12.4, 'JPY'), 12);
  assert.equal(roundToCurrency(1.23456, 'KWD'), 1.235);
});

// R21 S9b (Critique a4) "200 statt 200,00", seit R23 im TEXTfeld: der Bestand
// steht in den Stellen der Waehrung und in der Schreibweise der Region. Nur
// aufgefuellt, nie gerundet - ein Wert neben dem Raster bleibt, wie er ist.
test('amountToInput fuellt auf die Stellen der Waehrung auf und rundet nie', () => {
  withFormatLocale('de', () => {
    assert.equal(amountToInput(200, 'EUR'), '200,00');
    assert.equal(amountToInput('38.5', 'EUR'), '38,50');
    assert.equal(amountToInput(0, 'EUR'), '0,00');
    assert.equal(amountToInput('12.555', 'EUR'), '12,555', 'mehr Stellen als die Waehrung: unveraendert');
    assert.equal(amountToInput(1300, 'JPY'), '1300');
    assert.equal(amountToInput(12.5, 'JPY'), '12,5', 'neben dem Raster: nicht gerundet');
    assert.equal(amountToInput('1.5', 'KWD'), '1,500');
    assert.equal(amountToInput(-250, 'EUR'), '-250,00', 'ein negativer Startsaldo bleibt negativ');
    assert.equal(amountToInput('', 'EUR'), '');
    assert.equal(amountToInput(null, 'EUR'), '');
  });
  withFormatLocale('en-US', () => assert.equal(amountToInput(1200, 'USD'), '1200.00', 'ohne Gruppierung - sonst liest es toDecimalString nicht wieder'));
});

// Critique R23 P1 (D1): ein `type="number"`-Feld las "1.200" unter de still als
// 1,2. Das Textfeld liest ueber toDecimalString: gruppiert ist abgewiesen,
// nie umgedeutet.
test('parseAmountInput liest den Text eines Betragsfeldes, nie still gruppiert', () => {
  withFormatLocale('de', () => {
    assert.equal(parseAmountInput('1200'), 1200);
    assert.equal(parseAmountInput('1200,50'), 1200.5);
    assert.ok(Number.isNaN(parseAmountInput('1.200')), '"1.200" ist unter de gruppiert, nicht 1,2');
    assert.ok(Number.isNaN(parseAmountInput('1.234,56')));
    assert.ok(Number.isNaN(parseAmountInput('abc')));
    assert.equal(parseAmountInput(''), null);
    assert.equal(parseAmountInput('  '), null);
    assert.equal(parseAmountInput('-50,25'), -50.25);
    assert.equal(parseAmountInput('\u221250,25'), -50.25, 'das typografische Minus der Anzeige (sv, fi) gilt');
  });
  withFormatLocale('en-US', () => {
    assert.equal(parseAmountInput('1.20'), 1.2);
    assert.ok(Number.isNaN(parseAmountInput('1,200')));
  });
  withFormatLocale('fa', () => assert.equal(parseAmountInput('۱۲٫۵۰'), 12.5));
});

test('amountInputProblem: Vorzeichen je Feld (sign)', () => {
  const grund = (eingabe, sign) => {
    let out;
    withFormatLocale('de', () => { out = amountInputProblem(eingabe, 'EUR', { sign }); });
    return out;
  };
  // positive (Standard): eine Buchung, ein Darlehen, ein Plan
  assert.equal(grund('0', undefined), 'notPositive');
  assert.equal(grund('-5', undefined), 'notPositive');
  // nonNegative: Kreditrahmen, Abo (Gratis-Tarif), Kaufpreis, Zuschlag
  assert.equal(grund('0', 'nonNegative'), null);
  assert.equal(grund('0,00', 'nonNegative'), null);
  assert.equal(grund('-5', 'nonNegative'), 'invalid', 'ein Minus gehoert dort nicht hin');
  assert.equal(grund('-0', 'nonNegative'), 'invalid');
  assert.equal(grund('1.200', 'nonNegative'), 'grouped');
  // any: Startsaldo eines Kontos
  assert.equal(grund('-250,50', 'any'), null);
  assert.equal(grund('0', 'any'), null);
  assert.equal(grund('-250,505', 'any'), 'precision');
  assert.equal(grund('-1.200', 'any'), 'grouped');
});

// Critique R23 P1: die Meldung "nur in Schritten von 0.01" stand unter de neben
// dem Platzhalter "0,00" - die kleinste Einheit folgt jetzt der Region.
test('smallestUnitLabel schreibt die kleinste Einheit in der Schreibweise der Region', () => {
  withFormatLocale('de', () => {
    assert.equal(smallestUnitLabel('EUR'), '0,01');
    assert.equal(smallestUnitLabel('JPY'), '1');
    assert.equal(smallestUnitLabel('KWD'), '0,001');
  });
  withFormatLocale('en-US', () => assert.equal(smallestUnitLabel('EUR'), '0.01'));
  withFormatLocale('ar-EG', () => assert.equal(smallestUnitLabel('EUR'), '٠٫٠١'));
});

// #2302 (Security-Befund): ein Budget-Konto nahm bis dahin einen freien Text bis
// 8 Zeichen als Waehrung an. "XYZ1" liess Intl.NumberFormat werfen, und die
// Budget-Seite renderte fuer den ganzen Haushalt nicht mehr. Die Formatierer
// fallen auf die Haushaltswaehrung zurueck, statt zu werfen.
test('ein unbrauchbarer Waehrungscode faellt auf die Haushaltswaehrung zurueck', () => {
  setFallbackCurrency('CHF');
  try {
    for (const bad of ['XYZ1', '', undefined, 'eu ro']) {
      assert.equal(formatMoney(5, bad), formatMoney(5, 'CHF'), `formatMoney(${bad})`);
      assert.equal(formatSignedAmount(-5, { currency: bad, role: 'flow' }).text, formatSignedAmount(-5, { currency: 'CHF', role: 'flow' }).text);
      assert.equal(formatMoneyAxis(5, bad), formatMoneyAxis(5, 'CHF'));
      assert.equal(currencySymbol(bad), currencySymbol('CHF'));
    }
    assert.equal(formatMoney(5, 'USD'), formatMoney(5, 'USD'), 'ein gueltiger Code bleibt');
    assert.equal(currencySymbol('XYZ'), 'XYZ', 'wohlgeformt, aber ohne Zeichen: der Code selbst');
    assert.notEqual(formatMoney(5, 'USD'), formatMoney(5, 'CHF'));
  } finally {
    setFallbackCurrency('EUR');
  }
});

// Drei eigene Formatierer bedeuteten vier Vorzeichenkonventionen: dieselbe Zahl stand in zwei Reitern verschieden da.
// Wer einen Betrag zeichnet, waehlt eine Rolle; ein unbekannter Rollenname ist ein Typfehler (MoneyRole).
test('formatSignedAmount: die Rolle bestimmt Vorzeichen, Ton und Klasse gemeinsam', () => {
  const as = (/** @type {number} */ amount, /** @type {Parameters<typeof formatSignedAmount>[1]} */ options) => {
    const { text, tone, className } = formatSignedAmount(amount, { currency: 'EUR', block: 'b', ...options });
    assert.equal(className, `b--${tone}`);
    return [text.replace(/[^+\-\u22120-9,]/g, '').replace('\u2212', '-'), tone];
  };
  assert.deepEqual([5, -5, 0].map((n) => as(n, { role: 'flow' })), [['+5,00', 'positive'], ['-5,00', 'negative'], ['0,00', 'neutral']], 'Bewegung: immer mit Vorzeichen, ausser null');
  assert.deepEqual([5, -5].map((n) => as(n, { role: 'balance' })), [['5,00', 'positive'], ['-5,00', 'negative']], 'Stand: nur das Minus');
  assert.deepEqual([5, -5].map((n) => as(n, { role: 'total' })), [['5,00', 'neutral'], ['5,00', 'neutral']], 'Summe: die Richtung steht im Label');
  assert.deepEqual(as(-5, { role: 'total', tone: 'negative' }), ['5,00', 'negative']);
  assert.deepEqual(as(-5, { role: 'plain', tone: 'negative' }), ['5,00', 'neutral'], 'schlicht: nie ein Ton');
});

// 131072.02 * 100 ist als Gleitkomma 13107201.999999998: gezaehlt werden die Stellen am Text.
test('amountInputProblem: die Stellen zaehlen am Text, nicht an einer Toleranz', () => {
  for (const good of ['131072,02', '1,10', '0,29', '99999999,99']) assert.equal(amountInputProblem(good, 'EUR'), null, good);
  assert.equal(amountInputProblem('0,000000000001', 'EUR'), 'precision');
  assert.equal(amountInputProblem('131072,020000001', 'EUR'), 'precision', 'naeher am Raster als jede Toleranz');
});
