// Budget plans per month (#1001). `budget_plans` stays the steady amount.
//
// `budget_plan_months`: an amount for one month only, `month` is the budget
// month `YYYY-MM`.
//
// `budget_plan_history`: the steady amount from the day `changed_on` on, NULL
// once it was removed. A past month reads the last row up to its last day.
//
// No earlier amounts exist. The history starts with the amounts of the upgrade
// day, and `budget_plan_history_since` says which day that was: months before
// it keep being measured against the steady amount, without a verdict.
export default {
    version: 336,
    description: 'Budget plans: an amount for one month and the history of the steady amount (#1001)',
    up: `
      CREATE TABLE budget_plan_months (
        category TEXT NOT NULL,
        month    TEXT NOT NULL,
        amount   REAL NOT NULL CHECK(amount >= 0),
        PRIMARY KEY (category, month)
      );
      CREATE TABLE budget_plan_history (
        category   TEXT NOT NULL,
        changed_on TEXT NOT NULL,
        amount     REAL,
        PRIMARY KEY (category, changed_on)
      );
      INSERT INTO budget_plan_history (category, changed_on, amount)
        SELECT category, date('now', 'localtime'), amount FROM budget_plans;
      INSERT OR REPLACE INTO sync_config (key, value)
        VALUES ('budget_plan_history_since', date('now', 'localtime'));
    `,
  };
