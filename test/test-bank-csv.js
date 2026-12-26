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

test('an amount column is guessed only where a minus sign proves that it carries the sign', () => {
  // A month of nothing but spending: only the debit column is filled, without a sign.
  const spending = guessMapping(readTable('Datum;Text;Soll;Haben\n13.01.2026;Bakery;3,50;\n14.01.2026;Grocer;20,00;\n'));
  assert.deepEqual([spending.amount, spending.debit, spending.credit], [null, null, null]);
  assert.ok(missingChoices(spending).includes('amount'), 'asked, not imported as income');
  // An unsigned amount with the side in a column of its own.
  assert.equal(guessMapping(readTable('Datum;Text;Betrag;S/H\n13.01.2026;Bakery;3,50;S\n')).amount, null);
  // Whole amounts beside a balance with decimals.
  assert.equal(guessMapping(readTable('Datum;Text;Betrag;Saldo\n13.01.2026;Bakery;-3;96,50\n')).amount, null);
  // One minus is enough, in every way banks write it.
  for (const raw of ['-3,50', '3,50-', '(3,50)', '\u22123,50']) {
    assert.equal(guessMapping(readTable(`Datum;Text;Betrag\n13.01.2026;Bakery;${raw}\n14.01.2026;Wage;20,00\n`)).amount, 2, raw);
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
    const { rows, failed } = mapRows(table, mapping, none);
    assert.deepEqual(failed, []);
    assert.deepEqual(
      rows.map((r) => [r.date, Math.round(r.amount * 100), r.title]),
      expected.map((r) => [r.date, r.cents || 0, r.title.replace(/\s*\n\s*/g, ' ').trim()]),
    );
  });
});

test('property: what is imported without a question never turns spending into income', () => {
  forSeeds(400, (g) => {
    const paired = g.pick([true, false]);
    const expected = Array.from({ length: g.int(1, 8) }, () => (g.int(0, 3) ? -1 : 1) * g.int(1, 9999999));
    const lines = expected.map((cents, i) => {
      const abs = written(Math.abs(cents), ',', g).replace('+', '');
      const cells = paired ? (cents < 0 ? [abs, ''] : ['', abs]) : [written(cents, ',', g)];
      return ['2026-01-13', `Shop number ${i}`, ...cells].join(';');
    });
    const table = readTable(`${paired ? 'Datum;Text;Soll;Haben' : 'Datum;Text;Betrag'}\n${lines.join('\n')}\n`);
    const mapping = guessMapping(table);
    if (missingChoices(mapping).length) return; // the person is asked
    assert.deepEqual(mapRows(table, mapping, none).rows.map((r) => Math.sign(r.amount)), expected.map(Math.sign));
  });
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
    const any = /** @type {any} */ ({ ...mapping, date: mapping.date ?? column(), title: column(), amount: column(), dateFormat: g.pick(['iso', 'dmy', 'mdy']), decimal: g.pick([',', '.']), identity: [0] });
    for (const m of [mapping, any]) {
      if (missingChoices(m).length) continue;
      const { rows, failed } = mapRows(table, m, none);
      assert.equal(rows.length + failed.length, table.records.length);
      imported += rows.length;
      for (const r of rows) {
        assert.match(r.date, /^\d{4}-\d{2}-\d{2}$/);
        assert.ok(new Date(`${r.date}T00:00:00Z`).toISOString().startsWith(r.date), 'a day that exists');
        assert.ok(Number.isSafeInteger(Math.round(r.amount * 100)));
        assert.ok(r.title.length > 0 && r.title.length <= 200);
        assert.ok(r.key.length <= 2000);
      }
    }
  });
  assert.ok(imported > 100, `only ${imported} rows were read: the generator misses the parser`);
});

test('property: bytes and mapping files from anywhere are read or refused, never thrown', () => {
  const values = [null, -1, 0, 1, 99, 1.5, 'iso', ';', ',', '\t', [], [0, 99, 'x'], {}];
  forSeeds(1000, (g) => {
    const bytes = Uint8Array.from({ length: g.int(0, 200) }, () => g.pick([g.int(0, 255), 0x3b, 0x22, 0x0a, 0x31]));
    const text = decodeBytes(bytes);
    const { table } = readFile(text, []);
    const mapping = Object.fromEntries(['delimiter', 'date', 'amount', 'debit', 'credit', 'title', 'category', 'dateFormat', 'decimal', 'identity'].map((k) => [k, g.pick(values)]));
    const file = JSON.stringify({ format: 'yuvomi-budget-mapping', version: 1, header: g.pick([table.header, values, null]), mapping: g.pick([mapping, null, []]) });
    for (const content of [file, text]) {
      const loaded = loadedMapping(content, text, table);
      if (typeof loaded === 'string') continue;
      for (const i of loaded.mapping.identity) assert.ok(i >= 0 && i < loaded.table.header.length);
      if (!missingChoices(loaded.mapping).length) mapRows(loaded.table, loaded.mapping, none);
    }
  });
});
