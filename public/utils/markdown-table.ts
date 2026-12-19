/**
 * Module: Markdown tables (GFM pipe tables)
 * Purpose: Parse, generate, mutate and serialize GFM Markdown tables cleanly
 *          without DOM or external dependencies.
 */

type TableAlign = 'left' | 'center' | 'right' | null;

export interface TableData {
  headers: string[];
  alignments: TableAlign[];
  rows: string[][];
}

export interface ParsedMarkdownTable extends TableData {
  startLine: number;
  endLine: number;
}

export const MIN_TABLE_COLS = 1;
export const MAX_TABLE_COLS = 12;
export const DEFAULT_TABLE_COLS = 3;

export const MIN_TABLE_ROWS = 1;
export const MAX_TABLE_ROWS = 50;
export const DEFAULT_TABLE_ROWS = 2;

const SEPARATOR_CELL_RE = /^:?-{3,}:?$/;
const BLOCK_BREAK_RE = /^ {0,3}(?:#{1,3}\s+|>|(-{3,}|\*{3,}|_{3,})\s*$)/;

function hasUnescapedPipe(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') {
      i += 1;
      continue;
    }
    if (line[i] === '|') return true;
  }
  return false;
}

/**
 * Splits a single GFM table row into unescaped, trimmed cells.
 * Returns null if the line contains no unescaped pipe.
 */
function splitTableCells(line: string): string[] | null {
  const trimmed = String(line ?? '').trim();
  if (!trimmed || !hasUnescapedPipe(trimmed)) return null;

  let start = 0;
  let end = trimmed.length;
  if (trimmed[start] === '|') start += 1;
  if (end > start && trimmed[end - 1] === '|') {
    let slashes = 0;
    for (let i = end - 2; i >= start && trimmed[i] === '\\'; i--) slashes += 1;
    if (slashes % 2 === 0) end -= 1;
  }

  const cells: string[] = [];
  let current = '';
  for (let i = start; i < end; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && i + 1 < end && trimmed[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Parses a GFM separator row (`| --- | :--- | :---: | ---: |`).
 * Requires at least one pipe so a horizontal rule `---` is never misread as a table.
 */
function parseSeparatorRow(line: string): TableAlign[] | null {
  const cells = splitTableCells(line);
  if (!cells || cells.length === 0) return null;

  const alignments: TableAlign[] = [];
  for (const cell of cells) {
    if (!SEPARATOR_CELL_RE.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) alignments.push('center');
    else if (left) alignments.push('left');
    else if (right) alignments.push('right');
    else alignments.push(null);
  }
  return alignments;
}

function normalizeRow(cells: string[], colCount: number): string[] {
  const out = cells.slice(0, colCount);
  while (out.length < colCount) out.push('');
  return out;
}

/**
 * Parses a GFM Markdown table starting at `startIndex` inside `lines`.
 */
export function parseMarkdownTableAt(lines: readonly string[], startIndex: number): ParsedMarkdownTable | null {
  if (startIndex < 0 || startIndex + 1 >= lines.length) return null;
  const headerLine = lines[startIndex];
  const sepLine = lines[startIndex + 1];
  if (BLOCK_BREAK_RE.test(headerLine)) return null;

  const headers = splitTableCells(headerLine);
  const alignments = parseSeparatorRow(sepLine);
  if (!headers || !alignments || headers.length !== alignments.length || headers.length === 0) {
    return null;
  }

  const rows: string[][] = [];
  let endLine = startIndex + 1;
  for (let i = startIndex + 2; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || BLOCK_BREAK_RE.test(line)) break;
    const cells = splitTableCells(line);
    if (!cells) break;
    rows.push(normalizeRow(cells, headers.length));
    endLine = i;
  }

  return { startLine: startIndex, endLine, headers, alignments, rows };
}

/**
 * Finds all GFM Markdown tables in `content` in document order.
 */
export function findMarkdownTables(content: string | null | undefined): ParsedMarkdownTable[] {
  if (!content) return [];
  const lines = String(content).replace(/\r\n?/g, '\n').split('\n');
  const tables: ParsedMarkdownTable[] = [];
  for (let i = 0; i < lines.length; i++) {
    const parsed = parseMarkdownTableAt(lines, i);
    if (!parsed) continue;
    tables.push(parsed);
    i = parsed.endLine;
  }
  return tables;
}

/**
 * Escapes cell text for a single-line GFM table row.
 */
function escapeTableCell(value: string): string {
  return String(value ?? '')
    .replace(/\r\n?|\n/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function separatorCellFor(align: TableAlign): string {
  if (align === 'center') return ':---:';
  if (align === 'left') return ':---';
  if (align === 'right') return '---:';
  return '---';
}

/**
 * Serializes a table back into clean GFM pipe-table syntax.
 */
export function serializeMarkdownTable(table: TableData): string {
  const colCount = Math.max(1, table.headers.length);
  const headers = normalizeRow(table.headers, colCount);
  const alignments: TableAlign[] = Array.from({ length: colCount }, (_, i) => table.alignments[i] ?? null);
  const formatRow = (cells: string[]) => `| ${cells.map(escapeTableCell).join(' | ')} |`;

  const lines = [
    formatRow(headers),
    `| ${alignments.map(separatorCellFor).join(' | ')} |`,
    ...table.rows.map((row) => formatRow(normalizeRow(row, colCount))),
  ];
  return lines.join('\n');
}

function clampInt(value: number, min: number, max: number, fallback: number): number {
  const n = Number.parseInt(String(value), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Builds a fresh GFM table with 1 header row and `dataRows` empty data rows.
 */
export function createMarkdownTable(
  cols: number,
  dataRows: number,
  headerLabel: (colNumber: number) => string = (n) => `Column ${n}`,
): string {
  const safeCols = clampInt(cols, MIN_TABLE_COLS, MAX_TABLE_COLS, DEFAULT_TABLE_COLS);
  const safeRows = clampInt(dataRows, MIN_TABLE_ROWS, MAX_TABLE_ROWS, DEFAULT_TABLE_ROWS);
  const headers = Array.from({ length: safeCols }, (_, i) => headerLabel(i + 1));
  const alignments: TableAlign[] = Array.from({ length: safeCols }, () => null);
  const rows = Array.from({ length: safeRows }, () => Array.from({ length: safeCols }, () => ''));
  return serializeMarkdownTable({ headers, alignments, rows });
}

export function canInsertRowAbove(rowIndex: number): boolean {
  return rowIndex >= 0;
}

export function canDeleteTableRow(table: TableData, rowIndex: number): boolean {
  return rowIndex >= 0 && rowIndex < table.rows.length && table.rows.length > 1;
}

export function canDeleteTableColumn(table: TableData): boolean {
  return table.headers.length > 1;
}

export function updateTableCell(table: TableData, rowIndex: number, colIndex: number, value: string): TableData {
  if (colIndex < 0 || colIndex >= table.headers.length) return table;
  if (rowIndex === -1) {
    const headers = table.headers.slice();
    headers[colIndex] = value;
    return { headers, alignments: table.alignments.slice(), rows: table.rows.map((r) => r.slice()) };
  }
  if (rowIndex < 0 || rowIndex >= table.rows.length) return table;
  const rows = table.rows.map((r, i) => {
    if (i !== rowIndex) return r.slice();
    const copy = normalizeRow(r, table.headers.length);
    copy[colIndex] = value;
    return copy;
  });
  return { headers: table.headers.slice(), alignments: table.alignments.slice(), rows };
}

export function insertTableRow(table: TableData, rowIndex: number, position: 'above' | 'below'): TableData {
  if (rowIndex < 0 && position === 'above') return table;
  const empty = Array.from({ length: table.headers.length }, () => '');
  const rows = table.rows.map((r) => normalizeRow(r, table.headers.length));
  const insertAt = rowIndex < 0
    ? 0
    : Math.min(rows.length, Math.max(0, position === 'above' ? rowIndex : rowIndex + 1));
  rows.splice(insertAt, 0, empty);
  return { headers: table.headers.slice(), alignments: table.alignments.slice(), rows };
}

export function insertTableColumn(
  table: TableData,
  colIndex: number,
  position: 'before' | 'after',
  headerText = '',
): TableData {
  if (table.headers.length >= MAX_TABLE_COLS) return table;
  const insertAt = Math.min(
    table.headers.length,
    Math.max(0, position === 'before' ? colIndex : colIndex + 1),
  );
  const headers = table.headers.slice();
  headers.splice(insertAt, 0, headerText);
  const alignments = table.alignments.slice();
  alignments.splice(insertAt, 0, null);
  const rows = table.rows.map((r) => {
    const copy = normalizeRow(r, table.headers.length);
    copy.splice(insertAt, 0, '');
    return copy;
  });
  return { headers, alignments, rows };
}

export function deleteTableRow(table: TableData, rowIndex: number): TableData {
  if (!canDeleteTableRow(table, rowIndex)) return table;
  const rows = table.rows.filter((_, i) => i !== rowIndex).map((r) => r.slice());
  return { headers: table.headers.slice(), alignments: table.alignments.slice(), rows };
}

export function deleteTableColumn(table: TableData, colIndex: number): TableData {
  if (!canDeleteTableColumn(table) || colIndex < 0 || colIndex >= table.headers.length) return table;
  const headers = table.headers.filter((_, i) => i !== colIndex);
  const alignments = table.alignments.filter((_, i) => i !== colIndex);
  const rows = table.rows.map((r) => normalizeRow(r, table.headers.length).filter((_, i) => i !== colIndex));
  return { headers, alignments, rows };
}

/**
 * Replaces the `tableIndex`-th Markdown table in `content` while keeping all
 * surrounding lines and original line endings intact.
 */
export function replaceMarkdownTable(
  content: string,
  tableIndex: number,
  updater: (table: ParsedMarkdownTable) => TableData,
): string {
  const tables = findMarkdownTables(content);
  const target = tables[tableIndex];
  if (!target) return content;

  const updated = updater(target);
  const parts = String(content).split(/(\r\n|\n|\r)/);
  const eol = parts.find((p, i) => i % 2 === 1) ?? '\n';
  const before = parts.slice(0, target.startLine * 2).join('');
  const after = parts.slice(target.endLine * 2 + 1).join('');
  const serialized = serializeMarkdownTable(updated).split('\n').join(eol);
  return `${before}${serialized}${after}`;
}
