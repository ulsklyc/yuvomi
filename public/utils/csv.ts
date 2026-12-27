/**
 * Module: CSV reading
 * Purpose: pure, DOM-free reading of a CSV file: encoding, separator, records.
 *          decodeBytes(), parseCsv() and closingQuote() are the ones of
 *          utils/bank-csv.ts (#1000), so the two can become one file when both
 *          are in; `row` (as a spreadsheet counts) is new here.
 * Dependencies: none
 */

export type Delimiter = ',' | ';' | '\t';
export interface CsvRecord { line: number; row: number; cells: string[] }

const DELIMITERS: Delimiter[] = [';', ',', '\t'];

/** UTF-8 (with or without BOM); anything that is not valid UTF-8 is Windows-1252. */
export function decodeBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/* RFC 4180 with two allowances: a quote inside an unquoted field is text, and a
 * quoted field that never closes is read as text too, so one broken line costs
 * that line and not the rest of the file. */
export function parseCsv(text: string, delimiter: Delimiter): CsvRecord[] {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = '';
  let line = 1;
  let startLine = 1;
  let row = 0;
  const endRecord = () => {
    cells.push(cell);
    row += 1;
    if (cells.some((c) => c.trim() !== '')) records.push({ line: startLine, row, cells });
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

/** The separator that cuts the header row, the first of the file, into the most columns.
 *  A file of one column gets the tab, so a comma in a name cuts nothing. */
export function headerDelimiter(text: string): Delimiter {
  let best: { delimiter: Delimiter; width: number } = { delimiter: '\t', width: 1 };
  for (const delimiter of DELIMITERS) {
    const width = parseCsv(text, delimiter)[0]?.cells.length ?? 0;
    if (width > best.width) best = { delimiter, width };
  }
  return best.delimiter;
}
