/* Autocompletion and hover help.
 *
 * The engine decides what can be typed at the cursor (python/texnotes/
 * complete.py): it reads the note, so it knows the mode, the open
 * environments, the note's own macros, labels and citation keys. This module
 * asks it and shows the answer.
 *
 * What never changes (every command, environment and fixed value the engine
 * knows, about 1,000 entries) is fetched once as `knowledge` and kept here as
 * ready-made options. An answer then only names the part of it that applies
 * and adds what the note itself defines.
 *
 * The options are plain objects and the functions that build and apply them
 * need no DOM, so they are tested in Node; only the cells and panels at the
 * bottom of the file touch the document.
 */

import {
  Compartment, EditorSelection, Prec, acceptCompletion, autocompletion, closeCompletion, completionKeymap,
  completionStatus, currentCompletions, hoverTooltip, insertCompletionText, keymap, pickedCompletion,
  selectedCompletion, selectedCompletionIndex,
} from '../../vendor/codemirror/codemirror.js';
import { h } from '../core/dom.js';
import { SUPERSEDED } from '../engine/client.js';
import { unbound } from './commands.js';
import { environmentTokens, orphanEnd, pairTokens, standsWith, surePartner } from './environments.js';
import { escapedAt, groupsClosed } from './latex-language.js';
import { hasFields, insertTemplate, nextField, prevField } from './snippets.js';

const MODES = ['math', 'text', 'any'];
const MAX_BOOST = 99;

/** rank 0..9 (how common, says the engine) -> CodeMirror's boost. */
export const boostOf = (rank) => Math.round(((rank ?? 4) - 4) * 6);

/* What may be typed on, per context, before the engine is asked again. */
const NAME = /^[^\s{}\\%,]*$/;
const VALID = {
  command: /^\\?[a-zA-Z@]*$/,
  environment: /^[^\s{}\\%]*$/,
  end: /^[^\s{}\\%]*$/,
  ref: NAME,
  cite: NAME,
  label: /^[^\s{}\\%,:]*$/,
  length: /^(?:\\[a-zA-Z]*|[0-9a-zA-Z.]*)$/,
  graphics: /^[a-zA-Z]*$/,
};

/* ── is there anything to ask? ────────────────────────────────────────── */

const WORD = /\\[a-zA-Z@]*$/;
const OWNER = /\\([a-zA-Z@]+)\*?$/;
const LOOK_BACK = 300;

function matchBack(text, closer, opening, closing) {
  let depth = 0;
  for (let i = closer; i >= 0; i -= 1) {
    const ch = text[i];
    if ((ch !== opening && ch !== closing) || escapedAt(text, i)) continue;
    if (ch === closing) {
      depth += 1;
    } else {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * The argument that the end of `before` (a line up to the cursor) is in:
 * { owner, index }, where index counts the mandatory arguments from 0 and is
 * -1 in the optional one. The engine decides this for good (complete.py:
 * argument_at); this is the same reading of one line, to tell without a round
 * trip whether asking is worth it.
 */
export function openArgument(before) {
  const text = before.length > LOOK_BACK ? before.slice(-LOOK_BACK) : before;
  let braces = 0;
  let brackets = 0;
  let opener = -1;
  let optional = false;
  for (let i = text.length - 1; i >= 0 && opener < 0; i -= 1) {
    const ch = text[i];
    if ((ch !== '{' && ch !== '}' && ch !== '[' && ch !== ']') || escapedAt(text, i)) continue;
    if (ch === '}') {
      braces += 1;
    } else if (ch === '{') {
      if (braces === 0) opener = i;
      else braces -= 1;
    } else if (ch === ']') {
      brackets += 1;
    } else if (brackets > 0) {
      brackets -= 1;
    } else if (braces === 0) {
      opener = i;
      optional = true;
    }
  }
  if (opener < 0) return null;

  let mandatory = 0;
  let at = opener;
  for (;;) {
    let end = at;
    while (end > 0 && (text[end - 1] === ' ' || text[end - 1] === '\t')) end -= 1;
    const previous = end > 0 ? text[end - 1] : '';
    const closes = (previous === '}' || previous === ']') && !escapedAt(text, end - 1);
    if (!closes) break;                 // spaces only count between two arguments
    const start = matchBack(text, end - 1, previous === '}' ? '{' : '[', previous);
    if (start < 0) return null;
    if (previous === '}') mandatory += 1;
    at = start;
  }
  const owner = OWNER.exec(text.slice(0, at));
  if (!owner || escapedAt(text, owner.index)) return null;
  return { owner: owner[1], index: optional ? -1 : mandatory };
}

/**
 * Is something being typed at the end of `before` that the engine could
 * complete? Asked on every keystroke. `places`: Map of command -> Set of the
 * arguments the engine has values for.
 */
export function worthAsking(before, places) {
  const word = WORD.exec(before);
  if (word && !escapedAt(before, word.index)) return true;
  const argument = openArgument(before);
  return argument !== null && Boolean(places.get(argument.owner)?.has(argument.index));
}

/* ── applying an option ───────────────────────────────────────────────── */

function insert(view, completion, text, from, to) {
  if (hasFields(text)) {
    insertTemplate(view, text, from, to, completion);
    return;
  }
  view.dispatch({ ...insertCompletionText(view.state, text, from, to), annotations: pickedCompletion.of(completion) });
}

/** What choosing a command inserts: its name, or its template when it takes arguments. */
export function commandText(completion, config) {
  const { item } = completion;
  const text = config.snippets && item.snippet ? item.snippet : item.label;
  // The first argument is chosen from a list that opens by itself: leave it empty.
  return completion.reopen ? text.replace(/\$\{1:[^{}]*\}/, '${1}') : text;
}

function applyCommand(config) {
  return (view, completion, from, to) => insert(view, completion, commandText(completion, config), from, to);
}

/** The whole environment for a name typed in \begin{...}: arguments, body and \end. */
export function environmentTemplate(item, { indent = true } = {}) {
  let body = item.body ?? '\t${1}';
  if (!indent) body = body.replace(/\t/g, '');
  return `${item.label}}${item.args ?? ''}\n${body}\n\\end{${item.label}}`;
}

/**
 * What choosing a name in the \begin{...} at [from, to) of `text` should do:
 *
 *   { rename: [ranges] }   the environment is there already: only its name
 *                          changes, in its \end too where it is beyond doubt
 *                          which one that is
 *   { skeleton: end }      it is new: arguments, body and \end are inserted
 *                          over [from, end)
 */
export function environmentChoice(text, from, to) {
  const lineEnd = text.indexOf('\n', to);
  const tail = /^[^\s{}\\%]*\}/.exec(text.slice(to, lineEnd < 0 ? text.length : lineEnd));   // the rest of the old name and its brace
  if (!tail) return { skeleton: to };
  const nameEnd = to + tail[0].length - 1;
  const tokens = environmentTokens(text);
  const index = tokens.findIndex((token) => token.kind === 'begin' && token.nameFrom <= from && from <= token.nameTo);
  if (index >= 0) {
    const partner = pairTokens(tokens);
    const sure = surePartner(tokens, partner, index);
    if (sure >= 0) return { rename: [{ from, to: nameEnd }, { from: tokens[sure].nameFrom, to: tokens[sure].nameTo }] };
    // It has an \end all the same: one of its name that stands where it does,
    // though another \begin may claim it, or one under another name, because
    // the name was being changed. That \end is left as it is, and no second
    // one is added.
    const other = partner[index];
    if (other >= 0 ? standsWith(text, tokens, index, other) : orphanEnd(tokens, partner, index) >= 0) {
      return { rename: [{ from, to: nameEnd }] };
    }
  }
  return { skeleton: nameEnd + 1 };
}

function applyEnvironment(config) {
  return (view, completion, from, to) => {
    const name = completion.label;
    const choice = environmentChoice(view.state.doc.toString(), from, to);
    if (choice.rename) {
      view.dispatch({
        changes: choice.rename.map((range) => ({ ...range, insert: name })),
        selection: EditorSelection.cursor(from + name.length + 1),
        scrollIntoView: true,
        userEvent: 'input.complete',
        annotations: pickedCompletion.of(completion),
      });
      return;
    }
    insertTemplate(view, environmentTemplate(completion.item, config), from, choice.skeleton, completion);
  };
}

const REST_OF_NAME = /^[^\s{}\\%,]*/;

/**
 * Where the name ends that `cursor` is in. What follows the cursor is the
 * rest of an old name only if that name is closed, by its own brace beyond
 * doubt. `\ref{` typed in front of a word is closed by nothing yet: the word
 * is the user's text and stays.
 */
export function nameEnd(doc, cursor) {
  const after = doc.sliceString(cursor, Math.min(doc.lineAt(cursor).to, cursor + 200));
  const rest = REST_OF_NAME.exec(after)[0];
  if (rest === '' || !/^\s*[},]/.test(after.slice(rest.length)) || !groupsClosed(doc, cursor)) return cursor;
  return cursor + rest.length;
}

/**
 * A name in braces. It replaces the whole name the cursor is in, not only the
 * part before the cursor. With `stepOut` the cursor then leaves the braces:
 * the argument is complete.
 */
function applyName(stepOut) {
  return (view, completion, from, cursor) => {
    const text = completion.label;
    const { doc } = view.state;
    const to = nameEnd(doc, cursor);
    const closed = stepOut && doc.sliceString(to, to + 1) === '}';
    view.dispatch({
      changes: { from, to, insert: text },
      selection: EditorSelection.cursor(from + text.length + (closed ? 1 : 0)),
      scrollIntoView: true,
      userEvent: 'input.complete',
      annotations: pickedCompletion.of(completion),
    });
  };
}

function applyValue() {
  return (view, completion, from, to) => insert(view, completion, completion.item.snippet || completion.label, from, to);
}

/* ── the engine's knowledge as options ────────────────────────────────── */

export class Knowledge {
  #commands = { math: [], text: [], any: [] };
  #environments = { math: [], text: [], any: [] };
  #values = new Map();
  #appliers;
  #config;

  /** command -> Set of its arguments that the engine has values for (-1: the optional one). */
  places = new Map();

  /** The commands the engine understands without suggesting them (\indent, \vfill), without the backslash. */
  known = new Set();

  constructor(data, config) {
    this.#config = config;
    this.known = new Set(data.known ?? []);
    this.#appliers = {
      command: applyCommand(config),
      environment: applyEnvironment(config),
      end: applyName(true),
      ref: applyName(true),
      cite: applyName(false),
      value: applyValue(),
    };
    for (const [command, indexes] of Object.entries(data.arguments)) this.places.set(command, new Set(indexes));
    const listed = new Set();
    for (const item of data.commands) {
      const option = this.option(item, 'command');
      // \ref{...}: once the command is in, the list of what goes into it opens.
      if (this.places.get(item.label.slice(1).replace(/\*$/, ''))?.has(0) && /\$\{1/.test(item.snippet || '')) option.reopen = true;
      // \quad is listed for formulas and for text: where both apply it is one suggestion, not two.
      const same = `${item.label} ${item.snippet ?? ''}`;
      for (const mode of MODES) {
        if (mode === 'any' ? !listed.has(same) : item.mode === mode || item.mode === 'any') this.#commands[mode].push(option);
      }
      listed.add(same);
    }
    for (const item of data.environments) {
      const option = this.option(item, 'environment');
      for (const mode of MODES) {
        if (item.mode === mode || item.mode === 'any' || mode === 'any') this.#environments[mode].push(option);
      }
    }
    for (const [set, items] of Object.entries(data.values)) {
      this.#values.set(set, items.map((item) => this.option({ kind: set === 'color' ? 'color' : 'value', ...item }, 'value')));
    }
  }

  /** The option for one item of the engine, from the fixed tables or from an answer. */
  option(item, context) {
    const config = this.#config;
    const option = {
      label: item.label,
      detail: item.detail,
      type: item.kind,
      boost: boostOf(item.rank),
      apply: this.#appliers[context] ?? this.#appliers.value,
      info: (completion) => (config.docs ? infoPanel(infoOf(completion), config) : null),
      context,
      item,
    };
    // Labels and keys come in the order of the note, not of the alphabet.
    if (item.line && (context === 'ref' || context === 'cite')) option.sortText = String(item.line).padStart(7, '0');
    return option;
  }

  commands(mode, only = null) {
    const list = this.#commands[mode] ?? this.#commands.any;
    return only ? list.filter((option) => option.type === only) : list;
  }

  environments(mode) {
    return this.#environments[mode] ?? this.#environments.any;
  }

  values(set) {
    return this.#values.get(set) ?? [];
  }
}

/**
 * The completion result for an answer of the engine (see complete.py):
 * { from, to, options, validFor }.
 */
export function buildResult(answer, knowledge) {
  const { context } = answer;
  const own = (answer.items || []).map((item) => knowledge.option(item, context));
  const taken = new Set(own.map((option) => option.label));
  let fixed = [];
  if (context === 'command') {
    const used = answer.used || {};
    fixed = knowledge.commands(answer.mode, answer.only).map((option) => {
      // What the note uses comes first: the list learns the note's vocabulary.
      const count = used[option.label.slice(1)];
      return count ? { ...option, boost: Math.min(MAX_BOOST, option.boost + 6 + 2 * Math.min(count, 8)) } : option;
    });
  } else if (context === 'environment') {
    fixed = knowledge.environments(answer.mode);
  } else if (context === 'value') {
    fixed = knowledge.values(answer.set);
    if (answer.prefer) {
      fixed = fixed.map((option) => (option.label === answer.prefer ? { ...option, boost: MAX_BOOST } : option));
    }
  }
  const options = taken.size ? [...own, ...fixed.filter((option) => !taken.has(option.label))] : fixed;
  return {
    from: answer.from,
    to: answer.to,
    options,
    validFor: VALID[context === 'value' ? answer.set : context] ?? NAME,
  };
}

/* ── when the list has nothing to add ─────────────────────────────────── */

const NAME_CHARACTER = /[^\s{}\\%,]/;

/**
 * Is the suggestion typed in full already (`\alpha`, with `\alpha` chosen),
 * so that taking it would add nothing? For a command, the space some of them
 * end with (`\item `) is nothing either, unless `exact` is asked for. For a
 * key or a value in braces, the name has to end at the cursor.
 */
export function typedAlready(state, completion, config, { exact = false } = {}) {
  const { main } = state.selection;
  if (!completion || !main.empty) return false;
  const { doc } = state;
  const pos = main.head;
  const { label } = completion;
  const typed = pos >= label.length && doc.sliceString(pos - label.length, pos) === label;
  if (completion.context === 'command') {
    const text = commandText(completion, config);
    if (hasFields(text) || (exact ? text : text.trimEnd()) !== label) return false;
    return typed && !/[a-zA-Z@]/.test(doc.sliceString(pos, pos + 1));
  }
  if ((completion.context !== 'cite' && completion.context !== 'value') || completion.item.snippet) return false;
  return typed && !NAME_CHARACTER.test(doc.sliceString(pos, pos + 1))
    && !NAME_CHARACTER.test(doc.sliceString(Math.max(0, pos - label.length - 1), pos - label.length));
}

/**
 * Is a command typed in full that the engine understands but does not
 * suggest (`\indent`, `\vfill`), and that none of `labels` continues? Then
 * the list holds only look-alikes (`\noindent`), and Enter is not for them.
 * `known`: those commands, without the backslash.
 */
export function knownCommandTyped(state, known, labels) {
  const { main } = state.selection;
  if (!main.empty) return false;
  const line = state.doc.lineAt(main.head);
  const column = main.head - line.from;
  const word = WORD.exec(line.text.slice(0, column));
  if (!word || escapedAt(line.text, word.index) || /[a-zA-Z@]/.test(line.text[column] ?? '')) return false;
  return known.has(word[0].slice(1)) && !labels.some((label) => label.startsWith(word[0]));
}

/* Out of a name that is complete: to the next stop of the template, or else over the closing brace. */
function leaveName(view) {
  if (nextField(view)) return;
  const pos = view.state.selection.main.head;
  if (view.state.doc.sliceString(pos, pos + 1) === '}') {
    view.dispatch({ selection: EditorSelection.cursor(pos + 1), scrollIntoView: true, userEvent: 'select' });
  }
}

/* ── cells and panels ─────────────────────────────────────────────────── */

/* What stands for a kind in the list when there is no formula to show. */
const GLYPHS = {
  section: '\u00a7', format: 'A', reference: '\u2197', list: '\u2022', float: '\u25a3', table: '\u25a6',
  layout: '\u00b6', define: '\u225d', symbol: '\u2217', environment: '{}', space: '\u2423', pair: '( )',
  macro: '\u0192', label: '#', cite: '\u201d', value: '\u2022', display: '\u2211', theorem: 'T', matrix: '\u25a6',
  verbatim: '\u2261', unsupported: '\u2205', construct: '\u25a2', language: '\u21c4',
};

const KIND_NAMES = {
  greek: 'Greek letter', symbol: 'Symbol', operator: 'Binary operator', relation: 'Relation', arrow: 'Arrow',
  bigop: 'Big operator', function: 'Function', construct: 'Construction', accent: 'Accent', font: 'Font',
  delimiter: 'Delimiter', pair: 'Delimiters', dots: 'Dots', space: 'Space', section: 'Structure',
  format: 'Formatting', reference: 'Reference', list: 'List', float: 'Figures and tables', table: 'Table',
  layout: 'Layout', define: 'Definition', environment: 'Environment', macro: 'Macro of this note',
  display: 'Displayed formula', theorem: 'Theorem-like', matrix: 'Matrix', verbatim: 'Verbatim',
  unsupported: 'Not typeset', label: 'Label', cite: 'Citation', value: 'Value', color: 'Colour',
  language: 'Language and direction',
};

const fits = new Map();        // formula -> the scale at which it fits its cell
let fitting = [];

/* Formulas wider or taller than their cell are scaled down, all in one pass per frame. */
function fitSoon(cell, tex) {
  if (fitting.length === 0) {
    requestAnimationFrame(() => {
      const cells = fitting;
      fitting = [];
      const scales = cells.map(([node]) => {
        const inner = node.firstElementChild;
        if (!inner || !node.isConnected) return 0;
        const box = inner.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return 0;
        return Math.min(1, node.clientWidth / box.width, node.clientHeight / box.height);
      });
      cells.forEach(([node, formula], index) => {
        if (!scales[index]) return;
        if (fits.size > 4000) fits.clear();
        fits.set(formula, scales[index]);
        if (scales[index] < 1) node.firstElementChild.style.transform = `scale(${scales[index].toFixed(3)})`;
      });
    });
  }
  fitting.push([cell, tex]);
}

function glyphCell(completion, config) {
  const { item } = completion;
  const cell = h('span', { class: 'cm-lemma-glyph', 'aria-hidden': 'true' });
  if (item.color) {
    cell.append(h('span', { class: 'cm-lemma-swatch', style: { backgroundColor: item.color } }));
    return cell;
  }
  const html = item.preview ? config.renderMath(item.preview, false) : null;
  if (html) {
    const inner = h('span', { class: 'cm-lemma-formula', html });
    const known = fits.get(item.preview);
    if (known === undefined) fitSoon(cell, item.preview);
    else if (known < 1) inner.style.transform = `scale(${known.toFixed(3)})`;
    cell.append(inner);
    return cell;
  }
  cell.textContent = item.glyph || GLYPHS[item.kind] || '';
  cell.classList.add('cm-lemma-glyph-text');
  return cell;
}

/** The tables say what a command is without a full stop; in the panel it is a sentence. */
export const sentence = (text) => (/[.!?:)]$/.test(text) ? text : `${text}.`);

/**
 * The panel that explains an option or what the pointer is on:
 * { title, doc, preview, display, text, pkg, line, definition, color, kind }.
 */
export function infoPanel(info, config) {
  const panel = h('div', { class: 'cm-lemma-info' });
  const formula = info.preview ? config.renderMath(info.preview, info.display !== false) : null;
  if (formula) panel.append(h('div', { class: 'cm-lemma-info-formula', html: formula }));
  else if (info.color) panel.append(h('div', { class: 'cm-lemma-info-color', style: { backgroundColor: info.color } }));
  if (info.title) panel.append(h('div', { class: 'cm-lemma-info-title' }, info.title));
  if (info.text) panel.append(h('div', { class: 'cm-lemma-info-quote' }, info.text));
  if (info.definition) panel.append(h('code', { class: 'cm-lemma-info-code' }, info.definition));
  if (info.doc) panel.append(h('div', { class: 'cm-lemma-info-doc' }, sentence(info.doc)));
  const meta = [
    KIND_NAMES[info.kind],
    info.pkg && `package ${info.pkg}`,
    info.line && !/\bline \d/.test(info.doc || '') && `line ${info.line}`,
  ].filter(Boolean);
  if (meta.length) panel.append(h('div', { class: 'cm-lemma-info-meta' }, meta.join(' \u00b7 ')));
  return panel;
}

/** What the panel says about an option of the list. */
export function infoOf(completion) {
  const { item } = completion;
  const info = { kind: item.kind, doc: item.doc, pkg: item.pkg, line: item.line, color: item.color };
  if (item.kind === 'label') {
    return { ...info, title: item.detail || item.label, preview: item.tex, display: true, text: item.text };
  }
  if (item.kind === 'cite') return { ...info, title: `[${item.label}]`, text: item.text };
  if (item.label.startsWith('\\')) {
    return { ...info, title: `${item.label}${item.detail ?? ''}`, preview: item.preview, definition: item.definition };
  }
  if ('body' in item) {
    return { ...info, title: `\\begin{${item.label}} \u2026 \\end{${item.label}}`, preview: item.preview, display: true };
  }
  return { ...info, title: item.label };
}

/* ── the extension ────────────────────────────────────────────────────── */

/* The settings the options read when they are shown or applied. */
const SETTINGS = {
  snippets: 'completion.snippets',
  previews: 'completion.previews',
  docs: 'completion.docs',
  indent: 'editor.indentEnvironments',
};

/**
 * Completion and hover help for an editor.
 *
 *   engine      the EngineClient
 *   settings    the Settings store
 *   renderMath  (tex, display) -> HTML or null: typesets a formula with the note's macros
 *
 * Returns { extension(), attach(view), knowledge }.
 */
export function createCompletion({ engine, settings, renderMath = () => null, preamble = () => settings.get('document.preamble') }) {
  const config = { renderMath };
  const sync = () => {
    for (const [name, key] of Object.entries(SETTINGS)) config[name] = settings.get(key);
  };
  sync();

  let knowledge = null;
  let loading = null;
  const load = () => {
    if (knowledge) return Promise.resolve(knowledge);
    loading ??= engine.call('knowledge', [], { priority: 5 })
      .then(
        (json) => {
          try {
            knowledge = new Knowledge(JSON.parse(json), config);
          } catch (error) {
            console.error('The engine\u2019s tables cannot be read, so nothing will be suggested:', error);
          }
          return knowledge;
        },
        () => null,               // the engine stopped: its status says so already
      )
      .finally(() => {
        loading = null;
      });
    return loading;
  };
  engine.onStatus((status) => {
    if (status.state === 'ready') load();
  });

  const ask = async (method, state, pos, explicit, key) => {
    const options = JSON.stringify({ explicit, preamble: preamble() });
    let reply;
    try {
      reply = await engine.call(method, [state.doc.toString(), pos, options], { priority: 10, key });
    } catch {
      return null;
    }
    if (reply === SUPERSEDED) return null;
    const answer = JSON.parse(reply);
    if (answer?.failed) {
      console.error(`The engine could not ${method} here:\n`, answer.failed);
      return null;
    }
    return answer;
  };

  const source = async (context) => {
    if (!engine.ready) return null;
    const known = knowledge ?? await load();
    if (!known || context.aborted) return null;
    const line = context.state.doc.lineAt(context.pos);
    if (!context.explicit && !worthAsking(line.text.slice(0, context.pos - line.from), known.places)) return null;
    const answer = await ask('complete', context.state, context.pos, context.explicit, 'complete');
    return answer && !context.aborted ? buildResult(answer, known) : null;
  };

  const hover = hoverTooltip(async (view, pos) => {
    if (!engine.ready) return null;
    const line = view.state.doc.lineAt(pos);
    if (!line.text.includes('\\')) return null;
    const answer = await ask('describe', view.state, pos, false, 'describe');
    if (!answer) return null;
    return { pos: answer.from, end: answer.to, above: true, create: () => ({ dom: infoPanel(answer, config) }) };
  }, { hoverTime: 450 });

  /* The keys that take a suggestion. Where the list has nothing to add, because
   * what it would insert is typed already, they do what they do without a
   * list: Enter breaks the line and Tab goes on to the next field. */
  const keys = () => {
    const acceptKey = settings.get('completion.acceptKey');
    const active = (view) => completionStatus(view.state) === 'active';
    // Without Enter, which is written out below, and without the key that asks for the list:
    // that one is a command, and has its key from the table of keys.
    const bindings = unbound(completionKeymap).filter((binding) => binding.key !== 'Enter');
    if (acceptKey !== 'tab') {
      bindings.push({
        key: 'Enter',
        run(view) {
          if (!active(view)) return false;
          const { state } = view;
          const chosen = selectedCompletion(state);
          const complete = typedAlready(state, chosen, config);
          if (complete && chosen.context !== 'command') {
            // A key or a value, in braces: no place for a line break.
            closeCompletion(view);
            leaveName(view);
            return true;
          }
          // ...or the first suggestion merely resembles a command that is typed in full.
          const standsAlone = () => selectedCompletionIndex(state) === 0 && Boolean(knowledge)
            && knownCommandTyped(state, knowledge.known, currentCompletions(state).map((completion) => completion.label));
          if (complete || standsAlone()) {
            closeCompletion(view);
            // A line break at the end of a line. Inside one, Enter only closes the list.
            const { head } = state.selection.main;
            return state.doc.sliceString(head, state.doc.lineAt(head).to).trim() !== '';
          }
          return acceptCompletion(view);
        },
      });
    }
    bindings.push({
      key: 'Tab',
      run(view) {
        if (acceptKey !== 'enter' && active(view)) {
          const chosen = selectedCompletion(view.state);
          if (typedAlready(view.state, chosen, config, { exact: true })) {
            closeCompletion(view);
            if (chosen.context === 'command') nextField(view);
            else leaveName(view);
            return true;
          }
          if (acceptCompletion(view)) return true;
        }
        return nextField(view);
      },
      shift: prevField,
    });
    return Prec.highest(keymap.of(bindings));
  };

  const build = () => {
    if (!settings.get('completion.enabled')) return [];
    return [
      autocompletion({
        override: [source],
        activateOnTyping: settings.get('completion.whileTyping'),
        activateOnTypingDelay: settings.get('completion.delay'),
        // \ref{: the list of what goes into it opens by itself. Without its braces there is nothing to open.
        activateOnCompletion: (completion) => Boolean(completion.reopen) && config.snippets,
        maxRenderedOptions: settings.get('completion.maxItems'),
        selectOnOpen: settings.get('completion.selectFirst'),
        closeOnBlur: true,
        defaultKeymap: false,
        icons: false,
        interactionDelay: 50,
        tooltipClass: () => 'cm-lemma-completions',
        optionClass: (completion) => `cm-lemma-option cm-lemma-kind-${completion.type ?? 'value'}`,
        addToOptions: config.previews ? [{ render: (completion) => glyphCell(completion, config), position: 20 }] : [],
      }),
      keys(),
      settings.get('completion.hover') ? hover : [],
    ];
  };

  const compartment = new Compartment();
  return {
    /** A fresh copy of the extension, for a new editor state. */
    extension: () => compartment.of(build()),

    /** Follow the settings in `view`. Returns a function that stops it. */
    attach(view) {
      return settings.watch(['completion.', ...Object.values(SETTINGS)], () => {
        sync();
        view.dispatch({ effects: compartment.reconfigure(build()) });
      });
    },

    get knowledge() {
      return knowledge;
    },
  };
}
