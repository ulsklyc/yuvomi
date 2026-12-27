// Rights fixture (#2988): migrations freeze schema and indexes that spell scope and
// visibility literals; SCHEMA_HOME keeps them out of RIGHTS-SQL's reach.
export default {
  version: 1,
  up: `
    CREATE TABLE note_categories (
      id INTEGER PRIMARY KEY,
      scope TEXT NOT NULL CHECK(scope IN ('personal', 'household'))
    );
    CREATE INDEX idx_nc_household ON note_categories(id) WHERE scope = 'household';
  `,
};
