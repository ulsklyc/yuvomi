/**
 * Module: family sheet, picture of a member
 * Purpose: the disc with picture or initials, and its editor in the edit dialog.
 * Dependencies: lit-html, /utils/lit-draw.ts, /utils/media-picker.ts, /utils/avatar-crop.ts (on demand).
 */
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { prefersInkText } from '/utils/contrast.ts';
import { initials } from '/utils/initials.ts';
import { draw, foreign, lazyImage } from '/utils/lit-draw.ts';
import { mediaPickerBadgeHtml } from '/utils/media-picker.ts';
import type { AvatarFields } from '/settings/family-users.ts';

export function avatar(user: AvatarFields | null | undefined, size: 'sm' | 'lg') {
  const name = user?.display_name || '';
  // Members choose the colour themselves; on bright tones white initials had a contrast of 2.8:1.
  const ink = prefersInkText(user?.avatar_color) ? ' settings-avatar--ink' : '';
  return html`
    <div class="settings-avatar settings-avatar--${size}${ink}" style="background:${user?.avatar_color || 'var(--color-accent)'}" title="${name}">
      ${user?.avatar_data ? lazyImage(user.avatar_data, name) : initials(user?.display_name, '?')}
    </div>
  `;
}

/** The disc is the button, as in the account sheet (R24, `.media-picker`); removing shows only with a picture. */
export function avatarEditor(user: AvatarFields | null | undefined) {
  return html`
    <div class="settings-avatar-editor">
      <span class="media-picker">
        <button type="button" class="settings-avatar-button" id="edit-member-avatar-preview" aria-label="${t('settings.profilePictureLabel')}">
          ${avatar(user, 'lg')}
        </button>
        ${foreign(mediaPickerBadgeHtml())}
      </span>
      <input class="sr-only" type="file" id="edit-member-avatar-file" accept="image/png,image/jpeg,image/webp"
        aria-label="${t('settings.profilePictureLabel')}" tabindex="-1" />
      <div class="settings-avatar-actions">
        <button type="button" class="btn btn--ghost btn--sm media-picker__remove" id="edit-member-avatar-remove" ?hidden=${!user?.avatar_data}>${t('settings.profilePictureRemove')}</button>
      </div>
    </div>
  `;
}

/**
 * Wires the editor.
 * @param options.described name and colour as they stand in the form
 * @param options.onChange the new picture, or null after removing it
 * @param options.onProblem the sentence to show, or '' before the next try
 */
export function bindAvatarEditor(panel: HTMLElement, { described, onChange, onProblem }: {
  described: () => AvatarFields;
  onChange: (avatarData: string | null) => void;
  onProblem: (sentence: string) => void;
}) {
  const preview = panel.querySelector<HTMLElement>('#edit-member-avatar-preview')!;
  const file = panel.querySelector<HTMLInputElement>('#edit-member-avatar-file')!;
  const remove = panel.querySelector<HTMLElement>('#edit-member-avatar-remove')!;
  const show = (avatarData: string | null) => {
    onChange(avatarData);
    remove.hidden = !avatarData;
    draw(preview, avatar({ ...described(), avatar_data: avatarData }, 'lg'));
  };

  preview.addEventListener('click', () => file.click());
  remove.addEventListener('click', () => show(null));
  file.addEventListener('change', async () => {
    onProblem('');
    const chosen = file.files?.[0];
    // The field carries the file and holds no state: with the name left in it, choosing THE SAME
    // file again fires no `change`, and cutting it differently would do nothing.
    file.value = '';
    try {
      const { pickCroppedImage } = await import('/utils/avatar-crop.ts');
      const avatarData = await pickCroppedImage(chosen);
      if (avatarData !== undefined) show(avatarData); // undefined: called off, the picture stays
    } catch (err) {
      // The check of the picture says a sentence of its own, already translated.
      const problem = err as { name?: string; sentence?: string } | null;
      onProblem((problem?.name === 'ImageProblem' && problem.sentence) || t('common.errorGeneric'));
    }
  });
}
