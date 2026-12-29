import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EditorSelection, EditorState, SearchQuery, getSearchQuery, openSearchPanel, replaceAll, setSearchQuery,
} from '../../vendor/codemirror/codemirror.js';
import { literalSearch } from '../../src/editor/search.js';

// Three lines: "a\theta b" (from 0), "\nabla f = \ref{x}" (from 10) and "tail\\n" (from 29).
const DOC = 'a\\theta b\n\\nabla f = \\ref{x}\ntail\\\\n';

/** A state, and what stands in for the editor where a command wants one. */
function editor(doc, selection) {
  const view = {
    state: EditorState.create({ doc, selection, extensions: [literalSearch()] }),
    dispatch(...specs) {
      view.state = view.state.update(...specs).state;
    },
  };
  return view;
}

/** Set a query as the search panel sets one: from what its fields hold, and nothing more. */
function typed(spec, doc = DOC) {
  const view = editor(doc);
  view.dispatch({ effects: setSearchQuery.of(new SearchQuery(spec)) });
  return view;
}

function places(view) {
  const found = [];
  const cursor = getSearchQuery(view.state).getCursor(view.state);
  for (let next = cursor.next(); !next.done; next = cursor.next()) found.push([next.value.from, next.value.to]);
  return found;
}

test('a command that is typed is the command that is found', () => {
  assert.deepEqual(places(typed({ search: '\\nabla' })), [[10, 16]]);
  assert.deepEqual(places(typed({ search: '\\ref' })), [[21, 25]]);
  assert.deepEqual(places(typed({ search: '\\theta' })), [[1, 7]]);
  assert.deepEqual(places(typed({ search: '\\text' }, 'a\\text{b}\tc')), [[1, 6]]);
  assert.equal(getSearchQuery(typed({ search: '\\nabla' }).state).literal, true);
});

test('a backslash and a letter are those two characters, and two backslashes are two', () => {
  // "\n" typed: in \nabla, and behind the two backslashes of the last line. No line break is one.
  assert.deepEqual(places(typed({ search: '\\n' })), [[10, 12], [34, 36]]);
  assert.deepEqual(places(typed({ search: '\\\\' })), [[33, 35]]);
  assert.deepEqual(places(typed({ search: '\\t' }, 'a\tb\\tc')), [[3, 5]]);
});

test('the rest of a query is kept: the case, whole words, what replaces', () => {
  const query = getSearchQuery(typed({ search: 'Tail', replace: '\\tau', caseSensitive: true, wholeWord: true }).state);
  assert.deepEqual(
    [query.search, query.replace, query.caseSensitive, query.wholeWord, query.regexp, query.literal],
    ['Tail', '\\tau', true, true, false, true],
  );
  assert.deepEqual(places(typed({ search: 'TAIL' })), [[29, 33]]);
  assert.deepEqual(places(typed({ search: 'TAIL', caseSensitive: true })), []);
});

test('what replaces a match is put in as it was typed', () => {
  const view = typed({ search: '\\theta', replace: '\\tau' });
  assert.equal(replaceAll(view), true);
  assert.equal(view.state.doc.toString(), 'a\\tau b\n\\nabla f = \\ref{x}\ntail\\\\n');
  const breaks = typed({ search: ' b', replace: '\\n' }, 'a b');
  replaceAll(breaks);
  assert.equal(breaks.state.doc.toString(), 'a\\n');
});

test('a regular expression is read as one: a line break can be looked for, and put in', () => {
  const view = typed({ search: 'b\\n\\\\nabla', regexp: true });
  assert.equal(getSearchQuery(view.state).literal, false);
  assert.deepEqual(places(view), [[8, 16]]);
  const breaks = typed({ search: ' (b)', replace: '\\n$1', regexp: true }, 'a b');
  replaceAll(breaks);
  assert.equal(breaks.state.doc.toString(), 'a\nb');
});

test('the query the panel opens with is what was selected, as it is', () => {
  const view = editor(`${DOC}\n\\nabla g`, EditorSelection.range(10, 16));
  assert.equal(openSearchPanel(view), true);
  const query = getSearchQuery(view.state);
  assert.deepEqual([query.search, query.literal], ['\\nabla', true]);
  assert.deepEqual(places(view), [[10, 16], [37, 43]]);
  // Two lines selected: the line break between them is looked for as one.
  const lines = editor('one\ntwo\none\ntwo', EditorSelection.range(0, 7));
  openSearchPanel(lines);
  assert.deepEqual(places(lines), [[0, 7], [8, 15]]);
});

test('a query that is literal already is not set twice', () => {
  const view = editor(DOC);
  const transaction = view.state.update({ effects: setSearchQuery.of(new SearchQuery({ search: '\\ref', literal: true })) });
  assert.equal(transaction.effects.filter((effect) => effect.is(setSearchQuery)).length, 1);
  const twice = view.state.update({ effects: setSearchQuery.of(new SearchQuery({ search: '\\ref' })) });
  assert.equal(twice.effects.filter((effect) => effect.is(setSearchQuery)).length, 2);
});
