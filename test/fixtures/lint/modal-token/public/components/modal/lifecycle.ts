// MODAL-TOKEN fixture: the home of the token. Defining and calling it here is silent.
export function captureOpenContext() { return { signal: new AbortController().signal }; }
export function isModalContextCurrent(ctx: { signal: AbortSignal }) { return !ctx.signal.aborted; }
export function captureModalContext() { return captureOpenContext(); }
export function beginModalOpen() { return captureOpenContext().signal; }
export const check = () => isModalContextCurrent(captureOpenContext());
