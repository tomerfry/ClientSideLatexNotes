/* Notes as files: what to call them, how to read them, and how to hand one
 * to the browser to save.
 *
 * A single LaTeX file is read here. An archive is unpacked by the engine
 * (python/texnotes/archive.py), which also names the files it packs: by the
 * same rule as fileStem() below, and tests/fixtures/filenames.json holds the
 * two to it.
 */

export const NOTE_SUFFIX = '.tex';
export const MAX_NOTE_BYTES = 4_000_000;            // as archive.MAX_NOTE_BYTES
export const MAX_ARCHIVE_BYTES = 96_000_000;        // as archive.MAX_ARCHIVE_BYTES
export const ACCEPTED = '.tex,.ltx,.latex,.txt,.zip,text/plain,application/zip';

const MAX_STEM = 80;
const UNSAFE = /[<>:"/\\|?*\u0000-\u001f\u007f]+/g;
// Spelled out, because JavaScript and Python do not agree on what \s is.
const SPACES = /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+/g;
// Marks that turn the direction of what follows: in a file's name they can make it read as another name.
const TURNS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g;
const DEVICES = new Set(['con', 'prn', 'aux', 'nul', ...'123456789'].flatMap((name) => (name.length === 1 ? [`com${name}`, `lpt${name}`] : [name])));
const ENDS = /^[ .]+|[ .]+$/g;

/** A file name (without its suffix) for a note called `title`, valid on every system. */
export function fileStem(title) {
  let stem = String(title ?? '').replace(TURNS, '').replace(UNSAFE, ' ').replace(SPACES, ' ').replace(ENDS, '');
  stem = Array.from(stem).slice(0, MAX_STEM).join('').replace(/[ .]+$/, '');     // counted in characters, as Python counts
  if (!stem) return 'Untitled note';
  if (DEVICES.has(stem.toLowerCase())) return `${stem} (note)`;                   // Windows keeps these names for itself
  return stem;
}

export const isArchive = (file) => /\.zip$/i.test(file.name) || /^application\/(?:zip|x-zip-compressed)$/.test(file.type);

/** The text in the bytes of a file, or null if they do not hold text. */
export function decodeText(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text;
  try {
    if (view.length >= 2 && view[0] === 0xff && view[1] === 0xfe) text = new TextDecoder('utf-16le', { fatal: true }).decode(view);
    else if (view.length >= 2 && view[0] === 0xfe && view[1] === 0xff) text = new TextDecoder('utf-16be', { fatal: true }).decode(view);
    else text = new TextDecoder('utf-8', { fatal: true }).decode(view);
  } catch {
    // Not Unicode. Text from before it became the rule is in a one-byte encoding; anything with a zero byte is not text.
    if (view.includes(0) || (view[0] === 0xff && view[1] === 0xfe) || (view[0] === 0xfe && view[1] === 0xff)) return null;
    text = new TextDecoder('windows-1252').decode(view);
  }
  if (text.includes('\u0000')) return null;
  return text.replace(/\r\n?/g, '\n');
}

/**
 * Read files that were picked or dropped. `unpack(bytes)` opens an archive
 * and answers as archive.unpack does. Returns `{ notes, skipped }`: notes as
 * Library.add() takes them, and `{ file, reason }` for what was left out.
 */
export async function readFiles(files, unpack) {
  const notes = [];
  const skipped = [];
  for (const file of files) {
    const skip = (reason, name = file.name) => skipped.push({ file: name, reason });
    try {
      if (isArchive(file)) {
        if (file.size > MAX_ARCHIVE_BYTES) {
          skip('the archive is too large');
          continue;
        }
        const answer = await unpack(new Uint8Array(await file.arrayBuffer()));
        if (answer.error) {
          skip(answer.message || 'cannot be read');
          continue;
        }
        notes.push(...answer.notes);
        for (const entry of answer.skipped) skip(entry.reason, `${file.name}: ${entry.file}`);
        const unnamed = answer.left - answer.skipped.length;
        if (unnamed > 0) skip(`${unnamed} more files were left out`);
      } else if (file.size > MAX_NOTE_BYTES) {
        skip('too large');
      } else {
        const text = decodeText(new Uint8Array(await file.arrayBuffer()));
        if (text === null) skip('not text');
        else notes.push({ text, file: file.name, updated: file.lastModified || undefined });
      }
    } catch (error) {
      skip(`cannot be read (${error?.message || 'unknown reason'})`);
    }
  }
  return { notes, skipped };
}

/** Hand `data` (text or bytes) to the browser as a file to save. */
export function download(name, data, type = 'application/x-tex') {
  const blob = new Blob([data], { type: typeof data === 'string' ? `${type};charset=utf-8` : type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  // The download reads the blob after this returns: give it time before letting go of it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Ask for files. Resolves to the files chosen (none, if the dialog is cancelled). */
export function pickFiles({ accept = ACCEPTED, multiple = true } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.hidden = true;
    const done = () => {
      resolve([...(input.files ?? [])]);
      input.remove();
    };
    input.addEventListener('change', done, { once: true });
    input.addEventListener('cancel', done, { once: true });
    document.body.append(input);
    input.click();
  });
}

/** The day, as the person's own calendar has it, for a file name: 2026-12-29. */
export function dateStamp(time = Date.now()) {
  const date = new Date(time);
  const two = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
