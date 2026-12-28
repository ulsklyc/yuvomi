/**
 * Module: the menus at the footer of the task read view (phase 4, R3, lit-html)
 * Purpose: one menu that carries the rare actions by name, and the one that asks who did it.
 * Dependencies: ./status.ts, /utils/popover-menu.ts
 */
import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { draw } from '/utils/lit-draw.ts';
import { installPopoverMenus, showPopoverMenuAt } from '/utils/popover-menu.ts';
import { isNavModuleReadOnly } from '/permissions.ts';
import { DOER_BUTTON_ID, completeFor } from './status.ts';
import type { DetailClose } from '/components/detail-view/index.ts';
import type { DetailTask, FooterRoot, TaskDetailContext, TaskPerson, WriteContext } from './types.ts';

export const MORE_BUTTON_ID = 'task-detail-more';
export const TEMPLATE_BUTTON_ID = 'task-detail-template';

/** Ein Eintrag eines Fussmenues. */
interface FooterMenuItem {
  icon: string;
  name: string;
  danger?: boolean;
  /** Die Person, die der Eintrag nennt. */
  person?: number;
  onClick: () => unknown;
}

/** Macht aus einem Knopf des Fusses den Ausloeser eines Menues und stellt das Menue daneben. */
function attachMenu(button: HTMLElement, { id, label, className, items }: { id: string; label?: string; className: string; items: FooterMenuItem[] }) {
  button.classList.add('popover-menu__trigger', className);
  // Without `label` the button keeps the word it shows, and that word is its name.
  if (label) button.classList.add('btn--icon');
  for (const [name, value] of Object.entries({ ...(label ? { 'aria-label': label, title: label } : {}), 'aria-haspopup': 'menu', 'aria-expanded': 'false', popovertarget: id })) button.setAttribute(name, value);
  draw(button, html`<div class="popover-menu" id="${id}" popover role="menu">${items.map((item) => html`<button type="button" class="${
    // Loeschen bleibt im Menue als destruktiv erkennbar.
    item.danger ? 'popover-menu__item popover-menu__item--danger' : 'popover-menu__item'}" role="menuitem"
    data-action="${item.person === undefined ? nothing : 'pick-doer'}" data-id="${item.person ?? nothing}" @click=${item.onClick}><i
    class="icon-md" data-lucide="${item.icon}" aria-hidden="true"></i><span>${item.name}</span></button>`)}</div>`, 'afterend');
  installPopoverMenus(button.parentElement!);
}

/** Das Icon, das der echte Knopf traegt - als Platzhalter oder schon als SVG. */
const iconOf = (button: Element) => button.querySelector('[data-lucide]')?.getAttribute('data-lucide') ?? 'circle';

/**
 * Das Mehr-Menue des Detail-Fusses (jede Breite). Seine Eintraege LOESEN DIE ECHTEN
 * KNOEPFE AUS, statt eigene Handler zu tragen: Starten und Archivieren bleiben
 * (verborgen) im Fuss, damit statusActionButtons() sie weiter mitsperrt und
 * btnLoading() seinen Knopf findet - ein Handler, eine Sperrlogik.
 */
export function wireDetailMoreMenu(task: Pick<DetailTask, 'id' | 'title'>, overflowIds: string[], pane: FooterRoot | null = null) {
  const root: FooterRoot = pane ?? document;
  const button = root.querySelector?.<HTMLElement>(`#${MORE_BUTTON_ID}`);
  if (!button) return;
  const targets = overflowIds.map((id) => root.querySelector?.<HTMLButtonElement>(`#${id}`)).filter(Boolean) as HTMLButtonElement[];
  if (!targets.length) { button.remove(); return; }
  const panelId = `task-detail-more-${task.id}`;
  const pressReal = (target: HTMLButtonElement) => () => {
    document.getElementById(panelId)?.hidePopover?.();
    if (target.disabled) return;
    if (target.id !== DOER_BUTTON_ID) { target.click(); return; }
    // Der Personenknopf ist verborgen (Rechteck 0/0) - an ihm gerechnet
    // ginge das Menue in der Fensterecke auf. Es steht ueber dem Mehr-Knopf,
    // an seiner Anfangskante, wo der Finger gerade war.
    const rect = button.getBoundingClientRect?.();
    const people = document.getElementById(target.getAttribute('popovertarget')!);
    showPopoverMenuAt(people!, rect ? { x: rect.left, y: rect.top - 4, above: true } : undefined);
  };
  const items = targets.map((target): FooterMenuItem => {
    const doer = target.id === DOER_BUTTON_ID;
    return {
      icon: doer ? 'user-round-check' : iconOf(target),
      name: doer ? t('tasks.doneByMenuItem') : target.querySelector('.btn__label')?.textContent ?? target.textContent.trim(),
      danger: target.classList.contains('btn--danger-outline'),
      onClick: pressReal(target),
    };
  });
  for (const target of targets) target.classList.add('task-detail__overflow');
  attachMenu(button, { id: panelId, label: t('common.moreActionsNamed', { name: task.title }), className: 'task-detail__more', items });
}

/**
 * „WER HAT ES ERLEDIGT?" IN DER DETAILANSICHT (R9 M1, #1205).
 *
 * Mobil hat die Frage ihren Platz in der Zeile abgegeben (tasks.css, Raster
 * unter 640px): dort nahm sie dem Titel die Breite und stand 0px neben dem
 * Haken. Das Detail ist der Tastatur- und Vorleseweg zu ihr, der Long-Press
 * auf die Zeile der schnelle (tasks.js, wireDoerContextMenu).
 *
 * DIESELBE SCHWELLE WIE IN DER ZEILE (renderDoerPicker): offen, nicht
 * abgelegt, und mindestens zwei Menschen zur Auswahl - ein Menue mit einem
 * Eintrag fragt nichts.
 *
 * ON A PAIRED WALL TABLET (#3353) naming the person is the only way to tick off: one person
 * is enough there, and `displayPeople` holds whoever the server lets tick off (#1209).
 */
export function doerChoices(task: Pick<DetailTask, 'status'>, ctx: Pick<TaskDetailContext, 'users' | 'displayPeople'>, archived: boolean): TaskPerson[] {
  if (archived || task.status === 'done') return [];
  if (ctx.displayPeople) return ctx.displayPeople;
  if (isNavModuleReadOnly('tasks')) return [];
  const members = (ctx.users ?? []).filter((u) => u && u.id != null);
  return members.length >= 2 ? members : [];
}

export function wireDetailDoerMenu(task: Pick<DetailTask, 'id' | 'title'>, doers: TaskPerson[], ctx: WriteContext & Pick<TaskDetailContext, 'displayPeople'>, close: DetailClose, pane: FooterRoot | null = null) {
  const root: FooterRoot = pane ?? document;
  const button = root.querySelector?.<HTMLButtonElement>(`#${DOER_BUTTON_ID}`);
  if (!button) return;
  attachMenu(button, {
    id: `task-detail-doer-${task.id}`,
    label: ctx.displayPeople ? undefined : t('tasks.doneByPick', { title: task.title }),
    className: 'task-detail__doer',
    items: doers.map((person) => ({ icon: 'user-round', name: person.display_name ?? '', person: person.id, onClick: () => completeFor(task, person, button, ctx, close) })),
  });
}
