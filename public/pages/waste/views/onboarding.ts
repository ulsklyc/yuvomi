/**
 * The presets and the one onboarding block of a household without a waste type.
 * Part of the waste page; the entry and the order of the parts: waste/index.ts.
 */

import { t } from '/i18n.js';
import { html, nothing } from 'lit-html';
import { foreign } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';
import { emptyStateHTML } from '/utils/empty-state.js';
import { TYPE_PRESETS } from '../constants.ts';
import { state } from '../state.ts';
import { presetLabel, readOnly } from '../common.ts';
import type { TypePreset } from '../constants.ts';

/**
 * Die Vorlagen, die der Haushalt noch nicht hat (R20). Im Onboarding standen
 * sechs Chips, nach der ersten Abfallart keiner mehr - wer Bio und Papier
 * auch braucht, musste in den Dialog. Jetzt bleiben die uebrigen als leise
 * Zeile unter den Karten.
 *
 * VORHANDEN HEISST: gleicher Name in der eigenen Sprache (ohne Gross/klein)
 * ODER Symbol und Farbe der Vorlage. Der Name allein reicht nicht, weil die
 * Vorlage ihn in der Sprache dessen anlegt, der getippt hat: legt ein
 * Mitglied auf Deutsch "Bioabfall" an, bot die Zeile einem englischen
 * Mitglied "Organic" erneut an, und ein Tipp legte die Dublette an
 * (Codex-Review PR #2053). Symbol und Farbe schreibt die Vorlage in jeder
 * Sprache gleich, und jede Vorlage traegt ein eigenes Symbol. Eine eigene
 * Art trifft das Paar nur, wenn sie Symbol UND Farbe der Vorlage waehlt - dann
 * ist sie diese Vorlage; ein Import landet auf `DEFAULT_TYPE_COLOR` (#22C55E),
 * keiner Vorlagenfarbe. Ohne Schemaaenderung, ohne alle Sprachdateien zu laden.
 */
export function remainingTypePresets(types = state.types) {
  const names = new Set(types.map((type) => String(type.name ?? '').trim().toLowerCase()));
  const looks = new Set(types.map((type) => `${type.icon ?? ''}|${String(type.color ?? '').toUpperCase()}`));
  return TYPE_PRESETS.filter((preset) => !names.has(presetLabel(preset).trim().toLowerCase())
    && !looks.has(`${preset.icon}|${preset.color.toUpperCase()}`));
}

/**
 * EINE VORLAGE IST EINE ANLEGEN-HANDLUNG, KEIN FILTER (R24, G2-Entsorgung-P3-1).
 * Sie stand als `.filter-chip` da - Filter-Optik fuer einen Knopf, der sofort
 * eine Abfallart anlegt, und darum 48px am Desktop, wo jeder Filterchip `--sm`
 * traegt. Jetzt der kleine Sekundaerknopf mit der Glyphe der Art; ihre Farbe
 * kommt als Variable (`--waste-type-color`, waste.css), nicht als Farbe am
 * Zeichen.
 */
function presetButtonHtml(preset: TypePreset): Markup {
  return html`
      <button type="button" class="btn btn--secondary btn--sm waste-onboarding__preset" data-action="create-preset-type" data-preset="${preset.key}" style="--waste-type-color:${preset.color}">
        <i data-lucide="${preset.icon}" class="icon-md" aria-hidden="true"></i>
        <span>${presetLabel(preset)}</span>
      </button>`;
}

export function remainingPresetsHtml(): Markup {
  if (readOnly()) return nothing;
  const presets = remainingTypePresets();
  if (!presets.length) return nothing;
  return html`<div class="waste-type-presets-more" role="group" aria-label=${t('waste.typePresetLabel')}>${presets.map(presetButtonHtml)}</div>`;
}

/**
 * Pure: der EINE Onboarding-Block. Die Vorlagen stehen als Chips da und legen
 * mit einem Tipp an (Name, Symbol und Farbe der Vorlage) - vorher lagen sie
 * zwei Schritte tief im Dialog hinter "Mit einer Vorlage starten". Darunter
 * der zweite Weg, den viele Kommunen anbieten: der ICS-Import, der Arten
 * gleich mitbringt. Nur-lesen bekommt denselben Leerzustand ohne Schreibweg.
 */
export function onboardingHtml({ readOnly: ro, emptyHtml = null }: { readOnly: boolean; emptyHtml?: string | null }): Markup {
  // `emptyHtml` nur fuer den Test (die DOM-Attrappe dort baut keinen
  // Leerzustand); die Seite laesst ihn weg.
  // Der Satz beschreibt, was darunter steht (R23 S10, Critique G2 P3: er
  // nannte "Restmuell, Bio, Papier" ueber Chips, die anders heissen, und
  // keinen Import). Nur-lesen hat weder Vorlagen noch Import - dort der Titel allein.
  const empty = foreign(emptyHtml ?? emptyStateHTML({
    icon: 'trash-2',
    title: t('waste.emptyTypesTitle'),
    description: ro ? '' : t('waste.emptyTypesDescription'),
  }));
  if (ro) return html`<div class="waste-onboarding">${empty}</div>`;
  const chips = TYPE_PRESETS.map(presetButtonHtml);
  return html`
    <div class="waste-onboarding">
      ${empty}
      <div class="waste-onboarding__presets" role="group" aria-label="${t('waste.typePresetLabel')}">${chips}
      </div>
      <button type="button" class="btn btn--ghost waste-onboarding__import" data-action="open-import">
        <i data-lucide="upload" class="icon-md" aria-hidden="true"></i>
        <span>${t('waste.importFileAction')}</span>
      </button>
    </div>`;
}
