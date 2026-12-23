export default {
  version: 301,
  description: 'birthdays: name the people a birthday matters to (#2233)',
  // Filter, NOT visibility: every birthday stays visible to the whole household.
  // A birthday with no rows here belongs to everyone, so existing entries do not change.
  up: `
    CREATE TABLE birthday_people (
      birthday_id INTEGER NOT NULL REFERENCES birthdays(id) ON DELETE CASCADE,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (birthday_id, user_id)
    );
    CREATE INDEX idx_birthday_people_user ON birthday_people(user_id);
  `,
};
