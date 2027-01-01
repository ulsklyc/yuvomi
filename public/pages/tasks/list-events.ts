/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { vibrate, acknowledgeCheck } from '/utils/tactile.ts';
import { wireSwipeRows } from '/utils/swipe-row.ts';
import { t } from '/i18n.js';
import { installPopoverMenus, showPopoverMenuAt } from '/utils/popover-menu.ts';
import { setTaskArchived, toggleSubtaskStatus } from '/components/task-detail/writes.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import { feedbackScope, showToast } from '/utils/toast-show.ts';
import { taskState, taskHooks, state } from './state.ts';
import { readOnly, READ_SAFE_ACTIONS, DISPLAY_WRITE_ACTIONS, actingAsDisplay } from './access.ts';
import { reloadIfTaskGone } from './common.ts';
import { loadTasks, loadTaskForEdit, loadReminderForTask } from './data.ts';
import { DOER_PANEL_PREFIX, doerPanelTaskId } from './views/card.ts';
import { EXIT_HOLD_MS, reloadWithRowMotion } from './row-motion.ts';
import { toggleTaskStatus, acknowledgeStatusToggle, taskSnapshot, toggleFailedSentence, completeTaskFor } from './status-toggle.ts';
import { handleRenameSubtask, handleDeleteSubtask } from './dialogs/task-save.ts';
import { openRoutineAreaManager } from './dialogs/tags.ts';
import { toggleTaskSelection } from './bulk.ts';
import { openTaskView, openTaskSheet, openTaskForm } from './master-detail.ts';

/** Eine Seite der Wischgeste, wie `wireSwipeRows` sie aufruft. */
interface SwipeSide {
  reveal: string;
  flyOut?: boolean;
  run: (row: HTMLElement) => Promise<void>;
}

/** Die beiden Seiten der Wischgeste (der Vertrag von `wireSwipeRows`). */
interface SwipeOptions {
  card: string;
  ignore: string;
  sidesSwapped: boolean;
  leading: SwipeSide | null;
  trailing: SwipeSide | null;
}

export function wireSwipeGestures(container: HTMLElement) {
  const listEl = container.querySelector('#task-list');
  if (!listEl) return;

  // DER RUECKGABEWERT IST FUER DIE MESSUNG DA, und er kostet nichts: kein
  // Aufrufer liest ihn. Ob eine SEITE der Geste verdrahtet wird, ist sonst
  // nirgends sichtbar - die Wischgeste hat kein Markup, an dem sich das pruefen
  // liesse, und ein Zaehler auf dem Aufruf beantwortet nur, DASS verdrahtet
  // wurde, nicht WELCHE Seite. Genau der Unterschied ist hier die Regel: am
  // Display faellt die Schreib-Seite weg und die Lese-Seite bleibt.
  const optionen: SwipeOptions = {
    card: '.task-card',
    // Der Zug am Griff ist Umsortieren, kein Wisch.
    ignore: '.list-row__drag',
    // Vor 2.0.0 öffnete derselbe Wisch hier den Bearbeiten-Dialog: eine der
    // zwei Listen, in denen die Seiten wirklich getauscht haben.
    sidesSwapped: true,
    // Zeilenanfang: Status umschalten - die primäre positive Aktion der Liste
    // (§2: dieselbe Kante trägt sie in jeder Liste). Die Karte fliegt hinaus,
    // weil die Zeile danach in einer anderen Gruppe steht - ohne den Flug
    // spränge sie einfach weg.
    // AM WANDTABLETT UND BEI `tasks: read` FEHLT NUR DIE SCHREIB-SEITE.
    //
    // Der Wisch nach vorn ist der dritte Weg zu demselben Statuswechsel - neben
    // Haken und Popover -, und der einzige, der die Person nicht erfragen kann:
    // er hat keinen Ort, an dem eine Auswahl aufgehen koennte, und hakt sofort
    // ab. Am Display liefe er ohne benannte Person in die 400 des Servers, mit
    // englischem Text auf deutscher Oberflaeche.
    //
    // ABER NUR DIESE SEITE. Der erste Anlauf kehrte vor `wireSwipeRows` zurueck
    // und nahm damit auch den Wisch nach hinten mit - der oeffnet die
    // Detailansicht und ist reines LESEN, das ein Display ueberall sonst darf
    // (der Titel derselben Karte oeffnet dieselbe Ansicht ohne jede Pruefung).
    // `wireSwipeRows` laesst eine Seite ausdruecklich weg, wenn sie `null` ist,
    // also kostet die Verengung nichts.
    //
    // DER ZWEITE GRUND IST DERSELBE SCHNITT (#467): ein Mensch mit
    // `tasks: read` darf ueberhaupt nicht abhaken, und anders als am Tablett
    // hilft ihm auch keine Personenauswahl darueber hinweg. Beide Gruende
    // nehmen genau diese eine Kante.
    leading: (actingAsDisplay() || readOnly()) ? null : {
      reveal: '.swipe-reveal--done',
      flyOut: true,
      run: async (row: HTMLElement) => {
        const taskId = row.dataset.swipeId!;
        const capturedStatus = row.dataset.swipeStatus!;
        const nextStatus = capturedStatus === 'done' ? 'open' : 'done';
        // Die Karte ist hinausgeflogen oder (reduzierte Bewegung) schon wieder
        // zurueckgesetzt: unsichtbar halten, bis die Liste neu steht - sonst
        // blitzt sie fuer den Roundtrip wieder auf, und der Austritt klappte
        // eine Zeile zusammen, die gerade zurueckkam. Das Neuzeichnen (auch im
        // Fehlerfall) bringt eine frische Karte.
        const card = row.querySelector<HTMLElement>('.task-card');
        if (card) card.style.visibility = 'hidden';
        const before: any = taskSnapshot(taskId);
        // Die Quittung steht mit dem Wisch, nicht nach dem Roundtrip (R24).
        const pending = toggleTaskStatus(taskId, capturedStatus);
        acknowledgeStatusToggle(container, taskId, nextStatus, pending, before);
        try {
          await pending;
          await reloadWithRowMotion(container, taskId);
        } catch (err) {
          showToast(toggleFailedSentence(err, taskId, nextStatus), 'danger');
          await loadTasks(container);
        }
      },
    },
    // Zeilenende: Detailansicht - hier die sekundäre Aktion, weil die Liste
    // eine positive führt. Die Zeile bleibt, also federt die Karte zurueck.
    trailing: {
      reveal: '.swipe-reveal--edit',
      run: async (row: HTMLElement) => {
        const taskId = row.dataset.swipeId!;
        // In der Spaltenform ist „Ansehen" das Auswaehlen - das Detail steht
        // daneben, ein Sheet darueber verdeckte es.
        if (taskState.taskMd?.isSplit()) { taskState.taskMd.select(taskId); return; }
        try {
          const [task, reminder] = await Promise.all([
            loadTaskForEdit(taskId),
            loadReminderForTask(taskId),
          ]);
          openTaskView(task, reminder, container);
        } catch {
          showToast(t('tasks.loadError'), 'danger');
        }
      },
    },
  };
  // IM AUSWAHLMODUS GAR KEINE WISCHGESTE (Codex an #1483). Die Karten stecken
  // weiter in `renderSwipeRow()`, und ein Wisch hakte die Aufgabe ab (fuehrend)
  // oder oeffnete sie (nachlaufend) - mitten in einer Auswahl, die nur
  // auswaehlen soll. Der Modus nimmt beide Seiten, und die Zeilen bekommen gar
  // keine Beruehrungs-Hoerer: auch eine Geste ohne Seite schoebe die Karte
  // sichtbar unter dem Finger weg. Beim Verlassen zeichnet `exitBulkSelect`
  // die Liste neu, und dieser Aufruf verdrahtet wieder beide Seiten.
  if (state.bulkSelectMode) {
    optionen.leading = null;
    optionen.trailing = null;
    return optionen;
  }
  wireSwipeRows(listEl, optionen as unknown as Parameters<typeof wireSwipeRows>[1]);
  return optionen;
}

/**
 * DIE PERSONENWAHL AM KONTEXTMENUE DER ZEILE (R9 M1).
 *
 * Mobil steht der Knopf „Wer hat erledigt?" nicht mehr in der Zeile (tasks.css,
 * Raster unter 640px): er nahm dem Titel 44px, und sein Ziel lag 0px neben dem
 * Haken - gemessen 7 von 12 Titeln abgeschnitten, Fehlgriff Haken/Picker
 * (Re-Critique 2026-09-27, A3 P1-1). Die Frage bleibt an drei Stellen offen:
 * in der Detailansicht (components/task-detail), per Long-Press auf die Zeile und per
 * Kontextmenue (Rechtsklick, Menue-Taste, Android-Long-Press). Alle drei
 * oeffnen DASSELBE Panel, das renderDoerPicker schon rendert - kein zweites
 * Menue mit eigener Liste, das auseinanderlaufen koennte.
 *
 * GEOEFFNET WIRD ERST NACH DEM LOSLASSEN, und das ist keine Geschmacksfrage:
 * das Light-Dismiss der Popover-API schliesst beim `pointerup` jedes Popover,
 * das nicht schon beim `pointerdown` offen war. Ein Menue, das mitten im
 * Druck aufgeht, ginge beim Loslassen sofort wieder zu. Waehrend des Drucks
 * quittiert deshalb nur die Vibration, dass er erkannt ist.
 */
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP = 10;

function doerPanelOf(card: HTMLElement | null): HTMLElement | null {
  return card?.querySelector?.<HTMLElement>(`.popover-menu[id^="${DOER_PANEL_PREFIX}"]`) ?? null;
}

/**
 * DAS MENUE GEHT DORT AUF, WO DIE ZEILE ANGEFASST WURDE (R22 S9). Sein Knopf
 * steht unsichtbar am Zeilenanfang; an ihm gerechnet hing es am Laptop ueber
 * der Seitenleiste neben der Liste. Die Menue-Taste liefert keinen Zeiger
 * (0/0) - dann steht es unter dem Zeilenanfang, wo der Fokusring ist.
 */
function doerMenuPoint(card: HTMLElement | null, e: MouseEvent): { x: number; y: number } | null {
  if (e && (e.clientX || e.clientY)) return { x: e.clientX, y: e.clientY };
  const rect = card?.getBoundingClientRect?.();
  return rect ? { x: rect.left + 12, y: rect.bottom } : null;
}

function openDoerMenu(card: HTMLElement | null, point: { x: number; y: number } | null) {
  return showPopoverMenuAt(doerPanelOf(card)!, point!);
}

/** Ein laufender Druck auf eine Zeile (Long-Press bzw. Rechtsklick). */
interface PressState {
  card: HTMLElement | null;
  x: number;
  y: number;
  armed: boolean;
  primary: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

export function wireDoerContextMenu(listEl: HTMLElement) {
  let press: PressState | null = null;
  let swallowClick = false;
  const clear = () => {
    if (press?.timer) clearTimeout(press.timer);
    press = null;
  };
  const openAfterRelease = (card: HTMLElement | null, primary: boolean, point: { x: number; y: number }) => {
    // Der Klick, der dem Loslassen folgt, gehoert zum Druck und nicht zur
    // Zeile - sonst hakte er ab oder oeffnete das Detail. Nur fuer die
    // Primaertaste: ein Rechtsklick erzeugt keinen `click`, und ein stehen
    // gebliebener Riegel schluckte den naechsten echten.
    if (primary) {
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, LONG_PRESS_MS);
    }
    setTimeout(() => openDoerMenu(card, point), 0);
  };

  listEl.addEventListener('pointerdown', (e) => {
    clear();
    if (state.bulkSelectMode) return;
    // Der Griff der Handordnung gehoert dem Umsortieren: ein Halten daran ohne
    // Bewegung oeffnete sonst beim Loslassen die Personenauswahl.
    if ((e.target as HTMLElement).closest?.('.list-row__drag')) return;
    const card = (e.target as HTMLElement).closest?.('.task-card') as HTMLElement | null;
    if (!doerPanelOf(card) || (e.target as HTMLElement).closest('.popover-menu')) return;
    const primary = e.pointerType !== 'mouse' || e.button === 0;
    press = { card, x: e.clientX, y: e.clientY, armed: false, primary, timer: null };
    // Die Maus hat ihr Kontextmenue (Rechtsklick) - ein Halten mit der
    // linken Taste ist dort ein Markieren, keine Frage nach der Person.
    if (e.pointerType !== 'mouse') {
      press.timer = setTimeout(() => {
        if (!press) return;
        press.timer = null;
        press.armed = true;
        vibrate(15);
      }, LONG_PRESS_MS);
    }
  });
  listEl.addEventListener('pointermove', (e) => {
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > LONG_PRESS_SLOP) clear();
  });
  listEl.addEventListener('pointerup', () => {
    if (press?.armed) openAfterRelease(press.card, press.primary, { x: press.x, y: press.y });
    clear();
  });
  // Der Browser uebernimmt die Geste (Scrollen, Systemmenue): war der Druck
  // schon erkannt, steht die Frage trotzdem - sonst verpuffte er.
  listEl.addEventListener('pointercancel', () => {
    if (press?.armed) openAfterRelease(press.card, false, { x: press.x, y: press.y });
    clear();
  });
  listEl.addEventListener('contextmenu', (e) => {
    if (state.bulkSelectMode) return;
    const card = (e.target as HTMLElement).closest?.('.task-card') as HTMLElement | null;
    if (!doerPanelOf(card)) return;
    e.preventDefault();
    // Waehrend eines Drucks (macOS-Rechtsklick, Android-Long-Press) erst nach
    // dem Loslassen oeffnen; sonst sofort (Menue-Taste, Windows nach mouseup).
    if (press && press.card === card) {
      if (press.timer) clearTimeout(press.timer);
      press.timer = null;
      press.armed = true;
      return;
    }
    openDoerMenu(card, doerMenuPoint(card, e));
  });
  listEl.addEventListener('click', (e) => {
    if (!swallowClick) return;
    swallowClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, { capture: true });
}

export function wireTaskList(container: HTMLElement) {
  const listEl = container.querySelector<HTMLElement>('#task-list');
  if (!listEl) return;

  // Positionierung, Light-Dismiss und Pfeiltasten der Personenauswahl kommen
  // aus der geteilten Popover-Mechanik. Die Wurzel ist `container` und nicht
  // `listEl`: `toggle`/`beforetoggle` steigen nicht auf, und die Panels sitzen
  // im Top-Layer - ein Listener an der Liste selbst sieht sie nie.
  installPopoverMenus(container);
  wireDoerContextMenu(listEl);

  listEl.addEventListener('click', async (e) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!target) {
      // IM AUSWAHLMODUS IST DIE GANZE ZEILE DAS ZIEL (R20, Re-Critique
      // 2026-10-17 A1 P2-5). Nur Kreis und Titel waehlten aus; ein Tipp auf
      // die Metazeile oder die Avatare darunter tat nichts - eine tote Flaeche
      // mitten in einer Zeile, die gerade als Ganzes waehlbar sein soll.
      if (state.bulkSelectMode && !readOnly()) {
        const circle = (e.target as HTMLElement).closest('.task-card__main')?.querySelector<HTMLElement>('[data-action="toggle-select"]');
        if (circle) toggleTaskSelection(circle, container);
      }
      return;
    }
    const action = target.dataset.action!;
    const id     = target.dataset.id!;

    // Der eine Riegel fuer alle Zeilen-Aktionen (siehe READ_SAFE_ACTIONS).
    // Ausgeblendet ist nicht dasselbe wie unerreichbar: ein Knopf, den es im
    // Markup nicht mehr gibt, kann trotzdem noch am Bildschirm stehen, wenn die
    // Liste ihn vor einem Rechtewechsel gezeichnet hat.
    const erlaubt = READ_SAFE_ACTIONS.has(action)
      || (actingAsDisplay() && DISPLAY_WRITE_ACTIONS.has(action));
    if (readOnly() && !erlaubt) return;

    if (action === 'set-routine-view') {
      const next = target.dataset.routineView === 'area' ? 'area' : 'turn';
      if (state.routineView !== next) {
        state.routineView = next;
        try { localStorage.setItem('yuvomi-tasks-routine-view', next); } catch {}
        taskHooks.renderTaskList!(container);
      }
      return;
    }

    if (action === 'manage-routine-areas') {
      openRoutineAreaManager(container);
      return;
    }

    if (action === 'toggle-select') {
      toggleTaskSelection(target, container);
      return;
    }
    // Im Auswahlmodus waehlt auch der Titel aus, statt zu oeffnen - die ganze
    // Zeile ist dann Auswahlflaeche, wie in Apples Erinnerungen.
    if (action === 'open-task' && state.bulkSelectMode) {
      const circle = target.closest('.task-card')?.querySelector<HTMLElement>('[data-action="toggle-select"]');
      if (circle) toggleTaskSelection(circle, container);
      return;
    }

    if (action === 'toggle-status') {
      const status = target.dataset.status!;
      const nextStatus = status === 'done' ? 'open' : 'done';
      // Eine fremde Serie hakt die andere App ab (#2506): kein Haken, der beim
      // Neuladen zurueckspringt, sondern gleich der Satz, wo es geht.
      if (nextStatus === 'done' && taskSnapshot(id)?.foreignSeries) {
        showToast(t('tasks.errorForeignSeries'), 'default');
        return;
      }
      vibrate(15);
      // Beide Zustandsklassen führen, nicht nur die neue anhängen: der Knopf
      // trug sonst `--open` UND `--done` gleichzeitig (gemessen 2026-08-28),
      // und die Regel, die zuletzt im Stylesheet steht, gewann das Aussehen.
      target.classList.toggle('task-status-btn--done', nextStatus === 'done');
      target.classList.toggle('task-status-btn--open', nextStatus !== 'done');
      target.closest('.task-card')?.classList.toggle('task-card--done', nextStatus === 'done');
      // Die Quittung startet JETZT und läuft neben dem Roundtrip, nicht danach:
      // `loadTasks()` ersetzt den Knopf, und ohne dieses Warten war sie in 0
      // von 6 Messungen zu sehen. Seit R18 loest sie dieser Handler aus, nicht
      // mehr die Zustandsklasse (siehe acknowledgeCheck()) - auch beim
      // Zuruecknehmen.
      const settled = acknowledgeCheck(target, { checked: nextStatus === 'done' });
      // Die Haltezeit laeuft ab dem Tipp, neben dem Roundtrip - ein langsames
      // Netz verlaengert sie nicht noch einmal (EXIT_HOLD_MS).
      const holdUntil = performance.now() + EXIT_HOLD_MS;
      const before: any = taskSnapshot(id);
      // Derselbe Rückweg wie beim Wischen - und dieselbe Quittung, mit dem
      // Tipp (R24): sie wartet weder auf den Server noch auf den Austritt.
      const pending = toggleTaskStatus(id, status);
      acknowledgeStatusToggle(container, id, nextStatus, pending, before);
      try {
        await pending;
        await settled;
        await reloadWithRowMotion(container, id, { holdUntil });
      } catch (err) {
        showToast(toggleFailedSentence(err, id, nextStatus), 'danger');
        await loadTasks(container);
      }
    }

    if (action === 'pick-doer') {
      const taskId = doerPanelTaskId(target);
      const userId = Number(target.dataset.id);
      if (taskId && Number.isInteger(userId)) {
        vibrate(15);
        await completeTaskFor(container, taskId, userId);
      }
      return;
    }

    if (action === 'toggle-subtasks') {
      const subtaskList = document.getElementById(`subtasks-${id}`);
      if (subtaskList) {
        const open = subtaskList.classList.toggle('subtask-list--visible');
        target.setAttribute('aria-expanded', String(open));
      }
    }

    if (action === 'toggle-subtask') {
      // DER RIEGEL NEBEN DEM WEGGELASSENEN ATTRIBUT. `disabled` im Markup
      // verhindert den Klick, aber dieser Handler haengt delegiert an der
      // Liste, und die Liste wird auch von anderen Stellen neu gezeichnet - ein
      // Zustand, in dem beides auseinanderlaeuft, faellt sonst still in die 400
      // des Servers. Zwei Zeilen fuer eine Zusicherung, die sonst an einem
      // Attribut haengt.
      if (actingAsDisplay()) return;
      // Wie der grosse Haken: Zustand und Quittung im Moment des Tipps, das
      // Neuzeichnen wartet auf beides (R18 - vorher kam der Haken erst mit der
      // Antwort, und die Quittung spielte auf JEDER erledigten Teilaufgabe).
      const subtaskDone = target.dataset.status !== 'done';
      target.classList.toggle('check-ring--done', subtaskDone);
      const settled = acknowledgeCheck(target, { checked: subtaskDone });
      try {
        await toggleSubtaskStatus(id, target.dataset.status);
        await settled;
        await loadTasks(container);
      } catch (err) {
        // Der vorgezogene Haken geht zurueck - der Server kennt ihn nicht.
        target.classList.toggle('check-ring--done', !subtaskDone);
        showToast(errorSentence(err), 'danger');
        await reloadIfTaskGone(err, container);
      }
    }

    // LISTE + DETAIL: ab der Schwelle waehlt der Titel die Zeile aus, und das
    // Detail steht rechts daneben; darunter oeffnet er wie bisher das Sheet.
    // Der Stift steht in der Spaltenform nicht (tasks.css), er fuehrt deshalb
    // weiter den Weg unter der Schwelle.
    if (action === 'open-task') {
      if (taskState.taskMd) taskState.taskMd.open(id, target);
      else await openTaskSheet(id!, container);
    }

    if (action === 'edit-task') await openTaskForm(id!, container);

    if (action === 'archive-task' || action === 'unarchive-task') {
      const archive = action === 'archive-task';
      const scope = feedbackScope();
      try {
        await setTaskArchived(id, archive);
        showToast(archive ? t('tasks.archivedToast') : t('tasks.unarchivedToast'), 'success', 3000, null, { scope });
        await loadTasks(container);
      } catch (err) {
        showToast(errorSentence(err), 'danger');
        await reloadIfTaskGone(err, container);
      }
    }

    // TEILAUFGABE AUS DER LISTE: die Leseansicht der Aufgabe oeffnet sich mit
    // der Eingabezeile (A3 P1-1) - dort legt Enter an und laesst den Fokus fuer
    // die naechste stehen. Frueher fragte hier ein modaler Prompt je Punkt.
    // Steht die Aufgabe schon rechts in der Spalte, geht nur das Feld dort auf.
    if (action === 'add-subtask') {
      const parentId = String(target.dataset.parent);
      const paneComposer = taskState.taskMd?.isSplit() && String(taskState.taskMd.selectedId()) === parentId
        ? container.querySelector<HTMLElement>('.detail-subtask--add')
        : null;
      if (paneComposer) {
        paneComposer.click();
      } else {
        taskState.composeSubtaskFor = parentId as any;
        if (taskState.taskMd) taskState.taskMd.open(parentId, target);
        else await openTaskSheet(parentId, container);
      }
    }

    if (action === 'rename-subtask') {
      await handleRenameSubtask(id, target.dataset.title!, container);
    }

    if (action === 'delete-subtask') {
      handleDeleteSubtask(id, target.dataset.title!, container);
    }
  });
}
