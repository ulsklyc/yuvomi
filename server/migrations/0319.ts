export default {
    version: 319,
    description: 'meals: own start time and duration of a planned meal (#2676)',
    // NULL (every existing row) means the default of the meal type
    // (public/shared/meal-time.ts). The series template carries both as well.
    // Guarded like 308: a second run on a drifted database must not fail.
    up(database: import('../authorize/index.ts').Database) {
      const COLUMNS = {
        start_time: "TEXT CHECK (start_time IS NULL OR (start_time GLOB '[0-2][0-9]:[0-5][0-9]' AND start_time < '24:00'))",
        duration_minutes: 'INTEGER CHECK (duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 1440)',
      };
      for (const table of ['meals', 'meal_recurrence_templates']) {
        const have = (database.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
        for (const [name, type] of Object.entries(COLUMNS)) {
          if (!have.includes(name)) database.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
        }
      }
    },
  };
