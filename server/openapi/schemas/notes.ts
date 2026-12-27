/**
 * Module: OpenAPI component schemas - notes (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import { NOTE_CATEGORY_NAME_MAX_LENGTH } from '../../../public/shared/note-category-name.ts';
import { MAX_TEXT, MAX_TITLE } from '../../api/formats.ts';
import { MAX_ORDER_ROWS } from '../array-limits.js';
import { optionalHexColor } from './helpers.ts';

const noteFlag = {
  oneOf: [
    { type: 'integer', enum: [0, 1] },
    { type: 'boolean' },
  ],
};

const noteInputProperties = {
  title: { type: ['string', 'null'], maxLength: MAX_TITLE, description: 'null or "" for no title.' },
  content: { type: 'string', maxLength: MAX_TEXT },
  color: { ...optionalHexColor, description: 'A hex colour `#RRGGBB`; null or "" means the default `#FFEB3B` on create and "unchanged" on update.' },
  pinned: noteFlag,
  // No uniqueItems: the route drops repeated ids.
  category_ids: { type: 'array', maxItems: 50, items: { type: 'integer', minimum: 1 } },
  visibility: {
    type: 'string',
    enum: ['all', 'private', 'family', 'shared'],
    description: '`private`: only the creator sees the note, administrators included. Only the creator can change it. `family` and `shared` are the open level of other modules and are stored as `all` (DECISIONS 5).',
  },
  locked: {
    ...noteFlag,
    description: 'Locked notes can only be changed by their creator and administrators - ticking checklist items included. Only they can set or lift the lock.',
  },
};

const noteCreateProperties = {
  ...noteInputProperties,
  // A missing or null `pinned` is not pinned.
  pinned: { oneOf: [...noteFlag.oneOf, { type: 'null' }] },
};

const noteUpdateProperties = {
  ...noteInputProperties,
  // null leaves the stored text as it is.
  content: { type: ['string', 'null'], maxLength: MAX_TEXT },
};

export const notesSchemas = {
  NoteCreateInput: {
    type: 'object',
    required: ['content'],
    properties: noteCreateProperties,
  },
  NoteUpdateInput: {
    type: 'object',
    properties: noteUpdateProperties,
  },
  NoteCategoryInput: {
    type: 'object',
    required: ['name'],
    properties: {
      name: { type: 'string', minLength: 1, maxLength: NOTE_CATEGORY_NAME_MAX_LENGTH },
      scope: { type: 'string', enum: ['personal', 'household'], default: 'personal' },
    },
  },
  NoteCategoryRenameInput: {
    type: 'object',
    required: ['name'],
    properties: {
      name: { type: 'string', minLength: 1, maxLength: NOTE_CATEGORY_NAME_MAX_LENGTH },
    },
  },
  NoteCategoryReorderInput: {
    type: 'object',
    required: ['order'],
    properties: {
      // Ziffern-Text auch: die geteilte Kategorie-Verwaltung
      // (public/components/category-manager/index.ts) schickt ihre Schluessel als Text.
      order: {
        type: 'array',
        maxItems: MAX_ORDER_ROWS,
        uniqueItems: true,
        items: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'string', pattern: '^[1-9][0-9]*$' }] },
        description: 'Category ids as numbers or digit strings.',
      },
    },
  },
  NoteResponse: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/Note' } },
  },
  NoteListResponse: {
    type: 'object',
    required: ['data'],
    properties: { data: { type: 'array', items: { $ref: '#/components/schemas/Note' } } },
  },
  NoteCategoryResponse: {
    type: 'object',
    required: ['data'],
    properties: { data: { $ref: '#/components/schemas/NoteCategory' } },
  },
  NoteCategoryListResponse: {
    type: 'object',
    required: ['data', 'meta'],
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/NoteCategory' } },
      meta: {
        type: 'object',
        required: ['can_manage_household'],
        properties: { can_manage_household: { type: 'boolean' } },
      },
    },
  },
};
