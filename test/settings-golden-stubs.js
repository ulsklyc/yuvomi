/**
 * Module: stubbed answers for the settings golden master (test/page-golden/settings-*.js)
 * Purpose: the settings sheets draw lists that the test seed leaves empty (CalDAV and
 *          CardDAV accounts, recipe providers, notification channels, DMS accounts,
 *          invites) from these filled answers. Every shape is measured at the server
 *          route and service named beside the export, including key order and types.
 */
import { answering } from './settings-golden.js';

/**
 * The two CalDAV accounts shared by the calendar and the reminders sheet.
 * Route: GET /api/v1/calendar/caldav/accounts (server/routes/calendar/caldav.js:118),
 * built by listAccounts (server/services/caldav-sync/accounts.js:204). Password omitted.
 * The row has no lastError field: the route selects no error column for CalDAV accounts.
 */
const caldavAccountAnswers = answering('/calendar/caldav/accounts', {
  data: [
    {
      id: 901,
      name: 'golden.caldav.home',
      caldavUrl: 'https://dav.example.test/caldav/home/',
      username: 'golden.home',
      createdAt: '2026-03-05T08:00:00Z',
      lastSync: '2026-03-06T08:00:00Z',
      eventCount: 0,
    },
    {
      id: 902,
      name: 'golden.caldav.work',
      caldavUrl: 'https://dav.example.test/caldav/work/',
      username: 'golden.work',
      createdAt: '2026-03-04T08:00:00Z',
      lastSync: null,
      eventCount: 0,
    },
  ],
});

/**
 * CalDAV calendar sync sheet: the two accounts and their calendars.
 * Calendars route: GET /api/v1/calendar/caldav/accounts/{id}/calendars
 * (server/routes/calendar/caldav.js:172), stored form from storedCalendars
 * (server/services/caldav-sync/accounts.js:535); assigneeFields adds the two
 * default_assignee keys (server/services/default-assignees.js:167).
 */
export const CALDAV_ACCOUNTS = [
  ...caldavAccountAnswers,
  ...answering('/calendar/caldav/accounts/901/calendars', {
    data: [
      {
        calendarUrl: 'https://dav.example.test/caldav/home/family/',
        calendarName: 'golden.family',
        calendarColor: '#4A90E2',
        enabled: true,
        writable: true,
        waitingUploads: 0,
        default_assignee_user_ids: [],
        default_assignee_user_id: null,
        synced: false,
        eventCount: 0,
      },
      {
        calendarUrl: 'https://dav.example.test/caldav/home/sport/',
        calendarName: 'golden.sport',
        calendarColor: '#4A90E2',
        enabled: false,
        writable: null,
        waitingUploads: 0,
        default_assignee_user_ids: [],
        default_assignee_user_id: null,
        synced: false,
        eventCount: 0,
      },
    ],
  }),
  ...answering('/calendar/caldav/accounts/902/calendars', {
    data: [
      {
        calendarUrl: 'https://dav.example.test/caldav/work/team/',
        calendarName: 'golden.team',
        calendarColor: '#4A90E2',
        enabled: false,
        writable: null,
        waitingUploads: 0,
        default_assignee_user_ids: [],
        default_assignee_user_id: null,
        synced: false,
        eventCount: 0,
      },
    ],
  }),
];

/**
 * CalDAV reminders sheet: the two accounts and their reminder lists.
 * Route: GET /api/v1/calendar/caldav/accounts/{id}/reminder-lists
 * (server/routes/calendar/caldav.js:237), stored form from storedReminderLists
 * (server/services/caldav-reminders-sync.js:220).
 */
export const CALDAV_REMINDER_LISTS = [
  ...caldavAccountAnswers,
  ...answering('/calendar/caldav/accounts/901/reminder-lists', {
    data: [
      {
        listUrl: 'https://dav.example.test/caldav/home/todo/',
        listName: 'golden.aufgaben',
        targetModule: 'tasks',
        enabled: true,
        defaultAssigneeUserIds: [],
        writable: true,
        waitingUploads: 0,
      },
      {
        listUrl: 'https://dav.example.test/caldav/home/shopping/',
        listName: 'golden.einkauf',
        targetModule: 'shopping',
        enabled: false,
        defaultAssigneeUserIds: [],
        writable: null,
        waitingUploads: 0,
      },
    ],
  }),
  ...answering('/calendar/caldav/accounts/902/reminder-lists', { data: [] }),
];

/**
 * CardDAV contacts sheet: one account and its two address books.
 * Accounts route: GET /api/v1/contacts/cardav/accounts (server/routes/cardav.js:102),
 * built by getAllAccounts (server/services/cardav-sync.js:580). Address books route:
 * GET /api/v1/contacts/cardav/accounts/{id}/addressbooks (server/routes/cardav.js:256),
 * raw SQL rows with integer enabled and lastError.
 */
export const CARDDAV_ACCOUNTS = [
  ...answering('/contacts/cardav/accounts', {
    data: [
      {
        id: 911,
        name: 'golden.carddav.family',
        cardavUrl: 'https://dav.example.test/carddav/',
        username: 'golden.family',
        createdAt: '2026-03-05T08:00:00Z',
        lastSync: '2026-03-06T09:00:00Z',
        lastError: null,
        lastErrorAt: null,
      },
    ],
  }),
  ...answering('/contacts/cardav/accounts/911/addressbooks', {
    data: [
      {
        id: 950,
        url: 'https://dav.example.test/carddav/family/',
        name: 'golden.family',
        enabled: 1,
        lastError: null,
      },
      {
        id: 951,
        url: 'https://dav.example.test/carddav/shared/',
        name: 'golden.shared',
        enabled: 0,
        lastError: null,
      },
    ],
  }),
];

/**
 * Kitchen sheet: one connected recipe provider account.
 * Route: GET /api/v1/recipe-providers/status (server/routes/recipe-providers.js:213),
 * built by getStatus (server/services/recipe-provider-sync.js:429); providers are
 * mealie and tandoor (server/services/recipe-providers/index.js).
 */
export const RECIPE_PROVIDERS = answering('/recipe-providers/status', {
  data: [
    {
      id: 931,
      provider: 'mealie',
      name: 'golden.mealie',
      baseUrl: 'https://recipes.example.test',
      externalUrl: null,
      enabled: true,
      lastSync: '2026-03-06T08:00:00Z',
      lastError: null,
      lastErrorReason: null,
      lastErrorParams: null,
      recipeCount: 2,
    },
  ],
});

/**
 * Notification channels sheet: two channels of providers the server knows.
 * Route: GET /api/v1/notifications/channels (server/routes/notifications.js:102),
 * built by listChannels and dbRowToChannel (server/services/notification-channels.js:353
 * and :297); NOTIFICATION_PROVIDERS lists gotify, ntfy, webhook and email
 * (server/services/notification-channels.js:15). Secrets are never returned.
 */
export const NOTIFICATION_CHANNELS = answering('/notifications/channels', {
  data: [
    {
      id: 941,
      provider: 'gotify',
      name: 'golden.gotify',
      enabled: true,
      scope: 'household',
      userId: null,
      config: { baseUrl: 'https://gotify.example.test', priority: 5 },
      secretSet: true,
      lastTestAt: '2026-03-06T08:00:00Z',
      lastSuccessAt: '2026-03-06T08:00:00Z',
      lastError: null,
      createdAt: '2026-03-05T08:00:00Z',
      updatedAt: '2026-03-06T08:00:00Z',
    },
    {
      id: 942,
      provider: 'ntfy',
      name: 'golden.ntfy',
      enabled: true,
      scope: 'household',
      userId: null,
      config: { baseUrl: 'https://ntfy.example.test', topic: 'golden-family', priority: 'default', authType: 'none' },
      secretSet: false,
      lastTestAt: null,
      lastSuccessAt: null,
      lastError: null,
      createdAt: '2026-03-05T08:30:00Z',
      updatedAt: '2026-03-05T08:30:00Z',
    },
  ],
});

/**
 * DMS sheet: a Paperless account and a Papra account.
 * Route: GET /api/v1/documents/dms/accounts (server/routes/dms.js:79), publicAccount
 * (server/routes/dms.js:69) drops api_token and appends has_token; column order follows
 * dms_accounts (server/migrations/0052.ts). DMS_PROVIDERS is paperless and papra
 * (server/services/dms/index.js:14). The api token is never returned.
 */
export const DMS_ACCOUNTS = answering('/documents/dms/accounts', {
  data: [
    {
      id: 921,
      provider: 'paperless',
      name: 'golden.paperless',
      base_url: 'https://dms.example.test',
      org_id: '',
      created_at: '2026-03-05T08:00:00Z',
      last_check: '2026-03-06T09:00:00Z',
      has_token: true,
    },
    {
      id: 922,
      provider: 'papra',
      name: 'golden.papra',
      base_url: 'https://dms.example.test/papra',
      org_id: 'golden-org',
      created_at: '2026-03-05T08:30:00Z',
      last_check: null,
      has_token: true,
    },
  ],
});

/**
 * Admin family sheet: one open invitation.
 * Route: GET /api/v1/auth/invites (server/auth/routes/invites.ts:178), built by listOpen
 * (server/services/invites.js:116) with PUBLIC_COLUMNS (:18); expires_at is Unix epoch
 * milliseconds. The response schema Invite (server/openapi/schemas/auth.ts:285) names
 * no permissions field, so it is omitted here; the token hash is never returned.
 */
export const INVITES = answering('/auth/invites', {
  data: {
    invites: [
      {
        id: 961,
        email: 'golden.invite@example.test',
        username: 'golden.gast',
        display_name: 'Golden Gast',
        role: 'member',
        family_role: 'other',
        created_by: 1,
        expires_at: 1773824400000,
        accepted_at: null,
        accepted_user_id: null,
        revoked_at: null,
        created_at: '2026-03-05T08:00:00Z',
      },
    ],
  },
});


// ---------------------------------------------------------------------------
// FIXED READS. Each of these answers changes from run to run or from machine to
// machine, so a sheet that draws it would never match its master: the seed's
// token prefixes and the calendar feed token are random, the diagnostics name the
// Node version, the platform and the uptime of this process, /version follows every
// release, and a display's "last seen" moves as soon as an earlier page (in the same
// CI part or not) drew as the display. The answers are the seed's own, measured on
// 20.12.2026 from the golden server (test/golden-server.js, admin), with the moving
// values replaced by fixed ones. A sheet that reads one draws every state from it
// (settingsSheet's third argument); a state's own stub of the same read still wins.
// ---------------------------------------------------------------------------

/** GET /api/v1/auth/api-tokens: the three seed tokens (token_read, token_write, token_unscoped), fixed prefixes. */
export const API_TOKENS = answering('/auth/api-tokens', {
  "data": [
    {
      "id": 3,
      "name": "token_unscoped",
      "token_prefix": "yuvomi_GoLdU",
      "created_by": 1,
      "creator_name": "Admin",
      "subject_user_id": 2,
      "subject_name": "member",
      "scopes": null,
      "expires_at": null,
      "revoked_at": null,
      "active": true,
      "last_used_at": null,
      "created_at": "2026-03-09T09:30:03Z"
    },
    {
      "id": 2,
      "name": "token_write",
      "token_prefix": "yuvomi_GoLdW",
      "created_by": 1,
      "creator_name": "Admin",
      "subject_user_id": 2,
      "subject_name": "member",
      "scopes": [
        "budget:write",
        "calendar:write",
        "contacts:write",
        "dashboard:write",
        "documents:write",
        "family:write",
        "health:write",
        "housekeeping:write",
        "inventory:write",
        "meals:write",
        "notes:write",
        "pantry:write",
        "rewards:write",
        "schedule:write",
        "search:write",
        "shopping:write",
        "tasks:write",
        "waste:write",
        "weather:write"
      ],
      "expires_at": null,
      "revoked_at": null,
      "active": true,
      "last_used_at": null,
      "created_at": "2026-03-09T09:30:02Z"
    },
    {
      "id": 1,
      "name": "token_read",
      "token_prefix": "yuvomi_GoLdR",
      "created_by": 1,
      "creator_name": "Admin",
      "subject_user_id": 2,
      "subject_name": "member",
      "scopes": [
        "budget:read",
        "calendar:read",
        "contacts:read",
        "dashboard:read",
        "documents:read",
        "family:read",
        "health:read",
        "housekeeping:read",
        "inventory:read",
        "meals:read",
        "notes:read",
        "pantry:read",
        "rewards:read",
        "schedule:read",
        "search:read",
        "shopping:read",
        "tasks:read",
        "waste:read",
        "weather:read"
      ],
      "expires_at": null,
      "revoked_at": null,
      "active": true,
      "last_used_at": null,
      "created_at": "2026-03-09T09:30:01Z"
    }
  ],
  "subjects": [
    {
      "id": 1,
      "username": "admin",
      "display_name": "Admin"
    },
    {
      "id": 4,
      "username": "caregiver",
      "display_name": "caregiver"
    },
    {
      "id": 3,
      "username": "child",
      "display_name": "child"
    },
    {
      "id": 9,
      "username": "helper",
      "display_name": "helper"
    },
    {
      "id": 2,
      "username": "member",
      "display_name": "member"
    },
    {
      "id": 5,
      "username": "member_none",
      "display_name": "member_none"
    },
    {
      "id": 6,
      "username": "member_read",
      "display_name": "member_read"
    }
  ]
});

/** GET /api/v1/displays: the seed display, never connected. */
export const DISPLAYS = answering('/displays', {
  "data": [
    {
      "id": 8,
      "display_name": "matrix wall",
      "avatar_color": "#65A30D",
      "created_at": "2026-03-09T09:30:08Z",
      "show_screensaver": false,
      "device_settings": null,
      "devices": [
        {
          "id": 1,
          "label": null,
          "last_seen_at": null,
          "revoked_at": null,
          "created_at": "2026-03-09T09:30:01Z"
        }
      ]
    }
  ],
  "area_modules": [
    "calendar",
    "tasks",
    "rewards",
    "weather"
  ]
});

/** GET /api/v1/system/diagnostics and GET /api/v1/version: one version, one Node, one platform, one uptime. */
export const SYSTEM = [
  ...answering('/system/diagnostics', {
  "data": {
    "version": "1.0.0",
    "build_revision": null,
    "node": "v24.0.0",
    "platform": "linux",
    "arch": "x64",
    "sqlite": {
      "version": "3.50.0",
      "encrypted": false
    },
    "schema_version": 293,
    "last_migration_at": "2026-03-09T09:34:53Z",
    "database_bytes": null,
    "wal_bytes": null,
    "data_dir_free_bytes": null,
    "uptime_seconds": 3600,
    "backup": {
      "last_attempt": null,
      "last_success": null,
      "reason": null,
      "next_run": null,
      "local": false,
      "webdav": false
    },
    "key_source": null,
    "ready": {
      "status": "ready"
    },
    "modules_installed": 0
  }
}),
  ...answering('/version', {
  "version": "1.0.0",
  "product": "yuvomi",
  "client_api": 1,
  "app_name": "Yuvomi",
  "setup_required": false,
  "password_reset_enabled": false,
  "max_upload_bytes": 5242880
}),
];

/** GET /api/v1/calendar/feed: a fixed feed token at the fixed address of the page (golden.host, test/page-golden.js). */
export const CALENDAR_FEED = answering('/calendar/feed', {
  "data": {
    "token": "0123456789abcdef0123456789abcdef0123456789abcdef",
    "url": "http://golden.host/feed/calendar/0123456789abcdef0123456789abcdef0123456789abcdef.ics",
    "showAssignees": false,
    "includeBirthdays": true
  }
});

// ---------------------------------------------------------------------------
// AI apps: a real connection needs an https address and an app outside, so the states are
// stubs. The admin is account 1 of the seed, the member account 2.
// ---------------------------------------------------------------------------

/** GET /api/v1/oauth/status with AI apps switched on. */
export const AI_STATUS = { enabled: true, blocked_reason: null, active_connections: 2 };

/** GET /api/v1/oauth/connections as the admin: an app of their own, one registered by hand, one of the member. */
export const AI_CONNECTIONS = {
  own: [
    {
      id: 1,
      app: { name: 'Claude', host: 'assistant.example.net' },
      redirect_host: 'assistant.example.net',
      scopes: ['tasks:read', 'tasks:write', 'shopping:read'],
      created_at: '2026-03-02T08:00:00Z',
      last_used_at: '2026-03-08T17:30:00Z',
    },
    {
      id: 2,
      app: { name: 'Kitchen helper', host: null },
      redirect_host: 'kitchen.example.org',
      scopes: ['meals:read'],
      created_at: '2026-03-05T08:00:00Z',
      last_used_at: null,
    },
  ],
  others: [{ id: 3, person: { id: 2, name: 'member' }, app: { name: 'ChatGPT', host: 'chat.example.com' } }],
  may_connect: true,
  paused: false,
  mcp_url: 'https://yuvomi.example.net/mcp',
};

/** GET /api/v1/oauth/clients: one app registered by hand, one revoked. */
export const AI_CLIENTS = [
  {
    id: 1,
    client_id: 'yuvomi-golden-client-0001',
    name: 'Kitchen helper',
    redirect_uris: ['https://kitchen.example.org/callback'],
    auth_method: 'client_secret_post',
    created_at: '2026-03-04T08:00:00Z',
    revoked_at: null,
  },
  {
    id: 2,
    client_id: 'yuvomi-golden-client-0002',
    name: 'Old helper',
    redirect_uris: ['https://old.example.org/callback'],
    auth_method: 'none',
    created_at: '2026-02-04T08:00:00Z',
    revoked_at: '2026-03-01T08:00:00Z',
  },
];
