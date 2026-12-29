import { html, nothing } from 'lit-html';
import { t } from '/i18n.js';
import { getReadableTextColor } from '/utils/color.ts';
import { relativeDateLabel } from '/utils/day-label.ts';
import { daysFromTodayText } from '/utils/date-format.ts';
import { initials } from '/utils/initials.ts';
import { countdownPhrase, countdownRank } from '/utils/countdown.ts';
import { dateAndCount, fillMore, fillRows, listMoreLine, listRowCap, listTotal, tileSpan } from '../tile-grid.ts';
import { widgetEmpty, widgetHeader, widgetRows } from '../tile-parts.ts';
import { lazyImage } from '../markup.ts';
import { COUNTDOWN_MODULE, visibleCountdowns } from '../widgets.ts';

export interface Birthday {
  id?: number | null;
  name: string;
  days_until: number;
  next_date?: string | null;
  next_birthday?: string | null;
  next_age?: number | null;
  kind?: string;
  family_user_color?: string | null;
  photo_data?: string | null;
}

export interface Countdown {
  id: number | string;
  source: 'event' | 'task' | 'document';
  title: string;
  date: string;
  days_until: number;
  color?: string | null;
  icon?: string | null;
  person_name?: string | null;
}

export function renderUpcomingBirthdays(allBirthdays: Birthday[], size: string, total: number | null = null) {
  // Der Vorrat kommt fuer die groesste Fassung vom Server (routes/dashboard.js);
  // was davon erscheint, entscheidet die Kachel. Die Badge zaehlte hier die
  // gezeigten Zeilen und sagte damit „5" bei acht anstehenden Anlaessen - jetzt
  // nennt sie `birthdayTotal`, und der Rest steht als Fusszeile da (listTotal).
  const cap = listRowCap(size);
  const fill = fillRows(allBirthdays.length, cap);
  const birthdays = allBirthdays.slice(0, cap + fill);
  const span = tileSpan((s: string, k = 0) => ({ items: allBirthdays.length, total: listTotal(total, allBirthdays.length), cap: listRowCap(s) + k }), size, fill);
  if (!birthdays.length) {
    return html`<div class="widget widget--birthdays" ${span}>
      ${widgetHeader('birthdays', t('nav.birthdays'), 0, '/birthdays')}
      ${widgetEmpty(t('dashboard.noBirthdays'))}
    </div>`;
  }

  const items = birthdays.map((b: Birthday, index) => {
    // "in 9 Tagen" wie im Geburtstagsmodul (R23, D11), nicht "9 Tage".
    const daysLabel = daysFromTodayText(b.days_until);
    // Familien-Geburtstage tragen die Identitaetsfarbe des Mitglieds - dieselbe
    // Farbsprache wie die Familien-Kachel daneben; vorher trug hier jede Zeile
    // die Modul-Toenung, und dieselbe Person war in einer Kachel leuchtend und
    // in der naechsten grau (Etappe 4, Critique 2026-08-17). Kontakte OHNE
    // Verknuepfung behalten die Toenung: sie haben keine Identitaetsfarbe, und
    // eine erfundene (Hash) spraeche die Farbsprache der Familie fuer Fremde.
    const avatarStyle = b.family_user_color
      ? `background-color:${b.family_user_color};color:${getReadableTextColor(b.family_user_color)}`
      : nothing;
    const occasionLabel = b.kind === 'name_day'
      ? t('birthdays.nameDay')
      : b.kind && b.kind !== 'birthday'
        ? (b.next_age != null && b.next_age > 0
          ? t('birthdays.yearsCount', { count: b.next_age })
          : t(b.kind === 'anniversary' ? 'birthdays.kindAnniversary' : b.kind === 'memorial' ? 'birthdays.kindMemorial' : 'birthdays.kindOther'))
        : b.next_age != null
          ? t('birthdays.turnsAge', { age: b.next_age })
          : '';
    return html`
      <div class="list-row birthday-widget-item" data-route=${b.id != null ? `/birthdays?open=${encodeURIComponent(String(b.id))}` : '/birthdays'} role="button" tabindex="0" ?data-fill-row=${index >= cap}>
        <div class="list-row__lead birthday-widget-item__avatar" style=${avatarStyle}>
          ${b.photo_data ? lazyImage(b.photo_data) : html`<span>${initials(b.name)}</span>`}
        </div>
        <div class="list-row__main birthday-widget-item__body">
          <div class="list-row__name birthday-widget-item__name">${b.name}</div>
          <div class="list-row__meta birthday-widget-item__meta">${dateAndCount(relativeDateLabel(b.next_date ?? b.next_birthday), daysLabel)}</div>
        </div>
        ${occasionLabel ? html`<div class="list-row__end birthday-widget-item__age">${occasionLabel}</div>` : nothing}
      </div>
    `;
  });

  const gesamt = listTotal(total, allBirthdays.length);
  return html`<div class="widget widget--birthdays" ${span}>
    ${widgetHeader('birthdays', t('nav.birthdays'), gesamt, '/birthdays')}
    <div class="widget__body widget__body--rows">${widgetRows(items)}${listMoreLine('dashboard.birthdaysMore', gesamt - Math.min(birthdays.length, cap), fill)}</div>
  </div>`;
}

/* DIE KACHEL AUS #647. Sie steht bewusst direkt hinter den Geburtstagen: es ist
 * dieselbe Form - eine nach Nähe sortierte Liste aus „was" und „noch so lange" -
 * und der Thread hat genau das als Auflösung vorgeschlagen, statt eines zweiten
 * Systems neben Kalender und Aufgaben (@jamespurnama1).
 *
 * ZWEI QUELLEN, EINE LISTE, UND MAN SIEHT WELCHE. Ein Termin und eine Aufgabe
 * zählen gleich herunter, führen aber woanders hin: das Icon der Zeile ist das
 * des Termins (Yuvomi-eigenes Feld) bzw. das Aufgabenzeichen, und der Klick
 * öffnet das jeweilige Modul. Ohne diesen Unterschied wäre die Liste eine
 * dritte Sorte Eintrag, und genau die sollte es nicht geben.
 *
 * Der Rang ist die Nähe, nicht die Herkunft (sortiert der Server). Was vorbei
 * ist, kommt eine Nachfrist lang weiter an und steht dann ganz oben - seine
 * Tageszahl ist negativ. Wie lange und für wen, entscheidet der Server; die
 * Kachel nimmt die Liste, wie sie kommt (siehe services/countdowns.js). */
export function renderCountdowns(allItems: Countdown[], size: string, total: number | null = null) {
  const shown = visibleCountdowns(allItems);
  const cap = listRowCap(size);
  const fill = fillRows(shown.length, cap);
  const items = shown.slice(0, cap + fill);
  // Kein Leerzustand: ohne Countdown ist die Kachel nicht leer, sondern nicht
  // vorhanden (isWidgetModuleEnabled). Diese Zeile ist der Notausgang für den
  // Fall, dass die Verfügbarkeit und die Daten auseinanderlaufen.
  if (!items.length) return nothing;

  const rows = items.map((c: Countdown, index) => {
    const phrase = countdownPhrase(c.days_until);
    const label = phrase.count === undefined ? t(phrase.key) : t(phrase.key, { count: phrase.count });
    // Sagt der Zaehler rechts schon „Heute"/„Morgen", traegt die Zeile kein
    // zweites (#1454).
    const when = relativeDateLabel(c.date);
    // Die Person trennt zwei Reisepässe im Haushalt (#1705); sie steht mit dem
    // Datum in der einen Metazeile, die feste Zeilenhöhe bleibt.
    const metaText = [when && when !== label ? when : '', c.person_name || ''].filter(Boolean).join(' · ');
    const meta = metaText ? html`<div class="list-row__meta countdown-item__meta">${metaText}</div>` : nothing;
    // Die Farbe des Termins trägt die Zeile als schmale Marke - dieselbe
    // Zuordnung, die er im Kalender hat. Aufgaben und Dokumente haben keine, sie
    // bekommen den Modulton.
    const accent = c.color
      ? `--countdown-accent:${c.color}`
      : `--countdown-accent:var(--module-${COUNTDOWN_MODULE[c.source]}, var(--color-accent))`;
    /* DIE ZEILE TRIFFT IHR OBJEKT, nicht sein Modul - wie jede andere Zeile des
     * Dashboards. Sie führte auf `/tasks` bzw. `/calendar`, und damit landete
     * „Führerschein verlängern, ca. 3 Jahre" in einer ungefilterten Liste, in
     * der ein Eintrag von 2029 praktisch unauffindbar ist: die Zeile versprach
     * ein Objekt und lieferte ein Modul.
     *
     * Die Aufgabe hängt sich an denselben Quick-Action-Griff wie die Zeilen des
     * Aufgaben-Widgets (`data-task-id`, ausgewertet in `wireLinks`), der Termin
     * an dieselbe Deep-Link-Route wie die Zeilen des Kalender-Widgets, das
     * Dokument an den Betrachter seiner Seite. Wichtig ist beim Termin das Datum: `c.date` ist das NÄCHSTE
     * Vorkommen, nicht der Serienstart - ohne es öffnete eine jährliche
     * Verlängerung ihr Blatt Jahre in der Vergangenheit. */
    const route = c.source === 'document'
      ? `/documents?open=${encodeURIComponent(String(c.id))}`
      : `/calendar?open=${encodeURIComponent(String(c.id))}&date=${encodeURIComponent(c.date)}`;
    const isTask = c.source === 'task';
    return html`
      <div class="list-row countdown-item" role="button" tabindex="0"
           data-task-id=${isTask ? String(c.id) : nothing} data-task-title=${isTask ? c.title : nothing}
           data-route=${isTask ? nothing : route} style=${accent} ?data-fill-row=${index >= cap}>
        <span class="list-row__lead countdown-item__icon" aria-hidden="true">
          <i data-lucide="${c.icon || 'calendar'}"></i>
        </span>
        <div class="list-row__main countdown-item__body">
          <div class="list-row__name countdown-item__title">${c.title}</div>
          ${meta}
        </div>
        <div class="list-row__end countdown-item__days countdown-item__days--${countdownRank(c.days_until)}">${label}</div>
      </div>
    `;
  });

  /* SIEGEL UND KOPFBAND SPRECHEN JETZT DENSELBEN TON, und der Ton ist der der
   * Übersicht. Hier stand `'calendar'`: ein teal Kalendersiegel in einem
   * violetten Kopfband, weil `.widget--countdown` als einzige der vierzehn
   * Kacheln kein `--widget-accent` bekommen hatte und auf den App-Akzent
   * zurückfiel. Genau der Fehler, den der `sealSlug`-Parameter verhindern soll -
   * er war gesetzt, die Gegenseite im Stylesheet fehlte.
   *
   * `dashboard` und nicht `calendar`, weil die Kachel mehrere Quellen hat und
   * keiner von ihnen gehört; in der Messung kamen drei von fünf Zeilen aus den
   * Aufgaben. Dieselbe Antwort wie beim Wetter, das aus demselben Grund
   * `--module-dashboard` trägt: eine Kachel ohne Modul gehört der Seite. */
  /* WAS NICHT PASST, WIRD GENANNT. Die Kachel schnitt still ab - zweimal sogar:
   * der Server bei fünf, die Kachel je nach Größe bei drei. Wer sechs Dinge
   * markiert hatte, sah fünf und nichts, das auf den sechsten hinwies; die
   * Kachel sah dabei vollständig aus.
   *
   * Gezählt wird gegen die SERVER-Gesamtzahl, nicht gegen die geladene Liste:
   * sonst verschwiege die Zeile genau den Schnitt, der weiter oben passiert
   * ist. Fehlt sie (älterer Server, Fehlerpfad), fällt sie auf die geladene
   * Länge zurück - dann stimmt sie wenigstens für den Kachelschnitt. */
  const gesamt = Number.isFinite(Number(total)) ? Number(total) : shown.length;
  const rest = Math.max(0, gesamt - Math.min(items.length, cap));
  const more = rest > 0
    ? html`<p class="countdown-more" ${fillMore(fill, rest, 'dashboard.countdownMore')}>${t('dashboard.countdownMore', { count: rest })}</p>`
    : nothing;

  const span = tileSpan((s: string, k = 0) => ({ items: shown.length, total: gesamt, cap: listRowCap(s) + k }), size, fill);
  return html`<div class="widget widget--countdown" ${span}>
    ${widgetHeader('countdown', t('dashboard.countdownTitle'), gesamt, null, null, 'dashboard')}
    <div class="widget__body widget__body--rows">${widgetRows(rows)}${more}</div>
  </div>`;
}
