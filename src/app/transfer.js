/* Notes in and out of the browser: LaTeX files, and all notes as one archive.
 *
 * A LaTeX file is read and written here. An archive is packed and unpacked
 * by the engine (python/texnotes/archive.py), and the engine also names the
 * notes that come in, because a note is called what its text says.
 */

import { NOTE_SUFFIX, dateStamp, download, fileStem, pickFiles, readFiles } from '../notes/files.js';
import { nameOf } from '../notes/library.js';
import { documentOptions, wellFormed } from './compiler.js';
import { isSettingsFile } from './settings-view.js';

const NAMED_AT_ONCE = 24;            // notes named per request to the engine...
const NAMED_CHARS = 300_000;         // ...and no more text than this (but always one note)
const NAMED_IN_REPORT = 3;

const count = (number, word) => `${number} ${word}${number === 1 ? '' : 's'}`;
const firstLine = (error) => String(error?.message ?? error).split('\n')[0];

/** What an import did, in a sentence or two. */
export function importReport(added, unchanged, skipped) {
  const parts = [];
  if (added > 0) parts.push(`${count(added, 'note')} imported.`);
  if (unchanged > 0) parts.push(added > 0 ? `${unchanged} more ${unchanged === 1 ? 'was' : 'were'} here already.` : `${unchanged === 1 ? 'That note is' : `Those ${unchanged} notes are`} here already.`);
  if (skipped.length > 0) {
    const named = skipped.slice(0, NAMED_IN_REPORT).map(({ file, reason }) => `${file} (${reason})`).join(', ');
    const rest = skipped.length - NAMED_IN_REPORT;
    parts.push(`Left out: ${named}${rest > 0 ? `, and ${rest} more` : ''}.`);
  }
  if (parts.length === 0) parts.push('There was nothing to import.');
  return parts.join(' ');
}

/**
 * `open(id)` shows a note; `current()` is the id of the one that is open (the
 * preview names that one already).
 */
export function createTransfer({ library, engine, settings, toasts, open, current }) {
  const unpack = async (bytes) => JSON.parse(await engine.call('unpack_notes', [bytes], { priority: 1 }));

  /* Imported notes are called by their file names until the engine has read them. */
  let naming = false;
  async function nameNotes() {
    if (naming || !engine.ready) return;
    naming = true;
    try {
      for (;;) {
        const waiting = library.unnamed().filter((note) => note.id !== current());
        if (waiting.length === 0 || !engine.ready) break;
        const batch = [];
        let chars = 0;
        for (const note of waiting) {
          if (batch.length > 0 && (batch.length >= NAMED_AT_ONCE || chars + note.text.length > NAMED_CHARS)) break;
          batch.push(note);
          chars += note.text.length;
        }
        let titles = [];
        try {
          titles = JSON.parse(await engine.call(
            'note_titles',
            [JSON.stringify(batch.map((note) => wellFormed(note.text))), JSON.stringify(documentOptions(settings))],
            { priority: -5 },
          ));
        } catch {
          // The engine gave up on one of them. They keep their file names; asking again would only stall it again.
        }
        for (const [index, note] of batch.entries()) {
          const now = library.get(note.id);
          if (now?.untitled) library.setTitle(note.id, now.text === note.text && typeof titles[index] === 'string' ? titles[index] : now.title);
        }
      }
    } finally {
      naming = false;
    }
  }

  async function importFiles(files) {
    const chosen = files ?? await pickFiles();
    if (chosen.length === 0) return;
    // Reading can take a while (an archive is unpacked by the engine), and the person may go on writing.
    const openThen = current();
    const noteThen = library.get(openThen);
    const read = await readFiles(chosen, unpack);
    // A file of settings is text too, but it is not a note: it is taken in where the settings are.
    const notes = read.notes.filter((note) => !isSettingsFile(note.text));
    const skipped = [
      ...read.skipped,
      ...read.notes.filter((note) => isSettingsFile(note.text)).map((note) => ({ file: note.file, reason: 'a file of settings: import it in the settings' })),
    ];
    const { added, unchanged } = library.add(notes);
    const first = added.find((note) => !note.trashed);
    // What came in is shown, unless that would take the person away from what they have done since.
    const waiting = current() === openThen && library.get(openThen) === noteThen;
    toasts.show(importReport(added.length, unchanged, skipped), {
      tone: added.length === 0 && skipped.length > 0 ? 'error' : 'ok',
      duration: skipped.length > 0 ? 14_000 : 7000,
      action: first && !waiting ? { label: 'Show', run: () => open(first.id) } : null,
    });
    if (first && waiting) open(first.id);
    if (added.length > 0) globalThis.navigator?.storage?.persist?.().catch(() => {});      // ask the browser not to clear them
    nameNotes();
  }

  function downloadNote(id) {
    const note = library.get(id);
    if (note) download(`${fileStem(nameOf(note))}${NOTE_SUFFIX}`, note.text);
  }

  async function exportAll() {
    const notes = [...library.list({ sort: 'title' }), ...library.trashed()].map((note) => ({
      id: note.id,
      title: wellFormed(nameOf(note)),
      text: wellFormed(note.text),
      created: note.created,
      updated: note.updated,
      pinned: Boolean(note.pinned),
      trashed: note.trashed ?? null,
    }));
    try {
      const bytes = await engine.call('pack_notes', [JSON.stringify(notes), Date.now()], { priority: 1 });
      download(`lemma-notes-${dateStamp()}.zip`, bytes, 'application/zip');
      toasts.show(`${count(notes.length, 'note')} packed into one file. Importing that file brings them back.`, { tone: 'ok' });
    } catch (error) {
      toasts.show(`The notes could not be packed: ${firstLine(error)}`, { tone: 'error', duration: 14_000 });
    }
  }

  return { importFiles, downloadNote, exportAll, nameNotes };
}
