/* The table of keys, and what a person does to it.
 *
 * The setting keys.bindings holds what differs from what the commands came
 * with: `{ id: "key key" }`, '' for a command that has no key. This is what
 * the settings do with that table: show who has which key, give a command a
 * key (which takes it from whoever had it), take one away, and give a command
 * back the keys it came with.
 *
 * Every change leaves a table in which no key is named by two commands, so
 * what the table says is what holds. A table that was written by hand may say
 * otherwise; then the registry's own order decides (commands.js), and
 * keysView() shows which command lost.
 *
 * Nothing here needs a page of the browser: it is tested as it is.
 */

import { COMMANDS, commandById } from './command-list.js';
import { createCommands, fieldRemark, isMac, keyLabel, keyRemark, normalizeKey } from './commands.js';

/* The commands with this table of keys, to ask who has what. They run nothing. */
function registryOf(table, mac) {
  const commands = createCommands({ mac });
  for (const command of COMMANDS) commands.register({ ...command, run() {} });
  commands.bind(table);
  return commands;
}

const sameKeys = (a, b, mac) => {
  const normal = (keys) => [...new Set(keys.map((key) => normalizeKey(key, mac)))].sort().join(' ');
  return normal(a) === normal(b);
};

/* The table with `id` having `keys`: no row where those are the keys it came with. */
function withRow(table, registry, id, keys, mac) {
  const next = { ...table };
  if (sameKeys(keys, registry.defaults(id), mac)) delete next[id];
  else next[id] = keys.join(' ');
  return next;
}

/* The table with no command but `id` having `key`: `[table, the ids it was taken from]`. */
function takenFromOthers(table, registry, id, key, mac) {
  const normal = normalizeKey(key, mac);
  let next = table;
  const from = [];
  for (const command of COMMANDS) {
    if (command.id === id) continue;
    const keys = registry.keys(command.id);
    if (!keys.some((other) => normalizeKey(other, mac) === normal)) continue;
    next = withRow(next, registry, command.id, keys.filter((other) => normalizeKey(other, mac) !== normal), mac);
    from.push(command.id);
  }
  return [next, from];
}

/** Whether two tables say the same: the same rows, in any order. */
export function sameTable(a, b) {
  const ids = Object.keys(a);
  return ids.length === Object.keys(b).length && ids.every((id) => Object.hasOwn(b, id) && a[id] === b[id]);
}

/**
 * Take back the change that made `next` of `was`, in the table as it is `now`: the rows that
 * the change made other than they were are as they were again, and every other row is left as
 * it is now. What was changed meanwhile, in another tab, is not taken back with it.
 */
export function putBack(now, was, next) {
  const table = { ...now };
  for (const id of new Set([...Object.keys(was), ...Object.keys(next)])) {
    if (was[id] === next[id]) continue;
    if (Object.hasOwn(was, id)) table[id] = was[id];
    else delete table[id];
  }
  return table;
}

/**
 * Every command with its keys, as the settings show them:
 * `[{ id, title, group, scope, changed, keys: [{ key, label, heldBy, remark }], defaults }]`.
 * `heldBy` is the title of the command that has the key instead, '' if this one has it.
 */
export function keysView(table, { mac = isMac() } = {}) {
  const registry = registryOf(table, mac);
  return COMMANDS.map((command) => {
    const seen = new Set();
    const keys = registry.keys(command.id).filter((key) => {
      const normal = normalizeKey(key, mac);
      if (seen.has(normal)) return false;
      seen.add(normal);
      return true;
    });
    const cameWith = new Set(registry.defaults(command.id).map((key) => normalizeKey(key, mac)));
    return {
      id: command.id,
      title: command.title,
      group: command.group,
      scope: command.scope ?? 'app',
      changed: Object.hasOwn(table, command.id),
      keys: keys.map((key) => {
        const owner = registry.owner(key);
        return {
          key,
          label: keyLabel(key, mac),
          heldBy: owner === command.id ? '' : (commandById(owner)?.title ?? ''),
          remark: keyRemark(key, mac) || (cameWith.has(normalizeKey(key, mac)) ? '' : fieldRemark(key, mac)),
        };
      }),
      defaults: registry.defaults(command.id).map((key) => keyLabel(key, mac)),
    };
  });
}

/** The id of the command that has the key `key` with this table (null if none has). */
export function holderOf(table, key, { mac = isMac() } = {}) {
  return registryOf(table, mac).owner(key);
}

/**
 * Give the command `id` the key `key` as well. No other command has it
 * after that: `{ table, from }`, where `from` is the id of the command that
 * had the key (null if none had, or this one).
 */
export function giveKey(table, id, key, { mac = isMac() } = {}) {
  const registry = registryOf(table, mac);
  if (!registry.get(id)) return { table, from: null };
  const had = registry.owner(key);
  const [others] = takenFromOthers(table, registry, id, key, mac);
  const normal = normalizeKey(key, mac);
  const mine = registry.keys(id);
  const next = mine.some((other) => normalizeKey(other, mac) === normal) ? others : withRow(others, registry, id, [...mine, key], mac);
  return { table: next, from: had && had !== id ? had : null };
}

/** Take the key `key` from the command `id`: the table after that. */
export function dropKey(table, id, key, { mac = isMac() } = {}) {
  const registry = registryOf(table, mac);
  if (!registry.get(id)) return table;
  const normal = normalizeKey(key, mac);
  return withRow(table, registry, id, registry.keys(id).filter((other) => normalizeKey(other, mac) !== normal), mac);
}

/**
 * Give the command `id` the keys it came with again. Those are taken from
 * whoever has them now: `{ table, from }`, where `from` is `[[key, id]]` for
 * each key that another command had to give up.
 */
export function resetKeys(table, id, { mac = isMac() } = {}) {
  const registry = registryOf(table, mac);
  if (!registry.get(id)) return { table, from: [] };
  let next = { ...table };
  delete next[id];
  const from = [];
  for (const key of registry.defaults(id)) {
    const [without, others] = takenFromOthers(next, registryOf(next, mac), id, key, mac);
    next = without;
    for (const other of others) from.push([key, other]);
  }
  return { table: next, from };
}
