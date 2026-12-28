/**
 * Module: default people for appointments that are already there (phase 4, R2)
 * Purpose: Eine Aktion für alle Konten, nicht je Kalender: jeder Kalender mit
 *          Standard-Zuweisung füllt seine eigenen, noch unzugewiesenen Termine (#1154). Die
 *          Zahl kommt vor der Rückfrage vom Server, weil sich die Aktion nur Termin für Termin
 *          zurücknehmen lässt.
 *
 * Dazu Termine, die vor #1306 in einen anderen Kalender desselben Kontos umgezogen sind und noch
 * dessen Person tragen (#1307). Sie lassen sich in den Daten nicht von einem Kalender trennen,
 * dessen Standard-Person später umgestellt wurde - deshalb listet die Rückfrage sie einzeln
 * ("Titel, Datum, X -> Y"), der Admin wählt ab, was bleiben soll, und nur die abgehakten gehen mit
 * der Bestätigung zurück.
 * Dependencies: lit-html, /api.js, /components/modal/index.ts
 */
import { html, nothing } from 'lit-html';
import { api } from '/api.js';
import { t } from '/i18n.js';
import { draw, type Markup } from '/utils/lit-draw.ts';
import { showToast } from '/utils/toast-show.ts';
import { dateText, dateTimeText } from '/utils/date-format.ts';
import { beginModalOpen, closeModal, confirmModal, openModal } from '/components/modal/index.ts';
import { withBusy } from '/utils/tactile.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import type { ApiError } from './common.ts';

type MovedEvent = {
  event_id: number;
  title?: string | null;
  start_datetime?: string | null;
  all_day?: number | boolean;
  calendar_name?: string | null;
  from_name?: string | null;
  to_name?: string | null;
  from_user_ids: number[];
  to_user_ids: number[];
};

type Preview = {
  count?: number;
  token?: string | null;
  moved?: MovedEvent[];
  moved_total?: number;
  moved_offset?: number;
  moved_next?: string | null;
};

/**
 * Eine Seite der Vorschau: `count` Termine ohne Zuweisung (werden pauschal gefüllt), `moved` die
 * Einträge dieser Seite, `total`/`offset` für "Termine N bis M von X", `next` gibt es eine weitere.
 */
type Page = {
  count: number;
  token: string | null;
  moved: MovedEvent[];
  total: number;
  offset: number;
  next: string | null;
};

type Move = { event_id: number; from_user_ids: number[]; to_user_ids: number[] };

type Choice = { action: 'apply'; moves: Move[] } | { action: 'next' };

const ENDPOINT = '/calendar/external-calendars/default-assignee-backfill';

/** Wires the button of the section. The question stands OUTSIDE of withBusy: otherwise the dialog would give the focus back to a disabled button. */
export function bindDefaultAssigneeBackfill(container: HTMLElement) {
  const btn = container.querySelector<HTMLButtonElement>('#sync-default-assignee-backfill-btn');
  if (!btn) return;

  // Eine Seite der Vorschau holen. Wer währenddessen wegnavigiert, bekommt die
  // Rückfrage nicht über eine fremde Seite gelegt - bestätigt würde sonst eine
  // Aktion, deren Seite gar nicht mehr offen ist.
  const loadPage = async (after: string | null, wish: AbortSignal): Promise<Page | null> => {
    let data: Preview = {};
    try {
      await withBusy(btn, async () => {
        const query = after ? `?moved_after=${encodeURIComponent(after)}` : '';
        data = (await api.get(`${ENDPOINT}${query}`)).data ?? {};
      });
    } catch (err) {
      if (!wish.aborted) showToast(errorSentence(err), 'danger');
      return null;
    }
    const moved = Array.isArray(data.moved) ? data.moved : [];
    return {
      count: data.count ?? 0,
      token: data.token ?? null,
      moved,
      total: Number.isInteger(data.moved_total) ? data.moved_total! : moved.length,
      offset: Number.isInteger(data.moved_offset) ? data.moved_offset! : 0,
      next: typeof data.moved_next === 'string' ? data.moved_next : null,
    };
  };

  // Zahl und Fingerabdruck der gezählten Menge gehen mit: hat sich die Menge
  // seit der Zählung geändert - auch bei gleicher Größe (#1171) -, weist der
  // Server mit 409 ab, statt mehr oder andere Termine zu füllen, als die
  // Rückfrage genannt hat. Jeder abgehakte Umzug nennt Termin, bisherige und
  // neue Person, so wie die Liste ihn gezeigt hat (#1307).
  const apply = async (page: Page, moves: Move[]) => {
    let ok = false;
    await withBusy(btn, async () => {
      try {
        const res = await api.post(ENDPOINT, { expected_count: page.count, expected_token: page.token, moves });
        showToast(t('settings.sync.backfillDone', { count: res.data?.assigned ?? 0 }), 'success');
        ok = true;
      } catch (err) {
        if ((err as ApiError).status === 409) showToast(t('settings.sync.backfillChanged'), 'warning');
        else showToast(errorSentence(err), 'danger');
      }
    });
    return ok;
  };

  btn.addEventListener('click', async () => {
    const wish = beginModalOpen();
    let page = await loadPage(null, wish);
    if (!page || wish.aborted) return;
    if (page.count === 0 && page.moved.length === 0) {
      showToast(t('settings.sync.backfillNone'));
      return;
    }
    if (page.moved.length === 0) {
      const confirmed = await confirmModal(t('settings.sync.backfillQuestion', { count: page.count }), {
        confirmLabel: t('settings.sync.backfillConfirm'),
        detail: t('settings.sync.backfillDetail'),
      });
      if (confirmed) await apply(page, []);
      return;
    }

    // Seite für Seite (#1307): bestätigt wird je Seite, "Nächste anzeigen"
    // blättert ohne Übernehmen weiter. Der Zeiger zeigt hinter den letzten
    // gezeigten Termin - abgewählte bleiben davor liegen und halten die nächste
    // Seite nicht auf.
    for (;;) {
      const choice = await pickMovedCandidates(page);
      if (!choice) return;
      if (choice.action === 'apply' && !(await apply(page, choice.moves))) return;
      if (!page.next) return;
      const further = beginModalOpen();
      page = await loadPage(page.next, further);
      if (!page || further.aborted || page.moved.length === 0) return;
    }
  });
}

function movedCandidateMeta(entry: MovedEvent): string {
  const value = String(entry.start_datetime || '');
  const timed = !entry.all_day && value.length > 10;
  const when = timed ? dateTimeText(value) : dateText(value);
  return [when, entry.calendar_name].filter(Boolean).join(' · ');
}

const movedRow = (entry: MovedEvent, index: number): Markup => html`
  <label class="backfill-moved__item">
    <input type="checkbox" data-index="${index}" checked>
    <span class="backfill-moved__body">
      <span class="backfill-moved__title">${entry.title || ''}</span>
      <span class="backfill-moved__meta">${movedCandidateMeta(entry)}</span>
      <span class="backfill-moved__change">${t('settings.sync.backfillMovedChange', { from: entry.from_name ?? '', to: entry.to_name ?? '' })}</span>
    </span>
  </label>`;

/**
 * Die Rückfrage mit Einzelliste (#1307), eine Seite. Alle umgezogenen Termine
 * sind vorausgewählt; abgewählt bleibt ein Termin, wie er ist. Null bei Abbruch.
 */
function pickMovedCandidates({ count, moved, total, offset, next }: Page): Promise<Choice | null> {
  return new Promise<Choice | null>((resolve) => {
    let resolved = false;
    const finish = (value: Choice | null) => {
      if (resolved) return;
      resolved = true;
      closeModal({ force: true });
      resolve(value);
    };
    // Der Hinweis nennt die Seite und die beiden Knöpfe - nur, solange es eine
    // nächste Seite gibt. Die letzte Seite zeigt den Rest ohne ihn.
    const paged = Boolean(next) && total > moved.length;

    openModal({
      pointerDeadTime: true,
      title: t('settings.sync.backfillTitle'),
      size: 'md',
      mount: (body: HTMLElement) => draw(body, html`
        <form id="backfill-review-form" class="backfill-review" novalidate>
          ${count > 0 ? html`
            <section class="backfill-review__part">
              <h3 class="backfill-review__heading">${t('settings.sync.backfillFillCount', { count })}</h3>
              <p class="modal-confirm__detail">${t('settings.sync.backfillDetail')}</p>
            </section>` : nothing}
          <fieldset class="backfill-review__part backfill-moved" aria-describedby="backfill-moved-hint">
            <legend class="backfill-review__heading">${t('settings.sync.backfillMovedTitle')}</legend>
            <p class="modal-confirm__detail" id="backfill-moved-hint">${t('settings.sync.backfillMovedHint')}</p>
            ${paged ? html`
              <p class="modal-confirm__detail backfill-moved__partial">${t('settings.sync.backfillMovedPartial', { first: offset + 1, last: offset + moved.length, total })}</p>` : nothing}
            ${moved.length > 1 ? html`
              <label class="form-check backfill-moved__all">
                <input type="checkbox" id="backfill-moved-all" checked>
                <span>${t('settings.sync.backfillMovedAll')}</span>
              </label>` : nothing}
            <div class="backfill-moved__list">${moved.map(movedRow)}</div>
          </fieldset>
          <div class="modal-panel__footer modal-panel__footer--plain">
            <button type="button" class="btn btn--secondary" id="backfill-review-cancel">${t('common.cancel')}</button>
            ${next ? html`<button type="button" class="btn btn--secondary" id="backfill-review-next">${t('settings.sync.backfillMovedNext')}</button>` : nothing}
            <button type="submit" class="btn btn--primary" id="backfill-review-ok">${t('settings.sync.backfillConfirm')}</button>
          </div>
        </form>`),
      onClose: () => finish(null),
      onSave(panel) {
        const form = panel.querySelector('#backfill-review-form');
        const all = panel.querySelector('#backfill-moved-all');
        const ok = panel.querySelector('#backfill-review-ok');
        const boxes = [...panel.querySelectorAll('.backfill-moved__list input[type="checkbox"]')];

        // Ohne leere Termine und ohne Haken gäbe es nichts zu tun.
        const sync = () => {
          const checked = boxes.filter((b) => b.checked).length;
          if (all) {
            all.checked = checked === boxes.length;
            all.indeterminate = checked > 0 && checked < boxes.length;
          }
          ok.disabled = count === 0 && checked === 0;
        };
        all?.addEventListener('change', () => {
          for (const box of boxes) box.checked = all.checked;
          sync();
        });
        panel.querySelector('.backfill-moved__list').addEventListener('change', sync);
        panel.querySelector('#backfill-review-cancel').addEventListener('click', () => finish(null));
        panel.querySelector('#backfill-review-next')?.addEventListener('click', () => finish({ action: 'next' }));
        form.addEventListener('submit', (event: Event) => {
          event.preventDefault();
          if (ok.disabled) return;
          finish({
            action: 'apply',
            moves: boxes.filter((b) => b.checked).map((b) => {
              const entry = moved[Number(b.dataset.index)];
              // Mengen (#1897): genau die Personen, die die Vorschau gezeigt hat.
              return { event_id: entry.event_id, from_user_ids: entry.from_user_ids, to_user_ids: entry.to_user_ids };
            }),
          });
        });
        sync();
      },
    });
  });
}
