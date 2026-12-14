/**
 * The photo of the item form: the field with its preview, and picking, cropping and removing the photo.
 * Part of the inventory page; the entry and the order of the parts: inventory/index.ts.
 */

import { html, nothing } from 'lit-html';
import { directive, Directive, PartType } from 'lit-html/directive.js';
import type { ChildPart, PartInfo } from 'lit-html/directive.js';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.js';

class PhotoImage extends Directive {
  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.CHILD) throw new Error('photoImage() belongs in child position');
  }

  render(_src: string): unknown {
    return nothing;
  }

  override update(part: ChildPart, [src]: [string]) {
    const scope = part.options?.creationScope as Document | undefined;
    const img = (typeof scope?.createElement === 'function' ? scope : document).createElement('img');
    img.setAttribute('class', 'inventory-photo-preview__image');
    img.setAttribute('src', src);
    img.setAttribute('alt', '');
    return img;
  }
}

/** The stored photo (a `data:` URL, which `safeUrl()` refuses) as `<img class src alt="">`. */
const photoImage = directive(PhotoImage);

/** Vorschau im Formular-Editor: Bild oder ein neutrales Platzhalter-Icon -
 *  anders als birthdays.js's Initialen, die fuer einen Gegenstand keinen
 *  Sinn ergeben. */
function photoPreview(photoData: string | null): Markup {
  if (photoData) return html`${photoImage(photoData)}`;
  return html`<span class="inventory-photo-preview__fallback"><i data-lucide="image" aria-hidden="true"></i></span>`;
}

/** The photo field of the form: the preview as a button, the hidden file input, edit and remove. */
export function photoField(photoData: string | null): Markup {
  return html`<div class="form-group">
          <span class="form-label">${t('inventory.photoLabel')}</span>
          <div class="inventory-photo-wrap">
            <button type="button" class="inventory-photo-editor" id="inv-photo-preview" aria-label=${t('inventory.photoLabel')}>
              ${photoPreview(photoData)}
            </button>
            <input class="sr-only" id="inv-photo" type="file" accept="image/png,image/jpeg,image/webp"
                   aria-label=${t('inventory.photoLabel')} tabindex="-1">
            <div class="inventory-photo-actions">
              <button type="button" class="inventory-photo-action" id="inv-photo-edit"
                      aria-label=${t('inventory.photoLabel')} title=${t('inventory.photoLabel')}>
                <i data-lucide="pencil" aria-hidden="true"></i>
              </button>
              <button type="button" class="inventory-photo-action inventory-photo-action--danger" id="inv-remove-photo"
                      aria-label=${t('inventory.removePhoto')} title=${t('inventory.removePhoto')}>
                <i data-lucide="trash-2" aria-hidden="true"></i>
              </button>
            </div>
          </div>
        </div>`;
}

/** Wires the photo field; `current()` is the photo the form saves (a `data:` URL or null). */
export function wirePhoto(panel: HTMLElement, initial: string | null) {
  let photoData = initial;
  const photoButton = panel.querySelector<HTMLElement>('#inv-photo-preview');
  const photoInput = panel.querySelector<HTMLInputElement>('#inv-photo');
  const renderPhotoPreview = () => {
    if (!photoButton) return;
    draw(photoButton, photoPreview(photoData));
    if (window.lucide) window.lucide.createIcons({ el: photoButton });
  };
  photoButton?.addEventListener('click', () => photoInput?.click());
  panel.querySelector('#inv-photo-edit')?.addEventListener('click', () => photoInput?.click());
  photoInput?.addEventListener('change', async (e) => {
    const target = e.target as HTMLInputElement;
    const file = target.files?.[0];
    // Sofort zurücksetzen: ohne Reset feuert dieselbe Datei kein zweites
    // `change`-Event - nach einem abgebrochenen Zuschnitt ließe sie sich
    // nicht erneut wählen.
    target.value = '';
    let ImageProblemType: (new (...args: never[]) => Error & { sentence: string }) | null = null;
    try {
      const { pickCroppedImage, ImageProblem } = await import('/utils/avatar-crop.js');
      ImageProblemType = ImageProblem;
      const cropped = await pickCroppedImage(file, {
        // Nur der Ergebnis-Text ist inventarspezifisch: „Profilbild" wäre
        // für ein Gegenstandsfoto die falsche Vokabel.
        messageKeys: { dataTooLarge: 'inventory.photoTooLarge' },
      });
      // Abgebrochener Zuschnitt: das bisherige Foto bleibt stehen.
      if (cropped === undefined) return;
      photoData = cropped;
      renderPhotoPreview();
    } catch (err) {
      // Die Pruefung des Bildes sagt ihren Satz; jeder andere Wurf den
      // allgemeinen, nie seinen eigenen, unuebersetzten Text (#1909).
      showToast(
        ImageProblemType && err instanceof ImageProblemType ? err.sentence : t('common.errorGeneric'),
        'danger',
      );
    }
  });
  panel.querySelector('#inv-remove-photo')?.addEventListener('click', () => {
    photoData = null;
    if (photoInput) photoInput.value = '';
    renderPhotoPreview();
  });

  return { current: () => photoData };
}
