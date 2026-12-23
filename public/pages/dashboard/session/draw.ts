/** Drawing the overview shell and rebuilding it from the layout. */
import type { OverviewSession, WireNoteCategoryOverflow } from './types.ts';
import { refitTodayStage, renderTodayCockpit } from '../today/cockpit.ts';
import { captureRebuildFocus, captureTileRects, playGridShift, playTileFlip, restoreFocusAfterRebuild, todayFocusFallbacks, visibilityKey } from '../rebuild.ts';
import { isWidgetModuleEnabled } from '../widgets.ts';
import { draw, isEmptyMarkup } from '../markup.ts';
import { greetingPeriod } from '../format.ts';
import { renderCustomizeFootnote, renderDashboardOverview } from '../customize/overview.ts';
import { mountExtensionWidgets, renderDashboardError, renderDashboardLayout } from '../layout.ts';
import { familyManageHref } from '../tiles/family.ts';
import { rebuildWall, takeWallFocusIntent } from '../wall/surface.ts';
import { mergePhoneDisplayCfg } from '../customize/controls.ts';
import { carryTileSizes, onPhoneStage } from '../tile-grid.ts';
import { setCustomizeFabHidden } from '../fab.ts';
import { swapContent } from '/utils/content-swap.ts';
import { createPendingIcons, measurePhoneProgram, replaceProgramSheet } from '../today/program.ts';
import { wireLinks } from '../links.ts';
import { wireFastingWidget } from '../tiles/health.ts';
import { wireRecipeThumbs } from '/utils/recipe-thumb.ts';
import { wireNoteCategoryOverflow } from '/utils/note-category-overflow.ts';
import { getNumberFormat, t } from '/i18n.js';
import { wireWeatherRefresh } from '../weather.ts';
import { enterWallMode } from '/utils/wall-mode.ts';
import { openSearch } from '/shell/navigation.ts';
import { showToast } from '/utils/toast-show.ts';
import { overviewState } from '../state.ts';
import { html, nothing } from 'lit-html';

export function installDraw(ses: OverviewSession): void {
  ses.dashboardShellHtml = function dashboardShellHtml(displayCfg, { phoneCustomize = false, followsPhoneDefault = true } = {}) {
    // Signature-„Heute"-Masthead: Begrüßung und Glance-Cockpit teilen sich EIN
    // erhöhtes Material-Band (statt zweier gestapelter gerahmter Kästen). Die
    // inneren Sections sind entrahmt; das Band trägt Rahmen/Schatten/Tönung.
    // Fehlt das Cockpit (alle Domänen als Widgets sichtbar → kein Glance-Inhalt),
    // kollabiert das Band per --slim auf eine schlanke Gruß-Leiste statt ein
    // großes leeres Rechteck zu zeigen (Critique R3 P1).
    const cockpitHtml = (ses.glanceVisible || ses.isCustomizing) ? renderTodayCockpit(ses.data, displayCfg, ses.isCustomizing) : nothing;
    ses.drawnCockpit = cockpitHtml;
    ses.drawnVisibility = visibilityKey(displayCfg, ses.glanceVisible);
    const mastheadSlim = isEmptyMarkup(cockpitHtml) ? ' dashboard-masthead--slim' : '';
    // Kein Wetter-Echo: die Masthead-Zeile spricht nur, wenn die Wetter-Karte
    // nicht ohnehin im Raster sichtbar ist (Opt-in fürs Wandtablet).
    // Eine nicht verfuegbare Karte steht nicht im Raster, spricht auch auch
    // nicht fuer die Zeile.
    const weatherCardShown = displayCfg.some((w) => w.id === 'weather' && w.visible) && isWidgetModuleEnabled('weather');
    return html`
      <section class="dashboard-masthead dashboard-masthead--${greetingPeriod()}${mastheadSlim}">
        ${renderDashboardOverview(ses.user, ses.isCustomizing, ses.weather, { followsDefault: ses.followsDefault, canPublish: ses.canPublish, weatherCard: weatherCardShown, phoneCustomize })}
        ${cockpitHtml}
      </section>
      ${renderDashboardLayout(displayCfg, ses.data, ses.weather, ses.currency, { editing: ses.isCustomizing, visibleMealTypes: ses.visibleMealTypes, glanceHidden: !ses.glanceVisible, familyManage: familyManageHref(ses.user), drawn: (ses.drawnTiles = []), bodies: (ses.drawnBodies = new Map()), phoneCustomize })}
      ${ses.isCustomizing ? renderCustomizeFootnote({ followsDefault: ses.followsDefault, canPublish: ses.canPublish, phoneCustomize, followsPhoneDefault }) : nothing}
    `;
  };
  ses.rebuildDashboard = function rebuildDashboard(cfg) {
    // Der eine Engpass fuer jeden verspaeteten Neuaufbau (#977): eine Antwort,
    // die nach dem Verlassen der Seite oder nach dem naechsten render()
    // eintrifft, darf die Flaeche nicht mehr anfassen - sonst ueberschreibt der
    // aeltere Stand den neueren.
    if (ses.signal.aborted) return;
    ses.disposeNoteCategories();
    ses.disposeFastingClock();
    const shell = ses.container.querySelector<HTMLElement>('#dashboard-shell');
    if (!shell) return;
    if (ses.wallMode) {
      rebuildWall(ses.container, shell, {
        data: ses.data, weather: ses.weather, failed: ses.loadFailed, updatedAt: ses.lastLoadedAt, rerender: ses.rerender, signal: ses.signal, fit: ses.wallFit, screensaverEnabled: ses.screensaverEnabled,
        isDisplay: ses.user?.access_scope === 'display',
      });
      return;
    }
    if (ses.loadFailed) {
      draw(shell, html`
        ${renderDashboardOverview(ses.user, false, null, { offerNew: false })}
        ${renderDashboardError(ses.loadErrorStatus)}
      `);
      ses.container.querySelector('#dashboard-retry')?.addEventListener('click', ses.rerender, { signal: ses.signal });
      return;
    }
    const phoneCustomize = ses.desktopWidgetConfig !== null;
    // Im Telefon-Anpassen-Modus: Desktop-Optionen mit Phone-Anordnung zeigen,
    // damit Filter, Kalender-Limit usw. waehrend des Anpassens sichtbar sind.
    // Im Display-Modus auf dem Telefon: eigene Phone-Anordnung (#2109).
    const displayCfg = phoneCustomize
      ? mergePhoneDisplayCfg(ses.desktopWidgetConfig, cfg)
      : (!ses.isCustomizing && onPhoneStage() && ses.phoneWidgetConfig !== null)
        ? mergePhoneDisplayCfg(cfg, ses.phoneWidgetConfig)
        : cfg;
    const shellMarkup = ses.dashboardShellHtml(displayCfg, { phoneCustomize, followsPhoneDefault: ses.followsPhoneDefault });
    // Vor dem Zeichnen, solange nichts Neues auszulegen ist (carryTileSizes).
    const viewportWidth = window.innerWidth;    // Wer hatte den Fokus? Nach dem setHtml gibt es sein Element nicht mehr    // (captureRebuildFocus / restoreFocusAfterRebuild).
    const { key: keepFocus, had: hadFocus } = captureRebuildFocus(shell, document.activeElement, document.body);
    const todayFallback = hadFocus ? todayFocusFallbacks(document.activeElement) : [];
    const modeChanged = ses.renderedCustomizing !== null && ses.renderedCustomizing !== ses.isCustomizing;
    // Nur ein Neuaufbau IM Anpassen-Modus gleitet (playTileFlip; die Gesten
    // selbst patchen, patchCustomize): beim Betreten und Verlassen wachsen und
    // schwinden die Bearbeiten-Leisten aller Kacheln, da waere jede Bewegung
    // nur Unruhe.
    /* UND EIN STILLER ABGLEICH GLEITET (U1 b): seit die Kachel so hoch ist wie
     * ihre Daten, aendert ein Erledigen, ein neuer Termin oder ein neuer
     * Wetterbericht ihre Spanne - und alles darunter rueckte von einem Bild
     * aufs naechste. Jetzt gleiten die Kacheln von ihrer alten Lage an die
     * neue (FLIP, `--ease-out`, unter reduzierter Bewegung blenden sie). Nicht
     * aus dem Skelett und nicht beim ersten Bild einer Rueckkehr (dort steht
     * noch keine Kachel). */
    const quietRebuild = !ses.isCustomizing && !modeChanged && !shell.querySelector('.widget-skeleton');
    const tileRectsBefore = (ses.isCustomizing && ses.renderedCustomizing === true) || quietRebuild ? captureTileRects(shell) : null;
    // BETRETEN UND VERLASSEN: das Raster gleitet ALS GANZES an seine neue Lage
    // (R16, Bewegung). Der Gruss bricht um, die Ablage schiebt sich davor - das
    // Raster sprang beim Betreten um mehrere hundert Pixel (gemessen 486 ->
    // 868). Die Kacheln selbst bleiben ruhig (Satz oben): EIN Versatz fuer das
    // Raster, keine zweiundzwanzig einzelnen.
    const gridTopBefore = modeChanged
      ? shell.querySelector('#dashboard-widget-grid')?.getBoundingClientRect?.().top ?? null
      : null;
    ses.renderedCustomizing = ses.isCustomizing;
    ses.syncLeaveGuard();
    // Im Anpassen-Modus ist die Seite ein Editor: der Speed-Dial ("Neue
    // Aufgabe", "Neuer Termin" ...) fuehrte mitten aus der Anordnung hinaus
    // und stand ueber den Bearbeiten-Leisten der unteren Kacheln (A7 P2-1).
    setCustomizeFabHidden(ses.isCustomizing);
    // VOM SKELETT ZUM INHALT BLENDET ES (Critique R19): vorher ein harter
    // Schnitt, die Kacheln standen von einem Frame auf den anderen da. Nur
    // dieser eine Uebergang - ein Neuaufbau ueber vorhandenem Inhalt bleibt
    // still, und unter der Seitenblende ist die Blende schon das Einblenden.
    const fromSkeleton = Boolean(shell.querySelector('.widget-skeleton'))
      && !document.documentElement.classList.contains('page-swapping');
    // DER SCROLL BLEIBT (DW-P1-2). Ein stiller Neuaufbau tauscht die ganze
    // Flaeche, und die Scroll-Verankerung des Browsers hat danach keinen
    // Anker mehr: gemessen 390x844 nach dem Erledigen 400 -> 384 (die Zeile,
    // die oberhalb der Sicht ausklappt, zog die Lage mit). Gemerkt wird die
    // Lage vor dem Ausklappen (`quietScrollTop`, refreshDashboardData) bzw. hier,
    // und am Ende des Aufbaus - nach Icons und Messungen - wiederhergestellt.
    // Nicht beim Anpassen (dort gleitet das Raster selbst, playGridShift) und
    // nicht nach dem Skelett, das keine Lage hatte.
    const scroller = fromSkeleton || ses.isCustomizing || modeChanged ? null : shell.closest?.('.app-content') ?? null;
    const keptScroll = scroller ? (ses.quietScrollTop ?? scroller.scrollTop) : 0;
    ses.quietScrollTop = null;
    swapContent(shell, () => {
      draw(shell, shellMarkup);
      carryTileSizes(shell, viewportWidth);
      // DIE ZEICHEN VOR DEM ERSTEN MESSEN (DW-P2-4): kamen sie erst nach den
      // Messungen, legte der Browser die Flaeche zweimal aus - einmal ohne,
      // einmal mit rund 600 Zeichen-Knoten (gemessen 19 ms bei 4x CPU im
      // Seitenwechsel). Und das Blatt misst so die Zeilen, die man sieht.
      createPendingIcons(shell);      // Telefon: das Blatt fuellt den ersten Schirm (D5). Gemessen im selben
      // Task wie das Zeichnen, also bevor der Browser ein Bild davon malt.
      const fitted = measurePhoneProgram(shell);
      if (fitted) {
        replaceProgramSheet(shell, renderTodayCockpit(ses.data, displayCfg, ses.isCustomizing, { cap: fitted }));
        createPendingIcons(shell);
        // Zweiter Blick, nur nach unten: der Rest unter den Zeilen hat gewechselt.
        const tighter = measurePhoneProgram(shell, { shrinkOnly: true });
        if (tighter) replaceProgramSheet(shell, renderTodayCockpit(ses.data, displayCfg, ses.isCustomizing, { cap: tighter }));
      }
      refitTodayStage(shell, () => renderTodayCockpit(ses.data, displayCfg, ses.isCustomizing));
    }, { animate: fromSkeleton });
    // Die Packung liest, solange das Layout vom Zeichnen noch sauber ist -
    // nach den Verdrahtungen darunter (Kategorie-Ueberlauf der Notizen)
    // verlangte ihr Lesen ein zweites Layout des Rasters (DW-P2-4).
    ses.wireRowFill();
    // Was ein Blatt UEBER der Uebersicht aendert (Erledigen, Bearbeiten,
    // Loeschen, Fasten), gleicht still ab: kein Skelett, Scroll und Fokus
    // bleiben (refreshDashboardData). Das volle render() gehoert dem Aufbau.
    // Ohne Argumente: was ein Blatt seinem `onChanged` mitgibt, ist keine Option.
    wireLinks(ses.container, ses.refreshAfterSheet, { editing: ses.isCustomizing, user: ses.user, signal: ses.signal });
    ses.disposeFastingClock = wireFastingWidget(ses.container, ses.refreshAfterSheet, ses.data.fasting, ses.signal, { editing: ses.isCustomizing });
    // Retry einer isolierten Widget-Fehlerkachel: da /dashboard aggregiert lädt,
    // ist „erneut versuchen" ein voller Neuaufbau (wie der Page-Level-Retry).
    ses.container.querySelectorAll('[data-widget-retry]').forEach((btn) =>
      btn.addEventListener('click', ses.rerender, { signal: ses.signal }));
    // Nur, was seit dem Zeichnen neu ist (ein neu gezeichnetes Blatt).
    createPendingIcons(shell);
    // Vorschaubilder der Mahlzeitenkachel: Ruecksturz auf den Platzhalter per
    // Listener, weil ein `onerror` im Markup gegen die CSP liefe (#1059).
    wireRecipeThumbs(shell);
    ses.disposeNoteCategories = (wireNoteCategoryOverflow as WireNoteCategoryOverflow)(
      shell,
      (count) => getNumberFormat().format(count),
      (count) => t('noteCategories.moreAction', { count }),
    );
    wireWeatherRefresh(ses.container, (updatedWeather) => {
      ses.weather = updatedWeather;
      ses.rebuildDashboard(cfg);
    }, ses.signal);
    ses.container.querySelector('#dashboard-search')?.addEventListener('click', () => {
      openSearch();
    }, { signal: ses.signal });
    ses.container.querySelector('#dashboard-wall-enter')?.addEventListener('click', () => {
      enterWallMode();
      overviewState.wallFocusIntent = 'enter';
      // EIN KNOPF OHNE WORT SCHALTET DIE GANZE SHELL AB (#1559, D#1494): wer
      // ihn aus Neugier antippt, steht ohne Seitenleiste und Tab-Leiste da.
      // Eine Zeile sagt, was das ist und wie man herauskommt - der Name des
      // Ausstiegs kommt aus dessen Schluessel, wie beim Gegenstueck
      // `wallExited`, damit die Wegbeschreibung nicht vom Knopf wegdriftet.
      showToast(t('dashboard.wallEntered', {
        action: t('dashboard.wallExit'),
      }), 'default', 8000);
      ses.rerender();
    }, { signal: ses.signal });
    ses.container.querySelector('#dashboard-customize-btn')?.addEventListener('click', async () => {
      // #3599: ein fehlgeschlagener Praeferenzen-Abruf beim Laden darf hier
      // nicht als bestaetigter Stand weiterlaufen - erst erneut lesen, und bei
      // einem zweiten Fehlschlag gar nicht erst ins Anpassen gehen (sonst
      // schriebe "Speichern" die eigene Anordnung ueber die des Haushalts, ohne
      // dass es ein Zurueck gaebe).
      if ((await ses.ensurePreferencesForCustomize?.()) === false) return;
      // Nur noch der Einstieg: im Anpassen-Modus gibt es diesen Knopf nicht.
      // Der Fokus geht in die Leiste, die ihn abloest.
      ses.isCustomizing = true;
      if (onPhoneStage()) {
        // Auf dem Telefon: eigene Phone-Anordnung bearbeiten (#2109).
        // Desktop-Config sichern, Phone-Config (oder Desktop als Startpunkt) laden.
        ses.desktopWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
        ses.widgetConfig = (ses.phoneWidgetConfig ?? ses.desktopWidgetConfig).map((w) => ({ ...w }));
        ses.savedWidgetConfig = ses.widgetConfig.map((w) => ({ ...w }));
      }
      ses.focusAfterRebuild = ['#dashboard-customize-cancel'];
      ses.rebuildDashboard(ses.widgetConfig);
    }, { signal: ses.signal });
    // Die Eintraege des mobilen Anpassen-Menues loesen die Knoepfe aus, die sie
    // dort ersetzen - derselbe Weg, dieselbe Rueckmeldung.
    ses.container.querySelector<HTMLElement>('#dashboard-tools-menu')?.addEventListener('click', (event) => {
      const action = (event.target as Element).closest<HTMLElement>('[data-action]')?.dataset.action;
      if (action === 'dashboard-customize') ses.container.querySelector<HTMLElement>('#dashboard-customize-btn')?.click();
      if (action === 'dashboard-wall') ses.container.querySelector<HTMLElement>('#dashboard-wall-enter')?.click();
    }, { signal: ses.signal });
    ses.container.querySelector('#dashboard-customize-save')?.addEventListener('click', ses.saveDashboardConfig, { signal: ses.signal });
    ses.container.querySelector('#dashboard-customize-cancel')?.addEventListener('click', ses.requestCancelDashboardConfig, { signal: ses.signal });
    // ESC BEENDET DAS ANPASSEN (R20, Re-Critique 2026-10-17 A1 P3), wie
    // "Abbrechen": mit Rueckfrage, wenn etwas geaendert ist. Nicht, solange
    // ein Dialog oder Menue offen ist - deren Esc gehoert ihnen.
    if (ses.isCustomizing) {
      document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !ses.isCustomizing) return;
        if (document.querySelector('dialog[open], .modal-overlay, [popover].is-open, .popover-menu.is-open')) return;
        try { if (document.querySelector(':popover-open')) return; } catch { /* ohne Popover-API gibt es keins */ }
        event.preventDefault();
        ses.requestCancelDashboardConfig();
      }, { signal: ses.signal });
    }
    // Zwei Orte je Knopf (Leiste breit, Fussnote schmal), ein Handler.
    ses.container.querySelectorAll('[data-customize-reset]').forEach((btn) => btn.addEventListener('click', ses.resetDashboardConfig, { signal: ses.signal }));
    ses.container.querySelectorAll('[data-customize-publish]').forEach((btn) => btn.addEventListener('click', ses.publishHouseholdDefault, { signal: ses.signal }));
    // Telefon-Arrangement zuruecksetzen ("Wie Desktop") (#2109).
    ses.container.querySelectorAll('[data-customize-phone-reset]').forEach((btn) => btn.addEventListener('click', ses.resetPhoneConfig, { signal: ses.signal }));
    ses.wireDashboardEditMode();
    void mountExtensionWidgets(shell, displayCfg, ses.user);

    /* DER FOKUS UEBERLEBT DEN NEUAUFBAU. Ein Moduswechsel baut die Flaeche neu
     * (die Gesten darin patchen seit DW-P2-1 und behalten ihre Knoten) - und
     * bis hierher fiel der Fokus danach auf <body>: wer per Tastatur
     * „Anpassen" drueckte oder speicherte, stand wieder am Seitenanfang. Reihenfolge der Kandidaten: dasselbe Element
     * (gleiche Id bzw. gleiches data-Attribut), dann das, was die Geste selbst
     * als Nachfolger nennt (Ausblenden -> Nachbarkachel), und wenn die Geste den
     * Modus gewechselt hat (Speichern, Abbrechen), der Anpassen-Knopf, der ihn
     * wieder oeffnet. */
    restoreFocusAfterRebuild(ses.container, [
      keepFocus,
      ...(ses.focusAfterRebuild ?? []),
      ...(hadFocus && modeChanged ? ['#dashboard-customize-btn', '.dashboard-tools-btn'] : []),
      ...(takeWallFocusIntent('leave') ? ['#dashboard-wall-enter', '.dashboard-tools-btn'] : []),
      ...todayFallback,
    ]);
    ses.focusAfterRebuild = null;
    // Erst die Lage zurueck, dann gleiten: sonst stuende der Scroll-Versatz der
    // Verankerung mit in der Bewegung.
    if (scroller && scroller.scrollTop !== keptScroll) scroller.scrollTop = keptScroll;
    if (tileRectsBefore?.size) playTileFlip(shell, tileRectsBefore);
    playGridShift(shell, gridTopBefore);
  };
}
