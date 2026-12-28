/**
 * Part of the recipes page; the entry and the order of the layers: recipes/index.ts.
 */

import { t } from '/i18n.js';
import { mountMasterDetail, detailPaneHeaderEl } from '/utils/master-detail.ts';
import { detailFooterEl, withPrimaryEdit, closeDetailView, openDetailView } from '/components/detail-view/index.ts';
import { beginModalOpen } from '/components/modal/index.ts';
import { syncRowMode } from './list.ts';
import { state, recipesMod, recipesHooks } from '../state.ts';
import { readOnly } from '../access.ts';
import { openRecipeModal } from '../dialogs/recipe-form.ts';
import { duplicateRecipe, removeRecipe } from '../recipe-actions.ts';
import { fillRecipeDetail } from './detail.ts';
import type { Recipe } from '../types.ts';

/* LISTE + DETAIL (Breitenregel, Regime 2 - DESIGN.md)
 *
 * Ab 65rem Modulflaeche steht links die Liste, rechts das ausgewaehlte Rezept
 * mit eigenem Kopf (Titel, Bearbeiten, Duplizieren, Loeschen) und dem
 * Aufklapper-Inhalt darunter - wie Notizen und Erinnerungen auf dem Mac.
 * Darunter bleibt alles, wie es war: die Zeile klappt auf, und ein Rezept
 * ohne Detail oeffnet das Formular.
 *
 * DER PARAMETER IST `open` (Standard des Bausteins, hier ausdruecklich).
 * `/recipes?open=<id>` ist der Deep-Link, den die Essenskarten schon setzen
 * (#936). Die Auswahl schreibt
 * dieselbe Schreibweise, damit ein Rezept genau EINE Adresse hat - ein
 * zweiter Parameter hiesse zwei Adressen fuer dieselbe Sache und einen Link
 * aus dem Essensplan, der rechts nichts auswaehlt.
 */
export function mountRecipeDetail(root: HTMLElement, signal?: AbortSignal | null) {
  const md = mountMasterDetail({
    root,
    param: 'open',
    signal,
    renderDetail: (id, body) => renderRecipePane(id, body),
    openNarrow: (id, trigger) => openRecipeNarrow(id, trigger),
    // Unter der Schwelle loest recipesHooks.openRecipeFromQuery() den Link ein, NACH dem
    // Listenbau - beim Einhaengen sind die Rezepte noch nicht geladen.
    deepLinkNarrow: false,
    // Darunter oeffnet die Zeile ein LESEBLATT (R19, "Zeilentipp oeffnet"):
    // vorher klappte sie in der Liste auf, als einziges Modul neben Aufgaben,
    // Kontakten und Inventar, die ihr Element oeffnen.
    narrow: 'sheet',
    // Und bei Zurueck/Vor auf `?open=` (Eintraege aus der Spalte, Fenster
    // inzwischen schmal) dieselbe Einloesung (Codex an #1477).
    onNarrowSync: () => recipesHooks.openRecipeFromQuery!(),
    // Die Auswahl endet: eine wartende Zuordnung geht nicht mehr auf (#1997).
    onDeselect: endPaneWish,
  });
  // Der Moduswechsel (Fenster, Seitenleiste) aendert, was der Hauptknopf der
  // Zeile IST: Aufklapper darunter, Auswahl in der Spalte. Seine ARIA-Angaben
  // ziehen hier nach; die Geometrie entscheidet das CSS.
  if (typeof ResizeObserver === 'function') {
    let last = md.isSplit();
    const ro = new ResizeObserver(() => {
      const now = md.isSplit();
      if (now === last) return;
      last = now;
      syncRowMode();
    });
    ro.observe(root);
    signal?.addEventListener('abort', () => ro.disconnect(), { once: true });
  }
  return md;
}

/**
 * Die Auswahl eines Rezepts ist zu Ende (Esc, Zurueck ohne `?open=`, Suche oder
 * Loeschen nehmen die Zeile weg, unter der Schwelle geht das Leseblatt zu): was
 * noch auf eine Antwort wartet, um fuer dieses Rezept aufzugehen, geht nicht
 * mehr auf (#1997, Review an #3390). Das naechste Rezept in der Spalte ist
 * danach wieder ein anderes.
 */
function endPaneWish() {
  beginModalOpen();
  recipesMod._paneId = null;
}

/**
 * Das ausgewaehlte Rezept in der Detailspalte. `false` heisst: diese ID gibt es
 * (nicht mehr) - der Baustein faellt dann auf den Leerzustand zurueck.
 */
export function renderRecipePane(id: string | number, body: HTMLElement) {
  const recipe = state.recipes.find((r) => String(r.id) === String(id));
  if (!recipe) return false;
  // EIN ANDERES REZEPT IN DER SPALTE beendet, was noch auf eine Antwort
  // wartet, um aufzugehen (#1997). Die Auswahl schreibt `?open=` per
  // push/replaceState am Router vorbei (utils/master-detail.ts), und das sieht
  // der Oeffnungswunsch nicht; der alte Token verglich die Adresse mit
  // (Lehre Budget 2b, writeTabToUrl). Dasselbe Rezept neu gezeichnet bleibt
  // ein Wunsch. Das ENDE der Auswahl beendet ihn ebenso: endPaneWish() am
  // Haken des Bausteins (onDeselect) und am Schliessen des Leseblatts
  // (openRecipeSheet, onClose). Sonst beendet ein Dialog, der zugeht, keinen
  // Wunsch.
  if (recipesMod._paneId !== String(id)) beginModalOpen();
  recipesMod._paneId = String(id);
  // Bei `read` gibt es keinen Fuss: alle drei Knoepfe schreiben.
  // BEARBEITEN IST DER PRIMAERKNOPF AM ENDE DES FUSSES (R19, withPrimaryEdit) -
  // wie in jeder anderen Detailspalte; vorher stand es umrandet im Kopf.
  const footer = readOnly() ? null : detailFooterEl(recipeActions(recipe, {
    // In der Spalte bearbeiten, nicht in einem Fenster darueber (R19).
    edit: { id: 'recipes-detail-edit', dock: true, onClick: () => openRecipeModal('edit', recipe) },
    duplicate: () => duplicateRecipe(recipe),
    remove: () => removeRecipe(recipe),
  }));
  if (footer) footer.className = 'detail-view__footer split-view__detail-footer';

  const detail = document.createElement('div');
  detail.className = 'recipe-detail recipe-detail--pane';
  fillRecipeDetail(detail, recipe);
  body.replaceChildren(...[detailPaneHeaderEl({ title: recipe.title }), detail, footer].filter(Boolean) as HTMLElement[]);
  return undefined;
}

/**
 * Die Aktionen eines Rezepts im Fuss von Leseblatt und Detailspalte: Loeschen
 * am Anfang, Duplizieren im Mehr-Menue (R24), Bearbeiten als Primaerknopf
 * am Ende (withPrimaryEdit). Ein gespiegeltes Rezept ist schreibgeschuetzt:
 * nur Duplizieren (legt eine eigene Kopie an).
 */
function recipeActions(recipe: Recipe, { edit, duplicate, remove }: {
  edit: { id: string; dock?: boolean; onClick: () => unknown };
  duplicate: () => unknown;
  remove: () => unknown;
}) {
  const isMirrored = recipe.source !== 'native';
  return withPrimaryEdit([
    !isMirrored && {
      id: 'recipe-detail-delete', label: t('common.delete'), icon: 'trash-2',
      variant: 'danger-outline', align: 'start', onClick: remove,
    },
    { id: 'recipe-detail-duplicate', label: t('recipes.duplicate'), icon: 'copy', more: true, onClick: duplicate },
  ], isMirrored ? null : { label: t('common.edit'), ...edit });
}

/**
 * Das Rezept als LESEBLATT unter der Schwelle (R19, Critique 2026-10-16:
 * "Zeilentipp hat vier Bedeutungen"). Derselbe Inhalt wie die Detailspalte
 * (fillRecipeDetail), dasselbe Blatt wie Kontakte und Inventar
 * (openDetailView), Bearbeiten unten als Hauptaktion. Die Knoepfe IM Detail
 * (Einplanen, Einkauf, Vorrat zuordnen) laufen ueber dieselbe Tabelle wie in
 * der Liste (SPLIT_ACTIONS) samt Nur-lesen-Riegel.
 */
export function openRecipeSheet(recipe: Recipe) {
  const detail = document.createElement('div');
  detail.className = 'recipe-detail recipe-detail--sheet';
  fillRecipeDetail(detail, recipe);
  detail.addEventListener('click', (e) => recipesHooks.onSplitClick!(e, detail));
  // Erst das Blatt schliessen, dann das naechste Fenster: das geteilte Modal
  // kennt kein Stapeln (closeDetailView).
  const leave = (next: () => unknown) => async ({ close }: { close?: typeof closeDetailView } = {}) => {
    await (close ?? closeDetailView)({ force: true });
    next();
  };
  openDetailView({
    title: recipe.title,
    key: `recipe:${recipe.id}`,
    sections: [{ node: detail }],
    // Das Blatt IST unter der Schwelle die Auswahl: geht es zu (X, Esc,
    // Wischen, ein Dialog an seiner Stelle), endet sie - ob es ein Deep-Link
    // oder ein Zeilentipp geoeffnet hat. Eine wartende Zuordnung geht dann
    // nicht mehr auf (#1997).
    onClose: endPaneWish,
    actions: readOnly() ? [] : recipeActions(recipe, {
      edit: { id: 'recipe-sheet-edit', onClick: leave(() => openRecipeModal('edit', recipe)) },
      duplicate: leave(() => duplicateRecipe(recipe)),
      remove: leave(() => removeRecipe(recipe)),
    }),
  });
}

/**
 * Unter der Schwelle: das Leseblatt, wenn es ein Detail gibt, sonst das
 * Formular - ein gespiegeltes Rezept ohne Detail tut nichts (siehe
 * buildRecipeList).
 */
export function openRecipeNarrow(id: string | number | undefined, trigger?: HTMLElement | null) {
  const btn = trigger
    ?? recipesMod._container?.querySelector<HTMLElement>(`.recipe-row__toggle[data-id="${CSS.escape(String(id))}"]`);
  if (!btn) return;
  const recipe = state.recipes.find((r) => String(r.id) === String(id));
  if (!recipe) return;
  if (btn.dataset.action === 'open-detail') {
    openRecipeSheet(recipe);
    return;
  }
  if (btn.dataset.action === 'edit') openRecipeModal('edit', recipe);
}
