// "Was moechtest du eintragen?" behind the "+" of Tag, Woche and Monat: four intents in plain words. Each opens
// its editor; the panel itself writes nothing.
import { t } from '/i18n.js';
import { esc } from '/utils/html.ts';
import { canWrite, readOnly, openDialog, selectedOwner } from './shared.ts';
import { showPanel, type Panel } from './panel.ts';
import { people } from './view-state.ts';

export interface AddContext {
  userId: number;
  dateKey: string;
  /** The people an entry may be written for. */
  writable: number[];
}

/** Where each choice leads: a pure mapping of choice to call. */
export const ADD_CHOICES = {
  day: ({ userId, dateKey, writable }: AddContext, open: typeof openDialog) => open('day', { userId, dateKey, choose: writable }),
  absence: ({ userId }: AddContext, open: typeof openDialog) => open('absence', { userId }),
  month: ({ userId, dateKey }: AddContext, open: typeof openDialog) => open('fill', { userId, month: dateKey.slice(0, 7) }),
  rhythm: ({ userId }: AddContext, open: typeof openDialog) => open('create', 'entry', { mode: 'pattern', userId }),
};

const CHOICES: [keyof typeof ADD_CHOICES, string, string, string][] = [
  ['day', 'circle-dot', 'schedule.views.addDay', 'schedule.views.addDayText'],
  ['absence', 'tree-palm', 'schedule.views.absenceTitle', 'schedule.views.addAbsenceText'],
  ['month', 'calendar-range', 'schedule.views.addMonth', 'schedule.views.addMonthText'],
  ['rhythm', 'repeat', 'schedule.add.rhythm', 'schedule.add.rhythmText'],
];

export function addDialogHtml() {
  return `<div class="add-choices">${CHOICES.map(([id, icon, title, text]) => `<button type="button" class="add-choice" data-panel="choice" data-choice="${id}">`
    + `<span class="add-choice__icon"><i data-lucide="${icon}" aria-hidden="true"></i></span>`
    + `<span class="add-choice__text"><b>${esc(t(title))}</b><span>${esc(t(text))}</span></span></button>`).join('')}</div>`;
}

/** The person a new entry starts with: the one asked for when writable, else me, else the first writable. */
export function addContext(userId: number | null, dateKey: string): AddContext | null {
  const writable = people().map((person) => Number(person.id)).filter((id) => canWrite(id));
  if (!writable.length) return null;
  const me = Number(selectedOwner());
  const chosen = userId !== null && writable.includes(userId) ? userId : writable.includes(me) ? me : writable[0];
  return { userId: chosen, dateKey, writable };
}

function addPanel(context: AddContext): Panel {
  return {
    title: t('schedule.views.addTitle'),
    body: addDialogHtml,
    onClick: (button, control) => {
      const choose = ADD_CHOICES[button.dataset.choice as keyof typeof ADD_CHOICES];
      if (!choose) return;
      // The next editor takes the place of this one.
      if (!control.inSheet) control.close();
      choose(context, openDialog);
    },
  };
}

export function openAddDialog({ userId = null, dateKey }: { userId?: number | null; dateKey: string }) {
  if (readOnly()) return;
  const context = addContext(userId, dateKey);
  if (context) showPanel(addPanel(context));
}
