export default {
    version: 313,
    description: 'subscriptions: remember one that was created paused and never switched on (#3858)',
    // Switched on for the first time it asks about its old date like a new one; a
    // paused one that ran before does not. Nothing stored tells them apart: pausing
    // removes the expected entry and the reminder, and one that ran may have no
    // payment yet. 0 for every existing row, which therefore keeps not being asked.
    up: `
    ALTER TABLE budget_subscriptions ADD COLUMN never_started INTEGER NOT NULL DEFAULT 0 CHECK (never_started IN (0, 1));
`,
  };
