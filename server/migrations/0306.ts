export default {
    version: 306,
    description: 'meals: own start time and duration of a planned meal (#2676)',
    // NULL (every existing row) means the default of the meal type
    // (public/shared/meal-time.ts). The series template carries both as well.
    up: `
      ALTER TABLE meals ADD COLUMN start_time TEXT
        CHECK (start_time IS NULL OR start_time GLOB '[0-2][0-9]:[0-5][0-9]');
      ALTER TABLE meals ADD COLUMN duration_minutes INTEGER
        CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 1440);
      ALTER TABLE meal_recurrence_templates ADD COLUMN start_time TEXT
        CHECK (start_time IS NULL OR start_time GLOB '[0-2][0-9]:[0-5][0-9]');
      ALTER TABLE meal_recurrence_templates ADD COLUMN duration_minutes INTEGER
        CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 1440);
    `,
  };
