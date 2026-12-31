/**
 * Modul: Settings – E-Mail (SMTP)
 * Zweck: Admin-Konfiguration des SMTP-Servers inkl. Verbindungstest.
 * Abhängigkeiten: /api.js (email), /i18n.js, /utils/lit-draw.ts, /settings/components.ts
 */
import { html } from 'lit-html';
import { email } from '/api.js';
import { t } from '/i18n.js';
import { draw, elementsOf, fieldDefault, type Markup } from '/utils/lit-draw.ts';
import { createInlineError, createRetryState, settingRowTemplate } from '/settings/components.ts';
import { reportFieldError, reportFieldErrors } from '/components/form-feedback.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';

type EmailField = 'host' | 'port' | 'secure' | 'user' | 'pass' | 'fromAddress' | 'fromName';
type EnvControlled = Partial<Record<EmailField, boolean>>;
type EmailForm = HTMLFormElement & Record<Exclude<EmailField, 'secure'>, HTMLInputElement> & { secure: HTMLSelectElement };
type EmailError = { data?: { reason?: string } };

// Dieselbe Pruefung wie server/routes/email.js (emailConfigRefusal): der
// Server lehnt ab, die Seite sagt es schon vorher und am Feld.
const PORT_MIN = 1;
const PORT_MAX = 65535;
const FROM_ADDRESS_RE = /^[^\s@]+@[^\s@]+$/;

/** Fall der fehlgeschlagenen Testmail (services/email.js smtpFailureReason) -> Satz. */
const TEST_FAILURE_KEYS: Record<string, string> = {
  not_configured: 'email.testFailedNotConfigured',
  auth: 'email.testFailedAuth',
  connection: 'email.testFailedConnection',
  greeting: 'email.testFailedNoGreeting',
  stalled: 'email.testFailedStalled',
  tls: 'email.testFailedTls',
  rejected: 'email.testFailedRejected',
};

/** Absage des Servers (server/routes/email.js) -> [Feld, Schluessel]. */
const REFUSAL_FIELDS: Record<string, [EmailField, string]> = {
  email_port_invalid: ['port', 'email.portInvalid'],
  email_from_invalid: ['fromAddress', 'common.emailInvalid'],
};

const fieldMessage = (key: string) => t(key, { min: PORT_MIN, max: PORT_MAX });

/**
 * Was die Seite nicht schicken darf, als `[feld, schluessel]`. Der Port ist
 * eine ganze Zahl von 1 bis 65535 (auch leer ist er falsch: ohne Port gibt es
 * keine Verbindung), der Absender leer oder eine Adresse. Gesperrte Felder
 * (Umgebung) prueft sie nicht - sie werden nicht geschickt.
 * @returns {Array<['port'|'fromAddress', string]>}
 */
function emailConfigProblems({ port, fromAddress }: { port: unknown; fromAddress: unknown }, envControlled: EnvControlled = {}) {
  const problems: Array<['port' | 'fromAddress', string]> = [];
  const portRaw = String(port ?? '').trim();
  const portNum = Number(portRaw);
  if (envControlled.port !== true
    && (portRaw === '' || !Number.isInteger(portNum) || portNum < PORT_MIN || portNum > PORT_MAX)) {
    problems.push(['port', 'email.portInvalid']);
  }
  const from = String(fromAddress ?? '').trim();
  if (envControlled.fromAddress !== true && from !== '' && !FROM_ADDRESS_RE.test(from)) {
    problems.push(['fromAddress', 'common.emailInvalid']);
  }
  return problems;
}

/** Fall der fehlgeschlagenen Testmail -> Schluessel; ein unbekannter Fall bekommt den allgemeinen Satz. */
function testFailureKey(reason: string | null | undefined) {
  return Object.prototype.hasOwnProperty.call(TEST_FAILURE_KEYS, reason ?? '') ? TEST_FAILURE_KEYS[reason!] : 'email.testFailedUnknown';
}

export const __test = { emailConfigProblems, testFailureKey, REFUSAL_FIELDS };

const DEFAULTS = {
  host: '', port: 587, secure: 'starttls', user: '',
  fromAddress: '', fromName: 'Yuvomi', passwordSet: false, envControlled: {},
};

const SECURITY = [['ssl', 'email.securitySsl'], ['starttls', 'email.securityStarttls'], ['none', 'email.securityNone']];

/**
 * EIN FORMULAR-DIALEKT (R19, Critique 2026-10-16, Einstellungen B7): hier standen sieben Felder
 * UNTER ihren Etiketten in einer Karte - der zweite Dialekt neben den gruppierten Zeilen der
 * anderen Blaetter (Kueche, Darstellung). Jetzt Zeilen im Traeger: Etikett links, Feld rechts,
 * Hinweise darunter; der Zweck steht als Fuss der Gruppe.
 */
function formTemplate(cfg: typeof DEFAULTS, envControlled: EnvControlled): Markup {
  const locked = (field: EmailField) => envControlled[field] === true;
  const envHint = (field: EmailField) => html`<p class="form-hint" data-env-hint="${field}" ?hidden=${!locked(field)}>${t('settings.documentStorageEnvHint')}</p>`;
  return html`
    <section class="settings-section">
      <form class="settings-form" id="email-form" novalidate>
        <div class="row-carrier settings-group">
          ${settingRowTemplate({
            label: t('email.host'), labelFor: 'email-host', extra: envHint('host'),
            control: html`<input class="form-input" id="email-host" name="host" ${fieldDefault(cfg.host)} autocomplete="off"
              ?disabled=${locked('host')} ?readonly=${locked('host')} />`,
          })}
          ${settingRowTemplate({
            label: t('email.port'), labelFor: 'email-port', field: true, extra: envHint('port'),
            control: html`<input class="form-input" id="email-port" name="port" type="number" inputmode="numeric" min="${PORT_MIN}" max="${PORT_MAX}" step="1"
              ${fieldDefault(String(cfg.port))} ?disabled=${locked('port')} ?readonly=${locked('port')} />`,
          })}
          ${settingRowTemplate({
            label: t('email.security'), labelFor: 'email-secure', extra: envHint('secure'),
            control: html`<select class="form-input" id="email-secure" name="secure" ?disabled=${locked('secure')}>
              ${SECURITY.map(([value, key]) => html`<option value="${value}" ?selected=${value === cfg.secure}>${t(key)}</option>`)}
            </select>`,
          })}
          ${settingRowTemplate({
            label: t('email.user'), labelFor: 'email-user', extra: envHint('user'),
            control: html`<input class="form-input" id="email-user" name="user" ${fieldDefault(cfg.user)} autocomplete="off"
              ?disabled=${locked('user')} ?readonly=${locked('user')} />`,
          })}
          ${settingRowTemplate({
            label: t('email.password'), labelFor: 'email-pass', extra: envHint('pass'),
            description: t('email.passwordKeep'), descriptionId: 'email-pass-hint',
            control: html`<input class="form-input" id="email-pass" name="pass" type="password" autocomplete="new-password" aria-describedby="email-pass-hint"
              placeholder="${cfg.passwordSet ? '••••••••' : ''}" ?disabled=${locked('pass')} ?readonly=${locked('pass')} />`,
          })}
          ${settingRowTemplate({
            label: t('email.fromAddress'), labelFor: 'email-from', field: true, extra: envHint('fromAddress'),
            control: html`<input class="form-input" id="email-from" name="fromAddress" type="email" ${fieldDefault(cfg.fromAddress)}
              ?disabled=${locked('fromAddress')} ?readonly=${locked('fromAddress')} />`,
          })}
          ${settingRowTemplate({
            label: t('email.fromName'), labelFor: 'email-fromname', extra: envHint('fromName'),
            control: html`<input class="form-input" id="email-fromname" name="fromName" ${fieldDefault(cfg.fromName)}
              ?disabled=${locked('fromName')} ?readonly=${locked('fromName')} />`,
          })}
        </div>
        <p class="form-hint settings-group__footer">${t('email.purposeHint')}</p>
        <div id="email-notice"></div>
        <div class="settings-form-actions">
          <button type="button" class="btn btn--secondary" id="email-test">${t('email.test')}</button>
          <button type="submit" class="btn btn--primary" id="email-save">${t('email.save')}</button>
        </div>
      </form>
    </section>
  `;
}

export async function render(container: HTMLElement) {
  let cfg: typeof DEFAULTS;
  try {
    const res = await email.getConfig();
    // Der Server schickt immer alle Felder unter `data`. Ohne `data` ist es nicht
    // seine Antwort (Anmeldeseite eines Proxys: api.js macht daraus `null`) und
    // nicht "nie eingerichtet".
    if (!res?.data) throw new Error('email config: answer without data');
    cfg = { ...DEFAULTS, ...res.data };
  } catch (error) {
    // Kein Formular aus Vorgaben: wer es speichert, ueberschreibt die Konfiguration (#3432).
    container.replaceChildren(createRetryState({
      message: loadErrorSentence(error) ?? t('common.errorGeneric'),
      onRetry: () => render(container),
    }));
    return;
  }

  // env gewinnt über die Datenbank (server/services/email.js:resolve). Vorher
  // stand das nur im Code: die Seite zeigte Eingabefelder, speicherte in die
  // Datenbank, und der Wert wirkte nie - ohne jeden Hinweis. Was die Umgebung
  // bestimmt, ist jetzt sichtbar gesperrt, Feld für Feld.
  const envControlled: EnvControlled = cfg.envControlled ?? {};
  draw(container, formTemplate(cfg, envControlled));

  const form = container.querySelector<EmailForm>('#email-form')!;
  const notice = container.querySelector<HTMLElement>('#email-notice')!;
  const saveBtn = container.querySelector<HTMLButtonElement>('#email-save')!;
  const testBtn = container.querySelector<HTMLButtonElement>('#email-test')!;

  // Vorher trug dieses Feld die Klasse `settings-notice`, die in
  // `public/styles/` nie existiert hat: für Screenreader ein `role="status"`,
  // für Sehende ein nackter Textknoten mitten im Formular (Critique
  // 2026-07-27). Erfolg meldet jetzt der Toast wie in jedem anderen Blatt,
  // Fehler bleiben als `createInlineError` am Formular stehen.
  const showError = (msg: string) => notice.replaceChildren(createInlineError(msg));
  const showSuccess = (msg: string) => {
    notice.replaceChildren();
    showToast(msg, 'success');
  };

  /**
   * Prueft, was die Seite schicken wuerde (Re-Critique 2026-10-17: Port 99999
   * und der Absender "keine-mail" wurden mit "gespeichert" quittiert). Meldet
   * am Feld und gibt false zurueck, wenn etwas nicht stimmt. Gesperrte Felder
   * (Umgebung) prueft sie nicht - sie werden nicht geschickt.
   */
  function validate() {
    const problems = emailConfigProblems({ port: form.port.value, fromAddress: form.fromAddress.value }, envControlled);
    return !reportFieldErrors(problems.map(([field, key]) => [form[field], fieldMessage(key)]));
  }

  /** Eine Absage des Servers zum Feld - true, wenn sie dort steht. */
  function refusalAtField(error: unknown) {
    const field = REFUSAL_FIELDS[(error as EmailError | undefined)?.data?.reason!];
    if (!field) return false;
    reportFieldError(form[field[0]], fieldMessage(field[1]));
    return true;
  }

  /** Testmail ohne eigene Adresse: der Satz und der Weg dorthin (Konto -> E-Mail). */
  function showNoRecipient() {
    const error = createInlineError(t('email.testNoRecipient'));
    error.append(' ', ...elementsOf(html`<a href="/settings/personal/account" data-nav>${t('email.testNoRecipientLink')}</a>`));
    notice.replaceChildren(error);
  }

  function collect() {
    // Gesperrte Felder gar nicht erst mitschicken. Der Server ignoriert sie
    // ohnehin; sie wegzulassen hält die Absicht des Formulars ehrlich.
    const free = (field: EmailField) => envControlled[field] !== true;
    const body: Partial<Record<Exclude<EmailField, 'port'>, string>> & { port?: number } = {};
    if (free('host')) body.host = form.host.value.trim();
    if (free('secure')) body.secure = form.secure.value;
    if (free('user')) body.user = form.user.value.trim();
    if (free('fromAddress')) body.fromAddress = form.fromAddress.value.trim();
    if (free('fromName')) body.fromName = form.fromName.value.trim();
    if (free('port')) {
      const port = Number.parseInt(form.port.value, 10);
      if (Number.isFinite(port)) body.port = port;
    }
    if (free('pass') && form.pass.value) body.pass = form.pass.value;
    return body;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    notice.replaceChildren();
    if (!validate()) return;
    saveBtn.disabled = true;
    try {
      await email.saveConfig(collect());
      form.pass.value = '';
      showSuccess(t('email.saved'));
    } catch (error) {
      // Eigener Key: hier ist nichts getestet worden, nur gespeichert. Der
      // Satz der App, nie der englische Text des Servers.
      if (!refusalAtField(error)) showError(t('email.saveFailed', { error: errorSentence(error) }));
    } finally {
      saveBtn.disabled = false;
    }
  });

  testBtn.addEventListener('click', async () => {
    notice.replaceChildren();
    if (!validate()) return;
    testBtn.disabled = true;
    try {
      await email.saveConfig(collect()); // persist before testing
      const res = (await email.test())?.data;
      // Der Fall, nicht der Text von nodemailer ("Invalid login: 535 ..."):
      // er stand englisch auf einer deutschen Seite (Re-Critique 2026-10-17).
      if (res?.ok) showSuccess(t('email.testSuccess'));
      else showError(t(testFailureKey(res?.reason), { step: res?.step ?? '' }));
    } catch (error) {
      if (refusalAtField(error)) return;
      if ((error as EmailError | undefined)?.data?.reason === 'email_no_recipient') showNoRecipient();
      else showError(t('email.testFailed', { error: errorSentence(error) }));
    } finally {
      testBtn.disabled = false;
    }
  });
}
