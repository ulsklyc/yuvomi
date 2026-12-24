/**
 * The content of a swipe panel, held back in a `<template>` until the first
 * swipe: the lit twin of `deferredRevealHtml` in utils/swipe-row.ts (the same
 * element, the same attribute, held by test:lit-draw). lit keeps no part
 * inside `<template>` content (LIT-BINDING), so the template is built as a
 * node and its content drawn into it, through the same fragment path as
 * `draw()` (#3338).
 *
 * ITS ICONS STAY PLACEHOLDERS (`icons: false`): the panel is seen only during
 * a swipe, and `expandSwipeReveals` in utils/swipe-row.ts materialises its
 * icons when it hangs the content in (R22, D22). Materialising them at draw
 * time would cost two icons per row on every list build.
 *
 * Used by the task card and the shopping row (item-row, placement).
 */

import { nothing } from 'lit-html';
import { Directive, PartType, directive } from 'lit-html/directive.js';
import type { ChildPart, PartInfo } from 'lit-html/directive.js';
import { REVEAL_ATTR } from '/utils/swipe-row.ts';
import { fragmentOf } from '/utils/lit-draw.ts';
import type { Markup } from '/utils/lit-draw.ts';

class DeferredReveal extends Directive {
  constructor(part: PartInfo) {
    super(part);
    if (part.type !== PartType.CHILD) throw new Error('deferredReveal() belongs in child position');
  }

  render(_content: Markup): unknown {
    return nothing;
  }

  override update(part: ChildPart, [content]: [Markup]) {
    const scope = part.options?.creationScope as Document | undefined;
    const doc = typeof scope?.createElement === 'function' ? scope : document;
    const tpl = doc.createElement('template');
    tpl.setAttribute(REVEAL_ATTR, '');
    tpl.content.append(fragmentOf(content, doc, { icons: false }));
    return tpl;
  }
}

export const deferredReveal = directive(DeferredReveal);
