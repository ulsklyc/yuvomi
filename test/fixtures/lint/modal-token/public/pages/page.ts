// MODAL-TOKEN fixture: a page that opens a dialog after an answer.
import * as modal from '../components/modal/lifecycle.ts';
import { captureOpenContext, isModalContextCurrent, captureModalContext, beginModalOpen } from '../components/modal/lifecycle.ts';

export async function tokenWay(load: () => Promise<void>): Promise<boolean> {
  const ctx = captureOpenContext(); // token-1
  await load();
  return isModalContextCurrent(ctx); // token-2
}

export async function memberWay(load: () => Promise<void>): Promise<boolean> {
  const ctx = modal.captureOpenContext(); // token-3
  await load();
  return modal.isModalContextCurrent(ctx); // token-4
}

// Silent: the signal, the dialog context for closeModal({ context }), the names as text.
export async function signalWay(load: () => Promise<void>): Promise<boolean> {
  const wish = beginModalOpen();
  const own = captureModalContext();
  await load();
  const names = ['captureOpenContext', 'isModalContextCurrent'];
  return !wish.aborted && !own.signal.aborted && names.length === 2;
}
