/**
 * Modul: Page-FAB — geteilte Primäraktion (Floating Action Button)
 *
 * EINE Quelle für die „Neu erstellen"-Schaltfläche unten rechts. Ersetzt die
 * zuvor pro Seite handgeschriebene `<button class="page-fab">`-Markup und gibt
 * Tab-Modulen einen Kontext-FAB, dessen Aktion dem aktiven Tab folgt.
 *
 * Sechs Wege:
 *   - pageFabHtml()      → HTML-String für Template-Literal-Seiten (eigene Klick-Verdrahtung).
 *   - createPageFab()    → DOM-Element mit onClick, für DOM-basierte / dynamische Seiten.
 *   - findPageFab()      → den FAB der aktuellen Seite finden (dokumentweit, siehe dort).
 *   - setPageFabAction() → Aktion/Label/Sichtbarkeit eines Kontext-FAB je Tab aktualisieren.
 *   - triggerPageFab()   → der `n`-Kurzbefehl: den FAB auslösen, wenn die Seite ihn anbietet.
 *   - consumeNewShortcut() → `?new` (App-Shortcut des Manifests, #3009): derselbe Auslöser.
 *
 * WO DER FAB LEBT: Eine Seite legt ihn in ihrem Page-Root an, aber dort bleibt er
 * nicht - der Router hebt ihn nach dem Rendern in die Shell-Layer neben dem
 * Scrollport (adoptPageFab(), #634). Deshalb sucht man ihn dokumentweit und
 * niemals im Seiten-Container, und deshalb kommt seine Farbe aus
 * `--active-module-accent` statt aus dem `--module-accent` des Page-Roots.
 * Styling lebt in layout.css (.page-fab). Icon-Default: plus (Lucide rendert
 * 24px). createPageFab() liefert das Zeichen fertig gezeichnet (#3415), ein
 * anderes setzt setPageFabAction({ icon }). Nur der String aus pageFabHtml()
 * braucht nach dem Einfügen noch `lucide.createIcons({ el })`.
 */

import { iconElement } from './lucide-icons.ts';

type PageFabOptions = { id?: string; label?: string; icon?: string; dockLabel?: string };
type PageFabCreateOptions = PageFabOptions & { onClick?: () => unknown };
type PageFabActionOptions = { label?: string; onClick?: (() => unknown) | null; hidden?: boolean; dockLabel?: string; icon?: string };

/**
 * Das Zeichen des FAB als fertiges `<svg>`, mit denselben Klassen und
 * Attributen, die `createIcons` aus einem Platzhalter macht. Ohne Lucide oder
 * bei unbekanntem Namen bleibt der Platzhalter stehen.
 */
function fabGlyph(icon: string): Element {
  const glyph = iconElement(icon, { class: `lucide lucide-${icon}` }) ?? document.createElement('i');
  glyph.setAttribute('data-lucide', icon);
  glyph.setAttribute('aria-hidden', 'true');
  return glyph;
}

/**
 * ZWEI BESCHRIFTUNGEN, ZWEI ROLLEN. `label` ist das ausführliche `aria-label`
 * („Dokument hinzufügen"); `dockLabel` ist das kurze Nomen aus `newLabel.*`
 * („Dokument"), das der Knopf zeigt, sobald ihn der Router am Zeigergerät in
 * den Modulkopf holt (dockFabIntoToolbar in shell/router/fab-dock.ts). Ohne `dockLabel` dockt
 * er nicht an und schwebt weiter - das ist der Zustand der drei Kontext-FABs
 * (Gesundheit, Haushaltshilfe, Belohnungen), deren Aktion dem aktiven Tab
 * folgt und die deshalb pro Tab ein eigenes Nomen bräuchten.
 */

/**
 * DER ANGEDOCKTE KNOPF HEISST, WAS ER ZEIGT (R20, WCAG 2.5.3 Label in Name).
 * Im Modulkopf zeigt der FAB sein Nomen („Abo", „Training", „Neu"), und sein
 * `aria-label` („Abonnement hinzufuegen", „Einheit erfassen",
 * „Schnellaktionen") ueberschrieb es - wer per Sprache sagte, was er sah,
 * traf nichts (axe label-content-name-mismatch). Angedockt nennt ihn deshalb
 * sein sichtbarer Text; der ausfuehrliche Satz wandert in `data-action-label`
 * und steht als Beschreibung im Titel (mit dem Kuerzel, markFabShortcut im
 * Router). Schwebend - ein Kreis mit Plus, ohne Text - bleibt er sein Name.
 *
 * Die eine Stelle fuer beide Zustaende: Andocken, Abdocken (shell/router/fab-dock.ts) und
 * der Wechsel der Aktion je Tab (setPageFabAction) rufen sie.
 */
export function syncFabName(fab: HTMLElement | null | undefined, label: string = fabActionLabel(fab)): void {
  if (!fab) return;
  if (fab.classList.contains('page-fab--docked')) {
    if (label) fab.dataset.actionLabel = label;
    fab.removeAttribute('aria-label');
  } else {
    if (label) fab.setAttribute('aria-label', label);
    delete fab.dataset.actionLabel;
  }
}

/** Der ausfuehrliche Satz des FAB, angedockt wie schwebend. */
export function fabActionLabel(fab: HTMLElement | null | undefined): string {
  return fab?.dataset?.actionLabel || fab?.getAttribute?.('aria-label') || '';
}

/** Gemeinsame FAB-Markup als HTML-String (Label kommt aus t(), keine Nutzdaten). */
export function pageFabHtml({ id = 'page-fab', label = '', icon = 'plus', dockLabel = '' }: PageFabOptions = {}): string {
  return `<button type="button" class="page-fab" id="${id}"${label ? ` aria-label="${label}"` : ''}${dockLabel ? ` data-dock-label="${dockLabel}"` : ''}>
      <i data-lucide="${icon}" aria-hidden="true"></i>
    </button>`;
}

/** Gemeinsamer FAB als DOM-Element, optional an onClick gebunden. */
export function createPageFab({ id = 'page-fab', label = '', icon = 'plus', onClick, dockLabel = '' }: PageFabCreateOptions = {}): HTMLButtonElement {
  const fab = document.createElement('button');
  fab.type = 'button';
  fab.className = 'page-fab';
  fab.id = id;
  if (label) fab.setAttribute('aria-label', label);
  if (dockLabel) fab.dataset.dockLabel = dockLabel;
  fab.appendChild(fabGlyph(icon));
  if (onClick) fab.addEventListener('click', onClick);
  return fab;
}

/**
 * Den FAB einer Seite finden - dokumentweit, nicht im Seiten-Container.
 *
 * Ein `container.querySelector('#fab-…')` fand ihn, solange er im Page-Root hing.
 * Seit er in der Shell lebt (#634), liefert dieselbe Zeile still `null`, und die
 * Verdrahtung entfällt lautlos: der Knopf ist sichtbar und tut nichts. Diese
 * Funktion ist die eine Stelle, an der der Ort steht.
 */
export function findPageFab(id: string): HTMLElement | null {
  return document.getElementById(id);
}

/**
 * Kontext-FAB aktualisieren: Aktion, Label und Sichtbarkeit je aktivem Tab.
 * `hidden: true` blendet den FAB auf Tabs ohne Erstellen-Aktion aus und entfernt
 * die Aktion, sodass auch der `n`-Shortcut (klickt `.page-fab`) dort ins Leere läuft.
 * `icon` zeichnet ein anderes Zeichen; ohne die Angabe bleibt das bisherige.
 */
export function setPageFabAction(fab: HTMLElement | null | undefined, { label = '', onClick = null, hidden = false, dockLabel = '', icon = '' }: PageFabActionOptions = {}): void {
  if (!fab) return;
  if (icon) fab.querySelector('[data-lucide]')?.replaceWith(fabGlyph(icon));
  // `.page-fab { display: flex }` überschreibt das HTML-[hidden]-Attribut, daher
  // zusätzlich inline display togglen. `hidden` bleibt gesetzt (Screenreader).
  fab.hidden = hidden;
  fab.style.display = hidden ? 'none' : '';
  if (label) syncFabName(fab, label);
  // Der Titel mit dem Kuerzel (markFabShortcut im Router schreibt ihn einmal
  // beim Einhaengen) folgt der Aktion wie `aria-label` - sonst hiesse der
  // Tooltip auf dem naechsten Tab weiter wie die Aktion des ersten.
  if (label && fab.hasAttribute('aria-keyshortcuts')) fab.setAttribute('title', `${label} (n)`);
  // Das Nomen wechselt mit dem Tab wie die Aktion: gesetzt heißt gesetzt,
  // leer heißt entfernt. Ein Nomen des vorigen Tabs stehen zu lassen wäre
  // schlimmer als keines - der Knopf trüge dann einen falschen Namen.
  if (dockLabel) fab.dataset.dockLabel = dockLabel;
  else delete fab.dataset.dockLabel;
  // Ein bereits angedockter Knopf trägt sein Nomen als eigenes Textelement
  // (dockFabIntoToolbar in shell/router/fab-dock.ts schreibt es NUR beim Andocken selbst).
  // Ein Kontext-FAB, dessen Nomen mit dem Tab wechselt, muss dieses Element
  // hier nachziehen - sonst bliebe der sichtbare Text auf dem ersten Tab
  // stehen, während `dataset.dockLabel` (und damit z. B. ein Tooltip) schon
  // weitergezogen ist.
  const dockedLabel = fab.querySelector('.toolbar-new-btn__label');
  if (dockedLabel && dockLabel) dockedLabel.textContent = dockLabel;
  fab.onclick = hidden ? null : onClick;
}

/**
 * Der `n`-Kurzbefehl (SHORTCUTS in shell/router/shortcuts.ts): die Primäraktion der Seite
 * auslösen - aber nur, wenn die Seite sie auch ANBIETET.
 *
 * Bei Nur-lesen blendet layout.css den FAB über `html[data-module-readonly]`
 * mit `display: none` aus. Das nimmt die Affordanz, nicht den Weg:
 * `querySelector('.page-fab')` findet auch ein so verstecktes Element, und
 * `.click()` feuert trotzdem. Der Kurzbefehl öffnete damit auf jeder Seite
 * ohne eigenen Riegel im FAB-Handler den Anlegedialog, dessen Speichern im
 * 403 endete (#1265) - nur `waste.js` und `tasks.js` fingen es selbst ab.
 *
 * Gefragt wird DASSELBE Attribut, an dem die CSS-Regel hängt, und nicht ein
 * zweites Mal das Recht: `applyModuleReadonly()` im Router ist die eine Stelle,
 * die es setzt, samt ihrer Wandtablett-Weiche. Der Kurzbefehl tut damit genau
 * das, was ein Klick auf den sichtbaren Knopf täte - und nichts, wo keiner zu
 * sehen ist.
 *
 * @param [doc]
 * @returns ob ein FAB ausgelöst wurde
 */
export function triggerPageFab(doc: Document = document): boolean {
  if (doc.documentElement?.hasAttribute('data-module-readonly')) return false;
  const fab = doc.querySelector<HTMLElement>('.page-fab');
  if (!fab) return false;
  // DER RUECKWEG IST DER KNOPF (R20, Re-Critique 2026-10-17 A3, Sam). Ohne
  // Fokus (<body>, der Scrollport nach einem Seitenwechsel) merkte sich der
  // Dialog nichts Bedienbares, und nach „Verwerfen" stand der Fokus auf
  // #main-content - am Anfang der Seite. Dann uebernimmt der FAB den Fokus,
  // den sein Klick ohnehin gehabt haette, und der Dialog kehrt zu ihm zurueck.
  // Ein echter Ausloeser (eine Kalenderzelle, eine Zeile) bleibt der Rueckweg.
  const active = doc.activeElement;
  if (!active || active === doc.body || active === doc.documentElement || active.id === 'main-content') {
    fab.focus?.({ preventScroll: true });
  }
  fab.click();
  return true;
}

/**
 * `?new` (App-Shortcut des Manifests, #3009): ein Manifest-Eintrag kann nur
 * eine Adresse tragen, keinen Klick. `/calendar?new` und `/tasks?new` lösen
 * deshalb nach der ersten Navigation dieselbe Primäraktion aus wie der
 * `n`-Kurzbefehl (triggerPageFab).
 *
 * Der Parameter faellt per replaceState aus der Adresse, BEVOR der Dialog
 * aufgeht - sonst reicht ein Neuladen des fertigen Dialogs ihn weiter und
 * oeffnet ihn erneut. Andere Parameter und der Hash bleiben unberuehrt.
 * @param loc
 * @param hist
 * @param doc
 * @returns ob `?new` vorlag
 */
export function consumeNewShortcut(
  loc: Pick<Location, 'search' | 'pathname' | 'hash'> = location,
  hist: Pick<History, 'replaceState' | 'state'> = history,
  doc: Document = document,
): boolean {
  const params = new URLSearchParams(loc.search);
  if (!params.has('new')) return false;
  params.delete('new');
  const qs = params.toString();
  hist.replaceState(hist.state, '', `${loc.pathname}${qs ? `?${qs}` : ''}${loc.hash}`);
  triggerPageFab(doc);
  return true;
}
