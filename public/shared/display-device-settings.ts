/** Per-display values (#2436). No DOM/storage dependency: shared API validation. */
export const DISPLAY_DEVICE_DEFAULTS = Object.freeze({
  night_from: 22, night_until: 6, idle_seconds: 300, show_clock: true, cover_photo: false,
  night_only: false,
});
/** "Never" (#2590): the idle timer starts no screensaver. A step like the others, stored as 0. */
const DISPLAY_IDLE_NEVER = 0;
export const DISPLAY_IDLE_STEPS = Object.freeze([60, 120, 300, 600, 900, DISPLAY_IDLE_NEVER]);

/** The validated per-display settings. */
export type DisplayDeviceSettings = {
  night_from: number;
  night_until: number;
  idle_seconds: number;
  show_clock: boolean;
  cover_photo: boolean;
  night_only: boolean;
  /** Carried only when on (#2126): settings without it stay readable by older builds. */
  slow_zoom?: true;
};

const hour = (value: number): boolean => Number.isInteger(value) && value >= 0 && value <= 23;

export function normalizeDisplayDeviceSettings(raw: Record<string, unknown> | unknown[] | null | undefined): DisplayDeviceSettings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  // Settings saved before #2590 have no `night_only`; without this default the
  // tablet would drop them all and fall back to its own.
  const { slow_zoom: zoom = false, ...rest } = raw as Record<string, unknown>;
  const value: Record<string, unknown> = Object.hasOwn(rest, 'night_only') ? rest : { ...rest, night_only: false };
  if (Object.keys(value).length !== Object.keys(DISPLAY_DEVICE_DEFAULTS).length
      || !hour(value.night_from as number) || !hour(value.night_until as number) || value.night_from === value.night_until
      || !DISPLAY_IDLE_STEPS.includes(value.idle_seconds as number)
      || typeof value.show_clock !== 'boolean' || typeof value.cover_photo !== 'boolean'
      || typeof value.night_only !== 'boolean' || typeof zoom !== 'boolean') return null;
  const settings = Object.fromEntries(Object.keys(DISPLAY_DEVICE_DEFAULTS).map((key): [string, unknown] => [key, value[key]])) as DisplayDeviceSettings;
  return zoom ? { ...settings, slow_zoom: true } : settings;
}

export function parseDisplayDeviceSettings(raw: string): DisplayDeviceSettings | null {
  try { return normalizeDisplayDeviceSettings(JSON.parse(raw)); } catch { return null; }
}
