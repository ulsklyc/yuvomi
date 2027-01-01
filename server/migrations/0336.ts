export default {
  version: 336,
  description: 'birthdays: optional lunar (农历) date, stored as the recurring lunar month/day instead of a frozen Gregorian date (#2759)',
  // `is_lunar` off for every existing row (they are all Gregorian). The three
  // lunar_* columns stay NULL unless is_lunar is on: the recurring pattern is
  // month/day/leap-flag, not a single year's occurrence, so they live beside
  // `birth_date` rather than replacing it - this year's Gregorian occurrence is
  // derived from them at read time (server/services/birthdays.js) the same way
  // `birth_date` already derives `next_birthday` for a Gregorian one.
  up: `
    ALTER TABLE birthdays ADD COLUMN is_lunar INTEGER NOT NULL DEFAULT 0 CHECK (is_lunar IN (0, 1));
    ALTER TABLE birthdays ADD COLUMN lunar_month INTEGER CHECK (lunar_month IS NULL OR (lunar_month BETWEEN 1 AND 12));
    ALTER TABLE birthdays ADD COLUMN lunar_day INTEGER CHECK (lunar_day IS NULL OR (lunar_day BETWEEN 1 AND 30));
    ALTER TABLE birthdays ADD COLUMN lunar_leap INTEGER NOT NULL DEFAULT 0 CHECK (lunar_leap IN (0, 1));
  `,
};
