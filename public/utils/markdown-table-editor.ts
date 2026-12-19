/**
 * Module: Visual Markdown table editor, insert dialog and context menu
 * Purpose: Gives every Markdown textarea (notes and tasks) a dimension dialog
 *          for creating tables, a live visual table editor below the textarea,
 *          and interactive cell editing + context menus in rendered views.
 * Dependencies: lit-html, /i18n.js, /components/modal.js, /utils/lit-draw.ts,
 *               /utils/markdown-table.ts
 */

import { html, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.js';
import { askOverModal, openModal, reportFieldError, clearFieldError } from '/components/modal.js';
import { draw, elementsOf, fieldDefault, foreign } from '/utils/lit-draw.ts';
import {
  DEFAULT_TABLE_COLS,
  DEFAULT_TABLE_ROWS,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  MIN_TABLE_COLS,
  MIN_TABLE_ROWS,
  canDeleteTableColumn,
  canDeleteTableRow,
  canInsertRowAbove,
  deleteTableColumn,
  deleteTableRow,
  findMarkdownTables,
  insertTableColumn,
  insertTableRow,
  replaceMarkdownTable,
  updateTableCell,
} from '/utils/markdown-table.ts';
import type { ParsedMarkdownTable, TableData } from '/utils/markdown-table.ts';

export type TableAction =
  | 'insert-row-above'
  | 'insert-row-below'
  | 'insert-col-before'
  | 'insert-col-after'
  | 'delete-row'
  | 'delete-col';

export interface TableMenuItem {
  action: TableAction;
  icon: string;
  label: string;
  disabled: boolean;
  danger?: boolean;
  separatorBefore?: boolean;
}

/**
 * Computes the six structure actions and their enabled/disabled state for a cell.
 * `rowIndex === -1` identifies the header row.
 */
export function tableMenuItems(table: TableData, rowIndex: number): TableMenuItem[] {
  const canAddCol = table.headers.length < MAX_TABLE_COLS;
  const canAddRow = table.rows.length < MAX_TABLE_ROWS;
  return [
    {
      action: 'insert-row-above',
      icon: 'arrow-up',
      label: t('markdown.tableInsertRowAbove'),
      disabled: !canInsertRowAbove(rowIndex) || !canAddRow,
    },
    {
      action: 'insert-row-below',
      icon: 'arrow-down',
      label: t('markdown.tableInsertRowBelow'),
      disabled: !canAddRow,
    },
    {
      action: 'insert-col-before',
      icon: 'arrow-left',
      label: t('markdown.tableInsertColBefore'),
      disabled: !canAddCol,
      separatorBefore: true,
    },
    {
      action: 'insert-col-after',
      icon: 'arrow-right',
      label: t('markdown.tableInsertColAfter'),
      disabled: !canAddCol,
    },
    {
      action: 'delete-row',
      icon: 'trash-2',
      label: t('markdown.tableDeleteRow'),
      disabled: !canDeleteTableRow(table, rowIndex),
      danger: true,
      separatorBefore: true,
    },
    {
      action: 'delete-col',
      icon: 'trash-2',
      label: t('markdown.tableDeleteCol'),
      disabled: !canDeleteTableColumn(table),
      danger: true,
    },
  ];
}

/**
 * Applies a context-menu action to a table and returns the updated table data.
 */
export function applyTableAction(
  table: TableData,
  action: TableAction,
  rowIndex: number,
  colIndex: number,
  newHeaderText: string,
): TableData {
  switch (action) {
    case 'insert-row-above':
      return insertTableRow(table, rowIndex, 'above');
    case 'insert-row-below':
      return insertTableRow(table, rowIndex, 'below');
    case 'insert-col-before':
      return insertTableColumn(table, colIndex, 'before', newHeaderText);
    case 'insert-col-after':
      return insertTableColumn(table, colIndex, 'after', newHeaderText);
    case 'delete-row':
      return deleteTableRow(table, rowIndex);
    case 'delete-col':
      return deleteTableColumn(table, colIndex);
    default:
      return table;
  }
}

/**
 * Opens a compact modal over the currently open editor to ask for initial columns and data rows.
 * Returns `{ cols, rows }` on confirm or `null` on cancel/close.
 */
export function promptTableDimensions(): Promise<{ cols: number; rows: number } | null> {
  return askOverModal(() => new Promise<{ cols: number; rows: number } | null>((resolve) => {
    let settled = false;
    const finish = (result: { cols: number; rows: number } | null) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const view = html`
      <form class="md-table-insert-form" id="md-table-insert-form" novalidate>
        <div class="modal-grid modal-grid--2">
          <div class="form-group">
            <label class="form-label" for="md-table-cols">${t('markdown.tableColumnsLabel')}${foreign(REQUIRED_MARK)}</label>
            <input type="number" class="form-input" id="md-table-cols" name="cols"
                   min="${MIN_TABLE_COLS}" max="${MAX_TABLE_COLS}" step="1" required
                   ${fieldDefault(String(DEFAULT_TABLE_COLS))}>
          </div>
          <div class="form-group">
            <label class="form-label" for="md-table-rows">${t('markdown.tableRowsLabel')}${foreign(REQUIRED_MARK)}</label>
            <input type="number" class="form-input" id="md-table-rows" name="rows"
                   min="${MIN_TABLE_ROWS}" max="${MAX_TABLE_ROWS}" step="1" required
                   ${fieldDefault(String(DEFAULT_TABLE_ROWS))}>
            <small class="form-hint">${t('markdown.tableRowsHint')}</small>
          </div>
        </div>
        <div class="modal-panel__footer modal-panel__footer--plain">
          <button type="button" class="btn btn--secondary" id="md-table-cancel">${t('common.cancel')}</button>
          <button type="submit" class="btn btn--primary" id="md-table-confirm">${t('markdown.tableInsertAction')}</button>
        </div>
      </form>
    `;

    const handle = openModal({
      title: t('markdown.tableInsertTitle'),
      size: 'sm',
      dirtyGuard: false,
      initialFocus: '#md-table-cols',
      mount: (body: HTMLElement) => draw(body, view),
      onClose() {
        finish(null);
      },
      onSave(panel: HTMLElement) {
        const form = panel.querySelector<HTMLFormElement>('#md-table-insert-form');
        const colsInput = panel.querySelector<HTMLInputElement>('#md-table-cols');
        const rowsInput = panel.querySelector<HTMLInputElement>('#md-table-rows');
        const cancelBtn = panel.querySelector<HTMLButtonElement>('#md-table-cancel');

        cancelBtn?.addEventListener('click', () => {
          finish(null);
          handle.close({ force: true });
        });

        colsInput?.addEventListener('input', () => clearFieldError(colsInput));
        rowsInput?.addEventListener('input', () => clearFieldError(rowsInput));

        form?.addEventListener('submit', (e) => {
          e.preventDefault();
          const cols = Number.parseInt(colsInput?.value ?? '', 10);
          const rows = Number.parseInt(rowsInput?.value ?? '', 10);

          if (!Number.isInteger(cols) || cols < MIN_TABLE_COLS || cols > MAX_TABLE_COLS) {
            reportFieldError(colsInput, t('markdown.tableColumnsRangeError'));
            return;
          }
          if (!Number.isInteger(rows) || rows < MIN_TABLE_ROWS || rows > MAX_TABLE_ROWS) {
            reportFieldError(rowsInput, t('markdown.tableRowsRangeError'));
            return;
          }
          finish({ cols, rows });
          handle.close({ force: true });
        });
      },
    });
  }));
}

let activeContextMenu: HTMLElement | null = null;

function closeActiveContextMenu() {
  if (!activeContextMenu) return;
  const menu = activeContextMenu;
  activeContextMenu = null;
  if (typeof (menu as HTMLElement & { hidePopover?: () => void }).hidePopover === 'function') {
    try { (menu as HTMLElement & { hidePopover: () => void }).hidePopover(); } catch { /* already closed */ }
  }
  menu.remove();
}

function positionMenu(menu: HTMLElement, anchor: HTMLElement | null, point: { x: number; y: number } | null) {
  const pad = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const rect = menu.getBoundingClientRect();
  const w = rect.width || 220;
  const h = rect.height || 240;

  let left = pad;
  let top = pad;
  if (point) {
    left = point.x;
    top = point.y;
  } else if (anchor) {
    const a = anchor.getBoundingClientRect();
    left = a.right - w;
    top = a.bottom + 4;
    if (top + h > vh - pad && a.top - h - 4 >= pad) {
      top = a.top - h - 4;
    }
  }

  left = Math.max(pad, Math.min(left, vw - w - pad));
  top = Math.max(pad, Math.min(top, vh - h - pad));
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

/**
 * Opens a native Top-Layer Popover context menu for table structure actions.
 * Appended to the closest `.modal-panel` (or `document.body`) so it stays
 * inside any active modal focus trap while visually escaping overflow clipping.
 */
function openTableContextMenu({
  anchor,
  point = null,
  table,
  rowIndex,
  onAction,
}: {
  anchor: HTMLElement | null;
  point?: { x: number; y: number } | null;
  table: TableData;
  rowIndex: number;
  onAction: (action: TableAction) => void;
}) {
  closeActiveContextMenu();

  const items = tableMenuItems(table, rowIndex);
  const host = anchor?.closest<HTMLElement>('.modal-panel') ?? document.body;
  const [menu] = elementsOf(html`
    <div class="popover-menu md-table-context-menu" popover="auto" role="menu" aria-label="${t('markdown.tableActionsLabel')}">
      ${items.map((item) => html`
        ${item.separatorBefore ? html`<div class="popover-menu__separator" role="separator"></div>` : nothing}
        <button type="button" role="menuitem"
                class="popover-menu__item${item.danger ? ' popover-menu__item--danger' : ''}"
                data-table-action="${item.action}" ?disabled=${item.disabled}>
          <i data-lucide="${item.icon}" class="icon-md" aria-hidden="true"></i>
          <span>${item.label}</span>
        </button>
      `)}
    </div>
  `);

  host.append(menu);
  activeContextMenu = menu;

  const menuButtons = () => [...menu.querySelectorAll<HTMLButtonElement>('.popover-menu__item:not(:disabled)')];

  menu.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-table-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.tableAction as TableAction;
    closeActiveContextMenu();
    onAction(action);
  });

  menu.addEventListener('keydown', (e) => {
    const enabled = menuButtons();
    if (!enabled.length) return;
    const idx = enabled.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      enabled[(idx + 1) % enabled.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      enabled[(idx - 1 + enabled.length) % enabled.length].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      enabled[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      enabled[enabled.length - 1].focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeActiveContextMenu();
      anchor?.focus();
    }
  });

  menu.addEventListener('toggle', (e) => {
    const evt = e as Event & { newState?: string };
    if (evt.newState === 'closed' && activeContextMenu === menu) {
      activeContextMenu = null;
      menu.remove();
    }
  });

  const popoverEl = menu as HTMLElement & { showPopover?: () => void };
  if (typeof popoverEl.showPopover === 'function') {
    popoverEl.showPopover();
  } else {
    menu.classList.add('md-table-context-menu--fallback');
  }

  positionMenu(menu, anchor, point);
  menuButtons()[0]?.focus();
}

function dispatchInput(textarea: HTMLTextAreaElement) {
  if (typeof Event === 'function' && typeof textarea.dispatchEvent === 'function') {
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function renderLiveTableCard(table: ParsedMarkdownTable, tableIndex: number) {
  const menuLabel = t('markdown.tableActionsLabel');
  const cellTemplate = (value: string, rowIndex: number, colIndex: number, isHeader: boolean) => {
    const input = html`
      <div class="md-table-editor__cell-wrap">
        <input type="text" class="md-table-editor__cell-input"
               data-table-index="${tableIndex}" data-row="${rowIndex}" data-col="${colIndex}"
               aria-label="${isHeader ? t('markdown.tableColumnHeading', { n: colIndex + 1 }) : `${table.headers[colIndex] || t('markdown.tableColumnHeading', { n: colIndex + 1 })} (${rowIndex + 1})`}"
               .value=${live(value)}>
        <button type="button" class="row-action md-table-editor__cell-menu" data-table-menu-trigger="1"
                data-table-index="${tableIndex}" data-row="${rowIndex}" data-col="${colIndex}"
                aria-label="${menuLabel}" title="${menuLabel}">
          <i data-lucide="ellipsis" class="icon-sm" aria-hidden="true"></i>
        </button>
      </div>`;
    return isHeader
      ? html`<th class="md-table-editor__th">${input}</th>`
      : html`<td class="md-table-editor__td">${input}</td>`;
  };

  return html`
    <div class="md-table-editor" data-table-index="${tableIndex}">
      <div class="md-table-editor__head">
        <span class="md-table-editor__title">
          <i data-lucide="table" class="icon-sm" aria-hidden="true"></i>
          <span>${t('markdown.tableEditorLabel')}</span>
        </span>
      </div>
      <div class="md-table-editor__scroll">
        <table class="md-table-editor__grid">
          <thead>
            <tr>${table.headers.map((cell, c) => cellTemplate(cell, -1, c, true))}</tr>
          </thead>
          <tbody>
            ${table.rows.map((row, r) => html`
              <tr>${row.map((cell, c) => cellTemplate(cell, r, c, false))}</tr>
            `)}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

/**
 * Wires a live visual table editor directly underneath a Markdown `<textarea>`.
 * Hidden whenever the textarea contains no Markdown tables; stays bidirectionally
 * synchronized with `textarea.value`.
 */
export function wireMarkdownTableLiveEditor(root: ParentNode, textarea: HTMLTextAreaElement) {
  if (typeof document === 'undefined' || typeof textarea.after !== 'function') {
    return { sync: () => {}, focusTableCell: () => {} };
  }

  let region = root.querySelector<HTMLElement>('.md-table-live-region');
  if (!region) {
    region = document.createElement('div');
    region.className = 'md-table-live-region';
    region.hidden = true;
    textarea.after(region);
  }

  let suppressTextareaSync = false;

  const focusCell = (tableIndex: number, row: number, col: number) => {
    const selector = `.md-table-editor__cell-input[data-table-index="${tableIndex}"][data-row="${row}"][data-col="${col}"]`;
    const input = region?.querySelector<HTMLInputElement>(selector);
    if (input) {
      input.focus();
      input.select();
    }
  };

  const sync = () => {
    if (!region) return;
    const tables = findMarkdownTables(textarea.value);
    if (!tables.length) {
      region.hidden = true;
      region.replaceChildren();
      return;
    }
    region.hidden = false;
    draw(region, html`${tables.map((tbl, idx) => renderLiveTableCard(tbl, idx))}`);
  };

  const applyAction = (tableIndex: number, action: TableAction, rowIndex: number, colIndex: number) => {
    const tables = findMarkdownTables(textarea.value);
    const current = tables[tableIndex];
    if (!current) return;
    const nextColNumber = current.headers.length + 1;
    const next = replaceMarkdownTable(textarea.value, tableIndex, (tbl) => (
      applyTableAction(tbl, action, rowIndex, colIndex, t('markdown.tableColumnHeading', { n: nextColNumber }))
    ));
    if (next === textarea.value) return;
    suppressTextareaSync = true;
    textarea.value = next;
    dispatchInput(textarea);
    suppressTextareaSync = false;
    sync();

    let focusRow = rowIndex;
    let focusCol = colIndex;
    if (action === 'insert-row-above') focusRow = Math.max(0, rowIndex);
    else if (action === 'insert-row-below') focusRow = rowIndex < 0 ? 0 : rowIndex + 1;
    else if (action === 'insert-col-after') focusCol = colIndex + 1;
    else if (action === 'delete-row') focusRow = Math.min(rowIndex, Math.max(0, current.rows.length - 2));
    else if (action === 'delete-col') focusCol = Math.min(colIndex, Math.max(0, current.headers.length - 2));
    focusCell(tableIndex, focusRow, focusCol);
  };

  region.addEventListener('input', (e) => {
    const input = (e.target as Element).closest<HTMLInputElement>('.md-table-editor__cell-input');
    if (!input) return;
    const tableIndex = Number.parseInt(input.dataset.tableIndex ?? '', 10);
    const rowIndex = Number.parseInt(input.dataset.row ?? '', 10);
    const colIndex = Number.parseInt(input.dataset.col ?? '', 10);
    if (!Number.isInteger(tableIndex) || !Number.isInteger(rowIndex) || !Number.isInteger(colIndex)) return;

    const next = replaceMarkdownTable(textarea.value, tableIndex, (tbl) => (
      updateTableCell(tbl, rowIndex, colIndex, input.value)
    ));
    if (next === textarea.value) return;
    suppressTextareaSync = true;
    textarea.value = next;
    dispatchInput(textarea);
    suppressTextareaSync = false;
  });

  region.addEventListener('keydown', (e) => {
    const input = (e.target as Element).closest<HTMLInputElement>('.md-table-editor__cell-input');
    if (!input) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const tableIndex = Number.parseInt(input.dataset.tableIndex ?? '', 10);
      const rowIndex = Number.parseInt(input.dataset.row ?? '', 10);
      const colIndex = Number.parseInt(input.dataset.col ?? '', 10);
      const nextRow = rowIndex + 1;
      const nextInput = region?.querySelector<HTMLInputElement>(
        `.md-table-editor__cell-input[data-table-index="${tableIndex}"][data-row="${nextRow}"][data-col="${colIndex}"]`,
      );
      if (nextInput) {
        nextInput.focus();
        nextInput.select();
      }
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const tableIndex = Number.parseInt(input.dataset.tableIndex ?? '', 10);
      const rowIndex = Number.parseInt(input.dataset.row ?? '', 10);
      const colIndex = Number.parseInt(input.dataset.col ?? '', 10);
      const table = findMarkdownTables(textarea.value)[tableIndex];
      if (!table) return;
      openTableContextMenu({
        anchor: input,
        table,
        rowIndex,
        onAction: (action) => applyAction(tableIndex, action, rowIndex, colIndex),
      });
    }
  });

  region.addEventListener('contextmenu', (e) => {
    const wrap = (e.target as Element).closest<HTMLElement>('.md-table-editor__cell-wrap');
    const input = wrap?.querySelector<HTMLInputElement>('.md-table-editor__cell-input');
    if (!input) return;
    e.preventDefault();
    const tableIndex = Number.parseInt(input.dataset.tableIndex ?? '', 10);
    const rowIndex = Number.parseInt(input.dataset.row ?? '', 10);
    const colIndex = Number.parseInt(input.dataset.col ?? '', 10);
    const table = findMarkdownTables(textarea.value)[tableIndex];
    if (!table) return;
    openTableContextMenu({
      anchor: input,
      point: { x: e.clientX, y: e.clientY },
      table,
      rowIndex,
      onAction: (action) => applyAction(tableIndex, action, rowIndex, colIndex),
    });
  });

  region.addEventListener('click', (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>('[data-table-menu-trigger]');
    if (!btn) return;
    e.preventDefault();
    const tableIndex = Number.parseInt(btn.dataset.tableIndex ?? '', 10);
    const rowIndex = Number.parseInt(btn.dataset.row ?? '', 10);
    const colIndex = Number.parseInt(btn.dataset.col ?? '', 10);
    const table = findMarkdownTables(textarea.value)[tableIndex];
    if (!table) return;
    openTableContextMenu({
      anchor: btn,
      table,
      rowIndex,
      onAction: (action) => applyAction(tableIndex, action, rowIndex, colIndex),
    });
  });

  textarea.addEventListener('input', () => {
    if (suppressTextareaSync) return;
    sync();
  });

  sync();
  return { sync, focusTableCell: focusCell };
}

/**
 * Wires interactive cell editing and context menus on rendered Markdown tables
 * inside a reading pane (e.g. `.note-read-view` when the user may edit the note).
 */
export function wireInteractiveReadTables(
  readPane: HTMLElement,
  {
    getContent,
    applyContent,
  }: {
    getContent: () => string;
    applyContent: (nextContent: string) => void | Promise<void>;
  },
) {
  let editingCell: HTMLElement | null = null;

  const cellMeta = (el: Element | null) => {
    const cell = el?.closest<HTMLElement>('.note-md-table__cell--editable');
    const tableEl = cell?.closest<HTMLElement>('table.note-md-table[data-md-table-index]');
    if (!cell || !tableEl) return null;
    const tableIndex = Number.parseInt(tableEl.dataset.mdTableIndex ?? '', 10);
    const rowIndex = Number.parseInt(cell.dataset.mdRow ?? '', 10);
    const colIndex = Number.parseInt(cell.dataset.mdCol ?? '', 10);
    if (!Number.isInteger(tableIndex) || !Number.isInteger(rowIndex) || !Number.isInteger(colIndex)) return null;
    return { cell, tableIndex, rowIndex, colIndex };
  };

  const openCellMenu = (meta: { cell: HTMLElement; tableIndex: number; rowIndex: number; colIndex: number }, point: { x: number; y: number } | null) => {
    const content = getContent();
    const table = findMarkdownTables(content)[meta.tableIndex];
    if (!table) return;
    openTableContextMenu({
      anchor: meta.cell,
      point,
      table,
      rowIndex: meta.rowIndex,
      onAction: (action) => {
        const latest = getContent();
        const freshTable = findMarkdownTables(latest)[meta.tableIndex];
        if (!freshTable) return;
        const nextColNumber = freshTable.headers.length + 1;
        const next = replaceMarkdownTable(latest, meta.tableIndex, (tbl) => (
          applyTableAction(tbl, action, meta.rowIndex, meta.colIndex, t('markdown.tableColumnHeading', { n: nextColNumber }))
        ));
        if (next !== latest) void applyContent(next);
      },
    });
  };

  const startInlineEdit = (meta: { cell: HTMLElement; tableIndex: number; rowIndex: number; colIndex: number }) => {
    if (editingCell === meta.cell) return;
    const raw = meta.cell.dataset.mdRaw ?? '';
    editingCell = meta.cell;

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'note-md-table__inline-input';
    input.value = raw;
    input.setAttribute('aria-label', t('markdown.tableEditorLabel'));

    const textSpan = meta.cell.querySelector<HTMLElement>('.note-md-table__cell-text');
    if (textSpan) textSpan.hidden = true;
    meta.cell.classList.add('is-editing');
    meta.cell.prepend(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = (commit: boolean) => {
      if (finished) return;
      finished = true;
      editingCell = null;
      const nextValue = input.value;
      input.remove();
      meta.cell.classList.remove('is-editing');
      if (textSpan) textSpan.hidden = false;

      if (!commit || nextValue === raw) return;
      const latest = getContent();
      const next = replaceMarkdownTable(latest, meta.tableIndex, (tbl) => (
        updateTableCell(tbl, meta.rowIndex, meta.colIndex, nextValue)
      ));
      if (next !== latest) void applyContent(next);
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
        meta.cell.focus();
      }
    });
    input.addEventListener('blur', () => finish(true));
  };

  readPane.addEventListener('click', (e) => {
    const target = e.target as Element;
    const menuBtn = target.closest<HTMLElement>('[data-md-table-menu]');
    if (menuBtn) {
      e.preventDefault();
      e.stopPropagation();
      const meta = cellMeta(menuBtn);
      if (meta) openCellMenu(meta, null);
      return;
    }
    if (target.closest('a, input, button')) return;
    const meta = cellMeta(target);
    if (meta) startInlineEdit(meta);
  });

  readPane.addEventListener('contextmenu', (e) => {
    const meta = cellMeta(e.target as Element);
    if (!meta) return;
    e.preventDefault();
    openCellMenu(meta, { x: e.clientX, y: e.clientY });
  });

  readPane.addEventListener('keydown', (e) => {
    if ((e.target as Element).closest('input')) return;
    const meta = cellMeta(e.target as Element);
    if (!meta) return;
    if (e.key === 'Enter' || e.key === 'F2') {
      e.preventDefault();
      startInlineEdit(meta);
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      openCellMenu(meta, null);
    }
  });
}
