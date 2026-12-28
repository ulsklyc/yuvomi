/**
 * Modul: Aufgaben-Leseansicht (geteilte Komponente)
 * Zweck: Eine Aufgabe ansehen und mit ihr arbeiten - Status weiterschalten,
 *        Teilaufgaben abhaken, Haken in der Beschreibung setzen, kommentieren,
 *        ablegen, löschen. Eine Fassung für jede Ansicht, die eine Aufgabe
 *        anzeigt.
 * Teile: rows.ts (welche Zeile wofür steht), subtasks.ts, comments.ts +
 *        mentions.ts, note.ts, history.ts, menus.ts (Fuß), status.ts (was der
 *        Fuß schreibt), writes.ts (was auch die Listen schreiben), types.ts
 * Abhängigkeiten: components/detail-view/index.ts (Präsentation),
 *                 utils/task-fields.ts (was ein Feld bedeutet), tasks.css
 *
 * API:
 *   openTaskDetail({ task, reminder, users, currentUserId, isAdmin,
 *                    categories, container, onChanged, edit, pane, onClose })
 *   Die Schreibwege der Listen (Haken, Ablage, Löschen, Teilaufgabe anlegen)
 *   nimmt ein Aufrufer direkt aus writes.ts.
 *
 * WARUM DIESE DATEI EXISTIERT (#918). Die Ansicht lag in `pages/tasks.js` und
 * war damit nur von dort zu öffnen. Jede andere Stelle, die eine Aufgabe zeigt -
 * die Übersicht, die vier Kalenderansichten, das Dringend-Widget, das Cockpit -
 * hatte zwei Möglichkeiten: ein eigenes, kleineres Kärtchen bauen oder den
 * Nutzer ins Aufgabenmodul schicken. Beide waren im Einsatz, und beide waren
 * falsch: Die Übersicht ist die Ansicht, in der die App im Alltag benutzt wird,
 * und dort bot eine Aufgabe genau zwei Knöpfe an, während dieselbe Aufgabe eine
 * Seite weiter Teilaufgaben, Kommentare, Dokumente und abhakbare Zeilen in der
 * Beschreibung hatte.
 *
 * Der Markup zu duplizieren hätte garantiert, dass die beiden bei der nächsten
 * Änderung wieder auseinanderlaufen. Deshalb steht die Ansicht hier und die
 * Umgebung sagt ihr, was sie nicht wissen kann.
 */

import { t } from '/i18n.js';
import { openDetailView, closeDetailView } from '/components/detail-view/index.ts';
import { isNavModuleReadOnly } from '/permissions.ts';
import { canEditTaskDefinition, isArchived } from '/utils/task-fields.ts';
import { MORE_BUTTON_ID, TEMPLATE_BUTTON_ID, doerChoices, wireDetailDoerMenu, wireDetailMoreMenu } from './menus.ts';
import { renderTaskDetail, taskDetailHead } from './rows.ts';
import {
  CLEAR_DUE_BUTTON_ID, DOER_BUTTON_ID, STATUS_ACTIONS,
  advanceTaskStatus, clearDueFromDetail, mayClearDueHere, toggleTaskArchive,
} from './status.ts';
import { deleteTaskWithUndo } from './writes.ts';
import { saveAsTemplate } from '/components/task-template-save.ts';
import type { DetailAction, DetailClose } from '/components/detail-view/index.ts';
import type { TaskDetailContext, TaskDetailOptions } from './types.ts';

/**
 * Der eine Einstieg in eine bestehende Aufgabe - fuer jede Ansicht, die eine
 * anbietet (#918).
 *
 * Anders als beim Kalender wird hier bewusst kein Anker übergeben: Eine Aufgabe
 * trägt deutlich mehr Inhalt als ein Termin, und ein 320px-Popover neben der
 * Zeile wäre für Teilaufgaben, Tags und Dokumente zu eng.
 *
 * WAS DIE ANSICHT VON IHRER UMGEBUNG BRAUCHT, STEHT IM AUFRUF. Sie las den
 * Betrachter und die Kategorien früher aus dem `state` der Aufgabenseite und
 * lud diese Seite nach jeder Änderung neu - beides Wissen, das nur dort
 * existiert. Damit war sie an ihr Modul genagelt, und die Übersicht bot
 * stattdessen ein Kärtchen mit zwei Knöpfen an, weil ihr der Rest nicht zur
 * Verfügung stand. Jetzt sagt der Aufrufer, wer schaut (`currentUserId`,
 * `isAdmin`), was er anzeigen kann (`users`, `categories`) und wie er sich
 * selbst auffrischt (`onChanged`) - der Kalender frischt seinen Tag auf, das
 * Widget seine Kachel, die Liste ihre Karten.
 *
 * `edit` ist bewusst injiziert und nicht eingebaut: das Formular gehört dem
 * Aufgabenmodul, nicht der Leseansicht. Wer keinen Mounter mitgibt, bekommt
 * eine Ansicht ohne Bearbeiten-Knopf statt einen, der ins Leere führt.
 *
 * `container` dient allein dazu, die Zeile der Aufgabe beim Löschen sofort
 * auszublenden; wer keinen mitgibt, sieht sie erst nach `onChanged` gehen.
 *
 * @param {{
 *   task: object,
 *   reminder?: object|object[]|null,
 *   users?: object[],
 *   currentUserId?: number|string|null,
 *   isAdmin?: boolean,
 *   categories?: object[],
 *   container?: HTMLElement|null,
 *   onChanged?: () => (void|Promise<void>),
 *   edit?: {mount?: (panel: HTMLElement, pane: HTMLElement) => void,
 *           standalone?: () => void}|null,
 *   pane?: HTMLElement|null,
 *   onClose?: () => void,
 *   onStale?: () => void,
 *   composeSubtask?: boolean,
 *   showCreator?: boolean,
 * }} options
 *
 * `pane` ist der Koerper der Detailspalte (Liste + Detail). Dort schliesst die
 * Ansicht nicht - die Auswahl in der Liste entscheidet, was dasteht -, und
 * `onClose` meldet nur, dass eine Aktion der Ansicht (Status, Ablage, Loeschen)
 * sie abgemeldet hat: die Umgebung zeichnet dann neu oder waehlt weiter.
 *
 * `onStale` ruft die Ansicht, wenn ein Schreibvorgang BESTAETIGT ist, aber das
 * Nachladen danach scheiterte: was dasteht, ist veraltet. Die Umgebung zeichnet
 * neu (in der Spalte: frisch vom Server oder der Fehlerzustand mit „Erneut
 * versuchen", utils/master-detail.ts) - die alten Aktionen kommen nie zurueck.
 *
 * `displayPeople` is set on a paired wall tablet only (#3353): who may tick off there. The footer
 * then holds that one action. The caller answers it because the view does not know the device.
 */
export function openTaskDetail({
  task,
  reminder = null,
  users = [],
  currentUserId = null,
  isAdmin = false,
  categories = [],
  container = null,
  onChanged = () => {},
  edit = null,
  pane = null,
  onClose = null,
  onStale = null,
  composeSubtask = false,
  showCreator = false,
  displayPeople = null,
}: TaskDetailOptions) {
  const ctx: TaskDetailContext = { users, currentUserId, isAdmin, categories, container, onChanged, onStale, inPane: Boolean(pane), composeSubtask, showCreator, displayPeople };
  const archived = isArchived(task);
  const statusActions = archived ? [] : (STATUS_ACTIONS[task.status] ?? []);
  // Gesperrte Aufgabe (#830): der Weiterschalt-Knopf bleibt, Loeschen, Ablegen
  // und Bearbeiten fallen weg. Die Detailansicht ist der zweite Einstieg neben
  // der Zeile - blendete nur die Zeile aus, waere die Sperre hier zu umgehen.
  const canEdit = canEditTaskDefinition(task, null, ctx);

  const actions: DetailAction[] = canEdit ? [{
    id: 'task-detail-delete',
    label: t('common.delete'),
    variant: 'danger-outline',
    icon: 'trash-2',
    align: 'start',
    // Siehe closeDetailView: nach dem Löschen gibt es nichts mehr zu verwerfen,
    // und der await hält die optimistische Löschung zurück, bis der
    // Overlay-Slot frei ist.
    onClick: async ({ close }) => {
      await close({ force: true });
      deleteTaskWithUndo(String(task.id), ctx);
    },
  }] : [];

  // FAELLIGKEIT ENTFERNEN (#2705): selten gebraucht, deshalb im Menue „Mehr"
  // und nicht im Kopf, der auffaelligsten Stelle der Ansicht (Antwort des
  // Maintainers). `mayClearDueHere` sagt, wann es den Eintrag gibt.
  if (mayClearDueHere(task, reminder, { canEdit })) {
    actions.push(({
      id: CLEAR_DUE_BUTTON_ID,
      label: t('tasks.clearDue'),
      variant: 'ghost',
      icon: 'calendar-x',
      onClick: ({ button, close }) => clearDueFromDetail(task, reminder, button, ctx, close),
    }));
  }

  // A copy changes nothing about this task, so a lock does not stand in the way
  // (#1278). A sub-step is no template of its own; a wall tablet only ticks off.
  if (!displayPeople && !isNavModuleReadOnly('tasks') && !task.parent_task_id) {
    actions.push({
      id: TEMPLATE_BUTTON_ID,
      label: t('tasks.saveAsTemplate'),
      variant: 'ghost',
      icon: 'copy',
      onClick: async ({ close }) => {
        // The column stays; a sheet would be replaced by the name dialog anyway.
        if (!ctx.inPane) await close({ force: true });
        await saveAsTemplate(task);
      },
    });
  }

  // Ablegen und Zurückholen sind derselbe Schalter - was er tut, hängt daran, wo
  // die Aufgabe gerade liegt.
  if (canEdit) {
    actions.push({
      id: 'task-detail-archive',
      label: archived ? t('tasks.unarchiveButton') : t('tasks.archiveButton'),
      variant: 'ghost',
      icon: archived ? 'archive-restore' : 'archive',
      onClick: ({ button, close }) => toggleTaskArchive(task, button, ctx, close),
    });
  }

  // Der häufigste Grund, eine Aufgabe zu öffnen, ist sie abzuhaken. Bisher
  // führte dieser Weg durch ein Formular mit sieben Auswahlfeldern.
  //
  // Bei `tasks: read` faellt er weg statt gesperrt dazustehen: er traegt keinen
  // Zustand, den er anzeigen koennte - was die Aufgabe IST, steht zwei Zeilen
  // darueber als "Status: offen". Ein grauer Knopf "Als erledigt markieren"
  // waere nur ein Versprechen, das der Server mit 403 einloest.
  // Die Schliessfunktion DIESER Ansicht (Sheet oder Spalte). Die Fusszeile
  // reicht sie nur an `onClick`; das Personenmenue daneben ist ein Popover,
  // dessen Eintraege spaeter kommen - der Ausloeser merkt sie sich deshalb.
  let viewClose: DetailClose = closeDetailView;
  const doers = doerChoices(task, ctx, archived);
  if (displayPeople) {
    if (doers.length) {
      actions.push({
        id: DOER_BUTTON_ID,
        label: t('tasks.doneByMenuItem'),
        variant: 'primary',
        icon: 'user-round-check',
        onClick: ({ close }) => { viewClose = close; },
      });
    }
  } else if (!isNavModuleReadOnly('tasks')) {
    // Der Primaerknopf (Erledigen/Wieder oeffnen) steht zuletzt, direkt vor
    // seinem Personenknopf: am Ende des Fusses, wo der Daumen liegt, und
    // Bearbeiten tritt sekundaer davor (withPrimaryEdit, `keepPrimary`).
    [...statusActions].sort((a, b) => ((a.variant === 'primary') as unknown as number) - ((b.variant === 'primary') as unknown as number)).forEach((step) => {
      actions.push({
        id: step.id,
        label: t(step.labelKey),
        variant: step.variant,
        icon: step.icon,
        onClick: ({ button, close }) => advanceTaskStatus(task, step.status, button, ctx, close),
      });
      if (step.id === 'task-detail-finish' && doers.length) {
        actions.push({
          id: DOER_BUTTON_ID,
          label: '',
          variant: 'ghost',
          icon: 'user-round-check',
          onClick: ({ close }) => { viewClose = close; },
        });
      }
    });
  }

  // MOBIL EINE REIHE (Re-Critique 2026-09-28, P8 / A3 P3-2): Starten und
  // Archivieren treten auf dem Telefon in EIN Mehr-Menue (detail-view.css);
  // am Desktop stehen sie weiter im Fuss, und dort gibt es den Knopf nicht.
  // Seit R19 auch Loeschen: mit Loeschen, Bearbeiten, Erledigen, Wer und
  // Mehr brach der Fuss auf dem Telefon wieder auf zwei Reihen.
  // SEIT R22 (D17) AUCH „WER HAT ERLEDIGT?": der Personenknopf stand als
  // Icon ohne Wort hinter dem Primaerknopf - ein zweites Ziel 0px neben
  // „Erledigen", das keiner als Frage las. Im Menue steht er als erster
  // Eintrag mit Wort („Erledigt von ..."); die Personen gehen ueber dem
  // Mehr-Knopf auf.
  // On a wall tablet the person button is the only action and stays in the footer.
  const overflowIds = displayPeople ? [] : [DOER_BUTTON_ID, 'task-detail-start', CLEAR_DUE_BUTTON_ID, TEMPLATE_BUTTON_ID, 'task-detail-archive', 'task-detail-delete'];
  if (actions.some((a) => overflowIds.includes(a.id!))) {
    actions.push({ id: MORE_BUTTON_ID, label: '', variant: 'ghost', icon: 'more-horizontal' });
  }

  openDetailView({
    title: task.title,
    key: `task:${task.id}`,
    size: 'lg',
    head: taskDetailHead(task),
    // DIE DETAILSPALTE (Liste + Detail, utils/master-detail.ts): dieselbe
    // Ansicht, nur in der rechten Spalte statt im Sheet. Bearbeiten fuehrt dort
    // ins eigene Formular-Modal (`edit.standalone`), weil die Spalte ein
    // Leseort ist; ohne `standalone` bleibt der Knopf weg.
    pane: pane ?? undefined,
    onClose: onClose ?? undefined,
    sections: renderTaskDetail(task, reminder, ctx),
    actions,
    // Erledigen bzw. Wieder oeffnen bleibt der Primaerknopf (siehe STATUS_ACTIONS).
    keepPrimary: true,
    edit: canEdit && edit ? {
      label: t('common.edit'),
      title: t('tasks.editTask'),
      mount: (panel, formPane) => edit.mount?.(panel, formPane),
      standalone: edit.standalone,
    } : undefined,
  });

  if (doers.length) {
    wireDetailDoerMenu(task, doers, ctx, (...args) => viewClose(...args), pane);
  }
  wireDetailMoreMenu(task, overflowIds, pane);
}
