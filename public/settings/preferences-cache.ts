import { api } from '/api.js';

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
/**
 * The preferences as GET /preferences answers them (the `data` object). The values stay `any`:
 * the sheets that read them are untyped JavaScript (settings/pages/, R2) and pass them on to
 * typed helpers; `unknown` here would only move the cast into each of them. It narrows with R2.
 */
export type Preferences = Record<string, any>;

let pending: Promise<Preferences> | null = null;

export function resetPreferencesCache() {
  pending = null;
}

export function getPreferences(): Promise<Preferences> {
  if (!pending) {
    pending = api.get('/preferences')
      .then((response) => response?.data ?? {})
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
    return await api.put('/preferences', patch);
  } finally {
    pending = null;
  }
}
