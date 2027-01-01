import { api } from '/api.js';
import { setAiAppsVisible } from '/settings/ai-apps-visibility.ts';

/**
 * Shared preferences access for the settings sheets.
 *
 * Nine sheets each fetched `GET /preferences` themselves; five sheet switches
 * cost five identical requests (Critique 2026-07-27). The cache holds the
 * pending request, not its result - parallel callers share the same response,
 * and an error discards it again instead of keeping a broken response.
 *
 * Scope is one settings visit: `resetPreferencesCache()` runs when a fresh
 * shell mounts. Write paths outside the settings (e.g. the widget configuration
 * on the dashboard) are covered as well, because the way there and back
 * remounts the shell.
 */
type WidgetPreference = { id: string; visible: boolean; order: number; size?: string; options?: Record<string, unknown> };

/**
 * The preferences as GET /preferences answers them (the `data` object; the fields and their
 * defaults: server/settings/registry.ts). Every field is optional: a wall display gets only
 * the display part. An answer without `data` is a failed load (#3553), not `{}`.
 */
export type HolidayExtraRegion = {
  country: string;
  subdivision: string | null;
  group: string | null;
  color: string;
};

export type Preferences = {
  visible_meal_types?: string[];
  meal_type_names?: Record<string, string>;
  currency?: string;
  date_format?: string;
  time_format?: string;
  week_start?: string;
  contact_name_order?: string;
  region?: string | null;
  timezone?: string | null;
  timezone_effective?: string;
  timezone_hint_dismissed?: boolean;
  language?: string | null;
  language_effective?: string;
  language_auto?: string;
  app_name?: string;
  dashboard_widgets?: WidgetPreference[];
  dashboard_today_glance?: boolean;
  dashboard_widgets_default?: WidgetPreference[] | null;
  dashboard_today_glance_default?: boolean;
  dashboard_follows_default?: boolean;
  dashboard_widgets_phone?: Array<Pick<WidgetPreference, 'id' | 'visible' | 'order'>> | null;
  dashboard_follows_phone_default?: boolean;
  disabled_modules?: string[];
  hidden_modules?: string[];
  module_order?: string[];
  module_colors?: Record<string, { light?: string; dark?: string }>;
  mobile_nav_order?: string[];
  large_text?: boolean;
  housekeeping_payment_tasks?: boolean;
  budget_mode?: string;
  budget_month_start?: number;
  calendar_default_duration?: number;
  calendar_default_reminders?: number[];
  calendar_default_assign_me?: boolean;
  calendar_default_target?: string;
  health_cycle_enabled?: boolean;
  health_cycle_enabled_user?: boolean;
  health_cycle_effective?: boolean;
  health_prevention_notify_caregivers?: boolean;
  rewards_require_approval?: boolean;
  tasks_subtasks_expanded?: boolean;
  tasks_show_creator?: boolean;
  /** The default reminder for tasks (#1036), minutes before; `off` or null = follow. */
  tasks_reminder_offset?: number | 'off' | null;
  tasks_reminder_offset_default?: number | null;
  tasks_default_points?: number;
  countdown_grace_days?: number;
  tasks_late_decay_enabled?: boolean;
  tasks_default_target?: string;
  tasks_default_visibility?: string;
  tasks_default_locked?: boolean;
  schedule_hidden_templates?: string[];
  weather_provider?: string | null;
  weather_lat?: string | null;
  weather_lon?: string | null;
  weather_city?: string;
  weather_units?: string;
  weather_auto_locate?: boolean;
  weather_user?: { lat: string | null; lon: string | null; city: string | null; units: string | null; auto_locate: boolean | null };
  weather_source?: { source: string; provider: string | null; lat: string | number | null; lon: string | number | null; city: string | null; units: string | null };
  holiday_country?: string | null;
  holiday_subdivision?: string | null;
  holiday_group?: string | null;
  holiday_show_public?: boolean;
  holiday_show_school?: boolean;
  holiday_public_color?: string;
  holiday_school_color?: string;
  holiday_extra_regions?: HolidayExtraRegion[];
  holiday_last_sync?: string | null;
  screensaver_enabled?: boolean;
  ai_connect_enabled?: boolean;
  ai_apps_visible?: boolean;
};

let pending: Promise<Preferences> | null = null;

export function resetPreferencesCache() {
  pending = null;
}

export function getPreferences(): Promise<Preferences> {
  if (!pending) {
    pending = api.get('/preferences')
      // #3553: eine 200-Antwort ohne `data` (z.B. unlesbarer Rumpf, etwa die
      // Login-Seite eines Proxys) ist ein Ladefehler, kein leeres Objekt -
      // sonst speichert das naechste Sheet sein Haekchen ueber den vorhandenen
      // ausgeblendeten Modulen und ihrer Reihenfolge.
      .then((response) => {
        if (!response?.data) throw new Error('preferences_unreadable');
        setAiAppsVisible(response.data.ai_apps_visible);
        return response.data;
      })
      .catch((error) => {
        pending = null;
        throw error;
      });
  }
  return pending;
}

/**
 * Writes preferences and discards the cache. Deliberately no merging of the
 * response: `PUT /preferences` returns a different, smaller excerpt than
 * `GET` - setting it as the cache would make fields disappear.
 */
export async function savePreferences(patch: Record<string, unknown>) {
  try {
    const response = await api.put('/preferences', patch);
    // #3591: a successful PUT always answers with `data`. A 200 without it (the
    // login page of a proxy) never reached the server, so it is not "saved".
    if (!response?.data) throw new Error('preferences_unreadable');
    return response;
  } finally {
    pending = null;
  }
}
