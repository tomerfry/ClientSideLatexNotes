/* Finding in the source: what is typed is what is looked for.
 *
 * CodeMirror reads a query as a text with escapes unless the query is
 * "literal": \n is a line break, \r a return, \t a tab and \\ one backslash.
 * Its panel never makes a literal query. In a text where every command
 * begins with a backslash that finds nothing of what is most looked for:
 * \nabla, \ref, \rho, \theta, \text, \newcommand.
 *
 * So every query that is set is followed by the same one, literal: the last
 * query of a transaction is the one that counts. A regular expression is
 * left as it is: it is read as one either way, and what replaces its matches
 * may say \n for a line break, as in other editors.
 */

import { EditorState, SearchQuery, search, setSearchQuery } from '../../vendor/codemirror/codemirror.js';

const literalQueries = EditorState.transactionExtender.of((transaction) => {
  let effects = null;
  for (const effect of transaction.effects) {
    if (!effect.is(setSearchQuery) || effect.value.literal || effect.value.regexp) continue;
    const { search: text, replace, caseSensitive, wholeWord } = effect.value;
    (effects ??= []).push(setSearchQuery.of(new SearchQuery({ search: text, replace, caseSensitive, wholeWord, literal: true })));
  }
  return effects ? { effects } : null;
});

/**
 * The search panel (above the text) and its state. `literal` is for the query
 * the panel opens with, made of what is selected; the rest is for those typed.
 */
export const literalSearch = () => [search({ top: true, literal: true }), literalQueries];
