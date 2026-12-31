// A care grant can end on its own (#1762). `ends_at` is a UTC instant in the
// form `YYYY-MM-DDTHH:MM:SSZ`, compared as text; NULL is a grant without an end,
// which is what every existing row stays.
export default {
    version: 336,
    description: 'health: a care grant can carry an end (#1762)',
    up: `
      ALTER TABLE health_care_grants ADD COLUMN ends_at TEXT;
    `,
  };
