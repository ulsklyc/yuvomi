// An unsaved plan outlives the page: a phone closes the tab without asking. Kept per account and plan in local
// storage until it is saved or thrown away. A full or blocked storage only loses this safety net, nothing else.
import type { Plan } from './plan-model.ts';

export interface PlanDraft {
  key: string;
  before: Plan;
  plan: Plan;
  isNew: boolean;
  week: number;
  saturday: boolean;
  sunday: boolean;
  /** A create whose answer may not have arrived (plan-editor.ts, createOnce). */
  attempt?: { key: string; plan: Plan };
}

const PREFIX = 'yuvomi-plan-draft:';
const prefixOf = (account: unknown) => `${PREFIX}${account ?? ''}:`;

export const draftKey = (account: unknown, plan: Plan) =>
  `${prefixOf(account)}${plan.id ?? `new-${plan.user_id}-${Date.now().toString(36)}`}`;

export function storeDraft(draft: PlanDraft) {
  try { localStorage.setItem(draft.key, JSON.stringify(draft)); } catch { /* see above */ }
}

export function dropDraft(key: string) {
  try { localStorage.removeItem(key); } catch { /* see above */ }
}

function read(key: string): PlanDraft | null {
  try {
    const draft = JSON.parse(localStorage.getItem(key) ?? 'null') as PlanDraft | null;
    return draft?.plan?.items && draft.before ? { ...draft, key } : null;
  } catch { return null; }
}

/** Every draft this account holds, whoever the plan is for: the page opens on oneself, not on that person. */
export function draftsOf(account: unknown): PlanDraft[] {
  const prefix = prefixOf(account);
  let keys: string[] = [];
  try { keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').filter((key) => key.startsWith(prefix)); } catch { /* see above */ }
  return keys.map(read).filter((draft): draft is PlanDraft => draft !== null);
}

export const draftFor = (account: unknown, plan: Plan) => (plan.id ? read(`${prefixOf(account)}${plan.id}`) : null);
