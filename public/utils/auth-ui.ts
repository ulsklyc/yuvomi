/**
 * Modul: Bausteine der Auth-Seiten (auth-ui)
 * Zweck: EIN Kopf, EIN Passwortfeld, EIN Fehlerfeld fuer Anmeldung,
 *        Ersteinrichtung, Einladung und Passwort-Reset.
 * Abhaengigkeiten: lit-html, /utils/lit-draw.ts, /utils/brand-mark.ts
 *
 * Kopf, Fehlerfeld und Passwortregel sind lit-Templates (docs/frontend-templates.md): die
 * Seite setzt sie in ihr eigenes `html` ein.
 *
 * WARUM (Critique 2026-10-05, R16 "Bausteine werden nicht vererbt"): die fuenf
 * Seiten vor der Anmeldung bauten dieselben drei Dinge je selbst.
 * - Die Marke stand nur auf der Anmeldung; Einrichtung, Einladung und Reset
 *   begannen ohne ein Zeichen, wessen Seite das ist - ausgerechnet dort, wo
 *   jemand ueber einen Link aus einer E-Mail ankommt.
 * - Das Auge am Passwortfeld gab es auf Anmeldung und Einrichtung (zweimal
 *   derselbe Code), auf Einladung und Reset nicht - dort tippt man ein NEUES
 *   Passwort zweimal blind.
 * - Das Fehlerfeld stand in drei Fassungen da: `role="alert"` mit
 *   `tabindex="-1"`, `role="alert"` mit `aria-live="polite"` (ein Widerspruch:
 *   alert ist assertiv) und beides gemischt.
 */
import { html, nothing } from 'lit-html';
import type { TemplateResult } from 'lit-html';
import { brandMarkSvg } from '/utils/brand-mark.ts';
import { foreign } from '/utils/lit-draw.ts';

const DEFAULT_APP_NAME = 'Yuvomi';
const APP_NAME_STORAGE_KEY = 'yuvomi-app-name';

type AuthField = HTMLElement & {
  form?: HTMLFormElement | null;
  _authFlagged?: boolean;
  _authHome?: { parent: Node | null; next: ChildNode | null };
};

/** Der Name, unter dem dieser Haushalt die App fuehrt (zuletzt vom Server gemeldet). */
export function getStoredAppName() {
  try {
    return localStorage.getItem(APP_NAME_STORAGE_KEY) || DEFAULT_APP_NAME;
  } catch {
    return DEFAULT_APP_NAME;
  }
}

/**
 * Der Kopf einer Auth-Seite: Marke, Name, optional ein Satz darunter.
 *
 * `heading: true` macht den Namen zur <h1> (Anmeldung, Einrichtung - die Karte
 * darunter traegt keinen eigenen Titel). `false` setzt ihn als Absatz ueber
 * eine Karte, die ihre eigene <h1> hat (Einladung, Reset): eine Seite, eine h1.
 *
 * @param o
 * @param [o.appName]
 * @param [o.tagline]
 * @param [o.heading=true]
 */
export function authHero({ appName = getStoredAppName(), tagline = '', heading = true }: { appName?: string; tagline?: string; heading?: boolean } = {}): TemplateResult {
  return html`
      <div class="auth-hero${heading ? '' : ' auth-hero--compact'}">
        <span class="auth-hero__mark" aria-hidden="true">${foreign(brandMarkSvg())}</span>
        ${heading ? html`<h1 class="auth-hero__title">${appName}</h1>` : html`<p class="auth-hero__title">${appName}</p>`}
        ${tagline ? html`<p class="auth-hero__tagline">${tagline}</p>` : nothing}
      </div>`;
}

/**
 * Das eine Fehlerfeld. `role="alert"` sagt den Fehler sofort an (und bringt
 * sein eigenes, assertives Live-Verhalten mit - kein `aria-live` daneben);
 * `tabindex="-1"` laesst die Seite den Fokus darauf setzen, damit auch
 * sehende Tastaturnutzer dort landen, wo die Meldung steht.
 */
export function authError(id: string): TemplateResult {
  return html`<div class="form-error" id=${id} role="alert" tabindex="-1" hidden></div>`;
}

/**
 * Das Auge am Passwortfeld: umhuellt das Feld und haengt den Umschalter an.
 * Ein echter Knopf nach dem Feld in der Tab-Folge, sein Name nennt, was der
 * naechste Druck tut ("Passwort anzeigen" / "Passwort verbergen").
 *
 * @param input
 * @param labels  schon uebersetzt
 * @returns
 */
export function wirePasswordToggle(input: HTMLInputElement | null, { show, hide }: { show: string; hide: string }): HTMLButtonElement | null {
  if (!input?.parentNode) return null;
  const wrapper = document.createElement('div');
  wrapper.className = 'input-password-wrapper';
  input.parentNode.insertBefore(wrapper, input);
  wrapper.appendChild(input);

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'password-toggle';
  toggle.setAttribute('aria-label', show);
  const icon = document.createElement('i');
  icon.setAttribute('data-lucide', 'eye');
  icon.setAttribute('aria-hidden', 'true');
  toggle.appendChild(icon);
  wrapper.appendChild(toggle);
  if (window.lucide) window.lucide.createIcons({ el: toggle });

  toggle.addEventListener('click', () => {
    const reveal = input.type === 'password';
    input.type = reveal ? 'text' : 'password';
    // Lucide ersetzt das <i> durch ein <svg>: das Zeichen wird neu gesetzt,
    // nicht umgeschrieben.
    const next = document.createElement('i');
    next.setAttribute('data-lucide', reveal ? 'eye-off' : 'eye');
    next.setAttribute('aria-hidden', 'true');
    toggle.replaceChildren(next);
    toggle.setAttribute('aria-label', reveal ? hide : show);
    if (window.lucide) window.lucide.createIcons({ el: toggle });
  });
  return toggle;
}

/**
 * DIE PASSWORTREGEL VOR DEM ERSTEN VERSUCH (Modern-Web-Guidance-Audit,
 * Befund 15). Einrichtung, Einladung und Reset nannten "mindestens 8 Zeichen"
 * erst als Fehler, nachdem man abgeschickt hatte. Der Hinweis steht unter dem
 * neuen Passwort, das Feld zeigt per `aria-describedby` auf ihn.
 *
 * @param id    die id, auf die das Feld zeigt
 * @param text  schon uebersetzt
 */
export function passwordRule(id: string, text: string): TemplateResult {
  return html`<p class="auth-form__hint" id=${id}>${text}</p>`;
}

/**
 * DER FEHLER STEHT AM FELD, nicht nur im Fehlerfeld oben: `aria-invalid` und
 * ein `aria-describedby` auf die Meldung (ein vorhandener Hinweis bleibt
 * davor stehen). Die naechste Eingabe in diesem Feld nimmt beides zurueck.
 *
 * @param field
 * @param errorEl  das Fehlerfeld aus `authError()`
 */
export function flagField(field: AuthField | null, errorEl: AuthField | null): void {
  if (!field || !errorEl?.id) return;
  field.setAttribute('aria-invalid', 'true');
  // EIN FEHLERBILD (Critique R24 G6-Zugang-P2-1): das Feld wird rot, auf
  // JEDER Zugangsseite. Bis R24 tat das nur die Anmeldung von Hand;
  // Einrichtung und Einladung markierten das Feld nur fuer Vorlesehilfen.
  field.closest?.('.form-group')?.classList?.add('form-group--error');
  const ids = (field.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
  if (!ids.includes(errorEl.id)) field.setAttribute('aria-describedby', [...ids, errorEl.id].join(' '));
  if (field._authFlagged) return;
  field._authFlagged = true;
  // Wer das Feld korrigiert, nimmt die Meldung mit - auf JEDER Seite, nicht nur
  // dort, wo ein eigener Eingabe-Handler sie ausblendet: auf Einladung und Reset
  // stand "stimmt nicht ueberein" sonst bis zum naechsten Absenden da
  // (Codex-Review zu #2059). Ohne Formular nur dieses Feld.
  field.addEventListener('input', () => {
    if (field.form) hideAuthError(field.form, errorEl);
    else unflagField(field, errorEl);
  }, { once: true });
}

/**
 * DIE MELDUNG STEHT AM FELD, UND DER FOKUS AUCH (R23 D14, Critique G6 P2/P3).
 * Einrichtung und Anmeldung sammelten jeden Fehler im Kasten unten vor dem
 * Knopf, und der Fokus blieb auf dem Knopf bzw. ging auf den Kasten: wer
 * "Die Passwoerter stimmen nicht ueberein" las, musste das Feld selbst
 * suchen. Gehoert die Meldung zu einem Feld, zieht DASSELBE Fehlerfeld unter
 * dieses Feld (eine Meldung, ein `role="alert"`), das Feld wird markiert
 * (`flagField`) und bekommt den Fokus. Ohne Feld (Sperre, Verbindung) steht es
 * wieder an seinem Platz vor dem Knopf und nimmt den Fokus selbst.
 *
 * @param errorEl  das Fehlerfeld aus `authError()`
 * @param message            schon uebersetzt
 * @param [field]  das Feld, zu dem die Meldung gehoert
 */
export function showAuthError(errorEl: AuthField | null, message: string, field: AuthField | null = null): void {
  if (!errorEl) return;
  if (!errorEl._authHome) errorEl._authHome = { parent: errorEl.parentNode ?? null, next: errorEl.nextSibling ?? null };
  const group = field?.closest?.('.form-group');
  if (group?.appendChild) group.appendChild(errorEl);
  else if (errorEl._authHome.parent?.insertBefore && errorEl.parentNode !== errorEl._authHome.parent) {
    errorEl._authHome.parent.insertBefore(errorEl, errorEl._authHome.next);
  }
  errorEl.textContent = message;
  errorEl.hidden = false;
  if (field) {
    flagField(field, errorEl);
    field.focus?.();
  } else {
    errorEl.focus?.();
  }
}

/** Nimmt Markierung und Verweis auf die Meldung von EINEM Feld. */
function unflagField(field: AuthField, errorEl: AuthField): void {
  field._authFlagged = false;
  field.removeAttribute('aria-invalid');
  field.closest?.('.form-group')?.classList?.remove('form-group--error');
  const rest = (field.getAttribute('aria-describedby') || '').split(/\s+/).filter((id) => id && id !== errorEl.id);
  if (rest.length) field.setAttribute('aria-describedby', rest.join(' '));
  else field.removeAttribute('aria-describedby');
}

/**
 * MELDUNG WEG, MARKIERUNGEN WEG - zusammen (Codex-Review zu #2059). Blendete
 * eine Seite ihr Fehlerfeld bei der ersten Eingabe aus, blieben die ANDEREN
 * markierten Felder `aria-invalid` und zeigten auf eine Meldung, die niemand
 * mehr sah. Wer die Meldung ausblendet, nimmt hiermit jede Markierung ab, die
 * auf sie zeigt.
 *
 * @param form
 * @param errorEl
 */
export function hideAuthError(form: AuthField | null, errorEl: AuthField | null): void {
  if (!errorEl) return;
  errorEl.hidden = true;
  for (const field of form?.querySelectorAll?.('[aria-invalid="true"]') ?? []) {
    if ((field.getAttribute('aria-describedby') || '').split(/\s+/).includes(errorEl.id)) unflagField(field as AuthField, errorEl);
  }
}
