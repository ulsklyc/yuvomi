/**
 * Modul: Feed-Abos (persoenlich)
 * Zweck: Die schreibgeschuetzten ICS-Feeds, mit denen eine Person
 *        Yuvomi-Daten in ihrem eigenen Kalenderprogramm abonniert - der
 *        Haushaltskalender, Geburtstage, Inventar-Fristen, Zyklus, Schichtplan,
 *        Abholungen und Essensplan. Geburtstage haben ein eigenes Token und werden
 *        unabhaengig von ihren Erinnerungen exportiert.
 *
 * Warum persoenliche Abschnitte: alle sieben Tokens haengen
 * an der eigenen users-Zeile (calendar_feed_token, Migration 61;
 * inventory_deadlines_feed_token, Migration 144; cycle_feed_token,
 * Migration 180; schedule_feed_token, Migration 183; waste_feed_token;
 * birthday_feed_token, Migration 249; meal_feed_token), und alle sieben Routen
 * tragen serverseitig bewusst keinen
 * Admin-Check. Die ersten beiden lagen trotzdem auf `sync-calendar`, das
 * adminOnly ist - in einem Haushalt mit fuenf Mitgliedern konnte also genau
 * eine Person ihr eigenes Abo einrichten oder zurueckziehen. Was in den Feed
 * HINEIN kommt (CalDAV-Konten, ICS-Abos, Kalenderimport), bleibt eine
 * Haushaltsfrage und damit auf dem gegateten Blatt; was aus ihm HERAUS geht,
 * ist persoenlich. Vierter Fall desselben Musters, siehe die Kommentare an
 * `personal-calendar`, `personal-tasks` und `modules-navigation` in
 * ../registry.ts.
 *
 * Der Zyklus-Feed unterscheidet sich vom Inventar-Feed genau an der Stelle,
 * die server/services/cycle-ics.js dokumentiert: der FEED-INHALT ist
 * personengebunden (nicht nur das Token), keine Haushalts-Aggregation - das
 * haelt Zyklusdaten aus dem Betreuungs-Freigabe-System heraus (#584). Der
 * Schichtplan-Feed liegt genauso: gefeedet werden nur die eigenen aufgeloesten
 * Eintraege des Token-Besitzers, siehe server/services/schedule-ics.js.
 *
 * EIN FEED, EIN SCHALTER, IM BLATT SEINES MODULS (R14, A7 P2-3). Das
 * Kalender-Blatt war 4703px lang und trug fuenf "Feed aktivieren" als
 * Primaerknoepfe, darunter die Exporte fremder Module (Fristen = Inventar,
 * Zyklus = Gesundheit, Schichtplan, Abholungen = Entsorgung). Jetzt rendert
 * diese Datei EINEN Feed je Abschnitt (`props.part` in ../registry.ts, als
 * `data-part` am Traeger), und der Abschnitt steht im Blatt des Moduls, dessen
 * Daten er exportiert. An/Aus ist ein Schalter wie in Apples Einstellungen;
 * Adresse, Kopieren, Abonnieren und Neuer Link stehen darunter, solange er an
 * ist. Ausschalten fragt wie vorher nach.
 */

import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, fieldDefault, foreign } from '/utils/lit-draw.ts';
import { confirmModal } from '/components/modal/index.ts';
import { createInlineError, settingSwitchRowTemplate } from '/settings/components.ts';
import { toggleRowHtml } from '/components/toggle-row.ts';
import { reloadAfterSave } from '/utils/reload-after-save.ts';
import { errorSentence, loadErrorSentence } from '/utils/friendly-error.ts';
import { showToast } from '/utils/toast-show.ts';
import { mayWritePath } from '/utils/module-access.ts';

type FeedWasteType = { id: number; name: string; color?: string | null };

type FeedData = {
  url: string;
  showAssignees?: boolean;
  includeBirthdays?: boolean;
  type_ids: number[] | null;
};

/**
 * Die sieben Feeds, jeder mit seinen Texten. Die Schluessel stehen hier
 * ausgeschrieben statt aus einem Praefix gebaut: die Wachen (test:settings-copy,
 * test:frontend-audit) lesen die t()-Aufrufe im Quelltext, und eine gebaute Adresse
 * saehen sie nicht. `path` ist die Route: GET liest, DELETE schaltet ab, POST
 * `<path>/regenerate` erzeugt die Adresse - beim ersten Mal heisst das "an".
 *
 * WHAT A READER MAY DO (#4101): end the own address, nothing more. `mayEnd` and
 * `mayIssue` ask with the call they stand for, written out because the guard of
 * test:module-write-access reads the paths. Without `mayIssue` the switch of a
 * feed that is off stands locked, and the options are signs.
 */
export const FEEDS = Object.freeze({
  birthdays: {
    path: '/birthdays/feed',
    mayEnd: () => mayWritePath('/birthdays/feed', 'DELETE'),
    mayIssue: () => mayWritePath('/birthdays/feed/regenerate'),
    text: {
      title: () => t('settings.birthdayFeedTitle'),
      description: () => t('settings.birthdayFeedDescription'),
      urlLabel: () => t('settings.feedExportUrlLabel'),
      hint: () => t('settings.birthdayFeedHint'),
      copy: () => t('settings.feedExportCopy'),
      copied: () => t('settings.feedExportCopied'),
      subscribe: () => t('settings.feedExportSubscribe'),
      regenerate: () => t('settings.feedExportRegenerate'),
    },
    confirmDisable: (readerDetail?: string) => confirmModal(t('settings.feedExportDisableConfirm'),
      { danger: true, confirmLabel: t('settings.feedExportDisable'), detail: readerDetail ?? t('settings.feedExportDisableConfirmDetail') }),
    confirmRegenerate: () => confirmModal(t('settings.feedExportRegenerateConfirm'),
      { danger: true, confirmLabel: t('settings.feedExportRegenerate'), detail: t('settings.feedExportRegenerateConfirmDetail') }),
  },
  calendar: {
    path: '/calendar/feed',
    mayEnd: () => mayWritePath('/calendar/feed', 'DELETE'),
    mayIssue: () => mayWritePath('/calendar/feed/regenerate'),
    text: {
      title: () => t('settings.feedExportTitle'),
      description: () => t('settings.feedExportDescription'),
      urlLabel: () => t('settings.feedExportUrlLabel'),
      hint: () => t('settings.feedExportHint'),
      copy: () => t('settings.feedExportCopy'),
      copied: () => t('settings.feedExportCopied'),
      subscribe: () => t('settings.feedExportSubscribe'),
      regenerate: () => t('settings.feedExportRegenerate'),
    },
    confirmDisable: (readerDetail?: string) => confirmModal(t('settings.feedExportDisableConfirm'),
      { danger: true, confirmLabel: t('settings.feedExportDisable'), detail: readerDetail ?? t('settings.feedExportDisableConfirmDetail') }),
    confirmRegenerate: () => confirmModal(t('settings.feedExportRegenerateConfirm'),
      { danger: true, confirmLabel: t('settings.feedExportRegenerate'), detail: t('settings.feedExportRegenerateConfirmDetail') }),
  },
  inventory: {
    path: '/inventory/deadlines-feed',
    mayEnd: () => mayWritePath('/inventory/deadlines-feed', 'DELETE'),
    mayIssue: () => mayWritePath('/inventory/deadlines-feed/regenerate'),
    text: {
      title: () => t('settings.inventoryFeedTitle'),
      description: () => t('settings.inventoryFeedDescription'),
      urlLabel: () => t('settings.inventoryFeedUrlLabel'),
      hint: () => t('settings.inventoryFeedHint'),
      copy: () => t('settings.inventoryFeedCopy'),
      copied: () => t('settings.inventoryFeedCopied'),
      subscribe: () => t('settings.inventoryFeedSubscribe'),
      regenerate: () => t('settings.inventoryFeedRegenerate'),
    },
    confirmDisable: (readerDetail?: string) => confirmModal(t('settings.inventoryFeedDisableConfirm'),
      { danger: true, confirmLabel: t('settings.inventoryFeedDisable'), detail: readerDetail ?? t('settings.inventoryFeedDisableConfirmDetail') }),
    confirmRegenerate: () => confirmModal(t('settings.inventoryFeedRegenerateConfirm'),
      { danger: true, confirmLabel: t('settings.inventoryFeedRegenerate'), detail: t('settings.inventoryFeedRegenerateConfirmDetail') }),
  },
  cycle: {
    path: '/health/cycle/feed',
    mayEnd: () => mayWritePath('/health/cycle/feed', 'DELETE'),
    mayIssue: () => mayWritePath('/health/cycle/feed/regenerate'),
    text: {
      title: () => t('settings.cycleFeedTitle'),
      description: () => t('settings.cycleFeedDescription'),
      urlLabel: () => t('settings.cycleFeedUrlLabel'),
      hint: () => t('settings.cycleFeedHint'),
      copy: () => t('settings.cycleFeedCopy'),
      copied: () => t('settings.cycleFeedCopied'),
      subscribe: () => t('settings.cycleFeedSubscribe'),
      regenerate: () => t('settings.cycleFeedRegenerate'),
    },
    confirmDisable: (readerDetail?: string) => confirmModal(t('settings.cycleFeedDisableConfirm'),
      { danger: true, confirmLabel: t('settings.cycleFeedDisable'), detail: readerDetail ?? t('settings.cycleFeedDisableConfirmDetail') }),
    confirmRegenerate: () => confirmModal(t('settings.cycleFeedRegenerateConfirm'),
      { danger: true, confirmLabel: t('settings.cycleFeedRegenerate'), detail: t('settings.cycleFeedRegenerateConfirmDetail') }),
  },
  schedule: {
    path: '/schedule/feed',
    mayEnd: () => mayWritePath('/schedule/feed', 'DELETE'),
    mayIssue: () => mayWritePath('/schedule/feed/regenerate'),
    text: {
      title: () => t('settings.scheduleFeedTitle'),
      description: () => t('settings.scheduleFeedDescription'),
      urlLabel: () => t('settings.scheduleFeedUrlLabel'),
      hint: () => t('settings.scheduleFeedHint'),
      copy: () => t('settings.scheduleFeedCopy'),
      copied: () => t('settings.scheduleFeedCopied'),
      subscribe: () => t('settings.scheduleFeedSubscribe'),
      regenerate: () => t('settings.scheduleFeedRegenerate'),
    },
    confirmDisable: (readerDetail?: string) => confirmModal(t('settings.scheduleFeedDisableConfirm'),
      { danger: true, confirmLabel: t('settings.scheduleFeedDisable'), detail: readerDetail ?? t('settings.scheduleFeedDisableConfirmDetail') }),
    confirmRegenerate: () => confirmModal(t('settings.scheduleFeedRegenerateConfirm'),
      { danger: true, confirmLabel: t('settings.scheduleFeedRegenerate'), detail: t('settings.scheduleFeedRegenerateConfirmDetail') }),
  },
  waste: {
    path: '/waste/feed',
    mayEnd: () => mayWritePath('/waste/feed', 'DELETE'),
    mayIssue: () => mayWritePath('/waste/feed/regenerate'),
    text: {
      title: () => t('settings.wasteFeedTitle'),
      description: () => t('settings.wasteFeedDescription'),
      urlLabel: () => t('settings.wasteFeedUrlLabel'),
      hint: () => t('settings.wasteFeedHint'),
      copy: () => t('settings.wasteFeedCopy'),
      copied: () => t('settings.wasteFeedCopied'),
      subscribe: () => t('settings.wasteFeedSubscribe'),
      regenerate: () => t('settings.wasteFeedRegenerate'),
    },
    confirmDisable: (readerDetail?: string) => confirmModal(t('settings.wasteFeedDisableConfirm'),
      { danger: true, confirmLabel: t('settings.wasteFeedDisable'), detail: readerDetail ?? t('settings.wasteFeedDisableConfirmDetail') }),
    confirmRegenerate: () => confirmModal(t('settings.wasteFeedRegenerateConfirm'),
      { danger: true, confirmLabel: t('settings.wasteFeedRegenerate'), detail: t('settings.wasteFeedRegenerateConfirmDetail') }),
  },
  meals: {
    path: '/meals/feed',
    mayEnd: () => mayWritePath('/meals/feed', 'DELETE'),
    mayIssue: () => mayWritePath('/meals/feed/regenerate'),
    text: {
      title: () => t('settings.mealFeedTitle'),
      description: () => t('settings.mealFeedDescription'),
      urlLabel: () => t('settings.feedExportUrlLabel'),
      hint: () => t('settings.mealFeedHint'),
      copy: () => t('settings.feedExportCopy'),
      copied: () => t('settings.feedExportCopied'),
      subscribe: () => t('settings.feedExportSubscribe'),
      regenerate: () => t('settings.feedExportRegenerate'),
    },
    confirmDisable: (readerDetail?: string) => confirmModal(t('settings.feedExportDisableConfirm'),
      { danger: true, confirmLabel: t('settings.feedExportDisable'), detail: readerDetail ?? t('settings.feedExportDisableConfirmDetail') }),
    confirmRegenerate: () => confirmModal(t('settings.feedExportRegenerateConfirm'),
      { danger: true, confirmLabel: t('settings.feedExportRegenerate'), detail: t('settings.feedExportRegenerateConfirmDetail') }),
  },
});

type Feed = (typeof FEEDS)[keyof typeof FEEDS];


function wasteFeedTypeRows(types: FeedWasteType[], selectedIds: number[] | null, writable: boolean) {
  return types.map((type) => foreign(toggleRowHtml({
    control: 'switch',
    label: type.name,
    checked: selectedIds === null || selectedIds.includes(type.id),
    disabled: !writable,
    swatchColor: type.color,
    attrs: { 'data-waste-feed-type': String(type.id) },
  })));
}

/** Was nur ein Feed kennt: Personen im Titel (Kalender), Arten (Entsorgung). */
function extras(part: keyof typeof FEEDS, data: FeedData, types: FeedWasteType[], writable: boolean) {
  if (part === 'calendar') {
    return html`
    ${settingSwitchRowTemplate({
      label: t('settings.feedExportShowAssignees'),
      checked: !!data.showAssignees,
      disabled: !writable,
      description: t('settings.feedExportShowAssigneesHint'),
      descriptionId: 'feed-show-assignees-hint',
      attrs: { id: 'feed-show-assignees', 'aria-describedby': 'feed-show-assignees-hint' },
    })}
    ${settingSwitchRowTemplate({
      label: t('settings.feedExportIncludeBirthdays'),
      checked: data.includeBirthdays !== false,
      disabled: !writable,
      description: t('settings.feedExportIncludeBirthdaysHint'),
      descriptionId: 'feed-include-birthdays-hint',
      attrs: { id: 'feed-include-birthdays', 'aria-describedby': 'feed-include-birthdays-hint' },
    })}`;
  }
  if (part === 'waste' && types.length) {
    return html`
    <div class="settings-setting-row settings-setting-row--stacked">
      <div class="settings-setting-row__copy">
        <span class="settings-setting-row__label">${t('settings.wasteFeedTypesLabel')}</span>
        <p class="settings-setting-row__description">${t('settings.wasteFeedTypesHint')}</p>
      </div>
      <div class="settings-setting-row__control" id="waste-feed-types">${wasteFeedTypeRows(types, data.type_ids, writable)}</div>
    </div>`;
  }
  return nothing;
}

function renderFeed(host: HTMLElement, part: keyof typeof FEEDS, feed: Feed, data: FeedData | null, types: FeedWasteType[]) {
  const on = Boolean(data);
  const writable = feed.mayIssue();
  const urlId = `${part}-feed-url`;
  draw(host, html`
    <!-- EIN TRAEGER, ZEILEN STATT KARTE (R17, E9): abgeschaltet ist der Feed
         genau ein Schalter - dafuer stand eine ganze Karte. Eingeschaltet
         kommen Adresse, Zusaetze und Handlungen als weitere Zeilen dazu. -->
    <div class="row-carrier settings-group">
      ${settingSwitchRowTemplate({
        label: feed.text.title(),
        checked: on,
        disabled: on ? !feed.mayEnd() : !writable,
        description: feed.text.description(),
        descriptionId: `${part}-feed-description`,
        attrs: { 'data-feed-switch': part, 'aria-describedby': `${part}-feed-description` },
      })}
      ${on ? html`
      <div class="settings-setting-row settings-setting-row--stacked">
        <div class="settings-setting-row__copy">
          <label class="settings-setting-row__label" for="${urlId}">${feed.text.urlLabel()}</label>
        </div>
        <div class="settings-setting-row__control">
          <input id="${urlId}" class="form-input" type="text" readonly ${fieldDefault(data!.url)} aria-describedby="${urlId}-hint">
          <p class="form-hint" id="${urlId}-hint">${feed.text.hint()}</p>
          <div class="settings-form-actions">
            <button type="button" class="btn btn--secondary" data-feed-copy>${feed.text.copy()}</button>
            <a class="btn btn--secondary" href="webcal://${data!.url.replace(/^https?:\/\//i, '')}">${feed.text.subscribe()}</a>
            ${writable ? html`<button type="button" class="btn btn--secondary" data-feed-regen>${feed.text.regenerate()}</button>` : nothing}
          </div>
        </div>
      </div>
      ${extras(part, data!, types, writable)}` : nothing}
    </div>
  `);
}

async function loadFeed(host: HTMLElement, part: keyof typeof FEEDS) {
  const feed = FEEDS[part];
  const reload = () => loadFeed(host, part);
  let data: FeedData | null;
  let types: FeedWasteType[] = [];
  try {
    const [res, typesRes] = await Promise.all([
      api.get(feed.path),
      part === 'waste' ? api.get('/waste/types') : null,
    ]);
    data = res?.data ?? null;
    types = typesRes?.data ?? [];
  } catch (err) {
    host.replaceChildren();
    host.appendChild(createInlineError(loadErrorSentence(err) ?? t('common.errorGeneric')));
    return;
  }

  renderFeed(host, part, feed, data, types);

  host.querySelector('[data-feed-switch]')?.addEventListener('change', async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const next = input.checked;
    // Aus heisst: der Link liefert sofort nichts mehr, und ein spaeteres An
    // erzeugt eine neue Adresse - dieselbe Rueckfrage wie der fruehere Knopf.
    // A reader cannot switch it on again (#4101): the question says so.
    if (!next && !await feed.confirmDisable(feed.mayIssue() ? undefined : t('settings.feedEndReaderConfirmDetail'))) {
      input.checked = true;
      return;
    }
    input.disabled = true;
    try {
      if (next) {
        await api.post(`${feed.path}/regenerate`);
        showToast(feed.text.title(), 'success');
      } else {
        await api.delete(feed.path);
      }
      await reloadAfterSave(() => reload());
    } catch (err) {
      input.checked = !next;
      input.disabled = false;
      showToast(errorSentence(err), 'danger');
    }
  });

  if (!data) return;

  host.querySelector('[data-feed-copy]')?.addEventListener('click', async () => {
    // Ohne HTTPS gibt es navigator.clipboard nicht - dann waere "kopiert"
    // gelogen. Das Feld steht markiert zum Kopieren von Hand (#2487).
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(data!.url);
      showToast(feed.text.copied(), 'success');
    } catch {
      const field = host.querySelector<HTMLInputElement>(`#${part}-feed-url`);
      field?.focus();
      field?.select();
      showToast(t('settings.invites.copyFailed'), 'danger');
    }
  });
  host.querySelector('[data-feed-regen]')?.addEventListener('click', async () => {
    if (!await feed.confirmRegenerate()) return;
    try {
      await api.post(`${feed.path}/regenerate`);
      await reloadAfterSave(() => reload());
    } catch (err) {
      showToast(errorSentence(err), 'danger');
    }
  });
  host.querySelector('#feed-show-assignees')?.addEventListener('change', async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const next = input.checked;
    input.disabled = true;
    try {
      await api.put('/calendar/feed', { showAssignees: next });
      showToast(t('settings.feedExportSaved'), 'success');
    } catch (err) {
      input.checked = !next; // Fehlschlag → visuellen Zustand zurücksetzen
      showToast(errorSentence(err), 'danger');
    } finally {
      input.disabled = false;
    }
  });
  host.querySelector('#feed-include-birthdays')?.addEventListener('change', async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const next = input.checked;
    input.disabled = true;
    try {
      await api.put('/calendar/feed', { includeBirthdays: next });
      showToast(t('settings.feedExportSaved'), 'success');
    } catch (err) {
      input.checked = !next;
      showToast(errorSentence(err), 'danger');
    } finally {
      input.disabled = false;
    }
  });
  // Leeres Ergebnis (alle abgewaehlt) oder alle angehakt heisst wieder "kein
  // Filter" - derselbe "leeres Set = alle"-Vertrag wie ueberall sonst in
  // dieser Codebase (state.people in calendar.js), server-seitig als null
  // statt eines leeren Arrays gespeichert (siehe waste-ics.js).
  host.querySelector('#waste-feed-types')?.addEventListener('change', async (e: Event) => {
    const input = e.target;
    if (!(input instanceof HTMLInputElement) || !input.dataset.wasteFeedType) return;
    const checked = [...host.querySelectorAll<HTMLInputElement>('[data-waste-feed-type]')]
      .filter((el) => el.checked)
      .map((el) => Number(el.dataset.wasteFeedType));
    const typeIds = (checked.length === 0 || checked.length === types.length) ? null : checked;
    input.disabled = true;
    try {
      await api.put('/waste/feed/types', { type_ids: typeIds });
      showToast(t('settings.wasteFeedSaved'), 'success');
    } catch (err) {
      input.checked = !input.checked;
      showToast(errorSentence(err), 'danger');
    } finally {
      input.disabled = false;
    }
  });
}

// --------------------------------------------------------------------------
// Entry point
// --------------------------------------------------------------------------

/** Ein Abschnitt, ein Feed: welcher, sagt `data-part` (registry.js `props.part`). */
export async function render(container: HTMLElement) {
  const part = FEEDS[container.dataset?.part as keyof typeof FEEDS] ? container.dataset.part as keyof typeof FEEDS : 'calendar';
  container.replaceChildren();
  await loadFeed(container, part);
}
