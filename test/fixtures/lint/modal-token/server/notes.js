// MODAL-TOKEN fixture: outside public/ the names mean nothing.
/** @param {{ isModalContextCurrent: () => boolean, captureOpenContext: () => object }} x */
export const elsewhere = (x) => x.isModalContextCurrent() && x.captureOpenContext();
