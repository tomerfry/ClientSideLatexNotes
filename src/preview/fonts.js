/* The fonts of the note, where they are more than the stylesheet's business.
 *
 * Two things. A list of fonts that the settings give the note
 * (preview.fontFamily) names its fonts and says nothing of Hebrew, which most
 * fonts do not have: the note's Hebrew face is put into it. And that face
 * comes with the page as a file of its own, which the browser fetches when it
 * first has a Hebrew letter to draw (styles/tokens.css). By then the note is
 * on the page in another font. So the file is asked for as soon as a text
 * with Hebrew is on its way to the engine, and is there when the note is.
 *
 * Nothing here needs a page, but for the one call that asks for the file.
 */

/* The face that comes with the page, as styles/tokens.css calls it. */
export const HEBREW_FACE = '"Lemma Hebrew"';

/* What that face is declared for, and so what the browser fetches it for: Hebrew, the sheqel
 * sign, and the letters as they are written in one piece. */
const HEBREW = /[\u0590-\u05ff\u20aa\ufb1d-\ufb4f]/;

/* What a list ends with to say "any font of this kind": the kinds there are, and the one a book is set in. */
const GENERIC = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded',
  'emoji', 'math', 'fangsong',
]);
const BOOK = new Set(['serif', 'ui-serif']);
/* Not a list of fonts: a word for "the font of something else". */
const WHOLE = /^(?:inherit|initial|unset|revert|revert-layer)$/i;

/** The families of a CSS font list as they are written: parted at the commas that no quote holds. */
export function families(list) {
  const found = [];
  let family = '';
  let quote = '';
  for (let at = 0; at < list.length; at += 1) {
    const char = list[at];
    if (char === '\\' && at + 1 < list.length) {      // an escaped character, a quote among them, is part of a name
      family += char + list[at + 1];
      at += 1;
    } else if (quote) {
      family += char;
      if (char === quote) quote = '';
    } else if (char === ',') {
      found.push(family.trim());
      family = '';
    } else {
      family += char;
      if (char === '"' || char === "'") quote = char;
    }
  }
  found.push(family.trim());
  return found.filter(Boolean);
}

/**
 * The note's list of fonts as the settings give it, with the note's Hebrew face in it: before
 * the `serif` the list ends with, or at the end of a list that ends with no kind of font at all.
 * The fonts the list names come first, so Hebrew is set in one of them that has it; where none
 * has, it is set in the face the settings ask for (--font-hebrew) and not in whatever the system
 * takes for "serif".
 *
 * That face is a book face. A list that ends with another kind of font (sans-serif, monospace)
 * is left as it is written: its Hebrew is the system's font of that kind. An empty list is '':
 * the note then has the stylesheet's own.
 */
export function noteFonts(list) {
  const named = families(list);
  if (named.length === 0) return '';
  if (named.length === 1 && WHOLE.test(named[0])) return named[0];
  const generic = named.findIndex((family) => GENERIC.has(family.toLowerCase()));
  if (generic === -1) named.push('var(--font-hebrew)');
  else if (BOOK.has(named[generic].toLowerCase())) named.splice(generic, 0, 'var(--font-hebrew)');
  return named.join(', ');
}

/**
 * Asks for the face that comes with the page when a text with Hebrew turns up, once. Returns
 * the function to call with every text that is about to be compiled.
 *
 * Nothing is asked for where the settings have the computer's own face, or a list of fonts of
 * their own: the stylesheet fetches the file then if a letter needs it, and not otherwise.
 */
export function hebrewAhead(settings, fonts = globalThis.document?.fonts) {
  let asked = false;
  return (text) => {
    if (asked || !fonts || !HEBREW.test(text)) return;
    if (settings.get('preview.hebrewFont') !== 'bundled' || settings.get('preview.fontFamily').trim() !== '') return;
    asked = true;
    // In the two weights a note has. Where the face holds every weight in one file, that is one file asked for once.
    for (const weight of [400, 700]) fonts.load(`${weight} 1em ${HEBREW_FACE}`, '\u05d0').catch(() => {});
  };
}
