/**
 * Module: category manager - renaming, removing and colouring a row (phase 4, R3)
 * Purpose: the dialogs of a row, its requests and what is drawn anew behind them; the sub rows
 *          go the same way under `basePath/:key/subcategories`.
 * Dependencies: /api.js, /i18n.js, /utils/color-picker.ts, /utils/friendly-error.ts, /components/modal.js (loaded on use).
 */
import { api } from '/api.js';
import { t } from '/i18n.js';
import { wireColorPicker } from '/utils/color-picker.ts';
import { isAlreadyDeleted } from '/utils/friendly-error.ts';
import type { CategoryManagerElement } from './index.ts';
import type { CategoryError } from './types.ts';

export function toggleColors(m: CategoryManagerElement, row: HTMLElement): void {
  const strip = row.querySelector<HTMLElement>('.cat-row__colors');
  const btn = row.querySelector<HTMLElement>('.cat-row__mark');
  if (!strip || !btn) return;
  const open = strip.hidden;
  // Erst beim Aufklappen verdrahten: der Streifen wird bei jedem
  // Gruppen-Render neu gebaut, und eine Verdrahtung im Voraus waere N
  // Listener fuer eine Palette, die meistens niemand oeffnet.
  if (open && !strip.dataset.wired) {
    strip.dataset.wired = '1';
    wireColorPicker(strip);
    strip.querySelector('.cat-row__color-value')
      ?.addEventListener('change', (e) => setColor(m, row.dataset.key as string, (e.target as HTMLInputElement).value));
  }
  // Nur eine Palette gleichzeitig: zwei offene Streifen in einer kurzen
  // Liste lesen sich als Mehrfachauswahl.
  for (const other of m.querySelectorAll<HTMLElement>('.cat-row__colors')) other.hidden = true;
  for (const other of m.querySelectorAll<HTMLElement>('.cat-row__mark')) other.setAttribute('aria-expanded', 'false');
  strip.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) strip.querySelector<HTMLElement>('.color-swatch[aria-checked="true"], .color-swatch')?.focus();
}

async function setColor(m: CategoryManagerElement, key: string, color: string): Promise<void> {
  const cat = m._cats.find((c) => m._keyOf(c) === key);
  if (!cat || (cat.color ?? '') === color) return;
  try {
    // NUR die Farbe schicken: der Name der sieben Seed-Kategorien lebt als
    // `label_key` und wuerde beim Mitschicken auf die Sprache dieses
    // Klienten festgenagelt (siehe die Route).
    const res = await api.put(`${m._basePath}/${encodeURIComponent(key)}`, { color: color || null });
    const idx = m._cats.findIndex((c) => m._keyOf(c) === key);
    if (idx >= 0) m._cats[idx] = res.data;
    // KEIN Re-Render der Gruppe, und das ist keine Optimierung: eine
    // radiogroup wechselt bei JEDER Pfeiltaste ihren Wert. Ein Neubau der
    // Zeilen nimmt dabei den Fokus mit und schliesst den Streifen - nach
    // genau einem Schritt waere die Tastaturbedienung zu Ende. Geaendert hat
    // sich ohnehin nur die Marke.
    paintMark(m, key, res.data.color);
    m._notifyChanged();
  } catch (err) {
    m._fail(err as CategoryError);
  }
}

/** Die Marke einer Zeile auf einen neuen Ton setzen, ohne die Zeile neu zu bauen. */
function paintMark(m: CategoryManagerElement, key: string, color: string | null | undefined): void {
  const mark = m.querySelector<HTMLElement>(`[data-key="${CSS.escape(String(key))}"] .cat-row__mark`);
  if (!mark) return;
  mark.classList.toggle('vivid-mark', !!color);
  if (color) mark.style.setProperty('--seal-accent', color);
  else mark.style.removeProperty('--seal-accent');
}

export async function renameCategory(m: CategoryManagerElement, key: string): Promise<void> {
  const cat = m._cats.find((c) => m._keyOf(c) === key);
  if (!cat) return;
  const { promptModal, captureModalContext, isModalContextCurrent } = await import('/components/modal.js');
  const current = m._labelResolver(cat);
  let promptValue = current;
  while (true) {
    const newName = await promptModal(t('category.renamePrompt'), promptValue);
    if (!newName || newName === current) return;
    const modalContext = captureModalContext();
    try {
      const res = await api.put(`${m._basePath}/${encodeURIComponent(key)}`, { name: newName });
      const idx = m._cats.findIndex((c) => m._keyOf(c) === key);
      if (idx >= 0) m._cats[idx] = res.data;
      m._renderGroup(m._groupOf(cat));
      window.yuvomi?.showToast(t(m._renamedKey), 'success');
      m._notifyChanged();
      return;
    } catch (err) {
      m._fail(err as CategoryError);
      if ((err as CategoryError)?.status !== 409) return;
      // Der 409 darf nur den Prompt wiederholen, aus dem diese Anfrage kam.
      // Ein inzwischen geoeffnetes (selbst schon wieder geschlossenes)
      // Modal oder eine neue Seiteninstanz besitzt den Shared-Slot; dort
      // wuerde promptModal() den fremden Dialog sonst mit force wegraeumen.
      if (!isModalContextCurrent(modalContext)) return;
      promptValue = newName;
    }
  }
}

export async function deleteCategory(m: CategoryManagerElement, key: string): Promise<void> {
  const cat = m._cats.find((c) => m._keyOf(c) === key);
  if (!cat) return;
  const { confirmOverModal } = await import('/components/modal.js');
  const confirmed = await confirmOverModal(
    t(m._deleteConfirmKey, { name: m._labelResolver(cat) }),
    { danger: true, confirmLabel: t('common.delete'), detail: t(m._deleteDetailKey) }
  );
  if (!confirmed) return;
  try {
    try {
      await api.delete(`${m._basePath}/${encodeURIComponent(key)}`);
    } catch (err) {
      // JEMAND ANDERES HAT DIE ZEILE SCHON GELOESCHT: das Ziel ist erreicht,
      // also laeuft der Erfolgsweg darunter - Zeile raus, "Geloescht", und
      // die Seite erfaehrt es wie jedes Loeschen. Nur mit dem Grund, den der
      // Aufrufer genannt hat (`alreadyDeletedReason`); alles andere ist ein
      // Fehler und geht an `_fail`.
      if (!m._alreadyDeletedReason || !isAlreadyDeleted(err, m._alreadyDeletedReason)) throw err;
    }
    m._cats = m._cats.filter((c) => m._keyOf(c) !== key);
    m._renderGroup(m._groupOf(cat));
    window.yuvomi?.showToast(t(m._deletedKey), 'default');
    m._notifyChanged({ action: 'delete', key, item: cat });
  } catch (err) {
    m._fail(err as CategoryError);
  }
}

export async function addSub(m: CategoryManagerElement, parent: string, name: string): Promise<unknown> {
  try {
    const res = await api.post(
      `${m._basePath}/${encodeURIComponent(parent)}/subcategories`,
      { name }
    );
    await m._fetch();
    m._renderSublist(parent);
    window.yuvomi?.showToast(t('category.added'), 'success');
    m._notifyChanged();
    return res;
  } catch (err) {
    m._fail(err as CategoryError);
  }
}

export async function renameSub(m: CategoryManagerElement, parent: string, subKey: string): Promise<void> {
  const found = m._findSub(parent, subKey);
  if (!found) return;
  const { promptModal } = await import('/components/modal.js');
  const current = m._labelResolver(found.sub);
  const newName = await promptModal(t('category.renamePrompt'), current);
  if (!newName || newName === current) return;
  try {
    await api.put(
      `${m._basePath}/${encodeURIComponent(parent)}/subcategories/${encodeURIComponent(subKey)}`,
      { name: newName }
    );
    await m._fetch();
    m._renderSublist(parent);
    window.yuvomi?.showToast(t('category.renamed'), 'success');
    m._notifyChanged();
  } catch (err) {
    m._fail(err as CategoryError);
  }
}

export async function deleteSub(m: CategoryManagerElement, parent: string, subKey: string): Promise<void> {
  const found = m._findSub(parent, subKey);
  if (!found) return;
  const { confirmOverModal } = await import('/components/modal.js');
  const confirmed = await confirmOverModal(
    t('category.deleteSubConfirm', { name: m._labelResolver(found.sub) }),
    { danger: true, confirmLabel: t('common.delete'), detail: t(m._subDeleteDetailKey) }
  );
  if (!confirmed) return;
  try {
    await api.delete(
      `${m._basePath}/${encodeURIComponent(parent)}/subcategories/${encodeURIComponent(subKey)}`
    );
    await m._fetch();
    m._renderSublist(parent);
    window.yuvomi?.showToast(t('category.deleted'), 'default');
    m._notifyChanged();
  } catch (err) {
    m._fail(err as CategoryError);
  }
}
