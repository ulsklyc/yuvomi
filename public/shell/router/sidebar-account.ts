import { routerState } from './state.ts';
import { api, auth } from '/api.js';
import { refreshCurrentRoute, showHelpModal } from './ports.ts';
import { confirmModal } from '/components/modal/index.ts';
import { t } from '/i18n.js';
import { clearSession, navigate } from '/shell/navigation.ts';
import { searchShortcutLabel } from './shortcuts.ts';
import { showChangelogModal, withUpdateHint, pendingUpdateVersion } from './changelog.ts';
import { prefersInkText } from '/utils/contrast.ts';
import { initials } from '/utils/initials.ts';

// Bestätigter Logout, überall aus der Navigation erreichbar (Sidebar-Footer +
// Mehr-Sheet). Teilt den Server-Logout mit den Einstellungen; das finally räumt
// die lokale Session auch bei Netzfehler, damit man nie „eingeloggt festhängt"
// (siehe clearSession/#478). Danger-Confirm schützt vor versehentlichem Klick.
// Kontomenue -> eigenen Status setzen (#1591): der zweite Weg neben der
// eigenen Zeile auf der Familien-Kachel, von jeder Seite aus erreichbar.
async function openOwnAvailabilityModal() {
  if (!routerState.currentUser) return;
  const userId = routerState.currentUser.id;
  let currentAvail = null;
  try {
    const { data } = await api.get('/availability');
    currentAvail = data?.find((a: { user_id: number }) => a.user_id === userId) ?? null;
  } catch { /* ohne Vorbesetzung oeffnen - PUT/DELETE pruefen ohnehin serverseitig */ }
  const { openAvailabilityModal } = await import('/components/availability-modal.ts');
  openAvailabilityModal(userId, currentAvail, refreshCurrentRoute);
}

export async function confirmAndLogout() {
  // Kein danger/Rot: Abmelden ist reversibel (wieder einloggen), nicht
  // destruktiv — Rot bleibt echten Löschaktionen vorbehalten. Der Confirm-
  // Schritt selbst ist die Absicherung gegen den Fehlklick.
  const confirmed = await confirmModal(t('settings.logoutConfirm'), {
    confirmLabel: t('settings.logout'),
  });
  if (!confirmed) return false;
  try {
    await auth.logout();
  } finally {
    clearSession();
    navigate('/login');
  }
  return true;
}

/**
 * Namen der Werkzeuge in der Logo-Zeile der Seitenleiste (Suche, Einklappen).
 * Sie stehen ausserhalb von `.nav-sidebar__items`, das `rebuildNavigation()`
 * neu baut - also zieht der Sprachpfad sie hier nach (Codex an #1477).
 * Einklappen nennt die Handlung, die der Klick ausloest, also haengt sein
 * Name am Zustand.
 */
export function syncSidebarTools(root: ParentNode | null = document.querySelector('.nav-sidebar__logo-actions')) {
  const search = root?.querySelector('.nav-sidebar__search');
  if (search) {
    const searchLabel = `${t('nav.search')} (${searchShortcutLabel()})`;
    search.setAttribute('aria-label', searchLabel);
    search.setAttribute('title', searchLabel);
  }
  const toggle = root?.querySelector('.nav-sidebar__toggle');
  if (toggle) {
    const collapsed = document.documentElement.classList.contains('sidebar-collapsed');
    const toggleLabel = collapsed ? t('nav.sidebarExpand') : t('nav.sidebarCollapse');
    toggle.setAttribute('aria-label', toggleLabel);
    toggle.setAttribute('title', toggleLabel);
  }
}

/**
 * Die Kontozeile am Fuss der Seitenleiste: Avatar, Name, und dahinter das
 * Konto-Menue (Hilfe, Aenderungen, Abmelden).
 *
 * Gebaut per DOM-API, weil Name und Bild Nutzerdaten sind; Farbe und Bild
 * setzt `syncSidebarAccount()`, das auch nach einer Profil-Aenderung laeuft.
 * Der Punkt fuer ein verfuegbares Update haengt am Avatar (applyUpdateBadge),
 * sonst verschwaende der Hinweis hinter einem geschlossenen Menue.
 */
export function sidebarAccountEl({ isDisplayShell = false }: { isDisplayShell?: boolean } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'nav-sidebar__account';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'nav-item nav-sidebar__account-trigger popover-menu__trigger';
  trigger.setAttribute('popovertarget', 'nav-account-menu');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');

  const iconWrap = document.createElement('span');
  iconWrap.className = 'nav-item__icon-wrap';
  const avatar = document.createElement('span');
  avatar.className = 'nav-sidebar__avatar';
  avatar.setAttribute('aria-hidden', 'true');
  iconWrap.appendChild(avatar);

  const name = document.createElement('span');
  name.className = 'nav-item__label nav-sidebar__account-name';

  const chevron = document.createElement('i');
  chevron.dataset.lucide = 'chevrons-up-down';
  chevron.className = 'nav-sidebar__account-chevron';
  chevron.setAttribute('aria-hidden', 'true');

  trigger.append(iconWrap, name, chevron);

  const menu = document.createElement('div');
  menu.className = 'popover-menu nav-sidebar__account-menu';
  menu.id = 'nav-account-menu';
  menu.setAttribute('popover', '');
  menu.setAttribute('role', 'menu');
  // Ueber dem Ausloeser und an seiner linken Kante - er steht am Fuss der
  // Leiste, nach unten ist kein Platz (popover-menu.js, `placement`).
  menu.dataset.placement = 'top-start';

  const item = (action: string, icon: string, labelKey: string, extraClass = '') => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    btn.className = `popover-menu__item${extraClass ? ` ${extraClass}` : ''}`;
    btn.dataset.action = action;
    const i = document.createElement('i');
    i.dataset.lucide = icon;
    i.className = 'icon-md';
    i.setAttribute('aria-hidden', 'true');
    const span = document.createElement('span');
    span.textContent = t(labelKey);
    btn.append(i, span);
    return btn;
  };
  // VERFUEGBARKEIT HAT HIER KEINEN EINZELNEN TRAEGER (#1591): ein Display
  // vertritt niemanden Bestimmten, so wie es sich auch nicht abmelden kann.
  if (!isDisplayShell) {
    menu.append(item('availability', 'circle-dot', 'nav.setStatus', 'nav-account__availability'));
  }
  menu.append(
    item('help', 'circle-help', 'nav.help', 'nav-account__help'),
    // `nav-item--changelog` traegt den Update-Hinweis im Namen (applyUpdateBadge).
    item('changelog', 'history', 'nav.changelog', 'nav-item--changelog'),
  );
  // FUER EIN DISPLAY GIBT ES KEIN ABMELDEN (#1208). Ein Tablett meldet sich
  // nicht ab, es wird widerrufen - und `POST /auth/logout` beantwortet der
  // Server ihm mit 403. Der Eintrag haette eine Abmeldung versprochen, die nie
  // stattfindet. Monochrom wie die Geschwister: Danger-Rot erst im Confirm.
  if (!isDisplayShell) {
    const sep = document.createElement('div');
    sep.className = 'popover-menu__separator';
    sep.setAttribute('role', 'separator');
    menu.append(sep, item('logout', 'log-out', 'settings.logout', 'nav-account__logout'));
  }
  menu.addEventListener('click', (event) => {
    const action = (event.target as Element).closest?.<HTMLElement>('.popover-menu__item')?.dataset.action;
    if (action === 'availability') openOwnAvailabilityModal();
    else if (action === 'help') showHelpModal();
    else if (action === 'changelog') showChangelogModal();
    else if (action === 'logout') confirmAndLogout();
  });

  wrap.append(trigger, menu);
  syncSidebarAccount(wrap);
  return wrap;
}

/**
 * Name, Farbe und Bild der Kontozeile aus dem angemeldeten Nutzer. Laeuft beim
 * Aufbau, beim Sprachwechsel und nach einer Profil-Aenderung
 * (`yuvomi:profile-changed`, personal-account.ts).
 */
export function syncSidebarAccount(root: ParentNode | null = document.querySelector('.nav-sidebar__account')) {
  if (!root) return;
  const trigger = root.querySelector<HTMLElement>('.nav-sidebar__account-trigger')!;
  const avatar = root.querySelector<HTMLElement>('.nav-sidebar__avatar')!;
  const nameEl = root.querySelector('.nav-sidebar__account-name')!;
  const displayName = routerState.currentUser?.display_name || routerState.currentUser?.username || '';
  nameEl.textContent = displayName;
  const color = routerState.currentUser?.avatar_color || '';
  avatar.style.backgroundColor = color;
  const ink = Boolean(color) && prefersInkText(color);
  avatar.classList.toggle('nav-sidebar__avatar--ink', ink);
  avatar.classList.toggle('nav-sidebar__avatar--on-color', Boolean(color) && !ink);
  // DIE INITIALEN SIND BILD, NICHT TEXT (R20, axe label-content-name-mismatch
  // auf allen 60 Ansichten). Als Textknoten zaehlten „LI" zum sichtbaren
  // Etikett des Knopfs, und sein Name „Konto-Menue, Linda Johnson" enthielt
  // sie nicht. Sie stehen jetzt als `data-initials` und zeichnen sich per
  // `::before` (layout.css) - wie ein Bild, das sie vertreten.
  avatar.replaceChildren();
  if (routerState.currentUser?.avatar_data) {
    const img = document.createElement('img');
    img.src = routerState.currentUser.avatar_data;
    img.alt = '';
    avatar.appendChild(img);
    delete avatar.dataset.initials;
  } else {
    avatar.dataset.initials = initials(displayName);
  }
  const label = displayName ? t('nav.accountMenu', { name: displayName }) : t('nav.accountMenuAnonymous');
  trigger.dataset.baseLabel = label;
  trigger.setAttribute('aria-label', withUpdateHint(label, pendingUpdateVersion()));
  trigger.setAttribute('title', label);
  for (const btn of root.querySelectorAll<HTMLElement>('.popover-menu__item')) {
    const labelKeys: Record<string, string | undefined> = { availability: 'nav.setStatus', help: 'nav.help', changelog: 'nav.changelog', logout: 'settings.logout' };
    const key = labelKeys[btn.dataset.action!];
    const span = btn.querySelector('span');
    if (key && span) span.textContent = t(key);
  }
}
