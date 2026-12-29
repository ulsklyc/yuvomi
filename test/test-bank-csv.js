/**
 * Test: reading a bank export (#1000), public/utils/bank-csv.ts
 * Run: node --test test/test-bank-csv.js
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeBytes, detectDelimiter, readTable, parseAmount, parseDate, guessDateFormat, guessDecimal,
  guessMapping, mapRows, missingChoices, mappingFile, readMappingFile, EXPORT_HEADER, headerKey, assignColumn, readFile,
  loadedMapping, chooseNotation,
} from '../public/utils/bank-csv.ts';

const none = () => null;
/** What the file tells, and the amount column the person picks. */
const picked = (/** @type {any} */ table, amount = 2) => assignColumn(table, guessMapping(table), 'amount', amount);
const read = (/** @type {string} */ text, patch = {}) => {
  const table = readTable(text);
  return mapRows(table, { ...picked(table), ...patch }, none, 'EUR');
};

test('UTF-8 with and without BOM, and Windows-1252', () => {
  assert.equal(decodeBytes(new Uint8Array([0xef, 0xbb, 0xbf, 0x4d, 0xc3, 0xbc])), 'Mü');
  assert.equal(decodeBytes(new Uint8Array([0x4d, 0xfc, 0x6c, 0x6c, 0x20, 0x80])), 'Müll €');
});

test('separators ; , and tab are told apart, decimal commas included', () => {
  assert.equal(detectDelimiter('a;b;c\n1,50;x, y;2\n3,00;z;4\n'), ';');
  assert.equal(detectDelimiter('a,b,c\n1.50,x; y,2\n'), ',');
  assert.equal(detectDelimiter('a\tb\n1,5\tx\n'), '\t');
});

test('lines above the header are passed over, and line numbers are those of the file', () => {
  const table = readTable('Account;DE00\n\nDate;Text;Amount\n01.02.2026;a;-1,00\n');
  assert.deepEqual(table.header, ['Date', 'Text', 'Amount']);
  assert.equal(table.records[0].line, 4);
});

test('a quoted field keeps separators, doubled quotes and line breaks', () => {
  const table = readTable('Date;Text;Amount\n2026-01-02;"Rent; flat\nsecond ""floor""";-1,00\n2026-01-03;b;2,00\n');
  assert.equal(table.records[0].cells[1], 'Rent; flat\nsecond "floor"');
  assert.equal(table.records[1].line, 4);
  const { rows } = mapRows(table, picked(table), none, 'EUR');
  assert.equal(rows[0].title, 'Rent; flat second "floor"');
});

test('one broken line costs that line only: a stray comma, a quote that never closes', () => {
  const stray = read('Date,Text,Amount\n2026-01-01,a,1.00\n2026-01-02,b, c,2.00\n2026-01-03,d,3.00\n', { title: 1, amount: 2, decimal: '.', identity: [1] });
  assert.deepEqual(stray.rows.map((r) => r.title), ['a', 'd']);
  assert.deepEqual(stray.failed.map((f) => [f.line, f.problem]), [[3, 'columns']]);
  const open = read('Date;Text;Amount\n2026-01-01;"a;1,00\n2026-01-02;b;2,00\n2026-01-03;c;3,00\n', { title: 1, amount: 2, decimal: ',', identity: [1] });
  assert.deepEqual(open.rows.map((r) => r.title), ['"a', 'b', 'c']);
  // A later quote inside a text does not close it either.
  const later = read('Date;Text;Amount\n2026-01-01;"a;1,00\n2026-01-02;say "hi" now;2,00\n', { title: 1, amount: 2, decimal: ',', identity: [1] });
  assert.deepEqual(later.rows.map((r) => r.title), ['"a', 'say "hi" now']);
});

test('amounts in integer cents, with thousands separators and every way of signing', () => {
  for (const [raw, decimal, cents] of /** @type {[string, any, number][]} */ ([
    ['1.234,56', ',', 123456], ['1,234.56', '.', 123456], ['1 234,5', ',', 123450], ["1'234.05", '.', 123405],
    ['-12,30', ',', -1230], ['12,30-', ',', -1230], ['(12.30)', '.', -1230], ['−4,00', ',', -400],
    ['+0,07', ',', 7], ['€ -5,00', ',', -500], ['-$5.00', '.', -500], ['5,00 EUR', ',', 500], ['1.000', ',', 100000],
    ['4,1000', ',', 410],
  ])) assert.equal(parseAmount(raw, decimal), cents, `${raw} with ${decimal}`);
  for (const [raw, decimal] of /** @type {[string, any][]} */ ([['12.50', ','], ['1.23,4', ','], ['abc', ','], ['', ','], ['1-2', '.'], ['1,234', ',']])) {
    assert.equal(parseAmount(raw, decimal), null, `${raw} with ${decimal}`);
  }
});

test('the decimal separator is taken from the values or asked', () => {
  assert.equal(guessDecimal(['1.234,56', '2,00']), ',');
  assert.equal(guessDecimal(['1,234.56']), '.');
  assert.equal(guessDecimal(['1.234.567']), ',');
  assert.equal(guessDecimal(['12', '7']), '.');
  assert.equal(guessDecimal(['1.234']), null);
  assert.equal(guessDecimal(['1,50', '1.50']), null);
});

test('day-first and ISO dates; an ambiguous format is not guessed', () => {
  assert.equal(parseDate('03.04.2026', 'dmy'), '2026-04-03');
  assert.equal(parseDate('03/04/26', 'mdy'), '2026-03-04');
  assert.equal(parseDate('2026-04-03 12:00', 'iso'), '2026-04-03');
  assert.equal(parseDate('31.02.2026', 'dmy'), null);
  assert.equal(guessDateFormat(['13.01.2026', '02.01.2026']), 'dmy');
  assert.equal(guessDateFormat(['01/13/2026']), 'mdy');
  assert.equal(guessDateFormat(['2026-01-02']), 'iso');
  assert.equal(guessDateFormat(['03.04.2026', '05.06.2026']), null);
  const table = readTable('Date;Text;Amount\n03.04.2026;shop;-1,00\n');
  assert.deepEqual(missingChoices(picked(table)), ['dateFormat']);
});

test('debit and credit columns', () => {
  const table = readTable('Date;Text;Out;In\n2026-01-01;a;5,00;\n2026-01-02;b;;7,50\n2026-01-03;c;2,00;0,00\n2026-01-04;d;;\n2026-01-05;e;1,00;1,00\n');
  const mapping = /** @type {any} */ ({ ...guessMapping(table), amount: null, debit: 2, credit: 3, title: 1, decimal: ',', identity: [0, 1] });
  const { rows, failed } = mapRows(table, mapping, none, 'EUR');
  assert.deepEqual(rows.map((r) => r.amount), [-5, 7.5, -2]);
  assert.deepEqual(failed.map((f) => f.problem), ['amount', 'amount']);
});

test('a reversal in a debit or credit column goes the other way; a column signed throughout only names its side', () => {
  const pair = (/** @type {string} */ lines) => {
    const table = readTable(`Date;Text;Out;In\n${lines}`);
    return mapRows(table, assignColumn(table, assignColumn(table, guessMapping(table), 'debit', 2), 'credit', 3), none, 'EUR').rows.map((r) => r.amount);
  };
  assert.deepEqual(pair('2026-01-01;Bakery;5,00;\n2026-01-02;refund;-2,00;\n2026-01-03;Wage;;7,50\n2026-01-04;taken back;;-1,00\n'), [-5, 2, 7.5, -1]);
  assert.deepEqual(pair('2026-01-01;Bakery;-5,00;\n2026-01-02;Grocer;-2,00;\n2026-01-03;Wage;;7,50\n2026-01-04;Bar;-3,00;\n'), [-5, -2, 7.5, -3]);
  // One value with the other sign turns itself, not the column.
  assert.deepEqual(pair('2026-01-01;Bakery;-5,00;\n2026-01-02;Grocer;-2,00;\n2026-01-03;refund;2,00;\n2026-01-04;Wage;;7,50\n2026-01-05;Bar;-3,00;\n'), [-5, -2, 2, 7.5, -3]);
  // Nor does a total below the table, which is no booking.
  assert.deepEqual(pair(`${'2026-01-01;Bakery;-5,00;\n'.repeat(3)};Total;5,00;7,50\n;Total;5,00;7,50\n`), [-5, -5, -5]);
  // A card statement in one column: purchases without a sign, the payment with a minus.
  const card = readTable('Date;Text;Amount\n2026-01-01;a;3,50\n2026-01-02;payment;-200,00\n');
  assert.deepEqual(mapRows(card, assignColumn(card, guessMapping(card), 'debit', 2), none, 'EUR').rows.map((r) => r.amount), [-3.5, 200]);
});

test('date and description are guessed from the values; the notation follows the picked amount', () => {
  const table = readTable('A;B;C\n13.01.2026;Supermarket Example;-12,00\n');
  const guessed = guessMapping(table);
  assert.deepEqual([guessed.date, guessed.title, guessed.amount, guessed.dateFormat], [0, 1, null, 'dmy']);
  assert.deepEqual([picked(table).amount, picked(table).decimal, missingChoices(picked(table))], [2, ',', []]);
});

test('the own export needs no choice, and its formula guard comes off', () => {
  const table = readTable(`﻿${EXPORT_HEADER.join(',')}\n2026-01-05,"'=1+1 bakery",-3.50,food,,No,Expected,"A",EUR\n2026-01-06,"Private entry",-1.00,Private,,No,Booked,"B",EUR\n`);
  const mapping = guessMapping(table);
  assert.deepEqual(missingChoices(mapping), []);
  const { rows, failed } = mapRows(table, mapping, (v) => (v === 'food' ? 'food' : null), 'EUR');
  assert.equal(rows[0].title, '=1+1 bakery');
  assert.equal(rows[0].pending, true);
  assert.deepEqual(failed.map((f) => f.problem), ['category']);
});

test('the own export: an amount in another currency is reported, not taken over as it stands', () => {
  const table = readTable(`${EXPORT_HEADER.join(',')}\n2026-01-05,"Rent",-900.00,,,No,Booked,"A",EUR\n2026-01-06,"Hotel",-120.00,,,No,Booked,"A",USD\n`);
  const into = (/** @type {string} */ currency) => mapRows(table, guessMapping(table), none, currency);
  assert.deepEqual(into('EUR').rows.map((r) => r.title), ['Rent']);
  assert.deepEqual(into('EUR').failed, [{ line: 3, problem: 'currency', title: 'Hotel' }]);
  assert.deepEqual(into('USD').rows.map((r) => r.title), ['Hotel']);
});

test('a bank file: an amount that names another currency is reported, in its cell or in a column', () => {
  const cell = read('Date;Text;Amount\n13.12.2026;Shop;-5,00 EUR\n13.12.2026;Hotel;-120,00 USD\n13.12.2026;Taxi;$20,00\n13.12.2026;Bar;€ -4,00\n');
  assert.deepEqual(cell.rows.map((r) => r.title), ['Shop', 'Bar']);
  assert.deepEqual(cell.failed.map((f) => [f.line, f.problem]), [[3, 'currency'], [4, 'currency']]);

  const table = readTable('Type,Date,Text,Amount,Fee,Currency\nCARD,2026-12-13,Tokyo shop,-5000.00,0.00,JPY\nATM,2026-12-14,Cash machine,-20.00,0.00,EUR\n');
  const mapping = picked(table, 3);
  assert.deepEqual([mapping.currency, mapping.title], [5, 2], 'the one column of currency codes is told from the file');
  assert.deepEqual(mapRows(table, mapping, none, 'EUR').rows.map((r) => r.title), ['Cash machine']);
  assert.equal(mapRows(table, assignColumn(table, mapping, 'currency', null), none, 'EUR').rows.length, 2, 'and can be left out');
  // Named only where it was spent abroad: that is the original currency, not the one of the amount.
  assert.equal(guessMapping(readTable('Date,Text,Amount,Original\n2026-12-13,Shop,-1.00,\n2026-12-14,Hotel,-9.00,USD\n')).currency, null);
  // Account currency beside original currency: which one the amount is in is the person's to say.
  assert.equal(guessMapping(readTable('Date,Text,Amount,Currency,Original\n2026-12-13,Hotel,-1.00,EUR,USD\n')).currency, null);
});

test('a symbol several currencies share is no contradiction', () => {
  const table = readTable('Date;Text;Amount\n13.12.2026;Shop;$5,00\n');
  const count = (/** @type {string} */ currency) => mapRows(table, picked(table), none, currency).rows.length;
  assert.deepEqual(['USD', 'CAD', 'EUR'].map(count), [1, 1, 0]);
});

test('the own export: the same booking in two currencies is two bookings', () => {
  const table = readTable(`${EXPORT_HEADER.join(',')}\n2026-01-05,"Film",-10.00,,,No,Booked,"A",EUR\n2026-01-05,"Film",-10.00,,,No,Booked,"A",USD\n`);
  const key = (/** @type {string} */ currency) => mapRows(table, guessMapping(table), none, currency).rows[0].key;
  assert.notEqual(key('EUR'), key('USD'));
});

test('a row says whether the file names its currency (#4017)', () => {
  const named = (/** @type {string} */ text, currency = 'EUR') => {
    const table = readTable(text);
    return mapRows(table, assignColumn(table, guessMapping(table), 'amount', 2), none, currency).rows.map((r) => r.names_currency);
  };
  assert.deepEqual(named('Date;Text;Amount\n2026-12-13;Shop;-1,00\n2026-12-14;Bar;-1,00 €\n'), [false, true]);
  assert.deepEqual(named('Date;Text;Amount\n2026-12-13;Shop;-1,00 $\n2026-12-14;Bar;-1,00 USD\n', 'USD'), [false, true], '"$" is every dollar');
  assert.deepEqual(named('Date;Text;Amount;Currency\n2026-12-13;Shop;-1,00;EUR\n2026-12-14;Bar;-1,00;EUR\n'), [true, true]);
});

test('an export made before the currency column is still the own export', () => {
  const table = readTable(`${EXPORT_HEADER.slice(0, -1).join(',')}\n2026-01-05,"Rent",-900.00,,,No,Booked,"A"\n`);
  assert.deepEqual(missingChoices(guessMapping(table)), []);
  const { rows, failed } = mapRows(table, guessMapping(table), none, 'USD');
  assert.deepEqual([rows.length, failed], [1, []]);
});

test('the fingerprint does not depend on how the same value is written', () => {
  const a = read('Date;Text;Amount\n13.01.2026;shop;-1.000,00\n');
  const b = read('Date;Text;Amount\n13/01/26;shop;"-1000,00"\n');
  assert.equal(a.rows[0].key, b.rows[0].key);
});

test('payments that differ only late in a long text are two payments, for the next file too', () => {
  const long = 'SEPA transfer '.repeat(20);
  const keys = (/** @type {string} */ a, /** @type {string} */ b) => {
    const { rows } = read(`Date;Text;Amount\n13.01.2026;${a};-9,00\n13.01.2026;${b};-9,00\n`);
    assert.equal(rows.length, 2);
    return rows;
  };
  // Behind the 200 characters the entry keeps as its title ...
  const [a, b] = keys(`${long}ref 1`, `${long}ref 2`);
  assert.equal(a.title, b.title);
  assert.ok(a.title.length <= 200);
  assert.notEqual(a.key, b.key);
  // ... and however long the columns are.
  const [c, d] = keys(`${long.repeat(12)}ref 1`, `${long.repeat(12)}ref 2`);
  assert.notEqual(c.key, d.key);
});

test('a saved mapping file applies to its own header only', () => {
  const table = readTable('Date;Text;Amount\n03.04.2026;shop;-1,00\n');
  const mapping = /** @type {any} */ ({ ...guessMapping(table), dateFormat: 'dmy' });
  const file = mappingFile(table.header, mapping);
  assert.deepEqual(readMappingFile(file, table.header), mapping);
  assert.equal(readMappingFile(file, ['Other', 'Text', 'Amount']), 'other-format');
  assert.equal(readMappingFile('{', table.header), 'invalid');
});

test('a saved mapping recognises its own format again; another format is guessed', () => {
  const text = 'A;B;C;D\n03.04.2026;shop;-1,00;100,00\n';
  const chosen = { ...guessMapping(readTable(text)), amount: 2, dateFormat: 'dmy', identity: [1] };
  const saved = [{ header_key: headerKey(['A', 'B', 'C', 'D']), mapping: chosen }];
  const again = readFile(text, saved);
  assert.equal(again.recognised, true);
  assert.deepEqual([again.mapping.amount, again.mapping.dateFormat, again.mapping.identity], [2, 'dmy', [1]]);
  const other = readFile('E;B;C;D\n03.04.2026;shop;-1,00;100,00\n', saved);
  assert.equal(other.recognised, false);
  assert.equal(other.mapping.amount, null);
});

test('picking a column: one sum column or a pair, and the duplicate fields follow unless picked by hand', () => {
  const table = readTable('A;B;C;D\n13.01.2026;shop;-1,00;2,00\n');
  const start = assignColumn(table, guessMapping(table), 'amount', 2);
  assert.deepEqual(start.identity, [0, 1, 2]);
  const pair = assignColumn(table, start, 'debit', 3);
  assert.deepEqual([pair.amount, pair.debit, pair.identity], [null, 3, [0, 1, 3]]);
  const one = assignColumn(table, pair, 'amount', 2);
  assert.deepEqual([one.amount, one.debit, one.credit], [2, null, null]);
  assert.deepEqual(assignColumn(table, { ...start, identity: [1] }, 'amount', 3).identity, [1]);
});

test('a handed-on mapping brings its separator with it', () => {
  const text = 'Date;Text;Amount\n2026-01-02;a, b, c;-1,00\n';
  const table = readTable(text);
  const file = mappingFile(table.header, guessMapping(table));
  const loaded = loadedMapping(file, text, readTable(text, ','));
  assert.equal(typeof loaded === 'string', false);
  assert.deepEqual(typeof loaded === 'string' ? [] : loaded.table.header, ['Date', 'Text', 'Amount']);
  assert.equal(loadedMapping('{}', text, table), 'invalid');
  assert.equal(loadedMapping(file, 'X;Y;Z\n1;2;3\n', readTable('X;Y;Z\n1;2;3\n')), 'other-format');
});

test('rows that end in a separator the header lacks do not cost the header or the first row', () => {
  const table = readTable('Date;Text;Amount\n2026-01-01;Bakery;-1,00;\n2026-01-02;Grocer;-2,00;\n');
  assert.deepEqual(table.header, ['Date', 'Text', 'Amount']);
  const { rows, failed } = mapRows(table, picked(table), none, 'EUR');
  assert.deepEqual([rows.map((r) => r.title), failed], [['Bakery', 'Grocer'], []]);
});

test('a table whose rows end in a separator only sometimes keeps the bookings above the first usual row', () => {
  const row = (/** @type {number} */ day, tail = '') => `2026-01-0${day};Shop ${day};-${day},00${tail}`;
  const titles = [1, 2, 3, 4, 5, 6].map((day) => `Shop ${day}`);
  for (const [name, header, lines] of /** @type {[string, string, string[]][]} */ ([
    ['most rows longer', 'Date;Text;Amount', [row(1), row(2), row(3, ';'), row(4, ';'), row(5, ';'), row(6, ';')]],
    ['without a header row', '', [row(1), row(2), row(3, ';'), row(4, ';'), row(5, ';'), row(6, ';')]],
  ])) {
    const table = readTable([header, ...lines, ''].filter((l, i) => i || l).join('\n'), ';');
    assert.deepEqual(table.header, header ? header.split(';') : ['', '', ''], name);
    const { rows, failed } = mapRows(table, picked(table), none, 'EUR');
    assert.deepEqual([rows.map((r) => r.title), failed], [titles, []], name);
  }
  // Most rows shorter, the header long: the empty field some end in costs them nothing (#3990).
  const table = readTable(['Date;Text;Amount;', row(1, ';'), row(2, ';'), row(3), row(4), row(5), row(6)].join('\n'), ';');
  assert.deepEqual(table.header, ['Date', 'Text', 'Amount']);
  const { rows, failed } = mapRows(table, picked(table), none, 'EUR');
  assert.deepEqual([rows.map((r) => r.title), failed], [titles, []]);
});

test('no booking above the first usual row goes missing, whatever its width', () => {
  for (const [name, lines] of /** @type {[string, string[]][]} */ ([
    ['a filled extra column', ['Date;Text;Amount;Note', '2026-01-01;Shop 1;-1.00;', '2026-01-02;Shop 2;-2.00;gift', '2026-01-03;Shop 3;-3.00', '2026-01-04;Shop 4;-4.00', '2026-01-05;Shop 5;-5.00', '2026-01-06;Shop 6;-6.00']],
    ['a separator too many in the text', ['Date;Text;Amount', '2026-01-01;Shop; 1;-1.00;', '2026-01-02;Shop 2;-2.00;', '2026-01-03;Shop 3;-3.00;', '2026-01-04;Shop 4;-4.00;', '2026-01-05;Shop 5;-5.00;']],
    ['a short first row, no header', ['2026-01-01;Shop 1', '2026-01-02;Shop 2;-2.00', '2026-01-03;Shop 3;-3.00', '2026-01-04;Shop 4;-4.00', '2026-01-05;Shop 5;-5.00']],
  ])) {
    const table = readTable(lines.join('\n'), ';');
    const { rows, failed } = mapRows(table, { ...picked(table), date: 0, title: 1, amount: 2, decimal: '.' }, none, 'EUR');
    assert.equal(rows.length + failed.length, lines.filter((l) => l.startsWith('2026')).length, name);
    assert.ok(rows.length >= 3 && failed.every((f) => f.problem === 'columns'), name);
  }
});

test('a stray comma is not hidden by the empty field it pushes past the last column', () => {
  const table = readTable('Date,Text,Amount,Note\n2026-01-01,a,1.00,\n2026-01-02,b, 5,2.00,\n2026-01-03,c,3.00,\n');
  const { rows, failed } = mapRows(table, { ...guessMapping(table), title: 1, amount: 2, decimal: '.', identity: [1] }, none, 'EUR');
  assert.deepEqual(rows.map((r) => r.title), ['a', 'c']);
  assert.deepEqual(failed.map((f) => [f.line, f.problem]), [[3, 'columns']]);
});

/** Every booking of the file is a row or reported (#3990). */
function accounted(/** @type {string[]} */ lines) {
  const table = readTable(lines.join('\n'), ';');
  const { rows, failed } = mapRows(table, { ...picked(table), date: 0, title: 1, amount: 2, dateFormat: 'iso', decimal: ',' }, none, 'EUR');
  const seen = [...rows, ...failed].map((r) => r.title);
  return { table, rows: rows.map((r) => r.title), missing: lines.filter((l) => /^2026/.test(l)).map((l) => l.split(';')[1]).filter((title) => !seen.includes(title)) };
}

test('a line without a date between the first bookings is not taken for the header, and none above it goes missing (#3990)', () => {
  const early = ['2026-01-01;Shop 1;-1,00;', '2026-01-02;Shop 2;-2,00;'];
  const usual = ['2026-01-03;Shop 3;-3,00', '2026-01-04;Shop 4;-4,00', '2026-01-05;Shop 5;-5,00'];
  for (const [name, subtotal] of [
    ['with an amount, as wide as usual', ';Subtotal;-3,00'], ['without an amount', 'Subtotal;;'],
    ['wider than usual', ';Subtotal;-3,00;'], ['one field', 'Subtotal'],
    ['two words', 'Total;2 bookings;'], ['a currency that is not read', ';Subtotal;-3,00 kr'], ['another one', 'Subtotal;;-3,00 zł'],
  ]) {
    for (const header of ['Date;Text;Amount;', 'Date;Text;Amount', '']) {
      const { table, missing, rows } = accounted([header, ...early, subtotal, ...usual].filter((l, i) => i || l));
      assert.deepEqual(missing, [], `${name}, header "${header}"`);
      assert.deepEqual(rows, ['Shop 1', 'Shop 2', 'Shop 3', 'Shop 4', 'Shop 5'], `${name}, header "${header}"`);
      if (header.endsWith(';')) assert.deepEqual(table.header, ['Date', 'Text', 'Amount'], name);
    }
  }
  // What stands above a header is still no booking, a date in it or not.
  const above = readTable('Period;2026-01-01;to 2026-01-31;;\nBalance;100,00\nDate;Text;Amount\n2026-01-01;a;-1,00\n2026-01-02;b;-2,00\n', ';');
  assert.deepEqual([above.header, above.records.length], [['Date', 'Text', 'Amount'], 2]);
  const dated = readTable('2026-01-31;Statement\nBalance;2026-01-31;100,00;;\nDate;Text;Amount\n2026-01-01;a;-1,00\n2026-01-02;b;-2,00\n', ';');
  assert.deepEqual([dated.header, dated.records.length], [['Date', 'Text', 'Amount'], 2]);
  // A header may leave a column without a name, whether the bookings fill it or not.
  for (const unnamed of ['', 'EUR', '77']) {
    const bank = readTable(['2026-01-01;Opening balance;;100,00', 'Date;Text;;Amount', ...[2, 3, 4].map((day) => `2026-01-0${day};Shop;${unnamed};-3,50;`)].join('\n'), ';');
    assert.deepEqual([bank.header.slice(0, 4), bank.records.length], [['Date', 'Text', '', 'Amount'], 3], unnamed);
  }
  // Of two lines that could be the header, the one next to the bookings is it.
  for (const account of ['Account;Personal;EUR', 'Account;DE00;EUR', 'Account;;EUR', 'Account;Personal;EUR\nOwner;Alex;Current']) {
    for (const [end, tail] of [['', ''], [';', ';'], ['', ';'], [';', '']]) {
      const table = readTable([account, '2026-01-01;Opening balance;100,00', `Date;Text;Amount${end}`, ...[2, 3, 4].map((day) => `2026-01-0${day};Shop;-3,50${tail}`)].join('\n'), ';');
      assert.deepEqual([table.header.slice(0, 3), table.records.length], [['Date', 'Text', 'Amount'], 3], `${account} ${end} ${tail}`);
    }
  }
  // Not even a balance that is written like a booking.
  for (const balance of ['2026-01-31;Balance;100,00;', '2026-01-31;100,00', 'Date;Balance\n2026-01-31;100,00', '2026-01-31;100,00\n2026-01-31;Balance;100,00;']) {
    for (const [end, tail] of [['', ''], [';', ';'], [';', ''], ['', ';']]) {
      // As wide as the table it is still taken for its first row; that is not this case.
      if (tail && balance.includes('Balance;100')) continue;
      const lines = [balance, `Date;Text;Amount${end}`, ...[1, 2, 3].map((day) => `2026-01-0${day};Shop ${day};-${day},00${tail}`)];
      const table = readTable(lines.join('\n'), ';');
      assert.deepEqual([table.header.slice(0, 3), table.records.length], [['Date', 'Text', 'Amount'], 3], lines.join(' | '));
    }
  }
});

test('one empty field too many is no wrong column count, unless a stray separator can have pushed it there (#3990)', () => {
  const rows = ['2026-01-02;Shop 2;-2,00', '2026-01-03;Shop 3;-3,00'];
  assert.deepEqual(accounted(['Date;Text;Amount', '2026-01-01;Shop 1;-1,00;', ...rows]).rows, ['Shop 1', 'Shop 2', 'Shop 3']);
  // The last column is empty on usual rows: "Shop; 5" would push the amount aside and leave the same picture.
  const table = readTable('Date;Text;Amount;Note\n2026-01-01;Shop; 5;-1,00;\n2026-01-02;Shop 2;-2,00;\n2026-01-03;Shop 3;-3,00;\n', ';');
  const { failed } = mapRows(table, picked(table), none, 'EUR');
  assert.deepEqual(failed.map((f) => [f.line, f.problem]), [[2, 'columns']]);
  // Nor is a balance on every other row a proof: a booking on hold has none.
  const held = readTable('Date;Text;Amount;Balance\n2026-01-01;Shop; 5;-1,00;\n2026-01-02;Shop 2;-2,00;92,00\n2026-01-03;Shop 3;-3,00;90,00\n2026-01-04;Shop 4;-3,00;87,00\n', ';');
  assert.deepEqual(mapRows(held, picked(held), none, 'EUR').failed.map((f) => [f.line, f.problem]), [[2, 'columns']]);
});

test('a header that ends in a separator and a single booking that does not (#3990)', () => {
  const text = 'Date;Text;Amount;\n2026-01-01;Shop 1;-1,00\n';
  const { table, rows } = accounted(text.trim().split('\n'));
  assert.deepEqual([table.header, rows], [['Date', 'Text', 'Amount'], ['Shop 1']]);
  // The same format as with more bookings: one saved mapping fits both.
  assert.deepEqual(table.header, readTable(`${text}2026-01-02;Shop 2;-2,00\n`, ';').header);
});

test('decimal commas do not pass for the separator when only some rows end in one (#3990)', () => {
  assert.equal(detectDelimiter('Date;Text;Amount\n01.02.2026;a;-1,00\n02.02.2026;b;-2,00;\n03.02.2026;c;-3,00\n04.02.2026;d;-4,00;\n'), ';');
  // A last column that is empty now and then is no reason to doubt the comma.
  assert.equal(detectDelimiter('Date,Text,Note\n2026-02-01,a; b,x\n2026-02-02,c; d,\n2026-02-03,e; f,\n'), ',');
});

/** Card files with one debit column: purchases without a sign, refunds with one (#3989). */
const CARD = 'Date;Text;Out\n';
const booking = (/** @type {string} */ out, /** @type {number} */ i) => `2026-01-0${i + 1};Shop ${i};${out}\n`;
const cardFile = (/** @type {string[]} */ ...out) => CARD + out.map(booking).join('');
const asDebit = (/** @type {string} */ text) => {
  const table = readTable(text);
  return { table, mapping: assignColumn(table, guessMapping(table), 'debit', 2) };
};
const amounts = (/** @type {any} */ table, /** @type {any} */ mapping) => mapRows(table, mapping, none, 'EUR').rows.map((r) => r.amount);
const later = (/** @type {any} */ first, /** @type {string} */ text) => readFile(text, [
  { header_key: headerKey(first.table.header), mapping: JSON.parse(JSON.stringify(first.mapping)) },
]);

test('the usual sign of a debit column is saved with the mapping, and a file of mostly refunds is read by it (#3989)', () => {
  const refunds = cardFile('3,50', '-5,00', '-6,00');
  const clear = asDebit(cardFile('3,50', '4,00', '7,25'));
  assert.deepEqual(missingChoices(clear.mapping), []);
  const quiet = later(clear, refunds);
  assert.deepEqual([quiet.recognised, missingChoices(quiet.mapping)], [true, []]);
  assert.deepEqual(amounts(quiet.table, quiet.mapping), [-3.5, 5, 6]);

  // A signed column with as many of each sign.
  const signed = asDebit(cardFile('-3,50', '-4,00', '-7,25'));
  const even = later(signed, cardFile('-3,50', '5,00'));
  assert.deepEqual(amounts(even.table, even.mapping), [-3.5, 5]);

  // The credit column has a sign of its own.
  const pair = readTable(`Date;Text;Out;In\n${'2026-01-01;a;-1,00;\n2026-01-02;b;;2,00\n'.repeat(3)}`);
  const both = assignColumn(pair, assignColumn(pair, guessMapping(pair), 'debit', 2), 'credit', 3);
  assert.deepEqual([both.debitSign, both.creditSign], [-1, 1]);
});

test('one or two bookings are not enough to know the usual sign (#3989)', () => {
  // A month with nothing but a refund: asked, not learned.
  const refund = asDebit(cardFile('-5,00'));
  assert.deepEqual(missingChoices(refund.mapping), ['debitSign']);
  // Without a sign it is taken for the common way, but the next file may still say otherwise.
  const one = asDebit(cardFile('5,00'));
  assert.deepEqual([missingChoices(one.mapping), one.mapping.debitSign, one.mapping.assumed], [[], 1, ['debitSign']]);
  const signed = later(one, cardFile('-1,00', '-2,00', '-3,00'));
  assert.deepEqual(amounts(signed.table, signed.mapping), [-1, -2, -3]);
  // The answer to a small file holds from then on.
  const answered = later({ table: refund.table, mapping: chooseNotation(refund.table, refund.mapping, 'debitSign', '1') }, cardFile('1,00', '2,00', '-3,00', '-4,00'));
  assert.deepEqual(amounts(answered.table, answered.mapping), [-1, -2, 3, 4]);
});

test('an amount that cannot be read says nothing about the usual sign (#3989)', () => {
  const file = asDebit(cardFile('5,00', '-1,2345', '-2,2345', '-3,2345'));
  assert.deepEqual([file.mapping.debitSign, file.mapping.assumed], [1, ['debitSign']]);
  assert.deepEqual(amounts(file.table, file.mapping), [-5]);
  // Nor before the decimal separator is chosen: the sign follows from what the choice makes readable.
  const open = asDebit(cardFile('1,234', '1.234', '-2.345', '-3.456', '-4.567'));
  assert.equal(open.mapping.decimal, '');
  const read = (/** @type {string} */ decimal) => chooseNotation(open.table, open.mapping, 'decimal', decimal).debitSign;
  assert.deepEqual([read(','), read('.')], [-1, 1]);
});

test('a sign assumed before the date could be read is read again with it (#3989)', () => {
  // Under either reading some of the dates are none.
  const file = asDebit(`${CARD}13/01/2026;Shop;5,00\n${['13', '14', '15'].map((day) => `01/${day}/2026;Shop;-5,00\n`).join('')}`);
  assert.equal(file.mapping.dateFormat, '');
  const read = (/** @type {string} */ format) => chooseNotation(file.table, file.mapping, 'dateFormat', format);
  assert.deepEqual([read('dmy').debitSign, read('dmy').assumed, read('mdy').debitSign, read('mdy').assumed], [1, ['debitSign'], -1, []]);
  assert.deepEqual(amounts(file.table, read('dmy')), [-5]);
  // The same when the date column itself is chosen last.
  const { table } = asDebit(cardFile('-1,00', '-2,00', '-3,00'));
  const undated = assignColumn(table, assignColumn(table, guessMapping(table), 'date', null), 'debit', 2);
  assert.deepEqual(amounts(table, assignColumn(table, undated, 'date', 0)), [-1, -2, -3]);
  // Or another one, where the file had shown a sign with the first; what a person chose stays.
  const two = readTable(`Date;Booked;Text;Out\n2026-01-01;2026-01-02;Shop;5,00\n${['-1', '-2', '-3'].map((v) => `2026-01-03;;Shop;${v},00\n`).join('')}`);
  const shown = assignColumn(two, guessMapping(two), 'debit', 3);
  assert.deepEqual([shown.date, shown.debitSign, shown.assumed], [0, -1, []]);
  assert.deepEqual(amounts(two, assignColumn(two, shown, 'date', 1)), [-5]);
  assert.equal(assignColumn(two, chooseNotation(two, shown, 'debitSign', '-1'), 'date', 1).debitSign, -1);
  assert.equal(assignColumn(two, later({ table: two, mapping: shown }, 'Date;Booked;Text;Out\n').mapping, 'date', 1).debitSign, -1);
  // A row with too few columns is not imported and has no say either.
  const short = readTable('Date;Text;Out;Note\n2026-01-01;a;5,00;x\n2026-01-02;b;-1,00\n2026-01-03;c;-1,00\n2026-01-04;d;-1,00\n2026-01-05;e;6,00;x\n2026-01-06;f;7,00;x\n2026-01-07;g;7,00;x\n', ';');
  assert.equal(assignColumn(short, guessMapping(short), 'debit', 2).debitSign, 1);
});

test('an unclear first file asks for the usual sign, and a mapping saved before the sign was does too (#3989)', () => {
  for (const out of [['3,50', '-5,00', '-6,00'], ['3,50', '-5,00']]) {
    const { table, mapping } = asDebit(cardFile(...out));
    assert.deepEqual(missingChoices(mapping), ['debitSign'], out.join(' '));
    assert.deepEqual(amounts(table, chooseNotation(table, mapping, 'debitSign', '1')), out.map((v) => -Number(v.replace(',', '.'))));
  }
  const old = /** @type {any} */ ({ ...asDebit(cardFile('3,50', '4,00')).mapping });
  for (const key of ['debitSign', 'creditSign', 'assumed']) delete old[key];
  const header_key = headerKey(['Date', 'Text', 'Out']);
  assert.deepEqual(missingChoices(readFile(cardFile('3,50', '-5,00'), [{ header_key, mapping: old }]).mapping), ['debitSign']);
  assert.deepEqual(missingChoices(readFile(cardFile('3,50', '5,00'), [{ header_key, mapping: old }]).mapping), []);
  // Another column is another question.
  const table = readTable('Date;Text;A;B\n2026-01-01;a;-1,00;2,00\n');
  const first = assignColumn(table, guessMapping(table), 'debit', 2);
  assert.deepEqual([first.debitSign, assignColumn(table, chooseNotation(table, first, 'debitSign', '-1'), 'debit', 3).debitSign], [null, 1]);
});

test('what a file does not show is not saved as known: the notation of whole amounts, the sign of an empty column (#3989)', () => {
  const whole = readTable('Date;Text;Amount\n2026-01-01;Shop;-3\n2026-01-02;Shop;-5\n');
  const mapping = assignColumn(whole, guessMapping(whole), 'amount', 2);
  assert.deepEqual([mapping.decimal, missingChoices(mapping)], ['.', []]);
  const next = 'Date;Text;Amount\n2026-02-01;a;-1.500\n';
  assert.deepEqual(missingChoices(later({ table: whole, mapping }, next).mapping), ['decimal']);
  const proven = later({ table: whole, mapping }, `${next}2026-02-02;b;-2,50\n`);
  assert.deepEqual(amounts(proven.table, proven.mapping), [-1500, -2.5]);
  // Chosen by hand, or proven by a file, it is known. A whole month does not take that back.
  const chosen = chooseNotation(whole, mapping, 'decimal', ',');
  const again = later({ table: whole, mapping: chosen }, next);
  assert.deepEqual(amounts(again.table, again.mapping), [-1500]);
  const kept = later({ table: whole, mapping: chosen }, 'Date;Text;Amount\n2026-03-01;a;-7\n');
  assert.deepEqual([kept.mapping.decimal, kept.mapping.assumed], [',', []]);

  const pair = readTable('Date;Text;Out;In\n2026-01-01;Shop;1,00;\n');
  const noIncome = assignColumn(pair, assignColumn(pair, guessMapping(pair), 'debit', 2), 'credit', 3);
  assert.deepEqual(missingChoices(noIncome), []);
  const wages = later({ table: pair, mapping: noIncome }, 'Date;Text;Out;In\n2026-02-01;w;;-9,00\n2026-02-02;w;;-8,00\n2026-02-03;w;;-7,00\n');
  assert.deepEqual(amounts(wages.table, wages.mapping), [9, 8, 7]);
});

test('the category is looked up with the amount of the row (#3990)', () => {
  const table = readTable('Date;Text;Amount;Category\n2026-01-01;a;-1,00;Gifts\n2026-01-02;b;2,00;Gifts\n');
  const { rows } = mapRows(table, { ...picked(table), category: 3 }, (value, cents) => `${value} ${Math.sign(cents)}`, 'EUR');
  assert.deepEqual(rows.map((r) => r.category), ['Gifts -1', 'Gifts 1']);
});

test('a file without a header row loses no transaction', () => {
  const table = readTable('13.01.2026;Bakery;-3,50\n14.01.2026;Grocer;-20,00\n');
  assert.deepEqual(table.header, ['', '', '']);
  assert.deepEqual(mapRows(table, picked(table), none, 'EUR').rows.map((r) => r.title), ['Bakery', 'Grocer']);
});

test('a second date column is not taken for the date or the description', () => {
  const m = guessMapping(readTable('Booked;Value;Text;Amount\n13.01.2026;14.01.26;Grocer;-20,00\n'));
  assert.deepEqual([m.date, m.title], [0, 2]);
});

test('an account line above the table is not taken for its header', () => {
  for (const [above, header, row] of [
    ['Konto;DE00;EUR', 'Date;Text;Amount;', '2026-01-01;Bakery;-1,00;'],
    ['Konto;DE00;;', 'Date;Text;Amount', '2026-01-01;Bakery;-1,00'],
  ]) {
    const table = readTable(`${above}\n${header}\n${row}\n${row}\n${row}\n`);
    assert.deepEqual(table.header.slice(0, 3), ['Date', 'Text', 'Amount'], above);
    assert.equal(table.records.length, 3, above);
  }
});

test('a wide account line and opening balance above the header are passed over (#4022)', () => {
  const sample = 'Account;Personal;EUR\n2026-01-01;Opening balance;100.00\nDate;Text;Amount\n2026-01-02;Shop;-3.50\n';
  const table = readTable(sample);
  assert.deepEqual(table.header, ['Date', 'Text', 'Amount']);
  assert.equal(table.records.length, 1);
  assert.equal(table.records[0].line, 4);
  const { rows, failed } = mapRows(table, picked(table), none, 'EUR');
  assert.deepEqual(failed, [{ line: 2, problem: 'above', title: 'Opening balance' }], 'passed over, and said');
  assert.deepEqual(rows.map((r) => [r.date, r.title, r.amount]), [['2026-01-02', 'Shop', -3.5]]);

  // Same shape with comma and tab delimiters, German headers, and multiple wide preamble lines.
  for (const [name, text, expectedHeader, expectedTitle] of /** @type {[string, string, string[], string][]} */ ([
    ['comma', 'Account,Personal,EUR\n2026-01-01,Opening balance,100.00\nDate,Text,Amount\n2026-01-02,Shop,-3.50\n', ['Date', 'Text', 'Amount'], 'Shop'],
    ['tab', 'Account\tPersonal\tEUR\n2026-01-01\tOpening balance\t100.00\nDate\tText\tAmount\n2026-01-02\tShop\t-3.50\n', ['Date', 'Text', 'Amount'], 'Shop'],
    ['German', 'Konto;Privat;EUR\n2026-01-01;Anfangssaldo;100,00\nBuchungstag;Verwendungszweck;Betrag\n2026-01-02;Supermarkt;-3,50\n', ['Buchungstag', 'Verwendungszweck', 'Betrag'], 'Supermarkt'],
    ['two wide preamble lines', 'Account;Personal;EUR\nOwner;Alex;Current\n2026-01-01;Opening balance;100.00\nDate;Text;Amount\n2026-01-02;Shop;-3.50\n', ['Date', 'Text', 'Amount'], 'Shop'],
    ['preamble sharing one column name with header', 'Account;Text;Amount\nDate;Text;Amount\n2026-01-02;Shop;-3.50\n', ['Date', 'Text', 'Amount'], 'Shop'],
    ['period line with date in another column', 'Account;Personal;EUR\nPeriod;2026-01-01;to 2026-01-31\nDate;Text;Amount\n2026-01-02;Shop;-3.50\n', ['Date', 'Text', 'Amount'], 'Shop'],
  ])) {
    const t = readTable(text);
    assert.deepEqual(t.header, expectedHeader, name);
    const parsed = mapRows(t, picked(t), none, 'EUR');
    assert.deepEqual(parsed.failed.map((f) => f.problem), /balance|saldo/.test(text) ? ['above'] : [], name);
    assert.deepEqual(parsed.rows.map((r) => r.title), [expectedTitle], name);
  }
});

test('repeated headers and subtotals mid-file do not drop bookings above them (#4022)', () => {
  const mapped = (/** @type {any} */ table) => mapRows(table, {
    ...picked(table), date: 0, title: 1, amount: 2, dateFormat: 'iso', decimal: '.',
  }, none, 'EUR');

  // Monthly repeated header with one booking per month (same shape as #4022 except header repeats).
  const onePerMonth = 'Date;Text;Amount\n2026-01-02;Jan;-3.50\nDate;Text;Amount\n2026-02-02;Feb;-4.50\n';
  const t1 = readTable(onePerMonth);
  assert.deepEqual(t1.header, ['Date', 'Text', 'Amount']);
  const r1 = mapped(t1);
  assert.deepEqual(r1.rows.map((r) => r.title), ['Jan', 'Feb']);
  assert.deepEqual(r1.failed.map((f) => [f.line, f.problem]), [[3, 'date']]);

  // Multi-month repeated header with differing trailing separator on repeat.
  const multi = [
    'Date;Text;Amount;',
    '2026-01-02;Jan 1;-1.00;',
    '2026-01-03;Jan 2;-2.00;',
    'Date;Text;Amount',
    '2026-02-02;Feb 1;-3.00;',
    'Date;Text;Amount;',
    '2026-03-02;Mar 1;-4.00;',
  ].join('\n');
  const t2 = readTable(multi, ';');
  assert.deepEqual(t2.header.slice(0, 3), ['Date', 'Text', 'Amount']);
  const r2 = mapped(t2);
  assert.deepEqual(r2.rows.map((r) => r.title), ['Jan 1', 'Jan 2', 'Feb 1', 'Mar 1']);
  assert.deepEqual(r2.failed.map((f) => [f.line, f.problem]), [[4, 'columns'], [6, 'date']]);

  // Wide account line above a table that also repeats its header: skip preamble, keep all months.
  const withPreamble = [
    'Account;Personal;EUR',
    '2026-01-01;Opening balance;100.00',
    'Date;Text;Amount',
    '2026-01-02;Jan;-1.00',
    'Date;Text;Amount',
    '2026-02-02;Feb;-2.00',
  ].join('\n');
  const t3 = readTable(withPreamble, ';');
  assert.deepEqual(t3.header, ['Date', 'Text', 'Amount']);
  const r3 = mapped(t3);
  assert.deepEqual(r3.rows.map((r) => r.title), ['Jan', 'Feb']);
  assert.deepEqual(r3.failed.map((f) => [f.line, f.problem]), [[2, 'above'], [5, 'date']]);

  // Different-named monthly section headers sharing column names keep every month.
  const sections = 'January;Text;Amount\n2026-01-02;Jan;-1.00\nFebruary;Text;Amount\n2026-02-02;Feb;-2.00\n';
  const t4 = readTable(sections, ';');
  assert.deepEqual(t4.header, ['January', 'Text', 'Amount']);
  const r4 = mapped(t4);
  assert.deepEqual(r4.rows.map((r) => r.title), ['Jan', 'Feb']);

  // A subtotal in words with a currency code after the first booking is not taken for the header.
  const subtotalWords = 'Date;Text;Amount\n2026-01-01;Shop 1;-1.00\nSubtotal;Carried;EUR\n2026-01-02;Shop 2;-2.00\n2026-01-03;Shop 3;-3.00\n';
  const t5 = readTable(subtotalWords, ';');
  assert.deepEqual(t5.header, ['Date', 'Text', 'Amount']);
  const r5 = mapped(t5);
  assert.deepEqual(r5.rows.map((r) => r.title), ['Shop 1', 'Shop 2', 'Shop 3']);
  assert.deepEqual(r5.failed.map((f) => [f.line, f.problem]), [[3, 'date']]);

  // A trailing repeated header with no bookings after it is not chosen over the real header.
  const trailing = 'Date;Text;Amount\n2026-01-02;Shop;-3.50\nDate;Text;Amount\n';
  const t6 = readTable(trailing, ';');
  assert.deepEqual(t6.header, ['Date', 'Text', 'Amount']);
  assert.deepEqual(mapped(t6).rows.map((r) => r.title), ['Shop']);

  // A headerless file and a no-preamble file stay intact.
  assert.deepEqual(readTable('13.01.2026;Bakery;-3,50\n14.01.2026;Grocer;-20,00\n').header, ['', '', '']);
  assert.deepEqual(readTable('Date;Text;Amount\n2026-01-02;Shop;-3.50\n').header, ['Date', 'Text', 'Amount']);

  // Narrower and wider preamble lines still leave the real header intact.
  assert.deepEqual(readTable('Account;DE00\nDate;Text;Amount\n2026-01-02;Shop;-3.50\n').header, ['Date', 'Text', 'Amount']);
  assert.deepEqual(readTable('Account;Personal;EUR;Extra\nDate;Text;Amount\n2026-01-02;Shop;-3.50\n').header, ['Date', 'Text', 'Amount']);
});

test('a line in words between the bookings never takes the ones above it along (#4022)', () => {
  for (const [above, words] of [
    ['2026-01-02;Shop 1;-3.50', 'Subtotal;January;carried'],
    ['2026-01-31;Shop 1;-3.50', 'February;new month;see below'],
    ['2026-01-31;Shop 1;-3.50', 'Datum;Buchungstext;Betrag'],
    ['2026-01-01;Fee waived;\n2026-01-02;Card;\n2026-01-03;Account;', 'Subtotal;January;carried'],
  ]) {
    const table = readTable(`Date;Text;Amount\n${above}\n${words}\n2026-02-03;Shop 2;-4.00\n2026-02-04;Shop 3;-5.00`, ';');
    assert.deepEqual(table.header, ['Date', 'Text', 'Amount'], words);
    assert.equal(table.records.length, above.split('\n').length + 3, words);
  }
});

test('bookings above a repeated header stay, whatever the file ends in (#4022)', () => {
  const months = ['Date;Text;Amount', '2026-01-02;Rent;-800.00', '2026-01-03;Shop;-3.50', 'Date;Text;Amount', '2026-02-02;Rent;-800.00', '2026-02-03;Shop;-4.50'];
  for (const [name, lines, kept] of /** @type {[string, string[], number][]} */ ([
    ['a footer with a date', [...months, 'Created on;2026-02-28'], 6],
    ['a footer with a date and an amount', [...months, 'Balance on;2026-02-28;1234.56'], 6],
    ['a last booking with its value date only', ['Booked;Value;Text;Amount', '2026-01-02;;Shop;-1.00', '2026-01-03;;Shop;-2.00', 'Booked;Value;Text;Amount', ';2026-02-02;Card;-8.00'], 4],
    ['dates that cannot be read', ['Date;Text;Amount', '2026-02-30;Shop;-3.50', 'pending;Shop;-4.50', 'Date;Text;Amount', '2026-03-02;Shop;-5.00'], 4],
    ['a subtotal right below the header', ['Date;Text;Amount', 'Subtotal;Carried;EUR', '2026-01-02;Shop;-3.50', 'Date;Text;Amount;', '2026-02-02;Shop;-4.50'], 4],
    ['no amount in the whole file', ['Date;Text;Amount', '2026-01-02;Shop;', 'Subtotal;January;carried', '2026-01-03;Shop;'], 3],
    ['a currency beside the amount', ['Date;Text;Amount;EUR', '2026-01-02;Shop;-1.00;90.00', 'Subtotal;January;carried;over', '2026-01-03;Shop;-2.00;88.00'], 3],
  ])) {
    const table = readTable(lines.join('\n'), ';');
    assert.deepEqual([table.header.join(';'), table.records.length], [lines[0], kept], name);
  }
});

test('a booking above the chosen header is reported, never dropped in silence (#4022)', () => {
  // From the shape alone these are the account line of #4022: a currency, one booking, a line in words.
  for (const [lines, above] of /** @type {[string[], [number, string][]][]} */ ([
    [['Date;Text;EUR', '2026-01-02;Shop 1;-3.50', 'Subtotal;January;carried', '2026-01-03;Shop 2;-4.00', '2026-01-04;Shop 3;-5.00'], [[2, 'Shop 1']]],
    [['Account;DE00', 'Balance;1234.56', 'Date;Text;Amount', '2026-01-03;Shop 2;-4.00', '2026-01-04;Shop 3;-5.00'], []],
  ])) {
    const table = readTable(lines.join('\n'), ';');
    const { rows, failed } = mapRows(table, { ...picked(table), date: 0, title: 1, amount: 2, dateFormat: 'iso', decimal: '.' }, none, 'EUR');
    assert.deepEqual(rows.map((r) => r.title), ['Shop 2', 'Shop 3'], lines[0]);
    assert.deepEqual(failed, above.map(([line, title]) => ({ line, problem: 'above', title })), lines[0]);
  }
});

test('an account line below the header does not become the header (#4022)', () => {
  const table = readTable('Datum;Text;Betrag\nGiro;Hauptkonto;EUR\n02.01.2026;Miete;-800,00\n03.01.2026;Laden;-3,50\nSpar;Tagesgeld;EUR\n02.01.2026;Zins;1,00', ';');
  assert.deepEqual(table.header, ['Datum', 'Text', 'Betrag']);
  assert.deepEqual(mapRows(table, { ...picked(table), date: 0, dateFormat: 'dmy', decimal: ',' }, none, 'EUR').rows.map((r) => r.title), ['Miete', 'Laden', 'Zins']);
});

test('lines with a date and an unreadable amount above the chosen header are reported too (#4022)', () => {
  const lines = ['Datum;Text;Betrag', '02.01.2026;Miete;800,00 S', '03.01.2026;Laden;3,50 S', 'Februar;Text;Betrag', '02.02.2026;Lohn;800,00 H', 'Kontostand;28.02.2026;100,00'];
  const table = readTable(lines.join('\n'), ';');
  const { rows, failed } = mapRows(table, { ...picked(table), date: 0, title: 1, amount: 2, dateFormat: 'dmy', decimal: ',' }, none, 'EUR');
  const said = [...rows, ...failed].map((r) => r.title);
  for (const title of ['Miete', 'Laden', 'Lohn']) assert.ok(said.includes(title), title);
});

test('the period of the statement above the table is no booking and not reported (#4022)', () => {
  const rows = ['02.12.2026;03.12.2026;Shop 1;Food;-3,50', '04.12.2026;05.12.2026;Shop 2;Food;-4,00', '06.12.2026;07.12.2026;Shop 3;Food;-5,00'];
  for (const preamble of [['Zeitraum;01.12.2026 - 28.12.2026'], ['Von:;01.12.2026;', 'Bis:;28.12.2026;']]) {
    const table = readTable([...preamble, 'Buchung;Wertstellung;Text;Art;Betrag', ...rows].join('\n'), ';');
    const parsed = mapRows(table, { ...picked(table, 4), date: 0, title: 2, dateFormat: 'dmy', decimal: ',' }, none, 'EUR');
    assert.deepEqual([parsed.rows.length, parsed.failed], [3, []], preamble[0]);
  }
});

test('an amount with its currency is not taken for the description', () => {
  assert.equal(guessMapping(readTable('Date;Text;Amount\n2026-01-13;Wage;+8778,52 EUR\n')).title, 1);
});

test('the amount column is asked, never guessed: none of these files says which sign spending has', () => {
  for (const [what, text] of [
    ['one signed column', 'Datum;Text;Betrag\n13.01.2026;Bakery;-3,50\n14.01.2026;Wage;20,00\n'],
    ['only the debit side filled', 'Datum;Text;Soll;Haben\n13.01.2026;Bakery;3,50;\n14.01.2026;Grocer;20,00;\n'],
    ['the same with a reversal', 'Datum;Text;Soll;Haben\n13.01.2026;Bakery;3,50;\n14.01.2026;Refund;-5,00;\n'],
    ['a card statement', 'Date;Text;Amount\n13.01.2026;Bakery;3,50\n14.01.2026;Payment;-200,00\n'],
    ['the side in a column of its own', 'Datum;Text;Betrag;S/H\n13.01.2026;Bakery;3,50;S\n14.01.2026;Refund;-3,50;S\n'],
    ['whole amounts beside an overdrawn balance', 'Datum;Text;Betrag;Saldo\n13.01.2026;Bakery;-3;-96,50\n14.01.2026;Wage;20;-76,50\n'],
  ]) {
    const m = guessMapping(readTable(text));
    assert.deepEqual([m.amount, m.debit, m.credit], [null, null, null], what);
    assert.ok(missingChoices(m).includes('amount'), what);
  }
});

/* PROPERTIES OVER GENERATED FILES (docs/SCOPE.md, "No fuzzing harness"): this parser is
 * fed files from arbitrary sources. The generator is seeded, so a failure names
 * a seed that brings the same file back. */

/** @param {number} seed */
function generator(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const int = (/** @type {number} */ min, /** @type {number} */ max) => min + Math.floor(next() * (max - min + 1));
  return { int, pick: (/** @type {readonly any[]} */ list) => list[int(0, list.length - 1)] };
}
/** @typedef {ReturnType<typeof generator>} Gen */

/** @param {number} runs @param {(g: Gen) => void} check */
function forSeeds(runs, check) {
  for (let seed = 1; seed <= runs; seed++) {
    try { check(generator(seed)); } catch (err) {
      throw new Error(`seed ${seed}: ${err instanceof Error ? err.message : err}`, { cause: err });
    }
  }
}

const dayOf = (/** @type {Gen} */ g) => ({ y: g.int(2000, 2039), m: g.int(1, 12), d: g.int(1, 28) });
const two = (/** @type {number} */ n) => String(n).padStart(2, '0');

/** Cents the way a bank writes them. @param {number} cents @param {string} decimal @param {Gen} g */
function written(cents, decimal, g) {
  const thousands = g.pick(['', decimal === ',' ? '.' : ',']);
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+$)/g, thousands);
  const number = `${whole}${decimal}${two(abs % 100)}`;
  const signed = cents < 0 ? g.pick([`-${number}`, `${number}-`, `(${number})`, `\u2212${number}`]) : g.pick([number, `+${number}`]);
  return g.pick([signed, `${signed} EUR`]);
}

const TEXT_PARTS = ['Bakery', 'Grocer', 'Müller & Co', ';', ',', '\t', '"', '""', '\n', "'", '=1+1', '5,00', ' ', 'S', '€'];
/** A description with at least one word in it. @param {Gen} g */
const description = (g) => `Shop ${Array.from({ length: g.int(0, 5) }, () => g.pick(TEXT_PARTS)).join('')}x`;
const quoted = (/** @type {string} */ value) => `"${value.replace(/"/g, '""')}"`;

test('property: a written file is read back row by row, with the cents, the day and the text', () => {
  forSeeds(400, (g) => {
    const delimiter = g.pick([';', ',', '\t']);
    const decimal = g.pick([',', '.']);
    const eol = g.pick(['\n', '\r\n']);
    const expected = Array.from({ length: g.int(1, 12) }, () => {
      const { y, m, d } = dayOf(g);
      return { date: `${y}-${two(m)}-${two(d)}`, cents: g.int(-500000000, 500000000), title: description(g) };
    });
    const lines = expected.map((r) => [r.date, quoted(r.title), quoted(written(r.cents, decimal, g))].join(delimiter));
    const text = `${g.pick(['', '\uFEFF'])}${['Date', 'Text', 'Amount'].join(delimiter)}${eol}${lines.join(eol)}${g.pick(['', eol])}`;
    const table = readTable(text, delimiter);
    const mapping = /** @type {any} */ ({ ...guessMapping(table), date: 0, title: 1, amount: 2, dateFormat: 'iso', decimal, identity: [0, 1, 2] });
    const { rows, failed } = mapRows(table, mapping, none, 'EUR');
    assert.deepEqual(failed, []);
    assert.deepEqual(
      rows.map((r) => [r.date, Math.round(r.amount * 100), r.title]),
      expected.map((r) => [r.date, r.cents || 0, r.title.replace(/\s*\n\s*/g, ' ').trim()]),
    );
  });
});

/** How banks lay out the same movements, and the columns a person picks for it. */
const LAYOUTS = /** @type {Record<string, { header: string, cells: (cents: number, w: (c: number) => string) => string[], pick: [any, number][] }>} */ ({
  signed: { header: 'Betrag', cells: (c, w) => [w(c)], pick: [['amount', 2]] },
  balance: { header: 'Betrag;Saldo', cells: (c, w) => [w(c), w(-c)], pick: [['amount', 2]] },
  pair: { header: 'Soll;Haben', cells: (c, w) => (c < 0 ? [w(-c), ''] : ['', w(c)]), pick: [['debit', 2], ['credit', 3]] },
  // Money back in the debit column itself.
  reversals: { header: 'Soll;Haben', cells: (c, w) => [w(-c), ''], pick: [['debit', 2], ['credit', 3]] },
  signedReversals: { header: 'Soll;Haben', cells: (c, w) => [w(c), ''], pick: [['debit', 2], ['credit', 3]] },
  signedPair: { header: 'Soll;Haben', cells: (c, w) => (c < 0 ? [w(c), ''] : ['', w(c)]), pick: [['debit', 2], ['credit', 3]] },
  card: { header: 'Betrag', cells: (c, w) => [w(-c)], pick: [['debit', 2]] },
});

test('property: every layout is asked for its amount, and the picked columns keep spending apart from income', () => {
  const read = Object.fromEntries(Object.keys(LAYOUTS).map((name) => [name, 0]));
  forSeeds(700, (g) => {
    const name = g.pick(Object.keys(LAYOUTS));
    const { header, cells, pick } = LAYOUTS[name];
    // Spending is the majority: a column of mostly reversals says nothing about its usual sign.
    const expected = Array.from({ length: g.int(1, 8) }, (_, i) => (i % 4 === 3 && g.int(0, 1) ? 1 : -1) * g.int(1, 9999999));
    const lines = expected.map((cents, i) => ['2026-01-13', `Shop number ${i}`, ...cells(cents, (c) => written(c, ',', g))].join(';'));
    const table = readTable(`Datum;Text;${header}\n${lines.join('\n')}\n`);
    let mapping = guessMapping(table);
    assert.deepEqual([mapping.amount, mapping.debit, mapping.credit], [null, null, null]);
    for (const [role, index] of pick) mapping = assignColumn(table, mapping, role, index);
    // Only a signed column of one or two bookings is asked for.
    if (missingChoices(mapping).length) {
      assert.deepEqual([missingChoices(mapping), name.startsWith('signed'), expected.length < 3], [['debitSign'], true, true]);
      mapping = chooseNotation(table, mapping, 'debitSign', '-1');
    }
    const { rows, failed } = mapRows(table, mapping, none, 'EUR');
    assert.deepEqual(failed, [], `${name}: ${lines.join(' | ')}`);
    assert.deepEqual(rows.map((r) => Math.round(r.amount * 100)), expected, name);
    read[name]++;
  });
  for (const [name, count] of Object.entries(read)) assert.ok(count > 50, `${name}: only ${count} files`);
});

test('property: no file throws, every record is a row or a failure, and rows keep the limits of the server', () => {
  const pieces = [...TEXT_PARTS, 'Date', 'Amount', '13.01.2026', '2026-02-30', '01/02/26', '-1.234,56', '1,234.56', '(2.00)', '1e9', '-', '\r', '\r\n', '\u0000', '\uFEFF', 'x'.repeat(300)];
  let imported = 0;
  forSeeds(3000, (g) => {
    // Noise alone never looks like a table: half the lines are rows, whole or with noise in them.
    const noise = () => Array.from({ length: g.int(0, 6) }, () => g.pick(pieces) + g.pick(['', ';'])).join('');
    const row = () => ['13.01.2026', g.pick([noise(), 'Shop']), g.pick([noise(), '-1.234,56'])].join(';');
    const text = Array.from({ length: g.int(0, 15) }, () => g.pick([noise, row])() + '\n').join('');
    const { table, mapping } = readFile(text, []);
    const column = () => (table.header.length ? g.int(0, table.header.length - 1) : null);
    const last = table.header.length ? picked(table, table.header.length - 1) : mapping;
    const any = /** @type {any} */ ({ ...mapping, date: mapping.date ?? column(), title: column(), amount: column(), dateFormat: g.pick(['iso', 'dmy', 'mdy']), decimal: g.pick([',', '.']), identity: [0] });
    for (const m of [last, any]) {
      if (missingChoices(m).length) continue;
      const { rows, failed } = mapRows(table, m, none, 'EUR');
      assert.equal(rows.length + failed.length, table.records.length + table.passedOver.length);
      imported += rows.length;
      for (const r of rows) {
        assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(new Date(`${r.date}T00:00:00Z`).toISOString().startsWith(r.date), 'a day that exists');
        assert.ok(Number.isSafeInteger(Math.round(r.amount * 100)));
        assert.ok(r.title.length > 0 && r.title.length <= 200);
      }
    }
  });
  assert.ok(imported > 100, `only ${imported} rows were read: the generator misses the parser`);
});

test('property: bytes and mapping files from anywhere are read or refused, never thrown', () => {
  const values = [null, -1, 0, 1, 99, 1.5, 'iso', ';', ',', '\t', [], [0, 99, 'x'], {}];
  const sound = { delimiter: ';', date: 0, title: 1, amount: 2, debit: null, credit: null, category: null, subcategory: null, status: null, currency: null, dateFormat: 'dmy', decimal: ',', identity: [0, 1, 2] };
  const good = 'Datum;Text;Betrag\n13.01.2026;Bakery;-3,50\n';
  let applied = 0;
  forSeeds(1000, (g) => {
    const bytes = Uint8Array.from({ length: g.int(0, 200) }, () => g.pick([g.int(0, 255), 0x3b, 0x22, 0x0a, 0x31]));
    // A sound table with noise below it, or noise alone.
    const text = g.pick(['', good, good]) + decodeBytes(bytes);
    const { table } = readFile(text, []);
    // A sound mapping with up to three fields broken.
    const mapping = /** @type {any} */ ({ ...sound });
    for (let i = g.int(0, 3); i > 0; i--) mapping[g.pick(Object.keys(sound))] = g.pick(values);
    const file = JSON.stringify({ format: 'yuvomi-budget-mapping', version: 1, header: g.pick([table.header, table.header, values, null]), mapping: g.pick([mapping, mapping, mapping, null, []]) });
    for (const content of [file, text]) {
      const loaded = loadedMapping(content, text, table);
      if (typeof loaded === 'string') continue;
      for (const i of loaded.mapping.identity) assert.ok(i >= 0 && i < loaded.table.header.length);
      if (missingChoices(loaded.mapping).length) continue;
      const { rows, failed } = mapRows(loaded.table, loaded.mapping, none, 'EUR');
      assert.equal(rows.length + failed.length, loaded.table.records.length);
      applied++;
    }
  });
  assert.ok(applied > 100, `only ${applied} loaded mappings were applied to rows`);
});
