// Health: attach uploaded documents (lab reports, discharge summaries, imaging
// reports, prescriptions) to a specific lab entry (#2885). This is a join table
// only, mirroring `inventory_item_documents` exactly: the document itself keeps
// its own visibility and category (`family_documents`), and a lab report keeps
// its own `lab_name`/`report_date` fields, already covering "hospital" and
// "date" for categorization - no new columns needed on either table.
export default {
  version: 336,
  description: 'Health: health_lab_report_documents join table for attaching documents to lab entries (#2885)',
  // IF NOT EXISTS (table and both indexes): test-oauth-lifecycle.js's "backup
  // from before migration 335" test deletes `schema_migrations WHERE version
  // >= 335` to simulate an old backup, which sweeps up every later migration,
  // not just the oauth ones it actually dropped - so a restore replays this
  // migration against a database that already carries the table.
  up: `
    CREATE TABLE IF NOT EXISTS health_lab_report_documents (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      report_id   INTEGER NOT NULL REFERENCES health_lab_reports(id) ON DELETE CASCADE,
      document_id INTEGER NOT NULL REFERENCES family_documents(id) ON DELETE CASCADE,
      created_by  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
      UNIQUE(report_id, document_id)
    );
    CREATE INDEX IF NOT EXISTS idx_health_lab_report_documents_report ON health_lab_report_documents(report_id);
    CREATE INDEX IF NOT EXISTS idx_health_lab_report_documents_document ON health_lab_report_documents(document_id);
  `,
};
