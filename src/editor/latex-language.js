/* LaTeX for CodeMirror: tokenizer, highlighting tags, folding and indentation.
 *
 * The tokenizer is a line-based state machine (a CodeMirror StreamLanguage).
 * It does not try to parse LaTeX, only to colour it the way the engine reads
 * it: what is math, what is a command, which braces hold an environment name,
 * a heading or a key. Like the engine it gives up on unclosed inline math at
 * the end of the paragraph, so one stray `$` cannot repaint a whole note.
 */

import { StreamLanguage, Tag, foldService, indentService } from '../../vendor/codemirror/codemirror.js';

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

/* Commands that switch back to text inside a formula. */
const TEXT_COMMANDS = new Set(['text', 'textrm', 'textit', 'textbf', 'textsf', 'texttt', 'textnormal', 'mbox', 'intertext', 'shortintertext']);

const TEXT_RUN = /^[^\\%${}[\]&~^_\s]+/;
const MATH_RUN = /^[^\\%${}[\]&~^_\s\d]+/;

function startState() {
  return {
    math: null,      // null | '$' | '$$' | '\\(' | '\\[' | the name of a math environment
    verbatim: null,  // the environment whose \end is awaited
    expect: null,    // what the next {group} is: 'begin' | 'end' | 'heading' | 'key' | 'text'
    optional: 0,     // depth inside the [optional] argument that precedes it
    group: null,     // { kind, depth, text } while inside such a group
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
      if (state.math === null) state.math = `\\${symbol}`;
      return 'texMathDelimiter';
    }
    if (symbol === ')' || symbol === ']') {
      if (state.math === (symbol === ')' ? '\\(' : '\\[')) state.math = null;
      return 'texMathDelimiter';
    }
    return state.math === null ? 'texEscape' : 'texMathCommand';
  }

  if (ch === '$') {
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
      state.group = { kind: expected, depth: 1, text: '' };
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

  if (state.math !== null && /\d/.test(ch) && !(state.group && state.group.kind !== 'heading')) {
    stream.match(/^\d*(?:\.\d+)?/);
    return 'texNumber';
  }

  stream.backUp(1);
  if (!stream.match(state.math === null || state.group ? TEXT_RUN : MATH_RUN)) stream.next();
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
