export default {
  version: 326,
  description: 'birthdays: add kind column for anniversaries, memorial days and other yearly days (#3789)',
  // Every existing row becomes 'birthday' unchanged. Contact uniqueness is
  // narrowed to kind = 'birthday' so a contact can keep one birthday and also
  // link anniversaries, memorial days, or other yearly days.
  up: `
    ALTER TABLE birthdays ADD COLUMN kind TEXT NOT NULL DEFAULT 'birthday'
      CHECK (kind IN ('birthday', 'anniversary', 'memorial', 'other'));

    DROP INDEX IF EXISTS idx_birthdays_contact_id;
    CREATE UNIQUE INDEX idx_birthdays_contact_id
      ON birthdays(contact_id) WHERE contact_id IS NOT NULL AND kind = 'birthday';
  `,
};
