/**
 * Module: Markdown table insert dialog
 * Purpose: Asks for initial columns and data rows over an open editor modal
 *          so the shared Markdown toolbar can insert a formatted GFM table.
 * Dependencies: lit-html, /i18n.js, /utils/html.ts, /components/modal.js,
 *               /utils/lit-draw.ts, /utils/markdown-table.ts
 */

import { html } from 'lit-html';
import { t } from '/i18n.js';
import { REQUIRED_MARK } from '/utils/html.ts';
import { askOverModal, openModal, reportFieldError, clearFieldError } from '/components/modal.js';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import {
  DEFAULT_TABLE_COLS,
  DEFAULT_TABLE_ROWS,
  MAX_TABLE_COLS,
  MAX_TABLE_ROWS,
  MIN_TABLE_COLS,
  MIN_TABLE_ROWS,
} from '/utils/markdown-table.ts';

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
