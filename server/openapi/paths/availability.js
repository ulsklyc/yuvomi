import { jsonBody, op, withCaseReasons, withValidationRefusal } from '../helpers.js';

// The route checks the expiry itself after the schema passed (server/routes/availability.js).
const CASE_REASONS = {
  '/api/v1/availability': {
    put: '`availability_expiry_invalid` (400, not a real date), `availability_expiry_past` (400, not in the future), `availability_expiry_too_far` (400, more than 30 days out)',
  },
};

export function availabilityPaths() {
  return withCaseReasons('availability', CASE_REASONS, {
    '/api/v1/availability': {
      get: op({
        summary: 'List household availability statuses',
        tag: 'Family',
        description: 'Returns the active (non-expired) availability statuses for all household members. '
          + 'Rows whose `expires_at` is in the past are omitted. Ordered by `updated_at` descending. '
          + 'When the caller can read the Schedule module and it is enabled, household members without an active self-set status who have a full-day absence (vacation or sick) today are included as `away` with `source: "schedule"` and `note: null`.',
        responses: {
          200: {
            description: 'Active availability statuses',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data'],
                  properties: {
                    data: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/AvailabilityStatus' },
                    },
                  },
                },
              },
            },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
      put: withValidationRefusal(op({
        summary: 'Set or update own availability status',
        tag: 'Family',
        stateChanging: true,
        requestBody: jsonBody('#/components/schemas/AvailabilityInput'),
        description: 'Sets or updates the calling user\'s availability status. '
          + 'Only one status row exists per user (UPSERT). '
          + '`state` must be one of `available`, `busy`, `do_not_disturb`, `away`. '
          + '`note` is optional free text up to 200 characters. '
          + '`expires_at` is a required ISO-8601 UTC timestamp (`YYYY-MM-DDTHH:MM:SSZ`); the route itself refuses one not in the future or more than 30 days out.',
        responses: {
          200: {
            description: 'The stored status',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data'],
                  properties: {
                    data: { $ref: '#/components/schemas/AvailabilityStatus' },
                  },
                },
              },
            },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      })),
      delete: op({
        summary: 'Clear own availability status',
        tag: 'Family',
        stateChanging: true,
        description: 'Removes the calling user\'s availability status row. '
          + 'Idempotent - if no row exists the response is still 200.',
        responses: {
          200: {
            description: 'Status cleared',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data'],
                  properties: { data: { type: 'null' } },
                },
              },
            },
          },
          401: { $ref: '#/components/responses/Unauthorized' },
          500: { $ref: '#/components/responses/InternalServerError' },
        },
      }),
    },
  });
}
