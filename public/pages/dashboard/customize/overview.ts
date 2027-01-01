import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { sameWidgetConfig } from '/utils/dashboard-widgets.ts';
import { popoverMenuHtml } from '/utils/popover-menu.ts';
import { onDesktopStage, renderNewPill } from '../fab.ts';
import { greeting, greetingPeriod, mastheadDateLabel } from '../format.ts';
import { mastheadWeather } from '../weather.ts';
import { foreign } from '../markup.ts';
import type { WeatherData } from '../weather.ts';
import type { DashboardUser, WidgetConfig } from '../widgets.ts';

/* Vorgabe setzen und Zuruecksetzen - die zwei Knoepfe, die die REICHWEITE
 * einer Anordnung aendern. Sie stehen am Desktop in der Anpassen-Leiste und
 * mobil in der Fussnote (R9 M7); beide Stellen verdrahtet derselbe
 * Datenattribut-Handler (`[data-customize-publish]`/`[data-customize-reset]`).
 * Die Ids tragen nur die Knoepfe der Leiste - eine Id gibt es einmal. */
function renderCustomizeScopeActions({ followsDefault = true, canPublish = false, id = false } = {}) {
  const publish = canPublish ? html`
            <button class="btn btn--ghost dashboard-customize-scope-action" data-customize-publish id=${id ? 'dashboard-customize-publish' : nothing}>
              <i data-lucide="users" class="icon-sm" aria-hidden="true"></i>
              ${t('dashboard.customizeSetDefault')}
            </button>` : nothing;
  const reset = followsDefault ? nothing : html`
            <button class="btn btn--ghost dashboard-customize-scope-action" data-customize-reset id=${id ? 'dashboard-customize-reset' : nothing}>
              <i data-lucide="rotate-ccw" class="icon-sm" aria-hidden="true"></i>
              ${t('dashboard.customizeReset')}
            </button>`;
  return html`${publish}${reset}`;
}

/* DER REICHWEITEN-SATZ ALS FUSSNOTE (R9 M7, A7 P1-2). Mobil stand er mit
 * Vorgabe, Zuruecksetzen, Abbrechen und Speichern ueber dem Gruss und brach in
 * drei Zeilen um (y 180-340); das erste Widget begann erst bei y 946 von 844.
 * Unter dem Raster beantwortet er dieselbe Frage ("gilt das fuer alle?") vor
 * dem Tipp auf "Fertig", ohne das Bearbeitete wegzuschieben. Sichtbar nur auf
 * schmaler Buehne (dashboard.css) - breit steht er im Kopf. */
export function renderCustomizeFootnote({ followsDefault = true, canPublish = false, phoneCustomize = false, followsPhoneDefault = true, displayTarget = null }: { followsDefault?: boolean; canPublish?: boolean; phoneCustomize?: boolean; followsPhoneDefault?: boolean; displayTarget?: { id: number; name: string } | null } = {}) {
  if (phoneCustomize) {
    // Im Telefon-Anpassen-Modus: eigener Hinweis und "Wie Desktop"-Knopf (#2109).
    const resetBtn = !followsPhoneDefault ? html`
        <div class="dashboard-customize-footnote__actions">
          <button class="btn btn--ghost dashboard-customize-scope-action" data-customize-phone-reset>
            <i data-lucide="monitor" class="icon-sm" aria-hidden="true"></i>
            ${t('dashboard.customizePhoneReset')}
          </button>
        </div>` : nothing;
    return html`
    <section class="dashboard-customize-footnote" aria-label=${t('dashboard.customizePhoneTitle')}>
      <p>${t('dashboard.customizePhoneScopeHint')}</p>
      ${resetBtn}
    </section>`;
  }
  const allowPublish = canPublish && !displayTarget;
  // Ohne Knopf (folgt der Vorgabe, darf sie nicht setzen) keine leere Leiste.
  const actions = allowPublish || !followsDefault ? renderCustomizeScopeActions({ followsDefault, canPublish: allowPublish }) : null;
  const title = displayTarget ? t('dashboard.customizeDisplayTitle', { name: displayTarget.name }) : t('dashboard.customizeTitle');
  return html`
    <section class="dashboard-customize-footnote" aria-label=${title}>
      ${renderCustomizeScopeHint(followsDefault, { displayTarget })}
      ${actions ? html`<div class="dashboard-customize-footnote__actions">${actions}</div>` : nothing}
    </section>`;
}

/* DIE REICHWEITE IN EINER ZEILE, DER HINTERGRUND DAHINTER (DW-P2-9).
 * Im Kopf standen zwei Saetze rechtsbuendig uebereinander, neben vier
 * Knoepfen - der Kopf las sich wie eine Fussnote. Die Frage im Moment ist
 * "trifft das die anderen?", und die beantwortet der erste Satz; woher der
 * aktuelle Stand kommt (die Vorgabe des Haushalts), steht hinter "Mehr dazu" -
 * dasselbe native `<details>` wie die Erklaerungen der Einstellungen
 * (hintFoldHtml, R22 D13). Ohne Vorgabe gibt es nichts aufzuklappen. */
function renderCustomizeScopeHint(followsDefault: boolean, { phoneCustomize = false, displayTarget = null }: { phoneCustomize?: boolean; displayTarget?: { id: number; name: string } | null } = {}) {
  if (phoneCustomize) return html`<p>${t('dashboard.customizePhoneScopeHint')}</p>`;
  const lead = displayTarget ? t('dashboard.customizeDisplayScopeHint', { name: displayTarget.name }) : t('dashboard.customizeScopeHint');
  const state = displayTarget ? t('dashboard.customizeDisplayFollowsDefault') : t('dashboard.customizeFollowsDefault');
  const more = followsDefault ? html`
      <details class="dashboard-customize-scope__more">
        <summary class="dashboard-customize-scope__summary">${t('settings.hintMore')}<i data-lucide="chevron-down" class="dashboard-customize-scope__icon" aria-hidden="true"></i></summary>
        <p class="dashboard-customize-scope__state">${state}</p>
      </details>` : nothing;
  return html`<p class="dashboard-customize-scope__lead">${lead}</p>${more}`;
}

/* DER KOPF DER UEBERSICHT: Datumszeile mit Werkzeugen, darunter der Large
 * Title ueber die volle Breite (Critique 2026-09-23, P1).
 *
 * Die Werkzeuge standen als eigene Spalte NEBEN dem Grusstapel, und unter
 * ihnen der Stand-Anker mit `flex: 0 0 100%`. Der blaehte die Spalte mobil auf
 * 187px auf; dem Gruss blieben bei 390px 171px, er brach dreizeilig um
 * („Guten / Abend, / Linda"), und der erste Inhalt stand bei 274 von 844px.
 * Jetzt teilen sich Datum und Knoepfe EINE Zeile - dieselbe Bauart wie eine
 * Large-Title-Leiste, deren Knoepfe ueber dem Titel sitzen -, und der Titel
 * hat die ganze Breite. Das Raster dafuer steht in dashboard.css.
 *
 * DER STAND-ANKER („Stand 14:32", Critique R2, A8) gehoert der Wand. Dort
 * beweist er, dass der stille Refresh laeuft, und dort steht er weiter
 * (`.wall__updated`, renderWallSurface). Auf dem Telefon und am Schreibtisch
 * kostete er eine Zeile Kopf fuer eine Frage, die dort niemand stellt: wer die
 * Seite in der Hand hat, laedt sie im Zweifel selbst neu. */
export function renderDashboardOverview(user: DashboardUser | null, editing = false, weather: WeatherData | null = null, scope: { followsDefault?: boolean; canPublish?: boolean; offerNew?: boolean; weatherCard?: boolean; phoneCustomize?: boolean; displayTarget?: { id: number; name: string } | null } = {}) {
  // Wer der Vorgabe des Haushalts folgt, hat nichts zurueckzusetzen; wer sie
  // setzen darf, ist Admin (#827).
  // `offerNew: false` im Fehlerzustand: wie der Speed-Dial dort (#634-Kommentar
  // bei initFab) kein Anlegen in Module, deren Daten nicht geladen sind.
  const { followsDefault = true, canPublish = false, offerNew = true, weatherCard = false, phoneCustomize = false, displayTarget = null } = scope;
  const allowPublish = canPublish && !displayTarget;
  const displayTitle = displayTarget ? t('dashboard.customizeDisplayTitle', { name: displayTarget.name }) : null;
  const dateLabel = mastheadDateLabel();
  // EIN WANDTABLETT BEKOMMT ZWEI KNOEPFE NICHT, WEIL BEIDE NUR SCHEITERN
  // KOENNEN (#1808). "Anpassen" endet in `PUT /preferences`, und ein Display
  // schreibt genau zwei Routen (`DISPLAY_WRITE_ROUTES`, server/display-scopes.js)
  // - die gehoert nicht dazu, mit Absicht: wer an der Kuechenwand vorbeigeht,
  // hat das Geraet bedient, und "aendert keine Einstellungen" ist seit #1209
  // zugesagt. Der Melder ordnete sein Brett um, tippte "Fertig" und bekam eine
  // 403 - die Oberflaeche bot eine Handlung an, die der Server zu Recht
  // verweigert. Die Suche daneben ist derselbe Fall (`search` steht nicht in
  // DISPLAY_SCOPES); die Seitenleiste laesst sie am Display schon weg
  // (shell/router/app-shell.ts), dieser Kopf tat es nicht. Das Brett eines Tabletts ordnet ein
  // Administrator: ueber die Haushaltsvorgabe oder je Display (#1833). Das
  // Tablett selbst schreibt nichts davon.
  const onDisplay = user?.access_scope === 'display';

  return html`
    <section class="dashboard-overview">
      <div class="dashboard-overview__header${editing ? ' dashboard-overview__header--editing' : ''}${editing && displayTarget ? ' dashboard-overview__header--display' : ''}">
        <span class="dashboard-overview__date">${dateLabel}</span>
        <h2 class="dashboard-overview__title dashboard-overview__title--${greetingPeriod()}">${greeting(user!.display_name)}</h2>
        ${mastheadWeather(weather, { card: weatherCard })}
        <div class="dashboard-overview__tools">
          ${editing ? html`
          <!-- Die Beruhigung stand nur im Toast NACH dem Speichern, die
               Unsicherheit sitzt aber DAVOR: während man eine Kachel wegzieht
               und nicht weiß, ob man sie gerade den Kindern wegnimmt (Critique
               2026-08-16). Ein Satz im Anpassen-Modus beantwortet sie im
               richtigen Moment. -->
          <div class="dashboard-customize-scope">
            ${renderCustomizeScopeHint(followsDefault, { phoneCustomize, displayTarget })}
          </div>
          <!-- MOBIL EINE ZEILE: [Abbrechen] Titel [Fertig] (R9 M7, iOS-Muster).
               Der Titel ist nur dort sichtbar (dashboard.css); am Desktop steht
               die Leiste wie bisher neben dem Gruss. Vorgabe und Zuruecksetzen
               stehen mobil mit dem Reichweiten-Satz als Fussnote unter dem
               Raster (renderCustomizeFootnote) - hier bleiben sie fuer die
               breite Buehne. -->
          <div class="dashboard-customize-toolbar" role="toolbar" aria-label=${displayTitle ?? t('dashboard.customizeTitle')}>
            ${phoneCustomize ? nothing : renderCustomizeScopeActions({ followsDefault, canPublish: allowPublish, id: true })}
            <span class="dashboard-customize-toolbar__title" aria-hidden="true">${displayTitle ?? t(phoneCustomize ? 'dashboard.customizePhoneTitle' : 'dashboard.customizeTitle')}</span>
            <button class="btn btn--secondary" id="dashboard-customize-cancel">${t('common.cancel')}</button>
            <button class="btn btn--primary" id="dashboard-customize-save">${t('dashboard.customizeDone')}</button>
          </div>` : nothing}
          <!-- DER EINSTIEG SITZT DA, WO DER AUSSTIEG SITZT (#915). Der Wandmodus
               liess sich nur unter Einstellungen -> Persoenlich -> Darstellung
               einschalten, verlassen aber hier auf der Uebersicht - man ging
               dort hinaus, wo man nicht hineinkam.

               Kein eigener Schalter dafuer, ob dieser Knopf erscheint: er
               laege in denselben Einstellungen, in denen der Modus selbst
               schon steht, und waere ein zweiter Schalter fuer eine Sache.
               Auch keine Regel nach Geraeteform - ein falsch versteckter
               Einstieg ist wieder unauffindbar und verschoebe das Problem nur.
               Er ist ein Icon-Knopf wie der daneben und traegt sich so leise
               wie der.

               Im Anpassen-Modus faellt er weg: dort geht es um die Anordnung
               der Kacheln, und ein Moduswechsel mittendrin wuerfe eine
               ungespeicherte Bearbeitung weg. -->
          <!-- IM ANPASSEN-MODUS GIBT ES KEIN X (Re-Critique 2026-09-27, A7 P2-5).
               Es hiess „Anpassung beenden" und verwarf still - neben
               „Abbrechen" ein zweiter Ausgang mit derselben Folge, aber einem
               Wort, das „fertig" verspricht. Die Leiste hat jetzt genau zwei
               Wege hinaus: Speichern, und Abbrechen mit Rueckfrage, sobald
               etwas zu verlieren ist. -->
          ${editing ? nothing : html`
          <!-- DIE SUCHE MIT EINEM TIPP VON DER UEBERSICHT (Re-Critique
               2026-09-27, A1 P2-6). Mobil lag die globale Suche nur im
               Mehr-Blatt, zwei Tipps tief. Die Kapsel hat keinen Platz fuer
               ein sechstes Ziel (gemessen: 52px je Slot, "Übersicht" und
               "Aufgaben" brechen), also steht sie hier, wo man ankommt - ein
               Icon-Knopf wie die zwei daneben. -->
          ${onDisplay ? nothing : html`<button class="btn btn--secondary btn--icon dashboard-icon-btn" id="dashboard-search"
                  aria-label=${t('nav.search')}
                  title=${t('nav.search')} aria-haspopup="dialog">
            <i data-lucide="search" aria-hidden="true"></i>
          </button>`}
          <button class="btn btn--secondary btn--icon dashboard-icon-btn" id="dashboard-wall-enter"
                  aria-label=${t('dashboard.wallEnter')}
                  title=${t('dashboard.wallEnter')}>
            <i data-lucide="maximize-2" aria-hidden="true"></i>
          </button>
          ${onDisplay ? nothing : html`<button class="btn btn--secondary btn--icon dashboard-icon-btn" id="dashboard-customize-btn"
                  aria-label=${t('dashboard.customize')}
                  title=${t('dashboard.customize')}>
            <i data-lucide="settings-2" aria-hidden="true"></i>
          </button>`}
          ${/* MOBIL IST DAS EIN MENUE (R19, Entscheidung Ulas 2026-10-16): der
               Wand-Modus wandert ins Anpassen-Menue. Drei Icon-Knoepfe ueber dem
               Gruss waren zwei zu viel fuer eine Handlung, die man auf dem
               Telefon fast nie braucht. Unter 768px steht dieses Menue statt
               der beiden Knoepfe davor (dashboard.css), seine Eintraege klicken
               sie - ein Handler je Handlung, je Breite ein Weg. */ nothing}
          ${onDisplay ? nothing : foreign(popoverMenuHtml({
            id: 'dashboard-tools-menu',
            label: t('dashboard.customize'),
            icon: 'settings-2',
            triggerClass: 'btn btn--secondary btn--icon dashboard-icon-btn dashboard-tools-btn',
            items: [
              { action: 'dashboard-customize', icon: 'layout-grid', label: t('dashboard.customizeTitle') },
              { action: 'dashboard-wall', icon: 'maximize-2', label: t('dashboard.wallEnter') },
            ],
          }))}
          ${offerNew && onDesktopStage() ? renderNewPill() : nothing}`}
        </div>
      </div>
    </section>
  `;
}

/** Hat der Anpassen-Modus etwas, das „Abbrechen" wegwerfen wuerde? */
/**
 * DER ANPASSEN-MODUS VERLIERT NICHTS STILL (Re-Critique 2026-09-28, A7 P2-1).
 *
 * Abbrechen fragte seit 2026-09-27 nach, sobald es etwas zu verlieren gab -
 * aber ein Tipp auf "Kalender" in der Tab-Leiste, die Seitenleiste, die
 * Befehlspalette oder Zurueck warfen dieselbe Anordnung wortlos weg. Diese
 * Rueckfrage haengt als Verlassen-Schutz am Router (utils/leave-guard.ts) und
 * ist DIESELBE wie beim Abbrechen: ohne Aenderung kein Dialog, mit Aenderung
 * "Verwerfen?" - und ein Nein bleibt auf der Seite.
 *
 * Rein und mit gereichten Abhaengigkeiten, damit ein Test sie fahren kann.
 * @returns {Promise<boolean>} ob der Wechsel weitergehen darf
 */
export async function customizeLeaveAllowed({ customizing, changed, askDiscard, discard }: { customizing: () => boolean; changed: () => boolean; askDiscard: () => boolean | Promise<boolean>; discard: () => void }) {
  if (!customizing()) return true;
  if (changed()) {
    const confirmed = await askDiscard();
    // Im Dialog kann der Modus schon beendet worden sein (gespeichert):
    // dann gibt es nichts mehr zu verlieren, und der Wechsel darf.
    if (!confirmed && customizing()) return false;
  }
  discard();
  return true;
}

export function customizeHasChanges({ widgetConfig, savedWidgetConfig, glanceVisible, savedGlanceVisible }: { widgetConfig: WidgetConfig[]; savedWidgetConfig: WidgetConfig[]; glanceVisible?: boolean; savedGlanceVisible?: boolean }) {
  return !sameWidgetConfig(savedWidgetConfig, widgetConfig)
    || Boolean(glanceVisible) !== Boolean(savedGlanceVisible);
}

/**
 * Ein Selektor, der „dasselbe" Element nach einem Neuaufbau wiederfindet.
 *
 * Die Flaeche wird bei jeder Anpassen-Geste per setHtml neu gebaut; Elemente
 * ueberleben das nicht, ihre IDENTITAET schon: eine Id, oder eines der
 * data-Attribute, mit denen die Bearbeiten-Knoepfe ihre Kachel nennen. Wo das
 * Attribut die Kachel nicht selbst nennt (Groesse, Verschieben, Griff), grenzt
 * die umgebende Kachel es ein.
 */
export const FOCUS_IDENTITY_ATTRS = [
  'data-widget-size-preset', 'data-widget-size-menu', 'data-widget-move', 'data-widget-drag-handle',
  'data-widget-hide', 'data-widget-show', 'data-widget-options',
  'data-glance-hide', 'data-glance-show',
];
