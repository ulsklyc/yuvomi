/**
 * Modul: Transaktion (withTx)
 * Zweck: `withTx(db, fn)` faehrt `fn` in einer Transaktion der Verbindung `db`:
 *        Commit bei Rueckkehr, Rollback bei Throw, die Rueckgabe von `fn` als
 *        Ergebnis. Ein Aufruf innerhalb einer offenen Transaktion wird ein
 *        SAVEPOINT - scheitert er, faellt nur seine Ebene, und der Fehler geht
 *        weiter an den Aufrufer, der ihn fangen oder die aeussere Ebene mit
 *        fallen lassen kann.
 *
 * withTx ist der einzige Weg zu einer Transaktion im Server; die Lint-Regel
 * TX-DRIVER meldet jeden Aufruf `*.transaction(...)` unter server/.
 *
 * Warum nicht das `transaction()` des Treibers: den Helfer hat nur der
 * Produktionstreiber (better-sqlite3-multiple-ciphers), und er braucht einen
 * zweiten Aufruf - `conn.transaction(fn)` allein baut die Funktion nur, ohne
 * ihn laeuft lautlos nichts. Module, die `db` als Parameter nehmen, laufen in
 * Suiten auch auf node:sqlite, und schrieben ihr BEGIN/COMMIT/ROLLBACK
 * deshalb bisher jedes fuer sich von Hand - ohne Savepoint und ohne den Riegel
 * gegen ein Promise. Hier steht dieselbe Folge einmal, fuer beide Treiber auf
 * demselben Weg; sie ist dem `transaction()` des Treibers nachgebaut
 * (lib/methods/transaction.js) und vertraegt sich mit ihm in beiden
 * Richtungen (Tests benutzen den Treiber weiter), weil beide die Ebene am
 * Zustand der Verbindung ablesen.
 *
 * `fn` MUSS synchron sein. Der Treiber ist synchron, und jedes `await` ist ein
 * Yield-Punkt: was danach laeuft, laeuft nach dem Commit und ausserhalb der
 * Transaktion. Ein Thenable als Rueckgabe ist deshalb ein Fehler, und die Ebene
 * wird zurueckgerollt (TX-ASYNC-FN und TX-AWAIT-INSIDE finden die Schreibweise
 * schon im Lint, auch per Namen aus derselben Datei; eine Funktion aus einer
 * anderen Datei sehen nur der Typ von `fn` und dieser Riegel).
 *
 * Hier stehen die Transaktionsanweisungen, damit sie sonst nirgends stehen:
 * TX-MANUAL meldet jedes von Hand geschriebene BEGIN/COMMIT/ROLLBACK/SAVEPOINT.
 * Abhängigkeiten: keine
 */

/**
 * Eine Verbindung, so weit withTx sie braucht. Ihren Zustand nennt
 * better-sqlite3-multiple-ciphers `inTransaction`, node:sqlite `isTransaction`;
 * eine von beiden Eigenschaften muss da sein (eine Attrappe ohne Zustand ist
 * schon ein Typfehler, zur Laufzeit ein TypeError).
 */
export type TxDatabase = { exec(sql: string): unknown } & (
  | { readonly inTransaction: boolean }
  | { readonly isTransaction: boolean }
);

/**
 * `fn` darf nichts Wartbares liefern: steckt in seiner Rueckgabe ein Promise
 * (auch als Teil einer Vereinigung), wird der Parameter `never` und der Aufruf
 * ein Typfehler. `any` (untypisierter Aufrufer) und `never` (fn wirft immer)
 * bleiben erlaubt; fuer sie gibt es den Laufzeitriegel.
 */
type SyncOnly<Result> = 0 extends 1 & Result
  ? unknown
  : [Extract<Result, PromiseLike<unknown>>] extends [never] ? unknown : never;

/**
 * Steht auf der Verbindung eine Transaktion offen? Eine Verbindung, die das
 * nicht sagt, wird abgelehnt: ohne den Zustand liesse sich weder die Ebene
 * waehlen noch erkennen, dass SQLite die Transaktion selbst beendet hat.
 */
function isOpen(db: TxDatabase): boolean {
  const state = db as { inTransaction?: unknown; isTransaction?: unknown };
  if (typeof state.inTransaction === 'boolean') return state.inTransaction;
  if (typeof state.isTransaction === 'boolean') return state.isTransaction;
  throw new TypeError('withTx needs a connection that reports its transaction state (inTransaction or isTransaction).');
}

function isThenable(value: unknown): boolean {
  return value !== null && (typeof value === 'object' || typeof value === 'function')
    && typeof (value as { then?: unknown }).then === 'function';
}

/**
 * `immediate`: die aeusserste Ebene beginnt mit BEGIN IMMEDIATE statt BEGIN.
 * Fuer eine schreibende Transaktion, die die Schreibsperre sofort haben will,
 * statt sie erst beim ersten Schreiben anzufordern: eine aufgeschobene
 * Transaktion, die liest und dann schreibt, kann beim Hochstufen an einer
 * anderen Verbindung scheitern (SQLITE_BUSY), statt am BEGIN zu warten
 * (https://sqlite.org/lang_transaction.html). Kein globaler Standard: die
 * meisten Transaktionen brauchen die Sperre nicht frueher als beim Schreiben.
 * Verschachtelt bleibt es ein SAVEPOINT (wie `.immediate()` des Treibers, der
 * die Art innen ebenfalls nicht beachtet).
 */
export type TxOptions = { readonly immediate?: boolean };

/**
 * `fn` in einer Transaktion von `db` fahren und seine Rueckgabe liefern.
 * Aeusserste Ebene: BEGIN (mit `{ immediate: true }` BEGIN IMMEDIATE), dann
 * COMMIT oder ROLLBACK. Innere Ebene: SAVEPOINT,
 * dann RELEASE oder ROLLBACK TO und RELEASE. Der Fehler von `fn` kommt als
 * derselbe Fehler an; scheitert das Aufraeumen selbst, kommt dessen Fehler an
 * (wie beim Treiber).
 */
export function withTx<Result>(
  db: TxDatabase,
  fn: (() => Result) & SyncOnly<Result>,
  options?: TxOptions,
): Result {
  const nested = isOpen(db);
  // Ein fester Name genuegt: Savepoints gleichen Namens stapeln sich, RELEASE
  // und ROLLBACK TO treffen den juengsten.
  if (nested) db.exec('SAVEPOINT yuvomi_tx');
  else if (options?.immediate === true) db.exec('BEGIN IMMEDIATE');
  else db.exec('BEGIN');
  try {
    const result = fn();
    if (isThenable(result)) {
      throw new TypeError('withTx: fn returned a promise. The function must be synchronous; code after an await would run outside the transaction.');
    }
    if (nested) db.exec('RELEASE yuvomi_tx');
    else db.exec('COMMIT');
    return result;
  } catch (err) {
    // SQLite kann die ganze Transaktion schon selbst beendet haben (OR ROLLBACK,
    // RAISE(ROLLBACK), SQLITE_FULL): dann gibt es nichts mehr zurueckzurollen,
    // und ein ROLLBACK wuerde den eigentlichen Fehler durch seinen ersetzen.
    if (isOpen(db)) {
      if (nested) {
        db.exec('ROLLBACK TO yuvomi_tx');
        db.exec('RELEASE yuvomi_tx');
      } else {
        db.exec('ROLLBACK');
      }
    }
    throw err;
  }
}
