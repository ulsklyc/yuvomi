/**
 * Module: oxlint plugin `yv` - one rule key per pattern tag
 * Purpose: Registers every pattern rule of scripts/generate-oxlint-overrides.mjs (RULES) under its
 *          own name: a selector rule as oxlint-plugin-eslint's no-restricted-syntax, so that
 *          .oxlintrc.json switches a tag on or off by its key (`yv/tx-driver`) instead of copying
 *          one selector list into every override; a rule written as code (`code: true`) as its
 *          implementation from scripts/oxlint-rules/. The selectors and where each rule holds
 *          live in the generator; this file only names the rules.
 * WHY: oxlint 1.93 loads a plugin file once and keeps only its first alias, so
 *      oxlint-plugin-eslint cannot be listed once per tag.
 */
import eslint from 'oxlint-plugin-eslint';
import { PLUGIN, RULES } from './generate-oxlint-overrides.mjs';
import { CODE_RULES } from './oxlint-rules/index.mjs';

const restricted = eslint.rules['no-restricted-syntax'];

/** @param {{ rule: string, code?: boolean }} r */
function implementation(r) {
  if (!r.code) return restricted;
  const rule = CODE_RULES[r.rule];
  if (!rule) throw new Error(`pattern rule ${r.rule} is marked code: true but scripts/oxlint-rules/ has no implementation`);
  return rule;
}

const stray = Object.keys(CODE_RULES).filter((name) => !RULES.some((r) => r.code && r.rule === name));
if (stray.length > 0) throw new Error(`scripts/oxlint-rules/ implements rules RULES does not name: ${stray.join(', ')}`);

export default {
  meta: { name: PLUGIN },
  rules: Object.fromEntries(RULES.map((r) => [r.rule, implementation(r)])),
};
