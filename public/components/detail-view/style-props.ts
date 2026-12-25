/**
 * Module: style properties on a drawn element (phase 4, R3)
 * Purpose: sets named style properties through the CSSOM (`<div ${styleProps('color', c)}>`): a stored
 *          colour can only ever be the value of its property. In a bound `style="..."` a value with a
 *          semicolon would add declarations of its own.
 * Dependencies: lit-html, /utils/lit-draw.ts
 */
import { nothing } from 'lit-html';
import { directive, type ElementPart } from 'lit-html/directive.js';
import { ElementAttributes } from '/utils/lit-draw.ts';

class StyleProperties extends ElementAttributes {
  override render(..._nameValuePairs: string[]): unknown {
    return nothing;
  }

  protected attributes() {
    return {};
  }

  override update(part: ElementPart, pairs: unknown[]) {
    const { style } = part.element as HTMLElement;
    for (let i = 0; i < pairs.length; i += 2) style.setProperty(String(pairs[i]), String(pairs[i + 1]));
    return nothing;
  }
}

/** Name and value in turn: `styleProps('background-color', bg, 'color', ink)`. */
export const styleProps = directive(StyleProperties);
