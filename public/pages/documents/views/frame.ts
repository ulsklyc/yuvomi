/**
 * Part of the documents page; the entry and the order of the layers: documents/index.ts.
 */

import { t } from '/i18n.js';
import { html } from 'lit-html';
import { draw } from '/utils/lit-draw.ts';
import { folderPath } from '/shared/folder-tree.js';
import { firstRovingStop, repairRovingStops } from '/utils/roving-toolbar.js';
import { docState, docHooks, state } from '../state.ts';
import {
  renderPersonChip,
  renderCategoryChips,
  renderExpiringChip,
  renderFolderBrowser,
  renderCategoryBrowser,
} from './facets.ts';
import { renderDocuments } from './list.ts';

// Alle abhängigen Flächen nach einer Datenänderung neu zeichnen. Die Facetten-
// Zähler (Kategorie + Ordner) hängen voneinander ab, deshalb nie einzeln aufrufen.
export function renderAll({ motion = false }: { motion?: boolean } = {}): void {
  renderPersonChip();
  renderCategoryChips();
  renderExpiringChip();
  renderFolderBrowser();
  renderCategoryBrowser();
  renderBreadcrumb();
  renderDocuments({ motion });
}

/**
 * Der Pfad zum gewaehlten Ordner, jede Stufe anklickbar.
 *
 * DIE LETZTE STUFE IST KEIN LINK. Sie ist der Ort, an dem man schon steht -
 * ein Knopf, der nichts tut, ist eine Zusage, die er nicht einloest. Sie traegt
 * `aria-current="page"`, wie es die Breadcrumb-Praxis vorsieht.
 */
function renderBreadcrumb(): void {
  const host = docState._container?.querySelector<HTMLElement>('#documents-breadcrumb');
  if (!host) return;

  const id = Number(state.folderId);
  const chain = Number.isInteger(id) && id > 0 ? folderPath(state.folders, id) : [];
  host.hidden = chain.length === 0;
  host.replaceChildren();
  if (!chain.length) return;

  draw(host, html`
    <button type="button" class="documents-breadcrumb__crumb" data-folder-select="">
      ${t('documents.allDocuments')}
    </button>
    ${chain.map((folder, i) => {
    const last = i === chain.length - 1;
    const sep = html`<span class="documents-breadcrumb__sep" aria-hidden="true">/</span>`;
    return html`${sep}${last
      ? html`<span class="documents-breadcrumb__crumb documents-breadcrumb__crumb--current" aria-current="page">${folder.name}</span>`
      : html`<button type="button" class="documents-breadcrumb__crumb" data-folder-select="${folder.id}">${folder.name}</button>`}`;
  })}`);
}

/**
 * Die Sprungmarke: auf den Einstieg des ersten Dokuments, sonst auf die Liste
 * selbst (Leerzustand, Skelett). Ohne Hash in der Adresse - der Sprung ist
 * ein Fokuswechsel, kein Ort, zu dem Zurueck fuehren soll.
 */
export function skipToDocuments(event: Event): void {
  event.preventDefault();
  const remote = docState._container?.querySelector<HTMLElement>('#paperless-folder-content');
  if (remote && !remote.hidden) {
    const target = remote.querySelector<HTMLElement>('.paperless-folder__title') || remote;
    target.setAttribute('tabindex', '-1');
    target.focus();
    return;
  }
  const list = docState._container?.querySelector<HTMLElement>('#documents-list');
  if (!list) return;
  repairRovingStops(list);
  const stop = firstRovingStop(list);
  if (stop) {
    stop.focus();
    return;
  }
  list.setAttribute('tabindex', '-1');
  list.focus();
}

// Der Button liegt fest im Markup (hidden) und wird hier nur freigeschaltet —
// so verschiebt das Nachladen der Konten die Kopfzeile nicht mehr.
export function renderDmsHeaderBtn(): void {
  const btn = docState._container!.querySelector<HTMLElement>('#documents-dms-link-btn');
  if (!btn) return;
  btn.hidden = !state.dmsAccounts.length;
  if (!btn.hidden && !btn.dataset.wired) {
    btn.dataset.wired = 'true';
    btn.addEventListener('click', () => docHooks.openDmsLinkModal!());
  }
}
