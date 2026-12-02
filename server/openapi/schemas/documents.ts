/**
 * Module: OpenAPI component schemas - documents (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import {
  DMS_PROVIDERS, DOCUMENT_CATEGORIES, DOCUMENT_STATUSES, DOCUMENT_UPLOAD_BACKENDS, DOCUMENT_VISIBILITIES,
} from '../../services/document-fields.js';

export const documentsSchemas = {
  FamilyDocument: {
    type: 'object',
    description: 'A family document. storage_backend is authoritative; storage_provider remains for legacy client compatibility.',
    properties: {
      id: { type: 'integer' },
      name: { type: 'string' },
      description: { type: ['string', 'null'] },
      category: { type: ['string', 'null'] },
      status: { type: 'string', enum: [...DOCUMENT_STATUSES] },
      visibility: { type: 'string', enum: [...DOCUMENT_VISIBILITIES] },
      original_name: { type: ['string', 'null'] },
      mime_type: { type: ['string', 'null'] },
      file_size: { type: ['integer', 'null'] },
      storage_provider: {
        type: 'string',
        enum: ['local', 'external'],
        description: 'Legacy compatibility field. local pairs with local; external pairs with webdav, google_drive, or dms.',
      },
      storage_backend: {
        type: 'string',
        enum: ['local', 'webdav', 'google_drive', 'dms'],
        description: 'Authoritative location of the document bytes or DMS reference.',
      },
      storage_key: {
        type: ['string', 'null'],
        description: 'Relative path for folder/WebDAV storage, opaque Google Drive file ID, DMS reference, or null for an in-database BLOB.',
      },
      dms_account_id: { type: ['integer', 'null'] },
      external_url: { type: ['string', 'null'], format: 'uri' },
      folder_id: { type: ['integer', 'null'] },
      folder_name: { type: ['string', 'null'] },
      created_by: { type: 'integer' },
      creator_name: { type: ['string', 'null'] },
      creator_color: { type: ['string', 'null'] },
      allowed_member_ids: { type: 'array', items: { type: 'integer' } },
      subject_user_id: { type: ['integer', 'null'], description: 'The household member this document is about. Changes who is reminded, never who can see the document.' },
      subject_name: { type: ['string', 'null'] },
      subject_color: { type: ['string', 'null'] },
      expires_at: { type: ['string', 'null'], format: 'date', description: 'YYYY-MM-DD, e.g. a passport or permit expiry.' },
      expiry_reminder_days: { type: ['integer', 'null'], description: 'Days before expires_at to remind, 0-365. The same day marks the document as expiring soon; without a value that is 30 days before and no reminder is sent.' },
      created_at: { type: 'string', format: 'date-time' },
      updated_at: { type: 'string', format: 'date-time' },
    },
    required: [
      'id',
      'name',
      'status',
      'visibility',
      'storage_provider',
      'storage_backend',
      'allowed_member_ids',
    ],
  },
  FamilyDocumentResponse: {
    type: 'object',
    properties: {
      data: { $ref: '#/components/schemas/FamilyDocument' },
    },
    required: ['data'],
  },
  FamilyDocumentsResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'array',
        items: { $ref: '#/components/schemas/FamilyDocument' },
      },
    },
    required: ['data'],
  },
  DocumentOptionsResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        properties: {
          categories: { type: 'array', items: { type: 'string' } },
          visibilities: {
            type: 'array',
            items: { type: 'string', enum: [...DOCUMENT_VISIBILITIES] },
          },
          statuses: {
            type: 'array',
            items: { type: 'string', enum: [...DOCUMENT_STATUSES] },
          },
          max_file_size: { type: 'integer' },
          allowed_mime_types: { type: 'array', items: { type: 'string' } },
          storage_providers: {
            type: 'array',
            description: 'Legacy provider values retained for compatibility.',
            items: { type: 'string', enum: ['local', 'external'] },
          },
          active_upload_backend: {
            type: 'string',
            enum: ['local', 'local_folder', 'webdav', 'google_drive'],
            description: 'Backend used for newly uploaded document files, including calendar attachments. "local" is the in-DB BLOB default, "local_folder" a mounted host folder, "webdav" a remote server, and "google_drive" the explicitly selected connected Drive account.',
          },
          is_admin: {
            type: 'boolean',
            description: 'Whether the current user is an admin. The client uses this to show deep links into the admin-only document settings only when they are actually reachable.',
          },
          dms_accounts: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'integer' },
                name: { type: 'string' },
                provider: { type: 'string', enum: [...DMS_PROVIDERS] },
              },
              required: ['id', 'name', 'provider'],
            },
          },
        },
        required: [
          'categories',
          'visibilities',
          'statuses',
          'max_file_size',
          'allowed_mime_types',
          'storage_providers',
          'active_upload_backend',
          'dms_accounts',
        ],
      },
    },
    required: ['data'],
  },
  DocumentStorageConfigRequest: {
    type: 'object',
    description: 'Every field is optional; one that is not sent stays as it is. Fields the schema does not name are ignored.',
    properties: {
      selected_upload_backend: {
        type: 'string',
        enum: [...DOCUMENT_UPLOAD_BACKENDS],
        description: 'Administrator-selected destination for future uploads. Connecting Google Drive does not change this value.',
      },
      enabled: { type: 'boolean' },
      url: { type: ['string', 'null'], description: 'HTTP(S) WebDAV server URL, checked by the route after trimming. `null` or `""` removes it.' },
      username: { type: ['string', 'null'], description: '`null` or `""` removes it.' },
      password: {
        type: ['string', 'null'],
        writeOnly: true,
        description: 'WebDAV password. Empty and masked values preserve the stored password.',
      },
      path: { type: ['string', 'null'], description: 'Base path below the WebDAV server URL. `null` or `""` resets it to the default.' },
      basePath: { type: ['string', 'null'], description: 'Older name of `path`, read when `path` is not sent.' },
      confirm_existing_access: {
        type: 'boolean',
        description: 'Required for connection changes while WebDAV documents exist.',
      },
      clear_password: {
        type: 'boolean',
        description: 'Explicitly remove the stored password. Rejected when existing WebDAV documents require it.',
      },
    },
  },
  DocumentStorageTestRequest: {
    type: 'object',
    description: 'The fields of `DocumentStorageConfigRequest` to try; nothing is stored. A field that is not sent is taken from the stored configuration.',
    properties: {
      enabled: { type: 'boolean' },
      url: { type: ['string', 'null'], description: 'HTTP(S) WebDAV server URL, checked by the route after trimming.' },
      username: { type: ['string', 'null'] },
      password: { type: ['string', 'null'], writeOnly: true },
      path: { type: ['string', 'null'] },
      basePath: { type: ['string', 'null'], description: 'Older name of `path`, read when `path` is not sent.' },
      clear_password: { type: 'boolean' },
    },
  },
  GoogleDriveStorageStatus: {
    type: 'object',
    description: 'Google Drive connection state. OAuth tokens, folder IDs, codes and raw provider payloads are never returned.',
    properties: {
      configured: { type: 'boolean' },
      connected: { type: 'boolean' },
      account_email: { type: ['string', 'null'], format: 'email' },
      account_name: { type: ['string', 'null'] },
      folder_name: { type: 'string' },
      document_count: { type: 'integer', minimum: 0 },
      last_test: { type: ['string', 'null'], format: 'date-time' },
      last_error: { type: ['string', 'null'] },
      can_disconnect: { type: 'boolean' },
    },
    required: [
      'configured',
      'connected',
      'account_email',
      'account_name',
      'folder_name',
      'document_count',
      'last_test',
      'last_error',
      'can_disconnect',
    ],
  },
  GoogleDriveStorageStatusResponse: {
    type: 'object',
    properties: {
      data: { $ref: '#/components/schemas/GoogleDriveStorageStatus' },
    },
    required: ['data'],
  },
  DocumentStorageStatus: {
    type: 'object',
    description: 'Combined document-storage selection, effective target, WebDAV configuration and Google Drive connection status. Secrets are never returned.',
    properties: {
      enabled: { type: 'boolean' },
      configured: { type: 'boolean' },
      selected_upload_backend: {
        type: 'string',
        enum: ['local', 'webdav', 'google_drive'],
        description: 'Administrator-selected destination before the environment-managed local-folder override is applied.',
      },
      active_upload_backend: {
        type: 'string',
        enum: ['local', 'local_folder', 'webdav', 'google_drive'],
      },
      effective_target: {
        type: ['string', 'null'],
        description: 'Effective upload target: WebDAV URL, local folder path, Google Drive folder name, or null for the in-DB default.',
      },
      local_enabled: { type: 'boolean', description: 'Whether the local folder backend is enabled via env.' },
      local_path: { type: 'string', description: 'Container path for the local folder backend.' },
      webdav_document_count: { type: 'integer', minimum: 0 },
      google_drive_document_count: { type: 'integer', minimum: 0 },
      google_drive: { $ref: '#/components/schemas/GoogleDriveStorageStatus' },
      last_test: { type: ['string', 'null'], format: 'date-time' },
      last_error: { type: ['string', 'null'] },
      url: { type: ['string', 'null'], format: 'uri' },
      username: { type: ['string', 'null'] },
      base_path: { type: 'string' },
      password_configured: { type: 'boolean' },
      env_controlled: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          url: { type: 'boolean' },
          username: { type: 'boolean' },
          password: { type: 'boolean' },
          path: { type: 'boolean' },
        },
        required: ['enabled', 'url', 'username', 'password', 'path'],
      },
    },
    required: [
      'enabled',
      'configured',
      'selected_upload_backend',
      'active_upload_backend',
      'effective_target',
      'local_enabled',
      'local_path',
      'webdav_document_count',
      'google_drive_document_count',
      'google_drive',
      'last_test',
      'last_error',
      'url',
      'username',
      'base_path',
      'password_configured',
      'env_controlled',
    ],
  },
  DocumentStorageStatusResponse: {
    type: 'object',
    properties: {
      data: { $ref: '#/components/schemas/DocumentStorageStatus' },
    },
    required: ['data'],
  },
  DocumentStorageTestResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        properties: { ok: { type: 'boolean', const: true } },
        required: ['ok'],
      },
    },
    required: ['data'],
  },
  DmsAccount: {
    type: 'object',
    description: 'A configured DMS account. The api_token is never returned; use has_token to check whether one is stored.',
    properties: {
      id: { type: 'integer' },
      provider: { type: 'string', enum: [...DMS_PROVIDERS], description: 'DMS provider type' },
      name: { type: 'string' },
      base_url: { type: 'string', description: 'The address as stored, without trailing slashes.' },
      org_id: { type: 'string', description: 'The Papra organization; empty for Paperless.' },
      created_at: { type: 'string', format: 'date-time' },
      last_check: { type: ['string', 'null'], format: 'date-time' },
      has_token: { type: 'boolean', description: 'Whether an API token is stored for this account' },
    },
    required: ['id', 'provider', 'name', 'base_url', 'created_at', 'has_token'],
  },
  DmsAccountsResponse: {
    type: 'object',
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/DmsAccount' } },
    },
    required: ['data'],
  },
  DmsAccountResponse: {
    type: 'object',
    properties: {
      data: { $ref: '#/components/schemas/DmsAccount' },
    },
    required: ['data'],
  },
  DmsAccountCreateRequest: {
    type: 'object',
    description: 'Fields the schema does not name are ignored. Whether a field is empty after trimming, its length and the `http(s)://` of `base_url` are the route\'s checks, with `reason: "dms_field_required"` or `"dms_url_invalid"`.',
    properties: {
      provider: { type: 'string', enum: [...DMS_PROVIDERS], default: 'paperless', description: 'Without it `paperless`. Up to v2.93 an unknown value fell back to `paperless` silently; it is a 400 now.' },
      name: { type: 'string' },
      base_url: { type: 'string', description: 'The address of the DMS, starting with `http://` or `https://`.' },
      api_token: { type: 'string', writeOnly: true, description: 'API token for authenticating with the DMS. Write-only; never returned in responses.' },
      org_id: { type: 'string', description: 'The Papra organization ID; required by the route for `papra`, ignored for `paperless`.' },
    },
    required: ['name', 'base_url', 'api_token'],
  },
  DmsTestResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          status: { type: 'integer' },
        },
        required: ['ok', 'status'],
      },
    },
    required: ['data'],
  },
  DmsSearchResult: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'The document ID in the DMS, as text (a Papra ID is not a number). It is the `dms_document_id` of a link.' },
      title: { type: 'string' },
      created: { type: 'string', format: 'date-time' },
      filename: { type: ['string', 'null'] },
      url: { type: 'string', format: 'uri' },
    },
    required: ['id', 'title'],
  },
  DmsSearchResponse: {
    type: 'object',
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/DmsSearchResult' } },
    },
    required: ['data'],
  },
  BodyRowId: {
    anyOf: [{ type: 'integer', minimum: 1 }, { type: 'string', pattern: '^0*[1-9][0-9]*$' }],
    description: 'The ID of a row in a request body: a positive integer. A string of decimal digits is read as the same number (the older form of these fields); `"0"`, a sign, a fraction or anything else is refused.',
  },
  DmsLinkRequest: {
    type: 'object',
    description: 'Fields the schema does not name are ignored.',
    properties: {
      account_id: { $ref: '#/components/schemas/BodyRowId' },
      dms_document_id: {
        anyOf: [{ type: 'string', minLength: 1 }, { type: 'integer', minimum: 1 }],
        description: 'The document ID in the DMS (`id` of a search result), as text; a number is read as its digits. Text of nothing but spaces is the route\'s 400.',
      },
      category: { type: 'string', enum: [...DOCUMENT_CATEGORIES], default: 'other', description: 'Without it `other`. Up to v2.93 an unknown value became `other` silently; it is a 400 now.' },
      visibility: { type: 'string', enum: [...DOCUMENT_VISIBILITIES], default: 'family', description: 'Without it `family`. Up to v2.93 an unknown value became `family` - visible to the whole household - silently; it is a 400 now.' },
    },
    required: ['account_id', 'dms_document_id'],
  },
  DmsLinkResponse: {
    type: 'object',
    description: 'The created family_documents row. storage_provider is `external` and storage_backend is `dms` for linked DMS documents.',
    properties: {
      data: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          name: { type: 'string' },
          category: { type: ['string', 'null'] },
          visibility: { type: 'string' },
          storage_provider: { type: 'string', enum: ['external'] },
          storage_backend: { type: 'string', enum: ['dms'] },
          dms_account_id: { type: ['integer', 'null'] },
          external_url: { type: ['string', 'null'], format: 'uri' },
          created_at: { type: 'string', format: 'date-time' },
        },
        required: ['id', 'name', 'storage_provider', 'storage_backend'],
      },
    },
    required: ['data'],
  },
  DmsPushRequest: {
    type: 'object',
    description: 'Fields the schema does not name are ignored.',
    properties: {
      account_id: { $ref: '#/components/schemas/BodyRowId' },
      document_id: { $ref: '#/components/schemas/BodyRowId' },
    },
    required: ['account_id', 'document_id'],
  },
  DmsPushResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'object',
        properties: {
          taskId: { type: 'string' },
        },
        required: ['taskId'],
      },
    },
    required: ['data'],
  },
};
