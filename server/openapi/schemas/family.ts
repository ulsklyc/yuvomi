/**
 * Module: OpenAPI component schemas - family (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import { MAX_MEMBER_IDS } from '../array-limits.js';
import { FAMILY_ROLES } from '../../services/auth-fields.js';

export const familySchemas = {
  FamilyMember: {
    type: 'object',
    properties: {
      id: { type: 'integer' },
      display_name: { type: 'string' },
      avatar_color: { type: 'string' },
      avatar_data: { type: ['string', 'null'], description: 'PNG, JPEG, or WebP data URL.' },
      family_role: { type: 'string', enum: [...FAMILY_ROLES] },
      phone: { type: ['string', 'null'] },
      email: { type: ['string', 'null'] },
      birth_date: { type: ['string', 'null'], format: 'date' },
      birth_year_unknown: { type: 'boolean', description: 'Only day and month of `birth_date` are known (#2095); the server then stores the placeholder year 2000 whatever year is sent. Without it, the stored flag only goes when a different date arrives.' },
      created_at: { type: 'string', format: 'date-time' },
      sort_order: {
        type: ['integer', 'null'],
        description: 'Position in the household member order (set with PATCH /family/members/reorder), '
          + 'or null for a member that has not been placed. Placed members come first, by position; '
          + 'unplaced ones after them, by display name.',
      },
    },
    required: ['id', 'display_name', 'avatar_color', 'family_role'],
  },
  // Checked by validateRequest() (#2810) with the route's own reasons:
  // the shape is `invalid_order`, a repeated id `duplicate_member`. Ajv
  // checks `items` before `uniqueItems`, as memberOrderProblem() checks
  // the shape before the repeats, so `[1, 1, "x"]` is `invalid_order` on
  // both sides. Who the ids are (not_a_household_member,
  // incomplete_order) stays the handler's: it reads the database.
  FamilyMemberReorderInput: {
    type: 'object',
    'x-reason': 'invalid_order',
    required: ['order'],
    properties: {
      order: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_MEMBER_IDS,
        uniqueItems: true,
        'x-reason': { uniqueItems: 'duplicate_member', default: 'invalid_order' },
        items: { type: 'integer', minimum: 1, 'x-reason': 'invalid_order' },
        description: 'The ids of all household members, in the wanted order.',
      },
    },
  },
  FamilyMembersResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'array',
        items: { $ref: '#/components/schemas/FamilyMember' },
      },
    },
    required: ['data'],
  },
};
