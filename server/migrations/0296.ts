export default {
  version: 296,
  description: 'Budget entries: remember that somebody confirmed an occurrence (#3489)',
  // Existing rows stay 0: a booked row of a series that waits for confirmation
  // may as well have been booked before the switch was turned on, so nothing
  // stored proves a confirmation. The rules that keep such a row while the
  // series waits still read it that way.
  up: `
    ALTER TABLE budget_entries ADD COLUMN is_confirmed INTEGER NOT NULL DEFAULT 0;
  `,
};
