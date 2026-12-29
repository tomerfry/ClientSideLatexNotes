/* The parts of the preview that need no DOM: deciding which rendered blocks
 * can be kept when a note is recompiled, and finding a place in the source
 * from a place in the rendered note (and back). */

/**
 * Match the blocks of a new compilation to the blocks already on screen.
 * Both arguments are lists of keys (two blocks with the same key look the
 * same). Returns, for each new block, the index of the old block to reuse,
 * or -1 if it has to be built. Every old index is used at most once.
 *
 * Typing changes one block: everything before and after it matches by
 * position. What is left in the middle is matched by key, so blocks that only
 * moved (a paragraph was inserted above them) are kept as well.
 */
export function planUpdate(oldKeys, newKeys) {
  const reuse = new Array(newKeys.length).fill(-1);
  const shortest = Math.min(oldKeys.length, newKeys.length);
  let start = 0;
  while (start < shortest && oldKeys[start] === newKeys[start]) {
    reuse[start] = start;
    start += 1;
  }
  let oldEnd = oldKeys.length;
  let newEnd = newKeys.length;
  while (oldEnd > start && newEnd > start && oldKeys[oldEnd - 1] === newKeys[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
    reuse[newEnd] = oldEnd;
  }
  if (start === oldEnd || start === newEnd) return reuse;

  const pool = new Map();
  for (let i = start; i < oldEnd; i += 1) {
    const list = pool.get(oldKeys[i]);
    if (list) list.push(i);
    else pool.set(oldKeys[i], [i]);
  }
  const taken = new Map();
  for (let j = start; j < newEnd; j += 1) {
    const list = pool.get(newKeys[j]);
    if (!list) continue;
    const next = taken.get(newKeys[j]) || 0;
    if (next < list.length) {
      reuse[j] = list[next];
      taken.set(newKeys[j], next + 1);
    }
  }
  return reuse;
}

/**
 * Index of the block a source position belongs to: the last block that starts
 * at or before it (text between two blocks counts for the one above).
 * Returns -1 for an empty list.
 */
export function blockIndexAt(blocks, pos) {
  let low = 0;
  let high = blocks.length - 1;
  if (high < 0) return -1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (blocks[middle].from <= pos) low = middle;
    else high = middle - 1;
  }
  // Blocks made from the whole note (the footnote list) have no extent: skip back over them.
  while (low > 0 && blocks[low].from === blocks[low].to && blocks[low].from > pos - 1 && blocks[low - 1].to >= pos) low -= 1;
  return low;
}

const WORD = /[\p{L}\p{N}]{2,}/gu;

/**
 * Where in `source` (between `from` and `to`) the word a reader clicked on
 * was written. `ratio` (0..1) says how far into the rendered block the word
 * is: of several occurrences, the one nearest to that point wins. Returns an
 * offset into `source`, or -1 if the word is not there as typed.
 */
export function locateWord(source, from, to, word, ratio) {
  if (!word || word.length < 2) return -1;
  const slice = source.slice(from, to);
  const target = Math.max(0, Math.min(1, ratio)) * slice.length;
  let best = -1;
  let bestDistance = Infinity;
  for (let at = slice.indexOf(word); at >= 0; at = slice.indexOf(word, at + 1)) {
    const distance = Math.abs(at - target);
    if (distance < bestDistance) {
      best = at;
      bestDistance = distance;
    }
  }
  return best < 0 ? -1 : from + best;
}

/** The word around `offset` in `text`, or '' if there is none. */
export function wordAt(text, offset) {
  WORD.lastIndex = 0;
  for (let match = WORD.exec(text); match; match = WORD.exec(text)) {
    if (match.index > offset) break;
    if (offset <= match.index + match[0].length) return match[0];
  }
  return '';
}

/** Split a string of `\def...` definitions into single definitions. */
export function splitDefinitions(source) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\\') {
      if (depth === 0 && i > start && source.startsWith('\\def', i) && !/[a-zA-Z]/.test(source[i + 4] || '')) {
        out.push(source.slice(start, i));
        start = i;
      }
      i += 1;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
    }
  }
  if (start < source.length) out.push(source.slice(start));
  return out.map((definition) => definition.trim()).filter(Boolean);
}

const ENGINE_TAG = /\n\\tag\{[^{}]*\}$/;       // the number the engine appends to a numbered formula
const CLOSER = /^\s*(?:\$\$|\$|\\\)|\\\]|\\end\{[^{}]*\})/;
const NEARBY = 160;                             // how far past its opener a formula's text may start

/**
 * Where a formula's source sits in the note, as { from, to, content }.
 * `start` is where its opening delimiter (or \begin) is. `content` is the
 * offset of the TeX that was typeset, when that appears in the note as it was
 * given to the math renderer, so that a position inside the formula can be
 * pointed at; -1 when the engine rewrote it (multi-line environments,
 * formulas with references in them), and the range is then its first line.
 */
export function formulaRange(source, start, tex) {
  const body = (tex || '').replace(ENGINE_TAG, '');
  const content = body ? source.indexOf(body, start) : -1;
  if (content >= 0 && content - start <= NEARBY) {
    const end = content + body.length;
    const closer = CLOSER.exec(source.slice(end, end + NEARBY));
    return { from: start, to: end + (closer ? closer[0].length : 0), content };
  }
  let end = source.indexOf('\n', start);
  if (end < 0) end = source.length;
  return { from: start, to: Math.max(start + 1, end), content: -1 };
}
