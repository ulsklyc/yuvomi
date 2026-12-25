/**
 * Module: category manager - the order of its rows (phase 4, R3)
 * Purpose: dragging (SortableJS), the arrow keys at the handle and up/down in the menu end in
 *          one way to the server per level; a refused drag puts the rows back, a move by key or
 *          menu keeps the focus on its row and is announced.
 * Dependencies: /api.js, /i18n.js, /utils/sortable.ts.
 */
import { api } from '/api.js';
import { t } from '/i18n.js';
import { makeSortable } from '/utils/sortable.ts';
import type { CategoryManagerElement } from './index.ts';
import type { AddInputSnapshot, CategoryError, CategoryItem, SortableEndEvent, SortableInstance, SortableOptions } from './types.ts';

/* Drag ist nie der einzige Weg: die Pfeiltasten am Griff (`_onKeydown`) und
 * Auf/Ab im Mehr-Menue bleiben der tastatur- und schalterbedienbare
 * Reorder-Pfad und rufen denselben persistOrder/persistSubOrder-Handler
 * wie das Drag-Ende auf.
 *
 * Scope-fähig: `root` ist beim Voll-Render der Groups-Container, beim
 * Teil-Render nur die neu gebaute Gruppen-Sektion bzw. Parent-Zeile — so
 * werden ausschließlich die Listen des neu gezeichneten Ausschnitts verdrahtet. */
export function wireSortableIn(m: CategoryManagerElement, root: Element): void {
  root.querySelectorAll<HTMLElement>('.cat-list').forEach((listEl) => {
    const groupKey = listEl.closest<HTMLElement>('.cat-group')?.dataset.group ?? '';
    makeSortable(listEl, {
      handle: '.cat-row__handle',
      onEnd: (evt: SortableEndEvent) => {
        const movedKey = evt.item?.dataset.key;
        const orderedKeys = Array.from(listEl.children as HTMLCollectionOf<HTMLElement>).map((el) => el.dataset.key);
        // Nur der Drag-Pfad hat das DOM schon optimistisch umgestellt (SortableJS
        // verschiebt vor dem PATCH); ein Fehler braucht daher hier einen
        // Rollback-Render. Der Button-Pfad (moveCategory) mutiert das DOM nie vorab.
        // Speichert gerade ein anderer Zug, wird dieser sofort zurueckgenommen.
        if (m._reorderBusy) { m._renderGroup(groupKey); return; }
        persistOrder(m, groupKey, orderedKeys, movedKey, { rollbackRender: true });
      },
    } as SortableOptions).then((instance) => trackSortable(m, instance as SortableInstance | null, listEl)).catch((err) => warnDragUnavailable(m, err));
  });
  if (!m._supportsSub) return;
  root.querySelectorAll<HTMLElement>('.cat-sublist').forEach((subListEl) => {
    const parentKey = subListEl.dataset.parent as string;
    makeSortable(subListEl, {
      handle: '.cat-subrow__handle',
      draggable: '.cat-subrow',
      onEnd: (evt: SortableEndEvent) => {
        const movedSubKey = evt.item?.dataset.subkey;
        const orderedSubKeys = Array.from(subListEl.children as HTMLCollectionOf<HTMLElement>)
          .filter((el) => el.matches('.cat-subrow'))
          .map((el) => el.dataset.subkey);
        if (m._reorderBusy) { m._renderSublist(parentKey); return; }
        persistSubOrder(m, parentKey, orderedSubKeys, movedSubKey, { rollbackRender: true });
      },
    } as SortableOptions).then((instance) => trackSortable(m, instance as SortableInstance | null, subListEl)).catch((err) => warnDragUnavailable(m, err));
  });
}

// Instanzen einer inzwischen überholten _render()-Runde (Element schon aus
// dem DOM entfernt, bevor der lazy SortableJS-Import fertig war) sofort
// wieder freigeben statt sie in _sortables mitzuführen.
function trackSortable(m: CategoryManagerElement, instance: SortableInstance | null, el: Element): void {
  if (!instance) return;
  if (el.isConnected) m._sortables.push(instance);
  else instance.destroy();
}

export function destroySortables(m: CategoryManagerElement): void {
  m._sortables.forEach((s) => s?.destroy?.());
  m._sortables = [];
}

// Nur die Sortable-Instanzen freigeben, deren Liste (s.el) innerhalb von
// `container` liegt — für Teil-Render, der andere Listen unangetastet lässt.
// Vor dem DOM-Austausch aufrufen, solange s.el noch Nachfahre von container ist.
export function destroySortablesIn(m: CategoryManagerElement, container: Element): void {
  m._sortables = m._sortables.filter((s) => {
    if (s?.el && container.contains(s.el)) { s.destroy?.(); return false; }
    return true;
  });
}

// Nach einem erfolgreichen Button-Reorder den Fokus auf der bewegten Zeile
// halten: der Teil-Render hat den geklickten Auf/Ab-Button neu gebaut, sonst
// fiele der Fokus auf <body>. Bevorzugt die gedrückte Richtung; ist dieser
// Button am Listenrand nun deaktiviert, auf die Gegenrichtung ausweichen,
// sonst auf den Umbenennen-Button (letzter Rückfall, nie <body>). Nur der
// Button-Pfad ruft das auf — der Drag-Pfad übergibt bewusst keine Fokus-Absicht.
function restoreReorderFocus(m: CategoryManagerElement, rowSelector: string, dir: string | null, prefix = '', { fromHandle = false }: { fromHandle?: boolean } = {}): void {
  const row = m._groupsEl?.querySelector<HTMLElement>(rowSelector);
  if (!row) return;
  const pick = (action: string) => {
    const el = row.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
    return el && !el.disabled ? el : null;
  };
  // Seit R19 stehen Auf/Ab im Mehr-Menue der Zeile, das nach der Wahl zu
  // ist: der Fokus geht an dessen Knopf (die bewegte Zeile), nie auf <body>.
  const own = (el: Element | null | undefined) => el?.closest('.cat-row, .cat-subrow') === row;
  // Kam der Schritt vom Griff (Pfeiltaste), bleibt der Fokus auf dem Griff:
  // so laesst sich eine Zeile mit wiederholtem Druck weiterschieben. Die
  // Herkunft reist MIT DEM VORGANG (Codex an #2177): ein geteilter Merker
  // wurde von der ersten Antwort verbraucht, wenn eine zweite Pfeiltaste
  // waehrend der laufenden Anfrage kam, und die zweite fiel auf Mehr.
  const handle = fromHandle
    ? [...row.querySelectorAll<HTMLElement>('[data-reorder-handle]')].find(own)
    : null;
  const more = [...row.querySelectorAll<HTMLElement>('.row-action--more')].find(own);
  const opposite = dir === 'down' ? 'up' : 'down';
  const target = handle
    || more
    || pick(`${prefix}${dir}`)
    || pick(`${prefix}${opposite}`)
    || row.querySelector<HTMLElement>(`[data-action="${prefix}rename"]`);
  target?.focus();
}

// Einmalig warnen, wenn der lazy SortableJS-Import scheitert (statt bei jedem
// Render still zu schlucken): Drag bleibt unverfügbar, die Auf/Ab-Buttons
// funktionieren unbeeinflusst weiter. Diagnose-Log, kein Nutzer-Toast.
export function warnDragUnavailable(m: CategoryManagerElement, err: unknown): void {
  if (m._dragWarned) return;
  m._dragWarned = true;
  console.warn('[yuvomi-category-manager] Drag-and-Drop nicht verfügbar (SortableJS-Import fehlgeschlagen); Auf/Ab-Buttons bleiben nutzbar.', err);
}

// Ungespeicherten Text in offenen „Kategorie hinzufügen"-Feldern über einen
// (Rollback-)Rebuild retten: der Teil-Render verwirft die Formulare des neu
// gebauten Ausschnitts, also die Werte vorher pro Gruppe/Elternschlüssel
// einsammeln und danach zurückschreiben (nicht neu gebaute Felder bleiben
// unberührt, das Zurückschreiben ist für sie ein No-op).
function snapshotAddInputs(m: CategoryManagerElement): AddInputSnapshot[] {
  const snapshot: AddInputSnapshot[] = [];
  m._groupsEl?.querySelectorAll<HTMLElement>('.cat-add-form, .cat-subadd-form').forEach((form) => {
    const input = form.querySelector<HTMLInputElement>('input');
    if (input?.value) {
      snapshot.push({
        isSub: form.classList.contains('cat-subadd-form'),
        match: form.dataset.parent ?? form.dataset.group ?? '',
        value: input.value,
      });
    }
  });
  return snapshot;
}

function restoreAddInputs(m: CategoryManagerElement, snapshot: AddInputSnapshot[]): void {
  if (!snapshot?.length) return;
  snapshot.forEach(({ isSub, match, value }) => {
    const sel = isSub
      ? `.cat-subadd-form[data-parent="${CSS.escape(match)}"]`
      : `.cat-add-form[data-group="${CSS.escape(match)}"]`;
    const input = m._groupsEl?.querySelector(sel)?.querySelector<HTMLInputElement>('input');
    if (input) input.value = value;
  });
}

export async function moveCategory(m: CategoryManagerElement, key: string, delta: number, { fromHandle = false }: { fromHandle?: boolean } = {}): Promise<void> {
  // EIN ZUG ZUR ZEIT (Codex an #2177): ein zweiter Schritt, waehrend der
  // erste noch speichert, rechnete auf einem Stand, den der Server noch
  // nicht bestaetigt hat - scheitert der erste, stuende eine Folge da, die
  // es nirgends gibt. Der Schritt entfaellt; der naechste Druck nach der
  // Antwort zaehlt wieder.
  if (m._reorderBusy) return;
  const cat = m._cats.find((c) => m._keyOf(c) === key);
  if (!cat) return;
  const groupKey = m._groupOf(cat);
  // Auf einer Kopie arbeiten: _inGroup('') liefert bei gruppenlosen Modulen
  // (z. B. Kontakte) die LIVE-_cats-Referenz zurück. Ein In-place-Swap
  // würde den State schon vor der Persistenz optimistisch umstellen — bei einem
  // fehlgeschlagenen Reorder (Button-Pfad rendert dann bewusst nicht) bliebe
  // _cats in der ungespeicherten Reihenfolge zurück und der nächste
  // _render() zeigte sie an. Nur die berechnete Schlüsselliste zählt hier.
  const group = m._inGroup(groupKey).slice();
  const idx = group.findIndex((c) => m._keyOf(c) === key);
  const nextIdx = idx + delta;
  if (idx < 0 || nextIdx < 0 || nextIdx >= group.length) return;
  [group[idx], group[nextIdx]] = [group[nextIdx], group[idx]];
  // Fokus-Absicht mitgeben: nur der Button-Pfad (nicht Drag) soll den Fokus
  // nach dem Teil-Render auf der bewegten Zeile halten.
  await persistOrder(m, groupKey, group.map((c) => m._keyOf(c)), key, {
    focusKey: key,
    focusDir: delta > 0 ? 'down' : 'up',
    fromHandle,
  });
}

// Gemeinsamer Persistenz-Pfad für Auf/Ab-Buttons UND Drag-Ende (wireSortableIn):
// beide berechnen nur die neue Reihenfolge, dieser Handler übernimmt PATCH +
// Refresh + Ansage. Bei Erfolg ersetzt die volle Server-Liste (contacts/tasks/
// shopping liefern sie im PATCH bereits mit) den State direkt; nur Antworten
// ohne Liste (budget: {data:true}) holen den Stand per zusätzlichem GET nach.
// Bei Fehlern rollt NUR der Drag-Pfad zurück (rollbackRender): SortableJS hat
// das DOM schon optimistisch umgestellt, ein Rebuild aus dem unveränderten
// State stellt die servergültige Reihenfolge wieder her. Der Button-Pfad
// rendert bewusst NICHT (sonst Fokusverlust auf dem gerade geklickten Auf/Ab-
// Button und Verlust ungespeicherten Texts in offenen Add-Feldern).
export async function persistOrder(m: CategoryManagerElement, groupKey: string, orderedKeys: Array<string | undefined>, movedKey: string | undefined, { rollbackRender = false, focusKey = null, focusDir = null, fromHandle = false }: { rollbackRender?: boolean; focusKey?: string | null; focusDir?: string | null; fromHandle?: boolean } = {}): Promise<void> {
  m._reorderBusy = true;
  try {
    // Drag- und Button-Pfad laufen beide hier durch: die Schluessel sind Text
    // (dataset.key, _keyOf), eine id-gefuehrte Route bekommt Zahlen (#2810).
    const body: Record<string, unknown> = { order: m._numericKeys ? orderedKeys.map(Number) : orderedKeys };
    if (groupKey) body[m._groupField] = groupKey;
    const res = await api.patch(`${m._basePath}/reorder`, body);
    if (Array.isArray(res?.data)) m._cats = res.data;
    else await m._fetch();
    m._renderGroup(groupKey);
    if (focusKey) restoreReorderFocus(m, `.cat-row[data-key="${CSS.escape(focusKey)}"]`, focusDir, '', { fromHandle });
    if (movedKey) announceMove(m, movedKey, { groupKey });
    m._notifyChanged();
  } catch (err) {
    m._fail(err as CategoryError);
    if (rollbackRender) {
      const inputs = snapshotAddInputs(m);
      m._renderGroup(groupKey);
      restoreAddInputs(m, inputs);
    }
  } finally {
    m._reorderBusy = false;
  }
}

// Position/Gesamtzahl NACH dem Refresh aus dem frischen State neu bestimmen
// (nicht aus dem vor dem await berechneten orderedKeys-Array): bei einer
// nebenläufigen Änderung könnte die lokal berechnete Liste sonst von der
// tatsächlich gerenderten abweichen.
function announceMove(m: CategoryManagerElement, key: string, { groupKey = null, parentKey = null }: { groupKey?: string | null; parentKey?: string | null } = {}): void {
  let list: CategoryItem[];
  let cat: CategoryItem | undefined;
  if (parentKey != null) {
    const found = m._findSub(parentKey, key);
    if (!found) return;
    cat = found.sub;
    list = found.cat.subcategories || [];
  } else {
    list = m._inGroup(groupKey);
    cat = list.find((c) => m._keyOf(c) === key);
  }
  const idx = list.findIndex((c) => m._keyOf(c) === key);
  if (idx < 0) return;
  m._announce(t('category.reorderAnnounce', {
    name: cat ? m._labelResolver(cat) : '',
    position: idx + 1,
    total: list.length,
  }));
}

export async function moveSub(m: CategoryManagerElement, parent: string, subKey: string, delta: number, { fromHandle = false }: { fromHandle?: boolean } = {}): Promise<void> {
  if (m._reorderBusy) return;
  const cat = m._cats.find((c) => m._keyOf(c) === parent);
  if (!cat) return;
  const subs = (cat.subcategories || []).slice();
  const idx = subs.findIndex((s) => m._keyOf(s) === subKey);
  const nextIdx = idx + delta;
  if (idx < 0 || nextIdx < 0 || nextIdx >= subs.length) return;
  [subs[idx], subs[nextIdx]] = [subs[nextIdx], subs[idx]];
  await persistSubOrder(m, parent, subs.map((s) => m._keyOf(s)), subKey, {
    focusSubKey: subKey,
    focusDir: delta > 0 ? 'down' : 'up',
    fromHandle,
  });
}

// Sub-Pendant zu persistOrder, gleicher Vertrag (Auf/Ab-Buttons + Drag-Ende
// in wireSortableIn rufen beide diesen Handler mit der neuen Reihenfolge auf;
// nur der Drag-Pfad rollt bei Fehlern per rollbackRender zurück).
export async function persistSubOrder(m: CategoryManagerElement, parent: string, orderedSubKeys: Array<string | undefined>, movedSubKey: string | undefined, { rollbackRender = false, focusSubKey = null, focusDir = null, fromHandle = false }: { rollbackRender?: boolean; focusSubKey?: string | null; focusDir?: string | null; fromHandle?: boolean } = {}): Promise<void> {
  m._reorderBusy = true;
  try {
    const res = await api.patch(
      `${m._basePath}/${encodeURIComponent(parent)}/subcategories/reorder`,
      // Wie persistOrder: eine id-gefuehrte Route bekommt Zahlen (#2810).
      { order: m._numericKeys ? orderedSubKeys.map(Number) : orderedSubKeys }
    );
    if (Array.isArray(res?.data)) m._cats = res.data;
    else await m._fetch();
    m._renderSublist(parent);
    if (focusSubKey) restoreReorderFocus(m, `.cat-subrow[data-subkey="${CSS.escape(focusSubKey)}"]`, focusDir, 'sub-', { fromHandle });
    if (movedSubKey) announceMove(m, movedSubKey, { parentKey: parent });
    m._notifyChanged();
  } catch (err) {
    m._fail(err as CategoryError);
    if (rollbackRender) {
      const inputs = snapshotAddInputs(m);
      m._renderSublist(parent);
      restoreAddInputs(m, inputs);
    }
  } finally {
    m._reorderBusy = false;
  }
}
