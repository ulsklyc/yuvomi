/**
 * Test: reading a bank export (#1000), public/utils/bank-csv.ts
 * Run: node --test test/test-bank-csv.js
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeBytes, detectDelimiter, readTable, parseAmount, parseDate, guessDateFormat, guessDecimal,
  guessMapping, mapRows, missingChoices, mappingFile, readMappingFile, EXPORT_HEADER, headerKey, assignColumn, readFile,
  loadedMapping,
} from '../public/utils/bank-csv.ts';

const none = () => null;
const read = (/** @type {string} */ text, patch = {}) => {
  const table = readTable(text);
  return mapRows(table, { ...guessMapping(table), ...patch }, none);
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
  const { rows } = mapRows(table, guessMapping(table), none);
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
  assert.deepEqual(missingChoices(guessMapping(table)), ['dateFormat']);
});

test('debit and credit columns', () => {
  const table = readTable('Date;Text;Out;In\n2026-01-01;a;5,00;\n2026-01-02;b;;7,50\n2026-01-03;c;-2,00;0,00\n2026-01-04;d;;\n2026-01-05;e;1,00;1,00\n');
  const mapping = /** @type {any} */ ({ ...guessMapping(table), amount: null, debit: 2, credit: 3, title: 1, decimal: ',', identity: [0, 1] });
  const { rows, failed } = mapRows(table, mapping, none);
  assert.deepEqual(rows.map((r) => r.amount), [-5, 7.5, -2]);
  assert.deepEqual(failed.map((f) => f.problem), ['amount', 'amount']);
});

test('columns are guessed from the values; two money columns are asked for', () => {
  const one = guessMapping(readTable('A;B;C\n13.01.2026;Supermarket Example;-12,00\n'));
  assert.deepEqual([one.date, one.title, one.amount, one.dateFormat, one.decimal], [0, 1, 2, 'dmy', ',']);
  const two = guessMapping(readTable('A;B;C;D\n13.01.2026;Supermarket;-12,00;100,00\n'));
  assert.equal(two.amount, null);
});

test('the own export needs no choice, and its formula guard comes off', () => {
  const table = readTable(`﻿${EXPORT_HEADER.join(',')}\n2026-01-05,"'=1+1 bakery",-3.50,food,,No,Expected,"A"\n2026-01-06,"Private entry",-1.00,Private,,No,Booked,"B"\n`);
  const mapping = guessMapping(table);
  assert.deepEqual(missingChoices(mapping), []);
  const { rows, failed } = mapRows(table, mapping, (v) => (v === 'food' ? 'food' : null));
  assert.equal(rows[0].title, '=1+1 bakery');
  assert.equal(rows[0].pending, true);
  assert.deepEqual(failed.map((f) => f.problem), ['category']);
});

test('the fingerprint does not depend on how the same value is written', () => {
  const a = read('Date;Text;Amount\n13.01.2026;shop;-1.000,00\n');
  const b = read('Date;Text;Amount\n13/01/26;shop;"-1000,00"\n');
  assert.equal(a.rows[0].key, b.rows[0].key);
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
  const { rows, failed } = mapRows(table, guessMapping(table), none);
  assert.deepEqual([rows.map((r) => r.title), failed], [['Bakery', 'Grocer'], []]);
});

test('a stray comma is not hidden by the empty field it pushes past the last column', () => {
  const table = readTable('Date,Text,Amount,Note\n2026-01-01,a,1.00,\n2026-01-02,b, 5,2.00,\n2026-01-03,c,3.00,\n');
  const { rows, failed } = mapRows(table, { ...guessMapping(table), title: 1, amount: 2, decimal: '.', identity: [1] }, none);
  assert.deepEqual(rows.map((r) => r.title), ['a', 'c']);
  assert.deepEqual(failed.map((f) => [f.line, f.problem]), [[3, 'columns']]);
});

test('a file without a header row loses no transaction', () => {
  const table = readTable('13.01.2026;Bakery;-3,50\n14.01.2026;Grocer;-20,00\n');
  assert.deepEqual(table.header, ['', '', '']);
  assert.deepEqual(mapRows(table, guessMapping(table), none).rows.map((r) => r.title), ['Bakery', 'Grocer']);
});

test('a second date column is not taken for money', () => {
  const m = guessMapping(readTable('Booked;Value;Text;Amount\n13.01.2026;14.01.26;Grocer;-20,00\n'));
  assert.deepEqual([m.date, m.amount, m.title], [0, 3, 2]);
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
