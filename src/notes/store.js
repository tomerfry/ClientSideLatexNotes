/* Where the notes are kept.
 *
 * A store holds records by their `id` and knows nothing else about them.
 * There are two: IndexedDB, which outlives the tab, and a Map, for a browser
 * that gives no storage (and for the tests). Both answer the same questions.
 *
 * Several tabs write to one store, so a write says what it means to change:
 *
 *   put    a whole record. Every write gives a record a new `rev`, a token no
 *          other write has, and the caller says which `rev` it believes is
 *          stored. A record that turns out to have another is written all the
 *          same, but first the caller is asked, through `replaced`, what else
 *          to write: it answers with a copy of the text that would be lost.
 *          The copy is written in the same transaction, so there is no moment
 *          at which that text is nowhere.
 *   patch  some fields of a record, laid over whatever is stored by then. A
 *          tab that pins a note, or names it, never writes the note's text,
 *          so it cannot put back text that another tab has moved on from.
 *          A field given as `undefined` is taken away.
 *   remove a record, if it is the one the caller believes is stored. Where it
 *          has another `rev`, the caller is asked, through `removable`,
 *          whether it goes all the same: a record that another tab has
 *          written text into since is spared, and handed back.
 */

const DATABASE = 'lemma';
const VERSION = 1;
const NOTES = 'notes';

const settled = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

const finished = (transaction) => new Promise((resolve, reject) => {
  transaction.oncomplete = () => resolve();
  transaction.onabort = () => reject(transaction.error ?? new Error('the browser gave up on writing the notes'));
  transaction.onerror = () => reject(transaction.error ?? new Error('the notes could not be written'));
});

/** Is what is stored under an id not what the caller believes is there? */
const unexpected = (stored, id, expected) => (stored?.rev ?? null) !== (expected.get(id) ?? null);

/** `stored` with `fields` laid over it. */
function patched(stored, { fields, rev }) {
  const record = { ...stored, rev };
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) delete record[key];
    else record[key] = value;
  }
  return record;
}

class IndexedStore {
  kind = 'indexeddb';
  persistent = true;
  #db;

  constructor(db) {
    this.#db = db;
  }

  all() {
    return settled(this.#db.transaction(NOTES, 'readonly').objectStore(NOTES).getAll());
  }

  /** `Map(id -> record)` of the records that exist among `ids`. */
  async get(ids) {
    const store = this.#db.transaction(NOTES, 'readonly').objectStore(NOTES);
    const records = await Promise.all(ids.map((id) => settled(store.get(id))));
    return new Map(records.filter(Boolean).map((record) => [record.id, record]));
  }

  /**
   * Write `put` (records) and `patch` (`[{ id, fields, rev }]`) and delete
   * `remove` (ids), all or nothing. `expected` says which `rev` the caller
   * believes is stored under each id it puts or removes (none: no record).
   * Where something else is stored,
   *
   *   - `replaced(record, stored)` is called before a record is put, and the
   *     records it returns are written too;
   *   - `removable(stored)` is called before a record is deleted, and it is
   *     deleted only if the answer is yes (without `removable`, always).
   *
   * Returns
   *
   *   patched   the records as they are after their patch;
   *   missing   ids that were to be patched and are not there (any more);
   *   deleted   the records that were deleted, as they were;
   *   spared    the records that were to be deleted and were not.
   */
  async write({ put = [], patch = [], remove = [], expected = new Map(), replaced = null, removable = null }) {
    const transaction = this.#db.transaction(NOTES, 'readwrite');
    const store = transaction.objectStore(NOTES);
    const done = finished(transaction);
    const result = { patched: [], missing: [], deleted: [], spared: [] };
    for (const id of remove) {
      const read = store.get(id);
      read.onsuccess = () => {
        const stored = read.result;
        if (!stored) return;
        if (unexpected(stored, id, expected) && removable && !removable(stored)) {
          result.spared.push(stored);
          return;
        }
        store.delete(id);
        result.deleted.push(stored);
      };
    }
    for (const record of put) {
      const read = store.get(record.id);
      read.onsuccess = () => {
        if (unexpected(read.result, record.id, expected)) {
          for (const more of replaced?.(record, read.result ?? null) ?? []) store.put(more);
        }
        store.put(record);
      };
    }
    for (const change of patch) {
      const read = store.get(change.id);
      read.onsuccess = () => {
        if (!read.result) {
          result.missing.push(change.id);
          return;
        }
        const record = patched(read.result, change);
        store.put(record);
        result.patched.push(record);
      };
    }
    await done;
    return result;
  }

  close() {
    this.#db.close();
  }
}

/** A store that lasts as long as the page: the same answers, kept in a Map. */
export class MemoryStore {
  kind = 'memory';
  persistent = false;
  #records = new Map();

  /** Why the notes are not kept, when this stands in for real storage. */
  reason = null;

  constructor({ reason = null, records = [] } = {}) {
    this.reason = reason;
    for (const record of records) this.#records.set(record.id, record);
  }

  async all() {
    return [...this.#records.values()];
  }

  async get(ids) {
    return new Map(ids.filter((id) => this.#records.has(id)).map((id) => [id, this.#records.get(id)]));
  }

  async write({ put = [], patch = [], remove = [], expected = new Map(), replaced = null, removable = null }) {
    const result = { patched: [], missing: [], deleted: [], spared: [] };
    const next = new Map(this.#records);          // all or nothing, as in the real store
    for (const id of remove) {
      const stored = next.get(id);
      if (!stored) continue;
      if (unexpected(stored, id, expected) && removable && !removable(stored)) {
        result.spared.push(stored);
        continue;
      }
      next.delete(id);
      result.deleted.push(stored);
    }
    for (const record of put) {
      const stored = next.get(record.id);
      if (unexpected(stored, record.id, expected)) {
        for (const more of replaced?.(record, stored ?? null) ?? []) next.set(more.id, more);
      }
      next.set(record.id, record);
    }
    for (const change of patch) {
      const stored = next.get(change.id);
      if (!stored) {
        result.missing.push(change.id);
        continue;
      }
      const record = patched(stored, change);
      next.set(change.id, record);
      result.patched.push(record);
    }
    this.#records = next;
    return result;
  }

  close() {}
}

function open(indexedDB, name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(NOTES)) db.createObjectStore(NOTES, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('the notes database could not be opened'));
    request.onblocked = () => reject(new Error('another tab holds an older version of the notes database open'));
  });
}

/**
 * Open the notes. Never fails: where the browser offers no storage (or
 * refuses it), the answer is a store in memory whose `reason` says why.
 */
export async function openNoteStore({ indexedDB = globalThis.indexedDB, name = DATABASE } = {}) {
  if (!indexedDB) return new MemoryStore({ reason: 'This browser has no storage for notes.' });
  try {
    const db = await open(indexedDB, name);
    // A newer version of the app, in another tab, wants to change the database: let it.
    db.onversionchange = () => db.close();
    return new IndexedStore(db);
  } catch (error) {
    return new MemoryStore({ reason: `The browser refused to open its storage (${error?.message || error?.name || 'unknown reason'}).` });
  }
}
