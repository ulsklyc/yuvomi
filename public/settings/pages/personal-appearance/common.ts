/**
 * Module: appearance sheet, shared parts
 * Purpose: the preferences the sheet works on, storage that may be missing, the error line
 *          and the hint line of a row, for the parts settings/pages/personal-appearance.ts lists.
 * Dependencies: /i18n.js.
 */
import { t } from '/i18n.js';

export type AppearancePreferences = {
  currency?: string;
  date_format?: string;
  time_format?: string;
  region?: string | null;
  language?: string | null;
  language_auto?: string;
  timezone?: string | null;
  timezone_effective?: string | null;
  module_colors?: Record<string, { light?: string; dark?: string }>;
  large_text?: boolean;
  offModules?: string[];
};

export function safeStorageGet(key: string, fallback: string | null = null): string | null {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function safeStorageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable in private or restricted browser contexts.
  }
}

export function safeStorageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Storage can be unavailable in private or restricted browser contexts.
  }
}

export function showError(element: HTMLElement | null, message: string): void {
  if (!element) return;
  element.textContent = message || t('common.errorGeneric');
  element.hidden = false;
}

export function clearError(element: HTMLElement | null): void {
  if (!element) return;
  element.textContent = '';
  element.hidden = true;
}

/** Setzt den Text einer Hinweiszeile (per id), wenn es sie gibt. */
export function setHint(container: HTMLElement, id: string, text: string): void {
  const hint = container.querySelector(`#${id}`);
  if (hint) hint.textContent = text;
}
