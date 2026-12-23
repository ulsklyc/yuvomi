/**
 * Module: account sheet, shared parts
 * Purpose: the error line of a card and the shape of a refused request, for the parts of
 *          the account sheet (settings/pages/personal-account.ts lists them).
 * Dependencies: /i18n.js.
 */
import { t } from '/i18n.js';

/** What a refused request or a failed picture carries. */
export type ApiFailure = { status?: number; data?: { reason?: string } | null; name?: string; sentence?: string; message?: string };

export function showError(element: HTMLElement | null | undefined, message: string) {
  if (!element) return;
  element.textContent = message || t('common.errorGeneric');
  element.hidden = false;
}

export function clearError(element: HTMLElement | null | undefined) {
  if (!element) return;
  element.textContent = '';
  element.hidden = true;
}
