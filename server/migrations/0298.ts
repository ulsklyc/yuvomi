export default {
  version: 298,
  description: 'birthdays: an imported birthday follows the date of its contact (#2124)',
  // NOTHING RECORDED WHO SET A STORED DATE, so an existing row follows only when
  // it still looks exactly like the import left it: never written since the
  // second it was created, nothing added, and name, date and "year unknown"
  // equal to the contact's. Everything else stays 0 and keeps its date - an
  // edited row, a date that already differs, and a row linked by hand later.
  up(db: import('../authorize/index.ts').Database) {
    db.exec(`
      ALTER TABLE birthdays ADD COLUMN date_follows_contact INTEGER NOT NULL DEFAULT 0
        CHECK (date_follows_contact IN (0, 1));
      UPDATE birthdays SET date_follows_contact = 1
       WHERE family_user_id IS NULL
         AND updated_at = created_at
         AND notes IS NULL AND photo_data IS NULL AND name_day IS NULL AND reminder_offset IS NULL
         AND EXISTS (
           SELECT 1 FROM contacts c
            WHERE c.id = birthdays.contact_id
              AND c.name = birthdays.name
              AND c.birthday = birthdays.birth_date
              AND c.birthday_year_unknown = birthdays.year_unknown
         );
    `);
  },
};
