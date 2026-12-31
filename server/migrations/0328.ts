export default {
    version: 328,
    description: 'meals: a meal of a weekly series keeps the day the series planned it for (#4101)',
    // `date` is the day the meal is on now, `recurrence_date` the day of the
    // series it stands for; a move changes only `date`. For the rows already
    // there the original day is not known any more, so they start with the day
    // they are on. Unique already: one meal per series and day (migration 64).
    up: `
      ALTER TABLE meals ADD COLUMN recurrence_date TEXT;
      UPDATE meals SET recurrence_date = date WHERE recurrence_template_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_meals_recurrence_date
        ON meals(recurrence_template_id, recurrence_date)
        WHERE recurrence_template_id IS NOT NULL AND recurrence_date IS NOT NULL;
    `,
  };
