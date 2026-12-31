/**
 * Module: OpenAPI component schemas - contacts (#3283)
 * Purpose: the response schemas of this module (the request schemas live in
 *          server/openapi/paths/contacts.js, inline with the operations that
 *          use them - this file only adds what GET /contacts and
 *          GET /contacts/{id} answer, which until now had no 200 schema).
 */
import { flag } from './helpers.ts';

/** One entry of `phones` or `emails`: stored as-is, `value` never empty. */
const CONTACT_VALUE_ENTRY = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    label: { type: ['string', 'null'] },
    value: { type: 'string' },
    isPrimary: { type: 'boolean' },
  },
  required: ['id', 'value', 'isPrimary'],
};

const CONTACT_ADDRESS_ENTRY = {
  type: 'object',
  properties: {
    id: { type: 'integer' },
    label: { type: ['string', 'null'] },
    street: { type: ['string', 'null'] },
    city: { type: ['string', 'null'] },
    state: { type: ['string', 'null'] },
    postalCode: { type: ['string', 'null'] },
    country: { type: ['string', 'null'] },
    isPrimary: { type: 'boolean' },
  },
  required: ['id', 'isPrimary'],
};

/**
 * A contact as list and detail both read it (`CONTACT_SELECT` in
 * server/routes/contacts.js): the stored row, the linked household member's
 * identity (null without one) and the link to the birthdays module (null
 * without read access to it, or without a link). Never carries the photo
 * bytes themselves (#2128) - `has_photo` says whether one exists, and
 * GET /contacts/{id}/photo reads it.
 */
const CONTACT_PROPERTIES = {
  id: { type: 'integer' },
  name: { type: 'string', description: 'The stored name; an export and a CardDAV sync carry this one.' },
  display_name: { type: 'string', description: 'The name as the household wants contacts shown (`contact_name_order` in the preferences, #3791): `name`, or the family name first when it was built from its parts; `name_order` of the contact comes before the preference. Read-only.' },
  name_order: { type: ['string', 'null'], enum: ['given_first', 'family_first', null], description: 'The order for this contact alone, null while `contact_name_order` in the preferences decides.' },
  first_name: { type: ['string', 'null'] },
  last_name: { type: ['string', 'null'] },
  middle_name: { type: ['string', 'null'] },
  name_prefix: { type: ['string', 'null'] },
  name_suffix: { type: ['string', 'null'] },
  category: { type: 'string', description: 'A key of GET /api/v1/contacts/categories.' },
  phone: { type: ['string', 'null'] },
  email: { type: ['string', 'null'] },
  address: { type: ['string', 'null'] },
  notes: { type: ['string', 'null'] },
  organization: { type: ['string', 'null'] },
  job_title: { type: ['string', 'null'] },
  website: { type: ['string', 'null'] },
  nickname: { type: ['string', 'null'] },
  birthday: { type: ['string', 'null'], description: '`YYYY-MM-DD`; the year is the placeholder 2000 when `birthday_year_unknown` is 1.' },
  birthday_year_unknown: flag('The year of `birthday` is a placeholder (#2095).'),
  has_photo: flag('A photo is stored; read it through GET /api/v1/contacts/{id}/photo.'),
  created_at: { type: 'string' },
  updated_at: { type: 'string' },
  family_user_id: { type: ['integer', 'null'], description: 'The household member this contact belongs to, null for a contact that is not one.' },
  family_display_name: { type: ['string', 'null'], description: 'Name of `family_user_id`, null without one.' },
  family_avatar_color: { type: ['string', 'null'], description: 'Identity colour of `family_user_id`, null without one.' },
  family_avatar_data: { type: ['string', 'null'], description: 'Picture of `family_user_id` as stored (a data URL, or null without one or without a picture).' },
  family_active: flag('The account behind `family_user_id` is active. Such a contact cannot be deleted here (403 `family_member_contact`); 0 for a deactivated account and for a contact without one.'),
  carddav_account_id: { type: ['integer', 'null'], description: 'The CardDAV account this contact syncs with, null for one that does not (including a contact whose account was later removed).' },
  carddav_uid: { type: ['string', 'null'], description: 'Set by the sync, and kept as-is if the account is later removed. Cleared when the contact disappears from the server and the sync keeps it as a local contact.' },
  carddav_addressbook_url: { type: ['string', 'null'], description: 'Set by the sync, and kept as-is if the account is later removed. Cleared when the contact disappears from the server and the sync keeps it as a local contact.' },
  carddav_origin: {
    type: ['string', 'null'],
    enum: ['remote', 'merged', null],
    description: '`remote`/`merged` as written by the sync; stays set when the account is later removed. Null for a contact that never synced, and cleared when the contact disappears from the server and the sync keeps it as a local contact (a `remote` one without `family_user_id` is deleted instead).',
  },
  birthday_id: {
    type: ['integer', 'null'],
    description: 'The entry in the birthdays module this contact is linked to (import or a household member\'s profile birthday, #2214). Null without a link, and always null without read access to the calendar module (it would reveal who is in the birthdays module).',
  },
  birthday_link_date: {
    type: ['string', 'null'],
    description: '`YYYY-MM-DD` of the linked birthday entry, for display where the contact itself carries no date (#2810, R22). Null under the same conditions as `birthday_id`.',
  },
  birthday_link_year_unknown: {
    type: ['integer', 'null'],
    enum: [0, 1, null],
    description: 'The year of `birthday_link_date` is a placeholder (#2095). Null under the same conditions as `birthday_id`.',
  },
};

export const contactsSchemas = {
  ContactListEntry: {
    type: 'object',
    description: 'A contact as the list answers it (no `phones`, `emails` or `addresses` - GET /contacts/{id} loads those).',
    properties: CONTACT_PROPERTIES,
    required: ['id', 'name', 'display_name', 'category', 'birthday_year_unknown', 'has_photo', 'family_active', 'created_at', 'updated_at'],
  },
  Contact: {
    type: 'object',
    description: 'A contact with its multi-value fields (GET, PUT, POST and POST /import all answer this shape, #3329), and a suggested birthday link (R22-R23) when the contact has no birthday link yet and the caller may read the calendar module.',
    allOf: [
      { $ref: '#/components/schemas/ContactListEntry' },
      {
        type: 'object',
        properties: {
          phones: { type: 'array', items: CONTACT_VALUE_ENTRY },
          emails: { type: 'array', items: CONTACT_VALUE_ENTRY },
          addresses: { type: 'array', items: CONTACT_ADDRESS_ENTRY },
          suggested_birthday_id: { type: 'integer', description: 'An unlinked birthday entry sharing this contact\'s name or date. Left out without a suggestion, without a link already, or without read access to the calendar module.' },
          suggested_birthday_name: { type: 'string', description: 'Name of `suggested_birthday_id`, only when the suggestion is by date (the names differ - by name, the view already shows this contact\'s own).' },
        },
        required: ['phones', 'emails', 'addresses'],
      },
    ],
  },
  ContactsResponse: {
    type: 'object',
    properties: {
      data: { type: 'array', items: { $ref: '#/components/schemas/ContactListEntry' } },
    },
    required: ['data'],
  },
  ContactResponse: {
    type: 'object',
    properties: {
      data: { $ref: '#/components/schemas/Contact' },
    },
    required: ['data'],
  },
};
