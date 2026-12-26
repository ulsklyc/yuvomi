/**
 * Part of the tasks page; the entry and the order of the layers: tasks/index.ts.
 */

import { html, nothing } from 'lit-html';
import { vibrate } from '/utils/tactile.ts';
import { fieldDefault, lazyImage } from '/utils/lit-draw.ts';
import { t } from '/i18n.js';
import { initials } from '/utils/initials.ts';
import { getReadableTextColor, safeHexColor } from '/utils/color.ts';
import type { Task, TaskUser } from '../types.ts';

/**
 * Die Rotationsmodi einer Serie - die Werte sind das Vokabular von
 * server/services/task-rotation.js, und dabei muss es bleiben: ein eigener Name
 * hier waere beim Speichern ein 400 des Servers. Die leere Option („ohne
 * Rotation") steht nicht in dieser Liste - sie ist der Abwaehler des Feldes,
 * kein Modus. Nur die feste Reihenfolge (upstream #1763): Verteilung nach Last
 * oder Gerechtigkeit ist dort ausdruecklich ausserhalb des Rahmens.
 */
export const ROTATION_MODES = [
  { value: 'round_robin', labelKey: 'tasks.rotationModeRoundRobin' },
];

/**
 * DER ROTATIONS-ABSCHNITT - eine Serien-Angabe, keine Aufgaben-Angabe.
 *
 * Rotation beantworten zwei Zahlen: ein Modus und ein Pool mit mindestens zwei
 * Koepfen (server/services/task-rotation.js: unter zwei Koepfen ist "Rotation"
 * dieselbe Person in anderem Kostuem, der Server antwortet mit 400). Beides
 * haengt an der Wiederholung - ohne zweite Instanz verteilt sich nichts. Der
 * Abschnitt haengt deshalb an der Wiederholungsfrage mit: er ist verborgen,
 * solange das Formular keine Regel zeigt (wireRotationGate loest ihn mit dem
 * Frequenzfeld), und ein GESETZTER Modus holt ihn zurueck - beim Bearbeiten
 * darf nichts Gesetztes versteckt sein (R16, dieselbe Regel wie beim
 * Wiederholungsfeld selbst).
 *
 * Der Pool ist eine Reihung, keine Hakenliste (upstream #1763: "An order, not
 * a set"): renderRotationPool zeigt die gesetzten Koepfe in der gespeicherten
 * Ablieferungsreihenfolge, nicht in der Reihenfolge der Mitgliederliste, und
 * jede Zeile hat die beiden Schritte hoch/runter (dieselbe Zeilenaktion wie in
 * der Kategorieverwaltung). Die Reihenfolge der Zeilen ist die Reihenfolge der
 * naechsten Abloesungen - der Hinweis sagt es, damit sie keine Entdeckung ist.
 * Der zweite Hinweis nennt die Regel, die das Formular selbst nicht zeigt:
 * die Rotation rueckt weiter, auch wenn eine andere Person abhakt (#1763).
 *
 * FEHLT DER KNOTEN GANZ (Ein-Personen-Haushalt), sendet der Absende-Pfad das
 * Feld nicht - und der Server laesst einen etwaig gespeicherten Stand in Ruhe,
 * statt ihn ueber einen nicht bedienbaren Weg zu loeschen. Deaktivierte
 * Mitglieder (#1381) zeigt der Pool nicht - der Server behaelt sie durch
 * jeden Save durch (mergeRotationPool), ihr Loeschen gibt es hier bewusst nicht.
 */
export function renderRotationSection(users: TaskUser[] = [], task: Task | null = null) {
  if (users.length < 2) return nothing;
  // Ein Bestandswert ausserhalb der Liste faellt auf „ohne" zurueck - wie das
  // Statusfeld oben: der Browser wuerde sonst die erste Option zeigen, waehrend
  // die Zusammenfassung den alten Wert nennt.
  const mode = ROTATION_MODES.some((m) => m.value === task?.rotation_mode) ? task!.rotation_mode : '';
  const pool = Array.isArray(task?.rotation_pool) ? (task!.rotation_pool as number[]).map(Number) : [];
  const shown = !!task?.recurrence_rule || !!mode;
  const modeOptions = [
    { value: '', label: t('tasks.rotationModeNone') },
    ...ROTATION_MODES.map((m) => ({ value: m.value, label: t(m.labelKey) })),
  ].map((o) =>
    html`<option value="${o.value}" ?selected=${mode === o.value}>${o.label}</option>`
  );
  return html`
      <div class="form-group" id="task-rotation-section" ?hidden=${!shown}>
        <label class="label" for="task-rotation-mode">${t('tasks.rotationLabel')}</label>
        <select class="input" id="task-rotation-mode" name="rotation_mode">${modeOptions}</select>
        ${/* Der Pool steht unter seinem Modus, nicht daneben: ohne Modus ist er
             unbedienbar (welche Reihenfolge sollte man ohne Rotation schon
             pflegen?), und ein Feld, das man nicht braucht, ist ein Feld zu viel. */ nothing}
        <div id="task-rotation-pool" ?hidden=${!mode}>
          ${renderRotationPool(users, pool)}
          <p class="task-field-hint">${t('tasks.rotationPoolHint')}</p>
          <p class="task-field-hint">${t('tasks.rotationAdvancesHint')}</p>
        </div>
      </div>`;
}

/**
 * Der Pool-Editor: gesetzte Koepfe zuerst, in gespeicherter Ablieferungs-
 * reihenfolge, dann die uebrigen Mitglieder. Dieselben Bausteine wie das
 * Personen-Picker-Muster (Scheibe, Kaestchen, `data-ms-input` - der Absende-
 * Pfad liest die Auswahl unveraendert in DOM-Reihenfolge), dazu pro Zeile die
 * zwei Schritte hoch/runter als geteilte Zeilenaktion (`.row-action`, wie in
 * der Kategorieverwaltung). Am oberen und unteren Rand der gesetzten Reihung
 * ist der jeweilige Schritt deaktiviert - es gibt nichts vorbei.
 */
export function renderRotationPool(users: TaskUser[] = [], pool: number[] = []) {
  const poolIds = [...new Set(pool)];
  const poolSet = new Set(poolIds);
  const ordered = [
    ...poolIds.map((id) => users.find((u) => u.id === id)).filter(Boolean),
    ...users.filter((u) => !poolSet.has(u.id)),
  ] as TaskUser[];
  const checkedTotal = ordered.filter((u) => poolSet.has(u.id)).length;
  let checkedSeen = 0;
  const items = ordered.map((u) => {
    const checked = poolSet.has(u.id);
    const ordinal = checked ? checkedSeen++ : -1;
    const inner = u.avatar_data
      ? lazyImage(u.avatar_data, u.display_name ?? '')
      : initials(u.display_name);
    const move = (dir: string, labelKey: string, disabled: boolean) => html`
        <button type="button" class="row-action rotation-pool__move" data-rotation-move="${dir}" data-user-id="${u.id}"
                aria-label="${t(labelKey, { name: u.display_name ?? '' })}" ?disabled=${disabled}>
          <i data-lucide="chevron-${dir}" class="icon-md" aria-hidden="true"></i>
        </button>`;
    return html`
      <li class="rotation-pool__item" data-rotation-row data-user-id="${u.id}">
        <label class="user-ms__option rotation-pool__pick">
          <input type="checkbox" class="user-ms__checkbox" data-ms-input="task_rotation"
                 ${fieldDefault(String(u.id))} ?checked=${checked}>
          <span class="user-ms__avatar" style="background-color:${safeHexColor(u.avatar_color)};color:${getReadableTextColor(safeHexColor(u.avatar_color))}">
            ${inner}
          </span>
          <span class="user-ms__name">${u.display_name ?? ''}</span>
        </label>
        <span class="rotation-pool__moves">
          ${move('up', 'tasks.rotationMoveUp', !checked || ordinal === 0)}
          ${move('down', 'tasks.rotationMoveDown', !checked || ordinal === checkedTotal - 1)}
        </span>
      </li>`;
  });
  return html`
    <div class="user-ms" data-ms-name="task_rotation">
      <label class="label">${t('tasks.rotationPoolLabel')}</label>
      <ol class="rotation-pool__list">${items}</ol>
    </div>`;
}

/**
 * Die Verdrahtung des Rotationsabschnitts. Der Abschnitt haelt seine
 * Sichtbarkeit nicht selbst - er haelt sie gar nicht, wenn die Aufgabe nie
 * wiederkehren sollte - sondern folgt dem Frequenzfeld desselben Formulars:
 *
 * - Frequenz gewaehlt  => der Abschnitt darf mitreden (noch ohne Pool: erst ein
 * Modus macht die Personenfrage zur Frage).
 * - Frequenz geraeumt  => der Abschnitt verschwindet, aber der Modus bleibt
 * stehen, wenn einer gesetzt ist: ein versehentlicher Wechsel und zurueck
 * verschluckt ihn nicht (dieselbe Regel wie der Wochentags-Haken im
 * RRULE-Baustein). Und solange ein Modus gesetzt ist, bleibt der Abschnitt
 * sichtbar - die Absende-Pruefung meldet die Kombination erst, statt sie
 * still zu loeschen.
 * - Modus gewaehlt     => der Pool tritt hervor.
 *
 * Das Frequenzfeld liegt im geteilten RRULE-Baustein; der Lauscher haengt hier,
 * weil die Frage „gibt es diese Aufgabe zweimal?" nur das Formular beantworten
 * kann, nicht der Baustein.
 */
export function wireRotationGate(panel: HTMLElement) {
  const section = panel.querySelector<HTMLElement>('#task-rotation-section');
  if (!section) return;
  const modeSelect = panel.querySelector<HTMLSelectElement>('#task-rotation-mode');
  const poolWrap = panel.querySelector<HTMLElement>('#task-rotation-pool');
  // Dasselbe Dokument wie in bindRRuleEvents oben: der Dialog haengt im
  // Dokument, nicht in einem Shadow-Tree, und das Frequenzfeld kennt nur diese
  // eine Instanz je Formular.
  const freqSelect = document.querySelector<HTMLInputElement>('#task-rrule-freq');
  const sync = () => {
    const hasRule = !!freqSelect?.value;
    const hasMode = !!modeSelect?.value;
    section.hidden = !(hasRule || hasMode);
    if (poolWrap) poolWrap.hidden = !hasMode;
  };
  freqSelect?.addEventListener('change', sync);
  modeSelect?.addEventListener('change', sync);
  sync();
}

/** Die gesetzten Zeilen des Pool-Editors, in DOM-Reihenfolge (= Ablieferungsreihenfolge). */
function rotationCheckedRows(listEl: HTMLElement) {
  return [...listEl.children].filter((li) => li.querySelector<HTMLInputElement>('input.user-ms__checkbox')?.checked);
}

/**
 * Eine Pool-Zeile um `delta` Plaetze innerhalb der gesetzten Reihung verschieben
 * (dieselbe Bauart wie moveTaskRow: Verschieben im DOM, der Absende-Pfad liest
 * die Reihenfolge danach unveraendert aus dem Markup). Ueber die Raender der
 * Reihung hinaus gibt es nichts - false, wenn nichts zu tun war.
 */
export function moveRotationRow(row: HTMLElement, delta: number) {
  const listEl = row.parentElement;
  if (!listEl) return false;
  const checked = rotationCheckedRows(listEl);
  const idx = checked.indexOf(row);
  const target = idx + delta;
  if (idx === -1 || target < 0 || target >= checked.length) return false;
  if (delta < 0) listEl.insertBefore(row, checked[target]);
  else listEl.insertBefore(row, checked[target].nextSibling ?? null);
  return true;
}

/** Rand-Knoepfe: oben gibt es kein hoch, unten kein runter (wie in der Kategorieverwaltung). */
function syncRotationPoolButtons(listEl: HTMLElement) {
  const checked = rotationCheckedRows(listEl);
  for (const li of listEl.children) {
    const ordinal = checked.indexOf(li);
    for (const dir of ['up', 'down']) {
      const btn = li.querySelector<HTMLButtonElement>(`[data-rotation-move="${dir}"]`);
      if (!btn) continue;
      const disabled = ordinal === -1 || ordinal === (dir === 'up' ? 0 : checked.length - 1);
      if (disabled) btn.setAttribute('disabled', '');
      else btn.removeAttribute('disabled');
    }
  }
}

/**
 * Die beiden Schritte pro Zeile: Klick delegation, Tausch im DOM, Rand neu.
 * Das Haerkchen aendert die Reihung nicht (Abwahl ist Aussage genug) - nur die
 * Raender wandern mit.
 */
export function wireRotationOrder(panel: HTMLElement) {
  const listEl = panel.querySelector<HTMLElement>('#task-rotation-pool .rotation-pool__list');
  if (!listEl) return;
  listEl.addEventListener('click', (e: MouseEvent) => {
    const btn = (e.target as HTMLElement)?.closest?.('[data-rotation-move]') as HTMLButtonElement | null;
    if (!btn || btn.disabled) return;
    const row = btn.closest('[data-rotation-row]') as HTMLElement | null;
    if (!row) return;
    if (moveRotationRow(row, btn.dataset.rotationMove === 'up' ? -1 : 1)) vibrate(15);
    syncRotationPoolButtons(listEl);
  });
  listEl.addEventListener('change', (e: Event) => {
    if ((e.target as HTMLElement)?.matches?.('.user-ms__checkbox')) syncRotationPoolButtons(listEl);
  });
  syncRotationPoolButtons(listEl);
}
