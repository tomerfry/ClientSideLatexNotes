/* Settings: a flat `key -> value` store described by a schema.
 *
 * The schema (settings-schema.js) says what exists, its type, default and
 * limits; this module validates, persists and announces changes. Only values
 * that differ from their default are stored, so a default can change in a
 * later version without being pinned by old storage.
 *
 * The settings dialog, the JSON editor and import/export all go through the
 * same three operations: get(), set(), replaceOverrides().
 */

import { Emitter } from './events.js';

const MAX_TEXT = 100_000;
const DECIMAL = /^[-+]?(?:\d+\.?\d*|\.\d+)$/;      // what a number typed into a field looks like

/** Turn `value` into something valid for `def`, or return undefined if it cannot be. */
export function coerce(def, value) {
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
    case 'color':
      return typeof value === 'string' ? value.slice(0, def.type === 'text' ? MAX_TEXT : 2000) : undefined;
    case 'object':
      return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
    default:
      return undefined;
  }
}

const same = (a, b) => a === b || (typeof a === 'object' && JSON.stringify(a) === JSON.stringify(b));

export class Settings {
  #defs = new Map();
  #values = new Map();
  #foreign = {};        // keys this version does not know: kept, never interpreted
  #events = new Emitter();
  #storage;
  #storageKey;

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
   * Replace all overrides at once (import, JSON editor). Returns the keys
   * that were rejected. Anything but an object of `key: value` is not a set
   * of settings at all: that throws, and nothing changes.
   */
  replaceOverrides(object) {
    if (object === null || typeof object !== 'object' || Array.isArray(object)) {
      throw new TypeError('settings must be an object of "key": value pairs');
    }
    const rejected = [];
    const next = new Map();
    for (const [key, value] of Object.entries(object)) {
      const def = this.#defs.get(key);
      const valid = def ? coerce(def, value) : undefined;
      if (valid === undefined) rejected.push(key);
      else if (!same(valid, def.default)) next.set(key, valid);
    }
    const changed = [];
    for (const key of this.#defs.keys()) {
      const before = this.get(key);
      const after = next.has(key) ? next.get(key) : this.#defs.get(key).default;
      if (!same(before, after)) changed.push([key, after, before]);
    }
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

  #load() {
    let stored = {};
    try {
      stored = JSON.parse(this.#storage?.getItem(this.#storageKey) || '{}') || {};
    } catch {
      stored = {};
    }
    if (typeof stored !== 'object' || Array.isArray(stored)) stored = {};
    for (const [key, value] of Object.entries(stored)) {
      const def = this.#defs.get(key);
      if (!def) {
        this.#foreign[key] = value;
        continue;
      }
      const valid = coerce(def, value);
      if (valid !== undefined && !same(valid, def.default)) this.#values.set(key, valid);
    }
  }

  #save() {
    try {
      this.#storage?.setItem(this.#storageKey, JSON.stringify({ ...this.#foreign, ...this.overrides() }));
    } catch {
      // Storage full or blocked: the setting still applies for this session.
    }
  }
}
