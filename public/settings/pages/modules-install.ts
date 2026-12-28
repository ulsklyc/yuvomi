/**
 * Blatt: Einstellungen -> Module -> Eigenes Modul hinzufuegen (adminOnly)
 *
 * Ein Drittmodul ist JavaScript vom selben Ursprung: es laeuft mit der Sitzung
 * jedes Mitglieds, das es oeffnet. Es hier zu installieren ist dasselbe wie
 * einen Ordner nach `modules/` zu kopieren, nur ohne Shell-Zugang. Deshalb
 * steht der Sicherheitshinweis VOR den beiden Wegen, und ein neues Modul kommt
 * ausgeschaltet an - eingeschaltet wird es in "Aktive Module", wo der Admin
 * es vorher ansehen kann. Der ganze Weg ist eine Entscheidung des Betreibers
 * (`MODULES_ALLOW_WEB_INSTALL`, Review zu PR #1671): ohne den Schalter zeigt
 * das Blatt nur den Weg von Hand, genau wie bei einem schreibgeschuetzten oder
 * nicht dauerhaften Modulordner (`installPageStatus`).
 *
 * Zwei Wege, ein Ablauf (`runInstall`): GitHub-Adresse oder ZIP-Datei. Die
 * Antworten des Servers, die eine Rueckfrage brauchen, laufen hier wieder in
 * denselben Ablauf: 409 `exists` fragt, ob ersetzt werden soll, und schickt
 * dann mit `overwrite`; 422 `multiple` zeigt die gefundenen Module zur Wahl
 * und schickt dann mit `path`. `exists` kommt nur fuer einen Ordner MIT
 * Installationsdatensatz; einen von Hand kopierten ersetzt der Server nicht
 * (409 `not_web_installed`, Review Runde 4 zu PR #1671), und das Blatt zeigt
 * dann den Satz dazu (installErrorText) statt der Ersetzen-Rueckfrage.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { formatUnit, t } from '/i18n.js';
import { draw, elementsOf, fieldDefault, type Markup } from '/utils/lit-draw.ts';
import { beginModalOpen, confirmModal } from '/components/modal/index.ts';
import { navigate } from '/shell/navigation.ts';
import { refreshThirdPartyModules } from '/shell/modules.ts';
import { moduleDisplayLabel } from '/utils/extension-i18n.ts';
import { createDisclosure, createRetryState, createStatusSummary, settingRowTemplate } from '/settings/components.ts';
import { installErrorText } from '/settings/module-install-errors.ts';
import { loadErrorSentence } from '/utils/friendly-error.ts';

type ZipFile = { name?: string | null; size?: number | string | null };
type InstallSource = { kind: 'github'; url: string } | { kind: 'zip'; file: File };
type InstallOptions = { overwrite?: boolean; path?: string | null; [key: string]: unknown };
type InstallInfo = {
  writable?: boolean | null;
  webInstall?: boolean | null;
  persistent?: boolean | null;
  maxZipMb?: unknown;
  [key: string]: unknown;
};
type InstallPageStatus = 'not_writable' | 'web_install_off' | 'not_persistent';
type ModuleCandidate = { id?: string; name?: string; version?: string; path?: string };
type InstalledModule = { id?: string; version?: string };
type InstallResponse = { replaced?: boolean; data?: InstalledModule; skipped?: string[]; [key: string]: unknown };
type InstallErrorData = {
  reason?: string;
  existing?: ModuleCandidate;
  incoming?: ModuleCandidate;
  candidates?: ModuleCandidate[];
  [key: string]: unknown;
};
type InstallError = { status?: number; data?: InstallErrorData };
type CardState = {
  body: HTMLElement;
  form: HTMLFormElement;
  button: HTMLButtonElement;
  errorEl: HTMLElement;
  candidatesEl: HTMLElement;
  resultEl: HTMLElement;
  busy: boolean;
  onReset?: () => void;
};

const ACTIVE_MODULES_PATH = '/settings/modules/active';
const DEFAULT_MAX_ZIP_MB = 20;

// Die Abbildung reason -> Meldung liegt in /settings/module-install-errors.ts,
// weil auch der Loeschen-Toast in modules-active.ts sie braucht. Hier
// re-exportiert, damit Tests und Aufrufer sie weiter an dieser Stelle finden.
export { installErrorText };

/**
 * Pruefung VOR dem Hochladen: dieselben Grenzen wie der Server, damit ein
 * 300-MB-Video nicht erst ganz uebertragen wird, um dann abgelehnt zu werden.
 * @returns {string|null} Fehlermeldung oder null
 */
export function zipFileProblem(file: ZipFile | null | undefined, maxZipMb: number = DEFAULT_MAX_ZIP_MB) {
  if (!file) return null;
  if (!/\.zip$/i.test(String(file.name ?? ''))) return t('settings.installModuleFileNotZip');
  if (Number(file.size) > maxZipMb * 1024 * 1024) return t('settings.installModuleFileTooLarge', { max: maxZipMb });
  return null;
}

/** Query der ZIP-Route: `?overwrite=1&path=...` (beides optional). */
export function installQuery({ overwrite = false, path = null }: { overwrite?: boolean; path?: string | null } = {}) {
  const params = new URLSearchParams();
  if (overwrite) params.set('overwrite', '1');
  if (typeof path === 'string') params.set('path', path);
  const query = params.toString();
  return query ? `?${query}` : '';
}

/**
 * Groesse der gewaehlten Datei, Zahl und Einheit aus der Locale (formatUnit:
 * das Wort aus der UI-Sprache, die Ziffern aus der Region). Ein von Hand
 * gebautes "1.5 MB" ging an beidem vorbei (Review zu PR #1671).
 */
export function formatSize(bytes: unknown) {
  const size = Number(bytes) || 0;
  if (size >= 1024 * 1024) return formatUnit(size / (1024 * 1024), 'megabyte', { maximumFractionDigits: 1 });
  return formatUnit(Math.max(1, Math.round(size / 1024)), 'kilobyte', { maximumFractionDigits: 0 });
}

function moduleWithVersion(name: string, version: string | null | undefined) {
  return version ? `${name} ${version}` : name;
}

function sendInstall(source: InstallSource, options: InstallOptions) {
  if (source.kind === 'github') {
    const body: { url: string; overwrite?: boolean; path?: string } = { url: source.url };
    if (options.overwrite) body.overwrite = true;
    if (typeof options.path === 'string') body.path = options.path;
    return api.post('/modules/install/github', body);
  }
  return api.rawPost(`/modules/install/zip${installQuery(options)}`, source.file, { 'Content-Type': 'application/zip' });
}

/** Eine Karte: ein Weg, sein Formular, darunter die Wahl unter mehreren Modulen und das Ergebnis. */
function installCard({ kind, icon, title, hint, fields, ready }: {
  kind: InstallSource['kind']; icon: string; title: string; hint: string; fields: Markup; ready: boolean;
}): Markup {
  return html`
      <div class="settings-card settings-backup-card">
        <div class="settings-backup-card__icon">
          <i data-lucide="${icon}" aria-hidden="true"></i>
        </div>
        <div class="settings-backup-card__body" data-install-card="${kind}">
          <h3 class="settings-card__title">${title}</h3>
          <p class="form-hint">${hint}</p>
          <form class="settings-form settings-form--compact" data-install-form novalidate>
            ${fields}
            <div class="form-error" role="alert" data-install-error hidden></div>
            <div class="settings-form-actions">
              <button type="submit" class="btn btn--primary" data-install-button ?disabled=${!ready}>${t('settings.installModuleButton')}</button>
            </div>
          </form>
          <div data-install-candidates hidden></div>
          <div class="settings-module-install__result" role="status" data-install-result></div>
        </div>
      </div>`;
}

function installPage(maxZipMb: number): Markup {
  return html`
    <section class="settings-section">
      ${noticeElement()}
      ${installCard({
        kind: 'github',
        icon: 'github',
        title: t('settings.installModuleGithubTitle'),
        hint: t('settings.installModuleGithubHint'),
        ready: true,
        // EIN FORMULAR-DIALEKT (R19, Einstellungen B7): die Adresse als
        // Zeile der Gruppe, die Beispiele darunter.
        fields: html`
            <div class="row-carrier settings-group">
              ${settingRowTemplate({
                label: t('settings.installModuleGithubUrlLabel'), labelFor: 'module-install-url',
                description: t('settings.installModuleGithubExamples'), descriptionId: 'module-install-url-hint',
                control: html`<input class="form-input" type="url" id="module-install-url" name="url" inputmode="url"
                autocomplete="off" spellcheck="false" autocapitalize="off"
                placeholder="https://github.com/owner/repo" aria-describedby="module-install-url-hint" />`,
              })}
            </div>`,
      })}
      ${installCard({
        kind: 'zip',
        icon: 'file-archive',
        title: t('settings.installModuleZipTitle'),
        hint: t('settings.installModuleZipHint', { max: maxZipMb }),
        ready: false,
        fields: html`
            <label class="settings-backup-dropzone" id="module-install-dropzone" for="module-install-file">
              <i data-lucide="upload-cloud" aria-hidden="true"></i>
              <span><span class="u-pointer-only">${t('settings.installModuleDropzoneTitle')}</span><span class="u-touch-only">${t('settings.installModuleDropzoneTitleTouch')}</span></span>
              <small>${t('settings.installModuleDropzoneHint')}</small>
            </label>
            <input class="sr-only" type="file" id="module-install-file" accept=".zip,application/zip" />
            <div class="settings-backup-file" data-install-file hidden></div>`,
      })}
    </section>
  `;
}

function noticeElement() {
  return createStatusSummary({
    title: t('settings.installModuleSecurityTitle'),
    status: t('settings.installModuleSecurityText'),
    details: [t('settings.installModuleSecurityDisabled')],
    tone: 'warning',
    // Direkt unter dem Blatt-Titel (h1): sonst springt das Outline auf h3.
    level: 2,
  });
}

/**
 * Warum das Blatt keine Installationswege zeigt, oder null, wenn es sie zeigt.
 * Drei Faelle, ein Bild (der "Weg von Hand" mit Link auf MODULES.md):
 *  - 'not_writable': der Modulordner ist schreibgeschuetzt (:ro-Mount);
 *  - 'web_install_off': der Betreiber hat `MODULES_ALLOW_WEB_INSTALL` nicht
 *    gesetzt - der Server lehnt jede Installation mit 403 ab, Knoepfe, die nur
 *    scheitern koennen, gibt es nicht;
 *  - 'not_persistent': der Ordner liegt im Container statt auf einem Volume,
 *    ein installiertes Modul waere nach dem naechsten Update weg (Umbrel,
 *    Container ohne Volume). Frueher nur ein Hinweis ueber den Knoepfen; seit
 *    dem Review zu PR #1671 wie schreibgeschuetzt.
 * Die Reihenfolge ist die Haerte: ein :ro-Mount hilft auch der Schalter nicht,
 * und ein Schalter, der aus ist, erklaert mehr als ein fehlendes Volume. Nur
 * ein sicheres `false` zaehlt; `null` heisst "unbekannt" und bleibt still.
 * @returns {'not_writable'|'web_install_off'|'not_persistent'|null}
 */
export function installPageStatus(info: InstallInfo | null | undefined): InstallPageStatus | null {
  if (info?.writable === false) return 'not_writable';
  if (info?.webInstall === false) return 'web_install_off';
  if (info?.persistent === false) return 'not_persistent';
  return null;
}

const STATUS_KEYS = Object.freeze({
  not_writable: {
    title: 'settings.installModuleNotWritableTitle',
    status: 'settings.installModuleNotWritableText',
    hint: 'settings.installModuleNotWritableHint',
  },
  web_install_off: {
    title: 'settings.installModuleWebInstallOffTitle',
    status: 'settings.installModuleWebInstallOffText',
    hint: 'settings.installModuleWebInstallOffHint',
  },
  not_persistent: {
    title: 'settings.installModuleNotWritableTitle',
    status: 'settings.installModuleNotPersistentText',
    hint: 'settings.installModuleNotPersistentHint',
  },
});

/** Der Weg von Hand: Ueberschrift, Grund, Hinweis und der Link auf MODULES.md. */
function manualWayElement(status: InstallPageStatus) {
  const keys = STATUS_KEYS[status];
  const [link] = elementsOf(html`<a class="btn btn--secondary" href="https://github.com/ulsklyc/yuvomi/blob/main/MODULES.md" target="_blank" rel="noopener noreferrer">${t('settings.installModuleManualLink')}</a>`);
  return createStatusSummary({
    title: t(keys.title),
    status: t(keys.status),
    details: [t(keys.hint)],
    tone: 'warning',
    level: 2,
    action: link,
  });
}

/** Die Bausteine einer Karte; `busy` sperrt sie fuer die Dauer einer Anfrage. */
function cardState(body: HTMLElement): CardState {
  return {
    body,
    form: body.querySelector<HTMLFormElement>('[data-install-form]')!,
    button: body.querySelector<HTMLButtonElement>('[data-install-button]')!,
    errorEl: body.querySelector<HTMLElement>('[data-install-error]')!,
    candidatesEl: body.querySelector<HTMLElement>('[data-install-candidates]')!,
    resultEl: body.querySelector<HTMLElement>('[data-install-result]')!,
    busy: false,
  };
}

function showError(card: CardState, message: string) {
  card.errorEl.textContent = message || t('settings.installModuleErrorGeneric');
  card.errorEl.hidden = false;
}

function clearError(card: CardState) {
  card.errorEl.textContent = '';
  card.errorEl.hidden = true;
}

function clearCandidates(card: CardState) {
  card.candidatesEl.replaceChildren();
  card.candidatesEl.hidden = true;
}

/**
 * Waehrend der Anfrage wird der Knopf NICHT `disabled` - dasselbe wie beim
 * Einspielen eines Backups (admin-backup.ts): ein deaktivierter Knopf nimmt
 * den Fokus nicht an, den die Ersetzen-Rueckfrage ihm beim Schliessen
 * zurueckgibt. Die Sperre haelt `busy`, `aria-disabled` sagt sie an.
 */
function setBusy(card: CardState, busy: boolean, button: HTMLButtonElement | null = card.button) {
  card.busy = busy;
  if (!button) return;
  if (busy) {
    button.dataset.idleLabel = button.textContent as string;
    button.setAttribute('aria-disabled', 'true');
    button.textContent = t('settings.installModuleInstalling');
  } else {
    button.removeAttribute('aria-disabled');
    if (button.dataset.idleLabel) button.textContent = button.dataset.idleLabel as string;
    delete button.dataset.idleLabel;
  }
}

/**
 * Der Satz unter "installiert": das Modul ist aus. Neu installiert ODER
 * ersetzt - jedes Ersetzen nimmt die Freigabe zurueck (module-install.js
 * schreibt `approved: false` in den Installationsdatensatz, Review zu PR
 * #1671), und das muss hier stehen, sonst sucht der Admin, warum sein Modul
 * ploetzlich fehlt.
 */
export function successStatus(response: InstallResponse | null | undefined) {
  return response?.replaced
    ? t('settings.installModuleSuccessReplaced')
    : t('settings.installModuleSuccessDisabled');
}

/**
 * Frage und Detail fuer 409 `exists`. Das Detail sagt vorher, was der Server
 * nachher tut: ein Ersetzen schaltet das Modul aus, bis der Admin es wieder
 * freigibt - es darf nicht wie ein harmloses Update klingen.
 * @returns {{ question: string, detail: string }}
 */
export function replaceConfirmText(data: InstallErrorData = {}) {
  const existing: ModuleCandidate = data.existing ?? {};
  return {
    question: t('settings.installModuleReplaceConfirm', {
      name: existing.name || existing.id || '',
      from: existing.version || t('settings.installModuleVersionUnknown'),
      to: data.incoming?.version || t('settings.installModuleVersionNew'),
    }),
    detail: t('settings.installModuleReplaceDetail'),
  };
}

/** Optionen fuer den zweiten Versuch mit dem gewaehlten Kandidaten; '' ist die Wurzel. */
export function candidateInstallOptions(options: InstallOptions, candidate: ModuleCandidate | null | undefined) {
  return { ...options, path: String(candidate?.path ?? '') };
}

function toActiveModules(event: Event) {
  event.preventDefault();
  navigate(ACTIVE_MODULES_PATH);
}

function installedNotice(response: InstallResponse | null | undefined): Markup {
  const module: InstalledModule = response?.data ?? {};
  const name = moduleDisplayLabel(module as InstalledModule & { id: string }) || module.id || '';
  const [open] = elementsOf(html`<a class="btn btn--secondary" href="/settings/modules/active" data-install-open-active @click=${toActiveModules}>${t('settings.installModuleOpenActive')}</a>`);
  const skipped = Array.isArray(response?.skipped) ? response.skipped.filter((entry) => typeof entry === 'string') : [];
  const [skippedList] = elementsOf(html`<div
    ><p class="form-hint">${t('settings.installModuleSkippedHint')}</p
    ><ul class="settings-module-install__skipped">${skipped.map((path) => html`<li><code>${path}</code></li>`)}</ul
  ></div>`);
  return html`<div>${createStatusSummary({
    title: t('settings.installModuleSuccess', { module: moduleWithVersion(name, module.version) }),
    status: successStatus(response),
    tone: 'success',
    action: open,
  })}${skipped.length ? createDisclosure({
    id: `module-install-skipped-${Date.now()}`,
    summary: t('settings.installModuleSkippedTitle'),
    content: skippedList,
  }) : nothing}</div>`;
}

/** Eine Meldung an der Wahl, `null` nimmt sie weg. Sagt, ob die Wahl ueberhaupt dasteht. */
function showCandidateError(card: CardState, message: string | null) {
  const line = card.candidatesEl.querySelector<HTMLElement>('[data-candidate-error]');
  if (!line) return false;
  if (message !== null) line.textContent = message;
  line.hidden = message === null;
  return true;
}

/**
 * Mehrere `module.json` im Archiv: zur Wahl stellen, mit Name, Kennung,
 * Version und Ordner - zwei Beispielmodule eines Repos heissen oft gleich.
 * Ausserhalb des Formulars, damit die Wahl keinen offenen Stand fuer den
 * Verlassen-Schutz hinterlaesst.
 */
function showCandidates(card: CardState, source: InstallSource, options: InstallOptions, candidates: ModuleCandidate[]) {
  const group = `module-install-candidate-${card.body.dataset.installCard}`;
  const candidate = (entry: ModuleCandidate, index: number) => html`
        <label class="settings-module-candidate">
          <input type="radio" name="${group}" ${fieldDefault(String(index))} />
          <span class="settings-module-candidate__text">
            <strong>${entry.name || entry.id || entry.path || ''}</strong>
            <span class="form-hint">${t('settings.installModuleCandidateMeta', {
              id: entry.id || '',
              version: entry.version || t('settings.installModuleVersionUnknown'),
              path: entry.path || '/',
            })}</span>
          </span>
        </label>`;
  const firstRadio = () => card.candidatesEl.querySelector<HTMLInputElement>('input[type="radio"]');
  const installChosen = (event: Event) => {
    if (card.busy) return;
    const chosen = card.candidatesEl.querySelector<HTMLInputElement>(`input[name="${group}"]:checked`);
    if (!chosen) {
      showCandidateError(card, t('settings.installModuleCandidateRequired'));
      firstRadio()?.focus();
      return;
    }
    runInstall(card, source, candidateInstallOptions(options, candidates[Number(chosen.value)]), event.currentTarget as HTMLButtonElement);
  };
  draw(card.candidatesEl, html`<fieldset class="settings-module-candidates" @change=${() => showCandidateError(card, null)}>
    <legend class="form-label">${t('settings.installModuleCandidatesTitle')}</legend>
    <p class="form-hint">${t('settings.installModuleCandidatesHint')}</p>
    <div class="settings-module-candidates__list">${candidates.map(candidate)}</div>
    <div class="form-error" role="alert" data-candidate-error hidden></div>
    <div class="settings-form-actions">
      <button type="button" class="btn btn--primary" data-install-selected @click=${installChosen}>${t('settings.installModuleSelectedButton')}</button>
    </div>
  </fieldset>`);
  card.candidatesEl.hidden = false;
  // Die Wahl ist jetzt der naechste Schritt: der Fokus geht zur ersten Option.
  firstRadio()?.focus();
}

/**
 * Der eine Ablauf beider Karten. `button` ist der Knopf, der ihn ausgeloest
 * hat (Installieren oder "Ausgewaehltes installieren").
 */
async function runInstall(card: CardState, source: InstallSource, options: InstallOptions = {}, button: HTMLButtonElement = card.button) {
  if (card.busy) return;
  clearError(card);
  card.resultEl.replaceChildren();
  setBusy(card, true, button);
  // Die Ersetzen-Frage entsteht erst aus der Antwort (#2134): hat der Nutzer
  // inzwischen einen Dialog geoeffnet oder die Seite verlassen, verdraengte
  // confirmModal den Dialog oder ginge dort auf - und ein Ja ersetzte das Modul.
  const wish = beginModalOpen();
  let response: InstallResponse | null | undefined;
  try {
    response = await sendInstall(source, options);
  } catch (error) {
    setBusy(card, false, button);
    const reason = (error as InstallError)?.data?.reason;
    if ((error as InstallError)?.status === 409 && reason === 'exists' && (error as InstallError).data?.existing && !options.overwrite) {
      if (wish.aborted) {
        // Keine Frage, aber der Stand an der Karte: das Modul gibt es schon.
        showError(card, installErrorText(error));
        return;
      }
      const { question, detail } = replaceConfirmText((error as InstallError).data);
      const ok = await confirmModal(question, {
        confirmLabel: t('settings.installModuleReplaceButton'),
        detail,
      });
      if (ok) await runInstall(card, source, { ...options, overwrite: true }, button);
      return;
    }
    if ((error as InstallError)?.status === 422 && reason === 'multiple' && Array.isArray((error as InstallError).data?.candidates) && (error as InstallError).data!.candidates!.length) {
      showCandidates(card, source, options, (error as InstallError).data!.candidates!);
      return;
    }
    if (button !== card.button && button?.isConnected && showCandidateError(card, installErrorText(error))) return;
    showError(card, installErrorText(error));
    return;
  }

  setBusy(card, false, button);
  clearCandidates(card);
  // Formular leeren: ein installiertes Modul ist kein offener Stand, und der
  // Verlassen-Schutz (dirty-guard.js) gibt das Formular am `reset` frei.
  card.form.reset();
  card.onReset?.();
  draw(card.resultEl, installedNotice(response));
  // "Ausgewaehltes installieren" ist mit der Kandidatenliste verschwunden; ohne
  // Ziel fiele der Fokus auf <body>. Der naechste Schritt ist "Aktive Module
  // oeffnen" (dort wird das Modul eingeschaltet) - also dorthin.
  if (button !== card.button) {
    card.resultEl.querySelector<HTMLElement>('[data-install-open-active]')?.focus();
  }
  try {
    await refreshThirdPartyModules();
  } catch (error) {
    console.warn('[Settings] Module catalog refresh failed:', error);
  }
}

function bindGithubCard(body: HTMLElement) {
  const card = cardState(body);
  const input = body.querySelector<HTMLInputElement>('#module-install-url')!;
  // Eine geaenderte Adresse macht die Kandidaten der alten wertlos: sie stammen
  // aus einem anderen Archiv, und "Ausgewaehltes installieren" schickte die
  // NEUE Adresse mit einem Pfad aus der alten.
  input.addEventListener('input', () => {
    clearError(card);
    clearCandidates(card);
  });
  card.form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (card.busy) return;
    const url = input.value.trim();
    if (!url) {
      showError(card, t('settings.installModuleUrlRequired'));
      input.focus();
      return;
    }
    clearCandidates(card);
    runInstall(card, { kind: 'github', url });
  });
}

function bindZipCard(body: HTMLElement, maxZipMb: number) {
  const card = cardState(body);
  const fileInput = body.querySelector<HTMLInputElement>('#module-install-file')!;
  const selected = body.querySelector<HTMLElement>('[data-install-file]')!;
  const dropzone = body.querySelector<HTMLElement>('#module-install-dropzone')!;

  function setFile(file: File | null | undefined) {
    clearError(card);
    clearCandidates(card);
    if (!file) {
      selected.hidden = true;
      selected.textContent = '';
      card.button.disabled = true;
      return;
    }
    selected.textContent = `${file.name} · ${formatSize(file.size)}`;
    selected.hidden = false;
    const problem = zipFileProblem(file, maxZipMb);
    card.button.disabled = Boolean(problem);
    if (problem) showError(card, problem);
  }
  card.onReset = () => setFile(null);

  fileInput.addEventListener('change', () => setFile(fileInput.files?.[0]));
  dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('settings-backup-dropzone--active');
  });
  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('settings-backup-dropzone--active');
  });
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('settings-backup-dropzone--active');
    const file = (event as DragEvent).dataTransfer?.files?.[0];
    if (!file) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    fileInput.files = transfer.files;
    setFile(file);
  });

  card.form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (card.busy) return;
    const file = fileInput.files?.[0];
    if (!file) return;
    const problem = zipFileProblem(file, maxZipMb);
    if (problem) {
      showError(card, problem);
      return;
    }
    clearCandidates(card);
    runInstall(card, { kind: 'zip', file });
  });
}

export async function render(container: HTMLElement) {
  container.replaceChildren();

  let info: InstallInfo | undefined;
  try {
    info = (await api.get('/modules/install/info'))?.data ?? {};
  } catch (error) {
    draw(container, html`${createRetryState({
      message: loadErrorSentence(error) ?? t('settings.loadError'),
      onRetry: () => render(container),
    })}`);
    return;
  }

  // Schreibgeschuetzt, Schalter aus oder nicht dauerhaft: keine Knoepfe, die
  // nur scheitern koennen oder deren Ergebnis das naechste Update loescht -
  // stattdessen der Weg von Hand (installPageStatus).
  const status = installPageStatus(info);
  if (status) {
    draw(container, html`${manualWayElement(status)}`);
    return;
  }

  const maxZipMb = Number(info!.maxZipMb) > 0 ? Number(info!.maxZipMb) : DEFAULT_MAX_ZIP_MB;
  draw(container, installPage(maxZipMb));
  bindGithubCard(container.querySelector<HTMLElement>('[data-install-card="github"]')!);
  bindZipCard(container.querySelector<HTMLElement>('[data-install-card="zip"]')!, maxZipMb);
}

// #2134: der Ablauf einer Karte fuer test-late-modal-open.js (die Ersetzen-Frage nach einer 409).
export const __test = { runInstall } as { runInstall: (...args: unknown[]) => Promise<void> };
