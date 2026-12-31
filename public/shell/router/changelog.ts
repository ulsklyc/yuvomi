import { routerState } from './state.ts';
import { pendingUpdateFor, displayVersion, releasesNewForMe, isNewerVersion, changelogReleasesToShow } from '/utils/version.ts';
import { getAppVersion } from './branding.ts';
import { t } from '/i18n.js';
import { api } from '/api.js';
import { openModal } from '/components/modal/index.ts';
import { esc } from '/utils/html.ts';

// --------------------------------------------------------
// Update-Hinweis (#490)
// --------------------------------------------------------

// Zuletzt vom Server gemeldete neueste Release-Version. Persistiert, damit der
// Punkt nach einem Reload sofort wieder steht, statt bis zur nächsten Prüfung
// zu verschwinden und dann grundlos zurückzukommen.
const UPDATE_LATEST_KEY = 'yuvomi.update.latest';
const UPDATE_CHECKED_AT_KEY = 'yuvomi.update.checkedAt';

interface ChangelogEntry { lead?: string; detail?: string }
interface ChangelogSection { title?: string; entries?: ChangelogEntry[]; items?: unknown[] }
interface ChangelogRelease { version?: string | null; sections?: ChangelogSection[] }
/** The answer of `/changelog`; `source: 'local'` is the state shipped with the app (#838). */
interface ChangelogPayload {
  data?: {
    current_version?: string | null;
    latest_version?: string | null;
    current_in_releases?: boolean;
    source?: string;
    releases?: ChangelogRelease[];
  } | null;
}

/**
 * Was DIESES KONTO zuletzt gesehen hat (#496, seit Migration 173 am Konto).
 *
 * Zwei Merker, zwei Fragen: `latest` ist die zuletzt bekannte VERÖFFENTLICHTE
 * Version und steuert den Punkt an der Navigation ("gibt es draußen etwas
 * Neueres"); `version` ist die INSTALLIERTE Version beim letzten Blick und
 * steuert die Liste ("hat sich in MEINER App etwas geändert"). Ein Haushalt auf
 * 2.55 soll nicht lesen, was 2.61 gebracht hat - bei ihm ist davon nichts
 * passiert.
 *
 * Vorher lagen beide im localStorage. Das hieß: wer am Rechner gelesen hat,
 * bekam auf dem Tablet denselben Punkt und dieselbe Liste noch einmal. Der
 * zuletzt von GitHub gemeldete Stand bleibt dagegen lokal - er ist ein
 * Zwischenspeicher für eine Auskunft des Servers, kein Zustand einer Person.
 */
function changelogSeen() {
  return routerState.currentUser?.changelog_seen || { version: null, latest: null };
}
// Der Server hält GitHub-Releases 30 Minuten im Cache; häufigeres Fragen wäre
// reiner Verkehr für eine Information, die sich um Wochen bewegt.
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Neuere Version, die noch niemand angesehen hat - oder '' wenn alles gesehen/aktuell. */
export function pendingUpdateVersion() {
  // Nur fuer Admins (Critique R19, Regel und Begruendung in utils/version.ts).
  return pendingUpdateFor({
    latest: localStorage.getItem(UPDATE_LATEST_KEY) || '',
    current: getAppVersion(),
    seen: changelogSeen().latest || '',
    isAdmin: routerState.currentUser?.role === 'admin',
  });
}

/**
 * Setzt bzw. entfernt den Punkt an allen Einstiegen zum Änderungsverlauf.
 * Auf Mobil liegt der Eintrag im „Mehr"-Sheet - ohne Punkt am Sheet-Button
 * bliebe der Hinweis dort unsichtbar, deshalb bekommt auch dieser einen.
 */
function toggleUpdateDot(el: Element, on: boolean) {
  const existing = el.querySelector('.nav-dot');
  if (!on) { existing?.remove(); return; }
  if (existing) return;
  const dot = document.createElement('span');
  dot.className = 'nav-dot';
  dot.setAttribute('aria-hidden', 'true');
  // Am Icon-Well hängt der Punkt auch in der eingeklappten Sidebar am richtigen
  // Fleck; die Listenzeile im „Mehr"-Sheet hat keins.
  (el.querySelector('.nav-item__icon-wrap') ?? el).appendChild(dot);
}

/**
 * Der Punkt ist rein visuell - die Ansage steckt im Namen des Elements.
 * Ohne `version` bleibt der Name unverändert.
 */
export function withUpdateHint(label: string, version: string) {
  if (!version) return label;
  return `${label} - ${t('changelog.updateAvailable', { version: displayVersion(version) })}`.trim();
}

export function applyUpdateBadge() {
  const version = pendingUpdateVersion();
  // Die Kontozeile traegt den Punkt fuer das Menue, in dem „Aenderungen" jetzt
  // steht - hinter einem geschlossenen Menue waere der Hinweis sonst unsichtbar.
  for (const el of document.querySelectorAll('.nav-sidebar__account-trigger, .nav-sidebar__account-menu .nav-item--changelog, .more-item--changelog, #more-btn')) {
    toggleUpdateDot(el, Boolean(version));
  }
  const account = document.querySelector<HTMLElement>('.nav-sidebar__account-trigger');
  if (account?.dataset.baseLabel) account.setAttribute('aria-label', withUpdateHint(account.dataset.baseLabel, version));
  // Den Namen des „Mehr"-Buttons setzt setMoreButtonState bei jeder Navigation
  // neu; sein Zusatz gehört deshalb dorthin und nicht hierher, sonst wäre er
  // nach dem ersten Seitenwechsel wieder weg.
  for (const el of document.querySelectorAll('.nav-item--changelog, .more-item--changelog')) {
    const label = withUpdateHint(t('nav.changelog'), version);
    el.setAttribute('aria-label', label);
    if (el.hasAttribute('title')) el.setAttribute('title', label);
  }
}

/**
 * Fragt den Änderungsverlauf-Proxy nach der neuesten Version. Bewusst still:
 * schlägt der Abruf fehl (kein Netz, GitHub nicht erreichbar), bleibt der zuletzt
 * bekannte Stand stehen - eine Fehlermeldung für eine Nebeninformation wäre Lärm.
 */
export async function checkForUpdate({ force = false } = {}) {
  const lastCheck = Number(localStorage.getItem(UPDATE_CHECKED_AT_KEY) || 0);
  const age = Date.now() - lastCheck;
  if (!force && lastCheck && age >= 0 && age < UPDATE_CHECK_INTERVAL_MS) {
    applyUpdateBadge();
    return;
  }

  try {
    // Ohne die Release-Notizen (~180 KB): hier zaehlen nur Version und Herkunft.
    const payload = await api.get('/changelog?releases=0');
    const latest = String(payload?.data?.latest_version || '').trim();
    // Der mitgelieferte Stand beantwortet die Update-Frage nicht - er kennt
    // per Konstruktion nichts Neueres als sich selbst. Der Zeitstempel bleibt
    // deshalb stehen, sonst gaelte die Frage sechs Stunden lang als geklaert,
    // obwohl GitHub gar nicht geantwortet hat (#838).
    if (payload?.data?.source !== 'local') {
      localStorage.setItem(UPDATE_CHECKED_AT_KEY, String(Date.now()));
    }
    if (latest) localStorage.setItem(UPDATE_LATEST_KEY, latest);
  } catch { /* still: siehe oben */ }
  applyUpdateBadge();
}

function versionText(value: unknown): string {
  return String(value || '').trim() || t('changelog.unknownVersion');
}

function versionKey(value: unknown) {
  return String(value || '').trim().replace(/^v/i, '').toLowerCase();
}

function renderChangelogStatus(panel: HTMLElement, message: string, tone = 'muted') {
  const status = panel.querySelector<HTMLElement>('#changelog-status');
  if (!status) return;
  status.hidden = false;
  status.className = `changelog-status changelog-status--${tone}`;
  status.textContent = message;
}

/**
 * Ein Eintrag als Vorspann plus aufklappbare Begruendung.
 *
 * DAS IST DER KERN VON #496. Der Changelog erzaehlt seit v2.41.0 zweistufig -
 * ein fett gesetzter Satz, der die Aenderung benennt, darunter warum. Die
 * Ansicht hat diese Stufe bisher eingeebnet und daraus wieder Prosa gemacht.
 * Wer scannen will, liest jetzt nur die Vorspaenne; wer die Geschichte will,
 * klappt sie auf.
 *
 * Ohne Begruendung (Eintraege vor 2.41.0) gibt es nichts aufzuklappen - dann
 * steht der Vorspann allein, ohne Zusammenklapp-Dreieck, das nichts verbirgt.
 */
function entryNode(entry: ChangelogEntry) {
  const li = document.createElement('li');
  const lead = String(entry?.lead || '');
  const detail = String(entry?.detail || '');
  if (!detail) {
    li.className = 'changelog-entry changelog-entry--plain';
    li.textContent = lead;
    return li;
  }
  li.className = 'changelog-entry';
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.className = 'changelog-entry__lead';
  summary.textContent = lead;
  const body = document.createElement('p');
  body.className = 'changelog-entry__detail';
  body.textContent = detail;
  details.appendChild(summary);
  details.appendChild(body);
  li.appendChild(details);
  return li;
}

/**
 * Die Eintraege einer Section - aus `entries`, sonst aus `items`.
 *
 * Der Rueckfall ist kein Schmuck: `items` ist die Form, die diese Route seit
 * jeher liefert, und ein Client, der gegen einen aelteren Server laeuft (oder
 * gegen einen Cache davon), bekommt sonst eine leere Liste statt der Texte.
 */
function sectionEntries(section: ChangelogSection): ChangelogEntry[] {
  if (Array.isArray(section?.entries) && section.entries.length) return section.entries;
  return (Array.isArray(section?.items) ? section.items : [])
    .map((item) => ({ lead: String(item || ''), detail: '' }));
}

function appendReleaseSection(parent: Node, section: ChangelogSection) {
  const block = document.createElement('section');
  block.className = 'changelog-section';

  const title = document.createElement('h4');
  title.className = 'changelog-section__title';
  title.textContent = section.title || t('changelog.changes');
  block.appendChild(title);

  const list = document.createElement('ul');
  list.className = 'changelog-section__list';
  for (const entry of sectionEntries(section)) list.appendChild(entryNode(entry));
  block.appendChild(list);
  parent.appendChild(block);
}

function appendReleaseCard(parent: Node, release: ChangelogRelease, currentVersion?: string | null) {
  const isCurrent = Boolean(versionKey(release.version))
    && versionKey(release.version) === versionKey(currentVersion);
  const card = document.createElement('article');
  card.className = `changelog-release${isCurrent ? ' changelog-release--current' : ''}`;

  const header = document.createElement('div');
  header.className = 'changelog-release__header';
  const title = document.createElement('h3');
  title.className = 'changelog-release__version';
  title.textContent = versionText(release.version);
  header.appendChild(title);

  if (isCurrent) {
    const badge = document.createElement('span');
    badge.className = 'changelog-release__badge';
    badge.textContent = t('changelog.currentBadge');
    header.appendChild(badge);
  }
  card.appendChild(header);

  const sections = Array.isArray(release.sections) ? release.sections : [];
  if (sections.length) {
    for (const section of sections) appendReleaseSection(card, section);
  } else {
    const empty = document.createElement('p');
    empty.className = 'changelog-release__empty';
    empty.textContent = t('changelog.noReleaseNotes');
    card.appendChild(empty);
  }
  parent.appendChild(card);
}

// Wie viele Vorspaenne die "Neu bei dir"-Liste hoechstens zeigt. Wer nach
// zwanzig Versionen aktualisiert, soll eine LISTE bekommen und keine zweite
// Textwand - der Rest steht darunter, und die Zahl wird genannt statt still
// abgeschnitten.
const WHATS_NEW_MAX = 12;

/**
 * Der Block, mit dem die Ansicht oeffnet: was sich seit dem letzten Blick
 * geaendert hat, als Liste der Vorspaenne (#496).
 *
 * BEIM ERSTEN OEFFNEN bleibt er weg. Ohne frueheren Stand gibt es keine
 * Aussage darueber, was jemand verpasst hat - alles zu zeigen waere die
 * Behauptung, er haette alles verpasst.
 */
function appendWhatsNew(parent: Node, releases: ChangelogRelease[], currentVersion: string | null | undefined, seenInstalled: string) {
  const fresh = releasesNewForMe(releases, currentVersion, seenInstalled);
  if (!fresh.length) return;

  const entries = fresh.flatMap((release) =>
    (Array.isArray(release.sections) ? release.sections : []).flatMap(sectionEntries));
  if (!entries.length) return;

  const box = document.createElement('section');
  box.className = 'changelog-whats-new';

  const title = document.createElement('h3');
  title.className = 'changelog-whats-new__title';
  title.textContent = t('changelog.whatsNewTitle');
  box.appendChild(title);

  const since = document.createElement('p');
  since.className = 'changelog-whats-new__since';
  since.textContent = t('changelog.whatsNewSince', { version: displayVersion(seenInstalled) });
  box.appendChild(since);

  const list = document.createElement('ul');
  list.className = 'changelog-section__list';
  for (const entry of entries.slice(0, WHATS_NEW_MAX)) list.appendChild(entryNode(entry));
  box.appendChild(list);

  const hidden = entries.length - WHATS_NEW_MAX;
  if (hidden > 0) {
    const more = document.createElement('p');
    more.className = 'changelog-whats-new__more';
    more.textContent = t('changelog.whatsNewMore', { count: hidden });
    box.appendChild(more);
  }
  parent.appendChild(box);
}

function renderChangelog(panel: HTMLElement, payload: ChangelogPayload | null) {
  const data = payload?.data ?? {};
  const currentVersion = data.current_version;
  const latestVersion = data.latest_version;
  const releases = Array.isArray(data.releases) ? data.releases : [];

  panel.querySelector('#changelog-current-version')!.textContent = versionText(currentVersion);
  panel.querySelector('#changelog-latest-version')!.textContent = versionText(latestVersion);

  // Steht ein Update an, ist das die Nachricht - ob die laufende Version in der
  // GitHub-Liste auftaucht, interessiert dann niemanden mehr.
  //
  // Der mitgelieferte Stand geht beidem vor: er kann per Konstruktion nichts
  // ueber neuere Versionen wissen, also waere sowohl "Version X ist verfuegbar"
  // als auch "diese Version steht in den GitHub-Releases" eine Aussage ueber
  // etwas, das gerade niemand nachsehen konnte (#838).
  const local = data.source === 'local';
  const updateAvailable = !local && isNewerVersion(latestVersion, currentVersion);
  const note = panel.querySelector('#changelog-version-note')!;
  if (local) {
    note.textContent = t('changelog.offlineNotice');
  } else if (updateAvailable) {
    note.textContent = t('changelog.updateAvailable', { version: displayVersion(latestVersion) });
  } else {
    note.textContent = data.current_in_releases
      ? t('changelog.currentFound')
      : t('changelog.currentMissing');
  }
  note.classList.toggle('changelog-version-note--warning', local || (!updateAvailable && !data.current_in_releases));
  note.classList.toggle('changelog-version-note--update', updateAvailable);

  // Der Nutzer sieht die Liste gerade - der Punkt an der Navigation hat seinen
  // Zweck erfüllt und verschwindet, bis eine noch neuere Version erscheint.
  if (latestVersion) {
    localStorage.setItem(UPDATE_LATEST_KEY, String(latestVersion));
    localStorage.setItem(UPDATE_CHECKED_AT_KEY, String(Date.now()));
  }

  const status = panel.querySelector<HTMLElement>('#changelog-status');
  if (status) status.hidden = true;

  const list = panel.querySelector('#changelog-list')!;
  list.replaceChildren();
  if (!releases.length) {
    renderChangelogStatus(panel, t('changelog.empty'), 'muted');
    return;
  }

  const fragment = document.createDocumentFragment();
  // Erst lesen, dann fortschreiben: der Block beantwortet die Frage nach dem
  // ZUSTAND VOR diesem Aufruf, und ein Marker, der schon gesetzt ist, waere
  // die Antwort "nichts Neues" - jedes Mal.
  const seenInstalled = changelogSeen().version || '';
  appendWhatsNew(fragment, releases, currentVersion, seenInstalled);
  for (const release of changelogReleasesToShow(releases, currentVersion, seenInstalled)) {
    appendReleaseCard(fragment, release, currentVersion);
  }
  // Der ganze Verlauf liegt auf GitHub, auf Englisch - der Link sagt beides.
  const more = document.createElement('p');
  more.className = 'changelog-all';
  const link = document.createElement('a');
  link.href = CHANGELOG_URL;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = t('changelog.allReleases');
  more.appendChild(link);
  fragment.appendChild(more);
  list.appendChild(fragment);
  markChangelogSeen(latestVersion);
}

/**
 * Beide Merker am Konto fortschreiben, nachdem die Liste gezeigt wurde.
 *
 * AUCH BEIM ERSTEN MAL, obwohl dann nichts angezeigt wurde: sonst gilt der
 * nächste Aufruf wieder als erster und die Liste bliebe für immer leer.
 *
 * Der lokale Stand wird sofort mitgezogen, damit der Punkt in derselben
 * Sekunde verschwindet - auf die Antwort des Servers zu warten hieße, ihn
 * einen Wimpernschlag lang stehen zu lassen, nachdem man gelesen hat. Ein
 * Fehlschlag bleibt still: dann steht der Punkt beim nächsten Laden wieder da,
 * was lästig, aber ehrlich ist.
 */
function markChangelogSeen(latestVersion?: string | null) {
  const seen = changelogSeen();
  if (routerState.currentUser) {
    routerState.currentUser.changelog_seen = {
      version: getAppVersion() || seen.version,
      latest: latestVersion || seen.latest,
    };
  }
  applyUpdateBadge();
  api.post('/auth/changelog-seen', latestVersion ? { latest: String(latestVersion) } : {})
    .catch(() => { /* still: siehe oben */ });
}

const CHANGELOG_URL = 'https://github.com/ulsklyc/yuvomi/blob/main/CHANGELOG.md';

export function showChangelogModal() {
  openModal({
    title: t('changelog.title'),
    size: 'xl',
    content: `
      <div class="changelog-modal">
        <div class="changelog-summary" aria-live="polite">
          <div class="changelog-summary__item">
            <span>${esc(t('changelog.currentVersion'))}</span>
            <strong id="changelog-current-version">${esc(t('changelog.loadingShort'))}</strong>
          </div>
          <div class="changelog-summary__item">
            <span>${esc(t('changelog.latestVersion'))}</span>
            <strong id="changelog-latest-version">${esc(t('changelog.loadingShort'))}</strong>
          </div>
        </div>
        <p class="changelog-version-note" id="changelog-version-note"></p>
        <div class="changelog-status changelog-status--muted" id="changelog-status" role="status">
          ${esc(t('changelog.loading'))}
        </div>
        <div class="changelog-list" id="changelog-list"></div>
      </div>
    `,
    onSave(panel: HTMLElement) {
      api.get('/changelog')
        .then((payload: ChangelogPayload | null) => renderChangelog(panel, payload))
        .catch(() => {
          panel.querySelector('#changelog-list')?.replaceChildren();
          renderChangelogStatus(panel, t('changelog.loadError'), 'error');
        });
    },
  });
}
