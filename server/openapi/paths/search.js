import { op, withValidationRefusal } from '../helpers.js';

export function searchPaths() {
  return {
    '/api/v1/search': {
      get: withValidationRefusal(op({
        summary: 'Search across modules',
        params: [{
          name: 'q',
          in: 'query',
          required: false,
          // No maxLength (#2810): the route reads any length; below 2 characters
          // after trimming it answers the empty lists.
          description: 'The search text, given once. Below 2 characters after trimming surrounding spaces, or left out, every list is empty.',
          schema: { type: 'string' },
        }],
        description: 'Query `q` (at least 2 characters). Every word must match (AND); a repeated word counts once, and of a longer query the first 32 different words are searched; from 3 characters a word also matches inside longer words ("milk" finds "oatmilk"), accents and ß/ss are folded. Returns one list per result type, at most 5 hits each: `tasks`, `events`, `notes`, `contacts`, `items`, `meds`, `activities`, `waste`, `recipes`, `pantry`, `inventory`, `documents`, `birthdays`, `budget`. A type stays an empty list when its module is denied to the caller (role or token scope) or switched off for the household; rows follow the visibility rules of the module list they come from. A hit whose words are not all in its `title` carries `excerpt`: a short piece of the first visible field that holds a missing word (description, note text, notes), cut at word boundaries with `…` where it was shortened. A hit in `tasks` carries `archived_at` like the task list does (a timestamp, or `null`): archived tasks are found and stand last, so with five or more other hits an archived one is not among them. A recurring event in `events` carries the `start_datetime` of its next occurrence from today (household time zone, looking two years ahead), as `GET /api/v1/calendar/search` does; `id` stays the id of the series. A series without an upcoming occurrence keeps the start of its first one. Up to v2.71.0 the series start was returned. A hit in `birthdays` carries `year_unknown` (boolean): only day and month of its `birth_date` are known (#2095).',
        tag: 'Search',
      })),
    },
  };
}
