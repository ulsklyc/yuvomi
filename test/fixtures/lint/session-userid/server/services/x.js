// The rule is not on here: a service reads the session id as it was given.
/** @param {any} req */
export const actor = (req) => req.session.userId;
