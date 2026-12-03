// oxlint-plugin-eslint brings no types. scripts/oxlint-tags.mjs only reads one rule from it
// and hands it on to oxlint under the names of the pattern rules, so its shape stays opaque.
declare module 'oxlint-plugin-eslint' {
  const plugin: { rules: Record<string, unknown> };
  export default plugin;
}
