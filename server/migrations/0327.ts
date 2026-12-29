export default {
    version: 327,
    description: 'subscriptions: active and booked as an expense are two choices (#3788)',
    // 1 for every existing row: paused and completed ones book as before once they run again.
    up: `
    ALTER TABLE budget_subscriptions ADD COLUMN book_expense INTEGER NOT NULL DEFAULT 1 CHECK (book_expense IN (0, 1));
    -- Due dates counted while nothing was booked: they have no entry and are never counted twice.
    CREATE TABLE IF NOT EXISTS subscription_unbooked_payments (
      subscription_id INTEGER NOT NULL REFERENCES budget_subscriptions(id) ON DELETE CASCADE,
      due_date TEXT NOT NULL,
      PRIMARY KEY (subscription_id, due_date)
    );
`,
  };
