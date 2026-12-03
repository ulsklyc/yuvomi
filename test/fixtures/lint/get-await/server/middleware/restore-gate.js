// GET-AWAIT fixture (F16): the restore gate a guarded route carries, a middleware and nothing to
// report.
/** @returns {(req: any, res: any, next: () => void) => void} */
export function refuseWhileRestoring() {
  return (req, res, next) => next();
}
