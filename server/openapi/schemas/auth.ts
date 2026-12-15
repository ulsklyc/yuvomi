/**
 * Module: OpenAPI component schemas - auth (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import { COLOR_PATTERN } from '../../utils/datetime-pattern.js';
import { MAX_AVATAR_DATA_LENGTH } from '../../utils/avatar-limits.js';
import { MAX_TOKEN_SCOPES } from '../array-limits.js';
import {
  CODE_MAX, DEVICE_ID_PATTERN, DEVICE_NAME_MAX, DEVICE_PLATFORM_PATTERN, DISPLAY_NAME_MAX, FAMILY_ROLES, INVITE_PRESETS, LOGIN_USERNAME_MAX, PASSWORD_MAX,
} from '../../services/auth-fields.js';

// `GET /reminders/pending` und `/upcoming` lesen dieselbe Abfrage, nur `fires_at` kommt bei `/upcoming` dazu.
// Was jede Antwort ueber das angemeldete Konto mitbringt (Login, 2FA, /auth/me).
const accountContextProperties = {
  permissions: { $ref: '#/components/schemas/ClientPermissions' },
  householdSize: { type: 'integer', description: 'How many household members there are.' },
  initialsRoster: {
    type: 'array',
    items: { type: 'string' },
    description: 'The names a client resolves equal initials against. Empty for a split-expense guest.',
  },
  othersCanRead: {
    type: 'array',
    items: { type: 'string' },
    description: 'Modules another account can read too, which is when a privacy control means something.',
  },
};

export const authSchemas = {
  SignInChangesResponse: {
    type: 'object',
    required: ['data'],
    properties: {
      data: {
        type: 'array', maxItems: 50, items: {
          type: 'object',
          required: ['kind', 'actor', 'device', 'changed_at'],
          properties: {
            kind: {
              type: 'string',
              enum: [
                'passkey_added', 'passkey_removed', 'passkeys_removed', 'password_changed', 'password_set', 'password_removed',
                'two_factor_enabled', 'two_factor_disabled', 'recovery_codes_regenerated', 'oidc_linked', 'oidc_unlinked',
              ],
              description: '`passkeys_removed`: every passkey at once (admin emergency sign-out, a new password, SSO-only). `password_set`: an administrator gave an SSO-only account a password. `password_removed`: the account was switched to SSO-only.',
            },
            actor: { type: 'string', enum: ['self', 'admin'], description: '`admin` when an administrator made the change for this account; `device` is then null.' },
            device: { type: ['string', 'null'], description: 'Broad platform inferred from the request of the account holder; null for a change made by an administrator, so the history never tells which administrator it was' },
            changed_at: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
  },
  PasskeyOptionsRequest: {
    type: 'object',
    additionalProperties: false,
  },
  PasskeyCredential: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 2048 },
      response: { type: 'object' },
    },
    required: ['id', 'response'],
  },
  PasskeyLoginRequest: {
    type: 'object',
    properties: { credential: { $ref: '#/components/schemas/PasskeyCredential' } },
    required: ['credential'],
    additionalProperties: false,
  },
  PasskeyRegistrationRequest: {
    type: 'object',
    properties: {
      credential: { $ref: '#/components/schemas/PasskeyCredential' },
      name: { type: 'string', minLength: 1, maxLength: 80 },
    },
    required: ['credential', 'name'],
    additionalProperties: false,
  },
  PasskeyReauthenticationRequest: {
    oneOf: [
      {
        type: 'object',
        properties: {
          method: { type: 'string', enum: ['password'] },
          password: { type: 'string', minLength: 1, maxLength: PASSWORD_MAX },
          code: { type: 'string', maxLength: CODE_MAX },
        },
        required: ['method', 'password'],
        additionalProperties: false,
      },
      {
        type: 'object',
        properties: {
          method: { type: 'string', enum: ['passkey'] },
          credential: { $ref: '#/components/schemas/PasskeyCredential' },
          code: { type: 'string', maxLength: CODE_MAX },
        },
        required: ['method', 'credential'],
        additionalProperties: false,
      },
    ],
  },
  LoginRequest: {
    type: 'object',
    properties: {
      username: { type: 'string', maxLength: LOGIN_USERNAME_MAX },
      password: {
        type: 'string',
        maxLength: PASSWORD_MAX,
        description: 'An empty username or password is refused with 400 as well.',
      },
    },
    required: ['username', 'password'],
  },
  LoginResponse: {
    type: 'object',
    properties: {
      user: { $ref: '#/components/schemas/User' },
      ...accountContextProperties,
      csrfToken: { type: 'string' },
    },
    required: ['user', 'permissions', 'householdSize', 'initialsRoster', 'othersCanRead', 'csrfToken'],
  },
  MeResponse: {
    type: 'object',
    properties: {
      user: { $ref: '#/components/schemas/User' },
      ...accountContextProperties,
      csrfToken: { type: 'string', description: 'Absent with a Bearer credential, which needs none.' },
      sessionExpiresAt: {
        type: ['integer', 'null'],
        description: 'When this browser session ends without further use, in milliseconds since the epoch. Absent with a Bearer credential.',
      },
      gravatarAvailable: {
        type: 'boolean',
        description: 'Whether the calling account may use the one-time Gravatar import '
          + '(`POST /api/v1/auth/me/avatar/gravatar`): true only when the operator set `GRAVATAR_BASE_URL` '
          + 'and the account is a household member. The configured URL itself is never exposed.',
      },
      gravatarHost: {
        type: ['string', 'null'],
        description: 'Host name of the service the operator configured in `GRAVATAR_BASE_URL` '
          + '(e.g. `gravatar.com` or a Libravatar mirror), so the account page can name where the hash goes. '
          + 'Host name only - no scheme, port, path or credentials. `null` unless `gravatarAvailable` is true, '
          + 'and `null` when the configured value is not a valid public https URL.',
      },
    },
    required: ['user', 'permissions', 'householdSize', 'initialsRoster', 'othersCanRead', 'gravatarAvailable', 'gravatarHost'],
  },
  SetupRequest: {
    type: 'object',
    description: 'Sent as JSON or form-encoded (`application/x-www-form-urlencoded`, as the YunoHost package does); '
      + 'the fields are the same. Unknown fields are ignored.',
    properties: {
      username: { type: 'string', description: '3-64 letters, numbers, dots, hyphens or underscores, surrounding whitespace removed.' },
      display_name: { type: 'string', description: `At most ${DISPLAY_NAME_MAX} characters, surrounding whitespace removed.` },
      password: { type: 'string', maxLength: PASSWORD_MAX, description: 'At least 8 characters after Unicode normalization (NFC).' },
      language: {
        type: ['string', 'null'],
        description: 'Optional. Language code of a supported app locale (e.g. `de`, `pt`, `fil`). '
          + 'Sets the household data language (the language of server-generated titles such as birthday events), '
          + 'unless the automatic choice already yields it. Region, currency and date format are not derived from it. '
          + 'Unsupported values are rejected with 400; omitted, null or empty keeps the previous behaviour.',
      },
      timezone: {
        type: ['string', 'null'],
        description: 'Optional. IANA time zone of the household (e.g. `Europe/Berlin`). '
          + 'Unknown zones are rejected with 400; omitted, null or empty keeps the fallback to TZ, the system zone and UTC.',
      },
    },
    required: ['username', 'display_name', 'password'],
  },
  PasswordChangeRequest: {
    type: 'object',
    properties: {
      current_password: { type: 'string' },
      new_password: { type: 'string', maxLength: PASSWORD_MAX, description: 'At least 8 characters after Unicode normalization (NFC).' },
    },
    required: ['current_password', 'new_password'],
  },
  UserCreateRequest: {
    type: 'object',
    description: 'Unknown fields are ignored, among them `role`: only `system_admin: true` makes an administrator.',
    properties: {
      username: { type: 'string' },
      display_name: { type: 'string' },
      password: {
        type: 'string',
        maxLength: PASSWORD_MAX,
        description: 'Required unless sso_only is true. At least 8 characters after Unicode normalization (NFC).',
      },
      sso_only: {
        type: 'boolean',
        description: 'Create the account without a password, so it can only be entered through SSO. '
          + 'Requires OIDC to be configured, and rejects a password sent alongside it. '
          + 'Deliberately explicit rather than inferred from a missing password.',
      },
      homeassistant_user_id: {
        type: ['string', 'null'],
        description: 'Only with sign-in with Home Assistant (HOMEASSISTANT_URL): bind the account to this Home '
          + 'Assistant user ID (32 hex characters), so its first Home Assistant sign-in finds it. Home Assistant '
          + 'sends no email address, so this is the only way to prepare an SSO-only account. Counts as linked for sso_only. 409 if another member has it.',
      },
      avatar_color: { type: 'string', pattern: COLOR_PATTERN, description: 'A HEX color `#RRGGBB`. Omitted: a color is picked at random.' },
      avatar_data: {
        type: ['string', 'null'],
        minLength: 1,
        maxLength: MAX_AVATAR_DATA_LENGTH,
        description: 'PNG, JPEG, or WebP data URL.',
      },
      family_role: { type: 'string', enum: [...FAMILY_ROLES] },
      system_admin: { type: 'boolean', description: 'Only true makes an administrator; omitted or false, a member.' },
      phone: { type: ['string', 'null'] },
      email: { type: ['string', 'null'] },
      birth_date: { type: ['string', 'null'], format: 'date' },
      birth_year_unknown: { type: 'boolean', description: 'Only day and month of `birth_date` are known (#2095); the server then stores the placeholder year 2000 whatever year is sent. Without it, the stored flag only goes when a different date arrives.' },
    },
    required: ['username', 'display_name'],
  },
  UserUpdateRequest: {
    type: 'object',
    description: 'Every field is optional; a field left out stays as it is.',
    properties: {
      username: { type: 'string' },
      display_name: { type: 'string' },
      password: {
        type: 'string',
        maxLength: PASSWORD_MAX,
        description: 'Write-only. Omit or leave empty to keep the current password; otherwise at least 8 characters after Unicode normalization (NFC).',
      },
      sso_only: {
        type: 'boolean',
        description: 'Switch the account between having a password and entering only through SSO. '
          + 'true clears the password; false requires a password to be sent with it, otherwise the '
          + 'account would be left with no way in at all. Omit to leave unchanged.',
      },
      homeassistant_user_id: {
        type: ['string', 'null'],
        description: 'Only with sign-in with Home Assistant (HOMEASSISTANT_URL): bind the account to this Home '
          + 'Assistant user ID (32 hex characters), so its first Home Assistant sign-in finds it. Home Assistant '
          + 'sends no email address, so this is the only way to prepare an SSO-only account. null or empty removes the binding (refused for an account without a password). Omit to leave unchanged.',
      },
      avatar_color: { type: 'string', pattern: COLOR_PATTERN, description: 'A HEX color `#RRGGBB`.' },
      avatar_data: {
        type: ['string', 'null'],
        minLength: 1,
        maxLength: MAX_AVATAR_DATA_LENGTH,
        description: 'PNG, JPEG, or WebP data URL. Use null to remove.',
      },
      family_role: { type: 'string', enum: [...FAMILY_ROLES] },
      system_admin: { type: 'boolean', description: 'true makes the account an administrator, false a member. Omit to leave unchanged.' },
      phone: { type: ['string', 'null'] },
      email: { type: ['string', 'null'] },
      birth_date: { type: ['string', 'null'], format: 'date' },
      birth_year_unknown: { type: 'boolean', description: 'Only day and month of `birth_date` are known (#2095); the server then stores the placeholder year 2000 whatever year is sent. Without it, the stored flag only goes when a different date arrives.' },
    },
  },
  ProfileUpdateRequest: {
    type: 'object',
    description: 'Every field is optional; a field left out stays as it is. Unknown fields, among them `role`, '
      + '`family_role` and `username`, are ignored: an account does not set them on itself.',
    properties: {
      display_name: { type: 'string', description: `Not empty, at most ${DISPLAY_NAME_MAX} characters, surrounding whitespace removed.` },
      avatar_color: { type: 'string', pattern: COLOR_PATTERN, description: 'A HEX color `#RRGGBB`.' },
      avatar_data: {
        type: ['string', 'null'],
        minLength: 1,
        maxLength: MAX_AVATAR_DATA_LENGTH,
        description: 'PNG, JPEG, or WebP data URL. Use null to remove.',
      },
      phone: { type: ['string', 'null'], description: 'At most 100 characters; null or empty removes it.' },
      email: {
        type: ['string', 'null'],
        description: 'At most 200 characters; null or empty removes it. An address of another account is refused with 409 (`email_in_use`) unless the caller is an admin.',
      },
      birth_date: { type: ['string', 'null'], format: 'date', description: 'The birthday as `YYYY-MM-DD`; null removes it.' },
      birth_year_unknown: { type: 'boolean', description: 'Only day and month of `birth_date` are known (#2095); the server then stores the placeholder year 2000 whatever year is sent. Without it, the stored flag only goes when a different date arrives.' },
    },
  },
  Invite: {
    type: 'object',
    description: 'A pending invitation. The token hash is never returned.',
    properties: {
      id: { type: 'integer' },
      email: { type: ['string', 'null'] },
      username: { type: ['string', 'null'], description: 'Pre-assigned username. When null, the invited person picks one.' },
      display_name: { type: ['string', 'null'] },
      role: { type: 'string', enum: ['admin', 'member'] },
      family_role: { type: 'string', enum: [...FAMILY_ROLES] },
      created_by: { type: ['integer', 'null'] },
      expires_at: { type: 'integer', description: 'Unix epoch milliseconds. Invitations are valid for 7 days.' },
      accepted_at: { type: ['string', 'null'], format: 'date-time' },
      accepted_user_id: { type: ['integer', 'null'] },
      revoked_at: { type: ['string', 'null'], format: 'date-time' },
      created_at: { type: 'string', format: 'date-time' },
    },
    required: ['id', 'role', 'family_role', 'expires_at', 'created_at'],
  },
  InviteCreateRequest: {
    type: 'object',
    description: 'Every field is optional.',
    properties: {
      username: { type: 'string', description: 'Optional. When set, the invited person cannot choose a different one.' },
      display_name: { type: 'string' },
      email: { type: 'string', description: 'Required when send_email is true.' },
      family_role: { type: 'string', enum: [...FAMILY_ROLES] },
      system_admin: { type: 'boolean', description: 'Only true grants the admin role; the value is taken from the invitation, never from the accept request.' },
      send_email: { type: 'boolean', description: 'Send the invitation by email. Requires SMTP and BASE_URL; check email_sent in the response.' },
      permission_preset: {
        type: 'string',
        enum: [...INVITE_PRESETS],
        description: 'The start rights of the new account: `restricted` (the narrow start, the default when omitted) or `role` (the rights of the family role).',
      },
    },
  },
  InviteCreateResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        properties: {
          invite: { $ref: '#/components/schemas/Invite' },
          token: {
            type: 'string',
            description: 'Plaintext invite token. Returned here and only here - the database holds nothing but its hash, so a lost token cannot be recovered, only revoked and reissued.',
          },
          email_sent: {
            type: 'boolean',
            description: 'Whether the invitation email actually went out. False when send_email was not requested, SMTP or BASE_URL is missing, or delivery failed - the link must then be passed on by hand.',
          },
        },
        required: ['invite', 'token', 'email_sent'],
      },
    },
    required: ['data'],
  },
  InvitesResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        properties: {
          invites: { type: 'array', items: { $ref: '#/components/schemas/Invite' } },
        },
        required: ['invites'],
      },
    },
    required: ['data'],
  },
  InvitePreviewResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        properties: {
          valid: { type: 'boolean' },
          display_name: { type: ['string', 'null'] },
          username: { type: ['string', 'null'] },
          invited_by: { type: ['string', 'null'], description: 'Display name of the member who created the invitation, or null when that account is gone.' },
          password_required: { type: 'boolean' },
        },
        required: ['valid'],
      },
    },
    required: ['data'],
  },
  InviteAcceptRequest: {
    type: 'object',
    properties: {
      token: { type: 'string' },
      password: {
        type: 'string',
        maxLength: PASSWORD_MAX,
        description: 'At least 8 characters after Unicode normalization (NFC). Required while password sign-in is on; '
          + 'with password sign-in turned off (SSO only) the account is created without one and a password sent is ignored '
          + '(`password_required` of GET /invites/preview says which).',
      },
      username: { type: 'string', description: 'Ignored when the invitation already carries one.' },
      display_name: { type: 'string', description: 'Ignored when the invitation already carries one.' },
    },
    required: ['token'],
  },
  ApiToken: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      name: { type: 'string' },
      token_prefix: { type: 'string' },
      created_by: { type: 'integer' },
      creator_name: { type: 'string' },
      subject_user_id: { type: 'integer', description: 'Family member whose identity, role, permissions, and data ownership apply to token requests.' },
      subject_name: { type: ['string', 'null'] },
      scopes: {
        type: ['array', 'null'],
        items: { type: 'string' },
        description: 'Permission allow-list of "module:read"/"module:write" entries. null means no scoping (full role-based access, e.g. legacy tokens). write implies read.',
      },
      expires_at: { type: ['string', 'null'], format: 'date-time' },
      revoked_at: { type: ['string', 'null'], format: 'date-time' },
      active: { type: 'boolean', description: 'Whether the token still signs in: not revoked and not past `expires_at`, judged by the server clock. Only a token with `active: false` can be removed.' },
      last_used_at: { type: ['string', 'null'], format: 'date-time' },
      created_at: { type: 'string', format: 'date-time' },
    },
    required: ['id', 'name', 'token_prefix', 'created_by', 'subject_user_id', 'created_at'],
  },
  ApiTokenCreateRequest: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      subject_user_id: { type: 'integer', minimum: 1, description: 'Optional family-member subject. Defaults to the administrator creating the token. Split-expense guests and wall displays are not eligible - neither can sign in, so neither may carry a credential beside its own.' },
      scopes: {
        type: ['array', 'null'],
        maxItems: MAX_TOKEN_SCOPES,
        items: { type: 'string' },
        description: 'Optional permission allow-list of "module:read"/"module:write" entries (e.g. ["calendar:write","tasks:read"]). Omit or null for a full-access token. When set, must be non-empty and only contain known scopes. Enforced on both REST and MCP; write implies read.',
      },
      expires_at: { type: ['string', 'null'], format: 'date-time' },
    },
    required: ['name'],
  },
  ApiTokenCreateResponse: {
    type: 'object',
    properties: {
      data: { $ref: '#/components/schemas/ApiToken' },
      token: { type: 'string' },
    },
    required: ['data', 'token'],
  },
  SignedInDevice: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      name: { type: 'string' },
      platform: { type: 'string', description: 'A short lowercase name, for example `ios`.' },
      last_used_at: { type: ['string', 'null'], format: 'date-time' },
      created_at: { type: 'string', format: 'date-time' },
      current: { type: 'boolean', description: 'Whether this device made the request.' },
    },
    required: ['id', 'name', 'platform', 'created_at', 'current'],
  },
  SignedInDeviceList: {
    type: 'object',
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/SignedInDevice' } },
    },
    required: ['data'],
  },
  SignedInDeviceCreateRequest: {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1, maxLength: DEVICE_NAME_MAX },
      platform: { type: 'string', pattern: DEVICE_PLATFORM_PATTERN },
      device_id: {
        type: 'string',
        pattern: DEVICE_ID_PATTERN,
        description: 'Chosen by the client and stable per installation. Sending the same value again replaces the earlier credential.',
      },
    },
    required: ['name', 'platform', 'device_id'],
  },
  SignedInDeviceCreateResponse: {
    type: 'object',
    properties: {
      data: { $ref: '#/components/schemas/SignedInDevice' },
      credential: { type: 'string', description: 'The device credential, shown once. Send it as a Bearer token.' },
    },
    required: ['data', 'credential'],
  },
  TwoFactorChallengeResponse: {
    type: 'object',
    description: 'The password was right, but no session exists yet. Continue with POST /auth/2fa/verify in the same cookie session.',
    properties: {
      twoFactorRequired: { type: 'boolean', enum: [true] },
      recoveryAvailable: { type: 'boolean', description: 'Whether unused recovery codes are left.' },
    },
    required: ['twoFactorRequired', 'recoveryAvailable'],
  },
  TwoFactorVerifyRequest: {
    type: 'object',
    properties: {
      code: { type: 'string', maxLength: CODE_MAX, description: 'The six-digit TOTP code or a recovery code.' },
    },
    required: ['code'],
  },
  TwoFactorRequirementRequest: {
    type: 'object',
    properties: {
      required: {
        type: 'boolean',
        description: 'Required. true requires two-factor authentication household-wide, false lifts it.',
      },
    },
    required: ['required'],
  },
  TwoFactorCodeRequest: {
    type: 'object',
    description: 'A second factor that confirms a change of the caller\'s own two-factor authentication.',
    properties: {
      code: {
        type: 'string',
        maxLength: CODE_MAX,
        description: 'A code from the authenticator app; to turn it off or to replace the recovery codes, a recovery code as well.',
      },
    },
    required: ['code'],
  },
  ChangelogSeenRequest: {
    type: 'object',
    properties: {
      latest: {
        type: ['string', 'null'],
        description: 'The last published version the client knows, at most 64 characters after trimming. Left out, null or empty keeps the stored value.',
      },
    },
  },
  TwoFactorVerifyResponse: {
    type: 'object',
    properties: {
      user: { $ref: '#/components/schemas/User' },
      ...accountContextProperties,
      csrfToken: { type: 'string' },
      twoFactorMethod: { type: 'string', enum: ['totp', 'recovery'] },
      recoveryRemaining: { type: 'integer', minimum: 0 },
    },
    required: ['user', 'permissions', 'householdSize', 'initialsRoster', 'othersCanRead', 'csrfToken',
      'twoFactorMethod', 'recoveryRemaining'],
  },
  OidcConfigResponse: {
    type: 'object',
    properties: {
      enabled: { type: 'boolean', description: 'OIDC is configured and enabled.' },
      provider: {
        type: ['string', 'null'],
        enum: ['oidc', 'homeassistant', null],
        description: 'Which source is behind the SSO button: a generic OIDC provider, Home Assistant, or null without SSO.',
      },
      password_login_enabled: { type: 'boolean' },
      guest_password_login_enabled: {
        type: 'boolean',
        description: 'True only where password login is off and split-expense guests exist, who are exempt from the switch.',
      },
    },
    required: ['enabled', 'provider', 'password_login_enabled', 'guest_password_login_enabled'],
  },
  DevicePairingRequest: {
    type: 'object',
    properties: {
      server: {
        type: 'string',
        description: 'The http(s) origin of this page, without a path. It goes into the link a client opens, and may take up to 170 characters once percent-encoded, so that the link still fits a QR code.',
        examples: ['https://yuvomi.example.org'],
      },
    },
    required: ['server'],
  },
  DevicePairingResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'The code to type, shown once.' },
          expires_at: { type: 'string', format: 'date-time' },
          link: { type: 'string', description: 'Opens the app on this device: `yuvomi://pair?server=<origin>&code=<code>`.' },
          qr: { type: 'string', description: 'The same link as a QR code, an SVG data URL.' },
        },
        required: ['code', 'expires_at', 'link', 'qr'],
      },
    },
    required: ['data'],
  },
  DevicePairingRedeemRequest: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'Case, spaces and hyphens do not matter.' },
      name: { type: 'string', minLength: 1, maxLength: DEVICE_NAME_MAX },
      platform: { type: 'string', pattern: DEVICE_PLATFORM_PATTERN },
      device_id: {
        type: 'string',
        pattern: DEVICE_ID_PATTERN,
        description: 'Chosen by the client and stable per installation. Sending the same value again replaces the earlier credential.',
      },
    },
    required: ['code', 'name', 'platform', 'device_id'],
  },
};
