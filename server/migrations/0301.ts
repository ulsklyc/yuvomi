export default {
    version: 301,
    description: 'subscriptions: renew automatically, and one booking per due date (#1233)',
    // `auto_renew`: 0 for every existing row, so nothing starts booking by itself.
    //
    // `subscription_payments`: which due date of a subscription is paid by which
    // entry. A manual renewal, the daily run and a form saved with an older date
    // ask here first, so one due date is never booked twice. The row goes with its
    // entry: a payment deleted from the budget can be booked again. Payments made
    // before this migration have no row; their dates lie behind the next payment.
    up: `
    ALTER TABLE budget_subscriptions ADD COLUMN auto_renew INTEGER NOT NULL DEFAULT 0 CHECK (auto_renew IN (0, 1));
    CREATE TABLE IF NOT EXISTS subscription_payments (
      subscription_id INTEGER NOT NULL REFERENCES budget_subscriptions(id) ON DELETE CASCADE,
      due_date TEXT NOT NULL,
      budget_entry_id INTEGER NOT NULL REFERENCES budget_entries(id) ON DELETE CASCADE,
      PRIMARY KEY (subscription_id, due_date)
    );
    CREATE INDEX IF NOT EXISTS idx_subscription_payments_entry ON subscription_payments(budget_entry_id);
`,
  };
