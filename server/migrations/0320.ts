// GET /health/vitals?latest= and GET /health/summary count a person's readings per type and
// unit. The counts have to see every reading; with the visibility in the index they are
// answered from the index alone, without reading the rows. The reads of the rows themselves
// keep idx_health_vitals_user_measured.

export default {
  version: 320,
  description: 'health readings: an index that answers the unit counts',
  up: 'CREATE INDEX IF NOT EXISTS idx_health_vitals_user_type ON health_vitals(user_id, type, unit, visibility)',
};
