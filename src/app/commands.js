/* The things the application can be told to do, each under a name.
 *
 * A menu entry, a button and a key all run a command by its id, so an action
 * is written once and can be reached in every way (and, with the settings
 * dialog, bound to another key).
 *
 *   commands.register({ id: 'note.new', title: 'New note', key: 'Mod-Alt-n', run });
 *   commands.run('note.new');
 *
 * Keys are written as CodeMirror writes them: modifiers in the order
 * Ctrl-Alt-Shift-Meta (or `Mod`, which is Cmd on a Mac and Ctrl elsewhere),
 * then the key: "Mod-Shift-f", "Mod-Alt-n", "Mod-\\".
 *
 * A key that types a character is never a command: AltGr with a letter (ń on
 * a Polish keyboard) is typing, and so is Option with a letter on a Mac,
 * which is why no command here is bound to Alt and a letter alone.
 *
 * Which key was pressed is read as a person reads the keyboard: by what is
 * written on it. `Mod-z` is the key marked Z, wherever a German or a Dvorak
 * keyboard has it. A key that is marked with no Latin letter (מ on a Hebrew
 * keyboard, м on a Russian one) goes by its place on a US keyboard, which is
 * what is printed beside the letter on those keyboards, and what the editor
 * does with its own keys.
 */

const CODES = { Backslash: '\\', Slash: '/', Comma: ',', Period: '.', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`' };
/* What event.key says when it has no name to give. */
const UNNAMED = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'Dead', 'Unidentified', 'Process']);

export const isMac = (platform = globalThis.navigator?.platform ?? '') => /Mac|iPhone|iPad|iPod/.test(platform);

/* The key at this place on a US keyboard: a letter, a digit or a sign ('' for any other key). */
function placeOf(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(code)) return code.slice(5);
  return CODES[code] ?? '';
}

/* The names a pressed key goes by, the likeliest first. */
function namesOf(event) {
  const key = typeof event.key === 'string' ? event.key : '';
  const place = placeOf(event.code ?? '');
  const byPlace = place ? [place] : [];
  if (key.length !== 1) {
    // Enter, F2, an arrow: the key is what it is called. A dead key, or one with no name, is its place.
    return /^[A-Za-z][A-Za-z0-9]+$/.test(key) && !UNNAMED.has(key) ? [key] : byPlace;
  }
  if (/^[a-z]$/i.test(key)) return [key.toLowerCase()];
  if (/^[0-9]$/.test(key)) return [key];
  if (key === ' ') return ['Space'];
  // A letter of another alphabet, or what Alt or Option made of the key (˜ from n, @ from l): its place.
  if (key < '!' || key > '~' || event.altKey) return byPlace;
  // A sign. Without Shift it is the key's own, and the key is called by it. The key's place
  // counts as well: \ has no key of its own on a German keyboard, and 1 is typed with Shift
  // on a French one. A place that is a letter's counts only where the system says that this
  // key is that letter (the Q key of a Hebrew keyboard types a slash); the comma of a French
  // keyboard, in M's place, is no M.
  const letter = /^[a-z]$/.test(place);
  const also = place && place !== key && (!letter || event.keyCode === place.toUpperCase().charCodeAt(0));
  return [...(event.shiftKey ? [] : [key]), ...(also ? [place] : [])];
}

/**
 * The keys a keyboard event can stand for, as "Ctrl-Alt-Shift-Meta-key": what
 * is written on the key, then its place on a US keyboard where that says
 * something else. None for a modifier alone, and none for a key that types.
 */
export function keysOf(event) {
  if (event.isComposing || event.key === 'Process') return [];         // an input method is at work
  if (event.getModifierState?.('AltGraph')) return [];                // AltGr types a character (and reports itself as Ctrl+Alt)
  const held = `${event.ctrlKey ? 'Ctrl-' : ''}${event.altKey ? 'Alt-' : ''}${event.shiftKey ? 'Shift-' : ''}${event.metaKey ? 'Meta-' : ''}`;
  return namesOf(event).map((name) => held + name);
}

/** The key a keyboard event stands for first of all (null where it stands for none). */
export const keyOf = (event) => keysOf(event)[0] ?? null;

/** "Mod-Shift-f" as keyOf() would give it on this kind of machine. */
export function normalizeKey(binding, mac = isMac()) {
  const parts = String(binding).split('-');
  let key = parts.pop();
  if (key === '' && parts.length > 0) {       // the key is "-" itself
    parts.pop();
    key = '-';
  }
  const has = new Set(parts.map((part) => (part === 'Mod' ? (mac ? 'Meta' : 'Ctrl') : part === 'Cmd' ? 'Meta' : part)));
  if (key.length === 1) key = key.toLowerCase();
  return `${has.has('Ctrl') ? 'Ctrl-' : ''}${has.has('Alt') ? 'Alt-' : ''}${has.has('Shift') ? 'Shift-' : ''}${has.has('Meta') ? 'Meta-' : ''}${key}`;
}

/** A binding as a person reads it: "Ctrl+Shift+F", or "⇧⌘F" on a Mac. */
export function keyLabel(binding, mac = isMac()) {
  const parts = normalizeKey(binding, mac).split('-');
  let key = parts.pop();
  if (key === '' && parts.length > 0) {
    parts.pop();
    key = '-';
  }
  const shown = key.length === 1 ? key.toUpperCase() : key;
  if (!mac) return [...parts, shown].join('+');
  const signs = { Ctrl: '\u2303', Alt: '\u2325', Shift: '\u21e7', Meta: '\u2318' };
  return parts.map((part) => signs[part]).join('') + shown;
}

export function createCommands({ mac = isMac() } = {}) {
  const commands = new Map();
  const keys = new Map();        // normalized key -> id

  return {
    /** Add a command: `{ id, title, key, run, enabled }`. Returns its remover. */
    register(command) {
      if (commands.has(command.id)) throw new Error(`duplicate command: ${command.id}`);
      commands.set(command.id, command);
      if (command.key) keys.set(normalizeKey(command.key, mac), command.id);
      return () => {
        commands.delete(command.id);
        for (const [key, id] of keys) if (id === command.id) keys.delete(key);
      };
    },

    get(id) {
      return commands.get(id) ?? null;
    },

    list() {
      return [...commands.values()];
    },

    /** Run a command. Returns false if there is no such command or it cannot run now. */
    run(id, ...args) {
      const command = commands.get(id);
      if (!command || command.enabled?.() === false) return false;
      command.run(...args);
      return true;
    },

    /** The key that runs a command, for a menu or a tooltip ("" if it has none). */
    hint(id) {
      const command = commands.get(id);
      return command?.key ? keyLabel(command.key, mac) : '';
    },

    /** Run the command a keyboard event is bound to. Returns true if there was one. */
    handle(event) {
      for (const key of keysOf(event)) {
        const id = keys.get(key);
        if (!id) continue;
        // The key is this command's, also while the command cannot run: it is not then another's by its place.
        if (!this.run(id)) return false;
        event.preventDefault();
        return true;
      }
      return false;
    },
  };
}
