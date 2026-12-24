/**
 * The page frame: tabs, FAB, the content host, the switch into and out of the ledger.
 * Part of the rewards page; the entry and the order of the parts: rewards/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw, foreign, type Markup } from '/utils/lit-draw.ts';
import { createPageFab, setPageFabAction } from '/utils/fab.ts';
import { wireTablist } from '/utils/tablist.ts';
import { attachSegmentIndicator } from '/utils/segment-indicator.ts';
import { wireScrollFade } from '/utils/scroll-fade.ts';
import { stagger } from '/utils/stagger.ts';
import { swapContent, swapRegion } from '/utils/content-swap.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { mountLoadError } from '/utils/empty-state.ts';
import { state, rewardsState } from './state.ts';
import { LEDGER, REWARDS_PATH, isHistoryPath, closeLedgerRoute } from './route.ts';
import { isAdmin, readOnly, icons, balances, content } from './common.ts';
import { loadOverview, loadMoney, loadCatalog, loadLedger, loadRecentLedger } from './data.ts';
import { renderLedger } from './views/ledger.ts';
import { openBonusModal } from './dialogs/bonus.ts';
import { openRewardModal } from './dialogs/reward.ts';
import { renderCatalog } from './views/catalog.ts';
import { renderOverview } from './views/overview.ts';

// TEXT-REITER OHNE ICON (Critique 2026-10-16, D3): bis zu sieben Bereiche
// sind Text-Reiter wie im Budget. Die Belohnungen trugen als einziges Modul
// Pokal, Geschenk und Uhr davor - dieselbe Leiste in zweiter Form.
export function tabButton(tab: string, label: string): Markup {
  const on = state.tab === tab || (tab === 'overview' && state.tab === LEDGER);
  return html`
    <button class="rw-tab sub-tab${on ? ' sub-tab--active' : ''}" type="button" role="tab"
            data-tab-id=${tab} aria-controls="rewards-content"
            aria-selected="${on ? 'true' : 'false'}" aria-current=${on ? 'page' : nothing} tabindex="${on ? '0' : '-1'}">
      <span class="sub-tab__label">${label}</span>
    </button>`;
}

// Kontext-FAB: eine Primäraktion unten rechts, die dem aktiven Tab folgt.
let fab: HTMLElement | null = null;

// FAB-Aktion je Tab setzen (nur Admins erstellen; sonst ausgeblendet).
function updateRewardsFab() {
  if (!fab) return;
  // Ausgeblendet behaelt der Knopf sein Nomen: der Router dockt ihn am Desktop
  // nur beim Seitenaufbau und nur mit `data-dock-label` an (siehe health.js).
  const keepNoun = () => fab!.dataset?.dockLabel || t('newLabel.rewards');
  if (readOnly()) { setPageFabAction(fab, { hidden: true, dockLabel: keepNoun() }); return; }
  if (state.tab === 'catalog' && isAdmin()) {
    setPageFabAction(fab, { label: t('rewards.addReward'), dockLabel: t('newLabel.rewards'), onClick: () => openRewardModal(null) });
  } else if ((state.tab === LEDGER || (state.tab === 'overview' && balances().length)) && isAdmin()) {
    // DER BONUS IST DER FAB, AUCH AUF "PUNKTE" (R23 S10, Critique G2 P3:
    // "Kopfpille wechselt", "Bonus doppelt", "zwei Abschnittsaktionen"). Bis
    // R23 stand er dort als Abschnittsknopf neben den Punktestaenden (#1787)
    // und im Verlauf als FAB - zwei Bauformen fuer dieselbe Handlung, und auf
    // "Punkte" fehlte die Kopfpille ganz. Jetzt traegt jeder Reiter fuer Eltern
    // seine Pille; ohne Teilnehmende gibt es niemandem einen Bonus.
    setPageFabAction(fab, { label: t('rewards.grantBonus'), dockLabel: t('newLabel.rewardsBonus'), onClick: () => openBonusModal() });
  } else {
    setPageFabAction(fab, { hidden: true, dockLabel: keepNoun() });
  }
}

export function renderShell(container: HTMLElement) {
  draw(container, html`
    <div class="rewards-page app-page app-page--dashboard app-page--columns" data-composition="dashboard">
      <header class="page-toolbar page-toolbar--narrow page-toolbar--tabs-title rewards-toolbar">
        <h1 class="page-toolbar__title" id="rewards-title">${t('rewards.title')}</h1>
        <div class="page-toolbar__actions"></div>
        <nav class="rewards-tabs page-toolbar__bar" role="tablist" aria-label="${t('rewards.title')}">
          ${tabButton('overview', t('rewards.tabPoints'))}
          ${tabButton('catalog', t('rewards.tabCatalog'))}
        </nav>
      </header>
      <div class="rewards-content" id="rewards-content"></div>
    </div>`);

  _tabs = wireTablist(container.querySelector('.rewards-tabs'), {
    activeId: state.tab === LEDGER ? 'overview' : state.tab,
    onChange: (id, { direction = 0 } = {}) => {
      // Aus dem Verlauf in die Praemien: die Adresse folgt dem Reiter, ohne
      // einen Schritt zu schreiben (Zurueck fuehrt nicht in den Verlauf).
      if (state.tab === LEDGER && isHistoryPath(location.pathname)) {
        rewardsState._pushedFromPoints = false;
        history.replaceState({ ...(history.state ?? {}), path: REWARDS_PATH }, '', REWARDS_PATH);
      }
      state.tab = id;
      renderCurrentTab(container, { direction });
    },
  });
  // Im Verlauf steht "Punkte" schon als aktiver Reiter - ein Tipp darauf ist
  // fuer die Leiste kein Wechsel. Er fuehrt zurueck wie "‹ Punkte".
  container.querySelector('.rewards-tabs [data-tab-id="overview"]')?.addEventListener('click', closeLedgerRoute);
  // Geteilte gleitende Kapsel (Re-Critique 2026-09-27, D8); `key`, weil die
  // Seite den Kopf bei jedem Aufruf neu baut.
  attachSegmentIndicator(container.querySelector('.rewards-tabs')!, { key: 'rewards-tabs' });
  // Scroll-Affordanz der Bar-Zeile (geteilter Peek-Fade, .page-toolbar__bar).
  wireScrollFade(container.querySelector('.rewards-tabs'));
  fab = createPageFab({ id: 'rewards-fab', dockLabel: t('newLabel.rewards') }) as HTMLElement;
  container.querySelector('.rewards-page')!.appendChild(fab);
  updateRewardsFab();
  icons(container);
}

/* DAS SKELETT GEHOERT ZUM ERSTEN LADEN, NICHT ZU JEDEM WECHSEL (Critique R16,
 * P2 Bewegung). Hier wurde der Traeger bei JEDEM Aufruf geleert und ein
 * Skelett gezeigt - beim Reiterwechsel und nach jeder Buchung, Freigabe oder
 * Ablehnung. Die Seite blitzte dreimal je Handlung: Inhalt, Skelett, Inhalt.
 * Jetzt bleibt stehen, was da ist, bis die Antwort kommt:
 *   - erster Aufbau der Seite: Skelett, dann gestaffelt einblenden;
 *   - Reiterwechsel (`direction`): der neue Reiter blendet in Schrittrichtung
 *     ein (utils/content-swap.ts);
 *   - Auffrischen nach einer Handlung: Tausch ohne Blende - die Bewegung traegt
 *     dort die betroffene Zeile selbst (`collapseRow` in decideRedemption).
 * `renderSeq` verwirft eine Antwort, die ein spaeterer Wechsel ueberholt hat. */
/** In den Verlauf (E8): vorwaerts, der Reiter "Punkte" bleibt aktiv. */
export function enterLedger(container: HTMLElement) {
  if (state.tab === LEDGER) return Promise.resolve();
  state.tab = LEDGER;
  // "Punkte" bleibt im Verlauf der aktive Reiter - auch wenn der Verlauf
  // ueber seine Adresse aus den Praemien kommt (Link, Zurueck/Vor).
  _tabs?.sync!('overview');
  return renderCurrentTab(container, { direction: 1, drill: true });
}

/** Zurueck auf "Punkte"; der Fokus geht an den Weg, der hineingefuehrt hat. */
export async function leaveLedger(container: HTMLElement) {
  if (state.tab !== LEDGER) return;
  state.tab = 'overview';
  await renderCurrentTab(container, { direction: -1, drill: true });
  content()?.querySelector<HTMLElement>('.rw-section__more')?.focus({ preventScroll: true });
}

let _tabs: ReturnType<typeof wireTablist> | null = null;

let renderSeq = 0;

/** Traeger, die schon einmal Inhalt gezeigt haben (ueberlebt keinen Seitenneubau). */
const filledHosts = new WeakSet<HTMLElement>();

export async function renderCurrentTab(container: HTMLElement, { direction = null, drill = false }: { direction?: number | null; drill?: boolean } = {}) {
  const el = content();
  if (!el) return;
  const seq = ++renderSeq;
  const first = !filledHosts.has(el);
  if (first) {
    draw(el, html`${foreign(renderSkeletonList({ rows: 3 }))}`);
  }
  const tab = state.tab;
  try {
    if (tab === 'overview') await Promise.all([loadOverview(), loadRecentLedger(), loadMoney()]);
    else if (tab === 'catalog') await Promise.all([loadCatalog(), loadOverview()]);
    else await Promise.all([loadLedger(), loadOverview()]);
    if (seq !== renderSeq) return;
    const draw = () => {
      if (tab === 'overview') renderOverview(el);
      else if (tab === 'catalog') renderCatalog(el);
      else renderLedger(el);
    };
    // Der Drill-down in den Verlauf und zurueck ist ein Ebenenwechsel
    // (swapRegion: die neue Ebene kommt von der Seite, die alte tritt zurueck),
    // ein Reiterwechsel ein Tausch in Schrittrichtung.
    if (drill && !first) await swapRegion(el, draw, { direction: direction ?? 0 });
    else swapContent(el, draw, { direction: direction ?? 0, animate: !first && direction !== null });
    filledHosts.add(el);
    if (first) stagger(el.querySelectorAll('.rw-pending, .rw-standing, .rw-reward-card, .rw-ledger-row'), { host: el });
  } catch (err) {
    if (seq !== renderSeq) return;
    // War ein Leerzustand ohne Rolle und ohne Ausweg - der gefangene Fehler
    // wurde nicht einmal gelesen. Jetzt traegt er den Statuscode und einen
    // Wiederholen-CTA auf denselben Tab.
    mountLoadError(el, {
      title: t('rewards.loadError'),
      description: t('common.loadErrorDescription'),
      error: err,
      retryLabel: t('common.retry'),
      onRetry: () => renderCurrentTab(container),
    });
  }
  updateRewardsFab();
}

// --------------------------------------------------------
// Tab: Übersicht
// --------------------------------------------------------

export async function refreshActiveTab() {
  const container = document.querySelector('.rewards-page')?.parentElement;
  await renderCurrentTab(container || document.body);
}
