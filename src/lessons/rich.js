/* The words of a lesson that are said to a person: what a goal asks, a hint,
 * what is said when the lesson is solved.
 *
 * They are written plainly, with two marks: `code` between backticks, for
 * what is to be typed, and $a formula$ between dollar signs, which is
 * typeset. A dollar sign that is meant as one is written \$.
 *
 *   Write `\frac{a}{b}` for $\frac{a}{b}$.
 */

import { h } from '../core/dom.js';
import { units, wrap } from '../preview/glue.js';

/** The parts of such a text: `{ kind: 'text' | 'code' | 'math', text }`, in order. */
export function richParts(text) {
  const parts = [];
  const add = (kind, value) => {
    if (value === '') return;
    const last = parts[parts.length - 1];
    if (kind === 'text' && last?.kind === 'text') last.text += value;
    else parts.push({ kind, text: value });
  };
  /* Outside code: formulas between two dollar signs that are not escaped. One left alone is a dollar sign. */
  const prose = (value) => {
    const pieces = value.split(/(?<!\\)\$/);
    const closed = pieces.length % 2 === 1;
    const plain = (piece) => piece.replaceAll('\\$', '$');
    pieces.forEach((piece, index) => {
      if (index % 2 === 0) add('text', plain(piece));
      else if (!closed && index === pieces.length - 1) add('text', `$${plain(piece)}`);
      else if (piece.trim() === '') add('text', `$${piece}$`);
      else add('math', piece.trim());
    });
  };
  // Code first: what is between backticks is as it is typed, dollar signs and all.
  const pieces = String(text ?? '').split('`');
  const closed = pieces.length % 2 === 1;
  pieces.forEach((piece, index) => {
    if (index % 2 === 0) prose(piece);
    else if (closed || index < pieces.length - 1) add('code', piece);
    else prose(`\`${piece}`);        // a backtick that is never closed is a backtick
  });
  return parts;
}

/**
 * Such a text as nodes for the page. `renderMath(tex)` gives the HTML of a
 * formula (null where it cannot be typeset: the formula is then shown as it
 * is written).
 */
export function rich(text, renderMath = () => null) {
  const nodes = richParts(text).map((part) => {
    if (part.kind === 'text') return document.createTextNode(part.text);
    if (part.kind === 'code') return h('code', { dir: 'ltr' }, part.text);
    const html = renderMath(part.text);
    return html === null ? h('code', { dir: 'ltr' }, `$${part.text}$`) : h('span', { class: 'rich-math', dir: 'ltr', html });
  });
  // A formula keeps the full stop that follows it, here as in a note (preview/glue.js).
  const found = units(nodes.map((node) => (node.nodeType === 3 ? { text: node.data } : { math: node.classList.contains('rich-math') })));
  if (found.length === 0) return nodes;
  const line = document.createDocumentFragment();
  line.append(...nodes);
  wrap(line, nodes, found, 'rich-word');
  return [...line.childNodes];
}

/** The same text as plain words: for a tooltip, or a name that is read out. */
export const richText = (text) => richParts(text).map((part) => part.text).join('');
