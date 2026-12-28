/**
 * Geteiltes Überlaufmenü über die native Popover-API.
 *
 * WARUM GETEILT: Der Kopf der Einkaufsliste trug mobil fünf Bedienelemente in
 * 173px Höhe, drei davon unbeschriftete Icons - darunter „Liste löschen" für die
 * Liste des ganzen Haushalts (Critique 2026-07-30). Ein Überlaufmenü löst beides
 * auf einmal: eine Zeile Chrome statt drei, und jeder Eintrag trägt sein Label.
 *
 * WARUM HIER UND NICHT IN shopping.js: Kontakte und Dokumente
 * (`.documents-context-menu`) hatten je eine private Kopie derselben Sache -
 * gleiche Popover-Mechanik, gleiche Positionierungsrechnung, gleiche
 * Eintrags-Geometrie, drei Klassennamen. Eine dritte Kopie in der Küche wäre
 * genau der Befund, den dieser Umbau abstellt („inkonsistentes
 * Komponenten-Vokabular"). Die Kontakte nutzen seit R16 (Re-Critique
 * 2026-09-28) dieses Menü, die Dokumente seit #1506 (`openPopoverMenu`).
 *
 * WARUM NATIVE POPOVER UND KEIN EIGENES OVERLAY: Top-Layer, Light-Dismiss (Klick
 * daneben) und Esc kommen vom Browser, inklusive Fokusrückgabe an den Trigger.
 * Ein Eigenbau müsste all das nachbauen - und der Focus-Trap des Modals in diesem
 * Repo ist der Beweis, wie viel daran hängt.
 *
 * WARUM DIE POSITION PER JS: `position: fixed` im Top-Layer kennt den Trigger
 * nicht. CSS-Anchor-Positioning (`anchor-name`/`position-anchor`) wäre der
 * richtige Weg, ist aber in Safari noch nicht überall da - und dieses Projekt
 * hat mit WebKit schon zwei Layout-Bugs bezahlt (siehe overflow:clip in
 * shopping.css). Die Rechnung unten ist dieselbe wie in contacts.js.
 */

import { esc } from '/utils/html.ts';

type PopoverItemAttrs = Record<string, string | number | boolean | null | undefined>;
export type PopoverMenuItem = {
  action?: string;
  label?: string;
  icon?: string;
  id?: string | number | null;
  danger?: boolean;
  checked?: boolean;
  disabled?: boolean;
  attrs?: PopoverItemAttrs;
  separator?: boolean;
  group?: string;
  items?: PopoverMenuItem[];
};
type FoldSearchOptions = { input: string; label: string };
type FoldSearchItem = { action: string; label: string; icon: string; attrs: Record<string, string> };
type PopoverMenuOptions = {
  id: string;
  label: string;
  items?: PopoverMenuItem[];
  triggerClass?: string;
  icon?: string;
  defer?: boolean;
};
type PageToolsMenuOptions = {
  id: string;
  label: string;
  items?: PopoverMenuItem[];
  foldSearch?: FoldSearchOptions | null;
};
type MenuPoint = { x: number; y: number; above?: boolean };
type ActionTarget = Partial<EventTarget> & { closest?: (selector: string) => unknown };
type ClosestTarget = EventTarget & { closest: (selector: string) => HTMLElement | null };
type PopoverMenuRoot = {
  dataset: DOMStringMap | Record<string, string>;
  addEventListener: HTMLElement['addEventListener'];
};
type ToggleLikeEvent = Event & { newState: string };
type MenuArrowKey = 'ArrowDown' | 'ArrowUp' | 'Home' | 'End';

/**
 * Baut Trigger und Panel als HTML-String.
 *
 * Die Einträge tragen `data-action`, also genau die Attribute, die der
 * delegierte Klick-Handler der Seite schon kennt: das Menü braucht keine eigene
 * Verdrahtung, es ist eine zweite Darstellung derselben Aktionen.
 *
 * @param opts
 * @param opts.id             Eindeutige Panel-ID (popovertarget).
 * @param opts.label          Zugänglicher Name des Triggers.
 * @param opts.items
 *        `checked` macht aus dem Eintrag einen Schalter (`menuitemcheckbox`,
 *        Haken am Ende) - fuer Ansichts-Schalter wie „Verlauf zeigen", die im
 *        Werkzeugmenue stehen statt als loses Icon im Kopf. `{ separator: true }`
 *        trennt Gruppen (Ansicht | Verwalten | Destruktiv).
 * @param [opts.triggerClass] Zusätzliche Klassen für den Trigger.
 * @param [opts.icon]         Lucide-Name für den Trigger. Standard
 *        `ellipsis` - das Überlaufmenü, für das diese Datei gebaut wurde. Ein
 *        anderer Name ist für ein Menü gedacht, das nicht „mehr davon" heißt,
 *        sondern eine bestimmte Frage stellt (die Personenauswahl beim Abhaken,
 *        #1205); dort wäre das Auslassungszeichen eine Falschauskunft.
 * @returns
 */
/**
 * Weitere Attribute eines Eintrags (`data-from`, `data-loan-id` ...), escaped.
 * Ein Zeilenmenue ist eine zweite Darstellung der Knoepfe, die vorher in der
 * Zeile standen - der delegierte Handler liest dieselben Attribute am Eintrag,
 * die er am Knopf las. `role`, `class` und `data-action` gehoeren dem Menue.
 */
function itemAttrs(attrs: PopoverItemAttrs | null | undefined): string {
  if (!attrs) return '';
  return Object.entries(attrs)
    .filter(([name, value]) => value !== false && value != null && !/^(?:role|class|type|data-action)$/.test(name))
    .map(([name, value]) => (value === true ? ` ${esc(name)}` : ` ${esc(name)}="${esc(String(value))}"`))
    .join('');
}

/** Die Eintraege eines Panels - ein Bau fuer das feste (`popoverMenuHtml`) und das
 * erst beim Oeffnen gebaute Menue (`openPopoverMenu`). */
function menuEntriesHtml(id: string, items: PopoverMenuItem[]): string {
  const entry: (item: PopoverMenuItem, index: number) => string = (item, index) => {
    if (item.separator) return '\n    <div class="popover-menu__separator" role="separator"></div>';
    // EINE GRUPPE MIT NAMEN (Critique 2026-10-05, R16): `{ group, items }`.
    // Die Ueberschrift ist kein Eintrag - sie traegt die Eintragsklasse nicht
    // und faellt damit aus Pfeiltasten und Fokus -, die Gruppe verweist per
    // `aria-labelledby` auf sie (dasselbe Vokabular wie das Sortier-Menue der
    // Dokumente, layout.css `.popover-menu__group`).
    if (item.group) {
      const labelId = `${id}-group-${index}`;
      return `
    <div class="popover-menu__group" role="group" aria-labelledby="${esc(labelId)}">
      <div class="popover-menu__label" id="${esc(labelId)}">${esc(item.group)}</div>${(item.items ?? []).map(entry).join('')}
    </div>`;
    }
    const checkable = typeof item.checked === 'boolean';
    const role = checkable ? 'menuitemcheckbox' : 'menuitem';
    const checkedAttr = checkable ? ` aria-checked="${item.checked}"` : '';
    const trail = checkable
      ? `<i data-lucide="check" class="icon-md popover-menu__item-trail popover-menu__item-check${item.checked ? '' : ' popover-menu__item-check--hidden'}" aria-hidden="true"></i>`
      : '';
    return `
    <button type="button" role="${role}"${checkedAttr}${item.disabled ? ' disabled' : ''}
            class="popover-menu__item${item.danger ? ' popover-menu__item--danger' : ''}"
            data-action="${esc(item.action)}"${item.id == null ? '' : ` data-id="${esc(String(item.id))}"`}${itemAttrs(item.attrs)}>
      <i data-lucide="${esc(item.icon)}" class="icon-md" aria-hidden="true"></i>
      <span>${esc(item.label)}</span>${trail}
    </button>`;
  };
  return items.map(entry).join('');
}

// DER STANDARD-AUSLOESER IST DIE KOPF-ICON-HAUT (D1, Critique 2026-10-16):
// `btn--secondary btn--icon` wie Werkzeugmenue, Filter und Lupe daneben. Bis
// dahin stand hier `btn--ghost`, und die Entsorgung zeigte ihr „..." als
// graues Ghost-Icon neben beringten Knoepfen anderer Module - eine dritte
// Haut fuer denselben Kopfknopf. Zeilen- und Sonderknoepfe geben ihre Klasse
// ohnehin selbst mit (rowMenuHtml, Erledigt-von-Wahl).
/** @param options */
export function popoverMenuHtml({ id, label, items = [], triggerClass = 'btn btn--secondary btn--icon', icon = 'ellipsis', defer = false }: PopoverMenuOptions): string {
  const entries = menuEntriesHtml(id, items);

  return `
    <button type="button" class="${triggerClass} popover-menu__trigger"
            popovertarget="${esc(id)}" aria-haspopup="menu" aria-expanded="false"
            aria-label="${esc(label)}" title="${esc(label)}">
      <i data-lucide="${esc(icon)}" class="icon-md" aria-hidden="true"></i>
    </button>
    <div class="popover-menu" id="${esc(id)}" popover role="menu">${defer ? `<template ${DEFERRED_ATTR}>${entries}</template>` : entries}</div>`;
}

/**
 * EIN ZEILENMENUE ENTSTEHT ERST, WENN ES AUFGEHT (Critique R22, D22).
 *
 * Jede Aufgabe trug zwei Menues (Mehr, "Wer hat erledigt?") samt ihrer
 * Eintraege und Zeichen im Baum: 39 von 83 Knoten je Zeile, 161 Aufgaben
 * 13.700 Knoten, und jedes Zeichen darin ersetzte Lucide beim Seitenaufbau
 * einzeln - der Aufbau hielt die Seite bei 4x CPU ueber 300 ms am Stueck.
 * Geoeffnet wird davon fast nie eines.
 *
 * `defer: true` legt die Eintraege in ein `<template>` im Panel: der Parser
 * baut sie als losen Inhalt, der weder im Dokument steht noch Stil, Layout
 * oder Zeichen kostet. Das Panel selbst, sein Ausloeser mit `popovertarget`
 * und alle Attribute bleiben, wie sie sind - dieselbe Zeichenkette, dieselben
 * `data-action`s. `beforetoggle` haengt die Eintraege direkt vor dem Oeffnen
 * ein und zeichnet ihre Zeichen (`installPopoverMenus`); wer ein Menue vorher
 * lesen muss, ruft `expandPopoverMenu`.
 */
const DEFERRED_ATTR = 'data-popover-entries';

export function expandPopoverMenu(panel: HTMLElement | null | undefined): void {
  const tpl = panel?.querySelector?.<HTMLTemplateElement>(`:scope > template[${DEFERRED_ATTR}]`);
  if (!tpl) return;
  tpl.replaceWith(tpl.content);
  window.lucide?.createIcons?.({ el: panel });
}

/**
 * Das EINE Werkzeugmenue eines Modulkopfs (Kopfregel mobil, 2026-09-26).
 *
 * Zeile 1 eines Modulkopfs traegt Titel, Such-Icon und genau EINEN
 * „..."-Knopf; alles, was ein Modul verwaltet statt zeigt (Kategorien, Tags,
 * Lagerorte, Mehrfachauswahl, Import, Verlauf, „Plan zufaellig fuellen"),
 * steht darin als Eintrag mit Icon UND Text - nie als loses Icon daneben.
 * Vorbild ist das Kopf-Menue der Dokumente (`documents-tools-btn`).
 *
 * Der Trigger ist ein `.btn--secondary.btn--icon` wie dort, mit der
 * Kennklasse `page-tools-btn`: an ihr erkennt der Guard (test:mobile-chrome)
 * das Werkzeugmenue, und die Shell muss ihn nicht per Modulname suchen.
 * Verdrahtung wie jedes popover-menu: `installPopoverMenus(root)` einmal an
 * der Modulwurzel, die Klicks laufen ueber `data-action` in den delegierten
 * Handler der Seite. Einen Schalter (`checked`) zieht die Seite nach dem
 * Umlegen per `syncPopoverMenuItem()` nach, ohne das Menue neu zu bauen.
 *
 * @param opts
 * @param opts.id     Eindeutige Panel-ID, z.B. `tasks-tools-menu`.
 * @param opts.label  Zugaenglicher Name, meist t('common.moreActions').
 * @param opts.items  Eintraege wie bei popoverMenuHtml.
 * @param [opts.foldSearch]  Die Lupe faltet unter
 *   390px Modulbreite in dieses Menue (#2443, layout.css `.app-page--fold-head`).
 * @returns
 */
export function pageToolsMenuHtml({ id, label, items = [], foldSearch = null }: PageToolsMenuOptions): string {
  // EIN EINTRAG IST EIN KNOPF, KEIN MENUE (Critique 2026-10-05, R16; DESIGN.md
  // Kopfregel). Der Vorrat fuehrte "..." mit genau einem Eintrag ("Lagerorte
  // verwalten"): zwei Tipps und ein Auslassungszeichen fuer eine Handlung.
  // Ein Menue beginnt bei zwei Eintraegen; darunter steht die Handlung selbst
  // im Kopf - mit ihrem Icon, ihrem Namen als aria-label/title und demselben
  // `data-action`, auf das der delegierte Handler der Seite schon hoert. Ein
  // Schalter (`checked`) bleibt im Menue: sein Zustand braucht den Haken.
  const real = items.flatMap((item) => (item?.group ? item.items ?? [] : [item])).filter((item) => item && !item.separator);
  const fold = foldSearch ? foldSearchItem(foldSearch) : null;
  if (real.length === 1 && typeof real[0].checked !== 'boolean') {
    const [item] = real;
    // MIT FALTUNG STEHEN BEIDE WEGE IM MARKUP (#2443): ab 390px bleibt der Knopf
    // (siehe oben), darunter sind es mit der Lupe zwei Eintraege und damit ein
    // Menue. layout.css zeigt je Breite einen; derselbe `data-action` laeuft in
    // denselben Handler (`pageToolsActionEl` fragt beide Bauarten).
    const menu = fold ? popoverMenuHtml({
      id,
      label,
      items: [fold, ...items],
      triggerClass: 'btn btn--secondary btn--icon page-tools-btn page-tools-btn--fold-only',
      icon: 'ellipsis',
    }) : '';
    return `
    <button type="button" class="btn btn--secondary btn--icon page-tools-btn page-tools-btn--direct${fold ? ' page-tools-btn--wide-only' : ''}"
            data-action="${esc(item.action)}"${item.id == null ? '' : ` data-id="${esc(String(item.id))}"`}${item.disabled ? ' disabled' : ''}
            aria-label="${esc(item.label)}" title="${esc(item.label)}">
      <i data-lucide="${esc(item.icon)}" class="icon-md" aria-hidden="true"></i>
    </button>${menu}`;
  }
  return popoverMenuHtml({
    id,
    label,
    items: fold ? [fold, ...items] : items,
    triggerClass: 'btn btn--secondary btn--icon page-tools-btn',
    icon: 'ellipsis',
  });
}

/**
 * Der Menue-Eintrag der gefalteten Lupe (#2443). Er sucht nicht selbst: die
 * Suche bleibt das EINE Feld im Kopf, der Eintrag gibt ihm nur den Fokus
 * (`onItemClick`), und das Feld geht wie immer ueber `:focus-within` auf.
 *
 * @param opts  ID des Suchfelds und Name.
 * @returns Eintrag fuer `items`
 */
export function foldSearchItem({ input, label }: FoldSearchOptions): FoldSearchItem {
  return { action: 'fold-search', label, icon: 'search', attrs: { 'data-fold-search': input } };
}

/**
 * Das Werkzeug des Kopfs, auf das geklickt wurde - in BEIDEN Bauarten.
 *
 * `pageToolsMenuHtml` baut einen einzelnen Eintrag als direkten Knopf
 * (`.page-tools-btn--direct`) und erst ab zweien ein Menue
 * (`.popover-menu__item`). Ein Handler, der nur den Eintrag fragt, laesst den
 * Knopf stumm: so standen "Kategorien verwalten" (Notizen) und "Aus Kontakten
 * importieren" (Geburtstage) im Kopf und taten nichts. Wie viele Eintraege ein
 * Menue hat, weiss der Handler nicht - Rechte koennen es kuerzen -, also fragt
 * er immer beide.
 *
 * @param target  `event.target` des delegierten Klicks.
 * @param [action]          `data-action`; ohne ihn jedes Werkzeug.
 * @returns
 */
export function pageToolsActionEl(target: ActionTarget | null, action?: string): HTMLElement | null {
  if (typeof target?.closest !== 'function') return null;
  const attr = action ? `[data-action="${action}"]` : '[data-action]';
  return (target.closest(`.popover-menu__item${attr}, .page-tools-btn--direct${attr}`) as HTMLElement | null) ?? null;
}

/**
 * Zieht Haken und `aria-checked` eines Schalter-Eintrags nach.
 *
 * @param root
 * @param action   Der `data-action`-Wert des Eintrags.
 * @param checked
 */
export function syncPopoverMenuItem(root: ParentNode | null | undefined, action: string, checked: boolean): void {
  const item = root?.querySelector?.(`.popover-menu__item[data-action="${CSS.escape(action)}"]`);
  if (!item) return;
  item.setAttribute('aria-checked', String(Boolean(checked)));
  item.querySelector('.popover-menu__item-check')
    ?.classList.toggle('popover-menu__item-check--hidden', !checked);
}

/** Verhindert das Aufblitzen an der Standardposition, bevor die Rechnung greift. */
function onBeforeToggle(event: Event): void {
  const panel = event.target;
  if (!(panel instanceof HTMLElement) || !panel.matches('.popover-menu')) return;
  if ((event as ToggleLikeEvent).newState === 'open') { expandPopoverMenu(panel); panel.style.opacity = '0'; return; }
  // SCHLIESSEN: die Inline-Werte gehen JETZT, nicht erst im `toggle` danach.
  // Der Ausgang (layout.css: `overlay`/`display` diskret, Blende, Schrumpfen)
  // beginnt mit dem Schliessen; blieben Deckkraft und Groesse bis zum spaeter
  // zugestellten `toggle` inline stehen, liefe die Uhr des Ausgangs schon,
  // waehrend das Panel noch in voller Deckung stuende.
  panel.style.opacity = '';
  panel.style.transform = '';
}

/**
 * EIN KONTEXTMENUE GEHT AM ZEIGER AUF, NICHT AM AUSLOESER (R22 S9).
 *
 * Manche Menues haben keinen sichtbaren Ausloeser: die Personenauswahl der
 * Aufgabenzeile oeffnet per Rechtsklick und Long-Press, ihr Knopf steht
 * unsichtbar am Zeilenanfang (tasks.css). Rechtsbuendig an diesem Knopf
 * gerechnet hing das Menue am Laptop links neben der Zeile ueber der
 * Seitenleiste - 148px vom Rechtsklick entfernt, an keiner Stelle, die der
 * Nutzer angefasst hat. macOS und iOS oeffnen ein Kontextmenue dort, wo der
 * Finger oder Zeiger ist; dieser Weg tut dasselbe. Der Punkt gilt fuer genau
 * ein Oeffnen und faellt beim Schliessen weg - ein spaeterer Klick auf einen
 * sichtbaren Ausloeser rechnet wieder an dem.
 *
 * `above`: das Menue steht UEBER dem Punkt, solange dort Platz ist - fuer
 * einen Ausloeser im Fuss (Aufgabendetail: „Erledigt von ..." im Mehr-Menue),
 * wo unten nie Platz ist und ein nach unten gekipptes Menue den Fuss deckte.
 *
 * @param panel
 * @param [point] Position im Viewport.
 * @returns ob ein Panel da war.
 */
export function showPopoverMenuAt(panel: HTMLElement | null, point?: MenuPoint): boolean {
  if (!panel || typeof panel.showPopover !== 'function') return false;
  if (point && Number.isFinite(point.x) && Number.isFinite(point.y) && panel.dataset) {
    panel.dataset.anchorX = String(Math.round(point.x));
    panel.dataset.anchorY = String(Math.round(point.y));
    if (point.above) panel.dataset.anchorAbove = '';
    else delete panel.dataset.anchorAbove;
  }
  if (!panel.matches(':popover-open')) panel.showPopover();
  return true;
}

function anchorPointOf(panel: HTMLElement): MenuPoint | null {
  const x = Number(panel.dataset?.anchorX);
  const y = Number(panel.dataset?.anchorY);
  if (panel.dataset?.anchorX == null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y, above: panel.dataset.anchorAbove != null };
}

function dropAnchorPoint(panel: HTMLElement): void {
  if (!panel.dataset) return;
  delete panel.dataset.anchorX;
  delete panel.dataset.anchorY;
  delete panel.dataset.anchorAbove;
}

/** Der Ausloeser eines Menues, das `openPopoverMenu` gebaut hat: ohne `popovertarget`. */
const panelTriggers = new WeakMap<HTMLElement, HTMLElement>();

/**
 * Der Ausloeser eines Menues. EIN Menue darf ZWEI Ausloeser haben, von denen
 * je Breite einer steht (Aufteilung, R17: das Gruppen-Werkzeug im Gruppenkopf
 * am Desktop, in der Salden-Zeile am Telefon) - `popovertarget` erlaubt das,
 * und ids im Menue blieben so einmalig. Gemeint ist dann der SICHTBARE: am
 * ersten Treffer im Dokument richtete sich das Menue sonst an einem
 * verborgenen Knopf aus (Rechteck 0/0) und meldete dort seinen Zustand.
 */
function triggerOf(panel: HTMLElement): Element | null | undefined {
  const own = panelTriggers.get(panel);
  if (own) return own;
  const { id } = panel;
  const selector = `[popovertarget="${id}"]`;
  const all = typeof document.querySelectorAll === 'function' ? [...document.querySelectorAll(selector)] : [];
  if (all.length < 2) return all[0] ?? document.querySelector(selector);
  return all.find((el) => (typeof el.getClientRects === 'function' ? el.getClientRects().length > 0 : false)) ?? all[0];
}

/**
 * SCROLLT DER INHALT, SCHLIESST DAS MENUE (#2041).
 *
 * Das Panel steht `position: fixed` im Top-Layer und wird beim Oeffnen EINMAL
 * an den Ausloeser gerechnet. Scrollte danach die Liste (Mausrad, Trackpad,
 * Tastatur), blieb es stehen und zeigte auf eine fremde Zeile - in den
 * Kontakten wuchs der Abstand von 4 auf 124px, "Loeschen" stand unter dem
 * falschen Eintrag. Am Telefon schliesst der Tipp zum Scrollen das Menue per
 * Light-Dismiss; Mausrad und Trackpad tippen nicht.
 *
 * WARUM SCHLIESSEN STATT MITFUEHREN: iOS- und macOS-Menues schliessen, wenn
 * der Inhalt darunter scrollt. Mitfuehren per CSS-Anchor-Positioning ist nicht ueberall da
 * (siehe Kopf dieser Datei), und ein mitgefuehrtes Menue liefe mit seiner
 * Zeile aus dem Scrollport hinaus, ueber Kopf oder Tab-Leiste.
 *
 * WARUM DER AUSLOESER ENTSCHEIDET UND NICHT JEDES `scroll`: Ein langes Menue
 * scrollt in sich, eine Chip-Leiste daneben quer, ein Trackpad-Schwung rollt
 * mit Subpixeln aus - nichts davon trennt Menue und Zeile. Geschlossen wird,
 * sobald der Ausloeser sich bewegt hat. Capture am Dokument, weil `scroll`
 * nicht aufsteigt: so erreicht auch der Scrollport eines Blatts den Handler.
 * Die Fokusrueckgabe an den Ausloeser macht `hidePopover()` selbst.
 */
const scrollWatchers = new WeakMap<HTMLElement, () => void>();
const SCROLL_TOLERANCE_PX = 2;

function watchScroll(panel: HTMLElement, trigger: Element | null | undefined): void {
  unwatchScroll(panel);
  if (!trigger || typeof document.addEventListener !== 'function') return;
  const start = trigger.getBoundingClientRect();
  const onScroll = () => {
    // Ein Re-Render nimmt das offene Panel aus dem DOM, und der Browser
    // schliesst es dabei ohne `toggle` - dann raeumt der naechste Scroll ab.
    if (panel.isConnected === false) { unwatchScroll(panel); return; }
    const now = trigger.getBoundingClientRect();
    if (Math.abs(now.top - start.top) < SCROLL_TOLERANCE_PX
      && Math.abs(now.left - start.left) < SCROLL_TOLERANCE_PX) return;
    unwatchScroll(panel);
    try { panel.hidePopover?.(); } catch { /* war schon zu */ }
  };
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });
  scrollWatchers.set(panel, onScroll);
}

function unwatchScroll(panel: HTMLElement): void {
  const onScroll = scrollWatchers.get(panel);
  if (!onScroll) return;
  scrollWatchers.delete(panel);
  if (typeof document.removeEventListener === 'function') {
    document.removeEventListener('scroll', onScroll, { capture: true });
  }
}

function onToggle(event: Event): void {
  const panel = event.target;
  if (!(panel instanceof HTMLElement) || !panel.matches('.popover-menu')) return;

  // `aria-expanded` gehoert dem Trigger, und die Popover-API pflegt es nicht:
  // sie kennt nur `popovertarget`, kein ARIA. Ohne diese Zeile meldet der
  // Screenreader ein Menue, das nie aufgeht.
  // ALLE Ausloeser zuruecksetzen, nur der sichtbare meldet "offen": wechselt
  // die Breite bei offenem Menue, ist beim Schliessen ein ANDERER sichtbar als
  // beim Oeffnen - der erste bliebe sonst auf "true" stehen und meldete nach
  // dem Zurueckwechseln ein geschlossenes Menue als offen.
  const trigger = triggerOf(panel);
  if (typeof document.querySelectorAll === 'function') {
    for (const el of document.querySelectorAll(`[popovertarget="${panel.id}"]`)) el.setAttribute('aria-expanded', 'false');
  }
  trigger?.setAttribute('aria-expanded', String((event as ToggleLikeEvent).newState === 'open'));

  if ((event as ToggleLikeEvent).newState !== 'open') {
    unwatchScroll(panel);
    dropAnchorPoint(panel);
    panel.style.opacity = '';
    panel.style.transform = '';
    return;
  }

  const point = anchorPointOf(panel);
  if (point) {
    const width = panel.offsetWidth || 200;
    const height = panel.offsetHeight || 48;
    // Die linke obere Ecke am Zeiger; reicht der Platz rechts oder unten
    // nicht, kippt das Menue auf die andere Seite des Punkts - wie das
    // Kontextmenue des Systems.
    const flipX = point.x + width > window.innerWidth - 8;
    const flipY = point.above ? point.y - height >= 8 : point.y + height > window.innerHeight - 8;
    const left = Math.min(Math.max(8, flipX ? point.x - width : point.x), window.innerWidth - width - 8);
    const top = Math.max(8, flipY ? point.y - height : point.y);
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    panel.style.transformOrigin = `${flipY ? 'bottom' : 'top'} ${flipX ? 'right' : 'left'}`;
  } else if (trigger) {
    const rect = trigger.getBoundingClientRect();
    const width = panel.offsetWidth || 200;
    const height = panel.offsetHeight || 48;
    const gap = 4;
    // `data-placement="top-start"`: ueber dem Trigger, an seiner LINKEN Kante.
    // Fuer einen Ausloeser am Fuss einer linken Leiste (Konto-Menue der
    // Seitenleiste) - rechtsbuendig haenge das Menue sonst halb ueber dem
    // Inhalt daneben, und nach unten ist dort nie Platz.
    const topStart = panel.dataset?.placement === 'top-start';
    // Rechtskante am Trigger, aber niemals außerhalb des Viewports.
    const left = Math.min(Math.max(8, topStart ? rect.left : rect.right - width), window.innerWidth - width - 8);
    let top = topStart ? rect.top - height - gap : rect.bottom + gap;
    // Nach oben kippen, wenn unten kein Platz ist - der Kopf der Einkaufsliste
    // sitzt oben, das Zeilenmenü kann überall stehen. Die obere Variante kippt
    // umgekehrt nach unten, wenn ueber ihr kein Platz ist.
    if (topStart && top < 8) top = rect.bottom + gap;
    else if (!topStart && top + height > window.innerHeight - 8) top = rect.top - height - gap;
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(Math.max(8, top))}px`;
    // DAS MENUE WAECHST VOM AUSLOESER AUS (R14, A1 P3-4): der Ursprung der
    // Skalierung ist die Ecke, die am Ausloeser liegt - oben, wenn es darunter
    // steht, unten, wenn es darueber steht; rechts beim rechtsbuendigen, links
    // bei `top-start`. Nur diese Rechnung kennt die Ecke (layout.css `.popover-menu`).
    const above = top < rect.top;
    panel.style.transformOrigin = `${above ? 'bottom' : 'top'} ${topStart ? 'left' : 'right'}`;
  }
  panel.style.opacity = '1';
  panel.style.transform = 'none';
  watchScroll(panel, trigger);

  // DER FOKUS ZIEHT MIT INS MENUE. `role="menu"` sagt der assistiven Technik
  // eine Menue-Bedienung zu, und die Popover-API haelt davon nichts: sie
  // oeffnet das Panel im Top-Layer und laesst den Fokus am Trigger stehen. Wer
  // per Tastatur oeffnet, stuende sonst vor einer Liste, die er nur mit Tab
  // erreicht - und in einem Menue fuehrt Tab hinaus, nicht hindurch.
  const items = itemsOf(panel);
  if (!items.length) return;
  // Nur eine EINFACHAUSWAHL zieht den Fokus auf ihren gewaehlten Eintrag -
  // bei Schaltern (menuitemcheckbox) waere der erste angehakte eine
  // zufaellige Stelle mitten im Menue.
  const checked = items.findIndex((item) => item.getAttribute('role') !== 'menuitemcheckbox'
    && item.getAttribute('aria-checked') === 'true');
  focusItem(items, checked === -1 ? 0 : checked);
}

/**
 * Die bedienbaren Eintraege eines Panels in DOM-Reihenfolge - nur die, die
 * GERENDERT sind (Review zu #1475). Ein Modul darf einen Eintrag per CSS
 * ausblenden, der unter einer Breite nichts bewirkt (Mahlzeiten: der
 * Rezeptspalten-Schalter unter 1024px, meals.css). Im DOM steht er weiter,
 * und als Ziel von End/ArrowUp nahm er den Fokus nicht an - die Tastatur hing
 * am Menueende. Die Frage gehoert hierher und nicht in jedes Modul: welche
 * Regel einen Eintrag verbirgt, weiss nur das Rendering.
 */
function itemsOf(panel: Element): HTMLElement[] {
  return [...panel.querySelectorAll<HTMLElement>('.popover-menu__item:not([disabled])')].filter(isRendered);
}

function isRendered(item: HTMLElement): boolean {
  if (typeof item.checkVisibility === 'function') return item.checkVisibility();
  if (typeof item.getClientRects === 'function') return item.getClientRects().length > 0;
  return true;
}

/**
 * Roving Tabindex: im Menue fuehren die Pfeiltasten, Tab fuehrt hinaus.
 *
 * Ohne das traegt jeder Eintrag seinen Button-Standard `tabindex=0`, und ein
 * Sechs-Personen-Menue kostet sechs Tabs zum Verlassen - das Gegenteil dessen,
 * was `role="menu"` ankuendigt.
 */
function focusItem(items: HTMLElement[], index: number): void {
  const target = items[(index + items.length) % items.length];
  for (const item of items) item.tabIndex = item === target ? 0 : -1;
  target.focus();
}

/**
 * Pfeiltasten, Home und End - die Menue-Bedienung aus der ARIA-Praxis.
 *
 * WARUM HIER UND NICHT JE SEITE: Der Personen-Umschalter der Gesundheit war
 * bis 2026-08-31 ein `role="tablist"` und bekam seine Pfeiltasten von
 * `wireTablistKeys`. Als Menue erbte er die Rollen - aber keine Bedienung, und
 * das fiel erst im Review auf. Rezepte-Quellenfilter und Einkaufs-Ueberlaufmenue
 * hatten dieselbe Luecke laenger. Ein geteiltes Vokabular, das nur das Aussehen
 * teilt, verteilt den Fehler, statt ihn zu loesen.
 */
function onKeydown(event: Event): void {
  const panel = (event.target as ClosestTarget | null)?.closest?.('.popover-menu');
  if (!panel) return;
  const items = itemsOf(panel);
  if (!items.length) return;

  const current = items.indexOf((event.target as ClosestTarget).closest('.popover-menu__item') as HTMLElement);
  const next: number | undefined = {
    ArrowDown: current + 1,
    ArrowUp: current === -1 ? items.length - 1 : current - 1,
    Home: 0,
    End: items.length - 1,
  }[(event as KeyboardEvent).key as MenuArrowKey];
  if (next === undefined) return;

  event.preventDefault();
  focusItem(items, next);
}

/**
 * Ein Klick auf einen Eintrag schließt das Menü.
 *
 * Capture-Phase, damit das Panel zu ist, bevor der delegierte Handler der Seite
 * einen Dialog öffnet - zwei Elemente im Top-Layer streiten sich sonst um
 * Light-Dismiss und Esc. Der Knoten bleibt dabei im DOM (Popover blendet nur
 * aus), `closest('[data-action]')` findet ihn in der Bubble-Phase also weiter.
 */
function onItemClick(event: Event): void {
  const item = (event.target as ClosestTarget | null)?.closest?.('.popover-menu__item');
  if (!item) return;
  item.closest<HTMLElement>('.popover-menu')?.hidePopover?.();
  // ERST SCHLIESSEN, DANN FOKUS (#2443): das Popover gibt den Fokus beim Schliessen
  // an den Ausloeser zurueck. Noch im Klick, sonst oeffnet iOS keine Tastatur.
  const input = item.getAttribute?.('data-fold-search');
  if (input) document.getElementById(input)?.focus();
}

/**
 * Verdrahtet Positionierung und Schließen an einer stabilen Wurzel.
 *
 * `toggle` und `beforetoggle` steigen NICHT auf; sie erreichen einen Vorfahren
 * nur in der Capture-Phase. Genau daran hing der erste Versuch in contacts.js.
 *
 * Idempotent über ein data-Attribut: die Wurzel überlebt Re-Renders, der
 * Listener darf nicht mehrfach hängen.
 *
 * @param root
 */
export function installPopoverMenus(root: PopoverMenuRoot | null | undefined): void {
  if (!root || root.dataset.popoverMenus) return;
  root.dataset.popoverMenus = 'true';
  root.addEventListener('beforetoggle', onBeforeToggle, { capture: true });
  root.addEventListener('toggle', onToggle, { capture: true });
  root.addEventListener('click', onItemClick, { capture: true });
  root.addEventListener('keydown', onKeydown);
}

/**
 * EIN MENUE, DAS ERST BEIM TIPP ENTSTEHT (#1506) - fuer Eintraege, die vom
 * Augenblick abhaengen. Die Dokumentzeile fuehrt "Ansehen" nur, wenn ihr Auge
 * gerade nicht zu sehen ist; ein festes Panel muesste das vorher wissen.
 * Markup, Stil, Tasten, Position und Schliessen beim Scrollen sind die von
 * `popoverMenuHtml`; nur der Ausloeser traegt kein `popovertarget`, denn der
 * Browser oeffnete das Menue sonst selbst, bevor es Eintraege hat.
 *
 * Das Panel haengt im Body und geht mit dem Schliessen. `onAction` bekommt den
 * `data-action`-Wert, wenn das Menue schon zu ist.
 *
 * @returns das offene Panel, oder null ohne Popover-API (#2107): `showPopover()`
 *   wuerfe sonst, nachdem das Panel schon im Body haengt.
 */
export function openPopoverMenu(trigger: HTMLElement, { id, items, onAction }: {
  id: string;
  items: PopoverMenuItem[];
  onAction: (action: string) => void;
}): HTMLElement | null {
  const panel = document.createElement('div');
  if (typeof panel.showPopover !== 'function') return null;
  panel.className = 'popover-menu';
  panel.id = id;
  panel.setAttribute('role', 'menu');
  panel.setAttribute('popover', 'auto');
  panel.insertAdjacentHTML('beforeend', menuEntriesHtml(id, items));
  panelTriggers.set(panel, trigger);
  installPopoverMenus(panel);
  const close = () => { try { panel.hidePopover(); } catch { /* war schon zu */ } };
  panel.addEventListener('click', (event) => {
    const action = (event.target as ClosestTarget).closest('.popover-menu__item')?.dataset.action;
    if (action) onAction(action);
  });
  panel.addEventListener('toggle', (event) => {
    if ((event as ToggleLikeEvent).newState === 'open') return;
    window.removeEventListener('resize', close);
    // Erst nach dem Ausgang: vorher entfernt, verschwaende das Panel hart.
    void Promise.allSettled((panel.getAnimations?.() ?? []).map((a) => a.finished)).then(() => panel.remove());
  });
  document.body.appendChild(panel);
  window.lucide?.createIcons?.({ el: panel });
  // Safari fokussiert einen geklickten Knopf nicht; das Popover gibt den Fokus
  // aber dorthin zurueck, wo er beim Oeffnen stand.
  trigger.focus({ preventScroll: true });
  // `source` macht den Knopf zum Ausloeser: der Tipp auf ihn ist kein Klick daneben, und
  // Tab fuehrt hinter ihn statt ans Dokumentende. Aeltere Browser uebergehen die Angabe.
  (panel.showPopover as (options?: { source?: HTMLElement }) => void)({ source: trigger });
  trigger.setAttribute('aria-expanded', 'true');
  // Nach dem Drehen steht die Zeile woanders, und das Panel rechnet nur einmal.
  window.addEventListener('resize', close);
  return panel;
}
