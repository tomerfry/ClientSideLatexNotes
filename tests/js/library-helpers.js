/* What the tests of the notes library share: a clock, tabs that hear each
 * other, the storage they share, and a store whose writes can be held. */

import { storageJournal } from '../../src/notes/library.js';

/** A clock and ids that tests can read: every call to now() is one tick later. */
export function world() {
  let time = 1_000_000;
  let count = 0;
  let writes = 0;
  return {
    now: () => (time += 1000),
    newId: () => `n${(count += 1)}`,
    newRev: () => `r${(writes += 1)}`,
    advance: (ms) => { time += ms; },
    get time() { return time; },
  };
}

/** What the tabs of one browser share: every message reaches every other tab, later. */
export function hub() {
  const tabs = new Set();
  let waiting = [];
  return {
    channel() {
      const tab = { handler: null };
      tabs.add(tab);
      return {
        post(message) {
          for (const other of tabs) if (other !== tab && other.handler) waiting.push(() => other.handler?.(structuredClone(message)));       // (a tab that has closed by then hears nothing)
        },
        listen(handler) {
          tab.handler = handler;
          return () => { tab.handler = null; };
        },
      };
    },
    /** Deliver what was said, and let the tabs act on it. */
    async deliver() {
      while (waiting.length > 0) {
        const batch = waiting;
        waiting = [];
        batch.forEach((send) => send());
        await settle();
      }
    },
  };
}

export const settle = async () => { for (let i = 0; i < 12; i += 1) await null; await new Promise((resolve) => setImmediate(resolve)); };

/** What the tabs of one browser share in localStorage. */
export function shelf() {
  const data = new Map();
  return {
    data,
    get length() { return data.size; },
    key: (index) => [...data.keys()][index] ?? null,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: (key) => { data.delete(key); },
    /** Every journal entry of every tab. */
    entries: () => [...data.values()].flatMap((raw) => JSON.parse(raw)),
  };
}

/** The journal of one tab on a shelf. `forgetful: false` is a page that dies before it can clear its journal. */
export function journal(storage = shelf(), { forgetful = true } = {}) {
  const real = storageJournal(storage);
  return { ...real, storage, entries: storage.entries, clear: forgetful ? real.clear : () => {} };
}

/** Let `store.write` be watched and held: `calls` lists what was asked, `hold()` makes the next writes wait for `release()`. */
export function watch(store) {
  const write = store.write.bind(store);
  const calls = [];
  let gate = null;
  let open = () => {};
  store.write = async (batch) => {
    calls.push({ put: batch.put.map((record) => record.id), patch: batch.patch.map((change) => Object.keys(change.fields).sort()), remove: [...batch.remove] });
    if (gate) await gate;
    return write(batch);
  };
  return {
    calls,
    hold() { gate = new Promise((resolve) => { open = resolve; }); },
    release() { gate = null; open(); },
    /** The page is gone: nothing that is asked from now on is ever written. */
    die() { store.write = () => new Promise(() => {}); },
  };
}
