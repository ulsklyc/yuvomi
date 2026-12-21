/**
 * The head of a settings leaf: the toolbar, the breadcrumb, the leaf header and the module status.
 */
import { t } from '/i18n.js';
import { renderPageSearch, wirePageSearch } from '/utils/page-search.js';
import { MODULE_ICON, moduleIconHTML } from '/nav-icons.js';
import { KITCHEN_CHILD_IDS } from '../../shell/module-order.ts';
import { settingsOverviewUrl, settingsLeafLabel, settingsLeafDescription } from '../registry.ts';
import { createIcon, createLeafMark, hydrateIcons, createLink } from './common.ts';
import { filterOverview } from './overview.ts';

// Der eine Ort, an dem ein Modul an- und ausgeht (registry.js, modules-active).
const ACTIVE_MODULES_PATH = '/settings/modules/active';

/**
 * Der Seitenkopf der Einstellungen ist der geteilte Modulkopf (`.page-toolbar`,
 * vom Router verdrahtet). Er kennt zwei Zustaende:
 *
 *   WURZEL: Titel + Suche (mobil als Such-Icon, Kopfregel mobil Regel 4).
 *   BLATT: nur der Rueckweg - Apples Navigationsleiste mit „< Einstellungen".
 *     Ab 768px traegt der Breadcrumb den Rueckweg, ab der Split-Schwelle die
 *     Seitenleiste; dort blendet settings.css den Kopf auf Blaettern aus.
 *
 * Neu gebaut wird nur beim Zustandswechsel: eine getippte Suche ueberlebt den
 * Deep-Link-Sprung innerhalb der Wurzel.
 */
export function renderToolbar(toolbar, content, { activeLeaf, domain }) {
  if (activeLeaf && domain) {
    const back = createLink(settingsOverviewUrl(domain.id), 'settings-toolbar__back');
    back.setAttribute('aria-label', t('settings.backToSettings'));
    const label = document.createElement('span');
    label.className = 'settings-toolbar__back-label';
    label.textContent = t('settings.title');
    back.append(createIcon('chevron-left', 'settings-toolbar__back-icon'), label);
    // DER MODULKOPF WIE UEBERALL (D8, Critique 2026-10-16). Am Desktop stand
    // ueber einem Blatt kein Kopf - die Einstellungen waren das einzige Modul
    // ohne Siegel und Titelzeile, und ihr Blatt begann 12px hoeher als jedes
    // andere Modul. Ab 1024px traegt der Kopf jetzt den Modulnamen (settings.css
    // blendet je Breite Rueckweg ODER Titel aus). Kein <h1>: auf einem Blatt
    // ist der Blatt-Titel die eine Hauptueberschrift (test:typography); der
    // Name hier ist die Ortsangabe der Shell wie in jedem Modul.
    const moduleTitle = document.createElement('p');
    moduleTitle.className = 'page-toolbar__title settings-toolbar__module-title';
    const moduleName = document.createElement('span');
    moduleName.className = 'settings-toolbar__module-name';
    moduleName.textContent = t('settings.title');
    // DIE LEISTE TRAEGT DEN LARGE TITLE (R24, E4, Ulas 2026-10-28). Mobil
    // stand „< Einstellungen" allein in einer 65px-Zeile, darunter Zahnrad,
    // Large Title und Beschreibung - die erste Karte bei y180, die Rechte erst
    // bei y750 bedienbar. Jetzt EINE Zeile wie im Gesundheitsbereich: Rueckweg,
    // das Zeichen des BLATTS (nicht das Zahnrad) und sein Name im Large Title;
    // der Kopf ist einzeilig (Kopfregel 1a) und steht in jedem Scrollstand
    // gleich. Der Name hier ist Bild, die Ueberschrift bleibt das <h1> des
    // Blatts (mobil im Baum, settings.css) - darum aria-hidden.
    const leafName = document.createElement('span');
    leafName.className = 'settings-toolbar__leaf-name';
    leafName.setAttribute('aria-hidden', 'true');
    const leafLabel = document.createElement('span');
    leafLabel.className = 'settings-toolbar__leaf-label';
    leafLabel.textContent = settingsLeafLabel(activeLeaf, t);
    leafName.append(createLeafMark(activeLeaf, 'settings-toolbar__leaf-seal'), leafLabel);
    moduleTitle.append(moduleName, leafName);
    toolbar.dataset.mode = 'leaf';
    toolbar.classList.add('page-toolbar--title-tools');
    toolbar.replaceChildren(back, moduleTitle);
    hydrateIcons(toolbar);
    return;
  }

  if (toolbar.dataset.mode === 'root') {
    filterOverview(content, toolbar.querySelector('#settings-search')?.value);
    return;
  }

  const title = document.createElement('h1');
  title.className = 'page-toolbar__title';
  title.textContent = t('settings.title');
  toolbar.dataset.mode = 'root';
  // Die Wurzel traegt nur das Such-Icon: es steht mobil am Ende der
  // Titelzeile statt auf einer eigenen (Kopfregel mobil 1a, layout.css).
  toolbar.classList.add('page-toolbar--title-tools');
  toolbar.replaceChildren(title);
  toolbar.insertAdjacentHTML('beforeend', renderPageSearch({
    id: 'settings-search',
    label: t('settings.searchLabel'),
    clearLabel: t('common.searchClear'),
    className: 'settings-toolbar__search page-toolbar__center',
  }));
  wirePageSearch(toolbar, {
    id: 'settings-search',
    delay: 0,
    onQuery: (value) => filterOverview(content, value),
  });
  hydrateIcons(toolbar);
}

export function createBreadcrumb(domain, leaf) {
  const breadcrumb = document.createElement('nav');
  breadcrumb.className = 'settings-breadcrumb';
  breadcrumb.setAttribute('aria-label', t('settings.breadcrumbLabel'));

  const list = document.createElement('ol');
  list.className = 'settings-breadcrumb__list';

  const settingsItem = document.createElement('li');
  settingsItem.className = 'settings-breadcrumb__item';
  const settingsLink = createLink(settingsOverviewUrl(), 'settings-breadcrumb__link');
  settingsLink.textContent = t('settings.title');
  settingsItem.appendChild(settingsLink);

  const domainItem = document.createElement('li');
  domainItem.className = 'settings-breadcrumb__item';
  const domainLink = createLink(
    settingsOverviewUrl(domain.id),
    'settings-breadcrumb__link',
  );
  domainLink.textContent = t(domain.labelKey);
  domainItem.appendChild(domainLink);

  const currentItem = document.createElement('li');
  currentItem.className = 'settings-breadcrumb__item settings-breadcrumb__item--current';
  currentItem.textContent = settingsLeafLabel(leaf, t);
  currentItem.setAttribute('aria-current', 'page');

  for (const item of [settingsItem, domainItem, currentItem]) {
    if (list.childElementCount) {
      const separator = document.createElement('li');
      separator.className = 'settings-breadcrumb__separator';
      separator.textContent = '/';
      separator.setAttribute('aria-hidden', 'true');
      list.appendChild(separator);
    }
    list.appendChild(item);
  }

  breadcrumb.appendChild(list);
  return breadcrumb;
}

export function createLeafHeader(leaf, user) {
  const header = document.createElement('header');
  header.className = 'settings-leaf-header';

  const heading = document.createElement('h1');
  heading.className = 'settings-leaf-header__title';
  // DAS SIEGEL STEHT AM TITEL, NICHT AM RUECKWEG (R22, D13; Critique a5).
  // Mobil stand das Zahnrad im Kopf neben "< Einstellungen" - der Kopf
  // blendet dort den Modulnamen aus, und das Siegel haengte an einem Wort,
  // das nicht mehr stand. Wie im Gesundheitsbereich ("< Gesundheit", darunter
  // Siegel + Large Title) traegt es jetzt der Blatt-Titel; settings.css zeigt
  // es nur dort, wo der Kopf es nicht traegt (unter 1024px). Die Kopfrolle
  // (`module-seal--head`) baut nur die Shell; dieses Siegel nennt seine
  // Herkunft (settings.css) und hat den Large-Title-Rang. Dekor: der
  // Titel daneben und der Rueckweg nennen das Modul schon.
  const seal = document.createElement('span');
  seal.className = 'module-seal settings-leaf-header__seal';
  seal.setAttribute('aria-hidden', 'true');
  seal.insertAdjacentHTML('beforeend', moduleIconHTML(MODULE_ICON.settings));
  heading.append(seal, settingsLeafLabel(leaf, t));

  header.appendChild(heading);
  // Extension sheets without a manifest description get no empty paragraph.
  const text = settingsLeafDescription(leaf, t, user);
  if (text) {
    const description = document.createElement('p');
    description.className = 'settings-leaf-header__description';
    description.textContent = text;
    header.appendChild(description);
  }
  return header;
}

/**
 * Ist das Modul des Blatts fuer den Haushalt an? Die Kueche fasst vier Module
 * zusammen und ist an, solange eines davon es ist (wie in Aktive Module).
 * Ohne Router-Zustand (Tests, Frueh-Render) gilt es als an.
 */
function moduleEnabled(moduleId) {
  const disabled = (id) => Boolean(window.yuvomi?.isModuleDisabled?.(id));
  if (moduleId === 'kitchen') return KITCHEN_CHILD_IDS.some((id) => !disabled(id));
  return !disabled(moduleId);
}

/**
 * DIE STATUSZEILE EINES MODULBLATTS (S1). Ob ein Modul fuer den Haushalt an
 * ist, entscheidet NUR Aktive Module - bis R10 stand der Schalter fuer
 * Belohnungen ein zweites Mal im Belohnungsblatt. Hier steht der Zustand als
 * Zeichen fuer alle (Nur-lesen-Regel: der Zustand bleibt, die Handlung geht),
 * der Weg zum Schalter nur fuer Admins, die ihn bedienen duerfen.
 * Uebersicht und Einstellungen sind gesperrt (nie aus) und bekommen keine Zeile.
 */
export function createModuleStatus(leaf, user) {
  if (!leaf.module || leaf.module === 'dashboard' || leaf.extensionModule) return null;
  // Ein zweites Blatt desselben Moduls (R23 D14, Kalender-Synchronisation)
  // nennt den Zustand nicht noch einmal - und nicht mit seinem eigenen Namen.
  if (leaf.moduleStatus === false) return null;
  const enabled = moduleEnabled(leaf.module);
  const row = document.createElement('div');
  row.className = `settings-sheet-status settings-sheet-status--${enabled ? 'on' : 'off'}`;

  const state = document.createElement('p');
  state.className = 'settings-sheet-status__state';
  state.append(
    createIcon(enabled ? 'circle-check' : 'circle-off', 'settings-sheet-status__icon'),
    document.createTextNode(t(enabled ? 'settings.moduleStatusOn' : 'settings.moduleStatusOff', { module: settingsLeafLabel(leaf, t) })),
  );
  row.appendChild(state);

  if (user?.role === 'admin') {
    const link = createLink(ACTIVE_MODULES_PATH, 'settings-sheet-status__link');
    link.append(
      document.createTextNode(t('settings.pageActiveModules')),
      createIcon('chevron-right', 'settings-sheet-status__link-icon'),
    );
    row.appendChild(link);
  }
  return row;
}
