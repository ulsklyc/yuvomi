/**
 * The page FAB and its capture menu; its action follows the active area.
 * Part of the health page; the entry and the order of the parts: health/index.ts.
 */

import { t } from '/i18n.js';
import { esc } from '/utils/html.js';
import { todayKey } from '/shared/date.js';
import { setPageFabAction } from '/utils/fab.js';
import { installPopoverMenus } from '/utils/popover-menu.js';
import { healthState, healthHooks } from './state.ts';
import { normalizeHealthPath } from './panels.ts';
import { canEditFor, cycleCanEdit, readOnly } from './access.ts';
import { meds } from './views/meds-model.ts';
import { overview } from './views/overview-model.ts';
import { activity } from './views/activity-model.ts';
import { labs } from './views/labs-model.ts';
import { prevention } from './views/prevention-model.ts';
import { nutrition } from './views/nutrition-model.ts';
import { vitals } from './vitals-state.ts';
import { openVitalModal } from './dialogs/vital.ts';
import { openMedModal } from './dialogs/med.ts';
import { openLabModal } from './dialogs/lab.ts';
import { openActivityModal } from './dialogs/activity.ts';
import { openPreventionModal } from './dialogs/prevention.ts';
import { openNutritionModal } from './dialogs/nutrition.ts';
import { openDayLogModal } from './dialogs/day-log.ts';
import { navigate } from '/shell/navigation.ts';

export function updateHealthFab(activeRoute: string) {
  if (!healthState._fab) return;
  // Gating spiegelt die früheren Inline-„Hinzufügen"-Buttons: Erstellen in der
  // eigenen Ansicht und in der einer betreuten Person (#584), in allen übrigen
  // (read-only) Ansichten kein FAB. Der Zyklus-Tab fragt cycleCanEdit() - er ist
  // von der Betreuung ausgenommen, das Modulrecht gilt aber auch dort (#1265).
  switch (activeRoute) {
    case '/health/vitals':
      setPageFabAction(healthState._fab, { hidden: !canEditFor(vitals.personId, vitals.meId), label: t('health.vitals.add'), dockLabel: t('newLabel.healthVitals'), onClick: () => openVitalModal() }); break;
    case '/health/cycle':
      // EIN VERB JE AKTION (R22, D12; Critique a5 P2): "+ Periode" im Kopf
      // stand neben "Periode gestartet" in der Heute-Karte - zwei Knoepfe fuer
      // dieselbe Frage. Seit R24 (E9) traegt der FAB die ANDERE Handlung: den
      // Tag protokollieren (Blutung, Symptome, Notiz) - „+ Tag". „Periode
      // gestartet" bleibt der eine Tipp in der Heute-Karte (dort sekundaer,
      // der Primaer ist der FAB), das Nachtragen steht am Verlauf.
      setPageFabAction(healthState._fab, {
        hidden: !cycleCanEdit(),
        label: t('health.cycle.today.logDay'),
        dockLabel: t('newLabel.healthCycle'),
        onClick: () => openDayLogModal(todayKey()),
      }); break;
    case '/health/meds':
      setPageFabAction(healthState._fab, { hidden: !canEditFor(meds.personId, meds.meId), label: t('health.meds.add'), dockLabel: t('newLabel.healthMeds'), onClick: () => openMedModal(null) }); break;
    case '/health/prevention':
      setPageFabAction(healthState._fab, { hidden: !canEditFor(prevention.personId, prevention.meId), label: t('health.prevention.add'), dockLabel: t('newLabel.healthPrevention'), onClick: () => openPreventionModal(null) }); break;
    case '/health/labs':
      setPageFabAction(healthState._fab, { hidden: !canEditFor(labs.personId, labs.meId), label: t('health.labs.add'), dockLabel: t('newLabel.healthLabs'), onClick: () => openLabModal(null) }); break;
    case '/health/activity':
      setPageFabAction(healthState._fab, { hidden: !canEditFor(activity.personId, activity.meId), label: t('health.activity.add'), dockLabel: t('newLabel.healthActivity'), onClick: () => openActivityModal(null) }); break;
    case '/health/nutrition':
      setPageFabAction(healthState._fab, { hidden: !canEditFor(nutrition.personId, nutrition.meId), label: t('health.nutrition.add'), dockLabel: t('newLabel.healthNutrition'), onClick: () => openNutritionModal(null) }); break;
    case '/health/fasting':
      // DER INHALT TRAEGT DIE HAUPTAKTION (R22, D12; Critique a5 P2). Der FAB
      // (D5, 2026-10-16) stand als "+ Fasten" neben "Fasten starten" - zwei
      // Wege, die beide nach Anlegen aussahen. Jetzt steht "Fasten starten"
      // allein vorn; das Nachtragen eines abgeschlossenen Fastens ist die
      // Aktion des Leerzustands bzw. ein Knopf am Verlauf (health-fasting.js).
      // R23 D14: der FAB heisst „Fasten starten" und startet - nur bei mir und
      // ohne laufendes Fasten (pages/health-fasting.js meldet es per onIntent).
      setPageFabAction(healthState._fab, {
        hidden: !healthState.fastingIntent.canStart,
        label: t('health.fasting.start'),
        dockLabel: t('health.fasting.start'),
        onClick: () => void healthState.fastingIntent.start?.(),
      }); break;
    case HEALTH_OVERVIEW_ROUTE: {
      // DIE UEBERSICHT ERFASST UEBER EIN MENUE (R24, E9). Ein Knopf, vier
      // Wege - wie „+ Neu" der App-Uebersicht. Das Menue haengt per
      // `popovertarget` am FAB: die Popover-API oeffnet und schliesst, gibt den
      // Fokus zurueck, und das geteilte Menue (popover-menu.js) rechnet die
      // Lage am Knopf - unten rechts kippt es nach oben, angedockt nach unten.
      const items = overviewCaptureItems();
      setPageFabAction(healthState._fab, {
        hidden: !items.length,
        label: t('health.overview.quick.title'),
        dockLabel: t('newLabel.healthOverview'),
        onClick: null,
      });
      syncCaptureMenu(items);
      break;
    }
    default:
      // Das Nomen bleibt stehen: der Router dockt den Knopf am Desktop nur beim
      // Seitenaufbau an und nur mit `data-dock-label`. Wer in einem Bereich
      // ohne eigene Aktion einsteigt und es hier loeschte, behielte den
      // schwebenden Knopf fuer den ganzen Besuch.
      setPageFabAction(healthState._fab, { hidden: true, dockLabel: healthState._fab.dataset?.dockLabel || t('newLabel.healthVitals') });
  }
  if (activeRoute !== HEALTH_OVERVIEW_ROUTE) syncCaptureMenu(null);
  fitHealthFabSlot();
}

const HEALTH_OVERVIEW_ROUTE = '/health';
const CAPTURE_MENU_ID = 'health-capture-menu';

/** One entry of the capture menu on the overview (overviewCaptureItems). */
interface CaptureItem {
  action: string;
  icon: string;
  label: string;
}

/**
 * Die Wege des Erfassen-Menues auf der Uebersicht - nur, was die gewaehlte
 * Person hier anlegen darf. Messwert und Training oeffnen ihren Dialog direkt
 * (wie bisher „Schnell erfassen"), Einnahme und Zyklus fuehren in ihren
 * Bereich, wo die Heute-Karte bzw. die Dosis-Zeile den einen Tipp tragen.
 */
export function overviewCaptureItems(): CaptureItem[] {
  if (readOnly() || !canEditFor(overview.personId, overview.meId)) return [];
  const own = overview.personId == null || overview.personId === overview.meId;
  return [
    { action: 'ov-add-vital', icon: 'heart-pulse', label: t('newLabel.healthVitals') },
    { action: 'ov-add-activity', icon: 'dumbbell', label: t('newLabel.healthActivity') },
    { action: 'ov-go-meds', icon: 'pill', label: t('health.overview.quick.meds') },
    ...(healthState.cycleEnabled && own ? [{ action: 'ov-go-cycle', icon: 'droplet', label: t('health.tabs.cycle') }] : []),
  ];
}

/** Das Menue am FAB anlegen, auffrischen oder (ausserhalb der Uebersicht) abbauen. */
function syncCaptureMenu(items: CaptureItem[] | null) {
  if (!healthState._fab) return;
  let panel = document.getElementById(CAPTURE_MENU_ID);
  if (!items?.length) {
    healthState._fab.removeAttribute('popovertarget');
    healthState._fab.removeAttribute('aria-haspopup');
    healthState._fab.removeAttribute('aria-expanded');
    if (panel?.matches?.(':popover-open')) panel.hidePopover();
    return;
  }
  const host = healthState._container?.querySelector('.health-page');
  if (!host) return;
  if (!panel) {
    panel = document.createElement('div');
    panel.className = 'popover-menu health-capture-menu';
    panel.id = CAPTURE_MENU_ID;
    panel.setAttribute('popover', '');
    panel.setAttribute('role', 'menu');
    // Das Menue ist seine eigene Wurzel: unter der Uebersicht haengt schon
    // ein installPopoverMenus(), ein zweites darueber liefe jede Taste doppelt.
    installPopoverMenus(panel);
    panel.addEventListener('click', onCaptureMenuClick);
    // Am Telefon steht der FAB IN der Kapsel: das Menue kippt nach oben und
    // laege mit seiner Unterkante auf dem Glas. Es endet ueber der Kapsel, im
    // Abstand, den auch Toasts und Mehr-Blatt zu ihr halten (8px).
    panel.addEventListener('toggle', (event) => {
      if (event.newState !== 'open') return;
      const capsule = document.querySelector('.nav-bottom');
      const top = capsule?.getClientRects().length ? capsule.getBoundingClientRect().top : null;
      const box = panel!.getBoundingClientRect();
      if (top != null && box.bottom > top - 8 && box.top < top) {
        panel!.style.top = `${Math.max(8, Math.round(top - 8 - box.height))}px`;
      }
    });
    host.appendChild(panel);
  }
  panel.setAttribute('aria-label', t('health.overview.quick.title'));
  panel.replaceChildren();
  panel.insertAdjacentHTML('beforeend', items.map((item) => `
    <button type="button" role="menuitem" class="popover-menu__item" data-action="${esc(item.action)}">
      <i data-lucide="${esc(item.icon)}" class="icon-md" aria-hidden="true"></i>
      <span>${esc(item.label)}</span>
    </button>`).join(''));
  if (window.lucide) window.lucide.createIcons({ el: panel });
  healthState._fab.setAttribute('popovertarget', CAPTURE_MENU_ID);
  healthState._fab.setAttribute('aria-haspopup', 'menu');
  if (!healthState._fab.hasAttribute('aria-expanded')) healthState._fab.setAttribute('aria-expanded', 'false');
}

function onCaptureMenuClick(event: MouseEvent) {
  const action = (event.target as HTMLElement).closest?.<HTMLElement>('[data-action]')?.dataset.action;
  if (!action || readOnly()) return;
  if (action === 'ov-add-vital') openVitalModal({ onSaved: () => healthHooks.reloadOverview!() });
  else if (action === 'ov-add-activity') openActivityModal(null, { onSaved: () => healthHooks.reloadOverview!() });
  else if (action === 'ov-go-meds') navigate('/health/meds');
  else if (action === 'ov-go-cycle') navigate('/health/cycle');
}
export function fitHealthFabSlot() {
  const label = healthState._fab?.querySelector('.toolbar-new-btn__label');
  const toolbar = healthState._fab?.closest<HTMLElement>('.health-toolbar');
  if (!label || !toolbar) return;
  const words = [
    'newLabel.healthOverview', 'newLabel.healthVitals', 'newLabel.healthCycle', 'newLabel.healthMeds',
    'newLabel.healthPrevention', 'newLabel.healthLabs', 'newLabel.healthActivity', 'newLabel.healthNutrition',
    'health.fasting.start',
  ].map((key) => t(key));
  const key = words.join('|');
  if (key === healthState._fabSlotKey && toolbar.style.getPropertyValue('--health-fab-slot')) return;
  // Gemessen wird der Knopf, wie er steht (Schrift, Polster, Zeichen) - mit
  // jedem Nomen einmal, ohne die Mindestbreite und sichtbar; zurueckgesetzt,
  // bevor der Browser zeichnet. Die Breite gilt nur angedockt (health.css).
  const shown = label.textContent;
  const display = healthState._fab!.style.display;
  const wasHidden = healthState._fab!.hidden;
  healthState._fab!.hidden = false;
  healthState._fab!.style.display = '';
  toolbar.style.removeProperty('--health-fab-slot');
  let widest = 0;
  // Gemessen wird der ganze Aktions-Slot: dort steht vor dem Knopf das
  // Werkzeug des Kopfs (Export), und dessen Breite gehoert mit zum Platz.
  const slot = healthState._fab!.closest('.page-toolbar__actions') ?? healthState._fab!;
  for (const word of words) {
    label.textContent = word;
    widest = Math.max(widest, slot.getBoundingClientRect().width);
  }
  label.textContent = shown;
  healthState._fab!.style.display = display;
  healthState._fab!.hidden = wasHidden;
  if (!widest) return;
  healthState._fabSlotKey = key;
  toolbar.style.setProperty('--health-fab-slot', `${Math.ceil(widest)}px`);
}

// FAB nach Panel-Mount / Personenwechsel neu bewerten (personId steht dann fest).
export function refreshHealthFab() {
  updateHealthFab(normalizeHealthPath(window.location.pathname));
}
