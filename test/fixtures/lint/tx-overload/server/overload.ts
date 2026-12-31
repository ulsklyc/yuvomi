// Lint fixture for TX-ASYNC-FN (#3979): an overloaded function passed by name has one definition per
// signature. Only the one with a body says whether it is async; the rule reported nothing if it took the first.
declare function withTx(conn: object, fn: Function): unknown;
function overloaded(id: number): Promise<number>;
function overloaded(id: string): Promise<number>;
async function overloaded(id: number | string) { await 1; return Number(id); }
function plain(id: number): number;
function plain(id: string): number;
function plain(id: number | string) { return Number(id); }
// Reported at the argument:
withTx({}, overloaded); // tx-overload-1
withTx({}, plain);
