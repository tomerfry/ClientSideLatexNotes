/* What stays on one line with a formula.
 *
 * TeX ends a line at a space and nowhere else near a formula: "$x$." and "($x$" and "$n$-th" and
 * "for~$x$" each stay whole. A browser does not. A typeset formula is a box to it, and a line
 * may end on either side of a box whatever is written against it, a tie included: the full stop
 * after a formula could begin the next line.
 *
 * So a formula and what is written against it, with no place between them where the words
 * themselves could part, are put into one element in which a line does not break (`.tex-word`
 * in document.css). The formula would then not break either, where KaTeX lets a long one break
 * after a relation or an operator: those places are marked again, with <wbr>, which is a place
 * to break whatever is around it.
 *
 * `units` is the rule, and needs no page: it runs in the tests. The rest puts it into the page.
 */

/* Where the words themselves may part: at a space, and on either side of a character of a
 * script that is written without spaces. A tie (U+00A0) is not such a place, nor a hyphen:
 * "$\varepsilon$-neighbourhood" is one word. */
const APART = /[ \t\n\r\f\u200b]|\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}|\p{Script=Thai}|\p{Script=Lao}|\p{Script=Khmer}|\p{Script=Myanmar}/gu;

/* Where the first such place of a text begins and the last one ends: [-1, -1] if it has none. */
function partings(text) {
  let first = -1;
  let last = -1;
  for (const match of text.matchAll(APART)) {
    if (first === -1) first = match.index;
    last = match.index + match[0].length;
  }
  return [first, last];
}

/**
 * The runs that stay on one line, in what stands side by side in a line of text.
 *
 * `items` are those things in order: `{ math: true }` for a formula, `{ text }` for words, and
 * anything else for what is neither (an emphasised word, a link: nothing is kept with it).
 * Each run is `{ from: [index, offset], to: [index, offset] }`: from that character of that item
 * up to, and not including, that one. A formula is all in a run or not in it (offsets 0 and 1).
 *
 * A run has a formula in it and something more: a formula with a space on either side is no
 * run, and neither are words alone.
 */
export function units(items) {
  const found = [];
  let run = null;
  const close = () => {
    if (run && run.math && run.more) found.push({ from: run.from, to: run.to });
    run = null;
  };
  items.forEach((item, index) => {
    if (item?.math) {
      if (run) run.more = true;
      else run = { from: [index, 0], more: false };
      run.math = true;
      run.to = [index, 1];
      return;
    }
    if (typeof item?.text !== 'string') {
      close();
      return;
    }
    const { text } = item;
    if (text === '') return;
    const [first, last] = partings(text);
    if (first === -1) {
      // Written against what is on both sides of it: "-" in "$a$-$b$".
      if (run) run.more = true;
      else run = { from: [index, 0], more: true, math: false };
      run.to = [index, text.length];
      return;
    }
    if (run && first > 0) {
      run.more = true;
      run.to = [index, first];
    }
    close();
    if (last < text.length) run = { from: [index, last], to: [index, text.length], more: true, math: false };
  });
  close();
  return found;
}

/**
 * Put each run into an element of its own. `nodes` are the children of `parent` that `found`
 * counts by (see `units`). A text that is only partly in a run is split; an element that was
 * counted as words (the number of a footnote) is in a run whole.
 */
export function wrap(parent, nodes, found, className) {
  // From the last: a text split for a later run keeps its beginning, which an earlier one may end in.
  for (let index = found.length - 1; index >= 0; index -= 1) {
    const { from, to } = found[index];
    const last = nodes[to[0]];
    if (last.nodeType === 3 && to[1] < last.data.length) last.splitText(to[1]);
    let first = nodes[from[0]];
    if (first.nodeType === 3 && from[1] > 0) first = first.splitText(from[1]);
    const word = parent.ownerDocument.createElement('span');
    word.className = className;
    parent.insertBefore(word, first);
    for (let node = first; node; ) {
      const next = node === last ? null : node.nextSibling;
      word.append(node);
      node = next;
    }
  }
}

const WORD = 'tex-word';
const FORMULA = '.tex:not(.tex-display)';
/* What the engine writes against a word, to be read with it: the number of a footnote. It is
 * kept as the full stop is: "$x$\footnote{...}." is the formula, the number and the full stop. */
const MARK = '.fn-ref';
/* Where the note's stylesheet keeps everything on one line already: nothing is to be done, and a
 * formula is not to break there (\mbox{$a = b$}). */
const UNBROKEN = '.nowrap, .item-label';

/** Keep the formulas of a piece of the page with what is written against them. */
export function keepTogether(root) {
  const parents = new Set();
  for (const formula of root.querySelectorAll(FORMULA)) {
    if (formula.parentNode && !formula.closest(UNBROKEN)) parents.add(formula.parentNode);
  }
  for (const parent of parents) {
    const nodes = [...parent.childNodes];
    const items = nodes.map((node) => {
      if (node.nodeType === 3) return { text: node.data };
      if (node.nodeType !== 1) return {};
      if (node.matches(FORMULA)) return { math: true };
      return node.matches(MARK) ? { text: node.textContent } : {};
    });
    wrap(parent, nodes, units(items), WORD);
  }
}

/**
 * A formula that was typeset, kept with what is written against it: it may break again where
 * KaTeX lets it, between its parts.
 */
export function breakable(formula) {
  if (!formula.parentElement?.classList.contains(WORD)) return;
  for (const part of formula.querySelectorAll('.katex-html > .katex-base + .katex-base')) {
    part.before(formula.ownerDocument.createElement('wbr'));
  }
}
