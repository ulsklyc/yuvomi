/**
 * Module: OpenAPI component schemas - push (strand 4S, S2)
 * Purpose: the request and response schemas of this module, composed into
 *          the document by server/openapi/schemas.js. Moved unchanged from
 *          there; the document order is the order of this object.
 */

export const pushSchemas = {
  PushSubscribeInput: {
    type: 'object',
    required: ['endpoint', 'keys'],
    // The browser's PushSubscription.toJSON() also carries
    // `expirationTime`: further fields stay allowed and are ignored.
    additionalProperties: true,
    properties: {
      endpoint: { type: 'string', minLength: 1, maxLength: 2048, description: 'The push service URL of the subscription, not empty. Must be a public https address (checked by the route, 400 otherwise).' },
      keys: {
        type: 'object',
        required: ['p256dh', 'auth'],
        additionalProperties: true,
        properties: {
          p256dh: { type: 'string', minLength: 1, description: 'The client public key of the subscription.' },
          auth: { type: 'string', minLength: 1, description: 'The authentication secret of the subscription.' },
        },
      },
    },
  },
  PushUnsubscribeInput: {
    type: 'object',
    required: ['endpoint'],
    properties: {
      endpoint: { type: 'string', minLength: 1, description: 'The push service URL of the subscription to remove, not empty. An unknown or foreign one changes nothing.' },
    },
  },
  PushWallModeInput: {
    type: 'object',
    required: ['endpoint', 'active'],
    properties: {
      endpoint: { type: 'string', minLength: 1, description: 'The push service URL of this device\'s subscription, not empty. An unknown or foreign one changes nothing.' },
      active: { type: 'boolean', description: '`true` pauses delivery to this device while it shows the wall, `false` resumes it.' },
    },
  },
  DailySummaryInput: {
    type: 'object',
    description: 'Only the fields sent change. The text of the summary cannot be set.',
    properties: {
      enabled: { type: 'boolean' },
      time: { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$', description: 'Time of day in the household time zone, `HH:MM`.' },
      includeOverdue: { type: 'boolean', description: 'Also list overdue tasks.' },
      includeMeals: { type: 'boolean', description: 'Also list the day\'s meals.' },
      locale: { type: 'string', maxLength: 35, description: 'Language of the message, a locale code of the app. An unknown one is ignored.' },
    },
  },
  PushTestInput: {
    type: 'object',
    description: 'Every field is optional; without a body the push carries the default title and an empty text.',
    properties: {
      title: { type: 'string', description: 'Title of the test push, `Yuvomi` by default.' },
      body: { type: 'string', description: 'Text of the test push, empty by default.' },
      endpoint: { type: 'string', description: 'The subscription of the calling device: its wall pause is lifted before sending. Without it every pause stays.' },
    },
  },
};
