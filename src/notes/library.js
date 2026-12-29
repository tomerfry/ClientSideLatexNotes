/* The notes: what there are, what they say, and keeping them.
 *
 * Every note is held in memory (they are text: a thousand of them are a few
 * megabytes), so listing, sorting and searching never wait for storage. A
 * change is made here first and written a moment later; flush() writes now.
 *
 * A note is a plain object that is never changed in place: a change puts a
 * new object under the same id.
 *
 *   { id, title, name, text, created, updated, pinned, trashed, keep, untitled, conflict }
 *
 * `title` is what the engine calls the note (its \title, else its first
 * heading, else its first words): it follows the text, nobody types it.
 * `name` is the file a note was imported from, shown until the engine has
 * named it (`untitled`). `trashed` is when it was thrown away, or null, and
 * `keep` for how many days the trash was keeping notes then (0: for good).
 * That is a promise: a note leaves the trash by itself only when it has been
 * there for as long as that, and for as long as the trash keeps notes now. So
 * a time made shorter, by hand or by putting the settings back, deletes
 * nothing sooner than was said when it was thrown away.
 *
 * Other tabs
 *   All tabs write to one store. A tab that writes says which notes on a
 *   channel; a tab that hears it reads them again. Three things keep the
 *   tabs from undoing each other:
 *
 *   - Only typing writes a note's text. Pinning, naming, throwing away and
 *     putting back change fields of whatever is stored by then (a patch, see
 *     store.js), so a tab that is behind cannot put old text back.
 *   - A note being typed in is not replaced under the cursor. This tab's
 *     text is written over the other tab's, and if that is text this tab
 *     never saw, the same write keeps it as a new note, marked `conflict`.
 *   - A note is deleted as this tab knows it. If another tab has written
 *     text into it that this tab never showed, the note stays, and comes
 *     back here ('spared').
 *
 *   So two tabs can lose each other's pin, never text.
 *
 * A page that closes
 *   Writing takes a moment that a closing page may not have. park() first
 *   leaves what is not stored yet in a journal that is written at once
 *   (localStorage): what waits to be written and what is on its way, each
 *   with what the page knew the store to hold for that note. load() takes it
 *   back on the next visit: as the note, if what is stored is something that
 *   page knew, and as a note of its own otherwise. Nothing is ever written
 *   without looking at what it replaces, and an entry is forgotten once
 *   somebody who saw its text in the store has written over it, or deleted
 *   it: the journal brings back what was never stored, not what was removed.
 */

import { Emitter } from '../core/events.js';
import { debounce, hashString, uid } from '../core/util.js';

export const UNTITLED = 'Untitled note';

const DAY = 86_400_000;
const SNIPPET_BEFORE = 28;
const SNIPPET_LENGTH = 96;

/** What to call a note on screen. */
export const nameOf = (note) => note.title || note.name || UNTITLED;

/** "notes/Basel problem.tex" -> "Basel problem" */
export function nameFromFile(file) {
  const base = String(file ?? '').split(/[\\/]/).pop();
  return base.replace(/\.(?:tex|ltx|latex|txt)$/i, '').trim();
}

const moment = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null);

/** A text in short, for the journal: enough to tell whether another text is the same one. */
const digest = (text) => `${text.length}:${hashString(text)}`;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const FIELDS = ['title', 'name', 'text', 'created', 'updated', 'pinned', 'trashed', 'keep', 'untitled', 'conflict'];
const sameNote = (a, b) => FIELDS.every((field) => (a[field] ?? null) === (b[field] ?? null));

const COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const ORDER = {
  updated: (a, b) => b.updated - a.updated,
  created: (a, b) => b.created - a.created,
  title: (a, b) => COLLATOR.compare(nameOf(a), nameOf(b)) || b.updated - a.updated,
};

/* What a search does not tell apart: capitals, and the points of Hebrew and Arabic, which
   most people leave out when they type: a note that says \u05e9\u05b8\u05c1\u05dc\u05d5\u05b9\u05dd is found by \u05e9\u05dc\u05d5\u05dd. */
const POINTS = /[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u064b-\u065f\u0670]/g;
const foldText = (text) => text.toLowerCase().replace(POINTS, '');

/** The line around the first of `words` in a note's text: `{ before, match, after }`. */
function snippetOf(text, folded, words) {
  let at = -1;
  let length = 0;
  for (const word of words) {
    const index = folded.indexOf(word);
    if (index >= 0 && (at < 0 || index < at)) {
      at = index;
      length = word.length;
    }
  }
  if (at < 0) return null;
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  const lineEnd = text.indexOf('\n', at);
  let start = Math.max(lineStart, at - SNIPPET_BEFORE);
  if (start > lineStart && /\S/.test(text[start - 1])) {
    // Not in the middle of a word, if there is a gap to begin at instead.
    const gap = text.slice(start, at).search(/\s/);
    if (gap >= 0) start += gap + 1;
  }
  const end = Math.min(lineEnd < 0 ? text.length : lineEnd, start + SNIPPET_LENGTH);
  return {
    before: (start > lineStart ? '\u2026' : '') + text.slice(start, at).trimStart(),
    match: text.slice(at, Math.min(end, at + length)),
    after: text.slice(Math.min(end, at + length), end).trimEnd(),
  };
}

export class Library {
  #store;
  #channel;
  #journal;
  #now;
  #newId;
  #newRev;
  #trashDays;
  #events = new Emitter();
  #notes = new Map();
  #stored = new Map();      // each note as the store has it, as far as this tab knows
  #dirty = new Map();       // changed here, not written yet: id -> null (the whole note) or the fields that changed
  #removed = new Map();     // deleted here, not deleted there yet: id -> the note as it was here
  #flying = null;           // the batch that is being written
  #work = Promise.resolve();
  #saveSoon;
  #failure = null;
  #folded = new WeakMap();
  #tab = uid('tab-');
  #stopListening = () => {};

  /**
   * `store`: see store.js. `channel`: `{ post(message), listen(handler) -> stop }`
   * shared by the tabs. `journal`: `{ read() -> notes, write(notes), clear() }`,
   * written without waiting. `saveDelay` and `trashDays` may be functions, so
   * that they can follow a setting.
   */
  constructor({
    store, channel = null, journal = null, now = Date.now, newId = () => uid('n'), newRev = () => uid('r'),
    saveDelay = 600, trashDays = 30,
  }) {
    this.#store = store;
    this.#channel = channel;
    this.#journal = journal;
    this.#now = now;
    this.#newId = newId;
    this.#newRev = newRev;
    this.#trashDays = typeof trashDays === 'function' ? trashDays : () => trashDays;
    this.#saveSoon = debounce(() => this.flush(), saveDelay);
  }

  /* ── reading ─────────────────────────────────────────────── */

  /**
   * Read the notes. Returns the ids of notes taken back from the journal:
   * what an earlier page had not finished writing when it closed.
   */
  async load() {
    for (const record of await this.#store.all()) {
      if (typeof record?.id !== 'string' || typeof record.text !== 'string') continue;
      this.#notes.set(record.id, record);
      this.#stored.set(record.id, record);
    }
    const recovered = this.#recover();
    const days = this.#trashDays();
    const now = this.#now();
    const promises = [];
    for (const note of [...this.#notes.values()]) {
      if (!note.trashed) continue;
      // What it was promised when it was thrown away. A note from before promises were written
      // down is promised now what the trash keeps now, so that it too is safe from then on.
      const written = typeof note.keep === 'number' && note.keep >= 0;
      const promised = written ? note.keep : days;
      if (days > 0 && promised > 0 && note.trashed < now - Math.max(days, promised) * DAY) this.#forget(note.id);
      else if (!written) promises.push({ ...note, keep: days });
    }
    if (promises.length > 0) this.#put(promises, ['keep']);
    this.#stopListening = this.#channel?.listen((message) => this.#heard(message)) ?? (() => {});
    if (this.pending) await this.flush();
    else this.#clearJournal();          // all of it was stored already
    return recovered;
  }

  /*
   * Take back what a page left in the journal when it closed (see park).
   * Returns the ids of the notes that came of it.
   */
  #recover() {
    const recovered = [];
    const taken = new Set();           // notes that an entry has given its text to
    const elsewhere = (text) => [...this.#notes.values()].some((other) => other.text === text);
    // A tab that wrote over this text without having shown it kept it as a copy.
    const copied = (entry) => [...this.#notes.values()].some((other) => other.conflict && other.id !== entry.id && other.text === entry.text);
    // Two windows may each have left text for one note: what was typed last is the note.
    const entries = this.#readJournal().sort((a, b) => b.updated - a.updated);
    for (const { bases, known, spare, rev: _rev, ...entry } of entries) {
      const stored = this.#stored.get(entry.id);
      if (stored?.text === entry.text) continue;               // it was written after all
      let note = entry;
      // Nobody else has written the note since if it is the version that page read or was
      // writing, or says what that page started from (a pin or a name may have gone over it).
      const moved = stored && !(Array.isArray(bases) && bases.includes(stored.rev ?? null))
        && !(Array.isArray(known) && known.includes(digest(stored.text)));
      if (moved || taken.has(entry.id)) {
        // The note was changed since by someone who did not know of this text. If it
        // was kept then (as a copy), it is here; if not, it becomes a note of its own.
        const id = typeof spare === 'string' && ID.test(spare) ? spare : this.#newId();
        if (this.#notes.has(id) || elsewhere(entry.text)) continue;
        note = { ...entry, id, pinned: false, trashed: null, conflict: true };
      } else if (copied(entry)) {
        // It was written after all, and written over since (or deleted): the copy that was kept
        // then is this text. The note stays as whoever came after it left it.
        continue;
      }
      taken.add(entry.id);
      this.#notes.set(note.id, note);
      this.#dirty.set(note.id, null);
      recovered.push(note.id);
    }
    return recovered;
  }

  #readJournal() {
    let entries = [];
    try {
      entries = this.#journal?.read() ?? [];
    } catch {
      entries = [];
    }
    return (Array.isArray(entries) ? entries : []).filter(
      (entry) => entry && typeof entry.id === 'string' && ID.test(entry.id) && typeof entry.text === 'string' && moment(entry.updated) !== null,
    );
  }

  /** False when the notes last only as long as this tab; `reason` says why. */
  get persistent() {
    return this.#store.persistent;
  }

  get reason() {
    return this.#store.reason ?? null;
  }

  /** How many notes there are, the trash included. */
  get size() {
    return this.#notes.size;
  }

  get(id) {
    return this.#notes.get(id) ?? null;
  }

  /** The notes that are not in the trash: pinned ones first, then by `sort`. */
  list({ sort = 'updated' } = {}) {
    const order = ORDER[sort] ?? ORDER.updated;
    return [...this.#notes.values()]
      .filter((note) => !note.trashed)
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || order(a, b) || (a.id < b.id ? -1 : 1));
  }

  /** The trash, what was thrown away last first. */
  trashed() {
    return [...this.#notes.values()].filter((note) => note.trashed).sort((a, b) => b.trashed - a.trashed || (a.id < b.id ? -1 : 1));
  }

  /**
   * The notes that have every word of `query` in their name or text, those
   * that have them in the name first: `[{ note, snippet }]`, where `snippet`
   * is the line of the text that has the first word, or null.
   */
  search(query, options = {}) {
    const words = foldText(String(query)).split(/\s+/).filter(Boolean);
    const notes = this.list(options);
    if (words.length === 0) return notes.map((note) => ({ note, snippet: null }));
    const found = [];
    for (const note of notes) {
      const { name, text } = this.#fold(note);
      if (!words.every((word) => name.includes(word) || text.includes(word))) continue;
      found.push({
        note,
        named: words.every((word) => name.includes(word)),
        // Folding case changes the length of a few characters; then positions cannot be trusted.
        snippet: text.length === note.text.length ? snippetOf(note.text, text, words) : null,
      });
    }
    return found
      .sort((a, b) => Number(b.named) - Number(a.named))
      .map(({ note, snippet }) => ({ note, snippet }));
  }

  #fold(note) {
    let folded = this.#folded.get(note);
    if (!folded) {
      folded = { name: foldText(nameOf(note)), text: foldText(note.text) };
      this.#folded.set(note, folded);
    }
    return folded;
  }

  /** Notes that were imported and have no title yet. */
  unnamed() {
    return [...this.#notes.values()].filter((note) => note.untitled);
  }

  /* ── changing ────────────────────────────────────────────── */

  create({ text = '', title = '', name = '', untitled = false } = {}) {
    const now = this.#now();
    const note = { id: this.#newId(), title, name, text, created: now, updated: now, pinned: false, trashed: null };
    if (untitled) note.untitled = true;
    this.#put([note]);
    return note;
  }

  /** The text of a note changed (it is being typed). */
  edit(id, text) {
    const note = this.#notes.get(id);
    if (!note || note.text === text) return;
    const { conflict: _conflict, ...rest } = note;       // once it is worked on, it is a note like any other
    this.#put([{ ...rest, text, updated: this.#now() }]);
  }

  /** The engine named the note. Not a change of the note: `updated` stays. */
  setTitle(id, title) {
    const note = this.#notes.get(id);
    if (!note || typeof title !== 'string' || (note.title === title && !note.untitled)) return;
    const { untitled: _untitled, ...rest } = note;
    this.#put([{ ...rest, title }], ['title', 'untitled']);
  }

  pin(id, pinned = true) {
    const note = this.#notes.get(id);
    if (note && Boolean(note.pinned) !== pinned) this.#put([{ ...note, pinned }], ['pinned']);
  }

  trash(id) {
    const note = this.#notes.get(id);
    if (note && !note.trashed) this.#put([{ ...note, trashed: this.#now(), keep: this.#trashDays(), pinned: false }], ['trashed', 'keep', 'pinned']);
  }

  restore(id) {
    const note = this.#notes.get(id);
    if (note?.trashed) this.#put([{ ...note, trashed: null, keep: null }], ['trashed', 'keep']);
  }

  /** Delete a note for good. */
  remove(id) {
    if (!this.#notes.has(id)) return;
    this.#forget(id);
    this.#events.emit('change', [id], 'local');
    this.#saveSoon();
  }

  emptyTrash() {
    const ids = this.trashed().map((note) => note.id);
    if (ids.length === 0) return;
    ids.forEach((id) => this.#forget(id));
    this.#events.emit('change', ids, 'local');
    this.#saveSoon();
  }

  duplicate(id) {
    const note = this.#notes.get(id);
    if (!note) return null;
    return this.create({ text: note.text, title: note.title, name: note.name });
  }

  /**
   * Take notes in from outside: `[{ text, file, id, created, updated, pinned, trashed }]`,
   * everything but `text` optional. A note whose text is here already is
   * not taken twice, so importing the same file again changes nothing.
   * Returns `{ added, unchanged }`: the new notes, and how many were here.
   */
  add(list) {
    const known = new Set([...this.#notes.values()].map((note) => note.text));
    const added = [];
    let unchanged = 0;
    for (const given of Array.isArray(list) ? list : []) {
      if (typeof given?.text !== 'string') continue;
      if (known.has(given.text)) {
        unchanged += 1;
        continue;
      }
      known.add(given.text);
      const now = this.#now();
      const trashed = moment(given.trashed);
      const free = typeof given.id === 'string' && ID.test(given.id) && !this.#notes.has(given.id)
        && !added.some((note) => note.id === given.id);
      added.push({
        id: free ? given.id : this.#newId(),
        title: '',
        name: nameFromFile(given.file),
        text: given.text,
        created: moment(given.created) ?? moment(given.updated) ?? now,
        updated: moment(given.updated) ?? now,
        pinned: given.pinned === true,
        trashed,
        ...(trashed === null ? {} : { keep: this.#trashDays() }),
        untitled: true,
      });
    }
    if (added.length > 0) this.#put(added);
    return { added, unchanged };
  }

  /* Put notes in memory, to be written: whole, or only `fields` of them. */
  #put(notes, fields = null) {
    for (const note of notes) {
      this.#notes.set(note.id, note);
      this.#mark(note.id, fields);
      this.#removed.delete(note.id);
    }
    this.#events.emit('change', notes.map((note) => note.id), 'local');
    this.#saveSoon();
  }

  #mark(id, fields) {
    // A note that is not stored yet, or is waiting to be written whole, is written whole.
    // (One whose first write is on its way is as good as stored: if that fails, it waits whole again.)
    const stored = this.#stored.has(id) || this.#flying?.put.some((record) => record.id === id);
    const whole = fields === null || !stored || this.#dirty.get(id) === null;
    this.#dirty.set(id, whole ? null : new Set([...(this.#dirty.get(id) ?? []), ...fields]));
  }

  #forget(id) {
    const note = this.#notes.get(id);
    this.#notes.delete(id);
    this.#dirty.delete(id);
    // What is stored has to be deleted there too: that, and what a write on its way is about to store.
    if (note && (this.#stored.has(id) || this.#flying?.put.some((record) => record.id === id))) this.#removed.set(id, note);
  }

  /* ── keeping ─────────────────────────────────────────────── */

  /** True while something changed here is not written yet. */
  get pending() {
    return this.#dirty.size > 0 || this.#removed.size > 0;
  }

  /** Why the last write failed, or null. */
  get failure() {
    return this.#failure;
  }

  /** Write what is pending, now. Resolves to false if it could not be written. */
  flush() {
    this.#saveSoon.cancel();
    return this.#queue(() => this.#write());
  }

  /**
   * The page is going away. What was typed and is not stored goes into the
   * journal, which is written before this returns: what waits to be written,
   * and what is being written, since a page that dies in the middle of a
   * write has written nothing. Then it is written as always, if the page
   * lives long enough for that.
   */
  park() {
    this.#saveSoon.cancel();
    const ids = new Set([...this.#dirty].filter(([, fields]) => fields === null).map(([id]) => id));
    for (const record of this.#flying?.put ?? []) ids.add(record.id);
    const typed = [...ids].map((id) => this.#notes.get(id)).filter(Boolean);
    try {
      if (typed.length > 0) {
        this.#journal?.write(typed.map(({ rev: _rev, ...note }) => ({ ...note, ...this.#bases(note.id), spare: this.#newId() })));
      }
    } catch {
      // The journal is full or switched off: the write is the only chance.
    }
    if (this.pending) this.flush().catch(() => {});
  }

  /*
   * What a note is in the store if nobody else has written it since this tab
   * read it: `bases`, the revisions it may have (as read, or as this tab is
   * writing it), and `known`, what it may say. A pin or a name on its way
   * gives it a revision of its own over whatever text is there, so that
   * revision proves nothing: there the text decides.
   */
  #bases(id) {
    const records = [this.#stored.get(id), this.#flying?.put.find((record) => record.id === id)].filter(Boolean);
    return {
      bases: records.length > 0 ? records.map((record) => record.rev ?? null) : [null],
      known: records.map((record) => digest(record.text)),
    };
  }

  /** Read the store again: for a tab that was away and may have missed what other tabs said. */
  refresh() {
    return this.#queue(async () => {
      const fresh = new Map((await this.#store.all()).map((record) => [record.id, record]));
      this.#merge(new Set([...fresh.keys(), ...this.#stored.keys()]), fresh);
    });
  }

  /** One thing at a time: a write and a read that overlap could each undo the other's bookkeeping. */
  #queue(task) {
    const run = this.#work.then(task);
    this.#work = run.catch(() => {});
    return run;
  }

  /* What is waiting to be written, as the store takes it; nothing is waiting afterwards. */
  #batch() {
    const put = [];
    const patch = [];
    const expected = new Map();
    const seen = [];                   // what this write knowingly replaces
    for (const [id, fields] of this.#dirty) {
      const note = this.#notes.get(id);
      if (!note) continue;
      const rev = this.#newRev();      // a token no other write has: a tab that knows another one knows it is behind
      if (fields === null) {
        const stored = this.#stored.get(id);
        expected.set(id, stored?.rev ?? null);
        if (stored) seen.push(stored);
        put.push({ ...note, rev });
      } else {
        patch.push({ id, rev, fields: Object.fromEntries([...fields].map((field) => [field, note[field]])) });
      }
    }
    const remove = [];
    for (const id of this.#removed.keys()) {
      const stored = this.#stored.get(id);
      if (!stored) continue;           // never stored after all, or deleted there already
      expected.set(id, stored.rev ?? null);
      remove.push(id);
    }
    const waiting = new Map(this.#dirty);
    const removed = new Map(this.#removed);
    this.#dirty.clear();
    this.#removed.clear();
    return { put, patch, remove, expected, waiting, removed, seen, kept: [] };
  }

  /* A batch was not written: it is waiting again, with what changed since. */
  #unbatch({ waiting, removed }) {
    for (const [id, fields] of waiting) {
      if (this.#notes.has(id)) this.#mark(id, fields);
    }
    for (const [id, note] of removed) {
      if (!this.#notes.has(id) && !this.#removed.has(id)) this.#removed.set(id, note);
    }
  }

  async #write() {
    while (this.pending) {
      const batch = this.#batch();
      // (A note that was deleted before it was ever stored leaves nothing to write.)
      if (batch.put.length + batch.patch.length + batch.remove.length === 0) continue;
      this.#events.emit('saving');
      let result;
      this.#flying = batch;
      try {
        const { put, patch, remove, expected } = batch;
        result = await this.#store.write({
          put, patch, remove, expected,
          replaced: (mine, stored) => this.#keep(batch, mine, stored),
          removable: (stored) => this.#removable(batch, stored),
        });
      } catch (error) {
        this.#unbatch(batch);
        this.#failure = error instanceof Error ? error : new Error(String(error));
        this.#events.emit('failed', this.#failure);
        return false;
      } finally {
        this.#flying = null;
      }
      this.#written(batch, result);
    }
    this.#failure = null;
    this.#clearJournal();
    this.#events.emit('saved');
    return true;
  }

  /*
   * Asked by the store in the middle of a write: `mine` is about to replace
   * `stored`, which is not what this tab believed was there. Text this tab
   * never saw is kept as a note of its own, by the same write.
   */
  #keep(batch, mine, stored) {
    // Deleted there and written here: it is back. And nothing is lost if what is
    // replaced says what this tab started from, or what it writes itself.
    if (!stored || typeof stored.text !== 'string' || stored.text === mine.text || stored.text === this.#stored.get(mine.id)?.text) return [];
    const copy = { ...stored, id: this.#newId(), pinned: false, trashed: null, conflict: true, rev: this.#newRev() };
    batch.kept.push({ copy, of: mine.id });
    return [copy];
  }

  /*
   * Asked by the store in the middle of a write: a note deleted here is not,
   * there, what this tab believed. It goes all the same if it says what it
   * said here, or what this tab knew was stored; text this tab never showed
   * stays.
   */
  #removable(batch, stored) {
    if (typeof stored.text !== 'string') return true;
    return stored.text === batch.removed.get(stored.id)?.text || stored.text === this.#stored.get(stored.id)?.text;
  }

  #written({ put, remove, removed, seen, kept }, { patched = [], missing = [], deleted = [], spared = [] } = {}) {
    for (const record of put) this.#stored.set(record.id, record);
    for (const id of remove) this.#stored.delete(id);
    for (const { copy } of kept) {
      this.#stored.set(copy.id, copy);
      this.#notes.set(copy.id, copy);
    }
    // A patch lies over whatever the store had: that may be more than this tab knew.
    // And a note that was not deleted after all is here again, as the store has it.
    const news = [
      ...patched.filter((record) => this.#adopt(record)).map((record) => record.id),
      ...missing.filter((id) => this.#gone(id)),
      ...spared.filter((record) => this.#adopt(record)).map((record) => record.id),
    ];
    if (news.length > 0) this.#events.emit('change', news, 'remote');
    const gone = new Set(remove);
    for (const record of spared) gone.delete(record.id);
    const ids = [...put.map((record) => record.id), ...patched.map((record) => record.id), ...kept.map(({ copy }) => copy.id), ...gone];
    if (ids.length > 0) this.#post({ type: 'changed', ids, from: this.#tab });
    this.#settle(seen, deleted);
    for (const record of spared) this.#events.emit('spared', this.#notes.get(record.id) ?? record, removed.get(record.id) ?? null);

    if (kept.length === 0) return;
    this.#events.emit('change', kept.map(({ copy }) => copy.id), 'local');
    for (const { copy, of } of kept) this.#events.emit('conflict', copy, this.#notes.get(of) ?? copy);
  }

  /*
   * This tab has written over `replaced`, and deleted `deleted`, knowing what
   * they said. If a page that closed left one of them in the journal, unsure
   * whether it was written, that is settled: it was, and what is stored now
   * comes after it. A copy that was kept of another tab's text settles that
   * text under whatever id the journal has it.
   */
  #settle(replaced, deleted = []) {
    if (replaced.length === 0 && deleted.length === 0) return;
    const dealtWith = [...replaced, ...deleted];
    const known = (entry) => dealtWith.some((record) => record.text === entry.text && (record.id === entry.id || record.conflict === true));
    try {
      this.#journal?.settle?.(known);
    } catch {
      // Left unsettled, an entry can only come back as a copy too many.
    }
  }

  #post(message) {
    try {
      this.#channel?.post(message);
    } catch {
      // A closed channel only means the other tabs hear of it when they look again.
    }
  }

  #clearJournal() {
    try {
      this.#journal?.clear();
    } catch {
      // Nothing to do: an old entry is older than what is stored, and is ignored.
    }
  }

  #heard(message) {
    if (message?.type !== 'changed' || message.from === this.#tab || !Array.isArray(message.ids)) return;
    const ids = message.ids.filter((id) => typeof id === 'string');
    this.#queue(async () => this.#merge(ids, await this.#store.get(ids))).catch(() => {});
  }

  /* Bring memory in line with what the store has for `ids` (`fresh`: id -> record). */
  #merge(ids, fresh) {
    const changed = [];
    for (const id of ids) {
      if (this.#removed.has(id)) continue;             // deleted here: that is about to be written
      const record = fresh.get(id);
      const known = this.#stored.get(id);
      if (!record) {
        if (known && this.#gone(id)) changed.push(id); // (never written: it is new here)
        continue;
      }
      if ((known && known.rev === record.rev) || typeof record.text !== 'string') continue;
      if (this.#adopt(record)) changed.push(id);
    }
    if (changed.length > 0) this.#events.emit('change', changed, 'remote');
  }

  /*
   * The store has `record`. Returns true if that changed the note in memory.
   * A note being typed in here is left alone, and so is what this tab
   * believes is stored: its write will then find the record it did not
   * expect, and the store hands that back (see #written).
   */
  #adopt(record) {
    const waiting = this.#dirty.get(record.id);        // undefined, null (typed in), or fields
    if (waiting === null) return false;
    // Deleted here: that is decided on what this tab showed, and stays so. (A pin of this
    // tab's own may come back over text that another tab wrote in the meantime.)
    if (this.#removed.has(record.id)) return false;
    this.#stored.set(record.id, record);
    const mine = this.#notes.get(record.id);
    let next = record;
    if (waiting && mine) {
      // Fields changed here and not written yet stay as they are here.
      next = { ...record };
      for (const field of waiting) {
        if (mine[field] === undefined) delete next[field];
        else next[field] = mine[field];
      }
    }
    this.#notes.set(record.id, next);
    return !mine || !sameNote(mine, next);
  }

  /* The store has no such note (any more). Returns true if that took it out of memory. */
  #gone(id) {
    this.#stored.delete(id);
    if (this.#dirty.get(id) === null) return false;    // typed in here: the next write brings it back
    this.#dirty.delete(id);
    return this.#notes.delete(id);
  }

  /**
   * Listen: 'change' (ids, 'local' | 'remote'), 'saving', 'saved',
   * 'failed' (error), 'conflict' (the copy that was kept, the note it is a copy of),
   * 'spared' (a note that was not deleted because another tab had written in it,
   * and the note as it was here when it was deleted).
   */
  on(type, handler) {
    return this.#events.on(type, handler);
  }

  close() {
    this.#saveSoon.cancel();
    this.#stopListening();
    this.#store.close();
  }
}

/** The channel the tabs of one browser share, or null where there is none. */
export function tabChannel(name = 'lemma-notes') {
  if (typeof BroadcastChannel !== 'function') return null;
  const channel = new BroadcastChannel(name);
  return {
    post: (message) => channel.postMessage(message),
    listen(handler) {
      const listener = (event) => handler(event.data);
      channel.addEventListener('message', listener);
      return () => channel.removeEventListener('message', listener);
    },
    close: () => channel.close(),
  };
}

/**
 * A journal in localStorage, which is written before the call returns and is
 * shared by the tabs. Every tab writes under a key of its own, and reads
 * them all.
 */
export function storageJournal(storage, prefix = 'lemma.unsaved.') {
  if (!storage) return null;
  const key = prefix + uid();
  let found = new Map();       // key -> what was read from it: { raw, entries }
  const keys = () => {
    const names = [];
    for (let index = 0; index < storage.length; index += 1) {
      const name = storage.key(index);
      if (name?.startsWith(prefix)) names.push(name);
    }
    return names;
  };
  const parse = (raw) => {
    try {
      const entries = JSON.parse(raw || '[]');
      return Array.isArray(entries) ? entries : [];
    } catch {
      return [];             // an entry that cannot be read is no entry
    }
  };
  return {
    read() {
      const entries = [];
      found = new Map();
      for (const name of keys()) {
        const raw = storage.getItem(name);
        const list = parse(raw);
        found.set(name, { raw, entries: new Set(list.map((entry) => JSON.stringify(entry))) });
        entries.push(...list);
      }
      return entries;
    },
    write(notes) {
      storage.setItem(key, JSON.stringify(notes));
    },
    /**
     * Forget this tab's entries and the ones read at the start: they are
     * stored now. What a tab has written since under one of those keys stays.
     */
    clear() {
      storage.removeItem(key);
      for (const [name, was] of found) {
        const raw = storage.getItem(name);
        if (raw === null) continue;
        if (raw === was.raw) {
          storage.removeItem(name);
          continue;
        }
        // The key was written again, or some of its entries were settled meanwhile.
        const entries = parse(raw);
        const left = entries.filter((entry) => !was.entries.has(JSON.stringify(entry)));
        if (left.length === 0) storage.removeItem(name);
        else if (left.length < entries.length) storage.setItem(name, JSON.stringify(left));
      }
      found = new Map();
    },
    /** Forget the entries, of any tab, that `settled(entry)` says are stored. */
    settle(settled) {
      for (const name of keys()) {
        const entries = parse(storage.getItem(name));
        const left = entries.filter((entry) => !settled(entry));
        if (left.length === entries.length) continue;
        if (left.length === 0) storage.removeItem(name);
        else storage.setItem(name, JSON.stringify(left));
      }
    },
  };
}
