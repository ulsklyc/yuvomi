/**
 * Part of the pantry page; the entry and the order of the layers: pantry/index.ts.
 */

import { t } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.js';
import { readRowHintEl } from '/utils/read-row.js';
import { mayTransferPantryToShopping } from '/utils/kitchen-transfer.js';
import { durationToken, easingToken } from '/utils/ux.js';
import { pantryUnitStep } from '/shared/pantry-units.js';
import { pantryStockStatus } from '/utils/pantry-status.js';
import { state } from '../state.ts';
import { quantityText, expiryBadge, stockBadge } from '../format.ts';
import { productStock, placeFilterId, productKeyOf, batchesByProduct, productTotal, productTotalText, placeText } from '../products.ts';
import { readOnly } from '../common.ts';
import type { PantryItem, PantryRowOptions, PantryBadge, PantryStock } from '../types.ts';

/**
 * How a batch row is drawn, from the state alone, so a row rebuilt after a step
 * (refreshRowQuantity) reads like the one it replaces. `batch`: the row stands
 * under its product (several batches, no filter or "Running low", which both
 * list products). `byDate`: all batches of the product share one place, which
 * the product row already names; the batch is then titled by its best-before
 * date, otherwise by its place. `total`: the product's total, when it has
 * several batches. `stock`: the product's low and out, only when the row
 * stands for the product (its only batch); a batch of a product with several
 * carries no "Running low" and no cart, those are on the product row.
 * `byProduct` and `stock` are passed in by a list render, which builds them
 * once (as productEl() gets `product.stock`); a single row rebuilt after a
 * step builds them itself.
 */
export function rowOptions(item: PantryItem, byProduct: Map<string, PantryItem[]> = batchesByProduct(), stock: Map<string, PantryStock> = productStock()): PantryRowOptions {
  const siblings = byProduct.get(productKeyOf(item)) ?? [item];
  const several = siblings.length > 1;
  const batch = several && (state.filter === 'all' || state.filter === 'low');
  return {
    batch,
    byDate: batch && new Set(siblings.map((b) => b.location_id ?? 'none')).size === 1,
    total: several ? productTotal(siblings) : null,
    stock: several ? null : (stock.get(productKeyOf(item)) ?? pantryStockStatus(item.quantity, item.min_quantity)) as PantryStock,
  };
}

/** The title of a batch under its product: its date when the place is the same for all. */
function batchTitle(item: PantryItem, opts: PantryRowOptions) {
  if (!opts.byDate) return placeText(item);
  return item.expires_on
    ? t('pantry.bestBefore', { date: dateText(item.expires_on) })
    : t('pantry.noBestBefore');
}

/** Eine Vorratszeile (eine Charge). */
/**
 * MHD, Ort und Summe als EIN Knoten (`.pantry-row__where`), der Mittelpunkt
 * davor als eigener: rueckt die Haelfte auf einer schmalen Zeile in eine eigene
 * Zeile, blendet CSS ihn aus (`.pantry-row__lead-sep`), statt dass die Zeile
 * mit „· MHD" beginnt. Jeder Teil traegt sein „ · " vorn im Text; beim ersten
 * wandert es in den eigenen Knoten.
 */
export function whereEl(parts: HTMLElement[]) {
  const where = document.createElement('span');
  where.className = 'pantry-row__where';
  const [first] = parts;
  const carrier = first.querySelector?.('[aria-hidden="true"]') ?? first;
  if (carrier.textContent.startsWith(' · ')) {
    carrier.textContent = carrier.textContent.slice(3);
    const sep = document.createElement('span');
    sep.className = 'pantry-row__lead-sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = ' · ';
    where.append(sep, ...parts);
  } else {
    where.append(...parts);
  }
  return where;
}

/**
 * Der Schein an der Menge nach einem Stepper-Schritt (R24, G3-Vorrat-P3-1) -
 * im Handler per Web Animations ausgeloest, nie ueber eine Zustandsklasse: ein
 * Neuzeichnen spielte sie sonst an unberuehrten Zeilen (test:motion R18).
 * Unter reduzierter Bewegung und im verborgenen Tab nichts.
 */
export function acknowledgeQuantity(el: Element | null) {
  if (!el || typeof el.animate !== 'function') return;
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
  const tint = getComputedStyle(el).getPropertyValue('--pantry-step-tint').trim();
  if (!tint) return;
  el.animate([{ backgroundColor: tint }, { backgroundColor: 'transparent' }], {
    duration: durationToken('--duration-2xl', 400),
    easing: easingToken('--ease-in-out', 'ease-in-out'),
  });
}

/** Die Status-Etiketten einer Zeile als EIN Knoten (Metazeile, R24). */
function badgesEl(badges: PantryBadge[]) {
  const wrap = document.createElement('span');
  wrap.className = 'pantry-row__badges';
  for (const badge of badges) {
    const el = document.createElement('span');
    el.className = `pantry-badge pantry-badge--${badge.tone}`;
    el.textContent = badge.text;
    wrap.appendChild(el);
  }
  return wrap;
}

export function rowEl(item: PantryItem, opts: PantryRowOptions = rowOptions(item)) {
  const stock = opts.stock ?? null;
  const place = placeText(item);
  // Under its product a batch is told apart by its place; the controls name
  // both, or "Increase: Milk" would be said for every batch alike.
  const controlName = opts.batch ? `${item.name}, ${batchTitle(item, opts)}` : item.name;

  // DIE ZEILE LAESST SICH WEGWISCHEN (R16 Schritt 2b, Kuechenregel in
  // DESIGN.md: Loeschen = Wisch mobil + ein fester Ort am Desktop). Der Vorrat
  // war der letzte Kuechen-Reiter ohne die Geste; Loeschen stand nur im
  // Dialogfuss. Das `li` ist die Buehne (`.swipe-row`) mit dem Reveal-Panel am
  // Zeilenende, die Zeile selbst liegt als `div` darin. Nur EINE Seite: am
  // Zeilenanfang gibt es im Vorrat nichts Positives zu erledigen. Stepper und
  // Warenkorb sind Ausnahmezone (wirePantrySwipe, `ignore`) - wer dort tippt
  // und dabei rutscht, loescht nichts.
  const ro = readOnly();
  const wrap = document.createElement('li');
  // `.swipe-row--static`: ohne Geste auch kein Wisch-Chevron (layout.css).
  wrap.className = ro ? 'swipe-row swipe-row--static pantry-swipe' : 'swipe-row pantry-swipe';
  wrap.dataset.swipeId = String(item.id);
  // Nur-lesen: die Buehne bleibt (Zeilenschluessel fuer Neuzeichnen und
  // Auffrischung), das Loeschen-Panel entfaellt - es verspraeche ein DELETE,
  // das im 403 endet (Regel 3 in utils/module-access.js).
  if (!ro) {
    wrap.insertAdjacentHTML('beforeend', `
    <div class="swipe-reveal swipe-reveal--delete swipe-reveal--trailing" aria-hidden="true">
      <i data-lucide="trash-2" class="icon-md"></i>
      <span>${esc(t('common.delete'))}</span>
    </div>`);
  }

  const li = document.createElement('div');
  // Geteilte Zeilen-Grammatik (styles/list-row.css). Ohne --reserve-end: der
  // Warenkorb sitzt nicht mehr an der Zeilenkante, sondern in einem festen Slot
  // am Anfang der Bedienzone (siehe unten).
  li.className = opts.batch ? 'list-row pantry-row pantry-row--batch' : 'list-row pantry-row';
  li.dataset.id = String(item.id);
  li.dataset.productKey = productKeyOf(item);
  // An empty batch reads quieter, also under a product that still has stock.
  if (Number(item.quantity) <= 0) li.classList.add('pantry-row--out');

  // Klickfläche: öffnet das Bearbeiten-Formular. Die Stepper-Buttons daneben
  // sind eigene Stops und dürfen nicht durchschlagen.
  // BEWUSST kein aria-label: es hätte den Namen aus dem Inhalt überschrieben
  // und damit genau die Information verschluckt, die sehende Nutzer auf einen
  // Blick bekommen - „Vor 2 Tagen abgelaufen", „Fast leer", das MHD. Ein
  // Screenreader hörte nur „Bearbeiten: Milch" (Critique P1, WCAG 1.3.1/4.1.2).
  // Stattdessen trägt der Inhalt den Namen, und die Aktion kommt als sr-only
  // Zusatz ans Ende.
  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'list-row__main list-row__main--interactive pantry-row__main';
  // Bei `read` oeffnet derselbe Tipp die Leseansicht (Regel 9) - unter einem
  // eigenen Namen, damit die Positivliste im Handler ihn durchlaesst.
  main.dataset.action = ro ? 'details' : 'edit';

  // DER NAME STEHT ALLEIN IN SEINER ZEILE, der Status in der Metazeile (R24,
  // Critique 2026-10-26 G3-Vorrat-P2-1). Bis R24 stand das Etikett neben dem
  // Namen und sprang mit dessen Laenge: am Desktop frei schwebend (x761 „Fast
  // leer" neben x791 „Noch 2 Tage"), am Telefon mal oben neben dem Namen,
  // mal in einer eigenen Zeile darunter. Jetzt immer an derselben Stelle:
  // nach der Menge, die er einordnet.
  const headline = document.createElement('span');
  headline.className = 'pantry-row__headline';

  const name = document.createElement('span');
  name.className = 'list-row__name';
  if (opts.batch) {
    // The product row above says the name once; a screen reader that lands on
    // the batch still hears whose batch it is.
    const product = document.createElement('span');
    product.className = 'sr-only';
    product.textContent = `${item.name}: `;
    name.append(product, batchTitle(item, opts));
  } else {
    name.textContent = item.name;
  }
  headline.appendChild(name);
  main.appendChild(headline);

  // Meta-Zeile trägt nur, was hier orientiert. Die Kategorie steht bewusst NICHT
  // darin: sie ordnet die Einkaufsliste nach Supermarkt-Gängen, für "was habe
  // ich und wie lange noch" sagt sie nichts - und als dritter Teil kürzte sie
  // das MHD weg ("MHD 24.02.2027 · Ba…"). Sie bleibt im Formular sichtbar.
  // Das MHD steht VOR dem Lagerort: die Zeile ellipsiert am Ende, und bei einem
  // langen Ortsnamen fiel sonst genau das Kerndatum weg - dieselbe Trunkierung,
  // gegen die die Kategorie hier schon gewichen ist (Critique, Riley-Fund).
  // DIE MENGE FÜHRT DIE META-ZEILE, sie steht nicht mehr zwischen den Knöpfen.
  //
  // Bis zum 12.08.2026 sass sie im Stepper und rückte unter 30rem Trägerbreite
  // ÜBER die beiden Knöpfe (`flex-wrap` an .pantry-stepper). Das gab dem Namen
  // die Breite, die er braucht, kostete aber rund 25px Höhe in JEDER Zeile:
  // gemessen 89,4px bei 390x844, die höchste Zeile der App nach dem Budget.
  //
  // Der Umzug kostet KEINEN Pixel Breite. Der umgebrochene Stepper war bereits
  // exakt so breit wie seine Knopfzeile (100px), und ohne den Wert ist er es
  // weiterhin - die Bedienzone bleibt gleich breit, der Name behält seine
  // 168px. Was wegfällt, ist nur die zweite Zeile.
  //
  // UND DER EINKAUF MACHT ES SEIT JEHER SO: `.list-row__meta` trägt dort
  // `item.quantity`. Zwei Tabs derselben Küchenleiste schrieben dieselbe Angabe
  // an zwei Orte.
  //
  // Sie steht VORN, obwohl das MHD dahinter dadurch seitlich wandert, wenn sich
  // die Menge ändert: die Menge ist die Frage, die eine Vorratsliste
  // beantwortet, und die Zeile ellipsiert am Ende. Hinten stünde sie genau
  // dort, wo bei langem Ortsnamen gekappt wird.
  const meta = document.createElement('span');
  meta.className = 'list-row__meta pantry-row__meta';
  const quantity = document.createElement('span');
  quantity.className = 'pantry-row__quantity';
  quantity.textContent = quantityText(item);
  meta.appendChild(quantity);

  // DER STATUS FOLGT DER MENGE (R24): „1 Stück · Fast leer". Die beiden
  // Etiketten bleiben EIN Knoten (Critique 2026-08-13: was zusammen gelesen
  // wird, steht zusammen), den Mittelpunkt davor setzt CSS.
  const badges = [expiryBadge(item), stockBadge(stock)].filter(Boolean) as PantryBadge[];
  if (badges.length) meta.appendChild(badgesEl(badges));

  // MHD, Ort und Summe bilden die zweite Haelfte der Metazeile. Als EIN Knoten,
  // damit sie auf einer schmalen Zeile mit Status gemeinsam in eine eigene
  // Zeile ruecken (pantry.css) - weggelassen wird das MHD dort nicht mehr.
  const whereParts: HTMLElement[] = [];

  /* MHD und Lagerort sind EIGENE Knoten, keine zusammengefügte Zeichenkette.
   *
   * Grund ist die Regel gleich daneben (pantry.css): auf einer schmalen Zeile
   * MIT Warenkorb bleiben 168px statt 220px, und dort passt das MHD nicht mehr.
   * Weggelassen wird es dann, nicht abgeschnitten - ein halbes Datum
   * („MHD 23.12….") ist keine Angabe, sondern sieht aus wie ein Fehler. Damit
   * CSS das entscheiden kann, muss es ein eigenes Element sein.
   *
   * Das Trennzeichen steht IM Knoten, sonst bliebe es beim Weglassen als
   * einsames „·" zurück. */
  // Titled by its date (one place for all batches), the meta line has only the
  // quantity: the date stands in the title, the place in the product row.
  if (item.expires_on && opts.batch && !opts.byDate) {
    // UNDER ITS PRODUCT THE DATE IS WHAT TELLS TWO BATCHES OF ONE PLACE APART,
    // so it may not be dropped on a narrow row like `.pantry-row__expiry` (two
    // "Fridge" rows would be left that differ in nothing). It stands as the
    // bare date, which fits beside cart and stepper at 375px; the words come
    // along for screen readers.
    const date = document.createElement('span');
    date.className = 'pantry-row__date';
    const shown = document.createElement('span');
    shown.setAttribute('aria-hidden', 'true');
    shown.textContent = ` · ${dateText(item.expires_on)}`;
    const spoken = document.createElement('span');
    spoken.className = 'sr-only';
    spoken.textContent = `, ${t('pantry.bestBefore', { date: dateText(item.expires_on) })}`;
    date.append(shown, spoken);
    whereParts.push(date);
  } else if (item.expires_on && !opts.batch) {
    const expiry = document.createElement('span');
    expiry.className = 'pantry-row__expiry';
    expiry.textContent = ` · ${t('pantry.bestBefore', { date: dateText(item.expires_on) })}`;
    whereParts.push(expiry);
  }
  // Seit die Seite nach Produkten statt nach Lagerort gliedert (#1448), traegt
  // jede Zeile ihren Ort selbst - wie vorher nur im gefilterten Modus. Unter
  // ihrem Produkt steht er schon als Name der Zeile, unter einem Ort-Chip im Chip.
  if (!opts.batch && placeFilterId() == null) {
    const placeEl = document.createElement('span');
    placeEl.className = 'pantry-row__place';
    placeEl.textContent = ` · ${place}`;
    whereParts.push(placeEl);
  }
  // In the flat filter list a batch of a product with several batches says the
  // product's total: "1 l" alone does not tell that 3 more are in the cellar.
  if (!opts.batch && opts.total != null) {
    const total = document.createElement('span');
    total.className = 'pantry-row__total';
    total.textContent = ` · ${productTotalText(opts.total, item.unit)}`;
    whereParts.push(total);
  }
  if (whereParts.length) meta.appendChild(whereEl(whereParts));
  main.appendChild(meta);

  // Was der Button tut - nur für Screenreader, am Ende des Namens. Bei `read`
  // waere „Bearbeiten" ein Versprechen, das der Tipp nicht haelt; dort sagt
  // der geteilte Zusatz, dass die Zeile ihre Details zeigt (#1682).
  if (ro) {
    main.appendChild(readRowHintEl());
  } else {
    const action = document.createElement('span');
    action.className = 'sr-only';
    action.textContent = t('common.edit');
    main.appendChild(action);
  }

  // Warenkorb und Stepper bilden EINE Gruppe: als getrennte Flex-Kinder brach
  // nur der Stepper um und der Warenkorb blieb allein oben rechts stehen - der
  // Umbruch sah nach Fehler aus statt nach Absicht. Als Gruppe wandert die
  // ganze Bedienung geschlossen in die zweite Zeile.
  //
  // Die Gruppe steht VOR dem Namen - im DOM wie visuell. Rechts unten sitzt der
  // FAB, und dort lagen zuvor sämtliche „+"-Buttons in seiner Spalte: ein
  // Fehltap öffnete das Anlegen-Formular statt die Menge zu erhöhen (Critique).
  // Nur die CSS-Reihenfolge zu drehen hätte Lese- und Fokusabfolge entkoppelt,
  // deshalb wandert der Knoten selbst. Jeder Button trägt den Artikelnamen im
  // Label, die Tab-Folge bleibt also auch ohne vorangehenden Namen eindeutig.
  const actions = document.createElement('div');
  actions.className = 'list-row__actions';

  // Der Warenkorb sitzt am ANFANG der Bedienzone, nicht an der rechten
  // Zeilenkante.
  //
  // Vorher lag er dort absolut positioniert - und damit genau in der Ecke, die
  // der FAB besetzt: gemessen 87% Überdeckung im Ruhezustand bei 393px, der
  // höchste Einzelwert des Moduls (Critique 2026-07-30). Ein Fehltap dort schickt
  // einen Artikel auf die Einkaufsliste des ganzen Haushalts.
  //
  // Was jetzt in der FAB-Ecke liegt, ist der Stepper-„+". Ein abgefangener Tap
  // dort ändert keine Daten, sondern öffnet das Anlegen-Formular, das man mit Esc
  // schließt. Der Tausch ist bewusst: dieselbe Restüberdeckung, aber auf der
  // harmlosen Aktion statt auf der folgenreichen.
  //
  // Der Slot ist IMMER da, auch ohne Warenkorb. Sonst wäre die Bedienzone in
  // jeder Zeile anders breit und die Minus-Buttons stünden pro Zeile woanders -
  // genau der Grund, aus dem der Knopf ursprünglich an die Zeilenkante wanderte.
  const cartSlot = document.createElement('div');
  cartSlot.className = 'pantry-row__cart-slot';
  // Der Warenkorb schreibt in den EINKAUF, gefragt wird also dessen Recht
  // (#1265, Regel 1 in utils/module-access.js). Der Slot bleibt trotzdem.
  if (stock && (stock.out || stock.low) && mayTransferPantryToShopping()) cartSlot.appendChild(cartEl(item, controlName));
  actions.appendChild(cartSlot);

  // Nur-lesen: KEIN Stepper (Regel 2). Die Menge steht als Zeichen in der
  // Meta-Zeile; Plus und Minus aenderten sie optimistisch, der PATCH endete im
  // 403, und die Zeile sprang zurueck. Die Bedienzone traegt dann nur noch den
  // Warenkorb-Slot - und entfaellt ganz, wenn auch der Einkauf nicht
  // beschreibbar ist: eine leere Zone naehme dem Namen nur die Breite.
  if (ro) {
    li.appendChild(main);
    if (mayTransferPantryToShopping()) li.appendChild(actions);
    wrap.appendChild(li);
    return wrap;
  }

  // Die Zeichen in --icon-md (R20, Re-Critique 2026-10-17 a2 P3): als
  // --icon-sm (12px, Inline-Marker) standen sie in der 48px-Flaeche wie Staub;
  // 16px ist das Mass jeder Knopf-Glyphe. Die Haut bleibt ruhig (pantry.css).
  const stepper = document.createElement('div');
  stepper.className = 'pantry-stepper';
  const step = pantryUnitStep(item.unit);

  const minus = document.createElement('button');
  minus.type = 'button';
  minus.className = 'pantry-stepper__btn';
  minus.dataset.action = 'decrease';
  minus.disabled = Number(item.quantity) <= 0;
  minus.setAttribute('aria-label', `${t('pantry.decrease')}: ${controlName}`);
  minus.insertAdjacentHTML('beforeend', '<i data-lucide="minus" class="icon-md" aria-hidden="true"></i>');

  // Der Wert steht in der Meta-Zeile (siehe dort). BEWUSST keine eigene
  // Live-Region je Zeile: bei 60 Artikeln wären das 60 Live-Regionen, und
  // Screenreader behandeln eine solche Wolke unzuverlässig. Die Ansage
  // übernimmt die eine geteilte Region der Seite (#pantry-live) - sie ist auch
  // der Grund, aus dem der Wert nicht neben den Knöpfen stehen MUSS, um die
  // Änderung zu melden.

  const plus = document.createElement('button');
  plus.type = 'button';
  plus.className = 'pantry-stepper__btn';
  plus.dataset.action = 'increase';
  plus.setAttribute('aria-label', `${t('pantry.increase')}: ${controlName}`);
  plus.insertAdjacentHTML('beforeend', '<i data-lucide="plus" class="icon-md" aria-hidden="true"></i>');

  stepper.dataset.step = String(step);
  stepper.append(minus, plus);
  actions.appendChild(stepper);

  // Name zuerst, Bedienung danach: eine Vorratsliste wird nach Namen gescannt,
  // nicht nach Zahlen. Vorher las sich die Zeile „− 500 g + Naturjoghurt" und
  // damit gegen die Leserichtung und gegen alle drei Geschwistermodule, die
  // ausnahmslos mit dem Namen führen. Nebeneffekt: die Namenskante steht jetzt
  // von selbst, statt mit der Stepper-Breite zu wandern (Critique 2026-07-29).
  li.append(main, actions);
  wrap.appendChild(li);
  return wrap;
}

/** Kontextuelle Einkaufs-Aktion einer Zeile; nur bei leeren/knappen Artikeln. */
export function cartEl(item: Pick<PantryItem, 'name'>, label: string = item.name) {
  const cart = document.createElement('button');
  cart.type = 'button';
  cart.className = 'row-action pantry-row__cart';
  cart.dataset.action = 'to-shopping';
  cart.setAttribute('aria-label', `${t('common.toShoppingList')}: ${label}`);
  cart.title = t('common.toShoppingList');
  cart.insertAdjacentHTML('beforeend', '<i data-lucide="shopping-cart" class="icon-md" aria-hidden="true"></i>');
  return cart;
}
