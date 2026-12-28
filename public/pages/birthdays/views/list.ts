/**
 * Part of the birthdays page; the entry and the order of the parts: birthdays/index.ts.
 */

import type { Birthday } from '../types.ts';
import { stagger } from '/utils/stagger.ts';
import { wireSwipeRows, maybeShowSwipeHint } from '/utils/swipe-row.ts';
import { t, formatMonthYear } from '/i18n.js';
import { dateText } from '/utils/date-format.ts';
import { html, nothing } from 'lit-html';
import { draw, foreign } from '/utils/lit-draw.ts';
import { rowMenuHtml } from '/utils/row-action.ts';
import { readRowHintHtml } from '/utils/read-row.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { redrawList } from '/utils/list-motion.ts';
import { emptyStateHTML as sharedEmptyStateHTML, searchEmptyHTML } from '/utils/empty-state.ts';
import { renderAvatarStack } from '/components/user-multi-select.ts';
import { state, birthdaysHooks } from '../state.ts';
import { mayChangeBirthday, readOnly, CAKE_SVG, ageMeta, countdownLabel, countdownChip, kindLabel, photoAvatar } from '../common.ts';
import { isBirthdayKind } from '/shared/yearly-day-kinds.ts';
import { filteredBirthdays } from '../data.ts';

export function birthdayItemHtml(birthday: Birthday, { next = false } = {}) {
  const chip = countdownChip(birthday);
  const isToday = chip.mod === 'today';
  const isBirthday = isBirthdayKind(birthday.kind);
  const hasNameDay = isBirthday && birthday.next_name_day && Number.isInteger(birthday.name_day_days_until);
  const nameDayMeta = hasNameDay
    ? html`<span class="birthday-item__name-day">${countdownLabel(birthday.name_day_days_until)} · ${dateText(birthday.next_name_day, { weekday: true })} · ${t('birthdays.celebratesNameDay')}</span>`
    : nothing;
  // Wischbedienung (Redesign Runde 4, C-2): auf Touch tragen die beiden
  // Richtungen, was bis dahin zwei Icon-Knoepfe in jeder Zeile trugen - in
  // einer Grouped-Liste die lauteste Stelle des Bildschirms. Auf
  // Zeigergeraeten bleiben die Knoepfe, dort gibt es keine Geste.
  // Bei `calendar: read` faellt BEIDES weg: die zwei Reveal-Flaechen unter der
  // Zeile und die zwei Knoepfe daran. Sie tragen dieselben zwei Handlungen -
  // bearbeiten und loeschen -, und keine davon ist ein Zustand, der ohne sie
  // unlesbar wuerde. Eine Reveal-Flaeche ohne Geste waere ausserdem eine
  // Ankuendigung fuer eine Bedienung, die es nicht gibt.
  //
  // DIE ZEILE TRAEGT IHRE AUSKUNFT NICHT GANZ (#1348). Die Notiz blendet
  // birthdays.css unter 560px Traegerbreite aus, mit Namenstag schon unter
  // 840px - „wer die Notiz sucht, oeffnet den Eintrag". Mit Schreibrecht ist
  // das der Editor (Wisch nach vorn, Stift). Bei `read` wird deshalb die
  // Textspalte selbst zum Knopf, und er oeffnet die Leseansicht
  // (`openBirthdayReadModal`) - ohne ihn waere die Notiz auf dem Telefon
  // unerreichbar, obwohl Lesen genau das ist, was `read` erlaubt.
  //
  // SEIT R8 (H8) AUCH MIT SCHREIBRECHT: dort blieb die Spalte ein `div`, ein
  // Tipp auf die Zeile tat nichts, und der Wisch-Chevron am Zeilenende las
  // sich nach HIG als Disclosure. Jetzt oeffnet derselbe Knopf den Editor -
  // `openBirthdayModal` entscheidet nach Recht zwischen Editor und
  // Leseansicht, wie in Agenda und Kontakten. Nur-Lesende haben ohnehin
  // `.swipe-row--static` und damit keinen Chevron. Gebaut wie
  // die Kontaktzeile (`.contact-item__open`): `.list-row__main--interactive`
  // bringt Knopf-Reset und Zielgroesse mit. Deshalb ist die Metazeile ein
  // `span` - in einem `button` steht nur Phrasing-Inhalt.
  const ro = !mayChangeBirthday(birthday);
  // EIN MEHR-KNOPF (Entscheidung 2026-10-07, utils/row-action.ts): der
  // Tipp auf die Zeile oeffnet den Editor schon, Stift und Papierkorb
  // standen trotzdem in jeder Zeile. Beide sind jetzt Eintraege mit
  // Wort; Wischen bleibt der Zusatzweg.
  const menu = ro ? '' : rowMenuHtml({
    id: `birthday-menu-${birthday.id}`,
    label: t('common.moreActionsNamed', { name: birthday.name }),
    items: [
      { action: 'edit', id: birthday.id, icon: 'pencil', label: t('common.edit') },
      { action: 'delete', id: birthday.id, icon: 'trash-2', label: t('common.delete'), danger: true },
    ],
  });
  return html`
    <div class="swipe-row${ro ? ' swipe-row--static' : ''}" data-swipe-id=${birthday.id}>
      ${ro ? nothing : html`
      <div class="swipe-reveal swipe-reveal--edit swipe-reveal--leading" aria-hidden="true">
        <i data-lucide="pencil" class="icon-md"></i>
        <span>${t('common.edit')}</span>
      </div>
      <div class="swipe-reveal swipe-reveal--delete swipe-reveal--trailing" aria-hidden="true">
        <i data-lucide="trash-2" class="icon-md"></i>
        <span>${t('common.delete')}</span>
      </div>`}
    <article class="list-row birthday-item ${isToday ? 'birthday-item--today' : ''}${next && !isToday ? ' birthday-item--next' : ''}" data-id=${birthday.id} data-md-id=${birthday.id}>
      <div class="birthday-item__media">${photoAvatar(birthday)}</div>
      <button type="button" class="list-row__main list-row__main--interactive" data-open=${birthday.id} data-md-focus>
        <strong class="list-row__name birthday-item__name">
          ${birthday.name}${isToday && isBirthday ? CAKE_SVG : nothing}
        </strong>
        <span class="list-row__meta birthday-item__meta${hasNameDay ? ' birthday-item__meta--with-name-day' : ''}${isBirthday ? '' : ' birthday-item__meta--with-kind'}">
          <span class="birthday-chip birthday-chip--${chip.mod}">${chip.label}</span>
          ${isBirthday ? nothing : html`<span class="birthday-item__kind">${kindLabel(birthday.kind)}</span>`}
          <span class="birthday-item__when">${ageMeta(birthday)}</span>
          ${nameDayMeta}
          ${birthday.notes ? html`<span class="birthday-item__notes">${birthday.notes}</span>` : nothing}
          ${birthday.people?.length ? html`<span class="birthday-item__people">${foreign(renderAvatarStack(birthday.people, { size: 20, maxVisible: 3 }))}</span>` : nothing}
        </span>${ro ? foreign(readRowHintHtml()) : nothing}</button>
      ${ro ? nothing : html`
      <div class="row-actions birthday-item__actions">
        ${foreign(menu)}
      </div>`}
    </article>
    </div>`;
}

/**
 * MONATSGRUPPEN UND DER NAECHSTE (R19, Critique 2026-10-16). Die Liste war
 * eine flache Folge, in der "in 16 Tagen" und "in 330 Tagen" gleich laut
 * standen. Jetzt traegt jeder Monat einen Kopf ("November 2026", wie die
 * Gruppenkoepfe der Aufgaben IN der Liste), und der naechste Geburtstag
 * (`birthday-item--next`) hebt seinen Countdown im Modulton hervor - die
 * Antwort auf die Frage, mit der man die Seite oeffnet.
 *
 * DER KOPF IST EIN REGISTER, ERST WENN ER GRUPPIERT (R21 S9b, Critique a3).
 * Im Seed standen 7 Monatskoepfe ueber 8 Geburtstagen - fast jede Zeile trug
 * einen eigenen Kopf, der nur wiederholte, was ihr Datum schon sagt (224px
 * Chrome bei 390px). Die Koepfe stehen deshalb erst, wenn im Mittel mindestens
 * zwei Geburtstage auf einen Monat kommen; darunter ist die Liste eine Folge
 * nach Naehe, und der naechste fuehrt weiter im Modulton.
 * @param {Array} list nach Naehe sortiert (sortByProximity)
 */
export function birthdayListHtml(list: Birthday[]) {
  const months = new Set(list.map((b) => String(b.next_birthday ?? '').slice(0, 7)).filter(Boolean));
  const grouped = list.length >= 2 * months.size;
  let month = '';
  return html`${list.map((birthday, i) => {
    const key = String(birthday.next_birthday ?? '').slice(0, 7);
    const head = grouped && key && key !== month
      ? html`<h2 class="list-group__title birthdays-month">${formatMonthYear(key.slice(0, 4), key.slice(5, 7))}</h2>`
      : nothing;
    if (key) month = key;
    return html`${head}${birthdayItemHtml(birthday, { next: i === 0 })}`;
  })}`;
}

export function emptyStateHtml() {
  // `cake` ist dasselbe Zeichen wie CAKE_SVG - das Inline-SVG oben ist die
  // Lucide-Torte, von Hand kopiert, damit sie neben einem Namen stehen kann.
  // Im Leerzustand nimmt der Renderer den Lucide-Namen direkt.
  // Der EINE Leerzustand einer leeren Suche (R19) - hier stand nur der Satz
  // „Keine Ergebnisse gefunden." ohne Begriff und ohne Ausweg.
  if (state.query.trim()) {
    return html`${foreign(searchEmptyHTML({ query: state.query, resetAttrs: { id: 'birthdays-reset-search' } }))}`;
  }
  if (state.onlyMine && state._userId != null) {
    return html`${foreign(sharedEmptyStateHTML({
      icon: 'cake',
      title: t('birthdays.onlyMineEmptyTitle'),
      action: { label: t('birthdays.onlyMineReset'), attrs: { id: 'birthdays-reset-only-mine' } },
    }))}`;
  }
  // Bei `calendar: read` gehen mit dem CTA auch Beschreibung und Hinweis
  // (#1348): „Füge einen Geburtstag hinzu" und „Trage Geburtstage ein" laden
  // zu einer Handlung ein, die es hier nicht gibt. Der Titel bleibt als
  // Auskunft ueber den Zustand (Regel fuer alle Pakete aus #1265).
  const ro = readOnly();
  return html`${foreign(sharedEmptyStateHTML({
    icon: 'cake',
    title: t('birthdays.emptyTitle'),
    description: ro ? '' : t('birthdays.emptyDescription'),
    hint: ro ? '' : t('emptyHint.birthdays'),
    action: ro ? null : { label: t('birthdays.addButton'), attrs: { id: 'birthdays-empty-cta' } },
  }))}`;
}

/**
 * @param {{repaint?: boolean}} [opts] nach einer Datenaenderung (Speichern,
 *   Import) zeichnet die Detailspalte den gewaehlten Geburtstag neu.
 */
const BIRTHDAY_ROW = '.swipe-row[data-swipe-id]';

/* `motion: true` setzt, wer die DATEN geaendert hat (angelegt, gespeichert,
 * geloescht, per "Rueckgaengig" zurueckgeholt): die neue Zeile zieht auf, und
 * was dadurch die Stelle wechselt, gleitet (utils/list-motion.ts). Die Suche
 * zeichnet ohne Bewegung neu - dort wechselt die Frage, nicht die Liste. */
export function renderList({ repaint = false, motion = false } = {}) {
  const host = state._container!.querySelector('#birthdays-list');
  if (!host) return;
  if (motion) redrawList(host, () => drawList(host, { repaint }), { selector: BIRTHDAY_ROW, keyAttr: 'data-swipe-id' });
  else {
    drawList(host, { repaint });
    stagger(host.querySelectorAll('.birthday-item'), { host });
  }
}

function drawList(host: Element, { repaint = false } = {}) {
  if (state.loading) {
    host.setAttribute('aria-busy', 'true');
    draw(host, html`${foreign(renderSkeletonList({ rows: 6, lines: 2 }))}`);
    return;
  }
  host.removeAttribute('aria-busy');
  const list = filteredBirthdays();
  if (!list.length) {
    draw(host, emptyStateHtml());
    host.querySelector('#birthdays-empty-cta')?.addEventListener('click', () => birthdaysHooks.openBirthdayModal({ mode: 'create' }));
    host.querySelector('#birthdays-reset-search')?.addEventListener('click', () => {
      state.query = '';
      state._search?.clear();
      renderList();
      state._search?.input?.focus();
    });
    host.querySelector('#birthdays-reset-only-mine')?.addEventListener('click', () => {
      state.onlyMine = false;
      const chip = state._container?.querySelector<HTMLElement>('#birthdays-only-mine');
      if (chip) {
        chip.classList.remove('filter-chip--active');
        chip.setAttribute('aria-pressed', 'false');
        chip.focus();
      }
      renderList();
    });
    if (window.lucide) window.lucide.createIcons({ el: host });
    state._md?.refresh();
    return;
  }

  draw(host, birthdayListHtml(list));

  // Der Nudge-Hinweis gehoert zur GESTE und steht deshalb in deren Verdrahtung:
  // bei `calendar: read` gibt es keine Geste, und der Hinweis wuerde eine
  // Bedienung ankuendigen, die es nicht gibt - dazu einen der drei Hinweis-
  // Kredite aus dem localStorage verbrauchen (SWIPE_HINT_MAX in swipe-row.js).
  wireBirthdaySwipe(host);
  // Markierung neu setzen; ist der gewaehlte Geburtstag weg (geloescht,
  // weggesucht), faellt die Spalte auf den naechsten Eintrag (master-detail.js).
  state._md?.refresh({ repaint });
}

/**
 * Wischbedienung der Liste (Redesign Runde 4, C-2). Dieselben zwei Aktionen,
 * die auf Zeigergeräten als Knöpfe in der Zeile stehen - zum Zeilenanfang hin
 * wischen bearbeitet, zum Zeilenende hin löscht.
 *
 * Das Bearbeiten federt zurück: es öffnet nur einen Dialog und die Zeile bleibt.
 * Das Löschen nimmt die Zeile weg, also läuft seine Fläche zur vollen Breite
 * (#1804); widerrufbar bleibt es fünf Sekunden (`scheduleUndoableDelete`).
 */
export function wireBirthdaySwipe(host: Element) {
  // BEI `calendar: read` BLEIBT DIE VERDRAHTUNG AUS. Die Geste hat kein
  // Markup, das man wegnehmen koennte, und ein Riegel erst im Ende-Handler
  // waere zu spaet - die Zeile ist dann schon weggewischt. Beide Seiten dieser
  // Liste schreiben (der Wisch zum Zeilenanfang oeffnet das Formular, der zum
  // Zeilenende loescht), es bleibt also keine Lese-Seite uebrig wie in
  // tasks.js - deshalb faellt der Aufruf ganz weg.
  //
  // DER RUECKGABEWERT IST FUER DIE MESSUNG DA und kostet nichts: kein Aufrufer
  // liest ihn. Dass eine Seite der Geste verdrahtet wurde, ist sonst nirgends
  // sichtbar (dieselbe Bauart wie `wireSwipeGestures` in tasks.js).
  const ro = readOnly();
  const optionen = {
    // Eine Zeile ohne Recht (`mayChangeBirthday`) traegt keine Geste.
    card: '.swipe-row:not(.swipe-row--static) .birthday-item',
    trailing: ro ? null : {
      reveal: '.swipe-reveal--delete',
      flyOut: true,
      run: (row: HTMLElement) => birthdaysHooks.deleteBirthday(Number(row.dataset.swipeId)),
    },
    leading: ro ? null : {
      reveal: '.swipe-reveal--edit',
      run: (row: HTMLElement) => {
        const birthday = state.birthdays.find((item) => item.id === Number(row.dataset.swipeId));
        if (birthday) birthdaysHooks.openBirthdayModal({ mode: 'edit', birthday });
      },
    },
  };
  if (!ro) {
    wireSwipeRows(host, optionen);
    maybeShowSwipeHint(host);
  }
  return optionen;
}
