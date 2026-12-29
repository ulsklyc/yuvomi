/**
 * Shared DOM wiring for quick-add free-text proposals inside create dialogs.
 * The parser proposes, the form decides: fields are only filled when the user
 * clicks Apply or submits once to review them before saving.
 */
import { t, getLocale, getDateFormat, formatTime } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { todayKey } from '/shared/date.ts';
import { isQuickAddSupported, parseQuickDateTime } from './index.ts';
import type { QuickDateTimeResult } from './types.ts';

export function quickAddHintText(kind: 'event' | 'task'): string {
  if (!isQuickAddSupported(getLocale())) return t('quickAdd.unsupportedHint');
  return kind === 'event' ? t('quickAdd.eventHint') : t('quickAdd.taskHint');
}

function summarizeProposal(result: QuickDateTimeResult): string {
  const parts: string[] = [];
  if (result.title) parts.push(result.title);
  if (result.date) parts.push(dateText(result.date));
  if (result.time) parts.push(formatTime(result.time));
  return parts.join(' · ');
}

export interface QuickAddProposalHandle {
  /** If an unapplied proposal matches the current input, apply it and return true so the caller pauses submission for review. */
  tryApplyOnSubmit: () => boolean;
}

export function wireQuickAddProposal({
  titleInput,
  proposalEl,
  applyResult,
  focusAfterApply,
  fields = [],
}: {
  titleInput: HTMLInputElement | null;
  proposalEl: HTMLElement | null;
  applyResult: (result: QuickDateTimeResult) => void;
  focusAfterApply?: HTMLElement | null;
  /** The controls a proposal writes to: once the person sets one, only Apply overwrites it. */
  fields?: readonly (HTMLElement | null)[];
}): QuickAddProposalHandle {
  if (!titleInput || !proposalEl || !isQuickAddSupported(getLocale())) {
    if (proposalEl) proposalEl.hidden = true;
    return { tryApplyOnSubmit: () => false };
  }

  let pending: string | null = null;
  let lastAppliedTitle: string | null = null;
  // A text already applied once: typing it back means "keep it as typed".
  const applied = new Set<string>();
  let fieldsSetByPerson = false;
  // applyResult fires change events of its own; those are not the person's.
  let applying = false;
  for (const field of fields) field?.addEventListener('change', () => { if (!applying) fieldsSetByPerson = true; });

  // Parsed afresh on every use: "tomorrow" means another day after midnight.
  const parse = (raw: string) => parseQuickDateTime(raw, {
    locale: getLocale(), today: todayKey(), dayFirst: getDateFormat().startsWith('dmy'),
  });

  const commit = (raw: string) => {
    const result = parse(raw);
    applying = true;
    try { applyResult(result); } finally { applying = false; }
    applied.add(raw);
    lastAppliedTitle = result.title;
    pending = null;
    const msg = document.createElement('span');
    msg.className = 'quick-add-proposal__text';
    msg.textContent = t('quickAdd.applied');
    proposalEl.replaceChildren(msg);
    proposalEl.hidden = false;
    focusAfterApply?.focus();
  };

  const refresh = () => {
    const raw = titleInput.value;
    if (lastAppliedTitle !== null && raw === lastAppliedTitle) return;
    lastAppliedTitle = null;

    const result = parse(raw);
    if (!result.changed || !result.title) {
      pending = null;
      proposalEl.hidden = true;
      proposalEl.replaceChildren();
      return;
    }

    pending = raw;
    const text = document.createElement('span');
    text.className = 'quick-add-proposal__text';
    text.textContent = summarizeProposal(result);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn--secondary btn--sm quick-add-proposal__btn';
    btn.textContent = t('quickAdd.apply');
    btn.addEventListener('click', () => commit(raw));

    proposalEl.replaceChildren(text, btn);
    proposalEl.hidden = false;
  };

  titleInput.addEventListener('input', refresh);

  return {
    tryApplyOnSubmit() {
      if (pending !== titleInput.value || applied.has(pending) || fieldsSetByPerson) return false;
      commit(pending);
      return true;
    },
  };
}
