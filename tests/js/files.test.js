import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { dateStamp, decodeText, fileStem, isArchive, readFiles } from '../../src/notes/files.js';
import { ROOT } from './_engine.js';

const NAMES = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/filenames.json'), 'utf8'));
const bytes = (text) => new TextEncoder().encode(text);
const file = (name, content, extra = {}) => ({
  name,
  type: extra.type ?? '',
  size: extra.size ?? content.length,
  lastModified: extra.lastModified ?? 0,
  arrayBuffer: async () => (content instanceof Uint8Array ? content : bytes(content)).buffer,
});

test('a note is named as a file the way the engine names it', () => {
  assert.ok(NAMES.cases.length > 15);
  for (const { title, stem } of NAMES.cases) assert.equal(fileStem(title), stem, JSON.stringify(title));
  assert.equal(fileStem(undefined), 'Untitled note');
  assert.equal(fileStem(42), '42');
});

test('text is read in the encodings files come in', () => {
  assert.equal(decodeText(bytes('plain \u03c0 \u{1f600}')), 'plain \u03c0 \u{1f600}');
  assert.equal(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69])), 'hi', 'a byte order mark is not text');
  assert.equal(decodeText(bytes('a\r\nb\rc\nd')), 'a\nb\nc\nd');
  // (Only bytes that Latin-1 and Windows-1252 agree on: Node reads the others as Latin-1, browsers do not.)
  assert.equal(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x20, 0xfc])), 'caf\u00e9 \u00fc', 'a one-byte encoding, where it is not UTF-8');
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0x00, 0xe9, 0x00])), 'h\u00e9');
  assert.equal(decodeText(new Uint8Array([0xfe, 0xff, 0x00, 0x68, 0x00, 0xe9])), 'h\u00e9');
  assert.equal(decodeText(new Uint8Array(0)), '');
  assert.equal(decodeText(new ArrayBuffer(0)), '');
  assert.equal(decodeText(new Uint8Array([0x00, 0x01, 0x02])), null);
  assert.equal(decodeText(bytes('nul \u0000 inside')), null);
  assert.equal(decodeText(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])), null, 'a picture');
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x00])), null, 'half a character');
});

test('an archive is known by its name or its type', () => {
  assert.equal(isArchive({ name: 'notes.ZIP', type: '' }), true);
  assert.equal(isArchive({ name: 'download', type: 'application/zip' }), true);
  assert.equal(isArchive({ name: 'download', type: 'application/x-zip-compressed' }), true);
  assert.equal(isArchive({ name: 'zip.tex', type: 'text/plain' }), false);
});

test('files are read into notes, and what is left out is named', async () => {
  const calls = [];
  const unpack = async (data) => {
    calls.push(data.length);
    if (data.length === 3) return { error: 'not-zip', message: 'This file is not a zip archive.', notes: [], skipped: [], left: 0 };
    return {
      notes: [{ file: 'notes/In.tex', text: 'from the archive', id: 'old', updated: 5 }],
      skipped: [{ file: 'fig.png', reason: 'not a LaTeX file' }],
      left: 4,
    };
  };
  const { notes, skipped } = await readFiles([
    file('one.tex', 'first\r\nnote', { lastModified: 1234 }),
    file('picture.tex', new Uint8Array([0, 1, 2])),
    file('huge.tex', 'x', { size: 5_000_000 }),
    file('backup.zip', new Uint8Array(10)),
    file('broken.zip', new Uint8Array(3)),
    file('huge.zip', new Uint8Array(1), { size: 200_000_000 }),
    { name: 'unreadable.tex', type: '', size: 1, arrayBuffer: async () => { throw new Error('gone'); } },
    file('plain', 'no suffix, but text'),
  ], unpack);
  assert.deepEqual(notes, [
    { text: 'first\nnote', file: 'one.tex', updated: 1234 },
    { file: 'notes/In.tex', text: 'from the archive', id: 'old', updated: 5 },
    { text: 'no suffix, but text', file: 'plain', updated: undefined },
  ]);
  assert.deepEqual(skipped, [
    { file: 'picture.tex', reason: 'not text' },
    { file: 'huge.tex', reason: 'too large' },
    { file: 'backup.zip: fig.png', reason: 'not a LaTeX file' },
    { file: 'backup.zip', reason: '3 more files were left out' },
    { file: 'broken.zip', reason: 'This file is not a zip archive.' },
    { file: 'huge.zip', reason: 'the archive is too large' },
    { file: 'unreadable.tex', reason: 'cannot be read (gone)' },
  ]);
  assert.deepEqual(calls, [10, 3], 'an archive that is too large is not even opened');
});

test('a date for a file name', () => {
  // The day on the person's own calendar, whatever the hour is in Greenwich.
  assert.equal(dateStamp(new Date(2026, 11, 29, 23, 59).getTime()), '2026-12-29');
  assert.equal(dateStamp(new Date(2027, 0, 1, 0, 1).getTime()), '2027-01-01');
  assert.match(dateStamp(), /^\d{4}-\d\d-\d\d$/);
});
