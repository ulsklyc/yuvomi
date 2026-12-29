/**
 * Module: bank CSV reading (#1000)
 * Purpose: pure, DOM-free reading of a bank export: encoding, separator, header
 *          row, dates and amounts, and the rows the import sends. Money is
 *          counted in integer cents. No bank is known here: what cannot be told
 *          from the file itself is left empty and the dialog asks.
 * Dependencies: none
 */

type DateFormat = 'iso' | 'dmy' | 'mdy';
type Decimal = '.' | ',';
type Sign = 1 | -1;
/** What the values of the picked amount columns tell, or the person says. */
export type NotationField = 'decimal' | 'debitSign' | 'creditSign';
export type Delimiter = ',' | ';' | '\t';

export type ColumnRole = 'date' | 'amount' | 'debit' | 'credit' | 'title' | 'category' | 'currency';
export interface SavedMapping { header_key: string; mapping: unknown }
interface CsvRecord { line: number; cells: string[] }
/**
 * `header` names are all empty when the file has no header row; `rowWidth` is what most rows have.
 * `passedOver`: bookings above the header. They are not read, but mapRows() reports them.
 */
export interface CsvTable { delimiter: Delimiter; header: string[]; rowWidth: number; records: CsvRecord[]; passedOver: CsvRecord[] }

/** Which column (index into the header) plays which part; `null`: not in the file. */
export interface Mapping {
  delimiter: Delimiter;
  date: number | null;
  amount: number | null;
  debit: number | null;
  credit: number | null;
  title: number | null;
  category: number | null;
  subcategory: number | null;
  /** Only the own export: `Expected` marks an entry that has not happened yet. */
  status: number | null;
  /** The currency of each row. Optional: many files hold one only and do not name it. */
  currency: number | null;
  dateFormat: DateFormat | '';
  decimal: Decimal | '';
  /** The sign a usual booking carries in that column; the other one is a reversal. */
  debitSign: Sign | null;
  creditSign: Sign | null;
  /** Filled in without the file showing it (whole amounts, a column with hardly a booking): not known to the next file. */
  assumed: NotationField[];
  /** Read from the open file, assumed or shown: read again after every choice. What a person chose or saved is not listed. */
  fromFile: NotationField[];
  /** The columns whose values make an entry the same entry on the next import. */
  identity: number[];
}

type RowProblem = 'above' | 'columns' | 'date' | 'amount' | 'title' | 'category' | 'currency';

interface ImportRow {
  line: number;
  date: string;
  /** In the main currency unit, exact to the cent. */
  amount: number;
  title: string;
  category: string;
  subcategory: string;
  pending: boolean;
  key: string;
  /** Whether the file itself says the currency (a code or "€"; "$" is every dollar); without it the one in `key` is only the household's or the account's of that day. */
  names_currency: boolean;
}

export interface FailedRow { line: number; problem: RowProblem; title: string }

export const MAX_IMPORT_BYTES = 1024 * 1024;
export const MAX_IMPORT_ROWS = 3000;
const MAX_TITLE_LENGTH = 200;
const DELIMITERS: Delimiter[] = [';', ',', '\t'];

/** UTF-8 (with or without BOM); anything that is not valid UTF-8 is Windows-1252. */
export function decodeBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/* RFC 4180 with two allowances for what banks write: a quote inside an unquoted
 * field is text, and a quoted field that never closes is read as text too, so
 * one broken line costs that line and not the rest of the file. */
function parseCsv(text: string, delimiter: Delimiter): CsvRecord[] {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = '';
  let line = 1;
  let startLine = 1;
  const endRecord = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== '')) records.push({ line: startLine, cells });
    cells = [];
    cell = '';
  };
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '"' && cell === '') {
      const end = closingQuote(source, i + 1, delimiter);
      if (end !== -1) {
        const body = source.slice(i + 1, end);
        cell = body.replace(/""/g, '"');
        line += body.split('\n').length - 1;
        i = end;
        continue;
      }
    }
    if (ch === delimiter) {
      cells.push(cell);
      cell = '';
    } else if (ch === '\n') {
      endRecord();
      line += 1;
      startLine = line;
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || cells.length) endRecord();
  return records;
}

/** The quote that ends a quoted field: not doubled, and followed by a separator or the end. */
function closingQuote(source: string, from: number, delimiter: Delimiter): number {
  for (let i = from; i < source.length; i++) {
    if (source[i] !== '"') continue;
    if (source[i + 1] === '"') { i++; continue; }
    const next = source[i + 1];
    return next === undefined || next === '\n' || next === delimiter ? i : -1;
  }
  return -1;
}

const endsEmpty = (cells: string[]) => !cells[cells.length - 1].trim();
const holdsDate = (cells: string[]) => cells.some((c) => isDate(c.trim()));

/** The column count most records share, among those with at least two. */
function commonWidth(widths: number[]): { width: number; count: number } {
  const counts = new Map<number, number>();
  for (const width of widths) {
    if (width > 1) counts.set(width, (counts.get(width) ?? 0) + 1);
  }
  let best = { width: 0, count: 0 };
  for (const [width, count] of counts) {
    if (count > best.count || (count === best.count && width > best.width)) best = { width, count };
  }
  return best;
}

export function detectDelimiter(text: string): Delimiter {
  let best: { delimiter: Delimiter; count: number; width: number } = { delimiter: ',', count: 0, width: 0 };
  for (const delimiter of DELIMITERS) {
    const records = parseCsv(text, delimiter);
    // Counted as they stand, and without the empty field some rows end in: split
    // over two widths, the true separator would lose to the decimal comma.
    for (const widths of [records.map((r) => r.cells.length), records.map((r) => r.cells.length - (endsEmpty(r.cells) ? 1 : 0))]) {
      const { width, count } = commonWidth(widths);
      if (count > best.count || (count === best.count && width > best.width)) best = { delimiter, count, width };
    }
  }
  return best.delimiter;
}

/** Whether a record looks like a header: it names columns. Most subtotals do not, they have an amount or one word alone. */
const namesColumns = (cells: string[]) => !holdsDate(cells)
  && cells.filter((c) => c.trim()).length > 1 && !cells.some((c) => bareNumber(c));

/**
 * The header is the first record with the common column count, so the account
 * details many banks put above the table are passed over. Some banks end only
 * the header or only the rows in a separator: the line above the first such
 * record is then the header. A "header" that holds a date is a transaction.
 */
export function readTable(text: string, delimiter: Delimiter = detectDelimiter(text)): CsvTable {
  const records = parseCsv(text, delimiter);
  const { width } = commonWidth(records.map((r) => r.cells.length));
  let at = records.findIndex((r) => r.cells.length === width);
  if (at === -1) return { delimiter, header: [], rowWidth: 0, records: [], passedOver: [] };
  const rowsEndEmpty = records.slice(at).every((r) => r.cells.length !== width || endsEmpty(r.cells));
  // Bookings above the first usual row stay in, whatever their width and whatever stands
  // between them (a subtotal): mapRows() reads or reports them. Above a line that looks like
  // a header only what is a booking beyond doubt counts: the date where the bookings below
  // have it, an amount, about as many columns. Then that line was a subtotal in words.
  const dateAt = records.slice(at).find((r) => r.cells.length > 1 && holdsDate(r.cells))?.cells.findIndex((c) => isDate(c.trim())) ?? 0;
  const isBooking = (cells: string[]) => isDate((cells[dateAt] ?? '').trim())
    && Math.abs(cells.length - width) <= 1 && cells.some((c) => !isDate(c.trim()) && bareNumber(c));
  // The nearest line that names the date and a column of numbers is the header, and nothing above it
  // is read: a subtotal does not do both. Without such a column in sight it has to name them all.
  const usual = records.filter((r) => r.cells.length === width && isDate((r.cells[dateAt] ?? '').trim())).map((r) => r.cells);
  const numbersAt = Array.from({ length: width }, (_, c) => c).filter((c) => {
    const values = usual.map((cells) => cells[c].trim()).filter(Boolean);
    return values.length > 0 && values.every((v) => !isDate(v) && bareNumber(v));
  });
  const names = (cell = '') => cell.trim() !== '' && !/\d/.test(cell);
  const isHeader = (cells: string[]) => namesColumns(cells) && (numbersAt.length
    ? names(cells[dateAt]) && numbersAt.some((c) => names(cells[c]))
    : cells.filter((c) => c.trim()).length >= (rowsEndEmpty ? width - 1 : width));
  let belowHeader = true;
  for (let i = at; i >= 0 && !isHeader(records[i].cells); i--) {
    const { cells } = records[i];
    if (namesColumns(cells)) belowHeader = false;
    else if (cells.length > 1 && holdsDate(cells) && (belowHeader || isBooking(cells))) { at = i; belowHeader = true; }
  }
  // An account line as wide as the table passes isHeader() too: go on to the header next to the
  // bookings. A booking in between (the opening balance) is passed over only when a line above it has
  // currencies where the amounts are and the one below has none. Otherwise the line below may be a
  // subtotal in words or the next month. Where only the shape decides, `passedOver` says what was left out.
  // A line that comes again was the header the first time.
  const counted = new Set<CsvRecord>();
  if (isHeader(records[at].cells)) {
    const known = supportedCurrencies();
    const isCurrency = (cell = '') => known.includes(cell.trim());
    const isAccountLine = (cells: string[]) => {
      const filled = numbersAt.map((c) => cells[c] ?? '').filter((cell) => cell.trim());
      return filled.length > 0 && filled.every(isCurrency);
    };
    // A date alone is no booking where no line with a number has one: the period of the statement.
    const holdsNumber = (cells: string[]) => cells.some((c) => !isDate(c.trim()) && bareNumber(c));
    const datesAt = Array.from({ length: width }, (_, c) => c)
      .filter((c) => records.some((r) => holdsNumber(r.cells) && isDate((r.cells[c] ?? '').trim())));
    const lastBookingAt = records.findLastIndex((r) => r.cells.length > 1 && holdsDate(r.cells));
    let accountLine = isAccountLine(records[at].cells);
    const lineKey = (cells: string[]) => headerKey(cells).replace(/(,"")+]$/, ']');
    const passed = new Map([[lineKey(records[at].cells), at]]);
    let bookings = 0;
    for (let i = at + 1; i < lastBookingAt; i++) {
      const { cells } = records[i];
      const fits = cells.length === width || (cells.length === width - 1 && rowsEndEmpty)
        || (cells.length === width + 1 && endsEmpty(cells));
      if (fits && isHeader(cells)) {
        // The account named below the column names: a file of several accounts.
        if (!bookings && isAccountLine(cells) && !isAccountLine(records[at].cells)) { accountLine = true; continue; }
        const first = passed.get(lineKey(cells));
        if (first !== undefined) { at = first; break; }
        if (bookings && (bookings > 1 || !accountLine || numbersAt.some((c) => isCurrency(cells[c])))) break;
        accountLine = !bookings && (accountLine || isAccountLine(cells));
        at = i;
        passed.set(lineKey(cells), i);
        bookings = 0;
      } else if (cells.length > 1 && (holdsNumber(cells) || (datesAt.length ? datesAt.some((c) => isDate((cells[c] ?? '').trim())) : holdsDate(cells)))) {
        bookings += 1;
        counted.add(records[i]);
      }
    }
  }
  let header = records[at].cells;
  // Only a transaction can have its header above it; anything else there is preamble.
  const above = holdsDate(header) ? records[at - 1]?.cells : undefined;
  if (above?.length === width - 1 && rowsEndEmpty) {
    header = above;
    at -= 1;
  } else if (above?.length === width + 1 && endsEmpty(above)) {
    header = above.slice(0, width);
    at -= 1;
  }
  const headerless = holdsDate(header);
  // The empty field after a last separator is no column when other bookings end without it.
  const someEndShort = rowsEndEmpty && records.some((r) => r.cells.length === width - 1 && holdsDate(r.cells));
  const columns = someEndShort && (headerless || endsEmpty(header)) ? width - 1 : width;
  // Above the header, a line is a booking when it was counted as one, by its shape, or by a date
  // where the bookings below have theirs (its amount may be unreadable). The period of the statement
  // is mostly narrower than the table and is none.
  const datesBelow = Array.from({ length: width }, (_, c) => c)
    .filter((c) => records.slice(at + 1).some((r) => r.cells.length > 1 && isDate((r.cells[c] ?? '').trim())));
  const isPassedOver = (record: CsvRecord) => counted.has(record) || isBooking(record.cells)
    || (record.cells.length > 1 && Math.abs(record.cells.length - width) <= 1 && datesBelow.some((c) => isDate((record.cells[c] ?? '').trim())));
  return {
    delimiter,
    header: headerless ? Array(columns).fill('') : header.slice(0, columns).map((c) => c.trim()),
    rowWidth: width,
    records: records.slice(headerless ? at : at + 1),
    passedOver: records.slice(0, at).filter(isPassedOver),
  };
}

/** What identifies a file format: its header row. */
export function headerKey(header: string[]): string {
  return JSON.stringify(header.map((c) => c.trim().toLowerCase()));
}

/** A day that exists, or null. */
function dayKey(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const ISO_DATE = /^(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})(?:[ T].*)?$/;
const PART_DATE = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4}|\d{2})(?:[ T,].*)?$/;

export function parseDate(raw: string, format: DateFormat): string | null {
  const value = raw.trim();
  if (format === 'iso') {
    const m = ISO_DATE.exec(value);
    return m ? dayKey(Number(m[1]), Number(m[2]), Number(m[3])) : null;
  }
  const m = PART_DATE.exec(value);
  if (!m) return null;
  const year = m[4].length === 2 ? 2000 + Number(m[4]) : Number(m[4]);
  const [day, month] = format === 'dmy' ? [m[1], m[3]] : [m[3], m[1]];
  return dayKey(year, Number(month), Number(day));
}

const isDate = (value: string) => (['iso', 'dmy', 'mdy'] as const).some((format) => parseDate(value, format) !== null);

/** The date format the values themselves prove; null when it has to be asked. */
export function guessDateFormat(values: string[]): DateFormat | null {
  const filled = values.map((v) => v.trim()).filter(Boolean);
  if (filled.some((v) => ISO_DATE.test(v))) return 'iso';
  let dayFirst = false;
  let monthFirst = false;
  for (const value of filled) {
    const m = PART_DATE.exec(value);
    if (!m) continue;
    if (Number(m[1]) > 12) dayFirst = true;
    if (Number(m[3]) > 12) monthFirst = true;
  }
  if (dayFirst === monthFirst) return null;
  return dayFirst ? 'dmy' : 'mdy';
}

/** The number without currency, spaces and sign, and the sign. */
function bareNumber(raw: string): { digits: string; negative: boolean } | null {
  let value = raw.trim()
    .replace(/\u2212/g, '-')
    .replace(/[\s\u00a0\u202f'’]/g, '')
    .replace(/^([+-]?)(?:[A-Z]{3}|[€$£¥])/, '$1')
    .replace(/(?:[A-Z]{3}|[€$£¥])$/, '');
  let negative = false;
  if (/^\(.*\)$/.test(value)) { negative = true; value = value.slice(1, -1); }
  const sign = /^[+-]|[+-]$/.exec(value)?.[0];
  if (sign) {
    negative = negative || sign === '-';
    value = value.startsWith(sign) ? value.slice(1) : value.slice(0, -1);
  }
  value = value.replace(/^[€$£¥]/, '');
  return /^[\d.,]*\d[\d.,]*$/.test(value) ? { digits: value, negative } : null;
}

/** The code or symbol an amount carries, if any. */
const currencyIn = (amount: string) => /[A-Z]{3}|[€$£¥]/.exec(amount)?.[0] ?? '';

/** Whether a code or symbol can stand for this currency; "$" does for every dollar. */
function namesCurrency(name: string, currency: string): boolean {
  if (name.toUpperCase() === currency) return true;
  const symbol = new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
    .formatToParts(0).find((part) => part.type === 'currency')?.value;
  return Boolean(symbol?.includes(name));
}

/** An amount in integer cents, or null when it is not one in this notation. */
export function parseAmount(raw: string, decimal: Decimal): number | null {
  const bare = bareNumber(raw);
  if (!bare) return null;
  const thousands = decimal === '.' ? ',' : '\\.';
  const point = decimal === '.' ? '\\.' : ',';
  const m = new RegExp(`^(\\d{1,3}(?:${thousands}\\d{3})+|\\d*)(?:${point}(\\d*))?$`).exec(bare.digits);
  if (!m) return null;
  const fraction = (m[2] ?? '').replace(/0+$/, '');
  if (fraction.length > 2) return null;
  const whole = m[1].replace(/\D/g, '') || '0';
  if (whole.length > 12) return null;
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return bare.negative && cents !== 0 ? -cents : cents;
}

/** The decimal separator the values themselves prove; null when it has to be asked. */
export function guessDecimal(values: string[]): Decimal | null {
  const seen = new Set<Decimal>();
  let separators = false;
  for (const value of values) {
    const digits = bareNumber(value)?.digits;
    if (!digits || !/[.,]/.test(digits)) continue;
    separators = true;
    const last = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','));
    const mark = digits[last] as Decimal;
    const after = digits.length - last - 1;
    const other: Decimal = mark === '.' ? ',' : '.';
    if (digits.includes(other) || after === 1 || after === 2) seen.add(mark);
    else if (digits.indexOf(mark) !== last) seen.add(other);
  }
  if (seen.size === 1) return [...seen][0];
  // Whole numbers read the same either way.
  return separators ? null : '.';
}

export const EXPORT_HEADER = ['Date', 'Title', 'Amount', 'Category', 'Subcategory', 'Recurring', 'Status', 'Created by', 'Currency'];
const EXPORT_CURRENCY = EXPORT_HEADER.indexOf('Currency');

/** Exports made before the currency column (#3785) lack only that last one. */
export function isOwnExport(header: string[]): boolean {
  return [EXPORT_HEADER, EXPORT_HEADER.slice(0, EXPORT_CURRENCY)].some((own) => headerKey(header) === headerKey(own));
}

function emptyMapping(delimiter: Delimiter): Mapping {
  return {
    delimiter, date: null, amount: null, debit: null, credit: null, title: null,
    category: null, subcategory: null, status: null, currency: null, dateFormat: '', decimal: '',
    debitSign: null, creditSign: null, assumed: [], fromFile: [], identity: [],
  };
}

/** Date, amount or debit/credit, and description: what a row is recognised by unless chosen otherwise. */
function defaultIdentity(m: Mapping): number[] {
  const columns = [m.date, m.amount, m.debit, m.credit, m.title].filter((c): c is number => c !== null);
  return [...new Set(columns)].sort((a, b) => a - b);
}

const column = (table: CsvTable, index: number) => table.records.map((r) => (r.cells[index] ?? '').trim());

/** Without the list (an old browser) currency codes are not told apart. */
function supportedCurrencies(): string[] {
  try { return Intl.supportedValuesOf('currency'); } catch { return []; }
}

function isCurrencyColumn(values: string[]): boolean {
  // Filled on some rows only, it is the original currency of a payment abroad.
  if (!values.length || !values.every((v) => /^[A-Z]{3}$/.test(v))) return false;
  const known = supportedCurrencies();
  return known.length > 0 && values.every((v) => known.includes(v));
}

/** What can be told from the file alone. Everything else stays empty and is asked. */
export function guessMapping(table: CsvTable): Mapping {
  const mapping = emptyMapping(table.delimiter);
  if (isOwnExport(table.header)) {
    Object.assign(mapping, { date: 0, title: 1, amount: 2, category: 3, subcategory: 4, status: 6, dateFormat: 'iso', decimal: '.' });
    if (table.header.length > EXPORT_CURRENCY) mapping.currency = EXPORT_CURRENCY;
    mapping.identity = defaultIdentity(mapping);
    return mapping;
  }
  const columns = table.header.map((_, index) => {
    const values = column(table, index).filter(Boolean);
    const share = (test: (v: string) => boolean) => (values.length ? values.filter(test).length / values.length : 0);
    return {
      index,
      dates: share(isDate),
      // "3,50 EUR" is an amount, not a description.
      letters: share((v) => /\p{L}{2}/u.test(v) && bareNumber(v) === null),
      length: values.reduce((sum, v) => sum + v.length, 0) / (values.length || 1),
    };
  });
  mapping.date = columns.find((c) => c.dates >= 0.8)?.index ?? null;
  // The amount is never guessed. A debit column, a card statement that lists
  // purchases without a sign and a balance all look like a signed amount, a
  // reversal or an overdraft even brings the minus, and a wrong guess books
  // spending as income. It is asked once per format; the answer is saved.
  // Two such columns are the account's currency and the original one; asked, not guessed.
  const bookings = table.records.filter((r) => isDate((r.cells[mapping.date ?? -1] ?? '').trim()));
  const currencies = columns.filter(({ index }) => isCurrencyColumn(bookings.map((r) => (r.cells[index] ?? '').trim())));
  if (currencies.length === 1) mapping.currency = currencies[0].index;
  const text = columns.filter((c) => c.letters >= 0.5 && c.index !== mapping.date && c.index !== mapping.currency).sort((a, b) => b.length - a.length);
  mapping.title = text[0]?.index ?? null;
  return withGuessedNotation(table, mapping);
}

/** Longer than the header only as far as the file's rows usually are, or by one field, and empty there. */
function columnsFit(table: CsvTable, m: Mapping, cells: string[]): boolean {
  const width = table.header.length;
  const extra = cells.slice(width);
  // A stray separator pushes the last column out. Where no booking can do without that column, the
  // field pushed out would not be empty; anywhere else (a balance, a note) it could be, and hide a wrong amount.
  const lastNeeded = [m.date, m.title, m.amount].includes(width - 1);
  const fits = !extra.length || cells.length === table.rowWidth || (extra.length === 1 && lastNeeded);
  return cells.length >= width && fits && !extra.some((c) => c.trim());
}

/** The usual sign stands on at least this many bookings, and on this many times as many as the other. */
const CLEAR_MAJORITY = 3;

/**
 * The usual sign of a debit or credit column, or null when it has to be asked. A few
 * amounts without a sign are read as the common way to write a column, but do not
 * prove it; a few with a minus can be a signed column or refunds. Rows without a
 * date (a total), and rows mapRows() cannot read, have no say.
 */
function guessSign(table: CsvTable, m: Mapping, index: number): { sign: Sign | null; shown: boolean } {
  let plus = 0;
  let minus = 0;
  const read = (raw: string) => (m.decimal ? parseAmount(raw, m.decimal) : parseAmount(raw, ',') || parseAmount(raw, '.'));
  for (const { cells } of table.records) {
    const day = (cells[m.date ?? -1] ?? '').trim();
    const cents = read(cells[index] ?? '');
    if (!cents || !columnsFit(table, m, cells) || !(m.dateFormat ? parseDate(day, m.dateFormat) : isDate(day))) continue;
    if (cents < 0) minus += 1; else plus += 1;
  }
  if (!minus && plus < CLEAR_MAJORITY) return { sign: 1, shown: false };
  const clear = Math.max(plus, minus) >= CLEAR_MAJORITY * Math.max(1, Math.min(plus, minus));
  return { sign: clear ? (plus > minus ? 1 : -1) : null, shown: true };
}

/** Fills date format, decimal separator, signs and identity where they are still open. */
function withGuessedNotation(table: CsvTable, mapping: Mapping): Mapping {
  const next = { ...mapping, assumed: [...mapping.assumed], fromFile: [...mapping.fromFile] };
  const read = (field: NotationField, shown: boolean) => {
    next.fromFile.push(field);
    if (!shown) next.assumed.push(field);
  };
  if (!next.dateFormat && next.date !== null) next.dateFormat = guessDateFormat(column(table, next.date)) ?? '';
  if (!next.decimal) {
    const money = [next.amount, next.debit, next.credit].filter((c): c is number => c !== null);
    const values = money.flatMap((c) => column(table, c));
    if (money.length) next.decimal = guessDecimal(values) ?? '';
    // "-3" and "-5" read the same either way, "-1.500" in the next file does not.
    if (next.decimal) read('decimal', values.some((v) => /[.,]/.test(bareNumber(v)?.digits ?? '')));
  }
  for (const role of ['debit', 'credit'] as const) {
    const index = next[role];
    if (index === null || next[`${role}Sign`]) continue;
    const { sign, shown } = guessSign(table, next, index);
    next[`${role}Sign`] = sign;
    // Which rows can be read is open as long as one of these is.
    read(`${role}Sign`, shown && next.decimal !== '' && next.dateFormat !== '');
  }
  if (!next.identity.length) next.identity = defaultIdentity(next);
  return next;
}

/** What still has to be chosen before rows can be read. */
export function missingChoices(m: Mapping): Array<'date' | 'amount' | 'title' | 'dateFormat' | NotationField | 'identity'> {
  const missing: ReturnType<typeof missingChoices> = [];
  if (m.date === null) missing.push('date');
  if (m.amount === null && m.debit === null && m.credit === null) missing.push('amount');
  if (m.title === null) missing.push('title');
  if (!m.dateFormat) missing.push('dateFormat');
  if (!m.decimal) missing.push('decimal');
  if (m.debit !== null && !m.debitSign) missing.push('debitSign');
  if (m.credit !== null && !m.creditSign) missing.push('creditSign');
  if (!m.identity.length) missing.push('identity');
  return missing;
}

/**
 * A debit column takes money out and a credit column puts it in, whichever sign
 * the file usually writes there; a value with the other sign is a reversal and
 * goes the other way.
 */
function rowCents(cells: string[], m: Mapping): number | null {
  const decimal = m.decimal as Decimal;
  if (m.amount !== null) return parseAmount(cells[m.amount] ?? '', decimal);
  const side = (index: number | null) => {
    const raw = index === null ? '' : (cells[index] ?? '').trim();
    return raw ? parseAmount(raw, decimal) : undefined;
  };
  const debit = side(m.debit);
  const credit = side(m.credit);
  if (debit === null || credit === null || (debit === undefined && credit === undefined)) return null;
  if (debit && credit) return null;
  return debit ? -(m.debitSign ?? 1) * debit : (m.creditSign ?? 1) * (credit ?? 0);
}

/**
 * @param categoryKey  Resolves a value of the mapped category column to a
 *                     category key, with the cents of the row; null when there is
 *                     no such category.
 * @param currency     The one the entries will be in. An amount that names another
 *                     one, in its cell or its column, is not converted but reported.
 */
export function mapRows(
  table: CsvTable,
  m: Mapping,
  categoryKey: (value: string, cents: number) => string | null,
  currency: string,
): { rows: ImportRow[]; failed: FailedRow[] } {
  const rows: ImportRow[] = [];
  const failed: FailedRow[] = [];
  const own = isOwnExport(table.header);
  const above = table.passedOver.length;
  for (const [i, { line, cells }] of [...table.passedOver, ...table.records].entries()) {
    const text = (index: number | null) => (index === null ? '' : (cells[index] ?? '').trim());
    // The export puts a quote before text a spreadsheet would run; take it off again.
    const raw = own ? text(m.title).replace(/^'(?=[=+\-@\t\r])/, '') : text(m.title);
    const description = raw.replace(/\s*\n\s*/g, ' ');
    const title = description.slice(0, MAX_TITLE_LENGTH).trim();
    const fail = (problem: RowProblem) => failed.push({ line, problem, title });

    if (i < above) { fail('above'); continue; }
    if (!columnsFit(table, m, cells)) { fail('columns'); continue; }
    const date = parseDate(text(m.date), m.dateFormat as DateFormat);
    if (!date) { fail('date'); continue; }
    const cents = rowCents(cells, m);
    if (cents === null) { fail('amount'); continue; }
    const named = [text(m.currency), ...[m.amount, m.debit, m.credit].map((index) => currencyIn(text(index)))];
    if (named.some((name) => name && !namesCurrency(name, currency))) { fail('currency'); continue; }
    if (!title) { fail('title'); continue; }
    const rawCategory = text(m.category);
    const category = rawCategory ? categoryKey(rawCategory, cents) : '';
    if (category === null) { fail('category'); continue; }

    const identity = m.identity.map((index) => {
      if (index === m.date) return date;
      // In full, not as cut for the entry: the reference often stands at the end.
      if (index === m.title) return description;
      if (index === m.amount || index === m.debit || index === m.credit) {
        const value = text(index);
        return value ? String(parseAmount(value, m.decimal as Decimal)) : '';
      }
      return text(index).replace(/\s+/g, ' ');
    });
    rows.push({
      line,
      date,
      amount: cents / 100,
      title,
      category,
      subcategory: category ? text(m.subcategory) : '',
      pending: text(m.status) === 'Expected',
      // With the currency it is booked in, not the column naming it: choosing
      // another column must not make the rows already imported new ones.
      key: JSON.stringify([currency, ...identity]),
      names_currency: named.some((name) => name === '€' || /^[A-Z]{3}$/i.test(name)),
    });
  }
  return { rows, failed };
}

/* A saved mapping travels as a small file, so households can hand one to each
 * other; Yuvomi ships none. */
const FILE_FORMAT = 'yuvomi-budget-mapping';

export function mappingFile(header: string[], mapping: Mapping): string {
  return JSON.stringify({ format: FILE_FORMAT, version: 1, header, mapping }, null, 2);
}

/** A mapping from anywhere (file, server) checked against the header it is applied to. What it only assumed is open again. */
function cleanMapping(value: unknown, width: number): Mapping | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const delimiter = DELIMITERS.find((d) => d === v.delimiter);
  if (!delimiter) return null;
  const known = (field: NotationField) => (Array.isArray(v.assumed) && v.assumed.includes(field) ? null : v[field]);
  const sign = (x: unknown): Sign | null => (x === 1 || x === -1 ? x : null);
  const decimal = known('decimal');
  const at = (x: unknown) => (Number.isInteger(x) && (x as number) >= 0 && (x as number) < width ? x as number : null);
  return {
    delimiter,
    date: at(v.date), amount: at(v.amount), debit: at(v.debit), credit: at(v.credit), title: at(v.title),
    category: at(v.category), subcategory: at(v.subcategory), status: at(v.status), currency: at(v.currency),
    dateFormat: v.dateFormat === 'iso' || v.dateFormat === 'dmy' || v.dateFormat === 'mdy' ? v.dateFormat : '',
    decimal: decimal === '.' || decimal === ',' ? decimal : '',
    debitSign: sign(known('debitSign')), creditSign: sign(known('creditSign')), assumed: [], fromFile: [],
    identity: Array.isArray(v.identity) ? v.identity.filter((i) => at(i) !== null) as number[] : [],
  };
}

export function readMappingFile(text: string, header: string[]): Mapping | 'other-format' | 'invalid' {
  let data: any;
  try { data = JSON.parse(text); } catch { return 'invalid'; }
  if (data?.format !== FILE_FORMAT || !Array.isArray(data.header)) return 'invalid';
  if (headerKey(data.header.map(String)) !== headerKey(header)) return 'other-format';
  return cleanMapping(data.mapping, header.length) ?? 'invalid';
}

/** What the file told is open again: another column or notation can make it tell something else. */
function withoutGuesses(mapping: Mapping): Mapping {
  const next: Mapping = { ...mapping, assumed: [], fromFile: [] };
  for (const field of mapping.fromFile) Object.assign(next, { [field]: field === 'decimal' ? '' : null });
  return next;
}

/** A column picked for a role, and what follows from it. */
export function assignColumn(table: CsvTable, mapping: Mapping, role: ColumnRole, index: number | null): Mapping {
  const ownIdentity = mapping.identity.join() !== defaultIdentity(mapping).join();
  const next: Mapping = { ...withoutGuesses(mapping), [role]: index };
  if (role === 'debit' || role === 'credit') next[`${role}Sign`] = null;
  // One sum column or a pair, never both.
  if (index !== null && role === 'amount') { next.debit = null; next.credit = null; }
  if (index !== null && (role === 'debit' || role === 'credit')) next.amount = null;
  // Fields the person picked themselves stay.
  if (!ownIdentity) next.identity = [];
  if (role === 'date') next.dateFormat = '';
  return withGuessedNotation(table, next);
}

/** A notation the person picked: from now on it is known, and what the file told without it is read again. */
export function chooseNotation(table: CsvTable, mapping: Mapping, field: 'dateFormat' | NotationField, value: string): Mapping {
  const chosen = field === 'decimal' || field === 'dateFormat' ? value : Number(value) || null;
  return withGuessedNotation(table, { ...withoutGuesses(mapping), [field]: chosen });
}

/** A saved mapping first: a person made it for exactly this header. Otherwise what the file tells. */
export function readFile(text: string, saved: SavedMapping[], delimiter?: Delimiter): { table: CsvTable; mapping: Mapping; recognised: boolean } {
  for (const entry of delimiter ? [] : saved) {
    const stored = cleanMapping(entry.mapping, JSON.parse(entry.header_key).length);
    if (!stored) continue;
    const table = readTable(text, stored.delimiter);
    if (headerKey(table.header) === entry.header_key) return { table, mapping: withGuessedNotation(table, stored), recognised: true };
  }
  const table = readTable(text, delimiter ?? detectDelimiter(text));
  return { table, mapping: guessMapping(table), recognised: isOwnExport(table.header) };
}

/** A mapping somebody handed over, applied to this file, or why it cannot be. */
export function loadedMapping(content: string, text: string, table: CsvTable): { table: CsvTable; mapping: Mapping } | 'other-format' | 'invalid' {
  // The separator the mapping was made with decides what the header is.
  let delimiter: Delimiter | undefined;
  try { delimiter = cleanMapping(JSON.parse(content).mapping, Number.MAX_SAFE_INTEGER)?.delimiter; } catch { /* reported below */ }
  const other = delimiter ? readTable(text, delimiter) : table;
  const read = readMappingFile(content, other.header);
  if (read === 'invalid' || read === 'other-format') return read;
  return { table: other, mapping: withGuessedNotation(other, read) };
}
