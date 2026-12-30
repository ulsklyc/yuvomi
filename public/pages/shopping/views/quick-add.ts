/**
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { api } from '/api.js';
import { collapseOut, expandIn } from '/utils/collapse.ts';
import { isImeComposing } from '/utils/tactile.ts';
import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { DEFAULT_CATEGORY_NAME, categoryLabel } from '/utils/shopping-categories.ts';
import { findPageFab } from '/utils/fab.ts';
import { showToast, feedbackScope } from '/utils/toast-show.ts';
import { shopState, shopHooks, state } from '../state.ts';
import { checkedOf } from '../sync.ts';
import { byRank } from '../model.ts';
import { shown } from '../access.ts';
import { renderTabs } from './tabs.ts';
import type { ShoppingItem } from '../types.ts';
import { PANTRY_UNITS } from '/shared/pantry-units.ts';
import { parseQuickShopping } from '/utils/quick-add/index.ts';
import { pantryUnitWords } from '../quantity.ts';

// --------------------------------------------------------
// Autocomplete
// --------------------------------------------------------


/** Gleicher Name, Gross-/Kleinschreibung egal - wie der Vorschlag selbst sucht (COLLATE NOCASE). */
function sameName(a: unknown, b: unknown) {
  return String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
}

/**
 * Was eine Neuanlage aus der Ansicht mitnimmt (#2825): unter dem Filter eines
 * Ladens plant man fuer diesen Laden - ohne das verschwaende die eben
 * eingegebene Zeile sofort aus der Ansicht.
 */
export function plannedStoreForNewItem(): { planned_store_id?: number } {
  return typeof state.shopFilter === 'number' ? { planned_store_id: state.shopFilter } : {};
}

/**
 * Der abgehakte Artikel dieses Namens auf der OFFENEN Liste, sonst undefined.
 *
 * NUR, WENN DER BESTAND DIESER LISTE GEHOERT. Nach einem Listenwechsel traegt
 * `state.items` bis zum Ende des Ladens noch die verlassene Liste
 * (`_itemsListId`); ein Treffer dort holte einen Artikel auf einem Zettel
 * zurueck, den niemand mehr ansieht, und auf dem offenen entstuende nichts.
 * Dann gilt der Name als neu und wird auf der offenen Liste angelegt.
 */
export function tickedItemNamed(name: string | null | undefined) {
  if (!String(name ?? '').trim()) return undefined;
  if (shopState._itemsListId !== state.activeListId) return undefined;
  return state.items
    .filter((i) => checkedOf(i) && sameName(i.name, name))
    .sort((a, b) => byRank(a, b))[0];
}

/**
 * Holt eine abgehakte Zeile zurueck, statt eine zweite gleichen Namens
 * anzulegen (#1816). Der Haken faellt ueber denselben Weg wie ein Tipp auf die
 * Zeile (`toggleShoppingItem`: Absicht, Zaehler, Fehlerbild).
 *
 * WAS DAS FORMULAR SAGT, UEBERSCHREIBT; WAS ES NICHT SAGT, BLEIBT. Eine
 * getippte Menge ersetzt die der Zeile, ein leeres Mengenfeld laesst sie
 * stehen. Die Kategorie reist nur mit, wenn sie im Formular GEWAEHLT wurde
 * (`category` ist sonst undefined): das Auswahlfeld zeigt immer irgendeinen
 * Wert, und eine Zeile, deren Kategorie es dort gar nicht (mehr) gibt, wuerde
 * sonst still auf den zufaellig angezeigten umgeschrieben.
 *
 * @returns {Promise<boolean>} ob die Zeile wieder offen ist
 */
export async function reviveTickedItem(container: HTMLElement, item: ShoppingItem, { quantity, category }: { quantity?: string | null; category?: string }) {
  const id = item.id;
  const changes: { quantity?: string; category?: string; planned_store_id?: number } = {};
  // Ein Plan, den die Zeile schon traegt, bleibt - nur eine ohne bekommt den des Filters.
  // Roh gelesen: auch einen Laden, den dieses Geraet noch nicht kennt.
  if (item.planned_store_id == null) Object.assign(changes, plannedStoreForNewItem());
  if (quantity && quantity !== (item.quantity ?? null)) changes.quantity = quantity;
  if (category && category !== item.category) changes.category = category;
  const hatAenderung = Object.keys(changes).length > 0;

  // HAKEN UND FELDER IN EINER ANFRAGE. Als zwei Anfragen gab es ein Halb: der
  // Haken fiel, das Schreiben der Menge scheiterte, und das Formular meldete
  // trotzdem "ist wieder auf der Liste" und leerte sich - die getippte Menge
  // war weg und die Fehlermeldung von der Erfolgsmeldung ueberschrieben.
  // `readded` tells the server this untick is a use of the name (#2806).
  const antwort = await shopHooks.toggleShoppingItem!(id, 1, container, {
    settleNow: true, extra: { ...changes, readded: true },
  });

  const current = state.items.find((i) => i.id === id);
  if (!current || checkedOf(current)) return false;

  if (hatAenderung && antwort?.data) {
    // Den Haken traegt die Absicht bzw. die Bestaetigung von eben - die
    // Antwort hier kann ihn nicht besser kennen.
    Object.assign(current, antwort.data, { is_checked: current.is_checked });
    // Ein neuer Plan kommt vom Filter: die Zeile war bis eben ausgeblendet und hat keinen Knoten.
    if ('category' in changes || 'planned_store_id' in changes) shopHooks.updateItemsList!(container);
    else shopHooks.refreshItemName!(container, current);
  }
  return true;
}

/**
 * Übernimmt eine gewählte Vorschlagszeile ins Formular (#1103): Name immer,
 * Kategorie/Menge nur, wenn die Zeile sie kennt. Eine Kategorie, die es im
 * Haushalt nicht mehr gibt (umbenannt/gelöscht seit dem letzten Einkauf),
 * bleibt beim aktuellen Stand des Feldes stehen, statt eine ungültige Option
 * zu erzwingen - `<select>` würde sie ohnehin nur stillschweigend ignorieren.
 */
export function applyAutocompleteSuggestion(container: HTMLElement, el: HTMLElement) {
  const nameInput = container.querySelector<HTMLInputElement>('#item-name-input');
  const qtyInput  = container.querySelector<HTMLInputElement>('#item-qty-input');
  const catSelect = container.querySelector<HTMLSelectElement>('#item-cat-select');
  if (!nameInput) return;

  // Was hier ins Kategoriefeld kommt, hat niemand gewaehlt (siehe reviveTickedItem).
  shopState.quickAddCategoryChosen = false;

  // STEHT DER NAME ABGEHAKT AUF DIESER LISTE, MEINT DIE WAHL DIESE ZEILE (#1816).
  // Das Formular zeigt dann IHRE Werte, nicht die des juengsten Namensvetters
  // auf irgendeiner Liste: was beim Absenden zurueckkommt, soll dastehen. Ein
  // Merker ist dafuer nicht noetig - das Absenden gleicht den Namen selbst ab,
  // gewaehlt oder getippt.
  const ticked = tickedItemNamed(el.dataset.name);
  // A chosen name is settled: only an edited one is split into amount and name (#3829).
  shopState.quickAddSettledName = ticked?.name ?? el.dataset.name ?? null;
  if (ticked) {
    nameInput.value = ticked.name;
    if (catSelect && [...catSelect.options].some((o) => o.value === ticked.category)) {
      catSelect.value = ticked.category;
    }
    if (qtyInput && ticked.quantity) qtyInput.value = ticked.quantity;
    return;
  }

  nameInput.value = el.dataset.name ?? '';
  if (catSelect && el.dataset.category
    && [...catSelect.options].some((o) => o.value === el.dataset.category)) {
    catSelect.value = el.dataset.category;
  }
  if (qtyInput && el.dataset.quantity) {
    qtyInput.value = el.dataset.quantity;
  }
}

export function wireAutocomplete(container: HTMLElement) {
  const input    = container.querySelector<HTMLInputElement>('#item-name-input');
  const dropdown = container.querySelector<HTMLElement>('#autocomplete-dropdown');
  if (!input || !dropdown) return;

  let activeIdx = -1;

  input.addEventListener('input', () => {
    clearTimeout(shopState.autocompleteTimeout);
    const q = input.value.trim();
    if (q.length < 1) { dropdown.hidden = true; return; }

    shopState.autocompleteTimeout = setTimeout(async () => {
      try {
        const data = await api.get(`/shopping/suggestions?q=${encodeURIComponent(q)}`);
        const suggestions = data.data ?? [];
        if (!suggestions.length) { dropdown.hidden = true; return; }

        // Angezeigt wird nur der Name - Kategorie/Menge reisen unsichtbar als
        // data-Attribute mit und füllen beim Wählen die übrigen Felder (#1103).
        // Ein Name, der abgehakt auf dieser Liste steht, sagt es (#1816): die
        // Wahl holt dann die Zeile zurueck, statt eine zweite anzulegen.
        draw(dropdown, html`${suggestions.map((s: { name: string; category?: string | null; quantity?: string | null }, i: number) =>
          html`<div class="autocomplete-item" data-idx="${i}" data-name="${s.name}"
                data-category="${s.category ?? ''}" data-quantity="${s.quantity ?? ''}"><span>${s.name}</span>${
            tickedItemNamed(s.name) ? html`<span class="autocomplete-item__state">${t('shopping.itemStateChecked')}</span>` : nothing}</div>`
        )}`);
        dropdown.hidden = false;
        activeIdx = -1;

        dropdown.querySelectorAll<HTMLElement>('.autocomplete-item').forEach((el: HTMLElement) => {
          el.addEventListener('mousedown', (e) => {
            e.preventDefault();
            applyAutocompleteSuggestion(container, el);
            dropdown.hidden = true;
          });
        });

        if (window.lucide) window.lucide.createIcons({ el: dropdown });
      } catch { dropdown.hidden = true; }
    }, 200);
  });

  input.addEventListener('keydown', (e) => {
    if (dropdown.hidden) return;
    const items = dropdown.querySelectorAll<HTMLElement>('.autocomplete-item');
    if (!items.length) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = Math.min(activeIdx + 1, items.length - 1);
      items.forEach((el: HTMLElement, i) => el.classList.toggle('autocomplete-item--active', i === activeIdx));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = Math.max(activeIdx - 1, 0);
      items.forEach((el: HTMLElement, i) => el.classList.toggle('autocomplete-item--active', i === activeIdx));
    } else if (e.key === 'Enter' && activeIdx >= 0 && !isImeComposing(e)) {
      e.preventDefault();
      applyAutocompleteSuggestion(container, items[activeIdx]);
      dropdown.hidden = true;
    } else if (e.key === 'Escape') {
      dropdown.hidden = true;
    }
  });

  input.addEventListener('blur', () => {
    setTimeout(() => { dropdown.hidden = true; }, 150);
  });
}

// --------------------------------------------------------
// Quick-Add Form
// --------------------------------------------------------

/**
 * Zeigt kurzes Checkmark-Feedback auf dem +-Button (700ms).
 * Verwendet DOM-API statt innerHTML um XSS-Risiken zu vermeiden.
 * @param {HTMLButtonElement|null} btn
 */
function _flashAddBtn(btn: HTMLButtonElement|null) {
  if (!btn) return;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.5');
  svg.setAttribute('aria-hidden', 'true');
  const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  poly.setAttribute('points', '20 6 9 17 4 12');
  svg.appendChild(poly);

  const saved = [...btn.childNodes];
  btn.classList.add('btn--success');
  btn.replaceChildren(svg);
  setTimeout(() => {
    btn.classList.remove('btn--success');
    btn.replaceChildren(...saved);
    if (window.lucide) window.lucide.createIcons({ el: btn });
  }, 700);
}

// --------------------------------------------------------
// Quick-Add als Disclosure (nur Touch)
// --------------------------------------------------------

/**
 * Auf Touch ist das Quick-Add eingeklappt und der FAB öffnet es.
 *
 * WARUM: Der Einkauf trug mobil 439 von 852px Chrome, bevor ein Artikel sichtbar
 * war (52%; bei 320px 495 von 720 = 69%). Das zweizeilige Quick-Add ist davon
 * 126px - und es ist der einzige Tab, dessen FAB kein Formular öffnet, sondern
 * nur ein bereits sichtbares Feld fokussiert. Ein Griff löst beides: der FAB tut
 * dasselbe wie in Mahlzeiten, Rezepten und Vorrat, und die Liste beginnt weiter
 * oben (Critique 2026-07-30, P1).
 *
 * KEIN BOTTOM-SHEET, obwohl der FAB unten sitzt und die Tastatur unten aufgeht:
 * das Feld bleibt an seinem Platz über der Liste, wird nur enthüllt und
 * eingescrollt. Ein Sheet wäre die schönere Geste und ein zweiter Overlay-Typ mit
 * eigenem Focus-Trap - „Modal als erster Gedanke" ist in diesem Projekt ein
 * ausdrücklich verbotenes Muster, und die Eingabe gehört sichtbar zur Liste, in
 * die sie schreibt.
 *
 * Der Zustand hängt an `.shopping-page--adding` (siehe shopping.css) statt an
 * einem `hidden` am Formular: das Kriterium ist die Zeigerfähigkeit, und die
 * kennt nur CSS. JS setzt die Absicht, CSS entscheidet, ob sie überhaupt eine
 * Wirkung hat - auf Desktop ist die Klasse ein No-op.
 *
 * @param {Element} container
 * @param {boolean} open
 */

export function syncQuickAddDisclosure(container: HTMLElement, open: boolean) {
  const page = container.querySelector<HTMLElement>('.shopping-page');
  const fab = findPageFab('fab-new-item');
  if (!page || !fab) return;

  const collapsible = window.matchMedia('(hover: none)').matches && Boolean(state.activeList);
  const wasOpen = page.classList.contains('shopping-page--adding');
  const nowOpen = collapsible && open;
  shopState.quickAddOpenIntent = nowOpen;
  // DAS FELD ZIEHT AUF UND KLAPPT ZU (R16, Bewegung). Vorher schaltete nur
  // `display` um: die Liste darunter sprang um die Hoehe des Formulars (127px
  // bei 390). Der ZUSTAND bleibt die Klasse; die Bewegung liegt davor bzw.
  // dahinter, und wo nichts animiert (kein `animate`, reduzierte Bewegung -
  // dann loest collapseOut sofort auf), faellt sie im selben Takt wie bisher.
  const quick = page.querySelector?.<HTMLElement>('.quick-add') ?? null;
  const canAnimate = typeof quick?.animate === 'function';
  if (wasOpen && !nowOpen && canAnimate) {
    collapseOut(quick).then(() => {
      // Inzwischen wieder geoeffnet: das Oeffnen hat schon aufgeraeumt.
      if (shopState.quickAddOpenIntent) return;
      page.classList.remove('shopping-page--adding');
      // collapseOut haelt die Hoehe 0 (fill: forwards) - nach `display: none` verwerfen.
      quick.getAnimations?.().forEach((anim) => anim.cancel());
      quick.style.overflow = '';
    });
  } else {
    page.classList.toggle('shopping-page--adding', nowOpen);
    if (nowOpen && canAnimate) {
      quick.getAnimations?.().forEach((anim) => anim.cancel());
      quick.style.overflow = '';
      if (!wasOpen) expandIn(quick);
    }
  }

  // `aria-expanded` NUR wo der Knopf tatsächlich etwas aufklappt. Auf Desktop
  // fokussiert er ein sichtbares Feld; ein „eingeklappt" zu melden, was gar nicht
  // eingeklappt ist, wäre eine Falschaussage an den Screenreader.
  if (collapsible) {
    fab.setAttribute('aria-expanded', String(open));
    fab.setAttribute('aria-controls', 'quick-add-form');
  } else {
    fab.removeAttribute('aria-expanded');
    fab.removeAttribute('aria-controls');
  }
}

/**
 * Setzt die Kategorie-Auswahl des Quick-Add auf den Standard zurueck.
 *
 * Die Kategorie faellt nach dem Anlegen auf den Standard zurueck (#548:
 * neu = Sonstiges), statt fuer den NAECHSTEN, unverwandten Artikel stehen zu
 * bleiben. Ohne diesen Rueckfall blieb sie an der zuletzt gewaehlten
 * Kategorie haengen - ob von Hand gewaehlt oder von einem Vorschlag
 * uebernommen (applyAutocompleteSuggestion) - und ein danach eingetippter
 * Artikel landete dort, nicht in Sonstiges (gemeldet 2026-09-11: "Toast"
 * landete in "Milchprodukte", weil zuvor ein Milch-Vorschlag gewaehlt wurde).
 *
 * Eigene Funktion statt Inline-Zweig im Submit-Handler, damit das Verhalten
 * testbar ist (Review #1165: die reine Textprobe blieb auch bei totem Code
 * gruen). Fehlt "Sonstiges" (umbenannt/geloescht), bleibt die Auswahl stehen -
 * ein ungueltiger Wert im <select> waere schlimmer als eine stehende Kategorie.
 *
 * @param {HTMLSelectElement} catSelect
 */
export function resetQuickAddCategory(catSelect: HTMLSelectElement) {
  shopState.quickAddCategoryChosen = false;
  if ([...catSelect.options].some((o) => o.value === DEFAULT_CATEGORY_NAME)) {
    catSelect.value = DEFAULT_CATEGORY_NAME;
  }
}

/**
 * DIE EINGABE SAGT, WO DER ARTIKEL GELANDET IST (R23, D13; Critique G3
 * "Quick-Add mobil ohne Rueckmeldung"). Am Telefon steht die neue Zeile in
 * ihrer Kategorie, oft unter der Tastatur oder weit unten - das Feld leerte
 * sich, und sonst geschah sichtbar nichts. Liegt die Zeile ausserhalb des
 * Bilds, nennt ein Toast Artikel und Kategorie; steht sie im Bild, ist sie
 * selbst die Rueckmeldung (kein Toast je Artikel beim schnellen Erfassen).
 */
function announceAddedOutOfSight(container: HTMLElement, item: ShoppingItem) {
  if (!item?.id) return;
  const row = container.querySelector<HTMLElement>(`#items-list .swipe-row[data-swipe-id="${item.id}"]`);
  const port = container.querySelector<HTMLElement>('#items-list');
  // Ohne Zeile und Traeger laesst sich nichts sagen (kein Toast auf Verdacht).
  if (!row || !port || typeof row.getBoundingClientRect !== 'function') return;
  let inSight = false;
  if (shown(row)) {
    const r = row.getBoundingClientRect();
    const p = port.getBoundingClientRect();
    const vv = window.visualViewport;
    const bottom = Math.min(p.bottom, vv ? vv.offsetTop + vv.height : window.innerHeight);
    inSight = r.top >= p.top && r.bottom <= bottom;
  }
  if (inSight) return;
  showToast(t('shopping.itemAddedToast', {
    name: item.name, category: categoryLabel(item.category),
  }), 'info');
}

export function wireQuickAdd(container: HTMLElement) {
  const form = container.querySelector<HTMLElement>('#quick-add-form');
  if (!form) return;

  // Esc klappt zu und gibt den Fokus an den FAB zurück - dieselbe Zusage wie im
  // Modal, wo Esc schließt und den Auslöser wieder fokussiert.
  form.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const page = container.querySelector<HTMLElement>('.shopping-page');
    if (!page?.classList.contains('shopping-page--adding')) return;
    e.stopPropagation();
    syncQuickAddDisclosure(container, false);
    findPageFab('fab-new-item')?.focus();
  });

  container.querySelector<HTMLElement>('#item-cat-select')?.addEventListener?.('change', () => { shopState.quickAddCategoryChosen = true; });

  shopState.quickAddSettledName = null;
  const tryPrefillShopping = (nameInput: HTMLInputElement | null, qtyInput: HTMLInputElement | null): boolean => {
    if (!nameInput || !qtyInput) return false;
    if (qtyInput.value.trim() || nameInput.value === shopState.quickAddSettledName) return false;
    const parsed = parseQuickShopping(nameInput.value, { unitWords: pantryUnitWords(PANTRY_UNITS) });
    if (!parsed.changed || !parsed.quantity) return false;
    shopState.quickAddSettledName = nameInput.value;
    nameInput.value = parsed.name;
    qtyInput.value = parsed.quantity;
    return true;
  };

  container.querySelector<HTMLInputElement>('#item-name-input')?.addEventListener?.('blur', () => {
    const nameInput = container.querySelector<HTMLInputElement>('#item-name-input');
    const qtyInput = container.querySelector<HTMLInputElement>('#item-qty-input');
    tryPrefillShopping(nameInput, qtyInput);
  });

  // Pressing "+" must not blur the name first: the blur would split it and the
  // click would save at once, before anyone saw the two fields.
  form.querySelector<HTMLButtonElement>('.quick-add__btn')?.addEventListener?.('mousedown', (e) => e.preventDefault());

  // EIN ABSENDEN ZUR ZEIT. Enter zweimal schnell hintereinander schickte sonst
  // zweimal: das erste holt die abgehakte Zeile zurueck, das zweite findet sie
  // schon offen und legt eine zweite an.
  let submitting = false;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submitting) return;
    const nameInput = container.querySelector<HTMLInputElement>('#item-name-input');
    const qtyInput  = container.querySelector<HTMLInputElement>('#item-qty-input');
    const catSelect = container.querySelector<HTMLSelectElement>('#item-cat-select');

    // The parser proposes, the form decides: split quantity+unit into the form
    // fields and pause this submit once so the person sees both before saving.
    if (tryPrefillShopping(nameInput, qtyInput)) {
      showToast(t('quickAdd.shoppingPrefilled', { qty: qtyInput!.value, name: nameInput!.value }), 'info');
      form.querySelector<HTMLButtonElement>('.quick-add__btn')?.focus();
      return;
    }

    const name     = nameInput!.value.trim();
    const quantity = qtyInput!.value.trim() || null;
    const category = catSelect!.value;

    if (!name) { nameInput!.focus(); return; }

    submitting = true;
    // Die Quittung des Zurueckholens kommt nach der Anfrage - nie im
    // naechsten Modul (Modul-Marke, R24).
    const scope = feedbackScope();
    try {
      // Steht der Name abgehakt auf dieser Liste, kommt DIESE Zeile zurueck
      // (#1816) - gewaehlt aus dem Vorschlag oder von Hand getippt, verglichen
      // wie der Vorschlag sucht. Jeder andere Name wird angelegt.
      const revive = tickedItemNamed(name);
      if (revive) {
        const back = await reviveTickedItem(container, revive, {
          quantity, category: shopState.quickAddCategoryChosen ? category : undefined,
        });
        if (!back) return;
        // Die Zeile taucht irgendwo in der Liste auf, nicht unter dem Feld:
        // ein Satz sagt, was aus der Eingabe geworden ist.
        showToast(t('shopping.itemBackToast', { name: revive.name }), 'info', 3000, null, { scope });
      } else {
        const data = await api.post(`/shopping/${state.activeListId}/items`, { name, quantity, category, ...plannedStoreForNewItem() });
        shopHooks.acknowledgeOwnChange!(data);
        state.items.push(data.data);
        // Einfügen in DOM ohne komplettes Re-Render
        shopHooks.updateItemsList!(container);
        shopHooks.updateListCounter!(state.activeListId, 1, 0);
        renderTabs(container);
        announceAddedOutOfSight(container, data.data);
      }
      nameInput!.value = '';
      qtyInput!.value  = '';
      shopState.quickAddSettledName = null;
      resetQuickAddCategory(catSelect!);
      // Erfolgs-Feedback auf dem +-Button (DOM-API, kein innerHTML)
      _flashAddBtn(form.querySelector<HTMLButtonElement>('.quick-add__btn'));
      nameInput!.focus();
      nameInput!.classList.add('quick-add__input--flash');
      nameInput!.addEventListener('animationend', () => nameInput!.classList.remove('quick-add__input--flash'), { once: true });
    } catch (err) {
      shopHooks.reportError!(err, container);
    } finally {
      submitting = false;
    }
  });
}
