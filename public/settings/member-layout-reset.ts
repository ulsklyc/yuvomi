import { api } from '/api.js';
import { t } from '/i18n.js';
import { confirmModal } from '/components/modal/index.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { forgetLayoutHint } from '/utils/dashboard-layout-hint.ts';
import { setHiddenModules, setModuleOrder, setMobileNavOrder } from '/shell/modules.ts';
import { resetPreferencesCache } from '/settings/preferences-cache.ts';

interface MemberRow {
  id: number;
  display_name: string;
  deactivated_at?: string | null;
}

export function resetLayoutMenuItem(user: MemberRow) {
  if (user.deactivated_at) return null;
  return {
    action: 'reset-member-layout',
    icon: 'rotate-ccw',
    label: t('settings.resetMemberLayoutNamed', { name: user.display_name }),
    attrs: { 'data-reset-layout': user.id, 'data-name': user.display_name },
  };
}

export function bindResetLayoutButtons(container: ParentNode, currentUser: { id?: number } | null): void {
  container.querySelectorAll('[data-reset-layout]').forEach((btn) => {
    btn.replaceWith(btn.cloneNode(true));
  });
  container.querySelectorAll('[data-reset-layout]').forEach((el) => {
    const btn = el as HTMLElement;
    btn.addEventListener('click', async () => {
      const id = parseInt(btn.dataset.resetLayout || '', 10);
      const name = btn.dataset.name || '';
      const confirmed = await confirmModal(t('settings.resetMemberLayoutConfirm', { name }), {
        confirmLabel: t('settings.resetMemberLayoutLabel'),
        detail: t('settings.resetMemberLayoutConfirmDetail', { name }),
      });
      if (!confirmed) return;
      try {
        await api.post(`/preferences/users/${id}/reset-layout`);
        if (currentUser?.id === id) {
          // The settings cache would redraw the old layout, and the next save there would store it again.
          resetPreferencesCache();
          // The skeleton would announce the old tiles once more.
          forgetLayoutHint();
          setHiddenModules([]);
          setModuleOrder([]);
          setMobileNavOrder([]);
        }
        showToast(t('settings.resetMemberLayoutToast', { name }), 'success');
      } catch (err) {
        showToast(errorSentence(err), 'danger');
      }
    });
  });
}
