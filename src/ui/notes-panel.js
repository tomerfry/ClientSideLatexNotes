/* The list of notes: find one, open one, make one, throw one away.
 *
 * The panel only shows the library and asks for things to happen: every
 * action goes through `actions`, so the same things can be done from a menu
 * or a key elsewhere.
 */

import { h } from '../core/dom.js';
import { timeAgo } from '../core/util.js';
import { nameOf } from '../notes/library.js';
import { icon } from './icons.js';
import { openMenu } from './menu.js';

const RENDER_EVERY_MS = 200;       // while a note is typed in, the list follows at this pace
const CLOCK_EVERY_MS = 30_000;     // "5 min ago" has to become "6 min ago"

const SORTS = [['updated', 'Last changed first'], ['created', 'Newest first'], ['title', 'By name']];

/**
 * actions: { open(id), create(), duplicate(id), download(id), pin(id, on), trash(id), restore(id),
 *            remove(id), emptyTrash(), importFiles(), exportAll(), welcome(), hebrew() }
 */
export function createNotesPanel({ library, settings, actions }) {
  let current = null;
  let query = '';
  let renderTimer = 0;
  let lastRender = 0;
  const rows = new Map();          // id -> { note, key, element }
  let places = new Map();          // id -> where the note was when the list was drawn (see placeOf)

  const search = h('input', {
    class: 'input notes-search', type: 'search', placeholder: 'Search notes', spellcheck: false,
    'aria-label': 'Search notes', autocomplete: 'off',
  });
  const create = h('button', { class: 'btn icon', type: 'button', title: 'New note', 'aria-label': 'New note', onClick: () => actions.create() }, icon('plus'));
  const more = h('button', { class: 'btn icon ghost', type: 'button', title: 'More', 'aria-label': 'More about notes' }, icon('more'));
  const list = h('ul', { class: 'notes-list', role: 'list', 'aria-label': 'Notes' });
  const empty = h('div', { class: 'panel-empty', hidden: true });
  const trashList = h('ul', { class: 'notes-list trash-list', role: 'list', 'aria-label': 'Notes in the trash' });
  const trashCount = h('span', { class: 'trash-count' });
  const emptyTrash = h('button', { class: 'btn ghost trash-empty', type: 'button', onClick: () => actions.emptyTrash() }, 'Empty the trash');
  const trash = h(
    'details',
    { class: 'trash', hidden: true },
    h('summary', icon('trash'), 'Trash', trashCount),
    trashList,
    emptyTrash,
  );
  const storage = h('p', { class: 'panel-foot' });
  const element = h(
    'div',
    { class: 'panel notes-panel' },
    h('div', { class: 'panel-head' }, search, create, more),
    h('div', { class: 'panel-body' }, list, empty, trash),
    storage,
  );

  more.addEventListener('click', () => openMenu(more, [
    { label: 'Import files\u2026', icon: 'upload', run: () => actions.importFiles() },
    { label: 'Download all notes (.zip)', icon: 'download', run: () => actions.exportAll(), disabled: library.size === 0 },
    null,
    { heading: 'Order' },
    ...SORTS.map(([value, label]) => ({
      label, checked: settings.get('notes.sort') === value, run: () => settings.set('notes.sort', value),
    })),
    null,
    { label: 'Open the welcome note', icon: 'help', run: () => actions.welcome() },
    { label: 'Open the example in Hebrew', icon: 'help', run: () => actions.hebrew() },
  ], { align: 'end' }));

  function noteMenu(note, anchor, point = null) {
    openMenu(anchor, [
      { label: note.pinned ? 'Unpin' : 'Pin to the top', icon: 'pin', run: () => actions.pin(note.id, !note.pinned) },
      { label: 'Duplicate', icon: 'duplicate', run: () => actions.duplicate(note.id) },
      { label: 'Download (.tex)', icon: 'download', run: () => actions.download(note.id) },
      null,
      { label: 'Move to the trash', icon: 'trash', danger: true, run: () => actions.trash(note.id) },
    ], { point, align: 'end' });
  }

  function row(note, snippet) {
    const name = nameOf(note);
    const meta = h('span', { class: 'note-meta' });
    if (note.pinned) meta.append(icon('pin'));
    if (note.conflict) meta.append(h('span', { class: 'note-flag', title: 'Another tab changed this note at the same time. This is its version.' }, 'other tab'));
    if (snippet) {
      meta.append(h('span', { class: 'note-snippet', dir: 'auto' }, snippet.before, h('mark', snippet.match), snippet.after));
    } else {
      meta.append(h('time', { class: 'note-time', dateTime: new Date(note.updated).toISOString(), dataset: { time: String(note.updated) } }, timeAgo(note.updated)));
    }
    const open = h(
      'button',
      { class: 'note-open', type: 'button', title: name, onClick: () => actions.open(note.id) },
      h('span', { class: ['note-name', !note.title && !note.name && 'untitled'], dir: 'auto' }, name),
      meta,
    );
    const menu = h('button', {
      class: 'btn icon ghost note-more', type: 'button', title: 'Actions', 'aria-label': `Actions for \u201c${name}\u201d`,
    }, icon('more'));
    menu.addEventListener('click', () => noteMenu(library.get(note.id) ?? note, menu));
    const item = h('li', { class: 'note-row', dataset: { id: note.id } }, open, menu);
    item.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      noteMenu(library.get(note.id) ?? note, open, { x: event.clientX, y: event.clientY });
    });
    return item;
  }

  function trashRow(note) {
    const name = nameOf(note);
    return h(
      'li',
      { class: 'note-row trashed', dataset: { id: note.id } },
      h('span', { class: 'note-open' }, h('span', { class: 'note-name', dir: 'auto' }, name), h('span', { class: 'note-meta' }, `thrown away ${timeAgo(note.trashed)}`)),
      h('button', { class: 'btn icon ghost', type: 'button', title: 'Put back', 'aria-label': `Put \u201c${name}\u201d back`, onClick: () => actions.restore(note.id) }, icon('reset')),
      h('button', { class: 'btn icon ghost danger', type: 'button', title: 'Delete for good', 'aria-label': `Delete \u201c${name}\u201d for good`, onClick: () => actions.remove(note.id) }, icon('close')),
    );
  }

  /* Put `wanted` rows into `parent` in order, moving only what is out of place (focus stays where it is). */
  function reconcile(parent, wanted) {
    wanted.forEach((node, index) => {
      if (parent.children[index] !== node) parent.insertBefore(node, parent.children[index] ?? null);
    });
    while (parent.children.length > wanted.length) parent.lastElementChild.remove();
  }

  /* Where a note stands: in the list or the trash, at the top or not. */
  const placeOf = (note) => (note ? `${note.trashed ? 'trash' : 'list'}${note.pinned ? ' pinned' : ''}` : undefined);
  const visible = () => element.isConnected && !element.closest('[hidden]');

  function render() {
    clearTimeout(renderTimer);
    renderTimer = 0;
    lastRender = performance.now();
    const found = library.search(query, { sort: settings.get('notes.sort') });
    const seen = new Set();
    const wanted = found.map(({ note, snippet }) => {
      seen.add(note.id);
      const key = snippet ? `${snippet.before}\u0000${snippet.match}\u0000${snippet.after}` : '';
      let entry = rows.get(note.id);
      if (!entry || entry.note !== note || entry.key !== key) {
        const focused = entry?.element.contains(document.activeElement) ? document.activeElement.className : null;
        entry = { note, key, element: row(note, snippet) };
        rows.get(note.id)?.element.replaceWith(entry.element);
        rows.set(note.id, entry);
        if (focused) entry.element.getElementsByClassName(focused.split(' ').pop())[0]?.focus({ preventScroll: true });
      }
      entry.element.querySelector('.note-open').setAttribute('aria-current', String(note.id === current));
      return entry.element;
    });
    for (const id of [...rows.keys()]) if (!seen.has(id)) rows.delete(id);
    reconcile(list, wanted);

    const listed = library.list();
    const thrown = library.trashed();
    places = new Map([...listed, ...thrown].map((note) => [note.id, placeOf(note)]));
    const total = listed.length;
    empty.hidden = wanted.length > 0;
    if (wanted.length === 0) {
      empty.replaceChildren(
        ...(total === 0
          ? [h('b', 'No notes yet'), 'Start one with the + button, or drop LaTeX files here.']
          : [h('b', 'Nothing found'), `No note has \u201c${query.trim()}\u201d in it.`]),
      );
    }

    trash.hidden = thrown.length === 0;
    trashCount.textContent = String(thrown.length);
    reconcile(trashList, thrown.map(trashRow));

    const kept = library.persistent;
    storage.dataset.tone = kept ? 'info' : 'warn';
    storage.textContent = kept
      ? 'Notes are kept in this browser, on this device. Download them to keep a copy elsewhere.'
      : `Notes are not being kept: ${library.reason ?? 'the browser gives no storage.'} Download what you write.`;
  }

  /* While a note is typed in the list changes with every key: follow, but not at that pace. */
  function update() {
    if (renderTimer || !visible()) return;
    const wait = Math.max(0, RENDER_EVERY_MS - (performance.now() - lastRender));
    renderTimer = setTimeout(render, wait);
  }

  /* A note that came or went, or moved to the trash or to the top, is what was just asked for: show it at once. */
  function changed(ids) {
    if (!visible()) return;
    if (ids.some((id) => placeOf(library.get(id)) !== places.get(id))) render();
    else update();
  }

  search.addEventListener('input', () => {
    query = search.value;
    render();
  });
  search.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      list.querySelector('.note-open')?.focus();
      event.preventDefault();
    } else if (event.key === 'Enter') {
      const first = list.querySelector('.note-row');
      if (first) actions.open(first.dataset.id);
      // Opening a note moves the focus into it, and what this key types would follow it there.
      event.preventDefault();
    } else if (event.key === 'Escape' && search.value) {
      search.value = '';
      query = '';
      render();
      event.stopPropagation();
    }
  });
  list.addEventListener('keydown', (event) => {
    const item = event.target.closest?.('.note-row');
    if (!item) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const next = event.key === 'ArrowDown' ? item.nextElementSibling : item.previousElementSibling;
      if (next) next.querySelector('.note-open').focus();
      else if (event.key === 'ArrowUp') search.focus();
      event.preventDefault();
    } else if (event.key === 'Delete' && event.target.classList.contains('note-open')) {
      const next = item.nextElementSibling ?? item.previousElementSibling;
      actions.trash(item.dataset.id);
      render();
      (next?.isConnected ? next.querySelector('.note-open') : search).focus();
      event.preventDefault();
    }
  });

  const stops = [
    library.on('change', changed),
    settings.watch('notes.sort', () => render()),
  ];
  const clock = setInterval(() => {
    if (!visible()) return;
    for (const time of element.querySelectorAll('time[data-time]')) time.textContent = timeAgo(Number(time.dataset.time));
  }, CLOCK_EVERY_MS);

  return {
    element,
    /** Draw the list now (the panel was just shown, or the open note changed). */
    render,
    setCurrent(id) {
      current = id;
      for (const [noteId, entry] of rows) entry.element.querySelector('.note-open').setAttribute('aria-current', String(noteId === id));
    },
    focusSearch() {
      search.focus();
      search.select();
    },
    destroy() {
      clearTimeout(renderTimer);
      clearInterval(clock);
      stops.forEach((stop) => stop());
    },
  };
}
