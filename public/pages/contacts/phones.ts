/**
 * Part of the contacts page; the entry and the order of the parts: contacts/index.ts.
 */

import { t } from '/i18n.js';
import { getPhoneFormatter, createAsYouType } from '/utils/phone.ts';
import { state } from './state.ts';

// Progressive Enhancement der Telefon-Anzeige: formatiert sichtbare Nummern und
// hebt tel:-Links auf E.164. Läuft NACH dem Rohwert-Render (der Rohwert bleibt bis
// dahin sichtbar) und ist rein additiv - schlägt das Laden der Vendor-Lib fehl
// (offline vor Erstbesuch), bleibt jede Nummer 1:1 als Rohwert stehen.
export async function enhancePhones(root: ParentNode | null | undefined) {
  if (!root) return;
  const els = root.querySelectorAll<HTMLElement>('[data-phone-raw]');
  if (!els.length) return;
  // Lib EINMAL laden, dann synchron über alle Elemente mappen (kein await pro
  // Nummer). Offline/Ladefehler → Rohwerte bleiben unverändert stehen.
  const fmt = await getPhoneFormatter();
  if (!fmt) return;
  const country = state.defaultCountry;
  for (const el of els) {
    const raw = el.dataset.phoneRaw!;
    if (el.tagName === 'A') {
      // href aktualisieren. Ein Aktionslink ("Anrufen", Icon) behaelt sein Wort.
      (el as HTMLAnchorElement).href = fmt.tel(raw, country);
      // TRAEGT DER LINK DIE NUMMER SELBST (Zeile der Detailansicht), bekommt er
      // dieselbe Anzeige wie die Listenzeile (Critique R21, a3): vorher stand
      // in der Liste "+49 231 4452210", im Detail derselbe Kontakt als
      // "+49 231 445 2210" - der Zweig hier setzte nur das Ziel.
      if (el.textContent!.trim() !== raw.trim()) continue;
    }
    const display = fmt.display(raw, country);
    // Nummer ist immer LTR - in RTL-Locales (ar/fa) sonst Bidi-Umbruch bei '+'.
    el.setAttribute('dir', 'ltr');
    // Nur den ANZEIGETEXT setzen - der Rohwert lebt weiter in data-phone-raw.
    if (display !== raw) el.textContent = display;
  }
}

// Telefon-Tipphilfe im Formular: unverbindliche AsYouType-Vorschau, sobald ein
// Telefonfeld fokussiert/getippt wird, plus ein nicht-blockierender Hinweis, wenn
// die Nummer unplausibel wirkt. Ein gemeinsamer Hinweis pro Telefon-Gruppe folgt
// dem aktiven Feld. Die Felder selbst werden NIE umgeschrieben - gespeichert wird
// ausschließlich der rohe Feldinhalt (kein Datenverlust, auch bei aktiver Eingabe).
export async function wirePhoneHints(panel: ParentNode) {
  const group    = panel.querySelector<HTMLElement>('[data-mv-group="phone"]');
  const previewEl = group?.querySelector<HTMLElement>('[data-mv-preview]');
  const warnEl    = group?.querySelector<HTMLElement>('[data-mv-warn]');
  if (!group || !previewEl || !warnEl) return;
  const country = state.defaultCountry;
  const [asYouType, fmt] = await Promise.all([createAsYouType(country as string), getPhoneFormatter()]);
  const ay = asYouType as { input(text: string): string; reset(): void } | null;
  if (!ay || !fmt) return; // Lib nicht ladbar → keine Hilfe (Feld bleibt nutzbar)

  const HINT_ID = 'cm-phone-hint';
  let activeInput: HTMLInputElement | null = null;
  // Aktives Feld ↔ Hint verknüpfen: aria-describedby (Screenreader-Bezug) + dezenter
  // Zeilen-Anker, damit bei mehreren Telefonzeilen klar ist, worauf der Hint zielt.
  const detach = (inp: HTMLInputElement | null) => {
    if (!inp) return;
    inp.removeAttribute('aria-describedby');
    inp.closest('[data-mv-row]')?.classList.remove('contact-mv-row--active');
  };
  const setActive = (inp: HTMLInputElement) => {
    if (activeInput !== inp) detach(activeInput);
    activeInput = inp;
    inp.setAttribute('aria-describedby', HINT_ID);
    inp.closest('[data-mv-row]')?.classList.add('contact-mv-row--active');
  };
  const clear = () => { previewEl.replaceChildren(); warnEl.textContent = ''; };
  // Vorschau RTL-sicher aufbauen: Label in Locale-Richtung, Nummer in <bdi>
  // isoliert (sonst kippt '+'/Gruppen in ar/fa). Sentinel trennt Label vom Wert.
  const PH = '\uE000'; // Private-Use-Sentinel, in keiner Locale-Beschriftung
  const setPreview = (formatted: string) => {
    previewEl.replaceChildren();
    if (!formatted) return;
    const [pre, post = ''] = t('contacts.phonePreview', { value: PH }).split(PH);
    const bdi = document.createElement('bdi');
    bdi.textContent = formatted;
    previewEl.append(document.createTextNode(pre), bdi, document.createTextNode(post));
  };
  const update = () => {
    const val = activeInput?.value.trim() || '';
    if (!val) { clear(); return; }
    ay!.reset();
    const preview = ay!.input(val);
    if (fmt.plausible(val, country)) {
      warnEl.textContent = '';
      setPreview(preview && preview !== val ? preview : '');
    } else {
      // Unplausibel: Vorschau raus, nur die Warnung (wird per aria-live angesagt).
      previewEl.replaceChildren();
      warnEl.textContent = t('contacts.phoneImplausible');
    }
  };

  group.addEventListener('focusin', (e) => {
    const inp = (e.target as Element).closest<HTMLInputElement>('[data-mv-value]');
    if (inp) { setActive(inp); update(); }
  });
  group.addEventListener('input', (e) => {
    const inp = (e.target as Element).closest<HTMLInputElement>('[data-mv-value]');
    if (inp) { setActive(inp); update(); }
  });
  group.addEventListener('focusout', (e) => {
    if (!group.contains(e.relatedTarget as Node | null)) { detach(activeInput); activeInput = null; clear(); }
  });
}

/**
 * Nummern in der offenen Detailansicht lesbar formatieren - dieselbe
 * AsYouType-Aufbereitung, die die Liste nutzt. Der gespeicherte Wert bleibt
 * unberührt, ersetzt wird nur der Anzeigetext.
 *
 * Die Ansicht liegt ohne Anker im geteilten Modal-Overlay (ein Popover gäbe es
 * nur mit `anchor`, den diese Seite bewusst nicht übergibt) - oder, mit
 * `pane`, in der Detailspalte von Liste + Detail.
 */
export function enhanceDetailPhones(pane: HTMLElement | null = null) {
  enhancePhones(pane ?? document.getElementById('shared-modal-overlay'));
}
