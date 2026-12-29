/* Finding a thing by a few of its letters.
 *
 * "nn" finds "New note", "prt" finds "Print", "note new" finds "New note":
 * every word that was typed has to be in the text, its letters in order, and
 * a text scores higher the more the letters fall on the beginnings of its
 * words and the more of them stand together. A word that stands in the text
 * in one piece is worth more than the same letters picked from two words, and
 * most where it is a whole word of the text: "set" is "Settings" before it is
 * "Select the line". What is found says where, so the letters can be shown.
 *
 * Letters are compared as a person reads them: small and capital alike, and
 * with or without the marks that sit on them, so "cafe" finds "café" however
 * that é is written, "istanbul" finds "İstanbul", and "οδος" finds "ΟΔΟΣ".
 * What is shown as found is whole signs, as a person sees them: an accent
 * with the letter under it, a sign that takes two units of the text (🎂) as
 * the one sign it is, and a flag or a family, which are several signs put
 * together, as the one picture they are.
 *
 * No letter of the text is found twice: "note note" wants a text that says it
 * twice. And what is found says how: `whole` where every word that was typed
 * stands in the text in one piece, which is a surer find than scattered
 * letters, and lets a list put it before finds of another kind.
 *
 * No part of this knows what is being searched: the palette uses it for
 * commands, notes, headings, themes and settings alike.
 */

const START = 8;          // a letter that begins a word of the text
const TOGETHER = 6;       // a letter right after the one before it
const FIRST = 4;          // the first letter of the text, on top of START
const APART = 1;          // what a gap costs, however wide
const PIECE = 3;          // each letter after the first of a word that stands in the text in one piece
const WORD = 4;           // such a piece that is a whole word of the text
const LATE = 0.02;        // what each letter before the first match costs
const LONG = 0.01;        // what each letter of the text costs: of two that match alike, the shorter

const SEPARATOR = /[\s\-_.,:;/\\()[\]{}'"\u201c\u201d\u2018\u2019\u2026]/;
const PLAIN = /^[\x20-\x7e]*$/;
const MARK = /\p{M}/u;
const MARKS = /\p{M}+/gu;

/* What a letter is compared by: small, and without the marks that sit on it. Greek writes its s
   in another way at the end of a word, which a letter that is looked at alone cannot know. */
function fold(sign) {
  const bare = sign.toLowerCase().normalize('NFD').replace(MARKS, '').normalize('NFC').replace(/\u03c2/g, '\u03c3');
  return bare === '' ? sign : bare;
}

const SEEN = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/**
 * The signs of a text as a person sees them, each with all that belongs to it. The browser
 * knows them (`Intl.Segmenter`). Where it does not, a mark belongs to the letter before it and
 * two units that are one sign are one, which is right for letters and wrong for a flag.
 */
export function signsOf(text, seen = SEEN) {
  if (seen) return Array.from(seen.segment(text), (part) => part.segment);
  const signs = [];
  for (const sign of text) {
    if (signs.length > 0 && MARK.test(sign)) signs[signs.length - 1] += sign;
    else signs.push(sign);
  }
  return signs;
}

/*
 * A text as the signs a person sees: `signs[k]` is the k-th as it is written, `folded[k]`
 * what it is compared by, `at[k]` where it begins in the text and at[length] where the text
 * ends. (A text in plain Latin letters is its own list of signs, and `at` is not needed.)
 */
function lettersOf(text) {
  if (PLAIN.test(text)) return { signs: text, folded: text.toLowerCase(), at: null };
  const signs = signsOf(text);
  const folded = signs.map(fold);
  const at = [];
  let pos = 0;
  for (const sign of signs) {
    at.push(pos);
    pos += sign.length;
  }
  at.push(pos);
  return { signs, folded, at };
}

/* Whether the letter at `index` begins a word: after a separator, or a capital after a small letter. */
function startsWord(signs, index) {
  if (index === 0) return true;
  const before = signs[index - 1];
  if (SEPARATOR.test(before)) return true;
  const here = signs[index];
  return here !== here.toLowerCase() && before === before.toLowerCase() && before !== before.toUpperCase();
}

/* What the letter at `index` is worth by where it stands. */
const worth = (signs, index) => 1 + (startsWord(signs, index) ? START : 0) + (index === 0 ? FIRST : 0);

/* The best place where `needle` stands in the text in one piece, of letters not `used` yet (null if there is none). */
function piece(needle, { signs, folded }, used) {
  const m = needle.length;
  const n = folded.length;
  let best = null;
  for (let j = 0; j + m <= n; j += 1) {
    let k = 0;
    while (k < m && folded[j + k] === needle[k] && !used.has(j + k)) k += 1;
    if (k < m) continue;
    let score = (TOGETHER + PIECE) * (m - 1) - j * LATE;
    for (k = 0; k < m; k += 1) score += worth(signs, j + k);
    if (startsWord(signs, j) && (j + m === n || SEPARATOR.test(signs[j + m]))) score += WORD;
    if (!best || score > best.score) best = { score, from: j };
  }
  return best && { score: best.score, at: Array.from({ length: m }, (unused, k) => best.from + k), whole: true };
}

/* One word in one text: the best score, and where its letters are. */
function word(needle, letters, used) {
  const { signs, folded } = letters;
  const m = needle.length;
  const n = folded.length;
  if (m === 0) return { score: 0, at: [], whole: true };
  if (m > n) return null;
  // In one piece, where it stands so: nothing that is picked from here and there is a better find.
  const together = piece(needle, letters, used);
  if (together) return together;
  // ending[i][j]: the best score of needle[0..i] with needle[i] at text[j]; from[i][j]: where needle[i-1] was then.
  const ending = [];
  const from = [];
  for (let i = 0; i < m; i += 1) {
    const row = new Float64Array(n).fill(-Infinity);
    const back = new Int32Array(n).fill(-1);
    let reach = -Infinity;            // the best of the row above, up to two letters back
    let reachAt = -1;
    for (let j = i; j < n; j += 1) {
      if (i > 0 && j >= 2 && ending[i - 1][j - 2] > reach) {
        reach = ending[i - 1][j - 2];
        reachAt = j - 2;
      }
      if (folded[j] !== needle[i] || used.has(j)) continue;
      const here = worth(signs, j);
      if (i === 0) {
        row[j] = here - j * LATE;
        continue;
      }
      const beside = ending[i - 1][j - 1] + TOGETHER;
      const apart = reach - APART;
      if (beside === -Infinity && apart === -Infinity) continue;
      if (beside >= apart) {
        row[j] = beside + here;
        back[j] = j - 1;
      } else {
        row[j] = apart + here;
        back[j] = reachAt;
      }
    }
    ending.push(row);
    from.push(back);
  }
  let end = -1;
  for (let j = m - 1; j < n; j += 1) if (ending[m - 1][j] > (end < 0 ? -Infinity : ending[m - 1][end])) end = j;
  if (end < 0) return null;
  const at = new Array(m);
  for (let i = m - 1, j = end; i >= 0; i -= 1) {
    at[i] = j;
    j = from[i][j];
  }
  return { score: ending[m - 1][end], at, whole: false };
}

/**
 * How well `query` is found in `text`: null if it is not there, else
 * `{ score, ranges, whole }`. The ranges are the `[from, to)` stretches of
 * `text` where its letters were found; `whole` says that every word of the
 * query stands in the text in one piece. An empty query is found in
 * everything, with nothing to show.
 */
export function fuzzy(query, text) {
  const words = String(query).split(/\s+/).filter(Boolean);
  const shown = String(text);
  if (words.length === 0) return { score: 0, ranges: [], whole: true };
  const letters = lettersOf(shown);
  let score = -letters.folded.length * LONG;
  let whole = true;
  const used = new Set();
  // The longest word first: it has the fewest places to stand in.
  const needles = words.map((typed) => lettersOf(typed).folded).sort((a, b) => b.length - a.length);
  for (const needle of needles) {
    const found = word(needle, letters, used);
    if (!found) return null;
    score += found.score;
    whole &&= found.whole;
    for (const index of found.at) used.add(index);
  }
  const place = (index) => (letters.at ? letters.at[index] : index);
  const ranges = [];
  for (const index of [...used].sort((a, b) => a - b)) {
    const last = ranges[ranges.length - 1];
    if (last && last[1] === place(index)) last[1] = place(index + 1);
    else ranges.push([place(index), place(index + 1)]);
  }
  return { score, ranges, whole };
}

/**
 * The `items` that `query` finds, the best first. `textOf(item)` is what is
 * searched; items that match alike keep the order they came in. Each result is
 * `{ item, score, ranges, whole }`.
 */
export function rank(query, items, textOf = (item) => item) {
  const found = [];
  items.forEach((item, index) => {
    const match = fuzzy(query, textOf(item));
    if (match) found.push({ item, index, ...match });
  });
  found.sort((a, b) => b.score - a.score || a.index - b.index);
  return found.map(({ item, score, ranges, whole }) => ({ item, score, ranges, whole }));
}
