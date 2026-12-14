export default {
    version: 289,
    description: 'medication_logs: stock_deducted keeps what a taken dose really took off the stock (#3176)',
    // THE BOOKING IS A FACT OF THE ROW, NOT A RECONSTRUCTION (#3176, Codex on
    // #3232). A dose deducts at most what is left (deductStock clamps at 0):
    // with 0.5 tablets left and a dose of 1, 0.5 comes off. Until here only the
    // answer of that one request knew it (`stock_deducted`); the undo toast of
    // the same session sent it back, every other path (the dose-entry dialog,
    // a reload, another device) only knew the dose and credited 1 - stock out
    // of nothing.
    //
    // `stock_deducted` is what the booking that turned the row `taken` took
    // off, written in the same transaction; 0 when nothing came off (no
    // recorded stock, or none asked for). Taking the dose back credits exactly
    // this and clears it to NULL. NULL also marks a row booked before this
    // version: there the route keeps the old rule (the client's amount, capped
    // at the dose). No backfill - the old amount cannot be known.
    up(db: import('../authorize/index.ts').Database) {
      const cols = db.prepare('PRAGMA table_info(medication_logs)').all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === 'stock_deducted')) {
        db.exec('ALTER TABLE medication_logs ADD COLUMN stock_deducted REAL');
      }
    },
  };
