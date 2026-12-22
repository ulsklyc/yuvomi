/**
 * Modul: Rezept-Vorschaubild
 * Zweck: Das Bild eines Provider-Rezepts (Mealie, Tandoor) als Element, mit
 *        Platzhalter, wo es keins gibt (#1059).
 * Abhaengigkeiten: utils/html.ts
 *
 * Steht hier und nicht in recipes.js, weil DREI Flaechen dasselbe Bild zeigen:
 * die Rezeptliste, der Essensplaner und die Kachel "Mahlzeiten heute". Der
 * Planer und die Kachel kamen als zweite und dritte dazu (#1059 Schritt 1); eine
 * Kopie je Flaeche haette drei Orte erzeugt, an denen der Ruecksturz auf den
 * Platzhalter einzeln richtig sein muss.
 *
 * ZWEI BILDQUELLEN, EINE REIHENFOLGE (#1059 Schritt 2). Ein Rezept kann ein
 * selbst hochgeladenes Bild haben (`hasOwnImage`, Route `/recipes/:id/image`)
 * und/oder eines beim Provider (`hasImage`, Proxy-Route). DAS EIGENE GEWINNT:
 * wer eines hochlaedt, hat sich fuer genau dieses entschieden - beim
 * gespiegelten Rezept ist das eine bewusste Korrektur des Providerbildes, sonst
 * ist es die einzige Quelle. Beide fallen auf denselben Platzhalter zurueck.
 *
 * ZWEI FAELLE, DIE BEIDE VORKOMMEN:
 *
 * 1. KEIN BILD BEIM PROVIDER (`hasImage` falsch, aus dem letzten Sync). Dann
 *    sofort der Platzhalter und KEIN Request - der endete nur in einem 404, und
 *    Mealie schreibt fuer jeden davon eine Fehlerzeile in sein eigenes Log
 *    (mealie-recipes/mealie#4804). Ein Planer mit 28 bildlosen Zellen erzeugte
 *    sonst 28 fremde Logzeilen je Wochenwechsel.
 * 2. BILD WEG SEIT DEM LETZTEN SYNC. Der Request laeuft, kommt aber leer
 *    zurueck; ohne `onerror` staende das kaputte Bild-Icon des Browsers in der
 *    Zelle, bis der naechste Sync die Spalte richtigstellt. Deshalb faellt auch
 *    dieser Fall auf denselben Platzhalter.
 */

import { esc } from '/utils/html.ts';

type ThumbImageFlags = {
  hasImage?: boolean | number | null;
  hasOwnImage?: boolean | number | null;
  imageVersion?: string | number | null;
};
type RecipeThumbOptions = ThumbImageFlags & {
  recipeId: number | string | null | undefined;
  className: string;
  iconClass?: string;
};
type RecipeHeroOptions = {
  recipeId: number | string | null | undefined;
  hasOwnImage?: boolean | number | null;
  className?: string;
};

/**
 * @param opts
 * @param opts.recipeId  ID des Rezepts (nicht der Mahlzeit).
 * @param opts.hasImage  `provider_has_image` aus dem letzten Sync.
 * @param opts.className Klasse des Rahmens; die Flaeche bringt ihre
 *   eigene Groesse mit. `<klasse>--placeholder` markiert den Platzhalter,
 *   `<klasse>-img` das Bild - dieselbe Form wie die Rezeptliste sie schon hatte.
 * @param [opts.iconClass] Groessenklasse des Platzhalter-Symbols.
 * @returns
 */
/**
 * Die Bild-URL eines Rezepts - eigenes zuerst, sonst das des Providers.
 *
 * `imageVersion` (#2048) ist `provider_updated_at` aus dem letzten Sync. Mit ihr
 * darf der Browser das Providerbild behalten (routes/recipes.js): ein neues
 * Bild beim Provider bringt mit dem naechsten Sync eine neue Version und damit
 * eine neue Adresse. Ohne sie fragt er jedes Mal nach.
 */
function bildUrl(recipeId: number | string | null | undefined, { hasImage, hasOwnImage, imageVersion }: ThumbImageFlags): string | null {
  if (!recipeId) return null;
  if (hasOwnImage) return `/api/v1/recipes/${Number(recipeId)}/image`;
  if (hasImage) {
    const v = imageVersion ? `?v=${encodeURIComponent(imageVersion)}` : '';
    return `/api/v1/recipes/${Number(recipeId)}/provider-thumbnail${v}`;
  }
  return null;
}

export function recipeThumbEl({ recipeId, hasImage, hasOwnImage, imageVersion, className, iconClass = 'icon-sm' }: RecipeThumbOptions): HTMLElement {
  const slot = document.createElement('span');
  slot.className = className;

  const placeholder = () => {
    slot.classList.add(`${className}--placeholder`);
    slot.insertAdjacentHTML('beforeend', `<i data-lucide="utensils" class="${iconClass}" aria-hidden="true"></i>`);
  };

  const url = bildUrl(recipeId, { hasImage, hasOwnImage, imageVersion });
  if (!url) {
    placeholder();
    return slot;
  }

  const img = document.createElement('img');
  img.className = `${className}-img`;
  // `loading` VOR `src` (#2048). Mit `src` startet der Browser den Abruf; Safari
  // und Firefox entscheiden in diesem Moment, ob er faul ist, und ein spaeter
  // gesetztes `lazy` holt ihn nicht mehr zurueck. In dieser Reihenfolge laedt
  // die Liste nur die Bilder in Sichtweite statt aller 500 auf einmal.
  img.loading = 'lazy';
  img.decoding = 'async';
  // Leeres alt: das Bild wiederholt den Titel, der daneben steht. Ein alt-Text
  // waere hier eine zweite Ansage derselben Sache.
  img.alt = '';
  img.src = url;
  img.addEventListener('error', () => {
    img.remove();
    placeholder();
    if (window.lucide) window.lucide.createIcons({ el: slot });
  }, { once: true });
  slot.appendChild(img);
  return slot;
}

/**
 * Das Kopfbild eines Rezepts im Detail - oder `null`, wenn es kein eigenes gibt.
 *
 * KEIN PLATZHALTER (Critique 2026-10-05, R16). In der Liste haelt der
 * Platzhalter die Zeilen buendig; im Detail waere er ein grauer 3:2-Block ueber
 * den Zutaten, der nichts zeigt. Ohne Bild gibt es das Element deshalb gar
 * nicht, und ein Bild, das beim Laden scheitert, nimmt seinen Rahmen mit.
 *
 * NUR DAS EIGENE BILD. Die Provider-Route liefert ein Vorschaubild (klein
 * gerechnet); auf Detailbreite gezogen waere es unscharf. Das selbst
 * hochgeladene kommt in der Groesse, in der es gespeichert wurde.
 *
 * @param opts
 * @param opts.recipeId
 * @param opts.hasOwnImage
 * @param [opts.className]  Klasse des Rahmens; das Bild traegt `<klasse>-img`.
 * @returns
 */
export function recipeHeroEl({ recipeId, hasOwnImage, className = 'recipe-detail__hero' }: RecipeHeroOptions): HTMLElement | null {
  if (!recipeId || !hasOwnImage) return null;
  const frame = document.createElement('div');
  frame.className = className;
  const img = document.createElement('img');
  img.className = `${className}-img`;
  // `loading` und `decoding` vor `src`, wie in recipeThumbEl() (#2048).
  img.loading = 'lazy';
  img.decoding = 'async';
  img.alt = '';
  img.src = `/api/v1/recipes/${Number(recipeId)}/image`;
  // Seit R20 ohne Ersatz (das Band aus R18 ist weg): der Rahmen geht mit.
  img.addEventListener('error', () => frame.remove(), { once: true });
  frame.appendChild(img);
  return frame;
}

/**
 * Dieselbe Vorschau als HTML-Schnipsel, fuer Flaechen, die ihre Karten als
 * String bauen (Planer, Uebersichtskachel).
 *
 * WARUM ZWEI FORMEN UND NICHT EINE. Der Ruecksturz aus Fall 2 haengt an einem
 * `error`-Listener, und den kann ein String nicht mitbringen: ein `onerror="..."`
 * im Markup waere ein Inline-Handler und damit von der CSP dieser App verboten.
 * Wer diese Form benutzt, ruft nach dem Einfuegen `wireRecipeThumbs(root)` -
 * genau so, wie die Karten daneben ihre `data-action`-Knoepfe verdrahten.
 */
export function recipeThumbHtml({ recipeId, hasImage, hasOwnImage, imageVersion, className, iconClass = 'icon-sm' }: RecipeThumbOptions): string {
  const url = bildUrl(recipeId, { hasImage, hasOwnImage, imageVersion });
  if (!url) {
    return `<span class="${className} ${className}--placeholder"><i data-lucide="utensils" class="${iconClass}" aria-hidden="true"></i></span>`;
  }
  return `<span class="${className}"><img class="${className}-img" loading="lazy" decoding="async" src="${esc(url)}" alt="" data-recipe-thumb="${esc(className)}" data-thumb-icon="${esc(iconClass)}"></span>`;
}

/**
 * Haengt den Platzhalter-Ruecksturz an jedes Bild aus recipeThumbHtml() unter
 * `root`. Mehrfach aufrufbar: ein bereits verdrahtetes Bild traegt kein
 * `data-recipe-thumb` mehr.
 */
export function wireRecipeThumbs(root: ParentNode | null | undefined): void {
  for (const img of root?.querySelectorAll?.<HTMLImageElement>('img[data-recipe-thumb]') ?? []) {
    const className = img.dataset.recipeThumb;
    const iconClass = img.dataset.thumbIcon || 'icon-sm';
    delete img.dataset.recipeThumb;
    delete img.dataset.thumbIcon;

    const fallback = () => {
      const slot = img.parentElement;
      img.remove();
      if (!slot) return;
      slot.classList.add(`${className}--placeholder`);
      slot.insertAdjacentHTML('beforeend', `<i data-lucide="utensils" class="${iconClass}" aria-hidden="true"></i>`);
      if (window.lucide) window.lucide.createIcons({ el: slot });
    };

    // DER LISTENER ALLEIN REICHT NICHT. Das Markup steht schon im Dokument,
    // wenn diese Funktion laeuft - der Browser hat den Request also bereits
    // gestartet, und bei einer Antwort aus dem Cache oder einem schnellen 404
    // ist das `error`-Ereignis durch, bevor hier jemand zuhoert. Ein fertiges
    // Bild ohne Masse (`complete` mit `naturalWidth === 0`) IST dieser Fall.
    if (img.complete && img.naturalWidth === 0) { fallback(); continue; }
    img.addEventListener('error', fallback, { once: true });
  }
}
