/* The things the application can be told to do, each under a name.
 *
 * A menu entry, a button, a key and the palette all run a command by its id,
 * so an action is written once and can be reached in every way.
 *
 *   commands.register({ id: 'note.new', title: 'New note', keys: ['Mod-Alt-n'], run });
 *   commands.run('note.new');
 *
 * Keys are written as CodeMirror writes them: modifiers (`Mod`, which is Cmd
 * on a Mac and Ctrl elsewhere, `Ctrl`, `Alt`, `Shift`, `Meta`), then the key:
 * "Mod-Shift-f", "Mod-Alt-n", "Mod-\\", "F8", "Alt-ArrowUp".
 *
 * A command comes with keys of its own, and a person can give it others:
 * bind({ 'note.new': 'Mod-Alt-m F2', 'note.print': '' }) is the table of what
 * was changed, a command's keys as one text with spaces between them, and ''
 * for a command that is to have none. Where two commands name one key, the one
 * a person gave it to has it; of two that are alike in that, the one that was
 * registered first.
 *
 * A command is the application's (`scope: 'app'`, the default: its key means
 * the same wherever the focus is, and handle() runs it) or the editor's
 * (`scope: 'editor'`: its key is for the source only, and the editor asks
 * target() which command a key that was pressed in the text stands for). So
 * one reading of the keyboard serves both, and a key means what its row in
 * the settings says.
 *
 * A key that types a character is never a command: AltGr with a letter (ń on
 * a Polish keyboard) is typing, and so is Option with a letter on a Mac,
 * which is why no command here comes with Alt and a letter alone on a Mac.
 *
 * Which key was pressed is read as a person reads the keyboard: by what is
 * written on it. `Mod-z` is the key marked Z, wherever a German or a Dvorak
 * keyboard has it, and `Mod--` is the key that types a minus. A key that is
 * marked with nothing a US keyboard has (מ on a Hebrew keyboard, м on a
 * Russian one, ß on a German one) goes by the key of a US keyboard that the
 * system takes it for, which on a Hebrew or a Russian keyboard is what is
 * printed beside the letter. That is how CodeMirror reads its own keys, and
 * other editors theirs, so a key does here what it does there.
 */

const CODES = { Backslash: '\\', Slash: '/', Comma: ',', Period: '.', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`' };
/* The signs a US keyboard types without Shift: the keys that commands are written with. */
const OWN_ON_US = new Set(Object.values(CODES));
/* The sign keys of a US keyboard by the number the system has for a key (event.keyCode: the virtual
   key of Windows, which browsers give on the other systems too; Firefox has its own for three). */
const SIGN_KEYS = { 59: ';', 61: '=', 173: '-', 186: ';', 187: '=', 188: ',', 189: '-', 190: '.', 191: '/', 192: '`', 219: '[', 220: '\\', 221: ']', 222: "'" };
/* What event.key says when it has no name to give. */
const UNNAMED = new Set(['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'Dead', 'Unidentified', 'Process']);

export const isMac = (platform = globalThis.navigator?.platform ?? '') => /Mac|iPhone|iPad|iPod/.test(platform);

/* The key at this place on a US keyboard: a letter, a digit or a sign ('' for any other key). */
function placeOf(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(code)) return code.slice(5);
  return CODES[code] ?? '';
}

/* The key of a US keyboard that the system takes this one for: a letter, a digit or a sign ('' for any other key). */
function systemOf(keyCode) {
  if (keyCode >= 65 && keyCode <= 90) return String.fromCharCode(keyCode + 32);
  if (keyCode >= 48 && keyCode <= 57) return String.fromCharCode(keyCode);
  return SIGN_KEYS[keyCode] ?? '';
}

/*
 * The names a pressed key goes by, the likeliest first: `[name, shift]`, where `shift` says
 * whether Shift, which is held, is part of the name.
 *
 * What the key types says most. A sign that is typed without Shift is the key's own: the key
 * that types "-" is the minus key wherever it is, and Ctrl with it is the browser's (it makes
 * the page smaller) unless a command was given that key. Where what is typed says nothing, or
 * something else besides, the key is also the one the system takes it for. Its place on a US
 * keyboard is asked only where the system gives no number for the key at all.
 */
function namesOf(event) {
  const key = typeof event.key === 'string' ? event.key : '';
  const place = placeOf(event.code ?? '');
  const system = systemOf(event.keyCode);
  const numbered = Boolean(event.keyCode) && event.keyCode !== 229;
  // The key of a US keyboard that this one is: the system's word, and the place only where the
  // system has none. (A number that is no key of a US keyboard is a word too: the key beside the
  // left Shift of a German keyboard, and the "!" of a French one, are no keys by their places.)
  const other = numbered ? system : place;
  const one = (name) => (name ? [[name, Boolean(event.shiftKey)]] : []);
  if (key.length !== 1) {
    // Enter, F2, an arrow: the key is what it is called. A dead key, or one with no name, is what the system takes it for.
    return /^[A-Za-z][A-Za-z0-9]+$/.test(key) && !UNNAMED.has(key) ? one(key) : one(other);
  }
  if (/^[a-z]$/i.test(key)) return one(key.toLowerCase());
  if (/^[0-9]$/.test(key)) return one(key);
  if (key === ' ') return one('Space');
  // A letter of another alphabet or with a mark of its own (ü), or what Alt or Option made of the key (˜ from n, @ from l):
  // the key the system takes it for. Where that is no key of a US keyboard, a plain sign typed without Shift names it still.
  if (key < '!' || key > '~' || event.altKey) return one(other || (key >= '!' && key <= '~' && !event.shiftKey ? key : ''));
  if (!event.shiftKey) {
    // A sign of the key's own, and then the key the system takes it for: the Q key of a Hebrew
    // keyboard types a slash, 1 is typed with Shift on a French keyboard, and the # key of a German
    // one is where Windows has the slash. The comma of a French keyboard, in M's place, is no M,
    // and the minus of a German one, in the slash's place, is no slash: the system says so. A
    // place that is a letter's needs the system's word.
    const also = numbered ? system : (/^[a-z]$/.test(place) ? '' : place);
    return [[key, false], ...(also && also !== key ? [[also, false]] : [])];
  }
  // With Shift held the sign is not the key's own, and the key is the one the system takes it for,
  // with Shift: also where the sign that is reported is that key's all the same (a Mac may say [
  // for Cmd-Shift-[). After that it is the sign that was typed, if a US keyboard types it without
  // Shift: commands are written with those, and / is Shift and 7 on a German keyboard.
  return [...one(other), ...(OWN_ON_US.has(key) && key !== place ? [[key, false]] : [])];
}

/**
 * The keys a keyboard event can stand for, as "Ctrl-Alt-Shift-Meta-key": what
 * is written on the key, then the key the system takes it for where that says
 * something else. None for a modifier alone, and none for a key that types.
 */
export function keysOf(event) {
  if (event.isComposing || event.key === 'Process') return [];         // an input method is at work
  if (event.getModifierState?.('AltGraph')) return [];                // AltGr types a character (and reports itself as Ctrl+Alt)
  const held = (shift) => `${event.ctrlKey ? 'Ctrl-' : ''}${event.altKey ? 'Alt-' : ''}${shift ? 'Shift-' : ''}${event.metaKey ? 'Meta-' : ''}`;
  return namesOf(event).map(([name, shift]) => held(shift) + name);
}

/** Whether a keyboard event is a modifier going down by itself: Ctrl, Alt, Shift, Cmd or AltGr, with no key yet. */
export const modifierAlone = (event) => ['Control', 'Alt', 'Shift', 'Meta', 'AltGraph'].includes(event.key);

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

/* ── what a key may be ────────────────────────────────────── */

const MODIFIERS = ['Mod', 'Ctrl', 'Alt', 'Shift', 'Meta'];
/* The keys that have a name. Others are called by the one character they type. */
const NAMED = new Set([
  'Enter', 'Tab', 'Escape', 'Space', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  ...Array.from({ length: 24 }, (unused, index) => `F${index + 1}`),
]);
const FUNCTION_KEY = /^F\d+$/;

/**
 * A key as it is written ("Mod-Shift-f") taken apart: `{ mod, ctrl, alt,
 * shift, meta, key }`, or null for what is not written as a key is.
 */
export function parseKey(text) {
  const parts = String(text).split('-');
  let key = parts.pop();
  if (key === '' && parts.length > 0 && parts[parts.length - 1] === '') {       // the key is "-" itself
    parts.pop();
    key = '-';
  }
  const held = { mod: false, ctrl: false, alt: false, shift: false, meta: false };
  for (const part of parts) {
    const name = part === 'Cmd' ? 'meta' : part.toLowerCase();
    if (!MODIFIERS.includes(part === 'Cmd' ? 'Meta' : part) || held[name]) return null;
    held[name] = true;
  }
  if (!NAMED.has(key) && !(key.length === 1 && key >= '!' && key <= '~')) return null;
  return { ...held, key };
}

/* A key written the one way it is kept: Mod first, small letters, Shift said. */
const writeKey = ({ mod, ctrl, alt, shift, meta, key }) => `${mod ? 'Mod-' : ''}${ctrl ? 'Ctrl-' : ''}${alt ? 'Alt-' : ''}${shift ? 'Shift-' : ''}${meta ? 'Meta-' : ''}${key}`;

/** Why `text` cannot be a command's key ('' if it can). */
export function keyProblem(text) {
  const key = parseKey(text);
  if (!key) return 'it is not written as a key is: modifiers (Mod, Ctrl, Alt, Shift, Meta), then one key, with - between them, as in Mod-Shift-f or F8.';
  if (key.key.length === 1 && key.key !== key.key.toLowerCase()) return `a capital letter is written with Shift: ${writeKey({ ...key, shift: true, key: key.key.toLowerCase() })}.`;
  if (FUNCTION_KEY.test(key.key)) return '';
  if (!key.mod && !key.ctrl && !key.alt && !key.meta) {
    return key.key.length === 1 || key.key === 'Space'
      ? 'a key that types cannot be a command\u2019s: hold Ctrl or Alt with it.'
      : 'this key belongs to the text and to every list and dialog: hold Ctrl or Alt with it.';
  }
  return '';
}

/* What a browser keeps for itself: the page is never told that these were pressed. */
const KEPT = ['n', 't', 'w', 'Shift-n', 'Shift-t', 'Shift-w', 'Tab', 'Shift-Tab'];
const KEPT_ON_A_MAC = ['q', 'h', 'm', 'Space'];
const KEPT_ON_A_PC = ['PageDown', 'PageUp', 'Shift-PageDown', 'Shift-PageUp', 'F4'];
/* What every text field does with a key, which the key no longer does once it is a command's. */
const IN_EVERY_FIELD = { c: 'copies', x: 'cuts', v: 'pastes', z: 'undoes', y: 'does again what was undone', a: 'selects everything' };

/**
 * What a person should know about a key that can be a command's: '' for most,
 * a sentence for one that will not do what they expect.
 */
export function keyRemark(text, mac = isMac()) {
  const key = parseKey(text);
  if (!key || keyProblem(text)) return '';
  const normal = normalizeKey(text, mac);
  const main = mac ? 'Meta' : 'Ctrl';
  const kept = [...KEPT, ...(mac ? KEPT_ON_A_MAC : KEPT_ON_A_PC)].some((rest) => normal === normalizeKey(`${main}-${rest}`, mac));
  if (kept || normal === 'Alt-F4') return `most browsers keep ${keyLabel(text, mac)} for themselves, and the page never hears of it.`;
  if (mac && key.alt && !key.mod && !key.ctrl && !key.meta && key.key.length === 1) return 'on a Mac, Option with this key types a character, which it will no longer do in the source.';
  return '';
}

/**
 * What a person should know about a key that every text field has a use for (copy, paste,
 * undo): '' for any other key. For a command that did not come with the key: Undo has Ctrl+Z,
 * and that is no news.
 */
export function fieldRemark(text, mac = isMac()) {
  if (!parseKey(text) || keyProblem(text)) return '';
  const normal = normalizeKey(text, mac);
  const does = Object.entries(IN_EVERY_FIELD).find(([letter]) => normal === normalizeKey(`Mod-${letter}`, mac));
  return does ? `in every text field this key ${does[1]}, which it no longer does where this command has it.` : '';
}

/**
 * A key as a keyboard event names it on this machine ("Ctrl-Shift-p", from
 * keyOf) written as it is kept, and carried to other machines: "Mod-Shift-p".
 */
export function portableKey(pressed, mac = isMac()) {
  const key = parseKey(pressed);
  if (!key) return '';
  const main = mac ? 'meta' : 'ctrl';
  return writeKey({ ...key, mod: key.mod || key[main], [main]: false });
}

/** The keys in one row of the table of keys: "Mod-k F2" is two. */
export const splitKeys = (value) => String(value ?? '').split(/\s+/).filter(Boolean);

/* ── the commands ─────────────────────────────────────────── */

export function createCommands({ mac = isMac() } = {}) {
  const commands = new Map();
  const listeners = new Set();
  let table = {};                 // what a person has given: id -> "key key"
  let owners = null;              // a key, as normalizeKey writes it -> the id of the command that has it (null: to be worked out)

  const own = (command) => (mac && command.mac ? command.mac : command.keys);
  const given = (id) => Object.hasOwn(table, id);
  const keysFor = (command) => (given(command.id) ? splitKeys(table[command.id]) : own(command)).filter((key) => keyProblem(key) === '');

  /* Who has each key: what a person gave before what a command came with, then the order of registering. */
  function who() {
    if (owners) return owners;
    owners = new Map();
    for (const chosen of [true, false]) {
      for (const command of commands.values()) {
        if (given(command.id) !== chosen) continue;
        for (const key of keysFor(command)) {
          const normal = normalizeKey(key, mac);
          if (!owners.has(normal)) owners.set(normal, command.id);
        }
      }
    }
    return owners;
  }
  const announce = () => {
    owners = null;
    for (const listener of listeners) listener();
  };
  /* The keys of a command that are its own just now: not the ones another command has before it. */
  const held = (command) => {
    const seen = new Set();
    return keysFor(command).filter((key) => {
      const normal = normalizeKey(key, mac);
      if (seen.has(normal) || who().get(normal) !== command.id) return false;
      seen.add(normal);
      return true;
    });
  };

  return {
    /**
     * Add a command: `{ id, title, group, scope, keys, mac, repeat, run, enabled }`. `keys` are
     * the keys it comes with, `mac` those it comes with on a Mac where they differ, `repeat` says
     * that a key held down runs it again and again. Returns its remover.
     */
    register(command) {
      if (commands.has(command.id)) throw new Error(`duplicate command: ${command.id}`);
      const keys = command.keys ?? (command.key ? [command.key] : []);
      for (const key of [...keys, ...(command.mac ?? [])]) {
        const wrong = keyProblem(key);
        if (wrong) throw new Error(`${command.id}: ${key}: ${wrong}`);
      }
      commands.set(command.id, { scope: 'app', ...command, keys });
      announce();
      return () => {
        commands.delete(command.id);
        announce();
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

    /** Take the table of what a person has changed: `{ id: "key key" }`, '' for no key at all. */
    bind(next) {
      table = { ...next };
      announce();
    },

    /** Call `listener()` whenever a key may have changed hands. Returns its remover. */
    onBindings(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** The keys a command has, as they are written: the ones a person gave it, else its own. */
    keys(id) {
      const command = commands.get(id);
      return command ? keysFor(command) : [];
    },

    /** The keys a command comes with on this machine. */
    defaults(id) {
      const command = commands.get(id);
      return command ? [...own(command)] : [];
    },

    /** The id of the command that has this key now (null if none has). */
    owner(key) {
      return who().get(normalizeKey(key, mac)) ?? null;
    },

    /** `[key, id]` for every key that runs a command of this scope, in the order of registering. */
    bindings(scope) {
      return [...commands.values()].filter((command) => command.scope === scope).flatMap((command) => held(command).map((key) => [key, command.id]));
    },

    /** The key that runs a command, for a menu or a tooltip ("" if it has none). */
    hint(id) {
      const command = commands.get(id);
      const key = command ? held(command)[0] : undefined;
      return key ? keyLabel(key, mac) : '';
    },

    /**
     * The command that has the key a keyboard event stands for (null if none has): the first of
     * the names the key goes by (keysOf) that is some command's. The key is that command's also
     * while the command cannot run: it is not then another's by a second name.
     */
    target(event) {
      for (const key of keysOf(event)) {
        const command = commands.get(who().get(key));
        if (command) return command;
      }
      return null;
    },

    /**
     * Take the key of a keyboard event, if it is the key of one of the application's commands,
     * and run the command. Returns true if it was such a key, whether or not the command ran.
     *
     * Such a key is its command's alone, and never the browser's as well: Ctrl+P does not print
     * the page behind a question. The command does not run where it may not (`allowed(command)`
     * says whether it may just now; all may, if it is not given), where it cannot (`enabled`),
     * and while the key is held down: a command runs once for a press, unless it `repeat`s.
     */
    handle(event, allowed = () => true) {
      const command = this.target(event);
      // The editor's own: it is the editor that runs it, and only where the text is.
      if (!command || command.scope !== 'app') return false;
      event.preventDefault();
      if (allowed(command) && (!event.repeat || command.repeat)) this.run(command.id);
      return true;
    },
  };
}
