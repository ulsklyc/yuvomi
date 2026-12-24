export default {
    version: 299,
    description: 'medications: end_date, the last day of intake (#1942)',
    // A calendar day of the household (YYYY-MM-DD), NULL means no end. Nothing
    // flips a flag when it passes: readers compare it with today
    // (public/shared/medication-end.ts), `active` stays what the person set.
    up: 'ALTER TABLE medications ADD COLUMN end_date TEXT',
  };
