/**
 * Shared DOM wiring for quick-add free-text proposals inside create dialogs.
 * The parser proposes, the form decides: fields are only filled when the user
 * clicks Apply or submits once to review them before saving.
 */
import { t, getLocale, formatTime } from '/i18n.js';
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
}: {
  titleInput: HTMLInputElement | null;
  proposalEl: HTMLElement | null;
  applyResult: (result: QuickDateTimeResult) => void;
  focusAfterApply?: HTMLElement | null;
}): QuickAddProposalHandle {
  if (!titleInput || !proposalEl || !isQuickAddSupported(getLocale())) {
    if (proposalEl) proposalEl.hidden = true;
    return { tryApplyOnSubmit: () => false };
  }

  let pending: { raw: string; result: QuickDateTimeResult } | null = null;
  let lastAppliedTitle: string | null = null;

  const commit = (result: QuickDateTimeResult) => {
    applyResult(result);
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

    const result = parseQuickDateTime(raw, { locale: getLocale(), today: todayKey() });
    if (!result.changed || !result.title) {
      pending = null;
      proposalEl.hidden = true;
      proposalEl.replaceChildren();
      return;
    }

    pending = { raw, result };
    const text = document.createElement('span');
    text.className = 'quick-add-proposal__text';
    text.textContent = summarizeProposal(result);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn--secondary btn--sm quick-add-proposal__btn';
    btn.textContent = t('quickAdd.apply');
    btn.addEventListener('click', () => commit(result));

    proposalEl.replaceChildren(text, btn);
    proposalEl.hidden = false;
  };

  titleInput.addEventListener('input', refresh);

  return {
    tryApplyOnSubmit() {
      if (!pending || pending.raw !== titleInput.value) return false;
      commit(pending.result);
      return true;
    },
  };
}
