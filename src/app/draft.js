/* The note being written, kept in localStorage so a reload loses nothing.
 * (A single draft for now; the notes library replaces this.) */

const KEY = 'lemma.draft';

export function loadDraft(storage = globalThis.localStorage) {
  try {
    const stored = JSON.parse(storage.getItem(KEY) || 'null');
    return stored && typeof stored.text === 'string' ? stored : null;
  } catch {
    return null;
  }
}

/** Returns false when the browser refused to store it (full, or storage disabled). */
export function saveDraft(text, storage = globalThis.localStorage) {
  try {
    storage.setItem(KEY, JSON.stringify({ text, savedAt: Date.now() }));
    return true;
  } catch {
    return false;
  }
}
