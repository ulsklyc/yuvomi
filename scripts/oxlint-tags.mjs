/**
 * Module: oxlint plugin `yv` - one rule key per pattern tag
 * Purpose: Registers every pattern rule of scripts/generate-oxlint-overrides.mjs (RULES) as
 *          oxlint-plugin-eslint's no-restricted-syntax under its own name, so that
 *          .oxlintrc.json switches a tag on or off by its key (`yv/tx-driver`) instead of
 *          copying one selector list into every override. The selectors and where each rule
 *          holds live in the generator; this file only names the rules.
 * WHY: oxlint 1.93 loads a plugin file once and keeps only its first alias, so
 *      oxlint-plugin-eslint cannot be listed once per tag.
 */
import eslint from 'oxlint-plugin-eslint';
import { PLUGIN, RULES } from './generate-oxlint-overrides.mjs';

const restricted = eslint.rules['no-restricted-syntax'];

export default {
  meta: { name: PLUGIN },
  rules: Object.fromEntries(RULES.map((r) => [r.rule, restricted])),
};
