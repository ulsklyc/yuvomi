export default {
    version: 307,
    description: 'pantry: an optional purchase date per batch (#2883)',
    // The calendar day a batch was bought, YYYY-MM-DD. NULL (every existing row)
    // means unknown and stays unknown: no backfill from created_at.
    up: 'ALTER TABLE pantry_items ADD COLUMN purchased_on TEXT',
  };
