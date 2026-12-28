/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 *
 * A new storage location or category from inside the item form (#3014). The
 * name is asked over the form (askOverModal parks it), so what was typed there
 * stays.
 */

import { api } from '/api.js';
import { t } from '/i18n.js';
import { askOverModal, promptModal, captureModalContext } from '/components/modal/index.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { categoryLabel } from '/utils/shopping-categories.ts';
import { locationLabel } from '/utils/pantry-locations.ts';
import { compareNamesNoCase } from '/utils/member-order.ts';
import { mayWritePath } from '/utils/module-access.ts';
import { readOnly } from '../common.ts';
import { state } from '../state.ts';

type Choice = { id: number; name: string };

/**
 * The two lists an item form can add to. Both routes refuse a taken name with
 * 409; creating a category needs write access to Shopping, which owns the list.
 */
const KINDS = {
  location: {
    path: '/pantry/locations',
    list: 'locations',
    titleKey: 'pantry.addLocation',
    label: locationLabel,
    value: (entry: Choice) => String(entry.id),
  },
  category: {
    path: '/shopping/categories',
    list: 'categories',
    titleKey: 'pantry.newCategoryPrompt',
    label: categoryLabel,
    value: (entry: Choice) => entry.name,
  },
} as const;

type Kind = (typeof KINDS)[keyof typeof KINDS];

/**
 * The entry of this name, ignoring outer spaces and the case the server ignores
 * (COLLATE NOCASE: A-Z only). A translated label is known to this device alone,
 * so its case may also be folded the way the device's language does it.
 */
function findByName(kind: Kind, entries: Choice[], name: string): Choice | undefined {
  const wanted = name.trim();
  const same = (value: string) => compareNamesNoCase(value.trim(), wanted) === 0;
  return entries.find((entry) => {
    const label = kind.label(entry.name);
    return same(entry.name) || same(label)
      || (label !== entry.name && label.toLocaleLowerCase() === wanted.toLocaleLowerCase());
  });
}

async function createOrFind(kind: Kind, name: string): Promise<Choice> {
  const known = findByName(kind, state[kind.list], name);
  if (known) return known;
  try {
    return (await api.post(kind.path, { name })).data;
  } catch (err) {
    if ((err as { status?: number }).status !== 409) throw err;
    // Someone else created it meanwhile: read the list again and take theirs.
    const theirs = findByName(kind, (await api.get('/pantry'))[kind.list] ?? [], name);
    if (!theirs) throw err;
    return theirs;
  }
}

/** Puts the entry into the page state and the select, and selects it. */
function choose(kind: Kind, select: HTMLSelectElement, entry: Choice): void {
  const entries = state[kind.list] as Choice[];
  if (!entries.some((e) => e.id === entry.id)) entries.push(entry);
  const value = kind.value(entry);
  if (![...select.options].some((o) => o.value === value)) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = kind.label(entry.name);
    select.append(option);
  }
  select.value = value;
}

export async function createChoice(panel: HTMLElement, which: keyof typeof KINDS): Promise<void> {
  const kind = KINDS[which];
  const select = panel.querySelector<HTMLSelectElement>(`#pantry-${which}`)!;
  // While a request runs: saving would store the old choice, a second create would race it.
  const held = panel.querySelectorAll<HTMLButtonElement>('#pantry-save, .pantry-form__new');
  const hold = (on: boolean) => held.forEach((button) => { button.disabled = on; });
  // Rights can change while the form or the question is open. The category list is Shopping's.
  const denied = () => readOnly() || (which === 'category' && !mayWritePath('/shopping'));
  let draft = '';
  for (;;) {
    if (denied()) return;
    const name = (await askOverModal(() => promptModal(t(kind.titleKey), draft)))?.trim();
    if (!name) break;
    if (denied()) return;
    const dialog = captureModalContext();
    hold(true);
    try {
      choose(kind, select, await createOrFind(kind, name));
      break;
    } catch (err) {
      showToast(errorSentence(err), 'danger');
      // Ask again with the name, unless the form was closed meanwhile.
      if (!dialog.isOpen()) return;
      draft = name;
    } finally {
      hold(false);
    }
  }
  select.focus();
}
