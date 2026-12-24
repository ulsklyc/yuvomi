import { op, jsonBody, idParam, withCaseReasons } from '../helpers.js';
import { OPTIONAL_DATE_PATTERN } from '../../utils/datetime-pattern.js';
import { MODULE_FOLDER_KEYS } from '../../services/document-folders.js';
import {
  DOCUMENT_CATEGORIES, DOCUMENT_STATUSES, DOCUMENT_VISIBILITIES,
} from '../../services/document-fields.js';
import { MAX_MEMBER_IDS } from '../array-limits.js';

// ---------------------------------------------------------------------------
// Bausteine der Anfrage-Schemata (#2810, Gruppe 8). Das Schema traegt Typ und
// Gestalt; Laengen und Leere bleiben im Handler, weil er nach dem Trimmen
// zaehlt. Die Wertelisten kommen aus server/services/document-fields.js,
// aus derselben Quelle prueft die Route. Unbekannte Felder bleiben ignoriert.
// ---------------------------------------------------------------------------

const BAD_REQUEST = { $ref: '#/components/responses/BadRequest' };
const UNAUTHORIZED = { $ref: '#/components/responses/Unauthorized' };
const FORBIDDEN = { $ref: '#/components/responses/Forbidden' };
const SERVER_ERROR = { $ref: '#/components/responses/InternalServerError' };
const API_ERROR = { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } };

/**
 * A JSON body. `{}` sent on purpose counts as sent; a call without a body is 400.
 * @param {Record<string, unknown>} properties
 * @param {string[]} [required]
 * @param {boolean} [mandatory]
 */
const body = (properties, required = [], mandatory = true) => ({
  required: mandatory,
  description: 'JSON request body. Fields the schema does not name are ignored.',
  content: { 'application/json': { schema: { type: 'object', properties, ...(required.length ? { required } : {}) } } },
});

/**
 * Free text the route trims and counts.
 * @param {string} description
 */
const text = (description) => ({ type: 'string', description: `${description} Trimmed and counted by the route; empty or too long is its 400.` });
/** @param {string} description */
const optionalText = (description) => ({ type: ['string', 'null'], description: `${description} \`null\` or \`""\` means none.` });
/**
 * A row id in a body, or `null` for none.
 * @param {string} description
 */
const rowIdOrNull = (description) => ({
  anyOf: [{ $ref: '#/components/schemas/BodyRowId' }, { type: 'null' }],
  description: `${description} A positive integer; a string of decimal digits is the older form and reads the same. \`null\` means none.`,
});
const EXPIRES_AT = {
  type: ['string', 'null'],
  pattern: OPTIONAL_DATE_PATTERN,
  description: '`YYYY-MM-DD`, e.g. a passport or permit expiry; whether the day exists is the route\'s check. `null` or `""` clears it.',
};
const EXPIRY_REMINDER_DAYS = {
  anyOf: [{ type: 'integer', minimum: 0, maximum: 365 }, { type: 'null' }, { type: 'string', enum: [''] }],
  description: 'Days before `expires_at` to remind, 0-365. `null` or `""`: no reminder. Up to v2.93 `true` counted as 1 and digit text as its number; both are a 400 now.',
};
const ALLOWED_MEMBER_IDS = {
  type: 'array',
  maxItems: MAX_MEMBER_IDS,
  items: { type: 'integer', minimum: 1 },
  description: 'The household members who may see a `restricted` document; read only for `restricted`. An id without an account or of someone who is not a household member is the route\'s 400.',
};
const CATEGORY = { type: 'string', enum: [...DOCUMENT_CATEGORIES] };
const VISIBILITY = { type: 'string', enum: [...DOCUMENT_VISIBILITIES] };
const STATUS = { type: 'string', enum: [...DOCUMENT_STATUSES] };

const documentId = () => idParam('id', 'Document ID, plain decimal digits.');
const folderId = () => idParam('id', 'Folder ID, plain decimal digits; `0` or below is the route\'s 400 `Invalid folder id.`.');
const accountId = () => idParam('id', 'DMS account ID, plain decimal digits.');

/** `/api/v1/documents/meta/options` to `/api/v1/documents/storage/google-drive/disconnect`. */
function documentsStoragePaths() {
  return {
    '/api/v1/documents/meta/options': {
      get: op({
        summary: 'Get family document options',
        tag: 'Documents',
        description: 'Returns supported categories, visibility modes, statuses, legacy storage providers, the active upload backend, file size limit and MIME types.',
        responses: {
          200: {
            description: 'Document metadata options',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DocumentOptionsResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/documents/storage/config': {
      get: op({
        summary: 'Get document-storage configuration',
        tag: 'Documents',
        admin: true,
        description: 'Returns the selected and effective upload destinations, local-folder override, WebDAV configuration and secret-free Google Drive status. Environment-controlled WebDAV fields are reported individually. Passwords and OAuth tokens are never returned.',
        responses: {
          200: {
            description: 'Effective document-storage status',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DocumentStorageStatusResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      put: op({
        summary: 'Update document-storage configuration',
        tag: 'Documents',
        admin: true,
        stateChanging: true,
        description: 'Updates the explicit upload destination and any DB-backed WebDAV fields not controlled by environment variables. Sending only `selected_upload_backend` leaves WebDAV fields unchanged. Google Drive must be connected before selection, and a successful OAuth callback never changes the selector. When WebDAV documents exist, connection changes require `confirm_existing_access: true` and a successful read check against an existing object. Use `clear_password: true` to explicitly remove a stored password.',
        requestBody: jsonBody('#/components/schemas/DocumentStorageConfigRequest'),
        responses: {
          200: {
            description: 'Updated effective document-storage status',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DocumentStorageStatusResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          409: { description: 'Protected configuration change rejected', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/documents/storage/test': {
      post: op({
        summary: 'Test WebDAV document storage',
        tag: 'Documents',
        admin: true,
        stateChanging: true,
        description: 'Tests the effective hybrid configuration with a temporary PUT/GET/DELETE roundtrip in the target folder without persisting supplied connection fields.',
        requestBody: jsonBody('#/components/schemas/DocumentStorageTestRequest'),
        responses: {
          200: {
            description: 'Connection roundtrip succeeded',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DocumentStorageTestResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          502: { description: 'Connection roundtrip failed', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/documents/storage/google-drive/auth': {
      get: op({
        summary: 'Start Google Drive document-storage OAuth',
        tag: 'Documents',
        admin: true,
        description: 'Creates a Drive-specific OAuth state value and redirects to Google with the least-privilege `drive.file` scope. Calendar OAuth state and tokens are not reused.',
        responses: {
          302: { description: 'Redirect to Google OAuth consent' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          502: { description: 'Google Drive OAuth is not configured' },
        },
      }),
    },
    '/api/v1/documents/storage/google-drive/callback': {
      get: op({
        summary: 'Complete Google Drive document-storage OAuth',
        tag: 'Documents',
        admin: true,
        description: 'Validates Drive-specific OAuth state and candidate credentials before replacing stored Drive tokens, then redirects to the Documents storage settings. A successful callback does not select Drive for uploads. Google calls it as a plain redirect, so it takes no CSRF header; every outcome of the exchange is a redirect. Further parameters Google adds (`authuser`, `prompt`, `hd`) are ignored.',
        params: [
          { name: 'code', in: 'query', required: false, schema: { type: 'string' }, description: 'The authorization code. Without it the callback redirects with `drive_error`.' },
          { name: 'state', in: 'query', required: false, schema: { type: 'string' }, description: 'The state value of the OAuth start; it must match the session.' },
          { name: 'error', in: 'query', required: false, schema: { type: 'string' }, description: 'The refusal Google reports, e.g. `access_denied`.' },
          { name: 'scope', in: 'query', required: false, schema: { type: 'string' }, description: 'The granted scopes, space-separated.' },
        ],
        responses: {
          302: { description: 'Redirect to Documents storage settings with drive_ok or drive_error' },
          400: BAD_REQUEST,
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
        },
      }),
    },
    '/api/v1/documents/storage/google-drive/test': {
      post: op({
        summary: 'Test Google Drive document storage',
        tag: 'Documents',
        admin: true,
        stateChanging: true,
        description: 'Runs a temporary create, read, verify and delete roundtrip in the private Yuvomi/Documents folder.',
        responses: {
          200: {
            description: 'Connection roundtrip succeeded',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DocumentStorageTestResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          502: { description: 'Connection roundtrip failed', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
        },
      }),
    },
    '/api/v1/documents/storage/google-drive/disconnect': {
      delete: op({
        summary: 'Disconnect Google Drive document storage',
        tag: 'Documents',
        admin: true,
        stateChanging: true,
        description: 'Deletes only Yuvomi\'s local Drive token state. It does not revoke shared Google credentials. Disconnection is blocked while Drive is selected or Drive-backed documents exist.',
        responses: {
          200: {
            description: 'Google Drive disconnected',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/GoogleDriveStorageStatusResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          409: { description: 'Drive is selected or Drive-backed documents still exist', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
        },
      }),
    },
  };
}

/** `/api/v1/documents/folders` to `/api/v1/documents/folders/{id}/delete-impact`. */
function documentsFolderPaths() {
  return {
    '/api/v1/documents/folders': {
      get: op({ summary: 'List document folders', tag: 'Documents' }),
      post: op({
        summary: 'Create document folder',
        tag: 'Documents',
        stateChanging: true,
        requestBody: body({
          name: text('The folder name.'),
          parent_id: rowIdOrNull('The parent folder; `null` places the folder at the top.'),
        }, ['name']),
        responses: {
          201: { description: 'Document folder created' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          409: { description: 'Sibling name conflict or the parent folder is in an active deletion batch' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/documents/folders/{id}': {
      put: op({
        summary: 'Rename or move document folder',
        tag: 'Documents',
        params: [folderId()],
        stateChanging: true,
        description: 'Each field is optional and one that is not sent stays as it is: a rename does not move the folder, a move does not rename it.',
        requestBody: body({
          name: text('The new folder name.'),
          parent_id: rowIdOrNull('The new parent folder; `null` moves the folder to the top.'),
        }),
        responses: {
          200: { description: 'Document folder updated' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          404: { description: 'Folder not found' },
          409: { description: 'Sibling name conflict or the folder is in an active deletion batch' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      delete: op({
        summary: 'Delete a document folder subtree',
        tag: 'Documents',
        stateChanging: true,
        description: 'Deletes the folder and all subfolders. `documents=unfile` keeps every document row and clears its folder link, including documents hidden from the caller, while reporting only the visible unfile count. `documents=delete` requires the opaque HMAC snapshot from the latest delete-impact response; the token binds exact folder identities and the document and collateral-link identities visible to the caller. The route then sequentially deletes visible document content and rows while locking the previewed identities, subtree targets and new document links. Documents hidden from the caller are never deleted, locked or reported in either mode: they keep their row and lose only their folder link, as with `documents=unfile`, so the answer is the same with and without them. Destructive deletion is rejected before the first storage operation: first with 409 `FOLDER_CONTENT_CHANGED` if the previewed visible identities changed, then with 403 `FOLDER_DOCUMENTS_NOT_MANAGEABLE` if a non-admin does not own every visible document. `documents=unfile` is not blocked by a single-document deletion in progress, only by an overlapping folder deletion. A 207 response distinguishes storage, database-row and concurrent-content failures while retaining the folder subtree; it names only documents visible to the caller.',
        params: [
          folderId(),
          {
            name: 'documents',
            in: 'query',
            required: false,
            description: 'What happens to the documents in the subtree. Up to v2.93 an empty value counted as `unfile`; it is a 400 now.',
            schema: { type: 'string', enum: ['unfile', 'delete'], default: 'unfile' },
          },
          {
            name: 'expected_documents',
            in: 'query',
            required: false,
            description: 'Visible document count from the latest delete-impact response. A mismatch rejects the request before deletion. Up to v2.93 an empty value counted as 0; it is a 400 now.',
            schema: { type: 'integer', minimum: 0 },
          },
          {
            name: 'expected_folders',
            in: 'query',
            required: false,
            description: 'Folder count from the latest delete-impact response. A mismatch rejects the request before deletion.',
            schema: { type: 'integer', minimum: 0 },
          },
          {
            name: 'expected_snapshot',
            in: 'query',
            required: false,
            description: 'Identity-bound snapshot from the latest delete-impact response. Required when documents=delete; a mismatch rejects the request before deletion.',
            schema: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          },
        ],
        responses: {
          200: { description: 'Folder subtree deleted' },
          207: { description: 'Some documents were deleted, but storage failures or a concurrent content change left the folder subtree in place' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { description: 'documents=delete only: the subtree holds a visible document the caller may not manage (reason FOLDER_DOCUMENTS_NOT_MANAGEABLE). Checked after the snapshot comparison; hidden documents never cause it.' },
          404: { description: 'Folder not found' },
          409: { description: 'Folder contents changed after the impact preview or the subtree overlaps an active deletion batch' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/documents/folders/{id}/delete-impact': {
      get: op({
        summary: 'Preview the impact of deleting a document folder subtree',
        tag: 'Documents',
        description: 'Returns the visible document count, exact folder count, affected-record counts grouped by module, an opaque HMAC snapshot bound to the folder identities and the visible document and collateral-link identities (changes to hidden documents or hidden records never change it), and `can_delete_documents`: whether the caller may delete every document they can see (always true for an admin). `linked_records` counts, per module, only records the caller can see there; a module the caller may not read (member right or token scope; shared expenses follow `budget`) is `null`, not zero. Hidden documents change nothing in this response - neither a count nor `can_delete_documents` reveals them; a destructive `DELETE` leaves them in place and only clears their folder link.',
        params: [folderId()],
        responses: {
          200: { description: 'Folder deletion impact' },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          404: { description: 'Folder not found' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}

/** `/api/v1/documents`. */
function documentsListPaths() {
  return {
    '/api/v1/documents': {
      get: op({
        summary: 'List family documents',
        tag: 'Documents',
        params: [
          {
            name: 'status',
            in: 'query',
            required: false,
            description: 'Up to v2.93 an unknown value listed the active documents silently; it is a 400 now.',
            schema: { ...STATUS, default: 'active' },
          },
          {
            name: 'category',
            in: 'query',
            required: false,
            description: 'Up to v2.93 an unknown value listed every category silently; it is a 400 now.',
            schema: CATEGORY,
          },
          {
            name: 'folder_id',
            in: 'query',
            required: false,
            description: 'Only documents in this folder and the folders below it. A folder that does not exist lists nothing. Up to v2.93 a value that was not a positive integer listed every document silently; it is a 400 now.',
            schema: { type: 'integer', minimum: 1 },
          },
          {
            name: 'expiring',
            in: 'query',
            required: false,
            description: 'Only documents whose expires_at is within the next N days or already past. Up to v2.93 an invalid value was skipped silently (no filter); it is a 400 now.',
            schema: { type: 'integer', minimum: 0 },
          },
          {
            name: 'subject_user_id',
            in: 'query',
            required: false,
            description: 'Only documents about this household member. Filters the documents the caller can see and widens nothing. An invalid value answers 400.',
            schema: { type: 'integer', minimum: 1 },
          },
        ],
        responses: {
          200: {
            description: 'Visible family documents',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/FamilyDocumentsResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      post: op({
        summary: 'Upload family document',
        tag: 'Documents',
        stateChanging: true,
        description: 'Stores a document using the active upload backend (`local`, `webdav`, or `google_drive`) with family, restricted, or private visibility. File content is sent as a base64 data URL in `content_data`. An environment-managed local folder may override the selected destination. Filing: `folder_id` targets an existing folder; `folder_key` names the system folder a module files its receipts in (`budget`, `tasks`, `splitExpenses`, `inventory`, `housekeeping`, `calendarItems`) and is what identifies it, while `folder_name` is only the label used if that folder still has to be created. Sending `folder_name` alone still works and matches on the name, which is what two clients in different languages used to file into two separate folders. `subject_user_id` names the household member the document is about.',
        requestBody: body({
          name: text('The document name.'),
          original_name: text('The file name of the upload.'),
          description: optionalText('Free text.'),
          content_data: { type: 'string', description: 'The file as a base64 data URL (`data:<type>;base64,...`). Its grammar, type, size and signature are the route\'s checks, with their own `reason`.' },
          category: { ...CATEGORY, default: 'other', description: 'Without it `other`. Up to v2.93 an unknown value became `other` silently; it is a 400 now.' },
          visibility: { ...VISIBILITY, default: 'family', description: 'Without it `family`. Up to v2.93 an unknown value became `family` - visible to the whole household - silently; it is a 400 now.' },
          status: { ...STATUS, description: 'Not read on upload: a new document is `active`.' },
          folder_id: rowIdOrNull('An existing folder to file the document in.'),
          folder_key: { type: 'string', enum: [...MODULE_FOLDER_KEYS], description: 'The system folder of a module. Up to v2.93 an unknown key was dropped silently; it is a 400 now.' },
          folder_name: optionalText('The label of the folder `folder_key` names, used if it still has to be created; alone it matches a folder by name.'),
          expires_at: EXPIRES_AT,
          expiry_reminder_days: EXPIRY_REMINDER_DAYS,
          subject_user_id: rowIdOrNull('The household member the document is about.'),
          allowed_member_ids: ALLOWED_MEMBER_IDS,
        }, ['name', 'original_name', 'content_data']),
        responses: {
          201: {
            description: 'Document created',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/FamilyDocumentResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          409: { description: 'The document storage settings changed while the file was uploaded (`storage_code` `DOCUMENT_STORAGE_CONFIG_CHANGED`); no document is created and the uploaded file is removed again, the upload may be sent again', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
          502: { description: 'Document-storage operation failed', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  };
}

/** `/api/v1/documents/{id}` to `/api/v1/documents/{id}/download`. */
function documentsItemPaths() {
  return {
    '/api/v1/documents/{id}': {
      put: op({
        summary: 'Update family document metadata',
        tag: 'Documents',
        params: [documentId()],
        stateChanging: true,
        description: 'Updates name, description, category, status, visibility, folder, expiry, allowed member IDs and the member the document is about (`subject_user_id`, `null` clears it). A field that is not sent stays as it is - except `allowed_member_ids`, which is required: the access list is replaced on every update (full representation, RFC 9110). Up to v2.93 it could be left out and the list became empty, so a `restricted` document lost every member it was shared with; that is a 400 now, before the 404. Only the owner or an admin can update a document.',
        requestBody: body({
          name: text('The document name.'),
          description: optionalText('Free text.'),
          category: { ...CATEGORY, description: 'Up to v2.93 an unknown value was ignored silently; it is a 400 now.' },
          visibility: { ...VISIBILITY, description: 'Up to v2.93 an unknown value was ignored silently; it is a 400 now.' },
          status: { ...STATUS, description: 'Up to v2.93 an unknown value was ignored silently; it is a 400 now.' },
          folder_id: rowIdOrNull('The folder to file the document in; `null` takes it out of its folder.'),
          expires_at: EXPIRES_AT,
          expiry_reminder_days: EXPIRY_REMINDER_DAYS,
          subject_user_id: rowIdOrNull('The household member the document is about.'),
          allowed_member_ids: {
            ...ALLOWED_MEMBER_IDS,
            description: 'Required: the household members who may see a `restricted` document, replacing the stored list; `[]` shares it with nobody. For `family` or `private` the list is ignored and the stored one is emptied. An id without an account or of someone who is not a household member is the route\'s 400.',
          },
        }, ['allowed_member_ids']),
        responses: {
          200: {
            description: 'Document metadata updated',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/FamilyDocumentResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'Document not found' },
          409: { description: 'Document is part of an active folder deletion batch' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      delete: op({
        summary: 'Delete family document',
        tag: 'Documents',
        params: [documentId()],
        stateChanging: true,
        description: 'Deletes a document. Only the owner or an admin can delete it.',
        responses: {
          204: { description: 'Document deleted' },
          400: BAD_REQUEST,
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'Document not found' },
          409: { description: 'Document is part of an active folder deletion batch' },
          502: { description: 'Remote document deletion failed; the database row remains', content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/documents/{id}/archive': {
      patch: op({
        summary: 'Archive or restore family document',
        tag: 'Documents',
        params: [documentId()],
        stateChanging: true,
        documentDeleteConflict: true,
        description: 'Archives the document by default, also without a body. Send `{ "archived": false }` to restore it to active status. Up to v2.93 `"false"` and `0` archived it; they are a 400 now.',
        requestBody: body({ archived: { type: 'boolean' } }, [], false),
        responses: {
          200: { description: 'Successful response' },
          400: BAD_REQUEST,
          401: UNAUTHORIZED,
          403: FORBIDDEN,
          404: { description: 'Document not found', content: API_ERROR },
          500: SERVER_ERROR,
        },
      }),
    },
    '/api/v1/documents/{id}/preview': {
      get: op({
        summary: 'Preview family document file',
        tag: 'Documents',
        params: [documentId()],
        description: 'Returns inline bytes for supported previewable document types.',
        responses: {
          200: {
            description: 'Document preview bytes',
            content: {
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
          400: BAD_REQUEST,
          401: { $ref: '#/components/responses/Unauthorized' },
          404: { description: 'Document not found' },
          415: { description: 'The document type has no preview' },
          500: { $ref: '#/components/responses/InternalServerError' },
          502: { description: 'Document-storage operation failed', content: API_ERROR },
          503: { description: 'A restore is running' },
        },
      }),
    },
    '/api/v1/documents/{id}/download': {
      get: op({
        summary: 'Download family document file',
        tag: 'Documents',
        params: [documentId()],
        responses: {
          200: {
            description: 'Document file bytes',
            content: {
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
          400: BAD_REQUEST,
          401: { $ref: '#/components/responses/Unauthorized' },
          404: { description: 'Document not found' },
          500: { $ref: '#/components/responses/InternalServerError' },
          502: { description: 'Document-storage operation failed', content: API_ERROR },
          503: { description: 'A restore is running' },
        },
      }),
    },
  };
}

/** `/api/v1/documents/dms/accounts` to `/api/v1/documents/dms/push`. */
function documentsDmsPaths() {
  return {
    '/api/v1/documents/dms/accounts': {
      get: op({
        summary: 'List DMS accounts',
        tag: 'Documents',
        admin: true,
        description: 'Returns configured DMS accounts without the api_token. Each item includes `has_token` to indicate whether a token is stored.',
        responses: {
          200: {
            description: 'DMS accounts',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DmsAccountsResponse' } } },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      post: op({
        summary: 'Create DMS account',
        tag: 'Documents',
        admin: true,
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/DmsAccountCreateRequest'),
        responses: {
          201: {
            description: 'DMS account created',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DmsAccountResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          409: { description: 'An account with this base_url already exists', content: API_ERROR },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/documents/dms/accounts/{id}': {
      delete: op({
        summary: 'Delete DMS account',
        tag: 'Documents',
        admin: true,
        stateChanging: true,
        params: [accountId()],
        responses: {
          204: { description: 'DMS account deleted' },
          400: BAD_REQUEST,
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'DMS account not found' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/documents/dms/accounts/{id}/test': {
      post: op({
        summary: 'Test DMS account connection',
        tag: 'Documents',
        admin: true,
        stateChanging: true,
        params: [accountId()],
        responses: {
          200: {
            description: 'Connection test result',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DmsTestResponse' } } },
          },
          400: BAD_REQUEST,
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'DMS account not found', content: API_ERROR },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
    '/api/v1/documents/dms/search': {
      get: op({
        summary: 'Search documents in a DMS account',
        tag: 'Documents',
        admin: true,
        params: [
          {
            name: 'account_id',
            in: 'query',
            required: true,
            schema: { type: 'integer', minimum: 1 },
            description: 'DMS account ID to search in, plain decimal digits.',
          },
          {
            name: 'q',
            in: 'query',
            required: false,
            schema: { type: 'string' },
            description: 'Search query string. When empty, all documents in the DMS account are listed.',
          },
        ],
        responses: {
          200: {
            description: 'DMS search results',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DmsSearchResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'DMS account not found' },
          500: { $ref: '#/components/responses/InternalServerError' },
          502: { description: 'The DMS search failed', content: API_ERROR },
        },
      }),
    },
    '/api/v1/documents/dms/link': {
      post: op({
        summary: 'Link a DMS document to the family document library',
        tag: 'Documents',
        admin: true,
        stateChanging: true,
        description: 'Creates a family_documents entry with legacy storage_provider `external` and storage_backend `dms`, pointing to a document already stored in the DMS.',
        requestBody: jsonBody('#/components/schemas/DmsLinkRequest'),
        responses: {
          201: {
            description: 'Document linked',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DmsLinkResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'DMS account not found, or the document not found in the remote system', content: API_ERROR },
          409: { description: 'Document is already linked', content: API_ERROR },
          500: { $ref: '#/components/responses/InternalServerError' },
          502: { description: 'The DMS could not be reached', content: API_ERROR },
        },
      }),
    },
    '/api/v1/documents/dms/push': {
      post: op({
        summary: 'Push a document to a DMS account',
        tag: 'Documents',
        admin: true,
        stateChanging: true,
        description: 'Uploads a document with storage_backend `local`, `webdav`, or `google_drive` to the specified DMS account. Only storage_backend `dms` means the document is already stored in the DMS. Returns a task ID for async tracking.',
        requestBody: jsonBody('#/components/schemas/DmsPushRequest'),
        responses: {
          202: {
            description: 'Push task accepted',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/DmsPushResponse' } } },
          },
          400: { $ref: '#/components/responses/BadRequest' },
          401: { $ref: '#/components/responses/Unauthorized' },
          403: { $ref: '#/components/responses/Forbidden' },
          404: { description: 'Document or DMS account not found', content: API_ERROR },
          500: { $ref: '#/components/responses/InternalServerError' },
          502: { description: 'Reading the document or the upload to the DMS failed', content: API_ERROR },
        },
      }),
    },
  };
}

/** `/api/v1/documents/{id}/thumbnail` to `/api/v1/documents/dms/thumbnail`. */
function documentsThumbnailPaths() {
  return {
    '/api/v1/documents/{id}/thumbnail': {
      get: op({
        summary: 'Fetch the thumbnail of a document',
        tag: 'Documents',
        params: [documentId(), {
          name: 'v', in: 'query', required: false, schema: { type: 'string' },
          description: 'The document\'s `updated_at`, so that a changed document has a new address. Not read by the server.',
        }],
        description: 'Subject to the same visibility rules as the document itself. A document linked from a DMS or stored in Google Drive has one, taken from that service without reading the file; local and WebDAV documents have none. '
          + 'For a Drive document the response carries `Cache-Control: private, no-cache` and an `ETag`, so a client revalidates on every use and `If-None-Match` answers `304` without a request to Google. A DMS thumbnail and every error stay `no-store`.',
        responses: {
          200: { description: 'The image bytes', content: { 'image/*': { schema: { type: 'string', format: 'binary' } } } },
          304: { description: 'Not modified (Drive documents, matching `If-None-Match`)' },
          400: BAD_REQUEST,
          401: UNAUTHORIZED,
          404: { description: 'Document not found, or its DMS account is gone' },
          415: { description: 'The document has no thumbnail' },
          500: SERVER_ERROR,
          502: { description: 'The thumbnail could not be loaded' },
          503: { description: 'A restore is running' },
        },
      }),
    },
    '/api/v1/documents/dms/thumbnail': {
      get: op({
        summary: 'Fetch a thumbnail from the connected DMS',
        tag: 'Documents',
        admin: true,
        description: 'Proxies the image from Paperless/Papra so the browser never needs the DMS credentials. Admin-only like the search it belongs to: it reaches the whole DMS, past the visibility of the documents module.',
        params: [
          { name: 'account_id', in: 'query', required: true, schema: { type: 'integer', minimum: 1 }, description: 'DMS account ID, plain decimal digits.' },
          { name: 'dms_document_id', in: 'query', required: true, schema: { type: 'string', minLength: 1 }, description: 'The document ID in the DMS (`id` of a search result). Nothing but spaces is the route\'s 400.' },
        ],
        responses: {
          200: { description: 'The image bytes (PNG, JPEG, WebP or GIF)', content: { 'image/*': { schema: { type: 'string', format: 'binary' } } } },
          400: BAD_REQUEST,
          401: UNAUTHORIZED,
          403: FORBIDDEN,
          404: { description: 'DMS account not found, or the document not found in the DMS', content: API_ERROR },
          415: { description: 'The DMS has no thumbnail for this document', content: API_ERROR },
          500: SERVER_ERROR,
          502: { description: 'The thumbnail could not be loaded', content: API_ERROR },
        },
      }),
    },
  };
}

export function documentsPaths() {
  return withCaseReasons('documents', CASE_REASONS, {
    ...paperlessFolderPaths(),
    ...paperlessTagPaths(),
    ...paperlessLiveSettingsPaths(),
    ...documentsStoragePaths(),
    ...documentsFolderPaths(),
    ...documentsListPaths(),
    ...documentsItemPaths(),
    ...documentsDmsPaths(),
    ...documentsThumbnailPaths(),
  });
}

// #1909: die Faelle, die ein Nutzer erreicht, tragen einen `reason` neben dem
// englischen `error` - je Operation der Satz, der sie nennt.
const FOLDER_GONE = '`documents_folder_not_found` (404, the folder does not exist)';
const SELECTED_FOLDER_GONE = '`documents_selected_folder_not_found` (400, the chosen parent or target folder does not exist)';
const FOLDER_TREE = '`documents_folder_exists` (409, a sibling has this name), `documents_folder_too_deep` (400, `params.limit` is the maximum depth)';
const DOCUMENT_GONE = '`documents_document_not_found` (404, the document does not exist or is not visible to the caller)';
const STORAGE_FAILED = '`documents_storage_failed` (502, the storage backend failed)';
// The class in `detail` only where the admin reads the answer (#2622).
const STORAGE_FAILED_ADMIN = '`documents_storage_failed` (502, the storage backend failed; a refused or unreachable WebDAV store adds its class in `detail`, such as `HTTP 401` or `ECONNREFUSED`, never its text)';
const FILE_CASES = '`documents_file_type_not_allowed`, `documents_file_content_mismatch`, `documents_file_empty` (400), `documents_storage_failed` (502, the storage backend failed)';
const CASE_REASONS = {
  '/api/v1/documents/dms/paperless/folders': {
    post: '`paperless_folder_invalid` (400, a restricted audience is empty or a filter tag is unavailable)',
  },
  '/api/v1/documents/dms/paperless/folders/{id}': {
    put: '`paperless_folder_invalid` (400, a restricted audience is empty)',
  },
  '/api/v1/documents/folders': { post: `${SELECTED_FOLDER_GONE}, ${FOLDER_TREE}` },
  '/api/v1/documents/folders/{id}': {
    put: `${FOLDER_GONE}, ${SELECTED_FOLDER_GONE}, ${FOLDER_TREE}`,
    delete: FOLDER_GONE,
  },
  '/api/v1/documents/folders/{id}/delete-impact': { get: FOLDER_GONE },
  '/api/v1/documents': { post: `${SELECTED_FOLDER_GONE}, ${FILE_CASES}` },
  '/api/v1/documents/{id}': {
    put: `${DOCUMENT_GONE}, ${SELECTED_FOLDER_GONE}`,
    delete: `${DOCUMENT_GONE}, \`documents_storage_failed\` (502)`,
  },
  '/api/v1/documents/{id}/archive': { patch: DOCUMENT_GONE },
  '/api/v1/documents/storage/config': {
    get: STORAGE_FAILED_ADMIN,
    put: STORAGE_FAILED_ADMIN,
  },
  '/api/v1/documents/storage/test': { post: STORAGE_FAILED_ADMIN },
  '/api/v1/documents/{id}/preview': { get: STORAGE_FAILED },
  '/api/v1/documents/{id}/download': { get: STORAGE_FAILED },
  '/api/v1/documents/dms/accounts': {
    post: '`dms_field_required` (400, name, base URL, API token or - for Papra - the organization ID is empty), '
      + '`dms_url_invalid` (400, the base URL does not start with http:// or https://), '
      + '`dms_account_exists` (409, an account with this base URL already exists)',
  },
  '/api/v1/documents/dms/accounts/{id}': { delete: '`dms_account_not_found` (404)' },
  '/api/v1/documents/dms/accounts/{id}/test': { post: '`dms_account_not_found` (404)' },
  '/api/v1/documents/dms/search': { get: '`dms_account_not_found` (404)' },
  '/api/v1/documents/dms/thumbnail': { get: '`dms_account_not_found` (404)' },
  '/api/v1/documents/dms/link': {
    post: '`dms_account_not_found` (404), `dms_document_not_found` (404, gone in the DMS), `dms_document_already_linked` (409), `dms_unreachable` (502)',
  },
  '/api/v1/documents/dms/push': {
    post: `\`dms_account_not_found\` (404), ${DOCUMENT_GONE}, \`dms_document_already_stored\` (400), \`documents_storage_failed\` (502, reading the document failed), \`dms_unreachable\` (502)`,
  },
};

const PAPERLESS_ID = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };

/** Virtual-folder IDs belong to their own namespace, never family_documents. */
function paperlessTagPaths() {
  const root = '/api/v1/documents/dms/paperless';
  const error = { content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } };
  const responses = {
    200: { description: 'Live tag data; Cache-Control: no-store.' },
    400: { ...error, description: 'paperless_tags_invalid' },
    401: { $ref: '#/components/responses/Unauthorized' },
    403: { ...error, description: 'Permission denied or Documents module/scope denied' },
    404: { ...error, description: 'Document, folder or Paperless account not accessible' },
    409: { ...error, description: 'paperless_tags_changed or paperless_folder_changed; reload before retrying' },
    502: { ...error, description: 'paperless_unavailable' },
    503: { ...error, description: 'restore_in_progress' },
    500: { $ref: '#/components/responses/InternalServerError' },
  };
  /** @type {Record<string, object>} */
  const result = {
    [`${root}/tags`]: { get: op({ summary: 'Browse existing Paperless tags', tag: 'Documents', admin: true,
      description: 'Requires documents:write. Returns data [{id,name}], meta {page,count,has_more}; 100 source tags per page. Optional folder_id restricts the catalogue to a folder owned by the caller, its token mode and centrally enabled tag IDs. Without folder_id, uses the central connection. Never follows absolute pagination URLs.',
      params: [{ name: 'account_id', in: 'query', required: true, schema: PAPERLESS_ID },
        { name: 'folder_id', in: 'query', schema: PAPERLESS_ID },
        { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100000, default: 1 } }], responses }) },
  };
  for (const folder of [false, true]) {
    const path = folder ? `${root}/folders/{id}/documents/{documentId}/tags` : `${root}/documents/{id}/tags`;
    const params = [idParam(), ...(folder ? [idParam('documentId')] : [])];
    const description = 'Requires Documents read access and a visible Paperless link or current saved-view match. '
      + 'GET returns data {tags:[{id,name}],tag_ids,unresolved_tag_ids,can_edit,account_id?,catalogue_folder_id?,editable_tag_ids?}; hidden tag names fall back to #ID. '
      + 'Folder requests use the configured shared/personal token; missing personal credentials never fall back to the shared token. '
      + 'PUT requires documents:write and an administrator; folders additionally require their creating administrator. '
      + 'Only tags are changed in Paperless. expected_tags must match the current tag IDs before PATCH; '
      + 'this check detects intervening edits but is not an atomic compare-and-swap at Paperless. '
      + 'Folder writes enforce editable_tag_ids (null means all); assignments outside that selection must be preserved. '
      + 'Tag changes may remove the document from its saved view.';
    result[path] = {
      get: op({ summary: 'Read assigned Paperless document tags', tag: 'Documents', params, description, responses }),
      put: op({ summary: 'Set existing Paperless document tags', tag: 'Documents', admin: true, stateChanging: true, params, description,
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['tags', 'expected_tags'],
          'x-reason': 'paperless_tags_invalid',
          properties: Object.fromEntries(['tags', 'expected_tags'].map((name) => [name, {
            type: 'array', maxItems: 1000, 'x-reason': 'paperless_tags_invalid',
            items: { ...PAPERLESS_ID, 'x-reason': 'paperless_tags_invalid' },
          }])) } } } }, responses }),
    };
  }
  return result;
}

function paperlessFolderPaths() {
  const root = '/api/v1/documents/dms/paperless';
  const id = idParam();
  const page = { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100000, default: 1 } };
  const error = { content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } };
  const responses = {
    200: { description: 'Successful response. Lists contain data plus meta {page, count, has_more}; every page has at most 50 items.' },
    400: { ...error, description: 'Validation fields, paperless_folder_invalid, a non-household recipient or paperless_share_confirmation' },
    401: { $ref: '#/components/responses/Unauthorized' },
    403: { ...error, description: 'Module/scope denied or creating administrator required; generic permission refusal' },
    404: { ...error, description: 'paperless_folder_not_found, paperless_document_not_found or paperless_account_not_found' },
    409: { ...error, description: 'paperless_folder_changed while loading' },
    422: { ...error, description: 'paperless_view_unsupported; unknown filters are never omitted' },
    502: { ...error, description: 'paperless_unavailable; upstream details are not disclosed' },
    503: { ...error, description: 'restore_in_progress; retry after the database restore finishes' },
    500: { $ref: '#/components/responses/InternalServerError' },
  };
  const note = 'Requires Documents module access (documents:read for reads, documents:write for mutations). '
    + 'Private folders are visible only to their creator; restricted folders additionally admit selected household members; family folders delegate read/download of all current and future view matches. '
    + 'The configured shared or personal token must also be authorized by Paperless; personal mode never falls back to the central token. '
    + 'Only the creating administrator may edit or disconnect a binding. No files or local document references are created or deleted. '
    + 'Responses use Cache-Control: no-store.';
  /** @param {string} summary @param {object} [extra] */
  const operation = (summary, extra = {}) => op({ summary, tag: 'Documents', description: note, responses: { ...responses }, ...extra });
  /** @param {boolean} create */
  const body = (create) => ({ required: true, content: { 'application/json': { schema: {
    type: 'object', required: create ? ['name', 'account_id'] : ['name', 'visibility'],
    ...(create ? { oneOf: [
      { required: ['view_id'], properties: { view_id: {} } },
      { required: ['tag_filter'], properties: { tag_filter: {} } },
    ] } : { 'x-reason': 'paperless_folder_invalid' }),
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S', 'x-reason': 'paperless_folder_invalid' },
      visibility: { type: 'string', enum: ['private', 'restricted', 'family'], default: 'private', 'x-reason': 'paperless_folder_invalid' },
      allowed_member_ids: { type: 'array', maxItems: 1000, items: PAPERLESS_ID, description: 'Required for restricted visibility; selected household member IDs.' },
      confirm_share: { type: 'boolean', description: 'Must be true when widening the audience, including adding selected members.' },
      ...(create ? { account_id: PAPERLESS_ID, view_id: PAPERLESS_ID,
        tag_filter: { type: 'object', required: ['match', 'tag_ids'], properties: {
          match: { type: 'string', enum: ['all', 'any'] },
          tag_ids: { type: 'array', minItems: 1, maxItems: 1000, items: PAPERLESS_ID },
        }, description: 'Local Live-folder filter. All IDs must be readable with the creator Live-folder token. Source and filters are immutable after creation.' },
      } : { account_id: false, view_id: false, tag_filter: false }),
    },
  } } } });
  return {
    [`${root}/filter-tags`]: { get: operation('List tags for a local Live-folder filter', {
      admin: true, params: [page, { name: 'account_id', in: 'query', required: true, schema: PAPERLESS_ID }],
      description: `${note} Uses the configured Live-folder credentials, including personal mode. Tag-edit allowlists do not restrict filtering. Returns only tag IDs and names.`,
    }) },
    [`${root}/saved-views`]: { get: operation('List available saved Paperless views', {
      admin: true, params: [page, { name: 'account_id', in: 'query', required: true, schema: PAPERLESS_ID }],
      description: `${note} Admin-only picker; data items contain only {id, name}.`,
    }) },
    [`${root}/folders`]: {
      get: operation('List visible Paperless view folders', { description: `${note} Returns {data: [{id, name, account_id, view_id, tag_filter, visibility, allowed_member_ids, created_by, created_at, updated_at, can_manage}]}.` }),
      post: operation('Create a Live folder from a saved Paperless view or a tag filter', { admin: true, stateChanging: true, requestBody: body(true),
        responses: { ...Object.fromEntries(Object.entries(responses).filter(([code]) => code !== '200')), 201: { description: 'The new folder in data. Filters are validated before creation.' } } }),
    },
    [`${root}/folders/{id}`]: {
      put: operation('Rename a Paperless folder or change its sharing', { admin: true, stateChanging: true, params: [id], requestBody: body(false) }),
      delete: operation('Disconnect a Paperless folder without deleting documents', { admin: true, stateChanging: true, params: [id], responses: {
        204: { description: 'Binding removed; Paperless documents and local Yuvomi links are untouched.' },
        400: responses[400], 401: responses[401], 403: responses[403], 404: responses[404],
      } }),
    },
    [`${root}/folders/{id}/documents`]: { get: operation('List a page of the current Paperless view', { params: [id, page],
      description: `${note} Reads live document membership with validated view definitions cached for at most five seconds per source/token/view. data contains {id, title, created, filename, url}. Yuvomi category/archive/search filters do not apply.` }) },
    [`${root}/folders/{id}/documents/{documentId}/{action}`]: { get: operation('Preview, download or thumbnail a current view member', {
      params: [id, idParam('documentId'),
        { name: 'action', in: 'path', required: true, schema: { type: 'string', enum: ['preview', 'download', 'thumbnail'] } }],
      description: `${note} Intersects current view filters with documentId before fetching bytes and rechecks folder sharing after fetching. No arbitrary DMS document lookup.`,
      responses: { ...responses, 200: { description: 'File bytes; preview/thumbnail inline only for allowlisted MIME types, download as attachment.' },
        415: { ...error, description: 'paperless_preview_unsupported; use download instead' } },
    }) },
  };
}

function paperlessLiveSettingsPaths() {
  const root = '/api/v1/documents/dms/paperless/live-settings';
  const id = idParam();
  const allowedTags = { type: ['array', 'null'], maxItems: 1000, items: PAPERLESS_ID,
    description: 'null permits all tags; an empty array permits no tag changes. Other existing assignments must be preserved.' };
  const mode = { type: 'string', enum: ['shared', 'personal'] };
  const error = { content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } };
  const responses = {
    200: { description: 'Successful response; Cache-Control: no-store. Credentials are never returned.' },
    400: { ...error, description: 'paperless_live_settings_invalid or paperless_personal_token_invalid' },
    401: { $ref: '#/components/responses/Unauthorized' },
    403: { $ref: '#/components/responses/Forbidden' },
    404: { ...error, description: 'paperless_account_not_found' },
    409: { ...error, description: 'paperless_folder_changed; reload policy before retrying' },
    500: { $ref: '#/components/responses/InternalServerError' },
  };
  /** @param {string[]} required @param {Record<string, object>} properties */
  const body = (required, properties) => ({ required: true, content: { 'application/json': {
    schema: { type: 'object', required, properties },
  } } });
  const tokenNote = 'Manages only the authenticated caller\'s personal token, never another user\'s. '
    + 'Documents readers using a session may manage their own token without Documents write access. '
    + 'API-token authentication requires documents:write for these mutations. Display accounts are refused. '
    + 'Stored tokens are write-only; missing/rejected personal tokens never retry using the central token. '
    + 'Deleting/deactivating a user clears their personal credentials.';
  return {
    [root]: { get: op({ summary: 'Read Live-folder policies and personal token status', tag: 'Documents',
      description: 'Requires documents:read. Returns data [{id,name,token_mode,display_fields,has_personal_token}] and meta {can_manage}. '
        + 'Administrators with Documents write access also receive allowed_tag_ids and revision. Token values are never returned.', responses }) },
    [`${root}/{id}`]: { put: op({ summary: 'Set Live-folder authentication and allowed tags', tag: 'Documents', admin: true,
      stateChanging: true, params: [id], description: 'Requires documents:write. expected_revision must match the current revision; a successful write increments it. '
        + 'Returns data {token_mode,allowed_tag_ids,display_fields,revision}. Optional display_fields selects overview metadata; omission preserves it and [] clears it. Personal mode requires each reader\'s own Paperless credentials.',
      requestBody: body(['token_mode', 'allowed_tag_ids', 'expected_revision'], {
        token_mode: mode, allowed_tag_ids: allowedTags, expected_revision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        display_fields: { type: 'array', maxItems: 8, items: { type: 'string', enum: ['created', 'added', 'modified', 'correspondent', 'document_type', 'tags', 'archive_serial_number', 'filename'] } },
      }), responses }) },
    [`${root}/{id}/tags`]: { get: op({ summary: 'Browse the central Live-folder tag catalogue', tag: 'Documents', admin: true,
      params: [id, { name: 'page', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100000, default: 1 } }],
      description: 'Requires documents:write. Always uses the central connection token, including in personal mode. '
        + 'Returns data [{id,name}], meta {page,count,has_more}. Requires Paperless tag-read and object permissions.',
      responses: { ...responses, 502: { ...error, description: 'paperless_tag_names_unavailable or paperless_unavailable' },
        503: { ...error, description: 'restore_in_progress' } } }) },
    [`${root}/{id}/token`]: {
      put: op({ summary: 'Save my personal Paperless token', tag: 'Documents', stateChanging: true, params: [id],
        description: `${tokenNote} Returns data {has_personal_token:true}.`,
        requestBody: body(['api_token'], { api_token: { type: 'string', minLength: 1, maxLength: 500, writeOnly: true,
          pattern: '^(?![\\s\\S]*[\\u0000\\r\\n])(?=[\\s\\S]*\\S)', 'x-reason': 'paperless_personal_token_invalid',
          description: 'Non-blank token without line breaks or NUL characters.' } }), responses }),
      delete: op({ summary: 'Remove my personal Paperless token', tag: 'Documents', stateChanging: true, params: [id],
        description: tokenNote, responses: { ...Object.fromEntries(Object.entries(responses).filter(([code]) => code !== '200')),
          204: { description: 'Personal token removed.' } } }),
    },
  };
}
