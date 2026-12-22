import { api } from '/api.js';
import { t } from '/i18n.js';
import { captureOpenContext, confirmModal, isModalContextCurrent } from '/components/modal.js';
import { settingRowHtml, settingSwitchRowHtml } from '/settings/components.ts';
import { getPreferences, savePreferences, type Preferences } from '/settings/preferences-cache.ts';
import { errorSentence } from '/utils/friendly-error.ts';
import type { SettingsRenderParams } from '/settings/registry.ts';

// Spiegelt MAX_POINTS in server/routes/tasks.js.
const MAX_TASK_POINTS = 10000;

// KEIN AN/AUS-SCHALTER MEHR (Re-Critique 2026-09-27, A7 P1-3): "Belohnungen
// aktivieren" stand hier UND in Aktive Module - zwei Schalter fuer denselben
// Eintrag in `disabled_modules`. Das Modul geht nur noch dort an und aus; die
// Statuszeile des Blatts (shell.js) zeigt den Zustand und verlinkt dorthin.

function renderPage(container: HTMLElement, preferences: Preferences) {
  container.replaceChildren();
  container.insertAdjacentHTML('beforeend', `
    <section class="settings-section">
      <!-- ZWEI ZEILEN IN EINEM TRAEGER (R17, E9), vorher zwei Karten mit je
           einem Kartentitel ("Einloesungen", "Standard-Punkte") ueber genau
           einem Bedienelement. Die Zeilen tragen die Namen der Bedienelemente;
           die Kartentitel sagten dasselbe in einem Wort. -->
      <div class="row-carrier settings-group">
        ${settingSwitchRowHtml({
          label: t('settings.rewardsApprovalLabel'),
          checked: preferences.rewards_require_approval !== false,
          description: t('settings.rewardsApprovalHint'),
          descriptionId: 'rewards-require-approval-hint',
          attrs: { id: 'rewards-require-approval', 'aria-describedby': 'rewards-require-approval-hint' },
        })}
        ${settingSwitchRowHtml({
          label: t('settings.rewardsLateDecayLabel'),
          checked: preferences.tasks_late_decay_enabled === true,
          description: t('settings.rewardsLateDecayHint'),
          descriptionId: 'tasks-late-decay-hint',
          attrs: { id: 'tasks-late-decay', 'aria-describedby': 'tasks-late-decay-hint' },
        })}
        <!-- EIN SPEICHERMODELL AUF DER SEITE (Re-Critique 2026-09-27, A7 P2-8):
             der Schalter daneben speichert sofort, also tut es das Zahlenfeld
             auch - beim Verlassen und mit Enter. Ein eigener Speichern-Knopf nur
             fuer dieses Feld liess offen, ob die Schalter ihn auch brauchen. -->
        ${settingRowHtml({
          label: t('settings.rewardsDefaultPointsLabel'),
          labelFor: 'rewards-default-points',
          description: t('settings.rewardsDefaultPointsHint'),
          descriptionId: 'rewards-default-points-hint',
          extra: `<p class="form-hint" id="rewards-default-points-off-hint">${t('settings.rewardsDefaultPointsOffHint')}</p>
            <div id="rewards-default-points-error" class="form-error" role="alert" hidden></div>`,
          control: `<form class="settings-row-form" id="rewards-default-points-form" novalidate autocomplete="off">
            <input class="form-input" type="number" id="rewards-default-points" inputmode="numeric"
                   min="0" max="${MAX_TASK_POINTS}" step="1" enterkeyhint="done"
                   aria-describedby="rewards-default-points-hint rewards-default-points-off-hint rewards-default-points-error"
                   value="${Number(preferences.tasks_default_points) || 0}">
          </form>`,
        })}
      </div>
    </section>
  `);
}

function bindEvents(container: HTMLElement, preferences: Preferences) {
  const approvalToggle = container.querySelector<HTMLInputElement>('#rewards-require-approval');
  approvalToggle?.addEventListener('change', async () => {
    approvalToggle.disabled = true;
    try {
      await savePreferences({ rewards_require_approval: approvalToggle.checked });
      window.yuvomi?.showToast(t('settings.rewardsSaved'), 'success');
    } catch (error) {
      approvalToggle.checked = !approvalToggle.checked;
      window.yuvomi?.showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
    } finally {
      approvalToggle.disabled = false;
    }
  });

  // Spaetabzug ist opt-in (Standard aus) - der Schalter spiegelt den
  // gespeicherten Wert, `=== true`, damit fehlende Einstellung aus bleibt.
  const lateDecayToggle = container.querySelector<HTMLInputElement>('#tasks-late-decay');
  lateDecayToggle?.addEventListener('change', async () => {
    lateDecayToggle.disabled = true;
    try {
      await savePreferences({ tasks_late_decay_enabled: lateDecayToggle.checked });
      window.yuvomi?.showToast(t('settings.rewardsSaved'), 'success');
    } catch (error) {
      lateDecayToggle.checked = !lateDecayToggle.checked;
      window.yuvomi?.showToast(errorSentence(error, 'settings.preferenceSaveFailed'), 'danger');
    } finally {
      lateDecayToggle.disabled = false;
    }
  });

  bindDefaultPoints(container, preferences);
}

/**
 * Standard-Punkte für neue Aufgaben (#578). Speichert wie die Schalter der
 * Seite ohne eigenen Knopf: beim Verlassen des Feldes und mit Enter
 * (Re-Critique 2026-09-27, H12). Die Rückfrage, ob bestehende Aufgaben
 * mitgezogen werden, folgt dem gespeicherten Wert wie bisher - der Abschluss
 * der Eingabe ist jetzt das Verlassen des Feldes statt eines Klicks.
 *
 * Nicht bei jedem `change`: an Zahlenfeldern feuert er auch für jeden
 * Pfeilschritt, und jeder Zwischenwert wäre ein Schreibzugriff samt Rückfrage.
 * Escape nimmt eine noch nicht gespeicherte Eingabe zurück.
 */
export function bindDefaultPoints(container: HTMLElement, preferences: Preferences) {
  const form     = container.querySelector<HTMLFormElement>('#rewards-default-points-form');
  const input    = container.querySelector<HTMLInputElement>('#rewards-default-points')!;
  const errorEl  = container.querySelector<HTMLElement>('#rewards-default-points-error')!;
  if (!form || !input) return;

  let persisted = Number(preferences.tasks_default_points) || 0;
  let saving = false;

  const showError = (message: string) => {
    errorEl.textContent = message;
    errorEl.hidden = false;
    input.setAttribute('aria-invalid', 'true');
  };
  const clearError = () => {
    errorEl.hidden = true;
    input.removeAttribute('aria-invalid');
  };

  async function commit() {
    if (saving) return;
    const raw = String(input.value ?? '').trim();
    const next = Math.trunc(Number(raw));
    if (raw === '' || !Number.isFinite(next) || next < 0 || next > MAX_TASK_POINTS) {
      showError(t('settings.rewardsDefaultPointsInvalid', { max: MAX_TASK_POINTS }));
      return;
    }
    clearError();
    if (next === persisted) {
      input.value = String(next);
      return;
    }

    // Feld sperren, solange der Request laeuft - sonst ueberschreibt der
    // Erfolgspfad eine Eingabe, die waehrenddessen getippt wurde. `readOnly`
    // statt `disabled`: ein deaktiviertes Feld verliert nach Enter den Fokus.
    saving = true;
    input.readOnly = true;
    input.setAttribute('aria-busy', 'true');
    const previous = persisted;
    // Die Rueckfrage zum Nachziehen entsteht erst aus zwei Antworten (#2134):
    // wer inzwischen einen Dialog geoeffnet hat, bekommt sie nicht daruebergelegt.
    const context = captureOpenContext();
    try {
      await savePreferences({ tasks_default_points: next });
      persisted = next;
      input.value = String(next);
      preferences.tasks_default_points = next;
      window.yuvomi?.showToast(t('settings.rewardsDefaultPointsSaved'), 'success');
    } catch (error) {
      input.value = String(previous); // Rollback
      showError(errorSentence(error, 'settings.preferenceSaveFailed'));
      return;
    } finally {
      saving = false;
      input.readOnly = false;
      input.removeAttribute('aria-busy');
    }

    // Wer das Blatt schon verlassen hat, bekommt die Rueckfrage nicht auf der
    // naechsten Seite: der neue Standard ist gespeichert, das Nachziehen optional.
    if (input.isConnected) await offerRebase(previous, next, context);
  }

  // Die Handler geben das Versprechen zurueck: dem Browser ist es gleich, ein
  // Test kann so auf den ganzen Speichervorgang warten.
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    return commit();
  });
  input.addEventListener('blur', () => commit());
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || saving) return;
    input.value = String(persisted);
    clearError();
  });
}

/**
 * Nach einer Änderung anbieten, noch nicht erledigte Aufgaben nachzuziehen, die
 * auf dem alten Standard stehen. Erledigte bleiben außen vor, weil ihre Punkte
 * bereits im Ledger gutgeschrieben sind. Die Anzahl steht im Dialog, damit der
 * Wechsel vor der Bestätigung sichtbar ist.
 */
async function offerRebase(from: number, to: number, context: ReturnType<typeof captureOpenContext>) {
  if (from <= 0) return; // ohne vorherigen Standard gibt es nichts nachzuziehen

  let count = 0;
  try {
    const res = await api.get(`/tasks/points/affected?points=${from}`);
    count = Number(res?.data?.count) || 0;
  } catch {
    return; // Nachziehen ist optional — der neue Standard ist bereits gespeichert
  }
  if (count <= 0 || !isModalContextCurrent(context)) return;

  const confirmed = await confirmModal(
    t('settings.rewardsDefaultPointsRebaseTitle', { count, from, to }),
    {
      confirmLabel: t('settings.rewardsDefaultPointsRebaseConfirm'),
      detail: t('settings.rewardsDefaultPointsRebaseDetail'),
    },
  );
  if (!confirmed) return;

  try {
    const res = await api.post('/tasks/points/rebase', { from, to });
    const updated = Number(res?.data?.updated) || 0;
    window.yuvomi?.showToast(t('settings.rewardsDefaultPointsRebased', { count: updated }), 'success');
  } catch (error) {
    window.yuvomi?.showToast(errorSentence(error), 'danger');
  }
}

export async function render(container: HTMLElement, { user }: SettingsRenderParams) {
  void user;
  const preferences = await getPreferences();
  renderPage(container, preferences);
  bindEvents(container, preferences);
}
