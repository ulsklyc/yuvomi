/**
 * The content of a swipe panel, held back in a `<template>` until the first
 * swipe (`deferredRevealHtml` in utils/swipe-row.js, the same element and
 * attribute): lit keeps no part inside `<template>` content (LIT-BINDING), so
 * the template is built as a node and its content drawn into it. The same
 * directive as in tasks/views/card.ts; it moves into a shared util once a
 * third page needs it.
 * Part of the shopping page; the entry and the order of the layers: shopping/index.ts.
 */

import { nothing, render } from 'lit-html';
import { Directive, PartType, directive } from 'lit-html/directive.js';
import type { ChildPart, PartInfo } from 'lit-html/directive.js';
import { REVEAL_ATTR } from '/utils/swipe-row.js';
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
    render(content, tpl.content, { creationScope: doc });
    return tpl;
  }
}

export const deferredReveal = directive(DeferredReveal);
