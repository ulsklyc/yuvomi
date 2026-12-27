export default {
    version: 304,
    description: 'calendar: people and a visibility for new events per own calendar (#3793)',
    up: `
      -- VORGABEN JE EIGENEM KALENDER (#3793): "Eltern" bringt seine Personen und
      -- "Nur Zugewiesene" mit, sobald jemand dort einen Termin anlegt. Sie fuellen
      -- das Formular vor; an einem bestehenden Termin aendern sie nichts.
      --
      -- 'all' ist zugleich "keine Vorgabe": so startet ein neuer Termin ohnehin.
      ALTER TABLE local_calendars ADD COLUMN default_visibility TEXT NOT NULL DEFAULT 'all'
        CHECK (default_visibility IN ('all', 'assignees', 'private'));

      -- Dieselbe Form wie die drei Tabellen aus Migration 265.
      CREATE TABLE local_calendar_assignees (
        calendar_id INTEGER NOT NULL REFERENCES local_calendars(id) ON DELETE CASCADE,
        user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        position    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (calendar_id, user_id)
      );
      CREATE INDEX idx_local_calendar_assignees_user ON local_calendar_assignees(user_id);
    `,
  };
