/**
 * Module: OpenAPI component schemas - quicklinks (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import { MAX_QUICK_LINK_URL_LENGTH } from '../../../public/shared/quick-link-url.js';
import { MAX_SHORT } from '../../api/formats.ts';
import { MAX_QUICK_LINK_ORDER } from '../array-limits.js';
import { optionalHexColor } from './helpers.ts';

const quickLinkInputProperties = {
  name: { type: 'string', minLength: 1, maxLength: MAX_SHORT },
  // Kein `format: uri`: der Handler ergaenzt `https://` (`192.168.1.5:8096`).
  url: { type: 'string', minLength: 1, maxLength: MAX_QUICK_LINK_URL_LENGTH, description: 'An http(s) address; without a scheme `https://` is added. Stored normalized.' },
  icon_data: { type: ['string', 'null'], description: 'An uploaded image as a base64 data URL (png, jpeg, webp), or null / "" for none.' },
  icon_name: { type: ['string', 'null'], description: 'A built-in Lucide symbol (lowercase letters, digits and hyphens), or null / "" for none.' },
  color: { ...optionalHexColor, description: 'A hex colour `#RRGGBB` for the letter face, or null / "" for none.' },
  visibility: {
    type: ['string', 'null'],
    enum: ['all', 'private', null],
    description: '`private`: only the creator sees the tile. null or omitted: `all` on create, unchanged on update.',
  },
};

export const quicklinksSchemas = {
  QuickLinkCreateInput: {
    type: 'object',
    required: ['name', 'url'],
    properties: quickLinkInputProperties,
  },
  QuickLinkUpdateInput: {
    type: 'object',
    properties: quickLinkInputProperties,
  },
  QuickLinkOrderInput: {
    type: 'object',
    required: ['ids'],
    properties: {
      ids: { type: 'array', maxItems: MAX_QUICK_LINK_ORDER, items: { type: 'integer' }, description: 'The complete new order. Ids the caller cannot see are ignored.' },
    },
  },
};
