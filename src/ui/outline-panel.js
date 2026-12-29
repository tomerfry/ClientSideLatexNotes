/* The outline of the open note: its headings, and the theorems under them.
 * A click goes there, in the editor and in the preview. */

import { h } from '../core/dom.js';

export function createOutlinePanel({ onJump }) {
  const list = h('ol', { class: 'outline-list', 'aria-label': 'Outline of the note' });
  const empty = h(
    'div',
    { class: 'panel-empty' },
    h('b', 'No headings yet'),
    'A note gets an outline from its ',
    h('code', '\\section{\u2026}'),
    ' commands and from its theorems.',
  );
  const element = h('div', { class: 'panel outline-panel' }, h('div', { class: 'panel-body' }, list, empty));
  let entries = [];
  let items = [];
  let active = -1;

  /* `dir`: the direction the note is written in. Its outline is written the same way. */
  function update(outline, dir = 'ltr') {
    entries = Array.isArray(outline) ? outline : [];
    list.dir = dir === 'rtl' ? 'rtl' : 'ltr';
    const sections = entries.filter((entry) => entry.kind === 'section');
    const top = sections.length > 0 ? Math.min(...sections.map((entry) => entry.level)) : 0;
    let depth = 0;
    items = entries.map((entry, index) => {
      const section = entry.kind === 'section';
      if (section) depth = Math.max(0, entry.level - top);
      const button = h(
        'button',
        { class: 'outline-go', type: 'button', title: entry.title, onClick: () => onJump(entries[index]) },
        section && entry.number ? h('span', { class: 'outline-number' }, entry.number) : null,
        h('span', { class: 'outline-title', dir: 'auto' }, entry.title || (section ? 'Untitled section' : 'Theorem')),
      );
      const indent = section ? depth : depth + 1;
      return h('li', {
        class: ['outline-item', section ? 'outline-section' : 'outline-theorem'],
        dataset: { depth: indent },
        style: { '--depth': indent },
      }, button);
    });
    list.replaceChildren(...items);
    list.hidden = items.length === 0;
    empty.hidden = items.length > 0;
    active = -1;
  }

  /** Mark where `pos` is: the last entry that begins at or before it. */
  function setActive(pos) {
    let index = -1;
    for (let i = 0; i < entries.length; i += 1) {
      if (entries[i].pos <= pos) index = i;
      else break;
    }
    if (index === active) return;
    items[active]?.firstElementChild.removeAttribute('aria-current');
    items[index]?.firstElementChild.setAttribute('aria-current', 'location');
    active = index;
  }

  update([]);
  return { element, update, setActive };
}
