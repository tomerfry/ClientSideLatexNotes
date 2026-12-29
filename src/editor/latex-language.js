/* LaTeX for CodeMirror: tokenizer, highlighting tags, folding and indentation.
 *
 * The tokenizer is a line-based state machine (a CodeMirror StreamLanguage).
 * It does not try to parse LaTeX, only to colour it the way the engine reads
 * it: what is math, what is a command, which braces hold an environment name,
 * a heading or a key. Like the engine it gives up on unclosed inline math at
 * the end of the paragraph, so one stray `$` cannot repaint a whole note.
 */

import { StreamLanguage, StringStream, Tag, foldService, indentService } from '../../vendor/codemirror/codemirror.js';

export const texTags = {
  command: Tag.define(),
  mathCommand: Tag.define(),
  math: Tag.define(),
  mathDelimiter: Tag.define(),
  envKeyword: Tag.define(),
  envName: Tag.define(),
  brace: Tag.define(),
  argument: Tag.define(),
  number: Tag.define(),
  operator: Tag.define(),
  comment: Tag.define(),
  heading: Tag.define(),
  escape: Tag.define(),
  verbatim: Tag.define(),
};

export const MATH_ENVIRONMENTS = new Set([
  'equation', 'align', 'gather', 'multline', 'alignat', 'flalign', 'eqnarray', 'displaymath', 'math',
  'xalignat', 'xxalignat',
].flatMap((name) => [name, `${name}*`]));

export const VERBATIM_ENVIRONMENTS = new Set(['verbatim', 'verbatim*', 'Verbatim', 'lstlisting', 'minted', 'comment']);

export const SECTION_LEVELS = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 };

/* Commands whose braces hold a key, a file or a name rather than text. */
const KEY_COMMANDS = new Set([
  'label', 'ref', 'eqref', 'pageref', 'autoref', 'cref', 'Cref', 'nameref', 'cite', 'citep', 'citet', 'nocite',
  'bibitem', 'input', 'include', 'includegraphics', 'usepackage', 'documentclass', 'bibliography',
  'bibliographystyle', 'url', 'href', 'theoremstyle', 'newtheorem', 'numberwithin', 'setcounter', 'addtocounter',
  'color', 'textcolor', 'colorbox', 'tag',
]);

/* Commands that switch back to text inside a formula (complete.py: _TEXT_GROUPS). */
const TEXT_COMMANDS = new Set([
  'text', 'textrm', 'textit', 'textbf', 'textsf', 'texttt', 'textnormal', 'textup', 'textsl', 'textsc', 'textmd',
  'mbox', 'hbox', 'intertext', 'shortintertext', 'emph',
]);

const TEXT_RUN = /^[^\\%${}[\]&~^_\s]+/;
const MATH_RUN = /^[^\\%${}[\]&~^_\s\d]+/;

/** The tokenizer's state where a note begins: in its text, with nothing open. */
export function startState() {
  return {
    math: null,      // null | '$' | '$$' | '\\(' | '\\[' | the name of a math environment
    verbatim: null,  // the environment whose \end is awaited
    expect: null,    // what the next {group} is: 'begin' | 'end' | 'heading' | 'key' | 'text'
    optional: 0,     // depth inside the [optional] argument that precedes it
    group: null,     // { kind, depth, text, outer, math } while inside such a group:
                     //   outer: it was opened inside a formula; math: a formula of its own is open in it
  };
}

function closeGroup(state) {
  const { kind, text } = state.group;
  state.group = null;
  const name = text.trim();
  if (kind === 'begin') {
    if (VERBATIM_ENVIRONMENTS.has(name)) state.verbatim = name;
    else if (state.math === null && MATH_ENVIRONMENTS.has(name)) state.math = name;
  } else if (kind === 'end' && state.math === name) {
    state.math = null;
  }
}

function plain(state) {
  if (state.group) {
    if (state.group.kind === 'begin' || state.group.kind === 'end') return 'texEnvName';
    if (state.group.math) return 'texMath';
    if (state.group.kind === 'key') return 'texArgument';
    if (state.group.kind === 'text') return null;
    if (state.group.kind === 'heading' && state.math === null) return 'texHeading';
  }
  return state.math === null ? null : 'texMath';
}

function token(stream, state) {
  if (state.verbatim !== null) {
    const closer = `\\end{${state.verbatim}}`;
    const at = stream.string.indexOf(closer, stream.pos);
    if (at === stream.pos) {
      stream.pos += 4;
      state.expect = 'end';
      state.verbatim = null;
      return 'texEnvKeyword';
    }
    const comment = state.verbatim === 'comment';
    if (at < 0) stream.skipToEnd();
    else stream.pos = at;
    return comment ? 'texComment' : 'texVerbatim';
  }

  if (stream.sol() && stream.string.trim() === '') {
    // Nothing but spaces: a blank line to TeX, though not to the editor, which
    // only calls blankLine for an empty one.
    stream.skipToEnd();
    blankLine(state);
    return null;
  }
  if (stream.eatSpace()) return null;
  const ch = stream.next();

  if (ch === '%') {
    stream.skipToEnd();
    return 'texComment';
  }

  // Anything but an argument ends the wait for one.
  const expected = state.expect;
  if (expected !== null && state.optional === 0 && ch !== '{' && ch !== '[' && ch !== '*') state.expect = null;

  if (ch === '\\') {
    if (stream.match(/^[a-zA-Z@]+/)) {
      const name = stream.current().slice(1);
      if (state.group) state.group.text += `\\${name}`;
      if (name === 'begin' || name === 'end') {
        state.expect = name;
        return 'texEnvKeyword';
      }
      if (name === 'verb') {
        stream.eat('*');
        const delimiter = stream.next();
        if (delimiter) {
          while (!stream.eol() && stream.next() !== delimiter) { /* to the closing delimiter */ }
        }
        return 'texVerbatim';
      }
      stream.eat('*');
      if (state.math === null && state.group === null) {
        if (name in SECTION_LEVELS || name === 'title' || name === 'caption') state.expect = 'heading';
        else if (KEY_COMMANDS.has(name)) state.expect = 'key';
      } else if (KEY_COMMANDS.has(name)) {
        state.expect = 'key';
      } else if (state.math !== null && state.group === null && TEXT_COMMANDS.has(name)) {
        state.expect = 'text';
      }
      return state.math === null ? 'texCommand' : 'texMathCommand';
    }
    const symbol = stream.next();
    if (symbol === '(' || symbol === '[') {
      if (state.group?.outer) state.group.math ||= symbol === '(';
      else if (state.math === null) state.math = `\\${symbol}`;
      return 'texMathDelimiter';
    }
    if (symbol === ')' || symbol === ']') {
      if (state.group?.outer) state.group.math &&= symbol !== ')';
      else if (state.math === (symbol === ')' ? '\\(' : '\\[')) state.math = null;
      return 'texMathDelimiter';
    }
    return state.math === null ? 'texEscape' : 'texMathCommand';
  }

  if (ch === '$') {
    if (state.group?.outer) {
      // \text{if $x > 0$}: a formula of its own among the words. It ends in
      // the group it began in, and leaves the formula around it open.
      stream.eat('$');
      state.group.math = !state.group.math;
      return 'texMathDelimiter';
    }
    if (state.math === '$') {
      state.math = null;
    } else if (state.math === '$$') {
      if (stream.eat('$')) state.math = null;
    } else if (state.math === null) {
      state.math = stream.eat('$') ? '$$' : '$';
    }
    return 'texMathDelimiter';
  }

  if (ch === '{') {
    if (state.group) {
      state.group.depth += 1;
      state.group.text += ch;
    } else if (expected !== null && state.optional === 0) {
      state.group = { kind: expected, depth: 1, text: '', outer: state.math !== null, math: false };
      state.expect = null;
    }
    return 'texBrace';
  }
  if (ch === '}') {
    if (state.group) {
      state.group.depth -= 1;
      if (state.group.depth === 0) closeGroup(state);
      else state.group.text += ch;
    }
    return 'texBrace';
  }
  if (ch === '[') {
    if (state.expect !== null) state.optional += 1;
    return 'texBrace';
  }
  if (ch === ']') {
    if (state.optional > 0) state.optional -= 1;
    return 'texBrace';
  }

  if (ch === '&' || ((ch === '^' || ch === '_') && state.math !== null)) return 'texOperator';
  if (ch === '~') return 'texEscape';

  if (state.math !== null && /\d/.test(ch) && !(state.group && state.group.kind !== 'heading' && !state.group.math)) {
    stream.match(/^\d*(?:\.\d+)?/);
    return 'texNumber';
  }

  stream.backUp(1);
  if (!stream.match(state.math === null || (state.group && !state.group.math) ? TEXT_RUN : MATH_RUN)) stream.next();
  if (state.group) state.group.text += stream.current();
  return plain(state);
}

/* A blank line ends the paragraph, and with it whatever was left open. */
function blankLine(state) {
  if (state.verbatim !== null) return;
  state.math = null;
  state.expect = null;
  state.optional = 0;
  state.group = null;
}

export const latexLanguage = StreamLanguage.define({
  name: 'latex',
  startState,
  token,
  blankLine,
  copyState: (state) => ({ ...state, group: state.group && { ...state.group } }),
  languageData: {
    commentTokens: { line: '%' },
    // `$` and `\(` are paired by pairs.js. `before` lists what a bracket may be
    // closed in front of: the usual closers, plus what ends a formula or a cell.
    closeBrackets: { brackets: ['(', '[', '{'], before: ')]}:;>$&,.' },
    indentOnInput: /^\s*\\(?:end\{[^}]*\}|\])$/,
    wordChars: '@',
  },
  tokenTable: {
    texCommand: texTags.command,
    texMathCommand: texTags.mathCommand,
    texMath: texTags.math,
    texMathDelimiter: texTags.mathDelimiter,
    texEnvKeyword: texTags.envKeyword,
    texEnvName: texTags.envName,
    texBrace: texTags.brace,
    texArgument: texTags.argument,
    texNumber: texTags.number,
    texOperator: texTags.operator,
    texComment: texTags.comment,
    texHeading: texTags.heading,
    texEscape: texTags.escape,
    texVerbatim: texTags.verbatim,
  },
});

/**
 * The tokens of one line, read as the highlighter reads them: `visit(type,
 * from, to, math)` for each, where `math` is the formula the line was in
 * before the token (state.math says what it is in after it). `state` is
 * advanced to the end of the line; stateAt() gives the one a line starts in.
 */
export function readLine(text, state, visit) {
  if (text === '') {
    blankLine(state);
    return;
  }
  const stream = new StringStream(text, 4, 2);
  while (!stream.eol()) {
    stream.start = stream.pos;
    const { math } = state;
    const type = token(stream, state);
    visit(type, stream.start, stream.pos, math);
  }
}

/* ── what the cursor is in ────────────────────────────────────────────── */

const MAX_PARAGRAPH_LINES = 400;
const VERBATIM_OPEN = new RegExp(
  `\\\\begin\\{(${[...VERBATIM_ENVIRONMENTS].map((name) => name.replace('*', '\\*')).join('|')})\\}`,
  'g',
);

/** Is the character at `index` preceded by an odd number of backslashes? */
export function escapedAt(text, index) {
  let count = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) count += 1;
  return count % 2 === 1;
}

/**
 * Is `index` in a comment, or in the text of a \verb|...|, on its line?
 * The line is read as the engine reads it (complete.py: _inert): what \verb
 * holds is no comment and no command, and a \verb in a comment holds nothing.
 */
export function inert(text, index) {
  let i = text.lastIndexOf('\n', index - 1) + 1;
  if (index <= 0) return false;
  while (i < index) {
    const ch = text[i];
    if (ch === '%') return true;
    if (ch !== '\\') {
      i += 1;
    } else if (text.startsWith('verb', i + 1)) {
      const at = text[i + 5] === '*' ? i + 6 : i + 5;
      const delimiter = text[at] ?? '';
      if (at >= index || delimiter === '' || /[a-zA-Z\s*]/.test(delimiter)) {
        i += 5;           // \verbatim, or a \verb that holds nothing yet
        continue;
      }
      const close = text.indexOf(delimiter, at + 1);
      const newline = text.indexOf('\n', at);
      if (close < 0 || close >= index || (newline >= 0 && newline < close)) return true;   // in it, or it is still being typed
      i = close + 1;
    } else {
      i += 2;
    }
  }
  return false;
}

/**
 * The braces of one line that are braces to TeX: [index, 1] for `{` and
 * [index, -1] for `}`, leaving out \{ and \}, a comment, and what \verb holds.
 */
export function* bracesOf(text) {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '%') return;
    if (ch === '{') {
      yield [i, 1];
    } else if (ch === '}') {
      yield [i, -1];
    } else if (ch === '\\') {
      i += 1;
      if (text.startsWith('verb', i) && !/[a-zA-Z]/.test(text[i + 4] ?? '')) {
        const at = text[i + 4] === '*' ? i + 5 : i + 4;
        const close = at < text.length ? text.indexOf(text[at], at + 1) : -1;
        if (close < 0) return;
        i = close;
      }
    }
  }
}

/**
 * Is every group that is open at `pos` closed again before its paragraph
 * ends? Then the `}` that follows `pos` is beyond doubt the one of the group
 * `pos` is in. While a group around it is left open, that brace may be the one
 * meant for it, and the inner group the one that is still being typed.
 */
export function groupsClosed(doc, pos) {
  const here = doc.lineAt(pos);
  const column = pos - here.from;
  let first = here.number;
  while (first > 1 && here.number - first < MAX_PARAGRAPH_LINES && doc.line(first - 1).text.trim() !== '') first -= 1;
  let open = 0;       // the groups that are open at pos
  for (let n = first; n <= here.number; n += 1) {
    for (const [index, step] of bracesOf(n === here.number ? here.text : doc.line(n).text)) {
      if (n === here.number && index >= column) break;
      open = Math.max(0, open + step);
    }
  }
  if (open === 0) return false;
  let inner = 0;      // those opened after it
  for (let n = here.number; n <= doc.lines && n - here.number < MAX_PARAGRAPH_LINES; n += 1) {
    const text = n === here.number ? here.text : doc.line(n).text;
    if (n > here.number && text.trim() === '') break;
    for (const [index, step] of bracesOf(text)) {
      if (n === here.number && index < column) continue;
      if (step > 0) {
        inner += 1;
      } else if (inner > 0) {
        inner -= 1;
      } else {
        open -= 1;
        if (open === 0) return true;
      }
    }
  }
  return false;
}

/**
 * The verbatim environment that is still open at the end of `text`, or null.
 * As for the engine, it opens with exactly `\begin{verbatim}` and is closed
 * by nothing but exactly `\end{verbatim}`.
 */
export function openVerbatim(text) {
  if (!text.includes('\\begin{')) return null;
  VERBATIM_OPEN.lastIndex = 0;
  for (let m = VERBATIM_OPEN.exec(text); m; m = VERBATIM_OPEN.exec(text)) {
    if (escapedAt(text, m.index) || inert(text, m.index)) continue;
    const closed = text.indexOf(`\\end{${m[1]}}`, VERBATIM_OPEN.lastIndex);
    if (closed < 0) return m[1];
    VERBATIM_OPEN.lastIndex = closed;
  }
  return null;
}

/**
 * The tokenizer's state just before `pos`, read from the start of the
 * paragraph: `math` says which formula the position is in (or null), `group`
 * which special argument. The editor's reflexes ask this in the keystroke
 * itself; the engine answers the same question for completion (complete.py),
 * and tests/fixtures/modes.json holds the two to the same answers.
 */
export function stateAt(doc, pos) {
  const last = doc.lineAt(pos);
  let first = last.number;
  while (first > 1 && last.number - first < MAX_PARAGRAPH_LINES && doc.line(first - 1).text.trim() !== '') first -= 1;
  const state = startState();
  // A blank line ends a paragraph, but not verbatim text: that may be what the paragraph is in.
  if (first > 1) state.verbatim = openVerbatim(doc.sliceString(0, doc.line(first).from));
  for (let n = first; n <= last.number; n += 1) {
    const text = n === last.number ? last.text.slice(0, pos - last.from) : doc.line(n).text;
    // In the indentation of a line that has text, nothing has been read yet: it is not a blank line.
    if (n === last.number && text.trim() === '' && last.text.trim() !== '') break;
    const stream = new StringStream(text, 4, 2);
    while (!stream.eol()) {
      stream.start = stream.pos;
      token(stream, state);
    }
  }
  return state;
}

/** Is `pos` in a formula, where a formula is what is typed (not in \text{...} or a \label)? */
export function mathAt(doc, pos) {
  const line = doc.lineAt(pos);
  if (inert(line.text, pos - line.from)) return false;         // a comment in a formula is not the formula
  const state = stateAt(doc, pos);
  if (state.verbatim !== null || state.expect !== null) return false;
  const { group } = state;
  if (group === null) return state.math !== null;
  if (group.outer) return group.math;                           // \text{if $x$}, inside a formula
  return state.math !== null && group.kind === 'heading';      // \section{The space $L^2$}
}

/* ── structure helpers (shared by folding and indentation) ─────────────── */

/** The line without its comment (a `%` that is not escaped starts one). */
export function stripComment(text) {
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '\\') i += 1;
    else if (text[i] === '%') return text.slice(0, i);
  }
  return text;
}

const ENV_TOKEN = /\\(begin|end)\s*\{([^{}]*)\}/g;
const HEADING = /^\s*\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\s*[[{]/;
const MAX_SCAN_LINES = 20000;

/**
 * What can be folded at line `number` (1-based) of a CodeMirror Text:
 * an environment that starts there, or the section a heading opens.
 * Returns { from, to } in document offsets, or null.
 */
export function foldRangeAt(doc, number) {
  const line = doc.line(number);
  const text = stripComment(line.text);
  const last = Math.min(doc.lines, number + MAX_SCAN_LINES);

  const heading = HEADING.exec(text);
  if (heading) {
    const level = SECTION_LEVELS[heading[1]];
    let end = last;
    for (let n = number + 1; n <= last; n += 1) {
      const other = stripComment(doc.line(n).text);
      const next = HEADING.exec(other);
      if ((next && SECTION_LEVELS[next[1]] <= level) || /\\end\s*\{document\}|^\s*\\(appendix|bibliography)\b|\\begin\s*\{thebibliography\}/.test(other)) {
        end = n - 1;
        break;
      }
    }
    while (end > number && doc.line(end).text.trim() === '') end -= 1;
    return end > number ? { from: line.to, to: doc.line(end).to } : null;
  }

  // The last environment opened on this line that is still open at its end.
  const open = [];
  ENV_TOKEN.lastIndex = 0;
  for (let m = ENV_TOKEN.exec(text); m; m = ENV_TOKEN.exec(text)) {
    if (m[1] === 'begin') open.push(m[2]);
    else if (open.length && open[open.length - 1] === m[2]) open.pop();
  }
  if (open.length === 0) return null;
  const name = open[open.length - 1];
  let depth = 1;
  for (let n = number + 1; n <= last; n += 1) {
    const other = stripComment(doc.line(n).text);
    ENV_TOKEN.lastIndex = 0;
    for (let m = ENV_TOKEN.exec(other); m; m = ENV_TOKEN.exec(other)) {
      if (m[2] !== name) continue;
      depth += m[1] === 'begin' ? 1 : -1;
      if (depth === 0) {
        const end = doc.line(n - 1);
        return n - 1 > number || end.to > line.to ? { from: line.to, to: end.to } : null;
      }
    }
  }
  return null;
}

export const latexFolding = foldService.of((state, lineStart) => foldRangeAt(state.doc, state.doc.lineAt(lineStart).number));

/**
 * How many levels the line after `text` should be indented relative to it:
 * +1 after an environment or a display formula opens, -1 after one closes
 * somewhere other than at the start of the line (that case moved the line
 * itself, see closesAtStart).
 */
export function indentDelta(text) {
  const line = stripComment(text).replace(/^\s*(?:\\end\s*\{[^{}]*\}|\\\])/, '');
  let delta = 0;
  ENV_TOKEN.lastIndex = 0;
  for (let m = ENV_TOKEN.exec(line); m; m = ENV_TOKEN.exec(line)) {
    if (m[2] !== 'document') delta += m[1] === 'begin' ? 1 : -1;
  }
  for (let i = 0; i < line.length - 1; i += 1) {
    if (line[i] !== '\\') continue;
    if (line[i + 1] === '[') delta += 1;
    else if (line[i + 1] === ']') delta -= 1;
    i += 1;
  }
  return Math.sign(delta);
}

/** Does the line start by closing an environment or a display formula? */
export function closesAtStart(text) {
  const m = /^\s*(?:\\end\s*\{([^{}]*)\}|\\\])/.exec(text);
  return Boolean(m) && m[1] !== 'document';
}

/** Indentation for the line at `pos`, as a column, or null for "as it is". */
export function latexIndentation(context, pos) {
  const before = context.lineAt(pos, -1);
  const after = context.lineAt(pos, 1);
  const { state } = context;
  let previous;       // the line this one follows
  let base;           // ...and how far that one is indented
  if (before.from !== after.from || before.text !== after.text) {
    // Enter is pressed at pos. Inside the line's own indentation, what follows
    // is the whole line: it keeps the indentation it has.
    if (before.text.trim() === '') return null;
    previous = before.text;
    base = context.lineIndent(pos, -1);
  } else {
    // An existing line is re-indented.
    let number = state.doc.lineAt(pos).number - 1;
    while (number >= 1 && state.doc.line(number).text.trim() === '') number -= 1;
    if (number < 1) return null;
    const line = state.doc.line(number);
    previous = line.text;
    base = context.lineIndent(line.from);   // the indentation it is being given, if it is one of several
  }
  const levels = indentDelta(previous) - (closesAtStart(after.text) ? 1 : 0);
  return Math.max(0, base + levels * context.unit);
}

export const latexIndent = indentService.of(latexIndentation);
