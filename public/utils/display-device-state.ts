/** Browser-session override for a paired display; never writes personal storage. */
import { normalizeDisplayDeviceSettings } from '../shared/display-device-settings.ts';
import type { DisplayDeviceSettings } from '../shared/display-device-settings.ts';

// Session-local override. Never copy display choices over a person's localStorage.
let current: DisplayDeviceSettings | null = null;
export function getDisplayDeviceSettings(): DisplayDeviceSettings | null { return current; }
export function applyDisplayDeviceSettings(value: Record<string, unknown> | unknown[] | null | undefined): boolean {
  const next = normalizeDisplayDeviceSettings(value);
  if (JSON.stringify(next) === JSON.stringify(current)) return false;
  current = next ? Object.freeze(next) : null;
  return true;
}
