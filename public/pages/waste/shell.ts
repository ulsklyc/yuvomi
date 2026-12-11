/**
 * The page frame (header, columns, FAB) and the one delegated click handler.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { compositionModeClass } from '/utils/page-layout.js';
import { pageToolsMenuHtml, installPopoverMenus } from '/utils/popover-menu.js';
import { state, wasteState } from './state.ts';
import { READ_SAFE_ACTIONS, readOnly, typeById } from './common.ts';
import { renderUpcoming } from './views/upcoming.ts';
import { renderTypes } from './views/types.ts';
import { renderSources } from './views/sources.ts';
import { applyPageMode, fabIntent } from './page-mode.ts';
import { createPresetType, moveType } from './type-actions.ts';
import { openTypeModal } from './dialogs/type.ts';
import { openScheduleModal } from './dialogs/schedule.ts';
import { deletePickup, loadPickupAndEdit, openPickupModal } from './dialogs/pickup.ts';
import { openImportWizard } from './dialogs/import-wizard.ts';
import { loadSourceAndOpen, triggerManualRefresh } from './dialogs/source.ts';
import { openUrlSourceWizard } from './dialogs/url-source.ts';
import { openReminderSettingsModal } from './dialogs/reminders.ts';
import { moveOccurrence, restoreOccurrence, skipOccurrence } from './occurrence-actions.ts';

// -------------------------------------------------------------------------
// Page shell
// -------------------------------------------------------------------------

/* DER SEITENRAHMEN ALS LIT-ZWILLING der String-Helfer aus utils/page-layout.js
 * (renderAppPage, renderPageHeader, renderPageTitle, renderPageActions,
 * renderPageBody, renderListSection, renderPageColumns), nur mit den Optionen,
 * die diese Seite nutzt. Die Helfer nehmen und geben Strings; ihre Kinder
 * muessten dafuer wieder maskiert werden. Ein Paritaetstest (test-waste-ui,
 * "page frame twins") zeichnet beide Seiten und vergleicht das Markup. */
export function appPageFrame({ mode, className, header, body, trailing }: { mode: string; className: string; header: Markup; body: Markup; trailing: Markup }): Markup {
  return html`<div class="${compositionModeClass(mode, { legacyAlias: false })} ${className}" data-composition=${mode}>
${header}${body}${trailing}
</div>`;
}

export function pageHeaderFrame({ title, actions }: { title: Markup; actions: Markup }): Markup {
  return html`<div class="page-toolbar page-toolbar--title-tools page-toolbar--narrow">
${title}${actions === nothing ? nothing : html`
${actions}`}
</div>`;
}

export function pageTitleFrame(text: string): Markup {
  return html`<h1 class="page-toolbar__title">${text}</h1>`;
}

export function pageActionsFrame(content: Markup): Markup {
  return html`<div class="page-toolbar__actions">
${content}
</div>`;
}

export function pageBodyFrame(content: Markup): Markup {
  return html`<div class="app-page__body">
${content}
</div>`;
}

export function listSectionFrame({ className, content }: { className: string; content: Markup }): Markup {
  return html`<section class="page-section page-measure page-section--list ${className}">
${content}
</section>`;
}

export function pageColumnsFrame({ main, rail }: { main: Markup; rail: Markup[] }): Markup {
  return html`<div class="page-columns">
<div class="page-columns__main">
${main}
</div><div class="page-columns__rail">
${rail}
</div>
</div>`;
}

export function renderPage() {
  draw(wasteState._container!, appPageFrame({
    // Flaeche mit Spalten (DESIGN.md, Breitenregel, R16): der Kopf endet an
    // der Modulkante, die Abholungen stehen links auf dem Lesemass, Abfallarten
    // und Quellen ab der Split-Schwelle rechts daneben.
    mode: 'dashboard',
    className: 'waste-page app-page--columns',
    header: pageHeaderFrame({
      // Mobil stehen die Werkzeuge am Ende der Titelzeile (Kopfregel mobil 1a):
      // dort traegt der Kopf nur das „..." - siehe den Menue-Eintrag unten.
      title: pageTitleFrame(t('waste.title')),
      // ALLE VIER schreiben, auch die Erinnerungen: das zentrale Gate an
      // /api/v1 entscheidet nach METHODE, und `PUT /waste/reminder-settings/:id`
      // endet fuer einen Nur-lesen-Nutzer genauso im 403 wie ein neuer Typ.
      // Ohne diese Bedingung stand hier eine voll bedienbare Werkzeugleiste,
      // deren vier Dialoge sich oeffnen und ausfuellen liessen, bevor der
      // Server sie abwies.
      //
      // UEBERLAUFMENUE STATT VIER KNOEPFE: die vier beschrifteten Knoepfe
      // passten in KEINE Breite. Bei 390px zeigte der Kopf nur die ersten
      // zwei („Datei importieren", „URL-Quelle hinzufuegen"); die anderen
      // beiden lagen hinter der Viewport-Kante, die `main.app-content`
      // wegschneidet - unsichtbar, nicht harmlos, und nur durch Drehen des
      // Geraets erreichbar (Nutzerbefund 2026-09-09). Und selbst bei 1440px
      // blieb vom Titel „Ents..." uebrig, weil `page-toolbar--narrow` die
      // Zeile auf --page-measure deckelt, nicht auf die Fensterbreite: die
      // vier Knoepfe brauchen mehr als das Lesemass hergibt.
      // Genau dieser Fall ist der dokumentierte Daseinsgrund von
      // utils/popover-menu.js („eine Zeile Chrome statt drei, und jeder
      // Eintrag traegt sein Label"), das die Einkaufsliste schon benutzt.
      // Die Eintraege tragen `data-action`, also faengt sie der delegierte
      // Klick-Handler unten mit - keine zweite Verdrahtung, keine eigenen IDs.
      //
      // EIN SICHTBARER, BESCHRIFTETER WEG ZUR ERSTEN ABFALLART (Audit UX,
      // 2026-09-12). Vorher lagen ALLE vier Aktionen hinter dem unbeschrifteten
      // „...", und der einzige beschriftete Weg ins Modul war der FAB - der
      // aber „Abholung" anlegt, die SELTENSTE der vier. Eine frische
      // Installation zeigte damit keinen einzigen sichtbaren Weg zur ersten
      // Abfallart, ohne die man auch keine Abholung eintragen kann.
      // „Abfallart hinzufuegen" steht deshalb beschriftet im Kopf; im
      // Ueberlaufmenue ist der Eintrag dafuer ENTFALLEN - zweimal derselbe Weg
      // macht die Wahl schwerer, nicht leichter.
      //
      // SEKUNDAER, NICHT PRIMAER - und das ist keine Abschwaechung, sondern die
      // Folge davon, wo dieser Knopf landet. Ab 1024px dockt der FAB in
      // DIESELBE Werkzeugleiste (dockFabIntoToolbar in router.js) und rendert
      // dort als gefuellte Primaerpille „Abholung". Als `btn--primary` standen
      // hier also zwei gefuellte Violettknoepfe Kante an Kante, und die Seite
      // sagte nicht mehr, welcher der Hauptweg ist (Browser-Pruefung am
      // gebauten Stand). Die Eine-Stimme-Regel (DESIGN.md) laesst pro Ansicht
      // genau eine Primaeraktion zu; der angedockte FAB ist sie. Sichtbarkeit
      // und Beschriftung - worum es dem Befund ging - kosten das nichts:
      // `btn--secondary` ist ein voll sichtbarer Knopf mit Rahmen und Text,
      // kein verstecktes Menue. Keine automatische Pruefung hat das gefangen,
      // weil beide Knoepfe je fuer sich regelkonform sind - erst ihre
      // Nachbarschaft ist der Fehler.
      //
      // BEWUSST OHNE `toolbar-new-btn`. Diese Klasse ist NICHT „ein Knopf im
      // Kopf", sondern die Zeigergeraet-Fassung DESSELBEN Wegs, den der FAB am
      // Finger anbietet: layout.css blendet unter ihr ab 1024px per
      // `body:has(.toolbar-new-btn:not([hidden])) #fab-layer .page-fab` den FAB
      // aus, und der Audit erzwingt die Beschriftung aus `newLabel.*` - dem
      // Register, mit dem der FAB andockt. Hier sind es aber ZWEI verschiedene
      // Aktionen: der FAB legt eine Abholung an, dieser Knopf eine Abfallart.
      // Mit der Klasse waere „Abholung" am Desktop ersatzlos verschwunden -
      // ein groesserer Schaden als der, den dieser Knopf behebt.
      actions: readOnly() ? nothing : pageActionsFrame(html`${[
        // DAS WERKZEUGMENUE DES KOPFS (R24, G0 Inv-3): `pageToolsMenuHtml`
        // wie jedes Modul, nicht der nackte Menue-Ausloeser - so traegt der
        // Knopf die Kennklasse `page-tools-btn`, an der Shell und Guards das
        // eine „..." eines Kopfs erkennen.
        foreign(pageToolsMenuHtml({
          id: 'waste-page-menu',
          label: t('waste.moreActions'),
          items: [
            // DIE ABFALLART STEHT NACH DER ERSTEN IM MENUE (R23 D14, Critique
            // G2 Frage 3). Bis R23 stand ab 768px ein beschrifteter Kopfknopf
            // „Abfallart hinzufuegen" neben dem Primaerknopf „Termin" - zwei
            // Anlegewege im Kopf, und der seltenere war der breitere. Eine
            // Abfallart legt ein Haushalt drei-, viermal an; danach ist sie
            // ein Werkzeug. Im Onboarding traegt der FAB den Weg (waste.css).
            { action: 'add-type', label: t('waste.addType'), icon: 'plus' },
            // Die Einzelabholung ist die Ausnahme zum Termin, den der
            // Primaerknopf anlegt (Entscheidung R17, E2) - ein Werkzeug, kein
            // Hauptweg. Der Kopf entsteht VOR dem Laden und wird danach nicht
            // neu gebaut: der Eintrag steht deshalb immer im Markup, und
            // waste.css nimmt ihn heraus, solange keine Abfallart aktiv ist
            // (pageModeClasses(): keine oder nur archivierte).
            { action: 'add-pickup', label: t('waste.addPickup'), icon: 'calendar-plus' },
            { action: 'open-import', label: t('waste.importFileAction'), icon: 'upload' },
            { action: 'open-url-source', label: t('waste.addUrlSourceAction'), icon: 'link' },
            { action: 'open-reminder-settings', label: t('waste.reminderSettingsAction'), icon: 'bell' },
          ],
        })),
      ]}`),
    }),
    body: pageBodyFrame(
      pageColumnsFrame({
        main: listSectionFrame({
          className: 'waste-upcoming-section',
          content: html`<h2 class="waste-section-title u-section-title">${t('waste.upcomingSectionTitle')}</h2><div class="row-carrier" id="waste-upcoming-list"></div>`,
        }),
        rail: [
          listSectionFrame({
            className: 'waste-types-section',
            content: html`<h2 class="waste-section-title u-section-title">${t('waste.typesSectionTitle')}</h2><div id="waste-types-list"></div>`,
          }),
          listSectionFrame({
            className: 'waste-sources-section',
            content: html`<h2 class="waste-section-title u-section-title">${t('waste.sourcesSectionTitle')}</h2><div class="row-carrier" id="waste-sources-list"></div>`,
          }),
        ],
      }),
    ),
    trailing: html`
      <button class="page-fab" id="waste-fab-new-pickup" aria-label="${t('waste.addSchedule')}" data-dock-label="${t('newLabel.wasteSchedule')}">
        <i data-lucide="plus" class="icon-xl" aria-hidden="true"></i>
      </button>`,
  }));

  renderUpcoming();
  renderTypes();
  renderSources();
  if (window.lucide) window.lucide.createIcons({ el: wasteState._container });
}

export function bindEvents() {
  // Positionierung, Esc/Light-Dismiss-Nachpflege und Menue-Tastatur der
  // Zeilenmenues. `_container` ueberlebt jedes Re-Render, und die Funktion ist
  // ueber ein data-Attribut idempotent - dieselbe Verdrahtung wie in
  // shopping.js/recipes.js/health.js.
  installPopoverMenus(wasteState._container!);
  // Die vier Kopf-Aktionen brauchen hier KEINE eigene Verdrahtung mehr: sie
  // stehen als `data-action`-Eintraege im Ueberlaufmenue und laufen durch
  // denselben delegierten Handler wie die Zeilen-Aktionen - inklusive des
  // Nur-lesen-Riegels, den dieser Handler ohnehin zieht.
  // Der FAB liegt in der Shell-Layer, nicht in `_container`; CSS blendet ihn
  // ueber html[data-module-readonly] aus (layout.css). Der Handler bleibt
  // trotzdem gesperrt - ausgeblendet ist nicht dasselbe wie unerreichbar.
  // Die Aktion des FAB haengt am Zustand (fabIntent) und wird deshalb nach
  // jedem Laden in applyPageMode() gesetzt - ueber setPageFabAction(), damit
  // der am Desktop angedockte Knopf sein Nomen mitzieht. Bis dahin (Skelett)
  // legt er an, was der Stand hergibt. SACKGASSE BEHOBEN (Audit UX,
  // 2026-09-12), jetzt ohne Umleitungs-Toast (Re-Critique 2026-09-28): ohne
  // Abfallart heisst der FAB "Abfallart" und oeffnet genau diesen Dialog;
  // vorher hiess er "Abholung", und der erklaerende Toast legte sich ueber das
  // Namensfeld des Dialogs.
  applyPageMode();

  // The three `role="button" tabindex="0"` rows (edit-type, edit-schedule,
  // open-source) are a div, not a real <button> - unlike the app's own
  // convention elsewhere, they carried no keyboard activation of their own.
  // Enter/Space now trigger the SAME click the row's own data-action would,
  // rather than duplicating the dispatch logic below a second time.
  wasteState._container!.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = (e.target as HTMLElement).closest<HTMLElement>('[role="button"]');
    if (!row) return;
    e.preventDefault();
    row.click();
  });

  wasteState._container!.addEventListener('click', (e) => {
    const action = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!action) return;
    const kind = action.dataset.action!;
    // Der eine Riegel fuer alle Zeilen-Aktionen (siehe READ_SAFE_ACTIONS): die
    // Markup-Unterdrueckung oben nimmt die Affordanz weg, das hier nimmt auch
    // dem uebrig gebliebenen Knoten die Wirkung.
    if (readOnly() && !READ_SAFE_ACTIONS.has(kind)) return;

    if (kind === 'edit-type') {
      const type = typeById(Number(action.dataset.id));
      if (type) openTypeModal(type);
    } else if (kind === 'move-type-up') {
      moveType(Number(action.dataset.id), 'up');
    } else if (kind === 'move-type-down') {
      moveType(Number(action.dataset.id), 'down');
    } else if (kind === 'add-schedule') {
      // Ohne Art (die Zeile "Ohne Termin" fuer mehrere Arten): der Dialog
      // fragt nach der Art, vorbelegt mit der ersten ohne Termin.
      if (!action.dataset.typeId) { openScheduleModal(null); return; }
      const type = typeById(Number(action.dataset.typeId));
      if (type) openScheduleModal(type);
    } else if (kind === 'edit-schedule') {
      const schedule = state.schedules.find((s) => s.id === Number(action.dataset.id));
      const type = schedule && typeById(schedule.type_id);
      if (schedule && type) openScheduleModal(type, schedule);
    } else if (kind === 'move-occurrence') {
      moveOccurrence(action.closest<HTMLElement>('.waste-occurrence-row')?.dataset.key);
    } else if (kind === 'skip-occurrence') {
      skipOccurrence(action.closest<HTMLElement>('.waste-occurrence-row')?.dataset.key);
    } else if (kind === 'restore-occurrence') {
      restoreOccurrence(action.closest<HTMLElement>('.waste-occurrence-row')?.dataset.key);
    } else if (kind === 'edit-pickup') {
      loadPickupAndEdit(Number(action.dataset.id));
    } else if (kind === 'delete-pickup') {
      deletePickup(Number(action.dataset.id), typeById(Number(action.closest<HTMLElement>('.waste-occurrence-row')?.dataset.typeId))?.name ?? null);
    } else if (kind === 'open-source') {
      loadSourceAndOpen(Number(action.dataset.id));
    } else if (kind === 'reimport-source') {
      const source = state.sources.find((s) => s.id === Number(action.dataset.id));
      if (source) openImportWizard(source);
    } else if (kind === 'refresh-source') {
      triggerManualRefresh(Number(action.dataset.id));
    } else if (kind === 'review-source-mapping') {
      const source = state.sources.find((s) => s.id === Number(action.dataset.id));
      if (source) openImportWizard(source);
    } else if (kind === 'toggle-upcoming-rest') {
      state.upcomingExpanded = !state.upcomingExpanded;
      renderUpcoming();
    } else if (kind === 'open-import') {
      openImportWizard();
    } else if (kind === 'open-url-source') {
      openUrlSourceWizard();
    } else if (kind === 'open-reminder-settings') {
      openReminderSettingsModal();
    } else if (kind === 'add-type') {
      openTypeModal();
    } else if (kind === 'add-pickup') {
      // Nur archivierte Abfallarten: der Dialog haette nichts zu waehlen.
      // Der Eintrag ist in dem Zustand ausgeblendet (pageModeClasses()); das
      // hier bleibt die Linie dahinter fuer einen Aufruf ohne Menue.
      if (fabIntent(state).creates === 'type') openTypeModal();
      else openPickupModal();
    } else if (kind === 'create-preset-type') {
      createPresetType(action.dataset.preset!, action as HTMLButtonElement);
    }
  });
}
