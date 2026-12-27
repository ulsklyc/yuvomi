export default {
    version: 304,
    description: 'subscriptions: active and booked as an expense are two choices (#3788)',
    // 1 for every existing row: paused and completed ones book as before once they run again.
    up: `
    ALTER TABLE budget_subscriptions ADD COLUMN book_expense INTEGER NOT NULL DEFAULT 1 CHECK (book_expense IN (0, 1));
`,
  };
