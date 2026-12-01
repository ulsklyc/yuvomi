// SESSION-USERID fixture (F16): every line marked `session-N` must be reported once, every other
// line must stay silent. A route reads the actor as req.authUserId.
/** @param {any} x */
function use(x) { return x; }

/** @param {any} req */
export function wrong(req) {
  const id = req.session.userId; // session-1
  return [id, use(req.session.userId)]; // session-2
}

/** @type {any} */
const res = { session: { userId: 1 } };

/** @param {any} req */
export function right(req) {
  return [
    req.authUserId || req.session.userId,
    req.session?.userId,
    req.authUserId,
    res.session.userId,
  ];
}
