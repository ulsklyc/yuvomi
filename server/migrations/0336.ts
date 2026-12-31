// External identity for idempotent batch imports of health vitals and
// activities (#4155). Both columns stay nullable so existing rows and manual
// entries remain unchanged. The partial unique indexes enforce uniqueness per
// person only when both external_source and external_id are set.
export default {
  version: 336,
  description: 'Health: external_source and external_id for idempotent imports (#4155)',
  up: `
    ALTER TABLE health_vitals ADD COLUMN external_source TEXT;
    ALTER TABLE health_vitals ADD COLUMN external_id TEXT;
    CREATE UNIQUE INDEX idx_health_vitals_external
      ON health_vitals(user_id, external_source, external_id)
      WHERE external_source IS NOT NULL AND external_id IS NOT NULL;

    ALTER TABLE health_activities ADD COLUMN external_source TEXT;
    ALTER TABLE health_activities ADD COLUMN external_id TEXT;
    CREATE UNIQUE INDEX idx_health_activities_external
      ON health_activities(user_id, external_source, external_id)
      WHERE external_source IS NOT NULL AND external_id IS NOT NULL;
  `,
};
