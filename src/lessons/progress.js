/* What a person has done in the lessons, kept in the browser.
 *
 *   done     the lessons that were solved: when, whether the answer had been
 *            looked at first, and whether everything asked beyond the lesson
 *            was done as well
 *   drafts   what was last written in each lesson, to come back to
 *   seen     the drafts that were written after a look at the answer: a
 *            lesson that opens again with such a text is not solved alone by it
 *   last     the lesson that was open last
 *
 * A lesson stays solved whatever is written in it afterwards: it records
 * what was once done, not what the text is now.
 *
 * Two tabs may be in the lessons at once. What is stored is read again before
 * it is written, and only what this tab changed is put over it: a lesson
 * solved in the other tab stays solved, and its draft stays as it left it.
 *
 * Where the browser stores nothing (its storage is closed to the page, or
 * full), what was done is known here until the tab closes: nothing that is
 * only here is given up for what is stored.
 */

export const PROGRESS_KEY = 'lemma.lessons';
/* A draft longer than this is not kept: a lesson is solved in a few lines. */
export const MAX_DRAFT = 20_000;
const MAX_LESSONS = 500;
const ID = /^[a-z][a-z0-9-]{0,63}$/;

/* A table by the name of a lesson. A lesson may be called what an object has of its own
 * ("constructor"): the table has nothing but what was put in it. */
const table = (from = null) => Object.assign(Object.create(null), from);
const empty = () => ({ done: table(), drafts: table(), seen: table(), last: null });
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/* The rows of a stored table that are what they should be, and no more of them than there can
 * be lessons: what is no row does not take the place of one that is. */
function rows(value, good) {
  const found = [];
  for (const [id, entry] of record(value) ? Object.entries(value) : []) {
    if (ID.test(id) && good(entry) && found.push([id, entry]) >= MAX_LESSONS) break;
  }
  return found;
}

/* What is stored, as far as it can be read: whatever is not as it should be is left out. */
function read(storage, key) {
  const state = empty();
  let kept;
  try {
    kept = JSON.parse(storage?.getItem(key) ?? 'null');
  } catch {
    return state;
  }
  if (!record(kept)) return state;
  for (const [id, entry] of rows(kept.done, record)) {
    state.done[id] = { at: Number.isFinite(entry.at) ? entry.at : 0, helped: entry.helped === true, starred: entry.starred === true };
  }
  for (const [id, text] of rows(kept.drafts, (text) => typeof text === 'string' && text.length <= MAX_DRAFT)) state.drafts[id] = text;
  for (const [id] of rows(kept.seen, (value) => value === true)) {
    if (Object.hasOwn(state.drafts, id)) state.seen[id] = true;
  }
  if (typeof kept.last === 'string' && ID.test(kept.last)) state.last = kept.last;
  return state;
}

/* Solved twice: as early as it first was, without help if it once was, with the rest if it once was. */
const both = (a, b) => ({ at: Math.min(a.at, b.at), helped: a.helped && b.helped, starred: a.starred || b.starred });

/**
 * `storage`: the browser's (or none: then it lasts for the visit). `now()`
 * gives the time, for the tests.
 */
export function createProgress({ storage = null, key = PROGRESS_KEY, now = () => Date.now() } = {}) {
  let state = read(storage, key);
  const touched = new Set();        // the drafts this tab wrote or dropped since it last stored what it knows
  let unstored = false;             // the last time, it could not be stored: what is here is all there is of it
  let forgetting = false;           // everything was forgotten, and that is not stored yet
  const listeners = new Set();
  const announce = (why) => {
    for (const listener of [...listeners]) listener(why);
  };

  /* Put what this tab knows over what is stored now. Returns false if it could not be stored:
   * then nothing here is changed for it, and it is tried again with the next thing to store. */
  const write = () => {
    if (!storage) return false;     // nothing is stored anywhere: what is known is what is here
    const kept = forgetting ? empty() : read(storage, key);
    for (const [id, entry] of Object.entries(kept.done)) state.done[id] = state.done[id] ? both(state.done[id], entry) : entry;
    const drafts = table(kept.drafts);
    const seen = table(kept.seen);
    for (const id of touched) {
      for (const [mine, theirs] of [[state.drafts, drafts], [state.seen, seen]]) {
        if (Object.hasOwn(mine, id)) theirs[id] = mine[id];
        else delete theirs[id];
      }
    }
    try {
      storage.setItem(key, JSON.stringify({ ...state, drafts, seen }));
    } catch {
      unstored = true;              // full, or closed to this page
      return false;
    }
    state.drafts = drafts;
    state.seen = seen;
    touched.clear();
    unstored = false;
    forgetting = false;
    return true;
  };

  const drop = (id) => {
    if (!Object.hasOwn(state.drafts, id)) return;
    delete state.drafts[id];
    delete state.seen[id];
    touched.add(id);
    write();
  };

  return {
    /** `{ at, helped, starred }` for a lesson that was solved, else null. */
    get: (id) => state.done[id] ?? null,

    isDone: (id) => Object.hasOwn(state.done, id),

    /** How many of these lessons are solved. */
    count: (ids) => ids.filter((id) => Object.hasOwn(state.done, id)).length,

    /**
     * A lesson was solved. `helped`: its answer had been shown. `starred`: what
     * it asks beyond the lesson was done too. Returns true if that is news.
     */
    solve(id, { helped = false, starred = false } = {}) {
      if (!ID.test(id)) return false;
      const before = state.done[id];
      const after = before ? both(before, { at: before.at, helped, starred }) : { at: now(), helped, starred };
      if (before && before.helped === after.helped && before.starred === after.starred) return false;
      state.done[id] = after;
      write();
      announce('solved');
      return true;
    },

    /** What was last written in a lesson (null if nothing is kept). */
    draft: (id) => state.drafts[id] ?? null,

    /** Whether what is kept of a lesson was written after a look at its answer. */
    sawAnswer: (id) => Object.hasOwn(state.seen, id),

    /**
     * Keep what is written in a lesson; `helped` says that its answer had been
     * looked at. Returns false for what is not kept: it is too long. What was
     * kept of the lesson before goes then as well: an older text is not what
     * was written last.
     */
    keep(id, text, { helped = false } = {}) {
      if (!ID.test(id) || typeof text !== 'string') return false;
      if (text.length > MAX_DRAFT) {
        drop(id);
        return false;
      }
      const aided = helped === true;
      if (state.drafts[id] === text && Object.hasOwn(state.seen, id) === aided) return true;
      state.drafts[id] = text;
      if (aided) state.seen[id] = true;
      else delete state.seen[id];
      touched.add(id);
      write();
      return true;
    },

    /** Forget what was written in a lesson: it begins as it came. */
    drop,

    get last() {
      return state.last;
    },

    set last(id) {
      if (id !== null && !ID.test(id)) return;
      if (state.last === id) return;
      state.last = id;
      write();
    },

    /** Forget everything: no lesson is solved, nothing is written in any. */
    reset() {
      state = empty();
      touched.clear();
      forgetting = true;
      write();
      announce('forgotten');
    },

    /**
     * Another tab may have written: take what is stored now. Not where nothing
     * is stored; and what could not be stored is not given up for what is: it
     * is put there now, if it can be.
     */
    reload() {
      if (!storage) return;
      if (unstored) write();
      else {
        state = read(storage, key);
        touched.clear();
      }
      announce('read');
    },

    /**
     * Call `listener(why)` when what is kept may have changed: a lesson was
     * 'solved' here, everything was 'forgotten' here, or what is stored was
     * 'read' again. Returns its remover.
     */
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
