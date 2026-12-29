/* Settings: a flat `key -> value` store described by a schema.
 *
 * The schema (settings-schema.js) says what exists, its type, default and
 * limits; this module validates, persists and announces changes. Only values
 * that differ from their default are stored, so a default can change in a
 * later version without being pinned by old storage.
 *
 * The settings dialog changes one setting with set(). What changes many at
 * once goes through two operations: replaceOverrides() for the whole set (the
 * JSON editor, putting everything back) and mergeOverrides() for the settings
 * a file names. problems() and changes() say beforehand what either would
 * refuse and what it would change, so that whoever asks can ask first.
 *
 * Every tab of the application reads the same storage. reload() takes what
 * another tab has written, so that a theme chosen in one is the theme of all,
 * and the tab that saves next does not write the old one back. Settings
 * marked `window: true` in the schema are the exception: they say how this
 * window is laid out just now, and each window keeps its own.
 */

import { Emitter } from './events.js';

const MAX_TEXT = 100_000;
const MAX_ENTRIES = 2000;                           // rows of a table (an `object` setting)
const MAX_NAME = 200;                               // what a row is called
const MAX_VALUE = 2000;                             // what it stands for; a `string` setting too
const DECIMAL = /^[-+]?(?:\d+\.?\d*|\.\d+)$/;      // what a number typed into a field looks like
const HEX_COLOR = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

const EXPECTED = {
  boolean: 'It is either on or off.',
  number: 'It has to be a number.',
  select: 'It has to be one of the choices.',
  string: 'It has to be text.',
  text: 'It has to be text.',
  color: 'It has to be a colour written as #1a2b3c, or empty.',
  object: 'It has to be a table of "name": "value" pairs.',
};

/** Turn `value` into something valid for `def`, or return undefined if it cannot be. */
export function coerce(def, value) {
  const valid = shape(def, value);
  return valid === undefined || def.check?.(valid) ? undefined : valid;
}

/**
 * What a value that was stored comes to. As coerce(), but a setting may say
 * what is left of a value that this version refuses (`def.mend`): a table
 * that another version wrote keeps the rows that still mean something,
 * instead of being lost for one that does not.
 */
function stored(def, value) {
  const valid = coerce(def, value);
  if (valid !== undefined || !def.mend) return valid;
  let mended;
  try {
    mended = def.mend(value);
  } catch {
    return undefined;
  }
  return mended === undefined ? undefined : coerce(def, mended);
}

/** Why `value` cannot be a value of `def` ('' if it can). */
export function problemWith(def, value) {
  const valid = shape(def, value);
  if (valid === undefined) return EXPECTED[def.type] ?? 'It is not valid.';
  return def.check?.(valid) || '';
}

/* The type's own rules; `def.check` adds what one setting asks beyond them. */
function shape(def, value) {
  switch (def.type) {
    case 'boolean':
      if (typeof value === 'boolean') return value;
      if (value === 'true' || value === 'false') return value === 'true';
      return undefined;
    case 'number': {
      // A number, or one written out. Number() alone reads [], " " and "0x10" as numbers too.
      let number;
      if (typeof value === 'number') number = value;
      else if (typeof value === 'string' && DECIMAL.test(value.trim())) number = Number(value);
      else return undefined;
      if (!Number.isFinite(number)) return undefined;
      if (def.integer) number = Math.round(number);
      if (def.min !== undefined) number = Math.max(def.min, number);
      if (def.max !== undefined) number = Math.min(def.max, number);
      return number;
    }
    case 'select':
      return def.options.some((option) => option.value === value) ? value : undefined;
    case 'string':
    case 'text':
      return typeof value === 'string' ? value.slice(0, def.type === 'text' ? MAX_TEXT : MAX_VALUE) : undefined;
    case 'color':
      // Empty stands for "the theme's own".
      if (typeof value !== 'string') return undefined;
      return value === '' || HEX_COLOR.test(value.trim()) ? value.trim().toLowerCase() : undefined;
    case 'object': {
      // A table: names and what they stand for, both text.
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
      const entries = Object.entries(value);
      if (entries.length > MAX_ENTRIES) return undefined;
      if (entries.some(([name, entry]) => name.length > MAX_NAME || typeof entry !== 'string' || entry.length > MAX_VALUE)) return undefined;
      return value;
    }
    default:
      return undefined;
  }
}

/* Whether two values of one setting are the same value: a table is, whatever order its rows are in. */
function same(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => Object.hasOwn(b, name) && a[name] === b[name]);
}

function assertSet(object) {
  if (object === null || typeof object !== 'object' || Array.isArray(object)) {
    throw new TypeError('settings must be an object of "key": value pairs');
  }
}

/** How long a row of a table may be: `{ name, value }`, in characters. */
export const TABLE_LIMITS = Object.freeze({ name: MAX_NAME, value: MAX_VALUE });

export class Settings {
  #defs = new Map();
  #values = new Map();
  #foreign = {};        // keys this version does not know: kept, never interpreted
  #events = new Emitter();
  #storage;
  #storageKey;
  #kept = true;         // whether the last write to storage went through

  constructor({ schema, storage = null, storageKey = 'lemma.settings' }) {
    for (const def of schema) {
      if (this.#defs.has(def.key)) throw new Error(`duplicate setting: ${def.key}`);
      if (coerce(def, def.default) === undefined) throw new Error(`invalid default for ${def.key}`);
      this.#defs.set(def.key, def);
    }
    this.#storage = storage;
    this.#storageKey = storageKey;
    this.#load();
  }

  get schema() {
    return [...this.#defs.values()];
  }

  /** The key the settings are stored under: a `storage` event that names it is another tab's change. */
  get storageKey() {
    return this.#storageKey;
  }

  definition(key) {
    return this.#defs.get(key);
  }

  get(key) {
    const def = this.#defs.get(key);
    if (!def) throw new Error(`unknown setting: ${key}`);
    return this.#values.has(key) ? this.#values.get(key) : def.default;
  }

  isDefault(key) {
    return !this.#values.has(key);
  }

  /** Why `value` would not be taken for `key` ('' if it would be). */
  problem(key, value) {
    const def = this.#defs.get(key);
    if (!def) throw new Error(`unknown setting: ${key}`);
    return problemWith(def, value);
  }

  /** Set a value. Returns false (and changes nothing) if it is not valid. */
  set(key, value) {
    const def = this.#defs.get(key);
    if (!def) throw new Error(`unknown setting: ${key}`);
    const next = coerce(def, value);
    if (next === undefined) return false;
    const previous = this.get(key);
    if (same(next, def.default)) this.#values.delete(key);
    else this.#values.set(key, next);
    if (!same(previous, next)) {
      this.#save();
      this.#events.emit('change', key, next, previous);
    }
    return true;
  }

  reset(key) {
    return this.set(key, this.#defs.get(key)?.default);
  }

  resetAll() {
    this.replaceOverrides({});
  }

  /** Everything that differs from the defaults: what is stored and exported. */
  overrides() {
    return Object.fromEntries([...this.#values.entries()].sort(([a], [b]) => a.localeCompare(b)));
  }

  /**
   * Replace all overrides at once (the JSON editor, putting everything back):
   * a setting that `object` does not name goes back to its default. Returns
   * the keys that were rejected. Anything but an object of `key: value` is
   * not a set of settings at all: that throws, and nothing changes.
   * `except` lists keys that stay as they are, whatever `object` says.
   */
  replaceOverrides(object, { except = [] } = {}) {
    return this.#take(this.#plan(object, { merge: false, except }));
  }

  /**
   * Take the settings `object` names and leave every other as it is (a file
   * that is imported: a file of three colours changes three colours).
   * Returns the keys that were rejected; throws as replaceOverrides() does.
   */
  mergeOverrides(object, { except = [] } = {}) {
    return this.#take(this.#plan(object, { merge: true, except }));
  }

  /**
   * What is wrong with a set of settings, as `[key, why]` for every key that
   * is not a setting and every value that would be refused. Empty if all of
   * it would be taken.
   */
  problems(object) {
    assertSet(object);
    const found = [];
    for (const [key, value] of Object.entries(object)) {
      const def = this.#defs.get(key);
      const why = def ? problemWith(def, value) : 'There is no setting of this name.';
      if (why) found.push([key, why]);
    }
    return found;
  }

  /**
   * What taking `object` would change, as `[key, value, previous]`, without
   * changing it. With `merge` as mergeOverrides() would, else as replaceOverrides().
   */
  changes(object, { merge = false, except = [] } = {}) {
    return this.#plan(object, { merge, except }).changed;
  }

  #plan(object, { merge, except }) {
    assertSet(object);
    const kept = new Set(except);
    const rejected = [];
    const next = new Map([...this.#values].filter(([key]) => merge || kept.has(key)));
    for (const [key, value] of Object.entries(object)) {
      const def = this.#defs.get(key);
      const valid = def ? coerce(def, value) : undefined;
      if (valid === undefined) rejected.push(key);
      else if (kept.has(key)) continue;
      else if (same(valid, def.default)) next.delete(key);
      else next.set(key, valid);
    }
    const changed = [];
    for (const [key, def] of this.#defs) {
      const before = this.get(key);
      const after = next.has(key) ? next.get(key) : def.default;
      if (!same(before, after)) changed.push([key, after, before]);
    }
    return { next, rejected, changed };
  }

  #take({ next, rejected, changed }) {
    this.#values = next;
    this.#save();
    for (const [key, after, before] of changed) this.#events.emit('change', key, after, before);
    return rejected;
  }

  /** Call handler(key, value, previous) on every change. */
  onChange(handler) {
    return this.#events.on('change', handler);
  }

  /**
   * False while the settings could not be written to storage (it is full, or
   * blocked): what is set holds until the page closes, and no longer.
   */
  get kept() {
    return this.#kept;
  }

  /** Call handler(kept) when storing begins to fail, and when it works again. */
  onKept(handler) {
    return this.#events.on('kept', handler);
  }

  /**
   * Call handler(value, key) when `keys` change: a key, a list of keys, or a
   * prefix ending in "." for a whole group. With `immediate`, also call it now.
   */
  watch(keys, handler, { immediate = false } = {}) {
    const list = Array.isArray(keys) ? keys : [keys];
    const matches = (key) => list.some((entry) => (entry.endsWith('.') ? key.startsWith(entry) : key === entry));
    if (immediate) {
      for (const key of this.#defs.keys()) if (matches(key)) handler(this.get(key), key);
    }
    return this.#events.on('change', (key, value) => {
      if (matches(key)) handler(value, key);
    });
  }

  /**
   * Take what another tab has stored since this one read it. Returns the keys
   * that changed here. Settings of the window itself (`window: true`) are left
   * as they are.
   */
  reload() {
    // With no storage there is nothing to take; and while storage refuses what this tab writes,
    // what it holds is older than what is set here.
    if (!this.#storage || !this.#kept) return [];
    const kept = this.#read();
    const changed = [];
    for (const [key, def] of this.#defs) {
      if (def.window) continue;
      const valid = key in kept ? stored(def, kept[key]) : undefined;
      const after = valid === undefined ? def.default : valid;
      const before = this.get(key);
      if (same(before, after)) continue;
      if (same(after, def.default)) this.#values.delete(key);
      else this.#values.set(key, after);
      changed.push([key, after, before]);
    }
    this.#foreign = Object.fromEntries(Object.entries(kept).filter(([key]) => !this.#defs.has(key)));
    for (const [key, after, before] of changed) this.#events.emit('change', key, after, before);
    return changed.map(([key]) => key);
  }

  #read() {
    let stored = {};
    try {
      stored = JSON.parse(this.#storage?.getItem(this.#storageKey) || '{}') || {};
    } catch {
      stored = {};
    }
    return typeof stored !== 'object' || Array.isArray(stored) ? {} : stored;
  }

  #load() {
    for (const [key, value] of Object.entries(this.#read())) {
      const def = this.#defs.get(key);
      if (!def) {
        this.#foreign[key] = value;
        continue;
      }
      const valid = stored(def, value);
      if (valid !== undefined && !same(valid, def.default)) this.#values.set(key, valid);
    }
  }

  #save() {
    let kept = true;
    try {
      this.#storage?.setItem(this.#storageKey, JSON.stringify({ ...this.#foreign, ...this.overrides() }));
    } catch {
      kept = false;       // Storage full or blocked: the setting still applies for this session.
    }
    if (kept === this.#kept) return;
    this.#kept = kept;
    this.#events.emit('kept', kept);
  }
}
