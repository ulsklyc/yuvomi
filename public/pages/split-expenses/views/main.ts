/**
 * The main column: group head, tools menu and the sections.
 * Part of the split expenses page; the entry and the order of the parts: split-expenses/index.ts.
 */

import { t, getNumberFormat } from '/i18n.js';
import { esc } from '/utils/html.js';
import { stagger } from '/utils/ux.js';
import { redrawList } from '/utils/list-motion.js';
import { emptyStateHTML } from '/utils/empty-state.js';
import { state, splitState } from '../state.ts';
import { groupTypeLabel, isArchivedView, isSplitGuest, readOnly, setHtml } from '../common.ts';
import { defaultSplitValues } from '../split-values.ts';
import { openGroupModal } from '../dialogs/group.ts';
import { openRecurringModal } from '../dialogs/recurring.ts';
import { openSettlementModal } from '../dialogs/settlement.ts';
import { openMemberModal } from '../dialogs/member.ts';
import { archiveGroup, deleteGroup, restoreGroup } from '../group-actions.ts';
import { foldedDebt, isGroupSearchMiss } from './summary.ts';
import { renderBalances, renderTotalsSections } from './totals.ts';
import { onExpenseListClick, renderExpenses } from './expenses.ts';
import { openCategoryFilter, renderCategoryFilter } from './category-filter.ts';
import { onRecurringClick, renderRecurring } from './recurring.ts';
import { onActivityClick, renderActivity } from './activity.ts';
import type { SplitGroup } from '../types.ts';

/**
 * EIN Werkzeug-Menue fuer die Gruppe (Critique 2026-09-25, Muster „one tools
 * menu" aus den Dokumenten und der Buchungsliste). Hier standen drei Icon-
 * Knoepfe (Bearbeiten, Archivieren, Loeschen) und zwei Textknoepfe
 * (Ausgleichen, Mitglied hinzufuegen) - bei 1440px zwei Zeilen im Gruppenkopf.
 * Sichtbar bleibt die haeufige Handlung (Ausgleichen); der Rest traegt im Menue
 * sein Label, Loeschen im Gefahrenton und als letzter Eintrag hinter einem
 * Trenner. Die ids bleiben, die Verdrahtung in renderMain() haengt an ihnen.
 * Ein Gast bekommt nur „Ausgleichen": die vier Eintraege hier verwalten die
 * Gruppe, und das darf er nicht - dann faellt das Menue ganz.
 */
/** Ein Ausloeser des Gruppen-Werkzeugmenues; das Menue selbst baut groupToolsMenuHtml(). */
export function groupToolsTriggerHtml() {
  if (isSplitGuest()) return '';
  const label = t('common.moreActions');
  return `
    <button type="button" class="btn btn--secondary btn--icon split-group-tools popover-menu__trigger"
            popovertarget="split-group-tools-menu" aria-haspopup="menu" aria-expanded="false"
            aria-label="${esc(label)}" title="${esc(label)}">
      <i data-lucide="ellipsis" class="icon-md" aria-hidden="true"></i>
    </button>`;
}

export function groupToolsMenuHtml() {
  if (isSplitGuest()) return '';
  const label = t('common.moreActions');
  const item = (id: string, icon: string, text: string, danger = false) => `
      <button type="button" role="menuitem" class="popover-menu__item${danger ? ' popover-menu__item--danger' : ''}" id="${id}">
        <i data-lucide="${icon}" class="icon-md" aria-hidden="true"></i><span>${esc(text)}</span>
      </button>`;
  return `${groupToolsTriggerHtml()}
    <div class="popover-menu split-group-tools-menu" id="split-group-tools-menu" popover role="menu" aria-label="${esc(label)}">
      ${item('split-invite', 'user-plus', t('splitExpenses.addMember'))}
      ${item('split-edit-group', 'pencil', t('splitExpenses.editGroup'))}
      ${item('split-archive-group', 'archive', t('splitExpenses.archiveGroup'))}
      <div class="popover-menu__separator" role="separator"></div>
      ${item('split-delete-group', 'trash-2', t('splitExpenses.deleteGroup'), true)}
    </div>`;
}

/* Ausgaben und Serien der Gruppe tragen `data-row-key`: die Zeile hat je nach
 * Recht zwei Formen (`data-expense-id` bearbeitet, `data-expense-view` liest),
 * die Bewegung erkennt sie an EINEM Attribut wieder. */
const SPLIT_ROW = '[data-row-key]';

/* `motion: true` setzt, wer die DATEN der Gruppe geaendert hat (Ausgabe oder
 * Serie angelegt, gespeichert, geloescht): die neue Zeile zieht auf, und was
 * dadurch die Stelle wechselt, gleitet (utils/list-motion.js). Traeger ist
 * `#split-main` - die Abschnitte darin baut jedes Zeichnen neu. Gruppen- und
 * Archivwechsel zeichnen ohne Bewegung neu: dort wechselt die Frage. */
export function renderMain({ motion = false } = {}) {
  const main = splitState._container!.querySelector<HTMLElement>('#split-main')!;
  if (motion) {
    redrawList(main, () => drawMain(main), { selector: SPLIT_ROW, keyAttr: 'data-row-key' });
    return;
  }
  drawMain(main);
  stagger(main.querySelectorAll('.split-expense, .split-debt, .split-activity-item'), { host: main });
}

function drawMain(main: HTMLElement) {
  main.removeAttribute('aria-busy');
  const group = state.groups.find((g) => g.id === state.activeGroupId);
  // Die Suche ohne Treffer steht EINMAL, an der Liste, die gesucht wurde
  // (renderGroups) - hier stand derselbe Satz "Noch keine Ausgabengruppen"
  // ein zweites Mal, und er war falsch: es gibt Gruppen, nur keine Treffer.
  if (!group && isGroupSearchMiss()) {
    setHtml(main, '');
    return;
  }
  if (!group) {
    setHtml(main, isArchivedView()
      ? emptyStateHTML({
        className: 'split-main-empty',
        icon: 'archive',
        title: t('splitExpenses.emptyArchivedTitle'),
      })
      : emptyStateHTML({
        className: 'split-main-empty',
        icon: 'users-round',
        title: t('splitExpenses.emptyGroupsTitle'),
        description: readOnly() ? '' : t('splitExpenses.emptyGroupsText'),
      }));
    return;
  }
  // Archiv-Ansicht: Salden, Ausgaben und Verlauf bleiben lesbar, alle
  // schreibenden Aktionen weichen dem Wiederherstellen (#574).
  const archived = isArchivedView();
  const ro = readOnly();
  const GroupTag = splitState._embedded ? 'h3' : 'h2';
  const SectionTag = splitState._embedded ? 'h4' : 'h3';
  // "AUSGLEICHEN" STEHT IN DER SALDEN-ZEILE (Entscheidung R17, E5): es ist die
  // Handlung an den Salden, und im Gruppenkopf kostete es mobil eine eigene
  // 60px-Zeile vor der ersten Ausgabe (y=502 bei 390x844). Schmal traegt der
  // Gruppenkopf dann nichts Sichtbares mehr - Name und Typ stehen in der
  // Gruppenwahl darueber - und tritt ganz zurueck (`--tools-only`,
  // split-expenses.css); das Werkzeugmenue bekommt dort einen zweiten
  // Ausloeser in der Salden-Zeile (EIN Menue, zwei Ausloeser, je Breite steht
  // einer - popover-menu.js richtet sich am sichtbaren aus).
  const canAct = !ro && !archived;
  const toolsOnly = canAct;
  const balanceActions = canAct ? `
          <div class="split-section-actions">
            <button class="btn btn--secondary btn--sm" id="split-settle">
              <i data-lucide="hand-coins" class="icon-md" aria-hidden="true"></i>
              ${t('splitExpenses.settle')}
            </button>
            ${groupToolsTriggerHtml()}
          </div>` : '';
  setHtml(main, `
    <section class="split-group-header${toolsOnly ? ' split-group-header--tools-only' : ''}">
      <div class="split-group-header__text">
        <${GroupTag} class="split-group-name">${esc(group.name)}</${GroupTag}>
        ${groupTypeLabel(group) ? `<p class="split-group-type">${esc(groupTypeLabel(group))}</p>` : ''}
        ${archived ? `<p class="split-archived-badge"><i data-lucide="archive" class="icon-md" aria-hidden="true"></i>${t('splitExpenses.statusArchived')}</p>` : ''}
        <p class="split-group-desc">${esc(group.description || t('splitExpenses.groupDefaultDescription'))}</p>
        ${ro ? groupMetaHtml(group) : ''}
      </div>
      ${/* Bei `budget: read` faellt die ganze Leiste: Bearbeiten, Archivieren,
          * Loeschen, Abrechnen, Mitglied einladen und im Archiv Wiederherstellen
          * schreiben alle. Salden, Ausgaben und Verlauf darunter bleiben. */ ''}
      ${ro ? '' : `<div class="split-header-actions">
        ${archived ? `
        <button class="btn btn--secondary" id="split-restore-group" ${isSplitGuest() ? 'hidden' : ''}>
          <i data-lucide="archive-restore" class="icon-md" aria-hidden="true"></i>
          ${t('splitExpenses.restoreGroup')}
        </button>` : groupToolsMenuHtml()}
      </div>`}
    </section>
    ${/* ABSCHNITTSTITEL AUF DER BUEHNE, ZEILEN IM TRAEGER (R16 Schritt 2b,
        * Reiter-Skelett des Budgets). Hier standen drei Karten mit dem Titel
        * als 17px-Kartentitel IN der Flaeche und den Zeilen in deren Polster -
        * die vierte Titel- und fuenfte Listenform des Moduls. Jetzt wie
        * "Transaktionen" in der Uebersicht: `.u-section-title` ueber einem
        * `.row-carrier`. Die Stufe (h4 eingebettet) bleibt die der Gliederung
        * Budget > Aufteilung > Gruppe > Abschnitt; die Rolle kommt von der
        * Klasse. Ein leerer Abschnitt traegt keine Flaeche. */ ''}
    <div class="split-content-grid">
      ${/* DER ABSCHNITT "SALDEN" ENTFAELLT, WENN DIE EINZIGE SCHULD IN DER
          * KENNZAHL STEHT (Ulas 29.10., S10-F6). Uebrig blieb sonst ein Titel
          * ueber nichts. Die Handlung an der Schuld ("Ausgleichen", mobil dazu
          * der zweite Ausloeser der Gruppenwerkzeuge) bleibt - als Werkzeugzeile
          * ohne Titel direkt unter der Kennzahl; der Name des Bereichs steht fuer
          * Screenreader am Abschnitt. Ohne Handlung (Nur-lesen, Archiv) faellt
          * der Abschnitt ganz weg. */ ''}
      ${foldedDebt() ? (balanceActions ? `
      <section class="split-section split-section--balances split-section--folded" aria-label="${esc(t('splitExpenses.balances'))}">
        <div class="split-section-head">${balanceActions}
        </div>
      </section>` : '') : `
      <section class="split-section split-section--balances">
        <div class="split-section-head">
          <div class="split-section-head__lead">
            <${SectionTag} class="split-section-title u-section-title">${t('splitExpenses.balances')}</${SectionTag}>
            <span>${t('splitExpenses.simplified')}</span>
          </div>${balanceActions}
        </div>
        <div id="split-balances">${renderBalances()}</div>
      </section>`}
      <section class="split-section split-section--expenses">
        <div class="split-section-head">
          <${SectionTag} class="split-section-title u-section-title">${t('splitExpenses.recentExpenses')}</${SectionTag}>
          ${renderCategoryFilter()}
        </div>
        <div id="split-expense-list">${renderExpenses(archived || ro)}</div>
      </section>
      ${renderTotalsSections(SectionTag)}
      <section class="split-section">
        <div class="split-section-head">
          <${SectionTag} class="split-section-title u-section-title">${t('budget.recurringLabel')}</${SectionTag}>
          ${canAct ? `<button type="button" class="btn btn--secondary btn--sm split-recurring-add" data-recurring-add>
            <i data-lucide="plus" class="icon-md" aria-hidden="true"></i>${esc(t('splitExpenses.recurring.add'))}
          </button>` : ''}
        </div>
        <div id="split-recurring-list">${renderRecurring(archived || ro)}</div>
      </section>
      <section class="split-section">
        <div class="split-section-head">
          <${SectionTag} class="split-section-title u-section-title">${t('splitExpenses.activity')}</${SectionTag}>
        </div>
        <div class="split-activity">${renderActivity()}</div>
      </section>
    </div>
  `);
  main.querySelector('#split-restore-group')?.addEventListener('click', () => restoreGroup(group.id));
  main.querySelector('#split-edit-group')?.addEventListener('click', () => openGroupModal(group));
  main.querySelector('#split-archive-group')?.addEventListener('click', () => archiveGroup(group.id));
  main.querySelector('#split-delete-group')?.addEventListener('click', () => deleteGroup(group.id));
  main.querySelector('#split-settle')?.addEventListener('click', () => openSettlementModal());
  const settleButton = main.querySelector<HTMLButtonElement>('#split-settle');
  // Gefiltert kann die Liste leer sein, obwohl die Gruppe Ausgaben hat.
  if (settleButton) settleButton.disabled = state.expenses.length === 0 && !state.category;
  main.querySelector('#split-category-filter')?.addEventListener('click', (e) => openCategoryFilter(e.currentTarget as HTMLElement));
  main.querySelector('#split-invite')?.addEventListener('click', () => openMemberModal());
  main.querySelector('.split-activity')?.addEventListener('click', onActivityClick);
  main.querySelector('#split-expense-list')?.addEventListener('click', onExpenseListClick);
  main.querySelector('[data-recurring-add]')?.addEventListener('click', () => openRecurringModal());
  main.querySelector('#split-recurring-list')?.addEventListener('click', onRecurringClick);
}

// So viele Namen stehen in der Kopfzeile einer Gruppe, der Rest als „+N".
const GROUP_META_NAMES = 5;

/**
 * Die Angaben des Gruppen-Dialogs, die der Kopf sonst nicht traegt (#1265 P7):
 * Standardwaehrung, Standardaufteilung samt Vorbelegung je Person, und die
 * Mitglieder. Nur bei `budget: read` - mit Schreibrecht fuehrt der Stift in den
 * Dialog, der sie zeigt; bei `read` gibt es den Stift nicht, und die Werte
 * stehen dort, wo der Blick ohnehin landet, statt hinter einem neuen Knopf.
 *
 * EINE Zeile, nicht endlos: bis GROUP_META_NAMES Namen, danach „+N" ueber einen
 * Plural-Schluessel. Alles geht als Text durch esc() - Namen und Waehrung sind
 * Daten, und t() liefert kein Markup.
 */
export function groupMetaHtml(group: SplitGroup) {
  const members = state.groupMembers || [];
  const method = group.default_split_method || 'equal';
  const values = defaultSplitValues(group);
  // Zahlformat der Haushalts-Einstellung, nicht der Sprache (#521, getNumberFormat).
  // Der Dialog fuehrt die Vorbelegung als rohe Zahl mit hoechstens zwei
  // Nachkommastellen, die Einheit steht dort in der Methode („Prozent"). Hier,
  // ohne das Feld daneben, traegt die Zahl ihre Einheit selbst - und zwar so, wie
  // die Region sie schreibt: Stellung und Abstand des Prozentzeichens kommen aus
  // Intl („60%" in en-US, „60 %" in de-DE), nicht aus einem festen Literal.
  const percent = getNumberFormat({ style: 'percent', maximumFractionDigits: 2 });
  const number = getNumberFormat({ maximumFractionDigits: 2 });
  const preset = (value: string) => (method === 'percentage'
    ? percent.format(Number(value) / 100)
    : number.format(Number(value)));
  const presets = members
    .map((m) => [m.display_name, values[(m.user_id ?? m.id)!]])
    .filter(([, value]) => value != null && value !== '')
    .map(([name, value]) => `${name} ${preset(value)}`);
  const methodLabel = t(`splitExpenses.split${method.charAt(0).toUpperCase()}${method.slice(1)}`);
  const names = members.slice(0, GROUP_META_NAMES)
    .map((m) => (m.role === 'guest' ? `${m.display_name} (${t('splitExpenses.roleGuest')})` : m.display_name));
  const rest = members.length - names.length;
  if (rest > 0) names.push(t('splitExpenses.moreMembers', { count: rest }));
  const parts = [
    group.default_currency ? `${t('splitExpenses.currency')}: ${group.default_currency}` : '',
    `${t('splitExpenses.defaultSplit')}: ${presets.length ? `${methodLabel} - ${presets.join(', ')}` : methodLabel}`,
    names.length ? `${t('splitExpenses.members')}: ${names.join(', ')}` : '',
  ].filter(Boolean);
  return `<p class="split-group-meta">${esc(parts.join(' · '))}</p>`;
}
