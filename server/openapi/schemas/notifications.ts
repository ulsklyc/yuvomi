/**
 * Module: OpenAPI component schemas - notifications (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */
import { MAX_KEYS } from '../array-limits.js';

/**
 * A reminder time as the handlers accept it (`datetime()` in
 * server/api/formats.ts reads the same pattern): no `format:
 * date-time`, which needs seconds and a zone the app does not send.
 */
// Create and update of a notification channel share their fields (#2810); the
// update requires none of them. No e-mail `pattern` here: the address check
// stays in server/services/notification-channels.js (CodeQL ReDoS history).
const notificationChannelInputProperties = {
  provider: { type: 'string', enum: ['gotify', 'ntfy', 'webhook', 'email'] },
  name: { type: 'string' },
  enabled: { type: 'boolean' },
  config: {
    type: 'object',
    description: 'Provider config. Gotify uses baseUrl and priority. ntfy uses baseUrl, topic, priority, and authType. A webhook uses baseUrl and payloadTemplate, e-mail toAddress. On update it is merged over the stored config.',
    additionalProperties: true,
  },
  secrets: {
    type: 'object',
    description: 'Write-only provider credentials. Omit fields to keep stored secrets on update.',
    additionalProperties: true,
  },
  clearSecrets: {
    type: 'array',
    maxItems: MAX_KEYS,
    items: { type: 'string' },
    description: 'Explicit secret field names to clear.',
  },
};

export const notificationsSchemas = {
  NotificationChannel: {
    type: 'object',
    description: 'A Gotify or ntfy notification channel. Secrets are write-only and never returned.',
    properties: {
      id: { type: 'integer' },
      provider: { type: 'string', enum: ['gotify', 'ntfy', 'webhook', 'email'] },
      name: { type: 'string' },
      enabled: { type: 'boolean' },
      scope: { type: 'string', enum: ['household', 'user'], description: 'Read-only. The channel routes create and update household channels only.' },
      userId: { type: ['integer', 'null'], description: 'Read-only.' },
      config: { type: 'object', additionalProperties: true },
      secretSet: { type: 'boolean' },
      lastTestAt: { type: ['string', 'null'], format: 'date-time' },
      lastSuccessAt: { type: ['string', 'null'], format: 'date-time' },
      lastError: { type: ['string', 'null'] },
      createdAt: { type: 'string', format: 'date-time' },
      updatedAt: { type: 'string', format: 'date-time' },
    },
  },
  NotificationChannelInput: {
    type: 'object',
    description: 'A new household channel. `name` must not be empty after trimming; the checks of `config` depend on the provider.',
    required: ['provider', 'name', 'config'],
    properties: notificationChannelInputProperties,
  },
  NotificationChannelUpdateInput: {
    type: 'object',
    description: 'A partial update: what is left out keeps its stored value. The provider of a channel never changes: a `provider` sent here must be a known one, and it is not read.',
    properties: notificationChannelInputProperties,
  },
  NotificationChannelResponse: {
    type: 'object',
    properties: { data: { $ref: '#/components/schemas/NotificationChannel' } },
  },
  NotificationChannelListResponse: {
    type: 'object',
    properties: {
      data: {
        type: 'array',
        items: { $ref: '#/components/schemas/NotificationChannel' },
      },
    },
  },
};
