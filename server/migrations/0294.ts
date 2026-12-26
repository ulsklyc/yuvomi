export default {
    version: 294,
    description: 'recipes: a plain text column for the preparation (#1751)',
    // One step per line, no Markdown. Existing rows start empty: steps that
    // households keep in `notes` are not moved. Mirrored recipes fill it on
    // their next sync (the adapters raise `mirrorFormat`).
    up: `
      ALTER TABLE recipes ADD COLUMN preparation TEXT;
    `,
  };
