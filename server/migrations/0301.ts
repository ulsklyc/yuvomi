export default {
    version: 301,
    description: 'tasks: templates with their sub-steps (#1278)',
    // A copy, not a link: no reference to the task it was saved from, and tasks made
    // from it keep none back, so deleting either side leaves the other alone.
    // `steps` is a JSON array of sub-step titles in order, read and written whole.
    // `visibility` is the task vocabulary without 'assignees': a template has none.
    up: `
      CREATE TABLE task_templates (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT    NOT NULL,
        title      TEXT    NOT NULL,
        steps      TEXT    NOT NULL DEFAULT '[]',
        visibility TEXT    NOT NULL DEFAULT 'all' CHECK (visibility IN ('all', 'private')),
        created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
      );
    `,
  };
