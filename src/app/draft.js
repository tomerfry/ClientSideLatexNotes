/* The single draft that Lemma kept in localStorage before it had a library
 * of notes. It is read once, to become the first note, and then dropped. */

const KEY = 'lemma.draft';

export function loadDraft(storage = globalThis.localStorage) {
  try {
    const stored = JSON.parse(storage.getItem(KEY) || 'null');
    return stored && typeof stored.text === 'string' ? stored : null;
  } catch {
    return null;
  }
}

export function dropDraft(storage = globalThis.localStorage) {
  try {
    storage.removeItem(KEY);
  } catch {
    // Storage is switched off: there is nothing to drop.
  }
}
