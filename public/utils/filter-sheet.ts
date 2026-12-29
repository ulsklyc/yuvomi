/**
 * Filterknopf "Filter (n)" und Filterblatt - der geteilte Baustein zur
 * Kopfregel mobil (2026-09-26, Regel 3).
 *
 * WARUM GETEILT: Filter-Chipreihen standen in Notizen, Kontakten und Vorrat
 * FEST zwischen Kopf und Scrollport und kosteten dauerhaft 60-65px, die auch
 * der Kopf-Kollaps nicht zurueckholte (A8). Der Kalender hatte die Antwort
 * schon (2026-08-28): EIN Knopf mit der ZAHL der aktiven Filter im Kopf, die
 * Filter selbst beschriftet in einem Blatt. Das war dort lokal gebaut
 * (calendar.js `toolbarHtml`/`openCalendarFilters`, calendar.css); ein zweites
 * Modul haette die dritte Handschrift derselben Sache geschrieben. Die Regeln
 * stehen deshalb in layout.css (global), nicht im Modul-Stylesheet - dieselbe
 * Lehre wie bei `.toggle-row`: eine geteilte Form, deren CSS in einem Modul
 * wohnt, ist nur dort eine Form.
 *
 * WANN KNOPF, WANN CHIPS IM PORT: Der Knopf ist fuer Filter, die man
 * einstellt und stehen laesst (Personen, Status, Gruppierung). Wenige
 * Facetten, die man staendig wechselt (Notiz-Kategorien), duerfen als
 * `.page-chip-row` IM Scrollport bleiben und scrollen weg. Beides zugleich
 * fuer dieselbe Achse ist verboten - zwei Wege zu demselben Filter.
 *
 * Verdrahtung:
 *   const btn = filterButtonHtml({ id: 'tasks-filters', count });
 *   ... bar.insertAdjacentHTML(...); bar.querySelector('#tasks-filters')
 *        .addEventListener('click', () => openFilterSheet({...}));
 *   Nach jeder Aenderung `syncFilterButton(btn, count)` - der Knopf
 *   wird nicht neu gebaut, damit Fokus und Kollaps-Messung stehen bleiben.
 */

import { esc } from '/utils/html.ts';
import { t } from '/i18n.js';
import { openModal, closeModal } from '/components/modal/index.ts';
import { durationToken } from '/utils/motion-tokens.ts';
import { getReadableTextColor, AVATAR_FALLBACK_COLOR, safeHexColor } from '/utils/color.ts';
import { initials, sharedSurname } from '/utils/initials.ts';

type FilterLabels = {
  /** Sichtbarer Blatt-Titel und `title`-Tooltip, z.B. t('common.filters'). */
  title: string;
  /** Zugaenglicher Name ohne aktive Filter, z.B. t('common.filtersOpen'). */
  open: string;
  /** Zugaenglicher Name mit Zaehler, z.B. `(n) => t('common.filtersActive', { count: n })`. */
  active: (count: number) => string;
  /** „Filter zuruecksetzen" - EIN Text fuer jedes Blatt. */
  reset?: string;
};
type FilterButtonOptions = {
  id: string;
  count?: number;
  labels?: FilterLabels;
  showLabel?: boolean;
  className?: string;
};
type FilterChipInput = {
  filter: string;
  value: string | number;
  label: string;
  active: boolean;
  swatchColor?: string | null;
  swatchLabel?: string;
  srSuffix?: string;
  /** A Lucide name, drawn before the label. */
  icon?: string;
};
type FilterChipItem = {
  value: string | number;
  label: string;
  active: boolean;
  swatchColor?: string | null;
  swatchLabel?: string;
  srSuffix?: string;
};
type PersonChipPerson = {
  id: number | string;
  display_name: string;
  avatar_color?: string | null;
  color?: string | null;
};
type PersonChipsOptions = {
  filter: string;
  label: string;
  people: PersonChipPerson[];
  isActive: (person: PersonChipPerson) => boolean;
  all?: { value?: string; label: string; active: boolean } | null;
  after?: FilterChipItem[];
  className?: string;
};
type FilterSheetGroup = { heading?: string; html?: string; variant?: string; fold?: string };
type AnchorTarget = Element & { focus?: (options?: FocusOptions) => void };
type FilterSheetOptions = {
  title?: string;
  groups?: FilterSheetGroup[];
  resetLabel?: string | null;
  onChange?: (target: HTMLElement, panel: HTMLElement) => void;
  onReset?: (panel: HTMLElement) => void;
  anchor?: (() => AnchorTarget | null) | null;
};

/**
 * Die geteilten Beschriftungen (`common.filters*`). Ein Modul, das sein Blatt
 * anders nennen muss, reicht eigene Labels herein; sonst diese.
 *
 */
export function defaultFilterLabels(): FilterLabels {
  return {
    title: t('common.filters'),
    open: t('common.filtersOpen'),
    active: (count) => t('common.filtersActive', { count }),
    reset: t('common.filtersResetDefault'),
  };
}

function accessibleName(count: number, labels: FilterLabels): string {
  return count > 0 ? labels.active(count) : labels.open;
}

/**
 * Der Knopf. Icon plus Zaehler-Badge in der EINEN Buttonform (`.btn--icon`).
 *
 * Der Zustand ist eine ZAHL, keine Farbe: lesbar auch dort, wo eine Tönung
 * nicht traegt (Begruendung am Kalender-Vorbild, calendar.css
 * „Filter-Knopf und Filter-Blatt"). `showLabel` zeigt zusaetzlich das Wort -
 * fuer Zeile 2 eines Kopfes, in der Platz ist und das Icon allein fuer
 * Oma Ingrid ein Raetsel waere.
 *
 * @param opts
 * @param opts.id
 * @param [opts.count]
 * @param [opts.labels]
 * @param [opts.showLabel]
 * @param [opts.className]
 */
export function filterButtonHtml({ id, count = 0, labels = defaultFilterLabels(), showLabel = false, className = '' }: FilterButtonOptions): string {
  const n = Math.max(0, Number(count) || 0);
  const cls = [
    'btn',
    showLabel ? 'btn--secondary page-filter-btn--labeled' : 'btn--secondary btn--icon',
    'page-filter-btn',
    n ? 'page-filter-btn--active' : '',
    className,
  ].filter(Boolean).join(' ');
  return `
    <button type="button" class="${esc(cls)}" id="${esc(id)}"
            aria-label="${esc(accessibleName(n, labels))}" title="${esc(labels.title)}"
            aria-haspopup="dialog">
      <i data-lucide="sliders-horizontal" class="icon-md" aria-hidden="true"></i>
      ${showLabel ? `<span class="page-filter-btn__label">${esc(labels.title)}</span>` : ''}
      <span class="page-filter-btn__count" aria-hidden="true"${n ? '' : ' hidden'}>${n || ''}</span>
    </button>`;
}

/**
 * Zieht Zaehler, Aktiv-Klasse und zugaenglichen Namen nach.
 *
 * @param button
 * @param count
 * @param [labels]
 */
export function syncFilterButton(button: HTMLElement | null, count: number, labels: FilterLabels = defaultFilterLabels()): void {
  if (!button) return;
  const n = Math.max(0, Number(count) || 0);
  button.classList.toggle('page-filter-btn--active', n > 0);
  button.setAttribute('aria-label', accessibleName(n, labels));
  const badge = button.querySelector<HTMLElement>('.page-filter-btn__count');
  if (badge) {
    badge.hidden = n === 0;
    badge.textContent = n ? String(n) : '';
  }
}

// --------------------------------------------------------
// DER EINE FILTERBLATT-BAUSTEIN (Critique 2026-10-16, D2)
//
// Aufgaben und Kalender hatten zwei Blaetter fuer dieselbe Frage: Chips hier,
// Haken dort, „Mir zugewiesen" einmal oben unter „Anzeigen", einmal mitten in
// den Personen, und zwei Texte fuer das Zuruecksetzen. Die Regel jetzt:
// - Personen und Kategorien (Werte einer Achse, Mehrfachauswahl) sind CHIPS
//   (`filterChipsHtml`); ein leeres Set heisst „alle", kein Chip ist an.
// - Ebenen, Quellen und Ansichtsoptionen (an/aus, sofort wirksam) sind
//   SCHALTER (`toggleRowHtml({ control: 'switch' })`).
// - „Mir zugewiesen" ist der erste Schalter der Personengruppe, darunter die
//   Personen-Chips.
// - EIN Reset-Text: `common.filtersResetDefault`, der Standard dieses Blatts.
//   Jedes Blatt stellt damit seine Vorgabe her, kein „alles aus".
// --------------------------------------------------------

/**
 * Ein Filter-Chip: Button mit `aria-pressed`, Achse und Wert am Knoten.
 *
 * Eine Person traegt ihre Scheibe (Farbe + Initialen) VOR dem Namen - die
 * Vollton-Regel fuer freie Nutzerfarben (DESIGN.md): die Farbe steht als
 * Scheibe neben dem Text, nie als Flaeche darunter; die Tinte darin wird
 * gerechnet wie in `toggleRowHtml()`.
 *
 * @param chip
 */
export function filterChipHtml({ filter, value, label, active, swatchColor = null, swatchLabel = '', srSuffix = '', icon = '' }: FilterChipInput): string {
  const hex = swatchColor ? safeHexColor(swatchColor) : null;
  const swatch = hex
    ? `<span class="filter-chip__swatch" aria-hidden="true"`
      + ` style="--swatch-color:${hex};color:${getReadableTextColor(hex)}">`
      + `${esc(String(swatchLabel ?? ''))}</span>`
    : '';
  const glyph = icon ? `<i data-lucide="${esc(icon)}" class="icon-md" aria-hidden="true"></i>` : '';
  return `<button type="button" class="filter-chip filter-chip--sm${active ? ' filter-chip--active' : ''}"
    data-filter="${esc(filter)}" data-value="${esc(String(value))}" aria-pressed="${active}">${swatch}${glyph}<span>${esc(label)}${srSuffix ? `<span class="sr-only"> ${esc(String(srSuffix))}</span>` : ''}</span></button>`;
}

/**
 * Die Chipzeile EINER Achse als benannte Gruppe.
 *
 * @param filter  Achse (`data-filter`), z.B. 'assigned_to'.
 * @param label   Zugaenglicher Gruppenname.
 * @param items
 */
export function filterChipsHtml(filter: string, label: string, items: FilterChipItem[]): string {
  return `
    <div class="filter-panel__chips" role="group" aria-label="${esc(label)}">
      ${items.map((item) => filterChipHtml({ filter, ...item })).join('')}
    </div>`;
}

/**
 * EINE PERSONENZEILE (Critique R24 G2-Quer-P2-1). Der Personenfilter stand in
 * drei Formen: als Umschalter mit Avatar und nacktem Kuerzel (Aufgaben-
 * Verlauf, mobil ohne Namen), als Chip mit vollem Namen ohne Scheibe
 * (Belohnungen) und als Chip mit Scheibe und Vorname (Kalender, Aufgaben-
 * Filterblatt). Kanon ist die letzte: `filter-chip--sm` mit der Scheibe der
 * Person (Farbe + Initialen) und dem Vornamen, solange alle denselben
 * Nachnamen tragen (`sharedSurname`; der volle Name bleibt der zugaengliche
 * Name). "Alle" steht vorn als Text.
 *
 * @param opts
 * @param opts.filter        Achse (`data-filter` jedes Chips)
 * @param opts.label         Name der Gruppe
 * @param opts.people
 * @param opts.isActive
 * @param [opts.all]  Chip "Alle" vorn
 * @param [opts.after]  weitere Chips hinten
 * @param [opts.className]  `page-chip-row` fuer eine Zeile auf der Seite (scrollt erst bei Ueberlauf)
 */
export function personChipsHtml({ filter, label, people, isActive, all = null, after = [], className = 'filter-panel__chips' }: PersonChipsOptions): string {
  const surname = sharedSurname(people);
  const items: FilterChipItem[] = [];
  if (all) items.push({ value: all.value ?? '', label: all.label, active: all.active });
  for (const person of people) {
    const full = String(person.display_name ?? '').trim();
    const short = surname && full.endsWith(` ${surname}`);
    items.push({
      value: String(person.id),
      label: short ? full.slice(0, -(surname.length + 1)) : full,
      srSuffix: short ? surname : '',
      active: Boolean(isActive(person)),
      // ZWEI NAMEN FUER DIESELBE FARBE: `/family/members` und die Optionen der
      // Module liefern sie roh als `avatar_color`, zugewiesene Personen
      // heissen `color` (ASSIGNED_USERS_SQL).
      swatchColor: person.avatar_color ?? person.color ?? AVATAR_FALLBACK_COLOR,
      swatchLabel: initials(full),
    });
  }
  items.push(...after);
  return `
    <div class="${esc(className)}" role="group" aria-label="${esc(label)}" data-person-chips="${esc(filter)}">
      ${items.map((item) => filterChipHtml({ filter, ...item })).join('')}
    </div>`;
}

/**
 * Das Blatt: benannte Gruppen, darunter in der Fusszeile „Filter
 * zuruecksetzen". Ein ANSICHTSBLATT, kein Formular - jeder Schalter wirkt beim
 * Umlegen sofort (`onChange`), deshalb ohne Speichern-Knopf und ohne
 * „Aenderungen verwerfen?"-Waechter (Begruendung an openCalendarFilters).
 *
 * Gruppen-HTML baut der Aufrufer, fuer Schalter mit `toggleRowHtml()`
 * (components/toggle-row.ts), fuer eine Einfachauswahl (Gruppierung) mit dem
 * `.segmented`-Segment. Werte darin sind vom Aufrufer escaped.
 *
 * @param opts
 * @param [opts.title]
 * @param opts.groups
 * @param [opts.resetLabel]  `null`
 *        laesst die Fusszeile weg.
 * @param [opts.onChange]
 *        `change`-Ereignis aus dem Blatt (Checkbox, Radio, Select).
 * @param [opts.onReset]  Nach dem Aufheben
 *        schliesst das Blatt selbst.
 * @param [opts.anchor]  Der Filterknopf. Mit ihm
 *        haengen die Filter am Zeigergeraet-Desktop als POPOVER am Knopf statt
 *        als Blatt (siehe `filtersAsPopover`). Eine Funktion, weil ein Kopf
 *        seinen Knopf neu bauen darf, waehrend das Popover offen ist.
 * @returns das Panel, fuer weitere Verdrahtung - in beiden
 *        Formen derselbe Vertrag: `querySelector`, `change`- und
 *        `click`-Ereignisse, `isConnected` solange es offen ist.
 */
export function openFilterSheet({
  title = t('common.filters'), groups = [], resetLabel = t('common.filtersResetDefault'), onChange, onReset, anchor = null,
}: FilterSheetOptions): HTMLElement | null {
  // ZWEI ANGABEN JE GRUPPE (Critique 2026-10-05, R16):
  // - `fold: 'closed' | 'open'` macht die Gruppe zum Aufklapper (<details>),
  //   fuer lange, seltene Achsen. Der Aufrufer oeffnet sie, sobald darin etwas
  //   gewaehlt ist - eine wirkende Wahl steht nie hinter einem Aufklapper.
  // - `variant: 'view'` setzt die Gruppe ab: Ansichtsoptionen (Gruppierung,
  //   „Geplante anzeigen") engen nichts ein und stehen hinter den Filtern.
  const body = groups
    .filter((g) => g && g.html)
    .map((g) => {
      const cls = `filter-sheet__group${g.variant ? ` filter-sheet__group--${esc(g.variant)}` : ''}`;
      if (g.fold) {
        return `
      <details class="${cls} filter-sheet__fold"${g.fold === 'open' ? ' open' : ''}>
        <summary class="filter-sheet__summary">
          <h3 class="filter-sheet__heading">${esc(g.heading)}</h3>
          <i data-lucide="chevron-down" class="icon-md filter-sheet__chevron" aria-hidden="true"></i>
        </summary>
        ${g.html}
      </details>`;
      }
      // Ohne Ueberschrift steht die Gruppe allein unter dem Blatt-Titel - wo
      // der Titel die Gruppe schon nennt (Personen im Schichtplan-Vergleich).
      return `
      <section class="${cls}">
        ${g.heading ? `<h3 class="filter-sheet__heading">${esc(g.heading)}</h3>` : ''}
        ${g.html}
      </section>`;
    })
    .join('');
  const footer = resetLabel ? `
    <div class="modal-panel__footer">
      <button type="button" class="btn btn--secondary" data-filter-sheet-reset>${esc(resetLabel)}</button>
    </div>` : '';
  const content = `<div class="filter-sheet">${body}</div>${footer}`;
  let panel: HTMLElement | null;
  let close: () => void;
  if (typeof anchor === 'function' && filtersAsPopover()) {
    // Ein Klick auf den Knopf bei offenem Popover schliesst es zuerst per
    // Light-Dismiss (pointerdown) - derselbe Klick oeffnete es sonst sofort
    // wieder. So wirkt der Knopf wie ein Umschalter.
    if (Date.now() - popoverClosedAt < 300) return null;
    panel = openFilterPopover({ title, content, anchor });
    close = () => panel!.hidePopover?.();
  } else {
    openModal({ title, content, size: 'sm', initialFocus: 'none', dirtyGuard: false });
    panel = document.querySelector('#shared-modal-overlay .modal-panel');
    close = () => closeModal({ force: true });
  }
  if (!panel) return null;
  if (onChange) {
    panel.addEventListener('change', (e) => {
      if (e.target instanceof HTMLElement) onChange(e.target, panel);
    });
  }
  panel.querySelector('[data-filter-sheet-reset]')?.addEventListener('click', () => {
    onReset?.(panel);
    close();
  });
  window.lucide?.createIcons?.({ el: panel });
  return panel;
}

// --------------------------------------------------------
// AM DESKTOP EIN POPOVER AM KNOPF (Critique R17, E13)
//
// Das Blatt ist eine Modal-Schicht: Overlay, Unschaerfe, zentriert. Am Desktop
// verdeckte es genau die Liste, die ein Chip darin live filtert - man stellte
// ein, schloss, sah nach, oeffnete wieder. Ab 1024px haengen die Filter ohne
// Abdunkeln am Filterknopf, die Liste dahinter bleibt sichtbar und bedienbar
// (Light-Dismiss). Schmaler bleibt das Blatt: dort ist der Daumen unten und
// die Liste ohnehin verdeckt.
//
// Das Vokabular ist das des Kalender-Filters (calendar.js,
// `openFiltersPopover`), der diese Form zuerst hatte: natives `popover`
// (Top-Layer, Esc und Light-Dismiss vom Browser), Position per JS wie
// utils/popover-menu.ts (rechtsbuendig unter dem Ausloeser, im Fenster
// gehalten), Ein- und Ausgang in layout.css (`.filter-popover`).
// --------------------------------------------------------

const FILTER_POPOVER_QUERY = '(min-width: 1024px)';
const FILTER_POPOVER_ID = 'filter-popover';
let popoverClosedAt = 0;

/** Popover statt Blatt? Nur wo der Browser `popover` kennt und das Fenster breit ist. */
export function filtersAsPopover(): boolean {
  if (typeof HTMLElement === 'undefined' || !('popover' in HTMLElement.prototype)) return false;
  return globalThis.window?.matchMedia?.(FILTER_POPOVER_QUERY)?.matches === true;
}

/**
 * Offene Filter-Popover abraeumen - fuer den Seitenwechsel (shell/router/render-page.ts).
 *
 * Sie haengen an `document.body` und ueberleben den Tausch des Seiteninhalts.
 * Ein Klick auf ein Nav-Ziel schliesst sie per Light-Dismiss, ein Wechsel ohne
 * Zeigerereignis (Zurueck des Browsers, Tastenkuerzel, programmatisch) nicht:
 * das Popover stuende ueber der Zielseite, mit Handlern auf einen abgehaengten
 * Container. Entfernt wird der Knoten selbst, nicht nur `hidePopover()` - der
 * Abbau im `toggle` laeuft erst nach der Ausgangsdauer.
 */
export function dismissFilterPopovers(): void {
  releaseResize();
  for (const id of [FILTER_POPOVER_ID]) {
    document.getElementById(id)?.remove();
  }
}

// Der `resize`-Lauscher des offenen Popovers. Wer den Knoten entfernt, ohne
// dass `toggle` feuert (Seitenwechsel, ein zweites Oeffnen), haengt ihn hier
// ab - sonst hielte das Fenster das abgehaengte Popover samt der alten Seite
// fest, bis jemand zufaellig die Fenstergroesse aendert (#1775, Review).
let resizeHandler: (() => void) | null = null;
function releaseResize(): void {
  if (resizeHandler) window.removeEventListener('resize', resizeHandler);
  resizeHandler = null;
}

function openFilterPopover({ title, content, anchor }: { title: string; content: string; anchor: () => AnchorTarget | null }): HTMLDivElement {
  releaseResize();
  document.getElementById(FILTER_POPOVER_ID)?.remove();
  const pop = document.createElement('div');
  pop.id = FILTER_POPOVER_ID;
  pop.className = 'filter-popover';
  pop.setAttribute('popover', 'auto');
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-labelledby', `${FILTER_POPOVER_ID}-title`);
  pop.insertAdjacentHTML('beforeend',
    `<h2 class="filter-popover__title" id="${FILTER_POPOVER_ID}-title">${esc(title)}</h2>${content}`);
  document.body.appendChild(pop);
  // DER FOKUS GEHT AN DEN KNOPF ZURUECK, und zwar VOR dem Schliessen: nach
  // Esc fiel er sonst aus dem verschwindenden Popover auf den Scrollport,
  // bevor `toggle` ueberhaupt lief. Ein Klick daneben auf ein anderes
  // Bedienelement setzt seinen Fokus danach trotzdem selbst - der
  // Light-Dismiss laeuft auf pointerdown, der Fokus erst mit mousedown.
  pop.addEventListener('beforetoggle', (event) => {
    if (event.newState === 'closed' && pop.contains(document.activeElement)) (anchor() as HTMLElement | null)?.focus();
  });
  // DAS FENSTER AENDERT SICH, DAS POPOVER ZIEHT MIT (#1775). Platziert wurde
  // es einmal, mit festem `left`/`top`: beim Schmalerziehen oder Drehen aendert
  // das Blatt seine Breite per CSS, sein Ort blieb stehen - am rechten Rand
  // verankert ragte es aus dem Fenster, bis man es schloss und neu oeffnete.
  // Faellt die Breite unter die Schwelle, gibt es diese Form dort gar nicht
  // (darunter ist es das Blatt): dann schliesst es, statt als Popover in einem
  // Fenster zu stehen, das keines mehr zeigt. Der Lauscher geht mit dem
  // Schliessen; `dismissFilterPopovers()` entfernt den Knoten ohne `toggle`
  // und haengt ihn deshalb selbst ab (releaseResize).
  const onResize = () => {
    if (!pop.isConnected) { releaseResize(); return; }
    if (!filtersAsPopover()) { pop.hidePopover(); return; }
    positionFilterPopover(pop, anchor());
  };
  pop.addEventListener('toggle', (event) => {
    const open = event.newState === 'open';
    anchor()?.setAttribute('aria-expanded', String(open));
    if (open) return;
    if (resizeHandler === onResize) releaseResize();
    popoverClosedAt = Date.now();
    // Erst NACH dem Ausgang aus dem Baum (layout.css: --duration-xs, das
    // Popover bleibt per `allow-discrete` so lange im Top-Layer). Ein
    // erneutes Oeffnen davor raeumt den alten Knoten selbst (oben).
    setTimeout(() => pop.remove(), durationToken('--duration-xs', 120) + 40);
  });
  pop.showPopover();
  positionFilterPopover(pop, anchor());
  window.addEventListener('resize', onResize);
  resizeHandler = onResize;
  anchor()?.setAttribute('aria-expanded', 'true');
  // Der Fokus geht INS Popover (Tastatur: Tab laeuft durch die Filter, Esc
  // schliesst); ohne Ziel bleibt er am Knopf.
  pop.querySelector<HTMLElement>('button, input, summary')?.focus();
  return pop;
}

function positionFilterPopover(pop: HTMLElement, anchorEl: Element | null): void {
  if (!anchorEl) return;
  const rect = anchorEl.getBoundingClientRect();
  const gap = 4;
  const margin = 8;
  const width = pop.offsetWidth || 360;
  const left = Math.min(Math.max(margin, rect.right - width), window.innerWidth - width - margin);
  const top = rect.bottom + gap;
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
  pop.style.maxHeight = `${Math.round(window.innerHeight - top - margin)}px`;
  // Es waechst aus der Ecke am Knopf: der Ursprung ist die Stelle des
  // Popovers, unter der die Knopfkante steht - auch wenn das Fenster es von
  // dort weggeschoben hat. Per JS statt als physische Seite im Blatt, die in
  // RTL nicht stimmen muss.
  pop.style.transformOrigin = `${Math.round(Math.min(Math.max(0, rect.right - left), width))}px 0`;
}
