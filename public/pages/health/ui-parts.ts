/**
 * Markup and wiring several areas share: person switcher, banners, choice groups, tables, tab keys.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { wireWhoSees } from '/utils/health-person-switcher.ts';
import { symptomIntensityLabelKey } from '/shared/health-cycle/vocabulary.ts';
import { writeHealthPerson } from '/utils/health-person.ts';
import type { AreaState, HealthMember } from './types.ts';

// Der Personen-Umschalter (`personSwitcherMarkup`) wohnt seit Runde 7 in
// utils/health-person-switcher.ts: das Fasten (pages/health-fasting.js) nutzt
// dieselbe Pille statt eines nativen Vollbreit-Selects (Kanon, D6).

/**
 * Verdrahtet den Personen-Umschalter - und gibt den Fokus zurueck.
 *
 * DER RUECKWEG IST DER HALBE FIX. Die Auswahl laedt neu und rendert die ganze
 * Ansicht samt Umschalter neu; der Browser gibt den Fokus beim Schliessen des
 * Popovers zwar an den Trigger zurueck, aber den gibt es dann nicht mehr - der
 * neue ist ein anderer Knoten mit derselben Rolle, und der Fokus faellt auf
 * <body>. Wer per Tastatur die Person wechselt, faengt sonst jedes Mal von
 * vorn an zu tabben, und die Pfeiltasten im Menue waeren eine Bedienung, die
 * beim ersten Gebrauch endet.
 *
 * EINMAL FUER ALLE SECHS ANSICHTEN: dieselben sieben Zeilen standen sechsmal
 * da, einmal je Ansicht - genau die Bauart, an der dieser PR sein
 * Nachzuegler-Muster gemessen hat.
 */
export function wirePersonSwitcher(view: AreaState, onSwitch: () => void | Promise<void>) {
  wireWhoSees(view.root);
  const menuId = view.root!.querySelector('.health-person-switcher__trigger')?.getAttribute('popovertarget');
  view.root!.querySelectorAll<HTMLElement>('.health-person-switcher [data-person-id]').forEach((item) =>
    item.addEventListener('click', async () => {
      const id = Number(item.dataset.personId);
      if (id === view.personId) return;
      view.personId = id;
      // Die Wahl gilt fuer das ganze Modul (R23, D4).
      writeHealthPerson(view.meId, id);
      if (globalThis.location?.search) {
        const params = new URLSearchParams(globalThis.location.search);
        if (params.has('person')) {
          params.delete('person');
          const nextSearch = params.toString();
          const nextUrl = `${globalThis.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${globalThis.location.hash}`;
          globalThis.history?.replaceState?.({ ...(globalThis.history.state ?? {}), path: nextUrl }, '', nextUrl);
        }
      }
      await onSwitch();
      // Die neue Pille steht womoeglich schon im Kopf (health-hoist.js):
      // ueber ihr Menue finden, nicht nur im Panel.
      (view.root!.querySelector<HTMLElement>('.health-person-switcher__trigger')
        ?? (menuId ? document.querySelector<HTMLElement>(`[popovertarget="${menuId}"]`) : null))?.focus();
    }));
}

// Hinweis auf den Zustand einer fremden Ansicht. Zwei Fälle, ein Baustein:
// ohne Schreibrecht der bisherige Nur-Lesen-Hinweis (das bloße Fehlen der
// Bearbeiten-Buttons ist leicht zu übersehen), mit Betreuung (#584) stattdessen
// die Ansage, für wen gerade eingetragen wird. Letzteres ist kein Schmuck: die
// Ansicht sieht sonst aus wie die eigene, und ein Fieberwert landet lautlos beim
// falschen Kind. Gibt `nothing` für die eigene Ansicht zurück.
export function readOnlyBannerMarkup(members: HealthMember[], personId: number | null, canEdit: boolean, meId: number | null) {
  if (personId == null || personId === meId) return nothing;
  const m = (members || []).find((x) => x.id === personId);
  const name = m ? m.display_name : '';
  if (canEdit) {
    return html`
      <div class="health-readonly-banner health-readonly-banner--care" role="status">
        <i data-lucide="pencil-line" aria-hidden="true"></i>
        <span>${t('health.careBanner', { name })}</span>
      </div>`;
  }
  return html`
    <div class="health-readonly-banner" role="status">
      <i data-lucide="eye" aria-hidden="true"></i>
      <span>${t('health.readOnlyBanner', { name })}</span>
    </div>`;
}

// Medizinischer Disclaimer (kein Diagnose-Anspruch). Übersicht-Fuß + Erfassungs-
// Modals, die Werte interpretieren. `modal` unterdrückt den oberen Abstand.
export function disclaimerMarkup(modal = false) {
  return html`<p class="health-disclaimer${modal ? ' health-disclaimer--modal' : ''}">${t('health.disclaimer')}</p>`;
}

// Einfachauswahl über eine .health-choices-Reihe: ein Klick wählt, ein zweiter
// auf dieselbe Stufe wählt wieder ab. `optional: false` lässt die getroffene
// Wahl stehen - für Skalen, bei denen „nichts" keine Aussage ist.
// Delegiert am Container, damit ein neu aufgebauter Inhalt (Metrikwechsel im
// Erfassungs-Dialog) nicht jedes Mal neu verdrahtet werden muss.
export function wireChoiceGroup(root: HTMLElement, group: string, { optional = true }: { optional?: boolean } = {}) {
  const host = root.querySelector<HTMLElement>(`[data-group="${group}"]`);
  if (!host) return;
  host.addEventListener('click', (e: MouseEvent) => {
    const btn = (e.target as HTMLElement).closest('.health-choice');
    if (!btn || !host.contains(btn)) return;
    const on = btn.getAttribute('aria-pressed') === 'true';
    host.querySelectorAll('.health-choice').forEach((b) => b.setAttribute('aria-pressed', 'false'));
    btn.setAttribute('aria-pressed', on && optional ? 'false' : 'true');
    // Eine getroffene Wahl beantwortet eine zuvor gemeldete Pflichtfeld-Meldung.
    // reportFieldError() räumt selbst nur bei input/change auf - Ereignisse, die
    // eine Buttonreihe nie feuert, sodass die Meldung sonst rot stehen bliebe.
    const field = host.closest('.form-field');
    if (field?.classList.contains('form-field--error')) {
      field.classList.remove('form-field--error');
      host.querySelectorAll('.health-choice[aria-invalid]').forEach((b) => b.setAttribute('aria-invalid', 'false'));
    }
  });
}

// Screenreader-Alternative zu den nativen SVG-Charts: eine visuell versteckte
// Tabelle mit denselben Datenpunkten. Der Chart selbst bleibt role="img" mit
// Kurz-Label; die Tabelle liefert die eigentlichen Werte. `rows` = [[c1,c2], …].
export function chartTableMarkup(caption: string, headers: string[], rows: string[][]) {
  const head = headers.map((h) => html`<th scope="col">${h}</th>`);
  const body = rows.map((cells) =>
    html`<tr>${cells.map((c, i) => (i === 0
      ? html`<th scope="row">${c}</th>`
      : html`<td>${c}</td>`))}</tr>`);
  return html`
    <table class="sr-only">
      <caption>${caption}</caption>
      <thead><tr>${head}</tr></thead>
      <tbody>${body}</tbody>
    </table>`;
}

// Tastatur-Navigation für die handgebauten role="tablist"-Chip-Reihen
// (Personen-Umschalter, Zeitraum-Wahl). Muster wie die geteilte Sub-Tab-Leiste,
// aber mit *manueller* Aktivierung: Pfeiltasten/Home/End bewegen nur den Fokus
// (roving tabindex), aktiviert wird per Enter/Space über den nativen Button —
// so löst nicht jeder Tastendruck einen Personen-Reload aus. Der Haupt-Tab-Balken
// (.health-tabs-bar) liegt außerhalb der Panels und bringt eigene Tastatur mit.
export function wireTablistKeys(root: HTMLElement | null) {
  // Die Personen-Chipzeile (Fade-Affordanz + scrollIntoView) ist hier raus:
  // der Umschalter ist seit 2026-08-31 ein popover-menu-Knopf, keine
  // scrollende Tabliste mehr - siehe personSwitcherMarkup.
  root!.querySelectorAll<HTMLElement>('[role="tablist"]:not(.health-tabs-bar)').forEach((list) => {
    const tabs = () => [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
    tabs().forEach((el) => { el.tabIndex = el.getAttribute('aria-selected') === 'true' ? 0 : -1; });
    list.addEventListener('keydown', (e: KeyboardEvent) => {
      const KEYS = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'];
      if (!KEYS.includes(e.key)) return;
      const els = tabs();
      if (!els.length) return;
      const focused = els.indexOf(document.activeElement as HTMLElement);
      const active = Math.max(0, els.findIndex((el) => el.getAttribute('aria-selected') === 'true'));
      const from = focused >= 0 ? focused : active;
      let next = from;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (from + 1) % els.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (from - 1 + els.length) % els.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = els.length - 1;
      e.preventDefault();
      els.forEach((el, i) => { el.tabIndex = i === next ? 0 : -1; });
      els[next].focus();
    });
  });
}

/** Drei feste Punkte, von links bis `level` gefuellt (0 = keiner). */
export function symptomIntensityDotsHTML(level: number) {
  if (!level) return nothing;
  const dots = [1, 2, 3].map((n) => html`<span class="health-choice__dot${n <= level ? ' health-choice__dot--filled' : ''}"></span>`);
  const labelKey = symptomIntensityLabelKey(level);
  return html`<span class="health-choice__dots" role="img" aria-label="${labelKey ? t(labelKey) : ''}">${dots}</span>`;
}

/**
 * Das Aufklappelement "Weitere Angaben" als lit-html-Template: dasselbe Markup
 * wie `advancedSection()` (components/modal/advanced-section.ts), dessen Inhalt ein String sein
 * muss. modal.js bleibt ohne lit-html (es liegt im Kern-Bundle); die Gleichheit
 * der beiden haelt test:health-cycle fest.
 */
export function advancedSectionTemplate(inner: unknown, { label, open = false, hint = '' }: { label?: string; open?: boolean; hint?: string } = {}) {
  const text = label ?? t('modal.moreDetails');
  const labelPart = hint
    ? html`<span class="form-advanced__label"><span>${text}</span><span class="form-advanced__hint">${hint}</span></span>`
    : html`<span>${text}</span>`;
  return html`
    <details class="form-advanced" ?open=${open}>
      <summary class="form-advanced__summary">
        ${labelPart}
        <i data-lucide="chevron-down" class="form-advanced__chevron" aria-hidden="true"></i>
      </summary>
      <div class="form-advanced__body">
        ${inner}
      </div>
    </details>`;
}
