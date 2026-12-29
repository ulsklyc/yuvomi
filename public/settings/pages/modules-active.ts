/**
 * Blatt: Einstellungen -> Module -> Aktive Module (adminOnly)
 *
 * WARUM ES DIESES BLATT GIBT (Critique 2026-08-16, P0).
 * Die Schalter standen bis dahin auf `Persoenlich -> Navigation`, inline hinter
 * `isAdmin` versteckt. Das war ein Rest aus der Zeit, als das ganze Blatt unter
 * *Module* lag: als die Reihenfolge per-user wurde, zog das Blatt zu den
 * persoenlichen Einstellungen um und nahm den haushaltweiten Schalter mit.
 *
 * Ertraeglich war das, solange eine Zeile genau ein Bedienelement trug. Mit dem
 * persoenlichen Ausblenden (#673) standen darin ZWEI - zwoelf Pixel
 * auseinander, beide unbeschriftet, mit sehr verschiedener Reichweite: der eine
 * raeumt meine Navigation auf, der andere nimmt sechs Personen ein Modul weg,
 * ohne Rueckfrage und ohne Ruecknahme. Der Unterschied stand nirgends in der
 * Oberflaeche, nur im Quelltext.
 *
 * Die Trennung loest das an der Wurzel statt mit Beschriftung: ein Blatt, eine
 * Reichweite. Hier entscheidet der Haushalt, was es gibt; drueben entscheidet
 * jede Person, was sie sehen will.
 *
 * EIN DRITTMODUL WIRD HIER GEPRUEFT, BEVOR ES ANGEHT. Seit Module aus den
 * Einstellungen installiert werden (modules-install.ts), kommen sie
 * ausgeschaltet an; ihre Zeile traegt deshalb Details (Kennung, Version,
 * Quelle, bei GitHub der installierte Commit und nach einem Ersetzen der Link
 * auf die Aenderungen, Installationszeitpunkt, wer installiert hat, Ordner)
 * und - nur bei einem Modul, das die Oberflaeche selbst installiert hat, und nur solange
 * der Server das Loeschen auch annimmt - einen Loeschen-Knopf. Einen von Hand
 * kopierten Ordner loescht der Server nicht (Review zu PR #1671: er kann ein
 * Checkout mit offener Arbeit sein), und mit ausgeschaltetem
 * MODULES_ALLOW_WEB_INSTALL lehnt er jedes Loeschen ab (deleteOffered).
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { confirmModal } from '/components/modal/index.ts';
import { refocusAfterRender } from '/components/dialog-focus.ts';
import { hintFoldMarkup } from '/utils/fold-markup.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { emptyStateEl } from '/utils/empty-state.ts';
import { getPreferences, resetPreferencesCache, savePreferences, type Preferences } from '/settings/preferences-cache.ts';
import { bindDisclosure, thirdPartyStatusLabel } from '/settings/components.ts';
import { toggleRowHtml } from '/components/toggle-row.ts';
import {
  BUILT_IN_MODULES,
  DEFAULT_MODULE_ACCENT,
  KITCHEN_CHILD_IDS,
  KITCHEN_CHILD_LABEL_KEYS,
  NAV_SECTION,
  NAV_SECTIONS,
  NAV_SECTION_LABEL_KEYS,
  moduleSection,
} from '/shell/module-order.ts';
import { refreshThirdPartyModules, setDisabledModules } from '/shell/modules.ts';
import { navigate } from '/shell/navigation.ts';
import { MODULE_ICON, moduleIconHTML } from '/nav-icons.ts';
import { moduleAccentVar } from '/utils/module-accent.ts';
import { moduleDisplayLabel } from '/utils/extension-i18n.ts';
import { deleteErrorText, installErrorText } from '/settings/module-install-errors.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';
import { moduleDetails, type DetailedModule } from './modules-active/module-details.ts';

type ThirdPartyModule = DetailedModule & {
  name?: string;
  enabled?: boolean;
  status?: string;
  icon?: string;
  accent?: string;
  error?: string;
  menu?: { icon?: string; show?: boolean; labelKey?: string; label?: string } | null;
};

type InstallInfo = { webInstall?: unknown; writable?: unknown; persistent?: unknown } | null | undefined;

type KitchenChild = { id: string; label: string; icon: string; enabled: boolean };

type ModuleRow = {
  type: 'built-in' | 'kitchen' | 'third-party';
  id: string;
  section: number;
  label: string;
  icon: string;
  enabled?: boolean;
  status?: string;
  error?: string;
  toggleDisabled?: boolean;
  hasError?: boolean;
  accent?: string;
  deletable?: boolean;
  module?: ThirdPartyModule;
  children?: KitchenChild[];
  enabledChildren?: number;
};

const INSTALL_MODULE_PATH = '/settings/modules/install';

// Dieselbe Regel wie MODULE_ID_RE in server/services/module-capabilities.js.
// Ein Ordner, dessen Name keine gueltige Kennung ist, erscheint als Fehlerzeile
// unter seinem Ordnernamen - und den lehnt DELETE als `bad_id` ab. Ein Knopf,
// der nur scheitern kann, wird gar nicht erst angeboten.
const DELETABLE_MODULE_ID_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

/** Ob die Kennung eine ist, die DELETE ueberhaupt annimmt (sonst 400 bad_id). */
export function isDeletableModuleId(id: unknown) {
  return typeof id === 'string' && DELETABLE_MODULE_ID_RE.test(id);
}

/** Ob ein Modul einen Installationsdatensatz (`.yuvomi-install.json`) traegt. */
function hasInstallRecord(module: { install?: unknown } | null | undefined) {
  return Boolean(module?.install) && typeof module!.install === 'object';
}

/**
 * Ob ein Drittmodul von sich aus loeschbar ist: eine gueltige Kennung UND ein
 * Installationsdatensatz. Die Oberflaeche loescht nur, was sie selbst
 * installiert hat; einen von Hand kopierten Ordner lehnt DELETE mit 409
 * `not_web_installed` ab (seit Review Runde 4 auch jedes Ersetzen ueber die
 * Install-Routen), und einen Knopf, der nur scheitern kann, gibt es nicht.
 * Die Details sagen stattdessen "Auf den Server kopiert". Ob der Server das
 * Loeschen gerade ueberhaupt annimmt, entscheidet dazu deleteOffered().
 */
export function isDeletableModule(module: { id?: unknown; install?: unknown } | null | undefined) {
  return isDeletableModuleId(module?.id) && hasInstallRecord(module);
}

/**
 * Ob der Server ein Loeschen aus den Einstellungen gerade annimmt - aus
 * GET /modules/install/info, derselben Antwort, nach der das Install-Blatt
 * seine Knoepfe richtet (Review Runde 4 zu PR #1671): mit nicht gesetztem
 * MODULES_ALLOW_WEB_INSTALL (`webInstall: false`, der Normalfall, und der
 * Zustand, nachdem ein Betreiber den Schalter wieder zurueckgenommen hat)
 * endet jeder Klick in 403 `module_web_install_disabled`, bei einem
 * schreibgeschuetzten Ordner (`writable: false`) in 503. Nur ein sicheres
 * `webInstall: true` zaehlt; eine fehlende oder gescheiterte Antwort (`null`,
 * aelterer Server) heisst "unbekannt" und damit: kein Knopf. `persistent`
 * spielt hier keine Rolle - loeschen geht auch im Container-Layer.
 */
export function deleteOffered(info: InstallInfo) {
  return info?.webInstall === true && info?.writable !== false;
}

/**
 * Zeilen in derselben Reihenfolge und Gruppierung wie die Navigation - nur
 * ohne Sortierung. `info` ist die Antwort von GET /modules/install/info oder
 * null.
 */
function buildRows(preferences: Preferences, thirdPartyModules: ThirdPartyModule[], info: InstallInfo) {
  const disabled = new Set(Array.isArray(preferences.disabled_modules) ? preferences.disabled_modules : []);
  const offerDelete = deleteOffered(info);
  const rows: ModuleRow[] = [];

  for (const module of BUILT_IN_MODULES) {
    if (KITCHEN_CHILD_IDS.includes(module.id) || module.locked) continue;
    rows.push({
      type: 'built-in',
      id: module.id,
      section: moduleSection(module.id),
      label: t(module.labelKey),
      icon: MODULE_ICON[module.id as keyof typeof MODULE_ICON],
      enabled: !disabled.has(module.id),
    });
  }

  const children = KITCHEN_CHILD_IDS.map((id) => ({
    id,
    label: t(KITCHEN_CHILD_LABEL_KEYS[id]),
    icon: MODULE_ICON[id as keyof typeof MODULE_ICON],
    enabled: !disabled.has(id),
  }));
  const enabledChildren = children.filter((child) => child.enabled).length;
  rows.push({
    type: 'kitchen',
    id: 'kitchen',
    section: NAV_SECTION.household,
    label: t('nav.kitchen'),
    icon: MODULE_ICON.kitchen,
    children,
    enabledChildren,
    enabled: enabledChildren > 0,
  });

  for (const module of thirdPartyModules) {
    rows.push({
      type: 'third-party',
      id: module.id,
      section: NAV_SECTION.customModules,
      label: moduleDisplayLabel(module),
      icon: module.menu?.icon || module.icon || 'box',
      enabled: module.enabled && module.status === 'enabled',
      status: module.menu?.show === false ? t('settings.modulesMenuDisabled') : thirdPartyStatusLabel(module),
      error: module.error,
      toggleDisabled: module.status === 'error',
      hasError: module.status === 'error',
      accent: module.accent,
      deletable: offerDelete && isDeletableModule(module),
      module,
    });
  }

  return rows;
}

/** Die Schalter des Blatts: jedes eingebaute Modul, die Kueche mit ihren vier Kindern. */
const switches = (rows: ModuleRow[]) => rows.flatMap<{ id: string; enabled?: boolean }>((row) => row.children ?? (row.type === 'built-in' ? [row] : []));

/**
 * Das Statuswort einer Modulzeile - nur fuer die ABWEICHUNG (Komponenten-Kanon,
 * 2026-09-26). Bis dahin trug jede eingeschaltete Zeile ein gruenes
 * „Aktiviert" neben ihrem gehakten Schalter: vierzehnmal dieselbe Aussage in
 * zwei Formen, und die eine Zeile, die anders war, ging darin unter. Der
 * Schalter sagt „an"; ein Wort steht nur, wo er etwas nicht sagt - ein
 * abgeschaltetes Modul (der Schalter allein ist mobil ein kleiner grauer
 * Strich), ein Fehler oder ein Drittmodul, das an ist, aber nicht im Menue.
 */
function statusChip(row: ModuleRow): Markup {
  const word = row.type === 'third-party' ? row.status : t('settings.thirdPartyModulesStatusDisabled');
  const running = row.enabled && (row.type !== 'third-party' || word === t('settings.thirdPartyModulesStatusEnabled'));
  if (running && !row.hasError) return nothing;
  return html`<span class="settings-module-status ${row.hasError ? 'settings-module-status--error' : 'settings-module-status--disabled'}">${word}</span>`;
}

function kitchenRooms(row: ModuleRow): Markup {
  return html`
    <button type="button" class="settings-disclosure__trigger settings-module-kitchen__trigger" aria-expanded="false" data-kitchen-expand>
      <span>${t('settings.kitchenActiveCount', { count: row.enabledChildren })}</span>
      <i data-lucide="chevron-down" class="settings-disclosure__icon" aria-hidden="true"></i>
    </button>
    <div class="settings-disclosure__panel settings-module-kitchen__children" data-kitchen-children hidden>
      ${row.children!.map((child) => foreign(toggleRowHtml({
        control: 'switch',
        label: child.label,
        checked: child.enabled,
        className: 'settings-module-kitchen__child',
        icon: child.icon,
        attrs: { 'data-kitchen-child-toggle': child.id },
      })))}
    </div>`;
}

/**
 * Loeschen gibt es nur fuer Drittmodule, die von hier aus installiert wurden
 * (isDeletableModule), und nur solange der Server es annimmt (deleteOffered):
 * eingebaute sind Teil der App, von Hand kopierte gehoeren dem Server. Es steht
 * als Eintrag mit Wort hinter dem Mehr-Knopf der Zeile, kein sichtbarer
 * Papierkorb (Komponenten-Kanon, row-danger-visible).
 */
const deleteMenu = (row: ModuleRow): Markup => html`
      <div class="row-actions settings-module-row__actions">
        ${foreign(rowMenuHtml({
          id: moduleMenuId(row.id),
          label: t('common.moreActionsNamed', { name: row.label }),
          items: [
            {
              action: 'delete-module',
              icon: 'trash-2',
              label: t('common.delete'),
              danger: true,
              attrs: { 'data-module-delete': row.id, 'data-module-name': row.label },
            },
          ],
        }))}
      </div>`;

const rowClass = (row: ModuleRow) => ['settings-module-row', 'settings-module-row--fixed', row.deletable && 'settings-module-row--menu',
  row.enabled ? 'settings-module-row--enabled' : 'settings-module-row--disabled',
  row.hasError && 'settings-module-row--error'].filter(Boolean).join(' ');

const rowError = (row: ModuleRow): Markup => (row.error ? html`<p class="form-error" role="alert">${row.error}</p>` : nothing);

function moduleRow(row: ModuleRow): Markup {
  const custom = row.type === 'third-party';
  // Ein Drittanbieter-Modul bringt seine Farbe als Wert mit, ein eingebautes
  // holt sie aus dem geteilten Auflöser - beide landen in derselben Property.
  // Ohne den zweiten Zweig fiel jede eingebaute Zeile auf --color-accent
  // zurück, siehe utils/module-accent.ts.
  const accent = custom ? (row.accent || DEFAULT_MODULE_ACCENT) : moduleAccentVar(row.id);
  return html`
    <div class="${rowClass(row)}" data-module-row-id="${row.id}">
      <div class="settings-module-row__icon" style=${accent ? `--module-row-accent:${accent}` : nothing}>
        ${foreign(moduleIconHTML(row.icon))}
      </div>
      <div class="settings-module-row__body">
        <div class="settings-module-row__title">
          <strong class="settings-module-row__name">${row.label}</strong>
          ${custom ? html`<span class="settings-module-origin">${t('settings.modulesExternalBadge')}</span>` : nothing}
          ${statusChip(row)}
        </div>
        ${rowError(row)}
        ${row.type === 'kitchen' ? kitchenRooms(row) : nothing}
      </div>
      ${/* Die Kueche traegt keinen eigenen Schalter: sie IST ihre vier Kinder, und ein
           fuenfter darueber koennte nur wiederholen, was sie zusammen sagen. */
      row.type === 'kitchen' ? nothing : foreign(toggleRowHtml({
        control: 'switch',
        label: t('settings.modulesEnableForHousehold', { module: row.label }),
        checked: row.enabled,
        disabled: row.toggleDisabled,
        className: 'settings-module-row__toggle',
        labelVisible: false,
        attrs: { [custom ? 'data-third-party-module-toggle' : 'data-built-in-module-toggle']: row.id },
      }))}
      ${row.deletable ? deleteMenu(row) : nothing}
      ${row.module ? moduleDetails(row.module) : nothing}
    </div>
  `;
}

function moduleGroup(section: number, content: Markup): Markup {
  return html`
    <section class="settings-navigation-group" data-module-section="${section}">
      <h3 class="settings-navigation-group__title">${t(NAV_SECTION_LABEL_KEYS[section])}</h3>
      ${content}
    </section>
  `;
}

/**
 * Brings the drawn rows up to `rows` without drawing the sheet again (#3967): after a switch the
 * scroll position, the focus and what is unfolded stay. The switches are not touched here.
 */
function updateRows(container: HTMLElement, rows: ModuleRow[]) {
  for (const row of rows) {
    const element = container.querySelector<HTMLElement>(`[data-module-row-id="${CSS.escape(row.id)}"]`);
    if (!element) continue;
    element.className = rowClass(row);
    const title = element.querySelector('.settings-module-row__title')!;
    title.querySelector('.settings-module-status')?.remove();
    draw(title, statusChip(row), 'beforeend');
    const body = element.querySelector('.settings-module-row__body')!;
    body.querySelector(':scope > .form-error')?.remove();
    draw(title, rowError(row), 'afterend');
    const count = element.querySelector('[data-kitchen-expand] span');
    if (count) count.textContent = t('settings.kitchenActiveCount', { count: row.enabledChildren });
  }
}

/**
 * Noch kein Drittmodul: statt einer fehlenden Gruppe ein Hinweis mit dem Weg
 * zum Installieren. Kompakt und ohne eigene Ueberschrift - die Gruppe nennt den
 * Zusammenhang schon ("Eigene Module").
 */
const noCustomModules = (): Markup => moduleGroup(NAV_SECTION.customModules, html`${emptyStateEl({
  compact: true,
  description: t('settings.installModuleEmptyHint'),
  action: {
    label: t('settings.pageInstallModule'),
    icon: 'package-plus',
    tone: 'secondary',
    onClick: () => { navigate(INSTALL_MODULE_PATH); },
  },
})}`);

/**
 * Save-Payload dieses Blatts: NUR der haushaltweite Schalter, als kompletter Satz
 * abgeschalteter Slugs.
 *
 * Weder `module_order` noch `hidden_modules` gehoeren hierher - beide sind
 * per-user, und ein adminOnly-Blatt, das sie schreibt, ist genau der Fall, den
 * `test:settings-admin-gate` sucht: jeder darf sie setzen, nur erreicht sie
 * niemand ausser der Adminin.
 */
export function buildActiveModulesPayload(disabledIds: Iterable<string>) {
  return { disabled_modules: [...new Set(disabledIds)] };
}

/**
 * Schalter-Persistenz mit Ruecknahme: sperrt den Input waehrend des Speicherns,
 * stellt bei Fehlschlag den vorherigen Zustand wieder her und rendert NUR nach
 * erfolgreichem Speichern neu.
 *
 * Die Trennung der beiden Fehlerfaelle ist der Punkt: ein fehlgeschlagener
 * Re-Render darf den Schalter NICHT zuruecksetzen, denn gespeichert ist da
 * bereits. Diese Funktion zog mit dem Haushalts-Schalter von der Navigation
 * hierher und verlor beim Umzug ihre drei Tests - der Fehlerpfad des einzigen
 * Blatts, das ein Modul fuer alle abschaltet, stand danach ungeprueft da
 * (Review zu PR #790).
 */
export async function persistHouseholdToggle(input: { checked: boolean; disabled: boolean }, enabled: boolean, save: () => Promise<unknown>, rerender: () => Promise<unknown>) {
  input.disabled = true;
  try {
    await save();
  } catch (error) {
    input.checked = !enabled;
    input.disabled = false;
    throw error;
  }
  await rerender();
}

/** Ein `reason` hat seinen eigenen Satz; ohne ihn der Satz der App, nie der Text des Servers (#1909). */
const refusalText = (error: unknown, sentence: (error: unknown) => string) => (
  (error as { data?: { reason?: string } })?.data?.reason ? sentence(error) : errorSentence(error)
);

/**
 * What the sheet knows of the built-in modules. `disabled` is what it shows, `confirmed` what the
 * server said last, `touched` the switch that was used last with the focus on it.
 */
type SwitchState = { disabled: Set<string>; confirmed: string[]; touched: HTMLInputElement | null };

/**
 * Every save sends the whole list for the household, so the saves go one after another and each
 * changes only its own module on `confirmed`: a refused switch is never carried by another save, and
 * no save undoes another. Beyond the sheet, because it can be left and opened again meanwhile.
 */
let saving: Promise<unknown> = Promise.resolve();
/** The switches that are being saved, apart from `disabled`: a repaired module is locked too. */
const savingInputs = new Set<HTMLInputElement>();
/** The module lists that were asked for, in order. An older answer is not drawn. */
let readSeq = 0;
let drawnSeq = 0;
/**
 * After this long without an answer the next one goes ahead. Whether the server took the late one is
 * open then, so the next one asks for the list first (`unanswered`), and only the last preferences
 * save that was sent (`newestPut`) says what is confirmed. A failed one is asked about as well
 * (`unsure`): the server may have taken it and only the answer was lost.
 */
const SAVE_WAIT_MS = 8000;
let unanswered = 0;
let newest = 0;
let newestPut = 0;
let unsure = false;

/** Waits until nothing is being saved any more, not even what was switched meanwhile. */
async function allSaved() {
  for (let last: unknown = null; last !== saving;) {
    last = saving;
    await last;
  }
}

/**
 * Schaltet ein Modul fuer den Haushalt um, nach den Schaltern, die noch speichern.
 *
 * Einschalten kann mit einem `reason` scheitern, den die Install-Saetze schon kennen (Review Runde 4
 * zu PR #1671): 409 `busy`, solange eine Installation oder ein Loeschen laeuft (die Freigabe nimmt
 * dieselbe Sperre), 503 `not_writable`, wenn der Datensatz im Modulordner nicht geschrieben werden
 * kann, 403 `module_session_required` fuer ein Token.
 */
async function switchModule(input: HTMLInputElement, state: SwitchState, rerender: (refused?: boolean) => Promise<void>) {
  const { builtInModuleToggle, kitchenChildToggle, thirdPartyModuleToggle } = input.dataset;
  const own = builtInModuleToggle ?? kitchenChildToggle;
  const enabled = input.checked;
  const note = (on: boolean) => { if (own) state.disabled[on ? 'delete' : 'add'](own); };
  note(enabled);
  // Disabling the switch takes the focus from it; it goes back unless it moved on meanwhile.
  const focused = document.activeElement === input;
  if (focused) state.touched = input;
  input.disabled = true;
  savingInputs.add(input);
  let switched = false;
  const save = async () => {
    const mine = ++newest;
    if (unanswered > 1 || unsure) {
      resetPreferencesCache();
      const { disabled_modules: ids } = await getPreferences();
      // A later switch went ahead meanwhile: this list is out of date, and nothing was sent yet.
      if (mine !== newest) throw new Error('superseded');
      state.confirmed = ids ?? state.confirmed;
    }
    if (thirdPartyModuleToggle) {
      await api.patch(`/modules/${encodeURIComponent(thirdPartyModuleToggle)}`, { enabled });
      switched = true;
      await refreshThirdPartyModules();
      // The module is switched; the list is with a later switch by now and stays with it.
      if (mine !== newest) return;
    }
    const others = state.confirmed.filter((id) => id !== own);
    const payload = buildActiveModulesPayload(own && !enabled ? [...others, own] : others);
    const myPut = ++newestPut;
    const response = await savePreferences(payload);
    if (myPut === newestPut) {
      // A sheet that was opened meanwhile does not know this save: its next one asks first.
      unsure = !input.isConnected;
      state.confirmed = response?.data?.disabled_modules ?? payload.disabled_modules;
      setDisabledModules(state.confirmed);
    }
    showToast(t('settings.thirdPartyModulesSaved'), 'success');
  };
  const turn = saving.then(() => {
    unanswered += 1;
    return persistHouseholdToggle(input, enabled, () => save()
      .catch((error) => { unsure = true; throw error; })
      .finally(() => { unanswered -= 1; }), () => rerender());
  });
  saving = saving.then(() => new Promise<void>((resolve) => {
    const limit = setTimeout(resolve, SAVE_WAIT_MS);
    const done = () => { clearTimeout(limit); resolve(); };
    turn.then(done, done);
  }));
  try {
    await turn;
  } catch (error) {
    if (own && input.checked !== enabled) {
      // Not simply back: another device may have switched it meanwhile.
      input.checked = !state.confirmed.includes(own);
      note(input.checked);
    }
    showToast(refusalText(error, installErrorText), 'danger');
    // The module is switched, only the list was not saved: show what the server says.
    if (switched && input.checked !== enabled) await rerender(true);
  }
  savingInputs.delete(input);
  if (focused && state.touched === input && (!document.activeElement || document.activeElement === document.body)) input.focus({ preventScroll: true });
}

/**
 * Wohin der Fokus nach dem Loeschen geht. Die Zeile samt Knopf ist weg, und der
 * allgemeine Rueckfall (`refocusAfterRender()`) kennt nur die Seitenwurzel - von
 * dort muesste man sich durch das ganze Blatt zurueckarbeiten. Also explizit:
 * der Mehr-Knopf der naechsten loeschbaren Drittmodul-Zeile (sonst der
 * vorigen) - der Eintrag selbst steht im geschlossenen Menue und nimmt keinen
 * Fokus an -, und war es das letzte, die Ueberschrift der Gruppe "Eigene Module".
 */
export function focusAfterModuleDelete(container: HTMLElement, neighbourIds: string[]) {
  for (const id of neighbourIds) {
    const target = container.querySelector<HTMLElement>(`[popovertarget="${moduleMenuId(id)}"]`);
    if (target) {
      target.focus();
      return target;
    }
  }
  const heading = container.querySelector<HTMLElement>(`[data-module-section="${NAV_SECTION.customModules}"] h3`);
  if (heading) {
    heading.setAttribute('tabindex', '-1');
    heading.focus();
  }
  return heading;
}

/** Panel-ID des Zeilenmenues; die Kennung ist geprueft (isDeletableModuleId). */
function moduleMenuId(id: string) {
  return `module-menu-${id}`;
}

/** Die loeschbaren Drittmodule neben `id`, in der Reihenfolge, in der der Fokus sie versucht. */
function deleteNeighbours(rows: ModuleRow[], id: string) {
  const ids = rows.filter((row) => row.deletable).map((row) => row.id);
  const at = ids.indexOf(id);
  return [...ids.slice(at + 1, at + 2), ...ids.slice(Math.max(0, at - 1), at)];
}

/**
 * Ein Drittmodul loeschen: Rueckfrage, DELETE, Katalog neu laden, Blatt neu bauen.
 *
 * `data-busy` haelt einen zweiten Klick auf denselben Knopf fern, solange der
 * erste laeuft (Doppelklick, Enter-Wiederholung): sonst stuenden zwei
 * Rueckfragen uebereinander, und die zweite schickte ein DELETE fuer ein
 * Modul, das es nicht mehr gibt. Kein `disabled`: ein deaktivierter Knopf nimmt
 * den Fokus nicht an, den die Rueckfrage beim Abbrechen zurueckgibt.
 */
async function deleteThirdPartyModule(container: HTMLElement, rows: ModuleRow[], button: HTMLButtonElement) {
  if (button.dataset.busy === 'true') return;
  button.dataset.busy = 'true';
  button.setAttribute('aria-disabled', 'true');
  const release = () => {
    delete button.dataset.busy;
    button.removeAttribute('aria-disabled');
  };
  const id = button.dataset.moduleDelete as string;
  const name = button.dataset.moduleName || id;
  const ok = await confirmModal(t('settings.moduleDeleteConfirm', { name }), {
    danger: true,
    confirmLabel: t('common.delete'),
    detail: t('settings.moduleDeleteDetail', { id }),
  });
  if (!ok) {
    release();
    return;
  }
  try {
    await api.delete(`/modules/${encodeURIComponent(id)}`);
  } catch (error) {
    release();
    // Dieselbe Abbildung wie beim Installieren, bis auf den Satz zu
    // not_web_installed: not_found, not_a_module, not_web_installed,
    // module_session_required und module_web_install_disabled sagen dem Admin
    // etwas, der Servertext nur auf Englisch.
    showToast(refusalText(error, deleteErrorText), 'danger');
    return;
  }
  try {
    await refreshThirdPartyModules();
  } catch (error) {
    console.warn('[Settings] Module catalog refresh failed:', error);
  }
  // Der Neuaufbau ersetzt den Knopf; seine Sperre geht mit ihm.
  await render(container);
  // Erst das eigene Ziel: der Nachbar ist naeher als alles, was der allgemeine
  // Rueckfall kennt. Danach refocusAfterRender() als Netz - es tut nichts,
  // solange der Fokus sitzt, und faengt nur den Fall, dass er doch auf <body>
  // gelandet ist (keine Ueberschrift, weil das Laden scheiterte).
  focusAfterModuleDelete(container, deleteNeighbours(rows, id));
  refocusAfterRender();
  showToast(t('settings.moduleDeleted', { name }), 'success');
}

function renderPage(container: HTMLElement, preferences: Preferences, thirdPartyModules: ThirdPartyModule[], installInfo: InstallInfo, noneInstalled: boolean) {
  const rows = buildRows(preferences, thirdPartyModules, installInfo);
  const disabled = new Set(switches(rows).filter((entry) => !entry.enabled).map((entry) => entry.id));
  let modules = thirdPartyModules;
  const state: SwitchState = { disabled, confirmed: [...disabled], touched: null };
  const switchFor = (id: string) => container.querySelector<HTMLInputElement>(`:is([data-built-in-module-toggle="${id}"], [data-kitchen-child-toggle="${id}"])`);

  // After a save the sheet stays as it stands; only what the switch changed is drawn again.
  const afterSwitch = async (input: HTMLInputElement, refused = false) => {
    const extra = input.dataset.thirdPartyModuleToggle;
    if (extra) {
      const mine = ++readSeq;
      const list = await api.get('/modules?admin=1').then((res) => res?.data as ThirdPartyModule[]).catch(() => null);
      // Without the list the row cannot say what the module is now: load the sheet again, once
      // nothing is being saved. Not after a refusal: then nothing else would load either.
      if (!list) {
        if (refused) return;
        void allSaved().then(() => { if (input.isConnected) return render(container); });
        return;
      }
      // The sheet is gone: its list must not pass for one that the open sheet has drawn.
      if (!input.isConnected) return;
      const drawCustom = (box: HTMLInputElement, module: ThirdPartyModule) => {
        box.checked = Boolean(module.enabled && module.status === 'enabled');
        box.disabled = module.status === 'error';
      };
      // A later switch drew its own list meanwhile. This one is older: only draw
      // this switch from the list already drawn, which skipped it while saving.
      if (mine < drawnSeq) {
        const current = modules.find((module) => module.id === extra);
        if (current) drawCustom(input, current);
        return;
      }
      drawnSeq = mine;
      modules = list;
      for (const module of modules) {
        const box = container.querySelector<HTMLInputElement>(`[data-third-party-module-toggle="${CSS.escape(module.id)}"]`);
        // Another switch that is being saved keeps what was set on it. This one
        // is drawn, and so is a locked one that is not being saved: an error.
        if (!box || (savingInputs.has(box) && box !== input)) continue;
        drawCustom(box, module);
      }
    } else {
      input.disabled = false;
    }
    // The saved list shows what others switched meanwhile. A switch that waits or is still saving
    // keeps what was set on it.
    for (const { id } of switches(rows)) {
      const box = switchFor(id);
      if (!box || box.disabled) continue;
      box.checked = !state.confirmed.includes(id);
      disabled[box.checked ? 'delete' : 'add'](id);
    }
  };

  const onChange = (event: Event) => {
    const input = (event.target as Element).closest<HTMLInputElement>(
      '[data-built-in-module-toggle], [data-third-party-module-toggle], [data-kitchen-child-toggle]',
    );
    if (!input) return;
    void switchModule(input, state, (refused) => afterSwitch(input, refused)).then(() => {
      // After a refused save too: an earlier answer may have drawn the state it was about to have.
      if (input.isConnected) updateRows(container, buildRows({ disabled_modules: [...disabled] }, modules, installInfo));
    });
  };
  const onClick = (event: Event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-module-delete]');
    if (button) void deleteThirdPartyModule(container, rows, button);
  };
  const groups = NAV_SECTIONS.map((section) => {
    const inSection = rows.filter((row) => row.section === section);
    return inSection.length ? moduleGroup(section, html`<div class="row-carrier settings-modules-list">${inSection.map(moduleRow)}</div>`) : nothing;
  });

  draw(container, html`
    <section class="settings-section">
      <section class="settings-navigation-panel">
        <h2 class="settings-navigation-panel__title">${t('settings.activeModulesTitle')}</h2>
        ${/* Hoechstens ein Satz vor dem ersten Feld (R23 D14), der Rest hinter "Mehr dazu". */
        hintFoldMarkup({ lead: t('settings.activeModulesHint'), more: html`<p>${t('settings.activeModulesHintMore')}</p>` })}
        <div class="settings-navigation-groups" id="module-toggles" @change=${onChange} @click=${onClick}>
          ${groups}
          ${noneInstalled ? noCustomModules() : nothing}
        </div>
      </section>
    </section>
  `);

  bindDisclosure(container, { triggerSelector: '[data-kitchen-expand]', panelSelector: '[data-kitchen-children]', id: 'kitchen-children-active' });
  // Mehr-Knopf der Zeile: Position, Esc, Pfeiltasten, Schliessen beim Klick.
  // Die Wurzel ueberlebt den Neuaufbau; installPopoverMenus ist idempotent.
  installPopoverMenus(container);
}

export async function render(container: HTMLElement, _params?: SettingsRenderParams) {
  // What is still being saved would be missing from what is loaded here.
  await allSaved();
  container.replaceChildren();

  let preferences: Preferences = {};
  let thirdPartyModules: ThirdPartyModule[] = [];
  // Die Antwort von GET /modules/install/info (Admin-Route, Admin-Blatt) oder
  // null: sie entscheidet, ob Loeschen-Knoepfe stehen (deleteOffered). Ein
  // Fehler dort ist kein Ladefehler des Blatts - nur kein Knopf.
  let installInfo: InstallInfo = null;
  // Der Leerzustand "noch kein eigenes Modul" nur nach einer ERFOLGREICHEN,
  // leeren Antwort - ein Ladefehler ist kein leerer Bestand (utils/empty-state.ts).
  let modulesLoaded = false;
  try {
    const [prefs, modules, info] = await Promise.all([
      getPreferences(),
      api.get('/modules?admin=1').then((res) => res?.data ?? []).catch(() => null),
      api.get('/modules/install/info').then((res) => res?.data ?? null).catch(() => null),
    ]);
    preferences = prefs ?? {};
    modulesLoaded = Array.isArray(modules);
    thirdPartyModules = modulesLoaded ? modules : [];
    installInfo = info;
  } catch (error) {
    draw(container, html`<p class="form-error" role="alert">${loadErrorSentence(error) ?? t('common.errorGeneric')}</p>`);
    return;
  }

  renderPage(container, preferences, thirdPartyModules, installInfo, modulesLoaded && !thirdPartyModules.length);
}
