/**
 * Part of the navigation sheet (modules-navigation.ts): what it looks like.
 * Purpose: the templates of the three places and of the groups with their rows, drawn from
 *          `NavigationState` on every change. The rows keep their nodes (`repeat()` by id), so a
 *          switch or a handle keeps the focus.
 */
import { html, nothing } from 'lit-html';
import { guard } from 'lit-html/directives/guard.js';
import { live } from 'lit-html/directives/live.js';
import { repeat } from 'lit-html/directives/repeat.js';
import { t } from '/i18n.js';
import { elementsOf, foreign, type Markup } from '/utils/lit-draw.ts';
import { settingRowTemplate, switchTemplate } from '/settings/components.ts';
import { DEFAULT_MODULE_ACCENT, NAV_SECTIONS, NAV_SECTION_LABEL_KEYS } from '/shell/module-order.ts';
import { moduleIconHTML } from '/nav-icons.ts';
import { moduleAccentVar } from '/utils/module-accent.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { mobileCandidates, sectionRows, type KitchenChild, type NavigationRow } from './rows.ts';

export interface NavigationState {
  rows: NavigationRow[];
  /** Meine drei Plaetze in der unteren Leiste, wie sie dastehen. */
  mobile: string[];
  /** Das Modul, dessen Ausblendung gerade gespeichert wird. */
  busyId: string | null;
  savingPlaces: boolean;
}

/** Was das Blatt tut; die Zeilen melden ihre Id, die Plaetze ihre Nummer. */
export interface NavigationHands {
  hide: (id: string, shown: boolean) => void;
  step: (orderId: string, delta: number, fromMenu: boolean) => void;
  place: (index: number, orderId: string) => void;
}

/** Was der Schalter "In meiner Navigation" von einer Zeile, der Kueche oder einem ihrer Kinder braucht. */
type HideTarget = Pick<KitchenChild, 'id' | 'label' | 'enabled' | 'hidden'>;
type RowPosition = { index: number; total: number } | null;

/** Ein String-Baustein als Knoten, die stehen bleiben, solange sich `key` nicht aendert. */
const kept = (key: unknown[], markup: () => string) => guard(key, () => elementsOf(html`${foreign(markup())}`));
const moduleIcon = (icon: string) => kept([icon], () => moduleIconHTML(icon));
/* Die festen Zeichen auf demselben Weg: `render()` von lit zeichnet keine Lucide-Platzhalter aus, das tut
 * erst die Shell nach dem Oeffnen. Nach "Erneut versuchen" kommt sie nicht vorbei, und Griff wie Pfeil blieben leer. */
const grip = () => kept([], () => '<i data-lucide="grip-vertical" class="icon-md" aria-hidden="true"></i>');
const chevron = () => kept([], () => '<i data-lucide="chevron-down" class="settings-disclosure__icon" aria-hidden="true"></i>');

/** Das Label des Griffs: Objekt und Position, wie im Einkauf und in den Verwaltern. */
function handleLabel(name: string, index: number, total: number) {
  return `${t('shopping.reorderHandle', { name })}, ${t('shopping.reorderPosition', { index, total })}`;
}

/* D10 ZEILEN-ENDZONE (#2180, wie die Verwalter in #2152).
 *
 * Bis dahin stand VOR dem Symbol ein Griff, der nur mit der Maus zog (auf dem
 * Telefon ausgeblendet), daneben ein sichtbares Auf/Ab-Paar - zwei Ziele je
 * Zeile, die auf dem Telefon als zweite Zeile unter dem Titel standen. Jetzt
 * endet die Zeile wie jede andere Liste der App: [Ausblenden][Mehr][Griff].
 * Der Griff ist ein Knopf, die Pfeiltasten an ihm verschieben die Zeile;
 * Nach oben/Nach unten stehen im Mehr-Menue (Schalter, Screenreader ohne
 * Pfeiltasten). Eine Gruppe mit nur einer sortierbaren Zeile hat keine
 * Reihenfolge und zeigt weder Griff noch Menue.
 */
function rowEnd(row: NavigationRow, position: RowPosition): Markup {
  if (!row.sortable || !position) return nothing;
  // Allein in ihrer Gruppe (Finanzen: nur Budget) haelt die Zeile den Platz von
  // Mehr und Griff frei - ein leerer Platz, kein toter Knopf -, sonst stuende
  // ihr Schalter rechts neben der Schalterspalte aller anderen Gruppen.
  if (position.total < 2) {
    return html`
      <span class="row-action settings-module-row__slot" aria-hidden="true"></span>
      <span class="row-action list-row__drag settings-module-row__handle settings-module-row__slot" aria-hidden="true">
        ${kept([], () => '<i data-lucide="grip-vertical" class="icon-md"></i>')}
      </span>`;
  }
  const { index, total } = position;
  const [first, last] = [index === 1, index === total];
  return html`${kept([first, last], () => rowMenuHtml({
    id: `module-order-menu-${row.orderId}`,
    label: t('common.moreActionsNamed', { name: row.label }),
    items: [
      { action: 'module-move-up', icon: 'chevron-up', label: t('category.moveUpNamed', { name: row.label }), disabled: first },
      { action: 'module-move-down', icon: 'chevron-down', label: t('category.moveDownNamed', { name: row.label }), disabled: last },
    ],
  }))}
      <button type="button" class="row-action list-row__drag settings-module-row__handle" data-module-handle
              aria-label="${handleLabel(row.label, index, total)}" title="${t('shopping.reorderHandleHint')}"
              aria-keyshortcuts="ArrowUp ArrowDown">
        ${grip()}
      </button>`;
}

/** Die Endzone als ein Block: Ausblenden (falls vorhanden), dann Mehr und Griff. */
function endZone(row: NavigationRow, position: RowPosition, hide: Markup = nothing): Markup {
  const tail = rowEnd(row, position);
  if (hide === nothing && tail === nothing) return nothing;
  return html`<div class="settings-module-row__end">${hide}${tail}</div>`;
}

/* EIN BLATT, EINE REICHWEITE (#673, nachgeschärft nach der Critique vom 2026-08-16).
 *
 * Dieses Blatt gehört seit dem Umzug des Haushalts-Schalters nach `modules-active` ganz der
 * Person, die es öffnet: Reihenfolge, mobile Plätze und dieser Schalter wirken ausschliesslich
 * für sie. Seit R24 steht hier die geteilte Schalterbahn (`role="switch"`) in der positiven
 * Lesart: an = steht in meiner Navigation. Der Name ist STABIL und nennt sein Modul - ein
 * Umschalter trägt seinen Zustand nie zusätzlich im Namen -, und ein gesperrter Schalter nennt
 * seinen Grund über `aria-describedby` auf den Status-Chip derselben Zeile.
 *
 * Drittanbieter-Module tragen ihn nicht: `hidden_modules` prüft serverseitig gegen dieselbe
 * Allowlist wie der Haushalts-Schalter, und die kennt nur die eingebauten Slugs; ein Schalter,
 * dessen Wert der Server verwirft, wäre eine Zusage, die niemand einhält.
 *
 * Eine echte Vorlage statt fremdem Markup: die Zeile wird mit stehendem Schalter neu gezeichnet,
 * und ein neuer Knoten verlöre den Fokus.
 * Beide Bindungen des Zustands sind nötig: das Attribut ist der Anfangswert, die Eigenschaft gilt,
 * sobald jemand getippt hat.
 */
function hideSwitch(target: HideTarget, state: NavigationState, { label = '', describedBy = null }: { label?: string; describedBy?: string | null } = {}): Markup {
  const shown = !target.hidden;
  return switchTemplate({
    label: label || t('settings.modulesInMyNavigation', { module: target.label }),
    labelVisible: false,
    className: 'settings-module-hide',
    input: html`<input type="checkbox" role="switch" data-module-hide="${target.id}" aria-describedby=${describedBy ?? nothing}
        ?checked=${shown} .checked=${live(shown)} ?disabled=${!target.enabled}
        aria-busy=${state.busyId === target.id ? 'true' : nothing}>`,
  });
}

/* EIN STATUSKANAL JE ZEILE (Critique 2026-08-16, P0): ein Chip erscheint nur, wenn er etwas
 * erklärt - das Fehlen im Haushalt, das den Schalter sperrt. "Aktiviert" ist hier keine
 * Nachricht, und meine Ausblendung sagt der Schalter am Ende der Zeile; die Zeile tönt sich.
 */
function statusChip(row: NavigationRow): Markup {
  if (row.enabled) return nothing;
  return html`<span class="settings-module-status settings-module-status--disabled" id="module-status-${row.id}">${t('settings.thirdPartyModulesStatusDisabled')}</span>`;
}

const lockReason = (row: NavigationRow) => (row.enabled ? null : `module-status-${row.id}`);
/** Die Kennung einer sortierbaren Zeile; ohne sie zieht SortableJS sie nicht. */
const orderId = (row: NavigationRow) => (row.sortable ? row.orderId : nothing);

function rowClasses(row: NavigationRow, ...more: Array<string | false | undefined>) {
  return ['settings-module-row', 'settings-module-row--sortable', ...more,
    row.enabled ? 'settings-module-row--enabled' : 'settings-module-row--disabled',
    row.locked && 'settings-module-row--locked',
    row.hidden && row.enabled && 'settings-module-row--hidden',
    row.hasError && 'settings-module-row--error',
    !row.sortable && 'settings-module-row--fixed'].filter(Boolean).join(' ');
}

function builtInRow(row: NavigationRow, position: RowPosition, state: NavigationState): Markup {
  return html`
    <div class="${rowClasses(row)}" data-module-row-id="${row.orderId}" data-module-order-id=${orderId(row)} data-module-name=${row.sortable ? row.label : nothing}>
      <div class="settings-module-row__icon" style="--module-row-accent:${moduleAccentVar(row.id)}">
        ${moduleIcon(row.icon)}
      </div>
      <div class="settings-module-row__body">
        <div class="settings-module-row__title">
          <strong class="settings-module-row__name">${row.label}</strong>
          ${row.locked ? html`<span class="settings-module-origin">${t('settings.modulesBuiltInBadge')}</span>` : nothing}
          ${statusChip(row)}
        </div>
      </div>
      ${endZone(row, position, row.locked ? nothing : hideSwitch(row, state, { describedBy: lockReason(row) }))}
    </div>
  `;
}

/* DIE KÜCHE IST EIN EINTRAG UND VIER STATIONEN (Critique 2026-08-16, P2): die Kinder liegen in
 * derselben Ordnung wie ihre Elternzeile (Symbol und Beschriftung links, Schalter rechts), und
 * der Schalter der Gruppe hat seinen eigenen Namen, weil er vier Module auf einmal betrifft.
 */
function kitchenRow(row: NavigationRow, position: RowPosition, state: NavigationState): Markup {
  return html`
    <div class="${rowClasses(row, 'settings-module-row--kitchen')}" data-module-row-id="${row.orderId}" data-module-order-id=${orderId(row)} data-module-name=${row.sortable ? row.label : nothing}>
      <div class="settings-module-row__icon" style="--module-row-accent:${moduleAccentVar('kitchen')}">
        ${moduleIcon(row.icon)}
      </div>
      <div class="settings-module-row__body">
        <div class="settings-module-row__title">
          <strong class="settings-module-row__name">${row.label}</strong>
          ${statusChip(row)}
        </div>
        <button type="button" class="settings-disclosure__trigger settings-module-kitchen__trigger" aria-expanded="false" data-kitchen-expand>
          <span>${t('settings.kitchenActiveCount', { count: row.enabledChildren })}</span>
          ${chevron()}
        </button>
        <div class="settings-disclosure__panel settings-module-kitchen__children" data-kitchen-children hidden>
          ${row.children!.map((child) => html`
            <div class="settings-module-kitchen__child-row${child.hidden && child.enabled ? ' settings-module-kitchen__child-row--hidden' : ''}">
              <div class="settings-module-kitchen__child">
                ${moduleIcon(child.icon)}
                <span>${child.label}</span>
              </div>
              ${/* Kein Verweis auf einen Grund: die Kinder tragen keinen Status-Chip, und ein
                   `aria-describedby` ins Leere sagt der Hilfstechnik nichts (#790). */ hideSwitch(child, state)}
            </div>`)}
        </div>
      </div>
      ${endZone(row, position, hideSwitch(row, state, { label: t('settings.modulesKitchenInMyNavigation'), describedBy: lockReason(row) }))}
    </div>
  `;
}

function thirdPartyRow(row: NavigationRow, position: RowPosition): Markup {
  // Statuswort nur fuer die Abweichung, wie auf `modules-active` (Kanon
  // 2026-09-26): ein laufendes Drittmodul braucht kein gruenes „Aktiviert".
  const showStatus = row.hasError || !row.enabled || row.status !== t('settings.thirdPartyModulesStatusEnabled');
  return html`
    <div class="${rowClasses(row)}" data-module-row-id="${row.orderId}" data-module-order-id=${orderId(row)} data-module-name=${row.sortable ? row.label : nothing}>
      <div class="settings-module-row__icon" style="--module-row-accent:${row.accent || DEFAULT_MODULE_ACCENT}">
        ${moduleIcon(row.icon)}
      </div>
      <div class="settings-module-row__body">
        <div class="settings-module-row__title">
          <strong class="settings-module-row__name">${row.label}</strong>
          <span class="settings-module-origin">${t('settings.modulesExternalBadge')}</span>
          ${showStatus ? html`<span class="settings-module-status ${row.hasError ? 'settings-module-status--error' : 'settings-module-status--disabled'}">${row.status}</span>` : nothing}
        </div>
        ${row.error ? html`<p class="form-error" role="alert">${row.error}</p>` : nothing}
      </div>
      ${endZone(row, position)}
    </div>
  `;
}

/** Die Zeilen einer Gruppe samt Position unter den sortierbaren (1-basiert). */
export function groupRows(rows: NavigationRow[], state: NavigationState): Markup {
  const sortable = rows.filter((row) => row.sortable);
  const drawRow = (row: NavigationRow) => {
    const position = row.sortable ? { index: sortable.indexOf(row) + 1, total: sortable.length } : null;
    if (row.type === 'kitchen') return kitchenRow(row, position, state);
    // Drittanbieter-Zeilen erreichen Mitglieder nie: /modules?admin=1 wird für sie nicht abgefragt.
    return row.type === 'third-party' ? thirdPartyRow(row, position) : builtInRow(row, position, state);
  };
  return html`${repeat(rows, (row) => row.orderId, drawRow)}`;
}

function desktopGroup(section: number, state: NavigationState): Markup {
  const rows = sectionRows(state.rows, section);
  if (!rows.length) return nothing;
  return html`
    <section class="settings-navigation-group" data-module-section="${section}">
      <h3 class="settings-navigation-group__title">${t(NAV_SECTION_LABEL_KEYS[section])}</h3>
      <div class="row-carrier settings-modules-list settings-modules-list--sortable" data-module-list>
        ${groupRows(rows, state)}
      </div>
    </section>
  `;
}

/* DIE DREI PLAETZE SIND EINE KARTE MIT DREI OPTIONSZEILEN (R24, Critique
 * G6-Einst-P3-2): „Position 1" links, die randlose Auswahl mit dem Wert rechts,
 * wie Sprache oder Region. Jedes Modul steht an einem Platz; an den anderen ist
 * es zu sehen, aber nicht waehlbar. */
function mobilePlace(index: number, state: NavigationState, place: NavigationHands['place']): Markup {
  const id = `mobile-nav-slot-${index + 1}`;
  const selected = state.mobile[index] ?? '';
  const elsewhere = new Set(state.mobile.filter((_, slot) => slot !== index));
  const option = (value: string, label: string, taken = false) => html`
          <option value="${value}" ?selected=${value === selected} .selected=${live(value === selected)} ?disabled=${taken}>${label}</option>`;
  return settingRowTemplate({
    label: t('settings.mobileNavigationSlotLabel', { position: index + 1 }),
    labelFor: id,
    className: 'settings-mobile-nav-slot',
    control: html`<select class="form-input" id="${id}" data-mobile-nav-slot ?disabled=${!selected || state.savingPlaces}
        @change=${(event: Event) => place(index, (event.currentTarget as HTMLSelectElement).value)}>
        ${selected ? nothing : option('', t('settings.mobileNavigationEmptyOption'))}
        ${repeat(mobileCandidates(state.rows), (row) => row.orderId, (row) => option(row.orderId, row.label, elsewhere.has(row.orderId)))}
      </select>`,
  });
}

/** Der Schalter meldet `change`, nicht `click`: ein Klick auf seine Bahn laeuft ueber das umschliessende Label. */
function onChange(event: Event, hands: NavigationHands) {
  const box = (event.target as Element).closest<HTMLInputElement>('[data-module-hide]');
  if (box) hands.hide(box.dataset.moduleHide!, box.checked);
}

/** Pfeil hoch/runter am fokussierten Griff. */
function onKeydown(event: KeyboardEvent, hands: NavigationHands) {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  const row = (event.target as Element).closest('[data-module-handle]')?.closest<HTMLElement>('[data-module-order-id]');
  if (!row) return;
  event.preventDefault();
  hands.step(row.dataset.moduleOrderId!, event.key === 'ArrowUp' ? -1 : 1, false);
}

/** Nach oben/Nach unten aus dem Mehr-Menue. */
function onClick(event: Event, hands: NavigationHands) {
  const item = (event.target as Element).closest<HTMLButtonElement>('[data-action="module-move-up"], [data-action="module-move-down"]');
  const row = item?.closest<HTMLElement>('[data-module-order-id]');
  if (!item || item.disabled || !row) return;
  hands.step(row.dataset.moduleOrderId!, item.dataset.action === 'module-move-up' ? -1 : 1, true);
}

export function navigationSheet(state: NavigationState, hands: NavigationHands): Markup {
  return html`
    <section class="settings-section">
      <section class="settings-navigation-panel">
        <h2 class="settings-navigation-panel__title">${t('settings.mobileNavigationTitle')}</h2>
        <p class="form-hint">${t('settings.mobileNavigationHint')}</p>
        <div class="row-carrier settings-group settings-mobile-nav-slots">
          ${[0, 1, 2].map((index) => mobilePlace(index, state, hands.place))}
        </div>
      </section>
      <section class="settings-navigation-panel">
        <h2 class="settings-navigation-panel__title">${t('settings.desktopNavigationTitle')}</h2>
        <p class="form-hint">${t('settings.desktopNavigationHint')}</p>
        <p class="form-hint">${t('settings.modulesDragHint')}</p>
        <p class="form-hint">${t('settings.modulesHiddenScopeHint')}</p>
        <div class="settings-navigation-groups" id="module-toggles"
          @change=${(event: Event) => onChange(event, hands)}
          @keydown=${(event: KeyboardEvent) => onKeydown(event, hands)}
          @click=${(event: Event) => onClick(event, hands)}
        >${NAV_SECTIONS.map((section) => desktopGroup(section, state))}</div>
      </section>
    </section>
  `;
}
