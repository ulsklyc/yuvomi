import { idParam, op, withCaseReasons, withValidationRefusal } from '../helpers.js';
import { DISPLAY_IDLE_STEPS } from '../../../public/shared/display-device-settings.ts';
import { MAX_DASHBOARD_WIDGETS } from '../../settings/values.ts';

/** Read and save the overview arrangement of one display (#1833). */
function overviewPath() {
  return {
    get: withValidationRefusal(op({
      summary: 'Read a wall display’s overview arrangement',
      tag: 'Displays',
      params: [idParam('id', 'Display ID')],
      description: 'Admin only (#1833). Returns the display’s effective overview arrangement (`dashboard_widgets`, `dashboard_today_glance`, `dashboard_follows_default`) along with the server-resolved display `permissions` (`resolvePermissions(..., { isDisplay: true })`) so the customize surface offers only tiles the display may read. Answers 404 for unknown or non-display account ids.',
    })),
    put: withValidationRefusal(op({
      summary: 'Save or reset a wall display’s overview arrangement',
      tag: 'Displays',
      stateChanging: true,
      params: [idParam('id', 'Display ID')],
      requestBody: {
        required: true,
        description: 'JSON request body',
        content: {
          'application/json': {
            schema: {
              type: 'object',
              additionalProperties: false,
              minProperties: 1,
              properties: {
                dashboard_widgets: {
                  type: ['array', 'null'],
                  maxItems: MAX_DASHBOARD_WIDGETS,
                  items: { type: 'object' },
                  description: 'Widget arrangement array validated through `normalizeWidgetConfig`, or `null` to delete the display’s own arrangement and follow the household default again.',
                },
                dashboard_today_glance: {
                  type: ['boolean', 'null'],
                  description: 'Whether the Today at a glance header band shows on this display, or `null` to follow the household default again.',
                },
              },
            },
          },
        },
      },
      description: 'Admin only (#1833). Writes `dashboard_widgets:user:<id>` and `dashboard_today_glance:user:<id>` in one transaction. Passing `null` removes the per-display key so the display follows the household default again. Answers 404 for unknown or non-display account ids; unreachable with a display credential.',
    })),
  };
}

export function displaysPaths() {
  return withCaseReasons('displays', CASE_REASONS, {
    '/api/v1/displays': {
      get: op({
        summary: 'List wall displays and their paired devices',
        tag: 'Displays',
        description: 'Admin only. A display is a `users` row of its own kind (#1208, DECISIONS entry 4): not a household member, without a password, and unable to sign in with a username and password or through SSO. This list is the exact counterpart of the member predicate - it shows only the accounts every list of people leaves out. Each entry carries `device_settings` (null until saved, otherwise night_from/night_until, idle_seconds, show_clock and cover_photo; #2436), `show_screensaver` (whether the display may show the photo screensaver, #1766), `has_custom_overview` (optional boolean, whether this display stores its own overview arrangement or header-band choice, #1833) and its devices with "last seen" and, for a revoked one, the moment it was revoked; no secret is ever returned. Beside `data` the answer carries `area_modules`: the modules a paired display reads besides the overview itself, derived from its fixed scope list.',
      }),
      post: withValidationRefusal(op({
        summary: 'Create a wall display',
        tag: 'Displays',
        stateChanging: true,
        // AUSGESCHRIEBEN, NICHT `null`. Ohne Schema laesst `op()` den Rumpf ganz
        // weg: erzeugte Clients haetten kein Argument fuer den Namen, und eine
        // API-Konsole koennte ihn nicht mitgeben - der Aufruf liefe in das 400
        // der Route. Die Prosa allein reicht dafuer nicht.
        requestBody: {
          required: true,
          description: 'JSON request body',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['display_name'],
                properties: {
                  display_name: {
                    type: 'string',
                    minLength: 1,
                    maxLength: 128,
                    description: 'What this tablet is called in the settings list, for example "Kitchen". At most 128 characters as sent; empty after trimming spaces is refused.',
                  },
                },
              },
            },
          },
        },
        description: 'Admin only. Body: { display_name }. Creates a new `users` row marked as a display; an existing account can never be turned into one, because that would silently strip a person out of every list and void their password. The account has no usable password from the start, and no device until one is paired.',
      })),
    },
    '/api/v1/displays/pair': {
      post: withValidationRefusal(op({
        summary: 'Exchange a pairing code for a device credential',
        tag: 'Displays',
        // Die einzige Route dieses Moduls OHNE Anmeldung - sie haengt in
        // server/index.js vor `requireAuth`. Ohne `auth: false` traegt der
        // Katalog hier Bearer, API-Key und Cookie ein und verlangt damit von
        // einem frisch aufgehaengten Tablett genau das Credential, das es sich
        // hier erst holt. Dieselbe Angabe wie bei /auth/login.
        auth: false,
        stateChanging: true,
        // Wie beim Anlegen: ohne Schema kein Rumpf im Katalog, und der Code
        // waere genau das Feld, das ein erzeugter Client nicht anbieten kann.
        requestBody: {
          required: true,
          description: 'JSON request body',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['code'],
                properties: {
                  code: {
                    type: 'string',
                    description: 'The ten-character pairing code. Spaces and dashes are ignored, so a code read off a screen may be typed with or without grouping.',
                  },
                  label: {
                    type: ['string', 'null'],
                    maxLength: 120,
                    description: 'Optional name for this device, shown beside "last seen" in the settings list. At most 120 characters as sent; `null` or `""` means none.',
                  },
                },
              },
            },
          },
        },
        description: 'The only route a display itself calls, and the only one that needs no authentication - a freshly mounted tablet has nothing to identify itself with yet, the same reason `/auth/login` is public. Body: { code, label? }. The credential is returned **only** as an httpOnly cookie and never in the response body, so no script on the page can read it. A code is valid once, expires after 15 minutes, and is replaced when a newer one is issued for the same display; all three failures answer the same 400, so guessing learns nothing. Rate-limited like the sign-in routes. A successful exchange revokes the display\'s previous device: one display, one tablet. A body outside the schema (no `code`, a `code` or `label` that is not text, a `label` over 120 characters) answers 400 with `fields`; it counts against the rate limit and leaves a signed-in session in place.',
      })),
    },
    '/api/v1/displays/{id}': {
      patch: withValidationRefusal(op({
        summary: 'Manage a wall display’s night hours and screensaver',
        tag: 'Displays',
        stateChanging: true,
        params: [idParam('id', 'Display ID')],
        requestBody: {
          required: true,
          description: 'JSON request body',
          content: {
            'application/json': {
              schema: {
                type: 'object',
                minProperties: 1,
                anyOf: [{ properties: { show_screensaver: { type: 'boolean' } }, required: ['show_screensaver'] }, { properties: { device_settings: { type: 'object' } }, required: ['device_settings'] }],
                properties: {
                  device_settings: {
                    type: 'object', additionalProperties: false,
                    required: ['night_from', 'night_until', 'idle_seconds', 'show_clock', 'cover_photo'],
                    properties: {
                      night_from: { type: 'integer', minimum: 0, maximum: 23, description: 'Start hour in household time. Must differ from night_until.' },
                      night_until: { type: 'integer', minimum: 0, maximum: 23 },
                      // The one list of public/shared/display-device-settings.ts (#2810).
                      idle_seconds: { type: 'integer', enum: [...DISPLAY_IDLE_STEPS], description: 'Idle time before the screensaver starts; 0 means never.' },
                      show_clock: { type: 'boolean' }, cover_photo: { type: 'boolean' },
                      night_only: { type: 'boolean', description: 'Start the screensaver only between night_from and night_until. Missing means false.' },
                    },
                  },
                  show_screensaver: {
                    type: 'boolean',
                    description: 'Whether this display may show the photo screensaver. Off by default.',
                  },
                },
              },
            },
          },
        },
        description: 'Admin only (#1766, #2436). Supply show_screensaver, a complete device_settings object, or both. Invalid values reject the whole change with 400. Device options are returned by GET /displays and only to that tablet in GET /preferences as display_device_settings. Until first saved, device_settings is null and local tablet choices remain active. An online visible tablet checks every 30 seconds and on resume; night/idle apply then and clock/cover apply on the next screensaver start. A display changes no settings itself, so whether it shows the photo screensaver is chosen here, per display, and off by default. While it is off the display\'s requests to `/screensaver/photos` and `/screensaver/photos/{id}` are refused at the scope gate; the change applies from the tablet\'s next request. Only a real boolean is accepted.',
      })),
      delete: withValidationRefusal(op({
        summary: 'Delete a wall display',
        tag: 'Displays',
        stateChanging: true,
        // OHNE DIESE ZEILE IST DAS DOKUMENT UNGUELTIG: OpenAPI verlangt zu
        // jeder Variablen im Pfad einen Parameter, sonst weisen Validatoren es
        // ab und ein erzeugter Client kann die Id gar nicht mitgeben.
        params: [idParam('id', 'Display ID')],
        description: 'Admin only. Removes the account, its per-account `sync_config` rows (`%:user:<id>`), and, through `ON DELETE CASCADE`, its pairing codes and devices - any paired tablet stops working on its next request.',
      })),
    },
    '/api/v1/displays/{id}/overview': overviewPath(),
    '/api/v1/displays/{id}/pairing-code': {
      post: withValidationRefusal(op({
        summary: 'Issue a one-time pairing code',
        tag: 'Displays',
        stateChanging: true,
        params: [idParam('id', 'Display ID')],
        requestBody: null,
        description: 'Admin only. Returns a ten-character code in plaintext exactly once, valid for 15 minutes. Issuing a new code spends the previous one immediately: two open codes would be two keys to the same door, and the older one would hang around unnoticed.',
      })),
    },
    '/api/v1/displays/people': {
      get: op({
        summary: 'List the people a paired display may act for',
        tag: 'Displays',
        description: 'For paired displays only; a signed-in person gets 403 and uses GET /api/v1/family/members instead. Returns the household members (#1207) with name, colour and picture, plus `can_tick_off` and `can_redeem`, which say whether that person may write the Tasks module and whether they may write Rewards and take part in them. The contact details that /family/members carries are deliberately absent: a tablet hangs in the open, and a picker needs a face and a name, not a phone number. The two flags follow the same permission resolution the write routes apply, so the picker never offers someone the next call would refuse (#1209).',
      }),
    },
    '/api/v1/displays/{id}/devices/{deviceId}/revoke': {
      post: withValidationRefusal(op({
        summary: 'Revoke a paired device',
        tag: 'Displays',
        stateChanging: true,
        params: [idParam('id', 'Display ID'), idParam('deviceId', 'Device ID')],
        requestBody: null,
        description: 'Admin only. Sets `revoked_at` rather than deleting the row, so a revocation stays provable. Access ends on the device\'s next request - the credential is checked against the database every time, so there is no cached state a revocation would have to catch up with. The device has to belong to the display named in the path.',
      })),
    },
    '/api/v1/displays/{id}/devices/{deviceId}/remove': {
      post: op({
        summary: 'Remove a revoked device',
        tag: 'Displays',
        stateChanging: true,
        params: [idParam('id', 'Display ID'), idParam('deviceId', 'Device ID')],
        requestBody: null,
        description: 'Admin only. Deletes the row of a device that has been revoked - every new pairing revokes the device before it, and those rows otherwise stay in the list for good. This cannot be undone. A device that is still paired is refused with 409 and `reason: "display_device_active"`: revoke it first. The device has to belong to the display named in the path.',
        responses: {
          200: { description: 'The device row was removed' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'No such device on this display' },
          409: { description: 'The device is still paired. The response body reason is `display_device_active`.' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  });
}

const DISPLAY_GONE = '`displays_display_not_found` (404, there is no display with this id, or it has been deleted)';
const DEVICE_GONE = '`displays_device_not_found` (404, the device does not exist or does not belong to this display)';

// #2267: der Grund, den die Route neben `error` sendet.
const CASE_REASONS = {
  '/api/v1/displays/people': { get: '`display_only` (403, the route answers only a paired display)' },
  // #1909: was die Seite Wandtablets unterscheidet - ein zweiter Admin hat das
  // Tablett oder sein Geraet schon entfernt.
  '/api/v1/displays/{id}': {
    patch: DISPLAY_GONE,
    delete: DISPLAY_GONE,
  },
  '/api/v1/displays/{id}/overview': {
    get: DISPLAY_GONE,
    put: DISPLAY_GONE,
  },
  '/api/v1/displays/{id}/pairing-code': { post: DISPLAY_GONE },
  '/api/v1/displays/{id}/devices/{deviceId}/revoke': { post: DEVICE_GONE },
  '/api/v1/displays/{id}/devices/{deviceId}/remove': { post: DEVICE_GONE },
};
