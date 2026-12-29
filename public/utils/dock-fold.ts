/**
 * Buttons of a docked header that no longer fit move into its menu.
 */

/**
 * Das Werkzeugmenue der Bar-Zeile (`pageToolsMenuHtml`, Kennklasse
 * `page-tools-btn`) - das „..." , in das angedockt gefaltet wird. Ohne es
 * faltet nichts: eine Kontrolle, die verschwindet, ohne irgendwo
 * wiederzukommen, waere eine gestrichene Funktion.
 */
export function dockFoldMenu(actions: Element | null | undefined): { trigger: HTMLElement; panel: Element } | null {
  const trigger = actions?.querySelector?.<HTMLElement>(':scope > .page-tools-btn[popovertarget]');
  if (!trigger) return null;
  const id = trigger.getAttribute('popovertarget');
  const panel = [...actions!.children].find((el) => el.id === id) ?? document.getElementById(id!);
  return panel ? { trigger, panel } : null;
}

/**
 * Was angedockt falten darf: jedes sichtbare Kind der Aktionen, das ein Knopf
 * ist oder Knoepfe traegt (Segment, Filter), ausser dem Menue selbst und der
 * Suche. `data-dock-keep` nimmt eine Kontrolle heraus, die stehen bleiben muss.
 */
export function dockFoldables(actions: Element | null | undefined): Element[] {
  const menu = dockFoldMenu(actions);
  return [...(actions?.children ?? [])].filter((el) => el !== menu?.trigger
    && el !== menu?.panel
    && !el.matches('.popover-menu, .page-search, [data-dock-keep]')
    && el.getClientRects().length > 0
    && (el.matches('button') || Boolean(el.querySelector('button'))));
}

/**
 * A folded filter button takes its count along (#1503): active filters stay
 * visible on the "..." it folded into. The number is only drawn while docked
 * (head-mobile.css), the description reads the name of the button itself.
 */
export function syncDockFoldCount(trigger: HTMLElement | null | undefined, folded: Element[]): void {
  if (!trigger) return;
  const source = folded.find((el) => el.matches('.page-filter-btn--active'));
  const count = source?.querySelector('.page-filter-btn__count')?.textContent?.trim() ?? '';
  let badge = trigger.querySelector<HTMLElement>('.page-tools-btn__fold-count');
  if (!count) {
    if (badge) {
      badge.remove();
      trigger.removeAttribute('aria-describedby');
    }
    return;
  }
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'page-filter-btn__count page-tools-btn__fold-count';
    badge.setAttribute('aria-hidden', 'true');
    trigger.append(badge);
  }
  // Only on a change: the observer of the head watches this subtree.
  if (badge.textContent !== count) badge.textContent = count;
  if (source!.id && trigger.getAttribute('aria-describedby') !== source!.id) trigger.setAttribute('aria-describedby', source!.id);
}

function dockFoldLabel(btn: Element): string {
  return (btn.getAttribute('aria-label') || btn.getAttribute('title') || btn.textContent || '')
    .replace(/\s+/g, ' ').trim();
}

export function clearDockFoldItems(panel: Element, trigger: HTMLElement | null = null): void {
  // DER FOKUS GEHT VOR DEM ABBAU ZUM AUSLOESER. Das Menue schliesst, sobald
  // ein Eintrag gewaehlt ist, und der Stellvertreter faellt hier aus dem DOM,
  // BEVOR die Popover-API den Fokus zurueckgibt - sie gibt ihn nur zurueck,
  // solange er noch im Panel steht. Ohne diesen Schritt landete er nach
  // "Heute" auf dem Dokument (R17 Schritt 5, Kalender; genauso bei der
  // Faltung der Aufgaben). Oeffnet das Original danach selbst etwas (Suche,
  // Filter), nimmt es den Fokus wie immer mit.
  const active = document.activeElement;
  if (trigger && active?.parentElement === panel && active.classList?.contains('page-toolbar__fold-item')) {
    trigger.focus?.({ preventScroll: true });
  }
  panel.querySelectorAll(':scope > .page-toolbar__fold-item').forEach((el) => el.remove());
}

/**
 * Baut die Stellvertreter der gefalteten Kontrollen oben ins Menue. Ein
 * Eintrag KLICKT das Original - kein zweiter Weg zur selben Aktion, der
 * auseinanderlaufen koennte. Ein Segment (Knoepfe mit `aria-pressed`, Radio,
 * Tab) wird eine Einfachauswahl (`menuitemradio`), wie die Ansichtswahl im
 * Kalender-Werkzeugmenue.
 */
export function fillDockFoldItems(panel: Element, controls: Element[]): void {
  const items: HTMLButtonElement[] = [];
  for (const control of controls) {
    const single = control.matches('button');
    const buttons = single ? [control as HTMLButtonElement] : [...control.querySelectorAll('button')];
    const choice = !single && buttons.some((b) => b.hasAttribute('aria-pressed')
      || ['radio', 'tab', 'menuitemradio'].includes(b.getAttribute('role')!));
    for (const btn of buttons) {
      // `inert` wie `disabled`: ein Reset, der gerade nichts zuruecksetzt
      // ("Heute" im laufenden Zeitraum), ist kein Eintrag.
      if (btn.disabled || btn.inert || !dockFoldLabel(btn)) continue;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'popover-menu__item page-toolbar__fold-item';
      const on = ['aria-pressed', 'aria-checked', 'aria-selected'].some((a) => btn.getAttribute(a) === 'true');
      item.setAttribute('role', choice ? 'menuitemradio' : 'menuitem');
      if (choice) item.setAttribute('aria-checked', String(on));
      // Ein Knopf, der nur Text traegt ("Heute"), nennt sein Zeichen selbst
      // (`data-fold-icon`, Lucide-Name in PascalCase) - sonst stuende er im
      // Menue als einziger ohne Zeichen und um dessen Breite versetzt.
      const named = btn.dataset?.foldIcon ? window.lucide?.icons?.[btn.dataset.foldIcon] : null;
      const glyph = btn.querySelector('svg')?.cloneNode(true)
        ?? (named ? window.lucide.createElement(named) : null);
      if (glyph) {
        glyph.setAttribute('class', 'icon-md');
        glyph.setAttribute('aria-hidden', 'true');
        item.append(glyph);
      }
      const label = document.createElement('span');
      label.textContent = dockFoldLabel(btn);
      item.append(label);
      const check = choice && on && window.lucide?.icons?.Check
        ? window.lucide.createElement(window.lucide.icons.Check) : null;
      if (check) {
        check.setAttribute('class', 'icon-md popover-menu__item-trail popover-menu__item-check');
        check.setAttribute('aria-hidden', 'true');
        item.append(check);
      }
      item.addEventListener('click', () => btn.click());
      items.push(item);
    }
  }
  if (!items.length) return;
  const sep = document.createElement('div');
  sep.className = 'popover-menu__separator page-toolbar__fold-item';
  sep.setAttribute('role', 'separator');
  panel.prepend(...items, sep);
}
