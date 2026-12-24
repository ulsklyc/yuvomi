/**
 * Part of the sheet of the active modules (modules-active.ts): where a module of the household's own
 * comes from.
 * Purpose: the details under its row - source, installed commit with its links, who installed it and
 *          when. Links are built from checked parts only.
 */
import { html } from 'lit-html';
import { t } from '/i18n.js';
import { dateTimeText } from '/utils/date-format.ts';
import { elementsOf, fieldDefault } from '/utils/lit-draw.ts';
import { safeUrl } from '/utils/safe-url.ts';
import { createDisclosure, createInfoList } from '/settings/components.ts';
import { showToast } from '/utils/toast-show.ts';

export type ModuleInstallRecord = {
  source?: string | null;
  url?: string | null;
  ref?: string | null;
  commit?: string | null;
  previousCommit?: string | null;
  installedAt?: string | null;
  installedByName?: string | null;
};

type CommitLinks = { commit: string; short: string; commitUrl: string };

function installedAtText(install: ModuleInstallRecord | null | undefined) {
  const date = install?.installedAt ? new Date(install!.installedAt!) : null;
  if (!date || Number.isNaN(date.getTime())) return t('settings.moduleDetailUnknown');
  return dateTimeText(date);
}

/**
 * Wer installiert hat - die Spur, die eine Logrotation ueberlebt (Review zu
 * PR #1671). Der Datensatz traegt die Nutzer-Id; der Server loest sie in der
 * Admin-Liste zu `installedByName` auf: ein Name, `null` fuer ein geloeschtes
 * Konto ("Ein ehemaliges Mitglied"). Fehlt das Feld ganz (aelterer Server,
 * kein Datensatz), gibt es keine Zeile.
 * @returns {string|null}
 */
export function installedByText(install: ModuleInstallRecord | null | undefined) {
  if (!install || typeof install !== 'object' || install.installedByName === undefined) return null;
  if (install.installedByName === null) return t('settings.moduleDetailFormerMember');
  const name = String(install.installedByName).trim();
  return name || t('settings.moduleDetailFormerMember');
}

/** Woher ein Drittmodul kommt: GitHub-Adresse, ZIP-Upload oder von Hand kopiert. */
export function moduleSourceText(install: ModuleInstallRecord | null | undefined) {
  if (!install || typeof install !== 'object') return t('settings.moduleSourceManual');
  if (install.source === 'github') {
    const url = String(install.url || '').trim();
    const ref = String(install.ref || '').trim();
    if (!url) return 'GitHub';
    return t('settings.moduleSourceGithub', { url: ref ? `${url} @ ${ref}` : url });
  }
  if (install.source === 'zip') return t('settings.moduleSourceZip');
  return t('settings.moduleSourceManual');
}

// Dieselben Regeln wie OWNER_RE und REPO_RE in server/services/module-github.js:
// die Adresse im Datensatz baut der Server aus genau diesen Teilen. Was nicht so
// aussieht (ein von Hand verdorbener Datensatz, ein aelterer Server), wird kein
// Link - keine Zeile ist besser als ein Link an einen falschen Ort.
const GITHUB_REPO_URL_RE = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const SHORT_SHA_LENGTH = 7;

/**
 * Der installierte Commit eines Drittmoduls von GitHub und die Links dazu
 * (#2064), oder null. Eine Rangliste gibt es nicht (DECISIONS.md, 15); die
 * eigene Pruefung des Admins ist die Sicherung, und die braucht den Code, der
 * WIRKLICH installiert ist: ref ist ein Zweig oder ein verschiebbarer Tag, der
 * Commit nicht. `compareUrl` steht nur nach einem Ersetzen aus demselben
 * Repository mit anderem Commit (der Server schreibt dann `previousCommit`) -
 * GitHubs Vergleich `alt..neu`, vor dem erneuten Freigeben. Ein ZIP, ein
 * Datensatz ohne Commit und alles, was nicht wie ein Commit aussieht, ergibt
 * null; Links entstehen nur aus geprueften Teilen.
 * @param {{ source?: unknown, url?: unknown, commit?: unknown, previousCommit?: unknown }|null|undefined} install
 * @returns {{ commit: string, short: string, commitUrl: string, compareUrl: string|null }|null}
 */
export function githubCommitLinks(install: { source?: unknown; url?: unknown; commit?: unknown; previousCommit?: unknown } | null | undefined): { commit: string; short: string; commitUrl: string; compareUrl: string | null } | null {
  if (!install || typeof install !== 'object' || install.source !== 'github') return null;
  const match = GITHUB_REPO_URL_RE.exec(typeof install.url === 'string' ? install.url : '');
  if (!match || match[2] === '.' || match[2] === '..') return null;
  const commit = typeof install.commit === 'string' && COMMIT_SHA_RE.test(install.commit) ? install.commit : null;
  if (!commit) return null;
  const previous = typeof install.previousCommit === 'string' && COMMIT_SHA_RE.test(install.previousCommit)
    && install.previousCommit !== commit ? install.previousCommit : null;
  const repo = `https://github.com/${match[1]}/${match[2]}`;
  return {
    commit,
    short: commit.slice(0, SHORT_SHA_LENGTH),
    commitUrl: `${repo}/commit/${commit}`,
    // Zwei Punkte: GitHub vergleicht die beiden Fassungen selbst. Drei naehmen
    // die Merge-Base, und ein Rueckweg auf einen aelteren Tag oder ein Wechsel
    // des Branches zeigte dann nicht, was sich zwischen ihnen aendert (Codex
    // auf #2849).
    compareUrl: previous ? `${repo}/compare/${previous}..${commit}` : null,
  };
}

/**
 * Kopiert den vollen Commit. Ueber http im Heimnetz gibt es `navigator.clipboard`
 * nicht; dann kommt ein Feld mit dem vollen Commit dazu, `execCommand` kopiert
 * dessen Markierung, und scheitert auch das, bleibt er markiert stehen - dasselbe
 * Muster wie `copyFieldValue` (sync-calendar.ts). Gibt zurueck, ob kopiert wurde.
 * @param {string} commit  der volle Commit
 * @param {() => HTMLInputElement} showField  zeigt das Feld mit dem vollen Commit
 * @returns {Promise<boolean>}
 */
export async function copyCommit(commit: string, showField: () => HTMLInputElement) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(commit);
      return true;
    } catch { /* auf den Auswahl-Weg zurueckfallen */ }
  }
  try {
    const field = showField();
    field.focus();
    field.select();
    return document.execCommand('copy') === true;
  } catch {
    return false;
  }
}

/**
 * Kurzer Commit als Link auf GitHub, daneben "Commit kopieren" (kopiert den vollen).
 * Scheitert das Kopieren, steht der volle Commit in einem eigenen Feld NEBEN dem
 * Link (#3309): im Link oeffnete langes Druecken auf dem Telefon das Link-Menue
 * statt der Textauswahl, genau dort, wo die Zwischenablage fehlt.
 */
export function commitValueElement(links: CommitLinks): HTMLElement {
  const fullCommit = () => wrap.querySelector<HTMLInputElement>('input');
  const showField = () => {
    if (!fullCommit()) wrap.append(...elementsOf(html`<input type="text" class="form-input settings-module-commit__full" readonly ${fieldDefault(links.commit)} aria-label="${t('settings.moduleDetailCommit')}">`));
    return fullCommit()!;
  };
  const copy = async (event: Event) => {
    const button = event.currentTarget as HTMLButtonElement;
    const copied = await copyCommit(links.commit, showField);
    if (copied && fullCommit()) {
      // Das Feld hatte den Fokus; er geht zurueck auf den Knopf statt auf <body>.
      fullCommit()!.remove();
      button.focus();
    }
    showToast(t(copied ? 'settings.moduleCommitCopied' : 'settings.moduleCommitCopyFailed'), copied ? 'success' : 'danger');
  };
  const [wrap] = elementsOf(html`<span class="settings-module-commit"
    ><a href=${safeUrl(links.commitUrl)} target="_blank" rel="noopener noreferrer" aria-label="${t('settings.moduleCommitOpen', { commit: links.short })}"><code>${links.short}</code></a
    ><button type="button" class="btn btn--secondary btn--sm" @click=${copy}><i data-lucide="copy" class="icon-sm" aria-hidden="true"></i> ${t('settings.moduleCommitCopy')}</button
  ></span>`);
  return wrap;
}

const compareLink = (compareUrl: string) => elementsOf(
  html`<a href=${safeUrl(compareUrl)} target="_blank" rel="noopener noreferrer">${t('settings.moduleCompareLink')}</a>`,
)[0];

/** Was die Details von einem Drittmodul lesen. */
export type DetailedModule = { id: string; version?: string; description?: string; install?: ModuleInstallRecord | null };

/**
 * Die Details einer Drittmodul-Zeile, aufklappbar unter ihrer Titelzeile.
 *
 * Ein eigenes Kind der Zeile, nicht Teil des Textblocks: im Textblock bekam das
 * Feld auf dem Telefon nur dessen Spalte (gemessen 127px bei 375px Breite),
 * Werte wurden abgeschnitten, und die Zeile wuchs um rund 700px, waehrend
 * Schalter und Loeschen-Knopf auf halber Hoehe schwebten. Als eigene Rasterzeile
 * (settings.css, `.settings-module-row__details`) nimmt es die Breite unter dem
 * Titel, und die Bedienelemente bleiben neben dem Titel. In der DOM-Reihenfolge
 * steht es damit auch hinter Schalter und Knopf - wie auf dem Bildschirm.
 */
export function moduleDetails(module: DetailedModule): HTMLElement {
  const install = module.install && typeof module.install === 'object' ? module.install : null;
  const installedBy = installedByText(install);
  const commit = githubCommitLinks(install);
  const content = createInfoList([
    { label: t('settings.moduleDetailId'), value: module.id, code: true },
    { label: t('settings.moduleDetailVersion'), value: module.version || t('settings.moduleDetailUnknown') },
    module.description ? { label: t('settings.moduleDetailDescription'), value: module.description } : null,
    { label: t('settings.moduleDetailSource'), value: moduleSourceText(install) },
    commit ? { label: t('settings.moduleDetailCommit'), value: commitValueElement(commit) } : null,
    commit?.compareUrl ? { label: t('settings.moduleDetailChanges'), value: compareLink(commit.compareUrl) } : null,
    install ? { label: t('settings.moduleDetailInstalledAt'), value: installedAtText(install) } : null,
    installedBy ? { label: t('settings.moduleDetailInstalledBy'), value: installedBy } : null,
    { label: t('settings.moduleDetailFolder'), value: `modules/${module.id}`, code: true },
    // Kein Fehler-Eintrag hier: die Zeile selbst zeigt ihn schon als Alert, und
    // ein zweites Mal im aufgeklappten Detail las ein Screenreader ihn doppelt.
  ]);
  const disclosure = createDisclosure({
    id: `module-details-${String(module.id).replace(/[^\w-]/g, '_')}`,
    summary: t('settings.moduleDetailsToggle'),
    content,
  });
  disclosure.classList.add('settings-module-row__details');
  return disclosure;
}
