/* The keys of the commands, in the settings: every command with the keys that
 * run it, and a way to give it others.
 *
 *   Find a command or a key  [             ]
 *   GO TO
 *   Show every command…        Ctrl+Shift+P ×   F1 ×      + Add a key   ↺
 *
 * "Add a key" listens for the next key that is pressed, and gives it to the
 * command. A key that another command had is taken from it, and the line
 * above the dialog's foot says so, with a way to take that back. × takes one
 * key away; ↺ gives a command the keys it came with.
 *
 * What the table is after each of those is worked out in src/app/key-table.js;
 * this is the part that needs a page.
 */

import { COMMAND_GROUPS, commandById, commandFound } from '../app/command-list.js';
import { isMac, keyLabel, keyProblem, keysOf, modifierAlone, portableKey } from '../app/commands.js';
import { dropKey, giveKey, holderOf, keysView, putBack, resetKeys, sameTable } from '../app/key-table.js';
import { searchWords } from '../app/settings-view.js';
import { h } from '../core/dom.js';
import { press } from '../core/press.js';
import { icon } from './icons.js';

const waiting = (mac) => `Press the key for it, with ${mac ? '\u2318, Ctrl or Option' : 'Ctrl or Alt'} held, or a function key. Esc stops.`;
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const quoted = (id) => `\u201c${commandById(id)?.title ?? id}\u201d`;

/* Whether a command is one that is looked for: every word in its name, its group or its keys. */
function wanted(entry, words) {
  if (words.length === 0) return true;
  const text = `${entry.title} ${entry.group} ${entry.id} ${entry.keys.map((key) => `${key.label} ${key.key}`).join(' ')}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * The control for the setting keys.bindings. Takes what every control takes
 * (settings-dialog.js), and `say`, to tell what a change did to another command.
 */
export function keysControl(def, { labelId, descId, commit, say, settings, mac = isMac() }) {
  const filter = h('input', {
    type: 'search', class: 'input keys-filter', placeholder: 'Find a command or a key', 'aria-label': 'Find a command or a key', autocomplete: 'off', spellcheck: false,
  });
  const body = h('div', { class: 'keys-list' });
  const none = h('p', { class: 'keys-none', hidden: true }, 'No command and no key is called that.');
  const some = h('p', { class: 'keys-some', hidden: true }, 'Only the commands that the search above finds.');
  // Read aloud when what is in it changes: what a row has to say while it listens for a key, and
  // that nothing was found. It is there from the start, and outlives the rows, which are drawn
  // again at every change (a place that appears together with its words is not listened to yet).
  const told = h('p', { class: 'spoken', role: 'status' });
  const node = h('div', { class: 'keys', role: 'group', 'aria-labelledby': labelId, 'aria-describedby': descId }, h('div', { class: 'keys-bar' }, filter, some), body, none, told);
  const WAITING = waiting(mac);
  let table = {};
  let sought = [];            // what the settings are searched for, above this control
  let recording = null;       // stops the listening that is going on, if one is

  const partOf = (element) => {
    const row = element?.closest?.('.keys-row');
    return row && body.contains(row) ? { id: row.dataset.command, part: element.dataset.part ?? 'add' } : null;
  };
  /* Give the focus to a part of a command's row: a button of it, or the one that adds a key. */
  function focusOn({ id, part }) {
    const row = [...body.children].find((element) => element.dataset.command === id);
    if (!row) {
      // The row is no longer among those that are looked for (its key was what was typed): the field that says which are.
      filter.focus({ preventScroll: true });
      return;
    }
    const target = [...row.querySelectorAll('[data-part]')].find((element) => element.dataset.part === part && !element.hidden)
      ?? row.querySelector('[data-part="add"]');
    target.focus({ preventScroll: true });
  }

  /* Set the table to `next`, and say what that did (with a way back) in the dialog's own line.
     The way back is for the rows this changed: what another tab does to other rows meanwhile stays. */
  function change(next, sentenceOf, focus) {
    const was = table;
    if (!commit(next)) return;          // refused: the setting's own line says why
    const text = sentenceOf();
    if (text) say(text, { undo: () => settings.set(def.key, putBack(settings.get(def.key), was, next)) });
    focusOn(focus);
  }

  function listen(entry, add, status) {
    recording?.();
    const host = node.closest('dialog') ?? node.ownerDocument;
    const label = add.querySelector('span');
    const tell = (text) => {
      status.textContent = text;
      status.hidden = text === '';
      told.textContent = text;
    };
    const stop = () => {
      if (recording !== stop) return;
      recording = null;
      host.removeEventListener('keydown', onKey, true);
      host.removeEventListener('cancel', onCancel, true);
      host.removeEventListener('pointerdown', onPointer, true);
      add.removeEventListener('blur', stop);
      add.setAttribute('aria-pressed', 'false');
      label.textContent = 'Add a key';
      tell('');
    };
    function onKey(event) {
      const bare = !event.ctrlKey && !event.altKey && !event.metaKey;
      if (bare && event.key === 'Tab') {
        stop();                          // on to the next control, as Tab does
        return;
      }
      // Whatever is pressed while a key is listened for is not also a key of the dialog's.
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (bare && !event.shiftKey && event.key === 'Escape') {
        press.spend(event);              // held, it does not go on to close the settings
        stop();
        return;
      }
      const [pressed = null, ...alsoCalled] = keysOf(event);
      if (!pressed) {
        // Ctrl or Alt by itself so far, or a character being composed: nothing to say yet.
        if (modifierAlone(event) || event.isComposing || event.key === 'Process') return;
        const why = event.getModifierState?.('AltGraph')
          ? 'AltGr with a key types a character, so it cannot be a command\u2019s key.'
          : 'That key has no name on this keyboard that a command could go by.';
        tell(`${why} ${WAITING}`);
        return;
      }
      const key = portableKey(pressed, mac);
      const wrong = key ? keyProblem(key) : 'it has no name that a command could go by.';
      if (wrong) {
        tell(`${keyLabel(pressed, mac)}: ${wrong} ${WAITING}`);
        return;
      }
      const { table: next, from } = giveKey(table, entry.id, key, { mac });
      if (sameTable(next, table)) {
        tell(`${keyLabel(key, mac)} is a key of ${quoted(entry.id)} already. ${WAITING}`);
        return;
      }
      // A table that cannot be kept (a row can hold a few dozen keys, and no more) is not handed on to be
      // refused, with the reason said far below the row: no key will do now, so the listening ends, and the
      // row says why.
      const refused = def.check?.(next) ?? '';
      if (refused) {
        press.spend(event);
        stop();
        tell(refused);
        return;
      }
      // A press can go by a second name: the # of a German keyboard is the slash's key to the system, and
      // Ctrl with it comments a line out. Where no command had the key by its first name, the press reached
      // the command that has it by the second, and no longer does. That row does not change: it is said here.
      const [alias, reached] = from
        ? []
        : alsoCalled.map((name) => [name, holderOf(table, name, { mac })]).find(([, id]) => id && id !== entry.id) ?? [];
      // The key was pressed to be given, and that is done. While it is still held it is nobody's: not the
      // browser's (F5 would load the page again) and not yet the command's.
      press.spend(event);
      stop();
      change(
        next,
        () => `${keyLabel(key, mac)} runs ${quoted(entry.id)} now.${from ? ` It was a key of ${quoted(from)}.` : ''}${
          reached ? ` On this keyboard it was how ${quoted(reached)} was run (${keyLabel(alias, mac)}): that command needs another key here.` : ''}`,
        { id: entry.id, part: 'add' },
      );
    }
    function onCancel(event) {
      event.preventDefault();            // Escape ends the listening, not the settings
      stop();
    }
    function onPointer(event) {
      if (!add.contains(event.target)) stop();
    }
    recording = stop;
    host.addEventListener('keydown', onKey, true);
    host.addEventListener('cancel', onCancel, true);
    host.addEventListener('pointerdown', onPointer, true);
    add.addEventListener('blur', stop);
    add.setAttribute('aria-pressed', 'true');
    label.textContent = 'Press the key\u2026';
    tell(WAITING);
  }

  function rowOf(entry) {
    const chips = entry.keys.map((key) => {
      const remove = h(
        'button',
        { class: 'keys-remove', type: 'button', title: `Take ${key.label} away`, 'aria-label': `Take ${key.label} from \u201c${entry.title}\u201d`, dataset: { part: `remove:${key.key}` } },
        icon('close'),
      );
      remove.addEventListener('click', () => change(
        dropKey(table, entry.id, key.key, { mac }),
        () => `${key.label} no longer runs \u201c${entry.title}\u201d.`,
        { id: entry.id, part: 'add' },
      ));
      return h('span', { class: ['keys-chip', key.heldBy && 'lost'] }, h('kbd', key.label), remove);
    });
    const add = h(
      'button',
      { class: 'btn keys-add', type: 'button', 'aria-pressed': 'false', 'aria-label': `Give \u201c${entry.title}\u201d a key`, dataset: { part: 'add' } },
      icon('plus'),
      h('span', 'Add a key'),
    );
    const reset = h(
      'button',
      {
        class: 'btn icon ghost keys-reset', type: 'button', hidden: !entry.changed, dataset: { part: 'reset' },
        title: `Back to what it came with: ${entry.defaults.join(', ') || 'no key'}`,
        'aria-label': `Give \u201c${entry.title}\u201d the keys it came with: ${entry.defaults.join(', ') || 'none'}`,
      },
      icon('reset'),
    );
    const status = h('p', { class: 'keys-status', hidden: true });
    const remarks = [
      ...entry.keys.filter((key) => key.heldBy).map((key) => `${key.label} is a key of \u201c${key.heldBy}\u201d, which has it.`),
      ...entry.keys.filter((key) => key.remark && !key.heldBy).map((key) => `${key.label}: ${key.remark}`),
    ];
    add.addEventListener('click', () => {
      if (recording && add.getAttribute('aria-pressed') === 'true') recording();
      else listen(entry, add, status);
    });
    reset.addEventListener('click', () => {
      const { table: next, from } = resetKeys(table, entry.id, { mac });
      const back = from.map(([key, other]) => ` ${keyLabel(key, mac)} was taken back from ${quoted(other)}.`).join('');
      change(next, () => `\u201c${entry.title}\u201d has the keys it came with again.${back}`, { id: entry.id, part: 'add' });
    });
    return h(
      'div',
      // `data-changed` is there or it is not: a row that is as it came has no such mark.
      { class: 'keys-row', role: 'group', 'aria-label': entry.title, 'data-command': entry.id, 'data-changed': entry.changed },
      h(
        'span',
        { class: 'keys-title' },
        entry.title,
        // With a blank before it: the two are read as one line.
        ...(entry.scope === 'editor' ? [' ', h('span', { class: 'keys-where', title: 'A key of the source: it does this while the cursor is in the text.' }, 'in the source')] : []),
      ),
      h('span', { class: 'keys-chips' }, chips.length > 0 ? chips : h('span', { class: 'keys-nokey' }, 'no key')),
      add,
      reset,
      status,
      remarks.length > 0 ? h('p', { class: 'keys-note' }, remarks.map(sentence).join(' ')) : null,
    );
  }

  function draw() {
    recording?.();
    const focused = partOf(node.ownerDocument.activeElement);
    const words = searchWords(filter.value);
    const view = keysView(table, { mac });
    // Where the search of the settings found this control by a command's name, those commands are
    // what is shown: the answer to the search, and not every other row around it.
    const narrow = view.some((entry) => commandFound(entry, sought));
    const nodes = [];
    for (const group of COMMAND_GROUPS) {
      const rows = view.filter((entry) => entry.group === group && wanted(entry, words) && (!narrow || commandFound(entry, sought)));
      if (rows.length > 0) nodes.push(h('h5', { class: 'keys-group' }, group), ...rows.map(rowOf));
    }
    body.replaceChildren(...nodes);
    none.hidden = nodes.length > 0;
    told.textContent = nodes.length > 0 ? '' : none.textContent;
    some.hidden = !narrow;
    if (focused) focusOn(focused);
  }

  filter.addEventListener('input', draw);
  // Escape takes back what was looked for before it closes the dialog.
  filter.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || filter.value === '' || event.isComposing) return;
    event.preventDefault();
    filter.value = '';
    draw();
  });

  return {
    node,
    wide: true,
    refresh(value) {
      table = value;
      draw();
    },
    /** The settings are searched for these words, and this one was found by a command's name (none: it was not). */
    search(words) {
      if (words.join(' ') === sought.join(' ')) return;
      sought = words;
      draw();
    },
  };
}
