// MODAL-TOKEN fixture: the home of the token. Defining and calling it here is silent.
export function captureOpenContext() { return { signal: new AbortController().signal }; }
/** @param {{ signal: AbortSignal }} ctx */
export function isModalContextCurrent(ctx) { return !ctx.signal.aborted; }
export function captureModalContext() { return captureOpenContext(); }
export function beginModalOpen() { return captureOpenContext().signal; }
export const check = () => isModalContextCurrent(captureOpenContext());
