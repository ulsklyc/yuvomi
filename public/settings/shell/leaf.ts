/**
 * The content of a settings leaf: its sections, the skeleton while they load, and their reveal in order.
 */
import { t } from '/i18n.js';
import { renderSkeletonList, placeSkeletonUntilContent } from '/utils/skeleton.js';
import { createRetryState } from '../components.ts';
import { watchLeafForms } from '../dirty-guard.ts';
import { settingsSheetSections } from '../registry.ts';
import { hydrateIcons } from './common.ts';
import { createBreadcrumb, createLeafHeader, createModuleStatus } from './leaf-header.ts';
import { revealSettingsOption, sheetSectionId, revealSheetSection, createSheetJump, syncJumpLabels } from './reveal.ts';

// Unter dieser Schwelle ist ein Blatt gefuehlt sofort da; ein Skelett waere
// dort nur ein Aufblitzen.
const SKELETON_DELAY_MS = 120;

/**
 * So lange wartet die Shell hoechstens auf die Abschnitte eines Blatts, bevor
 * sie zurueckkehrt. Der Router haelt waehrend eines Soft-Updates seine
 * Navigationssperre, bis renderSettingsShell aufloest: ein haengender Abschnitt
 * (Push ohne Service Worker, Re-Critique 2026-09-28, A7 P1-2) nahm damit JEDER
 * weiteren Navigation den Weg. Das Blatt wird trotzdem fertig, nur im
 * Hintergrund.
 */
export const SECTION_WAIT_MS = 4000;

/**
 * Wartet auf alle Abschnitte, aber hoechstens SECTION_WAIT_MS. `onSettled`
 * laeuft genau einmal, sobald ALLE stehen - ohne Haenger also noch vor der
 * Rueckkehr, wie bisher.
 * @param {Promise<unknown>[]} pending
 * @param {() => void} onSettled
 * @returns {Promise<void>}
 */
export function awaitSections(pending, onSettled) {
  const settled = Promise.allSettled(pending).then(() => onSettled());
  let timer;
  const cap = new Promise((resolve) => { timer = setTimeout(resolve, SECTION_WAIT_MS); });
  return Promise.race([settled, cap]).finally(() => clearTimeout(timer));
}

/**
 * Rendert EINEN Abschnitt in seinen Traeger. Ein Fehler bleibt im Abschnitt:
 * scheitert die Kalender-Synchronisation, stehen die Termin-Vorgaben darueber
 * trotzdem (vorher war ein Blatt ein Abschnitt, und der Fehler nahm das Blatt).
 */
async function renderSheetSection(host, section, user, query) {
  const loadAndRender = async ({ focusRetry = false } = {}) => {
    try {
      const module = await section.loader();
      if (typeof module.render !== 'function') throw new TypeError('Settings leaf must export render()');
      host.replaceChildren();
      await module.render(host, { user, query, section: section.scope });
      hydrateIcons(host);
      // Jeder fertige Abschnitt zieht seine Sprungmarke nach - auch einer, der
      // erst nach der Wartefrist des Blatts ankommt.
      syncJumpLabels(host.closest?.('.settings-leaf'));
    } catch (error) {
      console.error(`[Settings] Failed to render ${section.id}:`, error);
      const retryState = createRetryState({
        message: t('settings.loadError'),
        onRetry: () => loadAndRender({ focusRetry: true }),
      });
      host.replaceChildren(retryState);
      hydrateIcons(host);
      if (focusRetry) {
        const retryButton = retryState.querySelector('.settings-retry-state__button');
        requestAnimationFrame(() => {
          if (retryButton?.isConnected && host.contains(retryButton)) {
            retryButton.focus({ preventScroll: true });
          }
        });
      }
    }
  };
  await loadAndRender();
}

/**
 * EIN BLATT JE MODUL (S1): Statuszeile, dann die Abschnitte "Fuer mich", dann
 * "Fuer den Haushalt". Jeder Abschnitt ist ein frueheres Blatt mit seinem
 * eigenen Loader und rendert in seinen eigenen Traeger - dieselben Endpunkte,
 * dieselben Schluessel, nur ein anderer Ort. Die Reichweiten-Ueberschriften
 * stehen nur auf Modulblaettern: im Konto ist alles meins, im Haushalt alles
 * des Haushalts, und die Ueberschrift saegte dort nur Platz ab.
 */
export async function renderLeafContent(content, leaf, domain, user, query) {
  // Den Fokus nur nachziehen, wenn er schon in den Einstellungen lag (Klick in
  // der Seitenleiste, Breadcrumb, Suchtreffer, Vor/Zurueck). Eine Vorwahl ohne
  // Geste (S3) nimmt ihn niemandem weg.
  const page = content.closest('.settings-page');
  const quiet = !page?.contains(document.activeElement);
  // Der mobile Rueckweg steht nicht hier, sondern im klebenden Kopf
  // (renderToolbar): als Textlink im Inhalt scrollte er mit weg.
  const breadcrumb = createBreadcrumb(domain, leaf);

  // Der Leaf-Header wird zentral aus der Registry gerendert (Prio 5/B1): die
  // Abschnitte liefern nur noch Content.
  const header = createLeafHeader(leaf, user);
  const heading = header.querySelector('.settings-leaf-header__title');

  const leafContainer = document.createElement('div');
  leafContainer.className = 'settings-leaf';
  // DER BLATTWECHSEL BLENDET (R14, A7 P3): er schnitt hart, waehrend jeder
  // andere Wechsel der App ueberblendet. Nur ein WECHSEL - der erste Aufbau
  // kommt schon mit der Seitenblende des Routers. Die neuen Knoten tragen die
  // Klasse, also laeuft die Animation je Wechsel neu (settings.css).
  const swapping = Boolean(content.querySelector(':scope > .settings-leaf'));
  content.replaceChildren(breadcrumb, header, leafContainer);
  if (swapping) {
    for (const node of [header, leafContainer]) node.classList.add('settings-sheet-enter');
  }

  const sections = settingsSheetSections(leaf, user);
  // REICHWEITEN-UEBERSCHRIFTEN NUR, WO ES ZWEI REICHWEITEN GIBT (R19,
  // Critique 2026-10-16: "gestapelte Ueberschriften"). Ein Modulblatt mit nur
  // EINER Reichweite trug sie trotzdem - "Fuer den Haushalt" ueber
  // "Essensplan" ueber "Sichtbare Mahlzeiten": drei Koepfe, von denen der
  // oberste nichts unterschied. Ob ein Blatt ganz dem Haushalt gehoert, sagt
  // dort schon die Statuszeile darueber.
  const scoped = Boolean(leaf.module) && new Set(sections.map((section) => section.scope)).size > 1;
  const status = createModuleStatus(leaf, user);
  if (status) leafContainer.appendChild(status);
  // Sprungmarken (R16): nur in Blaettern mit mehr als drei Abschnitten.
  if (!heading.id) heading.id = `settings-sheet-title-${leaf.id}`;
  const jump = createSheetJump(leaf, user, leafContainer, heading.id);
  if (jump) {
    // Die Marken nehmen ihren Namen aus den Ueberschriften der Abschnitte, und
    // die stehen erst nach dem Laden: bis dahin haelt die Zeile ihren Platz,
    // ohne den Rueckfallnamen kurz zu zeigen (settings.css).
    jump.classList.add('settings-sheet-jump--pending');
    leafContainer.appendChild(jump);
    // Die Marken nennen, was im Blatt steht - mobil ersetzen sie die
    // Beschreibung im Bild (settings.css, `.settings-leaf-header--jump`).
    header.classList.add('settings-leaf-header--jump');
  }

  /** @type {Array<[HTMLDivElement, ReturnType<typeof settingsSheetSections>[number]]>} */
  const hosts = [];
  for (const scope of ['mine', 'household']) {
    const inScope = sections.filter((section) => section.scope === scope);
    if (!inScope.length) continue;
    let parent = leafContainer;
    if (scoped) {
      const group = document.createElement('section');
      group.className = `settings-scope settings-scope--${scope}`;
      const title = document.createElement('h2');
      title.className = 'settings-scope__title';
      title.id = `settings-scope-${leaf.id}-${scope}`;
      title.textContent = t(scope === 'mine' ? 'settings.scopeMine' : 'settings.scopeHousehold');
      group.setAttribute('aria-labelledby', title.id);
      group.dataset.pending = '';
      group.appendChild(title);
      leafContainer.appendChild(group);
      parent = group;
    }
    for (const section of inScope) {
      const host = document.createElement('div');
      host.className = 'settings-sheet-section';
      host.id = sheetSectionId(section.id);
      host.dataset.sectionId = section.id;
      host.dataset.pending = '';
      if (section.props?.part) host.dataset.part = section.props.part;
      parent.appendChild(host);
      hosts.push([host, section]);
    }
  }

  // Der Blattwechsel laedt Module und danach deren Daten. aria-busy gilt
  // sofort; das Skelett kommt erst nach einer kurzen Frist, damit ein Blatt aus
  // dem Modul-Cache nicht kurz aufblitzt.
  // Das Skelett raeumt sich selbst, sobald ein Abschnitt Inhalt hat - auch
  // wenn der Abschnitt seinen Inhalt HINTER das Skelett haengt, statt den
  // Traeger zu ersetzen (Critique R19, placeSkeletonUntilContent).
  leafContainer.setAttribute('aria-busy', 'true');
  const reveal = revealSectionsInOrder(hosts.map(([host]) => host), leafContainer);
  const skeletonTimer = setTimeout(reveal.placeSkeleton, SKELETON_DELAY_MS);

  const finishLeaf = () => {
    clearTimeout(skeletonTimer);
    reveal.all();
    // Kam das Blatt erst nach einem Wechsel zu Ende, steht schon ein anderes:
    // dann weder Fokus noch Formularwache fuer ein abgehaengtes Blatt.
    if (!leafContainer.isConnected) return;
    leafContainer.removeAttribute('aria-busy');
    levelScopedHeadings(leafContainer);
    syncJumpLabels(leafContainer);
    jump?.classList.remove('settings-sheet-jump--pending');
    watchLeafForms(leafContainer);
    hydrateIcons(content);

    // Ein Suchtreffer endet an der Option, eine Umleitung am Abschnitt, sonst die
    // Ueberschrift des Blatts - ausser das Blatt wurde vorgewaehlt (S3): dann
    // bleibt der Fokus, wo er war, wie bei jeder Vorwahl ohne Geste.
    heading.tabIndex = -1;
    if (revealSettingsOption(leafContainer, query?.get?.('option'))) return;
    if (revealSheetSection(leafContainer, query?.get?.('section'))) return;
    if (quiet) return;
    requestAnimationFrame(() => {
      if (!leafContainer.contains(document.activeElement)) heading.focus({ preventScroll: true });
    });
  };
  // Nicht blockierend: ein haengender Abschnitt haelt weder die Shell noch die
  // Navigationssperre des Routers (siehe SECTION_WAIT_MS).
  await awaitSections(
    hosts.map(([host, section]) => renderSheetSection(host, section, user, query).finally(() => reveal.done(host))),
    finishLeaf,
  );
  // Nach der Frist stehen die Marken in jedem Fall, notfalls mit dem
  // Rueckfallnamen eines Abschnitts, der noch laedt - und jeder Abschnitt
  // steht im Fluss, ein haengender mit seinem eigenen Skelett.
  clearTimeout(skeletonTimer);
  reveal.all({ skeletons: true });
  jump?.classList.remove('settings-sheet-jump--pending');
}

/**
 * EIN ABSCHNITT ERSCHEINT GANZ UND IN DER REIHENFOLGE DES BLATTS (Critique R22,
 * D4). Die Traeger standen leer im Blatt und fuellten sich, wie ihre Daten
 * kamen: jeder fertige Abschnitt schob die darunter weg (Kaltstart mobil
 * Mitglieder CLS 0,25, Kalender 0,53, Gesundheit 0,20; Desktop Kalender 0,13).
 * Jetzt liegt ein Traeger, bis sein render() fertig ist UND alle darueber
 * stehen, ausserhalb des Flusses (`[data-pending]`, settings.css: absolut,
 * unsichtbar, voll breit - er misst sich beim Aufbau wie im Fluss). Erscheinen
 * kann so nur, was unter allem Sichtbaren liegt, und nichts Sichtbares rueckt.
 * Ein Reichweitenblock folgt seinem ersten Traeger. Das Skelett steht an der
 * Kante zum ersten wartenden Traeger und ist bei jedem Schritt ein NEUER Knoten
 * - ein verschobenes Skelett waere selbst ein Sprung.
 *
 * @param {HTMLElement[]} hosts  Traeger in Dokumentreihenfolge
 * @param {HTMLElement} leafContainer
 */
export function revealSectionsInOrder(hosts, leafContainer) {
  const finished = new Set();
  let next = 0;
  let skeleton = null;
  let skeletonDue = false;
  const show = (host) => {
    delete host.dataset.pending;
    const group = host.parentElement;
    if (group && group !== leafContainer) delete group.dataset.pending;
  };
  const frontier = () => {
    skeleton?.remove();
    skeleton = null;
    const host = hosts[next];
    if (!skeletonDue || !host) return;
    const group = host.parentElement;
    const anchor = group && group !== leafContainer && group.dataset.pending !== undefined ? group : host;
    anchor.insertAdjacentHTML('beforebegin', renderSkeletonList({ rows: 2, lines: 3 }));
    skeleton = anchor.previousElementSibling;
  };
  return {
    done(host) {
      finished.add(host);
      if (hosts[next] !== host) return;
      while (next < hosts.length && finished.has(hosts[next])) show(hosts[next++]);
      frontier();
    },
    placeSkeleton() {
      skeletonDue = true;
      frontier();
    },
    all({ skeletons = false } = {}) {
      skeletonDue = false;
      frontier();
      for (; next < hosts.length; next += 1) {
        const host = hosts[next];
        show(host);
        if (skeletons && !finished.has(host)) placeSkeletonUntilContent(host, renderSkeletonList({ rows: 2, lines: 3 }));
      }
    },
  };
}

/**
 * DIE EBENE FOLGT DER TIEFE (R16, Stufenleiter des Einstellungsblatts).
 *
 * Die Abschnitte eines Blatts bringen ihre Titel als <h2>/<h3> mit - richtig,
 * solange sie direkt unter dem Blatt stehen. In einem Blatt MIT Reichweiten
 * ("Fuer mich" / "Fuer den Haushalt", je eine <h2>) stehen sie eine Ebene
 * tiefer: im Kalender-Blatt gab es "Termine" zweimal als <h2>, auf derselben
 * Ebene wie die Reichweite, die sie unterscheidet. `aria-level` setzt die
 * Ebene im Baum, ohne dass 65 Abschnitts-Vorlagen ihren Tag kennen muessen;
 * die Groesse dazu steht in typography.css. Abschnitte bauen sich nach dem
 * Speichern neu - der Beobachter zieht nach.
 */
let scopedHeadingObserver = null;

function levelScopedHeadings(leafContainer) {
  scopedHeadingObserver?.disconnect();
  scopedHeadingObserver = null;
  if (!leafContainer?.querySelector?.('.settings-scope')) return;
  const apply = () => {
    for (const el of leafContainer.querySelectorAll('.settings-scope .settings-section__title:not([aria-level])')) {
      el.setAttribute('aria-level', '3');
    }
    for (const el of leafContainer.querySelectorAll('.settings-scope .settings-card__title:not([aria-level])')) {
      el.setAttribute('aria-level', '4');
    }
  };
  apply();
  if (typeof MutationObserver !== 'function') return;
  scopedHeadingObserver = new MutationObserver(apply);
  scopedHeadingObserver.observe(leafContainer, { childList: true, subtree: true });
}
