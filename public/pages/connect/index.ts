/**
 * Module: the page where a person lets an AI app in (#4196)
 * Purpose: show the open request the OAuth server sent the browser here with,
 *          take the answer, and hand the browser back to the OAuth server.
 * Dependencies: /api.js, /i18n.js, /utils/lit-draw.ts, /utils/page-frame.ts, /utils/empty-state.ts,
 *               /utils/friendly-error.ts, /shell/navigation.ts, /pages/connect/{model,view}.ts
 *
 * THE BROWSER LEAVES ONLY AFTER A BUTTON, and only to a path under /oauth/ of
 * this very server (model.ts, returnPath). An error is a notice here.
 *
 * THE ANSWER NAMES THE PERSON the page was drawn for: with two accounts in one
 * browser the server refuses it, and the page says so.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { appPageFrame, pageBodyFrame, pageHeaderFrame, pageTitleFrame } from '/utils/page-frame.ts';
import { mountEmptyState, mountLoadError } from '/utils/empty-state.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { navigate } from '/shell/navigation.ts';
import { chosenModules, isNothingGranted, isUnreachable, noticeOf, readAddress, returnPath } from '/pages/connect/model.ts';
import type { ConnectRequest, Notice } from '/pages/connect/model.ts';
import { loadingTemplate, requestTemplate } from '/pages/connect/view.ts';

const ICONS: Partial<Record<Notice, string>> = {
  gone: 'clock', notAllowed: 'lock', unreachable: 'cloud-off', otherAccount: 'users', decided: 'circle-check', refused: 'circle-check',
};

function showNotice(body: HTMLElement, notice: Notice) {
  // The shell still belongs to the account from before: only a full load brings the other one.
  const reload = notice === 'otherAccount';
  mountEmptyState(body, {
    icon: ICONS[notice] ?? 'triangle-alert',
    title: t(`aiConnect.${notice}Title`),
    description: t(`aiConnect.${notice}Text`),
    action: reload
      ? { label: t('aiConnect.reload'), onClick: () => window.location.reload() }
      : { label: t('aiConnect.toOverview'), tone: 'secondary', onClick: () => navigate('/') },
  })?.setAttribute('role', 'status');
}

/** The pressed button is gone with the form: whoever does not see the page hears what stands there now. */
function focusOn(el: HTMLElement | null) {
  el?.setAttribute('tabindex', '-1');
  el?.focus();
}

function showOutcome(body: HTMLElement, notice: Notice) {
  showNotice(body, notice);
  focusOn(body.querySelector<HTMLElement>('[role="status"]'));
}

export async function render(container: HTMLElement, { user = null, signal }: { user?: { id: number } | null; signal?: AbortSignal } = {}) {
  draw(container, appPageFrame({
    mode: 'form',
    className: 'connect-page',
    legacyAlias: false,
    header: pageHeaderFrame({ title: pageTitleFrame(t('aiConnect.title')) }),
    body: pageBodyFrame({ className: 'connect-body', id: 'connect-body' }),
  }));
  const body = container.querySelector<HTMLElement>('#connect-body')!;
  const asked = readAddress(window.location.search);
  if ('notice' in asked) return showNotice(body, asked.notice);
  const path = `/oauth/requests/${asked.id}`;

  async function load() {
    draw(body, loadingTemplate());
    let request: ConnectRequest;
    try {
      ({ data: request } = await api.get(path, { signal }));
    } catch (error) {
      if (signal?.aborted) return;
      const notice = noticeOf(error);
      if (notice) return showNotice(body, notice);
      mountLoadError(body, { title: t('aiConnect.loadFailedTitle'), error, onRetry: load });
      return;
    }
    if (signal?.aborted) return;
    if (user && request.person.id !== user.id) return showNotice(body, 'otherAccount');
    draw(body, requestTemplate(request));
    wire(request);
  }

  function wire(request: ConnectRequest) {
    const form = body.querySelector<HTMLFormElement>('#connect-form')!;
    const errorEl = body.querySelector<HTMLElement>('#connect-error')!;
    const chooseEl = body.querySelector<HTMLElement>('#connect-choose')!;
    const refuse = body.querySelector<HTMLButtonElement>('#connect-refuse')!;
    const approve = body.querySelector<HTMLButtonElement>('#connect-approve');
    const selects = [...body.querySelectorAll<HTMLSelectElement>('select[data-module]')];
    const chosen = () => chosenModules(selects.map((select) => [select.dataset.module!, select.value] as const));
    let sending = false;

    function refresh() {
      const none = Object.keys(chosen()).length === 0;
      refuse.disabled = sending;
      if (!approve) return;
      approve.disabled = sending || none;
      chooseEl.textContent = none ? t('aiConnect.chooseOne') : '';
    }

    async function answer(decision: 'approve' | 'refuse') {
      if (sending) return;
      sending = true;
      errorEl.hidden = true;
      refresh();
      try {
        const { data } = await api.post(`${path}/decision`, {
          decision,
          person_id: request.person.id,
          ...(decision === 'approve' ? { modules: chosen() } : {}),
        });
        if (signal?.aborted) return;
        const target = returnPath(data.redirect_to);
        showOutcome(body, target ? 'decided' : 'failed');
        if (target) window.location.assign(target);
      } catch (error) {
        if (signal?.aborted) return;
        const notice = noticeOf(error);
        if (notice) return showOutcome(body, notice);
        if (isNothingGranted(error)) {
          await load();
          return focusOn(body.querySelector<HTMLElement>('h2'));
        }
        sending = false;
        refresh();
        errorEl.textContent = isUnreachable(error) ? t('aiConnect.unreachableRetry') : errorSentence(error);
        errorEl.hidden = false;
        errorEl.focus();
      }
    }

    selects.forEach((select) => select.addEventListener('change', refresh));
    refuse.addEventListener('click', () => answer('refuse'));
    form.addEventListener('submit', (event) => { event.preventDefault(); void answer('approve'); });
    refresh();
  }

  await load();
}
