/* The palette: one field that leads everywhere.
 *
 * A few letters find a note, a command, a heading of the open note, a theme
 * or a setting; the arrows walk the list and Enter chooses. What is listed
 * and what choosing it does is a page's business (src/app/palette-pages.js);
 * the palette draws the page that the field asks for.
 *
 *   field begins with   page
 *   >                   commands
 *   @                   headings of this note
 *   ?                   what can be typed
 *   anything else       notes
 *
 * A page with no character of its own (themes, settings) is come to from a
 * command. Its name stands before the field, and Backspace in the empty field
 * leads back to the commands.
 *
 * The field is a combobox: the focus stays in it, and the list tells which of
 * its options is the active one. Tab does not leave it (there is nowhere to
 * go: the buttons of the foot are for the pointer), and a press anywhere else
 * in the palette does not take the focus from it. How many were found is said
 * to a screen reader a moment after the typing stops.
 */

import { h } from '../core/dom.js';
import { press } from '../core/press.js';
import { onBackdropClick } from './dialog.js';
import { icon } from './icons.js';

const MOST = 120;         // options drawn at once: more than that is found by typing, not by walking
const LEAP = 8;           // how far Page Up and Page Down go

/* A label with the letters that were typed marked in it. */
function marked(text, ranges = []) {
  const nodes = [];
  let pos = 0;
  for (const [from, to] of ranges) {
    if (from < pos || to > text.length) continue;
    if (from > pos) nodes.push(text.slice(pos, from));
    nodes.push(h('mark', text.slice(from, to)));
    pos = to;
  }
  if (pos < text.length) nodes.push(text.slice(pos));
  return nodes;
}

/**
 * `pages`: the pages there are (palette-pages.js). `back`: the id of the page
 * that Backspace leads to from a page with no character of its own.
 * Returns `{ open(id, { query }), toggle(id), close(), isOpen, page }`.
 */
export function createPalette({ pages, back = null }) {
  const byId = new Map(pages.map((page) => [page.id, page]));
  const byPrefix = new Map(pages.filter((page) => page.prefix).map((page) => [page.prefix, page]));
  const plain = pages.find((page) => page.prefix === '') ?? pages[0];

  let page = null;          // the page that is shown (null while the palette is closed)
  let items = [];
  let options = [];
  let active = -1;
  let before = null;        // what had the focus when the palette opened

  const name = h('span', { class: 'palette-name', id: 'palette-name', hidden: true });
  const input = h('input', {
    class: 'palette-input', type: 'text', role: 'combobox', autocomplete: 'off', autocapitalize: 'off', spellcheck: false,
    'aria-expanded': 'true', 'aria-controls': 'palette-list', 'aria-autocomplete': 'list', 'aria-label': 'Go to a note, or run a command',
  });
  const list = h('div', { class: 'palette-list', id: 'palette-list', role: 'listbox', 'aria-label': 'What was found' });
  const empty = h('p', { class: 'palette-empty' });
  // Read aloud when what is in it changes. It is there from the start: a place that appears
  // together with its words is not listened to yet.
  const told = h('p', { class: 'spoken', role: 'status' });
  let telling = 0;
  /* Say `text` once the typing has stopped: not a count for every letter. */
  const tell = (text) => {
    clearTimeout(telling);
    telling = setTimeout(() => { told.textContent = text; }, 500);
  };
  const ways = h('span', { class: 'palette-ways' }, pages.filter((entry) => entry.prefix).map((entry) => {
    const way = h('button', { class: 'palette-way', type: 'button', tabIndex: -1, title: entry.name, dataset: { page: entry.id } }, h('kbd', entry.prefix), entry.short ?? entry.name);
    way.addEventListener('click', () => {
      show(entry);
      input.focus();
    });
    return way;
  }));
  const foot = h(
    'div',
    { class: 'palette-foot' },
    h('span', { class: 'palette-keys', 'aria-hidden': 'true' }, h('kbd', '\u2191'), h('kbd', '\u2193'), 'to move', h('kbd', 'Enter'), 'to choose', h('kbd', 'Esc'), 'to close'),
    ways,
  );
  const dialog = h(
    'dialog',
    { class: 'palette', 'aria-label': 'Go to a note, or run a command' },
    h('div', { class: 'palette-field' }, icon('search'), name, input),
    list,
    empty,
    foot,
    told,
  );

  const pinned = () => page.prefix === null;
  const query = () => (pinned() ? input.value : input.value.slice(page.prefix.length));

  function activate(index, { scroll = true } = {}) {
    if (index === active) return;
    options[active]?.setAttribute('aria-selected', 'false');
    active = index;
    const option = options[index];
    if (!option) {
      input.removeAttribute('aria-activedescendant');
      return;
    }
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    if (scroll) option.scrollIntoView({ block: 'nearest' });
    items[index].preview?.();
  }

  function close() {
    if (!page) return;
    const left = page;
    page = null;
    clearTimeout(telling);
    told.textContent = '';
    dialog.close();
    dialog.remove();
    if (before?.isConnected && document.activeElement !== before) before.focus({ preventScroll: true });
    before = null;
    left.leave?.();
  }

  function choose(index = active) {
    const item = items[index];
    if (!item) return;
    if (item.stays) {
      item.run();
      return;
    }
    // Closed first: what is chosen may open something of its own, or want the focus where it was.
    close();
    item.run();
  }

  /* Draw what the page finds for what is typed. `begin`: start on the item the page would begin on. */
  function draw(begin = false) {
    const found = page.find(query());
    items = found.slice(0, MOST);
    options = [];
    active = -1;
    input.removeAttribute('aria-activedescendant');
    const nodes = [];
    let group = null;
    let heading;
    items.forEach((item, index) => {
      const option = h(
        'div',
        { class: 'palette-item', role: 'option', id: `palette-option-${index}`, 'aria-selected': 'false', style: item.depth ? { '--depth': item.depth } : null },
        item.icon ? icon(item.icon) : null,
        h('span', { class: 'palette-label', dir: item.dir ?? null }, marked(item.label, item.ranges)),
        item.detail ? h('span', { class: 'palette-detail', dir: 'auto' }, item.detail) : null,
        item.hint ? h('kbd', item.hint) : null,
      );
      options.push(option);
      if (item.heading !== heading || !group) {
        heading = item.heading;
        const id = `palette-group-${nodes.length}`;
        group = heading
          ? h('div', { class: 'palette-group', role: 'group', 'aria-labelledby': id }, h('div', { class: 'palette-heading', id, role: 'presentation' }, heading))
          : h('div', { class: 'palette-group', role: 'presentation' });
        nodes.push(group);
      }
      group.append(option);
    });
    if (found.length > items.length) {
      nodes.push(h('p', { class: 'palette-more', role: 'presentation' }, `and ${found.length - items.length} more: a few letters find the one you want`));
    }
    list.replaceChildren(...nodes);
    list.hidden = items.length === 0;
    input.setAttribute('aria-expanded', String(items.length > 0));
    empty.hidden = items.length > 0;
    empty.textContent = items.length > 0 ? '' : page.empty;
    if (items.length === 0) tell(page.empty);
    else tell(found.length > items.length ? `${found.length} found, the first ${items.length} are listed.` : `${found.length} found.`);
    list.scrollTop = 0;
    // Nothing is found, so nothing is being looked at: what the last item showed is taken off.
    if (items.length === 0) page.leave?.();
    const first = begin && query() === '' ? items.findIndex((item) => item.id === page.first?.()) : -1;
    activate(items.length === 0 ? -1 : Math.max(0, first));
  }

  /* Show a page, with `text` as what is looked for on it. */
  function show(next, text = '') {
    if (page && page !== next) page.leave?.();
    page = next;
    name.hidden = !pinned();
    name.textContent = next.name;
    input.value = pinned() ? text : next.prefix + text;
    input.placeholder = next.placeholder ?? '';
    if (pinned()) input.setAttribute('aria-describedby', 'palette-name');
    else input.removeAttribute('aria-describedby');
    for (const way of ways.children) way.setAttribute('aria-pressed', String(way.dataset.page === next.id));
    draw(true);
    // A page that is still fetching what it lists says so, and is drawn again when it has it,
    // unless something has been typed by then: that is drawn as it is typed.
    const again = () => {
      if (page === next && dialog.open) draw(query() === '');
    };
    next.ready?.()?.then(again, again);
  }

  input.addEventListener('input', () => {
    if (!pinned()) {
      // The first character says which page: none of them is the notes.
      const next = byPrefix.get(input.value[0]) ?? plain;
      if (next !== page) {
        show(next, input.value.slice(next.prefix.length));
        return;
      }
    }
    draw();
  });

  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: LEAP, PageUp: -LEAP }[event.key];
    if (step && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      if (items.length === 0) return;
      const leap = Math.abs(step) > 1;
      // The arrows go round; a leap stops at the ends.
      const next = leap ? Math.max(0, Math.min(items.length - 1, active + step)) : (active + step + items.length) % items.length;
      activate(next);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // One press chooses once. What is chosen may leave the focus in the source, or open the
      // palette again on another page: a key that is still held is not Enter there as well.
      press.spend(event);
      choose();
    } else if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      // Nothing else in the palette takes the focus: Tab would lose it to the page behind, which cannot be reached.
      event.preventDefault();
    } else if (event.key === 'Backspace' && input.value === '' && pinned() && byId.has(back)) {
      event.preventDefault();
      show(byId.get(back));
    }
  });

  // A press on the palette is no reason for the field to lose the focus: on the list, the foot,
  // the looking glass, the name of the page or the line that says nothing was found.
  dialog.addEventListener('mousedown', (event) => {
    if (event.target !== input) event.preventDefault();
  });
  const optionAt = (event) => options.indexOf(event.target.closest?.('.palette-item'));
  // The pointer makes an option the active one by going to it, not by the list moving under it.
  let pointer = '';
  list.addEventListener('pointermove', (event) => {
    const at = `${event.clientX},${event.clientY}`;
    if (at === pointer) return;
    pointer = at;
    const index = optionAt(event);
    if (index >= 0) activate(index, { scroll: false });
  });
  list.addEventListener('click', (event) => {
    const index = optionAt(event);
    if (index >= 0) choose(index);
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  // Closed by anything else than close(): what a close has to do is done all the same. (The event
  // comes a moment after the closing; by then the palette may be open again, on another page.)
  dialog.addEventListener('close', () => {
    if (!dialog.open) close();
  });
  onBackdropClick(dialog, close);

  function open(id = plain.id, { query: text = '' } = {}) {
    const next = byId.get(id);
    if (!next) return false;
    if (!page) {
      before = document.activeElement;
      document.body.append(dialog);
      dialog.showModal();
    }
    show(next, text);
    input.focus();
    // After the character that leads to the page: what is typed comes after it.
    input.setSelectionRange(input.value.length, input.value.length);
    return true;
  }

  return {
    element: dialog,
    open,
    close,
    /** Open the page, or close the palette if that is the page it shows. */
    toggle(id) {
      if (page && page.id === id) close();
      else open(id);
    },
    get isOpen() {
      return page !== null;
    },
    /** The id of the page that is shown (null if the palette is closed). */
    get page() {
      return page?.id ?? null;
    },
  };
}
