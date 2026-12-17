/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { t } from '/i18n.js';
import { popoverMenuHtml } from '/utils/popover-menu.js';
import { mountLoadError, mountEmptyState, mountSearchEmpty } from '/utils/empty-state.js';
import { recipeThumbEl } from '/utils/recipe-thumb.js';
import { readOnly } from '../access.ts';
import { state, recipesMod } from '../state.ts';
import { loadRecipes, listedRecipes, filteredRecipes } from '../data.ts';
import type { Recipe } from '../types.ts';

// Kleines Badge für gespiegelte Rezepte (source: 'mealie'/'tandoor'/...). Der
// Account-Name als Tooltip hilft bei mehreren Accounts desselben Providers zu
// unterscheiden.
function sourceBadge(recipe: Recipe) {
  const badge = document.createElement('span');
  badge.className = `source-badge source-badge--${recipe.source}`;
  badge.textContent = t(`recipes.source${recipe.source[0].toUpperCase()}${recipe.source.slice(1)}`);
  if (recipe.provider_account_name) badge.title = recipe.provider_account_name;
  return badge;
}

// Vorschaubild fuer ein gespiegeltes Rezept. Die beiden Faelle - kein Bild beim
// Provider, Bild seit dem letzten Sync verschwunden - stehen samt Begruendung in
// utils/recipe-thumb.js; seit #1059 zeigen auch Planer und Uebersichtskachel
// dasselbe Bild und teilen sich denselben Ruecksturz.
function recipeThumb(recipe: Recipe) {
  return recipeThumbEl({
    recipeId: recipe.id,
    hasImage: recipe.provider_has_image,
    hasOwnImage: recipe.has_own_image,
    imageVersion: recipe.provider_updated_at,
    className: 'recipe-row__thumb',
  });
}

/**
 * Traegt die Zeile ein Vorschaubild?
 *
 * DIE FRAGE IST "HAT ES EIN BILD", NICHT "WOHER KOMMT ES" (Critique 2026-10-05,
 * R16). Die Bedingung war `isMirrored`: ein eigenes Rezept bekam im Editor ein
 * Bild, der Wochenplan zeigte es, die Rezeptliste nicht. Gespiegelte Rezepte
 * behalten ihre Regel aus #1059 (Bild oder Platzhalter - die Herkunft ist Teil
 * der Zeile); ein eigenes Rezept ohne Bild bleibt eine Textzeile.
 */
export function rowShowsThumb(recipe: Recipe) {
  return recipe.source !== 'native' || Boolean(recipe.has_own_image);
}

/**
 * Baut die Liste neu und gleicht danach Liste + Detail ab - auf JEDEM Weg,
 * auch dem Leer-, Fehler- und Kein-Treffer-Zustand: sonst stuende rechts ein
 * Rezept, das die Liste links gerade nicht mehr zeigt.
 *
 * `repaint` nach dem Speichern: das Detail rechts zeigte sonst den Stand vor
 * dem Formular.
 */
export function renderRecipeList({ repaint = false } = {}) {
  buildRecipeList();
  syncRowMode();
  recipesMod._md?.refresh({ repaint });
}

/**
 * ARIA des Hauptknopfs je Darstellung. Unter der Schwelle oeffnet er ein
 * Leseblatt (`aria-haspopup="dialog"`, seit R19 statt eines Aufklappers); in
 * der Spalte waehlt er aus - dort zeigt `aria-controls` auf die Detailspalte,
 * und die Auswahl traegt der Baustein als `aria-current`.
 */
export function syncRowMode() {
  const list = recipesMod._container?.querySelector<HTMLElement>('#recipes-list');
  if (!list) return;
  const split = recipesMod._md?.isSplit() ?? false;
  // Die Klasse traegt die Darstellung ins Stylesheet (Aufklapper und Chevron
  // weg, recipes.css). Sie folgt der gerechneten Darstellung der Spalte statt
  // einer eigenen Abfrage: eine zweite `@container`-Schwelle hier liefe der in
  // layout.css davon, und PAGE-019 bewacht nur die eine.
  list.classList.toggle('recipes-list--split', split);
  for (const btn of list.querySelectorAll<HTMLElement>('.recipe-row__toggle')) {
    // In der Spalte steuert der Knopf die Detailspalte; darunter oeffnet er
    // ein Blatt (aria-haspopup) oder das Formular.
    if (split) {
      btn.setAttribute('aria-controls', 'recipes-detail');
      btn.removeAttribute('aria-haspopup');
    } else {
      btn.removeAttribute('aria-controls');
      if (btn.dataset.action === 'open-detail') btn.setAttribute('aria-haspopup', 'dialog');
    }
    if ('narrowInert' in btn.dataset) {
      btn.tabIndex = split ? 0 : -1;
      btn.classList.toggle('list-row__main--interactive', split);
    }
  }
}

/**
 * Der Anlegeknopf - oder `null` bei `read`: der Knopf steht dann nicht im
 * Markup, statt per CSS (html[data-module-readonly]) nur ausgeblendet zu sein.
 */
export function fabEl() {
  if (readOnly()) return null;
  const fab = document.createElement('button');
  fab.className = 'page-fab';
  fab.type = 'button';
  fab.id = 'fab-new-recipe';
  fab.setAttribute('aria-label', t('recipes.addRecipe'));
  fab.dataset.dockLabel = t('newLabel.recipes');
  const fabIcon = document.createElement('i');
  fabIcon.dataset.lucide = 'plus';
  fabIcon.setAttribute('aria-hidden', 'true');
  fab.appendChild(fabIcon);
  return fab;
}

/**
 * Der Leerzustand der Rezeptliste. Bei `read` nur der ZUSTAND (Regel 9): Knopf,
 * Beschreibung („Speichere ...") und Hinweis laden alle zu einer Handlung ein,
 * die es dann nicht gibt.
 */
export function emptyListOptions() {
  if (readOnly()) return { icon: 'book-text', title: t('recipes.emptyTitle') };
  return {
    icon: 'book-text',
    title: t('recipes.emptyTitle'),
    description: t('recipes.emptyDescription'),
    hint: t('emptyHint.recipes'),
    action: {
      label: t('recipes.emptyAction'),
      icon: 'plus',
      onClick: () => document.querySelector<HTMLElement>('.page-fab')?.click(),
    },
  };
}

export function buildRecipeList() {
  const list = recipesMod._container!.querySelector<HTMLElement>('#recipes-list');
  if (!list) return;
  list.removeAttribute('aria-busy');

  list.replaceChildren();

  // Fehlerzustand vor Leerzustand: nach einem Fehler ist `state.recipes`
  // ebenfalls leer, und nur die Reihenfolge trennt „nichts angelegt" von
  // „nicht geladen".
  if (state.loadError) {
    mountLoadError(list, {
      title: t('recipes.loadError'),
      description: t('common.loadErrorDescription'),
      error: state.loadError,
      retryLabel: t('common.retry'),
      onRetry: async () => {
        list.setAttribute('aria-busy', 'true');
        await loadRecipes();
        renderRecipeList();
      },
    });
    return;
  }

  if (!listedRecipes().length) {
    // Geteilter Renderer (utils/empty-state.js): erzwingt Reihenfolge und
    // ARIA-Rolle. Vorher fehlte hier als einzigem Küchen-Leerzustand das Icon.
    mountEmptyState(list, emptyListOptions());
    return;
  }

  const visible = filteredRecipes();
  // „DIESE WOCHE GEPLANT" UNTERSCHEIDET NUR, WENN NICHT ALLE ES SIND (R24,
  // Critique G3-Rezepte-P3-1): im Seed standen 6 von 6 Zeilen damit da - eine
  // Angabe in jeder Zeile sagt nichts. Gemessen an der ganzen Sammlung, nicht
  // an der Suche: ein Treffer verliert sein Wort nicht, weil er allein steht.
  const allPlanned = listedRecipes().every((r) => state.plannedRecipeIds.has(r.id));
  if (!visible.length) {
    // Geteilter Renderer, Variante 'no-results' (role="status", sekundärer CTA).
    // Vorher war das hier ein nacktes <p class="recipes-search-empty"> - die eine
    // Stelle im Modul, die den erzwingenden Baustein umging, während die
    // Schwester im Vorrat im identischen Zustand Icon, Überschrift, den
    // Suchbegriff und einen Zurücksetzen-Pfad lieferte (Critique 2026-07-30).
    // Seit R19 der EINE Leerzustand einer leeren Suche (mountSearchEmpty).
    mountSearchEmpty(list, {
      query: state.query,
      onReset: () => {
        state.query = '';
        // clear() versteckt zugleich den Leeren-Knopf; ein blankes
        // `value = ''` ließe ihn über dem leeren Feld stehen.
        recipesMod._search?.clear();
        renderRecipeList();
        recipesMod._search?.input.focus();
      },
    });
    return;
  }

  // Eine Zeilenliste, keine Kacheln: das Kartenraster war der letzte Tab mit
  // eigener Zeilen-Grammatik (20px Radius, 408px Höhe, drei CTA-Grundlinien,
  // 48px Bodenversatz in derselben Rasterzeile). Als Zeile teilt es Fläche,
  // Trennlinie, Textspalte und Bedienzone mit Einkauf und Vorrat.
  const rows = document.createElement('ul');
  rows.className = 'row-carrier';

  for (const recipe of visible) {
    // Mirror-Rezepte sind read-only (der Provider bleibt Quelle der Wahrheit); steuert
    // weiter unten sowohl die Zeilenaktionen als auch das Aufklapp-Detail.
    const isMirrored = recipe.source !== 'native';
    const ro = readOnly();
    const ingredients = recipe.ingredients ?? [];
    // Bei `read` hat JEDE Zeile ein Detail: dort stehen dann immer die
    // Mahlzeiten (fillRecipeDetail), und der Weg „ohne Detail direkt ins
    // Formular" ist zu - die Zeile waere sonst ein Knopf, der nichts tut.
    const hasDetail = ro || Boolean(ingredients.length || recipe.notes || recipe.recipe_url);

    const li = document.createElement('li');
    li.className = 'recipe-row-item';
    li.dataset.id = String(recipe.id);
    // Liste + Detail: die Zeile ist auswaehlbar, ihr Hauptknopf traegt den Fokus
    // der Pfeiltasten (utils/master-detail.js).
    li.dataset.mdId = String(recipe.id);

    const row = document.createElement('div');
    row.className = 'list-row recipe-row';

    // Kanonisches Accordion-Muster: Überschrift umschließt den Button. Die
    // Überschrift trägt die Dokumentstruktur, der Button den Zustand - vorher
    // war die ganze Karte ein role="button" MIT Buttons darin, was für
    // Hilfsmittel ein verschachteltes Bedienelement ist.
    const heading = document.createElement('h2');
    heading.className = 'list-row__main recipe-row__heading';

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'list-row__main--interactive recipe-row__toggle';
    toggle.dataset.action = 'open-detail';
    toggle.dataset.id = String(recipe.id);
    toggle.dataset.mdFocus = "";

    // Herkunft ist Teil der Identität der Zeile, nicht erst ein Detail: wer
    // durch eine gemischte Liste scrollt, muss vor dem Aufklappen sehen können,
    // welche Rezepte gespiegelt (und schreibgeschützt) sind, nicht erst
    // danach.
    if (rowShowsThumb(recipe)) toggle.appendChild(recipeThumb(recipe));

    const name = document.createElement('span');
    name.className = 'list-row__name';
    name.textContent = recipe.title;
    toggle.appendChild(name);

    if (isMirrored) {
      // Eigener, unsichtbarer Slot statt das Badge selbst als Flex-Item zu
      // verwenden: unter der Container-Query unten braucht das Badge eine
      // erzwungene eigene Zeile (wie die Zutatenzahl), aber ein `flex-basis:
      // 100%` DIREKT am Badge würde die Pille selbst auf volle Zeilenbreite
      // dehnen (sie trägt einen sichtbaren Hintergrund, anders als der reine
      // Text der Zutatenzahl). Der Slot dehnt sich, die Pille darin bleibt
      // ihrer Inhaltsbreite treu.
      const badgeSlot = document.createElement('span');
      badgeSlot.className = 'recipe-row__badge-slot';
      badgeSlot.appendChild(sourceBadge(recipe));
      toggle.appendChild(badgeSlot);
    }

    // Die Zutatenzahl ersetzt das frühere „+N": dort stand ein <li> mit
    // cursor: pointer, ohne role, ohne tabindex, ohne aria-expanded, dessen
    // Klick nachweislich nichts tat (Kartenhöhe 408 → 408px an sechs Karten
    // gemessen, Critique 2026-07-30). Jetzt ist die Zahl die Beschriftung
    // dessen, was das Aufklappen zeigt.
    //
    // IMMER gerendert, auch bei 0: die Mindestbreite von .list-row__meta
    // (15ch, siehe recipes.css) hält alles davor - das Mealie/Tandoor-Badge -
    // an derselben Stelle. Fehlte das Element ganz, würde der Name per
    // flex-grow den freiwerdenden Platz schlucken und das Badge nach rechts
    // schieben, sobald ein Rezept ganz ohne Zutaten in der Liste steht.
    const meta = document.createElement('span');
    meta.className = 'list-row__meta';
    meta.textContent = t('meals.ingredientCount', { count: ingredients.length });
    // Zutatenzahl und „Diese Woche geplant" teilen sich einen Slot: breit
    // nimmt er per `display: contents` nicht am Layout teil, schmal wird er
    // die zweite Zeile unter dem Namen - BEIDE Angaben darin, statt dass die
    // zweite allein neben dem Namen haengen bleibt (recipes.css).
    const sub = document.createElement('span');
    sub.className = 'recipe-row__sub';
    sub.appendChild(meta);

    // Zweite Meta-Angabe, getrennt ueber den Mittelpunkt des +-Kombinators
    // (Hausform, Vorrat): neutraler Sekundaertext, keine Flaeche - der
    // Zustand ist eine Meldung, keine Identitaet (Skalen-Regel).
    if (state.plannedRecipeIds.has(recipe.id) && !allPlanned) {
      const planned = document.createElement('span');
      planned.className = 'recipe-row__planned';
      planned.textContent = t('recipes.plannedThisWeek');
      sub.appendChild(planned);
    }
    toggle.appendChild(sub);

    if (hasDetail) {
      // Die Zeile oeffnet das Rezept. KEIN Chevron (R21, D10 Zeilen-Endzone):
      // ein Wegweiser steht nur an reiner Navigation (Bereiche der Gesundheit,
      // Einstellungen); eine Zeile, die ein Objekt oeffnet UND einen
      // Mehr-Knopf traegt, zeigt keinen - der Chevron stand 12px versetzt
      // neben dem Mehr-Knopf und war die einzige Zeile dieser Art.
      toggle.setAttribute('aria-haspopup', 'dialog');
    } else if (!isMirrored) {
      // Ohne Detail kein Versprechen: kein Chevron, kein aria-expanded. Der
      // Button öffnet dann direkt das Bearbeiten-Formular.
      toggle.dataset.action = 'edit';
    } else {
      // Gespiegelt UND ohne Detail (kein Slug-Link, keine Zutaten, keine
      // Notiz - selten, aber möglich, wenn Mealies /users/self keinen
      // groupSlug liefert): weder aufklappbar noch bearbeitbar. Der Button
      // bliebe sonst interaktiv aussehend, ohne dass ein Klick etwas täte -
      // oder schlimmer, er würde über den generischen edit-Handler ein
      // Bearbeitungsformular öffnen, dessen Speichern serverseitig ohnehin
      // mit 403 abgewiesen wird (provider_account_id-Guard, routes/recipes.js).
      delete toggle.dataset.action;
      toggle.classList.remove('list-row__main--interactive');
      toggle.tabIndex = -1;
      // Nur unter der Schwelle stumm: in der Spalte zeigt auch dieses Rezept
      // sein Detail rechts, also ist die Zeile dort ein Knopf wie jede andere
      // (syncRowMode).
      toggle.dataset.narrowInert = "";
    }

    heading.appendChild(toggle);
    row.appendChild(heading);

    // Mirror-Rezepte sind read-only (der Provider bleibt Quelle der Wahrheit) - Edit
    // und Delete entfallen, Duplizieren bleibt: das legt eine eigenständige,
    // frei bearbeitbare Kopie an (duplicateRecipe() postet immer als natives
    // Rezept, unabhängig von der Quelle des Originals).
    // Bei `read` bleibt keine: alle drei schreiben (Duplizieren legt ein
    // Rezept an). Die Bedienzone entfaellt dann samt Ueberlaufmenue.
    const ROW_ACTIONS = ro ? [] : [
      !isMirrored && { action: 'edit',      icon: 'pencil',  label: t('common.edit') },
      { action: 'duplicate', icon: 'copy',    label: t('recipes.duplicate') },
      !isMirrored && { action: 'delete',    icon: 'trash-2', label: t('common.delete'), danger: true },
    ].filter(Boolean);

    const actions = document.createElement('div');
    actions.className = 'list-row__actions';

    // DIE ZEILE TRAEGT NUR DEN MEHR-KNOPF, AUF JEDER BREITE (R21, Critique
    // 2026-10-21, Zeilen-Endzone D10). Ab 30rem standen hier Stift,
    // Duplizieren und ein dauerhaft sichtbarer Papierkorb nebeneinander - bei
    // 1920px drei Icons je Zeile, der Titel ~130px gekuerzt, und die
    // Detailspalte daneben bot dieselben drei noch einmal. Die Zeile oeffnet das
    // Rezept (Leseblatt bzw. Detailspalte), Bearbeiten steht dort; was die Zeile
    // selbst anbietet, liegt im Ueberlaufmenue, Loeschen als letzter, roter
    // Eintrag (R18, `danger: true`). Die frueheren Inline-Knoepfe baute
    // `document.createElement` - darum sah row-danger-visible sie nicht
    // (test-control-dialect.js, `domRowActions`).
    const more = document.createElement('div');
    more.className = 'recipe-row__more';
    more.insertAdjacentHTML('beforeend', popoverMenuHtml({
      id: `recipe-menu-${recipe.id}`,
      label: t('common.moreActions'),
      triggerClass: 'row-action',
      items: ROW_ACTIONS.map((a) => ({ ...a, id: recipe.id })),
    }));
    actions.appendChild(more);

    if (ROW_ACTIONS.length) row.appendChild(actions);
    li.appendChild(row);

    rows.appendChild(li);
  }

  list.appendChild(rows);

  if (window.lucide) window.lucide.createIcons({ el: list });
}
