/**
 * Module: Settings - does this person need the sheet "AI apps"?
 * Purpose: holds the server's answer (`ai_apps_visible` of GET /preferences) for the sidebar and
 *          the search, and tells the sidebar when it changed. The sheet itself opens under its
 *          address either way.
 * Dependencies: none (the registry is also loaded by Node suites)
 */

let visible = false;
let listener: (() => void) | null = null;

export const aiAppsVisible = (): boolean => visible;

export function setAiAppsVisible(value: unknown): void {
  const next = value === true;
  if (next === visible) return;
  visible = next;
  listener?.();
}

/** The one sidebar that stands: a new one takes the place of the one before. */
export function onAiAppsVisibleChange(next: () => void): void {
  listener = next;
}
